/**
 * Read-only preflight aggregator behind `gamebuddy doctor`.
 *
 * Every check inspects files, environment references, or an injected runtime
 * reading and writes nothing. The report shape is stable and carries no
 * timestamp, so two runs over the same tree produce the same JSON.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  helperFileName as REPARSE_HELPER_FILE,
  hostRoot as REPARSE_HOST_ROOT,
  manifestFileName as REPARSE_MANIFEST_FILE,
  outputRoot as REPARSE_OUTPUT_ROOT,
  repositoryRoot as REPARSE_REPOSITORY_ROOT,
} from "../../host/scripts/build-windows-reparse-inspector.mjs";
import {
  helperFileName as RECLAIMER_HELPER_FILE,
  hostRoot as RECLAIMER_HOST_ROOT,
  manifestFileName as RECLAIMER_MANIFEST_FILE,
  outputRoot as RECLAIMER_OUTPUT_ROOT,
  repositoryRoot as RECLAIMER_REPOSITORY_ROOT,
} from "../../host/scripts/build-windows-stale-lock-reclaimer.mjs";
import { resolveStardewFixtureRoots } from "../../packages/stardew-tooling/src/stardew-fixture-roots.mjs";
import {
  STARDEW_MOD_FOLDER,
  STARDEW_MOD_FOLDER_ALIASES,
} from "../../packages/stardew-tooling/src/stardew-mod-folder.mjs";
import { DEPLOYMENT_MANIFEST_TOP_LEVEL_KEYS } from "../deployment-manifest-top-level-keys.generated.mjs";
import { DEPLOYMENT_PRINCIPAL_KEYS } from "../deployment-principal.generated.mjs";
import { assessDeployedModFreshness } from "./live-run-artifact-freshness.mjs";
import {
  probeDesktopSupervisor,
  probeProviderCredentialPresence,
  probeRunningGameProcesses,
} from "./live-run-preflight.mjs";
import { OPERATOR_GATEWAY_PROVIDER_ID } from "./operator-gateway.mjs";
import { bridgeConfigPath, bridgePipeNameFor } from "./stardew-bridge-pipe.mjs";

export const DOCTOR_SCHEMA = "gamebuddy-doctor/v1";
export const DOCTOR_VERSION = 1;
export const DOCTOR_CHECK_STATUSES = Object.freeze(["pass", "attention", "blocked", "not_measured"]);

const DETAIL_LIMIT = 280;
const DEFAULT_REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const SAFE_ASSEMBLY_NAME = /^[A-Za-z0-9._-]+\.dll$/u;
const MOD_MANIFEST_REQUIRED_FIELDS = Object.freeze(["Name", "UniqueID", "Version", "EntryDll"]);
const DEPLOYMENT_MANIFEST_TOPOLOGY = "independent_chat_and_game_surfaces";

const boundedText = (value, limit = DETAIL_LIMIT) => {
  const flat = String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 3)}...`;
};

const errorCode = (error) => {
  if (error !== null && typeof error === "object" && "code" in error && error.code !== undefined)
    return boundedText(String(error.code), 40);
  return "unreadable";
};

const check = (id, status, detail, remedy = null) =>
  Object.freeze({
    id,
    status,
    detail: boundedText(detail),
    remedy: remedy === null ? null : boundedText(remedy),
  });

const pass = (id, detail) => check(id, "pass", detail);
const attention = (id, detail, remedy) => check(id, "attention", detail, remedy);
const blocked = (id, detail, remedy) => check(id, "blocked", detail, remedy);
const notMeasured = (id, detail, remedy = null) => check(id, "not_measured", detail, remedy);

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const hasExactKeys = (value, keys) =>
  isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/** `ok` only when every check passed; `blocked` if any check is blocked; otherwise `attention`. */
export function overallStatusFor(checks) {
  if (checks.some((entry) => entry.status === "blocked")) return "blocked";
  if (checks.every((entry) => entry.status === "pass")) return "ok";
  return "attention";
}

export function doctorExitCode(report) {
  return report?.overall === "blocked" ? 2 : 0;
}

const parseVersion = (value) => {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/u.exec(String(value ?? "").trim());
  if (match === null) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
};

const compareVersions = (left, right) => {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
};

export function evaluateNodeEngine(version, range) {
  const actual = parseVersion(version);
  if (actual === null) return Object.freeze({ measured: false, reason: "node_version_unreadable" });
  const parts = String(range ?? "")
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  if (parts.length === 0) return Object.freeze({ measured: false, reason: "engine_range_missing" });
  const comparators = [];
  for (const part of parts) {
    const match = /^(>=|<=|>|<|=)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/u.exec(part);
    if (match === null) return Object.freeze({ measured: false, reason: "engine_range_unsupported" });
    comparators.push({
      operator: match[1] ?? "=",
      version: [Number(match[2]), Number(match[3] ?? 0), Number(match[4] ?? 0)],
    });
  }
  const satisfied = comparators.every(({ operator, version: target }) => {
    const comparison = compareVersions(actual, target);
    if (operator === ">=") return comparison >= 0;
    if (operator === "<=") return comparison <= 0;
    if (operator === ">") return comparison > 0;
    if (operator === "<") return comparison < 0;
    return comparison === 0;
  });
  return Object.freeze({ measured: true, satisfied });
}

function readNodeEngineRange(repositoryRoot) {
  try {
    const manifest = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
    return typeof manifest?.engines?.node === "string" ? manifest.engines.node : null;
  } catch {
    return null;
  }
}

function runtimeNodeCheck({ repositoryRoot, nodeVersion, platform }) {
  const range = readNodeEngineRange(repositoryRoot);
  if (range === null)
    return notMeasured(
      "runtime_node",
      "package.json engines.node could not be read, so Node compatibility was not measured",
      "check package.json engines.node",
    );
  const verdict = evaluateNodeEngine(nodeVersion, range);
  if (!verdict.measured)
    return notMeasured(
      "runtime_node",
      `Node ${String(nodeVersion)} could not be evaluated against engines.node ${range} (${verdict.reason})`,
      `install a Node version satisfying package.json engines.node ${range}`,
    );
  if (!verdict.satisfied)
    return blocked(
      "runtime_node",
      `Node ${String(nodeVersion)} does not satisfy engines.node ${range}`,
      `install a Node version matching engines.node ${range}`,
    );
  return pass(
    "runtime_node",
    `Node ${String(nodeVersion)} satisfies engines.node ${range} on ${platform}/${process.arch}`,
  );
}

function desktopInstallationCheck({ env, platform }) {
  if (platform !== "win32")
    return notMeasured(
      "desktop_installation",
      `Desktop installation check is Windows-only; not measured on ${platform}`,
      null,
    );
  const supervisor = probeDesktopSupervisor({ localAppData: env?.LOCALAPPDATA ?? null });
  if (supervisor.installed === null)
    return notMeasured(
      "desktop_installation",
      "LOCALAPPDATA is unavailable, so the Desktop installation root was not measured",
      "run from a normal Windows user session",
    );
  if (!supervisor.installed)
    return attention(
      "desktop_installation",
      "Desktop application directory is not present under LOCALAPPDATA/Programs/GameBuddy",
      "build and install the player distribution with pnpm build:player-distribution",
    );
  return pass("desktop_installation", "Desktop application directory is present under LOCALAPPDATA/Programs/GameBuddy");
}

function resolveDeploymentManifestPath({ deploymentManifestPath, env }) {
  if (typeof deploymentManifestPath === "string" && deploymentManifestPath.trim() !== "")
    return { path: resolve(deploymentManifestPath), configured: true };
  if (
    typeof env?.GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST === "string" &&
    env.GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST.trim() !== ""
  )
    return { path: resolve(env.GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST), configured: true };
  if (typeof env?.LOCALAPPDATA === "string" && env.LOCALAPPDATA.trim() !== "")
    return {
      path: join(env.LOCALAPPDATA, "GameBuddy", "operational", "deployment-manifest.json"),
      configured: false,
    };
  return null;
}

function validateDeploymentManifest(parsed) {
  if (!hasExactKeys(parsed, DEPLOYMENT_MANIFEST_TOP_LEVEL_KEYS))
    return "deployment manifest does not carry the exact v2 top-level keys";
  if (parsed.schemaVersion !== 2) return "deployment manifest schemaVersion is not 2";
  if (parsed.topology !== DEPLOYMENT_MANIFEST_TOPOLOGY)
    return `deployment manifest topology is not ${DEPLOYMENT_MANIFEST_TOPOLOGY}`;
  if (typeof parsed.runtimeRoot !== "string" || parsed.runtimeRoot.length === 0 || !isAbsolute(parsed.runtimeRoot))
    return "deployment manifest runtimeRoot is not an absolute path";
  try {
    if (!statSync(parsed.runtimeRoot).isDirectory()) return "deployment manifest runtimeRoot is not a directory";
  } catch {
    return "deployment manifest runtimeRoot directory is absent";
  }
  if (!hasExactKeys(parsed.principal, DEPLOYMENT_PRINCIPAL_KEYS))
    return "deployment manifest principal does not carry the exact principal keys";
  if (
    !DEPLOYMENT_PRINCIPAL_KEYS.every(
      (key) => typeof parsed.principal[key] === "string" && OPAQUE_ID.test(parsed.principal[key]),
    )
  )
    return "deployment manifest principal identifiers are invalid";
  if (typeof parsed.bootstrapOperationId !== "string" || !OPAQUE_ID.test(parsed.bootstrapOperationId))
    return "deployment manifest bootstrapOperationId is invalid";
  if (!Number.isSafeInteger(parsed.authorityGeneration) || parsed.authorityGeneration <= 0)
    return "deployment manifest authorityGeneration is invalid";
  return null;
}

function readDeploymentManifest({ deploymentManifestPath, env }) {
  const resolved = resolveDeploymentManifestPath({ deploymentManifestPath, env });
  if (resolved === null)
    return {
      check: notMeasured(
        "deployment_manifest",
        "deployment manifest path could not be resolved (no GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST and no LOCALAPPDATA)",
        "pass --runtime-root for config checks or configure the deployed operational manifest",
      ),
      runtimeRoot: null,
    };
  if (!existsSync(resolved.path)) {
    if (resolved.configured)
      return {
        check: blocked(
          "deployment_manifest",
          "configured deployment manifest is missing",
          "correct the deployment manifest path or unset GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST",
        ),
        runtimeRoot: null,
      };
    return {
      check: attention(
        "deployment_manifest",
        "installed deployment manifest is absent under LOCALAPPDATA/GameBuddy/operational",
        "launch the Desktop app once or provision the operational deployment manifest",
      ),
      runtimeRoot: null,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(resolved.path, "utf8"));
  } catch (error) {
    return {
      check: blocked(
        "deployment_manifest",
        `deployment manifest is not valid JSON (${errorCode(error)})`,
        "restore or reprovision the operational deployment manifest",
      ),
      runtimeRoot: null,
    };
  }
  const problem = validateDeploymentManifest(parsed);
  if (problem !== null)
    return {
      check: blocked("deployment_manifest", problem, "restore or reprovision the operational deployment manifest"),
      runtimeRoot: null,
    };
  return {
    check: pass("deployment_manifest", `deployment manifest is valid v2 (${DEPLOYMENT_MANIFEST_TOPOLOGY})`),
    runtimeRoot: parsed.runtimeRoot,
  };
}

function resolveRuntimeRoot({ runtimeRoot, env, manifestRuntimeRoot }) {
  if (typeof runtimeRoot === "string" && runtimeRoot.trim() !== "") return resolve(runtimeRoot);
  if (typeof env?.GAMEBUDDY_RUNTIME_ROOT === "string" && env.GAMEBUDDY_RUNTIME_ROOT.trim() !== "")
    return resolve(env.GAMEBUDDY_RUNTIME_ROOT);
  if (typeof manifestRuntimeRoot === "string" && manifestRuntimeRoot.length > 0) return resolve(manifestRuntimeRoot);
  if (typeof env?.LOCALAPPDATA === "string" && env.LOCALAPPDATA.trim() !== "")
    return join(env.LOCALAPPDATA, "GameBuddy");
  return null;
}

function resolveModsPath({ modsPath, env }) {
  if (typeof modsPath === "string" && modsPath.trim() !== "") return resolve(modsPath);
  if (typeof env?.GAMEBUDDY_STARDEW_MODS_DIR === "string" && env.GAMEBUDDY_STARDEW_MODS_DIR.trim() !== "")
    return resolve(env.GAMEBUDDY_STARDEW_MODS_DIR);
  try {
    const roots = resolveStardewFixtureRoots({ env });
    return join(roots.fixturesRoot, "mods");
  } catch {
    return null;
  }
}

function modelProfileCheck({ runtimeRoot }) {
  const id = "runtime_model_profile";
  if (runtimeRoot === null)
    return notMeasured(
      id,
      "runtime root could not be resolved, so the model profile store was not measured",
      "pass --runtime-root or ensure the deployment manifest names runtimeRoot",
    );
  const profilePath = join(runtimeRoot, "settings", "model-profiles.json");
  if (!existsSync(profilePath))
    return attention(
      id,
      "settings/model-profiles.json is absent under the resolved runtime root",
      "complete provider onboarding in the Desktop app or seed the model profile store",
    );
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(profilePath, "utf8"));
  } catch (error) {
    return blocked(
      id,
      `settings/model-profiles.json is not valid JSON (${errorCode(error)})`,
      "restore or reprovision the model profile store",
    );
  }
  const gameModel = isRecord(parsed) ? parsed.game?.modelId : undefined;
  if (typeof gameModel !== "string" || gameModel.trim().length === 0)
    return attention(
      id,
      "settings/model-profiles.json carries no game model profile",
      "select a Game model in Desktop settings or complete onboarding",
    );
  return pass(id, "settings/model-profiles.json is valid and the game profile names a model");
}

async function providerCredentialCheck({ runtimeRoot, agentDir, env }) {
  const id = "provider_credential";
  const presence = await probeProviderCredentialPresence({
    agentDir,
    runtimeRoot,
    env,
    provider: OPERATOR_GATEWAY_PROVIDER_ID,
  });
  if (!presence.measured)
    return notMeasured(
      id,
      `provider credential location could not be read (${presence.source})`,
      "set CPA_OAI_API_KEY in the environment or pass --agent-dir",
    );
  if (presence.present)
    return pass(id, `credential is present for provider ${OPERATOR_GATEWAY_PROVIDER_ID} (source ${presence.source})`);
  const where =
    presence.source === "agent_dir_auth_json" ? "the configured agent directory auth.json" : "the runtime auth store";
  return attention(
    id,
    `no credential found for provider ${OPERATOR_GATEWAY_PROVIDER_ID} in ${where}`,
    "complete provider onboarding or set CPA_OAI_API_KEY",
  );
}

function validateModManifest(manifest, modFolder) {
  if (!isRecord(manifest)) return "manifest.json is not a JSON object";
  for (const field of MOD_MANIFEST_REQUIRED_FIELDS) {
    const value = manifest[field];
    if (typeof value !== "string" || value.trim().length === 0 || value.length > 256)
      return `manifest.json field ${field} is missing or invalid`;
  }
  if (!SAFE_ASSEMBLY_NAME.test(manifest.EntryDll)) return "manifest.json EntryDll is not a safe assembly file name";
  if (!existsSync(join(modFolder, manifest.EntryDll)))
    return `manifest.json EntryDll ${manifest.EntryDll} is absent from the Mod folder`;
  return null;
}

async function modDeploymentCheck({ modsPath }) {
  const id = "stardew_mod_deployment";
  if (modsPath === null)
    return {
      check: notMeasured(
        id,
        "Stardew Mods directory could not be resolved (no GAMEBUDDY_STARDEW_MODS_DIR or fixture root)",
        "pass --mods-path, set GAMEBUDDY_STARDEW_MODS_DIR, or configure LOCALAPPDATA",
      ),
      modFolder: null,
    };
  let entries;
  try {
    entries = readdirSync(modsPath, { withFileTypes: true });
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT")
      return {
        check: attention(
          id,
          "resolved Stardew Mods directory does not exist",
          "deploy the Mod with tools/deploy-stardew.ps1 or set GAMEBUDDY_STARDEW_MODS_DIR",
        ),
        modFolder: null,
      };
    return {
      check: blocked(
        id,
        `resolved Stardew Mods directory could not be read (${code})`,
        "check the Mods directory path and permissions",
      ),
      modFolder: null,
    };
  }
  const folders = entries
    .filter((entry) => entry.isDirectory() && STARDEW_MOD_FOLDER_ALIASES.includes(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (folders.length > 1)
    return {
      check: blocked(
        id,
        `multiple GameBuddy Mod folders found (${folders.join("+")}); SMAPI refuses duplicate UniqueIDs`,
        `keep only the ${STARDEW_MOD_FOLDER} folder and remove stale aliases`,
      ),
      modFolder: null,
    };
  if (folders.length === 0)
    return {
      check: attention(
        id,
        "no GameBuddy Mod folder exists in the resolved Mods directory",
        "deploy the Mod with tools/deploy-stardew.ps1 or the fixture transaction",
      ),
      modFolder: null,
    };
  const folderName = folders[0];
  const modFolder = join(modsPath, folderName);
  const manifestPath = join(modFolder, "manifest.json");
  if (!existsSync(manifestPath))
    return {
      check: blocked(id, `${folderName} has no manifest.json`, "copy the built manifest.json into the Mod folder"),
      modFolder,
    };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    return {
      check: blocked(
        id,
        `${folderName}/manifest.json is not valid JSON (${errorCode(error)})`,
        "copy the built manifest.json into the Mod folder",
      ),
      modFolder,
    };
  }
  const problem = validateModManifest(manifest, modFolder);
  if (problem !== null)
    return {
      check: blocked(id, problem, "copy the built Mod manifest.json and assemblies into the Mod folder"),
      modFolder,
    };
  return {
    check: pass(id, `${folderName} is present with a valid manifest.json (UniqueID ${manifest.UniqueID})`),
    modFolder,
  };
}

async function modFreshnessCheck({ modsPath, modFolder, repositoryRoot }) {
  const id = "stardew_mod_freshness";
  if (modsPath === null)
    return notMeasured(
      id,
      "Stardew Mods directory could not be resolved, so deployment freshness was not measured",
      "pass --mods-path or set GAMEBUDDY_STARDEW_MODS_DIR",
    );
  if (modFolder === null)
    return notMeasured(
      id,
      "no single GameBuddy Mod folder was found, so deployment freshness was not measured",
      "resolve the Mod deployment first",
    );
  const verdict = await assessDeployedModFreshness({ repositoryRoot, modsDirectory: modFolder });
  if (verdict.reason === "no_build_output")
    return notMeasured(
      id,
      "no local Mod build output exists under integrations/stardew/bin/Debug/net6.0 to compare against",
      "build the Mod (tools/deploy-stardew.ps1 -Configuration Debug)",
    );
  if (verdict.stale)
    return blocked(
      id,
      `deployed Mod does not match this tree's build (${verdict.reason})`,
      "copy the built Mod output into the Mods/GameBuddy folder",
    );
  return pass(id, "deployed Mod matches this tree's build byte for byte");
}

function bridgePipeCheck({ modsPath }) {
  const id = "bridge_pipe_config";
  if (modsPath === null)
    return notMeasured(
      id,
      "Stardew Mods directory could not be resolved, so bridge pipe config was not measured",
      "pass --mods-path or set GAMEBUDDY_STARDEW_MODS_DIR",
    );
  const configPath = bridgeConfigPath(modsPath);
  if (!existsSync(configPath))
    return attention(
      id,
      "GameBuddy/config.json is absent in the resolved Mods directory",
      "deploy the Mod config or run tools/deploy-stardew.ps1",
    );
  try {
    const pipeName = bridgePipeNameFor(modsPath);
    return pass(id, `GameBuddy/config.json is readable with pipe name ${pipeName}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let code = "bridge_config_invalid";
    if (message.startsWith("bridge_pipe_name_invalid")) code = "bridge_pipe_name_invalid";
    else if (message.startsWith("bridge_config_unreadable")) code = "bridge_config_unreadable";
    return blocked(
      id,
      `GameBuddy/config.json failed validation (${code})`,
      "restore a valid GameBuddy/config.json with a valid PipeName",
    );
  }
}

const HELPER_LAYOUTS = Object.freeze({
  reparse: Object.freeze({
    id: "helper_reparse_inspector",
    label: "Windows reparse inspector",
    hostRelative: relative(REPARSE_HOST_ROOT, REPARSE_OUTPUT_ROOT).split(sep).join("/"),
    repoRelative: relative(REPARSE_REPOSITORY_ROOT, REPARSE_OUTPUT_ROOT).split(sep).join("/"),
    helperFileName: REPARSE_HELPER_FILE,
    manifestFileName: REPARSE_MANIFEST_FILE,
    scriptName: "host/scripts/build-windows-reparse-inspector.mjs",
    verifyExport: "verifyWindowsReparseInspectorPair",
  }),
  reclaimer: Object.freeze({
    id: "helper_stale_lock_reclaimer",
    label: "Windows stale-lock reclaimer",
    hostRelative: relative(RECLAIMER_HOST_ROOT, RECLAIMER_OUTPUT_ROOT).split(sep).join("/"),
    repoRelative: relative(RECLAIMER_REPOSITORY_ROOT, RECLAIMER_OUTPUT_ROOT).split(sep).join("/"),
    helperFileName: RECLAIMER_HELPER_FILE,
    manifestFileName: RECLAIMER_MANIFEST_FILE,
    scriptName: "host/scripts/build-windows-stale-lock-reclaimer.mjs",
    verifyExport: "verifyWindowsStaleLockReclaimerPair",
  }),
});

async function helperCheck(layout, { repositoryRoot, platform }) {
  if (platform !== "win32")
    return notMeasured(layout.id, `${layout.label} is a Windows-only helper; not measured on ${platform}`, null);
  const pairRoot = join(repositoryRoot, layout.repoRelative);
  const hasHelper = existsSync(join(pairRoot, layout.helperFileName));
  const hasManifest = existsSync(join(pairRoot, layout.manifestFileName));
  if (!(hasHelper || hasManifest))
    return attention(
      layout.id,
      `${layout.label} helper pair is not built under ${layout.repoRelative}`,
      `build it with node ${layout.scriptName}`,
    );
  if (hasHelper !== hasManifest)
    return blocked(
      layout.id,
      `${layout.label} has an incomplete helper/manifest pair under ${layout.repoRelative}`,
      `rebuild the pair with node ${layout.scriptName}`,
    );
  try {
    const artifact = await import("../../host/scripts/production-artifact.mjs");
    const verify = artifact[layout.verifyExport];
    if (typeof verify !== "function") throw new Error("doctor_helper_verifier_missing");
    await verify({
      root: join(repositoryRoot, "host"),
      descriptor: {
        destination: layout.hostRelative,
        helper: layout.helperFileName,
        manifest: layout.manifestFileName,
      },
    });
    return pass(layout.id, `${layout.label} helper/manifest pair is verified under ${layout.repoRelative}`);
  } catch {
    return blocked(
      layout.id,
      `${layout.label} helper/manifest pair failed verification under ${layout.repoRelative}`,
      `rebuild the pair with node ${layout.scriptName}`,
    );
  }
}

function gameProcessCheck({ runningGameProcesses, platform }) {
  const id = "game_process";
  const count = runningGameProcesses === undefined ? probeRunningGameProcesses({ platform }) : runningGameProcesses;
  if (count === null || count === undefined || !Number.isInteger(count) || count < 0)
    return notMeasured(
      id,
      "live Stardew process count is unavailable on this host",
      "run pnpm diagnose:procs for read-only process inspection",
    );
  if (count > 0)
    return attention(
      id,
      `${count} Stardew process(es) are running`,
      "close Stardew Valley / SMAPI before launching a fixture or live run",
    );
  return pass(id, "no Stardew game process is running");
}

export async function runDoctor(options = {}) {
  const {
    repositoryRoot = DEFAULT_REPOSITORY_ROOT,
    env = process.env,
    platform = process.platform,
    nodeVersion = process.versions.node,
    runtimeRoot = null,
    modsPath = null,
    agentDir = null,
    deploymentManifestPath = null,
    runningGameProcesses,
  } = options;
  const root = resolve(repositoryRoot);
  const manifest = readDeploymentManifest({ deploymentManifestPath, env });
  const resolvedRuntimeRoot = resolveRuntimeRoot({
    runtimeRoot,
    env,
    manifestRuntimeRoot: manifest.runtimeRoot,
  });
  const resolvedModsPath = resolveModsPath({ modsPath, env });
  const modDeployment = await modDeploymentCheck({ modsPath: resolvedModsPath });
  const credential = await providerCredentialCheck({ runtimeRoot: resolvedRuntimeRoot, agentDir, env });
  const freshness = await modFreshnessCheck({
    modsPath: resolvedModsPath,
    modFolder: modDeployment.modFolder,
    repositoryRoot: root,
  });
  const reparseHelper = await helperCheck(HELPER_LAYOUTS.reparse, { repositoryRoot: root, platform });
  const reclaimerHelper = await helperCheck(HELPER_LAYOUTS.reclaimer, { repositoryRoot: root, platform });
  const checks = Object.freeze([
    runtimeNodeCheck({ repositoryRoot: root, nodeVersion, platform }),
    desktopInstallationCheck({ env, platform }),
    manifest.check,
    modelProfileCheck({ runtimeRoot: resolvedRuntimeRoot }),
    credential,
    modDeployment.check,
    freshness,
    bridgePipeCheck({ modsPath: resolvedModsPath }),
    reparseHelper,
    reclaimerHelper,
    gameProcessCheck({ runningGameProcesses, platform }),
  ]);
  return Object.freeze({
    schema: DOCTOR_SCHEMA,
    version: DOCTOR_VERSION,
    overall: overallStatusFor(checks),
    checks,
  });
}

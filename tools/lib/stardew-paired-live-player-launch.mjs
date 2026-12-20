/**
 * Paired-live action-gate launch over the player-launched topology.
 *
 * The old shared-world driver started a Player Host SMAPI process and an AI
 * client SMAPI process itself. This module instead launches the external player
 * Stardew/SMAPI/Mod through the env-gated `PlayerLaunchProbe` service contract
 * (the same contract the headless Game Operational Gate uses), starts the
 * Host's own player-launched session service to publish the discovery record,
 * and lets the player's Mod request and arm the real companion session. The
 * paired AI client is launched by the service target and the existing action
 * smoke runner remains the single bridge consumer and the authority for the
 * paired action evidence.
 *
 * Fixture ownership is unchanged: the paired template is restored only when a
 * binding is being minted, the Host-player channel is prepared before launch,
 * private profile copies live under the run root, and only the exact processes
 * this run spawned are terminated.
 */
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { cp, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MOD_BUNDLE_FILE_NAMES } from "../../packages/stardew-tooling/src/stardew-mod-bundle.mjs";
import { LIVE_RUN_WINDOW_MODES } from "../live-run-window-modes.generated.mjs";
import { terminateOwnedProcessTree } from "../run-game-operational-gate.mjs";
import {
  buildExternalGameProbeEnvironment,
  launchExternalOperationalGame,
  parseExternalGameConfig,
  readExternalGameDiscoveryRecord,
  waitForFreshExternalGameDiscovery,
} from "./game-operational-gate-external-game.mjs";
import { preparePairedHostPlayerChannel } from "./stardew-host-player-script.mjs";
import { restoreCleanPairedFixtureSave } from "./stardew-paired-fixture-save.mjs";
import { startPairedLiveHostService } from "./stardew-paired-live-host-service.mjs";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;
const SAVE_NAME = /^GameBuddyFixture[A-Za-z0-9_-]{1,96}$/;
const DEFAULT_PAIRED_SAVE_NAME = "GameBuddyFixtureNavigation";
const DEFAULT_COMPANION_ID = "gamebuddy-paired-companion";
const DEFAULT_FARMHAND_NAME = "GameBuddy";
const DEFAULT_INTEGRATION_VERSION = "0.1.0";
const DEFAULT_FAVORITE_THING = "Companion";
const DEFAULT_REQUIRE_FIXTURE_LIVE_LOCALE = "zh-CN";
const AI_CLIENT_READY_MARKER =
  "FarmhandProvisioner reached readyToPlay with the expected native Farmhand identity and save/world scope.";
const PROBE_FAILURE_STAGES = new Set(["service_failed", "load_failed", "title_timeout", "join_timeout"]);
const SMOKE_TIMEOUT_GRACE_SECONDS = 120;
const DEFAULT_DISCOVERY_TIMEOUT_MS = 30_000;
const DEFAULT_DISCOVERY_POLL_INTERVAL_MS = 100;
const DEFAULT_AI_POLL_INTERVAL_MS = 250;
const MIN_SERVICE_HOLD_MS = 30_000;
const MAX_SERVICE_HOLD_MS = 3_600_000;
const WINDOWS_ENVIRONMENT_KEYS = new Map([
  ["SYSTEMROOT", "SystemRoot"],
  ["WINDIR", "WINDIR"],
  ["TEMP", "TEMP"],
  ["TMP", "TMP"],
  ["USERPROFILE", "USERPROFILE"],
]);

export { buildExternalGameProbeEnvironment };

export const PAIRED_LIVE_AI_CLIENT_READY_MARKER = AI_CLIENT_READY_MARKER;

function safeReasonCode(error) {
  const value = error instanceof Error ? error.message : String(error);
  return /^[a-z0-9_:.-]{1,160}$/i.test(value) ? value : "paired_live_runner_internal_error";
}

function validWindowMode(value) {
  return typeof value === "string" && LIVE_RUN_WINDOW_MODES.includes(value);
}

function defaultSleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function readText(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

/** Builds and validates the external-game config consumed by the shared adapter. */
export function buildPairedLiveExternalGameConfig({
  mode = "launch",
  discoveryPath,
  gameRoot,
  modsPath,
  saveSlot,
  evidencePath,
  probeDelayMs,
  serviceHoldMs,
} = {}) {
  if (mode === "attach") return parseExternalGameConfig({ mode: "attach", discoveryPath });
  return parseExternalGameConfig({
    mode: "launch",
    discoveryPath,
    gameRoot,
    modsPath,
    saveSlot,
    evidencePath,
    ...(probeDelayMs === undefined ? {} : { probeDelayMs }),
    ...(serviceHoldMs === undefined ? {} : { serviceHoldMs }),
  });
}

/** The player's config: the new player-launched seam, never the legacy role profile. */
export function buildPairedLivePlayerConfig({
  action,
  scenario,
  saveName,
  windowMode,
  timeoutSeconds,
  requireFixtureLiveLocale = DEFAULT_REQUIRE_FIXTURE_LIVE_LOCALE,
  hostPlayerScript = null,
  hostPlayerScriptRecords = null,
  companionId = DEFAULT_COMPANION_ID,
} = {}) {
  if (typeof action !== "string" || !/^[a-z][a-z0-9_]{1,127}$/u.test(action))
    throw new Error("paired_live_action_invalid");
  if (typeof scenario !== "string" || !/^native_[a-z0-9_]+_v\d+$/u.test(scenario))
    throw new Error("paired_live_scenario_invalid");
  if (typeof saveName !== "string" || !SAVE_NAME.test(saveName)) throw new Error("paired_live_save_name_invalid");
  if (!validWindowMode(windowMode)) throw new Error("paired_live_window_mode_invalid");
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 7_200)
    throw new Error("paired_live_timeout_invalid");
  if (typeof companionId !== "string" || !IDENTIFIER.test(companionId))
    throw new Error("paired_live_companion_id_invalid");
  if (
    (hostPlayerScript === null) !== (hostPlayerScriptRecords === null) ||
    (hostPlayerScript !== null && (!isAbsolute(hostPlayerScript) || !isAbsolute(hostPlayerScriptRecords)))
  )
    throw new Error("paired_live_host_player_script_paths_invalid");
  const automationTimeout = Math.min(300, Math.max(30, timeoutSeconds));
  return {
    EnableLocalBridge: false,
    PipeName: "gamebuddy-stardew-player",
    BridgeToken: "",
    SaveId: "provisioned",
    WorldId: "provisioned",
    PlayerId: "provisioned",
    CompanionId: companionId,
    WindowMode: windowMode,
    PresentationLocale: "",
    NativeLocalPlayerFixture: null,
    FarmhandProvisioningProbe: null,
    SleepModalProbe: null,
    SleepLifecycle: null,
    AdvanceDayMinimumOnlineFarmers: 1,
    HostAutomation: {
      Enable: true,
      FixtureScenario: scenario,
      SaveName: saveName,
      TimeoutSeconds: automationTimeout,
      RequireFixtureLiveLocale: requireFixtureLiveLocale,
      ...(hostPlayerScript === null
        ? {}
        : {
            HostPlayerScript: {
              Enable: true,
              ScriptPath: hostPlayerScript,
              RecordsPath: hostPlayerScriptRecords,
              TimeoutSeconds: Math.min(3600, Math.max(60, timeoutSeconds)),
            },
          }),
      TriggerNativeSaveAfterClientExit: false,
    },
    WorldCreation: null,
    DeniedActions: [],
    DeniedActionFamilies: [],
    ExperimentalActions: [],
    ActionPolicyVersion: 0,
  };
}

/** The AI client's config: manifest-driven join, bridge scope, and the paired fixture's placement lane. */
export function buildPairedLiveAiClientConfig({
  material,
  action,
  scenario,
  saveName,
  windowMode,
  experimental,
  expectedFarmhandId,
  pipeName,
  bridgeToken,
  timeoutSeconds,
  hostPlayerScript = null,
  hostPlayerScriptRecords = null,
} = {}) {
  if (material === null || typeof material !== "object") throw new Error("paired_live_material_invalid");
  for (const key of ["sessionDirectory", "sessionToken", "companionId", "saveId", "worldId", "integrationVersion"])
    if (typeof material[key] !== "string" || material[key].length === 0)
      throw new Error("paired_live_material_invalid");
  if (typeof action !== "string" || !/^[a-z][a-z0-9_]{1,127}$/u.test(action))
    throw new Error("paired_live_action_invalid");
  if (typeof scenario !== "string" || !/^native_[a-z0-9_]+_v\d+$/u.test(scenario))
    throw new Error("paired_live_scenario_invalid");
  if (typeof saveName !== "string" || !SAVE_NAME.test(saveName)) throw new Error("paired_live_save_name_invalid");
  if (!validWindowMode(windowMode)) throw new Error("paired_live_window_mode_invalid");
  if (typeof pipeName !== "string" || !IDENTIFIER.test(pipeName)) throw new Error("paired_live_pipe_name_invalid");
  if (typeof bridgeToken !== "string" || bridgeToken.length < 16 || bridgeToken.length > 256)
    throw new Error("paired_live_bridge_token_invalid");
  if (typeof material.sessionDirectory !== "string" || !isAbsolute(material.sessionDirectory))
    throw new Error("paired_live_material_invalid");
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 7_200)
    throw new Error("paired_live_timeout_invalid");
  if (typeof experimental !== "boolean") throw new Error("paired_live_experimental_invalid");
  if (
    expectedFarmhandId !== undefined &&
    expectedFarmhandId !== "" &&
    !/^[0-9]{6,20}$/u.test(String(expectedFarmhandId))
  )
    throw new Error("paired_live_expected_farmhand_id_invalid");
  const automationTimeout = Math.min(300, Math.max(30, timeoutSeconds));
  return {
    EnableLocalBridge: true,
    PipeName: pipeName,
    BridgeToken: bridgeToken,
    SaveId: material.saveId,
    WorldId: material.worldId,
    PlayerId: expectedFarmhandId === undefined ? "pending" : String(expectedFarmhandId),
    CompanionId: material.companionId,
    WindowMode: windowMode,
    PresentationLocale: "",
    NativeLocalPlayerFixture: null,
    FarmhandProvisioningProbe: null,
    SleepModalProbe: null,
    SleepLifecycle: null,
    AdvanceDayMinimumOnlineFarmers: 1,
    HostAutomation: {
      Enable: true,
      FixtureScenario: scenario,
      SaveName: saveName,
      TimeoutSeconds: automationTimeout,
      RequireFixtureLiveLocale: "",
      ...(hostPlayerScript === null
        ? {}
        : {
            HostPlayerScript: {
              Enable: true,
              ScriptPath: hostPlayerScript,
              RecordsPath: hostPlayerScriptRecords,
              TimeoutSeconds: Math.min(3600, Math.max(60, timeoutSeconds)),
            },
          }),
      TriggerNativeSaveAfterClientExit: false,
    },
    FarmhandProvisioner: {
      Enable: true,
      ManifestPath: join(material.sessionDirectory, "stardew-farmhand-manifest.json"),
      SessionToken: material.sessionToken,
      IntegrationVersion: material.integrationVersion,
      TimeoutSeconds: Math.min(300, Math.max(60, timeoutSeconds)),
    },
    WorldCreation: null,
    DeniedActions: [],
    DeniedActionFamilies: [],
    ExperimentalActions: experimental ? [action] : [],
    ActionPolicyVersion: 1,
  };
}

/**
 * Copies a private mods root under the run root, deploys the Release bundle to
 * both the SMAPI-loaded `Mods/GameBuddy` and the sidecar `GameBuddy`, and writes
 * the one config to both copies.
 */
export async function deployPairedLiveMods({
  sourceModsRoot = null,
  releaseDir,
  profileRoot,
  config,
  copy = cp,
  mkdirDirectory = mkdir,
  remove = rm,
  write = writeFile,
  exists = existsSync,
} = {}) {
  if (typeof profileRoot !== "string" || !isAbsolute(profileRoot)) throw new Error("paired_live_profile_root_invalid");
  if (typeof releaseDir !== "string" || !isAbsolute(releaseDir)) throw new Error("paired_live_release_dir_invalid");
  if (config === null || typeof config !== "object" || Array.isArray(config))
    throw new Error("paired_live_profile_config_invalid");
  const modsRoot = join(profileRoot, "Mods");
  const modDirectory = join(modsRoot, "GameBuddy");
  const sidecarDirectory = join(profileRoot, "GameBuddy");
  await remove(modsRoot, { recursive: true, force: true });
  await mkdirDirectory(modDirectory, { recursive: true });
  await mkdirDirectory(sidecarDirectory, { recursive: true });
  if (typeof sourceModsRoot === "string" && exists(sourceModsRoot)) {
    // The source root is a copy input only; the config and managed bundle are written below.
    await copy(sourceModsRoot, modsRoot, { recursive: true });
    await mkdirDirectory(modDirectory, { recursive: true });
    await mkdirDirectory(sidecarDirectory, { recursive: true });
  }
  for (const fileName of MOD_BUNDLE_FILE_NAMES) {
    const source = join(releaseDir, fileName);
    if (!exists(source)) throw new Error(`release_bundle_missing:${source}`);
    await copy(source, join(modDirectory, fileName));
    await copy(source, join(sidecarDirectory, fileName));
  }
  const serialized = `${JSON.stringify(config, null, 2)}\n`;
  await write(join(modDirectory, "config.json"), serialized, "utf8");
  await write(join(sidecarDirectory, "config.json"), serialized, "utf8");
  return Object.freeze({
    profileRoot,
    modsRoot,
    modDirectory,
    sidecarDirectory,
    configPath: join(modDirectory, "config.json"),
  });
}

/** The AI client's minimal environment: launch generation, window mode, and no inherited harness probe state. */
export function buildPairedLiveAiClientEnvironment({
  launchGeneration,
  windowMode,
  baseEnvironment = process.env,
} = {}) {
  if (typeof launchGeneration !== "string" || !IDENTIFIER.test(launchGeneration))
    throw new Error("paired_live_launch_generation_invalid");
  if (!validWindowMode(windowMode)) throw new Error("paired_live_window_mode_invalid");
  const environment = {};
  for (const [name, value] of Object.entries(baseEnvironment ?? {})) {
    const canonical = WINDOWS_ENVIRONMENT_KEYS.get(name.toUpperCase());
    if (canonical === undefined) continue;
    if (typeof value === "string" && value.length > 0 && !value.includes("\0")) environment[canonical] = value;
  }
  if (environment.SystemRoot === undefined || environment.WINDIR === undefined)
    throw new Error("paired_live_ai_client_environment_unavailable");
  environment.GAMEBUDDY_STARDEW_LAUNCH_GENERATION = launchGeneration;
  environment.GAMEBUDDY_WINDOW_MODE = windowMode;
  return Object.freeze(environment);
}

/** Spawns the paired AI client SMAPI and owns only that exact PID tree. */
export async function spawnPairedLiveAiClient({
  gamePath,
  modsRoot,
  launchGeneration,
  windowMode,
  stdoutPath,
  stderrPath,
  spawnProcess = spawn,
  terminateProcessTree,
  baseEnvironment = process.env,
  statPath = lstat,
  makeDirectory = mkdir,
  appendOutput = appendFileSync,
} = {}) {
  if (typeof gamePath !== "string" || !isAbsolute(gamePath)) throw new Error("paired_live_game_path_invalid");
  if (typeof modsRoot !== "string" || !isAbsolute(modsRoot)) throw new Error("paired_live_mods_root_invalid");
  if (typeof stdoutPath !== "string" || !isAbsolute(stdoutPath))
    throw new Error("paired_live_ai_client_log_path_invalid");
  if (typeof stderrPath !== "string" || !isAbsolute(stderrPath))
    throw new Error("paired_live_ai_client_log_path_invalid");
  if (typeof terminateProcessTree !== "function") throw new Error("paired_live_terminate_unavailable");
  const environment = buildPairedLiveAiClientEnvironment({ launchGeneration, windowMode, baseEnvironment });
  const smapiExecutable = join(gamePath, "StardewModdingAPI.exe");
  let state;
  try {
    state = await statPath(smapiExecutable);
  } catch {
    throw new Error("paired_live_smapi_executable_missing");
  }
  if (!state.isFile()) throw new Error("paired_live_smapi_executable_missing");
  await makeDirectory(dirname(stdoutPath), { recursive: true });
  await makeDirectory(dirname(stderrPath), { recursive: true });
  let child;
  try {
    child = spawnProcess(smapiExecutable, ["--mods-path", modsRoot], {
      cwd: gamePath,
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: windowMode === "background",
      detached: false,
    });
  } catch {
    throw new Error("paired_live_ai_client_spawn_failed");
  }
  if (!child || typeof child.once !== "function") throw new Error("paired_live_ai_client_spawn_failed");
  child.stdout?.on?.("data", (chunk) => {
    try {
      appendOutput(stdoutPath, String(chunk), "utf8");
    } catch {
      // Log projection is diagnostic only; the spawn itself is the authority.
    }
  });
  child.stderr?.on?.("data", (chunk) => {
    try {
      appendOutput(stderrPath, String(chunk), "utf8");
    } catch {
      // Same as stdout: never fail the launch over a diagnostic write.
    }
  });
  await new Promise((resolveSpawn, rejectSpawn) => {
    let settled = false;
    const onSpawn = () => {
      if (settled) return;
      settled = true;
      resolveSpawn();
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      rejectSpawn(new Error("paired_live_ai_client_spawn_failed"));
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
  });
  child.on?.("error", () => undefined);
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  let closePromise;
  return Object.freeze({
    pid: child.pid ?? null,
    child,
    stdoutPath,
    stderrPath,
    close: () => {
      if (closePromise !== undefined) return closePromise;
      closePromise = (async () => {
        if (exited) return true;
        if (!Number.isSafeInteger(child.pid) || child.pid <= 0) return true;
        try {
          return (await terminateProcessTree(child)) === true;
        } catch {
          return false;
        }
      })();
      return closePromise;
    },
  });
}

/** Parses the probe's NDJSON evidence and returns the first terminal failure stage, if any. */
export function parsePairedLiveProbeFailure(evidenceText) {
  for (const line of String(evidenceText ?? "").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    if (typeof parsed.stage === "string" && PROBE_FAILURE_STAGES.has(parsed.stage))
      return Object.freeze({
        stage: parsed.stage,
        reasonCode: typeof parsed.reasonCode === "string" ? parsed.reasonCode : "",
      });
  }
  return null;
}

/** Waits for the AI client's own readyToPlay marker, failing fast on a named probe refusal. */
export async function waitForPairedLiveAiClient({
  aiLogPath,
  evidencePath,
  marker = AI_CLIENT_READY_MARKER,
  timeoutMs,
  pollIntervalMs = DEFAULT_AI_POLL_INTERVAL_MS,
  readTextFile = readText,
  failureReason = () => null,
  now = Date.now,
  sleep = defaultSleep,
} = {}) {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs < 1)
    throw new Error("paired_live_ai_client_timeout_invalid");
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1)
    throw new Error("paired_live_ai_client_poll_invalid");
  const deadline = now() + timeoutMs;
  for (;;) {
    const recorded = failureReason();
    if (typeof recorded === "string" && recorded.length > 0) throw new Error(recorded);
    const rawLog = await readTextFile(aiLogPath);
    const log = rawLog.includes("\0") ? rawLog.replaceAll("\0", "") : rawLog;
    if (log.includes(marker)) return true;
    const failure = parsePairedLiveProbeFailure(await readTextFile(evidencePath));
    if (failure !== null)
      throw new Error(
        `paired_live_player_probe_${failure.stage}${failure.reasonCode.length > 0 ? `:${failure.reasonCode}` : ""}`,
      );
    if (now() >= deadline) throw new Error("paired_live_ai_client_ready_timeout");
    await sleep(pollIntervalMs);
  }
}

/** Waits for the Host-signed Farmhand manifest the smoke client must bind its scope to. */
export async function readPairedLiveFarmhandManifest({
  manifestPath,
  timeoutMs = 30_000,
  pollIntervalMs = 100,
  readTextFile = readText,
  now = Date.now,
  sleep = defaultSleep,
} = {}) {
  if (typeof manifestPath !== "string" || !isAbsolute(manifestPath))
    throw new Error("paired_live_farmhand_manifest_path_invalid");
  const deadline = now() + timeoutMs;
  for (;;) {
    const text = await readTextFile(manifestPath);
    if (text.length > 0) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const farmhandId = String(parsed.farmhandId ?? "");
        if (
          typeof parsed.saveId === "string" &&
          parsed.saveId.length > 0 &&
          typeof parsed.worldId === "string" &&
          parsed.worldId.length > 0 &&
          /^[0-9]{1,20}$/u.test(farmhandId) &&
          typeof parsed.companionId === "string" &&
          parsed.companionId.length > 0
        )
          return Object.freeze({
            saveId: parsed.saveId,
            worldId: parsed.worldId,
            farmhandId,
            companionId: parsed.companionId,
          });
      }
    }
    if (now() >= deadline) throw new Error("paired_live_farmhand_manifest_timeout");
    await sleep(pollIntervalMs);
  }
}

/** Parses the smoke runner's last JSON object carrying a string `state`. */
export function parsePairedLiveSmokeResult(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed !== null && typeof parsed === "object" && typeof parsed.state === "string") return parsed;
    } catch {
      // Not the smoke record; keep scanning backwards.
    }
  }
  return null;
}

/** Runs the existing action smoke runner against the AI client bridge config. */
export function spawnPairedLiveSmokeRunner({
  runnerFile,
  args,
  timeoutMs,
  cwd = REPOSITORY_ROOT,
  spawnProcess = spawn,
  terminateProcessTree,
} = {}) {
  if (typeof runnerFile !== "string" || runnerFile.length === 0 || runnerFile.includes("\0"))
    throw new Error("paired_live_smoke_runner_invalid");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("paired_live_smoke_timeout_invalid");
  return new Promise((resolveRun) => {
    const child = spawnProcess(process.execPath, [join(REPOSITORY_ROOT, "tools", runnerFile), ...args], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (exitCode, timedOut) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun({ exitCode, timedOut, stdout, stderr });
    };
    const timer = setTimeout(() => {
      if (typeof terminateProcessTree === "function") {
        void Promise.resolve(terminateProcessTree(child))
          .catch(() => false)
          .finally(() => finish(null, true));
        return;
      }
      try {
        child.kill?.();
      } catch {
        // Already gone.
      }
      finish(null, true);
    }, timeoutMs);
    child.stdout?.on?.("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on?.("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once?.("error", () => finish(null, false));
    child.once?.("close", (code) => finish(code, false));
  });
}

async function readPriorServiceInstanceId(discoveryPath) {
  try {
    const prior = await readExternalGameDiscoveryRecord(discoveryPath);
    return prior?.serviceInstanceId ?? null;
  } catch {
    return null;
  }
}

/**
 * One paired-live action gate over the player-launched topology.
 *
 * Returns the named outcome plus the run's own facts. It never claims a pass
 * without the action smoke runner's own `passed` verdict and a zero exit.
 */
export async function runPairedLivePlayerGate(plan, deps = {}) {
  const {
    restoreSave = restoreCleanPairedFixtureSave,
    prepareChannel = preparePairedHostPlayerChannel,
    deployMods = deployPairedLiveMods,
    startHostService = startPairedLiveHostService,
    launchExternalGame = launchExternalOperationalGame,
    waitForDiscovery = waitForFreshExternalGameDiscovery,
    readDiscovery = readExternalGameDiscoveryRecord,
    spawnAiClient = spawnPairedLiveAiClient,
    waitForAiClient = waitForPairedLiveAiClient,
    readFarmhandManifest = readPairedLiveFarmhandManifest,
    spawnSmoke = spawnPairedLiveSmokeRunner,
    terminateProcessTree = (child) => terminateOwnedProcessTree(child, { spawnProcess }),
    spawnProcess = spawn,
    baseEnvironment = process.env,
    now = () => Date.now,
    sleep = defaultSleep,
  } = deps;

  const action = plan.action;
  const scenario = plan.scenario;
  const windowMode = plan.windowMode;
  const timeoutSeconds = plan.timeoutSeconds;
  const saveName = plan.saveName ?? DEFAULT_PAIRED_SAVE_NAME;
  const companionId = plan.companionId ?? DEFAULT_COMPANION_ID;
  const farmhandName = plan.farmhandName ?? DEFAULT_FARMHAND_NAME;
  const requireFixtureLiveLocale = plan.requireFixtureLiveLocale ?? DEFAULT_REQUIRE_FIXTURE_LIVE_LOCALE;
  const startedAt = now();
  const runRoot = plan.runRoot ?? join(plan.fixtureRoot, `paired-${action}-${startedAt}`);
  const discoveryPath = join(runRoot, "player-launched-service.json");
  const evidencePath = join(runRoot, "player-launch-evidence.jsonl");
  const sessionRoot = join(runRoot, "session");
  const logsRoot = join(runRoot, "probe", "logs");
  const aiLogPath = join(logsRoot, "ai-client.stdout.log");
  const aiErrorLogPath = join(logsRoot, "ai-client.stderr.log");
  const sourceModsRoot = plan.sourceModsRoot ?? join(plan.fixtureRoot, "mods");
  const requiresHostPlayerChannel = plan.requiresHostPlayerChannel === true;
  const hostPlayerScript =
    plan.hostPlayerScript ?? (requiresHostPlayerChannel ? join(runRoot, "host-player-script.json") : null);
  const hostPlayerScriptRecords =
    plan.hostPlayerScriptRecords ??
    (requiresHostPlayerChannel ? join(runRoot, "host-player-script-records.jsonl") : null);

  let hostService;
  let external;
  let aiClient;
  let aiConfigPath;
  let aiConfig;
  let activeMaterial;
  let aiFailure;
  let aiStopFailed = false;
  let externalCloseFailed = false;
  let hostCloseFailed = false;
  let discoveryServiceInstanceId = null;
  let restoreFacts = {
    fixtureRestored: false,
    saveRestored: false,
    note: "the run refused before any fixture operation",
  };

  try {
    await mkdir(runRoot, { recursive: true });
    if (plan.expectedFarmhandId === undefined) restoreSave({ saveName });
    if (hostPlayerScript !== null) prepareChannel({ hostPlayerScript, hostPlayerScriptRecords });
    restoreFacts = {
      fixtureRestored: true,
      saveRestored: plan.expectedFarmhandId !== undefined,
      note: "private profile copies live under the run root; the paired template was restored only when minting a binding",
    };

    const playerConfig = buildPairedLivePlayerConfig({
      action,
      scenario,
      saveName,
      windowMode,
      timeoutSeconds,
      requireFixtureLiveLocale,
      hostPlayerScript,
      hostPlayerScriptRecords,
      companionId,
    });
    const playerProfile = await deployMods({
      sourceModsRoot,
      releaseDir: plan.releaseDir,
      profileRoot: join(runRoot, "input", "player"),
      config: playerConfig,
    });

    const priorServiceInstanceId = await readPriorServiceInstanceId(discoveryPath);
    hostService = await startHostService({
      sessionRoot,
      discoveryPath,
      companion: Object.freeze({
        id: companionId,
        farmhandName,
        favoriteThing: DEFAULT_FAVORITE_THING,
        integrationVersion: DEFAULT_INTEGRATION_VERSION,
      }),
      launchAiClient: async (material) => {
        try {
          const pipeName = `gamebuddy-paired-${randomUUID().replaceAll("-", "")}`;
          const bridgeToken = randomBytes(32).toString("base64url");
          aiConfig = buildPairedLiveAiClientConfig({
            material,
            action,
            scenario,
            saveName,
            windowMode,
            experimental: plan.experimental === true,
            expectedFarmhandId: plan.expectedFarmhandId,
            pipeName,
            bridgeToken,
            timeoutSeconds,
            hostPlayerScript,
            hostPlayerScriptRecords,
          });
          const aiProfile = await deployMods({
            sourceModsRoot,
            releaseDir: plan.releaseDir,
            profileRoot: join(material.sessionDirectory, "ai-client"),
            config: aiConfig,
          });
          aiConfigPath = aiProfile.configPath;
          activeMaterial = material;
          aiClient = await spawnAiClient({
            gamePath: plan.gamePath,
            modsRoot: aiProfile.modsRoot,
            launchGeneration: material.launchGeneration,
            windowMode,
            stdoutPath: aiLogPath,
            stderrPath: aiErrorLogPath,
            spawnProcess,
            terminateProcessTree,
            baseEnvironment,
          });
          return Object.freeze({ ok: true });
        } catch (error) {
          aiFailure = safeReasonCode(error);
          return Object.freeze({ ok: false, reasonCode: aiFailure });
        }
      },
      stopAiClient: async () => {
        if (aiClient === undefined) return;
        const current = aiClient;
        aiClient = undefined;
        if ((await current.close()) !== true) aiStopFailed = true;
      },
    });

    await waitForDiscovery({
      discoveryPath,
      previousServiceInstanceId: priorServiceInstanceId,
      timeoutMs: plan.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS,
      pollIntervalMs: plan.discoveryPollIntervalMs ?? DEFAULT_DISCOVERY_POLL_INTERVAL_MS,
      readDiscovery,
    });
    discoveryServiceInstanceId = hostService.serviceInstanceId;

    const externalConfig = buildPairedLiveExternalGameConfig({
      mode: "launch",
      discoveryPath,
      gameRoot: plan.gamePath,
      modsPath: playerProfile.modsRoot,
      saveSlot: saveName,
      evidencePath,
      serviceHoldMs: Math.min(MAX_SERVICE_HOLD_MS, Math.max(MIN_SERVICE_HOLD_MS, timeoutSeconds * 1_000)),
      ...(plan.probeDelayMs === undefined ? {} : { probeDelayMs: plan.probeDelayMs }),
    });
    external = await launchExternalGame({
      config: externalConfig,
      windowMode,
      spawnProcess,
      terminateProcessTree,
      baseEnvironment,
    });
    if (!external || typeof external.close !== "function")
      throw new Error("paired_live_external_game_launcher_unavailable");

    await waitForAiClient({
      aiLogPath,
      evidencePath,
      marker: AI_CLIENT_READY_MARKER,
      timeoutMs: timeoutSeconds * 1_000,
      failureReason: () => aiFailure ?? null,
      now,
      sleep,
    });
    if (typeof aiConfigPath !== "string" || aiConfigPath.length === 0)
      throw new Error("paired_live_ai_client_config_missing");
    if (activeMaterial === undefined || aiConfig === undefined) throw new Error("paired_live_ai_client_config_missing");
    const manifest = await readFarmhandManifest({
      manifestPath: join(activeMaterial.sessionDirectory, "stardew-farmhand-manifest.json"),
      timeoutMs: timeoutSeconds * 1_000,
      now,
      sleep,
    });
    if (manifest.companionId !== companionId) throw new Error("paired_live_farmhand_companion_mismatch");
    if (plan.expectedFarmhandId !== undefined && manifest.farmhandId !== String(plan.expectedFarmhandId))
      throw new Error("paired_live_farmhand_id_mismatch");
    const smokeConfigPath = join(runRoot, "smoke-client-config.json");
    await writeFile(
      smokeConfigPath,
      `${JSON.stringify(
        {
          ...aiConfig,
          SaveId: manifest.saveId,
          WorldId: manifest.worldId,
          PlayerId: manifest.farmhandId,
          CompanionId: manifest.companionId,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const smokeArgs = ["--client-config", smokeConfigPath];
    if (hostPlayerScript !== null) {
      smokeArgs.push("--host-player-script", hostPlayerScript, "--host-player-script-records", hostPlayerScriptRecords);
    }
    if (typeof plan.hostSleepLifecycleEvidence === "string" && plan.hostSleepLifecycleEvidence.length > 0)
      smokeArgs.push("--host-night-evidence", plan.hostSleepLifecycleEvidence);

    const smokeRun = await spawnSmoke({
      runnerFile: plan.runnerFile,
      args: smokeArgs,
      timeoutMs: (timeoutSeconds + SMOKE_TIMEOUT_GRACE_SECONDS) * 1_000,
      spawnProcess,
      terminateProcessTree,
    });
    if (smokeRun.timedOut === true) throw new Error("paired_live_smoke_timeout");
    const smokeResult = parsePairedLiveSmokeResult(smokeRun.stdout);
    const smokePassed = smokeResult?.state === "passed" && smokeRun.exitCode === 0;
    const reasonCode = smokePassed
      ? typeof smokeResult.reasonCode === "string" && smokeResult.reasonCode.length > 0
        ? smokeResult.reasonCode
        : "action_passed"
      : typeof smokeResult?.reasonCode === "string" && smokeResult.reasonCode.length > 0
        ? smokeResult.reasonCode
        : smokeResult === null
          ? "paired_live_smoke_result_missing"
          : `paired_live_smoke_${smokeResult.state}`;
    const smokeFacts = Object.freeze({
      exitCode: smokeRun.exitCode,
      timedOut: false,
      state: smokeResult?.state ?? null,
      reasonCode: smokeResult?.reasonCode ?? null,
      result: smokeResult,
      stderrTail: smokeRun.stderr.slice(-800),
    });
    const outcome = {
      state: smokePassed ? "passed" : smokeResult === null ? "blocked" : "failed",
      reasonCode,
      action,
      scenario,
      runner: plan.runnerFile,
      topology: "player_launched_external_game",
      runRoot,
      discoveryPath,
      probeEvidencePath: evidencePath,
      hostServiceInstanceId: hostService.serviceInstanceId,
      discoveryServiceInstanceId,
      smoke: smokeFacts,
    };
    await cleanup();
    return finalize(outcome);
  } catch (error) {
    const outcome = {
      state: "blocked",
      reasonCode: safeReasonCode(error),
      action,
      scenario,
      runner: plan.runnerFile,
      topology: "player_launched_external_game",
      runRoot,
      discoveryPath,
      probeEvidencePath: evidencePath,
      hostServiceInstanceId: hostService?.serviceInstanceId ?? null,
      discoveryServiceInstanceId,
      smoke: null,
    };
    await cleanup();
    return finalize(outcome);
  }

  async function cleanup() {
    if (aiClient !== undefined) {
      const current = aiClient;
      aiClient = undefined;
      try {
        if ((await current.close()) !== true) aiStopFailed = true;
      } catch {
        aiStopFailed = true;
      }
    }
    if (hostService !== undefined) {
      const current = hostService;
      hostService = undefined;
      try {
        if ((await current.close()) === false) hostCloseFailed = true;
      } catch {
        hostCloseFailed = true;
      }
    }
    if (external !== undefined) {
      const current = external;
      external = undefined;
      try {
        if ((await current.close()) !== true) externalCloseFailed = true;
      } catch {
        externalCloseFailed = true;
      }
    }
  }

  function finalize(outcome) {
    const cleanupFacts = Object.freeze({
      externalClosed: externalCloseFailed !== true,
      hostServiceClosed: hostCloseFailed !== true,
      aiClientStopped: aiStopFailed !== true,
    });
    const clean = cleanupFacts.externalClosed && cleanupFacts.hostServiceClosed && cleanupFacts.aiClientStopped;
    const finalOutcome =
      clean || outcome.state !== "passed"
        ? outcome
        : {
            ...outcome,
            state: "blocked",
            reasonCode: "paired_live_teardown_failure",
          };
    return Object.freeze({
      ...finalOutcome,
      cleanup: cleanupFacts,
      restore: restoreFacts,
    });
  }
}

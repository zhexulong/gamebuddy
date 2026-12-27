/**
 * Programmatic entry for a MULTIPLAYER live-run LOOP (design:
 * `design/architecture/stardew-multiplayer-live-run-loop.md`).
 *
 * WHAT THIS STARTS, AND WHY IT REUSES THE GATE'S DRIVER
 * ----------------------------------------------------
 * The topology order is load-bearing and already owned by
 * `tools/run-stardew-shared-world-action.ps1` (host launch -> native LAN world ->
 * signed attachment -> AI-client launch -> bridge readiness -> `-SmokeScript` ->
 * teardown of both games). That is the same form `tools/run-stardew-multiplayer-gate.mjs`
 * uses for a one-shot action gate, and the gate's own header explains why it drives
 * the shared-world driver rather than the Preview launcher (the bridge accepts ONE
 * consumer, so a Preview would own the slot).
 *
 * A loop differs from a gate in exactly two ways, and neither changes the topology:
 *   * the runner is long-lived and measured over time, not reduced to a verdict;
 *   * the run root is KEPT, because the trace IS the deliverable
 *     (`design/handbook/live-run-patterns.md:12-28`: a live run's product is a
 *    体检 trace, not a verdict).
 *
 * It grants no capability, changes no action contract, and publishes no decision.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { auditGameThreadCost, traceFiles } from "../gates/data/check-live-run-game-thread-cost.mjs";
import { auditToolRefusals } from "../gates/data/check-live-run-tool-refusals.mjs";
import { resolveStardewFixtureRoots } from "../packages/stardew-tooling/src/stardew-fixture-roots.mjs";
import { harvestFrictionFromRun } from "./harvest-stardew-friction.mjs";
import { deployedModuleVerdict } from "./lib/deployed-module-identity.mjs";
import { diskSpace, MIN_FREE_BYTES } from "./lib/disk-space.mjs";
import { CHECKPOINT_NAME_PATTERN, restoreCheckpoint } from "./lib/live-checkpoint.mjs";
import { formatTimeAttribution, timeAttribution } from "./lib/live-run-time-attribution.mjs";
import { commitVerdictFrom, MIN_FREE_COMMIT_BYTES, readCommitCharge } from "./lib/memory-headroom.mjs";
import { collectModTraces } from "./lib/mod-trace-collection.mjs";
import { parseCoPlayerMode } from "./lib/paired-coplayer-agent.mjs";
import { parsePairedDaysOption } from "./lib/paired-companion-multiday.mjs";
import { readRunLiveness } from "./lib/run-liveness.mjs";
import { preparePairedHostPlayerChannel } from "./lib/stardew-host-player-script.mjs";
import { restoreCleanPairedFixtureSave } from "./lib/stardew-paired-fixture-save.mjs";
import {
  SPATIAL_TACIT_HISTORIAN_FOLD_ENV,
  spatialTacitNeedsHistorianFoldEnv,
} from "./live-run/stardew/spatial-tacit-multiday.mjs";
import { cleanOutputLines } from "./lib/subprocess-output.mjs";
import { armGateProfiles, parseDriverResult } from "./run-stardew-multiplayer-gate.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DRIVER = join(REPOSITORY_ROOT, "tools", "run-stardew-shared-world-action.ps1");
const PAIRED_COMPANION_RUNNER = "run-stardew-native-local-player-paired-companion-live-run.mjs";
const LOOP_RUNNER = "run-stardew-native-local-player-multiplayer-live-loop-smoke.mjs";
/** Re-exported so callers of the loop keep one import for the paired fixture restore. */
export { restoreCleanPairedFixtureSave };
/**
 * THE PAIRED COMPANION RUN, and the driver table row that names the world it arms.
 *
 * `run-stardew-native-local-player-paired-companion-live-run.mjs` stages two bodies on one shared world: the Host player
 * through the fixture's own record-stream lane and the companion through her own model turn. It cannot be started like
 * the loop runner, for two reasons that are both FACTS ABOUT ITS WORLD rather than preferences:
 *   * the world it needs is `native_paired_companion_v1`, which only the driver's own `$ACTION_SETUP` table names - so
 *     the loop passes `-Action` for this runner and lets the table stay the single authority for the scenario;
 *   * two of its four slices drive the Host player, so the driver must be given the script and records paths. They are
 *     allocated under the trace root, because the trace is the deliverable and the report can then name them.
 */
/** The runners that need the paired world, and therefore the driver action that arms it. */
const PAIRED_RUNNERS = Object.freeze([PAIRED_COMPANION_RUNNER, "run-stardew-paired-channel-smoke.mjs"]);
const PAIRED_DRIVER_ACTION = "paired_companion";
const PAIRED_DRIVER_ACTIONS = Object.freeze([
  PAIRED_DRIVER_ACTION,
  "paired_companion_resume",
  "paired_evening_leisure",
  "paired_harvest_replant_keg_ship",
]);
const PAIRED_ACTIONS_PRESERVING_WORLD = Object.freeze(["paired_companion_resume"]);
const HASHED_CONTEXT_KEY = /^[0-9a-f]{64}$/u;
/**
 * Where the two runners put their own record, and what shape it has. `paired-report.json` carries the four slice
 * verdicts; `loop-report.json` carries the tail instrumentation. A run writes exactly one of them.
 */
const LOOP_REPORT_FILE = "loop-report.json";
const PAIRED_REPORT_FILE = "paired-report.json";
const DEFAULT_RELEASE_DIR = join(REPOSITORY_ROOT, "integrations", "stardew", "bin", "Release", "net6.0");
/**
 * `send_multiplayer_chat` is the ONLY action the loop needs the AI profile to opt
 * into: it is Experimental, and it is how a `say` step reaches the world's chat.
 * `move_to_tile` is published, so it needs no opt-in. The Host fixture is the
 * chat scenario the multiplayer gate already uses for this action.
 */
const LOOP_ACTION = "send_multiplayer_chat";
/**
 * NO experimental opt-in, and that is a fact about the actions rather than a preference: both actions a loop uses are
 * PUBLISHED -- `send_multiplayer_chat` is `FarmhandActionLifecycle.LiveVerified` (`FarmhandActionDefinitions.cs`) and
 * `move_to_tile` likewise -- so listing one under `ExperimentalActions` makes the AI profile's policy invalid, and the
 * client logs "rejected Stardew Game Action policy ... ExperimentalActions may [only name experimental candidates]"
 * and never advances a fixture tick. Measured on a real run.
 */
const LOOP_ACTION_IS_EXPERIMENTAL = false;
// EMPTY is not a placeholder: HostAutomationConfig.IsValid (ModConfig.cs:347-353) accepts an empty
// FixtureScenario or one of 25 hard-coded values, and a loop needs no world precondition beyond the farmhand’s
// own cabin. The driver’s own $ACTION_SETUP uses scenario = "" for exactly that shape. A named scenario outside
// that list makes the Host log "rejected the HostAutomation fixture configuration" and never load the world.
const LOOP_SCENARIO = "";

const REQUIRED_ARGUMENTS = Object.freeze(["--game-path", "--save-name"]);
const OPTIONAL_ARGUMENTS = Object.freeze([
  "--plan",
  "--trace-root",
  "--duration-seconds",
  "--scenario",
  "--runner",
  "--release-dir",
  "--profile-root",
  "--run-root",
  "--timeout-seconds",
  "--slices",
  "--days",
  "--start-day",
  "--run-offset",
  "--coplayer-mode",
  "--paired-action",
  "--advanced-farm",
  "--host-follow-companion",
  // OPTIONAL BECAUSE A FRESH WORLD HAS NOBODY TO NAME YET: the id is minted by the first join (`-ProvisionNewBinding`), and every later run
  // passes the id that minting reported. Left out of this list it became an unknown argument and the loop refused the exact value it had
  // just been asked to produce (measured 2026-11-27).
  "--expected-farmhand-id",
  "--skip-native-save-after-binding",
  "--from-checkpoint",
  "--checkpoint-store",
]);

/** Parse the CLI into the exact request shape; every refusal is a stable code. */
export function parseLoopArgs(argv = process.argv.slice(2)) {
  const values = new Map();
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (!(REQUIRED_ARGUMENTS.includes(key) || OPTIONAL_ARGUMENTS.includes(key)))
      throw new Error(`invalid_multiplayer_loop_argument:${key}`);
    if (values.has(key)) throw new Error(`invalid_multiplayer_loop_argument:${key}`);
    if (key === "--advanced-farm" || key === "--host-follow-companion") {
      const next = argv[index + 1];
      const explicit = next === "true" || next === "false";
      values.set(key, explicit ? next : "true");
      if (explicit) index++;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`missing_multiplayer_loop_value:${key.slice(2)}`);
    values.set(key, value);
    index++;
  }
  for (const key of REQUIRED_ARGUMENTS)
    if (!values.has(key)) throw new Error(`missing_multiplayer_loop_argument:${key.slice(2)}`);

  const gamePath = values.get("--game-path");
  const expectedFarmhandId = values.get("--expected-farmhand-id");
  const saveName = values.get("--save-name");
  if (!isAbsolute(gamePath)) throw new Error("invalid_multiplayer_loop_game_path");
  if (expectedFarmhandId !== undefined && !/^-?[0-9]{6,20}$/u.test(expectedFarmhandId))
    throw new Error("invalid_multiplayer_loop_expected_farmhand_id");
  if (!/^GameBuddyFixture[A-Za-z0-9_-]{1,96}$/u.test(saveName)) throw new Error("invalid_multiplayer_loop_save_name");

  const plan = values.get("--plan") ?? null;
  if (plan !== null && !existsSync(plan)) throw new Error("multiplayer_loop_plan_missing");
  const fromCheckpoint = values.get("--from-checkpoint") ?? null;
  if (fromCheckpoint !== null && !CHECKPOINT_NAME_PATTERN.test(fromCheckpoint))
    throw checkpointRefusal("invalid_multiplayer_loop_checkpoint_name", { name: fromCheckpoint });
  const checkpointStore = values.get("--checkpoint-store") ?? null;
  const durationSeconds = Number(values.get("--duration-seconds") ?? 0);
  if (!Number.isSafeInteger(durationSeconds) || durationSeconds < 0 || durationSeconds > 7_200)
    throw new Error("invalid_multiplayer_loop_duration_seconds");
  const releaseDir = values.get("--release-dir") ?? DEFAULT_RELEASE_DIR;
  if (!isAbsolute(releaseDir)) throw new Error("invalid_multiplayer_loop_release_dir");
  // A WALL-CLOCK BUDGET DOES NOT SELECT A RUNNER. MEASURED round 95e6d4a2: `--duration-seconds 1200` was passed beside an
  // explicit `--runner`, and only the explicit flag kept the run on the paired companion runner - the time budget alone was
  // read as "this is a smoke run". How long to run and WHAT to run are two facts, and `--days` is already the second one's
  // own knob; a caller that passes only a time budget now gets the same runner it would have got without it.
  const explicitSmokeMode = values.has("--plan") || values.has("--scenario");
  const rawRunner = values.get("--runner") ?? (explicitSmokeMode ? LOOP_RUNNER : PAIRED_COMPANION_RUNNER);
  // `run-stardew-shared-world-action.ps1` joins `-SmokeScript` onto `tools/`, so strip a leading `tools/` prefix
  // when a caller passes a repo-relative runner path instead of a bare filename.
  const runner = rawRunner.replace(/^(?:\.[\\/])?tools[\\/]/u, "");
  const timeoutSeconds = Number(values.get("--timeout-seconds") ?? (isPairedRunner(runner) ? 3_600 : 900));
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 60 || timeoutSeconds > 7_200)
    throw new Error("invalid_multiplayer_loop_timeout_seconds");
  const days = values.has("--days") ? parsePairedDaysOption(values.get("--days")) : null;
  const startDay = values.has("--start-day") ? Number(values.get("--start-day")) : 1;
  if (!Number.isSafeInteger(startDay) || startDay < 1 || (days !== null && startDay > days)) {
    throw new Error(`invalid_multiplayer_loop_start_day:${String(values.get("--start-day") ?? startDay)}`);
  }
  const runOffset = values.has("--run-offset") ? Number(values.get("--run-offset")) : null;
  if (runOffset !== null && (!Number.isSafeInteger(runOffset) || runOffset < 0)) {
    throw new Error(`invalid_multiplayer_loop_run_offset:${String(values.get("--run-offset"))}`);
  }
  if (runOffset !== null && !isPairedRunner(runner))
    throw new Error("multiplayer_loop_run_offset_requires_paired_runner");
  const coplayerMode = values.has("--coplayer-mode") ? parseCoPlayerMode(values.get("--coplayer-mode")) : null;
  if (coplayerMode !== null && !isPairedRunner(runner))
    throw new Error("multiplayer_loop_coplayer_mode_requires_paired_runner");
  const advancedFarm = values.has("--advanced-farm") && values.get("--advanced-farm") === "true";
  if (advancedFarm && !isPairedRunner(runner)) throw new Error("multiplayer_loop_advanced_farm_requires_paired_runner");
  const hostFollowCompanion = values.has("--host-follow-companion") && values.get("--host-follow-companion") === "true";
  if (hostFollowCompanion && !isPairedRunner(runner))
    throw new Error("multiplayer_loop_host_follow_requires_paired_runner");
  const scenario = values.get("--scenario") ?? LOOP_SCENARIO;
  if (isPairedRunner(runner) && values.has("--duration-seconds"))
    throw new Error("multiplayer_loop_paired_uses_days_not_duration_seconds");
  if (!isPairedRunner(runner) && values.has("--days")) throw new Error("multiplayer_loop_days_requires_paired_runner");
  if (!isPairedRunner(runner) && values.has("--start-day"))
    throw new Error("multiplayer_loop_days_requires_paired_runner");
  // THE PAIRED RUN NAMES ITS WORLD IN THE DRIVER'S TABLE. Accepting `--scenario` here as well would be a second
  // spelling of one fact, and the driver overrides the profile's value from the table anyway - so a flag that looked
  // honoured and was not is refused by name instead.
  if (isPairedRunner(runner) && scenario.length > 0)
    throw new Error("multiplayer_loop_paired_scenario_comes_from_the_driver_table");
  const defaultPairedAction = fromCheckpoint !== null ? PAIRED_ACTIONS_PRESERVING_WORLD[0] : PAIRED_DRIVER_ACTION;
  const pairedAction = values.get("--paired-action") ?? (isPairedRunner(runner) ? defaultPairedAction : null);
  if (pairedAction !== null && !isPairedRunner(runner))
    throw new Error(`invalid_multiplayer_loop_paired_action_non_paired_runner:${pairedAction}`);
  if (pairedAction !== null && !PAIRED_DRIVER_ACTIONS.includes(pairedAction))
    throw new Error(`invalid_multiplayer_loop_paired_action:${pairedAction}`);
  if (fromCheckpoint !== null && pairedAction !== null && !PAIRED_ACTIONS_PRESERVING_WORLD.includes(pairedAction))
    throw checkpointRefusal("multiplayer_loop_checkpoint_requires_preserve_world", {
      checkpointName: fromCheckpoint,
      pairedAction,
      allowedActions: PAIRED_ACTIONS_PRESERVING_WORLD,
    });

  return Object.freeze({
    gamePath,
    expectedFarmhandId,
    saveName,
    plan,
    durationSeconds,
    scenario,
    pairedAction,
    runner,
    releaseDir,
    profileRoot: values.get("--profile-root") ?? null,
    runRoot: values.get("--run-root") ?? null,
    traceRoot: values.get("--trace-root") ?? null,
    timeoutSeconds,
    slices: values.get("--slices") ?? null,
    days,
    startDay,
    runOffset,
    coplayerMode,
    advancedFarm,
    hostFollowCompanion,
    fromCheckpoint,
    checkpointStore,
    skipNativeSaveAfterBinding: values.get("--skip-native-save-after-binding") === "true",
  });
}

/**
 * Whether this request is the paired companion run. `--runner` is a FILE NAME the driver resolves against its own
 * directory, so the comparison is on the last path segment.
 */
export function effectivePairedRunOffset({ requestRunOffset = null, checkpointTotalDays = null } = {}) {
  if (requestRunOffset !== null) return requestRunOffset;
  if (Number.isSafeInteger(checkpointTotalDays) && checkpointTotalDays > 1) return 1;
  return null;
}

export function isPairedRunner(runner) {
  return typeof runner === "string" && PAIRED_RUNNERS.includes(runner.split(/[\\/]/u).pop());
}

const DEPLOYMENT_MANIFEST_KEYS = Object.freeze([
  "schemaVersion",
  "topology",
  "runtimeRoot",
  "principal",
  "bootstrapOperationId",
  "authorityGeneration",
]);
const DEPLOYMENT_PRINCIPAL_KEYS = Object.freeze(["continuityId", "companionId", "playerId"]);
const DEPLOYMENT_MANIFEST_TOPOLOGY = "independent_chat_and_game_surfaces";
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const FARMHAND_ID = /^-?[0-9]{6,20}$/u;
const GAME_SAVE_NAME = /^GameBuddyFixture[A-Za-z0-9_-]{1,96}$/u;

function checkpointRefusal(code, detail) {
  const error = new Error(detail === undefined ? code : `${code}: ${JSON.stringify(detail)}`);
  error.code = code;
  if (detail !== undefined) error.detail = detail;
  return error;
}

function validateRuntimeManifest(value, path) {
  const invalid = (reason) =>
    checkpointRefusal("multiplayer_loop_checkpoint_runtime_manifest_invalid", { path, reason });
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalid("not_an_object");
  if (
    Object.keys(value).length !== DEPLOYMENT_MANIFEST_KEYS.length ||
    !DEPLOYMENT_MANIFEST_KEYS.every((key) => Object.hasOwn(value, key))
  )
    throw invalid("top_level_keys");
  if (value.schemaVersion !== 2) throw invalid("schema_version");
  if (value.topology !== DEPLOYMENT_MANIFEST_TOPOLOGY) throw invalid("topology");
  if (typeof value.runtimeRoot !== "string" || !isAbsolute(value.runtimeRoot)) throw invalid("runtime_root");
  const principal = value.principal;
  if (
    principal === null ||
    typeof principal !== "object" ||
    Array.isArray(principal) ||
    Object.keys(principal).length !== DEPLOYMENT_PRINCIPAL_KEYS.length ||
    !DEPLOYMENT_PRINCIPAL_KEYS.every((key) => Object.hasOwn(principal, key))
  )
    throw invalid("principal_keys");
  if (!DEPLOYMENT_PRINCIPAL_KEYS.every((key) => typeof principal[key] === "string" && OPAQUE_ID.test(principal[key])))
    throw invalid("principal_identifiers");
  if (typeof value.bootstrapOperationId !== "string" || !OPAQUE_ID.test(value.bootstrapOperationId))
    throw invalid("bootstrap_operation_id");
  if (!Number.isSafeInteger(value.authorityGeneration) || value.authorityGeneration <= 0)
    throw invalid("authority_generation");
  return value;
}

function readJsonObject(path) {
  if (typeof path !== "string" || !existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, ""));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    throw checkpointRefusal("multiplayer_loop_checkpoint_runtime_manifest_invalid", {
      path,
      reason: "unreadable_json",
    });
  }
}

function readCompanionIdFromSourceRun(sourceRunDir) {
  if (typeof sourceRunDir !== "string" || sourceRunDir.length === 0) return null;
  for (const relativePath of [
    ["input", "host", "GameBuddy", "config.json"],
    ["input", "host", "Mods", "GameBuddy", "config.json"],
  ]) {
    const path = join(resolve(sourceRunDir), ...relativePath);
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, ""));
      const companionId = parsed?.CompanionId;
      if (typeof companionId === "string" && OPAQUE_ID.test(companionId)) return companionId;
    } catch {
      // An unreadable optional profile config yields no companion id guess.
    }
  }
  return null;
}

function checkpointContinuityIdOf(manifest) {
  return typeof manifest.continuityId === "string" && manifest.continuityId.trim().length > 0
    ? manifest.continuityId.trim()
    : null;
}

function normalizeCheckpointFarmhandId(manifest) {
  const raw = manifest.expectedFarmhandId;
  if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
  if (typeof raw === "number" && Number.isSafeInteger(raw)) return String(raw);
  return null;
}

function computeContextIdentityKey(principal) {
  return createHash("sha256")
    .update([principal.playerId, principal.companionId, principal.continuityId].join("\u001f"))
    .digest("hex");
}

function extractCheckpointDbContextKey(manifest) {
  const relPath = manifest?.db?.relPath;
  if (typeof relPath !== "string") return null;
  const match = /^runtime-root[\\/]contexts[\\/]([^\\/]+)[\\/]/u.exec(relPath);
  if (match === null) return null;
  return HASHED_CONTEXT_KEY.test(match[1]) ? match[1] : null;
}

function restoreRuntimeManifest({ manifest, runRoot, warnings }) {
  const restoredRuntimeRoot = resolve(join(runRoot, "runtime-root"));
  const restoredManifestPath = join(restoredRuntimeRoot, "manifest.json");
  const checkpointDbContextKey = extractCheckpointDbContextKey(manifest);
  const candidates = [
    restoredManifestPath,
    ...(typeof manifest.sourceRuntimeRoot === "string" && manifest.sourceRuntimeRoot.length > 0
      ? [join(resolve(manifest.sourceRuntimeRoot), "manifest.json")]
      : []),
    ...(typeof manifest.sourceRunDir === "string" && manifest.sourceRunDir.length > 0
      ? [join(resolve(manifest.sourceRunDir), "runtime-root", "manifest.json")]
      : []),
  ];
  let sourcePath = null;
  let raw = null;
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const parsed = readJsonObject(candidate);
    if (parsed === null)
      throw checkpointRefusal("multiplayer_loop_checkpoint_runtime_manifest_invalid", {
        path: candidate,
        reason: "not_an_object",
      });
    validateRuntimeManifest(parsed, candidate);
    sourcePath = candidate;
    raw = parsed;
    break;
  }
  let synthesized = false;
  if (raw === null) {
    if (checkpointDbContextKey !== null) {
      throw checkpointRefusal("multiplayer_loop_checkpoint_runtime_manifest_missing", {
        checkpointName: manifest.name,
        runRoot,
        checkpointDbContextKey,
        reason: "cannot_synthesize_principal_for_hashed_context_dir",
      });
    }
    const checkpointContinuityId = checkpointContinuityIdOf(manifest);
    const expectedFarmhandId = normalizeCheckpointFarmhandId(manifest);
    if (checkpointContinuityId === null || expectedFarmhandId === null || !OPAQUE_ID.test(expectedFarmhandId))
      throw checkpointRefusal("multiplayer_loop_checkpoint_runtime_manifest_missing", {
        checkpointName: manifest.name,
        runRoot,
      });
    raw = validateRuntimeManifest(
      {
        schemaVersion: 2,
        topology: DEPLOYMENT_MANIFEST_TOPOLOGY,
        runtimeRoot: restoredRuntimeRoot,
        principal: {
          continuityId: checkpointContinuityId,
          companionId: readCompanionIdFromSourceRun(manifest.sourceRunDir) ?? "gamebuddy-farmhand",
          playerId: expectedFarmhandId,
        },
        bootstrapOperationId: `multiplayer-loop-${Date.now()}`,
        authorityGeneration: 1,
      },
      restoredManifestPath,
    );
    synthesized = true;
    warnings.push(
      `runtime_manifest_synthesized_from_checkpoint: restored checkpoint carried no runtime-root/manifest.json and no source manifest was readable; rebuilt a v2 manifest from checkpoint continuity ${checkpointContinuityId}`,
    );
  }
  if (checkpointDbContextKey !== null) {
    const derivedContextKey = computeContextIdentityKey(raw.principal);
    if (derivedContextKey !== checkpointDbContextKey) {
      throw checkpointRefusal("multiplayer_loop_checkpoint_identity_key_mismatch", {
        checkpointName: manifest.name,
        expectedContextKey: checkpointDbContextKey,
        derivedContextKey,
        principal: raw.principal,
        manifestPath: sourcePath,
      });
    }
  }
  const checkpointContinuityId = checkpointContinuityIdOf(manifest);
  const runtimeContinuityId = raw.principal.continuityId;
  if (checkpointContinuityId !== null && checkpointContinuityId !== runtimeContinuityId)
    throw checkpointRefusal("multiplayer_loop_checkpoint_continuity_mismatch", {
      checkpointContinuityId,
      runtimeContinuityId,
      path: sourcePath,
    });
  if (!synthesized && sourcePath !== restoredManifestPath) {
    warnings.push(
      `runtime_manifest_recovered_from_source: restored checkpoint did not carry runtime-root/manifest.json; principal recovered from ${sourcePath}`,
    );
  }
  const updated = Object.freeze({
    schemaVersion: raw.schemaVersion,
    topology: raw.topology,
    runtimeRoot: restoredRuntimeRoot,
    principal: Object.freeze({ ...raw.principal }),
    bootstrapOperationId: raw.bootstrapOperationId,
    authorityGeneration: raw.authorityGeneration,
  });
  if (synthesized || sourcePath !== restoredManifestPath || resolve(raw.runtimeRoot) !== restoredRuntimeRoot) {
    mkdirSync(restoredRuntimeRoot, { recursive: true });
    writeFileSync(restoredManifestPath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
    if (resolve(raw.runtimeRoot) !== restoredRuntimeRoot) {
      warnings.push(`runtime_manifest_runtime_root_updated: ${raw.runtimeRoot} -> ${restoredRuntimeRoot}`);
    }
  }
  return Object.freeze({ continuityId: runtimeContinuityId, runtimeRoot: restoredRuntimeRoot });
}

function copyCheckpointSaveIntoMachineRoot({ sourceSaveDir, sourceSaveName, saveName, savesRoot }) {
  if (typeof savesRoot !== "string" || savesRoot.trim().length === 0)
    throw checkpointRefusal("multiplayer_loop_checkpoint_saves_root_missing");
  if (typeof saveName !== "string" || !GAME_SAVE_NAME.test(saveName))
    throw checkpointRefusal("invalid_multiplayer_loop_save_name", { saveName });
  if (typeof sourceSaveDir !== "string" || !existsSync(sourceSaveDir) || !statSync(sourceSaveDir).isDirectory())
    throw checkpointRefusal("multiplayer_loop_checkpoint_save_missing", { saveDir: sourceSaveDir ?? null });
  let contentSource = sourceSaveDir;
  if (
    !existsSync(join(sourceSaveDir, "SaveGameInfo")) &&
    typeof sourceSaveName === "string" &&
    sourceSaveName.length > 0 &&
    existsSync(join(sourceSaveDir, sourceSaveName, "SaveGameInfo"))
  ) {
    contentSource = join(sourceSaveDir, sourceSaveName);
  }
  mkdirSync(savesRoot, { recursive: true });
  const destination = join(savesRoot, saveName);
  rmSync(destination, { recursive: true, force: true });
  cpSync(contentSource, destination, { recursive: true });
  const expectedMain = join(destination, saveName);
  const oldMain =
    typeof sourceSaveName === "string" && sourceSaveName.length > 0 ? join(destination, sourceSaveName) : null;
  if (saveName !== sourceSaveName && oldMain !== null && existsSync(oldMain)) {
    if (existsSync(expectedMain)) rmSync(expectedMain, { force: true });
    renameSync(oldMain, expectedMain);
  }
  if (
    !existsSync(expectedMain) ||
    !statSync(expectedMain).isFile() ||
    !existsSync(join(destination, "SaveGameInfo")) ||
    !statSync(join(destination, "SaveGameInfo")).isFile()
  ) {
    throw checkpointRefusal("multiplayer_loop_checkpoint_save_incomplete", {
      destination,
      expectedMain,
      saveGameInfo: join(destination, "SaveGameInfo"),
    });
  }
  return destination;
}

/**
 * Fork a stored live checkpoint into a fresh run root and machine save slot without mutating the checkpoint store.
 *
 * <p>
 * Restore is delegated to `restoreCheckpoint`, then the restored runtime manifest is preserved and rebound to the fork
 * path so the game runtime reads/writes its own restored runtime root instead of `manifest.runtimeRoot` from the source
 * run. The checkpoint's save is copied to the machine save root and its main save file is renamed to the fork slot.
 * </p>
 */
export function prepareCheckpointFork({
  checkpointName,
  checkpointStore = null,
  runRoot,
  saveName,
  expectedFarmhandId = undefined,
  savesRoot = join(process.env.APPDATA ?? "", "StardewValley", "Saves"),
  overwrite = false,
  env = process.env,
}) {
  if (typeof checkpointName !== "string" || !CHECKPOINT_NAME_PATTERN.test(checkpointName))
    throw checkpointRefusal("invalid_multiplayer_loop_checkpoint_name", { name: String(checkpointName) });
  if (typeof runRoot !== "string" || runRoot.trim().length === 0)
    throw checkpointRefusal("multiplayer_loop_checkpoint_run_root_missing");
  if (typeof saveName !== "string" || !GAME_SAVE_NAME.test(saveName))
    throw checkpointRefusal("invalid_multiplayer_loop_save_name", { saveName });

  const restored = restoreCheckpoint({
    name: checkpointName,
    toDir: runRoot,
    store: checkpointStore ?? undefined,
    overwrite,
    env,
  });
  if (restored.manifest.saveDir === null || restored.manifest.saveDir === undefined)
    throw checkpointRefusal("multiplayer_loop_checkpoint_save_missing", {
      checkpointName,
      reason: "checkpoint_manifest_has_no_save_dir",
    });

  const warnings = [...restored.warnings];
  const runtime = restoreRuntimeManifest({ manifest: restored.manifest, runRoot, warnings });

  const cliOverride =
    typeof expectedFarmhandId === "string" && expectedFarmhandId.trim().length > 0 ? expectedFarmhandId.trim() : null;
  const manifestExpected = normalizeCheckpointFarmhandId(restored.manifest);
  const resolvedExpectedFarmhandId = cliOverride ?? manifestExpected;
  if (resolvedExpectedFarmhandId !== null && !FARMHAND_ID.test(resolvedExpectedFarmhandId))
    throw checkpointRefusal("invalid_multiplayer_loop_expected_farmhand_id", {
      expectedFarmhandId: resolvedExpectedFarmhandId,
    });

  const forkedSaveDir = copyCheckpointSaveIntoMachineRoot({
    sourceSaveDir: restored.saveDir,
    sourceSaveName: restored.manifest.saveName ?? null,
    saveName,
    savesRoot,
  });

  const metadata = Object.freeze({
    checkpointName: restored.manifest.name,
    sourceRunDir: restored.manifest.sourceRunDir ?? null,
    sourceSaveName: restored.manifest.saveName ?? null,
    continuityId: runtime.continuityId,
    totalDays: Number.isSafeInteger(restored.manifest.totalDays) ? restored.manifest.totalDays : null,
    expectedFarmhandId: resolvedExpectedFarmhandId ?? null,
    dbSha256: restored.verified.dbSha256 ?? null,
    saveDigestSha256: restored.verified.saveDigestSha256 ?? null,
    warnings: Object.freeze([...warnings]),
  });
  return Object.freeze({
    ...restored,
    warnings: Object.freeze([...warnings]),
    expectedFarmhandId: resolvedExpectedFarmhandId ?? undefined,
    continuityId: runtime.continuityId,
    forkedSaveDir,
    metadata,
    checkpointFork: metadata,
  });
}

function runRootStartedAtMs(runRoot) {
  try {
    return statSync(runRoot).birthtimeMs;
  } catch {
    return Number.NaN;
  }
}

/**
 * Arm the native save that an attachment needs, in both copies of the Host config.
 *
 * Why this is required rather than optional: attaching (even to an EXISTING binding) leaves the provisioner awaiting a
 * native save to persist the issued manifest and the consumed request id, and the Mod only opens that SaveGameMenu when
 * `HostAutomation.TriggerNativeSaveAfterAttachment` is set (`ModEntry.Fixtures.cs:5319-5334`). Without it the client
 * waits 60 seconds and then reports `stardew_attachment_rejected_save_persistence_timeout` (`HostFarmhandProvisioner.cs:110-126`).
 * Measured: a run with the previous default failed exactly that way.
 *
 * The Host profile carries two copies of the config (the Mod reads the one under `Mods/GameBuddy`), so both are patched.
 */
function armAttachmentSavePersistence(hostRoot) {
  const paths = [join(hostRoot, "GameBuddy", "config.json"), join(hostRoot, "Mods", "GameBuddy", "config.json")];
  let patched = 0;
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const raw = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, ""));
    raw.HostAutomation = { ...(raw.HostAutomation ?? {}), TriggerNativeSaveAfterAttachment: true };
    writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
    patched += 1;
  }
  if (patched === 0) throw new Error("multiplayer_loop_host_config_missing");
  return patched;
}
/** Resolve PowerShell 7 first, then Windows PowerShell. */
function resolvePowerShell() {
  const probe = spawnSync("where.exe", ["pwsh"], { encoding: "utf8", windowsHide: true });
  return probe.status === 0 ? "pwsh" : "powershell";
}

function killTree(pid) {
  if (!Number.isSafeInteger(pid)) return;
  spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
}

/**
 * Runs the driver with a bounded wall clock. The bound is never a success path: on
 * timeout the whole tree is killed and the outcome is `blocked`.
 */
function runDriver({ powerShell, args, timeoutSeconds, sessionSeconds, cwd, env }) {
  return new Promise((resolvePromise) => {
    const child = spawn(powerShell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", DRIVER, ...args], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    const stdout = [];
    const stderr = [];
    let settled = false;
    const finish = (exitCode, timedOut) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ exitCode, timedOut, stdout: stdout.join(""), stderr: stderr.join("") });
    };
    const timer = setTimeout(
      () => {
        killTree(child.pid);
        finish(null, true);
      },
      // The session itself runs for `sessionSeconds`, so the driver must be allowed to outlive it: a bound of
      // `timeoutSeconds + 60` killed a 600-second session at roughly 360 seconds.
      (timeoutSeconds + sessionSeconds + 60) * 1_000,
    );
    child.stdout.on("data", (chunk) => stdout.push(String(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(String(chunk)));
    child.on("error", () => finish(null, false));
    child.on("close", (code) => finish(code, false));
  });
}

/**
 * Rebuild the test artifact when it is stale, then re-verify — bounded, and it fails with the gate's own message.
 *
 * Why the ENTRY does this: `host/dist-test` is what the run executes, and in this repository other lanes edit
 * `host/src` continuously. Measured: a rebuild at 02:58:55 followed by a production-source edit at 03:03:45 killed the
 * run inside the driver's attachment step (`live_run_artifact_stale`), which is a real refusal but leaves a live run
 * impossible to start by hand. The gate's stated remedy is `cd host && pnpm build:test`, so the entry takes it once and
 * re-verifies; if the artifact is STILL stale the run fails with the gate's message rather than racing again.
 */
async function ensureFreshArtifact() {
  const { assessLiveRunArtifactFreshness, assessDeployedModFreshness } = await import(
    "./lib/live-run-artifact-freshness.mjs"
  );
  // THE GAME'S OWN ARTIFACT, BEFORE ANYTHING ELSE: `host/dist-test` is what this lane executes, but the Mod is what
  // the GAME executes, and `pnpm build:stardew` writes it into `integrations/stardew/bin` without copying it into the
  // Mods folder. Measured 2026-11-30: a run played a Mod dated two days before the build in tree, so every Mod-side
  // change those runs "verified" had never loaded. A stale deploy is reported here, loudly, before the world opens.
  const modsDirectory = process.env.GAMEBUDDY_STARDEW_MODS_DIR
    ? join(process.env.GAMEBUDDY_STARDEW_MODS_DIR, "GameBuddy")
    : null;
  const deployedMod = await assessDeployedModFreshness({ repositoryRoot: REPOSITORY_ROOT, modsDirectory });
  if (deployedMod.stale === true) console.error(`MOD_STALE ${deployedMod.reason}: ${deployedMod.detail}`);
  const before = await assessLiveRunArtifactFreshness({ repositoryRoot: REPOSITORY_ROOT });
  if (before.stale === false) return { rebuilt: false, verdict: before };
  const rebuild = spawnSync(process.execPath, [join(REPOSITORY_ROOT, "host", "scripts", "build-test-artifact.mjs")], {
    cwd: join(REPOSITORY_ROOT, "host"),
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  // THE ARTIFACT ITSELF, NOT A BARE `tsc`. The freshness gate reads `host/dist-test/build-manifest.json`, which only the build
  // script writes - so compiling without it left the gate's reading unchanged and every attempt reported
  // `live_run_artifact_stale_after_rebuild` after paying for a compile (measured 2026-11-27, three attempts in an hour).
  const after = await assessLiveRunArtifactFreshness({ repositoryRoot: REPOSITORY_ROOT });
  if (after.stale === true)
    throw new Error(
      `live_run_artifact_stale_after_rebuild:${after.reason ?? "unknown"}:${JSON.stringify(after.inputs?.path ?? null)}`,
    );
  return { rebuilt: true, verdict: after, tscExit: rebuild.status };
}

/**
 * The run's verdict, as a pure function so the gate itself can be tested.
 *
 * WHY IT IS EXTRACTED: the audit that found `state=passed` on a 36 s-gapped session found it by DERIVING the gate's
 * behaviour from the numbers -- which is exactly what a test should have done. A gate that can only be exercised by
 * launching a game is a gate nobody re-derives, and this one had drifted into reading a key the agent path had moved.
 *
 * The tail is accepted from BOTH shapes the two modes publish (top level, or nested under `runReport`), and a report that
 * published NEITHER is `blocked`: a missing measurement must never read as "no gap".
 */
export function deriveLoopVerdict({ timedOut, exitCode, driverState, loopResult }) {
  const reportedTailMs = [loopResult?.unobservedTailMs, loopResult?.runReport?.unobservedTailMs].find((value) =>
    Number.isFinite(value),
  );
  const measuredTail = reportedTailMs !== undefined;
  const unobservedTailMs = measuredTail ? reportedTailMs : 0;
  const agentTurns = Number.isFinite(loopResult?.agentTurns) ? loopResult.agentTurns : null;
  const dropped = loopResult?.connectionDropped === true;
  if (timedOut === true)
    return { state: "blocked", unobservedTailMs, measuredTail, reasonCode: "multiplayer_loop_timeout" };
  if (driverState !== "action_passed" || exitCode !== 0)
    return {
      state: "failed",
      unobservedTailMs,
      measuredTail,
      reasonCode: `multiplayer_loop_failed:${driverState ?? "no_driver_result"}`,
    };
  if (measuredTail)
    return unobservedTailMs > 30_000
      ? {
          state: "degraded",
          unobservedTailMs,
          measuredTail,
          reasonCode: `multiplayer_loop_observed_gap:${Math.round(unobservedTailMs / 1000)}s`,
        }
      : { state: "passed", unobservedTailMs, measuredTail, reasonCode: "multiplayer_loop_completed" };
  // AGENT MODE has no sampling to measure: its tail is model generation plus the harness quiet window, which an audit
  // correctly called a latency proxy. Its liveness is proved by real signals instead -- the Agent spoke, and the pipe
  // never dropped -- so a healthy agent session is not labelled "unobserved" for having thought.
  if (agentTurns !== null)
    return agentTurns === 0
      ? { state: "blocked", unobservedTailMs, measuredTail, reasonCode: "multiplayer_loop_agent_spoke_nothing" }
      : dropped
        ? { state: "degraded", unobservedTailMs, measuredTail, reasonCode: "multiplayer_loop_bridge_dropped" }
        : { state: "passed", unobservedTailMs, measuredTail, reasonCode: "multiplayer_loop_agent_turn_completed" };
  return { state: "blocked", unobservedTailMs, measuredTail, reasonCode: "multiplayer_loop_observation_unmeasured" };
}

/**
 * The paired run's verdict, from the record it wrote itself.
 *
 * IT IS NOT `deriveLoopVerdict` WITH EXTRA FIELDS. The two runners state different facts: the loop record measures an
 * unobserved tail, and the paired record states four SLICE verdicts it already derived from its own readings. So this
 * reads her producer's verdict - and refuses to accept it when it disagrees with its own slices, because a report that
 * says `passed` beside a slice that says `not_measured` is exactly the "a verdict that ignores a third of the session"
 * defect this entry already had to fix once.
 */
export function derivePairedVerdict({ timedOut, exitCode, driverState, pairedReport }) {
  if (timedOut === true) return { state: "blocked", reasonCode: "multiplayer_loop_timeout" };
  // THE REPORT IS THE AUTHORITY WHEN THERE IS ONE. The driver exits non-zero whenever the RUNNER's own verdict is
  // `failed`, so checking the driver first labelled every finished run "action_failed" - measured 2026-12-01: run 68 wrote
  // a complete report (`day_purpose_not_achieved:tiles_do_not_form_the_declared_patch`) and the loop still said
  // `multiplayer_loop_failed:action_failed`, blaming the action for the verdict. The driver's exit code decides only when
  // no report exists, which is the case it was written for.
  if (pairedReport === null || pairedReport === undefined)
    return driverState !== "action_passed" || exitCode !== 0
      ? { state: "failed", reasonCode: `multiplayer_loop_failed:${driverState ?? "no_driver_result"}` }
      : { state: "blocked", reasonCode: "paired_runner_report_missing" };
  // THE DRIVER'S OWN OUTCOME SURVIVES THE REPORT. The report is the authority on the run's verdict, and the driver exits
  // non-zero whenever that verdict is `failed` - but a driver that broke AFTER writing the report (teardown, teardown's
  // reclamation, the process exiting on its own) used to leave no trace at all, because this function stopped reading those
  // two facts the moment a report existed. They are carried beside the verdict rather than deciding it.
  const driver = Object.freeze({ state: driverState ?? null, exitCode: exitCode ?? null });
  const withDriver = (verdict) => Object.freeze({ ...verdict, driver });
  const slices = Array.isArray(pairedReport.slices) ? pairedReport.slices : [];
  const resumedFromLaterDay = Number.isSafeInteger(pairedReport.startDay) && pairedReport.startDay > 1;
  if (slices.length === 0) {
    if (resumedFromLaterDay) {
      if (pairedReport.state === "passed")
        return withDriver({ state: "passed", reasonCode: "paired_resumed_days_passed" });
      return pairedReport.state === "failed"
        ? withDriver({ state: "failed", reasonCode: pairedReport.reasonCode ?? "paired_resumed_days_failed" })
        : withDriver({ state: "blocked", reasonCode: pairedReport.reasonCode ?? "paired_resumed_days_blocked" });
    }
    return withDriver({ state: "blocked", reasonCode: "paired_runner_report_has_no_slices" });
  }
  const notPassed = slices.find((entry) => entry?.state !== "passed") ?? null;
  if (pairedReport.state === "passed")
    return notPassed === null
      ? withDriver({ state: "passed", reasonCode: "paired_slices_passed" })
      : {
          state: "blocked",
          reasonCode: `paired_runner_report_ignores_a_slice:${notPassed.slice}:${notPassed.reasonCode}`,
        };
  // WHICH SLICE, AND WHY - AND THE REPORT'S OWN REASON WHEN IT HAS ONE. Composing this from the first slice that is not
  // `passed` names a slice that may only be `not_measured` as the cause of a failure it did not cause: `cf5a22e4` ended
  // `failed` because day 1 did not reach its purpose, and the driver printed `paired_slice_failed:s1_attention:<s1 code>`
  // because S1 was the first non-passed slice. A slice that really did fail still leads with its own name; otherwise the
  // report's own reason does - one fact, one spelling.
  const sliceReason = notPassed === null ? null : `${notPassed.slice}:${notPassed.reasonCode ?? "unknown"}`;
  const named =
    notPassed?.state === "failed" ? sliceReason : (pairedReport.reasonCode ?? sliceReason ?? "none:unknown");
  return pairedReport.state === "failed"
    ? withDriver({ state: "failed", reasonCode: `paired_slice_failed:${named}` })
    : withDriver({ state: "blocked", reasonCode: `paired_slice_not_measured:${named}` });
}

export function publishLoopEntryReport(report, { runRoot, traceRoot }) {
  report.friction = harvestFrictionFromRun(runRoot);
  const document = `${JSON.stringify(report, null, 2)}\n`;
  writeFileSync(join(runRoot, "loop-entry-report.json"), document);
  writeFileSync(join(traceRoot, "entry-report.json"), document);
  return report;
}

/** One JSON object from one report file, or null. A missing file and an unreadable one are both "no record here". */
export function readRunnerReportFile(path) {
  if (typeof path !== "string" || path.length === 0 || !existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Driver outcome read from `-ResultFile` first, with stdout fallback when no file was written. */
export function readDriverResult({ resultFile = null, stdout = "" } = {}) {
  const fromFile = readRunnerReportFile(resultFile);
  if (fromFile !== null && typeof fromFile.state === "string") return fromFile;
  return parseDriverResult(stdout);
}

/** Every report file this entry can read, by the shape it carries and the runner that writes it. */
export const RUNNER_REPORTS = Object.freeze([
  Object.freeze({ kind: "paired", file: PAIRED_REPORT_FILE }),
  Object.freeze({ kind: "loop", file: LOOP_REPORT_FILE }),
]);

/**
 * THE RUNNER'S RECORD, from its file first - and the SHAPE it is - because the two runners state different facts.
 *
 * ONE READER, TWO SHAPES. The reading pipeline is IDENTICAL for both and is written once: the file first (a real
 * session's Chinese text reached stdout as replacement characters and `JSON.parse` refused the line, so the file is the
 * instrument), then the runner's own stdout, then the driver's captured `actionResult` for a runner whose output the
 * console mangled. What is not shared is the MEANING, which stays with each shape's own verdict function.
 */
export function readRunnerReport({ traceRoot = null, stdout = "", fallbackText = "" } = {}) {
  for (const { kind, file } of RUNNER_REPORTS) {
    const fromFile = traceRoot === null ? null : readRunnerReportFile(join(traceRoot, file));
    if (fromFile !== null) return { kind, report: fromFile, source: "file" };
  }
  const fromStdout = readRunnerReportText(stdout);
  if (fromStdout.kind !== null) return { ...fromStdout, source: "stdout" };
  const fromFallback = readRunnerReportText(fallbackText);
  if (fromFallback.kind !== null) return { ...fromFallback, source: "driver_action_result" };
  return { kind: null, report: null, source: null };
}

/** The shape a runner's own line carries, decided by the field only one of them has: `slices`. */
function readRunnerReportText(text) {
  const paired = parsePairedResult(text);
  if (paired !== null) return { kind: "paired", report: paired };
  const loop = parseLoopResult(text);
  if (loop !== null) return { kind: "loop", report: loop };
  return { kind: null, report: null };
}

/**
 * How much room a round needs before it is allowed to start. The floor and the two answers live in `tools/lib/disk-space.mjs`,
 * which the capture path uses too: one authority for "is there room", so a round and the tree it writes cannot disagree.
 */
export const LOOP_MIN_FREE_BYTES = MIN_FREE_BYTES;

export const LOOP_MIN_FREE_COMMIT_BYTES = MIN_FREE_COMMIT_BYTES;

/**
 * The commit-charge verdict for this machine: `null` when there is room, or the loop's own code for the two ways it is not.
 *
 * A run that cannot ask is not a run that has room - the same rule the disk gate follows, and the reason `unmeasured` is a
 * third word rather than a pass.
 */
export function commitHeadroomVerdict(reading = readCommitCharge()) {
  const verdict = commitVerdictFrom(reading, LOOP_MIN_FREE_COMMIT_BYTES);
  return verdict === null ? null : `multiplayer_loop_${verdict}`;
}

/**
 * The commit verdict, after one bounded attempt to give back memory this repository's own builds are holding.
 *
 * <p>
 * MEASURED three times in one evening: a full `prelive` run leaves `VBCSCompiler` holding one to two gigabytes of commit, and
 * the next round then refused with `multiplayer_loop_commit_below_threshold` until somebody shut the compiler server down by
 * hand. The servers are this repository's build cache and stopping them breaks nothing, so the guard does it once and re-reads
 * rather than making the operator diagnose the same two processes every time. A guard that can free what it is measuring should
 * free it; a guard that cannot still refuses.
 * </p>
 */
export function commitHeadroomVerdictAfterReleasingBuildServers({
  read = readCommitCharge,
  release = shutdownBuildServers,
} = {}) {
  const first = commitHeadroomVerdict(read());
  if (first === null) return null;
  release();
  return commitHeadroomVerdict(read());
}

/** Stops the .NET compiler servers this repository's builds leave running. Best effort: a machine without dotnet is not an error. */
function shutdownBuildServers() {
  try {
    spawnSync("dotnet", ["build-server", "shutdown"], { stdio: "ignore", timeout: 30_000, windowsHide: true });
  } catch {
    // A box without the SDK has no server to stop, and the verdict that follows is the honest one either way.
  }
}

/**
 * `null` when the volume holding `path` has room, otherwise the code this run refuses with.
 *
 * @param path A path on the volume the run writes (the repository root, where the log and the staging tree go).
 */
export function freeSpaceVerdict(path, minimumBytes = LOOP_MIN_FREE_BYTES, measure = diskSpace) {
  const reading = measure(path, minimumBytes);
  if (reading.state === "ok") return null;
  if (reading.state === "unmeasured") return "multiplayer_loop_disk_unmeasured";
  return `multiplayer_loop_disk_below_threshold:${((reading.freeBytes ?? 0) / 1024 ** 3).toFixed(1)}`;
}

export async function main(argv) {
  const request = parseLoopArgs(argv);
  if (process.platform !== "win32") throw new Error("multiplayer_loop_windows_only");
  // A RUN THAT CANNOT WRITE ITS OWN LOG IS NOT A RUN. MEASURED 2026-12-08: `E:` reached 0 bytes free while a round was in
  // flight, the runner died on `磁盘空间不足: …\.tmp\live-r25.log`, and the same moment made `git commit` fail. The staging
  // trees this harness writes have no drain, so the disk is the only bound - this refuses by name BEFORE the game starts
  // instead of dying mid-write. An unmeasurable volume is refused too, because "I could not read the free space" is not
  // "there is room".
  const diskVerdict = freeSpaceVerdict(REPOSITORY_ROOT);
  if (diskVerdict !== null) throw new Error(diskVerdict);
  // AND THE OTHER RESOURCE WINDOWS REFUSES A PROCESS FOR. MEASURED 2026-12-08: the launch-parity fixture could not be started while
  // 66.07 GB of a 74.36 GB commit limit was in use - `CreateProcess` answered `ERROR_NOT_ENOUGH_MEMORY (0x800700e8)` - and the same
  // binary ran to exit 0 a minute later. A run that starts here spends its first minutes spawning roles and PowerShelves, so this
  // refuses by name and says how much was left instead of failing inside a role launch with a code nobody can act on.
  const commitVerdict = commitHeadroomVerdictAfterReleasingBuildServers();
  if (commitVerdict !== null) throw new Error(commitVerdict);
  if (!existsSync(DRIVER)) throw new Error("multiplayer_loop_driver_missing");
  if (!existsSync(join(request.gamePath, "StardewModdingAPI.exe"))) throw new Error("multiplayer_loop_smapi_missing");
  if (!existsSync(join(request.releaseDir, "GameBuddy.Stardew.dll")))
    throw new Error("multiplayer_loop_release_missing");

  const fixtureRoots = resolveStardewFixtureRoots({ profileRoot: request.profileRoot ?? undefined });

  // THE RUN MUST MEASURE ITS OWN BUILD - see `deployedModuleVerdict`, which owns the comparison and the two codes.
  const moduleVerdict = deployedModuleVerdict({
    releaseDir: request.releaseDir,
    fixturesDir: fixtureRoots.fixturesRoot,
    // THE PROFILES ARE WHAT THE GAME LOADS. Measured 2026-12-07: with only the fixture copy compared, a round started on
    // `854675662E4E609B` while the built module was `4CA1289E7BCADE5E`, because `stardew-profiles/A-{host,ai-client,ai-probe}`
    // each carry their own `Mods/GameBuddy` copy.
    profilesDir: fixtureRoots.profilesDir,
  });
  if (moduleVerdict !== null) throw new Error(moduleVerdict);
  const artifact = await ensureFreshArtifact();
  // Self-heal the armed profiles. `armGateProfiles` reads them from `fixtureRoots.profilesDir`
  // (`<profileRoot>/stardew-profiles`), and that directory has been emptied by unrelated cleanup more than once — each
  // time surfacing as `multiplayer_gate_profile_missing:A-host` AFTER the driver had started, i.e. the run died for an
  // environmental reason with a one-command remedy this entry already knows. The provisioner writes `A-host` and
  // `A-ai-client` directly inside the root it is handed and requires that root to exist (`:253`, `:268-269`), so the
  // argument is `profilesDir`, not its parent. Idempotent, and named when it fails rather than retried blindly.
  if (
    !(existsSync(join(fixtureRoots.profilesDir, "A-host")) && existsSync(join(fixtureRoots.profilesDir, "A-ai-client")))
  ) {
    await mkdir(fixtureRoots.profilesDir, { recursive: true });
    const provision = spawnSync(
      process.execPath,
      [
        join(REPOSITORY_ROOT, "tools", "provision-stardew-multiplayer-profiles.mjs"),
        "--profile-root",
        fixtureRoots.profilesDir,
      ],
      { cwd: REPOSITORY_ROOT, encoding: "utf8", windowsHide: true },
    );
    if (provision.status !== 0)
      throw new Error(
        `multiplayer_loop_profile_provision_failed:${String(provision.stdout ?? provision.stderr ?? "")
          .trim()
          .slice(0, 200)}`,
      );
    if (!existsSync(join(fixtureRoots.profilesDir, "A-host")))
      throw new Error("multiplayer_loop_profile_provision_incomplete:A-host");
  }
  const runRoot = request.runRoot ?? join(fixtureRoots.profileRoot, `multiplayer-loop-${randomUUID()}`);
  const traceRoot = request.traceRoot ?? join(runRoot, "trace");
  // A TRACE OUTSIDE THE RUN ROOT IS A TRACE THAT OUTLIVES ITS RUN. Four runs once shared one `--trace-root`, so the
  // timeline held four launches and no line could be attributed. The runner refuses a directory that already holds a
  // timeline; this refuses the arrangement that makes that collision likely in the first place.
  if (!resolve(traceRoot).startsWith(resolve(runRoot) + sep))
    throw new Error(`multiplayer_trace_root_outside_the_run:${traceRoot}:run=${runRoot}`);
  let expectedFarmhandId = request.expectedFarmhandId;
  let checkpointFork = null;
  if (request.fromCheckpoint !== null) {
    const fork = prepareCheckpointFork({
      checkpointName: request.fromCheckpoint,
      checkpointStore: request.checkpointStore,
      runRoot,
      saveName: request.saveName,
      expectedFarmhandId: request.expectedFarmhandId,
      overwrite: false,
    });
    expectedFarmhandId = fork.expectedFarmhandId;
    checkpointFork = fork.metadata;
    for (const warning of fork.warnings) console.error(`CHECKPOINT_FORK_WARN ${warning}`);
    const requestedDays = request.days === null ? null : request.days - request.startDay + 1;
    console.log(
      `CHECKPOINT_FORK ${JSON.stringify({
        checkpointName: request.fromCheckpoint,
        startDay: request.startDay,
        days: request.days,
        requestedDays,
        expectedFarmhandId: expectedFarmhandId ?? null,
      })}`,
    );
  }
  const sessionDirectory = join(runRoot, "session");
  const probeRoot = join(runRoot, "probe");
  const resultFile = join(runRoot, "driver-result.json");
  // THE PAIRED RUN'S HOST PLAYER LANE, allocated by this entry and written under the trace root, because the trace is the
  // deliverable: the report can name both files and an operator reading the trace finds the script and the records beside
  // it. Both are required together by the driver, which refuses one path alone.
  const paired = isPairedRunner(request.runner);
  const hostPlayerScript = paired ? join(traceRoot, "host-player-script.json") : null;
  const hostPlayerScriptRecords = paired ? join(traceRoot, "host-player-script-records.jsonl") : null;
  // THE CHANNEL IS CLEARED HERE, BEFORE THE GAME STARTS, because the Mod writes into it before the runner exists: the paired
  // fixture publishes the tile she must stand on from the game process, and truncating the file in the runner (which starts
  // only after her client is up) deleted exactly that record and left S1 waiting for a publication it had already made.
  if (paired) {
    preparePairedHostPlayerChannel({ hostPlayerScript, hostPlayerScriptRecords });
    if (checkpointFork === null && expectedFarmhandId === undefined)
      restoreCleanPairedFixtureSave({ saveName: request.saveName });
  }
  // The Mod reads only these two variables; the game instances are started by the
  // driver, so the loop runner gets its plan and trace directory by environment.
  // THIS run's own streams. The driver redirects each role's console output into `$ProbeRoot/logs`, and the
  // machine-global `SMAPI-latest*.txt` files are shared by every Stardew process on the box and overwritten by
  // whichever run starts last -- archiving those put ANOTHER lane's logs into this trace (verified: the archived
  // host log named a `D:\gb-fixture-lane\...` mods root while this run's was under `E:\gb-loop\`).
  const hostLog = join(probeRoot, "logs", "host.stdout.log");
  const aiLog = join(probeRoot, "logs", "ai-client.stdout.log");

  await mkdir(runRoot, { recursive: true });
  await mkdir(traceRoot, { recursive: true });
  const plan = {
    action: LOOP_ACTION,
    scenario: request.scenario,
    experimental: LOOP_ACTION_IS_EXPERIMENTAL,
    runner: request.runner,
  };
  const armed = await armGateProfiles({ fixtureRoots, runRoot, plan, expectedFarmhandId });
  armAttachmentSavePersistence(armed.hostRoot);

  const childEnv = {
    ...process.env,
    GAMEBUDDY_LOOP_TRACE_DIR: traceRoot,
    GAMEBUDDY_MOD_TRACE_DIR: traceRoot,
    GAMEBUDDY_LOOP_HOST_LOG: hostLog,
    GAMEBUDDY_LOOP_AI_LOG: aiLog,
  };
  // NO BUDGET IS SAID BY ABSENCE, not by a zero the child has to interpret: a run told `0` and a run told nothing are the same
  // thing here, and one of them can be printed as "none" without a second spelling.
  if (request.durationSeconds > 0) childEnv.GAMEBUDDY_LOOP_DURATION_SECONDS = String(request.durationSeconds);
  if (request.plan !== null) childEnv.GAMEBUDDY_LOOP_PLAN = request.plan;
  if (request.slices !== null) childEnv.GAMEBUDDY_PAIRED_SLICES = request.slices;
  if (request.days !== null) childEnv.GAMEBUDDY_PAIRED_DAYS = String(request.days);
  if (request.startDay > 1) childEnv.GAMEBUDDY_PAIRED_START_DAY = String(request.startDay);
  const resolvedRunOffset = effectivePairedRunOffset({
    requestRunOffset: request.runOffset,
    checkpointTotalDays: checkpointFork?.totalDays ?? null,
  });
  if (resolvedRunOffset !== null && resolvedRunOffset > 0)
    childEnv.GAMEBUDDY_PAIRED_RUN_OFFSET = String(resolvedRunOffset);
  if (request.coplayerMode !== null) childEnv.GAMEBUDDY_PAIRED_COPLAYER_MODE = request.coplayerMode;
  if (request.pairedAction !== null) childEnv.GAMEBUDDY_PAIRED_ACTION = request.pairedAction;
  if (request.advancedFarm) childEnv.GAMEBUDDY_PAIRED_ADVANCED_FARM = "1";
  if (request.hostFollowCompanion) childEnv.GAMEBUDDY_PAIRED_HOST_FOLLOW = "1";
  if (spatialTacitNeedsHistorianFoldEnv(request.slices)) {
    for (const [name, value] of Object.entries(SPATIAL_TACIT_HISTORIAN_FOLD_ENV)) childEnv[name] ??= value;
  }
  // ONE RUNTIME ROOT PER RUN, because the runtime pins the identity it was provisioned for and refuses to be reused for another
  // (`runtime_root_principal_mismatch`, measured 2026-11-27: a run with a freshly minted farmhand id died in 28 s inside a root that
  // still remembered the previous save). A caller that names one still wins; otherwise this run owns a root under its own run root.
  if (checkpointFork !== null) {
    const restoredRuntimeRoot = join(runRoot, "runtime-root");
    childEnv.GAMEBUDDY_LOOP_RUNTIME_ROOT = restoredRuntimeRoot;
    childEnv.GAMEBUDDY_RUNTIME_ROOT = restoredRuntimeRoot;
  } else {
    childEnv.GAMEBUDDY_LOOP_RUNTIME_ROOT ??= join(runRoot, "runtime-root");
    childEnv.GAMEBUDDY_RUNTIME_ROOT ??= childEnv.GAMEBUDDY_LOOP_RUNTIME_ROOT;
  }

  const driverArgs = [
    "-GamePath",
    request.gamePath,
    "-HostProfileRoot",
    armed.hostRoot,
    "-AiProfileRoot",
    armed.aiRoot,
    "-ProbeRoot",
    probeRoot,
    "-ReleaseDir",
    request.releaseDir,
    "-SessionDirectory",
    sessionDirectory,
    "-SaveName",
    request.saveName,
    ...(expectedFarmhandId === undefined ? ["-ProvisionNewBinding"] : ["-ExpectedFarmhandId", expectedFarmhandId]),
    // CONTROL FOR THE HOST'S OWN SAVE: the process that arms the host player's script stops raising game-loop events about 96 ticks
    // in, and the last thing it logs is that save completing. This switch lets a run ask the host NOT to save, which is the only way
    // to tell the save from its surroundings without guessing.
    ...((request.skipNativeSaveAfterBinding ?? false) ? ["-SkipNativeSaveAfterBinding"] : []),
    // `-SmokeScript` WITHOUT `-Action`: the armed Host scenario is the precondition,
    // and `-Action` would look the action up in the driver's own three-entry table.
    "-SmokeScript",
    request.runner,
    "-TimeoutSeconds",
    String(request.timeoutSeconds),
    "-ResultFile",
    resultFile,
    // THE PAIRED WORLD IS NAMED IN THE DRIVER'S TABLE, so it is asked for by name: `-Action paired_companion` makes the
    // driver arm `native_paired_companion_v1` from its own `$ACTION_SETUP` row (and keeps the scenario out of this
    // entry's hands - `--scenario` is refused for this runner). The table also carries that row's policy opt-in, which
    // for this run is "none": every action it dispatches is published or live-verified.
    ...(paired ? ["-Action", request.pairedAction ?? PAIRED_DRIVER_ACTION] : []),
    // The two-body lane. Without these S1 and S2 have no Host player to walk, wave or speak, and the paired world's
    // placement handshake has no record stream - the run would arm a world and measure an empty world.
    ...(paired ? ["-HostPlayerScript", hostPlayerScript, "-HostPlayerScriptRecords", hostPlayerScriptRecords] : []),
  ];

  const run = await runDriver({
    powerShell: resolvePowerShell(),
    args: driverArgs,
    timeoutSeconds: request.timeoutSeconds,
    sessionSeconds: request.durationSeconds,
    cwd: REPOSITORY_ROOT,
    env: childEnv,
  });
  // The driver output is PERSISTED, not just parsed: on a blocked run the reason exists only on its stdout (its catch
  // prints {state, phase, reason} and rethrows without writing the result file), so a run that discards it is
  // undiagnosable after the fact.
  writeFileSync(join(runRoot, "driver.stdout.txt"), run.stdout, "utf8");
  writeFileSync(join(runRoot, "driver.stderr.txt"), run.stderr, "utf8");
  // THE MOD WRITES ITS SPANS INTO THE MACHINE'S ErrorLogs, not into the run root, so both gates that read them answered
  // `not_measured` on a run whose trace was on disk all along (`multiplayer-loop-8767855b`). The run's own start bounds the
  // population: a trace written before it belongs to a sibling launch, not to this run.
  const perRunTraces = traceFiles(traceRoot);
  const modTraces =
    perRunTraces.length > 0
      ? Object.freeze({
          examined: perRunTraces.length,
          copied: Object.freeze(perRunTraces.map((file) => basename(file))),
          skipped: Object.freeze([]),
        })
      : collectModTraces({
          errorLogsDir: join(process.env.APPDATA ?? "", "StardewValley", "ErrorLogs"),
          runStartedAtMs: runRootStartedAtMs(runRoot),
          destinationDir: traceRoot,
        });
  const driverResult = readDriverResult({ resultFile, stdout: run.stdout });
  // THE RUNNER'S RECORD, read from its file first and its shape named - see `readRunnerReport` for why the pipeline is
  // shared and the verdicts are not. Measured: a real session's record could not be parsed out of the driver's stdout at
  // all, because the child's Chinese text reached it as replacement characters (`�`) and `JSON.parse` refused the line,
  // so the FILE is the instrument and stdout is the fallback.
  const runnerReport = readRunnerReport({
    traceRoot,
    stdout: run.stdout,
    fallbackText: driverResult?.actionResult ?? "",
  });
  // A verdict that ignores a third of the session is not a verdict, and a MISSING measurement is not "no gap": both
  // rules live in the verdict functions so they are testable without a game, and the paired run's four slices are its
  // own record's to state.
  const verdict =
    runnerReport.kind === "paired"
      ? derivePairedVerdict({
          timedOut: run.timedOut,
          exitCode: run.exitCode,
          driverState: driverResult?.state,
          pairedReport: runnerReport.report,
        })
      : deriveLoopVerdict({
          timedOut: run.timedOut,
          exitCode: run.exitCode,
          driverState: driverResult?.state,
          loopResult: runnerReport.kind === "loop" ? runnerReport.report : null,
        });
  const { state } = verdict;
  const report = {
    schemaVersion: 1,
    state,
    reasonCode: verdict.reasonCode,
    scenario: request.scenario,
    runner: request.runner,
    saveName: request.saveName,
    advancedFarm: request.advancedFarm,
    durationSeconds: request.durationSeconds,
    ...(checkpointFork === null ? {} : { checkpointFork }),
    runRoot,
    traceRoot,
    // The files that EXIST, not a fixed wish-list: an audit found this naming six while four (positions.jsonl,
    // plan.jsonl, smapi/*) were absent in agent mode, which reads as "recorded but lost" instead of "not produced here".
    traceFiles: [
      ...RUNNER_REPORTS.filter(({ file }) => existsSync(join(traceRoot, file))).map(({ file }) => file),
      ...(existsSync(join(traceRoot, "slices.jsonl")) ? ["slices.jsonl"] : []),
      "timeline.jsonl",
      ...(existsSync(join(traceRoot, "positions.jsonl")) ? ["positions.jsonl"] : []),
      ...(existsSync(join(traceRoot, "plan.jsonl")) ? ["plan.jsonl"] : []),
      ...(existsSync(join(traceRoot, "smapi")) ? ["smapi/host.log", "smapi/ai-client.log"] : []),
    ],
    artifact,
    driverExitCode: run.exitCode,
    // HOW THE RUN ENDED, in the run's own files: a dead game and a silent timeline are two different endings, and measured
    // `multiplayer-loop-6a7277a4` reported neither - it was killed by hand eleven minutes after everything had stopped.
    liveness: readRunLiveness({ runRoot })?.verdict ?? null,
    livenessDetail: readRunLiveness({ runRoot })?.detail ?? null,
    // WHICH SPANS THIS RUN COULD READ. `examined 0` means the machine had no trace after the launch (not measured);
    // `examined 2 · copied 1` means one belonged to a sibling client and was left out.
    modTraces: { examined: modTraces.examined, copied: [...modTraces.copied], skipped: [...modTraces.skipped] },
    driverState: driverResult?.state ?? null,
    // WHICH record the entry read, and from where: "the report is missing" and "the report is unreadable" are different
    // failures and this one has already been both. `kind` is the shape (and therefore which verdict function read it).
    runnerReportKind: runnerReport.kind,
    runnerReportSource: runnerReport.source,
    driverPhase: driverResult?.phase ?? null,
    driverReason: driverResult?.reason ?? null,
    loop: runnerReport.kind === "loop" ? runnerReport.report : null,
    paired: runnerReport.kind === "paired" ? runnerReport.report : null,
    // The two-body lane's two files, named in the report so a reader can open the run's own script and records without
    // reconstructing the trace root's layout; absent for every run that has no Host player lane.
    hostPlayerScript: hostPlayerScript,
    hostPlayerScriptRecords: hostPlayerScriptRecords,
    // The audit段 is filled by the reviewing action, not by this tool: a loop run is
    // not finished until a fresh-context auditing-runs reviewer has read the trace
    // (design §5, and handbook/live-run-patterns.md:12-28).
    audit: {
      requirement: "auditing-runs reviewer must read traceRoot before this run counts as finished",
      status: "pending",
    },
  };
  // THE TRACE CARRIES THE MOD'S OWN LOG, so the authority and journal lines a reviewer quotes are IN the run rather
  // than in a file the next launch overwrites.
  report.modLog = captureModLog(request.gamePath, traceRoot);
  // THE MOD'S OWN AUTHORITY LINES ARE PART OF THE VERDICT. Read here, beside the report, so a node that fell into
  // `RecoveryRequired` mid-run cannot be invisible behind a day report that only knows how many tiles were sown.
  report.runtimeAuthority = readRuntimeAuthority(readCapturedModLog(traceRoot));
  // WHICH FRAME, when the bridge refused one. A disconnect whose only trace is the close cannot be acted on after the run.
  report.bridgeDiagnostics = readBridgeDiagnostics(readCapturedHostLog(runRoot));
  if (
    report.bridgeDiagnostics.verdict === "not_measured" &&
    existsSync(join(traceRoot, "timeline.jsonl")) &&
    readFileSync(join(traceRoot, "timeline.jsonl"), "utf8").includes('"reasonCode":"invalid_')
  ) {
    // THE TWO READINGS DISAGREE, and the disagreement IS the finding: the run recorded a refusal and nothing named the frame.
    report.bridgeDiagnostics = Object.freeze({
      ...report.bridgeDiagnostics,
      verdict: "reason_without_diagnostic",
    });
  }
  // THE TIME BILL, PRINTED EVERY RUN. Four readings, each from the artifact that owns it, so a run that burned minutes in
  // refusals or in the game's frames cannot read as "day 1: 25/60" and nothing else (measured `multiplayer-loop-cf5a22e4`:
  // ~400 s of refusals and 151.9 s of main-thread time, invisible in that run's own report).
  report.timeAttribution = buildTimeAttribution(runRoot, traceRoot);
  for (const line of formatTimeAttribution(report.timeAttribution)) console.log(`TIME ${line}`);
  if (state === "passed" && report.runtimeAuthority.verdict === "failed") {
    report.state = "failed";
    report.reasonCode = `runtime_recovery_required:${String(report.runtimeAuthority.terminalRejectedByAuthority)}`;
  }
  return publishLoopEntryReport(report, { runRoot, traceRoot });
}

/**
 * THE AUTHORITY LINE IS A DEFECT MARKER, AND IT GOES TO THE MOD'S CONSOLE, NOT TO SMAPI'S LOG.
 *
 * `[GameBuddy-authority] open_status=…` is written by one assignment -
 * `OpenBodyProgramJournalAuthority.TrySettleRecoveryRequired` (`Console.Error`) - because that assignment closes the
 * authority for the rest of the session: every later submit answers `quarantined`. Measured 2026-12-05: a review quoted
 * `open_status=RecoveryRequired` from a run, and the string was in none of that run's artifacts - not the SMAPI log, not
 * the probe's `host.stdout.log`/`host.stderr.log` (decoded as UTF-16, which is what the driver writes) across two
 * complete runs. So the claim could be neither confirmed nor refused, and the reading that settles it must live IN the run.
 *
 * This copies the SMAPI log beside the trace and counts the authority lines across BOTH sources the Mod writes to: the
 * SMAPI log and the driver's own console capture under `probe/logs`. A count from one source alone would have printed a
 * confident zero for a marker that never travels that way - the kind of field that reads as evidence and is not.
 */
function countAuthorityLines(text) {
  return (text.match(/\[GameBuddy-authority\]/g) ?? []).length;
}

/**
 * The run's own timeline as events, or [] when it wrote none. A line that will not parse is skipped rather than failing the
 * report: the timeline is written while the run is going, and a torn last line is the normal shape of a killed run.
 */
function readTimelineEvents(traceRoot) {
  const path = join(traceRoot, "timeline.jsonl");
  if (!existsSync(path)) return [];
  try {
    return readFileSync(path, "utf8")
      .split(/\r?\n/u)
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/** The four readings the run's report owes its reader, each from its own artifact. */
function buildTimeAttribution(runRoot, traceRoot) {
  const events = readTimelineEvents(traceRoot);
  const receiptTimesMs = events
    .filter((event) => event?.type === "execution_receipt" && typeof event.atMs === "number")
    .map((event) => event.atMs);
  const refusals = (() => {
    try {
      return auditToolRefusals({ root: join(runRoot, "runtime-root") });
    } catch {
      return null;
    }
  })();
  const mainThread = (() => {
    try {
      const reading = auditGameThreadCost({ root: traceRoot });
      return reading.verdict === "not_measured" || reading.verdict === "unreadable" ? null : reading;
    } catch {
      return null;
    }
  })();
  return timeAttribution({ events, receiptTimesMs, refusals, mainThread });
}

/**
 * WHAT THE HOST SAID ABOUT A FRAME IT REFUSED, read from the Host's own logs.
 *
 * <p>
 * `local-stardew-bridge` publishes `bridge_frame_refused:<kind>:<validatorCode>` to a listener set production never subscribes
 * to, so `multiplayer-loop-dfa64643` closed on `invalid_snapshot:activeExecution` and no artifact said which frame kind or
 * which clause. The client now writes that same line to its own stderr; this reads it back so the run can answer the question
 * a fixer asks first.
 * </p>
 */
export function readBridgeDiagnostics(text) {
  const codes = [];
  for (const line of String(text ?? "").split(/\r?\n/u)) {
    const at = line.indexOf("[GameBuddy-diagnostic] ");
    if (at === -1) continue;
    const code = line.slice(at + "[GameBuddy-diagnostic] ".length).trim();
    if (code.length > 0 && !codes.includes(code)) codes.push(code);
  }
  return Object.freeze({
    examined: codes.length,
    codes: Object.freeze(codes),
    verdict: codes.length === 0 ? "not_measured" : "recorded",
  });
}

/** The Host logs this run captured, concatenated, or "" when it captured none. */
function readCapturedHostLog(runRoot) {
  const paths = [join(runRoot, "probe", "logs", "host.stdout.log"), join(runRoot, "probe", "logs", "host.stderr.log")];
  const parts = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    try {
      parts.push(decodeConsoleLog(readFileSync(path)));
    } catch {
      // A log this process cannot read is not a reading; the other one may still answer.
    }
  }
  return parts.join("\n");
}

/** The Mod log this run captured, as text, or "" when it captured none. */
function readCapturedModLog(traceRoot) {
  const captured = join(traceRoot, "smapi", "mod.log");
  const fallback = join(traceRoot, "mod.log");
  const path = [captured, fallback].find((candidate) => existsSync(candidate)) ?? null;
  if (path === null) return "";
  try {
    return decodeConsoleLog(readFileSync(path));
  } catch {
    return "";
  }
}

/**
 * WHAT THE MOD SAID ABOUT ITS OWN PROGRAM AUTHORITY WHILE THE RUN WAS GOING.
 *
 * <p>
 * The startup marker (`open_status=RecoveryRequired`) is a bad journal being opened. A COMPLETED WALK falling into
 * `RecoveryRequired` mid-run is a different event and was invisible: `multiplayer-loop-cf5a22e4` walked to the grocery and
 * the blacksmith, both receipts `Succeeded`, and both nodes immediately answered `terminal_rejected_by_authority` - the
 * companion then idled for three minutes and the day report only said `25/60`. Nothing counted it, because the old
 * recovery check read the startup line alone.
 *
 * <p>
 * Zero tolerance, and it is a count rather than a boolean so a reader sees whether one node fell or forty did.
 */
export function readRuntimeAuthority(text) {
  if (typeof text !== "string" || text.length === 0)
    return Object.freeze({
      examined: 0,
      openRecoveryRequired: 0,
      terminalRejectedByAuthority: 0,
      verdict: "not_measured",
    });
  const openRecoveryRequired = (text.match(/open_status=RecoveryRequired/g) ?? []).length;
  const terminalRejectedByAuthority = (text.match(/terminal_rejected_by_authority/g) ?? []).length;
  return Object.freeze({
    examined: countAuthorityLines(text),
    openRecoveryRequired,
    terminalRejectedByAuthority,
    verdict: terminalRejectedByAuthority > 0 ? "failed" : "passed",
  });
}

/** The driver writes the Mod's console as UTF-16LE; a UTF-8 read of it finds nothing and would report a false zero. */
function decodeConsoleLog(bytes) {
  const utf16 = bytes.length % 2 === 0 && bytes.includes(0);
  const text = bytes.toString(utf16 ? "utf16le" : "utf8");
  return text;
}

export function captureModLog(gamePath, traceRoot) {
  const candidates = [
    join(gamePath, "SMAPI-latest.txt"),
    join(process.env.APPDATA ?? "", "StardewValley", "ErrorLogs", "SMAPI-latest.txt"),
  ];
  const captured = candidates.find((candidate) => candidate.length > 0 && existsSync(candidate)) ?? null;
  const consoleRoot = join(dirname(traceRoot), "probe", "logs");
  const consoleFiles = existsSync(consoleRoot)
    ? readdirSync(consoleRoot)
        .filter((name) => name.endsWith(".log"))
        .map((name) => join(consoleRoot, name))
    : [];
  const consoleReadings = consoleFiles.map((file) => {
    const text = decodeConsoleLog(readFileSync(file));
    return Object.freeze({ file, authorityLines: countAuthorityLines(text), samples: samplesOf(text) });
  });
  const smapiText = captured === null ? "" : readFileSync(captured, "utf8");
  const smapiAuthority = countAuthorityLines(smapiText);
  const consoleAuthority = consoleReadings.reduce((total, reading) => total + reading.authorityLines, 0);
  const manifest = {
    searched: candidates,
    captured,
    ...(captured === null
      ? {}
      : {
          bytes: smapiText.length,
          digest: `sha256:${createHash("sha256").update(readFileSync(captured)).digest("hex")}`,
        }),
    // BOTH SOURCES, NAMED SEPARATELY: one is where SMAPI echoes, the other is where the Mod actually writes.
    authority: {
      smapiLog: smapiAuthority,
      modConsole: consoleAuthority,
      total: smapiAuthority + consoleAuthority,
      sources: consoleReadings.map(({ file, authorityLines }) => Object.freeze({ file, authorityLines })),
      samples: [...samplesOf(smapiText), ...consoleReadings.flatMap(({ samples }) => samples)].slice(0, 5),
    },
  };
  if (captured !== null) cpSync(captured, join(traceRoot, "mod-log.txt"));
  writeFileSync(join(traceRoot, "mod-log-sources.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return captured;
}

/** The lines themselves, so a reader does not have to trust the count. */
function samplesOf(text) {
  return text
    .split("\n")
    .filter((line) => line.includes("[GameBuddy-authority]"))
    .slice(0, 3)
    .map((line) => line.trim());
}

/** The loop runner's own JSON line, which carries the rubric and the fact counts. */
export function parseLoopResult(stdout) {
  const lines = cleanOutputLines(stdout);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    const at = line.indexOf("{");
    if (at < 0) continue;
    try {
      const value = JSON.parse(line.slice(at));
      if (value !== null && typeof value === "object" && typeof value.state === "string" && "rubric" in value)
        return value;
    } catch {
      // Not the loop's record; keep looking.
    }
  }
  return null;
}

/**
 * The paired runner's own JSON line (`PAIRED_RESULT {...}`). Its `slices` are what distinguish it from the loop's record:
 * the same line shape, stating four verdicts instead of a sampling measurement.
 */
export function parsePairedResult(stdout) {
  const lines = cleanOutputLines(stdout);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    const at = line.indexOf("{");
    if (at < 0) continue;
    try {
      const value = JSON.parse(line.slice(at));
      if (value !== null && typeof value === "object" && typeof value.state === "string" && Array.isArray(value.slices))
        return value;
    } catch {
      // Not the paired runner's record; keep looking.
    }
  }
  return null;
}

export { preparePairedHostPlayerChannel };

if (import.meta.main) {
  try {
    const report = await main(process.argv.slice(2));
    console.log(JSON.stringify(report));
    if (report.state !== "passed") process.exitCode = 2;
  } catch (error) {
    console.log(JSON.stringify({ state: "blocked", reasonCode: String(error?.message ?? error) }));
    process.exitCode = 1;
  }
}

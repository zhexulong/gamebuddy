/**
 * Pure planning and bootstrap preflight for the Stardew action-gate batch.
 *
 * The batch launches real game sessions, so two facts have to be decided before
 * any process starts:
 *
 *   - which route-resolved actions may share one launched session, and which
 *     are paired-live or refuse to be planned at all;
 *   - whether a fixture root already has the binding and read-only template an
 *     action run needs, and if not, which EXISTING authority prepares them.
 *
 * Grouping is explicit: only a contract that declares `isolationMode:
 * "shared_session"` may share a group with another action, and only within
 * the same fixture scenario. Every other action runs alone. A contract with
 * `tier: "paired_live"` is reported as paired-live and never enters the
 * single-player batch.
 *
 * Bootstrap never invents a launcher or edits a save. Missing binding is
 * prepared through the existing `-BootstrapNativeSave` launcher (whose branch
 * invokes `tools/bootstrap-stardew-native-local-player-fixture.mjs`), and a
 * missing template is captured through the existing
 * `tools/prepare-stardew-action-fixture.ps1 -InitializeFromSaveName` read-only
 * clone. Both commands go through an injectable command runner, and the
 * preflight fails closed when a Stardew/SMAPI process is running or an input
 * is unsafe.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gameStardewSaveRoot } from "./stardew-lane-scope.mjs";
import { normalizeLiveRunWindowMode } from "./stardew-live-run.mjs";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

export const SINGLE_PLAYER_TIER = "single_player_real_save";
export const PAIRED_LIVE_TIER = "paired_live";
export const ISOLATION_MODES = Object.freeze(["fresh_session", "shared_session", "reset"]);
export const DEFAULT_ISOLATION_MODE = "fresh_session";
export const SHARED_SESSION_ISOLATION = "shared_session";

export const STARDEW_GAME_PROCESS_NAMES = Object.freeze(["StardewModdingAPI", "Stardew Valley", "StardewValley"]);

/** Existing authority artifacts only. Nothing in this module creates a launcher. */
export const BOOTSTRAP_FIXTURE_SCRIPT_PATH = join(
  REPOSITORY_ROOT,
  "tools",
  "bootstrap-stardew-native-local-player-fixture.mjs",
);
export const MOVE_FIXTURE_LAUNCHER_PATH = join(
  REPOSITORY_ROOT,
  "packages",
  "stardew-tooling",
  "scripts",
  "run-stardew-native-local-player-move-fixture.ps1",
);
export const PREPARE_ACTION_FIXTURE_SCRIPT_PATH = join(REPOSITORY_ROOT, "tools", "prepare-stardew-action-fixture.ps1");

export const LOGICAL_SAVE_NAME = /^GameBuddyFixture[A-Za-z0-9]{0,64}$/u;
export const OBSERVED_SAVE_SLOT = /^(GameBuddyFixture[A-Za-z0-9]{0,64})_([0-9]{1,32})$/u;
/** The template harness's own parameter pattern (`prepare-stardew-action-fixture.ps1`). */
export const TEMPLATE_NAME = /^GameBuddyFixture[A-Za-z0-9_-]{0,96}$/u;
const ACTION_ID = /^[a-z][a-z0-9_]{1,127}$/u;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const DEFAULT_BOOTSTRAP_TIMEOUT_SECONDS = 120;
const BOOTSTRAP_COMMAND_GRACE_SECONDS = 60;

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function describeError(error) {
  return String(error instanceof Error ? error.message : error).slice(0, 160);
}

function freezeGroup(group) {
  return Object.freeze({
    key: group.key,
    fixtureScenario: group.fixtureScenario,
    isolationMode: group.isolationMode,
    sharedSession: group.sharedSession,
    actions: Object.freeze(group.actions.map((action) => Object.freeze(action))),
  });
}

/**
 * Group route-resolved actions into launch units.
 *
 * `routes` are the outputs of `resolveStardewActionGateRoute`. A row with a
 * route problem is reported in `blocked`, a `paired_live` row in `pairedLive`,
 * and only `single_player_real_save` rows become groups. `shared_session` is
 * the sole mode that joins rows, and only when the fixture scenario is known:
 * two defaults never share a launch just because their scenario strings match.
 */
export function groupRouteResolvedRows(routes) {
  if (!Array.isArray(routes)) throw new TypeError("stardew_action_gate_routes_required");
  const groups = [];
  const groupsByKey = new Map();
  const pairedLive = [];
  const blocked = [];

  for (const route of routes) {
    const actionId = route?.action;
    if (typeof actionId !== "string" || !ACTION_ID.test(actionId)) {
      throw new TypeError(`stardew_action_gate_route_invalid_action:${String(actionId)}`);
    }
    if (route.problem !== null && route.problem !== undefined) {
      blocked.push(
        Object.freeze({
          actionId,
          state: "blocked",
          reasonCode: `gate_route_${String(route.problem.code)}`,
          route,
        }),
      );
      continue;
    }
    const contract = isPlainObject(route.contract) ? route.contract : null;
    const tier = contract?.tier ?? route.tier ?? SINGLE_PLAYER_TIER;
    const isolationMode = contract?.isolationMode ?? route.isolationMode ?? DEFAULT_ISOLATION_MODE;
    const fixtureScenario = route.evidence?.scenario ?? contract?.fixtureScenario ?? route.fixtureScenario ?? null;

    if (tier === PAIRED_LIVE_TIER) {
      pairedLive.push(
        Object.freeze({
          actionId,
          tier: PAIRED_LIVE_TIER,
          reasonCode: "paired_live",
          fixtureScenario: typeof fixtureScenario === "string" ? fixtureScenario : null,
          route,
        }),
      );
      continue;
    }
    if (tier !== SINGLE_PLAYER_TIER) {
      blocked.push(
        Object.freeze({
          actionId,
          state: "blocked",
          reasonCode: `gate_tier_not_batchable:${String(tier)}`,
          route,
        }),
      );
      continue;
    }
    if (!ISOLATION_MODES.includes(isolationMode)) {
      blocked.push(
        Object.freeze({
          actionId,
          state: "blocked",
          reasonCode: `invalid_isolation_mode:${String(isolationMode)}`,
          route,
        }),
      );
      continue;
    }
    if (fixtureScenario !== null && typeof fixtureScenario !== "string") {
      blocked.push(
        Object.freeze({
          actionId,
          state: "blocked",
          reasonCode: "invalid_fixture_scenario",
          route,
        }),
      );
      continue;
    }
    if (
      isolationMode === SHARED_SESSION_ISOLATION &&
      (typeof fixtureScenario !== "string" || fixtureScenario.length === 0)
    ) {
      blocked.push(
        Object.freeze({
          actionId,
          state: "blocked",
          reasonCode: "shared_session_scenario_missing",
          route,
        }),
      );
      continue;
    }

    const scenarioName = fixtureScenario === null ? "none" : fixtureScenario;
    if (isolationMode === SHARED_SESSION_ISOLATION) {
      const key = `${scenarioName}/${isolationMode}`;
      let group = groupsByKey.get(key);
      if (group === undefined) {
        group = { key, fixtureScenario, isolationMode, sharedSession: true, actions: [] };
        groupsByKey.set(key, group);
        groups.push(group);
      }
      group.actions.push({ actionId, route });
      continue;
    }
    groups.push({
      key: `${scenarioName}/${isolationMode}/${actionId}`,
      fixtureScenario,
      isolationMode,
      sharedSession: false,
      actions: [{ actionId, route }],
    });
  }

  return Object.freeze({
    groups: Object.freeze(groups.map(freezeGroup)),
    pairedLive: Object.freeze(pairedLive),
    blocked: Object.freeze(blocked),
  });
}

export function logicalNameFromObservedSlot(slot) {
  if (typeof slot !== "string") return null;
  const match = OBSERVED_SAVE_SLOT.exec(slot);
  return match === null ? null : match[1];
}

function isOpaqueId(value) {
  return typeof value === "string" && OPAQUE_ID.test(value);
}

function isValidBinding(binding) {
  if (!isPlainObject(binding) || binding.version !== 1) return false;
  if (typeof binding.observedSaveSlot !== "string" || !OBSERVED_SAVE_SLOT.test(binding.observedSaveSlot)) return false;
  if (binding.logicalSaveName !== logicalNameFromObservedSlot(binding.observedSaveSlot)) return false;
  return [binding.saveId, binding.worldId, binding.playerId, binding.companionId].every(isOpaqueId);
}

function inspectTemplate(fixtureRoot, templateName) {
  if (typeof templateName !== "string" || templateName.length === 0)
    return Object.freeze({ templatePath: null, templateReady: false, templateProblem: null });
  const templatePath = join(fixtureRoot, "templates", templateName);
  let metadata;
  try {
    metadata = lstatSync(templatePath);
  } catch (error) {
    if (error?.code === "ENOENT") return Object.freeze({ templatePath, templateReady: false, templateProblem: null });
    return Object.freeze({ templatePath, templateReady: false, templateProblem: "template_unreadable" });
  }
  if (metadata.isSymbolicLink())
    return Object.freeze({ templatePath, templateReady: false, templateProblem: "template_symlink" });
  if (!metadata.isDirectory())
    return Object.freeze({ templatePath, templateReady: false, templateProblem: "template_not_directory" });
  for (const fileName of [templateName, "SaveGameInfo"]) {
    try {
      const file = lstatSync(join(templatePath, fileName));
      if (file.isSymbolicLink() || !file.isFile())
        return Object.freeze({
          templatePath,
          templateReady: false,
          templateProblem: `template_file_invalid:${fileName}`,
        });
    } catch {
      return Object.freeze({ templatePath, templateReady: false, templateProblem: "template_incomplete" });
    }
  }
  return Object.freeze({ templatePath, templateReady: true, templateProblem: null });
}

/**
 * Read-only fixture-root inspection: is there a valid binding for the target,
 * and is its read-only template complete?
 */
export function inspectFixtureBootstrapState({
  fixtureRoot,
  saveName = null,
  templateName = null,
  logicalSaveName = null,
} = {}) {
  if (typeof fixtureRoot !== "string" || fixtureRoot.length === 0 || !isAbsolute(fixtureRoot))
    throw new TypeError("stardew_fixture_root_must_be_absolute");
  const rootExists = existsSync(fixtureRoot);
  let binding = null;
  let bindingPath = null;
  let bindingFileName = null;
  let bindingProblem = null;

  if (rootExists) {
    const names = readdirSync(fixtureRoot)
      .filter((name) => name.endsWith(".native-local-binding.json"))
      .sort();
    const parsed = [];
    for (const name of names) {
      const path = join(fixtureRoot, name);
      try {
        const metadata = lstatSync(path);
        if (metadata.isSymbolicLink() || !metadata.isFile()) {
          bindingProblem ??= `binding_not_file:${name}`;
          continue;
        }
        const raw = JSON.parse(readFileSync(path, "utf8"));
        if (!isValidBinding(raw)) {
          bindingProblem ??= `binding_invalid:${name}`;
          continue;
        }
        parsed.push({ binding: raw, bindingPath: path, fileName: name });
      } catch {
        bindingProblem ??= `binding_unreadable:${name}`;
      }
    }

    const targetObserved = typeof saveName === "string" && OBSERVED_SAVE_SLOT.test(saveName) ? saveName : null;
    const targetLogical =
      typeof logicalSaveName === "string" && LOGICAL_SAVE_NAME.test(logicalSaveName)
        ? logicalSaveName
        : typeof saveName === "string" && LOGICAL_SAVE_NAME.test(saveName)
          ? saveName
          : null;
    if (bindingProblem === null && (targetObserved !== null || targetLogical !== null)) {
      const observedMatches =
        targetObserved === null ? [] : parsed.filter((entry) => entry.binding.observedSaveSlot === targetObserved);
      const logicalMatches =
        targetLogical === null ? [] : parsed.filter((entry) => entry.binding.logicalSaveName === targetLogical);
      const matches = targetObserved !== null && observedMatches.length > 0 ? observedMatches : logicalMatches;
      if (matches.length > 1) {
        bindingProblem = `binding_ambiguous:${matches.map((entry) => entry.fileName).join(",")}`;
      } else if (matches.length === 1) {
        binding = matches[0].binding;
        bindingPath = matches[0].bindingPath;
        bindingFileName = matches[0].fileName;
      }
    }
  }

  const resolvedTemplateName =
    typeof templateName === "string" && templateName.length > 0
      ? templateName
      : binding !== null
        ? binding.observedSaveSlot
        : typeof saveName === "string" && OBSERVED_SAVE_SLOT.test(saveName)
          ? saveName
          : null;
  const template = rootExists
    ? inspectTemplate(fixtureRoot, resolvedTemplateName)
    : Object.freeze({ templatePath: null, templateReady: false, templateProblem: null });
  const missing = [];
  if (binding === null && bindingProblem === null) missing.push("binding");
  if (!template.templateReady && template.templateProblem === null) missing.push("template");
  return Object.freeze({
    fixtureRoot,
    fixtureRootExists: rootExists,
    binding,
    bindingPath,
    bindingFileName,
    bindingProblem,
    templateName: resolvedTemplateName,
    templatePath: template.templatePath,
    templateReady: template.templateReady,
    templateProblem: template.templateProblem,
    missing: Object.freeze(missing),
    ready: bindingProblem === null && template.templateProblem === null && binding !== null && template.templateReady,
  });
}

function blockedResult(reasonCode, extra = {}) {
  return Object.freeze({ state: "blocked", reasonCode, steps: Object.freeze([]), ...extra });
}

function pathIsSameOrInside(parent, candidate) {
  const normalizedParent = resolve(parent);
  const normalizedCandidate = resolve(candidate);
  const parentValue = process.platform === "win32" ? normalizedParent.toLowerCase() : normalizedParent;
  const candidateValue = process.platform === "win32" ? normalizedCandidate.toLowerCase() : normalizedCandidate;
  const relation = relative(parentValue, candidateValue);
  return relation === "" || !(relation.startsWith("..") || isAbsolute(relation));
}

function pathsOverlap(first, second) {
  return pathIsSameOrInside(first, second) || pathIsSameOrInside(second, first);
}

function unsafePath(value, reasonCode) {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0") || !isAbsolute(value))
    return blockedResult(reasonCode);
  return null;
}

function validateOptions(rawOptions) {
  if (!isPlainObject(rawOptions)) return { blocked: blockedResult("unsafe_bootstrap_options") };
  const options = rawOptions;

  for (const [reasonCode, value] of [
    ["unsafe_fixture_root_path", options.fixtureRoot],
    ["unsafe_mods_path", options.modsPath],
    ["unsafe_release_dir", options.releaseDir],
    ["unsafe_game_path", options.gamePath],
  ]) {
    const blocked = unsafePath(value, reasonCode);
    if (blocked !== null) return { blocked };
  }
  let metadata;
  try {
    metadata = lstatSync(options.fixtureRoot);
  } catch (error) {
    if (error?.code === "ENOENT") return { blocked: blockedResult("unsafe_fixture_root_missing") };
    return { blocked: blockedResult("unsafe_fixture_root_path") };
  }
  if (metadata.isSymbolicLink()) return { blocked: blockedResult("unsafe_fixture_root_link") };
  if (!metadata.isDirectory()) return { blocked: blockedResult("unsafe_fixture_root_not_directory") };

  let stardewSaveRoot = options.stardewSaveRoot;
  if (stardewSaveRoot === undefined) {
    try {
      stardewSaveRoot = gameStardewSaveRoot();
    } catch {
      return { blocked: blockedResult("unsafe_stardew_save_root") };
    }
  }
  const saveRootBlocked = unsafePath(stardewSaveRoot, "unsafe_stardew_save_root");
  if (saveRootBlocked !== null) return { blocked: saveRootBlocked };
  if (pathsOverlap(options.fixtureRoot, stardewSaveRoot))
    return { blocked: blockedResult("unsafe_fixture_save_roots_overlap") };

  const rawSaveName = options.saveName ?? null;
  const rawTemplateName = options.templateName ?? null;
  const rawLogicalName = options.logicalSaveName ?? null;
  if (rawSaveName !== null && typeof rawSaveName !== "string") return { blocked: blockedResult("unsafe_save_name") };
  if (rawTemplateName !== null && typeof rawTemplateName !== "string")
    return { blocked: blockedResult("unsafe_template_name") };
  if (rawLogicalName !== null && typeof rawLogicalName !== "string")
    return { blocked: blockedResult("unsafe_logical_save_name") };

  let targetObservedSlot = null;
  let derivedLogicalName = null;
  if (rawSaveName !== null) {
    if (OBSERVED_SAVE_SLOT.test(rawSaveName)) {
      targetObservedSlot = rawSaveName;
      derivedLogicalName = logicalNameFromObservedSlot(rawSaveName);
    } else if (LOGICAL_SAVE_NAME.test(rawSaveName)) {
      derivedLogicalName = rawSaveName;
    } else {
      return { blocked: blockedResult("unsafe_save_name") };
    }
  }
  if (rawLogicalName !== null) {
    if (!LOGICAL_SAVE_NAME.test(rawLogicalName)) return { blocked: blockedResult("unsafe_logical_save_name") };
    if (derivedLogicalName !== null && derivedLogicalName !== rawLogicalName)
      return { blocked: blockedResult("unsafe_logical_save_name_mismatch") };
  }
  const logicalSaveName = rawLogicalName ?? derivedLogicalName;

  if (rawTemplateName !== null) {
    if (!TEMPLATE_NAME.test(rawTemplateName)) return { blocked: blockedResult("unsafe_template_name") };
    if (OBSERVED_SAVE_SLOT.test(rawTemplateName)) {
      if (targetObservedSlot !== null && targetObservedSlot !== rawTemplateName)
        return { blocked: blockedResult("unsafe_template_save_mismatch") };
      targetObservedSlot ??= rawTemplateName;
    } else if (targetObservedSlot !== null && targetObservedSlot !== rawTemplateName) {
      return { blocked: blockedResult("unsafe_template_save_mismatch") };
    }
  }
  if (rawSaveName === null && logicalSaveName === null && targetObservedSlot === null)
    return { blocked: blockedResult("unsafe_save_name") };
  if (rawSaveName === null && logicalSaveName === null) return { blocked: blockedResult("unsafe_logical_save_name") };

  const action = options.action ?? null;
  if (action !== null && (typeof action !== "string" || !ACTION_ID.test(action)))
    return { blocked: blockedResult("unsafe_action_id") };

  const timeoutSeconds = options.timeoutSeconds ?? DEFAULT_BOOTSTRAP_TIMEOUT_SECONDS;
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 300)
    return { blocked: blockedResult("unsafe_timeout_seconds") };

  let windowMode;
  try {
    windowMode = normalizeLiveRunWindowMode(options.windowMode ?? "background");
  } catch {
    return { blocked: blockedResult("unsafe_window_mode") };
  }

  const runDir = options.runDir ?? join(options.fixtureRoot, ".action-gate-bootstrap");
  const runDirBlocked = unsafePath(runDir, "unsafe_run_dir");
  if (runDirBlocked !== null) return { blocked: runDirBlocked };

  const powershell = options.powershell ?? "pwsh";
  if (typeof powershell !== "string" || powershell.length === 0 || powershell.includes("\0"))
    return { blocked: blockedResult("unsafe_powershell") };

  const launcherPath = options.launcherPath ?? MOVE_FIXTURE_LAUNCHER_PATH;
  const prepareScriptPath = options.prepareScriptPath ?? PREPARE_ACTION_FIXTURE_SCRIPT_PATH;
  if (typeof launcherPath !== "string" || launcherPath.length === 0 || !isAbsolute(launcherPath))
    return { blocked: blockedResult("unsafe_bootstrap_launcher_path") };
  if (typeof prepareScriptPath !== "string" || prepareScriptPath.length === 0 || !isAbsolute(prepareScriptPath))
    return { blocked: blockedResult("unsafe_prepare_script_path") };

  return {
    values: Object.freeze({
      fixtureRoot: options.fixtureRoot,
      modsPath: options.modsPath,
      releaseDir: options.releaseDir,
      gamePath: options.gamePath,
      stardewSaveRoot,
      rawSaveName,
      rawTemplateName,
      logicalSaveName,
      targetObservedSlot,
      action,
      timeoutSeconds,
      windowMode,
      runDir,
      powershell,
      launcherPath,
      prepareScriptPath,
    }),
  };
}

export function buildBootstrapLauncherArgs({
  fixtureRoot,
  modsPath,
  releaseDir,
  gamePath,
  logicalSaveName,
  resultFile,
  lifecycleResultFile,
  action = null,
  windowMode = "background",
  timeoutSeconds = DEFAULT_BOOTSTRAP_TIMEOUT_SECONDS,
  launcherPath = MOVE_FIXTURE_LAUNCHER_PATH,
}) {
  return Object.freeze([
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    launcherPath,
    "-GamePath",
    gamePath,
    "-ModsPath",
    modsPath,
    "-FixtureRoot",
    fixtureRoot,
    "-SaveName",
    logicalSaveName,
    "-TemplateName",
    logicalSaveName,
    "-ReleaseDir",
    releaseDir,
    "-ResultFile",
    resultFile,
    "-LifecycleResultFile",
    lifecycleResultFile,
    ...(action === null ? [] : ["-Action", action]),
    "-WindowMode",
    windowMode,
    "-TimeoutSeconds",
    String(timeoutSeconds),
    "-BootstrapNativeSave",
  ]);
}

export function buildInitializeTemplateArgs({
  fixtureRoot,
  observedSaveSlot,
  stardewSaveRoot,
  prepareScriptPath = PREPARE_ACTION_FIXTURE_SCRIPT_PATH,
}) {
  return Object.freeze([
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    prepareScriptPath,
    "-FixtureRoot",
    fixtureRoot,
    "-TemplateName",
    observedSaveSlot,
    "-SaveName",
    observedSaveSlot,
    "-StardewSaveRoot",
    stardewSaveRoot,
    "-InitializeFromSaveName",
    observedSaveSlot,
  ]);
}

export function defaultRunCommand({ command, args, cwd, timeoutMs }) {
  const result = spawnSync(command, args, {
    cwd,
    windowsHide: true,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  return Object.freeze({
    exitCode: result.status ?? null,
    timedOut: result.error?.code === "ETIMEDOUT",
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? result.error?.message ?? ""),
  });
}

function normalizeProcessName(name) {
  return String(name)
    .trim()
    .toLowerCase()
    .replace(/\.exe$/u, "");
}

export function defaultListGameProcesses() {
  if (process.platform !== "win32") throw new Error("stardew_game_process_check_unsupported_platform");
  const probe = spawnSync("tasklist.exe", ["/FO", "CSV", "/NH"], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (probe.error || probe.status !== 0)
    throw new Error(`stardew_game_process_check_failed:${probe.status ?? "spawn"}`);
  const wanted = new Set(STARDEW_GAME_PROCESS_NAMES.map(normalizeProcessName));
  const running = [];
  for (const line of String(probe.stdout ?? "").split(/\r?\n/u)) {
    const match = /^"([^"]+)"/u.exec(line.trim());
    if (match === null) continue;
    const imageName = match[1];
    if (!wanted.has(normalizeProcessName(imageName))) continue;
    const pidText = line.split('","')[1] ?? "";
    running.push(Object.freeze({ name: imageName, id: Number.parseInt(pidText, 10) || null }));
  }
  return Object.freeze(running);
}

function summarizeProcesses(processes) {
  return Object.freeze(
    processes.slice(0, 16).map((process) => {
      if (typeof process === "string") return process;
      const name = typeof process?.name === "string" ? process.name : "unknown";
      return process?.id === undefined || process?.id === null ? name : `${name}#${String(process.id)}`;
    }),
  );
}

function outcomeFailureReason(prefix, outcome) {
  if (outcome?.timedOut === true) return `${prefix}:timeout`;
  if (outcome?.exitCode !== 0) return `${prefix}:${outcome?.exitCode ?? "none"}`;
  return null;
}

async function runStep({ runCommand, step, command, args, timeoutSeconds }) {
  try {
    const outcome = await runCommand({
      step,
      command,
      args,
      cwd: REPOSITORY_ROOT,
      timeoutMs: (timeoutSeconds + BOOTSTRAP_COMMAND_GRACE_SECONDS) * 1_000,
    });
    return { outcome };
  } catch (error) {
    return { error: describeError(error) };
  }
}

/**
 * Ensure a fixture root has a valid binding and a complete read-only template.
 *
 * Returns `{ state: "ready", ... }` or `{ state: "blocked", reasonCode, ... }`;
 * it never launches a game itself. Missing binding invokes the existing
 * `-BootstrapNativeSave` launcher, then missing template invokes the existing
 * `prepare-stardew-action-fixture.ps1 -InitializeFromSaveName` clone. Both go
 * through `dependencies.runCommand` so tests use a fake authority chain and
 * never touch a real process or save.
 */
export async function preflightFixtureBootstrap(rawOptions = {}, dependencies = {}) {
  const { runCommand = defaultRunCommand, listGameProcesses = defaultListGameProcesses } = dependencies;
  const validation = validateOptions(rawOptions);
  if (validation.blocked !== undefined) return validation.blocked;
  const values = validation.values;

  const checkProcesses = async (stage) => {
    let running;
    try {
      running = await listGameProcesses();
    } catch (error) {
      return blockedResult("stardew_process_check_failed", { stage, detail: describeError(error) });
    }
    if (!Array.isArray(running)) return blockedResult("stardew_process_check_failed", { stage });
    if (running.length > 0)
      return blockedResult("stardew_process_running", {
        stage,
        runningProcesses: summarizeProcesses(running),
      });
    return null;
  };

  const initialProcesses = await checkProcesses("initial");
  if (initialProcesses !== null) return initialProcesses;

  const steps = [];
  const blockWithSteps = (reasonCode, extra = {}) =>
    blockedResult(reasonCode, { steps: Object.freeze([...steps]), ...extra });
  let inspected = inspectFixtureBootstrapState({
    fixtureRoot: values.fixtureRoot,
    saveName: values.targetObservedSlot ?? values.rawSaveName,
    templateName: values.rawTemplateName,
    logicalSaveName: values.logicalSaveName,
  });
  if (inspected.bindingProblem !== null) return blockWithSteps(`fixture_${inspected.bindingProblem}`);
  if (inspected.templateProblem !== null) return blockWithSteps(`fixture_${inspected.templateProblem}`);

  let binding = inspected.binding;
  if (binding !== null) {
    const observed = binding.observedSaveSlot;
    if (values.targetObservedSlot !== null && observed !== values.targetObservedSlot)
      return blockWithSteps(`bootstrap_observed_slot_mismatch:${observed}`);
  } else {
    if (values.logicalSaveName === null) return blockWithSteps("unsafe_logical_save_name");
    if (!existsSync(values.launcherPath))
      return blockWithSteps("bootstrap_authority_missing", { path: values.launcherPath });
    if (!existsSync(BOOTSTRAP_FIXTURE_SCRIPT_PATH))
      return blockWithSteps("bootstrap_authority_missing", { path: BOOTSTRAP_FIXTURE_SCRIPT_PATH });
    mkdirSync(values.runDir, { recursive: true });
    const resultFile = join(values.runDir, "bootstrap.result.json");
    const lifecycleResultFile = join(values.runDir, "bootstrap.lifecycle.json");
    const args = buildBootstrapLauncherArgs({
      fixtureRoot: values.fixtureRoot,
      modsPath: values.modsPath,
      releaseDir: values.releaseDir,
      gamePath: values.gamePath,
      logicalSaveName: values.logicalSaveName,
      resultFile,
      lifecycleResultFile,
      action: values.action,
      windowMode: values.windowMode,
      timeoutSeconds: values.timeoutSeconds,
      launcherPath: values.launcherPath,
    });
    steps.push("bootstrap_binding");
    const executed = await runStep({
      runCommand,
      step: "bootstrap_binding",
      command: values.powershell,
      args,
      timeoutSeconds: values.timeoutSeconds,
    });
    if (executed.error !== undefined) return blockWithSteps(`bootstrap_launcher_failed:${executed.error}`);
    const failure = outcomeFailureReason("bootstrap_launcher_failed", executed.outcome);
    if (failure !== null) return blockWithSteps(failure);

    inspected = inspectFixtureBootstrapState({
      fixtureRoot: values.fixtureRoot,
      templateName: values.rawTemplateName,
      logicalSaveName: values.logicalSaveName,
    });
    if (inspected.bindingProblem !== null) return blockWithSteps(`fixture_${inspected.bindingProblem}`);
    if (inspected.binding === null) return blockWithSteps("bootstrap_binding_missing");
    binding = inspected.binding;
    const observed = binding.observedSaveSlot;
    if (values.targetObservedSlot !== null && observed !== values.targetObservedSlot)
      return blockWithSteps(`bootstrap_observed_slot_mismatch:${observed}`);
    const afterBootstrapProcesses = await checkProcesses("after_bootstrap_binding");
    if (afterBootstrapProcesses !== null)
      return blockedResult(afterBootstrapProcesses.reasonCode, {
        ...afterBootstrapProcesses,
        steps: Object.freeze([...steps]),
      });
  }

  if (binding === null) return blockWithSteps("bootstrap_binding_missing");
  const observedSaveSlot = binding.observedSaveSlot;
  if (values.rawTemplateName !== null && values.rawTemplateName !== observedSaveSlot)
    return blockWithSteps("unsafe_template_save_mismatch");
  const templateName = observedSaveSlot;

  inspected = inspectFixtureBootstrapState({
    fixtureRoot: values.fixtureRoot,
    saveName: observedSaveSlot,
    templateName,
  });
  if (inspected.bindingProblem !== null) return blockWithSteps(`fixture_${inspected.bindingProblem}`);
  if (inspected.templateProblem !== null) return blockWithSteps(`fixture_${inspected.templateProblem}`);

  let templateInitialized = false;
  if (!inspected.templateReady) {
    if (!existsSync(values.prepareScriptPath))
      return blockWithSteps("bootstrap_authority_missing", { path: values.prepareScriptPath });
    const args = buildInitializeTemplateArgs({
      fixtureRoot: values.fixtureRoot,
      observedSaveSlot,
      stardewSaveRoot: values.stardewSaveRoot,
      prepareScriptPath: values.prepareScriptPath,
    });
    steps.push("initialize_template");
    const executed = await runStep({
      runCommand,
      step: "initialize_template",
      command: values.powershell,
      args,
      timeoutSeconds: values.timeoutSeconds,
    });
    if (executed.error !== undefined) return blockWithSteps(`template_initialize_failed:${executed.error}`);
    const failure = outcomeFailureReason("template_initialize_failed", executed.outcome);
    if (failure !== null) return blockWithSteps(failure);
    templateInitialized = true;

    inspected = inspectFixtureBootstrapState({
      fixtureRoot: values.fixtureRoot,
      saveName: observedSaveSlot,
      templateName,
    });
    if (inspected.templateProblem !== null) return blockWithSteps(`fixture_${inspected.templateProblem}`);
    if (!inspected.templateReady) return blockWithSteps("template_missing_after_initialize");
  }

  return Object.freeze({
    state: "ready",
    reasonCode: "fixture_bootstrap_ready",
    fixtureRoot: values.fixtureRoot,
    saveName: observedSaveSlot,
    templateName,
    observedSaveSlot,
    bindingPath: inspected.bindingPath ?? null,
    templatePath: inspected.templatePath,
    bootstrapped: steps.includes("bootstrap_binding"),
    templateInitialized,
    steps: Object.freeze([...steps]),
  });
}

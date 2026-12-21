/**
 * External player-launched Stardew probe support for the headless Game
 * Operational Gate runner.
 *
 * The Host entry publishes the same-user player-launched service discovery
 * record and waits for an authenticated Mod `request_session` with
 * `confirmed: true`. The runner supplies the external Stardew + SMAPI + Mod
 * process through the Mod's existing environment-gated probe contract, either
 * by launching it from explicit bounded config or by attaching to one the
 * operator already started. This module never fabricates confirmation, never
 * reads the Mod's evidence as gate success, and terminates only the exact
 * process tree the runner spawned.
 */
import { spawn } from "node:child_process";
import { lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { LIVE_RUN_WINDOW_MODES } from "../live-run-window-modes.generated.mjs";

export const EXTERNAL_GAME_DISCOVERY_TIMEOUT_MS = 120_000;
export const EXTERNAL_GAME_DISCOVERY_POLL_INTERVAL_MS = 100;
export const EXTERNAL_GAME_MODES = Object.freeze(["launch", "attach"]);
export const EXTERNAL_GAME_DEFAULT_SERVICE_HOLD_MS = 300_000;
export const EXTERNAL_GAME_PROBE_ENV_PREFIX = "GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE";

const PATH_LIMIT = 4096;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;
const SAVE_SLOT = /^[^\\/\0\r\n<>:"|?*]{1,128}$/;
const ATTACH_KEYS = Object.freeze(["mode", "discoveryPath"]);
const LAUNCH_REQUIRED_KEYS = Object.freeze([
  "mode",
  "discoveryPath",
  "gameRoot",
  "modsPath",
  "saveSlot",
  "evidencePath",
]);
const LAUNCH_OPTIONAL_KEYS = Object.freeze(["probeDelayMs", "serviceHoldMs", "stopAfterMs"]);
const MAX_TIMING_MS = 3_600_000;

function isPlainRecord(value) {
  try {
    return (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.getOwnPropertySymbols(value).length === 0
    );
  } catch {
    return false;
  }
}

function isAbsolutePathString(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes("\0") &&
    !/[\r\n]/.test(value) &&
    isAbsolute(value)
  );
}

function hasExactKeys(value, keys) {
  if (!isPlainRecord(value)) return false;
  const names = Object.getOwnPropertyNames(value).sort();
  const expected = [...keys].sort();
  return names.length === expected.length && names.every((name, index) => name === expected[index]);
}

function isValidSaveSlot(value) {
  return typeof value === "string" && SAVE_SLOT.test(value) && value !== "." && value !== "..";
}

function validTiming(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_TIMING_MS;
}

function validWindowMode(value) {
  return typeof value === "string" && LIVE_RUN_WINDOW_MODES.includes(value);
}

function configError(code) {
  return new Error(code);
}

export function parseExternalGameConfig(value) {
  if (!isPlainRecord(value)) throw configError("external_game_config_invalid");
  if (value.mode !== "launch" && value.mode !== "attach") throw configError("external_game_mode_invalid");
  if (value.mode === "attach") {
    if (!hasExactKeys(value, ATTACH_KEYS)) throw configError("external_game_config_invalid");
    if (!isAbsolutePathString(value.discoveryPath)) throw configError("external_game_discovery_path_invalid");
    return Object.freeze({ mode: "attach", discoveryPath: value.discoveryPath });
  }
  const names = Object.getOwnPropertyNames(value);
  if (
    !LAUNCH_REQUIRED_KEYS.every((key) => Object.hasOwn(value, key)) ||
    names.some((key) => !(LAUNCH_REQUIRED_KEYS.includes(key) || LAUNCH_OPTIONAL_KEYS.includes(key)))
  )
    throw configError("external_game_config_invalid");
  if (!isAbsolutePathString(value.discoveryPath)) throw configError("external_game_discovery_path_invalid");
  if (!isAbsolutePathString(value.gameRoot)) throw configError("external_game_game_root_invalid");
  if (!isAbsolutePathString(value.modsPath)) throw configError("external_game_mods_path_invalid");
  if (!isValidSaveSlot(value.saveSlot)) throw configError("external_game_save_slot_invalid");
  if (!isAbsolutePathString(value.evidencePath)) throw configError("external_game_evidence_path_invalid");
  if (value.probeDelayMs !== undefined && !validTiming(value.probeDelayMs))
    throw configError("external_game_timing_invalid");
  if (value.serviceHoldMs !== undefined && !validTiming(value.serviceHoldMs))
    throw configError("external_game_timing_invalid");
  if (value.stopAfterMs !== undefined && !validTiming(value.stopAfterMs))
    throw configError("external_game_timing_invalid");
  return Object.freeze({
    mode: "launch",
    discoveryPath: value.discoveryPath,
    gameRoot: value.gameRoot,
    modsPath: value.modsPath,
    saveSlot: value.saveSlot,
    evidencePath: value.evidencePath,
    serviceHoldMs: value.serviceHoldMs ?? EXTERNAL_GAME_DEFAULT_SERVICE_HOLD_MS,
    ...(value.probeDelayMs === undefined ? {} : { probeDelayMs: value.probeDelayMs }),
    ...(value.stopAfterMs === undefined ? {} : { stopAfterMs: value.stopAfterMs }),
  });
}

export function buildExternalGameProbeEnvironment(config, { windowMode, baseEnvironment = process.env } = {}) {
  const normalized = parseExternalGameConfig(config);
  if (normalized.mode !== "launch") throw configError("external_game_mode_launch_required");
  if (!validWindowMode(windowMode)) throw configError("external_game_window_mode_invalid");
  const environment = {};
  for (const [name, value] of Object.entries(baseEnvironment ?? {})) {
    if (typeof value !== "string") continue;
    if (name.startsWith(EXTERNAL_GAME_PROBE_ENV_PREFIX)) continue;
    if (name === "GAMEBUDDY_WINDOW_MODE" || name === "GAMEBUDDY_CONTROL_PIPE" || name === "GAMEBUDDY_CONTROL_TOKEN")
      continue;
    environment[name] = value;
  }
  environment[EXTERNAL_GAME_PROBE_ENV_PREFIX] = "service";
  environment[`${EXTERNAL_GAME_PROBE_ENV_PREFIX}_SAVE`] = normalized.saveSlot;
  environment[`${EXTERNAL_GAME_PROBE_ENV_PREFIX}_EVIDENCE`] = normalized.evidencePath;
  environment[`${EXTERNAL_GAME_PROBE_ENV_PREFIX}_DISCOVERY`] = normalized.discoveryPath;
  environment[`${EXTERNAL_GAME_PROBE_ENV_PREFIX}_SERVICE_HOLD_MS`] = String(normalized.serviceHoldMs);
  if (normalized.probeDelayMs !== undefined)
    environment[`${EXTERNAL_GAME_PROBE_ENV_PREFIX}_DELAY_MS`] = String(normalized.probeDelayMs);
  if (normalized.stopAfterMs !== undefined)
    environment[`${EXTERNAL_GAME_PROBE_ENV_PREFIX}_STOP_AFTER_MS`] = String(normalized.stopAfterMs);
  environment.GAMEBUDDY_WINDOW_MODE = windowMode;
  return Object.freeze(environment);
}

export async function readExternalGameDiscoveryRecord(discoveryPath, { readFile: read = readFile } = {}) {
  if (!isAbsolutePathString(discoveryPath)) throw configError("external_game_discovery_path_invalid");
  let text;
  try {
    text = await read(discoveryPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw configError("external_game_discovery_invalid");
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw configError("external_game_discovery_invalid");
  }
  if (
    !isPlainRecord(parsed) ||
    parsed.schemaVersion !== 1 ||
    parsed.protocolVersion !== 1 ||
    typeof parsed.pipeName !== "string" ||
    !IDENTIFIER.test(parsed.pipeName) ||
    typeof parsed.serviceInstanceId !== "string" ||
    parsed.serviceInstanceId.length < 1 ||
    parsed.serviceInstanceId.length > 128
  )
    throw configError("external_game_discovery_invalid");
  return Object.freeze({ serviceInstanceId: parsed.serviceInstanceId, pipeName: parsed.pipeName });
}

function abortableSleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(new Error("external_game_discovery_aborted"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("external_game_discovery_aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function waitForFreshExternalGameDiscovery({
  discoveryPath,
  previousServiceInstanceId = null,
  timeoutMs = EXTERNAL_GAME_DISCOVERY_TIMEOUT_MS,
  pollIntervalMs = EXTERNAL_GAME_DISCOVERY_POLL_INTERVAL_MS,
  readDiscovery = (path) => readExternalGameDiscoveryRecord(path),
  now = Date.now,
  sleep = abortableSleep,
  signal,
} = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw configError("external_game_discovery_timeout_invalid");
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1)
    throw configError("external_game_discovery_poll_invalid");
  const deadline = now() + timeoutMs;
  let invalidObserved = false;
  for (;;) {
    if (signal?.aborted) throw configError("external_game_discovery_aborted");
    let record = null;
    try {
      record = await readDiscovery(discoveryPath);
    } catch (error) {
      if (error instanceof Error && error.message === "external_game_discovery_invalid") invalidObserved = true;
      else throw error;
    }
    if (
      record !== null &&
      (previousServiceInstanceId === null || record.serviceInstanceId !== previousServiceInstanceId)
    )
      return record;
    if (now() >= deadline)
      throw configError(invalidObserved ? "external_game_discovery_invalid" : "external_game_discovery_timeout");
    try {
      await sleep(pollIntervalMs, signal);
    } catch (error) {
      if (signal?.aborted) throw configError("external_game_discovery_aborted");
      throw error;
    }
  }
}

export async function launchExternalOperationalGame({
  config,
  windowMode,
  spawnProcess = spawn,
  terminateProcessTree,
  baseEnvironment = process.env,
  statPath = lstat,
  readDirectory = readdir,
  makeDirectory = mkdir,
} = {}) {
  const normalized = parseExternalGameConfig(config);
  if (!validWindowMode(windowMode)) throw configError("external_game_window_mode_invalid");
  if (normalized.mode === "attach")
    return Object.freeze({
      mode: "attach",
      pid: null,
      owned: false,
      close: async () => true,
    });
  if (typeof terminateProcessTree !== "function") throw configError("external_game_terminate_unavailable");
  const smapiExecutable = join(normalized.gameRoot, "StardewModdingAPI.exe");
  let smapiState;
  try {
    smapiState = await statPath(smapiExecutable);
  } catch {
    throw configError("external_game_smapi_executable_missing");
  }
  if (!smapiState.isFile()) throw configError("external_game_smapi_executable_missing");
  let modsState;
  try {
    modsState = await statPath(normalized.modsPath);
  } catch {
    throw configError("external_game_mods_path_invalid");
  }
  if (!modsState.isDirectory()) throw configError("external_game_mods_path_invalid");
  let entries;
  try {
    entries = await readDirectory(normalized.modsPath, { withFileTypes: true });
  } catch {
    throw configError("external_game_mods_path_invalid");
  }
  const gameBuddyFolders = entries.filter((entry) => entry.isDirectory() && /^GameBuddy[.]/u.test(`${entry.name}.`));
  if (gameBuddyFolders.length !== 1) throw configError("external_game_mods_path_needs_exactly_one_gamebuddy");
  try {
    await makeDirectory(dirname(normalized.evidencePath), { recursive: true });
  } catch {
    throw configError("external_game_evidence_path_unavailable");
  }
  const environment = buildExternalGameProbeEnvironment(normalized, { windowMode, baseEnvironment });
  let child;
  try {
    child = spawnProcess(smapiExecutable, ["--mods-path", normalized.modsPath], {
      cwd: normalized.gameRoot,
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: windowMode === "background",
      detached: false,
    });
  } catch {
    throw configError("external_game_spawn_failed");
  }
  if (!child || typeof child.once !== "function") throw configError("external_game_spawn_failed");
  child.stdout?.resume?.();
  child.stderr?.resume?.();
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
      rejectSpawn(configError("external_game_spawn_failed"));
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
  const close = () => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      const alreadyExited = () => exited || child.exitCode != null || child.signalCode != null;
      if (alreadyExited()) return true;
      if (!Number.isSafeInteger(child.pid) || child.pid <= 0) return true;
      try {
        const terminated = await terminateProcessTree(child);
        return terminated === true || alreadyExited();
      } catch {
        return alreadyExited();
      }
    })();
    return closePromise;
  };
  return Object.freeze({
    mode: "launch",
    pid: child.pid ?? null,
    owned: true,
    child,
    close,
  });
}

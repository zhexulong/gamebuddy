import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import {
  buildExternalGameProbeEnvironment,
  EXTERNAL_GAME_DISCOVERY_TIMEOUT_MS,
  launchExternalOperationalGame,
  parseExternalGameConfig,
  readExternalGameDiscoveryRecord,
  waitForFreshExternalGameDiscovery,
} from "./game-operational-gate-external-game.mjs";

function validLaunchConfig(overrides = {}) {
  return {
    mode: "launch",
    discoveryPath: resolve("runtime", "player-launched-service.json"),
    gameRoot: resolve("game"),
    modsPath: resolve("mods"),
    saveSlot: "Farm_123456789",
    evidencePath: resolve("run", "probe-evidence.jsonl"),
    ...overrides,
  };
}

function fakeProbeChild(pid = 4321, { emitSpawn = true } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = {
    resumes: 0,
    resume() {
      this.resumes += 1;
    },
  };
  child.stderr = {
    resumes: 0,
    resume() {
      this.resumes += 1;
    },
  };
  if (emitSpawn) queueMicrotask(() => child.emit("spawn"));
  return child;
}

test("external game config accepts only bounded launch and attach shapes", () => {
  const launch = parseExternalGameConfig(validLaunchConfig());
  assert.equal(Object.isFrozen(launch), true);
  assert.equal(launch.mode, "launch");
  assert.equal(launch.serviceHoldMs, 300_000);
  assert.equal(launch.probeDelayMs, undefined);

  const timed = parseExternalGameConfig(
    validLaunchConfig({ probeDelayMs: 6_000, serviceHoldMs: 120_000, stopAfterMs: 8_000 }),
  );
  assert.equal(timed.probeDelayMs, 6_000);
  assert.equal(timed.serviceHoldMs, 120_000);
  assert.equal(timed.stopAfterMs, 8_000);

  const attach = parseExternalGameConfig({
    mode: "attach",
    discoveryPath: resolve("runtime", "player-launched-service.json"),
  });
  assert.equal(attach.mode, "attach");
  assert.deepEqual(Object.keys(attach).sort(), ["discoveryPath", "mode"]);

  const invalidCases = [
    [null, /external_game_config_invalid/],
    [[], /external_game_config_invalid/],
    [{ ...validLaunchConfig(), extra: true }, /external_game_config_invalid/],
    [
      (() => {
        const value = validLaunchConfig();
        delete value.discoveryPath;
        return value;
      })(),
      /external_game_config_invalid/,
    ],
    [
      { mode: "attach", discoveryPath: resolve("runtime", "player-launched-service.json"), gameRoot: resolve("game") },
      /external_game_config_invalid/,
    ],
    [
      { mode: "spawn", discoveryPath: resolve("runtime", "player-launched-service.json") },
      /external_game_mode_invalid/,
    ],
    [validLaunchConfig({ discoveryPath: "relative/service.json" }), /external_game_discovery_path_invalid/],
    [validLaunchConfig({ gameRoot: "relative/game" }), /external_game_game_root_invalid/],
    [validLaunchConfig({ modsPath: "relative/mods" }), /external_game_mods_path_invalid/],
    [validLaunchConfig({ evidencePath: "relative/evidence.jsonl" }), /external_game_evidence_path_invalid/],
    [validLaunchConfig({ saveSlot: "" }), /external_game_save_slot_invalid/],
    [validLaunchConfig({ saveSlot: "slot/child" }), /external_game_save_slot_invalid/],
    [validLaunchConfig({ saveSlot: "slot\\child" }), /external_game_save_slot_invalid/],
    [validLaunchConfig({ saveSlot: ".." }), /external_game_save_slot_invalid/],
    [validLaunchConfig({ saveSlot: "bad\u0000slot" }), /external_game_save_slot_invalid/],
    [
      validLaunchConfig({ discoveryPath: `${resolve("runtime")}\nservice.json` }),
      /external_game_discovery_path_invalid/,
    ],
    [validLaunchConfig({ probeDelayMs: 0 }), /external_game_timing_invalid/],
    [validLaunchConfig({ probeDelayMs: 1.5 }), /external_game_timing_invalid/],
    [validLaunchConfig({ serviceHoldMs: -1 }), /external_game_timing_invalid/],
    [validLaunchConfig({ serviceHoldMs: 3_600_001 }), /external_game_timing_invalid/],
    [validLaunchConfig({ stopAfterMs: 0 }), /external_game_timing_invalid/],
  ];
  for (const [value, pattern] of invalidCases) {
    assert.throws(() => parseExternalGameConfig(value), pattern);
  }
});

test("probe environment uses the Mod service-mode contract and strips inherited probe and control state", () => {
  const config = parseExternalGameConfig(
    validLaunchConfig({ probeDelayMs: 6_000, serviceHoldMs: 240_000, stopAfterMs: 8_000 }),
  );
  const environment = buildExternalGameProbeEnvironment(config, {
    windowMode: "background",
    baseEnvironment: {
      SystemRoot: "C:\\Windows",
      GAMEBUDDY_WINDOW_MODE: "visible",
      GAMEBUDDY_CONTROL_PIPE: "control_pipe",
      GAMEBUDDY_CONTROL_TOKEN: "control_token",
      GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE: "arm",
      GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SAVE: "stale_save",
      GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SESSION_DIR: "stale_dir",
      GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_TOKEN: "stale_token",
    },
  });
  assert.equal(Object.isFrozen(environment), true);
  assert.equal(environment.SystemRoot, "C:\\Windows");
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE, "service");
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SAVE, config.saveSlot);
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_EVIDENCE, config.evidencePath);
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_DISCOVERY, config.discoveryPath);
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SERVICE_HOLD_MS, "240000");
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_STOP_AFTER_MS, "8000");
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_DELAY_MS, "6000");
  assert.equal(environment.GAMEBUDDY_WINDOW_MODE, "background");
  assert.equal(environment.GAMEBUDDY_CONTROL_PIPE, undefined);
  assert.equal(environment.GAMEBUDDY_CONTROL_TOKEN, undefined);
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SESSION_DIR, undefined);
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_TOKEN, undefined);
  for (const value of Object.values(environment)) assert.equal(typeof value, "string");

  assert.throws(
    () =>
      buildExternalGameProbeEnvironment(
        parseExternalGameConfig({ mode: "attach", discoveryPath: resolve("runtime", "service.json") }),
        { windowMode: "background" },
      ),
    /external_game_mode_launch_required/,
  );
  assert.throws(
    () => buildExternalGameProbeEnvironment(config, { windowMode: "foregrounded" }),
    /external_game_window_mode_invalid/,
  );
});

test("discovery record reading and freshness wait fail closed on missing, stale, invalid, and aborted reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "game-operational-external-game-"));
  try {
    const discoveryPath = join(root, "player-launched-service.json");
    assert.equal(await readExternalGameDiscoveryRecord(discoveryPath), null);
    await writeFile(
      discoveryPath,
      JSON.stringify({ schemaVersion: 1, protocolVersion: 1, pipeName: "pipe_01", serviceInstanceId: "svc_new" }),
      "utf8",
    );
    assert.deepEqual(await readExternalGameDiscoveryRecord(discoveryPath), {
      serviceInstanceId: "svc_new",
      pipeName: "pipe_01",
    });
    await writeFile(discoveryPath, "{not-json", "utf8");
    await assert.rejects(() => readExternalGameDiscoveryRecord(discoveryPath), /external_game_discovery_invalid/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  const sequence = [
    { serviceInstanceId: "svc_old", pipeName: "pipe_old" },
    null,
    { serviceInstanceId: "svc_new", pipeName: "pipe_new" },
  ];
  let reads = 0;
  const sleeps = [];
  let clock = 0;
  const record = await waitForFreshExternalGameDiscovery({
    discoveryPath: resolve("runtime", "player-launched-service.json"),
    previousServiceInstanceId: "svc_old",
    timeoutMs: 1_000,
    pollIntervalMs: 25,
    readDiscovery: async () => sequence[Math.min(reads++, sequence.length - 1)],
    now: () => {
      const value = clock;
      clock += 100;
      return value;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.equal(record.serviceInstanceId, "svc_new");
  assert.equal(reads, 3);
  assert.deepEqual(sleeps, [25, 25]);

  const timedOut = waitForFreshExternalGameDiscovery({
    discoveryPath: resolve("runtime", "player-launched-service.json"),
    timeoutMs: EXTERNAL_GAME_DISCOVERY_TIMEOUT_MS,
    pollIntervalMs: 1_000,
    readDiscovery: async () => null,
    now: () => {
      const value = clock;
      clock += 60_000;
      return value;
    },
    sleep: async () => undefined,
  });
  await assert.rejects(() => timedOut, /external_game_discovery_timeout/);

  const invalid = waitForFreshExternalGameDiscovery({
    discoveryPath: resolve("runtime", "player-launched-service.json"),
    timeoutMs: 100,
    pollIntervalMs: 10,
    readDiscovery: async () => {
      throw new Error("external_game_discovery_invalid");
    },
    now: () => {
      const value = clock;
      clock += 200;
      return value;
    },
    sleep: async () => undefined,
  });
  await assert.rejects(() => invalid, /external_game_discovery_invalid/);

  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    () =>
      waitForFreshExternalGameDiscovery({
        discoveryPath: resolve("runtime", "player-launched-service.json"),
        signal: abort.signal,
        readDiscovery: async () => ({ serviceInstanceId: "svc_new", pipeName: "pipe_new" }),
      }),
    /external_game_discovery_aborted/,
  );
});

test("external game launch validates the Mod package before spawning and cleans up only its exact child", async () => {
  const attachHandle = await launchExternalOperationalGame({
    config: { mode: "attach", discoveryPath: resolve("runtime", "player-launched-service.json") },
    windowMode: "background",
  });
  assert.equal(attachHandle.mode, "attach");
  assert.equal(attachHandle.pid, null);
  assert.equal(attachHandle.owned, false);
  assert.equal(await attachHandle.close(), true);

  const config = parseExternalGameConfig(validLaunchConfig());
  const calls = [];
  let child;
  const spawnProcess = (command, args, options) => {
    calls.push({ command, args, options });
    child = fakeProbeChild(9876);
    return child;
  };
  const terminated = [];
  const createdDirs = [];
  const handle = await launchExternalOperationalGame({
    config,
    windowMode: "background",
    spawnProcess,
    terminateProcessTree: async (ownedChild) => {
      terminated.push(ownedChild);
      return true;
    },
    statPath: async (path) => {
      if (path === join(config.gameRoot, "StardewModdingAPI.exe"))
        return { isFile: () => true, isDirectory: () => false };
      if (path === config.modsPath) return { isFile: () => false, isDirectory: () => true };
      throw new Error(`unexpected stat ${path}`);
    },
    readDirectory: async () => [
      { name: "GameBuddy", isDirectory: () => true },
      { name: "UnrelatedMod", isDirectory: () => true },
    ],
    makeDirectory: async (path, options) => {
      createdDirs.push({ path, options });
    },
  });
  assert.equal(handle.mode, "launch");
  assert.equal(handle.pid, 9876);
  assert.equal(handle.owned, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, join(config.gameRoot, "StardewModdingAPI.exe"));
  assert.deepEqual(calls[0].args, ["--mods-path", config.modsPath]);
  assert.equal(calls[0].options.cwd, config.gameRoot);
  assert.equal(calls[0].options.windowsHide, true);
  assert.deepEqual(calls[0].options.stdio, ["ignore", "pipe", "pipe"]);
  assert.equal(calls[0].options.env.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE, "service");
  assert.equal(calls[0].options.env.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_SAVE, config.saveSlot);
  assert.equal(calls[0].options.env.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_EVIDENCE, config.evidencePath);
  assert.equal(calls[0].options.env.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE_DISCOVERY, config.discoveryPath);
  assert.equal(child.stdout.resumes, 1);
  assert.equal(child.stderr.resumes, 1);
  assert.deepEqual(createdDirs, [{ path: dirname(config.evidencePath), options: { recursive: true } }]);
  assert.equal(await handle.close(), true);
  assert.equal(await handle.close(), true);
  assert.deepEqual(terminated, [child]);

  const attachSpawn = () => {
    throw new Error("attach mode must not spawn");
  };
  await launchExternalOperationalGame({
    config: { mode: "attach", discoveryPath: resolve("runtime", "player-launched-service.json") },
    windowMode: "visible",
    spawnProcess: attachSpawn,
  });

  const missingSmapiSpawns = [];
  await assert.rejects(
    () =>
      launchExternalOperationalGame({
        config,
        windowMode: "background",
        spawnProcess: (...args) => {
          missingSmapiSpawns.push(args);
          return fakeProbeChild();
        },
        terminateProcessTree: async () => true,
        statPath: async () => {
          throw Object.assign(new Error("missing"), { code: "ENOENT" });
        },
        readDirectory: async () => [],
        makeDirectory: async () => undefined,
      }),
    /external_game_smapi_executable_missing/,
  );
  assert.equal(missingSmapiSpawns.length, 0);

  const duplicateModSpawns = [];
  await assert.rejects(
    () =>
      launchExternalOperationalGame({
        config,
        windowMode: "background",
        spawnProcess: (...args) => {
          duplicateModSpawns.push(args);
          return fakeProbeChild();
        },
        terminateProcessTree: async () => true,
        statPath: async (path) =>
          path === config.modsPath
            ? { isFile: () => false, isDirectory: () => true }
            : { isFile: () => true, isDirectory: () => false },
        readDirectory: async () => [
          { name: "GameBuddy", isDirectory: () => true },
          { name: "GameBuddy.old", isDirectory: () => true },
        ],
        makeDirectory: async () => undefined,
      }),
    /external_game_mods_path_needs_exactly_one_gamebuddy/,
  );
  assert.equal(duplicateModSpawns.length, 0);

  await assert.rejects(
    () =>
      launchExternalOperationalGame({
        config,
        windowMode: "background",
        spawnProcess,
      }),
    /external_game_terminate_unavailable/,
  );

  const exitedChild = fakeProbeChild(3210, { emitSpawn: false });
  let exitedTerminations = 0;
  const exitedHandle = await launchExternalOperationalGame({
    config,
    windowMode: "visible",
    spawnProcess: () => {
      queueMicrotask(() => exitedChild.emit("spawn"));
      return exitedChild;
    },
    terminateProcessTree: async () => {
      exitedTerminations += 1;
      return true;
    },
    statPath: async (path) =>
      path === config.modsPath
        ? { isFile: () => false, isDirectory: () => true }
        : { isFile: () => true, isDirectory: () => false },
    readDirectory: async () => [{ name: "GameBuddy", isDirectory: () => true }],
    makeDirectory: async () => undefined,
  });
  exitedChild.emit("exit", 0, null);
  assert.equal(await exitedHandle.close(), true);
  assert.equal(exitedTerminations, 0);

  const failingChildSpawns = [];
  await assert.rejects(
    () =>
      launchExternalOperationalGame({
        config,
        windowMode: "background",
        spawnProcess: () => {
          const failingChild = new EventEmitter();
          failingChild.pid = undefined;
          failingChild.stdout = { resume() {} };
          failingChild.stderr = { resume() {} };
          queueMicrotask(() => failingChild.emit("error", new Error("spawn failed")));
          failingChildSpawns.push(failingChild);
          return failingChild;
        },
        terminateProcessTree: async () => true,
        statPath: async (path) =>
          path === config.modsPath
            ? { isFile: () => false, isDirectory: () => true }
            : { isFile: () => true, isDirectory: () => false },
        readDirectory: async () => [{ name: "GameBuddy", isDirectory: () => true }],
        makeDirectory: async () => undefined,
      }),
    /external_game_spawn_failed/,
  );
  assert.equal(failingChildSpawns.length, 1);
});

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MOD_BUNDLE_FILE_NAMES } from "../../packages/stardew-tooling/src/stardew-mod-bundle.mjs";
import {
  buildPairedLiveAiClientConfig,
  buildPairedLiveAiClientEnvironment,
  buildPairedLiveExternalGameConfig,
  buildPairedLivePlayerConfig,
  deployPairedLiveMods,
  parsePairedLiveProbeFailure,
  readPairedLiveFarmhandManifest,
  spawnPairedLiveAiClient,
  waitForPairedLiveAiClient,
} from "./stardew-paired-live-player-launch.mjs";

function fakeChild(pid = 4321) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => true;
  const once = child.once.bind(child);
  child.once = (event, listener) => {
    const result = once(event, listener);
    if (event === "spawn") queueMicrotask(() => child.emit("spawn"));
    return result;
  };
  return child;
}

test("paired-live external config reuses the bounded external-game contract", () => {
  const launch = buildPairedLiveExternalGameConfig({
    mode: "launch",
    discoveryPath: join(tmpdir(), "service.json"),
    gameRoot: join(tmpdir(), "game"),
    modsPath: join(tmpdir(), "mods"),
    saveSlot: "GameBuddyFixtureNavigation",
    evidencePath: join(tmpdir(), "evidence.jsonl"),
  });
  assert.equal(launch.mode, "launch");
  assert.equal(launch.serviceHoldMs, 300_000);
  const attach = buildPairedLiveExternalGameConfig({
    mode: "attach",
    discoveryPath: join(tmpdir(), "service.json"),
  });
  assert.deepEqual(Object.keys(attach).sort(), ["discoveryPath", "mode"]);
  assert.throws(
    () =>
      buildPairedLiveExternalGameConfig({
        mode: "launch",
        discoveryPath: "relative/service.json",
        gameRoot: join(tmpdir(), "game"),
        modsPath: join(tmpdir(), "mods"),
        saveSlot: "GameBuddyFixtureNavigation",
        evidencePath: join(tmpdir(), "evidence.jsonl"),
      }),
    /external_game_discovery_path_invalid/,
  );
});

test("the player profile uses the player-launched seam and never the legacy Host role", () => {
  const config = buildPairedLivePlayerConfig({
    action: "accompany_player",
    scenario: "native_paired_companion_v1",
    saveName: "GameBuddyFixtureNavigation",
    windowMode: "minimized",
    timeoutSeconds: 180,
    hostPlayerScript: join(tmpdir(), "host-player-script.json"),
    hostPlayerScriptRecords: join(tmpdir(), "host-player-script-records.jsonl"),
  });
  assert.equal(config.HostAutomation.Enable, true);
  assert.equal(config.HostAutomation.FixtureScenario, "native_paired_companion_v1");
  assert.equal(config.HostAutomation.SaveName, "GameBuddyFixtureNavigation");
  assert.equal(config.HostAutomation.RequireFixtureLiveLocale, "zh-CN");
  assert.equal(config.HostAutomation.HostPlayerScript.Enable, true);
  assert.equal(config.EnableLocalBridge, false);
  assert.equal(Object.hasOwn(config, "HostFarmhandProvisioning"), false);
  assert.equal(Object.hasOwn(config, "FarmhandProvisioner"), false);
  assert.throws(
    () =>
      buildPairedLivePlayerConfig({
        action: "accompany_player",
        scenario: "native_paired_companion_v1",
        saveName: "GameBuddyFixtureNavigation",
        windowMode: "background",
        timeoutSeconds: 180,
        hostPlayerScript: join(tmpdir(), "host-player-script.json"),
      }),
    /paired_live_host_player_script_paths_invalid/,
  );
});

test("the AI client profile joins by signed manifest and carries the action's experimental opt-in", () => {
  const material = {
    sessionDirectory: join(tmpdir(), "session-1"),
    sessionToken: "a".repeat(32),
    companionId: "gamebuddy-paired-companion",
    saveId: "445094166",
    worldId: "11",
    integrationVersion: "0.1.0",
  };
  const config = buildPairedLiveAiClientConfig({
    material,
    action: "accompany_player",
    scenario: "native_paired_companion_v1",
    saveName: "GameBuddyFixtureNavigation",
    windowMode: "minimized",
    experimental: true,
    expectedFarmhandId: undefined,
    pipeName: "gamebuddy-paired-pipe",
    bridgeToken: "b".repeat(32),
    timeoutSeconds: 180,
    hostPlayerScript: join(tmpdir(), "host-player-script.json"),
    hostPlayerScriptRecords: join(tmpdir(), "host-player-script-records.jsonl"),
  });
  assert.equal(config.EnableLocalBridge, true);
  assert.equal(config.PipeName, "gamebuddy-paired-pipe");
  assert.equal(config.SaveId, material.saveId);
  assert.equal(config.WorldId, material.worldId);
  assert.equal(config.PlayerId, "pending");
  assert.equal(config.CompanionId, material.companionId);
  assert.equal(config.FarmhandProvisioner.Enable, true);
  assert.equal(
    config.FarmhandProvisioner.ManifestPath,
    join(material.sessionDirectory, "stardew-farmhand-manifest.json"),
  );
  assert.equal(config.FarmhandProvisioner.SessionToken, material.sessionToken);
  assert.equal(config.FarmhandProvisioner.TimeoutSeconds, 180);
  assert.deepEqual(config.ExperimentalActions, ["accompany_player"]);
  assert.equal(config.HostAutomation.Enable, true);
  assert.equal(config.HostAutomation.HostPlayerScript.Enable, true);
  assert.equal(Object.hasOwn(config, "HostFarmhandProvisioning"), false);
});

test("private profile copies deploy the release bundle to both Mod paths and write one config", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-deploy-"));
  try {
    const releaseDir = join(root, "release");
    const sourceModsRoot = join(root, "source-mods");
    const profileRoot = join(root, "run", "input", "player");
    await mkdir(releaseDir, { recursive: true });
    await mkdir(join(sourceModsRoot, "GameBuddy"), { recursive: true });
    await writeFile(join(sourceModsRoot, "GameBuddy", "old-config.json"), "{}\n");
    for (const fileName of MOD_BUNDLE_FILE_NAMES) await writeFile(join(releaseDir, fileName), `bundle:${fileName}\n`);
    const deployed = await deployPairedLiveMods({
      sourceModsRoot,
      releaseDir,
      profileRoot,
      config: { EnableLocalBridge: false, HostAutomation: { Enable: true } },
    });
    for (const fileName of MOD_BUNDLE_FILE_NAMES) {
      assert.equal(await readFile(join(deployed.modDirectory, fileName), "utf8"), `bundle:${fileName}\n`);
      assert.equal(await readFile(join(deployed.sidecarDirectory, fileName), "utf8"), `bundle:${fileName}\n`);
    }
    assert.equal(
      await readFile(join(deployed.modDirectory, "config.json"), "utf8"),
      await readFile(join(deployed.sidecarDirectory, "config.json"), "utf8"),
    );
    assert.deepEqual(JSON.parse(await readFile(deployed.configPath, "utf8")), {
      EnableLocalBridge: false,
      HostAutomation: { Enable: true },
    });
    assert.equal(await readFile(join(sourceModsRoot, "GameBuddy", "old-config.json"), "utf8"), "{}\n");

    await rm(join(releaseDir, "manifest.json"), { force: true });
    await assert.rejects(
      () => deployPairedLiveMods({ sourceModsRoot, releaseDir, profileRoot, config: {} }),
      /release_bundle_missing:.*manifest\.json/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the paired AI client environment preserves Windows-uppercase SystemRoot and WINDIR spellings", () => {
  const environment = buildPairedLiveAiClientEnvironment({
    launchGeneration: "pl_0123456789abcdef",
    windowMode: "minimized",
    baseEnvironment: {
      SYSTEMROOT: "C:\\Windows",
      WINDIR: "C:\\Windows",
      USERPROFILE: "C:\\Users\\fixture",
      GAMEBUDDY_STARDEW_LAUNCH_GENERATION: "stale",
    },
  });
  assert.equal(environment.SystemRoot, "C:\\Windows");
  assert.equal(environment.WINDIR, "C:\\Windows");
  assert.equal(environment.GAMEBUDDY_STARDEW_LAUNCH_GENERATION, "pl_0123456789abcdef");
});

test("the AI client environment carries launch generation and window mode but no inherited probe state", () => {
  const environment = buildPairedLiveAiClientEnvironment({
    launchGeneration: "pl_0123456789abcdef",
    windowMode: "minimized",
    baseEnvironment: {
      SystemRoot: "C:\\Windows",
      WINDIR: "C:\\Windows",
      USERPROFILE: "C:\\Users\\fixture",
      GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE: "service",
      GAMEBUDDY_CONTROL_PIPE: "control",
      GAMEBUDDY_CONTROL_TOKEN: "token",
    },
  });
  assert.equal(environment.GAMEBUDDY_STARDEW_LAUNCH_GENERATION, "pl_0123456789abcdef");
  assert.equal(environment.GAMEBUDDY_WINDOW_MODE, "minimized");
  assert.equal(environment.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE, undefined);
  assert.equal(environment.GAMEBUDDY_CONTROL_PIPE, undefined);
  assert.equal(environment.GAMEBUDDY_CONTROL_TOKEN, undefined);
  assert.throws(
    () =>
      buildPairedLiveAiClientEnvironment({
        launchGeneration: "pl_0123456789abcdef",
        windowMode: "minimized",
        baseEnvironment: {},
      }),
    /paired_live_ai_client_environment_unavailable/,
  );
});

test("the paired AI client spawns SMAPI with the probe-free environment and owns only its exact PID tree", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-ai-spawn-"));
  try {
    const gamePath = join(root, "game");
    const modsRoot = join(root, "mods");
    await mkdir(gamePath, { recursive: true });
    const calls = [];
    let closed = null;
    const child = fakeChild(7777);
    const handle = await spawnPairedLiveAiClient({
      gamePath,
      modsRoot,
      launchGeneration: "pl_0123456789abcdef",
      windowMode: "minimized",
      stdoutPath: join(root, "logs", "ai.stdout.log"),
      stderrPath: join(root, "logs", "ai.stderr.log"),
      baseEnvironment: { SystemRoot: "C:\\Windows", WINDIR: "C:\\Windows" },
      statPath: async () => ({ isFile: () => true }),
      spawnProcess: (executable, args, options) => {
        calls.push({ executable, args, options });
        return child;
      },
      terminateProcessTree: async (target) => {
        closed = target;
        return true;
      },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].executable, join(gamePath, "StardewModdingAPI.exe"));
    assert.deepEqual(calls[0].args, ["--mods-path", modsRoot]);
    assert.equal(calls[0].options.env.GAMEBUDDY_STARDEW_LAUNCH_GENERATION, "pl_0123456789abcdef");
    assert.equal(calls[0].options.env.GAMEBUDDY_WINDOW_MODE, "minimized");
    assert.equal(calls[0].options.env.GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE, undefined);
    assert.equal(handle.pid, 7777);
    assert.equal(await handle.close(), true);
    assert.equal(closed, child);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the smoke client scope comes from the signed Farmhand manifest, never from a guessed config scope", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-manifest-"));
  try {
    const manifestPath = join(root, "stardew-farmhand-manifest.json");
    await writeFile(
      manifestPath,
      `${JSON.stringify({ saveId: "445094166", worldId: "11", farmhandId: 453048112, companionId: "companion-1" })}\n`,
    );
    assert.deepEqual(await readPairedLiveFarmhandManifest({ manifestPath, timeoutMs: 100 }), {
      saveId: "445094166",
      worldId: "11",
      farmhandId: "453048112",
      companionId: "companion-1",
    });
    let clock = 0;
    await assert.rejects(
      () =>
        readPairedLiveFarmhandManifest({
          manifestPath: join(root, "missing.json"),
          timeoutMs: 50,
          pollIntervalMs: 10,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
        }),
      /paired_live_farmhand_manifest_timeout/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("waiting for the AI client fails fast on a named probe refusal and never passes on silence", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-ai-wait-"));
  try {
    const logPath = join(root, "ai.log");
    const evidencePath = join(root, "evidence.jsonl");
    await writeFile(
      logPath,
      "GameBuddy FarmhandProvisioner reached readyToPlay with the expected native Farmhand identity and save/world scope.\n",
    );
    assert.equal(await waitForPairedLiveAiClient({ aiLogPath: logPath, evidencePath, timeoutMs: 1_000 }), true);
    await writeFile(evidencePath, `${JSON.stringify({ stage: "service_failed", reasonCode: "setup_required" })}\n`);
    await assert.rejects(
      () => waitForPairedLiveAiClient({ aiLogPath: join(root, "missing.log"), evidencePath, timeoutMs: 1_000 }),
      /paired_live_player_probe_service_failed:setup_required/,
    );
    await writeFile(evidencePath, "");
    let clock = 0;
    await assert.rejects(
      () =>
        waitForPairedLiveAiClient({
          aiLogPath: join(root, "missing.log"),
          evidencePath,
          timeoutMs: 100,
          pollIntervalMs: 10,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
        }),
      /paired_live_ai_client_ready_timeout/,
    );
    await writeFile(
      logPath,
      Buffer.from(
        "GameBuddy FarmhandProvisioner reached readyToPlay with the expected native Farmhand identity and save/world scope.\n",
        "utf16le",
      ).toString("utf8"),
    );
    assert.equal(
      await waitForPairedLiveAiClient({ aiLogPath: logPath, evidencePath, timeoutMs: 1_000 }),
      true,
      "the AI client's UTF-16LE-derived log must still match the readiness marker",
    );
    assert.deepEqual(parsePairedLiveProbeFailure('{"stage":"load_failed"}\nnot-json\n'), {
      stage: "load_failed",
      reasonCode: "",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

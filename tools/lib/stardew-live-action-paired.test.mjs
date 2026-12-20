import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { runPairedLiveAction } from "./stardew-live-action-paired.mjs";
import { runPairedLivePlayerGate } from "./stardew-paired-live-player-launch.mjs";

const MATERIAL = Object.freeze({
  sessionId: "session-1",
  sessionDirectory: join(tmpdir(), "session-1"),
  sessionToken: "t".repeat(32),
  companionId: "gamebuddy-paired-companion",
  saveId: "445094166",
  worldId: "11",
  integrationVersion: "0.1.0",
  launchGeneration: "pl_0123456789abcdef",
});

function harnessDeps({
  root,
  smoke = { exitCode: 0, timedOut: false, stdout: '{"state":"passed","reasonCode":"beside_player"}\n', stderr: "" },
  externalClose = true,
  hostCloseThrows = false,
  aiWaitFailure = null,
  expectedFarmhandId = undefined,
} = {}) {
  const calls = {
    restoreSave: [],
    prepareChannel: [],
    deployMods: [],
    startHostService: [],
    waitForDiscovery: [],
    launchExternalGame: [],
    spawnAiClient: [],
    spawnSmoke: [],
    externalClose: 0,
    hostClose: 0,
    aiClose: 0,
  };
  let capturedHost;
  const deps = {
    restoreSave: (options) => {
      calls.restoreSave.push(options);
      return join(root, "saves", options.saveName);
    },
    prepareChannel: (options) => {
      calls.prepareChannel.push(options);
    },
    deployMods: async (options) => {
      calls.deployMods.push(options);
      return {
        profileRoot: options.profileRoot,
        modsRoot: join(options.profileRoot, "Mods"),
        modDirectory: join(options.profileRoot, "Mods", "GameBuddy"),
        sidecarDirectory: join(options.profileRoot, "GameBuddy"),
        configPath: join(options.profileRoot, "Mods", "GameBuddy", "config.json"),
      };
    },
    startHostService: async (options) => {
      calls.startHostService.push(options);
      capturedHost = options;
      return {
        serviceInstanceId: "service-instance-1",
        discoveryPath: options.discoveryPath,
        close: async () => {
          calls.hostClose += 1;
          if (hostCloseThrows) throw new Error("host_close_failed");
        },
      };
    },
    waitForDiscovery: async (options) => {
      calls.waitForDiscovery.push(options);
      return { serviceInstanceId: "service-instance-1", pipeName: "gamebuddy-player-launch-test" };
    },
    launchExternalGame: async (options) => {
      calls.launchExternalGame.push(options);
      return {
        mode: "launch",
        pid: 9001,
        owned: true,
        close: async () => {
          calls.externalClose += 1;
          return externalClose;
        },
      };
    },
    spawnAiClient: async (options) => {
      calls.spawnAiClient.push(options);
      return {
        pid: 9002,
        close: async () => {
          calls.aiClose += 1;
          return true;
        },
      };
    },
    waitForAiClient: async () => {
      if (aiWaitFailure !== null) throw new Error(aiWaitFailure);
      const result = await capturedHost.launchAiClient({
        ...MATERIAL,
        sessionDirectory: join(root, "session", "sessions", "session-1"),
      });
      assert.deepEqual(result, { ok: true });
      return true;
    },
    readFarmhandManifest: async () => ({
      saveId: "445094166",
      worldId: "11",
      farmhandId: expectedFarmhandId === undefined ? "453048112" : String(expectedFarmhandId),
      companionId: "gamebuddy-paired-companion",
    }),
    spawnSmoke: async (options) => {
      calls.spawnSmoke.push(options);
      return smoke;
    },
    now: () => 1_000,
  };
  return { deps, calls };
}

function basePlan(root, overrides = {}) {
  return {
    action: "accompany_player",
    scenario: "native_paired_companion_v1",
    experimental: true,
    runnerFile: "run-stardew-native-local-player-accompany-player-smoke.mjs",
    gamePath: resolve(root, "game"),
    releaseDir: resolve(root, "release"),
    fixtureRoot: resolve(root, "fixtures"),
    sourceModsRoot: resolve(root, "mods"),
    saveName: "GameBuddyFixtureNavigation",
    runRoot: resolve(root, "run"),
    windowMode: "minimized",
    timeoutSeconds: 180,
    requiresHostPlayerChannel: true,
    ...overrides,
  };
}

test("a paired-live action runs the external player through discovery and the Host service, then the smoke runner", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-gate-"));
  try {
    const { deps, calls } = harnessDeps({ root });
    const result = await runPairedLivePlayerGate(basePlan(root), deps);
    assert.equal(result.state, "passed");
    assert.equal(result.reasonCode, "beside_player");
    assert.equal(result.topology, "player_launched_external_game");
    assert.equal(result.discoveryServiceInstanceId, "service-instance-1");
    assert.deepEqual(result.cleanup, {
      externalClosed: true,
      hostServiceClosed: true,
      aiClientStopped: true,
    });
    assert.deepEqual(result.restore.fixtureRestored, true);
    assert.equal(result.restore.saveRestored, false);
    assert.equal(calls.restoreSave.length, 1);
    assert.equal(calls.restoreSave[0].saveName, "GameBuddyFixtureNavigation");
    assert.equal(calls.prepareChannel.length, 1);
    assert.equal(calls.startHostService.length, 1);
    assert.equal(calls.startHostService[0].discoveryPath, resolve(root, "run", "player-launched-service.json"));
    assert.equal(calls.waitForDiscovery.length, 1);
    assert.equal(calls.waitForDiscovery[0].discoveryPath, resolve(root, "run", "player-launched-service.json"));
    assert.equal(calls.deployMods.length, 2);
    const playerConfig = calls.deployMods[0].config;
    assert.equal(playerConfig.HostAutomation.Enable, true);
    assert.equal(playerConfig.HostAutomation.FixtureScenario, "native_paired_companion_v1");
    assert.equal(playerConfig.HostAutomation.SaveName, "GameBuddyFixtureNavigation");
    assert.equal(playerConfig.HostAutomation.HostPlayerScript.Enable, true);
    assert.equal(playerConfig.EnableLocalBridge, false);
    assert.equal(Object.hasOwn(playerConfig, "HostFarmhandProvisioning"), false);
    assert.equal(Object.hasOwn(playerConfig, "FarmhandProvisioner"), false);
    const aiConfig = calls.deployMods[1].config;
    assert.equal(aiConfig.FarmhandProvisioner.Enable, true);
    assert.equal(aiConfig.EnableLocalBridge, true);
    assert.deepEqual(aiConfig.ExperimentalActions, ["accompany_player"]);
    assert.equal(aiConfig.HostAutomation.HostPlayerScript.Enable, true);
    assert.equal(calls.launchExternalGame.length, 1);
    const externalConfig = calls.launchExternalGame[0].config;
    assert.equal(externalConfig.mode, "launch");
    assert.equal(externalConfig.modsPath, resolve(root, "run", "input", "player", "Mods"));
    assert.equal(externalConfig.saveSlot, "GameBuddyFixtureNavigation");
    assert.equal(externalConfig.discoveryPath, resolve(root, "run", "player-launched-service.json"));
    assert.equal(externalConfig.serviceHoldMs, 180_000);
    assert.equal(calls.spawnAiClient.length, 1);
    assert.equal(calls.spawnAiClient[0].launchGeneration, "pl_0123456789abcdef");
    assert.equal(calls.spawnSmoke.length, 1);
    assert.equal(calls.spawnSmoke[0].runnerFile, "run-stardew-native-local-player-accompany-player-smoke.mjs");
    assert.equal(calls.spawnSmoke[0].args[0], "--client-config");
    assert.equal(calls.spawnSmoke[0].args[1], resolve(root, "run", "smoke-client-config.json"));
    const smokeConfig = JSON.parse(await readFile(calls.spawnSmoke[0].args[1], "utf8"));
    assert.equal(smokeConfig.SaveId, "445094166");
    assert.equal(smokeConfig.WorldId, "11");
    assert.equal(smokeConfig.PlayerId, "453048112");
    assert.equal(smokeConfig.CompanionId, "gamebuddy-paired-companion");
    assert.equal(smokeConfig.PipeName.startsWith("gamebuddy-paired-"), true);
    assert.deepEqual(calls.spawnSmoke[0].args.slice(2), [
      "--host-player-script",
      resolve(root, "run", "host-player-script.json"),
      "--host-player-script-records",
      resolve(root, "run", "host-player-script-records.jsonl"),
    ]);
    assert.equal(calls.externalClose, 1);
    assert.equal(calls.hostClose, 1);
    assert.equal(calls.aiClose >= 1, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing binding does not restore the paired template", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-gate-existing-"));
  try {
    const { deps, calls } = harnessDeps({ root });
    const result = await runPairedLivePlayerGate(basePlan(root, { expectedFarmhandId: "453048112" }), deps);
    assert.equal(result.state, "passed");
    assert.equal(calls.restoreSave.length, 0);
    assert.equal(result.restore.saveRestored, true);
    assert.equal(calls.deployMods[1].config.PlayerId, "453048112");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed or missing smoke verdict is never a pass, and cleanup still closes what the run started", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-gate-fail-"));
  try {
    const failed = harnessDeps({
      root,
      smoke: {
        exitCode: 0,
        timedOut: false,
        stdout: '{"state":"failed","reasonCode":"snapshot_adjacency"}\n',
        stderr: "",
      },
    });
    const failedResult = await runPairedLivePlayerGate(basePlan(root), failed.deps);
    assert.equal(failedResult.state, "failed");
    assert.equal(failedResult.reasonCode, "snapshot_adjacency");
    assert.equal(failedResult.cleanup.externalClosed, true);

    const missing = harnessDeps({ root, smoke: { exitCode: 0, timedOut: false, stdout: "", stderr: "" } });
    const missingResult = await runPairedLivePlayerGate(basePlan(root), missing.deps);
    assert.equal(missingResult.state, "blocked");
    assert.equal(missingResult.reasonCode, "paired_live_smoke_result_missing");

    const timedOut = harnessDeps({ root, smoke: { exitCode: null, timedOut: true, stdout: "", stderr: "" } });
    const timedOutResult = await runPairedLivePlayerGate(basePlan(root), timedOut.deps);
    assert.equal(timedOutResult.state, "blocked");
    assert.equal(timedOutResult.reasonCode, "paired_live_smoke_timeout");

    const aiFailed = harnessDeps({ root, aiWaitFailure: "paired_live_player_probe_service_failed:setup_required" });
    const aiFailedResult = await runPairedLivePlayerGate(basePlan(root), aiFailed.deps);
    assert.equal(aiFailedResult.state, "blocked");
    assert.equal(aiFailedResult.reasonCode, "paired_live_player_probe_service_failed:setup_required");
    assert.equal(aiFailed.calls.externalClose, 1);
    assert.equal(aiFailed.calls.hostClose, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a cleanup failure downgrades an otherwise passed gate to teardown failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-gate-cleanup-"));
  try {
    const external = harnessDeps({ root, externalClose: false });
    const externalResult = await runPairedLivePlayerGate(basePlan(root), external.deps);
    assert.equal(externalResult.state, "blocked");
    assert.equal(externalResult.reasonCode, "paired_live_teardown_failure");
    assert.equal(externalResult.cleanup.externalClosed, false);

    const host = harnessDeps({ root, hostCloseThrows: true });
    const hostResult = await runPairedLivePlayerGate(basePlan(root), host.deps);
    assert.equal(hostResult.state, "blocked");
    assert.equal(hostResult.reasonCode, "paired_live_teardown_failure");
    assert.equal(hostResult.cleanup.hostServiceClosed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runPairedLiveAction keeps its named refusals and maps the new topology into the paired block", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-paired-action-"));
  try {
    const notPaired = await runPairedLiveAction(
      { action: "pet_animal", fixtureRoot: resolve(root, "fixtures") },
      { now: () => 10 },
    );
    assert.equal(notPaired.state, "blocked");
    assert.equal(notPaired.reasonCode, "live_action_action_not_paired:pet_animal");

    const background = await runPairedLiveAction(
      {
        action: "accompany_player",
        fixtureRoot: resolve(root, "fixtures"),
        windowModeExplicit: true,
        windowMode: "background",
      },
      { now: () => 10 },
    );
    assert.equal(background.state, "blocked");
    assert.equal(background.reasonCode, "paired_topology_needs_a_drawable_window:background");

    const { deps } = harnessDeps({ root });
    const plan = {
      action: "accompany_player",
      fixtureRoot: resolve(root, "fixtures"),
      modsPath: resolve(root, "mods"),
      releaseDir: resolve(root, "release"),
      gamePath: resolve(root, "game"),
      saveName: "GameBuddyFixtureNavigation",
      windowMode: "minimized",
      windowModeExplicit: false,
      timeoutSeconds: 180,
      runnerFile: "run-stardew-native-local-player-accompany-player-smoke.mjs",
    };
    const passed = await runPairedLiveAction(plan, { ...deps, now: () => 10 });
    assert.equal(passed.state, "passed");
    assert.equal(passed.reasonCode, "beside_player");
    assert.equal(passed.paired.topology, "player_launched_external_game");
    assert.equal(passed.paired.scenario, "native_paired_companion_v1");
    assert.equal(passed.paired.smoke.state, "passed");
    assert.equal(passed.paired.env.GAMEBUDDY_WINDOW_MODE, "minimized");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("paired live-action source has no legacy Player Host driver fallback", async () => {
  const source = await readFile(new URL("./stardew-live-action-paired.mjs", import.meta.url), "utf8");
  assert.match(source, /from "\.\/stardew-paired-live-player-launch\.mjs"/u);
  assert.doesNotMatch(
    source,
    /run-stardew-shared-world-action\.ps1|armGateProfiles|HostFarmhandProvisioning|spawnDriverProcess|resolvePowerShell/u,
  );
  const launchSource = await readFile(new URL("./stardew-paired-live-player-launch.mjs", import.meta.url), "utf8");
  assert.match(launchSource, /game-operational-gate-external-game\.mjs/u);
  assert.match(launchSource, /launchExternalOperationalGame/u);
  assert.match(launchSource, /waitForFreshExternalGameDiscovery/u);
  assert.match(launchSource, /buildExternalGameProbeEnvironment|GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE/u);
  assert.doesNotMatch(
    launchSource,
    /run-stardew-shared-world-action|createStardewProductionLifecycleCoordinator|stardew-production-lifecycle-coordinator/u,
  );
});

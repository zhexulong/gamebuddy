import assert from "node:assert/strict";
import test from "node:test";

import { startPairedLiveHostService } from "./stardew-paired-live-host-service.mjs";

function fakeModules({ failPipe = false } = {}) {
  const calls = [];
  class FakeSessionService {
    constructor({ sessionRoot, target }) {
      this.sessionRoot = sessionRoot;
      this.target = target;
      this.serviceInstanceId = "service-instance-test";
      this.closed = false;
    }
    async close() {
      calls.push("service_close");
      if (this.closed) return;
      this.closed = true;
      if (this.activeSessionId !== undefined) {
        const sessionId = this.activeSessionId;
        this.activeSessionId = undefined;
        await this.target.stopAiClient(sessionId, "service_closed");
      }
    }
  }
  function startPlayerLaunchedCompanionPipeServer(service, options) {
    calls.push(`pipe_start:${options.discoveryPath}`);
    if (failPipe) return Promise.reject(new Error("pipe_unavailable"));
    return Promise.resolve({
      close: async () => {
        calls.push("pipe_close");
      },
    });
  }
  return { calls, PlayerLaunchedCompanionSessionService: FakeSessionService, startPlayerLaunchedCompanionPipeServer };
}

test("the paired Host service publishes discovery and hands real session material to the AI-client target", async () => {
  const modules = fakeModules();
  const launched = [];
  const stopped = [];
  const service = await startPairedLiveHostService({
    sessionRoot: "/tmp/sessions",
    discoveryPath: "/tmp/player-launched-service.json",
    companion: {
      id: "gamebuddy-paired-companion",
      farmhandName: "GameBuddy",
      favoriteThing: "Companion",
      integrationVersion: "0.1.0",
    },
    launchAiClient: async (material) => {
      launched.push(material);
      return { ok: true };
    },
    stopAiClient: async (material, reason) => {
      stopped.push({ material, reason });
    },
    loadModules: async () => modules,
  });
  assert.equal(service.serviceInstanceId, "service-instance-test");
  assert.equal(service.discoveryPath, "/tmp/player-launched-service.json");
  assert.deepEqual(modules.calls, ["pipe_start:/tmp/player-launched-service.json"]);
  await service.close();
  assert.deepEqual(modules.calls, ["pipe_start:/tmp/player-launched-service.json", "pipe_close", "service_close"]);
  assert.deepEqual(launched, []);
  assert.deepEqual(stopped, []);
});

test("the service target reports setup ready from the harness companion and stops the AI client on close", async () => {
  const modules = fakeModules();
  let capturedTarget;
  const OriginalService = modules.PlayerLaunchedCompanionSessionService;
  modules.PlayerLaunchedCompanionSessionService = class extends OriginalService {
    constructor(options) {
      super(options);
      capturedTarget = options.target;
    }
  };
  const launched = [];
  const stopped = [];
  const service = await startPairedLiveHostService({
    sessionRoot: "/tmp/sessions",
    discoveryPath: "/tmp/player-launched-service.json",
    companion: {
      id: "gamebuddy-paired-companion",
      farmhandName: "GameBuddy",
      favoriteThing: "Companion",
      integrationVersion: "0.1.0",
    },
    launchAiClient: async (material) => {
      launched.push(material);
      return { ok: true };
    },
    stopAiClient: async (material, reason) => {
      stopped.push({ material, reason });
    },
    loadModules: async () => modules,
  });
  const setup = await capturedTarget.readSetupStatus();
  assert.equal(setup.ready, true);
  assert.deepEqual(setup.companion, {
    id: "gamebuddy-paired-companion",
    farmhandName: "GameBuddy",
    favoriteThing: "Companion",
    integrationVersion: "0.1.0",
  });
  const material = { sessionId: "session-1" };
  assert.deepEqual(await capturedTarget.startAiClient(material), { ok: true });
  assert.equal(capturedTarget.isSessionLive("session-1"), true);
  await capturedTarget.stopAiClient("session-1", "player_disarmed");
  assert.deepEqual(launched, [material]);
  assert.deepEqual(stopped, [{ material, reason: "player_disarmed" }]);
  await service.close();
  assert.deepEqual(stopped, [{ material, reason: "player_disarmed" }]);
});

test("an invalid companion or unavailable pipe refuses by name and closes the service", async () => {
  await assert.rejects(
    () =>
      startPairedLiveHostService({
        sessionRoot: "/tmp/sessions",
        discoveryPath: "/tmp/discovery.json",
        companion: { id: "bad id", farmhandName: "GameBuddy", favoriteThing: "Companion", integrationVersion: "0.1.0" },
        launchAiClient: async () => ({ ok: true }),
        loadModules: async () => fakeModules(),
      }),
    /paired_live_host_companion_invalid/,
  );
  const modules = fakeModules({ failPipe: true });
  await assert.rejects(
    () =>
      startPairedLiveHostService({
        sessionRoot: "/tmp/sessions",
        discoveryPath: "/tmp/discovery.json",
        companion: {
          id: "gamebuddy-paired-companion",
          farmhandName: "GameBuddy",
          favoriteThing: "Companion",
          integrationVersion: "0.1.0",
        },
        launchAiClient: async () => ({ ok: true }),
        loadModules: async () => modules,
      }),
    /pipe_unavailable/,
  );
  assert.deepEqual(modules.calls, ["pipe_start:/tmp/discovery.json", "service_close"]);
});

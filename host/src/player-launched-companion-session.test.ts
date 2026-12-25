import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  PLAYER_LAUNCHED_PROTOCOL_VERSION,
  PlayerLaunchedCompanionSessionService,
  PlayerLaunchedProtocolError,
  decodePlayerLaunchedClientMessage,
  type PlayerLaunchedAiClientMaterial,
  type PlayerLaunchedSetupStatus,
} from "./player-launched-companion-session.js";

const readySetup: PlayerLaunchedSetupStatus = {
  ready: true,
  missing: [],
  companion: {
    id: "companion-1",
    farmhandName: "Buddy",
    favoriteThing: "Farm",
    integrationVersion: "0.1.0",
  },
};

function fakeTarget(initialSetup: PlayerLaunchedSetupStatus = readySetup) {
  let setup = initialSetup;
  let failStart = false;
  const started: PlayerLaunchedAiClientMaterial[] = [];
  const stopped: Array<{ sessionId: string; reason: string }> = [];
  return {
    setSetup(next: PlayerLaunchedSetupStatus) {
      setup = next;
    },
    failNextStart() {
      failStart = true;
    },
    started,
    stopped,
    target: {
      readSetupStatus: async () => setup,
      startAiClient: async (material: PlayerLaunchedAiClientMaterial) => {
        if (failStart) {
          failStart = false;
          return { ok: false as const, reasonCode: "ai_client_start_failed" };
        }
        started.push(material);
        return { ok: true as const };
      },
      stopAiClient: async (
        sessionId: string,
        reason: "player_disarmed" | "replaced" | "expired" | "service_closed",
      ) => {
        stopped.push({ sessionId, reason });
      },
    },
  };
}

async function hello(service: PlayerLaunchedCompanionSessionService, connectionId: string) {
  const reply = await service.handleLine(
    connectionId,
    JSON.stringify({ type: "hello", protocolVersion: 1, integrationId: "stardew", modVersion: "0.1.0" }),
  );
  assert.equal(reply.ok, true);
  assert.equal(reply.type, "challenge");
  if (!reply.ok || reply.type !== "challenge") throw new Error("challenge_missing");
  return reply;
}

function requestLine(challenge: string, overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "request_session",
    challenge,
    requestId: "request-1",
    integrationId: "stardew",
    saveId: "save-1",
    worldId: "world-1",
    playerId: "player-1",
    modVersion: "0.1.0",
    confirmed: true,
    ...overrides,
  });
}

test("hello returns a fresh challenge and setup state; missing setup never creates material", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-player-launched-"));
  try {
    const fake = fakeTarget({ ready: false, missing: ["provider", "credential"], companion: null });
    const service = new PlayerLaunchedCompanionSessionService({ sessionRoot: root, target: fake.target });
    const challenge = await hello(service, "connection-1");
    assert.equal(challenge.protocolVersion, PLAYER_LAUNCHED_PROTOCOL_VERSION);
    assert.equal(challenge.serviceInstanceId, service.serviceInstanceId);
    assert.deepEqual(challenge.setup.missing, ["provider", "credential"]);
    const reply = await service.handleLine("connection-1", requestLine(challenge.challenge));
    assert.deepEqual(reply, { ok: false, code: "setup_required", missing: ["provider", "credential"] });
    assert.deepEqual(await readdir(root), []);
    assert.equal(fake.started.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a confirmed request issues one-time session material and a new tuple request replaces the old session", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-player-launched-"));
  try {
    const fake = fakeTarget();
    let sequence = 0;
    const service = new PlayerLaunchedCompanionSessionService({
      sessionRoot: root,
      target: fake.target,
      sessionIdFactory: () => `session-${++sequence}`,
      tokenFactory: () => `token-${String(sequence).padStart(20, "0")}`,
      launchGenerationFactory: () => `generation-${sequence}`,
    });
    const first = await hello(service, "connection-1");
    const issued = await service.handleLine("connection-1", requestLine(first.challenge));
    assert.equal(issued.ok, true);
    assert.equal(issued.type, "session");
    if (!issued.ok || issued.type !== "session") throw new Error("session_missing");
    assert.equal(issued.sessionId, "session-1");
    assert.equal(issued.companionId, "companion-1");
    assert.equal(fake.started.length, 1);
    assert.equal(fake.started[0]?.sessionDirectory, issued.sessionDirectory);
    assert.deepEqual(await readdir(join(root, "sessions", "session-1")), []);

    const second = await hello(service, "connection-2");
    const replaced = await service.handleLine(
      "connection-2",
      requestLine(second.challenge, { requestId: "request-2" }),
    );
    assert.equal(replaced.ok, true);
    assert.equal(replaced.type, "session");
    if (!replaced.ok || replaced.type !== "session") throw new Error("session_missing");
    assert.equal(replaced.sessionId, "session-2");
    assert.deepEqual(fake.stopped, [{ sessionId: "session-1", reason: "replaced" }]);
    await assert.rejects(readdir(join(root, "sessions", "session-1")));

    const staleEnd = await hello(service, "connection-3");
    const stale = await service.handleLine(
      "connection-3",
      JSON.stringify({
        type: "end_session",
        challenge: staleEnd.challenge,
        requestId: "end-1",
        sessionId: "session-1",
        reasonCode: "player_disarmed",
      }),
    );
    assert.deepEqual(stale, { ok: false, code: "session_not_active" });

    const currentEnd = await hello(service, "connection-4");
    const ended = await service.handleLine(
      "connection-4",
      JSON.stringify({
        type: "end_session",
        challenge: currentEnd.challenge,
        requestId: "end-2",
        sessionId: "session-2",
        reasonCode: "player_disarmed",
      }),
    );
    assert.deepEqual(ended, { ok: true, type: "ended", requestId: "end-2", sessionId: "session-2" });
    assert.deepEqual(fake.stopped, [
      { sessionId: "session-1", reason: "replaced" },
      { sessionId: "session-2", reason: "player_disarmed" },
    ]);
    await assert.rejects(readdir(join(root, "sessions", "session-2")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a new session request for one tuple leaves unrelated save/world/player sessions running", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-player-launched-"));
  try {
    const fake = fakeTarget();
    let sequence = 0;
    const service = new PlayerLaunchedCompanionSessionService({
      sessionRoot: root,
      target: fake.target,
      sessionIdFactory: () => `session-${++sequence}`,
      tokenFactory: () => `token-${String(sequence).padStart(20, "0")}`,
      launchGenerationFactory: () => `generation-${sequence}`,
    });
    const first = await hello(service, "connection-a");
    const firstIssued = await service.handleLine(
      "connection-a",
      requestLine(first.challenge, { saveId: "save-1", worldId: "world-1", playerId: "player-1" }),
    );
    assert.equal(firstIssued.ok, true);
    const second = await hello(service, "connection-b");
    const secondIssued = await service.handleLine(
      "connection-b",
      requestLine(second.challenge, {
        requestId: "request-2",
        saveId: "save-2",
        worldId: "world-2",
        playerId: "player-2",
      }),
    );
    assert.equal(secondIssued.ok, true);
    assert.equal(secondIssued.type, "session");
    if (!firstIssued.ok || firstIssued.type !== "session") throw new Error("session_missing");
    if (!secondIssued.ok || secondIssued.type !== "session") throw new Error("session_missing");
    assert.notEqual(firstIssued.sessionId, secondIssued.sessionId);
    assert.deepEqual(fake.stopped, [], "an unrelated tuple must not stop the first session");

    const third = await hello(service, "connection-c");
    const thirdIssued = await service.handleLine(
      "connection-c",
      requestLine(third.challenge, {
        requestId: "request-3",
        saveId: "save-1",
        worldId: "world-1",
        playerId: "player-1",
      }),
    );
    assert.equal(thirdIssued.ok, true);
    assert.deepEqual(fake.stopped, [{ sessionId: firstIssued.sessionId, reason: "replaced" }]);

    const endSecond = await hello(service, "connection-d");
    const ended = await service.handleLine(
      "connection-d",
      JSON.stringify({
        type: "end_session",
        challenge: endSecond.challenge,
        requestId: "end-2",
        sessionId: secondIssued.sessionId,
        reasonCode: "player_disarmed",
      }),
    );
    assert.deepEqual(ended, { ok: true, type: "ended", requestId: "end-2", sessionId: secondIssued.sessionId });
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("challenge reuse, failed launch and close fail closed without leaking active material", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-player-launched-"));
  try {
    const fake = fakeTarget();
    const service = new PlayerLaunchedCompanionSessionService({ sessionRoot: root, target: fake.target });
    const first = await hello(service, "connection-1");
    const issued = await service.handleLine("connection-1", requestLine(first.challenge));
    assert.equal(issued.ok, true);
    const replay = await service.handleLine(
      "connection-1",
      requestLine(first.challenge, { requestId: "request-replay" }),
    );
    assert.deepEqual(replay, { ok: false, code: "challenge_invalid" });

    fake.failNextStart();
    const second = await hello(service, "connection-2");
    const failed = await service.handleLine(
      "connection-2",
      requestLine(second.challenge, { requestId: "request-fail" }),
    );
    assert.deepEqual(failed, { ok: false, code: "ai_client_start_failed" });
    assert.equal(
      fake.stopped.at(-1)?.sessionId,
      issued.ok && issued.type === "session" ? issued.sessionId : "session-1",
    );

    await service.close();
    const afterClose = await service.handleLine("connection-3", requestLine("anything-0123456789"));
    assert.deepEqual(afterClose, { ok: false, code: "service_closed" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("session material expires only while the companion is not live", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-player-launched-"));
  try {
    let now = 1_000_000;
    let live = false;
    const stopped: string[] = [];
    const service = new PlayerLaunchedCompanionSessionService({
      sessionRoot: root,
      nowMs: () => now,
      target: {
        readSetupStatus: async () => readySetup,
        startAiClient: async () => ({ ok: true as const }),
        stopAiClient: async (sessionId) => {
          stopped.push(sessionId);
        },
        isSessionLive: () => live,
      },
    });
    const challenge = await hello(service, "connection-live");
    const issued = await service.handleLine("connection-live", requestLine(challenge.challenge));
    assert.equal(issued.ok, true);
    if (!issued.ok || issued.type !== "session") throw new Error("session_missing");
    live = true;
    now += 10 * 60_000;
    await service.sweepExpired();
    assert.deepEqual(stopped, []);
    const stillActive = await service.handleLine(
      "connection-live-2",
      requestLine((await hello(service, "connection-live-2")).challenge, { requestId: "request-replace" }),
    );
    assert.equal(stillActive.ok, true);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("protocol rejects non-confirmed, extra-key and malformed requests", () => {
  assert.throws(() => decodePlayerLaunchedClientMessage("{}"), PlayerLaunchedProtocolError);
  assert.throws(
    () => decodePlayerLaunchedClientMessage(requestLine("token-0123456789", { confirmed: "yes" })),
    PlayerLaunchedProtocolError,
  );
  assert.throws(
    () => decodePlayerLaunchedClientMessage(requestLine("token-0123456789", { extra: "nope" })),
    PlayerLaunchedProtocolError,
  );
  assert.throws(() => decodePlayerLaunchedClientMessage(requestLine("short")), PlayerLaunchedProtocolError);
  assert.throws(() => decodePlayerLaunchedClientMessage("x".repeat(17 * 1024)), PlayerLaunchedProtocolError);
});

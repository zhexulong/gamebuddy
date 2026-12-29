import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import test from "node:test";

import {
  CompanionEventPump,
  FACT_PRODUCER,
  PREEMPTION,
  PREEMPTION_PREEMPTS,
  preemptionOf,
  type PendingBatch,
  type WorldFact,
} from "./event-pump.js";
import type { BridgeMessage, Scope } from "./extensions/stardew/bridge/protocol.js";
import { LocalStardewBridgeClient } from "./extensions/stardew/local-stardew-bridge.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";
import type { InFlightProgramme } from "./program-status-wait.js";

const SCOPE: Scope = Object.freeze({
  integrationId: "stardew",
  saveId: "save_gen",
  worldId: "world_gen",
  playerId: "farmhand_01",
  companionId: "companion_01",
});
const TOKEN = "generative_lifecycle_token_01";
const POLICY_IDENTITY = Object.freeze({ value: "b".repeat(32), capabilityRevision: 1 });
const FACT_DEADLINE_MS = 5_000;
const ABANDONED_CORRELATION_CAPACITY = 64;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function frame(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.allocUnsafe(4);
  header.writeInt32LE(payload.byteLength, 0);
  return Buffer.concat([header, payload]);
}

function factWithinDeadline<T>(pending: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    pending,
    new Promise<never>((_resolvePromise, rejectPromise) => {
      setTimeout(() => rejectPromise(new Error(`${label}_timeout`)), FACT_DEADLINE_MS).unref();
    }),
  ]);
}

function receiptFrame(requestId: string, state: string, revision: number, reasonCode = "accepted"): Buffer {
  return frame({
    protocolVersion: 1,
    messageId: `msg_${requestId}_${state}`,
    correlationId: requestId,
    timestampMs: Date.now(),
    scope: SCOPE,
    type: "execution_receipt",
    payload: {
      requestId,
      executionId: `exec_${requestId}`,
      actionId: "move_to_tile",
      state,
      reasonCode,
      revision,
      evidence: { detail: "generative_lifecycle_receipt" },
      origin: { kind: "programme", programId: "prog_gen_1", nodeId: "n1" },
      observation: null,
    },
  });
}

function snapshotFrame(revision: number): Buffer {
  return frame({
    protocolVersion: 1,
    messageId: `msg_snap_${String(revision)}`,
    correlationId: `snap_${String(revision)}`,
    timestampMs: Date.now(),
    scope: SCOPE,
    type: "snapshot",
    payload: {
      revision,
      location: "Farm",
      discoveryRadius: 6,
      tile: { x: 1, y: 1 },
      stamina: 100,
      exhausted: false,
      health: 100,
      actionable: true,
      capabilities: ["observe_scene"],
      catalogRevision: 1,
      enabledActionIds: [],
      presentationLocale: "en-US",
      activeExecution: null,
      timeOfDay: 600,
      dayOfMonth: 1,
      seasonIndex: 0,
      year: 1,
    },
  });
}

interface BridgeGenHarness {
  readonly pipeName: string;
  readonly generation: number;
  readonly client: LocalStardewBridgeClient;
  readonly server: Server;
  readonly sockets: Set<Socket>;
  readonly peerRequests: BridgeMessage[];
  readonly lateDiagnostics: string[];
  readonly connectionFacts: { state: string; reasonCode: string }[];
  readonly receivedFactRevisions: number[];
  readonly disconnectedPromise: Promise<{ state: string; reasonCode: string }>;
  nextPeerRequest(expectedType: BridgeMessage["type"]): Promise<BridgeMessage>;
  waitForLateDiagnostic(targetLength: number): Promise<void>;
  activeSocket(): Socket | undefined;
  close(): Promise<void>;
}

async function openGeneration(generation: number): Promise<BridgeGenHarness> {
  const pipeName = `gamebuddy_gen_lifecycle_${process.pid}_${Date.now()}_${generation}`;
  const sockets = new Set<Socket>();
  const peerRequests: BridgeMessage[] = [];
  const requestWaiters: Array<{
    expectedType: BridgeMessage["type"];
    resolve: (request: BridgeMessage) => void;
  }> = [];
  let latestSocket: Socket | undefined;
  const server = createServer((socket: Socket) => {
    sockets.add(socket);
    latestSocket = socket;
    socket.on("error", () => undefined);
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        peerRequests.push(request);
        const waiterIndex = requestWaiters.findIndex((waiter) => waiter.expectedType === request.type);
        if (waiterIndex >= 0) {
          const [waiter] = requestWaiters.splice(waiterIndex, 1);
          waiter!.resolve(request);
        }
        if (request.type === "hello") {
          socket.write(
            frame({
              ...request,
              messageId: `hello_ack_${generation}`,
              type: "hello_ack",
              payload: {
                sessionId: `session_${generation}`,
                capabilities: [],
                catalogRevision: 1,
                policyIdentity: POLICY_IDENTITY,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "native_local_fixture",
                launchGeneration: null,
              },
            }),
          );
        }
      }
    });
    socket.on("close", () => sockets.delete(socket));
  });
  await factWithinDeadline(
    new Promise<void>((resolvePromise, reject) =>
      server.listen(`\\\\.\\pipe\\${pipeName}`, resolvePromise).once("error", reject),
    ),
    "server_listen",
  );
  const client = await LocalStardewBridgeClient.connect(
    scopeWithDefault(),
    pipeName,
    TOKEN,
    STARDEW_GAME_INTEGRATION_ADAPTER,
  );
  const lateDiagnostics: string[] = [];
  const lateWaiters: Array<{ targetLength: number; resolve: () => void }> = [];
  const connectionFacts: { state: string; reasonCode: string }[] = [];
  const receivedFactRevisions: number[] = [];
  let resolveDisconnected: ((fact: { state: string; reasonCode: string }) => void) | undefined;
  const disconnectedPromise = new Promise<{ state: string; reasonCode: string }>((resolvePromise) => {
    resolveDisconnected = resolvePromise;
  });
  client.onDiagnostic((d) => {
    if (d.stage === "bridge_late_reply_dropped") {
      lateDiagnostics.push(d.reasonCode);
      for (let i = lateWaiters.length - 1; i >= 0; i--) {
        if (lateDiagnostics.length >= lateWaiters[i]!.targetLength) {
          const [w] = lateWaiters.splice(i, 1);
          w!.resolve();
        }
      }
    }
  });
  client.onConnectionFact((f) => {
    connectionFacts.push({ state: f.state, reasonCode: f.reasonCode });
    if (f.state === "disconnected") resolveDisconnected?.({ state: f.state, reasonCode: f.reasonCode });
  });
  client.onFact((f) => {
    if ("revision" in f.payload && typeof f.payload.revision === "number") {
      receivedFactRevisions.push(f.payload.revision);
    }
  });
  let consumedPeerIndex = 1; // skip hello
  return {
    pipeName,
    generation,
    client,
    server,
    sockets,
    peerRequests,
    lateDiagnostics,
    connectionFacts,
    receivedFactRevisions,
    disconnectedPromise,
    nextPeerRequest(expectedType) {
      for (let i = consumedPeerIndex; i < peerRequests.length; i++) {
        if (peerRequests[i]!.type === expectedType) {
          consumedPeerIndex = i + 1;
          return Promise.resolve(peerRequests[i]!);
        }
      }
      return factWithinDeadline(
        new Promise<BridgeMessage>((resolvePromise) => {
          requestWaiters.push({
            expectedType,
            resolve: (request) => {
              consumedPeerIndex = Math.max(consumedPeerIndex, peerRequests.indexOf(request) + 1);
              resolvePromise(request);
            },
          });
        }),
        `peer_request_${expectedType}`,
      );
    },
    waitForLateDiagnostic(targetLength) {
      if (lateDiagnostics.length >= targetLength) return Promise.resolve();
      return factWithinDeadline(
        new Promise<void>((resolvePromise) => {
          lateWaiters.push({ targetLength, resolve: resolvePromise });
        }),
        `late_diagnostic_${String(targetLength)}`,
      );
    },
    activeSocket: () => latestSocket,
    close: async () => {
      client.close();
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    },
  };
}

function scopeWithDefault(): Scope {
  return SCOPE;
}

test("generative bridge state machine preserves late-reply bound, fail-closed replay, EOF isolation, and reconnect fences", async (t) => {
  // Drive two complementary generative explorations:
  // 1) Seeded operation schedules exercising abandoned timeouts, FIFO eviction (>64), late drop vs replay close,
  //    STOP/EOF pending rejection + trailing chunk suppression, and fresh reconnect fence.
  const schedules: readonly number[] = [11, 29, 47, 73, 103];
  for (const seed of schedules) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const nextRand = mulberry32(seed);
    let genIndex = 1;
    let current = await openGeneration(genIndex);
    const abandonedModel: string[] = [];
    const priorGenerationCorrelations: string[] = [];
    let nextRevision = 10;

    try {
      // Phase A: Submit initial accepted program + snapshot so the bridge holds live generation state.
      const submitPromise = current.client.programSubmit({
        programId: `prog_gen_${genIndex}`,
        nodes: [{ nodeId: "n1", actionId: "move_to_tile", arguments: {}, dependsOn: [], bindings: {} }],
      });
      const initReq = await current.nextPeerRequest("program_submit");
      current.activeSocket()!.write(
        frame({
          ...initReq,
          messageId: `submit_ok_${seed}`,
          type: "program_submit_result",
          payload: {
            code: "accepted",
            verification: { accepted: true, catalogRevision: 1, diagnostics: [] },
            snapshot: {
              programId: `prog_gen_${genIndex}`,
              state: "active",
              catalogRevision: 1,
              stopEpoch: 0,
              eventHighWater: 0,
              nodes: [],
            },
          },
        }),
      );
      const submitResult = await submitPromise;
      assert.equal(submitResult.code, "accepted");
      current.activeSocket()!.write(snapshotFrame(nextRevision++));

      // Phase B: Overflow abandoned correlations beyond capacity on odd seeds to exercise FIFO eviction,
      // and exercise valid late drops + replay-after-drop on a healthy pipe.
      const timeoutCount = seed % 2 === 1 ? ABANDONED_CORRELATION_CAPACITY + 5 : 4;
      for (let i = 0; i < timeoutCount; i++) {
        const p = current.client.programStatus({ programId: `prog_gen_${genIndex}` });
        const req = await current.nextPeerRequest("program_status");
        abandonedModel.push(req.correlationId);
        if (abandonedModel.length > ABANDONED_CORRELATION_CAPACITY) abandonedModel.shift();
        t.mock.timers.tick(5_100);
        await assert.rejects(p, /bridge_response_timeout/u, `seed=${seed} step=${i}`);
      }

      // Deliver a late reply for an in-window abandoned correlation picked by PRNG -> MUST drop & stay connected.
      const pickIdx = Math.floor(nextRand() * abandonedModel.length);
      const lateCorr = abandonedModel.splice(pickIdx, 1)[0]!;
      const beforeDrops = current.lateDiagnostics.length;
      current.activeSocket()!.write(
        frame({
          protocolVersion: 1,
          messageId: `late_${seed}`,
          correlationId: lateCorr,
          timestampMs: Date.now(),
          scope: SCOPE,
          type: "program_status_result",
          payload: { code: "not_found", snapshot: null, programs: null, programCount: 0 },
        }),
      );
      await current.waitForLateDiagnostic(beforeDrops + 1);
      assert.equal(current.client.state.connected, true, `late abandoned reply kept bridge open (seed=${seed})`);
      assert.equal(current.lateDiagnostics.length, beforeDrops + 1, `late drop emitted once (seed=${seed})`);
      assert.equal(current.lateDiagnostics.at(-1), "bridge_late_reply_dropped:program_status_result");

      // Phase C: Either emit a STOP/peer-EOF with buffered trailing receipt/reply OR test replay/evicted-correlation close.
      const branch = Math.floor(nextRand() * 3);
      if (branch === 0) {
        // Replay ALREADY-CONSUMED correlation -> MUST fail closed as unsolicited!
        current.activeSocket()!.write(
          frame({
            protocolVersion: 1,
            messageId: `replay_${seed}`,
            correlationId: lateCorr,
            timestampMs: Date.now(),
            scope: SCOPE,
            type: "program_status_result",
            payload: { code: "not_found", snapshot: null, programs: null, programCount: 0 },
          }),
        );
        const closed = await factWithinDeadline(current.disconnectedPromise, `replay_close_${seed}`);
        assert.equal(closed.state, "disconnected");
        assert.match(closed.reasonCode, /^body_program_protocol_invalid:unsolicited/u);
      } else if (branch === 1) {
        // Attach rejection handlers BEFORE close()/end() because transport.close settles pending promises synchronously.
        const pStatus = current.client.programStatus({ programId: `prog_gen_${genIndex}` });
        const statusRejected = assert.rejects(
          pStatus,
          /body_program_protocol_invalid|bridge_closed|pipe_disconnected/u,
        );
        const pEvents = current.client.programEvents({ programId: `prog_gen_${genIndex}`, cursor: 0, pageSize: 2 });
        const eventsRejected = assert.rejects(
          pEvents,
          /body_program_protocol_invalid|bridge_closed|pipe_disconnected/u,
        );
        await current.nextPeerRequest("program_status");
        await current.nextPeerRequest("program_events");
        for (const r of current.peerRequests) priorGenerationCorrelations.push(r.correlationId);
        const factCountBefore = current.receivedFactRevisions.length;
        const sock = current.activeSocket()!;
        sock.end();
        await Promise.all([statusRejected, eventsRejected]);
        const closed = await factWithinDeadline(current.disconnectedPromise, `eof_close_${seed}`);
        assert.equal(closed.state, "disconnected");
        assert.equal(current.client.state.connected, false);
        assert.equal(current.receivedFactRevisions.length, factCountBefore);
      } else {
        // Client-side STOP (`client.close()`) with an active in-flight query AND peer sending trailing receipt immediately after.
        const pStatus = current.client.programStatus({ programId: `prog_gen_${genIndex}` });
        const statusRejected = assert.rejects(
          pStatus,
          /body_program_protocol_invalid|bridge_closed|pipe_disconnected/u,
        );
        await current.nextPeerRequest("program_status");
        for (const r of current.peerRequests) priorGenerationCorrelations.push(r.correlationId);
        const sock = current.activeSocket()!;
        const factCountBefore = current.receivedFactRevisions.length;
        current.client.close();
        if (!sock.destroyed && sock.writable) {
          sock.write(receiptFrame(`late_after_stop_${seed}`, "succeeded", 999, "late"), () => undefined);
        }
        await statusRejected;
        await new Promise<void>((resolvePromise) => setImmediate(resolvePromise));
        assert.equal(current.client.state.connected, false);
        assert.equal(
          current.receivedFactRevisions.length,
          factCountBefore,
          "no fact listener may fire after local STOP close even if peer writes trailing receipt",
        );
      }

      // Phase D: Reconnect a fresh bridge generation and verify cross-generation isolation:
      // 1) Fresh generation starts clean (null latestReceipt / null snapshot / connected=true).
      // 2) Replaying a prior-generation correlation into generation 2 MUST fail closed as unsolicited!
      await current.close();
      t.mock.timers.reset();
      genIndex += 1;
      current = await openGeneration(genIndex);
      assert.equal(current.client.state.connected, true);
      assert.equal(current.client.state.latestReceipt, null, "reconnect must clear prior receipt state");
      assert.equal(current.client.state.snapshot, null, "reconnect must clear prior snapshot state");

      const staleFromGen1 = priorGenerationCorrelations[0] ?? lateCorr;
      current.activeSocket()!.write(
        frame({
          protocolVersion: 1,
          messageId: `cross_gen_${seed}`,
          correlationId: staleFromGen1,
          timestampMs: Date.now(),
          scope: SCOPE,
          type: "program_events_result",
          payload: { programId: `prog_gen_1`, code: "found", nextCursor: 0, highWater: 0, events: [] },
        }),
      );
      const crossClosed = await factWithinDeadline(current.disconnectedPromise, `cross_gen_close_${seed}`);
      assert.equal(crossClosed.state, "disconnected");
      assert.match(crossClosed.reasonCode, /^body_program_protocol_invalid:unsolicited/u);
    } finally {
      t.mock.timers.reset();
      await current.close();
    }
  }
});

function* lifecycleSchedules(events: readonly string[]): Generator<readonly string[]> {
  if (events.length === 0) {
    yield [];
    return;
  }
  for (const event of events) {
    if (event === "late_receipt" && events.includes("stop_uncertain")) continue;
    if (event === "reconnect" && events.includes("stop_uncertain")) continue;
    for (const tail of lifecycleSchedules(events.filter((other) => other !== event))) yield [event, ...tail];
  }
}

test("generative event-pump schedules never auto-resume interrupted work across STOP, EOF, late receipt, and reconnect", async () => {
  // Constraint above generates all valid orderings where `stop_uncertain` precedes both `late_receipt` and `reconnect`.
  // Manually verify every generated interleaving where `eof` happens before, between, or after STOP/late/reconnect!
  const orders = [...lifecycleSchedules(["stop_uncertain", "eof", "late_receipt", "reconnect"])];
  assert.ok(orders.length >= 6);

  for (const order of orders) {
    let activeProgram: InFlightProgramme | null = {
      programId: "prog_gen1",
      total: 1,
      settled: 0,
      remaining: 1,
      readAgeMs: 0,
      nodes: [],
      omitted: 0,
      unsettledTiles: [],
    };
    let pump = new CompanionEventPump(() =>
      activeProgram ? { programmes: [activeProgram], omittedProgrammes: 0 } : { programmes: [], omittedProgrammes: 0 },
    );

    let stopped = false;
    let sawUncertainPreemption = false;
    let disconnected = false;
    let reconnected = false;

    const acceptFact: WorldFact = {
      source: "stardew_mod",
      kind: "execution_receipt",
      eventId: "gen1_accept",
      sourceEventId: "gen1_accept",
      correlationId: "gen1_accept",
      revision: 10,
      observedTick: 100,
      executionId: "exec_gen1",
      requestId: "req_gen1",
      payload: { requestId: "req_gen1", actionId: "till_soil", state: "accepted", reasonCode: "accepted" },
    };
    pump.enqueueFact(acceptFact, FACT_PRODUCER.adapterIngress);

    for (const step of order) {
      if (step === "stop_uncertain") {
        stopped = true;
        const uncertainFact: WorldFact = {
          source: "stardew_mod",
          kind: "execution_receipt",
          eventId: "gen1_stop_uncertain",
          sourceEventId: "gen1_stop_uncertain",
          correlationId: "gen1_stop_uncertain",
          revision: 11,
          observedTick: 101,
          executionId: "exec_gen1",
          requestId: "req_gen1",
          payload: {
            requestId: "req_gen1",
            actionId: "till_soil",
            state: "uncertain",
            reasonCode: "player_stop_interrupt",
          },
        };
        assert.equal(preemptionOf(uncertainFact, []), PREEMPTION.uncertain, order.join(">"));
        assert.equal(PREEMPTION_PREEMPTS.uncertain, true, order.join(">"));
        pump.enqueueFact(uncertainFact, FACT_PRODUCER.adapterIngress);
        let steeredBatch: PendingBatch | undefined;
        const steered = await pump.steer({
          async deliver(batch) {
            steeredBatch = batch;
          },
        });
        assert.equal(steered, true, order.join(">"));
        assert.ok(
          steeredBatch?.facts.some((fact) => fact.correlationId === "gen1_stop_uncertain"),
          order.join(">"),
        );
        sawUncertainPreemption = true;
        activeProgram = null;
      } else if (step === "eof") {
        disconnected = true;
        activeProgram = null;
      } else if (step === "late_receipt") {
        assert.equal(stopped, true, "constraint ensures late_receipt occurs after stop_uncertain");
        const lateSucceededFromGen1: WorldFact = {
          source: "stardew_mod",
          kind: "execution_receipt",
          eventId: "gen1_late_succeeded",
          sourceEventId: "gen1_late_succeeded",
          correlationId: "gen1_late_succeeded",
          revision: 12,
          observedTick: 102,
          executionId: "exec_gen1",
          requestId: "req_gen1",
          payload: {
            requestId: "req_gen1",
            actionId: "till_soil",
            state: "succeeded",
            reasonCode: "ok",
          },
        };
        pump.enqueueFact(lateSucceededFromGen1, FACT_PRODUCER.adapterIngress);
        if (reconnected) {
          // On generation 2 after reconnect, pump is empty/idle: a receipt alone must never open an ambient turn.
          const delivered: PendingBatch[] = [];
          const outcome = await pump.flush({
            async deliver(batch) {
              delivered.push(batch);
            },
          });
          assert.equal(outcome.kind, "not_owed", `late receipt after reconnect never opens a turn: ${order.join(">")}`);
          assert.equal(delivered.length, 0, order.join(">"));
        }
      } else if (step === "reconnect") {
        reconnected = true;
        // Reconnect mints a clean generation pump with zero active programmes from generation 1.
        pump = new CompanionEventPump(() => ({ programmes: [], omittedProgrammes: 0 }));
        const delivered: PendingBatch[] = [];
        const outcome = await pump.flush({
          async deliver(batch) {
            delivered.push(batch);
          },
        });
        assert.equal(outcome.kind, "not_owed", `reconnect starts idle without resuming gen1: ${order.join(">")}`);
        assert.equal(delivered.length, 0, order.join(">"));
      }
    }

    assert.equal(sawUncertainPreemption, true);
    assert.equal(disconnected, true);
    assert.equal(reconnected, true);
  }
});

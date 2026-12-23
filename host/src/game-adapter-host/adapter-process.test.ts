import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CompanionEventPump, FACT_PRODUCER, type PendingBatch, type WorldFact } from "../event-pump.js";
import {
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_PLAYER_ID,
  FAKE_ADAPTER_SAVE_ID,
  FAKE_ADAPTER_WORLD_ID,
} from "../game-adapter-contract/adapter-conformance-fixture.js";
import { CompanionHostService } from "../host-service.js";
import {
  type GameAdapterObservationSink,
  GameAdapterProcessHost,
  type GameAdapterProcessOptions,
} from "./adapter-process.js";
import { ADAPTER_OBSERVATION_SEMANTIC_KIND, type GameAdapterObservationAdmission } from "./observation-admission.js";

const FIXTURE = fileURLToPath(new URL("./observation-adapter.fixture-worker.test-support.js", import.meta.url));

const EXPECTED_SESSION = Object.freeze({
  integrationId: FAKE_ADAPTER_ID,
  saveId: FAKE_ADAPTER_SAVE_ID,
  worldId: FAKE_ADAPTER_WORLD_ID,
  playerId: FAKE_ADAPTER_PLAYER_ID,
});

const PLAYER_INPUT = Object.freeze({
  source: "player_text" as const,
  inputId: "player_input_adapter_process_1",
  text: "你看到什么了？",
  locale: "zh-CN",
  timestampMs: 1_790_000_000_000,
});

function testEnvironment(): Readonly<Record<string, string>> {
  return process.platform === "win32" && process.env.SystemRoot !== undefined
    ? { SystemRoot: process.env.SystemRoot }
    : {};
}

function baseOptions(mode: string, overrides: Partial<GameAdapterProcessOptions> = {}): GameAdapterProcessOptions {
  return {
    command: process.execPath,
    args: [FIXTURE, mode],
    cwd: process.cwd(),
    environment: testEnvironment(),
    expectedAdapterId: FAKE_ADAPTER_ID,
    expectedSession: EXPECTED_SESSION,
    handshakeTimeoutMs: mode === "silent" ? 150 : 8_000,
    shutdownTimeoutMs: 2000,
    ...overrides,
  };
}

function recorderSink(): {
  readonly sink: GameAdapterObservationSink;
  readonly observations: WorldFact[];
  readonly disconnected: string[];
} {
  const observations: WorldFact[] = [];
  const disconnected: string[] = [];
  return {
    observations,
    disconnected,
    sink: {
      acceptAdapterObservation(admission, frame) {
        const fact = admission.admit(frame);
        observations.push(fact);
        return { accepted: true, fact };
      },
      acceptAdapterDisconnected(reasonCode) {
        disconnected.push(reasonCode);
      },
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("fixture_wait_timeout");
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

test("a real observation child performs hello/claim/bind and reaches the Host prompt through HostService", async () => {
  const pump = new CompanionEventPump();
  const batches: PendingBatch[] = [];
  const loop = {
    pump,
    hasQueuedPlayerDelivery: false,
    async flush() {
      await pump.flush({
        async deliver(batch) {
          batches.push(batch);
        },
      });
      return undefined;
    },
    async abortAndClear() {
      pump.clear();
    },
    notePlayerSteer() {},
    async steer() {},
  };
  const events = {
    onFact() {
      return () => undefined;
    },
    onLifecycle() {
      return () => undefined;
    },
  };
  const service = new CompanionHostService(loop as never, events as never);
  let bridge: GameAdapterProcessHost | undefined;
  try {
    pump.enqueuePlayerInput(PLAYER_INPUT);
    bridge = await service.launchGameAdapterProcess(baseOptions("observation"));
    assert.equal(bridge.sessionId, bridge.admission?.boundSessionId);
    assert.match(bridge.sessionId, /^ses_[0-9a-f-]+$/u);
    await waitFor(() => batches.length > 0);
    const batch = batches[0];
    assert.ok(batch !== undefined);
    assert.ok(
      batch.text.includes('<<<ADAPTER OBSERVATION world event: event-a {"cells":["event-a"]} ADAPTER OBSERVATION>>>'),
      `the real child observation did not reach the Host prompt: ${batch.text}`,
    );
    const observationFact = batch.facts.find((fact) => fact.semanticKind === "adapter_observation");
    assert.ok(observationFact !== undefined);
    assert.deepEqual(observationFact.payload.data, { cells: ["event-a"] });
    assert.equal(bridge.acceptedObservations, 1);
    assert.equal(bridge.refusedObservations, 0);
    assert.equal(bridge.failure, undefined);
  } finally {
    service.close();
    if (bridge !== undefined) await bridge.closed;
  }
});

test("HostService refuses adapter observations after the Host is closed", () => {
  const pump = new CompanionEventPump();
  const events = {
    onFact() {
      return () => undefined;
    },
    onLifecycle() {
      return () => undefined;
    },
  };
  const service = new CompanionHostService(
    { pump, async flush() {}, async abortAndClear() {}, notePlayerSteer() {}, async steer() {} } as never,
    events as never,
  );
  service.close();
  assert.deepEqual(service.acceptAdapterObservation({} as GameAdapterObservationAdmission, {}), {
    accepted: false,
    reasonCode: "host_closed",
  });
});

test("bridge fails closed when an observation payload violates the declared result schema", async () => {
  const recorder = recorderSink();
  const bridge = await GameAdapterProcessHost.launch({ ...baseOptions("invalid_data"), sink: recorder.sink });
  await bridge.closed;
  assert.equal(bridge.failure?.code, "adapter_observation_rejected");
  assert.equal(bridge.acceptedObservations, 0);
  assert.equal(bridge.phase, "closed");
  assert.deepEqual(recorder.disconnected, ["adapter_observation_rejected"]);
});

test("bridge fails closed on duplicate observation sequence after accepting the first", async () => {
  const recorder = recorderSink();
  const bridge = await GameAdapterProcessHost.launch({ ...baseOptions("duplicate_seq"), sink: recorder.sink });
  await bridge.closed;
  assert.equal(bridge.failure?.code, "adapter_observation_rejected");
  assert.equal(bridge.acceptedObservations, 1);
  assert.equal(recorder.observations.length, 1);
  assert.deepEqual(recorder.disconnected, ["adapter_observation_rejected"]);
});

for (const [mode, expectedCode] of [
  ["wrong_direction", "adapter_frame_wrong_direction"],
  ["oversized", "adapter_frame_too_large"],
  ["bad_json", "adapter_frame_invalid_json"],
  ["error_frame", "adapter_error"],
] as const) {
  test(`bridge fails closed after bind on ${mode}`, async () => {
    const recorder = recorderSink();
    const bridge = await GameAdapterProcessHost.launch({ ...baseOptions(mode), sink: recorder.sink });
    await bridge.closed;
    assert.equal(bridge.failure?.code, expectedCode);
    assert.equal(bridge.acceptedObservations, 0);
    assert.equal(bridge.phase, "closed");
    assert.deepEqual(recorder.disconnected, [expectedCode]);
  });
}

for (const [mode, expectedCode] of [
  ["wrong_adapter", "adapter_hello_identity_mismatch"],
  ["capability_missing", "adapter_capability_missing"],
  ["bad_claim", "adapter_claim_tuple_mismatch"],
  ["silent", "adapter_handshake_timeout"],
  ["early_exit", "adapter_process_exited"],
] as const) {
  test(`bridge refuses handshake on ${mode}`, async () => {
    const recorder = recorderSink();
    await assert.rejects(
      GameAdapterProcessHost.launch({ ...baseOptions(mode), sink: recorder.sink }),
      new RegExp(`game_adapter_process_failed:${expectedCode}`, "u"),
    );
  });
}

test("HostService does not contain the integration when adapter observation admission overflows", () => {
  let disconnected = 0;
  let cleared = 0;
  const events = {
    onFact() {
      return () => undefined;
    },
    onLifecycle() {
      return () => undefined;
    },
  };
  const service = new CompanionHostService(
    {
      pump: {
        pendingCount: 0,
        admitAdapterObservation() {
          throw new Error("event_pump_event_overflow");
        },
        clear() {
          cleared += 1;
        },
      },
      async flush() {},
      async abortAndClear() {},
      notePlayerSteer() {},
      async steer() {},
    } as never,
    events as never,
    () => {
      disconnected += 1;
    },
  );
  try {
    assert.deepEqual(service.acceptAdapterObservation({} as GameAdapterObservationAdmission, {}), {
      accepted: false,
      reasonCode: "event_pump_overflow",
    });
    assert.equal(disconnected, 0);
    assert.equal(cleared, 0);
  } finally {
    service.close();
  }
});

test("passive adapter observations do not open a turn by themselves", async () => {
  const pump = new CompanionEventPump();
  pump.enqueueFact(observationFact(1), FACT_PRODUCER.adapterObservation);
  assert.equal(pump.hasPendingDelivery, false, "a passive adapter observation must not open a turn");
  const empty: PendingBatch[] = [];
  await pump.flush({
    async deliver(batch) {
      empty.push(batch);
    },
  });
  assert.equal(empty.length, 0, "nothing woke for the observation alone");
  pump.enqueuePlayerInput(PLAYER_INPUT);
  const batches: PendingBatch[] = [];
  await pump.flush({
    async deliver(batch) {
      batches.push(batch);
    },
  });
  assert.equal(batches.length, 1);
  assert.ok(batches[0]?.facts.some((entry) => entry.eventId === "obs_1"));
});

test("a full world-fact window sheds the oldest adapter observation and counts it", async () => {
  const pump = new CompanionEventPump();
  for (let seq = 1; seq <= 32; seq += 1) pump.enqueueFact(observationFact(seq), FACT_PRODUCER.adapterObservation);
  pump.enqueueFact(worldFact(1, "day_started"), FACT_PRODUCER.adapterIngress);
  pump.enqueueFact(observationFact(33), FACT_PRODUCER.adapterObservation);
  assert.equal(pump.droppedFacts, 2);
  assert.equal(pump.droppedAdapterObservations, 2);
  pump.enqueuePlayerInput(PLAYER_INPUT);
  const batches: PendingBatch[] = [];
  await pump.flush({
    async deliver(batch) {
      batches.push(batch);
    },
  });
  const ids = batches[0]?.facts.map((entry) => entry.eventId);
  assert.ok(ids?.includes("world_day_started_1"), "a salient world fact survives an observation flood");
  assert.ok(!ids?.includes("obs_1"), "the oldest adapter observation is the one shed");
  assert.ok(!ids?.includes("obs_2"), "the next observation follows in FIFO order");
  assert.ok(ids?.includes("obs_33"));
});

test("an adapter observation cannot crowd out a full window of other world facts", () => {
  const pump = new CompanionEventPump();
  for (let seq = 1; seq <= 32; seq += 1) pump.enqueueFact(worldFact(seq, "day_started"), FACT_PRODUCER.adapterIngress);
  pump.enqueueFact(observationFact(1), FACT_PRODUCER.adapterObservation);
  assert.equal(pump.droppedFacts, 1);
  assert.equal(pump.droppedAdapterObservations, 1);
});

function worldFact(seq: number, semanticKind: string): WorldFact {
  return {
    source: FAKE_ADAPTER_ID,
    kind: "world_fact",
    eventId: `world_${semanticKind}_${String(seq)}`,
    correlationId: `world_${semanticKind}_${String(seq)}`,
    revision: seq,
    semanticKind,
    payload: { seq },
  };
}

function observationFact(seq: number): WorldFact {
  return {
    source: FAKE_ADAPTER_ID,
    kind: "world_fact",
    eventId: `obs_${String(seq)}`,
    correlationId: `obs_${String(seq)}`,
    revision: seq,
    semanticKind: ADAPTER_OBSERVATION_SEMANTIC_KIND,
    payload: { seq },
  };
}

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CompanionEventPump, FACT_PRODUCER, type PendingBatch, type WorldFact } from "../event-pump.js";
import {
  FAKE_ADAPTER_ACTIONS,
  FAKE_ADAPTER_CAPABILITIES,
  FAKE_ADAPTER_CATALOG_LIMITS,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_OBSERVATION_KINDS,
  FAKE_ADAPTER_PLAYER_ID,
  FAKE_ADAPTER_SAVE_ID,
  FAKE_ADAPTER_WORLD_ID,
  PROBE_ACTION_IDS,
  PROBE_OBSERVATION_KIND,
  PROBE_RESOLVED_TARGET,
  type SideEffectRecord,
} from "../game-adapter-contract/adapter-conformance-fixture.js";
import { GAME_ADAPTER_PROTOCOL } from "../game-adapter-contract/contract.js";
import { CompanionHostService } from "../host-service.js";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import { resolveWindowsPowerShell } from "../windows-powershell-executable.js";
import { prepareWindowsPlayerLaunchedAiClientJobAssembly } from "../windows-player-launched-ai-client-job-assembly.js";
import {
  type GameAdapterObservationSink,
  GameAdapterProcessHost,
  type GameAdapterProcessOptions,
} from "./adapter-process.js";
import { ADAPTER_OBSERVATION_SEMANTIC_KIND, type GameAdapterObservationAdmission } from "./observation-admission.js";

const FIXTURE = fileURLToPath(new URL("./observation-adapter.fixture-worker.test-support.js", import.meta.url));
const FAKE_ADAPTER_FIXTURE = fileURLToPath(
  new URL("../game-adapter-contract/fake-adapter.fixture-worker.test-support.js", import.meta.url),
);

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
    handshakeTimeoutMs: mode === "silent" ? 150 : 20_000,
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

test("bridge negotiates a minimal session-only adapter without observation", async () => {
  const bridge = await GameAdapterProcessHost.launch({ ...baseOptions("session_only"), sink: recorderSink().sink });
  try {
    await waitFor(() => bridge.phase === "ready");
    assert.deepEqual(bridge.negotiatedCapabilities, ["session"]);
    assert.equal(bridge.acceptedObservations, 0);
    assert.equal(bridge.failure, undefined);
  } finally {
    await bridge.close();
  }
});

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

async function readSideEffects(journalPath: string): Promise<readonly SideEffectRecord[]> {
  const text = await readFile(journalPath, "utf8");
  return text
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as SideEffectRecord);
}

type FakeAdapterHarness = Readonly<{
  bridge: GameAdapterProcessHost;
  journalPath: string;
  close: () => Promise<void>;
}>;

async function launchFakeAdapter(overrides: Partial<GameAdapterProcessOptions> = {}): Promise<FakeAdapterHarness> {
  const root = await canonicalTestRoot("gamebuddy-adapter-process-fake-");
  const journalPath = join(root, "side-effects.jsonl");
  await writeFile(journalPath, "", "utf8");
  const recorder = recorderSink();
  let bridge: GameAdapterProcessHost | undefined;
  try {
    bridge = await GameAdapterProcessHost.launch({
      ...baseOptions("fake", {
        command: process.execPath,
        args: [FAKE_ADAPTER_FIXTURE, journalPath],
        ...overrides,
      }),
      sink: recorder.sink,
    });
    const launched = bridge;
    await waitFor(() => launched.catalogRevision !== undefined || launched.phase === "closed", 5000);
    if (launched.catalogRevision === undefined) {
      throw new Error(`fake_adapter_catalog_missing:${launched.failure?.code ?? launched.phase}`);
    }
    return {
      bridge: launched,
      journalPath,
      async close() {
        await launched.close().catch(() => undefined);
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (bridge !== undefined) await bridge.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

type RawAdapterBehavior =
  | "none"
  | "action_catalog_revision_mismatch"
  | "observation_result_queryId_mismatch"
  | "delayed_observation"
  | "speech_delivered_deliveryId_mismatch"
  | "stop_settled_stopEpoch_mismatch"
  | "ignore_stdin_close";

function rawAdapterScript(
  input: Readonly<{
    catalogs?: readonly unknown[];
    behavior?: RawAdapterBehavior;
    capabilities?: unknown;
    shutdownMarkerPath?: string;
  }>,
): string {
  return `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const catalogs = ${JSON.stringify(input.catalogs ?? [])};
const shutdownMarkerPath = ${JSON.stringify(input.shutdownMarkerPath ?? null)};
const behavior = ${JSON.stringify(input.behavior ?? "none")};
const capabilities = ${JSON.stringify(input.capabilities ?? FAKE_ADAPTER_CAPABILITIES)};
const protocol = ${JSON.stringify(GAME_ADAPTER_PROTOCOL)};
const helloRequestId = "evt_hello_1";
const claimRequestId = "evt_claim_1";
function write(frame) {
  process.stdout.write(JSON.stringify(frame) + "\\n");
}
function materialize(value, sessionId) {
  if (Array.isArray(value)) return value.map((entry) => materialize(entry, sessionId));
  if (value !== null && typeof value === "object") {
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = entry === "__SESSION__" ? sessionId : materialize(entry, sessionId);
    }
    return result;
  }
  return value;
}
write({
  protocol,
  type: "hello",
  requestId: helloRequestId,
  payload: {
    adapterId: ${JSON.stringify(FAKE_ADAPTER_ID)},
    adapterVersion: "0.1.0",
    protocolVersion: 1,
    capabilities,
    observationKinds: ${JSON.stringify(FAKE_ADAPTER_OBSERVATION_KINDS)},
  },
});
createInterface({ input: process.stdin }).on("line", (line) => {
  let frame;
  try { frame = JSON.parse(line); } catch { return; }
  if (frame.type === "welcome" && frame.replyTo === helloRequestId) {
    write({
      protocol,
      type: "session.claim",
      requestId: claimRequestId,
      payload: {
        integrationId: ${JSON.stringify(FAKE_ADAPTER_ID)},
        saveId: ${JSON.stringify(FAKE_ADAPTER_SAVE_ID)},
        worldId: ${JSON.stringify(FAKE_ADAPTER_WORLD_ID)},
        playerId: ${JSON.stringify(FAKE_ADAPTER_PLAYER_ID)},
        gameVersion: "1.0.0",
        modVersion: "0.1.0",
      },
    });
    return;
  }
  if (frame.type === "session.bind" && frame.replyTo === claimRequestId) {
    for (const entry of catalogs) write(materialize(entry, frame.payload.sessionId));
    return;
  }
  if (frame.type === "action.execute" && behavior === "action_catalog_revision_mismatch") {
    write({
      protocol,
      type: "action.receipt",
      requestId: "evt_mismatch_action",
      replyTo: frame.requestId,
      payload: {
        actionId: frame.payload.actionId,
        actionVersion: frame.payload.actionVersion,
        catalogRevision: frame.payload.catalogRevision + 1,
        actionIdempotencyKey: frame.payload.actionIdempotencyKey,
        ...(frame.payload.programContext === undefined ? {} : { programContext: frame.payload.programContext }),
        status: "succeeded",
        worldRevision: 1,
      },
    });
    return;
  }
  if (frame.type === "observation.query" && behavior === "delayed_observation") {
    setTimeout(() => {
      write({
        protocol,
        type: "observation.result",
        requestId: "evt_delayed_" + frame.requestId,
        replyTo: frame.requestId,
        payload: {
          queryId: frame.payload.queryId,
          kind: frame.payload.kind,
          worldRevision: 10,
          observedAt: "2026-12-20T00:00:00Z",
          data: { cells: ["a1"] },
        },
      });
    }, 150);
    return;
  }
  if (frame.type === "observation.query" && behavior === "observation_result_queryId_mismatch") {
    write({
      protocol,
      type: "observation.result",
      requestId: "evt_mismatch_query",
      replyTo: frame.requestId,
      payload: {
        queryId: "wrong_query",
        kind: frame.payload.kind,
        worldRevision: 10,
        observedAt: "2026-12-20T00:00:00Z",
        data: { cells: ["a1"] },
      },
    });
    return;
  }
  if (frame.type === "speech.deliver" && behavior === "speech_delivered_deliveryId_mismatch") {
    write({
      protocol,
      type: "speech.delivered",
      requestId: "evt_mismatch_speech",
      replyTo: frame.requestId,
      payload: { deliveryId: "wrong_delivery", status: "delivered", deliveredChars: 1 },
    });
    return;
  }
  if (frame.type === "session.stop" && behavior === "stop_settled_stopEpoch_mismatch") {
    write({
      protocol,
      type: "stop.settled",
      requestId: "evt_mismatch_stop",
      replyTo: frame.requestId,
      payload: { stopEpoch: frame.payload.stopEpoch + 1, status: "cancelled" },
    });
    return;
  }
  if (
    frame.type === "action.execute" ||
    frame.type === "observation.query" ||
    frame.type === "speech.deliver" ||
    frame.type === "session.stop"
  ) {
    write({
      protocol,
      type: "error",
      requestId: "evt_error_" + frame.requestId,
      replyTo: frame.requestId,
      payload: { code: "unsupported_request", detail: "raw adapter fixture has no behavior for " + frame.type },
    });
  }
});
process.stdin.resume();
if (shutdownMarkerPath !== null) {
  process.stdin.on("end", () => {
    writeFileSync(shutdownMarkerPath, "stdin_closed", "utf8");
    process.exit(0);
  });
}
if (behavior === "ignore_stdin_close") {
  setInterval(() => {}, 1000);
}
`;
}

async function launchRawAdapter(
  input: Readonly<{
    catalogs?: readonly unknown[];
    behavior?: RawAdapterBehavior;
    capabilities?: unknown;
    shutdownMarkerPath?: string;
    options?: Partial<GameAdapterProcessOptions>;
  }>,
): Promise<Readonly<{ bridge: GameAdapterProcessHost; close: () => Promise<void> }>> {
  const root = await canonicalTestRoot("gamebuddy-adapter-process-raw-");
  const scriptPath = join(root, "adapter.mjs");
  await writeFile(scriptPath, rawAdapterScript(input), "utf8");
  const recorder = recorderSink();
  let bridge: GameAdapterProcessHost | undefined;
  try {
    bridge = await GameAdapterProcessHost.launch({
      ...baseOptions("raw", input.options),
      command: process.execPath,
      args: [scriptPath],
      sink: recorder.sink,
    });
    const launched = bridge;
    return {
      bridge: launched,
      async close() {
        await launched.close().catch(() => undefined);
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (bridge !== undefined) await bridge.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

function actionDescriptor(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: PROBE_ACTION_IDS.move,
    version: 1,
    title: "Move actor",
    description: "Records one bounded world side effect.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["to"],
      properties: { to: { type: "string", minLength: 1, maxLength: 64 } },
    },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      properties: { to: { type: "string" } },
    },
    policyTags: ["world_mutation"],
    ...overrides,
  };
}

function catalogFrame(
  revision: number,
  overrides: Readonly<{
    sessionId?: string;
    seq?: number;
    actions?: readonly unknown[];
    limits?: unknown;
  }> = {},
): Record<string, unknown> {
  return {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "catalog.publish",
    requestId: `evt_catalog_${String(revision)}_${String(overrides.seq ?? revision)}`,
    sessionId: overrides.sessionId ?? "__SESSION__",
    seq: overrides.seq ?? revision,
    payload: {
      catalogRevision: revision,
      actions: overrides.actions ?? FAKE_ADAPTER_ACTIONS,
      limits: overrides.limits ?? FAKE_ADAPTER_CATALOG_LIMITS,
    },
  };
}

test("external adapter catalog getters expose published actions/limits and executeAction correlates the receipt", async () => {
  const fake = await launchFakeAdapter();
  try {
    const { bridge } = fake;
    assert.equal(bridge.catalogRevision, 1);
    assert.ok(bridge.catalog !== undefined);
    assert.equal(bridge.catalog.revision, 1);
    assert.deepEqual(bridge.catalog.actions, FAKE_ADAPTER_ACTIONS);
    assert.deepEqual(bridge.catalog.limits, FAKE_ADAPTER_CATALOG_LIMITS);

    const receipt = await bridge.executeAction({
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      arguments: { to: "north_tile" },
      actionIdempotencyKey: "act_move_1",
      programContext: { programId: "program-1", nodeId: "node-1" },
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(receipt.status, "succeeded");
    assert.equal(receipt.actionId, PROBE_ACTION_IDS.move);
    assert.equal(receipt.actionVersion, 1);
    assert.equal(receipt.catalogRevision, 1);
    assert.equal(receipt.actionIdempotencyKey, "act_move_1");
    assert.deepEqual(receipt.programContext, { programId: "program-1", nodeId: "node-1" });
    assert.deepEqual(receipt.result, { to: "north_tile" });
    const effects = await readSideEffects(fake.journalPath);
    assert.equal(effects.length, 1);
    assert.equal(effects[0]?.actionId, PROBE_ACTION_IDS.move);

    await assert.rejects(
      bridge.executeAction({
        actionId: "probe_unknown",
        actionVersion: 1,
        arguments: {},
        actionIdempotencyKey: "act_unknown_action",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      /game_adapter_action_not_declared:probe_unknown@1/u,
    );
    await assert.rejects(
      bridge.executeAction({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 2,
        arguments: { to: "wrong_version" },
        actionIdempotencyKey: "act_wrong_version",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      /game_adapter_action_not_declared:probe_move@2/u,
    );
    assert.equal(bridge.failure, undefined);
    assert.equal(bridge.phase, "ready");
    assert.equal((await readSideEffects(fake.journalPath)).length, 1);
  } finally {
    await fake.close();
  }
});

test("executeAction pins its scheduled catalogRevision across an adapter catalog republish", async () => {
  const fake = await launchFakeAdapter();
  try {
    const receipt = await fake.bridge.executeAction({
      actionId: PROBE_ACTION_IDS.republish,
      actionVersion: 1,
      arguments: {},
      actionIdempotencyKey: "act_republish_1",
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(receipt.status, "succeeded");
    assert.equal(receipt.catalogRevision, 1);
    assert.deepEqual(receipt.result, { catalogRevision: 2 });
    assert.equal(fake.bridge.catalogRevision, 2);
    assert.equal(fake.bridge.catalog?.revision, 2);
    const fresh = await fake.bridge.executeAction({
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      arguments: { to: "fresh_catalog" },
      actionIdempotencyKey: "act_after_republish",
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(fresh.catalogRevision, 2);
    assert.equal(fresh.status, "succeeded");
  } finally {
    await fake.close();
  }
});

test("queryObservation correlates observation.result queryId and kind", async () => {
  const fake = await launchFakeAdapter();
  try {
    const result = await fake.bridge.queryObservation({
      queryId: "query_1",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 2 },
    });
    assert.equal(result.queryId, "query_1");
    assert.equal(result.kind, PROBE_OBSERVATION_KIND);
    assert.deepEqual(result.data, { cells: ["a1", "a2"] });
    assert.equal(result.hasMore, true);
    assert.equal(result.nextCursor, "cursor_2");
    const second = await fake.bridge.queryObservation({
      queryId: "query_2",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 4 },
      cursor: "cursor_2",
      minWorldRevision: 10,
    });
    assert.equal(second.queryId, "query_2");
    assert.deepEqual(second.data, { cells: ["c1", "c2", "c3"] });
    assert.equal(second.hasMore, false);
  } finally {
    await fake.close();
  }
});

test("deliverSpeech correlates speech.delivered for delivered and refused speech", async () => {
  const fake = await launchFakeAdapter();
  try {
    const delivered = await fake.bridge.deliverSpeech({
      deliveryId: "speech_1",
      text: "hello",
      locale: "en-US",
    });
    assert.equal(delivered.deliveryId, "speech_1");
    assert.equal(delivered.status, "delivered");
    assert.equal(delivered.deliveredChars, 5);
    const refused = await fake.bridge.deliverSpeech({ deliveryId: "speech_2", text: "[refuse] not now" });
    assert.equal(refused.deliveryId, "speech_2");
    assert.equal(refused.status, "refused");
    assert.equal(refused.reasonCode, "speech_refused_by_game");
  } finally {
    await fake.close();
  }
});

test("request-scoped remote error rejects only that request and leaves the bridge ready", async () => {
  const fake = await launchFakeAdapter();
  try {
    await assert.rejects(
      fake.bridge.queryObservation({
        queryId: "query_stale",
        kind: PROBE_OBSERVATION_KIND,
        parameters: { limit: 2 },
        minWorldRevision: 999,
      }),
      /game_adapter_request_failed:stale_observation:/u,
    );
    assert.equal(fake.bridge.failure, undefined);
    assert.equal(fake.bridge.phase, "ready");
    const result = await fake.bridge.queryObservation({
      queryId: "query_fresh",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 1 },
      minWorldRevision: 10,
    });
    assert.equal(result.queryId, "query_fresh");
    assert.deepEqual(result.data, { cells: ["a1"] });
    assert.equal(fake.bridge.phase, "ready");
  } finally {
    await fake.close();
  }
});

for (const actionId of [PROBE_ACTION_IDS.stall, PROBE_ACTION_IDS.lateReceipt] as const) {
  test(`stopSession coordinates a pending ${actionId} action and settles both requests`, async () => {
    const fake = await launchFakeAdapter();
    try {
      const actionPromise = fake.bridge.executeAction({
        actionId,
        actionVersion: 1,
        arguments: {},
        actionIdempotencyKey: `act_stop_${actionId}`,
        deadlineMs: 2_000,
        stopEpoch: 3,
      });
      const stopPromise = fake.bridge.stopSession({ stopEpoch: 3, reason: "stop_pending_action" });
      const [receipt, settled] = await Promise.all([actionPromise, stopPromise]);
      assert.equal(receipt.status, "cancelled");
      assert.equal(receipt.code, "stopped_before_effect");
      assert.equal(receipt.actionId, actionId);
      assert.equal(receipt.catalogRevision, 1);
      assert.equal(settled.stopEpoch, 3);
      assert.equal(settled.status, "cancelled");
      assert.equal((await readSideEffects(fake.journalPath)).length, 0);
      assert.equal(fake.bridge.failure, undefined);
      assert.equal(fake.bridge.phase, "ready");
    } finally {
      await fake.close();
    }
  });
}

test("bridge launch rejects a non-positive or non-integer requestTimeoutMs", async () => {
  const recorder = recorderSink();
  for (const requestTimeoutMs of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(
      GameAdapterProcessHost.launch({
        ...baseOptions("observation", { requestTimeoutMs }),
        sink: recorder.sink,
      }),
      /game_adapter_process_timeout_invalid/u,
    );
  }
});

test("requestTimeoutMs rejects a stalled request and keeps the bridge usable", async () => {
  const fake = await launchFakeAdapter({ requestTimeoutMs: 400 });
  try {
    await assert.rejects(
      fake.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.stall,
        actionVersion: 1,
        arguments: {},
        actionIdempotencyKey: "act_timeout_stall",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      /game_adapter_request_timeout:action\.execute:host_/u,
    );
    assert.equal(fake.bridge.failure, undefined);
    assert.equal(fake.bridge.phase, "ready");
    const delivered = await fake.bridge.deliverSpeech({ deliveryId: "speech_after_timeout", text: "still here" });
    assert.equal(delivered.status, "delivered");
  } finally {
    await fake.close();
  }
});

test("a late response for a timed-out request is unmatched and fails the bridge closed", async () => {
  const fake = await launchFakeAdapter({ requestTimeoutMs: 400 });
  try {
    await assert.rejects(
      fake.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.stall,
        actionVersion: 1,
        arguments: {},
        actionIdempotencyKey: "act_timeout_then_late",
        deadlineMs: 2_000,
        stopEpoch: 1,
      }),
      /game_adapter_request_timeout:action\.execute:/u,
    );
    const stopRejection = assert.rejects(
      fake.bridge.stopSession({ stopEpoch: 1, reason: "late_receipt_after_timeout" }),
      /game_adapter_process_failed:adapter_unexpected_frame/u,
    );
    await stopRejection;
    await fake.bridge.closed;
    assert.equal(fake.bridge.failure?.code, "adapter_unexpected_frame");
    assert.equal(fake.bridge.phase, "closed");
  } finally {
    await fake.close();
  }
});

test("close delivers session.stop and a bounded graceful stdin-close window before containment kill", async () => {
  const root = await canonicalTestRoot("gamebuddy-adapter-process-graceful-");
  const markerPath = join(root, "shutdown.marker");
  let raw: Awaited<ReturnType<typeof launchRawAdapter>> | undefined;
  try {
    raw = await launchRawAdapter({
      catalogs: [catalogFrame(1)],
      shutdownMarkerPath: markerPath,
      options: { shutdownTimeoutMs: 1_000 },
    });
    await waitFor(() => raw?.bridge.catalogRevision !== undefined);
    const bridge = raw.bridge;
    await bridge.close("graceful_test");
    assert.equal(bridge.phase, "closed");
    assert.equal(await readFile(markerPath, "utf8"), "stdin_closed");
  } finally {
    await raw?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("close waits the bounded grace period for an unresponsive adapter before force containment kill", async () => {
  const raw = await launchRawAdapter({
    catalogs: [catalogFrame(1)],
    behavior: "ignore_stdin_close",
    options: { shutdownTimeoutMs: 300 },
  });
  try {
    await waitFor(() => raw.bridge.catalogRevision !== undefined);
    const started = Date.now();
    await raw.bridge.close("force_after_grace");
    const elapsed = Date.now() - started;
    assert.equal(raw.bridge.phase, "closed");
    assert.ok(elapsed >= 200, `close should wait the grace window before kill; elapsed=${String(elapsed)}ms`);
    assert.ok(elapsed < 1_500, `close should stay bounded; elapsed=${String(elapsed)}ms`);
  } finally {
    await raw.close();
  }
});

test("Windows stdio helper waits on the process handle for a fast-exiting child", async () => {
  const powershell = resolveWindowsPowerShell();
  if (process.platform !== "win32") {
    assert.equal(powershell, undefined);
    return;
  }
  assert.ok(powershell !== undefined);
  const helper = fileURLToPath(new URL("../../resources/windows-player-launched-ai-client-job.ps1", import.meta.url));
  const jobAssembly = prepareWindowsPlayerLaunchedAiClientJobAssembly(helper);
  const child = spawn(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      helper,
      "-JobAssemblyPath",
      jobAssembly,
    ],
    { cwd: process.cwd(), env: { ...process.env }, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  const spec = JSON.stringify({
    executable: process.execPath,
    args: ["-e", "process.exit(0)"],
    cwd: process.cwd(),
    environment: testEnvironment(),
    stdio: true,
  });
  child.stdin.write(`${spec}\n`);
  child.stdin.end();
  const result = await Promise.race([
    new Promise<{ code: number | null; stderr: string }>((resolve) => {
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("close", (code) => resolve({ code, stderr }));
    }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("stdio_helper_wait_timeout")), 5_000)),
  ]);
  assert.equal(result.code, 0, `stdio helper stderr: ${result.stderr}`);
  assert.equal(result.stderr.includes("stdio_helper_failed"), false, result.stderr);
});

test("close rejects pending requests with the named close error", async () => {
  const fake = await launchFakeAdapter();
  try {
    const pending = assert.rejects(
      fake.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.stall,
        actionVersion: 1,
        arguments: {},
        actionIdempotencyKey: "act_close_pending",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      /game_adapter_process_closed:test_close/u,
    );
    await fake.bridge.close("test_close");
    await pending;
    assert.equal(fake.bridge.phase, "closed");
  } finally {
    await fake.close();
  }
});

const capabilityNotNegotiatedCases: readonly Readonly<{
  name: string;
  capabilities: Readonly<Record<string, number>>;
  call: (bridge: GameAdapterProcessHost) => Promise<unknown>;
  expectedError: string;
}>[] = [
  {
    name: "action",
    capabilities: { session: 1, observation: 1, speech: 1 },
    call: (bridge) =>
      bridge.executeAction({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "north_tile" },
        actionIdempotencyKey: "act_capability_missing_action",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
    expectedError: "game_adapter_capability_not_negotiated:action",
  },
  {
    name: "speech",
    capabilities: { session: 1, observation: 1, action: 1 },
    call: (bridge) => bridge.deliverSpeech({ deliveryId: "speech_capability_missing", text: "hello" }),
    expectedError: "game_adapter_capability_not_negotiated:speech",
  },
];

for (const scenario of capabilityNotNegotiatedCases) {
  test(`bridge rejects ${scenario.name} locally when that capability was not negotiated`, async () => {
    const raw = await launchRawAdapter({
      capabilities: scenario.capabilities,
      catalogs: [catalogFrame(1)],
    });
    try {
      await waitFor(() => raw.bridge.catalogRevision !== undefined);
      await assert.rejects(scenario.call(raw.bridge), (error: unknown) => {
        assert.equal(error instanceof Error ? error.message : String(error), scenario.expectedError);
        return true;
      });
      assert.equal(raw.bridge.failure, undefined);
      assert.equal(raw.bridge.phase, "ready");
    } finally {
      await raw.close();
    }
  });
}

test("executeAction rejects malformed arguments locally and lets resolvedAtExecution omission through", async () => {
  const fake = await launchFakeAdapter();
  try {
    const invalidArgumentCases = [
      { arguments: {}, detail: "$.to:adapter_data_required_missing" },
      { arguments: { to: 7 }, detail: "$.to:adapter_data_type_mismatch" },
      { arguments: { to: "north_tile", extra: true }, detail: "$.extra:adapter_data_additional_property" },
    ];
    for (const [index, scenario] of invalidArgumentCases.entries()) {
      await assert.rejects(
        fake.bridge.executeAction({
          actionId: PROBE_ACTION_IDS.move,
          actionVersion: 1,
          arguments: scenario.arguments,
          actionIdempotencyKey: `act_invalid_arguments_${String(index)}`,
          deadlineMs: 2_000,
          stopEpoch: 0,
        }),
        (error: unknown) => {
          assert.equal(
            error instanceof Error ? error.message : String(error),
            `game_adapter_action_arguments_invalid:${scenario.detail}`,
          );
          return true;
        },
      );
      assert.equal(fake.bridge.failure, undefined);
      assert.equal(fake.bridge.phase, "ready");
      assert.equal((await readSideEffects(fake.journalPath)).length, 0);
    }

    const resolved = await fake.bridge.executeAction({
      actionId: PROBE_ACTION_IDS.resolve,
      actionVersion: 1,
      arguments: {},
      actionIdempotencyKey: "act_resolve_omitted_target",
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(resolved.status, "succeeded");
    assert.deepEqual(resolved.resolvedArguments, { target: PROBE_RESOLVED_TARGET });
    assert.equal((await readSideEffects(fake.journalPath)).length, 1);

    await assert.rejects(
      fake.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.resolve,
        actionVersion: 1,
        arguments: { target: 7 },
        actionIdempotencyKey: "act_resolve_invalid_target",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : String(error),
          "game_adapter_action_arguments_invalid:$.target:adapter_data_type_mismatch",
        );
        return true;
      },
    );
    assert.equal(fake.bridge.failure, undefined);
    assert.equal(fake.bridge.phase, "ready");
    assert.equal((await readSideEffects(fake.journalPath)).length, 1);
  } finally {
    await fake.close();
  }
});

test("executeAction rejects arguments over the published maxInputBytes locally and keeps the bridge ready", async () => {
  const raw = await launchRawAdapter({
    catalogs: [catalogFrame(1, { limits: { maxConcurrentActions: 1, maxInputBytes: 16 } })],
  });
  try {
    await waitFor(() => raw.bridge.catalogRevision !== undefined);
    const oversized = { to: "abcdefghijklmnopqrst" };
    const oversizedBytes = Buffer.byteLength(JSON.stringify(oversized), "utf8");
    assert.ok(oversizedBytes > 16);
    await assert.rejects(
      raw.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: oversized,
        actionIdempotencyKey: "act_oversized_arguments",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : String(error),
          `game_adapter_action_arguments_too_large:${String(oversizedBytes)}:16`,
        );
        return true;
      },
    );

    const multibyte = { to: "中文中文" };
    const multibyteJson = JSON.stringify(multibyte);
    const multibyteBytes = Buffer.byteLength(multibyteJson, "utf8");
    assert.equal(
      multibyteJson.length < multibyteBytes,
      true,
      "the fixture must measure code units differently from UTF-8 bytes",
    );
    assert.ok(multibyteBytes > 16);
    await assert.rejects(
      raw.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: multibyte,
        actionIdempotencyKey: "act_oversized_multibyte_arguments",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : String(error),
          `game_adapter_action_arguments_too_large:${String(multibyteBytes)}:16`,
        );
        return true;
      },
    );

    const exactLimit = { to: "1234567" };
    assert.equal(Buffer.byteLength(JSON.stringify(exactLimit), "utf8"), 16);
    await assert.rejects(
      raw.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: exactLimit,
        actionIdempotencyKey: "act_exact_limit_arguments",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      /game_adapter_request_failed:unsupported_request:/u,
    );
    assert.equal(raw.bridge.failure, undefined);
    assert.equal(raw.bridge.phase, "ready");
  } finally {
    await raw.close();
  }
});

test("queryObservation parameters and deliverSpeech text are bounded by the published maxInputBytes", async () => {
  const raw = await launchRawAdapter({
    catalogs: [catalogFrame(1, { limits: { maxConcurrentActions: 1, maxInputBytes: 16 } })],
  });
  try {
    await waitFor(() => raw.bridge.catalogRevision !== undefined);
    const parameters = { limit: 2, padding: "abcdefgh" };
    const parameterBytes = Buffer.byteLength(JSON.stringify(parameters), "utf8");
    assert.ok(parameterBytes > 16);
    await assert.rejects(
      raw.bridge.queryObservation({ queryId: "query_oversized_parameters", kind: PROBE_OBSERVATION_KIND, parameters }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : String(error),
          `game_adapter_observation_parameters_too_large:${String(parameterBytes)}:16`,
        );
        return true;
      },
    );
    const text = "abcdefghijklmnopq";
    assert.equal(Buffer.byteLength(text, "utf8"), 17);
    await assert.rejects(raw.bridge.deliverSpeech({ deliveryId: "speech_oversized_text", text }), (error: unknown) => {
      assert.equal(error instanceof Error ? error.message : String(error), "game_adapter_speech_too_large:17:16");
      return true;
    });
    assert.equal(raw.bridge.failure, undefined);
    assert.equal(raw.bridge.phase, "ready");
  } finally {
    await raw.close();
  }
});

test("executeAction enforces published maxConcurrentActions and releases the slot when the action settles", async () => {
  const fake = await launchFakeAdapter();
  try {
    const stalled = fake.bridge.executeAction({
      actionId: PROBE_ACTION_IDS.stall,
      actionVersion: 1,
      arguments: {},
      actionIdempotencyKey: "act_concurrency_stall",
      deadlineMs: 2_000,
      stopEpoch: 1,
    });
    await assert.rejects(
      fake.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "blocked_by_concurrency" },
        actionIdempotencyKey: "act_concurrency_blocked",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : String(error),
          "game_adapter_action_concurrency_exceeded:1",
        );
        return true;
      },
    );
    assert.equal(fake.bridge.failure, undefined);
    assert.equal(fake.bridge.phase, "ready");
    const [receipt, settled] = await Promise.all([
      stalled,
      fake.bridge.stopSession({ stopEpoch: 1, reason: "release_concurrency_slot" }),
    ]);
    assert.equal(receipt.status, "cancelled");
    assert.equal(settled.stopEpoch, 1);
    assert.equal((await readSideEffects(fake.journalPath)).length, 0);

    const accepted = await fake.bridge.executeAction({
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      arguments: { to: "after_concurrency_release" },
      actionIdempotencyKey: "act_concurrency_after_release",
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(accepted.status, "succeeded");
    const effects = await readSideEffects(fake.journalPath);
    assert.equal(effects.length, 1);
    assert.equal(effects[0]?.actionIdempotencyKey, "act_concurrency_after_release");
  } finally {
    await fake.close();
  }
});

test("a timed-out action releases its in-flight slot for the next action", async () => {
  const fake = await launchFakeAdapter({ requestTimeoutMs: 400 });
  try {
    await assert.rejects(
      fake.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.stall,
        actionVersion: 1,
        arguments: {},
        actionIdempotencyKey: "act_concurrency_timeout_stall",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      /game_adapter_request_timeout:action\.execute:/u,
    );
    const accepted = await fake.bridge.executeAction({
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      arguments: { to: "after_timeout_release" },
      actionIdempotencyKey: "act_concurrency_after_timeout",
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(accepted.status, "succeeded");
    assert.equal((await readSideEffects(fake.journalPath)).length, 1);
  } finally {
    await fake.close();
  }
});

test("bridge launch rejects a non-positive or non-integer maxPendingRequests", async () => {
  const recorder = recorderSink();
  for (const maxPendingRequests of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(
      GameAdapterProcessHost.launch({
        ...baseOptions("observation", { maxPendingRequests }),
        sink: recorder.sink,
      }),
      /game_adapter_process_max_pending_requests_invalid/u,
    );
  }
});

test("pending requests beyond maxPendingRequests reject locally without disturbing existing pending work", async () => {
  const raw = await launchRawAdapter({
    catalogs: [catalogFrame(1)],
    behavior: "delayed_observation",
    options: { maxPendingRequests: 1 },
  });
  try {
    await waitFor(() => raw.bridge.catalogRevision !== undefined);
    const first = raw.bridge.queryObservation({
      queryId: "query_pending_first",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 1 },
    });
    const expectOverload = (error: unknown): boolean => {
      assert.equal(
        error instanceof Error ? error.message : String(error),
        "game_adapter_overloaded:pending_requests:1:1",
      );
      return true;
    };
    await assert.rejects(
      raw.bridge.queryObservation({
        queryId: "query_pending_rejected",
        kind: PROBE_OBSERVATION_KIND,
        parameters: { limit: 1 },
      }),
      expectOverload,
    );
    await assert.rejects(
      raw.bridge.deliverSpeech({ deliveryId: "speech_pending_rejected", text: "hello" }),
      expectOverload,
    );
    await assert.rejects(raw.bridge.stopSession({ stopEpoch: 1, reason: "pending_rejected" }), expectOverload);
    await assert.rejects(
      raw.bridge.executeAction({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "pending_rejected" },
        actionIdempotencyKey: "act_pending_rejected",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
      expectOverload,
    );
    assert.equal(raw.bridge.failure, undefined);
    assert.equal(raw.bridge.phase, "ready");

    const firstResult = await first;
    assert.equal(firstResult.queryId, "query_pending_first");
    const afterDrain = await raw.bridge.queryObservation({
      queryId: "query_pending_after_drain",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 1 },
    });
    assert.equal(afterDrain.queryId, "query_pending_after_drain");
    assert.equal(raw.bridge.failure, undefined);
    assert.equal(raw.bridge.phase, "ready");
  } finally {
    await raw.close();
  }
});

test("the default pending-request bound rejects the sixty-fifth concurrent request", async () => {
  const raw = await launchRawAdapter({
    catalogs: [catalogFrame(1)],
    behavior: "delayed_observation",
  });
  try {
    await waitFor(() => raw.bridge.catalogRevision !== undefined);
    const pending: Promise<unknown>[] = [];
    for (let index = 0; index < 64; index += 1) {
      pending.push(
        raw.bridge.queryObservation({
          queryId: `query_default_pending_${String(index)}`,
          kind: PROBE_OBSERVATION_KIND,
          parameters: { limit: 1 },
        }),
      );
    }
    await assert.rejects(
      raw.bridge.queryObservation({
        queryId: "query_default_pending_65",
        kind: PROBE_OBSERVATION_KIND,
        parameters: { limit: 1 },
      }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : String(error),
          "game_adapter_overloaded:pending_requests:64:64",
        );
        return true;
      },
    );
    const results = await Promise.all(pending);
    assert.equal(results.length, pending.length);
    assert.equal(raw.bridge.failure, undefined);
    assert.equal(raw.bridge.phase, "ready");
  } finally {
    await raw.close();
  }
});

test("queryObservation rejects an undeclared observation kind locally and keeps the bridge ready", async () => {
  const fake = await launchFakeAdapter();
  try {
    await assert.rejects(
      fake.bridge.queryObservation({ queryId: "query_undeclared_kind", kind: "undeclared_kind", parameters: {} }),
      (error: unknown) => {
        assert.equal(
          error instanceof Error ? error.message : String(error),
          "game_adapter_observation_kind_undeclared:undeclared_kind",
        );
        return true;
      },
    );
    assert.equal(fake.bridge.failure, undefined);
    assert.equal(fake.bridge.phase, "ready");
    const result = await fake.bridge.queryObservation({
      queryId: "query_after_undeclared_kind",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 1 },
    });
    assert.equal(result.queryId, "query_after_undeclared_kind");
    assert.equal(fake.bridge.phase, "ready");
  } finally {
    await fake.close();
  }
});

const catalogRejectionCases: readonly Readonly<{
  name: string;
  catalogs: readonly Record<string, unknown>[];
  expectedDetail: RegExp;
}>[] = [
  {
    name: "a malformed action schema",
    catalogs: [
      catalogFrame(1, {
        actions: [
          actionDescriptor({
            inputSchema: { type: "object", additionalProperties: false, properties: {}, unsupportedKeyword: true },
          }),
        ],
      }),
    ],
    expectedDetail: /adapter_schema_key_not_supported/u,
  },
  {
    name: "duplicate action ids",
    catalogs: [catalogFrame(1, { actions: [actionDescriptor(), actionDescriptor()] })],
    expectedDetail: /adapter_action_id_duplicated/u,
  },
  {
    name: "a duplicate catalog seq",
    catalogs: [catalogFrame(1, { seq: 3 }), catalogFrame(2, { seq: 3 })],
    expectedDetail: /catalog_seq_not_increasing:3:3/u,
  },
  {
    name: "a lower catalog seq",
    catalogs: [catalogFrame(1, { seq: 5 }), catalogFrame(2, { seq: 4 })],
    expectedDetail: /catalog_seq_not_increasing:5:4/u,
  },
  {
    name: "a mismatched session id",
    catalogs: [catalogFrame(1, { sessionId: "ses_wrong_session" })],
    expectedDetail: /session_mismatch/u,
  },
  {
    name: "a duplicate catalog revision",
    catalogs: [catalogFrame(1), catalogFrame(1, { seq: 2 })],
    expectedDetail: /catalog_revision_not_increasing:1:1/u,
  },
  {
    name: "a lower catalog revision",
    catalogs: [catalogFrame(2, { seq: 1 }), catalogFrame(1, { seq: 2 })],
    expectedDetail: /catalog_revision_not_increasing:2:1/u,
  },
];

for (const scenario of catalogRejectionCases) {
  test(`bridge rejects catalog.publish with ${scenario.name}`, async () => {
    const raw = await launchRawAdapter({ catalogs: scenario.catalogs });
    try {
      await raw.bridge.closed;
      assert.equal(raw.bridge.failure?.code, "adapter_catalog_rejected");
      assert.match(raw.bridge.failure?.detail ?? "", scenario.expectedDetail);
      assert.equal(raw.bridge.phase, "closed");
      assert.equal(raw.bridge.admission, undefined);
    } finally {
      await raw.close();
    }
  });
}

const responseMismatchCases: readonly Readonly<{
  behavior: RawAdapterBehavior;
  catalogs?: readonly unknown[];
  request: (bridge: GameAdapterProcessHost) => Promise<unknown>;
  expectedDetail: RegExp;
}>[] = [
  {
    behavior: "action_catalog_revision_mismatch",
    catalogs: [catalogFrame(1)],
    request: (bridge) =>
      bridge.executeAction({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "north_tile" },
        actionIdempotencyKey: "act_mismatch_revision",
        deadlineMs: 2_000,
        stopEpoch: 0,
      }),
    expectedDetail: /action_receipt_catalogRevision_mismatch/u,
  },
  {
    behavior: "observation_result_queryId_mismatch",
    request: (bridge) =>
      bridge.queryObservation({ queryId: "query_1", kind: PROBE_OBSERVATION_KIND, parameters: { limit: 1 } }),
    expectedDetail: /observation_result_queryId_mismatch/u,
  },
  {
    behavior: "speech_delivered_deliveryId_mismatch",
    request: (bridge) => bridge.deliverSpeech({ deliveryId: "speech_1", text: "hello" }),
    expectedDetail: /speech_delivered_deliveryId_mismatch/u,
  },
  {
    behavior: "stop_settled_stopEpoch_mismatch",
    request: (bridge) => bridge.stopSession({ stopEpoch: 2, reason: "mismatch" }),
    expectedDetail: /stop_settled_stopEpoch_mismatch/u,
  },
];

for (const scenario of responseMismatchCases) {
  test(`bridge fails closed on a mismatched ${scenario.behavior} response`, async () => {
    const raw = await launchRawAdapter({
      ...(scenario.catalogs === undefined ? {} : { catalogs: scenario.catalogs }),
      behavior: scenario.behavior,
    });
    try {
      if (scenario.catalogs !== undefined) {
        await waitFor(() => raw.bridge.catalogRevision !== undefined);
      }
      await assert.rejects(scenario.request(raw.bridge), scenario.expectedDetail);
      await raw.bridge.closed;
      assert.equal(raw.bridge.failure?.code, "adapter_response_mismatch");
      assert.match(raw.bridge.failure?.detail ?? "", scenario.expectedDetail);
      assert.equal(raw.bridge.phase, "closed");
    } finally {
      await raw.close();
    }
  });
}

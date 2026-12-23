import assert from "node:assert/strict";
import test from "node:test";
import { CompanionEventPump } from "../event-pump.js";
import {
  FAKE_ADAPTER_CAPABILITIES,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_OBSERVATION_KINDS,
  FAKE_ADAPTER_SESSION_ID,
  FAKE_ADAPTER_VERSION,
  PROBE_OBSERVATION_KIND,
} from "../game-adapter-contract/adapter-conformance-fixture.js";
import { GAME_ADAPTER_PROTOCOL, GAME_ADAPTER_PROTOCOL_VERSION } from "../game-adapter-contract/contract.js";
import { CompanionHostService } from "../host-service.js";
import { GameAdapterObservationAdmission } from "./observation-admission.js";

const HELLO = Object.freeze({
  protocol: GAME_ADAPTER_PROTOCOL,
  type: "hello",
  requestId: "req_hello_observation_stale_1",
  payload: {
    adapterId: FAKE_ADAPTER_ID,
    adapterVersion: FAKE_ADAPTER_VERSION,
    protocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
    capabilities: FAKE_ADAPTER_CAPABILITIES,
    observationKinds: FAKE_ADAPTER_OBSERVATION_KINDS,
  },
});

const SESSION_BIND = Object.freeze({
  protocol: GAME_ADAPTER_PROTOCOL,
  type: "session.bind",
  requestId: "host_bind_observation_stale_1",
  replyTo: "req_claim_observation_stale_1",
  payload: { sessionId: FAKE_ADAPTER_SESSION_ID },
});

function observation(seq: number, worldRevision: number): Record<string, unknown> {
  return {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "observation",
    requestId: `evt_observation_stale_${String(seq)}`,
    sessionId: FAKE_ADAPTER_SESSION_ID,
    seq,
    payload: {
      kind: PROBE_OBSERVATION_KIND,
      worldRevision,
      observedAt: "2026-12-20T00:00:00Z",
      data: { cells: ["a1"] },
      rendered: "world event: a1",
    },
  };
}

function hostHarness() {
  const pump = new CompanionEventPump();
  let flushCalls = 0;
  const loop = {
    pump,
    hasQueuedPlayerDelivery: false,
    async flush() {
      flushCalls += 1;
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
  return {
    service: new CompanionHostService(loop as never, events as never),
    flushCalls: () => flushCalls,
  };
}

async function settleMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("HostService returns stale_world_revision without throwing, closing or flushing the Host", async () => {
  const admission = GameAdapterObservationAdmission.fromHandshake({ hello: HELLO, sessionBind: SESSION_BIND });
  const harness = hostHarness();
  try {
    const current = harness.service.acceptAdapterObservation(admission, observation(1, 10));
    assert.equal(current.accepted, true);
    if (current.accepted) assert.equal(current.fact.revision, 10);
    await settleMicrotasks();
    const flushesBeforeStale = harness.flushCalls();

    const stale = harness.service.acceptAdapterObservation(admission, observation(2, 9));
    assert.deepEqual(stale, { accepted: false, reasonCode: "stale_world_revision" });
    assert.equal(admission.staleObservations, 1);
    assert.equal(admission.lastAcceptedWorldRevision, 10);
    await settleMicrotasks();
    assert.equal(harness.flushCalls(), flushesBeforeStale, "a stale observation triggers no Host flush");
    assert.equal(harness.service.runTermination, undefined, "a stale observation does not terminate the run");

    const next = harness.service.acceptAdapterObservation(admission, observation(3, 10));
    assert.equal(next.accepted, true, "the Host session remains open after a stale observation");
    assert.throws(
      () => harness.service.acceptAdapterObservation(admission, observation(2, 10)),
      /^Error: adapter_observation_sequence_not_monotonic:2$/u,
    );
    const higher = harness.service.acceptAdapterObservation(admission, observation(4, 11));
    assert.equal(higher.accepted, true);
    assert.equal(admission.lastAcceptedWorldRevision, 11);
  } finally {
    harness.service.close();
  }
});

test("Host closed refusal keeps precedence over the stale-worldRevision policy", () => {
  const admission = GameAdapterObservationAdmission.fromHandshake({ hello: HELLO, sessionBind: SESSION_BIND });
  const harness = hostHarness();
  const current = harness.service.acceptAdapterObservation(admission, observation(1, 10));
  assert.equal(current.accepted, true);
  harness.service.close();
  assert.deepEqual(harness.service.acceptAdapterObservation(admission, observation(2, 9)), {
    accepted: false,
    reasonCode: "host_closed",
  });
  assert.equal(admission.staleObservations, 0);
});

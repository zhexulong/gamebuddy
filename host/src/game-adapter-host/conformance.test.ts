import assert from "node:assert/strict";
import test from "node:test";
import { CompanionEventPump, type PendingBatch } from "../event-pump.js";
import {
  FAKE_ADAPTER_CAPABILITIES,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_LIMITS,
  FAKE_ADAPTER_SESSION_ID,
  PROBE_ACTION_IDS,
} from "../game-adapter-contract/adapter-conformance-fixture.js";
import { AdapterConformanceHost } from "../game-adapter-contract/conformance-host.test-support.js";
import { ADAPTER_OBSERVATION_SEMANTIC_KIND, GameAdapterObservationAdmission } from "./observation-admission.js";

const PLAYER_INPUT = Object.freeze({
  source: "player_text" as const,
  inputId: "player_input_adapter_conformance_observation_1",
  text: "你看到什么了？",
  locale: "zh-CN",
  timestampMs: 1_790_000_000_000,
});

test("a real fake-adapter process observation reaches the Host prompt through production admission", async () => {
  const host = await AdapterConformanceHost.launch();
  try {
    const hello = await host.nextEvent("hello");
    host.sendWelcome(hello.requestId, {
      adapterId: FAKE_ADAPTER_ID,
      negotiatedCapabilities: FAKE_ADAPTER_CAPABILITIES,
      limits: FAKE_ADAPTER_LIMITS,
    });
    const claim = await host.nextEvent("session.claim");
    const sessionBind = host.sendSessionBind(claim.requestId, FAKE_ADAPTER_SESSION_ID);
    const catalog = await host.nextEvent("catalog.publish");
    const receipt = await host.executeAction({
      actionId: PROBE_ACTION_IDS.emitObservation,
      actionVersion: 1,
      catalogRevision: catalog.payload.catalogRevision,
      arguments: {},
      actionIdempotencyKey: "act_adapter_prompt_observation",
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(receipt.payload.status, "succeeded");
    const event = await host.nextEvent("observation");
    assert.equal(event.sessionId, FAKE_ADAPTER_SESSION_ID);
    assert.equal(event.seq, 1);

    const admission = GameAdapterObservationAdmission.fromHandshake({ hello, sessionBind });
    const pump = new CompanionEventPump();
    const admitted = pump.admitAdapterObservation(admission, event);
    assert.equal(admitted.semanticKind, ADAPTER_OBSERVATION_SEMANTIC_KIND);
    assert.deepEqual(admitted.payload, event.payload);

    pump.enqueuePlayerInput(PLAYER_INPUT);
    const batches: PendingBatch[] = [];
    await pump.flush({
      async deliver(batch) {
        batches.push(batch);
      },
    });
    assert.equal(batches.length, 1);
    const batch = batches[0];
    assert.ok(batch !== undefined);
    assert.ok(
      batch.text.includes('<<<ADAPTER OBSERVATION world event: event-a {"cells":["event-a"]} ADAPTER OBSERVATION>>>'),
      `the real adapter process observation did not reach the prompt: ${batch.text}`,
    );
    const deliveredFact = batch.facts.find((fact) => fact.semanticKind === ADAPTER_OBSERVATION_SEMANTIC_KIND);
    assert.ok(deliveredFact !== undefined);
    assert.deepEqual(deliveredFact.payload.data, { cells: ["event-a"] });

    // Falsifier on the same guard: the real frame's data is still checked by the contract-declared result schema.
    const tamperedAdmission = GameAdapterObservationAdmission.fromHandshake({ hello, sessionBind });
    const tampered = structuredClone(event) as unknown as { payload: { data: unknown } };
    tampered.payload.data = { cells: [7] };
    assert.throws(
      () => tamperedAdmission.admit(tampered),
      /^Error: adapter_observation_data_invalid:\$\.payload\.data\.cells\[0\]:adapter_data_type_mismatch$/u,
    );
  } finally {
    await host.close();
  }
});

import assert from "node:assert/strict";
import test from "node:test";

import { TERMINAL_EXECUTION_STATES } from "../terminal-execution-states.generated.js";
import {
  type CatalogPublishPayload,
  FAKE_ADAPTER_ACTIONS,
  FAKE_ADAPTER_CAPABILITIES,
  FAKE_ADAPTER_GAME_VERSION,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_LIMITS,
  FAKE_ADAPTER_PLAYER_ID,
  FAKE_ADAPTER_SAVE_ID,
  FAKE_ADAPTER_SESSION_ID,
  FAKE_ADAPTER_VERSION,
  FAKE_ADAPTER_WORLD_ID,
  type GameAdapterWireMessageOf,
  PROBE_ACTION_IDS,
  PROBE_OBSERVATION_KIND,
  PROBE_RESOLVED_TARGET,
} from "./adapter-conformance-fixture.js";
import { validateAdapterCatalogPublish, validateAdapterObservationKinds } from "./adapter-schema.js";
import { AdapterConformanceHost, runHostProgram } from "./conformance-host.test-support.js";
import { GAME_ADAPTER_FIELD_LEDGER } from "./field-ledger.js";
import {
  GAME_ADAPTER_CAPABILITIES,
  GAME_ADAPTER_PROTOCOL,
  GAME_ADAPTER_PROTOCOL_VERSION,
  GameAdapterSchemas,
  GameAdapterValidators,
  validateGameAdapterMessage,
} from "./contract.js";

const GAME_SPECIFIC_TERMS = /stardew|farmhand|cabin|smapi|luanti|minetest/i;
const KNOWN_HOST_REQUEST_TYPES = new Set([
  "welcome",
  "session.bind",
  "action.execute",
  "session.stop",
  "observation.query",
  "speech.deliver",
]);

function assertSingleNodeExecutions(
  host: AdapterConformanceHost,
  programId: string,
  expectedNodeIds: readonly string[],
): void {
  const executions = host.sentFrames.filter(
    (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
      frame.type === "action.execute" && frame.payload.programContext?.programId === programId,
  );
  assert.deepEqual(
    executions.map((frame) => frame.payload.programContext?.nodeId),
    expectedNodeIds,
  );
  for (const frame of executions) {
    assert.equal(frame.sessionId, FAKE_ADAPTER_SESSION_ID);
    assert.deepEqual(Object.keys(frame.payload.programContext ?? {}).sort(), ["nodeId", "programId"]);
  }
}

type BoundHost = Readonly<{
  host: AdapterConformanceHost;
  catalog: CatalogPublishPayload;
  hello: GameAdapterWireMessageOf<"hello">;
  welcome: GameAdapterWireMessageOf<"welcome">;
  claim: GameAdapterWireMessageOf<"session.claim">;
  catalogMessage: GameAdapterWireMessageOf<"catalog.publish">;
}>;

async function launchBoundHost(): Promise<BoundHost> {
  const host = await AdapterConformanceHost.launch();
  const hello = await host.nextEvent("hello");
  assert.equal(hello.protocol, GAME_ADAPTER_PROTOCOL);
  assert.equal(hello.payload.adapterId, FAKE_ADAPTER_ID);
  assert.equal(hello.payload.adapterVersion, FAKE_ADAPTER_VERSION);
  assert.equal(hello.payload.protocolVersion, GAME_ADAPTER_PROTOCOL_VERSION);
  assert.deepEqual(hello.payload.capabilities, FAKE_ADAPTER_CAPABILITIES);
  assert.deepEqual(validateAdapterObservationKinds(hello.payload.observationKinds), []);
  assert.equal(validateGameAdapterMessage(hello).ok, true);

  const welcome = host.sendWelcome(hello.requestId, {
    adapterId: FAKE_ADAPTER_ID,
    negotiatedCapabilities: FAKE_ADAPTER_CAPABILITIES,
    limits: FAKE_ADAPTER_LIMITS,
  });
  assert.equal(welcome.type, "welcome");
  assert.equal(welcome.replyTo, hello.requestId);
  assert.equal(welcome.payload.adapterId, FAKE_ADAPTER_ID);
  assert.deepEqual(welcome.payload.negotiatedCapabilities, FAKE_ADAPTER_CAPABILITIES);
  assert.equal(
    GameAdapterValidators.Welcome.Check({
      ...welcome,
      payload: { ...welcome.payload, protocolVersion: GAME_ADAPTER_PROTOCOL_VERSION },
    }),
    false,
    "welcome rejects undeclared fields such as protocolVersion",
  );

  const claim = await host.nextEvent("session.claim");
  assert.equal(claim.protocol, GAME_ADAPTER_PROTOCOL);
  assert.deepEqual(claim.payload, {
    integrationId: FAKE_ADAPTER_ID,
    saveId: FAKE_ADAPTER_SAVE_ID,
    worldId: FAKE_ADAPTER_WORLD_ID,
    playerId: FAKE_ADAPTER_PLAYER_ID,
    gameVersion: FAKE_ADAPTER_GAME_VERSION,
    modVersion: FAKE_ADAPTER_VERSION,
  });
  assert.equal("continuityId" in claim.payload, false);
  const bind = host.sendSessionBind(claim.requestId, FAKE_ADAPTER_SESSION_ID);
  assert.equal(bind.replyTo, claim.requestId);
  assert.equal(bind.payload.sessionId, FAKE_ADAPTER_SESSION_ID);

  const catalogMessage = await host.nextEvent("catalog.publish");
  assert.equal(catalogMessage.sessionId, FAKE_ADAPTER_SESSION_ID);
  assert.ok(catalogMessage.seq >= 1);
  assert.equal(catalogMessage.payload.catalogRevision, 1);
  assert.deepEqual(validateAdapterCatalogPublish(catalogMessage.payload), []);
  assert.deepEqual(
    catalogMessage.payload.actions.map((action) => action.id),
    [...FAKE_ADAPTER_ACTIONS.map((action) => action.id)],
  );
  const resolveDescriptor = catalogMessage.payload.actions.find((action) => action.id === PROBE_ACTION_IDS.resolve);
  assert.ok(resolveDescriptor, "probe_resolve descriptor is published");
  const resolveInput = resolveDescriptor.inputSchema as {
    properties?: Record<string, { resolvedAtExecution?: boolean }>;
    required?: readonly string[];
  };
  assert.equal(resolveInput.properties?.target?.resolvedAtExecution, true);
  assert.equal(resolveInput.required?.includes("target") ?? false, false);
  return {
    host,
    catalog: catalogMessage.payload as CatalogPublishPayload,
    hello,
    welcome,
    claim,
    catalogMessage,
  };
}

async function withBoundHost(fn: (bound: BoundHost) => Promise<void>): Promise<void> {
  const bound = await launchBoundHost();
  try {
    await fn(bound);
  } finally {
    await bound.host.close();
  }
}

test("handshake, exact session claim and catalog publication are closed and schema-valid", async () => {
  await withBoundHost(async ({ hello, welcome, claim, catalogMessage }) => {
    assert.equal(hello.type, "hello");
    assert.equal(welcome.type, "welcome");
    assert.equal(claim.type, "session.claim");
    assert.equal(catalogMessage.type, "catalog.publish");
  });
});

test("Adapter observation events push session-bound revisions without a Host request", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const receipt = await host.executeAction({
      actionId: PROBE_ACTION_IDS.emitObservation,
      actionVersion: 1,
      catalogRevision: catalog.catalogRevision,
      arguments: {},
      actionIdempotencyKey: "act_emit_observation_1",
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(receipt.payload.status, "succeeded");
    const event = await host.nextEvent("observation");
    assert.equal(event.sessionId, FAKE_ADAPTER_SESSION_ID);
    assert.equal(event.seq, 1);
    assert.equal(event.payload.kind, PROBE_OBSERVATION_KIND);
    assert.equal(event.payload.worldRevision, 10);
    assert.equal(event.payload.observedAt, "2026-12-20T00:00:00Z");
    assert.deepEqual(event.payload.data, { cells: ["event-a"] });
    assert.equal(event.payload.rendered, "world event: event-a");
  });
});

test("Host refuses adapter observation data that violates the declared result schema", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    await assert.rejects(
      () =>
        host.executeAction({
          actionId: PROBE_ACTION_IDS.emitInvalidObservation,
          actionVersion: 1,
          catalogRevision: catalog.catalogRevision,
          arguments: {},
          actionIdempotencyKey: "act_emit_invalid_observation_1",
          deadlineMs: 2_000,
          stopEpoch: 0,
        }),
      /adapter_frame_schema_invalid:\$\.payload\.data\.cells:adapter_data_type_mismatch/u,
    );
  });
});

test("Host DAG scheduler sends one action.execute per node in dependency order", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const result = await runHostProgram(host, catalog, "dag-ok", [
      {
        nodeId: "a",
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "farm" },
        dependsOn: [],
        orderedAfter: [],
      },
      {
        nodeId: "b",
        actionId: PROBE_ACTION_IDS.resolve,
        actionVersion: 1,
        arguments: {},
        dependsOn: ["a"],
        orderedAfter: ["a"],
      },
      {
        nodeId: "c",
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "shop" },
        dependsOn: ["b"],
        orderedAfter: ["a"],
      },
    ]);
    assert.equal(result.programStatus, "succeeded");
    assert.deepEqual(result.scheduledNodeIds, ["a", "b", "c"]);
    assert.equal(result.nodes.a?.status, "succeeded");
    assert.equal(result.nodes.b?.status, "succeeded");
    assert.equal(result.nodes.c?.status, "succeeded");
    assert.deepEqual(result.nodes.b?.receipt?.resolvedArguments, { target: PROBE_RESOLVED_TARGET });
    assert.deepEqual(result.nodes.b?.receipt?.programContext, { programId: "dag-ok", nodeId: "b" });
    assert.deepEqual(result.nodes.b?.receipt?.postcondition, { satisfied: true });
    assert.ok((result.nodes.a?.receipt?.worldRevision ?? 0) < (result.nodes.b?.receipt?.worldRevision ?? 0));
    assertSingleNodeExecutions(host, "dag-ok", ["a", "b", "c"]);
    const sentResolve = host.sentFrames.find(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" &&
        frame.payload.programContext?.programId === "dag-ok" &&
        frame.payload.programContext.nodeId === "b",
    );
    assert.ok(sentResolve);
    assert.deepEqual(sentResolve.payload.arguments, {});
  });
});

test("failed dependsOn blocks its successor while orderedAfter still runs", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const sideEffectsBefore = await host.readSideEffects();
    const result = await runHostProgram(host, catalog, "dag-fail", [
      {
        nodeId: "x",
        actionId: PROBE_ACTION_IDS.fail,
        actionVersion: 1,
        arguments: {},
        dependsOn: [],
        orderedAfter: [],
      },
      {
        nodeId: "blocked",
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "must-not-run" },
        dependsOn: ["x"],
        orderedAfter: [],
      },
      {
        nodeId: "ordered",
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "after-failure" },
        dependsOn: [],
        orderedAfter: ["x"],
      },
    ]);
    assert.deepEqual(result.scheduledNodeIds, ["x", "ordered"]);
    assert.equal(result.nodes.x?.status, "failed");
    assert.equal(result.nodes.blocked?.status, "blocked");
    assert.equal(result.nodes.blocked?.receipt, undefined);
    assert.equal(result.nodes.ordered?.status, "succeeded");
    assert.equal(result.programStatus, "failed");
    assertSingleNodeExecutions(host, "dag-fail", ["x", "ordered"]);
    const sideEffectsAfter = await host.readSideEffects();
    assert.equal(sideEffectsAfter.length, sideEffectsBefore.length + 1);
    assert.equal(sideEffectsAfter.at(-1)?.arguments.to, "after-failure");
    assert.equal(
      host.sentFrames.some(
        (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
          frame.type === "action.execute" &&
          frame.payload.programContext?.programId === "dag-fail" &&
          frame.payload.programContext.nodeId === "blocked",
      ),
      false,
    );
  });
});

test("uncertain is terminal, blocks its dependent and is never retried", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const sideEffectsBefore = await host.readSideEffects();
    const result = await runHostProgram(host, catalog, "dag-uncertain", [
      {
        nodeId: "u",
        actionId: PROBE_ACTION_IDS.uncertain,
        actionVersion: 1,
        arguments: {},
        dependsOn: [],
        orderedAfter: [],
      },
      {
        nodeId: "after",
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "after-uncertain" },
        dependsOn: ["u"],
        orderedAfter: [],
      },
    ]);
    assert.deepEqual(result.scheduledNodeIds, ["u"]);
    assert.equal(result.nodes.u?.status, "uncertain");
    assert.equal(result.nodes.after?.status, "blocked");
    assert.equal(result.programStatus, "uncertain");
    const uncertainExecutions = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" &&
        frame.payload.programContext?.programId === "dag-uncertain" &&
        frame.payload.programContext.nodeId === "u",
    );
    assert.equal(uncertainExecutions.length, 1);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length);
  });
});

test("duplicate actionIdempotencyKey returns the original receipt without a second side effect", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const sideEffectsBefore = await host.readSideEffects();
    const payload = {
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      catalogRevision: catalog.catalogRevision,
      arguments: { to: "idempotent" },
      actionIdempotencyKey: "act_idempotent_same_key",
      programContext: { programId: "dag-idem", nodeId: "n1" },
      deadlineMs: 2_000,
      stopEpoch: 0,
    };
    const first = await host.executeAction(payload);
    const second = await host.executeAction(payload);
    assert.equal(first.type, "action.receipt");
    assert.equal(second.type, "action.receipt");
    assert.equal(first.payload.status, "succeeded");
    assert.deepEqual(second.payload, first.payload);
    assert.notEqual(second.replyTo, first.replyTo);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length + 1);
  });
});

test("observation.query returns fresh paginated results and closed errors", async () => {
  await withBoundHost(async ({ host }) => {
    const first = await host.query({
      queryId: "q1",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 2 },
      minWorldRevision: 10,
    });
    assert.equal(first.type, "observation.result");
    if (first.type !== "observation.result") return;
    assert.deepEqual(first.payload.data, { cells: ["a1", "a2"] });
    assert.equal(first.payload.hasMore, true);
    const firstCursor = first.payload.nextCursor;
    assert.ok(typeof firstCursor === "string" && firstCursor.length > 0);
    const firstRevision = first.payload.worldRevision;
    assert.ok(firstRevision >= 10);
    assert.match(first.payload.rendered ?? "", /^world observation:/);

    const second = await host.query({
      queryId: "q2",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 2 },
      cursor: firstCursor,
    });
    assert.equal(second.type, "observation.result");
    if (second.type !== "observation.result") return;
    assert.deepEqual(second.payload.data, { cells: ["c1", "c2"] });
    assert.equal(second.payload.hasMore, true);
    const secondCursor = second.payload.nextCursor;
    assert.ok(typeof secondCursor === "string" && secondCursor.length > 0);

    const third = await host.query({
      queryId: "q3",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 2 },
      cursor: secondCursor,
    });
    assert.equal(third.type, "observation.result");
    if (third.type !== "observation.result") return;
    assert.deepEqual(third.payload.data, { cells: ["c3"] });
    assert.equal(third.payload.hasMore, false);
    assert.equal("nextCursor" in third.payload, false);

    const fresh = await host.query({
      queryId: "q4",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 1 },
      minWorldRevision: firstRevision,
    });
    assert.equal(fresh.type, "observation.result");
    if (fresh.type === "observation.result") assert.equal(fresh.payload.worldRevision, firstRevision);

    const stale = await host.query({
      queryId: "q5",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 1 },
      minWorldRevision: firstRevision + 1,
    });
    assert.equal(stale.type, "error");
    if (stale.type === "error") {
      assert.equal(stale.payload.code, "stale_observation");
      assert.ok(stale.payload.detail.length > 0);
    }

    const unknownKind = await host.query({ queryId: "q6", kind: "not_declared", parameters: {} });
    assert.equal(unknownKind.type, "error");
    if (unknownKind.type === "error") assert.equal(unknownKind.payload.code, "observation_kind_unsupported");

    const badCursor = await host.query({
      queryId: "q7",
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 2 },
      cursor: "dead-cursor",
    });
    assert.equal(badCursor.type, "error");
    if (badCursor.type === "error") assert.equal(badCursor.payload.code, "invalid_cursor");

    const badLimit = await host.query({ queryId: "q8", kind: PROBE_OBSERVATION_KIND, parameters: { limit: 99 } });
    assert.equal(badLimit.type, "error");
    if (badLimit.type === "error") assert.equal(badLimit.payload.code, "invalid_observation_parameters");
  });
});

test("speech.deliver reports delivered/truncated/refused independently from action outcomes", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const sideEffectsBefore = await host.readSideEffects();
    const delivered = await host.deliverSpeech({ deliveryId: "d1", text: "hello" });
    assert.equal(delivered.payload.status, "delivered");
    assert.equal(delivered.payload.deliveredChars, 5);
    assert.equal(delivered.payload.renderedAs, "probe_bubble");

    const longText = "this line is too long";
    const truncated = await host.deliverSpeech({ deliveryId: "d2", text: longText });
    assert.equal(truncated.payload.status, "truncated");
    assert.equal(truncated.payload.deliveredChars, FAKE_ADAPTER_LIMITS.maxSpeechChars);
    assert.ok((truncated.payload.deliveredChars ?? 0) < longText.length);

    const refused = await host.deliverSpeech({ deliveryId: "d3", text: "[refuse] not now" });
    assert.equal(refused.payload.status, "refused");
    assert.equal(refused.payload.reasonCode, "speech_refused_by_game");
    assert.equal(refused.payload.deliveredChars, undefined);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length);

    const afterRefusedSpeech = await runHostProgram(host, catalog, "speech-after-refusal", [
      {
        nodeId: "s1",
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "independent" },
        dependsOn: [],
        orderedAfter: [],
      },
    ]);
    assert.equal(afterRefusedSpeech.programStatus, "succeeded");
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length + 1);

    const failedAction = await runHostProgram(host, catalog, "speech-before-failure", [
      {
        nodeId: "s2",
        actionId: PROBE_ACTION_IDS.fail,
        actionVersion: 1,
        arguments: {},
        dependsOn: [],
        orderedAfter: [],
      },
    ]);
    assert.equal(failedAction.programStatus, "failed");
    const afterFailure = await host.deliverSpeech({ deliveryId: "d4", text: "still hear" });
    assert.equal(afterFailure.payload.status, "delivered");
    assert.equal(afterFailure.payload.deliveredChars, "still hear".length);
  });
});

test("session.stop cancels the in-flight node and pending nodes without scheduling them", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const sideEffectsBefore = await host.readSideEffects();
    let stopRequested = false;
    let stopSettled: GameAdapterWireMessageOf<"stop.settled"> | undefined;
    const result = await runHostProgram(
      host,
      catalog,
      "dag-stop",
      [
        {
          nodeId: "a",
          actionId: PROBE_ACTION_IDS.stall,
          actionVersion: 1,
          arguments: {},
          dependsOn: [],
          orderedAfter: [],
        },
        {
          nodeId: "b",
          actionId: PROBE_ACTION_IDS.move,
          actionVersion: 1,
          arguments: { to: "never-after-stop" },
          dependsOn: ["a"],
          orderedAfter: [],
        },
      ],
      {
        shouldStop: () => stopRequested,
        onNodeSent: async (node) => {
          if (node.nodeId !== "a") return;
          stopRequested = true;
          stopSettled = await host.stop({ stopEpoch: 7, reason: "probe_stop" });
        },
      },
    );
    assert.ok(stopSettled, "session.stop must settle");
    assert.deepEqual(stopSettled.payload, { stopEpoch: 7, status: "cancelled" });
    assert.deepEqual(result.scheduledNodeIds, ["a"]);
    assert.equal(result.nodes.a?.status, "cancelled");
    assert.equal(result.nodes.a?.receipt?.status, "cancelled");
    assert.equal(result.nodes.a?.receipt?.code, "stopped_before_effect");
    assert.equal(result.nodes.b?.status, "cancelled");
    assert.equal(result.nodes.b?.receipt, undefined);
    assert.equal(result.programStatus, "cancelled");
    assertSingleNodeExecutions(host, "dag-stop", ["a"]);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length);
    const stopFrame = host.sentFrames.find(
      (frame): frame is GameAdapterWireMessageOf<"session.stop"> => frame.type === "session.stop",
    );
    assert.ok(stopFrame);
    assert.deepEqual(stopFrame.payload, { stopEpoch: 7, reason: "probe_stop" });
  });
});

test("action.execute carries the scheduled catalogRevision and receipts echo it", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const result = await runHostProgram(host, catalog, "catalog-binding", [
      {
        nodeId: "n1",
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "catalog_bound" },
        dependsOn: [],
        orderedAfter: [],
      },
    ]);
    const execute = host.sentFrames.find(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" && frame.payload.programContext?.programId === "catalog-binding",
    );
    assert.ok(execute, "the scheduled node was sent as action.execute");
    assert.equal(execute.payload.catalogRevision, catalog.catalogRevision);
    assert.equal(result.nodes.n1?.receipt?.catalogRevision, catalog.catalogRevision);
  });
});

test("action.execute with a non-current catalogRevision is refused before effect or cache mutation", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const sideEffectsBefore = await host.readSideEffects();
    const payload = {
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      catalogRevision: catalog.catalogRevision + 1,
      arguments: { to: "must_not_run" },
      actionIdempotencyKey: "act_stale_catalog_revision",
      programContext: { programId: "catalog-mismatch", nodeId: "n1" },
      deadlineMs: 2_000,
      stopEpoch: 0,
    };
    const rejected = await host.executeActionReply(payload);
    assert.equal(rejected.type, "error");
    if (rejected.type === "error") {
      assert.equal(rejected.payload.code, "catalog_revision_mismatch");
      assert.ok(rejected.payload.detail.length > 0);
    }
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length);
    const accepted = await host.executeAction({ ...payload, catalogRevision: catalog.catalogRevision });
    assert.equal(accepted.payload.status, "succeeded");
    assert.equal(accepted.payload.catalogRevision, catalog.catalogRevision);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length + 1);
  });
});

test("catalog revision change keeps in-flight receipts on their original revision and refuses stale nodes", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const sideEffectsBefore = await host.readSideEffects();
    const initialRevision = catalog.catalogRevision;
    const stalled = host.executeAction({
      actionId: PROBE_ACTION_IDS.stall,
      actionVersion: 1,
      catalogRevision: initialRevision,
      arguments: {},
      actionIdempotencyKey: "act_revision_in_flight",
      programContext: { programId: "revision-race", nodeId: "in-flight" },
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    const republished = await host.executeAction({
      actionId: PROBE_ACTION_IDS.republish,
      actionVersion: 1,
      catalogRevision: initialRevision,
      arguments: {},
      actionIdempotencyKey: "act_republish_catalog",
      programContext: { programId: "revision-race", nodeId: "republish" },
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    assert.equal(republished.payload.catalogRevision, initialRevision);
    const nextCatalog = await host.nextEvent("catalog.publish");
    assert.equal(nextCatalog.payload.catalogRevision, initialRevision + 1);
    const stopped = await host.stop({ stopEpoch: 4, reason: "revision_stop" });
    assert.equal(stopped.payload.status, "cancelled");
    const stalledReceipt = await stalled;
    assert.equal(stalledReceipt.payload.status, "cancelled");
    assert.equal(stalledReceipt.payload.catalogRevision, initialRevision);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length);

    const stale = await host.executeActionReply({
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      catalogRevision: initialRevision,
      arguments: { to: "stale_queue" },
      actionIdempotencyKey: "act_revision_stale",
      programContext: { programId: "revision-race", nodeId: "stale" },
      deadlineMs: 2_000,
      stopEpoch: 4,
    });
    assert.equal(stale.type, "error");
    if (stale.type === "error") assert.equal(stale.payload.code, "catalog_revision_mismatch");
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length);

    const fresh = await host.executeAction({
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      catalogRevision: nextCatalog.payload.catalogRevision,
      arguments: { to: "fresh_revision" },
      actionIdempotencyKey: "act_revision_fresh",
      programContext: { programId: "revision-race", nodeId: "fresh" },
      deadlineMs: 2_000,
      stopEpoch: 4,
    });
    assert.equal(fresh.payload.status, "succeeded");
    assert.equal(fresh.payload.catalogRevision, nextCatalog.payload.catalogRevision);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length + 1);
  });
});

test("Host fails a stale scheduled program closed without retry and runs the fresh revision", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    const initialRevision = catalog.catalogRevision;
    await host.executeAction({
      actionId: PROBE_ACTION_IDS.republish,
      actionVersion: 1,
      catalogRevision: initialRevision,
      arguments: {},
      actionIdempotencyKey: "act_bump_before_schedule",
      programContext: { programId: "catalog-bump", nodeId: "bump" },
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    const nextCatalog = await host.nextEvent("catalog.publish");
    const sideEffectsBefore = await host.readSideEffects();
    await assert.rejects(
      runHostProgram(host, catalog, "stale-scheduled", [
        {
          nodeId: "queued",
          actionId: PROBE_ACTION_IDS.move,
          actionVersion: 1,
          arguments: { to: "must_not_run" },
          dependsOn: [],
          orderedAfter: [],
        },
      ]),
      /expected_action_receipt:error/,
    );
    const staleExecutions = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" && frame.payload.programContext?.programId === "stale-scheduled",
    );
    assert.equal(staleExecutions.length, 1, "stale node is neither retried nor re-bound");
    assert.equal(staleExecutions[0]?.payload.catalogRevision, initialRevision);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length);
    const freshResult = await runHostProgram(host, nextCatalog.payload, "fresh-scheduled", [
      {
        nodeId: "queued",
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 1,
        arguments: { to: "fresh_run" },
        dependsOn: [],
        orderedAfter: [],
      },
    ]);
    assert.equal(freshResult.programStatus, "succeeded");
    assert.equal(freshResult.nodes.queued?.receipt?.catalogRevision, nextCatalog.payload.catalogRevision);
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length + 1);
  });
});

test("closed vocabulary carries no game-specific names and only generated terminal states", async () => {
  await withBoundHost(async ({ host, catalog }) => {
    await runHostProgram(host, catalog, "vocab-uncertain", [
      {
        nodeId: "u",
        actionId: PROBE_ACTION_IDS.uncertain,
        actionVersion: 1,
        arguments: {},
        dependsOn: [],
        orderedAfter: [],
      },
    ]);
    let stopped = false;
    await runHostProgram(
      host,
      catalog,
      "vocab-stop",
      [
        {
          nodeId: "s",
          actionId: PROBE_ACTION_IDS.stall,
          actionVersion: 1,
          arguments: {},
          dependsOn: [],
          orderedAfter: [],
        },
      ],
      {
        shouldStop: () => stopped,
        onNodeSent: async () => {
          stopped = true;
          await host.stop({ stopEpoch: 1, reason: "vocab_stop" });
        },
      },
    );
    const vocabulary = JSON.stringify({
      protocol: GAME_ADAPTER_PROTOCOL,
      capabilities: GAME_ADAPTER_CAPABILITIES,
      schemas: GameAdapterSchemas,
      ledger: GAME_ADAPTER_FIELD_LEDGER,
    });
    assert.equal(GAME_SPECIFIC_TERMS.test(vocabulary), false);
    assert.equal((GAME_ADAPTER_CAPABILITIES as readonly string[]).includes("program"), false);
    const exchanged = JSON.stringify([...host.sentFrames, ...host.receivedFrames]);
    assert.equal(GAME_SPECIFIC_TERMS.test(exchanged), false);
    for (const frame of host.sentFrames) {
      assert.ok(KNOWN_HOST_REQUEST_TYPES.has(frame.type), `Host sent unsupported frame type ${frame.type}`);
    }
    const receiptStatuses = host.receivedFrames
      .filter((frame): frame is GameAdapterWireMessageOf<"action.receipt"> => frame.type === "action.receipt")
      .map((frame) => frame.payload.status);
    for (const status of receiptStatuses) {
      assert.ok(
        (TERMINAL_EXECUTION_STATES as readonly string[]).includes(status),
        `receipt status ${status} is not in the generated terminal vocabulary`,
      );
    }
    assert.ok(receiptStatuses.includes("uncertain"));
    assert.ok(receiptStatuses.includes("cancelled"));
    assert.equal(
      validateGameAdapterMessage({
        protocol: GAME_ADAPTER_PROTOCOL,
        type: "action.execute",
        requestId: "host_bad_1",
        sessionId: FAKE_ADAPTER_SESSION_ID,
        payload: {},
      }).ok,
      false,
    );
  });
});

test("fake adapter exits cleanly after stdin closes", async () => {
  await withBoundHost(async ({ host }) => {
    const exitCode = await host.close();
    assert.equal(exitCode, 0);
    assert.equal(host.stderrText(), "fake_adapter_started\n");
  });
});

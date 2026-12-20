import assert from "node:assert/strict";
import test from "node:test";

import { TERMINAL_EXECUTION_STATES } from "../terminal-execution-states.generated.js";
import {
  type ActionExecutePayload,
  type ActionReceiptPayload,
  type CatalogPublishPayload,
  FAKE_ADAPTER_CAPABILITIES,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_LIMITS,
  FAKE_ADAPTER_SESSION_ID,
  type GameAdapterWireMessageOf,
  PROBE_ACTION_IDS,
  type SideEffectRecord,
  type StopSettledPayload,
} from "./adapter-conformance-fixture.js";
import { validateAdapterCatalogPublish } from "./adapter-schema.js";
import { AdapterConformanceHost } from "./conformance-host.test-support.js";

type BoundProbe = Readonly<{
  host: AdapterConformanceHost;
  catalog: CatalogPublishPayload;
}>;

async function launchBoundProbe(): Promise<BoundProbe> {
  const host = await AdapterConformanceHost.launch();
  try {
    const hello = await host.nextEvent("hello");
    host.sendWelcome(hello.requestId, {
      adapterId: FAKE_ADAPTER_ID,
      negotiatedCapabilities: FAKE_ADAPTER_CAPABILITIES,
      limits: FAKE_ADAPTER_LIMITS,
    });
    const claim = await host.nextEvent("session.claim");
    host.sendSessionBind(claim.requestId, FAKE_ADAPTER_SESSION_ID);
    const catalogMessage = await host.nextEvent("catalog.publish");
    assert.deepEqual(validateAdapterCatalogPublish(catalogMessage.payload), []);
    return { host, catalog: catalogMessage.payload };
  } catch (error) {
    await host.close().catch(() => undefined);
    throw error;
  }
}

function actionPayload(params: {
  actionId: string;
  actionVersion?: number;
  catalogRevision?: number;
  arguments?: Record<string, unknown>;
  actionIdempotencyKey: string;
  programId: string;
  nodeId: string;
  stopEpoch?: number;
}): ActionExecutePayload {
  return {
    actionId: params.actionId,
    actionVersion: params.actionVersion ?? 1,
    catalogRevision: params.catalogRevision ?? 1,
    arguments: params.arguments ?? {},
    actionIdempotencyKey: params.actionIdempotencyKey,
    programContext: { programId: params.programId, nodeId: params.nodeId },
    deadlineMs: 2_000,
    stopEpoch: params.stopEpoch ?? 0,
  };
}

function* interleavings<T>(...streams: (readonly T[])[]): Generator<T[]> {
  const totalLength = streams.reduce((total, stream) => total + stream.length, 0);
  const positions = streams.map(() => 0);
  function* walk(prefix: T[]): Generator<T[]> {
    if (prefix.length === totalLength) {
      yield [...prefix];
      return;
    }
    for (let index = 0; index < streams.length; index += 1) {
      const stream = streams[index];
      if (stream === undefined) continue;
      const position = positions[index] ?? 0;
      if (position >= stream.length) continue;
      const event = stream[position];
      if (event === undefined) continue;
      positions[index] = position + 1;
      prefix.push(event);
      yield* walk(prefix);
      prefix.pop();
      positions[index] = position;
    }
  }
  yield* walk([]);
}

type StopRaceEvent = "action.sent" | "action.receipt" | "stop.sent" | "stop.settled";
type StopRaceSchedule = readonly StopRaceEvent[];
type StopRaceScenario = "receipt_before_stop" | "stop_during_flight" | "late_receipt_after_stop";

const STOP_RACE_SCHEDULES: readonly StopRaceSchedule[] = [
  ...interleavings<StopRaceEvent>(["action.sent", "action.receipt"], ["stop.sent", "stop.settled"]),
]
  .filter((schedule) => schedule[0] === "action.sent")
  .map((schedule) => Object.freeze([...schedule]) as StopRaceSchedule);

function stopRaceScenario(schedule: StopRaceSchedule): StopRaceScenario {
  switch (schedule.join(">")) {
    case "action.sent>action.receipt>stop.sent>stop.settled":
      return "receipt_before_stop";
    case "action.sent>stop.sent>action.receipt>stop.settled":
      return "stop_during_flight";
    case "action.sent>stop.sent>stop.settled>action.receipt":
      return "late_receipt_after_stop";
    default:
      throw new Error(`unmapped_stop_race_schedule:${schedule.join(">")}`);
  }
}

type StopRaceObservation = Readonly<{
  schedule: StopRaceSchedule;
  actionExecute: ActionExecutePayload;
  actionReceipt: ActionReceiptPayload;
  stopRequest: Readonly<{ stopEpoch: number; reason: string }>;
  stopSettled: StopSettledPayload;
  stopFrame: GameAdapterWireMessageOf<"session.stop">["payload"] | undefined;
  actionExecuteCount: number;
  stopFrameCount: number;
  inboundFrameOrder: readonly ("action.receipt" | "stop.settled")[];
  sideEffects: readonly SideEffectRecord[];
  hostCloseExitCode: number | null;
}>;

function assertStopRaceInvariant(observation: StopRaceObservation): void {
  const scenario = stopRaceScenario(observation.schedule);
  assert.equal(observation.actionExecuteCount, 1, `automatic_retry_or_missing_action_execute:${scenario}`);
  assert.equal(observation.stopFrameCount, 1, `automatic_retry_or_missing_session_stop:${scenario}`);
  assert.equal(observation.hostCloseExitCode, 0, `teardown_exit_code:${scenario}`);
  const expectedInboundOrder = observation.schedule.filter(
    (event): event is "action.receipt" | "stop.settled" => event === "action.receipt" || event === "stop.settled",
  );
  assert.deepEqual(observation.inboundFrameOrder, expectedInboundOrder, `receipt_stop_frame_order:${scenario}`);
  assert.equal(observation.stopFrame?.stopEpoch, observation.stopRequest.stopEpoch, `stop_request_epoch:${scenario}`);
  assert.equal(observation.stopFrame?.reason, observation.stopRequest.reason, `stop_request_reason:${scenario}`);
  assert.equal(observation.stopSettled.stopEpoch, observation.stopRequest.stopEpoch, `stop_epoch_mismatch:${scenario}`);
  assert.equal(observation.stopSettled.status, "cancelled", `stop_settled_status:${scenario}`);
  assert.equal(
    observation.actionReceipt.actionId,
    observation.actionExecute.actionId,
    `receipt_correlation_action_id:${scenario}`,
  );
  assert.equal(
    observation.actionReceipt.actionVersion,
    observation.actionExecute.actionVersion,
    `receipt_correlation_action_version:${scenario}`,
  );
  assert.equal(
    observation.actionReceipt.catalogRevision,
    observation.actionExecute.catalogRevision,
    `receipt_correlation_catalog_revision:${scenario}`,
  );
  assert.equal(
    observation.actionReceipt.actionIdempotencyKey,
    observation.actionExecute.actionIdempotencyKey,
    `receipt_correlation_idempotency_key:${scenario}`,
  );
  assert.deepEqual(
    observation.actionReceipt.programContext,
    observation.actionExecute.programContext,
    `receipt_correlation_program_context:${scenario}`,
  );
  assert.ok(
    (TERMINAL_EXECUTION_STATES as readonly string[]).includes(observation.actionReceipt.status),
    `receipt_status_not_terminal:${scenario}:${observation.actionReceipt.status}`,
  );
  const receiptBeforeStopSent =
    observation.schedule.indexOf("action.receipt") < observation.schedule.indexOf("stop.sent");
  if (receiptBeforeStopSent) {
    assert.equal(observation.actionReceipt.status, "succeeded", `receipt_status_before_stop:${scenario}`);
    assert.equal(
      observation.actionReceipt.postcondition?.satisfied,
      true,
      `receipt_postcondition_before_stop:${scenario}`,
    );
    assert.equal(
      observation.sideEffects.length,
      1,
      `side_effect_count_before_stop:${scenario}:${observation.sideEffects.length}`,
    );
    const effect = observation.sideEffects[0];
    assert.ok(effect !== undefined, `missing_side_effect_record:${scenario}`);
    assert.equal(
      effect.actionIdempotencyKey,
      observation.actionExecute.actionIdempotencyKey,
      `side_effect_key:${scenario}`,
    );
    assert.deepEqual(effect.arguments, observation.actionExecute.arguments, `side_effect_arguments:${scenario}`);
  } else {
    assert.equal(observation.actionReceipt.status, "cancelled", `receipt_status_after_stop:${scenario}`);
    assert.equal(observation.actionReceipt.code, "stopped_before_effect", `receipt_code_after_stop:${scenario}`);
    assert.equal(
      observation.sideEffects.length,
      0,
      `side_effect_after_stop:${scenario}:${observation.sideEffects.length}`,
    );
  }
}

async function runStopRaceScenario(schedule: StopRaceSchedule): Promise<StopRaceObservation> {
  const { host } = await launchBoundProbe();
  try {
    const scenario = stopRaceScenario(schedule);
    const key = `act_race_${scenario}`;
    const stopRequest = Object.freeze({ stopEpoch: 7, reason: `race_${scenario}` });
    let actionExecute: ActionExecutePayload;
    let actionReceiptMessage: GameAdapterWireMessageOf<"action.receipt">;
    let stopSettledMessage: GameAdapterWireMessageOf<"stop.settled">;
    if (scenario === "receipt_before_stop") {
      actionExecute = actionPayload({
        actionId: PROBE_ACTION_IDS.move,
        arguments: { to: "race_receipt_first" },
        actionIdempotencyKey: key,
        programId: "race-stop",
        nodeId: "receipt-first",
      });
      actionReceiptMessage = await host.executeAction(actionExecute);
      stopSettledMessage = await host.stop(stopRequest);
    } else {
      actionExecute = actionPayload({
        actionId: scenario === "stop_during_flight" ? PROBE_ACTION_IDS.stall : PROBE_ACTION_IDS.lateReceipt,
        actionIdempotencyKey: key,
        programId: "race-stop",
        nodeId: scenario,
      });
      const actionOutcome = host.executeAction(actionExecute);
      const stopOutcome = host.stop(stopRequest);
      [actionReceiptMessage, stopSettledMessage] = await Promise.all([actionOutcome, stopOutcome]);
    }
    const sideEffects = await host.readSideEffects();
    const actionExecutions = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" && frame.payload.actionIdempotencyKey === key,
    );
    const stopFrames = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"session.stop"> => frame.type === "session.stop",
    );
    const inboundFrames = host.receivedFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.receipt"> | GameAdapterWireMessageOf<"stop.settled"> =>
        frame.type === "action.receipt" || frame.type === "stop.settled",
    );
    const hostCloseExitCode = await host.close();
    return Object.freeze({
      schedule,
      actionExecute,
      actionReceipt: actionReceiptMessage.payload,
      stopRequest,
      stopSettled: stopSettledMessage.payload,
      stopFrame: stopFrames[0]?.payload,
      actionExecuteCount: actionExecutions.length,
      stopFrameCount: stopFrames.length,
      inboundFrameOrder: inboundFrames.map((frame) => frame.type),
      sideEffects,
      hostCloseExitCode,
    });
  } catch (error) {
    await host.close().catch(() => undefined);
    throw error;
  }
}

function syntheticActionId(scenario: StopRaceScenario): string {
  if (scenario === "receipt_before_stop") return PROBE_ACTION_IDS.move;
  if (scenario === "stop_during_flight") return PROBE_ACTION_IDS.stall;
  return PROBE_ACTION_IDS.lateReceipt;
}

function syntheticStopObservation(schedule: StopRaceSchedule): StopRaceObservation {
  const scenario = stopRaceScenario(schedule);
  const actionExecute = actionPayload({
    actionId: syntheticActionId(scenario),
    arguments: scenario === "receipt_before_stop" ? { to: "synthetic" } : {},
    actionIdempotencyKey: `act_synthetic_${scenario}`,
    programId: "synthetic-stop",
    nodeId: "n1",
  });
  const succeeded = scenario === "receipt_before_stop";
  const stopRequest = Object.freeze({ stopEpoch: 7, reason: `race_${scenario}` });
  const actionReceipt: ActionReceiptPayload = {
    actionId: actionExecute.actionId,
    actionVersion: actionExecute.actionVersion,
    catalogRevision: actionExecute.catalogRevision,
    actionIdempotencyKey: actionExecute.actionIdempotencyKey,
    ...(actionExecute.programContext === undefined ? {} : { programContext: actionExecute.programContext }),
    status: succeeded ? "succeeded" : "cancelled",
    ...(succeeded
      ? { result: { to: "synthetic" }, postcondition: { satisfied: true } }
      : { code: "stopped_before_effect", postcondition: { satisfied: false } }),
    worldRevision: succeeded ? 11 : 10,
  };
  const sideEffects: readonly SideEffectRecord[] = succeeded
    ? [
        {
          actionId: actionExecute.actionId,
          actionIdempotencyKey: actionExecute.actionIdempotencyKey,
          arguments: actionExecute.arguments,
        },
      ]
    : [];
  return {
    schedule,
    actionExecute,
    actionReceipt,
    stopRequest,
    stopSettled: { stopEpoch: stopRequest.stopEpoch, status: "cancelled" },
    stopFrame: { stopEpoch: stopRequest.stopEpoch, reason: stopRequest.reason },
    actionExecuteCount: 1,
    stopFrameCount: 1,
    inboundFrameOrder: schedule.filter(
      (event): event is "action.receipt" | "stop.settled" => event === "action.receipt" || event === "stop.settled",
    ),
    sideEffects,
    hostCloseExitCode: 0,
  };
}

test("session.stop and action.receipt relative orderings converge uniquely", async () => {
  assert.deepEqual(
    STOP_RACE_SCHEDULES.map(stopRaceScenario).sort(),
    ["late_receipt_after_stop", "receipt_before_stop", "stop_during_flight"],
    "enumerator must cover all three realizable stop/receipt orderings",
  );
  for (const schedule of STOP_RACE_SCHEDULES) {
    const observation = await runStopRaceScenario(schedule);
    assertStopRaceInvariant(observation);
  }
});

test("stop/receipt invariant falsifier rejects retries, duplicate effects, epoch drift and reordering", () => {
  const receiptFirst = STOP_RACE_SCHEDULES.find((schedule) => stopRaceScenario(schedule) === "receipt_before_stop");
  const lateReceipt = STOP_RACE_SCHEDULES.find((schedule) => stopRaceScenario(schedule) === "late_receipt_after_stop");
  assert.ok(receiptFirst !== undefined && lateReceipt !== undefined);
  const valid = syntheticStopObservation(receiptFirst);
  const effect = valid.sideEffects[0];
  assert.ok(effect !== undefined);
  assert.doesNotThrow(() => assertStopRaceInvariant(valid));
  assert.doesNotThrow(() => assertStopRaceInvariant(syntheticStopObservation(lateReceipt)));

  const mutations: readonly [string, StopRaceObservation][] = [
    ["automatic_retry_or_missing_action_execute", { ...valid, actionExecuteCount: 2 }],
    ["side_effect_count_before_stop", { ...valid, sideEffects: [effect, effect] }],
    ["stop_epoch_mismatch", { ...valid, stopSettled: { ...valid.stopSettled, stopEpoch: 99 } }],
    ["receipt_status_before_stop", { ...valid, actionReceipt: { ...valid.actionReceipt, status: "cancelled" } }],
    [
      "receipt_correlation_catalog_revision",
      {
        ...valid,
        actionReceipt: { ...valid.actionReceipt, catalogRevision: valid.actionReceipt.catalogRevision + 1 },
      },
    ],
    [
      "receipt_stop_frame_order",
      {
        ...valid,
        inboundFrameOrder: [...valid.inboundFrameOrder].reverse() as readonly ("action.receipt" | "stop.settled")[],
      },
    ],
  ];
  for (const [pattern, mutated] of mutations) {
    assert.throws(() => assertStopRaceInvariant(mutated), new RegExp(pattern), pattern);
  }
  const lateValid = syntheticStopObservation(lateReceipt);
  assert.throws(
    () =>
      assertStopRaceInvariant({
        ...lateValid,
        actionReceipt: { ...lateValid.actionReceipt, status: "succeeded" },
      }),
    /receipt_status_after_stop/,
  );
});

type DuplicateEvent = "first.sent" | "first.terminal" | "duplicate.sent";
type DuplicateSchedule = readonly DuplicateEvent[];
type DuplicatePlacement = "while_in_flight" | "after_terminal";

const DUPLICATE_SCHEDULES: readonly DuplicateSchedule[] = [
  ...interleavings<DuplicateEvent>(["first.sent", "first.terminal"], ["duplicate.sent"]),
]
  .filter((schedule) => schedule[0] === "first.sent")
  .map((schedule) => Object.freeze([...schedule]) as DuplicateSchedule);

function duplicatePlacement(schedule: DuplicateSchedule): DuplicatePlacement {
  const duplicateIndex = schedule.indexOf("duplicate.sent");
  const terminalIndex = schedule.indexOf("first.terminal");
  if (duplicateIndex < 0 || terminalIndex < 0) {
    throw new Error(`unmapped_duplicate_schedule:${schedule.join(">")}`);
  }
  return duplicateIndex < terminalIndex ? "while_in_flight" : "after_terminal";
}

type DuplicateObservation = Readonly<{
  schedule: DuplicateSchedule;
  placement: DuplicatePlacement;
  key: string;
  actionExecuteCount: number;
  firstReplyTo: string;
  firstReceipt: ActionReceiptPayload;
  duplicateOutcome:
    | Readonly<{ kind: "receipt"; payload: ActionReceiptPayload; replyTo: string }>
    | Readonly<{ kind: "refusal"; code: string; detail: string }>;
  postTerminalReplay: Readonly<{ payload: ActionReceiptPayload; replyTo: string }> | undefined;
  sideEffects: readonly SideEffectRecord[];
}>;

function assertDuplicateInvariant(observation: DuplicateObservation): void {
  const label = observation.placement;
  const expectedExecuteCount = label === "after_terminal" ? 2 : 3;
  assert.equal(
    observation.actionExecuteCount,
    expectedExecuteCount,
    `duplicate_retry_or_missing_request:${label}:${observation.actionExecuteCount}`,
  );
  assert.equal(observation.firstReceipt.actionIdempotencyKey, observation.key, `duplicate_key_mismatch:${label}`);
  assert.ok(observation.sideEffects.length <= 1, `duplicate_side_effect:${label}:${observation.sideEffects.length}`);
  for (const effect of observation.sideEffects) {
    assert.equal(effect.actionIdempotencyKey, observation.key, `unexpected_side_effect_key:${label}`);
  }
  if (label === "after_terminal") {
    assert.equal(observation.sideEffects.length, 1, `missing_first_side_effect:${label}`);
    assert.equal(observation.firstReceipt.status, "succeeded", `first_receipt_status:${label}`);
    assert.equal(observation.duplicateOutcome.kind, "receipt", `duplicate_refused_after_terminal:${label}`);
    if (observation.duplicateOutcome.kind === "receipt") {
      assert.deepEqual(
        observation.duplicateOutcome.payload,
        observation.firstReceipt,
        `duplicate_receipt_differs:${label}`,
      );
      assert.notEqual(
        observation.duplicateOutcome.replyTo,
        observation.firstReplyTo,
        `duplicate_reply_reused_request_id:${label}`,
      );
    }
    return;
  }
  assert.equal(observation.sideEffects.length, 0, `in_flight_stall_side_effect:${label}`);
  assert.equal(observation.firstReceipt.status, "cancelled", `in_flight_receipt_status:${label}`);
  assert.equal(observation.duplicateOutcome.kind, "refusal", `duplicate_in_flight_not_refused:${label}`);
  if (observation.duplicateOutcome.kind === "refusal") {
    assert.equal(observation.duplicateOutcome.code, "invalid_state", `duplicate_refusal_code:${label}`);
    assert.ok(observation.duplicateOutcome.detail.length > 0, `duplicate_refusal_detail:${label}`);
  }
  const replay = observation.postTerminalReplay;
  assert.ok(replay !== undefined, `missing_post_terminal_replay:${label}`);
  if (replay !== undefined) {
    assert.deepEqual(replay.payload, observation.firstReceipt, `post_terminal_replay_differs:${label}`);
    assert.notEqual(replay.replyTo, observation.firstReplyTo, `post_terminal_replay_request_id:${label}`);
  }
}

async function runDuplicateScenario(schedule: DuplicateSchedule): Promise<DuplicateObservation> {
  const { host } = await launchBoundProbe();
  try {
    const placement = duplicatePlacement(schedule);
    const key = `act_duplicate_${placement}`;
    const payload = actionPayload({
      actionId: placement === "after_terminal" ? PROBE_ACTION_IDS.move : PROBE_ACTION_IDS.stall,
      arguments: placement === "after_terminal" ? { to: "duplicate_guard" } : {},
      actionIdempotencyKey: key,
      programId: "duplicate-race",
      nodeId: placement,
    });
    if (placement === "after_terminal") {
      const first = await host.executeAction(payload);
      const duplicate = await host.executeActionReply(payload);
      if (duplicate.type !== "action.receipt") {
        throw new Error(
          `duplicate_after_terminal_refused:${duplicate.type}:${duplicate.type === "error" ? duplicate.payload.code : ""}`,
        );
      }
      const sideEffects = await host.readSideEffects();
      const actionExecuteCount = host.sentFrames.filter(
        (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
          frame.type === "action.execute" && frame.payload.actionIdempotencyKey === key,
      ).length;
      await host.close();
      return {
        schedule,
        placement,
        key,
        actionExecuteCount,
        firstReplyTo: first.replyTo,
        firstReceipt: first.payload,
        duplicateOutcome: { kind: "receipt", payload: duplicate.payload, replyTo: duplicate.replyTo },
        postTerminalReplay: undefined,
        sideEffects,
      };
    }
    const firstOutcome = host.executeAction(payload);
    const duplicateOutcome = host.executeActionReply(payload);
    const stopOutcome = host.stop({ stopEpoch: 3, reason: "duplicate_in_flight" });
    const [first, duplicate, stop] = await Promise.all([firstOutcome, duplicateOutcome, stopOutcome]);
    if (duplicate.type !== "error") {
      throw new Error(`duplicate_in_flight_not_refused:${duplicate.type}`);
    }
    assert.equal(stop.payload.status, "cancelled");
    const replay = await host.executeActionReply(payload);
    if (replay.type !== "action.receipt") {
      throw new Error(`post_terminal_replay_refused:${replay.type}`);
    }
    const sideEffects = await host.readSideEffects();
    const actionExecuteCount = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" && frame.payload.actionIdempotencyKey === key,
    ).length;
    await host.close();
    return {
      schedule,
      placement,
      key,
      actionExecuteCount,
      firstReplyTo: first.replyTo,
      firstReceipt: first.payload,
      duplicateOutcome: { kind: "refusal", code: duplicate.payload.code, detail: duplicate.payload.detail },
      postTerminalReplay: { payload: replay.payload, replyTo: replay.replyTo },
      sideEffects,
    };
  } catch (error) {
    await host.close().catch(() => undefined);
    throw error;
  }
}

test("duplicate actionIdempotencyKey converges to one side effect in flight and after terminal", async () => {
  assert.deepEqual(
    DUPLICATE_SCHEDULES.map(duplicatePlacement).sort(),
    ["after_terminal", "while_in_flight"],
    "enumerator must cover both realizable duplicate delivery placements",
  );
  for (const schedule of DUPLICATE_SCHEDULES) {
    const observation = await runDuplicateScenario(schedule);
    assertDuplicateInvariant(observation);
  }
});

test("duplicate invariant falsifier rejects retries, duplicate effects and receipt divergence", () => {
  const firstReceipt: ActionReceiptPayload = {
    actionId: PROBE_ACTION_IDS.move,
    actionVersion: 1,
    catalogRevision: 1,
    actionIdempotencyKey: "act_synthetic_duplicate",
    programContext: { programId: "synthetic-duplicate", nodeId: "after" },
    status: "succeeded",
    result: { to: "synthetic" },
    postcondition: { satisfied: true },
    worldRevision: 11,
  };
  const effect: SideEffectRecord = {
    actionId: firstReceipt.actionId,
    actionIdempotencyKey: firstReceipt.actionIdempotencyKey,
    arguments: { to: "synthetic" },
  };
  const validAfterTerminal: DuplicateObservation = {
    schedule: ["first.sent", "first.terminal", "duplicate.sent"],
    placement: "after_terminal",
    key: firstReceipt.actionIdempotencyKey,
    actionExecuteCount: 2,
    firstReplyTo: "host_1",
    firstReceipt,
    duplicateOutcome: { kind: "receipt", payload: firstReceipt, replyTo: "host_3" },
    postTerminalReplay: undefined,
    sideEffects: [effect],
  };
  assert.doesNotThrow(() => assertDuplicateInvariant(validAfterTerminal));

  const cancelledReceipt: ActionReceiptPayload = {
    ...firstReceipt,
    status: "cancelled",
    code: "stopped_before_effect",
    postcondition: { satisfied: false },
    worldRevision: 10,
  };
  const validInFlight: DuplicateObservation = {
    schedule: ["first.sent", "duplicate.sent", "first.terminal"],
    placement: "while_in_flight",
    key: cancelledReceipt.actionIdempotencyKey,
    actionExecuteCount: 3,
    firstReplyTo: "host_1",
    firstReceipt: cancelledReceipt,
    duplicateOutcome: { kind: "refusal", code: "invalid_state", detail: "a stall action is already in flight" },
    postTerminalReplay: { payload: cancelledReceipt, replyTo: "host_4" },
    sideEffects: [],
  };
  assert.doesNotThrow(() => assertDuplicateInvariant(validInFlight));

  const mutations: readonly [string, DuplicateObservation][] = [
    ["duplicate_retry_or_missing_request", { ...validAfterTerminal, actionExecuteCount: 3 }],
    ["duplicate_side_effect", { ...validAfterTerminal, sideEffects: [effect, effect] }],
    [
      "duplicate_receipt_differs",
      {
        ...validAfterTerminal,
        duplicateOutcome: {
          kind: "receipt",
          payload: { ...firstReceipt, status: "rejected" },
          replyTo: "host_3",
        },
      },
    ],
    [
      "duplicate_reply_reused_request_id",
      {
        ...validAfterTerminal,
        duplicateOutcome: { kind: "receipt", payload: firstReceipt, replyTo: "host_1" },
      },
    ],
    [
      "duplicate_in_flight_not_refused",
      {
        ...validInFlight,
        duplicateOutcome: { kind: "receipt", payload: cancelledReceipt, replyTo: "host_3" },
      },
    ],
  ];
  for (const [pattern, mutated] of mutations) {
    assert.throws(() => assertDuplicateInvariant(mutated), new RegExp(pattern), pattern);
  }
});

test("undeclared actionVersion is refused before effect or cache mutation", async () => {
  const { host } = await launchBoundProbe();
  try {
    const sideEffectsBefore = await host.readSideEffects();
    const reply = await host.executeActionReply(
      actionPayload({
        actionId: PROBE_ACTION_IDS.move,
        actionVersion: 2,
        arguments: { to: "stale_version" },
        actionIdempotencyKey: "act_stale_version",
        programId: "catalog-race",
        nodeId: "stale",
      }),
    );
    assert.equal(reply.type, "error", "undeclared actionVersion must be explicitly refused");
    if (reply.type === "error") {
      assert.equal(reply.payload.code, "action_version_unavailable");
      assert.ok(reply.payload.detail.length > 0);
    }
    assert.equal((await host.readSideEffects()).length, sideEffectsBefore.length);
  } finally {
    await host.close().catch(() => undefined);
  }
});

test("idempotency key reuse with a different action binding is refused without a second effect", async () => {
  const { host } = await launchBoundProbe();
  try {
    const key = "act_idempotency_binding";
    const firstPayload = actionPayload({
      actionId: PROBE_ACTION_IDS.move,
      arguments: { to: "first_binding" },
      actionIdempotencyKey: key,
      programId: "idempotency-binding",
      nodeId: "first",
    });
    const first = await host.executeAction(firstPayload);
    const sideEffectsAfterFirst = await host.readSideEffects();
    assert.equal(sideEffectsAfterFirst.length, 1);

    const actionConflict = await host.executeActionReply({
      ...firstPayload,
      actionId: PROBE_ACTION_IDS.resolve,
      arguments: {},
    });
    assert.equal(actionConflict.type, "error", "key reuse for another action must be refused explicitly");
    if (actionConflict.type === "error") assert.equal(actionConflict.payload.code, "idempotency_key_conflict");

    const argumentConflict = await host.executeActionReply({
      ...firstPayload,
      arguments: { to: "different_binding" },
    });
    assert.equal(argumentConflict.type, "error", "key reuse with different arguments must be refused explicitly");
    if (argumentConflict.type === "error") assert.equal(argumentConflict.payload.code, "idempotency_key_conflict");

    assert.equal((await host.readSideEffects()).length, sideEffectsAfterFirst.length);
    const replay = await host.executeAction(firstPayload);
    assert.deepEqual(replay.payload, first.payload);
    assert.notEqual(replay.replyTo, first.replyTo);
    assert.equal((await host.readSideEffects()).length, sideEffectsAfterFirst.length);
  } finally {
    await host.close().catch(() => undefined);
  }
});

type CrashSettlementObservation = Readonly<{
  outcome: "rejected" | "resolved";
  errorMessage: string | undefined;
  expectedErrorPrefix: string;
  actionExecuteCount: number;
  sideEffectCount: number;
  processAliveAfterClose: boolean;
  closeExitCode: number | null;
}>;

function assertFailureSettlement(observation: CrashSettlementObservation): void {
  const label = observation.expectedErrorPrefix;
  assert.equal(observation.outcome, "rejected", `crash_resolved_as_success:${label}`);
  assert.ok(
    observation.errorMessage?.startsWith(observation.expectedErrorPrefix) === true,
    `crash_error_not_named:${label}:${String(observation.errorMessage)}`,
  );
  assert.equal(observation.actionExecuteCount, 1, `crash_automatic_retry:${label}`);
  assert.ok(observation.sideEffectCount <= 1, `crash_duplicate_side_effect:${label}:${observation.sideEffectCount}`);
  assert.equal(observation.processAliveAfterClose, false, `crash_orphan_process:${label}`);
}

async function captureSettlement(
  promise: Promise<unknown>,
): Promise<Readonly<{ kind: "rejected" | "resolved"; message?: string }>> {
  try {
    await promise;
    return { kind: "resolved" };
  } catch (error) {
    return { kind: "rejected", message: error instanceof Error ? error.message : String(error) };
  }
}

function processAlive(pid: number | undefined): boolean {
  if (pid === undefined) throw new Error("missing_child_pid");
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

test("fake adapter crash before receipt fails pending action closed with no retry or orphan", async () => {
  const { host } = await launchBoundProbe();
  try {
    const before = await host.readSideEffects();
    const key = "act_crash_1";
    const payload = actionPayload({
      actionId: PROBE_ACTION_IDS.crash,
      actionIdempotencyKey: key,
      programId: "crash-race",
      nodeId: "crash",
    });
    const settlement = await captureSettlement(host.executeAction(payload));
    const after = await host.readSideEffects();
    const actionExecuteCount = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" && frame.payload.actionIdempotencyKey === key,
    ).length;
    const followUp = await captureSettlement(
      host.executeAction(
        actionPayload({
          actionId: PROBE_ACTION_IDS.move,
          arguments: { to: "must_not_send" },
          actionIdempotencyKey: "act_crash_follow_up",
          programId: "crash-race",
          nodeId: "follow-up",
        }),
      ),
    );
    const actionExecuteCountAfterFollowUp = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> => frame.type === "action.execute",
    ).length;
    const pid = host.pid;
    const closeExitCode = await host.close();
    const observation: CrashSettlementObservation = {
      outcome: settlement.kind,
      errorMessage: settlement.message,
      expectedErrorPrefix: "fake_adapter_exited_unexpectedly:",
      actionExecuteCount,
      sideEffectCount: after.length - before.length,
      processAliveAfterClose: processAlive(pid),
      closeExitCode,
    };
    assertFailureSettlement(observation);
    assert.equal(followUp.kind, "rejected", "host_must_fail_closed_after_crash");
    assert.equal(actionExecuteCountAfterFollowUp, 1, "no_new_frame_after_crash");
    assert.equal(observation.sideEffectCount, 1, "crash_recorded_one_effect_before_exit");
    assert.equal(closeExitCode, 86, "crash_exit_code");
  } finally {
    await host.close().catch(() => undefined);
  }
});

test("SIGKILL while action request is pending rejects closed and tears down promptly", async () => {
  const { host } = await launchBoundProbe();
  try {
    const key = "act_sigkill_1";
    const pending = captureSettlement(
      host.executeAction(
        actionPayload({
          actionId: PROBE_ACTION_IDS.stall,
          actionIdempotencyKey: key,
          programId: "sigkill-race",
          nodeId: "stall",
        }),
      ),
    );
    const pid = host.pid;
    host.kill("SIGKILL");
    const settlement = await pending;
    const sideEffects = await host.readSideEffects();
    const actionExecuteCount = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" && frame.payload.actionIdempotencyKey === key,
    ).length;
    const teardownStartedAt = performance.now();
    const closeExitCode = await host.close();
    const teardownMs = performance.now() - teardownStartedAt;
    const observation: CrashSettlementObservation = {
      outcome: settlement.kind,
      errorMessage: settlement.message,
      expectedErrorPrefix: "fake_adapter_exited_unexpectedly:",
      actionExecuteCount,
      sideEffectCount: sideEffects.length,
      processAliveAfterClose: processAlive(pid),
      closeExitCode,
    };
    assertFailureSettlement(observation);
    assert.equal(observation.sideEffectCount, 0);
    assert.notEqual(closeExitCode, 0, "sigkill_not_clean_exit");
    assert.ok(teardownMs < 1_000, `sigkill_teardown_slow:${teardownMs.toFixed(1)}ms`);
  } finally {
    await host.close().catch(() => undefined);
  }
});

test("stdin pipe close while action pending settles pending request as explicit teardown error", async () => {
  const { host } = await launchBoundProbe();
  try {
    const key = "act_pipe_close_1";
    const pending = captureSettlement(
      host.executeAction(
        actionPayload({
          actionId: PROBE_ACTION_IDS.stall,
          actionIdempotencyKey: key,
          programId: "pipe-close-race",
          nodeId: "stall",
        }),
      ),
    );
    const pid = host.pid;
    const actionExecuteCount = host.sentFrames.filter(
      (frame): frame is GameAdapterWireMessageOf<"action.execute"> =>
        frame.type === "action.execute" && frame.payload.actionIdempotencyKey === key,
    ).length;
    const teardownStartedAt = performance.now();
    const closeExitCode = await host.close();
    const settlement = await pending;
    const teardownMs = performance.now() - teardownStartedAt;
    const observation: CrashSettlementObservation = {
      outcome: settlement.kind,
      errorMessage: settlement.message,
      expectedErrorPrefix: "fake_adapter_closed",
      actionExecuteCount,
      sideEffectCount: 0,
      processAliveAfterClose: processAlive(pid),
      closeExitCode,
    };
    assertFailureSettlement(observation);
    assert.equal(closeExitCode, 0, "pipe_close_clean_exit");
    assert.ok(teardownMs < 1_500, `pipe_close_teardown_slow:${teardownMs.toFixed(1)}ms`);
  } finally {
    await host.close().catch(() => undefined);
  }
});

test("crash settlement falsifier rejects resolved outcomes, timeout errors, retries, duplicate effects and orphans", () => {
  const valid: CrashSettlementObservation = {
    outcome: "rejected",
    errorMessage: "fake_adapter_exited_unexpectedly:86",
    expectedErrorPrefix: "fake_adapter_exited_unexpectedly:",
    actionExecuteCount: 1,
    sideEffectCount: 1,
    processAliveAfterClose: false,
    closeExitCode: 86,
  };
  assert.doesNotThrow(() => assertFailureSettlement(valid));
  const mutations: readonly [string, CrashSettlementObservation][] = [
    ["crash_resolved_as_success", { ...valid, outcome: "resolved" }],
    ["crash_error_not_named", { ...valid, errorMessage: "host_request_timeout:action.execute" }],
    ["crash_automatic_retry", { ...valid, actionExecuteCount: 2 }],
    ["crash_duplicate_side_effect", { ...valid, sideEffectCount: 2 }],
    ["crash_orphan_process", { ...valid, processAliveAfterClose: true }],
  ];
  for (const [pattern, mutated] of mutations) {
    assert.throws(() => assertFailureSettlement(mutated), new RegExp(pattern), pattern);
  }
});

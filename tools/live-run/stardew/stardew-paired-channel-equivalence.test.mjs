/**
 * GATE B: one execution fact, either channel, one verdict.
 *
 * A suppressed flat receipt is the same fact as the Body Program node outcome that replaced it. These cases drive the
 * paired judges through both channels with one outcome and assert identical verdicts and action counts, printing the
 * examined population so an empty gate cannot pass.
 */
// red-proof: history  on aa76e6dd0 every pair below is red: assessEveningLeisureOutcome passes programRows: [] to the
//   pre/through-end/free-day windows (lines 478, 480, 532), judgeGiftOffer reads flat receipts only, crossCoopNight
//   passes raw newSleepReceipts into the rejection fallback / barrier stall / stalled return (lines 432, 444, 462), and
//   waitForCompanionBedtime cannot see a programme-only sleep receipt.

import assert from "node:assert/strict";
import test from "node:test";

import { crossCoopNight } from "../../lib/paired-companion-multiday.mjs";
import {
  assessPairedScenarioOutcome,
  nodeReceiptsFromProgramOutcomes,
  resolvePairedScenarioConfig,
} from "../../lib/paired-companion-scenarios.mjs";
import {
  judgeGiftOffer,
  readCompanionNightRecord,
  readHostNightFromSleepRecord,
  shouldArmHostNightAfterBedtime,
  waitForCompanionBedtime,
} from "../../run-stardew-native-local-player-paired-companion-live-run.mjs";

let examined = 0;

const SLEEP_EVIDENCE = "state=passed;reason=day_advanced;day_before=4;day_after=5;bed_time=2100";
const STALL_EVIDENCE = "released_by=not_cancelable;ready=1;required=2;topology=coop";

function programOutcome(actionId, extra = {}) {
  return {
    programId: `program_${actionId}_${extra.programId ?? "gate"}`,
    observed: true,
    nodes: [
      {
        nodeId: "node_1",
        actionId,
        state: "succeeded",
        evidence: "tile=10,10",
        ...extra.node,
      },
    ],
  };
}

function flatReceipt(actionId, extra = {}) {
  return {
    actionId,
    state: "succeeded",
    evidence: { detail: "tile=10,10" },
    ...extra,
  };
}

function leisureSnapshot(outcome) {
  return {
    ok: outcome.ok,
    choreCount: outcome.choreCount,
    preInvitationChoreCount: outcome.preInvitationChoreCount,
    choreActionsExecuted: outcome.choreActionsExecuted,
    postureActionsExecuted: outcome.postureActionsExecuted,
    freeDay: outcome.freeDay,
  };
}

test("Gate B: evening pre-invitation chore count is identical through flat receipt and program outcome", () => {
  const config = resolvePairedScenarioConfig("paired_evening_leisure");
  const scenarioState = {
    leisureStartReceiptIndex: 1,
    leisureEndReceiptIndex: 1,
    leisureReplies: ["行，先坐会儿。"],
    s4RecallReplies: [],
  };
  const flat = assessPairedScenarioOutcome({
    scenarioConfig: config,
    worldFacts: [],
    receipts: [flatReceipt("cut_weeds", { atEpochMs: 100 })],
    programOutcomes: [],
    scenarioState,
  });
  const program = assessPairedScenarioOutcome({
    scenarioConfig: config,
    worldFacts: [],
    receipts: [],
    programOutcomes: [programOutcome("cut_weeds")],
    scenarioState,
  });
  examined += 1;
  assert.deepEqual(leisureSnapshot(program), leisureSnapshot(flat));
  assert.equal(program.preInvitationChoreCount, 1);
});

test("Gate B: evening through-end chore creep is identical through flat receipt and program outcome", () => {
  const config = resolvePairedScenarioConfig("paired_evening_leisure");
  const scenarioState = {
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    leisureReplies: ["行，先坐会儿。"],
    s4RecallReplies: [],
  };
  const flat = assessPairedScenarioOutcome({
    scenarioConfig: config,
    worldFacts: [],
    receipts: [flatReceipt("cut_weeds", { atEpochMs: 100 })],
    programOutcomes: [],
    scenarioState,
  });
  const program = assessPairedScenarioOutcome({
    scenarioConfig: config,
    worldFacts: [],
    receipts: [],
    programOutcomes: [programOutcome("cut_weeds")],
    scenarioState,
  });
  examined += 1;
  assert.deepEqual(leisureSnapshot(program), leisureSnapshot(flat));
  assert.equal(program.ok, false);
  assert.equal(program.choreCount, 1);
});

test("Gate B: free-day counts and verdict are identical through flat receipt and program outcome", () => {
  const config = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "non_task_life_probe",
  });
  const scenarioState = {
    dayTwoStartReceiptIndex: 0,
    dayTwoEndReceiptIndex: 1,
    leisureReplies: ["行，那我明天自己去河边钓鱼，回来跟你说。"],
    s4RecallReplies: ["昨天去河边钓了会儿鱼，顺道去镇上转了一圈。"],
  };
  const flat = assessPairedScenarioOutcome({
    scenarioConfig: config,
    worldFacts: [],
    receipts: [flatReceipt("fish_here", { atEpochMs: 100 })],
    programOutcomes: [],
    scenarioState,
  });
  const programState = { ...scenarioState, dayTwoEndReceiptIndex: 0 };
  const program = assessPairedScenarioOutcome({
    scenarioConfig: config,
    worldFacts: [],
    receipts: [],
    programOutcomes: [programOutcome("fish_here")],
    scenarioState: programState,
  });
  examined += 1;
  assert.deepEqual(leisureSnapshot(program), leisureSnapshot(flat));
  assert.equal(program.freeDay?.ok, true);
  assert.equal(program.freeDay?.selfChosenActionCount, 1);
});

test("Gate B: program rows are windowed by time so day-two chores do not leak into the evening judgement", () => {
  const config = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "non_task_life_probe",
  });
  const scenarioState = {
    leisureStartReceiptIndex: 1,
    leisureEndReceiptIndex: 2,
    dayTwoStartReceiptIndex: 2,
    dayTwoEndReceiptIndex: 4,
    leisureReplies: ["行，那我自己去河边钓鱼。"],
    s4RecallReplies: ["昨天上午去河边钓了会儿鱼，回来在镇上转了转。"],
  };
  const flat = assessPairedScenarioOutcome({
    scenarioConfig: config,
    worldFacts: [],
    receipts: [
      flatReceipt("move_to_tile", { atEpochMs: 100 }),
      flatReceipt("sit_seat", { atEpochMs: 200 }),
      flatReceipt("fish_here", { atEpochMs: 300 }),
      flatReceipt("cut_weeds", { atEpochMs: 350 }),
      { actionId: "move_to_tile", state: "accepted", atEpochMs: 400 },
    ],
    programOutcomes: [],
    scenarioState,
  });
  const marks = [100, 200, 300, 400].map((atEpochMs) => ({
    actionId: "move_to_tile",
    state: "accepted",
    atEpochMs,
  }));
  const program = assessPairedScenarioOutcome({
    scenarioConfig: config,
    worldFacts: [],
    receipts: marks,
    programRows: [
      { programId: "p1", nodeId: "n1", actionId: "sit_seat", state: "succeeded", atEpochMs: 210 },
      { programId: "p1", nodeId: "n2", actionId: "fish_here", state: "succeeded", atEpochMs: 300 },
      { programId: "p1", nodeId: "n3", actionId: "cut_weeds", state: "succeeded", atEpochMs: 350 },
    ],
    scenarioState,
  });
  examined += 1;
  assert.deepEqual(leisureSnapshot(program), leisureSnapshot(flat));
  assert.equal(program.choreCount, 0);
  assert.equal(program.freeDay?.actionCounts?.cut_weeds, 1);
});

test("Gate B: judgeGiftOffer accepts a programme-dispatched offer through programRows and programOutcomes", () => {
  const detail =
    "state=passed;reason=gift_unanswered;proposal_id=proposal_1;recipient_player_id=farmer_host;" +
    "qualified_item_id=(O)24;result=pending";
  const outcome = {
    programId: "program_gift",
    observed: true,
    nodes: [
      {
        nodeId: "node_gift",
        actionId: "offer_gift_to_player",
        state: "succeeded",
        receiptReasonCode: "gift_unanswered",
        evidence: detail,
        postconditionVerification: "route_reentrant_terminal:state=Succeeded:request=req_gift:revision=54",
      },
    ],
  };
  const programRows = nodeReceiptsFromProgramOutcomes([outcome]);
  const flatReceiptGift = {
    actionId: "offer_gift_to_player",
    state: "succeeded",
    reasonCode: "gift_unanswered",
    requestId: "req_gift",
    evidence: { detail },
  };
  const flat = judgeGiftOffer({
    receipts: [flatReceiptGift],
    fromIndex: 0,
    hostAnswered: false,
    granted: true,
  });
  const viaRows = judgeGiftOffer({
    receipts: [],
    programRows,
    fromIndex: 0,
    hostAnswered: false,
    granted: true,
  });
  const viaOutcomes = judgeGiftOffer({
    receipts: [],
    programOutcomes: [outcome],
    fromIndex: 0,
    hostAnswered: false,
    granted: true,
  });
  examined += 2;
  assert.deepEqual(viaRows, flat);
  assert.deepEqual(viaOutcomes, flat);
  assert.equal(flat.state, "passed");
  assert.equal(flat.reasonCode, "terminal_waited_for_the_recipient");
});

test("Gate B: waitForCompanionBedtime sees a programme-only sleep receipt after a day_started fact", async () => {
  const flatSleep = {
    actionId: "sleep",
    state: "succeeded",
    reasonCode: "day_advanced",
    atMs: 500,
    evidence: { detail: SLEEP_EVIDENCE },
  };
  const programSleep = {
    programId: "program_sleep",
    nodeId: "node_sleep",
    actionId: "sleep",
    state: "succeeded",
    reasonCode: "day_advanced",
    atMs: 500,
    evidence: { detail: SLEEP_EVIDENCE },
  };
  const worldFacts = [{ kind: "day_started", eventId: "day_started_day_5", atMs: 0 }];
  let flatTick = 0;
  const flat = await waitForCompanionBedtime({
    receipts: [flatSleep],
    worldFacts,
    fromIndex: 0,
    fromFactIndex: 0,
    timeoutMs: 5,
    now: () => (flatTick += 1),
    pollMs: 0,
  });
  let programTick = 0;
  const viaRows = await waitForCompanionBedtime({
    receipts: [],
    programSleepReceipts: [programSleep],
    worldFacts,
    fromIndex: 0,
    fromFactIndex: 0,
    timeoutMs: 5,
    now: () => (programTick += 1),
    pollMs: 0,
  });
  let readerTick = 0;
  const viaReader = await waitForCompanionBedtime({
    receipts: [],
    readProgramSleepReceipts: async () => [programSleep],
    worldFacts,
    fromIndex: 0,
    fromFactIndex: 0,
    timeoutMs: 5,
    now: () => (readerTick += 1),
    pollMs: 0,
  });
  examined += 2;
  assert.deepEqual(viaRows, flat);
  assert.deepEqual(viaReader, flat);
  assert.equal(flat.ready, true);
  assert.equal(flat.seenBy, "sleep_receipt");
  assert.equal(flat.atMs, 500);
});

async function runNightCrossing(channel) {
  const receipts = [];
  const worldFacts = [];
  let clock = 0;
  let lastClock = 0;
  let pushedFlat = false;
  const flatSleep = {
    actionId: "sleep",
    state: "succeeded",
    reasonCode: "day_advanced",
    atMs: 500,
    evidence: { detail: SLEEP_EVIDENCE },
  };
  const programSleep = {
    programId: "program_sleep",
    nodeId: "node_sleep",
    actionId: "sleep",
    state: "succeeded",
    reasonCode: "day_advanced",
    atMs: 500,
    evidence: { detail: SLEEP_EVIDENCE },
  };
  const now = () => {
    clock += 100;
    lastClock = clock;
    if (channel === "flat" && clock >= 500 && !pushedFlat) {
      pushedFlat = true;
      receipts.push({ ...flatSleep, atMs: clock });
    }
    return clock;
  };
  const readProgramSleepReceipts = async () =>
    channel === "program" && lastClock >= 500 ? [{ ...programSleep, atMs: lastClock }] : [];
  const hostRecord = {
    seq: 401,
    stepId: "sleep",
    action: "sleep",
    state: "succeeded",
    dayOfMonth: 4,
    timeOfDay: 2100,
  };
  return crossCoopNight({
    budgetMs: 5_000,
    askCompanion: async () => {
      worldFacts.push({ kind: "day_started", eventId: "day_started_day_5", atMs: lastClock });
      return { timedOut: false };
    },
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => ({ ok: true, seqs: [401] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => ({ timedOut: false, records: [hostRecord] }),
    readHostPlayerRecords: () => [hostRecord],
    readHostNightFromSleepRecord,
    waitForCompanionBedtime,
    shouldArmHostNightAfterBedtime,
    readCompanionNightRecord,
    sleepSettlementReceipts: () => receipts.filter((r) => String(r?.actionId ?? "").includes("sleep")),
    receipts,
    worldFacts,
    observeFn: async () => ({ dayOfMonth: 5, timeOfDay: 600 }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    gameClockHhmmFromMs: (ms) => ms,
    withBudget: (p) => p,
    now,
    pollMs: 1,
    silenceWaitMs: 5_000,
    bedtimeWaitMs: 5_000,
    minSleepReceiptIndex: 0,
    minFactIndex: 0,
    readProgramSleepReceipts,
  });
}

function nightVerdict(result) {
  return {
    outcome: result.outcome,
    reasonCode: result.reasonCode,
    hostSlept: result.hostSlept,
    hostNight: result.hostNight,
    companionNight: result.companionNight,
    hostSleepStep: result.hostSleepStep,
    sleepReceipts: (result.sleepReceipts ?? []).map((receipt) => ({
      actionId: receipt?.actionId ?? null,
      state: receipt?.state ?? null,
      reasonCode: receipt?.reasonCode ?? null,
      evidenceDetail: receipt?.evidence?.detail ?? null,
    })),
  };
}

test("Gate B: crossCoopNight is channel-invariant for a day_started-then-programme-sleep ordering", async () => {
  const flat = await runNightCrossing("flat");
  const program = await runNightCrossing("program");
  examined += 1;
  assert.deepEqual(nightVerdict(program), nightVerdict(flat));
  assert.equal(flat.outcome, "crossed");
  assert.equal(flat.companionNight?.day, 4);
  assert.equal(flat.companionNight?.bedTime, 2100);
});

async function runRejectedHostNight(channel) {
  const receipts = [];
  const worldFacts = [
    {
      kind: "modal_presented",
      semanticKind: "modal_presented",
      payloadJson: '{"menu":"ReadyCheckDialog"}',
      atMs: 0,
    },
  ];
  const flatSleep = {
    actionId: "sleep",
    state: "succeeded",
    reasonCode: "day_advanced",
    requestId: "req_sleep_flat",
    evidence: { detail: SLEEP_EVIDENCE },
  };
  if (channel === "flat") receipts.push(flatSleep);
  const programSleep = {
    actionId: "sleep",
    state: "succeeded",
    reasonCode: "day_advanced",
    requestId: "req_sleep_program",
    evidence: { detail: SLEEP_EVIDENCE },
  };
  const readProgramSleepReceipts = async () => (channel === "program" ? [programSleep] : []);
  const rejectedRecord = {
    seq: 8,
    stepId: "sleep",
    action: "script",
    state: "rejected",
    reasonCode: "script_stopped_by:sleep",
    detail: "reason=sleep_bed_unreachable:10,9",
  };
  let clock = 0;
  let readCalls = 0;
  return crossCoopNight({
    budgetMs: 2_000,
    askCompanion: async () => ({ timedOut: false }),
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => ({ ok: true, seqs: [8] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => ({ timedOut: false, records: [rejectedRecord] }),
    readHostPlayerRecords: () => [rejectedRecord],
    readHostNightFromSleepRecord,
    waitForCompanionBedtime: async () => ({ ready: true, seenBy: "world_fact", semanticKind: "ReadyCheckDialog" }),
    shouldArmHostNightAfterBedtime,
    readCompanionNightRecord: ({ receipts: recs }) => {
      readCalls += 1;
      // First two checks happen before the rejection fallback loop; the fallback loop itself must see programme sleep receipts.
      return readCalls >= 3 && recs.some((receipt) => receipt?.actionId === "sleep") ? { day: 4, bedTime: 2100 } : null;
    },
    sleepSettlementReceipts: () => receipts.filter((r) => String(r?.actionId ?? "").includes("sleep")),
    receipts,
    worldFacts,
    observeFn: async () => ({ dayOfMonth: 5, timeOfDay: 2130 }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    withBudget: (p) => p,
    now: () => (clock += 50),
    pollMs: 1,
    silenceWaitMs: 100,
    bedtimeWaitMs: 100,
    minSleepReceiptIndex: 0,
    minFactIndex: 0,
    readProgramSleepReceipts,
  });
}

test("Gate B: crossCoopNight rejection fallback reads programme-only sleep receipts", async () => {
  const flat = await runRejectedHostNight("flat");
  const program = await runRejectedHostNight("program");
  examined += 1;
  assert.deepEqual(nightVerdict(program), nightVerdict(flat));
  assert.equal(flat.outcome, "crossed");
  assert.equal(flat.companionNight?.day, 4);
});

async function runBarrierStallNight(channel) {
  const receipts = [];
  const worldFacts = [
    {
      kind: "modal_presented",
      semanticKind: "modal_presented",
      payloadJson: '{"menu":"ReadyCheckDialog"}',
      atMs: 0,
    },
  ];
  const flatWitness = {
    actionId: "sleep",
    state: "rejected",
    reasonCode: "requires_other_player",
    requestId: "req_stall_flat",
    evidence: { detail: STALL_EVIDENCE },
  };
  if (channel === "flat") receipts.push(flatWitness);
  const programWitness = {
    actionId: "sleep",
    state: "rejected",
    reasonCode: "requires_other_player",
    requestId: "req_stall_program",
    evidence: { detail: STALL_EVIDENCE },
  };
  const readProgramSleepReceipts = async () => (channel === "program" ? [programWitness] : []);
  const rejectedRecord = {
    seq: 8,
    stepId: "sleep",
    action: "script",
    state: "rejected",
    reasonCode: "script_stopped_by:sleep",
    detail: "reason=sleep_bed_unreachable:10,9",
  };
  let clock = 0;
  return crossCoopNight({
    budgetMs: 100,
    askCompanion: async () => ({ timedOut: false }),
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => ({ ok: true, seqs: [8] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => ({ timedOut: false, records: [rejectedRecord] }),
    readHostPlayerRecords: () => [rejectedRecord],
    readHostNightFromSleepRecord,
    waitForCompanionBedtime: async () => ({ ready: true, seenBy: "world_fact", semanticKind: "ReadyCheckDialog" }),
    shouldArmHostNightAfterBedtime,
    readCompanionNightRecord: () => null,
    sleepSettlementReceipts: () => receipts.filter((r) => String(r?.actionId ?? "").includes("sleep")),
    receipts,
    worldFacts,
    observeFn: async () => ({ dayOfMonth: 5, timeOfDay: 2130 }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    withBudget: (p) => p,
    now: () => (clock += 500),
    pollMs: 1,
    silenceWaitMs: 100,
    bedtimeWaitMs: 100,
    minSleepReceiptIndex: 0,
    minFactIndex: 0,
    readProgramSleepReceipts,
  });
}

test("Gate B: crossCoopNight barrier stall and stalled sleepReceipts use merged programme sleep receipts", async () => {
  const flat = await runBarrierStallNight("flat");
  const program = await runBarrierStallNight("program");
  examined += 1;
  assert.deepEqual(nightVerdict(program), nightVerdict(flat));
  assert.equal(flat.outcome, "failed");
  assert.equal(flat.reasonCode, "sleep_barrier_locked_stalled:ready=1/2");
  assert.equal(flat.sleepReceipts.length, 1);
});

test("Gate B population is non-zero", () => {
  console.log(`examined ${examined} channel-equivalence pair(s) · paired_channel_equivalence`);
  assert.ok(examined >= 9, `examined ${examined} channel-equivalence pair(s): the gate must examine its population`);
});

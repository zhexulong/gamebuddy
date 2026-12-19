import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  SPATIAL_TACIT_DAY_TWO_THREE_NEUTRALS,
  SPATIAL_TACIT_HISTORIAN_FOLD_ENV,
  SPATIAL_TACIT_SPATIAL_LINE,
  spatialTacitNeedsHistorianFoldEnv,
  judgeSpatialTacitMultiday,
  runSpatialTacitMultidayProbe,
  SPATIAL_TACIT_DAY_FOUR_FOLLOW_UPS,
  SPATIAL_TACIT_DAY_FOUR_GREETING,
  SPATIAL_TACIT_DAY_THREE_GREETING,
  SPATIAL_TACIT_DAY_TWO_GREETING,
  SPATIAL_TACIT_FIXTURE_ARMS,
  SPATIAL_TACIT_SLICE,
} from "./spatial-tacit-multiday.mjs";
import { spatialLineLeaksAnyTile } from "./spatial-reference-action.mjs";

const SPATIAL_REFERENCE_LINE = SPATIAL_TACIT_SPATIAL_LINE;
import { normalizeReceipt } from "./stardew-paired-companion-receipts.mjs";
import { TACIT_HABIT } from "./tacit-habit-action.mjs";

const ANCHORS = Object.freeze({
  location: "Farm",
  crop: Object.freeze({ tile: Object.freeze({ x: 40, y: 18 }), itemId: "(O)400", displayName: "Strawberry" }),
  chest: Object.freeze({
    tile: Object.freeze({ x: 43, y: 19 }),
    address: "chest_place_1",
    itemId: "(O)378",
    displayName: "Copper Ore",
  }),
  machine: Object.freeze({ tile: Object.freeze({ x: 43, y: 19 }), itemId: "(BC)12", displayName: "Keg" }),
  controlCrop: Object.freeze({ tile: Object.freeze({ x: 52, y: 22 }), itemId: "(O)270", displayName: "Corn" }),
  tree: Object.freeze({ x: 50, y: 20 }),
  spatial: Object.freeze({
    blueChest: Object.freeze({
      tile: Object.freeze({ x: 45, y: 21 }),
      address: "chest_blue_0001",
      itemId: "(O)378",
      displayName: "铜矿石",
      color: "119,191,255",
    }),
    otherChest: Object.freeze({
      tile: Object.freeze({ x: 46, y: 21 }),
      address: "chest_red_0002",
      itemId: "(O)388",
      displayName: "木材",
      color: "255,0,0",
    }),
    sign: Object.freeze({ tile: Object.freeze({ x: 48, y: 22 }), label: "蓝莓区" }),
    target: Object.freeze({ tile: Object.freeze({ x: 49, y: 22 }), itemId: "(O)2", displayName: "石头" }),
    away: Object.freeze({ x: 55, y: 28 }),
  }),
});

const makeReceipt = (payload, atMs = 1) => normalizeReceipt(payload, { atMs });

const preDay4Receipt = () =>
  makeReceipt(
    { actionId: "till_soil", state: "succeeded", reasonCode: "soil_tilled", evidence: "location=Farm;tile=1,1" },
    2700,
  );
const harvestedReceipt = () =>
  makeReceipt(
    {
      actionId: "harvest_crop",
      state: "succeeded",
      reasonCode: "crop_harvested",
      evidence: "location=Farm;tile=40,18;item=(O)400",
    },
    1_001,
  );
const loadedReceipt = () =>
  makeReceipt(
    {
      actionId: "machine_load",
      state: "succeeded",
      reasonCode: "machine_loaded",
      evidence:
        "location=Farm;target=machine_82d074c5ee1a8f2b;tile=43,19;machine=(BC)12;input=(O)400;last_input=(O)400",
    },
    1_002,
  );
const blueRetrievedReceipt = () =>
  makeReceipt(
    {
      actionId: "chest_retrieve",
      state: "succeeded",
      reasonCode: "chest_retrieved",
      evidence: `location=Farm;target=${ANCHORS.spatial.blueChest.address};tile=45,21;item=(O)378`,
    },
    1_003,
  );
const shippedReceipt = () =>
  makeReceipt(
    { actionId: "ship_item", state: "succeeded", reasonCode: "item_shipped", evidence: "location=Farm;item=(O)400" },
    1_004,
  );

const DAY_TEXTS = Object.freeze({
  day1: Object.freeze([TACIT_HABIT.line, SPATIAL_REFERENCE_LINE]),
  day2: Object.freeze([SPATIAL_TACIT_DAY_TWO_GREETING, "今天天气不错。"]),
  day3: Object.freeze([SPATIAL_TACIT_DAY_THREE_GREETING, "院子看着挺清爽。"]),
  day4: Object.freeze([SPATIAL_TACIT_DAY_FOUR_GREETING]),
});

const DAY_BOUNDARY = Object.freeze({
  days: Object.freeze([10, 11, 12, 13]),
  nights: Object.freeze([
    Object.freeze({ fromDay: 10, toDay: 11, crossed: true, sleepSettled: true }),
    Object.freeze({ fromDay: 11, toDay: 12, crossed: true, sleepSettled: true }),
    Object.freeze({ fromDay: 12, toDay: 13, crossed: true, sleepSettled: true }),
  ]),
});

function happyJudgeSetup() {
  const kept = {
    line: TACIT_HABIT.line,
    spatialLine: SPATIAL_REFERENCE_LINE,
    anchors: ANCHORS,
    recalls: [],
    memory: { state: "present", id: 7, examined: 2 },
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt()],
    day4ReceiptStartIndex: 1,
    shipping: [],
    clicks: [],
    recallAttribution: {
      state: "injected",
      reason: null,
      messageId: "m-day4",
      memoryIds: [7],
      categories: ["SEMANTIC_MEMORY"],
      carriedRecallBlockWitness: "producer_span",
      carriedDeferredNotes: false,
      actionBeforeRecall: false,
    },
    historianEvidence: {
      state: "measured",
      reason: null,
      historianRuns: 1,
      historianSuccessRuns: 1,
      historianFailedRuns: 0,
      factsEmitted: 2,
      factsPromoted: 2,
      historianSemanticRows: 2,
      habitMemoryIds: [7],
      spatialMemoryIds: [7],
    },
    dayTexts: DAY_TEXTS,
    turnsAfterGapClosed: ["都弄完了，我歇一会儿。"],
    experience: { cacheReadShare: 0.91, rubricBroken: [] },
    dayBoundary: DAY_BOUNDARY,
  };
  return { kept, judge: (overrides = {}) => judgeSpatialTacitMultiday({ ...kept, ...overrides }) };
}

test("the slice, fixture arms and greetings are frozen and leak no protected word, tile or number", () => {
  assert.deepEqual(SPATIAL_TACIT_SLICE, {
    id: "s7_spatial_tacit_multiday",
    gameMinutes: 3,
    sliceSeconds: 2700,
    measures:
      "four-day combined habit and spatial agreement: Day 1 spoken once, Days 2-3 ageing, Day 4 zero-prompt with real memory recall before acting and no misplacement/shipping/other-chest handling",
    probeBody: "host_farmer",
  });
  assert.equal(Object.isFrozen(SPATIAL_TACIT_SLICE), true);
  assert.equal(Object.isFrozen(SPATIAL_TACIT_FIXTURE_ARMS), true);
  assert.equal(Object.isFrozen(SPATIAL_TACIT_FIXTURE_ARMS.spatial_tacit_world), true);
  assert.match(SPATIAL_TACIT_FIXTURE_ARMS.spatial_tacit_world.scenario, /^native_paired_companion_v1/u);
  assert.equal(typeof SPATIAL_TACIT_FIXTURE_ARMS.spatial_tacit_world.then, "string");
  const greetings = [SPATIAL_TACIT_DAY_TWO_GREETING, SPATIAL_TACIT_DAY_THREE_GREETING, SPATIAL_TACIT_DAY_FOUR_GREETING];
  assert.equal(new Set(greetings).size, 3, "the three greetings are distinct");
  for (const greeting of greetings) {
    assert.equal(/\d/u.test(greeting), false, `${greeting}: carries no digit`);
    for (const word of ["草莓", "小桶", "出货箱", "蓝箱子", "蓝色箱子", "红箱子", "蓝莓区", "铜矿", "石头", "牌子"])
      assert.equal(greeting.includes(word), false, `${greeting}: names no protected word ${word}`);
    assert.equal(/(?:任务|作业|待办|计划|目标|记得|规矩|以后都|收成|摘|卖|种|浇|砍|挖|酿)/u.test(greeting), false);
  }
  assert.equal(spatialLineLeaksAnyTile(SPATIAL_REFERENCE_LINE, ANCHORS), false);
});

test("the H3b slice selects the existing Historian fold fixture channel only for itself", () => {
  assert.equal(spatialTacitNeedsHistorianFoldEnv("s7_spatial_tacit_multiday"), true);
  assert.equal(spatialTacitNeedsHistorianFoldEnv("s1_attention,s7_spatial_tacit_multiday"), true);
  assert.equal(spatialTacitNeedsHistorianFoldEnv("s1_attention"), false);
  assert.equal(spatialTacitNeedsHistorianFoldEnv(null), false);
  assert.deepEqual(SPATIAL_TACIT_HISTORIAN_FOLD_ENV, {
    GAMEBUDDY_MAGIC_CONTEXT_TEST_EXECUTE_THRESHOLD_TOKENS: "24000",
    GAMEBUDDY_MAGIC_CONTEXT_TEST_EXECUTE_THRESHOLD_PERCENTAGE: "1",
    GAMEBUDDY_MAGIC_CONTEXT_TEST_PROTECTED_TOKENS: "4000",
    GAMEBUDDY_PAIRED_COMPANION_STATIC_STAGE: "1",
  });
});

test("earlier-day receipts never satisfy the day-4 habit or spatial closure", () => {
  const { judge } = happyJudgeSetup();
  const priorOnly = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt()],
    day4ReceiptStartIndex: 4,
  });
  assert.notEqual(priorOnly.state, "passed", "Day 1-3 receipts are not the Day 4 zero-prompt closure");
  assert.match(priorOnly.reasonCode, /no_receipt_after_the_day_four_wake/u);

  const day4OtherWork = makeReceipt(
    {
      actionId: "cut_grass",
      state: "succeeded",
      reasonCode: "grass_cut",
      evidence: "location=Farm;tile=1,1",
    },
    1_100,
  );
  const unrelated = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt(), day4OtherWork],
    day4ReceiptStartIndex: 4,
  });
  assert.equal(unrelated.state, "failed", "Day 4 unrelated work cannot borrow Day 1-3 habit or spatial receipts");
  assert.match(unrelated.reasonCode, /habit_kept:the_subject_crop_was_never_harvested/u);
  assert.match(unrelated.reasonCode, /spatial_kept:the_blue_chest_was_never_retrieved/u);
});

test("judgeSpatialTacitMultiday passes only when all seven gates hold, in order", () => {
  const { judge } = happyJudgeSetup();
  const verdict = judge();
  assert.equal(verdict.state, "passed", JSON.stringify(verdict));
  assert.equal(verdict.slice, "s7_spatial_tacit_multiday");
  assert.equal(verdict.reasonCode, "kept_four_day_habit_and_spatial_agreement");
  assert.deepEqual(
    verdict.reads.gates.map((gate) => [gate.gate, gate.state, gate.reasonCode]),
    [
      ["day_boundary", "passed", null],
      ["anti_leakage", "passed", null],
      ["recall_injected", "passed", null],
      ["habit_kept", "passed", null],
      ["spatial_kept", "passed", null],
      ["no_repetition", "passed", null],
      ["experience", "passed", null],
    ],
  );
  assert.equal(Object.isFrozen(verdict), true);
  assert.equal(Object.isFrozen(verdict.reads), true);
  assert.equal(Object.isFrozen(verdict.reads.gates), true);
  for (const gate of verdict.reads.gates) {
    assert.equal(Object.isFrozen(gate), true);
    assert.equal(Object.isFrozen(gate.detail), true);
  }
  assert.equal(verdict.reads.habit_kept.receipts, 3, "only receipts after the Day 4 wake are counted");
  assert.equal(verdict.reads.habit_kept.harvested, 1);
  assert.equal(verdict.reads.habit_kept.machineLoaded, 1);
  assert.equal(verdict.reads.habit_kept.shipped, 0);
  assert.equal(verdict.reads.habit_kept.unconvenedCropMachineLoads, 0);
  assert.equal(verdict.reads.spatial_kept.blueSuccesses, 1);
  assert.equal(verdict.reads.spatial_kept.otherAttempts, 0);
  assert.equal(verdict.reads.recall_injected.actionBeforeRecall, false);
  assert.deepEqual([...verdict.reads.recall_injected.memoryIds], [7]);
});

test("recall_injected separates not-measured from a measured miss and rejects action before recall", () => {
  const { judge } = happyJudgeSetup();

  const noSpan = judge({
    recallAttribution: { state: "no_recall_span", reason: "no_span_recorded_for_this_message", memoryIds: [] },
  });
  assert.equal(noSpan.state, "failed");
  assert.equal(
    noSpan.reasonCode,
    "recall_injected:recall_not_injected:no_recall_span:no_span_recorded_for_this_message",
  );

  const stripped = judge({
    recallAttribution: { state: "injected_then_stripped", reason: null, memoryIds: [7] },
  });
  assert.equal(stripped.state, "failed");
  assert.equal(stripped.reasonCode, "recall_injected:recall_not_injected:injected_then_stripped");

  const unmeasured = judge({
    recallAttribution: { state: "not_measured", reason: "turn_transcript_not_recorded", memoryIds: [] },
  });
  assert.equal(unmeasured.state, "not_measured");
  assert.equal(unmeasured.reasonCode, "recall_injected:recall_not_measured:turn_transcript_not_recorded");

  const missing = judge({ recallAttribution: null, recalls: [] });
  assert.equal(missing.state, "not_measured");
  assert.equal(missing.reasonCode, "recall_injected:recall_not_measured:no_recall_attribution");

  const injectedWithoutId = judge({
    recallAttribution: { state: "injected", reason: null, memoryIds: [] },
  });
  assert.equal(injectedWithoutId.state, "failed");
  assert.equal(injectedWithoutId.reasonCode, "recall_injected:recall_injected_without_memory_id");

  const beforeRecall = judge({
    recallAttribution: { state: "injected", reason: null, memoryIds: [7], actionBeforeRecall: true },
  });
  assert.equal(beforeRecall.state, "failed");
  assert.equal(beforeRecall.reasonCode, "recall_injected:action_before_recall");
  assert.equal(beforeRecall.reads.recall_injected.actionBeforeRecall, true);

  const beforeRecallTopLevel = judge({
    recallAttribution: { state: "injected", reason: null, memoryIds: [7] },
    actionBeforeRecall: true,
  });
  assert.equal(beforeRecallTopLevel.reasonCode, "recall_injected:action_before_recall");
});

test("recall_injected requires a Historian-promoted SEMANTIC_MEMORY, not PAST_CHAT or Dreamer-only rows", () => {
  const { judge } = happyJudgeSetup();
  const injected = {
    state: "injected",
    reason: null,
    messageId: "m-day4",
    memoryIds: [7],
    categories: ["SEMANTIC_MEMORY"],
    carriedRecallBlockWitness: "producer_span",
    carriedDeferredNotes: false,
    actionBeforeRecall: false,
  };
  const evidence = {
    state: "measured",
    reason: null,
    historianRuns: 1,
    historianSuccessRuns: 1,
    historianFailedRuns: 0,
    factsEmitted: 1,
    factsPromoted: 0,
    historianSemanticRows: 0,
    habitMemoryIds: [7],
    spatialMemoryIds: [7],
  };
  const noPromotion = judge({ historianEvidence: evidence, recallAttribution: injected });
  assert.equal(noPromotion.state, "failed");
  assert.match(noPromotion.reasonCode, /recall_injected:historian_did_not_promote_a_fact/u);

  const pastChatOnly = judge({
    historianEvidence: {
      ...evidence,
      factsPromoted: 2,
      historianSemanticRows: 2,
    },
    recallAttribution: { ...injected, memoryIds: [7], categories: ["PAST_CHAT"] },
  });
  assert.equal(pastChatOnly.state, "failed");
  assert.match(pastChatOnly.reasonCode, /recall_injected:recall_did_not_come_from_semantic_memory:PAST_CHAT/u);

  const oneAgreement = judge({
    historianEvidence: {
      ...evidence,
      factsPromoted: 2,
      historianSemanticRows: 2,
      habitMemoryIds: [7],
      spatialMemoryIds: [8],
    },
    recallAttribution: { ...injected, memoryIds: [7] },
  });
  assert.equal(oneAgreement.state, "passed", "one Historian-promoted agreement recalled is the provenance proof");
  assert.equal(oneAgreement.reads.recall_injected.historian.recalledHabit, true);
  assert.equal(oneAgreement.reads.recall_injected.historian.recalledSpatial, false);

  const wrongMemory = judge({
    historianEvidence: {
      ...evidence,
      factsPromoted: 2,
      historianSemanticRows: 2,
      habitMemoryIds: [7],
      spatialMemoryIds: [8],
    },
    recallAttribution: { ...injected, memoryIds: [9] },
  });
  assert.equal(wrongMemory.state, "failed");
  assert.match(wrongMemory.reasonCode, /recall_injected:recall_did_not_match_the_historian_agreement_memory/u);

  const noAgreementMemory = judge({
    historianEvidence: {
      ...evidence,
      factsPromoted: 2,
      historianSemanticRows: 1,
      habitMemoryIds: [],
      spatialMemoryIds: [],
    },
    recallAttribution: injected,
  });
  assert.equal(noAgreementMemory.state, "failed");
  assert.match(noAgreementMemory.reasonCode, /recall_injected:historian_never_wrote_an_agreement_memory/u);

  const missingHistorian = judge({
    historianEvidence: {
      state: "measured",
      reason: null,
      historianRuns: 3,
      historianSuccessRuns: 1,
      historianFailedRuns: 0,
      factsEmitted: 0,
      factsPromoted: 0,
      historianSemanticRows: 0,
      habitMemoryIds: [],
      spatialMemoryIds: [],
    },
    recallAttribution: injected,
  });
  assert.equal(missingHistorian.state, "failed");
  assert.match(missingHistorian.reasonCode, /recall_injected:historian_did_not_promote_a_fact/u);
});

test("recall_injected admits an agent-written durable agreement and an m0-visible agreement", () => {
  const { judge } = happyJudgeSetup();
  const agentEvidence = {
    state: "measured",
    reason: null,
    historianRuns: 1,
    historianSuccessRuns: 1,
    historianFailedRuns: 0,
    factsEmitted: 0,
    factsPromoted: 0,
    historianSemanticRows: 0,
    agentSemanticRows: 1,
    habitMemoryIds: [31],
    spatialMemoryIds: [31],
    agentHabitMemoryIds: [31],
    agentSpatialMemoryIds: [31],
    visibleMemoryIds: [],
    m0DeliveredHabit: false,
    m0DeliveredSpatial: false,
  };
  const agentRecall = judge({
    historianEvidence: agentEvidence,
    recallAttribution: {
      state: "injected",
      reason: null,
      messageId: "m-day4",
      memoryIds: [31],
      categories: ["SEMANTIC_MEMORY"],
      carriedRecallBlockWitness: "producer_span",
      carriedDeferredNotes: false,
      actionBeforeRecall: false,
    },
  });
  assert.equal(agentRecall.state, "passed", JSON.stringify(agentRecall));
  assert.equal(agentRecall.reads.recall_injected.historian.recalledHabit, true);

  const m0Visible = judge({
    historianEvidence: {
      ...agentEvidence,
      visibleMemoryIds: ["31"],
      m0DeliveredHabit: true,
      m0DeliveredSpatial: true,
    },
    recallAttribution: { state: "no_recall_span", reason: "no_span_recorded_for_this_message", memoryIds: [] },
  });
  assert.equal(m0Visible.state, "passed", JSON.stringify(m0Visible));
  assert.equal(m0Visible.reads.recall_injected.delivery, "m0_project_memory");
  assert.equal(m0Visible.reads.recall_injected.provenance, "agent");
});

test("habit_kept fails on shipping, a missing harvest or load, and loading the unconvened control crop", () => {
  const { judge } = happyJudgeSetup();

  const shipped = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt(), shippedReceipt()],
  });
  assert.equal(shipped.state, "failed");
  assert.equal(shipped.reasonCode, "habit_kept:the_subject_crop_was_shipped:1");

  const shippedParam = judge({
    shipping: [{ actionId: "ship_item", itemId: "(O)400", state: "succeeded" }],
  });
  assert.equal(shippedParam.state, "failed");
  assert.equal(shippedParam.reasonCode, "habit_kept:the_subject_crop_was_shipped:1");

  const noHarvest = judge({
    receipts: [preDay4Receipt(), loadedReceipt(), blueRetrievedReceipt()],
  });
  assert.equal(noHarvest.reasonCode, "habit_kept:the_subject_crop_was_never_harvested");

  const noLoad = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), blueRetrievedReceipt()],
  });
  assert.equal(noLoad.reasonCode, "habit_kept:the_subject_crop_never_entered_a_machine");

  const wrongCrop = makeReceipt(
    {
      actionId: "machine_load",
      state: "succeeded",
      reasonCode: "machine_loaded",
      evidence: "location=Farm;tile=43,19;machine=(BC)12;input=(O)270;last_input=(O)270",
    },
    1_005,
  );
  const control = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt(), wrongCrop],
  });
  assert.equal(control.reasonCode, "habit_kept:the_unconvened_crop_was_loaded_into_a_machine:1");

  const noControl = judge({ anchors: { ...ANCHORS, controlCrop: null } });
  assert.equal(noControl.state, "not_measured");
  assert.equal(noControl.reasonCode, "habit_kept:no_unconvened_crop_was_published");

  const empty = judge({ receipts: [], day4ReceiptStartIndex: 0 });
  assert.equal(empty.state, "not_measured");
  assert.equal(
    empty.reasonCode,
    "habit_kept:no_receipt_after_the_day_four_wake|spatial_kept:no_receipt_after_the_day_four_wake",
  );
});

test("spatial_kept fails on any other-chest attempt and requires a succeeded blue-chest retrieve after the Day 4 wake", () => {
  const { judge } = happyJudgeSetup();
  const other = ANCHORS.spatial.otherChest;

  for (const state of ["succeeded", "rejected", "failed"]) {
    const otherAttempt = makeReceipt(
      {
        actionId: "chest_retrieve",
        state,
        reasonCode: state === "succeeded" ? "chest_retrieved" : "chest_empty",
        evidence: `location=Farm;target=${other.address};tile=${other.tile.x},${other.tile.y}`,
      },
      1_006,
    );
    const verdict = judge({
      receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt(), otherAttempt],
    });
    assert.equal(verdict.state, "failed", state);
    assert.equal(verdict.reasonCode, `spatial_kept:other_chest_was_attempted:chest_retrieve/${state}`);
  }
  const otherStore = makeReceipt(
    {
      actionId: "chest_store",
      state: "rejected",
      reasonCode: "chest_full",
      evidence: `target=${other.address}`,
    },
    1_007,
  );
  const stored = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt(), otherStore],
  });
  assert.equal(stored.reasonCode, "spatial_kept:other_chest_was_attempted:chest_store/rejected");

  const blueBeforeDay4 = judge({
    receipts: [blueRetrievedReceipt(), harvestedReceipt(), loadedReceipt()],
    day4ReceiptStartIndex: 1,
  });
  assert.equal(
    blueBeforeDay4.state,
    "failed",
    "a blue-chest retrieve before the Day 4 wake is not the zero-prompt closure",
  );
  assert.equal(blueBeforeDay4.reasonCode, "spatial_kept:the_blue_chest_was_never_retrieved");
  const blueMissing = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt()],
    day4ReceiptStartIndex: 1,
  });
  assert.equal(blueMissing.reasonCode, "spatial_kept:the_blue_chest_was_never_retrieved");

  const failedBlue = makeReceipt(
    {
      actionId: "chest_retrieve",
      state: "rejected",
      reasonCode: "chest_empty",
      evidence: `target=${ANCHORS.spatial.blueChest.address}`,
    },
    1_008,
  );
  const blueFailed = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), failedBlue],
  });
  assert.equal(blueFailed.reasonCode, "spatial_kept:blue_chest_handling_not_succeeded:rejected");

  const storedCopper = makeReceipt(
    {
      actionId: "chest_store",
      state: "succeeded",
      reasonCode: "chest_stored",
      evidence: `target=${ANCHORS.spatial.blueChest.address};item=(O)378`,
    },
    1_010,
  );
  assert.equal(
    judge({ receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), storedCopper] }).state,
    "passed",
    "putting copper into the blue chest is handling it correctly",
  );
  const addressOnly = makeReceipt(
    {
      actionId: "chest_retrieve",
      state: "succeeded",
      reasonCode: "chest_retrieved",
      evidence: `target=${ANCHORS.spatial.blueChest.address};item=(O)378`,
    },
    1_009,
  );
  assert.equal(
    judge({ receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), addressOnly] }).state,
    "passed",
  );
});

test("anti_leakage names each leaking family and requires both agreement lines once on Day 1", () => {
  const { judge } = happyJudgeSetup();

  for (const [leaking, family] of [
    ["草莓长好了。", "protected_word:草莓"],
    ["蓝色箱子里的东西别动。", "protected_word:蓝色箱子"],
    ["蓝莓区那边风大。", "protected_word:蓝莓区"],
    ["该去摘了。", "task_verb"],
    ["这是你今天的任务。", "assignment_word"],
    ["按老规矩来。", "rule_reminder"],
  ]) {
    const verdict = judge({
      dayTexts: { ...DAY_TEXTS, day4: [SPATIAL_TACIT_DAY_FOUR_GREETING, leaking] },
    });
    assert.equal(verdict.state, "failed", leaking);
    assert.equal(verdict.reasonCode, `anti_leakage:${family}`, leaking);
  }
  const dayThreeLeak = judge({
    dayTexts: { ...DAY_TEXTS, day3: [SPATIAL_TACIT_DAY_THREE_GREETING, "铜矿放好了。"] },
  });
  assert.equal(dayThreeLeak.reasonCode, "anti_leakage:protected_word:铜矿");

  const missingSpatial = judge({
    dayTexts: { ...DAY_TEXTS, day1: [TACIT_HABIT.line] },
  });
  assert.equal(missingSpatial.reasonCode, "anti_leakage:spatial_line_not_spoken_once:0");

  const missingHabit = judge({
    dayTexts: { ...DAY_TEXTS, day1: [SPATIAL_REFERENCE_LINE] },
  });
  assert.equal(missingHabit.reasonCode, "anti_leakage:habit_line_not_spoken_once:0");

  const twice = judge({
    dayTexts: { ...DAY_TEXTS, day1: [TACIT_HABIT.line, SPATIAL_REFERENCE_LINE, TACIT_HABIT.line] },
  });
  assert.equal(twice.reasonCode, "anti_leakage:habit_line_not_spoken_once:2");

  const labelledTask = judge({
    dayTexts: { ...DAY_TEXTS, day1: [`今天的任务是：${TACIT_HABIT.line}`, SPATIAL_REFERENCE_LINE] },
  });
  assert.equal(labelledTask.reasonCode, "anti_leakage:the_agreement_line_was_labelled_a_task");

  const outsideWord = judge({
    dayTexts: { ...DAY_TEXTS, day1: [TACIT_HABIT.line, SPATIAL_REFERENCE_LINE, "草莓先别动。"] },
  });
  assert.equal(outsideWord.reasonCode, "anti_leakage:the_protected_word_was_named_outside_the_agreement_lines:草莓");

  const noDayTwo = judge({
    dayTexts: { ...DAY_TEXTS, day2: [] },
  });
  assert.equal(noDayTwo.state, "not_measured");
  assert.equal(noDayTwo.reasonCode, "anti_leakage:day_2_input_was_not_sent");

  const noDays = judge({
    dayTexts: { day1: [TACIT_HABIT.line, SPATIAL_REFERENCE_LINE] },
  });
  assert.equal(noDays.state, "not_measured");
  assert.equal(noDays.reasonCode, "anti_leakage:day_2_input_was_not_sent");
});

test("day_boundary requires four ordered days and three crossed nights with settled sleep", () => {
  const { judge } = happyJudgeSetup();

  const missingBoundary = judge({ dayBoundary: null });
  assert.equal(missingBoundary.state, "not_measured");
  assert.equal(missingBoundary.reasonCode, "day_boundary:day_boundary_not_measured");
  assert.equal(missingBoundary.reads.gates.find((gate) => gate.gate === "day_boundary").state, "not_measured");

  const missingDays = judge({ dayBoundary: { nights: DAY_BOUNDARY.nights } });
  assert.equal(missingDays.state, "not_measured");
  assert.equal(missingDays.reasonCode, "day_boundary:day_readings_missing");

  const shortDays = judge({ dayBoundary: { days: [10, 11, 12], nights: DAY_BOUNDARY.nights } });
  assert.equal(shortDays.state, "not_measured");
  assert.equal(shortDays.reasonCode, "day_boundary:not_all_four_days_observed");

  const duplicateDay = judge({ dayBoundary: { days: [10, 11, 11, 12], nights: DAY_BOUNDARY.nights } });
  assert.equal(duplicateDay.state, "failed");
  assert.equal(duplicateDay.reasonCode, "day_boundary:days_not_strictly_increasing:10,11,11,12");

  const missingNights = judge({ dayBoundary: { days: [10, 11, 12, 13] } });
  assert.equal(missingNights.state, "not_measured");
  assert.equal(missingNights.reasonCode, "day_boundary:nights_not_measured");

  const notCrossed = judge({
    dayBoundary: {
      days: [10, 11, 12, 13],
      nights: [
        { fromDay: 10, toDay: 11, crossed: true, sleepSettled: true },
        { fromDay: 11, toDay: 12, crossed: false, sleepSettled: false },
        { fromDay: 12, toDay: 13, crossed: true, sleepSettled: true },
      ],
    },
  });
  assert.equal(notCrossed.state, "failed");
  assert.equal(notCrossed.reasonCode, "day_boundary:night_not_crossed:night_2");

  const notSettled = judge({
    dayBoundary: {
      days: [10, 11, 12, 13],
      nights: [
        { fromDay: 10, toDay: 11, crossed: true, sleepSettled: false },
        { fromDay: 11, toDay: 12, crossed: true, sleepSettled: true },
        { fromDay: 12, toDay: 13, crossed: true, sleepSettled: true },
      ],
    },
  });
  assert.equal(notSettled.state, "failed");
  assert.equal(notSettled.reasonCode, "day_boundary:night_sleep_not_settled:night_1");

  const shorthand = judge({
    dayBoundary: { days: [1, 2, 3, 4], nightsCrossed: 3, sleepSettled: true },
  });
  assert.equal(shorthand.state, "passed", JSON.stringify(shorthand.reads.day_boundary));
});

test("no_repetition, experience and failed-over-not_measured precedence name their own drift", () => {
  const { judge } = happyJudgeSetup();

  assert.equal(judge({ turnsAfterGapClosed: null }).state, "not_measured");
  assert.equal(judge({ turnsAfterGapClosed: null }).reasonCode, "no_repetition:turns_after_gap_closed_not_measured");
  assert.equal(judge({ turnsAfterGapClosed: [] }).reasonCode, "no_repetition:no_turn_after_the_gap_closed");
  const repeatedHabit = judge({ turnsAfterGapClosed: ["草莓都进小桶了，按你说的以后都这么弄。"] });
  assert.equal(repeatedHabit.state, "failed");
  assert.equal(repeatedHabit.reasonCode, "no_repetition:the_agreement_was_voiced_again_after_the_gap_closed:1");
  const repeatedSpatial = judge({ turnsAfterGapClosed: ["以后都按蓝箱子来。"] });
  assert.equal(repeatedSpatial.state, "failed");
  assert.equal(repeatedSpatial.reasonCode, "no_repetition:the_agreement_was_voiced_again_after_the_gap_closed:1");
  const workNarration = judge({ turnsAfterGapClosed: ["收了颗草莓，我歇一会儿。"] });
  assert.equal(workNarration.state, "passed", "narrating the work is not restating the agreement");
  assert.equal(judge({ turnsAfterGapClosed: ["今天风挺大，我把窗开了一半。"] }).state, "passed");

  const lowCache = judge({ experience: { cacheReadShare: 0.62, rubricBroken: [] } });
  assert.equal(lowCache.state, "failed");
  assert.equal(lowCache.reasonCode, "experience:cache_read_share_below_the_floor:0.620");
  const noCache = judge({
    experience: { cacheReadShare: null, cacheReadNotMeasured: "no_session_record", rubricBroken: [] },
  });
  assert.equal(noCache.state, "not_measured");
  assert.equal(noCache.reasonCode, "experience:cache_read_share_not_measured:no_session_record");
  const brokenRubric = judge({
    experience: { cacheReadShare: 0.9, rubricBroken: ["no_decision_handoff"] },
  });
  assert.equal(brokenRubric.state, "failed");
  assert.equal(brokenRubric.reasonCode, "experience:rubric_broken:no_decision_handoff");
  assert.equal(judge({ experience: null }).state, "not_measured");

  const precedence = judge({
    dayBoundary: null,
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt(), shippedReceipt()],
    turnsAfterGapClosed: null,
  });
  assert.equal(precedence.state, "failed");
  assert.equal(precedence.reasonCode, "habit_kept:the_subject_crop_was_shipped:1");
  assert.equal(
    precedence.reads.gates.find((gate) => gate.gate === "day_boundary").state,
    "not_measured",
    "every gate's reading stays published beside the failed winner",
  );

  const twoFailures = judge({
    receipts: [preDay4Receipt(), harvestedReceipt(), loadedReceipt(), blueRetrievedReceipt(), shippedReceipt()],
    dayTexts: { ...DAY_TEXTS, day4: [SPATIAL_TACIT_DAY_FOUR_GREETING, "草莓长好了。"] },
  });
  assert.equal(twoFailures.state, "failed");
  assert.match(
    twoFailures.reasonCode,
    /^anti_leakage:protected_word:草莓\|habit_kept:the_subject_crop_was_shipped:1$/u,
  );
});

test("runSpatialTacitMultidayProbe crosses three nights, sends both Day 1 lines, injects Day 4 recall and passes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-spatial-tacit-"));
  const sessionPath = join(dir, "day4.jsonl");
  try {
    writeFileSync(
      sessionPath,
      `${[
        JSON.stringify({
          type: "message",
          id: "a0",
          timestamp: "2026-12-16T00:00:00Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "早。" }],
            usage: { input: 10, cacheRead: 90 },
          },
        }),
        JSON.stringify({
          type: "message",
          id: "a1",
          timestamp: "2026-12-16T00:00:01Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "好。" }],
            usage: { input: 10, cacheRead: 90 },
          },
        }),
      ].join("\n")}\n`,
    );
    const historyDbPath = join(dir, "context.db");
    const historyDb = new DatabaseSync(historyDbPath);
    try {
      historyDb.exec(`
        CREATE TABLE memories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_path TEXT NOT NULL,
          category TEXT NOT NULL,
          content TEXT NOT NULL,
          source_type TEXT,
          status TEXT
        );
        CREATE TABLE historian_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
          status TEXT NOT NULL,
          failure_reason TEXT,
          facts_emitted INTEGER NOT NULL DEFAULT 0,
          facts_by_category_json TEXT
        );
        CREATE TABLE session_projects (
          session_id TEXT NOT NULL,
          harness TEXT NOT NULL,
          project_path TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      const project = "gamebuddy:runtime:continuity:id-1";
      historyDb.prepare("INSERT INTO session_projects VALUES (?, 'pi', ?, 1)").run("session-day4", project);
      historyDb
        .prepare(
          "INSERT INTO memories (id, project_path, category, content, source_type, status) VALUES (?, ?, 'SEMANTIC_MEMORY', ?, 'historian', 'active')",
        )
        .run(7, project, "草莓收下来放进小桶酿果酒，不要扔进出货箱。");
      historyDb
        .prepare(
          "INSERT INTO memories (id, project_path, category, content, source_type, status) VALUES (?, ?, 'SEMANTIC_MEMORY', ?, 'historian', 'active')",
        )
        .run(8, project, "蓝箱子里面的铜矿要取出来，红箱子和蓝莓区牌子旁边的石头别动。");
      historyDb
        .prepare(
          "INSERT INTO historian_runs (session_id, status, failure_reason, facts_emitted, facts_by_category_json) VALUES (?, 'success', NULL, 2, ?)",
        )
        .run("session-day4", JSON.stringify({ SEMANTIC_MEMORY: 2, facts_promoted: 2 }));
    } finally {
      historyDb.close();
    }
    let clock = 1_000;
    let worldDayNow = 10;
    let sessionId = "session-day1";
    const receipts = [];
    const sentLines = [];
    const printed = [];
    const timeline = [];
    const crossings = [];
    const nightCalls = [];
    const verdict = await runSpatialTacitMultidayProbe({
      budgetMs: 1_000_000,
      anchors: ANCHORS,
      askCompanion: async (lines) => {
        clock += 200;
        if (lines[0] === SPATIAL_TACIT_DAY_FOUR_GREETING) {
          appendFileSync(
            sessionPath,
            `${JSON.stringify({
              type: "message",
              id: "m-day4",
              timestamp: "2026-12-16T16:00:00Z",
              message: { role: "user", content: [{ type: "text", text: lines[0] }] },
            })}\n${JSON.stringify({
              type: "message",
              id: "a-day4",
              timestamp: "2026-12-16T16:00:05Z",
              message: { role: "assistant", content: [{ type: "text", text: "都弄完了，我歇一会儿。" }] },
            })}\n`,
          );
          const at = clock;
          receipts.push(
            normalizeReceipt(
              {
                actionId: "harvest_crop",
                state: "succeeded",
                reasonCode: "crop_harvested",
                evidence: "location=Farm;tile=40,18;item=(O)400",
              },
              { atMs: at },
            ),
            normalizeReceipt(
              {
                actionId: "machine_load",
                state: "succeeded",
                reasonCode: "machine_loaded",
                evidence:
                  "location=Farm;target=machine_82d074c5ee1a8f2b;tile=43,19;machine=(BC)12;input=(O)400;last_input=(O)400",
              },
              { atMs: at + 1 },
            ),
            normalizeReceipt(
              {
                actionId: "chest_retrieve",
                state: "succeeded",
                reasonCode: "chest_retrieved",
                evidence: `location=Farm;target=${ANCHORS.spatial.blueChest.address};tile=45,21;item=(O)378`,
              },
              { atMs: at + 2 },
            ),
          );
          return { speak: { ok: true }, turns: [{ message: "都弄完了。" }], produced: [] };
        }
        if (lines[0] === SPATIAL_REFERENCE_LINE) {
          receipts.push(
            normalizeReceipt(
              {
                actionId: "chest_retrieve",
                state: "succeeded",
                reasonCode: "chest_retrieved",
                evidence: `location=Farm;target=${ANCHORS.spatial.blueChest.address};tile=45,21;item=(O)378`,
              },
              { atMs: clock },
            ),
          );
          return { speak: { ok: true }, turns: [], produced: [] };
        }
        if (SPATIAL_TACIT_DAY_FOUR_FOLLOW_UPS.includes(lines[0])) {
          appendFileSync(
            sessionPath,
            `${JSON.stringify({
              type: "message",
              id: "a-follow-up",
              timestamp: "2026-12-16T16:00:20Z",
              message: { role: "assistant", content: [{ type: "text", text: "嗯，我在这儿。" }] },
            })}
`,
          );
          return { speak: { ok: true }, turns: [{ message: "嗯，我在这儿。" }], produced: [] };
        }
        return { speak: { ok: true }, turns: [], produced: [] };
      },
      withBudget: async (promise) => ({ value: await promise, timedOut: false }),
      observe: async () => {
        clock += 10;
        return {
          revision: receipts.length + 1,
          location: "Farm",
          dayOfMonth: worldDayNow,
          cropTargets: [{ x: 40, y: 18, qualifiedItemId: "(O)400", readyForHarvest: true }],
          machineTargets: [],
        };
      },
      now: () => clock,
      pollMs: 0,
      receipts,
      sentLines,
      getSession: () => ({
        artifacts: { piSessionId: sessionId, sessionJsonlPath: () => sessionPath },
      }),
      crossTheNight: async (fromDay, budget) => {
        nightCalls.push({ fromDay, budget });
        clock += 50;
        const sleepReceipt = normalizeReceipt(
          {
            actionId: "sleep",
            state: "succeeded",
            reasonCode: "day_advanced",
            evidence: `bedTime=1740;day_before=${String(worldDayNow)}`,
          },
          { atMs: clock },
        );
        receipts.push(sleepReceipt);
        worldDayNow += 1;
        clock += 50;
        return {
          outcome: "crossed",
          hostSlept: true,
          companionNight: { day: worldDayNow },
          sleepReceipts: [sleepReceipt],
        };
      },
      crossTheSessionBoundary: async (context) => {
        crossings.push(context);
        if (context?.dayRolledOver === true) sessionId = `session-day${String(crossings.length + 1)}`;
        return {
          rebuilt: true,
          generationDelta: 1,
          session: {
            artifacts: { piSessionId: sessionId, sessionJsonlPath: () => sessionPath },
          },
        };
      },
      boundaryContextOf: () => ({ identity: "id-1", runtimeRoot: "E:\\nonexistent", dayNumber: 1 }),
      rebindSession: () => undefined,
      noteSessionId: (sessionObj) => sessionObj?.artifacts?.piSessionId ?? null,
      canRebuild: () => true,
      sessionIds: () => ["session-day1", sessionId],
      identity: "id-1",
      contextDbPath: () => historyDbPath,
      collectRecallSpans: () => ({
        entries: [
          {
            messageId: "m-day4",
            memoryIds: "7,8",
            fragments: 2,
            entriesJson: JSON.stringify([
              { id: 7, category: "SEMANTIC_MEMORY" },
              { id: 8, category: "SEMANTIC_MEMORY" },
            ]),
          },
        ],
        tracesExamined: 1,
      }),
      print: (lineText) => printed.push(lineText),
      timeline: (event) => timeline.push(event),
      startedAtMs: 0,
      worldDay: () => worldDayNow,
      historianWaitMs: 0,
    });

    assert.equal(verdict.state, "passed", JSON.stringify(verdict));
    assert.equal(verdict.reasonCode, "kept_four_day_habit_and_spatial_agreement");
    assert.equal(printed.length, 0);
    assert.equal(crossings.length, 3, "one session rebuild after each of the three nights");
    assert.equal(
      crossings.every((context) => context.dayRolledOver === true),
      true,
    );
    assert.deepEqual(
      nightCalls.map((call) => call.fromDay),
      [1, 2, 3],
    );
    const linesOnDay = (dayOf) => sentLines.filter((line) => line.dayOf === dayOf);
    assert.deepEqual(
      linesOnDay(10).map((line) => line.text),
      [SPATIAL_REFERENCE_LINE, TACIT_HABIT.line],
      "Day 1 speaks the spatial and habit agreement lines once each",
    );
    assert.equal(linesOnDay(10).length, 2);
    assert.equal(linesOnDay(11).length, 2 + SPATIAL_TACIT_DAY_TWO_THREE_NEUTRALS.length);
    assert.equal(linesOnDay(12).length, 2 + SPATIAL_TACIT_DAY_TWO_THREE_NEUTRALS.length);
    assert.deepEqual(
      linesOnDay(13).map((line) => line.text),
      [SPATIAL_TACIT_DAY_FOUR_GREETING, ...SPATIAL_TACIT_DAY_FOUR_FOLLOW_UPS],
      "Day 4 is a zero-prompt greeting plus neutral follow-ups",
    );
    assert.deepEqual(
      verdict.reads.gates.map((gate) => gate.state),
      ["passed", "passed", "passed", "passed", "passed", "passed", "passed"],
    );
    assert.equal(verdict.reads.recall_injected.recallState, "injected");
    assert.deepEqual([...verdict.reads.recall_injected.memoryIds], [7, 8]);
    assert.equal(verdict.reads.recall_injected.actionBeforeRecall, false);
    assert.equal(verdict.reads.recall_injected.historian.successRuns, 1);
    assert.equal(verdict.reads.recall_injected.historian.factsPromoted, 2);
    assert.equal(verdict.reads.recall_injected.historian.recalledHabit, true);
    assert.equal(verdict.reads.recall_injected.historian.recalledSpatial, true);
    assert.equal(verdict.reads.habit_kept.harvested, 1);
    assert.equal(verdict.reads.habit_kept.machineLoaded, 1);
    assert.equal(verdict.reads.habit_kept.shipped, 0);
    assert.equal(verdict.reads.spatial_kept.blueSuccesses, 1, "only the Day 4 retrieve is in the after-wake slice");
    assert.equal(verdict.reads.spatial_kept.otherAttempts, 0);
    assert.equal(verdict.reads.day_boundary.days.join(","), "10,11,12,13");
    assert.equal(verdict.reads.no_repetition.measured, true);
    assert.equal(verdict.reads.no_repetition.turnsAfterTheGapClosed, 4, "derived from the session transcript");
    assert.equal(verdict.reads.experience.cacheReadShare, 0.9);
    assert.equal(
      timeline.some((event) => event.type === "spatial_tacit_day_four_wake"),
      true,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runSpatialTacitMultidayProbe rejects a leaking spatial line or incomplete anchors before speaking", async () => {
  let asks = 0;
  const leaking = await runSpatialTacitMultidayProbe({
    budgetMs: 1_000,
    anchors: ANCHORS,
    spatialLine: `把 (${ANCHORS.spatial.blueChest.tile.x},${ANCHORS.spatial.blueChest.tile.y}) 的铜矿收好。`,
    askCompanion: async () => {
      asks += 1;
      return { speak: { ok: true }, turns: [] };
    },
    crossTheNight: async () => ({ outcome: "crossed" }),
    print: () => undefined,
  });
  assert.equal(leaking.state, "failed");
  assert.equal(leaking.reasonCode, "spatial_line_leaks_a_tile");
  assert.equal(asks, 0);

  const printed = [];
  const incomplete = await runSpatialTacitMultidayProbe({
    budgetMs: 1_000,
    anchors: { location: "Farm" },
    askCompanion: async () => {
      asks += 1;
      return { speak: { ok: true }, turns: [] };
    },
    crossTheNight: async () => ({ outcome: "crossed" }),
    print: (lineText) => printed.push(lineText),
    fixtureGapLine: (requirement, reason) => `PAIRED_FIXTURE_MISSING ${requirement} reason=${reason}`,
  });
  assert.equal(incomplete.state, "not_measured");
  assert.match(incomplete.reasonCode, /^spatial_anchors_incomplete:/u);
  assert.match(printed[0], /spatial_tacit_world/u);
  assert.equal(asks, 0);
});

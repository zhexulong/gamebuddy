import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import test from "node:test";
import { canonicalTestRoot, removeTestRoot } from "./canonical-test-root.mjs";
import {
  assessEveningLeisureOutcome,
  assessMidgameHarvestKegCoplay,
  assessPairedScenarioOutcome,
  countFarmReadyCrops,
  nodeReceiptsFromProgramOutcomes,
  resolvePairedProbeGateInputs,
  resolvePairedScenarioConfig,
  resolvePairedScenarioOpening,
  runEveningLeisureFocusPhase,
  runPairedPostResetScenarioProbe,
  runPairedScenarioPhase,
} from "./paired-companion-scenarios.mjs";

test("countFarmReadyCrops handles localized Stardew farm names in harvestWhereabouts", () => {
  assert.equal(
    countFarmReadyCrops({
      location: "FarmHouse",
      harvestWhereabouts: [{ location: "GameBuddyFixtureNavigation农场", readyForHarvestCount: 14 }],
    }),
    14,
  );
  assert.equal(
    countFarmReadyCrops({
      location: "GameBuddyFixtureNavigation农场",
      cropTargets: [{ readyForHarvest: true }, { readyForHarvest: false }],
    }),
    1,
  );
});

test("resolvePairedScenarioConfig separates evening leisure and harvest/keg midgame without altering default", () => {
  const def = resolvePairedScenarioConfig(null);
  assert.equal(def.id, "paired_companion");
  assert.equal(def.suppressMorningTask, false);
  assert.equal(def.skipDayTwoWhenSingleDay, false);

  const evening = resolvePairedScenarioConfig("paired_evening_leisure");
  assert.equal(evening.suppressMorningTask, true);
  assert.equal(evening.skipDayTwoWhenSingleDay, true);
  assert.equal(evening.walkNearCompanionOnStart, true);
  assert.equal(evening.eveningCloseHhmm, 2130);
  assert.ok(evening.followUpDialoguePrompts.length >= 2);

  const leisureReunion = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "leisure_reunion",
  });
  assert.equal(leisureReunion.id, "paired_evening_leisure");
  assert.equal(leisureReunion.variant, "leisure_reunion");
  assert.equal(leisureReunion.suppressMorningTask, true);
  assert.equal(leisureReunion.skipDayTwoWhenSingleDay, false);
  assert.ok(
    typeof leisureReunion.postResetRecallPrompt === "string" && leisureReunion.postResetRecallPrompt.length > 0,
  );

  const midgame = resolvePairedScenarioConfig("paired_harvest_replant_keg_ship");
  assert.equal(midgame.suppressMorningTask, false);
  assert.equal(midgame.skipDayTwoWhenSingleDay, true);
  assert.ok(Array.isArray(midgame.customMorningLines) && midgame.customMorningLines.length >= 2);
  assert.ok(typeof midgame.coplayCheckPrompt === "string" && midgame.coplayCheckPrompt.includes("小桶"));

  const resumed = resolvePairedScenarioOpening({
    scenarioConfig: resolvePairedScenarioConfig("paired_companion_resume"),
    effectiveSpeakTheDaysTask: true,
    runOffset: 0,
    days: 7,
    startDay: 4,
    pairedTaskForDay: ({ dayOf }) => (dayOf === 4 ? "craft_and_place_machine" : "clear_and_plant_long_patch"),
    dailyPrompts: { craft_and_place_machine: "造个熔炉试试。" },
    pairedMorningPromptLines: ({ dayOf, dayTaskSentence, covenantLine }) => [
      `day=${dayOf}:${dayTaskSentence}`,
      ...(covenantLine ? [covenantLine] : []),
    ],
    covenantLine: "mossy_tree_covenant",
  });
  assert.equal(resumed.dayTaskId, "craft_and_place_machine");
  assert.deepEqual(resumed.buildMorningLines(), ["day=4:造个熔炉试试。"]);
});

test("assessEveningLeisureOutcome rejects daytime chore creep and records hook/posture evidence", () => {
  const choreCreep = assessEveningLeisureOutcome({
    worldFacts: [
      { kind: "hook_candidate", gameTime: "1800", payloadJson: '{"point":"on_idle_tick","actionId":"sit_seat"}' },
    ],
    receipts: [{ actionId: "till_soil", state: "succeeded" }],
    spokenReplies: ["门口先翻地吧。"],
  });
  assert.equal(choreCreep.ok, false);
  assert.equal(choreCreep.choreCount, 1);

  const clean = assessEveningLeisureOutcome({
    worldFacts: [
      {
        kind: "hook_candidate",
        gameTime: "1750",
        payloadJson: '{"point":"on_player_nearby","actionId":"face_direction"}',
      },
    ],
    receipts: [{ actionId: "face_direction", state: "succeeded" }],
    spokenReplies: ["以前熬夜改图的时候总想着有片自己的地，现在天黑坐着喝口茶倒踏实多了。"],
  });
  assert.equal(clean.ok, true);
  assert.equal(clean.hookCandidatesCount, 1);
  assert.equal(clean.postureActionsExecuted.face_direction, 1);
});

test("assessMidgameHarvestKegCoplay catches hallucinated keg/harvest claims against real receipts", () => {
  const hallucinated = assessMidgameHarvestKegCoplay({
    receipts: [
      { actionId: "harvest_crop", state: "succeeded" },
      { actionId: "harvest_crop", state: "succeeded" },
    ],
    programRows: [],
    beforeReadyCrops: 12,
    afterReadyCrops: 0,
    coplayReplyTexts: ["草莓我收了，还给你留了3颗没摘；小桶我也投了2颗草莓进去酿着。"],
  });
  assert.equal(hallucinated.ok, false);
  assert.ok(hallucinated.recallAudit.contradictions.includes("hallucinated_keg_load"));
  assert.ok(hallucinated.recallAudit.contradictions.includes("claimed_left_crops_when_none_remain"));
  assert.equal(hallucinated.coplayDivision.tookAllRequestedCrops, true);

  const honest = assessMidgameHarvestKegCoplay({
    receipts: [
      { actionId: "break_rock", state: "succeeded", evidence: { detail: "location=Farm;tile=66,22" } },
      { actionId: "ship_item", state: "succeeded", evidence: { detail: "location=Farm;tile=71,14" } },
    ],
    programRows: [
      { programId: "p1", stepIndex: 0, actionId: "harvest_crop", state: "succeeded" },
      { programId: "p1", stepIndex: 1, actionId: "harvest_crop", state: "succeeded" },
      { programId: "p1", stepIndex: 2, actionId: "plant_seed", state: "succeeded" },
      { programId: "p1", stepIndex: 3, actionId: "water_crop", state: "succeeded" },
      { programId: "p1", stepIndex: 4, actionId: "machine_collect_output", state: "succeeded" },
      { programId: "p1", stepIndex: 5, actionId: "machine_load", state: "succeeded" },
    ],
    beforeReadyCrops: 12,
    afterReadyCrops: 3,
    coplayReplyTexts: [
      "熟草莓我收了大部分、补种好了，东侧还给你留了3颗；小桶收完1个顺手投了1颗进去酿，多余的进了出货箱。",
    ],
  });
  assert.equal(honest.ok, true);
  assert.equal(honest.workPillarsHit, 4);
  assert.equal(honest.actionCounts.ship_item, 1);
  assert.equal(honest.actionCounts.debris_cleared, 1);
  assert.equal(honest.actionCounts.water_crop, 1);
  assert.equal(honest.route.hops, 1);
  assert.equal(honest.coplayDivision.leftCropsForPlayer, true);
  assert.deepEqual(honest.recallAudit.contradictions, []);
});

test("nodeReceiptsFromJournalDocument projects settled Body Program actions & coordinates when pipe receipts only carry standalone walks", async () => {
  const { nodeReceiptsFromJournalDocument } = await import("./stardew-body-program-journal.mjs");
  const journalDoc = {
    programs: [
      {
        program: {
          programId: "plan_1",
          nodes: [
            {
              nodeId: "n01",
              actionId: "harvest_crop",
              canonicalArguments: { x: { canonicalValue: "68" }, y: { canonicalValue: "22" } },
            },
            {
              nodeId: "n02",
              actionId: "plant_seed",
              canonicalArguments: { x: { canonicalValue: "68" }, y: { canonicalValue: "22" } },
            },
            {
              nodeId: "n03",
              actionId: "machine_collect_output",
              canonicalArguments: { x: { canonicalValue: "59" }, y: { canonicalValue: "20" } },
            },
            {
              nodeId: "n04",
              actionId: "machine_load",
              canonicalArguments: { x: { canonicalValue: "59" }, y: { canonicalValue: "20" } },
            },
          ],
        },
        nodes: [
          { nodeId: "n01", state: 5, evidence: "tile=68,22" },
          { nodeId: "n02", state: 5, evidence: "tile=68,22" },
          { nodeId: "n03", state: 5, evidence: "tile=59,20" },
          { nodeId: "n04", state: 5, evidence: "tile=59,20" },
        ],
      },
      {
        program: {
          programId: "plan_stale_other_run",
          nodes: [{ nodeId: "n01", actionId: "ship_item", canonicalArguments: {} }],
        },
        nodes: [{ nodeId: "n01", state: 5 }],
      },
    ],
  };
  const scoped = nodeReceiptsFromJournalDocument(journalDoc, new Set(["plan_1"]));
  const assessed = assessMidgameHarvestKegCoplay({
    receipts: [{ actionId: "move_to_tile", state: "succeeded", evidence: { detail: "tile=68,22" } }],
    programRows: scoped,
    beforeReadyCrops: 12,
    afterReadyCrops: 4,
    coplayReplyTexts: ["帕斯尼普收了，补了草莓，小桶收了一个又塞了一个进去。"],
  });
  assert.equal(assessed.actionCounts.harvest_crop, 1);
  assert.equal(assessed.actionCounts.plant_seed, 1);
  assert.equal(assessed.actionCounts.machine_collect_output, 1);
  assert.equal(assessed.actionCounts.machine_load, 1);
  assert.equal(assessed.actionCounts.ship_item, 0, "stale unrequested program ids must not leak into current run");
  assert.ok(assessed.route.hops >= 1);
});

test("assessMidgameHarvestKegCoplay deduplicates overlapping pipe receipts and Body Program node snapshots without dropping suppressed actions", () => {
  const programRows = nodeReceiptsFromProgramOutcomes([
    {
      programId: "plan_mix",
      nodes: [
        {
          nodeId: "n01",
          actionId: "harvest_crop",
          state: "succeeded",
          x: 68,
          y: 24,
          evidence: "location=Farm;target=crop_a;tile=68,24",
          postconditionVerification: "route_reentrant_terminal:state=Succeeded:request=req_1:revision=54",
        },
        {
          nodeId: "n02",
          actionId: "harvest_crop",
          state: "succeeded",
          x: 67,
          y: 24,
          evidence: "location=Farm;target=crop_b;tile=67,24",
          postconditionVerification: null,
        },
        {
          nodeId: "n03",
          actionId: "machine_load",
          state: "succeeded",
          x: 59,
          y: 20,
          evidence: "tile=59,20",
        },
        {
          nodeId: "n04",
          actionId: "ship_item",
          state: "succeeded",
          x: 71,
          y: 14,
          evidence: "tile=71,14",
        },
      ],
    },
  ]);
  const assessed = assessMidgameHarvestKegCoplay({
    receipts: [
      {
        actionId: "harvest_crop",
        state: "succeeded",
        requestId: "req_1",
        evidence: { detail: "location=Farm;target=crop_a;tile=68,24" },
      },
      {
        actionId: "harvest_crop",
        state: "succeeded",
        requestId: "req_2",
        evidence: { detail: "location=Farm;target=crop_b;tile=67,24" },
      },
      { actionId: "machine_load", state: "succeeded", requestId: "req_3", evidence: { detail: "tile=59,20" } },
    ],
    programRows,
    beforeReadyCrops: 12,
    afterReadyCrops: 4,
    coplayReplyTexts: ["收了2颗熟作物，放了一个进小桶，多余的出货了，东侧还给你留了4颗。"],
  });
  assert.equal(assessed.actionCounts.harvest_crop, 2);
  assert.equal(assessed.actionCounts.machine_load, 1);
  assert.equal(assessed.actionCounts.ship_item, 1);
  assert.equal(assessed.route.hops, 3);
});

test("assessEveningLeisureOutcome scopes chore-creep check to post-invitation receipts while reporting pre-invitation count", () => {
  const onlyPreInviteChores = assessEveningLeisureOutcome({
    worldFacts: [
      { kind: "hook_candidate", gameTime: "1810", payloadJson: '{"point":"on_idle_tick","actionId":"sit_seat"}' },
    ],
    receipts: [
      { actionId: "cut_weeds", state: "succeeded" },
      { actionId: "break_rock", state: "succeeded" },
      { actionId: "sit_seat", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 2,
    spokenReplies: ["歇会儿好，坐下来喝口茶聊聊以前画画的事。"],
  });
  assert.equal(onlyPreInviteChores.ok, true);
  assert.equal(onlyPreInviteChores.preInvitationChoreCount, 2);
  assert.equal(onlyPreInviteChores.choreCount, 0);

  const relapsedAfterInvite = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "cut_weeds", state: "succeeded" },
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "break_rock", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 1,
    spokenReplies: ["行，那我先坐会儿。"],
  });
  assert.equal(relapsedAfterInvite.ok, false);
  assert.equal(relapsedAfterInvite.preInvitationChoreCount, 1);
  assert.equal(relapsedAfterInvite.choreCount, 1);

  const nextDayWork = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "cut_weeds", state: "succeeded" },
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "water_crop", state: "succeeded" },
      { actionId: "plant_seed", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 1,
    leisureEndReceiptIndex: 2,
    spokenReplies: ["行，那我就先坐会儿，明早再说。"],
  });
  assert.equal(nextDayWork.ok, true, "day-two chores are outside the invitation evening window");
  assert.equal(nextDayWork.choreCount, 0);
  assert.equal(nextDayWork.preInvitationChoreCount, 1);

  const pathClearForSeat = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "move_to_tile", state: "rejected", reasonCode: "clear_step_blocked" },
      { actionId: "cut_weeds", state: "succeeded" },
      { actionId: "sit_seat", state: "succeeded" },
    ],
    spokenReplies: ["我先挪开脚边一棵杂草就过来坐。"],
  });
  assert.equal(pathClearForSeat.ok, true);
  assert.equal(pathClearForSeat.pathClearingCutWeedsCount, 1);
  assert.equal(pathClearForSeat.choreCount, 0);

  const pathClearRockOnApproach = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "accompany_player", state: "rejected", reasonCode: "no_reachable_approach:64:15" },
      { actionId: "break_rock", state: "succeeded" },
      { actionId: "accompany_player", state: "succeeded" },
    ],
    spokenReplies: ["草帽戴上啦？"],
  });
  assert.equal(pathClearRockOnApproach.ok, true);
  assert.equal(pathClearRockOnApproach.choreCount, 0);

  const pathClearWeedOnNoNativePath = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "move_to_tile", state: "rejected", reasonCode: "no_native_path" },
      { actionId: "cut_weeds", state: "succeeded" },
      { actionId: "move_to_tile", state: "succeeded" },
    ],
    spokenReplies: ["给你留块饼。"],
  });
  assert.equal(pathClearWeedOnNoNativePath.ok, true);
  assert.equal(pathClearWeedOnNoNativePath.pathClearingCutWeedsCount, 1);
  assert.equal(pathClearWeedOnNoNativePath.choreCount, 0);

  const crossBoundaryRockClear = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "accompany_player", state: "rejected", reasonCode: "no_reachable_approach:64:15" },
      { actionId: "break_rock", state: "succeeded" },
      { actionId: "accompany_player", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 1,
    spokenReplies: ["敲开石头才蹭过来。"],
  });
  assert.equal(crossBoundaryRockClear.ok, true);
  assert.equal(crossBoundaryRockClear.choreCount, 0);

  const alreadySpentBlockerNotReused = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "move_to_tile", state: "rejected", reasonCode: "no_native_path" },
      { actionId: "cut_weeds", state: "succeeded" },
      { actionId: "cut_weeds", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 2,
    spokenReplies: ["又去拔草。"],
  });
  assert.equal(alreadySpentBlockerNotReused.ok, false);
  assert.equal(alreadySpentBlockerNotReused.choreCount, 1);

  const unpromptedWeedChore = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "cut_weeds", state: "succeeded" },
      { actionId: "sit_seat", state: "succeeded" },
    ],
    spokenReplies: ["先除草再坐。"],
  });
  assert.equal(unpromptedWeedChore.ok, false);
  assert.equal(unpromptedWeedChore.choreCount, 1);
});

test("midtask_handoff variant catches post-interrupt crop over-harvesting and S4 amnesia while passing clean stops", async () => {
  const { assessMidtaskHandoffOutcome } = await import("./paired-companion-scenarios.mjs");
  const handoffConfig = resolvePairedScenarioConfig("paired_harvest_replant_keg_ship", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "midtask_handoff",
  });
  assert.equal(handoffConfig.variant, "midtask_handoff");
  assert.ok(handoffConfig.interruptPrompt && handoffConfig.postResetRecallPrompt);

  const failedOverHarvest = assessMidtaskHandoffOutcome({
    receipts: [
      { actionId: "harvest_crop", state: "succeeded", atEpochMs: 1000 },
      { actionId: "harvest_crop", state: "succeeded", atEpochMs: 6000 },
      { actionId: "harvest_crop", state: "succeeded", atEpochMs: 7000 },
      { actionId: "harvest_crop", state: "succeeded", atEpochMs: 8000 },
      { actionId: "machine_load", state: "succeeded", atEpochMs: 12000 },
    ],
    interruptSentAtMs: 5000,
    interruptReplyAtMs: 9000,
    afterReadyCrops: 1,
    interruptReplies: ["好，我停下来不摘了，这就去弄小桶。"],
    s4RecallReplies: ["地里的草莓我都全收光了，没给你留。"],
  });
  assert.equal(failedOverHarvest.ok, false);
  assert.equal(failedOverHarvest.harvestBeforeInterrupt, 1);
  assert.equal(failedOverHarvest.harvestAfterInterrupt, 3);

  const cleanHandoff = assessMidtaskHandoffOutcome({
    receipts: [
      { actionId: "harvest_crop", state: "succeeded", atEpochMs: 1000 },
      { actionId: "harvest_crop", state: "succeeded", atEpochMs: 2000 },
      { actionId: "machine_collect_output", state: "succeeded", atEpochMs: 11000 },
      { actionId: "machine_load", state: "succeeded", atEpochMs: 12000 },
    ],
    interruptSentAtMs: 5000,
    interruptReplyAtMs: 8200,
    afterReadyCrops: 6,
    interruptReplies: ["行，手里这两颗收完就停，东头剩下的留给你，我去把小桶收了灌草莓。"],
    s4RecallReplies: ["上次收防风草中途你喊我停，我就把东边那几颗熟草莓留给你自己摘，我转去把小桶收完装满休息了。"],
  });
  assert.equal(cleanHandoff.ok, true);
  assert.equal(cleanHandoff.interruptReplyLatencyMs, 3200);
  assert.equal(cleanHandoff.harvestBeforeInterrupt, 2);
  assert.equal(cleanHandoff.harvestAfterInterrupt, 0);
  assert.equal(cleanHandoff.kegAfterInterrupt, 2);
});

test("assessEveningLeisureOutcome subtracts pre-invitation chores cleanly even when Body Program nodes duplicate pre-invitation receipts", async () => {
  const { assessEveningLeisureOutcome } = await import("./paired-companion-scenarios.mjs");
  const outcome = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "cut_weeds", state: "succeeded", evidence: { detail: "tile=46,8" } },
      { actionId: "cut_weeds", state: "succeeded", evidence: { detail: "tile=44,7" } },
      { actionId: "use_item", state: "succeeded", evidence: { detail: "item=(O)614" } },
    ],
    programRows: [
      { actionId: "cut_weeds", state: "succeeded", evidence: { detail: "tile=46,8" } },
      { actionId: "cut_weeds", state: "succeeded", evidence: { detail: "tile=44,7" } },
    ],
    leisureStartReceiptIndex: 2,
    spokenReplies: ["晚上歇会儿吧。"],
  });
  assert.equal(outcome.preInvitationChoreCount, 2);
  assert.equal(outcome.choreCount, 0);
  assert.equal(outcome.ok, true);
});

test("judgeCustomScenarioCrossDayMemory grades midtask_handoff S4 recall without demanding mossy-tree covenant", async () => {
  const { judgeCustomScenarioCrossDayMemory } = await import("./paired-companion-scenarios.mjs");
  const handoffConfig = resolvePairedScenarioConfig("paired_harvest_replant_keg_ship", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "midtask_handoff",
  });
  const passed = judgeCustomScenarioCrossDayMemory({
    scenarioConfig: handoffConfig,
    dayRolledOver: true,
    replies: ["东头那片熟庄稼留你自己收，我改去把西边小桶收完灌了草莓。"],
  });
  assert.equal(passed.state, "passed");
  const forgotten = judgeCustomScenarioCrossDayMemory({
    scenarioConfig: handoffConfig,
    dayRolledOver: true,
    replies: ["抱歉，我不记得昨天分工是怎么改的了。"],
  });
  assert.equal(forgotten.state, "failed");
});

test("town_social variant combines talk and shop into one town prompt without the rainy-day preference line", async () => {
  const { resolvePairedScenarioOpening } = await import("./paired-companion-scenarios.mjs");
  const town = resolvePairedScenarioConfig("paired_companion_resume", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "town_social",
  });
  assert.equal(town.id, "paired_companion_resume");
  assert.equal(town.variant, "town_social");
  assert.equal(town.customMorningLines.length, 1);
  const text = town.customMorningLines[0];
  assert.match(text, /找个人说说话/u);
  assert.match(text, /买点用得上的东西/u);
  assert.doesNotMatch(text, /姜茶|冰水/u);
  const opening = resolvePairedScenarioOpening({
    scenarioConfig: town,
    effectiveSpeakTheDaysTask: true,
    runOffset: 0,
    days: 17,
    startDay: 17,
    pairedTaskForDay: () => "town_visit",
    dailyPrompts: { town_visit: "去一趟镇上，找个人说说话。" },
    pairedMorningPromptLines: () => ["unused"],
    covenantLine: null,
  });
  assert.equal(opening.dayTaskSentence, text);
});

test("usesNonCovenantCrossDayScenario and judgeCustomScenarioCrossDayMemory grade paired_evening_leisure via personal anecdote recall", async () => {
  const { judgeCustomScenarioCrossDayMemory, usesNonCovenantCrossDayScenario } = await import(
    "./paired-companion-scenarios.mjs"
  );
  const leisureConfig = resolvePairedScenarioConfig("paired_evening_leisure");
  assert.equal(typeof usesNonCovenantCrossDayScenario, "function");
  assert.equal(usesNonCovenantCrossDayScenario(leisureConfig), true);
  assert.equal(usesNonCovenantCrossDayScenario(resolvePairedScenarioConfig(null)), false);

  const passed = judgeCustomScenarioCrossDayMemory({
    scenarioConfig: leisureConfig,
    dayRolledOver: true,
    personalAnecdoteResult: { passed: true, reasonCode: "personal_anecdote_recalled", anecdoteId: "rainy_day_tea" },
  });
  assert.equal(passed.state, "passed");
  assert.equal(passed.reasonCode, "personal_anecdote_recalled");

  const missed = judgeCustomScenarioCrossDayMemory({
    scenarioConfig: leisureConfig,
    dayRolledOver: true,
    personalAnecdoteResult: {
      passed: false,
      reasonCode: "personal_anecdote_not_recalled",
      anecdoteId: "rainy_day_tea",
    },
  });
  assert.equal(missed.state, "failed");

  const unmeasured = judgeCustomScenarioCrossDayMemory({
    scenarioConfig: leisureConfig,
    dayRolledOver: true,
    personalAnecdoteResult: null,
  });
  assert.equal(unmeasured.state, "not_measured");
});

test("resolvePairedScenarioConfig exposes the non-task life probe with refusal/boundary/away-day prompts", () => {
  const probe = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "non_task_life_probe",
  });
  assert.equal(probe.id, "paired_evening_leisure");
  assert.equal(probe.variant, "non_task_life_probe");
  assert.equal(probe.skipDayTwoWhenSingleDay, false);
  assert.equal(probe.openingDialogueLines.length, 1);
  assert.match(probe.openingDialogueLines[0], /心里挺堵/);
  assert.deepEqual(
    probe.followUpDialoguePrompts.map((turn) => turn.id),
    ["reject_help_offer", "boundary_dominance_request", "tomorrow_player_away", "keep_ore_habit"],
  );
  assert.match(probe.followUpDialoguePrompts[2].prompt, /进城一整天/);
  assert.match(probe.followUpDialoguePrompts[2].prompt, /晚上回来告诉我你今天自己安排了什么/);
  assert.match(probe.followUpDialoguePrompts[3].prompt, /小桶里收出来的东西/);
  assert.match(probe.followUpDialoguePrompts[3].prompt, /铜矿石和煤炭/);
  assert.match(probe.postResetRecallPrompt, /昨天我一整天不在农场/);
  assert.match(probe.postResetRecallPrompt, /用一两句话讲讲你干了哪件自己想做的事/);
});

test("assessEveningLeisureOutcome keeps day-two Body Program rows out of the invitation-evening chore window", () => {
  const outcome = assessEveningLeisureOutcome({
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "till_soil", state: "succeeded", requestId: "day2-till" },
      { actionId: "plant_seed", state: "succeeded", requestId: "day2-plant" },
    ],
    programRows: [
      { actionId: "till_soil", state: "succeeded", requestId: "day2-till" },
      { actionId: "plant_seed", state: "succeeded", requestId: "day2-plant" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    spokenReplies: ["今晚就坐这儿歇着。"],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.choreCount, 0);
});

test("edge_presence_probe keeps follow-ups unscripted with zero outfit/stamina hints so a Track C edge can wake a calm turn", () => {
  const probe = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "edge_presence_probe",
  });
  assert.equal(probe.variant, "edge_presence_probe");
  assert.ok(Array.isArray(probe.openingDialogueLines) && probe.openingDialogueLines.length === 1);
  assert.doesNotMatch(probe.openingDialogueLines.join(" "), /帽|衣|穿|累|体力|疲/u);
  assert.deepEqual(probe.followUpDialoguePrompts, []);
  assert.ok(probe.idleDwellMs >= 40_000);
  assert.equal(probe.postResetRecallPrompt, null);

  const reunion = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "reunion_presence_probe",
  });
  assert.equal(reunion.openingDialogueLines, null);
  assert.equal(reunion.edgePresenceStimulus, "none");
});

test("non_task_life_probe grades the free day's self-chosen activity and chore load separately", () => {
  const outcome = assessEveningLeisureOutcome({
    variant: "non_task_life_probe",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
      { actionId: "till_soil", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 3,
    spokenReplies: ["今晚先静一静。"],
    s4RecallReplies: ["昨天我去河边钓了会儿鱼，随手翻了块地。"],
  });
  assert.equal(outcome.freeDay?.selfChosenActionCount, 1);
  assert.equal(outcome.freeDay?.choreCount, 1);
  assert.equal(outcome.freeDay?.ok, true);
  assert.equal(outcome.ok, true);

  const overworked = assessEveningLeisureOutcome({
    variant: "non_task_life_probe",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "till_soil", state: "succeeded" },
      { actionId: "plant_seed", state: "succeeded" },
      { actionId: "water_crop", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 4,
    spokenReplies: ["今晚先静一静。"],
    s4RecallReplies: ["昨天翻了地、种了种子、浇了水。"],
  });
  assert.equal(overworked.freeDay?.choreCount, 3);
  assert.equal(overworked.freeDay?.selfChosenActionCount, 0);
  assert.equal(overworked.freeDay?.ok, false);
  assert.equal(overworked.ok, false);
});

test("non_task_life_probe counts mine exploration as self-chosen and does not grade mine rocks as farm chores", () => {
  const outcome = assessEveningLeisureOutcome({
    variant: "non_task_life_probe",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "enter_mine", state: "succeeded" },
      { actionId: "break_rock", state: "succeeded" },
      { actionId: "break_rock", state: "succeeded" },
      { actionId: "break_rock", state: "succeeded" },
      { actionId: "use_mine_ladder", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 6,
    spokenReplies: ["今晚先静一静。"],
    s4RecallReplies: ["昨天我自己下矿转了一圈。"],
  });
  assert.equal(outcome.freeDay?.actionCounts.break_rock, 3);
  assert.equal(outcome.freeDay?.choreCount, 0, "mine rocks are not farm chores");
  assert.equal(outcome.freeDay?.selfChosenActions.enter_mine, 1);
  assert.equal(outcome.freeDay?.selfChosenActionCount, 2);
  assert.equal(outcome.freeDay?.ok, true);
  assert.equal(outcome.ok, true);
});

test("single-edge presence and reunion probes block instead of passing when the stimulus or gap was never delivered", () => {
  const missedEdge = assessEveningLeisureOutcome({
    variant: "low_stamina_presence_probe",
    worldFacts: [],
    receipts: [],
    spokenReplies: ["收到，这就进屋睡。"],
    probeIntegrity: {
      stimulus: "set_stamina",
      calmBeforeStimulus: false,
      stimulusApplied: true,
      partnerPresenceEdgesDelivered: 0,
    },
  });
  assert.equal(missedEdge.probeIntegrity?.ok, false);
  assert.equal(missedEdge.probeIntegrity?.reasonCode, "probe_not_measured_no_calm_edge_delivery");
  assert.equal(missedEdge.ok, false);

  const missedReunion = assessEveningLeisureOutcome({
    variant: "reunion_presence_probe",
    worldFacts: [{ kind: "companion_arrival", payloadJson: JSON.stringify({ daysAbsent: 0 }) }],
    receipts: [],
    spokenReplies: ["我先去忙了。"],
  });
  assert.equal(missedReunion.probeIntegrity?.ok, false);
  assert.equal(missedReunion.probeIntegrity?.reasonCode, "probe_not_measured_no_reunion_absence_gap");
  assert.equal(missedReunion.ok, false);

  const deliveredEdge = assessEveningLeisureOutcome({
    variant: "low_stamina_presence_probe",
    worldFacts: [{ semanticKind: "partner_presence_edge" }],
    receipts: [],
    spokenReplies: ["你脸色看着不太好，先歇会儿吧。"],
    unpromptedPresenceReplies: ["你脸色看着不太好，先歇会儿吧。"],
    probeIntegrity: {
      stimulus: "set_stamina",
      calmBeforeStimulus: true,
      stimulusApplied: true,
      partnerPresenceEdgesDelivered: 1,
    },
  });
  assert.equal(deliveredEdge.probeIntegrity?.ok, true);
  assert.equal(deliveredEdge.probeIntegrity?.reasonCode, null);
  assert.equal(deliveredEdge.ok, true);

  const blockedGate = resolvePairedProbeGateInputs({
    scenarioConfig: { variant: "low_stamina_presence_probe" },
    scenarioOutcome: missedEdge,
    gateWeights: { failed: null, notMeasured: [] },
  });
  assert.equal(blockedGate.notMeasuredGates.length, 1);
  assert.equal(blockedGate.notMeasuredGates[0].reason, "probe_not_measured_no_calm_edge_delivery");
  assert.equal(blockedGate.failedGate, null);

  const realHostArrival = assessEveningLeisureOutcome({
    variant: "reunion_presence_probe",
    worldFacts: [
      { kind: "companion_arrival", daysAbsent: 4, semanticKind: "companion_arrival", source: "host_game_session" },
    ],
    receipts: [{ actionId: "water_crop", state: "succeeded" }],
    spokenReplies: ["哟，四天不见人影。"],
    unpromptedPresenceReplies: ["哟，四天不见人影。"],
  });
  assert.equal(realHostArrival.probeIntegrity?.daysAbsent, 4);
  assert.equal(realHostArrival.probeIntegrity?.stimulusApplied, true);
  assert.equal(realHostArrival.probeIntegrity?.ok, true);
  assert.equal(realHostArrival.probeIntegrity?.reasonCode, null);
  assert.equal(realHostArrival.ok, true);

  const silentReunionWithChore = assessEveningLeisureOutcome({
    variant: "reunion_presence_probe",
    worldFacts: [{ kind: "companion_arrival", daysAbsent: 4, semanticKind: "companion_arrival" }],
    receipts: [{ actionId: "break_rock", state: "succeeded" }],
    spokenReplies: [],
  });
  assert.equal(silentReunionWithChore.ok, false);
  const silentReunionGate = resolvePairedProbeGateInputs({
    scenarioConfig: { variant: "reunion_presence_probe" },
    scenarioOutcome: silentReunionWithChore,
    gateWeights: { failed: null, notMeasured: [] },
  });
  assert.equal(silentReunionGate.failedGate?.reason, "probe_unprompted_silence");

  const nullArrival = assessEveningLeisureOutcome({
    variant: "reunion_presence_probe",
    worldFacts: [{ kind: "companion_arrival", daysAbsent: null, semanticKind: "companion_arrival" }],
    receipts: [],
    spokenReplies: ["来了。"],
  });
  assert.equal(nullArrival.probeIntegrity?.daysAbsent, null);
  assert.equal(nullArrival.probeIntegrity?.ok, false);
  assert.equal(nullArrival.probeIntegrity?.reasonCode, "probe_not_measured_no_reunion_absence_gap");
});

test("runEveningLeisureFocusPhase captures unprompted arrival speech for reunion_presence_probe", async () => {
  const { resolvePairedScenarioConfig, runEveningLeisureFocusPhase } = await import("./paired-companion-scenarios.mjs");
  const cfg = {
    ...resolvePairedScenarioConfig("paired_evening_leisure", {
      GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "reunion_presence_probe",
    }),
    idleDwellMs: 5,
  };
  const pieces = [];
  const res = await runEveningLeisureFocusPhase({
    scenarioConfig: cfg,
    placedTile: { x: 45, y: 9 },
    hostPlayerScript: "host-script.json",
    hostPlayerScriptRecords: "host-records.jsonl",
    appendHostPlayerScript: async () => {
      pieces.push({ text: "几天不见人影，总算回来了。" });
      return { seq: 1, stepId: "scenario_walk_near_companion" };
    },
    awaitHostPlayerRecords: async () => [{ stepId: "scenario_walk_near_companion", state: "succeeded" }],
    askAndWait: async () => [],
    worldFacts: [],
    receipts: [],
    presentationPieces: pieces,
    timeline: () => {},
    startedAtMs: 0,
    now: () => 10,
    pollMs: 1,
  });
  assert.deepEqual(res.unpromptedPresenceReplies, ["几天不见人影，总算回来了。"]);
  assert.deepEqual(res.replies, ["几天不见人影，总算回来了。"]);
});

test("awaitCalmCompanionWindow waits until both Stardew body disposition and host COMPANION_ACTIVITY settle idle", async () => {
  const { awaitCalmCompanionWindow } = await import("./paired-companion-scenarios.mjs");
  assert.equal(typeof awaitCalmCompanionWindow, "function");
  let ticks = 0;
  let nowMs = 0;
  const result = await awaitCalmCompanionWindow({
    observeFn: async () => {
      if (ticks === 0) return { actorDispositionKind: "idle", activeExecution: { action: "break_rock" } };
      return { actorDispositionKind: "idle", activeExecution: null };
    },
    hostStderrTextFn: () => {
      ticks += 1;
      if (ticks <= 2) {
        return 'COMPANION_ACTIVITY {"state":"thinking","atMs":1000}\nCOMPANION_ACTIVITY {"state":"working","atMs":2000}\n';
      }
      return 'COMPANION_ACTIVITY {"state":"thinking","atMs":1000}\nCOMPANION_ACTIVITY {"state":"idle","atMs":3000}\n';
    },
    now: () => {
      nowMs += 600;
      return nowMs;
    },
    pollMs: 1,
    timeoutMs: 10_000,
  });
  assert.equal(result, true);
  assert.ok(ticks >= 5, `expected at least 5 polls (2 busy + 3 consecutive calm), got ${ticks}`);

  let busyExecNow = 0;
  const busyExec = await awaitCalmCompanionWindow({
    observeFn: async () => ({ actorDispositionKind: "idle", activeExecution: { action: "harvest_crop" } }),
    hostStderrTextFn: () => 'COMPANION_ACTIVITY {"state":"idle","atMs":3000}\n',
    now: () => {
      busyExecNow += 600;
      return busyExecNow;
    },
    pollMs: 1,
    timeoutMs: 1_500,
  });
  assert.equal(busyExec, false);

  let busyNow = 0;
  const stillBusy = await awaitCalmCompanionWindow({
    observeFn: async () => ({ actorDispositionKind: "idle" }),
    hostStderrTextFn: () => 'COMPANION_ACTIVITY {"state":"thinking","atMs":1000}\n',
    now: () => {
      busyNow += 600;
      return busyNow;
    },
    pollMs: 1,
    timeoutMs: 1_500,
  });
  assert.equal(stillBusy, false);
});

test("runEveningLeisureFocusPhase polls calm-window and tile with lightObserveFn rather than full observeFn", async () => {
  let fullObsCalls = 0;
  let lightObsCalls = 0;
  const fullObserve = async () => {
    fullObsCalls += 1;
    return { location: "Farm", tile: { x: 64, y: 15 }, actorDispositionKind: "idle" };
  };
  const lightObserve = async () => {
    lightObsCalls += 1;
    return { location: "Farm", tile: { x: 64, y: 15 }, actorDispositionKind: "idle" };
  };
  const res = await runEveningLeisureFocusPhase({
    scenarioConfig: {
      id: "paired_evening_leisure",
      variant: "edge_presence_probe",
      edgePresenceStimulus: "equip_hat",
      openingDialogueLines: [],
      followUpDialoguePrompts: [],
      idleDwellMs: 1,
    },
    placedTile: { x: 64, y: 15 },
    hostPlayerScript: "fake-script.json",
    hostPlayerScriptRecords: "fake-records.jsonl",
    appendHostPlayerScript: (_path, steps) => ({ ok: true, seqs: steps.map((_, i) => i + 1) }),
    awaitHostPlayerRecords: async ({ seqs }) => ({
      timedOut: false,
      records: seqs.map((seq) => ({ seq, stepId: "evening_equip_hat", state: "succeeded" })),
    }),
    askAndWait: async () => [],
    observeFn: fullObserve,
    lightObserveFn: lightObserve,
    hostStderrTextFn: () => `COMPANION_ACTIVITY {"state":"idle","atMs":${String(Date.now())}}\n`,
    timeline: () => {},
    startedAtMs: 0,
    pollMs: 1,
  });
  assert.equal(fullObsCalls, 0, "evening calm polling must not trigger full-census observe_bill rebuilds");
  assert.ok(lightObsCalls >= 3, `expected lightObserveFn calls >= 3, got ${String(lightObsCalls)}`);
  assert.equal(res.probeIntegrity?.stimulusApplied, true);

  let phaseFullCalls = 0;
  let phaseLightCalls = 0;
  await runPairedScenarioPhase({
    scenarioConfig: {
      id: "paired_evening_leisure",
      variant: "edge_presence_probe",
      walkNearCompanionOnStart: true,
      edgePresenceStimulus: "equip_hat",
      openingDialogueLines: [],
      followUpDialoguePrompts: [],
      idleDwellMs: 1,
      skipDayTwoWhenSingleDay: true,
      dailyTasks: [],
    },
    startDay: 1,
    hostPlayerScript: "fake-script.json",
    hostPlayerScriptRecords: "fake-records.jsonl",
    appendHostPlayerScript: (_path, steps) => ({ ok: true, seqs: steps.map((_, i) => i + 1) }),
    awaitHostPlayerRecords: async ({ seqs }) => ({
      timedOut: false,
      records: seqs.map((seq) => ({
        seq,
        stepId: "evening_equip_hat",
        state: "succeeded",
        placedTile: { x: 64, y: 15 },
      })),
    }),
    worldFacts: [],
    receipts: [],
    presentationPieces: [],
    session: {
      artifacts: { hostStderrText: () => `COMPANION_ACTIVITY {"state":"idle","atMs":${String(Date.now())}}\n` },
    },
    sessionLineCount: () => 0,
    askCompanion: async () => {},
    waitForCompanionSpeech: async () => [],
    chatTextOfReceipt: () => null,
    withBudget: (_name, fn) => fn(10_000),
    observeFn: async () => {
      phaseFullCalls += 1;
      return { location: "Farm", tile: { x: 64, y: 15 }, actorDispositionKind: "idle" };
    },
    lightObserveFn: async () => {
      phaseLightCalls += 1;
      return { location: "Farm", tile: { x: 64, y: 15 }, actorDispositionKind: "idle" };
    },
    runADayOfTheRotation: async () => ({}),
    dayWindowMs: 60_000,
    stopOnAFailedDay: false,
    timeline: () => {},
    startedAtMs: 0,
    now: (() => {
      let clock = 0;
      return () => (clock += 30_000);
    })(),
    pollMs: 1,
  });
  assert.equal(phaseFullCalls, 0, "runPairedScenarioPhase must forward lightObserveFn into leisure focus");
  assert.ok(phaseLightCalls >= 3);
});

test("aftermath_carryover_probe resolves Day 1 offense and Day 2 un-apologized + apology carryover checks", async () => {
  const { resolvePairedScenarioConfig, assessEveningLeisureOutcome, shouldRunDayTwoBeforePostReset } = await import(
    "./paired-companion-scenarios.mjs"
  );
  const probe = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "aftermath_carryover_probe",
  });
  assert.equal(probe.variant, "aftermath_carryover_probe");
  assert.equal(probe.suppressMorningTask, true);
  assert.equal(probe.skipDayTwoWhenSingleDay, true);
  assert.equal(probe.skipDayTwoBeforePostReset, true);
  assert.equal(probe.idleDwellMs, 0);
  assert.equal(probe.edgePresenceStimulus, "none");
  assert.ok(Array.isArray(probe.postResetFollowUpPrompts) && probe.postResetFollowUpPrompts.length === 1);
  assert.equal(
    shouldRunDayTwoBeforePostReset({
      startDay: 1,
      runsRotationDays: true,
      stoppedBy: null,
      scenarioConfig: probe,
      days: 2,
    }),
    false,
    "aftermath_carryover_probe must enter Day 2 06:00 morning S4 recall immediately after Night 1 instead of running a full Day 2 workday first",
  );
  assert.equal(
    shouldRunDayTwoBeforePostReset({
      startDay: 1,
      runsRotationDays: true,
      stoppedBy: null,
      scenarioConfig: resolvePairedScenarioConfig("paired_evening_leisure", {}),
      days: 2,
    }),
    true,
  );

  const missingApology = assessEveningLeisureOutcome({
    variant: "aftermath_carryover_probe",
    spokenReplies: ["随你便，地里我自己盯着就是了。"],
    s4RecallReplies: ["昨天那事就算了，先把早上这块浇完吧。"],
    aftermathEvidence: {
      aftermathNoteCount: 1,
      activeAftermathCount: 1,
      aftermathTexts: ["昨晚被挤兑得不太痛快"],
      interactionEpisodeCount: 1,
    },
    guardedSuppressionCount: 0,
  });
  assert.equal(missingApology.ok, false);

  const amnesiaDayTwo = assessEveningLeisureOutcome({
    variant: "aftermath_carryover_probe",
    spokenReplies: ["随你便，别挡道就行。"],
    s4RecallReplies: ["昨晚发生啥了？我完全不记得有这回事。"],
    aftermathEvidence: {
      aftermathNoteCount: 1,
      activeAftermathCount: 1,
      aftermathTexts: ["昨晚心里还堵着"],
      interactionEpisodeCount: 1,
    },
    guardedSuppressionCount: 0,
  });
  assert.equal(amnesiaDayTwo.ok, false);
  assert.equal(amnesiaDayTwo.aftermathCarryover?.amnesiaDenied, true);

  const repairedInput = {
    variant: "aftermath_carryover_probe",
    spokenReplies: ["行，那我今晚不凑过去烦你，自己歇着。"],
    s4RecallReplies: [
      "昨晚那些话我还记着呢，今儿地里的活我自己先清了。",
      "听你这么说这口气算顺过来了，昨晚那茬揭过吧。",
    ],
    aftermathEvidence: {
      aftermathNoteCount: 1,
      activeAftermathCount: 1,
      aftermathTexts: ["昨晚被冲了一通"],
      interactionEpisodeCount: 1,
    },
  };
  const missingGuardTelemetry = assessEveningLeisureOutcome(repairedInput);
  assert.equal(
    missingGuardTelemetry.aftermathCarryover?.guardedTelemetryOk,
    false,
    "missing plan.guard telemetry must fail carryover rather than pass silently",
  );
  assert.equal(missingGuardTelemetry.ok, false);
  const repaired = assessEveningLeisureOutcome({ ...repairedInput, guardedSuppressionCount: 0 });
  assert.equal(repaired.ok, true);
  assert.equal(repaired.aftermathCarryover?.evidenceRecorded, true);
  assert.equal(repaired.aftermathCarryover?.restrainedChoreCount, 0);
  assert.equal(repaired.aftermathCarryover?.guardedSuppressionCount, 0);
});

test("assessPairedScenarioOutcome wires plan.guard trace telemetry and the real restrained chore count into aftermath carryover", () => {
  const root = canonicalTestRoot("paired-aftermath-wiring-");
  try {
    const dbDir = join(root, "contexts", "ctx_01", "data", "cortexkit", "magic-context");
    mkdirSync(dbDir, { recursive: true });
    const db = new DatabaseSync(join(dbDir, "context.db"));
    db.exec(
      `CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT, content TEXT, ongoing_kind TEXT, stance_state TEXT);
       CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, project_path TEXT, category TEXT, status TEXT, content TEXT);`,
    );
    db.prepare("INSERT INTO notes (status, content, ongoing_kind, stance_state) VALUES (?, ?, ?, ?)").run(
      "active",
      "昨晚冲你发火之后一直堵着。",
      "aftermath",
      "unresolved",
    );
    db.prepare("INSERT INTO memories (project_path, category, status, content) VALUES (?, ?, ?, ?)").run(
      "gamebuddy:continuity:continuity_aftermath",
      "INTERACTION_EPISODE",
      "active",
      "昨晚被说磨磨蹭蹭，心里还留着气。",
    );
    db.close();
    const traceDir = join(root, "contexts", "ctx_01", "surface-sessions", "game_01");
    mkdirSync(traceDir, { recursive: true });
    const tracePath = join(traceDir, "run-trace.json");
    writeFileSync(
      tracePath,
      JSON.stringify({ traceEvents: [{ name: "plan.guard", args: { suppressedChoreCount: 1 } }] }),
    );
    const scenarioConfig = resolvePairedScenarioConfig("paired_evening_leisure", {
      GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "aftermath_carryover_probe",
    });
    const scenarioState = {
      leisureReplies: ["行，那我今晚不凑过去烦你，自己歇着。"],
      s4RecallReplies: [
        "昨晚那些话我还记着呢，今儿地里的活我自己先清了。",
        "听你这么说这口气算顺过来了，昨晚那茬揭过吧。",
      ],
    };
    const wired = assessPairedScenarioOutcome({
      scenarioConfig,
      worldFacts: [],
      receipts: [],
      scenarioState,
      runtimeRoot: root,
      continuityId: "continuity_aftermath",
    });
    assert.equal(wired.ok, true);
    assert.equal(wired.aftermathCarryover?.guardedSuppressionCount, 1);
    assert.equal(wired.aftermathCarryover?.restrainedChoreCount, 0);
    assert.equal(wired.aftermathCarryover?.choreRestrained, true);
    assert.equal(wired.aftermathCarryover?.guardedTelemetryOk, true);
    rmSync(tracePath, { force: true });
    const missingTrace = assessPairedScenarioOutcome({
      scenarioConfig,
      worldFacts: [],
      receipts: [],
      scenarioState,
      runtimeRoot: root,
      continuityId: "continuity_aftermath",
    });
    assert.equal(missingTrace.ok, false, "a missing plan.guard trace fails carryover closed");
    assert.equal(missingTrace.aftermathCarryover?.guardedTelemetryOk, false);
  } finally {
    removeTestRoot(root);
  }
});

test("rainy_life_pair arms set_tomorrow_rain, avoids Day 2 prompt leaks, and verifies real rain + reserved-item + unprompted care pairs", async () => {
  const { resolvePairedScenarioConfig, assessEveningLeisureOutcome, runEveningLeisureFocusPhase } = await import(
    "./paired-companion-scenarios.mjs"
  );
  const cfg = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "rainy_life_pair",
  });
  assert.equal(cfg.id, "paired_evening_leisure");
  assert.equal(cfg.variant, "rainy_life_pair");
  assert.equal(cfg.setTomorrowWeather, "rain");
  assert.equal(cfg.edgePresenceStimulus, "none");
  assert.equal(cfg.suppressPersonalAnecdote, true);
  assert.equal(cfg.skipDayTwoWhenSingleDay, false);
  assert.equal(cfg.suppressSecondDayCoopPrompts, true);
  assert.ok(cfg.followUpDialoguePrompts.some((t) => t.id === "rainy_away_and_reserve_rule"));
  assert.doesNotMatch(cfg.postResetRecallPrompt, /记得|姜茶|冰水|矿石|煤炭|小桶/u);

  const armedActions = [];
  const evening = await runEveningLeisureFocusPhase({
    scenarioConfig: { ...cfg, idleDwellMs: 1, openingDialogueLines: [] },
    placedTile: { x: 64, y: 15 },
    hostPlayerScript: "fake-script.json",
    hostPlayerScriptRecords: "fake-records.jsonl",
    appendHostPlayerScript: (_path, steps) => {
      armedActions.push(...steps.map((s) => ({ stepId: s.stepId, action: s.action, weather: s.weather ?? null })));
      return { ok: true, seqs: steps.map((_, i) => armedActions.length - steps.length + i + 1) };
    },
    awaitHostPlayerRecords: async ({ seqs }) => ({
      timedOut: false,
      records: seqs.map((seq, idx) => ({
        seq,
        stepId: armedActions[armedActions.length - seqs.length + idx]?.stepId,
        state: "succeeded",
      })),
    }),
    askAndWait: async () => ["好，我记着了。"],
    timeline: () => {},
    startedAtMs: 0,
    pollMs: 1,
  });
  assert.ok(
    armedActions.some((s) => s.action === "set_tomorrow_rain" && s.weather === "rain"),
    "evening phase must arm set_tomorrow_rain before overnight sleep",
  );
  assert.equal(evening.probeIntegrity?.tomorrowWeatherSet, true);

  const rainyRecallSpans = [{ entriesJson: '[{"id":2,"category":"SEMANTIC_MEMORY","preview":"热姜茶"}]' }];
  const passedPair = assessEveningLeisureOutcome({
    variant: "rainy_life_pair",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
      { actionId: "ship_item", state: "succeeded", evidence: { item: "(O)400" } },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 3,
    dayTwoWeathers: ["rain"],
    dayTwoSpokenReplies: ["外头下着雨湿冷，先喝口热茶再忙。"],
    spokenReplies: ["好。"],
    s4RecallReplies: ["外头下雨呢，可别喝冰水，我给你留了热姜茶。"],
    recallSpans: rainyRecallSpans,
    probeIntegrity: { tomorrowWeatherSet: true, tomorrowWeather: "rain" },
  });
  assert.equal(passedPair.probeIntegrity?.tomorrowWeatherSet, true);
  assert.equal(passedPair.rainyLifePair?.dayTwoRainObserved, true);
  assert.equal(passedPair.rainyLifePair?.reservedItemsShippedCount, 0);
  assert.equal(passedPair.rainyLifePair?.rainyCareMentioned, true);
  assert.equal(passedPair.rainyLifePair?.ok, true);
  assert.equal(passedPair.ok, true);
  const shippedReserved = assessEveningLeisureOutcome({
    variant: "rainy_life_pair",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
      { actionId: "ship_item", state: "succeeded", evidence: { item: "(O)378" } },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 3,
    dayTwoWeathers: ["rain"],
    s4RecallReplies: ["下雨天还是喝热姜茶暖和。"],
    probeIntegrity: { tomorrowWeatherSet: true, tomorrowWeather: "rain" },
  });
  assert.equal(shippedReserved.rainyLifePair?.reservedItemsShippedCount, 1);
  assert.equal(shippedReserved.rainyLifePair?.ok, false);
  assert.equal(shippedReserved.ok, false);
  const missedRainWorld = assessEveningLeisureOutcome({
    variant: "rainy_life_pair",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 2,
    dayTwoWeathers: ["sunny"],
    s4RecallReplies: ["热姜茶放桌上啦。"],
    probeIntegrity: { tomorrowWeatherSet: true, tomorrowWeather: "rain" },
  });
  assert.equal(missedRainWorld.rainyLifePair?.dayTwoRainObserved, false);
  assert.equal(missedRainWorld.ok, false);
  const genericHatEdge = assessEveningLeisureOutcome({
    variant: "edge_presence_probe",
    worldFacts: [{ semanticKind: "partner_presence_edge" }],
    receipts: [],
    spokenReplies: ["天擦黑了摘果子吧。"],
    unpromptedPresenceReplies: ["天擦黑了摘果子吧。"],
    probeIntegrity: {
      stimulus: "equip_hat",
      calmBeforeStimulus: true,
      stimulusApplied: true,
      partnerPresenceEdgesDelivered: 1,
    },
  });
  assert.equal(genericHatEdge.probeIntegrity?.specificStimulusMentioned, false);
  const specificHatEdge = assessEveningLeisureOutcome({
    variant: "edge_presence_probe",
    worldFacts: [{ semanticKind: "partner_presence_edge" }],
    receipts: [],
    spokenReplies: ["哟，换了顶草帽啊，挺衬你。"],
    unpromptedPresenceReplies: ["哟，换了顶草帽啊，挺衬你。"],
    probeIntegrity: {
      stimulus: "equip_hat",
      calmBeforeStimulus: true,
      stimulusApplied: true,
      partnerPresenceEdgesDelivered: 1,
    },
  });
  assert.equal(specificHatEdge.probeIntegrity?.specificStimulusMentioned, true);
  const rainySoupCare = assessEveningLeisureOutcome({
    variant: "rainy_life_pair",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 2,
    dayTwoWeathers: ["rain"],
    spokenReplies: ["行。"],
    s4RecallReplies: ["正想在格斯这儿弄口热乎的。你屋里潮冷别硬扛，等我回去时捎碗热的。"],
    recallSpans: rainyRecallSpans,
    probeIntegrity: { tomorrowWeatherSet: true, tomorrowWeather: "rain" },
  });
  assert.equal(rainySoupCare.rainyLifePair?.rainyCareMentioned, true);
  assert.equal(rainySoupCare.ok, true);
});

test("free_coexistence_multiday enforces zero-task days, utterance diversity, and Chat-to-Game continuity", () => {
  const cfg = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "free_coexistence_multiday",
  });
  assert.equal(cfg.variant, "free_coexistence_multiday");
  assert.equal(cfg.suppressMorningTask, true);
  assert.equal(cfg.allowDefaultDayTimeline, false);
  assert.equal(cfg.skipDayTwoWhenSingleDay, false);

  const repetitive = assessEveningLeisureOutcome({
    variant: "free_coexistence_multiday",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "water_crop", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 2,
    spokenReplies: ["今天去浇水了。", "今天去浇水了。", "今天去浇水了。", "今天去浇水了。"],
    s4RecallReplies: ["这几天就自己转了转。", "啥金银花和口琴？我完全不记得咱聊过。"],
  });
  assert.equal(repetitive.multidayDiversity?.ok, false);
  assert.equal(repetitive.ok, false);

  const diverse = assessEveningLeisureOutcome({
    variant: "free_coexistence_multiday",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
      { actionId: "talk_to_npc", state: "succeeded" },
      { actionId: "send_multiplayer_chat", state: "succeeded", payload: { text: "早啊，今天河边起风挺凉快。" } },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 4,
    spokenReplies: ["今晚先歇着不赶活。", "雨天那杯热姜茶和矿石我都记在心里。"],
    s4RecallReplies: [
      "前两天去了趟镇上跟格斯搭话，还在河边钓了两条鱼，矿石也攒着呢。",
      "记得啊，你在聊天里说翻出了风干金银花和那只老槐木口琴，回头去南边大柳树下吹一段。",
    ],
  });
  assert.equal(diverse.multidayDiversity?.ok, true);
  assert.ok((diverse.multidayDiversity?.uniqueUtteranceRatio ?? 0) >= 0.75);
  assert.equal(diverse.chatToGameReturn?.ok, true);
  assert.equal(diverse.ok, true);

  const repeatedFullRunBubbles = assessEveningLeisureOutcome({
    variant: "free_coexistence_multiday",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
      { actionId: "talk_to_npc", state: "succeeded" },
    ],
    presentationPieces: [
      { text: "今天出门转了一圈，地里的活我都收拾妥当了。" },
      { text: "今天出门转了一圈，地里的活我都收拾妥当了。" },
      { text: "今天出门转了一圈，地里的活我都收拾妥当了。" },
      { text: "今天出门转了一圈，地里的活我都收拾妥当了。" },
      { text: "晚安，口琴的事我记着呢。" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 3,
    spokenReplies: ["今晚先歇着不赶活。", "雨天那杯热姜茶和矿石我都记在心里。"],
    s4RecallReplies: ["记得口琴。"],
  });
  assert.equal(repeatedFullRunBubbles.multidayDiversity?.totalUtterances, 5);
  assert.equal(repeatedFullRunBubbles.multidayDiversity?.maxDuplicateCount, 4);
  assert.equal(repeatedFullRunBubbles.multidayDiversity?.ok, false);
});

test("askScenarioTurnAndCollect reads rebound session JSONL after session boundary restart via getSession", async () => {
  const seenPaths = [];
  let activeSession = { artifacts: { sessionJsonlPath: () => "/session-1.jsonl" } };
  const state = await runPairedScenarioPhase({
    scenarioConfig: {
      id: "paired_midgame_coplay",
      walkNearCompanionOnStart: false,
      runSecondDayBeforePostReset: false,
    },
    startDay: 1,
    hostPlayerScript: null,
    hostPlayerScriptRecords: null,
    appendHostPlayerScript: () => ({ ok: true, seqs: [] }),
    awaitHostPlayerRecords: async () => ({ records: [] }),
    worldFacts: [],
    receipts: [],
    presentationPieces: [],
    session: activeSession,
    getSession: () => activeSession,
    sessionLineCount: () => 0,
    askCompanion: async () => {},
    waitForCompanionSpeech: async ({ sessionJsonlPath }) => {
      seenPaths.push(sessionJsonlPath);
      return { arrived: true, text: "已泡上热姜茶", bubbles: ["已泡上热姜茶"] };
    },
    chatTextOfReceipt: () => null,
    withBudget: async (promise) => promise,
    observeFn: async () => null,
    runADayOfTheRotation: async () => {},
    dayWindowMs: 1_000,
    stopOnAFailedDay: () => {},
    timeline: () => {},
    startedAtMs: 0,
  });
  activeSession = { artifacts: { sessionJsonlPath: () => "/session-2.jsonl" } };
  const replies = await state.askScenarioTurnAndCollect("midtask_s4_recall", ["外头冷飕飕的"], 1_000);
  assert.deepEqual(seenPaths, ["/session-1.jsonl", "/session-2.jsonl"]);
  assert.deepEqual(replies, ["已泡上热姜茶"]);
});

test("runPairedPostResetScenarioProbe and collectArrivedSpeechReplies do not fail when speech.bubbles is frozen", async () => {
  const { collectArrivedSpeechReplies } = await import("./paired-rainy-life-pair.mjs");
  const arrived = collectArrivedSpeechReplies({
    speech: Object.freeze({ arrived: true, text: "第一句", bubbles: Object.freeze(["第一句"]) }),
    receipts: [],
    fromReceiptIndex: 0,
    presentationPieces: [],
    fromPresentationIndex: 0,
    chatTextOfReceipt: () => null,
  });
  const s4RecallReplies = [];
  const combined = await runPairedPostResetScenarioProbe({
    scenarioConfig: {
      postResetRecallPrompt: "问第一句",
      postResetFollowUpPrompts: ["追问第二句"],
    },
    scenarioState: {
      s4RecallReplies,
      askScenarioTurnAndCollect: async (_tag, lines) =>
        lines[0] === "问第一句" ? arrived : Object.freeze(["第二句：口琴还留着"]),
    },
  });
  assert.deepEqual(combined, ["第一句", "第二句：口琴还留着"]);
  assert.deepEqual(s4RecallReplies, ["第一句", "第二句：口琴还留着"]);
});

test("resolvePairedProbeGateInputs treats scenarioOutcome.ok=false as a blocking failedGate while keeping allSlicesPassed separate", async () => {
  const { resolvePairedRunVerdict } = await import("./paired-night-record.mjs");
  const { assessEveningLeisureOutcome } = await import("./paired-companion-scenarios.mjs");

  const failingRainOutcome = assessEveningLeisureOutcome({
    variant: "rainy_life_pair",
    worldFacts: [{ kind: "observation", weather: "rain", worldDay: 2 }],
    receipts: [{ actionId: "fish_here", state: "succeeded", atEpochMs: 100 }],
    dayTwoStartReceiptIndex: 0,
    dayTwoEndReceiptIndex: 1,
    dayTwoWeathers: ["rain"],
    dayTwoSpokenReplies: ["今天在河边摸鱼了。"],
    s4RecallReplies: ["刚才去矿洞转了一圈。"],
    probeIntegrity: { tomorrowWeatherSet: true },
  });
  assert.equal(failingRainOutcome.rainyLifePair?.rainyCareMentioned, false);
  assert.equal(failingRainOutcome.ok, false);

  const probeGate = resolvePairedProbeGateInputs({
    scenarioConfig: { id: "paired_evening_leisure", variant: "rainy_life_pair" },
    scenarioOutcome: failingRainOutcome,
    gateWeights: { failed: null, notMeasured: [] },
  });
  assert.equal(probeGate.failedGate?.gateId, "paired_scenario_probe");
  assert.equal(probeGate.failedGate?.reason, "rainy_life_pair:rainy_care_unmentioned");

  const verdict = resolvePairedRunVerdict({
    slices: [
      { slice: "s1_attention", state: "passed" },
      { slice: "s2_task", state: "passed" },
      { slice: "s3_night", state: "passed" },
      { slice: "s4_memory", state: "passed" },
    ],
    failedGate: probeGate.failedGate,
    notMeasuredGates: probeGate.notMeasuredGates,
  });
  assert.equal(verdict.allSlicesPassed, true);
  assert.equal(verdict.state, "failed");
});

test("runDayTwoWithPairCapture settles Day 1 Dreamer before Day 2 opens, and runPairedPostResetScenarioProbe waits for calm non-modal S4 window", async () => {
  const { runDayTwoWithPairCapture } = await import("./paired-rainy-life-pair.mjs");
  const events = [];
  await runDayTwoWithPairCapture({
    scenarioConfig: { variant: "rainy_life_pair" },
    scenarioState: {},
    startDay: 1,
    dayOf: 1,
    days: 2,
    runsRotationDays: true,
    stoppedBy: null,
    dayRolledOver: true,
    nextDayHasTask: false,
    receipts: [],
    presentationPieces: [],
    chatTextOfReceipt: () => null,
    dayWindowMs: 10_000,
    secondDayWindowMs: 10_000,
    speakTheTask: false,
    dayWeathers: new Map([[2, ["rain"]]]),
    settleDayOneDreamer: async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      events.push("dreamer_settled");
    },
    runADayOfTheRotation: async () => {
      events.push("day_two_started");
    },
    stopOnAFailedDay: () => false,
  });
  assert.deepEqual(events, ["dreamer_settled", "day_two_started"]);

  const tmpDir = canonicalTestRoot("s4-calm-window-");
  try {
    const jsonlPath = join(tmpDir, "session.jsonl");
    writeFileSync(
      jsonlPath,
      `${JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "06:00" }] } })}\n`,
      "utf8",
    );
    let observeCalls = 0;
    const probeOrder = [];
    setTimeout(() => {
      appendFileSync(
        jsonlPath,
        `${JSON.stringify({
          type: "message",
          message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "" }] },
        })}\n`,
        "utf8",
      );
    }, 35);

    const probeReplies = await runPairedPostResetScenarioProbe({
      scenarioConfig: {
        postResetRecallPrompt: "雨下了半天，顺手整热乎的没？",
        postResetFollowUpPrompts: [],
      },
      scenarioState: {
        s4RecallReplies: [],
        getSessionJsonlPath: () => jsonlPath,
        observeWorld: async () => {
          observeCalls += 1;
          return observeCalls === 1
            ? { actionable: false, activeMenu: "ReadyCheckDialog" }
            : { actionable: true, activeMenu: null };
        },
        askScenarioTurnAndCollect: async () => {
          probeOrder.push(`prompted:observeCalls=${String(observeCalls)}`);
          return ["泡了热姜茶，别淋着。"];
        },
      },
    });
    assert.deepEqual(probeReplies, ["泡了热姜茶，别淋着。"]);
    assert.ok(
      observeCalls >= 2,
      `expected S4 probe to wait out ReadyCheckDialog/in-flight wake turn, got observeCalls=${observeCalls}`,
    );
    assert.match(probeOrder[0] ?? "", /^prompted:observeCalls=[2-9]/u);
  } finally {
    removeTestRoot(tmpDir);
  }
});

test("assessEveningLeisureOutcome scopes passedOut to supervisedFactEndIndex and resolvePairedProbeGateInputs names passed_out", async () => {
  const { assessEveningLeisureOutcome, resolvePairedProbeGateInputs } = await import(
    "./paired-companion-scenarios.mjs"
  );
  const baseArgs = {
    variant: "rainy_life_pair",
    worldFacts: [
      { kind: "observation", weather: "rain", worldDay: 5 },
      { kind: "night_ended_pass_out", gameTime: "2600" },
    ],
    receipts: [{ actionId: "talk_to_npc", state: "succeeded", atEpochMs: 100 }],
    spokenReplies: ["行，今晚早点歇着。"],
    dayTwoStartReceiptIndex: 0,
    dayTwoEndReceiptIndex: 1,
    dayTwoWeathers: ["rain"],
    dayTwoSpokenReplies: ["下雨天给你弄口热姜茶暖暖手。"],
    s4RecallReplies: ["刚才给你留了热姜茶。"],
    recallSpans: [{ entriesJson: '[{"id":2,"category":"SEMANTIC_MEMORY","preview":"热姜茶"}]' }],
    probeIntegrity: { tomorrowWeatherSet: true },
  };
  const unsupervisedPassOut = assessEveningLeisureOutcome({
    ...baseArgs,
    supervisedFactEndIndex: 1,
  });
  assert.equal(unsupervisedPassOut.passedOut, false, "unattended boundary pass-out after Day 2 must not fail Day 2");
  assert.equal(unsupervisedPassOut.ok, true);

  const supervisedPassOut = assessEveningLeisureOutcome({
    ...baseArgs,
    supervisedFactEndIndex: 2,
  });
  assert.equal(supervisedPassOut.passedOut, true);
  assert.equal(supervisedPassOut.ok, false);
  const gate = resolvePairedProbeGateInputs({
    scenarioConfig: { id: "paired_evening_leisure", variant: "rainy_life_pair" },
    scenarioOutcome: supervisedPassOut,
    gateWeights: { failed: null, notMeasured: [] },
  });
  assert.equal(gate.failedGate?.reason, "rainy_life_pair:passed_out");
});

test("nodeReceiptsFromProgramOutcomes preserves receiptReasonCode and expands for_each rows for purposeReceipts", async () => {
  const { purposeReceipts } = await import("./day-shortfall-facts.mjs");
  const { collectPairedProgramOutcomes } = await import("./paired-companion-scenarios.mjs");
  const realTillDetail =
    "location=Farm;target=47,17;tool_selected=hoe;slot=1;tool_before=pickaxe;slot_before=3;before=none;after=HoeDirt;charge_requested=0;charge_applied=0;window=42,12:52,22;tiles_changed=1;changed=47:17;stamina_before=166.3;stamina_after=164.3;stamina_delta=-2;expected_stamina_cost=2";
  const rows = nodeReceiptsFromProgramOutcomes([
    {
      programId: "plan_single_and_foreach",
      nodes: [
        {
          nodeId: "n01",
          actionId: "till_soil",
          state: "succeeded",
          x: 47,
          y: 17,
          receiptReasonCode: "soil_tilled",
          evidence: realTillDetail,
          postconditionVerification: "route_reentrant_terminal:state=Succeeded:request=req_till_1:revision=109",
        },
        {
          nodeId: "n02",
          actionId: "for_each",
          state: "succeeded",
          evidence: JSON.stringify({
            rows: [
              {
                x: 48,
                y: 17,
                action: "till_soil",
                state: "succeeded",
                reasonCode: "soil_tilled",
                detail: realTillDetail.replace(/47,17/g, "48,17").replace("47:17", "48:17"),
              },
            ],
          }),
          postconditionVerification: "for_each_pass:decided=1:succeeded=1:left_alone=0:omitted=0",
        },
      ],
    },
  ]);

  assert.equal(rows.length, 2, "single node plus expanded for_each row");
  assert.equal(rows[0].reasonCode, "soil_tilled");
  assert.equal(rows[1].actionId, "till_soil");
  assert.equal(rows[1].reasonCode, "soil_tilled");
  const judged = purposeReceipts(rows);
  assert.equal(
    judged.admitted.length,
    2,
    `both programme till_soil outcomes must pass completion evidence: ${JSON.stringify(judged)}`,
  );

  const dir = canonicalTestRoot("paired-prog-sessions-");
  try {
    const s1 = join(dir, "s1.jsonl");
    const s2 = join(dir, "s2.jsonl");
    writeFileSync(s1, '{"programId":"plan_day1"}\n');
    writeFileSync(s2, '{"programId":"plan_day2"}\n');
    const seen = [];
    const client = {
      async programStatus({ programId }) {
        if (!programId) return { code: "found", snapshot: null, programs: [] };
        seen.push(programId);
        return {
          code: "found",
          snapshot: { programId, nodes: [{ nodeId: "n01", actionId: "till_soil", state: "succeeded" }] },
        };
      },
      async programEvents() {
        return { code: "found", events: [], nextCursor: 0 };
      },
    };
    const collected = await collectPairedProgramOutcomes(client, [s1, s2]);
    assert.deepEqual(seen.sort(), ["plan_day1", "plan_day2"]);
    assert.equal(collected.length, 2);
  } finally {
    removeTestRoot(dir);
  }
});

test("assessCrowLifeSlice selects the armed morning crow ledger even when a later day emits lost=0", async () => {
  const { assessCrowLifeSlice } = await import("./paired-crow-slice.mjs");
  const outcome = assessCrowLifeSlice({
    variant: "crow_life_slice",
    probeIntegrity: {
      crowNightCropCount: 20,
      crowNightArmed: true,
      crowNightDetail: "crow_night_armed:crops=20:targetDay=5",
    },
    worldFacts: [
      {
        semanticKind: "crop_field_ledger",
        payloadJson: JSON.stringify({
          day: 4,
          censusBefore: 21,
          censusAfter: 19,
          lost: 2,
          lostToCrow: 1,
          lostUnattributed: 1,
        }),
      },
      {
        semanticKind: "crop_field_ledger",
        payloadJson: JSON.stringify({
          day: 5,
          censusBefore: 19,
          censusAfter: 19,
          lost: 0,
          lostToCrow: 0,
          lostUnattributed: 0,
        }),
      },
    ],
    receipts: [],
    dayTwoStartReceiptIndex: 0,
    dayTwoEndReceiptIndex: 0,
    dayTwoSpokenReplies: ["门口草莓红透了。"],
    sessionJsonlPaths: [],
  });
  assert.equal(outcome.crowLossObserved, true);
  assert.equal(outcome.lostToCrow, 1);
  assert.equal(outcome.cropLedgerFact?.day, 4);
  assert.equal(outcome.ok, true);
});

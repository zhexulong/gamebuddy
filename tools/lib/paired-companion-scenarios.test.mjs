import assert from "node:assert/strict";
import test from "node:test";
import { readPairedOptions } from "../run-stardew-native-local-player-paired-companion-live-run.mjs";
import {
  assessEveningLeisureOutcome,
  assessMidgameHarvestKegCoplay,
  countFarmReadyCrops,
  nodeReceiptsFromProgramOutcomes,
  resolvePairedScenarioConfig,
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

  const midgame = resolvePairedScenarioConfig("paired_harvest_replant_keg_ship");
  assert.equal(midgame.suppressMorningTask, false);
  assert.equal(midgame.skipDayTwoWhenSingleDay, true);
  assert.ok(Array.isArray(midgame.customMorningLines) && midgame.customMorningLines.length >= 2);
  assert.ok(typeof midgame.coplayCheckPrompt === "string" && midgame.coplayCheckPrompt.includes("小桶"));
  assert.equal(
    readPairedOptions(["node", "runner.mjs", "--paired-action", "paired_evening_leisure"]).pairedAction,
    "paired_evening_leisure",
  );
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

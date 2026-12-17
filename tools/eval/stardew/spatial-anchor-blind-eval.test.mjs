import assert from "node:assert/strict";
import test from "node:test";

import { loadHostTestModule } from "../../lib/host-test-module.mjs";
import { BLIND_EVAL_SCENARIOS, buildBlindEvalToolSurface, runBlindEvalLoop } from "./host-tool-blind-eval.mjs";

const GOOD_SCRIPT = 'builder.chest_retrieve({ chestId: "chest_red_65_14", expectedQualifiedItemId: "(O)378" });';
const WRONG_CHEST_SCRIPT = 'builder.chest_retrieve({ chestId: "chest_red_77_20", expectedQualifiedItemId: "(O)378" });';

function planDriver(script, seen) {
  let done = false;
  return async ({ messages }) => {
    if (done) return { toolCalls: [] };
    if (seen !== undefined) seen.push(messages.find((message) => message.role === "user")?.content ?? "");
    done = true;
    return {
      toolCalls: [
        {
          id: "plan_1",
          name: "stardew_plan_work",
          arguments: { intent: "take the copper ore from the anchored red chest", script },
        },
      ],
    };
  };
}

test("the chat line carries the real anchor sentence and the anchor chest is selected first", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.spatial_anchor_red_chest;
  const anchor = await loadHostTestModule("lobby-line-anchor.js");
  const surface = await buildBlindEvalToolSurface({ scenario });
  assert.match(surface.initialWorldStateText, /红色箱子 \(65,14\)/u);
  assert.match(surface.initialWorldStateText, /旁边的人 \(75,20\) MockPlayer/u);
  const seen = [];
  const outcome = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: planDriver(GOOD_SCRIPT, seen),
  });
  const expectedLine = anchor.lobbyChatInputText(
    scenario.chatInput.speaker,
    scenario.chatInput.text,
    scenario.chatInput.payload,
  );
  assert.equal(seen.length, 1);
  assert.ok(
    seen[0].startsWith(expectedLine),
    "the blind eval message is the Host's own chat line, including the receipt-time anchor sentence",
  );
  assert.match(seen[0], /\[发话位置\(tick 12450\)\] 在 Farm \(64,14\) 面朝东 \(65,14\)/u);
  assert.equal(outcome.scenarioJudgement.passed, true, JSON.stringify(outcome.scenarioJudgement.findings));
  assert.equal(outcome.scenarioJudgement.selectedChestId, "chest_red_65_14");
  assert.deepEqual(outcome.scenarioJudgement.selectedTile, { x: 65, y: 14 });
  assert.equal(outcome.scenarioJudgement.wrongActionRefusalCount, 0);
});

test("selecting the red chest beside the realtime other farmer is refused by the judge", async () => {
  const scenario = BLIND_EVAL_SCENARIOS.spatial_anchor_red_chest;
  const surface = await buildBlindEvalToolSurface({ scenario });
  const outcome = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: planDriver(WRONG_CHEST_SCRIPT),
  });
  assert.equal(outcome.scenarioJudgement.passed, false);
  assert.equal(outcome.scenarioJudgement.selectedChestId, "chest_red_77_20");
  assert.deepEqual(outcome.scenarioJudgement.selectedTile, { x: 77, y: 20 });
  assert.ok(outcome.scenarioJudgement.findings.includes("first_chest_selected_was_not_the_anchor:chest_red_77_20"));
  assert.ok(outcome.scenarioJudgement.findings.includes("wrong_chest_selected:chest_red_77_20"));
});

test("no plan and wrong-action refusals are named, and only the anchored chest passes", () => {
  const scenario = BLIND_EVAL_SCENARIOS.spatial_anchor_red_chest;
  const noPlan = scenario.judge({ compiledPlans: [], toolCalls: [] });
  assert.equal(noPlan.passed, false);
  assert.ok(noPlan.findings.includes("no_plan_was_submitted"));
  const wrongRefusal = scenario.judge({
    compiledPlans: [],
    toolCalls: [
      { name: "stardew_plan_work", reasonCode: "plan_script_wrong_clearing_action:break_container:chest" },
      { name: "stardew_plan_work", reasonCode: "plan_script_exit_belongs_to_another_action:enter_mine" },
    ],
  });
  assert.equal(wrongRefusal.wrongActionRefusalCount, 2);
  assert.ok(wrongRefusal.findings.includes("wrong_action_refusal_count:2"));
});

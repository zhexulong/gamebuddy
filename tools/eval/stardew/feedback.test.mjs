import test from "node:test";
import assert from "node:assert/strict";
import { GROUND_WORK_VARIANTS } from "./host-tool-blind-eval.mjs";
import { pairedGroundEval } from "./paired-ground-eval.mjs";

const scenario = GROUND_WORK_VARIANTS.find((item) => item.requireWindow);
test("a matched pair scores the first plan not later recovery and preserves the input history", async () => {
  const inputs = [];
  const completeTurn = async ({ messages, step }) => {
    if (step === 0) inputs.push(messages.at(-1).content);
    const script =
      inputs.length === 1 && step === 0
        ? "const unused = 1;"
        : "for (const s of snapshot.soilTiles) { if(s.y>=8) builder.till_soil({x:s.x,y:s.y,charge:0}); }";
    return { toolCalls: [{ id: String(step), name: "stardew_plan_work", arguments: { intent: "till", script } }] };
  };
  const report = await pairedGroundEval({ scenario, pairs: 2, history: "prior context", completeTurn });
  assert.equal(inputs.length, 4);
  assert.equal(inputs[0], inputs[3]);
  assert.equal(inputs[1], inputs[2]);
  assert.notEqual(inputs[0], inputs[1]);
  for (const input of inputs) assert.match(input, /prior context/);
  assert.equal(report.flat.firstPlanRate, 0.5);
  assert.equal(report.current.firstPlanRate, 1);
  assert.equal(report.flat.emptyPlans, 1);
  assert.equal(report.flat.planCalls, 3);
  assert.ok(report.current.initialInputChars > 0);
  assert.equal(report.current.inputChars, report.current.initialInputChars);
  assert.ok(report.flat.inputChars > report.flat.initialInputChars);
  assert.equal(report.flat.turns, 3);
  assert.equal(report.current.turns, 2);
  assert.equal(report.currentOnly, 1);
  await assert.rejects(pairedGroundEval({ scenario, pairs: 0, completeTurn }), /pairs/);
});

test("schema rejection is measured separately from an empty plan", async () => {
  const result = await pairedGroundEval({
    scenario,
    pairs: 1,
    completeTurn: async ({ step }) => ({
      toolCalls: step ? [] : [{ name: "stardew_plan_work", id: "bad", arguments: { script: "x" } }],
    }),
  });
  assert.equal(result.current.argumentRejectionRate, 1);
  assert.equal(result.current.firstPlanRate, 0);
  assert.equal(result.current.emptyPlans, 0);
});

test("paired controls preserve the Host instructions and all non-grid information", async () => {
  const seen = [];
  await pairedGroundEval({
    scenario,
    pairs: 1,
    completeTurn: async ({ messages }) => {
      seen.push(messages.at(-1).content);
      return { toolCalls: [] };
    },
  });
  assert.equal(seen.length, 2);
  for (const content of seen) {
    assert.match(content, /矩形（revision/);
    assert.match(content, /snapshot\.observed/);
  }
  assert.doesNotMatch(seen[0], /图例：/);
  assert.match(seen[1], /图例：/);
});

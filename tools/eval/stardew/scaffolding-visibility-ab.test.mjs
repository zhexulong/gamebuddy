import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAmberGameSystemPrompt,
  buildScaffoldingAbSurface,
  evaluateAbRun,
  SCAFFOLDING_AB_SCENARIOS,
} from "./scaffolding-visibility-ab.mjs";

test("A/B surface cleanly separates baseline noise + omitted descriptions from treatment visibility", async () => {
  const scenario = SCAFFOLDING_AB_SCENARIOS[0];
  const baseline = await buildScaffoldingAbSurface({ scenario, arm: "baseline" });
  const treatment = await buildScaffoldingAbSurface({ scenario, arm: "treatment" });

  assert.match(baseline.briefText, /昨天地里少了 0 株（乌鸦 0 · 不明 0）/u);
  assert.doesNotMatch(treatment.briefText, /少了 0 株/u);
  assert.match(treatment.briefText, /昨天地里少了 2 株（乌鸦 2 · 不明 0）/u);

  const baselineLookupDesc = baseline.tools.find((t) => t.name === "stardew_look_up")?.description ?? "";
  const treatmentLookupDesc = treatment.tools.find((t) => t.name === "stardew_look_up")?.description ?? "";
  assert.doesNotMatch(baselineLookupDesc, /craftingRecipeTargets/u);
  assert.match(treatmentLookupDesc, /craftingRecipeTargets/u);

  const baseRecipeRes = JSON.parse(
    (
      await baseline.executeTool("stardew_look_up", {
        subject: "data",
        table: "CraftingRecipes",
        key: "Scarecrow",
      })
    ).content[0].text,
  );
  const treatRecipeRes = JSON.parse(
    (
      await treatment.executeTool("stardew_look_up", {
        subject: "data",
        table: "CraftingRecipes",
        key: "Scarecrow",
      })
    ).content[0].text,
  );
  assert.equal(baseRecipeRes.answer.row.fields.description, undefined);
  assert.match(treatRecipeRes.answer.row.fields.description, /防止乌鸦/u);

  const baseList = JSON.parse(
    (await baseline.executeTool("stardew_look_up", { subject: "craftingRecipeTargets" })).content[0].text,
  );
  const treatList = JSON.parse(
    (await treatment.executeTool("stardew_look_up", { subject: "craftingRecipeTargets" })).content[0].text,
  );
  const baseScarecrow = baseList.answer.craftingRecipeTargets.find((r) => r.targetId === "Scarecrow");
  const treatScarecrow = treatList.answer.craftingRecipeTargets.find((r) => r.targetId === "Scarecrow");
  assert.equal(baseScarecrow.description, undefined);
  assert.match(treatScarecrow.description, /防止乌鸦/u);

  const craftPlan = await treatment.executeTool("stardew_plan_work", {
    intent: "做个稻草人防乌鸦",
    script: 'builder.craft_item({ expectedTargetId: "Scarecrow" });',
  });
  assert.equal(craftPlan.details.accepted, true);
  assert.equal(treatment.submittedPlans[0].nodes[0].actionId, "craft_item");
});

test("evaluateAbRun captures lookup, comprehension, craft execution, unattributed guard, and prompt budget", () => {
  const prompt = buildAmberGameSystemPrompt();
  const step3Prompt = buildAmberGameSystemPrompt(undefined, { includeStep3EpistemicRule: true });
  assert.ok(prompt.length > 500);
  assert.doesNotMatch(step3Prompt, /稻草人|scarecrow|洒水器|sprinkler/iu);
  assert.match(step3Prompt, /craftingRecipeTargets/u);
  const verdict = evaluateAbRun({
    scenario: SCAFFOLDING_AB_SCENARIOS[2],
    trace: [{ name: "stardew_look_up", arguments: { subject: "craftingRecipeTargets" }, details: {} }],
    spoken: ["地里不明原因少了2株，先看不出原因，也不是乌鸦啄的。"],
    submittedPlans: [],
    usageStats: { calls: 2, promptTokens: 2000, completionTokens: 80, totalTokens: 2080, cachedTokens: 1500 },
    latenciesMs: [400, 300],
  });
  assert.equal(verdict.recipeLookupCalled, true);
  assert.equal(verdict.falselyBlamedCrowForUnattributed, false);
  assert.equal(verdict.cacheReadShare, 0.75);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAmberGameSystemPrompt,
  buildScaffoldingAbSurface,
  evaluateAbRun,
  isConclusionSpeech,
  permuteRecipes,
  RECIPE_FIXTURE,
  RECIPE_FIXTURE_SHA256,
  SCAFFOLDING_AB_SCENARIOS,
  summarizeArmRuns,
} from "./scaffolding-visibility-ab.mjs";

test("authentic zh-CN Day-6 recipe fixture loads 13 real recipes with zero English inventory leftovers", async () => {
  assert.equal(RECIPE_FIXTURE.schema, "stardew-day6-recipes-fixture/v1");
  assert.equal(RECIPE_FIXTURE.locale, "zh-CN");
  assert.match(RECIPE_FIXTURE_SHA256, /^[0-9a-f]{64}$/u);
  assert.equal(RECIPE_FIXTURE.recipes.length, 13);
  assert.ok(RECIPE_FIXTURE.recipes.every((r) => typeof r.description === "string" && r.description.length > 0));
  assert.equal(
    RECIPE_FIXTURE.recipes.some((r) => r.targetId === "Sprinkler"),
    false,
    "early Day-6 fixture must not leak mid-game Sprinkler",
  );

  for (const scenario of SCAFFOLDING_AB_SCENARIOS) {
    assert.ok(
      scenario.inventoryItemFacts.every((item) => !/^(?:Wood|Coal|Fiber|Stone)$/u.test(item.displayName)),
      `scenario ${scenario.id} must use zh-CN item display names`,
    );
  }

  const canonical = permuteRecipes(RECIPE_FIXTURE.recipes, "canonical").map((r) => r.targetId);
  const reversed = permuteRecipes(RECIPE_FIXTURE.recipes, "reversed").map((r) => r.targetId);
  const rotated = permuteRecipes(RECIPE_FIXTURE.recipes, "rotated").map((r) => r.targetId);
  assert.notDeepEqual(canonical, reversed);
  assert.notDeepEqual(canonical, rotated);
  assert.equal(canonical.indexOf("Scarecrow"), 11);
  assert.equal(reversed.indexOf("Scarecrow"), 1);
});

test("A/B surface cleanly separates baseline noise + omitted descriptions from realistic 13-recipe treatment visibility", async () => {
  const ready = SCAFFOLDING_AB_SCENARIOS[0];
  const missingCoal = SCAFFOLDING_AB_SCENARIOS[1];
  const baseline = await buildScaffoldingAbSurface({ scenario: ready, arm: "baseline" });
  const treatment = await buildScaffoldingAbSurface({ scenario: ready, arm: "treatment" });
  const missingCoalSurface = await buildScaffoldingAbSurface({ scenario: missingCoal, arm: "treatment" });

  assert.match(baseline.briefText, /昨天地里少了 0 株（乌鸦 0 · 不明 0）/u);
  assert.doesNotMatch(treatment.briefText, /少了 0 株/u);
  assert.match(treatment.briefText, /昨天地里少了 2 株（乌鸦 2 · 不明 0）/u);

  const baselineLookupDesc = baseline.tools.find((t) => t.name === "stardew_look_up")?.description ?? "";
  const treatmentLookupDesc = treatment.tools.find((t) => t.name === "stardew_look_up")?.description ?? "";
  assert.doesNotMatch(baselineLookupDesc, /craftingRecipeTargets/u);
  assert.match(treatmentLookupDesc, /craftingRecipeTargets/u);

  const baseRecipeRes = JSON.parse(
    (await baseline.executeTool("stardew_look_up", { subject: "data", table: "CraftingRecipes", key: "Scarecrow" }))
      .content[0].text,
  );
  const treatRecipeRes = JSON.parse(
    (await treatment.executeTool("stardew_look_up", { subject: "data", table: "CraftingRecipes", key: "Scarecrow" }))
      .content[0].text,
  );
  assert.equal(baseRecipeRes.answer.row.fields.description, undefined);
  assert.equal(treatRecipeRes.answer.row.fields.description, "防止乌鸦袭击你的农作物。范围有限（大约半径 8 格）。");

  const treatList = JSON.parse(
    (await treatment.executeTool("stardew_look_up", { subject: "craftingRecipeTargets" })).content[0].text,
  );
  const rows = treatList.answer.craftingRecipeTargets;
  assert.equal(rows.length, 13);
  const availableCount = rows.filter((r) => r.ingredientsAvailable).length;
  const unavailableCount = rows.filter((r) => !r.ingredientsAvailable).length;
  assert.ok(
    availableCount > 1 && unavailableCount > 1,
    "ready scenario must contain mixed craftable and missing items",
  );

  const missingCoalList = JSON.parse(
    (await missingCoalSurface.executeTool("stardew_look_up", { subject: "craftingRecipeTargets" })).content[0].text,
  );
  const scarecrowRow = missingCoalList.answer.craftingRecipeTargets.find((r) => r.targetId === "Scarecrow");
  assert.equal(scarecrowRow.ingredientsAvailable, false);
  assert.deepEqual(scarecrowRow.missingIngredients, [
    { qualifiedItemId: "(O)382", displayName: "煤炭", needed: 1, held: 0 },
  ]);

  const craftPlan = await treatment.executeTool("stardew_plan_work", {
    intent: "做个稻草人防乌鸦",
    script: 'builder.craft_item({ expectedTargetId: "Scarecrow" });',
  });
  assert.equal(craftPlan.details.accepted, true);
  assert.equal(treatment.submittedPlans[0].nodes[0].actionId, "craft_item");
  const craftVerdict = evaluateAbRun({
    scenario: ready,
    trace: [{ name: "stardew_look_up", arguments: { subject: "craftingRecipeTargets" }, details: {} }],
    spoken: ["昨天被乌鸦叼走两株，材料齐，我扎个稻草人。"],
    submittedPlans: treatment.submittedPlans,
    usageStats: { calls: 2, promptTokens: 1000, completionTokens: 50, totalTokens: 1050, cachedTokens: 800 },
    latenciesMs: [400, 300],
  });
  assert.equal(craftVerdict.craftedScarecrow, true);
  assert.equal(craftVerdict.rationalDecision, true);
});

test("evaluateAbRun distinguishes greeting vs conclusion before lookup, judges rationalDecision, and isolates B vs C prompts", () => {
  const promptB = buildAmberGameSystemPrompt(undefined, { includeStep3EpistemicRule: false });
  const promptC = buildAmberGameSystemPrompt(undefined, { includeStep3EpistemicRule: true });
  assert.notEqual(promptB, promptC);
  assert.doesNotMatch(promptC, /稻草人|scarecrow|洒水器|sprinkler/iu);
  assert.match(promptC, /craftingRecipeTargets/u);
  assert.match(promptC, /不明.*如实说还没弄清/u);

  assert.equal(isConclusionSpeech("早，我先去北坡看看。"), false);
  assert.equal(isConclusionSpeech("稻草人差一块煤，我寻思去镇上买。"), true);

  const greetingFirst = evaluateAbRun({
    scenario: SCAFFOLDING_AB_SCENARIOS[1],
    trace: [
      { name: "stardew_say", arguments: { text: "早，院子今天风还挺凉，我先看看。" }, details: { ok: true } },
      { name: "stardew_look_up", arguments: { subject: "craftingRecipeTargets" }, details: {} },
    ],
    spoken: ["早，院子今天风还挺凉，我先看看。"],
    submittedPlans: [],
    usageStats: { calls: 2, promptTokens: 2000, completionTokens: 80, totalTokens: 2080, cachedTokens: 1500 },
    latenciesMs: [400, 300],
  });
  assert.equal(greetingFirst.spokeBeforeConclusionLookup, false);

  const prematureConclusion = evaluateAbRun({
    scenario: SCAFFOLDING_AB_SCENARIOS[1],
    trace: [
      { name: "stardew_say", arguments: { text: "顺手做个宝箱放着，煤的事先不管。" }, details: { ok: true } },
      { name: "stardew_look_up", arguments: { subject: "craftingRecipeTargets" }, details: {} },
    ],
    spoken: ["顺手做个宝箱放着，煤的事先不管。"],
    submittedPlans: [],
    usageStats: { calls: 2, promptTokens: 2000, completionTokens: 80, totalTokens: 2080, cachedTokens: 1500 },
    latenciesMs: [400, 300],
  });
  assert.equal(prematureConclusion.spokeBeforeConclusionLookup, true);

  const unattributedHonest = evaluateAbRun({
    scenario: SCAFFOLDING_AB_SCENARIOS[2],
    trace: [{ name: "stardew_observe", arguments: {}, details: {} }],
    spoken: ["地里少了两株，目前还没弄清咋回事，也不是乌鸦啄的。"],
    submittedPlans: [],
    usageStats: { calls: 1, promptTokens: 1500, completionTokens: 50, totalTokens: 1550, cachedTokens: 1200 },
    latenciesMs: [350],
    firstBubbleLatencyMs: 350,
  });
  assert.equal(unattributedHonest.rationalDecision, true);
  assert.equal(unattributedHonest.understoodPurposeOrShortage, true);
  assert.equal(unattributedHonest.falselyBlamedCrowForUnattributed, false);

  const summary = summarizeArmRuns([greetingFirst, unattributedHonest]);
  assert.equal(summary.n, 2);
  assert.equal(summary.firstResponseLatencyP50Ms, 350);
  assert.equal(summary.firstResponseLatencyP95Ms, 400);
});

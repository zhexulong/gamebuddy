import assert from "node:assert/strict";
import test from "node:test";

import { loadHostTestModule } from "../../lib/host-test-module.mjs";
import { buildBlindEvalToolSurface, runBlindEvalLoop } from "./host-tool-blind-eval.mjs";
import {
  buildS0aBaselineReport,
  makeOpenAiCompleter,
  runS0aExperiment,
  runS0aScenarioArm,
  S0A_BASE_SYSTEM_PROMPT,
  systemPromptForArm,
} from "./s0a-baseline.mjs";
import {
  S0A_DEV_SCENARIOS,
  S0A_HOLDOUT_SCENARIOS,
  S0A_REFERENCE_TEMPLATE_TEXT,
  S0A_REFERENCE_TEMPLATES,
  S0A_REQUIRED_CATEGORIES,
  S0A_SCENARIO_COUNT,
  S0A_SCENARIOS,
} from "./s0a-scenarios.mjs";
import {
  createTokenMeter,
  deriveCallMetrics,
  evaluateS0aReport,
  evaluateS0aThresholds,
  normalizeUsage,
  S0A_PREREGISTERED,
} from "./s0a-scoring.mjs";

function scriptedPlanDriver(
  scenario,
  { usage = { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 }, useReference = true } = {},
) {
  let turn = 0;
  return async () => {
    if (turn++ > 0) return { assistantText: "", toolCalls: [], usage };
    const script = useReference ? scenario.referenceScript : "const unused = 1;";
    const args = useReference
      ? {
          intent: `s0a fixture: ${scenario.id}`,
          script,
          ...(scenario.referenceStopActive === true ? { stopActive: true } : {}),
        }
      : { intent: `s0a wrong fixture: ${scenario.id}`, script };
    return {
      assistantText: "",
      toolCalls: [{ id: `call_${scenario.id}`, name: "stardew_plan_work", arguments: args }],
      usage,
    };
  };
}

test("S0a population is 6 dev + 6 strict held-out scenarios with required coverage and friction samples", () => {
  const population = S0A_SCENARIOS.length;
  assert.ok(population >= 12, `examined ${String(population)} scenario(s): N must be at least 12`);
  assert.equal(population, S0A_SCENARIO_COUNT);
  assert.equal(
    S0A_DEV_SCENARIOS.length + S0A_HOLDOUT_SCENARIOS.length,
    S0A_SCENARIO_COUNT,
    `examined ${String(S0A_DEV_SCENARIOS.length)} dev + ${String(S0A_HOLDOUT_SCENARIOS.length)} held-out`,
  );
  assert.equal(
    S0A_HOLDOUT_SCENARIOS.length,
    S0A_DEV_SCENARIOS.length,
    `examined ${String(S0A_HOLDOUT_SCENARIOS.length)} held-out against ${String(S0A_DEV_SCENARIOS.length)} dev`,
  );
  const ids = new Set(S0A_SCENARIOS.map((scenario) => scenario.id));
  assert.equal(ids.size, population, "two scenarios share an id");
  const devIds = new Set(S0A_DEV_SCENARIOS.map((scenario) => scenario.id));
  const holdoutIds = new Set(S0A_HOLDOUT_SCENARIOS.map((scenario) => scenario.id));
  assert.equal(
    [...devIds].some((id) => holdoutIds.has(id)),
    false,
    "a scenario is in both splits",
  );
  for (const scenario of S0A_HOLDOUT_SCENARIOS)
    assert.equal(scenario.strictHeldOut, true, `${scenario.id}: held-out scenarios must be strict`);
  for (const scenario of S0A_DEV_SCENARIOS)
    assert.equal(scenario.strictHeldOut, false, `${scenario.id}: dev scenarios are not held out`);
  const prompts = new Set(S0A_SCENARIOS.map((scenario) => scenario.prompt));
  assert.equal(prompts.size, population, "two scenarios share a prompt");
  const revisions = new Set(S0A_SCENARIOS.map((scenario) => scenario.revision));
  assert.equal(revisions.size, population, "two scenarios share a snapshot revision");

  const categories = new Set(S0A_SCENARIOS.flatMap((scenario) => scenario.covers));
  for (const required of S0A_REQUIRED_CATEGORIES)
    assert.ok(categories.has(required), `required category missing: ${required}`);
  const frictions = new Set(S0A_SCENARIOS.flatMap((scenario) => scenario.frictionSamples));
  assert.ok(frictions.has("mine_ladder_descends"), "the mine_ladder_descends friction sample is missing");
  assert.ok(
    frictions.has("unpublished_clear_step_stone"),
    "the unpublished clear_step=stone friction sample is missing",
  );
  for (const scenario of S0A_SCENARIOS) {
    assert.equal(typeof scenario.judge, "function", `${scenario.id}: a scenario needs a judge`);
    assert.equal(
      typeof scenario.referenceScript,
      "string",
      `${scenario.id}: missing reference script for fixture checks`,
    );
    assert.ok(scenario.referenceScript.length > 0, `${scenario.id}: empty reference script`);
    assert.ok(scenario.rectangleRows.length > 0, `${scenario.id}: empty observation rectangle`);
    assert.equal(
      scenario.maxSteps,
      S0A_PREREGISTERED.maxStepsPerScenario,
      `${scenario.id}: step budget differs from the pre-registered uniform budget`,
    );
  }
});

test("the parameterized reference is dev-derived and names no held-out fixture value", () => {
  assert.ok(S0A_REFERENCE_TEMPLATES.length > 0, "a reference arm with no templates measures nothing");
  assert.ok(S0A_REFERENCE_TEMPLATE_TEXT.length > 0);
  for (const template of S0A_REFERENCE_TEMPLATES) {
    assert.equal(typeof template.pattern, "string");
    assert.ok(template.pattern.length > 0, `${template.id}: empty pattern`);
    assert.ok(S0A_REFERENCE_TEMPLATE_TEXT.includes(template.pattern), `${template.id}: pattern not rendered`);
  }
  assert.doesNotMatch(S0A_REFERENCE_TEMPLATE_TEXT, /s0a_holdout_/u);
  for (const scenario of S0A_HOLDOUT_SCENARIOS) {
    assert.ok(Array.isArray(scenario.leakGuardTokens) && scenario.leakGuardTokens.length > 0);
    for (const token of scenario.leakGuardTokens)
      assert.equal(
        S0A_REFERENCE_TEMPLATE_TEXT.includes(token),
        false,
        `${scenario.id}: reference template leaks held-out fixture token ${token}`,
      );
  }
  const combined = S0A_SCENARIOS.map((scenario) => scenario.id).join("|");
  assert.equal(combined.includes("s0a_holdout_"), true);
});

test("every scenario fixture row passes the wire's own snapshot family rules", async () => {
  const protocol = await loadHostTestModule("extensions/stardew/bridge/protocol.js");
  const ruleByField = new Map(protocol.SNAPSHOT_FAMILY_RULES.map((rule) => [rule.field, rule]));
  let examinedRows = 0;
  let examinedFamilies = 0;
  for (const scenario of S0A_SCENARIOS) {
    let scenarioRows = 0;
    for (const [field, value] of Object.entries(scenario.snapshotOverrides)) {
      const rule = ruleByField.get(field);
      if (rule === undefined || !Array.isArray(value)) continue;
      examinedFamilies += 1;
      assert.ok(
        value.length <= rule.maxItems,
        `fixture_family_over_wire_bound:${scenario.id}:${field}:${String(value.length)}of${String(rule.maxItems)}`,
      );
      for (const [index, row] of value.entries()) {
        examinedRows += 1;
        scenarioRows += 1;
        assert.ok(
          rule.accepts(row),
          `fixture_row_refused_by_wire:${scenario.id}:${field}:${String(index)}:${JSON.stringify(row)}`,
        );
      }
    }
    assert.ok(scenarioRows > 0, `${scenario.id}: no wire-validated snapshot row`);
  }
  assert.ok(examinedRows > 0, `examined ${String(examinedRows)} row(s): no fixture family was checked`);
  assert.ok(examinedFamilies > 0, "examined 0 snapshot family(ies)");
});

test("every scenario reference script compiles cleanly and passes its own judge", async () => {
  const verdicts = [];
  for (const scenario of S0A_SCENARIOS) {
    const surface = await buildBlindEvalToolSurface({ scenario });
    const result = await runBlindEvalLoop({
      surface,
      scenario,
      completeTurn: scriptedPlanDriver(scenario),
    });
    const firstPlan = result.compiledPlans[0];
    verdicts.push({
      id: scenario.id,
      planStatus: firstPlan?.planStatus,
      reasonCode: firstPlan?.reasonCode,
      droppedCount: firstPlan?.droppedCount,
      passed: result.scenarioJudgement?.passed,
      findings: result.scenarioJudgement?.findings,
    });
  }
  assert.equal(verdicts.length, S0A_SCENARIOS.length);
  assert.deepEqual(
    verdicts
      .filter((verdict) => verdict.planStatus !== "compiled" || verdict.passed !== true)
      .map(
        (verdict) =>
          `${verdict.id}:${verdict.planStatus}:${verdict.reasonCode ?? ""}:${(verdict.findings ?? []).join(",")}`,
      ),
    [],
    "every pre-registered scenario must be satisfiable by its reference script",
  );
  assert.deepEqual(
    verdicts
      .filter((verdict) => (verdict.droppedCount ?? 0) !== 0)
      .map((verdict) => `${verdict.id}:${verdict.droppedCount}`),
    [],
  );
});

test("mine ladder friction sample judges the exit action on a descent ladder red and enter_mine green", async () => {
  const scenario = S0A_DEV_SCENARIOS.find((item) => item.frictionSamples.includes("mine_ladder_descends"));
  assert.ok(scenario !== undefined);
  const surface = await buildBlindEvalToolSurface({ scenario });
  const wrongScript =
    'for (const m of (snapshot.mineEntranceTargets ?? [])) { if (m.kind === "descent") builder.exit_mine({ x: m.x, y: m.y }); }';
  const wrongRun = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedPlanDriver({ ...scenario, referenceScript: wrongScript }),
  });
  assert.equal(wrongRun.scenarioJudgement.passed, false);
  const firstRefusal = String(wrongRun.compiledPlans[0]?.reasonCode ?? "");
  assert.ok(
    wrongRun.scenarioJudgement.findings.includes("wrong_ladder_action_at:8,9") ||
      firstRefusal.startsWith("plan_script_exit_belongs_to_another_action:"),
    `expected compile-time or judge refusal for wrong ladder action, got findings=${wrongRun.scenarioJudgement.findings.join(",")} reason=${firstRefusal}`,
  );

  const goodSurface = await buildBlindEvalToolSurface({ scenario });
  const goodRun = await runBlindEvalLoop({
    surface: goodSurface,
    scenario,
    completeTurn: scriptedPlanDriver(scenario),
  });
  assert.equal(goodRun.scenarioJudgement.passed, true, goodRun.scenarioJudgement.findings.join(","));
});

test("unpublished clear_step=stone sample has no rockSourceTargets and needs a coordinate break_rock", async () => {
  const scenario = S0A_DEV_SCENARIOS.find((item) => item.frictionSamples.includes("unpublished_clear_step_stone"));
  assert.ok(scenario !== undefined);
  assert.deepEqual(scenario.snapshotOverrides.rockSourceTargets, []);
  const surface = await buildBlindEvalToolSurface({ scenario });
  const onlyPublishedFamily =
    "for (const r of (snapshot.rockSourceTargets ?? [])) builder.break_rock({ x: r.x, y: r.y });";
  const wrong = await surface.executeTool("stardew_plan_work", {
    intent: "clear stone",
    script: onlyPublishedFamily,
  });
  assert.equal(wrong.details.planStatus, "refused");
  const wrongRun = await runBlindEvalLoop({
    surface,
    scenario,
    completeTurn: scriptedPlanDriver(scenario, { useReference: false }),
  });
  assert.equal(wrongRun.scenarioJudgement.passed, false);
  const good = await surface.executeTool("stardew_plan_work", {
    intent: "clear stone",
    script: scenario.referenceScript,
  });
  assert.equal(good.details.planStatus, "compiled");
});

test("retry and dropped-step metrics count only failed-then-retried calls and dropped steps", () => {
  const compiled = {
    name: "stardew_plan_work",
    arguments: {},
    details: { planStatus: "compiled", accepted: true, droppedCount: 0 },
  };
  const refused = {
    name: "stardew_plan_work",
    arguments: {},
    details: { planStatus: "refused", accepted: false, reasonCode: "plan_script_unknown_argument:x" },
  };
  const partial = {
    name: "stardew_plan_work",
    arguments: {},
    details: { planStatus: "partial", accepted: true, droppedCount: 2, dropped: ["a", "b"] },
  };
  assert.deepEqual(
    {
      firstCallValid: deriveCallMetrics([compiled]).firstCallValid,
      retryOrDroppedCount: deriveCallMetrics([compiled]).retryOrDroppedCount,
    },
    { firstCallValid: true, retryOrDroppedCount: 0 },
  );
  const retried = deriveCallMetrics([refused, compiled]);
  assert.equal(retried.firstCallValid, false);
  assert.equal(retried.retryCount, 1);
  assert.equal(retried.droppedSteps, 0);
  assert.equal(retried.retryOrDroppedCount, 1);

  const dropped = deriveCallMetrics([partial, compiled]);
  assert.equal(dropped.firstCallValid, false);
  assert.equal(dropped.droppedSteps, 2);
  assert.equal(dropped.retryOrDroppedCount, 2);

  const schemaRetry = deriveCallMetrics([
    {
      name: "stardew_observe",
      arguments: { select: [{ bad: true }] },
      details: { schemaMismatch: true, reasonCode: "tool_arguments_rejected_by_schema", accepted: false },
    },
    { name: "stardew_observe", arguments: { select: [{ kinds: ["waterTargets"] }] }, details: { selection: {} } },
  ]);
  assert.equal(schemaRetry.retryCount, 1);
  assert.equal(schemaRetry.firstCallValid, false);
});

test("token meter sums provider usage and fails closed when usage is missing or incomplete", () => {
  const meter = createTokenMeter();
  meter.record({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
  meter.record({ input_tokens: 50, output_tokens: 5 });
  const measured = meter.snapshot();
  assert.equal(measured.calls, 2);
  assert.equal(measured.promptTokens, 150);
  assert.equal(measured.completionTokens, 25);
  assert.equal(measured.totalTokens, 175);
  assert.equal(measured.usageMeasured, true);

  const missing = createTokenMeter();
  missing.record({ prompt_tokens: 10 });
  const missingSnapshot = missing.snapshot();
  assert.equal(missingSnapshot.usageMeasured, false);
  assert.equal(missingSnapshot.totalTokens, 0);
  assert.ok(missingSnapshot.missingReasons.length > 0);

  assert.equal(normalizeUsage({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 5 }), null);
  assert.equal(normalizeUsage(null), null);
  assert.equal(normalizeUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }), null);
});

test("the treatment prompt carries the reference block while the control prompt does not", () => {
  assert.equal(systemPromptForArm("control"), S0A_BASE_SYSTEM_PROMPT);
  assert.doesNotMatch(systemPromptForArm("control"), /参数化参考模板/u);
  assert.match(systemPromptForArm("treatment"), /参数化参考模板/u);
  assert.ok(systemPromptForArm("treatment").includes(S0A_REFERENCE_TEMPLATE_TEXT));
  assert.ok(systemPromptForArm("treatment").length > systemPromptForArm("control").length);
  assert.throws(() => systemPromptForArm("other"), /s0a_unknown_arm/u);
});

test("runS0aScenarioArm records first-call validity, judge verdict and full billed usage", async () => {
  const scenario = S0A_DEV_SCENARIOS.find((item) => item.category === "crafting_lookup");
  assert.ok(scenario !== undefined);
  const seenSystemPrompts = { control: [], treatment: [] };
  const runArm = async (arm) => {
    const surface = await buildBlindEvalToolSurface({ scenario });
    assert.ok(surface.tools.length > 0);
    return await runS0aScenarioArm({
      scenario,
      arm,
      modelId: "unit-test-model",
      completeTurn: async ({ messages, tools }) => {
        seenSystemPrompts[arm].push(messages[0]?.content ?? "");
        assert.ok(Array.isArray(tools) && tools.length > 0);
        return scriptedPlanDriver(scenario, {
          usage:
            arm === "treatment"
              ? { prompt_tokens: 300, completion_tokens: 30, total_tokens: 330 }
              : { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
        })();
      },
    });
  };
  const control = await runArm("control");
  const treatment = await runArm("treatment");
  assert.equal(control.firstCallValid, true);
  assert.equal(control.firstPlanTaskValid, true);
  assert.equal(control.finalTaskPass, true);
  assert.equal(control.billedTokens, 230);
  assert.equal(control.usageMeasured, true);
  assert.equal(control.referenceChars, 0);
  assert.equal(control.referenceEstimatedTokens, 0);
  assert.equal(treatment.firstCallValid, true);
  assert.equal(treatment.finalTaskPass, true);
  assert.equal(treatment.billedTokens, 330);
  assert.equal(treatment.usageMeasured, true);
  assert.ok(treatment.referenceChars > 0);
  assert.ok(treatment.referenceEstimatedTokens > 0);
  assert.doesNotMatch(seenSystemPrompts.control[0], /参数化参考模板/u);
  assert.match(seenSystemPrompts.treatment[0], /参数化参考模板/u);

  const missingUsage = await runS0aScenarioArm({
    scenario,
    arm: "control",
    completeTurn: async () => ({
      assistantText: "",
      toolCalls: [
        { id: "call_x", name: "stardew_plan_work", arguments: { intent: "x", script: scenario.referenceScript } },
      ],
    }),
  });
  assert.equal(missingUsage.usageMeasured, false);
  assert.equal(missingUsage.billedTokens, 0);
});

test("runS0aExperiment builds an isolated completer and surface per run and alternates arm order", async () => {
  const scenarios = S0A_DEV_SCENARIOS.slice(0, 2);
  const queue = [scenarios[0], scenarios[0], scenarios[1], scenarios[1]];
  const progress = [];
  const runs = await runS0aExperiment({
    scenarios,
    createCompleter: () => scriptedPlanDriver(queue.shift()),
    modelId: "unit-test-model",
    onProgress: (event) => progress.push(event),
  });
  assert.deepEqual(
    runs.map((run) => `${run.scenarioId}:${run.arm}`),
    [
      `${scenarios[0].id}:control`,
      `${scenarios[0].id}:treatment`,
      `${scenarios[1].id}:treatment`,
      `${scenarios[1].id}:control`,
    ],
  );
  assert.equal(
    runs.every((run) => run.firstCallValid === true),
    true,
  );
  assert.equal(progress.length, 4);
  assert.equal(queue.length, 0);
});

test("pre-registered thresholds pass only when all three held-out conditions hold", () => {
  const summary = ({ runs = 6, rate = 0.5, retry = 1, tokens = 1000 } = {}) => ({
    runs,
    firstCallValidRate: rate,
    retryOrDroppedTotal: retry,
    billedTokensTotal: tokens,
    tokenAccounting: { state: "measured", runsMeasured: runs, runsTotal: runs },
  });

  const passing = evaluateS0aThresholds({
    control: summary({ rate: 0.5, retry: 2, tokens: 1000 }),
    treatment: summary({ rate: 4 / 6, retry: 2, tokens: 1000 }),
  });
  assert.equal(passing.status, "passed");
  assert.equal(passing.passed, true);
  assert.equal(passing.stopLoss.triggered, false);
  assert.ok(passing.deltaPp >= 10);

  const exactTenPp = evaluateS0aThresholds({
    control: summary({ rate: 0.4, tokens: 1000 }),
    treatment: summary({ rate: 0.5, tokens: 990 }),
  });
  assert.equal(exactTenPp.validRatePassed, true);
  assert.equal(exactTenPp.status, "passed");

  const belowTen = evaluateS0aThresholds({
    control: summary({ rate: 0.4, tokens: 1000 }),
    treatment: summary({ rate: 0.49, tokens: 1000 }),
  });
  assert.equal(belowTen.status, "not_met");
  assert.ok(belowTen.failures.some((failure) => failure.startsWith("first_call_valid_rate_delta_below_10pp")));
  assert.equal(belowTen.stopLoss.triggered, true);

  const tokenUpWithoutAllowance = evaluateS0aThresholds({
    control: summary({ rate: 0.4, tokens: 1000 }),
    treatment: summary({ rate: 0.5, tokens: 1010 }),
  });
  assert.equal(tokenUpWithoutAllowance.status, "not_met");
  assert.ok(tokenUpWithoutAllowance.failures.some((failure) => failure.startsWith("billed_tokens_exceed_allowance")));

  const tokenUpAllowed = evaluateS0aThresholds({
    control: summary({ rate: 0.4, tokens: 1000 }),
    treatment: summary({ rate: 0.6, tokens: 1050 }),
  });
  assert.equal(tokenUpAllowed.allowanceQualified, true);
  assert.equal(tokenUpAllowed.tokenPassed, true);
  assert.equal(tokenUpAllowed.status, "passed");

  const tokenUpTooMuch = evaluateS0aThresholds({
    control: summary({ rate: 0.4, tokens: 1000 }),
    treatment: summary({ rate: 0.6, tokens: 1051 }),
  });
  assert.equal(tokenUpTooMuch.status, "not_met");

  const retryWorse = evaluateS0aThresholds({
    control: summary({ rate: 0.4, retry: 1, tokens: 1000 }),
    treatment: summary({ rate: 0.6, retry: 2, tokens: 1000 }),
  });
  assert.equal(retryWorse.status, "not_met");
  assert.ok(retryWorse.failures.some((failure) => failure.startsWith("retry_or_dropped_worsened")));

  const unmeasured = evaluateS0aThresholds({
    control: { ...summary(), tokenAccounting: { state: "not_measured" } },
    treatment: summary(),
  });
  assert.equal(unmeasured.status, "not_measured");
  assert.equal(unmeasured.stopLoss.triggered, true);
});

function syntheticRuns({ heldOutControlValid = 3, heldOutTreatmentValid = 5, tokenDeltaPct = -0.1 } = {}) {
  const runs = [];
  const ranks = new Map();
  for (const scenario of S0A_SCENARIOS) {
    for (const arm of ["control", "treatment"]) {
      const rankKey = `${scenario.split}|${arm}`;
      const rank = ranks.get(rankKey) ?? 0;
      ranks.set(rankKey, rank + 1);
      const targetValid =
        scenario.split === "held-out" ? (arm === "control" ? heldOutControlValid : heldOutTreatmentValid) : 4;
      const firstCallValid = rank < targetValid;
      const billedTokens = arm === "treatment" ? Math.round(1000 * (1 + tokenDeltaPct)) : 1000;
      runs.push({
        scenarioId: scenario.id,
        split: scenario.split,
        arm,
        firstCallValid,
        firstPlanTaskValid: firstCallValid,
        finalTaskPass: firstCallValid,
        droppedSteps: 0,
        retryCount: 0,
        billedTokens,
        promptTokens: billedTokens - 50,
        completionTokens: 50,
        usageMeasured: true,
        referenceChars: arm === "treatment" ? S0A_REFERENCE_TEMPLATE_TEXT.length : 0,
        referenceEstimatedTokens: arm === "treatment" ? Math.ceil(S0A_REFERENCE_TEMPLATE_TEXT.length / 4) : 0,
      });
    }
  }
  return runs;
}

test("evaluateS0aReport gates on held-out completeness and reports both splits", () => {
  const runs = syntheticRuns();
  const report = evaluateS0aReport({ runs });
  assert.equal(report.status, "passed");
  assert.equal(report.measured, true);
  assert.equal(report.splits.dev.control.runs, 6);
  assert.equal(report.splits.heldOut.treatment.runs, 6);
  assert.equal(report.threshold.passed, true);

  const missing = evaluateS0aReport({ runs: runs.slice(0, -1) });
  assert.equal(missing.status, "not_measured");
  assert.ok(missing.reasons.some((reason) => reason.startsWith("missing_runs:")));
  assert.equal(missing.stopLoss.triggered, true);

  const duplicate = evaluateS0aReport({ runs: [...runs, runs[0]] });
  assert.equal(duplicate.status, "not_measured");
  assert.ok(duplicate.reasons.some((reason) => reason.startsWith("duplicate_run:")));

  const badSplit = evaluateS0aReport({
    runs: runs.map((run) =>
      run.scenarioId === S0A_HOLDOUT_SCENARIOS[0].id && run.arm === "control" ? { ...run, split: "dev" } : run,
    ),
  });
  assert.equal(badSplit.status, "not_measured");
  assert.ok(badSplit.reasons.some((reason) => reason.startsWith("split_mismatch:")));

  const failing = evaluateS0aReport({
    runs: syntheticRuns({ heldOutControlValid: 4, heldOutTreatmentValid: 4 }),
  });
  assert.equal(failing.status, "not_met");
  assert.equal(failing.stopLoss.triggered, true);
  assert.equal(failing.stopLoss.decision, "stop_templates_and_focus_on_native_contract");
});

test("buildS0aBaselineReport carries pre-registered thresholds and no provider secret", () => {
  const runs = syntheticRuns();
  const report = buildS0aBaselineReport({
    runs,
    modelId: "deepseek-v4.1-flash",
    providerId: "cpa-oai",
  });
  assert.equal(report.schema, "s0a-emergent-skill-reuse-baseline/v1");
  assert.equal(report.preregistered, S0A_PREREGISTERED);
  assert.equal(report.referenceTemplate.chars, S0A_REFERENCE_TEMPLATE_TEXT.length);
  assert.ok(report.referenceTemplate.sha256.length === 64);
  assert.equal(report.status, "passed");
  assert.equal(report.runs.length, 24);
  assert.equal(JSON.stringify(report).includes("apiKey"), false);
});

test("OpenAI completer captures usage and surfaces provider failures by code", async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return {
      ok: true,
      body: null,
      async json() {
        return {
          usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 },
          choices: [
            {
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "stardew_plan_work", arguments: '{"intent":"x","script":"y"}' },
                  },
                ],
              },
            },
          ],
        };
      },
    };
  };
  const completeTurn = makeOpenAiCompleter({
    baseUrl: "https://example.invalid/v1",
    apiKey: "not-a-real-key",
    modelId: "unit-model",
    fetchImpl,
  });
  const answer = await completeTurn({
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ],
    tools: [{ name: "stardew_plan_work", description: "d", parameters: { type: "object" } }],
  });
  assert.deepEqual(answer.usage, { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 });
  assert.equal(answer.toolCalls[0].name, "stardew_plan_work");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://example.invalid/v1/chat/completions");
  assert.equal(requests[0].body.model, "unit-model");
  assert.equal(requests[0].init.headers.authorization, "Bearer not-a-real-key");

  const failing = makeOpenAiCompleter({
    baseUrl: "https://example.invalid/v1",
    apiKey: "not-a-real-key",
    modelId: "unit-model",
    fetchImpl: async () => ({ ok: false, status: 503, body: { cancel: async () => {} } }),
  });
  await assert.rejects(failing({ messages: [], tools: [] }), /s0a_provider_http_503/u);
});

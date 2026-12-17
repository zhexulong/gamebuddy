import { S0A_SCENARIOS } from "./s0a-scenarios.mjs";

export const S0A_PREREGISTERED = Object.freeze({
  schema: "s0a-preregistered/v1",
  totalScenarios: 12,
  devScenarios: 6,
  heldOutScenarios: 6,
  maxStepsPerScenario: 8,
  primaryMetric: "firstCallCompileExecuteValidRate",
  thresholds: Object.freeze({
    minFirstCallValidRateDeltaPp: 10,
    maxRetryOrDroppedWorsening: 0,
    maxBilledTokenIncreaseRatio: 0,
    tokenIncreaseAllowance: Object.freeze({
      requiredValidRateDeltaPp: 15,
      maxBilledTokenIncreaseRatio: 0.05,
    }),
  }),
  stopLoss:
    "If the held-out thresholds are not all met, stop template/persistence investment and focus on the native tool contract.",
});

const EPSILON = 1e-9;

export function normalizeUsage(usage) {
  if (usage === null || typeof usage !== "object") return null;
  const prompt = usage.prompt_tokens ?? usage.promptTokens ?? usage.input_tokens;
  const completion = usage.completion_tokens ?? usage.completionTokens ?? usage.output_tokens;
  const totalCandidate = usage.total_tokens ?? usage.totalTokens;
  if (!Number.isSafeInteger(prompt) || prompt < 0) return null;
  if (!Number.isSafeInteger(completion) || completion < 0) return null;
  const total = Number.isSafeInteger(totalCandidate) ? totalCandidate : prompt + completion;
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  if (total < prompt + completion) return null;
  return Object.freeze({ promptTokens: prompt, completionTokens: completion, totalTokens: total });
}

export function createTokenMeter() {
  let calls = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let measured = true;
  const missingReasons = [];
  return Object.freeze({
    record(usage) {
      calls += 1;
      const normalized = normalizeUsage(usage);
      if (normalized === null) {
        measured = false;
        missingReasons.push(`call_${String(calls)}:usage_missing_or_incomplete`);
        return;
      }
      promptTokens += normalized.promptTokens;
      completionTokens += normalized.completionTokens;
      totalTokens += normalized.totalTokens;
    },
    snapshot() {
      const usageMeasured = measured && calls > 0 && totalTokens > 0;
      return Object.freeze({
        calls,
        promptTokens,
        completionTokens,
        totalTokens,
        usageMeasured,
        missingReasons: Object.freeze([...missingReasons]),
      });
    },
  });
}

export function callsFromEntries(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const detailsByCallId = new Map();
  for (const entry of list) {
    const message = entry?.message;
    if (message?.role === "toolResult" && typeof message.toolCallId === "string") {
      detailsByCallId.set(message.toolCallId, message.details ?? null);
    }
  }
  const calls = [];
  for (const entry of list) {
    const message = entry?.message;
    if (message?.role !== "assistant") continue;
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part?.type !== "toolCall") continue;
      calls.push({
        name: part.name,
        arguments: part.arguments ?? {},
        details: detailsByCallId.get(part.id) ?? null,
      });
    }
  }
  return calls;
}

function planDroppedCount(details) {
  if (details === null || typeof details !== "object") return 0;
  if (typeof details.droppedCount === "number" && Number.isFinite(details.droppedCount)) return details.droppedCount;
  if (Array.isArray(details.dropped)) return details.dropped.length;
  return 0;
}

export function planCallValid(call) {
  if (call?.name !== "stardew_plan_work") return false;
  const details = call.details;
  if (details === null || typeof details !== "object") return false;
  if (details.schemaMismatch === true) return false;
  if (details.accepted !== true) return false;
  if (details.planStatus !== "compiled") return false;
  return planDroppedCount(details) === 0;
}

function callFailed(call) {
  const details = call?.details;
  if (details === null || typeof details !== "object") return false;
  if (details.schemaMismatch === true) return true;
  if (typeof details.reasonCode === "string" && details.reasonCode.length > 0) return true;
  if (details.planStatus === "refused" || details.accepted === false) return true;
  if (Array.isArray(details.actions) && details.actions.length === 0) return true;
  return false;
}

export function deriveCallMetrics(calls) {
  const list = Array.isArray(calls) ? calls : [];
  const planCalls = list.filter((call) => call.name === "stardew_plan_work");
  const firstPlanCall = planCalls[0];
  const firstCallValid = firstPlanCall !== undefined && planCallValid(firstPlanCall);
  let droppedSteps = 0;
  for (const call of planCalls) droppedSteps += planDroppedCount(call.details);
  const failedTools = new Set();
  let retryCount = 0;
  for (const call of list) {
    if (failedTools.has(call.name)) retryCount += 1;
    if (callFailed(call)) failedTools.add(call.name);
  }
  return Object.freeze({
    toolCallCount: list.length,
    planCallCount: planCalls.length,
    firstCallValid,
    droppedSteps,
    retryCount,
    retryOrDroppedCount: droppedSteps + retryCount,
    failedTools: Object.freeze([...failedTools].sort()),
  });
}

function rate(count, total) {
  return total > 0 ? count / total : null;
}

export function summarizeArmRuns(runs) {
  const list = Array.isArray(runs) ? runs : [];
  const count = list.length;
  const firstCallValidCount = list.filter((run) => run.firstCallValid === true).length;
  const firstPlanTaskValidCount = list.filter((run) => run.firstPlanTaskValid === true).length;
  const finalTaskPassCount = list.filter((run) => run.finalTaskPass === true).length;
  const droppedStepsTotal = list.reduce((sum, run) => sum + Number(run.droppedSteps ?? 0), 0);
  const retryCountTotal = list.reduce((sum, run) => sum + Number(run.retryCount ?? 0), 0);
  const billedTokensTotal = list.reduce((sum, run) => sum + Number(run.billedTokens ?? 0), 0);
  const promptTokensTotal = list.reduce((sum, run) => sum + Number(run.promptTokens ?? 0), 0);
  const completionTokensTotal = list.reduce((sum, run) => sum + Number(run.completionTokens ?? 0), 0);
  const usageMeasuredRuns = list.filter((run) => run.usageMeasured === true && run.billedTokens > 0).length;
  const tokenState = count > 0 && usageMeasuredRuns === count && billedTokensTotal > 0 ? "measured" : "not_measured";
  return Object.freeze({
    runs: count,
    firstCallValidCount,
    firstCallValidRate: rate(firstCallValidCount, count),
    firstPlanTaskValidCount,
    firstPlanTaskValidRate: rate(firstPlanTaskValidCount, count),
    finalTaskPassCount,
    finalTaskPassRate: rate(finalTaskPassCount, count),
    droppedStepsTotal,
    retryCountTotal,
    retryOrDroppedTotal: droppedStepsTotal + retryCountTotal,
    billedTokensTotal,
    promptTokensTotal,
    completionTokensTotal,
    tokenAccounting: Object.freeze({
      state: tokenState,
      runsMeasured: usageMeasuredRuns,
      runsTotal: count,
    }),
  });
}

export function evaluateS0aThresholds({ control, treatment }) {
  const reasons = [];
  if (
    control === undefined ||
    treatment === undefined ||
    !(control.runs > 0) ||
    !(treatment.runs > 0) ||
    control.runs !== treatment.runs
  ) {
    reasons.push("paired_arm_runs_missing_or_unequal");
    return notMeasuredEvaluation(reasons);
  }
  if (control.tokenAccounting?.state !== "measured") reasons.push("control_token_accounting_not_measured");
  if (treatment.tokenAccounting?.state !== "measured") reasons.push("treatment_token_accounting_not_measured");
  if (reasons.length > 0) return notMeasuredEvaluation(reasons);

  const controlRate = control.firstCallValidRate;
  const treatmentRate = treatment.firstCallValidRate;
  if (typeof controlRate !== "number" || typeof treatmentRate !== "number") {
    reasons.push("first_call_valid_rate_not_measured");
    return notMeasuredEvaluation(reasons);
  }
  const deltaPp = (treatmentRate - controlRate) * 100;
  const controlTokens = control.billedTokensTotal;
  if (!(controlTokens > 0)) {
    reasons.push("control_billed_tokens_not_measured");
    return notMeasuredEvaluation(reasons);
  }
  const tokenDeltaRatio = (treatment.billedTokensTotal - controlTokens) / controlTokens;

  const minValidDelta = S0A_PREREGISTERED.thresholds.minFirstCallValidRateDeltaPp;
  const allowance = S0A_PREREGISTERED.thresholds.tokenIncreaseAllowance;
  const validRatePassed = deltaPp >= minValidDelta - EPSILON;
  const retryDroppedPassed =
    treatment.retryOrDroppedTotal <=
    control.retryOrDroppedTotal + S0A_PREREGISTERED.thresholds.maxRetryOrDroppedWorsening;
  const allowanceQualified = deltaPp >= allowance.requiredValidRateDeltaPp - EPSILON;
  const tokenFlatOrDown = tokenDeltaRatio <= S0A_PREREGISTERED.thresholds.maxBilledTokenIncreaseRatio + EPSILON;
  const tokenAllowancePassed = allowanceQualified && tokenDeltaRatio <= allowance.maxBilledTokenIncreaseRatio + EPSILON;
  const tokenPassed = tokenFlatOrDown || tokenAllowancePassed;

  const failures = [];
  if (!validRatePassed)
    failures.push(`first_call_valid_rate_delta_below_${String(minValidDelta)}pp:actual=${deltaPp.toFixed(2)}pp`);
  if (!retryDroppedPassed)
    failures.push(
      `retry_or_dropped_worsened:control=${String(control.retryOrDroppedTotal)}:treatment=${String(
        treatment.retryOrDroppedTotal,
      )}`,
    );
  if (!tokenPassed)
    failures.push(`billed_tokens_exceed_allowance:ratio=${tokenDeltaRatio.toFixed(4)}:deltaPp=${deltaPp.toFixed(2)}`);

  const passed = validRatePassed && retryDroppedPassed && tokenPassed;
  return Object.freeze({
    status: passed ? "passed" : "not_met",
    passed,
    deltaPp,
    validRatePassed,
    retryDroppedPassed,
    tokenPassed,
    tokenDeltaRatio,
    allowanceQualified,
    controlFirstCallValidRate: controlRate,
    treatmentFirstCallValidRate: treatmentRate,
    controlRetryOrDropped: control.retryOrDroppedTotal,
    treatmentRetryOrDropped: treatment.retryOrDroppedTotal,
    controlBilledTokens: control.billedTokensTotal,
    treatmentBilledTokens: treatment.billedTokensTotal,
    failures: Object.freeze(failures),
    stopLoss: Object.freeze({
      triggered: !passed,
      decision: passed ? "proceed_to_s0b" : "stop_templates_and_focus_on_native_contract",
      reason: passed ? null : failures.join("; "),
    }),
  });
}

function notMeasuredEvaluation(reasons) {
  return Object.freeze({
    status: "not_measured",
    passed: false,
    deltaPp: null,
    validRatePassed: false,
    retryDroppedPassed: false,
    tokenPassed: false,
    tokenDeltaRatio: null,
    allowanceQualified: false,
    failures: Object.freeze(reasons),
    stopLoss: Object.freeze({
      triggered: true,
      decision: "blocked_do_not_proceed",
      reason: reasons.join("; "),
    }),
  });
}

export function evaluateS0aReport({ runs, scenarios = S0A_SCENARIOS }) {
  const list = Array.isArray(runs) ? runs : [];
  const scenarioMap = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  const reasons = [];
  const byKey = new Map();
  for (const run of list) {
    const scenario = scenarioMap.get(run.scenarioId);
    if (scenario === undefined) {
      reasons.push(`unknown_scenario_run:${String(run.scenarioId)}`);
      continue;
    }
    if (run.split !== scenario.split) reasons.push(`split_mismatch:${scenario.id}:${String(run.split)}`);
    const key = `${run.scenarioId}|${run.arm}`;
    if (byKey.has(key)) {
      reasons.push(`duplicate_run:${key}`);
      continue;
    }
    byKey.set(key, run);
  }
  const missing = [];
  for (const scenario of scenarios) {
    for (const arm of ["control", "treatment"]) {
      const key = `${scenario.id}|${arm}`;
      if (!byKey.has(key)) missing.push(key);
    }
  }
  if (missing.length > 0) reasons.push(`missing_runs:${missing.join(",")}`);

  const armsFor = (split) => ({
    control: summarizeArmRuns(list.filter((run) => run.split === split && run.arm === "control")),
    treatment: summarizeArmRuns(list.filter((run) => run.split === split && run.arm === "treatment")),
  });
  const dev = armsFor("dev");
  const heldOut = armsFor("held-out");
  const threshold = evaluateS0aThresholds({ control: heldOut.control, treatment: heldOut.treatment });
  const reportReasons = [...reasons];
  if (threshold.status === "not_measured") {
    for (const reason of threshold.failures) if (!reportReasons.includes(reason)) reportReasons.push(reason);
  }
  if (dev.control.tokenAccounting.state !== "measured") reportReasons.push("dev_control_token_accounting_not_measured");
  if (dev.treatment.tokenAccounting.state !== "measured")
    reportReasons.push("dev_treatment_token_accounting_not_measured");
  const measured = reportReasons.length === 0 && threshold.status !== "not_measured";
  return Object.freeze({
    status: measured ? threshold.status : "not_measured",
    measured,
    reasons: Object.freeze(reportReasons),
    splits: Object.freeze({
      dev: Object.freeze({ control: dev.control, treatment: dev.treatment }),
      heldOut: Object.freeze({ control: heldOut.control, treatment: heldOut.treatment }),
    }),
    threshold,
    stopLoss: Object.freeze({
      triggered: !(measured && threshold.passed),
      decision: measured && threshold.passed ? "proceed_to_s0b" : "stop_templates_and_focus_on_native_contract",
      reason:
        reportReasons.length > 0 ? reportReasons.join("; ") : threshold.passed ? null : threshold.failures.join("; "),
    }),
  });
}

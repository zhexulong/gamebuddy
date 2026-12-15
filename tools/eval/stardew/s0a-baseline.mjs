#!/usr/bin/env node
/**
 * S0a baseline experiment: control vs parameterized template reference over 12 pre-registered scenarios.
 *
 * The harness mounts the real no-game blind-eval surface (`stardew_plan_work` and observation tools), measures every
 * billed token from provider usage, and scores held-out first-call compile/execute validity, retry/dropped steps, and
 * total billed tokens against the thresholds pre-registered in `s0a-scoring.mjs`.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { argumentCheck } from "./argument-check.mjs";
import { buildBlindEvalToolSurface, runBlindEvalLoop } from "./host-tool-blind-eval.mjs";
import { S0A_REFERENCE_TEMPLATE_TEXT, S0A_SCENARIOS, scenarioById } from "./s0a-scenarios.mjs";
import {
  callsFromEntries,
  createTokenMeter,
  deriveCallMetrics,
  evaluateS0aReport,
  S0A_PREREGISTERED,
} from "./s0a-scoring.mjs";

const BASE_SYSTEM_PROMPT =
  "你是一个正在操作星露谷农场的 AI 同伴。请根据观察和工具返回直接调用合适工具完成玩家交代的农场任务；不要编造不存在的集合或参数。";

export const S0A_BASE_SYSTEM_PROMPT = BASE_SYSTEM_PROMPT;

export function systemPromptForArm(arm) {
  if (arm === "control") return BASE_SYSTEM_PROMPT;
  if (arm === "treatment") return `${BASE_SYSTEM_PROMPT}\n\n${S0A_REFERENCE_TEMPLATE_TEXT}`;
  throw new Error(`s0a_unknown_arm:${String(arm)}`);
}

function defaultRuntimeRoot() {
  if (process.env.GAMEBUDDY_RUNTIME_ROOT) return resolve(process.env.GAMEBUDDY_RUNTIME_ROOT);
  const rerunRoot = resolve(".tmp/mp-loop-verify-rerun/runtime-root");
  if (existsSync(join(rerunRoot, "settings", "model-profiles.json"))) return rerunRoot;
  return join(process.env.LOCALAPPDATA ?? process.cwd(), "GameBuddy");
}

export function resolveProviderFromRuntimeRoot(runtimeRoot) {
  const profilePath = join(runtimeRoot, "settings", "model-profiles.json");
  if (!existsSync(profilePath)) throw new Error(`s0a_model_profile_missing:${profilePath}`);
  const profile = JSON.parse(readFileSync(profilePath, "utf8"));
  const providerId = profile?.game?.providerId;
  const modelId = profile?.game?.modelId;
  if (!(providerId && modelId)) throw new Error(`s0a_model_profile_incomplete:${profilePath}`);

  const contextsDir = join(runtimeRoot, "contexts");
  if (!existsSync(contextsDir)) throw new Error(`s0a_contexts_missing:${contextsDir}`);
  for (const dir of readdirSync(contextsDir)) {
    const modelsPath = join(contextsDir, dir, "pi-agent", "models.json");
    const authPath = join(contextsDir, dir, "pi-agent", "auth.json");
    if (!(existsSync(modelsPath) && existsSync(authPath))) continue;
    const models = JSON.parse(readFileSync(modelsPath, "utf8"));
    const auth = JSON.parse(readFileSync(authPath, "utf8"));
    const baseUrl = models?.providers?.[providerId]?.baseUrl;
    const providerHeaders = models?.providers?.[providerId]?.headers ?? {};
    const rawKey = auth?.[providerId]?.key;
    const apiKey = typeof rawKey === "string" && rawKey.startsWith("$") ? process.env[rawKey.slice(1)] : rawKey;
    if (baseUrl && apiKey) {
      return {
        providerId,
        modelId,
        baseUrl: baseUrl.replace(/\/+$/u, ""),
        apiKey,
        headers: providerHeaders,
      };
    }
  }
  throw new Error(`s0a_provider_credentials_missing:${providerId}`);
}

function toOpenAiTool(tool) {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

export function makeOpenAiCompleter({
  baseUrl,
  apiKey,
  modelId,
  headers = {},
  fetchImpl = (...args) => fetch(...args),
}) {
  const sessionId = randomUUID();
  return async ({ messages, tools }) => {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
        "x-opencode-session": sessionId,
        ...headers,
      },
      body: JSON.stringify({
        model: modelId,
        temperature: 0,
        messages,
        tools: tools.map(toOpenAiTool),
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`s0a_provider_http_${response.status}`);
    }
    const data = await response.json();
    const message = data?.choices?.[0]?.message;
    if (!message) throw new Error("s0a_provider_missing_message");
    const toolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls.map((tc) => ({
          id: tc.id,
          name: tc.function?.name,
          arguments: typeof tc.function?.arguments === "string" ? JSON.parse(tc.function.arguments || "{}") : {},
        }))
      : [];
    return {
      assistantText: typeof message.content === "string" ? message.content : "",
      reasoningContent: typeof message.reasoning_content === "string" ? message.reasoning_content : undefined,
      toolCalls,
      usage: data?.usage ?? null,
    };
  };
}

function jsonText(payload) {
  return JSON.stringify(payload);
}

export async function runS0aScenarioArm({ scenario, arm, completeTurn, maxSteps, modelId }) {
  if (arm !== "control" && arm !== "treatment") throw new Error(`s0a_unknown_arm:${String(arm)}`);
  const surface = await buildBlindEvalToolSurface({ scenario });
  const diagnose = argumentCheck(surface.tools);
  const meter = createTokenMeter();

  const executeTool = async (name, args) => {
    const schemaError = diagnose(name, args);
    if (schemaError !== null && schemaError !== undefined) {
      const payload = {
        error: "schema_mismatch",
        reasonCode: "tool_arguments_rejected_by_schema",
        schemaMismatch: true,
        schemaError,
        accepted: false,
      };
      return { content: [{ type: "text", text: jsonText(payload) }], details: payload };
    }
    return await surface.executeTool(name, args);
  };

  const meteredCompleteTurn = async (turn) => {
    const response = await completeTurn(turn);
    meter.record(response?.usage);
    return response;
  };

  const effectiveScenario =
    Number.isSafeInteger(maxSteps) && maxSteps > 0 ? Object.freeze({ ...scenario, maxSteps }) : scenario;
  const result = await runBlindEvalLoop({
    surface: { ...surface, executeTool },
    scenario: effectiveScenario,
    completeTurn: meteredCompleteTurn,
    systemPrompt: systemPromptForArm(arm),
  });

  const calls = callsFromEntries(result.entries);
  const metrics = deriveCallMetrics(calls);
  const firstPlanCall = calls.find((call) => call.name === "stardew_plan_work");
  const firstPlanDetails = firstPlanCall?.details ?? null;
  const firstPlanJudge =
    typeof effectiveScenario.judge === "function"
      ? effectiveScenario.judge({
          toolCalls: result.toolCalls,
          compiledPlans: firstPlanDetails === null ? [] : [firstPlanDetails],
          friction: result.friction,
        })
      : null;
  const firstPlanTaskValid = firstPlanJudge?.passed === true;
  const finalTaskJudge = result.scenarioJudgement;
  const usage = meter.snapshot();
  const referenceChars = arm === "treatment" ? S0A_REFERENCE_TEMPLATE_TEXT.length : 0;
  const referenceEstimatedTokens = Math.ceil(referenceChars / 4);
  const toolTrace = calls.map((call) => ({
    name: call.name,
    arguments: call.arguments,
    planStatus: typeof call.details?.planStatus === "string" ? call.details.planStatus : null,
    reasonCode: typeof call.details?.reasonCode === "string" ? call.details.reasonCode : null,
    accepted: typeof call.details?.accepted === "boolean" ? call.details.accepted : null,
    droppedCount: typeof call.details?.droppedCount === "number" ? call.details.droppedCount : null,
    schemaMismatch: call.details?.schemaMismatch === true,
  }));

  return Object.freeze({
    scenarioId: scenario.id,
    split: scenario.split,
    category: scenario.category,
    arm,
    modelId: modelId ?? null,
    stepsUsed: result.stepsUsed,
    planCallCount: metrics.planCallCount,
    toolCallCount: metrics.toolCallCount,
    firstCallValid: metrics.firstCallValid,
    firstPlanTaskValid,
    finalTaskPass: finalTaskJudge?.passed === true,
    droppedSteps: metrics.droppedSteps,
    retryCount: metrics.retryCount,
    retryOrDroppedCount: metrics.retryOrDroppedCount,
    failedTools: metrics.failedTools,
    billedTokens: usage.totalTokens,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    providerCalls: usage.calls,
    usageMeasured: usage.usageMeasured,
    usageMissingReasons: usage.missingReasons,
    referenceChars,
    referenceEstimatedTokens,
    firstPlanReasonCode: typeof firstPlanDetails?.reasonCode === "string" ? firstPlanDetails.reasonCode : null,
    firstCallFindings: Array.isArray(firstPlanJudge?.findings) ? firstPlanJudge.findings : [],
    finalFindings: Array.isArray(finalTaskJudge?.findings) ? finalTaskJudge.findings : [],
    toolTrace,
  });
}

export async function runS0aExperiment({
  scenarios = S0A_SCENARIOS,
  arms = ["control", "treatment"],
  createCompleter,
  modelId = null,
  maxSteps = null,
  onProgress = null,
}) {
  if (typeof createCompleter !== "function") throw new Error("s0a_create_completer_required");
  const runs = [];
  for (const [index, scenario] of scenarios.entries()) {
    const orderedArms = index % 2 === 0 ? ["control", "treatment"] : ["treatment", "control"];
    for (const arm of orderedArms) {
      if (!arms.includes(arm)) continue;
      const startedAt = Date.now();
      const run = await runS0aScenarioArm({
        scenario,
        arm,
        completeTurn: createCompleter(),
        maxSteps,
        modelId,
      });
      runs.push(run);
      onProgress?.({
        scenarioId: run.scenarioId,
        arm,
        firstCallValid: run.firstCallValid,
        finalTaskPass: run.finalTaskPass,
        billedTokens: run.billedTokens,
        durationMs: Date.now() - startedAt,
      });
    }
  }
  return runs;
}

export function buildS0aBaselineReport({ runs, modelId = null, providerId = null }) {
  const evaluation = evaluateS0aReport({ runs });
  const referenceTemplateHash = createHash("sha256").update(S0A_REFERENCE_TEMPLATE_TEXT).digest("hex");
  return Object.freeze({
    schema: "s0a-emergent-skill-reuse-baseline/v1",
    modelId,
    providerId,
    preregistered: S0A_PREREGISTERED,
    referenceTemplate: Object.freeze({
      chars: S0A_REFERENCE_TEMPLATE_TEXT.length,
      estimatedTokens: Math.ceil(S0A_REFERENCE_TEMPLATE_TEXT.length / 4),
      sha256: referenceTemplateHash,
    }),
    status: evaluation.status,
    measured: evaluation.measured,
    reasons: evaluation.reasons,
    summary: evaluation.splits,
    threshold: evaluation.threshold,
    stopLoss: evaluation.stopLoss,
    runs,
  });
}

function parseCli(argv) {
  let runtimeRoot = defaultRuntimeRoot();
  let scenario = null;
  let split = "all";
  let arms = ["control", "treatment"];
  let outputPath = null;
  let maxSteps = null;
  let failOnThreshold = false;
  let checkProvider = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--runtime-root") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("s0a_runtime_root_required");
      runtimeRoot = resolve(value);
    } else if (arg === "--scenario") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("s0a_scenario_required");
      scenario = value;
    } else if (arg === "--split") {
      split = argv[++i];
      if (!["all", "dev", "held-out"].includes(split)) throw new Error(`s0a_unknown_split:${String(split)}`);
    } else if (arg === "--arm") {
      const value = argv[++i];
      if (value === "both") arms = ["control", "treatment"];
      else if (value === "control" || value === "treatment") arms = [value];
      else throw new Error(`s0a_unknown_arm:${String(value)}`);
    } else if (arg === "--out") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("s0a_out_path_required");
      outputPath = resolve(value);
    } else if (arg === "--max-steps") {
      const value = Number(argv[++i]);
      if (!Number.isSafeInteger(value) || value < 1) throw new Error("s0a_positive_max_steps_required");
      maxSteps = value;
    } else if (arg === "--fail-on-threshold") failOnThreshold = true;
    else if (arg === "--check-provider") checkProvider = true;
    else if (arg === "--help") return { help: true };
    else throw new Error(`s0a_unknown_arg:${arg}`);
  }
  let scenarios = S0A_SCENARIOS;
  if (scenario !== null) {
    const found = scenarioById(scenario);
    if (found === undefined) throw new Error(`s0a_unknown_scenario:${scenario}`);
    scenarios = [found];
  } else if (split !== "all") {
    scenarios = S0A_SCENARIOS.filter((item) => item.split === split);
  }
  return { runtimeRoot, scenarios, arms, outputPath, maxSteps, failOnThreshold, checkProvider };
}

async function main() {
  const options = parseCli(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      `${[
        "Usage: node tools/eval/stardew/s0a-baseline.mjs [options]",
        "  --runtime-root <dir>   runtime root holding settings/model-profiles.json and contexts/",
        "  --scenario <id>        run one scenario",
        "  --split dev|held-out   run one split (default: all)",
        "  --arm both|control|treatment",
        "  --max-steps <n>        override the scenario step budget",
        "  --out <file>           also write the JSON report",
        "  --fail-on-threshold    exit 1 unless held-out thresholds pass",
        "  --check-provider       resolve provider metadata without spending tokens",
        "  --help",
      ].join("\n")}\n`,
    );
    return;
  }
  const provider = resolveProviderFromRuntimeRoot(options.runtimeRoot);
  if (options.checkProvider) {
    process.stdout.write(
      `${JSON.stringify({
        providerId: provider.providerId,
        modelId: provider.modelId,
        baseUrlPresent: typeof provider.baseUrl === "string" && provider.baseUrl.length > 0,
        credentialPresent: typeof provider.apiKey === "string" && provider.apiKey.length > 0,
        scenarios: options.scenarios.length,
        arms: options.arms,
      })}\n`,
    );
    return;
  }
  const runs = await runS0aExperiment({
    scenarios: options.scenarios,
    arms: options.arms,
    createCompleter: () => makeOpenAiCompleter(provider),
    modelId: provider.modelId,
    maxSteps: options.maxSteps,
    onProgress: (progress) => {
      process.stderr.write(
        `[s0a] ${progress.scenarioId} ${progress.arm} firstCallValid=${String(progress.firstCallValid)} ` +
          `finalTaskPass=${String(progress.finalTaskPass)} billedTokens=${String(progress.billedTokens)} ` +
          `${String(progress.durationMs)}ms\n`,
      );
    },
  });
  const report = buildS0aBaselineReport({
    runs,
    modelId: provider.modelId,
    providerId: provider.providerId,
  });
  const serialized = JSON.stringify(report, null, 2);
  if (options.outputPath !== null) {
    mkdirSync(dirname(options.outputPath), { recursive: true });
    writeFileSync(options.outputPath, `${serialized}\n`, "utf8");
  }
  process.stdout.write(`${serialized}\n`);
  if (report.status === "not_measured" && !process.argv.includes("--scenario")) process.exitCode = 1;
  if (options.failOnThreshold && report.threshold.passed !== true) process.exitCode = 1;
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

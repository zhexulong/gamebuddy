#!/usr/bin/env node
/**
 * Fast no-game probe for LLM <-> Host tool-layer friction.
 *
 * Resolves the live model profile/provider from a runtime root (no Stardew/SMAPI launch) and runs the real
 * Host tools + `compilePlanScript` over blind-eval scenarios, outputting `hostToolFriction` and `systemFindings`.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

import { BLIND_EVAL_SCENARIOS, buildBlindEvalToolSurface, runBlindEvalLoop } from "./lib/host-tool-blind-eval.mjs";

function defaultRuntimeRoot() {
  if (process.env.GAMEBUDDY_RUNTIME_ROOT) return resolve(process.env.GAMEBUDDY_RUNTIME_ROOT);
  const rerunRoot = resolve(".tmp/mp-loop-verify-rerun/runtime-root");
  if (existsSync(join(rerunRoot, "settings", "model-profiles.json"))) return rerunRoot;
  return join(process.env.LOCALAPPDATA ?? process.cwd(), "GameBuddy");
}

function resolveProviderFromRuntimeRoot(runtimeRoot) {
  const profilePath = join(runtimeRoot, "settings", "model-profiles.json");
  if (!existsSync(profilePath)) throw new Error(`blind_eval_model_profile_missing:${profilePath}`);
  const profile = JSON.parse(readFileSync(profilePath, "utf8"));
  const providerId = profile?.game?.providerId;
  const modelId = profile?.game?.modelId;
  if (!(providerId && modelId)) throw new Error(`blind_eval_model_profile_incomplete:${profilePath}`);

  const contextsDir = join(runtimeRoot, "contexts");
  if (!existsSync(contextsDir)) throw new Error(`blind_eval_contexts_missing:${contextsDir}`);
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
      return { providerId, modelId, baseUrl: baseUrl.replace(/\/+$/u, ""), apiKey, headers: providerHeaders };
    }
  }
  throw new Error(`blind_eval_provider_credentials_missing:${providerId}`);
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

function makeOpenAiCompleter({ baseUrl, apiKey, modelId, headers = {} }) {
  const sessionId = randomUUID();
  return async ({ messages, tools }) => {
    const response = await fetch(`${baseUrl}/chat/completions`, {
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
      const body = await response.text().catch(() => "");
      throw new Error(`blind_eval_provider_http_${response.status}:${body.slice(0, 200)}`);
    }
    const data = await response.json();
    const message = data?.choices?.[0]?.message ?? {};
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
    };
  };
}

function parseCli(argv) {
  let scenario = "all";
  let runtimeRoot = defaultRuntimeRoot();
  let ablatePreFix = false;
  let failOnFriction = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--scenario") scenario = argv[++i];
    else if (arg === "--runtime-root") runtimeRoot = resolve(argv[++i]);
    else if (arg === "--ablate-pre-fix") ablatePreFix = true;
    else if (arg === "--fail-on-friction") failOnFriction = true;
    else throw new Error(`unknown_arg:${arg}`);
  }
  let scenarios;
  if (scenario === "all") {
    scenarios = Object.values(BLIND_EVAL_SCENARIOS);
  } else if (BLIND_EVAL_SCENARIOS[scenario]) {
    scenarios = [BLIND_EVAL_SCENARIOS[scenario]];
  } else {
    throw new Error(`unknown_scenario:${scenario}`);
  }
  return { scenarios, runtimeRoot, ablatePreFix, failOnFriction };
}

function summarizeToolTrace(entries) {
  const byId = new Map();
  for (const e of entries) {
    if (e?.message?.role === "toolResult" && e.message.toolCallId) {
      byId.set(e.message.toolCallId, e.message.details ?? null);
    }
  }
  const trace = [];
  for (const e of entries) {
    if (e?.message?.role !== "assistant") continue;
    for (const part of e.message.content ?? []) {
      if (part?.type !== "toolCall") continue;
      const details = byId.get(part.id);
      trace.push({
        tool: part.name,
        args: part.arguments,
        planStatus: details?.planStatus ?? undefined,
        reasonCode: details?.reasonCode ?? undefined,
        count: typeof details?.count === "number" ? details.count : undefined,
        droppedCount: typeof details?.droppedCount === "number" ? details.droppedCount : undefined,
      });
    }
  }
  return trace;
}

async function main() {
  const { scenarios, runtimeRoot, ablatePreFix, failOnFriction } = parseCli(process.argv.slice(2));
  const provider = resolveProviderFromRuntimeRoot(runtimeRoot);
  const completeTurn = makeOpenAiCompleter(provider);
  const results = [];

  for (const scenario of scenarios) {
    const surface = await buildBlindEvalToolSurface({ scenario, ablatePreFix });
    const outcome = await runBlindEvalLoop({ surface, scenario, completeTurn, maxSteps: 6 });
    results.push({
      scenario: outcome.scenario,
      ablatePreFix,
      stepsUsed: outcome.stepsUsed,
      compiledClean: outcome.compiledPlans.some((p) => p.planStatus === "compiled" && (p.droppedCount ?? 0) === 0),
      planWork: outcome.friction.planWork,
      discovery: outcome.friction.discovery,
      toolRefusals: outcome.friction.toolRefusals,
      repeatedCalls: outcome.friction.repeatedCalls,
      systemFindings: outcome.systemFindings.reasonSummaries,
      toolTrace: summarizeToolTrace(outcome.entries),
    });
  }

  console.log(JSON.stringify({ modelId: provider.modelId, ablatePreFix, results }, null, 2));
  if (failOnFriction && results.some((r) => r.systemFindings && Object.keys(r.systemFindings).length > 0)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});

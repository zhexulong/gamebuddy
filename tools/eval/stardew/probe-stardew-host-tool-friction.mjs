#!/usr/bin/env node
/**
 * Fast no-game probe for LLM <-> Host tool-layer friction.
 *
 * Two modes, one parser (`tools/lib/host-tool-friction.mjs`):
 *
 * - DEFAULT: resolves the live model profile/provider from a runtime root (no Stardew/SMAPI launch) and runs the real
 *   Host tools + `compilePlanScript` over blind-eval scenarios, outputting `hostToolFriction` and `systemFindings`.
 * - `--mine-sessions [dir]`: ZERO tokens and no provider. Reads the session records the runs already wrote, through the
 *   same live-run gate the run report is graded by, and ranks what the model actually stumbled on - which is what the
 *   real-LLM blind eval should be taught to reproduce, and which families it is still missing.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { auditToolRefusals, REASON_FAMILIES } from "../../../gates/data/check-live-run-tool-refusals.mjs";
import { BLIND_EVAL_SCENARIOS, buildBlindEvalToolSurface, runBlindEvalLoop } from "./host-tool-blind-eval.mjs";
import { rankReasonCodes, unionHostToolFriction } from "../../lib/host-tool-friction.mjs";
import { resolveLiveRunRoot } from "../../live-run/core/capture.mjs";
import { RUN_LAUNCH_FILE, RUN_CLOSURE_FILE } from "../../live-run/core/run-closure.mjs";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MINE_TOP = 10;
const MINE_RUNS_PER_ROW = 3;
/** The directory a run writes its own runtime tree into; a directory owning one is that run's root. */
const RUNTIME_ROOT_DIR = "runtime-root";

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
  let mineSessions = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--scenario") scenario = argv[++i];
    else if (arg === "--runtime-root") runtimeRoot = resolve(argv[++i]);
    else if (arg === "--ablate-pre-fix") ablatePreFix = true;
    else if (arg === "--fail-on-friction") failOnFriction = true;
    else if (arg === "--mine-sessions") {
      const next = argv[i + 1];
      if (typeof next === "string" && !next.startsWith("--")) {
        mineSessions = [resolve(next)];
        i += 1;
      } else {
        // BOTH POPULATIONS, because they hold different runs and the eval is written against the second one. `.live-runs` holds
        // the ladder and memory rounds; `%LOCALAPPDATA%/GameBuddy/multiplayer-loop-*` holds every paired/single live run the
        // two-body lane writes. Mining only the first reported `active_plan_in_flight` and `resource_over_budget` as `declared
        // but never observed` while `check-live-run-tool-refusals` had just counted 129 of the first in the second population -
        // a coverage report that cannot see the runs the scenarios were built from measures the wrong archive.
        mineSessions = [resolveLiveRunRoot({ repoRoot: REPOSITORY_ROOT }), ...gameBuddyLoopRoots()];
      }
    } else throw new Error(`unknown_arg:${arg}`);
  }
  let scenarios;
  if (scenario === "all") {
    scenarios = Object.values(BLIND_EVAL_SCENARIOS);
  } else if (BLIND_EVAL_SCENARIOS[scenario]) {
    scenarios = [BLIND_EVAL_SCENARIOS[scenario]];
  } else {
    throw new Error(`unknown_scenario:${scenario}`);
  }
  return { scenarios, runtimeRoot, ablatePreFix, failOnFriction, mineSessions };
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

/**
 * Every live-run root under a directory, labelled by its path from that directory.
 *
 * A run root is the directory that owns the run's own `runtime-root` (the tree its session records are written under) or its
 * launch/closure receipt. MEASURED over the layouts in `.live-runs`: one directory per run (`.live-runs/<runId>/runtime-root`),
 * one per ladder round (`.live-runs/game-ladder/<stamp>-<kind>/runtime-root`) and one per memory-loop leg
 * (`.live-runs/memory-loop/<stamp>-<kind>/runtime-root`, which writes `capture-summary.json` and no `launch.json`). Runs
 * whose `runtime-root` was already CLEANED keep their directory and hold no session record, so they are not run roots here
 * - a directory handed in as the run root itself is its own answer, so the miner also works on exactly one run.
 */
function liveRunRoots(dir) {
  const roots = [];
  const walk = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
    const ownsRuntimeRoot = entries.some((entry) => entry.isDirectory() && entry.name === RUNTIME_ROOT_DIR);
    if (ownsRuntimeRoot || files.has(RUN_LAUNCH_FILE) || files.has(RUN_CLOSURE_FILE)) roots.push(directory);
    for (const entry of entries) if (entry.isDirectory()) walk(join(directory, entry.name));
  };
  walk(dir);
  return roots.sort().map((root) => {
    const relativePath = relative(dir, root);
    return Object.freeze({
      root,
      label: relativePath.length === 0 ? basename(root) : relativePath.split(sep).join("/"),
    });
  });
}

/** One ranked block: the Top N codes with the runs each came from. */
function rankedBlock(title, entries, runsByCode, total) {
  const lines = [`${title} (Top ${String(MINE_TOP)} of ${String(total)})`];
  if (entries.length === 0) {
    lines.push("  (none)");
    return lines;
  }
  const width = Math.max(...entries.map((entry) => String(entry.count).length));
  for (const entry of entries) {
    const runs = [...(runsByCode.get(entry.code) ?? [])].sort();
    const shown = runs.slice(0, MINE_RUNS_PER_ROW).join(", ");
    const more = runs.length > MINE_RUNS_PER_ROW ? ` +${String(runs.length - MINE_RUNS_PER_ROW)} more run(s)` : "";
    lines.push(`  ${String(entry.count).padStart(width)}  ${entry.code}  — ${shown}${more}`);
  }
  return lines;
}

/** Every code of one count map paired with the runs that published it, so a row names a run and not just a number. */
function attributeRuns(counts, label, runsByCode) {
  for (const code of Object.keys(counts)) {
    const runs = runsByCode.get(code) ?? new Set();
    runs.add(label);
    runsByCode.set(code, runs);
  }
}

/**
 * WHICH FAMILIES THE BLIND EVAL DOES NOT COVER YET.
 *
 * <p>
 * A scenario DECLARES the reason-code families it exists to reproduce, in `covers`. This section used to print
 * `not_measured` because no scenario had such a field - true then, false the moment one was added, and a hard-coded
 * `not_measured` cannot tell the difference. It reads the declaration now, and prints each observed family against the
 * scenarios that claim it, so the next scenario is named by the gap rather than by whoever read the mine last.
 * </p>
 * <p>
 * A family the mine ranks but nothing covers is printed as `NOT COVERED` with its top codes; a declared family the mine never
 * observed is printed too, because a scenario that reproduces nothing is either measuring a world the runs no longer have or
 * is not reaching the code it names.
 * </p>
 */
function blindEvalCoverageLines(familyRanking, archiveRoot = null) {
  const scenarios = Object.values(BLIND_EVAL_SCENARIOS);
  const declared = new Map();
  for (const scenario of scenarios) {
    for (const family of scenario.covers ?? []) {
      const ids = declared.get(family) ?? [];
      ids.push(scenario.id);
      declared.set(family, ids);
    }
  }
  const lines = [
    `blind-eval scenarios: ${scenarios
      .map((scenario) => scenario.id)
      .sort()
      .join(", ")}`,
  ];
  // WHICH ARCHIVES THIS SECTION SPEAKS FOR. The mine reads two populations that hold different runs, and a coverage line without
  // its population reads as a contradiction beside the other one (measured 2026-12-09: the same run printed `observed 4` and
  // `observed 2` in one output). The count, not the list: forty absolute paths bury the numbers they describe.
  if (archiveRoot !== null) lines.push(`blind-eval coverage archives: ${archiveRoot}`);
  if (declared.size === 0) {
    lines.push("blind-eval coverage: not_measured — no scenario declares a `covers` family");
  } else {
    const observedFamilies = familyRanking.map((entry) => entry.family);
    const covered = observedFamilies.filter((family) => declared.has(family));
    lines.push(
      `blind-eval coverage: declared ${String(declared.size)} famil(ies) · observed ${String(observedFamilies.length)} · ` +
        `covered ${String(covered.length)} · uncovered ${String(observedFamilies.length - covered.length)}`,
    );
    const neverObserved = [...declared.keys()].filter((family) => !observedFamilies.includes(family));
    if (neverObserved.length > 0)
      lines.push(
        `  declared but never observed by this mine: ${neverObserved
          .map((family) => `${family} (${(declared.get(family) ?? []).join(",")})`)
          .join(" · ")}`,
      );
  }
  if (familyRanking.length === 0) lines.push("  (none: no refusal carried a reason code)");
  for (const entry of familyRanking) {
    const by = declared.get(entry.family);
    lines.push(
      `  ${String(entry.count).padStart(7)}  ${entry.family}  (top: ${
        entry.top.map((top) => `${top.code} x${String(top.count)}`).join(", ") || "none"
      })${by === undefined ? "  ← NOT COVERED" : `  ← ${by.join(",")}`}`,
    );
  }
  return lines;
}

/** `--mine-sessions`: rank the friction the runs already wrote, offline and with no provider involved. */
function mineSessions(dir) {
  const startedAt = Date.now();
  const runRoots = liveRunRoots(dir);
  if (runRoots.length === 0) {
    process.stdout.write(
      `not_measured · no live-run root (no ${RUNTIME_ROOT_DIR} tree and no run receipt) under ${dir}\n`,
    );
    return {};
  }
  const perRun = runRoots.map((run) => Object.freeze({ ...run, audit: auditToolRefusals({ root: run.root }) }));
  const measured = perRun.filter((run) => run.audit.reading !== null);
  const overall = unionHostToolFriction(measured.map((run) => run.audit.reading));
  if (overall.state !== "measured") {
    process.stdout.write(
      `not_measured · ${String(perRun.length)} run root(s) under ${dir} carried no session record with an assistant turn\n` +
        `  ${String(overall.reason)}\n`,
    );
    return {};
  }

  const runsByCode = new Map();
  const zeroQueries = {};
  const familyCounts = {};
  for (const run of measured) {
    const reading = run.audit.reading;
    attributeRuns(reading.planWork.refusalReasonCounts, run.label, runsByCode);
    attributeRuns(reading.planWork.droppedReasonCounts, run.label, runsByCode);
    attributeRuns(reading.toolRefusals.reasonCounts, run.label, runsByCode);
    // The parser keeps at most 50 zero-match queries per session record (`MAX_LISTED_ITEMS`), so this block ranks the
    // queries it named rather than every one it counted; `reading.discovery.zeroMatchCount` is the true number and is
    // printed beside each failing run.
    for (const query of reading.discovery.zeroMatchQueries) {
      const key = `${query.tool}:${query.query ?? "(no query)"}`;
      zeroQueries[key] = (zeroQueries[key] ?? 0) + 1;
      attributeRuns({ [key]: 1 }, run.label, runsByCode);
    }
    for (const counts of [reading.planWork.refusalReasonCounts, reading.toolRefusals.reasonCounts]) {
      for (const [code, count] of Object.entries(counts)) {
        const family = REASON_FAMILIES.find((candidate) => candidate.matches.test(code)).id;
        familyCounts[family] ??= { count: 0, codes: {} };
        familyCounts[family].count += count;
        familyCounts[family].codes[code] = (familyCounts[family].codes[code] ?? 0) + count;
      }
    }
  }

  const fileCount = perRun.reduce((total, run) => total + run.audit.files, 0);
  const readCount = perRun.reduce((total, run) => total + run.audit.measuredFiles, 0);
  const unreadableCount = perRun.reduce((total, run) => total + run.audit.unreadable, 0);
  const failing = perRun.filter((run) => run.audit.verdict === "failed");
  const lines = [
    `mined ${String(perRun.length)} run root(s) under ${dir} · ${String(fileCount)} session file(s) · ${String(
      readCount,
    )} read · ${String(unreadableCount)} unreadable · ${String(measured.length)} run(s) measured · ${String(
      Date.now() - startedAt,
    )} ms`,
    `  ${String(perRun.length - failing.length)} run(s) would pass the live-run gate · ${String(failing.length)} would fail`,
  ];
  for (const run of failing) {
    const reading = run.audit.reading;
    lines.push(
      `    ${run.label}  plans ${String(reading.planWork.calls)} (${String(reading.planWork.refused)} refused, ${String(
        reading.planWork.partialWithDrops,
      )} partial) · dropped ${String(reading.planWork.droppedSteps)} · refusals ${String(
        reading.toolRefusals.count,
      )} · zero-match ${String(reading.discovery.zeroMatchCount)} · retries ${String(reading.repeatedCalls.count)}`,
    );
  }
  lines.push(
    ...rankedBlock(
      "refusalReasons",
      rankReasonCodes(overall.planWork.refusalReasonCounts, MINE_TOP),
      runsByCode,
      Object.keys(overall.planWork.refusalReasonCounts).length,
    ),
    ...rankedBlock(
      "droppedReasons",
      rankReasonCodes(overall.planWork.droppedReasonCounts, MINE_TOP),
      runsByCode,
      Object.keys(overall.planWork.droppedReasonCounts).length,
    ),
    ...rankedBlock(
      "toolRefusalReasons",
      rankReasonCodes(overall.toolRefusals.reasonCounts, MINE_TOP),
      runsByCode,
      Object.keys(overall.toolRefusals.reasonCounts).length,
    ),
    ...rankedBlock("zeroQueries", rankReasonCodes(zeroQueries, MINE_TOP), runsByCode, Object.keys(zeroQueries).length),
  );
  for (const line of lines) process.stdout.write(`${line}\n`);
  // THE COVERAGE IS ONE READING OVER EVERY ARCHIVE, so it is returned rather than printed here: a per-root section read as a
  // contradiction beside the next root's (measured 2026-12-09: `observed 4` and `observed 2` in one output, both true of their
  // own archive and neither the number a reader wanted).
  return familyCounts;
}

/**
 * EVERY LIVE RUN ROOT THE GAME WRITES, beside the repo's own archive.
 *
 * <p>
 * The paired and single lanes write under `%LOCALAPPDATA%/GameBuddy/multiplayer-loop-*`; `.live-runs` never sees them. Both
 * are the eval's subject, so both are mined.
 * </p>
 */
function gameBuddyLoopRoots() {
  const base = process.env.LOCALAPPDATA;
  if (typeof base !== "string" || base.length === 0) return [];
  const root = join(base, "GameBuddy");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((entry) => entry.startsWith("multiplayer-loop-"))
    .map((entry) => join(root, entry))
    .sort();
}

async function main() {
  const {
    scenarios,
    runtimeRoot,
    ablatePreFix,
    failOnFriction,
    mineSessions: mineDir,
  } = parseCli(process.argv.slice(2));
  if (mineDir !== null) {
    const totals = {};
    for (const dir of mineDir) {
      if (!existsSync(dir)) {
        console.log(`mine root absent, skipped: ${dir}`);
        continue;
      }
      for (const [family, value] of Object.entries(mineSessions(dir))) {
        totals[family] ??= { count: 0, codes: {} };
        totals[family].count += value.count;
        for (const [code, count] of Object.entries(value.codes))
          totals[family].codes[code] = (totals[family].codes[code] ?? 0) + count;
      }
    }
    const ranking = Object.entries(totals)
      .map(([family, value]) => Object.freeze({ family, count: value.count, top: rankReasonCodes(value.codes, 2) }))
      .sort((left, right) => right.count - left.count);
    const archiveLabel =
      mineDir.length === 1
        ? mineDir[0]
        : `${String(mineDir.length)} archives (${basename(mineDir[0])} + ${String(mineDir.length - 1)} game root(s))`;
    for (const line of blindEvalCoverageLines(ranking, archiveLabel)) process.stdout.write(`${line}\n`);
    // A ROOT WITH NOTHING TO READ IS NOT A FAILURE WHILE ANOTHER ROOT MEASURED: cleaned archives keep their directory and hold
    // no session record, and the mine's job is to rank what the runs wrote, not to demand every archive have runs in it.
    if (ranking.length === 0) process.exitCode = 1;
    return;
  }
  const provider = resolveProviderFromRuntimeRoot(runtimeRoot);
  const completeTurn = makeOpenAiCompleter(provider);
  const results = [];

  for (const scenario of scenarios) {
    const surface = await buildBlindEvalToolSurface({ scenario, ablatePreFix });
    const outcome = await runBlindEvalLoop({ surface, scenario, completeTurn });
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
      // THE SCENARIO'S OWN VERDICT, so a regression run says whether each shape was reproduced rather than leaving a
      // reader to infer it from step counts and refusal tallies.
      judgement: outcome.scenarioJudgement,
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

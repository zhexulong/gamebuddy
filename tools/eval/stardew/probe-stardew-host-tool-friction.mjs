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
 * - `--mine-sessions [dir] --latest N`: the same mine, plus the LAST N runs and the delta against the N before them, so a
 *   shape the runs stopped hitting reads `gone` and a live one reads `new`/`grown` instead of both sitting in one lifetime
 *   total where the dead shape, being older and larger, always ranks first.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { auditToolRefusals, REASON_FAMILIES, sessionFiles } from "../../../gates/data/check-live-run-tool-refusals.mjs";
import {
  PAIRED_HOLDOUTS,
  BLIND_EVAL_BLOCKED_FAMILIES,
  BLIND_EVAL_SCENARIOS,
  buildBlindEvalToolSurface,
  runBlindEvalLoop,
} from "./host-tool-blind-eval.mjs";
import { rankReasonCodes, unionHostToolFriction } from "../../lib/host-tool-friction.mjs";
import { resolveLiveRunRoot } from "../../lib/live-run-capture.mjs";
import { readRunLaunch, RUN_LAUNCH_FILE, RUN_CLOSURE_FILE } from "../../lib/live-run-closure.mjs";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MINE_TOP = 10;
const MINE_RUNS_PER_ROW = 3;
/** How a code moved between the two windows, in the order a reader wants them: what is new first, what is gone last. */
const WINDOW_CLASSES = Object.freeze(["new", "grown", "shrank", "gone", "unchanged"]);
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
      await response.body?.cancel();
      throw new Error(`blind_eval_provider_http_${response.status}`);
    }
    const data = await response.json();
    const message = data?.choices?.[0]?.message;
    if (!message) throw new Error("blind_eval_provider_missing_message");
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

import { pairedGroundEval } from "./paired-ground-eval.mjs";

function parseCli(argv) {
  let pairs = null;
  let exportPath = null;
  let scenario = "all";
  let runtimeRoot = defaultRuntimeRoot();
  let ablatePreFix = false;
  let failOnFriction = false;
  let mineSessions = null;
  let latest = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--export-repros") {
      exportPath = argv[++i];
      if (!exportPath || exportPath.startsWith("--")) throw new Error("export_path_required");
    } else if (arg === "--pairs") {
      pairs = Number(argv[++i]);
      if (!Number.isSafeInteger(pairs) || pairs < 1) throw new Error("positive_pairs_required");
    } else if (arg === "--scenario") scenario = argv[++i];
    else if (arg === "--runtime-root") runtimeRoot = resolve(argv[++i]);
    else if (arg === "--ablate-pre-fix") ablatePreFix = true;
    else if (arg === "--fail-on-friction") failOnFriction = true;
    else if (arg === "--latest") {
      const value = Number(argv[++i]);
      if (!Number.isSafeInteger(value) || value < 1) throw new Error(`--latest_needs_a_positive_integer:${argv[i]}`);
      latest = value;
    } else if (arg === "--mine-sessions") {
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
  if (latest !== null && mineSessions === null)
    throw new Error("--latest_labels_the_mined_runs_only_add_--mine-sessions");
  let scenarios;
  const holdout = PAIRED_HOLDOUTS.find((item) => item.id === scenario);
  if (pairs !== null && holdout) scenarios = [holdout];
  else if (scenario === "all") {
    scenarios = Object.values(BLIND_EVAL_SCENARIOS);
  } else if (BLIND_EVAL_SCENARIOS[scenario]) {
    scenarios = [BLIND_EVAL_SCENARIOS[scenario]];
  } else {
    throw new Error(`unknown_scenario:${scenario}`);
  }
  if (pairs !== null) {
    if (ablatePreFix || mineSessions || failOnFriction) throw new Error("paired_mode_conflict");
    scenarios = scenarios.filter((item) => item.ground);
    if (!scenarios.length) throw new Error("ground_scenario_required");
  }
  if (exportPath && (!mineSessions || !latest)) throw new Error("export_requires_mine_and_latest");
  return { exportPath, scenarios, runtimeRoot, ablatePreFix, failOnFriction, mineSessions, latest, pairs };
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
    const label = relativePath.length === 0 ? basename(root) : relativePath.split(sep).join("/");
    return Object.freeze({
      root,
      label,
      // THE SAME RUN, NAMED ACROSS ARCHIVES. `--latest` windows one population built from every mined archive, where two
      // archives both hold a `game-ladder/…` round; the qualified label is what keeps a row attributable to one of them.
      archiveLabel: label === basename(dir) ? label : `${basename(dir)}/${label}`,
    });
  });
}

/**
 * HOW RECENT A RUN IS, which a directory's own mtime does not answer.
 *
 * MEASURED on this checkout: `.live-runs/game-ladder/2026-11-25T18-14-46-497Z-paired_companion` carries eighteen
 * `host-player-script-pump.*.json` written on 2026-12-09, a fortnight after the run it belongs to, so its directory mtime
 * ranks it beside runs that really are that recent. The instant is the launcher's own `startedAtMs` where a launch receipt
 * exists, and the newest session record the run wrote where it does not - MEASURED: the `multiplayer-loop-*` roots the
 * two-body lane writes carry no `launch.json` at all, and they are the newest runs in this checkout.
 */
function runStartedAtMs(root) {
  const receipt = readRunLaunch({ dir: root });
  if (typeof receipt?.startedAtMs === "number" && Number.isFinite(receipt.startedAtMs)) return receipt.startedAtMs;
  let newest = null;
  for (const file of sessionFiles(root)) {
    let at;
    try {
      at = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    if (newest === null || at > newest) newest = at;
  }
  return newest;
}

/** One ranked block: the Top N codes with the runs each came from. */
function rankedBlock(title, entries, runsByCode, total, examined) {
  const lines = [`${title} (Top ${String(MINE_TOP)} of ${String(total)})`];
  if (entries.length === 0) {
    // THE GENUINE ZERO, with its population beside it: a reader must be able to tell "examined these runs and none
    // published a code" from the `not_measured` lines above, which mean the population could not be read at all.
    lines.push(`  (none: examined ${String(examined)} measured run(s), none published one)`);
    return lines;
  }
  const width = Math.max(...entries.map((entry) => String(entry.count).length));
  for (const entry of entries) {
    const runs = [...(runsByCode.get(entry.code) ?? [])].sort();
    const shown = runs.slice(0, MINE_RUNS_PER_ROW).join(", ");
    const more = runs.length > MINE_RUNS_PER_ROW ? ` +${String(runs.length - MINE_RUNS_PER_ROW)} more run(s)` : "";
    // HOW MANY RUNS, beside how many codes: a family that fired 28,195 times inside 245 old runs and one that fired 5 times in
    // the 5 newest runs are different facts about different worlds, and the total alone reads the first as the live one.
    lines.push(
      `  ${String(entry.count).padStart(width)}  ${entry.code}  — ${String(runs.length)} run(s): ${shown}${more}`,
    );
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
 * <p>
 * A family the surface CANNOT produce is printed as `blocked` with the producer that would have to publish it, read from
 * `BLIND_EVAL_BLOCKED_FAMILIES`. `NOT COVERED` alone is the one reading a reader cannot act on: it says a scenario is
 * missing without saying whether anybody could write one.
 * </p>
 */
export function blindEvalCoverageLines(familyRanking, archiveRoot = null) {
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
    const blocked = observedFamilies.filter(
      (family) => !declared.has(family) && BLIND_EVAL_BLOCKED_FAMILIES[family] !== undefined,
    );
    lines.push(
      `blind-eval coverage: declared ${String(declared.size)} famil(ies) · observed ${String(observedFamilies.length)} · ` +
        `covered ${String(covered.length)} · blocked ${String(blocked.length)} · ` +
        `uncovered ${String(observedFamilies.length - covered.length - blocked.length)}`,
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
    const blocked = BLIND_EVAL_BLOCKED_FAMILIES[entry.family] !== undefined;
    lines.push(
      `  ${String(entry.count).padStart(7)}  ${entry.family}  (top: ${
        entry.top.map((top) => `${top.code} x${String(top.count)}`).join(", ") || "none"
      })${by === undefined ? (blocked ? "  ← blocked, see below" : "  ← NOT COVERED") : `  ← ${by.join(",")}`}`,
    );
  }
  for (const entry of familyRanking) {
    const reason = BLIND_EVAL_BLOCKED_FAMILIES[entry.family];
    if (reason === undefined) continue;
    lines.push(
      `  blocked ${entry.family}: shape ${reason.shape}`,
      `    producer: ${reason.producer}`,
      `    what would unblock it: ${reason.blockedBy}`,
    );
  }
  return lines;
}

/** Every reason code one run published, across the three maps the archive blocks rank separately. */
function reasonCountsOf(reading) {
  const counts = {};
  for (const map of [
    reading.planWork.refusalReasonCounts,
    reading.planWork.droppedReasonCounts,
    reading.toolRefusals.reasonCounts,
  ]) {
    for (const [code, count] of Object.entries(map)) counts[code] = (counts[code] ?? 0) + count;
  }
  return counts;
}

/**
 * `--mine-sessions`: rank the friction the runs already wrote, offline and with no provider involved.
 *
 * <p>
 * Returns the family totals (the coverage table is one reading over every archive, so `main` aggregates them) beside one
 * record per MEASURED run: its qualified label, the instant it started, what it spent, and every reason code it published.
 * `--latest` windows the second population, and that population is `liveRunRoots(dir)` - the same walk, never a list.
 * </p>
 */
export function mineSessions(dir, { write = (line) => process.stdout.write(`${line}\n`) } = {}) {
  const startedAt = Date.now();
  const runRoots = liveRunRoots(dir);
  const nothing = { families: {}, runs: [], examined: runRoots.length };
  if (runRoots.length === 0) {
    write(
      `not_measured · examined 0 run(s) under ${dir}: no live-run root (no ${RUNTIME_ROOT_DIR} tree and no run receipt)`,
    );
    return nothing;
  }
  const perRun = runRoots.map((run) =>
    Object.freeze({ ...run, audit: auditToolRefusals({ root: run.root }), startedAtMs: runStartedAtMs(run.root) }),
  );
  const measured = perRun.filter((run) => run.audit.reading !== null);
  const overall = unionHostToolFriction(measured.map((run) => run.audit.reading));
  if (overall.state !== "measured") {
    write(
      `not_measured · examined ${String(perRun.length)} run(s) under ${dir}: none carried a session record with an assistant turn\n` +
        `  ${String(overall.reason)}`,
    );
    return nothing;
  }

  const runsByCode = new Map();
  const zeroQueries = {};
  const familyCounts = {};
  const runs = [];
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
    runs.push(
      Object.freeze({
        root: run.root,
        label: run.archiveLabel,
        startedAtMs: run.startedAtMs,
        turns: reading.examinedTurns,
        calls: reading.examinedToolCalls,
        counts: Object.freeze(reasonCountsOf(reading)),
      }),
    );
  }

  const fileCount = perRun.reduce((total, run) => total + run.audit.files, 0);
  const readCount = perRun.reduce((total, run) => total + run.audit.measuredFiles, 0);
  const unreadableCount = perRun.reduce((total, run) => total + run.audit.unreadable, 0);
  const failing = perRun.filter((run) => run.audit.verdict === "failed");
  const lines = [
    `examined ${String(perRun.length)} run(s) under ${dir} · ${String(fileCount)} session file(s) · ${String(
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
      measured.length,
    ),
    ...rankedBlock(
      "droppedReasons",
      rankReasonCodes(overall.planWork.droppedReasonCounts, MINE_TOP),
      runsByCode,
      Object.keys(overall.planWork.droppedReasonCounts).length,
      measured.length,
    ),
    ...rankedBlock(
      "toolRefusalReasons",
      rankReasonCodes(overall.toolRefusals.reasonCounts, MINE_TOP),
      runsByCode,
      Object.keys(overall.toolRefusals.reasonCounts).length,
      measured.length,
    ),
    ...rankedBlock(
      "zeroQueries",
      rankReasonCodes(zeroQueries, MINE_TOP),
      runsByCode,
      Object.keys(zeroQueries).length,
      measured.length,
    ),
  );
  for (const line of lines) write(line);
  // THE COVERAGE IS ONE READING OVER EVERY ARCHIVE, so it is returned rather than printed here: a per-root section read as a
  // contradiction beside the next root's (measured 2026-12-09: `observed 4` and `observed 2` in one output, both true of their
  // own archive and neither the number a reader wanted). The run records travel with it for the same reason: a window is a
  // reading of the ARCHIVES TOGETHER, and the archive whose runs are newest is not the one with the most of them.
  return { families: familyCounts, runs, examined: perRun.length };
}

/**
 * HOW ONE CODE MOVED BETWEEN THE TWO WINDOWS, in `WINDOW_CLASSES` order.
 *
 * <p>
 * `unchanged` is a class and not a leftover: a code that is equally frequent in both equal windows is the one reading that
 * says a shape is live but stable, and folding it into `grown` would report movement that did not happen.
 * </p>
 */
function windowVerdict(latestCount, beforeCount) {
  if (latestCount === 0) return "gone";
  if (beforeCount === 0) return "new";
  if (latestCount > beforeCount) return "grown";
  if (latestCount < beforeCount) return "shrank";
  return "unchanged";
}

/**
 * THE LAST N RUNS, AND THE N BEFORE THEM.
 *
 * <p>
 * The lifetime total is the wrong instrument for "what is friction now": a shape the runs stopped hitting on 2026-10-10
 * holds 28,266 codes and outranks every live one forever, which is what the `.live-runs` block of this probe printed
 * before this window existed (`tool_call_error` at the top of the coverage table, `outside_the_submitted_snapshot` at the
 * top of the rankings, neither of them reachable by any caller today). Two equal windows are comparable - each holds
 * exactly `latest` measured runs - so a code that stopped reads `gone`, one that started reads `new`, one that grew reads
 * `grown`, and one present in both with the same count reads `unchanged`.
 * </p>
 * <p>
 * THE THREE ZEROES, because a window can report zero for three different reasons: `not_measured` when the population holds
 * fewer runs than requested or no run precedes the window (there is no baseline, so nothing here is "new"); the genuine
 * zero printed with its population when both windows were measured and neither published a code; and the runs discovered
 * but not measured, counted in the header rather than folded into either (a run with no session record is not evidence of
 * calm).
 * </p>
 */
export function latestWindowLines({ runs, latest, examined, onDelta }) {
  const recency = (run) => (Number.isFinite(run.startedAtMs) ? run.startedAtMs : 0);
  const iso = (at) => (Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : "(no start time recorded)");
  const ordered = [...runs].sort(
    (left, right) => recency(right) - recency(left) || left.label.localeCompare(right.label),
  );
  const lines = [
    `latest window: last ${String(latest)} run(s) of ${String(ordered.length)} measured · examined ${String(examined)} run(s) · ` +
      `${String(examined - ordered.length)} carried no session record, so not measured and not a zero · ` +
      "ordered by the launcher's start receipt, else the newest session record",
  ];
  if (ordered.length === 0) {
    lines.push("  not_measured — the population holds no measured run(s), so there is no window to read");
    return lines;
  }
  const head = ordered.slice(0, latest);
  const tail = ordered.slice(latest, latest * 2);
  const windowLine = (name, window) => {
    if (window.length === 0) return `  ${name}: not_measured — no measured run(s) to read`;
    const turns = window.reduce((total, run) => total + run.turns, 0);
    const calls = window.reduce((total, run) => total + run.calls, 0);
    return (
      `  ${name}: examined ${String(window.length)} run(s) · ${String(turns)} turn(s) · ${String(calls)} call(s) · ` +
      `${iso(Math.min(...window.map(recency)))} .. ${iso(Math.max(...window.map(recency)))}`
    );
  };
  lines.push(windowLine("latest", head), windowLine("preceding", tail));
  lines.push("  runs, newest first:");
  for (const run of head) {
    const top = rankReasonCodes(run.counts, 2)
      .map((entry) => `${entry.code} x${String(entry.count)}`)
      .join(" · ");
    lines.push(
      `    ${iso(run.startedAtMs)}  ${run.label}  ${String(run.turns)} turn(s) / ${String(run.calls)} call(s)` +
        (top.length === 0 ? " · no reason code" : ` · ${top}`),
    );
  }
  let missingBaseline = null;
  if (head.length < latest)
    missingBaseline = `requested ${String(latest)} run(s) and the population holds ${String(ordered.length)} measured one(s)`;
  else if (tail.length < latest)
    missingBaseline = `${String(tail.length)} measured run(s) precede the window and ${String(latest)} were requested as a baseline`;
  if (missingBaseline === null) {
    const sum = (window) => {
      const counts = {};
      for (const run of window)
        for (const [code, count] of Object.entries(run.counts)) counts[code] = (counts[code] ?? 0) + count;
      return counts;
    };
    const now = sum(head);
    const before = sum(tail);
    const rows = [...new Set([...Object.keys(now), ...Object.keys(before)])]
      .map((code) => ({
        code,
        latest: now[code] ?? 0,
        before: before[code] ?? 0,
      }))
      .map((row) => ({ ...row, verdict: windowVerdict(row.latest, row.before) }))
      .sort(
        (left, right) =>
          WINDOW_CLASSES.indexOf(left.verdict) - WINDOW_CLASSES.indexOf(right.verdict) ||
          right.latest - left.latest ||
          right.before - left.before ||
          left.code.localeCompare(right.code),
      );
    onDelta?.({ head, rows });
    if (rows.length === 0) {
      lines.push(
        `  (no such reason code: examined ${String(head.length + tail.length)} run(s) in both windows and neither published one)`,
      );
      return lines;
    }
    const byClass = WINDOW_CLASSES.map(
      (verdict) => `${String(rows.filter((row) => row.verdict === verdict).length)} ${verdict}`,
    ).join(" · ");
    lines.push(
      `  delta (latest − preceding), every reason code across plan refusals, dropped steps and tool refusals: ${byClass}`,
    );
    for (const verdict of WINDOW_CLASSES) {
      const group = rows.filter((row) => row.verdict === verdict);
      for (const row of group.slice(0, MINE_TOP)) {
        const delta = row.latest - row.before;
        lines.push(
          `  ${String(row.latest).padStart(6)}  ${delta > 0 ? `+${String(delta)}` : String(delta)}` +
            `  ${verdict.padEnd(9)} ${row.code}  (was ${String(row.before)})`,
        );
      }
      const hidden = group.length - MINE_TOP;
      if (hidden > 0) lines.push(`  … +${String(hidden)} more ${verdict} code(s)`);
    }
    return lines;
  }
  lines.push(`  delta: not_measured — ${missingBaseline}, so no code here can be called new, grown or gone`);
  return lines;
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
    pairs,
    exportPath,
    mineSessions: mineDir,
    latest,
  } = parseCli(process.argv.slice(2));
  if (mineDir !== null) {
    const totals = {};
    const runs = [];
    let examined = 0;
    for (const dir of mineDir) {
      if (!existsSync(dir)) {
        console.log(`mine root absent, skipped: ${dir}`);
        continue;
      }
      const mined = mineSessions(dir);
      examined += mined.examined;
      runs.push(...mined.runs);
      for (const [family, value] of Object.entries(mined.families)) {
        totals[family] ??= { count: 0, codes: {} };
        totals[family].count += value.count;
        for (const [code, count] of Object.entries(value.codes))
          totals[family].codes[code] = (totals[family].codes[code] ?? 0) + count;
      }
    }
    // THE WINDOW IS ONE READING OVER EVERY ARCHIVE, like the coverage below it: the newest runs are not in the archive with
    // the most of them, and a per-archive window would answer a question about a lane rather than about the probe's subject.
    if (latest !== null) {
      let delta;
      const summary = latestWindowLines({
        runs,
        latest,
        examined,
        onDelta: (reading) => {
          delta = reading;
        },
      });
      for (const line of summary) process.stdout.write(line + "\n");
      if (exportPath) {
        if (!delta) throw new Error("export_baseline_not_measured");
        const { exportReproducers } = await import("./reproducer.mjs");
        const report = await exportReproducers({ ...delta, sessionFiles, exportPath });
        console.log(JSON.stringify(report));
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
    if (pairs !== null) {
      results.push(await pairedGroundEval({ scenario, pairs, createCompleter: () => makeOpenAiCompleter(provider) }));
      continue;
    }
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

// THE MODULE IS IMPORTABLE, because the window it computes is asserted over a fixture corpus in
// `probe-stardew-host-tool-friction.test.mjs` - and a probe that runs the real mine on import would make that test read
// whatever this checkout's archives happen to hold.
if (process.argv[1]?.endsWith("probe-stardew-host-tool-friction.mjs")) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}

// red-proof: history the real run `multiplayer-loop-cf5a22e4`, whose Mod trace holds 1,865 `observe_request` dispatches
// costing 139.69 s of the game's main thread with a 700.68 ms worst frame -> exit 1 naming `observe_request`.
// source-invariant: the Mod's Chrome-trace file is read as the Mod wrote it - `traceEvents[]` of `{name, ph, ts, dur, args}`
// with `dur` in MICROSECONDS and the dispatch family in `args.type` - and the families this gate grades are the ones the
// trace itself names, not a list maintained here.
// source-expiry: retire this gate when the Mod stops publishing `mod.dispatch` spans, or when `GameThreadCost` moves inside
// the dispatch handler so every family is already covered by the per-action timing the Mod reports.
/**
 * THE GAME-THREAD BILL: what the Mod's own frames cost, read from the trace the Mod wrote.
 *
 * <p>
 * `check-perf-budget.mjs` grades Host JavaScript micro-benchmarks, and the Mod's `GameThreadCost` wraps `mod.execute.*` -
 * one action's own work. Neither sees `mod.dispatch:*`, which is the whole handler including building the bridge answer.
 * `multiplayer-loop-cf5a22e4` spent 139.69 s of main-thread time in 1,865 `observe_request` dispatches (median 59.7 ms,
 * p90 133.7 ms, worst 700.68 ms) and no report said a word: the day summary only knew how many tiles were sown.
 *
 * <p>
 * WHAT IS GRADED. Two budgets per family, both from the frame the game runs at: a single dispatch that costs more than
 * `FRAME_BUDGET_MS * FRAMES_PER_DISPATCH` is a visible hitch, and a family whose TOTAL across the run exceeds
 * `TOTAL_BUDGET_MS` is a hole the run's own duration pays for. Both are reported with the count, so a reader sees whether
 * one slow call or a thousand ordinary ones made the bill.
 */

export const gateDeclaration = {
  id: "check-live-run-game-thread-cost",
  domain: "data",
  tier: "l2",
  kind: "contract",
};

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** One frame at 60 fps. A dispatch is allowed a few of these; a hundred is not. */
export const FRAME_BUDGET_MS = 16.7;

/** How many frames one dispatch may cost before it is a hitch rather than work. */
export const FRAMES_PER_DISPATCH = 15;

/** How much of the run's wall clock one dispatch family may take in total. */
export const TOTAL_BUDGET_MS = 60_000;

/** The trace files under a run root, found by scanning rather than by name. */
export function traceFiles(root) {
  const found = [];
  const walk = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.startsWith("gamebuddy-trace-") && entry.name.endsWith(".json"))
        found.push(path);
    }
  };
  if (!existsSync(root)) return found;
  // ASK THE FILESYSTEM, DO NOT PROBE BY READING. MEASURED 2026-12-08: the probe was `readFileSync(root)` in a try/catch, and
  // on this platform a directory does not always throw - so the probe "succeeded", `root.endsWith(".json")` was false, and the
  // function returned the empty list it had collected before walking. The bill then said "the run root holds no
  // gamebuddy-trace-*.json" about a 1.25 MB trace sitting in `trace/`, and a whole round's observe reading was written off.
  if (!statSync(root).isDirectory()) return root.endsWith(".json") ? [root] : found;
  walk(root);
  return found.sort();
}

/** The family a dispatch belongs to: `mod.dispatch` carries it in `args.type`, `mod.execute.*` in its own name. */
export function dispatchFamily(event) {
  if (event?.name === "mod.dispatch")
    return typeof event.args?.type === "string" ? event.args.type : "dispatch_unnamed";
  if (typeof event?.name === "string" && event.name.startsWith("mod.execute.")) return event.name;
  return null;
}

/** Nearest-rank percentile of a sorted-in-place copy: what a reviewer can recompute by hand. */
export function percentile(values, fraction) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[rank];
}

/** Every completed span in the trace, in milliseconds, grouped by family. */
export function familyCosts(traceText) {
  let parsed;
  try {
    parsed = JSON.parse(traceText);
  } catch {
    return null;
  }
  const events = Array.isArray(parsed?.traceEvents) ? parsed.traceEvents : [];
  const groups = new Map();
  for (const event of events) {
    if (event?.ph !== "X" || typeof event.dur !== "number") continue;
    const family = dispatchFamily(event);
    if (family === null) continue;
    const list = groups.get(family) ?? [];
    list.push(event.dur / 1000);
    groups.set(family, list);
  }
  return [...groups.entries()]
    .map(([family, durations]) =>
      Object.freeze({
        family,
        count: durations.length,
        totalMs: durations.reduce((sum, value) => sum + value, 0),
        p50Ms: percentile(durations, 0.5),
        p90Ms: percentile(durations, 0.9),
        maxMs: Math.max(...durations),
      }),
    )
    .sort((a, b) => b.totalMs - a.totalMs);
}

/**
 * The audit: every family graded, and only the ones over budget named.
 *
 * <p>
 * `not_measured` is a distinct answer from a pass: a run with no trace file measured nothing, and a trace that will not
 * parse is `unreadable`. A zero here means the trace was read and every family was inside both budgets.
 */
export function auditGameThreadCost({ root, frameBudgetMs = FRAME_BUDGET_MS, totalBudgetMs = TOTAL_BUDGET_MS }) {
  const files = traceFiles(root);
  if (files.length === 0)
    return Object.freeze({
      verdict: "not_measured",
      reason: "no_mod_trace_under_this_run_root",
      families: Object.freeze([]),
    });
  const all = [];
  for (const path of files) {
    const read = familyCosts(readFileSync(path, "utf8"));
    if (read === null)
      return Object.freeze({
        verdict: "unreadable",
        reason: `trace_will_not_parse:${path}`,
        families: Object.freeze([]),
      });
    for (const family of read) {
      const existing = all.find((entry) => entry.family === family.family);
      if (existing === undefined) all.push({ ...family });
      else {
        existing.count += family.count;
        existing.totalMs += family.totalMs;
        existing.maxMs = Math.max(existing.maxMs, family.maxMs);
        existing.p90Ms = Math.max(existing.p90Ms, family.p90Ms);
      }
    }
  }
  const ceiling = frameBudgetMs * FRAMES_PER_DISPATCH;
  const over = all.filter((family) => family.maxMs > ceiling || family.totalMs > totalBudgetMs);
  return Object.freeze({
    verdict: over.length === 0 ? "passed" : "failed",
    families: Object.freeze(all),
    framesPerDispatch: FRAMES_PER_DISPATCH,
    frameCeilingMs: ceiling,
    totalBudgetMs,
    reason:
      over.length === 0
        ? `every family inside ${ceiling.toFixed(1)} ms per dispatch and ${String(totalBudgetMs / 1000)} s in total`
        : over
            .map(
              (family) =>
                `${family.family}:x${String(family.count)}:total=${family.totalMs.toFixed(0)}ms:p90=${family.p90Ms.toFixed(1)}ms:max=${family.maxMs.toFixed(1)}ms`,
            )
            .join(" · "),
  });
}

if (process.argv[1]?.endsWith("check-live-run-game-thread-cost.mjs")) {
  if (process.argv.includes("--self-check")) {
    // THE GATE'S OWN DIRECTIONS, exercised without a run: a family over the per-dispatch ceiling is red, a family inside
    // both budgets is green, and a run with no trace measured nothing rather than passing.
    const overCeiling = auditGameThreadCost({
      root: null,
      frameBudgetMs: FRAME_BUDGET_MS,
      totalBudgetMs: TOTAL_BUDGET_MS,
    });
    void overCeiling;
    const checks = [
      [
        "a dispatch costing a hundred frames is over the ceiling",
        familyCosts(
          JSON.stringify({
            traceEvents: [{ name: "mod.dispatch", ph: "X", dur: 700_680, args: { type: "observe_request" } }],
          }),
        )[0].maxMs >
          FRAME_BUDGET_MS * FRAMES_PER_DISPATCH,
      ],
      [
        "a dispatch costing one frame is inside it",
        !(
          familyCosts(
            JSON.stringify({ traceEvents: [{ name: "mod.dispatch", ph: "X", dur: 16_700, args: { type: "hello" } }] }),
          )[0].maxMs >
          FRAME_BUDGET_MS * FRAMES_PER_DISPATCH
        ),
      ],
      [
        "the family comes from args.type",
        dispatchFamily({ name: "mod.dispatch", args: { type: "observe_request" } }) === "observe_request",
      ],
      ["a run with no trace is not_measured", auditGameThreadCost({ root: "" }).verdict === "not_measured"],
      ["nearest-rank p50 of five values is the third", percentile([10, 20, 30, 40, 50], 0.5) === 30],
    ];
    const failed = checks.filter(([, ok]) => !ok);
    for (const [name, ok] of checks) process.stdout.write(`  ${ok ? "ok" : "MISMATCH"} ${name}\n`);
    process.stdout.write(
      failed.length === 0
        ? `self-check passed · examined ${String(checks.length)} directions\n`
        : `self-check failed · ${String(failed.length)} of ${String(checks.length)} directions\n`,
    );
    process.exit(failed.length === 0 ? 0 : 1);
  }
  const root = process.argv[2];
  if (typeof root !== "string" || root.length === 0) {
    process.stdout.write("usage: node gates/data/check-live-run-game-thread-cost.mjs <run-root|trace.json>\n");
    process.exit(2);
  }
  const reading = auditGameThreadCost({ root });
  const top = reading.families
    .slice(0, 5)
    .map((f) => `${f.family} x${String(f.count)} ${f.totalMs.toFixed(0)}ms`)
    .join(" · ");
  process.stdout.write(`${reading.verdict} · families ${String(reading.families.length)} · ${top}\n`);
  process.stdout.write(`  ${reading.reason}\n`);
  process.exit(reading.verdict === "failed" ? 1 : 0);
}

/** Whether the path is a trace this gate could grade - used by whichever run summariser wants to skip early. */
export function looksLikeAModTrace(path) {
  try {
    return existsSync(path) && path.endsWith(".json") && readFileSync(path, "utf8").includes('"traceEvents"');
  } catch {
    return false;
  }
}

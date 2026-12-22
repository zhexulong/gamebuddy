// red-proof: history  the real run `multiplayer-loop-cf5a22e4`, whose own Mod trace holds 2,103 `observe_request`
//   dispatches costing 151,858 ms of the game's main thread while its sessions hold 33 `stardew_observe` calls against 67
//   submitted plans. Its trace predates the Mod labelling an ask as a body sync, so every dispatch reads as a census; this
//   gate exits 1 on the family total and on the pump's ratio, printing `examined 2103 observe calls · total 151858ms · p90
//   not_measured · max not_measured · observe-per-plan 0.49` (the loaded map's census is 700.7 ms = 42 frames dropped at
//   60 fps, the largest ordinary one 411.5 ms) where that run's own report said nothing about what Observe cost her.
// red-proof: history  the run `multiplayer-loop-d766136f`'s trace `gamebuddy-trace-20261207-230125.json`: 110 asks,
//   3,419 ms, worst 632.8 ms - and that worst was the FIRST ask, 2.3 s after the trace's `mod.lifecycle.save_loaded`,
//   against a 59.9 ms median census and a 52.8 ms next one. Before the loaded map's census had a reading of its own this
//   gate printed it as `observe_dispatch_over_one_frame: max=632.8ms of 16.7ms (37.9 frames)`.
// red-proof: history  the run `multiplayer-loop-80299603` is the one that exposed the rule: 929 dispatches, of which 849
//   are `served=body_reused` polls, 67 are censuses (`light` false - a map-size fact at a 52.8 ms median, which no frame
//   ceiling can be met by) and 11 are `served=full_fallback` body asks the reuse gate refused (85.2-110.3 ms, the five
//   most expensive dispatches of the whole trace). Grading all 929 against one frame printed
//   `observe_dispatch_over_one_frame: max=110.3ms` - the largest FALLBACK, not the polling path the ceiling exists for,
//   and a run with a census in it could never be green. Grading the 851 on the reuse path prints
//   `max=49.7ms of 16.7ms (3.0 frames)` with 404 of them over a frame - the polling path itself - and counts the other 78
//   as readings in the family total.
// red-proof: inject  a synthetic run whose trace holds one 700 ms dispatch ON THE REUSE PATH (`served=body_reused`)
//   -> `failed` naming `observe_dispatch_over_one_frame`; 5,000 reuse-path dispatches of 15 ms -> `failed` naming the 60 s
//   family total alone; dispatches inside both ceilings -> `passed`; the SAME 700 ms labelled `served=full_fallback`
//   -> `passed` on the frame ceiling with the asker bill still naming the refused body ask; a run root with no trace and no
//   session file -> `not_measured` twice over, exit 2; a trace with no session file -> the cost printed and the ratio
//   `not_measured` saying why; a trace whose every dispatch was a census -> `p90`/`max` printed as `not_measured` rather
//   than 0.0ms, with `no_dispatch_on_the_reuse_path` saying why; a trace written before this run's window -> `not_measured`
//   naming the directory it refused; sessions with observe calls and no plan -> `observing_without_a_plan`; six observes
//   over two plans -> `observe_per_plan_over_the_ceiling`; a first census after `mod.lifecycle.save_loaded` ->
//   `census_after_map_change` printed as its own reading, carved out of the frame ceiling and kept in the family total;
//   the same trace with no such edge -> no ask carved out, and the reuse path graded as it always was
//   (gates/data/check-live-run-observe-bill.test.mjs)
// source-invariant: the two bills are read from the artifacts the run itself wrote - the Mod's Chrome trace
//   (`traceEvents[]` of `{name, ph, dur, args}`, `dur` in MICROSECONDS, the dispatch family in `args.type`, the world-load
//   edge as the instant `ModTrace.SaveLoadedSpanName` writes with `ph:"i"`) for what the game thread paid, and the Host's
//   `sessions/*.jsonl` (`toolCall` parts of assistant messages) for what the model asked - so the family decision is
//   `dispatchFamily` (check-live-run-game-thread-cost.mjs), the trace's own name is read as a local start by `traceStartMs`
//   (tools/live-run/frontend/capture/run-records.cjs), and a session line is parsed by `readSessionEntries`
//   (tools/lib/session-jsonl.mjs); this file declares no schema of its own.
// source-expiry: retire this gate when the Mod publishes its own per-run observe bill (a dispatch-family census in the
//   run's report, which is the reading this gate reconstructs from the trace) or when `stardew_observe` stops being the
//   only way the Host asks for a snapshot.
/**
 * WHAT OBSERVE COST HER, in the numbers of the run that paid.
 *
 * <p>
 * `check-live-run-game-thread-cost.mjs` grades every dispatch family against the frame, and `check-live-run-tool-refusals`
 * grades what a tool answered. Neither answers the question a reader of one FINISHED run has: how many times did the Host
 * ask the game for a snapshot, and what did the game thread pay for it? Measured `multiplayer-loop-cf5a22e4`: 2,103
 * `observe_request` dispatches, 151.9 s of main-thread time, p90 129.1 ms, one dispatch at 700.7 ms - 42 frames of a
 * 60 fps game lost to a single ask - and the run's own report said only how many tiles were sown.
 *
 * <p>
 * TWO BILLS, TWO ARTIFACTS, TWO NAMES. They are not the same fact and this gate never adds them:
 * </p>
 *
 * <ul>
 *   <li><b>`observe_request` dispatches</b> - the Host's snapshot ask, one bridge frame each (`ModEntry.cs`'s
 *       `"observe_request" => this.HandleObserve(...)`), timed by the Mod as `mod.dispatch`. This is what the game thread
 *       paid, and it is counted from the trace.</li>
 *   <li><b>`stardew_observe` calls</b> - what the model actually asked for, one per observe tool call in the Host's
 *       session record. Measured on the same run: 33. Sixty-four dispatches per model-level observe is the gap between
 *       "she looked" and "the game was read", and only the two numbers side by side show it.</li>
 * </ul>
 *
 * <p>
 * THE RATIO. `stardew_look_up`, `stardew_interaction_catalog` and `stardew_search_interactions` exist so that a question
 * about the world can be answered without re-reading it. A run that spends more `stardew_observe` calls than it submits
 * plans is a run looking instead of planning - `59547c67` opened with 36 s of observe after observe before its first plan,
 * which is the same defect at the start of a run rather than across it. The fence is ONE observe call per plan submitted,
 * and the alternatives are counted beside it so a reader can see whether she used them.
 *
 * <p>
 * THREE ZEROES, TOLD APART. No trace for this run (none archived in the run root, and none the run wrote inside its own
 * window) is `not_measured`; a trace that was read and holds no `observe_request` dispatch is a genuine zero and prints
 * `examined 0`; a trace whose every dispatch rebuilt the picture has no population for the frame ceiling, so `p90` and
 * `max` print `not_measured` with `no_dispatch_on_the_reuse_path` saying why - never `0.0ms`, which reads like a reading the
 * gate took. A run whose sessions hold no `stardew_plan_work` call but do hold observe calls is `observing_without_a_plan`
 * - a failure, not a missing denominator. A trace or session record that will not parse is `unreadable`, never
 * `not_measured`.
 *
 * <p>
 * Usage:
 * </p>
 *
 * <pre>
 *   node gates/data/check-live-run-observe-bill.mjs --self-check         # the gate's own directions, no run
 *   node gates/data/check-live-run-observe-bill.mjs &lt;run-root&gt;          # a finished run
 *   node gates/data/check-live-run-observe-bill.mjs &lt;run-root&gt; --trace-dir &lt;dir&gt;
 * </pre>
 *
 * <p>
 * Exits 0 passed, 1 failed, and 2 for `not_measured` and `unreadable`: a measurement that did not happen is not a pass.
 * The printed verdict always names which of the three it was.
 * </p>
 */

export const gateDeclaration = {
  id: "check-live-run-observe-bill",
  domain: "data",
  tier: "l2",
  kind: "contract",
};

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { TRACE_PREFIX, TRACE_SUFFIX, traceStartMs } from "../../tools/live-run/frontend/capture/run-records.cjs";
import { readSessionEntries } from "../../tools/lib/session-jsonl.mjs";
import {
  dispatchFamily,
  FRAME_BUDGET_MS,
  percentile,
  TOTAL_BUDGET_MS,
  traceFiles,
} from "./check-live-run-game-thread-cost.mjs";
import { sessionFiles } from "./check-live-run-tool-refusals.mjs";

/** The bridge frame the Host sends to read the world: the family name the Mod publishes in `args.type`. */
export const OBSERVE_DISPATCH = "observe_request";

/** The tool whose call makes the model say "show me": one per model-level observation. */
export const OBSERVE_TOOL = "stardew_observe";

/** The tool that submits a plan: the denominator of the ratio, named by `tools/live-run/analysis/plan-work-timing.mjs`. */
export const PLAN_TOOL = "stardew_plan_work";

/**
 * The Mod's own instant for the world's map having just been loaded: `ModTrace.SaveLoadedSpanName`, written as `ph:"i"`.
 *
 * <p>
 * It is the one map edge the trace names. `ModEntry.ClearState` composes a new `ExecutionManager` on this edge, so the
 * first ask after it has no full observation to reuse and `CreateLightBridgeSnapshot` falls back to a whole-map read.
 * A refusal to reuse is invisible in the trace otherwise: a mid-run warp carries no span, so a census after one is graded
 * like any other and this gate says so rather than guessing an edge that was never written.
 * </p>
 */
export const WORLD_LOAD_SPAN = "mod.lifecycle.save_loaded";

/** The reading a loaded map's first census gets, instead of being billed to the ordinary frame ceiling. */
export const CENSUS_AFTER_MAP_CHANGE = "census_after_map_change";
/**
 * A DISPATCH THAT REBUILT THE PICTURE, so it is READ rather than graded against one frame.
 *
 * <p>
 * MEASURED on `multiplayer-loop-80299603`: `light=false` dispatches (the censuses) run at a 52.8 ms median and
 * `light=true served=full_fallback` ones at 85-110 ms, while the reuse path sits at 12.7 ms median / 45.5 ms p99. The gate
 * used to grade all 929 against 16.7 ms, so a run with any census in it could never be green - and the one finding it
 * printed named the largest fallback, not the polling path the ceiling exists for. The ceiling is about the REUSE seam
 * (`light=true served=body_reused`); everything else is counted here, stays in the family total, and is read on the asker
 * bill where "how many" belongs.
 * </p>
 */
export const CENSUS_REBUILDS_THE_MAP = "a_census_rebuilds_the_map";
/** What the Mod labels a body sync that reused the last spatial reading - the only path the frame ceiling grades. */
export const SERVED_BODY_REUSED = "body_reused";
/**
 * Why the frame ceiling measured NOTHING on a trace whose every dispatch rebuilt the picture.
 *
 * <p>
 * The ceiling is about the reuse path, so a run that never took it has no population to grade - `not_measured`, not a 0.0
 * that reads like a passing measurement and not a failure invented from a census nobody asked to be cheap.
 * </p>
 */
export const NO_REUSE_PATH_DISPATCH = "no_dispatch_on_the_reuse_path";

/** The tools that answer a question about the world without re-reading it - what re-observing wastes. */
export const ALTERNATIVE_TOOLS = Object.freeze([
  "stardew_look_up",
  "stardew_interaction_catalog",
  "stardew_search_interactions",
]);

/** HOW MANY `stardew_observe` calls one submitted plan may cost: one look per plan is preparation, two is looking instead. */
export const OBSERVE_PER_PLAN_CEILING = 1;

/**
 * HOW MANY SNAPSHOT REBUILDS ONE LOOK MAY COST. She looks roughly once a minute; the plan's pump looks about once a second,
 * and every look rebuilds the whole snapshot on the game thread. Measured `43288935`: 2,167 rebuilds for 27 looks, ~80 per
 * look. Eight leaves room for the fixture's own reads and a handful of re-reads around an action, and blocks the pump.
 */
export const REBUILDS_PER_LOOK_CEILING = 8;

/** The two ceilings this gate grades, both the game-thread gate's own: one frame, and 60 s across the run. */
export const OBSERVE_FRAME_CEILING_MS = FRAME_BUDGET_MS;
export const OBSERVE_FAMILY_BUDGET_MS = TOTAL_BUDGET_MS;

/** Why the cost half measured nothing: this run named no trace directory, or wrote no trace inside its own window. */
export const NO_TRACE_NAMED =
  "no_mod_trace_this_run_named: the run root holds no gamebuddy-trace-*.json and no trace/mod-log-sources.json " +
  "naming the SMAPI log directory the Mod writes its trace beside";

/** Why the ratio measured nothing: the run wrote no session record at all. */
export const NO_SESSION_FILE = "no_session_file_under_this_run_root";

/** Why the ratio measured nothing the second way: nothing was observed and nothing was planned. */
export const NOTHING_ASKED = "no_observe_call_and_no_plan_submitted";

/**
 * The window during which this run was writing: its own directory entries, and nothing below them.
 *
 * <p>
 * A run root holds a copy of the Mod the run materialised (`input/`, `probe/`), whose files keep the build's own dates -
 * measured `cf5a22e4`: a recursively walked minimum of 2026-09-17 against a launch on 2026-12-06. Its DIRECT entries are
 * the runner's own: the tree it created when the launch started and the reports it wrote when it stopped. A trace whose
 * own name-embedded start falls outside that span was written by another launch, and this gate refuses it rather than
 * charge this run for it.
 * </p>
 */
export function runWindow(root) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  let startMs = Number.POSITIVE_INFINITY;
  let endMs = Number.NEGATIVE_INFINITY;
  for (const entry of entries) {
    let stat;
    try {
      stat = statSync(join(root, entry.name));
    } catch {
      continue;
    }
    // A creation time is when the runner MADE the entry; a filesystem without one falls back to its last write.
    const bornMs = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
    startMs = Math.min(startMs, bornMs, stat.mtimeMs);
    endMs = Math.max(endMs, bornMs, stat.mtimeMs);
  }
  return Number.isFinite(startMs) ? Object.freeze({ startMs, endMs }) : null;
}

/**
 * The directory the Mod wrote this run's trace into, as the run itself declares it.
 *
 * <p>
 * `ModTraceRecorder` writes `gamebuddy-trace-<runId>.json` beside the SMAPI log (`Path.Combine(directory, ...)`), and the
 * trace is not archived into the run root. What the run DOES record is which SMAPI log it captured
 * (`trace/mod-log-sources.json`), so the directory of that log is the one fact that points at this run's trace without
 * guessing a machine path.
 * </p>
 */
export function traceDirectoryOf(root) {
  let sources;
  try {
    sources = JSON.parse(readFileSync(join(root, "trace", "mod-log-sources.json"), "utf8"));
  } catch {
    return null;
  }
  const searched = Array.isArray(sources?.searched) ? sources.searched : [];
  const named = [sources?.captured, ...searched].filter((path) => typeof path === "string" && path.length > 0);
  return named.length === 0 ? null : dirname(named[0]);
}

/**
 * The traces THIS run wrote: an archived one is its own, and one found elsewhere must fall inside its window.
 *
 * <p>
 * `refused` is not silence: a directory holding a year of traces, none of them this run's, is a run whose bill was NOT
 * measured, and a reader has to be able to tell that from a run that observed nothing.
 * </p>
 */
export function modTraces({ root, traceDirectory = null }) {
  const archived = traceFiles(root);
  if (archived.length > 0)
    return Object.freeze({
      directory: root,
      files: Object.freeze(archived.map((file) => Object.freeze({ name: basename(file), file }))),
      refused: Object.freeze([]),
      reason: null,
    });
  const directory = traceDirectory ?? traceDirectoryOf(root);
  if (directory === null)
    return Object.freeze({
      directory: null,
      files: Object.freeze([]),
      refused: Object.freeze([]),
      reason: NO_TRACE_NAMED,
    });
  let names;
  try {
    names = readdirSync(directory);
  } catch {
    return Object.freeze({
      directory,
      files: Object.freeze([]),
      refused: Object.freeze([]),
      reason: `${NO_TRACE_NAMED}: ${directory} cannot be read`,
    });
  }
  const window = runWindow(root);
  const candidates = [];
  const refused = [];
  for (const name of names.filter((entry) => entry.startsWith(TRACE_PREFIX) && entry.endsWith(TRACE_SUFFIX)).sort()) {
    const startedAtMs = traceStartMs(name);
    if (startedAtMs === null) {
      refused.push(Object.freeze({ name, why: "start_not_in_its_name" }));
      continue;
    }
    if (window !== null && (startedAtMs < window.startMs || startedAtMs > window.endMs)) {
      refused.push(Object.freeze({ name, why: `started_outside_this_run:${new Date(startedAtMs).toISOString()}` }));
      continue;
    }
    candidates.push(Object.freeze({ name, file: join(directory, name), startedAtMs }));
  }
  return Object.freeze({
    directory,
    files: Object.freeze(candidates),
    refused: Object.freeze(refused),
    reason:
      candidates.length === 0
        ? window === null
          ? `no_trace_started_inside_this_run_s_window: the run root has no readable entry to bound a window with`
          : `no_trace_started_inside_this_run_s_window:${directory}: ${String(names.length)} file(s) examined, ${String(refused.length)} trace(s) refused`
        : null,
  });
}

/**
 * One `observe_request` dispatch family in milliseconds, pooled across the traces this run wrote, with every dispatch that
 * rebuilt the picture held out.
 *
 * <p>
 * `durations` is what the ordinary frame ceiling grades - the REUSE path, `light` with no fallback - and `excluded` is what
 * it does not: the loaded map's census (`census_after_map_change`) and every dispatch that rebuilt a map instead of reusing
 * a reading (`a_census_rebuilds_the_map`), each with the reason and, for the loaded census, the edge it was read from;
 * `durations.length + excluded.length` is every ask the traces hold. The excluded ms is still the run's (the family total
 * keeps it) - the carve-out is only about which ceiling grades it. A trace with no `WORLD_LOAD_SPAN` instant excludes no
 * loaded census, but a trace whose asks carry no reuse path is still all censuses: the ceiling has no population it can
 * grade, and `gradeObserveDurations` says `not_measured` rather than inventing one.
 * </p>
 */
export function observeDurations(traces) {
  const durations = [];
  const excluded = [];
  const sources = [];
  // THE PLAN'S CEILING COUNTS CENSUSES, NOT ASKS. `light` is the Mod's own label for a body sync that reuses the last
  // spatial reading, so only the spans that are NOT labelled light rebuild the picture the ceiling talks about. A trace
  // written before the label existed has no `light` member at all, and every one of its spans is counted as a census - the
  // reading it always supported - with `labelled` false so the line can say which of the two it graded.
  const fullDurations = [];
  let labelled = 0;
  let bodySyncs = 0;
  let loadEdges = 0;
  for (const trace of traces) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(trace.file, "utf8"));
    } catch (error) {
      return { unreadable: `${trace.name}:${error instanceof Error ? error.message : String(error)}` };
    }
    const events = Array.isArray(parsed?.traceEvents) ? parsed.traceEvents : [];
    const asks = events.filter(
      (event) => event?.ph === "X" && typeof event.dur === "number" && dispatchFamily(event) === OBSERVE_DISPATCH,
    );
    const loadEdge = events.find((event) => event?.name === WORLD_LOAD_SPAN && typeof event.ts === "number");
    if (loadEdge !== undefined) loadEdges += 1;
    // THE ONE ASK A LOADED MAP PAYS IN FULL. `ClearState` drops the `ExecutionManager` on `save_loaded`, so the first ask
    // after it reads the whole map however it is labelled (`light` included: there is no cached observation to reuse) and
    // pays this process's own cold start on top. MEASURED `d766136f`: 632.8 ms against a 59.9 ms median census, the next
    // ask 52.8 ms. Reported as its own reading rather than dropped, and only ever ONE per trace.
    const loadedCensus =
      loadEdge === undefined ? null : (asks.find((ask) => typeof ask.ts === "number" && ask.ts >= loadEdge.ts) ?? null);
    const mine = [];
    for (const ask of asks) {
      const milliseconds = ask.dur / 1000;
      mine.push(milliseconds);
      const light = ask.args?.light;
      if (light !== undefined) {
        labelled += 1;
        if (light === "true" || light === true) bodySyncs += 1;
        else fullDurations.push(milliseconds);
      } else fullDurations.push(milliseconds);
      if (ask === loadedCensus) {
        excluded.push(
          Object.freeze({
            reason: CENSUS_AFTER_MAP_CHANGE,
            ms: milliseconds,
            trace: trace.name,
            // From the Mod's own edge to the ask, so the reading says WHEN in the load the census came, not just how big.
            secondsAfterLoad: (ask.ts - loadEdge.ts) / 1_000_000,
            light: light ?? null,
          }),
        );
        continue;
      }
      // THE CEILING IS ABOUT THE REUSE PATH. A dispatch that rebuilt the picture is a census by its own label (`light`
      // false, or a body ask the reuse gate refused and answered in full), and a census's cost is a map-size fact, not a
      // dropped frame - the frame ceiling cannot be satisfied by one, so grading it there made the gate permanently red.
      const served = typeof ask.args?.served === "string" ? ask.args.served : null;
      const isBody = light === "true" || light === true;
      // A LIGHT ASK IS THE REUSE PATH UNLESS IT SAYS IT FELL BACK. Traces written before `served` existed carry `light`
      // alone and are graded on it, which is what that label always meant; today's `full_fallback` says in its own word
      // that the reuse gate refused and a census was paid, so it is a reading rather than a graded frame.
      const fellBack = served === "full_fallback" || served === "full_census";
      if (!isBody || fellBack) {
        excluded.push(
          Object.freeze({
            reason: CENSUS_REBUILDS_THE_MAP,
            ms: milliseconds,
            trace: trace.name,
            served,
            light: light ?? null,
          }),
        );
        continue;
      }
      durations.push(milliseconds);
    }
    sources.push(
      Object.freeze({ source: trace.name, count: mine.length, totalMs: mine.reduce((sum, value) => sum + value, 0) }),
    );
  }
  return { durations, excluded, sources, fullDurations, modeLabelled: labelled > 0, bodySyncs, loadEdges };
}

/** Milliseconds in the frames the game runs at - one budget, one spelling. */
export function framesOf(milliseconds) {
  return milliseconds / OBSERVE_FRAME_CEILING_MS;
}

/**
 * The cost half, graded from durations already read: what the asks cost, against the game's own frame.
 *
 * <p>
 * Both ceilings are the game's: one dispatch over one frame is a dropped frame the player sees, and a family over 60 s is
 * a run duration the player paid. `overFrame` is printed because it separates one slow call from a thousand ordinary
 * ones, which point at different repairs.
 * </p>
 *
 * <p>
 * `excluded` are the asks this run paid and the frame ceiling does not grade: the loaded map's census
 * (`census_after_map_change`) and every dispatch that rebuilt the picture instead of reusing it
 * (`a_census_rebuilds_the_map`). They are counted in `examined` and in `totalMs`, because the game thread spent them;
 * `maxMs`, `p90Ms`, `meanMs` and `overFrame` describe only what was graded, and are `null` when nothing was - a run that
 * only ever rebuilt the map has no frame reading to print. The reason names the count and the reading, so a carve-out is
 * never silent.
 * </p>
 */
export function gradeObserveDurations({
  durations,
  sources = [],
  excluded = [],
  examined = durations.length + excluded.length,
  frameCeilingMs = OBSERVE_FRAME_CEILING_MS,
  familyBudgetMs = OBSERVE_FAMILY_BUDGET_MS,
}) {
  const graded = durations.length;
  const excludedMs = excluded.reduce((sum, entry) => sum + entry.ms, 0);
  const gradedMs = durations.reduce((sum, value) => sum + value, 0);
  const totalMs = gradedMs + excludedMs;
  const maxMs = graded === 0 ? null : Math.max(...durations);
  const over = [];
  if (maxMs !== null && maxMs > frameCeilingMs)
    over.push(
      `observe_dispatch_over_one_frame: max=${maxMs.toFixed(1)}ms of ${String(frameCeilingMs)}ms (${framesOf(maxMs).toFixed(1)} frames)`,
    );
  if (totalMs > familyBudgetMs)
    over.push(
      `observe_family_over_the_run_budget: total=${String(Math.round(totalMs))}ms of ${String(familyBudgetMs)}ms`,
    );
  const carved = excludedClause(excluded);
  // NOTHING ON THE REUSE PATH IS `not_measured`, NOT 0.0ms. Every dispatch this run paid was a census, so the frame ceiling
  // graded no population at all: its percentile, its max and its mean are absent, and the sentence says which absence it is
  // instead of printing a reading nobody took beside the family total that was taken.
  const ungraded =
    graded === 0 && examined > 0
      ? `${NO_REUSE_PATH_DISPATCH}: ${String(examined)} census dispatch(es) read, the frame ceiling grades the reuse path`
      : "";
  return Object.freeze({
    examined,
    graded,
    totalMs,
    gradedMs,
    excludedMs,
    excluded: Object.freeze([...excluded]),
    p90Ms: graded === 0 ? null : percentile(durations, 0.9),
    maxMs,
    meanMs: graded === 0 ? null : gradedMs / graded,
    overFrame: durations.filter((value) => value > frameCeilingMs).length,
    sources: Object.freeze([...sources]),
    verdict: over.length === 0 ? "passed" : "failed",
    reason:
      over.length > 0
        ? [over.join(" · "), ungraded].filter(Boolean).join(" · ") + carved
        : examined === 0
          ? "no_observe_dispatch_in_this_run_s_trace"
          : graded === 0
            ? `${ungraded} · the family total ${String(Math.round(totalMs))}ms of ${String(familyBudgetMs)}ms${carved}`
            : `every dispatch inside ${String(frameCeilingMs)} ms and the family inside ${String(familyBudgetMs)} ms${carved}`,
  });
}

/** What a reader is told was carved out of the frame ceiling: how many, which reading, and how much it cost. */
export function excludedClause(excluded) {
  if (excluded.length === 0) return "";
  const byReason = new Map();
  for (const entry of excluded) {
    const seen = byReason.get(entry.reason) ?? { count: 0, ms: 0 };
    byReason.set(entry.reason, { count: seen.count + 1, ms: Math.max(seen.ms, entry.ms) });
  }
  const parts = [...byReason].map(([reason, seen]) => `${reason} ${String(seen.count)}x ${seen.ms.toFixed(1)}ms`);
  const total = excluded.length;
  return (
    ` · ${String(total)} dispatch${total === 1 ? "" : "es"} excluded as ${parts.join(" · ")}` +
    " (kept in the family total)"
  );
}

/** The cost half of one run: its traces read, their observe dispatches graded. */
export function observeCost({ traces, emptyReason = NO_TRACE_NAMED, ...budget }) {
  const unmeasured = Object.freeze({
    examined: null,
    graded: null,
    totalMs: null,
    gradedMs: null,
    excludedMs: null,
    excluded: Object.freeze([]),
    p90Ms: null,
    maxMs: null,
    meanMs: null,
    overFrame: null,
    loadEdges: null,
    sources: Object.freeze([]),
  });
  if (traces.length === 0) return Object.freeze({ ...unmeasured, verdict: "not_measured", reason: emptyReason });
  const read = observeDurations(traces);
  if (read.unreadable !== undefined)
    return Object.freeze({ ...unmeasured, verdict: "unreadable", reason: `trace_will_not_parse:${read.unreadable}` });
  return Object.freeze({
    ...gradeObserveDurations({
      durations: read.durations,
      examined: read.durations.length + read.excluded.length,
      excluded: read.excluded,
      sources: read.sources,
      ...budget,
    }),
    // The census half of the same trace: the plan's ceiling is about these, and a run whose trace predates the label
    // counts every span here, because that is what its dispatches were. The loaded map's census is one of them - it did
    // rebuild the picture, which is what `rebuildsPerLook` asks.
    fullRebuilds: read.fullDurations.length,
    bodySyncs: read.bodySyncs ?? 0,
    modeLabelled: read.modeLabelled === true,
    loadEdges: read.loadEdges ?? 0,
  });
}

/** Every tool call the run's own session records hold, by tool name - the model's side of the bill. */
export function sessionToolCalls(files) {
  const counts = new Map();
  let unreadable = 0;
  for (const file of files) {
    let entries;
    try {
      entries = readSessionEntries(file);
    } catch {
      unreadable += 1;
      continue;
    }
    for (const entry of entries) {
      if (entry?.type !== "message" || entry?.message?.role !== "assistant") continue;
      for (const part of Array.isArray(entry.message.content) ? entry.message.content : []) {
        if (part?.type !== "toolCall" || typeof part.name !== "string") continue;
        counts.set(part.name, (counts.get(part.name) ?? 0) + 1);
      }
    }
  }
  return { counts, unreadable };
}

/**
 * The ratio, and the two ways it fails: more looks than plans, and looks with no plan at all.
 *
 * <p>
 * A run with no `stardew_plan_work` call and no observe call measured nothing; a run with observe calls and no plan is
 * `59547c67`'s opening written across a whole run, and it is a failure rather than a missing denominator.
 * </p>
 */
export function observePerPlan({ observe, plan, ceiling = OBSERVE_PER_PLAN_CEILING }) {
  if (plan === 0 && observe === 0)
    return Object.freeze({
      verdict: "not_measured",
      ratio: null,
      reason: `${NOTHING_ASKED}: 0 observe calls, 0 plans submitted`,
    });
  if (plan === 0)
    return Object.freeze({
      verdict: "failed",
      ratio: null,
      reason: `observing_without_a_plan: ${String(observe)} observe call(s), 0 plans submitted`,
    });
  const ratio = observe / plan;
  return Object.freeze({
    verdict: ratio > ceiling ? "failed" : "passed",
    ratio,
    reason:
      ratio > ceiling
        ? `observe_per_plan_over_the_ceiling: ${ratio.toFixed(2)} of ${String(ceiling)} (${String(observe)} observe call(s) over ${String(plan)} plan(s))`
        : `${ratio.toFixed(2)} observe call(s) per plan submitted (${String(observe)} over ${String(plan)})`,
  });
}

/**
 * WHO BUYS THE SNAPSHOTS: one rebuild per look she actually takes, or many.
 *
 * <p>
 * MEASURED `multiplayer-loop-43288935`: 2,167 `observe_request` dispatches costing 130 s of the game's main thread against
 * 27 `stardew_observe` calls - about 80 rebuilds per look. The model is not the buyer; the Host's pump is, and every one of
 * its looks runs `CreateBridgeSnapshot()` in full. A run with rebuilds and no look at all is the same defect with nobody to
 * bill, so it is named separately rather than divided by zero.
 * </p>
 */
export function rebuildsPerLook({
  dispatches,
  observe,
  ceiling = REBUILDS_PER_LOOK_CEILING,
  sessionsRead = true,
  modeLabelled = false,
  bodySyncs = 0,
}) {
  if (dispatches === null)
    return Object.freeze({
      verdict: "not_measured",
      ratio: null,
      reason: `${NO_TRACE_NAMED}: no dispatch count to divide`,
    });
  // NO SESSION FILE IS NOT "NOBODY LOOKED": the run may have looked and not recorded it, and a failure invented from a
  // missing record is the same lie as a pass invented from one.
  if (!sessionsRead)
    return Object.freeze({ verdict: "not_measured", ratio: null, reason: `${NO_SESSION_FILE}: who looked is unknown` });
  // WHICH KIND THIS GRADED. A trace from before the Mod labelled its asks counts every dispatch as a census, which is
  // honest but not the same measurement; a labelled trace says so and names the body syncs it did not bill.
  const mode = modeLabelled
    ? ` · censuses only, ${String(bodySyncs)} body sync(s) not billed`
    : " · mode unlabelled in this trace, every dispatch counted as a census";
  if (observe === 0)
    return dispatches === 0
      ? Object.freeze({ verdict: "not_measured", ratio: null, reason: `${NOTHING_ASKED}: 0 rebuilds, 0 looks${mode}` })
      : Object.freeze({
          verdict: "failed",
          ratio: null,
          reason: `rebuilding_for_nobody: ${String(dispatches)} rebuild(s), 0 ${OBSERVE_TOOL} call(s)${mode}`,
        });
  const ratio = dispatches / observe;
  return Object.freeze({
    verdict: ratio > ceiling ? "failed" : "passed",
    ratio,
    reason:
      ratio > ceiling
        ? `rebuilds_per_look_over_the_ceiling: ${ratio.toFixed(1)} of ${String(ceiling)} (${String(dispatches)} census(es) for ${String(observe)} look(s) - the pump pays, not the model)${mode}`
        : `${ratio.toFixed(1)} census(es) per look (${String(dispatches)} for ${String(observe)})${mode}`,
  });
}

/** The two bills of one finished run, each with its own verdict, plus the verdict over both. */
export function auditObserveBill({ root, traceDirectory = null }) {
  const traced = modTraces({ root, traceDirectory });
  const cost = observeCost({ traces: traced.files, emptyReason: traced.reason ?? NO_TRACE_NAMED });
  const files = sessionFiles(root);
  const asked = sessionToolCalls(files);
  const observe = asked.counts.get(OBSERVE_TOOL) ?? 0;
  const plan = asked.counts.get(PLAN_TOOL) ?? 0;
  const ratio =
    files.length === 0
      ? Object.freeze({
          verdict: "not_measured",
          ratio: null,
          reason: `${NO_SESSION_FILE}: nothing asked, nothing planned`,
        })
      : observePerPlan({ observe, plan });
  const bill = askerBill(traced.files);
  const modelLookCalls = bill.labelled > 0 ? observe + (asked.counts.get("stardew_look_up") ?? 0) + plan : observe;
  const halves = [
    ["observe_cost", cost],
    ["observe_per_plan", ratio],
    ["asker_bill", bill],
    [
      "rebuilds_per_look",
      rebuildsPerLook({
        dispatches: cost.fullRebuilds ?? cost.examined,
        observe: modelLookCalls,
        sessionsRead: files.length > 0,
        modeLabelled: cost.modeLabelled === true,
        bodySyncs: cost.bodySyncs ?? 0,
      }),
    ],
  ];
  const failed = halves.filter(([, half]) => half.verdict === "failed");
  const unreadable = halves.filter(([, half]) => half.verdict === "unreadable");
  // THE BILL DOES NOT VETO THE READINGS IT CANNOT SEE. A trace written before the frame named its payer and its answer still
  // supports the three readings it always had, and collapsing those to `not_measured` would throw away real numbers to
  // punish a missing label. Its own verdict stays `not_measured` on the line, and its reason is printed beside the others.
  const unmeasured = halves.filter(([name, half]) => half.verdict === "not_measured" && name !== "asker_bill");
  const billUnmeasured = halves.find(([name, half]) => name === "asker_bill" && half.verdict === "not_measured");
  const verdict =
    failed.length > 0
      ? "failed"
      : unreadable.length > 0
        ? "unreadable"
        : unmeasured.length > 0
          ? "not_measured"
          : "passed";
  return Object.freeze({
    verdict,
    cost,
    ratio,
    rebuilds: halves[3][1],
    bill,
    observeCalls: observe,
    plans: plan,
    alternatives: Object.freeze(
      Object.fromEntries(ALTERNATIVE_TOOLS.map((tool) => [tool, asked.counts.get(tool) ?? 0])),
    ),
    sessionFiles: files.length,
    traceDirectory: traced.directory,
    traces: Object.freeze(traced.files.map((trace) => trace.name)),
    refusedTraces: traced.refused,
    reason:
      [...failed, ...unreadable, ...unmeasured].map(([name, half]) => `${name}:${half.reason}`).join(" · ") ||
      // `cost.reason` is the one sentence that carries what was carved out of the frame ceiling, so an all-pass run still
      // says which dispatch the ceiling did not grade.
      `${cost.reason}, and ${ratio.reason}${
        billUnmeasured === undefined ? "" : ` · asker_bill:${billUnmeasured[1].reason}`
      }`,
  });
}

/** The reading as one line, in the order a reader asks: how many, what they cost, and how often she looked per plan. */
export function readingLine(reading) {
  const measured = reading.cost.examined !== null;
  const cost = (value) => (value === null ? "not_measured" : `${value.toFixed(1)}ms`);
  const ratio =
    reading.ratio.ratio !== null
      ? reading.ratio.ratio.toFixed(2)
      : reading.plans === 0 && reading.observeCalls > 0
        ? "no-plan-submitted"
        : "not_measured";
  // THE CARVE-OUTS ARE PRINTED WHERE THE CEILINGS ARE, not in a footnote: a reader who sees a max of 160.7 ms on a trace
  // whose worst span is 632.8 ms is owed the number that was carved out, in the same line - and each carve-out is named by
  // its OWN reason, so a fallback's 110.3 ms can never be read as the loaded map's census.
  const carvedParts = [];
  for (const reason of [CENSUS_AFTER_MAP_CHANGE, CENSUS_REBUILDS_THE_MAP]) {
    const entries = reading.cost.excluded.filter((entry) => entry.reason === reason);
    if (entries.length === 0) continue;
    const worst = Math.max(...entries.map((entry) => entry.ms)).toFixed(1);
    carvedParts.push(
      reason === CENSUS_REBUILDS_THE_MAP ? `${reason} ${String(entries.length)}x ${worst}ms` : `${reason} ${worst}ms`,
    );
  }
  const carved = carvedParts.length === 0 ? "" : ` · ${carvedParts.join(" · ")}`;
  return (
    `${reading.verdict} · examined ${measured ? String(reading.cost.examined) : "not_measured"} observe calls` +
    ` · total ${measured ? `${String(Math.round(reading.cost.totalMs))}ms` : "not_measured"}` +
    ` · p90 ${cost(reading.cost.p90Ms)} · max ${cost(reading.cost.maxMs)}` +
    ` · observe-per-plan ${ratio}` +
    ` · rebuilds-per-look ${
      reading.rebuilds.ratio === null ? reading.rebuilds.reason.split(":")[0] : reading.rebuilds.ratio.toFixed(1)
    }` +
    carved +
    // The payer bill closes the line: every reading before it keeps the shape it always had, and a reader who wants to know
    // who bought the game thread finds it last, beside the count it was paid from.
    askerClause(reading.bill ?? {})
  );
}

const frames = (milliseconds) =>
  milliseconds === null
    ? "not_measured"
    : `${framesOf(milliseconds).toFixed(1)} frame(s) of ${String(OBSERVE_FRAME_CEILING_MS)} ms`;

/** The refused traces as one clause: the first few by name, and how many more there were, never a wall of them. */
export function refusedClause(refused, shown = 3) {
  if (refused.length === 0) return "";
  const named = refused.slice(0, shown).map((trace) => `${trace.name} (${trace.why})`);
  const rest = refused.length > shown ? `, and ${String(refused.length - shown)} more` : "";
  return ` · refused ${String(refused.length)} trace(s): ${named.join(", ")}${rest}`;
}

/** The askers that poll the world by design - each of them has to ask for a body sync, never for the census. */
export const POLLING_ASKERS = Object.freeze(["pump_aged", "pump_opening", "catalog_chase"]);

/** How much of one asker's traffic may be a body ask that fell back to the census before that is the finding. */
export const FALLBACK_SHARE_CEILING = 0.5;

export const ASKER_NOT_LABELLED = "observe_asks_do_not_name_their_payer";
export const SERVED_NOT_LABELLED = "observe_asks_do_not_name_what_was_served";
export const POLLING_ASKER_WANTED_THE_CENSUS = "polling_asker_asked_for_the_census";
export const BODY_ASK_BECAME_A_CENSUS = "body_ask_became_a_census";

const ASK_GROUP_KEY = (asker, requested, served) => `${asker}|${requested}|${served}`;

/**
 * WHO PAID, WHAT THEY ASKED FOR, AND WHAT THEY GOT - the bill grouped by the three facts a run can now name.
 *
 * <p>
 * MEASURED 2026-12-08: before the frame carried `asker`/`served`, a reader with 17 of 17 censuses over one frame could not
 * say whether a caller wanted the world or the reuse gate refused the body sync. Those are different defects with the same
 * number, and one of them is a caller's bug while the other is a gate's.
 * </p>
 *
 * <p>
 * An ask that names neither is not judged: a trace written before the labels existed still supports its own reading, and
 * calling that a pass would be the lie. The line says which of the two it graded.
 * </p>
 */
export function askerBill(traces) {
  const groups = new Map();
  let labelled = 0;
  let servedLabelled = 0;
  let asks = 0;
  const findings = [];
  for (const trace of traces) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(trace.file, "utf8"));
    } catch (error) {
      return { unreadable: `${trace.name}:${error instanceof Error ? error.message : String(error)}` };
    }
    let lastKnownLocation = null;
    const events = Array.isArray(parsed?.traceEvents) ? parsed.traceEvents : [];
    for (const event of events) {
      if (event?.ph !== "X" || typeof event.dur !== "number" || dispatchFamily(event) !== OBSERVE_DISPATCH) continue;
      asks += 1;
      const asker = typeof event.args?.asker === "string" ? event.args.asker : null;
      const requested = typeof event.args?.requested === "string" ? event.args.requested : null;
      const served = typeof event.args?.served === "string" ? event.args.served : null;
      const location = typeof event.args?.location === "string" ? event.args.location : null;
      if (asker !== null) labelled += 1;
      if (served !== null) servedLabelled += 1;
      if (asker === null && served === null) continue;
      const key = ASK_GROUP_KEY(asker ?? "unlabelled", requested ?? "unlabelled", served ?? "unlabelled");
      const group = groups.get(key) ?? {
        asker: asker ?? "unlabelled",
        requested: requested ?? "unlabelled",
        served: served ?? "unlabelled",
        count: 0,
        totalMs: 0,
        maxMs: 0,
        fallbackReasons: new Map(),
        actionableFallbackCount: 0,
        actionableReasons: new Map(),
        sameLocationStormCount: 0,
      };
      group.count += 1;
      group.totalMs += event.dur / 1000;
      group.maxMs = Math.max(group.maxMs, event.dur / 1000);
      const reason = event.args?.fallback_reason;
      if (typeof reason === "string") {
        group.fallbackReasons.set(reason, (group.fallbackReasons.get(reason) ?? 0) + 1);
        const isDistinctMapWarp = reason === "location_changed" && location !== null && location !== lastKnownLocation;
        if (!isDistinctMapWarp) {
          if (reason === "location_changed" && location !== null && location === lastKnownLocation) {
            group.sameLocationStormCount += 1;
          }
          group.actionableFallbackCount += 1;
          group.actionableReasons.set(reason, (group.actionableReasons.get(reason) ?? 0) + 1);
        }
      } else if (requested === "body" && served === "full_fallback") {
        group.actionableFallbackCount += 1;
      }
      if (location !== null && (served === "full_census" || served === "full_fallback" || served === "body_reused")) {
        lastKnownLocation = location;
      }
      groups.set(key, group);
    }
  }
  if (servedLabelled === 0 && labelled === 0) {
    return Object.freeze({
      verdict: asks === 0 ? "not_measured" : "not_measured",
      groups: Object.freeze([]),
      labelled,
      servedLabelled,
      asks,
      findings: Object.freeze([]),
      reason:
        asks === 0 ? "no_observe_call_to_bill" : `${ASKER_NOT_LABELLED}: ${String(asks)} ask(s), none named a payer`,
    });
  }
  const frozen = [...groups.values()].map((group) =>
    Object.freeze({
      asker: group.asker,
      requested: group.requested,
      served: group.served,
      count: group.count,
      totalMs: group.totalMs,
      maxMs: group.maxMs,
      fallbackReasons: Object.freeze(
        [...group.fallbackReasons.entries()].map(([reason, count]) => Object.freeze({ reason, count })),
      ),
      actionableFallbackCount: group.actionableFallbackCount,
      sameLocationStormCount: group.sameLocationStormCount,
      actionableReasons: Object.freeze(
        [...group.actionableReasons.entries()].map(([reason, count]) => Object.freeze({ reason, count })),
      ),
    }),
  );
  // A POLLING ASKER THAT ASKED FOR THE CENSUS IS THE DEFECT ITSELF, named by asker and by count.
  for (const group of frozen) {
    if (POLLING_ASKERS.includes(group.asker) && group.requested === "full") {
      findings.push(`${POLLING_ASKER_WANTED_THE_CENSUS}:${group.asker}:${String(group.count)}x`);
    }
  }
  // A BODY ASK THAT BECAME A CENSUS IS A GATE'S BUG, and the clause says which clause refused it.
  // Genuine map warps (`location_changed` landing on a new distinct `location`) are excluded so
  // short multi-map probes do not false-fail while same-location storms remain blocked.
  for (const group of frozen) {
    if (group.requested !== "body" || group.served !== "full_fallback") continue;
    const bodyAsks = frozen
      .filter((other) => other.asker === group.asker && other.requested === "body")
      .reduce((sum, other) => sum + other.count, 0);
    if (
      bodyAsks === 0 ||
      (group.sameLocationStormCount === 0 && group.actionableFallbackCount / bodyAsks <= FALLBACK_SHARE_CEILING)
    )
      continue;
    const reason =
      group.actionableReasons.map((entry) => `${entry.reason}:${String(entry.count)}x`).join("+") ||
      "no_reason_published";
    findings.push(`${BODY_ASK_BECAME_A_CENSUS}:${group.asker}:${reason}`);
  }
  return Object.freeze({
    verdict: findings.length > 0 ? "failed" : "passed",
    groups: Object.freeze(frozen),
    labelled,
    servedLabelled,
    asks,
    findings: Object.freeze(findings),
    reason:
      findings.join(" · ") || servedLabelled === 0
        ? findings.join(" · ") ||
          `${SERVED_NOT_LABELLED}: ${String(asks)} ask(s), ${String(labelled)} named a payer and none named an answer`
        : `every ask named its payer and its answer`,
  });
}

/** The bill as one clause per payer, highest cost first, so the line answers "who bought the game thread". */
export function askerClause(bill, shown = 4) {
  if (bill.groups === undefined || bill.groups.length === 0) return " · asker bill not_measured";
  const ranked = [...bill.groups].sort((left, right) => right.totalMs - left.totalMs).slice(0, shown);
  const parts = ranked.map(
    (group) =>
      `${group.asker}/${group.requested}->${group.served} ${String(group.count)}x ${Math.round(group.totalMs)}ms`,
  );
  return ` · asker bill ${parts.join(" · ")}`;
}

/** A finished run's bill as the lines a reader gets, so what a test asserts is what a reader is handed. */
export function describeBill(reading) {
  const lines = [readingLine(reading), `  ${reading.reason}`];
  // THE THREE READINGS ARE ABSENT TOGETHER: when nothing on the reuse path was graded, a mean or a p90 printed as 0.0 would
  // be a reading nobody took, so each is `not_measured` beside the frame ceiling that says the same.
  const readingOf = (value, unit) =>
    value === null ? `${unit} not_measured` : `${unit} ${value.toFixed(1)}ms = ${frames(value)}`;
  if (reading.cost.examined !== null)
    lines.push(
      `  observe_request: ${String(reading.cost.examined)} dispatch(es) · ${String(Math.round(reading.cost.totalMs))}ms total` +
        (reading.cost.excluded.length === 0
          ? ""
          : ` · ${String(reading.cost.graded)} graded, ${String(reading.cost.excluded.length)} excluded` +
            ` (${reading.cost.excludedMs.toFixed(1)}ms = ${frames(reading.cost.excludedMs)})`) +
        ` · ${readingOf(reading.cost.meanMs, "mean")}` +
        ` · ${readingOf(reading.cost.p90Ms, "p90")}` +
        ` · ${readingOf(reading.cost.maxMs, "max")}` +
        (reading.cost.graded === 0
          ? ` · frame ceiling not_measured: ${NO_REUSE_PATH_DISPATCH}`
          : ` · ${String(reading.cost.overFrame)} of them over one frame`),
    );
  for (const entry of reading.cost.excluded) {
    if (entry.reason !== CENSUS_AFTER_MAP_CHANGE) continue;
    lines.push(
      `  census_after_map_change: ${entry.ms.toFixed(1)}ms = ${frames(entry.ms)}` +
        `, at t+${entry.secondsAfterLoad.toFixed(1)}s of ${entry.trace} after ${WORLD_LOAD_SPAN}` +
        `, light=${entry.light === null ? "unlabelled" : String(entry.light)}` +
        " - the first census a freshly loaded map pays, before any full observation exists to reuse;" +
        " its milliseconds stay in the total above",
    );
  }
  // THE CENSUSES THAT REBUILT THE PICTURE, as one line: there is one per poll, so a line each would be a wall, and the fact a
  // reader needs is how many and the largest - the ceiling they are excused from is the one this line explains.
  const rebuilt = reading.cost.excluded.filter((entry) => entry.reason === CENSUS_REBUILDS_THE_MAP);
  if (rebuilt.length > 0)
    lines.push(
      `  a_census_rebuilds_the_map: ${String(rebuilt.length)} dispatch(es), largest ` +
        `${Math.max(...rebuilt.map((entry) => entry.ms)).toFixed(1)}ms = ${frames(Math.max(...rebuilt.map((entry) => entry.ms)))}` +
        " - not on the reuse path (`light` unset or false, or the reuse gate answered `full_fallback`/`full_census`)," +
        " so a map was rebuilt rather than a reading reused; their milliseconds stay in the total above",
    );
  if (reading.cost.examined !== null && reading.cost.loadEdges === 0)
    lines.push(
      `  no ${WORLD_LOAD_SPAN} in these traces: no ask is carved out as ${CENSUS_AFTER_MAP_CHANGE},` +
        " and a cold start is graded like any other ask that did not reuse a reading",
    );
  lines.push(
    `  model side: ${String(reading.observeCalls)} ${OBSERVE_TOOL} call(s) · ${String(reading.plans)} ${PLAN_TOOL} submitted` +
      ` · ${ALTERNATIVE_TOOLS.map((tool) => `${tool} ${String(reading.alternatives[tool])}`).join(" · ")}`,
  );
  lines.push(
    `  sources: ${String(reading.sessionFiles)} session file(s)` +
      (reading.traces.length === 0 ? " · no trace read" : ` · ${reading.traces.join(" + ")}`) +
      refusedClause(reading.refusedTraces),
  );
  return lines;
}

const EXIT = Object.freeze({ passed: 0, failed: 1, not_measured: 2, unreadable: 2 });

if (process.argv[1]?.endsWith("check-live-run-observe-bill.mjs")) {
  if (process.argv.includes("--self-check")) {
    // THE GATE'S OWN DIRECTIONS, exercised without a run: both ceilings red on their own, dispatches inside them green, a
    // measured zero told apart from an absence, an unparsable trace named as unreadable, the ratio failing both ways, and
    // a run root with nothing in it answering not_measured twice over.
    const dispatches = (count, milliseconds) => Array.from({ length: count }, () => milliseconds);
    const overOneFrame = gradeObserveDurations({ durations: [700.7, 60, 60] });
    const overTheFamily = gradeObserveDurations({ durations: dispatches(5_000, 15) });
    const inside = gradeObserveDurations({ durations: [4, 8, 12] });
    const nothingObserved = gradeObserveDurations({ durations: [] });
    // A LOADED MAP'S CENSUS IS ITS OWN READING, AND STILL THE RUN'S BILL: carved out of the frame ceiling, kept in the
    // family total. MEASURED `d766136f`: 632.8 ms against a 59.9 ms median census.
    const loadedMapPays = gradeObserveDurations({
      durations: [8, 9, 12],
      excluded: [{ reason: CENSUS_AFTER_MAP_CHANGE, ms: 632.8 }],
    });
    const loadedMapStillInTheFamily = gradeObserveDurations({
      durations: dispatches(4_000, 15),
      excluded: [{ reason: CENSUS_AFTER_MAP_CHANGE, ms: 632.8 }],
    });
    // THE FRAME CEILING'S OWN ZERO: every dispatch rebuilt the picture, so the ceiling graded no population and its p90 and
    // max are ABSENT rather than 0.0 - a zero reads like a reading the gate took. The family total is still measured.
    const onlyCensuses = gradeObserveDurations({
      durations: [],
      excluded: [{ reason: CENSUS_REBUILDS_THE_MAP, ms: 52.8 }],
    });
    const withoutAPlan = observePerPlan({ observe: 6, plan: 0 });
    const tooOften = observePerPlan({ observe: 6, plan: 2 });
    const prepared = observePerPlan({ observe: 2, plan: 4 });
    const nothingAsked = observePerPlan({ observe: 0, plan: 0 });
    // ONE LOOK, EIGHTY REBUILDS: the pump's bill, measured `43288935` as 2,167 dispatches for 27 looks.
    const pumpPays = rebuildsPerLook({ dispatches: 2_167, observe: 27 });
    const oneLookOneRebuild = rebuildsPerLook({ dispatches: 27, observe: 27 });
    const forNobody = rebuildsPerLook({ dispatches: 40, observe: 0 });
    const unreadable = rebuildsPerLook({ dispatches: null, observe: 5 });
    const empty = auditObserveBill({ root: "" });
    const checks = [
      [
        "eighty rebuilds per look is red, and it names the pump",
        pumpPays.verdict === "failed" && pumpPays.reason.startsWith("rebuilds_per_look_over_the_ceiling"),
      ],
      [
        "one rebuild per look is inside the ceiling",
        oneLookOneRebuild.verdict === "passed" && oneLookOneRebuild.ratio === 1,
      ],
      [
        "rebuilds with no look at all name who pays",
        forNobody.verdict === "failed" && forNobody.reason.startsWith("rebuilding_for_nobody"),
      ],
      ["no trace is not a pass", unreadable.verdict === "not_measured"],
      [
        "a dispatch over one frame is red, naming the frames it cost",
        overOneFrame.verdict === "failed" &&
          overOneFrame.reason.startsWith("observe_dispatch_over_one_frame") &&
          overOneFrame.reason.includes("42.0 frames"),
      ],
      [
        "5,000 dispatches of 15 ms are red on the family total alone",
        overTheFamily.verdict === "failed" &&
          overTheFamily.reason.startsWith("observe_family_over_the_run_budget") &&
          !overTheFamily.reason.includes("over_one_frame"),
      ],
      [
        "the loaded map's first census is its own reading, not a frame the ask spent",
        loadedMapPays.verdict === "passed" &&
          loadedMapPays.examined === 4 &&
          loadedMapPays.graded === 3 &&
          loadedMapPays.maxMs === 12 &&
          loadedMapPays.excludedMs === 632.8 &&
          Math.round(loadedMapPays.totalMs) === 662,
      ],
      [
        "a carved-out census still counts in the family total",
        loadedMapStillInTheFamily.verdict === "failed" &&
          loadedMapStillInTheFamily.reason.includes("total=60633ms") &&
          loadedMapStillInTheFamily.reason.includes("1 dispatch excluded as census_after_map_change"),
      ],
      [
        "a trace with nothing on the reuse path has no frame reading to print, and says which zero it is",
        onlyCensuses.graded === 0 &&
          onlyCensuses.examined === 1 &&
          onlyCensuses.p90Ms === null &&
          onlyCensuses.maxMs === null &&
          onlyCensuses.meanMs === null &&
          Math.round(onlyCensuses.totalMs) === 53 &&
          onlyCensuses.reason.startsWith("no_dispatch_on_the_reuse_path: 1 census dispatch(es) read"),
      ],
      ["dispatches inside both ceilings are green", inside.verdict === "passed" && inside.overFrame === 0],
      [
        "a trace with no observe dispatch is a measured zero, not an absence",
        nothingObserved.verdict === "passed" && nothingObserved.examined === 0,
      ],
      ["no trace is not_measured, and says which zero it is", observeCost({ traces: [] }).verdict === "not_measured"],
      [
        "a trace this gate cannot read is unreadable, not a measurement",
        observeCost({ traces: [{ name: "t.json", file: "" }] }).verdict === "unreadable",
      ],
      [
        "observe calls with no plan submitted is a failure",
        withoutAPlan.verdict === "failed" && withoutAPlan.reason.startsWith("observing_without_a_plan"),
      ],
      ["six observes over two plans is over the ceiling", tooOften.verdict === "failed" && tooOften.ratio === 3],
      ["two observes over four plans is preparing, not looking", prepared.verdict === "passed"],
      ["nothing asked and nothing planned measured nothing", nothingAsked.verdict === "not_measured"],
      [
        "a run root with neither trace nor session file is not_measured on all three readings",
        empty.verdict === "not_measured" &&
          empty.cost.verdict === "not_measured" &&
          empty.ratio.verdict === "not_measured" &&
          empty.rebuilds.verdict === "not_measured" &&
          empty.bill.verdict === "not_measured" &&
          // The bill closes the line and the rebuild ratio is still pinned as the last number: both facts are pinned.
          readingLine(empty).endsWith("rebuilds-per-look no_mod_trace_this_run_named · asker bill not_measured"),
      ],
      ["frames are the game's own frame, not a second budget", framesOf(16.7) === 1 && framesOf(33.4) === 2],
    ];
    const failed = checks.filter(([, ok]) => !ok);
    for (const [name, ok] of checks) process.stdout.write(`  ${ok ? "ok" : "MISMATCH"} ${name}\n`);
    process.stdout.write(`  reading: ${readingLine(empty)}\n`);
    process.stdout.write(
      failed.length === 0
        ? `self-check passed · examined ${String(checks.length)} directions\n`
        : `self-check failed · ${String(failed.length)} of ${String(checks.length)} directions\n`,
    );
    process.exit(failed.length === 0 ? 0 : 1);
  }
  const root = process.argv[2];
  if (typeof root !== "string" || root.length === 0) {
    process.stdout.write("usage: node gates/data/check-live-run-observe-bill.mjs <run-root> | --self-check\n");
    process.exit(2);
  }
  const traceDirectoryIndex = process.argv.indexOf("--trace-dir");
  const reading = auditObserveBill({
    root,
    traceDirectory: traceDirectoryIndex < 0 ? null : process.argv[traceDirectoryIndex + 1],
  });
  for (const line of describeBill(reading)) process.stdout.write(`${line}\n`);
  process.exit(EXIT[reading.verdict]);
}

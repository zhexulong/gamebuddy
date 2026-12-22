// red-proof: history the run `multiplayer-loop-cf5a22e4`'s own trace (2,103 `observe_request` dispatches, 151,858 ms,
// worst census 411.5 ms, loaded-map census 700.7 ms = 42 dropped frames) beside its sessions (33 `stardew_observe` calls
// over 67 plans) -> exit 1 on the family total and the pump ratio, printing `examined 2103 observe calls · total 151858ms ·
// p90 not_measured · max not_measured · observe-per-plan 0.49`; and the run `multiplayer-loop-80299603` (849 reuse-path
// polls, 67 censuses, 11 refused body asks) -> the frame ceiling names `max=49.7ms` on the polling path where the old rule
// named `max=110.3ms`, a full fallback no frame ceiling can be met by; and the directions below: a 700 ms reuse-path
// dispatch red, 5,000 ordinary dispatches red on the family total alone, both halves measured green, no trace and no
// session file `not_measured` twice over, a cost measured while the ratio is unmeasured, a trace from another launch
// refused by name, observing with no plan a failure.
// red-proof: inject the suite below writes each violating input and asserts the code the gate then prints: a trace whose
// one reuse-path dispatch costs 700 ms -> `observe_dispatch_over_one_frame`; the same 700 ms labelled `full_fallback` ->
// passed on the frame ceiling, counted in `examined` and `totalMs`, and still named by the asker bill's own ceiling;
// 5,000 reuse-path dispatches of 15 ms -> `observe_family_over_the_run_budget`; a trace whose every dispatch was a census ->
// `p90`/`max` printed as `not_measured` with `no_dispatch_on_the_reuse_path`; 27 observe calls and no plan ->
// `observing_without_a_plan`; six over two plans -> `observe_per_plan_over_the_ceiling`; a trace another launch wrote ->
// `no_trace_started_inside_this_run_s_window`; a run root with neither artifact -> `not_measured` on both halves, with two
// reasons
// source-invariant: the fixture traces are written in the Mod's own Chrome-trace shape (`traceEvents[]`, `dur` in
// microseconds, `args.type` naming the dispatch family) and the fixture sessions in the Host's own JSONL shape (one
// record per line, `{type: "message", message: {role, content[]}}`), so what this test drives is the shape each producer
// writes; the fixture trace file names are built by the Mod's own `yyyyMMdd-HHmmss` rule, because that name is the start
// the gate attributes a trace by.
// source-expiry: retire alongside the gate itself.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  ALTERNATIVE_TOOLS,
  ASKER_NOT_LABELLED,
  askerBill,
  auditObserveBill,
  BODY_ASK_BECAME_A_CENSUS,
  CENSUS_AFTER_MAP_CHANGE,
  CENSUS_REBUILDS_THE_MAP,
  describeBill,
  gradeObserveDurations,
  NO_REUSE_PATH_DISPATCH,
  observeDurations,
  POLLING_ASKER_WANTED_THE_CENSUS,
  rebuildsPerLook,
  OBSERVE_DISPATCH,
  OBSERVE_PER_PLAN_CEILING,
  observePerPlan,
  readingLine,
  runWindow,
  SERVED_BODY_REUSED,
  sessionToolCalls,
  WORLD_LOAD_SPAN,
} from "./check-live-run-observe-bill.mjs";

/** A ts in the Mod's own microseconds, so a fixture ask can sit before or after a world-load instant. */
const LOADED_AT = 1_796_655_688_871_000;

/**
 * A trace in the Mod's own shape. An entry is either a number of milliseconds - a span that carries no `light`, which the
 * gate reads as a census, the way every dispatch of a trace written before the label existed reads - or
 * `{ ms, args }`, where `args` names what the Mod publishes on that span (`light`, `served`, `asker`, `requested`).
 */
const trace = (dispatches) =>
  JSON.stringify({
    displayTimeUnit: "ms",
    otherData: { source: "GameBuddy.Stardew.Mod", runId: "fixture" },
    traceEvents: dispatches.map((dispatch, index) => {
      const ask = typeof dispatch === "number" ? { ms: dispatch } : dispatch;
      return {
        name: "mod.dispatch",
        ph: "X",
        ts: 1_796_552_587_000_000 + index,
        dur: Math.round(ask.ms * 1000),
        pid: 13_976,
        tid: 1,
        cat: "mod",
        args: { type: OBSERVE_DISPATCH, correlationId: `call-${String(index)}`, ...(ask.args ?? {}) },
      };
    }),
  });

/** A trace name in the Mod's own rule, for a launch at `at`, so the gate can attribute it to this run's window. */
const traceName = (at) => {
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `gamebuddy-trace-${String(at.getFullYear())}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
    `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}.json`
  );
};

const sessionLine = (name) =>
  JSON.stringify({
    type: "message",
    timestamp: "2026-12-06T10:30:00.000Z",
    message: { role: "assistant", content: [{ type: "toolCall", name, arguments: {}, id: `call-${name}` }] },
  });

/**
 * A finished run on disk: a `sessions/*.jsonl` of the calls the model made, and the trace directory its own
 * `trace/mod-log-sources.json` names - the two artifacts one real run leaves.
 *
 * The trace directory is created OUTSIDE the run root, because that is where `ModTraceRecorder` writes: beside the SMAPI
 * log. A trace inside the run root takes the archived route instead, which is a direction of its own.
 *
 * The window is written, not slept: the trace is named twenty seconds into the launch and the run root's own last write
 * is placed a minute after it, which is what a launch that kept running looks like to `runWindow`.
 */
function runRoot({
  toolCalls = [],
  traces = [],
  refusedTraces = [],
  archivedTrace = null,
  namesATraceDirectory = true,
  traceStartedAtMs = null,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "observe-bill-"));
  const traceDirectory = mkdtempSync(join(tmpdir(), "observe-bill-scores-"));
  const startedAtMs = traceStartedAtMs ?? Date.now() + 20_000;
  for (const [index, body] of traces.entries())
    writeFileSync(join(traceDirectory, traceName(new Date(startedAtMs + index * 1000))), body);
  for (const body of refusedTraces) writeFileSync(join(traceDirectory, body.name), body.body);
  mkdirSync(join(root, "trace"), { recursive: true });
  if (archivedTrace !== null)
    writeFileSync(join(root, "trace", traceName(new Date("2026-11-21T22:09:35"))), archivedTrace);
  if (namesATraceDirectory) {
    const sources = join(root, "trace", "mod-log-sources.json");
    writeFileSync(
      sources,
      JSON.stringify({
        captured: join(traceDirectory, "SMAPI-latest.txt"),
        searched: [join(traceDirectory, "SMAPI-latest.txt")],
      }),
    );
  }
  // The run root's own last write, placed after the game started its trace: `runWindow` reads its DIRECT entries, which
  // is where a real run keeps the reports it writes when it stops (`loop-entry-report.json`).
  const stopped = join(root, "loop-entry-report.json");
  writeFileSync(stopped, JSON.stringify({ state: "fixture" }));
  const lastWrite = new Date(startedAtMs + 60_000);
  utimesSync(stopped, lastWrite, lastWrite);
  if (toolCalls.length > 0) {
    const sessions = join(root, "runtime-root", "contexts", "context-1", "surface-sessions", "game-1", "sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "2026-12-06T10-30-00-000Z_fixture.jsonl"), toolCalls.map(sessionLine).join("\n"));
  }
  return { root, traceDirectory };
}

/** Every directory this test made, removed when it ends: a run root is a directory tree, not a file. */
const made = [];
const fixture = (options) => {
  const built = runRoot(options);
  made.push(built.root, built.traceDirectory);
  return built;
};
test.after(() => {
  for (const root of made) rmSync(root, { recursive: true, force: true });
});

test("the game-thread bill names the frames the asks cost, one ceiling at a time", () => {
  const oneSlow = gradeObserveDurations({ durations: [700.7, 62.5, 41.2] });
  assert.equal(oneSlow.verdict, "failed");
  assert.match(oneSlow.reason, /^observe_dispatch_over_one_frame: max=700\.7ms of 16\.7ms \(42\.0 frames\)/u);

  // A family over 60 s is a hole the run's own duration pays for, even when no single dispatch is a hitch.
  const many = gradeObserveDurations({ durations: Array.from({ length: 5_000 }, () => 15) });
  assert.equal(many.verdict, "failed");
  assert.match(many.reason, /^observe_family_over_the_run_budget: total=75000ms of 60000ms$/u);
  assert.equal(many.overFrame, 0, "no single dispatch is over a frame, so the family is the only finding");

  const inside = gradeObserveDurations({ durations: [4, 8, 12] });
  assert.equal(inside.verdict, "passed");
  assert.equal(inside.maxMs, 12);
  assert.equal(inside.overFrame, 0);
  assert.equal(
    gradeObserveDurations({ durations: [] }).examined,
    0,
    "a read trace with no dispatch is a measured zero",
  );
});

test("the ratio fails both ways: more looks than plans, and looks with no plan at all", () => {
  assert.equal(observePerPlan({ observe: 6, plan: 2 }).verdict, "failed");
  assert.equal(observePerPlan({ observe: 6, plan: 2 }).ratio, 3);
  assert.match(observePerPlan({ observe: 6, plan: 2 }).reason, /^observe_per_plan_over_the_ceiling: 3\.00 of 1/u);
  const noPlan = observePerPlan({ observe: 27, plan: 0 });
  assert.equal(noPlan.verdict, "failed", "the `59547c67` opening written across a whole run");
  assert.match(noPlan.reason, /^observing_without_a_plan: 27 observe call\(s\), 0 plans submitted$/u);
  assert.equal(observePerPlan({ observe: 0, plan: 0 }).verdict, "not_measured");
  assert.equal(observePerPlan({ observe: 2, plan: 4 }).verdict, "passed");
  assert.equal(
    observePerPlan({ observe: OBSERVE_PER_PLAN_CEILING, plan: 1 }).verdict,
    "passed",
    "exactly one look per plan is the fence, and it is inside it",
  );
});

test("a run whose trace is read and whose sessions are counted prints both bills in its own numbers", () => {
  const { root } = fixture({
    // TWO ASKS ON THE REUSE PATH AND TWO CENSUSES: the 700.7 ms dispatch is what the frame ceiling exists for, the censuses
    // are dispatched by the same run and must be counted (examined, total) without being graded against a frame.
    traces: [trace([{ ms: 700.7, args: { light: "true" } }, 60, 60, { ms: 60, args: { light: "true" } }])],
    toolCalls: [
      "stardew_observe",
      "stardew_observe",
      "stardew_plan_work",
      "stardew_look_up",
      "stardew_interaction_catalog",
    ],
  });
  const reading = auditObserveBill({ root });
  assert.equal(reading.verdict, "failed");
  assert.equal(reading.cost.examined, 4, "both censuses are still examined");
  assert.equal(reading.cost.graded, 2, "only the two reuse-path polls are graded against the frame");
  assert.equal(Math.round(reading.cost.totalMs), 881, "and the censuses' milliseconds are still the run's total");
  assert.match(
    reading.reason,
    /2 dispatches excluded as a_census_rebuilds_the_map 2x 60\.0ms/u,
    "the censuses are named",
  );
  assert.equal(reading.observeCalls, 2);
  assert.equal(reading.plans, 1);
  assert.equal(
    readingLine(reading),
    "failed · examined 4 observe calls · total 881ms · p90 700.7ms · max 700.7ms · observe-per-plan 2.00 · rebuilds-per-look 1.0 · a_census_rebuilds_the_map 2x 60.0ms · asker bill not_measured",
  );
  assert.equal(reading.rebuilds.verdict, "passed", "one rebuild per look is inside the pump's ceiling");
  assert.deepEqual(reading.alternatives, {
    stardew_look_up: 1,
    stardew_interaction_catalog: 1,
    stardew_search_interactions: 0,
  });
  // THE POPULATION IS THE AUTHORITY, not a number: the bill must name exactly the alternatives the reader knows, so a
  // renamed or dropped tool fails here by name instead of sliding under a count that still adds up
  // (`derived-population` reads a literal beside its authority as a second spelling of the same fact).
  assert.deepEqual(
    new Set(Object.keys(reading.alternatives)),
    new Set(ALTERNATIVE_TOOLS),
    "the alternatives are a closed set of tool names, not shorthand for one",
  );

  const green = auditObserveBill({
    root: fixture({
      traces: [trace([4, 8, 12].map((ms) => ({ ms, args: { light: "true" } })))],
      toolCalls: ["stardew_observe", "stardew_plan_work", "stardew_plan_work"],
    }).root,
  });
  assert.equal(green.verdict, "passed");
  assert.match(
    describeBill(green).join("\n"),
    /0 of them over one frame/u,
    "every graded dispatch is inside the frame",
  );
});

test("the three zeroes are told apart, and a measured half is still printed beside an unmeasured one", () => {
  const nothing = auditObserveBill({ root: fixture({ namesATraceDirectory: false }).root });
  assert.equal(nothing.verdict, "not_measured");
  assert.equal(nothing.cost.verdict, "not_measured");
  assert.equal(nothing.ratio.verdict, "not_measured");
  assert.match(nothing.reason, /observe_cost:no_mod_trace_this_run_named/u);
  assert.match(nothing.reason, /observe_per_plan:no_session_file_under_this_run_root/u);
  assert.match(readingLine(nothing), /^not_measured · examined not_measured observe calls · total not_measured/u);

  // A run that names a trace directory and wrote nothing into it is not the same absence as one that names none.
  const namedButEmpty = auditObserveBill({ root: fixture({}).root });
  assert.equal(namedButEmpty.cost.verdict, "not_measured");
  assert.match(namedButEmpty.reason, /observe_cost:no_trace_started_inside_this_run_s_window/u);

  // A trace and no session record: the cost is read and printed, and the ratio says it was not measured. Both asks here are
  // censuses, so the frame ceiling has no population: its p90 and max are `not_measured` rather than 0.0ms, and the line says
  // which zero that is instead of passing off an untaken reading as a small one.
  const costOnly = auditObserveBill({ root: fixture({ traces: [trace([4, 8])] }).root });
  assert.equal(costOnly.verdict, "not_measured");
  assert.equal(costOnly.cost.verdict, "passed", "the family total was measured and is inside 60 s");
  assert.match(readingLine(costOnly), /^not_measured · examined 2 observe calls · total 12ms/u);
  assert.match(readingLine(costOnly), / · p90 not_measured · max not_measured · observe-per-plan not_measured/u);
  assert.ok(
    costOnly.cost.reason.startsWith(`${NO_REUSE_PATH_DISPATCH}: 2 census dispatch(es) read`),
    `expected the absence to name itself, got ${costOnly.cost.reason}`,
  );
  assert.match(
    readingLine(costOnly),
    /observe-per-plan not_measured · rebuilds-per-look no_session_file_under_this_run_root/u,
    'no session record is not "nobody looked" - who looked is unknown',
  );
  assert.match(readingLine(costOnly), /a_census_rebuilds_the_map 2x 8\.0ms · asker bill not_measured$/u);

  // Sessions and no trace at all: the ratio is graded and the cost says nothing was measured.
  const ratioOnly = auditObserveBill({
    root: fixture({ toolCalls: ["stardew_observe", "stardew_plan_work"], namesATraceDirectory: false }).root,
  });
  assert.equal(ratioOnly.verdict, "not_measured");
  assert.equal(ratioOnly.ratio.verdict, "passed");
  assert.match(
    readingLine(ratioOnly),
    /observe-per-plan 1\.00 · rebuilds-per-look no_mod_trace_this_run_named · asker bill not_measured$/u,
  );
});

test("a trace another launch wrote is refused by name rather than charged to this run", () => {
  const older = {
    name: traceName(new Date("2026-11-21T22:09:35")),
    body: trace([600, 600]),
  };
  const built = fixture({ refusedTraces: [older], toolCalls: ["stardew_observe", "stardew_plan_work"] });
  const reading = auditObserveBill({ root: built.root });
  assert.equal(reading.cost.verdict, "not_measured");
  assert.deepEqual(
    reading.refusedTraces.map((refused) => refused.name),
    [older.name],
  );
  assert.match(reading.refusedTraces[0].why, /^started_outside_this_run:/u);
  assert.match(reading.reason, /no_trace_started_inside_this_run_s_window/u);

  const inside = fixture({ traces: [trace([4])] });
  assert.equal(auditObserveBill({ root: inside.root }).cost.examined, 1, "a trace this launch wrote is read");

  // A trace archived inside the run root is the run's own whatever its name says: no window is applied to it.
  const archived = fixture({ archivedTrace: trace([4, 8]), namesATraceDirectory: false });
  assert.equal(auditObserveBill({ root: archived.root }).cost.examined, 2, "an archived trace needs no window");
});

test("an unparsable trace is unreadable rather than a measurement, and an absent root has no window", () => {
  const broken = auditObserveBill({
    root: fixture({ traces: ["{not json"], toolCalls: ["stardew_observe", "stardew_plan_work"] }).root,
  });
  assert.equal(broken.cost.verdict, "unreadable");
  assert.equal(broken.verdict, "unreadable");
  assert.match(broken.reason, /^observe_cost:trace_will_not_parse:/u);
  assert.equal(runWindow(join(tmpdir(), "no-such-run-root-for-this-gate")), null);
});

test("a session file is read once per line, and a `toolCall` of one tool is one call of that tool", () => {
  const root = mkdtempSync(join(tmpdir(), "observe-bill-sessions-"));
  made.push(root);
  writeFileSync(
    join(root, "2026-12-06T10-30-00-000Z_fixture.jsonl"),
    [
      sessionLine("stardew_observe"),
      sessionLine("stardew_observe"),
      JSON.stringify({ type: "message", message: { role: "user", content: "look again" } }),
      JSON.stringify({ type: "message", message: { role: "toolResult", toolName: "stardew_observe", content: [] } }),
      "{half a line",
    ].join("\n"),
  );
  const read = sessionToolCalls([join(root, "2026-12-06T10-30-00-000Z_fixture.jsonl")]);
  assert.equal(read.counts.get("stardew_observe"), 2, "a result is not a call, and a user turn asks for nothing");
  assert.equal(read.unreadable, 0, "a half-written last line is skipped, never counted as an unreadable record");
});

/**
 * THE CEILING COUNTS CENSUSES, NOT ASKS.
 *
 * MEASURED 2026-12-07 (`multiplayer-loop-b82c0ee2`): 922 `observe_request` dispatches for 34 looks read as 27.1 against a
 * ceiling of 8, but that trace predates the Mod labelling a request as a body sync, so every one of the 922 was billed as a
 * full census. `ModEntry` now tags the dispatch span with `light`, and these cases pin the split: a labelled trace bills only
 * the censuses and names the body syncs it did not bill; an unlabelled one bills everything and says so.
 */
const observeSpan = (light) => ({
  name: "mod.dispatch",
  ph: "X",
  dur: 50_000,
  args: light === null ? { type: OBSERVE_DISPATCH } : { type: OBSERVE_DISPATCH, light },
});

test("a labelled trace bills only the censuses, and names the body syncs it did not bill", () => {
  const root = mkdtempSync(join(tmpdir(), "observe-bill-light-"));
  made.push(root);
  const file = join(root, "trace.json");
  writeFileSync(
    file,
    JSON.stringify({ traceEvents: [observeSpan("true"), observeSpan("true"), observeSpan("false")] }),
  );
  const read = observeDurations([{ file, name: "trace.json" }]);
  const graded = gradeObserveDurations({ durations: read.durations, excluded: read.excluded });
  assert.equal(graded.examined, 3, "all three asks cost time");
  assert.equal(graded.graded, 2, "the two body syncs are the reuse path the frame ceiling grades");
  assert.equal(Math.round(graded.totalMs), 150, "and all three milliseconds stay in the family total");
  assert.deepEqual(
    read.excluded.map((entry) => entry.reason),
    [CENSUS_REBUILDS_THE_MAP],
    "the census is read rather than graded, and the reason says which carve-out it is",
  );
  assert.match(graded.reason, /1 dispatch excluded as a_census_rebuilds_the_map 1x 50\.0ms/u);
  assert.equal(read.fullDurations.length, 1, "one of them is a census");
  assert.equal(read.bodySyncs, 2, "two are body syncs");
  assert.equal(read.modeLabelled, true);
  const bill = rebuildsPerLook({
    dispatches: read.fullDurations.length,
    observe: 1,
    modeLabelled: true,
    bodySyncs: read.bodySyncs,
  });
  assert.equal(bill.ratio, 1);
  assert.equal(bill.verdict, "passed");
  assert.match(bill.reason, /censuses only, 2 body sync\(s\) not billed/u);
});

test("an unlabelled trace counts every ask as a census and says the mode was unlabelled", () => {
  const root = mkdtempSync(join(tmpdir(), "observe-bill-unlabelled-"));
  made.push(root);
  const file = join(root, "trace.json");
  writeFileSync(file, JSON.stringify({ traceEvents: [observeSpan(null), observeSpan(null)] }));
  const read = observeDurations([{ file, name: "trace.json" }]);
  assert.equal(read.fullDurations.length, 2, "nothing was labelled, so both stand as a census");
  assert.equal(read.modeLabelled, false);
  const bill = rebuildsPerLook({ dispatches: read.fullDurations.length, observe: 1, modeLabelled: false });
  assert.match(bill.reason, /mode unlabelled in this trace, every dispatch counted as a census/u);
});

/**
 * THE FIRST CENSUS A LOADED MAP PAYS IS ITS OWN READING.
 *
 * MEASURED (`multiplayer-loop-d766136f`, trace `gamebuddy-trace-20261207-230125.json`): the run's 110 `observe_request`
 * dispatches cost 3 419 ms, and the largest was 632.8 ms - the FIRST ask, 2.3 s after the trace's
 * `mod.lifecycle.save_loaded` instant, `light=false`, right after the `hello` that authenticated the bridge. The same
 * trace's other 17 censuses cost 48.0-160.7 ms (median 59.9 ms), and the very next one 52.8 ms, so 580 ms of that
 * dispatch is a cost no later census pays: `ModEntry.ClearState` composes a new `ExecutionManager` on `save_loaded`, so
 * its `fullObservation` is null and the first ask takes `CreateBridgeSnapshot()` in full whatever `light` it carries.
 * The ceiling below is about asks against a world already read, so the loaded map's first census is reported as
 * `census_after_map_change` and carved out - while its milliseconds stay in the family total, because the game thread paid
 * them.
 *
 * A trace with no `mod.lifecycle.save_loaded` (written before the Mod published lifecycle instants) carves out no
 * `census_after_map_change`, and its reuse-path asks are graded as they always were: an absence is never a carve-out.
 */
test("the first census after the world load is its own reading, not a frame the ask spent", () => {
  const { root } = fixture({
    traces: [
      loadedTrace([
        { ts: LOADED_AT + 2_300_000, milliseconds: 632.8, light: "false" },
        // THE THREE POLLS AFTER IT ARE THE REUSE PATH: the loaded map's census is the one ask carved out, and it is carved
        // out by its own reason even though the census reason would apply to it too.
        { ts: LOADED_AT + 8_000_000, milliseconds: 8, light: "true" },
        { ts: LOADED_AT + 9_000_000, milliseconds: 9, light: "true" },
        { ts: LOADED_AT + 12_000_000, milliseconds: 12, light: "true" },
      ]),
    ],
    toolCalls: ["stardew_observe", "stardew_plan_work"],
  });
  const reading = auditObserveBill({ root });
  assert.equal(reading.cost.examined, 4, "every ask the trace holds is examined");
  assert.equal(reading.cost.graded, 3, "the loaded map's census is the one not graded against the frame");
  assert.deepEqual(
    reading.cost.excluded.map((entry) => entry.reason),
    [CENSUS_AFTER_MAP_CHANGE],
  );
  assert.equal(reading.cost.excluded[0].ms, 632.8);
  assert.equal(reading.cost.excluded[0].secondsAfterLoad, 2.3, "the reading is anchored to the Mod's own edge");
  assert.equal(reading.cost.maxMs, 12, "the ordinary ceiling is the max of what it actually graded");
  assert.equal(Math.round(reading.cost.totalMs), 662, "the run paid the cold census, so the family total keeps it");
  assert.equal(reading.verdict, "passed");
  assert.match(readingLine(reading), /· census_after_map_change 632\.8ms · asker bill not_measured$/u);
  const lines = describeBill(reading).join("\n");
  assert.match(lines, /census_after_map_change: 632\.8ms/u);
  assert.match(lines, /1 dispatch excluded as census_after_map_change/u);
  assert.match(lines, /mod\.lifecycle\.save_loaded/u);

  // A first ask that CARRIES `light` is still this census: with no full observation cached, the Mod's light path falls
  // back to the whole map, so the label cannot be read as "the Host asked for something cheap".
  const lightFirst = fixture({
    traces: [loadedTrace([{ ts: LOADED_AT + 2_000_000, milliseconds: 640, light: "true" }])],
    toolCalls: ["stardew_observe", "stardew_plan_work"],
  });
  const lightReading = auditObserveBill({ root: lightFirst.root });
  assert.equal(lightReading.cost.excluded.length, 1);
  assert.equal(lightReading.cost.excluded[0].light, "true");
  assert.equal(lightReading.cost.graded, 0, "nothing is left to grade when the loaded map's census is the only ask");
});

test("the excluded census stays in the family total, so the carve-out cannot hide a run", () => {
  const heavy = gradeObserveDurations({
    durations: Array.from({ length: 4_000 }, () => 15),
    excluded: [{ reason: CENSUS_AFTER_MAP_CHANGE, ms: 632.8 }],
  });
  assert.equal(heavy.examined, 4_001, "the excluded dispatch is still one of the asks examined");
  assert.equal(heavy.verdict, "failed");
  assert.match(heavy.reason, /^observe_family_over_the_run_budget: total=60633ms of 60000ms/u);
  assert.match(
    heavy.reason,
    /1 dispatch excluded as census_after_map_change/u,
    "the reader is told what was carved out",
  );
});

/**
 * THE FRAME CEILING GRADES THE REUSE PATH, AND ONLY THE REUSE PATH.
 *
 * MEASURED (`multiplayer-loop-80299603`): the five most expensive dispatches of that run's trace were all
 * `served=full_fallback` (85.2-110.3 ms), its 67 censuses ran at a 52.8 ms median - a map-size fact no frame ceiling can be
 * met by - and its reuse path sat at a 12.7 ms median. Grading all 929 against one frame named the largest FALLBACK, which
 * is why these two cases are the rule: the same 700 ms is a dropped frame when it reused a reading, and a reading of its own
 * when the reuse gate refused and a census was paid.
 */
test("a dispatch that took 700 ms on the reuse path is the frame finding the ceiling exists for", () => {
  const { root } = fixture({
    traces: [
      trace([
        { ms: 700, args: { light: "true" } },
        { ms: 8, args: { light: "true" } },
      ]),
    ],
    toolCalls: ["stardew_observe", "stardew_plan_work"],
  });
  const reading = auditObserveBill({ root });
  assert.equal(reading.cost.verdict, "failed");
  assert.match(reading.cost.reason, /^observe_dispatch_over_one_frame: max=700\.0ms of 16\.7ms \(41\.9 frames\)/u);
  assert.equal(reading.cost.excluded.length, 0, "nothing was carved out: this ask reused a reading");
  assert.equal(reading.verdict, "failed");
});

test("the same 700 ms is a reading, not a dropped frame, when the reuse gate refused the ask", () => {
  const { root } = fixture({
    traces: [
      trace([
        {
          ms: 700,
          args: {
            light: "true",
            served: "full_fallback",
            asker: "pump_aged",
            requested: "body",
            fallback_reason: "revision_moved",
          },
        },
      ]),
    ],
    toolCalls: ["stardew_observe", "stardew_plan_work"],
  });
  const reading = auditObserveBill({ root });
  assert.equal(reading.cost.verdict, "passed", "the frame ceiling grades the reuse path, and this ask never took it");
  assert.equal(reading.cost.examined, 1, "the fallback is still one of the asks examined");
  assert.equal(Math.round(reading.cost.totalMs), 700, "and its milliseconds are still the run's family total");
  assert.doesNotMatch(reading.cost.reason, /observe_dispatch_over_one_frame/u);
  assert.match(reading.cost.reason, /1 dispatch excluded as a_census_rebuilds_the_map 1x 700\.0ms/u);
  // WHO REFUSED IT BELONGS TO THE ASKER BILL, on its own ceiling: the fallback share is named there, and the frame ceiling
  // does not get to double-count it as a dropped frame.
  assert.equal(reading.bill.verdict, "failed");
  assert.ok(
    reading.bill.findings.some((finding) =>
      finding.startsWith(`${BODY_ASK_BECAME_A_CENSUS}:pump_aged:revision_moved:1x`),
    ),
    `expected the refused body ask to be named, got ${reading.bill.findings.join(" · ")}`,
  );
  assert.equal(reading.verdict, "failed", "the run is still red, on the finding that names the refused body ask");
});

test("a trace with no world-load edge carves nothing out, and grades its reuse path like every other run", () => {
  const { root } = fixture({
    traces: [
      trace([
        { ms: 700, args: { light: "true", served: SERVED_BODY_REUSED } },
        { ms: 8, args: { light: "true", served: SERVED_BODY_REUSED } },
        { ms: 9, args: { light: "true" } },
      ]),
    ],
    toolCalls: ["stardew_observe", "stardew_plan_work"],
  });
  const reading = auditObserveBill({ root });
  assert.equal(reading.cost.excluded.length, 0, "an absent edge is not a carve-out");
  assert.equal(reading.cost.graded, 3, "every ask reused a reading, so every ask is graded");
  assert.equal(reading.cost.maxMs, 700);
  assert.equal(reading.verdict, "failed");
  assert.doesNotMatch(readingLine(reading), /census_after_map_change/u);
  assert.match(describeBill(reading).join("\n"), /no mod\.lifecycle\.save_loaded in these traces/u);
});

test("the carve-out is the first ask AFTER the edge, not the first ask in the file", () => {
  const { root } = fixture({
    traces: [
      loadedTrace([
        { ts: LOADED_AT - 1_000_000, milliseconds: 700, light: "true" },
        { ts: LOADED_AT + 1_000_000, milliseconds: 8, light: "true" },
      ]),
    ],
    toolCalls: ["stardew_observe", "stardew_plan_work"],
  });
  const reading = auditObserveBill({ root });
  assert.deepEqual(
    reading.cost.excluded.map((entry) => entry.ms),
    [8],
    "the ask that preceded the load was read against a world already loaded, so it is graded",
  );
  assert.equal(reading.cost.maxMs, 700, "and it is the one that fails the frame");
});

/** A trace in the Mod's own shape whose first event is the world-load instant `ModTrace.SaveLoadedSpanName` writes. */
function loadedTrace(asks) {
  return JSON.stringify({
    displayTimeUnit: "ms",
    otherData: { source: "GameBuddy.Stardew.Mod", runId: "fixture" },
    traceEvents: [
      { name: WORLD_LOAD_SPAN, ph: "i", ts: LOADED_AT, s: "t", pid: 13_976, tid: 1, cat: "mod", args: {} },
      ...asks.map((ask, index) => ({
        name: "mod.dispatch",
        ph: "X",
        ts: ask.ts,
        dur: Math.round(ask.milliseconds * 1000),
        pid: 13_976,
        tid: 1,
        cat: "mod",
        args: {
          type: OBSERVE_DISPATCH,
          correlationId: `call-${String(index)}`,
          ...(ask.light === undefined ? {} : { light: ask.light }),
          ...(ask.served === undefined ? {} : { served: ask.served }),
        },
      })),
    ],
  });
}

/**
 * A trace whose asks carry the three facts the bill groups by. Written to disk because `askerBill` reads the Mod's own
 * artifact, exactly like `observeDurations` does.
 */
function askTraceFile(asks) {
  const directory = mkdtempSync(join(tmpdir(), "observe-asker-"));
  const file = join(directory, "gamebuddy-trace-20261207223000.json");
  writeFileSync(
    file,
    JSON.stringify({
      displayTimeUnit: "ms",
      otherData: { source: "GameBuddy.Stardew.Mod", runId: "fixture" },
      traceEvents: asks.map((ask, index) => ({
        name: "mod.dispatch",
        ph: "X",
        ts: LOADED_AT + index,
        dur: Math.round(ask.ms * 1000),
        pid: 1,
        tid: 1,
        cat: "mod",
        args: { type: OBSERVE_DISPATCH, correlationId: `c-${String(index)}`, ...(ask.args ?? {}) },
      })),
    }),
  );
  return Object.freeze({ name: "gamebuddy-trace-20261207223000.json", file });
}

test("a polling asker that asked for the census is named by asker, not averaged into the family", () => {
  const bill = askerBill([
    askTraceFile([
      { ms: 60, args: { asker: "pump_aged", requested: "full", served: "full_census" } },
      { ms: 58, args: { asker: "pump_aged", requested: "full", served: "full_census" } },
    ]),
  ]);
  assert.equal(bill.verdict, "failed");
  assert.ok(
    bill.findings.some((finding) => finding.startsWith(`${POLLING_ASKER_WANTED_THE_CENSUS}:pump_aged:2x`)),
    `expected the polling asker to be named, got ${bill.findings.join(" · ")}`,
  );
});

test("a body ask that became a census names the clause that refused it", () => {
  const bill = askerBill([
    askTraceFile([
      {
        ms: 70,
        args: { asker: "pump_aged", requested: "body", served: "full_fallback", fallback_reason: "revision_moved" },
      },
      {
        ms: 71,
        args: { asker: "pump_aged", requested: "body", served: "full_fallback", fallback_reason: "revision_moved" },
      },
      { ms: 3, args: { asker: "pump_aged", requested: "body", served: "body_reused", spatial_revision: "12" } },
    ]),
  ]);
  assert.equal(bill.verdict, "failed");
  assert.ok(
    bill.findings.some((finding) => finding.includes("revision_moved:2x")),
    `expected the refusing clause, got ${bill.findings.join(" · ")}`,
  );
});

test("a body ask that reused its spatial rows passes and shows the payer", () => {
  const bill = askerBill([
    askTraceFile([
      { ms: 4, args: { asker: "pump_aged", requested: "body", served: "body_reused", spatial_revision: "12" } },
      { ms: 5, args: { asker: "launcher", requested: "full", served: "full_census" } },
    ]),
  ]);
  assert.equal(bill.verdict, "passed");
  assert.deepEqual(
    bill.groups.map((group) => `${group.asker}/${group.requested}->${group.served} ${String(group.count)}x`).sort(),
    ["launcher/full->full_census 1x", "pump_aged/body->body_reused 1x"],
  );
});

test("asks that name neither payer nor answer measure nothing rather than passing", () => {
  const bill = askerBill([askTraceFile([{ ms: 60, args: { light: "false" } }])]);
  assert.equal(bill.verdict, "not_measured");
  assert.ok(bill.reason.startsWith(ASKER_NOT_LABELLED), bill.reason);
});

test("distinct-location warps do not trip location_changed while same-location fallback storms still fail", () => {
  const multiWarpBill = askerBill([
    askTraceFile([
      { ms: 40, args: { asker: "launcher", requested: "full", served: "full_census", location: "Farm" } },
      {
        ms: 35,
        args: {
          asker: "pump_aged",
          requested: "body",
          served: "full_fallback",
          fallback_reason: "location_changed",
          location: "FarmHouse",
        },
      },
      {
        ms: 32,
        args: {
          asker: "pump_aged",
          requested: "body",
          served: "full_fallback",
          fallback_reason: "location_changed",
          location: "BusStop",
        },
      },
      { ms: 3, args: { asker: "pump_aged", requested: "body", served: "body_reused", location: "BusStop" } },
    ]),
  ]);
  assert.equal(multiWarpBill.verdict, "passed", `distinct warps should pass: ${multiWarpBill.reason}`);

  const cabinStormBill = askerBill([
    askTraceFile([
      {
        ms: 50,
        args: {
          asker: "pump_aged",
          requested: "body",
          served: "full_fallback",
          fallback_reason: "location_changed",
          location: "Cabin1",
        },
      },
      {
        ms: 50,
        args: {
          asker: "pump_aged",
          requested: "body",
          served: "full_fallback",
          fallback_reason: "location_changed",
          location: "Cabin1",
        },
      },
    ]),
  ]);
  assert.equal(cabinStormBill.verdict, "failed", "repeated location_changed on the same location must fail");
  assert.ok(cabinStormBill.findings.some((f) => f.includes("location_changed")));
});

test("labelled traces credit model lookup and plan queries alongside stardew_observe in rebuilds-per-look", () => {
  const modelDrivenRun = fixture({
    traces: [
      trace([
        { ms: 90, args: { asker: "launcher", requested: "full", served: "full_census", light: "false" } },
        ...Array.from({ length: 10 }, () => ({
          ms: 35,
          args: { asker: "model", requested: "full", served: "full_census", light: "false" },
        })),
        ...Array.from({ length: 18 }, () => ({
          ms: 1,
          args: { asker: "launcher", requested: "body", served: "body_reused", light: "true" },
        })),
      ]),
    ],
    toolCalls: [
      "stardew_observe",
      ...Array.from({ length: 3 }, () => "stardew_look_up"),
      ...Array.from({ length: 6 }, () => "stardew_plan_work"),
    ],
  });
  const reading = auditObserveBill({ root: modelDrivenRun.root });
  assert.equal(reading.rebuilds.verdict, "passed", reading.rebuilds.reason);
  assert.equal(reading.verdict, "passed", reading.reason);

  const stormRun = fixture({
    traces: [
      trace([
        ...Array.from({ length: 20 }, () => ({
          ms: 40,
          args: { asker: "launcher", requested: "full", served: "full_census", light: "false" },
        })),
        { ms: 35, args: { asker: "model", requested: "full", served: "full_census", light: "false" } },
      ]),
    ],
    toolCalls: ["stardew_observe", "stardew_plan_work"],
  });
  const stormReading = auditObserveBill({ root: stormRun.root });
  assert.equal(stormReading.rebuilds.verdict, "failed", "excessive launcher rebuilds must stay red");
});

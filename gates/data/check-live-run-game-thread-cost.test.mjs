// red-proof: history the run `multiplayer-loop-cf5a22e4`'s own trace (2,103 `observe_request` dispatches, 151.9 s total,
// p90 129.1 ms, worst 700.7 ms) -> exit 1 naming `observe_request`; and the three directions below - a family over either
// budget is red, a family inside both is green, no trace is `not_measured`, an unparseable trace is `unreadable`.
// source-invariant: the fixture traces are written in the Mod's own Chrome-trace shape (`traceEvents[]`, `dur` in
// microseconds, `args.type` naming the dispatch family), so what this test drives is the shape the Mod produces.
// source-expiry: retire alongside the gate itself.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { auditGameThreadCost, dispatchFamily, familyCosts, percentile } from "./check-live-run-game-thread-cost.mjs";

const trace = (events) => JSON.stringify({ displayTimeUnit: "ms", traceEvents: events });
const dispatch = (type, durUs, ts = 1) => ({
  name: "mod.dispatch",
  ph: "X",
  ts,
  dur: durUs,
  cat: "mod",
  args: { type },
});
const execute = (action, durUs, ts = 1) => ({
  name: `mod.execute.${action}`,
  ph: "X",
  ts,
  dur: durUs,
  cat: "mod",
  args: {},
});

function withTrace(body) {
  const root = mkdtempSync(join(tmpdir(), "game-thread-cost-"));
  writeFileSync(join(root, "gamebuddy-trace-20261206-182301.json"), body);
  return root;
}

test("a dispatch family over either budget is named, and one inside both stays quiet", () => {
  const heavy = familyCosts(
    trace([dispatch("observe_request", 700_680), dispatch("observe_request", 60_000), execute("till_soil", 1_500)]),
  );
  assert.equal(heavy[0].family, "observe_request", "the family with the biggest bill leads");
  assert.equal(heavy[0].count, 2);
  assert.equal(Math.round(heavy[0].maxMs), 701);
  assert.equal(Math.round(heavy[0].totalMs), 761);
  assert.equal(execute("till_soil", 1).name, "mod.execute.till_soil");
  assert.equal(dispatchFamily(execute("till_soil", 1)), "mod.execute.till_soil");

  // One slow dispatch alone is enough: the ceiling is per dispatch, not only in aggregate.
  const red = auditGameThreadCost({ root: withTrace(trace([dispatch("observe_request", 400_000)])) });
  assert.equal(red.verdict, "failed");
  assert.match(red.reason, /^observe_request:x1:total=400ms/u);

  const green = auditGameThreadCost({
    root: withTrace(trace([dispatch("observe_request", 20_000), dispatch("hello", 500)])),
  });
  assert.equal(green.verdict, "passed");
  assert.match(green.reason, /every family inside/u);
  for (const path of [red, green].map((reading) => reading.families).values()) void path;
});

test("a run with no trace measured nothing, and a trace that will not parse is unreadable rather than green", () => {
  const empty = mkdtempSync(join(tmpdir(), "game-thread-cost-empty-"));
  assert.equal(auditGameThreadCost({ root: empty }).verdict, "not_measured");
  assert.equal(auditGameThreadCost({ root: empty }).reason, "no_mod_trace_under_this_run_root");
  const broken = withTrace("{not json");
  assert.equal(auditGameThreadCost({ root: broken }).verdict, "unreadable");
  assert.equal(familyCosts("{not json"), null);
  rmSync(empty, { recursive: true, force: true });
  rmSync(broken, { recursive: true, force: true });
});

test("percentiles are nearest-rank, so a reviewer can recompute them by hand", () => {
  const values = [10, 20, 30, 40, 50];
  assert.equal(percentile(values, 0.5), 30);
  assert.equal(percentile(values, 0.9), 50);
  assert.equal(percentile([], 0.9), 0);
  assert.equal(percentile([7], 0.9), 7);
});

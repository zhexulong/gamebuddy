// red-proof: history  the real `tools/` and `gates/` trees at `d14b0aa3d^` and at `d14b0aa3d`, replayed through `--root`, differ by exactly one lane: the runner, its descriptor row and its contract entry were deleted together, and the key `enter_mine_ladder` it drove stayed armed - the later tree fires `lane_key_no_runner_can_drive:enter_mine_ladder:native_mine_enter_ladder_v1` while the earlier one names no ladder lane; the fabricated populations falsify the other direction (a declared-unarmed lane that becomes reachable is `stale`, a marker with no reason or no following key is its own finding) and each unreadable input is a `not_measured:<code>` rather than an empty pass.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkStardewFixtureKeyReachability,
  evaluateLaneReachability,
  FIXTURE_LIBRARY,
  laneDebts,
  laneKeys,
  namedLanes,
  RUNNER_CONTRACT,
  runnerBoundLanes,
} from "./check-stardew-fixture-key-reachability.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A throwaway root the gate can be pointed at, removed when the test ends. */
function scratch(t, layout) {
  const root = mkdtempSync(path.join(tmpdir(), "g1-lane-reachability-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relative, source] of Object.entries(layout)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), source);
  }
  return root;
}

/** A fixture library whose lane table answers the keys it declares, so the gate can call it for real. */
function library({ sets, debts = {} }) {
  const branches = Object.entries(sets)
    .map(([lane, ids]) =>
      [
        debts[lane] === undefined ? null : `  // fixture-lane-unarmed: ${debts[lane]}`,
        `  if (action === "${lane}") return [${ids.map((id) => `"${id}"`).join(", ")}];`,
      ]
        .filter((line) => line !== null)
        .join("\n"),
    )
    .join("\n");
  return [
    "export function fixtureActions(action) {",
    branches,
    '  throw new Error("invalid_native_local_fixture_action");',
    "}",
    "export function fixtureScenario(actions, action) {",
    ...Object.keys(sets).map((lane) => `  if (action === "${lane}") return "native_${lane}_v1";`),
    '  return "";',
    "}",
    "",
  ].join("\n");
}

/** The contract table, in the shape the gate reads: one runner per declared lane. */
function contract(entries) {
  return [
    "const CONFIG_DRIVER_ACTION = Object.freeze({",
    ...entries.map(([runner, lane]) => `  "${runner}": "${lane}",`),
    "});",
    "",
  ].join("\n");
}

const contractLane = (lane) => [`run-stardew-native-local-player-${lane}-smoke.mjs`, lane];

test("the lane population is read from fixtureActions branches only", () => {
  const source = [
    "export function fixtureActions(action) {",
    '  if (action === "one") return ["a"];',
    '  if (action === "two" || action === "three") return [action];',
    '  if (action === "four") return ["actions.includes(not_a_key)"];',
    '  // if (action === "commented_out") return ["this branch was deleted, the comment was left"];',
    "}",
    "export function fixtureScenario(actions, action) {",
    '  if (action === "not_a_lane") return "native_x_v1";',
    "}",
  ].join("\n");
  assert.deepEqual([...laneKeys(source)].sort(), ["four", "one", "three", "two"]);
  // An absent function is a refusal, never an empty population that agrees with itself.
  assert.equal(laneKeys("export function somethingElse() {}"), null);
});

test("a debt declaration belongs to the key branch under it, and nothing else", () => {
  const source = [
    "export function fixtureActions(action) {",
    "  // fixture-lane-unarmed: no runner drives the descent branch yet",
    "  // the second line of the same comment block is part of it",
    '  if (action === "descent") return ["move_to_tile"];',
    "  // fixture-lane-unarmed:",
    '  if (action === "documented_but_silent") return ["move_to_tile"];',
    "  // fixture-lane-unarmed: this one was renamed away",
    '  if (action !== "x") return ["y"];',
    "}",
  ].join("\n");
  const { debts, malformed } = laneDebts(source);
  assert.deepEqual(
    [...debts],
    [
      ["descent", "no runner drives the descent branch yet"],
      ["documented_but_silent", ""],
    ],
  );
  assert.deepEqual(malformed, [{ line: 7, reason: "this one was renamed away" }]);
});

test("the runner-binding population is the three tables, and half of it is a refusal", () => {
  const bound = runnerBoundLanes({
    contractSource: contract([contractLane("bespoke_lane")]),
    gates: [{ actionId: "gate_lane" }],
    experimentalRunners: { experimental_lane: "run-something.mjs" },
  });
  assert.deepEqual([...bound].sort(), ["bespoke_lane", "experimental_lane", "gate_lane"]);
  assert.equal(runnerBoundLanes({ contractSource: "const SOMETHING_ELSE = {};" }), null);
});

test("an unreachable lane is named with the world it arms", () => {
  const report = evaluateLaneReachability({
    lanes: new Set(["ghost_lane"]),
    worlds: new Map([["ghost_lane", "native_ghost_lane_v1"]]),
    bound: new Set(),
    named: new Set(),
  });
  assert.equal(report.state, "failed");
  assert.deepEqual(
    report.violations.map((violation) => [violation.issue, violation.lane, violation.world]),
    [["lane_key_no_runner_can_drive", "ghost_lane", "native_ghost_lane_v1"]],
  );
  assert.match(report.violations[0].detail, /is one no run enters/u);
});

test("a lane a table binds, or tooling names, is reachable", () => {
  // The green half of the same guard: without it, a checker that reported every lane would look identical on the red
  // case. Each half is exercised alone, because either one is enough.
  const population = (lane) => ({
    lanes: new Set([lane]),
    worlds: new Map([[lane, `native_${lane}_v1`]]),
  });
  assert.equal(
    evaluateLaneReachability({ ...population("bound_lane"), bound: new Set(["bound_lane"]), named: new Set() }).state,
    "passed",
  );
  assert.equal(
    evaluateLaneReachability({ ...population("named_lane"), bound: new Set(), named: new Set(["named_lane"]) }).state,
    "passed",
  );
  // Neither half alone reaches a lane that has neither.
  assert.equal(
    evaluateLaneReachability({ ...population("bound_lane"), bound: new Set(), named: new Set(["named_lane"]) }).state,
    "failed",
  );
});

test("a dead key whose world another lane enters is reported as the key, not the world", () => {
  // The measured shape is `machine_a_to_b`, which arms the same world the bound `machine_load` lane arms; naming real
  // lanes here would itself make them reachable, because a committed test that names a lane IS one of the witnesses the
  // gate accepts. So the population is fabricated.
  const report = evaluateLaneReachability({
    lanes: new Set(["ab_node", "load_node"]),
    worlds: new Map([
      ["ab_node", "native_machine_v1"],
      ["load_node", "native_machine_v1"],
    ]),
    bound: new Set(["load_node"]),
    named: new Set(),
  });
  assert.deepEqual(
    report.violations.map((violation) => violation.lane),
    ["ab_node"],
  );
  assert.match(report.violations[0].detail, /load_node already arm, so the world is entered and this KEY is dead/u);
});

test("a declared debt silences the finding only while the lane stays unreachable", () => {
  const base = {
    lanes: new Set(["descent"]),
    worlds: new Map([["descent", "native_descent_v1"]]),
    bound: new Set(),
    named: new Set(),
  };
  const declared = evaluateLaneReachability({ ...base, debts: new Map([["descent", "no runner written yet"]]) });
  assert.equal(declared.state, "passed");
  assert.equal(declared.counts.declaredUnarmed, 1);

  // EXPIRY: the moment something reaches the lane the declaration is the stale thing, so it is reported rather than
  // honoured - a growing allow-list with no expiry is how a gate stops meaning anything.
  const expired = evaluateLaneReachability({
    ...base,
    bound: new Set(["descent"]),
    debts: new Map([["descent", "no runner written yet"]]),
  });
  assert.deepEqual(
    expired.violations.map((violation) => violation.issue),
    ["lane_debt_outlived_by_reachability"],
  );

  // A declaration with no reason fails: the reason is what a reader acts on.
  const silent = evaluateLaneReachability({
    lanes: base.lanes,
    worlds: base.worlds,
    bound: new Set(["descent"]),
    named: new Set(),
    debts: new Map([["descent", ""]]),
  });
  assert.deepEqual(silent.violations.map((violation) => violation.issue).sort(), [
    "lane_debt_outlived_by_reachability",
    "lane_debt_without_a_reason",
  ]);
});

test("a debt declaration that names no lane is reported, whichever way it misses", () => {
  const report = evaluateLaneReachability({
    lanes: new Set(["kept"]),
    worlds: new Map([["kept", "native_kept_v1"]]),
    bound: new Set(["kept"]),
    named: new Set(),
    debts: new Map([["renamed_away", "was here before the rename"]]),
    malformed: [{ line: 12, reason: "a marker with no branch under it" }],
  });
  assert.equal(report.state, "failed");
  assert.deepEqual(
    report.violations.map((violation) => [violation.issue, violation.lane]),
    [
      ["lane_debt_names_no_lane", null],
      ["lane_debt_names_no_lane", "renamed_away"],
    ],
  );
});

test("a lane the fixture itself refuses cannot hide behind a debt declaration", () => {
  // A refused key is not "unarmed by anybody" - it is a key the table declares and the fixture cannot answer for, which
  // is the one state a declaration must never be able to cover.
  const report = evaluateLaneReachability({
    lanes: new Set(["broken"]),
    worlds: new Map([["broken", null]]),
    bound: new Set(["broken"]),
    named: new Set(),
    debts: new Map([["broken", "declared unarmed"]]),
  });
  assert.deepEqual(
    report.violations.map((violation) => violation.issue),
    ["lane_key_the_fixture_refuses"],
  );
});

test("a lane named only inside a comment is not reachable", (t) => {
  const root = scratch(t, {
    "tools/claimed.mjs": 'const LANE = "commented_lane";\n',
    "tools/commented.mjs": '// the fixture key "only_in_a_comment" arms nothing\nconst other = 1;\n',
  });
  const { named, filesExamined } = namedLanes({ root, keys: ["commented_lane", "only_in_a_comment"] });
  assert.equal(filesExamined, 2);
  assert.deepEqual([...named], ["commented_lane"]);
});

test("a lane a PowerShell runner passes is reachable, and its `#` comments are not claims", (t) => {
  // Measured: `tools/run-stardew-sleep-modal-probe.ps1` is the only runner that arms three lanes, and it writes them
  // with single quotes in an argument array. Reading only `.mjs`/`.ts` reported two of those as dead lanes a committed
  // runner drives.
  const root = scratch(t, {
    "tools/run-probe.ps1": [
      "# @('--action', 'commented_out') is what an earlier run typed",
      "$prepareArgs += @('--action', 'ps_lane', '--sleep-lifecycle-evidence', $evidence)",
    ].join("\n"),
  });
  const { named } = namedLanes({ root, keys: ["ps_lane", "commented_out"] });
  assert.deepEqual([...named], ["ps_lane"]);
});

test("a root the gate cannot read is refused instead of compared against nothing", async (t) => {
  const empty = scratch(t, {});
  assert.equal((await checkStardewFixtureKeyReachability({ root: empty })).blocked, "fixture_library_missing");

  const noTable = scratch(t, { [FIXTURE_LIBRARY]: "export function other() {}\n" });
  assert.equal((await checkStardewFixtureKeyReachability({ root: noTable })).blocked, "fixture_lane_table_unreadable");

  const noContract = scratch(t, { [FIXTURE_LIBRARY]: library({ sets: { lane: ["move_to_tile"] } }) });
  assert.equal((await checkStardewFixtureKeyReachability({ root: noContract })).blocked, "runner_contract_missing");

  const noBindings = scratch(t, {
    [FIXTURE_LIBRARY]: library({ sets: { lane: ["move_to_tile"] } }),
    [RUNNER_CONTRACT]: "const SOMETHING_ELSE = Object.freeze({});\n",
  });
  assert.equal(
    (await checkStardewFixtureKeyReachability({ root: noBindings })).blocked,
    "runner_binding_table_unreadable",
  );
});

test("a root whose lane is driven passes, and the same root with the driver removed does not", async (t) => {
  // The two readings the defect is made of, on one population: the lane, its world, and only the naming file differing.
  const librarySource = library({ sets: { descent: ["move_to_tile", "enter_mine"] } });
  const named = scratch(t, {
    [FIXTURE_LIBRARY]: librarySource,
    [RUNNER_CONTRACT]: contract([]),
    "tools/run-descent-smoke.mjs": 'const LANE = "descent";\nfixtureScenario(actions, LANE);\n',
  });
  const passing = await checkStardewFixtureKeyReachability({ root: named });
  assert.equal(passing.state, "passed", JSON.stringify(passing.violations, null, 2));
  assert.equal(passing.counts.lanes, 1);
  assert.equal(passing.counts.named, 1);

  const orphaned = scratch(t, { [FIXTURE_LIBRARY]: librarySource, [RUNNER_CONTRACT]: contract([]) });
  const failing = await checkStardewFixtureKeyReachability({ root: orphaned });
  assert.equal(failing.state, "failed");
  assert.deepEqual(
    failing.violations.map((violation) => [violation.issue, violation.lane, violation.world]),
    [["lane_key_no_runner_can_drive", "descent", "native_descent_v1"]],
  );
});

test("a declaration written at a key site expires through the real reading", async (t) => {
  // The pure rule's expiry is falsified above; this drives the same fact from the SOURCE the tree carries, so a marker
  // that no longer applies cannot be kept alive by the part of the gate that reads files.
  const librarySource = library({
    sets: { descent: ["move_to_tile", "enter_mine"] },
    debts: { descent: "no runner drives the descent branch yet" },
  });
  const declared = scratch(t, {
    [FIXTURE_LIBRARY]: librarySource,
    [RUNNER_CONTRACT]: contract([]),
  });
  const declaring = await checkStardewFixtureKeyReachability({ root: declared });
  assert.equal(declaring.state, "passed", JSON.stringify(declaring.violations, null, 2));
  assert.equal(declaring.counts.declaredUnarmed, 1);

  const driven = scratch(t, {
    [FIXTURE_LIBRARY]: librarySource,
    [RUNNER_CONTRACT]: contract([["run-stardew-native-local-player-descent-smoke.mjs", "descent"]]),
  });
  const expired = await checkStardewFixtureKeyReachability({ root: driven });
  assert.deepEqual(
    expired.violations.map((violation) => violation.issue),
    ["lane_debt_outlived_by_reachability"],
  );
  assert.equal(expired.state, "failed");
});

test("the real repository's lane keys are all reachable", async () => {
  const report = await checkStardewFixtureKeyReachability();
  assert.equal(report.blocked, null);
  // The reading is not vacuous: the population IS the fixture's own table and it was read in full.
  assert.ok(report.counts.lanes > 100, `the lane population read ${report.counts.lanes} lane(s)`);
  assert.ok(report.counts.filesExamined > 500, `the scan read ${report.counts.filesExamined} file(s)`);
  assert.deepEqual(report.violations, [], JSON.stringify(report.violations, null, 2));
  // How much of the population is excused is part of the reading, and it is counted from the source rather than pinned:
  // a marker added or retired moves this number, and the gate's own expiry rule decides whether it may stay.
  const { debts, malformed } = laneDebts(readFileSync(path.join(ROOT, FIXTURE_LIBRARY), "utf8"));
  assert.deepEqual(malformed, []);
  assert.equal(report.counts.declaredUnarmed, debts.size);
});

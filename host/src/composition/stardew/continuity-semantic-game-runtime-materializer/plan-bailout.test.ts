import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { readSourceShape } from "../../../test-support/source-shape.test-support.js";
import { planBatchAnswer, type PlanAnswerNode } from "../../../program-status-wait.js";
import {
  PLAN_BAILOUT_LOCAL_SAME_CAUSE_COUNT,
  PLAN_BAILOUT_TERMINAL_PREFIX,
  applyPlanBailout,
  planBailoutCause,
  planBailoutRows,
  planBailoutUnexecuted,
  type PlanBailoutRow,
} from "./plan-bailout.js";

/**
 * `the_plan_stops_on_the_same_cause:<program>` - one blocker, twice over, and the steps behind it were never attempted.
 *
 * <p>
 * THE DEFECT, MEASURED. `multiplayer-loop-dd3a784b` submitted one plan and 17 of its nodes answered `no_reachable_approach`
 * in a row: the leading node was refused, the Mod went on to the next, and every one of them was refused the same way -
 * while that run was also forced into `emote` turns waiting for a program whose every step was already known to be
 * impossible. The plan was written from ONE snapshot: the first refusal was already the answer to the rest.
 * </p>
 *
 * <p>
 * WHAT THIS FILE PINS, both halves:
 * </p>
 * <ul>
 *   <li>THE DEFECT: a journal of seventeen refusals yields NO bail-out at all today unless this rule decides one - i.e. the
 *       answer can only report seventeen failed rows, and nothing cancelled the rest.</li>
 *   <li>THE RULE, IN BOTH DIRECTIONS: two same-cause refusals with nothing proved in between stop the plan; ONE refusal does
 *       not, two different causes do not, and two same-cause refusals with a step that worked between them do not.</li>
 *   <li>THE PERMANENT SINGLE-TILE FACT: `soil_not_diggable:*` is about THAT tile and never stops the rest of the plan.</li>
 *   <li>WHAT WAS NEVER ATTEMPTED: the seam reads the journal BEFORE it stops, and the steps still `pending`/
 *       `awaiting_host_admission` there are the ones the stop cancelled un-attempted - with their own coordinates, never
 *       reported as failures.</li>
 * </ul>
 */

/** The plan's own nodes: the ids the compiler mints, the action each one runs, and the tile it addresses. */
function planNodes(tiles: readonly (readonly [number, number])[]): readonly PlanAnswerNode[] {
  return Object.freeze(
    tiles.map(([x, y], index) =>
      Object.freeze({
        nodeId: `n${String(index + 1).padStart(2, "0")}`,
        actionId: "cut_weeds",
        arguments: Object.freeze({
          x: Object.freeze({ type: "integer", canonicalValue: String(x) }),
          y: Object.freeze({ type: "integer", canonicalValue: String(y) }),
        }),
      }),
    ),
  );
}

/** A journal row, in the Mod's own words: the state, and the code a stopped node answered with. */
function row(
  node: PlanAnswerNode,
  state: string,
  extra: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return { nodeId: node.nodeId, actionId: node.actionId, state, nodeAttempt: 1, admissionAttempt: 1, ...extra };
}

/** The status payload's inner snapshot, which is what `planBatchAnswer` reads. */
function snapshotOf(rows: readonly Readonly<Record<string, unknown>>[]): Readonly<Record<string, unknown>> {
  return {
    programId: "plan_dd3a784b_0000000000000000",
    state: "active",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: rows.length * 4,
    nodes: rows,
  };
}

/** Seventeen tiles a plan queued, each one refused with the same blocker - the measured shape. */
const SEVENTEEN: readonly (readonly [number, number])[] = Object.freeze(
  Array.from({ length: 17 }, (_unused, index) => [45 + (index % 3), 9 + index] as const),
);

test("the_plan_stops_on_the_same_cause: seventeen path refusals are not seventeen attempts", () => {
  const nodes = planNodes(SEVENTEEN);
  // THE DEFECT REPLAYED: today the journal records all seventeen as attempted and failed. Each row is its own tile, and
  // nothing in the plan's own reading says that one refusal answered the other sixteen.
  const attempted = snapshotOf(
    SEVENTEEN.map(([x, y], index) =>
      row(nodes[index]!, "failed", { failureCode: `no_reachable_approach:${String(x)}:${String(y)}` }),
    ),
  );
  const rows = planBailoutRows(nodes, attempted);
  assert.equal(
    rows.length,
    SEVENTEEN.length,
    "the journal lists every step the Mod attempted, which is the defect this unit is against",
  );
  assert.ok(
    rows.every((entry) => entry.state === "failed"),
    "and every one of them is a dispatched step that was refused, so nothing here was cancelled by anything",
  );

  // THE ONE THING THE ANSWER CANNOT SAY TODAY, and the rule that makes it sayable: the cause, and the steps behind it.
  const cause = planBailoutCause(rows);
  assert.ok(cause, "seventeen refusals of one cause must be a bail-out, not seventeen rows to read");
  assert.equal(cause.reasonCode, "no_reachable_approach", "the family is the cause; the tile travels in the code");
  assert.equal(cause.blocker, "path", "and its kind comes from the refusal vocabulary, not from a second table here");
  assert.equal(
    cause.count,
    2,
    "the rule fires at the SECOND refusal - that is the moment the rest became known-wasted",
  );
  assert.equal(cause.nodeId, "n01", "the FIRST refusal is the root cause the rest share");
});

test("one refusal is a step that failed, not a plan to stop", () => {
  const nodes = planNodes([
    [46, 17],
    [47, 17],
    [48, 17],
  ]);
  const rows = planBailoutRows(
    nodes,
    snapshotOf([
      row(nodes[0]!, "failed", { failureCode: "no_reachable_approach:46:17" }),
      row(nodes[1]!, "pending"),
      row(nodes[2]!, "pending"),
    ]),
  );
  assert.equal(
    planBailoutCause(rows),
    null,
    "a single refusal is what `failures` and `nextStep` are for; stopping a plan on it throws away the steps that would work",
  );
});

test("two different causes are two failures, not one bail-out", () => {
  const nodes = planNodes([
    [46, 17],
    [47, 17],
    [48, 17],
  ]);
  const rows = planBailoutRows(
    nodes,
    snapshotOf([
      row(nodes[0]!, "failed", { failureCode: "no_reachable_approach:46:17" }),
      row(nodes[1]!, "rejected", { rejectionCode: "inventory_full" }),
      row(nodes[2]!, "pending"),
    ]),
  );
  assert.equal(planBailoutCause(rows), null, "a path refusal then a pack refusal are unrelated facts about one plan");
});

test("a step that worked in between starts the count again", () => {
  const nodes = planNodes([
    [46, 17],
    [47, 17],
    [48, 17],
  ]);
  const rows = planBailoutRows(
    nodes,
    snapshotOf([
      row(nodes[0]!, "failed", { failureCode: "no_reachable_approach:46:17" }),
      row(nodes[1]!, "succeeded"),
      row(nodes[2]!, "failed", { failureCode: "no_reachable_approach:48:17" }),
    ]),
  );
  assert.equal(
    planBailoutCause(rows),
    null,
    "the middle step changed the world the last one was written against, so the second refusal is a NEW fact",
  );
});

test("a permanent single-tile fact never stops the rest of the plan", () => {
  const nodes = planNodes([
    [63, 17],
    [64, 17],
    [65, 17],
  ]);
  const rows = planBailoutRows(
    nodes,
    snapshotOf([
      row(nodes[0]!, "failed", { failureCode: "soil_not_diggable:occupied:grass" }),
      row(nodes[1]!, "failed", { failureCode: "soil_not_diggable:not_map_diggable" }),
      row(nodes[2]!, "pending"),
    ]),
  );
  assert.equal(
    planBailoutCause(rows),
    null,
    "the ground under one tile says nothing about the next tile: a local refusal is a per-node skip and nothing more",
  );
});

test("a plan whose rows name tiles the world has moved past stops on the second one", async () => {
  // MEASURED `multiplayer-loop-e8cadd54` (session `game-1796414877361-vlhm`, `trace/timeline.jsonl`): one plan wrote
  // `cut_weeds`/`cut_grass` over a reading it had taken before the strip was cleared, and six of its rows answered
  // `tile_target_absent` one after the other over six DIFFERENT tiles (`49,25`, `47,26`, `47,27`, `47,19`, `48,19`, `49,19`,
  // receipts #15-#20, ~7 s apart). Nothing counted them: the code is in no row of the refusal table, so
  // `refusalBlockerClass` answered `null` and the counting below skipped every one of them.
  const tiles = [
    [49, 25],
    [47, 26],
    [47, 27],
    [47, 19],
    [48, 19],
    [49, 19],
  ] as const;
  const nodes = planNodes(tiles);
  const journal = snapshotOf([
    row(nodes[0]!, "rejected", { rejectionCode: "tile_target_absent" }),
    row(nodes[1]!, "rejected", { rejectionCode: "tile_target_absent" }),
    row(nodes[2]!, "pending"),
    row(nodes[3]!, "pending"),
    row(nodes[4]!, "pending"),
    row(nodes[5]!, "awaiting_host_admission"),
  ]);
  const cause = planBailoutCause(planBailoutRows(nodes, journal));
  assert.ok(cause, "six rows of one cause must not read as six attempts of their own");
  assert.equal(cause.reasonCode, "tile_target_absent", "the family is the cause; the tile travels in the detail");
  assert.equal(
    cause.blocker,
    "precondition",
    "the row was read from a world that has moved on, so the steps behind it meet the same refusal",
  );
  assert.equal(
    cause.count,
    2,
    "the rule fires at the SECOND refusal - that is the moment the rest became known-wasted",
  );
  assert.equal(cause.nodeId, "n01", "the FIRST refusal is the root cause the rest share");

  const stops: { programId: string; stopEpoch: number }[] = [];
  const bailout = await applyPlanBailout({
    programId: "plan_e8cadd54_0000000000000000",
    nodes,
    read: async () => journal,
    stop: async (request) => {
      stops.push(request);
      return { code: "stopped" };
    },
    nextStopEpoch: () => 4,
  });
  assert.equal(stops.length, 1, "the plan is stopped once, through the port's own call");
  assert.equal(
    bailout?.reason,
    `${PLAN_BAILOUT_TERMINAL_PREFIX}:tile_target_absent:precondition`,
    "the terminal reason names the code and the kind, so a reader can join it to the Mod's own journal",
  );
  assert.deepEqual(
    bailout?.notExecuted.map((target) => target.tile),
    [
      { x: 47, y: 27 },
      { x: 47, y: 19 },
      { x: 48, y: 19 },
      { x: 49, y: 19 },
    ],
    "the four tiles behind the cause are what the stop cancelled un-attempted, and they keep their coordinates",
  );
});

test("a bare tile and a tile holding something else are two facts, not one cause", () => {
  // The Mod mints two codes because they are two repairs (`DescribeTileTargetMintRefusal`: collapsing them was tried and
  // reverted), so two DIFFERENT blockers in a row are two failures of one plan and nothing more.
  const nodes = planNodes([
    [6, 14],
    [5, 11],
  ]);
  const rows = planBailoutRows(
    nodes,
    snapshotOf([
      row(nodes[0]!, "rejected", { rejectionCode: "tile_target_absent" }),
      row(nodes[1]!, "rejected", { rejectionCode: "tile_target_changed" }),
    ]),
  );
  assert.equal(
    planBailoutCause(rows),
    null,
    "a tile that holds nothing and a tile that holds something else send her to two different places",
  );
});

test("the stop cancels what never ran, and the answer says which steps those are", async () => {
  const nodes = planNodes([
    [46, 17],
    [47, 17],
    [48, 17],
    [49, 17],
  ]);
  const read = snapshotOf([
    row(nodes[0]!, "failed", { failureCode: "no_reachable_approach:46:17" }),
    row(nodes[1]!, "failed", { failureCode: "no_reachable_approach:47:17" }),
    row(nodes[2]!, "pending"),
    row(nodes[3]!, "awaiting_host_admission"),
  ]);
  const stops: { programId: string; stopEpoch: number }[] = [];
  const bailout = await applyPlanBailout({
    programId: "plan_dd3a784b_0000000000000000",
    nodes,
    read: async () => read,
    stop: async (request) => {
      stops.push(request);
      return { code: "stopped" };
    },
    nextStopEpoch: () => 7,
  });
  assert.deepEqual(
    stops,
    [{ programId: "plan_dd3a784b_0000000000000000", stopEpoch: 7 }],
    "the stop is the port's own call",
  );
  assert.ok(bailout, "two same-cause refusals with nothing in between stop the plan");
  assert.equal(
    bailout.reason,
    `${PLAN_BAILOUT_TERMINAL_PREFIX}:no_reachable_approach:path`,
    "the terminal reason names the bail-out, so a reader can tell it from a stop the model asked for",
  );
  assert.deepEqual(
    bailout.notExecuted.map((target) => target.nodeId),
    ["n03", "n04"],
    "the steps that were still waiting are the ones the stop cancelled un-attempted",
  );
  assert.deepEqual(
    bailout.notExecuted.map((target) => target.tile),
    [
      { x: 48, y: 17 },
      { x: 49, y: 17 },
    ],
    "and each one keeps its own coordinates, because the next plan is written from them",
  );
});

test("the steps BEFORE the leading refusal are not claimed as unexecuted", () => {
  const nodes = planNodes([
    [40, 17],
    [46, 17],
    [47, 17],
    [48, 17],
  ]);
  const rows = planBailoutRows(
    nodes,
    snapshotOf([
      row(nodes[0]!, "failed", { failureCode: "inventory_full" }),
      row(nodes[1]!, "failed", { failureCode: "no_reachable_approach:46:17" }),
      row(nodes[2]!, "failed", { failureCode: "no_reachable_approach:47:17" }),
      row(nodes[3]!, "pending"),
    ]),
  );
  const cause = planBailoutCause(rows);
  assert.ok(cause);
  const unexecuted = planBailoutUnexecuted(rows, cause);
  assert.deepEqual(
    unexecuted.map((target) => target.nodeId),
    ["n04"],
    "a step before the cause already ran and answered for itself; only what came after was never attempted",
  );
});

test("a journal the Mod already settled stops nothing", async () => {
  const nodes = planNodes([
    [46, 17],
    [47, 17],
  ]);
  const read = {
    ...snapshotOf([row(nodes[0]!, "succeeded"), row(nodes[1]!, "succeeded")]),
    state: "succeeded",
  };
  const stopped: unknown[] = [];
  const bailout = await applyPlanBailout({
    programId: "plan_done",
    nodes,
    read: async () => read,
    stop: async (request) => {
      stopped.push(request);
      return { code: "stopped" };
    },
    nextStopEpoch: () => 1,
  });
  assert.equal(bailout, null, "nothing failed, so there is nothing to bail out of");
  assert.deepEqual(stopped, [], "and no stop is issued to a plan that finished its work");
  // The batch this seam decided on is the same one the answer publishes, so the two cannot disagree about the rows.
  assert.equal(planBatchAnswer(nodes, read).settled, true);
});

test("the settlement watch decides the same way the held wait does", () => {
  // A WIRING GRANT, deliberately read from the source rather than driven: the watch is a closure inside a 2700-line
  // factory, and what can go wrong here is not the decision (plan-bailout.test.ts drives that seam) but WHICH callers
  // invoke it. Measured multiplayer-loop-e8cadd54: 37 of 39 plan_work calls passed waitMs: 0, so the held wait -
  // then the only caller - never ran, and a plan answered tile_target_absent six times with zero bail-outs recorded.
  //
  // // source-invariant: `applyPlanBailout` is invoked from both `readStatus` (the held wait) and `startSettlementWatch`.
  // // source-expiry: delete this test when the watch's decision has a seam a test can drive with two status readings.
  // The witness is the SOURCE file, and this test runs from `dist-test` as well as from `src`, so the path is found by
  // walking up until the unwritten source is there rather than by assuming which directory it was compiled into.
  let root = import.meta.dirname;
  while (
    !existsSync(
      join(
        root,
        "host/src/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
      ),
    )
  ) {
    const parent = join(root, "..");
    if (parent === root) throw new Error("materializer_source_not_found");
    root = parent;
  }
  // READ AS THE NORMALISED SHAPE, not as raw text: a declaration matched against the file's bytes breaks on a formatter pass
  // (the exact defect `check-source-shape-readers` was written for), so the pattern is matched against the shape the source
  // presents, which is what the test is actually about.
  const { shape: materializer } = readSourceShape(
    join(
      root,
      "host/src/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
    ),
  );
  const invocations = [...materializer.matchAll(/applyPlanBailout\(\{/gu)].length;
  assert.equal(
    invocations,
    2,
    "the held wait and the settlement watch both ask the seam - one caller means most plans never ask",
  );
  const watch = materializer.slice(materializer.indexOf("const startSettlementWatch"));
  assert.match(
    watch.slice(0, watch.indexOf("const submitProgram")),
    /applyPlanBailout\(\{/u,
    "and the watch's is inside the read it already makes, not beside it",
  );
  assert.match(
    materializer.slice(0, materializer.indexOf("const startSettlementWatch")),
    /const watchBailouts = new Map<string, PlanBailout>\(\);/u,
    "a decision is recorded per program, so one watch pass cannot stop the same plan twice",
  );
});

test("a spent reserve answers the plan's next step the same way, so two of them stop it", async () => {
  // `multiplayer-loop-40154cce`: eleven consecutive `cut_weeds` refusals on `insufficient_stamina` with no success
  // between them. The code had no blocker class at all, so the bail-out rule never counted it; with the vocabulary entry
  // (`4d1a3f579`) a spent reserve is a `resource` blocker and the second refusal is the plan's answer.
  const nodes = planNodes([
    [46, 17],
    [47, 17],
    [48, 17],
  ]);
  const rows = planBailoutRows(
    nodes,
    snapshotOf([
      row(nodes[0]!, "failed", { failureCode: "insufficient_stamina" }),
      row(nodes[1]!, "failed", { failureCode: "insufficient_stamina" }),
      row(nodes[2]!, "pending"),
    ]),
  );
  const cause = planBailoutCause(rows);
  assert.ok(cause !== null, "the plan stops instead of swinging a third time");
  assert.equal(cause.reasonCode, "insufficient_stamina");
  assert.equal(cause.nodeId, "n01", "the first refusal is still the root cause");
});

test("a_local_cause_never_stops_a_plan_at_two_and_does_at_the_gate_s_ceiling", () => {
  // `multiplayer-loop-dfa64643` at 191.752–191.760 s: three `sweep_scythe` steps at (47,14), (47,15), (47,16), each answered
  // `sweep_target_not_scythe_work:none`. `local` must not bail out at two - a fact about one tile says nothing about the next -
  // but a plan may not answer the same local fact forever, and this run's own gate reported the longest same-way streak at 6
  // against a ceiling of 5.
  const rowsFor = (count: number): PlanBailoutRow[] =>
    Array.from({ length: count }, (_, index) => ({
      nodeId: `n${String(index)}`,
      actionId: "sweep_scythe",
      state: "refused",
      nodeAttempt: 1,
      admissionAttempt: 1,
      reasonCode: "sweep_target_not_scythe_work:none",
    }));
  assert.equal(planBailoutCause(rowsFor(2)), null, "two local answers are two tiles, not a loop");
  assert.equal(planBailoutCause(rowsFor(4)), null, `below the ceiling of ${String(PLAN_BAILOUT_LOCAL_SAME_CAUSE_COUNT)}`);
  const atCeiling = planBailoutCause(rowsFor(PLAN_BAILOUT_LOCAL_SAME_CAUSE_COUNT));
  assert.ok(atCeiling !== null, "at the ceiling the plan stops");
  assert.equal(atCeiling.blocker, "local");
  assert.equal(atCeiling.reasonCode, "sweep_target_not_scythe_work:none", "the family the counter keyed on, whole");
  assert.equal(atCeiling.count, PLAN_BAILOUT_LOCAL_SAME_CAUSE_COUNT);
});

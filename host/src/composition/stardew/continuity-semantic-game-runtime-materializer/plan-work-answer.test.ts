import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { compilePlanScript, planActionsFromRegistrations } from "../../../games/stardew/tools/body-program-script.js";
import { planBatchAnswer } from "../../../program-status-wait.js";
import type { Snapshot } from "../../../games/stardew/bridge/protocol.js";
import { planWorkAnswer } from "./continuity-semantic-game-runtime-materializer.js";
import type { PlanBailout } from "./plan-bailout.js";
import { planAddressedTiles, planStateDiff } from "./plan-state-diff.js";

/**
 * `a_plan_answer_says_what_failed_together_and_what_changed:<program>` - the plan answer's two halves, as the model reads
 * them.
 *
 * <p>
 * THE DEFECT, MEASURED `multiplayer-loop-dd3a784b`. Two things were wrong with the answer to a plan whose 17 steps all hit
 * the same wall:
 * </p>
 * <ol>
 *   <li>`planFailureGroups` grouped by `actionId` alone, so a plan of eight `cut_weeds` and nine `break_rock` nodes answered
 *       two lines and neither of them named the reason - `no_reachable_approach` appeared nowhere in the answer, and the
 *       fact that 17 steps had ONE cause was unreadable.</li>
 *   <li>The answer carried no diff of the world it changed, so a step that cleared a tile and left bare soil behind said
 *       nothing about it: the next plan was written against a world nobody had described.</li>
 * </ol>
 *
 * <p>
 * WHAT THIS FILE PINS. Failures grouped by the CAUSE (`reasonCode` + blocker class), with the actions that answered it and
 * the tiles those steps addressed; the generic `tileDiff`/`inventoryDiff` over the tiles the plan itself named; and the
 * bail-out's own vocabulary - the steps it cancelled are `notExecuted` with their coordinates, never "failed".
 * </p>
 */

const hostRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const SURFACE = (
  JSON.parse(
    readFileSync(
      resolve(hostRoot, "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
      "utf8",
    ),
  ) as {
    actions: readonly Readonly<{
      actionId: string;
      lifecycle: string;
      kind: string;
      argumentSchema?: Readonly<Record<string, { type: string; enum?: readonly string[] }>>;
      outputFacts?: Readonly<Record<string, string>>;
    }>[];
  }
).actions;

const PLAN_ACTIONS = planActionsFromRegistrations(
  SURFACE.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: action.lifecycle as Parameters<typeof planActionsFromRegistrations>[0][number]["lifecycle"],
      kind: action.kind as Parameters<typeof planActionsFromRegistrations>[0][number]["kind"],
      ...(action.argumentSchema === undefined
        ? {}
        : { descriptor: { argumentSchema: action.argumentSchema, outputFacts: action.outputFacts ?? {} } }),
    }),
  ),
);

/** The world the plan was written against: a strip of weeds and its bare ground, and a pack holding six weeds' worth. */
function world(overrides: Readonly<Record<string, unknown>> = {}): Snapshot {
  return {
    revision: 12,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 45, y: 9 },
    stamina: 100,
    health: 100,
    actionable: true,
    exhausted: false,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: ["move_to_tile"],
    presentationLocale: "zh-CN",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    weedTargets: [{ targetId: "weed_46_17", x: 46, y: 17 }],
    soilTiles: [{ targetId: "soil_46_17", x: 46, y: 17, hoeDirt: false }],
    inventoryItemFacts: [{ slot: 0, qualifiedItemId: "(O)390", displayName: "Stone", stack: 5 }],
    ...overrides,
  } as unknown as Snapshot;
}

/** The plan the caller wrote: one step per tile, and for the first two the action is a different one. */
function compile(tiles: readonly (readonly [number, number])[], actions: readonly string[] = []) {
  const script = tiles
    .map(([x, y], index) => `builder.${actions[index] ?? "move_to_tile"}({ x: ${String(x)}, y: ${String(y)} });`)
    .join("\n");
  const compiled = compilePlanScript({ script }, { snapshot: world(), actions: PLAN_ACTIONS });
  if (compiled.status === "refused") assert.fail(`the surface refused the fixture script: ${compiled.reasonCode}`);
  return compiled as Extract<typeof compiled, { status: "compiled" | "partial" }>;
}

const TILES: readonly (readonly [number, number])[] = Object.freeze(
  Array.from({ length: 17 }, (_unused, index) => [46 + (index % 2), 17 + index] as const),
);

/** The two actions the caller wrote, alternating: one cause, two actions - the shape that made action-grouping wrong. */
const ACTIONS: readonly string[] = Object.freeze(
  Array.from({ length: 17 }, (_unused, index) => (index % 2 === 0 ? "cut_weeds" : "break_rock")),
);

/** The journal the Mod answers with: every step refused, with the tile in the code. */
function refusedJournal(compiled: ReturnType<typeof compile>, state = "failed"): Readonly<Record<string, unknown>> {
  return {
    programId: "plan_dd3a784b_0000000000000000",
    state: "failed",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 70,
    nodes: compiled.program.nodes.map((node, index) => ({
      nodeId: node.nodeId,
      actionId: node.actionId,
      state,
      nodeAttempt: 1,
      admissionAttempt: 1,
      ...(state === "failed"
        ? { failureCode: `no_reachable_approach:${String(TILES[index]![0])}:${String(TILES[index]![1])}` }
        : {}),
    })),
  };
}

function answerWith(options: Readonly<{ bailout?: PlanBailout; before?: Snapshot | null; after?: Snapshot | null }>) {
  const compiled = compile(TILES, ACTIONS);
  const journal = refusedJournal(compiled);
  const answer = planBatchAnswer(compiled.program.nodes, journal);
  return planWorkAnswer({
    compiled,
    programId: "plan_dd3a784b_0000000000000000",
    submitted: "accepted",
    accepted: true,
    answer,
    beside: { waited: false },
    ...(options.bailout === undefined ? {} : { bailout: options.bailout }),
    world: { before: options.before ?? null, after: options.after ?? null },
  });
}

test("a_plan_answer_says_what_failed_together_and_what_changed: failures are grouped by their cause", () => {
  const answer = answerWith({});
  const failures = answer.failures as readonly string[];
  assert.equal(
    failures.length,
    1,
    `seventeen steps of two actions answered ONE cause, so the answer owes one line, got ${JSON.stringify(failures)}`,
  );
  const line = failures[0]!;
  assert.match(line, /no_reachable_approach/u, "the line names the Mod's own code, which is the cause");
  assert.match(line, /path/u, "and the kind of blocker it is, which is what decides whether the rest can run");
  assert.match(line, /× 17/u, "the population that shared it");
  assert.match(line, /cut_weeds/u, "the actions it answered for, because they are what the next plan changes");
  assert.match(line, /break_rock/u);
  assert.match(line, /\(46,17\)/u, "and the coordinates, because a refusal without a tile is a step she cannot find");
  // THE POPULATION IS THE LAST THING ON THE LINE, anchored: a line cut at its ceiling appends `settled_failure_text_capped`
  // AFTER whatever it kept, so a suffix that is merely present can already have been detached from its tiles. The window is
  // chosen from the room the cause, the actions and the suffix leave, so this property is what fails if the tile count goes
  // back to a fixed number.
  assert.match(line, /shown \d+ of 17$/u, "the window states its own population, and the cut cannot fall after it");
  assert.equal(answer.failuresCount, 1, "one cause is one group");
});

test("a_plan_answer_says_what_failed_together_and_what_changed: the answer carries the generic state diff", () => {
  const before = world();
  const after = world({
    revision: 14,
    weedTargets: [],
    soilTiles: [{ targetId: "soil_46_17", x: 46, y: 17, hoeDirt: true }],
    inventoryItemFacts: [
      { slot: 0, qualifiedItemId: "(O)390", displayName: "Stone", stack: 2 },
      { slot: 1, qualifiedItemId: "(O)771", displayName: "Fiber", stack: 4 },
    ],
  });
  const answer = answerWith({ before, after });
  const tileDiff = answer.tileDiff as readonly Readonly<{
    tile: Readonly<{ x: number; y: number }>;
    gained: readonly string[];
    lost: readonly string[];
    changed: readonly Readonly<{
      family: string;
      fields: readonly Readonly<{ field: string; before: unknown; after: unknown }>[];
    }>[];
  }>[];
  assert.ok(Array.isArray(tileDiff), "the answer states which tiles changed, not only which steps failed");
  const changed = tileDiff.find((entry) => entry.tile.x === 46 && entry.tile.y === 17);
  assert.ok(changed, `the tile the plan worked must be in the diff, got ${JSON.stringify(tileDiff)}`);
  assert.deepEqual(changed.lost, ["weedTargets"], "the weed that was there is gone");
  assert.deepEqual(
    changed.changed,
    [{ family: "soilTiles", fields: [{ field: "hoeDirt", before: false, after: true }] }],
    "and the ground under it moved, field by field, with both values - `watered:false->true` is the fact that says she already did it",
  );
  assert.equal(answer.tileDiffCount, 1, "one tile changed");
  assert.equal(answer.tileDiffOmitted, 0);
  assert.deepEqual(
    answer.inventoryDiff,
    {
      gained: [{ item: "(O)771", count: 4 }],
      lost: [{ item: "(O)390", count: 3 }],
    },
    "the pack's own difference, by item id, which no per-action branch could derive",
  );
  // AND A DIFF THAT COULD NOT BE TAKEN SAYS SO rather than reading as "nothing changed".
  const unmeasured = answerWith({ before: null, after });
  assert.equal(unmeasured.tileDiffUnmeasured, "no_before_reading");
  assert.deepEqual(unmeasured.tileDiff, []);
});

test("a_plan_answer_says_what_failed_together_and_what_changed: the bail-out's steps are not executed, not failed", () => {
  const compiled = compile(TILES, ACTIONS);
  const nodes = compiled.program.nodes;
  const journal = {
    ...refusedJournal(compiled, "failed"),
    state: "cancelled",
    nodes: nodes.map((node, index) => ({
      nodeId: node.nodeId,
      actionId: node.actionId,
      state: index < 2 ? "failed" : "cancelled",
      nodeAttempt: index < 2 ? 1 : 0,
      admissionAttempt: index < 2 ? 1 : 0,
      ...(index < 2
        ? { failureCode: `no_reachable_approach:${String(TILES[index]![0])}:${String(TILES[index]![1])}` }
        : {}),
    })),
  };
  const bailout: PlanBailout = Object.freeze({
    reason: "body_program_bailed_out:no_reachable_approach:path",
    reasonCode: "no_reachable_approach",
    blocker: "path",
    nodeId: nodes[0]!.nodeId,
    count: 2,
    notExecuted: Object.freeze(
      nodes.slice(2).map((node, offset) =>
        Object.freeze({
          nodeId: node.nodeId,
          actionId: node.actionId,
          tile: { x: TILES[offset + 2]![0], y: TILES[offset + 2]![1] },
        }),
      ),
    ),
    notExecutedCount: nodes.length - 2,
    stopEpoch: 9,
  });
  const answer = planWorkAnswer({
    compiled,
    programId: "plan_dd3a784b_0000000000000000",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(nodes, journal),
    beside: { waited: false },
    bailout,
    world: { before: null, after: null },
  });
  const presented = answer.bailout as Readonly<Record<string, unknown>>;
  assert.equal(
    presented.reason,
    "body_program_bailed_out:no_reachable_approach:path",
    "the terminal reason is the plan's own",
  );
  assert.equal(presented.blocker, "path");
  assert.equal(presented.notExecutedCount, 15);
  assert.deepEqual(
    (presented.notExecuted as readonly Readonly<{ tile: Readonly<{ x: number; y: number }> }>[]).map(
      (target) => target.tile,
    ),
    TILES.slice(2).map(([x, y]) => ({ x, y })),
    "every step that never ran keeps its own coordinates",
  );
  const failures = answer.failures as readonly string[];
  assert.equal(failures.length, 1, "the two refusals are one cause");
  assert.match(failures[0]!, /× 2/u, "and the answer does not count the fifteen cancelled steps as further refusals");
  assert.match(
    String(answer.executionStateNote ?? ""),
    /body_program_bailed_out/u,
    "the state note names the bail-out, so a halted plan never reads as one still running",
  );
});

test("the diff speaks only about the tiles the plan addressed", () => {
  const before = world({
    weedTargets: [
      { targetId: "weed_46_17", x: 46, y: 17 },
      { targetId: "weed_80_40", x: 80, y: 40 },
    ],
  });
  const after = world({ weedTargets: [], soilTiles: [] });
  const diff = planStateDiff(before, after, planAddressedTiles([{ x: 46, y: 17 }]));
  assert.deepEqual(
    diff.tileDiff.map((entry) => entry.tile),
    [{ x: 46, y: 17 }],
    "a tile the plan never named is not the plan's to report, however much it changed",
  );
  assert.equal(diff.tileDiffCount, 1);
});

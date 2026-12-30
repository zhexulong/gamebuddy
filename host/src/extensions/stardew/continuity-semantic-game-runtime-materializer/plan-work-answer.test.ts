import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compilePlanScript,
  planActionsFromRegistrations,
  PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES,
} from "../tools/body-program-script.js";
import { planBatchAnswer } from "../../../program-status-wait.js";
import type { Snapshot, TileAreaRow } from "../bridge/protocol.js";
import {
  retainTileRead,
  retainTileReads,
  type StardewTileRead,
  type StardewTileWorkspace,
} from "../../../game-connection.js";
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

/**
 * The repository's `host/` root: four directories above this file, in the source tree and in the compiled artifact.
 *
 * The count is the directory's own depth, and it was left at the depth of the flat `host/src/` this suite was written in
 * when the file moved under `extensions/stardew/`: the surface read below answered ENOENT and every test in the file
 * failed at import, which is how a moved test stops measuring anything at all.
 */
const hostRoot = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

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
      /**
       * The snapshot family a step's targets come from, which is the compiler's only declaration of the TILE a step
       * names (`planWorldTileOf`). Carried because the compiler reads it: without it no step addresses a piece of world,
       * so the tile-based edges and the frozen-snapshot diagnostic have nothing to be about.
       */
      targetFamily?: string;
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
        : {
            descriptor: {
              argumentSchema: action.argumentSchema,
              outputFacts: action.outputFacts ?? {},
              ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
            },
          }),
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

/**
 * ONE RECTANGLE THIS SESSION READ, at the revision the Mod answered it for.
 *
 * The tiles sit far enough from the actor that the plan's own snapshot does not re-measure them, so what they carry is
 * the reading as she left it - the case a stale read is, and the one the answer has to state the age of.
 */
function readAt(revision: number, tiles: readonly (readonly [number, number])[]) {
  const rows: TileAreaRow[] = tiles.map(([x, y]) =>
    Object.freeze({
      x,
      y,
      tillable: true,
      occupant: "none",
      occupantKind: "none",
      hoed: false,
      watered: false,
      crop: false,
      passable: true,
      surface: "soil",
      treeSpecies: null,
      treeGrowthStage: null,
      treeMoss: null,
      treeStump: null,
      treeTapped: null,
      detail: null,
      observedAtRevision: revision,
    }),
  );
  const rectangle = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: tiles[0]?.[0] ?? 0,
      y: tiles[0]?.[1] ?? 0,
      w: tiles.length,
      h: 1,
      location: "Farm",
      revision,
      areaLimit: 100,
      rows: Object.freeze(rows),
      omitted: 0,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(rectangle !== null, "an answered rectangle is what the retention keeps");
  return retainTileReads(null, rectangle);
}

/**
 * THE ANSWER TO A PLAN OVER A READING TAKEN AT `revision`, compiled against the world at revision 12.
 *
 * The two revisions are the fixture's whole point: the same plan over the same tiles, once with a reading older than the
 * snapshot it is compiled against (`9`) and once level with it (`12`).
 */
function answerOverReadingAt(revision: number): Readonly<Record<string, unknown>> {
  const compiled = compilePlanScript(
    { script: "for (const t of snapshot.observed) builder.cut_weeds({ x: t.x, y: t.y });" },
    {
      snapshot: world(),
      actions: PLAN_ACTIONS,
      tileWorkspace: readAt(revision, [
        [10, 10],
        [11, 10],
      ]),
    },
  );
  if (compiled.status === "refused") assert.fail(`the fixture script was refused: ${compiled.reasonCode}`);
  return planWorkAnswer({
    compiled: compiled as Extract<typeof compiled, { status: "compiled" | "partial" }>,
    programId: "plan_0000aaaa_0000000000000000",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(compiled.program.nodes, {
      programId: "plan_0000aaaa_0000000000000000",
      state: "succeeded",
      catalogRevision: 1,
      stopEpoch: 0,
      eventHighWater: 2,
      nodes: compiled.program.nodes.map((node) => ({
        nodeId: node.nodeId,
        actionId: node.actionId,
        state: "succeeded",
        nodeAttempt: 1,
        admissionAttempt: 1,
      })),
    }),
    beside: { waited: false },
    world: { before: null, after: null },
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

/**
 * THE FROZEN SNAPSHOT REACHES THE MODEL'S TEXT, which is the only place a diagnostic is worth anything.
 *
 * <p>
 * A submission compiles against ONE snapshot, so a script that clears a tile and then reads that tile again in a second
 * pass is reading the world BEFORE its own step - `2a38ff31` cleared three trees and then skipped exactly those three
 * tiles when it filtered for `occupantKind === "none"` to pick till targets. The compiler names those tiles
 * (`snapshotReadsAfterClear`), and this asserts the ANSWER carries them with their population and with one sentence
 * saying what they mean: a code the model cannot read is not a diagnostic.
 * </p>
 */
function answerAfterClearingAndReadingAgain(): Readonly<Record<string, unknown>> {
  const rows: TileAreaRow[] = [8, 9].flatMap((y) =>
    [30, 31, 32].map((x) =>
      Object.freeze({
        x,
        y,
        tillable: false,
        occupant: "object",
        occupantKind: "tree",
        hoed: false,
        watered: false,
        crop: false,
        passable: false,
        surface: "soil",
        treeSpecies: "Oak",
        treeGrowthStage: 3,
        treeMoss: null,
        treeStump: null,
        treeTapped: null,
        detail: null,
        observedAtRevision: 12,
      }),
    ),
  );
  const tileRead: StardewTileRead | null = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: 30,
      y: 8,
      w: 3,
      h: 2,
      location: "Farm",
      revision: 12,
      areaLimit: 100,
      rows: Object.freeze(rows),
      omitted: 0,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(tileRead !== null, "an answered rectangle is what the retention keeps");
  const tileWorkspace: StardewTileWorkspace = retainTileReads(null, tileRead);
  const script = [
    "const strip = snapshot.observed;",
    'for (const t of strip) { if (t.occupantKind === "tree") builder.chop_tree({ x: t.x, y: t.y }); }',
    "for (const t of strip) {",
    '  if (t.occupantKind === "none" && t.tillable) builder.till_soil({ x: t.x, y: t.y, charge: 0 });',
    "}",
  ].join("\n");
  const compiled = compilePlanScript(
    { script },
    { snapshot: world({ treeChopSourceTargets: [], soilTiles: [] }), actions: PLAN_ACTIONS, tileWorkspace },
  );
  if (compiled.status === "refused") assert.fail(`the fixture script was refused: ${compiled.reasonCode}`);
  const answer = planWorkAnswer({
    compiled: compiled as Extract<typeof compiled, { status: "compiled" | "partial" }>,
    programId: "plan_2a38ff31_0000000000000000",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(compiled.program.nodes, {
      programId: "plan_2a38ff31_0000000000000000",
      state: "succeeded",
      catalogRevision: 1,
      stopEpoch: 0,
      eventHighWater: 2,
      nodes: compiled.program.nodes.map((node) => ({
        nodeId: node.nodeId,
        actionId: node.actionId,
        state: "succeeded",
        nodeAttempt: 1,
        admissionAttempt: 1,
      })),
    }),
    beside: { waited: false },
    world: { before: null, after: null },
  });
  return answer;
}

test("a_plan_answer_says_what_failed_together_and_what_changed: a tile the script cleared and read again is named", () => {
  const answer = answerAfterClearingAndReadingAgain();
  const named = answer.snapshotReadsAfterClear as readonly string[];
  assert.equal(
    answer.snapshotReadsAfterClearCount,
    6,
    "every tree tile the script read again is named in the population",
  );
  assert.equal(named.length, 3, "the list is the answer's own bound, not the population");
  assert.equal(answer.snapshotReadsAfterClearOmitted, 3, "and it says how many did not fit");
  assert.match(
    named[0]!,
    new RegExp(`^${PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES}:cleared=chop_tree;tile=30,8;`, "u"),
    "each line carries the code, the action that cleared the tile and the tile itself",
  );
  assert.match(
    String(answer.staleSnapshotNote ?? ""),
    new RegExp(`${PLAN_READS_A_SNAPSHOT_THE_SCRIPT_CHANGES}.*BEFORE the clear.*next batch`, "u"),
    "the sentence is what a model reads: the code alone does not say what the frozen row means or what to do next",
  );
});

/**
 * WHAT REFRESHES ITSELF AND WHAT NEEDS HER OWN CALL, in the sentence the answer carries.
 *
 * <p>
 * The recorded decision is that a plan answer REPORTS the age of the reading and never re-reads a rectangle she did not
 * ask for - a stale read is a permission, not a promise. That decision is exactly what makes this sentence owed: `snapshot`
 * and its families are read fresh for every plan, so what her own steps changed in the world shows in them, while
 * `snapshot.observed` is not a reading of the world at all but what her own `stardew_observe` calls measured, withdrawn
 * (never updated) where a newer snapshot re-measures a tile. "(no re-observe needed)" said the opposite about the one
 * half that needs exactly that call, so the sentence has to state both halves rather than leave a reader to guess which.
 * </p>
 */
test("the answer says which half of the snapshot refreshes itself and which needs her own observe call", () => {
  const note = String(answerAfterClearingAndReadingAgain().staleSnapshotNote ?? "");
  assert.ok(note.length > 0, "a plan that cleared a tile and then read it again carries this sentence");
  assert.ok(
    !note.includes("no re-observe"),
    `the sentence may not call a re-read unnecessary while \`snapshot.observed\` only moves on her own call: ${note}`,
  );
  assert.match(
    note,
    /`snapshot` is read fresh for every plan/u,
    `the half that refreshes itself - the families her steps changed - is named as refreshed: ${note}`,
  );
  assert.match(
    note,
    /`snapshot\.observed` is not[^.]*only what your own `stardew_observe` measured/u,
    `and the half that does not is named as hers to move, by the call that moves it: ${note}`,
  );
  assert.match(
    note,
    /withdrawn rather than updated/u,
    `and the retraction a newer snapshot makes is stated, so a withdrawn tile is not read as one that moved on its own: ${note}`,
  );
});

/**
 * THE AGE OF THE READING, AGAINST THE REVISION THE PLAN'S OWN SNAPSHOT IS AT.
 *
 * <p>
 * `newestRevision` and `oldestRevision` say which worlds the surviving tiles were read in; `snapshotRevision` says which
 * revision the plan itself is compiled against. Two numbers, and nothing said the reader was owed the subtraction - so a
 * plan over a reading older than its own world read exactly like a plan over a fresh one. Since the answer reports the age
 * rather than re-reading a rectangle she did not ask for, the comparison is the whole of what it can give her.
 * </p>
 */
test("a plan over an older reading states its age against the revision its own snapshot is at", () => {
  const answer = answerOverReadingAt(9);
  const observation = answer.observation as Readonly<Record<string, unknown>>;
  assert.equal(
    observation.newestRevision,
    9,
    `the tiles she is planning over were read at revision 9, got ${JSON.stringify(observation)}`,
  );
  assert.equal(answer.snapshotRevision, 12, "and the plan was compiled against the world at revision 12");
  assert.equal(
    observation.revisionsBehind,
    3,
    "the distance between the two is the ANSWER's subtraction: a reader comparing two numbers by eye is the defect",
  );
  const note = String(observation.readsNote ?? "");
  assert.match(note, /revision 9\b/u, `the sentence names the revision the tiles were read at: ${note}`);
  assert.match(note, /revision 12\b/u, `and the revision the plan's own world is at: ${note}`);
  assert.match(note, /\b3\b/u, `and the distance, stated rather than left to arithmetic: ${note}`);
});

test("a reading taken at the plan's own revision is stated as level with it, not behind it", () => {
  const answer = answerOverReadingAt(12);
  const observation = answer.observation as Readonly<Record<string, unknown>>;
  assert.equal(
    observation.revisionsBehind,
    0,
    "nothing re-measured it, so it is not behind the world it is planned in",
  );
  const note = String(observation.readsNote ?? "");
  assert.match(note, /revision 12\b/u, `the one revision it was read at is named: ${note}`);
  assert.doesNotMatch(note, /behind/u, `a reading level with its world must not read as a stale one: ${note}`);
});

test("a plan answer warns when a coordinate box filtered a radius-6 family and missed tiles outside that radius", () => {
  const rows: TileAreaRow[] = [];
  for (let y = 9; y <= 29; y += 1)
    for (let x = 47; x <= 49; x += 1)
      rows.push({
        x,
        y,
        tillable: true,
        occupantKind: "none",
        occupant: "none",
        hoed: false,
        watered: false,
        crop: false,
        passable: true,
        surface: "dirt",
        treeSpecies: null,
        treeGrowthStage: null,
        treeMoss: null,
        treeStump: null,
        treeTapped: null,
        detail: null,
        observedAtRevision: 12,
      });
  const read = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: 47,
      y: 9,
      w: 3,
      h: 21,
      location: "Farm",
      revision: 12,
      areaLimit: 100,
      rows: Object.freeze(rows),
      omitted: 0,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(read !== null);
  const workspace = retainTileReads(null, read);
  const compiled = compilePlanScript(
    {
      script:
        "const inR = t => t.x >= 47 && t.x <= 49 && t.y >= 9 && t.y <= 29;\n" +
        "for (const s of (snapshot.soilTiles || []).filter(inR)) builder.till_soil({ x: s.x, y: s.y, charge: 0 });",
    },
    {
      snapshot: world({
        tile: { x: 48, y: 18 },
        enabledActionIds: ["till_soil"],
        soilTiles: [{ x: 48, y: 15, hoeDirt: false }],
      }),
      actions: PLAN_ACTIONS,
      tileWorkspace: workspace,
    },
  );
  if (compiled.status === "refused") assert.fail(`unexpected refusal: ${compiled.reasonCode}`);
  const answer = planWorkAnswer({
    compiled: compiled as Extract<typeof compiled, { status: "compiled" | "partial" }>,
    programId: "plan_1_box",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(compiled.program.nodes, {
      programId: "plan_1_box",
      state: "succeeded",
      catalogRevision: 1,
      settled: true,
      timedOut: false,
      waitBound: "until_settled",
    }),
    beside: { waited: false },
    world: { before: null, after: null },
  });
  const note = String(answer.partialRegionNote ?? "");
  assert.match(note, /soilTiles/u);
  assert.match(note, /x47\.\.49,y9\.\.29/u);
  assert.match(note, /x42\.\.54,y12\.\.24/u);
  assert.match(note, /snapshot\.observed/u);
  assert.match(note, /twig -> clear_twig/u);
});

test("a partial plan that dropped duplicate seedTargets rows explains why seedTargets repeated the tile", () => {
  const twoStacksWorld = world({
    tile: { x: 48, y: 15 },
    enabledActionIds: ["plant_seed"],
    inventoryItemFacts: [
      { slot: 7, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds", stack: 10 },
      { slot: 8, qualifiedItemId: "(O)433", displayName: "Coffee Bean", stack: 10 },
    ],
    seedTargets: [
      { targetId: "hoe_48_15", x: 48, y: 15, slot: 7, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds" },
      { targetId: "hoe_48_16", x: 48, y: 16, slot: 7, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds" },
      { targetId: "hoe_48_15", x: 48, y: 15, slot: 8, qualifiedItemId: "(O)433", displayName: "Coffee Bean" },
      { targetId: "hoe_48_16", x: 48, y: 16, slot: 8, qualifiedItemId: "(O)433", displayName: "Coffee Bean" },
    ],
  });
  const compiled = compilePlanScript(
    {
      script:
        "for (const s of (snapshot.seedTargets || [])) builder.plant_seed({ x: s.x, y: s.y, slot: 7, expectedQualifiedItemId: '(O)472', expectedTargetId: s.targetId });",
    },
    { snapshot: twoStacksWorld, actions: PLAN_ACTIONS },
  );
  assert.equal(compiled.status, "partial", `expected partial compile: ${JSON.stringify(compiled)}`);
  const answer = planWorkAnswer({
    compiled: compiled as Extract<typeof compiled, { status: "compiled" | "partial" }>,
    programId: "plan_1_seed_stacks",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(compiled.program.nodes, {
      programId: "plan_1_seed_stacks",
      state: "succeeded",
      catalogRevision: 1,
      settled: true,
      timedOut: false,
      waitBound: "until_settled",
    }),
    beside: { waited: false },
    world: { before: null, after: null },
  });
  const hint = String(answer.hint ?? "");
  assert.match(hint, /seedTargets/u, `expected seedTargets in hint: ${JSON.stringify(answer)}`);
  assert.match(hint, /rows_for_tile=2/u, `expected rows_for_tile=2 in hint: ${hint}`);
  assert.match(hint, /qualifiedItemId/u, `expected qualifiedItemId filter guidance in hint: ${hint}`);
  assert.match(hint, /snapshot\.observed/u, `expected snapshot.observed guidance in hint: ${hint}`);

  // When seedTargets publishes only one row per tile (rows_for_tile=1), the author duplicated the call in the script.
  const authorDup = compilePlanScript(
    {
      script:
        "const s = snapshot.seedTargets[0];\n" +
        "builder.plant_seed({ x: s.x, y: s.y, slot: 7, expectedQualifiedItemId: '(O)472', expectedTargetId: s.targetId });\n" +
        "builder.plant_seed({ x: s.x, y: s.y, slot: 7, expectedQualifiedItemId: '(O)472', expectedTargetId: s.targetId });",
    },
    {
      snapshot: world({
        tile: { x: 48, y: 15 },
        enabledActionIds: ["plant_seed"],
        inventoryItemFacts: [{ slot: 7, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds", stack: 10 }],
        seedTargets: [
          { targetId: "hoe_48_15", x: 48, y: 15, slot: 7, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds" },
        ],
      }),
      actions: PLAN_ACTIONS,
    },
  );
  assert.equal(authorDup.status, "partial", `expected partial compile: ${JSON.stringify(authorDup)}`);
  const dupAnswer = planWorkAnswer({
    compiled: authorDup as Extract<typeof authorDup, { status: "compiled" | "partial" }>,
    programId: "plan_2_dup_call",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(authorDup.program.nodes, {
      programId: "plan_2_dup_call",
      state: "succeeded",
      catalogRevision: 1,
      settled: true,
      timedOut: false,
      waitBound: "until_settled",
    }),
    beside: { waited: false },
    world: { before: null, after: null },
  });
  const dupHint = String(dupAnswer.hint ?? "");
  assert.match(dupHint, /rows_for_tile=1/u, `expected rows_for_tile=1 in hint: ${dupHint}`);
  assert.doesNotMatch(
    dupHint,
    /per held seed stack/u,
    `author duplicate should not blame multi-stack seedTargets: ${dupHint}`,
  );
});

test("a compiled plan that gated on t.targetId over snapshot.observed warns that observed rows have no targetId", () => {
  const rows: TileAreaRow[] = [
    {
      x: 48,
      y: 15,
      tillable: true,
      occupantKind: "weed",
      occupant: "weed",
      hoed: false,
      watered: false,
      crop: false,
      passable: true,
      surface: "dirt",
      treeSpecies: null,
      treeGrowthStage: null,
      treeMoss: null,
      treeStump: null,
      treeTapped: null,
      detail: null,
      observedAtRevision: 12,
    },
    {
      x: 48,
      y: 16,
      tillable: true,
      occupantKind: "none",
      occupant: "none",
      hoed: false,
      watered: false,
      crop: false,
      passable: true,
      surface: "dirt",
      treeSpecies: null,
      treeGrowthStage: null,
      treeMoss: null,
      treeStump: null,
      treeTapped: null,
      detail: null,
      observedAtRevision: 12,
    },
  ];
  const read = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: 48,
      y: 15,
      w: 1,
      h: 2,
      location: "Farm",
      revision: 12,
      areaLimit: 100,
      rows: Object.freeze(rows),
      omitted: 0,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(read !== null);
  const workspace = retainTileReads(null, read);
  const compiled = compilePlanScript(
    {
      script:
        "for (const t of (snapshot.observedOnThisMap || [])) {\n" +
        "  if (t.occupantKind === 'weed' && t.targetId) builder.cut_weeds({ x: t.x, y: t.y, slot: 0 });\n" +
        "  if (t.occupantKind === 'none' && t.tillable && !t.hoed) builder.till_soil({ x: t.x, y: t.y, charge: 0 });\n" +
        "}",
    },
    {
      snapshot: world({
        tile: { x: 48, y: 15 },
        enabledActionIds: ["cut_weeds", "till_soil"],
        toolSlots: [
          { slot: 0, label: "Scythe", upgradeLevel: 0 },
          { slot: 1, label: "Hoe", upgradeLevel: 0 },
        ],
      }),
      actions: PLAN_ACTIONS,
      tileWorkspace: workspace,
    },
  );
  if (compiled.status === "refused") assert.fail(`unexpected refusal: ${compiled.reasonCode}`);
  const answer = planWorkAnswer({
    compiled: compiled as Extract<typeof compiled, { status: "compiled" | "partial" }>,
    programId: "plan_1_observed_target_id",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(compiled.program.nodes, {
      programId: "plan_1_observed_target_id",
      state: "succeeded",
      catalogRevision: 1,
      settled: true,
      timedOut: false,
      waitBound: "until_settled",
    }),
    beside: { waited: false },
    world: { before: null, after: null },
  });
  const hint = String(answer.hint ?? "");
  assert.match(hint, /targetId/u, `expected targetId explanation in answer.hint: ${JSON.stringify(answer)}`);
  assert.match(hint, /observed/u, `expected observed row mention in answer.hint: ${hint}`);
});

test("planNextStep reads reasonDetail when a rejected BodyProgram node omits evidence per ADR-006", () => {
  // Measured `1cc3c8ca`: `break_resource_clump` settled `rejected/tile_target_changed` on `(49,20)` carrying `tree_stump`
  // and `clears_with=chop_tree` in `refusalDetail` (`evidence` absent per ADR-006), while `planNextStep` passed
  // `first.evidence ?? null` and emitted "Nothing the plan library publishes clears what is there".
  const compiled = compilePlanScript(
    { script: "builder.move_to_tile({ x: 49, y: 20 });" },
    {
      snapshot: world({ tile: { x: 49, y: 19 }, enabledActionIds: ["move_to_tile"] }),
      actions: PLAN_ACTIONS,
    },
  );
  if (compiled.status === "refused") assert.fail(`unexpected refusal: ${compiled.reasonCode}`);
  const nodeId = compiled.program.nodes[0]!.nodeId;
  const answer = planWorkAnswer({
    compiled: compiled as Extract<typeof compiled, { status: "compiled" | "partial" }>,
    programId: "plan_201_cf98816856ee0825",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(compiled.program.nodes, {
      programId: "plan_201_cf98816856ee0825",
      state: "failed",
      catalogRevision: 201,
      settled: true,
      timedOut: false,
      waitBound: "until_settled",
      nodes: [
        {
          nodeId,
          state: "rejected",
          rejectionCode: "tile_target_changed",
          refusalDetail:
            "action=break_resource_clump;named_tile=49,20;found=tree_stump;clears_with=chop_tree;remedy=reobserve_the_target_family",
        },
      ],
    }),
    beside: { waited: false },
    world: { before: null, after: null },
  });
  const nextStep = answer.nextStep as { action: string | null; guidance: string } | undefined;
  assert.ok(nextStep, "settled rejection must populate nextStep");
  assert.match(nextStep.guidance, /\(49,20\)/u, "tile coordinate must survive into nextStep guidance");
  assert.match(nextStep.guidance, /tree_stump/u, "live occupant must survive into nextStep guidance");
  assert.match(nextStep.guidance, /chop_tree/u, "owning clearing action must survive into nextStep guidance");
  assert.doesNotMatch(
    nextStep.guidance,
    /Nothing the plan library publishes clears what is there/u,
    "must never claim nothing clears the tile when refusalDetail names clears_with=chop_tree",
  );
});

test("settled planWorkAnswer attaches bounded worldState when post-plan snapshot advances and never exceeds 4096 bytes", () => {
  const before = world({
    revision: 230,
    tile: { x: 64, y: 37 },
    stamina: 138,
    timeOfDay: 1110,
    enabledActionIds: ["move_to_tile"],
  });
  const after = world({
    revision: 269,
    tile: { x: 75, y: 17 },
    stamina: 120,
    timeOfDay: 1120,
    money: 2000,
    enabledActionIds: ["move_to_tile"],
  });
  const compiled = compilePlanScript(
    { script: "builder.move_to_tile({ x: 75, y: 17 });" },
    { snapshot: before, actions: PLAN_ACTIONS },
  );
  if (compiled.status === "refused") assert.fail(`unexpected refusal: ${compiled.reasonCode}`);
  const nodeId = compiled.program.nodes[0]!.nodeId;
  const answer = planWorkAnswer({
    compiled: compiled as Extract<typeof compiled, { status: "compiled" | "partial" }>,
    programId: "plan_230_8ee2eeca3a4f11ac",
    submitted: "accepted",
    accepted: true,
    answer: planBatchAnswer(compiled.program.nodes, {
      programId: "plan_230_8ee2eeca3a4f11ac",
      state: "succeeded",
      catalogRevision: 1,
      settled: true,
      timedOut: false,
      waitBound: "until_settled",
      nodes: [{ nodeId, state: "succeeded", nodeAttempt: 1, admissionAttempt: 1 }],
    }),
    beside: { waited: false },
    world: { before, after },
  });
  assert.equal(typeof answer.worldState, "string", "settled planWorkAnswer must include updated worldState");
  assert.match(String(answer.worldState), /<world-state>/u);
  assert.match(String(answer.worldState), /revision 269/u);
  assert.match(String(answer.worldState), /75, ?17/u);
  assert.ok(
    Buffer.byteLength(JSON.stringify(answer), "utf8") <= 4096,
    "settled planWorkAnswer with worldState must obey MAX_GAME_SNAPSHOT_PROJECTION_BYTES",
  );
});

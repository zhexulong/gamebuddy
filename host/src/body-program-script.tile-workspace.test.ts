import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  type CompiledPlan,
  compilePlanScript,
  planActionsFromRegistrations,
} from "./extensions/stardew/tools/body-program-script.js";
import {
  RETAINED_TILE_READS_PER_MAP,
  RETAINED_TILE_READ_MAPS,
  retainTileRead,
  retainTileReads,
  type StardewTileRead,
  type StardewTileWorkspace,
} from "./game-connection.js";
import type {
  ActionRegistration,
  Snapshot,
  TileAreaResult,
  TileAreaRow,
} from "./extensions/stardew/bridge/protocol.js";

/**
 * A WORKSPACE THAT DOES NOT FORGET THE LAST RECTANGLE.
 *
 * <p>
 * ONE SLOT WAS THE DEFECT. `StardewTileRead` was kept as "the last rectangle this session read", so reading the doorway
 * after the strip REPLACED the strip: the tiles she had named a minute earlier were no longer in `snapshot.observed` and
 * no longer proved anything, and `reads > 1` merely let a refusal say `read_covers=replaced` about the reading it had
 * thrown away. Measured shape: a plan over a three-wide strip was written from one rectangle, and the next plan of the
 * same errand had to read the strip again because the doorway had taken its place.
 * </p>
 *
 * <p>
 * WHAT IS PINNED HERE. The rectangles a session has read are kept PER MAP and merged by revision; a newer reading of one
 * tile wins; a rectangle that does not name a tile never erases it; two maps never merge; the retention's bounds and what
 * they dropped are readable in the plan answer; and a tile the SUBMIT-MOMENT snapshot re-measured is withdrawn and NAMED
 * rather than served as the tree that is no longer there.
 * </p>
 *
 * <p>
 * THE RECORDED DECISION ABOUT `StardewTileRead.revision` IS KEPT: a stale read is a permission, not a promise. Nothing
 * below re-reads a rectangle the model never asked for, and nothing drops a tile merely for being old - only the tiles
 * the entry snapshot itself looked at, at a newer revision, are withdrawn.
 * </p>
 */

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE = (
  JSON.parse(
    readFileSync(
      resolve(hostRoot, "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
      "utf8",
    ),
  ) as {
    actions: readonly Readonly<{
      actionId: string;
      lifecycle: ActionRegistration["lifecycle"];
      kind: ActionRegistration["kind"];
      argumentSchema?: Readonly<Record<string, Readonly<{ type: string; resolvedAtExecution?: boolean }>>>;
      outputFacts?: Record<string, string>;
      resourceTemplate?: Readonly<{ claims: readonly Readonly<{ key: string; value: string }>[] }>;
      targetFamily?: string;
      approach?: { relation: string; withinTiles?: number };
    }>[];
  }
).actions;

const ACTIONS = planActionsFromRegistrations(
  SURFACE.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: action.lifecycle,
      kind: action.kind,
      ...(action.argumentSchema === undefined
        ? {}
        : {
            descriptor: {
              arguments: Object.entries(action.argumentSchema).map(([name, declared]) =>
                Object.freeze({
                  name,
                  type: declared.type,
                  ...(declared.resolvedAtExecution === true ? { resolvedAtExecution: true } : {}),
                }),
              ),
              outputFacts: action.outputFacts ?? {},
              ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
              ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
              ...(action.approach === undefined ? {} : { approach: action.approach }),
            },
          }),
    }),
  ),
);

/**
 * The actor stands at `40,10`, so the snapshot's own families reach `34..46 x 4..16` and nothing else.
 *
 * A tile outside that window is in NO family - the reading the workspace keeps is the only evidence about it - and a
 * tile inside it is a tile the entry snapshot re-measured.
 */
const BASE_SNAPSHOT: Snapshot = {
  revision: 11,
  location: "Farm",
  tile: { x: 40, y: 10 },
  discoveryRadius: 6,
  stamina: 100,
  health: 100,
  actionable: true,
  exhausted: false,
  capabilities: [],
  catalogRevision: 1,
  enabledActionIds: ["remove_fence", "chop_tree", "till_soil"],
  // THE FAMILY THE ACTIONS BELOW ADDRESS, PUBLISHED AND EMPTY: a family the snapshot does not publish at all is
  // "not measured", so her own number would stand and no proof would be required. Empty is the measured silence these
  // cases are about.
  worldObjectTargets: [],
  weedTargets: [],
  treeChopSourceTargets: [],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
};

const RETAINED_AT_MS = 1_700_000_000_000;

/** One row of an answered rectangle, in every field the wire publishes for a tile. */
function tileAreaRow(x: number, y: number, occupantKind: string, revision = 11): TileAreaRow {
  const clear = occupantKind === "none";
  return Object.freeze({
    x,
    y,
    tillable: clear,
    occupant: clear ? "none" : "object",
    occupantKind,
    hoed: false,
    watered: false,
    crop: false,
    passable: clear,
    surface: clear ? "soil" : "stone",
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
    observedAtRevision: revision,
  });
}

/**
 * ONE ANSWERED RECTANGLE as this session keeps it, through the production retention the bridge itself uses.
 *
 * The fixture is the ASSEMBLED answer (`TileAreaResult`), which is what `LocalStardewBridge.tileArea` hands the retention
 * after `readTileAreaPaged` has joined the Mod's pages; the wire's own page/grid shape is the bridge's to prove
 * (`game-tile-rectangle.test.ts`), and what this suite needs is the answer's own accounting to hold.
 */
function readOf(
  rows: readonly TileAreaRow[],
  overrides: Readonly<{ location?: string; revision?: number; reads?: number; atMs?: number }> = {},
): StardewTileRead {
  const xs = rows.map((row) => row.x);
  const ys = rows.map((row) => row.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(...xs) - x + 1;
  const h = Math.max(...ys) - y + 1;
  const answer: TileAreaResult = Object.freeze({
    status: "answered" as const,
    detail: null,
    x,
    y,
    w,
    h,
    location: overrides.location ?? "Farm",
    revision: overrides.revision ?? 11,
    areaLimit: 1024,
    rows: Object.freeze([...rows]),
    omitted: w * h - rows.length,
  });
  assert.equal(
    (answer.rows?.length ?? 0) + answer.omitted,
    answer.w * answer.h,
    "an ASSEMBLED answer accounts for its own box: rows + omitted === w * h",
  );
  const retained = retainTileRead(answer, overrides.reads ?? 1, overrides.atMs ?? RETAINED_AT_MS);
  assert.ok(retained !== null, "an answered rectangle is what the retention keeps");
  return retained;
}

/** The session's workspace after the given rectangles, folded through the production retention. */
function workspaceOf(...rectangles: readonly StardewTileRead[]): StardewTileWorkspace {
  return rectangles.reduce(
    (workspace, rectangle) => retainTileReads(workspace, rectangle),
    undefined as StardewTileWorkspace | undefined,
  ) as StardewTileWorkspace;
}

function compile(script: string, tileWorkspace: StardewTileWorkspace, overrides: Partial<Snapshot> = {}): CompiledPlan {
  return compilePlanScript(
    { script },
    { snapshot: { ...BASE_SNAPSHOT, ...overrides } as Snapshot, actions: ACTIONS, tileWorkspace },
  );
}

function refusalOf(result: CompiledPlan): string {
  if (result.status !== "refused") assert.fail(`expected a refusal, received ${result.status}`);
  return result.reasonCode;
}

/** The program a plan carries, as the coordinates it acts on. */
function tilesOf(result: CompiledPlan): readonly string[] {
  if (result.status === "refused") assert.fail(`expected a plan, received ${result.reasonCode}`);
  return result.program.nodes.map((node) => {
    const x = node.arguments.x;
    const y = node.arguments.y;
    return `${x !== undefined && "canonicalValue" in x ? String(x.canonicalValue) : "?"},${y !== undefined && "canonicalValue" in y ? String(y.canonicalValue) : "?"}`;
  });
}

/** The message a probe script threw, verbatim - how a case reads the exact `snapshot.observed` a script is handed. */
function probeOf(source: string, tileWorkspace: StardewTileWorkspace, overrides: Partial<Snapshot> = {}): string {
  const result = compile(`throw new Error(${source});`, tileWorkspace, overrides);
  assert.equal(result.status, "refused", "a probe plans nothing, so the compile answers its throw");
  return result.status === "refused" ? (result.threw?.message ?? "") : "";
}

/** `remove_fence` declares TWO readings that must be copied, so a tile it names outside the window needs a proof. */
const fenceAt = (x: number, y: number): string =>
  `builder.remove_fence({ x: ${String(x)}, y: ${String(y)}, slot: 0, expectedTargetId: "named_by_hand" });`;

/** The strip loop a plan over ONE read area writes: one body-minted step per tile of `snapshot.observed`. */
const MOW_OBSERVED = "for (const t of snapshot.observed) builder.cut_weeds({ x: t.x, y: t.y });";

/** The same loop over EVERY rectangle this map keeps - the other population, spelled by the field that carries it. */
const MOW_OBSERVED_ON_THIS_MAP = "for (const t of snapshot.observedOnThisMap) builder.cut_weeds({ x: t.x, y: t.y });";

/** The tiles of `snapshot.observed` - the ONE rectangle read last - in the order its answer published them. */
const OBSERVED_TILES = 'snapshot.observed.map((t) => `${t.x},${t.y}@${t.observedAtRevision}`).join("|")';

/** The tiles of `snapshot.observedOnThisMap` - this map's rectangles merged, newer read first. */
const OBSERVED_MAP_TILES = 'snapshot.observedOnThisMap.map((t) => `${t.x},${t.y}@${t.observedAtRevision}`).join("|")';

// THE DEFECT: the strip, then the doorway. The second read used to replace the first, and the tile she had read was gone.
test("a session that reads two rectangles of one map can still name a tile of each", () => {
  const strip = readOf([tileAreaRow(10, 10, "weed")], { revision: 11, reads: 1 });
  const doorway = readOf([tileAreaRow(60, 10, "weed")], { revision: 11, reads: 2 });
  const session = workspaceOf(strip, doorway);
  assert.equal(
    probeOf(OBSERVED_MAP_TILES, session),
    "60,10@11|10,10@11",
    "both rectangles are this map's reading, the newer one first: the doorway did not erase the strip",
  );
  assert.equal(
    probeOf(OBSERVED_TILES, session),
    "60,10@11",
    "and the ONE rectangle read last is its own field: the doorway is what `snapshot.observed` hands over",
  );
  const result = compile(MOW_OBSERVED_ON_THIS_MAP, session);
  if (result.status === "refused") assert.fail(result.reasonCode);
  assert.deepEqual([...tilesOf(result)].sort(), ["10,10", "60,10"], "both tiles she read are in the program");
  assert.equal(
    result.resolvedFromObservationCount,
    4,
    "each step's two readings were answered by the rectangle that proved its tile",
  );
  // AND THE SECOND READ ALONE IS THE OLD ANSWER: the doorway's rectangle proves nothing about the strip's tile, which is
  // exactly the state the single slot left the session in.
  assert.equal(
    probeOf(OBSERVED_MAP_TILES, workspaceOf(doorway)),
    "60,10@11",
    "one slot would have kept only the doorway",
  );
});

// A NEWER READING OF ONE TILE WINS, and the tile says which reading it came from.
test("the same tile read twice keeps the newer revision, and the merged row says so", () => {
  const older = readOf([tileAreaRow(10, 10, "stone", 7)], { revision: 7, reads: 1 });
  const newer = readOf([tileAreaRow(10, 10, "none", 9)], { revision: 9, reads: 2 });
  const observed = probeOf(
    "`${snapshot.observedOnThisMap.length}/${snapshot.observedOnThisMap[0].occupantKind}/${snapshot.observedOnThisMap[0].observedAtRevision}`",
    workspaceOf(older, newer),
  );
  assert.equal(observed, "1/none/9", "one entry per tile, carrying the newer reading's own revision");
});

/**
 * A TILE IS ONE ROW, HOWEVER MANY READS COVERED IT - AND A TILE NO LONGER READ IS GONE.
 *
 * <p>
 * THE PER-TILE CONTRACT of the merge: the rows that stand for one tile are the ones from the NEWEST reading that covered
 * it, so three reads of a tile are ONE entry (not three), and the entry carries the last reading's revision. A tile read
 * again with its occupant gone is gone too - the older row may not survive beside the newer one, which is what would put
 * a stone and a cleared tile in the same answer and let a plan act on the stone.
 * </p>
 * <p>
 * A RECTANGLE READ PUBLISHES ONE ROW PER TILE (`TileAreaResult.rows` satisfies `rows + omitted === w * h`), so "several
 * rows for one tile" can only be several READS of that tile - which is the case pinned here, and the one that multiplied
 * a reading into a refusal when it was wrong.
 * </p>
 */
test("one tile read three times is one row, and the reading it replaced does not survive", () => {
  const first = readOf([tileAreaRow(10, 10, "stone", 7)], { revision: 7, reads: 1 });
  const second = readOf([tileAreaRow(10, 10, "stone", 8)], { revision: 8, reads: 2 });
  const third = readOf([tileAreaRow(10, 10, "none", 9)], { revision: 9, reads: 3 });
  assert.equal(
    probeOf(OBSERVED_MAP_TILES, workspaceOf(first, second, third)),
    "10,10@9",
    "three reads of one tile are one entry, carrying the newest revision - never three rows of a reading already replaced",
  );
  // AND THE OCCUPANT THE NEWEST READ DID NOT FIND IS NOT IN IT: the stone the first two reads saw is gone from the row a
  // plan loops, not merely re-dated.
  assert.equal(
    probeOf(
      'snapshot.observedOnThisMap.filter((t) => t.occupantKind === "stone").length',
      workspaceOf(first, second, third),
    ),
    "0",
    "a stack that is genuinely gone must not survive an older read",
  );
});

test("two maps never merge: a reading proves nothing about the other map's tiles", () => {
  const farm = readOf([tileAreaRow(10, 10, "weed")], { location: "Farm", revision: 11, reads: 1 });
  const mine = readOf([tileAreaRow(20, 20, "stone")], { location: "UndergroundMine1", revision: 11, reads: 2 });
  const session = workspaceOf(farm, mine);
  assert.equal(
    refusalOf(compile(fenceAt(20, 20), session, { location: "Farm" })),
    "plan_script_target_outside_the_read:worldObjectTargets:20,20:read_covers=1",
    "the mine's rectangle is not the Farm's reading, so it does not prove a Farm tile",
  );
  assert.equal(probeOf(OBSERVED_TILES, session, { location: "Farm" }), "10,10@11", "the Farm keeps its own reading");
  assert.equal(
    probeOf(OBSERVED_MAP_TILES, session, { location: "UndergroundMine1" }),
    "20,20@11",
    "and the mine reads its own, while the Farm's sits beside it",
  );
});

test("a plan that reads the observation on a map with no reading is told which map was read", () => {
  const farm = readOf([tileAreaRow(10, 10, "twig")], { location: "Farm", revision: 11, reads: 1 });
  for (const field of ["observed", "observedOnThisMap"])
    assert.equal(
      refusalOf(
        compile(
          `for (const t of snapshot.${field}) builder.till_soil({ x: t.x, y: t.y, charge: 0 });`,
          workspaceOf(farm),
          { location: "UndergroundMine1" },
        ),
      ),
      "plan_observed_is_from_another_map:Farm:UndergroundMine1:next_step=observe_here",
      `both rectangle fields are this map's reading, so neither can hand over another map's tiles: ${field}`,
    );
});

// THE RETENTION AND ITS BOUND, readable in the answer: how many rectangles this map keeps, the bound, the session's own
// count, and the oldest and newest revision the surviving reading came from.
test("the plan answer names the revision(s) it read and the retention's bound", () => {
  const older = readOf([tileAreaRow(10, 10, "weed", 7)], { revision: 7, reads: 1 });
  const newer = readOf([tileAreaRow(60, 10, "weed", 9)], { revision: 9, reads: 2 });
  const result = compile(MOW_OBSERVED, workspaceOf(older, newer));
  if (result.status === "refused") assert.fail(result.reasonCode);
  assert.deepEqual(result.observation, {
    location: "Farm",
    tiles: 2,
    reads: 2,
    newestRevision: 9,
    oldestRevision: 7,
    rectanglesKept: 2,
    rectanglesBound: RETAINED_TILE_READS_PER_MAP,
    rectanglesDropped: 0,
    superseded: [],
    supersededCount: 0,
  });
});

// THE BOUND IS A BOUND: it drops the oldest rectangle of the map and counts it, so a tile it took is a named absence
// rather than a reading the plan believed it still had.
test("the retention keeps a bounded number of rectangles per map, and says how many it dropped", () => {
  const rectangles = [0, 1, 2, 3, 4].map((offset) =>
    readOf([tileAreaRow(2 + offset * 10, 10, "weed")], { revision: 11, reads: offset + 1 }),
  );
  const session = workspaceOf(...rectangles);
  assert.equal(session.maps.length, 1, "every rectangle was read on the same map");
  assert.equal(session.maps[0]?.rectangles.length, RETAINED_TILE_READS_PER_MAP);
  assert.equal(session.maps[0]?.droppedRectangles, 1);
  assert.equal(session.reads, 5, "the session's own count is not what the bound trims");
  assert.equal(
    probeOf(OBSERVED_MAP_TILES, session),
    "42,10@11|32,10@11|22,10@11|12,10@11",
    "the newest four rectangles are the reading, and the fifth is not",
  );
  assert.equal(
    refusalOf(compile(fenceAt(2, 10), session)),
    "plan_script_target_outside_the_read:worldObjectTargets:2,10:read_covers=4",
    "the dropped rectangle's tile is gone, so no reading covers it",
  );
});

test("the retention keeps a bounded number of maps, most recently read first", () => {
  const maps = Array.from({ length: RETAINED_TILE_READ_MAPS + 1 }, (_, index) =>
    readOf([tileAreaRow(2, 10, "twig")], { location: `Map${String(index)}`, revision: 11, reads: index + 1 }),
  );
  const session = workspaceOf(...maps);
  assert.equal(session.maps.length, RETAINED_TILE_READ_MAPS);
  assert.equal(session.droppedMaps, 1);
  assert.equal(session.maps[0]?.location, `Map${String(RETAINED_TILE_READ_MAPS)}`, "the newest map is first");
  assert.equal(
    session.maps.some((map) => map.location === "Map0"),
    false,
    "the least recently read map is the one the bound dropped",
  );
});

// THE ZOMBIE VIEW, WHICH A PURE MERGE WOULD BE. A tile read as a tree, and a later receipt that cleared it, arrive as a
// NEWER entry snapshot: inside that snapshot's own radius the tile was re-measured, so the kept row is withdrawn - the
// batch written after the clear cannot chop the tree it no longer holds - and the withdrawal is named in the answer.
test("a tile the entry snapshot re-measured is withdrawn from the reading, never served as the old tree", () => {
  const read = readOf([tileAreaRow(40, 12, "tree", 7), tileAreaRow(10, 10, "weed", 7)], { revision: 7, reads: 1 });
  const session = workspaceOf(read);
  const chopTrees =
    'for (const t of snapshot.observedOnThisMap) { if (t.occupantKind === "tree") builder.chop_tree({ x: t.x, y: t.y }); }';
  // THE BATCH WRITTEN AFTER THE CLEAR finds no tree: the row she read was withdrawn by the snapshot that re-measured it.
  assert.equal(
    refusalOf(compile(chopTrees, session, { revision: 9 })),
    "plan_script_empty_no_builder_call",
    "the loop ran over the surviving reading, found no tree, and called the builder for nothing - no chop of that tile is " +
      "written again",
  );
  // AND AT THE READING'S OWN REVISION the same loop DOES write the chop, which is what the remembered row was for: the
  // withdrawal is the newer snapshot's statement, never a policy about age.
  const sameRevision = compile(chopTrees, session, { revision: 7 });
  if (sameRevision.status === "refused") assert.fail(sameRevision.reasonCode);
  assert.deepEqual(tilesOf(sameRevision), ["40,12"], "nothing re-measured it, so the reading still stands");
  assert.equal(
    probeOf(OBSERVED_MAP_TILES, session, { revision: 9 }),
    "10,10@7",
    "the near tile is withdrawn and the far one survives: the snapshot re-measured only what its radius covers",
  );
  const result = compile(MOW_OBSERVED_ON_THIS_MAP, session, { revision: 9 });
  if (result.status === "refused") assert.fail(result.reasonCode);
  assert.deepEqual(tilesOf(result), ["10,10"], "the next plan acts on what is still proved, never on the old tree");
  assert.deepEqual(result.observation.superseded, ["40,12@7"], "the answer names the withdrawal, with its revision");
  assert.equal(result.observation.supersededCount, 1);
  assert.equal(result.observation.tiles, 1);
  assert.equal(result.observation.reads, 1);
});

test("a reading at the snapshot's own revision is not withdrawn: nothing re-measured it", () => {
  const read = readOf([tileAreaRow(40, 12, "tree")], { revision: 11, reads: 1 });
  assert.equal(
    probeOf(OBSERVED_TILES, workspaceOf(read)),
    "40,12@11",
    "the entry snapshot is the same revision the rectangle was read at, so the reading is the current one",
  );
});

test("a reading whose every tile the entry snapshot re-measured says replaced, not that she never read", () => {
  const read = readOf([tileAreaRow(40, 12, "tree", 7)], { revision: 7, reads: 1 });
  for (const field of ["observed", "observedOnThisMap"])
    assert.equal(
      refusalOf(
        compile(`for (const t of snapshot.${field}) builder.cut_weeds({ x: t.x, y: t.y });`, workspaceOf(read), {
          revision: 9,
        }),
      ),
      "plan_reads_an_observation_this_snapshot_replaced:1tiles:read_at_revision=7:snapshot_revision=9:next_step=observe_here",
      `"you read here and this snapshot re-measured it" is not "you never read": ${field}`,
    );
});

/**
 * THE MEASURED DAY: a plan looped `snapshot.observed` expecting the rectangle it had just read, and covered the farm.
 *
 * <p>
 * `multiplayer-loop-f67a3061`, round 29: after several rectangle reads the script was
 * `for (const t of snapshot.observed) { builder.till_soil(...) }` with no guard - the strip it meant was three columns
 * wide, and the submission carried the whole map: stamina 192 to 22, 120 tills, no room left to sow. The field it read
 * was the MAP, under a name a caller who had just read one area could only read as that area.
 * </p>
 * <p>
 * WHAT IS PINNED HERE IS THE NAME, NOT A HINT. Two fields, two populations: `snapshot.observed` is the ONE rectangle read
 * last, and `snapshot.observedOnThisMap` says in its own name that it is every rectangle this map has been read for - so
 * the loop above covers the strip, and a plan over the whole map is the one that spells the map.
 * </p>
 */
test("one loop over `snapshot.observed` covers the rectangle read last, not every rectangle this map has seen", () => {
  const strip = Array.from({ length: 60 }, (_, index) =>
    tileAreaRow(10 + (index % 3), 10 + Math.floor(index / 3), "none"),
  );
  const session = workspaceOf(
    readOf(strip, { revision: 11, reads: 1 }),
    readOf([tileAreaRow(60, 10, "none"), tileAreaRow(61, 10, "none"), tileAreaRow(62, 10, "none")], {
      revision: 11,
      reads: 2,
    }),
  );
  const measured = compile(MOW_OBSERVED, session);
  if (measured.status === "refused") assert.fail(measured.reasonCode);
  assert.deepEqual(
    tilesOf(measured),
    ["60,10", "61,10", "62,10"],
    "the loop the model wrote covers the rectangle it had just read - three tiles, not the map's sixty-three",
  );
  const wholeMap = compile(MOW_OBSERVED_ON_THIS_MAP, session);
  if (wholeMap.status === "refused") assert.fail(wholeMap.reasonCode);
  assert.equal(
    tilesOf(wholeMap).length,
    63,
    "and the map's own reading is one field away, spelled as the map: every rectangle this session read on it",
  );
});

/**
 * THE SAME STRIP, SAID TWO WAYS, which is what makes the two fields a choice rather than a coin: a plan that means the
 * strip out of the map's reading says so with its own guard, and a plan written straight after reading the strip means it
 * by reading the field that holds that one rectangle.
 */
test("a guarded loop over the map's reading and an unguarded loop over the last rectangle name the same strip", () => {
  const strip = Array.from({ length: 60 }, (_, index) =>
    tileAreaRow(10 + (index % 3), 10 + Math.floor(index / 3), "none"),
  );
  const doorway = readOf([tileAreaRow(60, 10, "none")], { revision: 11, reads: 2 });
  const session = workspaceOf(readOf(strip, { revision: 11, reads: 1 }), doorway);
  const guarded = compile(
    "for (const t of snapshot.observedOnThisMap) { if (t.x < 60) builder.cut_weeds({ x: t.x, y: t.y }); }",
    session,
  );
  if (guarded.status === "refused") assert.fail(guarded.reasonCode);
  const justRead = compile(MOW_OBSERVED, workspaceOf(readOf(strip, { revision: 11, reads: 1 })));
  if (justRead.status === "refused") assert.fail(justRead.reasonCode);
  assert.deepEqual(
    [...tilesOf(guarded)].sort(),
    [...tilesOf(justRead)].sort(),
    "the caller's own guard over the map's reading selects the strip, and the rectangle it just read IS the strip",
  );
  assert.equal(tilesOf(justRead).length, 60, "the strip's sixty tiles, and nothing of the doorway read after it");
  // AND THE UNGUARDED LOOP OVER THE MIXED SESSION IS THE DOORWAY, not the strip and not the map: the two fields are the
  // difference the guard is written against.
  const mixed = compile(MOW_OBSERVED, session);
  if (mixed.status === "refused") assert.fail(mixed.reasonCode);
  assert.deepEqual(
    tilesOf(mixed),
    ["60,10"],
    "the reader that means the map writes the guard; this one read the doorway",
  );
});

/**
 * AN EMPTY SELECTION BESIDE A POPULATED MAP IS A STATED LOSS, not a reading nobody made.
 *
 * The newest rectangle is the one a snapshot can withdraw WHOLE (it is the read next to the actor), and the map's older
 * rectangles survive outside the snapshot's radius. `snapshot.observed` then refuses by name - the tile was read and this
 * snapshot re-measured it - while `snapshot.observedOnThisMap` still answers the far reading, which is the difference the
 * two fields exist to keep.
 */
test("a selection this snapshot withdrew whole refuses by name while the map's reading still answers", () => {
  const session = workspaceOf(
    readOf([tileAreaRow(10, 10, "weed", 7)], { revision: 7, reads: 1 }),
    readOf([tileAreaRow(40, 12, "tree", 7)], { revision: 7, reads: 2 }),
  );
  assert.equal(
    refusalOf(compile(MOW_OBSERVED, session, { revision: 9 })),
    "plan_reads_an_observation_this_snapshot_replaced:1tiles:read_at_revision=7:snapshot_revision=9:next_step=observe_here",
    "the rectangle read last is the one the snapshot re-measured, and one tile of one read is what it says",
  );
  const mapped = compile(MOW_OBSERVED_ON_THIS_MAP, session, { revision: 9 });
  if (mapped.status === "refused") assert.fail(mapped.reasonCode);
  assert.deepEqual(
    tilesOf(mapped),
    ["10,10"],
    "the rectangle outside the snapshot's radius still stands, and the map's field is where it is read from",
  );
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  type CompiledPlan,
  compilePlanScript,
  planActionsFromRegistrations,
} from "./extensions/stardew/tools/body-program-script.js";
import { retainTileRead, retainTileReads, type StardewTileRead, type StardewTileWorkspace } from "./game-connection.js";
import type {
  ActionRegistration,
  Snapshot,
  TileAreaResult,
  TileAreaRow,
} from "./extensions/stardew/bridge/protocol.js";

/**
 * AN OBSERVATION BELONGS TO THE MAP IT WAS READ ON.
 *
 * <p>
 * MEASURED (`multiplayer-loop-e8cadd54`, day 3): the rectangle she read before walking into the mine was a Farm patch, and
 * the plan she wrote on `UndergroundMine1` looped `snapshot.observed` and named the Farm's own stones - `43,8`, `42,9`,
 * `43,10` - each answered `tile_target_absent`. A plan compiled on one map executed another map's coordinates, because
 * the single-tile proof refuses a read whose `location` is not the snapshot's (`planReadProof`) while the loop handed the
 * same rows over unconditionally.
 * </p>
 * <p>
 * WHAT IS PINNED. A read of another map is refused AT THE READ, in a name of its own
 * (`plan_observed_is_from_another_map:<read>:<current>`), because "you never read a rectangle" and "the rectangle you read
 * was another map" are different mistakes with different repairs - observe here, versus observe at all. It is never an
 * empty list: an empty list loops zero times and is answered `plan_script_empty_no_builder_call`, a refusal about a plan
 * that composed nothing, which is exactly the answer this run could not read. And the negative: a plan that never
 * mentions `snapshot.observed` is not touched by the map the session last read, and a same-map read hands over its rows
 * with the revision and clock the answer carried.
 * </p>
 */

const REGISTRATIONS: readonly ActionRegistration[] = Object.freeze([
  Object.freeze({
    actionId: "cut_weeds",
    familyId: "fixture_family",
    identityVersion: 1,
    lifecycle: "published" as const,
    kind: "execution" as const,
    descriptor: Object.freeze({
      arguments: Object.freeze([
        Object.freeze({ name: "x", type: "integer" }),
        Object.freeze({ name: "y", type: "integer" }),
      ]),
      outputFacts: Object.freeze({}),
      resourceTemplate: Object.freeze({
        claims: Object.freeze([Object.freeze({ key: "tool:scythe", value: "AnyUpgrade" })]),
      }),
    }),
  }),
]);

const ACTIONS = planActionsFromRegistrations(REGISTRATIONS);

type PlanNode = Extract<CompiledPlan, { status: "compiled" }>["program"]["nodes"][number];

const BASE_SNAPSHOT: Snapshot = {
  revision: 11,
  location: "Farm",
  tile: { x: 30, y: 10 },
  discoveryRadius: 6,
  stamina: 100,
  health: 100,
  actionable: true,
  exhausted: false,
  capabilities: [],
  catalogRevision: 1,
  enabledActionIds: ["cut_weeds"],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
};

/** The Farm tiles the measured plan named, as the stone the rectangle answer carried for them. */
const FARM_STONES: readonly Readonly<{ x: number; y: number }>[] = Object.freeze([
  Object.freeze({ x: 43, y: 8 }),
  Object.freeze({ x: 42, y: 9 }),
  Object.freeze({ x: 43, y: 10 }),
]);

/** One row of an answered rectangle, in the facts the wire publishes for a tile. */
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
 * ONE ANSWERED RECTANGLE, and the session's workspace after it - through the PRODUCTION retention.
 *
 * The answer is the ASSEMBLED one (`TileAreaResult`), which is what `LocalStardewBridge.tileArea` hands the retention after
 * `readTileAreaPaged` has joined the Mod's pages; the map on the read is the map the Mod stated, never a test's own word
 * for it, and the answer's own accounting (`rows + omitted === w * h`) is what keeps the fixture whole.
 */
function workspaceOf(location: string, rows: readonly TileAreaRow[], revision = 11): StardewTileWorkspace {
  const retained: StardewTileRead | null = readOf(location, rows, revision);
  assert.ok(retained !== null, "an answered rectangle is what the retention keeps");
  return retainTileReads(null, retained);
}

function readOf(location: string, rows: readonly TileAreaRow[], revision = 11): StardewTileRead | null {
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
    location,
    revision,
    areaLimit: 1024,
    rows: Object.freeze([...rows]),
    omitted: w * h - rows.length,
  });
  assert.equal(
    (answer.rows?.length ?? 0) + answer.omitted,
    answer.w * answer.h,
    "an ASSEMBLED answer accounts for its own box: rows + omitted === w * h",
  );
  return retainTileRead(answer, 1, 1_700_000_000_000);
}

/** The Farm rectangle the measured session read before it went underground. */
function farmStonesWorkspace(revision = 11): StardewTileWorkspace {
  return workspaceOf(
    "Farm",
    FARM_STONES.map((tile) => tileAreaRow(tile.x, tile.y, "stone", revision)),
    revision,
  );
}

const OBSERVED_LOOP = "for (const tile of snapshot.observed) builder.cut_weeds({ x: tile.x, y: tile.y });";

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

function nodesOf(result: CompiledPlan): readonly PlanNode[] {
  if (result.status === "refused") assert.fail(`expected a plan, received ${result.reasonCode}`);
  return result.program.nodes;
}

/** The program a plan carries, as the coordinates it acts on - the reading a map mix-up has to survive either way. */
function tilesOf(result: CompiledPlan): readonly string[] {
  return nodesOf(result).map((node) => {
    const x = node.arguments.x;
    const y = node.arguments.y;
    return `${x !== undefined && "canonicalValue" in x ? String(x.canonicalValue) : "?"},${y !== undefined && "canonicalValue" in y ? String(y.canonicalValue) : "?"}`;
  });
}

test("a loop over an observation read on another map is refused, and the refusal names both maps", () => {
  const farm = farmStonesWorkspace();
  assert.equal(
    farm.maps[0]?.rectangles[0]?.rows.length,
    FARM_STONES.length,
    "the read the plan would have looped carried three tiles",
  );
  const result = compile(OBSERVED_LOOP, farm, { location: "UndergroundMine1" });
  assert.equal(
    refusalOf(result),
    "plan_observed_is_from_another_map:Farm:UndergroundMine1:next_step=observe_here",
    "the read is refused for the map it belongs to, with the read that fixes it, not for a rectangle nobody read",
  );
  // THE THREE FARM COORDINATES THE MEASURED PLAN NAMED. They are on the other map, so no node may be written from them -
  // and the refusal above is the only answer, because this compile produced no program to read them from.
  assert.equal(FARM_STONES.map((tile) => `${tile.x},${tile.y}`).join(" "), "43,8 42,9 43,10");
});

test("a loop over a read on the OTHER cabin of the same kind is refused, because the published word tells them apart", () => {
  // THE WORD IS LOAD-BEARING. The Mod publishes a place's word plus an ordinal when its type has more than one instance
  // (`ExecutionManager.LocationLabel`: `Cabin 1`, `Cabin 2`), because two cabins are two maps with two sets of tiles. One
  // word for both would make this refusal unreachable - her plan would iterate cabin A's rows while she stood in cabin B,
  // and nothing would say "that was another map". MEASURED `multiplayer-loop-80299603`: the wire published the interior's
  // `NameOrUniqueName` (`FarmHouse17ffe2be-…`), which was unique but unreadable; the fix keeps it readable AND unique.
  const cabinOne = workspaceOf(
    "Cabin 1",
    FARM_STONES.map((tile) => tileAreaRow(tile.x, tile.y, "stone", 11)),
  );
  assert.equal(
    refusalOf(compile(OBSERVED_LOOP, cabinOne, { location: "Cabin 2" })),
    "plan_observed_is_from_another_map:Cabin 1:Cabin 2:next_step=observe_here",
    "the refusal names both words, and they are two maps only because the publication kept them apart",
  );
  // AND ON ITS OWN MAP THE SAME READ IS THE PROGRAM: the ordinal is a name, not a barrier.
  assert.deepEqual(
    tilesOf(compile(OBSERVED_LOOP, cabinOne, { location: "Cabin 1" })),
    ["43,8", "42,9", "43,10"],
    "the cabin's own rows compile where they were read",
  );
});

test("a plan that never reads the observation compiles the same nodes on either map's read", () => {
  // THE NEGATIVE THE BINDING MUST KEEP: the map of the LAST rectangle read is not a fact about a plan that loops a
  // published family instead. Same script, same crop rows, and only the snapshot's own location differs - the nodes are
  // the same program, which is what "the observation is a getter nobody read" means.
  const script = "for (const crop of snapshot.cropTargets) builder.cut_weeds({ x: crop.x, y: crop.y });";
  const crops = [
    { targetId: "crop_a", x: 48, y: 10, cropId: "472", displayName: "Parsnip" },
    { targetId: "crop_b", x: 48, y: 11, cropId: "472", displayName: "Parsnip" },
  ];
  const farm = farmStonesWorkspace();
  const onFarm = compile(script, farm, { location: "Farm", cropTargets: crops });
  const inMine = compile(script, farm, { location: "UndergroundMine1", cropTargets: crops });
  assert.deepEqual(tilesOf(onFarm), ["48,10", "48,11"], "the family's own rows are the program");
  assert.deepEqual(
    tilesOf(inMine),
    tilesOf(onFarm),
    "a plan that never read `snapshot.observed` is not refused for the map the last rectangle was read on",
  );
  assert.deepEqual(
    nodesOf(inMine).map((node) => node.nodeId),
    nodesOf(onFarm).map((node) => node.nodeId),
    "and the ids are the same program's, not a second compile of a different one",
  );
});

test("a read of this map hands its rows over with the revision and the clock the answer carried", () => {
  const farm = farmStonesWorkspace(3);
  const result = compile(OBSERVED_LOOP, farm, { location: "Farm" });
  assert.deepEqual(tilesOf(result), ["43,8", "42,9", "43,10"], "the rectangle's own tiles, on the map it was read on");
  // THE ROWS KEEP THEIR OWN READING: the revision and the clock a plan knows the age of its observation by travel per
  // entry, so a same-map bind is byte-for-byte the one this binding has always handed over.
  const probe = compile(
    "throw new Error(`${snapshot.observed.length}/${snapshot.observed[0].observedAtRevision}/${snapshot.observed[0].observedAtMs}`);",
    farm,
    { location: "Farm" },
  );
  assert.equal(probe.status, "refused", "the probe plans nothing, so the compile answers its throw");
  assert.equal(
    probe.status === "refused" ? probe.threw?.message : "",
    "3/3/1700000000000",
    "one entry per tile, each carrying the answer's revision and the Host clock it was recorded at",
  );
});

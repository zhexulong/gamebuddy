import assert from "node:assert/strict";
import test from "node:test";

import {
  formatLandmarkTopology,
  MAX_LANDMARK_TOPOLOGY_BYTES,
  MAX_LANDMARK_TOPOLOGY_ENTRIES,
} from "./game-landmark-topology.js";
import { discoveryDistance } from "./game-world-vocabulary.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";

/**
 * The map's ways out, proved from a real snapshot shape.
 *
 * <p>
 * WHAT THIS FILE HOLDS, and what it deliberately does not. Every assertion drives `formatLandmarkTopology` - the
 * producer's own entry point - from rows shaped like the wire's two exit tables, and reads the LINE it returns: a
 * separate derivation here would agree with the module by construction and prove nothing. The expected Chinese words
 * are the ones the one location table already owns (`镇上`, `森林`, ...), so a case that printed an engine id instead
 * of a player's word fails by name rather than passing as "some string".
 * </p>
 *
 * <p>
 * THE PROPERTIES ARE THE MODULE'S WHOLE CONTRACT: boundedness (the cap AND the byte share, each with the remainder it
 * cost stated on the line), determinism (the same world renders the same sentence whatever order the wire published
 * its arrays in), and derivation (every number in the line is a Chebyshev walk from HER tile, and nothing else from
 * the wire - no coordinate, no field name, no generated id - reaches it).
 * </p>
 */

const ACTOR = Object.freeze({ x: 10, y: 10 });

/** One `warps` row: the map's declared warp tile and the place it leads to. */
function warp(sourceX: number, sourceY: number, targetLocation: string): NonNullable<Snapshot["warps"]>[number] {
  return { sourceX, sourceY, targetLocation, targetX: 0, targetY: 0 };
}

/** One `doorTargets` row, with the Mod's readable name where the identity it is addressed by is not one. */
function door(
  sourceX: number,
  sourceY: number,
  targetLocation: string,
  displayName?: string,
): NonNullable<Snapshot["doorTargets"]>[number] {
  return displayName === undefined
    ? { sourceX, sourceY, targetLocation, targetX: 0, targetY: 0 }
    : { sourceX, sourceY, targetLocation, targetX: 0, targetY: 0, displayName };
}

function building(
  x: number,
  y: number,
  displayName: string,
  w = 1,
  h = 1,
  extra: Readonly<Record<string, unknown>> = {},
): NonNullable<Snapshot["farmBuildingTargets"]>[number] {
  return {
    targetId: `building_${String(x)}_${String(y)}`,
    kind: "built",
    location: "Farm",
    x,
    y,
    buildingType: displayName,
    displayName,
    buildCost: 0,
    buildDays: 0,
    buildingId: "1",
    daysOfConstructionLeft: 0,
    w,
    h,
    ...extra,
  } as NonNullable<Snapshot["farmBuildingTargets"]>[number];
}

/** The entries the line names, head and remainder taken off. */
function entriesOf(text: string): readonly string[] {
  const body = text.replace(/^出入口: /u, "");
  return body.split("；").filter((part) => !/^另有 \d+ 处$/u.test(part));
}

/** The one number the line states for what it did not print, or `0` when it printed everything. */
function remainderOf(text: string): number {
  const match = /另有 (\d+) 处/u.exec(text);
  return match === null ? 0 : Number(match[1]);
}

test("names_each_exit_by_the_way_it_lies_and_the_walk_it_costs", () => {
  // The nine answers, each with a place that has a word in the one location table: a row that said `Town` where she
  // reads `镇上` is the defect the location table exists to prevent.
  const cases: readonly Readonly<{ name: string; tile: Readonly<{ x: number; y: number }>; line: string }>[] = [
    { name: "north", tile: { x: 10, y: 4 }, line: "镇上 北 6格" },
    { name: "south", tile: { x: 10, y: 16 }, line: "镇上 南 6格" },
    { name: "east", tile: { x: 16, y: 10 }, line: "镇上 东 6格" },
    { name: "west", tile: { x: 4, y: 10 }, line: "镇上 西 6格" },
    { name: "northeast", tile: { x: 12, y: 8 }, line: "镇上 东北 2格" },
    { name: "northwest", tile: { x: 8, y: 8 }, line: "镇上 西北 2格" },
    { name: "southeast", tile: { x: 12, y: 12 }, line: "镇上 东南 2格" },
    { name: "southwest", tile: { x: 8, y: 12 }, line: "镇上 西南 2格" },
    // Standing ON the doorway is the one case with no way and no walk: the next step is the transition itself.
    { name: "here", tile: { x: 10, y: 10 }, line: "镇上 就在脚下" },
  ];
  for (const { name, tile, line } of cases) {
    assert.equal(
      formatLandmarkTopology({ tile: ACTOR, warps: [warp(tile.x, tile.y, "Town")] }, true),
      `出入口: ${line}`,
      `the ${name} case rendered a different sentence`,
    );
  }
});

test("a_walk_is_the_chebyshev_distance_and_one_lopsided_axis_names_the_way", () => {
  const tiles = [
    { x: 16, y: 14 },
    { x: 13, y: 11 },
    { x: 4, y: 22 },
    { x: 22, y: 4 },
  ];
  for (const tile of tiles) {
    const walk = discoveryDistance(ACTOR, tile);
    const text = formatLandmarkTopology({ tile: ACTOR, warps: [warp(tile.x, tile.y, "Town")] }, true);
    assert.ok(
      text.includes(`${String(walk)} 格`) || text.includes(`${String(walk)}格`),
      `the walk to (${String(tile.x)},${String(tile.y)}) is ${String(walk)} tiles by the one distance this tree uses: ${text}`,
    );
    // Euclidean would name a different number for every diagonal in this list, and the extra number would be arithmetic
    // the reader has to undo rather than a step she can take.
    assert.equal(
      text.includes(`${String(Math.ceil(Math.hypot(tile.x - ACTOR.x, tile.y - ACTOR.y)))}格`),
      false,
      `a diagonal must not carry its Euclidean length: ${text}`,
    );
  }
  // Twelve east and two south is an EASTERN exit: naming it north-east would hide the axis that decides the walk.
  assert.equal(
    formatLandmarkTopology({ tile: ACTOR, warps: [warp(22, 12, "Town")] }, true),
    "出入口: 镇上 东 12格",
    "a lopsided exit must be named by its dominant axis",
  );
  // Six east and four south is close enough to the diagonal that both words are said.
  assert.equal(
    formatLandmarkTopology({ tile: ACTOR, warps: [warp(16, 14, "Town")] }, true),
    "出入口: 镇上 东南 6格",
    "an exit near the diagonal must keep both words",
  );
});

test("is_bounded_and_states_what_the_bound_hid", () => {
  const rows = Array.from({ length: 40 }, (_unused, index) => warp(20 + index, 10, "Town"));
  const text = formatLandmarkTopology({ tile: ACTOR, warps: rows }, true);
  const entries = entriesOf(text);
  const remainder = remainderOf(text);
  process.stdout.write(
    `exits examined ${String(rows.length)} · named ${String(entries.length)} · hidden ${String(remainder)}` +
      ` · bytes ${String(Buffer.byteLength(text, "utf8"))} of ${String(MAX_LANDMARK_TOPOLOGY_BYTES)}\n${text}\n`,
  );
  assert.ok(
    remainder > 0,
    `the bound never bit, so boundedness was not measured (a cap of ${String(MAX_LANDMARK_TOPOLOGY_ENTRIES)} over 40 rows): ${text}`,
  );
  assert.equal(entries.length, MAX_LANDMARK_TOPOLOGY_ENTRIES, `the line names the cap and no more: ${text}`);
  assert.equal(
    entries.length + remainder,
    rows.length,
    `every row is either named or counted - a farm with forty exits must not read as forty four: ${text}`,
  );
  assert.ok(
    Buffer.byteLength(text, "utf8") <= MAX_LANDMARK_TOPOLOGY_BYTES,
    `the byte share is a bound, not a hope: ${String(Buffer.byteLength(text, "utf8"))} B > ${String(MAX_LANDMARK_TOPOLOGY_BYTES)}`,
  );
  // Nearest first: the four named are the four closest, and the count hides the rest of the map rather than the near end.
  assert.deepEqual(
    entries,
    ["镇上 东 10格", "镇上 东 11格", "镇上 东 12格", "镇上 东 13格"],
    "the named exits must be the nearest ones",
  );
});

test("a_longer_name_costs_entries_and_the_count_still_balances", () => {
  // The byte share is the only bound on a name the engine supplies, so it is exercised with a name the wire allows and
  // no table would ever hold: the line gives up entries rather than spending the turn's whole line on one place.
  const longName = "Synthetic-Very-Long-Place-Name-That-Goes-On-Past-Any-Sensible-Signpost";
  const rows = [
    door(12, 10, "Custom", longName),
    door(8, 10, "Custom", longName),
    door(10, 14, "Custom", longName),
    door(10, 6, "Custom", longName),
  ];
  const text = formatLandmarkTopology({ tile: ACTOR, doorTargets: rows }, true);
  const entries = entriesOf(text);
  process.stdout.write(
    `long names · named ${String(entries.length)} of ${String(rows.length)} · bytes ${String(Buffer.byteLength(text, "utf8"))}\n${text}\n`,
  );
  assert.ok(
    Buffer.byteLength(text, "utf8") <= MAX_LANDMARK_TOPOLOGY_BYTES,
    `the byte share holds whatever the name costs: ${String(Buffer.byteLength(text, "utf8"))} B`,
  );
  assert.ok(entries.length < rows.length, `four long names cannot all fit in the share: ${text}`);
  assert.equal(entries.length + remainderOf(text), rows.length, `and the count states the difference: ${text}`);
});

test("the_same_world_renders_the_same_sentence_whatever_order_the_wire_used", () => {
  // Distances and coordinates are both tied here on purpose: the ordering is (distance, x, y), so the retained four
  // must be decided by the tile and never by which array happened to arrive first.
  const ring = [
    warp(15, 5, "Town"),
    warp(5, 5, "Forest"),
    warp(15, 15, "Beach"),
    warp(5, 15, "Mountain"),
    warp(15, 10, "BusStop"),
    warp(10, 15, "Backwoods"),
  ];
  const forward = formatLandmarkTopology({ tile: ACTOR, warps: ring }, true);
  const reversed = formatLandmarkTopology({ tile: ACTOR, warps: [...ring].reverse() }, true);
  assert.equal(reversed, forward, `the wire's array order must not decide the sentence:\n${forward}\n${reversed}`);
  assert.equal(
    formatLandmarkTopology({ tile: ACTOR, warps: ring }, true),
    forward,
    "and no call may vary from the next",
  );
  // Ascending (x, y) within one distance: (5,5) (5,15) (10,15) (15,5).
  assert.deepEqual(
    entriesOf(forward),
    ["森林 西北 5格", "山区 西南 5格", "山间小路 南 5格", "镇上 东北 5格"],
    `an equal-distance ring is ordered by its tiles: ${forward}`,
  );
});

test("only_the_two_exit_tables_and_standing_buildings_are_read, and an absent or empty pair says nothing", () => {
  assert.equal(formatLandmarkTopology({ tile: ACTOR }, true), "", "an unmeasured pair is not a sentence");
  assert.equal(
    formatLandmarkTopology({ tile: ACTOR, warps: [], doorTargets: [] }, true),
    "",
    "a measured-empty pair is a wall this line cannot prove - a mine floor's way out is a ladder, not a warp - so it " +
      "claims nothing rather than printing 出入口: 无",
  );
  assert.equal(
    formatLandmarkTopology({ tile: { x: Number.NaN, y: 10 }, warps: [warp(12, 10, "Town")] }, true),
    "",
    "an unreadable own tile is not the origin of a bearing",
  );
  const wider = {
    revision: 7,
    location: "Farm",
    discoveryRadius: 6,
    tile: ACTOR,
    farmBuildingTargets: [building(40, 12, "谷仓", 4, 4), building(11, 10, "鸡舍", 2, 2, { kind: "build_site" })],
    fixedInteractionPoints: [{ x: 3, y: 3, kind: "ladder_up", actionWord: null }],
    mineEntranceTargets: [{ targetId: "m1", x: 8, y: 8, kind: "descent" }],
  } as unknown as Snapshot;
  const text = formatLandmarkTopology(wider, true);
  assert.equal(text.includes("出入口"), false, "the map's buildings are not exits");
  assert.equal(text.includes("谷仓"), true, "a standing building is a landmark with a bearing");
  assert.equal(text.includes("鸡舍"), false, "a build site is not a standing building");
  assert.equal(text.includes("3,3"), false, "interaction points are not landmarks");
  assert.equal(text.includes("8,8"), false, "mine entrances are not landmarks");
});

test("a_building_is_measured_by_its_footprint_and_never_twice", () => {
  const greenhouse = building(25, 10, "温室", 7, 6);
  const text = formatLandmarkTopology({ tile: { x: 30, y: 18 }, farmBuildingTargets: [greenhouse] }, true);
  assert.equal(text, "建筑: 温室 北 3格", text);
  assert.equal(text.split("温室").length - 1, 1, "one building is named once");
  assert.equal(
    formatLandmarkTopology({ tile: { x: 30, y: 18 }, farmBuildingTargets: [greenhouse, greenhouse] }, true),
    text,
  );
});

test("a_crowded_exit_set_does_not_squeeze_out_a_standing_building", () => {
  const warps = Array.from({ length: 8 }, (_unused, index) => warp(11 + index, 10, "Town"));
  const coop = building(10, 14, "鸡舍");
  const text = formatLandmarkTopology({ tile: ACTOR, warps, farmBuildingTargets: [coop] }, true);
  assert.ok(text.includes("建筑: 鸡舍"), `a building must survive an exit-heavy map: ${text}`);
  assert.equal((text.match(/出入口:/gu) ?? []).length, 1, "exits stay one section");
  assert.equal(remainderOf(text) > 0, true, "hidden exits are counted: " + text);
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_LANDMARK_TOPOLOGY_BYTES);
});

test("one_tile_is_one_doorway_and_the_readable_name_wins", () => {
  const interior = "FarmHouse9efb61e8-2c5f-4a1e-9e83-1d2f0a7b3c55";
  const text = formatLandmarkTopology(
    { tile: ACTOR, doorTargets: [door(12, 10, interior, "木屋")], warps: [warp(12, 10, interior)] },
    true,
  );
  assert.equal(text, "出入口: 木屋 东 2格", `one doorway, said once, by the name a reader can use: ${text}`);
  assert.equal(text.includes("-"), false, `no generated interior id reaches the line: ${text}`);
  assert.equal(remainderOf(text), 0, `the duplicate row of a named doorway is not a hidden exit: ${text}`);
});

test("a_place_no_table_lists_keeps_the_engine_name_rather_than_being_dropped", () => {
  assert.equal(
    formatLandmarkTopology({ tile: ACTOR, warps: [warp(10, 4, "Zeppelin")] }, true),
    "出入口: Zeppelin 北 6格",
    "an unlisted place is still a place: the name is derived, so nothing has to be added to a table",
  );
  assert.equal(
    formatLandmarkTopology({ tile: ACTOR, warps: [warp(10, 4, "Town")] }, false),
    "exits: Town north 6 tiles",
    "the English line states the same fact in its own words",
  );
});

test("a_row_it_cannot_place_is_counted_with_the_cap_rather_than_dropped", () => {
  const text = formatLandmarkTopology(
    { tile: ACTOR, warps: [warp(10, 4, "Town"), warp(Number.NaN, 4, "Forest"), warp(4, 10, "")] },
    true,
  );
  assert.equal(text, "出入口: 镇上 北 6格；另有 2 处", `both unplaceable rows are in the count: ${text}`);
});

test("no_coordinate_and_no_wire_field_reaches_the_line", () => {
  const interior = "Cabin0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const text = formatLandmarkTopology(
    {
      tile: ACTOR,
      doorTargets: [door(12, 10, interior, "Cabin"), door(8, 14, "Greenhouse")],
      warps: [warp(10, 4, "Town"), warp(16, 10, "Forest")],
    },
    true,
  );
  assert.ok(text.startsWith("出入口: "), `the line states what it is: ${text}`);
  // The tile is the block's fact and stays there (`门 (12,10) →木屋`); a second spelling of it here would be two
  // answers to one question, and the reader would have a coordinate to subtract instead of a step to take.
  assert.equal(/\d\s*,\s*\d/u.test(text), false, `no coordinate pair: ${text}`);
  for (const field of ["sourceX", "sourceY", "targetLocation", "displayName", "warps", "doorTargets", "targetX"]) {
    assert.equal(text.includes(field), false, `the wire's field name ${field} is not a word she reads: ${text}`);
  }
  assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}/iu.test(text), false, `no generated id: ${text}`);
  // The only numbers in the line are walks: every one of them is derivable from her own tile and the row's, which is
  // the whole arithmetic this line exists to save her.
  const exits = [
    door(12, 10, interior, "Cabin"),
    door(8, 14, "Greenhouse"),
    warp(10, 4, "Town"),
    warp(16, 10, "Forest"),
  ];
  const walks = new Set(
    exits.map((row) => discoveryDistance(ACTOR, { x: row.sourceX, y: row.sourceY })).map((walk) => String(walk)),
  );
  const numbers = [...text.matchAll(/\d+/gu)].map((match) => match[0]);
  assert.equal(numbers.length, exits.length, `one walk per named exit and nothing else numeric: ${text}`);
  assert.deepEqual(
    numbers.filter((value) => !walks.has(value)),
    [],
    `a number that is not a walk from her tile reached the line: ${text}`,
  );
});

test("the composed world-state carries the landmark line with the exits the snapshot published", async () => {
  const { composeWorldState } = await import("./fact-brief.js");
  const text = composeWorldState({
    snapshot: {
      revision: 1,
      tile: { x: 10, y: 10 },
      actionable: true,
      warps: [{ sourceX: 12, sourceY: 8, targetLocation: "Cabin", targetX: 0, targetY: 0 }],
    } as unknown as Snapshot,
    revision: 1,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  });
  assert.match(text, /出入口: Cabin 东北 2格/u);
});

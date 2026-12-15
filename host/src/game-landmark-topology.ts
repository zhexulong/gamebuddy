/**
 * The map's own ways out, as bearings: which places this map connects to, which way each lies, and how far.
 *
 * <p>
 * THE FACT THAT REACHES NOBODY. A snapshot publishes this map's exit tables twice - `warps` (the map's declared warp
 * tiles, including the edge exits whose source sits one tile outside the grid) and `doorTargets` (the live native
 * doors) - and no line the model reads states one row of `warps`: the per-turn block prints `doorTargets` rows as
 * `<label> (x,y) →destination` (`TARGET_FAMILY_LABELS`), while `warps` is read by the plan compiler's `enter_exit`
 * recipe and by the movement projection's `warpsCount` - both of which say how MANY exits the map declares and never
 * which place, which way, or how far. A companion standing on the farm therefore knows `warpsCount: 4` and cannot
 * name one of the four without spending an observation, and after observing holds four tiles with no bearing to any
 * of them.
 * </p>
 *
 * <p>
 * WHAT THIS LINE ADDS, AND WHAT IT DOES NOT. It states each exit's destination and her own relation to it -
 * `农舍 东北 3格` - which is the shape a multi-map plan needs ("the way to town is south, twelve tiles") and which no
 * row family states: a tile is a position, and the arithmetic from her tile to that tile is exactly the subtraction
 * measured to go wrong. It states no coordinate, because the block already prints the tile and a second spelling of it
 * would be a second fact; it states no entrance gate, because `doorEntrySuffix` already prints `能进` /
 * `进不去(reason)` / `能否进入未测` beside the door it belongs to; and it states no state, because nothing here is a
 * snapshot field of its own - every word is derived from the two tables and her tile.
 * </p>
 *
 * <p>
 * THE NAMES ARE THE WORLD'S, NEVER THIS FILE'S. A destination is named by `gameLocationName` - the one function
 * `位置:` already uses - so a place this build's table does not list keeps the engine's own name instead of being
 * dropped or invented, and a door row's `displayName` (the Mod's readable name where the identity is a cabin's
 * generated interior id) wins exactly as it does for the standing-place fact. There is no content table here: the
 * only words this module owns are the nine bearing words, and those are geometry rather than world content.
 * </p>
 *
 * <p>
 * BOUNDED, DETERMINISTIC, AND HONEST ABOUT THE BOUND. This is composed per turn, so it names at most
 * `MAX_LANDMARK_TOPOLOGY_ENTRIES` exits, costs at most `MAX_LANDMARK_TOPOLOGY_BYTES`, and counts everything it did not
 * print - the cap's remainder and the rows it could not place - in one number, so a farm with nine exits never reads
 * as a farm with four. The order is (distance, x, y): Chebyshev distance from `discoveryDistance`, then the tile, so
 * two snapshots of the same map render the same sentence whatever order the wire's arrays arrived in.
 * </p>
 */

import { discoveryDistance, gameLocationName } from "./game-world-vocabulary.js";
import type { Snapshot } from "./games/stardew/bridge/protocol.js";

/**
 * The eight compass words plus the tile she is standing on, as this line says them.
 *
 * `here` is its own answer rather than `0 格`: standing on a doorway is the state in which the next step is the
 * transition itself, and a distance of zero with a direction attached would have to name a direction it cannot have.
 */
type LandmarkBearing =
  | "here"
  | "north"
  | "northeast"
  | "east"
  | "southeast"
  | "south"
  | "southwest"
  | "west"
  | "northwest";

const BEARING_WORDS_ZH: Readonly<Record<LandmarkBearing, string>> = Object.freeze({
  here: "就在脚下",
  north: "北",
  northeast: "东北",
  east: "东",
  southeast: "东南",
  south: "南",
  southwest: "西南",
  west: "西",
  northwest: "西北",
});

const BEARING_WORDS_EN: Readonly<Record<LandmarkBearing, string>> = Object.freeze({
  here: "right here",
  north: "north",
  northeast: "northeast",
  east: "east",
  southeast: "southeast",
  south: "south",
  southwest: "southwest",
  west: "west",
  northwest: "northwest",
});

/**
 * How lopsided the two axes must be before the dominant one names the bearing alone.
 *
 * A tile one further along one axis than the other is diagonally placed in every sense a walk cares about, so both
 * words are said; the ratio is what keeps a long east-and-slightly-north exit from reading `东北` (which would hide
 * the axis that decides the walk) and keeps a square-ish one from losing the corner it is in.
 */
const DIAGONAL_MIN_RATIO = 2;

/** Exits this line names before it counts the rest. A map that connects to four places is one plan's worth. */
export const MAX_LANDMARK_TOPOLOGY_ENTRIES = 4;

/** The most this line may cost a turn: four names of up to sixteen players' worth of characters, plus the count. */
export const MAX_LANDMARK_TOPOLOGY_BYTES = 200;

/** The facts this line reads: her own tile, and the map's two exit tables. */
export type LandmarkTopologySource = Pick<Snapshot, "tile"> & Pick<Snapshot, "warps" | "doorTargets">;

/** One doorway this line can place, with the half of the answer that is derived rather than published. */
type PlacedExit = Readonly<{
  x: number;
  y: number;
  name: string;
  bearing: LandmarkBearing;
  distance: number;
}>;

/**
 * Which way a tile lies from her own.
 *
 * THE AXES ARE THE GAME'S. Tile coordinates grow right and DOWN (`warps`' own edge exits read `-1 53 BusStop ...`),
 * so a smaller `y` is north - the reading every other navigation fact in this tree uses. The dominant axis names the
 * bearing when the pair is at least twice as lopsided as the other (`DIAGONAL_MIN_RATIO`); otherwise both words are
 * said.
 */
function landmarkBearing(
  actor: Readonly<{ x: number; y: number }>,
  tile: Readonly<{ x: number; y: number }>,
): LandmarkBearing {
  const dx = tile.x - actor.x;
  const dy = tile.y - actor.y;
  if (dx === 0 && dy === 0) return "here";
  const vertical: "north" | "south" = dy < 0 ? "north" : "south";
  const horizontal: "east" | "west" = dx > 0 ? "east" : "west";
  if (Math.abs(dx) >= Math.abs(dy) * DIAGONAL_MIN_RATIO) return horizontal;
  if (Math.abs(dy) >= Math.abs(dx) * DIAGONAL_MIN_RATIO) return vertical;
  return `${vertical}${horizontal}`;
}

/** One exit as the line says it: the place, then the way, then the walk - and no coordinate. */
function renderExit(entry: PlacedExit, zh: boolean): string {
  const words = zh ? BEARING_WORDS_ZH : BEARING_WORDS_EN;
  if (entry.bearing === "here") return `${entry.name} ${words.here}`;
  return zh
    ? `${entry.name} ${words[entry.bearing]} ${String(entry.distance)}格`
    : `${entry.name} ${words[entry.bearing]} ${String(entry.distance)} tiles`;
}

/** The whole line: the named exits, then the one number everything unprinted went into. */
function composeLine(entries: readonly PlacedExit[], rest: number, zh: boolean): string {
  const parts = entries.map((entry) => renderExit(entry, zh));
  if (rest > 0) parts.push(zh ? `另有 ${String(rest)} 处` : `${String(rest)} more`);
  return `${zh ? "出入口" : "exits"}: ${parts.join(zh ? "；" : "; ")}`;
}

/**
 * The map's exits as one bounded line, or `""` when there is nothing this line can honestly say.
 *
 * <p>
 * ABSENT AND EMPTY BOTH STAY SILENT, AND FOR TWO DIFFERENT REASONS. An absent family was not measured. A family
 * published as `[]` IS a measurement - "this map declares no warp of its own" - but it does not mean "there is no way
 * out": a mine floor's way out is a ladder tile, which the Mod publishes as `mineEntranceTargets` and
 * `fixedInteractionPoints` and the observation prints. Printing `出入口: 无` from these two tables would state the
 * false zero that `待浇水作物: 0` was, one surface over, so an empty pair says nothing rather than claiming a wall.
 * </p>
 *
 * <p>
 * ONE TILE IS ONE DOORWAY. The two tables overlap by construction - the farmhouse door is a warp on the Farm map and
 * a door target beside it - so a tile already placed is not printed twice, and the DOOR table is read first because
 * its row carries the Mod's readable name for where the door leads. A row with no readable name or no readable tile
 * is not placed at all; it is COUNTED with the cap's remainder rather than dropped, so the number in `另有 N 处` is
 * every row this line did not print, from either reason.
 * </p>
 */
export function formatLandmarkTopology(source: LandmarkTopologySource, zh: boolean): string {
  const actor = source.tile;
  if (!(Number.isFinite(actor?.x) && Number.isFinite(actor?.y))) return "";
  const byTile = new Map<string, Readonly<{ x: number; y: number; name: string }>>();
  let unplaced = 0;
  const place = (
    row: Readonly<{ sourceX: number; sourceY: number; targetLocation: string; displayName?: string | null }>,
  ): void => {
    const name = gameLocationName(row.targetLocation, zh, row.displayName);
    if (name === "" || !(Number.isFinite(row.sourceX) && Number.isFinite(row.sourceY))) {
      unplaced += 1;
      return;
    }
    const key = `${String(row.sourceX)},${String(row.sourceY)}`;
    if (!byTile.has(key)) byTile.set(key, Object.freeze({ x: row.sourceX, y: row.sourceY, name }));
  };
  for (const row of source.doorTargets ?? []) place(row);
  for (const row of source.warps ?? []) place(row);
  const placed: PlacedExit[] = [...byTile.values()].map((row) =>
    Object.freeze({
      ...row,
      bearing: landmarkBearing(actor, row),
      distance: discoveryDistance(actor, row),
    }),
  );
  // THREE KEYS, NOT TWO: a map's exits can share a distance (two edge warps on one row of the grid), and without the
  // tile tie-break the sentence would depend on the order the wire happened to publish the arrays in.
  placed.sort((left, right) => left.distance - right.distance || left.x - right.x || left.y - right.y);
  // A LINE THAT CAN NAME NO DESTINATION IS NOT A LINE: the rows it could not place stay the observation's own, and a
  // count of them on a line with nothing to count beside it would spend the turn saying "somewhere, somehow".
  if (placed.length === 0) return "";
  const shown = placed.slice(0, MAX_LANDMARK_TOPOLOGY_ENTRIES);
  // THE COUNT IS PART OF THE FACT, so it is composed at every step: a share that held the names but not the number
  // would hide the remainder the number exists to state. A name too long for the share costs entries until the line
  // fits, and a map whose every name is that long says nothing rather than a count with no place beside it.
  while (shown.length > 0) {
    const text = composeLine(shown, unplaced + placed.length - shown.length, zh);
    if (Buffer.byteLength(text, "utf8") <= MAX_LANDMARK_TOPOLOGY_BYTES) return text;
    shown.pop();
  }
  return "";
}

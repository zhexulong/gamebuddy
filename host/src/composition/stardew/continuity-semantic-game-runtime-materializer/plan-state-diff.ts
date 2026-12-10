/**
 * WHAT THE PLAN CHANGED, on the tiles it named - the generic state diff a plan answer owes beside its failures.
 *
 * <p>
 * THE DEFECT, MEASURED. `multiplayer-loop-dd3a784b` cleared a tile and the ground under it changed from a weed to bare,
 * hoeable soil. The next turn's `<execution-result>` could not say that, because the settlement only reports what each step
 * PROVED and the world block only reports the six-tile radius: a change one step made (a rock broken, a weed cut) was
 * invisible unless a later observation happened to look at the same tile, so the answer degraded to `未测` and the next plan
 * was written against a world nobody had described.
 * </p>
 *
 * <p>
 * TASK-AGNOSTIC BY CONSTRUCTION. Nothing here knows what a farm, a mine, a crop or a weed is. The two readings are the
 * snapshots the Host already holds (the one the plan was compiled against, and the one read when its answer was composed),
 * the tiles are the ones the plan's own nodes addressed, and the comparison is made row family by row family over the wire's
 * own placement declaration (`ROW_TILE_FIELD_PAIRS`) - so a family added to the schema tomorrow is diffed without an edit
 * here, and a farm-specific branch is not expressible in this module at all.
 * </p>
 *
 * <p>
 * THREE ANSWERS, NEVER TWO. A tile can gain a row family (bare soil now carries a crop), lose one (the weed that was there
 * is gone), or carry the same family with a field moved (`hoed` false -> true). And the diff can be UNMEASURED - a snapshot
 * without the layout families, a tile neither reading carries - which is stated with its reason rather than rendered as
 * "nothing changed", because those two facts lead to different next steps.
 * </p>
 */

import { ROW_TILE_FIELD_PAIRS } from "../../../game-world-vocabulary.js";
import type { Snapshot } from "../../../games/stardew/bridge/protocol.js";

/** One tile as both readings spell it. */
type DiffTile = Readonly<{ x: number; y: number }>;

/** One field of one row family that moved, with both readings - `watered: false -> true` is what says she already did it. */
type PlanTileFieldChange = Readonly<{ field: string; before: unknown; after: unknown }>;

/** One family present at a tile in both readings, and the fields of its own row that moved. */
type PlanTileFamilyChange = Readonly<{ family: string; fields: readonly PlanTileFieldChange[] }>;

/** One tile the plan addressed, and what changed on it. */
export type PlanTileDiff = Readonly<{
  tile: DiffTile;
  /** Row families that now stand on this tile and did not before - bare ground that took a seed, a soil row that appeared. */
  gained: readonly string[];
  /** Row families that stood here before and are gone - the weed that was cut, the rock that was broken. */
  lost: readonly string[];
  /** Families still here whose own fields moved, with the field names and both values. */
  changed: readonly PlanTileFamilyChange[];
}>;

/** One item the pack holds a different number of, after the plan. */
type PlanItemDelta = Readonly<{ item: string; count: number }>;

/** What the pack lost and gained across the plan. */
export type PlanInventoryDiff = Readonly<{ gained: readonly PlanItemDelta[]; lost: readonly PlanItemDelta[] }>;

/** The diff, or the reason one could not be taken. */
export type PlanStateDiff = Readonly<{
  tileDiff: readonly PlanTileDiff[];
  tileDiffCount: number;
  tileDiffOmitted: number;
  /** Why the tile diff is empty rather than absent-minded: `null` means it was taken and found nothing. */
  tileDiffUnmeasured: string | null;
  inventoryDiff: PlanInventoryDiff | null;
  inventoryDiffUnmeasured: string | null;
}>;

/** How many changed tiles one answer names before it counts the rest. The plan's own node bound is 16. */
const MAX_PLAN_TILE_DIFFS = 16;

/** Every row family a snapshot publishes a row list for. */
function rowFamilies(snapshot: Record<string, unknown>): readonly string[] {
  const families: string[] = [];
  for (const [key, value] of Object.entries(snapshot)) if (Array.isArray(value)) families.push(key);
  return families;
}

/** The tile one row stands on, through the wire's own placement declaration (never a hand-written pair of field names). */
function rowTile(row: Record<string, unknown>): DiffTile | undefined {
  for (const [xField, yField] of ROW_TILE_FIELD_PAIRS) {
    const x = row[xField];
    const y = row[yField];
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  }
  return undefined;
}

/** `x,y` - the one key this module joins two readings by. */
function tileKey(tile: DiffTile): string {
  return `${String(tile.x)},${String(tile.y)}`;
}

/**
 * Every reading of every tile the plan addressed, keyed `x,y` then by family.
 *
 * A family may publish SEVERAL rows at one tile (two debris chunks), so the entries under one family are the whole list:
 * a comparison over a single row would call the second chunk a change.
 */
function tileReadings(
  snapshot: Snapshot,
  wanted: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyMap<string, readonly Readonly<Record<string, unknown>>[]>> {
  const byTile = new Map<string, Map<string, readonly Record<string, unknown>[]>>();
  for (const family of rowFamilies(snapshot as unknown as Record<string, unknown>)) {
    const rows = (snapshot as unknown as Record<string, unknown>)[family];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (row === null || typeof row !== "object") continue;
      const entry = row as Record<string, unknown>;
      const tile = rowTile(entry);
      if (tile === undefined) continue;
      const key = tileKey(tile);
      if (!wanted.has(key)) continue;
      const families = byTile.get(key) ?? new Map<string, readonly Record<string, unknown>[]>();
      families.set(family, [...(families.get(family) ?? []), entry]);
      byTile.set(key, families);
    }
  }
  return byTile;
}

/** The fields whose values differ between two row lists of one family at one tile, with both readings. */
function movedFields(
  before: readonly Readonly<Record<string, unknown>>[],
  after: readonly Readonly<Record<string, unknown>>[],
): readonly PlanTileFieldChange[] {
  const moved = new Map<string, PlanTileFieldChange>();
  for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
    const left = before[index] ?? {};
    const right = after[index] ?? {};
    for (const field of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (JSON.stringify(left[field]) === JSON.stringify(right[field])) continue;
      moved.set(field, Object.freeze({ field, before: left[field] ?? null, after: right[field] ?? null }));
    }
  }
  // The identity of the row is not a change to it: a replaced row is `gained`/`lost` territory, and `targetId` moving is
  // how the same family at the same tile says it is a different row.
  moved.delete("targetId");
  return Object.freeze([...moved.values()].sort((left, right) => left.field.localeCompare(right.field)));
}

/** The pack one reading publishes, summed by item id - or `null` when this reading publishes no pack at all. */
function packOf(snapshot: Snapshot | null): ReadonlyMap<string, number> | null {
  const families: readonly string[] = ["inventoryItemFacts", "foodTargets"];
  for (const family of families) {
    const rows = (snapshot as unknown as Record<string, unknown> | null)?.[family];
    if (!Array.isArray(rows)) continue;
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row === null || typeof row !== "object") continue;
      const entry = row as Record<string, unknown>;
      const item = typeof entry.qualifiedItemId === "string" ? entry.qualifiedItemId : undefined;
      const stack = typeof entry.stack === "number" && Number.isFinite(entry.stack) ? entry.stack : undefined;
      if (item === undefined || stack === undefined) continue;
      counts.set(item, (counts.get(item) ?? 0) + stack);
    }
    return counts;
  }
  return null;
}

/** One pack's difference from the other, as the items that moved and by how many. */
function inventoryDelta(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): PlanInventoryDiff {
  const gained: PlanItemDelta[] = [];
  const lost: PlanItemDelta[] = [];
  for (const item of new Set([...before.keys(), ...after.keys()])) {
    const delta = (after.get(item) ?? 0) - (before.get(item) ?? 0);
    if (delta > 0) gained.push(Object.freeze({ item, count: delta }));
    if (delta < 0) lost.push(Object.freeze({ item, count: -delta }));
  }
  return Object.freeze({
    gained: Object.freeze(gained.sort((left, right) => left.item.localeCompare(right.item))),
    lost: Object.freeze(lost.sort((left, right) => left.item.localeCompare(right.item))),
  });
}

/**
 * The diff between the world the plan was written against and the world it left, over the tiles the plan addressed.
 *
 * @param before The snapshot the plan was compiled against, or `null` when the answer has none.
 * @param after The snapshot read when the answer is composed, or `null` when it could not be read.
 * @param tiles The tiles the plan's own nodes addressed - the only tiles this is allowed to speak about.
 */
export function planStateDiff(
  before: Snapshot | null,
  after: Snapshot | null,
  tiles: readonly DiffTile[],
): PlanStateDiff {
  const wanted = new Set(tiles.map(tileKey));
  const empty = Object.freeze({
    tileDiff: Object.freeze([]),
    tileDiffCount: 0,
    tileDiffOmitted: 0,
    inventoryDiff: null,
  } as const);
  if (before === null)
    return Object.freeze({
      ...empty,
      tileDiffUnmeasured: "no_before_reading",
      inventoryDiffUnmeasured: "no_before_reading",
    });
  if (after === null)
    return Object.freeze({
      ...empty,
      tileDiffUnmeasured: "no_after_reading",
      inventoryDiffUnmeasured: "no_after_reading",
    });
  const beforeTiles = tileReadings(before, wanted);
  const afterTiles = tileReadings(after, wanted);
  const namedTiles = new Map<string, DiffTile>();
  for (const tile of tiles) namedTiles.set(tileKey(tile), tile);
  const diffs: PlanTileDiff[] = [];
  for (const [key, tile] of namedTiles) {
    const left = beforeTiles.get(key) ?? new Map();
    const right = afterTiles.get(key) ?? new Map();
    const gained = [...right.keys()].filter((family) => !left.has(family)).sort();
    const lost = [...left.keys()].filter((family) => !right.has(family)).sort();
    const changed: PlanTileFamilyChange[] = [];
    for (const [family, rows] of left) {
      const now = right.get(family);
      if (now === undefined) continue;
      const fields = movedFields(rows, now);
      if (fields.length > 0) changed.push(Object.freeze({ family, fields }));
    }
    if (gained.length === 0 && lost.length === 0 && changed.length === 0) continue;
    diffs.push(
      Object.freeze({
        tile,
        gained: Object.freeze(gained),
        lost: Object.freeze(lost),
        changed: Object.freeze(changed),
      }),
    );
  }
  // The tile that changed most first, so the cap keeps the largest movement rather than a lottery.
  diffs.sort(
    (leftTile, rightTile) =>
      rightTile.gained.length +
        rightTile.lost.length +
        rightTile.changed.length -
        (leftTile.gained.length + leftTile.lost.length + leftTile.changed.length) ||
      leftTile.tile.x - rightTile.tile.x ||
      leftTile.tile.y - rightTile.tile.y,
  );
  const shown = Object.freeze(diffs.slice(0, MAX_PLAN_TILE_DIFFS));
  const beforePack = packOf(before);
  const afterPack = packOf(after);
  const inventoryDiff = beforePack === null || afterPack === null ? null : inventoryDelta(beforePack, afterPack);
  return Object.freeze({
    tileDiff: shown,
    tileDiffCount: diffs.length,
    tileDiffOmitted: diffs.length - shown.length,
    // An empty diff over tiles BOTH readings carry is a measurement; one reading that carries none of the plan's tiles is
    // not, and says so instead of reporting "nothing changed".
    tileDiffUnmeasured:
      beforeTiles.size === 0 && wanted.size > 0
        ? "before_reading_carries_no_plan_tile"
        : afterTiles.size === 0 && wanted.size > 0
          ? "after_reading_carries_no_plan_tile"
          : null,
    inventoryDiff,
    inventoryDiffUnmeasured:
      inventoryDiff !== null
        ? null
        : beforePack === null
          ? "before_reading_publishes_no_pack"
          : "after_reading_publishes_no_pack",
  });
}

/** The tiles a plan's own nodes addressed, deduplicated in program order. */
export function planAddressedTiles(
  tiles: readonly (Readonly<{ x: number; y: number }> | undefined)[],
): readonly DiffTile[] {
  const seen = new Map<string, DiffTile>();
  for (const tile of tiles) {
    if (tile === undefined) continue;
    if (!Number.isFinite(tile.x) || !Number.isFinite(tile.y)) continue;
    seen.set(tileKey(tile), Object.freeze({ x: tile.x, y: tile.y }));
  }
  return Object.freeze([...seen.values()]);
}

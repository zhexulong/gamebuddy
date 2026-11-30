/**
 * ONE RANGE, COUNTED FROM WHAT THE WORLD ALREADY PUBLISHED: of the strip she named, which tiles she has worked,
 * which are already tilled, which something stands on, which are not soil at all, and which this run never read.
 *
 * <p>
 * The 3x20 strip is where this comes from. `paired-verify-50` is the whole failure: she asked for the rectangle
 * (60 tiles, answered per tile), opened with two programs aimed at that strip, lost both to the receiver's edge
 * bound, then kept tilling whatever the neighbourhood listed - 54 successful tills, 14 refusals, a 15x9 blob whose
 * largest solid rectangle is 12x1. Every batch was defensible; the strip was not. The two facts a next batch needed
 * - which tiles of the strip are blocked, and which connected strip of soil the strip sits in - were both already
 * on the wire (`treeChopSourceTargets`, and `soilTiles`'s own `blockX/blockY/blockW/blockH`).
 * </p>
 *
 * <p>
 * Nothing here selects a target or remembers a task: the caller hands in the rectangle IT declared, the tiles its
 * own receipts say it worked, and the rows the last observation published. The answer is the counts, the marks and
 * the blocks, so a next batch can be aimed without re-derived geometry or a guess at which tiles were refused.
 * </p>
 */

export type WorkRange = Readonly<{
  x: Readonly<{ from: number; to: number }>;
  y: Readonly<{ from: number; to: number }>;
}>;

/** A soil tile as the observation published it: `hoeDirt` plus the connected strip it belongs to. */
export type WorkRangeSoilTile = Readonly<{
  x: number;
  y: number;
  hoeDirt?: boolean | undefined;
  blockX?: number | undefined;
  blockY?: number | undefined;
  blockW?: number | undefined;
  blockH?: number | undefined;
}>;

/** A tile something stands on, with the word the publishing family gave it. */
export type WorkRangeBlocker = Readonly<{ x: number; y: number; occupant: string }>;

/** The strip the match sits in: the largest rectangle of soil the check found inside a block, and the blocks. */
export type WorkRangeBlocks = readonly Readonly<{
  blockX: number;
  blockY: number;
  blockW: number;
  blockH: number;
  tillable: number;
}>[];

export type WorkRangeDescription = Readonly<{
  rect: WorkRange;
  tiles: number;
  /** Tiles this run's own receipts say it worked. */
  worked: number;
  /** Tiles the world says are already tilled (`hoeDirt`) and these receipts did not work. */
  alreadyTilled: number;
  /** Tiles something stands on, named and bounded, plus the whole count. */
  blocked: readonly WorkRangeBlocker[];
  blockedOmitted: number;
  /** Tiles inside the range the world did not publish as soil and nothing stands on: not diggable here. */
  notSoil: number;
  /** Tiles of the range the last observation never covered - not empty, unread. */
  unread: number;
  /** Tiles still to work: published soil, not tilled, nothing standing on it. */
  todo: readonly Readonly<{ x: number; y: number }>[];
  todoOmitted: number;
  /** The connected soil strips the range touches, largest landmark first. */
  blocks: WorkRangeBlocks;
  /**
   * The range as rows of marks, one line per y from `y.from`, one character per x: `#` worked, `T` already tilled,
   * `B` something stands on, `x` not soil, `?` never read, `.` soil still to work.
   */
  shape: readonly string[];
  population: string;
}>;

const MARK_WORKED = "#";
const MARK_TILLED = "T";
const MARK_BLOCKED = "B";
const MARK_NOT_SOIL = "x";
const MARK_UNREAD = "?";
const MARK_TODO = ".";

const tileKey = (x: number, y: number): string => `${String(x)},${String(y)}`;

function bounds(range: WorkRange): { x0: number; x1: number; y0: number; y1: number } {
  return {
    x0: Math.min(range.x.from, range.x.to),
    x1: Math.max(range.x.from, range.x.to),
    y0: Math.min(range.y.from, range.y.to),
    y1: Math.max(range.y.from, range.y.to),
  };
}

/**
 * @param worked Tiles the run's own receipts say it worked, as `x,y` keys.
 * @param soil Published soil rows inside the range (`soilTiles`).
 * @param blockers Tiles the observation says something stands on, inside the range.
 * @param read Tiles of the range the observation actually covered. A tile absent from this set was not read this
 * run, which is different from a tile that was read and found to hold no soil.
 * @param limit How many todo/blocked tiles to name individually; the counts stay whole either way.
 */
export function describeWorkRange({
  rect,
  worked = [],
  soil = [],
  blockers = [],
  read = [],
  limit = 12,
}: {
  rect: WorkRange;
  worked?: Iterable<string>;
  soil?: readonly WorkRangeSoilTile[];
  blockers?: readonly WorkRangeBlocker[];
  read?: Iterable<string>;
  limit?: number;
}): WorkRangeDescription {
  const { x0, x1, y0, y1 } = bounds(rect);
  const workedKeys = new Set(worked);
  const readKeys = new Set(read);
  const soilAt = new Map<string, WorkRangeSoilTile>();
  for (const tile of soil) soilAt.set(tileKey(tile.x, tile.y), tile);
  const blockerAt = new Map<string, string>();
  for (const blocker of blockers) {
    if (typeof blocker?.occupant !== "string" || blocker.occupant.length === 0) continue;
    blockerAt.set(tileKey(blocker.x, blocker.y), blocker.occupant);
  }

  const todo: { x: number; y: number }[] = [];
  const namedBlocked: WorkRangeBlocker[] = [];
  let workedCount = 0;
  let alreadyTilled = 0;
  let notSoil = 0;
  let unread = 0;
  let blockedCount = 0;
  const blocks = new Map<string, { blockX: number; blockY: number; blockW: number; blockH: number; tillable: number }>();
  const shape: string[] = [];

  for (let y = y0; y <= y1; y += 1) {
    let line = "";
    for (let x = x0; x <= x1; x += 1) {
      const tile = tileKey(x, y);
      const occupant = blockerAt.get(tile);
      if (workedKeys.has(tile)) {
        workedCount += 1;
        line += MARK_WORKED;
        continue;
      }
      if (occupant !== undefined) {
        blockedCount += 1;
        namedBlocked.push({ x, y, occupant });
        line += MARK_BLOCKED;
        continue;
      }
      const soilTile = soilAt.get(tile);
      if (soilTile !== undefined) {
        if (soilTile.hoeDirt === true) {
          alreadyTilled += 1;
          line += MARK_TILLED;
        } else {
          todo.push({ x, y });
          line += MARK_TODO;
        }
        if (
          typeof soilTile.blockX === "number" &&
          typeof soilTile.blockY === "number" &&
          typeof soilTile.blockW === "number" &&
          typeof soilTile.blockH === "number"
        ) {
          const blockKey = `${String(soilTile.blockX)},${String(soilTile.blockY)},${String(soilTile.blockW)},${String(soilTile.blockH)}`;
          const existing = blocks.get(blockKey);
          if (existing === undefined)
            blocks.set(blockKey, {
              blockX: soilTile.blockX,
              blockY: soilTile.blockY,
              blockW: soilTile.blockW,
              blockH: soilTile.blockH,
              tillable: 1,
            });
          else existing.tillable += 1;
        }
        continue;
      }
      if (!readKeys.has(tile)) {
        unread += 1;
        line += MARK_UNREAD;
        continue;
      }
      notSoil += 1;
      line += MARK_NOT_SOIL;
    }
    shape.push(line);
  }

  const tiles = (x1 - x0 + 1) * (y1 - y0 + 1);
  const keptTodo = todo.slice(0, Math.max(0, limit));
  const keptBlocked = namedBlocked.slice(0, Math.max(0, limit));
  const orderedBlocks = [...blocks.values()].sort(
    (left, right) =>
      right.tillable - left.tillable ||
      left.blockY - right.blockY ||
      left.blockX - right.blockX ||
      left.blockW - right.blockW,
  );
  const parts = [`${String(tiles)} tile(s) named`, `worked ${String(workedCount)}`];
  if (alreadyTilled > 0) parts.push(`already tilled ${String(alreadyTilled)}`);
  if (blockedCount > 0) parts.push(`blocked ${String(blockedCount)}`);
  if (notSoil > 0) parts.push(`not soil ${String(notSoil)}`);
  if (unread > 0) parts.push(`unread ${String(unread)}`);
  return Object.freeze({
    rect: Object.freeze({ x: Object.freeze({ from: x0, to: x1 }), y: Object.freeze({ from: y0, to: y1 }) }),
    tiles,
    worked: workedCount,
    alreadyTilled,
    blocked: Object.freeze(keptBlocked),
    blockedOmitted: namedBlocked.length - keptBlocked.length,
    notSoil,
    unread,
    todo: Object.freeze(keptTodo),
    todoOmitted: todo.length - keptTodo.length,
    blocks: Object.freeze(orderedBlocks),
    shape: Object.freeze(shape),
    population: parts.join(" · "),
  });
}

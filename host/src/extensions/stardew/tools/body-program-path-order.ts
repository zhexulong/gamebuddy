/** Minimal tile coordinate needed to measure and order step walks. */
export type PlanPathTile = Readonly<{ x: number; y: number }>;

/**
 * Exact Held-Karp travelling-salesman limit; past this size batches use nearest-first with local refinement.
 */
export const PLAN_PATH_EXACT_STEPS = 12;

/** Manhattan walk distance between two tiles. */
export function planTileDistance(from: PlanPathTile, to: PlanPathTile): number {
  return Math.abs(from.x - to.x) + Math.abs(from.y - to.y);
}

/** Total Manhattan walk length across `tiles` starting at `from`. */
export function planPathLength(tiles: readonly PlanPathTile[], from: PlanPathTile): number {
  let length = 0;
  let standing = from;
  for (const tile of tiles) {
    length += planTileDistance(standing, tile);
    standing = tile;
  }
  return length;
}

/**
 * Exact shortest visiting order via Held-Karp dynamic programming, or `undefined` above `PLAN_PATH_EXACT_STEPS`.
 */
export function planShortestOrder(tiles: readonly PlanPathTile[], from: PlanPathTile): readonly number[] | undefined {
  const count = tiles.length;
  if (count === 0 || count > PLAN_PATH_EXACT_STEPS) return undefined;
  const full = (1 << count) - 1;
  const cell = (mask: number, last: number): number => mask * count + last;
  const best = new Array<number>((full + 1) * count).fill(Number.POSITIVE_INFINITY);
  const cameFrom = new Array<number>((full + 1) * count).fill(-1);
  for (let index = 0; index < count; index += 1) best[cell(1 << index, index)] = planTileDistance(from, tiles[index]!);
  for (let mask = 1; mask <= full; mask += 1) {
    for (let last = 0; last < count; last += 1) {
      const walked = best[cell(mask, last)]!;
      if (walked === Number.POSITIVE_INFINITY) continue;
      for (let next = 0; next < count; next += 1) {
        if ((mask & (1 << next)) !== 0) continue;
        const reached = walked + planTileDistance(tiles[last]!, tiles[next]!);
        if (reached >= best[cell(mask | (1 << next), next)]!) continue;
        best[cell(mask | (1 << next), next)] = reached;
        cameFrom[cell(mask | (1 << next), next)] = last;
      }
    }
  }
  let last = 0;
  for (let index = 1; index < count; index += 1) if (best[cell(full, index)]! < best[cell(full, last)]!) last = index;
  const order: number[] = [];
  let mask = full;
  while (mask !== 0) {
    order.push(last);
    const previous = cameFrom[cell(mask, last)]!;
    mask ^= 1 << last;
    last = previous;
  }
  return order.reverse();
}

function twoOptReverseGain(
  tiles: readonly PlanPathTile[],
  from: PlanPathTile,
  order: readonly number[],
  i: number,
  j: number,
): number {
  const prev = i === 0 ? from : tiles[order[i - 1]!]!;
  const startTile = tiles[order[i]!]!;
  const endTile = tiles[order[j]!]!;
  const next = j + 1 < order.length ? tiles[order[j + 1]!]! : null;
  const before = planTileDistance(prev, startTile) + (next === null ? 0 : planTileDistance(endTile, next));
  const after = planTileDistance(prev, endTile) + (next === null ? 0 : planTileDistance(startTile, next));
  return before - after;
}

function reverseOrderSlice(order: number[], i: number, j: number): void {
  for (let lo = i, hi = j; lo < hi; lo += 1, hi -= 1) {
    const temp = order[lo]!;
    order[lo] = order[hi]!;
    order[hi] = temp;
  }
}

function tryTwoOptReverseOnce(tiles: readonly PlanPathTile[], from: PlanPathTile, order: number[]): boolean {
  for (let i = 0; i < order.length - 1; i += 1) {
    for (let j = i + 1; j < order.length; j += 1) {
      if (twoOptReverseGain(tiles, from, order, i, j) <= 0) continue;
      reverseOrderSlice(order, i, j);
      return true;
    }
  }
  return false;
}

function relocateNodeGain(
  tiles: readonly PlanPathTile[],
  from: PlanPathTile,
  order: readonly number[],
  src: number,
  dst: number,
): number {
  const node = tiles[order[src]!]!;
  const prevS = src === 0 ? from : tiles[order[src - 1]!]!;
  const nextS = src + 1 < order.length ? tiles[order[src + 1]!]! : null;
  const removeGain =
    planTileDistance(prevS, node) +
    (nextS === null ? 0 : planTileDistance(node, nextS) - planTileDistance(prevS, nextS));
  const prevD = dst === 0 ? from : tiles[order[dst - 1]!]!;
  const atD = dst < order.length ? tiles[order[dst]!]! : null;
  const insertCost =
    planTileDistance(prevD, node) + (atD === null ? 0 : planTileDistance(node, atD) - planTileDistance(prevD, atD));
  return removeGain - insertCost;
}

function tryRelocateNodeOnce(tiles: readonly PlanPathTile[], from: PlanPathTile, order: number[]): boolean {
  for (let src = 0; src < order.length; src += 1) {
    for (let dst = 0; dst <= order.length; dst += 1) {
      if (dst === src || dst === src + 1) continue;
      if (relocateNodeGain(tiles, from, order, src, dst) <= 0) continue;
      const moved = order.splice(src, 1)[0]!;
      order.splice(dst > src ? dst - 1 : dst, 0, moved);
      return true;
    }
  }
  return false;
}

function tryZeroGainTwoOptUnlock(tiles: readonly PlanPathTile[], from: PlanPathTile, order: number[]): boolean {
  for (let i = 0; i < order.length - 1; i += 1) {
    for (let j = i + 1; j < order.length; j += 1) {
      if (twoOptReverseGain(tiles, from, order, i, j) !== 0) continue;
      reverseOrderSlice(order, i, j);
      if (tryTwoOptReverseOnce(tiles, from, order) || tryRelocateNodeOnce(tiles, from, order)) return true;
      reverseOrderSlice(order, i, j);
    }
  }
  return false;
}

function refineOpenPathOrder(
  tiles: readonly PlanPathTile[],
  from: PlanPathTile,
  initialOrder: readonly number[],
): readonly number[] {
  const order = [...initialOrder];
  if (order.length < 3) return order;
  while (
    tryTwoOptReverseOnce(tiles, from, order) ||
    tryRelocateNodeOnce(tiles, from, order) ||
    tryZeroGainTwoOptUnlock(tiles, from, order)
  ) {
    // Strictly decreasing integer walk length guarantees termination.
  }
  return order;
}

/**
 * Nearest-first order from `from`, refined with 2-opt and single-node relocation for batches above `PLAN_PATH_EXACT_STEPS`.
 */
export function planNearestOrder(tiles: readonly PlanPathTile[], from: PlanPathTile): readonly number[] {
  const remaining = tiles.map((_, index) => index);
  const order: number[] = [];
  let standing = from;
  while (remaining.length > 0) {
    let nearest = 0;
    for (let index = 1; index < remaining.length; index += 1) {
      const candidate = planTileDistance(standing, tiles[remaining[index]!]!);
      if (candidate < planTileDistance(standing, tiles[remaining[nearest]!]!)) nearest = index;
    }
    const chosen = remaining.splice(nearest, 1)[0]!;
    order.push(chosen);
    standing = tiles[chosen]!;
  }
  return refineOpenPathOrder(tiles, from, order);
}

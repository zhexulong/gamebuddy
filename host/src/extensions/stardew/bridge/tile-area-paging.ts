/**
 * ONE LOGICAL TILE READ, IN AS MANY MESSAGES AS THE FRAME NEEDS, AND ONE ANSWER OUT.
 *
 * A rectangle's tiles are now one character each on the wire (see `TileAreaPageResult`), so a farm fits one message and a
 * page is the rare case: a region whose `detail` strings are long enough to fill 128 KiB. Paging is still the Mod's
 * decision and the Mod's token, which is why nothing here parses a cursor - this file asks for the next page, checks that
 * the pages are ONE reading, and hands back the answer with rows.
 *
 * <p>
 * NO CURSOR EVER REACHES A CALLER. A model that had to write a paging loop to see one strip would have a new way to fail
 * (it is the `active_plan_in_flight` shape of friction, a control the model cannot see the end of), so the loop lives
 * here and the assembled answer is what `tileArea` returns. That also makes the answer's own invariant true again:
 * `rows + omitted === w * h` holds for the ANSWER, though it can only hold for a page when the page is the whole
 * question.
 * </p>
 *
 * <p>
 * A SHORT ANSWER IS THE ONE FAILURE THIS FILE MUST MAKE IMPOSSIBLE. Three things are checked and each throws by name:
 * the pages must be contiguous (`tile_area_pages_discontinuous`), they must cover the total the Mod stated
 * (`tile_area_pages_short`), and the loop must end inside `TILE_AREA_PAGE_LIMIT` pages while `hasMore` is true there, a
 * token is always present (`tile_area_pages_unbounded`).
 * </p>
 */

import {
  decodeTileAreaRows,
  type TileAreaPageResult,
  type TileAreaQuery,
  type TileAreaResult,
  type TileAreaRow,
} from "./protocol-observe-navigation.js";
import { TILE_AREA_PAGE_LIMIT } from "./protocol-target-facts.js";

/** Ask the Mod for one page: the original question, then each continuation the Mod's own token named. */
export type TileAreaPageReader = (question: TileAreaQuery) => Promise<TileAreaPageResult>;

export async function readTileAreaPaged(
  request: TileAreaQuery,
  requestPage: TileAreaPageReader,
): Promise<TileAreaResult> {
  const pages: TileAreaPageResult[] = [];
  let page = await requestPage(request);
  pages.push(page);
  while (page.status === "answered" && page.page.hasMore) {
    // The bound is the RECTANGLE's, not the transport's: a read that needs more pages than the ceiling's arithmetic allows
    // is refused by name rather than returned short, and a page that says "more" without a token is the same defect one
    // step earlier.
    if (pages.length >= TILE_AREA_PAGE_LIMIT || page.page.cursor === null)
      throw new Error(`tile_area_pages_unbounded:${describeQuestion(request)}:${String(pages.length)}`);
    page = await requestPage({ cursor: page.page.cursor });
    pages.push(page);
  }

  return assemble(request, pages);
}

function assemble(request: TileAreaQuery, pages: readonly TileAreaPageResult[]): TileAreaResult {
  const first = pages[0];
  if (first === undefined) throw new Error(`tile_area_pages_unbounded:${describeQuestion(request)}:0`);
  // A refusal is an answer: nothing was read, and the sentence that says why is the Mod's own.
  if (first.status !== "answered") return toResult(first, []);
  const last = pages[pages.length - 1] ?? first;

  const rows: TileAreaRow[] = [];
  let covered = 0;
  for (const page of pages) {
    if (page.status !== "answered") return toResult(page, []);
    if (page.page.start !== covered)
      throw new Error(
        `tile_area_pages_discontinuous:${describeQuestion(request)}:${String(covered)}:${String(page.page.start)}`,
      );
    if (page.page.total !== first.page.total || page.w !== first.w || page.h !== first.h)
      throw new Error(`tile_area_pages_discontinuous:${describeQuestion(request)}:${String(covered)}:another_question`);
    const decoded = decodeTileAreaRows(page);
    rows.push(...decoded);
    covered += decoded.length;
  }

  if (covered !== first.page.total || rows.length !== first.page.total)
    throw new Error(
      `tile_area_pages_short:${describeQuestion(request)}:${String(rows.length)}:${String(first.page.total)}`,
    );
  return toResult(first, rows, last.revision);
}

/** One page's answer as the assembled answer: the box and the refusal sentence are the Mod's, the rows are this side's. */
function toResult(
  page: TileAreaPageResult,
  rows: readonly TileAreaRow[],
  revision: number = page.revision,
): TileAreaResult {
  return Object.freeze({
    status: page.status,
    detail: page.detail,
    x: page.x,
    y: page.y,
    w: page.w,
    h: page.h,
    location: page.location,
    locationDisplayName: page.locationDisplayName ?? null,
    revision,
    areaLimit: page.areaLimit,
    rows: page.status === "answered" ? Object.freeze(rows) : null,
    omitted: page.omitted,
  });
}

/** The question, named the way a failure message can be acted on: a box, or how many points, or a continuation. */
function describeQuestion(request: TileAreaQuery): string {
  if ("cursor" in request) return `resumed:${String(request.cursor.length)}`;
  if ("tiles" in request) return `points:${String(request.tiles.length)}`;
  return `${String(request.w)}x${String(request.h)}@${String(request.x)},${String(request.y)}`;
}

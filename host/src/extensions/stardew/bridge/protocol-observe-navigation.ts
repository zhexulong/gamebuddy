/**
 * Observe-scene, data-query, tile-area, navigation-read, destination-index, and destination-selector
 * wire types and validation extracted from `protocol.ts`. Zero imports from `protocol.ts` keep the
 * module graph a strict DAG.
 */

import {
  hasExactKeys,
  hasOnlyKeys,
  isBoundedNonEmptyString,
  isNonNegativeSafeInteger,
  isOpaqueId,
  isPositiveSafeInteger,
  isReasonCode,
  isRecord,
} from "./protocol-target-facts.js";
import type { DataQueryFieldValue, DataQueryResult, DataQueryRow } from "../../../bridge-protocol/content-table.js";

export type { DataQueryFieldValue, DataQueryResult, DataQueryRow };

export type ObserveSceneVocabularyRules = Readonly<{
  kinds: ReadonlySet<string>;
  directions: ReadonlySet<string>;
  groundKinds: ReadonlySet<string>;
  truncationReasons: ReadonlySet<string>;
}>;

export type NavigationSelector = Readonly<{
  kind: "label" | "ref";
  label: string | null;
  ref: string | null;
}>;

/**
 * One engine content-table query: a table name, and optionally one row of it.
 *
 * `table` is an ENGINE table name (`FarmAnimals`, `Shops`, `Machines`, ...), resolved by the Mod against its own
 * registry. It is a free string here on purpose: the Mod is the authority on which tables exist, so a table added to
 * a future game version needs no Host edit, and a name the engine does not have comes back as a named `unknown_table`
 * rather than as an empty answer.
 */
export type DataQueryRequest = Readonly<{ table: string; key: string | null }>;

/**
 * One rectangle question: the tiles `x..x+w-1` by `y..y+h-1` of the actor's current location.
 *
 * The four numbers are bounded by the wire's own corruption bound on both sides; the AREA CEILING belongs to the Mod's
 * answer (`area_too_large`), not to this frame, because a caller that asks for more than a whole map must be told the
 * ceiling rather than have its request rejected with no statement of it.
 */
export type TileAreaRequest = Readonly<{ x: number; y: number; w: number; h: number }>;

/**
 * ONE POINT QUESTION: the tiles the caller named, answered for exactly those tiles.
 *
 * <p>
 * A POINT LIST IS NOT A PADDED RECTANGLE, and it is not answered from the published snapshot either. Measured 2026-12-05
 * (`cadc09cb`, line 24): a model named two tree coordinates and was told `未覆盖`, because the question was answered out
 * of the six-tile published snapshot while the map already held both trees. A coordinate somebody wrote down is a
 * question the Mod can answer wherever it stands - the publication radius has nothing to do with it.
 * </p>
 * <p>
 * A SEPARATE SHAPE, NEVER AN OPTIONAL FIELD ON `TileAreaRequest`: the Mod's parser admits exactly one of the forms and
 * refuses a frame carrying two or none of them (`invalid_tile_area_request`). The answer has no rectangle to state, so it
 * states ITS QUESTION's size instead - `w` is the number of points, `h` is 1 and `x`/`y` are the first point - and says
 * which form it answered in `detail` (`inspect_tiles_points:<n>`) so that box is never read as a strip.
 * </p>
 */
export type TileAreaPointsRequest = Readonly<{ tiles: readonly Readonly<{ x: number; y: number }>[] }>;

/**
 * ONE CONTINUATION: the Mod's own page token for a question this side already asked.
 *
 * <p>
 * OPAQUE BY CONSTRUCTION - this side neither mints nor parses it. A rectangle bigger than one message is read in pages,
 * and the token is how the Mod says where the next page resumes; `readTileAreaPaged` echoes it back verbatim until
 * `hasMore` is false, so the model is handed one assembled answer and never a cursor. A token on this side is a string of
 * the frame's own bound because a point-list token carries the coordinates it has not answered yet.
 * </p>
 */
export type TileAreaCursorRequest = Readonly<{ cursor: string }>;

/** The shapes one tile-area question travels in: a rectangle, the points named outright, or a page token. */
export type TileAreaQuery = TileAreaRequest | TileAreaPointsRequest | TileAreaCursorRequest;

/**
 * One tile of a rectangle: the facts a planner decides from, each owned by one function on the Mod.
 *
 * `tillable` is the Hoe's own admission predicate, `passable` the planner's own step test, and `occupant` the engine's
 * stored thing on the tile (`none` when free). There is no `fixture` field: a fixture plants real engine entities, so
 * the occupant and soil facts already carry it.
 *
 * TWO OCCUPANT FIELDS, TWO VOCABULARIES: `occupant` names the engine's runtime TYPE, and `occupantKind` names what
 * stands there in the words a `for_each` `where: [{ occupant: ... }]` filter uses (`TileOccupancy.Of`, the function the
 * pass's own row reads). A weed is `object` in the first and `weed` in the second; a crop tile is `none` in the first
 * and `crop` in the second, so a filter written against `occupant` claims nothing.
 *
 * AND THE OBJECT BEHIND THE WORD: `occupantKind: tree` is a category, so a tree's own state travels beside it - species,
 * growth stage, moss, stump and tap. They are NULL on a tile no tree stands on, which is why they are `| null` rather
 * than optional: "there is no tree here" must never be spelled the same way as "a tree without moss".
 *
 * `observedAtRevision` IS PER TILE. The page it was decoded from states the world revision it was read at, and pages can
 * be read at different instants, so a rectangle's rows do not share one revision: a tile from an earlier page is older,
 * and lane B's accumulation is keyed on exactly this field. It is decoded, never sent - the wire's grid does not repeat a
 * number per tile.
 */
export type TileAreaRow = Readonly<{
  x: number;
  y: number;
  tillable: boolean;
  occupant: string;
  occupantKind: string;
  hoed: boolean;
  watered: boolean;
  crop: boolean;
  passable: boolean;
  surface: string;
  treeSpecies: string | null;
  treeGrowthStage: number | null;
  treeMoss: boolean | null;
  treeStump: boolean | null;
  treeTapped: boolean | null;
  /** Absent on hand-built rows that predate the field; a decoded wire row always carries its cell's value. */
  toolBlock?: TileAreaToolBlock | null;
  detail: string | null;
  observedAtRevision: number;
}>;

/**
 * One tile's structured tool block, exactly as the wire carries it, or null under baseline silence.
 *
 * <p>
 * Language-neutral on purpose: the Mod publishes the fact (tool word, required tier, why the pack cannot answer it) and
 * the Host renders it with its one tool vocabulary. `state` is the Mod's closed set: `not_owned`, `upgrade_insufficient`,
 * `being_upgraded`; `daysLeft` is a number only for `being_upgraded`.
 * </p>
 */
export type TileAreaToolBlock = Readonly<{
  toolWord: string;
  requiredUpgrade: number;
  state: "not_owned" | "upgrade_insufficient" | "being_upgraded";
  daysLeft: number | null;
}>;

/**
 * The refusals a tile-area answer may name, and the ONE declaration of that vocabulary on this side.
 *
 * <p>
 * THE MOD'S OWN CLOSED SET (`TileAreaQuery.Answer`). `answer_too_large` is now the last resort rather than the common
 * bound: a rectangle used to be refused whole at ~436 tiles because one fat row per tile cost ~263 bytes, and the grid
 * encoding replaced that with one character per tile, so a rectangle larger than one message is PAGED. What is left of
 * `answer_too_large` is the single-tile case (a page of one tile that still cannot fit), and the two new words name the
 * paging failures a caller can cause: a cursor the Mod did not mint (`invalid_cursor`) and a cursor whose location the
 * actor has left (`location_changed`).
 * </p>
 *
 * `protocol/bridge-v1.schema.json`'s `$defs.tileAreaResult.properties.status.enum` is the same set on the wire, and
 * `tile-area-bound-agreement.test.ts` derives both from the Mod's source so neither can lose a member in silence.
 */
export const TILE_AREA_REFUSAL_STATUSES = Object.freeze([
  "answer_too_large",
  "area_too_large",
  "invalid_cursor",
  "invalid_rectangle",
  "location_changed",
  "off_map",
  "world_unavailable",
] as const);

const TILE_AREA_REFUSAL_STATUS_SET: ReadonlySet<string> = new Set<string>(TILE_AREA_REFUSAL_STATUSES);

/** Every status one answer may carry: the answered case, then the Mod's refusals. */
export type TileAreaResultStatus = "answered" | (typeof TILE_AREA_REFUSAL_STATUSES)[number];

/**
 * One page of a tile-area answer, exactly as the wire carries it: the grid instead of the rows, and where this page sits
 * inside the question.
 *
 * `grid.cells` is one character per tile into `grid.legend`, so a tile costs a byte instead of the ~263 a fat row cost.
 * `page.start` is this page's first index in the question's own order (row-major for a rectangle, the caller's order for
 * a point list), `page.total` is the question's tile count on EVERY page, and `page.hasMore` is what says the read is not
 * finished - a short page therefore cannot read as a complete one.
 */
export type TileAreaPageResult = Readonly<{
  status: TileAreaResultStatus;
  detail: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  location: string | null;
  locationDisplayName?: string | null;
  revision: number;
  areaLimit: number;
  omitted: number;
  page: TileAreaPage;
  grid: TileAreaGrid | null;
}>;

/** Where one page sits inside its question, and the Mod's token for the page after it. */
export type TileAreaPage = Readonly<{
  start: number;
  total: number;
  hasMore: boolean;
  cursor: string | null;
}>;

/** One page's tiles in their compact form: a cell per tile, a shared legend, and the cells' own `detail` strings. */
export type TileAreaGrid = Readonly<{
  cellWidth: number;
  cells: string;
  legend: readonly TileAreaCell[];
  details: readonly Readonly<{ index: number; text: string }>[];
  points: readonly Readonly<{ x: number; y: number }>[] | null;
}>;

/** One tile's facts with no position: everything a row says except `x`, `y` and `detail`. */
export type TileAreaCell = Readonly<{
  tillable: boolean;
  occupant: string;
  occupantKind: string;
  hoed: boolean;
  watered: boolean;
  crop: boolean;
  passable: boolean;
  surface: string;
  treeSpecies: string | null;
  treeGrowthStage: number | null;
  treeMoss: boolean | null;
  treeStump: boolean | null;
  treeTapped: boolean | null;
  toolBlock: TileAreaToolBlock | null;
}>;

/**
 * The answer to one tile-area question, ASSEMBLED: every page's rows and nothing about pages.
 *
 * `rows` is decoded from the wire's grid, which is why this type has no `grid`: nothing above this line needs to know how
 * a tile was written down, and `rows.length + omitted === w * h` holds here (it does not hold for one page of a larger
 * question, which is why the wire's own shape says `page` instead).
 */
export type TileAreaResult = Readonly<{
  status: TileAreaResultStatus;
  detail: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  location: string | null;
  locationDisplayName?: string | null;
  revision: number;
  areaLimit: number;
  rows: readonly TileAreaRow[] | null;
  omitted: number;
}>;

export type NavigationReadRequest =
  | Readonly<{ operation: "inspect_world_map"; args: Readonly<Record<string, never>> }>
  | Readonly<{ operation: "inspect_world_map"; args: Readonly<{ nodeRef: string }> }>
  | Readonly<{ operation: "inspect_world_map"; args: Readonly<{ cursor: string }> }>
  | Readonly<{ operation: "find_destination"; args: Readonly<{ query: string }> }>;

/** Typed, read-only scene observation request. The Mod applies the default radius when omitted. */
export type ObserveSceneRequest = Readonly<{ radius?: number }>;

export type NavigationWorldMapEntry = Readonly<{
  label: string;
  contextLabel: string | null;
  nodeRef: string | null;
  destination: NavigationSelector | null;
}>;

export type NavigationSearchCandidate = Readonly<{
  label: string;
  contextLabel: string | null;
  destination: NavigationSelector;
  unlockState: "unknown";
}>;

export type DestinationMatchReason = "exact_current_locale" | "exact_fallback_locale" | "exact_alias";
export type NavigationReadResult =
  | Readonly<{
      status: "succeeded";
      reason: "world_map_observed";
      entries: readonly NavigationWorldMapEntry[];
      nextCursor: string | null;
      candidates: null;
      destination: null;
      unlockState: null;
    }>
  | Readonly<{
      status: "resolved";
      reason: DestinationMatchReason;
      entries: null;
      nextCursor: null;
      candidates: null;
      destination: NavigationSelector;
      unlockState: "unknown";
    }>
  | Readonly<{
      status: "candidates";
      reason: "ambiguous_exact" | "fuzzy_match";
      entries: null;
      nextCursor: null;
      candidates: readonly NavigationSearchCandidate[];
      destination: null;
      unlockState: null;
    }>
  | Readonly<{
      status: "not_found" | "invalid" | "blocked";
      reason: string;
      entries: null;
      nextCursor: null;
      candidates: null;
      destination: null;
      unlockState: null;
    }>;

export type DestinationIndexRow = Readonly<{
  label: string;
  contextLabel: string | null;
  fallbackLabel: string | null;
  aliases: readonly string[];
  relatedNpcs: readonly string[];
  serviceTerms: readonly string[];
  ref: string;
}>;

/** One destination-name publication request: the whole directory of the current generation, and nothing else. */
export type DestinationIndexRequest = Readonly<Record<string, never>>;

export type DestinationIndexResult =
  | Readonly<{
      status: "index";
      reason: "destination_index_published";
      generation: string;
      destinations: readonly DestinationIndexRow[];
    }>
  | Readonly<{
      status: "blocked";
      reason: string;
      generation: null;
      destinations: null;
    }>;

const MAXIMUM_SCENE_GROUND_EXCEPTIONS = 12;

/**
 * Validate the ground summary. `null` means the Mod did not scan tiles, which is
 * different from "scanned and found nothing"; the counts must otherwise stay
 * self-consistent so the Agent can trust `dominantTileCount`.
 */
function validateObserveSceneGround(value: unknown, groundKinds: ReadonlySet<string>): boolean {
  if (value === null) return true;
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, [
        "dominantKind",
        "dominantTileCount",
        "scannedTileCount",
        "exceptions",
        "omittedExceptionTileCount",
      ])
    )
  )
    return false;
  if (typeof value.dominantKind !== "string" || !groundKinds.has(value.dominantKind)) return false;
  if (!Number.isSafeInteger(value.dominantTileCount) || (value.dominantTileCount as number) < 0) return false;
  if (!Number.isSafeInteger(value.scannedTileCount) || (value.scannedTileCount as number) < 0) return false;
  if ((value.dominantTileCount as number) > (value.scannedTileCount as number)) return false;
  if (!Number.isSafeInteger(value.omittedExceptionTileCount) || (value.omittedExceptionTileCount as number) < 0)
    return false;
  if (!Array.isArray(value.exceptions) || value.exceptions.length > MAXIMUM_SCENE_GROUND_EXCEPTIONS) return false;
  return value.exceptions.every(
    (tile) =>
      isRecord(tile) &&
      hasExactKeys(tile, ["tileX", "tileY", "kind"]) &&
      Number.isSafeInteger(tile.tileX) &&
      Number.isSafeInteger(tile.tileY) &&
      typeof tile.kind === "string" &&
      groundKinds.has(tile.kind),
  );
}

export function isValidObserveSceneRequest(value: unknown): value is ObserveSceneRequest {
  return isRecord(value) && validateObserveSceneRequest(value) === null;
}

export function validateObserveSceneRequest(value: Record<string, unknown>): string | null {
  if (hasExactKeys(value, [])) return null;
  return hasExactKeys(value, ["radius"]) &&
    Number.isSafeInteger(value.radius) &&
    (value.radius as number) >= 0 &&
    (value.radius as number) <= 30
    ? null
    : "invalid_observe_scene_request";
}

export function validateObserveSceneResultWithRules(
  value: Record<string, unknown>,
  rules: ObserveSceneVocabularyRules,
): string | null {
  if (
    !(
      hasExactKeys(value, [
        "observationId",
        "currentLocation",
        "currentRegion",
        "affordances",
        "summary",
        "partial",
        "truncatedReason",
        "ground",
      ]) &&
      isOpaqueId(value.observationId) &&
      boundedSceneText(value.currentLocation, 128) &&
      boundedSceneText(value.currentRegion, 128) &&
      boundedSceneText(value.summary, 512)
    ) ||
    typeof value.partial !== "boolean" ||
    !Array.isArray(value.affordances) ||
    value.affordances.length > 20 ||
    (value.partial
      ? typeof value.truncatedReason !== "string" || !rules.truncationReasons.has(value.truncatedReason)
      : value.truncatedReason !== null) ||
    !validateObserveSceneGround(value.ground, rules.groundKinds)
  )
    return "invalid_observe_scene_result";
  const refs = new Set<string>();
  return value.affordances.every((affordance) => {
    const allowReachable = affordance.reachable !== undefined;
    const allowIdentity = affordance.identity !== undefined;
    const expectedKeys = ["ref", "kind", "name", "distance", "direction", "actionHint"];
    if (allowReachable) expectedKeys.push("reachable");
    if (allowIdentity) expectedKeys.push("identity");
    if (
      !(isRecord(affordance) && hasExactKeys(affordance, expectedKeys)) ||
      (allowIdentity && !boundedSceneText(affordance.identity, 128)) ||
      !isSceneReference(affordance.ref) ||
      typeof affordance.kind !== "string" ||
      !rules.kinds.has(affordance.kind) ||
      !boundedSceneText(affordance.name, 128) ||
      !Number.isSafeInteger(affordance.distance) ||
      (affordance.distance as number) < 0 ||
      (affordance.distance as number) > 30 ||
      typeof affordance.direction !== "string" ||
      !rules.directions.has(affordance.direction) ||
      (affordance.actionHint !== null && !boundedSceneText(affordance.actionHint, 160)) ||
      (allowReachable && affordance.reachable !== null && typeof affordance.reachable !== "boolean") ||
      refs.has(affordance.ref)
    )
      return false;
    refs.add(affordance.ref as string);
    return true;
  })
    ? null
    : "invalid_observe_scene_result";
}

function boundedSceneText(value: unknown, maximumLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= maximumLength &&
    !/[\u0000-\u001f\u007f\u0080-\u009f]/u.test(value)
  );
}

function isSceneReference(value: unknown): value is string {
  return typeof value === "string" && /^sr1_[A-Za-z0-9_-]{16}$/.test(value);
}

export function validateDataQueryRequest(value: Record<string, unknown>): string | null {
  if (!hasExactKeys(value, ["table", "key"])) return "invalid_data_query_request";
  if (!isBoundedNonEmptyString(value.table, 64)) return "invalid_data_query_request";
  if (value.key !== null && !isBoundedNonEmptyString(value.key, 128)) return "invalid_data_query_request";
  return null;
}

/**
 * A content-table answer, in the Mod's own closed vocabulary.
 *
 * `population` is -1 exactly when no table was found to count, and every status that carries no rows says why in
 * `detail`: an answer that names nothing is the defect this shape exists to prevent.
 */
export function validateDataQueryResult(value: Record<string, unknown>): string | null {
  if (!hasExactKeys(value, ["status", "table", "population", "ids", "row", "detail"]))
    return "invalid_data_query_result";
  if (!isBoundedNonEmptyString(value.table, 64)) return "invalid_data_query_result";
  if (typeof value.population !== "number" || !Number.isSafeInteger(value.population))
    return "invalid_data_query_result";
  if (value.status === "index")
    return value.population >= 0 && isDataQueryIds(value.ids) && value.row === null && value.detail === null
      ? null
      : "invalid_data_query_result";
  if (value.status === "row")
    return value.population >= 0 && value.ids === null && isDataQueryRow(value.row) && value.detail === null
      ? null
      : "invalid_data_query_result";
  if (value.status === "absent_row" || value.status === "unknown_table" || value.status === "not_projectable")
    return value.population >= -1 &&
      value.ids === null &&
      value.row === null &&
      isBoundedNonEmptyString(value.detail, 512)
      ? null
      : "invalid_data_query_result";
  return "invalid_data_query_result";
}

/**
 * The `detail` an ANSWERED answer carries when the Mod answered the point form, and this side's one spelling of it.
 *
 * It exists because the point form's box is its question, not a rectangle: `w` points and `h` 1 would otherwise read as
 * a one-row strip. The count is the Mod's own, and it is the same fact as `w`, which is why the validator below holds the
 * two to each other rather than accepting any string with this prefix.
 */
const TILE_AREA_POINTS_DETAIL = "inspect_tiles_points:";

const TILE_AREA_COORDINATE_LIMIT = 1000;
const TILE_AREA_SIDE_LIMIT = 1000;
/** The frame's own bound on a point-list cursor, which carries the coordinates it has not answered yet. */
const TILE_AREA_CURSOR_LIMIT = 120_000;
/** The widest cell the Mod writes: three characters address 262,144 legend entries, above any legal area. */
const TILE_AREA_CELL_WIDTH_LIMIT = 3;

/**
 * The alphabet a cell is written in, and the Mod's own (`TileAreaGridEncoding.Alphabet`).
 *
 * A HAND-READABLE MIRROR OF A WIRE CONSTANT IS A DRIFT RISK, which is why `tile-area-bound-agreement.test.ts` reads the
 * Mod's declaration and compares the two rather than trusting this line, and why the conformance suite drives the real
 * encoder through the real validator. A cell character neither side agrees about would turn a rectangle into
 * `invalid_tile_area_result` and close the bridge.
 */
const TILE_AREA_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function validateTileAreaRequest(value: Record<string, unknown>): string | null {
  const coordinate = (entry: unknown): boolean =>
    Number.isSafeInteger(entry) && Math.abs(entry as number) <= TILE_AREA_COORDINATE_LIMIT;
  const side = (entry: unknown): boolean =>
    Number.isSafeInteger(entry) && (entry as number) >= 1 && (entry as number) <= TILE_AREA_SIDE_LIMIT;
  if (hasExactKeys(value, ["x", "y", "w", "h"]))
    return coordinate(value.x) && coordinate(value.y) && side(value.w) && side(value.h)
      ? null
      : "invalid_tile_area_request";
  if (hasExactKeys(value, ["tiles"]))
    return Array.isArray(value.tiles) &&
      value.tiles.length > 0 &&
      value.tiles.every(
        (point) => isRecord(point) && hasExactKeys(point, ["x", "y"]) && coordinate(point.x) && coordinate(point.y),
      )
      ? null
      : "invalid_tile_area_request";
  if (hasExactKeys(value, ["cursor"])) return isOpaqueCursor(value.cursor) ? null : "invalid_tile_area_request";
  return "invalid_tile_area_request";
}

export function validateTileAreaResult(value: Record<string, unknown>): string | null {
  const baseKeys = [
    "status",
    "detail",
    "x",
    "y",
    "w",
    "h",
    "location",
    "revision",
    "areaLimit",
    "omitted",
    "page",
    "grid",
  ] as const;
  const withDisplayName = hasExactKeys(value, [...baseKeys, "locationDisplayName"]);
  if (!withDisplayName && !hasExactKeys(value, baseKeys)) return "invalid_tile_area_result";
  if (withDisplayName && value.locationDisplayName !== null && !boundedSceneText(value.locationDisplayName, 128))
    return "invalid_tile_area_result";
  if (!["x", "y", "w", "h"].every((key) => Number.isSafeInteger(value[key]))) return "invalid_tile_area_result";
  if (!(isNonNegativeSafeInteger(value.revision) && isPositiveSafeInteger(value.areaLimit)))
    return "invalid_tile_area_result";
  if (!isNonNegativeSafeInteger(value.omitted)) return "invalid_tile_area_result";
  const page = value.page;
  if (
    !isRecord(page) ||
    !hasExactKeys(page, ["start", "total", "hasMore", "cursor"]) ||
    !isNonNegativeSafeInteger(page.start) ||
    !isNonNegativeSafeInteger(page.total) ||
    typeof page.hasMore !== "boolean" ||
    !(page.cursor === null || isOpaqueCursor(page.cursor)) ||
    // A PAGE THAT SAYS IT IS THE LAST ONE HAS NO TOKEN, AND ONE THAT IS NOT HAS ONE: `hasMore` without a token is a read
    // that cannot continue, and a token without `hasMore` is one nobody asked for.
    page.hasMore !== (page.cursor !== null)
  )
    return "invalid_tile_area_result";
  if (value.status === "answered") {
    if (!boundedSceneText(value.location, 128)) return "invalid_tile_area_result";
    // A PAGE CARRIES EVERY TILE IT READ, so a short page is never spelled as `omitted`: the only reason a tile would be
    // missing from the grid is that the read failed, and that is a refusal rather than a count.
    if (value.omitted !== 0) return "invalid_tile_area_result";
    const grid = value.grid;
    if (!isRecord(grid) || !isTileAreaGrid(grid)) return "invalid_tile_area_result";
    const tiles = (grid.cells as string).length / (grid.cellWidth as number);
    // THE QUESTION'S OWN ARITHMETIC: `page.total` is `w * h` (a point list states `w` points and `h` 1), so the answer's
    // box is still the whole question and a page is a slice of it.
    if (page.total !== (value.w as number) * (value.h as number)) return "invalid_tile_area_result";
    if (page.start + tiles > page.total) return "invalid_tile_area_result";
    // A page that carries nothing yet claims another page is a read that never advances.
    if (page.hasMore && tiles === 0) return "invalid_tile_area_result";
    const points = grid.points as readonly Readonly<{ x: number; y: number }>[] | null;
    if (tiles > 0 && (grid.legend as readonly TileAreaCell[]).length === 0) return "invalid_tile_area_result";
    if (points !== null && points.length !== tiles) return "invalid_tile_area_result";
    // An answered answer says nothing about itself, unless it answered the point form: then `detail` names that form and
    // the count it names IS `w`, and the page carries the coordinates the grid cannot express. Refusing either would close
    // the bridge on every live point read.
    if (value.detail === null) return points === null ? null : "invalid_tile_area_result";
    return isTileAreaPointsAnswer(value.detail, value.w as number) && points !== null
      ? null
      : "invalid_tile_area_result";
  }
  if (TILE_AREA_REFUSAL_STATUS_SET.has(value.status as string))
    return value.grid === null &&
      value.location === null &&
      isBoundedNonEmptyString(value.detail, 512) &&
      page.start === 0 &&
      page.total === 0 &&
      !page.hasMore
      ? null
      : "invalid_tile_area_result";
  return "invalid_tile_area_result";
}

/** Whether one answered answer's `detail` says it answered the point form, for the point count it states. */
function isTileAreaPointsAnswer(detail: unknown, points: number): boolean {
  return detail === `${TILE_AREA_POINTS_DETAIL}${String(points)}`;
}

/** The Mod's page token: opaque here, bounded because a point-list token carries its unanswered coordinates. */
function isOpaqueCursor(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= TILE_AREA_CURSOR_LIMIT;
}

/**
 * One page's compact grid, validated against its own arithmetic: the cells are indices into the legend, the details are
 * addressed by cell index, and the point coordinates are present exactly when the form has no arithmetic of its own.
 */
function isTileAreaGrid(value: Record<string, unknown>): boolean {
  if (!hasExactKeys(value, ["cellWidth", "cells", "legend", "details", "points"])) return false;
  const width = value.cellWidth;
  if (!(Number.isSafeInteger(width) && (width as number) >= 1 && (width as number) <= TILE_AREA_CELL_WIDTH_LIMIT))
    return false;
  const cells = value.cells;
  if (typeof cells !== "string" || cells.length % (width as number) !== 0) return false;
  const legend = value.legend;
  if (!Array.isArray(legend) || legend.length > Math.pow(TILE_AREA_ALPHABET.length, width as number)) return false;
  if (!legend.every((cell) => isTileAreaCell(cell))) return false;
  const tiles = cells.length / (width as number);
  for (let index = 0; index < tiles; index++) {
    let value = 0;
    for (let digit = 0; digit < (width as number); digit++) {
      const character = TILE_AREA_ALPHABET.indexOf(cells[index * (width as number) + digit] ?? "");
      if (character < 0) return false;
      value = value * TILE_AREA_ALPHABET.length + character;
    }
    if (value >= legend.length) return false;
  }
  const details = value.details;
  if (!Array.isArray(details)) return false;
  let previous = -1;
  for (const detail of details) {
    if (!isRecord(detail) || !hasExactKeys(detail, ["index", "text"])) return false;
    if (!isNonNegativeSafeInteger(detail.index) || (detail.index as number) >= tiles) return false;
    // ASCENDING AND UNIQUE: two details for one tile would be two answers to one question, and the decoder takes the
    // first it meets.
    if ((detail.index as number) <= previous) return false;
    if (!isBoundedNonEmptyString(detail.text, 256)) return false;
    previous = detail.index as number;
  }
  const points = value.points;
  if (points === null) return true;
  if (!Array.isArray(points)) return false;
  return points.every(
    (point) =>
      isRecord(point) &&
      hasExactKeys(point, ["x", "y"]) &&
      Number.isSafeInteger(point.x) &&
      Number.isSafeInteger(point.y),
  );
}

const TILE_AREA_CELL_KEYS = [
  "tillable",
  "occupant",
  "occupantKind",
  "hoed",
  "watered",
  "crop",
  "passable",
  "surface",
  "treeSpecies",
  "treeGrowthStage",
  "treeMoss",
  "treeStump",
  "treeTapped",
  "toolBlock",
] as const;

function isTileAreaToolBlock(value: unknown): value is TileAreaToolBlock {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["toolWord", "requiredUpgrade", "state", "daysLeft"]) &&
    isBoundedNonEmptyString(value.toolWord, 32) &&
    typeof value.requiredUpgrade === "number" &&
    Number.isSafeInteger(value.requiredUpgrade) &&
    value.requiredUpgrade >= 0 &&
    value.requiredUpgrade <= 4 &&
    (value.state === "not_owned" || value.state === "upgrade_insufficient" || value.state === "being_upgraded") &&
    (value.daysLeft === null ||
      (typeof value.daysLeft === "number" && Number.isSafeInteger(value.daysLeft) && value.daysLeft >= 0)) &&
    (value.state === "being_upgraded" ? typeof value.daysLeft === "number" : value.daysLeft === null)
  );
}

function isTileAreaCell(value: unknown): value is TileAreaCell {
  return (
    isRecord(value) &&
    hasExactKeys(value, TILE_AREA_CELL_KEYS) &&
    typeof value.tillable === "boolean" &&
    isBoundedNonEmptyString(value.occupant, 64) &&
    isBoundedNonEmptyString(value.occupantKind, 64) &&
    typeof value.hoed === "boolean" &&
    typeof value.watered === "boolean" &&
    typeof value.crop === "boolean" &&
    typeof value.passable === "boolean" &&
    isBoundedNonEmptyString(value.surface, 96) &&
    (value.treeSpecies === null || isBoundedNonEmptyString(value.treeSpecies, 32)) &&
    (value.treeGrowthStage === null ||
      (typeof value.treeGrowthStage === "number" &&
        Number.isSafeInteger(value.treeGrowthStage) &&
        value.treeGrowthStage >= 0 &&
        value.treeGrowthStage <= 20)) &&
    // ABSENT IS NOT FALSE. The five tree facts are `null` on a tile no tree stands on, and `false` only when a tree is
    // there without that state; a validator that coerced one into the other is the defect this cell was grown to fix.
    (value.treeMoss === null || typeof value.treeMoss === "boolean") &&
    (value.treeStump === null || typeof value.treeStump === "boolean") &&
    (value.treeTapped === null || typeof value.treeTapped === "boolean") &&
    (value.toolBlock === null || isTileAreaToolBlock(value.toolBlock))
  );
}

/**
 * One page's rows, rebuilt from the grid: the position from the page's own arithmetic (or from the point list), the facts
 * from the legend entry its cell names, and the detail the page addresses.
 *
 * `observedAtRevision` is stamped from the page's `revision`, which is the world revision that page was read at: pages of
 * one question can be read at different instants, so this is a PER-TILE fact and not an answer-wide one.
 */
export function decodeTileAreaRows(page: TileAreaPageResult): readonly TileAreaRow[] {
  if (page.status !== "answered" || page.grid === null) return [];
  const { cellWidth, cells, legend, details, points } = page.grid;
  const tiles = cells.length / cellWidth;
  const detailByIndex = new Map<number, string>();
  for (const detail of details) detailByIndex.set(detail.index, detail.text);
  const rows: TileAreaRow[] = [];
  for (let index = 0; index < tiles; index++) {
    let cell = 0;
    for (let digit = 0; digit < cellWidth; digit++)
      cell = cell * TILE_AREA_ALPHABET.length + TILE_AREA_ALPHABET.indexOf(cells[index * cellWidth + digit] ?? "");
    const entry = legend[cell];
    if (entry === undefined) continue;
    const position = points === null ? rectanglePosition(page, index) : (points[index] ?? { x: page.x, y: page.y });
    rows.push(
      Object.freeze({
        x: position.x,
        y: position.y,
        ...entry,
        detail: detailByIndex.get(index) ?? null,
        observedAtRevision: page.revision,
      }),
    );
  }
  return Object.freeze(rows);
}

/** The index's tile on the question's own box: row-major from the answer's origin, offset by the page's start. */
function rectanglePosition(page: TileAreaPageResult, index: number): Readonly<{ x: number; y: number }> {
  const absolute = page.page.start + index;
  return { x: page.x + (absolute % page.w), y: page.y + Math.floor(absolute / page.w) };
}

function isDataQueryIds(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= 4096 && value.every((id) => isBoundedNonEmptyString(id, 128));
}

function isDataQueryRow(value: unknown): value is DataQueryRow {
  if (!(isRecord(value) && hasExactKeys(value, ["id", "fields"]) && isBoundedNonEmptyString(value.id, 128)))
    return false;
  if (!isRecord(value.fields)) return false;
  const fields = Object.entries(value.fields);
  if (fields.length > 32) return false;
  return fields.every(([, field]) => isDataQueryFieldValue(field));
}

function isDataQueryFieldValue(value: unknown): value is DataQueryFieldValue {
  if (value === null) return true;
  if (typeof value === "string") return value.length <= 256;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return true;
  return (
    Array.isArray(value) &&
    value.length <= 16 &&
    value.every(
      (entry) =>
        (typeof entry === "string" && entry.length <= 256) ||
        (typeof entry === "number" && Number.isFinite(entry)) ||
        typeof entry === "boolean",
    )
  );
}

export function isValidNavigationReadRequest(value: unknown): boolean {
  return isRecord(value) && validateNavigationReadRequest(value) === null;
}

export function validateNavigationReadRequest(value: Record<string, unknown>): string | null {
  if (!(hasExactKeys(value, ["operation", "args"]) && isRecord(value.args))) return "invalid_navigation_read_request";
  if (value.operation === "inspect_world_map") {
    if (hasExactKeys(value.args, [])) return null;
    if (hasExactKeys(value.args, ["nodeRef"]) && isOpaqueId(value.args.nodeRef)) return null;
    if (hasExactKeys(value.args, ["cursor"]) && isOpaqueId(value.args.cursor)) return null;
  } else if (
    value.operation === "find_destination" &&
    hasExactKeys(value.args, ["query"]) &&
    isBoundedNonEmptyString(value.args.query, 128)
  ) {
    return null;
  }
  return "invalid_navigation_read_request";
}

export function validateNavigationReadResult(value: Record<string, unknown>): string | null {
  const keys = ["status", "reason", "entries", "nextCursor", "candidates", "destination", "unlockState"];
  if (!(hasExactKeys(value, keys) && isReasonCode(value.reason))) return "invalid_navigation_read_result";
  if (value.status === "succeeded") {
    return value.reason === "world_map_observed" &&
      Array.isArray(value.entries) &&
      value.entries.length <= 20 &&
      value.entries.every(isNavigationWorldMapEntry) &&
      (value.nextCursor === null || isOpaqueId(value.nextCursor)) &&
      value.candidates === null &&
      value.destination === null &&
      value.unlockState === null
      ? null
      : "invalid_navigation_read_result";
  }
  if (value.status === "resolved") {
    return (value.reason === "exact_current_locale" ||
      value.reason === "exact_fallback_locale" ||
      value.reason === "exact_alias") &&
      value.entries === null &&
      value.nextCursor === null &&
      value.candidates === null &&
      readDestinationSelector(value.destination, "result") !== null &&
      value.unlockState === "unknown"
      ? null
      : "invalid_navigation_read_result";
  }
  if (value.status === "candidates") {
    return (value.reason === "ambiguous_exact" || value.reason === "fuzzy_match") &&
      value.entries === null &&
      value.nextCursor === null &&
      Array.isArray(value.candidates) &&
      value.candidates.length >= 1 &&
      value.candidates.length <= 3 &&
      value.candidates.every(isNavigationSearchCandidate) &&
      value.destination === null &&
      value.unlockState === null
      ? null
      : "invalid_navigation_read_result";
  }
  const validTerminal =
    (value.status === "not_found" && value.reason === "destination_not_found") ||
    (value.status === "invalid" && value.reason === "destination_search_invalid") ||
    (value.status === "blocked" && isReasonCode(value.reason));
  return validTerminal &&
    value.entries === null &&
    value.nextCursor === null &&
    value.candidates === null &&
    value.destination === null &&
    value.unlockState === null
    ? null
    : "invalid_navigation_read_result";
}

export function validateDestinationIndexRequest(value: Record<string, unknown>): string | null {
  return hasExactKeys(value, []) ? null : "invalid_destination_index_request";
}

export function validateDestinationIndexResult(value: Record<string, unknown>): string | null {
  if (!(hasExactKeys(value, ["status", "reason", "generation", "destinations"]) && isReasonCode(value.reason)))
    return "invalid_destination_index_result";
  if (value.status === "blocked")
    return value.generation === null && value.destinations === null ? null : "invalid_destination_index_result";
  if (value.status !== "index" || value.reason !== "destination_index_published")
    return "invalid_destination_index_result";
  return isOpaqueId(value.generation) &&
    Array.isArray(value.destinations) &&
    value.destinations.length >= 1 &&
    value.destinations.length <= DESTINATION_INDEX_ROW_LIMIT &&
    value.destinations.every(isDestinationIndexRow)
    ? null
    : "invalid_destination_index_result";
}

const DESTINATION_INDEX_ROW_LIMIT = 512;
const DESTINATION_INDEX_NAME_LIMIT = 256;

function isDestinationIndexRow(value: unknown): value is DestinationIndexRow {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["label", "contextLabel", "fallbackLabel", "aliases", "relatedNpcs", "serviceTerms", "ref"]) &&
    isBoundedNonEmptyString(value.label, 128) &&
    (value.contextLabel === null || isBoundedNonEmptyString(value.contextLabel, 128)) &&
    (value.fallbackLabel === null || isBoundedNonEmptyString(value.fallbackLabel, 128)) &&
    isDestinationNameList(value.aliases) &&
    isDestinationNameList(value.relatedNpcs) &&
    isDestinationNameList(value.serviceTerms) &&
    typeof value.ref === "string" &&
    NAVIGATION_RUN_REF.test(value.ref)
  );
}

function isDestinationNameList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= DESTINATION_INDEX_NAME_LIMIT &&
    value.every((name) => isBoundedNonEmptyString(name, 128))
  );
}

export type DestinationSelectorPosition = "argument" | "result";

export type NamedDestinationSelector =
  | Readonly<{ kind: "label"; label: string; ref: null }>
  | Readonly<{ kind: "ref"; label: null; ref: string }>;

const NAVIGATION_RUN_REF = /^dr1_[A-Za-z0-9_-]{21}[AQgw]$/u;

function isPlayerText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 128 &&
    value.trim().length > 0 &&
    value === value.trim() &&
    value.normalize("NFC") === value
  );
}

export function readDestinationSelector(value: unknown, position: "argument"): NamedDestinationSelector | null;
export function readDestinationSelector(value: unknown, position: "result"): NavigationSelector | null;
export function readDestinationSelector(
  value: unknown,
  position: DestinationSelectorPosition,
): NavigationSelector | null {
  if (!isRecord(value) || typeof value.kind !== "string") return null;
  if (!hasOnlyKeys(value, ["kind", "label", "ref"])) return null;
  const label = value.label ?? null;
  const ref = value.ref ?? null;
  if ((label !== null && typeof label !== "string") || (ref !== null && typeof ref !== "string")) return null;
  if (value.kind === "label") {
    if (label === null || ref !== null) return null;
    const accepted = position === "argument" ? isPlayerText(label) : isBoundedNonEmptyString(label, 128);
    return accepted ? { kind: "label", label, ref: null } : null;
  }
  if (value.kind !== "ref" || label !== null) return null;
  if (ref === null) return position === "result" ? { kind: "ref", label: null, ref: null } : null;
  const accepted = position === "argument" ? NAVIGATION_RUN_REF.test(ref) : isOpaqueId(ref);
  return accepted ? { kind: "ref", label: null, ref } : null;
}

function isNavigationWorldMapEntry(value: unknown): value is NavigationWorldMapEntry {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["label", "contextLabel", "nodeRef", "destination"]) &&
    isBoundedNonEmptyString(value.label, 128) &&
    (value.contextLabel === null || isBoundedNonEmptyString(value.contextLabel, 128)) &&
    (value.nodeRef === null || isOpaqueId(value.nodeRef)) &&
    (value.destination === null || readDestinationSelector(value.destination, "result") !== null)
  );
}

function isNavigationSearchCandidate(value: unknown): value is NavigationSearchCandidate {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["label", "contextLabel", "destination", "unlockState"]) &&
    isBoundedNonEmptyString(value.label, 128) &&
    (value.contextLabel === null || isBoundedNonEmptyString(value.contextLabel, 128)) &&
    readDestinationSelector(value.destination, "result") !== null &&
    value.unlockState === "unknown"
  );
}

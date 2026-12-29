// source-invariant: the tile-area bound is now the Mod's CEILING (`TileAreaQuery.MaximumAreaTiles`) rather than a frame
//   quotient, because a farm-sized rectangle cannot be measured in fat rows. What is still declared four times is the
//   contract around that ceiling: the ceiling itself (Mod, this side, wire), the page cap, the cell alphabet, and the
//   Mod's status literals (`TILE_AREA_REFUSAL_STATUSES` here, `$defs.tileAreaResult.properties.status.enum` on the wire).
//   This gate reads the Mod's declarations out of their source, because neither is exported to TypeScript.
// source-expiry: delete this file when the schema's own numbers and alphabet are emitted into both sides, instead of a
//   declaration read on each.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  TILE_AREA_REFUSAL_STATUSES,
  type TileAreaPageResult,
  validateTileAreaResult,
} from "./extensions/stardew/bridge/protocol-observe-navigation.js";
import { TILE_AREA_MAXIMUM_TILES, TILE_AREA_PAGE_LIMIT } from "./extensions/stardew/bridge/protocol-target-facts.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MOD_QUERY = resolve(hostRoot, "../integrations/stardew/TileAreaQuery.cs");
const MOD_GRID = resolve(hostRoot, "../integrations/stardew/src/Core/Protocol/TileAreaGridEncoding.cs");
const HOST_VALIDATOR = resolve(hostRoot, "src/extensions/stardew/bridge/protocol-observe-navigation.ts");
const HOST_BOUNDS = resolve(hostRoot, "src/extensions/stardew/bridge/protocol-target-facts.ts");
const SCHEMA = resolve(hostRoot, "../protocol/bridge-v1.schema.json");

function source(path: string): string {
  return readFileSync(path, "utf8");
}

/**
 * One integer constant, read out of the file that declares it.
 *
 * The Mod's are `internal const int <name> = N;`, this side's are `const <name> = N;`, and both are read from the SOURCE
 * because neither side exports its copy to the other language. Reading the declaration is the whole point: the numbers
 * agree today, and the question this gate answers is whether they still will after the next edit.
 */
function declared(path: string, name: string): number {
  const match = new RegExp(`\\b${name}\\s*=\\s*([\\d_]+)\\s*;`, "u").exec(source(path));
  assert.ok(match !== null, `${name} is declared in ${path}`);
  return Number((match[1] ?? "").replaceAll("_", ""));
}

/** One string constant, out of the declaration itself, so an alphabet cannot drift one character at a time. */
function declaredString(path: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"\\s*;`, "u").exec(source(path));
  assert.ok(match !== null, `${name} is declared in ${path}`);
  return match[1] ?? "";
}

function schemaNode(...path: readonly string[]): unknown {
  let node: unknown = JSON.parse(source(SCHEMA));
  for (const step of path) {
    assert.ok(node !== null && typeof node === "object", `bridge-v1.schema.json has ${path.join("/")}`);
    node = (node as Record<string, unknown>)[step];
  }
  return node;
}

function schemaNumber(...path: readonly string[]): number {
  const node = schemaNode(...path);
  assert.equal(typeof node, "number", `bridge-v1.schema.json ${path.join("/")} is a number`);
  return node as number;
}

/**
 * EVERY STATUS THE MOD CAN ANSWER WITH, read out of `TileAreaQuery`.
 *
 * The refusal sites are `Refused("<status>", ...)` and the answered one is the literal `"answered"` the result is built
 * with, so the population is the function's own vocabulary rather than a list written here.
 */
function modStatuses(): readonly string[] {
  const text = source(MOD_QUERY);
  const refused = [...text.matchAll(/\bRefused\(\s*"([a-z_]+)"/gu)].map((match) => match[1] as string);
  const answered = /\bnew\(\s*"answered"/u.test(text) ? ["answered"] : [];
  assert.ok(refused.length > 0, "TileAreaQuery refuses with named statuses");
  return [...new Set([...answered, ...refused])].sort();
}

/** One legend entry: every fact a tile row carried besides its position, its detail and its revision. */
function tileCell(): Record<string, unknown> {
  return {
    tillable: true,
    occupant: "none",
    occupantKind: "none",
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
    toolBlock: null,
  };
}

/**
 * One answer of the given status, in the shape `TileAreaResultConverter` writes it: the box, the page block and the grid.
 *
 * The ANSWERED case is a one-tile page so that `cells` is one character, which is the smallest an answered page can be -
 * a gate about agreement should not be a gate about size.
 */
function answerOf(status: string): TileAreaPageResult {
  const answered = status === "answered";
  return {
    status: status as TileAreaPageResult["status"],
    detail: answered ? null : `inspect_tiles_${status}:1:1x1`,
    x: 44,
    y: 12,
    w: 1,
    h: 1,
    location: answered ? "Farm" : null,
    revision: 9,
    areaLimit: TILE_AREA_MAXIMUM_TILES,
    omitted: 0,
    page: answered
      ? { start: 0, total: 1, hasMore: false, cursor: null }
      : { start: 0, total: 0, hasMore: false, cursor: null },
    grid: answered ? { cellWidth: 1, cells: "A", legend: [tileCell()], details: [], points: null } : null,
  } as TileAreaPageResult;
}

/**
 * THE BOUND THAT REFUSES A LEGAL ANSWER. `TileAreaQuery.Answer` now refuses only past the CEILING (one whole map) and
 * pages anything bigger than one message, so the number three sides must agree on is that ceiling: the Mod's, this side's,
 * and the wire's own `page.total` maximum.
 *
 * <p>
 * WHAT DRIFT COSTS, measured on a different field of the same frame (2026-11-28): the Mod published five tree facts the
 * Host's validator did not know, every tile-area answer became `invalid_tile_area_result`, and the bridge CLOSED.
 * </p>
 */
test("the Mod's area ceiling is one number on all three sides, and it is not derived from the frame", () => {
  const mod = declared(MOD_QUERY, "MaximumAreaTiles");
  assert.equal(
    TILE_AREA_MAXIMUM_TILES,
    mod,
    `protocol-target-facts.ts must be the Mod's ceiling (${String(mod)} tiles)`,
  );
  assert.equal(
    schemaNumber("$defs", "tileAreaPage", "properties", "total", "maximum"),
    mod,
    "and so must the wire's own maximum on a question's total",
  );
  // THE MOD MUST NOT DERIVE IT FROM THE FRAME AGAIN. The old `AreaLimit = MaximumMessageBytes / BytesPerTileBudget` was
  // the cost of one fat row mistaken for a bound on the task, and it refused every farm. A page is what makes a big
  // rectangle answerable, so the ceiling is a map's size and the frame is the page's business.
  const declaration = /\bMaximumAreaTiles\s*=\s*([^;]+);/u.exec(source(MOD_QUERY))?.[1] ?? "";
  assert.doesNotMatch(
    declaration,
    /MaximumMessageBytes/u,
    `TileAreaQuery.MaximumAreaTiles must be a map's size, not ${declaration.trim()}`,
  );
});

/**
 * AND THE PAGE'S OWN ARITHMETIC AGREES: how many pages one assembled read may take, and the alphabet a cell is written in.
 *
 * <p>
 * The alphabet is the sharpest of these: a cell character one side knows and the other does not turns a rectangle into
 * `invalid_tile_area_result` and closes the bridge, one field over from the five-tree-facts defect. The conformance suite
 * drives the real encoder through the real validator, and this reads the two declarations so neither can drift in silence.
 * </p>
 */
test("the page cap and the cell alphabet are the same declarations on both sides", () => {
  assert.equal(TILE_AREA_PAGE_LIMIT, declared(MOD_QUERY, "MaximumTileAreaPages"), "the assembled read's page cap");
  const alphabet = declaredString(MOD_GRID, "Alphabet");
  assert.equal(alphabet, declaredString(HOST_VALIDATOR, "TILE_AREA_ALPHABET"), "one cell alphabet");
  assert.equal(alphabet.length, 64, "and it is a 64-character alphabet, which is what cellWidth 1 means");
  // THREE CHARACTERS ADDRESS 262,144 READINGS - the widest legend either side admits, and above any legal area.
  assert.equal(declared(MOD_GRID, "MaximumCellWidth"), 3, "the Mod's widest cell");
  assert.equal(
    schemaNumber("$defs", "tileAreaGrid", "properties", "cellWidth", "maximum"),
    3,
    "the wire's widest cell",
  );
  assert.equal(
    schemaNumber("$defs", "tileAreaGrid", "properties", "legend", "maxItems"),
    alphabet.length ** 3,
    "the widest legend is the widest cell's capacity",
  );
});

test("the coordinate bounds agree for the same reason: a legal request the other side rejects is a closed bridge", () => {
  const coordinate = declared(MOD_QUERY, "CoordinateLimit");
  assert.equal(declared(HOST_VALIDATOR, "TILE_AREA_COORDINATE_LIMIT"), coordinate, "the request's x/y bound");
  assert.equal(declared(HOST_VALIDATOR, "TILE_AREA_SIDE_LIMIT"), coordinate, "the request's w/h bound");
  for (const side of ["x", "y", "w", "h"])
    assert.equal(
      schemaNumber("$defs", "tileAreaRequest", "properties", side, "maximum"),
      coordinate,
      `the wire's ${side} bound`,
    );
});

/**
 * AND THE HOST DOES NOT CARRY A SECOND NUMBER AS A LITERAL: the constants are the only spellings of these bounds on this
 * side, so a change has one place to happen. A validator that wrote `> 100` inline would satisfy the agreement above
 * while the constant it claims to use went unread.
 */
test("the Host's validator enforces those constants, not literals beside them", () => {
  const text = source(HOST_VALIDATOR);
  assert.match(text, /<= TILE_AREA_COORDINATE_LIMIT/u, "the coordinate cap is the constant");
  assert.match(text, /<= TILE_AREA_SIDE_LIMIT/u, "the side cap is the constant");
  assert.match(text, /<= TILE_AREA_CELL_WIDTH_LIMIT/u, "the cell cap is the constant");
  assert.match(text, /<= TILE_AREA_CURSOR_LIMIT/u, "the cursor cap is the constant");
  assert.match(
    source(HOST_BOUNDS),
    /export const TILE_AREA_MAXIMUM_TILES = [\d_]+;/u,
    "the ceiling is one declaration, not a number computed from the frame",
  );
  assert.doesNotMatch(text, /rows\.length >/u, "a page has no `rows` to cap: it has cells");
});

/**
 * EVERY STATUS THE MOD CAN ANSWER WITH CROSSES, which is the half of the contract no bound can see.
 *
 * <p>
 * The defect this is built from: the Mod grew `answer_too_large` (a frame refusal raised after the area bound passed) and
 * the Host's validator knew five statuses, so a legitimate refusal was answered `invalid_tile_area_result` - the same
 * closed bridge as the five unknown tree facts, one field over. The population is the Mod's own `Refused` vocabulary, so a
 * sixth status arrives here the day it is written.
 * </p>
 */
test("every status the Mod answers with is one the Host's validator and the wire both admit", () => {
  const mod = modStatuses();
  const host = [...TILE_AREA_REFUSAL_STATUSES].sort();
  assert.deepEqual(
    mod.filter((status) => status !== "answered"),
    host,
    "protocol-target-facts.ts TILE_AREA_REFUSAL_STATUSES must be exactly the Mod's refusals",
  );
  const wire = schemaNode("$defs", "tileAreaResult", "properties", "status", "enum");
  assert.ok(Array.isArray(wire), "the wire declares a closed status enum for a tile-area answer");
  assert.deepEqual([...(wire as readonly string[])].sort(), mod, "and the wire admits exactly the Mod's statuses");
  const rejected: string[] = [];
  for (const status of mod) {
    const verdict = validateTileAreaResult(answerOf(status) as unknown as Record<string, unknown>);
    if (verdict !== null) rejected.push(`validateTileAreaResult(${status}) -> ${verdict}`);
  }
  assert.deepEqual(
    rejected,
    [],
    `the Host refused a legitimate Mod answer: ${rejected.join("; ")} (statuses examined: ${mod.join(", ")})`,
  );
  // The negative side: a status nobody declared stays refused, so the loop above cannot pass by accepting everything.
  assert.equal(
    validateTileAreaResult(answerOf("answer_way_too_large") as unknown as Record<string, unknown>),
    "invalid_tile_area_result",
    "a status outside the Mod's vocabulary is still refused",
  );
});

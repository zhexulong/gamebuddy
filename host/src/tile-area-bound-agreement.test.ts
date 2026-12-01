// source-invariant: the rectangle bound is declared three times - `TileAreaQuery.AreaLimit` in the Mod, `TILE_AREA_ROW_LIMIT`
//   in `protocol-observe-navigation.ts`, and `$defs.tileAreaResult.properties.rows.maxItems` on the wire - and none is
//   generated from the others.
// source-expiry: delete this file when the three consumers read one generated contract (the schema's own number emitted into
//   both sides), instead of a number written in each place.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MOD_QUERY = resolve(hostRoot, "../integrations/stardew/TileAreaQuery.cs");
const HOST_VALIDATOR = resolve(hostRoot, "src/protocol-observe-navigation.ts");
const SCHEMA = resolve(hostRoot, "../protocol/bridge-v1.schema.json");

/**
 * One integer constant, read out of the file that declares it.
 *
 * The Mod's are `internal const int <name> = N;`, the Host's are `const <name> = N;`, and both are read from the SOURCE
 * because neither side exports its copy. Reading the declaration is the whole point: the numbers agree today, and the
 * question this gate answers is whether they still will after the next edit.
 */
function declared(path: string, name: string): number {
  const text = readFileSync(path, "utf8");
  const match = new RegExp(`\\b${name}\\s*=\\s*(\\d+)\\s*;`, "u").exec(text);
  assert.ok(match !== null, `${name} is declared in ${path}`);
  return Number(match[1]);
}

function schemaNumber(...path: readonly string[]): number {
  let node: unknown = JSON.parse(readFileSync(SCHEMA, "utf8"));
  for (const step of path) {
    assert.ok(node !== null && typeof node === "object", `bridge-v1.schema.json has ${path.join("/")}`);
    node = (node as Record<string, unknown>)[step];
  }
  assert.equal(typeof node, "number", `bridge-v1.schema.json ${path.join("/")} is a number`);
  return node as number;
}

/**
 * THE BOUND THAT REFUSES A LEGAL ANSWER. `TileAreaQuery.Answer` admits exactly `AreaLimit` tiles and refuses one more by
 * name (`inspect_tiles_area_too_large:<limit>:<w>x<h>`); the Host's validator refuses an answer carrying more rows than
 * its own copy allows, and the wire refuses the frame in between. Three numbers that must be one number.
 *
 * <p>
 * WHAT DRIFT COSTS, measured on a different field of the same frame (2026-11-28): the Mod published five tree facts the
 * Host's validator did not know, every tile-area answer became `invalid_tile_area_result`, and the bridge CLOSED. A
 * rectangle bound that drifted one tile would read the same way - a legal answer refused, no partial read, no retry.
 * </p>
 */
test("the Mod's rectangle bound, the Host's mirror and the wire's cap are one number", () => {
  const mod = declared(MOD_QUERY, "AreaLimit");
  assert.equal(declared(HOST_VALIDATOR, "TILE_AREA_ROW_LIMIT"), mod, "the Host validator admits the rows the Mod publishes");
  assert.equal(schemaNumber("$defs", "tileAreaResult", "properties", "rows", "maxItems"), mod, "and so does the wire");
});

test("the coordinate bounds agree for the same reason: a legal request the other side rejects is a closed bridge", () => {
  const mod = declared(MOD_QUERY, "CoordinateLimit");
  assert.equal(declared(HOST_VALIDATOR, "TILE_AREA_COORDINATE_LIMIT"), mod, "the request's x/y bound");
  assert.equal(declared(HOST_VALIDATOR, "TILE_AREA_SIDE_LIMIT"), mod, "the request's w/h bound");
  for (const side of ["x", "y", "w", "h"])
    assert.equal(schemaNumber("$defs", "tileAreaRequest", "properties", side, "maximum"), mod, `the wire's ${side} bound`);
});

/**
 * AND THE HOST DOES NOT CARRY A SECOND NUMBER AS A LITERAL: the two constants above are the only spellings of the bound on
 * this side, so a change has one place to happen. A validator that wrote `> 100` inline would satisfy the agreement above
 * while the constant it claims to use went unread.
 */
test("the Host's validator enforces those constants, not literals beside them", () => {
  const text = readFileSync(HOST_VALIDATOR, "utf8");
  assert.match(text, /rows\.length > TILE_AREA_ROW_LIMIT/u, "the row cap is the constant");
  assert.match(text, /<= TILE_AREA_COORDINATE_LIMIT/u, "the coordinate cap is the constant");
  assert.match(text, /<= TILE_AREA_SIDE_LIMIT/u, "the side cap is the constant");
});

// source-invariant: the rectangle bound is DERIVED on both sides now - the Mod's `TileAreaQuery.AreaLimit` is
//   `BridgeProtocol.MaximumMessageBytes / TileAreaQuery.BytesPerTileBudget`, and this side's `TILE_AREA_ROW_LIMIT` is the
//   same quotient over the same frame bound. What is still declared three times is the RESULT: the Mod's status literals,
//   `TILE_AREA_REFUSAL_STATUSES` in `protocol-target-facts.ts`, and `$defs.tileAreaResult.properties.status.enum` on the
//   wire. This gate reads the Mod's two numbers and its status literals out of their declarations, because neither is
//   exported to TypeScript.
// source-expiry: delete this file when the schema's own numbers and status enum are emitted into both sides, instead of a
//   declaration read on each.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  TILE_AREA_REFUSAL_STATUSES,
  type TileAreaResult,
  validateTileAreaResult,
} from "./games/stardew/bridge/protocol-observe-navigation.js";
import { TILE_AREA_ROW_LIMIT } from "./games/stardew/bridge/protocol-target-facts.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MOD_QUERY = resolve(hostRoot, "../integrations/stardew/TileAreaQuery.cs");
const MOD_PROTOCOL = resolve(hostRoot, "../integrations/stardew/src/Core/Protocol/BridgeProtocol.cs");
const HOST_VALIDATOR = resolve(hostRoot, "src/protocol-observe-navigation.ts");
const HOST_BOUNDS = resolve(hostRoot, "src/protocol-target-facts.ts");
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
  const match = new RegExp(`\\b${name}\\s*=\\s*(\\d+)\\s*;`, "u").exec(source(path));
  assert.ok(match !== null, `${name} is declared in ${path}`);
  return Number(match[1]);
}

/** A `a * b` or `a` product, out of the declaration itself, so the frame bound is read rather than restated. */
function declaredProduct(path: string, name: string): number {
  const match = new RegExp(`\\b${name}\\s*=\\s*([\\d\\s*]+);`, "u").exec(source(path));
  assert.ok(match !== null, `${name} is declared in ${path}`);
  const factors = (match[1] ?? "").split("*").map((factor) => Number(factor.trim()));
  assert.ok(
    factors.length > 0 && factors.every((factor) => Number.isSafeInteger(factor) && factor > 0),
    `${name} in ${path} is a positive integer product, not ${JSON.stringify(match[1])}`,
  );
  return factors.reduce((total, factor) => total * factor, 1);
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
 * THE BOUND THE MOD REALLY ENFORCES, computed the way the Mod computes it.
 *
 * `TileAreaQuery.cs` divides `BridgeProtocol.MaximumMessageBytes` by `TileAreaQuery.BytesPerTileBudget`, so this reads
 * both declarations and performs the same quotient. The measurement that forced it (`d8a6f062`, 2026-12-05): a 36x21 =
 * 756-tile survey serialized to 198,915 bytes - about 263 bytes per tile - and crossed a 128 KiB frame with 268 tiles
 * still inside the old fixed 1024, so the answer came back as a transport failure instead of a tile count.
 */
function modAreaLimit(): number {
  const frame = declaredProduct(MOD_PROTOCOL, "MaximumMessageBytes");
  const perTile = declared(MOD_QUERY, "BytesPerTileBudget");
  return Math.max(1, Math.floor(frame / perTile));
}

/**
 * EVERY STATUS THE MOD CAN ANSWER WITH, read out of `TileAreaQuery.Answer`.
 *
 * The refusal sites are `Refused("<status>", ...)` and the answered one is the literal `"answered"` the result is built
 * with, so the population is the function's own vocabulary rather than a list written here.
 */
function modStatuses(): readonly string[] {
  const text = source(MOD_QUERY);
  const refused = [...text.matchAll(/\bRefused\(\s*"([a-z_]+)"/gu)].map((match) => match[1] as string);
  const answered = /\bnew\(\s*"answered"/u.test(text) ? ["answered"] : [];
  assert.ok(refused.length > 0, "TileAreaQuery.Answer refuses with named statuses");
  return [...new Set([...answered, ...refused])].sort();
}

function tileRow(): Record<string, unknown> {
  return {
    x: 44,
    y: 12,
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
    detail: null,
  };
}

/** One answer of the given status, in the shape the Mod's `Refused`/answered constructions produce. */
function answerOf(status: string): Record<string, unknown> {
  const frame = {
    status,
    detail: status === "answered" ? null : `inspect_tiles_${status}:1:1x1`,
    x: 44,
    y: 12,
    w: 1,
    h: 1,
    location: status === "answered" ? "Farm" : null,
    revision: 9,
    areaLimit: modAreaLimit(),
    rows: status === "answered" ? [tileRow()] : null,
    omitted: 0,
  };
  return frame;
}

/**
 * THE BOUND THAT REFUSES A LEGAL ANSWER. `TileAreaQuery.Answer` admits exactly `AreaLimit` tiles and refuses one more by
 * name (`inspect_tiles_area_too_large:<limit>:<w>x<h>`); the Host's validator refuses an answer carrying more rows than
 * the wire allows, and the wire refuses the frame in between. Three numbers that must be one number - and the one number
 * is the Mod's own quotient, not a constant either side can bump on its own.
 *
 * <p>
 * WHAT DRIFT COSTS, measured on a different field of the same frame (2026-11-28): the Mod published five tree facts the
 * Host's validator did not know, every tile-area answer became `invalid_tile_area_result`, and the bridge CLOSED.
 * </p>
 */
test("the Mod's rectangle bound, the Host's row cap and the wire's cap are one derived number", () => {
  const mod = modAreaLimit();
  assert.equal(
    TILE_AREA_ROW_LIMIT,
    mod,
    `protocol-target-facts.ts TILE_AREA_ROW_LIMIT must be the Mod's quotient (${String(mod)} tiles)`,
  );
  assert.equal(
    schemaNumber("$defs", "tileAreaResult", "properties", "rows", "maxItems"),
    mod,
    "and so must the wire's maxItems",
  );
  // THE MOD STILL DERIVES ITS OWN SIDE: a literal here would be the fixed number that crossed the frame bound.
  const declaration = /\bAreaLimit\s*=\s*([^;]+);/u.exec(source(MOD_QUERY))?.[1] ?? "";
  assert.match(
    declaration,
    /MaximumMessageBytes\s*\/\s*BytesPerTileBudget/u,
    `TileAreaQuery.AreaLimit must stay the quotient of the frame bound and the per-tile budget, not ${declaration.trim()}`,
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
 * AND THE HOST DOES NOT CARRY A SECOND NUMBER AS A LITERAL: the two coordinate constants are the only spellings of that
 * bound on this side, so a change has one place to happen. A validator that wrote `> 100` inline would satisfy the
 * agreement above while the constant it claims to use went unread.
 */
test("the Host's validator enforces those constants, not literals beside them", () => {
  const text = source(HOST_VALIDATOR);
  assert.match(text, /rows\.length > TILE_AREA_ROW_LIMIT/u, "the row cap is the constant");
  assert.match(text, /<= TILE_AREA_COORDINATE_LIMIT/u, "the coordinate cap is the constant");
  assert.match(text, /<= TILE_AREA_SIDE_LIMIT/u, "the side cap is the constant");
  // The cap itself is a quotient, so no edit can turn it into a number that agrees with nothing.
  assert.match(
    source(HOST_BOUNDS),
    /BRIDGE_MAXIMUM_MESSAGE_BYTES\s*\/\s*TILE_AREA_BYTES_PER_TILE_BUDGET/u,
    "TILE_AREA_ROW_LIMIT is the frame bound over the Mod's per-tile budget",
  );
});

/**
 * EVERY STATUS THE MOD CAN ANSWER WITH CROSSES, which is the half of the contract the row cap cannot see.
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
    const verdict = validateTileAreaResult(answerOf(status) as TileAreaResult);
    if (verdict !== null) rejected.push(`validateTileAreaResult(${status}) -> ${verdict}`);
  }
  assert.deepEqual(
    rejected,
    [],
    `the Host refused a legitimate Mod answer: ${rejected.join("; ")} (statuses examined: ${mod.join(", ")})`,
  );
  // The negative side: a status nobody declared stays refused, so the loop above cannot pass by accepting everything.
  assert.equal(
    validateTileAreaResult(answerOf("answer_way_too_large") as TileAreaResult),
    "invalid_tile_area_result",
    "a status outside the Mod's vocabulary is still refused",
  );
});

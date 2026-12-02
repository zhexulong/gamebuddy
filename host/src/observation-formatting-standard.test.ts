import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { composeWorldState } from "./fact-brief.js";
import {
  ROW_STATE_FIELDS,
  selectObservedRows,
  selectTileAreaRows,
  TILE_PRESENCE_WORDS,
} from "./game-world-vocabulary.js";
import type { Snapshot, TileAreaResult } from "./protocol.js";

/**
 * Gate for the unified sparse Observation Formatting Standard across `<world-state>`,
 * `stardew_observe` kind selections, and `stardew_observe` rectangle queries.
 *
 * Population is derived directly from `protocol/bridge-v1.schema.json` `$defs.tileAreaRow.properties`
 * so every boolean or nullable tile field added tomorrow must behave as a sparse presence word
 * rather than reintroducing `key=yes/no/true/false` noise.
 */

const WIRE_SCHEMA_PATH = fileURLToPath(new URL("../../protocol/bridge-v1.schema.json", import.meta.url));
const BOOLEAN_FLAG_NOISE_RE =
  /(?:occupant|tillable|hoed|watered|crop|passable|moss|treeMoss|stump|treeStump|tapped|treeTapped|hoeDirt)\s*[=:]\s*(?:yes|no|true|false|none)\b/iu;

type SchemaTileField = Readonly<{ field: string; type: string; nullable: boolean }>;

function schemaTileAreaRowFields(): readonly SchemaTileField[] {
  const schema = JSON.parse(readFileSync(WIRE_SCHEMA_PATH, "utf8")) as {
    $defs?: Record<string, { properties?: Record<string, { type?: unknown }> }>;
  };
  const properties = schema.$defs?.tileAreaRow?.properties;
  assert.ok(properties !== undefined, "blocked: `$defs.tileAreaRow.properties` missing in schema");
  const fields: SchemaTileField[] = [];
  for (const [field, declaration] of Object.entries(properties)) {
    if (field === "x" || field === "y") continue;
    const rawType = declaration?.type;
    const types = Array.isArray(rawType) ? rawType : [rawType];
    const nullable = types.includes("null");
    const primary = types.find(
      (candidate): candidate is string => typeof candidate === "string" && candidate !== "null",
    );
    if (primary !== undefined) fields.push({ field, type: primary, nullable });
  }
  return fields;
}

function defaultTileRow(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    x: 46,
    y: 11,
    tillable: false,
    occupant: "none",
    occupantKind: "none",
    hoed: false,
    watered: false,
    crop: false,
    passable: true,
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    ...overrides,
  };
}

function renderOneTile(overrides: Readonly<Record<string, unknown>> = {}): string {
  const row = defaultTileRow(overrides);
  const result = {
    status: "answered",
    detail: null,
    x: 46,
    y: 11,
    w: 1,
    h: 1,
    location: "Farm",
    revision: 412,
    areaLimit: 1024,
    rows: [row],
    omitted: 0,
  } as unknown as TileAreaResult;
  const answer = selectTileAreaRows(
    result,
    { predicates: [{ x: { from: 46, to: 46 }, y: { from: 11, to: 11 } }], tiles: [] },
    24,
    { x: 46, y: 11 },
  );
  const line = answer.text.split("\n").find((candidate) => candidate.includes("(46,11)")) ?? "";
  const at = line.indexOf("(46,11)");
  return at < 0 ? "" : line.slice(at);
}

test("observation formatting standard: every schema boolean tile field is a sparse presence word with zero key=bool noise", () => {
  const fields = schemaTileAreaRowFields();
  assert.ok(fields.length > 0, "blocked: schema tileAreaRow fields population cannot be empty");

  const bareLine = renderOneTile();
  assert.equal(bareLine, "(46,11)");
  assert.equal(BOOLEAN_FLAG_NOISE_RE.test(bareLine), false, `default tile must emit zero flag noise: ${bareLine}`);

  const checkedBooleans: string[] = [];
  for (const { field, type, nullable } of fields) {
    if (type !== "boolean") continue;
    checkedBooleans.push(field);
    // `passable`'s normal bare-ground state is `true`, so `false` is the non-default state (`不可过`).
    const nonDefault = field !== "passable";
    const activeLine = renderOneTile({ [field]: nonDefault });
    assert.notEqual(
      activeLine,
      bareLine,
      `non-default tile field ${field}=${String(nonDefault)} must add a presence word: ${activeLine}`,
    );
    assert.equal(
      BOOLEAN_FLAG_NOISE_RE.test(activeLine),
      false,
      `tile field ${field} must print a presence word, never a k=v flag: ${activeLine}`,
    );
    if (nullable) {
      const falseLine = renderOneTile({ [field]: false });
      assert.equal(falseLine, bareLine, `nullable boolean ${field}=false must stay silent: ${falseLine}`);
    }
  }
  assert.ok(checkedBooleans.length >= 8, `expected all boolean tile fields checked, saw ${checkedBooleans.join(", ")}`);
});

test("observation formatting standard: red-proof rejects legacy boolean key=value lines and forbids derived guesses across all surfaces", () => {
  const legacyRedSample = "(46,11) grass occupant=grass tillable=yes hoed=no watered=no crop=no passable=yes";
  assert.equal(
    BOOLEAN_FLAG_NOISE_RE.test(legacyRedSample),
    true,
    "red-proof: legacy tileRowText key=yes/no output must be rejected by the standard gate",
  );

  // Single vocabulary authority: `<world-state>` and rectangle rows share `"已锄"`.
  assert.equal(TILE_PRESENCE_WORDS.hoed, ROW_STATE_FIELDS.soilTiles?.label);

  const areaResult = {
    status: "answered",
    detail: null,
    x: 46,
    y: 11,
    w: 2,
    h: 3,
    location: "Farm",
    revision: 500,
    areaLimit: 1024,
    rows: [
      defaultTileRow({ x: 46, y: 11, tillable: true }),
      defaultTileRow({ x: 47, y: 11, tillable: false }),
      defaultTileRow({ x: 46, y: 12, hoed: true, watered: true, crop: true, occupant: "crop", occupantKind: "crop" }),
      defaultTileRow({ x: 47, y: 12, occupant: "object", occupantKind: "weed", passable: false }),
      defaultTileRow({ x: 46, y: 13, occupant: "resourceclump", occupantKind: "stump", passable: false }),
      defaultTileRow({
        x: 47,
        y: 13,
        occupant: "tree",
        occupantKind: "tree",
        passable: false,
        treeSpecies: "Oak",
        treeGrowthStage: 5,
        treeMoss: true,
      }),
    ],
    omitted: 0,
  } as unknown as TileAreaResult;

  const rectangleAnswer = selectTileAreaRows(
    areaResult,
    { predicates: [{ x: { from: 46, to: 47 }, y: { from: 11, to: 13 } }], tiles: [] },
    24,
    { x: 46, y: 11 },
  );
  assert.equal(BOOLEAN_FLAG_NOISE_RE.test(rectangleAnswer.text), false, rectangleAnswer.text);
  assert.equal(rectangleAnswer.text.includes("最多可耕"), false, "no speculative derived count in rectangle output");
  assert.match(rectangleAnswer.text, /\(46,11\) 可锄/u);
  assert.match(rectangleAnswer.text, /\(46,12\) crop 已锄 已浇水 有作物/u);
  assert.match(rectangleAnswer.text, /\(46,13\) stump resourceclump 不可过/u);
  assert.match(rectangleAnswer.text, /\(47,13\) tree 不可过 青苔 成长5 Oak/u);

  const snapshot = {
    schema: "gamebuddy-bridge/v1",
    revision: 500,
    location: "Farm",
    tile: { x: 46, y: 11 },
    discoveryRadius: 6,
    stamina: 200,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: ["till_soil", "harvest_crop", "chop_tree"],
    catalogRevision: 1,
    enabledActionIds: ["till_soil", "harvest_crop", "chop_tree"],
    presentationLocale: "zh-CN",
    timeOfDay: 900,
    dayOfMonth: 5,
    seasonIndex: 0,
    year: 1,
    soilTiles: [{ x: 46, y: 12, hoeDirt: true, surface: "dirt" }],
    weedTargets: [{ targetId: "weed_1", x: 47, y: 12 }],
  } as unknown as Snapshot;

  const worldState = composeWorldState({ revision: 500, ageTurns: 0, ageMs: 0, contentAgeMs: 0, snapshot });
  assert.equal(BOOLEAN_FLAG_NOISE_RE.test(worldState), false, worldState);

  const kindSelect = selectObservedRows(
    snapshot,
    { predicates: [{ kinds: ["soilTiles", "weedTargets"] }], tiles: [] },
    24,
  );
  assert.equal(BOOLEAN_FLAG_NOISE_RE.test(kindSelect.text), false, kindSelect.text);
});

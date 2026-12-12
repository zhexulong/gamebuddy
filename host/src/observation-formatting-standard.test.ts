import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { composeWorldState } from "./fact-brief.js";
import {
  OBSERVATION_SELECTION_ROWS_LIMIT_MAX,
  SURFACE_LABELS,
  selectObservedRows,
  selectTileAreaRows,
  TILE_PRESENCE_WORDS,
} from "./game-world-vocabulary.js";
import type { Snapshot, TileAreaResult } from "./games/stardew/bridge/protocol.js";

/**
 * Gate for the unified Observation Formatting Standard across `<world-state>`,
 * `stardew_observe(kinds)`, and `stardew_observe(rectangle)`.
 *
 * Enforces four invariants:
 * 1. Header-item disjointness: category/surface headers never repeat inside coordinate entries.
 * 2. Context-baseline silence: inherent category defaults (`可锄` on bare soil/dirt, `不可过` on stone/tree/water)
 *    stay silent while exceptions (`不可锄` on any blocked unpaved tile including grass/dirt/soil, `可锄` on diggable grass, `可过` on solid objects) speak.
 * 3. Zero boolean literals (`=yes/no/true/false` or bare `true`/`false`) across every observation surface.
 * 4. Concrete `GroundSurface` classification (`SURFACE_LABELS`) rather than generic `none` / derived `非耕土` guesses.
 */

const WIRE_SCHEMA_PATH = fileURLToPath(new URL("../../protocol/bridge-v1.schema.json", import.meta.url));
const BOOLEAN_NOISE_RE =
  /(?:occupant|tillable|hoed|watered|crop|passable|moss|treeMoss|stump|treeStump|tapped|treeTapped|hoeDirt)\s*[=:]\s*(?:yes|no|true|false|none)\b|\b(?:true|false|yes|no)\b/iu;

type SchemaTileField = Readonly<{ field: string; type: string; nullable: boolean }>;

/**
 * The per-tile facts the WIRE declares, which is the population every baseline-silence assertion below loops.
 *
 * <p>
 * ONE CELL PER TILE IN A SHARED LEGEND, so the declaration is `$defs.tileAreaCell` rather than a per-tile wire row: the
 * row is `TileAreaRow` on the Host's side (`protocol-observe-navigation.ts`, decoded by `decodeTileAreaRows`), and the
 * thirteen ground facts a tile carries travel once per distinct reading in `legend`. Position and detail are not among
 * them - a rectangle page derives its positions from `x`, `y`, `w` and the page's own start, and details travel beside
 * the cells - so this reader has no coordinate to skip.
 * </p>
 */
function schemaTileAreaCellFields(): readonly SchemaTileField[] {
  const schema = JSON.parse(readFileSync(WIRE_SCHEMA_PATH, "utf8")) as {
    $defs?: Record<string, { properties?: Record<string, { type?: unknown }> }>;
  };
  const properties = schema.$defs?.tileAreaCell?.properties;
  assert.ok(
    properties !== undefined,
    "blocked: `$defs.tileAreaCell.properties` missing in schema, so the wire declares no per-tile ground facts",
  );
  const fields: SchemaTileField[] = [];
  for (const [field, declaration] of Object.entries(properties)) {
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
    tillable: true,
    occupant: "none",
    occupantKind: "none",
    hoed: false,
    watered: false,
    crop: false,
    passable: true,
    surface: "soil",
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
    ...overrides,
  };
}

function renderRectangleText(rows: readonly Record<string, unknown>[]): string {
  const result = {
    status: "answered",
    detail: null,
    x: 46,
    y: 11,
    w: rows.length,
    h: 1,
    location: "Farm",
    revision: 412,
    areaLimit: 1024,
    rows,
    omitted: 0,
  } as unknown as TileAreaResult;
  return selectTileAreaRows(
    result,
    { predicates: [{ x: { from: 46, to: 46 + rows.length - 1 }, y: { from: 11, to: 11 } }], tiles: [] },
    64,
    { x: 46, y: 11 },
  ).text;
}

function renderOneTile(overrides: Readonly<Record<string, unknown>> = {}): {
  header: string;
  entry: string;
  text: string;
} {
  const text = renderRectangleText([defaultTileRow(overrides)]);
  const line = text.split("\n").find((candidate) => candidate.includes("(46,11)")) ?? "";
  const colon = line.indexOf("：");
  const header = colon < 0 ? "" : line.slice(0, colon);
  const at = line.indexOf("(46,11)");
  return { header, entry: at < 0 ? "" : line.slice(at), text };
}

test("observation formatting standard: anti-redundancy baseline silence and concrete surface classification", () => {
  const fields = schemaTileAreaCellFields();
  assert.ok(fields.length > 0, "blocked: schema tileAreaCell fields population cannot be empty");
  const surfaceField = fields.find((entry) => entry.field === "surface");
  assert.equal(surfaceField?.type, "string", "tileAreaCell schema must publish concrete ground `surface`");

  // 1. Concrete surfaces classify empty ground directly as line headers without repeating inside `(46,11)`.
  assert.equal(SURFACE_LABELS.water, "水面", "water surface must have a concrete surface label");
  const PAVED_OR_WATER_SURFACES = new Set(["stone", "wood", "path", "water"]);
  for (const [wireSurface, label] of Object.entries(SURFACE_LABELS)) {
    const baselineTile = defaultTileRow({
      surface: wireSurface,
      tillable: wireSurface === "soil" || wireSurface === "dirt",
      passable: wireSurface !== "water",
    });
    const rendered = renderOneTile(baselineTile);
    assert.ok(
      rendered.header.startsWith(`${label} `),
      `empty ${wireSurface} must group under ${label}: ${rendered.header}`,
    );
    const expectedEntry =
      PAVED_OR_WATER_SURFACES.has(wireSurface) || wireSurface === "soil" || wireSurface === "dirt"
        ? "(46,11)"
        : "(46,11) 不可锄";
    assert.equal(
      rendered.entry,
      expectedEntry,
      `baseline-normal ${wireSurface} tile must render ${expectedEntry} (got: ${rendered.entry})`,
    );
    assert.equal(BOOLEAN_NOISE_RE.test(rendered.text), false, rendered.text);
  }

  // 2. Context-baseline silence + exception detection across every schema boolean field:
  // Unpaved surfaces (`soil`, `dirt`, `grass`) must always state `不可锄` when `tillable: false`.
  for (const unpaved of Object.keys(SURFACE_LABELS).filter((surface) => !PAVED_OR_WATER_SURFACES.has(surface))) {
    assert.equal(
      renderOneTile({ surface: unpaved, tillable: false }).entry,
      "(46,11) 不可锄",
      `unpaved surface ${unpaved} must not suppress 不可锄 when tillable is false`,
    );
  }
  assert.equal(renderOneTile({ surface: "soil", passable: false }).entry, "(46,11) 不可过");
  assert.equal(renderOneTile({ surface: "grass", tillable: true }).entry, "(46,11) 可锄");
  assert.equal(renderOneTile({ surface: "water", tillable: false, passable: false }).entry, "(46,11)");
  assert.equal(renderOneTile({ surface: "water", tillable: false, passable: true }).entry, "(46,11) 可过");

  // Occupied impassable objects (`stone`, `tree`, `weed`, `stump`) stay silent on `不可过`, never repeat header kind,
  // never print generic `object`, and include ground surface right beside the coordinate.
  const rock = renderOneTile({
    occupant: "stone",
    occupantKind: "stone",
    tillable: false,
    passable: false,
    surface: "dirt",
  });
  assert.ok(rock.header.startsWith("stone "), rock.header);
  assert.equal(rock.entry, "(46,11) 泥地");
  const walkableRock = renderOneTile({
    occupant: "stone",
    occupantKind: "stone",
    tillable: false,
    passable: true,
    surface: "dirt",
  });
  assert.equal(walkableRock.entry, "(46,11) 泥地 可过");

  const checkedBooleans: string[] = [];
  for (const { field, type, nullable } of fields) {
    if (type !== "boolean") continue;
    checkedBooleans.push(field);
    if (nullable) {
      // Null vs false on nullable tree booleans must both stay silent on a baseline tree.
      const nullTree = renderOneTile({
        occupant: "tree",
        occupantKind: "tree",
        tillable: false,
        passable: false,
        surface: "grass",
        treeSpecies: "Oak",
        treeGrowthStage: 5,
        treeMoss: null,
        treeStump: null,
        treeTapped: null,
        detail: null,
      });
      const falseTree = renderOneTile({
        occupant: "tree",
        occupantKind: "tree",
        tillable: false,
        passable: false,
        surface: "grass",
        treeSpecies: "Oak",
        treeGrowthStage: 5,
        [field]: false,
      });
      // ONE DOCUMENTED EXCEPTION, pinned beside the rule rather than removed from it: on a MATURE tree moss decides
      // whether the game lets the tree be felled or harvested, so `false` must speak (`cadc09cb`, owner-requested). A
      // sapling still says nothing, which is the rule the rest of this loop holds.
      if (field === "treeMoss") {
        assert.equal(falseTree.entry, "(46,11) 草地 无苔 成长5 Oak", "a mature tree says its moss is false");
        continue;
      }
      assert.equal(falseTree.entry, nullTree.entry, `nullable boolean ${field}=false must stay silent`);
      const trueTree = renderOneTile({
        occupant: "tree",
        occupantKind: "tree",
        tillable: false,
        passable: false,
        surface: "grass",
        treeSpecies: "Oak",
        treeGrowthStage: 5,
        [field]: true,
      });
      assert.notEqual(trueTree.entry, falseTree.entry, `nullable boolean ${field}=true must add a presence word`);
    }
  }
  assert.ok(checkedBooleans.length >= 8, `expected all boolean tile fields checked, saw ${checkedBooleans.join(", ")}`);
});

test("observation formatting standard: unified single-path rendering, zero true/false across <world-state> and stardew_observe", () => {
  // Red-proof against historical redundancies:
  for (const badSample of [
    "(46,11) grass occupant=grass tillable=yes hoed=no watered=no crop=no passable=yes",
    "地块 (65,15) 已锄 false (66,15) 已锄 true",
    "stone 8 格：(44,12) stone 不可过",
  ]) {
    const catchesBadSample =
      BOOLEAN_NOISE_RE.test(badSample) || badSample.includes("(44,12) stone") || badSample.includes("不可过");
    assert.equal(catchesBadSample, true, `red-proof must catch legacy noise/redundancy: ${badSample}`);
  }

  // THE TILE-AREA RENDERER'S OWN WORD. It no longer derives from a family label: `soilTiles` publishes no tile state at
  // all now (a tilled tile is `hoeDirtTargets`' row), so the pair that has to stay honest is the renderer's `hoed` word
  // and the wire's own name for that state.
  assert.equal(TILE_PRESENCE_WORDS.hoed, "已锄");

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
      defaultTileRow({ x: 46, y: 11, tillable: true, surface: "soil" }),
      defaultTileRow({ x: 47, y: 11, tillable: false, surface: "grass" }),
      defaultTileRow({
        x: 46,
        y: 12,
        tillable: false,
        hoed: true,
        watered: true,
        crop: true,
        occupant: "crop",
        occupantKind: "crop",
        passable: true,
        surface: "dirt",
      }),
      defaultTileRow({
        x: 47,
        y: 12,
        tillable: false,
        occupant: "object",
        occupantKind: "weed",
        passable: false,
        surface: "grass",
      }),
      defaultTileRow({
        x: 46,
        y: 13,
        tillable: false,
        occupant: "resourceclump",
        occupantKind: "stump",
        passable: false,
        surface: "soil",
      }),
      defaultTileRow({
        x: 47,
        y: 13,
        tillable: false,
        occupant: "tree",
        occupantKind: "tree",
        passable: false,
        surface: "grass",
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
    64,
    { x: 46, y: 11 },
  );
  assert.equal(BOOLEAN_NOISE_RE.test(rectangleAnswer.text), false, rectangleAnswer.text);
  assert.equal(rectangleAnswer.text.includes("最多可耕"), false, "no speculative derived count");
  assert.equal(
    rectangleAnswer.text.includes("none "),
    false,
    "empty tiles group by surface, not programmer word `none`",
  );
  assert.match(rectangleAnswer.text, /土地 1 格：\(46,11\)(?! 可锄)/u);
  assert.match(rectangleAnswer.text, /草地 1 格：\(47,11\) 不可锄/u);
  assert.match(rectangleAnswer.text, /crop 1 格：\(46,12\) 泥地 已锄 已浇水 有作物/u);
  assert.match(rectangleAnswer.text, /weed 1 格：\(47,12\) 草地(?! .*object)(?! .*不可过)/u);
  assert.match(rectangleAnswer.text, /stump 1 格：\(46,13\) 土地(?! .*不可过)/u);
  assert.match(rectangleAnswer.text, /tree 1 格：\(47,13\) 草地 青苔 成长5 Oak(?! .*不可过)/u);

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
    soilTiles: [{ x: 46, y: 11, surface: "soil" }],
    hoeDirtTargets: [
      { targetId: "hoedirt_46_12", location: "Farm", x: 46, y: 12, watered: true, crop: true, cropId: "24" },
    ],
    weedTargets: [{ targetId: "weed_1", x: 47, y: 12 }],
  } as unknown as Snapshot;

  const worldState = composeWorldState({ revision: 500, ageTurns: 0, ageMs: 0, contentAgeMs: 0, snapshot });
  assert.equal(
    BOOLEAN_NOISE_RE.test(worldState),
    false,
    `<world-state> must have zero true/false literals: ${worldState}`,
  );
  assert.match(
    worldState,
    /可锄的地 \(46,11\) 土地/u,
    `the site row prints its ground and no tile state: ${worldState}`,
  );
  assert.match(worldState, /地块 \(46,12\) 已浇水 · 有作物/u, `the tilled tile states its own state: ${worldState}`);

  const kindSelect = selectObservedRows(
    snapshot,
    { predicates: [{ kinds: ["soilTiles", "weedTargets"] }], tiles: [] },
    24,
  );
  assert.equal(BOOLEAN_NOISE_RE.test(kindSelect.text), false, kindSelect.text);
  assert.match(kindSelect.text, /可锄的地 \(46,11\) 土地/u);
  // The selection filters by kind, so only the SITE family is in it; the tilled tile is another family's row and the line
  // says which families it left out.
  assert.match(kindSelect.text, /按 kind 过滤掉的还有 1 类有行/u);
});

test("rectangle and target-family rendering expose Buildings, Front, furniture, counters, and machine details cleanly", () => {
  const result = {
    status: "answered",
    detail: null,
    x: 4,
    y: 10,
    w: 4,
    h: 1,
    location: "SeedShop",
    revision: 600,
    areaLimit: 1024,
    rows: [
      defaultTileRow({
        x: 4,
        y: 10,
        tillable: false,
        occupant: "tile_map_boundary",
        occupantKind: "map_boundary",
        passable: false,
        surface: "wood",
        detail: "交互:Buy · 前景(Front)",
      }),
      defaultTileRow({
        x: 5,
        y: 10,
        tillable: false,
        occupant: "furniture",
        occupantKind: "furniture",
        passable: true,
        surface: "wood",
        detail: "红色木屋地毯",
      }),
      defaultTileRow({
        x: 6,
        y: 10,
        tillable: false,
        occupant: "barn",
        occupantKind: "building",
        passable: false,
        surface: "dirt",
        detail: "Barn(门)",
      }),
      defaultTileRow({
        x: 7,
        y: 10,
        tillable: false,
        occupant: "object",
        occupantKind: "object",
        passable: false,
        surface: "wood",
        detail: "小桶 可收:咖啡",
      }),
    ],
    omitted: 0,
  } as unknown as TileAreaResult;

  const answer = selectTileAreaRows(
    result,
    { predicates: [{ x: { from: 4, to: 7 }, y: { from: 10, to: 10 } }], tiles: [] },
    64,
    { x: 4, y: 10 },
  );
  assert.equal(BOOLEAN_NOISE_RE.test(answer.text), false, answer.text);
  assert.match(answer.text, /map_boundary 1 格：\(4,10\)[^\n]*木地 交互:Buy · 前景\(Front\)(?! .*不可过)/u);
  assert.match(answer.text, /furniture 1 格：\(5,10\) 木地 可过 红色木屋地毯/u);
  assert.match(answer.text, /building 1 格：\(6,10\) 泥地 Barn\(门\)(?! .*不可过)/u);
  assert.match(answer.text, /object 1 格：\(7,10\) 木地 小桶 可收:咖啡(?! .*不可过)/u);

  const worldState = composeWorldState({
    revision: 601,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
    snapshot: {
      schema: "gamebuddy-bridge/v1",
      revision: 601,
      location: "Farm",
      tile: { x: 40, y: 12 },
      discoveryRadius: 6,
      stamina: 200,
      exhausted: false,
      health: 100,
      actionable: true,
      capabilities: ["machine_load", "machine_collect_output", "harvest_crop"],
      catalogRevision: 1,
      enabledActionIds: ["machine_load", "machine_collect_output", "harvest_crop"],
      presentationLocale: "zh-CN",
      timeOfDay: 900,
      dayOfMonth: 5,
      seasonIndex: 0,
      year: 1,
      machineTargets: [
        {
          targetId: "m1",
          x: 41,
          y: 12,
          qualifiedItemId: "(BC)12",
          displayName: "小桶",
          readyForHarvest: true,
          minutesUntilReady: 0,
          collectOutputReady: true,
        },
        {
          targetId: "m2",
          x: 42,
          y: 12,
          qualifiedItemId: "(BC)12",
          displayName: "小桶",
          readyForHarvest: false,
          minutesUntilReady: 90,
          collectOutputReady: false,
        },
      ],
      cropTargets: [
        {
          targetId: "h1",
          x: 43,
          y: 12,
          cropId: "24",
          qualifiedHarvestItemId: "(O)190",
          displayName: "花椰菜",
          regrowsAfterHarvest: false,
          readyForHarvest: true,
          fullyGrown: true,
        },
      ],
    } as unknown as Snapshot,
  });
  assert.match(worldState, /机器 小桶 \(41,12\) 可收 小桶 \(42,12\) 加工剩90分/u);
  assert.match(worldState, /作物 花椰菜 \(43,12\) 已熟/u);

  const selectedMachines = selectObservedRows(
    {
      schema: "gamebuddy-bridge/v1",
      revision: 601,
      location: "Farm",
      tile: { x: 40, y: 12 },
      discoveryRadius: 6,
      stamina: 200,
      exhausted: false,
      health: 100,
      actionable: true,
      capabilities: ["machine_load", "machine_collect_output"],
      catalogRevision: 1,
      enabledActionIds: ["machine_load", "machine_collect_output"],
      presentationLocale: "zh-CN",
      timeOfDay: 900,
      dayOfMonth: 5,
      seasonIndex: 0,
      year: 1,
      machineTargets: [
        {
          targetId: "m1",
          x: 41,
          y: 12,
          qualifiedItemId: "(BC)12",
          displayName: "小桶",
          readyForHarvest: true,
          minutesUntilReady: 0,
          collectOutputReady: true,
        },
        {
          targetId: "m2",
          x: 42,
          y: 12,
          qualifiedItemId: "(BC)12",
          displayName: "小桶",
          readyForHarvest: false,
          minutesUntilReady: 90,
          collectOutputReady: false,
        },
      ],
      farmBuildingTargets: [{ targetId: "b1", kind: "build_site", x: 50, y: 12 }],
    } as unknown as Snapshot,
    { predicates: [{ kinds: ["machineTargets", "farmBuildingTargets"] }], tiles: [] },
    OBSERVATION_SELECTION_ROWS_LIMIT_MAX,
  );
  assert.match(selectedMachines.text, /小桶 \(41,12\) 可收/u);
  assert.match(selectedMachines.text, /小桶 \(42,12\) 加工剩90分/u);
  assert.match(selectedMachines.text, /\(空地 50,12\)/u);

  const sparseStatesWorld = composeWorldState({
    revision: 602,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
    snapshot: {
      schema: "gamebuddy-bridge/v1",
      revision: 602,
      location: "Farm",
      tile: { x: 40, y: 12 },
      discoveryRadius: 6,
      stamina: 200,
      exhausted: false,
      health: 100,
      actionable: true,
      capabilities: ["open_animal_door", "chop_tree", "harvest_crop"],
      catalogRevision: 1,
      enabledActionIds: ["open_animal_door", "chop_tree", "harvest_crop"],
      presentationLocale: "zh-CN",
      timeOfDay: 900,
      dayOfMonth: 5,
      seasonIndex: 0,
      year: 1,
      chests: [
        { chestId: "c1", displayName: "木箱", x: 39, y: 12, isFridge: true, items: [] },
        { chestId: "c2", displayName: "木箱", x: 38, y: 12, isFridge: false, items: [] },
      ],
      siloTargets: [{ targetId: "s1", x: 41, y: 12, hay: 120 }],
      fenceGateTargets: [{ targetId: "g1", x: 42, y: 12, isOpen: false }],
      animalDoorTargets: [{ targetId: "ad1", x: 43, y: 12, isOpen: true }],
      cropTargets: [
        { targetId: "hv1", cropId: "262", displayName: "小麦", x: 44, y: 12, dead: true, readyForHarvest: false },
      ],
      treeChopSourceTargets: [{ targetId: "t1", x: 45, y: 12, stump: true, tapped: false, moss: true }],
    } as unknown as Snapshot,
  });
  assert.match(sparseStatesWorld, /箱子 木箱 \(39,12\) 冰箱/u);
  assert.doesNotMatch(sparseStatesWorld, /38,12[^\n]*冰箱/u);
  assert.match(sparseStatesWorld, /筒仓 \(41,12\) 干草120/u);
  assert.match(sparseStatesWorld, /栅栏门 \(42,12\) 已关/u);
  assert.match(sparseStatesWorld, /畜舍门 \(43,12\) 已开/u);
  assert.match(sparseStatesWorld, /作物 小麦 \(44,12\) 枯萎/u);
  assert.match(sparseStatesWorld, /树 \(45,12\) 树桩 · 青苔/u);
  assert.equal(/\b(?:true|false|yes|no)\b|isFridge|isOpen/iu.test(sparseStatesWorld), false, sparseStatesWorld);
});

test("a regrowing crop is not called ripe, because its phase number says it is", () => {
  // MEASURED `7773bb92` (atMs 262912): a strawberry picked with `regrows=true; phase_after=5; day_of_phase_after=4` -
  // fully grown, in regrow cooldown, `ReadyForHarvest == false` - printed the same words as a ripe crop, so the next
  // observation said "ripe" and she spent three turns on `harvest_target_unavailable` about the plant she had just
  // picked. `a28619a4` repeated it. Two states, two words, and the phase number is the same in both.
  const strip = (crop: Record<string, unknown>) =>
    composeWorldState({
      revision: 601,
      ageTurns: 0,
      ageMs: 0,
      contentAgeMs: 0,
      snapshot: {
        schema: "gamebuddy-bridge/v1",
        revision: 601,
        location: "Farm",
        tile: { x: 40, y: 12 },
        discoveryRadius: 6,
        stamina: 200,
        exhausted: false,
        health: 100,
        actionable: true,
        capabilities: ["harvest_crop"],
        catalogRevision: 1,
        enabledActionIds: ["harvest_crop"],
        presentationLocale: "zh-CN",
        timeOfDay: 900,
        dayOfMonth: 5,
        seasonIndex: 0,
        year: 1,
        cropTargets: [{ targetId: "c1", x: 52, y: 12, cropId: "400", displayName: "草莓", ...crop }],
      },
    } as unknown as Parameters<typeof composeWorldState>[0]);

  const ripe = strip({ fullyGrown: true, readyForHarvest: true, regrowsAfterHarvest: true, daysToHarvest: 0 });
  const cooling = strip({ fullyGrown: true, readyForHarvest: false, regrowsAfterHarvest: true, daysToHarvest: 0 });

  assert.match(ripe, /草莓/u, "the crop is named in both readings");
  assert.match(ripe, /已熟/u, "a ripe crop says so");
  assert.doesNotMatch(cooling, /已熟/u, "a cooling crop must not borrow the ripe word");
  assert.match(cooling, /再生冷却/u, "and it says which state it is in");
  assert.notEqual(ripe, cooling, "the two states cannot print the same line");
});

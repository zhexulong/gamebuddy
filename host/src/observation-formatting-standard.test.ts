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
  tileSelectionDisagreements,
} from "./game-world-vocabulary.js";
import type { Snapshot, TileAreaResult } from "./extensions/stardew/bridge/protocol.js";

/**
 * Gate for the unified Observation Formatting Standard across `<world-state>`,
 * `stardew_observe(kinds)`, and `stardew_observe(rectangle)`.
 *
 * Enforces five invariants:
 * 1. Header-item disjointness: category/surface headers never repeat inside coordinate entries.
 * 2. Context-baseline silence: inherent category defaults (`可锄` on bare soil/dirt, `不可过` on stone/tree/water)
 *    stay silent while exceptions (`不可锄` on any blocked unpaved tile including grass/dirt/soil, `可锄` on diggable grass, `可过` on solid objects) speak.
 * 3. Zero boolean literals (`=yes/no/true/false` or bare `true`/`false`) across every observation surface.
 * 4. Concrete `GroundSurface` classification (`SURFACE_LABELS`) rather than generic `none` / derived `非耕土` guesses.
 * 5. The 2D grid, its derived legend, the characters note below it and the conservation gate (§5 of the standard).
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
  legend: string;
  entry: string;
  text: string;
} {
  const text = renderRectangleText([defaultTileRow(overrides)]);
  const line = text.split("\n").find((candidate) => candidate.includes("(46,11)")) ?? "";
  const colon = line.indexOf("：");
  const header = colon < 0 ? "" : line.slice(0, colon);
  const at = line.indexOf("(46,11)");
  // NO LINE IS A READING TOO: a class the grid already states is not repeated per coordinate, so this is empty rather
  // than the coordinate with no words after it.
  const legend = text.split("\n").find((candidate) => candidate.startsWith("图例：")) ?? "";
  return { header, legend, entry: at < 0 ? "" : line.slice(at), text };
}

test("observation formatting standard: anti-redundancy baseline silence and concrete surface classification", () => {
  const fields = schemaTileAreaCellFields();
  assert.ok(fields.length > 0, "blocked: schema tileAreaCell fields population cannot be empty");
  const surfaceField = fields.find((entry) => entry.field === "surface");
  assert.equal(surfaceField?.type, "string", "tileAreaCell schema must publish concrete ground `surface`");

  // 1. Concrete surfaces classify empty ground directly as LEGEND classes, and a class the symbol already states is
  //    not repeated as a coordinate below (standard §5).
  assert.equal(SURFACE_LABELS.water, "水面", "water surface must have a concrete surface label");
  const PAVED_OR_WATER_SURFACES = new Set(["stone", "wood", "path", "water"]);
  for (const [wireSurface, label] of Object.entries(SURFACE_LABELS)) {
    const baselineTile = defaultTileRow({
      surface: wireSurface,
      tillable: wireSurface === "soil" || wireSurface === "dirt",
      passable: wireSurface !== "water",
    });
    const rendered = renderOneTile(baselineTile);
    assert.ok(rendered.legend.includes(label), `empty ${wireSurface} must be named by the legend: ${rendered.legend}`);
    const expectedEntry =
      PAVED_OR_WATER_SURFACES.has(wireSurface) || wireSurface === "soil" || wireSurface === "dirt"
        ? ""
        : "(46,11) 不可锄";
    assert.equal(
      rendered.entry,
      expectedEntry,
      `baseline-normal ${wireSurface} tile must render ${expectedEntry === "" ? "no detail line" : expectedEntry} (got: ${rendered.entry})`,
    );
    assert.equal(BOOLEAN_NOISE_RE.test(rendered.text), false, rendered.text);
  }

  // 2. Context-baseline silence + exception detection across every schema boolean field:
  // Unpaved surfaces (`soil`, `dirt`, `grass`) must always state `不可锄` when `tillable: false`, and the bare-soil
  // exception names the ground it is an exception on.
  for (const unpaved of Object.keys(SURFACE_LABELS).filter((surface) => !PAVED_OR_WATER_SURFACES.has(surface))) {
    const expected = unpaved === "grass" ? "(46,11) 不可锄" : `(46,11) ${SURFACE_LABELS[unpaved]} 不可锄`;
    assert.equal(
      renderOneTile({ surface: unpaved, tillable: false }).entry,
      expected,
      `unpaved surface ${unpaved} must not suppress 不可锄 when tillable is false`,
    );
  }
  assert.equal(renderOneTile({ surface: "soil", passable: false }).entry, "(46,11) 不可过");
  assert.equal(renderOneTile({ surface: "grass", tillable: true }).entry, "(46,11) 可锄");
  assert.equal(renderOneTile({ surface: "water", tillable: false, passable: false }).entry, "");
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
  // A BARE TILLABLE TILE IS THE GRID'S CELL, not a repeated coordinate: `土地(可锄)` names it once in the legend and the
  // grid says where it stands.
  assert.match(rectangleAnswer.text, /图例：[^\n]*\. 土地\(可锄\)/u);
  assert.equal(
    rectangleAnswer.text.includes("(46,11)"),
    false,
    `a homogeneous tile is not repeated below the grid: ${rectangleAnswer.text}`,
  );
  assert.match(rectangleAnswer.text, /草地 1 格：\(47,11\) 不可锄/u);
  // The watered symbol already says `已浇水` and `有作物`, so the line keeps only what it cannot: the ground and the till.
  assert.match(rectangleAnswer.text, /作物\(已浇水\) 1 格：\(46,12\) 泥地 已锄/u);
  assert.match(rectangleAnswer.text, /weed 1 格：\(47,12\) 草地(?! .*object)(?! .*不可过)/u);
  assert.match(rectangleAnswer.text, /硬木树桩 1 格：\(46,13\) 土地(?! .*不可过)/u);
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
  assert.match(sparseStatesWorld, /树 \(45,12\) 树墩\(tree_stump\) · 可斧清 · 青苔/u);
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

// ---------------------------------------------------------------------------------------------------------------
// §5: the rectangle as a 2D grid, its derived legend, and the characters standing in the frame.
// ---------------------------------------------------------------------------------------------------------------

/**
 * THE MEASURED STRIP the grid exists for: `multiplayer-loop-1d1b05d0` asked for (47..49, 7..27) and the flat answer
 * spent sixty-three coordinate entries on it, so the shape the run actually worked in had to be re-derived by
 * arithmetic instead of seen.
 *
 * Transcribed from the run's own answer at revision 403 - `泥地 32 · 土地 15 · 石地 1 · crop 15` - where fifteen
 * 防风草 had been sown into a patch that also holds one 石地 tile at (48,7) and one tilled-but-unsown hole at (49,20).
 * Those two tiles are why no 3×20 exists inside the strip, and neither is visible in a list of coordinates.
 */
const MEASURED_STRIP_HOED_SOIL: readonly (readonly [number, number])[] = Object.freeze([
  [49, 17],
  [49, 25],
  [48, 16],
  [48, 18],
  [48, 19],
  [48, 23],
  [48, 26],
  [47, 19],
  [47, 21],
  [47, 22],
  [47, 23],
  [47, 26],
  [48, 14],
  [49, 13],
]);
const MEASURED_STRIP_HOED_DIRT: readonly (readonly [number, number])[] = Object.freeze([
  [49, 16],
  [49, 18],
  [49, 19],
  [49, 21],
  [49, 22],
  [49, 23],
  [49, 24],
  [49, 26],
  [49, 27],
  [48, 15],
  [48, 17],
  [48, 20],
  [48, 21],
  [48, 22],
  [48, 24],
  [48, 25],
  [48, 27],
  [49, 15],
  [47, 14],
  [47, 15],
  [47, 16],
  [47, 17],
  [47, 18],
  [47, 20],
  [47, 24],
  [47, 25],
  [47, 27],
  [49, 14],
  [47, 13],
  [48, 13],
  [48, 12],
  [49, 12],
]);
const MEASURED_STRIP_CROPS: readonly (readonly [number, number, string])[] = Object.freeze([
  [47, 12, "dirt"],
  [47, 11, "dirt"],
  [48, 11, "dirt"],
  [49, 11, "dirt"],
  [47, 10, "soil"],
  [48, 10, "soil"],
  [49, 10, "dirt"],
  [47, 9, "dirt"],
  [48, 9, "dirt"],
  [49, 9, "dirt"],
  [47, 8, "soil"],
  [48, 8, "dirt"],
  [49, 8, "dirt"],
  [47, 7, "soil"],
  [49, 7, "soil"],
]);

/** One row of the strip, carrying the four facts the run's answer printed: surface, tilled, crop, occupant. */
function stripRow(x: number, y: number, surface: string, hoed: boolean, crop: boolean): Record<string, unknown> {
  return defaultTileRow({
    x,
    y,
    surface,
    hoed,
    crop,
    tillable: surface === "soil" || surface === "dirt",
    occupant: crop ? "crop" : "none",
    occupantKind: crop ? "crop" : "none",
    passable: true,
    watered: false,
    detail: crop ? "防风草 阶段0/4" : null,
  });
}

function measuredStripRows(): readonly Record<string, unknown>[] {
  const rows = [
    ...MEASURED_STRIP_HOED_SOIL.map(([x, y]) => stripRow(x, y, "soil", true, false)),
    ...MEASURED_STRIP_HOED_DIRT.map(([x, y]) => stripRow(x, y, "dirt", true, false)),
    ...MEASURED_STRIP_CROPS.map(([x, y, surface]) => stripRow(x, y, surface, true, true)),
    // THE HOLE: tilled ground is what the row is missing, so it reads as bare soil in the grid.
    stripRow(49, 20, "soil", false, false),
    // THE STONE: no occupant at all, a stone SURFACE - the class this strip's own legend has to name.
    defaultTileRow({ x: 48, y: 7, surface: "stone", tillable: false, passable: true }),
  ];
  return rows;
}

function measuredStripResult(): TileAreaResult {
  const rows = measuredStripRows();
  return {
    status: "answered",
    detail: null,
    x: 47,
    y: 7,
    w: 3,
    h: 21,
    location: "Farm",
    revision: 403,
    areaLimit: 1024,
    rows,
    omitted: 0,
  } as unknown as TileAreaResult;
}

const MEASURED_STRIP_SELECTION = { predicates: [{ x: { from: 47, to: 49 }, y: { from: 7, to: 27 } }], tiles: [] };

function renderMeasuredStrip(snapshot?: Snapshot) {
  return selectTileAreaRows(
    measuredStripResult(),
    MEASURED_STRIP_SELECTION,
    OBSERVATION_SELECTION_ROWS_LIMIT_MAX,
    // The tile she stood on when the run asked: (48,9), one of the sown tiles.
    { x: 48, y: 9 },
    snapshot,
  );
}

/** The symbols a rendered legend declares, in the order it declares them. */
function legendSymbols(text: string): readonly string[] {
  const line = text.split("\n").find((candidate) => candidate.startsWith("图例："));
  assert.ok(line !== undefined, `the rectangle answer carries a legend: ${text}`);
  return line
    .slice("图例：".length)
    .split(" · ")
    .map((entry) => entry.trim().split(" ")[0] ?? "")
    .filter((symbol) => symbol.length > 0);
}

/** The grid lines themselves: the axis row and one line per y, in the order they are printed. */
function gridLines(text: string): readonly string[] {
  const lines = text.split("\n");
  const axis = lines.findIndex((line) => /^ +\d+( \d+)*$/u.test(line));
  assert.ok(axis >= 0, `the rectangle answer draws a column axis: ${text}`);
  const rows = lines.slice(axis + 1, axis + 1 + 21);
  assert.equal(rows.length, 21, `one line per y of the strip: ${text}`);
  return rows;
}

test("observation formatting standard: the measured strip is a 2D grid whose legend and characters are its own", () => {
  const rows = measuredStripRows();
  const keys = new Set(rows.map((row) => `${String(row.x)},${String(row.y)}`));
  assert.equal(rows.length, 63, "the fixture is the 63 tiles the run read");
  assert.equal(keys.size, 63, "and every one of them is a different tile");
  const answer = renderMeasuredStrip();
  const lines = gridLines(answer.text);
  const symbols = legendSymbols(answer.text);

  // THE GRID IS THE QUESTION'S OWN SHAPE: three columns under their x labels, one line per y.
  assert.match(answer.text, /^ +47 48 49$/mu, `the axis names the columns: ${answer.text}`);
  assert.match(answer.text, /^ 7: /mu, `the first line is y=7: ${answer.text}`);
  assert.match(answer.text, /^27: /mu, `and the last is y=27: ${answer.text}`);

  // THE HOLE IS VISIBLE WITHOUT ARITHMETIC: y=20 is the one row holding a bare tile beside two tilled ones.
  assert.match(lines[20 - 7] ?? "", /^20: (\S+)  \1  \.$/u, `(49,20) is the untilled tile: ${answer.text}`);

  // AND THE STONE IS A CLASS OF ITS OWN, named by the legend, never merged into "not tillable land".
  const stoneLine = answer.text.split("\n").find((line) => line.startsWith("图例：") && line.includes("石地"));
  assert.ok(stoneLine !== undefined, `the stone surface is in the legend: ${answer.text}`);
  const stoneSymbol = stoneLine
    .split(" · ")
    .find((entry) => entry.includes("石地"))
    ?.trim()
    .split(" ")[0];
  assert.ok(stoneSymbol !== undefined, `the stone symbol is named: ${stoneLine}`);
  assert.match(lines[0] ?? "", new RegExp(`^ 7: \\S+  ${stoneSymbol}  \\S+$`, "u"), `(48,7) is the stone: ${lines[0]}`);

  // EVERY CHARACTER CLOSES OVER THE LEGEND, and the legend lists only what appears.
  for (const line of lines)
    for (const symbol of line
      .replace(/^\s*\d+: /u, "")
      .split(" ")
      .filter((cell) => cell.length > 0))
      assert.ok(symbols.includes(symbol), `grid character ${symbol} is in the legend (${symbols.join(" ")}): ${line}`);
  for (const symbol of symbols) assert.ok(answer.text.includes(symbol), `legend symbol ${symbol} is used`);

  // THE DETAIL BLOCK IS FOR WHAT THE GRID CANNOT SAY. Tilled ground is homogeneous, so it is not repeated
  // sixty times; a crop keeps the two facts its symbol does not carry - the variety and the stage.
  assert.equal(
    answer.text.includes("(48,12)"),
    false,
    `a tilled tile is the grid's, not a detail line: ${answer.text}`,
  );
  assert.match(answer.text, /\(47,12\)[^\n]*防风草 阶段0\/4/u, `a crop states its variety and stage: ${answer.text}`);
  assert.equal(
    /\(47,12\)[^\n]*有作物/u.test(answer.text),
    false,
    `the symbol already says 作物, so the line does not repeat it: ${answer.text}`,
  );
  assert.equal(BOOLEAN_NOISE_RE.test(answer.text), false, answer.text);

  // THE GATE AGREES WITH WHAT WAS PRINTED.
  assert.deepEqual([...tileSelectionDisagreements(measuredStripResult(), answer)], [], answer.text);
});

/**
 * The snapshot the run already held when it asked for the strip: her own tile, a teammate at work, one villager who is
 * asleep and one who is only in the whereabouts roster, one villager on another map, and a pet - all standing inside or
 * outside the queried rectangle.
 */
function stripSnapshot(): Snapshot {
  return {
    revision: 403,
    location: "Farm",
    tile: { x: 48, y: 9 },
    otherFarmers: [
      {
        playerId: "13579246",
        location: "Farm",
        x: 47,
        y: 20,
        name: "Alex",
        facing: "down",
        heldQualifiedItemId: "(T)WateringCan",
        heldDisplayName: "洒水壶",
        doing: "using_tool",
        hatDisplayName: "none",
        shirtDisplayName: "none",
        pantsDisplayName: "none",
        bootsDisplayName: "none",
        staminaBand: "fresh",
        caughtDisplayName: "none",
        witnessedNpcEvents: [],
      },
    ],
    npcRelationshipTargets: [
      {
        targetId: "Farm/Abigail_13579",
        npcName: "Abigail",
        x: 49,
        y: 21,
        friendshipPoints: 40,
        friendshipStatus: "friendly",
        talkedToToday: false,
        giftsToday: 0,
        giftsThisWeek: 0,
        marker: "none",
        isSleeping: true,
      },
    ],
    villagerWhereabouts: [
      // THE SAME VILLAGER, IN THE OTHER FAMILY: one person is one note entry however many rows describe her.
      {
        targetId: "Farm/Abigail_13579",
        npcName: "Abigail",
        displayName: "Abigail",
        location: "Farm",
        x: 49,
        y: 21,
        inCurrentLocation: true,
      },
      // A villager the roster has no relationship row for, standing in the patch: the roster is what says she is here.
      {
        targetId: "Farm/Leah_24680",
        npcName: "Leah",
        displayName: "Leah",
        location: "Farm",
        x: 49,
        y: 27,
        inCurrentLocation: true,
      },
      // A villager somewhere else, whose coordinates happen to fall inside the queried rectangle: not in the frame.
      {
        targetId: "Forest/Pierre_11223",
        npcName: "Pierre",
        displayName: "Pierre",
        location: "Forest",
        x: 47,
        y: 8,
        inCurrentLocation: false,
      },
    ],
    petTargets: [
      {
        targetId: "pet_98765",
        x: 49,
        y: 20,
        kind: "pet",
        type: "Cat",
        friendship: 300,
        pettedToday: false,
        stationary: true,
      },
    ],
  } as unknown as Snapshot;
}

test("observation formatting standard: characters in the frame are a note under the grid, never a cell of it", () => {
  const plain = renderMeasuredStrip();
  const noted = renderMeasuredStrip(stripSnapshot());
  const note = noted.text.split("\n").find((line) => line.startsWith("框内角色："));
  assert.ok(note !== undefined, `the frame's occupants are stated: ${noted.text}`);

  // WHO, WHERE, AND WHAT THEY ARE DOING - in words, at the coordinate each one stands on.
  assert.match(note, /自己 \(48,9\)/u, note);
  assert.match(note, /队友 Alex \(47,20\) 在用工具/u, note);
  assert.match(note, /村民 Abigail \(49,21\) 在睡/u, note);
  assert.match(note, /村民 Leah \(49,27\)/u, note);
  assert.match(note, /宠物 Cat \(49,20\) 停着/u, note);

  // ONE VILLAGER, ONE ENTRY, AND NO MACHINE ADDRESS: the identity is the name the game shows.
  assert.equal((note.match(/Abigail/gu) ?? []).length, 1, `the two rows are one villager: ${note}`);
  assert.equal(note.includes("Farm/Abigail_13579"), false, `a machine address never reaches the model: ${note}`);
  assert.equal(note.includes("Pierre"), false, `a villager on another map is not in this frame: ${note}`);
  assert.equal(/(?:true|false)/u.test(note), false, `no boolean literal: ${note}`);

  // A CHARACTER NEVER TAKES A CELL: the same rectangle draws the same ground with or without them.
  assert.deepEqual(
    noted.grid?.cells,
    plain.grid?.cells,
    "the frame's occupants do not overwrite the tiles they stand on",
  );
  assert.equal(noted.text.replace(`${note}\n`, ""), plain.text, "the note is the only difference in the block");

  // AND AN EMPTY FRAME SAYS NOTHING AT ALL - not an empty line, not a zero.
  const empty = renderMeasuredStrip({ tile: { x: 12, y: 12 } } as unknown as Snapshot);
  assert.equal(empty.text.includes("框内角色"), false, `nobody in the frame draws no line: ${empty.text}`);
});

test("the grid's conservation gate refuses a picture that lost a tile or drew a symbol nobody declared", () => {
  const result = measuredStripResult();
  const answer = renderMeasuredStrip();
  const grid = answer.grid;
  assert.ok(grid !== undefined, "the strip is drawn as a grid");
  assert.deepEqual([...tileSelectionDisagreements(result, answer)], [], "the honest picture is clean");

  // A SYMBOL THE LEGEND DOES NOT CARRY: caught by name, on the character itself.
  const alien = {
    ...grid,
    cells: grid.cells.map((line, index) => (index === 0 ? ["#", ...line.slice(1)] : line)),
  };
  assert.match(
    tileSelectionDisagreements(result, { ...answer, grid: alien }).join("；"),
    /tile_grid_character_not_in_legend/u,
    "an undeclared character is named",
  );

  // A CELL THAT SWAPPED ONE DECLARED SYMBOL FOR ANOTHER: every character is legal and only the count can tell.
  const stoneSymbol = grid.legend.find((entry) => entry.label === "石地")?.symbol;
  assert.ok(stoneSymbol !== undefined, "the stone class is in the legend");
  const swapped = {
    ...grid,
    cells: grid.cells.map((line, index) => (index === 1 ? [stoneSymbol, ...line.slice(1)] : line)),
  };
  assert.match(
    tileSelectionDisagreements(result, { ...answer, grid: swapped }).join("；"),
    /tile_grid_symbol_count_disagrees/u,
    "a class whose cells no longer equal its rows is named",
  );

  // A PAGE THAT LOST A ROW: the cells no longer add up to the rows the answer carries.
  const short = { ...grid, cells: grid.cells.slice(1) };
  assert.match(
    tileSelectionDisagreements(result, { ...answer, grid: short }).join("；"),
    /tile_grid_tiles_unaccounted/u,
    "a lost row is named",
  );
});

test("observation formatting standard: a tile class this build has never seen enters the grid and its legend by itself", () => {
  // THE POOL IS THE MOD'S VOCABULARY, NOT A LIST HERE: the grid assigns a symbol to whatever class the rectangle carries,
  // so a Mod that adds an `occupantKind` tomorrow is drawn and named with no Host edit - and a class the renderer dropped
  // for being unknown would silently blank a tile the model is looking at.
  const text = renderRectangleText([
    defaultTileRow({
      x: 46,
      y: 11,
      occupant: "object",
      occupantKind: "sprinkler_from_the_future",
      tillable: false,
      passable: false,
      surface: "dirt",
    }),
    defaultTileRow({ x: 47, y: 11, tillable: true, surface: "dirt" }),
  ]);
  assert.match(text, /图例：[^\n]*sprinkler_from_the_future/u, `an unknown kind is in the legend: ${text}`);
  assert.match(text, /^11: \S  \.$/mu, `and it holds a cell of its own: ${text}`);
  assert.match(text, /sprinkler_from_the_future 1 格：\(46,11\) 泥地/u, `the detail keeps the surface: ${text}`);
});

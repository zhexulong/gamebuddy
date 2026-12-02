import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { compilePlanScript, planActionsFromRegistrations, planWorkDescription } from "./body-program-script.js";
import { retainTileRead, type StardewTileRead } from "./game-connection.js";
import type { ActionRegistration, Snapshot, TileAreaRow } from "./protocol.js";

type SurfaceArg = Readonly<{
  type: string;
  enum?: readonly string[];
  description?: string;
  resolvedAtExecution?: boolean;
}>;

type SurfaceEntry = Readonly<{
  actionId: string;
  lifecycle: ActionRegistration["lifecycle"];
  kind: ActionRegistration["kind"];
  argumentSchema?: Readonly<Record<string, SurfaceArg>>;
  outputFacts?: Record<string, string>;
  resourceTemplate?: ActionRegistration["descriptor"] extends infer D
    ? D extends { resourceTemplate?: infer R }
      ? R
      : never
    : never;
  targetFamily?: string;
  approach?: { relation: string; withinTiles?: number };
}>;

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE = (
  JSON.parse(
    readFileSync(
      resolve(hostRoot, "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
      "utf8",
    ),
  ) as { actions: readonly SurfaceEntry[] }
).actions;

const WIRE_ACTIONS = planActionsFromRegistrations(
  SURFACE.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: action.lifecycle,
      kind: action.kind,
      ...(action.argumentSchema === undefined
        ? {}
        : {
            descriptor: {
              arguments: Object.entries(action.argumentSchema).map(([name, arg]) =>
                Object.freeze({
                  name,
                  type: arg.type,
                  ...(arg.enum === undefined ? {} : { enum: arg.enum }),
                  ...(arg.description === undefined ? {} : { description: arg.description }),
                  ...(arg.resolvedAtExecution === true ? { resolvedAtExecution: true } : {}),
                }),
              ),
              outputFacts: action.outputFacts ?? {},
              ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
              ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
              ...(action.approach === undefined ? {} : { approach: action.approach }),
            },
          }),
    }),
  ),
);

function rowsFor(y: number, occupantKind: TileAreaRow["occupantKind"]): TileAreaRow[] {
  const clear = occupantKind === "none";
  return [30, 31, 32].map((x) =>
    Object.freeze({
      x,
      y,
      tillable: clear,
      occupant: clear ? "none" : "object",
      occupantKind,
      hoed: false,
      watered: false,
      crop: false,
      passable: clear,
      surface: "soil",
      treeSpecies: null,
      treeGrowthStage: null,
      treeMoss: null,
      treeStump: null,
      treeTapped: null,
      detail: null,
    }),
  );
}

function tileReadOf(rows: readonly TileAreaRow[]): StardewTileRead {
  const retained = retainTileRead(
    Object.freeze({
      status: "answered" as const,
      detail: null,
      x: 30,
      y: 4,
      w: 3,
      h: 20,
      location: "Farm",
      revision: 11,
      areaLimit: 100,
      rows: Object.freeze([...rows]),
      omitted: 60 - rows.length,
    }),
    1,
    1_700_000_000_000,
  );
  assert.ok(retained !== null);
  return retained;
}

test("the description shows how to clear obstacles, till, and plant a strip over snapshot.observed", () => {
  const description = planWorkDescription(WIRE_ACTIONS);
  assert.match(
    description,
    /const\s+\w+\s*=\s*snapshot\.observed;\s*for\s*\(\s*const\s+\w+\s+of\s+\w+\s*\)/u,
    "a strip example must iterate snapshot.observed rather than only radius-limited ambient families",
  );
  for (const word of [
    "cut_weeds",
    "break_rock",
    "remove_placed_item",
    "clear_tree_sapling",
    "chop_tree",
    "cut_grass",
    "occupantKind",
  ]) {
    assert.ok(description.includes(word), `strip guidance must name ${word}`);
  }
  const mixedRows: TileAreaRow[] = [
    ...rowsFor(4, "weed"),
    ...rowsFor(5, "stone"),
    ...rowsFor(6, "twig"),
    ...rowsFor(7, "grass"),
    ...rowsFor(8, "tree"),
    ...rowsFor(9, "tree_sapling"),
    ...Array.from({ length: 14 }, (_, index) => rowsFor(10 + index, "none")).flat(),
  ];
  const script = [
    "const strip = snapshot.observed;",
    "for (const tile of strip) {",
    '  if (tile.occupantKind === "weed") builder.cut_weeds({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "stone") builder.break_rock({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "grass") builder.cut_grass({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "twig") builder.remove_placed_item({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "tree_sapling") builder.clear_tree_sapling({ x: tile.x, y: tile.y });',
    '  else if (tile.occupantKind === "tree") builder.chop_tree({ x: tile.x, y: tile.y });',
    '  if (tile.occupantKind !== "clump" && tile.hoeDirt !== true) {',
    "    builder.till_soil({ x: tile.x, y: tile.y, charge: 0 });",
    '    builder.plant_seed({ x: tile.x, y: tile.y, expectedQualifiedItemId: "(O)472" });',
    "  }",
    "}",
  ].join("\n");
  const snapshot: Snapshot = {
    revision: 11,
    location: "Farm",
    tile: { x: 10, y: 10 },
    discoveryRadius: 6,
    stamina: 100,
    health: 100,
    actionable: true,
    exhausted: false,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [
      "cut_weeds",
      "break_rock",
      "cut_grass",
      "remove_placed_item",
      "clear_tree_sapling",
      "chop_tree",
      "till_soil",
      "plant_seed",
    ],
    weedTargets: [],
    rockSourceTargets: [],
    grassTargets: [],
    worldObjectTargets: [],
    wildTreeSaplingTargets: [],
    treeChopSourceTargets: [],
    soilTiles: [],
    seedTargets: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
  };
  const result = compilePlanScript({ script }, { snapshot, actions: WIRE_ACTIONS, tileRead: tileReadOf(mixedRows) });
  assert.equal(
    result.status,
    "compiled",
    JSON.stringify(
      result.status === "refused" ? result.reasonCode : result.status === "partial" ? result.dropped : null,
    ),
  );
  const counts = new Map<string, number>();
  for (const node of result.status === "compiled" ? result.program.nodes : []) {
    counts.set(node.actionId, (counts.get(node.actionId) ?? 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(counts), {
    cut_weeds: 3,
    break_rock: 3,
    remove_placed_item: 3,
    cut_grass: 3,
    chop_tree: 3,
    clear_tree_sapling: 3,
    till_soil: 60,
    plant_seed: 60,
  });
});

test("equipFor resolves compound _or_ tool claims such as axe_or_pickaxe for remove_placed_item", () => {
  const twigTarget = {
    x: 11,
    y: 10,
    targetId: "world:11,10:(O)294",
    kind: "removable_object",
    location: "Farm",
    slot: 0,
    qualifiedItemId: "(O)294",
    displayName: "Twig",
    rotation: null,
    rotations: null,
  };
  const base: Snapshot = {
    revision: 11,
    location: "Farm",
    tile: { x: 10, y: 10 },
    discoveryRadius: 6,
    stamina: 100,
    health: 100,
    actionable: true,
    exhausted: false,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: ["remove_placed_item"],
    worldObjectTargets: [twigTarget],
    toolSlots: [
      { category: "axe", label: "(T)Axe", slot: 0, upgradeLevel: 0 },
      { category: "pickaxe", label: "(T)Pickaxe", slot: 3, upgradeLevel: 1 },
    ],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
  };
  const script = [
    "const twig = snapshot.worldObjectTargets[0];",
    'const slot = builder.equipFor("remove_placed_item", twig);',
    "builder.remove_placed_item({ x: twig.x, y: twig.y, slot, expectedTargetId: twig.targetId });",
  ].join("\n");
  const withTool = compilePlanScript({ script }, { snapshot: base, actions: WIRE_ACTIONS });
  assert.equal(withTool.status, "compiled", JSON.stringify(withTool.status === "compiled" ? null : withTool));
  assert.equal(withTool.status === "compiled" ? withTool.program.nodes.length : -1, 1);

  const withoutTool = compilePlanScript(
    { script },
    {
      snapshot: { ...base, toolSlots: [{ category: "scythe", label: "(W)47", slot: 4, upgradeLevel: 0 }] },
      actions: WIRE_ACTIONS,
    },
  );
  assert.equal(withoutTool.status, "refused");
  assert.equal(
    withoutTool.status === "refused" ? withoutTool.reasonCode : null,
    "plan_script_tool_not_owned:remove_placed_item:axe_or_pickaxe",
  );
});

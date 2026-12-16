import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { selectTileAreaRows } from "./game-world-vocabulary.js";
import type { ObservationSelection } from "./game-world-vocabulary.js";
import type { TileAreaResult } from "./games/stardew/bridge/protocol.js";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

function declaredOccupantKind(name: string): string {
  const source = readFileSync(join(ROOT, "../integrations/stardew/src/Core/TileOccupantKind.cs"), "utf8");
  const match = new RegExp(`const string ${name} = "([^"]+)";`, "u").exec(source);
  assert.ok(match?.[1], `TileOccupantKind.${name} must declare one runtime word`);
  return match[1];
}

function tileLine(overrides: Readonly<Record<string, unknown>>): string {
  const row = {
    x: 64,
    y: 34,
    tillable: false,
    occupant: "tree",
    occupantKind: "tree",
    hoed: false,
    watered: false,
    crop: false,
    passable: false,
    surface: "dirt",
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    detail: null,
    toolBlock: null,
    observedAtRevision: 1,
    ...overrides,
  };
  const result = {
    status: "answered",
    detail: null,
    x: 64,
    y: 34,
    w: 1,
    h: 1,
    location: "Farm",
    revision: 1,
    areaLimit: 100,
    rows: [row],
    omitted: 0,
  } as unknown as TileAreaResult;
  const selection: ObservationSelection = {
    predicates: [{ x: { from: 64, to: 64 }, y: { from: 34, to: 34 } }],
    tiles: [],
  };
  return (
    selectTileAreaRows(result, selection, 6, { x: 64, y: 34 })
      .text.split("\n")
      .find((line) => line.includes("(64,34)")) ?? ""
  );
}

test("two_runtime_stump_identities_render_distinct_words", () => {
  const treeStump = declaredOccupantKind("TreeStump");
  const clumpStump = declaredOccupantKind("ClumpStump");
  assert.notEqual(treeStump, clumpStump);
  const treeLine = tileLine({
    occupantKind: treeStump,
    occupant: "stump",
    treeSpecies: "Oak",
    treeGrowthStage: 5,
    treeMoss: false,
    treeStump: true,
    treeTapped: false,
  });
  const clumpLine = tileLine({
    occupantKind: clumpStump,
    occupant: "resource_clump",
    toolBlock: { toolWord: "axe", requiredUpgrade: 1, state: "upgrade_insufficient", daysLeft: null },
  });
  assert.ok(treeLine.includes(`树桩(${treeStump})`), `a felled tree names its runtime identity: ${treeLine}`);
  assert.notEqual(treeLine, clumpLine, "a felled tree and a hardwood stump cannot render the same tile word");
});

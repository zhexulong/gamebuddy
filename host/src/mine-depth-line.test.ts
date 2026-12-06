import { describe, expect, test } from "bun:test";

import { composeGameEnvironmentFacts, formatMineDepth } from "./game-world-vocabulary";

/**
 * THE DEPTH IS ON THE LINE, BESIDE THE PLACE IT BELONGS TO.
 *
 * MEASURED `multiplayer-loop-43288935` day 3: `mine_ladder_to_depth` expected `use_mine_ladder`, she entered the mine, and
 * nothing in `<world-state>` said which floor she was on - so neither she nor a reader could tell a ladder she had already
 * used from one worth walking to. `mineLevel` is `MineShaft.mineLevel`, `deepestMineLevel` is her own
 * `Farmer.deepestMineLevel`, and level 0 does not exist: absent is the farm.
 */

const base = {
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  location: "Farm",
  tile: { x: 10, y: 10 },
  currentTool: null,
  currentToolSlot: null,
  toolSlots: null,
  villagerWhereabouts: [],
  npcRelationshipTargets: null,
  discoveryRadius: 6,
  wateringWhereabouts: [],
  chestsSummary: { chestCount: 0, itemCount: 0, fullCount: 0 } as never,
  chests: null,
  colorTargets: null,
  worldObjectTargets: null,
  cropTargets: null,
  cookingStationTargets: [],
} as never;

const withDepth = (mineLevel: number | null, deepestMineLevel: number | null) => ({ ...base, mineLevel, deepestMineLevel });

test("the surface prints nothing: absent is not floor zero", () => {
  expect(formatMineDepth(withDepth(null, 15), false)).toBe("");
  expect(formatMineDepth(withDepth(undefined as never, 15), false)).toBe("");
  expect(formatMineDepth(withDepth(0, 15), false)).toBe("", "level 0 does not exist");
});

test("inside the mine the floor prints, and so does what the elevator reaches", () => {
  expect(formatMineDepth(withDepth(12, 15), false)).toBe("floor 12 of the mines (the elevator reaches floor 15)");
  expect(formatMineDepth(withDepth(12, 12), true)).toBe("矿洞第 12 层（电梯可到第 12 层）");
});

test("a floor deeper than anything reached is still the floor she is on", () => {
  expect(formatMineDepth(withDepth(20, 15), false)).toBe("floor 20 of the mines", "the ladder she took goes further than the elevator");
  expect(formatMineDepth(withDepth(20, null), true)).toBe("矿洞第 20 层");
});

test("the line the model reads carries it, after the tile it belongs beside", () => {
  const facts = composeGameEnvironmentFacts(withDepth(12, 15), false);
  const texts = facts.map((fact) => fact.text);
  const mine = texts.findIndex((text) => text.startsWith("floor 12"));
  const tile = texts.findIndex((text) => text.includes("10"));
  expect(mine).toBeGreaterThan(-1);
  expect(mine).toBe(tile + 1);
  expect(texts.filter((text) => text.startsWith("floor")).length).toBe(1);
});

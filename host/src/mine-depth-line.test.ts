import assert from "node:assert/strict";
import test from "node:test";

import { composeGameEnvironmentFacts, formatMineDepth } from "./game-world-vocabulary.js";
import type { GameEnvironmentFact, GameEnvironmentFactsSource } from "./game-world-vocabulary.js";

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
  chestsSummary: { chestCount: 0, itemCount: 0, fullCount: 0 },
  chests: null,
  colorTargets: null,
  worldObjectTargets: null,
  cropTargets: null,
  cookingStationTargets: [],
} as unknown as GameEnvironmentFactsSource;

const withDepth = (mineLevel: number | null, deepestMineLevel: number | null): GameEnvironmentFactsSource => ({
  ...base,
  mineLevel,
  deepestMineLevel,
});

test("the surface prints nothing: absent is not floor zero", () => {
  assert.equal(formatMineDepth(withDepth(null, 15), false), "");
  assert.equal(formatMineDepth(withDepth(undefined as never, 15), false), "");
  assert.equal(formatMineDepth(withDepth(0, 15), false), "", "level 0 does not exist");
});

test("inside the mine the floor prints, and so does what the elevator reaches", () => {
  assert.equal(formatMineDepth(withDepth(12, 15), false), "floor 12 of the mines (the elevator reaches floor 15)");
  assert.equal(formatMineDepth(withDepth(12, 12), true), "矿洞第 12 层（电梯可到第 12 层）");
});

test("a floor deeper than anything reached is still the floor she is on", () => {
  assert.equal(
    formatMineDepth(withDepth(20, 15), false),
    "floor 20 of the mines",
    "the ladder goes further than the elevator",
  );
  assert.equal(formatMineDepth(withDepth(20, null), true), "矿洞第 20 层");
});

test("the line the model reads carries it, after the tile it belongs beside", () => {
  const facts = composeGameEnvironmentFacts(withDepth(12, 15), false);
  const texts = facts.map((fact: GameEnvironmentFact) => fact.text);
  const mine = texts.findIndex((text: string) => text.startsWith("floor 12"));
  const tile = texts.findIndex((text: string) => text.includes("10"));
  assert.ok(mine > -1, `the depth is on the line: ${texts.join(" · ")}`);
  assert.equal(mine, tile + 1, "the depth sits right beside the tile it belongs to");
  // THE DEPTH POPULATION IS THE FIXTURE'S OWN: the environment carries one mine level, so exactly one depth row - and it is
  // the level the fixture was built with.
  assert.deepEqual(
    texts.filter((text: string) => text.startsWith("floor")).map((text: string) => text.split(" ")[1]),
    ["12"],
  );
});

import assert from "node:assert/strict";
import test from "node:test";

import { SNAPSHOT_KEYS } from "./extensions/stardew/bridge/protocol.js";
import { formatBodyState, formatGameEnvironmentFacts } from "./game-world-vocabulary.js";
import type { GameEnvironmentFactsSource } from "./game-world-vocabulary.js";

/**
 * THE LINE THE MODEL READS SPEAKS ENGLISH, NOT PROTOCOL.
 *
 * <p>
 * MEASURED 2026-12-06, `actorDispositionKind` reached `<world-state>` as `持有: 未知（快照没说谁占着：actorDispositionKind
 * 没发布）` - a field name from the wire, printed at a companion who can neither act on it nor say it. Unit 2 of the plan
 * asked for that one line; the population here is the whole closed key set, because the same leak can appear in any renderer
 * that ever decides to explain itself with the name of the field it could not read.
 * </p>
 *
 * <p>
 * THE POPULATION IS THE AUTHORITY: `SNAPSHOT_KEYS` is the wire's own closed set, so a key added there is checked here without
 * anybody maintaining a second list. Item ids like `(O)24` and place names are not keys and stay - they are what a player
 * would say.
 * </p>
 */
const HOLD_UNKNOWN = { actionable: false };

const RICH = {
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  location: "Farm",
  tile: { x: 10, y: 10 },
  currentTool: null,
  currentToolSlot: null,
  toolSlots: [],
  villagerWhereabouts: [],
  npcRelationshipTargets: [],
  discoveryRadius: 6,
  wateringWhereabouts: [],
  chestsSummary: { chestCount: 2, itemCount: 5, fullCount: 1 },
  chests: [],
  colorTargets: null,
  worldObjectTargets: [],
  cropTargets: [],
  cookingStationTargets: [],
  actionable: false,
  actorDispositionKind: "minigame_mount",
  mineLevel: 12,
  deepestMineLevel: 15,
  stamina: 254.2,
  maxStamina: 270,
  health: 45,
  maxHealth: 120,
} as unknown as GameEnvironmentFactsSource;

const leaked = (line: string): readonly string[] =>
  SNAPSHOT_KEYS.filter((key) => /[A-Z]/u.test(key) && line.includes(key));

test("a body state that cannot be read says so without naming a field", () => {
  for (const zh of [false, true]) {
    const line = formatBodyState(HOLD_UNKNOWN, zh);
    assert.equal(line.length > 0, true, "the line still says something");
    assert.deepEqual(leaked(line), [], `a protocol key reached the model: ${line}`);
  }
});

test("a rich snapshot renders every family without any of them naming itself", () => {
  for (const zh of [false, true]) {
    const line = formatGameEnvironmentFacts(RICH, zh);
    assert.deepEqual(leaked(line), [], `a protocol key reached the model: ${line}`);
  }
});

test("the check can fail: a key pasted into a sentence is found", () => {
  assert.deepEqual(leaked("unknown (actorDispositionKind was not published)"), ["actorDispositionKind"]);
  assert.deepEqual(
    leaked("weather: sunny"),
    [],
    "a key that is also an English word is not evidence of a leak - the line is allowed to say the weather",
  );
});

import assert from "node:assert/strict";
import test from "node:test";

import { observationChestTiles } from "./game-world-vocabulary.js";
import { isQualifiedItemId } from "./games/stardew/bridge/protocol-target-facts.js";

test("a third-party qualified item id is admitted and marks a chest by the Mod's semantic, not a vanilla id", () => {
  assert.equal(isQualifiedItemId("(O)ThirdPartyMod.GoldenSeed"), true);
  assert.equal(isQualifiedItemId("(BC)ThirdPartyMod.MegaChest"), true);
  const synthetic = {
    location: "Farm",
    worldObjectTargets: [
      {
        targetId: "object_3_7",
        kind: "removable_object",
        location: "Farm",
        x: 3,
        y: 7,
        slot: 0,
        qualifiedItemId: "(BC)ThirdPartyMod.MegaChest",
        displayName: "Mega Chest",
        rotation: null,
        rotations: null,
        isChest: true,
      },
      {
        targetId: "object_4_7",
        kind: "removable_object",
        location: "Farm",
        x: 4,
        y: 7,
        slot: 0,
        qualifiedItemId: "(BC)ThirdPartyMod.MegaChest",
        displayName: "Mega Chest",
        rotation: null,
        rotations: null,
      },
    ],
  } as never;
  assert.deepEqual(observationChestTiles(synthetic), [{ x: 3, y: 7 }]);
});

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { observationChestTiles } from "./game-world-vocabulary.js";
import { validateBridgeMessage } from "./extensions/stardew/bridge/protocol.js";
import { isQualifiedItemId } from "./extensions/stardew/bridge/protocol-target-facts.js";

function repoRoot(start: string): string {
  let directory = start;
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`repository root not found from ${start}`);
    directory = parent;
  }
}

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

test("a third-party seed, food and inventory row pass the snapshot validator without a business whitelist", () => {
  const root = repoRoot(dirname(fileURLToPath(import.meta.url)));
  const fixture = JSON.parse(readFileSync(join(root, "fixtures", "bridge-v1", "golden-sequence.json"), "utf8")) as {
    nowMs: number;
    scope: never;
    messages: readonly Record<string, unknown>[];
  };
  const snapshot = fixture.messages.find((message) => message.type === "snapshot");
  assert.ok(snapshot !== undefined, "fixtures/bridge-v1/golden-sequence.json has no snapshot frame");
  const withFamilies = (families: Record<string, unknown>) => ({
    ...snapshot,
    payload: { ...(snapshot.payload as Record<string, unknown>), ...families },
  });
  assert.equal(
    validateBridgeMessage(
      withFamilies({
        seedTargets: [
          {
            targetId: "seed_deadbeef",
            slot: 0,
            x: 3,
            y: 4,
            qualifiedItemId: "(O)ThirdPartyMod.GoldenSeed",
            displayName: "Golden Seed",
            canPlantThisSeedHere: true,
            crop: false,
            surface: "soil",
            surfaceOwner: null,
          },
        ],
        foodTargets: [
          {
            slot: 1,
            qualifiedItemId: "(O)ThirdPartyMod.BerryPie",
            stack: 1,
            edibility: 50,
            isDrink: false,
            displayName: "Berry Pie",
          },
        ],
        inventoryItemFacts: [
          {
            slot: 0,
            qualifiedItemId: "(O)ThirdPartyMod.GoldenSeed",
            displayName: "Golden Seed",
            stack: 2,
          },
        ],
      }),
      fixture.scope,
      fixture.nowMs,
    ),
    null,
  );
});

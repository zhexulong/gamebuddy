import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseBridgeMessage, newEnvelope, type Scope } from "./extensions/stardew/bridge/protocol.js";
import { formatBodyState } from "./game-world-vocabulary.js";

const now = Date.UTC(2026, 11, 24, 0, 0, 0);
const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_recipe_vis",
  worldId: "world_recipe_vis",
  playerId: "player_recipe_vis",
  companionId: "companion_recipe_vis",
};

const baseSnapshot = {
  revision: 5,
  location: "FarmHouse",
  discoveryRadius: 6,
  tile: { x: 4, y: 5 },
  stamina: 270,
  exhausted: false,
  health: 100,
  actionable: true,
  capabilities: [],
  catalogRevision: 1,
  enabledActionIds: [],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  activeExecution: null,
};

test("recipe targets accept optional bounded description and reject invalid descriptions", () => {
  const valid = {
    targetId: "Scarecrow",
    displayName: "Scarecrow",
    ingredientsAvailable: true,
    missingIngredients: [],
    description: "Prevents crows from attacking your crops.",
  };
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...baseSnapshot, craftingRecipeTargets: [valid] }, "recipe_desc_ok", now),
      scope,
      now,
    ),
    "accepted",
  );
  assert.match(
    String(
      diagnoseBridgeMessage(
        newEnvelope(
          "snapshot",
          scope,
          { ...baseSnapshot, craftingRecipeTargets: [{ ...valid, description: "" }] },
          "recipe_desc_empty",
          now,
        ),
        scope,
        now,
      ),
    ),
    /^invalid_snapshot:craftingRecipeTargets/u,
  );
  assert.match(
    String(
      diagnoseBridgeMessage(
        newEnvelope(
          "snapshot",
          scope,
          { ...baseSnapshot, craftingRecipeTargets: [{ ...valid, description: "x".repeat(241) }] },
          "recipe_desc_long",
          now,
        ),
        scope,
        now,
      ),
    ),
    /^invalid_snapshot:craftingRecipeTargets/u,
  );
});

test("pendingLevelUpRecipes validates bounded skill, level, targetId, and optional description", () => {
  const validRecipe = {
    skill: 0,
    level: 1,
    targetId: "Scarecrow",
    displayName: "稻草人",
    isCooking: false,
    description: "防止乌鸦袭击你的农作物。",
  };
  assert.equal(
    diagnoseBridgeMessage(
      newEnvelope("snapshot", scope, { ...baseSnapshot, pendingLevelUpRecipes: [validRecipe] }, "lvl_recipe_ok", now),
      scope,
      now,
    ),
    "accepted",
  );
  assert.match(
    String(
      diagnoseBridgeMessage(
        newEnvelope(
          "snapshot",
          scope,
          { ...baseSnapshot, pendingLevelUpRecipes: [{ ...validRecipe, level: 0 }] },
          "lvl_recipe_bad",
          now,
        ),
        scope,
        now,
      ),
    ),
    /^invalid_snapshot:pendingLevelUpRecipes/u,
  );
});

test("formatBodyState renders pendingLevelUpRecipes for LevelUpMenu into companion world-state", () => {
  const rendered = formatBodyState(
    {
      actionable: false,
      actorDispositionKind: "modal",
      actorDispositionDetail: "LevelUpMenu",
      pendingLevelUps: ["0@1"],
      pendingLevelUpRecipes: [
        {
          skill: 0,
          level: 1,
          targetId: "Scarecrow",
          displayName: "稻草人",
          isCooking: false,
          description: "防止乌鸦袭击你的农作物。",
        },
      ],
    },
    true,
  );
  assert.match(rendered, /待确认升级: 0@1/u);
  assert.match(rendered, /新学会配方: 稻草人 \[Scarecrow\]：防止乌鸦袭击你的农作物。/u);
});

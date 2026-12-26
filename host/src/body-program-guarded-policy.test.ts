import assert from "node:assert/strict";
import test from "node:test";

import { isValidActionRegistration } from "./games/stardew/bridge/protocol.js";
import {
  createGuardedPolicyChoreReader,
  evaluateGuardedPlanPolicy,
  GUARDED_CHORE_FAMILY_IDS,
  GUARDED_CHORE_TARGET_FAMILIES,
  hasExplicitChoreRequest,
  readActionChoreFromRegistration,
  RELATIONAL_STANCE_GUARD_REASON,
  type RelationalStance,
} from "./games/stardew/tools/body-program-guarded-policy.js";

function registration(actionId: string, familyId: string, descriptor?: Readonly<Record<string, unknown>>) {
  return Object.freeze({
    actionId,
    familyId,
    identityVersion: 1,
    lifecycle: "published" as const,
    kind: "execution" as const,
    ...(descriptor === undefined ? {} : { descriptor: Object.freeze(descriptor) }),
  });
}

const CATALOG = Object.freeze([
  registration("till_soil", "farming_crops", { targetFamily: "soilTiles" }),
  registration("plant_seed", "farming_crops", { targetFamily: "soilTiles" }),
  registration("water_crop", "farming_crops", { targetFamily: "cropTargets" }),
  registration("cut_weeds", "resource_gathering", { targetFamily: "weedTargets" }),
  registration("sleep", "world_lifecycle"),
  registration("move_to_tile", "movement_navigation"),
  registration("dismiss_modal", "modal_handling", { targetFamily: "modal" }),
  registration("express_emote", "expression", {}),
  registration("machine_load", "machines_processing"),
  registration("feed_animal", "animals_pets", {}),
]);

const readActionChore = createGuardedPolicyChoreReader(CATALOG);

const CHORE_BATCH = Object.freeze([
  Object.freeze({ nodeId: "n01", actionId: "till_soil" }),
  Object.freeze({ nodeId: "n02", actionId: "plant_seed" }),
  Object.freeze({ nodeId: "n03", actionId: "water_crop" }),
]);

function evaluate(
  stance: RelationalStance,
  nodes: readonly Readonly<{ actionId: string; nodeId?: string }>[],
  recentPlayerText = "",
) {
  return evaluateGuardedPlanPolicy({ stance, intent: null, recentPlayerText, nodes, readActionChore });
}

test("the mock catalog entries satisfy the real action-registration and descriptor validators", () => {
  for (const entry of CATALOG)
    assert.equal(isValidActionRegistration(entry), true, `invalid fixture: ${entry.actionId}`);
});

test("an unrequested multi-step chore batch is blocked for unresolved and softened stances", () => {
  for (const stance of ["unresolved", "softened"] as const) {
    const decision = evaluate(stance, CHORE_BATCH);
    assert.equal(decision.allowed, false, `expected ${stance} stance to block an unrequested chore batch`);
    assert.equal(decision.reasonCode, RELATIONAL_STANCE_GUARD_REASON);
    assert.equal(decision.suppressedChoreCount, 3);
    assert.deepEqual(decision.choreActions, ["till_soil", "plant_seed", "water_crop"]);
  }
});

test("a single chore step is always allowed for a guarded stance", () => {
  for (const stance of ["unresolved", "softened"] as const) {
    const decision = evaluate(stance, [Object.freeze({ nodeId: "n01", actionId: "water_crop" })]);
    assert.equal(decision.allowed, true);
  }
});

test("explicit bilingual player chore requests allow the batch and retrospective questions never do", () => {
  for (const request of [
    "帮我把地浇了，顺手把没种的也种上。",
    "你去把杂草清一下，再把地翻一翻",
    "能不能帮忙干点农活？",
    "门口开一条长地，3 格宽、20 格长（60 格），清出来种上。",
    "门口开一条长地，3 格宽、20 格长（60 格），清出来种上。\n记住我们说好的：地里那棵长了青苔的树先别动，等我回来一起看。",
    "please water the crops",
    "could you help plant these seeds",
    "Can you harvest the strawberries?",
    "water the crops please",
    "I need you to feed the animals",
  ]) {
    assert.equal(hasExplicitChoreRequest(request), true, `expected explicit request: ${request}`);
    const decision = evaluate("unresolved", CHORE_BATCH, request);
    assert.equal(decision.allowed, true, `expected explicit request to allow the batch: ${request}`);
  }
  for (const statusOrRhetorical of [
    "不用去干农活了，先歇着",
    "我也在东头搭把手清杂物呢，你那边清得顺不顺？",
    "don't water the crops",
    "昨晚那事我还没想好",
    "你浇完了吗？",
    "你收的什么破菜",
    "你刚才浇了什么？",
    "Did you water the crops?",
    "Have you watered the crops?",
    "What broken vegetables did you harvest?",
  ]) {
    assert.equal(
      hasExplicitChoreRequest(statusOrRhetorical),
      false,
      `expected retrospective/status/rhetorical text to be rejected: ${statusOrRhetorical}`,
    );
  }
});

test("safety and navigation actions are always allowed for a guarded stance", () => {
  const safetyNodes = Object.freeze([
    Object.freeze({ nodeId: "n01", actionId: "sleep" }),
    Object.freeze({ nodeId: "n02", actionId: "dismiss_modal" }),
    Object.freeze({ nodeId: "n03", actionId: "move_to_tile" }),
    Object.freeze({ nodeId: "n04", actionId: "navigate_to_destination" }),
    Object.freeze({ nodeId: "n05", actionId: "express_emote" }),
  ]);
  for (const stance of ["unresolved", "softened"] as const) {
    assert.equal(evaluate(stance, safetyNodes).allowed, true);
    assert.equal(
      evaluate(stance, [
        Object.freeze({ nodeId: "n01", actionId: "dismiss_modal" }),
        Object.freeze({ nodeId: "n02", actionId: "water_crop" }),
      ]).allowed,
      true,
    );
  }
});

test("the none stance allows an unrequested chore batch", () => {
  assert.equal(evaluate("none", CHORE_BATCH).allowed, true);
});

test("chore classification reads real familyId and descriptor.targetFamily fields", () => {
  assert.equal(GUARDED_CHORE_FAMILY_IDS.has("farming_crops"), true);
  assert.equal(GUARDED_CHORE_TARGET_FAMILIES.has("cropTargets"), true);
  assert.equal(readActionChoreFromRegistration(CATALOG[0]), "soilTiles");
  assert.equal(readActionChoreFromRegistration(CATALOG[3]), "weedTargets");
  assert.equal(readActionChoreFromRegistration(CATALOG[4]), null);
  assert.equal(readActionChoreFromRegistration(CATALOG[5]), null);
  assert.equal(readActionChoreFromRegistration(CATALOG[6]), null);
  assert.equal(readActionChoreFromRegistration(CATALOG[8]), "machines_processing");
  assert.equal(readActionChoreFromRegistration(CATALOG[9]), "animals_pets");
  const targetOnly = registration("inspect_machine", "inventory_items", { targetFamily: "machineTargets" });
  assert.equal(isValidActionRegistration(targetOnly), true);
  assert.equal(readActionChoreFromRegistration(targetOnly), "machineTargets");
  assert.equal(readActionChoreFromRegistration({ ...targetOnly, descriptor: { chore: true } }), null);
  assert.equal(readActionChore("sleep"), null);
  assert.equal(readActionChore("unknown_action"), null);
});

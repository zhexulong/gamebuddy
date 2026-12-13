import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BEHAVIOUR_HOOK_LIMITS,
  BEHAVIOUR_HOOK_POINTS,
  type BehaviourHook,
  behaviourHookId,
  cancelSafeHookActionIdsFromAdapters,
  effectiveBehaviourHooks,
  listBehaviourHabits,
  validateBehaviourHooks,
} from "./behaviour-hooks.js";
import { DEFAULT_COMPANION_PRESET } from "./tavern/default-companion-preset.js";
import { cancelSafeHookActionIds } from "./test-support/behaviour-hook-artifact.test-support.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ARTIFACT = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);
// The derivation production reads, fed the committed artifact's text: one rule, one population.
const CANCEL_SAFE = cancelSafeHookActionIds(JSON.parse(readFileSync(ARTIFACT, "utf8")));

function hook(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { point: "on_idle_tick", actionId: "sit_seat", edge: "enter", debounceMs: 5_000, ...overrides };
}

/** The same rule, typed: the habit surface reads well-formed rules, so its cases cannot pass a loose record. */
function rule(overrides: Partial<BehaviourHook> = {}): BehaviourHook {
  return { point: "on_idle_tick", actionId: "sit_seat", edge: "enter", debounceMs: 5_000, ...overrides };
}

test("the cancel-safe population is derived from the surface, and it is the body-language six", () => {
  // A PROPERTY, not a list: every action the Mod publishes as an execution whose effects are body-only AND whose target
  // kinds name the character. Asserting the six by name here and the rule above is what lets a seventh posture join the
  // hook vocabulary by being registered rather than by being added to a list in this test.
  const artifact = JSON.parse(readFileSync(ARTIFACT, "utf8")) as {
    actions: readonly {
      actionId: string;
      kind: string;
      effects?: { none?: string };
      targetKinds?: readonly string[];
    }[];
  };
  const expected = artifact.actions
    .filter(
      (action) =>
        action.kind === "execution" &&
        action.effects?.none === "actor_body_only" &&
        (action.targetKinds ?? []).some((kind) => kind.startsWith("character_")),
    )
    .map((action) => action.actionId)
    .sort();
  assert.deepEqual([...CANCEL_SAFE].sort(), expected);
  assert.deepEqual(
    [...CANCEL_SAFE].sort(),
    ["accompany_player", "express_emote", "face_direction", "hold_up_item", "sit_seat", "stand_up"],
    "the six body-language actions, and nothing about gear",
  );
  for (const gear of ["equip_tool", "mount_transport", "equip_wearable", "unequip_wearable"])
    assert.equal(CANCEL_SAFE.has(gear), false, `${gear} is a body write about equipment, not about her`);
});

test("a destructive action is refused at load by name", () => {
  // THE RED PROOF the plan names: an author who writes "when you see a bomb, place one" must be refused when the card
  // loads, not discovered by the explosion.
  const verdict = validateBehaviourHooks([hook({ actionId: "use_bomb" })], { cancelSafeActionIds: CANCEL_SAFE });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.ok === false ? verdict.findings : [], ["behaviour_hook_action_not_cancel_safe:0:use_bomb"]);
});

test("every destructive family the plan names is refused, and the six are accepted", () => {
  for (const actionId of ["advance_day", "use_bomb", "shipping_bin", "warp", "talk_to_npc", "chop_tree"]) {
    const verdict = validateBehaviourHooks([hook({ actionId })], { cancelSafeActionIds: CANCEL_SAFE });
    assert.equal(verdict.ok, false, `${actionId} must not be hookable`);
  }
  for (const actionId of [
    "express_emote",
    "face_direction",
    "sit_seat",
    "stand_up",
    "hold_up_item",
    "accompany_player",
  ]) {
    const verdict = validateBehaviourHooks([hook({ actionId })], { cancelSafeActionIds: CANCEL_SAFE });
    assert.equal(verdict.ok, true, `${actionId} is body language and must be hookable`);
  }
});

test("a hook point outside the closed set is refused, and the set is the four the plan names", () => {
  assert.deepEqual(
    [...BEHAVIOUR_HOOK_POINTS],
    ["on_player_nearby", "on_idle_tick", "on_weather_rain", "on_near_facility"],
  );
  const verdict = validateBehaviourHooks([hook({ point: "on_every_frame" })], { cancelSafeActionIds: CANCEL_SAFE });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.ok === false ? verdict.findings : [], ["behaviour_hook_point_unknown:0:on_every_frame"]);
});

test("a rule must name its edge, because a bare condition is a rule that fires on every scan", () => {
  const verdict = validateBehaviourHooks([hook({ edge: undefined })], { cancelSafeActionIds: CANCEL_SAFE });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.ok === false ? verdict.findings : [], ["behaviour_hook_edge_invalid:0:undefined"]);
});

test("a debounce under the ping-pong floor is refused, and the bounds are the scan period's own", () => {
  const tooFast = validateBehaviourHooks([hook({ debounceMs: 50 })], { cancelSafeActionIds: CANCEL_SAFE });
  assert.deepEqual(tooFast.ok === false ? tooFast.findings : [], [`behaviour_hook_debounce_out_of_bounds:0:50`]);
  const tooSlow = validateBehaviourHooks([hook({ debounceMs: BEHAVIOUR_HOOK_LIMITS.maxDebounceMs + 1 })], {
    cancelSafeActionIds: CANCEL_SAFE,
  });
  assert.equal(tooSlow.ok, false);
  const fractional = validateBehaviourHooks([hook({ debounceMs: 5_000.5 })], { cancelSafeActionIds: CANCEL_SAFE });
  assert.deepEqual(fractional.ok === false ? fractional.findings : [], [
    "behaviour_hook_debounce_out_of_bounds:0:5000.5",
  ]);
});

test("two rules for one point and action are refused, which is the oscillation the arbitration prevents", () => {
  const verdict = validateBehaviourHooks([hook(), hook({ debounceMs: 30_000 })], { cancelSafeActionIds: CANCEL_SAFE });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.ok === false ? verdict.findings : [], [
    "behaviour_hook_duplicate_rule:1:on_idle_tick:sit_seat",
  ]);
});

test("a card that says nothing about hooks runs exactly as it did, and an oversized table is refused", () => {
  assert.deepEqual(validateBehaviourHooks(undefined, { cancelSafeActionIds: CANCEL_SAFE }), { ok: true, hooks: [] });
  assert.deepEqual(validateBehaviourHooks(null, { cancelSafeActionIds: CANCEL_SAFE }), { ok: true, hooks: [] });
  const rows = Array.from({ length: BEHAVIOUR_HOOK_LIMITS.maxHooks + 1 }, () => hook());
  const verdict = validateBehaviourHooks(rows, { cancelSafeActionIds: CANCEL_SAFE });
  assert.deepEqual(verdict.ok === false ? verdict.findings : [], [
    `behaviour_hooks_limit_exceeded:${String(BEHAVIOUR_HOOK_LIMITS.maxHooks + 1)}>${String(BEHAVIOUR_HOOK_LIMITS.maxHooks)}`,
  ]);
});

test("an accepted table is frozen normalized rules, not the caller's objects", () => {
  const input = [hook({ point: "on_weather_rain", actionId: "express_emote", edge: "leave", debounceMs: 9_000 })];
  const verdict = validateBehaviourHooks(input, { cancelSafeActionIds: CANCEL_SAFE });
  assert.equal(verdict.ok, true);
  if (verdict.ok !== true) return;
  assert.deepEqual(verdict.hooks, [
    { point: "on_weather_rain", actionId: "express_emote", edge: "leave", debounceMs: 9_000 },
  ]);
  assert.equal(Object.isFrozen(verdict.hooks), true);
  assert.equal(Object.isFrozen(verdict.hooks[0]), true);
  // A caller's later mutation of its own array must not reach the accepted table.
  input.push(hook());
  assert.equal(verdict.hooks.length, 1);
});

test("the runtime population is the adapters' own character kinds, and it still refuses the destructive", () => {
  // The artifact half needs `effects.none`, which only the generated surface carries; at runtime the Host has its
  // adapters. The `character_*` kind is the fact both halves share, so this asserts the runtime half admits the body
  // actions and STILL refuses a bomb and a warp - the two the plan names by id.
  const ids = cancelSafeHookActionIdsFromAdapters([
    { actionId: "sit_seat", targetKinds: ["world_object", "character_posture"] },
    { actionId: "stand_up", targetKinds: ["character_posture"] },
    { actionId: "express_emote", targetKinds: ["character_emote"] },
    { actionId: "equip_tool", targetKinds: [] },
    { actionId: "use_bomb", targetKinds: ["bomb", "tile"] },
    { actionId: "warp", targetKinds: ["destination"] },
  ]);
  assert.deepEqual([...ids].sort(), ["express_emote", "sit_seat", "stand_up"]);
  for (const destructive of ["use_bomb", "warp", "equip_tool"])
    assert.equal(ids.has(destructive), false, `${destructive} must not be hookable at runtime either`);
  const verdict = validateBehaviourHooks([hook({ actionId: "use_bomb" })], { cancelSafeActionIds: ids });
  assert.deepEqual(verdict.ok === false ? verdict.findings : [], ["behaviour_hook_action_not_cancel_safe:0:use_bomb"]);
});

test("the two opposite personalities the plan names produce different rule sets from the same validator", () => {
  // A CLINGY EXTROVERT AND A RESERVED LONER, written as the two cards an author would actually ship. Both must validate -
  // the point of the samples is that the vocabulary is wide enough for both, not that one of them is wrong - and the
  // rule sets must DIFFER, because a personality that compiles to the same hooks as its opposite is not a personality.
  const clingy = validateBehaviourHooks(
    [
      { point: "on_player_nearby", actionId: "express_emote", edge: "enter", debounceMs: 2_000 },
      { point: "on_player_nearby", actionId: "accompany_player", edge: "enter", debounceMs: 3_000 },
      { point: "on_idle_tick", actionId: "hold_up_item", edge: "enter", debounceMs: 6_000 },
    ],
    { cancelSafeActionIds: CANCEL_SAFE },
  );
  const reserved = validateBehaviourHooks(
    [
      { point: "on_idle_tick", actionId: "sit_seat", edge: "enter", debounceMs: 60_000 },
      { point: "on_weather_rain", actionId: "face_direction", edge: "enter", debounceMs: 30_000 },
    ],
    { cancelSafeActionIds: CANCEL_SAFE },
  );
  assert.equal(clingy.ok, true, clingy.ok === false ? clingy.findings.join(", ") : "");
  assert.equal(reserved.ok, true, reserved.ok === false ? reserved.findings.join(", ") : "");
  if (clingy.ok !== true || reserved.ok !== true) return;
  assert.equal(clingy.hooks.length, 3);
  assert.equal(reserved.hooks.length, 2);
  // The outgoing card answers a person and shows things; the shy one keeps to herself on her own beat.
  assert.deepEqual([...new Set(clingy.hooks.map((hook) => hook.point))].sort(), ["on_idle_tick", "on_player_nearby"]);
  assert.deepEqual([...new Set(reserved.hooks.map((hook) => hook.point))].sort(), ["on_idle_tick", "on_weather_rain"]);
  assert.equal(
    clingy.hooks.some((hook) => hook.actionId === reserved.hooks[0]!.actionId),
    false,
    "the two samples must not share their first action, or they are one personality written twice",
  );
  // And the one shape NEITHER may write: a rule that acts on the world rather than on herself.
  for (const sample of [clingy, reserved])
    for (const hook of sample.hooks) assert.equal(CANCEL_SAFE.has(hook.actionId), true);
});

test("an empty artifact yields an empty cancel-safe set rather than an accidental pass", () => {
  assert.equal(cancelSafeHookActionIds({}).size, 0);
  const verdict = validateBehaviourHooks([hook()], { cancelSafeActionIds: cancelSafeHookActionIds({}) });
  assert.deepEqual(verdict.ok === false ? verdict.findings : [], ["behaviour_hook_action_not_cancel_safe:0:sit_seat"]);
});

test("a rule's identity is what it says, not where it sits", () => {
  // THE DEFECT THIS PREVENTS: the management surface remembers which habits the player switched off, across sessions and
  // across card re-imports. Keying that on the array index would move every other switch the moment a card added a rule
  // above them; keying it on the three facts that make the rule cannot.
  const first = rule({ point: "on_idle_tick", actionId: "sit_seat", edge: "enter" });
  const sameElsewhere = rule({ point: "on_idle_tick", actionId: "sit_seat", edge: "enter" });
  assert.equal(behaviourHookId(first), behaviourHookId(sameElsewhere));
  // The EDGE is part of what the rule says ("she sits when you come near" and "she gets up when you leave" are two
  // habits), so it is part of the identity; the moment and the deed are the other two.
  assert.notEqual(
    behaviourHookId(first),
    behaviourHookId(rule({ point: "on_idle_tick", actionId: "sit_seat", edge: "leave" })),
  );
  assert.notEqual(behaviourHookId(first), behaviourHookId(rule({ point: "on_weather_rain", actionId: "sit_seat" })));
  assert.notEqual(behaviourHookId(first), behaviourHookId(rule({ point: "on_idle_tick", actionId: "stand_up" })));
});

test("the habit list reads as habits, and a switched-off one is marked rather than hidden", () => {
  const hooks = [
    rule({ point: "on_player_nearby", actionId: "accompany_player", edge: "enter" }),
    rule({ point: "on_idle_tick", actionId: "sit_seat", edge: "enter" }),
    rule({ point: "on_weather_rain", actionId: "hold_up_item", edge: "leave" }),
  ];
  const disabledId = behaviourHookId(hooks[1]!);
  const habits = listBehaviourHabits(hooks, [disabledId]);
  assert.deepEqual(
    habits.map((habit) => habit.text),
    ["你在旁边的时候会跟过来陪着你走", "闲下来的时候会找张椅子坐下歇歇", "下雨的时候会举起手里的东西给你看（离开时）"],
  );
  assert.deepEqual(
    habits.map((habit) => habit.disabled),
    [false, true, false],
  );
  // A rule this build has no sentence for is dropped rather than described as "something": the list only claims what it
  // can say.
  const unknown = listBehaviourHabits([rule({ actionId: "face_the_music" })], []);
  assert.deepEqual(unknown, []);
});

test("the effective table drops the switched-off rules, and reports an id that names none", () => {
  const hooks = [
    rule({ point: "on_idle_tick", actionId: "sit_seat", edge: "enter" }),
    rule({ point: "on_player_nearby", actionId: "accompany_player", edge: "enter" }),
  ];
  const disabled = behaviourHookId(hooks[0]!);
  const effective = effectiveBehaviourHooks(hooks, [disabled]);
  assert.deepEqual(
    effective.hooks.map((entry) => entry.actionId),
    ["accompany_player"],
  );
  assert.deepEqual(effective.staleDisabledIds, []);

  // A re-imported card whose hooks changed leaves the player's switch naming nothing. It is REPORTED and it disables
  // nothing, so the surface can say so instead of showing a switch that does nothing.
  const reimported = effectiveBehaviourHooks(hooks, ["on_near_facility:hold_up_item:enter"]);
  assert.equal(reimported.hooks.length, 2);
  assert.deepEqual(reimported.staleDisabledIds, ["on_near_facility:hold_up_item:enter"]);

  // "Restore card defaults" is the same call with an empty list: there is no second store to clear.
  assert.equal(effectiveBehaviourHooks(hooks, []).hooks.length, 2);
});

test("shipped preset behaviour hooks are non-empty, cancel-safe, and include low-threshold habits", () => {
  const rawHooks = DEFAULT_COMPANION_PRESET.profile.behaviourHooks;
  assert.ok(Array.isArray(rawHooks) && rawHooks.length >= 5);
  const verdict = validateBehaviourHooks(rawHooks, { cancelSafeActionIds: CANCEL_SAFE });
  assert.equal(verdict.ok, true);
  if (verdict.ok) {
    const ids = new Set(verdict.hooks.map((hook) => behaviourHookId(hook)));
    assert.ok(ids.has("on_player_nearby:express_emote:enter"));
    assert.ok(ids.has("on_near_facility:hold_up_item:enter"));
    assert.ok(ids.has("on_idle_tick:sit_seat:enter"));
  }
});

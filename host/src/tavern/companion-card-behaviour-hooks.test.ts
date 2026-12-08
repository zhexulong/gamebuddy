import assert from "node:assert/strict";
import test from "node:test";

import { exportCompanionCard } from "./companion-card-export.js";

/**
 * THE HOOKS SURVIVE THE ROUND TRIP, which is Gate B's own red proof: "导出角色卡丢失 `behaviour_hooks` → 门禁与契约测试必
 * 红".
 *
 * <p>
 * The character-card format has no field for behaviour hooks, so they ride in the card's open-by-design `extensions`
 * object. That makes the loss silent by nature - a card written without them is a perfectly valid card - so the only way to
 * keep it is to assert both directions here: a companion WITH hooks writes them, a companion WITHOUT them writes no key at
 * all (the state an older card is in), and the author's own extension keys are never displaced.
 * </p>
 */
const HOOKS = [
  { point: "on_idle_tick", actionId: "sit_seat", edge: "enter", debounceMs: 5_000 },
  { point: "on_player_nearby", actionId: "express_emote", edge: "leave", debounceMs: 9_000 },
] as const;

function data(records: Parameters<typeof exportCompanionCard>[0]): Record<string, unknown> {
  const exported = exportCompanionCard(records);
  return (JSON.parse(exported.card) as { data: Record<string, unknown> }).data;
}

test("a companion with hooks writes them into the card's extensions", () => {
  const extended = data({ name: "琥珀", behaviourHooks: HOOKS });
  assert.deepEqual(extended.extensions, {
    gamebuddy: {
      stardew: {
        behaviour_hooks: [
          { point: "on_idle_tick", actionId: "sit_seat", edge: "enter", debounceMs: 5_000 },
          { point: "on_player_nearby", actionId: "express_emote", edge: "leave", debounceMs: 9_000 },
        ],
      },
    },
  });
});

test("a companion with hooks AND the author's own extensions keeps both, on one object", () => {
  const extended = data({
    name: "琥珀",
    extensions: { script: "bad", talkativeness: "0.5" },
    behaviourHooks: HOOKS,
  });
  assert.deepEqual(extended.extensions, {
    script: "bad",
    talkativeness: "0.5",
    gamebuddy: {
      stardew: {
        behaviour_hooks: [
          { point: "on_idle_tick", actionId: "sit_seat", edge: "enter", debounceMs: 5_000 },
          { point: "on_player_nearby", actionId: "express_emote", edge: "leave", debounceMs: 9_000 },
        ],
      },
    },
  });
});

test("a companion with no hooks writes no key at all, which is the card an older author wrote", () => {
  const plain = data({ name: "琥珀" });
  assert.equal("extensions" in plain, false);
  const withExtensions = data({ name: "琥珀", extensions: { script: "bad" } });
  assert.deepEqual(withExtensions.extensions, { script: "bad" });
  assert.equal("gamebuddy" in (withExtensions.extensions as Record<string, unknown>), false);
});

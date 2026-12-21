import assert from "node:assert/strict";
import test from "node:test";

import { playerInputFromLobbyLine, type WorldFact } from "./event-pump.js";

/**
 * A LOBBY LINE MUST BECOME PLAYER INPUT, and these are the three shapes that decide it.
 *
 * The property under test is the one the paired live run needs: a teammate typing into the game's own chat box is
 * someone TALKING TO HER, so the fact cannot stop at the world-fact window. Measured 2026-11-26: the Host's `say`
 * reached her prompt as scenery and she answered with an emote, because no turn was ever opened by it.
 */
function chatFact(payload: Readonly<Record<string, unknown>>, eventId = "multiplayer_chat_7f3a"): WorldFact {
  return Object.freeze({
    source: "stardew",
    kind: "world_fact" as const,
    eventId,
    correlationId: "corr-1",
    revision: 1,
    payload: Object.freeze(payload),
    semanticKind: "multiplayer_chat",
  });
}

test("a_named_speaker_becomes_player_input_carrying_their_words_directly", () => {
  const input = playerInputFromLobbyLine(
    chatFact({ speaker: "Player", text: "今天先把东边那片草清了" }),
    1_700_000_000_000,
  );
  assert.notEqual(input, null);
  assert.equal(input?.source, "player_text");
  assert.equal(input?.inputId, "multiplayer_chat_7f3a");
  assert.equal(input?.text, "今天先把东边那片草清了");
  assert.doesNotMatch(String(input?.text), /在游戏聊天里对你说|只有写在游戏聊天里/u);
  assert.equal(input?.timestampMs, 1_700_000_000_000);
});

test("an_unmeasured_speaker_keeps_the_spoken_line_without_boilerplate", () => {
  const input = playerInputFromLobbyLine(chatFact({ speaker: "not_measured", text: "在吗" }), 5);
  assert.equal(input?.text, "在吗");
});

test("a_line_break_in_a_remote_text_cannot_forge_a_second_line", () => {
  const input = playerInputFromLobbyLine(chatFact({ speaker: "Player", text: "第一行\n第二行" }), 5);
  assert.equal(input?.text?.includes("\n"), false);
  assert.equal(input?.text, "第一行 第二行");
});

test("a_world_fact_that_is_not_a_lobby_line_is_not_player_input", () => {
  const fact = Object.freeze({
    source: "stardew",
    kind: "world_fact" as const,
    correlationId: "corr-2",
    revision: 1,
    payload: Object.freeze({ day: 3 }),
    semanticKind: "day_started",
  });
  assert.equal(playerInputFromLobbyLine(fact, 1), null);
});

test("an_empty_line_opens_no_turn", () => {
  assert.equal(playerInputFromLobbyLine(chatFact({ speaker: "Player", text: "   \n " }), 1), null);
});

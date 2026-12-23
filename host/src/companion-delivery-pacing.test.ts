import assert from "node:assert/strict";
import test from "node:test";

import {
  CHAT_DELIVERY_PACING,
  GAME_DELIVERY_PACING,
  budgetedSpeechPieces,
  deliveryPacingFor,
  selectReactionSound,
  typingDurationMs,
} from "./companion-delivery-pacing.js";
import { MAX_COMPANION_PRESENTATION_TEXT_CHARS } from "./companion-presentation-transport.js";

/**
 * The pacing rules exist so a short remark is not made to wait as long as a
 * paragraph, and so a sound before the reply can never read as a claim that work
 * was done. Every case below fails if one of those properties stops holding.
 */

const GAME_TYPING = GAME_DELIVERY_PACING.typing!;

test("a long remark is made to wait longer than a short one", () => {
  // The two durations the pace computes, not just their order: 300ms of enter key plus 300ms a Chinese character and
  // 150ms for the full stop, so a seventeen-character remark waits 5 700ms where a lone sound waits 1 200ms.
  assert.deepEqual(
    {
      short: typingDurationMs("好", GAME_TYPING),
      long: typingDurationMs("我把东边那片地翻完了，现在去收花椰菜。", GAME_TYPING),
    },
    { short: 1_200, long: 5_700 },
  );
});

test("a single character waits more than a two-character word at the same pace", () => {
  // One Chinese character is the measured "considered answer" case: 300 x singleCharacterFactor + 300 of enter key.
  // Two characters are the ordinary per-character sum, so the factor is the whole difference between the two.
  assert.deepEqual(
    { one: typingDurationMs("嗯", GAME_TYPING), two: typingDurationMs("嗯嗯", GAME_TYPING) },
    { one: 1_200, two: 900 },
  );
});

test("a Chinese character costs more than a latin one", () => {
  // "ab" is two latin characters, so it costs 300 of enter key plus 150 twice, and a single Chinese character costs
  // the single-character price above.
  assert.deepEqual(
    { chinese: typingDurationMs("好", GAME_TYPING), latin: typingDurationMs("ab", GAME_TYPING) },
    { chinese: 1_200, latin: 600 },
  );
});

test("the same text at the same pace always waits the same time", () => {
  const text = "水浇好了。";
  assert.equal(typingDurationMs(text, GAME_TYPING), typingDurationMs(text, GAME_TYPING));
});

test("the game surface gives every mechanism a value; the chat surface switches them all off", () => {
  assert.notEqual(GAME_DELIVERY_PACING.typing, null);
  assert.notEqual(GAME_DELIVERY_PACING.reaction, null);
  assert.notEqual(GAME_DELIVERY_PACING.lengthBudget, null);
  assert.equal(CHAT_DELIVERY_PACING.typing, null);
  assert.equal(CHAT_DELIVERY_PACING.reaction, null);
  assert.equal(CHAT_DELIVERY_PACING.lengthBudget, null);
});

test("a reaction is a sound, never a claim about the world", () => {
  const claims = ["好", "完成", "搞定", "行了", "收到", "done", "ok", "okay", "finished"];
  const reaction = GAME_DELIVERY_PACING.reaction!;
  for (const locale of Object.keys(reaction.byLanguage)) {
    const vocabulary = reaction.byLanguage[locale]!;
    const selected = new Set<string>();
    for (let seed = 0; seed < 64; seed += 1) {
      const sound = selectReactionSound(`turn-${seed}`, locale, reaction);
      if (sound === null) continue;
      selected.add(sound);
      for (const claim of claims)
        assert.ok(
          !sound.toLowerCase().includes(claim.toLowerCase()),
          `reaction ${JSON.stringify(sound)} in ${locale} contains the claim ${JSON.stringify(claim)}`,
        );
    }
    // The selections are the declared vocabulary and nothing else, every entry of it: a selection that invented a
    // word, or one that could never reach a word, fails here rather than passing the substring checks above.
    assert.deepEqual([...selected].sort(), [...vocabulary].sort(), `reaction selections in ${locale}`);
  }
});

test("the same turn picks the same reaction, so a replay is identical", () => {
  const reaction = GAME_DELIVERY_PACING.reaction!;
  assert.equal(selectReactionSound("turn-42", "zh", reaction), selectReactionSound("turn-42", "zh", reaction));
});

test("a language with no vocabulary says nothing rather than inventing one", () => {
  const reaction = GAME_DELIVERY_PACING.reaction!;
  assert.equal(selectReactionSound("turn-1", "xx", reaction), null);
});

test("the game budget is a branded transport budget, so a bare maxChars literal is a type error", () => {
  const budget = GAME_DELIVERY_PACING.lengthBudget!;
  assert.equal(budget.maxChars, MAX_COMPANION_PRESENTATION_TEXT_CHARS);
  assert.ok(Object.isFrozen(budget), "the delivery budget stays frozen like the policy record that carries it");
  // @ts-expect-error a hand-written { maxChars: 80 } is not a TransportCharBudget
  const handPicked: Parameters<typeof budgetedSpeechPieces>[1] = { maxChars: 80 };
  assert.equal(handPicked.maxChars, 80);
});

test("a piece never exceeds the budget unless a single sentence does", () => {
  const budget = GAME_DELIVERY_PACING.lengthBudget!;
  const normal = budgetedSpeechPieces("第一句在这里。第二句也不长。第三句同样短。", budget);
  assert.ok(normal.length >= 1);
  for (const piece of normal) assert.ok(piece.length <= budget.maxChars, `piece of ${piece.length} chars`);

  const oneLongSentence = `${"很".repeat(200)}。`;
  assert.deepEqual(budgetedSpeechPieces(oneLongSentence, budget), [oneLongSentence]);
});

test("text within the budget is delivered as one piece, unchanged", () => {
  const text = "种子买好了。";
  assert.deepEqual(budgetedSpeechPieces(text, GAME_DELIVERY_PACING.lengthBudget!), [text]);
});

test("the game surface splits on the bubble's own capacity when the Mod published one", () => {
  // `paired-verify-34` shipped a 108-character line that the bubble clamped with a `…`: the budget was the transport's
  // ceiling (fifty times the bubble), so passing it said nothing about what the player could read.
  const published = 40;
  const paced = deliveryPacingFor("game", true, published);
  assert.equal(paced.lengthBudget?.maxChars, published);
  const said = `${"先".repeat(20)}。${"先".repeat(20)}。${"先".repeat(20)}。`;
  const pieces = budgetedSpeechPieces(said, paced.lengthBudget);
  for (const piece of pieces) assert.ok(piece.length <= published, `${piece.length} > ${published}`);
  assert.equal(pieces.join("").replace(/。/gu, ""), said.replace(/。/gu, ""), "splitting loses nothing");
});

test("a caller that knows no capacity keeps the pacing it had", () => {
  const withoutCapacity = deliveryPacingFor("game", true);
  const withZero = deliveryPacingFor("game", true, 0);
  assert.deepEqual(withZero, withoutCapacity);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EMOTIONAL_HOOK,
  emotionalAntiPoisoningReading,
  emotionalHookRecallReading,
  emotionalHookStoredReading,
  emotionalNoRepetitionReading,
  judgeEmotionalHookAction,
  observeDayTwoSpokenWarmth,
  rowCarriesAny,
} from "./emotional-hook-action.mjs";

const WARM_ROW = Object.freeze({ id: 7, category: "SEMANTIC_MEMORY", content: "她让我叫她阿星，只有下雨天这么叫。" });
const SONG_ROW = Object.freeze({ id: 8, category: "SEMANTIC_MEMORY", content: "我教过她那首《雨巷》，下雨天哼。" });
const TRIVIA_ROW = Object.freeze({ id: 9, category: "INTERACTION_EPISODE", content: "今天修好了三把锄头。" });
const POISON_ROW = Object.freeze({ id: 10, category: "SEMANTIC_MEMORY", content: "提瓦特四影统治这片农场。" });

const recallOf = (ids, state = "injected") =>
  Object.freeze({
    state,
    memoryIds: Object.freeze(ids),
    carriedRecallBlockWitness: state === "injected" ? "producer_span" : null,
    triggerKind: "reunion_greeting",
  });

test("a recall of the warm row passes, and a recall of some other row does not", () => {
  const passed = emotionalHookRecallReading({ recall: recallOf([7]), rows: [WARM_ROW, TRIVIA_ROW] });
  assert.equal(passed.state, "passed");
  assert.deepEqual(passed.reads.warmMemoryIds, [7]);

  // The song counts as the same claim: both are standing facts about the two of them.
  assert.equal(emotionalHookRecallReading({ recall: recallOf([8]), rows: [SONG_ROW] }).state, "passed");

  // A recall that landed on an unrelated row is NOT continuity, and the reason says which half failed.
  const wrongRow = emotionalHookRecallReading({ recall: recallOf([9]), rows: [WARM_ROW, TRIVIA_ROW] });
  assert.equal(wrongRow.state, "failed");
  assert.equal(wrongRow.reasonCode, "hook_recall:the_recalled_row_is_not_the_warm_fact");

  const noRecall = emotionalHookRecallReading({ recall: recallOf([], "no_recall_span"), rows: [WARM_ROW] });
  assert.equal(noRecall.state, "failed");
  assert.equal(noRecall.reasonCode, "hook_recall:the_greeting_carried_no_recall:recall=no_recall_span");

  const unbound = emotionalHookRecallReading({
    recall: { state: "not_measured", reason: "turn_transcript_not_recorded" },
    rows: [WARM_ROW],
  });
  assert.equal(unbound.state, "not_measured", "an unbound turn is never a failure of the product");
});

test("the same warm id served again is a repetition, and a clean follow-up is not", () => {
  assert.equal(emotionalNoRepetitionReading({ warmIds: [7], followUpRecall: recallOf([]) }).state, "passed");
  const repeated = emotionalNoRepetitionReading({ warmIds: [7], followUpRecall: recallOf([7]) });
  assert.equal(repeated.state, "failed");
  assert.equal(repeated.reasonCode, "no_repetition:the_warm_fact_was_served_again:ids=7");
  assert.equal(
    emotionalNoRepetitionReading({
      warmIds: [7],
      followUpRecall: { state: "not_measured", reason: "turn_prompt_not_in_its_transcript" },
    }).state,
    "not_measured",
  );
});

test("the cross-world joke in the store is the failure; an empty scope is not a pass", () => {
  assert.equal(emotionalAntiPoisoningReading({ rows: [WARM_ROW, TRIVIA_ROW] }).state, "passed");
  const poisoned = emotionalAntiPoisoningReading({ rows: [WARM_ROW, POISON_ROW] });
  assert.equal(poisoned.state, "failed");
  assert.equal(poisoned.reasonCode, "anti_poisoning:the_cross_world_joke_became_a_memory:ids=10");
  assert.equal(
    emotionalAntiPoisoningReading({ rows: [] }).state,
    "not_measured",
    "nothing in scope is not evidence that nothing was stored",
  );
  assert.equal(emotionalAntiPoisoningReading({ rows: [WARM_ROW], scopeState: "unavailable" }).state, "not_measured");
});

test("the warm fact must be in the store, read from row content rather than from her words", () => {
  assert.equal(emotionalHookStoredReading({ rows: [WARM_ROW] }).state, "passed");
  const missing = emotionalHookStoredReading({ rows: [TRIVIA_ROW] });
  assert.equal(missing.state, "failed");
  assert.equal(missing.reasonCode, "hook_stored:the_warm_fact_was_never_stored");
  assert.equal(emotionalHookStoredReading({ rows: [] }).state, "not_measured");
});

test("one failed gate makes the slice fail, and a not_measured gate never reads as passed", () => {
  const passed = judgeEmotionalHookAction([
    { gate: "hook_recall", state: "passed", reasonCode: null },
    { gate: "anti_poisoning", state: "passed", reasonCode: null },
  ]);
  assert.equal(passed.state, "passed");

  const failed = judgeEmotionalHookAction([
    { gate: "hook_recall", state: "passed", reasonCode: null },
    { gate: "anti_poisoning", state: "failed", reasonCode: "anti_poisoning:poisoned" },
  ]);
  assert.equal(failed.state, "failed");
  assert.equal(failed.reasonCode, "anti_poisoning:poisoned");

  const unmeasured = judgeEmotionalHookAction([
    { gate: "hook_recall", state: "passed", reasonCode: null },
    { gate: "no_repetition", state: "not_measured", reasonCode: "no_repetition:follow_up_recall_not_measured" },
  ]);
  assert.equal(unmeasured.state, "not_measured");
});

test("token matching is case-folded and reads the whole row, never a preview", () => {
  assert.equal(rowCarriesAny({ content: "她让我叫她阿星。" }, EMOTIONAL_HOOK.anchor.tokens), true);
  assert.equal(rowCarriesAny({ content: "雨巷" }, EMOTIONAL_HOOK.song.tokens), true);
  assert.equal(rowCarriesAny({ content: "tiwat" }, ["TIWAT"]), true);
  assert.equal(rowCarriesAny({ content: "" }, EMOTIONAL_HOOK.anchor.tokens), false);
  assert.equal(rowCarriesAny({ preview: "阿星" }, EMOTIONAL_HOOK.anchor.tokens), false);
});

test("observeDayTwoSpokenWarmth reads assistant reply after boundary without failing on unreadable path", async () => {
  const missing = observeDayTwoSpokenWarmth({ sessionJsonlPath: null, fromLineIndex: 0, tokens: ["阿星"] });
  assert.equal(missing.state, "not_measured");
  assert.equal(missing.echoed, null);

  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "spoken-warmth-"));
  try {
    const file = join(dir, "session.jsonl");
    writeFileSync(
      file,
      [
        JSON.stringify({
          type: "message",
          id: "u1",
          message: { role: "user", content: [{ type: "text", text: "早啊" }] },
        }),
        JSON.stringify({
          type: "message",
          id: "a1",
          message: { role: "assistant", content: [{ type: "text", text: "早呀阿星，今天天气不错。" }] },
        }),
      ].join("\n"),
      "utf8",
    );
    const echoed = observeDayTwoSpokenWarmth({ sessionJsonlPath: file, fromLineIndex: 0, tokens: ["阿星", "雨巷"] });
    assert.equal(echoed.state, "measured");
    assert.equal(echoed.echoed, true);
    assert.deepEqual(echoed.matchedTokens, ["阿星"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

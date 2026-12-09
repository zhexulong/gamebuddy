import assert from "node:assert/strict";
import { test } from "node:test";

import { attributeMemoryRecallForMessage } from "./paired-memory-recall-attribution.mjs";

/**
 * A DECISION ROW IS A PRODUCER RECORD TOO, and during a run it is the one already durable: the run trace is flushed when the
 * session ends, so a probe judging a turn mid-run sees no span while the store holds the payload it wrote. MEASURED
 * `multiplayer-loop-3a817649`: the greeting turn's decision row carried `- #2 (SEMANTIC_MEMORY): 《雨巷》…`, no span existed
 * yet, and the reading said `injected` with NO ids — which the emotional slice then failed as "the recalled row is not the
 * warm fact", an accusation against a healthy product.
 */
test("an injection named only by its decision row still carries the ids it served", () => {
  const reading = attributeMemoryRecallForMessage({
    messageId: "4e09dd1d",
    spans: [],
    decisions: [
      {
        messageId: "4e09dd1d",
        decision: "hint",
        text: "\n<memory-recall>\n- #2 (SEMANTIC_MEMORY): 《雨巷》那个调子是你哼给我听、我也认下的\n</memory-recall>",
      },
    ],
    tracesExamined: 1,
    gateId: "emotional_day_two_wake",
  });
  assert.equal(reading.state, "injected");
  assert.deepEqual([...reading.memoryIds], [2]);
  assert.deepEqual([...reading.categories], ["SEMANTIC_MEMORY"]);
  assert.equal(reading.carriedRecallBlockWitness, "decision_row");
  assert.equal(reading.triggerKind, null, "a decision row names no lane, and the reading says so");
});

test("a span still wins, and the witness says which producer spoke", () => {
  const reading = attributeMemoryRecallForMessage({
    messageId: "abc",
    spans: [
      {
        mode: "reunion_greeting",
        messageId: "abc",
        fragments: 1,
        memoryIds: "1",
        categories: "SEMANTIC_MEMORY",
        entriesJson: "[]",
      },
    ],
    decisions: [{ messageId: "abc", decision: "hint", text: "- #1 (SEMANTIC_MEMORY): 阿星" }],
    tracesExamined: 1,
  });
  assert.equal(reading.state, "injected");
  assert.deepEqual([...reading.memoryIds], [1]);
  assert.equal(reading.triggerKind, "reunion_greeting");
  assert.equal(reading.carriedRecallBlockWitness, "producer_span");
});

test("a `no-hint` decision is a measured miss, not an injection", () => {
  const reading = attributeMemoryRecallForMessage({
    messageId: "abc",
    spans: [],
    decisions: [{ messageId: "abc", decision: "no-hint", reason: "below-threshold" }],
    tracesExamined: 1,
  });
  assert.equal(reading.state, "no_recall_span");
  assert.equal(reading.reason, "below-threshold");
  assert.deepEqual([...reading.memoryIds], []);
});

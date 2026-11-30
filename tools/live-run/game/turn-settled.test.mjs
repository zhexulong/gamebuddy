import assert from "node:assert/strict";
import test from "node:test";

import { describeTurnSettled } from "./turn-settled.mjs";

test("an answered turn reports the window it opened and the latency it took", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    prompt: "先弄草还是先搬石头",
    dispatchedAtMs: 1_000,
    reply: { arrived: true, questionDeliveredAtMs: 4_000, answerPresentedAtMs: 77_000, text: "先割草" },
  });
  assert.equal(turn.answered, true);
  assert.equal(turn.latencyMs, 76_000, "the latency is answer-presented minus dispatch");
  assert.equal(turn.questionDeliveredAtMs, 4_000, "the line's own arrival is published beside it");
  assert.equal(turn.answerPresentedAtMs, 77_000);
  assert.equal(turn.code, null);
});

test("an unanswered turn is the named silence, not a missing reading", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    dispatchedAtMs: 1_000,
    reply: { arrived: false, reasonCode: "companion_never_answered:150000" },
    timeoutMs: 150_000,
  });
  assert.equal(turn.answered, false);
  assert.equal(turn.code, "companion_never_answered:150000");
  assert.equal(turn.latencyMs, null, "a window that closed unanswered has no latency to report");
});

test("silence without a named reason still carries the timeout it waited", () => {
  const turn = describeTurnSettled({ gateId: "g", dispatchedAtMs: 5, reply: null, timeoutMs: 1_500 });
  assert.equal(turn.code, "companion_never_answered:1500");
});

test("a turn with no dispatch clock reports no latency rather than a negative number", () => {
  const turn = describeTurnSettled({
    gateId: "g",
    reply: { arrived: true, answerPresentedAtMs: 9_000 },
  });
  assert.equal(turn.answered, true);
  assert.equal(turn.latencyMs, null);
});

// MEASURED 2026-11-30 (\`paired-verify-50\`). One field carried two clocks: the latency read question-delivered
// minus dispatch (12.245 s) while the same answer's presentation record sat 20.695 s from dispatch. A reader who
// wants "how long did she take" must be given the presentation clock, and the two must not be able to hide in one
// field again.
test("the answer clock, not the question clock, is what the latency measures", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    dispatchedAtMs: 1_000,
    reply: { arrived: true, questionDeliveredAtMs: 13_245, answerPresentedAtMs: 21_695 },
  });
  assert.equal(turn.latencyMs, 20_695, "dispatch -> answer presented");
  assert.notEqual(turn.latencyMs, 12_245, "the question's arrival is not the answer's latency");
  assert.equal(turn.questionDeliveredAtMs, 13_245);
});

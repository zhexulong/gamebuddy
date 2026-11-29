import assert from "node:assert/strict";
import test from "node:test";

import { describeTurnSettled } from "./turn-settled.mjs";

test("an answered turn reports the window it opened and the latency it took", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    prompt: "先弄草还是先搬石头",
    dispatchedAtMs: 1_000,
    reply: { arrived: true, deliveredAtMs: 77_000, text: "先割草" },
  });
  assert.equal(turn.answered, true);
  assert.equal(turn.latencyMs, 76_000);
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
    reply: { arrived: true, deliveredAtMs: 9_000 },
  });
  assert.equal(turn.answered, true);
  assert.equal(turn.latencyMs, null);
});

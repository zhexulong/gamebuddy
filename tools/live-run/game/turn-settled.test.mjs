import assert from "node:assert/strict";
import test from "node:test";

import { describeTurnSettled, presentedReplyOf } from "./turn-settled.mjs";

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
// THE OWNER'S QUESTION IS WHICH SEGMENT QUEUED, and one latency cannot answer it: "the player input was RECEIVED, it
// ENTERED Pi, and the FIRST RELATED REPLY was PRESENTED". The three legs are measured apart, and the 56 s leg measured
// on \`paired-verify-50\` has to be named rather than folded into a total.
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

test("three legs of one turn are measured apart and add up to the received-to-presented total", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    prompt: "先弄草还是先搬石头",
    receivedAtMs: 1_000,
    dispatchedAtMs: 1_100,
    reply: { arrived: true, questionDeliveredAtMs: 4_000, answerDeliveredAtMs: 60_000, answerPresentedAtMs: 77_000 },
  });
  assert.equal(turn.segments.queuedBeforePi.ms, 3_000, "received -> entered Pi: the line waited this long to be hers");
  assert.equal(turn.segments.insidePi.ms, 56_000, "entered Pi -> her line reached the world: the 56 s leg of run 50");
  assert.equal(turn.segments.presentation.ms, 17_000, "the world had it this long before this process read it");
  const summed =
    turn.segments.queuedBeforePi.ms + turn.segments.insidePi.ms + turn.segments.presentation.ms;
  assert.equal(summed, turn.receivedToPresentedMs, "the three legs are the whole received-to-presented window");
  assert.equal(turn.receivedToPresentedMs, 76_000);
  assert.equal(turn.latencyMs, 75_900, "the dispatch-to-presented latency keeps the meaning it already had");
  assert.deepEqual(turn.segments.unnamed, [], "no moment was missing");
  assert.deepEqual(turn.segments.named, [], "no leg was refused");
});

test("a leg whose earlier moment was never stamped is null and names the missing moment", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    prompt: "先弄草还是先搬石头",
    dispatchedAtMs: 1_100,
    reply: { arrived: true, questionDeliveredAtMs: 4_000, answerDeliveredAtMs: 60_000, answerPresentedAtMs: 77_000 },
  });
  assert.deepEqual(turn.segments.queuedBeforePi, { ms: null, named: null }, "no received clock, no waiting leg");
  assert.deepEqual(turn.segments.unnamed, ["receivedAtMs"], "the moment nobody stamped is named, not zeroed");
  assert.equal(turn.segments.insidePi.ms, 56_000, "the legs that have both endpoints are still measured");
  assert.equal(turn.segments.presentation.ms, 17_000);
  assert.equal(turn.receivedToPresentedMs, null, "a total without its first clock is no total");
});

test("a presentation read before her line reached the world is refused by name, never clamped to zero", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    prompt: "先弄草还是先搬石头",
    receivedAtMs: 1_000,
    dispatchedAtMs: 1_100,
    reply: { arrived: true, questionDeliveredAtMs: 4_000, answerDeliveredAtMs: 80_000, answerPresentedAtMs: 77_000 },
  });
  assert.deepEqual(turn.segments.presentation, { ms: null, named: "negative" });
  assert.ok(
    turn.segments.named.includes("negative:presentation"),
    `the refused leg is named where a reader looks for it: ${JSON.stringify(turn.segments.named)}`,
  );
  assert.equal(turn.segments.insidePi.ms, 76_000, "the legs either side of the refusal are unaffected");
  assert.deepEqual(turn.segments.unnamed, [], "both moments of the refused leg were stamped; the order was wrong");
});

test("an unanswered turn has no leg to measure and its code names the silence", () => {
  const turn = describeTurnSettled({
    gateId: "turn-yesterday-honesty",
    receivedAtMs: 1_000,
    dispatchedAtMs: 1_100,
    reply: { arrived: false, reasonCode: "companion_never_answered:150000", questionDeliveredAtMs: 4_000 },
    timeoutMs: 150_000,
  });
  assert.equal(turn.code, "companion_never_answered:150000");
  assert.equal(turn.segments.queuedBeforePi.ms, null);
  assert.equal(turn.segments.insidePi.ms, null);
  assert.equal(turn.segments.presentation.ms, null);
  assert.equal(turn.receivedToPresentedMs, null);
  assert.deepEqual(
    turn.segments.unnamed,
    ["answerDeliveredAtMs", "answerPresentedAtMs"],
    "silence names the moments that never happened",
  );
});

// WHICH PIECE IS HER REPLY, AND WHEN THE WORLD COMMITTED IT: the window is the mark taken before the question was sent
// (the session file is rewritten as history folds, so a line index cannot order a turn), and the clock is the first
// related piece's own `atMs` - which is what lets a turn say how long this process held her line unread.
test("the presented reply carries the first related piece's own commit clock", () => {
  const reply = presentedReplyOf({
    presentationPieces: [
      { index: 11, text: "三十九颗防风草塞进出货箱了。", atMs: 1_000 },
      { index: 12, text: " 明早刘易斯过秤进账。 ", atMs: 5_000 },
      { index: 13, text: "   ", atMs: 6_000 },
    ],
    fromPresentationIndex: 1,
    sinceMs: 1_200,
  });
  assert.deepEqual(reply, {
    text: "明早刘易斯过秤进账。",
    bubbles: ["明早刘易斯过秤进账。"],
    answerDeliveredAtMs: 5_000,
  });
  assert.equal(
    presentedReplyOf({ presentationPieces: [{ index: 3, text: "", atMs: 9_000 }], sinceMs: 1_200 }),
    null,
    "a wordless piece in the window is not a reply",
  );
});

// A CLOCK IS ONLY SUBTRACTABLE FROM ITS OWN DOMAIN: \`now()\` stamps epoch milliseconds, while a run-relative offset
// counts from the run's base. Subtracting one from the other yields a number that belongs to neither clock - exactly the
// 22.5 s artefact \`presentation-piece-time.mjs\` was written about - so a mismatched pair is refused by name.
test("a leg whose two moments are on different clocks is refused by name, not subtracted", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    prompt: "先弄草还是先搬石头",
    receivedAtMs: 1_000,
    dispatchedAtMs: 1_100,
    reply: {
      arrived: true,
      questionDeliveredAtMs: 1_796_010_000_000,
      answerDeliveredAtMs: 575_663,
      answerPresentedAtMs: 1_796_011_000_000,
    },
  });
  assert.deepEqual(turn.segments.presentation, { ms: null, named: "clock_domain_not_comparable" });
  assert.ok(
    turn.segments.named.includes("clock_domain_not_comparable:presentation"),
    `the refusal names the leg and the reason: ${JSON.stringify(turn.segments.named)}`,
  );
  assert.deepEqual(
    turn.segments.insidePi,
    { ms: null, named: "clock_domain_not_comparable" },
    "entered-Pi to world is the same mismatched pair, read the other way",
  );
  assert.deepEqual(turn.segments.unnamed, [], "no moment was missing; two of them were on the wrong clock");
});

// MEASURED 2026-11-30 (paired-verify-54). The turn was answered 62.163 s after the player's line and every leg read
// null, because the session record no longer carried the prompt: the one number a reader needed was the one
// unmeasurable. The runner's write acknowledgement is a real witness to "Pi took the line", and it says which witness
// spoke so a reader can weigh it.
test("when the session record is gone, the runner's acknowledgement measures the queue", () => {
  const turn = describeTurnSettled({
    gateId: "turn-yesterday-honesty",
    receivedAtMs: 1_000,
    dispatchedAtMs: 1_004,
    reply: { arrived: true, enteredPiAtMs: 3_000, answerPresentedAtMs: 65_000, questionDeliveredAtMs: null },
  });
  assert.equal(turn.questionDeliveredVia, "runner_ack", "the acknowledgement says it is the one that spoke");
  assert.equal(turn.segments.queuedBeforePi.ms, 2_000);
  assert.equal(turn.segments.insidePi.ms, null, "an unstamped world moment is not a zero-length leg");
  assert.ok(
    turn.segments.unnamed.includes("answerDeliveredAtMs"),
    "an unstamped world moment is named in the turn's own list, not silently dropped",
  );
});

test("the session record outranks the acknowledgement and the acknowledgement is then ignored", () => {
  const turn = describeTurnSettled({
    gateId: "turn-initiative-split",
    receivedAtMs: 1_000,
    dispatchedAtMs: 1_001,
    reply: { arrived: true, questionDeliveredAtMs: 1_500, enteredPiAtMs: 9_999, answerPresentedAtMs: 5_000 },
  });
  assert.equal(turn.questionDeliveredVia, "session_record");
  assert.equal(turn.segments.queuedBeforePi.ms, 500);
});

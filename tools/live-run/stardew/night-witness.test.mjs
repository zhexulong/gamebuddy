import assert from "node:assert/strict";
import test from "node:test";

import { sleepWitnessesFromReceipts } from "../../lib/live-run-night-witness.mjs";

test("one request that was admitted and then ended is one witness carrying both receipts", () => {
  const witnesses = sleepWitnessesFromReceipts([
    { actionId: "sleep", requestId: "sleep-1", state: "accepted" },
    { actionId: "sleep", requestId: "sleep-1", state: "succeeded", reasonCode: "sleep_crossed" },
  ]);
  assert.equal(witnesses.length, 1);
  assert.equal(witnesses[0].accepted?.state, "accepted");
  assert.equal(witnesses[0].terminal?.reasonCode, "sleep_crossed");
});

test("a request still in flight keeps a null terminal rather than being dropped", () => {
  const witnesses = sleepWitnessesFromReceipts([{ actionId: "sleep", requestId: "sleep-2", state: "accepted" }]);
  assert.equal(witnesses.length, 1);
  assert.equal(witnesses[0].terminal, null, "in_flight is a state the judgement names, not an absence to hide");
});

test("other actions and requests without an id are not witnesses", () => {
  const witnesses = sleepWitnessesFromReceipts([
    { actionId: "till_soil", requestId: "t1", state: "succeeded" },
    { actionId: "sleep", requestId: null, state: "accepted" },
    { actionId: "sleep", requestId: "sleep-3", state: "accepted" },
  ]);
  assert.deepEqual(
    witnesses.map((entry) => entry.requestId),
    ["sleep-3"],
  );
});

test("a later refusal of the same request replaces the terminal, so the last answer wins", () => {
  const witnesses = sleepWitnessesFromReceipts([
    { actionId: "sleep", requestId: "sleep-4", state: "accepted" },
    { actionId: "sleep", requestId: "sleep-4", state: "rejected", reasonCode: "not_night_yet" },
  ]);
  assert.equal(witnesses[0].terminal?.state, "rejected");
});

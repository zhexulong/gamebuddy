// red-proof: history a run whose receipts name three tools while every snapshot says one hand - measured on
//   multiplayer-loop-93c8a5dd (59 receipts, axe/pickaxe/scythe, currentTool (T)Axe@0 in all 1426 snapshots) and on
//   ae2de6d8 (86 receipts, four categories, same single hand), while 21dd6c61 published four hands and stays green
import assert from "node:assert/strict";
import test from "node:test";

import { MIN_TOOL_RECEIPTS, heldHand, heldToolVerdict } from "./check-live-run-held-tool.mjs";

/**
 * THE PROPERTY: a run that used several tools must publish more than one hand.
 *
 * Measured 2026-12-06 on `multiplayer-loop-93c8a5dd` (59 receipts naming axe/pickaxe/scythe, every snapshot saying
 * `(T)Axe@0`) and on `ae2de6d8` (86 receipts, four categories, same single hand), while `21dd6c61` — where she equipped
 * tools explicitly — published four hands and must stay green. A gate that failed everything would be useless, so the
 * passing run is part of the population.
 */

const run = (overrides) => ({
  receipts: 20,
  toolReceipts: 20,
  snapshots: 20,
  tools: ["axe", "hoe", "watering_can"],
  hands: ["(T)Axe@0"],
  ...overrides,
});

test("a run that used several tools while publishing one hand fails, naming both sides", () => {
  const verdict = heldToolVerdict(run({}));
  assert.equal(verdict.state, "failed");
  assert.match(
    verdict.reasons.join(" "),
    /one_hand_for_several_tools: used axe,hoe,watering_can · published hand \(T\)Axe@0/u,
  );
});

test("a run whose hand moved stays green", () => {
  assert.equal(heldToolVerdict(run({ hands: ["(T)Axe@0", "(T)Hoe@3"] })).state, "passed");
});

test("one tool category is not evidence of a stuck hand", () => {
  assert.equal(heldToolVerdict(run({ tools: ["axe"] })).state, "passed");
});

test("too few tool receipts is unmeasured, not a pass", () => {
  const verdict = heldToolVerdict(run({ toolReceipts: MIN_TOOL_RECEIPTS - 1 }));
  assert.equal(verdict.state, "unmeasured");
  assert.match(verdict.reasons[0], /too_few_tool_receipts/u);
});

test("an unreadable run is blocked rather than failed", () => {
  assert.equal(heldToolVerdict(null).state, "blocked");
});

test("the hand is read from the reading's own fields, and a reading without one says so", () => {
  assert.equal(heldHand({ currentTool: "(T)Axe", currentToolSlot: 0 }), "(T)Axe@0");
  assert.equal(heldHand({ currentToolSlot: 0 }), undefined);
  assert.equal(heldHand({ currentTool: "" }), undefined);
});

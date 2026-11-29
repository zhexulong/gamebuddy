import assert from "node:assert/strict";
import test from "node:test";

import { describeActionBreadthCandidate } from "./lib/action-breadth.mjs";

test("a candidate reference is the shape the baseline table holds", async () => {
  // The lane had no baseline entry and nothing recorded the numbers that would have become one: the reading stopped at
  // `not_measured:no_baseline_for_scenario` for ever (measured 2026-11-30, `paired-verify-33`). This returns the same
  // shape the table stores, so recording a reference copies a measured run instead of an author's estimate.
  const candidate = await describeActionBreadthCandidate({
    attempted: ["till_soil", "water_crop", "chop_tree", "till_soil"],
  });
  assert.equal(candidate.attempted, 3, "distinct action ids, not requests");
  assert.equal(candidate.families, Object.keys(candidate.familiesAttempted).length);
  assert.equal(
    Object.values(candidate.familiesAttempted).reduce((sum, count) => sum + count, 0),
    candidate.attempted,
    "every attempted action lands in exactly one family",
  );
});

test("an action the surface does not know lands in the unmapped family rather than vanishing", async () => {
  const candidate = await describeActionBreadthCandidate({ attempted: ["till_soil", "not_a_real_action"] });
  assert.equal(candidate.attempted, 2);
  assert.equal(
    candidate.familiesAttempted.unmapped,
    1,
    "an unknown id is counted, so the population cannot be under-reported",
  );
});

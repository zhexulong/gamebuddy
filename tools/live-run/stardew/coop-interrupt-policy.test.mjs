import assert from "node:assert/strict";
import test from "node:test";

import { coopInterruptAdmission } from "./coop-interrupt-policy.mjs";

/**
 * WHERE THE CHORE IS, NOT ONLY WHEN IT IS DUE.
 *
 * <p>
 * MEASURED `multiplayer-loop-c0483a92` day one: the 13:45 farmhouse-door interruption was admitted while she was away from the
 * farm, so the line arrived as a change of plan from nowhere. A player standing at that door can see the door and cannot see
 * her; the request therefore belongs to the place.
 * </p>
 *
 * red-proof: before this unit `coopInterruptAdmission` took no location at all, so every case here that expects
 * `coop_interrupt_skipped_elsewhere` answered `null` (admitted) - replayed by reverting `coop-interrupt-policy.mjs` to its
 * parent bytes, where the first case fails on `actual: null`.
 */
const BASE = Object.freeze({
  hhmm: 1_345,
  dayCloseHhmm: 2_300,
  activeExecution: null,
  purposeState: null,
  spokenToday: false,
});

test("a farmhouse-door chore does not call her out of town", () => {
  assert.deepEqual(
    coopInterruptAdmission({ ...BASE, location: "SeedShop", choreLocation: "Farm" }),
    { reasonCode: "coop_interrupt_skipped_elsewhere", location: "SeedShop", choreLocation: "Farm" },
    "she is in town and the door is on the farm",
  );
});

test("where she is, the existing rules decide - the location adds nothing of its own", () => {
  assert.equal(
    coopInterruptAdmission({ ...BASE, location: "Farm", choreLocation: "Farm" }),
    null,
    "same place: the clock, the plan and the once-a-day rules are the whole answer",
  );
  assert.deepEqual(
    coopInterruptAdmission({ ...BASE, location: "Farm", choreLocation: "Farm", spokenToday: true }),
    { reasonCode: "coop_interrupt_skipped_already_spoken" },
    "and the inherited rule still wins when it applies",
  );
});

test("an unread location is not evidence against admission", () => {
  assert.equal(
    coopInterruptAdmission({ ...BASE, location: null, choreLocation: "Farm" }),
    null,
    "a reading nobody took cannot delete the experiment the run was armed for",
  );
  assert.equal(
    coopInterruptAdmission({ ...BASE, location: undefined, choreLocation: undefined }),
    null,
    "neither side measured is the same answer as neither side disagreeing",
  );
});

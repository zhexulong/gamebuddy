/**
 * THE WATER REFUSAL NAMES WHAT A REFILL PUTS BACK, and a plan that fits is answered with nothing at all.
 *
 * <p>
 * POPULATION: the two shapes `multiplayer-loop-c0483a92` measured (`planned=38:held=14`, `planned=21:held=10`), the same
 * plan at the numbers that fit it (`14` against `14`), a plan that draws its own water mid-way, a charged swing, and a
 * plan whose refill comes before every watering. Each is driven through `planWaterBudget` itself, and the end-to-end half
 * of the same subject - the real compiler's answer for the same scripts - is `plan-water-budget-segments.test.ts`.
 * </p>
 *
 * <p>
 * FALSIFIER, SEEN RED ONCE: without the ceiling in the refusal, the measured shape answered
 * `plan_script_not_enough_water:planned=38:held=14` - a number she already had, and nothing about the twenty a refill
 * would give her back.
 * </p>
 */

import assert from "node:assert/strict";
import test from "node:test";

import { type PlanWaterStep, planWaterBudget } from "./extensions/stardew/tools/plan-water-budget.js";

/** `count` charge-0 waterings: each swings at power zero, which is one unit out of the can. */
function waterings(count: number): readonly PlanWaterStep[] {
  return Array.from({ length: count }, () => Object.freeze({ spends: true, units: 1 }));
}

/** A refill step: it spends nothing and restores the can to its own maximum. */
const REFILL: PlanWaterStep = Object.freeze({ spends: false, units: 0 });

test("the measured 38 waterings against a can of 14 name the twenty a refill puts back", () => {
  const reading = planWaterBudget(waterings(38), { water: 14, max: 20 });
  assert.equal(
    reading.refusal,
    "plan_script_not_enough_water:planned=38:held=14:can_max=20",
    "the refusal she reads is the segment's water and the can's ceiling, not the plan's total alone",
  );
  assert.equal(reading.planned, 38, "every watering the plan asks for, in the can's units");
  assert.equal(reading.wateringsNow, 14, "fourteen tiles' worth of water is in the can right now");
  assert.equal(reading.canMax, 20, "and a refill node restores twenty");
});

test("the measured 21 against a can of 10 answers the same way", () => {
  const reading = planWaterBudget(waterings(21), { water: 10, max: 20 });
  assert.equal(reading.refusal, "plan_script_not_enough_water:planned=21:held=10:can_max=20");
  assert.equal(reading.wateringsNow, 10, "ten now");
  assert.equal(reading.canMax, 20, "twenty after a refill");
  process.stderr.write("water-budget reading examined 2 measured refusal shapes\n");
});

test("a plan the can covers is answered with nothing, and spends nothing of its own", () => {
  const reading = planWaterBudget(waterings(14), { water: 14, max: 20 });
  assert.equal(reading.refusal, null, "fourteen waterings from a can of fourteen is executable");
  assert.equal(reading.planned, 14);
  assert.equal(reading.wateringsNow, 14, "all fourteen are waterable right now");
});

test("a refill restarts the segment, so ten then twenty is one executable plan", () => {
  const reading = planWaterBudget([...waterings(10), REFILL, ...waterings(20)], { water: 10, max: 20 });
  assert.equal(reading.refusal, null, "ten before the refill and a whole can after it is within the segments");
  assert.equal(reading.planned, 30, "and the plan's own total is thirty");
});

test("a charged swing spends what its own call names", () => {
  // ONE watering at charge 2 spends three units (`WaterLeft -= power + 1`), so a can of two cannot pay for it even
  // though it is a single step.
  const reading = planWaterBudget([Object.freeze({ spends: true, units: 3 })], { water: 2, max: 20 });
  assert.equal(reading.refusal, "plan_script_not_enough_water:planned=3:held=2:can_max=20");
  assert.equal(reading.wateringsNow, 0, "not one watering fits what the can holds");
});

test("what she can water right now stops at the plan's first refill, which is what raises it", () => {
  // The can holds five; the plan waters three, refills, then waters three more. The reading answers the three the can's
  // CURRENT water covers - the refill is what the re-plan is for, not a fact about what she holds now.
  const reading = planWaterBudget([...waterings(3), REFILL, ...waterings(3)], { water: 5, max: 20 });
  assert.equal(reading.refusal, null, "three and three both fit their own segment");
  assert.equal(reading.wateringsNow, 3, "three, before the refill");
});

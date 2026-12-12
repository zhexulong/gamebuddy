/**
 * ONE CAN'S WATER, SPENT IN PROGRAM ORDER - and, when the plan asks for more than the can holds, the one number the
 * refusal was missing: what a refill puts back.
 *
 * <p>
 * THE MEASUREMENT. `multiplayer-loop-c0483a92` answered two plans `plan_script_not_enough_water:planned=38:held=14` and
 * `plan_script_not_enough_water:planned=21:held=10`, both as whole-plan refusals after the script had run. `held` says
 * what the can had; nothing in the answer said what a refill would give her, so the only move the numbers supported was
 * re-planning the same shape against the same can. The ceiling is a fact the SAME snapshot reading already carries
 * (`wateringCanFacts[].max`), so the refusal states it: `planned=38:held=14:can_max=20` - fourteen now, and a refill node
 * restores twenty.
 * </p>
 *
 * <p>
 * THIS MODULE HOLDS NO CAPACITY OF ITS OWN. The can's `water` and `max` are the caller's reading of
 * `wateringCanFacts` for the slot the Mod selects, and a spending step's cost is the `charge + 1` the engine itself takes
 * (`WateringCan.cs:189-191`); this file simulates the plan in ORDER over those two inputs and spells the refusal. A
 * second copy of either number here would be a second authority that could disagree with the guard the Mod applies at
 * the swing.
 * </p>
 *
 * <p>
 * A PLAN THAT FITS IS UNTOUCHED. Nothing here answers unless the plan overspends a segment, so a day that never runs the
 * can dry compiles to the same bytes it did before this module existed.
 * </p>
 *
 * <p>
 * A REFILL RESTARTS THE SEGMENT, not the plan. A `refill_watering_can` step sets the can back to its maximum and begins
 * a new budget, which is why `held` is the water the failing SEGMENT had rather than the plan's total, and why moving a
 * refill earlier is a remedy the numbers support (`cadc09cb`, `plan-water-budget-segments.test.ts`).
 * </p>
 */

/**
 * The can the plan swings, as the snapshot published it.
 *
 * Both fields are read from the row of the ONE slot the Mod would select for the claim (`publishedSlotOfCategory`), which
 * is the row the Mod's own `watering_can_empty` guard compares against zero.
 */
export type WateringCanReading = Readonly<{
  /** `wateringCanFacts[].water`: what the can holds at the moment the plan is compiled. */
  water: number;
  /** `wateringCanFacts[].max`: what one `refill_watering_can` step puts back. */
  max: number;
}>;

/**
 * One step of the plan that touches the can: a watering, which spends, or the plan's own refill, which restores it.
 *
 * The two are one list because the order is the whole of the reading, and the caller is the layer that knows which
 * action spends (every action whose surface claim names the can, minus the one that fills it) and what a swing costs.
 */
export type PlanWaterStep = Readonly<{
  /** Whether this step swings the can. A `false` step is a refill and restores the can to its maximum. */
  spends: boolean;
  /** What a spending step costs in the can's own units - the `charge` it names, plus one. Ignored on a refill. */
  units: number;
}>;

/** What the plan's own watering costs, and what the can still offers. */
export type PlanWaterReading = Readonly<{
  /** Every watering in the plan, summed in the can's units. A charge-0 swing spends one. */
  planned: number;
  /**
   * How many of the plan's WATERINGS the can's current water covers, counted in program order up to the plan's first
   * refill - so a can of fourteen against a plan of thirty-eight answers fourteen.
   *
   * This is a count of waterings, not of tiles: a charged swing waters a footprint and that footprint is the step's own
   * business, not the budget's.
   */
  wateringsNow: number;
  /** The can's ceiling: what a refill puts back, which is the number `planned` has to be split across. */
  canMax: number;
  /** The refusal this plan would be answered with, or `null` when every segment fits. */
  refusal: string | null;
}>;

/** The code every water refusal carries; the segments after it are the numbers this module measured. */
export const NOT_ENOUGH_WATER = "plan_script_not_enough_water";

/**
 * Whether this plan's waterings fit the can's segments, and what it costs her when they do not.
 *
 * @param steps every step of the plan that touches the can, in the order the program runs them.
 * @param can the selected can's `water`/`max`, read by the caller from the snapshot's own facts.
 */
export function planWaterBudget(
  steps: readonly PlanWaterStep[],
  can: WateringCanReading,
): PlanWaterReading {
  const planned = steps.reduce((total, step) => total + (step.spends ? step.units : 0), 0);
  let available = can.water;
  let spent = 0;
  let wateringsNow = 0;
  let nowSpent = 0;
  let countingNow = true;
  for (const step of steps) {
    if (!step.spends) {
      available = can.max;
      spent = 0; // the refill restarts the segment's budget, not just its water
      countingNow = false;
      continue;
    }
    if (countingNow) {
      nowSpent += step.units;
      if (nowSpent > can.water) countingNow = false;
      else wateringsNow += 1;
    }
    spent += step.units;
    if (spent > available)
      return Object.freeze({
        planned,
        wateringsNow,
        canMax: can.max,
        refusal:
          `${NOT_ENOUGH_WATER}:planned=${String(planned)}:held=${String(available)}:can_max=${String(can.max)}`,
      });
  }
  return Object.freeze({ planned, wateringsNow, canMax: can.max, refusal: null });
}

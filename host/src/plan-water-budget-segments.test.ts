/**
 * THE CAN IS A BUDGET PER SEGMENT, AND A REFILL STARTS A NEW SEGMENT.
 *
 * <p>
 * `planWaterBudget` simulates the plan in PROGRAM ORDER: a `refill_watering_can` node restores the can to its maximum, and
 * everything after it spends that new budget. Measured while reading `cadc09cb` (2026-12-05): the loop reset the water
 * left and NOT the water spent, so a plan that spent ten, refilled and then spent one full can was measured as ten over
 * the maximum and refused `plan_script_not_enough_water` - a refusal of a program the Mod runs without complaint, bought
 * with a walk the plan never made.
 * </p>
 *
 * <p>
 * POPULATION: every sequence of `water_crop` and `refill_watering_can` calls whose totals straddle the can's own numbers,
 * driven through the REAL compiler (`compilePlanScript`) rather than a re-implementation of the rule. The shapes are:
 * legal two-segment passes (a segment may spend at most what the can holds after the last refill), and single overspends
 * (one segment asks for one more than its own budget, which must be refused BY THAT SEGMENT's numbers).
 * </p>
 *
 * <p>
 * FALSIFIER, SEEN RED ONCE: with `spent` left unreset - the pre-fix code - the first legal two-segment case is refused
 * `plan_script_not_enough_water:planned=50:held=40`, and this gate names the segment it happened in.
 * </p>
 *
 * <p>
 * AND THE REFUSAL STATES THE CAN'S CEILING. `multiplayer-loop-c0483a92` answered two plans
 * `plan_script_not_enough_water:planned=38:held=14` and `plan_script_not_enough_water:planned=21:held=10` - whole-plan
 * refusals whose two numbers say what she holds and nothing about what a `refill_watering_can` step would give her back.
 * The ceiling is in the same snapshot reading the budget already uses, so the refusal now carries it (`:can_max=20`), and
 * the plan that FITS is answered with the same bytes it always was: the second test below compiles one script against a
 * can that just covers it and against a can with room to spare, and holds the two answers equal.
 * </p>
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { ActionRegistration, Snapshot } from "./extensions/stardew/bridge/protocol.js";
import {
  type CompiledPlan,
  compilePlanScript,
  planActionsFromRegistrations,
} from "./extensions/stardew/tools/body-program-script.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE_PATH = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

type SurfaceAction = Readonly<{
  actionId: string;
  lifecycle: string;
  kind: string;
  argumentSchema?: Readonly<Record<string, { type: string; resolvedAtExecution?: boolean }>>;
  outputFacts?: Readonly<Record<string, string>>;
  resourceTemplate?: Readonly<{ claims: readonly Readonly<{ key: string; value: string }>[] }>;
  targetFamily?: string;
  approach?: Readonly<{ relation: string; withinTiles?: number }>;
  effects?: Readonly<{
    declared: readonly Readonly<{
      class: "moves_actor" | "requires_place" | "produces" | "consumes";
      subject: string;
      observedBy: string;
    }>[];
    none?: string;
  }>;
}>;

/**
 * THE TWO ACTIONS AS THE MOD DECLARES THEM, read from the published surface rather than written here.
 *
 * `water_crop`'s watering-can claim is what makes the budget reachable at all (`toolRequirement.declared` plus the
 * category), so a fixture that invented the registration would compile a plan this rule never sees.
 */
const SURFACE = (JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as { actions: readonly SurfaceAction[] }).actions;
const ACTIONS = planActionsFromRegistrations(
  SURFACE.filter(
    (action) =>
      action.actionId === "water_crop" || action.actionId === "refill_watering_can" || action.actionId === "equip_tool",
  ).map(
    (action): ActionRegistration =>
      Object.freeze({
        actionId: action.actionId,
        familyId: "fixture_family",
        identityVersion: 1,
        lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
        kind: action.kind as ActionRegistration["kind"],
        ...(action.argumentSchema === undefined
          ? {}
          : {
              descriptor: {
                argumentSchema: action.argumentSchema,
                outputFacts: action.outputFacts ?? {},
                ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
                ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
                ...(action.approach === undefined ? {} : { approach: action.approach }),
                ...(action.effects === undefined ? {} : { effects: action.effects }),
              },
            }),
      }),
  ),
);

/**
 * One can of `max` water holding `water`, plus `count` unwatered crops in a row, and one refill target.
 *
 * `toolSlots` is where a slot is resolved (the compiler ranks it the way the Mod's own selection does) and
 * `wateringCanFacts` is that can's `water`/`max` - the same reading the Mod's `watering_can_empty` guard compares against
 * zero.
 */
function snapshotWith(water: number, max: number, count: number): Snapshot {
  return {
    revision: 11,
    location: "Farm",
    tile: { x: 10, y: 10 },
    discoveryRadius: 6,
    stamina: 100,
    health: 100,
    actionable: true,
    exhausted: false,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: ["water_crop", "refill_watering_can"],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    toolSlots: [{ slot: 4, label: "Watering Can", category: "watering_can", upgradeLevel: 0 }],
    wateringCanFacts: [{ slot: 4, water, max }],
    cropTargets: Array.from({ length: count }, (_unused, index) => ({
      targetId: `crop_${String(60 + index)}`,
      x: 60 + index,
      y: 18,
      cropId: "spring_onion",
      displayName: "Parsnip",
    })),
    refillWateringCanTargets: [{ targetId: "refill_1", x: 60, y: 20 }],
  } as unknown as Snapshot;
}

/** `count` waterings at power zero, each naming its own crop row: one unit out of the can per tile. */
function waterings(count: number): string {
  return (
    `for (const tile of (snapshot.cropTargets ?? []).slice(0, ${String(count)})) ` +
    "builder.water_crop({ x: tile.x, y: tile.y, expectedTargetId: tile.targetId, charge: 0 });"
  );
}

/** `first` waterings, one refill, then `second` waterings - each segment's own length, never a total written by hand. */
function segments(first: number, second: number): string {
  return (
    `for (const tile of (snapshot.cropTargets ?? []).slice(0, ${String(first)})) ` +
    "builder.water_crop({ x: tile.x, y: tile.y, expectedTargetId: tile.targetId, charge: 0 });\n" +
    'builder.refill_watering_can({ x: 60, y: 20, slot: 4, expectedTargetId: "refill_1" });\n' +
    `for (const tile of (snapshot.cropTargets ?? []).slice(${String(first)}, ${String(first + second)})) ` +
    "builder.water_crop({ x: tile.x, y: tile.y, expectedTargetId: tile.targetId, charge: 0 });"
  );
}

function compile(script: string, snapshot: Snapshot): CompiledPlan {
  return compilePlanScript({ script }, { snapshot, actions: ACTIONS });
}

function refusalOf(plan: CompiledPlan): string {
  return plan.status === "refused" ? plan.reasonCode : "compiled";
}

test("a refill starts a new segment: ten waterings, a refill, then a whole can more is one executable plan", () => {
  // THE CAN HOLDS TWENTY AND STARTS WITH TEN, so neither segment alone could run the whole plan and together they can:
  // ten before the refill, twenty after it. The pre-fix code measured the second segment against `10 + 20` and refused.
  const plan = compile(segments(10, 20), snapshotWith(10, 20, 30));
  assert.equal(
    refusalOf(plan),
    "compiled",
    "ten waterings, one refill and twenty more are within what the can holds after the refill",
  );
  assert.equal(plan.status === "refused" ? -1 : plan.program.nodes.length, 31, "the refill and the thirty waterings");
});

test("a legal two-segment pass is judged per segment, not against the plan's whole total", () => {
  // The SAME two segments against the same can, with the first segment longer than what was in the can: `5` and `20` is
  // legal (5 <= 10, 20 <= 20) while `11` and `20` is not (11 > 10) - the budget is the segment's, so the pair of numbers
  // decides and the total (25, 31) says nothing.
  const legal = compile(segments(5, 20), snapshotWith(10, 20, 25));
  assert.equal(refusalOf(legal), "compiled", "5 then 20 fits the segments");
  const over = compile(segments(11, 20), snapshotWith(10, 20, 31));
  assert.equal(
    refusalOf(over),
    "plan_script_not_enough_water:planned=31:held=10:can_max=20",
    "the eleventh watering is past what the can held BEFORE the refill, and `held` names that segment's water",
  );
});

test("any single segment that overspends is refused by that segment's own numbers", () => {
  const cases = [
    {
      first: 10,
      second: 21,
      water: 10,
      max: 20,
      held: 20,
      why: "the second segment asks for one more than the refill put in",
    },
    {
      first: 10,
      second: 11,
      water: 10,
      max: 10,
      held: 10,
      why: "the second segment asks for one more than the can's own maximum",
    },
  ] as const;
  const findings: string[] = [];
  let examined = 0;
  for (const shape of cases) {
    examined += 1;
    const plan = compile(
      segments(shape.first, shape.second),
      snapshotWith(shape.water, shape.max, shape.first + shape.second),
    );
    const expected =
      `plan_script_not_enough_water:planned=${String(shape.first + shape.second)}` +
      `:held=${String(shape.held)}:can_max=${String(shape.max)}`;
    if (refusalOf(plan) !== expected) findings.push(`${shape.why}: expected ${expected}, got ${refusalOf(plan)}`);
  }
  process.stderr.write(
    `water-budget segments examined ${String(examined)} · run-away segments refused ${String(examined - findings.length)}\n`,
  );
  assert.deepEqual(findings, [], findings.join("\n"));
});

test("the measured 38 waterings against a can of 14 answer with the twenty a refill puts back", () => {
  // THE MEASURED SHAPE, verbatim: `multiplayer-loop-c0483a92` answered this plan `planned=38:held=14`. Fourteen is how
  // many waterings she can make right now and twenty is what a `refill_watering_can` step restores - neither of which she
  // could read off a refusal that stopped at `held`.
  const plan = compile(waterings(38), snapshotWith(14, 20, 38));
  assert.equal(
    refusalOf(plan),
    "plan_script_not_enough_water:planned=38:held=14:can_max=20",
    "the refusal names the segment's water AND the can's ceiling",
  );
  const second = compile(waterings(21), snapshotWith(10, 20, 21));
  assert.equal(
    refusalOf(second),
    "plan_script_not_enough_water:planned=21:held=10:can_max=20",
    "and the run's other measured refusal answers the same way",
  );
});

/**
 * A PLAN THE CAN COVERS IS ANSWERED WITH THE SAME BYTES, whatever else the can holds.
 *
 * The fix may only be visible on a day that overruns: fourteen waterings from a can of fourteen and the same script
 * against a can with room to spare must compile to ONE answer, field for field. So the two are compared as wholes - the
 * program, the account, every list - rather than by looking for a water field that does not exist yet.
 */
test("a plan that fits is untouched: the same script answers identically for any can that covers it", () => {
  const tight = compile(waterings(14), snapshotWith(14, 20, 14));
  const roomy = compile(waterings(14), snapshotWith(40, 40, 14));
  assert.equal(refusalOf(tight), "compiled", "fourteen waterings from a can of fourteen is executable");
  assert.equal(
    JSON.stringify(tight),
    JSON.stringify(roomy),
    "the answer carries nothing about the can, so a plan that fits reads exactly as it did before the ceiling segment",
  );
});

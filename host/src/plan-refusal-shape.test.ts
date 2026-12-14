/**
 * EVERY REFUSED PLAN ANSWERS THE SAME FOUR QUESTIONS: which clause refused, what it was about, what she has against what
 * was wanted, and the one repair it can name.
 *
 * <p>
 * THE MEASUREMENT THIS GATE IS WRITTEN FROM. `multiplayer-loop-460e2549`, round 30, day 1: the plan finished 58/60
 * (`till_soil` 58, `plant_seed` 58, `water_crop` 58), and BEFORE that work the day answered two refusals -
 * `plan_script_exceeds_the_seeds_held:(O)472:planned=53:held=48` and `plan_script_not_enough_water:planned=60:held=40`.
 * Both named a number and neither named a repair, so both were friction rather than information: she re-planned and got to
 * the same day without either sentence having told her anything she did not already hold.
 * </p>
 *
 * <p>
 * WHAT IS ASSERTED, and each half is a different failure. The BOUND is untouched - a plan asking for 53 seeds while holding
 * 48 is still refused, with the same `reasonCode` text, so the numbers the live run measured stay measurable. The SHAPE is
 * new: the same answer now carries `refusal`, filled from ONE declared table (`PLAN_REFUSAL_SHAPES`) that maps every code
 * the plan compiler can mint to a remedy token from one closed set. A code the table does not state is a thrown
 * `unknown_plan_refusal_code`, never an invented sentence - which is what keeps this from becoming a vocabulary of one
 * clause per code.
 * </p>
 *
 * <p>
 * FALSIFIER, SEEN RED ONCE: before this gate's subject existed, both measured refusals answered with `reasonCode` and no
 * `refusal` at all, so "what do I do about the two seeds I am short" had no answer in the tool result.
 * </p>
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { ActionRegistration, Snapshot } from "./games/stardew/bridge/protocol.js";
import {
  type CompiledPlan,
  compilePlanScript,
  planActionsFromRegistrations,
} from "./games/stardew/tools/body-program-script.js";
import {
  NO_REFUSAL_FACT,
  PLAN_REFUSAL_CODES,
  PLAN_REFUSAL_REMEDY_TOKENS,
  PLAN_REFUSAL_SHAPES,
  type PlanRefusalCode,
  planRefusalAnswer,
  planRefusalAnswerOf,
} from "./games/stardew/tools/plan-refusal-shape.js";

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

/** The actions the measured day used, as the Mod declares them - never hand-written registrations. */
const SURFACE = (JSON.parse(readFileSync(SURFACE_PATH, "utf8")) as { actions: readonly SurfaceAction[] }).actions;
const ACTIONS = planActionsFromRegistrations(
  SURFACE.filter((action) =>
    ["plant_seed", "water_crop", "refill_watering_can", "shop_purchase", "equip_tool"].includes(action.actionId),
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

const BASE_SNAPSHOT: Snapshot = {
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
  enabledActionIds: [],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
} as Snapshot;

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return { ...BASE_SNAPSHOT, ...overrides } as Snapshot;
}

function compile(script: string, overrides: Partial<Snapshot> = {}): CompiledPlan {
  return compilePlanScript({ script }, { snapshot: snapshot(overrides), actions: ACTIONS });
}

function refusalOf(plan: CompiledPlan): string {
  if (plan.status === "compiled") assert.fail("expected a refusal, received a plan that compiled every call");
  return plan.reasonCode;
}

/** The shape a refused or partial answer carries, or `null` when the compiler answered with one and lost it. */
function shapeOf(plan: CompiledPlan): unknown {
  return plan.status === "compiled" ? null : plan.refusal;
}

/** `count` plantings of the same seed across one row - round89's shape, at the round-30 counts. */
function plantings(count: number): string {
  return (
    `for (let x = 60; x < ${String(60 + count)}; x += 1) ` +
    'builder.plant_seed({ x, y: 18, expectedQualifiedItemId: "(O)472" });'
  );
}

/** `count` waterings at one power, each naming its own crop row: the round-30 water budget. */
function waterings(count: number): string {
  return (
    `for (const tile of (snapshot.cropTargets ?? []).slice(0, ${String(count)})) ` +
    "builder.water_crop({ x: tile.x, y: tile.y, expectedTargetId: tile.targetId, charge: 0 });"
  );
}

function canOf(water: number, max: number, count: number): Partial<Snapshot> {
  return {
    enabledActionIds: ["water_crop"],
    toolSlots: [{ slot: 4, label: "Watering Can", category: "watering_can", upgradeLevel: 0 }],
    wateringCanFacts: [
      { slot: 4, qualifiedItemId: "(T)WateringCan", displayName: "Watering Can", label: "Watering Can", water, max },
    ],
    cropTargets: Array.from({ length: count }, (_unused, index) => ({
      targetId: `crop_${String(60 + index)}`,
      x: 60 + index,
      y: 18,
      cropId: "spring_onion",
      displayName: "Parsnip",
    })),
  } as Partial<Snapshot>;
}

/**
 * THE TWO REFUSALS THE DAY ACTUALLY HIT, at the numbers it hit them with: 53 planned against 48 held, and 60 waterings
 * against a can of 40.
 *
 * Both keep REFUSING and keep their own `reasonCode` text - the sentence she already read is not what was wrong with it -
 * and both gain the shape: the item and the two numbers as fields, and the one action that raises what she holds.
 */
test("the two refusals the measured run hit keep refusing, and now say what she holds and what raises it", () => {
  const seeds = compile(plantings(53), {
    enabledActionIds: ["plant_seed"],
    inventoryItemFacts: [{ slot: 11, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds", stack: 48 }],
  });
  assert.equal(
    refusalOf(seeds),
    "plan_script_exceeds_the_seeds_held:(O)472:planned=53:held=48",
    "the bound is untouched: 53 plantings against 48 seeds still compiles nothing",
  );
  assert.deepEqual(shapeOf(seeds), {
    code: "plan_script_exceeds_the_seeds_held",
    subject: "(O)472",
    have: "48",
    want: "53",
    remedy: { token: "buy", data: "shop_purchase;short_by=5" },
  });

  const water = compile(waterings(60), canOf(40, 40, 60));
  assert.equal(
    refusalOf(water),
    "plan_script_not_enough_water:planned=60:held=40:can_max=40",
    "the can's bound is untouched: 60 waterings from a can of 40 still compiles nothing",
  );
  assert.deepEqual(shapeOf(water), {
    code: "plan_script_not_enough_water",
    // The can's ceiling rides in the code's own segments, which is the one bucket this renderer has for a producer
    // segment that is neither the code nor the comparison: `have`/`want` are the water she has and wants, and a
    // `refill_watering_can` step is what turns the first into the can's maximum.
    subject: "can_max=40",
    have: "40",
    want: "60",
    remedy: { token: "refill", data: "refill_watering_can;short_by=20" },
  });
});

/**
 * THE DECLARATION IS TOTAL, and every token it uses is a member of the closed set.
 *
 * The population is `PLAN_REFUSAL_CODES`, so a row added for a code nobody declared fails here, a code declared with no
 * row fails to compile at all, and a token invented at a row fails here rather than reaching a reader.
 */
test("every declared refusal code has one row, and every row's token is from the closed set", () => {
  const tokens = new Set<string>(PLAN_REFUSAL_REMEDY_TOKENS);
  const findings: string[] = [];
  for (const code of PLAN_REFUSAL_CODES) {
    const row = PLAN_REFUSAL_SHAPES[code];
    if (row === undefined) {
      findings.push(`${code}: declared with no shape`);
      continue;
    }
    if (!tokens.has(row.token)) findings.push(`${code}: token ${row.token} is not in PLAN_REFUSAL_REMEDY_TOKENS`);
    // A token with no argument is `none`, never an empty string: the reader must not read "absent" as "unset".
    const answer = planRefusalAnswerOf(code, []);
    if (answer.remedy.data.length === 0) findings.push(`${code}: remedy data is empty rather than ${NO_REFUSAL_FACT}`);
    if (answer.subject.length === 0) findings.push(`${code}: subject is empty rather than ${NO_REFUSAL_FACT}`);
    if (answer.code !== code) findings.push(`${code}: answered as ${answer.code}`);
  }
  const undeclared = Object.keys(PLAN_REFUSAL_SHAPES).filter(
    (code) => !(PLAN_REFUSAL_CODES as readonly string[]).includes(code),
  );
  for (const code of undeclared) findings.push(`${code}: a row for a code that is not declared`);
  process.stderr.write(
    `plan-refusal shape examined ${String(PLAN_REFUSAL_CODES.length)} refusal codes · declared rows ${String(
      Object.keys(PLAN_REFUSAL_SHAPES).length,
    )} · tokens ${String(PLAN_REFUSAL_REMEDY_TOKENS.length)}\n`,
  );
  assert.deepEqual(findings, [], findings.join("\n"));
});

/**
 * A CODE THE TABLE DOES NOT STATE IS THROWN, NOT NARRATED. An answer that fell back to prose here would be the
 * vocabulary-of-one-per-code this table replaced, arriving through the one door left open.
 */
test("a code the declaration does not state throws, so nothing can answer with an invented remedy", () => {
  assert.throws(
    () => planRefusalAnswer("plan_script_invented_by_a_future_call_site:planned=1:held=0"),
    /unknown_plan_refusal_code:plan_script_invented_by_a_future_call_site/u,
  );
  // AND THE DECLARED ONES RESOLVE, so the throw is a boundary rather than the only behaviour.
  const declared: PlanRefusalCode = "plan_script_exceeds_the_seeds_held";
  assert.equal(planRefusalAnswer("plan_script_exceeds_the_seeds_held").code, declared);
});

/**
 * AN IN-FLIGHT PLAN IS MEASURABLE, NOT BLIND: the answer names the programme and how many of its steps are left, so
 * "wait" is a fact a reader can check rather than a hope.
 */
test("an in-flight refusal names the programme and the steps it still has, against the zero wanted", () => {
  assert.deepEqual(planRefusalAnswer("active_plan_in_flight:plan_534:pass_stopActive_true_to_replace:remaining=37"), {
    code: "active_plan_in_flight",
    subject: "plan_534:pass_stopActive_true_to_replace",
    have: "37",
    want: "0",
    remedy: { token: "wait_for", data: "stardew_action_program_status" },
  });
});

/**
 * EVERY CODE THE COMPILER REACHES HERE IS DECLARED. The corpus is the compiler's own - each case is a script it refuses -
 * and the assertion is that the answer it produced carried a shape, which is only possible for a declared code.
 */
test("the compiler's own refusals arrive with the shape, never with the bare code alone", () => {
  const corpus: readonly Readonly<{ why: string; plan: CompiledPlan; token: string }>[] = [
    { why: "an empty script", plan: compile("   "), token: "rewrite_the_script" },
    { why: "a forbidden reference", plan: compile("process.exit(1);"), token: "rewrite_the_script" },
    {
      why: "a family no snapshot publishes",
      plan: compile("for (const t of snapshot.inventedFamily ?? []) builder.plant_seed(t);"),
      token: "observe_again",
    },
    {
      why: "an action the surface does not publish",
      plan: compile("builder.invented_action({});"),
      token: "use_a_published_action",
    },
    {
      why: "a required argument never written",
      plan: compile("builder.plant_seed({ x: 60, y: 18 });", {
        enabledActionIds: ["plant_seed"],
        inventoryItemFacts: [{ slot: 11, qualifiedItemId: "(O)472", displayName: "Parsnip Seeds", stack: 5 }],
      }),
      token: "add_argument",
    },
  ];
  const findings: string[] = [];
  let examined = 0;
  for (const entry of corpus) {
    examined += 1;
    const shape = shapeOf(entry.plan) as Readonly<{ code: string; remedy: Readonly<{ token: string }> }> | null;
    if (shape === null) {
      findings.push(`${entry.why}: refused ${refusalOf(entry.plan)} with no shape at all`);
      continue;
    }
    if (shape.remedy.token !== entry.token)
      findings.push(`${entry.why}: ${shape.code} answered ${shape.remedy.token}, declared ${entry.token}`);
  }
  process.stderr.write(`plan-refusal corpus examined ${String(examined)} refusals\n`);
  assert.deepEqual(findings, [], findings.join("\n"));
});

test("an_off_map_door_sends_her_on_the_walk_it_takes_not_back_to_the_same_read", () => {
  // MEASURED `multiplayer-loop-8cdbf1bc`: indoors, `enter_exit` to the farmhouse door at `(64,14)` answered
  // `plan_script_door_not_on_this_map` and the remedy told her to observe again - a world she had read correctly. The
  // missing step is the walk to the place the door belongs to, and that is what the shape now names.
  const answer = planRefusalAnswer("plan_script_door_not_on_this_map");
  assert.equal(answer.remedy.token, "plan_the_step_first", "the door is real; the step before it is what is missing");
  assert.equal(answer.remedy.data, "navigate_to_destination", "and the action that takes that step is named");
  assert.notEqual(answer.remedy.token, "observe_again", "re-reading cannot put her on the other map");
});

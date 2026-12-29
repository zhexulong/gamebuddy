/**
 * What every refused plan answer OWES ITS READER: the code, the subject, what she has against what was wanted, and the one
 * remedy the clause can name - in ONE shape, filled from ONE declaration.
 *
 * <p>
 * THE MEASUREMENT. `multiplayer-loop-460e2549`, round 30, day 1: the plan answered 58/60 with `till_soil` 58,
 * `plant_seed` 58 and `water_crop` 58, and before that work could start two refusals came back as
 * `plan_script_exceeds_the_seeds_held:(O)472:planned=53:held=48` and `plan_script_not_enough_water:planned=60:held=40`.
 * Both named a quantity and neither said what to do about it, so she re-planned from scratch and the two sentences bought
 * her nothing she had not already written. The numbers were there; the REPAIR was not.
 * </p>
 * <p>
 * WHY A TABLE AND NOT A SENTENCE PER CODE. Teaching the three codes that cost that day a bespoke clause each is the shape
 * this repository has deleted twice (`largest_rectangle`'s per-target prose, the per-task action list): a vocabulary of one
 * per code, drifting one call site at a time with nothing to compare them against. The answer is one declared table, keyed
 * by the closed set of codes the plan compiler can mint, where each row states a REMEDY TOKEN taken from one closed set
 * plus the argument that token needs - and no prose at all.
 * </p>
 * <p>
 * A MISSING ROW IS A COMPILE ERROR. `PLAN_REFUSAL_SHAPES` is typed `Record<PlanRefusalCode, ...>`, so a code added to
 * `PLAN_REFUSAL_CODES` without a row does not compile. `planRefusalAnswer` never falls back: a code it does not know is a
 * thrown `unknown_plan_refusal_code`, because an answer that named a remedy it invented would be the guess this table
 * exists to remove.
 * </p>
 * <p>
 * THE POPULATION IS THE COMPILER'S, MEASURED. Each code below was read off the producer that mints it
 * (`body-program-script.ts`, `-planting.ts`) or, for `active_plan_in_flight`, off the submission path in the materializer
 * that answers into the same refused plan. `plan-refusal-shape.test.ts` holds the two halves together: the declared set
 * against the codes the real compiler answers with, and the table against the declared set.
 * </p>
 * <p>
 * NOTHING HERE REFUSES AND NOTHING HERE PASSES. The shape is rendered on an answer that was already refused; the bound
 * that fired (`planSeedCounts`, `planWaterBudget`) is untouched, and a plan asking for 53 seeds while holding 48 still does
 * not compile.
 * </p>
 */

/**
 * Every code a refused plan answer can carry, in the order the table groups them.
 *
 * <p>
 * The compiler's own refusals first, then the three reading refusals, then the step-shape refusals that name a target,
 * then the two resource bounds, then the submission refusal the materializer mints. `plan_script_*` is the plan script's
 * namespace; the codes outside it (`plan_snapshot_*`, `plan_reads_*`, `plan_cap_exceeded`, `plan_resource_conflict`,
 * `active_plan_in_flight`) are minted beside the script for facts that are about the compile rather than about one call.
 * </p>
 */
export const PLAN_REFUSAL_CODES = Object.freeze([
  "plan_script_invalid",
  "plan_script_uses_forbidden",
  "plan_snapshot_unavailable",
  "plan_snapshot_missing",
  "plan_script_timeout",
  "plan_script_threw",
  "plan_script_empty_no_builder_call",
  "plan_script_empty_no_node_added",
  "plan_script_unknown_family",
  "plan_reads_an_empty_observation",
  "plan_observed_is_from_another_map",
  "plan_reads_an_observation_this_snapshot_replaced",
  "plan_script_call_cap",
  "plan_cap_exceeded",
  "plan_resource_conflict",
  "plan_script_reads_a_snapshot_the_script_changes",
  "plan_script_unknown_action",
  "plan_script_unknown_argument",
  "plan_script_missing_argument",
  "plan_script_argument_not_canonical",
  "plan_script_equip_for_selector_invalid",
  "plan_script_equip_for_action_takes_no_slot",
  "plan_script_equip_undone_by_the_step_it_precedes",
  "plan_script_tool_requirement_undeclared",
  "plan_script_tool_not_owned",
  "plan_script_tool_slot_unresolved",
  "plan_script_target_not_in_the_submitted_snapshot",
  "plan_script_target_is_ambiguous_in_the_submitted_snapshot",
  "plan_script_target_outside_the_read",
  "plan_script_reading_outside_the_submitted_snapshot",
  "plan_script_door_not_on_this_map",
  "plan_script_exit_belongs_to_another_action",
  "plan_script_wrong_clearing_action",
  "plan_script_crop_already_watered",
  "plan_script_requires_a_place_the_plan_never_reaches",
  "plan_script_orphaned_by_a_refused_predecessor",
  "plan_script_action_after_world_reset",
  "plan_script_action_after_body_yield",
  "plan_script_tile_sown_twice",
  "plan_script_item_sold_by_another_counter",
  "plan_script_exceeds_the_seeds_held",
  "plan_script_not_enough_water",
  "plan_script_unaffordable_purchase",
  "active_plan_in_flight",
] as const);

export type PlanRefusalCode = (typeof PLAN_REFUSAL_CODES)[number];

/**
 * The closed set of repairs a refusal can name.
 *
 * <p>
 * Each token is a CLASS of edit, not a sentence about one code, and several codes share one where the edit really is the
 * same: nine codes answer `observe_again`, four answer `remove_the_step`. Adding a code is a row in the table; adding a
 * genuinely new kind of repair is an entry HERE, and that is the whole of the change. A token that named one code would be
 * the prose-per-code this file exists to replace.
 * </p>
 */
export const PLAN_REFUSAL_REMEDY_TOKENS = Object.freeze([
  /** Read the world - the map, the family, the tile - again before writing the step. */
  "observe_again",
  /** The target is not in the snapshot this plan was judged against: read that family again. */
  "reobserve_the_target_family",
  /** The target lies outside what this plan read: read a smaller area that contains it. */
  "narrow_the_region",
  /** Several targets answer this call and nothing on this side knows which was meant: name one. */
  "pick_a_single_target",
  /** A required argument was not written. */
  "add_argument",
  /** An argument was written in a shape the action does not take. */
  "rewrite_the_argument",
  /** The action does not take this argument at all. */
  "omit_argument",
  /** The action id is not one this connection publishes. */
  "use_a_published_action",
  /** The action is published but cannot do this here; another one does. */
  "use_a_different_action",
  /** The step must not be in the plan at all. */
  "remove_the_step",
  /** A step the plan needs is missing, and it has to come before this one. */
  "plan_the_step_first",
  /** One program cannot be this long or hold these two steps: send it as more than one. */
  "split_the_batch",
  /** The script composed nothing; write builder calls. */
  "call_the_builder",
  /** The script itself is unusable - invalid, forbidden, thrown, or out of wall clock. */
  "rewrite_the_script",
  /** Acquire the inventory item. */
  "buy",
  /** Restore the tool's own charge. */
  "refill",
  /** Obtain the tool the action needs. */
  "obtain_the_tool",
  /** The request costs more than she holds: make it smaller. */
  "shrink_the_request",
  /** A running plan must reach its end before this one can start. */
  "wait_for",
] as const);

export type PlanRefusalRemedyToken = (typeof PLAN_REFUSAL_REMEDY_TOKENS)[number];

/** The word every absent fact is spelled with, so a reader never has to tell "absent" from "not measured". */
export const NO_REFUSAL_FACT = "none";

/**
 * Which of a code's own segments is the COMPARISON, and therefore what the answer states as `have` and `want`.
 *
 * <p>
 * Two codes in the population compare a quantity the refusal already carries as `planned=` / `held=`, and
 * `active_plan_in_flight` carries `remaining=`. Everything else refused over a name, a place or a shape rather than over a
 * number, and says so (`none`) instead of inventing a comparison. The kind is declared per code and interpreted ONCE, in
 * `planRefusalAnswer`, so no code gets its own reader.
 * </p>
 */
export type PlanRefusalComparison = "none" | "planned_vs_held" | "remaining_against_zero";

/** One code's row: the token, its argument, and which of the code's segments is the comparison. */
type PlanRefusalDeclaration = Readonly<{
  token: PlanRefusalRemedyToken;
  /**
   * The remedy's own argument - a published action id, or a tool the reader calls. Empty when the token needs none, which
   * the answer states as `none` rather than as an empty string.
   */
  data: string;
  comparison: PlanRefusalComparison;
}>;

/**
 * THE DECLARATION. One row per code in `PLAN_REFUSAL_CODES`, and the type makes a missing row a compile error.
 *
 * <p>
 * `data` names the thing the token acts on and nothing else: `shop_purchase` for seeds and `refill_watering_can` for water
 * are the published action ids the run itself uses, not a paraphrase of them. The shortfall is appended by the renderer
 * from the comparison, so the table never states a number it cannot know.
 * </p>
 */
export const PLAN_REFUSAL_SHAPES: Readonly<Record<PlanRefusalCode, PlanRefusalDeclaration>> = Object.freeze({
  plan_script_invalid: Object.freeze({ token: "rewrite_the_script", data: "", comparison: "none" }),
  plan_script_uses_forbidden: Object.freeze({ token: "rewrite_the_script", data: "", comparison: "none" }),
  plan_snapshot_unavailable: Object.freeze({ token: "observe_again", data: "stardew_observe", comparison: "none" }),
  plan_snapshot_missing: Object.freeze({ token: "observe_again", data: "stardew_observe", comparison: "none" }),
  plan_script_timeout: Object.freeze({ token: "rewrite_the_script", data: "", comparison: "none" }),
  plan_script_threw: Object.freeze({ token: "rewrite_the_script", data: "", comparison: "none" }),
  plan_script_empty_no_builder_call: Object.freeze({ token: "call_the_builder", data: "", comparison: "none" }),
  plan_script_empty_no_node_added: Object.freeze({ token: "call_the_builder", data: "", comparison: "none" }),
  plan_script_unknown_family: Object.freeze({ token: "observe_again", data: "stardew_observe", comparison: "none" }),
  plan_reads_an_empty_observation: Object.freeze({
    token: "observe_again",
    data: "stardew_observe",
    comparison: "none",
  }),
  plan_observed_is_from_another_map: Object.freeze({
    token: "observe_again",
    data: "stardew_observe",
    comparison: "none",
  }),
  plan_reads_an_observation_this_snapshot_replaced: Object.freeze({
    token: "observe_again",
    data: "stardew_observe",
    comparison: "none",
  }),
  plan_script_call_cap: Object.freeze({ token: "split_the_batch", data: "", comparison: "none" }),
  plan_cap_exceeded: Object.freeze({ token: "split_the_batch", data: "", comparison: "none" }),
  plan_resource_conflict: Object.freeze({ token: "split_the_batch", data: "", comparison: "none" }),
  plan_script_reads_a_snapshot_the_script_changes: Object.freeze({
    token: "split_the_batch",
    data: "",
    comparison: "none",
  }),
  plan_script_unknown_action: Object.freeze({ token: "use_a_published_action", data: "", comparison: "none" }),
  plan_script_unknown_argument: Object.freeze({ token: "omit_argument", data: "", comparison: "none" }),
  plan_script_missing_argument: Object.freeze({ token: "add_argument", data: "", comparison: "none" }),
  plan_script_argument_not_canonical: Object.freeze({ token: "rewrite_the_argument", data: "", comparison: "none" }),
  plan_script_equip_for_selector_invalid: Object.freeze({ token: "add_argument", data: "", comparison: "none" }),
  plan_script_equip_for_action_takes_no_slot: Object.freeze({
    token: "omit_argument",
    data: "",
    comparison: "none",
  }),
  plan_script_equip_undone_by_the_step_it_precedes: Object.freeze({
    token: "remove_the_step",
    data: "",
    comparison: "none",
  }),
  plan_script_tool_requirement_undeclared: Object.freeze({
    token: "use_a_different_action",
    data: "",
    comparison: "none",
  }),
  plan_script_tool_not_owned: Object.freeze({ token: "obtain_the_tool", data: "", comparison: "none" }),
  plan_script_tool_slot_unresolved: Object.freeze({
    token: "observe_again",
    data: "stardew_observe",
    comparison: "none",
  }),
  plan_script_target_not_in_the_submitted_snapshot: Object.freeze({
    token: "reobserve_the_target_family",
    data: "stardew_observe",
    comparison: "none",
  }),
  plan_script_target_is_ambiguous_in_the_submitted_snapshot: Object.freeze({
    token: "pick_a_single_target",
    data: "",
    comparison: "none",
  }),
  plan_script_target_outside_the_read: Object.freeze({
    token: "narrow_the_region",
    data: "stardew_observe",
    comparison: "none",
  }),
  plan_script_reading_outside_the_submitted_snapshot: Object.freeze({
    token: "narrow_the_region",
    data: "stardew_observe",
    comparison: "none",
  }),
  // A DOOR OF ANOTHER PLACE IS AN ORDERING FACT, not a reading you took wrong. `observe_again` sent her back to look at a
  // world she had already read correctly: the door is real, it is just on the map she has to walk to first. MEASURED
  // `multiplayer-loop-8cdbf1bc`: indoors, she sent `enter_exit` to the farmhouse door at `(64,14)` and was told to observe
  // again, which tells her nothing about the walk that is missing.
  plan_script_door_not_on_this_map: Object.freeze({
    token: "plan_the_step_first",
    data: "navigate_to_destination",
    comparison: "none",
  }),
  plan_script_exit_belongs_to_another_action: Object.freeze({
    token: "use_a_different_action",
    data: "",
    comparison: "none",
  }),
  plan_script_wrong_clearing_action: Object.freeze({
    token: "use_a_different_action",
    data: "",
    comparison: "none",
  }),
  plan_script_crop_already_watered: Object.freeze({
    token: "remove_the_step",
    data: "",
    comparison: "none",
  }),
  plan_script_requires_a_place_the_plan_never_reaches: Object.freeze({
    token: "plan_the_step_first",
    data: "",
    comparison: "none",
  }),
  plan_script_orphaned_by_a_refused_predecessor: Object.freeze({
    token: "plan_the_step_first",
    data: "",
    comparison: "none",
  }),
  plan_script_action_after_world_reset: Object.freeze({ token: "remove_the_step", data: "", comparison: "none" }),
  plan_script_action_after_body_yield: Object.freeze({
    token: "plan_the_step_first",
    data: "dismiss_modal",
    comparison: "none",
  }),
  plan_script_tile_sown_twice: Object.freeze({ token: "remove_the_step", data: "", comparison: "none" }),
  plan_script_item_sold_by_another_counter: Object.freeze({ token: "buy", data: "", comparison: "none" }),
  plan_script_exceeds_the_seeds_held: Object.freeze({
    token: "buy",
    data: "shop_purchase",
    comparison: "planned_vs_held",
  }),
  plan_script_not_enough_water: Object.freeze({
    token: "refill",
    data: "refill_watering_can",
    comparison: "planned_vs_held",
  }),
  plan_script_unaffordable_purchase: Object.freeze({ token: "shrink_the_request", data: "", comparison: "none" }),
  active_plan_in_flight: Object.freeze({
    token: "wait_for",
    data: "stardew_action_program_status",
    comparison: "remaining_against_zero",
  }),
});

/** One refusal, in the shape every refused plan answer carries it. */
export type PlanRefusalAnswer = Readonly<{
  /** The clause that refused: one closed name. */
  code: PlanRefusalCode;
  /** What the clause was about - an inventory item, an action, a tile - or `none` when it refused the script itself. */
  subject: string;
  /** What she has, as the clause measured it, or `none` when the clause compared no quantity. */
  have: string;
  /** What was wanted, or `none` for the same reason. */
  want: string;
  /** The one repair the clause can name, and the argument it takes. */
  remedy: Readonly<{ token: PlanRefusalRemedyToken; data: string }>;
}>;

/** The segment prefixes a comparison reads, so the renderer and a producer cannot spell one twice. */
const PLANNED_SEGMENT = "planned=";
const HELD_SEGMENT = "held=";
const REMAINING_SEGMENT = "remaining=";

/**
 * The answer for one code and the segments its `reasonCode` carried after the code.
 *
 * <p>
 * ONE RENDERER FOR EVERY CODE. The subject is the segments with the comparison's own fields taken out, so a clause that
 * names an item answers the item and a clause that names nothing answers `none`; the comparison fields become `have` and
 * `want`. A comparison the table does not declare is never looked for, which is why a `held=` that happens to appear in
 * an unrelated segment can never be read as a quantity this clause compared.
 * </p>
 */
export function planRefusalAnswerOf(code: PlanRefusalCode, segments: readonly string[]): PlanRefusalAnswer {
  const declaration = PLAN_REFUSAL_SHAPES[code];
  const subject: string[] = [];
  let have = NO_REFUSAL_FACT;
  let want = NO_REFUSAL_FACT;
  for (const segment of segments) {
    if (declaration.comparison === "planned_vs_held" && segment.startsWith(PLANNED_SEGMENT)) {
      want = segment.slice(PLANNED_SEGMENT.length);
      continue;
    }
    if (declaration.comparison === "planned_vs_held" && segment.startsWith(HELD_SEGMENT)) {
      have = segment.slice(HELD_SEGMENT.length);
      continue;
    }
    if (declaration.comparison === "remaining_against_zero" && segment.startsWith(REMAINING_SEGMENT)) {
      have = segment.slice(REMAINING_SEGMENT.length);
      want = "0";
      continue;
    }
    subject.push(segment);
  }
  const shortfall = shortfallOf(have, want);
  const ownerAction = subject
    .map((segment) => /^use_action=(.+)$/u.exec(segment)?.[1])
    .find((value) => value !== undefined);
  const remedyData =
    declaration.token === "use_a_different_action" && ownerAction !== undefined ? ownerAction : declaration.data;
  return Object.freeze({
    code,
    subject: subject.length === 0 ? NO_REFUSAL_FACT : subject.join(":"),
    have,
    want,
    remedy: Object.freeze({
      token: declaration.token,
      // THE SHORTFALL IS THE ONE NUMBER THE RENDERER ADDS, and only where the table declared the comparison: "buy from
      // `shop_purchase`" alone leaves her to do the subtraction that made the refusal fire.
      data:
        [remedyData, ...(shortfall === null ? [] : [`short_by=${shortfall}`])].filter(Boolean).join(";") ||
        NO_REFUSAL_FACT,
    }),
  });
}

/**
 * The answer for a `reasonCode` in its wire spelling: the code, then its segments after the first `:`.
 *
 * @throws `unknown_plan_refusal_code:<code>` - the refusal has no declared shape, and inventing one is the fallback this
 * module refuses to make. Reaching this means a producer minted a code the table does not state.
 */
export function planRefusalAnswer(reasonCode: string): PlanRefusalAnswer {
  const separator = reasonCode.indexOf(":");
  const code = separator === -1 ? reasonCode : reasonCode.slice(0, separator);
  if (!isPlanRefusalCode(code)) throw new Error(`unknown_plan_refusal_code:${code}`);
  return planRefusalAnswerOf(code, separator === -1 ? [] : reasonCode.slice(separator + 1).split(":"));
}

/** Whether a string is one of the declared codes. The one reader of the declaration for producers that hold a bare name. */
export function isPlanRefusalCode(value: string): value is PlanRefusalCode {
  return (PLAN_REFUSAL_CODES as readonly string[]).includes(value);
}

/** `want - have` when both are whole numbers and the want is the larger, so a caller never reads a negative shortfall. */
function shortfallOf(have: string, want: string): number | null {
  if (!/^\d+$/u.test(have) || !/^\d+$/u.test(want)) return null;
  const missing = Number(want) - Number(have);
  return missing > 0 ? missing : null;
}

import {
  evidenceDetailOf,
  evidenceField,
  type RefusalBlockerClass,
  type RefusalRemedy,
  type RefusalVocabulary,
} from "../../refusal-vocabulary/index.js";
import { clearingActionsOf, occupantClearingPairs } from "./stardew-occupant-clearing.js";
import { STARDEW_ACTION_TOOL_NAMES } from "./tools/action-registry.js";

/**
 * The countermeasure an Agent is told about when a Stardew action is refused.
 *
 * Why this exists: the Host used to answer a held body with `player_not_actionable` and nothing else. One
 * code covered a mounted menu, a cutscene, a faint, an eating animation and a tool swing - five states whose
 * countermeasures are completely different - so the Agent had no fact to act on and its only visible option
 * was to re-issue the same request until it gave up. The Mod now names the hold and carries the facts; this
 * module turns that into the one thing the Agent should do next, and it is a PURE function of the reason code
 * and the Mod's evidence, so the whole table is testable without a game.
 *
 * IT IS WHERE A REFUSAL'S WORDS LIVE, and that is the second half of its job. A sentence composed in the Mod
 * shipped in English inside a Chinese run, and changing one word of it was a Mod release; the Mod publishes a
 * code and its facts instead (`no_safe_clear:<occupant>:<action>`), and the sentence a reader needs - what she
 * can do about it - is composed here, next to the run's own prompt.
 *
 * <p>
 * AND ITS KEY SPACE IS THE MOD'S WHOLE DECLARED REFUSAL VOCABULARY, not one family of it. It began as the body holds,
 * because `player_not_actionable` was the code that cost a run its turn; measured `round78` (2026-11-19, read back from
 * the live-runner log this unit keeps as `REFUSED_IN_A_REAL_RUN` in its suite) the codes she ACTUALLY read were
 * `no_native_path` 8, `navigation_approach_unavailable` 6, `native_path_ended` 2, `clear_step_blocked` 1,
 * `actor_moving` 1, `warp_out_of_range` 1 and `destination_locked` 1 - and this table knew none of them, so the Game
 * floor carried a temporary second line ordering her to translate the machine's words herself. That line is gone
 * (`game-surface-prompt-floor.ts`), and what replaced it is the movement, pathing, clearing, programme and navigation
 * families below; `stardew-action-remedy.test.ts`'s `a_refusal_she_reads_is_a_sentence` holds the population to the
 * Mod's declarations rather than to this paragraph.
 * </p>
 *
 * <p>
 * ONE SENTENCE PER ANSWER, NOT PER CODE. Nine navigation terminals all mean "read the world before acting"; one sentence
 * says that once, and the code keeps its own spelling in the reference line the renderer prints beside it
 * (`fact-brief.ts`). What must not be shared is the ANSWER: two codes with different countermeasures may not read the
 * same, which is why the body holds below are each their own case.
 * </p>
 *
 * It never promises a remedy it cannot deliver: a modal the audited whitelist will not close reports that
 * honestly rather than pointing at a tool that will refuse, and every route it names is one the Game surface
 * actually hands over - a mounted tool, or a step the plan builder admits (`stardew-action-remedy.test.ts`
 * holds both directions). It named `stardew_dismiss_modal` and `stardew_answer_dialogue` until 2026-11-12;
 * both are flat per-action tools a plan surface drops, so the one sentence the Agent got after a hold pointed
 * at a tool that was not in the request at all - the same defect the Game conduct carried for body language.
 */

export type StardewActionRemedy = RefusalRemedy;

/**
 * The code a `for_each` row answers with when every published clearer of the occupant on its tile would destroy what the
 * player put there: `no_safe_clear:<occupant>:<actionThatWouldDestroyIt>`, from the Mod's own healing join.
 */
const NO_SAFE_CLEAR_PREFIX = "no_safe_clear:";

/** The code a row answers with when nothing the plan library publishes clears the occupant on its tile. */
const NO_PUBLISHED_CLEAR_PREFIX = "no_published_action_clears:";

/**
 * The refusal families this module renders, keyed by the Mod's own code, with the reason a family that names no sentence is
 * still honest to leave bare.
 *
 * EMPTY TODAY, and that is the claim: every family the Mod DECLARES as a refusal has a sentence below - the body holds, the
 * movement and pathing outcomes, the clearing family's own verdicts, the programme's, and the navigation terminals.
 * `a_refusal_she_reads_is_a_sentence` derives that population from the Mod's declarations and from the codes a real run
 * delivered, so an entry added here is a decision a reader can see and argue with, and an entry that carries no reason is
 * refused.
 */
export const MACHINE_ONLY_REFUSAL_CODES: ReadonlyMap<string, string> = Object.freeze(new Map());

/**
 * ONE ANSWER, ONE ENTRY, and the table is the table rather than a switch.
 *
 * <p>
 * The families below are the movement and pathing outcomes, where the target is, the clearing family's own verdicts, the
 * programme's, and the navigation terminals. Until 2026-11-19 none of them was here, and the codes a live run ACTUALLY
 * read arrived with their facts and no instruction - measured `round78`, read back from its live-runner log:
 * `no_native_path` 8, `navigation_approach_unavailable` 6, `native_path_ended` 2, `clear_step_blocked` 1, `actor_moving` 1,
 * `warp_out_of_range` 1, `destination_locked` 1.
 * </p>
 *
 * <p>
 * WHY IT IS A TABLE AND NOT SIXTY `case` LABELS. The measured cost of the switch shape was a cognitive complexity of 64 in
 * one function - one increment per label - for a body of code that is a lookup and nothing else
 * (`tools/check-cognitive-complexity.mjs`). A table makes the same statement as data: `codes` is the answer's population and
 * `guidance` is its sentence, so a reader can see which codes share an answer without reading a hundred lines of switch.
 * </p>
 *
 * <p>
 * ONE SENTENCE PER ANSWER, NOT PER CODE. Nine navigation terminals all mean "read the world before acting", and one
 * sentence says that once; the code keeps its own spelling in the reference line `fact-brief.ts` prints beside it. What is
 * NOT shared is the ANSWER: codes whose countermeasures differ are separate entries, which is why the body holds above
 * stayed in the switch where each one is its own case and its own test.
 * </p>
 */
/**
 * WHICH KIND OF BLOCKER one refusal is, for the layer that has to decide what the REST of a plan can still do.
 * * <p>
 * A refusal's sentence answers "what can she do about this code"; this answers "does the same thing stop the next step too".
 * They are declared on the SAME entry because they are the same family's two facts, and a code that gains a sentence without
 * gaining a class fails `a_refusal_she_reads_is_a_blocker` by name.
 * </p>
 *
 * <ul>
 *   <li>`path` - she could not get to a place the action needs: no route, no standing tile, nothing to stand on beside it,
 *     a door or warp that will not open. The target was never touched, and the next step of a plan written against that
 *     approach fails the same way.</li>
 *   <li>`precondition` - the world has not reached the state the action needs (a hold, a menu, a deadline, a stale
 *     revision, a pass that stopped). Nothing about the plan's tiles is wrong; the instant is.</li>
 *   <li>`resource` - the pack, the tool or the purse cannot supply what the step asks for.</li>
 *   <li>`local` - a permanent fact about THAT ONE TILE (its ground, its occupant, the row that is gone). It says nothing
 *     about any other tile, so it must never be read as a verdict on the rest of the plan.</li>
 * </ul>
 */
export type { RefusalBlockerClass } from "../../refusal-vocabulary/index.js";

type RefusalAnswer = Readonly<{
  /** The codes this answer is for. Several where the answer is the same, one where it is not. */
  codes: readonly string[];
  /** What kind of blocker this family is, for the caller deciding whether the rest of a plan can still run. */
  blocker: RefusalBlockerClass;
  /** The tool to call next, or null when nothing can be called and the reader must wait, read or stop. */
  action: string | null;
  /** The sentence, reading the Mod's own evidence where the evidence changes what she should do. */
  guidance: (detail: string | null) => string;
}>;

const REFUSAL_ANSWERS: readonly RefusalAnswer[] = Object.freeze([
  Object.freeze({
    codes: Object.freeze(["no_native_path"]),
    blocker: "path",
    action: "stardew_plan_work",
    guidance: (detail: string | null) => {
      // The ONE refusal whose evidence changed most (`StardewBodyController`): it names the nearest tile the flood did
      // reach (`closest=`), whether the target is walled in (`target_enclosed=`), and - when a single swing would open a
      // route - the clear step and the action that takes it (`clear_step=weed@40,9`, `clears_with=cut_weeds(...)`).
      // A sentence that said only "no route" is what sent a run to hand-plan detours with guessed coordinates.
      const closest = tileOf(evidenceField(detail, "closest"));
      const clearStep = evidenceField(detail, "clear_step");
      const clearsWith = evidenceField(detail, "clears_with");
      const enclosed = evidenceField(detail, "target_enclosed") === "true";
      // A STEP NOTHING TAKES IS NOT A STEP TO DISPATCH. Measured `59547c67` (receipt `1343299`) published the clear
      // step of one tile beside the "no action clears it" verdict about another, and the sentence below composed them
      // into "clear this weed with an action that clears no such thing" - a promise the world had already refused. The
      // family that says so is named by the evidence itself (`no_published_action_clears:` / `no_safe_clear:`), so the
      // answer is read from the words rather than from a second table here.
      const stepIsUnteakeable =
        clearsWith !== null &&
        (clearsWith.startsWith("no_published_action_clears:") || clearsWith.startsWith("no_safe_clear:"));
      const opens =
        clearStep === null || stepIsUnteakeable
          ? ""
          : `, unless you clear it first: ${clearStep}${clearsWith === null ? "" : ` with ${clearsWith}`} is one step you can dispatch with stardew_plan_work` +
            // THE WALK CAN CARRY ITS OWN CLEARANCE, and this is the sentence that says so. `move_to_tile` takes
            // `clearPathWeeds` and `maxPathClears` (`round99`'s pocket: `(42,9)` stone and `(42,11)` weeds left an
            // eighteen-tile area with no native path, and she hand-planned a detour because nothing told her the walk could
            // open it). Named only when the evidence names a blocker, so a route that is simply absent still reads as absent.
            ` - or let the walk clear it: \`move_to_tile\` with \`clearPathWeeds\` and \`maxPathClears\` opens up to that many weeds on the way`;
      // The same refusal, when what stands in the way is not something any action takes down: it names the wall and the
      // fact that no action clears it, so the only step left is a different tile.
      const wall =
        clearStep === null || !stepIsUnteakeable
          ? ""
          : ` The nearest step a swing would take is ${clearStep}, and ${clearsWith} clears it: use a tile the walk reaches instead.`;
      return (
        `Nothing walks from where she stands to the tile that request named: the map has no road to it${enclosed ? ", and the tile is walled in on every side" : ""}. ` +
        `Name a tile the walk does reach${closest === null ? " (read the world first: the world block names the nearest ones)" : ` - the nearest one this refusal measured is ${closest}`}${opens}${wall}. ` +
        `Re-issuing the same tile answers the same refusal.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["navigation_approach_unavailable"]),
    blocker: "path",
    action: "stardew_plan_work",
    guidance: (detail: string | null) => {
      const blocked = evidenceField(detail, "approach_blocked_by") ?? evidenceField(detail, "entry_blocked_by");
      return (
        `The destination is reachable but there is nowhere to stand beside the way into it${blocked === null ? "" : `: ${blocked} holds the only approach`}. ` +
        `Either clear that or name another destination, as a step of its own with stardew_plan_work; the navigation will not re-plan this leg by itself` +
        `${evidenceField(detail, "never_retry") === "true" ? ", and this request is finished either way" : ""}.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["native_path_ended"]),
    blocker: "path",
    action: null,
    // The walk STARTED and then stopped making progress (`stalled_ticks=`), which is a different fact from "no road": the
    // road exists, so the honest next step is one more attempt or a nearer tile - not a different destination.
    guidance: (detail: string | null) => {
      const stalled = evidenceField(detail, "stalled_ticks");
      const target = tileOf(evidenceField(detail, "target"));
      const stoppedBy = evidenceField(detail, "stopped_by");
      return (
        `The walk to ${target ?? "the tile that request named"} started and then stopped advancing${stalled === null ? "" : ` for ${stalled} ticks`}` +
        `${stoppedBy === null || stoppedBy === "unknown" ? "" : `, held by ${stoppedBy}`}. ` +
        `Re-issue it once, or name a tile one step closer${target === null ? "" : ` than ${target}`}: nothing in the world was changed by the attempt, so either is safe.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["clear_step_blocked"]),
    blocker: "path",
    action: "stardew_plan_work",
    guidance: (detail: string | null) => {
      const blocker = evidenceField(detail, "blocker_occupant") ?? evidenceField(detail, "clear_step");
      const clearsWith = evidenceField(detail, "clears_with");
      const remaining = evidenceField(detail, "remaining_clears");
      return (
        `She walked up to the way in and it is still blocked by ${blocker ?? "the tile the refusal names"}. ` +
        `That block is one step, not an obstruction: dispatch ${clearsWith === null ? "the clear the refusal names" : clearsWith} with stardew_plan_work` +
        `${remaining === null ? "" : ` - the pass stopped with ${remaining} clear(s) left`} - and the walk resumes from where she is standing.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["no_reachable_approach"]),
    blocker: "path",
    action: "stardew_plan_work",
    guidance: (detail: string | null) => {
      // NOWHERE TO STAND BESIDE THE TILE, and the step that opens it lives in the receipt. MEASURED
      // `multiplayer-loop-de5fe8ed` (279.69s): one stone at `(59,21)` held the tills at `(60,20)`/`(61,20)` unreachable for
      // the rest of the day, the receipt named `clear_step=stone@59,21` and `clears_with=break_rock`, and this module had
      // no sentence for the family at all - so the model got a bare code.
      const tile = tileOf(evidenceField(detail, "tile")) ?? tileOf(evidenceField(detail, "target"));
      const clearStep = evidenceField(detail, "clear_step");
      const clearsWith = evidenceField(detail, "clears_with");
      const takesAHand =
        clearsWith !== null &&
        (clearsWith.startsWith(NO_PUBLISHED_CLEAR_PREFIX) || clearsWith.startsWith(NO_SAFE_CLEAR_PREFIX));
      const about = tile === null ? "the tile that request named" : tile;
      if (clearStep === null)
        return (
          `There is nowhere to stand beside ${about}: every neighbouring tile is held or walled in, and the refusal names ` +
          `no step that would open one. Name a different tile of the same kind, or read the world again and pick one the ` +
          `world block says is standable. Re-issuing ${about} answers the same refusal.`
        );
      if (takesAHand)
        return (
          `There is nowhere to stand beside ${about}, and the step standing in the way is ${clearStep} - ${clearsWith}: ` +
          `nothing this body can dispatch takes it down, so the swing it would need is not a step she can take. Name a ` +
          `different tile of the same kind instead. Re-issuing ${about} answers the same refusal.`
        );
      return (
        `There is nowhere to stand beside ${about}: ${clearStep} holds the only free side, so the body walks up to it ` +
        `and stops. That block is ONE step of its own - dispatch ${clearsWith === null ? "the action the refusal names" : clearsWith} ` +
        `on ${clearStep} with stardew_plan_work, and the tile becomes reachable. It costs the tool and the stamina a swing ` +
        `costs, which is why the walk does not clear it by itself: \`move_to_tile\` carries \`clearPathWeeds\` for weeds only.`
      );
    },
  }),
  Object.freeze({
    // Retired at the mint site (`farmhandexecutioncontroller.movementactions.cs`: a flat expression does not need the body
    // to be still), and kept because a receipt minted before that change can still be replayed into a turn - `round78`
    // read one - and a replayed code must not be a dead end.
    codes: Object.freeze(["actor_moving"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "She was mid-step when that request arrived, which this action used to refuse. " +
      "The body settles on its own: send the request again now, and do not change its arguments - nothing was changed by the attempt.",
  }),
  Object.freeze({
    codes: Object.freeze(["warp_out_of_range", "door_out_of_range"]),
    blocker: "path",
    action: "stardew_plan_work",
    guidance: (detail: string | null) => {
      const distance = evidenceField(detail, "distance");
      const source = tileOf(evidenceField(detail, "source"));
      return (
        `She is too far from the door or warp that leads there${distance === null ? "" : ` (${distance} tiles)`}: the game only opens one when she is standing on it` +
        `${source === null ? "" : `, at ${source}`}. ` +
        `Walk to that tile as a step of its own with stardew_plan_work, then make this request again from there.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["destination_locked"]),
    blocker: "precondition",
    action: null,
    guidance: (detail: string | null) => {
      const held = evidenceField(detail, "held_by");
      const destination = evidenceField(detail, "destination");
      // A HOLD THAT OUTLIVED ITS OWN WINDOW IS NOT CLEARING BY ITSELF. MEASURED `round97` (day 6, 11:40): this sentence
      // answered a `held_by=transient_busy;transient_kind=warping;retry_window_ms=2000` hold for four minutes while the
      // engine's warp flag never came down, and "This clears by itself ... make the same request again then" was the whole
      // plan it left open. Which of the two it is, is the Mod's own verdict (`next_step=`).
      if (evidenceField(detail, "next_step") === "report_the_stalled_body") {
        const overrunMs = evidenceField(detail, "hold_overrun_ms");
        return (
          `The way to ${destination ?? "the named destination"} exists, and ${held === null ? "a hold on the body" : held} has outlived ` +
          `the window its own producer allows${overrunMs === null ? "" : ` (${overrunMs} ms past it)`}, so it is not clearing by itself any more. ` +
          `Read the world once with stardew_observe; if it still reports the body held, report the blockage instead of re-issuing the request.`
        );
      }
      return (
        `The way to ${destination ?? "the named destination"} exists and cannot be taken this instant: ${held === null ? "the game is holding the body" : `${held} holds it`}. ` +
        `This clears by itself when that hold ends, so make the same request again then; retrying now answers the same lock.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["destination_temporarily_unavailable"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The game itself says this destination is closed right now (its own accessibility check refused it), so nothing she can dispatch opens it. " +
      "Make the same request again later; if it must be sooner, name another destination.",
  }),
  Object.freeze({
    codes: Object.freeze(["target_not_addressable"]),
    blocker: "local",
    action: null,
    guidance: () =>
      "The id that request named is not in the world any more, so nothing was attempted. Read the world again and copy the id from that reading - " +
      "an id that has left the snapshot addresses nothing, and re-sending it answers the same refusal.",
  }),
  Object.freeze({
    codes: Object.freeze(["target_tile_occupied"]),
    blocker: "local",
    action: null,
    guidance: () =>
      "A person is standing on the tile, and there is no tile beside it to work from. The road exists and the body is on the end of it: " +
      "wait for them to move, or work the target from the other side rather than re-planning a route.",
  }),
  Object.freeze({
    codes: Object.freeze(["path_blocked_by_character"]),
    blocker: "path",
    action: null,
    guidance: () =>
      "A person stands in the middle of the walk, and the refusal names which one. It is not a map verdict: wait for them to move or aim at a different tile - " +
      "a detour planned around them is a guess.",
  }),
  Object.freeze({
    codes: Object.freeze(["out_of_map", "tile_outside_farm_map"]),
    blocker: "local",
    action: null,
    guidance: () =>
      "The tile that request named is not a place. Nothing can stand there and no route can end there: name a tile inside the map the world block publishes, " +
      "rather than one the arithmetic produced.",
  }),
  Object.freeze({
    codes: Object.freeze(["approach_out_of_reach"]),
    blocker: "path",
    action: "stardew_plan_work",
    guidance: () =>
      "She is not standing within the reach this action needs. Walk to a tile beside the target as a step of its own with stardew_plan_work, " +
      "then make this request again - the action does not walk for you.",
  }),
  Object.freeze({
    codes: Object.freeze(["no_reachable_approach"]),
    blocker: "path",
    action: null,
    guidance: () =>
      "There is no tile she could stand on from which this action reaches the target. Nothing about re-issuing changes that: " +
      "name a different target, or clear whatever holds the tiles beside it.",
  }),
  Object.freeze({
    codes: Object.freeze(["no_cuttable_blocker"]),
    blocker: "local",
    action: null,
    guidance: () =>
      "The way in is blocked by something none of the tools can cut. Do not swing at it: name a different target or work elsewhere, " +
      "because every clear this surface publishes refuses this block.",
  }),
  Object.freeze({
    codes: Object.freeze(["clear_blocker_gone", "clear_blocker_changed", "target_reachable_after_one_clear"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The block that step was for is no longer what the request expected - it is gone, or it changed. The path this was opening may already be open: " +
      "make the walk you wanted again, and re-observe rather than re-clearing.",
  }),
  /**
   * A TILE THE WORLD HAS MOVED PAST, in the two words the Mod's own tile-target mint answers with
   * (`integrations/stardew/farmhandexecutioncontroller.tiletargetrequest.cs:DescribeTileTargetMintRefusal`).
   *
   * <p>
   * UNCLASSIFIED UNTIL NOW, and that cost the bail-out its whole population. MEASURED
   * `multiplayer-loop-e8cadd54` (session `game-1796414877361-vlhm`, 2026-12-04/05, `trace/timeline.jsonl`): 26
   * `tile_target_absent` receipts and 2 `tile_target_changed`, in streaks of six twice (`receipts #15-#20` at
   * `t=69702..70051` and `#326-#331` at `t=1373465..1377322`), each one `state: rejected` with
   * `remedy=reobserve_the_target_family` in its own evidence - and not one of them was counted by `plan-bailout.ts`,
   * because `refusalBlockerClass` answered `null` and a null class is skipped rather than counted. They are bare literals
   * at their mint site, so `declaredReasonCodes` in `stardew-action-remedy.test.ts` never enrolled them either: no gate was
   * red, and the table simply did not know the family.
   * </p>
   *
   * <p>
   * `precondition`, NOT `local`, and the Mod's own `remedy=` field is the evidence: it names the repair at the FAMILY's
   * level (`reobserve_the_target_family`), not at the addressed tile's. A plan's steps are all written from one reading, so
   * the steps behind this refusal are aimed at an address list that has already moved - which is what `local` denies, and
   * `local` is exactly the one class the bail-out never acts on. The two codes are the same class and two different
   * answers: the Mod keeps them apart because "nothing is there" and "something else is there" send the reader to
   * different places, and its own comment records that collapsing them was tried and reverted.
   * </p>
   */
  Object.freeze({
    codes: Object.freeze(["tile_target_absent"]),
    blocker: "precondition",
    action: "stardew_observe",
    guidance: (detail: string | null) => {
      const tile = tileOf(evidenceField(detail, "named_tile"));
      return (
        `The tile this step named${tile === null ? "" : ` (${tile})`} holds nothing the action takes: the work there is ` +
        `already done, or the row was read from a world that has moved on since. Re-observe the family with stardew_observe ` +
        `and name a target from that reading - this plan's other steps came from the same older reading, so the ones the ` +
        `world has moved past will answer exactly this.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["tile_target_changed"]),
    blocker: "precondition",
    action: "stardew_observe",
    guidance: (detail: string | null) => {
      const tile = tileOf(evidenceField(detail, "named_tile"));
      const found = evidenceField(detail, "found");
      // The Mod appends `clears_with=` from the catalogue's own `Clears` declaration (`ActionsClearingOccupant`), joined with
      // `+`, and only when some action declares the occupant - so the sentence says which case the reader is in.
      const clears = evidenceField(detail, "clears_with");
      return (
        `The tile this step named${tile === null ? "" : ` (${tile})`} no longer holds what the action expected: ` +
        `${found === null ? "something else stands there now" : `it holds ${found} now`}. ` +
        (clears === null
          ? "Nothing the plan library publishes clears what is there, so that tile is finished: work a different one. "
          : `The action that owns it is ${clears} - dispatch that as a step of its own with stardew_plan_work. `) +
        `${clears === null ? "Read" : "Either way, read"} the family again with stardew_observe before acting on the next ` +
        `step: this plan's other steps came from the same older reading.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["clear_blocker_out_of_reach"]),
    blocker: "path",
    action: "stardew_plan_work",
    guidance: () =>
      "The block is real and she is not within reach of it. Walk to the tile beside it as a step of its own with stardew_plan_work, " +
      "then take the clear - a swing from here refuses again.",
  }),
  Object.freeze({
    codes: Object.freeze(["clear_stopped_before_swing"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The clear stopped before the swing landed, so nothing was destroyed and the block still stands. The refusal carries why: " +
      "send the same clear again once that condition has changed, and do not walk around it.",
  }),
  Object.freeze({
    codes: Object.freeze(["clear_already_executed"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "That clearance already ran for this request, and running it twice would destroy what the first one left. Continue with the step that came after it " +
      "instead of repeating the clear.",
  }),
  Object.freeze({
    codes: Object.freeze(["clear_executed_replan_required", "target_still_blocked_after_one_clear"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "One clear ran and the way is still blocked. The clear did its work; what is left is a decision - read the world again and plan from what is there now, " +
      "rather than repeating the same clear.",
  }),
  Object.freeze({
    codes: Object.freeze(["blocker_outside_lease", "clearance_lease_expired", "clearance_lease_invalidated"]),
    blocker: "local",
    action: null,
    guidance: () =>
      "The clearance this step belongs to no longer holds the world it was granted over - it expired, or something else changed the tile. " +
      "No swing is safe under a lease that is gone: read the world again and start a fresh clear.",
  }),
  Object.freeze({
    codes: Object.freeze(["for_each_no_rows", "for_each_pass_incomplete"]),
    blocker: "local",
    action: null,
    guidance: () =>
      "The pass had nothing to work on: the rows it addresses were not in the observation it ran against. This is an empty job, not a failure - " +
      "read the world and submit a pass over the rows that reading publishes.",
  }),
  Object.freeze({
    codes: Object.freeze(["for_each_stopped", "stopped", "step_stopped_without_reason"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The pass was stopped before it finished, and the remaining rows were not attempted. Nothing was lost and nothing is running: " +
      "re-submit the remainder over the rows that are still there.",
  }),
  Object.freeze({
    // A SWING ASKED FOR WITHOUT THE RESERVE TO MAKE IT, answered before the native call. Nothing about the tile or the
    // reach is wrong, so the plan's next step meets it again: measured `multiplayer-loop-40154cce`, eleven consecutive
    // `cut_weeds` refusals on this one code with no success between them. Declared a `resource` blocker so the bail-out
    // rule counts it, and given a sentence because the model was otherwise reading a bare code.
    codes: Object.freeze(["insufficient_stamina"]),
    blocker: "resource",
    action: null,
    guidance: () =>
      "Her stamina is spent, and the swing was refused before it landed: every further swing of this kind today will be " +
      "refused the same way, so stop planning stamina work and spend what is left of the day on work that costs none " +
      "(walking, looking, talking). The reserve comes back when she sleeps - that is the day's end, not a step in this plan.",
  }),
  Object.freeze({
    // THE RECIPE'S OWN SHORT LINES, named. The Mod's answer now carries `missing=(O)334x5/1` style lines, because
    // `ingredient_count=4` said how many lines the recipe has and never which one the bag lacked: measured
    // `multiplayer-loop-59547c67`, seven `craft_item:craft_ingredients_missing` refusals with nothing to do between them.
    codes: Object.freeze(["craft_ingredients_missing"]),
    blocker: "resource",
    action: null,
    guidance: (detail: string | null) => {
      const recipe = evidenceField(detail, "recipe");
      const missing = evidenceField(detail, "missing");
      const short =
        missing === null || missing === "none"
          ? "the recipe's lines are not all in her bag"
          : `she is short of ${missing.split(",").join(", ")} (wanted x required / held)`;
      return (
        `Nothing was consumed: the request stopped because ${short}${recipe === null ? "" : ` (recipe ${recipe})`}. ` +
        `Re-issuing the same craft answers the same refusal. Gather or buy those lines first, then submit the craft ` +
        `once - or craft something the bag already covers.`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["for_each_dispatch_refused"]),
    blocker: "local",
    action: null,
    guidance: () =>
      "The pass built its rows and the dispatch of one of them was refused, so the loop ended where that row was. The refusal beside this names the row's own reason: " +
      "fix that one condition and submit the pass again.",
  }),
  Object.freeze({
    codes: Object.freeze(["journal_open_stale_dispatch"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "An older programme's journal was still open when this one tried to start, so this one was not admitted. It is a bookkeeping hold, not a world condition: " +
      "the previous programme has to settle first, then submit this again.",
  }),
  Object.freeze({
    codes: Object.freeze(["body_program_journal_scope_contended"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "Another writer held the programme journal while this step tried to record itself, so the step did not run. Nothing was changed: " +
      "submit it again once the in-flight programme has finished.",
  }),
  Object.freeze({
    codes: Object.freeze(["model_stop_requested"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The player's own stop ended this step, and it stopped where it was asked to. Do not resume it: wait for what they say next.",
  }),
  // THE NAVIGATION TERMINALS, GROUPED BY THE ANSWER RATHER THAN BY THE CODE. `NavigationNextStep`
  // (`integrations/stardew/navigation/navigationnextstep.cs`) is the Mod's own classification of these and already publishes
  // `next_step=` / `permanent=` in the evidence; the groups below are that classification said once each.
  Object.freeze({
    codes: Object.freeze([
      "destination_access_indeterminate",
      "native_transition_uncertain",
      "navigation_warp_postcondition_mismatch",
      "navigation_warp_source_mismatch",
      // The engine moved her mid-leg: the same answer as a mismatched postcondition - nothing was measured on the arrival,
      // so re-issuing it could move her twice.
      "navigation_warp_phase_mismatch",
      "navigation_commit_exception",
      "navigation_deadline_expired_after_warp",
      "navigation_cancelled_after_warp_child",
      "navigation_invalidated_after_warp_child",
      "door_transition_not_started",
    ]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "This step could not read what the world did - a native transition may have happened and is uncorrelated. Do not re-issue it: " +
      "read the world first, and act on what it says now, because a second attempt could move her twice.",
  }),
  Object.freeze({
    codes: Object.freeze(["destination_unreachable", "path_not_found"]),
    blocker: "path",
    action: null,
    guidance: () =>
      "No route the published topology knows reaches that destination, so nothing will walk there. Pick a destination the world block lists instead of this one; " +
      "the walk itself is not what failed.",
  }),
  Object.freeze({
    codes: Object.freeze([
      "destination_selector_invalid",
      "destination_selector_ambiguous",
      "destination_selector_stale",
    ]),
    // A NAMING fact about the destination the plan wrote, not about the tiles the plan would work: the paragraph's own
    // instruction is "read the world and copy a destination from that reading", which no other step of the same plan can do.
    blocker: "path",
    action: null,
    guidance: () =>
      "The destination that request named is not one the world currently publishes - it was spelled wrongly, matches more than one, or the list changed under it. " +
      "Read the world and copy a destination from that reading.",
  }),
  Object.freeze({
    codes: Object.freeze([
      "navigation_admission_required",
      "navigation_deadline_expired",
      "invalid_deadline",
      "navigation_source_mismatch",
      "navigation_commit_revalidation_state_mismatch",
      "navigation_approach_state_revalidated_mismatch",
      "navigation_transition_revalidated_mismatch",
      "navigation_warp_unavailable",
    ]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The world no longer matched what this navigation was admitted against, so it stopped before committing, and nothing was moved. " +
      "Read the world as it is now and make the same request again from it.",
  }),
  /**
   * A MULTI-HOP LEG THAT NEVER ARMED. The terminal code says the actor did not move, but its evidence carries the
   * flood's reason: when `reason=no_native_path` names a `clear_step`, the route is not a world mismatch - one
   * clearable tile stands in its way. The old shared sentence sent the reader to re-read the world and re-issue the
   * same request, while the evidence beside it also printed the rim's `blocker_target=no_clearing_action`; measured
   * on `multiplayer-loop-manual-1797368822` Day 3, the companion read that pair as "the mine is walled off", stayed
   * on the farm, and never attempted `enter_mine`.
   */
  Object.freeze({
    codes: Object.freeze(["navigation_multi_hop_arm_failed"]),
    blocker: "path",
    action: "stardew_plan_work",
    guidance: (detail: string | null) => {
      const reason = evidenceField(detail, "reason");
      const clearStep = evidenceField(detail, "clear_step");
      const standAt = evidenceField(detail, "stand_at");
      if (reason === "no_native_path" && clearStep !== null) {
        return (
          `Nothing walks there yet because ${clearStep} stands in the way` +
          `${standAt === null ? "" : ` (stand at ${standAt})`}: clear that step first with stardew_plan_work, then ` +
          `make the same navigation request again.` +
          ` A \`move_to_tile\` walk can carry \`clearPathWeeds\` for weeds, but a swing that costs stamina must be its own plan step.`
        );
      }
      return (
        "The world no longer matched what this navigation was admitted against, so it stopped before committing, and nothing was moved. " +
        "Read the world as it is now and make the same request again from it."
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["navigation_commit_body_still_owned"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The walk reached the door and the game's own gate did not open: something still holds the body. Wait for that to clear, " +
      "then make the same request again - retrying now answers the same hold.",
  }),
  /**
   * A DOOR THE GAME'S OWN GATE SHUT, with the state the Mod now publishes beside it (`map=`, `door_tile=`, `door_at_tile=`,
   * and for a door the clock shuts `opens_at=` / `closes_at=` / `now=` - `ExecutionManager.DescribeDoorAtTile`).
   *
   * <p>
   * THIS WAS ONE SENTENCE WITH THE BODY HOLD ABOVE, and the cost was a measured minute: `round91` read eight door refusals
   * in one window - the door shut by the clock and the answer "wait for that to clear" - so the only reading it left open
   * was to ask the same door again, which it did, six times. A clock is not a hold: it has an hour, and the hour is the
   * instruction.
   * </p>
   */
  Object.freeze({
    codes: Object.freeze(["door_gate_refused"]),
    blocker: "path",
    action: null,
    guidance: (detail: string | null) => {
      const state = evidenceField(detail, "door_at_tile");
      const door = evidenceField(detail, "door_tile");
      const at = door === null ? "that door" : `the door at (${door})`;
      const opens = evidenceField(detail, "opens_at");
      const closes = evidenceField(detail, "closes_at");
      const now = evidenceField(detail, "now");
      const clock =
        state === "locked_by_hours" && opens !== null
          ? `${at} is shut by the game's own clock: it opens at ${opens}${closes === null ? "" : ` and shuts again at ${closes}`}` +
            `${now === null ? "" : `, and the clock now reads ${now}`}. Nothing she can dispatch opens it before then`
          : state === "locked_by_hours"
            ? `${at} is shut by the game's own clock, and the map does not declare its hours`
            : `The game's own gate refused ${at} - the dialogue beside this line is the game's words for why - and the tile itself is ${state ?? "declared"}`;
      return (
        `${clock}. Wait for the gate's own condition to clear, then make the same request again: the hour and the gate are ` +
        `the game's, and re-asking now answers the same refusal.${repeatedRefusalClause(detail)}`
      );
    },
  }),
  /**
   * A DOOR THAT IS NOT WHERE THE REQUEST LOOKED FOR IT. The Mod enumerates this map's exits and now publishes WHICH map that
   * list is (`map=`), the tile the request named (`door_tile=`) and whether this map declares a door on it (`door_at_tile=`).
   *
   * <p>
   * `round91` read `door_not_available ... you=7,18;nearest=28,15;distance=21` six times and the line could not say whether
   * the tile was doorless or the door was shut, so the sentence she needs - walk to the door this map DOES publish, or stop
   * asking for this tile - had to be guessed. `measured round85`'s sibling - `travel` at a tile that holds a door
   * `location.warps` never held - is the other half of the same confusion and stays a refusal for `travel`.
   * </p>
   */
  Object.freeze({
    codes: Object.freeze(["door_not_available"]),
    blocker: "path",
    action: null,
    guidance: (detail: string | null) => {
      const map = evidenceField(detail, "map");
      const door = evidenceField(detail, "door_tile");
      const where = map === null || map === "unknown" ? "the map she is on" : map;
      const named = door === null ? "the tile that request named" : `(${door})`;
      const state = evidenceField(detail, "door_at_tile");
      const nearest = evidenceField(detail, "nearest");
      const doorItDoesPublish =
        nearest === null
          ? "This map publishes no exit at all, so leaving it is not a step she can take from here"
          : `The nearest transition ${where} publishes is (${nearest}), and the list beside this line names the others`;
      return (
        (state === "declared"
          ? `${where} does declare a door at ${named}, and the engine resolves no destination from it`
          : `There is no door of ${where} on ${named}`) +
        `. ${doorItDoesPublish}: walk to one of those as a step of its own before asking for the transition, or name a ` +
        `threshold the world block lists.${repeatedRefusalClause(detail)}`
      );
    },
  }),
  Object.freeze({
    codes: Object.freeze(["target_moved_during_approach", "tool_approach_deadline_expired"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The target or its approach changed before the gesture reached it, so the body did not arrive. " +
      "Read the world as it is now and choose the target again from that reading instead of re-issuing the same approach.",
  }),
  Object.freeze({
    codes: Object.freeze(["navigation_scope_unavailable"]),
    blocker: "path",
    action: null,
    guidance: () =>
      "The session this navigation belonged to has ended, so nothing inside it can resume the walk. This request will never finish: " +
      "stop waiting on it, and plan afresh if she is still meant to go there.",
  }),
  Object.freeze({
    // The one code in these families that is NOT about the world: the Mod could not write its own receipt, so what it is
    // about to say may not reflect what happened. The honest instruction is the one it costs least to obey.
    codes: Object.freeze(["execution_receipt_persistence_failed"]),
    blocker: "precondition",
    action: null,
    guidance: () =>
      "The game could not record what this step did, so its outcome is unproven - the work may or may not have happened. " +
      "Read the world before acting again: re-issuing a step the world already took is how a tile gets worked twice.",
  }),
]);

/**
 * The answer this table owes a code, or null when the code is not one of its families.
 *
 * A table rather than cases: the population is data, and a code that appears in two entries is caught by the coverage gate's
 * count rather than by a fall-through nobody reads.
 */
function answeredRefusal(reasonCode: string, detail: string | null): StardewActionRemedy | null {
  // A FAMILY'S CODE IS ITS NAME, AND THE MOD APPENDS THE TILE AFTER A COLON. `no_reachable_approach:60:20` is the family
  // `no_reachable_approach` with the tile that answered it, and comparing the whole string meant that family never
  // matched: MEASURED `multiplayer-loop-de5fe8ed`, a stone at `(59,21)` held two tills unreachable and the code arrived
  // with no sentence at all. The tile is read out of the evidence, so the answer is the same answer for every tile.
  for (const answer of REFUSAL_ANSWERS)
    if (answer.codes.some((code) => reasonCode === code || reasonCode.startsWith(`${code}:`)))
      return { action: answer.action, guidance: answer.guidance(detail) };
  return null;
}

/** One `code:parameter` split into its parts, in the order the code carries them. */ function codeParts(
  reasonCode: string,
  prefix: string,
): readonly string[] {
  return reasonCode.slice(prefix.length).split(":");
}

/** The Mod's evidence travels as `{ detail: "key=value;..." }`. */
export { evidenceDetailOf, evidenceField } from "../../refusal-vocabulary/index.js";

/**
 * The one clause a refusal that has just come back IDENTICAL adds, from the count the Mod publishes
 * (`same_refusal_as_before=<n>`, `ExecutionManager.NoteRepeatedRefusal`): how many identical answers came before this one.
 *
 * <p>
 * MEASURED `round91`: eight door refusals in one window, `door_out_of_range` twice with the same actor and distance and
 * `door_not_available` six times, every one word for word its predecessor - and nothing in the delivery said the world had
 * not moved. The companion stood at a closed door for over a minute asking it again. The count is the fact that makes the
 * repetition visible; the sentence is the instruction that stops it.
 * </p>
 */
function repeatedRefusalClause(detail: string | null): string {
  const repeated = evidenceField(detail, "same_refusal_as_before");
  if (repeated === null || !/^\d+$/u.test(repeated)) return "";
  return (
    ` This exact answer has already come back ${repeated} time(s) with nothing in the world changing between them, so ` +
    `asking again reads the same: do something else first, or wait for the world to move.`
  );
}

/**
 * One tile out of the Mod's evidence, in the spelling the world block uses - or null when the field is not a tile.
 *
 * The refusal families carry their coordinates as `closest=34,6` / `source=9,-1` / `target=9,1`, and the sentence has to
 * print them the way `<world-state>` prints every other tile (`(34,6)`), or the reader is given two spellings of one place.
 * A field that is not a pair is NOT printed as one: `target=Railroad:29,59` and `target=stardew_native` both occur.
 */
function tileOf(value: string | null): string | null {
  if (value === null) return null;
  const pair = /^(-?\d+),(-?\d+)$/u.exec(value);
  return pair === null ? null : `(${pair[1]},${pair[2]})`;
}

/**
 * The countermeasure for a WORLD transient, from the deadline the Mod publishes rather than from a number of ours.
 *
 * A transient is a hold whose own producer ends it, and the Mod publishes both halves: what is left of the window that
 * producer is allowed (`hold_remaining_ms`), and `next_step=report_the_stalled_body` from the instant it has passed - the
 * pair a declared `body_pause` hold publishes. MEASURED `round97` (day 6 11:40): this case read
 * `transient_kind=warping;retry_window_ms=2000` for four minutes while `Game1._isWarping` never came down and the game clock
 * stood at 1140, and answered "this clears on its own ... re-issue after about 2000 ms" every time it was asked - so the one
 * caller that could have stopped kept waiting.
 */
function transientBusyGuidance(detail: string | null): StardewActionRemedy {
  const kind = evidenceField(detail, "transient_kind") ?? "a short animation";
  if (evidenceField(detail, "next_step") !== "wait_for_retry_window") {
    const overrunMs = evidenceField(detail, "hold_overrun_ms");
    return {
      action: null,
      guidance:
        `The farmhand is held by ${kind}, and that hold's own producer has not ended it inside the window it is ` +
        `allowed${overrunMs === null ? "" : ` (${overrunMs} ms past it)`}, so waiting is not a plan. ` +
        `Read the world once with stardew_observe; if it still reports the body held, report the blockage instead ` +
        `of re-issuing the request.`,
    };
  }
  const remainingMs = evidenceField(detail, "hold_remaining_ms");
  return {
    action: null,
    guidance:
      `The farmhand is briefly busy with ${kind}; this clears on its own and no tool can shorten it. ` +
      `Re-issue the SAME request ` +
      `${remainingMs === null ? "after a moment" : `in about ${remainingMs} ms, all that is left of its window`} ` +
      `rather than changing the target.`,
  };
}

/**
 * The hoe's and the body's own refusals: what stands on the tile, and whether any ground near it would take the hoe.
 *
 * <p>
 * MEASURED (`paired-verify-24`): 21 of 341 actions were refused and 19 of those were this family - `soil_not_diggable:
 * occupied:object` x5, `occupied:grass` x5, `not_map_diggable` x4, `no_standing_tile:unreachable` x4, `occupied:tree`
 * x1 - and EVERY one of them answered `null` here, so the refusal she read carried the Mod's code and its address fields
 * and no countermeasure. She re-issued four of them byte-identically, and the day's declared sixty-tile strip ended as a
 * ten-tile rectangle: the family that cost the task was the one family this table had no sentence for. The Mod had
 * already published the fact that ends the search (`diggable_tiles` / `diggable_nearest`); it reached her as an unread
 * field because nothing here printed it.
 * </p>
 * <p>
 * THE TWO ANSWERS ARE DIFFERENT QUESTIONS. `occupied:<kind>` is about the thing standing there, and whether an action
 * takes it away; the ground codes (`not_map_diggable`, `water`, `impassable`) say the tile will never admit the hoe, so
 * no amount of clearing changes it and the only move is another tile - which the Mod already named when it found one.
 * </p>
 */
const SOIL_REFUSAL_PREFIX = "soil_not_diggable:";
/** Occupants an action in the plan library takes away, so the tile becomes workable once the step is done. */
const CLEARABLE_SOIL_OCCUPANTS: ReadonlySet<string> = new Set([
  "grass",
  "weeds",
  "weed",
  "twig",
  "twigs",
  "stone",
  "rock",
  "tree",
  "stump",
  "log",
  "bush",
  "sapling",
]);

function soilRefusalGuidance(reasonCode: string, detail: string | null): StardewActionRemedy {
  const suffix = reasonCode.slice(SOIL_REFUSAL_PREFIX.length);
  const diggableTiles = evidenceField(detail, "diggable_tiles");
  const nearest = tileOf(evidenceField(detail, "diggable_nearest"));
  const radius = evidenceField(detail, "search_radius");
  const nearby =
    diggableTiles === null
      ? ""
      : diggableTiles === "0"
        ? ` The world found no farmable ground within ${radius ?? "a few"} tiles of it, so this whole patch is dead:`
        : ` The world found ${diggableTiles} farmable tile(s) nearby${nearest === null ? "" : `, the closest at ${nearest}`}:`;
  if (suffix.startsWith("occupied:")) {
    const occupant = suffix.slice("occupied:".length);
    if (CLEARABLE_SOIL_OCCUPANTS.has(occupant))
      return {
        action: "stardew_plan_work",
        guidance:
          `A ${occupant} stands on the tile the request named, and the hoe does not go through it. Clear it as ` +
          `a step of its own in the plan you submit with stardew_plan_work, then till the same tile in that plan ` +
          `rather than asking for it again.${nearby}${nearest === null ? "" : ` ${nearest} needs no clearing if you would rather move.`}`,
      };
    return {
      action: null,
      guidance:
        `A ${occupant} stands on the tile and is not something the plan library clears, so re-issuing this request ` +
        `cannot change it. Work a different tile.${nearby}${nearest === null ? "" : ` ${nearest} is the closest one the hoe would take.`}`,
    };
  }
  // The ground itself: water, a map with no `Diggable` property here, or a tile the map will not let her stand on.
  return {
    action: null,
    guidance:
      (suffix === "water"
        ? "The tile is water and no tool tills water, so this request cannot succeed however often it is sent. "
        : suffix === "impassable"
          ? "The map does not let her stand on this tile, so the hoe never reaches it. "
          : "The map's own ground here carries no `Diggable` property, so the hoe refuses it for ever whatever stands on it. ") +
      `Work a different tile instead of re-issuing this one.${nearby}${nearest === null ? "" : ` The nearest tile the hoe would take is ${nearest}; name it as the target.`}`,
  };
}

/**
 * The families whose answer is decided by their own PREFIX rather than by the whole code: the hoe's ground and the
 * body's standing tile. Called beside `answeredRefusal`, so `remedyForRefusal`'s own dispatch stays one branch long.
 */
// A SWING AT SOMETHING THE SCYTHE DOES NOT OWN. The Mod refuses before swinging and names the occupant; the answer is
// the action that owns that occupant, never another swing. Measured on `paired-verify-30`: thirty-nine swings at tiles
// holding nothing a scythe can cut, each refused as `sweep_target_not_scythe_work:none`, and each re-issued.
// AND MEASURED AGAIN on `multiplayer-loop-1d1b05d0`: `sweep_target_not_scythe_work:twig` four times in a row, every
// answer naming `remove_placed_item` and then a parenthetical list of the other clearing verbs, which a twig is not in.
// The verb is not authored here: `stardew-occupant-clearing.ts` declares which action clears which occupant and both this
// table and the plan compiler read it, and an occupant the declaration does not know is answered by the Mod's own
// `clears_with` rather than by a list of verbs.
const SWEEP_NOT_SCYTHE_PREFIX = "sweep_target_not_scythe_work:";

function prefixedRefusalFamily(reasonCode: string, detail: string | null): StardewActionRemedy | null {
  if (reasonCode.startsWith(SOIL_REFUSAL_PREFIX)) return soilRefusalGuidance(reasonCode, detail);
  if (reasonCode.startsWith(SWEEP_NOT_SCYTHE_PREFIX)) {
    const occupant = reasonCode.slice(SWEEP_NOT_SCYTHE_PREFIX.length);
    const nothing = occupant.length === 0 || occupant === "none";
    if (nothing)
      return {
        action: "stardew_plan_work",
        guidance:
          "Nothing on this tile is work for a scythe, so the swing was refused before it happened. A tile's own occupant " +
          `decides the step it admits: ${occupantClearingPairs()}. Name that step for a tile that really holds one, ` +
          "instead of swinging again: a second swing cannot change what stands there.",
      };
    const clearer = clearingActionsOf(occupant).join(",") || clearsWithOf(detail);
    return {
      action: "stardew_plan_work",
      guidance:
        `This tile holds ${occupant}, which the scythe does not clear, so the swing was refused before it happened. ` +
        (clearer.length === 0
          ? `Nothing published clears a ${occupant}, so no step can work this tile: work a different one, because ` +
            "re-sending the swing cannot change it."
          : `The action that clears a ${occupant} is ${clearer}: name that step in the plan you submit with ` +
            "stardew_plan_work instead of swinging again - the tile's occupant decides which action is admitted, and a " +
            "second swing cannot change it."),
    };
  }
  if (!reasonCode.startsWith("no_standing_tile:")) return null;
  const blocker = evidenceField(detail, "blocker_occupant");
  return {
    action: "stardew_plan_work",
    guidance:
      `There is no tile beside the target that the body can stand on${blocker === null ? "" : ` (${blocker} holds the one it found)`}, ` +
      `so the tool never reaches it however many times the request is sent. Clear or step around that blocker as a ` +
      `step of the plan you submit with stardew_plan_work, or name a target with ground beside it; re-issuing this ` +
      `request cannot change the answer.`,
  };
}

/**
 * The clearer the Mod's own answer named, or an empty string when it named none.
 *
 * READ AFTER THE DECLARATION and not before it: an occupant this side has a row for is answered from the one declaration
 * the plan compiler also reads, so the two readers cannot say different things about a twig. This is what answers an
 * occupant the declaration has no row for - a clearer the Mod adds before this side learns it still reaches the reader by
 * name. `clears_with` carries `no_published_action_clears:<occupant>` when the catalogue has no answer, which is an empty
 * list and not a replacement name.
 */
function clearsWithOf(detail: string | null): string {
  const clears = evidenceField(detail, "clears_with");
  if (clears === null) return "";
  return clears.startsWith(NO_PUBLISHED_CLEAR_PREFIX) ? "" : clears;
}

/**
 * The countermeasure for a refusal, or null when this reason code is not one this module knows.
 *
 * Returning null matters: a remedy attached to a code it does not understand would tell the Agent to close a
 * dialogue that is not open.
 */
export function remedyForRefusal(reasonCode: string | null, detail: string | null): StardewActionRemedy | null {
  const answered = reasonCode === null ? null : answeredRefusal(reasonCode, detail);
  if (answered !== null) return answered;
  const prefixed = reasonCode === null ? null : prefixedRefusalFamily(reasonCode, detail);
  if (prefixed !== null) return prefixed;
  switch (reasonCode) {
    case "actor_held_by_modal": {
      const modalType = evidenceField(detail, "modal_type") ?? "a menu";
      const isQuestion = evidenceField(detail, "is_question");
      if (isQuestion === "true")
        return {
          action: "stardew_plan_work",
          guidance:
            `The farmhand cannot act because a ${modalType} is waiting for an answer. Answering it is an ` +
            `action in the plan you submit with stardew_plan_work: submit 'answer_dialogue' with the responseKey ` +
            `you want, then re-issue the same request.`,
        };
      if (isQuestion === "false")
        return {
          action: "stardew_plan_work",
          guidance:
            `The farmhand cannot act because a ${modalType} is on screen. Closing it is an action in the ` +
            `plan you submit with stardew_plan_work: submit 'dismiss_modal', then re-issue the same request with ` +
            `the same target.`,
        };
      // No answer state was readable, which is the case for an operation menu rather than a dialogue. Say
      // what will actually happen instead of promising a close that the whitelist may refuse.
      return {
        action: "stardew_plan_work",
        guidance:
          `The farmhand cannot act because a ${modalType} is on screen. Dismissing it is an action in the ` +
          `plan you submit with stardew_plan_work: submit 'dismiss_modal'; it refuses menus it is not allowed to ` +
          `close, and if it refuses, report the blockage instead of retrying the original request.`,
      };
    }
    case "transient_busy":
      return transientBusyGuidance(detail);
    // The cutscene hold. The evidence decides whether there is anything to ACT ON, because a cutscene is not one
    // state: two modal-family handlers act on its own dialogue box (`dismiss_modal` closes it and the native close
    // advances the event; `answer_dialogue` answers a question raised inside it), and with no box on screen no action
    // at all can move the scene along. One sentence covered both, so a run that met a box it could have advanced read
    // "no action can run" and retried until it gave up - measured: four retries over twenty minutes, then
    // "Persistent cutscene ... I just wait."
    // CODES THE MOD DECLARES THAT HAD NO SENTENCE. Each of these reached the Agent as a bare token. Some are also
    // rendered by the body-hold or journal path; a sentence here is that floor, not a second authority on the fact.
    case "native_body_timer":
      return {
        action: "stardew_observe",
        guidance:
          "The body is still finishing a native timer (a tool swing or an action animation). Observe once more " +
          "instead of re-sending the request; the timer ends on a game frame, not on a retry.",
      };
    case "native_world_transient":
      return {
        action: "stardew_observe",
        guidance:
          "The world was mid-update when this request arrived, so it was refused before anything happened. " +
          "Observe again and send against the fresh revision rather than repeating the same request.",
      };
    case "navigation_warp_arrived_on_another_map":
      return {
        action: "stardew_read_scene",
        guidance:
          "The walk ended on a different map than the one the destination was named in (a warp fired on the way). " +
          "Read the scene to learn where she stands now, then plan from there instead of re-sending the walk.",
      };
    case "navigation_warp_not_local_player":
      return {
        action: "stardew_plan_work",
        guidance:
          "A warp fired but it moved another player, not her, so her body never travelled. Name a destination she " +
          "can walk to on this map in the plan; the same walk request cannot move her.",
      };
    case "not_home":
      return {
        action: "stardew_plan_work",
        guidance:
          "This action only runs at home and she is elsewhere. Walk home first, or choose the action that does this " +
          "from where she stands; repeating it here cannot change where she is.",
      };
    case "program_stopped_with_unknown_dispatch":
      return {
        action: "stardew_observe",
        guidance:
          "A program stopped while it still had a dispatch whose native outcome was never read. Read the program " +
          "status before submitting anything new: the action may already have happened, and sending it again would " +
          "repeat an unknown side effect.",
      };
    case "target_off_map":
      return {
        action: "stardew_plan_work",
        guidance:
          "The named target stands on a map she is not in, so the request can never be admitted from here. Name a " +
          "target on the current map, or travel there first.",
      };
    case "undeclared_native_writer":
      return {
        action: "stardew_observe",
        guidance:
          "Nothing this session published writes to that target, so the action was refused before dispatch. Observe " +
          "and pick a target the world actually offered; the same request has no writer to land on.",
      };

    case "bomb_no_escape_path":
      return {
        action: "stardew_plan_work",
        guidance:
          "The bomb was not lit: no reachable tile outside its blast square exists from where the farmhand stands. " +
          "Move to open ground (or use a smaller explosive), then re-issue the placement; the bomb is still in the pack.",
      };
    case "cutscene_active": {
      const dialogueBox = evidenceField(detail, "dialogue_box");
      const isQuestion = evidenceField(detail, "is_question");
      if (dialogueBox === "true" && isQuestion === "true")
        return {
          action: "stardew_plan_work",
          guidance:
            "A cutscene is holding the farmhand and its dialogue is waiting for an answer. Answering it is an " +
            `action in the plan you submit with stardew_plan_work: submit 'answer_dialogue' with the responseKey the ` +
            "box offers - and if you do not have the keys, submit 'dismiss_modal' once: it refuses a question box " +
            "and that refusal lists the keys and the question.",
        };
      if (dialogueBox === "true")
        return {
          action: "stardew_plan_work",
          guidance:
            "A cutscene is holding the farmhand and its dialogue box is on screen. Advancing it is an action in " +
            `the plan you submit with stardew_plan_work: submit 'dismiss_modal'; if the box is asking a question that ` +
            "step is refused with the offered response keys, which is what 'answer_dialogue' needs.",
        };
      const eventMenu = evidenceField(detail, "modal_type");
      if (eventMenu !== null)
        return {
          action: "stardew_plan_work",
          guidance:
            `A cutscene is holding the farmhand and its ${eventMenu} screen is up. Advancing it is an action in ` +
            "the plan you submit with stardew_plan_work: submit 'dismiss_modal' once; its close advances the event.",
        };
      return {
        action: null,
        guidance:
          "A cutscene currently holds the farmhand, so no action can run. Do not issue actions until the " +
          "scene ends: it advances on its own, and the request can be re-issued once it does.",
      };
    }
    // The modal family was admitted into the cutscene and found nothing to act on: the event is running with no
    // dialogue box, so there is no box to dismiss or answer and nothing in the catalog advances an event's own
    // command program. Named separately from `cutscene_active` because the answer is different: this is a wait that
    // ends by itself, not a hold whose countermeasure the Agent has not found yet.
    case "event_has_no_dialogue_box":
      return {
        action: null,
        guidance:
          "A cutscene is holding the farmhand and it has no dialogue box on screen, so no tool can move it along. " +
          "Do not retry now: the scene advances on its own until its next dialogue, and the request can be re-issued " +
          "once the cutscene ends.",
      };
    case "actor_passed_out":
      return {
        action: null,
        guidance:
          "The farmhand is unconscious (exhausted or past the forced end of day), so nothing can be done " +
          "until the next in-game day begins. Do not retry the request.",
      };
    case "gift_unanswered":
    case "gift_declined":
      return {
        action: null,
        guidance:
          "The teammate did not answer or declined this gift offer, so the item stayed in your pack. " +
          "Move on rather than re-offering the same gift right away.",
      };
    // THE GAME'S OWN CANNOT-ACT FLAG, which is the code's whole meaning: `RefusalFacts` declares it for `move_to_tile`
    // (the walk's `CanMove` went false mid-step) and `cookingactions.cs` mints it for the cookout kit a carried object
    // blocks. The holder differs per producer and each one publishes it as `held_by=`, so the sentence reads the holder
    // rather than assuming one.
    case "player_not_actionable": {
      const holder = evidenceField(detail, "held_by");
      return {
        action: "stardew_observe",
        guidance:
          "The game itself reports the farmhand as unable to act, so nothing about this request ran" +
          `${holder === null ? "" : `, and the holder it names is ${holder}`}. Observe once with stardew_observe and ` +
          "re-issue the request after that hold has ended: sending it again while the flag is set answers the same refusal.",
      };
    }
    // A named `body_owned_by_*` code says WHICH in-flight execution holds the body. The Mod's frozen table
    // fixes whether that owner can be superseded: only an in-flight local movement yields to a newer command,
    // so only that one is told to re-issue now; every other owner has to settle on its own first.
    case "body_owned_by_navigation":
      return {
        action: null,
        // This owner is NOT supersedable, and the Mod says so (`interruptible=false`, pinned by a test). I checked
        // which side was wrong by reading the movement path: `RequestLocalMove`'s own occupancy guard
        // (farmhandexecutioncontroller.movementactions.cs:50) does not include `activeNavigate`, and the only place
        // a navigation ends is its own approach handoff (`HandleNavigationApproachTransition`, :3763). So there is
        // no takeover to offer - a new move either gets `body_release_unavailable` or proceeds while the
        // navigation is still nominally the owner. The TEXT was the wrong half, so the text is what changed.
        guidance:
          "The farmhand is already walking to a target an earlier request chose, and that walk cannot be taken " +
          "over. Wait for it to settle, then re-issue the same request.",
      };
    case "body_owned_by_travel":
      return {
        action: null,
        guidance:
          "The farmhand is changing location through a door, warp or mine entrance. Wait for the transition " +
          "to finish, then re-issue the same request; a map transition cannot be interrupted.",
      };
    case "body_owned_by_movement":
      return {
        action: null,
        // The guidance is keyed on the OWNER, but what the Agent should do depends on the owner AND what it
        // asked for: only a MOVEMENT directive displaces a walk in progress
        // (farmhandexecutioncontroller.movementactions.cs:52-53 cancels `active`), so a re-issued tool action
        // would simply be refused again. An earlier version promised "the new directive takes over" to any
        // requester, which is false for everything that is not a move. The text now names which case the Agent
        // is in rather than assuming one.
        guidance:
          "Wait for the walk to settle, or replace it: a new movement directive takes over from a walk in " +
          "progress, so if you meant to walk somewhere, re-issue the request now. Any other action has to wait " +
          "for the walk to end.",
      };
    case "body_owned_by_approach":
      return {
        action: null,
        guidance:
          "The farmhand is walking into reach of a target another request chose. Wait for the approach to " +
          "finish, then re-issue the same request.",
      };
    case "body_owned_by_ride":
      return {
        action: null,
        guidance:
          "The farmhand is riding a mount or bus. Wait for the ride to end, then re-issue the same request; " +
          "a ride cannot be interrupted mid-trip.",
      };
    case "body_owned_by_day_advance":
      return {
        action: null,
        guidance:
          "The farmhand is in the day-advance transition. Wait for the new day to begin, then re-issue the " +
          "same request; the transition cannot be interrupted.",
      };
    case "body_owned_by_activity":
      return {
        action: null,
        guidance:
          "The farmhand is occupied by another in-flight activity (petting, animal produce, item use, pickup " +
          "or pedestal taking). Wait for it to finish, then re-issue the same request.",
      };
    default:
      // A QUEUED REQUEST THAT OUTLIVED ITS WAIT. The Mod parks a request that collides with the actor's own in-flight
      // work and dispatches it the moment that work ends; when the owner outlasts the Mod's bounded window the wait
      // ends in this code, which names the owner the wait was for. Nothing was started, so this is recoverable by
      // re-issuing against the world as it is now - and the owner itself travels in the evidence.
      if (reasonCode !== null && reasonCode.startsWith("waiting_for_body:")) {
        const owner = evidenceField(detail, "owner_action") ?? reasonCode.slice("waiting_for_body:".length);
        return {
          action: null,
          guidance:
            `The farmhand was still busy with ${owner}, so the request waited and was not started. Re-issue the same ` +
            `request: if that work is still running it will wait again rather than being lost, so do not change the target.`,
        };
      }
      // The Mod keeps the `body_owned_` prefix on every named hold, so a named code this table does not list
      // yet still gets actionable guidance instead of degrading to an unknown error. The bare legacy
      // `body_owned` names no owner and carries no countermeasure, so it keeps returning null.
      if (reasonCode !== null && reasonCode.startsWith("body_owned_"))
        return {
          action: null,
          guidance:
            "The farmhand's body is held by another in-flight execution. Wait for it to settle, then re-issue " +
            "the same request instead of repeating it in a loop.",
        };
      // A REQUEST FOR A TILE NOTHING SAFE OPENS. The Mod's healing join answers a refused row with the code alone -
      // `no_safe_clear:<occupant>:<action>` - because the sentence is the conversation's: it has to arrive in the run's own
      // words, and re-wording it must not be a Mod release. Until 2026-11-19 that sentence lived in the Mod's clearing
      // declaration, in English, and reached the model only through a chain of four records.
      if (reasonCode !== null && reasonCode.startsWith(NO_SAFE_CLEAR_PREFIX)) {
        const [occupant = "occupant", swing = "that action"] = codeParts(reasonCode, NO_SAFE_CLEAR_PREFIX);
        return {
          action: "stardew_plan_work",
          guidance:
            `The ${occupant} standing here is something she put there, not an obstruction: ${swing} would take it, so the ` +
            `pass withheld that swing and left it standing. If it should go, dispatch ${swing} yourself as a step of its ` +
            `own with stardew_plan_work - it is her decision, not the pass's. Otherwise work a different tile.`,
        };
      }
      // AND A TILE NOTHING PUBLISHED OPENS AT ALL. The honest answer is that no step exists, so the Agent must stop asking
      // this tile for one instead of re-issuing the request.
      if (reasonCode !== null && reasonCode.startsWith(NO_PUBLISHED_CLEAR_PREFIX)) {
        const [occupant = "occupant"] = codeParts(reasonCode, NO_PUBLISHED_CLEAR_PREFIX);
        return {
          action: null,
          guidance:
            `Nothing the plan library publishes removes the ${occupant} standing on the tile the request named, so no step ` +
            `can work that tile. Leave it as it is and work a different one: re-issuing the same request cannot change it.`,
        };
      }
      return null;
  }
}

/**
 * The families whose blocker kind is decided by their PREFIX, beside `refusalBlockerClass`'s table lookup.
 *
 * <p>
 * THE SAME FAMILIES `prefixedRefusalFamily` AND `remedyForRefusal`'s LAST CASES ANSWER, because a family that is recognised
 * there and not here would lose its class the moment a code became parameterised (`no_reachable_approach:46:17`).
 * </p>
 * <p>
 * `tool_not_owned`, `inventory_full` and the rest of the pack/tool/wallet group are declared here although the Mod mints
 * them per action: they are one fact - the body cannot supply what the step asks for - and the caller deciding whether the
 * REST of a plan can run needs that fact once, not per action.
 * </p>
 */
const PREFIX_BLOCKERS: readonly (readonly [string, RefusalBlockerClass])[] = Object.freeze([
  // A PERMANENT FACT ABOUT ONE TILE. Its own refusal says so: the ground will never admit the hoe, the occupant is not
  // something the plan library clears, or the row it named has left the observation.
  ["soil_not_diggable", "local"],
  ["sweep_target_not_scythe_work", "local"],
  ["no_safe_clear", "local"],
  ["no_published_action_clears", "local"],
  // She never got within reach of the thing she meant to work, so the target is untouched and the next step beside it fails
  // the same way.
  ["no_standing_tile", "path"],
  ["body_owned_", "precondition"],
  ["waiting_for_body:", "precondition"],
  ["admission_unavailable:", "precondition"],
  ["row_action_not_enabled:", "precondition"],
  ["tool_not_owned", "resource"],
  ["tool_not_selected", "resource"],
  ["tool_upgrade_insufficient", "resource"],
  ["inventory_full", "resource"],
  ["inventory_cannot_accept", "resource"],
]);

/**
 * The one-word families answered by `remedyForRefusal`'s own `switch`, with the kind of blocker each names.
 *
 * <p>
 * THEY ARE LISTED BESIDE THE SWITCH rather than converted to table entries, because each of these answers reads the Mod's
 * evidence to choose between different instructions (`actor_held_by_modal` on a question box versus a menu,
 * `transient_busy` inside its window versus past it) - a shape this table's `guidance(detail)` already supports, and moving
 * them is a change to sentences a live run has already been measured against. What is NOT duplicated is the decision: the
 * switch owns the sentence, this owns the class, and `a_refusal_she_reads_is_a_blocker` walks the derived population so a
 * family added to one and not the other fails by name.
 * </p>
 */
const STANDALONE_BLOCKERS: Readonly<Record<string, RefusalBlockerClass>> = Object.freeze({
  actor_held_by_modal: "precondition",
  transient_busy: "precondition",
  cutscene_active: "precondition",
  event_has_no_dialogue_box: "precondition",
  native_body_timer: "precondition",
  native_world_transient: "precondition",
  player_not_actionable: "precondition",
  navigation_warp_arrived_on_another_map: "precondition",
  navigation_warp_not_local_player: "precondition",
  not_home: "precondition",
  target_off_map: "precondition",
  undeclared_native_writer: "precondition",
  program_stopped_with_unknown_dispatch: "precondition",
  gift_unanswered: "precondition",
  gift_declined: "precondition",
  // Her own body: exhausted, and past the forced end of the day there is nothing left to spend.
  actor_passed_out: "resource",
  insufficient_money: "resource",
  out_of_stock: "resource",
  // The Host's own answers to a node's admission (`BodyProgramValidation.IsValidRejectionCode`): each one is a statement
  // about the attempt's place in the world or in the policy, never about the tile the step addressed.
  policy_denied: "precondition",
  catalog_stale: "precondition",
  resource_conflict: "precondition",
  schema_rejected: "precondition",
  scope_mismatch: "precondition",
  stop_epoch_closed: "precondition",
  policy_identity_mismatch: "precondition",
  deadline_expired: "precondition",
});

/** A reason code's trailing `:<x>:<y>`, which names the tile rather than the fact. */
const COORDINATE_SUFFIX = /:-?\d+:-?\d+$/u;

/**
 * WHAT KIND OF BLOCKER a reason code is, or `null` when this table has never heard of it.
 *
 * <p>
 * `null` IS NOT `local`. A caller deciding whether to abandon the rest of a plan must not read "I do not know this code" as
 * "this code is harmless": the two answers lead to different actions, and only the known families may be acted on.
 * `a_refusal_she_reads_is_a_blocker` holds the whole population the Mod declares, the navigation terminals, the clearing
 * families and every code a measured run delivered, so a new family cannot arrive unclassified.
 * </p>
 * <p>
 * THE TILE IN THE CODE IS STRIPPED FIRST. `no_reachable_approach:46:17` and `no_reachable_approach:47:17` are one family
 * answering about two tiles; the class is the family's, and the tile travels in the code.
 * </p>
 */
export function refusalBlockerClass(reasonCode: string | null): RefusalBlockerClass | null {
  if (reasonCode === null) return null;
  const base = reasonCode.replace(COORDINATE_SUFFIX, "");
  for (const answer of REFUSAL_ANSWERS) if (answer.codes.includes(base)) return answer.blocker;
  const standalone = STANDALONE_BLOCKERS[base];
  if (standalone !== undefined) return standalone;
  for (const [prefix, blocker] of PREFIX_BLOCKERS) if (base.startsWith(prefix)) return blocker;
  return null;
}

/**
 * Everything an Agent-visible refusal carries: the Mod's named code, the Mod's evidence, the countermeasure, and the exact
 * sentence appended to the tool result.
 *
 * The tool layer and the live probe both call THIS, so what a probe asserts is literally what the Agent reads - an
 * assertion on a hand-written sentence would prove nothing about the tool result.
 */
export function describeRefusalRemedy(reasonCode: string | null, evidence: unknown): StardewActionRemedy | null {
  return remedyForRefusal(reasonCode, evidenceDetailOf(evidence));
}

/**
 * The name the tool layer and the live-smoke harness still call.
 *
 * It answers every refusal this module knows, which is what its caller already asks it for - the tool layer hands it every
 * refused receipt, and a body hold is only the majority of them. One function, one spelling; the alias exists because
 * `tools/**` pins the name and the tool layer's own import is not this unit's to change.
 */
export function describeBodyHoldRefusal(reasonCode: string | null, evidence: unknown): StardewActionRemedy | null {
  return describeRefusalRemedy(reasonCode, evidence);
}

/**
 * The Stardew refusal vocabulary, as the value the Host kernel consumes.
 *
 * <p>
 * The two questions here are the ones `event-pump.ts` and `fact-brief.ts` ask, and the sentences they get back are this
 * module's - the same table a refused tool result reads (`game-tools.ts`). Binding the two spellings in one frozen value
 * is what makes the port a port rather than a copy: a code added to the table below reaches every surface that renders a
 * refusal, and nothing else can answer in its place.
 * </p>
 */
export const STARDEW_REFUSAL_VOCABULARY: RefusalVocabulary = Object.freeze({
  describeRemedy: describeRefusalRemedy,
  blockerClass: refusalBlockerClass,
  actionToolName: (actionId) =>
    Object.hasOwn(STARDEW_ACTION_TOOL_NAMES, actionId)
      ? STARDEW_ACTION_TOOL_NAMES[actionId as keyof typeof STARDEW_ACTION_TOOL_NAMES]
      : undefined,
});

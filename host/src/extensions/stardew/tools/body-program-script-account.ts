/**
 * What became of every call a plan script wrote, and the two spellings an answer gives ONE of them.
 *
 * <p>
 * Its own module because the account is the half of the plan answer that is about the AUTHOR rather than about the world:
 * three lists that partition her calls, and one entry per call that a receipt, a program node and her own script can all
 * be joined on. `body-program-script.ts` compiles; this file accounts.
 * </p>
 * <p>
 * EVERY ENTRY IS ADDRESSED LIKE A STEP, not like a position: `n05:cut_weeds@52,20` says which call she wrote AND what it
 * was going to do, and a dropped one adds its own refusal code (`n05:cut_weeds@52,20:plan_script_...`). MEASURED
 * (`multiplayer-loop-cf23f2ae`, round 27): ten steps were dropped across partial plans, and the answer named each one as a
 * bare position beside a code - while every receipt in the session named steps by action and tile. The two spellings could
 * not be joined, so "one of my ten steps did not run" was a number she had to reconstruct from her own script.
 * </p>
 */

/**
 * How many authored calls one answer spells out in each of its lists, and why the count is separate from the list.
 *
 * A loop over a family the snapshot publishes can call the builder hundreds of times, so a hundred entries per list would
 * spend the turn's context on the same sentence repeated. The lists are bounded and the counts are not, so the answer says
 * how many there were without carrying all of them.
 */
export const MAX_REPORTED_PLAN_CALLS = 16;

/**
 * One builder call the compiler refused, and the script position that wrote it.
 *
 * `call` is the 1-based index among the script's builder calls - the same order the builder was entered in, refused calls
 * included - so a companion that wrote thirty calls reads back WHICH of its thirty was wrong without counting the nodes
 * that survived.
 */
export type PlanCallRejection = Readonly<{
  call: number;
  actionId: string | null;
  reasonCode: string;
  /** The arguments this call left out, when that is what refused it. */
  missingArguments?: readonly string[];
  /**
   * The tile this call named, `"x,y"`, when it named one: the one address a RECEIPT speaks in.
   *
   * A receipt names a step by its action and its tile (`plant_seed (60,18): seed_not_owned_in_slot`), so a dropped step
   * without one cannot be compared against what ran - which is the whole question a partial plan raises.
   */
  tile?: string;
}>;

/**
 * One call of the script that BECAME a node: the position she wrote it at, and the step it became.
 *
 * Carried as the pair rather than as a bare position for the same reason a dropped call carries its tile: `n03` answers
 * "which of my calls", and the action and tile answer "which of the things that ran", which is what a receipt reports.
 */
export type PlanAcceptedStep = Readonly<{ call: number; actionId: string; tile?: string }>;

/**
 * What became of every call the author wrote, by the one numbering a REFUSED plan still has: the position of her call.
 *
 * `n01` is her FIRST CALL - not node `n01`, which a plan that was refused does not have, and which the compiler's own
 * insertions displace for every call after them. Every list is bounded (see `MAX_REPORTED_PLAN_CALLS`) and every count is
 * not, so a bounded list never reads as "that was the whole of it".
 *
 * THE THREE LISTS PARTITION THE CALLS THE SCRIPT REACHED: each call lands in exactly one of `acceptedSteps`,
 * `noStepNeeded` and `dropped`, so their counts sum to the number of builder calls the script made. That is the invariant
 * `gates/product/check-plan-legal-fixpoint.mjs` asserts over the whole published vocabulary, and the reason an `ok` answer
 * can no longer hide a step that was thrown away.
 *
 * The limit is stated rather than hidden: a refusal that ends the WHOLE script (a builder method the surface does not
 * publish, the call cap, the node cap, a throw, a timeout) stops the interpreter, so the calls after it were never
 * reached and cannot be enumerated here. That answer carries its own `reasonCode`, which names the call it died on
 * (`plan_script_unknown_action:<name>`), and the lists name the calls that had compiled before it.
 */
export type PlanCallAccount = Readonly<{
  /** Her calls whose own step is a node of the program, as `n05:cut_weeds@52,20`. */
  acceptedSteps: readonly string[];
  acceptedStepsCount: number;
  /** Her calls that had nothing to do: `n04:equip_for:answered_the_slot`, a slot answer rather than a step. */
  noStepNeeded: readonly string[];
  noStepNeededCount: number;
  /** Her calls that were refused, as `n03:cut_weeds@52,20:plan_script_...`, so that step of hers is not going to run. */
  dropped: readonly string[];
  droppedCount: number;
}>;

/** The account as the compiler records it: the three lists it fills and the two populations it counts. */
export type PlanCallRecords = Readonly<{
  acceptedSteps: readonly PlanAcceptedStep[];
  noStepNeeded: readonly string[];
  rejected: readonly PlanCallRejection[];
  rejectedCount: number;
}>;

/**
 * What became of every call the author wrote, rendered from the calls the script left behind.
 *
 * The three lists are built HERE and nowhere else, so no caller can spell the same fact a second way: `acceptedSteps` from
 * the calls that produced their own node, `noStepNeeded` from the calls whose work was already done, and `dropped` from
 * the refusals - the same records `rejected` carries, rendered as the names an author reads. A refusal raised before the
 * script ran (an empty script, a bad snapshot) has no calls, which is a true account of zero rather than a missing one.
 */
export function planCallAccount(records: PlanCallRecords | undefined): PlanCallAccount {
  const bounded = <TValue>(entries: readonly TValue[]): readonly TValue[] =>
    Object.freeze(entries.slice(0, MAX_REPORTED_PLAN_CALLS));
  const rejected = records?.rejected ?? [];
  const acceptedSteps = records?.acceptedSteps ?? [];
  const noStepNeeded = records?.noStepNeeded ?? [];
  return Object.freeze({
    acceptedSteps: bounded(acceptedSteps.map((step) => planStepEntry(step.call, step.actionId, step.tile))),
    acceptedStepsCount: acceptedSteps.length,
    noStepNeeded: bounded(noStepNeeded),
    noStepNeededCount: noStepNeeded.length,
    dropped: bounded(
      rejected.map(
        (rejection) => `${planStepEntry(rejection.call, rejection.actionId, rejection.tile)}:${rejection.reasonCode}`,
      ),
    ),
    droppedCount: records?.rejectedCount ?? 0,
  });
}

/**
 * One of the author's calls as an answer addresses it: `n05:cut_weeds@52,20`.
 *
 * The position is the numbering a refused plan still has (a plan that does not run has no nodes to point at); the action
 * and the tile are what a receipt, a program node and her own script all agree on. A call that named no tile - `sleep()`, a
 * call refused precisely because it omitted its coordinates - carries the two parts it has and nothing invented.
 */
function planStepEntry(call: number, actionId: string | null, tile: string | undefined): string {
  const step = planStepName(call);
  const action = actionId === null ? PLAN_UNKNOWN_STEP_ACTION : actionId;
  return tile === undefined ? `${step}:${action}` : `${step}:${action}@${tile}`;
}

/** The word a call carries when it named no action the surface publishes - the misspelling is in its own refusal code. */
const PLAN_UNKNOWN_STEP_ACTION = "unknown_action";

/**
 * One of the author's calls by its position in her script, in the spelling every account in the answer uses.
 *
 * The `n` prefix is the one the answer already gives her own nodes, and it is here for the same reason: it is the name of
 * a step SHE wrote, at the position she wrote it - which is the only numbering a refused plan still has, because a plan
 * that does not run has no nodes to point at.
 */
export function planStepName(call: number): string {
  return `n${String(call).padStart(2, "0")}`;
}

/**
 * The tile a builder call named, `"x,y"`, or `undefined` when its arguments name no whole coordinate.
 *
 * Read off the RAW argument object, before any validation, because it is wanted on refusals too: a call refused for an
 * argument it omitted still names the tile it was about, and that tile is how the dropped step is found again in a
 * receipt.
 */
export function planCallTile(arguments_: unknown): string | undefined {
  if (typeof arguments_ !== "object" || arguments_ === null) return undefined;
  const { x, y } = arguments_ as Readonly<{ x?: unknown; y?: unknown }>;
  const whole = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
  return whole(x) && whole(y) ? `${String(x)},${String(y)}` : undefined;
}

/** The code an empty plan answers with, shared by the two spellings below so neither can drift from the other. */
const PLAN_EMPTY_PLAN_CODE = "plan_script_empty_no_builder_call";

/**
 * The code an empty plan answers with: the one spelling of every name her script read, in the three situations that need
 * three different fixes.
 *
 * <p>
 * A NAME NO SNAPSHOT PUBLISHES is its own refusal - `plan_script_unknown_family:<name>` - because `snapshot.debrisTarget
 * ?? []` iterates zero times over a name that does not exist, and the plan composes nothing while the answer says only
 * that it composed nothing. MEASURED round 27 (`multiplayer-loop-cf23f2ae`): six loops, one refusal
 * (`plan_script_empty_no_builder_call`) and one sample row, and the name that did not exist appeared in neither.
 * </p>
 * <p>
 * EVERY NAME SHE READ IS PUBLISHED, and then the emptiness is either the world's or her own guard's - two more answers
 * that used to arrive as the same bare code. MEASURED round 28 (`multiplayer-loop-8c2aa04d`, day 1, 58 of 60, every slice
 * otherwise fine): her script read six families and composed nothing, all six names existed, and the refusal she read was
 * `plan_script_empty_no_builder_call` and nothing else. `rows=<family>:<n>,...` says which of her loops matched nothing
 * because the snapshot had no rows for that family (`=0`: there is none here) and which matched nothing although it had
 * them (`=<n>`: her own predicate, box or field test excluded them). From a bare code both read as an empty world.
 * </p>
 * <p>
 * THE COUNTS ARE THE SNAPSHOT'S OWN: `readCollections` is what the compiler handed her script, entry per name it read,
 * so a family the snapshot does not publish is a NAME (the first situation) and can never be counted as `=0`. The segment
 * is appended only when some name she read came back empty - when every one of them had rows the code stays bare, because
 * then the answer would be inventing an empty world to explain a predicate.
 * </p>
 */
export function planEmptyPlanCode(
  unpublishedFamilies: readonly string[],
  readCollections: ReadonlyMap<string, readonly unknown[]>,
): string {
  if (unpublishedFamilies.length > 0) return `plan_script_unknown_family:${unpublishedFamilies.join(",")}`;
  const read = [...readCollections];
  if (!read.some(([, rows]) => rows.length === 0)) return PLAN_EMPTY_PLAN_CODE;
  return `${PLAN_EMPTY_PLAN_CODE}:rows=${read.map(([family, rows]) => `${family}:${String(rows.length)}`).join(",")}`;
}

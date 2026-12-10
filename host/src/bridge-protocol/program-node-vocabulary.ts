/**
 * The ActionProgram node vocabulary: the states a node settles in, what each one owes a reader, and the bounds on the
 * fields a settlement carries.
 *
 * <p>
 * A waiter that holds a turn until a plan settles needs this vocabulary without a game-tree import, and the bounds are the
 * Mod's own numbers stated once. The game's protocol re-exports the file, so `BodyProgramNodeStatus` and the field bounds
 * it validates stay one declaration.
 * </p>
 */

export const MAX_BODY_PROGRAM_NODES = 256;
/** Frozen per-node binding-map bound, aligned with the existing C# Core verifier bound of 4. */
export const MAX_BODY_PROGRAM_BINDINGS_PER_NODE = 4;
/**
 * Every node state the Mod's journal can settle a node in, in ONE declaration that also says what each one OWES a reader.
 *
 * The population is the Mod's own `BodyProgramNodeState` (thirteen durable values, `BodyProgramModels.cs`), and it is
 * declared here as a value rather than as thirteen `||` arms for one reason: the state list is what
 * `isBodyProgramNodeState` accepts AND what every reader of a plan row has to answer for, and a rule that says "only a
 * node that STOPPED owes a reason" cannot derive its population from a boolean function's source.
 *
 * `skipped_dependency` and `abandoned` are in it because the journal really settles nodes there: 30 skipped and 1
 * abandoned against ZERO `recovery_required` in one measured run, while the wire projection named nine states and folded
 * both into `recovery_required` - a vocabulary collapse that read as a condition.
 *
 * THE VERDICT IS PART OF THE STATE, not a second list beside it, because a waiter that decided this for itself would be
 * a second authority over the same fact:
 *  - `moving` - not stopped; nothing has ended, so a reader is owed no reason at all.
 *  - `stopped_succeeded` - stopped, and the receipt proved the effect; the effect IS the answer.
 *  - `stopped_without_success` - stopped short of the effect; it owes a reason, and a settlement that named none anywhere
 *    on its row is a defect the reader must be told about (`unknown_reason:<state>`) instead of having quietly passed over.
 *
 * `partially_succeeded` answers `stopped_without_success` rather than a fourth verdict, and the word is exact there: the
 * node did NOT fully succeed, so it owes the reason for the part that did not happen - while its `state` token, which
 * travels verbatim on the same row, is what says it also did something. A fourth verdict would be a second spelling of that
 * distinction in the one place that only needs to know whether a reason is owed.
 */
export const BODY_PROGRAM_NODE_STATE_VERDICTS = Object.freeze({
  pending: "moving",
  awaiting_host_admission: "moving",
  host_admitted: "moving",
  running: "moving",
  succeeded: "stopped_succeeded",
  // Stopped short of the effect - it did PART of it - so it owes the reason for the rest, exactly as a `failed` node does.
  partially_succeeded: "stopped_without_success",
  failed: "stopped_without_success",
  cancelled: "stopped_without_success",
  recovery_required: "stopped_without_success",
  rejected: "stopped_without_success",
  skipped_dependency: "stopped_without_success",
  // Never attempted, and never will be, because the PROGRAMME was abandoned rather than a dependency failing. Its own
  // token because the two causes are different facts: `round85`'s `plan_180` closed three untilled tiles under
  // `skipped_dependency` and every one of them read as a tile to go back for.
  skipped_program_abandoned: "stopped_without_success",
  abandoned: "stopped_without_success",
} as const);
export type BodyProgramNodeState = keyof typeof BODY_PROGRAM_NODE_STATE_VERDICTS;
/** What one node state owes a reader: nothing while it moves, nothing when it succeeded, a reason when it stopped short. */
export type BodyProgramNodeStateVerdict = (typeof BODY_PROGRAM_NODE_STATE_VERDICTS)[BodyProgramNodeState];

/**
 * The same states as an ordered list, DERIVED from the verdicts above so the two cannot disagree about which state a node
 * can be in. A reader that only needs membership uses this; one that needs the reason rule asks the declaration.
 */
export const BODY_PROGRAM_NODE_STATES: readonly BodyProgramNodeState[] = Object.freeze(
  Object.keys(BODY_PROGRAM_NODE_STATE_VERDICTS) as BodyProgramNodeState[],
);

/** What the declaration says about one state - `undefined` for a token it does not name (the Host's own `unknown`). */
export function bodyProgramNodeStateVerdict(state: string): BodyProgramNodeStateVerdict | undefined {
  return Object.hasOwn(BODY_PROGRAM_NODE_STATE_VERDICTS, state)
    ? BODY_PROGRAM_NODE_STATE_VERDICTS[state as BodyProgramNodeState]
    : undefined;
}
/**
 * The states a node may carry `refusalDetail` on: the ones where it settled without succeeding.
 *
 * The same four the Mod's journal permits (`BodyProgramValidation.MayCarryRefusalDetail`), stated over the wire token: a
 * `succeeded` node proves an effect, an in-flight one has refused nothing, and `recovery_required` says why in
 * `recoveryDiagnostic` instead. `partially_succeeded` is in the set because what part of it did NOT happen is a refusal
 * of exactly that kind, one row at a time. A state the Mod allows here and this set does not is a frame the Mod sends
 * and this validator refuses, which `local-stardew-bridge.ts` answers by closing the transport;
 * `tools/check-refusal-detail-state-parity.mjs` derives both sides from those declarations and names the drifting state
 * rather than leaving the disagreement to a live run. Exported so a gate can exercise the real-detail arm on exactly the
 * states the wire permits it, instead of on a second list written in the test.
 */
export const BODY_PROGRAM_REFUSAL_DETAIL_NODE_STATES: ReadonlySet<BodyProgramNodeState> = new Set([
  "failed",
  "cancelled",
  "rejected",
  "partially_succeeded",
]);

/** The Mod's own bound on a refusal detail (`BodyProgramValidation.MaximumNodeRefusalDetailLength`). */
export const MAX_BODY_PROGRAM_REFUSAL_DETAIL_LENGTH = 512;

/** The Mod's own bound on a recovery diagnostic (`BodyProgramValidation.MaximumRecoveryDiagnosticLength`). */
export const MAX_BODY_PROGRAM_RECOVERY_DIAGNOSTIC_LENGTH = 4096;

/**
 * The states a node may carry `evidence` / `postconditionVerification` on: the ones where it PROVED an effect.
 *
 * The wire half of one rule the Mod already states once - `OpenBodyProgramJournalAuthority.TryComplete`'s
 * `provesEffect = outcome is Succeeded or PartiallySucceeded`, which decides both the validation and the assignment
 * (`Evidence = provesEffect ? result.Evidence : null`). `partially_succeeded` is in the set because a `for_each` pass that
 * did forty-five of sixty rows proved those forty-five; `failed`/`cancelled`/`rejected`/`recovery_required` prove nothing and
 * carry the reason instead (ADR-006). A state this set names and the journal forbids, or one it omits and the journal
 * writes, is a frame one side sends and the other refuses.
 */
export const BODY_PROGRAM_PROOF_NODE_STATES: ReadonlySet<BodyProgramNodeState> = new Set([
  "succeeded",
  "partially_succeeded",
]);

/**
 * The Mod's own bound on one proof field, verbatim.
 *
 * `BodyProgramValidation.IsOpaqueTerminalProof` is 1..4096 and control-character free, and it is not a number chosen for
 * this wire: the aggregate a `for_each` pass writes into `Evidence` is built to the same 4096
 * (`RouteReenteringBodyProgramExecutor.MaximumAggregateChars`) and counts the rows it could not fit. A smaller ceiling
 * here would truncate a table that is already whole, which is the drop this field exists to stop.
 */
export const MAX_BODY_PROGRAM_PROOF_LENGTH = 4096;

/**
 * How urgently a submitted programme is dispatched, as the Mod's own three words.
 *
 * Declared here with the node vocabulary because a caller reasoning about a plan reads both, and a priority is a word the
 * wire carries rather than a game rule.
 */
export type BodyProgramPriority = "background" | "normal" | "foreground";

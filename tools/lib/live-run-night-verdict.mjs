// The verdict for a night that did NOT cross, and the one line that states a run's crossings.
//
// In a shared save the companion's own `sleep` does NOT end the day. She declares local ready through the native
// barrier, `ReadyCheckDialog("sleep")` shows 1/2, and the host player keeps playing; the day crosses when the host
// also goes to bed or when the engine passes the actors out at 26:00 (`Game1.cs:6452-6460`). The lifecycle never
// calls `NewDay` on its own and reports the wait as `requires_other_player`
// (`SleepAndAdvanceDayLifecycle.cs:WaitForReadyBarrier`, `design/.../loop-m2-cross-day-seam-decision.md` §12.3/§14).
//
// ONE reason code for every uncrossed night could not tell her failure from the host player's absence, and the
// difference is the whole question: `companion_did_not_sleep` reads as a judgement about her, while a night she
// went to bed on and the host did not is the host's absence. Measured 2026-11-05
// (`2026-11-05T11-37-35-764Z-multiday_routine`): `crossings 0 of 2` under that one code, with nothing in the reason
// saying which of the three nights it had been. The three cases are:
//
//   (a) she never entered the day-advance path - no `sleep` in the night's window: her failure;
//   (b) she entered it and the native barrier never completed - the other players own it, and the receipt says
//       so (`requires_other_player`): NOT her failure;
//   (c) her `sleep` came back REFUSED with a code - a defect with a name, which must be quoted rather than
//       collapsed into either of the above.
//
// This module is the one place that splits them, so the watcher's reason, the day record published in the artifact
// and the summary line cannot describe the same night differently.
import { parseReceiptEvidence } from "./multiday-baseline.mjs";

/** No `sleep` dispatch reached the game in this night's window: she never entered the day-advance path. */
export const COMPANION_DID_NOT_SLEEP = "companion_did_not_sleep";

/** Her `sleep` declared local ready and the native barrier never completed - the other players own it. */
export const COMPANION_SLEPT_HOST_PLAYER_DID_NOT = "companion_slept_host_player_did_not";

/** Her `sleep` came back named: the action was declined and the night never started. The code follows this name. */
export const COMPANION_SLEEP_REFUSED = "companion_sleep_refused";

/** Her `sleep` reached a terminal that is neither a crossing, a wait, nor a refusal. The state follows this name. */
export const COMPANION_SLEEP_UNRESOLVED = "companion_sleep_unresolved";

/**
 * The Mod's own name for the barrier nobody on this machine can complete
 * (`SleepAndAdvanceDayLifecycle.cs:WaitForReadyBarrier`).
 */
const OTHER_PLAYER_OWNS_THE_BARRIER = "requires_other_player";

/**
 * Her own ready flag could not be withdrawn: the barrier is LOCKED, she cannot leave the bed, and no later action can run.
 *
 * <p>
 * A DIFFERENT NIGHT FROM THE ONE ABOVE, and the difference is who can still act. An un-withdrawn wait means the other
 * players have not gone to bed yet and her body is free the moment they do; `not_cancelable` means the engine refuses to
 * let the player who raised the barrier take it down, so the body is stuck until the server-side lock is released by
 * something this machine does not control. Measured `2026-12-04` (round 10's code, before the release path existed): a
 * `sleep` that ended `waiting/requires_other_player` left her in bed, the clock stopped at 20:30-20:50 for six minutes, and
 * every event after it was an observation - the run could not tell that from a slow night because both said "she is
 * waiting".
 * </p>
 * <p>
 * THE RUN IS BLAMED, NOT THE COMPANION. Nothing in this case is her mistake, and nothing is the host player's either; it is
 * a state the product cannot get out of, so it is published as a failure with this name and the counts that show the
 * barrier was live. Reporting it as `companion_slept_host_player_did_not` would file a stuck body under a wait.
 * </p>
 */
export const SLEEP_BARRIER_LOCKED_STALLED = "sleep_barrier_locked_stalled";

/**
 * The Mod's own word for "this barrier may not be withdrawn by the player who raised it"
 * (`SleepAndAdvanceDayLifecycle.ReleaseReadyBarrier`).
 */
const BARRIER_NOT_CANCELABLE = "not_cancelable";

/**
 * The receipt states that mean the action was DECLINED (`farmhandexecutioncontroller.lifecycleactions.cs:UpdateActiveDayAdvance`,
 * `ExecutionState`). `uncertain` is deliberately absent: doubt about an effect is not a refusal of one, and calling
 * it a refusal is exactly the false certainty this file exists to remove.
 */
const REFUSAL_STATES = Object.freeze(new Set(["blocked", "rejected", "failed", "expired", "cancelled", "invalidated"]));

const isCrossing = (terminal) => terminal.state === "succeeded" && terminal.reasonCode === "day_advanced";

/**
 * What the dispatch was reaching for, from the receipts' own `key=value` evidence.
 *
 * The ACCEPTED receipt is read before the terminal because that is where the Mod publishes it: a `sleep`
 * dispatch is admitted with `target=own_bed;never_direct_new_day=true`
 * (`farmhandexecutioncontroller.lifecycleactions.cs:UpdateActiveDayAdvance`) and its terminal publishes what came of it, not where
 * it was going. Quoting a refusal code without its target names a failure with no subject.
 */
function targetOf(witness) {
  const target =
    parseReceiptEvidence(witness.accepted?.evidence).target ?? parseReceiptEvidence(witness.terminal?.evidence).target;
  return typeof target === "string" && target.length > 0 ? target : null;
}

/**
 * The receipt that carries a witness's own reason, in the shape the run artifact publishes.
 *
 * Exported because it is the run's ONE spelling of "her own sleep dispatch, and what came of it" - published here for a
 * night that never crossed, and on the day record for a night whose crossing the calendar carried instead
 * (`multiday-baseline.mjs`'s `sleepReceipt`). The evidence is kept whole, so `entered_via` can be read back off it.
 */
export function sleepReceiptOf(witness) {
  return Object.freeze({
    requestId: witness.requestId,
    target: targetOf(witness),
    state: witness.terminal === null ? null : witness.terminal.state,
    reasonCode: witness.terminal === null ? null : witness.terminal.reasonCode,
    evidence: witness.terminal === null ? null : (witness.terminal.evidence ?? null),
  });
}

/**
 * The locked-barrier facts, or `null` when the barrier was released (or was never reported as locked).
 *
 * <p>
 * THE COUNTS ARE THE EVIDENCE and they travel with the verdict: `ready=1/2` says the local farmer did everything the
 * engine asked and the other player did not, and a reader who sees only `sleep_barrier_locked_stalled` would have to
 * take that on trust. The fields are the Mod's own (`SleepAndAdvanceDayLifecycle.cs`), read through the one evidence
 * parser so a receipt spelling cannot become a second vocabulary here.
 * </p>
 */
function barrierStallOf(witness) {
  const evidence = parseReceiptEvidence(witness?.terminal?.evidence ?? "");
  if (evidence === null || evidence === undefined) return null;
  const releasedBy = evidence.released_by ?? null;
  if (releasedBy !== BARRIER_NOT_CANCELABLE) return null;
  return Object.freeze({
    releasedBy,
    ready: countOf(evidence.ready),
    required: countOf(evidence.required),
    topology: typeof evidence.topology === "string" ? evidence.topology : null,
  });
}

/** A count from the receipt, which carries every value as the string on the wire. */
function countOf(value) {
  const parsed = typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isInteger(parsed) ? parsed : null;
}

/**
 * Why this night never crossed, from what her own dispatches recorded.
 *
 * `witnesses` are her `sleep` dispatches inside the night's window - one entry per request, carrying the receipt it
 * was admitted with and the receipt that ended it (`null` while none has). The companion's `sleep` is the only
 * thing that starts a `SleepAndAdvanceDayLifecycle`, so the absence of a witness IS "she never entered the
 * path", and nothing the harness observed can stand in for one.
 *
 * A wait outranks a refusal outranks an unattributable terminal: a night with any dispatch that declared local
 * ready was a night she went to bed, whatever an earlier attempt of the same night came back as.
 */
export function judgeUncrossedNight({ witnesses = [] } = {}) {
  if (witnesses.length === 0)
    return Object.freeze({
      reasonCode: COMPANION_DID_NOT_SLEEP,
      sleepReceipt: null,
      refusal: null,
      nights: Object.freeze([]),
    });

  // ONE QUESTION PER NIGHT, AND ONLY FOR A NIGHT THAT DID NOT CROSS. A refusal on a night that later crossed is
  // evidence about how the night went, not a verdict about it: measured 2026-11-30 (`paired-verify-50`), the S3
  // crossing at 21:40 was reported beside `actor_held_by_modal` from an earlier attempt of the same night, so
  // the run said both "crossed" and "refused". The nights are grouped here and the LAST one is judged; every
  // earlier night's refusal is published as evidence.
  const groups = new Map();
  for (const witness of witnesses) {
    const night = Number.isInteger(witness.night) ? witness.night : 1;
    const bucket = groups.get(night) ?? [];
    bucket.push(witness);
    groups.set(night, bucket);
  }
  const nights = Object.freeze(
    [...groups.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([night, bucket]) =>
        Object.freeze({
          night,
          crossed: bucket.some((witness) => witness.terminal !== null && isCrossing(witness.terminal)),
          refusals: Object.freeze(
            bucket
              .filter((witness) => witness.terminal !== null && REFUSAL_STATES.has(witness.terminal.state))
              .map((witness) => Object.freeze({ code: witness.terminal.reasonCode, target: targetOf(witness) })),
          ),
        }),
      ),
  );
  const lastNight = nights[nights.length - 1]?.night ?? 1;
  witnesses = witnesses.filter((witness) => (Number.isInteger(witness.night) ? witness.night : 1) === lastNight);
  if (witnesses.length === 0)
    return Object.freeze({ reasonCode: COMPANION_DID_NOT_SLEEP, sleepReceipt: null, refusal: null, nights });
  if (nights[nights.length - 1]?.crossed === true)
    return Object.freeze({
      reasonCode: null,
      sleepReceipt: sleepReceiptOf(witnesses[witnesses.length - 1]),
      refusal: null,
      nights,
    });

  const waiting = witnesses.find((witness) => witness.terminal?.reasonCode === OTHER_PLAYER_OWNS_THE_BARRIER);
  if (waiting !== undefined) {
    // A LOCKED BARRIER IS A STALL, NOT A WAIT. The Mod publishes which of the three ways out it got
    // (`released_by`): the engine's own cancel, the flag alone, or `not_cancelable`. Only the last one leaves her
    // unable to stand up, so it is judged here rather than after the run has been read as a slow night.
    const stall = barrierStallOf(waiting);
    return Object.freeze({
      reasonCode: stall === null ? COMPANION_SLEPT_HOST_PLAYER_DID_NOT : SLEEP_BARRIER_LOCKED_STALLED,
      sleepReceipt: sleepReceiptOf(waiting),
      refusal: null,
      stall,
      nights,
    });
  }

  const declined = witnesses.find(
    (witness) =>
      witness.terminal !== null && REFUSAL_STATES.has(witness.terminal.state) && !isCrossing(witness.terminal),
  );
  if (declined !== undefined) {
    const code = declined.terminal.reasonCode;
    return Object.freeze({
      reasonCode: `${COMPANION_SLEEP_REFUSED}:${code}`,
      sleepReceipt: sleepReceiptOf(declined),
      refusal: Object.freeze({ code, target: targetOf(declined) }),
      nights,
    });
  }

  const other = witnesses.find((witness) => witness.terminal === null || !isCrossing(witness.terminal));
  // A NIGHT WHERE EVERY DISPATCH CROSSED HAS NO REASON TO GIVE, and measured `paired-verify-40` is why the absence is
  // answered rather than read: every witness crossed, `find` returned undefined, and reading `.terminal` off it threw
  // `TypeError: Cannot read properties of undefined` - the one good night was the one that crashed the run.
  if (other === undefined) {
    return Object.freeze({
      reasonCode: null,
      sleepReceipt: sleepReceiptOf(witnesses[witnesses.length - 1]),
      refusal: null,
      nights,
    });
  }
  const state = other.terminal === null ? "in_flight" : `${other.terminal.state}/${other.terminal.reasonCode}`;
  return Object.freeze({
    reasonCode: `${COMPANION_SLEEP_UNRESOLVED}:${state}`,
    sleepReceipt: sleepReceiptOf(other),
    refusal: null,
    nights,
  });
}

/** The case a verdict's reason code belongs to, or null when it is not a sleep verdict at all. */
export function sleepVerdictCase(reasonCode) {
  if (typeof reasonCode !== "string") return null;
  const base = reasonCode.split(":")[0];
  return [
    COMPANION_DID_NOT_SLEEP,
    COMPANION_SLEPT_HOST_PLAYER_DID_NOT,
    COMPANION_SLEEP_REFUSED,
    COMPANION_SLEEP_UNRESOLVED,
    SLEEP_BARRIER_LOCKED_STALLED,
  ].includes(base)
    ? base
    : null;
}

const clockText = (bedTime) => (Number.isInteger(bedTime) ? String(bedTime) : "an unobserved clock");

/**
 * The run's crossings, in ONE line, next to the case that explains them.
 *
 * `crossings 0` is the same number whether a night went wrong on her side or on the host player's, and a reader who
 * takes the count alone will read (b) as (a) - the defect this file answers. So the count never travels without the
 * night that explains it, and (b) says in words that it is not her failure. The count is stated as what the RUN
 * recorded, not as what the world did: the watcher stops when the clock is spent, which can be the same second the
 * engine's own 26:00 pass-out crosses the day (`2026-11-05T11-37-35-764Z-multiday_routine` recorded `crossings 0` for
 * a night `night_ended_pass_out_day_4` crossed).
 */
export function summarizeCrossings({ crossings, requestedCrossings, nights = [], watched = null } = {}) {
  const reconciled = watched === null ? 0 : crossings - watched;
  const head =
    `crossings ${String(crossings)} of ${String(requestedCrossings)}` +
    // WHAT THE NUMBER IS MADE OF. A ledger that covers a night nobody watched must say so where the count is read: the
    // alternative is a `crossings 3` that hides which of the three stood in front of a watcher, which is the same defect
    // as a count that hides its cause.
    (reconciled > 0
      ? ` (${String(watched)} watched · ${String(reconciled)} reconciled from the world's own night ending)`
      : "");
  const failed = nights.find((night) => sleepVerdictCase(night?.nightVerdict?.reasonCode) !== null);
  if (failed === undefined) {
    return crossings === requestedCrossings
      ? `${head}: every night the run was asked for crossed`
      : `${head}: the run stopped before the night it was on had ended`;
  }
  const verdict = failed.nightVerdict;
  const label = `night ${String(failed.day)}`;
  switch (sleepVerdictCase(verdict.reasonCode)) {
    case COMPANION_SLEPT_HOST_PLAYER_DID_NOT:
      return (
        `${head}: ${label} - she slept at ${clockText(verdict.bedTime)} and declared local ready; the native barrier ` +
        "never completed, so that wait was the other players' - the run recorded no crossing for it, and that is " +
        "NOT a companion failure"
      );
    case SLEEP_BARRIER_LOCKED_STALLED:
      return (
        `${head}: ${label} - her ready flag could not be withdrawn (` +
        `${verdict.stall?.releasedBy ?? BARRIER_NOT_CANCELABLE}, ready ` +
        `${String(verdict.stall?.ready ?? "not_published")}/${String(verdict.stall?.required ?? "not_published")}), so the ` +
        "barrier stayed up and the body could not leave the bed: the run cannot continue past this night"
      );
    case COMPANION_SLEEP_REFUSED:
      return (
        `${head}: ${label} - her sleep was refused ` +
        `(${verdict.refusal.code}, target ${verdict.refusal.target ?? "not_published"}), so the run recorded no crossing for it`
      );
    case COMPANION_SLEEP_UNRESOLVED:
      return (
        `${head}: ${label} - her sleep ended without crossing ` +
        `(${verdict.reasonCode.slice(COMPANION_SLEEP_UNRESOLVED.length + 1)}), so the run recorded no crossing for it`
      );
    default:
      return `${head}: ${label} - she never entered the day-advance path (no sleep receipt), so the run recorded no crossing for it and this one is her failure`;
  }
}

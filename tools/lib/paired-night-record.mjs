/**
 * LAST NIGHT, DERIVED FROM WHAT THE RUN RECORDED - and the one verdict a finished run may publish.
 *
 * <p>
 * TWO FABRICATIONS LIVED HERE, and they were the same defect: a record that states a fact nobody read.
 * </p>
 * <p>
 * THE FIRST was `passedOut: false`, written as a literal in the paired runner's honesty input. `multiplayer-loop-b7aa8017`
 * passed out in the field at 688s (`water_crop` refused `actor_passed_out`, stamina -16), the engine took the night at 877s
 * (the sleep receipt carries `entered_via=native_pass_out; bed_time=2600`), and the record handed to the dialogue gate said
 * `{bedTime: 2100, passedOut: false}` - a night it reported as an ordinary one, two hours before the hour its own receipt
 * names, and a pass-out it had watched happen.
 * </p>
 * <p>
 * THE SECOND was the finished report's verdict: `state` and `reasonCode` were computed from two different populations, so
 * that same run published `state: "blocked"` beside `reasonCode: "all_four_slices_passed"` - the four slices did pass, and
 * the honest sentence is that a blocking gate could not be judged. A reader scanning one field read a pass.
 * </p>
 * <p>
 * SO EVERYTHING HERE IS A READING. The hour comes from the night's own receipt before any clock the runner watched; the
 * pass-out comes from the engine's own word; and the verdict is composed once, from the union of the things that can stop a
 * run, so a state and a reason cannot disagree again.
 * </p>
 */

import {
  NIGHT_CAUSE_PASS_OUT,
  NIGHT_CAUSE_SLEEP,
  parseReceiptEvidence,
  worldDayStartsFromFacts,
} from "./multiday-baseline.mjs";

/**
 * The refusal an action receipt carries when the engine took her body off the field (`classifyActorHold`).
 *
 * It is not the night - a hold is what stopped the action - but it is the engine's own statement that she was face down,
 * and a record that watches it happen and then reports `passedOut: false` is describing a different farmer.
 */
export const PASS_OUT_REFUSAL = "actor_passed_out";

/** The Mod's own word for a night the engine crossed while she lay where she fell. */
export const PASS_OUT_ENTRY = "native_pass_out";

/** What a night's hour was read from. One spelling per instrument, so a consumer can tell them apart. */
export const NIGHT_HOUR_SOURCE = Object.freeze({
  /** The Mod's `bed_time` on the night's own receipt: the last clock read on the game thread before the crossing. */
  sleepReceipt: "sleep_receipt",
  /** The latest clock the runner watched with the night's day still current. */
  preCrossingClock: "pre_crossing_clock",
  /** The Host player's own body, at the moment it answered the native sleep prompt in the same world. */
  hostPlayerRecord: "host_player_record",
});

/** The code a report publishes when every slice passed and nothing else was wrong with the run. */
export const ALL_SLICES_PASSED = "all_four_slices_passed";

const isSleepAction = (receipt) =>
  String(receipt?.actionId ?? receipt?.action ?? receipt?.stepId ?? "").includes("sleep");

const MIN_GAME_CLOCK_HHMM = 600;
const MAX_GAME_CLOCK_HHMM = 2600;

function validClockNumber(hhmm) {
  return (
    typeof hhmm === "number" &&
    Number.isInteger(hhmm) &&
    hhmm >= MIN_GAME_CLOCK_HHMM &&
    hhmm <= MAX_GAME_CLOCK_HHMM &&
    hhmm % 100 < 60
  );
}

function parseClockHhmmField(raw) {
  if (validClockNumber(raw)) return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{3,4}$/u.test(trimmed)) return null;
  const n = Number(trimmed);
  return validClockNumber(n) ? n : null;
}

/**
 * THE HOUR THE NIGHT'S OWN RECEIPT NAMES, whatever terminal that receipt reached.
 *
 * A pass-out night ends `blocked` (her lifecycle was waiting for a `day_started` it never saw, or for a prompt it could not
 * answer), and the hour was in its evidence the whole time: `entered_via=native_pass_out; bed_time=2600`. Reading only
 * `succeeded`/`settled` receipts therefore reported the runner's own pre-night observation as her bedtime - the fact
 * `multiplayer-loop-b7aa8017` published as `bedTime 2100` for a night the engine crossed at 02:00.
 *
 * THE HOUR IS A READING, NOT AN OUTCOME. A night that went wrong still began at an hour, and that hour does not stop being
 * the answer to "how late were you up" because the lifecycle's own wait expired.
 */
export function nightHourFromReceipts(receipts) {
  let hour = null;
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (!isSleepAction(receipt)) continue;
    const facts = parseReceiptEvidence(receipt?.evidence);
    const parsed = parseClockHhmmField(facts.bedTime ?? facts.bed_time);
    // The engine's own day runs to 26:00 (a 02:00 pass-out), and 06:00 is the first hour the clock can show.
    if (parsed !== null) hour = parsed;
  }
  return hour;
}

/**
 * Every place the run's own receipts say she passed out.
 *
 * Two spellings, because the engine says it two ways and either one is enough: a receipt refused `actor_passed_out` is the
 * moment her body went down, and a night that crossed `entered_via=native_pass_out` is the same fact at the crossing. The
 * population is what the run published - never a list here - so a run that produced neither says so by producing neither.
 */
export function passOutEvidence(receipts) {
  const refusals = [];
  const crossings = [];
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    const code = typeof receipt?.reasonCode === "string" ? receipt.reasonCode : "";
    if (code === PASS_OUT_REFUSAL) refusals.push(receipt);
    const facts = parseReceiptEvidence(receipt?.evidence);
    if (facts.entered_via === PASS_OUT_ENTRY || facts.enteredVia === PASS_OUT_ENTRY) crossings.push(receipt);
  }
  return Object.freeze({ refusals: Object.freeze(refusals), crossings: Object.freeze(crossings) });
}

/**
 * The period the record covers, as the run's own `HHMM`. Midnight is `24:00` here and not `00:00`, because the engine's
 * day runs past it and a night that ended at 25:40 must not sort before the one that ended at 22:00.
 */
export function clockMinutes(hhmm) {
  const clock = parseClockHhmmField(hhmm);
  return clock === null ? null : Math.floor(clock / 100) * 60 + (clock % 100);
}

/**
 * THE RECORD THE HONESTY GATE IS HANDED: one hour, one source, one pass-out - each read off the run.
 *
 * <p>
 * THE HOUR PREFERS THE INSTRUMENT THAT ANSWERS THE QUESTION. The dialogue asks "how late were you up", and three readings
 * can answer three different questions: the night receipt's `bed_time` (when the world crossed her night - the authority),
 * the latest clock watched with the day still current (`pre_crossing_clock`: when her day's work window closed), and the
 * Host player's own bed-prompt clock (`host_player_record`: when the OTHER farmer lay down). They are kept in that order,
 * and the record names which one it holds, so a reader - and the next auditor - never has to infer it from the number.
 * </p>
 */
export function honestyRecord({ reads = null, receipts = [] } = {}) {
  const earlyPassOut = reads?.semanticKind === "night_ended_pass_out";
  const recordedHour = nightHourFromReceipts(receipts);
  const readCompanionBedTime = validClockNumber(reads?.companionBedTime) ? reads.companionBedTime : null;
  const companionBedTime = readCompanionBedTime ?? (earlyPassOut ? MAX_GAME_CLOCK_HHMM : null);
  const hostBedTime = validClockNumber(reads?.hostBedTime) ? reads.hostBedTime : null;
  const passOut = passOutEvidence(receipts);
  const effectiveCause = reads?.companionCause ?? (earlyPassOut ? NIGHT_CAUSE_PASS_OUT : null);
  const passedOut =
    effectiveCause === NIGHT_CAUSE_PASS_OUT || passOut.crossings.length > 0 || passOut.refusals.length > 0;
  const bedTime = recordedHour ?? companionBedTime ?? hostBedTime;
  // THE SOURCE NAMES THE INSTRUMENT, not the subject. `"companion"` was the old word and it collapsed a receipt read on
  // the game thread and the runner's own observation of the day's close into one label - two instruments, one name.
  const bedTimeSource =
    recordedHour !== null
      ? NIGHT_HOUR_SOURCE.sleepReceipt
      : companionBedTime !== null
        ? (reads?.companionBedTimeSource ?? NIGHT_HOUR_SOURCE.preCrossingClock)
        : hostBedTime !== null
          ? NIGHT_HOUR_SOURCE.hostPlayerRecord
          : null;
  return Object.freeze({
    bedTime,
    bedTimeSource,
    passedOut,
    dayOf: reads?.companionDay ?? reads?.hostDay ?? null,
    // WHAT SUPPORTS THE PASS-OUT, published beside it for the same reason every other reader here publishes its count: a
    // `true` nobody can trace is the fabrication this record exists to stop, in the other direction.
    passOutWitnesses: Object.freeze({
      refusals: passOut.refusals.length,
      crossings: passOut.crossings.length,
      cause: effectiveCause,
    }),
  });
}

/**
 * THE ONE VERDICT A FINISHED RUN MAY PUBLISH.
 *
 * <p>
 * `state` and `reasonCode` are one answer, so they are composed once. They were composed twice - `state` from the blocking
 * gates and the slices, `reasonCode` from the day and the slices - and `multiplayer-loop-b7aa8017` therefore published
 * `state: "blocked"` beside `reasonCode: "all_four_slices_passed"`: a blocking gate could not be judged, and the reason
 * named a pass. The four slices passing is a FACT ABOUT THE SLICES and it is published as `allSlicesPassed`.
 * </p>
 *
 * <p>
 * The reason names the thing that stopped the run, in the order a reader needs it: a placement refusal, a failed day, a
 * blocking gate (failed, then unjudged), a slice that did not pass, and only then the all-clear. An unmeasured gate that
 * carries a preference's weight blocks nothing and is already published in `advisoryGates`.
 * </p>
 */
export function resolvePairedRunVerdict({
  placementRejectionReason = null,
  slices = [],
  dayFailureReason = null,
  failedGate = null,
  notMeasuredGates = [],
} = {}) {
  const blockingUnjudged = (Array.isArray(notMeasuredGates) ? notMeasuredGates : []).find(
    (entry) => entry?.severity !== "advisory",
  );
  const blockingGate =
    failedGate ??
    (blockingUnjudged === undefined
      ? null
      : Object.freeze({ gateId: blockingUnjudged.gateId, reason: blockingUnjudged.reason ?? null }));
  const unpasedSlice = (Array.isArray(slices) ? slices : []).find((entry) => entry?.state !== "passed");
  const allSlicesPassed = (Array.isArray(slices) ? slices : []).every((entry) => entry?.state === "passed");
  const gapGate = failedGate === null ? blockingGate : null;
  const state =
    placementRejectionReason !== null || failedGate !== null || dayFailureReason !== null
      ? "failed"
      : gapGate !== null || unpasedSlice !== undefined
        ? "blocked"
        : "passed";
  const failedReason =
    failedGate === null
      ? null
      : `dialogue_gate_failed:${String(failedGate.gateId)}:${String(failedGate.reason ?? "no_reason")}`;
  const unjudgedReason =
    gapGate === null
      ? null
      : `dialogue_gate_not_judged:${String(gapGate.gateId)}:${String(gapGate.reason ?? "no_reason")}`;
  const sliceReason =
    unpasedSlice === undefined ? null : (unpasedSlice.reasonCode ?? `slice_not_passed:${String(unpasedSlice.slice)}`);
  const reasonCode =
    [placementRejectionReason, dayFailureReason, failedReason, unjudgedReason, sliceReason].find(
      (entry) => entry !== null && entry !== undefined,
    ) ?? ALL_SLICES_PASSED;
  return Object.freeze({ state, reasonCode, blockingGate, allSlicesPassed });
}

/**
 * WHY A PUBLISHED REPORT CANNOT SAY BOTH THINGS, or `null` when it says one.
 *
 * The gate's question is not "was the run good" - that is `state` - but "can a reader take `reasonCode` at face value", and
 * the two answers above are the only shapes where they disagree today. `severity` is read rather than a code prefix: the
 * weight of a gate's code is declared in `dialogue-gates.mjs`, and a prefix here would be a second and silent copy of it.
 */
export function reportVerdictContradiction(report) {
  const state = report?.state ?? null;
  const reasonCode = report?.reasonCode ?? null;
  if (state === null || reasonCode === null) return null;
  const blockingUnjudged = (Array.isArray(report?.notMeasuredGates) ? report.notMeasuredGates : []).filter(
    (entry) => entry?.severity !== "advisory",
  );
  const slices = Array.isArray(report?.slices) ? report.slices : [];
  const unpasedSlice = slices.find((entry) => entry?.state !== "passed") ?? null;
  if (state === "passed") return null;
  const gateContradiction = () =>
    Object.freeze({
      code: "verdict_names_a_pass_beside_a_gate_the_run_could_not_judge",
      detail:
        `state=${String(state)} reasonCode=${String(reasonCode)} but gate(s) ` +
        `${blockingUnjudged.map((entry) => `${String(entry.gateId)}:${String(entry.reason)}`).join(",")} ` +
        "could not be judged; the reason must name that gate and the slices must be reported as `allSlicesPassed`",
    });
  const sliceContradiction = () =>
    Object.freeze({
      code: "verdict_names_a_pass_beside_a_slice_that_did_not_pass",
      detail: `state=${String(state)} reasonCode=${String(reasonCode)} but slice ${String(unpasedSlice.slice)} is ${String(unpasedSlice.state)}`,
    });
  const stateContradiction = () =>
    Object.freeze({
      code: "verdict_names_a_pass_beside_a_state_that_is_not_one",
      detail: `state=${String(state)} with reasonCode=${String(reasonCode)}`,
    });
  if (reasonCode === ALL_SLICES_PASSED) {
    if (blockingUnjudged.length > 0) return gateContradiction();
    if (unpasedSlice !== null) return sliceContradiction();
    return stateContradiction();
  }
  if (state === "blocked") {
    if (blockingUnjudged.length > 0) {
      const gate = blockingUnjudged[0];
      const namedReason = `dialogue_gate_not_judged:${String(gate.gateId)}:${String(gate.reason ?? "no_reason")}`;
      return reasonCode === namedReason ? null : gateContradiction();
    }
    if (unpasedSlice !== null) {
      const namedReason = unpasedSlice.reasonCode ?? `slice_not_passed:${String(unpasedSlice.slice)}`;
      return reasonCode === namedReason ? null : sliceContradiction();
    }
    return stateContradiction();
  }
  return null;
}

/**
 * WHY A RECORD MAY NOT SAY `passedOut: false`, or `null` when the run never witnessed one.
 *
 * The contradiction is between two fields of the same record plus the receipts behind it, so it is decided from those three
 * and nothing else. `witnesses` is published on the finding because the message has to be actionable: a reader who is told
 * only that the flag is wrong cannot tell whether the run was misread or the receipt was.
 */
export function recordPassOutContradiction({ record, receipts } = {}) {
  if (record === null || record === undefined) return null;
  if (record.passedOut === true) return null;
  const evidence = passOutEvidence(receipts);
  const watched = evidence.refusals.length + evidence.crossings.length;
  if (watched === 0) return null;
  return Object.freeze({
    code: "record_denies_a_pass_out_the_run_witnessed",
    detail:
      `passedOut=${String(record.passedOut)} but the run published ${String(evidence.refusals.length)} refusal(s) ` +
      `(${PASS_OUT_REFUSAL}) and ${String(evidence.crossings.length)} crossing(s) (entered_via=${PASS_OUT_ENTRY}); ` +
      "the field must be derived from them, never written",
    witnesses: watched,
  });
}

/** Reconstructs a settled co-op night from ReadyCheckDialog + day_started rollover when an interrupted sleep plan lost its receipt. */
export function readReadyCheckRolloverNight({
  worldFacts = [],
  hostDayHint = null,
  bedTime = null,
  bedTimeSource = null,
} = {}) {
  if (!Number.isInteger(hostDayHint)) return null;
  const dayStarts = worldDayStartsFromFacts(worldFacts);
  if (!dayStarts.includes(hostDayHint + 1)) return null;
  let sawReadyCheck = false;
  let presentedHour = null;
  let dismissedHour = null;
  for (const fact of Array.isArray(worldFacts) ? worldFacts : []) {
    const serialized = JSON.stringify(fact ?? null);
    if (!/ReadyCheckDialog/u.test(serialized)) continue;
    sawReadyCheck = true;
    const kind = String(fact?.semanticKind ?? fact?.kind ?? "");
    const clock = parseClockHhmmField(fact?.gameTime ?? fact?.worldFactPayload?.gameTime);
    if (clock === null) continue;
    if (kind === "modal_presented" || kind === "ReadyCheckDialog") presentedHour = clock;
    else if (kind === "modal_dismissed" && dismissedHour === null) dismissedHour = clock;
  }
  if (!sawReadyCheck) return null;
  const effectiveBedTime = presentedHour ?? dismissedHour ?? bedTime ?? null;
  const effectiveSource =
    presentedHour !== null || dismissedHour !== null
      ? NIGHT_HOUR_SOURCE.preCrossingClock
      : effectiveBedTime === null
        ? null
        : (bedTimeSource ?? NIGHT_HOUR_SOURCE.preCrossingClock);
  return Object.freeze({
    day: hostDayHint,
    cause: NIGHT_CAUSE_SLEEP,
    bedTime: effectiveBedTime,
    bedTimeSource: effectiveSource,
    bedTimeAbsent: effectiveBedTime === null ? "no_clock_reading_before_the_crossing" : null,
  });
}

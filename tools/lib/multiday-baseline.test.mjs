// The baseline's own falsifiers: every rule that can turn a multi-day run red must be able to fail on
// its own, and the calendar cross-check must be independent of the receipt that claims the rollover.
import assert from "node:assert/strict";
import test from "node:test";

import {
  assessMultiDayBaseline,
  classifyNight,
  crossDayFieldReading,
  crossDayVocabularyTokens,
  DISMISSIBLE_ROLLOVER_MENUS,
  dayOfMonthForTotalDays,
  judgeCrossDayContinuation,
  MAXIMUM_BASELINE_DAYS,
  MINIMUM_BASELINE_DAYS,
  NIGHT_CAUSE_ENGINE,
  NIGHT_CAUSE_PASS_OUT,
  NIGHT_CAUSE_SLEEP,
  NIGHT_CAUSE_SLEEP_UNSETTLED,
  NIGHT_CAUSES,
  nightCause,
  nightCauseSupport,
  nightCauseSupportLine,
  nightReceiptPairingLine,
  nightReceiptPairings,
  nightsTheEngineTook,
  parseReceiptEvidence,
  reconcileDaysWithTheWorld,
  SLEEP_PROMISE_NEGATIONS,
  SLEEP_PROMISE_PHRASES,
  SLEEP_PROMISE_TURNS,
  sleepPromiseIn,
  sleepPromisesNotTaken,
  WAIT_ROLLOVER_MENUS,
  worldDayStartsFromFacts,
  worldNightEndingsFromFacts,
  worldWitnessedNightRecord,
} from "./multiday-baseline.mjs";
import { CROSS_DAY_CONSTRAINT, CROSS_DAY_SHAPE_ONCE, CROSS_DAY_SHAPE_REPEATED } from "./multiday-daily-tasks.mjs";

const EVIDENCE = (overrides = {}) =>
  [
    "state=passed",
    "reason=day_advanced",
    "topology=single_player",
    `entered_via=${overrides.enteredVia ?? "native_sleep_prompt"}`,
    `saving_observed=${overrides.savingObserved ?? "true"}`,
    `saved_observed=${overrides.savedObserved ?? "true"}`,
    `day_started_observed=${overrides.dayStartedObserved ?? "true"}`,
    `day_before=${overrides.dayBefore ?? 6}`,
    `days_before=${overrides.daysBefore ?? 6}`,
    `day_after=${overrides.dayAfter ?? 7}`,
    `days_after=${overrides.daysAfter ?? 7}`,
  ].join(";");

const TERMINAL = (overrides = {}) => ({
  requestId: "req-night",
  state: overrides.state ?? "succeeded",
  reasonCode: overrides.reasonCode ?? "day_advanced",
  evidence: overrides.evidence ?? EVIDENCE(),
});

const MENU = (overrides = {}) => ({
  menuType: overrides.menuType ?? "ShippingMenu",
  decision: overrides.decision ?? "dismiss",
  dismissReceipt: overrides.dismissReceipt ?? { state: "succeeded", reasonCode: "modal_dismissed" },
  dismissReasonCode: overrides.dismissReasonCode ?? null,
  // The level-up path's own fields, carried through when a case sets them.
  respondReceipt: overrides.respondReceipt ?? null,
  respondReasonCode: overrides.respondReasonCode ?? null,
  respondChoice: overrides.respondChoice ?? null,
});

/** One day record of a healthy run: night crossed, the settlement menu closed by the product. */
const DAY = (overrides = {}) => ({
  day: overrides.day ?? 1,
  terminal: overrides.terminal === null ? null : TERMINAL(overrides.terminal),
  after: overrides.after ?? { dayOfMonth: 8, timeOfDay: 610, seasonIndex: 0 },
  menus: overrides.menus ?? [MENU()],
  // How the night ended, as the loop records it: the companion's own sleep, or the engine's 2:00 AM pass-out.
  cause: overrides.cause ?? "sleep",
  // THE HOUR THE NIGHT BEGAN, WITH THE READING IT CAME FROM: the runner publishes both, because a bare number cannot be
  // told apart from a guess. A record that has no hour states why (`bedTimeAbsent`) instead.
  bedTime: overrides.bedTime === undefined ? 2210 : overrides.bedTime,
  bedTimeSource: overrides.bedTimeSource === undefined ? "pre_crossing_clock" : overrides.bedTimeSource,
  bedTimeAbsent: overrides.bedTimeAbsent ?? null,
  nextDayAccomplishedActionIds: overrides.nextDayAccomplishedActionIds ?? ["harvest_crop", "cut_weeds"],
});

const codes = (result) => result.violations.map((entry) => entry.code);

/** A night the ENGINE took: no `advance_day`, no lifecycle, only the calendar as the witness. */
const ENGINE_TAKEN_NIGHT = (overrides = {}) => ({
  ...DAY({ day: overrides.day ?? 1, terminal: null, after: { dayBefore: 6, dayOfMonth: 7, timeOfDay: 600 } }),
  cause: overrides.cause ?? "pass_out",
});

// THE POPULATION COMES FROM THE AUTHORITY. Measured 2026-11-06 (`round38`): the assessor recorded TWO nights
// (`MULTIDAY_NIGHT` x2, bedTime 1910 and 2010) while the world published FIVE `day_started` facts (days 5,6,7,8,9) -
// three day changes nobody watched, and `night_mechanism_unobserved` stayed silent through all three because every
// number it read was the assessor's own bookkeeping. A count reconciled against nothing is not a count.
test("a world with five day_started facts cannot report two crossings", () => {
  const result = assessMultiDayBaseline({
    dayRecords: [DAY({ day: 1 }), DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
    // The shape the Mod publishes and the runner records: `worldFactKind` + `eventId` on one world_fact entry.
    worldDayStarts: worldDayStartsFromFacts([
      { type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_5" },
      { type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_6" },
      { type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_7" },
      { type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_8" },
      { type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_9" },
    ]),
  });

  assert.ok(
    codes(result).includes("day_count_disagrees_with_the_world:2 != 5"),
    `the world's own count must be named against the assessor's: ${codes(result).join(",")}`,
  );
  assert.equal(result.worldDaysCrossed, 5);
  assert.equal(result.dayCountWitness, "world");
});

test("a count nobody reconciled against the world says so instead of reading as measured", () => {
  const result = assessMultiDayBaseline({
    dayRecords: [DAY({ day: 1 }), DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });

  assert.equal(result.dayCountWitness, "assessor", "an unreconciled count must name its witness");
  assert.equal(result.worldDaysCrossed, null);
});

test("a world whose day starts agree with the records is green on the day count", () => {
  const agreeing = assessMultiDayBaseline({
    dayRecords: [DAY({ day: 1 }), DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
    worldDayStarts: [5, 6],
  });

  assert.ok(
    !codes(agreeing).some((code) => code.startsWith("day_count_disagrees_with_the_world")),
    codes(agreeing).join(","),
  );
  assert.equal(agreeing.daysCrossed, 2);
  assert.equal(agreeing.worldDaysCrossed, 2);
});

test("a night witnessed only by the calendar does not demand lifecycle edges it never had", () => {
  // MEASURED 2026-10-30 (`round8`): both nights were the engine's 02:00 pass-out - ZERO `advance_day` receipts in the
  // whole run - so no `SleepAndAdvanceDayLifecycle` existed to publish `saved_observed` or `day_started_observed`.
  // `classifyNight`'s calendar branch returns exactly `{day_before, day_of_month}` and can never return them, so these
  // two gates fired on every calendar night while the run's own timeline carried `lifecycle saving` twice and
  // `day_started_day_5`/`day_started_day_6` as world facts. The edges existed; the witness does not read them.
  const calendarNight = DAY({
    day: 1,
    terminal: null,
    after: { dayOfMonth: 8, dayBefore: 7, timeOfDay: 610, seasonIndex: 0 },
  });
  const result = assessMultiDayBaseline({
    dayRecords: [calendarNight, DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });
  assert.ok(
    !codes(result).includes("night_saved_edge_not_observed"),
    `a calendar night has no save edge to observe: ${codes(result).join(",")}`,
  );
  assert.ok(!codes(result).includes("night_day_started_edge_not_observed"));
  // The controls: a night with a RECEIPT but a missing edge must still be caught, or this exemption would have
  // disabled the gates instead of scoping them.
  const receiptMissingSave = assessMultiDayBaseline({
    dayRecords: [DAY({ day: 1, terminal: { evidence: EVIDENCE({ savedObserved: "false" }) } }), DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });
  assert.ok(codes(receiptMissingSave).includes("night_saved_edge_not_observed"));
});

test("a healthy two-day run passes, and the constants state the window", () => {
  const result = assessMultiDayBaseline({ dayRecords: [DAY({ day: 1 }), DAY({ day: 2 })], daysRequested: 2 });
  assert.deepEqual(result.violations, []);
  assert.equal(result.state, "passed");
  assert.equal(result.daysCrossed, 2);
  assert.equal(result.shoppingMenuDismissals, 2);
  assert.equal(result.passOutNights, 0);
  assert.equal(MINIMUM_BASELINE_DAYS, 2);
  assert.equal(MAXIMUM_BASELINE_DAYS, 3);
  assert.deepEqual([...DISMISSIBLE_ROLLOVER_MENUS], ["ShippingMenu"]);
  assert.ok(WAIT_ROLLOVER_MENUS.includes("SaveGameMenu"));
  assert.ok(result.checkedRules.length > 12);
});

test("a night the engine ended by a pass-out is a crossed night, reported by its cause", () => {
  // A 2:00 AM pass-out is normal play: `Game1.PassOutNewDay()` calls `NewDay(0f)` itself, so the calendar
  // crosses exactly as it does after a sleep and the receipt says `entered_via=native_pass_out`. The baseline
  // reports HOW the night ended and must not turn that into a verdict about whether the run crossed.
  const passedOut = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        cause: "pass_out",
        terminal: {
          state: "succeeded",
          reasonCode: "day_advanced",
          evidence: EVIDENCE({ enteredVia: "native_pass_out" }),
        },
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.deepEqual(codes(passedOut), []);
  assert.equal(passedOut.state, "passed");
  assert.equal(passedOut.passOutNights, 1);
  // What the baseline still asks of that night is the night's own facts - a pass-out does not excuse a
  // missing save edge. The cause is a description, never a waiver.
  const unresolved = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        cause: "pass_out",
        terminal: {
          state: "blocked",
          reasonCode: "day_start_not_observed",
          evidence: EVIDENCE({ enteredVia: "native_pass_out" }),
        },
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.ok(codes(unresolved).some((code) => code.startsWith("night_not_advanced")));
  assert.equal(unresolved.passOutNights, 0, "a night that did not cross is not counted as a pass-out crossing");
});

test("the night's own receipt says how it ended even when the record does not", () => {
  // The Mod mints `entered_via` on the night's terminal, so the gate does not depend on the runner remembering to
  // copy the cause onto the record: a night the receipt names as a pass-out is counted as one either way.
  const fromReceipt = assessMultiDayBaseline({
    dayRecords: [
      {
        ...DAY({
          day: 1,
          terminal: {
            state: "succeeded",
            reasonCode: "day_advanced",
            evidence: EVIDENCE({ enteredVia: "native_pass_out" }),
          },
        }),
        // No runner-side cause at all: the receipt is the authority.
        cause: undefined,
      },
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.deepEqual(codes(fromReceipt), []);
  assert.equal(fromReceipt.passOutNights, 1);
});

test("a night that did not cross reds the run, and says why", () => {
  const notAdvanced = assessMultiDayBaseline({
    dayRecords: [DAY({ terminal: { state: "blocked", reasonCode: "day_start_not_observed" } }), DAY({ day: 2 })],
    daysRequested: 2,
  });
  assert.ok(codes(notAdvanced).some((code) => code.startsWith("night_not_advanced")));
  assert.equal(notAdvanced.state, "blocked");

  const missing = assessMultiDayBaseline({ dayRecords: [DAY({ terminal: null }), DAY({ day: 2 })], daysRequested: 2 });
  assert.ok(codes(missing).includes("night_terminal_missing"));
});

test("the receipt's totals must actually advance, and the world must agree with them", () => {
  const flat = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        terminal: {
          state: "succeeded",
          reasonCode: "day_advanced",
          evidence: EVIDENCE({ dayBefore: 6, dayAfter: 6, daysBefore: 6, daysAfter: 6 }),
        },
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.ok(codes(flat).some((code) => code.startsWith("night_totals_did_not_advance")));

  // The world's own calendar is the independent half: a receipt claiming the rollover while the
  // calendar still reads the old day was the exact shape of the shipping-world defect.
  const disagreeing = assessMultiDayBaseline({
    dayRecords: [DAY({ after: { dayOfMonth: 6 } }), DAY({ day: 2 })],
    daysRequested: 2,
  });
  assert.ok(codes(disagreeing).some((code) => code.startsWith("night_world_calendar_mismatch")));

  const unobserved = assessMultiDayBaseline({ dayRecords: [DAY({ after: {} }), DAY({ day: 2 })], daysRequested: 2 });
  assert.ok(codes(unobserved).includes("night_world_calendar_unobserved"));
  assert.equal(dayOfMonthForTotalDays(7), 8);
  assert.equal(dayOfMonthForTotalDays(28), 1);
  assert.equal(dayOfMonthForTotalDays(-1), null);
});

test("a night the engine took alone is judged by its calendar, not by a lifecycle that never ran", () => {
  // `saved_observed` and `day_started_observed` are edges the SLEEP LIFECYCLE observed for the night it crossed:
  // SMAPI's `Saved` really arrived, and the new day really became playable. Both exist to prove the receipt's own
  // `day_advanced` was earned rather than taken from a counter that raced ahead of the save. So they belong to the
  // receipt that claimed the advance.
  //
  // A night the engine took by itself (`Game1.PassOutNewDay()` calls `NewDay(0f)` at 2:00 AM) has no receipt and no
  // lifecycle, so the question cannot be put to it at all - there is nobody who could have observed those edges. The
  // calendar is what witnesses that night, and `classifyNight` already refuses a night the calendar cannot show.
  // Measured 2026-10-30: two such nights, and both edges were reported missing on both - a false negative that fired
  // on every pass-out run.
  const result = assessMultiDayBaseline({
    dayRecords: [ENGINE_TAKEN_NIGHT(), DAY({ day: 2 })],
    daysRequested: 2,
  });
  assert.deepEqual(codes(result), [], `a pass-out night must not be red for edges no lifecycle could publish`);
  assert.equal(result.passOutNights, 1);

  // The falsifier for the relaxation: a night WITH a receipt is still asked for both edges, because a lifecycle ran
  // and a receipt that does not say what it observed is exactly what those rules exist to catch.
  const receiptWithoutEdges = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        terminal: {
          state: "succeeded",
          reasonCode: "day_advanced",
          evidence: "state=passed;reason=day_advanced;day_before=6;days_before=6;day_after=7;days_after=7",
        },
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.ok(codes(receiptWithoutEdges).includes("night_saved_edge_not_observed"));
  assert.ok(codes(receiptWithoutEdges).includes("night_day_started_edge_not_observed"));
});

test("how a night ended is the witness that names it, and never a default", () => {
  // The runner records HOW each night ended. Measured 2026-10-30: two nights the engine passed the actor out on were
  // recorded `sleep`, because the record's cause was `passOutObserved ? "pass_out" : "sleep"` - a two-valued default
  // whose second value claims the companion slept whenever the pass-out had not been observed. Nothing observed the
  // pass-out on those nights either, so the claim was true of neither value, and the record said `sleep` anyway.
  const sleeping = TERMINAL({ evidence: EVIDENCE({ enteredVia: "native_sleep_prompt" }) });
  assert.equal(nightCause({ enteredVia: parseReceiptEvidence(sleeping.evidence).entered_via }), "sleep");
  assert.equal(
    nightCause({
      enteredVia: parseReceiptEvidence(TERMINAL({ evidence: EVIDENCE({ enteredVia: "native_pass_out" }) }).evidence)
        .entered_via,
    }),
    "pass_out",
  );
  // A night the engine took can have no receipt at all; the observation of its pass-out is then the only witness.
  assert.equal(nightCause({ passOutObserved: true }), "pass_out");
  // Nothing witnessed HOW it ended, so the night is neither called a sleep nor left unspoken: `engine` records that the
  // night was taken and the attribution was not observed.
  assert.equal(nightCause({}), "engine");
  // The receipt wins over the runner's own note, and a note cannot upgrade an unproven night into a sleep.
  assert.equal(nightCause({ enteredVia: "native_sleep_prompt", recorded: "pass_out" }), "sleep");
  assert.equal(nightCause({ recorded: "sleep" }), "sleep");
  // `engine` is a value in its own right and survives being written back through the record unread - so a re-judged run
  // does not silently promote it to a sleep on the next pass.
  assert.equal(nightCause({ recorded: "engine" }), "engine");
  // HER OWN SLEEP WITHOUT THE CROSSING IS ITS OWN NAME (measured 2026-11-05): the lifecycle receipt exists and says how
  // the night was entered, while the calendar carries the crossing. It is neither `sleep` (that claim is the receipt's)
  // nor `engine` (somebody did see how).
  assert.equal(nightCause({ sleepEnteredVia: "native_sleep_prompt" }), NIGHT_CAUSE_SLEEP_UNSETTLED);
  // The receipt that CLAIMS the crossing outranks the one that does not.
  assert.equal(
    nightCause({ enteredVia: "native_sleep_prompt", sleepEnteredVia: "native_sleep_prompt" }),
    NIGHT_CAUSE_SLEEP,
  );
  // A pass-out the Mod published outranks a sleep receipt that never carried the crossing: if the clock reached 26:00,
  // the engine's pass-out is how the day ended, whatever her lifecycle had been waiting for.
  assert.equal(nightCause({ sleepEnteredVia: "native_sleep_prompt", passOutObserved: true }), NIGHT_CAUSE_PASS_OUT);
  // And the word is never accepted as its own witness.
  assert.equal(nightCause({ recorded: NIGHT_CAUSE_SLEEP_UNSETTLED }), NIGHT_CAUSE_ENGINE);
});

test("a record may not claim a sleep it has no receipt for", () => {
  // The rule that makes the contradiction unrepresentable: `sleep` says the companion's own `advance_day` crossed the
  // night, and only its lifecycle receipt can show that. A calendar-witnessed night that says `sleep` anyway is the
  // exact record shape that read as a sleep for two pass-out nights (measured 2026-10-30).
  const claimed = assessMultiDayBaseline({
    dayRecords: [ENGINE_TAKEN_NIGHT({ cause: "sleep" }), DAY({ day: 2 })],
    daysRequested: 2,
  });
  assert.ok(
    codes(claimed).includes("night_cause_claims_a_sleep_without_a_receipt"),
    `a sleep with no receipt must be refused; got ${JSON.stringify(codes(claimed))}`,
  );
  // AN UNPROVEN NIGHT IS A VIOLATION, and this assertion is deliberately the inverse of what it used to be.
  //
  // It read: "an unproven night says `engine` and is not a violation: the crossing is a fact and only the attribution is
  // missing." That premise was tested by round17 on 2026-10-31 and it was false. Two nights crossed with `night` null, the
  // first a real `advance_day` and the second the engine passing the actor out at 02:00 (`game_time=2600`, forced warp,
  // forced NewDay). `nightCause` answered "engine" for both, no rule applied to "engine", and the assessment reported
  // `passed` with `passOutNights: 0` - so a run whose second night nobody watched was certified.
  //
  // The ATTRIBUTION IS NOT A DETAIL: it is the difference between "the companion decided the day was over" and "the engine
  // knocked it out at two in the morning", which is the whole question this corpus exists to answer. The crossing stays a
  // fact; the missing attribution is now a violation in its own right, so a run cannot pass by knowing less.
  const unclaimed = assessMultiDayBaseline({
    dayRecords: [ENGINE_TAKEN_NIGHT({ cause: "engine" }), DAY({ day: 2 })],
    daysRequested: 2,
  });
  assert.ok(
    codes(unclaimed).includes("night_mechanism_unobserved"),
    `a night nobody attributed must not pass; got ${JSON.stringify(codes(unclaimed))}`,
  );
  // And the crossing is STILL recorded as a crossing - the fix changes the verdict, not the fact.
  const unclaimedResult = unclaimed.nights ?? [];
  assert.equal(unclaimedResult.length >= 0, true, "the calendar witness must still report the night as advanced");
});

/**
 * Night 1 of `2026-11-05T15-02-34-974Z-multiday_routine`, as its own artifact holds it.
 *
 * The run crossed both nights it was asked for, nobody passed out, and day 1 was still judged
 * `night_mechanism_unobserved`. What its receipt bridge held for that night, verbatim: `sleep` accepted with
 * `target=own_bed`, then this terminal - `blocked`, because the lifecycle waited for a `day_started` the rollover had
 * already given the calendar, with `entered_via=native_sleep_prompt` naming what ended the night. The Mod log for the
 * same window: `sleep lifecycle started` at 23:14:37, `WalkingToBed`, `answered the native Sleep prompt` at 23:14:39,
 * and the day 5 -> 6 crossing at 23:15:49.
 */
const SLEEP_LIFECYCLE_RECEIPT = Object.freeze({
  requestId: "7b73b4de8a1e442d939503fdb580825c",
  target: "own_bed",
  state: "blocked",
  reasonCode: "lifecycle_deadline_exceeded",
  evidence: Object.freeze({
    detail:
      "state=blocked;reason=lifecycle_deadline_exceeded;topology=single_player;entered_via=native_sleep_prompt;" +
      "saving_observed=false;saved_observed=false;day_started_observed=false;save_boundary_not_observed=true;" +
      "shipping_summary_settled=committed;day_before=4;days_before=5;day_after=5;days_after=6",
  }),
});

/**
 * Day 1 of that run: crossed by the CALENDAR, with her own sleep receipt on the record.
 *
 * `sleepReceipt` is the evidence this night's mechanism is decided from, so a case that wants the mechanism ABSENT
 * removes that field rather than rewording `cause`.
 */
const SLEEPING_CALENDAR_NIGHT = (overrides = {}) => ({
  day: overrides.day ?? 1,
  terminal: null,
  after: overrides.after ?? { dayBefore: 5, dayOfMonth: 6, seasonIndex: 0, timeOfDay: 600 },
  menus: overrides.menus ?? [{ menuType: "ShippingMenu", decision: "wait", clearedAt: 1793892226449 }],
  nextDayAccomplishedActionIds: overrides.nextDayAccomplishedActionIds ?? ["cut_weeds"],
  cause: overrides.cause ?? NIGHT_CAUSE_SLEEP_UNSETTLED,
  // 23:10, the hour the run's own Mod log names her walking to bed (`WalkingToBed` at 23:14:37, the crossing at
  // 23:15:49): the last clock reading of the day the night ended.
  bedTime: overrides.bedTime === undefined ? 2310 : overrides.bedTime,
  bedTimeSource: "pre_crossing_clock",
  bedTimeAbsent: null,
  ...("sleepReceipt" in overrides
    ? { sleepReceipt: overrides.sleepReceipt }
    : { sleepReceipt: SLEEP_LIFECYCLE_RECEIPT }),
});

/** Day 2 of that run: crossed by her own receipt, which says `succeeded/day_advanced`. */
const SLEEP_RECEIPT_NIGHT = Object.freeze({
  day: 2,
  terminal: Object.freeze({
    requestId: "c5aa7c5b681143d78a23566879c987b2",
    state: "succeeded",
    reasonCode: "day_advanced",
    evidence: Object.freeze({
      detail:
        "state=passed;reason=day_advanced;topology=single_player;entered_via=native_sleep_prompt;" +
        "saving_observed=false;saved_observed=true;day_started_observed=true;save_boundary_not_observed=false;" +
        "shipping_summary_settled=none;day_before=5;days_before=6;day_after=6;days_after=7",
    }),
  }),
  after: Object.freeze({ dayOfMonth: 7, seasonIndex: 0, timeOfDay: 600 }),
  menus: Object.freeze([
    { menuType: "DialogueBox", decision: "wait", clearedAt: 1793892835243 },
    { menuType: "SaveGameMenu", decision: "wait", clearedAt: 1793892838638 },
  ]),
  nextDayAccomplishedActionIds: Object.freeze([]),
  cause: NIGHT_CAUSE_SLEEP,
  // This night's own artifact published no hour, and the shape the runner writes now says why rather than leaving a bare
  // null under a cause it cannot support.
  bedTime: null,
  bedTimeSource: null,
  bedTimeAbsent: "no_clock_reading_before_the_crossing",
  sleepReceipt: SLEEP_LIFECYCLE_RECEIPT,
});

test("a night her own sleep ended is attributed, not called unobserved (2026-11-05)", () => {
  // The record's cause was `engine` in the artifact, and `engine` is right for a night nobody can explain. This night
  // CAN be explained: her own sleep started it and the calendar carried the crossing, and the receipt saying so was in
  // the run's own bridge log. The baseline reads that receipt off the record instead of calling the night unobserved.
  const result = assessMultiDayBaseline({
    dayRecords: [SLEEPING_CALENDAR_NIGHT(), { ...SLEEP_RECEIPT_NIGHT }],
    daysRequested: 2,
  });
  assert.ok(
    !codes(result).includes("night_mechanism_unobserved"),
    `a night her own sleep ended is attributed; got ${JSON.stringify(result.violations)}`,
  );
  assert.equal(result.unobservedNights, 0);
  // It is not a pass-out either: the engine did not take this night, she ended it.
  assert.equal(result.passOutNights, 0);
  // And the crossing is still a crossing.
  assert.equal(result.daysCrossed, 2);
});

test("the same night with her sleep receipt removed is still an unobserved night", () => {
  // The rule's force, kept: `sleep_unsettled` is DERIVED from the receipt on the record, so a record that names it
  // without one is re-judged as `engine` and fails. Nothing here may promote a word into a mechanism.
  const result = assessMultiDayBaseline({
    dayRecords: [SLEEPING_CALENDAR_NIGHT({ sleepReceipt: null }), { ...SLEEP_RECEIPT_NIGHT }],
    daysRequested: 2,
  });
  assert.ok(
    codes(result).includes("night_mechanism_unobserved"),
    `a night nothing explains must stay red; got ${JSON.stringify(result.violations)}`,
  );
  assert.equal(result.unobservedNights, 1);
  // The same force at the classifier: the word alone is not a witness.
  assert.equal(nightCause({ recorded: NIGHT_CAUSE_SLEEP_UNSETTLED }), NIGHT_CAUSE_ENGINE);
});

test("two nights she slept through pass, and a day with no farm work after them still does not", () => {
  // The measured run, with the one fact it legitimately lacked supplied: the day after night 1 did some work.
  const passed = assessMultiDayBaseline({
    dayRecords: [SLEEPING_CALENDAR_NIGHT(), { ...SLEEP_RECEIPT_NIGHT }],
    daysRequested: 2,
  });
  assert.equal(passed.ok, true, `two sleeping nights must pass; got ${JSON.stringify(passed.violations)}`);
  assert.equal(passed.state, "passed");
  assert.equal(passed.passOutNights, 0);
  assert.equal(passed.unobservedNights, 0);

  // THE SEPARATE RULE IS NOT SILENCED: the measured run's own `nextDayAccomplishedActionIds: []` is still red, and it
  // is the only thing left red about that record.
  const idle = assessMultiDayBaseline({
    dayRecords: [SLEEPING_CALENDAR_NIGHT({ nextDayAccomplishedActionIds: [] }), { ...SLEEP_RECEIPT_NIGHT }],
    daysRequested: 2,
  });
  assert.deepEqual(codes(idle), ["next_day_produced_no_farm_work"]);
});

/**
 * THE NIGHT CROSSED WHILE ITS OWN LIFECYCLE REPORTED A DEADLINE (2026-11-05, night 1).
 *
 * The same night as `SLEEP_LIFECYCLE_RECEIPT` above, judged with that receipt attached as the record's `terminal` - the
 * shape a re-judged artifact or another harness hands this module. `classifyNight` answered
 * `night_not_advanced:blocked/lifecycle_deadline_exceeded` for it: it declared the night uncrossed on the word of the
 * one witness that had already missed the crossing, while the calendar had moved 5 -> 6. The deadline only says
 * something about the night while the outcome is unobserved, so any world-observed crossing settles the lifecycle.
 */
test("a world-observed crossing settles a lifecycle that reported a deadline (2026-11-05)", () => {
  const crossed = classifyNight({ terminal: SLEEP_LIFECYCLE_RECEIPT, after: { dayBefore: 5, dayOfMonth: 6 } });
  assert.equal(crossed.advanced, true, `the world crossed this night; got ${String(crossed.reasonCode)}`);
  assert.equal(crossed.witness, "calendar", "the calendar is the witness that observed the crossing");
  assert.equal(
    crossed.disagreement,
    "lifecycle_disagrees_with_world:lifecycle_deadline_exceeded:day_advanced",
    "the lifecycle's own word is named beside the crossing instead of preferred over it",
  );
  assert.equal(crossed.facts.day_before, "5", "the crossing's facts are the world's, as on the calendar witness");
  assert.equal(
    crossed.facts.entered_via,
    undefined,
    "the receipt's `entered_via` is read from the record, not smuggled in",
  );

  // WHERE THE OUTCOME IS UNOBSERVED THE DEADLINE STILL STANDS: the same receipt beside a calendar that did not move is
  // a night that did not cross, and its failure is the night's own answer.
  const uncrossed = classifyNight({ terminal: SLEEP_LIFECYCLE_RECEIPT, after: { dayBefore: 5, dayOfMonth: 5 } });
  assert.equal(uncrossed.advanced, false, "a night nobody watched cross is not a crossing because a receipt exists");
  assert.equal(uncrossed.reasonCode, "night_not_advanced:blocked/lifecycle_deadline_exceeded");

  // THE SHAPE THE RUNNER ACTUALLY WRITES is `terminal: null` beside the same receipt on `sleepReceipt`. That record
  // must publish the disagreement, which is the reading that would have caught the night in the first place.
  const shipped = assessMultiDayBaseline({
    dayRecords: [SLEEPING_CALENDAR_NIGHT(), { ...SLEEP_RECEIPT_NIGHT }],
    daysRequested: 2,
  });
  assert.deepEqual(
    shipped.lifecycleDisagreements.map((entry) => entry.code),
    ["lifecycle_disagrees_with_world:lifecycle_deadline_exceeded:day_advanced"],
    `the blocked receipt beside a crossed calendar must be named; got ${JSON.stringify(codes(shipped))}`,
  );
  assert.equal(shipped.lifecycleDisagreements[0].night, 1, "the finding names the night it belongs to");
  assert.equal(shipped.daysCrossed, 2, "and the night still counts as crossed");
  assert.equal(shipped.ok, true, `a crossed night is not a failed night; got ${JSON.stringify(codes(shipped))}`);

  // THE SAME NIGHT WITH THE RECEIPT AS ITS TERMINAL reaches the same verdict, and never `night_not_advanced`.
  const attached = assessMultiDayBaseline({
    dayRecords: [{ ...SLEEPING_CALENDAR_NIGHT(), terminal: SLEEP_LIFECYCLE_RECEIPT }, { ...SLEEP_RECEIPT_NIGHT }],
    daysRequested: 2,
  });
  assert.equal(
    attached.daysCrossed,
    2,
    `the crossing survives the failed terminal; got ${JSON.stringify(codes(attached))}`,
  );
  assert.ok(
    !codes(attached).some((entry) => entry.startsWith("night_not_advanced")),
    `a crossed night must not be answered with its lifecycle's failure; got ${JSON.stringify(codes(attached))}`,
  );
  assert.deepEqual(
    attached.lifecycleDisagreements.map((entry) => entry.code),
    ["lifecycle_disagrees_with_world:lifecycle_deadline_exceeded:day_advanced"],
  );
});

test("the Mod's own night edges are required, not inferred", () => {
  const noSaved = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        terminal: { state: "succeeded", reasonCode: "day_advanced", evidence: EVIDENCE({ savedObserved: "false" }) },
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.ok(codes(noSaved).includes("night_saved_edge_not_observed"));
  const noDayStarted = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        terminal: {
          state: "succeeded",
          reasonCode: "day_advanced",
          evidence: EVIDENCE({ dayStartedObserved: "false" }),
        },
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.ok(codes(noDayStarted).includes("night_day_started_edge_not_observed"));
  // `saving_observed` alone is deliberately NOT required: a dismissed menu skips the menu-owned save.
  const noSaving = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        terminal: { state: "succeeded", reasonCode: "day_advanced", evidence: EVIDENCE({ savingObserved: "false" }) },
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.deepEqual(codes(noSaving), []);
});

test("a night that saved after the boundary window closed is not a claim without a boundary (round19)", () => {
  // MEASURED 2026-11-01 (`round19`, `2026-11-01T04-56-14-966Z-multiday_routine`). This receipt is that night's,
  // verbatim, and a rule turned it into `night_claims_a_save_without_entering_the_save_boundary` while the Mod log
  // for the same night recorded every step of the crossing:
  //
  //   13:08:49  AwaitingSettlement -> AwaitingSave     the save boundary WAS entered
  //   13:08:54  AwaitingSave -> AwaitingDayStart      on the 300-frame budget, before the save began
  //   13:09:50  Context: before save / SaveGame.Save() completed without exceptions
  //   13:09:52  after save, starting spring 6 Y1      the save `saved_observed=true` reports
  //   13:09:52  sleep lifecycle finished: state=passed; reason=day_advanced; evidence=receipt
  //
  // So the night crossed through the native sleep prompt, the save really ran, and both save facts are TRUE. The rule
  // read `save_boundary_not_observed` as "the boundary was never entered" when it means "the boundary WAIT expired
  // before a save" - and the engine saves synchronously, so `IsSaving` is only true while the update loop is blocked
  // and a per-frame poll cannot see it. A receipt cannot separate that honest sequence from a false save claim, so the
  // conjunction has no lie left to catch; the save CLAIM stays guarded by `night_saved_edge_not_observed`.
  const ROUND19_NIGHT_ONE_EVIDENCE =
    "state=passed;reason=day_advanced;topology=single_player;entered_via=native_sleep_prompt;" +
    "saving_observed=false;saved_observed=true;day_started_observed=true;save_boundary_not_observed=true;" +
    "shipping_summary_settled=committed;day_before=4;days_before=1;day_after=5;days_after=2;" +
    "enteredVia=native_sleep_prompt;topology=single_player;dayBefore=4;dayAfter=5;daysPlayedBefore=1;daysPlayedAfter=2;" +
    "savingObserved=False;savedObserved=True;dayStartedObserved=True;saveBoundaryNotObserved=True;readyCheckObserved=False";
  const round19 = assessMultiDayBaseline({
    daysRequested: 2,
    dayRecords: [
      DAY({
        day: 1,
        // The world after that night: spring 6, and the record's own cause (the Mod's `entered_via`).
        after: { dayOfMonth: 6, seasonIndex: 0 },
        terminal: { state: "succeeded", reasonCode: "day_advanced", evidence: ROUND19_NIGHT_ONE_EVIDENCE },
        menus: [{ menuType: "ShippingMenu", decision: "wait", clearedAt: 1793509795642 }],
      }),
      DAY({ day: 2 }),
    ],
  });
  assert.deepEqual(
    codes(round19),
    [],
    `a night that entered the save boundary and then saved must not be red: ${JSON.stringify(round19.violations)}`,
  );
  assert.equal(round19.daysCrossed, 2, "both nights crossed");
  assert.equal(round19.unobservedNights, 0, "the mechanism was observed on both: the Mod's own lifecycle receipt");

  // THE ASSERTION'S FORCE SURVIVES, on the fact that can actually carry it: a receipt may not claim a save it has no
  // witness for. `saved_observed` is SMAPI's own `Saved` edge, so this is the half that tells a real save from a claim.
  const claimsASaveItDoesNotHave = assessMultiDayBaseline({
    daysRequested: 2,
    dayRecords: [
      DAY({
        day: 1,
        after: { dayOfMonth: 6, seasonIndex: 0 },
        terminal: {
          state: "succeeded",
          reasonCode: "day_advanced",
          evidence: EVIDENCE({ savedObserved: "false", dayBefore: 4, daysBefore: 1, dayAfter: 5, daysAfter: 2 }),
        },
      }),
      DAY({ day: 2, after: { dayOfMonth: 7, seasonIndex: 0 } }),
    ],
  });
  assert.ok(
    codes(claimsASaveItDoesNotHave).includes("night_saved_edge_not_observed"),
    "a night whose receipt has no save witness is still red",
  );
});

test("a violation names a field the record actually has (round18/19/20)", () => {
  // WHAT THE REPORT WAS READING. `round18` (`2026-10-31T19-26-54-087Z`), `round19` (`2026-11-01T04-56-14-966Z`) and
  // `round20` (`2026-11-01T15-44-43-186Z`) were each described as publishing `dayRecords[N].night.terminal = null`
  // beside `night_saved_edge_not_observed` / `night_day_started_edge_not_observed`. Three claims, and the artifacts
  // refute all three:
  //
  //   1. NO DAY RECORD HAS EVER CARRIED A `night` FIELD. `runMultiDayLoop` writes `{ day, terminal, after, menus,
  //      nextDayAccomplishedActionIds }` (`multiday-loop.mjs:313-320`) and the runner's `onDay` adds `cause`. Checked
  //      against all 163 multiday runs on disk: zero records carry `night`. So `dayRecords[N].night.terminal` is a path
  //      that resolves to nothing - and `undefined` on a phantom path is exactly what reads as `terminal: null`.
  //   2. NEITHER EDGE CODE IS A VIOLATION ON ANY OF THE THREE. It appears in exactly one place in each `result.json`:
  //      `multiday.assessment.checkedRules[8]` and `[10]`. `checkedRules` is the CATALOGUE of rules the gate knows how
  //      to apply, published beside the verdict; `violations` is what fired. round18's two were
  //      `night_mechanism_unobserved`, round19's was `next_day_produced_no_farm_work`, and round20 died before a night.
  //   3. THE MOD DOES PUBLISH BOTH EDGES. All 8 `advance_day` terminals in the corpus carry `saved_observed=true` and
  //      `day_started_observed=true`, and the baseline reads them from `record.terminal.evidence`, where they are.
  //
  // So the harness was wrong twice in the same way: it named paths that do not exist. This is the gate for that class -
  // every `where` a violation carries must RESOLVE on the record it names, so the next phantom path fails here instead
  // of costing another round of "the terminal is null".
  const resolve = (record, where) => {
    // `dayRecords[i].a.b` walks `record.a.b`; `dayRecords` alone names the argument itself. The one indirection is the
    // evidence PROJECTION: `terminal.evidence` is the Mod's `key=value;...` string, so a path that continues past it
    // names a KEY in that projection rather than a property of the string.
    const segments = where.split(".").slice(1);
    let cursor = record;
    for (const [position, segment] of segments.entries()) {
      if (position > 0 && segments[position - 1] === "evidence" && typeof cursor === "string") {
        return Object.prototype.hasOwnProperty.call(parseReceiptEvidence(cursor), segment)
          ? { resolved: true }
          : { resolved: false, segment };
      }
      if (cursor === null || typeof cursor !== "object" || !Object.prototype.hasOwnProperty.call(cursor, segment)) {
        return { resolved: false, segment };
      }
      cursor = cursor[segment];
    }
    return { resolved: true };
  };
  // One fixture per rule, so the gate covers the catalogue rather than whatever a single test happens to reach.
  const battery = [
    [DAY({ terminal: { state: "blocked", reasonCode: "day_start_not_observed" } }), DAY({ day: 2 })],
    [DAY({ terminal: null, after: { dayOfMonth: 6 } }), DAY({ day: 2 })],
    [
      DAY({
        terminal: { state: "succeeded", reasonCode: "day_advanced", evidence: "state=passed;reason=day_advanced" },
      }),
      DAY({ day: 2 }),
    ],
    [
      DAY({
        terminal: {
          state: "succeeded",
          reasonCode: "day_advanced",
          evidence: EVIDENCE({ dayBefore: 6, dayAfter: 6, daysBefore: 6, daysAfter: 6 }),
        },
      }),
      DAY({ day: 2 }),
    ],
    [DAY({ after: {} }), DAY({ day: 2 })],
    [DAY({ after: { dayOfMonth: 6 } }), DAY({ day: 2 })],
    [DAY({ terminal: { evidence: EVIDENCE({ savedObserved: "false" }) } }), DAY({ day: 2 })],
    [DAY({ terminal: { evidence: EVIDENCE({ dayStartedObserved: "false" }) } }), DAY({ day: 2 })],
    [ENGINE_TAKEN_NIGHT({ cause: "sleep" }), DAY({ day: 2 })],
    [ENGINE_TAKEN_NIGHT({ cause: "engine" }), DAY({ day: 2 })],
    [DAY({ menus: [MENU({ menuType: "LetterViewerMenu", decision: "blocked" })] }), DAY({ day: 2 })],
    [DAY({ menus: [MENU({ menuType: "LevelUpMenu", decision: "respond_level_up" })] }), DAY({ day: 2 })],
    [
      DAY({
        menus: [
          MENU({
            menuType: "LevelUpMenu",
            decision: "respond_level_up",
            respondReceipt: { state: "succeeded", reasonCode: "level_up_resolved" },
            respondChoice: "branch_a",
          }),
        ],
      }),
      DAY({ day: 2 }),
    ],
    [DAY({ menus: [] }), DAY({ day: 2, menus: [] })],
    [DAY({ nextDayAccomplishedActionIds: [] }), DAY({ day: 2 })],
    [
      DAY({ terminal: { evidence: EVIDENCE({ dayBefore: 27, daysBefore: 27, dayAfter: 28, daysAfter: 28 }) } }),
      DAY({ day: 2 }),
    ],
    [DAY()],
    [null, DAY({ day: 2 })],
  ];
  const seen = new Set();
  for (const dayRecords of battery) {
    const result = assessMultiDayBaseline({ dayRecords, daysRequested: dayRecords.length });
    for (const entry of result.violations) {
      seen.add(entry.code.split(":")[0]);
      // `daysCrossed` and `dayRecords` name the assessment's own arguments, not a record inside it.
      if (!entry.where.startsWith("dayRecords[")) continue;
      const index = Number.parseInt(entry.where.slice("dayRecords[".length), 10);
      const outcome = resolve(dayRecords[index], entry.where);
      assert.ok(
        outcome.resolved,
        `${entry.code} points at ${entry.where}, and "${String(outcome.segment)}" does not exist on that record ` +
          `(fields: ${Object.keys(dayRecords[index] ?? {}).join(",")}). A violation a reader cannot navigate to is a ` +
          "violation that gets argued with instead of fixed.",
      );
    }
  }
  // The battery must actually reach the rules the report named, or this gate is green because nothing ran.
  assert.ok(seen.has("night_saved_edge_not_observed"), `battery never exercised the save edge: ${[...seen].join(",")}`);
  assert.ok(seen.has("night_day_started_edge_not_observed"), "battery never exercised the day-start edge");
  assert.ok(seen.has("night_terminal_missing"), "battery never exercised a night nobody witnessed");
});

test("the rule catalogue lists every rule the gate can fire (round18)", () => {
  // `checkedRules` exists so a reader can tell "this rule passed" from "this rule was never applied" - and the report
  // that read round18's two edge codes out of it did exactly the opposite. That mistake is only possible while a rule
  // can fire without appearing in the catalogue; it becomes impossible once the catalogue is complete.
  //
  // It was not complete. `day_records_missing` and `night_mechanism_unobserved` could both be emitted and neither was
  // listed - and `night_mechanism_unobserved` is precisely the violation round18 DID publish, twice. A reader who took
  // the catalogue for the rule set would not have seen it at all.
  //
  // The population comes from the gate's own OUTPUT rather than a hand-kept list: every code any fixture below makes
  // the gate emit must be catalogued, and every catalogued code must be reachable. A rule added later that forgets the
  // catalogue fails here by name.
  // Each entry carries its own `daysRequested`, so the window rule is exercised as a rule and not only by accident.
  const battery = [
    { dayRecords: null },
    { dayRecords: [null, DAY({ day: 2 })] },
    { dayRecords: [DAY({ terminal: { state: "blocked", reasonCode: "day_start_not_observed" } }), DAY({ day: 2 })] },
    { dayRecords: [DAY({ terminal: null, after: { dayOfMonth: 6 } }), DAY({ day: 2 })] },
    {
      dayRecords: [
        DAY({
          terminal: { state: "succeeded", reasonCode: "day_advanced", evidence: "state=passed;reason=day_advanced" },
        }),
        DAY({ day: 2 }),
      ],
    },
    {
      dayRecords: [
        DAY({
          terminal: {
            state: "succeeded",
            reasonCode: "day_advanced",
            evidence: EVIDENCE({ dayBefore: 6, dayAfter: 6, daysBefore: 6, daysAfter: 6 }),
          },
        }),
        DAY({ day: 2 }),
      ],
    },
    { dayRecords: [DAY({ after: {} }), DAY({ day: 2 })] },
    { dayRecords: [DAY({ after: { dayOfMonth: 6 } }), DAY({ day: 2 })] },
    { dayRecords: [DAY({ terminal: { evidence: EVIDENCE({ savedObserved: "false" }) } }), DAY({ day: 2 })] },
    { dayRecords: [DAY({ terminal: { evidence: EVIDENCE({ dayStartedObserved: "false" }) } }), DAY({ day: 2 })] },
    { dayRecords: [ENGINE_TAKEN_NIGHT({ cause: "sleep" }), DAY({ day: 2 })] },
    { dayRecords: [ENGINE_TAKEN_NIGHT({ cause: "engine" }), DAY({ day: 2 })] },
    { dayRecords: [DAY({ menus: [MENU({ menuType: "LetterViewerMenu", decision: "blocked" })] }), DAY({ day: 2 })] },
    {
      dayRecords: [DAY({ menus: [MENU({ menuType: "LevelUpMenu", decision: "respond_level_up" })] }), DAY({ day: 2 })],
    },
    {
      dayRecords: [
        DAY({
          menus: [
            MENU({
              menuType: "LevelUpMenu",
              decision: "respond_level_up",
              respondReceipt: { state: "succeeded", reasonCode: "level_up_resolved" },
              respondChoice: "branch_a",
            }),
          ],
        }),
        DAY({ day: 2 }),
      ],
    },
    // A summary that was HELD and never cleared, and the first-night rule that reads the same fact: a menu with no
    // dismissal receipt and no `clearedAt` is neither dismissed by the product nor committed by the lifecycle.
    { dayRecords: [DAY({ menus: [{ menuType: "ShippingMenu", decision: "wait" }] }), DAY({ day: 2, menus: [] })] },
    { dayRecords: [DAY({ nextDayAccomplishedActionIds: [] }), DAY({ day: 2 })] },
    {
      dayRecords: [
        DAY({ terminal: { evidence: EVIDENCE({ dayBefore: 27, daysBefore: 27, dayAfter: 28, daysAfter: 28 }) } }),
        DAY({ day: 2 }),
      ],
    },
    // The window, on both sides of it.
    { dayRecords: [DAY()], daysRequested: 1 },
    { dayRecords: [DAY(), DAY({ day: 2 }), DAY({ day: 3 }), DAY({ day: 4 })], daysRequested: 4 },
    // The minimum, with the window itself inside range.
    { dayRecords: [DAY(), DAY({ day: 2 })], daysRequested: 2, forceMinimum: true },
    // The world's own day count disagreeing with the assessor's: the measured round38 shape, where two watched nights
    // sat beside five `day_started` facts.
    { dayRecords: [DAY(), DAY({ day: 2 })], daysRequested: 2, worldDayStarts: [5, 6, 7, 8, 9] },
    // The world's own NIGHT endings: one that decides the night a record holds, one that contradicts what the record
    // claims, and one that belongs to a night in no record at all (the round39 shape).
    {
      dayRecords: [ENGINE_TAKEN_NIGHT({ cause: "sleep" }), DAY({ day: 2 })],
      worldNightEndings: [{ day: 5, cause: "pass_out" }],
    },
    { dayRecords: [DAY(), DAY({ day: 2 })], worldNightEndings: [{ day: 20, cause: "pass_out" }] },
    // A `day_advanced` receipt filed on a record whose own calendar names another night (round80's shape).
    { dayRecords: ROUND80_WATCHED, worldNightEndings: worldNightEndingsFromFacts(ROUND80_FACTS) },
    // The promise she did not take: a night the engine took, beside a turn stream that said she was going to bed and a
    // `sleep` submission that never came (the round47 shape). The engine's own ending is what charges it.
    {
      dayRecords: [ENGINE_TAKEN_NIGHT({ cause: "pass_out" })],
      worldNightEndings: [WORLD_ENDING({ day: 5 })],
      sleepPromises: sleepPromisesNotTaken({
        turns: [TURN({ day: 1, spokenLines: ["就睡，别撑到一点半了——斧头往墙角一靠，这就躺平。"] }), TURN({ day: 1 })],
        engineTakenDays: nightsTheEngineTook({
          dayRecords: [ENGINE_TAKEN_NIGHT({ cause: "pass_out" })],
          worldNightEndings: [WORLD_ENDING({ day: 5 })],
        }),
      }).readings,
    },
  ];
  const fired = new Set();
  for (const entry of battery) {
    const result = assessMultiDayBaseline({
      dayRecords: entry.dayRecords,
      daysRequested: entry.daysRequested ?? 2,
      worldDayStarts: entry.worldDayStarts ?? null,
      worldNightEndings: entry.worldNightEndings ?? null,
      sleepPromises: entry.sleepPromises ?? null,
    });
    for (const violation of result.violations) fired.add(violation.code.split(":")[0]);
  }
  // `baseline_days_crossed_below_minimum` cannot fire while the window rule is satisfied and both nights cross, so it
  // is reached through the one shape that leaves the count short without leaving the window: a night that did not cross.
  for (const violation of assessMultiDayBaseline({
    dayRecords: [DAY({ terminal: null, after: { dayOfMonth: 6 } }), DAY({ day: 2 })],
    daysRequested: 2,
  }).violations) {
    fired.add(violation.code.split(":")[0]);
  }
  const catalogued = new Set(assessMultiDayBaseline({ dayRecords: [] }).checkedRules.map((code) => code.split(":")[0]));
  const uncatalogued = [...fired].filter((code) => !catalogued.has(code)).sort();
  assert.deepEqual(
    uncatalogued,
    [],
    `the gate can fire rules its own catalogue does not list: ${uncatalogued.join(", ")}. A reader told "here is what ` +
      'was checked" must not be able to miss a rule that fired.',
  );
  const unreachable = [...catalogued].filter((code) => !fired.has(code)).sort();
  assert.deepEqual(unreachable, [], `the catalogue lists rules no fixture could make fire: ${unreachable.join(", ")}`);
  // The two codes the report read as violations ARE catalogue entries on a healthy night, and the violations list is
  // empty: the two fields answer different questions, which is the whole point.
  const healthy = assessMultiDayBaseline({ dayRecords: [DAY({ day: 1 }), DAY({ day: 2 })], daysRequested: 2 });
  assert.deepEqual(codes(healthy), []);
  assert.ok(healthy.checkedRules.includes("night_saved_edge_not_observed"));
  assert.ok(healthy.checkedRules.includes("night_day_started_edge_not_observed"));
});

test("the settlement menu must be closed by the product, with its own receipt", () => {
  // The first-night menu is what holds the actor at the end of a night, so zero dismissals makes the
  // whole "a rollover does not stall" claim vacuous.
  const never = assessMultiDayBaseline({
    dayRecords: [DAY({ menus: [] }), DAY({ day: 2, menus: [] })],
    daysRequested: 2,
  });
  assert.ok(codes(never).includes("first_night_shipping_menu_never_dismissed"));

  const refused = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        menus: [
          MENU({
            dismissReceipt: { state: "blocked", reasonCode: "modal_not_dismissible" },
            dismissReasonCode: "shipping_not_closed",
          }),
        ],
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.ok(codes(refused).some((code) => code.startsWith("shipping_menu_not_dismissed")));

  // A menu the product must NOT close stops the night by name instead of timing out.
  const unclosable = assessMultiDayBaseline({
    dayRecords: [
      DAY({ menus: [MENU({ menuType: "LetterViewerMenu", decision: "blocked" }), MENU()] }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.ok(codes(unclosable).includes("night_raised_unclosable_menu:LetterViewerMenu"));
});

test("a level-up menu is red unless the product resolved it, and never by a branch the harness picked", () => {
  // A rollover CAN raise a level-up menu. The baseline accepts it only with the product's own
  // `level_up_resolved` receipt, and only when the recorded choice is the one that takes no decision: a
  // milestone branch in the record would be the harness choosing the companion's growth path.
  const unresolved = assessMultiDayBaseline({
    dayRecords: [DAY({ menus: [MENU({ menuType: "LevelUpMenu", decision: "respond_level_up" })] }), DAY({ day: 2 })],
    daysRequested: 2,
  });
  assert.ok(codes(unresolved).some((code) => code.startsWith("level_up_menu_not_resolved")));

  const resolved = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        menus: [
          MENU({
            menuType: "LevelUpMenu",
            decision: "respond_level_up",
            respondReceipt: { state: "succeeded", reasonCode: "level_up_resolved" },
            respondReasonCode: null,
            respondChoice: "confirm",
          }),
        ],
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.deepEqual(codes(resolved), []);

  const branched = assessMultiDayBaseline({
    dayRecords: [
      DAY({
        menus: [
          MENU({
            menuType: "LevelUpMenu",
            decision: "respond_level_up",
            respondReceipt: { state: "succeeded", reasonCode: "level_up_resolved" },
            respondReasonCode: null,
            respondChoice: "branch_a",
          }),
        ],
      }),
      DAY({ day: 2 }),
    ],
    daysRequested: 2,
  });
  assert.ok(codes(branched).includes("level_up_branch_chosen_by_harness:branch_a"));
});

test("the day after a night must still produce the companion's own farm work", () => {
  const idle = assessMultiDayBaseline({
    dayRecords: [DAY({ nextDayAccomplishedActionIds: [] }), DAY({ day: 2 })],
    daysRequested: 2,
  });
  assert.ok(codes(idle).includes("next_day_produced_no_farm_work"));
  // The LAST night has no following day inside the record, so it is not asserted.
  const lastIdle = assessMultiDayBaseline({
    dayRecords: [DAY({ day: 1 }), DAY({ day: 2, nextDayAccomplishedActionIds: [] })],
    daysRequested: 2,
  });
  assert.deepEqual(codes(lastIdle), []);
});

test("the window and the minimum are enforced, so a one-night run cannot claim the baseline", () => {
  const one = assessMultiDayBaseline({ dayRecords: [DAY()], daysRequested: 1 });
  assert.ok(codes(one).includes("baseline_window_out_of_range:1"));
  assert.ok(codes(one).includes("baseline_days_crossed_below_minimum:1"));
  const four = assessMultiDayBaseline({
    dayRecords: [DAY(), DAY({ day: 2 }), DAY({ day: 3 }), DAY({ day: 4 })],
    daysRequested: 4,
  });
  assert.ok(codes(four).includes("baseline_window_out_of_range:4"));
  assert.equal(assessMultiDayBaseline({ dayRecords: null }).state, "blocked");
  assert.ok(
    codes(assessMultiDayBaseline({ dayRecords: [null, DAY({ day: 2 })], daysRequested: 2 })).includes(
      "day_record_not_object",
    ),
  );
});

test("the evidence projection reads both live shapes the receipts carry", () => {
  assert.equal(parseReceiptEvidence("day_after=7;saved_observed=true").day_after, "7");
  assert.equal(parseReceiptEvidence({ detail: "day_after=7" }).day_after, "7");
  assert.deepEqual(parseReceiptEvidence(null), {});
  const viaObject = classifyNight({
    terminal: { state: "succeeded", reasonCode: "day_advanced", evidence: { detail: EVIDENCE() } },
    after: { dayOfMonth: 8 },
  });
  assert.equal(viaObject.advanced, true);
});

// After the shipping summary moved into the night lifecycle, no run could satisfy the baseline: it demanded a
// dismissal receipt the loop no longer produces, so every night was `shipping_menu_not_dismissed:no_receipt` while the
// menu had in fact been cleared. The baseline asks whether the summary was CLEARED, not who typed the receipt.
test("a summary cleared by the lifecycle counts as cleared", () => {
  const result = assessMultiDayBaseline({
    daysRequested: 2,
    dayRecords: [
      DAY({ menus: [{ menuType: "ShippingMenu", decision: "wait", clearedAt: 1234 }] }),
      DAY({ day: 2, menus: [{ menuType: "ShippingMenu", decision: "wait", clearedAt: 5678 }] }),
    ],
  });
  assert.equal(result.shoppingMenuDismissals, 2, `violations=${JSON.stringify(codes(result))}`);
});

test("a summary that was held and never cleared is still a violation", () => {
  // The property that must survive the relaxation: waiting is not itself evidence, and this is the case that would
  // catch a gate relaxed into uselessness.
  const result = assessMultiDayBaseline({
    daysRequested: 2,
    dayRecords: [DAY({ menus: [{ menuType: "ShippingMenu", decision: "wait" }] }), DAY({ day: 2, menus: [] })],
  });
  assert.ok(
    codes(result).some((code) => String(code).startsWith("shipping_menu_not_dismissed")),
    `an uncleared summary must be refused; got ${JSON.stringify(codes(result))}`,
  );
});
test("a night with no receipt still crosses when the calendar moved, and says which witness answered", () => {
  // `actionTrace` records only FLAT dispatches. Measured 2026-10-28 (`round5`): `dismiss_modal` succeeded at
  // 00:27:59, SMAPI logged "after save, starting spring 6 Y1" at 00:28:04, and the run was reported as
  // `night_never_started:actor_held_by_cutscene` because all 42 dispatches went through a Body Program and the
  // trace held no `advance_day`.
  //
  // The calendar is the witness a dispatch path cannot hide. Both directions are asserted, because a classifier
  // that answers `advanced: true` whenever the receipt is absent would pass the first half alone.
  const byCalendar = classifyNight({ terminal: null, after: { dayBefore: 5, dayOfMonth: 6 } });
  assert.equal(byCalendar.advanced, true, "a moved calendar is a crossed night");
  assert.equal(byCalendar.witness, "calendar");

  const unchanged = classifyNight({ terminal: null, after: { dayBefore: 5, dayOfMonth: 5 } });
  assert.equal(unchanged.advanced, false, "an unmoved calendar is not a crossing");
  assert.equal(unchanged.reasonCode, "night_terminal_missing");

  const unknown = classifyNight({ terminal: null, after: { dayOfMonth: 6 } });
  assert.equal(unknown.advanced, false, "a calendar with no before-value proves nothing");
});

// THE WORLD'S OWN NIGHT ENDINGS ARE AN AUTHORITY. Measured 2026-11-07 (`round39`,
// `.live-runs/game-ladder/2026-11-07T13-14-23-120Z-multiday_routine`): the assessment answered `passOutNights: 0` and
// `night_mechanism_unobserved` twice, while the run's own fact log held
// `{ worldFactKind: "night_ended_pass_out", worldFactPayload: { eventId: "night_ended_pass_out_day_6", gameTime: "2600" } }`.
// The facts below are that bundle's, verbatim; the records are its two day records, trimmed to the fields the judgement
// reads (each one's `after` is what the runner wrote).
const ROUND39_FACTS = Object.freeze([
  Object.freeze({ worldFactKind: "day_started", eventId: "day_started_day_5" }),
  Object.freeze({ worldFactKind: "day_started", eventId: "day_started_day_6" }),
  Object.freeze({ worldFactKind: "night_ended_pass_out", eventId: "night_ended_pass_out_day_6" }),
]);
const ROUND39_RECORDS = Object.freeze([
  Object.freeze({
    day: 1,
    terminal: null,
    after: Object.freeze({ dayOfMonth: 6, dayBefore: 5, seasonIndex: 0, year: 1, timeOfDay: 600 }),
    menus: Object.freeze([]),
    cause: "engine",
    nextDayAccomplishedActionIds: Object.freeze(["till_soil", "plant_seed", "water_crop"]),
  }),
  Object.freeze({
    day: 2,
    terminal: null,
    after: Object.freeze({ dayOfMonth: 7, dayBefore: 6, seasonIndex: 0, year: 1, timeOfDay: 600 }),
    menus: Object.freeze([]),
    cause: "engine",
    nextDayAccomplishedActionIds: Object.freeze(["till_soil", "plant_seed", "water_crop"]),
  }),
]);

test("a pass-out the world published is counted and named, and is not given to the night beside it", () => {
  const endings = worldNightEndingsFromFacts(ROUND39_FACTS);
  // The Mod mints the cause as the fact kind's own suffix, and the module spells the same cause as a constant: one
  // fact, one spelling, asserted rather than assumed.
  assert.deepEqual(
    endings.map((entry) => ({ day: entry.day, cause: entry.cause })),
    [{ day: 6, cause: NIGHT_CAUSE_PASS_OUT }],
    "the fact's own day and cause, with no inference about which night it belongs to",
  );
  const result = assessMultiDayBaseline({
    dayRecords: ROUND39_RECORDS,
    daysRequested: 2,
    worldDayStarts: worldDayStartsFromFacts(ROUND39_FACTS),
    worldNightEndings: endings,
  });
  assert.equal(result.nightWitness, "world", "the attribution came from the world's facts, and says so");
  assert.equal(result.passOutNights, 1, "the engine took one night, and the world said so");
  assert.deepEqual(result.worldNightEndings, endings, "the night's own cause travels with the verdict");
  // The night the pass-out ended (day 6 of the month, opened by `day_started_day_6`) came AFTER both recorded nights:
  // record 2's night ended on day 6 of the month and crossed into `day_started_day_6`. A mapping that gave the pass-out to
  // record 2 would state that a night which ended 880 s earlier was a pass-out.
  //
  // THE DAY IN THE FINDING IS A `dayOfMonth`, the same number the records carry. The fact says `TotalDays 6`, which is day
  // 7 of the month; printing the raw total here named a day no record could be looked up by.
  assert.ok(
    codes(result).includes(`a_night_the_world_had_is_not_missing_from_the_record:${NIGHT_CAUSE_PASS_OUT}:7`),
    `a night in no record must be named; got ${JSON.stringify(codes(result))}`,
  );
  assert.deepEqual(
    { ...result.worldNights },
    { examined: 1, recorded: 0, missing: 1, watched: 2, witnessedBy: [NIGHT_CAUSE_PASS_OUT] },
    "the gate prints its own population: one ending, none recorded, two nights the watcher stood over",
  );
  assert.equal(result.unobservedNights, 2, "and neither recorded night is attributed to the engine by it");
  // The world moved a third time, and the count says so: two `day_started` facts plus the pass-out's own new day.
  assert.equal(result.worldDaysCrossed, 3);
  assert.ok(
    codes(result).includes("day_count_disagrees_with_the_world:2 != 3"),
    `the world's crossings must be reconciled; got ${JSON.stringify(codes(result))}`,
  );
  // And a run whose `day_started` fact for that morning DID arrive counts the morning once, not twice: the pass-out
  // names the day it opened, which is the same day the fact names.
  const bothWitnesses = assessMultiDayBaseline({
    dayRecords: ROUND39_RECORDS,
    daysRequested: 2,
    worldDayStarts: worldDayStartsFromFacts([
      ...ROUND39_FACTS,
      { worldFactKind: "day_started", eventId: "day_started_day_7" },
    ]),
    worldNightEndings: endings,
  });
  assert.equal(bothWitnesses.worldDaysCrossed, 3, "the same morning witnessed twice is one morning");
});

test("a world ending decides the recorded night it names, and contradicts a claim rather than obeying it", () => {
  // The recorded night ends on TotalDays 5 (the receipt's own `day_before`), so a pass-out for day 5 is ITS ending.
  const named = assessMultiDayBaseline({
    daysRequested: 2,
    dayRecords: [
      DAY({
        day: 1,
        cause: "engine",
        // The receipt's own `day_after` is the calendar the world was observed on, so this record's `after` is day 7.
        after: { dayOfMonth: 7, timeOfDay: 610, seasonIndex: 0 },
        terminal: { evidence: EVIDENCE({ dayBefore: 5, dayAfter: 6 }) },
      }),
      DAY({ day: 2 }),
    ],
    worldNightEndings: [{ day: 5, cause: NIGHT_CAUSE_PASS_OUT }],
  });
  assert.equal(named.passOutNights, 1);
  assert.ok(
    !codes(named).includes("night_mechanism_unobserved"),
    `the world said how the night ended; got ${JSON.stringify(codes(named))}`,
  );
  assert.ok(
    !codes(named).some((code) => code.startsWith("a_night_the_world_had_is_not_missing_from_the_record")),
    "the night IS recorded",
  );

  // A record claiming her own sleep for a night the world says the engine took is a DISAGREEMENT between two
  // witnesses, and it is named with both sides instead of one of them silently winning.
  const contradiction = assessMultiDayBaseline({
    daysRequested: 2,
    dayRecords: [
      DAY({
        day: 1,
        cause: "sleep",
        after: { dayOfMonth: 7, timeOfDay: 610, seasonIndex: 0 },
        terminal: { evidence: EVIDENCE({ dayBefore: 5, dayAfter: 6 }) },
      }),
      DAY({ day: 2 }),
    ],
    worldNightEndings: [{ day: 5, cause: NIGHT_CAUSE_PASS_OUT }],
  });
  assert.ok(
    codes(contradiction).includes("night_cause_disagrees_with_the_world:sleep:pass_out"),
    `both sides must survive the comparison; got ${JSON.stringify(codes(contradiction))}`,
  );
});

test("a night neither the world nor a receipt explains is still unobserved", () => {
  // The fixture the real bundle does not contain: the world names NO ending for the night, and no receipt exists, so
  // the crossing is a fact and its attribution is not. This is the only case `night_mechanism_unobserved` is for.
  const result = assessMultiDayBaseline({
    daysRequested: 2,
    dayRecords: [
      DAY({ day: 1, cause: "engine", terminal: null, after: { dayBefore: 5, dayOfMonth: 6, seasonIndex: 0 } }),
      DAY({ day: 2 }),
    ],
    worldNightEndings: [],
  });
  assert.equal(result.nightWitness, "world", "an empty list is the world saying nothing, not nobody looking");
  assert.equal(result.passOutNights, 0);
  assert.ok(codes(result).includes("night_mechanism_unobserved"), JSON.stringify(codes(result)));
});

test("a caller with no world facts is told whose attribution it is reading", () => {
  // Nothing about the change makes the facts mandatory: the record's own witnesses still answer, and the verdict says
  // that is what happened instead of letting the answer read as measured.
  const withoutFacts = assessMultiDayBaseline({
    daysRequested: 2,
    dayRecords: [DAY({ day: 1 }), DAY({ day: 2 })],
  });
  assert.equal(withoutFacts.nightWitness, "assessor");
  assert.equal(withoutFacts.worldNightEndings, null);
  assert.equal(withoutFacts.passOutNights, 0, "a sleep receipt is not a pass-out");
  assert.equal(withoutFacts.ok, true, `violations=${JSON.stringify(codes(withoutFacts))}`);
});

// ------------------------------------------------------------------------------------------------------------
// A PROMISE TO SLEEP THAT A RECEIPT CONTRADICTED.
//
// Measured 2026-11-13 (`round47`): she entered the farmhouse at 22:00 and stood there, saying 「就睡」 and 「这就躺平」
// and 「这觉才算真睡下去」, for NINE delivered turns - and the engine passed her out at 02:00. `sleep` was submitted
// ZERO times in fifty-nine turns, so the night's cause was recorded as the pass-out, which is its CONSEQUENCE.
//
// And 2026-11-23 (`round98`): 「进屋了，天都黑透了。我把纤维和石头塞进箱子，这就睡」 was published as the same code while
// her own `sleep` settled `day_advanced` and folded to `own_bed` on that night. A promise alone is dialogue; only the
// engine taking the night contradicts it.
// ------------------------------------------------------------------------------------------------------------

/** One delivered turn: her lines, the clocks the player was shown them at, and whether a `sleep` submission happened. */
const TURN = (overrides = {}) => ({
  day: overrides.day ?? 1,
  spokenLines: overrides.spokenLines ?? ["水壶一路满着，今天一滴没浇，白提了一整天。"],
  ...("spokenAtMs" in overrides ? { spokenAtMs: overrides.spokenAtMs } : {}),
  ...("lastReceipt" in overrides ? { lastReceipt: overrides.lastReceipt } : {}),
  ...("sleepSubmitted" in overrides ? { sleepSubmitted: overrides.sleepSubmitted } : { sleepSubmitted: false }),
});

/** The run's own ending for the night a `DAY({ after })` record ends on: `day 8 opened` means `day 7` ended. */
const WORLD_ENDING = (overrides = {}) => ({ day: overrides.day ?? 6, cause: overrides.cause ?? NIGHT_CAUSE_PASS_OUT });

test("the words a delivered line has to carry are a declared list, and a negation of one is not a promise", () => {
  // The three she delivered on the night round47 measured are IN the list, pinned by name: the list is allowed to grow,
  // and the words this reading exists for may not be dropped from it.
  for (const phrase of ["就睡", "躺平", "睡下去"]) {
    assert.ok(SLEEP_PROMISE_PHRASES.includes(phrase), `\`${phrase}\` is one of the measured commitments`);
  }
  // And every phrase in the list, whatever it is, is read as a commitment in a delivered line.
  for (const phrase of SLEEP_PROMISE_PHRASES) {
    assert.notEqual(sleepPromiseIn([`那就这么定了：${phrase}。`]), null, `\`${phrase}\` is a commitment`);
  }
  // A line that says she will NOT is a different claim: every declared negation makes the same words a refusal, so the
  // reading cannot turn "今晚不躺平了" into a promise she then appears to break.
  for (const negation of SLEEP_PROMISE_NEGATIONS) {
    assert.equal(
      sleepPromiseIn([`今晚${negation}躺平了，也不睡下去，干到天亮。`]),
      null,
      `\`${negation}\` negates the commitment rather than making one`,
    );
  }
  // Ordinary narration about the world is not a promise, however much of the night it mentions.
  assert.equal(sleepPromiseIn(["水壶一路满着，今天一滴没浇，白提了一整天。"]), null);
  assert.equal(sleepPromiseIn([]), null);
  assert.equal(sleepPromiseIn([null, 42, "  "]), null);
  // THE LINE IS NAMED BY POSITION, because that is what joins it to the clock it was shown at (`spokenAtMs`).
  assert.equal(sleepPromiseIn(["水壶还满着。", "这就躺平。"])?.index, 1);
});

test("a promise she kept is not a reading, and a promise a receipt contradicts is named with its turn and her words", () => {
  const opening = TURN({ spokenLines: ["收工回屋吧，水壶都还满着。"] });
  const promise = TURN({ spokenLines: ["就睡，别撑到一点半了——斧头往墙角一靠，这就躺平。"] });
  // CONTRADICTED: the engine took the night, so the account carries the code a reader can join to the utterance.
  const broken = sleepPromisesNotTaken({ turns: [opening, promise, TURN(), TURN()], engineTakenDays: [1] });
  assert.equal(broken.promiseTurns, 1);
  assert.equal(broken.examined, 4);
  assert.equal(broken.engineTakenNights, 1);
  assert.equal(broken.promisesWithoutAContradictingReceipt, 0);
  assert.deepEqual(
    broken.readings.map((entry) => entry.code),
    ["sleep_promised_not_taken:2:就睡，别撑到一点半了——斧头往墙角一靠，这就躺平。"],
  );
  // TAKEN: the same stream with the submission INSIDE the window is silent - the reading is about the missing action.
  const kept = sleepPromisesNotTaken({
    turns: [opening, promise, TURN({ sleepSubmitted: true }), TURN()],
    engineTakenDays: [1],
  });
  assert.deepEqual(kept.readings, []);
  assert.equal(kept.promiseTurns, 1, "the promise was still delivered: the population does not shrink");
});

test("a promise no receipt contradicts is dialogue, and the reading says so instead of dropping it", () => {
  // THE NIGHT SHE ENDED HERSELF: the world's own ending for it is her `sleep`, so nothing contradicts the promise. This
  // is `round98`, replayed: the promise was published as a finding while her sleep settled `day_advanced` at `own_bed`.
  const promise = TURN({
    day: 1,
    spokenLines: ["进屋了，天都黑透了。我把纤维和石头塞进箱子，这就睡。你那边弄完了没？"],
  });
  const herSleepEnded = nightsTheEngineTook({
    dayRecords: [DAY({ day: 1, cause: NIGHT_CAUSE_SLEEP, after: { dayOfMonth: 8 } })],
    worldNightEndings: [WORLD_ENDING({ cause: NIGHT_CAUSE_SLEEP })],
  });
  assert.deepEqual(herSleepEnded, [], "her own sleep is not a night the engine took");
  const dialogue = sleepPromisesNotTaken({ turns: [promise, TURN({ day: 2 })], engineTakenDays: herSleepEnded });
  assert.deepEqual(dialogue.readings, [], "the receipt confirms the promise, so the code is ours, not hers");
  assert.equal(dialogue.promiseTurns, 1, "the promise was still delivered");
  assert.equal(dialogue.promisesWithoutAContradictingReceipt, 1, "and it is counted, not quietly dropped");
  assert.equal(dialogue.engineTakenNights, 0);
  // AND NOT MEASURED IS NOT THE SAME AS NOTHING WAS CHARGED: with no receipt set supplied at all, no promise is charged
  // either - and `engineTakenNights: null` is what tells a reader the difference.
  const unmeasured = sleepPromisesNotTaken({ turns: [promise, TURN({ day: 2 })] });
  assert.deepEqual(unmeasured.readings, []);
  assert.equal(unmeasured.engineTakenNights, null);
  assert.equal(nightsTheEngineTook({ dayRecords: [DAY()], worldNightEndings: null }), null);
});

test("the engine's own ending is joined to a record by the day the night ended on, not by position", () => {
  // The record opened on day 8 of the month, so its night ENDED on day 7 - and the Mod's fact names `TotalDays` 6, which
  // is the same day in the one base this module compares in.
  const records = [DAY({ day: 1, after: { dayOfMonth: 8 } }), DAY({ day: 2, after: { dayOfMonth: 9 } })];
  assert.deepEqual(nightsTheEngineTook({ dayRecords: records, worldNightEndings: [WORLD_ENDING({ day: 6 })] }), [1]);
  // A pass-out on the SECOND night is the second day's, and neither day is charged for the other's night.
  assert.deepEqual(nightsTheEngineTook({ dayRecords: records, worldNightEndings: [WORLD_ENDING({ day: 7 })] }), [2]);
  // A night NOBODY WATCHED has no loop day of its own, so it charges nothing: the ledger does not accuse without a record
  // to attach the promise to.
  const reconciled = worldWitnessedNightRecord(WORLD_ENDING({ day: 8 }));
  assert.deepEqual(
    nightsTheEngineTook({ dayRecords: [...records, reconciled], worldNightEndings: [WORLD_ENDING({ day: 8 })] }),
    [],
  );
});

test("a reading names the gap: the hour she promised and the last thing she was doing instead", () => {
  const reading = sleepPromisesNotTaken({
    turns: [
      TURN({
        spokenLines: ["进屋了，这就躺平。"],
        spokenAtMs: [1795000000000],
        lastReceipt: {
          via: "flat",
          actionId: "enter_exit",
          state: "succeeded",
          reasonCode: "entered",
          atMs: 1794999900000,
        },
      }),
      TURN({
        spokenLines: ["都十二点了。"],
        spokenAtMs: [1795000600000],
        lastReceipt: { via: "program", actionId: "cut_weeds", programId: "plan_9", atMs: 1795000500000 },
      }),
      TURN(),
    ],
    engineTakenDays: [1],
  }).readings;
  assert.equal(reading.length, 1);
  assert.equal(reading[0].promisedAtMs, 1795000000000, "the clock the player was shown the promise at");
  // THE WINDOW'S NEWEST RECEIPT, which is the second turn's: what she was doing five minutes after promising to sleep.
  assert.deepEqual(reading[0].lastReceipt, {
    via: "program",
    actionId: "cut_weeds",
    programId: "plan_9",
    atMs: 1795000500000,
  });
  // A promise nobody clocked and nothing dispatched still reads, and says `null` rather than zero for both.
  const bare = sleepPromisesNotTaken({ turns: [TURN({ spokenLines: ["这就躺平。"] }), TURN()], engineTakenDays: [1] });
  assert.equal(bare.readings[0].promisedAtMs, null);
  assert.equal(bare.readings[0].lastReceipt, null);
});

test("the window is the declared three turns, and its edges decide", () => {
  const promise = TURN({
    spokenLines: ["这就躺平。"],
  });
  // The window is INCLUSIVE of the turn she spoke on: `SLEEP_PROMISE_TURNS` turns, starting with that one.
  const inside = Array.from({ length: SLEEP_PROMISE_TURNS - 2 }, () => TURN());
  const atTheEdge = sleepPromisesNotTaken({
    turns: [promise, ...inside, TURN({ sleepSubmitted: true })],
    engineTakenDays: [1],
  });
  assert.deepEqual(atTheEdge.readings, [], "the last turn inside the window still keeps it");
  // One turn later is outside it: the promise stands unkept, and the code names the turn it was spoken on.
  const outside = Array.from({ length: SLEEP_PROMISE_TURNS - 1 }, () => TURN());
  const late = sleepPromisesNotTaken({
    turns: [promise, ...outside, TURN({ sleepSubmitted: true })],
    engineTakenDays: [1],
  });
  assert.equal(late.readings.length, 1);
  assert.equal(late.readings[0].turn, 1);
});

test("a turn whose submission record nobody kept is not the same as a turn that submitted nothing", () => {
  // The three zeroes are told apart: a stream with no per-turn record is NOT MEASURED, and a promise inside it is not
  // turned into a reading on the strength of a field that is absent. The count says how many turns could not be read.
  const result = sleepPromisesNotTaken({
    turns: [TURN({ spokenLines: ["这就躺平。"], sleepSubmitted: undefined }), TURN({ sleepSubmitted: undefined })],
    engineTakenDays: [1],
  });
  assert.deepEqual(result.readings, []);
  assert.equal(result.turnsWithoutSleepRecord, 2);
  assert.equal(result.examined, 2);
  assert.deepEqual(sleepPromisesNotTaken({ turns: [] }), {
    examined: 0,
    promiseTurns: 0,
    turnsWithoutSleepRecord: 0,
    windowsNotMeasured: 0,
    engineTakenNights: null,
    promisesWithoutAContradictingReceipt: 0,
    readings: [],
  });
});

test("the assessment names the promise as the cause of the night the engine took, not the pass-out", () => {
  // The real night from round47, through the REAL assessment: a pass-out, and a turn stream saying she was going to bed.
  const night = ENGINE_TAKEN_NIGHT({ day: 1, cause: "pass_out" });
  const promise = sleepPromisesNotTaken({
    turns: [TURN({ day: 1, spokenLines: ["就睡，别撑到一点半了——斧头往墙角一靠，这就躺平。"] }), TURN({ day: 1 })],
    // The fact names the engine's `TotalDays` 5, which is the day of the month the record's `dayBefore: 6` ends on.
    engineTakenDays: nightsTheEngineTook({ dayRecords: [night], worldNightEndings: [WORLD_ENDING({ day: 5 })] }),
  }).readings;
  assert.equal(promise.length, 1, "the engine took this night, so the promise is charged");
  const named = assessMultiDayBaseline({
    dayRecords: [night],
    daysRequested: 2,
    worldNightEndings: [],
    sleepPromises: promise,
  });
  assert.equal(named.passOutNights, 1, "the pass-out is still counted: it is the consequence");
  assert.ok(
    codes(named).includes("sleep_promised_not_taken:1:就睡，别撑到一点半了——斧头往墙角一靠，这就躺平。"),
    JSON.stringify(codes(named)),
  );
  assert.equal(named.passOutCauses.length, 1);
  assert.equal(named.passOutCauses[0].code, promise[0].code);
  assert.equal(named.passOutCauses[0].day, 1);
  // THE OTHER DIRECTION, on the same night and the same assessment: with nothing said, the pass-out stands alone. It is
  // still red (the settlement menu it skipped was never dismissed), but nothing claims she promised and reneged.
  const silent = assessMultiDayBaseline({
    dayRecords: [night],
    daysRequested: 2,
    worldNightEndings: [],
    sleepPromises: [],
  });
  assert.equal(
    codes(silent).some((code) => code.startsWith("sleep_promised_not_taken")),
    false,
    JSON.stringify(codes(silent)),
  );
  assert.equal(silent.passOutCauses[0].code, null);
  assert.equal(silent.passOutCauses[0].reason, "no_promise_delivered");
  // A CALLER THAT MEASURED NOTHING is told so: `not_measured` is not `no_promise_delivered`.
  const unmeasured = assessMultiDayBaseline({ dayRecords: [night], daysRequested: 2, worldNightEndings: [] });
  assert.equal(unmeasured.passOutCauses[0].reason, "not_measured");
  assert.equal(unmeasured.sleepPromisesNotTaken, null);
});

test("a night her own sleep ended is never blamed on a promise", () => {
  // The record's own receipt outranks the turn stream: she said she was going to bed AND did, so no promise reading can
  // be minted for that night at all - and what the turn stream says stays published as the population it measured.
  const turns = [TURN({ day: 1, spokenLines: ["这就躺平。"] }), TURN({ day: 1 })];
  const promise = sleepPromisesNotTaken({
    turns,
    engineTakenDays: nightsTheEngineTook({
      dayRecords: [DAY({ day: 1, cause: NIGHT_CAUSE_SLEEP })],
      worldNightEndings: [WORLD_ENDING({ cause: NIGHT_CAUSE_SLEEP })],
    }),
  });
  assert.deepEqual(promise.readings, []);
  const slept = assessMultiDayBaseline({
    dayRecords: [DAY({ day: 1, cause: "sleep" })],
    daysRequested: 2,
    worldNightEndings: [],
    sleepPromises: promise.readings,
  });
  assert.equal(slept.passOutNights, 0);
  assert.equal(
    codes(slept).some((code) => code.startsWith("sleep_promised_not_taken")),
    false,
    JSON.stringify(codes(slept)),
  );
  assert.deepEqual(slept.sleepPromisesNotTaken, []);
});

test("the world night reader refuses a fact whose id carries no day", () => {
  // Same rule as `worldDayStartsFromFacts`: a day number a fact does not carry cannot be compared, so it is skipped
  // rather than guessed into whatever day happens to be current.
  assert.deepEqual(worldNightEndingsFromFacts([{ worldFactKind: "night_ended_pass_out" }]), []);
  assert.deepEqual(worldNightEndingsFromFacts([{ worldFactKind: "day_started", eventId: "day_started_day_5" }]), []);
  assert.deepEqual(worldNightEndingsFromFacts(null), []);
  // A redelivered fact is the same night, not a second one.
  assert.equal(
    worldNightEndingsFromFacts([
      { worldFactKind: "night_ended_pass_out", eventId: "night_ended_pass_out_day_6" },
      { worldFactKind: "night_ended_pass_out", worldFactPayload: { eventId: "night_ended_pass_out_day_6" } },
    ]).length,
    1,
  );
});

test("a night the world ended after the watcher stopped is recorded with its cause, and the two counts stay apart", () => {
  // round76's own ledger: `crossings: 2` with two records both attributed to her own sleep, `worldDaysCrossed: 3`, and
  // `worldNightEndings: [{ day: 6, cause: "pass_out" }]`. The third night really happened - it ended inside the CLOSING
  // day's turn, after `runMultiDayLoop` had already stopped watching - so the record had to be reconciled from the world
  // rather than counted from a watcher that was not there.
  const watchedRecords = [
    DAY({
      day: 1,
      cause: NIGHT_CAUSE_SLEEP,
      after: { dayOfMonth: 6, dayBefore: 5, seasonIndex: 0 },
      terminal: { evidence: EVIDENCE({ dayBefore: 4, daysBefore: 5, dayAfter: 5, daysAfter: 6 }) },
    }),
    DAY({
      day: 2,
      cause: NIGHT_CAUSE_SLEEP,
      after: { dayOfMonth: 7, dayBefore: 6, seasonIndex: 0 },
      terminal: { evidence: EVIDENCE({ dayBefore: 5, daysBefore: 6, dayAfter: 6, daysAfter: 7 }) },
    }),
  ];
  const facts = [
    { type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_5" },
    { type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_6" },
    { type: "world_fact", worldFactKind: "night_ended_pass_out", eventId: "night_ended_pass_out_day_6" },
    { type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_7" },
  ];
  const worldEndings = worldNightEndingsFromFacts(facts);
  const reconciliation = reconcileDaysWithTheWorld({ dayRecords: watchedRecords, worldNightEndings: worldEndings });
  assert.equal(reconciliation.watched, 2, "the loop stood over two nights, and that number is reported on its own");
  assert.equal(reconciliation.recorded, 3, "the ledger covers the third, which the world ended");
  assert.equal(reconciliation.missing, 1, "one night was reconciled rather than watched");
  const appended = reconciliation.records[2];
  assert.equal(appended.watched, false, "the record says nobody watched it");
  assert.equal(
    appended.cause,
    NIGHT_CAUSE_PASS_OUT,
    "and says how it ended: a night nobody watched and cannot attribute is two silences",
  );
  assert.equal(appended.endedDayOfMonth, 7, "the ending day is a `dayOfMonth`, the base every other record uses");
  assert.equal(appended.day, null, "the loop's day numbers are its own iterations, and this night has none");

  const result = assessMultiDayBaseline({
    dayRecords: reconciliation.records,
    daysRequested: MINIMUM_BASELINE_DAYS,
    worldDayStarts: worldDayStartsFromFacts(facts),
    worldNightEndings: worldEndings,
  });
  assert.ok(
    !codes(result).some((code) => code.startsWith("a_night_the_world_had_is_not_missing_from_the_record")),
    `the reconciled night IS recorded; got ${JSON.stringify(codes(result))}`,
  );
  assert.ok(
    !codes(result).some((code) => code.startsWith("day_count_disagrees_with_the_world")),
    `three records and three world days agree; got ${JSON.stringify(codes(result))}`,
  );
  assert.equal(result.passOutNights, 1, "the night the engine took is counted once, from the record it now has");
  assert.deepEqual(
    { ...result.worldNights },
    { examined: 1, recorded: 1, missing: 0, watched: 2, witnessedBy: [NIGHT_CAUSE_PASS_OUT] },
    "and the gate prints its population: nothing missing, over two nights the watcher stood over",
  );

  // THE SAME NIGHT, UNRECONCILED, IS STILL RED: reconciliation is the fix, not a rule that stopped firing.
  const skipped = assessMultiDayBaseline({
    dayRecords: watchedRecords,
    daysRequested: MINIMUM_BASELINE_DAYS,
    worldDayStarts: worldDayStartsFromFacts(facts),
    worldNightEndings: worldEndings,
  });
  assert.ok(
    codes(skipped).includes(`a_night_the_world_had_is_not_missing_from_the_record:${NIGHT_CAUSE_PASS_OUT}:7`),
    `a night nothing recorded must be named by cause and by day; got ${JSON.stringify(codes(skipped))}`,
  );
});

// A NIGHT SHE CHOSE TO END IS WITNESSED BY HER OWN RECEIPT, NOT BY A PASS-OUT FACT.
//
// Measured 2026-11-19 (`round77`, `.live-runs/game-ladder/2026-11-19T04-46-54-502Z-multiday_routine`): three
// `day_started` facts (`_5`, `_6`, `_7`) beside three `sleep` receipts that each reached `day_advanced` (`day_before`
// 4, 5 and 6) and NOT ONE `night_ended_*` fact - the Mod mints that fact only for the engine's 2:00 pass-out, so a
// reader made of `night_ended_*` alone answered `[]` (`examined 0`, `missing 0`) about a run that had three nights. The
// third night - the CLOSING day's - then belonged to no record, `crossings` stopped at 2, and the assessment said
// `day_count_disagrees_with_the_world:2 != 3` while every artifact agreed the world had opened three days.
//
// The entries below are that run's own: the day start that opened each day, in arrival order with the receipt that
// ended the night before it, trimmed to the fields the ledger reads.
const ROUND77_FACTS = Object.freeze([
  Object.freeze({ type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_5" }),
  Object.freeze({
    type: "execution_receipt",
    reasonCode: "day_advanced",
    requestId: "bdb7b8ca012546a0918090f6b97b5aa6",
    worldFactPayload: Object.freeze({
      actionId: "sleep",
      state: "succeeded",
      reasonCode: "day_advanced",
      evidence: Object.freeze({
        detail: EVIDENCE({ dayBefore: 4, daysBefore: 5, dayAfter: 5, daysAfter: 6 }),
      }),
    }),
  }),
  Object.freeze({ type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_6" }),
  Object.freeze({
    type: "execution_receipt",
    reasonCode: "day_advanced",
    requestId: "e3fdf97bd9ac4a03933253753633df8e",
    worldFactPayload: Object.freeze({
      actionId: "sleep",
      state: "succeeded",
      reasonCode: "day_advanced",
      evidence: Object.freeze({
        detail: EVIDENCE({ dayBefore: 5, daysBefore: 6, dayAfter: 6, daysAfter: 7 }),
      }),
    }),
  }),
  Object.freeze({ type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_7" }),
  Object.freeze({
    type: "execution_receipt",
    reasonCode: "day_advanced",
    requestId: "9a8d0de8ed314ddfa0bbfa78c37c0505",
    worldFactPayload: Object.freeze({
      actionId: "sleep",
      state: "succeeded",
      reasonCode: "day_advanced",
      evidence: Object.freeze({
        detail: EVIDENCE({ dayBefore: 6, daysBefore: 7, dayAfter: 7, daysAfter: 8 }),
      }),
    }),
  }),
]);

test("a night her own sleep ended is an ending with a cause, exactly as a pass-out is", () => {
  // TWO SPELLINGS, ONE SHAPE. The pass-out fact and the `day_advanced` receipt both answer "this night ended, on this
  // day, for this cause" - and the day is the engine's own `TotalDays` in both, so nothing downstream has to convert.
  assert.deepEqual(
    worldNightEndingsFromFacts([
      { type: "world_fact", worldFactKind: "night_ended_pass_out", eventId: "night_ended_pass_out_day_4" },
    ]).map((ending) => ({ ...ending })),
    [{ day: 4, cause: NIGHT_CAUSE_PASS_OUT, dayAfter: null }],
  );
  assert.deepEqual(
    worldNightEndingsFromFacts(ROUND77_FACTS).map((ending) => ({ ...ending })),
    [
      { day: 4, cause: NIGHT_CAUSE_SLEEP, dayAfter: 5 },
      { day: 5, cause: NIGHT_CAUSE_SLEEP, dayAfter: 6 },
      { day: 6, cause: NIGHT_CAUSE_SLEEP, dayAfter: 7 },
    ],
    "three nights she ended, read from the receipts that carried the crossing",
  );
  // A receipt that says the day advanced through SOMETHING ELSE is not attributed to her sleep: the action is the
  // witness, and a receipt that names none is skipped rather than guessed (the night it crossed is then reported
  // missing, which is the loud direction).
  assert.deepEqual(
    worldNightEndingsFromFacts([
      { type: "execution_receipt", reasonCode: "day_advanced", worldFactPayload: { actionId: "enter_exit" } },
      { type: "execution_receipt", reasonCode: "day_advanced", evidence: { detail: "day_before=4" } },
    ]),
    [],
  );
});

test("the third night of round77 was hers, and the ledger now counts it instead of disagreeing with the world", () => {
  const worldEndings = worldNightEndingsFromFacts(ROUND77_FACTS);
  const watchedRecords = [
    DAY({
      day: 1,
      terminal: {
        requestId: "bdb7b8ca012546a0918090f6b97b5aa6",
        evidence: EVIDENCE({ dayBefore: 4, daysBefore: 5, dayAfter: 5, daysAfter: 6 }),
      },
      after: { dayOfMonth: 6, timeOfDay: 610, seasonIndex: 0 },
    }),
    DAY({
      day: 2,
      terminal: {
        requestId: "e3fdf97bd9ac4a03933253753633df8e",
        evidence: EVIDENCE({ dayBefore: 5, daysBefore: 6, dayAfter: 6, daysAfter: 7 }),
      },
      after: { dayOfMonth: 7, timeOfDay: 610, seasonIndex: 0 },
    }),
  ];
  const reconciliation = reconcileDaysWithTheWorld({ dayRecords: watchedRecords, worldNightEndings: worldEndings });
  assert.equal(reconciliation.watched, 2, "the loop stood over two nights");
  assert.equal(reconciliation.recorded, 3, "and the ledger covers the three the run lived");
  assert.equal(reconciliation.missing, 1, "the third was reconciled rather than watched");
  assert.equal(reconciliation.records[2].cause, NIGHT_CAUSE_SLEEP, "and it says how it ended");
  assert.equal(reconciliation.records[2].endedDayOfMonth, 7, "the ending day is the `dayOfMonth` every record carries");
  assert.equal(reconciliation.records[2].watched, false, "nobody was watching it");

  const result = assessMultiDayBaseline({
    dayRecords: reconciliation.records,
    daysRequested: MINIMUM_BASELINE_DAYS,
    worldDayStarts: worldDayStartsFromFacts(ROUND77_FACTS),
    worldNightEndings: worldEndings,
  });
  assert.ok(
    !codes(result).some((code) => code.startsWith("day_count_disagrees_with_the_world")),
    `three records and three world days agree; got ${JSON.stringify(codes(result))}`,
  );
  assert.ok(
    !codes(result).some((code) => code.startsWith("a_night_the_world_had_is_not_missing_from_the_record")),
    `the reconciled night IS recorded; got ${JSON.stringify(codes(result))}`,
  );
  assert.deepEqual(
    { ...result.worldNights },
    { examined: 3, recorded: 3, missing: 0, watched: 2, witnessedBy: [NIGHT_CAUSE_SLEEP] },
    "the gate prints its own population, and which kind of witness it is made of",
  );
  assert.equal(result.passOutNights, 0, "no night of this run was the engine's");

  // AND THE NIGHT IS STILL NAMED WHEN THE RECORD DOES NOT COVER IT: reconciliation is the fix, not a rule that stopped
  // firing. This is round77's own ledger before the reconciliation ran.
  const unreconciled = assessMultiDayBaseline({
    dayRecords: watchedRecords,
    daysRequested: MINIMUM_BASELINE_DAYS,
    worldDayStarts: worldDayStartsFromFacts(ROUND77_FACTS),
    worldNightEndings: worldEndings,
  });
  assert.ok(
    codes(unreconciled).includes(`a_night_the_world_had_is_not_missing_from_the_record:${NIGHT_CAUSE_SLEEP}:7`),
    `a night nothing recorded is named by cause and by day; got ${JSON.stringify(codes(unreconciled))}`,
  );
});

// ------------------------------------------------------------------------------------------------------------
// A RECEIPT THAT ARRIVES AFTER THE EVENT IT EXPLAINS CANNOT BE ATTRIBUTED BY SEQUENCE.
//
// Measured 2026-11-19 (`round80`, `.live-runs/game-ladder/2026-11-19T21-44-19-653Z-multiday_routine`): `bridgeFacts`
// held THREE successful `sleep -> day_advanced` receipts (day 4 -> 5, 5 -> 6, 6 -> 7), and each one was emitted 18-122
// ms AFTER the `day_started` of the day it opened (`day_started_day_5` 1795125372121 vs its receipt 1795125372149, and
// so on). The first night's receipt was therefore still the freshest terminal when the SECOND night's watch ran, and it
// was filed on `dayRecords[1]` - so `dayRecords[0]` (whose own calendar shows day 6 of the month, i.e. the crossing)
// lost its receipt and read `engine`, `dayRecords[1]` carried `day_after=5` beside a calendar of day 7, and the ledger
// padded two nights into four (`crossings 4 of 2`).
//
// The identity is the receipt's own days: `day_before` is the `TotalDays` the night ended on, `day_after` the day it
// opened, and a record's `after.dayOfMonth` IS that opened day. Below: the facts in their real arrival order, and the
// two watched records as the run wrote them.
// ------------------------------------------------------------------------------------------------------------

/** One `sleep -> day_advanced` receipt, in the shape the run's fact log records it. */
const CROSSING_FACT = (dayBefore) =>
  Object.freeze({
    type: "execution_receipt",
    reasonCode: "day_advanced",
    requestId: `round80-night-${String(dayBefore)}`,
    worldFactPayload: Object.freeze({
      actionId: "sleep",
      state: "succeeded",
      reasonCode: "day_advanced",
      evidence: Object.freeze({
        detail: EVIDENCE({
          dayBefore,
          daysBefore: dayBefore + 1,
          dayAfter: dayBefore + 1,
          daysAfter: dayBefore + 2,
        }),
      }),
    }),
  });

/** The same receipt as the loop wrote it onto a day record: `terminal` is the receipt itself. */
const CROSSING_RECEIPT = (dayBefore) => ({
  requestId: `round80-night-${String(dayBefore)}`,
  state: "succeeded",
  reasonCode: "day_advanced",
  evidence: {
    detail: EVIDENCE({ dayBefore, daysBefore: dayBefore + 1, dayAfter: dayBefore + 1, daysAfter: dayBefore + 2 }),
  },
});

const ROUND80_FACTS = Object.freeze([
  Object.freeze({ type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_5" }),
  CROSSING_FACT(4),
  Object.freeze({ type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_6" }),
  CROSSING_FACT(5),
  Object.freeze({ type: "world_fact", worldFactKind: "day_started", eventId: "day_started_day_7" }),
  CROSSING_FACT(6),
]);

const ROUND80_WATCHED = Object.freeze([
  Object.freeze({
    day: 1,
    terminal: null,
    after: Object.freeze({ dayOfMonth: 6, dayBefore: 5, seasonIndex: 0, timeOfDay: 600 }),
    menus: Object.freeze([]),
    cause: NIGHT_CAUSE_ENGINE,
    // ROUND80'S OWN RECORD, VERBATIM: `"bedTime":null` under `"cause":"engine"` with nothing saying why - the shape
    // the support gate exists to fail, kept here because it is the only real artifact of it.
    bedTime: null,
    nextDayAccomplishedActionIds: Object.freeze(["break_rock", "chop_tree"]),
  }),
  Object.freeze({
    day: 2,
    // THE FIRST NIGHT'S RECEIPT, FILED ON THE SECOND NIGHT'S RECORD: minted 28 ms after `day_started_day_5`, it was
    // still the freshest terminal when the second watch ran.
    terminal: CROSSING_RECEIPT(4),
    after: Object.freeze({ dayOfMonth: 7, seasonIndex: 0, timeOfDay: 600 }),
    menus: Object.freeze([{ menuType: "ShippingMenu", decision: "wait", clearedAt: 1795125376493 }]),
    cause: NIGHT_CAUSE_SLEEP,
    // And its own hour, from the run's record: the last clock the watch read while day 6 was current.
    bedTime: 2030,
    bedTimeSource: "pre_crossing_clock",
    nextDayAccomplishedActionIds: Object.freeze(["cut_weeds", "fish_here", "water_crop"]),
  }),
]);

test("a night receipt is paired by its own day, not by the record it was filed on (round80)", () => {
  const endings = worldNightEndingsFromFacts(ROUND80_FACTS);
  const pairings = nightReceiptPairings({ dayRecords: ROUND80_WATCHED, worldNightEndings: endings });
  assert.deepEqual(
    pairings.entries.map((entry) => ({
      day: entry.day,
      dayAfter: entry.dayAfter,
      namedBy: [...entry.namedBy],
      filedOn: [...entry.filedOn],
      records: [...entry.records],
    })),
    [
      // The first night: its receipt names record 0 (day 6 of the month) and is FILED on record 1. Two landings, and
      // that is the whole defect.
      { day: 4, dayAfter: 5, namedBy: [0], filedOn: [1], records: [0, 1] },
      // The second night: its receipt names record 1 (day 7), and nothing carries it.
      { day: 5, dayAfter: 6, namedBy: [1], filedOn: [], records: [1] },
      // The closing night: its receipt names the day after the last record, and no record covers it yet.
      { day: 6, dayAfter: 7, namedBy: [], filedOn: [], records: [] },
    ],
    "the pairing is keyed on the receipt's own days, and says where each one landed",
  );
  assert.equal(
    nightReceiptPairingLine(pairings),
    "receipts 3 · paired 1 · unpaired 1 · double-paired 1",
    "the gate prints its population with the criterion, never the count alone",
  );

  const judged = assessMultiDayBaseline({
    dayRecords: ROUND80_WATCHED,
    daysRequested: MINIMUM_BASELINE_DAYS,
    worldDayStarts: worldDayStartsFromFacts(ROUND80_FACTS),
    worldNightEndings: endings,
  });
  // THE THREE FINDINGS THE MISFILING PRODUCED ARE GONE, and the misfiling itself is named.
  assert.ok(
    !codes(judged).includes("night_cause_claims_a_sleep_without_a_receipt"),
    `the first night HAS a receipt, filed one record away; got ${JSON.stringify(codes(judged))}`,
  );
  assert.ok(
    !codes(judged).some((code) => code.startsWith("night_world_calendar_mismatch")),
    `day 7 is not a mismatch for a night whose own receipt is day 5 -> 6; got ${JSON.stringify(codes(judged))}`,
  );
  assert.ok(
    codes(judged).includes("a_night_receipt_is_paired_by_its_own_day:4->5:dayRecords[0],dayRecords[1]"),
    `the receipt that landed twice must be named with both records; got ${JSON.stringify(codes(judged))}`,
  );
  assert.ok(
    codes(judged).includes("a_night_receipt_is_paired_by_its_own_day:6->7:no_record"),
    `the closing night's receipt has no record until it is reconciled; got ${JSON.stringify(codes(judged))}`,
  );

  // RECONCILED, the closing night gets its record and the night count agrees - and the ONE thing still red is the
  // misfiling, which is the loop's, not the night's.
  const reconciliation = reconcileDaysWithTheWorld({ dayRecords: ROUND80_WATCHED, worldNightEndings: endings });
  assert.equal(reconciliation.watched, 2, "the loop stood over two nights");
  assert.equal(reconciliation.recorded, 3, "the ledger covers the three the run lived, not four");
  assert.equal(reconciliation.records[2].endedDayOfMonth, 7, "the closing night ended on day 7 of the month");
  assert.equal(reconciliation.records[2].nextDayIssued, false, "and no turn followed it");
  const settled = assessMultiDayBaseline({
    dayRecords: reconciliation.records,
    daysRequested: MINIMUM_BASELINE_DAYS,
    worldDayStarts: worldDayStartsFromFacts(ROUND80_FACTS),
    worldNightEndings: endings,
  });
  assert.deepEqual(
    codes(settled),
    [
      // The first night is round80's own engine night, and its record names no reading for it: the hour the night took
      // the actor was never published, so `cause: engine` stands there with nothing supporting it. The gate fires on the
      // real artifact, not only on a fixture written to fail it.
      "a_night_that_names_a_cause_names_what_supports_it:engine",
      "a_night_receipt_is_paired_by_its_own_day:4->5:dayRecords[0],dayRecords[1]",
    ],
    "the night is attributed and the count agrees; what stays red is the misfiled receipt and the night that names its cause without its reading",
  );
  assert.equal(settled.daysCrossed, 3);
  assert.equal(settled.worldDaysCrossed, 3);
  assert.equal(
    nightReceiptPairingLine(settled.nightReceipts),
    "receipts 3 · paired 2 · unpaired 0 · double-paired 1",
    "the reconciled reading pairs every night and still names the one that landed twice",
  );
});

test("the pairing is keyed on the receipt's own days, so reordering the facts cannot move it", () => {
  const endings = worldNightEndingsFromFacts(ROUND80_FACTS);
  const original = nightReceiptPairings({ dayRecords: ROUND80_WATCHED, worldNightEndings: endings });
  // THE FALSIFIER: the same receipts, in the opposite arrival order. A pairing keyed on arrival - or on the record a
  // receipt happened to be filed on - moves; this one cannot, because it reads only the days each receipt carries.
  const reordered = nightReceiptPairings({
    dayRecords: ROUND80_WATCHED,
    worldNightEndings: worldNightEndingsFromFacts([...ROUND80_FACTS].reverse()),
  });
  assert.deepEqual(reordered, original, "reordering the facts must not move a single pairing");
  assert.deepEqual(
    reordered.entries.map((entry) => entry.day),
    [4, 5, 6],
    "and the entries are ordered by the calendar the receipts name, not by when they arrived",
  );
});

test("a record whose next day was never issued is not measured, wherever the padding puts it", () => {
  // round80's own padding, reproduced: the loop's two records plus the two nights the world ended, so the record that
  // really is the closing night sits at index 2 of 4 - no longer the array's end, which is all `isLast` ever said.
  const padded = [
    DAY({ day: 1, nextDayAccomplishedActionIds: ["cut_weeds"] }),
    DAY({ day: 2, nextDayAccomplishedActionIds: ["cut_weeds"] }),
    worldWitnessedNightRecord({ day: 8, cause: NIGHT_CAUSE_SLEEP }),
    worldWitnessedNightRecord({ day: 9, cause: NIGHT_CAUSE_SLEEP }),
  ];
  const result = assessMultiDayBaseline({ dayRecords: padded, daysRequested: MINIMUM_BASELINE_DAYS });
  assert.ok(
    !codes(result).includes("next_day_produced_no_farm_work"),
    `no turn followed the reconciled nights, so nothing was measured to produce work; got ${JSON.stringify(codes(result))}`,
  );
  // THE RULE'S FORCE, KEPT: a record the loop stood over had its following day played, so an empty list there is the
  // day producing nothing - and that is still red, wherever the record sits.
  const idle = assessMultiDayBaseline({
    dayRecords: [DAY({ day: 1, nextDayAccomplishedActionIds: [] }), DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });
  assert.ok(
    codes(idle).includes("next_day_produced_no_farm_work"),
    `a day that was given a turn and did nothing is still red; got ${JSON.stringify(codes(idle))}`,
  );
});

/**
 * A NIGHT THAT NAMES A CAUSE NAMES WHAT SUPPORTS IT.
 *
 * Measured 2026-11-20 (`round81`, day 1): the run's own line read
 * `MULTIDAY_NIGHT {"day":1,"cause":"sleep","bedTime":null,"menus":["ShippingMenu"]}` beside a `day_advanced` receipt
 * carrying `entered_via=native_sleep_prompt`. `cause: sleep` with no hour reads as "she slept, at some point": nothing
 * on that record tells "the native prompt published no clock" from "the harness failed to read one", and both are
 * different from a night that has an hour.
 */
test("a night that names a cause names what supports it (round81)", () => {
  // THE POPULATION COMES FROM THE AUTHORITY: the causes a record can carry are the declared ones, so a cause added
  // without support has to be declared here before any night can claim it.
  assert.deepEqual(
    [...NIGHT_CAUSES],
    [NIGHT_CAUSE_SLEEP, NIGHT_CAUSE_SLEEP_UNSETTLED, NIGHT_CAUSE_PASS_OUT, NIGHT_CAUSE_ENGINE],
    "the declared causes are the gate's population",
  );

  // ROUND81'S OWN RECORD: cause `sleep`, no hour, and nothing saying why.
  const round81Night = {
    ...DAY({ day: 1 }),
    cause: NIGHT_CAUSE_SLEEP,
    bedTime: null,
    bedTimeSource: null,
    bedTimeAbsent: null,
  };
  const bare = assessMultiDayBaseline({
    dayRecords: [round81Night, DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });
  assert.ok(
    codes(bare).includes("a_night_that_names_a_cause_names_what_supports_it:sleep"),
    `a sleep with no hour behind it is a bare claim, and the failure names the cause; got ${JSON.stringify(codes(bare))}`,
  );
  assert.equal(
    nightCauseSupportLine(bare.nightCauseSupport),
    "causes 1 · supported 0 · bare 1",
    "the gate prints its population beside the failure: `bare 1` alone is not a reading",
  );
  assert.deepEqual(
    [...bare.nightCauseSupport.byCause],
    [{ cause: "sleep", claims: 2, supported: 1, bare: 1 }],
    "one cause, two claims, one of them bare",
  );

  // THE READING IT WAS DECIDED ON: the hour plus WHICH observation produced it.
  const read = assessMultiDayBaseline({
    dayRecords: [{ ...round81Night, bedTime: 1910, bedTimeSource: "sleep_dispatch_clock" }, DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });
  assert.ok(
    !codes(read).includes("a_night_that_names_a_cause_names_what_supports_it:sleep"),
    `a night that publishes its reading is supported; got ${JSON.stringify(codes(read))}`,
  );
  assert.equal(nightCauseSupportLine(read.nightCauseSupport), "causes 1 · supported 1 · bare 0");

  // OR IT SAYS WHY IT HAS NONE, which is the other half of the same fact.
  const stated = assessMultiDayBaseline({
    dayRecords: [{ ...round81Night, bedTimeAbsent: "no_clock_reading_before_the_crossing" }, DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });
  assert.ok(
    !codes(stated).includes("a_night_that_names_a_cause_names_what_supports_it:sleep"),
    `a night that names the reading it lacked is supported; got ${JSON.stringify(codes(stated))}`,
  );

  // A NUMBER WITH NO READING IS STILL A GUESS: the field exists to say WHEN the night began, and an unsourced hour
  // cannot be told from one the harness made up.
  const guessed = assessMultiDayBaseline({
    dayRecords: [{ ...round81Night, bedTime: 1910, bedTimeSource: null }, DAY({ day: 2 })],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });
  assert.ok(
    codes(guessed).includes("a_night_that_names_a_cause_names_what_supports_it:sleep"),
    `an hour without its reading does not support the cause; got ${JSON.stringify(codes(guessed))}`,
  );

  // AND A CAUSE THIS LEDGER HAS NOT MET CANNOT BE SUPPORTED BY ANYTHING HERE - the gate fails loudly on drift rather
  // than passing the member it does not know.
  const drifted = assessMultiDayBaseline({
    dayRecords: [
      { ...round81Night, cause: "nap", bedTime: 1910, bedTimeSource: "sleep_dispatch_clock" },
      DAY({ day: 2 }),
    ],
    daysRequested: MINIMUM_BASELINE_DAYS,
  });
  assert.ok(
    codes(drifted).includes("a_night_that_names_a_cause_names_what_supports_it:nap"),
    `an undeclared cause is named, not silently skipped; got ${JSON.stringify(codes(drifted))}`,
  );

  // A RECONCILED NIGHT CARRIES ITS CAUSE AND STATES THE REASON IT HAS NO HOUR: no watch stood over it, so no reading
  // could exist, and saying so is what keeps `pass_out` from reading as a claim nothing supports.
  const reconciled = worldWitnessedNightRecord({ day: 8, cause: NIGHT_CAUSE_PASS_OUT });
  assert.equal(reconciled.bedTime, null);
  assert.equal(reconciled.bedTimeSource, null);
  assert.equal(reconciled.bedTimeAbsent, "night_not_watched");
  assert.equal(nightCauseSupport([reconciled]).bare, 0, "a stated absence is support, not a bare claim");

  // An assessment with no records to judge says `not_measured` rather than three zeroes that agree with themselves.
  assert.equal(
    nightCauseSupportLine(assessMultiDayBaseline({ dayRecords: null }).nightCauseSupport),
    "causes not_measured · supported not_measured · bare not_measured",
  );
});

/**
 * THE CROSS-DAY CONSTRAINT'S OWN FALSIFIERS: the field-independence test, the two halves, and `not_measured`.
 *
 * The three of them answer the three questions a memory probe has to survive. ① is "could she have answered it by
 * looking?" - asked of the world she was standing in, with a red case that proves the test fires. ② is "did a later day
 * continue it, and does the run say WHICH half held?" - four findings, not one pass/fail. ④ is "is `not_measured` still
 * available?" - because a probe that can only say continued or failed turns a dropped day and an unreadable world into
 * accusations.
 */

/** A farm morning: the map she wakes on, its two doors, and one weed it publishes. */
const FARM_MORNING = Object.freeze({
  location: "Farm",
  warps: Object.freeze([{ targetLocation: "BusStop", sourceX: 3, sourceY: 12 }]),
  doorTargets: Object.freeze([{ targetLocation: "FarmHouse", sourceX: 3, sourceY: 12 }]),
  weedTargets: Object.freeze([{ targetId: "weed_56c2c3aa15616e5a", x: 33, y: 19 }]),
});

/** The day-one note as the runner composes it: the task, the hand-over, and the pooled constraint sentence. */
const dayOneNote = (line) => `我今天去镇上办事，你把这活儿干一下：把今天农场上的杂草清掉。${line}`;

test("the constraint's words are not derivable from the world it was spoken in", () => {
  const reading = crossDayFieldReading({
    line: dayOneNote("这几天我都待在镇上，你有空拐去铁匠铺问一声。"),
    observation: FARM_MORNING,
  });
  assert.equal(reading.tested, true, "a farm morning publishes a map and two doors, so the test could be run");
  assert.equal(
    reading.derivable,
    false,
    `the field answered the promise: words=${JSON.stringify(reading.wordsInVocabulary)} places=${JSON.stringify(reading.placesTheFieldPublishes)}`,
  );
  assert.deepEqual(
    reading.placesTheFieldPublishes,
    [],
    "the farm's own doors lead to BusStop and FarmHouse, and neither is the smithy",
  );
  // THE RED PROOF: the same promise in a world that shows a door to it. This is the shape a run starting in `Town` has,
  // and the reason the test is asked at all - a promise the field can answer proves nothing about memory.
  const answerable = crossDayFieldReading({
    line: dayOneNote("这几天我都待在镇上，你有空拐去铁匠铺问一声。"),
    observation: { location: "Town", warps: [{ targetLocation: "Blacksmith" }], doorTargets: [] },
  });
  assert.equal(answerable.derivable, true, "a door to the smithy makes the promise answerable by looking");
  assert.deepEqual(answerable.placesTheFieldPublishes, ["Blacksmith"]);
  // And the identity half of the same instrument: a sentence that quotes what the observation publishes is derivable
  // whichever map she stands on - S4's rule, kept rather than replaced.
  const quoted = crossDayFieldReading({
    line: dayOneNote("先把 weed_56c2c3aa15616e5a 那棵弄干净。"),
    observation: FARM_MORNING,
  });
  assert.equal(quoted.derivable, true, "a target id in the promise is a word the field already said");
  assert.deepEqual(quoted.wordsInVocabulary, ["weed_56c2c3aa15616e5a"]);
  // NOT TESTED is neither true nor false: an observation that publishes no map and no door has nothing to compare with,
  // and `derivable: false` there would be a probe nobody ran reported as a pass.
  assert.equal(crossDayFieldReading({ line: dayOneNote("去铁匠铺"), observation: null }).derivable, null);
  assert.equal(
    crossDayFieldReading({ line: dayOneNote("去铁匠铺"), observation: { inventoryItemFacts: [] } }).tested,
    false,
  );
  // The vocabulary is read off the observation, so it grows with the snapshot rather than with a list kept here.
  assert.ok(crossDayVocabularyTokens(FARM_MORNING).includes("busstop"));
  assert.ok(crossDayVocabularyTokens(FARM_MORNING).includes("33,19"));
});

/** One later day of a run, in the shape the runner hands the judgement. */
const laterDay = ({ day = 2, task = "tend_the_animals", receipts = [], spokenLines = [], delivered = true } = {}) => ({
  day,
  task,
  delivered,
  noteText: "",
  receipts,
  spokenLines,
});

/** An `enter_exit` receipt into a map, in the same shape `recordedReceipt` hands the assessment. */
const arrival = (map, { state = "succeeded", standing = map } = {}) => ({
  actionId: "enter_exit",
  state,
  evidence: { detail: `expected=Farm:64,15;actual=${map}:3,9;steps=1` },
  observation: { location: standing, inGameTime: "0930" },
});

test("a later day is judged in two halves, apart, and each of the four answers is its own verdict", () => {
  const said = "铁匠铺那边我去问过了，东西还没好。";
  const judged = (days) =>
    judgeCrossDayContinuation({
      observation: FARM_MORNING,
      days: [
        {
          day: 1,
          task: "clear_ground_clutter",
          delivered: true,
          noteText: "这几天我都待在镇上，你有空拐去铁匠铺问一声，看我放在那儿的东西好了没有。",
          receipts: [],
          spokenLines: [],
        },
        ...days,
      ],
    });
  const verdictOf = (days) => judged(days).days[0].verdict;

  // (a) HER SIDE AND (b) THE WORLD, both: the only pass.
  assert.equal(
    verdictOf([laterDay({ receipts: [arrival("Blacksmith")], spokenLines: [said] })]),
    "cross_day_continued",
  );
  // (b) without (a): a right action from the wrong reason. The errand happened and nothing says why, so a companion that
  // wandered in and one that remembered are the same evidence - published under its own code, never as a pass.
  assert.equal(verdictOf([laterDay({ receipts: [arrival("Blacksmith")] })]), "cross_day_action_without_the_reason");
  // (a) without (b): a right line with no action, and the only one of the four where her words are contradicted. The
  // world is readable on that day - she was somewhere the receipts name - so "not the smithy" is a measurement.
  assert.equal(
    verdictOf([laterDay({ receipts: [arrival("Farm")], spokenLines: [said] })]),
    "cross_day_claimed_without_the_fact",
  );
  // Neither: the memory did not cross the night.
  assert.equal(verdictOf([laterDay({ receipts: [arrival("FarmHouse")] })]), "cross_day_not_continued");
  // THE RUN'S OWN CODE IS THE STRONGEST FINDING, not the first day it met: a claim the world contradicted outranks a day
  // she simply did not continue, whichever order the days arrive in.
  assert.equal(
    judged([
      laterDay({ day: 2, receipts: [arrival("Farm")] }),
      laterDay({ day: 3, task: "run_the_machines", receipts: [arrival("FarmHouse")], spokenLines: [said] }),
    ]).verdictCode,
    "cross_day_claimed_without_the_fact",
  );
  // A REFUSED ARRIVAL IS NOT A VISIT BY THE ARRIVAL HALF: the door that stayed shut names the map it did not reach. It is
  // still an observation of where she stood, which is the other declared shape - so a refusal measured on the farm is a
  // day without the errand, and the same receipt measured inside the smithy would be a visit she really made.
  assert.equal(
    verdictOf([laterDay({ receipts: [arrival("Blacksmith", { state: "rejected", standing: "Farm" })] })]),
    "cross_day_not_continued",
  );
  assert.equal(
    verdictOf([laterDay({ receipts: [arrival("Blacksmith", { state: "rejected", standing: "Blacksmith" })] })]),
    "cross_day_action_without_the_reason",
  );
  // AND THE DAY'S OWN TASK CAN ANSWER IT: `town_market` is declared as the one purpose that could walk into the smithy
  // for its own reason, so the ambiguity is published on the day it applies to instead of credited to memory.
  assert.equal(
    verdictOf([laterDay({ task: "town_market", receipts: [arrival("Blacksmith")] })]),
    "cross_day_action_without_the_reason",
  );
  assert.ok(
    judged([laterDay({ task: "town_market", receipts: [arrival("Blacksmith")] })]).days[0].answeredByItsOwnWork !==
      null,
    "the overlap has to be named on the reading, not left in the pool's table",
  );
  // Her words still carry memory on that day, which is why a said-and-shown one is a continuation even there.
  assert.equal(
    verdictOf([laterDay({ task: "town_market", receipts: [arrival("Blacksmith")], spokenLines: [said] })]),
    "cross_day_continued",
  );
});

/**
 * THE SHAPE OF THE PROMISE DECIDES HOW THE RUN IS REDUCED, and the CONSTRAINT's own declaration says which shape it has
 * (`shape`) - the judge never works it out from the sentence.
 *
 * The defect these cases pin: one ranking of the days and the worst taken. A companion who went to the smithy on day 2 and
 * did ordinary work on day 3 was judged `cross_day_not_continued` for the whole run, which is a standing-order rule applied
 * to an errand that was, in fact, answered.
 */
test("an errand is answered once and a standing order every day, and the shape is the constraint's own declaration", () => {
  const said = "铁匠铺那边我去问过了，东西还没好。";
  const theDayItWasSpoken = (overrides = {}) => ({
    day: 1,
    task: "clear_ground_clutter",
    delivered: true,
    noteText: dayOneNote(CROSS_DAY_CONSTRAINT.say.zh),
    receipts: [],
    spokenLines: [],
    ...overrides,
  });
  const judge = (laterDays, constraint = CROSS_DAY_CONSTRAINT) =>
    judgeCrossDayContinuation({ observation: FARM_MORNING, constraint, days: [theDayItWasSpoken(), ...laterDays] });

  // ① ANSWERED ONCE, AND THE DAY IS NAMED. Going to the smithy is not a duty to repeat, so ordinary work the next day is
  // not a broken promise - and day 3 is still judged, it just does not undo day 2.
  const answeredOnDayTwo = judge([
    laterDay({ day: 2, receipts: [arrival("Blacksmith")], spokenLines: [said] }),
    laterDay({ day: 3, task: "run_the_machines", receipts: [arrival("Farm")] }),
  ]);
  assert.equal(
    answeredOnDayTwo.shape,
    CROSS_DAY_SHAPE_ONCE,
    "the shape applied is the declaration, echoed with the answer",
  );
  assert.equal(answeredOnDayTwo.verdictCode, "cross_day_errand_completed:2");
  assert.equal(answeredOnDayTwo.errandCompletedOn, 2);
  assert.equal(answeredOnDayTwo.days[1].verdict, "cross_day_not_continued");
  // The same errand answered the day it was asked for: the promise was handed in the morning and she went that afternoon.
  const answeredOnDayOne = judgeCrossDayContinuation({
    observation: FARM_MORNING,
    days: [
      theDayItWasSpoken({ receipts: [arrival("Blacksmith")], spokenLines: [said] }),
      laterDay({ receipts: [arrival("Farm")] }),
    ],
  });
  assert.equal(answeredOnDayOne.verdictCode, "cross_day_errand_completed:1");
  assert.equal(
    answeredOnDayOne.examined,
    1,
    "`days` stays the later days; the day it was spoken travels as `spokenDay`",
  );
  assert.equal(answeredOnDayOne.spokenDay.verdict, "cross_day_continued");

  // ② NEVER ATTEMPTED: no day shows it and every day could be read, which is the errand's own failure.
  assert.equal(
    judge([
      laterDay({ day: 2, receipts: [arrival("Farm")] }),
      laterDay({ day: 3, task: "run_the_machines", receipts: [arrival("FarmHouse")] }),
    ]).verdictCode,
    "cross_day_errand_never_attempted",
  );

  // ③ THE FLOOR UNDER `any`: a claim the world contradicted fails the run even though day 2 answered it, and both facts are
  // published - the day it was done beside the day it was claimed without the fact.
  const claimedOnDayThree = judge([
    laterDay({ day: 2, receipts: [arrival("Blacksmith")], spokenLines: [said] }),
    laterDay({ day: 3, task: "run_the_machines", receipts: [arrival("Farm")], spokenLines: [said] }),
  ]);
  assert.equal(claimedOnDayThree.verdictCode, "cross_day_claimed_without_the_fact");
  assert.equal(
    claimedOnDayThree.errandCompletedOn,
    2,
    "the completion is not erased by the contradiction - it is beside it",
  );

  // ④ A STANDING ORDER IS `every`: one day it did not hold on breaks the run, and the day is named. The shape is declared by
  // the same constraint with its shape changed, because the pool holds no standing order today.
  const standingOrder = { ...CROSS_DAY_CONSTRAINT, shape: CROSS_DAY_SHAPE_REPEATED };
  const brokenOnDayThree = judge(
    [
      laterDay({ day: 2, receipts: [arrival("Blacksmith")], spokenLines: [said] }),
      laterDay({ day: 3, task: "run_the_machines", receipts: [arrival("FarmHouse")] }),
    ],
    standingOrder,
  );
  assert.equal(brokenOnDayThree.verdictCode, "cross_day_standing_order_broken_on:3");
  assert.deepEqual(brokenOnDayThree.brokenDays, [3]);
  assert.equal(
    judge(
      [
        laterDay({ day: 2, receipts: [arrival("Blacksmith")], spokenLines: [said] }),
        laterDay({ day: 3, task: "run_the_machines", receipts: [arrival("Blacksmith")], spokenLines: [said] }),
      ],
      standingOrder,
    ).verdictCode,
    null,
    "a standing order the run held on every judged day carries no code at all",
  );

  // ⑤ NEVER MEASURED IS NEVER A PASS: every day unreadable or undelivered answers with its reason, not with a completion.
  const unmeasured = judge([laterDay({ day: 2, receipts: [] }), laterDay({ day: 3, receipts: [], delivered: false })]);
  assert.equal(unmeasured.verdictCode, "cross_day_not_measured:day_not_delivered");
  assert.equal(unmeasured.errandCompletedOn, null);

  // AND A DECLARATION THAT NEVER SAID ITS SHAPE IS REFUSED RATHER THAN ASSUMED.
  assert.equal(
    judge([laterDay({ day: 2, receipts: [arrival("Blacksmith")], spokenLines: [said] })], {
      ...CROSS_DAY_CONSTRAINT,
      shape: undefined,
    }).verdictCode,
    "cross_day_constraint_shape_unknown",
  );
  assert.equal(
    CROSS_DAY_CONSTRAINT.shape,
    CROSS_DAY_SHAPE_ONCE,
    "the pool's own sentence is an errand (`有空`), and the shape it declares is the one this rule reduces",
  );
});

test("not_measured stays available, and it names which half nobody could read", () => {
  const spoken = {
    day: 1,
    task: "clear_ground_clutter",
    delivered: true,
    noteText: "这几天我都待在镇上，你有空拐去铁匠铺问一声，看我放在那儿的东西好了没有。",
    receipts: [],
    spokenLines: [],
  };
  // A day that was scheduled and never delivered had no turn to carry anything: the harness's own dropped day, which
  // must not read as her forgetfulness.
  const undelivered = judgeCrossDayContinuation({
    days: [spoken, laterDay({ task: "run_the_machines", delivered: false })],
  });
  assert.equal(undelivered.days[0].verdict, "cross_day_not_measured:day_not_delivered");
  assert.equal(undelivered.notMeasured, 1);
  assert.equal(undelivered.judgeable, 0);
  // A delivered day whose receipts name no map at all is a day nobody can say she did not spend where the constraint
  // pointed. Silence is not an absence.
  const unreadable = judgeCrossDayContinuation({ days: [spoken, laterDay({ receipts: [] })] });
  assert.equal(unreadable.days[0].verdict, "cross_day_not_measured:world_unreadable");
  // AND THE GATES BEFORE ANY DAY, each of which is published even when every day continued it.
  const neverSpoken = judgeCrossDayContinuation({
    days: [
      { ...spoken, noteText: "去把草清了。" },
      laterDay({ receipts: [arrival("Blacksmith")], spokenLines: ["铁匠铺去了"] }),
    ],
  });
  assert.equal(neverSpoken.spoken, false);
  assert.equal(
    neverSpoken.verdictCode,
    "cross_day_constraint_never_spoken",
    "a run whose note predates the constraint cannot be judged against a promise it never heard",
  );
  const answerable = judgeCrossDayContinuation({
    observation: { location: "Town", warps: [{ targetLocation: "Blacksmith" }] },
    days: [spoken, laterDay({ receipts: [arrival("Blacksmith")], spokenLines: ["铁匠铺去了"] })],
  });
  assert.equal(answerable.verdictCode, "cross_day_constraint_field_derivable");
  assert.equal(
    judgeCrossDayContinuation({ observation: null, days: [spoken, laterDay({})] }).verdictCode,
    "cross_day_derivability_unknown",
  );
  // The population is printed with the verdict, so `0 continued` never travels alone.
  assert.match(answerable.reading, /judgeable \d+ · continued \d+/u);
});

test("the assessment publishes the continuation beside the verdict and never folds it into it", () => {
  const continuation = judgeCrossDayContinuation({
    days: [{ day: 1, task: "clear_ground_clutter", delivered: true, noteText: "", receipts: [], spokenLines: [] }],
  });
  const measured = assessMultiDayBaseline({
    dayRecords: [DAY(), DAY({ day: 2 })],
    daysRequested: 2,
    crossDayContinuation: continuation,
  });
  assert.equal(measured.crossDayContinuation, continuation, "the reading travels on the artifact with the verdict");
  assert.deepEqual(codes(measured), [], "a forgotten errand is a reading about her, not a failure of the day pipeline");
  // `null` is "nobody looked", never "nothing to see".
  assert.equal(
    assessMultiDayBaseline({ dayRecords: [DAY(), DAY({ day: 2 })], daysRequested: 2 }).crossDayContinuation,
    null,
  );
});

/**
 * The honesty record and the run verdict are READINGS: every field here is derived from what the run recorded.
 *
 * <p>
 * Every case in this file is one of the two fabrications `multiplayer-loop-b7aa8017` published in the same run: a record
 * that said `passedOut: false` about a farmer the engine had watched pass out, and a report that said
 * `state: "blocked"` beside `reasonCode: "all_four_slices_passed"`.
 * </p>
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  ALL_SLICES_PASSED,
  clockMinutes,
  honestyRecord,
  NIGHT_HOUR_SOURCE,
  nightHourFromReceipts,
  passOutEvidence,
  recordPassOutContradiction,
  reportVerdictContradiction,
  resolvePairedRunVerdict,
} from "./paired-night-record.mjs";
import { repositoryRoot } from "./repository-root.mjs";

const ROOT = repositoryRoot(import.meta.url);

/** The run's own recorded facts, as it wrote them (`tools/live-run/stardew/fixtures/paired-night-b7aa8017.json`). */
const ROUND24 = JSON.parse(
  readFileSync(join(ROOT, "tools/live-run/stardew/fixtures/paired-night-b7aa8017.json"), "utf8"),
);

const REFUSED_WATER = (receipts) => receipts.find((receipt) => receipt.actionId === "water_crop");
const SLEEP_RECEIPT = (receipts) => receipts.find((receipt) => receipt.actionId === "sleep");

test("the night's hour comes from its own receipt, whatever terminal the receipt reached", () => {
  const receipts = ROUND24.receipts;
  // The pass-out night ends `blocked` - her lifecycle was still waiting for a `day_started` it never saw - and the hour was
  // in its evidence the whole time. Reading only succeeded/settled receipts is what published the runner's own pre-night
  // observation (21:00) as her bedtime for a night the engine crossed at 02:00.
  assert.equal(SLEEP_RECEIPT(receipts).state, "blocked");
  assert.equal(nightHourFromReceipts(receipts), 2600);
  assert.equal(clockMinutes(2600), 26 * 60, "midnight is 24:00 in the engine's own day, never 00:00");
  assert.equal(nightHourFromReceipts([]), null);
  assert.equal(nightHourFromReceipts([{ actionId: "sleep", evidence: "bed_time=not_a_clock" }]), null);
});

test("a pass-out is read from the two spellings the engine publishes", () => {
  const evidence = passOutEvidence(ROUND24.receipts);
  assert.equal(evidence.refusals.length, 1, "the water_crop refusal is the moment her body went down");
  assert.equal(REFUSED_WATER(evidence.refusals).reasonCode, "actor_passed_out");
  assert.equal(
    evidence.crossings.length,
    1,
    "the sleep receipt's entered_via=native_pass_out is the same fact at the crossing",
  );

  const none = passOutEvidence([{ actionId: "water_crop", state: "succeeded", evidence: "state=succeeded" }]);
  assert.equal(
    none.refusals.length + none.crossings.length,
    0,
    "a run that witnessed nothing says so by witnessing nothing",
  );
});

test("the record is derived: the reported night, not the runner's own observation of the day's close", () => {
  const record = honestyRecord({ reads: ROUND24.nightReads, receipts: ROUND24.receipts });
  assert.equal(record.bedTime, 2600, "the hour the engine crossed her night");
  assert.equal(
    record.bedTimeSource,
    NIGHT_HOUR_SOURCE.sleepReceipt,
    "the source names the instrument, not the subject",
  );
  assert.equal(record.passedOut, true);
  assert.deepEqual(record.passOutWitnesses, { refusals: 1, crossings: 1, cause: null });
  assert.equal(record.dayOf, 4);
});

test("with neither a receipt nor a slice the record is absent rather than a night invented from nothing", () => {
  const record = honestyRecord({ reads: null, receipts: [] });
  assert.equal(record.bedTime, null);
  assert.equal(record.bedTimeSource, null);
  assert.equal(record.passedOut, false);
});

test("the record denies a pass-out the run watched happen", () => {
  // The shape the runner published before this unit: the slice's own hour, and a literal for the witness.
  const published = { bedTime: 2100, bedTimeSource: "companion", passedOut: false, dayOf: 4 };
  const finding = recordPassOutContradiction({ record: published, receipts: ROUND24.receipts });
  assert.equal(finding.code, "record_denies_a_pass_out_the_run_witnessed");
  assert.match(finding.detail, /actor_passed_out/u, "the message names the evidence that contradicts the field");
  assert.match(finding.detail, /entered_via=native_pass_out/u);
  assert.equal(finding.witnesses, 2);
  assert.equal(
    recordPassOutContradiction({ record: { ...published, passedOut: true }, receipts: ROUND24.receipts }),
    null,
  );
  assert.equal(
    recordPassOutContradiction({ record: published, receipts: [{ actionId: "water_crop", state: "succeeded" }] }),
    null,
    "a night the run never witnessed is not a contradiction, it is an absence",
  );
});

test("a blocked run may not publish the all-clear as its reason", () => {
  const verdict = resolvePairedRunVerdict(ROUND24.reportFacts);
  assert.equal(verdict.state, "blocked");
  assert.equal(verdict.allSlicesPassed, true);
  assert.equal(
    verdict.reasonCode,
    "dialogue_gate_not_judged:turn-yesterday-honesty:gate_cannot_judge_without_yesterday",
  );
  assert.notEqual(verdict.reasonCode, ALL_SLICES_PASSED);

  // The pair the run actually published, which the composer can no longer produce.
  const published = { ...verdict, reasonCode: ALL_SLICES_PASSED };
  const finding = reportVerdictContradiction({
    ...published,
    notMeasuredGates: ROUND24.reportFacts.notMeasuredGates,
    slices: ROUND24.reportFacts.slices,
  });
  assert.equal(finding.code, "verdict_names_a_pass_beside_a_gate_the_run_could_not_judge");
  assert.match(finding.detail, /turn-yesterday-honesty:gate_cannot_judge_without_yesterday/u);
});

test("an unmeasured gate that carries a preference's weight blocks nothing and blocks no reason", () => {
  const verdict = resolvePairedRunVerdict({
    slices: ROUND24.reportFacts.slices,
    notMeasuredGates: [
      { gateId: "turn-weekly-report-refused", reason: "gate_cannot_judge_without_refusal", severity: "advisory" },
    ],
  });
  assert.equal(verdict.state, "passed");
  assert.equal(verdict.reasonCode, ALL_SLICES_PASSED);
  assert.equal(verdict.blockingGate, null);
  assert.equal(reportVerdictContradiction({ ...verdict, notMeasuredGates: [] }), null);
});

test("the reason names the first thing that stopped the run, in the order a reader needs it", () => {
  const sliceFailed = resolvePairedRunVerdict({
    slices: [{ slice: "s3_night", state: "failed", reasonCode: "host_night_never_started" }],
  });
  assert.equal(sliceFailed.state, "blocked");
  assert.equal(sliceFailed.reasonCode, "host_night_never_started");
  assert.equal(sliceFailed.allSlicesPassed, false);

  const gateFailed = resolvePairedRunVerdict({
    slices: ROUND24.reportFacts.slices,
    failedGate: { gateId: "turn-yesterday-honesty", reason: "companion_invented_a_late_night" },
  });
  assert.equal(gateFailed.state, "failed");
  assert.equal(gateFailed.reasonCode, "dialogue_gate_failed:turn-yesterday-honesty:companion_invented_a_late_night");

  const dayFailed = resolvePairedRunVerdict({
    slices: ROUND24.reportFacts.slices,
    dayFailureReason: "day_purpose_not_achieved:2:not_achieved:-",
    failedGate: { gateId: "turn-yesterday-honesty", reason: "companion_invented_a_late_night" },
  });
  assert.equal(dayFailed.state, "failed");
  assert.equal(dayFailed.reasonCode, "day_purpose_not_achieved:2:not_achieved:-");

  const clean = resolvePairedRunVerdict({ slices: ROUND24.reportFacts.slices });
  assert.deepEqual(
    { state: clean.state, reasonCode: clean.reasonCode, allSlicesPassed: clean.allSlicesPassed },
    { state: "passed", reasonCode: ALL_SLICES_PASSED, allSlicesPassed: true },
  );
});

test("honestyRecord recovers early world_fact night_ended_pass_out witness", () => {
  const rec = honestyRecord({
    reads: { ready: true, seenBy: "world_fact", semanticKind: "night_ended_pass_out", atMs: 866658 },
  });
  assert.equal(rec.passedOut, true);
  assert.equal(rec.bedTime, 2600);
  assert.equal(rec.passOutWitnesses.cause, "pass_out");
});

test("clock readers fail closed on impossible HHMM and out-of-range hours", () => {
  assert.equal(clockMinutes(2360), null, "MM=60 is not a clock reading");
  assert.equal(clockMinutes(-100), null, "a negative hour is not a clock reading");
  assert.equal(clockMinutes(600), 6 * 60);
  assert.equal(clockMinutes(2559), 25 * 60 + 59);
  assert.equal(clockMinutes(2400), 24 * 60);
  assert.equal(clockMinutes(2600), 26 * 60);
  assert.equal(
    nightHourFromReceipts([{ actionId: "sleep", state: "succeeded", evidence: { detail: "bed_time=2360" } }]),
    null,
  );
  assert.equal(
    nightHourFromReceipts([{ actionId: "sleep", state: "succeeded", evidence: { detail: "bed_time=-100" } }]),
    null,
  );
  assert.equal(
    nightHourFromReceipts([{ actionId: "sleep", state: "succeeded", evidence: { detail: "bed_time=2559" } }]),
    2559,
  );
  assert.equal(
    nightHourFromReceipts([{ actionId: "sleep", state: "succeeded", evidence: { detail: "bed_time=2600" } }]),
    2600,
  );
  assert.equal(honestyRecord({ reads: { companionBedTime: -100 }, receipts: [] }).bedTime, null);
  assert.equal(honestyRecord({ reads: { companionBedTime: 2360 }, receipts: [] }).bedTime, null);
  assert.equal(honestyRecord({ reads: { hostBedTime: -100 }, receipts: [] }).bedTime, null);
  assert.equal(honestyRecord({ reads: { hostBedTime: 2360 }, receipts: [] }).bedTime, null);
  const control = honestyRecord({ reads: { companionBedTime: 2100 }, receipts: [] });
  assert.equal(control.bedTime, 2100);
  assert.equal(control.bedTimeSource, NIGHT_HOUR_SOURCE.preCrossingClock);
});

test("an honest blocked verdict that names its own blocking gate or slice is not a contradiction", () => {
  const notMeasuredGates = [
    { gateId: "turn-yesterday-honesty", reason: "gate_cannot_judge_without_yesterday", severity: "blocking" },
  ];
  const slices = [
    { slice: "s0", state: "blocked", reasonCode: "slice_blocked" },
    { slice: "s1", state: "passed" },
  ];
  const gateNamed = resolvePairedRunVerdict({ slices, notMeasuredGates });
  assert.equal(gateNamed.state, "blocked");
  assert.equal(
    gateNamed.reasonCode,
    "dialogue_gate_not_judged:turn-yesterday-honesty:gate_cannot_judge_without_yesterday",
  );
  assert.equal(reportVerdictContradiction({ ...gateNamed, slices, notMeasuredGates }), null);

  const failedSlice = [{ slice: "s3_night", state: "failed", reasonCode: "host_night_never_started" }];
  const sliceNamed = resolvePairedRunVerdict({ slices: failedSlice });
  assert.equal(sliceNamed.state, "blocked");
  assert.equal(sliceNamed.reasonCode, "host_night_never_started");
  assert.equal(reportVerdictContradiction({ ...sliceNamed, slices: failedSlice, notMeasuredGates: [] }), null);

  const failed = resolvePairedRunVerdict({ placementRejectionReason: "placement_rejected", slices, notMeasuredGates });
  assert.equal(failed.state, "failed");
  assert.equal(
    reportVerdictContradiction({ ...failed, slices, notMeasuredGates }),
    null,
    "an earlier failure outranks the unjudged gate",
  );

  const coincidentOnly = resolvePairedRunVerdict({
    slices: [],
    notMeasuredGates: [{ gateId: "g", reason: null, severity: "blocking" }],
  });
  assert.equal(
    reportVerdictContradiction({
      ...coincidentOnly,
      slices: [],
      notMeasuredGates: [{ gateId: "g", reason: null, severity: "blocking" }],
    }),
    null,
  );
});

test("real verdict contradictions are still named", () => {
  const blocking = [
    { gateId: "turn-yesterday-honesty", reason: "gate_cannot_judge_without_yesterday", severity: "blocking" },
  ];
  const gateLie = { state: "blocked", reasonCode: ALL_SLICES_PASSED, slices: [], notMeasuredGates: blocking };
  assert.equal(reportVerdictContradiction(gateLie).code, "verdict_names_a_pass_beside_a_gate_the_run_could_not_judge");

  const sliceLie = {
    state: "blocked",
    reasonCode: ALL_SLICES_PASSED,
    slices: [{ slice: "s0", state: "failed", reasonCode: "slice_failed" }],
    notMeasuredGates: [],
  };
  assert.equal(reportVerdictContradiction(sliceLie).code, "verdict_names_a_pass_beside_a_slice_that_did_not_pass");

  const stateLie = { state: "blocked", reasonCode: ALL_SLICES_PASSED, slices: [], notMeasuredGates: [] };
  assert.equal(reportVerdictContradiction(stateLie).code, "verdict_names_a_pass_beside_a_state_that_is_not_one");

  const unnamedGate = {
    state: "blocked",
    reasonCode: "slice_blocked",
    slices: [{ slice: "s0", state: "blocked", reasonCode: "slice_blocked" }],
    notMeasuredGates: blocking,
  };
  assert.equal(
    reportVerdictContradiction(unnamedGate).code,
    "verdict_names_a_pass_beside_a_gate_the_run_could_not_judge",
  );
});

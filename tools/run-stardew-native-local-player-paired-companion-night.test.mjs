/**
 * THE NIGHT, READ FROM THE RECORDS THAT SETTLED IT - not from what anyone said about it.
 *
 * <p>
 * These four cases judge READERS, not the run: what the world's own endings say the night was
 * (`worldNightEndingsFromFacts`), what the Host farmer's `sleep` step recorded on the game thread, what her own receipt
 * took the bed hour to be, and what one clock conversion says about two bodies in the same world. The paired runner hands
 * those records over; deciding what they mean is what is on trial here, which is why they live beside the runner at the
 * tools root (a file under `tools/live-run/stardew/` may not import the game runner) and not in the module suites.
 * </p>
 *
 * <p>
 * The bed hour is the fact S3 and the honesty gate both hang on: `judgeCoopNight` convicts a night nobody slept, and
 * `readCompanionNightRecord` decides which of her records answers "when". A reader that prefers a stale pre-crossing clock
 * over the sleep receipt would make a correct run look wrong, so each case names the source it must prefer.
 * </p>
 */
// red-proof: inject  `readHostNightFromSleepRecord` ignoring the step's own `timeOfDay` -> "the hour the Mod read before the
//   engine reset the clock" fails with `actual: null, expected: 2210` (measured 2026-12-06).

import assert from "node:assert/strict";
import test from "node:test";

import { gameClockMs } from "./lib/stardew-player-probe-driver.mjs";
import {
  HOST_BED_TIME_SOURCE,
  readCompanionNightRecord,
  readHostNightFromSleepRecord,
} from "./run-stardew-native-local-player-paired-companion-live-run.mjs";

/**
 * THE HOST'S NIGHT COMES FROM HER OWN STEP, not from a file armed before the run.
 *
 * The `sleep` step's record is written on the game thread at the moment the Mod answered the engine's bed prompt, so its
 * `timeOfDay` is the hour she went to bed and its `dayOfMonth` is the day that night ended on - the two numbers the
 * companion's night is read by. A step that was refused, or a record whose clock never arrived, is a NAMED gap: an hour
 * nobody observed must never be reported as 06:00.
 */
test("the Host night is read from the sleep step's own record, hour and day included", () => {
  const settled = {
    seq: 6,
    stepId: "sleep",
    action: "sleep",
    state: "succeeded",
    reasonCode: "sleeping",
    tGameMs: gameClockMs(2210),
    dayOfMonth: 4,
  };
  const night = readHostNightFromSleepRecord(settled);
  assert.equal(night.day, 4);
  assert.equal(night.state, "succeeded");
  assert.equal(night.bedTime, 2210, "the hour the Mod read before the engine reset the clock");
  assert.equal(night.bedTimeSource, HOST_BED_TIME_SOURCE);
  assert.equal(night.bedTimeAbsent, null);

  // A step the channel refused states its own reason rather than an hour: the body never went to bed, and the judgement
  // must read that as the fixture's failure rather than as a farmer who woke early.
  const refused = readHostNightFromSleepRecord({
    ...settled,
    state: "rejected",
    reasonCode: "script_stopped_by:sleep",
  });
  assert.equal(refused.bedTime, null);
  assert.equal(refused.bedTimeSource, null);
  assert.equal(refused.bedTimeAbsent, "script_stopped_by:sleep");

  // A record that settled with no clock keeps a NAMED gap rather than a fabricated hour.
  const unclocked = readHostNightFromSleepRecord({ ...settled, tGameMs: null });
  assert.equal(unclocked.bedTime, null);
  assert.equal(unclocked.bedTimeAbsent, "host_sleep_step_unreadable");

  // No record at all is no night: the judge turns that into `two_bodies_unavailable`, never into a pass.
  assert.equal(readHostNightFromSleepRecord(null), null);
});

test("the companion's night comes from the world's own ending spellings, and states the hour's provenance", () => {
  const sleepReceipt = {
    actionId: "sleep",
    reasonCode: "day_advanced",
    evidence: "state=passed;reason=day_advanced;day_before=4;day_after=5",
  };
  const withClock = readCompanionNightRecord({ receipts: [sleepReceipt], preCrossingClock: gameClockMs(2240) });
  assert.equal(withClock.day, 4);
  assert.equal(withClock.bedTime, 2240);
  assert.equal(withClock.bedTimeSource, "pre_crossing_clock");

  // A night crossed with no clock reading anywhere is BARE, and says why.
  const bare = readCompanionNightRecord({ receipts: [sleepReceipt], preCrossingClock: null });
  assert.equal(bare.bedTime, null);
  assert.equal(bare.bedTimeAbsent, "no_clock_reading_before_the_crossing");

  // The engine's own pass-out spelling is the other way a night ends.
  const passOut = readCompanionNightRecord({
    worldFacts: [{ kind: "night_ended_pass_out", eventId: "night_ended_pass_out_day_6" }],
    preCrossingClock: gameClockMs(2600),
  });
  assert.equal(passOut.day, 6);
  assert.equal(passOut.cause, "pass_out");

  // A blocked lifecycle receipt is how a night STARTED, not a claim that it crossed.
  assert.equal(
    readCompanionNightRecord({ receipts: [{ actionId: "sleep", reasonCode: "not_home", evidence: "day_before=4" }] }),
    null,
  );
});

test("readCompanionNightRecord prefers sleep receipt bed_time over stale preCrossingClock", async () => {
  const { readCompanionNightRecord } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const record = readCompanionNightRecord({
    worldFacts: [],
    receipts: [
      {
        actionId: "sleep",
        state: "succeeded",
        evidence: { detail: "day_after=5;bed_time=2540;entered_via=native_sleep_prompt" },
      },
    ],
    preCrossingClock: 18 * 60 * 60_000,
    hostDayHint: 4,
  });
  assert.equal(record?.bedTime, 2540);
  assert.equal(record?.bedTimeSource, "sleep_receipt");
});

test("describeConcurrentClock counts normalized host tGameMs alongside companion receipt tGameMs", async () => {
  const { describeConcurrentClock } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const clock = describeConcurrentClock({
    hostRecords: [
      { seq: 1, tGameMs: 10 * 60 * 60_000 },
      { seq: 2, tGameMs: 11 * 60 * 60_000 },
    ],
    receipts: [
      { actionId: "till_soil", tGameMs: 10 * 60 * 60_000 },
      { actionId: "plant_seed", tGameMs: 12 * 60 * 60_000 },
    ],
  });
  assert.equal(clock.state, "measured");
  assert.equal(clock.minutes.host, 2);
  assert.equal(clock.minutes.her, 2);
  assert.equal(clock.minutes.both, 1);
  assert.equal(clock.minutes.onlyHost, 1);
});

test("a judged day is not an unmeasured one", async () => {
  // MEASURED on `paired-verify-71`: the slice line printed `PAIRED_DAY not_measured day=1` beside `purpose=not_achieved` -
  // the run had just judged that day. Absence and refusal are different answers and now have different words.
  const { dayAcceptanceReading } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  assert.equal(dayAcceptanceReading(true), "accepted", "a day that achieved its purpose");
  assert.equal(
    dayAcceptanceReading(false),
    "not_accepted",
    "a day that was judged and did not - the case run 71 printed",
  );
  assert.equal(dayAcceptanceReading(undefined), "not_measured", "a day with no judgement keeps the absence word");
  assert.equal(dayAcceptanceReading(null), "not_measured", "and so does a null");
});

test("readCompanionNightRecord recognizes ReadyCheckDialog + day_started rollover when an in-bed sleep plan was interrupted", () => {
  const worldFacts = [
    {
      kind: "modal_presented",
      gameTime: "2420",
      payloadJson: JSON.stringify({ modalType: "ReadyCheckDialog" }),
    },
    {
      kind: "modal_dismissed",
      gameTime: "2510",
      payloadJson: JSON.stringify({ modalType: "ReadyCheckDialog" }),
    },
    {
      kind: "day_started",
      eventId: "day_started_day_5",
      gameTime: "0600",
      payloadJson: JSON.stringify({ day: 5, season: "spring", dayOfMonth: 6 }),
    },
  ];
  const record = readCompanionNightRecord({
    worldFacts,
    receipts: [],
    preCrossingClock: gameClockMs(1800),
    hostDayHint: 4,
  });
  assert.equal(record?.day, 4);
  assert.equal(record?.cause, "sleep");
  assert.equal(record?.bedTime, 2420);
  assert.equal(record?.bedTimeSource, "pre_crossing_clock");
  assert.equal(record?.bedTimeAbsent, null);

  assert.equal(
    readCompanionNightRecord({
      worldFacts: [worldFacts[2]],
      receipts: [],
      preCrossingClock: gameClockMs(1800),
      hostDayHint: 4,
    }),
    null,
    "day_started without ReadyCheckDialog must stay null",
  );
});

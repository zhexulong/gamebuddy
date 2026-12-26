import assert from "node:assert/strict";
import test from "node:test";

import {
  awaitMorningRolloverIfLate,
  crossCoopNight,
  PAIRED_DEFAULT_DAYS,
  pairedTaskForDay,
  parsePairedDaysOption,
} from "./paired-companion-multiday.mjs";

test("parsePairedDaysOption defaults to 4 days and accepts any positive safe integer", () => {
  assert.equal(parsePairedDaysOption(null), PAIRED_DEFAULT_DAYS);
  assert.equal(parsePairedDaysOption(undefined), 4);
  assert.equal(parsePairedDaysOption("3"), 3);
  assert.equal(parsePairedDaysOption("9"), 9);
  assert.equal(parsePairedDaysOption("14"), 14);
  assert.throws(() => parsePairedDaysOption("0"), /invalid_paired_days:0/u);
  assert.throws(() => parsePairedDaysOption("-2"), /invalid_paired_days:-2/u);
  assert.throws(() => parsePairedDaysOption("1.5"), /invalid_paired_days:1\.5/u);
});

test("readPairedOptions parses --days and GAMEBUDDY_PAIRED_DAYS", async () => {
  const { readPairedOptions } = await import("../run-stardew-native-local-player-paired-companion-live-run.mjs");
  const prev = process.env.GAMEBUDDY_PAIRED_DAYS;
  try {
    process.env.GAMEBUDDY_PAIRED_DAYS = "3";
    assert.equal(readPairedOptions(["node", "runner.mjs"]).days, 3);
    assert.equal(readPairedOptions(["node", "runner.mjs", "--days", "5"]).days, 5);
  } finally {
    if (prev === undefined) delete process.env.GAMEBUDDY_PAIRED_DAYS;
    else process.env.GAMEBUDDY_PAIRED_DAYS = prev;
  }
});

test("pairedTaskForDay schedules farm, water, mining, and a machine the world can actually make", () => {
  assert.equal(pairedTaskForDay({ dayOf: 1, runOffset: 0, totalDays: 4 }), "clear_and_plant_long_patch");
  assert.equal(pairedTaskForDay({ dayOf: 2, runOffset: 0, totalDays: 4 }), "a_fish_from_the_water");
  assert.equal(pairedTaskForDay({ dayOf: 3, runOffset: 0, totalDays: 4 }), "mine_ladder_to_depth");
  // DAY 4 IS THE MACHINE SHE CAN MAKE, NOT THE ONE SHE CANNOT FIND. The fixture save holds no keg and no furnace -
  // `machineTargets` was empty in all 3864 snapshots of the 2026-12-04 four-day run, so `run_the_machines` was a task
  // nobody could do ("我在地里转了两圈，小桶和熔炉的影儿都没瞅见"). `craft_and_place_machine` asks for craft -> place ->
  // load out of material the world holds, and leaves a machine standing for the day after.
  assert.equal(pairedTaskForDay({ dayOf: 4, runOffset: 0, totalDays: 4 }), "craft_and_place_machine");
});

test("run_the_machines needs a day AFTER the machine was placed, so it is scheduled on day five", () => {
  assert.equal(pairedTaskForDay({ dayOf: 4, runOffset: 0, totalDays: 5 }), "craft_and_place_machine");
  assert.equal(pairedTaskForDay({ dayOf: 5, runOffset: 0, totalDays: 5 }), "run_the_machines");
});

test("crossCoopNight ignores earlier nights' sleep receipts and matches current seq", async () => {
  const staleSleepReceipt = {
    actionId: "sleep",
    state: "succeeded",
    reasonCode: "day_advanced",
    day: 5,
    bedTime: 2210,
  };
  const receipts = [staleSleepReceipt];
  const worldFacts = [];
  let hostRecordBySeq = null;
  let clock = 0;

  const result = await crossCoopNight({
    budgetMs: 5_000,
    askCompanion: async () => {
      receipts.push({ actionId: "sleep", state: "succeeded", reasonCode: "day_advanced", day: 6, bedTime: 2230 });
      return { timedOut: false };
    },
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => ({ ok: true, seqs: [7] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async ({ seqs }) => {
      hostRecordBySeq = {
        seq: seqs[0],
        stepId: "sleep",
        action: "sleep",
        state: "succeeded",
        dayOfMonth: 5,
        timeOfDay: 2240,
      };
      return { timedOut: false, records: [hostRecordBySeq] };
    },
    readHostPlayerRecords: () => [
      { seq: 3, stepId: "sleep", action: "sleep", state: "succeeded", dayOfMonth: 4, timeOfDay: 2200 },
      ...(hostRecordBySeq ? [hostRecordBySeq] : []),
    ],
    readHostNightFromSleepRecord: (rec) => ({ day: rec.dayOfMonth + 1, bedTime: rec.timeOfDay }),
    waitForCompanionBedtime: async () => ({ bedTime: 2230, arrived: true }),
    shouldArmHostNightAfterBedtime: () => true,
    readCompanionNightRecord: ({ receipts: rs }) =>
      rs.length === 0 ? null : { day: rs.at(-1).day, bedTime: rs.at(-1).bedTime },
    sleepSettlementReceipts: () => receipts.filter((r) => r.actionId === "sleep"),
    receipts,
    worldFacts,
    observeFn: async () => ({ timeOfDay: 2200, dayOfMonth: 5 }),
    clockOf: (s) => ({ tGameMs: s.timeOfDay }),
    withBudget: (p) => p,
    now: () => (clock += 50),
    pollMs: 0,
    silenceWaitMs: 500,
    bedtimeWaitMs: 500,
    minSleepReceiptIndex: 1,
    minFactIndex: 0,
  });

  assert.equal(result.outcome, "crossed");
  assert.equal(result.hostSlept, true);
  assert.equal(result.hostNight.day, 6);
  assert.equal(result.companionNight.day, 6);
  assert.equal(result.sleepReceipts.length, 1);
  assert.equal(result.sleepReceipts[0].day, 6);
});

test("crossCoopNight returns failed rather than crossed when host sleep fails and no day rollover happens", async () => {
  const receipts = [];
  const worldFacts = [];
  let clock = 0;

  const result = await crossCoopNight({
    budgetMs: 2_000,
    askCompanion: async () => {
      receipts.push({ actionId: "move_to_tile", state: "failed" });
      return { timedOut: false };
    },
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => ({ ok: true, seqs: [8] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => ({
      timedOut: false,
      records: [
        {
          seq: 8,
          stepId: "sleep",
          action: "script",
          state: "rejected",
          reasonCode: "script_stopped_by:sleep",
          detail: "reason=sleep_bed_unreachable:10,9",
        },
      ],
    }),
    readHostPlayerRecords: () => [
      {
        seq: 8,
        stepId: "sleep",
        action: "script",
        state: "rejected",
        reasonCode: "script_stopped_by:sleep",
        detail: "reason=sleep_bed_unreachable:10,9",
      },
    ],
    readHostNightFromSleepRecord: () => null,
    waitForCompanionBedtime: async () => ({
      ready: false,
      seenBy: null,
      reasonCode: "companion_night_never_began:100",
    }),
    shouldArmHostNightAfterBedtime: () => true,
    readCompanionNightRecord: () => null,
    sleepSettlementReceipts: () => [],
    receipts,
    worldFacts,
    observeFn: async () => ({ timeOfDay: 2130, dayOfMonth: 5 }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    withBudget: (p) => p,
    now: () => (clock += 500),
    pollMs: 10,
    silenceWaitMs: 100,
    bedtimeWaitMs: 100,
    minSleepReceiptIndex: 0,
    minFactIndex: 0,
  });

  assert.equal(result.outcome, "failed");
  assert.equal(result.reasonCode, "script_stopped_by:sleep");
  assert.equal(result.hostSlept, false);
});

test("crossCoopNight never reuses an earlier night sleep record when current seq did not settle", async () => {
  const receipts = [];
  const worldFacts = [{ kind: "night_ended_pass_out", day: 6 }];
  let clock = 0;

  const result = await crossCoopNight({
    budgetMs: 2_000,
    askCompanion: async () => {
      receipts.push({ actionId: "express_emote" });
      return { timedOut: false };
    },
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => ({ ok: true, seqs: [119] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => ({ timedOut: true, records: [] }),
    readHostPlayerRecords: () => [
      { seq: 86, stepId: "sleep", action: "sleep", state: "succeeded", dayOfMonth: 5, timeOfDay: 2210 },
    ],
    readHostNightFromSleepRecord: (rec) => ({ day: rec.dayOfMonth + 1, bedTime: rec.timeOfDay }),
    waitForCompanionBedtime: async () => ({ ready: true, seenBy: "world_fact" }),
    shouldArmHostNightAfterBedtime: () => true,
    readCompanionNightRecord: () => ({ day: 7, bedTime: 2600 }),
    sleepSettlementReceipts: () => receipts.filter((r) => r.actionId === "sleep"),
    receipts,
    worldFacts,
    observeFn: async () => ({ timeOfDay: 600, dayOfMonth: 7 }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    withBudget: (p) => p,
    now: () => (clock += 500),
    pollMs: 10,
    silenceWaitMs: 100,
    bedtimeWaitMs: 100,
    minSleepReceiptIndex: 0,
    minFactIndex: 0,
  });

  assert.equal(result.hostSlept, false, "old seq=86 record must never be read as seq=119 settling");
  assert.equal(result.hostNight, null);
  assert.equal(result.hostSleepStep?.reasonCode, "host_sleep_step_never_settled");
});

// THE NIGHT CANNOT BE ARMED ONTO A SEALED DOCUMENT, AND THAT IS NOT A TIMEOUT. Measured `multiplayer-loop-6cf666b0`: the day
// script ended with the document already sealed, `appendHostPlayerScript` refused by name, and the slice waited out its whole
// budget to publish `two_bodies_unavailable:host_sleep_step_never_settled` - a sentence about the bodies when the fact was
// about the document.
test("crossCoopNight names a refused night append instead of waiting for a sleep that was never armed", async () => {
  const receipts = [];
  const worldFacts = [{ kind: "night_ended_pass_out", day: 6 }];
  let clock = 0;
  let awaited = false;

  const result = await crossCoopNight({
    budgetMs: 2_000,
    askCompanion: async () => {
      receipts.push({ actionId: "express_emote" });
      return { timedOut: false };
    },
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => ({ ok: false, reason: "host_player_script_sealed", seqs: [] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => {
      awaited = true;
      return { timedOut: true, records: [] };
    },
    readHostPlayerRecords: () => [],
    readHostNightFromSleepRecord: (rec) => ({ day: rec.dayOfMonth, bedTime: rec.timeOfDay }),
    waitForCompanionBedtime: async () => ({ ready: true, seenBy: "world_fact" }),
    shouldArmHostNightAfterBedtime: () => true,
    readCompanionNightRecord: () => null,
    sleepSettlementReceipts: () => receipts.filter((receipt) => receipt.actionId === "sleep"),
    receipts,
    worldFacts,
    observeFn: async () => ({ timeOfDay: 600, dayOfMonth: 7 }),
    clockOf: (snapshot) => ({ dayOfMonth: snapshot.dayOfMonth, tGameMs: snapshot.timeOfDay }),
    withBudget: (promise) => promise,
    now: () => (clock += 500),
    pollMs: 10,
    silenceWaitMs: 100,
    bedtimeWaitMs: 100,
    minSleepReceiptIndex: 0,
    minFactIndex: 0,
  });

  assert.equal(awaited, false, "a refused append means there is no cue to wait for");
  assert.equal(result.outcome, "not_measured");
  assert.equal(result.reasonCode, "host_night_script_not_armed:host_player_script_sealed");
  assert.match(result.detail, /no sleep step was ever executed/u);
});

test("crossCoopNight immediately arms Host when Companion is already at ReadyCheckDialog before prompt", async () => {
  const receipts = [];
  const worldFacts = [];
  let hostArmed = false;
  let askCalled = false;
  let clock = 0;

  const result = await crossCoopNight({
    budgetMs: 2_000,
    askCompanion: async () => {
      askCalled = true;
      return { timedOut: false };
    },
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => {
      hostArmed = true;
      return { ok: true, seqs: [101] };
    },
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => {
      worldFacts.push({ kind: "night_ended_sleep", day: 4, timeOfDay: 2350 });
      receipts.push({ actionId: "sleep", state: "succeeded" });
      return {
        records: [{ seq: 101, stepId: "sleep", action: "sleep", state: "succeeded", dayOfMonth: 4, timeOfDay: 2350 }],
        timedOut: false,
      };
    },
    readHostPlayerRecords: () => [
      { seq: 101, stepId: "sleep", action: "sleep", state: "succeeded", dayOfMonth: 4, timeOfDay: 2350 },
    ],
    readHostNightFromSleepRecord: (rec) => ({ day: rec.dayOfMonth, bedTime: rec.timeOfDay }),
    waitForCompanionBedtime: async () => ({ ready: false, seenBy: null }),
    shouldArmHostNightAfterBedtime: () => true,
    readCompanionNightRecord: () => ({ day: 4, bedTime: 2350 }),
    sleepSettlementReceipts: () => receipts.filter((r) => r.actionId === "sleep"),
    receipts,
    worldFacts,
    observeFn: async () => ({
      timeOfDay: 2350,
      dayOfMonth: 4,
      actorDispositionKind: "modal",
      actorDispositionDetail: "ReadyCheckDialog",
    }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    withBudget: (p) => p,
    now: () => (clock += 100),
    pollMs: 10,
    silenceWaitMs: 100,
    bedtimeWaitMs: 100,
    minSleepReceiptIndex: 0,
    minFactIndex: 0,
  });

  assert.equal(
    hostArmed,
    true,
    "Host must be armed immediately when ReadyCheckDialog is already on Companion's screen",
  );
  assert.equal(askCalled, false, "must not re-prompt Companion while ReadyCheckDialog is already open");
  assert.equal(result.outcome, "crossed");
  assert.equal(result.hostSlept, true);
});

test("awaitMorningRolloverIfLate waits out post-02:00 pass-out transition until next morning clock", async () => {
  const snapshots = [
    { dayOfMonth: 4, timeOfDay: 2600, actorDispositionKind: "pass_out" },
    { dayOfMonth: 4, timeOfDay: 2600, actorDispositionKind: "pass_out" },
    { dayOfMonth: 5, timeOfDay: 600, actorDispositionKind: "idle" },
  ];
  let idx = 0;
  let clock = 0;

  const settled = await awaitMorningRolloverIfLate({
    observeFn: async () => snapshots[Math.min(idx++, snapshots.length - 1)],
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    gameClockHhmmFromMs: (ms) => ms,
    timeoutMs: 1_000,
    now: () => (clock += 50),
    pollMs: 10,
  });

  assert.equal(settled.dayOfMonth, 5);
  assert.equal(settled.timeOfDay, 600);
});

// Imported here rather than at the top so the file's existing import block stays untouched.
const { dayWindowStart } = await import("./paired-companion-multiday.mjs");

test("a day's window opens where its task was dispatched, not where the delivery wait returned", () => {
  // MEASURED 2026-12-04 (`multiplayer-loop-daac2b6a`, day 4): the morning line went out with 0 receipts of the new day,
  // she crafted a furnace, placed it and loaded the copper while the delivery wait was still pending (3 receipts), and the
  // run then read `receipts.length` - so the day's own window began AFTER the work its sentence had set off, and the day
  // was judged `never attempted craft_item, place_owned_object, machine_load` while all three had succeeded.
  const taskSpoken = Object.freeze({ spoken: true, mark: 41 });
  assert.equal(
    dayWindowStart(taskSpoken, 44),
    41,
    "the three receipts produced while the wait was pending belong to the day whose sentence produced them",
  );

  // A day that did not speak its task opens where it starts, which is day one's shape.
  assert.equal(dayWindowStart({ spoken: false, reason: "spoken_by_the_morning_intro" }, 44), 44);

  // A refused delivery still carries the mark: the day is judged on what its sentence set off, not on whether she answered it.
  assert.equal(dayWindowStart({ spoken: false, mark: 12, reason: "armed_but_no_turn_arrived" }, 30), 12);
});

test("crossCoopNight recovers companion sleep from program status / day_started rollover when BridgeSession suppresses programme sleep receipts", async () => {
  const { readCompanionNightRecord, readHostNightFromSleepRecord } = await import(
    "../run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const receipts = [];
  const worldFacts = [
    { kind: "modal_presented", semanticKind: "modal_presented", payloadJson: '{"menu":"ReadyCheckDialog"}' },
  ];
  const hostRecords = [
    {
      seq: 1,
      stepId: "sleep",
      action: "sleep",
      state: "succeeded",
      reasonCode: "sleeping",
      dayOfMonth: 4,
      timeOfDay: 2100,
    },
  ];
  let clockTick = 0;
  const night = await crossCoopNight({
    budgetMs: 250,
    askCompanion: async () => {},
    sleepPromptLines: ["go to sleep"],
    hostPlayerScript: "fake.json",
    hostPlayerScriptRecords: "fake.jsonl",
    appendHostPlayerScript: () => ({ ok: true, seqs: [1] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => ({ records: hostRecords, timedOut: false }),
    readHostPlayerRecords: () => hostRecords,
    readHostNightFromSleepRecord,
    waitForCompanionBedtime: async () => ({ ready: true, seenBy: "world_fact" }),
    shouldArmHostNightAfterBedtime: () => true,
    readCompanionNightRecord,
    sleepSettlementReceipts: () => receipts.filter((r) => r.actionId === "sleep"),
    receipts,
    worldFacts,
    observeFn: async () => ({ dayOfMonth: 5, timeOfDay: 600 }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    gameClockHhmmFromMs: (ms) => ms,
    withBudget: (p) => p,
    now: () => (clockTick += 10),
    pollMs: 5,
    silenceWaitMs: 5,
    bedtimeWaitMs: 5,
    readProgramSleepReceipts: async () => [
      {
        actionId: "sleep",
        state: "succeeded",
        reasonCode: "day_advanced",
        evidence: { detail: "state=passed;reason=day_advanced;day_before=4;day_after=5;bed_time=2100" },
      },
    ],
  });
  assert.equal(night.outcome, "crossed", `expected crossed night, got ${JSON.stringify(night)}`);
  assert.equal(night.companionNight?.day, 4);
  assert.equal(night.companionNight?.bedTime, 2100);
});

test("crossCoopNight wakes immediately out of silenceWaitMs when ReadyCheckDialog opens without a settlement receipt", async () => {
  const receipts = [];
  const worldFacts = [];
  let hostArmedAtMs = null;
  let nowMs = 0;

  const night = await crossCoopNight({
    budgetMs: 2_000,
    askCompanion: async () => {
      // Simulate Companion already inside FarmHouse hitting bed right away -> opens ReadyCheckDialog, no receipt yet.
      setTimeout(() => {
        worldFacts.push({
          kind: "world_fact",
          semanticKind: "modal_presented",
          payloadJson: JSON.stringify({ modalType: "ReadyCheckDialog" }),
          atMs: nowMs,
        });
      }, 20);
      return { timedOut: false };
    },
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => {
      hostArmedAtMs = nowMs;
      return { ok: true, seqs: [201] };
    },
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => {
      worldFacts.push({ kind: "night_ended_sleep", day: 4, timeOfDay: 2350 });
      receipts.push({ actionId: "sleep", state: "succeeded" });
      return {
        records: [{ seq: 201, stepId: "sleep", action: "sleep", state: "succeeded", dayOfMonth: 4, timeOfDay: 2350 }],
        timedOut: false,
      };
    },
    readHostPlayerRecords: () => [
      { seq: 201, stepId: "sleep", action: "sleep", state: "succeeded", dayOfMonth: 4, timeOfDay: 2350 },
    ],
    readHostNightFromSleepRecord: (rec) => ({ day: rec.dayOfMonth, bedTime: rec.timeOfDay }),
    waitForCompanionBedtime: async () => ({ ready: true, seenBy: "world_fact", semanticKind: "modal_presented" }),
    shouldArmHostNightAfterBedtime: () => true,
    readCompanionNightRecord: () => ({ day: 4, bedTime: 2350 }),
    sleepSettlementReceipts: () => receipts.filter((r) => r.actionId === "sleep"),
    receipts,
    worldFacts,
    observeFn: async () => ({ dayOfMonth: 4, timeOfDay: 2350 }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    withBudget: (p) => p,
    now: () => (nowMs += 50),
    pollMs: 10,
    silenceWaitMs: 5_000,
    bedtimeWaitMs: 500,
  });

  assert.equal(night.outcome, "crossed");
  assert.ok(hostArmedAtMs !== null && hostArmedAtMs < 1_000, `expected Host armed promptly, got ${hostArmedAtMs}ms`);
});

test("crossCoopNight waits briefly for the dated sleep receipt when day_started arrives first (304886e4 race)", async () => {
  const receipts = [];
  const worldFacts = [];
  let nowMs = 130_000;
  let polls = 0;

  const night = await crossCoopNight({
    budgetMs: 20_000,
    askCompanion: async () => {
      worldFacts.push({
        kind: "world_fact",
        semanticKind: "modal_presented",
        payloadJson: JSON.stringify({ modalType: "ReadyCheckDialog" }),
        atMs: nowMs,
      });
      return { timedOut: false };
    },
    sleepPromptLines: ["去睡吧"],
    hostPlayerScript: "script.json",
    hostPlayerScriptRecords: "records.jsonl",
    appendHostPlayerScript: () => ({ ok: true, seqs: [301] }),
    planHostNightScript: () => [{ stepId: "sleep", action: "sleep" }],
    awaitHostPlayerRecords: async () => {
      // Exact 304886e4 ordering: day_started arrives before the dated sleep receipt.
      worldFacts.push({ kind: "day_started", day: 5, atMs: 130_787 });
      return {
        records: [{ seq: 301, stepId: "sleep", action: "sleep", state: "succeeded", dayOfMonth: 5, timeOfDay: 910 }],
        timedOut: false,
      };
    },
    readHostPlayerRecords: () => [
      { seq: 301, stepId: "sleep", action: "sleep", state: "succeeded", dayOfMonth: 5, timeOfDay: 910 },
    ],
    readHostNightFromSleepRecord: (rec) => ({ day: rec.dayOfMonth, bedTime: rec.timeOfDay }),
    waitForCompanionBedtime: async () => ({ ready: true, seenBy: "world_fact", semanticKind: "modal_presented" }),
    shouldArmHostNightAfterBedtime: () => true,
    readCompanionNightRecord: ({ worldFacts: facts, receipts: recs }) => {
      polls += 1;
      if (polls === 3) {
        receipts.push({
          actionId: "sleep",
          state: "succeeded",
          reasonCode: "day_advanced",
          atMs: 131_817,
        });
      }
      return facts.some((f) => f.kind === "day_started") || recs.some((r) => r.actionId === "sleep")
        ? { day: 5, bedTime: 910 }
        : null;
    },
    sleepSettlementReceipts: () => receipts.filter((r) => r.actionId === "sleep"),
    receipts,
    worldFacts,
    observeFn: async () => ({ dayOfMonth: 5, timeOfDay: 600 }),
    clockOf: (s) => ({ dayOfMonth: s.dayOfMonth, tGameMs: s.timeOfDay }),
    withBudget: (p) => p,
    now: () => (nowMs += 200),
    pollMs: 10,
    silenceWaitMs: 5_000,
    bedtimeWaitMs: 500,
  });

  assert.equal(night.outcome, "crossed");
  assert.ok(
    receipts.some((r) => r.actionId === "sleep" && r.state === "succeeded" && Number.isFinite(r.atMs)),
    "crossCoopNight returned before the dated sleep receipt arrived",
  );
});

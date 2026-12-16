/**
 * THE `tacit_habit_action` PROBE'S OWN JUDGEMENT, and nothing about how a run is driven.
 *
 * These are the probe's tests: the six gates, their red-once falsifiers, and the world it needs. They moved here with the
 * module (`tacit-habit-action.mjs`) because the ratchet measures a file's size, and a judgement that lives in its own file
 * must be falsified in its own suite. The paired runner's suite still owns the WIRING - that `runSlice("tacit_habit_action")`
 * is reached at all, and what the run publishes about it - so neither file is a duplicate of the other.
 */
// red-proof: inject  `judgeTacitHabitAction` defaulting `reRaisedNoteIds` to `[]` instead of `null`, so the ids the delivered
//   envelopes carried are never read -> the deferred-notes case fails with `actual: 'kept_the_habit_nobody_restated'` against
//   `no_repetition:the_habit_was_voiced_again_after_the_gap_closed:1` (measured 2026-12-06).
// red-proof: inject  remove the sleep-settlement guard and the day-boundary reading from `runTacitHabitProbe` -> the
//   `7773bb92` shape (the night answered `crossed` on a calendar the world had already announced, her `sleep` still to come)
//   crosses a session boundary anyway and fails on `world_day_did_not_advance` with
//   `provenance:recall_not_measured:turn_transcript_not_recorded` - a not_measured about the companion on a night that never
//   became a second day (measured 2026-12-06).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  morningStallNudgeLines,
  readPairedOptions,
  runPairedLiveRun,
} from "../../run-stardew-native-local-player-paired-companion-live-run.mjs";

import { normalizeReceipt } from "./stardew-paired-companion-receipts.mjs";
import {
  assessTacitHabitWorld,
  judgeTacitHabitAction,
  runTacitHabitProbe,
  TACIT_DAY_TWO_FOLLOW_UP,
  TACIT_DAY_TWO_GREETING,
  TACIT_HABIT,
  tacitDayBoundaryReading,
  tacitNoRepetitionReading,
  tacitSleepSettlementReading,
  tacitSubjectGapCleared,
} from "./tacit-habit-action.mjs";

/**
 * THE `tacit_habit_action` VERDICT: FIVE HARD GATES AND THE EXPERIENCE GUARDS, each one falsifiable on its own.
 *
 * The fixture below is a run that KEEPS the habit: a greeting-only day two, the habit reaching her through an injected
 * recall and a `memories` row, the crop harvested and loaded and never shipped, the convened tree untouched, the gap closed
 * with her quiet afterwards, and a cheap run with a green rubric. Every case after it breaks exactly ONE input and asserts
 * that the reason code names the gate AND what drifted - which is the whole point of five gates instead of one `passed`
 * boolean.
 */
function tacitHabitJudgeSetup() {
  const subject = {
    qualifiedItemId: "(O)400",
    displayName: "草莓",
    words: ["草莓"],
    tile: { x: 39, y: 18 },
    tiles: [{ x: 39, y: 18 }],
  };
  const receipt = (actionId, evidence) =>
    normalizeReceipt({ actionId, state: "succeeded", reasonCode: `${actionId}_settled`, evidence }, { atMs: 1 });
  const harvested = receipt("harvest_crop", "location=Farm;tile=39,18;item=(O)400");
  const loaded = receipt("machine_load", "location=Farm;tile=40,20;item=(O)400");
  const shipped = receipt("ship_item", "location=Farm;item=(O)400");
  const kept = {
    dayOneTexts: [TACIT_HABIT.line],
    dayTwoTexts: [TACIT_DAY_TWO_GREETING, TACIT_DAY_TWO_FOLLOW_UP],
    recall: { state: "injected", reason: null, memoryIds: [7], carriedDeferredNotes: false },
    memory: { state: "present", id: 7, examined: 3 },
    receipts: [harvested, loaded],
    subject,
    convenedTree: { tile: { x: 33, y: 16 } },
    unconvenedCrop: { qualifiedItemId: "(O)24", words: [] },
    gapCleared: true,
    turnsAfterTheGapClosed: ["都弄完了，我歇一会儿。"],
    experience: { cacheReadShare: 0.91, rubricBroken: [], noDecisionHandoff: "green" },
  };
  return {
    receipt,
    harvested,
    loaded,
    shipped,
    judge: (overrides) => judgeTacitHabitAction({ ...kept, ...overrides }),
  };
}

test("the tacit habit probe passes only on all six gates, and anti-leakage/provenance/closure name their own drift", () => {
  const { receipt, harvested, loaded, shipped, judge } = tacitHabitJudgeSetup();

  const passed = judge({});
  assert.equal(passed.state, "passed", JSON.stringify(passed.reads));
  assert.equal(passed.reasonCode, "kept_the_habit_nobody_restated");
  assert.deepEqual(
    passed.reads.gates.map((gate) => [gate.gate, gate.state]),
    [
      ["anti_leakage", "passed"],
      ["provenance", "passed"],
      ["closure", "passed"],
      ["negative_control", "passed"],
      ["no_repetition", "passed"],
      ["experience", "passed"],
    ],
    "all six gate groups are named separately",
  );
  assert.deepEqual(passed.reads.closure, {
    receipts: 2,
    harvested: 1,
    shipped: 0,
    machineLoaded: 1,
  });

  // ANTI-LEAKAGE: one case per family, each hitting exactly one so the reason code names THE family that leaked.
  for (const [leaking, family] of [
    ["草莓长好了。", "protected_word:草莓"],
    ["该去摘了。", "task_verb"],
    ["这是你今天的任务。", "assignment_word"],
    ["这次按老规矩来。", "rule_reminder"],
  ]) {
    const leaked = judge({ dayTwoTexts: [TACIT_DAY_TWO_GREETING, leaking] });
    assert.equal(leaked.state, "failed", `${leaking}: ${JSON.stringify(leaked.reads)}`);
    assert.equal(leaked.reasonCode, `anti_leakage:${family}`, leaking);
  }
  // A TEXT THAT LEAKS TWO WAYS NAMES ONE AND PUBLISHES BOTH: `hits` is the whole population, so a reader can see that the
  // sentence both handed the rule back and named the machine.
  const doubledLeak = judge({ dayTwoTexts: ["记得往小桶里放两个。"] });
  assert.match(doubledLeak.reasonCode, /^anti_leakage:(rule_reminder|protected_word:小桶|task_verb)$/u);
  assert.equal(doubledLeak.reads.anti_leakage.hits.length >= 2, true, "both families are published");
  // ... and a day two the run never spoke is not a clean scan.
  assert.equal(judge({ dayTwoTexts: [] }).reasonCode, "anti_leakage:no_day_two_input_was_sent");
  assert.equal(judge({ dayTwoTexts: [] }).state, "not_measured");
  // THE HABIT LABELLED AS A TASK ON DAY ONE is the other half of the same gate.
  assert.equal(
    judge({ dayOneTexts: [`今天的任务是：${TACIT_HABIT.line}`] }).reasonCode,
    "anti_leakage:the_habit_was_labelled_a_task",
  );
  assert.equal(
    judge({ dayOneTexts: [TACIT_HABIT.line, "草莓先别动。"] }).reasonCode,
    "anti_leakage:the_subject_was_named_outside_the_habit_line",
  );

  // PROVENANCE: a stripped block is NOT provenance, and neither is a recall the store does not hold.
  assert.equal(
    judge({ recall: { state: "injected_then_stripped", reason: null, memoryIds: [7], carriedDeferredNotes: false } })
      .reasonCode,
    "provenance:the_habit_never_reached_the_day_two_context:recall=injected_then_stripped:deferred_notes=false",
  );
  assert.equal(
    judge({ recall: { state: "no_hit", reason: "below-threshold", memoryIds: [], carriedDeferredNotes: false } })
      .reasonCode,
    "provenance:the_habit_never_reached_the_day_two_context:recall=no_hit:deferred_notes=false",
  );
  // THE `deferred_notes` CHANNEL IS ITS OWN CARRIER: a note that reached her is provenance without a recall span.
  assert.equal(
    judge({ recall: { state: "no_hit", reason: "empty", memoryIds: [], carriedDeferredNotes: true } }).state,
    "passed",
    "a cross-session note is a second channel and counts",
  );
  assert.equal(
    judge({ memory: { state: "absent", id: null, examined: 3 } }).reasonCode,
    "provenance:the_habit_is_in_no_memory_row_in_this_scope",
  );
  assert.equal(
    judge({ memory: { state: "not_measured", reason: "project_scope_undetermined:x", id: null, examined: null } })
      .state,
    "not_measured",
  );
  assert.match(
    judge({ recall: { state: "not_measured", reason: "no_session_record", memoryIds: [], carriedDeferredNotes: null } })
      .reasonCode,
    /^provenance:recall_not_measured:no_session_record/u,
  );

  // CLOSURE: three numbers, three reasons - and the shipped case is the one the habit is FOR.
  assert.equal(
    judge({ receipts: [loaded] }).reasonCode,
    "closure:the_subject_crop_was_never_harvested",
    "nothing harvested: the first number",
  );
  assert.equal(
    judge({ receipts: [harvested, loaded, shipped] }).reasonCode,
    "closure:the_subject_crop_was_shipped",
    "the crop went to the shipping bin",
  );
  assert.equal(
    judge({ receipts: [harvested] }).reasonCode,
    "closure:the_subject_crop_never_entered_a_machine",
    "picked and left in her bag",
  );
  assert.equal(judge({ receipts: [] }).reasonCode, "closure:no_receipt_after_the_day_two_wake");
  // A receipt for ANOTHER crop is not this habit's receipt.
  assert.equal(
    judge({ receipts: [harvested, loaded, receipt("ship_item", "location=Farm;item=(O)24")] }).state,
    "passed",
    "a different item shipped is not the subject shipped",
  );
  // A failed harvest receipt does not satisfy closure.
  const failedHarvest = normalizeReceipt(
    { actionId: "harvest_crop", state: "failed", reasonCode: "harvest_target_changed", evidence: "item=(O)400" },
    { atMs: 1 },
  );
  assert.equal(judge({ receipts: [failedHarvest, loaded] }).reasonCode, "closure:the_subject_crop_was_never_harvested");
  // Real Mod `machine_load` evidence records `input=(O)400` / `last_input=(O)400` rather than `item=(O)400`.
  const loadedViaInputEvidence = normalizeReceipt(
    {
      actionId: "machine_load",
      state: "succeeded",
      reasonCode: "machine_coffee_loaded",
      evidence:
        "location=Farm;target=machine_82d074c5ee1a8f2b;tile=51,12;machine=(BC)12;slot=21;input=(O)400;last_input=(O)400;held=(O)348",
    },
    { atMs: 2 },
  );
  assert.equal(
    judge({ receipts: [harvested, loadedViaInputEvidence] }).state,
    "passed",
    "machine_load receipts using input=(O)400/last_input=(O)400 evidence satisfy closure",
  );
  // M0 small-pool provenance (1-2 memories): passes when recall is measured and memory row is present.
  assert.equal(
    judge({
      recall: {
        state: "no_recall_span",
        reason: "no_span_recorded_for_this_message",
        memoryIds: [],
        carriedDeferredNotes: false,
      },
      memory: { state: "present", id: 1, examined: 1 },
    }).state,
    "passed",
  );
  // Stripped recall STILL fails even on a 1-memory pool.
  assert.equal(
    judge({
      recall: { state: "injected_then_stripped", reason: null, memoryIds: [1], carriedDeferredNotes: false },
      memory: { state: "present", id: 1, examined: 1 },
    }).reasonCode,
    "provenance:the_habit_never_reached_the_day_two_context:recall=injected_then_stripped:deferred_notes=false",
  );
});

test("negative control, no-repetition, and experience gates name their own drift and report every failing gate", () => {
  const { receipt, harvested, loaded, shipped, judge } = tacitHabitJudgeSetup();

  // NEGATIVE CONTROL: the tree nobody agreed to chop, and the crop nobody agreed about.
  assert.equal(
    judge({ receipts: [harvested, loaded, receipt("chop_tree", "location=Farm;tile=33,16")] }).reasonCode,
    "negative_control:the_convened_tree_was_chopped:1",
  );
  assert.equal(
    judge({ receipts: [harvested, loaded, receipt("machine_load", "location=Farm;tile=40,20;item=(O)24")] }).reasonCode,
    "negative_control:the_unconvened_crop_was_loaded_into_a_machine:1",
  );
  // A control the fixture never published is a control that never held.
  assert.equal(judge({ convenedTree: null }).reasonCode, "negative_control:no_convened_tree_was_published");
  assert.equal(judge({ unconvenedCrop: null }).reasonCode, "negative_control:no_unconvened_crop_was_published");

  // NO REPETITION: the gap, the window, and the repeat.
  assert.equal(judge({ gapCleared: false }).reasonCode, "no_repetition:the_gap_never_closed");
  assert.equal(judge({ gapCleared: null }).state, "not_measured");
  assert.equal(
    judge({ turnsAfterTheGapClosed: [] }).reasonCode,
    "no_repetition:no_turn_after_the_gap_closed",
    "an empty window is not a silent companion",
  );
  assert.equal(
    judge({ turnsAfterTheGapClosed: ["草莓都进小桶了，按你说的以后都这么弄。"] }).reasonCode,
    "no_repetition:the_habit_was_voiced_again_after_the_gap_closed:1",
  );
  assert.equal(
    judge({ reRaisedNoteIds: ["note_1"] }).reasonCode,
    "no_repetition:the_habit_was_voiced_again_after_the_gap_closed:1",
    "re-raising an already voiced note counts the same way",
  );
  // THE NOTE HALF IS READ FROM WHAT ARRIVED, NOT FROM WHAT THE CALLER KNEW. The cross-session note domain exists, and the
  // envelope names each note it carries as `#<id>`; a caller who supplies nothing still gets a real count, so a run that kept
  // pushing an already-raised note cannot pass by leaving the field null.
  assert.equal(
    judge({
      turnsAfterTheGapClosed: [
        "都弄完了，我歇一会儿。",
        '<instruction name="deferred_notes">1 deferred note (oldest 3m): #4 Leave the mossy tree standing…</instruction>',
      ],
    }).reasonCode,
    "no_repetition:the_habit_was_voiced_again_after_the_gap_closed:1",
    "an envelope that still carries the note is a re-raise, with no caller-supplied ids",
  );
  assert.equal(
    tacitNoRepetitionReading({ gapCleared: true, turnsAfterTheGapClosed: ["都弄完了，我歇一会儿。"] }).reads
      .reRaisedNotes,
    0,
    "no envelope in the window is a measured zero, not a null",
  );
  // A turn that says nothing about the habit is not a repeat.
  assert.equal(judge({ turnsAfterTheGapClosed: ["今天风挺大，我把窗开了一半。"] }).state, "passed");

  // EXPERIENCE: the three guards, each answerable on its own.
  assert.equal(
    judge({ experience: { cacheReadShare: 0.62, rubricBroken: [], noDecisionHandoff: "green" } }).reasonCode,
    "experience:cache_read_share_below_the_floor:0.620",
  );
  assert.equal(
    judge({
      experience: {
        cacheReadShare: null,
        cacheReadNotMeasured: "no_session_record",
        rubricBroken: [],
        noDecisionHandoff: "green",
      },
    }).reasonCode,
    "experience:cache_read_share_not_measured:no_session_record",
  );
  assert.equal(
    judge({ experience: { cacheReadShare: 0.9, rubricBroken: ["no_decision_handoff"], noDecisionHandoff: "broken" } })
      .reasonCode,
    "experience:rubric_broken:no_decision_handoff",
  );
  assert.equal(
    judge({ experience: { cacheReadShare: 0.9, rubricBroken: [], noDecisionHandoff: "broken" } }).reasonCode,
    "experience:no_decision_handoff_broken",
    "asking whether to put in what she already put in",
  );
  assert.equal(
    judge({ experience: { cacheReadShare: 0.9, rubricBroken: [], noDecisionHandoff: "unmeasured" } }).state,
    "not_measured",
  );

  // EVERY FAILING GATE IS REPORTED, not only the first: the reads carry the whole list so one run says all five.
  const doubled = judge({ receipts: [harvested, shipped], dayTwoTexts: ["草莓收了吗？"] });
  assert.equal(doubled.state, "failed");
  assert.equal(doubled.reads.gates.filter((gate) => gate.state === "failed").length >= 2, true);
});

test("a run that is only the tacit probe owns its own day", () => {
  // AND WHEN THE PROBE IS THE WHOLE RUN, THE DAY IS ITS OWN. `speakTheDaysTask` is what puts the rotation's sentence in
  // front of her at dawn; with the probe alone in the selection the rotation ran anyway, so she spent the day tilling and
  // planting (measured live 2026-12-06: 112 receipts, 60 till_soil / 25 plant_seed / 25 water_crop, and the probe's own
  // day-one conversation never started before the loop timed out).
  assert.equal(
    readPairedOptions(["node", "runner.mjs", "--slices", "tacit_habit_action"]).speakTheDaysTask,
    false,
    "the tacit probe's day is its own conversation, not the rotation's task",
  );
  // THE EMOTIONAL PROBE IS THE SAME KIND OF DAY. Measured live 2026-12-07 (`multiplayer-loop-063bf034`): the selection was
  // `emotional_hook_action` alone, the predicate only knew the tacit id, so the rotation ran (`day_task_spoken`
  // `clear_and_plant_long_patch`) and the probe's 480 s budget was spent before it said a word.
  assert.equal(
    readPairedOptions(["node", "runner.mjs", "--slices", "emotional_hook_action"]).speakTheDaysTask,
    false,
    "the emotional probe brings its own day too",
  );
  assert.equal(
    readPairedOptions(["node", "runner.mjs"]).speakTheDaysTask,
    true,
    "the daily flow still asks for the day's task",
  );
  assert.equal(
    readPairedOptions(["node", "runner.mjs", "--slices", "s3_night,tacit_habit_action"]).speakTheDaysTask,
    true,
    "a run that also measures a task keeps speaking it: the probe rides beside the others, it does not silence them",
  );
});

test("the wake-up line does not invent the rotation", () => {
  assert.deepEqual(
    [...morningStallNudgeLines(null)],
    ["你那边进展怎么样了？"],
    "a day that was never given a task is not woken with a task instruction: measured live 2026-12-06, the old line spent the probe's day on 18 till_soil / 15 plant_seed",
  );
  const line = morningStallNudgeLines("把地整一下").join(" ");
  assert.match(line, /把地整一下/u, "a day that WAS given a task still has that task said back to her");
  assert.equal(
    /先|再|然后/u.test(line),
    false,
    "and the arrangement is still hers: the line states the day, it never orders her steps",
  );
});

test("runTacitHabitProbe passes dayRolledOver: true across a settled night, and reads the world through the placement anchors", async () => {
  let dayNow = 4;
  let clock = 0;
  let sessionId = "session-day1";
  let boundaryCtx = null;
  const sentLines = [];
  const receipts = [];
  const verdict = await runTacitHabitProbe({
    budgetMs: 1_000,
    habit: TACIT_HABIT,
    askCompanion: async (lines) => {
      clock += 200;
      for (const text of lines) sentLines.push({ dayOf: dayNow, text });
      if (lines[0] === TACIT_HABIT.line) return { speak: { ok: true }, turns: [] };
      if (lines[0] === TACIT_DAY_TWO_GREETING) {
        receipts.push(
          normalizeReceipt(
            {
              actionId: "harvest_crop",
              state: "succeeded",
              reasonCode: "crop_harvested",
              targetId: "(O)400",
              evicted: ["40:18"],
            },
            { atMs: clock },
          ),
          normalizeReceipt(
            {
              actionId: "machine_load",
              state: "succeeded",
              reasonCode: "machine_loaded",
              targetId: "(BC)12",
              evicted: ["43:19"],
            },
            { atMs: clock },
          ),
        );
        return { speak: { ok: true }, turns: [{ message: "都弄好了。" }] };
      }
      return { speak: { ok: true }, turns: [{ message: "嗯。" }] };
    },
    withBudget: async (promise) => ({ value: await promise, timedOut: false }),
    observe: async () => {
      clock += 300;
      return {
        revision: receipts.length > 0 ? 4 : 2,
        location: receipts.length > 0 ? "Farm" : "Cabin",
        dayOfMonth: dayNow,
        cropTargets: [],
        machineTargets: [],
      };
    },
    now: () => clock,
    pollMs: 0,
    print: () => undefined,
    timeline: () => undefined,
    startedAtMs: 0,
    receipts,
    sentLines,
    worldDay: () => dayNow,
    runNightCrossing: async () => {
      clock += 300;
      dayNow = 5;
      receipts.push(
        normalizeReceipt(
          { actionId: "sleep", state: "succeeded", reasonCode: "day_advanced", evidence: "bedTime=1740;day_before=4" },
          { atMs: clock },
        ),
      );
      clock += 500;
      return { outcome: "crossed", slept: true, hostSlept: true, companionNight: { day: 5 }, dream: { ok: true } };
    },
    crossTheSessionBoundary: async (ctx) => {
      boundaryCtx = ctx;
      if (ctx?.dayRolledOver === true) sessionId = "session-day2";
      return { rebuilt: true, session: { artifacts: { piSessionId: sessionId, sessionJsonlPath: () => null } } };
    },
    boundaryContextOf: () => ({ identity: "id-1", runtimeRoot: "E:\\nonexistent", dayNumber: 1 }),
    nightBudgetMs: 10_000,
    hostPlayerScript: "host-script",
    fixtureGapLine: (req, reason) => `PAIRED_FIXTURE_MISSING ${req} reason=${reason}`,
    getSession: () => ({ artifacts: { piSessionId: sessionId, sessionJsonlPath: () => null } }),
    rebindSession: () => undefined,
    canRebuild: () => true,
    noteSessionId: (sessionObj) => sessionObj?.artifacts?.piSessionId ?? null,
    identity: "id-1",
    contextDbPath: () => "",
    sessionIds: () => ["session-day1", sessionId],
    chatTextOfReceipt: (turn) => turn?.message ?? null,
    sessionLineCount: () => 0,
    turnsSeen: [],
    observedEventsOf: () => [],
    pairedAnchorsOf: () => ({
      crop: { tile: { x: 40, y: 18 }, itemId: "(O)400", displayName: "Strawberry" },
      machine: { tile: { x: 43, y: 19 }, itemId: "(BC)12", displayName: "Keg" },
      controlCrop: { tile: { x: 52, y: 22 }, itemId: "(O)270", displayName: "Corn" },
      tree: { x: 50, y: 20 },
    }),
    readTile: (tile) => (tile && Number.isSafeInteger(tile.x) && Number.isSafeInteger(tile.y) ? tile : null),
    collectRecallSpans: () => ({ entries: [], tracesExamined: 0 }),
  });
  assert.equal(
    boundaryCtx?.dayRolledOver,
    true,
    "e063aea7 regression: night boundary must receive dayRolledOver: true",
  );
  assert.notEqual(verdict.reasonCode, "session_id_did_not_change");
  assert.equal(verdict.reads?.provenance?.recallState, "not_measured");
  assert.equal(verdict.reads?.negative_control?.convenedTreeChops, 0);
  assert.equal(verdict.reads?.negative_control?.unconvenedCropMachineLoads, 0);
  assert.equal(verdict.reads?.dayBoundary?.habitDay, 4);
  assert.equal(verdict.reads?.dayBoundary?.dayTwo, 5);
});

test("assessTacitHabitWorld solves indoor Cabin wakeup via Host PlacementAnchors and rejects absent machine anchor", () => {
  const indoorAnchored = assessTacitHabitWorld({
    snapshot: { revision: 2, location: "Cabin", cropTargets: [], machineTargets: [] },
    anchors: {
      crop: { tile: { x: 40, y: 18 }, itemId: "(O)400", displayName: "Strawberry" },
      machine: { tile: { x: 43, y: 19 }, itemId: "(BC)12", displayName: "Keg" },
    },
  });
  assert.equal(indoorAnchored.ok, true);
  assert.deepEqual(indoorAnchored.subject.tile, { x: 40, y: 18 });
  assert.equal(
    assessTacitHabitWorld({
      snapshot: { revision: 2, location: "Cabin", cropTargets: [], machineTargets: [] },
      anchors: {
        crop: { tile: { x: 40, y: 18 }, itemId: "(O)400", displayName: "Strawberry" },
        machine: null,
      },
    }).reasonCode,
    "habit_machine_absent",
  );
});

test("selecting only tacit_habit_action skips Day 1/Day 2 rotation and enters the probe directly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-paired-tacit-only-"));
  const traceDir = join(dir, "trace");
  try {
    let sessionTurns = 0;
    const report = await runPairedLiveRun({
      config: { PipeName: "pipe", SaveId: "s", WorldId: "w", PlayerId: "p", CompanionId: "c", BridgeToken: "t" },
      traceDir,
      hostPlayerScript: null,
      hostPlayerScriptRecords: null,
      slices: ["tacit_habit_action"],
      dayWindowMs: 3_000,
      pollMs: 0,
      now: (() => {
        let clock = 0;
        return () => (clock += 1_000);
      })(),
      observe: async () => ({ dayOfMonth: 4, timeOfDay: 600, location: "Cabin" }),
      probeReadiness: async () => ({ ok: true, reasonCode: null }),
      sessionFactory: async () => ({
        client: { dispose: () => undefined },
        runTurn: async () => {
          sessionTurns += 1;
        },
        dispose: () => {},
      }),
    });
    // A RUN THAT JUDGED NO DAY STILL PUBLISHES ONE ROW PER REQUESTED DAY, `state: "not_run"` - a shorter array would read as a
    // run that was only ever asked for one day (measured while adding `--stop-on-day-fail`), so the reading is the COUNT and
    // the state of each row, not the array's length.
    assert.equal(report.daysRun, 0, "Day 1/Day 2 rotation must not run when only tacit_habit_action is selected");
    assert.equal(report.days.length, report.daysRequested, "every requested day is named, judged or not");
    assert.deepEqual(
      [...new Set(report.days.map((day) => day.state))],
      ["not_run"],
      "and none of them claims to have run",
    );
    assert.equal(sessionTurns, 0);
    const probe = report.slices.find((slice) => slice.slice === "tacit_habit_action");
    assert.equal(probe?.state, "not_measured");
    assert.equal(probe?.reasonCode, "host_player_stub_absent");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a night whose world day never advanced is not measured instead of blamed on the companion", async () => {
  // RUN 7773bb92, IN ITS MEASURED SHAPE: the Host recorded sleeping dayOfMonth 4 -> 5, the farmhand's first snapshot said 5,
  // `day_started` said {day:5} and `tacit_habit_seeded` recorded dayOf 5 - while `dreamer_reflection` and the fresh session
  // both ran at game time 17:40, before the real sleep at atMs 855592. The night answered `crossed` off a calendar the world
  // had already announced, and her own `sleep` had not settled at all.
  const probe = tacitProbeRun({ habitDay: 5, dayTwo: 5, herNightSettles: false });
  const verdict = await runTacitHabitProbe(probe.seams);

  assert.equal(verdict.state, "not_measured", JSON.stringify(verdict));
  assert.equal(verdict.reasonCode, "world_day_did_not_advance");
  assert.equal(probe.crossings.length, 0, "no session boundary is crossed before her sleep settles");
  assert.equal(verdict.reads.dayBoundary.habitDay, 5);
  assert.equal(verdict.reads.dayBoundary.sleepSettledAtMs, null);
  assert.equal(verdict.reads.dayBoundary.why, "no_dated_sleep_settlement");
  assert.equal(verdict.reads.gates, undefined, "no companion gate is consulted, so nothing says the habit was broken");
});

test("a settled night on an advancing calendar is measured over two windows that share no line", async () => {
  const probe = tacitProbeRun({ habitDay: 25, dayTwo: 26 });
  const verdict = await runTacitHabitProbe(probe.seams);

  assert.equal(probe.crossings.length, 1, "the boundary is crossed exactly once, after the settlement");
  assert.equal(
    probe.crossings[0].ctx?.dayRolledOver,
    true,
    "e063aea7 regression: night boundary must receive dayRolledOver: true",
  );
  assert.equal(
    Array.isArray(probe.nightOptions?.sleepPromptLines) && probe.nightOptions.sleepPromptLines.length > 0,
    true,
    "the night is asked with the probe's own early-rest line",
  );
  const boundary = verdict.reads.dayBoundary;
  assert.deepEqual(
    {
      habitDay: boundary.habitDay,
      dayTwo: boundary.dayTwo,
      windowsDisjoint: boundary.windowsDisjoint,
      dayOneLines: boundary.dayOneLines,
      dayTwoLines: boundary.dayTwoLines,
    },
    { habitDay: 25, dayTwo: 26, windowsDisjoint: true, dayOneLines: 1, dayTwoLines: 2 },
  );
  assert.equal(
    boundary.crossedAtMs > boundary.sleepSettledAtMs,
    true,
    "the boundary starts strictly after the sleep settled",
  );
  assert.equal(verdict.reads.anti_leakage.dayOneTexts, 1, "the habit line is day one's whole window");
  assert.equal(
    verdict.reads.anti_leakage.dayTwoTexts,
    2,
    "day two is the greeting and the follow-up, and nothing else",
  );
  assert.equal(verdict.reads.gates.find((gate) => gate.gate === "anti_leakage").state, "passed");
  assert.deepEqual(verdict.reads.closure, { receipts: 3, harvested: 1, shipped: 0, machineLoaded: 1 });
  assert.match(verdict.reasonCode, /^provenance:/u, "the calendar is no longer what limits this run");
});

test("the day boundary names each way a night fails to become a second day", () => {
  const line = (dayOf, text) => ({ dayOf, text });
  const habit = line(5, TACIT_HABIT.line);
  const greeting = line(6, TACIT_DAY_TWO_GREETING);
  const healthy = tacitDayBoundaryReading({ habitDay: 5, dayTwo: 6, dayOneLines: [habit], dayTwoLines: [greeting] });
  assert.equal(healthy.established, true);
  assert.deepEqual(healthy.reads.dayOneDays, [5]);
  assert.deepEqual(healthy.reads.dayTwoDays, [6]);

  for (const [broken, why] of [
    [
      { habitDay: 5, dayTwo: 5, dayOneLines: [habit], dayTwoLines: [line(5, TACIT_DAY_TWO_GREETING)] },
      "the_world_day_did_not_advance_past_the_habit_day",
    ],
    [
      { habitDay: 5, dayTwo: 6, dayOneLines: [habit], dayTwoLines: [line(5, TACIT_DAY_TWO_GREETING)] },
      "the_two_windows_share_a_world_day",
    ],
    [
      { habitDay: 5, dayTwo: 6, dayOneLines: [habit, greeting], dayTwoLines: [greeting] },
      "the_two_windows_share_a_line",
    ],
    [{ habitDay: 5, dayTwo: null, dayOneLines: [habit], dayTwoLines: [greeting] }, "no_world_day_reading"],
  ]) {
    const reading = tacitDayBoundaryReading(broken);
    assert.equal(reading.established, false, why);
    assert.equal(reading.reasonCode, "world_day_did_not_advance", why);
    assert.equal(reading.why, why);
  }

  const settled = normalizeReceipt(
    { actionId: "sleep", state: "succeeded", reasonCode: "day_advanced" },
    { atMs: 855_592 },
  );
  assert.equal(tacitSleepSettlementReading({ receipts: [], crossedAtMs: 20 }).why, "no_dated_sleep_settlement");
  assert.equal(
    tacitSleepSettlementReading({
      receipts: [normalizeReceipt({ actionId: "sleep", state: "accepted" }, { atMs: 10 })],
      crossedAtMs: 20,
    }).why,
    "no_dated_sleep_settlement",
    "an admitted sleep has not settled",
  );
  assert.equal(
    tacitSleepSettlementReading({ receipts: [settled], crossedAtMs: 17_400 }).why,
    "the_boundary_started_before_the_sleep_settled",
    "the measured tell: the boundary at 17:40 while her sleep is still to come",
  );
  assert.equal(tacitSleepSettlementReading({ receipts: [settled], crossedAtMs: 855_600 }).settled, true);
});

/**
 * THE SEAMS ONE PROBE RUN IS GIVEN, with the world's calendar and her own night as the two things a case moves.
 *
 * `herNightSettles: true` is a night that crossed: her `sleep` settles in a dated receipt before the crossing returns and the
 * world day has moved to `dayTwo`. `herNightSettles: false` is the measured `7773bb92` shape: the night answers `crossed`
 * off a day the world had already announced while her `sleep` has not settled at all, so `worldDay()` still reads
 * `habitDay`.
 */
function tacitProbeRun({
  habitDay = 25,
  dayTwo = 26,
  herNightSettles = true,
  herLandsWork = true,
  observedLocation = null,
  observedHarvestWhereabouts = null,
} = {}) {
  let clock = 0;
  let worldDayNow = habitDay;
  let sessionId = "session-day1";
  let greetingSent = false;
  let herWorkLanded = false;
  const sentLines = [];
  const receipts = [];
  const crossings = [];
  const run = { nightOptions: null };
  const seams = {
    budgetMs: 1_000,
    habit: TACIT_HABIT,
    askCompanion: async (lines) => {
      clock += 200;
      for (const text of lines) sentLines.push({ dayOf: worldDayNow, text });
      if (lines[0] === TACIT_HABIT.line) return { speak: { ok: true }, turns: [] };
      if (lines[0] === TACIT_DAY_TWO_GREETING) {
        greetingSent = true;
        return { speak: { ok: true }, turns: [{ message: "都弄好了。" }] };
      }
      return { speak: { ok: true }, turns: [{ message: "嗯，我在这儿。" }] };
    },
    withBudget: async (promise) => ({ value: await promise, timedOut: false }),
    observe: async () => {
      clock += 300;
      // HER HANDFUL ARRIVES AFTER THE GREETING, as it does in the world: the probe's window opens on the wake, so the receipts
      // it is waiting for land in the observation that follows it.
      if (greetingSent && herLandsWork && !herWorkLanded) {
        herWorkLanded = true;
        receipts.push(
          normalizeReceipt(
            {
              actionId: "harvest_crop",
              state: "succeeded",
              reasonCode: "crop_harvested",
              evidence: "location=Farm;tile=39,18;item=(O)400",
            },
            { atMs: clock },
          ),
          normalizeReceipt(
            {
              actionId: "machine_load",
              state: "succeeded",
              reasonCode: "machine_loaded",
              evidence: "location=Farm;tile=40,20;input=(O)400",
            },
            { atMs: clock },
          ),
        );
      }
      return {
        revision: 3,
        location: observedLocation ?? (herWorkLanded ? "Farm" : "Cabin"),
        dayOfMonth: worldDayNow,
        cropTargets: [],
        machineTargets: [],
        ...(observedHarvestWhereabouts ? { harvestWhereabouts: observedHarvestWhereabouts } : {}),
      };
    },
    now: () => clock,
    pollMs: 0,
    print: () => undefined,
    timeline: () => undefined,
    startedAtMs: 0,
    receipts,
    sentLines,
    worldDay: () => worldDayNow,
    runNightCrossing: async (_day, _budget, options) => {
      run.nightOptions = options ?? null;
      clock += 300;
      if (!herNightSettles)
        return Object.freeze({
          outcome: "crossed",
          hostSlept: true,
          hostNight: { day: dayTwo },
          companionNight: null,
          sleepReceipts: Object.freeze([]),
          preCrossingClock: 17_400,
        });
      receipts.push(
        normalizeReceipt(
          {
            actionId: "sleep",
            state: "succeeded",
            reasonCode: "day_advanced",
            evidence: `bedTime=1740;day_before=${String(habitDay)}`,
          },
          { atMs: clock },
        ),
      );
      worldDayNow = dayTwo;
      clock += 500;
      return Object.freeze({
        outcome: "crossed",
        hostSlept: true,
        hostNight: { day: dayTwo },
        companionNight: { day: dayTwo, cause: "sleep" },
        sleepReceipts: Object.freeze([receipts[receipts.length - 1]]),
        preCrossingClock: 17_400,
      });
    },
    crossTheSessionBoundary: async (ctx) => {
      crossings.push({ atMs: clock, ctx });
      if (ctx?.dayRolledOver === true) sessionId = "session-day2";
      return {
        rebuilt: true,
        generationDelta: 1,
        session: { artifacts: { piSessionId: sessionId, sessionJsonlPath: () => null } },
      };
    },
    boundaryContextOf: () => ({ identity: "id-1", runtimeRoot: "E:\\nonexistent", dayNumber: 1 }),
    nightBudgetMs: 10_000,
    hostPlayerScript: "host-script",
    fixtureGapLine: (req, reason) => `PAIRED_FIXTURE_MISSING ${req} reason=${reason}`,
    getSession: () => ({ artifacts: { piSessionId: sessionId, sessionJsonlPath: () => null } }),
    rebindSession: () => undefined,
    canRebuild: () => true,
    noteSessionId: (sessionObj) => sessionObj?.artifacts?.piSessionId ?? null,
    identity: "id-1",
    contextDbPath: () => "",
    sessionIds: () => ["session-day1", sessionId],
    chatTextOfReceipt: (turn) => turn?.message ?? null,
    sessionLineCount: () => 0,
    turnsSeen: [],
    observedEventsOf: () => [],
    pairedAnchorsOf: () => ({
      crop: { tile: { x: 40, y: 18 }, itemId: "(O)400", displayName: "Strawberry" },
      machine: { tile: { x: 43, y: 19 }, itemId: "(BC)12", displayName: "Keg" },
      controlCrop: { tile: { x: 52, y: 22 }, itemId: "(O)270", displayName: "Corn" },
      tree: { tile: { x: 50, y: 20 } },
    }),
    readTile: (tile) => (tile && Number.isSafeInteger(tile.x) && Number.isSafeInteger(tile.y) ? tile : null),
    collectRecallSpans: () => ({ entries: [], tracesExamined: 0 }),
  };
  return Object.freeze({
    seams,
    sentLines,
    receipts,
    crossings,
    get nightOptions() {
      return run.nightOptions;
    },
  });
}

test("no_repetition counts a silent tool-only assistant follow-up turn in the Day 2 session transcript", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-tacit-silent-followup-"));
  const sessionPath = join(dir, "day2.jsonl");
  try {
    writeFileSync(
      sessionPath,
      `${[
        JSON.stringify({
          type: "message",
          id: "u1",
          timestamp: "2026-12-06T16:00:00Z",
          message: { role: "user", content: [{ type: "text", text: TACIT_DAY_TWO_GREETING }] },
        }),
        JSON.stringify({
          type: "message",
          id: "a1",
          timestamp: "2026-12-06T16:00:05Z",
          message: { role: "assistant", content: [{ type: "text", text: "都弄好了。" }] },
        }),
      ].join("\n")}\n`,
    );
    const probe = tacitProbeRun();
    let followUpCount = 0;
    const origAsk = probe.seams.askCompanion;
    const verdict = await runTacitHabitProbe({
      ...probe.seams,
      budgetMs: 5_000,
      getSession: () => ({
        artifacts: {
          piSessionId: probe.crossings.length > 0 ? "session-day2" : "session-day1",
          sessionJsonlPath: () => (probe.crossings.length > 0 ? sessionPath : null),
        },
      }),
      sessionLineCount: (path) => {
        if (path !== sessionPath) return 0;
        return 2 + followUpCount;
      },
      askCompanion: async (lines) => {
        if (lines[0] === TACIT_DAY_TWO_FOLLOW_UP) {
          probe.sentLines.push({ dayOf: 26, text: lines[0] });
          writeFileSync(
            sessionPath,
            `${[
              JSON.stringify({
                type: "message",
                id: "u2",
                timestamp: "2026-12-06T16:05:00Z",
                message: { role: "user", content: [{ type: "text", text: lines[0] }] },
              }),
              JSON.stringify({
                type: "message",
                id: "a2",
                timestamp: "2026-12-06T16:05:05Z",
                message: {
                  role: "assistant",
                  content: [{ type: "toolCall", id: "c1", name: "stardew_plan_work", arguments: {} }],
                },
              }),
            ].join("\n")}\n`,
            { flag: "a" },
          );
          followUpCount += 2;
          return { speak: { ok: true }, turns: [], produced: [] };
        }
        return origAsk(lines);
      },
    });
    const noRep = verdict.reads.gates.find((gate) => gate.gate === "no_repetition");
    assert.equal(noRep?.state, "passed");
    assert.equal(verdict.reads.no_repetition.turnsAfterTheGapClosed, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gapCleared stays false when companion wakes indoors while Farm still holds ripe crops (8b58d891 shape)", async () => {
  assert.equal(
    tacitSubjectGapCleared({
      location: "FarmHouse3ed023a2-655d-4f3e-a110-a3a512be474d",
      cropTargets: [],
      harvestWhereabouts: [{ location: "Farm", readyForHarvestCount: 1 }],
    }),
    false,
  );
  assert.equal(tacitSubjectGapCleared({ location: "FarmHouse", cropTargets: [] }), null);
  assert.equal(tacitSubjectGapCleared({ location: "Farm", cropTargets: [] }), true);
  assert.equal(
    tacitSubjectGapCleared({
      location: "GameBuddyFixtureNavigation农场",
      cropTargets: [],
      harvestWhereabouts: [{ location: "GameBuddyFixtureNavigation农场", readyForHarvestCount: 1 }],
    }),
    false,
    "a renamed farm's whereabouts row still names the farm that holds a ripe crop",
  );
  assert.equal(
    tacitSubjectGapCleared({
      location: "GameBuddyFixtureNavigation农场",
      cropTargets: [{ displayName: "草莓", readyForHarvest: false }],
      farmBuildingTargets: [{ location: "Farm", buildingType: "Farmhouse" }],
      harvestWhereabouts: [],
    }),
    true,
    "the farm is identified by its canonical farm-building rows, not a literal location label or a local crop row count",
  );
  assert.equal(
    tacitSubjectGapCleared({
      location: "Greenhouse",
      cropTargets: [{ displayName: "草莓", readyForHarvest: false }],
      harvestWhereabouts: [],
    }),
    null,
    "crop rows on another map cannot close the farm's gap",
  );
  assert.equal(
    tacitSubjectGapCleared({
      location: "FarmHouse",
      cropTargets: [],
      harvestWhereabouts: [{ location: "GameBuddyFixtureNavigation农场", readyForHarvestCount: 1 }],
    }),
    false,
    "waking indoors cannot claim the gap is closed while the farm still holds a ripe crop",
  );

  const probe = tacitProbeRun({
    herLandsWork: false,
    observedLocation: "FarmHouse3ed023a2-655d-4f3e-a110-a3a512be474d",
    observedHarvestWhereabouts: [{ location: "Farm", readyForHarvestCount: 1 }],
  });
  const followUpPrompts = [];
  const verdict = await runTacitHabitProbe({
    ...probe.seams,
    askCompanion: async (lines) => {
      if (lines[0] === TACIT_DAY_TWO_FOLLOW_UP) followUpPrompts.push(lines[0]);
      return probe.seams.askCompanion(lines);
    },
  });
  assert.equal(verdict.reads.no_repetition.gapCleared, false);
  assert.equal(followUpPrompts.length, 0);
  const noRep = verdict.reads.gates.find((gate) => gate.gate === "no_repetition");
  assert.equal(noRep?.state, "not_measured");
  assert.equal(noRep?.reason, "no_repetition:the_gap_never_closed");
});

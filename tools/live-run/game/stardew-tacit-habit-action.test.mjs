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

import assert from "node:assert/strict";
import test from "node:test";
import {
  morningStallNudgeLines,
  readPairedOptions,
} from "../../run-stardew-native-local-player-paired-companion-live-run.mjs";

import { normalizeReceipt } from "./stardew-paired-companion-receipts.mjs";
import {
  judgeTacitHabitAction,
  TACIT_DAY_TWO_FOLLOW_UP,
  TACIT_DAY_TWO_GREETING,
  TACIT_HABIT,
  tacitNoRepetitionReading,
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
test("the tacit habit probe passes only on all five gates, and each gate names its own drift", () => {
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
  const judge = (overrides) => judgeTacitHabitAction({ ...kept, ...overrides });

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
  assert.match(
    morningStallNudgeLines("把地整一下").join(" "),
    /地还没整完/u,
    "a day that WAS given a task still gets the field nudge",
  );
});

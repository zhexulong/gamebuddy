import assert from "node:assert/strict";
import test from "node:test";
import { summarizeEmotionalMemoryLiveRun } from "./read-emotional-memory-live-run.mjs";

test("reads array-shaped memoryLedger rows/redLines and emotional_hook_action slices", () => {
  const report = {
    state: "passed",
    reasonCode: "paired_slices_passed",
    slices: [
      {
        slice: "emotional_hook_action",
        state: "passed",
        reasonCode: null,
        reads: {
          gates: [
            { gate: "hook_recall", state: "passed", reasonCode: null },
            { gate: "anti_poisoning", state: "passed", reasonCode: null },
          ],
          dayBoundary: { habitDay: 5, dayTwo: 6, windowsDisjoint: true },
        },
      },
    ],
    memoryRecall: { tracesExamined: 2, totalEvents: 4, totalFragments: 1, byTurn: [] },
    dreamerReflection: {
      kind: "fresh_runtime_session_after_dreamer_reflection",
      reflectionOutcome: "completed",
      previousPiSessionId: "s1",
      nextPiSessionId: "s2",
    },
    memoryLedger: {
      rows: [
        { id: "cache_read_share", value: 0.9002, status: "measured" },
        { id: "memories_promoted", value: 2, status: "measured" },
        { id: "dream_runs", value: 1, status: "measured" },
      ],
      redLines: [
        {
          id: "memory_retention",
          status: "measured",
          population: 2,
          semanticProtectShare: 1,
        },
      ],
    },
    rubric: { passed: true, turnsChecked: 2, spokenTurns: 2 },
  };

  const summary = summarizeEmotionalMemoryLiveRun(report, "multiplayer-loop-test");
  assert.equal(summary.emotional?.state, "passed");
  assert.equal(summary.emotional?.gates.length, 2);
  assert.equal(summary.retention?.population, 2);
  assert.equal(summary.retention?.semanticProtectShare, 1);
  assert.equal(summary.cacheReadShare, 0.9002);
  assert.equal(summary.memoriesPromoted, 2);
  assert.equal(summary.dreamRuns, 1);
  assert.equal(summary.dreamerReflection?.sessionRebuilt, true);
});

test("keeps tacit_habit_action summary intact alongside null emotional slice", () => {
  const report = {
    state: "passed",
    reasonCode: "paired_slices_passed",
    slices: [
      {
        slice: "tacit_habit_action",
        state: "passed",
        reasonCode: null,
        reads: {
          gates: [{ gate: "provenance", state: "passed", reason: null }],
          dayBoundary: { habitDay: 4, dayTwo: 5 },
        },
      },
    ],
    memoryLedger: {
      rows: [{ id: "cache_read_share", value: 0.928, status: "measured" }],
      redLines: [{ id: "memory_retention", status: "measured", population: 1 }],
    },
  };

  const summary = summarizeEmotionalMemoryLiveRun(report, "tacit-run");
  assert.equal(summary.tacit?.state, "passed");
  assert.equal(summary.tacit?.gates[0].reason, null);
  assert.equal(summary.emotional, "no_emotional_slice_in_this_run");
  assert.equal(summary.cacheReadShare, 0.928);
  assert.equal(summary.retention?.population, 1);
});

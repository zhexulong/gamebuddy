import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  emptyCategoryTiming,
  planPollCount,
  readToolTiming,
  summarizeCategoryTiming,
  TOOL_TIMING_CATEGORIES,
  toolTimingInvariant,
} from "./tool-timing.mjs";

test("readToolTiming summarizes tool-call batch parallelism and returns null when unbound", () => {
  const missing = readToolTiming(null);
  assert.equal(missing.observed, false);
  assert.equal(missing.toolBatches, null);

  const dir = mkdtempSync(join(tmpdir(), "gb-tool-timing-"));
  try {
    const sessionPath = join(dir, "session.jsonl");
    const lines = [
      {
        type: "message",
        timestamp: "2026-11-27T10:00:00.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "c1", name: "stardew_plan_shape" },
            { type: "toolCall", id: "c2", name: "stardew_plan_shape" },
            { type: "toolCall", id: "c3", name: "stardew_plan_work" },
          ],
        },
      },
      {
        type: "message",
        timestamp: "2026-11-27T10:00:01.000Z",
        message: { role: "toolResult", toolCallId: "c1" },
      },
      {
        type: "message",
        timestamp: "2026-11-27T10:00:02.000Z",
        message: { role: "toolResult", toolCallId: "c2" },
      },
      {
        type: "message",
        timestamp: "2026-11-27T10:00:04.000Z",
        message: { role: "toolResult", toolCallId: "c3" },
      },
      {
        type: "message",
        timestamp: "2026-11-27T10:00:05.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "c4", name: "stardew_plan_work" }],
        },
      },
      {
        type: "message",
        timestamp: "2026-11-27T10:00:07.000Z",
        message: { role: "toolResult", toolCallId: "c4" },
      },
    ];
    writeFileSync(sessionPath, `${lines.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");

    const timing = readToolTiming(sessionPath, {
      executionTraceFlat: null,
      categories: TOOL_TIMING_CATEGORIES,
      categoryOf: (name) =>
        name === "stardew_plan_shape" ? "plan_shape" : name === "stardew_plan_work" ? "plan_work" : undefined,
      planToolNames: ["stardew_plan_shape", "stardew_plan_work"],
    });
    assert.equal(timing.observed, true);
    assert.equal(timing.modelTurns, 2);
    assert.deepEqual(timing.toolBatches, {
      turnsWithToolCalls: 2,
      totalToolCalls: 4,
      multiToolTurns: 1,
      maxBatch: 3,
      meanBatch: 2,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summarizeCategoryTiming bounds the empty, odd and even populations", () => {
  assert.deepEqual(summarizeCategoryTiming([]), emptyCategoryTiming());
  assert.deepEqual(summarizeCategoryTiming([40, 10, 20]), {
    calls: 3,
    sumMs: 70,
    medianMs: 20,
    maxMs: 40,
  });
  assert.deepEqual(summarizeCategoryTiming([10, 20, 30, 41]), {
    calls: 4,
    sumMs: 101,
    medianMs: 25,
    maxMs: 41,
  });
});

test("toolTimingInvariant refuses non-integer counts and publishes the frame surplus", () => {
  assert.deepEqual(toolTimingInvariant({ calls: null, frames: 4 }), {
    checked: false,
    ok: null,
    calls: null,
    frames: 4,
    framesWithoutToolCall: null,
  });
  assert.equal(toolTimingInvariant({ calls: 2.5, frames: 4 }).checked, false);
  assert.equal(toolTimingInvariant({ calls: 5, frames: 4 }).ok, false);
  const surplus = toolTimingInvariant({ calls: 2, frames: 5 });
  assert.equal(surplus.ok, true);
  assert.equal(surplus.framesWithoutToolCall, 3);
});

test("planPollCount distinguishes an unbound session from a measured session with no status calls", () => {
  assert.equal(planPollCount(null), null);
  assert.equal(planPollCount(undefined), null);
  assert.equal(planPollCount({}), null);
  assert.equal(planPollCount({ planCalls: { stardew_action_program_status: 3 } }), 3);
  assert.equal(planPollCount({ planCalls: {} }), 0);
});

test("readToolTiming refuses an unreadable session record and withholds a count that disagrees with its frames", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-tool-timing-errors-"));
  try {
    const missing = readToolTiming(join(dir, "absent.jsonl"), { executionTraceFlat: 0 });
    assert.equal(missing.observed, false);
    assert.equal(missing.reason, "session_not_readable");
    assert.equal(missing.record, "absent.jsonl");
    assert.equal(missing.byCategory, null);

    const sessionPath = join(dir, "session.jsonl");
    const entries = [
      {
        type: "message",
        timestamp: "2026-11-27T10:00:00.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "flat-1", name: "stardew_action" }],
        },
      },
      {
        type: "message",
        timestamp: "2026-11-27T10:00:01.000Z",
        message: { role: "toolResult", toolCallId: "flat-1" },
      },
    ];
    writeFileSync(sessionPath, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");
    const violated = readToolTiming(sessionPath, {
      executionTraceFlat: 0,
      categories: TOOL_TIMING_CATEGORIES,
      categoryOf: () => "flat_dispatch",
    });
    assert.equal(violated.observed, false);
    assert.equal(violated.reason, "tool_timing_invariant_violated");
    assert.equal(violated.invariant.ok, false);
    assert.equal(violated.byCategory, null, "timings withheld when the count exceeds the frames the run sent");
    assert.equal(violated.longest, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

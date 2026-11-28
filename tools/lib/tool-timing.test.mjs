import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readToolTiming, TOOL_TIMING_CATEGORIES } from "./tool-timing.mjs";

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

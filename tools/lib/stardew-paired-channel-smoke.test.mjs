import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { canonicalTestRoot, removeTestRoot } from "./canonical-test-root.mjs";

import { createSmokeFactSink, runPairedChannelSmoke } from "./stardew-paired-channel-smoke.mjs";

/**
 * THE SMOKE'S THREE BEATS, DRIVEN WITH FAKES.
 *
 * The point of the 0-LLM smoke is that the WIRING is measured in seconds, not in a ten-minute model run - so its
 * own tests must be the same: a fake client, no game, no model, and one assertion per beat.
 */
function scratch() {
  const dir = canonicalTestRoot("paired-channel-smoke-");
  return {
    dir,
    script: join(dir, "host-player-script.json"),
    records: join(dir, "host-player-records.jsonl"),
  };
}

/** A Host player lane that performs every step it is given, the way the Mod's channel does. */
function performEveryStep({ script, records, onSaid }) {
  return () => {
    let document;
    try {
      document = JSON.parse(readFileSync(script, "utf8"));
    } catch {
      document = { steps: [] };
    }
    const settled = document.steps.map((step) => ({
      schema: "gamebuddy-host-player-script/v2",
      seq: step.seq,
      stepId: step.stepId,
      action: step.action,
      state: "succeeded",
      reasonCode: step.action === "say" ? "chat_sent" : step.action === "sleep" ? "sleeping" : "walked_to_tile",
      dayOfMonth: 1,
    }));
    writeFileSync(records, settled.map((record) => JSON.stringify(record)).join("\n"));
    for (const step of document.steps)
      if (step.action === "say" && onSaid !== undefined) onSaid(String(step.text ?? ""));
  };
}

test("the three beats pass when the channel carries speech, an action and a night", { timeout: 120_000 }, async (t) => {
  const { dir, script, records } = scratch();
  t.after(() => removeTestRoot(dir));
  const sink = createSmokeFactSink();
  let day = 1;
  const perform = performEveryStep({
    script,
    records,
    onSaid: (text) => sink.multiplayerChats.push({ speaker: "Player", text }),
  });
  const snapshot = { revision: 3, dayOfMonth: 1, actionable: true, weedTargets: [{ x: 40, y: 12 }] };
  const lane = setInterval(perform, 5);
  let verdict = null;
  try {
    verdict = await runPairedChannelSmoke({
      hostPlayerScript: script,
      hostPlayerScriptRecords: records,
      facts: sink,
      taskSentence: "去清杂草。",
      clearable: { action: "cut_weeds", x: 40, y: 12 },
      budgetMs: 3000,
      pollMs: 5,
      observe: async () => ({ ...snapshot, dayOfMonth: day }),
      execute: async ({ action, requestId }) => {
        perform();
        // Her client answers the immediate receipt and then settles it, which is what the bridge does.
        if (action === "sleep") day = 2;
        sink.receipts.push({ executionId: `exec_${action}`, state: "succeeded", reasonCode: `${action}_done` });
        return { executionId: `exec_${action}`, requestId };
      },
    });
  } finally {
    clearInterval(lane);
  }

  const beats = Object.fromEntries(verdict.beats.map((entry) => [entry.beat, entry.ok]));
  assert.deepEqual(beats, {
    host_said_it: true,
    she_heard_the_human: true,
    an_action_came_back: true,
    the_night_crossed: true,
  });
  assert.equal(verdict.state, "passed");
});

test(
  "a night that does not cross is a failure that names the night, not the whole run",
  { timeout: 120_000 },
  async (t) => {
    const { dir, script, records } = scratch();
    t.after(() => removeTestRoot(dir));
    const sink = createSmokeFactSink();
    const perform = performEveryStep({
      script,
      records,
      onSaid: (text) => sink.multiplayerChats.push({ speaker: "Player", text }),
    });
    const lane2 = setInterval(perform, 5);
    try {
      const verdict = await runPairedChannelSmoke({
        hostPlayerScript: script,
        hostPlayerScriptRecords: records,
        facts: sink,
        taskSentence: "去清杂草。",
        clearable: { action: "cut_weeds", x: 40, y: 12 },
        budgetMs: 900,
        pollMs: 5,
        // The world never rolls its date, which is the one thing a smoke may not assume from a sleep receipt.
        observe: async () => ({ revision: 3, dayOfMonth: 1, weedTargets: [{ x: 40, y: 12 }] }),
        execute: async ({ action, requestId }) => {
          perform();
          sink.receipts.push({ executionId: `exec_${action}`, state: "succeeded" });
          return { executionId: `exec_${action}`, requestId };
        },
      });

      assert.equal(verdict.state, "failed");
      assert.match(verdict.reasonCode, /^channel_smoke_failed:the_night_crossed$/u);
      assert.equal(verdict.beats.filter((entry) => entry.ok === true).length, 3, "the first three beats still passed");
    } finally {
      clearInterval(lane2);
    }
  },
);

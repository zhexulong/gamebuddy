import assert from "node:assert/strict";
import { test } from "node:test";

import { runEmotionalHookProbe } from "./emotional-hook-action.mjs";

/**
 * THE SEQUENCE ITSELF, driven by seams.
 *
 * The gates are unit-tested beside their readings; this drives the ORDER - plant, plant, night, boundary, greeting, follow-up -
 * and the two failure shapes that would otherwise be discovered by burning a live run: a night that never crossed, and a
 * rebuilt session that kept its id. The seams are the module's own contract with the runner, so a fake here is a fake of a
 * boundary this module does not own (the world, the clock, the provider), never of its own logic.
 */
function seams(overrides = {}) {
  const spoken = [];
  const printed = [];
  const timeline = [];
  let day = 5;
  let sessionId = "sess-a";
  const base = {
    budgetMs: 60_000,
    askCompanion: async (lines) => {
      spoken.push(...lines);
      return { value: { speak: { ok: true, stepId: `step-${spoken.length}` } } };
    },
    withBudget: async (work) => work,
    observe: async () => ({ dayOfMonth: day, location: "Farm" }),
    now: () => 0,
    print: (line) => printed.push(line),
    timeline: (event) => timeline.push(event),
    startedAtMs: 0,
    receipts: [],
    sentLines: [],
    worldDay: () => day,
    // THE NIGHT MOVES THE WORLD AND LEAVES ITS SETTLEMENT BEHIND, exactly like the runner's own crossing: a sleep that
    // settled before the boundary opened, then a calendar one day later. A fake that skipped either would be read as
    // `world_day_did_not_advance`, which is the instrument's honest answer rather than this probe's.
    runNightCrossing: async () => {
      day += 1;
      base.receipts.push({ actionId: "sleep", state: "succeeded", atMs: -1000 });
      return { outcome: "crossed", reasonCode: null };
    },
    crossTheSessionBoundary: async () => ({ sessionBoundary: { crossed: true }, generationDelta: 1 }),
    boundaryContextOf: () => ({}),
    nightBudgetMs: 1_000,
    hostPlayerScript: "/tmp/host-script.json",
    fixtureGapLine: (arm, why) => `${arm}: ${why}`,
    getSession: () => ({ artifacts: { sessionJsonlPath: () => "/tmp/session.jsonl" } }),
    rebindSession: () => {},
    canRebuild: () => true,
    noteSessionId: () => {
      const current = sessionId;
      sessionId = sessionId === "sess-a" ? "sess-b" : sessionId;
      return current;
    },
    sessionLineCount: () => 0,
    collectRecallSpans: () => ({ entries: [], tracesExamined: 0 }),
    readDecisions: () => ({ decisions: [], ok: true }),
    readMemoryRowsInScope: () => ({
      state: "measured",
      rows: [{ id: 7, category: "SEMANTIC_MEMORY", content: "她让我叫她阿星。" }],
    }),
    ...overrides,
  };
  return { base, spoken, printed, timeline, setDay: (value) => (day = value) };
}

test("the probe plants the warm line, crosses the night, greets, and reads three gates", async () => {
  const { base, spoken, timeline } = seams({
    collectRecallSpans: () => ({
      entries: [
        {
          mode: "reunion_greeting",
          messageId: "m1",
          fragments: 1,
          memoryIds: "7",
          categories: "SEMANTIC_MEMORY",
          skipReason: undefined,
        },
      ],
      tracesExamined: 1,
    }),
    readDecisions: () => ({ decisions: [{ messageId: "m1", decision: "hint" }], ok: true }),
  });
  const result = await runEmotionalHookProbe(base);

  // The order is the measurement: the warm line on day one, then the greeting, then the follow-up.
  assert.equal(spoken.length, 3);
  assert.match(spoken[0], /阿星/u);
  assert.match(spoken[0], /雨巷/u);
  assert.equal(spoken[1], "早啊，昨晚睡得还行吗？");
  assert.ok(timeline.some((event) => event.type === "emotional_hook_seeded"));

  // THE PRODUCER NAMED ITS MESSAGE, so the wake gate can be judged without a transcript at all: the fake's span is a
  // `reunion_greeting` on message m1 carrying id 7, and the store holds that row.
  assert.equal(result.reads.gates.find((gate) => gate.gate === "hook_recall").state, "passed");
  // THE FOLLOW-UP HAS NO SPAN AND NO TRANSCRIPT, so it is `not_measured` rather than a repeat - and a slice with an
  // unmeasured gate is `not_measured`, never a pass.
  assert.equal(result.state, "not_measured");
  assert.match(result.reasonCode, /^no_repetition:follow_up_recall_not_measured/u);
  assert.equal(result.reads.gates.length, 3);
  assert.deepEqual(
    result.reads.gates.map((gate) => gate.gate),
    ["hook_recall", "no_repetition", "hook_stored"],
  );
  // The store gate still answered: the warm fact is there.
  assert.equal(result.reads.gates.find((gate) => gate.gate === "hook_stored").state, "passed");
});

test("a night that never crossed stops before spending a day two", async () => {
  const { base, spoken } = seams({
    runNightCrossing: async () => ({ outcome: "not_crossed", reasonCode: "clock_did_not_advance" }),
  });
  const result = await runEmotionalHookProbe(base);
  assert.equal(result.state, "not_measured");
  assert.equal(result.reasonCode, "night_not_crossed:clock_did_not_advance");
  assert.equal(spoken.length, 1, "the probe said its day-one line, then stopped");
});

test("a boundary that kept the same session id is not a rebuild", async () => {
  const { base } = seams({
    noteSessionId: () => "sess-same",
  });
  const result = await runEmotionalHookProbe(base);
  assert.equal(result.state, "not_measured");
  assert.equal(result.reasonCode, "session_id_did_not_change");
});

test("a greeting the Host player never armed is named, not read as an empty day two", async () => {
  let calls = 0;
  const { base } = seams({
    askCompanion: async () => {
      calls += 1;
      return calls <= 1
        ? { value: { speak: { ok: true, stepId: `step-${calls}` } } }
        : { value: { speak: { ok: false, reason: "host_player_unavailable" } } };
    },
  });
  const result = await runEmotionalHookProbe(base);
  assert.equal(result.state, "not_measured");
  assert.equal(result.reasonCode, "day_two_greeting_not_armed:host_player_unavailable");
});

test("no host player script is a fixture gap, before anything is said", async () => {
  const { base, spoken } = seams({ hostPlayerScript: null });
  const result = await runEmotionalHookProbe(base);
  assert.equal(result.state, "not_measured");
  assert.equal(result.reasonCode, "host_player_stub_absent");
  assert.equal(spoken.length, 0);
});

test("uses dated sleepReceipts returned by runNightCrossing when BridgeSession suppresses execution_receipt (ccce4152)", async () => {
  const { base } = seams({
    runNightCrossing: async () => ({
      outcome: "crossed",
      reasonCode: null,
      sleepReceipts: [{ actionId: "sleep", state: "succeeded", reasonCode: "day_advanced", atMs: 0 }],
    }),
    worldDay: () => 6,
  });
  // `base.receipts` deliberately carries NO sleep receipt — matching ccce4152.
  const result = await runEmotionalHookProbe({
    ...base,
    worldDay: (() => {
      let calls = 0;
      return () => {
        calls += 1;
        return calls <= 2 ? 5 : 6;
      };
    })(),
  });
  assert.notEqual(result.reasonCode, "world_day_did_not_advance");
  assert.ok(Array.isArray(result.reads.gates), "probe should cross the night and evaluate its gates");
});

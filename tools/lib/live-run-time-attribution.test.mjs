// red-proof: history `multiplayer-loop-cf5a22e4` - two `day_stall_wake` events (idleMs 46019 and 67573), 233 Host-side
// refusals in 2 loops, and 151.9 s of game-thread time - is the shape these directions reproduce: a summary that names each
// number's artifact, and says not_measured where nothing was read rather than printing a zero.
import assert from "node:assert/strict";
import test from "node:test";

import {
  formatTimeAttribution,
  interReceiptGaps,
  playerLineResponses,
  playerVisibleIdleGaps,
  stallWakes,
  timeAttribution,
} from "./live-run-time-attribution.mjs";

test("the stalls, the gaps and each owner's count come out of the artifact that measured them", () => {
  const events = [
    { type: "execution_receipt", atMs: 1000 },
    { type: "day_stall_wake", payload: { idleMs: 46_019 } },
    { type: "execution_receipt", atMs: 3000 },
    { type: "day_stall_wake", payload: { idleMs: 67_573 } },
    { type: "execution_receipt", atMs: 9000 },
  ];
  const wakes = stallWakes(events);
  assert.equal(wakes.count, 2);
  assert.equal(wakes.idleMsTotal, 113_592, "the day's idle time is the sum of what each wake reported");
  assert.equal(wakes.idleMsMax, 67_573);
  // Gaps are between receipts, in the order the timeline recorded them.
  assert.deepEqual(interReceiptGaps([1000, 3000, 9000]), [2000, 6000]);
  const reading = timeAttribution({
    events,
    receiptTimesMs: [1000, 3000, 9000],
    refusals: { examined: 233, loops: ["a", "b"], reason: "stardew_yield_turn:silent_turn_owes_the_player:x3" },
    mainThread: {
      families: [
        { family: "observe_request", count: 2103, totalMs: 151_858, p90Ms: 129.1, maxMs: 700.7 },
        { family: "program_submit", count: 54, totalMs: 2608, p90Ms: 60, maxMs: 90 },
      ],
    },
  });
  const lines = formatTimeAttribution(reading);
  assert.equal(lines.length, 6, "six readings, one line each");
  assert.match(lines[0], /stall wakes 2 · idleMs total 113592/u);
  assert.match(lines[1], /receipt gaps 2 · p50 2000 ms/u);
  assert.match(lines[2], /visible idle: not_measured \(no_snapshots_in_timeline\)/u);
  assert.match(lines[3], /player reply: not_measured \(no_player_chat_lines_in_timeline\)/u);
  assert.match(lines[4], /refusals 233 · loops 2/u);
  assert.match(lines[5], /game thread worst observe_request x2103 151858 ms max 700.7 ms/u);
});

test("a run that measured nothing says so on the line that measured nothing, not with a zero", () => {
  const reading = timeAttribution({ events: [], receiptTimesMs: [] });
  const lines = formatTimeAttribution(reading);
  assert.match(lines[1], /not_measured \(no two receipts/u);
  assert.match(lines[2], /not_measured \(no_snapshots_in_timeline/u);
  assert.match(lines[3], /not_measured \(no_player_chat_lines_in_timeline/u);
  assert.match(lines[4], /not_measured \(no session file/u);
  assert.match(lines[5], /not_measured \(no Mod trace/u);
  // The stalls line is a genuine zero: the timeline was read and no wake was published.
  assert.match(lines[0], /stall wakes 0 · idleMs total 0/u);
});

test("player-visible idle excludes walking/sleep spans and separates speech vs earliest visible response", () => {
  const events = [
    // Morning burst (2 lines within 500ms) -> body starts walking at 500ms -> bubble arrives at 4500ms
    { type: "world_fact", atMs: 1000, payload: { kind: "multiplayer_chat" } },
    { type: "world_fact", atMs: 1400, payload: { kind: "multiplayer_chat" } },
    {
      type: "snapshot",
      atMs: 1900,
      payload: { actorDispositionKind: "idle", activeExecution: { action: "move_to_tile" } },
    },
    {
      type: "snapshot",
      atMs: 3900,
      payload: { actorDispositionKind: "idle", activeExecution: { action: "move_to_tile" } },
    },
    { type: "presentation_piece", atMs: 5900, payload: { index: 0, chars: 12 } },
    // Stands idle from 5900 until 23900 (18000ms long stall) while LLM plans, then cuts weed
    { type: "snapshot", atMs: 7000, payload: { actorDispositionKind: "idle", activeExecution: null } },
    { type: "snapshot", atMs: 18000, payload: { actorDispositionKind: "idle", activeExecution: null } },
    { type: "execution_receipt", atMs: 23900, payload: { actionId: "cut_weeds", state: "succeeded" } },
    // Goes to sleep at 25000 -> next day starts at 85000 (60s overnight sleep must not count as idle)
    { type: "execution_receipt", atMs: 25000, payload: { actionId: "sleep", state: "succeeded" } },
    { type: "snapshot", atMs: 40000, payload: { actorDispositionKind: "idle", activeExecution: null } },
    { type: "world_fact", atMs: 85000, payload: { kind: "multiplayer_chat" } },
    { type: "presentation_piece", atMs: 91000, payload: { index: 1, chars: 10 } },
    { type: "day_report", atMs: 95000, payload: { dayOf: 2 } },
    // Post-Day2 reflection/chat teardown must not be added to visible idle
    { type: "snapshot", atMs: 140000, payload: { actorDispositionKind: "idle", activeExecution: null } },
  ];

  const idle = playerVisibleIdleGaps(events);
  assert.equal(idle.status, "measured");
  assert.equal(idle.stallsOver15sCount, 1, "only the 18s stall (5900..23900); the 60s sleep gap was excluded");
  assert.equal(idle.maxMs, 18000);
  assert.equal(idle.worst.after, "say");
  assert.equal(idle.worst.before, "act:cut_weeds");

  const reply = playerLineResponses(events);
  assert.equal(reply.status, "measured");
  assert.equal(reply.turns, 2);
  assert.equal(reply.speechAnswered, 2);
  assert.equal(reply.speechReplyMs.p50, 4500, "burst 1 took 4500ms to speech, burst 2 took 6000ms -> p50=4500");
  assert.equal(reply.speechReplyMs.max, 6000);
  assert.equal(reply.firstVisibleResponseMs.p50, 500, "burst 1 started walking in 500ms");
  assert.equal(reply.firstVisibleResponseMs.max, 6000);
});

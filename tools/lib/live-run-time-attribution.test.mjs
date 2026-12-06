// red-proof: history `multiplayer-loop-cf5a22e4` - two `day_stall_wake` events (idleMs 46019 and 67573), 233 Host-side
// refusals in 2 loops, and 151.9 s of game-thread time - is the shape these directions reproduce: a summary that names each
// number's artifact, and says not_measured where nothing was read rather than printing a zero.
import assert from "node:assert/strict";
import test from "node:test";

import { formatTimeAttribution, interReceiptGaps, stallWakes, timeAttribution } from "./live-run-time-attribution.mjs";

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
  assert.equal(lines.length, 4, "four readings, one line each");
  assert.match(lines[0], /stall wakes 2 · idleMs total 113592/u);
  assert.match(lines[1], /receipt gaps 2 · p50 2000 ms/u);
  assert.match(lines[2], /refusals 233 · loops 2/u);
  assert.match(lines[3], /game thread worst observe_request x2103 151858 ms max 700.7 ms/u);
});

test("a run that measured nothing says so on the line that measured nothing, not with a zero", () => {
  const reading = timeAttribution({ events: [], receiptTimesMs: [] });
  const lines = formatTimeAttribution(reading);
  assert.match(lines[1], /not_measured \(no two receipts/u);
  assert.match(lines[2], /not_measured \(no session file/u);
  assert.match(lines[3], /not_measured \(no Mod trace/u);
  // The stalls line is a genuine zero: the timeline was read and no wake was published.
  assert.match(lines[0], /stall wakes 0 · idleMs total 0/u);
});

import assert from "node:assert/strict";
import test from "node:test";

import { readBubbleBroadcasts, truncationsForDeliveredBubbles } from "./companion-bubble-log.mjs";

const BROADCAST_LINES = [
  "[10:00:00 TRACE SMAPI] GameBuddy: [companion-bubble] broadcast;location=Farm;tile=52,12;chars=86;truncated=false;duration_ms=4200",
  "[10:00:09 TRACE SMAPI] GameBuddy: [companion-bubble] broadcast;location=Farm;tile=52,12;chars=141;truncated=true;duration_ms=4200",
  "[10:00:20 TRACE SMAPI] GameBuddy: [companion-bubble] broadcast;location=Pierre's;tile=8,4;chars=40;duration_ms=4200",
];
const LOG = BROADCAST_LINES.join("\r\n");

test("every broadcast the Mod wrote is read, in order, with its own numbers", () => {
  const broadcasts = readBubbleBroadcasts(LOG);
  assert.equal(
    broadcasts.length,
    BROADCAST_LINES.length,
    "every broadcast line the fixture wrote is read: a literal here counts a population the fixture already states",
  );
  assert.deepEqual(broadcasts[0], { location: "Farm", tile: "52,12", chars: 86, truncated: false });
  assert.deepEqual(broadcasts[1], { location: "Farm", tile: "52,12", chars: 141, truncated: true });
});

test("a log written before the fact carries null, which is not false", () => {
  const broadcasts = readBubbleBroadcasts(LOG);
  assert.equal(broadcasts[2].truncated, null, "an absent field is the Mod not answering, not the line fitting");
  assert.equal(broadcasts[2].chars, 40);
});

test("the facts align with the delivered bubbles, and only when the populations agree", () => {
  assert.equal(truncationsForDeliveredBubbles(LOG, 3), null, "one broadcast has no fact, so none of them is evidence");
  const two = LOG.split("\r\n").slice(0, 2).join("\n");
  assert.deepEqual(truncationsForDeliveredBubbles(two, 2), [false, true]);
  assert.equal(truncationsForDeliveredBubbles(two, 3), null, "three bubbles against two broadcasts is not alignment");
  assert.equal(truncationsForDeliveredBubbles("", 1), null);
});

test("a line that is not a broadcast is not read as one", () => {
  const noise = [
    "[10:00:00 TRACE SMAPI] GameBuddy: [companion-bubble] skipped;reason=no_current_location",
    "[10:00:01 TRACE SMAPI] GameBuddy: [companion-bubble] failed;reason=InvalidOperationException",
  ].join("\n");
  assert.deepEqual(readBubbleBroadcasts(noise), []);
});

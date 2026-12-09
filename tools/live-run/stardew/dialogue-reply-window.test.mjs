import assert from "node:assert/strict";
import test from "node:test";

import { DIALOGUE_REPLY_WINDOW_MS, replyWindowWithin } from "./dialogue-reply-window.mjs";

test("one window serves both Game lanes, and it is a wait rather than a zero", () => {
  assert.equal(typeof DIALOGUE_REPLY_WINDOW_MS, "number");
  assert.ok(DIALOGUE_REPLY_WINDOW_MS > 0, "a zero window would call every turn silent before it was dispatched");
  assert.ok(Number.isFinite(DIALOGUE_REPLY_WINDOW_MS));
  if (!process.env.GAMEBUDDY_DIALOGUE_REPLY_WINDOW_MS) {
    assert.ok(
      DIALOGUE_REPLY_WINDOW_MS >= 240_000,
      `default window (${DIALOGUE_REPLY_WINDOW_MS}ms) must cover a long farming/tilling programme tail + provider latency (211.8s measured in dd38d740)`,
    );
  }
});

test("a slice's remaining budget wins when it is smaller, and a spent budget waits not at all", () => {
  assert.equal(replyWindowWithin(DIALOGUE_REPLY_WINDOW_MS * 4), DIALOGUE_REPLY_WINDOW_MS);
  assert.equal(replyWindowWithin(1_000), 1_000);
  assert.equal(replyWindowWithin(0), 0);
  assert.equal(replyWindowWithin(-5), 0, "a negative budget is a spent one, not a longer wait");
});

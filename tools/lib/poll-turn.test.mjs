import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { pollTurn } from "./poll-turn.mjs";
import { awaitHostPlayerRecords } from "./stardew-host-player-script.mjs";

/** Count which mechanism a turn used, without letting the spy wait out the interval it records. */
const spyOnTurns = async (pollMs) => {
  const originalTimeout = globalThis.setTimeout;
  const originalImmediate = globalThis.setImmediate;
  const used = { timer: [], immediate: 0 };
  globalThis.setTimeout = (callback, delay, ...rest) => {
    used.timer.push(delay);
    return originalTimeout(callback, 0, ...rest);
  };
  globalThis.setImmediate = (callback, ...rest) => {
    used.immediate += 1;
    return originalImmediate(callback, ...rest);
  };
  let pending;
  try {
    pending = pollTurn(pollMs);
  } finally {
    globalThis.setTimeout = originalTimeout;
    globalThis.setImmediate = originalImmediate;
  }
  await pending;
  return used;
};

test("a named interval waits on a timer, and only an explicit zero polls on the loop's own turn", async () => {
  const named = await spyOnTurns(250);
  assert.deepEqual(named.timer, [250], "the default cadence is the timer the caller asked for");
  assert.equal(named.immediate, 0, "a live cadence never short-circuits to the event loop's own turn");

  const zero = await spyOnTurns(0);
  assert.deepEqual(zero.timer, [], "a zero interval is not a zero-delay timer");
  assert.equal(zero.immediate, 1, "it is one pass of the event loop, which serves due timers and I/O");

  const unnamed = await spyOnTurns(undefined);
  assert.equal(unnamed.immediate, 1, "an unnamed interval polls the same way a zero one does");

  const negative = await spyOnTurns(-5);
  assert.deepEqual(negative.timer, [], "a negative interval is not passed to setTimeout");
  assert.equal(negative.immediate, 1, "a negative interval polls on the loop's own turn");
  const nonFinite = await spyOnTurns(Number.NaN);
  assert.deepEqual(nonFinite.timer, [], "a non-finite interval is not passed to setTimeout");
  assert.equal(nonFinite.immediate, 1, "a non-finite interval polls on the loop's own turn");
});

test("a wait polling on the loop's own turn still reads a record written while it waits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "poll-turn-"));
  try {
    const path = join(dir, "records.jsonl");
    writeFileSync(path, "");
    // THE RECORD LANDS AFTER THE WAIT HAS STARTED: a poll that did not yield to the event loop would never see it and would
    // report the channel's own budget as the finding, which is the behaviour this turn has to keep.
    const arriving = setTimeout(() => {
      writeFileSync(
        path,
        `${JSON.stringify({ seq: 1, stepId: "walk", action: "walk_to_tile", state: "succeeded", reasonCode: "walked" })}\n`,
      );
    }, 20);
    try {
      const settled = await awaitHostPlayerRecords({ path, seqs: [1], timeoutMs: 2_000, pollMs: 0 });
      assert.equal(settled.timedOut, false, "the record written during the wait is the answer");
      assert.equal(settled.records.length, 1);
      assert.equal(settled.records[0].seq, 1);
    } finally {
      clearTimeout(arriving);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

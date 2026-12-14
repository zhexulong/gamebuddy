import assert from "node:assert/strict";
import test from "node:test";

import { describeHeldExecutions, heldExecutions, HELD_EXECUTION_MS } from "./check-live-run-stalled-execution.mjs";

/**
 * A RUN THAT ENDS HOLDING AN EXECUTION NOBODY IS MOVING.
 *
 * red-proof: history  MEASURED `multiplayer-loop-2c047365` 2026-12-07 before this gate existed: the timeline froze at
 * 133 225 ms with `actorDispositionKind: "idle"`, `actionable: true` and `activeExecution { action: move_to_tile,
 * executionId 799650d288e84ab7b13e6dc15143aecc, ownerKind body_owned_by_movement }` still named, and `stall wakes 0` for the
 * next twelve minutes - `shouldSendPairedStallWake` refuses while `activeExecution != null`. Running the gate on that run's
 * own directory prints `failed · ended holding move_to_tile:799650d288e8:body_owned_by_movement with no receipt after it`,
 * and on `multiplayer-loop-11d02c41` it prints `passed · 51 stretches · 357 receipts`.
 *
 * MEASURED `multiplayer-loop-2c047365` 2026-12-07: the timeline froze at 133 225 ms with `actorDispositionKind: "idle"`,
 * `actionable: true` and `activeExecution { action: move_to_tile, executionId 799650d288e84ab7b13e6dc15143aecc, ownerKind
 * body_owned_by_movement }` still named - and `stall wakes 0` for the next twelve minutes, because `shouldSendPairedStallWake`
 * refuses while `activeExecution != null`. The gate exists so the next occurrence is named instead of being read as a slow game.
 */

const snapshot = (atMs, executionId) =>
  JSON.stringify({
    atMs,
    type: "snapshot",
    payload:
      executionId === null
        ? { activeExecution: null }
        : { activeExecution: { executionId, action: "move_to_tile", ownerKind: "body_owned_by_movement" } },
  });
const receipt = (atMs) =>
  JSON.stringify({ atMs, type: "execution_receipt", payload: { actionId: "move_to_tile", state: "succeeded" } });

test("the run that ended holding a move is red, and the line names the execution", () => {
  // THE SHAPE THE RUN ACTUALLY HAD: the last snapshot names it, nothing followed, and the hold is short because the timeline
  // simply stopped - so `held` alone would read it as fine.
  const stopped = [snapshot(1_000, "e1"), snapshot(2_000, null), snapshot(3_000, "e1")].join("\n");
  const stoppedReading = heldExecutions(stopped);
  assert.equal(stoppedReading.heldAtEnd, true, "the final snapshot still names an execution");
  const stoppedLine = describeHeldExecutions("/runs/r", stoppedReading);
  assert.match(stoppedLine, /^failed · /u);
  assert.match(stoppedLine, /ended holding move_to_tile:e1:body_owned_by_movement with no receipt after it/u);
});

test("a long hold that then stops is named with its duration as well", () => {
  const long = [snapshot(1_000, "e1"), snapshot(133_225, "e1")].join("\n");
  const line = describeHeldExecutions("/runs/r", heldExecutions(long));
  assert.match(line, /^failed · /u);
  assert.match(line, /held move_to_tile:e1:body_owned_by_movement:132s:2 snapshots/u);
});

test("a later receipt clears it, and a settled run is green", () => {
  const settled = [snapshot(1_000, "e1"), snapshot(2_000, "e1"), receipt(3_000), snapshot(4_000, null)].join("\n");
  const reading = heldExecutions(settled);
  assert.equal(reading.heldAtEnd, false, "the receipt came after the execution was named");
  assert.match(describeHeldExecutions("/runs/r", reading), /^passed · /u);
});

test("a long stretch with the same execution and no receipt is red on its own", () => {
  const held = [snapshot(1_000, "e9"), snapshot(1_000 + HELD_EXECUTION_MS, "e9"), receipt(200_000)].join("\n");
  const reading = heldExecutions(held);
  assert.equal(reading.stretches.filter((stretch) => stretch.held).length, 1);
  assert.match(describeHeldExecutions("/runs/r", reading), /held move_to_tile:e9/u);
});

test("a run with no snapshot is not measured, never a pass", () => {
  assert.equal(heldExecutions(""), null);
  assert.match(describeHeldExecutions("/runs/r", null), /^not_measured/u);
});

test("a timeline still being written is not holding anything, whatever its last snapshot names", () => {
  // MEASURED 2026-12-07 on the LIVE run `multiplayer-loop-f5394a31`: taking this reading mid-move reported
  // `ended holding move_to_tile:ffd48470` while she was walking and the timeline was growing - a failure invented from the
  // instant of measurement. The silence is what decides whether the last snapshot means anything.
  const walking = [snapshot(1_000, "e1"), snapshot(2_000, null), snapshot(3_000, "e1")].join("\n");
  const live = heldExecutions(walking, { silentForMs: 5_000 });
  assert.equal(live.heldAtEnd, false, "the world is still answering");
  assert.match(describeHeldExecutions("/runs/r", live, { silentForMs: 5_000 }), /^passed · .*still live/u);
  const stopped = heldExecutions(walking, { silentForMs: HELD_EXECUTION_MS });
  assert.equal(stopped.heldAtEnd, true, "the same timeline, once nothing has written for the ceiling");
  assert.match(describeHeldExecutions("/runs/r", stopped, { silentForMs: HELD_EXECUTION_MS }), /^failed · /u);
});

const modalSnapshot = (atMs, detail, { dayOfMonth = 6, actionOwned = false } = {}) =>
  JSON.stringify({
    atMs,
    type: "snapshot",
    payload: {
      activeExecution: null,
      dayOfMonth,
      actorDispositionKind: "modal",
      actorDispositionDetail: detail,
      actorDispositionActionOwned: actionOwned,
    },
  });

test("an unowned actionable modal left unanswered with no receipts past the hold ceiling is red", () => {
  // Round 44 Day 2 (`619c5541`): `plan_753` parked behind `LevelUpMenu` while `activeExecution` stayed null for 803 s.
  const modalStall = [
    modalSnapshot(843_219, "LevelUpMenu"),
    modalSnapshot(843_219 + HELD_EXECUTION_MS, "LevelUpMenu"),
  ].join("\n");
  const reading = heldExecutions(modalStall);
  assert.equal(reading.stretches.filter((stretch) => stretch.held).length, 1);
  const line = describeHeldExecutions("/runs/r", reading);
  assert.match(line, /^failed · /u);
  assert.match(line, /LevelUpMenu.*modal_hold/u);
});

test("a multiplayer ReadyCheckDialog overnight vote does not trip the modal-hold stall verdict", () => {
  const readyCheck = [
    modalSnapshot(100_000, "ReadyCheckDialog", { dayOfMonth: 7 }),
    modalSnapshot(100_000 + HELD_EXECUTION_MS + 10_000, "ReadyCheckDialog", { dayOfMonth: 7 }),
  ].join("\n");
  const reading = heldExecutions(readyCheck);
  assert.equal(reading.stretches.filter((stretch) => stretch.held).length, 0);
  assert.match(describeHeldExecutions("/runs/r", reading), /^passed · /u);
});

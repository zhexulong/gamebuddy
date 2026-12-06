import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";

import { CONFIRMATION_READINGS, STALLED_AFTER_MS, livenessVerdict, readRunLiveness } from "./run-liveness.mjs";

/**
 * A DEAD RUN MUST NOT LOOK LIKE A SLOW ONE.
 *
 * Measured `multiplayer-loop-6a7277a4`: game and SMAPI gone at 03:48, timeline silent from 04:07, and the loop runner still
 * waiting at 04:23 - killed by hand. These cases pin both signals, the confirmation both need, and the difference between
 * "ended" (proof) and "stalled" (evidence).
 */

test("a live run with a writing timeline is not judged at all", () => {
  assert.equal(livenessVerdict({ gameProcesses: 2, silentForMs: 1_000, readingsSayingTheSame: 5 }), null);
});

test("a missing game process ends the run, but only once a second reading agrees", () => {
  assert.equal(
    livenessVerdict({ gameProcesses: 0, silentForMs: 30_000, readingsSayingTheSame: 1 }),
    null,
    "one reading is a moment, not an ending - a game restart can look the same",
  );
  assert.equal(
    livenessVerdict({ gameProcesses: 0, silentForMs: 30_000, readingsSayingTheSame: CONFIRMATION_READINGS }),
    "runtime_ended:no_game_process",
  );
});

test("silence alone is reported as stalled, and only after the long window", () => {
  assert.equal(
    livenessVerdict({ gameProcesses: 2, silentForMs: STALLED_AFTER_MS - 1, readingsSayingTheSame: 9 }),
    null,
    "a menu or a save can silence the timeline for minutes",
  );
  assert.equal(
    livenessVerdict({ gameProcesses: 2, silentForMs: STALLED_AFTER_MS, readingsSayingTheSame: CONFIRMATION_READINGS }),
    `runtime_stalled:no_timeline_write_for_${String(Math.round(STALLED_AFTER_MS / 1000))}s`,
  );
});

test("a reading that measured nothing is not a verdict", () => {
  assert.equal(livenessVerdict({ gameProcesses: null, silentForMs: 0, readingsSayingTheSame: 3 }), null);
  assert.equal(livenessVerdict({ gameProcesses: 0, silentForMs: null, readingsSayingTheSame: 3 }), null);
});

test("a run root whose files went quiet sixteen minutes ago says so", () => {
  // MEASURED `multiplayer-loop-6a7277a4`: newest write 04:07, report written 04:23 after I killed a runner that had nothing
  // left to wait for.
  const root = mkdtempSync(join(tmpdir(), "liveness-"));
  try {
    mkdirSync(join(root, "trace"), { recursive: true });
    writeFileSync(join(root, "trace", "timeline.jsonl"), "{}\n");
    const writtenAt = 1_000_000;
    utimesSync(join(root, "trace", "timeline.jsonl"), writtenAt / 1000, writtenAt / 1000);
    const stale = readRunLiveness({ runRoot: root, nowMs: writtenAt + 16 * 60 * 1000 });
    assert.match(String(stale.verdict), /^runtime_stalled:no_write_for_\d+s$/u);
    const fresh = readRunLiveness({ runRoot: root, nowMs: writtenAt + 5_000 });
    assert.equal(fresh.verdict, "runtime_wrote_at_exit");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a run root with none of the files is not_measured, not alive", () => {
  const root = mkdtempSync(join(tmpdir(), "liveness-empty-"));
  try {
    assert.equal(readRunLiveness({ runRoot: root }).verdict, "not_measured");
    assert.equal(readRunLiveness({ runRoot: "" }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

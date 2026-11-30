import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { rejudgeStardewPairedRun } from "./rejudge-stardew-paired-run.mjs";

function runRoot({ reportReadings, checkpoint }) {
  const root = mkdtempSync(join(tmpdir(), "rejudge-readings-"));
  mkdirSync(join(root, "trace"), { recursive: true });
  writeFileSync(
    join(root, "trace", "paired-report.json"),
    JSON.stringify({ state: "passed", slices: [], readings: reportReadings }),
  );
  writeFileSync(join(root, "trace", "readings.partial.json"), JSON.stringify(checkpoint));
  return root;
}

test("a reading the checkpoint computed and the artifact dropped is named", () => {
  // paired-verify-62 exactly: both readings were on disk and neither reached the report.
  const root = runRoot({
    reportReadings: { executionTrace: { ok: true } },
    checkpoint: { atMs: 1, receipts: 2, hostMemory: { state: "measured" }, reclamation: { state: "unobserved" } },
  });
  const result = rejudgeStardewPairedRun(root);
  assert.equal(result.readings.state, "measured");
  assert.deepEqual(result.readings.missing, ["hostMemory", "reclamation"]);
});

test("an artifact that publishes every computed reading reports none missing", () => {
  const root = runRoot({
    reportReadings: { hostMemory: { state: "measured" }, executionTrace: { ok: true } },
    checkpoint: { atMs: 1, receipts: 2, hostMemory: { state: "measured" } },
  });
  assert.deepEqual(rejudgeStardewPairedRun(root).readings.missing, []);
});

test("a run with no checkpoint is not measured rather than clean", () => {
  const root = mkdtempSync(join(tmpdir(), "rejudge-readings-"));
  mkdirSync(join(root, "trace"), { recursive: true });
  writeFileSync(join(root, "trace", "paired-report.json"), JSON.stringify({ state: "passed", slices: [], readings: {} }));
  assert.equal(rejudgeStardewPairedRun(root).readings.state, "not_measured");
});

test("a day cannot claim it spoke her task while its delivery carries no turn", () => {
  // Every paired run 62-66 published exactly this: day two's fishing task marked spoken:true beside turns:[] produced:[],
  // and the day was then judged on a task she has no evidence of receiving.
  const root = mkdtempSync(join(tmpdir(), "rejudge-spoken-"));
  mkdirSync(join(root, "trace"), { recursive: true });
  const write = (days) =>
    writeFileSync(join(root, "trace", "paired-report.json"), JSON.stringify({ state: "failed", slices: [], days }));

  write([
    { dayOf: 1, taskId: "clear_and_plant_long_patch", taskSpoken: { spoken: true, delivery: { turns: [{ id: 1 }], produced: [] } } },
    { dayOf: 2, taskId: "a_fish_from_the_water", taskSpoken: { spoken: true, delivery: { turns: [], produced: [] } } },
  ]);
  const red = rejudgeStardewPairedRun(root).spokenClaims;
  assert.equal(red.claimed, 1);
  assert.deepEqual(
    red.unsupported.map((row) => row.dayOf),
    [2],
    "the day whose claim outran its evidence is the one named",
  );

  // After the fix, the same day carries the receipt or the bubbles it produced, so the claim is supported.
  write([
    { dayOf: 1, taskId: "clear_and_plant_long_patch", taskSpoken: { spoken: true, delivery: { turns: [], produced: [{ index: 0 }] } } },
    { dayOf: 2, taskId: "a_fish_from_the_water", taskSpoken: { spoken: false, reason: "armed_but_no_turn_arrived" } },
  ]);
  assert.equal(rejudgeStardewPairedRun(root).spokenClaims.claimed, 0);
});

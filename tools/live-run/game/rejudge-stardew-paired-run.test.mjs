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

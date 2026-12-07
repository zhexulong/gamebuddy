#!/usr/bin/env node
/**
 * Reads ONE finished live run and prints the parts the emotional-memory plan is judged on.
 *
 * Everything here is a reading of the run's own artifacts (`paired-report.json`, `loop-report.json`): the tacit slice's
 * six gates, the night boundary the probe cut its two windows on, the dreamer/reflection session rebuild, the memory
 * recall attribution, the memory ledger's retention census and the cache-read share. It prints counts, states and reason
 * codes — never a memory's text.
 *
 * Usage: node tools/read-emotional-memory-live-run.mjs <run-root>
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const runRoot = resolve(process.argv[2] ?? "");
if (!existsSync(runRoot)) {
  console.error(JSON.stringify({ state: "failed", reasonCode: "run_root_missing" }));
  process.exit(2);
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

const paired = readJson(join(runRoot, "trace", "paired-report.json"));
const loop = readJson(join(runRoot, "trace", "loop-report.json"));
const report = paired ?? loop;
if (report === null) {
  console.error(JSON.stringify({ state: "not_measured", reasonCode: "no_runner_report_under_trace" }));
  process.exit(2);
}

const tacit = Array.isArray(report.slices)
  ? (report.slices.find((entry) => entry.slice === "tacit_habit_action") ?? null)
  : null;
const ledger = report.memoryLedger ?? null;
const retention = ledger?.redLines?.memory_retention ?? ledger?.red_lines?.memory_retention ?? null;

console.log(
  JSON.stringify(
    {
      run: runRoot.split(/[\\/]/u).pop(),
      state: report.state,
      reasonCode: report.reasonCode ?? null,
      tacit:
        tacit === null
          ? "no_tacit_slice_in_this_run"
          : {
              state: tacit.state,
              reasonCode: tacit.reasonCode ?? null,
              gates: (tacit.reads?.gates ?? []).map((gate) => ({
                gate: gate.gate,
                state: gate.state,
                reason: gate.reason,
              })),
              dayBoundary: tacit.reads?.dayBoundary ?? null,
            },
      memoryRecall: report.memoryRecall ?? null,
      dreamerReflection: report.dreamerReflection
        ? {
            kind: report.dreamerReflection.kind,
            reflectionOutcome: report.dreamerReflection.reflectionOutcome,
            sessionRebuilt: report.dreamerReflection.previousPiSessionId !== report.dreamerReflection.nextPiSessionId,
          }
        : null,
      retention,
      cacheReadShare: report.memoryLedger?.values?.cache_read_share ?? null,
      rubric: report.rubric ?? null,
    },
    null,
    2,
  ),
);

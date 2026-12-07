#!/usr/bin/env node
/**
 * Reads ONE finished live run and prints the parts the emotional-memory plan is judged on.
 *
 * Everything here is a reading of the run's own artifacts (`paired-report.json`, `loop-report.json`): the tacit and
 * emotional slices' gates, the night boundary each probe cut its two windows on, the dreamer/reflection session rebuild,
 * the memory recall attribution, the memory ledger's retention census and the cache-read share. It prints counts,
 * states and reason codes — never a memory's text.
 *
 * Usage: node tools/read-emotional-memory-live-run.mjs <run-root>
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

function findLedgerEntry(collection, id) {
  if (Array.isArray(collection)) return collection.find((entry) => entry?.id === id) ?? null;
  if (collection !== null && typeof collection === "object") return collection[id] ?? null;
  return null;
}

function summarizeSlice(report, sliceId, absentMessage) {
  const entry = Array.isArray(report?.slices) ? (report.slices.find((s) => s?.slice === sliceId) ?? null) : null;
  if (entry === null) return absentMessage;
  return {
    state: entry.state ?? null,
    reasonCode: entry.reasonCode ?? null,
    gates: (entry.reads?.gates ?? []).map((gate) => ({
      gate: gate.gate,
      state: gate.state,
      reason: gate.reason ?? gate.reasonCode ?? null,
      detail: gate.detail ?? null,
    })),
    dayBoundary: entry.reads?.dayBoundary ?? null,
  };
}

/** Build the safe, content-free summary for one finished live run report. */
export function summarizeEmotionalMemoryLiveRun(report, runName) {
  const ledger = report?.memoryLedger ?? null;
  const retention =
    findLedgerEntry(ledger?.redLines, "memory_retention") ??
    findLedgerEntry(ledger?.red_lines, "memory_retention") ??
    null;
  const cacheRow = findLedgerEntry(ledger?.rows, "cache_read_share");
  const cacheRedLine = findLedgerEntry(ledger?.redLines, "cache_read");
  const memoriesPromotedRow = findLedgerEntry(ledger?.rows, "memories_promoted");
  const dreamRunsRow = findLedgerEntry(ledger?.rows, "dream_runs");

  return {
    run: runName,
    state: report?.state ?? null,
    reasonCode: report?.reasonCode ?? null,
    tacit: summarizeSlice(report, "tacit_habit_action", "no_tacit_slice_in_this_run"),
    emotional: summarizeSlice(report, "emotional_hook_action", "no_emotional_slice_in_this_run"),
    memoryRecall: report?.memoryRecall ?? null,
    dreamerReflection: report?.dreamerReflection
      ? {
          kind: report.dreamerReflection.kind,
          reflectionOutcome: report.dreamerReflection.reflectionOutcome,
          sessionRebuilt: report.dreamerReflection.previousPiSessionId !== report.dreamerReflection.nextPiSessionId,
        }
      : null,
    retention,
    cacheReadShare: cacheRow?.value ?? cacheRedLine?.share ?? ledger?.values?.cache_read_share ?? null,
    memoriesPromoted: memoriesPromotedRow?.value ?? null,
    dreamRuns: dreamRunsRow?.value ?? null,
    rubric: report?.rubric ?? null,
  };
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const runRoot = resolve(process.argv[2] ?? "");
  if (!existsSync(runRoot)) {
    console.error(JSON.stringify({ state: "failed", reasonCode: "run_root_missing" }));
    process.exit(2);
  }
  const paired = readJson(join(runRoot, "trace", "paired-report.json"));
  const loop = readJson(join(runRoot, "trace", "loop-report.json"));
  const report = paired ?? loop;
  if (report === null) {
    console.error(JSON.stringify({ state: "not_measured", reasonCode: "no_runner_report_under_trace" }));
    process.exit(2);
  }
  const runName = runRoot.split(/[\\/]/u).pop();
  console.log(JSON.stringify(summarizeEmotionalMemoryLiveRun(report, runName), null, 2));
}

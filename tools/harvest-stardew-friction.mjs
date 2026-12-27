#!/usr/bin/env node
/**
 * Harvest high-friction moments from a live run, including days that still passed.
 *
 * A day report only says whether the whole day succeeded. A refusal that the model recovered from (an exit ladder
 * mistaken for a descending one), a multi-durability rock that took several swings, an unpublished blocker, or a
 * body held by an event for hours all live in the run's timeline and session records, and the mine cases are the ones
 * that never reached the blind eval. This reader emits named, sanitized findings so those shapes can become scenarios.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  formatCandidateSummary,
  harvestReplayCandidatesFromRun,
  normalizeTimelineReceipt,
} from "./lib/replay-candidate-contract.mjs";

const EVENT_HOLD = /身体:\s*忙\s*·\s*持有:\s*event/gu;
const EVENT_UNPUBLISHED = /过场:\s*内容未发布/gu;

function* walkFiles(root, suffix, depth = 0) {
  if (depth > 8 || !existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* walkFiles(path, suffix, depth + 1);
    else if (entry.isFile() && entry.name.endsWith(suffix)) yield path;
  }
}

function receiptRows(timelinePath) {
  if (!existsSync(timelinePath)) return [];
  const rows = [];
  for (const line of readFileSync(timelinePath, "utf8").split(/\r?\n/u)) {
    if (line.trim().length === 0) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const receipt = normalizeTimelineReceipt(event);
    if (receipt !== null) rows.push(receipt);
  }
  return rows;
}

function add(map, key, factory, increment = 1) {
  const existing = map.get(key);
  if (existing !== undefined) existing.count += increment;
  else map.set(key, { ...factory(), count: increment });
}

export function harvestFrictionFromRun(runRoot) {
  const timelinePath = join(runRoot, "trace", "timeline.jsonl");
  const receipts = receiptRows(timelinePath);
  const findings = new Map();
  for (const receipt of receipts) {
    const actionId = String(receipt.actionId ?? "");
    const reasonCode = String(receipt.reasonCode ?? "");
    const detail = String(receipt.evidence?.detail ?? "");
    if (actionId === "exit_mine" && reasonCode === "mine_ladder_descends") {
      add(findings, `mine_ladder_direction|${actionId}|${reasonCode}`, () => ({
        category: "mine_ladder_direction",
        actionId,
        reasonCode,
        example: detail.slice(0, 180),
      }));
    }
    if (actionId === "break_rock" && reasonCode === "rock_source_damaged") {
      const durability = /durability_before=(\d+)/u.exec(detail)?.[1] ?? null;
      add(findings, `multi_durability_rock|${actionId}|${durability ?? "unknown"}`, () => ({
        category: "multi_durability_rock",
        actionId,
        reasonCode,
        durabilityBefore: durability,
        example: detail.slice(0, 180),
      }));
    }
    if (
      String(reasonCode).startsWith("no_reachable_approach") &&
      /clear_step=|blocker_target=unpublished:/u.test(detail)
    ) {
      add(findings, `unpublished_blocker|${actionId}|${detail.slice(0, 120)}`, () => ({
        category: "unpublished_blocker",
        actionId,
        reasonCode,
        example: detail.slice(0, 220),
      }));
    }
    if (String(reasonCode).includes("succeeded_before_its_postcondition")) {
      add(findings, `unfinished_step|${actionId}|${reasonCode}`, () => ({
        category: "unfinished_step",
        actionId,
        reasonCode,
        example: detail.slice(0, 180),
      }));
    }
  }
  let eventHolds = 0;
  let eventUnpublished = 0;
  const sessionFiles = [];
  for (const sessionPath of walkFiles(join(runRoot, "runtime-root"), ".jsonl")) {
    const text = readFileSync(sessionPath, "utf8");
    const holds = [...text.matchAll(EVENT_HOLD)].length;
    const unpublished = [...text.matchAll(EVENT_UNPUBLISHED)].length;
    if (holds > 0 || unpublished > 0) {
      sessionFiles.push({ file: basename(sessionPath), holds, unpublished });
      eventHolds += holds;
      eventUnpublished += unpublished;
    }
  }
  if (eventHolds > 0 || eventUnpublished > 0) {
    findings.set("event_body_hold|event|content_unpublished", {
      category: "event_body_hold",
      actionId: "event",
      reasonCode: "content_unpublished",
      count: Math.max(eventHolds, eventUnpublished),
      holds: eventHolds,
      unpublished: eventUnpublished,
      sessions: sessionFiles.slice(0, 8),
    });
  }
  const examined = receipts.length;
  const candidateScan = harvestReplayCandidatesFromRun(runRoot);
  return {
    run: basename(runRoot),
    examined,
    payloadFormats: candidateScan.payloadFormats,
    candidates: candidateScan.candidates,
    candidateCount: candidateScan.candidateCount,
    missingContextPatterns: candidateScan.missingContextPatterns,
    unreadableLines: candidateScan.unreadableLines,
    errors: candidateScan.errors,
    findings: [...findings.values()].sort(
      (left, right) => right.count - left.count || left.category.localeCompare(right.category),
    ),
  };
}

export function harvestFrictionFromRuns(runRoots) {
  const runs = runRoots.map((root) => harvestFrictionFromRun(root));
  const categories = new Map();
  for (const run of runs)
    for (const finding of run.findings) {
      const key = `${finding.category}|${finding.actionId}|${finding.reasonCode}`;
      const existing = categories.get(key);
      if (existing === undefined) categories.set(key, { ...finding, count: finding.count, runs: [run.run] });
      else {
        existing.count += finding.count;
        if (!existing.runs.includes(run.run)) existing.runs.push(run.run);
      }
    }
  return {
    examinedRuns: runs.length,
    runs,
    findings: [...categories.values()],
    candidates: runs.flatMap((run) => run.candidates),
  };
}

function defaultRunRoots() {
  const base = join(process.env.LOCALAPPDATA ?? process.env.APPDATA ?? "", "GameBuddy");
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("multiplayer-loop-"))
    .map((entry) => join(base, entry.name))
    .sort()
    .reverse()
    .slice(0, 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const explicit = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const roots = explicit.length > 0 ? explicit : defaultRunRoots();
  if (roots.length === 0) {
    console.log(JSON.stringify({ examinedRuns: 0, findings: [], reason: "no_live_run_found" }));
    process.exit(2);
  }
  const result = harvestFrictionFromRuns(roots);
  for (const finding of result.findings)
    console.log(
      `friction ${finding.category} · ${finding.actionId} · ${finding.reasonCode} × ${String(finding.count)}`,
    );
  if (process.argv.includes("--candidates"))
    for (const candidate of result.candidates) console.log(`replay-candidate ${formatCandidateSummary(candidate)}`);
  console.log(
    `friction harvest examined ${String(result.runs.reduce((sum, run) => sum + run.examined, 0))} receipt(s) in ${String(result.examinedRuns)} run(s) · findings ${String(result.findings.length)}`,
  );
  if (process.argv.includes("--candidates"))
    console.log(
      `friction harvest candidates ${String(result.candidates.length)} in ${String(result.examinedRuns)} run(s)`,
    );
  if (process.argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
}

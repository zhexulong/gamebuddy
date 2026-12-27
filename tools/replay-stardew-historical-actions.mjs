#!/usr/bin/env node
/**
 * Replay historical Stardew run timelines against the Host's current completion contract.
 *
 * Each run directory's `timeline.jsonl` is read for `execution_receipt` rows in both the `worldFactPayload` and
 * `payload` shapes. Every row is classified:
 *
 *   examined  every execution_receipt row read
 *   succeeded terminal state `succeeded`
 *   accepted  succeeded receipt accepted by `judgeStardewCompletionEvidence`
 *   unfinished succeeded receipt the Host contract explicitly classifies as a before-postcondition success
 *   refused   succeeded receipt refused by `judgeStardewCompletionEvidence` for any other reason
 *   rejected  terminal state `rejected`
 *   skipped   every other row (non-terminal progress, other terminal states, or a missing state)
 *
 * The counts keep two invariants: `examined = succeeded + rejected + skipped` and
 * `succeeded = accepted + unfinished + refused`. The CLI exits nonzero when any succeeded receipt is refused or no receipt row was
 * found, and prints the first refused receipt's run, line, action, reason, refusal and evidence detail.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import { loadCompletionContractJudge } from "./lib/live-action-completion-contract.mjs";
import { normalizeTimelineReceipt } from "./lib/replay-candidate-contract.mjs";
import { TERMINAL_EXECUTION_STATES } from "./terminal-execution-states.generated.mjs";

const TERMINAL_STATES = new Set(TERMINAL_EXECUTION_STATES);
const DETAIL_LIMIT = 512;

/** Every `execution_receipt` row of one run directory's `timeline.jsonl`, in file order. */
export function readTimelineExecutionReceipts(runDirectory) {
  const direct = join(runDirectory, "timeline.jsonl");
  const nested = join(runDirectory, "trace", "timeline.jsonl");
  const timeline = existsSync(direct) ? direct : existsSync(nested) ? nested : direct;
  if (!existsSync(timeline)) throw new Error(`timeline_absent:${timeline}`);
  const receipts = [];
  let line = 0;
  for (const text of readFileSync(timeline, "utf8").split(/\r?\n/u)) {
    line += 1;
    if (!text.includes("execution_receipt")) continue;
    let row;
    try {
      row = JSON.parse(text);
    } catch {
      continue;
    }
    if (row?.type !== "execution_receipt") continue;
    const receipt = normalizeTimelineReceipt(row);
    if (receipt === null) continue;
    receipts.push({
      run: basename(runDirectory),
      line,
      payload: receipt.payload,
      evidence: receipt.evidence,
      payloadFormat: receipt.payloadFormat,
    });
  }
  return receipts;
}

function verdictOf(judge, actionId, receipt) {
  const verdict = judge(actionId, receipt);
  if (verdict?.accepted === true) return { accepted: true, refusal: null };
  return {
    accepted: false,
    refusal: typeof verdict?.refusal === "string" ? verdict.refusal : "unknown",
  };
}

/** Classify every execution receipt in the given run directories and judge each succeeded one. */
export function replayHistoricalActions({ runDirectories, judge }) {
  if (!Array.isArray(runDirectories) || runDirectories.length === 0) throw new Error("run_directory_required");
  if (typeof judge !== "function") throw new Error("completion_contract_judge_unavailable");
  const counts = { examined: 0, succeeded: 0, accepted: 0, unfinished: 0, refused: 0, rejected: 0, skipped: 0 };
  const payloadFormats = { worldFactPayload: 0, payload: 0, unknown: 0 };
  const refused = [];
  for (const runDirectory of runDirectories) {
    for (const entry of readTimelineExecutionReceipts(runDirectory)) {
      counts.examined += 1;
      payloadFormats[entry.payloadFormat] += 1;
      const state = typeof entry.payload?.state === "string" ? entry.payload.state : "";
      if (!TERMINAL_STATES.has(state)) {
        counts.skipped += 1;
        continue;
      }
      if (state === "rejected") {
        counts.rejected += 1;
        continue;
      }
      if (state !== "succeeded") {
        counts.skipped += 1;
        continue;
      }
      counts.succeeded += 1;
      const actionId = typeof entry.payload.actionId === "string" ? entry.payload.actionId : "";
      const reasonCode = typeof entry.payload.reasonCode === "string" ? entry.payload.reasonCode : "";
      const receipt = { actionId, state, reasonCode, evidence: entry.evidence };
      const verdict = verdictOf(judge, actionId, receipt);
      if (verdict.accepted) {
        counts.accepted += 1;
        continue;
      }
      if (verdict.refusal.startsWith("before_its_postcondition:")) {
        counts.unfinished += 1;
        continue;
      }
      counts.refused += 1;
      refused.push({
        run: entry.run,
        line: entry.line,
        actionId,
        reasonCode,
        refusal: verdict.refusal,
        detail: typeof entry.evidence?.detail === "string" ? entry.evidence.detail : null,
      });
    }
  }
  return { counts, payloadFormats, refused, ok: counts.refused === 0 && counts.examined > 0 };
}

export function formatSummary(counts) {
  return (
    `examined ${counts.examined} · succeeded ${counts.succeeded} · accepted ${counts.accepted} · ` +
    `unfinished ${counts.unfinished} · refused ${counts.refused} · rejected ${counts.rejected} · skipped ${counts.skipped}`
  );
}

export function formatPayloadFormats(payloadFormats) {
  return (
    `payloadFormats worldFactPayload ${payloadFormats.worldFactPayload} · ` +
    `payload ${payloadFormats.payload} · unknown ${payloadFormats.unknown}`
  );
}

export function formatFirstRefused(first) {
  const detail =
    first.detail === null
      ? "(absent)"
      : first.detail.length <= DETAIL_LIMIT
        ? first.detail
        : `${first.detail.slice(0, DETAIL_LIMIT)}…`;
  return (
    `first refused: run=${first.run} line=${first.line} actionId=${first.actionId} ` +
    `reasonCode=${first.reasonCode} refusal=${first.refusal} detail=${detail}`
  );
}

async function main(argv) {
  const runDirectories = argv.map((argument) => resolve(argument));
  if (runDirectories.length === 0) {
    process.stderr.write("usage: node tools/replay-stardew-historical-actions.mjs <run-directory>...\n");
    process.exitCode = 1;
    return;
  }
  for (const runDirectory of runDirectories) {
    if (!existsSync(runDirectory)) {
      process.stderr.write(`no run directory at ${runDirectory}\n`);
      process.exitCode = 1;
      return;
    }
  }
  let judge;
  try {
    judge = await loadCompletionContractJudge();
  } catch (error) {
    process.stderr.write(
      `completion contract judge unavailable: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  let result;
  try {
    result = replayHistoricalActions({ runDirectories, judge });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${formatSummary(result.counts)}\n`);
  process.stdout.write(`${formatPayloadFormats(result.payloadFormats)}\n`);
  if (result.counts.examined === 0) {
    process.stderr.write(`no execution_receipt row found under ${runDirectories.join(", ")}\n`);
    process.exitCode = 1;
    return;
  }
  if (result.refused.length > 0) {
    process.stdout.write(`${formatFirstRefused(result.refused[0])}\n`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = 0;
}

if (import.meta.main) await main(process.argv.slice(2));

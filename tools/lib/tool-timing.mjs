/**
 * How the Agent spent its turn, read once for both topologies.
 *
 * These readers live here because the paired run had none of them: `readToolTiming`, its `calls <= frames` invariant and
 * the per-category cost were local to the single-player A/B runner, so the two topologies could not be compared on the
 * numbers a reader actually quotes (tool cadence, dispatch volume, per-category latency). The file they read is the same
 * Pi session record in both, so the reader is one function here and the VOCABULARY is the caller's - each topology names
 * its own tool categories, which is the only difference between them.
 */
import { readFileSync } from "node:fs";

import { summarizeHostToolFrictionFromEntries } from "./host-tool-friction.mjs";
import { sessionEntries } from "./session-jsonl.mjs";

export const TOOL_TIMING_LONGEST_LIMIT = 10;
export const TOOL_TIMING_INVARIANT_VIOLATED = "TOOL_TIMING_INVARIANT_VIOLATED";
export const TOOL_TIMING_CATEGORIES = Object.freeze([
  "delegate",
  "plan_shape",
  "plan_work",
  "program_status",
  "flat_dispatch",
]);

export function emptyCategoryTiming() {
  return Object.freeze({ calls: 0, sumMs: 0, medianMs: null, maxMs: null });
}

export function summarizeCategoryTiming(durations) {
  if (durations.length === 0) return emptyCategoryTiming();
  const sorted = [...durations].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return Object.freeze({
    calls: durations.length,
    sumMs: durations.reduce((total, ms) => total + ms, 0),
    medianMs: sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2),
    maxMs: durations.reduce((maximum, ms) => Math.max(maximum, ms), 0),
  });
}

/**
 * The two counts that describe the same executions, checked against each other.
 *
 * `byCategory.flat_dispatch.calls` counts per-action tool calls in the Pi session record; `executionTrace.flat` counts
 * the request frames the runner actually sent over the bridge. A flat dispatch IS a frame, so the tool-call count can
 * never exceed the frames: a run claiming more dispatches than it sent is reporting work it did not do. Measured
 * 2026-10-22 (run `g143closed`): `executionTrace.flat: 0`, no per-action tool mounted, `flat_dispatch.calls: 45` - the
 * session record read was a PREVIOUS run's, and an auditor concluded from 45 that the flat surface was still mounted.
 * That over-count is what this invariant forbids by name.
 *
 * The other direction is a real fact, not a defect: the runner dispatches a few frames of its own (covenant seeds,
 * probes), so frames can exceed tool calls. Those are published as `framesWithoutToolCall` rather than folded into a
 * category or silently tolerated - an unequal pair a reader can see is worth more than an equality nobody measured.
 */
export function toolTimingInvariant({ calls, frames }) {
  if (!(Number.isInteger(calls) && Number.isInteger(frames))) {
    return Object.freeze({
      checked: false,
      ok: null,
      calls: calls ?? null,
      frames: frames ?? null,
      framesWithoutToolCall: null,
    });
  }
  return Object.freeze({
    checked: true,
    ok: calls <= frames,
    equal: calls === frames,
    calls,
    frames,
    framesWithoutToolCall: Math.max(0, frames - calls),
  });
}

/**
 * How many status reads the session record published, or `null` when that read published none.
 *
 * `null` is not `0`: an unbound session record is a population nobody measured, and a run that genuinely never polled is
 * the good outcome this account exists to reward. `planCalls` present but without the key IS `0` - a measured session
 * that made none of those calls.
 */
export function planPollCount(toolTiming) {
  const calls = toolTiming?.planCalls;
  if (calls === null || calls === undefined) return null;
  return calls.stardew_action_program_status ?? 0;
}

/**
 * The timing account for one session record.
 *
 * `categories` and `categoryOf` are the caller's: the single-player surface and the paired one mount different tools, so
 * a category list kept here would be one topology's vocabulary imposed on the other. `planToolNames` is read for the
 * per-tool counts the cost account divides.
 */
export function readToolTiming(
  sessionJsonlPath,
  {
    executionTraceFlat,
    unboundReason = "no_session_record",
    categories,
    categoryOf,
    planToolNames,
    ledger = null,
  } = {},
) {
  const frames = Number.isInteger(executionTraceFlat) ? executionTraceFlat : null;
  // ONE shape for "no timing published": `byCategory` and `longest` are null, not empty categories, because an empty
  // category reads as a measured zero and a zero is a number a reader quotes. `reason` is the only thing to read.
  const noTiming = (reason, record, invariant = toolTimingInvariant({ calls: null, frames })) =>
    Object.freeze({
      observed: false,
      reason,
      record,
      byCategory: null,
      longest: null,
      modelTurns: null,
      planCalls: null,
      toolBatches: null,
      invariant,
    });
  if (typeof sessionJsonlPath !== "string" || sessionJsonlPath.length === 0) return noTiming(unboundReason, null);
  // WHICH record the counts came from, by file name: the lie was a record from another run, and no count can show
  // that on its own. A reader comparing the run's launch with this stamp can see the record is not this run's.
  const record = sessionJsonlPath.split(/[\\/]/u).pop() ?? null;
  let raw;
  try {
    raw = readFileSync(sessionJsonlPath, "utf8");
  } catch {
    return noTiming("session_not_readable", record);
  }
  // THE PLAN TOOL SET HAS ONE CONTRACT, SET OR LIST: the single-player caller holds a Set and the paired caller holds the declared list
  // it was given, so a reader that demanded `.has` crashed the paired run at its own report step (`planNames.has is not a function`,
  // measured 2026-11-27, `multiplayer-loop-1e89f4f3`) - after the day had already been measured. Normalising here is what makes one
  // parameter shape work for both callers instead of two spellings of the same field.
  const planNames =
    planToolNames instanceof Set ? planToolNames : new Set(Array.isArray(planToolNames) ? planToolNames : []);
  const pending = new Map();
  const durationsByCategory = new Map();
  // The run's model round trips and the plan tools it spent them on: the cost account's numerator. Counted here because
  // this loop already reads every message in the record, and a second reader of the same file is a second spelling.
  let modelTurns = 0;
  let turnsWithToolCalls = 0;
  let totalToolCalls = 0;
  let multiToolTurns = 0;
  let maxBatch = 0;
  const planCalls = {};
  const entries = sessionEntries(raw);
  for (const entry of entries) {
    if (entry?.type !== "message") continue;
    const atMs = Date.parse(entry.timestamp);
    if (!Number.isFinite(atMs)) continue;
    const message = entry.message;
    if (message?.role === "assistant") {
      modelTurns += 1;
      let callsInTurn = 0;
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part?.type !== "toolCall") continue;
        callsInTurn += 1;
        if (planNames.has(part.name)) planCalls[part.name] = (planCalls[part.name] ?? 0) + 1;
        pending.set(part.id, { category: categoryOf?.(part.name), startedAtMs: atMs });
        ledger?.record("tool.start", { tool: part.name ?? null, category: categoryOf?.(part.name) });
      }
      if (callsInTurn > 0) {
        turnsWithToolCalls += 1;
        totalToolCalls += callsInTurn;
        if (callsInTurn >= 2) multiToolTurns += 1;
        if (callsInTurn > maxBatch) maxBatch = callsInTurn;
      }
      continue;
    }
    if (message?.role !== "toolResult") continue;
    const call = pending.get(message.toolCallId);
    if (call === undefined) continue;
    pending.delete(message.toolCallId);
    ledger?.record("tool.settled", { tool: call.category });
    if (call.category === undefined) continue;
    const durationMs = atMs - call.startedAtMs;
    if (durationMs < 0) continue;
    const durations = durationsByCategory.get(call.category) ?? [];
    durations.push(durationMs);
    durationsByCategory.set(call.category, durations);
  }
  const byCategory = {};
  const longest = [];
  for (const category of categories ?? []) {
    const durations = durationsByCategory.get(category) ?? [];
    byCategory[category] = summarizeCategoryTiming(durations);
    for (const ms of durations) longest.push({ category, ms });
  }
  // Bounded on purpose: a run with hundreds of calls must not turn its result into a call log. The head of the list
  // is the whole question (which owner the tail belongs to); the aggregate carries everything else.
  longest.sort((left, right) => right.ms - left.ms);
  const invariant = toolTimingInvariant({ calls: byCategory.flat_dispatch?.calls ?? null, frames });
  // WITHHELD, not published-with-a-warning: a count that disagrees with the frames this run sent is not this run's
  // measurement, so the timings are dropped and only the measured disagreement is published. Measured 2026-10-22:
  // two runs with different launch times both carried one foreign record's `calls=45, sumMs=47189` under a red
  // invariant, and the numbers were quoted as each run's own latency anyway. A caveat gets quoted with the number;
  // an absent number cannot be.
  if (invariant.ok === false) return noTiming("tool_timing_invariant_violated", record, invariant);
  return Object.freeze({
    observed: true,
    reason: null,
    record,
    byCategory: Object.freeze(byCategory),
    longest: Object.freeze(longest.slice(0, TOOL_TIMING_LONGEST_LIMIT)),
    // The model turns this record holds, and the plan tools it called by name: the two populations the run cost account
    // divides. `null` when the record could not be bound - never `0`, which is a measured run that made no call.
    modelTurns,
    planCalls: Object.freeze(planCalls),
    toolBatches: Object.freeze({
      turnsWithToolCalls,
      totalToolCalls,
      multiToolTurns,
      maxBatch,
      meanBatch: turnsWithToolCalls > 0 ? Number((totalToolCalls / turnsWithToolCalls).toFixed(2)) : null,
    }),
    hostFriction: summarizeHostToolFrictionFromEntries(entries),
    invariant,
  });
}

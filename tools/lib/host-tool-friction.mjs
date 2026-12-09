/**
 * Shared Host/tool-layer friction telemetry over a Pi session JSONL record.
 *
 * Mod `receipts` alone miss every failure that stops inside the Host tool layer:
 * compiler refusals (`planStatus: "refused"`), partial plan drops (`settled_partial_with_dropped_steps`),
 * discovery tools returning `count: 0`, tool refusals (`observation_selection_*`), and identical retries across turns.
 * Both single-player A/B and multiplayer paired live runs read the same Pi session JSONL format, so this module gives
 * both topologies one shared accounting and feeds `toHostSystemFindingEvents()` into `summarizeSystemFindings`.
 */
import { existsSync, readFileSync } from "node:fs";

import { sessionEntries, toolResultPayload } from "./session-jsonl.mjs";
import { leadingJson } from "./turn-waste.mjs";

const MAX_LISTED_ITEMS = 50;

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${key}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function parseToolPayload(toolResult) {
  if (toolResult?.details && typeof toolResult.details === "object") return toolResult.details;
  if (Array.isArray(toolResult?.content)) {
    const fromContent = toolResultPayload(toolResult);
    if (fromContent !== null) return fromContent;
    const rawText = toolResult.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("");
    return leadingJson(rawText);
  }
  return typeof toolResult?.content === "string" ? leadingJson(toolResult.content) : null;
}

/** Normalize one entry of a plan's `dropped[]` array into a stable grouping key without hardcoding action names. */
function normalizeDroppedReason(entry) {
  const stripped = String(entry ?? "").replace(/^n\d+:/u, "");
  if (stripped.startsWith("plan_script_unknown_argument:")) {
    const allowedIdx = stripped.indexOf(":allowed:");
    return allowedIdx > 0 ? stripped.slice(0, allowedIdx) : stripped;
  }
  const parts = stripped.split(":");
  if (parts.length >= 2 && parts[0].startsWith("plan_script_")) {
    return parts[0] === "plan_script_orphaned_by_a_refused_predecessor" ? parts[0] : `${parts[0]}:${parts[1]}`;
  }
  return parts[0] || "unknown_drop";
}

function emptyTelemetry({ state, reason, examinedTurns = 0, examinedToolCalls = 0 }) {
  return Object.freeze({
    state,
    reason,
    examinedTurns,
    examinedToolCalls,
    planWork: Object.freeze({
      calls: 0,
      accepted: 0,
      partialWithDrops: 0,
      refused: 0,
      droppedSteps: 0,
      refusalReasonCounts: Object.freeze({}),
      droppedReasonCounts: Object.freeze({}),
      emptyReadCollections: Object.freeze({}),
    }),
    discovery: Object.freeze({
      calls: 0,
      zeroMatchCount: 0,
      zeroMatchQueries: Object.freeze([]),
    }),
    toolRefusals: Object.freeze({
      count: 0,
      reasonCounts: Object.freeze({}),
    }),
    repeatedCalls: Object.freeze({
      count: 0,
      items: Object.freeze([]),
    }),
    events: Object.freeze([]),
  });
}

function isPlanEnvelope(payload) {
  return (
    payload !== null &&
    (typeof payload.planStatus === "string" ||
      typeof payload.droppedCount === "number" ||
      Array.isArray(payload.dropped))
  );
}

function isSearchZeroMatch(payload) {
  if (payload === null || typeof payload.query !== "string") return false;
  if (typeof payload.count === "number" && payload.count === 0) return true;
  return payload.status === "none" || payload.status === "no_match";
}

function toolRefusalReason(result, payload) {
  if (result?.isError === true) {
    return typeof payload?.reasonCode === "string" ? payload.reasonCode : "tool_call_error";
  }
  const code = typeof payload?.reasonCode === "string" ? payload.reasonCode : "";
  const refusedCode = code.startsWith("observation_selection_") || code.startsWith("bridge_capability_not_ready");
  if (refusedCode || payload?.status === "refused" || payload?.accepted === false) {
    return code || "tool_refused_unspecified";
  }
  return null;
}

function isSuccessfulStateChange(payload) {
  if (payload === null) return false;
  if (payload.planStatus === "compiled" && (payload.droppedCount ?? 0) === 0 && (payload.acceptedStepsCount ?? 0) > 0) {
    return true;
  }
  return payload.state === "succeeded" || payload.status === "succeeded";
}

function recordPlanRefusal(acc, part, payload) {
  acc.planRefused += 1;
  const code = typeof payload.reasonCode === "string" ? payload.reasonCode : "plan_refused_unspecified";
  acc.refusalReasonCounts[code] = (acc.refusalReasonCounts[code] ?? 0) + 1;
  for (const collection of payload.snapshotReads?.emptyReadings ?? []) {
    if (typeof collection === "string")
      acc.emptyReadCollections[collection] = (acc.emptyReadCollections[collection] ?? 0) + 1;
  }
  const cols = payload.snapshotReads?.collections;
  const evidence = Array.isArray(cols) && cols.length > 0 ? `snapshotReads=${cols.join(",")}` : undefined;
  acc.events.push({ action: part.name, args: part.arguments ?? null, state: "rejected", reasonCode: code, evidence });
  return code;
}

function recordPlanPartial(acc, part, droppedList, droppedTotal) {
  acc.planPartialWithDrops += 1;
  acc.droppedSteps += droppedTotal;
  const seenDropForCall = new Set();
  for (const entry of droppedList) {
    const key = normalizeDroppedReason(entry);
    acc.droppedReasonCounts[key] = (acc.droppedReasonCounts[key] ?? 0) + 1;
    if (seenDropForCall.has(key)) continue;
    seenDropForCall.add(key);
    acc.events.push({
      action: part.name,
      args: part.arguments ?? null,
      state: "rejected",
      reasonCode: key,
      evidence: String(entry),
    });
  }
  return droppedList.length > 0 ? normalizeDroppedReason(droppedList[0]) : "plan_partial_drop";
}

function recordPlanOutcome(acc, part, payload) {
  acc.planCalls += 1;
  if (payload.planStatus === "refused") return recordPlanRefusal(acc, part, payload);
  const droppedList = Array.isArray(payload.dropped) ? payload.dropped : [];
  const droppedTotal = typeof payload.droppedCount === "number" ? payload.droppedCount : droppedList.length;
  if (droppedTotal > 0 || payload.planStatus === "partial")
    return recordPlanPartial(acc, part, droppedList, droppedTotal);
  if (payload.accepted === true || payload.planStatus === "compiled") {
    acc.planAccepted += 1;
    acc.events.push({ action: part.name, args: part.arguments ?? null, state: "accepted", reasonCode: null });
  }
  return null;
}

function recordDiscoveryOutcome(acc, part, payload) {
  acc.discoveryCalls += 1;
  if (!isSearchZeroMatch(payload)) {
    acc.events.push({ action: part.name, args: part.arguments ?? null, state: "accepted", reasonCode: null });
    return null;
  }
  const reasonCode = `host_discovery_zero_match:${part.name}`;
  acc.zeroMatchQueries.push({
    tool: part.name,
    query: payload.query,
    match: typeof payload.match === "string" ? payload.match : (payload.status ?? "zero"),
  });
  acc.events.push({
    action: part.name,
    args: part.arguments ?? null,
    state: "rejected",
    reasonCode,
    evidence: `query=${payload.query}`,
  });
  return reasonCode;
}

function processToolCall(acc, part, result, failedSignatures) {
  const payload = parseToolPayload(result);
  if (isSuccessfulStateChange(payload)) failedSignatures.clear();

  let failureReason = isPlanEnvelope(payload) ? recordPlanOutcome(acc, part, payload) : null;
  if (payload !== null && typeof payload.query === "string") {
    failureReason = recordDiscoveryOutcome(acc, part, payload) ?? failureReason;
  }
  if (!isPlanEnvelope(payload)) {
    const refusal = toolRefusalReason(result, payload);
    if (refusal !== null) {
      acc.toolRefusalCount += 1;
      acc.toolRefusalReasonCounts[refusal] = (acc.toolRefusalReasonCounts[refusal] ?? 0) + 1;
      failureReason = failureReason ?? refusal;
      acc.events.push({ action: part.name, args: part.arguments ?? null, state: "rejected", reasonCode: refusal });
    }
  }
  if (failureReason === null) return;
  const signature = `${part.name}:${canonical(part.arguments ?? {})}`;
  const prevCount = failedSignatures.get(signature) ?? 0;
  if (prevCount >= 1) acc.repeatedItems.push({ tool: part.name, reasonCode: failureReason, attempt: prevCount + 1 });
  failedSignatures.set(signature, prevCount + 1);
}

function createAccumulator() {
  return {
    planCalls: 0,
    planAccepted: 0,
    planPartialWithDrops: 0,
    planRefused: 0,
    droppedSteps: 0,
    refusalReasonCounts: {},
    droppedReasonCounts: {},
    emptyReadCollections: {},
    discoveryCalls: 0,
    zeroMatchQueries: [],
    toolRefusalCount: 0,
    toolRefusalReasonCounts: {},
    repeatedItems: [],
    events: [],
  };
}

function readFrictionFromEntries(entries) {
  const messages = entries.filter((entry) => entry?.type === "message").map((entry) => entry.message);
  const assistantMessages = messages.filter((message) => message?.role === "assistant");
  if (assistantMessages.length === 0) {
    return emptyTelemetry({ state: "not_measured", reason: "session_has_no_assistant_messages" });
  }

  const resultsById = new Map();
  for (const message of messages) {
    if (message?.role === "toolResult" && typeof message.toolCallId === "string") {
      resultsById.set(message.toolCallId, message);
    }
  }

  const acc = createAccumulator();
  let examinedToolCalls = 0;
  const failedSignatures = new Map();

  for (const message of assistantMessages) {
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part?.type !== "toolCall" || typeof part.name !== "string") continue;
      examinedToolCalls += 1;
      const result = resultsById.get(part.id);
      if (result !== undefined) processToolCall(acc, part, result, failedSignatures);
    }
  }

  return Object.freeze({
    state: "measured",
    reason: null,
    examinedTurns: assistantMessages.length,
    examinedToolCalls,
    planWork: Object.freeze({
      calls: acc.planCalls,
      accepted: acc.planAccepted,
      partialWithDrops: acc.planPartialWithDrops,
      refused: acc.planRefused,
      droppedSteps: acc.droppedSteps,
      refusalReasonCounts: Object.freeze(acc.refusalReasonCounts),
      droppedReasonCounts: Object.freeze(acc.droppedReasonCounts),
      emptyReadCollections: Object.freeze(acc.emptyReadCollections),
    }),
    discovery: Object.freeze({
      calls: acc.discoveryCalls,
      zeroMatchCount: acc.zeroMatchQueries.length,
      zeroMatchQueries: Object.freeze(acc.zeroMatchQueries.slice(0, MAX_LISTED_ITEMS)),
    }),
    toolRefusals: Object.freeze({
      count: acc.toolRefusalCount,
      reasonCounts: Object.freeze(acc.toolRefusalReasonCounts),
    }),
    repeatedCalls: Object.freeze({
      count: acc.repeatedItems.length,
      items: Object.freeze(acc.repeatedItems.slice(0, MAX_LISTED_ITEMS)),
    }),
    events: Object.freeze(acc.events),
  });
}

/**
 * Summarize Host/tool-layer friction from a Pi session JSONL file or parsed session entries.
 * Distinguishes `not_measured` (missing/unreadable/no assistant turns) from genuine zero friction.
 */
export function summarizeHostToolFriction(sessionJsonlPath, { unboundReason = "no_session_record" } = {}) {
  if (typeof sessionJsonlPath !== "string" || sessionJsonlPath.trim().length === 0) {
    return emptyTelemetry({ state: "not_measured", reason: unboundReason });
  }
  if (!existsSync(sessionJsonlPath)) {
    return emptyTelemetry({ state: "not_measured", reason: `session_file_missing:${unboundReason}` });
  }
  let raw = "";
  try {
    raw = readFileSync(sessionJsonlPath, "utf8");
  } catch (error) {
    return emptyTelemetry({
      state: "not_measured",
      reason: `session_unreadable:${error instanceof Error ? error.message : String(error)}`,
    });
  }
  return readFrictionFromEntries(sessionEntries(raw));
}

export function summarizeHostToolFrictionFromEntries(entries) {
  return readFrictionFromEntries(Array.isArray(entries) ? entries : []);
}

export function toHostSystemFindingEvents(friction) {
  if (friction?.state !== "measured" || !Array.isArray(friction.events)) return [];
  return friction.events;
}

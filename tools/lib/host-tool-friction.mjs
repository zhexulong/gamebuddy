/**
 * Shared Host/tool-layer friction telemetry over a Pi session JSONL record.
 *
 * Mod `receipts` alone miss every failure that stops inside the Host tool layer:
 * compiler refusals (`planStatus: "refused"`), submissions the Mod itself rejected (`accepted: false`, which
 * `planStatus` never contradicts), partial plan drops (`settled_partial_with_dropped_steps`),
 * discovery tools returning `count: 0`, tool refusals (`observation_selection_*`), a call Pi's own schema refused
 * before `execute` ran, and identical retries across turns.
 * Both single-player A/B and multiplayer paired live runs read the same Pi session JSONL format, so this module gives
 * both topologies one shared accounting and feeds `toHostSystemFindingEvents()` into `summarizeSystemFindings`.
 */
import { existsSync, readFileSync } from "node:fs";

import { sessionEntries, toolResultPayload } from "./session-jsonl.mjs";
import { leadingJson } from "./turn-waste.mjs";

const MAX_LISTED_ITEMS = 50;
const MAX_ERROR_MESSAGE_CHARS = 200;
const NO_ACTION_OBSERVATION_SUFFIXES = [
  "_observe",
  "_look_up",
  "_read_scene",
  "_find_destination",
  "_plan_shape",
  "_inspect_world_map",
];
const NO_ACTION_STRETCH_MIN_CALLS = 4;
const NO_ACTION_STRETCH_MIN_ELAPSED_MS = 15_000;
const NO_ACTION_STRETCH_MIN_DUPLICATES = 2;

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

/**
 * The reason code one entry of a plan's `dropped[]` array carries.
 *
 * MEASURED over the 42 live-run roots in this checkout: the compiler has published two shapes. The older one is a
 * string (`n05:plan_script_tile_sown_twice:seedTargets:52,32:sown_by=n01`); 143 session files carry the newer one, an
 * object (`{call, actionId, reasonCode, missingArguments}`). Read through `String(entry)`, every object became the same
 * `[object Object]` key - 1401 drops in one reading - so the `droppedReasons` ranking named the reader's own `toString`
 * instead of what the model got wrong.
 */
function droppedCode(entry) {
  if (entry !== null && typeof entry === "object") {
    const code = entry.reasonCode ?? entry.code ?? entry.reason;
    return typeof code === "string" && code.length > 0 ? code : "unknown_drop";
  }
  return String(entry ?? "");
}

/** Normalize one entry of a plan's `dropped[]` array into a stable grouping key without hardcoding action names. */
function normalizeDroppedReason(entry) {
  const stripped = droppedCode(entry).replace(/^n\d+:/u, "");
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

function emptyNoActionExploration() {
  return Object.freeze({ stretches: 0, totalCalls: 0, maxCalls: 0, maxElapsedMs: 0, items: Object.freeze([]) });
}

function emptyWaitingObservation() {
  return Object.freeze({ stretches: 0, totalCalls: 0, maxCalls: 0, maxElapsedMs: 0, items: Object.freeze([]) });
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
    turnErrors: Object.freeze({
      count: 0,
      reasonCounts: Object.freeze({}),
      items: Object.freeze([]),
    }),
    noActionExploration: emptyNoActionExploration(),
    waitingObservation: emptyWaitingObservation(),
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

/**
 * A tool result that lists the interactions a query matched.
 *
 * MEASURED over the 42 live-run roots in this checkout: `stardew_search_interactions` answered 2,394 times with
 * `{actions: []}` in `details`, and never with the `query`/`count` pair this reader used to require. So the discovery
 * reading was a FALSE ZERO - `calls: 0` beside 2,394 real searches, of which every single one matched nothing - which is
 * the one zero a reader must never print. The listing is recognised by the array it publishes, and the query comes from
 * the CALL's own arguments, because that is where the Host puts it.
 */
function isDiscoveryAnswer(payload) {
  return payload !== null && (Array.isArray(payload.actions) || typeof payload.query === "string");
}

function isZeroMatch(payload) {
  if (typeof payload?.count === "number") return payload.count === 0;
  if (Array.isArray(payload?.actions)) return payload.actions.length === 0;
  return payload?.status === "none" || payload?.status === "no_match";
}

function discoveryQuery(part, payload) {
  for (const candidate of [part?.arguments?.query, payload?.query]) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return null;
}

/**
 * The code a tool call the HARNESS refused carries, kept as one exported spelling because the gate sorts families by it.
 *
 * <p>
 * Not `tool_call_error`: no tool ran. Pi validates a call's arguments against the tool's own closed `parameters` inside
 * `prepareToolCall` and throws before `execute` (`validateToolArguments` in the bundled
 * `@earendil-works/pi-coding-agent`), so the result is the harness's text rather than a tool's answer or a tool's crash.
 * </p>
 */
export const TOOL_ARGUMENTS_REJECTED_BY_SCHEMA = "tool_arguments_rejected_by_schema";

/** The text a `toolResult` carries, whichever of the two shapes the producer wrote it in. */
function resultText(result) {
  if (Array.isArray(result?.content)) {
    return result.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("");
  }
  return typeof result?.content === "string" ? result.content : "";
}

/**
 * Whether a `toolResult` is Pi's schema report on the call's arguments, i.e. the harness refused it before any tool ran.
 *
 * <p>
 * BOTH ANCHORS COME FROM THE HARNESS'S OWN TEMPLATE, never from a list of tool names: `Validation failed for tool
 * "<name>":`, one `  - <path>: <message>` row per violation, a blank line, then `Received arguments:` and the call's
 * arguments. Nothing a tool can answer with carries both - a thrown tool hands back `error.message` alone and a tool
 * that answers an error without a code hands back its own sentence - so the two anchors are what tell the three
 * failures apart.
 * </p>
 *
 * <p>
 * MEASURED 2026-12-11 on `multiplayer-loop-cf23f2ae` (`stardew_observe`): a model wrote `limit` INSIDE a `select` item
 * (`{select:[{limit:64, x:{...}, y:{...}}]}`) instead of at the top of the call, and got
 * `select.0.limit: schema is false · select.0: must not have additional properties` - a report about the shape of the
 * JSON, which the reading then called `tool_call_error`, i.e. blamed the tool for a call the tool never saw.
 * </p>
 */
function isSchemaRejection(result) {
  const text = resultText(result);
  return /^Validation failed for tool "[^"]*":\n/u.test(text) && text.includes("\n\nReceived arguments:\n");
}

/**
 * Which of the three failures one tool result is, read from the SHAPE the harness returned rather than from its tool.
 *
 * <p>
 * A typed refusal of the tool's own (`reasonCode`) keeps that code; the harness's schema report is the arguments being
 * refused before `execute`; everything else that answered `isError: true` is the tool itself failing - Pi hands back
 * the message of an exception it threw, and a tool that answered an error with a bare text and no code of its own
 * lands here too, because the artefact cannot tell that arm from a throw.
 * </p>
 */
function toolRefusalReason(result, payload) {
  if (result?.isError === true) {
    if (typeof payload?.reasonCode === "string") return payload.reasonCode;
    if (isSchemaRejection(result)) return TOOL_ARGUMENTS_REJECTED_BY_SCHEMA;
    return "tool_call_error";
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

/**
 * The codes one refused plan submission names: the compiler's `reasonCode`, or the Mod's own submission diagnostics.
 *
 * MEASURED over the 678 session records in this checkout (7,511 plan answers): the two refusals a plan can meet are told
 * apart by WHERE the reason sits. A compile refusal carries `reasonCode` (`plan_script_empty_no_builder_call`); a SUBMIT
 * refusal carries `verification.diagnostics[]` instead - one row per rule the plan broke, each with the Mod's own `code`
 * (`plan_action_not_composable_ahead:sleep:world_lifecycle`) - and no `reasonCode` at all. Reading only the second field
 * named every submit refusal `plan_refused_unspecified` and told a reader nothing about which rule it broke.
 *
 * The rows are the producer's own (`planRefusalAnswer`): it already drops rows that carry no code and cuts the list at a
 * bound with the population beside it. Deduped per submission, because the number beside a code counts REFUSED
 * SUBMISSIONS - the same population `refused` counts - and one submission can name the same rule twice.
 */
function planRefusalCodes(payload) {
  if (typeof payload.reasonCode === "string" && payload.reasonCode.length > 0) return [payload.reasonCode];
  const diagnostics = Array.isArray(payload.verification?.diagnostics) ? payload.verification.diagnostics : [];
  const codes = diagnostics
    .map((row) => (row !== null && typeof row === "object" ? row.code : null))
    .filter((code) => typeof code === "string" && code.length > 0);
  if (codes.length > 0) return [...new Set(codes)];
  // `verificationAbsent` is the answer the Mod's reason never reached this side, and it says so with the code it did send.
  if (typeof payload.verificationAbsent === "string" && payload.verificationAbsent.length > 0)
    return [payload.verificationAbsent];
  return ["plan_refused_unspecified"];
}

function recordPlanRefusal(acc, part, payload) {
  acc.planRefused += 1;
  const codes = planRefusalCodes(payload);
  for (const code of codes) acc.refusalReasonCounts[code] = (acc.refusalReasonCounts[code] ?? 0) + 1;
  for (const collection of payload.snapshotReads?.emptyReadings ?? []) {
    if (typeof collection === "string")
      acc.emptyReadCollections[collection] = (acc.emptyReadCollections[collection] ?? 0) + 1;
  }
  const cols = payload.snapshotReads?.collections ?? payload.readCounts;
  const evidence = Array.isArray(cols) && cols.length > 0 ? `snapshotReads=${cols.join(",")}` : undefined;
  for (const code of codes)
    acc.events.push({ action: part.name, args: part.arguments ?? null, state: "rejected", reasonCode: code, evidence });
  return codes[0];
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
      evidence: droppedCode(entry),
    });
  }
  return droppedList.length > 0 ? normalizeDroppedReason(droppedList[0]) : "plan_partial_drop";
}

function recordPlanOutcome(acc, part, payload) {
  acc.planCalls += 1;
  // THE VERDICT DECIDES FIRST, because `planStatus` answers a DIFFERENT question and the producer says so itself (`THE
  // STATE OF THE COMPILE, beside the Mod's code for the submission`): it says whether every call she wrote became a step,
  // never whether the Mod took the program. MEASURED on run `2a38ff31`: five answers were
  // `{accepted: false, submitted: "rejected", planStatus: "compiled"}` - compiled, then refused at submit - and every one
  // was counted ACCEPTED, so the run reported 9 refusals where it had 14 and `plan_action_not_composable_ahead` appeared in
  // the same two spellings skew the whole checkout: over its 678 session records, 97 answers are that
  // shape, and 118 more (`accepted: false` with no `planStatus`) were counted as neither accepted nor refused - the one
  // zero a refusal reading must never print.
  if (payload.accepted === false || payload.submitted === "rejected" || payload.planStatus === "refused")
    return recordPlanRefusal(acc, part, payload);
  const droppedList = Array.isArray(payload.dropped) ? payload.dropped : [];
  const droppedTotal = typeof payload.droppedCount === "number" ? payload.droppedCount : droppedList.length;
  if (droppedTotal > 0 || payload.planStatus === "partial")
    return recordPlanPartial(acc, part, droppedList, droppedTotal);
  // `accepted === true`, or - for a payload that publishes no verdict at all - a plan that was BUILT. The fallback is a
  // last resort, never a verdict: everything above has already taken every plan the payload called rejected, so a
  // `compiled` reaching this line carries no `accepted` field to disagree with it. Measured over the 678 session records
  // above, every one of the 7,511 plan answers publishes `accepted`; keeping the fallback is what stops a payload without
  // one from landing in NONE of the three counts, which is the silence this reader exists to end.
  if (payload.accepted === true || payload.planStatus === "compiled") {
    acc.planAccepted += 1;
    acc.events.push({ action: part.name, args: part.arguments ?? null, state: "accepted", reasonCode: null });
  }
  return null;
}

function recordDiscoveryOutcome(acc, part, payload) {
  acc.discoveryCalls += 1;
  if (!isZeroMatch(payload)) {
    acc.events.push({ action: part.name, args: part.arguments ?? null, state: "accepted", reasonCode: null });
    return null;
  }
  const query = discoveryQuery(part, payload);
  const reasonCode = `host_discovery_zero_match:${part.name}`;
  acc.zeroMatchQueries.push({
    tool: part.name,
    query,
    match: typeof payload.match === "string" ? payload.match : (payload.status ?? "zero"),
  });
  acc.events.push({
    action: part.name,
    args: part.arguments ?? null,
    state: "rejected",
    reasonCode,
    evidence: `query=${query ?? "(no query)"}`,
  });
  return reasonCode;
}

function finishNoActionStretch(acc) {
  const stretch = acc.noAction.current;
  if (stretch === null) return;
  acc.noAction.current = null;
  const elapsedMs =
    stretch.startedAtMs !== null && stretch.lastAtMs !== null
      ? Math.max(0, stretch.lastAtMs - stretch.startedAtMs)
      : null;
  const qualifies =
    stretch.calls >= NO_ACTION_STRETCH_MIN_CALLS &&
    (stretch.duplicates >= NO_ACTION_STRETCH_MIN_DUPLICATES ||
      stretch.rejected > 0 ||
      (elapsedMs !== null && elapsedMs >= NO_ACTION_STRETCH_MIN_ELAPSED_MS));
  if (!qualifies) return;
  const quietWait =
    stretch.rejected === 0 && stretch.duplicates === 0 && (stretch.timeAdvanced || stretch.revisionAdvanced);
  const target = quietWait ? acc.waiting : acc.noAction;
  target.stretches += 1;
  target.totalCalls += stretch.calls;
  target.maxCalls = Math.max(target.maxCalls, stretch.calls);
  if (elapsedMs !== null) target.maxElapsedMs = Math.max(target.maxElapsedMs, elapsedMs);
  if (target.items.length < MAX_LISTED_ITEMS)
    target.items.push({
      tools: stretch.tools,
      calls: stretch.calls,
      elapsedMs,
      rejected: stretch.rejected,
      duplicates: stretch.duplicates,
      ...(quietWait ? { clockAdvanced: true } : {}),
    });
}

function readWorldProgress(result, payload) {
  const texts = [];
  if (typeof payload?.snapshotJson === "string") texts.push(payload.snapshotJson);
  const text = resultText(result);
  if (typeof text === "string" && text.length > 0) texts.push(text);
  let timeMinutes = null;
  let revision = null;
  for (const source of texts) {
    const timeField = /"timeOfDay"\s*:\s*(\d+)/u.exec(source);
    if (timeField) {
      const raw = Number(timeField[1]);
      if (Number.isFinite(raw) && raw >= 0 && raw < 2400) timeMinutes = Math.floor(raw / 100) * 60 + (raw % 100);
    } else {
      const clock = /\b([01]?\d|2[0-3]):([0-5]\d)\b/u.exec(source);
      if (clock) timeMinutes = Number(clock[1]) * 60 + Number(clock[2]);
    }
    const revisionMatch = /"(?:snapshotRevision|revision)"\s*:\s*(\d+)/u.exec(source);
    if (revisionMatch) revision = Number(revisionMatch[1]);
  }
  const sourceRevision =
    payload?.answer?.source?.snapshotRevision ?? payload?.source?.snapshotRevision ?? payload?.snapshotRevision;
  if (typeof sourceRevision === "number") revision = sourceRevision;
  return { timeMinutes, revision };
}

function isObservationOnlyTool(name) {
  return typeof name === "string" && NO_ACTION_OBSERVATION_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

function recordNoActionCall(acc, part, result, payload, timestamp) {
  if (!isObservationOnlyTool(part.name)) {
    finishNoActionStretch(acc);
    return;
  }
  const atMs = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
  let stretch = acc.noAction.current;
  if (stretch === null) {
    stretch = {
      tools: [],
      calls: 0,
      elapsedMs: null,
      rejected: 0,
      duplicates: 0,
      signatures: new Set(),
      startedAtMs: null,
      lastAtMs: null,
      firstTimeMinutes: null,
      timeAdvanced: false,
      firstRevision: null,
      revisionAdvanced: false,
    };
    acc.noAction.current = stretch;
  }
  stretch.calls += 1;
  if (!stretch.tools.includes(part.name)) stretch.tools.push(part.name);
  if (Number.isFinite(atMs)) {
    if (stretch.startedAtMs === null) stretch.startedAtMs = atMs;
    stretch.lastAtMs = atMs;
  }
  const progress = readWorldProgress(result, payload);
  if (progress.timeMinutes !== null) {
    if (stretch.firstTimeMinutes === null) stretch.firstTimeMinutes = progress.timeMinutes;
    else if (progress.timeMinutes !== stretch.firstTimeMinutes) stretch.timeAdvanced = true;
  }
  if (progress.revision !== null) {
    if (stretch.firstRevision === null) stretch.firstRevision = progress.revision;
    else if (progress.revision !== stretch.firstRevision) stretch.revisionAdvanced = true;
  }
  const signature = `${part.name}:${canonical(part.arguments ?? {})}`;
  if (stretch.signatures.has(signature)) stretch.duplicates += 1;
  else stretch.signatures.add(signature);
  if (result?.isError === true || (result !== undefined && toolRefusalReason(result, payload) !== null))
    stretch.rejected += 1;
}

function processToolCall(acc, part, result, failedSignatures, timestamp) {
  const payload = parseToolPayload(result);
  recordNoActionCall(acc, part, result, payload, timestamp);
  if (isSuccessfulStateChange(payload)) failedSignatures.clear();

  let failureReason = isPlanEnvelope(payload) ? recordPlanOutcome(acc, part, payload) : null;
  if (isDiscoveryAnswer(payload)) {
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
    turnErrorCount: 0,
    turnErrorReasonCounts: {},
    turnErrorItems: [],
    repeatedItems: [],
    noAction: { current: null, stretches: 0, totalCalls: 0, maxCalls: 0, maxElapsedMs: 0, items: [] },
    waiting: { stretches: 0, totalCalls: 0, maxCalls: 0, maxElapsedMs: 0, items: [] },
    events: [],
  };
}
function readFrictionFromEntries(entries) {
  const messages = entries.filter((entry) => entry?.type === "message").map((entry) => entry.message);
  const assistantMessages = messages.filter((message) => message?.role === "assistant");
  const timestampByMessage = new Map();
  for (const entry of entries) {
    if (entry?.type === "message" && entry.message)
      timestampByMessage.set(entry.message, entry.timestamp ?? entry.message.timestamp ?? null);
  }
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

  // A TURN THAT DIED IS FRICTION, AND IT WAS INVISIBLE HERE. Measured 2026-12-10: `action_policy_catalogue_not_installed` ended the
  // assistant turn 11 times in `337333d7`, 15 in `36a999cc`, 16 in `a5a59ddf` and 26 in `86d47ab2` - no tool call, no tool result, no
  // refusal, minutes of the game day spent - and this reading reported zero because it only looked at `toolCall` parts. An error the
  // runtime writes down is a reading about the run, so it is counted beside the refusals and reaches `systemFindings` the same way.
  for (const message of assistantMessages) {
    if (message?.stopReason !== "error") continue;
    acc.turnErrorCount += 1;
    const raw = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
    const code = /^[a-z][a-z0-9_]*$/u.test(raw) ? raw : "unclassified";
    acc.turnErrorReasonCounts[code] = (acc.turnErrorReasonCounts[code] ?? 0) + 1;
    if (acc.turnErrorItems.length < MAX_LISTED_ITEMS)
      acc.turnErrorItems.push({ code, message: raw.slice(0, MAX_ERROR_MESSAGE_CHARS) });
    acc.events.push({ action: null, args: null, state: "rejected", reasonCode: `host_turn_error:${code}` });
  }

  for (const message of assistantMessages) {
    const timestamp = timestampByMessage.get(message) ?? null;
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part?.type !== "toolCall" || typeof part.name !== "string") continue;
      examinedToolCalls += 1;
      const result = resultsById.get(part.id);
      if (result !== undefined) processToolCall(acc, part, result, failedSignatures, timestamp);
      else recordNoActionCall(acc, part, undefined, null, timestamp);
    }
  }
  finishNoActionStretch(acc);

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
    turnErrors: Object.freeze({
      count: acc.turnErrorCount,
      reasonCounts: Object.freeze(acc.turnErrorReasonCounts),
      items: Object.freeze(acc.turnErrorItems),
    }),
    noActionExploration: Object.freeze({
      stretches: acc.noAction.stretches,
      totalCalls: acc.noAction.totalCalls,
      maxCalls: acc.noAction.maxCalls,
      maxElapsedMs: acc.noAction.maxElapsedMs,
      items: Object.freeze(acc.noAction.items.slice(0, MAX_LISTED_ITEMS)),
    }),
    waitingObservation: Object.freeze({
      stretches: acc.waiting.stretches,
      totalCalls: acc.waiting.totalCalls,
      maxCalls: acc.waiting.maxCalls,
      maxElapsedMs: acc.waiting.maxElapsedMs,
      items: Object.freeze(acc.waiting.items.slice(0, MAX_LISTED_ITEMS)),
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
/**
 * Several session readings as one, for the callers whose subject is a RUN (or a directory of runs) rather than a record.
 *
 * <p>
 * A run writes one session record per surface session and per restart, so the friction of a run is the union of the
 * readings of its records - and every consumer that wants that union must build it the same way, or the live-run gate
 * and the offline miner disagree about a run neither of them changed. `state` is `measured` when at least one record was:
 * the caller prints how many records went unmeasured rather than letting their absence dilute the count.
 * </p>
 *
 * <p>
 * `events` is empty by construction: the rejection stream is per-record (it is what `summarizeSystemFindings` folds) and
 * grows with the run in a way an aggregate must not.
 * </p>
 */
export function unionHostToolFriction(readings) {
  const list = Array.isArray(readings) ? readings.filter((reading) => reading !== null && reading !== undefined) : [];
  const measured = list.filter((reading) => reading.state === "measured");
  if (measured.length === 0) {
    const reasons = [...new Set(list.map((reading) => String(reading?.reason ?? "no_reading")))];
    return emptyTelemetry({
      state: "not_measured",
      reason: list.length === 0 ? "no_reading_handed_in" : reasons.join(" · "),
    });
  }
  const totals = {
    examinedTurns: 0,
    examinedToolCalls: 0,
    planCalls: 0,
    planAccepted: 0,
    planPartialWithDrops: 0,
    planRefused: 0,
    droppedSteps: 0,
    discoveryCalls: 0,
    toolRefusalCount: 0,
    repeatedCount: 0,
    turnErrorCount: 0,
  };
  const refusalReasonCounts = {};
  const droppedReasonCounts = {};
  const emptyReadCollections = {};
  const toolRefusalReasonCounts = {};
  const zeroMatchQueries = [];
  const repeatedItems = [];
  const turnErrorReasonCounts = {};
  const turnErrorItems = [];
  const noActionItems = [];
  let noActionStretches = 0;
  let noActionTotalCalls = 0;
  let noActionMaxCalls = 0;
  let noActionMaxElapsedMs = 0;
  let waitingItems = [];
  let waitingStretches = 0;
  let waitingTotalCalls = 0;
  let waitingMaxCalls = 0;
  let waitingMaxElapsedMs = 0;
  for (const reading of measured) {
    totals.examinedTurns += reading.examinedTurns;
    totals.examinedToolCalls += reading.examinedToolCalls;
    totals.planCalls += reading.planWork.calls;
    totals.planAccepted += reading.planWork.accepted;
    totals.planPartialWithDrops += reading.planWork.partialWithDrops;
    totals.planRefused += reading.planWork.refused;
    totals.droppedSteps += reading.planWork.droppedSteps;
    totals.discoveryCalls += reading.discovery.calls;
    totals.toolRefusalCount += reading.toolRefusals.count;
    totals.repeatedCount += reading.repeatedCalls.count;
    totals.turnErrorCount += reading.turnErrors?.count ?? 0;
    for (const [code, count] of Object.entries(reading.planWork.refusalReasonCounts))
      refusalReasonCounts[code] = (refusalReasonCounts[code] ?? 0) + count;
    for (const [code, count] of Object.entries(reading.planWork.droppedReasonCounts))
      droppedReasonCounts[code] = (droppedReasonCounts[code] ?? 0) + count;
    for (const [code, count] of Object.entries(reading.planWork.emptyReadCollections))
      emptyReadCollections[code] = (emptyReadCollections[code] ?? 0) + count;
    for (const [code, count] of Object.entries(reading.toolRefusals.reasonCounts))
      toolRefusalReasonCounts[code] = (toolRefusalReasonCounts[code] ?? 0) + count;
    zeroMatchQueries.push(...reading.discovery.zeroMatchQueries);
    repeatedItems.push(...reading.repeatedCalls.items);
    for (const [code, count] of Object.entries(reading.turnErrors?.reasonCounts ?? {}))
      turnErrorReasonCounts[code] = (turnErrorReasonCounts[code] ?? 0) + count;
    turnErrorItems.push(...(reading.turnErrors?.items ?? []));
    const noAction = reading.noActionExploration ?? emptyNoActionExploration();
    noActionStretches += noAction.stretches ?? 0;
    noActionTotalCalls += noAction.totalCalls ?? 0;
    noActionMaxCalls = Math.max(noActionMaxCalls, noAction.maxCalls ?? 0);
    noActionMaxElapsedMs = Math.max(noActionMaxElapsedMs, noAction.maxElapsedMs ?? 0);
    noActionItems.push(...(noAction.items ?? []));
    const waiting = reading.waitingObservation ?? emptyWaitingObservation();
    waitingStretches += waiting.stretches ?? 0;
    waitingTotalCalls += waiting.totalCalls ?? 0;
    waitingMaxCalls = Math.max(waitingMaxCalls, waiting.maxCalls ?? 0);
    waitingMaxElapsedMs = Math.max(waitingMaxElapsedMs, waiting.maxElapsedMs ?? 0);
    waitingItems.push(...(waiting.items ?? []));
  }
  return Object.freeze({
    state: "measured",
    reason: null,
    examinedTurns: totals.examinedTurns,
    examinedToolCalls: totals.examinedToolCalls,
    planWork: Object.freeze({
      calls: totals.planCalls,
      accepted: totals.planAccepted,
      partialWithDrops: totals.planPartialWithDrops,
      refused: totals.planRefused,
      droppedSteps: totals.droppedSteps,
      refusalReasonCounts: Object.freeze(refusalReasonCounts),
      droppedReasonCounts: Object.freeze(droppedReasonCounts),
      emptyReadCollections: Object.freeze(emptyReadCollections),
    }),
    discovery: Object.freeze({
      calls: totals.discoveryCalls,
      zeroMatchCount: zeroMatchQueries.length,
      zeroMatchQueries: Object.freeze(zeroMatchQueries.slice(0, MAX_LISTED_ITEMS)),
    }),
    toolRefusals: Object.freeze({
      count: totals.toolRefusalCount,
      reasonCounts: Object.freeze(toolRefusalReasonCounts),
    }),
    repeatedCalls: Object.freeze({
      count: totals.repeatedCount,
      items: Object.freeze(repeatedItems.slice(0, MAX_LISTED_ITEMS)),
    }),
    turnErrors: Object.freeze({
      count: totals.turnErrorCount,
      reasonCounts: Object.freeze(turnErrorReasonCounts),
      items: Object.freeze(turnErrorItems.slice(0, MAX_LISTED_ITEMS)),
    }),
    noActionExploration: Object.freeze({
      stretches: noActionStretches,
      totalCalls: noActionTotalCalls,
      maxCalls: noActionMaxCalls,
      maxElapsedMs: noActionMaxElapsedMs,
      items: Object.freeze(noActionItems.slice(0, MAX_LISTED_ITEMS)),
    }),
    waitingObservation: Object.freeze({
      stretches: waitingStretches,
      totalCalls: waitingTotalCalls,
      maxCalls: waitingMaxCalls,
      maxElapsedMs: waitingMaxElapsedMs,
      items: Object.freeze(waitingItems.slice(0, MAX_LISTED_ITEMS)),
    }),
    events: Object.freeze([]),
  });
}

/**
 * The most frequent reason codes of one count map, highest first, as `{code, count}` pairs.
 *
 * One implementation because the gate and the miner both rank the same maps: two spellings of "Top N of a reason map"
 * drift the moment one of them stops breaking ties the same way.
 */
export function rankReasonCodes(counts, limit = 10) {
  return Object.freeze(
    Object.entries(counts ?? {})
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, limit)
      .map(([code, count]) => Object.freeze({ code, count })),
  );
}

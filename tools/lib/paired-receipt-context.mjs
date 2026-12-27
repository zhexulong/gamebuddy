import { appendFileSync } from "node:fs";
import { TERMINAL_EXECUTION_STATES } from "../terminal-execution-states.generated.mjs";

const TERMINAL_STATES = new Set(TERMINAL_EXECUTION_STATES);
const NON_FAILURE_TERMINAL_STATES = new Set(["succeeded", "partially_succeeded"]);
const IDENTITY_FIELDS = Object.freeze(["executionId", "requestId", "revision"]);

function knownText(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function knownScalar(value) {
  if (typeof value === "string") return value.length === 0 ? null : value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return null;
}

function textOrNull(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function integerFrom(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^-?\d+$/u.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function tileFrom(value) {
  if (typeof value === "string") return knownText(value);
  if (value && typeof value === "object" && Number.isFinite(value.x) && Number.isFinite(value.y))
    return `${String(value.x)},${String(value.y)}`;
  return null;
}

function detailTokens(detail) {
  const tokens = Object.create(null);
  if (typeof detail !== "string") return tokens;
  for (const segment of detail.split(";")) {
    const eq = segment.indexOf("=");
    if (eq <= 0) continue;
    const key = segment.slice(0, eq).trim();
    if (!key || tokens[key] !== undefined) continue;
    tokens[key] = segment.slice(eq + 1).trim();
  }
  return tokens;
}

function payloadDetail(payload, fallbackDetail) {
  if (typeof payload?.evidence?.detail === "string" && payload.evidence.detail.length > 0)
    return payload.evidence.detail;
  if (typeof payload?.evidence === "string" && payload.evidence.length > 0) return payload.evidence;
  if (typeof fallbackDetail === "string" && fallbackDetail.length > 0) return fallbackDetail;
  return null;
}

/**
 * Add structured receipt context from fields the producer already carries. Unknown context is omitted, never invented.
 */
export function enrichPairedReceiptPayload(payload, { snapshot = null, fallbackDetail = null } = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const tokens = detailTokens(payloadDetail(payload, fallbackDetail));
  const enriched = { ...payload };

  const existingTile = tileFrom(payload.tile);
  if (existingTile !== null) enriched.tile = existingTile;
  else {
    const target = knownText(tokens.target);
    const tile =
      knownText(tokens.tile) ??
      (target !== null && /^\d+,\d+$/u.test(target) ? target : null) ??
      knownText(tokens.named_tile);
    if (tile !== null) enriched.tile = tile;
  }

  const existingItem = knownText(textOrNull(payload.itemId) ?? textOrNull(payload.item_id));
  if (existingItem !== null) enriched.itemId = existingItem;
  else {
    const itemId = knownText(tokens.expected_item) ?? knownText(tokens.item) ?? knownText(tokens.held);
    if (itemId !== null) enriched.itemId = itemId;
  }

  const existingSlot = integerFrom(payload.slot);
  if (existingSlot !== null) enriched.slot = existingSlot;
  else if (payload.slot === undefined || payload.slot === null || payload.slot === "") {
    const slot = integerFrom(tokens.slot);
    if (slot !== null) enriched.slot = slot;
  }

  const existingSlotItem = knownText(textOrNull(payload.slotItem) ?? textOrNull(payload.slot_item));
  if (existingSlotItem !== null) enriched.slotItem = existingSlotItem;
  else {
    const slotItem = knownText(tokens.slot_item);
    if (slotItem !== null) enriched.slotItem = slotItem;
  }

  const existingLocation = knownText(textOrNull(payload.location));
  if (existingLocation !== null) enriched.location = existingLocation;
  else {
    const location = knownText(tokens.location) ?? knownText(snapshot?.location);
    if (location !== null) enriched.location = location;
  }

  const existingGameTime = knownScalar(payload.gameTime) ?? knownScalar(payload.game_time);
  if (existingGameTime !== null) enriched.gameTime = existingGameTime;
  else {
    const gameTime = knownScalar(snapshot?.timeOfDay) ?? knownScalar(snapshot?.gameTime);
    if (gameTime !== null) enriched.gameTime = gameTime;
  }

  return enriched;
}

/**
 * True when a derived `program_status` failed node repeats a terminal execution already recorded as a native receipt.
 */
export function isDuplicateProgramStatusReceipt(payload, recordedReceipts) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  if (payload.state !== "failed") return false;
  const actionId = knownText(payload.actionId);
  const reasonCode = knownText(payload.reasonCode);
  const executionId = knownText(textOrNull(payload.executionId));
  const requestId = knownText(textOrNull(payload.requestId));
  for (const entry of Array.isArray(recordedReceipts) ? recordedReceipts : []) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.type !== undefined && entry.type !== "execution_receipt") continue;
    if (entry.source === "program_status" || entry.payload?.source === "program_status") continue;
    const body = entry.payload && typeof entry.payload === "object" ? entry.payload : entry;
    const state = knownText(body.state ?? entry.state);
    if (state === null || !TERMINAL_STATES.has(state) || NON_FAILURE_TERMINAL_STATES.has(state)) continue;
    const otherExecutionId = knownText(textOrNull(body.executionId ?? entry.executionId));
    const otherRequestId = knownText(textOrNull(body.requestId ?? entry.requestId));
    if (executionId !== null && otherExecutionId !== null && executionId !== otherExecutionId) continue;
    if (requestId !== null && otherRequestId !== null && requestId !== otherRequestId) continue;
    if (executionId !== null && otherExecutionId === executionId) return true;
    if (requestId !== null && otherRequestId === requestId) return true;
    if (actionId === null || reasonCode === null) continue;
    const otherAction = knownText(body.actionId ?? entry.actionId);
    const otherReason = knownText(body.reasonCode ?? entry.reasonCode);
    if (otherAction === actionId && otherReason === reasonCode) return true;
  }
  return false;
}

/**
 * Enrich an `execution_receipt` timeline row, preserve derived identity fields, and suppress a duplicate derived
 * `program_status` failure. Returns `null` when the row must not be written.
 */
export function preparePairedReceiptTimelineRecord(record, { snapshot = null, recordedReceipts = [] } = {}) {
  if (!record || typeof record !== "object" || record.type !== "execution_receipt") return record;
  const payloadKey = record.payload !== undefined && record.payload !== null ? "payload" : "worldFactPayload";
  const rawPayload = record[payloadKey];
  const fallbackDetail = typeof record.evidence?.detail === "string" ? record.evidence.detail : null;
  let payload = enrichPairedReceiptPayload(rawPayload, { snapshot, fallbackDetail });
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const identity = {};
    for (const key of IDENTITY_FIELDS) {
      if (payload[key] !== undefined && payload[key] !== null) continue;
      const value = record[key];
      if (value !== undefined && value !== null && value !== "") identity[key] = value;
    }
    if (Object.keys(identity).length > 0) payload = { ...payload, ...identity };
  }
  const source = knownText(record.source) ?? knownText(rawPayload?.source);
  if (source === "program_status" && isDuplicateProgramStatusReceipt(payload, recordedReceipts)) return null;
  return { ...record, [payloadKey]: payload };
}

/**
 * Stateful timeline writer for the paired runner: remembers the latest snapshot row, enriches receipts, drops
 * duplicate derived `program_status` failures, counts UTF-8 bytes, and appends JSONL lines.
 */
export function createPairedTimelineWriter(timelinePath, receipts, onBytes, write = appendFileSync) {
  let latestSnapshot = null;
  return (record) => {
    if (record.type === "snapshot") latestSnapshot = record.payload ?? null;
    const prepared = preparePairedReceiptTimelineRecord(record, {
      snapshot: latestSnapshot,
      recordedReceipts: receipts.slice(0, -1),
    });
    if (prepared === null) return;
    const line = `${JSON.stringify(prepared)}\n`;
    onBytes(Buffer.byteLength(line, "utf8"));
    write(timelinePath, line);
  };
}

/**
 * ONE MOD RECEIPT, NORMALISED, so a judgement reads fields instead of narration.
 *
 * <p>
 * The Mod publishes a receipt per settled action, and two different readers want it in the same shape: the paired runner
 * folds each one into its receipt list as it arrives, and the judgements that count receipts (`tacit-habit-action.mjs`'s
 * closure and negative-control gates among them) match them by the typed address they carry. The shape therefore lives here,
 * once, in the layer both sides sit above.
 * </p>
 *
 * <p>
 * IT IS A PROJECTION, NOT A JUDGEMENT: `state` is carried verbatim (`chest_empty` is a settled refusal, not a failure),
 * `targetTile` is read through the producer's own `receiptTargetTile` (evicted first, then the evidence detail), and the
 * receipt's clock comes from the observation it was published with. Nothing here decides anything.
 * </p>
 */
import { parseReceiptEvidence } from "../../lib/multiday-baseline.mjs";
import { nodeReceiptsFromProgramOutcomes } from "../../lib/paired-companion-scenarios.mjs";
import { gameClockMsFromInGameTime, receiptTargetTile } from "../../lib/stardew-player-probe-driver.mjs";

const SETTLED_PROGRAM_NODE_STATES = new Set([
  "succeeded",
  "partially_succeeded",
  "failed",
  "cancelled",
  "rejected",
  "abandoned",
  "recovery_required",
]);

/** Synchronises settled Body Program node outcomes from `programStatus` into the paired runner's receipt ledger. */
export function createProgramReceiptSync({
  getClient,
  receipts,
  timeline,
  onProgress = null,
  startedAtMs = 0,
  now = () => Date.now(),
  readClockHhmm = () => null,
  minIntervalMs = 4_000,
}) {
  const seenKeys = new Set();
  let lastSyncAtMs = -Infinity;
  let inFlight = null;

  const runSync = async (force, hhmmOverride) => {
    const client = typeof getClient === "function" ? getClient() : null;
    if (typeof client?.programStatus !== "function") return 0;
    const timestamp = now();
    if (!force && timestamp - lastSyncAtMs < minIntervalMs) return 0;
    lastSyncAtMs = timestamp;
    let recent;
    try {
      recent = await client.programStatus({});
    } catch {
      return 0;
    }
    const snapshots = new Map();
    for (const candidate of [
      ...(Array.isArray(recent?.programs) ? recent.programs : []),
      ...(recent?.snapshot ? [recent.snapshot] : []),
    ]) {
      if (typeof candidate?.programId === "string" && candidate.programId.length > 0) {
        snapshots.set(candidate.programId, candidate);
      }
    }
    if (snapshots.size === 0) return 0;
    const projected = nodeReceiptsFromProgramOutcomes([...snapshots.values()]);
    const knownRequestIds = new Set(
      receipts.map((entry) => entry?.requestId).filter((id) => typeof id === "string" && id.length > 0),
    );
    const clockHhmm = hhmmOverride ?? readClockHhmm();
    const formattedClock = clockHhmm === null || clockHhmm === undefined ? null : String(clockHhmm).padStart(4, "0");
    let added = 0;
    for (const row of projected) {
      if (!SETTLED_PROGRAM_NODE_STATES.has(row.state)) continue;
      if (seenKeys.has(row.key)) continue;
      seenKeys.add(row.key);
      if (row.requestId && knownRequestIds.has(row.requestId)) continue;
      if (row.requestId) knownRequestIds.add(row.requestId);
      const atMs = now() - startedAtMs;
      const payload = Object.freeze({
        ...row,
        ...(formattedClock === null ? {} : { observation: Object.freeze({ inGameTime: formattedClock }) }),
      });
      const normalized = normalizeReceipt(payload, { atMs, requester: "companion" });
      receipts.push(normalized);
      timeline?.({
        atMs,
        tGameMs: normalized.tGameMs,
        type: "execution_receipt",
        requester: "companion",
        source: "program_status",
        payload,
      });
      added += 1;
    }
    if (added > 0) onProgress?.();
    return added;
  };

  return Object.freeze({
    async sync(arg = false) {
      const options = typeof arg === "boolean" ? { force: arg } : (arg ?? {});
      if (inFlight !== null) return inFlight;
      inFlight = runSync(options.force === true, options.hhmm ?? null).finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  });
}

/** Normalise one Mod receipt so a judgement reads fields, never narration. */
export function normalizeReceipt(payload, { atMs, requester = "companion" } = {}) {
  return Object.freeze({
    requester,
    actionId: typeof payload?.actionId === "string" ? payload.actionId : null,
    requestId: payload?.requestId ?? null,
    executionId: payload?.executionId ?? null,
    state: payload?.state ?? "unknown",
    reasonCode: payload?.reasonCode ?? null,
    revision: Number.isSafeInteger(payload?.revision) ? payload.revision : null,
    evidence: payload?.evidence ?? null,
    evicted: Array.isArray(payload?.evicted) ? payload.evicted : [],
    targetTile: receiptTargetTile(payload, { parseEvidence: parseReceiptEvidence }),
    tGameMs: gameClockMsFromInGameTime(payload?.observation?.inGameTime),
    atMs,
  });
}

/** Tally sorted execution counts by actionId for report summaries. */
export function summarizeReceiptActions(receipts) {
  return Object.freeze(
    Object.fromEntries(
      [
        ...(receipts ?? [])
          .map((receipt) => receipt?.actionId)
          .filter((actionId) => typeof actionId === "string")
          .reduce((tally, actionId) => tally.set(actionId, (tally.get(actionId) ?? 0) + 1), new Map()),
      ].sort(([left], [right]) => left.localeCompare(right)),
    ),
  );
}

/** Minute-of-day carried by a normalized receipt (`gameTime`/`timeOfDay` or `tGameMs`). */
export function receiptMinute(receipt) {
  const hhmm = receipt?.gameTime ?? receipt?.timeOfDay;
  if (Number.isFinite(hhmm)) {
    const digits = Math.trunc(hhmm);
    const hour = Math.floor(digits / 100);
    const minute = digits % 100;
    if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) return hour * 60 + minute;
  }
  const gameMs = receipt?.tGameMs;
  return Number.isFinite(gameMs) ? Math.floor(gameMs / 60_000) : null;
}

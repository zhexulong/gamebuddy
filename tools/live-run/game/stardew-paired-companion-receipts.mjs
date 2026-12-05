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
import { gameClockMsFromInGameTime, receiptTargetTile } from "../../lib/stardew-player-probe-driver.mjs";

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

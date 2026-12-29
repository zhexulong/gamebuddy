import { isDeepStrictEqual } from "node:util";

import type { ExecutionReceipt, ExecutionState } from "./extensions/stardew/bridge/protocol.js";

const TERMINAL_STATES = new Set<ExecutionState>([
  "succeeded",
  "partially_succeeded",
  "failed",
  "cancelled",
  "expired",
  "invalidated",
  "rejected",
  "uncertain",
]);
const PROGRESS_STATES = new Set<ExecutionState>(["accepted", "running", "meaningful_progress", "blocked"]);

/**
 * Deterministic Host-side audit of authoritative receipt order. This is not an
 * execution controller: it accepts only Mod receipts and rejects impossible
 * rewrites, terminal regressions, or a success without postcondition evidence.
 */
export class ReceiptReplayLedger {
  readonly #latest = new Map<string, ExecutionReceipt>();

  /**
   * True when this receipt describes a transition the execution already passed.
   * The Mod publishes progress transitions as facts while it routes and answers
   * the execution_request with the transition its router produced, so a response
   * that arrives after later facts legitimately reports an earlier revision. The
   * newer transition is authoritative and the stale one must be dropped - binding
   * it could downgrade correlation and journal state.
   */
  public isStaleDelivery(receipt: ExecutionReceipt): boolean {
    const previous = this.#latest.get(receipt.executionId);
    return previous !== undefined && receipt.revision < previous.revision;
  }

  public apply(receipt: ExecutionReceipt): string | null {
    if (!PROGRESS_STATES.has(receipt.state) && !TERMINAL_STATES.has(receipt.state)) return "invalid_previous_state";
    const previous = this.#latest.get(receipt.executionId);
    if (previous !== undefined) {
      if (isDeepStrictEqual(previous, receipt)) return null;
      if (previous.requestId !== receipt.requestId) return "execution_request_mismatch";
      // A lower revision is a late delivery (see isStaleDelivery) and is dropped
      // by the caller; if one still reaches here it is a caller bug, not a
      // rewrite. An equal revision with different content IS a rewrite of a
      // settled transition and must fail closed.
      if (receipt.revision < previous.revision) return "stale_revision_delivery";
      if (receipt.revision === previous.revision) {
        // Name BOTH sides. Three separate live runs died here with the same one-word reason, and each time the pair that
        // collided had to be reconstructed from other artifacts - the Mod's own publish log showed 129 markers with 129
        // distinct revisions, so the duplicate is created between the two channels that carry the same receipt (the fact
        // stream and the response). Printing the pair makes the next occurrence self-explanatory instead of a hunt.
        process.stderr.write(
          `RECEIPT_REPLAY_COLLISION ${JSON.stringify({
            executionId: receipt.executionId,
            requestId: receipt.requestId,
            revision: receipt.revision,
            previous: {
              state: previous.state,
              reasonCode: previous.reasonCode,
              evidenceKeys: Object.keys(previous.evidence ?? {}),
            },
            incoming: {
              state: receipt.state,
              reasonCode: receipt.reasonCode,
              evidenceKeys: Object.keys(receipt.evidence ?? {}),
            },
            // The KEYS were identical on all three occurrences, so the difference is inside the detail string.
            // A 400-character prefix of both was IDENTICAL on two runs, which hid the difference entirely - so print
            // the first differing offset and a window around it instead of a prefix.
            detailDiff: (() => {
              const a = String((previous.evidence as { detail?: unknown } | undefined)?.detail ?? "");
              const b = String((receipt.evidence as { detail?: unknown } | undefined)?.detail ?? "");
              let at = 0;
              while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
              return {
                firstDiffAt: at,
                lengths: [a.length, b.length],
                previous: a.slice(Math.max(0, at - 60), at + 200),
                incoming: b.slice(Math.max(0, at - 60), at + 200),
              };
            })(),
          })}\n`,
        );
        return "non_monotonic_revision";
      }
      if (TERMINAL_STATES.has(previous.state)) return "terminal_state_rewritten";
      if (!PROGRESS_STATES.has(previous.state)) return "invalid_previous_state";
    }
    if (receipt.state === "succeeded" && (receipt.evidence === null || Object.keys(receipt.evidence).length === 0))
      return "success_without_evidence";
    this.#latest.set(receipt.executionId, freezeDeep(structuredClone(receipt)));
    return null;
  }

  public receipt(executionId: string): ExecutionReceipt | null {
    return this.#latest.get(executionId) ?? null;
  }
}

function freezeDeep<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const nested of Object.values(value)) freezeDeep(nested, seen);
  return Object.freeze(value);
}

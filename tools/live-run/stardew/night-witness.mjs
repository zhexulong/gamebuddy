/**
 * HER `sleep` DISPATCHES, GROUPED INTO THE WITNESSES `judgeUncrossedNight` READS.
 *
 * <p>
 * The single-player lane knows a night from its script's watch. The paired lane records the same thing in its receipts:
 * one entry when the sleep dispatch was admitted and another when it ended, both carrying the `requestId` that ties them
 * (`design/operations/paired-live-instrumentation.md`, "the witness is the pair's own sleep receipts"). This module is
 * that grouping and nothing else, so the judgement stays in `night-verdict.mjs` where it is already tested.
 * </p>
 */
const ADMITTED_STATES = new Set(["accepted", "idempotent"]);
const TERMINAL_STATES = new Set(["succeeded", "rejected", "timed_out", "uncertain", "not_accepted"]);

/**
 * @param {Array<object>} receipts The run's receipts, in the order it received them.
 * @returns {Array<{requestId: string, accepted: object|null, terminal: object|null}>}
 */
export function sleepWitnessesFromReceipts(receipts = []) {
  const byRequest = new Map();
  for (const receipt of receipts) {
    if (receipt?.actionId !== "sleep") continue;
    const requestId = receipt?.requestId;
    if (typeof requestId !== "string" || requestId.length === 0) continue;
    const grouped = byRequest.get(requestId) ?? { requestId, accepted: null, terminal: null };
    // AN ADMISSION IS THE FIRST ANSWER, A TERMINAL IS THE LAST: a request that is admitted and then ends keeps both, so
    // the judgement can tell "she never went" from "she went and was refused".
    if (ADMITTED_STATES.has(receipt?.state) && grouped.accepted === null) grouped.accepted = receipt;
    if (TERMINAL_STATES.has(receipt?.state)) grouped.terminal = receipt;
    byRequest.set(requestId, grouped);
  }
  // WHICH NIGHT A DISPATCH BELONGS TO. A crossing closes the night it crossed (`day_before` in its own
  // evidence), and every dispatch that came before it - including the ones a modal refused - belongs to that
  // night. Without this, a run that crossed on time still reported "sleep refused" from an earlier attempt of the
  // same night (measured 2026-11-30: `paired-verify-50`'s S3 crossed at 21:40 and the report also carried
  // `actor_held_by_modal`).
  let night = 1;
  const nights = [];
  for (const entry of byRequest.values()) {
    const crossed = entry.terminal?.state === "succeeded" && entry.terminal?.reasonCode === "day_advanced";
    nights.push(Object.freeze({ ...entry, night }));
    if (crossed) night += 1;
  }
  return Object.freeze(nights);
}

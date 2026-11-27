/**
 * What the Host's own log says about a run, in one reader both topologies call.
 *
 * These five accounts (delivery, activity, stall, world-state staleness, first-piece TTFB) were composed inside the
 * single-player runner from its module-level log buffer and its presentation pieces, so the paired run had none of them:
 * "she said nothing for 90 s" and "the world reading said 06:00 for fifty turns" were measured in one topology and
 * unknown in the other. The log format is the Host's, not the surface's, so the reader lives here and the caller hands it
 * the log text and the pieces it committed.
 */
import { describeActivityPoints, readActivityPoints, summarizeActivity } from "./companion-activity.mjs";
import {
  describeDeliveryAccount,
  readStallWatch,
  readTurnDeliveryRecords,
  readWorldStateStaleFacts,
  summarizeDeliveryAccount,
} from "./presentation-delivery-account.mjs";

/**
 * The accounts, as data.
 *
 * `pieces` are the bubbles this run committed (each with `sinceTurnStartMs`); `window` is the span they arrived in; both
 * are the caller's, because only the surface knows when it spoke. Everything else is read out of `hostLog`.
 */
export function summarizeHostLogAccounts(
  hostLog,
  { bubblesProduced = 0, pieces = [], window = null, turnStartedAtMs = null } = {},
) {
  const delivery = readTurnDeliveryRecords(hostLog);
  const deliveryAccount = summarizeDeliveryAccount({
    records: delivery.records,
    unparsable: delivery.unparsable,
    bubblesProduced,
    pieces,
    window,
  });
  // What she was doing BETWEEN the pieces, off the same log the delivery account is read from. Bounded, and
  // `not_measured` rather than an empty array when the channel published nothing, so "nobody woke her" is never
  // spelled the same way as "the field is empty".
  const activity = summarizeActivity(readActivityPoints(hostLog));
  // Executions that stopped making progress, off the same log and in the same shape: the Host prints one stall fact per
  // arming, so "a body was stuck" is a reading rather than an inference.
  const stallWatch = readStallWatch(hostLog);
  // The age of the world reading the Host was re-stating, when it outlived its bound: "the block said 06:00 for fifty
  // turns" is the answer to "why did nothing happen".
  const worldStateStale = readWorldStateStaleFacts(hostLog);
  return Object.freeze({
    turnStartedAtMs,
    pieces: Object.freeze([...pieces]),
    pieceCount: pieces.length,
    // The first piece's time from ITS OWN turn's start, which is what "time to first bubble" has always meant.
    firstPieceTtfbMs: pieces.length > 0 ? (pieces[0].sinceTurnStartMs ?? null) : null,
    chunked: pieces.length > 1,
    deliveryAccount,
    // The same reading in the shape a later stage asks for by name: how often she spoke, over what span, and the
    // shortest gap between two bubbles.
    speechFrequency: deliveryAccount.speech,
    activity,
    stallWatch,
    worldStateStale,
  });
}

/** The two account sentences a run prints once, in words, so the answer is in the log as well as in the bundle. */
export function describeHostLogAccounts(accounts) {
  return Object.freeze({
    delivery: describeDeliveryAccount(accounts.deliveryAccount),
    activity: describeActivityPoints(accounts.activity),
  });
}

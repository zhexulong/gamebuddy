/**
 * THE TIME BILL A RUN OWES ITS READER.
 *
 * <p>
 * A paired run's report says whether the day was achieved and which dialogue gates passed. It says nothing about where the
 * wall clock went, so a run that spent five minutes in a tool loop and a run that spent five minutes walking look alike -
 * and `multiplayer-loop-cf5a22e4`, which spent ~400 s in refusals and 151.9 s of game-thread time on `observe_request`,
 * read as "day 1: 25/60" and nothing else.
 *
 * <p>
 * FOUR READINGS, each from the artifact that owns it: the day's own stall wakes from the timeline, the gaps between the
 * world's receipts from the timeline, the Host-side refusals from the run's sessions, and the game thread's bill from the
 * Mod's trace. None is derived from another, so a run that is slow in one place cannot hide by being fast in another.
 */

import { percentile } from "../../gates/data/check-live-run-game-thread-cost.mjs";

/** The wall clock between two receipts, in milliseconds, from the timeline's own ordering. */
export function interReceiptGaps(receiptTimesMs) {
  const gaps = [];
  for (let index = 1; index < receiptTimesMs.length; index++)
    gaps.push(receiptTimesMs[index] - receiptTimesMs[index - 1]);
  return gaps;
}

/** Every `day_stall_wake` the run published, and what the day had been idle for when it did. */
export function stallWakes(events) {
  const wakes = events.filter((event) => event?.type === "day_stall_wake");
  const idleMs = wakes.map((event) => (typeof event?.payload?.idleMs === "number" ? event.payload.idleMs : 0));
  return Object.freeze({
    count: wakes.length,
    idleMsTotal: idleMs.reduce((sum, value) => sum + value, 0),
    idleMsMax: idleMs.length === 0 ? 0 : Math.max(...idleMs),
  });
}

/**
 * The summary, assembled from readings the caller already has so each one keeps its owner.
 *
 * <p>
 * `refusals` is the refusal-audit reading (its `examined` and `loops`), `mainThread` the game-thread audit's families.
 * A caller that measured nothing passes `null` for that part and the line says so rather than printing a zero.
 */
export function timeAttribution({ events = [], receiptTimesMs = [], refusals = null, mainThread = null }) {
  const gaps = interReceiptGaps(receiptTimesMs);
  const wakes = stallWakes(events);
  return Object.freeze({
    stallWakes: wakes,
    interReceiptGapMs: Object.freeze({
      count: gaps.length,
      p50: percentile(gaps, 0.5),
      p90: percentile(gaps, 0.9),
      max: gaps.length === 0 ? 0 : Math.max(...gaps),
    }),
    refusals:
      refusals === null
        ? null
        : Object.freeze({
            examined: refusals.examined ?? 0,
            loops: (refusals.loops ?? []).length,
            codes: refusals.reason ?? null,
          }),
    mainThread:
      mainThread === null
        ? null
        : Object.freeze(
            mainThread.families.slice(0, 3).map((family) =>
              Object.freeze({
                family: family.family,
                count: family.count,
                totalMs: Math.round(family.totalMs),
                p90Ms: Number(family.p90Ms.toFixed(1)),
                maxMs: Number(family.maxMs.toFixed(1)),
              }),
            ),
          ),
  });
}

/** The four lines a reader opens first, each saying which artifact it came from. */
export function formatTimeAttribution(reading) {
  const lines = [];
  const wakes = reading.stallWakes;
  lines.push(
    `stall wakes ${String(wakes.count)} · idleMs total ${String(Math.round(wakes.idleMsTotal))} · max ${String(Math.round(wakes.idleMsMax))}` +
      " (timeline day_stall_wake)",
  );
  const gaps = reading.interReceiptGapMs;
  lines.push(
    gaps.count === 0
      ? "receipt gaps: not_measured (no two receipts in this run)"
      : `receipt gaps ${String(gaps.count)} · p50 ${String(Math.round(gaps.p50))} ms · p90 ${String(Math.round(gaps.p90))} ms · max ${String(Math.round(gaps.max))} ms (timeline execution_receipt)`,
  );
  lines.push(
    reading.refusals === null
      ? "refusals: not_measured (no session file read)"
      : `refusals ${String(reading.refusals.examined)} · loops ${String(reading.refusals.loops)}` +
          (reading.refusals.codes === null || reading.refusals.codes === "" ? "" : ` · ${reading.refusals.codes}`) +
          " (sessions/*.jsonl)",
  );
  lines.push(
    reading.mainThread === null || reading.mainThread.length === 0
      ? "game thread: not_measured (no Mod trace read)"
      : `game thread worst ${reading.mainThread
          .map(
            (family) =>
              `${family.family} x${String(family.count)} ${String(family.totalMs)} ms max ${String(family.maxMs)} ms`,
          )
          .join(" · ")} (Mod trace)`,
  );
  return lines;
}

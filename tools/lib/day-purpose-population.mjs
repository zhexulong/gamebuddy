/**
 * ONE DAY'S WORK IS THE WORK BETWEEN TWO DAY-START MARKS, not the work between two window closes.
 *
 * <p>
 * Measured 2026-11-30 (`paired-verify-53`). The day-one window closes in the evening; she kept tilling and then sowed
 * twenty-nine tiles between that close and the night crossing. The day-one report judged the receipts up to the
 * evening close - `0/60 tiles tilled and sown (sown 0, tilled 8)` - while the same run's receipts held thirty tills
 * and twenty-nine sows before the crossing. Those tiles were counted by NO day: day two's mark began after them.
 * </p>
 *
 * <p>
 * The population here is a day's OWN window start to the next day's, which is the only span that covers the work a
 * day's crossing actually ends. Marks come from the caller's report list, so a run whose last day never crossed still
 * ends at the last receipt.
 * </p>
 *
 * <p>
 * AND THE SOWING THAT FINISHES A TILE THE DAY TILLED BELONGS TO THAT DAY, whenever it landed. Measured 2026-11-30
 * (`paired-verify-57`): the day-one report read `15/60 tiles tilled and sown (sown 15, tilled 51)` while the receipts
 * held thirty-one sows - she bought forty-five seeds at 19m34s and sowed sixteen more after the crossing, on tiles the
 * same day had tilled. Those sixteen satisfied no day's purpose (day two asks about fish), so the reading punished her
 * for the clock rather than for the work. The rule is pairing, not time: a sowing on a tile this day tilled is this
 * day's work, bounded to the day after next so a patch episode cannot claim a sowing three days later.
 * </p>
 */

/**
 * @param days The run's day reports, in order, each carrying the receipt index its window opened at.
 * @param totalReceipts How many receipts the run held when it finished.
 * @returns One `{ from, to }` receipt span per day, `to` exclusive.
 */
export function dayReceiptSpans(days, totalReceipts) {
  return days.map((day, index) => {
    const next = days[index + 1];
    const to = next === undefined ? Math.max(0, totalReceipts) : Math.max(day.receiptMark, next.receiptMark);
    return Object.freeze({ from: Math.max(0, day.receiptMark), to });
  });
}

/** The tile a receipt worked, from the evidence it published. */
const TILE = /tile=(-?\d+),(-?\d+)/u;

function tileOf(receipt) {
  const detail = receipt?.evidence?.detail;
  if (typeof detail !== "string") return null;
  const match = TILE.exec(detail);
  return match === null ? null : `${match[1]},${match[2]}`;
}

/**
 * The sowings that finish tiles this day tilled, from after its span ended.
 *
 * @param receipts The run's receipts, in order.
 * @param span The day's own `{ from, to }` span.
 * @param limit Where the claim stops: the mark two days on, so a patch episode cannot reach further.
 * @returns The later `plant_seed` receipts whose tile this day tilled.
 */
export function sowingsThatFinishItsTiles({ receipts, span, limit }) {
  const tilled = new Set();
  for (let index = span.from; index < span.to; index += 1) {
    const receipt = receipts[index];
    if (receipt?.actionId !== "till_soil" || receipt?.state !== "succeeded") continue;
    const tile = tileOf(receipt);
    if (tile !== null) tilled.add(tile);
  }
  if (tilled.size === 0) return Object.freeze([]);
  const carried = [];
  for (let index = span.to; index < Math.min(limit, receipts.length); index += 1) {
    const receipt = receipts[index];
    if (receipt?.actionId !== "plant_seed" || receipt?.state !== "succeeded") continue;
    const tile = tileOf(receipt);
    if (tile !== null && tilled.has(tile)) carried.push(receipt);
  }
  return Object.freeze(carried);
}

/**
 * Re-judge every day over its own span, so a reading is computed from the receipts the day actually produced.
 *
 * @param judge Called as `judge(taskId, receipts, day)`; its answer is the day's purpose, in the shape the report
 * carries. The day is handed back so a caller can look up that day's own observation without a parallel index.
 */
export function judgeDaysOverTheirSpans({ days, receipts, judge }) {
  const spans = dayReceiptSpans(days, receipts.length);
  return days.map((day, index) => {
    const span = spans[index];
    const limit = spans[index + 2]?.from ?? receipts.length;
    const own = [...receipts.slice(span.from, span.to), ...sowingsThatFinishItsTiles({ receipts, span, limit })];
    return Object.freeze({ ...day, purpose: judge(day.taskId, own, day) });
  });
}

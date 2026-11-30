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
    return Object.freeze({ ...day, purpose: judge(day.taskId, receipts.slice(span.from, span.to), day) });
  });
}

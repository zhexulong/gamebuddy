import assert from "node:assert/strict";
import test from "node:test";

import { dayReceiptSpans, judgeDaysOverTheirSpans } from "./day-purpose-population.mjs";

test("a day's span runs from its own mark to the next day's, not to its window close", () => {
  // paired-verify-53: day one's evening close left nineteen tills and twenty-nine sows between the two marks.
  const days = [{ receiptMark: 0 }, { receiptMark: 42 }];
  assert.deepEqual(dayReceiptSpans(days, 100), [
    { from: 0, to: 42 },
    { from: 42, to: 100 },
  ]);
});

test("the last day reaches the final receipt, so a run that never crossed is not truncated", () => {
  assert.deepEqual(dayReceiptSpans([{ receiptMark: 7 }], 9), [{ from: 7, to: 9 }]);
});

test("each day is judged on its own receipts, so work after the evening close is still that day's", () => {
  const receipts = ["till", "till", "night-close", "till", "sow", "sow", "crossing", "fish"];
  const days = [
    { day: 1, taskId: "clear_and_plant_long_patch", receiptMark: 0 },
    { day: 2, taskId: "a_fish_from_the_water", receiptMark: 7 },
  ];
  const judged = judgeDaysOverTheirSpans({
    days,
    receipts,
    judge: (taskId, own) => ({ taskId, acted: own.filter((entry) => entry !== "night-close" && entry !== "crossing") }),
  });
  assert.deepEqual(judged[0]?.purpose.acted, ["till", "till", "till", "sow", "sow"]);
  assert.deepEqual(judged[1]?.purpose.acted, ["fish"]);
});

test("a mark that never moved cannot invert a span", () => {
  const spans = dayReceiptSpans([{ receiptMark: 5 }, { receiptMark: 5 }], 6);
  assert.deepEqual(spans, [
    { from: 5, to: 5 },
    { from: 5, to: 6 },
  ]);
});

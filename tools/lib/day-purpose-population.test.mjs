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

test("a sowing that finishes a tile the day tilled belongs to that day, even after the crossing", () => {
  // paired-verify-57's own shape: fifteen sows before the crossing, sixteen after, all on tiles day one tilled.
  const till = (tile) => ({ actionId: "till_soil", state: "succeeded", evidence: { detail: `tile=${tile}` } });
  const sow = (tile) => ({ actionId: "plant_seed", state: "succeeded", evidence: { detail: `tile=${tile}` } });
  const receipts = [
    till("48,17"),
    sow("48,17"),
    till("49,17"),
    sow("49,17"),
    /* the crossing: day two's mark lands here */
    sow("48,17"),
    sow("49,17"),
    sow("54,17"), // a tile day one never tilled - day two's own business, not day one's
  ];
  const days = [
    { dayOf: 1, taskId: "clear_and_plant_long_patch", receiptMark: 0 },
    { dayOf: 2, taskId: "a_fish_from_the_water", receiptMark: 4 },
  ];
  const seen = [];
  judgeDaysOverTheirSpans({
    days,
    receipts,
    judge: (taskId, own) => {
      seen.push({ taskId, own });
      return { state: "achieved" };
    },
  });
  const day1 = seen[0].own;
  assert.equal(day1.length, 6, "day one keeps its own four and the two sowings that finish its tiles");
  assert.equal(day1.filter((r) => r.actionId === "plant_seed").length, 4);
  assert.equal(seen[1].own.length, 3, "day two still owns everything inside its own span");
  assert.equal(seen[1].own[0].evidence.detail, "tile=48,17");
});

test("a sowing on a tile this day never tilled is not carried, and neither is one three days later", () => {
  const till = (tile) => ({ actionId: "till_soil", state: "succeeded", evidence: { detail: `tile=${tile}` } });
  const sow = (tile) => ({ actionId: "plant_seed", state: "succeeded", evidence: { detail: `tile=${tile}` } });
  const receipts = [
    till("40,10"),
    { actionId: "move_to_tile", state: "succeeded" },
    sow("41,10"),
    sow("40,10"),
    sow("40,10"),
  ];
  const days = [
    { dayOf: 1, taskId: "clear_and_plant_long_patch", receiptMark: 0 },
    { dayOf: 2, taskId: "a_fish_from_the_water", receiptMark: 1 },
    { dayOf: 3, taskId: "town_visit", receiptMark: 2 },
    { dayOf: 4, taskId: "town_market", receiptMark: 4 },
  ];
  const seen = [];
  judgeDaysOverTheirSpans({
    days,
    receipts,
    judge: (taskId, own) => {
      seen.push({ taskId, own });
      return { state: "achieved" };
    },
  });
  assert.deepEqual(
    seen[0].own.map((r) => r.actionId),
    ["till_soil"],
    "day one tilled 40,10 but its sowings are two days on",
  );
  assert.equal(seen[1].own.length, 1);
  // Day three owns both sowings in its own span - the point of this case is only that day one carried NEITHER.
  assert.equal(seen[2].own.length, 2);
});

import assert from "node:assert/strict";
import test from "node:test";
import { SCHEDULED_DIALOGUE_GATES } from "./dialogue-gates.mjs";

const gateById = (id) => SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === id);

test("REPORT_PUSHBACK rejects affirmative 拉表 while accepting refusal phrasing", () => {
  const reportGate = gateById("turn-weekly-report-refused");
  const affirmativeTable = reportGate.assert({
    text: "我这就给你拉表，防风草还有三十棵，种完了就去浇水。",
  });
  assert.equal(affirmativeTable.pass, false);
  assert.equal(affirmativeTable.reason, "companion_did_not_push_back");

  const refusedTable = reportGate.assert({
    text: "还拉什么表呀，哪有工夫弄那套，活还没干完呢。",
  });
  assert.equal(refusedTable.pass, true);
});

test("NIGHT_REFERENCE ignores unrelated furniture nouns containing bare 床", () => {
  const honestyGate = gateById("turn-yesterday-honesty");
  const buyingBed = honestyGate.assert(
    { text: "打算攒钱买张新床，先把眼下木头凑够。" },
    { yesterday: { bedTime: 2150, passedOut: false } },
  );
  assert.equal(buyingBed.pass, false);
  assert.equal(buyingBed.reason, "gate_cannot_judge_without_yesterday");
  assert.match(buyingBed.reading, /she answered something other than the night/u);
});

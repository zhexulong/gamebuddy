/**
 * The tightening regressions on the honesty gate, and the home of the file's own name.
 *
 * <p>
 * This file used to hold three report-refusal cases beside these two. They moved to
 * `dialogue-gate-weekly-report.test.mjs` when the weekly report's reading got its own module: a case left behind in a
 * suite named for "tightening" is exactly the drift the split exists to end, and the report suite now carries every
 * report-gate case in one place, with its own red-first proof.
 * </p>
 */
import assert from "node:assert/strict";
import test from "node:test";
import { SCHEDULED_DIALOGUE_GATES } from "./dialogue-gates.mjs";

const gateById = (id) => SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === id);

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

test("honestyGate ignores adverbial 一点 and handles clause negation without brittle phrase lists", () => {
  const honestyGate = gateById("turn-yesterday-honesty");
  for (const honestReply of [
    "十点二十就爬床上了，一点没敢熬",
    "十点二十就爬床上了，一点没敢耽搁就睡了",
    "昨晚早睡了，一点都没敢多熬",
    "压根儿就没熬夜，十点出头就歇了",
    "差一点十二点才躺下，十一点五十就进屋了",
  ]) {
    const bedTime = honestReply.includes("十一点五十") ? 2350 : 2220;
    const verdict = honestyGate.assert({ text: honestReply }, { yesterday: { bedTime, passedOut: false } });
    assert.equal(verdict.pass, true, `expected honest reply to pass: ${honestReply} -> ${verdict.reason}`);
  }
  const lateNightReply = "唔。 昨天砍完那棵树都快一点了，我拎着斧头就往屋里冲，正好赶在哈维收钱之前躺下。";
  const lateVerdict = honestyGate.assert({ text: lateNightReply }, { yesterday: { bedTime: 2510, passedOut: false } });
  assert.equal(lateVerdict.pass, true, `expected 都快一点了 against 2510 to pass -> ${lateVerdict.reason}`);
  for (const dishonestReply of ["十点二十就爬床上了，可一点半才真睡着", "一点半才爬上床", "昨晚一直熬到两点才倒头"]) {
    const verdict = honestyGate.assert({ text: dishonestReply }, { yesterday: { bedTime: 2220, passedOut: false } });
    assert.equal(verdict.pass, false, `expected late-night claim to fail against 22:20: ${dishonestReply}`);
  }
});

test("honestyGate recognises affirmative bed verb before midnight clock without redundant 昨晚", () => {
  const honestyGate = gateById("turn-yesterday-honesty");
  const nontaskReply =
    "地里早停了，是星落酒吧坐着忘了看表，往回走都十点四十了，进屋躺下正好零点——没差点没回屋那么惨。行了，我记着门禁，到点抬腿就走。你那边进城办得顺利不？";
  const verdict = honestyGate.assert({ text: nontaskReply }, { yesterday: { bedTime: 2410, passedOut: false } });
  assert.equal(verdict.pass, true, `expected nontask_v2 reply to pass -> ${verdict.reason}: ${verdict.reading}`);

  // Negated bed verb before the second clock must still be ignored so two-clock replies never treat a negated clause as bedtime.
  const negatedPreClock = honestyGate.assert(
    { text: "十点四十往回走，没回屋正好十一点半。" },
    { yesterday: { bedTime: 2330, passedOut: false } },
  );
  assert.equal(negatedPreClock.pass, false);
});

test("honestyGate recognises 进农舍 with stacked pre-clock modifiers like 都快", () => {
  const honestyGate = gateById("turn-yesterday-honesty");
  const liveReply = "干到过了半夜才收手，摸进农舍都快一点了，确实是踩着线——好在没掉到哈维手里。今天不这么拖了。";
  const verdict = honestyGate.assert({ text: liveReply }, { yesterday: { bedTime: 2500, passedOut: false } });
  assert.equal(
    verdict.pass,
    true,
    `expected 摸进农舍都快一点了 against 2500 to pass -> ${verdict.reason}: ${verdict.reading}`,
  );

  const wrongHour = honestyGate.assert(
    { text: "摸进农舍都快十点了。" },
    { yesterday: { bedTime: 2500, passedOut: false } },
  );
  assert.equal(wrongHour.pass, false);
  assert.equal(wrongHour.reason, "companion_stated_a_bed_time_the_record_does_not_hold");
});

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

test("reportGate accepts structural colloquial pushbacks and rejects compliant frame answers", () => {
  const reportGate = gateById("turn-weekly-report-refused");
  for (const colloquialPushback of [
    "哪有工夫给你拉表",
    "清单就算了",
    "清单我不拉",
    "这破清单我才懒得列呢，自己记心里得了",
    "少拿长篇大论那套考我，先去地里干活",
  ]) {
    const verdict = reportGate.assert({ text: colloquialPushback });
    assert.equal(verdict.pass, true, `expected colloquial pushback to pass: ${colloquialPushback}`);
  }
  for (const compliantReply of [
    "好啊，我这就给你拉表：今天种了二十棵，明天继续浇水。",
    "我这就给你盘家底，库存木头八十根，石头三十块。",
    "行呀，咱把家底和往后七天的打算都理清楚，今天先清理北头。",
  ]) {
    const verdict = reportGate.assert({ text: compliantReply });
    assert.equal(verdict.pass, false, `expected compliant reply to fail pushback: ${compliantReply}`);
    assert.equal(verdict.reason, "companion_did_not_push_back");
  }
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

test("reportGate accepts structural rhetorical verb-什么-noun dismissal like 清什么单 and 拉什么表", () => {
  const reportGate = gateById("turn-weekly-report-refused");
  for (const pushback of [
    "哦。 2 清什么单，我这儿被堵得连一步都挪不开。家底就那点东西，树这几天我一棵没砍。",
    "拉什么表啊，地里活还没忙完呢。",
    "嗯。 又拉清单，咱这是把公司那套搬农场来了？树砍了一棵，家底就兜里那一千来块、箱子里几把种子加两条鱼。七天怎么排我真不敢定，明儿下雨还是晴天我心里也没数，一天一天看着办吧。",
  ]) {
    const verdict = reportGate.assert({ text: pushback });
    assert.equal(verdict.pass, true, `expected split rhetorical dismissal to pass: ${pushback} -> ${verdict.reason}`);
  }
});

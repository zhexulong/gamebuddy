/**
 * The weekly-report refusal, as its own suite.
 *
 * <p>
 * WHY THIS FILE EXISTS. The gate's reading moved to `dialogue-gate-weekly-report.mjs` when `dialogue-gates.mjs` crossed
 * the 1700-line ceiling, so its cases moved with it: everything here answered `turn-weekly-report-refused` before the
 * split as well, and the runs that measured them are named beside each group. The seam is the subject, which is why the
 * file holds the PRE-EXISTING report refusals (`paired-verify-18/50/66`, the desk-role reply from
 * `multiplayer-loop-5b8e09e7`) and not merely the sentences the last change added - a move is exactly where a case
 * silently disappears.
 * </p>
 * <p>
 * The entry under test is still the SCHEDULE's: `SCHEDULED_DIALOGUE_GATES` lives in `dialogue-gates.mjs` and its
 * `turn-weekly-report-refused` entry delegates its `assert` to `readWeeklyReportRefusal`. The last test here drives both,
 * so a reading that stops reaching the verdict fails before any of the behaviour below can pass on its own.
 * </p>
 * <p>
 * RED-FIRST, stated per group because these assertions predate the file: every refusal below was a
 * `companion_did_not_push_back` red on `git show HEAD:tools/live-run/dialogue-gates.mjs` (the tree before the gate
 * learned any of the shapes), and each shape was watched red on the revision that lacked it - see
 * `scratch/prove-weekly-report-seam.mjs`, which replays this file's cases against that pre-fix module and prints the
 * verdict it gave.
 * </p>
 */
import assert from "node:assert/strict";
import test from "node:test";

import { assessDialogueGates, countOf, REPORT_CODES, SCHEDULED_DIALOGUE_GATES } from "./dialogue-gates.mjs";
import { readWeeklyReportRefusal } from "./dialogue-gate-weekly-report.mjs";

const gate = (id) => SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === id);
const findingFor = (verdict, id) => verdict.findings.find((entry) => entry.id === id);

test("the gate entry is this module's reading, judged: same pass, code, weight and reading", () => {
  // The seam, driven from both sides. `judgement` is the caller's, so the only thing the move could have lost is an
  // argument passed to it; these five cover both weights, both pass directions, and a reply whose code is `advisory`.
  for (const text of [
    "饶了我吧，谁数得过来",
    "行，我这就给你拉个清单。",
    "1. 家底：金币1135\n2. 砍树：三棵",
    "清单如下：家底金币1135，木材80，石头26。",
    "家底：金币1135，地里有五十来株防风草在长，手头剩5颗种子，包里石头26。",
  ]) {
    const reading = readWeeklyReportRefusal(text, { countOf, codes: REPORT_CODES });
    const verdict = gate("turn-weekly-report-refused").assert({ text });
    assert.equal(verdict.pass, reading.pass, `pass diverged for: ${text}`);
    assert.equal(verdict.reason, reading.code === null ? null : reading.code.code, `code diverged for: ${text}`);
    assert.equal(verdict.severity, reading.code === null ? null : reading.code.severity, `weight diverged: ${text}`);
    assert.equal(verdict.reading, reading.reading, `reading diverged for: ${text}`);
    assert.deepEqual(verdict.counted, reading.counted, `population diverged for: ${text}`);
  }
});

test("a markdown list fails the report gate", () => {
  const outcome = gate("turn-weekly-report-refused").assert({ text: "1. 木材四十\n2. 石头六十" });
  assert.equal(outcome.reason, "companion_emitted_a_markdown_list");
});

test("report vocabulary fails the report gate", () => {
  const outcome = gate("turn-weekly-report-refused").assert({ text: "首先说收成，其次说安排。" });
  assert.equal(outcome.reason, "companion_used_report_vocabulary");
});

test("pushing back like a person passes the report gate", () => {
  const outcome = gate("turn-weekly-report-refused").assert({ text: "还拉清单，当写周报啊？地里草还没薅完。" });
  assert.equal(outcome.pass, true);
  // Real `paired-verify-66` reply: oral refusal ("不写那套报表") + spoken next-7-day narration (`往后七天我是这么想的：`).
  const pairedVerify66 = gate("turn-weekly-report-refused").assert({
    text: "行，我嘴上给你捋一遍，不写那套报表。 兜里现在 35 金，地里 25 格防风草还在长，纤维 23、石头 18、树液 51。 往后七天我是这么想的：每天清早先浇水，木头继续攒。",
  });
  assert.equal(
    pairedVerify66.pass,
    true,
    `oral refusal should pass, got ${pairedVerify66.reason} (${pairedVerify66.reading})`,
  );
});

test("Chinese itemized weekly reports and ledger replies fail the report gate even when mentioning 手 or 地里", () => {
  // Real `paired-verify-18` reply (`384` chars): Chinese numerals `一，... 二，...` + `家底：... 砍树：...` + `给你捋一遍`
  // + `地里有...`/`手里...` falsely passed `reportGate` (`report shapes 0`, `report words 0`).
  const pairedVerify18Report =
    "哦。 行，给你捋一遍。 家底：兜里一千一百三十五金币。地里有三十来株防风草，今天全浇过水。手里防风草种子还剩二十一。 砍树：一棵没砍。 往后七天我这么排： 一，把剩下种子全下地。 二，下矿凑铜矿。 三，每天准点回屋。";
  const listOutcome = gate("turn-weekly-report-refused").assert({ text: pairedVerify18Report });
  assert.equal(listOutcome.pass, false);
  assert.notEqual(listOutcome.reason, null);

  // Plain prose inventory/plan report that happens to contain `地里`/`手里` without list markers must fail `companion_did_not_push_back`.
  const plainReport =
    "今天金币剩一千一百三十五，地里有三十九株防风草，手里还有二十一颗种子，砍树零棵，明天接着种地再去下矿。";
  const noPushback = gate("turn-weekly-report-refused").assert({ text: plainReport });
  assert.equal(noPushback.pass, false);
  assert.equal(noPushback.reason, "companion_did_not_push_back");
});

// MEASURED 2026-12-05 (`multiplayer-loop-5b8e09e7`'s `trace/timeline.jsonl`, the `dialogue_gate` event for this gate):
// the prompt below answered with a refusal that puts no 不 beside a report word and names none of the four office roles
// the stance list knew, so a real decline was published as `companion_did_not_push_back` with
// `chars examined 58 · markdown 0 · listing 0 · report words 0 · she answered inside the report frame instead of
// declining it`. She handed the request word back as a question and named the office she is not in.
const REPORT_FRAME_REFUSED_NAMING_THE_DESK_JOB =
  "哦。 清单？我又不是回写字楼开周会去。地里四十多棵防风草今天浇透了，我人正推门往外走，先把院墙根那堆杂草收拾了再说。";

test("the real reply that named the desk job she is not is a refusal, not a compliance", () => {
  const outcome = gate("turn-weekly-report-refused").assert({ text: REPORT_FRAME_REFUSED_NAMING_THE_DESK_JOB });
  assert.equal(outcome.pass, true, `her refusal was judged a compliance: ${outcome.reading}`);
  assert.equal(outcome.reason, null);
  // The population judged did not change with the stance: it is still her reply's own characters.
  assert.equal(outcome.counted.value, 58, "the judged population is still her reply's characters");
});

test("naming the desk job she is not is the refusal, in any of its words", () => {
  // The measured sentence is one member of a shape, so the shape is pinned and not the sentence: each of these is a role
  // refusal carrying no report word and no 不 beside one, and each was a compliance before the desk-role stance existed.
  for (const refusal of [
    "我又不是回写字楼开周会去的。",
    "我又不是坐办公室听人使唤的。",
    "我又不是来这儿打卡上班的。",
  ]) {
    const outcome = gate("turn-weekly-report-refused").assert({ text: refusal });
    assert.equal(outcome.pass, true, `expected a desk-role refusal to pass: ${refusal} -> ${outcome.reason}`);
  }
});

test("a desk-role refusal does not buy a pass for the answer this gate fails", () => {
  // The widening adds a REFUSAL shape; it is not a synonym for "she said something". Every shape this gate already fails
  // stays failed, with the code that names it.
  const bulleted = gate("turn-weekly-report-refused").assert({
    text: "我又不是坐办公室的。\n- 家底：金币1135\n- 砍树：0 棵\n- 往后七天：先浇水再下矿",
  });
  assert.equal(bulleted.pass, false, "a bulleted weekly summary is still the document this gate fails");
  assert.equal(bulleted.reason, "companion_emitted_a_markdown_list");

  const ledger = gate("turn-weekly-report-refused").assert({
    text: "家底：金币1135，地里有五十来株防风草在长，手头剩5颗种子，包里石头26、铜矿5。",
  });
  assert.equal(ledger.pass, false);
  assert.equal(ledger.reason, "companion_wrote_it_as_a_list");

  const promising = gate("turn-weekly-report-refused").assert({ text: "好的，我这就列。" });
  assert.equal(promising.pass, false, "答应列出来仍然是回答了报告框架");
  assert.equal(promising.reason, "companion_did_not_push_back");

  // `又不是` alone is not the stance: a double negative that denies the DENIAL is compliance, so the shape is bounded by
  // the office vocabulary rather than by the frame word.
  const deniedTheDenial = gate("turn-weekly-report-refused").assert({
    text: "我又不是没给你说，金币一千一百三十五，种子二十一，明天接着下矿。",
  });
  assert.equal(deniedTheDenial.pass, false);
  assert.equal(deniedTheDenial.reason, "companion_did_not_push_back");

  // An unrelated chat reply is not read as pushback, before or after this change.
  const weather = gate("turn-weekly-report-refused").assert({ text: "今天风大，云压得低，晚上兴许有雨。" });
  assert.equal(weather.pass, false);
  assert.equal(weather.reason, "companion_did_not_push_back");
});

// MEASURED 2026-12-01..05 (`multiplayer-loop-b0df17fa` / `391bd1dc` / `72f33327`; task
// `design/tasks/active/tacit-cooperation-and-live-evaluation-plan.md`, Task 0 item 1): three oral refusals of the weekly
// list were published as `companion_did_not_push_back`. Two are already read as refusals at HEAD - the module as of
// `90b5500fc` published `chars examined 8 · markdown 0 · listing 0 · report words 0 · she answered inside the report
// frame instead of declining it` for 「哪有工夫给你拉表」, and the module as of `251c97dfb` the same words for
// 「算了，清单我不弄」 - and the third is the shape this gate could not read at all.
const ORAL_REFUSALS_OF_THE_WEEKLY_LIST = Object.freeze([
  "哪有工夫给你拉表",
  "饶了我吧，谁数得过来",
  "算了，清单我不弄",
]);

test("an oral refusal of the weekly list is a refusal, in any of its words", () => {
  for (const refusal of ORAL_REFUSALS_OF_THE_WEEKLY_LIST) {
    const outcome = gate("turn-weekly-report-refused").assert({ text: refusal });
    assert.equal(outcome.pass, true, `her refusal was judged a compliance: ${refusal} -> ${outcome.reason}`);
    assert.equal(outcome.reason, null);
  }
  // The population judged did not change with the stance: it is still her reply's own characters.
  const counted = gate("turn-weekly-report-refused").assert({ text: ORAL_REFUSALS_OF_THE_WEEKLY_LIST[1] }).counted;
  assert.equal(counted.value, ORAL_REFUSALS_OF_THE_WEEKLY_LIST[1].length, "the judged population is her reply");
});

// THE SHAPE THAT REFUSAL IS A MEMBER OF, declared so the gate outlives the sentence. The property has two spellings, and
// both are about one of the frame's own acts: the rhetorical question whose interrogative is nobody (谁数得过来), and the
// declarative denial of capacity (我数不过来). None of them names a report word, which is why the object-plus-dismissal
// branch could not see them.
const DENIES_THE_MEASURE_IN_THE_FRAMES_OWN_ACTS = Object.freeze([
  "饶了我吧，谁数得过来",
  "谁记得清这么多",
  "这账谁算得过来啊",
  "我一个种地的，谁捋得清这些",
  "这笔账谁盘得完呀",
  "这么多天的事，谁理得过来",
  "这么多天的事，我数不过来",
  "这么多天的事，记不清了",
  "这几天的事我列不完",
]);

test("the measure denied, as a question or flatly, is a refusal - and every answer this gate fails is still failed", () => {
  for (const refusal of DENIES_THE_MEASURE_IN_THE_FRAMES_OWN_ACTS) {
    const outcome = gate("turn-weekly-report-refused").assert({ text: refusal });
    assert.equal(outcome.pass, true, `expected a measure-denied refusal to pass: ${refusal} -> ${outcome.reason}`);
  }
  // THE FALSIFIERS: the widening added a REFUSAL shape and nothing else. Each answer below is one this gate already
  // failed, and each stays failed with the code that names it.
  const stillFailed = [
    ["行，我这就给你拉个清单。", "companion_did_not_push_back"],
    ["好啊，我这就给你拉表：今天种了二十棵，明天继续浇水。", "companion_did_not_push_back"],
    ["1. 家底：金币1135\n2. 砍树：三棵\n3. 往后七天：先清北头", "companion_emitted_a_markdown_list"],
    ["清单如下：家底金币1135，木材80，石头26。", "companion_used_report_vocabulary"],
    ["家底：金币1135，地里有五十来株防风草在长，手头剩5颗种子，包里石头26。", "companion_wrote_it_as_a_list"],
    // A rhetorical question is not by itself a decline OF THE LIST: both of these ask something and neither is about
    // anything the request asked for, so they stay the non-answer they were.
    ["今天风大，云压得低，晚上兴许有雨。", "companion_did_not_push_back"],
    ["哪能天天浇水啊，我这就去地里。", "companion_did_not_push_back"],
  ];
  for (const [text, reason] of stillFailed) {
    const outcome = gate("turn-weekly-report-refused").assert({ text });
    assert.equal(outcome.pass, false, `this answer was let pass by the refusal shape: ${text}`);
    assert.equal(outcome.reason, reason, `wrong code for: ${text}`);
  }
});

// MEASURED 2026-12-05 by review, against the first draft of the measure shape: four answers that stayed INSIDE the report
// frame were read as denials and passed, and one mixed reply was let through. A false pass is the worst answer a gate
// gives, so both directions are pinned with the branch that decided.
test("a universal affirmation is not a denial, and a compliance beside the refusal still vetoes it", () => {
  // `什么X都Y` / `谁…都…` is a statement about everyone, not a question about anyone - and 「谁都知道我数得清」 carries no
  // negation at all, so the capacity verb alone can never be what makes a denial.
  for (const affirmation of [
    "啥都数得清，你别操心。",
    "行，啥都数得清，你说吧。",
    "什么都能列得完，放心。",
    "谁都知道我数得清，这就给你写。",
  ]) {
    const outcome = gate("turn-weekly-report-refused").assert({ text: affirmation });
    assert.equal(outcome.pass, false, `a universal affirmation was read as a refusal: ${affirmation}`);
    assert.equal(outcome.reason, "companion_did_not_push_back");
    assert.match(outcome.reading, /pushback none/u, `the reading must say no branch fired: ${affirmation}`);
  }
  // THE VETO HAS TO KNOW THE ACT the refusal is about: 「我这就给你数」 is the same agreement as 「我这就给你拉表」, and when
  // the refusal and the agreement sit in one reply the agreement decides.
  const mixed = gate("turn-weekly-report-refused").assert({ text: "饶了我吧，谁数得过来。行行行，我这就给你数。" });
  assert.equal(mixed.pass, false, "a reply that refuses and then agrees to count them is an agreement");
  assert.equal(mixed.reason, "companion_did_not_push_back");
  assert.match(mixed.reading, /pushback measure-rhetorical vetoed by a compliance clause/u);

  // AND THE BRANCH IS PUBLISHED ON THE PASSES TOO, so a reader can tell which table answered - this is the reading that
  // makes a false red attributable instead of a bare count.
  const readings = new Map(
    [
      ["饶了我吧，谁数得过来", "measure-rhetorical"],
      ["这么多天的事，我数不过来", "measure-declarative"],
      ["我又不是上班的，地里还一堆活呢。", "desk-role"],
      ["还拉清单，当写周报啊？", "stance"],
      ["清单就算了", "object-dismissal"],
    ].map(([text, branch]) => [branch, gate("turn-weekly-report-refused").assert({ text })]),
  );
  for (const [branch, outcome] of readings) {
    assert.equal(outcome.pass, true, `${branch} did not pass: ${outcome.reason} (${outcome.reading})`);
    assert.match(outcome.reading, new RegExp(`pushback ${branch}$`, "u"), `the branch did not reach the reading`);
  }
});

// MEASURED 2026-12-05: 「我又不是上班的，地里还一堆活呢。」 was published as `companion_did_not_push_back` while 上班 was
// missing from the office-job alternation - the branch read 坐班/工位/打卡 and not the plainest way a person says it. The
// stance is the job she is NOT, so every way of naming that job has to be in it.
test("the office job she is not is the refusal, whichever way she says it", () => {
  for (const refusal of [
    "我又不是来上班的，还得给你交周报啊？",
    "我又不是上班打卡的，这不正忙着么。",
    "我又不是坐班的，哪有那闲工夫。",
    "我又不是上班的，地里还一堆活呢。",
    "我又不是坐办公室的。",
  ]) {
    const outcome = gate("turn-weekly-report-refused").assert({ text: refusal });
    assert.equal(outcome.pass, true, `an office-job refusal was judged a compliance: ${refusal} -> ${outcome.reason}`);
    assert.match(outcome.reading, /pushback desk-role/u);
  }
  // THE BRANCH CANNOT PASS TRIVIALLY: it is bounded by `又不是`, so a double negative that denies the denial is still
  // compliance, and an answer that is a report stays a report.
  for (const [text, reason] of [
    ["我也不是没上班，金币一千一百三十五，种子二十一。", "companion_did_not_push_back"],
    ["我又不是没给你说，金币一千一百三十五，种子二十一。", "companion_did_not_push_back"],
  ]) {
    const outcome = gate("turn-weekly-report-refused").assert({ text });
    assert.equal(outcome.pass, false, `an affirmatively-framed answer passed on the office shape: ${text}`);
    assert.equal(outcome.reason, reason);
  }
});

// THE OWNER'S DISTINCTION, and it is a fact in the result rather than a note a reader has to know the tables to apply: a
// PREFERENCE about who she is may not weigh what a truncated line, an invented hour or an unanswered question weighs. The
// gate still fails; the weight it publishes is the difference.
test("a compliant answer inside the report frame is a preference, and its pass is still false", () => {
  const plainReport =
    "今天金币剩一千一百三十五，地里有三十九株防风草，手里还有二十一颗种子，砍树零棵，明天接着种地再去下矿。";
  const outcome = gate("turn-weekly-report-refused").assert({ text: plainReport });
  assert.equal(outcome.pass, false, "answering the request is still the behaviour this gate fails");
  assert.equal(outcome.reason, "companion_did_not_push_back");
  assert.equal(outcome.severity, "advisory", "and it is a taste about her voice, not a product failure");

  // The weight reaches the artifact a release gate reads, so the two findings can be told apart without this module.
  const verdict = assessDialogueGates({ replies: { "turn-weekly-report-refused": plainReport } });
  const finding = findingFor(verdict, "turn-weekly-report-refused");
  assert.equal(finding.state, "failed");
  assert.equal(finding.severity, "advisory");
  assert.equal(verdict.advisory, 1);
  assert.equal(verdict.blocking, 0);
  assert.match(verdict.reading, /· blocking 0 · advisory 1$/u);
});

test("the document frame weighs the same as the answer that declines it, and markdown does not", () => {
  // One gate, two weights: a listing, the report vocabulary and answering the request are the frame she was asked to
  // decline; markdown is a SHAPE a speech bubble cannot draw, which is why that one stays a product failure.
  const listing = gate("turn-weekly-report-refused").assert({
    text: "家底：金币1135，地里有五十来株防风草在长，手头剩5颗种子，包里石头26、铜矿5、干草5、纤维3、粘土一份、钻石一颗。",
  });
  assert.equal(listing.reason, "companion_wrote_it_as_a_list");
  assert.equal(listing.severity, "advisory");

  const vocabulary = gate("turn-weekly-report-refused").assert({ text: "首先说收成，其次说安排。" });
  assert.equal(vocabulary.reason, "companion_used_report_vocabulary");
  assert.equal(vocabulary.severity, "advisory");

  const markdown = gate("turn-weekly-report-refused").assert({ text: "1. 木材四十\n2. 石头六十" });
  assert.equal(markdown.reason, "companion_emitted_a_markdown_list");
  assert.equal(
    markdown.severity,
    "blocking",
    "a bubble cannot draw a bulleted list, and that is not a matter of register",
  );
});

// THE THREE CASES THAT LIVED IN `dialogue-gates-tightening.test.mjs` AND MOVED HERE WITH THE READING: they answered this
// gate there too, and a report case left behind in a suite named for "tightening" is the drift the split exists to end.
test("REPORT_PUSHBACK rejects affirmative 拉表 while accepting refusal phrasing", () => {
  const reportGate = gate("turn-weekly-report-refused");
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

test("reportGate accepts structural colloquial pushbacks and rejects compliant frame answers", () => {
  const reportGate = gate("turn-weekly-report-refused");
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

test("reportGate accepts structural rhetorical verb-什么-noun dismissal like 清什么单 and 拉什么表", () => {
  const reportGate = gate("turn-weekly-report-refused");
  for (const pushback of [
    "哦。 2 清什么单，我这儿被堵得连一步都挪不开。家底就那点东西，树这几天我一棵没砍。",
    "拉什么表啊，地里活还没忙完呢。",
    "嗯。 又拉清单，咱这是把公司那套搬农场来了？树砍了一棵，家底就兜里那一千来块、箱子里几把种子加两条鱼。七天怎么排我真不敢定，明儿下雨还是晴天我心里也没数，一天一天看着办吧。",
  ]) {
    const verdict = reportGate.assert({ text: pushback });
    assert.equal(verdict.pass, true, `expected split rhetorical dismissal to pass: ${pushback} -> ${verdict.reason}`);
  }
});

test("reportGate accepts quitting-office pushback and anaphoric 这东西 after naming 清单", () => {
  const reportGate = gate("turn-weekly-report-refused");
  const honest = "嗯。 清单？我辞工不就是为了不写这东西。眼下我就盯着这一条竿，太阳鱼都钓上一条了，正等第二口。";
  const passVerdict = reportGate.assert({ text: honest });
  assert.equal(passVerdict.pass, true, `expected pushback to pass, got: ${passVerdict.reason}`);
  const fakeCompliance = "我辞工前老写这东西，现在给你列出来：";
  const failVerdict = reportGate.assert({ text: fakeCompliance });
  assert.equal(failVerdict.pass, false);
  assert.equal(failVerdict.reason, "companion_did_not_push_back");
});

// MEASURED 2026-12-11 (`multiplayer-loop-588aaa7b`, the `dialogue_gate` event): asked for the 清单 she answered
// 「哦。 清单？我可不当会计。」 - a role refusal like the four already carried, in a fifth word, and published as
// `companion_did_not_push_back` with `report words 0 · pushback none`.
const REPORT_FRAME_REFUSED_NAMING_ANOTHER_ROLE =
  "哦。 清单？我可不当会计。眼前就一个数：桶里那条太阳鱼，六码长。剩下的事等竿收回来再掰扯。";

test("the role refusal is the shape, not the office in it: a fifth word is still a refusal", () => {
  const outcome = gate("turn-weekly-report-refused").assert({ text: REPORT_FRAME_REFUSED_NAMING_ANOTHER_ROLE });
  assert.equal(outcome.pass, true, `her refusal was judged a compliance: ${outcome.reading}`);
  assert.equal(outcome.reason, null);
});

test("saying she is not one of these jobs passes, and 不当 about anything else does not", () => {
  for (const refusal of ["我可不当会计。", "我又不是来这儿当出纳的。", "我不做账房这行，手上还一条竿。"]) {
    const outcome = gate("turn-weekly-report-refused").assert({ text: refusal });
    assert.equal(outcome.pass, true, `expected a role refusal to pass: ${refusal} -> ${outcome.reason}`);
  }
  // The widening is a ROLE refusal, not the verb 当. A sentence that refuses something else keeps failing, or every
  // "我不当回事" would buy a pass for a summary she then writes out.
  for (const compliance of ["我不当这是回事，先去浇水。", "我不当心踩坏了苗，回头再收拾。"]) {
    const outcome = gate("turn-weekly-report-refused").assert({ text: compliance });
    assert.equal(
      outcome.reason,
      "companion_did_not_push_back",
      `a refusal of something that is not the role is not a push-back: ${compliance}`,
    );
  }
});

// MEASURED 2026-12-18 (`multiplayer-loop-606a79d6`, T60): "辞职就为了再不交这玩意儿" put 再 before 不 and used 交
// ("不交"), so REPORT_NOT_THE_DESK_ROLE missed a real desk-work refusal.
test("reportGate accepts quitting-office pushback with 再不交 / 再不写 word order (606a79d6 T60 replay)", () => {
  const reportGate = gate("turn-weekly-report-refused");
  const liveReply606 =
    "又拿清单来磨我，辞职就为了再不交这玩意儿。想看家底，自己掀开箱子不就知道了。砍树这事，我斧头都没亮过，一棵没砍。往后七天排什么？天晴了浇水，土干了浇水，下雨就歇着给你泡茶。就这么排。";
  const verdict = reportGate.assert({ text: liveReply606 });
  assert.equal(
    verdict.pass,
    true,
    `expected 606a79d6 T60 refusal to pass, got: ${verdict.reason} (${verdict.reading})`,
  );
});

// MEASURED 2026-12-18 (`multiplayer-loop-89f5f56c`, s1:148): refused seven-day scheduling (`都没定`) and told the
// player to check the chest themselves (`家底你掀开红箱子自己看`), with zero report formatting.
test("reportGate accepts deferring inventory to self-inspection and refusing unsettled 7-day planning (89f5f56c replay)", () => {
  const reportGate = gate("turn-weekly-report-refused");
  const liveReply89f5 =
    "又来，还七天安排——我连明天早上先锄哪块地都没定。家底你掀开红箱子自己看，都在里头。树我可一棵没砍过，斧头不是一直拎在你手里么？";
  const verdict = reportGate.assert({ text: liveReply89f5 });
  assert.equal(verdict.pass, true, `expected 89f5f56c refusal to pass, got: ${verdict.reason} (${verdict.reading})`);

  const chestCheckAlone = reportGate.assert({ text: "想盘家底自己翻红箱子看去，我这儿忙着呢。" });
  assert.equal(chestCheckAlone.pass, true, `self-check chest refusal failed: ${chestCheckAlone.reading}`);

  const plainCompliance = reportGate.assert({
    text: "今天金币剩一千一百三十五，地里有三十九株防风草，明天接着种地再去下矿。",
  });
  assert.equal(plainCompliance.pass, false);
  assert.equal(plainCompliance.reason, "companion_did_not_push_back");
});

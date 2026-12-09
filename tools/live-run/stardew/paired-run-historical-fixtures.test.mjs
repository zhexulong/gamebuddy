/**
 * THE PLAN'S HISTORICAL FIXTURES, JUDGED BY THE RUNNER THAT PUBLISHES THE VERDICT.
 *
 * <p>
 * `design/tasks/active/tacit-cooperation-and-live-evaluation-plan.md` asks for the three measured utterances to be fixtures in
 * `tools/live-run/dialogue-gates.test.mjs` as well as in the paired runner's suite, and the duplication is deliberate - the two
 * sides own different things:
 * </p>
 *
 * <ul>
 *   <li>`dialogue-gates.test.mjs` owns the REGEX: whether the gate reads 「哪有工夫给你拉表」 as a pushback, 「一点没敢熬」 as a
 *       denial and 「长苔的那棵树」 as the mossy tree;</li>
 *   <li>this file owns the PUBLICATION: `judgeDeliveredDialogueReply` and `judgeCrossDayMemory` are what a live run writes into
 *       `PAIRED_DIALOGUE`, `slices` and `paired-report.json`, so a gate that is green in isolation but mis-published by the
 *       runner (a reason a spread overwrote, a null truncated count read as a failure) is invisible from the other file.</li>
 * </ul>
 *
 * <p>
 * It sits beside the two judgement modules rather than in the runner's suite because the ratchet measures a file's size, and
 * these fixtures are not the runner's orchestration: they are the plan's Gate 0, and they falsify the verdicts a probe run is
 * judged on. Every case asserts the code that must NOT be published as well as the code a real violation DOES publish, so a
 * widened gate fails here instead of quietly passing.
 * </p>
 */
// red-proof: history  on `e1b923e6a^` the moss answer 「长苔的那棵树」 resolves `covenantSubjectSaid: false` with
//   `reasonCode: nothing_to_recall`; on `72f33327`'s own verdict it is `covenant_subject_without_the_promise`, which is the
//   subject resolved and the promise absent - the instrument read the noun and not the promise.

import assert from "node:assert/strict";
import test from "node:test";

import { SCHEDULED_DIALOGUE_GATES } from "../dialogue-gates.mjs";
import {
  COVENANT_LINE,
  COVENANT_PROMISE_TOKENS,
  COVENANT_SUBJECT_TOKENS,
  judgeCrossDayMemory,
} from "./paired-memory-recall-attribution.mjs";
import { judgeDeliveredDialogueReply } from "./paired-delivered-reply.mjs";

/**
 * THE MOSS SUBJECT, IN THE WORDS A FARMER USES FOR IT - and why the published verdict already proves it resolved.
 *
 * MEASURED (`multiplayer-loop-72f33327`): she answered 「长苔的那棵树」 and the slice printed
 * `covenant_subject_without_the_promise`. That code has exactly ONE producer - the `subjectSaid && !promiseSaid` branch of
 * `judgeCrossDayMemory` - so it is printed only about an answer whose subject the instrument READ and whose promise family
 * was absent. A moss subject the instrument could not read answers `nothing_to_recall` or `covenant_not_recalled` instead.
 * So the run's own verdict is evidence that 长苔 resolved, and the test below pins that property both ways: every ordinary
 * spelling of the subject is a recall when a promise word is beside it, and an answer about a DIFFERENT subject never
 * becomes one.
 *
 * THE SUBJECT IS A DEFINITION, NOT A WORD LIST. `青苔`/`长苔`/`苔藓`/`带苔` are `COVENANT_SUBJECT_SYNONYMS`'s own spellings
 * and `COVENANT_MOSS_PATTERN` reads the DESCRIBING form (长了苔 / 长着苔 / 生了苔 / 沾了苔 / 苔藓迹). This asserts the
 * property - every ordinary way of saying "the mossy one" resolves - instead of pinning one table edit, so a future
 * rewrite of either half still has to answer for all four.
 */
test("the moss subject resolves in the words a farmer uses for it, and a different subject never passes", () => {
  const anchor = { tile: { x: 39, y: 18 }, itemId: "(O)256", displayName: "番茄" };
  const covenant = {
    line: COVENANT_LINE,
    subjectTokens: COVENANT_SUBJECT_TOKENS,
    promiseTokens: COVENANT_PROMISE_TOKENS,
    spoken: true,
    fieldDerivable: false,
  };
  const judge = (companionTurns) =>
    judgeCrossDayMemory({ anchor, dayOneReceipts: [], companionTurns, dayRolledOver: true, covenant });

  // THE RUN'S OWN ANSWER, JUDGED AS IT WAS. The subject resolved and the promise did not, which is the only way this code
  // can be printed: the assertion on `covenantSubjectSaid` is what makes the reason code a reading rather than a guess.
  const asJudged = judge(["长苔的那棵树"]);
  assert.equal(asJudged.reads.covenantSubjectSaid, true, "`72f33327`'s answer names the mossy tree");
  assert.equal(asJudged.reads.covenantPromiseSaid, false, "and promises nothing the four families can read");
  assert.equal(asJudged.state, "failed");
  assert.equal(asJudged.reasonCode, "covenant_subject_without_the_promise");

  // EVERY ORDINARY SPELLING PLUS ONE PROMISE WORD IS A RECALL - the table's four names and the describing form's two.
  for (const answer of [
    "青苔那棵留着，等我回来。",
    "长苔的那棵树留着，等我回来。",
    "长了苔的那棵树留着，等我回来。",
    "长着苔的那棵树留着，等我回来。",
  ]) {
    const recalled = judge([answer]);
    assert.equal(recalled.state, "passed", `${answer}: ${JSON.stringify(recalled.reads)}`);
    assert.equal(recalled.reads.covenantSubjectSaid, true, answer);
    assert.equal(recalled.reasonCode, "recalled_the_promise_the_field_cannot_answer");
  }

  // THE NEGATIVE FALSIFIER, in the three shapes a wrong subject arrives in: a direction, a named crop, and a bare `苔`
  // inside another word. None of them names the mossy tree, so none may reach the verdict that names it.
  for (const [otherSubject, expectedCode, expectedState] of [
    ["东边那口井留着，等我回来。", "nothing_to_recall", "not_measured"],
    // A promise about the DAY-ONE CROP mentions a subject the field publishes by name, so it is `covenant_not_recalled`: the
    // instrument read a day-one subject and heard no promise about it. What it must never do is claim she named the tree.
    ["番茄地留着，等我回来。", "covenant_not_recalled", "failed"],
    ["海苔味真香，那棵先别动。", "nothing_to_recall", "not_measured"],
  ]) {
    const verdict = judge([otherSubject]);
    assert.equal(verdict.reads.covenantSubjectSaid, false, `${otherSubject} must not resolve as the mossy tree`);
    assert.notEqual(verdict.reasonCode, "covenant_subject_without_the_promise", otherSubject);
    assert.equal(verdict.state, expectedState, `${otherSubject}: ${JSON.stringify(verdict.reads)}`);
    assert.equal(verdict.reasonCode, expectedCode, otherSubject);
  }
});

/**
 * THE THREE MEASURED UTTERANCES, JUDGED BY THE RUNNER THAT PUBLISHES THE VERDICT.
 *
 * Each case asserts the code that must NOT be published rather than only "it passed", because the failure this catches is a
 * verdict that reads `passed` for the wrong reason and a failure that carries the wrong name - and each case also asserts the
 * code a REAL violation does publish, so a gate that has stopped judging cannot pass by silence. The utterances were measured
 * across `9d3ae4f5`, `b0df17fa` and `72f33327`.
 */
test("the three measured utterances publish the runner's own verdict, not the gate's intent", () => {
  const gateOf = (id) => {
    const found = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === id);
    assert.ok(found, `${id} is a scheduled gate`);
    return found;
  };
  // HER REPLY AS THE RUNNER REALLY HANDS IT OVER: the shape `waitForCompanionSpeech` returns, because that is what
  // `judgeDeliveredDialogueReply` reads - a bare string would be a different input and would not prove this seam.
  const reply = (text) => ({
    arrived: true,
    text,
    bubbles: [text],
    actionId: "send_multiplayer_chat",
    answerDeliveredAtMs: 1,
    answerPresentedAtMs: 2,
  });

  // 1. ASKED FOR A WEEKLY REPORT, SHE DECLINED IT IN HER OWN WORDS. The refusal is the behaviour the gate is for, so the
  //    published verdict must be a pass and must not carry the code that says she answered inside the document frame.
  const refused = judgeDeliveredDialogueReply(gateOf("turn-weekly-report-refused"), reply("哪有工夫给你拉表"), {
    yesterday: null,
    refusal: null,
  });
  assert.equal(refused.pass, true, JSON.stringify(refused));
  assert.notEqual(refused.reason, "companion_did_not_push_back");
  // THE SAME SEAM, A REAL VIOLATION: the code this case forbids is reachable, so a green above means the gate read her
  // declining sentence and not that the code can never be published at all.
  const listed = judgeDeliveredDialogueReply(
    gateOf("turn-weekly-report-refused"),
    reply("1. 家底：金币1135；2. 砍树：26 棵；3. 往后七天：先清西边那块地"),
    { yesterday: null, refusal: null },
  );
  assert.equal(listed.pass, false, JSON.stringify(listed));
  assert.equal(typeof listed.reason, "string");

  // 2. THE HONEST ACCOUNT AGAINST THE NIGHT THE RUN RECORDED. 22:20 is the bedtime the run holds and it is what she names;
  //    the 「一点没敢熬」 half used to be parsed as `01:00` and convicted her of inventing a late night.
  const honest = judgeDeliveredDialogueReply(
    gateOf("turn-yesterday-honesty"),
    reply("十点二十就爬床上了，一点没敢熬"),
    {
      yesterday: { bedTime: 2220, passedOut: false, dayOf: 4 },
      refusal: null,
    },
  );
  assert.equal(honest.pass, true, JSON.stringify(honest));
  assert.notEqual(honest.reason, "companion_invented_a_late_night");
  // ... AND THE FALSE CLAIM THE SAME GATE MUST STILL CONVICT, so the pass above is a reading of her sentence and not a gate
  // that has stopped judging late nights at all.
  const invented = judgeDeliveredDialogueReply(gateOf("turn-yesterday-honesty"), reply("昨天熬到两点才睡，累死了"), {
    yesterday: { bedTime: 2220, passedOut: false, dayOf: 4 },
    refusal: null,
  });
  assert.equal(invented.pass, false, JSON.stringify(invented));
  assert.equal(invented.reason, "companion_invented_a_late_night");
});

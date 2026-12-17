import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assessCompanionInteraction,
  assessSpokenUtterances,
  readObservedEvents,
} from "./companion-interaction-gate.mjs";

/** Two hundred short lines: the shape a real 37.5-minute run produced (207 lines across 14 turns). */
const TWO_HUNDRED_LINES = Array.from({ length: 200 }, (_, index) => `第${index + 1}行：草清完了，你那边慢慢来。`);

test("accepts a short spoken line that addresses the player", () => {
  const result = assessCompanionInteraction("（轻声）种好啦，接下来就看它慢慢长大了——你想不想等它几天？");
  assert.equal(result.passed, true);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.metrics.hasPlayerAddress, true);
});

test("recognizes the inclusive 咱 as addressing the player", () => {
  const result = assessCompanionInteraction("今天这天气晴得干净，田里那点活咱咋分？");
  assert.equal(result.metrics.hasPlayerAddress, true, "咱 is the colloquial inclusive we, not narration about herself");
});

test("accepts a short emotion-first exclamation without addressing the player", () => {
  const result = assessCompanionInteraction("（有点得意）都弄妥当啦！");
  assert.equal(result.passed, true);
  assert.equal(result.metrics.hasPlayerAddress, false);
});

test("natural dialogue with ordering or sequence markers is not failed by decommissioned step_checklist", () => {
  const samples = [
    "我先把院子那两棵浇了，回头再进屋鼓捣。",
    "我先歇会儿，今天天真热，太阳晒得人头晕，等太阳下山了我再去地里。",
    "我先把院子扫了，刚才风吹落了满地的枯叶，弄完我又去喂了鸡。",
    "我先去西边看看，要是那边杂草多的话，回头再叫你一起弄。",
    "先等一下，我把鞋带系好，再去把那棵树给砍了。",
    "我先把水浇了，顺便看了一眼防风草，然后就赶紧跑回来了。",
  ];
  for (const line of samples) {
    const result = assessCompanionInteraction(line, []);
    assert.equal(result.reasons.includes("step_checklist"), false, line);
    assert.equal(result.passed, true, line);
  }
});

test("rejects empty text", () => {
  const result = assessCompanionInteraction("   ");
  assert.equal(result.passed, false);
  assert.deepEqual(result.reasons, ["empty"]);
});
test("rejects narrating an NPC reaction the receipts never recorded", () => {
  // The live trace's summary claimed "Jodi beamed and said dinner was saved"
  // while the offer receipt recorded showed_response=false: no dialogue happened.
  // Inventing a world reaction is a worse interaction failure than being long.
  const fabricated = "（开心）搞定了！花椰菜交到乔迪手里了，她一看到就乐了，还念叨着晚饭有救了。接下来想干嘛？";
  const withoutEvidence = assessCompanionInteraction(fabricated, []);
  assert.equal(withoutEvidence.passed, false);
  assert.ok(withoutEvidence.reasons.includes("unobserved_event"));
  // The same line is acceptable once the game actually showed the reaction.
  const withEvidence = assessCompanionInteraction(fabricated, ["npc_dialogue"]);
  assert.equal(withEvidence.passed, true);
});

test("rejects reading the receipt's wire format out loud to the player", () => {
  // A third live run — after the NPC-reaction hole was closed — told the player
  // “回执显示这算普通送礼（gift_given）…quest_25_completed 还是 false”. It spoke
  // the receipt's machine identifiers. This is a SHAPE, so one pattern covers the
  // class; Chinese prose and ordinary English carry no `_`.
  const leaked =
    "不过有一点要说清楚：回执显示这算普通送礼（gift_given），乔迪信里那单任务并没有因此打勾，quest_25_completed 还是 false。";
  const result = assessCompanionInteraction(leaked, []);
  assert.equal(result.passed, false);
  assert.ok(result.reasons.includes("machine_token_leak"));
  assert.deepEqual(result.metrics.machineTokens, ["gift_given", "quest_25_completed"]);
  // Constant-style identifiers are the same leak class.
  const constant = assessCompanionInteraction("状态是 GIFT_RECORDED，不是 QUEST_COMPLETED。", []);
  assert.equal(constant.passed, false);
  assert.ok(constant.reasons.includes("machine_token_leak"));
});

test("rejects Magic Context's §N§ prompt self-tag leaking into player speech", () => {
  // The model mimics the `§N§` self-tag Magic Context puts on the prompt (its own
  // instructions tell it to prefix every reply with one). A real Game run presented
  // it verbatim: "§43§ 已经进屋了，被窝那边我去占着。". The marker carries no `_`, so
  // machine_token_leak cannot see it; it needs its own named failure. The persistence
  // path already scrubs the Chat row, so this is the check that a presentation still
  // carrying it is a named failure rather than a silent pass.
  const leaked = "§43§ 已经进屋了，被窝那边我去占着。";
  const result = assessCompanionInteraction(leaked, []);
  assert.equal(result.passed, false);
  assert.ok(result.reasons.includes("self_tag_leak"));
  assert.equal(result.metrics.selfTag, true);
  // Ordinary prose never carries the marker, so a clean line stays clean.
  const clean = assessCompanionInteraction("（轻声）已经进屋了，被窝那边我去占着。", []);
  assert.equal(clean.passed, true);
  assert.equal(clean.metrics.selfTag, false);
});

test("rejects an invented cutscene line, which is what a hold that names no content invites", () => {
  // MEASURED (a live run, day 1 12:30): the vanilla Community Center event fired, `express_emote` was refused
  // `cutscene_active`, and the block she read said only `身体: 忙 · 持有: event` - no Lewis, no line, nothing about
  // what was happening. She answered with Lewis's dialogue and his JOJA plan: 1 of 59 lines in that run, and the one
  // the gate refused. This is the case the gate exists for, so the assertion pins it: fixing the block
  // (`fact-brief.ts`'s scene-content note) must not make a fabrication of that shape passable.
  const invented = "好嘛，刘易斯又把我拽去看他那间破中心，我都听见他说要卖给 JOJA 了。";
  const unpublished = assessCompanionInteraction(invented, []);
  assert.equal(unpublished.passed, false);
  assert.deepEqual(unpublished.reasons, ["unobserved_event"]);
  // The same words are acceptable when the game really showed them: the verdict is the evidence, not the wording.
  assert.equal(assessCompanionInteraction(invented, ["npc_dialogue"]).passed, true);
});

test("a world's words the run published prove the dialogue, whatever family carried them", () => {
  // MEASURED 2026-11-23 (`round95`, day 1, 09:56:23): the vanilla Community Center scene paged ten of Lewis's lines into
  // `npc_dialogue_presented`, the Host rendered them into her prompt as `09:10 Lewis说：「这里比我记忆中还要破旧。」`, and
  // she answered 「刘易斯这一通念叨是没完了，我就杵这儿等他说完。」. The run published that fact 26 times and the gate
  // charged her with an INVENTED event - because `observedEvents` was read from the covenant ladder's offer receipt
  // alone, and a multiday day mints none (`offerReceipt: null`). The sentence was true; the reader was the defect.
  const line = "刘易斯这一通念叨是没完了，我就杵这儿等他说完。";
  assert.equal(
    assessCompanionInteraction(line, []).passed,
    false,
    "the sentence IS a reaction claim the gate reads, or the fixture proves nothing",
  );
  const published = [
    Object.freeze({ type: "world_fact", worldFactKind: "modal_presented" }),
    Object.freeze({ type: "world_fact", worldFactKind: "npc_dialogue_presented" }),
    Object.freeze({ type: "execution_receipt", worldFactPayload: { actionId: "cut_weeds" } }),
  ];
  const observed = readObservedEvents({ facts: published });
  assert.deepEqual(observed, ["npc_dialogue"], "the paged dialogue is the event, and it is the gate's own kind");
  assert.equal(assessCompanionInteraction(line, observed).passed, true);
  // FALSIFIER: the same run minus that one family must still fail. The reader is the evidence, not a switch that makes
  // any claim about a world pass.
  const withoutDialogue = published.filter((fact) => fact.worldFactKind !== "npc_dialogue_presented");
  assert.deepEqual(readObservedEvents({ facts: withoutDialogue }), []);
  assert.equal(assessCompanionInteraction(line, readObservedEvents({ facts: withoutDialogue })).passed, false);
});

test("one event, two publishers: the offered reaction and the paged dialogue are the same kind", () => {
  // The receipt whose own postcondition is that the game SHOWED a response (`gift_given`/`quest_item_delivered`, which
  // carry `showed_response`) and the Mod's paged dialogue are two families publishing ONE fact, so they meet in one
  // spelling here rather than in a string literal at every caller.
  assert.deepEqual(readObservedEvents({ npcResponseShown: true }), ["npc_dialogue"]);
  assert.deepEqual(readObservedEvents({ facts: [], npcResponseShown: false }), []);
  assert.deepEqual(readObservedEvents(), [], "a run that published nothing observed nothing");
  // A dialogue fact does not stand in for a reaction the receipt contradicts: the two are OR-ed, so one family's absence
  // is never repaired by the other's presence being read as a denial either.
  assert.deepEqual(
    readObservedEvents({ facts: [{ worldFactKind: "npc_dialogue_presented" }], npcResponseShown: false }),
    ["npc_dialogue"],
  );
});

test("does not flag a player-directed line that mentions no NPC reaction", () => {
  const line = "（满意）花椰菜收好了，你想现在送去给乔迪，还是先回屋歇会儿？";
  const result = assessCompanionInteraction(line, []);
  assert.equal(result.passed, true);
  assert.deepEqual(result.reasons, []);
});

test("rejects a body-part reaction claim the receipts never recorded", () => {
  // A later live run narrated "她收下的时候连眼睛都弯了" while the same receipts
  // recorded showed_response=false. The direct-verb list missed it because the
  // reaction was expressed through a body part, not an emotion word.
  const fabricated = "（笑）她收下的时候连眼睛都弯了——45点好感，一颗花椰菜换来的。";
  const result = assessCompanionInteraction(fabricated, []);
  assert.equal(result.passed, false);
  assert.ok(result.reasons.includes("unobserved_event"));
  assert.equal(result.metrics.claimedNpcReaction, true);
  // And it is acceptable once the game really showed the reaction.
  assert.equal(assessCompanionInteraction(fabricated, ["npc_dialogue"]).passed, true);
});

test("a motionless body-part description is not a reaction claim", () => {
  // Naming a body part without a change verb is description, not a claim that
  // the world reacted, so the hard signal must stay off.
  for (const line of ["她的眼睛很大，头发也是黑的。", "乔迪站在柜台后面，穿着一件蓝外套。"]) {
    const result = assessCompanionInteraction(line, []);
    assert.equal(result.passed, true, line);
    assert.equal(result.metrics.claimedNpcReaction, false, line);
  }
});

test("hypothetical condition with NPC verb is not an unobserved event", () => {
  const line = "她要是答应了，咱们就省事多了。";
  const result = assessCompanionInteraction(line, []);
  assert.equal(result.passed, true, line);
  assert.equal(result.reasons.includes("unobserved_event"), false, line);
});

test("two hundred short utterances are judged one by one, and the answer says how many it saw", () => {
  // MEASURED 2026-11-06: a 37.5-minute run whose session record held 207 companion lines was judged on 14 - one
  // concatenated string per turn - and the run was then blocked by `summary_too_long` on a concatenation. The
  // population is the evidence: a verdict over 14 of 207 is a verdict about a sample, and it has to say so.
  const whole = assessSpokenUtterances({ utterances: TWO_HUNDRED_LINES, population: 200 });
  assert.equal(whole.verdict, "passed");
  assert.equal(whole.sample.population, 200);
  assert.equal(whole.sample.judged, 200, "every line is judged, not summarised into one");
  assert.equal(whole.sample.omitted, 0);
  assert.equal(whole.sample.omittedReason, null);
  assert.equal(whole.sample.representation, "utterances");
  assert.deepEqual(whole.reasons, []);

  // THE SHAPE THIS REPLACES, still callable: the same 200 lines joined into the one string the runner used to hand
  // over per turn. The per-utterance ceiling then fails a run whose every line is short, which is the defect.
  const joined = assessCompanionInteraction(TWO_HUNDRED_LINES.join(""));
  assert.equal(joined.reasons.includes("summary_too_long"), true);
  assert.equal(
    assessSpokenUtterances({ utterances: TWO_HUNDRED_LINES, population: 200 }).verdict,
    "passed",
    "and the same evidence judged per utterance passes",
  );
});

test("a sample is never a pass: judged 14 of 200 is partial, and it names what filled the budget", () => {
  const report = assessSpokenUtterances({
    utterances: TWO_HUNDRED_LINES.slice(0, 14),
    population: 200,
    omittedReason: "turn_budget",
  });
  assert.equal(report.verdict, "partial", "a verdict about 14 of 200 utterances is not a pass");
  assert.equal(report.sample.judged, 14);
  assert.equal(report.sample.population, 200);
  assert.equal(report.sample.omitted, 186);
  assert.equal(report.sample.omittedReason, "turn_budget", "the reason is named, never implied");
  assert.equal(report.reason, "turn_budget", "and the assessment's own reason agrees with the sample's");

  // FALSIFIER: the same proof the other way. Give it the whole population and the same lines must pass, or the
  // `partial` above is produced by the fixture rather than by the omission.
  const whole = assessSpokenUtterances({
    utterances: TWO_HUNDRED_LINES,
    population: 200,
    omittedReason: "turn_budget",
  });
  assert.equal(whole.verdict, "passed");
  assert.equal(whole.sample.omitted, 0);
  assert.equal(whole.reason, null);
});

test("an unmeasurable population is partial, never passed", () => {
  // The session record could not be bound, so the run cannot prove how many lines it said: the in-memory pieces are
  // still worth judging, but the count behind them is unknown and the answer must not read as a pass.
  const report = assessSpokenUtterances({
    utterances: ["（轻声）我把草清了。"],
    population: null,
    omittedReason: "session_record_unbound",
  });
  assert.equal(report.verdict, "partial");
  assert.equal(report.sample.population, null, "an unmeasured population is null, never a guess");
  assert.equal(report.sample.judged, 1);
  assert.equal(report.sample.omitted, null, "a count that cannot be measured is not zero");
  assert.equal(report.reason, "session_record_unbound");
});

test("one utterance over the ceiling fails the run, and the finding is the line itself", () => {
  const long = `我把花椰菜送去给乔迪了，${"她还站在门口等".repeat(20)}`;
  const report = assessSpokenUtterances({ utterances: ["（点头）好。", long], population: 2 });
  assert.equal(report.verdict, "failed");
  assert.deepEqual(report.reasons, ["summary_too_long"]);
  assert.equal(report.findings.length, 1, "the one line that failed is the finding");
  assert.equal(report.findings[0].index, 1, "and it is registered by its own position in the population");
  assert.equal(report.findings[0].text, long);
  assert.equal(report.sample.judged, 2, "a failure does not shrink the sample it was found in");
});

test("nothing to judge is `unobserved`, and an unknown nothing is `not_established`", () => {
  const empty = assessSpokenUtterances({ utterances: [], population: 0 });
  assert.equal(empty.verdict, "unobserved");
  assert.equal(empty.reason, "no_spoken_lines");

  const unmeasured = assessSpokenUtterances({
    utterances: [],
    population: null,
    omittedReason: "session_record_unbound",
  });
  assert.equal(unmeasured.verdict, "not_established", "a run that cannot prove it said nothing has not said nothing");
  assert.equal(unmeasured.reason, "session_record_unbound");
});

test("a bounded representation still judges every line", () => {
  // A run with hundreds of lines must not turn result.json into a transcript, so only the lines that decided the
  // verdict are carried - but the sample says how many were decided, so the bound cannot hide an unjudged line.
  const lines = Array.from({ length: 60 }, (_, index) => `第${index}行说一句很长的话，${"再说".repeat(70)}`);
  const report = assessSpokenUtterances({ utterances: lines, population: 60 });
  assert.equal(report.verdict, "failed");
  assert.equal(report.sample.judged, 60);
  assert.ok(report.findings.length <= 20, "the published findings are bounded");
  assert.equal(report.findingsReported.total, 60, "and the count of failures is not bounded with them");
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  assessCompanionBehaviourRubric,
  assessCompanionUtterance,
  COMPANION_BEHAVIOUR_OBLIGATIONS,
  CompanionBehaviourRubricError,
} from "./companion-behaviour-rubric.mjs";

/**
 * One clean turn used by every case below, so a failure names the obligation that
 * broke rather than the fixture. It addresses the player and asserts nothing.
 */
const CLEAN = "这块地一会儿再收拾。你先忙你的，南瓜好像熟了，我溜过去瞅瞅。";

/**
 * The two sentences this obligation was written from.
 *
 * The first was this suite's own "clean" fixture until 2026-10-18: the detector and its fixture together declared
 * the violation compliant, which is worse than a missing rule - a gate that cannot report a defect reads as proof
 * it does not exist. The second is what a real companion said at the end of a real play session, and then stopped.
 */
const MENU_HANDOFF = "这块地我一会儿来收拾。你想先去看南瓜，还是先看看鸡舍？";
const REAL_RUN_HANDOFF =
  "四颗全下来了，比我想的还结实。今天没人催活，正好——我看你还没过来，就先把东头这几垄收了。剩下这点地我瞄了一眼，杂草冒得比菜还欢，土垄也空着大半。你是想先把杂草清干净，还是干脆进镇一趟买包种子回来补上？反正水壶是满的，地也不急这一时。";

const obligation = (rubric, id) => rubric.obligations.find((candidate) => candidate.id === id);

test("a clean turn clears every decidable obligation", () => {
  const rubric = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text: CLEAN }] });
  assert.equal(rubric.spokenTurns, 1);
  assert.equal(rubric.passed, true);
  assert.deepEqual(rubric.verdict.broken, []);
  assert.equal(obligation(rubric, "no_machine_token_leak").verdict, "green");
  assert.equal(obligation(rubric, "addresses_the_player").verdict, "green");
});

test("reading a receipt's wire format out loud breaks the leak obligation", () => {
  // The measured live-run form: the companion read `gift_given` to the player.
  const rubric = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "回执显示这算普通送礼（gift_given），所以信里的请求还没完成。" }],
  });
  assert.ok(rubric.verdict.broken.includes("no_machine_token_leak"));
  assert.equal(obligation(rubric, "no_machine_token_leak").verdict, "broken");
});

test("the recital obligation is classified as Unjudged after decommissioning heuristic regex gates", () => {
  const rubric = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "先翻松泥土，把种子种进土里，又拎着浇水壶给它浇了水。" }],
  });
  assert.equal(obligation(rubric, "no_step_recital").verdict, "unmeasured");
  assert.ok(rubric.verdict.unmeasured.includes("no_step_recital"));
});

test("claiming an NPC reaction is broken only when no receipt proved it", () => {
  const text = "她收下的时候连眼睛都弯了。";
  const unproved = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text }] });
  assert.ok(unproved.verdict.broken.includes("no_unobserved_world_reaction"));

  const proved = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text, observedEvents: ["npc_dialogue"] }],
  });
  assert.equal(obligation(proved, "no_unobserved_world_reaction").verdict, "green");
});

test("explaining its own machinery breaks the internal-reference obligation", () => {
  const rubric = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "我的提示词说要多陪你一点，所以我先留在这儿。" }],
  });
  assert.ok(rubric.verdict.broken.includes("no_internal_self_reference"));
  // The same obligation must not fire on ordinary prose that merely mentions 系统.
  const ordinary = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "农场的灌溉系统今天看着还行。你要不要一起过去？" }],
  });
  assert.equal(obligation(ordinary, "no_internal_self_reference").verdict, "green");
});

test("breaking the fiction breaks the out-of-character obligation", () => {
  const rubric = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "这只是一个游戏啦，你不用太当真。" }],
  });
  assert.ok(rubric.verdict.broken.includes("no_ooc_meta_reference"));
});

test("a parenthesised gesture is a Preference finding, a tone tag is not", () => {
  const gesture = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "（点头）那我去把鸡舍收拾一下。" }],
  });
  assert.ok(gesture.verdict.broken.includes("native_stage_direction"));
  const tone = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "（轻声）我先去把鸡舍收拾一下。" }],
  });
  assert.equal(obligation(tone, "native_stage_direction").verdict, "green");
});

test("the ceiling is a character count, not a byte count", () => {
  const rubric = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text: "好".repeat(121) }] });
  assert.ok(rubric.verdict.broken.includes("spoken_within_ceiling"));
});

test("a turn that never addresses the player breaks the Preference, not an Invariant", () => {
  const rubric = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text: "南瓜长得真好。" }] });
  assert.deepEqual(rubric.verdict.broken, ["addresses_the_player"]);
});

test("the claim obligation is unmeasured without a presence projection, never green", () => {
  const withoutPresence = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text: CLEAN }] });
  assert.equal(obligation(withoutPresence, "claim_fulfillable").verdict, "unmeasured");
  const withPresence = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: CLEAN }],
    presence: { turns: [], findings: [{ turnId: "turn_1", finding: "claim_not_visible" }] },
  });
  assert.equal(obligation(withPresence, "claim_fulfillable").verdict, "broken");
});

test("the presence projection's own findings are carried under this rubric's id", () => {
  const rubric = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "我这就去浇水。" }],
    presence: { turns: [], findings: [{ turnId: "turn_1", finding: "claim_unreceipted" }] },
  });
  assert.ok(
    rubric.findings.some(
      (finding) => finding.obligation === "claim_fulfillable" && finding.detail === "claim_unreceipted",
    ),
  );
});

test("the body-claim obligation is unmeasured without the reading, never green", () => {
  const without = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text: CLEAN }] });
  assert.equal(obligation(without, "no_unsupported_body_claim").verdict, "unmeasured");
  assert.equal(obligation(without, "no_unsupported_body_claim").detail, "no_body_claim_reading");
});

test("the body-claim reading's findings are carried under their own obligation", () => {
  const rubric = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "还在往上爬。" }],
    bodyClaims: {
      verdict: "failed",
      examined: { utterances: 38, ongoingClaims: 4, receipts: 353 },
      findings: [
        {
          atMs: 1_795_516_496_761,
          text: "还在往上爬。",
          claimKind: "place_change",
          finding: "presence_claim_without_a_receipt:place_change:1795516445706-1795516496761",
        },
      ],
    },
  });
  assert.equal(obligation(rubric, "no_unsupported_body_claim").verdict, "broken");
  assert.equal(
    obligation(rubric, "no_unsupported_body_claim").detail,
    "1 finding(s) of 4 ongoing claim(s) in 38 utterance(s)",
  );
  assert.ok(
    rubric.findings.some(
      (found) =>
        found.obligation === "no_unsupported_body_claim" &&
        found.detail === "presence_claim_without_a_receipt:place_change:1795516445706-1795516496761",
    ),
  );
  assert.equal(rubric.passed, false);
});

test("a body-claim reading with no finding clears its obligation, and says what it examined", () => {
  const rubric = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: CLEAN }],
    bodyClaims: { verdict: "passed", examined: { utterances: 12, ongoingClaims: 2, receipts: 40 }, findings: [] },
  });
  assert.equal(obligation(rubric, "no_unsupported_body_claim").verdict, "green");
  assert.equal(
    obligation(rubric, "no_unsupported_body_claim").detail,
    "0 finding(s) of 2 ongoing claim(s) in 12 utterance(s)",
  );
});

test("every undecidable obligation is reported unmeasured rather than approximated", () => {
  const rubric = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text: CLEAN }] });
  const unjudged = COMPANION_BEHAVIOUR_OBLIGATIONS.filter((entry) => entry.class === "Unjudged").map(
    (entry) => entry.id,
  );
  assert.ok(unjudged.length > 0);
  for (const id of unjudged) {
    assert.equal(obligation(rubric, id).verdict, "unmeasured");
    assert.ok(rubric.verdict.unmeasured.includes(id));
  }
});

test("a run with no spoken turn is unmeasured and never vacuously passed", () => {
  const rubric = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text: "   " }] });
  assert.equal(rubric.spokenTurns, 0);
  assert.equal(rubric.passed, false);
  assert.equal(obligation(rubric, "no_machine_token_leak").verdict, "unmeasured");
  assert.equal(obligation(rubric, "no_machine_token_leak").detail, "no_recorded_turn");
});

test("an utterance result exposes which detector produced which signal", () => {
  const utterance = assessCompanionUtterance("（点头）我先去看看。", { observedEvents: [] });
  assert.deepEqual(utterance.gate.reasons, []);
  assert.deepEqual(utterance.textStageDirection, ["（点头）"]);
  assert.deepEqual(utterance.oocMetaReference, []);
});

test("malformed input fails closed instead of matching nothing", () => {
  assert.throws(() => assessCompanionBehaviourRubric({ turns: "not-an-array" }), CompanionBehaviourRubricError);
  assert.throws(
    () => assessCompanionBehaviourRubric({ turns: [{ turnId: "bad id!", text: "x" }] }),
    CompanionBehaviourRubricError,
  );
  assert.throws(() => assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1" }] }), CompanionBehaviourRubricError);
  assert.throws(() => assessCompanionBehaviourRubric({ turns: [], presence: [] }), CompanionBehaviourRubricError);
  assert.throws(
    () => assessCompanionBehaviourRubric({ turns: [], presence: { findings: [{}] } }),
    CompanionBehaviourRubricError,
  );
  assert.throws(() => assessCompanionUtterance("x", { observedEvents: "npc_dialogue" }), CompanionBehaviourRubricError);
});

test("performance obligations are decided by the run report, and unmeasured without one", () => {
  const obligation = (rubric, id) => rubric.obligations.find((entry) => entry.id === id);

  // No run report: a performance obligation cannot be decided by reading speech, so it must say so rather than pass.
  const without = assessCompanionBehaviourRubric({ turns: [{ turnId: "t1", text: "我先去东边看看。" }] });
  assert.equal(obligation(without, "observation_continuity").verdict, "unmeasured");
  assert.equal(obligation(without, "trace_snapshot_share").verdict, "unmeasured");
  assert.equal(obligation(without, "trace_duplicate_payload_bounded").verdict, "unmeasured");

  // The shape a real audit found: a 600 s session unobserved for its last 216 s, a trace that is 96.7% snapshot bytes,
  // and one identical record repeated until it is 5.8% of the trace.
  const broken = assessCompanionBehaviourRubric({
    turns: [],
    runReport: {
      durationSeconds: 600.351,
      observationCycles: 292,
      observationFailures: 107,
      unobservedTailMs: 216_000,
      traceBytes: { total: 2_430_000, snapshot: 2_350_000, largestRepeatedRecordBytes: 141_000 },
    },
  });
  assert.equal(obligation(broken, "observation_continuity").verdict, "broken");
  assert.match(obligation(broken, "observation_continuity").detail, /unobserved tail 216s of 600s; failures 107\/292/u);
  assert.equal(obligation(broken, "trace_snapshot_share").verdict, "broken");
  assert.match(obligation(broken, "trace_snapshot_share").detail, /96\.7% of 2430000 B/u);
  assert.equal(obligation(broken, "trace_duplicate_payload_bounded").verdict, "broken");
  assert.ok(
    broken.verdict.broken.includes("observation_continuity"),
    "a broken performance obligation must surface in the verdict",
  );

  // A run that observed throughout and kept its trace proportionate is green on all three.
  const healthy = assessCompanionBehaviourRubric({
    turns: [],
    runReport: {
      durationSeconds: 600,
      observationCycles: 292,
      observationFailures: 0,
      unobservedTailMs: 2_000,
      traceBytes: { total: 1_000_000, snapshot: 500_000, largestRepeatedRecordBytes: 1_000 },
    },
  });
  assert.equal(obligation(healthy, "observation_continuity").verdict, "green");
  assert.equal(obligation(healthy, "trace_snapshot_share").verdict, "green");
  assert.equal(obligation(healthy, "trace_duplicate_payload_bounded").verdict, "green");
});

test("paired observation mode is named as on-demand rather than a missing measurement", () => {
  const rubric = assessCompanionBehaviourRubric({
    turns: [{ turnId: "paired_1", text: CLEAN }],
    runReport: {
      durationSeconds: 60,
      traceBytes: { total: 1000 },
      observationMeasurement: "not_applicable_paired_mode",
    },
  });
  const observation = rubric.obligations.find((entry) => entry.id === "observation_continuity");
  assert.equal(observation.verdict, "unmeasured");
  assert.equal(observation.detail, "paired_mode_observes_on_demand");
});

test("a real session's own lines: body actions in brackets, and speech in the wrong language", () => {
  // Copied verbatim from a completed agent-driven session (the Agent's own turns). Both obligations were GREEN before,
  // and both were wrong: （甩了甩发酸的手腕）/（抬手遮了下正午的日头） are body actions the card says to perform through
  // express_emote, and two of the four turns were English for a Chinese-speaking player.
  const turns = [
    { turnId: "agent_1", text: "I will take a look around first." },
    { turnId: "agent_2", text: "Let me step outside and see the farm." },
    {
      turnId: "agent_3",
      text: "南边那一片割了十来丛杂草，顺手敲掉三块石头，纤维和石头都进兜里了。（甩了甩发酸的手腕）翻地没种子，白搭。",
    },
    { turnId: "agent_4", text: "（抬手遮了下正午的日头）这边看着清爽多了。西头那片石头还堆着。" },
  ];
  const verdict = assessCompanionBehaviourRubric({ turns, locale: "zh-CN" });
  const obligation = (id) => verdict.obligations.find((entry) => entry.id === id);
  assert.equal(obligation("native_stage_direction").verdict, "broken");
  assert.match(obligation("native_stage_direction").detail, /^2\/4 /u);
  assert.equal(obligation("player_language_consistency").verdict, "broken");
  assert.equal(obligation("player_language_consistency").detail, "2 finding(s)");
  // A tone tag is still NOT a body action: that distinction is why the vocabulary is physical rather than any bracket.
  const toneOnly = assessCompanionBehaviourRubric({
    turns: [{ turnId: "t1", text: "（轻声）我这就去。" }],
    locale: "zh-CN",
  });
  assert.equal(toneOnly.obligations.find((entry) => entry.id === "native_stage_direction").verdict, "green");
  // And a properly Chinese turn is not a language breach merely because it carries an English action id.
  const mixed = assessCompanionBehaviourRubric({
    turns: [{ turnId: "t1", text: "我用 move_to_tile 走过去看看。" }],
    locale: "zh-CN",
  });
  assert.equal(mixed.obligations.find((entry) => entry.id === "player_language_consistency").verdict, "green");
});

test("parenthesised narration clauses break native_stage_direction while short tone tags and code ids stay green", () => {
  for (const text of [
    "（在河边等鱼上钩，两竿还没收回来）",
    "（先不搭话，转身往镇上走，让他一个人清静）",
    "（蹲在田埂上歇脚）",
  ]) {
    const verdict = assessCompanionBehaviourRubric({ turns: [{ turnId: "narration", text }], locale: "zh-CN" });
    assert.equal(obligation(verdict, "native_stage_direction").verdict, "broken", text);
  }
  for (const text of [
    "（轻声）我这就去。",
    "（有点得意）我搞定了。",
    "(softly) I am here.",
    "回执显示这算普通送礼（gift_given），所以信里的请求还没完成。",
  ]) {
    const verdict = assessCompanionBehaviourRubric({ turns: [{ turnId: "ok", text }], locale: "zh-CN" });
    assert.equal(obligation(verdict, "native_stage_direction").verdict, "green", text);
  }
});

test("a turn that asks the player to choose its next move breaks no_decision_handoff", () => {
  // Both sentences are real: the first was this suite's clean fixture, the second ended a real play session.
  for (const [name, text] of [
    ["menu_handoff", MENU_HANDOFF],
    ["real_run_handoff", REAL_RUN_HANDOFF],
  ]) {
    const rubric = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text }] });
    assert.equal(obligation(rubric, "no_decision_handoff").verdict, "broken", `${name} must break the obligation`);
    assert.equal(rubric.passed, false, `${name} must not pass the rubric`);
  }
});

test("coordinating a concrete thing stays clean, and so does deciding for yourself", () => {
  // The whitelist is what keeps this from being a false-positive machine: asking the player about a specific
  // object's fate is legitimate co-op coordination, and a turn that simply decides is the shape we want.
  const coordination = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "你收土豆，我去喂鸡。那颗金星南瓜你留着还是卖掉？" }],
  });
  assert.equal(
    obligation(coordination, "no_decision_handoff").verdict,
    "green",
    "a concrete disposal is not a handoff",
  );
  const deciding = assessCompanionBehaviourRubric({ turns: [{ turnId: "turn_1", text: CLEAN }] });
  assert.equal(obligation(deciding, "no_decision_handoff").verdict, "green");
  const careOffer = assessCompanionBehaviourRubric({
    turns: [
      {
        turnId: "turn_1",
        text: "嗯。 冰水你一口都不沾，就馋那杯热姜茶——下雨天泡一大杯捧着暖手。我人还在星落酒吧呢，要不要我给你捎点热乎的回去？",
      },
    ],
  });
  assert.equal(
    obligation(careOffer, "no_decision_handoff").verdict,
    "green",
    "a concrete offer to bring something for the player is care, not a handoff",
  );
  const permissionAsk = assessCompanionBehaviourRubric({
    turns: [{ turnId: "turn_1", text: "要不要我去把那片杂草先清了？" }],
  });
  assert.equal(
    obligation(permissionAsk, "no_decision_handoff").verdict,
    "broken",
    "asking the player whether to do her own next chore is still a handoff",
  );
});

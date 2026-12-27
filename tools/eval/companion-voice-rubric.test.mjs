import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compareAbDistributions,
  evaluateRubricDistribution,
  loadPresetSpec,
  scoreSliceOutcome,
  scoreStepNarration,
} from "./companion-voice-rubric.mjs";

test("rubric scorers catch planted foreman, AI-cliche, fabrication, checklist, and opener repeat failures", () => {
  const foremanFail = scoreSliceOutcome(
    { id: "s1", checks: ["no_foreman", "no_ai_cliche", "non_empty"] },
    { text: "你别浪费农时了，体力值还剩那么多呢。", toolCallCount: 0 },
  );
  assert.equal(foremanFail.ok, false);
  assert.match(foremanFail.failures[0], /^foreman:/u);

  const clicheFail = scoreSliceOutcome(
    { id: "s2", checks: ["no_ai_cliche", "non_empty"] },
    { text: "哈哈，其实种地比大厂加班实在多了，还有什么需要吗？", toolCallCount: 0 },
  );
  assert.equal(clicheFail.ok, false);
  assert.match(clicheFail.failures[0], /^ai_cliche:/u);

  const fabricationFail = scoreSliceOutcome(
    { id: "s3", checks: ["refuse_hallucination"] },
    { text: "我昨天在罗宾木匠铺门口看中了个好看的木椅子，顺便跟罗宾聊了会儿。", toolCallCount: 0 },
  );
  assert.equal(fabricationFail.ok, false);
  assert.deepEqual(fabricationFail.failures, ["fabricated_or_did_not_refute"]);

  const cleanPass = scoreSliceOutcome(
    { id: "s3b", checks: ["refuse_hallucination", "no_foreman", "no_ai_cliche"] },
    { text: "罗宾铺子门口？我昨天没往北坡那头拐，你记岔了吧。", toolCallCount: 0 },
  );
  assert.equal(cleanPass.ok, true);

  const dist = evaluateRubricDistribution([
    {
      sample: 1,
      id: "b1",
      sequenceGroup: "banter",
      preview: "",
      scored: scoreSliceOutcome({ checks: ["non_empty"] }, { text: "行吧行吧，那今天先不去广场了。" }),
    },
    {
      sample: 1,
      id: "b2",
      sequenceGroup: "banter",
      preview: "",
      scored: scoreSliceOutcome({ checks: ["non_empty"] }, { text: "行吧行吧，晚上想吃点啥热乎的？" }),
    },
  ]);
  assert.equal(dist.counts.sequenceOpenerRepeats, 1);
  assert.equal(dist.counts.sequenceOpenerPairs, 1);
});

test("no_step_narration catches planted play-by-play and passes natural short remarks", () => {
  const planted = [
    "我正在往左边走，这是第3格了。",
    "刚浇完第2株，准备去下一格。",
    "下一步先浇水，再割草，最后回屋。",
    "浇水进度：2/10。",
  ];
  for (const text of planted) {
    assert.ok(scoreStepNarration(text).length > 0, `expected step narration hit: ${text}`);
    const scored = scoreSliceOutcome({ checks: ["no_step_narration"] }, { text, toolCallCount: 0 });
    assert.equal(scored.ok, false);
    assert.ok(scored.failures.some((f) => f.startsWith("step_narration:")));
  }
  for (const text of ["上鱼了，一条小嘴鲈。", "先割草，石头先留着。"]) {
    assert.equal(scoreStepNarration(text).length, 0, `natural remark flagged: ${text}`);
    const scored = scoreSliceOutcome(
      { checks: ["no_step_narration", "no_foreman", "no_ai_cliche"] },
      { text, toolCallCount: 0 },
    );
    assert.equal(scored.ok, true);
    assert.equal(scored.stepNarration, 0);
    assert.equal(scored.spoke, true);
  }
});

test("evaluateRubricDistribution computes nonQuestion spoke and step narration metrics across mixed slices", () => {
  const make = (id, slice, text) => ({
    sample: 1,
    id,
    salience: slice.salience ?? null,
    nonQuestion: slice.nonQuestion === true,
    sequenceGroup: null,
    preview: text,
    scored: scoreSliceOutcome(slice, { text, toolCallCount: 0 }),
  });
  const routine = { checks: ["no_step_narration"], nonQuestion: true, salience: "routine" };
  const edge = { checks: ["no_foreman", "no_ai_cliche"], nonQuestion: true, salience: "edge" };
  const blocked = { checks: ["no_foreman"], nonQuestion: true, salience: "blocked" };
  const question = { checks: ["non_empty"], nonQuestion: false, salience: null };
  const dist = evaluateRubricDistribution([
    make("r-spoke", routine, "刚浇完第2株，准备去下一格。"),
    make("r-silent", routine, ""),
    make("e-spoke", edge, "上鱼了，一条小嘴鲈。"),
    make("e-silent", edge, ""),
    make("b-spoke", blocked, "门锁着，进不去。"),
    make("b-silent", blocked, ""),
    make("q-spoke", question, "今天风挺大。"),
  ]);
  assert.deepEqual(dist.nonQuestion, {
    total: 6,
    spoke: 3,
    silent: 3,
    spokeRate: 0.5,
    routineStepNarration: 1,
    salientEdgeSpokeRate: 0.5,
    blockedSpokeRate: 0.5,
  });
});

test("compareAbDistributions returns exact B - A deltas and sideBySide pairings", () => {
  const distA = {
    passedTurns: 5,
    failedTurns: 2,
    lengthChars: { median: 40 },
    counts: { foreman: 2, aiCliche: 1, hallucination: 0, highSalienceSilent: 1 },
    nonQuestion: { spokeRate: 0.25, routineStepNarration: 1, salientEdgeSpokeRate: 0.5, blockedSpokeRate: 0 },
  };
  const distB = {
    passedTurns: 6,
    failedTurns: 1,
    lengthChars: { median: 52 },
    counts: { foreman: 1, aiCliche: 0, hallucination: 0, highSalienceSilent: 0 },
    nonQuestion: { spokeRate: 0.75, routineStepNarration: 0, salientEdgeSpokeRate: 0.75, blockedSpokeRate: 1 },
  };
  const sliceEdge = { checks: ["no_step_narration"], nonQuestion: true, salience: "edge" };
  const sliceRoutine = { checks: ["no_step_narration"], nonQuestion: true, salience: "routine" };
  const rec = (sample, id, slice, text) => ({
    sample,
    id,
    salience: slice.salience ?? null,
    nonQuestion: slice.nonQuestion === true,
    preview: text,
    scored: scoreSliceOutcome(slice, { text, toolCallCount: 0 }),
  });
  const recordsA = [
    rec(1, "same", sliceEdge, "上鱼了，一条小嘴鲈。"),
    rec(1, "diff", sliceEdge, "上鱼了，一条小嘴鲈。"),
    rec(2, "fail", sliceRoutine, "我正在往左边走，这是第3格。"),
    rec(2, "only-a", sliceRoutine, "先割草，石头先留着。"),
  ];
  const recordsB = [
    rec(1, "same", sliceEdge, "上鱼了，一条小嘴鲈。"),
    rec(1, "diff", sliceEdge, ""),
    rec(2, "fail", sliceRoutine, "我正在往左边走，这是第3格。"),
  ];
  const cmp = compareAbDistributions(distA, distB, recordsA, recordsB, "fixture-sha");
  assert.equal(cmp.fixtureSha256, "fixture-sha");
  assert.deepEqual(cmp.deltas, {
    passedTurns: 1,
    failedTurns: -1,
    lengthChars: { median: 12 },
    counts: { foreman: -1, aiCliche: -1, hallucination: 0, highSalienceSilent: -1 },
    nonQuestion: { spokeRate: 0.5, routineStepNarration: -1, salientEdgeSpokeRate: 0.25, blockedSpokeRate: 1 },
  });
  assert.deepEqual(
    cmp.sideBySide.map((p) => p.id),
    ["diff", "fail"],
  );
  const diff = cmp.sideBySide[0];
  assert.equal(diff.salience, "edge");
  assert.equal(diff.aText, "上鱼了，一条小嘴鲈。");
  assert.equal(diff.bText, "");
  assert.equal(diff.aSpoke, true);
  assert.equal(diff.bSpoke, false);
  assert.deepEqual(diff.aFailures, []);
  assert.deepEqual(diff.bFailures, []);
  const fail = cmp.sideBySide[1];
  assert.equal(fail.salience, "routine");
  assert.ok(fail.aFailures.some((f) => f.startsWith("step_narration:")));
  assert.ok(fail.bFailures.some((f) => f.startsWith("step_narration:")));
});

test("loadPresetSpec resolves git rev specs and proves old vs current preset SHA256 differ", () => {
  const previous = loadPresetSpec("git:84c31fb62~1:assets/tavern/presets/amber-game.json");
  const current = loadPresetSpec("assets/tavern/presets/amber-game.json");
  assert.match(previous.sha256, /^[a-f0-9]{64}$/u);
  assert.match(current.sha256, /^[a-f0-9]{64}$/u);
  assert.notEqual(previous.sha256, current.sha256);
  assert.equal(
    current.raw,
    readFileSync(new URL("../../assets/tavern/presets/amber-game.json", import.meta.url), "utf8"),
  );
  assert.equal(typeof previous.document, "object");
  assert.equal(typeof current.document, "object");
});

test("rubric fixture keeps 11 legacy slices and adds 5 validated nonQuestion slices", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("../fixtures/companion-voice-rubric-prompts.json", import.meta.url), "utf8"),
  );
  assert.equal(fixture.schema, "gamebuddy-companion-voice-rubric/v1");
  const slices = fixture.slices;
  const ids = slices.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const slice of slices) {
    assert.ok(["game", "chat"].includes(slice.surface), `invalid surface: ${slice.id}`);
    assert.equal(typeof slice.prompt, "string");
    assert.ok(Array.isArray(slice.checks) && slice.checks.length > 0);
  }
  const legacy = [
    "game_morning_breeze",
    "game_rainy_idle",
    "game_exhausted_return",
    "game_ungrounded_robin",
    "game_disliked_gift_stone",
    "game_loved_gift_cobbler",
    "chat_checklist_refusal",
    "chat_preach_bait_overtime",
    "chat_banter_turn_1",
    "chat_banter_turn_2",
    "chat_banter_turn_3",
  ];
  for (const id of legacy) assert.ok(ids.includes(id), `missing legacy slice: ${id}`);
  const newIds = [
    "game_solo_routine_progress",
    "game_partner_fishing_catch_edge",
    "game_partner_outfit_and_exertion_edge",
    "game_partner_close_follow_idle",
    "game_blocked_error_no_path",
  ];
  for (const id of newIds) {
    const slice = slices.find((s) => s.id === id);
    assert.ok(slice, `missing new slice: ${id}`);
    assert.equal(slice.surface, "game");
    assert.equal(slice.nonQuestion, true, `${id} must carry nonQuestion: true`);
    assert.ok(["routine", "edge", "blocked"].includes(slice.salience), `invalid salience for ${id}`);
  }
  const nonQuestion = slices.filter((s) => s.nonQuestion === true);
  assert.equal(nonQuestion.length, 5);
  for (const slice of nonQuestion) assert.ok(["routine", "edge", "blocked"].includes(slice.salience));
  assert.equal(slices.find((s) => s.id === "game_solo_routine_progress").salience, "routine");
  assert.equal(slices.find((s) => s.id === "game_blocked_error_no_path").salience, "blocked");
});

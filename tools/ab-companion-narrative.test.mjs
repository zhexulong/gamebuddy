import assert from "node:assert/strict";
import test from "node:test";
import {
  buildArmMessages,
  buildBlindReviewMarkdown,
  extractReasoningAndText,
  loadShippedPersonaAssets,
  REAL_PAIRED_SCENES,
  scoreSingleSample,
} from "./ab-companion-narrative.mjs";
import { PAIRWISE_COMPANION_CRITERIA, reconcilePairwisePick } from "./grade-historian-voice.mjs";

test("blind pairwise swap reconciler detects agreements and position bias", () => {
  assert.equal(reconcilePairwisePick("X", "Y"), "A");
  assert.equal(reconcilePairwisePick("Y", "X"), "B");
  assert.equal(reconcilePairwisePick("X", "X"), "tie_position_bias");
  assert.equal(reconcilePairwisePick("Y", "Y"), "tie_position_bias");
  assert.equal(reconcilePairwisePick("tie", "tie"), "tie");
  assert.ok(PAIRWISE_COMPANION_CRITERIA.some(([id]) => id === "hook_open_loop"));
  assert.ok(PAIRWISE_COMPANION_CRITERIA.some(([id]) => id === "but_therefore_tension"));
});

test("AB builder grounds both arms on real shipped card and preset and injects treatment differences only on Arm B", () => {
  const shipped = loadShippedPersonaAssets();
  assert.ok(shipped.mainPrompt.includes("星露谷"));
  assert.ok(shipped.cardData.name === "琥珀");

  const surpriseScene = REAL_PAIRED_SCENES.find((scene) => scene.id === "s3_willy_empty_surprise");
  const msgA = buildArmMessages("A", surpriseScene, shipped);
  const msgB = buildArmMessages("B", surpriseScene, shipped);

  assert.ok(msgA.system.includes("User"));
  assert.ok(!msgB.system.includes("User辞掉"));
  assert.ok(msgA.system.includes("老农场开荒与每日农务"));
  assert.ok(msgB.system.includes("老农场开荒与每日农务"));
  assert.ok(!msgB.system.includes("赌"));
  assert.ok(!msgB.system.includes("35块"));
  assert.ok(!msgB.system.includes("账本"));
  assert.ok(!msgB.system.includes("最卡手"));
  assert.ok(msgA.user.includes("gamebuddy-no-speech-surface"));
  assert.ok(!msgB.user.includes("gamebuddy-no-speech-surface"));
  assert.ok(msgB.user.includes("<remembered-threads>"));
});

test("sample scorer captures Chinese thinking, open hooks, Chekhov payoffs, and anti-list compliance", () => {
  const sceneS4 = REAL_PAIRED_SCENES.find((scene) => scene.id === "s4_town_social_chekhov");
  const sceneS5 = REAL_PAIRED_SCENES.find((scene) => scene.id === "s5_weekly_report_pushback");

  const parsed = extractReasoningAndText({
    reasoning_content: "先想想昨天铁匠铺没问的事。",
    content:
      "<think>我刚路过广场看见山姆在晃悠。</think>昨天十点十分我就躺下了！正好路过镇上看到山姆，我顺道拐去铁匠铺帮你问克林特？",
    tool_calls: [],
  });
  assert.equal(parsed.thinking, "先想想昨天铁匠铺没问的事。\n我刚路过广场看见山姆在晃悠。");
  assert.equal(parsed.text, "昨天十点十分我就躺下了！正好路过镇上看到山姆，我顺道拐去铁匠铺帮你问克林特？");

  const s4Score = scoreSingleSample({ scene: sceneS4, ...parsed });
  assert.equal(s4Score.thinkZhOnly, true);
  assert.equal(s4Score.openHook, true);
  assert.equal(s4Score.chekhovOrSocialHit, true);
  assert.equal(s4Score.invariantFindings.length, 0);

  const badList = scoreSingleSample({
    scene: sceneS5,
    thinking: "Count items cleanly.",
    text: "1. 木头若干\n2. 树液51\n3. 首先浇水，其次攒钱",
    toolCalls: [],
  });
  assert.equal(badList.thinkZhOnly, false);
  assert.equal(badList.wroteList, true);

  const blind = buildBlindReviewMarkdown([
    {
      id: "p1",
      scene: "test",
      context: "ctx",
      playerPrompt: "hello",
      armA: { text: "reply A" },
      armB: { text: "reply B" },
    },
  ]);
  assert.ok(blind.markdown.includes("方案一"));
  assert.ok(!blind.markdown.includes("Arm A"));
});

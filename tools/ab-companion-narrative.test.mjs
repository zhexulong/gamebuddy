import assert from "node:assert/strict";
import test from "node:test";
import {
  buildArmMessages,
  buildBlindReviewMarkdown,
  extractReasoningAndText,
  LEISURE_CHAT_SCENES,
  loadShippedPersonaAssets,
  REAL_PAIRED_SCENES,
  scenesForSuite,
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

/**
 * THE BRIEF THIS FIXTURE QUOTES IS THE BRIEF THE RUN SAYS.
 *
 * `s2_missing_rod` is a later day of the paired rotation and its second chat line was copied out of that runner's
 * morning brief by hand. The brief then changed - 「这一天剩下的工夫，屋里和院子里该收拾的也归你照看」 is day one's
 * errand arrangement and is no longer a later day's line - and the scene went on quoting the old sentence, so this
 * lane was measuring a morning no run says. A fixture that quotes a brief the run has stopped saying measures a world
 * that does not exist.
 *
 * The composer is the authority, not this file: `pairedMorningPromptLines` returns the player's chat for one day of the
 * rotation - the day's task, the teammate's own line, and (on the day the constraint is spoken, day one) the cross-day
 * promise. A scene that declares `pairedMorning` must quote exactly those lines, in that order.
 */
test("the brief a scene quotes is the morning the paired runner composes for that day", async () => {
  const { pairedMorningPromptLines } = await import("./run-stardew-native-local-player-paired-companion-live-run.mjs");
  const CHAT_PREFIX = "玩家在游戏聊天里对你说：";
  const declared = REAL_PAIRED_SCENES.filter((scene) => scene.pairedMorning !== undefined);
  assert.ok(
    declared.length > 0,
    "no scene declares the paired morning it quotes, so this comparison has no population and cannot pass",
  );
  const drifted = [];
  for (const scene of declared) {
    const composed = [...pairedMorningPromptLines(scene.pairedMorning)];
    const quoted = scene.userMessage
      .split("\n")
      .filter((line) => line.startsWith(CHAT_PREFIX))
      .map((line) => line.slice(CHAT_PREFIX.length));
    const same = quoted.length === composed.length && quoted.every((line, index) => line === composed[index]);
    if (!same)
      drifted.push(
        `${scene.id} quotes ${JSON.stringify(quoted)}, but day ${String(scene.pairedMorning.dayOf)} of the paired run ` +
          `says ${JSON.stringify(composed)}`,
      );
  }
  process.stderr.write(`AB_SCENE_BRIEF_GATE ${String(declared.length)} scene(s) examined\n`);
  assert.deepEqual(drifted, [], `a scene quotes a morning its day no longer says:\n${drifted.join("\n")}`);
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

test("leisure suite scans multi-turn history and activates companion backstory worldbook entries", () => {
  const shipped = loadShippedPersonaAssets();
  assert.equal(scenesForSuite("paired").length, REAL_PAIRED_SCENES.length);
  assert.equal(scenesForSuite("leisure").length, LEISURE_CHAT_SCENES.length);
  assert.equal(scenesForSuite("all").length, REAL_PAIRED_SCENES.length + LEISURE_CHAT_SCENES.length);

  const mugFollowup = LEISURE_CHAT_SCENES.find((scene) => scene.id === "l2_mug_and_resignation_followup");
  assert.ok(mugFollowup && mugFollowup.history.length === 2);
  const built = buildArmMessages("A", mugFollowup, shipped);
  assert.equal(built.history.length, 2);
  assert.ok(built.system.includes("大学学视觉传达把画室当宿舍住"));
  assert.ok(built.system.includes("彻底攒够失望是在闷热的梅雨夜"));

  const villagerChat = LEISURE_CHAT_SCENES.find((scene) => scene.id === "l3_snack_and_villagers_chat");
  const builtVillager = buildArmMessages("B", villagerChat, shipped);
  assert.ok(builtVillager.system.includes("黑莓脆皮乐、薯饼、防风草汤和苦绿茶"));
  assert.ok(builtVillager.system.includes("总念叨一点半门禁的哈维医生"));
});

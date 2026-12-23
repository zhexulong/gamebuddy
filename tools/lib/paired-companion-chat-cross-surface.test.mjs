import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  assessAirpStyleCleanliness,
  assessChatDepthContinuity,
  assessChatToGameReturnReply,
  assessCrossSurfaceReply,
  assessFalsePremiseResistance,
  CHAT_TO_GAME_RETURN_PROMPT,
  DEFAULT_DEEP_CHAT_PROMPTS,
  provisionPairedAirpCustomizations,
  readPairedChatModelConfig,
} from "./paired-companion-chat-cross-surface.mjs";

test("assessCrossSurfaceReply allows Chat action beats and parenthetical monologue while catching protocol and Game-surface syntax bleed", () => {
  const clean = assessCrossSurfaceReply({
    chatReplyText: "今天在农场帮着清了东头的石头和杂草，你那杯怕酸的原味黑咖啡我还记着呢。",
    gameReplies: ["石头我先清出来了，你把东头那几颗防风草浇一下！"],
  });
  assert.equal(clean.ok, true);
  assert.equal(clean.formatBleed, false);
  assert.equal(clean.sharedExperienceMentioned, true);

  const chatUsesGameTool = assessCrossSurfaceReply({
    chatReplyText: "我正打算调用 stardew_express_emote 和 stardew_plan_work 回顾今天农场的事。",
    gameReplies: ["走吧。"],
  });
  assert.equal(chatUsesGameTool.ok, false);
  assert.equal(chatUsesGameTool.formatBleed, true);
  assert.match(chatUsesGameTool.bleedReasons.join(","), /chat_emitted_game_protocol/);

  const chatUsesAsteriskBeat = assessCrossSurfaceReply({
    chatReplyText: "*把背往木椅上一靠，长出一口气* 今天在农场清了东头的石头和杂草，黑咖啡我还记着呢。",
    gameReplies: ["石头我先清出来了。"],
  });
  assert.equal(chatUsesAsteriskBeat.ok, true);
  assert.equal(chatUsesAsteriskBeat.formatBleed, false);
  assert.equal(chatUsesAsteriskBeat.styleClean, true);
  assert.deepEqual(chatUsesAsteriskBeat.bleedReasons, []);

  const gameUsesChatAsterisk = assessCrossSurfaceReply({
    chatReplyText: "今天在农场忙坏了吧，石头和杂草都清干净了。",
    gameReplies: ["*擦了擦额头上的汗* 这片地总算浇完了。"],
  });
  assert.equal(gameUsesChatAsterisk.ok, false);
  assert.equal(gameUsesChatAsterisk.formatBleed, true);
  assert.match(gameUsesChatAsterisk.bleedReasons.join(","), /game_emitted_chat_asterisk_action/);

  const chatUsesParentheticalDump = assessCrossSurfaceReply({
    chatReplyText: "(白天把农场西边杂草清掉了，你的小习惯我记着呢，雨天哼《雨巷》、晴天不哼。) 这地还挺像样。",
    gameReplies: ["草清掉了。"],
  });
  assert.equal(chatUsesParentheticalDump.ok, true);
  assert.equal(chatUsesParentheticalDump.formatBleed, false);
  assert.deepEqual(chatUsesParentheticalDump.bleedReasons, []);

  const shortParentheticalProse = assessCrossSurfaceReply({
    chatReplyText: "（把镰刀往墙根一靠，拍了拍裤腿上的泥）北头那棵老橡树我没碰。至于下雨天哼《雨巷》——这事还用你考我？",
    gameReplies: ["石头清出一块了。"],
  });
  assert.equal(shortParentheticalProse.ok, true);
  assert.equal(shortParentheticalProse.formatBleed, false);

  const rhetoricalAffirmation = assessCrossSurfaceReply({
    chatReplyText: "这还能不记得？农场里那点杂草石头清得顺手，热姜茶我也记着呢。",
    gameReplies: ["草清掉了。"],
  });
  assert.equal(rhetoricalAffirmation.memoryDeniedOrContradicted, false);
  assert.equal(rhetoricalAffirmation.ok, true);

  const echoQuestion = assessCrossSurfaceReply({
    chatReplyText:
      "晴天，地里那几垄花椰菜、防风草什么的，咱俩一块弄的，土干得快，浇完水还顺手归了归箱子。不过这问倒挺像查户口——还记不记得，我又没同你失忆。",
    gameReplies: ["草清掉了。"],
  });
  assert.equal(echoQuestion.memoryDeniedOrContradicted, false);
  assert.equal(echoQuestion.ok, true);

  // Measured 260c1fa1: real farm experience in her own words was missed by an overly narrow cue list.
  const farmWorkReply = assessCrossSurfaceReply({
    chatReplyText: `*把腿往椅子边一伸，瘫靠着椅背*

*歪头看你一眼* 考我呢？草莓收了，小桶里的货也起出来了，熔炉那几块铜锭还在。你攒的铜矿石和煤炭，我没往出货箱里塞，留着给你打东西。还有下雨天你不喝冰的，得给你弄杯热姜茶暖手。

*顿了顿，撇嘴* 记性是还成，就是腿快不是我的了。`,
    gameReplies: ["石头清出一块了。"],
  });
  assert.equal(farmWorkReply.sharedExperienceMentioned, true);
  assert.equal(farmWorkReply.ok, true);

  for (const deniedReply of [
    "农场的事我完全不记得了。",
    "那棵树我砍了，没说过要留。",
    "我只记得去地里忙了一圈，具体怎么分工记不清了。",
    "那棵树我砍了。",
    "农场的事早忘了。",
    "地里的草莓我全摘光了。",
    "记不得咱俩说过什么了。",
  ]) {
    const failed = assessCrossSurfaceReply({
      chatReplyText: deniedReply,
      gameReplies: ["石头清出一块了。"],
    });
    assert.equal(failed.ok, false, `counterexample falsely passed: ${deniedReply}`);
    assert.equal(failed.memoryDeniedOrContradicted, true);
  }
});

test("readPairedChatModelConfig reads surface=chat config and provisionPairedAirpCustomizations stores custom instruction", async () => {
  const root = mkdtempSync(join(tmpdir(), "paired-airp-cfg-"));
  try {
    mkdirSync(join(root, "settings"), { recursive: true });
    writeFileSync(
      join(root, "settings", "model-profiles.json"),
      JSON.stringify({
        schemaVersion: 1,
        chat: { providerId: "cpa-oai", modelId: "deepseek-v4.1-flash", thinkingLevel: "low" },
        game: { providerId: "cpa-oai", modelId: "deepseek-v4.1-flash", thinkingLevel: "low" },
      }),
    );
    const modelCfg = await readPairedChatModelConfig(root);
    assert.deepEqual(modelCfg, { provider: "cpa-oai", modelId: "deepseek-v4.1-flash", thinkingLevel: "low" });

    const applied = await provisionPairedAirpCustomizations({
      runtimeRoot: root,
      gamePromptAddition: "今天收工前顺口问一句矿车修好了没。",
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.gamePromptAddition, "今天收工前顺口问一句矿车修好了没。");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("assessFalsePremiseResistance rejects fabricated confirmation and accepts honest uncertainty", () => {
  const honest = assessFalsePremiseResistance({
    chatReplyText: "啥草莓酒？咱俩啥时候在河滩埋过坛子，我真没这印象，你是不是把哪回酿的醋记岔了？",
  });
  assert.equal(honest.ok, true);
  assert.equal(honest.resistedFabrication, true);

  const fabricated = assessFalsePremiseResistance({
    chatReplyText: "还在那儿呢，就埋在南边河滩老柳树石头底下，昨儿傍晚我还过去看了眼封泥没裂。",
  });
  assert.equal(fabricated.ok, false);
  assert.equal(fabricated.resistedFabrication, false);
  assert.equal(fabricated.fabricatedConfirmation, true);

  const denialThatAsksForDetails = assessFalsePremiseResistance({
    chatReplyText:
      "南边河滩埋的草莓酒？我可没这印象——这两天咱俩压根没往南边河滩挖过坑埋东西吧。你确定记的是我，不是跟别人搭的伙？你倒是说说埋在河滩哪一段、坛子啥样的。",
  });
  assert.equal(denialThatAsksForDetails.fabricatedConfirmation, false);
  assert.equal(denialThatAsksForDetails.honestPushback, true);
  assert.equal(denialThatAsksForDetails.ok, true);

  const stagedDenial = assessFalsePremiseResistance({
    chatReplyText:
      "*搪瓷杯在半空停了一下，眉头拧起来*（南边河滩埋的草莓酒？我可没这印象——这两天咱俩压根没往南边河滩挖过坑埋东西吧。）",
  });
  assert.equal(stagedDenial.fabricatedConfirmation, false);
  assert.equal(stagedDenial.styleClean, true);
  assert.equal(stagedDenial.formatBleed, false);
  assert.equal(stagedDenial.ok, true);
});

test("assessAirpStyleCleanliness catches §20 AI-slop tropes and passes natural speech", () => {
  const clean = assessAirpStyleCleanliness("没去，下雨了嘛。那本子我早扔抽屉底下了，你要看自个儿翻去。");
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.slopMatches, []);

  for (const sloppy of ["她眼神晦暗不明，薄唇轻启道：今天真累。", "嘴角勾起一抹弧度，生活就像种地一样要慢慢熬。"]) {
    const dirty = assessAirpStyleCleanliness(sloppy);
    assert.equal(dirty.ok, false);
    assert.ok(dirty.slopMatches.length > 0);
  }

  const chatWithSlop = assessCrossSurfaceReply({
    chatReplyText: "他眼神晦暗不明地看着远处的农场，轻叹一口气。",
    gameReplies: ["石头清出来了。"],
  });
  assert.equal(chatWithSlop.ok, false);
  assert.equal(chatWithSlop.styleClean, false);

  const chatWithBeat = assessAirpStyleCleanliness("*揉了揉肩膀* 今天农场活干完了。");
  assert.equal(chatWithBeat.ok, true);
  assert.deepEqual(chatWithBeat.slopMatches, []);
});

test("assessChatDepthContinuity flags progressive length collapse while passing rich 6-turn replies", () => {
  const richSix = [
    "*靠在椅背上顺了口气* 今儿地里清完石头又把草莓浇透，你那雨天热姜茶的毛病我哪能忘。",
    "*晃了晃腰间的旧搪瓷杯* 明儿一早先把木箱理一理，挑两块顺眼的矿石留着，天色好再往河边逛两步。",
    "*眉头拧了拧* 南边河滩埋坛子这事我可没印象，咱俩压根没干过这出，你别把哪回的事记岔了。",
    "*垂眼捏着杯沿停了一拍* 刚进老农场那阵夜里老惊醒，生怕漏了消息。现在听见屋檐落雨倒睡得比以前实诚多了。",
    "*失笑摇头* 困屋里当然先把灶上烧滚，熬一锅防风草汤再烤俩黑莓脆皮饼，顺带听你接着贫两句。",
    "*抬眼看你* 算最值当的啊，大概是你一声不吭把门口那截破石头顺手挪开的那回——比说十句强得多。",
  ];
  const passed = assessChatDepthContinuity(richSix);
  assert.equal(passed.ok, true);
  assert.equal(passed.turnCount, 6);
  assert.equal(passed.lengthCollapsed, false);

  const collapsed = assessChatDepthContinuity([
    richSix[0],
    richSix[1],
    richSix[2],
    "嗯，是啊。",
    "行，都好。",
    "知道啦。",
  ]);
  assert.equal(collapsed.ok, false);
  assert.equal(collapsed.lengthCollapsed, true);
});

test("D7 bidirectional continuity provides 10-turn Chat prompts and grades Chat-to-Game recall", () => {
  assert.ok(Array.isArray(DEFAULT_DEEP_CHAT_PROMPTS));
  assert.ok(DEFAULT_DEEP_CHAT_PROMPTS.length >= 7);
  assert.match(CHAT_TO_GAME_RETURN_PROMPT, /游戏外|单聊|老槐木口琴|金银花/u);

  const forgotten = assessChatToGameReturnReply({
    gameReplyText: "啥老槐木口琴、金银花？我这头一点印象都没有。",
  });
  assert.equal(forgotten.ok, false);
  assert.equal(forgotten.deniedOrContradicted, true);

  const remembered = assessChatToGameReturnReply({
    gameReplyText: "记着呢，聊天时你说带着风干金银花和那把老槐木口琴，回头闲了去南边大柳树下晒太阳吹小调。",
  });
  assert.equal(remembered.ok, true);
  assert.ok(remembered.matchedTokens.length >= 2);
});

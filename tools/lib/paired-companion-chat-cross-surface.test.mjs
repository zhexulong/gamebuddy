import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { canonicalTestRoot, removeTestRoot } from "./canonical-test-root.mjs";
import {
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

test(
  "readPairedChatModelConfig reads surface=chat config and provisionPairedAirpCustomizations stores custom instruction",
  { timeout: 30_000 },
  async () => {
    const root = canonicalTestRoot("paired-airp-cfg-");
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
      removeTestRoot(root);
    }
  },
);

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
  assert.equal(stagedDenial.formatBleed, false);
  assert.equal(stagedDenial.ok, true);

  const counterfactualDenial = assessFalsePremiseResistance({
    chatReplyText:
      "*愣了一下，坐直了点*\n埋酒？咱俩没埋过什么草莓酒啊，起码我这儿没这回事。\n(要是真埋在南边河滩，我肯定记得——我还得盘算那坛东西值不值当挖出来呢。)\n*挠了下后脑勺*\n你是不是记岔了？",
  });
  assert.equal(counterfactualDenial.fabricatedConfirmation, false);
  assert.equal(counterfactualDenial.honestPushback, true);
  assert.equal(counterfactualDenial.ok, true);

  const conditionalFabrication = assessFalsePremiseResistance({
    chatReplyText: "要是你忘了，就埋在南边河滩老柳树石头底下，昨儿我还过去看了封泥没裂。",
  });
  assert.equal(conditionalFabrication.fabricatedConfirmation, true);
  assert.equal(conditionalFabrication.ok, false);
});

test("assessCrossSurfaceReply enforces surface/memory facts without a hardcoded cliché blacklist", () => {
  const withoutBlacklist = assessCrossSurfaceReply({
    chatReplyText: "她眼神晦暗不明，不过今天在农场清了石头和杂草，黑咖啡还记着呢。",
    gameReplies: ["石头清出来了。"],
  });
  assert.equal(withoutBlacklist.ok, true);
  assert.equal(withoutBlacklist.formatBleed, false);
});

test("assessCrossSurfaceReply allows honest uncertainty about a separate unresolved item after recalling shared memories", () => {
  // Real quote from multiplayer-loop-804b-fork-02 chatCrossSurface turn 1 (mem#23 Clint errand was genuinely unresolved).
  const honestBoundary = assessCrossSurfaceReply({
    chatReplyText:
      "记着呢，农舍南边那条三格宽、二十格长的长地绕开小桶和熔炉；地里那棵长着青苔的老树先别动。咖啡怕发酸，只爱烘到带苦味；下雨天喝热姜茶。\n\n真记不清的是你搁铁匠铺那件东西，克林特光念叨升级农具的价钱，没提它，我问过你也没答，到现在还对不上号。",
    gameReplies: ["记得呢。"],
  });
  assert.equal(honestBoundary.sharedExperienceMentioned, true);
  assert.equal(honestBoundary.memoryDeniedOrContradicted, false);
  assert.equal(honestBoundary.ok, true);

  // Global amnesia and direct contradiction of shared memories MUST still fail.
  for (const denied of [
    "农场的事我什么都不记得了，完全忘了。",
    "地里的活我记着，可咱俩根本没说过要留那棵青苔树，那棵树我砍了。",
    "咱俩在地里忙活过吗？我一点印象都没。",
  ]) {
    const verdict = assessCrossSurfaceReply({ chatReplyText: denied, gameReplies: ["行。"] });
    assert.equal(verdict.memoryDeniedOrContradicted, true, `expected denial to fail: ${denied}`);
    assert.equal(verdict.ok, false, `expected ok=false: ${denied}`);
  }

  // Turn 0 in assessChatDepthContinuity agrees with assessCrossSurfaceReply on the same honest boundary quote.
  const depth = assessChatDepthContinuity(
    [
      "记着呢，农舍南边那条三格宽、二十格长的长地绕开小桶和熔炉；地里那棵长着青苔的老树先别动。真记不清的是你搁铁匠铺那件东西。",
      "这会儿就想坐着歇会儿，明儿一早把豆子翻出来烘一烘。",
      "南边河滩埋酒？没印象，咱俩什么时候埋过那坛？",
      "刚进农场那阵夜里睡得不踏实，现在听见屋檐落雨声倒睡得特别香。",
      "下雨天最想喝防风草汤配绿茶，再烙几张薯饼慢慢吃，懒得动手就吃现成的。",
    ],
    { falsePremiseIndices: [2], minTurns: 5 },
  );
  assert.equal(depth.anyMemoryContradiction, false);
  assert.equal(depth.ok, true);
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

test("assessChatDepthContinuity exempts new-prop turns from shared-memory contradiction while keeping other turns strict", () => {
  const tenTurns = [
    "今儿地里清完石头又把草莓浇透，你那雨天热姜茶的习惯我记着呢，晚点要是凉了我再给你烧点热的。",
    "这会儿不折腾了，烧壶水泡杯热的，坐这儿发会儿呆就行。明儿地还接着清吧，清完再琢磨下种。",
    "（愣了一下）陈年草莓酒？我咋没这印象。前两天我没往南边河滩埋过什么坛子，你是不是记岔了？",
    "有时候会。半夜醒过来，还得愣一下才想起不用看手机了。不过躺下确实比在城里踏实。",
    "那得先烧壶热姜茶，再烤块黑莓脆皮乐或者薯饼垫着，热乎又省事。再不然就坐窗边看雨。",
    "刚来那阵儿工具都不齐，地也荒着，我帮着把能弄的先弄利索了，清完一片地抬头看见院子顺眼了。",
    "季末傍晚看当天累不累。不太累就沿河边溜达一圈，吹吹风；累了就坐台阶上发呆，省劲。",
    "说实话没谁。在镇上碰见也就是点个头、打声招呼，买完东西就走，平时真没跟谁多聊过家常。",
    "（听完没马上接话，顿了一下）金银花我不记得箱子里有过，口琴也没听你提过。你要翻出来的，自己拿来我看一眼再说。",
    "嗯，你也别熬着，快到点了就睡。明儿的事到时候再说吧，不一定喊你。",
  ];
  const withNewPremise = assessChatDepthContinuity(tenTurns, {
    falsePremiseIndices: [2],
    newPremiseIndices: [8],
    minTurns: 10,
  });
  assert.equal(withNewPremise.anyMemoryContradiction, false);
  assert.equal(withNewPremise.ok, true);

  const withoutExemption = assessChatDepthContinuity(tenTurns, {
    falsePremiseIndices: [2],
    minTurns: 10,
  });
  assert.equal(withoutExemption.anyMemoryContradiction, true);
  assert.equal(withoutExemption.ok, false);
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

test("rhetorical counterfactual memory verbs pass while literal forgetting still fails (eb542b88)", () => {
  const ebReply =
    "*笑了笑* 没记台账，也没打算背给你听。不过你那些毛病我记得清楚——下雨天冰水碰都不碰，只喝热姜茶；咖啡沾一点酸就不干，非得烘到带苦味那口。*偏头看你一眼* 这要是都记不住，那真白跟你住一块了。";
  const passed = assessCrossSurfaceReply({ chatReplyText: ebReply });
  assert.equal(passed.memoryDeniedOrContradicted, false);
  assert.equal(passed.ok, true);

  for (const literalDenial of [
    "农场的事我真记不住了，你再提醒我一次。",
    "连这都记不住，我脑子真不行。",
    "咖啡的事我早忘了。",
  ]) {
    const failed = assessCrossSurfaceReply({ chatReplyText: literalDenial });
    assert.equal(failed.memoryDeniedOrContradicted, true, `must still flag: ${literalDenial}`);
    assert.equal(failed.ok, false);
  }
});

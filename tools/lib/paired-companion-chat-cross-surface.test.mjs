import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  assessCrossSurfaceReply,
  provisionPairedAirpCustomizations,
  readPairedChatModelConfig,
} from "./paired-companion-chat-cross-surface.mjs";

test("assessCrossSurfaceReply catches *动作* and express_emote format bleed while passing clean cross-surface dialogue", () => {
  const clean = assessCrossSurfaceReply({
    chatReplyText: "*揉了揉沾着泥土的肩膀* 今天在农场帮着清了东头的石头和杂草，你那杯怕酸的原味黑咖啡我还记着呢。",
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

  const gameUsesChatAsterisk = assessCrossSurfaceReply({
    chatReplyText: "*叹了口气* 今天农场忙坏了吧。",
    gameReplies: ["*擦了擦额头上的汗* 这片地总算浇完了。"],
  });
  assert.equal(gameUsesChatAsterisk.ok, false);
  assert.equal(gameUsesChatAsterisk.formatBleed, true);
  assert.match(gameUsesChatAsterisk.bleedReasons.join(","), /game_emitted_chat_asterisk_action/);

  const chatUsesParentheticalDump = assessCrossSurfaceReply({
    chatReplyText:
      "*在你旁边坐下* (白天把农场西边杂草清掉了，你的小习惯我记着呢，雨天哼《雨巷》、晴天不哼。) 这地还挺像样。",
    gameReplies: ["草清掉了。"],
  });
  assert.equal(chatUsesParentheticalDump.ok, false);
  assert.equal(chatUsesParentheticalDump.formatBleed, true);
  assert.match(chatUsesParentheticalDump.bleedReasons.join(","), /chat_emitted_parenthetical_aside/);

  const shortActionBeatAllowed = assessCrossSurfaceReply({
    chatReplyText: "（把镰刀往墙根一靠，拍了拍裤腿上的泥）北头那棵老橡树我没碰。至于下雨天哼《雨巷》——这事还用你考我？",
    gameReplies: ["石头清出一块了。"],
  });
  assert.equal(shortActionBeatAllowed.ok, true);
  assert.equal(shortActionBeatAllowed.formatBleed, false);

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

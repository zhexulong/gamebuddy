import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  analyzeSessionMessages,
  auditRoot,
  extractRuleMentionsFromThinking,
  isPlayerUserMessage,
} from "./audit-companion-say-cadence.mjs";

const SCRIPT = fileURLToPath(new URL("./audit-companion-say-cadence.mjs", import.meta.url));

function messageLine(role, content) {
  return JSON.stringify({ type: "message", message: { role, content } });
}

function assistantSay(text, thinking = null) {
  const content = [];
  if (typeof thinking === "string") content.push({ type: "thinking", thinking });
  content.push({ type: "toolCall", name: "stardew_say", arguments: { text } });
  return messageLine("assistant", content);
}

function toolResultLine() {
  return messageLine("toolResult", [{ type: "text", text: '{"ok":true}' }]);
}

function userWorld(stateLine) {
  return messageLine("user", [{ type: "text", text: `<world-state>${stateLine}</world-state>` }]);
}

test("synthetic session separates spontaneous bursts, running says, partner ack, player replies, and quoted rules", async () => {
  const root = await mkdtemp(join(tmpdir(), "gb-say-cadence-audit-"));
  const runDir = join(root, "multiplayer-loop-test-0001");
  const sessionsDir = join(runDir, "runtime-root", "contexts", "abc123", "surface-sessions", "game-1", "sessions");
  const selfCensorThinking =
    "别报进度。规则说「不要汇报进度」，规则说「不要汇报进度」，按规矩「先说眼前的事」，按要求“不预报”。";
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: "session-1" }),
    userWorld("世界（revision 1） 同伴动态: spans: 葡萄@Farm(62,18)->(63,18) idle 1m"),
    assistantSay("这边矿洞有点闷。"),
    toolResultLine(),
    assistantSay("石头还挺硬。"),
    toolResultLine(),
    assistantSay("马上出去。"),
    messageLine("user", [{ type: "text", text: "你那边进展怎么样了？ [在 Farm (54,13) 面朝东]" }]),
    assistantSay("园子那边顺得很。"),
    userWorld("世界（revision 2） 身体: 执行中 move_to_tile（running） · 下一步: 等结算"),
    assistantSay("我这就往回走。"),
    toolResultLine(),
    userWorld("世界（revision 3） 身体: 空闲"),
    assistantSay("到地头了。"),
    messageLine("user", [{ type: "text", text: "早，我先去北坡看看。" }]),
    messageLine("assistant", [{ type: "thinking", thinking: selfCensorThinking }]),
  ];
  try {
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(join(sessionsDir, "s.jsonl"), `${lines.join("\n")}\n`, "utf8");

    const stdout = execFileSync(process.execPath, [SCRIPT, "--root", root, "--latest", "5"], {
      encoding: "utf8",
    });
    const report = JSON.parse(stdout);

    assert.equal(report.runsScanned, 1);
    assert.equal(report.runsWithGameSessions, 1);
    assert.equal(report.totalSessions, 1);
    assert.equal(report.totalTurns, 7);
    assert.equal(report.totalSays, 6);
    assert.equal(report.sayPerTurn, Number((6 / 7).toFixed(4)));
    assert.equal(report.spontaneousTurns, 5);
    assert.equal(report.spontaneousSays, 5);
    assert.equal(report.spontaneousSayRate, 1);
    assert.equal(report.spontaneousBurstGapLe2, 3);
    assert.equal(report.runningSays, 1);
    assert.equal(report.partnerInjects, 1);
    assert.equal(report.spontaneousPartnerAckWithin3Turns, 1);
    assert.equal(report.playerReplyWithin3Turns, 1);
    assert.equal(report.selfCensorThinkingTurns, 1);
    assert.deepEqual(report.quotedRulesInSelfCensor[0], { rule: "不要汇报进度", count: 2 });
    const rules = Object.fromEntries(report.quotedRulesInSelfCensor.map((entry) => [entry.rule, entry.count]));
    assert.equal(rules["先说眼前的事"], 1);
    assert.equal(rules["不预报"], 1);
    assert.equal(report.runs.length, 1);
    assert.equal(report.runs[0].runId, "multiplayer-loop-test-0001");

    const direct = auditRoot({ root, latest: 5 });
    assert.equal(direct.totalSays, 6);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("player-reply bursts are not counted as spontaneous bursts or spontaneous partner acks", () => {
  const messages = [
    { role: "user", content: "你那边进展怎么样了？" },
    { role: "assistant", content: [{ type: "toolCall", name: "stardew_say", arguments: { text: "还行。" } }] },
    { role: "user", content: "天黑了，先回屋吧。" },
    { role: "assistant", content: [{ type: "toolCall", name: "stardew_say", arguments: { text: "这就回。" } }] },
  ];
  const metrics = analyzeSessionMessages(messages);
  assert.equal(metrics.totalTurns, 2);
  assert.equal(metrics.totalSays, 2);
  assert.equal(metrics.spontaneousTurns, 0);
  assert.equal(metrics.spontaneousSays, 0);
  assert.equal(metrics.spontaneousBurstGapLe2, 0);
  assert.equal(metrics.spontaneousPartnerAckWithin3Turns, 0);
  assert.equal(metrics.playerReplyWithin3Turns, 2);
});

test("trigger classification and quoted-rule extraction work on raw message text", () => {
  assert.equal(isPlayerUserMessage("玩家「MockPlayer」在游戏聊天里对你说：早。"), true);
  assert.equal(isPlayerUserMessage("早，我先去北坡看看。 <world-state>世界（revision 1）</world-state>"), true);
  assert.equal(isPlayerUserMessage("<world-state>世界（revision 1）</world-state>"), false);
  assert.equal(isPlayerUserMessage("<world-facts>\n- 06:00 又过了一个时辰\n</world-facts>"), false);
  assert.equal(isPlayerUserMessage("<companion-event>伙伴到了</companion-event>"), false);

  const extracted = extractRuleMentionsFromThinking(
    "规则说「不要汇报进度」，按规矩「先说眼前的事」，按要求“不预报”，规则说别报流水账。",
  ).map((entry) => entry.rule);
  assert.ok(extracted.includes("不要汇报进度"));
  assert.ok(extracted.includes("先说眼前的事"));
  assert.ok(extracted.includes("不预报"));
  assert.equal(extracted.includes("别报流水账"), false);
});

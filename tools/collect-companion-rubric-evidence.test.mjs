import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { extractSessionEvidence } from "./collect-companion-rubric-evidence.mjs";

test("extractSessionEvidence reads player-visible stardew_say bubbles, player prompts, latency and usage", () => {
  const dir = mkdtempSync(join(tmpdir(), "companion-evidence-"));
  try {
    const session = join(dir, "session.jsonl");
    const lines = [
      {
        type: "message",
        timestamp: "2026-12-20T01:00:00.000Z",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "我是 MockPlayer，在游戏里对她说：今晚不用干活。 <world-state>天气：雨天</world-state>",
            },
          ],
        },
      },
      {
        type: "message",
        timestamp: "2026-12-20T01:00:08.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "不要算作气泡" },
            { type: "text", text: "这是旁白，不是玩家气泡" },
            { type: "toolCall", id: "say1", name: "stardew_say", arguments: { text: "行，那今晚就歇着。" } },
          ],
          usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 0, totalTokens: 420, cost: { total: 0.001 } },
        },
      },
      {
        type: "message",
        timestamp: "2026-12-20T01:00:09.000Z",
        message: { role: "user", content: [{ type: "text", text: "<world-facts>\n- 雨还在下\n</world-facts>" }] },
      },
    ];
    writeFileSync(session, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
    const evidence = extractSessionEvidence([session]);
    assert.equal(evidence.playerPrompts.length, 1);
    assert.match(evidence.playerPrompts[0].text, /今晚不用干活/);
    assert.deepEqual(
      evidence.bubbles.map((bubble) => ({ text: bubble.text, latencyMs: bubble.latencyMs })),
      [{ text: "行，那今晚就歇着。", latencyMs: 8000 }],
    );
    assert.equal(evidence.usageTotals.totalTokens, 420);
    assert.equal(evidence.usageTotals.costUsd, 0.001);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractSessionEvidence pairs only the first bubble after each player prompt and ignores world-state MockPlayer mentions", () => {
  const dir = mkdtempSync(join(tmpdir(), "companion-evidence-pairing-"));
  try {
    const session = join(dir, "session.jsonl");
    const lines = [
      {
        timestamp: "2026-12-20T01:00:00.000Z",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "玩家「MockPlayer」在游戏聊天里对你说：去镇上办两件事。 <world-state>天气：晴天</world-state>",
            },
          ],
        },
      },
      {
        timestamp: "2026-12-20T01:00:05.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "t1", name: "stardew_plan_work", arguments: {} }],
        },
      },
      {
        timestamp: "2026-12-20T01:00:10.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "say1", name: "stardew_say", arguments: { text: "第一声，来报个进度。" } }],
        },
      },
      {
        timestamp: "2026-12-20T01:00:20.000Z",
        message: {
          role: "user",
          content: [{ type: "text", text: "<world-state>同伴动态：MockPlayer@Farm idle 2m</world-state>" }],
        },
      },
      {
        timestamp: "2026-12-20T01:00:30.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "say2", name: "stardew_say", arguments: { text: "第二声，自主续说。" } }],
        },
      },
      {
        timestamp: "2026-12-20T01:01:00.000Z",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "玩家「MockPlayer」在游戏聊天里对你说：进展怎么样了？ <world-state>天气：晴天</world-state>",
            },
          ],
        },
      },
      {
        timestamp: "2026-12-20T01:01:04.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "say3", name: "stardew_say", arguments: { text: "第三声，回答新问题。" } }],
        },
      },
    ];
    writeFileSync(session, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
    const evidence = extractSessionEvidence([session]);
    assert.equal(evidence.playerPrompts.length, 2);
    assert.deepEqual(
      evidence.bubbles.map((bubble) => bubble.latencyMs),
      [10000, null, 4000],
      "only the first bubble after a real player prompt carries its latency",
    );
    assert.deepEqual(evidence.firstResponseLatencies, [5000, 4000], "first assistant activity is measured separately");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

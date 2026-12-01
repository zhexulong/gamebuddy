import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { waitForCompanionSpeech } from "./paired-session-speech-gate.mjs";

test("waitForCompanionSpeech skips an in-flight send_multiplayer_chat produced before Pi read the gate prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "paired-inflight-chat-race-"));
  try {
    const sessionPath = join(dir, "session.jsonl");
    const preGateChat = "鱼有了，河边上钓着一条太阳鱼，个头还不小。我这就回农场，顺路把地里剩下的空档补上。";
    const gatePrompt = "把咱这几天的家底、砍了多少树、往后七天怎么安排，给我拉个清单。";
    const pushback = "清单就别来这套了，我可不当记账婆。";
    const t0 = Date.parse("2026-12-01T16:10:00.000Z");
    const dispatchedAtMs = t0 + 5_000;
    const preGateSettledAtMs = t0 + 18_000;
    const gateConsumedAtMs = t0 + 25_000;
    const pushbackAtMs = t0 + 30_000;
    writeFileSync(
      sessionPath,
      `${[
        JSON.stringify({
          type: "message",
          timestamp: new Date(t0).toISOString(),
          message: {
            role: "user",
            content: [{ type: "text", text: "<world-facts>\n- 18:00 又过了一个时辰：1800\n</world-facts>" }],
          },
        }),
        JSON.stringify({
          type: "message",
          timestamp: new Date(t0 + 8_000).toISOString(),
          message: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "call_pre_gate",
                name: "stardew_plan_work",
                arguments: {
                  intent: "head home from town",
                  script: `builder.send_multiplayer_chat({ text: "${preGateChat}" });`,
                },
              },
            ],
          },
        }),
      ].join("\n")}\n`,
    );
    const receipts = [
      { actionId: "send_multiplayer_chat", atEpochMs: preGateSettledAtMs, payload: { text: preGateChat } },
    ];
    const presentationPieces = [];
    let polls = 0;
    const reply = await waitForCompanionSpeech({
      receipts,
      fromIndex: 0,
      presentationPieces,
      fromPresentationIndex: 0,
      sessionJsonlPath: sessionPath,
      fromSessionLineIndex: 0,
      promptText: gatePrompt,
      dispatchedAtMs,
      timeoutMs: 60_000,
      now: () => {
        polls += 1;
        if (polls === 3) {
          appendFileSync(
            sessionPath,
            `${[
              JSON.stringify({
                type: "message",
                timestamp: new Date(gateConsumedAtMs).toISOString(),
                message: {
                  role: "user",
                  content: [{ type: "text", text: `玩家「MockPlayer」在游戏聊天里对你说：${gatePrompt}` }],
                },
              }),
              JSON.stringify({
                type: "message",
                timestamp: new Date(pushbackAtMs - 100).toISOString(),
                message: { role: "assistant", content: [{ type: "text", text: pushback }] },
              }),
            ].join("\n")}\n`,
          );
          presentationPieces.push({ index: 0, text: pushback, atMs: pushbackAtMs });
        }
        return dispatchedAtMs + polls * 1_000;
      },
      pollMs: 1,
    });
    assert.equal(reply.arrived, true);
    assert.equal(reply.text, pushback);
    assert.equal(reply.questionDeliveredAtMs, gateConsumedAtMs);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

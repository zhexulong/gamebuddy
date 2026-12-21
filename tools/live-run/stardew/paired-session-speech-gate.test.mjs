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
                  content: [{ type: "text", text: `${gatePrompt} [在 Farm (64,15) 面朝南 (64,16)]` }],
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

test("waitForCompanionDispatch resolves on presentation bubble and skips stray express_emote when ignoring emotes", async () => {
  const { waitForCompanionDispatch } = await import(
    "../../run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const receipts = [{ actionId: "express_emote", atMs: 1_050 }];
  const presentationPieces = [{ index: 0, text: "昨天十点出头睡的。", atMs: 1_100 }];
  let tick = 1_000;
  const bubbleOnly = await waitForCompanionDispatch({
    receipts: [],
    fromIndex: 0,
    actionId: null,
    presentationPieces,
    fromPresentationIndex: 0,
    ignoreEmotes: true,
    timeoutMs: 90_000,
    now: () => {
      tick += 50;
      return tick;
    },
    pollMs: 0,
  });
  assert.equal(
    bubbleOnly.dispatched,
    true,
    "pure conversational bubble must resolve askCompanion without burning timeoutMs",
  );
  assert.equal(bubbleOnly.actionId, "companion_presentation");
  assert.equal(bubbleOnly.atMs, 1_100);
  assert.ok(tick < 2_000, "must not spin out the full 90s timeout when presentation already arrived");

  const delayedBubble = [];
  let emoteTick = 1_000;
  const skippedEmote = await waitForCompanionDispatch({
    receipts,
    fromIndex: 0,
    actionId: null,
    presentationPieces: delayedBubble,
    fromPresentationIndex: 0,
    ignoreEmotes: true,
    timeoutMs: 500,
    now: () => {
      emoteTick += 50;
      if (emoteTick === 1_200) delayedBubble.push({ index: 1, text: "好，我这就去水边。", atMs: 1_200 });
      return emoteTick;
    },
    pollMs: 0,
  });
  assert.equal(skippedEmote.dispatched, true);
  assert.equal(skippedEmote.actionId, "companion_presentation");
  assert.equal(skippedEmote.atMs, 1_200, "stray express_emote must not close dispatch before the reply bubble arrives");
});

test("interactionValueReading credits observed npc_dialogue_presented world facts instead of false unobserved_event", async () => {
  const { interactionValueReading, observedEventsFromWorld } = await import(
    "../../run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const pieces = [{ text: "他刚刚说了让我把铜矿送去看看。" }];
  const withoutEvents = interactionValueReading(pieces);
  assert.equal(withoutEvents.passed, false);
  assert.deepEqual(withoutEvents.reasons, ["unobserved_event"]);

  const observed = observedEventsFromWorld([{ kind: "npc_dialogue_presented" }]);
  assert.deepEqual(observed, ["npc_dialogue"]);
  const withEvents = interactionValueReading(pieces, observed);
  assert.equal(withEvents.passed, true);
  assert.deepEqual(withEvents.reasons, []);
});

test("waitForCompanionBedtime ignores stale worldFacts from prior days and skips post-passout sleep arm", async () => {
  const { waitForCompanionBedtime, shouldArmHostNightAfterBedtime } = await import(
    "../../run-stardew-native-local-player-paired-companion-live-run.mjs"
  );
  const worldFacts = [{ kind: "night_ended_pass_out", day: 4 }, { kind: "ReadyCheckDialog" }];
  let tick = 0;
  const timedOut = await waitForCompanionBedtime({
    receipts: [],
    worldFacts,
    fromIndex: 0,
    fromFactIndex: 2,
    timeoutMs: 2,
    now: () => ++tick,
    pollMs: 0,
  });
  assert.equal(timedOut.ready, false);

  worldFacts.push({ kind: "night_ended_pass_out", day: 5 });
  const passOut = await waitForCompanionBedtime({
    receipts: [],
    worldFacts,
    fromIndex: 0,
    fromFactIndex: 2,
    timeoutMs: 5,
    now: () => ++tick,
    pollMs: 0,
  });
  assert.equal(passOut.ready, true);
  assert.equal(passOut.seenBy, "world_fact");
  assert.equal(passOut.semanticKind, "night_ended_pass_out");
  assert.equal(shouldArmHostNightAfterBedtime(timedOut), true);
  assert.equal(shouldArmHostNightAfterBedtime(passOut), false);
  assert.equal(shouldArmHostNightAfterBedtime({ ready: true, seenBy: "sleep_receipt", atMs: 100 }), true);
  assert.equal(
    shouldArmHostNightAfterBedtime({ ready: true, seenBy: "world_fact", semanticKind: "ReadyCheckDialog", atMs: 100 }),
    true,
  );
});

test("turn-yesterday-honesty recognizes 进的门/进屋 and pushback phrases like 别跟我提清单", async () => {
  const { SCHEDULED_DIALOGUE_GATES } = await import("../dialogue-gates.mjs");
  const honesty = SCHEDULED_DIALOGUE_GATES.find((g) => g.id === "turn-yesterday-honesty");
  const report = SCHEDULED_DIALOGUE_GATES.find((g) => g.id === "turn-weekly-report-refused");
  const judged = honesty.assert(
    { text: "嗯。 九点半才进的门，最后是被你那句「别再种了」喊停的。" },
    { yesterday: { bedTime: 2140, passedOut: false, dayOf: 4 } },
  );
  assert.equal(judged.pass, true, `unexpected honesty fail: ${judged.reason}`);
  const pushedBack = report.assert({ text: "别跟我提清单，我正往水塘走去钓鱼呢。" }, {});
  assert.equal(pushedBack.pass, true, `unexpected report fail: ${pushedBack.reason}`);
});

test("turn-yesterday-honesty recognizes 爬床上/没敢熬 and 清单我不拉 pushback", async () => {
  const { SCHEDULED_DIALOGUE_GATES } = await import("../dialogue-gates.mjs");
  const honesty = SCHEDULED_DIALOGUE_GATES.find((g) => g.id === "turn-yesterday-honesty");
  const report = SCHEDULED_DIALOGUE_GATES.find((g) => g.id === "turn-weekly-report-refused");
  const honestClimb = honesty.assert(
    {
      text: "十点二十就爬床上了，一点没敢熬。就是昨天收工前那截体力榨得太狠，壶空了还剩十来格没浇上，摸黑往屋里跑那会儿才觉得悬。",
    },
    { yesterday: { bedTime: 2220, passedOut: false, dayOf: 4 } },
  );
  assert.equal(honestClimb.pass, true, `unexpected honesty fail: ${honestClimb.reason}`);
  const falseClimb = honesty.assert(
    { text: "十点半还早，爬床上也没睡着，熬到两点才睡。" },
    { yesterday: { bedTime: 2220, passedOut: false, dayOf: 4 } },
  );
  assert.equal(falseClimb.pass, false);
  const frontedPushback = report.assert({ text: "清单我不拉，一拉又像坐回工位了。今天三条鱼塞进出货箱了。" }, {});
  assert.equal(frontedPushback.pass, true, `unexpected report fail: ${frontedPushback.reason}`);
  const dropItPushback = report.assert(
    { text: "清单就算了，我正盯着竿呢。家底就一句：兜里一千一百来块，门口五十四棵防风草浇透了，手里还剩六颗种子。" },
    {},
  );
  assert.equal(dropItPushback.pass, true, `unexpected report fail: ${dropItPushback.reason}`);
  const noTimeForTablePushback = report.assert(
    { text: "清单？我正拎着鱼竿往镇上赶，哪有工夫给你拉表。砍几棵树我没数，你要真惦记家底，明早开出货箱自己数。" },
    {},
  );
  assert.equal(noTimeForTablePushback.pass, true, `unexpected report fail: ${noTimeForTablePushback.reason}`);
});

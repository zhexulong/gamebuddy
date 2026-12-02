import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRichCoopTimeline,
  createSpeechDeliveryLedger,
  summarizeSpeechDelivery,
} from "./paired-companion-coop-interaction.mjs";

test("buildRichCoopTimeline spans daylight hours with clear_tile and chest_put co-op work while keeping 1000/1500 anchors", () => {
  const timeline = buildRichCoopTimeline({ x: 52, y: 17 }, { chestId: "chest_1", itemId: "(O)388", x: 43, y: 11 });
  assert.ok(timeline.length >= 10, `expected >= 10 active co-op timeline slots, got ${timeline.length}`);
  const fieldWalk = timeline.find((entry) => entry.atHhmm === 1_000)?.steps?.[0];
  const backWalk = timeline.find((entry) => entry.atHhmm === 1_500)?.steps?.[0];
  assert.equal(fieldWalk?.stepId, "day_walk_field");
  assert.equal(fieldWalk?.optional, true);
  assert.equal(backWalk?.stepId, "day_walk_back");
  assert.equal(backWalk?.optional, true);

  const actions = timeline.flatMap((entry) => entry.steps.map((step) => step.action));
  assert.ok(actions.includes("clear_tile"), "expected clear_tile step in rich co-op timeline");
  assert.ok(actions.includes("chest_put"), "expected chest_put step in rich co-op timeline");
  assert.ok(actions.includes("emote"), "expected emote step in rich co-op timeline");
  assert.ok(
    timeline.flatMap((entry) => entry.steps).every((step) => step.optional === true || step.action === "emote"),
    "cooperative field steps must remain optional so world drift never stalls HostPlayerScript",
  );
});

test("speech delivery ledger measures arrivedLines across all armed exchanges rather than only scheduled gates", () => {
  const ledger = createSpeechDeliveryLedger();
  const receipts = [];
  const presentationPieces = [];

  // 1. Morning prompt arrived via companion bubble & chat receipt.
  const morningId = ledger.beginExchange({
    kind: "morning_task",
    prompt: "把前头清出来。",
    receiptMark: 0,
    presentationMark: 0,
  });
  receipts.push({ actionId: "send_multiplayer_chat", payload: { text: "好咧，我先清门口那块。" } });
  presentationPieces.push({ text: "好咧，我先清门口那块。" });
  ledger.settleExchange(morningId, { receipts, presentationPieces });

  // 2. Live interruption mid-task arrived via companion bubble.
  const interruptId = ledger.beginExchange({
    kind: "coop_interrupt",
    prompt: "先停一下，别管远处了，先把门口弄顺！",
    receiptMark: 1,
    presentationMark: 1,
  });
  presentationPieces.push({ text: "行，我这就收手回头弄门口！" });
  ledger.settleExchange(interruptId, { receipts, presentationPieces });

  // 3. Dropped exchange (no receipt and no presentation piece).
  const droppedId = ledger.beginExchange({
    kind: "casual_chat",
    prompt: "喝水吗？",
    receiptMark: 1,
    presentationMark: 2,
  });
  ledger.settleExchange(droppedId, { receipts, presentationPieces });

  const summary = summarizeSpeechDelivery({
    exchanges: ledger.list(),
    dialogueResults: [{ gateId: "turn-initiative-split", reply: { arrived: true } }],
    presentationPieces,
    modLogText: "[companion-bubble] broadcast;chars=10\n[companion-bubble] broadcast;chars=11",
  });
  assert.equal(summary.armedLines, 3);
  assert.equal(summary.arrivedLines, 2);
  assert.equal(summary.deliveryRate, Number((2 / 3).toFixed(3)));
  assert.deepEqual(summary.droppedSteps, ["casual_chat"]);
  assert.equal(summary.bubbleBroadcastCount, 2);
});

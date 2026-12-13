import assert from "node:assert/strict";
import test from "node:test";
import {
  awaitS1ArrivalOrCompletion,
  buildRichCoopTimeline,
  COOP_INTERRUPT_ERRAND_WINDOW_MINUTES,
  coopInterruptSkipReason,
  createSpeechDeliveryLedger,
  deliverScheduledCoopPrompts,
  renameWithWindowsRetry,
  scaffoldDeliveryRefusal,
  summarizeSpeechDelivery,
  waitForOtherFarmerObservation,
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

test("speech delivery ledger credits async presentation replies that arrive after settleExchange before the next turn", () => {
  const ledger = createSpeechDeliveryLedger();
  const receipts = [];
  const presentationPieces = [];

  const firstId = ledger.beginExchange({
    kind: "voice_4",
    prompt: "先弄草还是先搬石头？",
    receiptMark: 0,
    presentationMark: 0,
  });
  ledger.settleExchange(firstId, { receipts, presentationPieces });
  presentationPieces.push({ text: "先割草。" });

  const secondId = ledger.beginExchange({
    kind: "voice_5",
    prompt: "先别管远处了。",
    receiptMark: 0,
    presentationMark: 1,
  });
  presentationPieces.push({ text: "好，先清门口。" });
  ledger.settleExchange(secondId, { receipts, presentationPieces });

  ledger.reconcileAll({ receipts, presentationPieces });
  const list = ledger.list();
  assert.equal(
    list[0].arrived,
    true,
    "voice_4 settled before its async bubble arrived must still reconcile as arrived",
  );
  assert.equal(list[1].arrived, true);
});

test("waitForOtherFarmerObservation polls until LAN replication surfaces the host farmer on her map", async () => {
  let calls = 0;
  let tickMs = 0;
  const obs = await waitForOtherFarmerObservation({
    observeFn: async () => {
      calls += 1;
      return calls >= 2
        ? { location: "Farm", otherFarmers: [{ name: "MockPlayer", x: 51, y: 12 }] }
        : { location: "Farm", otherFarmers: [] };
    },
    hostTile: { x: 51, y: 12 },
    interactionRadius: 1,
    timeoutMs: 2_000,
    pollMs: 0,
    now: () => (tickMs += 100),
  });
  assert.equal(calls, 2);
  assert.equal(obs?.otherFarmers?.length, 1);
});

test("awaitS1ArrivalOrCompletion waits past an unrelated early receipt until companion arrives near hostTile", async () => {
  const companionPositions = [];
  const receipts = [{ actionId: "remove_placed_item", targetTile: { x: 53, y: 20 } }];
  let tickMs = 0;
  let polls = 0;
  const arrived = await awaitS1ArrivalOrCompletion({
    companionPositions,
    receipts,
    fromIndex: 0,
    hostTile: { x: 51, y: 12 },
    interactionRadius: 1,
    deadlineMs: 5_000,
    pollMs: 10,
    now: () => {
      tickMs += 20;
      polls += 1;
      if (polls === 3) companionPositions.push({ x: 51, y: 12, location: "Farm" });
      return tickMs;
    },
  });
  assert.equal(arrived, true);
  assert.equal(companionPositions.length, 1);
});

test("renameWithWindowsRetry retries transient EPERM/EBUSY lock errors without masking real errors", () => {
  let attempts = 0;
  renameWithWindowsRetry("a.writing", "a.json", {
    rename: () => {
      attempts += 1;
      if (attempts <= 2) {
        const err = new Error("busy");
        err.code = attempts === 1 ? "EPERM" : "EBUSY";
        throw err;
      }
    },
    pause: () => {},
  });
  assert.equal(attempts, 3);

  assert.throws(
    () =>
      renameWithWindowsRetry("a.writing", "a.json", {
        rename: () => {
          const err = new Error("missing");
          err.code = "ENOENT";
          throw err;
        },
        pause: () => {},
      }),
    /missing/u,
  );
});

test("a scaffold line that never arrived is named, and a complete delivery is not", () => {
  // MEASURED, `a28619a4`: `armedLines 3 / arrivedLines 2 / deliveryRate 0.667 / droppedSteps ["voice_1"]`. The run went on
  // to measure a loop whose opening condition had never been said out loud, and reported it under the same name.
  assert.equal(scaffoldDeliveryRefusal({ armedLines: 3, arrivedLines: 3, droppedSteps: [] }), null);
  assert.equal(
    scaffoldDeliveryRefusal({ armedLines: 3, arrivedLines: 2, droppedSteps: ["voice_1"] }),
    "scaffold_line_not_delivered:voice_1",
    "the step that was dropped is the one the message names",
  );
  assert.equal(scaffoldDeliveryRefusal({}), null, "no ledger is not a dropped line");
});

test("a scaffold line nobody answers is named on the timeline, and does not end the run", async () => {
  // MY OWN MISTAKE, LOCKED IN. `32a3fc219` made a dropped scaffold line throw, and the next live round
  // (`multiplayer-loop-fe0821e8`) died seven minutes into a healthy day on
  // `scaffold_line_not_delivered:coop_live_interrupt_d1` - every future round would have died the same way. Ending the
  // run does not measure the missing condition; it makes nothing measured. The drop belongs on the timeline, named.
  const events = [];
  const outcome = await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: 1_345,
    armedSet: new Set(["coop_casual_chat_d1"]),
    askCompanion: async () => null,
    timeline: (event) => events.push(event),
    startedAtMs: 0,
    now: () => 1_000,
  });
  assert.deepEqual(outcome.dropped, ["coop_live_interrupt_d1"], "the step that got no reply is the one named");
  assert.equal(outcome.refusal, "scaffold_line_not_delivered:coop_live_interrupt_d1");
  const missed = events.filter((event) => event.type === "coop_prompt_missed");
  assert.equal(missed.length, 1, "one missed reading, and no throw");
  assert.equal(missed[0].payload.id, "coop_live_interrupt_d1");
  assert.equal(
    events.filter((event) => event.payload?.arrived === false).length,
    1,
    "the ask itself is still recorded as unanswered",
  );

  const answered = [];
  const ok = await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: 1_345,
    armedSet: new Set(["coop_casual_chat_d1"]),
    askCompanion: async () => ({ turns: [{ text: "好" }] }),
    timeline: (event) => answered.push(event),
    startedAtMs: 0,
    now: () => 1_000,
  });
  assert.deepEqual(ok.dropped, [], "a delivered line is not a drop");
  assert.equal(ok.refusal, null);
  assert.equal(answered[0].payload.arrived, true);
});

/**
 * THE INTERRUPT MUST NOT PULL HER OUT OF A SHOP RUN.
 *
 * <p>
 * MEASURED `c3b803fb`: the 13:45 interrupt was read by the day loop at 14:20, when she was in town buying seed; it ordered
 * her back to the farm's gate, she came back, and by the time she returned to Pierre the shop was shut after 17:00 and the
 * day was gone. The line is written for a farmer standing on the farm with nothing in her hands - "先别管远处那片了，先把门口
 * 最挡道的那块清出来" is about the farm's own gate - so a location that is not the farm, or a purchase she is still
 * finishing, is the one fact that says this is not the moment to speak.
 * </p>
 */
test("an interrupt nobody should hear right now is skipped by name, not spoken", () => {
  const interrupt = { interruptive: true };
  assert.equal(
    COOP_INTERRUPT_ERRAND_WINDOW_MINUTES,
    60,
    "an errand lasts an hour of game time: the trip out, the purchase, and the walk home with it",
  );
  assert.equal(
    coopInterruptSkipReason({ ...interrupt, hhmm: 1_420, reading: { location: "SeedShop" }, receipts: [] }).reasonCode,
    "coop_interrupt_skipped_off_farm",
    "she is inside the seed shop: the gate she is being called to is not the room she is standing in",
  );
  assert.equal(
    coopInterruptSkipReason({ ...interrupt, hhmm: 1_420, reading: { location: "Town" }, receipts: [] }).location,
    "Town",
    "the reading travels with the decision, so the artifact names where she was instead",
  );
  // A PURCHASE INSIDE THE LAST GAME HOUR IS STILL THE ERRAND SHE IS ON, even after she is back on the farm with the seed in
  // her pack: the interrupt that arrives there is the one that stopped `a5a59ddf` from finishing its plot.
  const buying = coopInterruptSkipReason({
    ...interrupt,
    hhmm: 1_420,
    reading: { location: "Farm" },
    receipts: [
      { actionId: "shop_purchase", gameTime: 1_400, state: "succeeded" },
      { actionId: "till_soil", gameTime: 1_410, state: "succeeded" },
    ],
  });
  assert.equal(buying?.reasonCode, "coop_interrupt_skipped_recent_errand");
  assert.equal(buying?.errandActionId, "shop_purchase");
  assert.equal(buying?.errandMinutesAgo, 20);
  // AND AN OLDER ONE IS NOT. The window is a bound on how long an errand lasts, not a ban on ever interrupting again.
  assert.equal(
    coopInterruptSkipReason({
      ...interrupt,
      hhmm: 1_420,
      reading: { location: "Farm" },
      receipts: [{ actionId: "shop_purchase", gameTime: 1_300 }],
    }),
    null,
    "an errand that finished more than the window ago no longer holds her",
  );
  // THE CASE IT WAS WRITTEN FOR: on the farm, idle at the gate, nothing bought in hand.
  assert.equal(
    coopInterruptSkipReason({
      ...interrupt,
      hhmm: 1_345,
      reading: { location: "Farm", actorDispositionKind: "idle", activeExecution: null },
      receipts: [],
    }),
    null,
    "a farmer standing on her own farm is exactly who this line is for",
  );
  // THE CASUAL CHAT IS NOT AN INTERRUPT and is not skipped: nothing in it orders her anywhere.
  assert.equal(
    coopInterruptSkipReason({ interruptive: false, hhmm: 1_420, reading: { location: "Town" }, receipts: [] }),
    null,
  );
  // A WORLD THAT PUBLISHED NO LOCATION IS NOT EVIDENCE OF AN ERRAND: the interrupt still speaks rather than the run losing
  // the experiment it was armed for.
  assert.equal(coopInterruptSkipReason({ ...interrupt, hhmm: 1_420, reading: { location: null }, receipts: [] }), null);
});

test("a skipped interrupt says why on the timeline and arms nothing, and a farm-side one still speaks", async () => {
  const events = [];
  const asked = [];
  const armedSet = new Set(["coop_casual_chat_d1"]);
  const skipped = await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: 1_420,
    armedSet,
    askCompanion: async (lines) => {
      asked.push(lines);
      return { turns: [{ text: "好" }] };
    },
    timeline: (event) => events.push(event),
    startedAtMs: 0,
    now: () => 1_000,
    reading: { location: "SeedShop" },
    receipts: [],
  });
  assert.deepEqual(asked, [], "nothing is said to her while she is inside the shop");
  assert.deepEqual(skipped.dropped, [], "a line this run chose not to speak is not a delivery that failed");
  assert.equal(skipped.refusal, null);
  assert.deepEqual(
    skipped.skipped.map((entry) => entry.id),
    ["coop_live_interrupt_d1"],
  );
  const skipEvents = events.filter((event) => event.type === "coop_live_interrupt_skipped");
  assert.equal(skipEvents.length, 1, "the artifact says it chose not to speak, in one entry");
  assert.equal(skipEvents[0].payload.reasonCode, "coop_interrupt_skipped_off_farm");
  assert.equal(skipEvents[0].payload.location, "SeedShop");
  assert.equal(
    skipEvents[0].payload.gameTime,
    1_420,
    "the hour the decision was taken, not the hour it was scheduled for",
  );
  assert.equal(skipEvents[0].payload.atHhmm, 1_345);
  assert.equal(events.filter((event) => event.type === "coop_live_interrupt").length, 0);
  assert.ok(armedSet.has("coop_live_interrupt_d1"), "the decision is once for this day, not every tick of it");

  // THE SAME HOUR, ON THE FARM: the interrupt is spoken. The skip is a condition of the moment, not a mute button.
  const farmEvents = [];
  const farmAsked = [];
  const onTheFarm = await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: 1_420,
    armedSet: new Set(["coop_casual_chat_d1"]),
    askCompanion: async (lines) => {
      farmAsked.push(lines);
      return { turns: [{ text: "好" }] };
    },
    timeline: (event) => farmEvents.push(event),
    startedAtMs: 0,
    now: () => 1_000,
    reading: { location: "Farm", actorDispositionKind: "idle", activeExecution: null },
    receipts: [],
  });
  assert.equal(farmAsked.length, 1, "the line it was written for is spoken");
  assert.equal(onTheFarm.skipped.length, 0);
  assert.equal(farmEvents.filter((event) => event.type === "coop_live_interrupt").length, 1);
  assert.equal(farmEvents[0].payload.arrived, true);
});

// MEASURED `multiplayer-loop-cd46ecef` (13:45, `coop_live_interrupt_d1`) and `multiplayer-loop-c586e09a` (three lines): each
// recorded `coop_prompt_missed` with `id`, `atHhmm`, `gameTime` and nothing else, because the ask was written as
// `await askCompanion(...).catch(() => null)` - the error was thrown away and the timeline could only say "nothing came back".
// That is the same blind spot `readClock` had: an event that says something happened and not why. A run where the ask was
// refused (`active_plan_in_flight`, a stopped Host script, a deadline) and a run where she was asked and said nothing are
// different experiments, and the run's own record must be able to tell them apart.
test("a coop line that was refused says why, and one that produced nothing says that instead", async () => {
  const events = [];
  await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: 1_345,
    armedSet: new Set(["coop_casual_chat_d1"]),
    askCompanion: async () => {
      throw new Error("active_plan_in_flight:plan_0_abc");
    },
    timeline: (event) => events.push(event),
    startedAtMs: 0,
    now: () => 1_000,
  });
  const missed = events.filter((event) => event.type === "coop_prompt_missed");
  assert.equal(missed.length, 1);
  assert.equal(
    missed[0].payload.refusal,
    "active_plan_in_flight:plan_0_abc",
    "a refused ask names its refusal on the timeline, not just 'it did not arrive'",
  );

  const silent = [];
  await deliverScheduledCoopPrompts({
    dayOf: 1,
    hhmm: 1_345,
    armedSet: new Set(["coop_casual_chat_d1"]),
    askCompanion: async () => ({ turns: [], produced: [] }),
    timeline: (event) => silent.push(event),
    startedAtMs: 0,
    now: () => 1_000,
  });
  const silentMiss = silent.filter((event) => event.type === "coop_prompt_missed");
  assert.equal(silentMiss.length, 1);
  assert.equal(
    silentMiss[0].payload.refusal,
    null,
    "the ask succeeded and produced no turn: that is a silence, not a refusal, and the field says which",
  );
});

test("stallWakeCooldownElapsedMs respects the most recent player prompt so stall wake cannot fire 1ms after coop chat", async () => {
  const { stallWakeCooldownElapsedMs } = await import("./paired-companion-coop-interaction.mjs");
  assert.equal(stallWakeCooldownElapsedMs(251_292, -90_000, 251_291), 1);
  assert.equal(stallWakeCooldownElapsedMs(400_000, 390_000, 251_291), 10_000);
  assert.equal(stallWakeCooldownElapsedMs(120_000, 20_000, null), 100_000);
});

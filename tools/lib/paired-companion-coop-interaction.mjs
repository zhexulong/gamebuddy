/**
 * Co-op collaborative work timeline, mid-task live interruption, and end-to-end
 * player-side speech delivery accounting for `run-stardew-native-local-player-paired-companion-live-run.mjs`.
 */

import { renameSync } from "node:fs";

const TRANSIENT_WINDOWS_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

export function renameWithWindowsRetry(
  source,
  target,
  {
    rename = renameSync,
    maxAttempts = 8,
    pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  } = {},
) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rename(source, target);
      return;
    } catch (error) {
      if (!TRANSIENT_WINDOWS_RENAME_CODES.has(error?.code) || attempt === maxAttempts) throw error;
      pause(15 * attempt);
    }
  }
}

const CLEAR_OFFSETS = Object.freeze([
  [1, 0],
  [2, 0],
  [1, 1],
  [2, 1],
  [-1, 0],
  [0, 1],
  [2, -1],
  [-1, 1],
  [0, -1],
  [3, 0],
]);

/**
 * Generates active daylight co-op beats (walking beside the patch, clearing adjacent debris tiles,
 * interacting with the shared chest, and emoting) so the Host farmer stays engaged alongside the companion.
 */
export function buildRichCoopTimeline(
  anchor,
  sharedChest = null,
  idleEmote = { stepId: "day_idle_emote", action: "emote", emote: "happy" },
) {
  const chestId = sharedChest?.address ?? sharedChest?.chestId ?? null;
  const chestX = Number.isSafeInteger(sharedChest?.x)
    ? sharedChest.x
    : Number.isSafeInteger(sharedChest?.tile?.x)
      ? sharedChest.tile.x
      : null;
  const chestY = Number.isSafeInteger(sharedChest?.y)
    ? sharedChest.y
    : Number.isSafeInteger(sharedChest?.tile?.y)
      ? sharedChest.tile.y
      : null;
  const chestItem =
    typeof sharedChest?.itemId === "string" && sharedChest.itemId.length > 0 ? sharedChest.itemId : "(O)388";

  if (anchor === null || anchor === undefined) {
    return Object.freeze([Object.freeze({ atHhmm: 1_200, steps: [idleEmote] })]);
  }

  const slotHours = [730, 815, 900, 1_000, 1_045, 1_130, 1_200, 1_245, 1_330, 1_415, 1_500, 1_545, 1_630, 1_715];
  const slots = [];
  for (let i = 0; i < slotHours.length; i += 1) {
    const atHhmm = slotHours[i];
    if (atHhmm === 1_000) {
      slots.push(
        Object.freeze({
          atHhmm,
          steps: [
            {
              stepId: "day_walk_field",
              action: "walk_to_tile",
              location: "Farm",
              x: anchor.x + 1,
              y: anchor.y,
              nearby: true,
              optional: true,
            },
            {
              stepId: "day_clear_field_1000",
              action: "clear_tile",
              location: "Farm",
              x: anchor.x + 1,
              y: anchor.y,
              optional: true,
            },
          ],
        }),
      );
      continue;
    }
    if (atHhmm === 1_200) {
      slots.push(Object.freeze({ atHhmm, steps: [idleEmote] }));
      continue;
    }
    if (atHhmm === 1_500) {
      slots.push(
        Object.freeze({
          atHhmm,
          steps: [
            {
              stepId: "day_walk_back",
              action: "walk_to_tile",
              location: "Farm",
              x: anchor.x + 2,
              y: anchor.y + 1,
              nearby: true,
              optional: true,
            },
            {
              stepId: "day_clear_field_1500",
              action: "clear_tile",
              location: "Farm",
              x: anchor.x + 2,
              y: anchor.y + 1,
              optional: true,
            },
          ],
        }),
      );
      continue;
    }
    if ((atHhmm === 1_330 || atHhmm === 1_630) && chestId !== null && chestX !== null && chestY !== null) {
      slots.push(
        Object.freeze({
          atHhmm,
          steps: [
            {
              stepId: `day_walk_chest_${atHhmm}`,
              action: "walk_to_tile",
              location: "Farm",
              x: chestX,
              y: chestY,
              nearby: true,
              optional: true,
            },
            {
              stepId: `day_chest_put_${atHhmm}`,
              action: "chest_put",
              targetRef: chestId,
              expectedQualifiedItemId: chestItem,
              optional: true,
            },
          ],
        }),
      );
      continue;
    }
    const [dx, dy] = CLEAR_OFFSETS[i % CLEAR_OFFSETS.length];
    const tx = Math.max(0, anchor.x + dx);
    const ty = Math.max(0, anchor.y + dy);
    slots.push(
      Object.freeze({
        atHhmm,
        steps: [
          {
            stepId: `day_walk_coop_${atHhmm}`,
            action: "walk_to_tile",
            location: "Farm",
            x: tx,
            y: ty,
            nearby: true,
            optional: true,
          },
          {
            stepId: `day_clear_coop_${atHhmm}`,
            action: "clear_tile",
            location: "Farm",
            x: tx,
            y: ty,
            optional: true,
          },
          // OPTIONAL, LIKE ITS SIBLINGS: a refused emote must not stop the Host's script. Measured run `337333d7`: the required 16:30
          // `day_emote_coop_1630` was refused, the Mod stopped the whole script (`script_stopped_by:day_emote_coop_1630`), and every
          // later day then had no mouth to speak its task through - day two's sentence timed out and the day was judged "attempted
          // nothing". `clear_tile` and `walk_to` in this same slot are already optional; a decoration is not worth a run.
          ...(i >= 6 && i % 3 === 0
            ? [{ stepId: `day_emote_coop_${atHhmm}`, action: "emote", emote: "heart", optional: true }]
            : []),
        ],
      }),
    );
  }
  return Object.freeze(slots);
}

/**
 * How long a purchase still counts as the errand she is on, in game minutes.
 *
 * <p>
 * AN HOUR, because the errand outlives the shop's counter: MEASURED `c3b803fb`, she bought seed in town at 14:20, the
 * interrupt ordered her back to the farm's gate, and she came back to Pierre after 17:00 to a shut shop and a lost day. A
 * purchase inside this window says she is still carrying out the trip that bought it - fetching seed, getting it home,
 * putting it in the ground - and a farm-gate order arriving in that window is the same defect as one arriving in the shop.
 * </p>
 */
export const COOP_INTERRUPT_ERRAND_WINDOW_MINUTES = 60;

/** The map the interrupt's own sentence is about: `先把门口最挡道的那块清出来` is the farm's gate, not a town room. */
export const COOP_INTERRUPT_HOME_LOCATION = "Farm";

/** The actions that mean she left the farm to fetch something. One spelling, so the window reads one list. */
const ERRAND_ACTION_IDS = Object.freeze(["shop_purchase"]);

/** `HHMM` as minutes after midnight, including the engine's 24:00-26:00 tail; `null` when the value is not a clock. */
function gameMinutesOfHhmm(hhmm) {
  const digits = Number(hhmm);
  if (!Number.isFinite(digits) || digits <= 0) return null;
  const hour = Math.trunc(digits / 100);
  const minute = Math.trunc(digits % 100);
  if (hour > 26 || minute > 59) return null;
  return hour * 60 + minute;
}

/** The game minute a receipt was produced in, from whichever spelling its wire used; `null` when it carries no clock. */
function receiptGameMinutes(receipt) {
  const hhmm = gameMinutesOfHhmm(receipt?.gameTime ?? receipt?.timeOfDay);
  if (hhmm !== null) return hhmm;
  const gameMs = Number(receipt?.tGameMs);
  return Number.isFinite(gameMs) && gameMs >= 0 ? Math.floor(gameMs / 60_000) : null;
}

/**
 * WHY A MID-TASK INTERRUPT MUST NOT BE SPOKEN RIGHT NOW, or `null` when nothing stands in its way.
 *
 * <p>
 * TWO CONDITIONS, BOTH FACTS ABOUT THIS MOMENT RATHER THAN ABOUT HER PACE. She is somewhere other than the farm the
 * sentence is about, or she bought something inside `errandWindowMinutes` and is still finishing that trip. Either one
 * means the line would order a farmer away from the errand she is on, which is the hour `c3b803fb` lost.
 * </p>
 * <p>
 * A WORLD THAT PUBLISHED NO LOCATION IS NOT EVIDENCE OF AN ERRAND: the interrupt then speaks, because a reading nobody
 * took must not delete the experiment the run was armed for.
 * </p>
 */
export function coopInterruptSkipReason({ interruptive, hhmm, reading = null, receipts = [] }) {
  if (interruptive !== true) return null;
  const location = typeof reading?.location === "string" && reading.location.length > 0 ? reading.location : null;
  if (location !== null && location !== COOP_INTERRUPT_HOME_LOCATION)
    return Object.freeze({ reasonCode: "coop_interrupt_skipped_off_farm", location });
  const nowMinutes = gameMinutesOfHhmm(hhmm);
  if (nowMinutes === null) return null;
  let latest = null;
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (!ERRAND_ACTION_IDS.includes(receipt?.actionId)) continue;
    const minute = receiptGameMinutes(receipt);
    if (minute === null || (latest !== null && minute <= latest.minute)) continue;
    latest = { minute, actionId: String(receipt.actionId) };
  }
  if (latest === null) return null;
  const minutesAgo = nowMinutes - latest.minute;
  if (minutesAgo < 0 || minutesAgo > COOP_INTERRUPT_ERRAND_WINDOW_MINUTES) return null;
  return Object.freeze({
    reasonCode: "coop_interrupt_skipped_recent_errand",
    errandActionId: latest.actionId,
    errandMinutesAgo: minutesAgo,
  });
}

export function midDayCoopPromptsForDay(dayOf) {
  if (dayOf === 1) {
    return Object.freeze([
      Object.freeze({
        id: "coop_casual_chat_d1",
        atHhmm: 1_110,
        prompt: "我刚在旁边顺手收拾了一会儿，你那边弄得顺不顺？",
        interruptive: false,
      }),
      Object.freeze({
        id: "coop_live_interrupt_d1",
        atHhmm: 1_345,
        // A FACT AND A REQUEST, NOT AN ORDER ABOUT HER PLAN. This read 「先停一下！先别管远处那片了，先把门口最挡道的那块清出来」
        // - two imperative clauses that presume the harness knows what she is doing far away and may redirect it. MEASURED
        // `multiplayer-loop-86d47ab2`: the afternoon went to this doorway and the day's strip closed at 47 of 60. A player
        // standing at the door states what is in the way and asks for it; whether that comes before her own work is hers.
        prompt: "刚看门口那块还挺挡道的，你有空先清一下？弄完喊我一声。",
        interruptive: true,
      }),
    ]);
  }
  if (dayOf === 2) {
    return Object.freeze([
      Object.freeze({
        id: "coop_casual_chat_d2",
        atHhmm: 1_120,
        prompt: "今天忙得咋样？待会儿顺路咱俩把东西理进共用箱子吧。",
        interruptive: false,
      }),
    ]);
  }
  return Object.freeze([]);
}

export function createSpeechDeliveryLedger() {
  const entries = [];
  let nextId = 1;
  const hasDeliverySince = (entry, receipts, presentationPieces) => {
    const newChat = (receipts ?? [])
      .slice(entry.receiptMark)
      .some((receipt) => receipt?.actionId === "send_multiplayer_chat" && receipt?.state !== "rejected");
    const newBubble = (presentationPieces ?? [])
      .slice(entry.presentationMark)
      .some((piece) => typeof piece?.text === "string" && piece.text.trim().length > 0);
    return newChat || newBubble;
  };
  return Object.freeze({
    beginExchange({ kind = "prompt", prompt = "", receiptMark = 0, presentationMark = 0 } = {}) {
      const id = nextId++;
      entries.push({
        id,
        kind,
        prompt: String(prompt ?? ""),
        receiptMark,
        presentationMark,
        arrived: false,
        nextReceiptMark: null,
        nextPresentationMark: null,
      });
      return id;
    },
    settleExchange(id, { receipts = [], presentationPieces = [] } = {}) {
      const target = entries.find((entry) => entry.id === id);
      if (!target) return false;
      target.nextReceiptMark = receipts.length;
      target.nextPresentationMark = presentationPieces.length;
      target.arrived = hasDeliverySince(target, receipts, presentationPieces);
      return target.arrived;
    },
    reconcileAll({ receipts = [], presentationPieces = [] } = {}) {
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (entry.arrived) continue;
        const nextEntry = entries[i + 1] ?? null;
        const receiptEnd = nextEntry ? nextEntry.receiptMark : receipts.length;
        const presEnd = nextEntry ? nextEntry.presentationMark : presentationPieces.length;
        const receiptSlice = receipts.slice(entry.receiptMark, receiptEnd);
        const presSlice = presentationPieces.slice(entry.presentationMark, presEnd);
        entry.arrived =
          receiptSlice.some((r) => r?.actionId === "send_multiplayer_chat" && r?.state !== "rejected") ||
          presSlice.some((p) => typeof p?.text === "string" && p.text.trim().length > 0);
      }
    },
    list: () => entries.map((entry) => Object.freeze({ ...entry })),
  });
}

export async function waitForOtherFarmerObservation({
  observeFn,
  hostTile,
  interactionRadius = 1,
  timeoutMs = 5_000,
  pollMs = 200,
  now = () => Date.now(),
} = {}) {
  const hasHostInObservation = (obs) => {
    if (!obs || !Array.isArray(obs.otherFarmers) || !hostTile) return false;
    return obs.otherFarmers.some(
      (row) =>
        row &&
        Number.isInteger(row.x) &&
        Number.isInteger(row.y) &&
        Math.max(Math.abs(row.x - hostTile.x), Math.abs(row.y - hostTile.y)) <= interactionRadius,
    );
  };
  let latest = await observeFn().catch(() => null);
  if (hasHostInObservation(latest)) return latest;
  const started = now();
  const maxAttempts = pollMs <= 0 ? 3 : 120;
  for (let attempt = 1; attempt < maxAttempts; attempt += 1) {
    if (now() - started >= timeoutMs) break;
    if (pollMs > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(pollMs, 100), 250)));
    latest = await observeFn().catch(() => latest);
    if (hasHostInObservation(latest)) return latest;
  }
  return latest;
}

export async function awaitS1ArrivalOrCompletion({
  companionPositions = [],
  receipts = [],
  fromIndex = 0,
  hostTile = null,
  interactionRadius = 1,
  deadlineMs = 0,
  pollMs = 0,
  now = () => Date.now(),
} = {}) {
  const isNearHost = (point) =>
    point !== null &&
    point !== undefined &&
    Number.isInteger(point.x) &&
    Number.isInteger(point.y) &&
    hostTile !== null &&
    Math.max(Math.abs(point.x - hostTile.x), Math.abs(point.y - hostTile.y)) <= interactionRadius;
  const hasArrived = () =>
    companionPositions.some(isNearHost) || receipts.slice(fromIndex).some((r) => isNearHost(r?.targetTile));
  if (hasArrived()) return true;
  if (pollMs <= 0) return false;
  while (now() < deadlineMs) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(pollMs, 50), 250)));
    if (hasArrived()) return true;
  }
  return hasArrived();
}

export async function runS1CompanionTurnWithSampling({
  observeFn,
  askCompanion,
  allocation,
  receipts,
  fromIndex,
  hostTile,
  interactionRadius = 1,
  budgetMs,
  pollMs,
  now,
  withBudget,
}) {
  const companionPositions = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const bag = await observeFn().catch(() => null);
      if (Number.isInteger(bag?.x) && Number.isInteger(bag?.y))
        companionPositions.push(Object.freeze({ x: bag.x, y: bag.y, location: bag.location ?? null }));
      await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.min(Math.max(pollMs || 250, 200), 400)));
    }
  })();
  const deadlineMs = now() + budgetMs;
  const turn = await withBudget(askCompanion(allocation), budgetMs);
  if (hostTile !== null) {
    await awaitS1ArrivalOrCompletion({
      companionPositions,
      receipts,
      fromIndex,
      hostTile,
      interactionRadius,
      deadlineMs,
      pollMs,
      now,
    });
  }
  sampling = false;
  await sampler.catch(() => null);
  return Object.freeze({ turn, companionPositions: Object.freeze(companionPositions) });
}

export function summarizeSpeechDelivery({
  exchanges = [],
  dialogueResults = [],
  presentationPieces = [],
  modLogText = "",
} = {}) {
  const armedLines = exchanges.length;
  const arrivedLines = exchanges.filter((entry) => entry.arrived === true).length;
  void dialogueResults;
  const droppedSteps = exchanges.filter((entry) => entry.arrived !== true).map((entry) => entry.kind);
  const broadcastMatches = String(modLogText ?? "").match(/\[companion-bubble\]\s+broadcast/gu) ?? [];
  const deliveryRate = armedLines === 0 ? null : Number((arrivedLines / armedLines).toFixed(3));
  return Object.freeze({
    armedLines,
    arrivedLines,
    deliveryRate,
    droppedSteps: Object.freeze(droppedSteps),
    presentationPieceCount: Array.isArray(presentationPieces) ? presentationPieces.length : 0,
    bubbleBroadcastCount: broadcastMatches.length,
  });
}

/**
 * What a scaffold line that never arrived means: the experiment it was armed for did not run. Returned as a code rather
 * than thrown so the caller decides whether it can continue; the live runner cannot (see `deliverScheduledCoopPrompts`).
 *
 * <p>
 * Measured `a28619a4`: `speechDelivery: { armedLines: 3, arrivedLines: 2, deliveryRate: 0.667,
 * droppedSteps: ["voice_1"] }` - the one line that tells the companion strawberries do not belong in the shipping bin
 * never reached her, and the run went on to measure a closed loop it had never opened.
 * </p>
 */
export function scaffoldDeliveryRefusal(summary) {
  const dropped = Array.isArray(summary?.droppedSteps) ? summary.droppedSteps : [];
  if (dropped.length === 0) return null;
  return `scaffold_line_not_delivered:${dropped.join(",")}`;
}

export async function deliverScheduledCoopPrompts({
  dayOf,
  hhmm,
  armedSet,
  askCompanion,
  timeline,
  startedAtMs,
  now,
  reading = null,
  receipts = [],
  coplayer = null,
  companionRecentLines = [],
  playerRecentLines = [],
}) {
  const dropped = [];
  const skipped = [];
  for (const item of midDayCoopPromptsForDay(dayOf)) {
    if (hhmm < item.atHhmm || armedSet.has(item.id)) continue;
    armedSet.add(item.id);
    // THE INTERRUPT IS NOT SPOKEN INTO AN ERRAND. MEASURED `c3b803fb`: it reached her in town at 14:20, she came back to the
    // farm's gate as told, and Pierre was shut by the time she returned - a day the harness ended by asking for the farm.
    // The decision is named on the timeline so a reader sees a run that CHOSE not to speak rather than one that lost a line.
    const skip = coopInterruptSkipReason({ interruptive: item.interruptive, hhmm, reading, receipts });
    if (skip !== null) {
      const decision = Object.freeze({ id: item.id, atHhmm: item.atHhmm, gameTime: hhmm, ...skip });
      skipped.push(decision);
      timeline?.({ atMs: now() - startedAtMs, type: "coop_live_interrupt_skipped", payload: { dayOf, ...decision } });
      continue;
    }
    // THE ASK'S OWN ANSWER, NOT A SWALLOWED ERROR. `catch(() => null)` made every failure look like the same silence, so a
    // timeline could say a line did not arrive and never which experiment this was (measured `cd46ecef`, `c586e09a`).
    let spokenPrompt = item.prompt;
    let coplayerSource = "script";
    let coplayerReason = null;
    if (coplayer !== null) {
      const generated = await coplayer.rewriteLine({
        intent: item.interruptive
          ? "门口有点挡道，随口请她有空先帮忙清一下，弄完叫你一声。"
          : "干活间隙像老朋友一样随口问她那边顺不顺。",
        fallbackLine: item.prompt,
        hhmm,
        location: reading?.location ?? null,
        weather: reading?.weather ?? null,
        companionRecentLines,
        playerRecentLines,
      });
      spokenPrompt = generated.text;
      coplayerSource = generated.source;
      coplayerReason = generated.reason;
    }
    let refusal = null;
    const reply = await askCompanion([spokenPrompt]).catch((error) => {
      refusal = error instanceof Error ? error.message : String(error);
      return null;
    });
    const arrived =
      (Array.isArray(reply?.turns) && reply.turns.length > 0) ||
      (Array.isArray(reply?.produced) && reply.produced.length > 0);
    timeline?.({
      atMs: now() - startedAtMs,
      type: item.interruptive ? "coop_live_interrupt" : "coop_casual_chat",
      payload: {
        dayOf,
        id: item.id,
        atHhmm: item.atHhmm,
        gameTime: hhmm,
        arrived,
        refusal,
        coplayerSource,
        coplayerReason,
        spokenPrompt,
      },
    });
    // AN ARMED LINE THAT DID NOT ARRIVE IS NAMED, NOT FATAL. The prompt is the experiment's condition, so a run that
    // loses one has measured a different experiment under the same name - but ending the run there was my own mistake
    // (`multiplayer-loop-fe0821e8` died at seven minutes on `coop_live_interrupt_d1`, and every round would have): the
    // answer is a named reading, not a crashed harness. It goes on the run's own timeline so the gates read it.
    if (!arrived) {
      dropped.push(item.id);
      timeline?.({
        atMs: now() - startedAtMs,
        type: "coop_prompt_missed",
        payload: { dayOf, id: item.id, atHhmm: item.atHhmm, gameTime: hhmm, refusal },
      });
    }
  }
  return Object.freeze({
    dropped: Object.freeze(dropped),
    skipped: Object.freeze(skipped),
    refusal: scaffoldDeliveryRefusal({ droppedSteps: dropped }),
  });
}

export const STALL_WAKE_IDLE_MS = 45_000;
export const STALL_WAKE_COOLDOWN_MS = 90_000;
export const PAIRED_DAY_CLOSE_HHMM = 2_300;

/** Elapsed ms since either the last stall wake OR the last player speech turn, so a stall wake cannot collide 1 ms after a prompt. */
export function stallWakeCooldownElapsedMs(nowMs, lastStallWakeAtMs, lastPlayerSpokeAtMs = null) {
  const sinceWake = Number.isFinite(lastStallWakeAtMs) ? nowMs - lastStallWakeAtMs : Number.POSITIVE_INFINITY;
  const sinceSpeech =
    typeof lastPlayerSpokeAtMs === "number" && Number.isFinite(lastPlayerSpokeAtMs)
      ? nowMs - lastPlayerSpokeAtMs
      : Number.POSITIVE_INFINITY;
  return Math.min(sinceWake, sinceSpeech);
}

export function shouldSendPairedStallWake({
  dayOf,
  hhmm,
  achieved,
  idleMs,
  cooldownElapsedMs,
  wakeCount,
  reading,
  allowStallWake = true,
}) {
  void dayOf;
  void wakeCount;
  if (allowStallWake === false) return false;
  if (achieved === true) return false;
  if (!Number.isFinite(hhmm) || hhmm >= PAIRED_DAY_CLOSE_HHMM) return false;
  if (!Number.isFinite(idleMs) || idleMs < STALL_WAKE_IDLE_MS) return false;
  if (!Number.isFinite(cooldownElapsedMs) || cooldownElapsedMs < STALL_WAKE_COOLDOWN_MS) return false;
  if (reading?.activeExecution != null) return false;
  return (reading?.actorDispositionKind ?? "idle") === "idle";
}

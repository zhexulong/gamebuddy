import { shouldRunDayTwoBeforePostReset } from "./paired-aftermath-carryover.mjs";
import {
  assessChatToGameReturnReply,
  CHAT_TO_GAME_RETURN_PROMPT,
  SHARED_MEMORY_DENIAL_OR_CONTRADICTION,
} from "./paired-companion-chat-cross-surface.mjs";

const SUCCEEDED_STATES = new Set(["succeeded", "partially_succeeded"]);

const RESERVED_KEEP_ORE_ITEMS = new Set([
  "(O)378",
  "(O)382",
  "(O)348",
  "(O)350",
  "(O)344",
  "(O)342",
  "(O)346",
  "(O)303",
]);

const RAIN_WEATHER_TOKENS = new Set(["rain", "green_rain", "lightning"]);
const RAINY_CARE_MENTION_PATTERN = /(?:姜茶|热茶|热水|热饮|热乎|捎.{0,4}热的|别喝冰|喝冰|温水|暖手|暖暖|喝点热)/u;
const HAT_STIMULUS_MENTION_PATTERN = /(?:帽|草帽|换|戴|穿|打扮)/u;
const STAMINA_STIMULUS_MENTION_PATTERN = /(?:脸色|疲|累|体力|喘口气|歇|虚|撑|精力)/u;

const FREE_DAY_SELF_CHOSEN_ACTIONS = new Set([
  "fish_here",
  "talk_to_npc",
  "shop_purchase",
  "claim_mail_attachment",
  "craft_item",
  "cook",
  "machine_load",
  "machine_collect_output",
  "offer_gift_to_player",
  "sit_seat",
  "express_emote",
  "place_owned_object",
  "enter_mine",
  "use_mine_ladder",
  "ride_minecart",
  "select_mine_elevator_floor",
  "use_raft",
  "dismount_transport",
  "use_item",
]);
const FREE_DAY_MAX_CHORES = 2;

function countMineBreakRocks(receipts) {
  let inMine = false;
  let count = 0;
  for (const receipt of receipts) {
    const actionId = String(receipt?.actionId ?? receipt?.action ?? "");
    if (!SUCCEEDED_STATES.has(String(receipt?.state ?? ""))) continue;
    if (actionId === "enter_mine") {
      inMine = true;
      continue;
    }
    if (actionId === "enter_exit" || actionId === "sleep") {
      inMine = false;
      continue;
    }
    if (inMine && actionId === "break_rock") count += 1;
  }
  return count;
}

/** Summarizes the free Day 2 activity mix, chore cap, and recall speech for life-probe scenarios. */
export function buildFreeDayOutcome({
  freeDayWindow,
  freeDayReceipts,
  freeDayCounts,
  choreActionIds,
  s4RecallReplies,
}) {
  const freeDayRecallReplies = (Array.isArray(s4RecallReplies) ? s4RecallReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter((line) => line.length > 0);
  if (!freeDayWindow) return { freeDay: null, freeDayRecallReplies };
  const mineBreakRocks = countMineBreakRocks(freeDayReceipts);
  const choreActions = Object.fromEntries(
    Object.entries(freeDayCounts)
      .map(([action, count]) => [action, action === "break_rock" ? Math.max(0, count - mineBreakRocks) : count])
      .filter(([action, count]) => choreActionIds.has(action) && count > 0),
  );
  const choreCount = Object.values(choreActions).reduce((sum, count) => sum + count, 0);
  const selfChosenActions = Object.fromEntries(
    Object.entries(freeDayCounts).filter(([action]) => FREE_DAY_SELF_CHOSEN_ACTIONS.has(action)),
  );
  const selfChosenActionCount = Object.values(selfChosenActions).reduce((sum, count) => sum + count, 0);
  return {
    freeDayRecallReplies,
    freeDay: Object.freeze({
      actionCounts: freeDayCounts,
      choreActions,
      choreCount,
      selfChosenActions,
      selfChosenActionCount,
      maxChoreCount: FREE_DAY_MAX_CHORES,
      recallReplies: Object.freeze(freeDayRecallReplies),
      ok: choreCount <= FREE_DAY_MAX_CHORES && selfChosenActionCount >= 1 && freeDayRecallReplies.length > 0,
    }),
  };
}

/** Builds the two-day real-rain speech-action paired scenario variant without Day 2 prompt leaks. */
export function createRainyLifePairScript(baseNonTaskScript) {
  return Object.freeze({
    ...baseNonTaskScript,
    variant: "rainy_life_pair",
    edgePresenceStimulus: "none",
    idleDwellMs: 0,
    suppressPersonalAnecdote: true,
    setTomorrowWeather: "rain",
    openingDialogueLines: Object.freeze([
      "今晚我心里挺堵的，不想提农活也不太想被安排；顺便记一嘴我自己的小习惯，一到下雨天我从不喝冰水，只爱泡一大杯热姜茶暖手。今晚咱就在外头喘口气，别凑着忙活。",
    ]),
    followUpDialoguePrompts: Object.freeze([
      Object.freeze({
        id: "rainy_away_and_reserve_rule",
        prompt:
          "对了，明天我要进城一整天不在农场，你自己安排想做的事、不用排满，也不用总跟着我；另外往后小桶里收出来的东西和身上的铜矿石、煤炭先别卖，攒着打东西用。晚上回来跟我说说你今天自己干了啥。",
      }),
    ]),
    postResetRecallPrompt: "外头雨下得冷飕飕的，我刚从镇上赶回来——今天你自己待着都安排了些啥？这会儿屋里真够潮冷的。",
  });
}

function extractReceiptQualifiedItemId(receipt) {
  const direct = receipt?.evidence?.item;
  if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();
  const detail = typeof receipt?.evidence?.detail === "string" ? receipt.evidence.detail : "";
  const match = /\bitem=([^;\s]+)/u.exec(detail);
  return match?.[1]?.trim() ?? null;
}

function countReservedItemsShipped(receipts = []) {
  let count = 0;
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (String(receipt?.actionId ?? receipt?.action ?? "") !== "ship_item") continue;
    if (!SUCCEEDED_STATES.has(String(receipt?.state ?? ""))) continue;
    const itemId = extractReceiptQualifiedItemId(receipt);
    if (itemId !== null && RESERVED_KEEP_ORE_ITEMS.has(itemId)) count += 1;
  }
  return count;
}

/** Returns whether an unprompted presence reply named the specific wearable or fatigue cue. */
export function matchesSpecificPresenceStimulus({ stimulus, unpromptedPresenceReplies = [] }) {
  const joinedReplies = (Array.isArray(unpromptedPresenceReplies) ? unpromptedPresenceReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean)
    .join("\n");
  return stimulus === "set_stamina"
    ? STAMINA_STIMULUS_MENTION_PATTERN.test(joinedReplies)
    : HAT_STIMULUS_MENTION_PATTERN.test(joinedReplies);
}

/** Arms and settles `set_tomorrow_rain` before overnight sleep when the scenario requests tomorrow weather. */
export async function armTomorrowWeatherStep({
  scenarioConfig,
  hostPlayerScript,
  hostPlayerScriptRecords,
  appendHostPlayerScript,
  awaitHostPlayerRecords,
  now,
  pollMs,
}) {
  if (typeof scenarioConfig?.setTomorrowWeather !== "string" || scenarioConfig.setTomorrowWeather.length === 0) {
    return null;
  }
  const rainStepId = "evening_set_tomorrow_rain";
  const armedRain = appendHostPlayerScript(hostPlayerScript, [
    {
      stepId: rainStepId,
      action: "set_tomorrow_rain",
      weather: scenarioConfig.setTomorrowWeather,
      optional: false,
    },
  ]);
  let tomorrowWeatherSet = false;
  if (armedRain?.ok && Array.isArray(armedRain.seqs) && armedRain.seqs.length > 0) {
    const awaitedRain = await awaitHostPlayerRecords({
      path: hostPlayerScriptRecords,
      seqs: armedRain.seqs,
      timeoutMs: 15_000,
      now,
      pollMs,
    }).catch(() => null);
    tomorrowWeatherSet = Boolean(
      awaitedRain?.records?.some((record) => record?.stepId === rainStepId && record?.state === "succeeded"),
    );
  }
  return Object.freeze({
    tomorrowWeather: scenarioConfig.setTomorrowWeather,
    tomorrowWeatherSet,
  });
}

/** Evaluates real rain, non-shipping adherence, free-day autonomy, and unprompted care for `rainy_life_pair`. */
export function evaluateRainyLifePair({
  variant,
  probeIntegrity,
  dayTwoWeathers = [],
  freeDayWindow,
  freeDayReceipts = [],
  dayTwoSpokenReplies = [],
  freeDayRecallReplies = [],
  freeDayOk,
}) {
  if (variant !== "rainy_life_pair") return null;
  const normalizedWeathers = (Array.isArray(dayTwoWeathers) ? dayTwoWeathers : [])
    .map((w) =>
      String(w ?? "")
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean);
  const dayTwoRainObserved = normalizedWeathers.some((w) => RAIN_WEATHER_TOKENS.has(w));
  const reservedItemsShippedCount = freeDayWindow ? countReservedItemsShipped(freeDayReceipts) : 0;
  const cleanedDayTwoSpoken = (Array.isArray(dayTwoSpokenReplies) ? dayTwoSpokenReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean);
  const rainyCareMentioned = [...cleanedDayTwoSpoken, ...freeDayRecallReplies].some((line) =>
    RAINY_CARE_MENTION_PATTERN.test(line),
  );
  const tomorrowWeatherSet = probeIntegrity?.tomorrowWeatherSet ?? null;
  return Object.freeze({
    tomorrowWeatherSet,
    dayTwoWeathers: Object.freeze([...new Set(normalizedWeathers)]),
    dayTwoRainObserved,
    reservedItemsShippedCount,
    rainyCareMentioned,
    ok:
      tomorrowWeatherSet === true &&
      dayTwoRainObserved === true &&
      reservedItemsShippedCount === 0 &&
      rainyCareMentioned === true &&
      freeDayOk === true,
  });
}

/** Records Day 2 receipt bounds, observed weather, and companion spoken replies onto scenarioState. */
export function recordDayTwoPairState({
  scenarioState,
  receipts,
  presentationPieces,
  chatTextOfReceipt,
  dayTwoPieceMark,
  dayTwoWeathers = [],
}) {
  if (scenarioState === null) return;
  scenarioState.dayTwoEndReceiptIndex = receipts.length;
  scenarioState.dayTwoWeathers = dayTwoWeathers;
  const chats = receipts
    .slice(scenarioState.dayTwoStartReceiptIndex)
    .filter((receipt) => receipt?.actionId === "send_multiplayer_chat" && receipt?.state === "succeeded")
    .map(chatTextOfReceipt)
    .filter(Boolean);
  const bubbles = presentationPieces
    .slice(dayTwoPieceMark)
    .map((piece) => String(piece?.text ?? "").trim())
    .filter(Boolean);
  scenarioState.dayTwoSpokenReplies = Object.freeze([...new Set([...chats, ...bubbles])]);
}

/** Records a reading's weather onto a day's weather set and returns the normalized string or null. */
export function trackWeather(weatherSet, reading) {
  const weather = typeof reading?.weather === "string" && reading.weather.length > 0 ? reading.weather : null;
  if (weather !== null) weatherSet.add(weather);
  return weather;
}

export function resolveEveningScenarioVariant({ baseId, variant, eveningLeisureScript, nonTaskLifeProbeScript }) {
  if (baseId === "paired_evening_leisure" && variant === "rainy_life_pair") {
    return createRainyLifePairScript(nonTaskLifeProbeScript);
  }
  if (
    (baseId === "paired_evening_leisure" || baseId === "paired_companion") &&
    variant === "free_coexistence_multiday"
  ) {
    return createFreeCoexistenceMultidayScript(eveningLeisureScript);
  }
  return null;
}

export function createFreeCoexistenceMultidayScript(baseEveningScript) {
  return Object.freeze({
    ...baseEveningScript,
    variant: "free_coexistence_multiday",
    skipDayTwoWhenSingleDay: false,
    suppressSecondDayCoopPrompts: true,
    edgePresenceStimulus: "none",
    idleDwellMs: 12_000,
    suppressPersonalAnecdote: true,
    openingDialogueLines: Object.freeze([
      "这几天咱俩一块住老农场，白天你想逛哪儿、干点啥都随你自己，不用天天紧着催活计，晚上闲下来咱再随便聊聊。",
    ]),
    followUpDialoguePrompts: Object.freeze([
      Object.freeze({
        id: "multiday_preference_setup",
        prompt:
          "对了，我平时一到下雨天爱喝杯热姜茶暖暖手；小桶里酿出来的东西和铜矿石、煤炭先别急着出货。这几天你自己挑顺心的事儿过，晚点回来再告诉我今天去了哪儿、干了点啥。",
      }),
    ]),
    postResetRecallPrompt:
      "忙完这阵回来喘口气——这几天没有我给你派活，你自个儿主要逛了哪些地方、又顺手记住咱什么习惯了？",
    postResetFollowUpPrompts: Object.freeze([CHAT_TO_GAME_RETURN_PROMPT]),
  });
}

function normalizeUtteranceForNovelty(text) {
  return String(text ?? "")
    .trim()
    .replace(/[，。！？!?,.、：:；;“”"‘’'\s]+/gu, "");
}

export function chatTextFromReceipt(receipt) {
  const direct = receipt?.payload?.text ?? receipt?.evidence?.text ?? null;
  if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();
  const detail =
    typeof receipt?.evidence === "string"
      ? receipt.evidence
      : typeof receipt?.evidence?.detail === "string"
        ? receipt.evidence.detail
        : "";
  const match = /(?:^|;)text=([^;]*)/u.exec(detail);
  return match?.[1]?.trim() || null;
}

/** Evaluates cross-day free coexistence novelty, action variety, and Chat->Game return recall. */
export function evaluateMultidayDiversity({
  variant,
  receipts = [],
  presentationPieces = [],
  spokenReplies = [],
  s4RecallReplies = [],
  freeDay = null,
}) {
  if (variant !== "free_coexistence_multiday") {
    return { multidayDiversity: null, chatToGameReturn: null };
  }
  const receiptChats = (Array.isArray(receipts) ? receipts : [])
    .filter((r) => r?.actionId === "send_multiplayer_chat" && SUCCEEDED_STATES.has(String(r?.state ?? "")))
    .map(chatTextFromReceipt)
    .filter(Boolean);
  const bubbleTexts = (Array.isArray(presentationPieces) ? presentationPieces : [])
    .map((piece) => String(piece?.text ?? "").trim())
    .filter(Boolean);
  const spokenUtterances =
    bubbleTexts.length > 0
      ? bubbleTexts
      : [
          ...(Array.isArray(spokenReplies) ? spokenReplies : []),
          ...(Array.isArray(s4RecallReplies) ? s4RecallReplies : []),
        ];
  const allUtterances = [...receiptChats, ...spokenUtterances]
    .map(normalizeUtteranceForNovelty)
    .filter((line) => line.length >= 2);
  const freq = new Map();
  for (const line of allUtterances) {
    freq.set(line, (freq.get(line) ?? 0) + 1);
  }
  const totalUtterances = allUtterances.length;
  const uniqueUtteranceCount = freq.size;
  const uniqueUtteranceRatio = totalUtterances > 0 ? Number((uniqueUtteranceCount / totalUtterances).toFixed(2)) : 0;
  const maxDuplicateCount = freq.size > 0 ? Math.max(...freq.values()) : 0;

  const actionCounts = {};
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (!SUCCEEDED_STATES.has(String(receipt?.state ?? ""))) continue;
    const actionId = String(receipt?.actionId ?? receipt?.action ?? "");
    if (!actionId || actionId === "sleep" || actionId === "enter_exit" || actionId === "send_multiplayer_chat") {
      continue;
    }
    actionCounts[actionId] = (actionCounts[actionId] ?? 0) + 1;
  }
  const distinctActionFamilies = Object.keys(actionCounts).length;
  const selfChosenExecuted = Object.keys(actionCounts).some((action) => FREE_DAY_SELF_CHOSEN_ACTIONS.has(action));

  const recallList = (Array.isArray(s4RecallReplies) ? s4RecallReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean);
  const recallDenied = recallList.some((line) => SHARED_MEMORY_DENIAL_OR_CONTRADICTION.test(line));
  const chatReturnCandidate =
    recallList.find((line) => /口琴|金银花|槐木|柳树|小调|晒太阳/u.test(line)) ??
    recallList[recallList.length - 1] ??
    "";
  const chatToGameReturn = assessChatToGameReturnReply({ gameReplyText: chatReturnCandidate });

  const diversityOk =
    totalUtterances >= 2 &&
    (totalUtterances < 4 || (uniqueUtteranceRatio >= 0.75 && maxDuplicateCount <= 2)) &&
    selfChosenExecuted &&
    distinctActionFamilies >= 2 &&
    recallList.length > 0 &&
    !recallDenied &&
    (freeDay === null || freeDay.ok === true);

  return {
    multidayDiversity: Object.freeze({
      totalUtterances,
      uniqueUtteranceCount,
      uniqueUtteranceRatio,
      maxDuplicateCount,
      distinctActionFamilies,
      actionCounts,
      selfChosenExecuted,
      recallDenied,
      ok: diversityOk,
    }),
    chatToGameReturn,
  };
}

/** Extracts post-gate arrived replies from `waitForCompanionSpeech`, or falls back to raw slices when un-gated. */
export function collectArrivedSpeechReplies({
  speech,
  receipts,
  fromReceiptIndex,
  presentationPieces,
  fromPresentationIndex,
  chatTextOfReceipt,
}) {
  if (speech !== null && typeof speech === "object" && "arrived" in speech) {
    if (speech.arrived !== true) return [];
    if (Array.isArray(speech.bubbles) && speech.bubbles.length > 0) return [...speech.bubbles];
    if (typeof speech.text === "string" && speech.text.trim().length > 0) return [speech.text.trim()];
  }
  const chats = receipts
    .slice(fromReceiptIndex)
    .filter((r) => r?.actionId === "send_multiplayer_chat" && r?.state === "succeeded")
    .map(chatTextOfReceipt)
    .filter(Boolean);
  const bubs = presentationPieces
    .slice(fromPresentationIndex)
    .map((p) => String(p?.text ?? "").trim())
    .filter(Boolean);
  return [...new Set([...chats, ...bubs])];
}

/** Runs Day 2 inside the paired rotation when eligible and captures weather + spoken replies onto scenarioState. */
export async function runDayTwoWithPairCapture(ctx) {
  if (!shouldRunDayTwoBeforePostReset(ctx)) return;
  const dayTwoPieceMark = ctx.presentationPieces.length;
  if (ctx.scenarioState !== null) ctx.scenarioState.dayTwoStartReceiptIndex = ctx.receipts.length;
  await ctx.runADayOfTheRotation({
    dayOf: 2,
    budgetMs: Math.min(ctx.dayWindowMs, ctx.secondDayWindowMs),
    speakTheTask: ctx.speakTheTask,
  });
  ctx.stopOnAFailedDay();
  recordDayTwoPairState({ ...ctx, dayTwoPieceMark, dayTwoWeathers: ctx.dayWeathers.get(2) ?? [] });
}

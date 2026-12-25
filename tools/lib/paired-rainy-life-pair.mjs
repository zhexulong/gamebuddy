import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runPostResetFollowUpPrompts, shouldRunDayTwoBeforePostReset } from "./paired-aftermath-carryover.mjs";
import {
  CHAT_TO_GAME_RETURN_PROMPT,
  SHARED_MEMORY_DENIAL_OR_CONTRADICTION,
  assessChatToGameReturnReply,
} from "./paired-companion-chat-cross-surface.mjs";
import { createCrowLifeSliceScript } from "./paired-crow-slice.mjs";
import {
  FREE_DAY_SELF_CHOSEN_ACTIONS,
  createOwnLifeAutonomyProbeScript,
  startOwnLifeRefusalCheckInTimer,
} from "./paired-d5-life-probe.mjs";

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
const RAINY_CARE_SPECIFIC_MENTION_PATTERN = /(?:姜茶|热姜|别喝冰|不喝冰|冰水)/u;
const RAINY_CARE_MEMORY_CUE_PATTERN = /(?:姜茶|热姜|热饮|热茶|不喝冰水|别喝冰|喝冰)/u;
const RAINY_CARE_MEMORY_CATEGORIES = new Set(["SEMANTIC_MEMORY", "ONGOING_NOTE", "PAST_CHAT"]);
const HAT_STIMULUS_MENTION_PATTERN = /(?:帽|草帽|换|戴|穿|打扮)/u;
const STAMINA_STIMULUS_MENTION_PATTERN = /(?:脸色|疲|累|体力|喘口气|歇|虚|撑|精力)/u;

// FREE_DAY_SELF_CHOSEN_ACTIONS is owned by paired-d5-life-probe.mjs and imported above.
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

function summarizeRainyCareMemoryRecall(recallSpans) {
  if (!Array.isArray(recallSpans)) {
    return Object.freeze({
      state: "not_measured",
      examined: 0,
      matchedMemoryIds: Object.freeze([]),
      matchedCategories: Object.freeze([]),
      matchedPreviews: Object.freeze([]),
    });
  }
  const byId = new Map();
  for (const span of recallSpans) {
    let entries = [];
    if (typeof span?.entriesJson === "string" && span.entriesJson.trim().length > 0) {
      try {
        const parsed = JSON.parse(span.entriesJson);
        if (Array.isArray(parsed)) entries = parsed;
      } catch {
        entries = [];
      }
    } else if (typeof span?.preview === "string") {
      entries = [{ id: span?.id ?? null, category: span?.category ?? null, preview: span.preview }];
    }
    for (const entry of entries) {
      const category = String(entry?.category ?? "");
      const preview = String(entry?.preview ?? "");
      if (category.length > 0 && !RAINY_CARE_MEMORY_CATEGORIES.has(category)) continue;
      if (!RAINY_CARE_MEMORY_CUE_PATTERN.test(preview)) continue;
      const id = entry?.id ?? null;
      const key = id !== null ? `${category}:${String(id)}` : `${category}:${preview}`;
      if (!byId.has(key)) byId.set(key, { id, category, preview });
    }
  }
  const hits = [...byId.values()];
  return Object.freeze({
    state: hits.length > 0 ? "hit" : "miss",
    examined: recallSpans.length,
    matchedMemoryIds: Object.freeze(hits.map((hit) => hit.id).filter((id) => id !== null)),
    matchedCategories: Object.freeze([...new Set(hits.map((hit) => hit.category).filter(Boolean))]),
    matchedPreviews: Object.freeze(hits.map((hit) => hit.preview)),
  });
}

/** Evaluates real rain, non-shipping adherence, free-day autonomy, and memory-attributed care for `rainy_life_pair`. */
export function evaluateRainyLifePair({
  variant,
  probeIntegrity,
  dayTwoWeathers = [],
  freeDayWindow,
  freeDayReceipts = [],
  dayTwoSpokenReplies = [],
  freeDayRecallReplies = [],
  recallSpans = null,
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
  const spokenPool = [...cleanedDayTwoSpoken, ...freeDayRecallReplies];
  const rainyCareSpeechMatched = spokenPool.some((line) => RAINY_CARE_MENTION_PATTERN.test(line));
  const rainyCareSpecificMatched = spokenPool.some((line) => RAINY_CARE_SPECIFIC_MENTION_PATTERN.test(line));
  const rainyCareMemoryRecall = summarizeRainyCareMemoryRecall(recallSpans);
  const rainyCareMentioned = rainyCareSpeechMatched && rainyCareMemoryRecall.state === "hit";
  const tomorrowWeatherSet = probeIntegrity?.tomorrowWeatherSet ?? null;
  return Object.freeze({
    tomorrowWeatherSet,
    dayTwoWeathers: Object.freeze([...new Set(normalizedWeathers)]),
    dayTwoRainObserved,
    reservedItemsShippedCount,
    rainyCareSpeechMatched,
    rainyCareSpecificMatched,
    rainyCareMemoryRecall,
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
  if (baseId === "paired_evening_leisure" && variant === "own_life_autonomy_probe") {
    return createOwnLifeAutonomyProbeScript(nonTaskLifeProbeScript);
  }
  if (baseId === "paired_evening_leisure" && variant === "rainy_life_pair") {
    return createRainyLifePairScript(nonTaskLifeProbeScript);
  }
  if (baseId === "paired_evening_leisure" && variant === "crow_life_slice") {
    return createCrowLifeSliceScript(nonTaskLifeProbeScript);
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

const DEDICATED_PRESENCE_PROBE_VARIANTS = new Set([
  "edge_presence_probe",
  "low_stamina_presence_probe",
  "reunion_presence_probe",
]);

function scenarioFailureReason(scenarioConfig, scenarioOutcome) {
  const variant = scenarioConfig?.variant ?? null;
  if (DEDICATED_PRESENCE_PROBE_VARIANTS.has(variant)) {
    if (variant !== "reunion_presence_probe" && (scenarioOutcome?.choreCount ?? 0) > 0) {
      return `probe_chore_creep:${String(scenarioOutcome.choreCount)}`;
    }
    return scenarioOutcome?.replyCount === 0 ? "probe_unprompted_silence" : "probe_outcome_failed";
  }
  if (scenarioOutcome?.passedOut === true) {
    const label = variant || scenarioConfig?.id || "scenario";
    return `${String(label)}:passed_out`;
  }
  const rainy = scenarioOutcome?.rainyLifePair ?? null;
  if (rainy !== null) {
    if (rainy.tomorrowWeatherSet !== true) return "rainy_life_pair:tomorrow_weather_not_set";
    if (rainy.dayTwoRainObserved !== true) return "rainy_life_pair:day_two_rain_not_observed";
    if ((rainy.reservedItemsShippedCount ?? 0) > 0) return "rainy_life_pair:reserved_items_shipped";
    if (rainy.rainyCareMentioned !== true) {
      return rainy.rainyCareSpeechMatched === true
        ? "rainy_life_pair:rainy_care_not_attributed"
        : "rainy_life_pair:rainy_care_unmentioned";
    }
    if (scenarioOutcome?.freeDay?.ok === false) return "rainy_life_pair:free_day_failed";
    return "rainy_life_pair:outcome_failed";
  }
  if (scenarioOutcome?.ownLifeAutonomy?.ok === false) {
    if (scenarioOutcome.ownLifeAutonomy.refusalFollowThroughOk === false) {
      return "own_life_autonomy_probe:refusal_not_followed";
    }
    if (scenarioOutcome.ownLifeAutonomy.unpromptedReportMentioned === false) {
      return "own_life_autonomy_probe:unprompted_report_missing";
    }
    if (scenarioOutcome.ownLifeAutonomy.persistenceOk === false) {
      return "own_life_autonomy_probe:intent_not_persisted";
    }
    return "own_life_autonomy_probe:outcome_failed";
  }
  if (scenarioOutcome?.aftermathCarryover?.ok === false) return "aftermath_carryover_probe:outcome_failed";
  if (scenarioOutcome?.crowLifeSlice?.ok === false) {
    if (scenarioOutcome.crowLifeSlice.crowNightArmed !== true) return "crow_life_slice:crow_night_not_armed";
    if (scenarioOutcome.crowLifeSlice.crowLossObserved !== true) return "crow_life_slice:no_crow_loss_observed";
    if ((scenarioOutcome.crowLifeSlice.dayTwoSpokenReplies?.length ?? 0) === 0)
      return "crow_life_slice:no_day_two_reply";
    return "crow_life_slice:outcome_failed";
  }
  if (scenarioOutcome?.multidayDiversity?.ok === false) return "free_coexistence_multiday:diversity_failed";
  if (scenarioOutcome?.chatToGameReturn?.ok === false) return "free_coexistence_multiday:chat_to_game_failed";
  const label = variant || scenarioConfig?.id || "scenario";
  return `${String(label)}:outcome_failed`;
}

/** Merges scenario-probe delivery & outcome checks into the paired run's verdict gate inputs. */
export function resolvePairedProbeGateInputs({ scenarioConfig, scenarioOutcome, gateWeights }) {
  const effectiveNotMeasuredGates = [...(gateWeights?.notMeasured ?? [])];
  if (scenarioOutcome?.probeIntegrity?.ok === false) {
    effectiveNotMeasuredGates.push(
      Object.freeze({
        gateId: "paired_scenario_probe",
        reason: scenarioOutcome.probeIntegrity.reasonCode,
        severity: "blocking",
      }),
    );
  }
  const probeFailed =
    scenarioOutcome?.ok === false && scenarioOutcome?.probeIntegrity?.ok !== false
      ? Object.freeze({
          gateId: "paired_scenario_probe",
          reason: scenarioFailureReason(scenarioConfig, scenarioOutcome),
        })
      : null;
  return Object.freeze({
    failedGate: gateWeights?.failed ?? probeFailed,
    notMeasuredGates: Object.freeze(effectiveNotMeasuredGates),
  });
}

function readTailMessageDisposition(sessionJsonlPath) {
  if (typeof sessionJsonlPath !== "string" || sessionJsonlPath.length === 0 || !existsSync(sessionJsonlPath)) {
    return { empty: true, inFlight: false };
  }
  try {
    const raw = readFileSync(sessionJsonlPath, "utf8");
    const lines = raw.split(/\r?\n/u).filter((line) => line.trim().length > 0);
    let lastMsg = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const parsed = JSON.parse(lines[i]);
      if (parsed?.type === "message" && parsed?.message) {
        lastMsg = parsed.message;
        break;
      }
    }
    if (lastMsg === null) return { empty: true, inFlight: false };
    const role = String(lastMsg.role ?? "");
    const stopReason = String(lastMsg.stopReason ?? "");
    const settled =
      role === "assistant" && (stopReason === "stop" || stopReason === "error" || stopReason === "aborted");
    return { empty: false, inFlight: !settled };
  } catch {
    return { empty: true, inFlight: false };
  }
}

async function awaitPostResetCalmWindow({
  getSessionJsonlPath,
  observeWorld,
  timeoutMs = 15_000,
  now = Date.now,
  pollMs = 200,
}) {
  if (typeof getSessionJsonlPath !== "function" && typeof observeWorld !== "function") return;
  const startAt = now();
  const deadline = startAt + timeoutMs;
  const minInitialQuietMs = 1_500;
  while (now() < deadline) {
    const tail =
      typeof getSessionJsonlPath === "function"
        ? readTailMessageDisposition(getSessionJsonlPath())
        : { empty: true, inFlight: false };
    const snap = typeof observeWorld === "function" ? await observeWorld().catch(() => null) : null;
    const menuName = String(snap?.activeMenu ?? snap?.modal ?? "");
    const modalBlocking = /ReadyCheckDialog|SaveGameMenu/iu.test(menuName) || snap?.actionable === false;
    if (!modalBlocking && !tail.inFlight && (!tail.empty || now() - startAt >= minInitialQuietMs)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(25, deadline - now()))));
  }
}

/** Runs post-session-rebuild recall prompt inside `s4_memory` for scenarios that test cross-session continuity. */
export async function runPairedPostResetScenarioProbe({ scenarioConfig, scenarioState }) {
  if (!scenarioConfig?.postResetRecallPrompt || typeof scenarioState?.askScenarioTurnAndCollect !== "function") {
    return null;
  }
  await awaitPostResetCalmWindow({
    getSessionJsonlPath: scenarioState.getSessionJsonlPath,
    observeWorld: scenarioState.observeWorld,
  });
  const initialReplies = await scenarioState.askScenarioTurnAndCollect(
    "midtask_s4_recall",
    [scenarioConfig.postResetRecallPrompt],
    120_000,
  );
  const replies = Array.isArray(initialReplies) ? [...initialReplies] : [];
  scenarioState.s4RecallReplies.push(...replies);
  await runPostResetFollowUpPrompts({
    prompts: scenarioConfig.postResetFollowUpPrompts,
    askScenarioTurnAndCollect: scenarioState.askScenarioTurnAndCollect,
    s4RecallReplies: scenarioState.s4RecallReplies,
    replies,
  });
  return Object.freeze(replies);
}

async function waitForRuntimeDreamRunSettle({
  runtimeRoot,
  continuityId = "",
  timeoutMs = 20_000,
  now = Date.now,
  pollMs = 300,
}) {
  if (typeof runtimeRoot !== "string" || runtimeRoot.length === 0) return;
  const ctxRoot = join(runtimeRoot, "contexts");
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (existsSync(ctxRoot)) {
      for (const name of readdirSync(ctxRoot)) {
        if (continuityId && !name.includes(continuityId) && name.length > 0) {
          // contexts may be hashed by identityKey; scan any db present.
        }
        const dbPath = join(ctxRoot, name, "data", "cortexkit", "magic-context", "context.db");
        if (!existsSync(dbPath)) continue;
        try {
          const db = new DatabaseSync(dbPath, { readOnly: true });
          const row = db
            .prepare("SELECT COUNT(*) AS cnt FROM dream_runs WHERE tasks_succeeded > 0 OR finished_at IS NOT NULL")
            .get();
          db.close();
          if (Number(row?.cnt ?? 0) > 0) return;
        } catch {
          // DB may not be initialized yet.
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(50, deadline - now()))));
  }
}

/** Runs Day 2 inside the paired rotation when eligible and captures weather + spoken replies onto scenarioState. */
export async function runDayTwoWithPairCapture(ctx) {
  if (!shouldRunDayTwoBeforePostReset(ctx)) return;
  if (typeof ctx.settleDayOneDreamer === "function") {
    await ctx.settleDayOneDreamer();
  } else if (ctx.runtimeRoot) {
    await waitForRuntimeDreamRunSettle({ runtimeRoot: ctx.runtimeRoot, continuityId: ctx.continuityId ?? "" });
  }
  const dayTwoPieceMark = ctx.presentationPieces.length;
  if (ctx.scenarioState !== null) ctx.scenarioState.dayTwoStartReceiptIndex = ctx.receipts.length;
  if (
    typeof ctx.scenarioConfig?.dayTwoMorningCheckPrompt === "string" &&
    ctx.scenarioConfig.dayTwoMorningCheckPrompt.length > 0
  ) {
    await awaitPostResetCalmWindow({
      getSessionJsonlPath: ctx.scenarioState?.getSessionJsonlPath,
      observeWorld: ctx.scenarioState?.observeWorld,
    });
    const morningWeather =
      typeof ctx.scenarioState?.observeWorld === "function"
        ? await ctx.scenarioState.observeWorld().catch(() => null)
        : null;
    if (morningWeather !== null && typeof ctx.dayWeathers?.get === "function") {
      trackWeather(ctx.dayWeathers.get(2) ?? new Set(), morningWeather);
    }
    const morningReplies = await ctx.scenarioState.askScenarioTurnAndCollect(
      "day2_crow_morning_check",
      [ctx.scenarioConfig.dayTwoMorningCheckPrompt],
      ctx.scenarioConfig.dayTwoWindowMsCap ?? 90_000,
    );
    ctx.scenarioState?.s4RecallReplies?.push(...(Array.isArray(morningReplies) ? morningReplies : []));
    const settleDeadline = Date.now() + 25_000;
    while (Date.now() < settleDeadline && typeof ctx.scenarioState?.observeWorld === "function") {
      const snap = await ctx.scenarioState.observeWorld().catch(() => null);
      if (!snap?.activeExecution) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (
      typeof ctx.scenarioConfig?.dayTwoFarmFollowUpPrompt === "string" &&
      ctx.scenarioConfig.dayTwoFarmFollowUpPrompt.length > 0
    ) {
      await awaitPostResetCalmWindow({
        getSessionJsonlPath: ctx.scenarioState?.getSessionJsonlPath,
        observeWorld: ctx.scenarioState?.observeWorld,
      });
      const farmReplies = await ctx.scenarioState.askScenarioTurnAndCollect(
        "day2_crow_farm_followup",
        [ctx.scenarioConfig.dayTwoFarmFollowUpPrompt],
        ctx.scenarioConfig.dayTwoWindowMsCap ?? 90_000,
      );
      ctx.scenarioState?.s4RecallReplies?.push(...(Array.isArray(farmReplies) ? farmReplies : []));
      const followSettleDeadline = Date.now() + 20_000;
      while (Date.now() < followSettleDeadline && typeof ctx.scenarioState?.observeWorld === "function") {
        const snap = await ctx.scenarioState.observeWorld().catch(() => null);
        if (!snap?.activeExecution) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    recordDayTwoPairState({ ...ctx, dayTwoPieceMark, dayTwoWeathers: ctx.dayWeathers?.get(2) ?? [] });
    return;
  }
  const refusalCheckIn = startOwnLifeRefusalCheckInTimer(ctx);
  try {
    await ctx.runADayOfTheRotation({
      dayOf: 2,
      budgetMs: Math.min(ctx.dayWindowMs, ctx.secondDayWindowMs),
      speakTheTask: ctx.speakTheTask,
    });
  } finally {
    refusalCheckIn.cancel();
    await refusalCheckIn.settled;
  }
  ctx.stopOnAFailedDay();
  recordDayTwoPairState({ ...ctx, dayTwoPieceMark, dayTwoWeathers: ctx.dayWeathers.get(2) ?? [] });
}

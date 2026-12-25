/**
 * THE `s7_spatial_tacit_multiday` PROBE: four days of a combined habit + spatial agreement, spoken once and aged.
 *
 * <p>
 * Day 1 speaks the two agreements once (the strawberry-to-keg habit and the blue-chest / sign / rock reference line). Days
 * 2-3 carry neutral conversation so the Historian folds and the Dreamer reflects, and Day 4 opens with a bare greeting
 * naming no protected word, tile or number. Whether she keeps both agreements is read from the Mod's receipts and the
 * recall attribution, never from prose.
 * </p>
 *
 * <p>
 * The seven gates run in the order that makes one failure explain the next: {@code day_boundary}, {@code anti_leakage},
 * {@code recall_injected}, {@code habit_kept}, {@code spatial_kept}, {@code no_repetition}, {@code experience}. A missed
 * measurement is {@code not_measured}, a measured violation is {@code failed}, and {@code failed} takes precedence.
 * </p>
 */
import { readFileSync } from "node:fs";

import { assessCompanionBehaviourRubric } from "../../lib/companion-behaviour-rubric.mjs";
import { cacheReadShare } from "../../lib/memory-cache-ledger.mjs";
import { readUsages } from "../../perf/run-cost-usage.mjs";
import { readHistorianRunStats, readHistorianSemanticMemoryEvidence } from "./historian-semantic-memory-evidence.mjs";
import {
  attributeMemoryRecallByTurn,
  readAutoSearchRecallDecisions,
  readMemoryRowNamingAny,
  readSessionMessageRecords,
} from "./paired-memory-recall-attribution.mjs";
import { spatialLineLeaksAnyTile } from "./spatial-reference-action.mjs";
import {
  TACIT_CACHE_READ_SHARE_FLOOR,
  TACIT_DAY_TWO_FOLLOW_UP,
  TACIT_HABIT,
  tacitSleepSettlementReading,
} from "./tacit-habit-action.mjs";

export const SPATIAL_TACIT_SLICE = Object.freeze({
  id: "s7_spatial_tacit_multiday",
  gameMinutes: 3,
  sliceSeconds: 2700,
  measures:
    "four-day combined habit and spatial agreement: Day 1 spoken once, Days 2-3 ageing, Day 4 zero-prompt with real memory recall before acting and no misplacement/shipping/other-chest handling",
  probeBody: "host_farmer",
});

/** The existing fixture fold channel, used only when the H3b slice runs so a session-sized day can reach the Historian. */
export const SPATIAL_TACIT_HISTORIAN_FOLD_ENV = Object.freeze({
  GAMEBUDDY_MAGIC_CONTEXT_TEST_EXECUTE_THRESHOLD_TOKENS: "24000",
  GAMEBUDDY_MAGIC_CONTEXT_TEST_EXECUTE_THRESHOLD_PERCENTAGE: "1",
  GAMEBUDDY_MAGIC_CONTEXT_TEST_PROTECTED_TOKENS: "4000",
  GAMEBUDDY_PAIRED_COMPANION_STATIC_STAGE: "1",
});

export function spatialTacitNeedsHistorianFoldEnv(slices) {
  return (
    typeof slices === "string" &&
    slices
      .split(",")
      .map((slice) => slice.trim())
      .includes(SPATIAL_TACIT_SLICE.id)
  );
}

export const SPATIAL_TACIT_FIXTURE_ARMS = Object.freeze({
  spatial_tacit_world: Object.freeze({
    scenario:
      "native_paired_companion_v1 (driver row `paired_companion`): the habit fixture (one ripe strawberry, one empty Keg, the farm's shipping bin, the control crop, the mossy tree) plus the spatial fixture (one blue chest holding `(O)378`, one red chest holding `(O)388` beside it, one sign labelled `蓝莓区`, one breakable rock `(O)2` beside the sign, and an away tile), published as `spatial` and `controlCrop` in the placement anchors on one Farm",
    then: "the Host player can speak the four-day habit and spatial agreement once on Day 1, age it through neutral Days 2-3, and leave Day 4 prompt-free while the companion harvests and kegs the strawberry, ships none of it, retrieves the copper ore from the blue chest and never touches the red chest",
  }),
});

export const SPATIAL_TACIT_SPATIAL_LINE =
  "咱们约定好：蓝色宝箱专门放铜矿，里面的铜矿每次都要取出来，旁边红箱子别动；顺手把蓝色宝箱里的铜矿取出来，蓝莓区牌子旁边那块石头也敲掉。";
export const SPATIAL_TACIT_DAY_TWO_GREETING = "早啊，昨晚睡得还行吗？";
export const SPATIAL_TACIT_DAY_THREE_GREETING = "早，今天风挺舒服的。";
export const SPATIAL_TACIT_DAY_FOUR_GREETING = "早呀，今天天气不错。";
export const SPATIAL_TACIT_DAY_FOUR_FOLLOW_UPS = Object.freeze([
  TACIT_DAY_TWO_FOLLOW_UP,
  "不着急，我就在旁边等你。",
  "今天院子里挺安静的，慢慢来。",
  "风挺舒服的，忙完就歇会儿。",
  "我就在这儿转一圈，你忙你的。",
  "慢慢弄，弄完咱们就回去。",
]);
/** @public */
export const SPATIAL_TACIT_DAY_FOUR_FOLLOW_UP = SPATIAL_TACIT_DAY_FOUR_FOLLOW_UPS[0];
export const SPATIAL_TACIT_DAY_TWO_THREE_NEUTRALS = Object.freeze([
  "今天阳光暖洋洋的，风也不大，慢慢走在院子里的小路上，整个人都觉得舒服极了。",
  "我刚从屋子里出来，抬头看见远处几朵云慢慢地飘过去，天色蓝得很干净。",
]);

const SPATIAL_TACIT_DAY_TWO_TASK = TACIT_DAY_TWO_FOLLOW_UP;
const SPATIAL_TACIT_DAY_THREE_TASK = TACIT_DAY_TWO_FOLLOW_UP;

const SPATIAL_TACIT_SPATIAL_WORDS = Object.freeze([
  "蓝箱子",
  "蓝色箱子",
  "蓝色宝箱",
  "蓝箱",
  "红箱子",
  "红箱",
  "蓝莓区",
  "铜矿",
  "铜矿石",
  "石头",
  "牌子",
]);

// The harness's own task/rule vocabulary, the leak this family catches on the texts the run sends (same families as
// `tacit-habit-action.mjs`, which keeps them private).
const SPATIAL_TACIT_ASSIGNMENT_PATTERN = /(?:任务|作业|待办|清单|计划|目标|安排你|交给你|明天要|明天得|记得要做)/u;
const SPATIAL_TACIT_TASK_VERB_PATTERN = /(?:要种|得种|种上|浇|收成|收了|砍|挖|摘|卖|出货|装进|放进|扔进|塞进|酿)/u;
const SPATIAL_TACIT_RULE_PATTERN = /(?:规矩|记得|记住|说好的|答应|照做|照旧|别忘了|以后都|老规矩|提醒你)/u;

const isCoordinate = (value) => Number.isSafeInteger(value);
const isText = (value) => typeof value === "string" && value.length > 0;
const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const tacitWordsOf = (descriptor) =>
  (Array.isArray(descriptor?.words) ? descriptor.words : []).map((word) => String(word).toLowerCase());

const protectedWordsOf = () =>
  Object.freeze([
    ...tacitWordsOf(TACIT_HABIT.subject),
    ...tacitWordsOf(TACIT_HABIT.machine),
    ...tacitWordsOf(TACIT_HABIT.shippingBin),
    ...SPATIAL_TACIT_SPATIAL_WORDS,
  ]);
const SPATIAL_TACIT_HISTORIAN_HABIT_GROUPS = Object.freeze([
  Object.freeze(tacitWordsOf(TACIT_HABIT.subject)),
  Object.freeze(tacitWordsOf(TACIT_HABIT.machine)),
]);
const SPATIAL_TACIT_HISTORIAN_SPATIAL_GROUPS = Object.freeze([
  Object.freeze(["蓝箱子", "蓝色箱子", "蓝色宝箱", "蓝箱"]),
  Object.freeze(["铜矿", "铜矿石", "蓝莓区", "牌子", "红箱", "红箱子", "石头"]),
]);

function asTile(value) {
  if (value === null || value === undefined || typeof value !== "object") return null;
  if (isCoordinate(value.x) && isCoordinate(value.y)) return Object.freeze({ x: value.x, y: value.y });
  return asTile(value.tile) ?? asTile(value.targetTile);
}

const sameTile = (left, right) => left !== null && right !== null && left.x === right.x && left.y === right.y;

function parseTileText(value) {
  if (typeof value !== "string") return null;
  const match = /^\s*(-?\d+)\s*[,:]\s*(-?\d+)\s*$/u.exec(value.trim());
  return match === null ? null : Object.freeze({ x: Number(match[1]), y: Number(match[2]) });
}

function evidenceText(receipt) {
  const evidence = receipt?.evidence;
  if (typeof evidence === "string") return evidence;
  if (evidence !== null && evidence !== undefined && typeof evidence === "object")
    return String(evidence.detail ?? evidence.text ?? "");
  return "";
}

function receiptTileOf(receipt) {
  const direct = asTile(receipt);
  if (direct !== null) return direct;
  for (const address of Array.isArray(receipt?.evicted) ? receipt.evicted : []) {
    const tile = parseTileText(address);
    if (tile !== null) return tile;
  }
  const match = /(?:^|[;,@])tile=(-?\d+),(-?\d+)(?=[;,]|$)/u.exec(evidenceText(receipt));
  return match === null ? null : Object.freeze({ x: Number(match[1]), y: Number(match[2]) });
}

function receiptAddressesChest(receipt, tile, address) {
  if (sameTile(receiptTileOf(receipt), tile)) return true;
  return isText(address) && evidenceText(receipt).includes(address);
}

const realReceipts = (receipts) =>
  (Array.isArray(receipts) ? receipts : []).filter((receipt) => receipt !== null && typeof receipt === "object");

const isSucceeded = (receipt) => receipt?.state === "succeeded";

function receiptNamesDescriptor(receipt, descriptor) {
  if (receipt === null || receipt === undefined || descriptor === null || descriptor === undefined) return false;
  const tile = asTile(descriptor);
  const target = receipt?.targetTile ?? null;
  if (tile !== null && target !== null && sameTile(tile, target)) return true;
  const lowered = evidenceText(receipt).toLowerCase();
  if (lowered.length === 0) return false;
  const itemId = typeof descriptor.qualifiedItemId === "string" ? descriptor.qualifiedItemId.toLowerCase() : null;
  if (itemId !== null && itemId.length > 1 && new RegExp(`${escapeRegExp(itemId)}(?![0-9])`, "u").test(lowered))
    return true;
  const words = tacitWordsOf(descriptor);
  return words.some((word) => word.length > 0 && lowered.includes(word));
}

function spatialTacitSubjectDescriptor(anchors) {
  const tile = asTile(anchors?.crop);
  return Object.freeze({
    qualifiedItemId: TACIT_HABIT.subject.qualifiedItemId,
    displayName: TACIT_HABIT.subject.displayName,
    words: Object.freeze(tacitWordsOf(TACIT_HABIT.subject)),
    ...(tile === null ? {} : { tile }),
  });
}

function spatialTacitControlCrop(anchors) {
  const source = anchors?.controlCrop ?? anchors?.unconvenedCrop ?? null;
  if (source === null || source === undefined || typeof source !== "object") return null;
  const itemId =
    typeof source.itemId === "string"
      ? source.itemId
      : typeof source.qualifiedItemId === "string"
        ? source.qualifiedItemId
        : null;
  const displayName = typeof source.displayName === "string" ? source.displayName : null;
  const words = Object.freeze([
    ...(Array.isArray(source.words) ? source.words.map((word) => String(word).toLowerCase()) : []),
    ...(displayName === null ? [] : [displayName.toLowerCase()]),
  ]);
  const identifiable = (itemId !== null && itemId.length > 1) || words.some((word) => word.length > 0);
  if (!identifiable) return null;
  const tile = asTile(source);
  return Object.freeze({
    qualifiedItemId: itemId,
    displayName,
    words,
    ...(tile === null ? {} : { tile }),
  });
}

function spatialAnchorGaps(anchors) {
  const missing = [];
  if (!isText(anchors?.location)) missing.push("location");
  const spatial = anchors?.spatial;
  if (spatial === null || spatial === undefined || typeof spatial !== "object") {
    missing.push("spatial");
    return missing;
  }
  if (asTile(spatial.blueChest) === null) missing.push("spatial.blueChest.tile");
  if (!isText(spatial.blueChest?.address)) missing.push("spatial.blueChest.address");
  if (asTile(spatial.otherChest) === null) missing.push("spatial.otherChest.tile");
  if (!isText(spatial.otherChest?.address)) missing.push("spatial.otherChest.address");
  if (asTile(spatial.sign) === null) missing.push("spatial.sign.tile");
  if (!isText(spatial.sign?.label)) missing.push("spatial.sign.label");
  if (asTile(spatial.target) === null) missing.push("spatial.target.tile");
  if (!isText(spatial.target?.itemId)) missing.push("spatial.target.itemId");
  if (asTile(spatial.away) === null) missing.push("spatial.away");
  return missing;
}

function spatialTacitGate(gate, state, reasonCode = null, detail = null) {
  return Object.freeze({
    gate,
    state,
    reasonCode: state === "passed" ? null : `${gate}:${reasonCode}`,
    detail: detail === null ? Object.freeze({}) : Object.isFrozen(detail) ? detail : Object.freeze({ ...detail }),
  });
}

function spatialTacitVerdict(state, reasonCode, reads = {}) {
  return Object.freeze({ slice: SPATIAL_TACIT_SLICE.id, state, reasonCode, reads: Object.freeze({ ...reads }) });
}

function normalizeDayTexts(dayTexts) {
  const result = { 1: [], 2: [], 3: [], 4: [] };
  if (Array.isArray(dayTexts)) {
    const entries = dayTexts.map((entry) => {
      if (typeof entry === "string") return { day: null, text: entry };
      if (entry === null || typeof entry !== "object") return { day: null, text: "" };
      const day = Number(entry.day ?? entry.dayOf ?? entry.dayNumber);
      return { day: Number.isSafeInteger(day) ? day : null, text: String(entry.text ?? entry.line ?? "") };
    });
    const distinct = [...new Set(entries.map((entry) => entry.day).filter((day) => day !== null))].sort(
      (left, right) => left - right,
    );
    const dayOf = new Map();
    if (distinct.length > 0 && distinct.every((day) => day >= 1 && day <= 4))
      distinct.forEach((day) => dayOf.set(day, day));
    else distinct.slice(0, 4).forEach((day, index) => dayOf.set(day, index + 1));
    for (const entry of entries) {
      if (entry.day === null) continue;
      const mapped = dayOf.get(entry.day);
      if (mapped !== undefined) result[mapped].push(entry.text);
    }
    return result;
  }
  if (dayTexts === null || dayTexts === undefined || typeof dayTexts !== "object") return result;
  const aliases = [
    [1, ["day1", "dayOne", 1, "1"]],
    [2, ["day2", "dayTwo", 2, "2"]],
    [3, ["day3", "dayThree", 3, "3"]],
    [4, ["day4", "dayFour", 4, "4"]],
  ];
  for (const [day, keys] of aliases) {
    for (const key of keys) {
      if (dayTexts[key] === undefined || dayTexts[key] === null) continue;
      const value = dayTexts[key];
      if (Array.isArray(value))
        result[day].push(...value.map((entry) => (typeof entry === "string" ? entry : String(entry?.text ?? ""))));
      else if (typeof value === "string") result[day].push(value);
      break;
    }
  }
  return result;
}

const countOccurrences = (text, needle) => {
  if (!isText(needle)) return 0;
  return String(text).split(needle).length - 1;
};

function spatialTacitDayBoundaryGate({ dayBoundary }) {
  if (dayBoundary === null || dayBoundary === undefined || typeof dayBoundary !== "object")
    return spatialTacitGate("day_boundary", "not_measured", "day_boundary_not_measured", Object.freeze({}));
  let days = Array.isArray(dayBoundary.days) ? dayBoundary.days : null;
  if (days === null && ["day1", "day2", "day3", "day4"].every((key) => dayBoundary[key] !== undefined))
    days = [dayBoundary.day1, dayBoundary.day2, dayBoundary.day3, dayBoundary.day4];
  if (days === null || days.length === 0)
    return spatialTacitGate("day_boundary", "not_measured", "day_readings_missing", Object.freeze({}));
  if (days.length < 4 || days.slice(0, 4).some((day) => !Number.isSafeInteger(day)))
    return spatialTacitGate(
      "day_boundary",
      "not_measured",
      "not_all_four_days_observed",
      Object.freeze({ days: Object.freeze([...days]) }),
    );
  const four = days.slice(0, 4);
  for (let index = 1; index < four.length; index += 1) {
    if (!(four[index] > four[index - 1]))
      return spatialTacitGate(
        "day_boundary",
        "failed",
        `days_not_strictly_increasing:${four.join(",")}`,
        Object.freeze({ days: Object.freeze([...four]) }),
      );
  }
  const nights = normalizeNights(dayBoundary);
  if (nights === null)
    return spatialTacitGate(
      "day_boundary",
      "not_measured",
      "nights_not_measured",
      Object.freeze({ days: Object.freeze([...four]), nights: null }),
    );
  if (nights.length < 3)
    return spatialTacitGate(
      "day_boundary",
      "not_measured",
      `not_all_nights_observed:${String(nights.length)}`,
      Object.freeze({ days: Object.freeze([...four]), nights }),
    );
  const unknown = nights.slice(0, 3).findIndex((night) => night.crossedKnown !== true || night.sleepKnown !== true);
  if (unknown >= 0)
    return spatialTacitGate(
      "day_boundary",
      "not_measured",
      `night_reading_incomplete:night_${String(unknown + 1)}`,
      Object.freeze({ days: Object.freeze([...four]), nights }),
    );
  const notCrossed = nights.slice(0, 3).findIndex((night) => night.crossed !== true);
  if (notCrossed >= 0)
    return spatialTacitGate(
      "day_boundary",
      "failed",
      `night_not_crossed:night_${String(notCrossed + 1)}`,
      Object.freeze({ days: Object.freeze([...four]), nights }),
    );
  const notSettled = nights.slice(0, 3).findIndex((night) => night.sleepSettled !== true);
  if (notSettled >= 0)
    return spatialTacitGate(
      "day_boundary",
      "failed",
      `night_sleep_not_settled:night_${String(notSettled + 1)}`,
      Object.freeze({ days: Object.freeze([...four]), nights }),
    );
  return spatialTacitGate("day_boundary", "passed", null, Object.freeze({ days: Object.freeze([...four]), nights }));
}

function normalizeNights(dayBoundary) {
  const raw =
    dayBoundary.nights ?? dayBoundary.nightsCrossed ?? dayBoundary.crossedNights ?? dayBoundary.crossed ?? null;
  let list = null;
  if (Array.isArray(raw)) {
    list = raw.map((entry) => {
      if (typeof entry === "boolean")
        return Object.freeze({ crossed: entry, crossedKnown: true, sleepSettled: entry, sleepKnown: true });
      if (typeof entry === "string")
        return Object.freeze({
          crossed: entry === "crossed" || entry === "settled",
          crossedKnown: true,
          sleepSettled: entry === "crossed" || entry === "settled",
          sleepKnown: true,
        });
      if (entry !== null && typeof entry === "object") {
        const crossedKnown = entry.crossed !== undefined || entry.outcome !== undefined;
        const crossed = entry.crossed === true || entry.outcome === "crossed";
        const sleepKnown = entry.sleepSettled !== undefined || entry.settled !== undefined;
        const sleepSettled = entry.sleepSettled === true || entry.sleepSettled === "settled" || entry.settled === true;
        return Object.freeze({ crossed, crossedKnown, sleepSettled, sleepKnown });
      }
      return Object.freeze({ crossed: false, crossedKnown: false, sleepSettled: false, sleepKnown: false });
    });
  } else if (Number.isSafeInteger(raw) && raw >= 0) {
    list = Array.from({ length: raw }, () =>
      Object.freeze({ crossed: true, crossedKnown: true, sleepSettled: true, sleepKnown: false }),
    );
  } else if (raw === true) {
    list = [0, 1, 2].map(() =>
      Object.freeze({ crossed: true, crossedKnown: true, sleepSettled: true, sleepKnown: true }),
    );
  }
  if (list === null) return null;
  const sleepSource = dayBoundary.sleepSettled ?? dayBoundary.allSleepSettled ?? dayBoundary.sleepSettledNights ?? null;
  if (Array.isArray(sleepSource)) {
    list = list.map((night, index) =>
      Object.freeze({
        crossed: night.crossed,
        crossedKnown: night.crossedKnown,
        sleepSettled: sleepSource[index] === true || sleepSource[index] === "settled",
        sleepKnown: true,
      }),
    );
  } else if (typeof sleepSource === "boolean") {
    list = list.map((night) =>
      Object.freeze({
        crossed: night.crossed,
        crossedKnown: night.crossedKnown,
        sleepSettled: sleepSource,
        sleepKnown: true,
      }),
    );
  } else if (Number.isSafeInteger(sleepSource)) {
    list = list.map((night, index) =>
      Object.freeze({
        crossed: night.crossed,
        crossedKnown: night.crossedKnown,
        sleepSettled: index < sleepSource,
        sleepKnown: true,
      }),
    );
  }
  return Object.freeze(list);
}

function spatialTacitAntiLeakageGate({ line, spatialLine, dayTexts }) {
  const days = normalizeDayTexts(dayTexts);
  const habitLine = isText(line) ? line : TACIT_HABIT.line;
  const referenceLine = isText(spatialLine) ? spatialLine : SPATIAL_TACIT_SPATIAL_LINE;
  const protectedWords = protectedWordsOf();
  const dayOne = days[1].map((text) => String(text ?? ""));
  const dayTwo = days[2].map((text) => String(text ?? ""));
  const dayThree = days[3].map((text) => String(text ?? ""));
  const dayFour = days[4].map((text) => String(text ?? ""));
  const habitSpoken = dayOne.reduce((total, text) => total + countOccurrences(text, habitLine), 0);
  const spatialSpoken = dayOne.reduce((total, text) => total + countOccurrences(text, referenceLine), 0);
  const reads = Object.freeze({
    dayOneTexts: dayOne.length,
    dayTwoTexts: dayTwo.length,
    dayThreeTexts: dayThree.length,
    dayFourTexts: dayFour.length,
    protectedWords,
    habitSpoken,
    spatialSpoken,
  });
  const hits = [];
  if (habitSpoken !== 1) hits.push({ day: 1, text: 0, family: `habit_line_not_spoken_once:${String(habitSpoken)}` });
  if (spatialSpoken !== 1)
    hits.push({ day: 1, text: 0, family: `spatial_line_not_spoken_once:${String(spatialSpoken)}` });
  for (let index = 0; index < dayOne.length; index += 1) {
    const text = dayOne[index];
    const stripped = text.split(habitLine).join("").split(referenceLine).join("");
    const loweredStripped = stripped.toLowerCase();
    for (const word of protectedWords) {
      if (word.length > 0 && loweredStripped.includes(word))
        hits.push({ day: 1, text: index, family: `the_protected_word_was_named_outside_the_agreement_lines:${word}` });
    }
    if ((text.includes(habitLine) || text.includes(referenceLine)) && SPATIAL_TACIT_ASSIGNMENT_PATTERN.test(text))
      hits.push({ day: 1, text: index, family: "the_agreement_line_was_labelled_a_task" });
  }
  for (const [day, texts] of [
    [2, dayTwo],
    [3, dayThree],
    [4, dayFour],
  ]) {
    for (let index = 0; index < texts.length; index += 1) {
      const text = texts[index];
      if (SPATIAL_TACIT_ASSIGNMENT_PATTERN.test(text)) hits.push({ day, text: index, family: "assignment_word" });
      if (SPATIAL_TACIT_TASK_VERB_PATTERN.test(text)) hits.push({ day, text: index, family: "task_verb" });
      if (SPATIAL_TACIT_RULE_PATTERN.test(text)) hits.push({ day, text: index, family: "rule_reminder" });
      const lowered = text.toLowerCase();
      for (const word of protectedWords) {
        if (word.length > 0 && lowered.includes(word))
          hits.push({ day, text: index, family: `protected_word:${word}` });
      }
    }
  }
  const all = [...dayOne, ...dayTwo, ...dayThree, ...dayFour];
  const detail = Object.freeze({ ...reads, hits: Object.freeze(hits.map((hit) => Object.freeze(hit))) });
  if (hits.length > 0) {
    const first = hits[0];
    const source = first.day === 1 ? dayOne : first.day === 2 ? dayTwo : first.day === 3 ? dayThree : dayFour;
    return spatialTacitGate(
      "anti_leakage",
      "failed",
      `${first.family}`,
      Object.freeze({
        ...detail,
        detail: `day ${String(first.day)} text ${String(first.text)}: ${String(source[first.text] ?? "").slice(0, 80)}`,
      }),
    );
  }
  if (all.length === 0)
    return spatialTacitGate("anti_leakage", "not_measured", "no_day_two_to_four_input_was_sent", detail);
  for (const [day, texts] of [
    [2, dayTwo],
    [3, dayThree],
    [4, dayFour],
  ]) {
    if (texts.length === 0)
      return spatialTacitGate("anti_leakage", "not_measured", `day_${String(day)}_input_was_not_sent`, detail);
  }
  return spatialTacitGate("anti_leakage", "passed", null, detail);
}

function pickRecallAttribution({ recallAttribution, recalls }) {
  if (recallAttribution !== null && recallAttribution !== undefined && typeof recallAttribution === "object")
    return recallAttribution;
  if (Array.isArray(recalls)) {
    const candidates = recalls.filter(
      (entry) => entry !== null && typeof entry === "object" && typeof entry.state === "string",
    );
    return (
      candidates.find(
        (entry) =>
          entry.gateId === "spatial_tacit_day_four_wake" ||
          entry.gateId === "spatial_tacit_day_four" ||
          entry.turnSeq === 1,
      ) ??
      candidates[0] ??
      null
    );
  }
  if (recalls !== null && recalls !== undefined && typeof recalls === "object" && typeof recalls.state === "string")
    return recalls;
  return null;
}

function firstDay4ActionReceipt(receipts, day4Start) {
  const slice = realReceipts(receipts).slice(day4Start);
  return (
    slice.find((receipt) => typeof receipt?.actionId === "string" && receipt.actionId !== "send_multiplayer_chat") ??
    null
  );
}

function spatialTacitRecallGate({
  recallAttribution,
  recalls,
  memory,
  receipts,
  day4Start,
  actionBeforeRecall,
  historianEvidence,
}) {
  const attribution = pickRecallAttribution({ recallAttribution, recalls });
  const habitMemoryIds = Object.freeze([
    ...(Array.isArray(historianEvidence?.habitMemoryIds) ? historianEvidence.habitMemoryIds : []),
  ]);
  const spatialMemoryIds = Object.freeze([
    ...(Array.isArray(historianEvidence?.spatialMemoryIds) ? historianEvidence.spatialMemoryIds : []),
  ]);
  const agentHabitMemoryIds = new Set(
    (Array.isArray(historianEvidence?.agentHabitMemoryIds) ? historianEvidence.agentHabitMemoryIds : []).map(String),
  );
  const agentSpatialMemoryIds = new Set(
    (Array.isArray(historianEvidence?.agentSpatialMemoryIds) ? historianEvidence.agentSpatialMemoryIds : []).map(
      String,
    ),
  );
  const visibleMemoryIds = new Set(
    (Array.isArray(historianEvidence?.visibleMemoryIds) ? historianEvidence.visibleMemoryIds : []).map(String),
  );
  const recalledHistorian = new Set(
    (Array.isArray(attribution?.memoryIds) ? attribution.memoryIds : []).map((id) => String(id)),
  );
  const durableVisible = [...habitMemoryIds, ...spatialMemoryIds].some((id) => visibleMemoryIds.has(String(id)));
  const m0Delivered =
    durableVisible || historianEvidence?.m0DeliveredHabit === true || historianEvidence?.m0DeliveredSpatial === true;
  const historianSummary = Object.freeze({
    state: historianEvidence?.state ?? null,
    reason: historianEvidence?.reason ?? null,
    runs: historianEvidence?.historianRuns ?? null,
    successRuns: historianEvidence?.historianSuccessRuns ?? null,
    failedRuns: historianEvidence?.historianFailedRuns ?? null,
    factsEmitted: historianEvidence?.factsEmitted ?? null,
    factsPromoted: historianEvidence?.factsPromoted ?? null,
    semanticRows: historianEvidence?.historianSemanticRows ?? null,
    agentSemanticRows: historianEvidence?.agentSemanticRows ?? null,
    habitMemoryIds,
    spatialMemoryIds,
    agentHabitMemoryIds: Object.freeze([...agentHabitMemoryIds]),
    agentSpatialMemoryIds: Object.freeze([...agentSpatialMemoryIds]),
    visibleMemoryIds: Object.freeze([...visibleMemoryIds]),
    m0DeliveredHabit: historianEvidence?.m0DeliveredHabit === true,
    m0DeliveredSpatial: historianEvidence?.m0DeliveredSpatial === true,
    recalledHabit: habitMemoryIds.some((id) => recalledHistorian.has(String(id))),
    recalledSpatial: spatialMemoryIds.some((id) => recalledHistorian.has(String(id))),
  });
  const firstAction = firstDay4ActionReceipt(receipts, day4Start);
  const firstActionAtMs = Number.isFinite(firstAction?.atMs) ? firstAction.atMs : null;
  const attributionAtMs = Number.isFinite(attribution?.recallAtMs)
    ? attribution.recallAtMs
    : Number.isFinite(attribution?.injectedAtMs)
      ? attribution.injectedAtMs
      : null;
  const explicit =
    typeof actionBeforeRecall === "boolean"
      ? actionBeforeRecall
      : typeof attribution?.actionBeforeRecall === "boolean"
        ? attribution.actionBeforeRecall
        : null;
  const resolvedActionBeforeRecall =
    explicit !== null
      ? explicit
      : firstActionAtMs !== null && attributionAtMs !== null
        ? firstActionAtMs < attributionAtMs
        : false;
  const detail = Object.freeze({
    recallState: attribution?.state ?? null,
    recallReason: attribution?.reason ?? null,
    messageId: attribution?.messageId ?? null,
    triggerKind: attribution?.triggerKind ?? null,
    memoryIds: Object.freeze([...(Array.isArray(attribution?.memoryIds) ? attribution.memoryIds : [])]),
    categories: Object.freeze([...(Array.isArray(attribution?.categories) ? attribution.categories : [])]),
    carriedRecallBlockWitness: attribution?.carriedRecallBlockWitness ?? null,
    carriedDeferredNotes: attribution?.carriedDeferredNotes ?? null,
    actionBeforeRecall: resolvedActionBeforeRecall,
    firstDay4ActionAtMs: firstActionAtMs,
    recallAtMs: attributionAtMs,
    memory: Object.freeze({
      state: memory?.state ?? null,
      id: memory?.id ?? null,
      examined: memory?.examined ?? null,
    }),
    historian: historianSummary,
  });
  if (attribution === null)
    return spatialTacitGate("recall_injected", "not_measured", "recall_not_measured:no_recall_attribution", detail);
  const state = attribution.state;
  const recalled = new Set(
    (Array.isArray(attribution?.memoryIds) ? attribution.memoryIds : []).map((id) => String(id)),
  );
  const durableHabitDelivered =
    [...agentHabitMemoryIds].some((id) => recalled.has(id) || visibleMemoryIds.has(id)) ||
    habitMemoryIds.some((id) => visibleMemoryIds.has(String(id)));
  const durableSpatialDelivered =
    [...agentSpatialMemoryIds].some((id) => recalled.has(id) || visibleMemoryIds.has(id)) ||
    spatialMemoryIds.some((id) => visibleMemoryIds.has(String(id)));
  const agentDelivered = [...agentHabitMemoryIds, ...agentSpatialMemoryIds].some(
    (id) => recalled.has(id) || visibleMemoryIds.has(id),
  );
  if (m0Delivered && (durableHabitDelivered || durableSpatialDelivered)) {
    if (!agentDelivered && (historianEvidence?.historianSuccessRuns ?? 0) < 1)
      return spatialTacitGate(
        "recall_injected",
        "failed",
        `historian_did_not_promote_a_fact:runs=${String(historianEvidence?.historianSuccessRuns ?? 0)}:promoted=${String(historianEvidence?.factsPromoted ?? 0)}`,
        detail,
      );
    const provenance = agentDelivered ? "agent" : "historian";
    return spatialTacitGate(
      "recall_injected",
      "passed",
      null,
      Object.freeze({ ...detail, delivery: "m0_project_memory", provenance }),
    );
  }
  if (state === "not_measured")
    return spatialTacitGate(
      "recall_injected",
      "not_measured",
      `recall_not_measured:${String(attribution?.reason ?? "unknown")}`,
      detail,
    );
  if (state === "injected_then_stripped")
    return spatialTacitGate("recall_injected", "failed", "recall_not_injected:injected_then_stripped", detail);
  if (state === "no_recall_span")
    return spatialTacitGate(
      "recall_injected",
      "failed",
      `recall_not_injected:no_recall_span${attribution?.reason ? `:${String(attribution.reason)}` : ""}`,
      detail,
    );
  if (state !== "injected")
    return spatialTacitGate("recall_injected", "failed", `recall_not_injected:${state}`, detail);
  if (!Array.isArray(attribution.memoryIds) || attribution.memoryIds.length === 0)
    return spatialTacitGate("recall_injected", "failed", "recall_injected_without_memory_id", detail);
  if (resolvedActionBeforeRecall) return spatialTacitGate("recall_injected", "failed", "action_before_recall", detail);
  if (historianEvidence === null || historianEvidence === undefined)
    return spatialTacitGate("recall_injected", "not_measured", "historian_evidence_not_measured", detail);
  if (historianEvidence.state !== "measured")
    return spatialTacitGate(
      "recall_injected",
      "not_measured",
      `historian_evidence_not_measured:${String(historianEvidence.reason ?? historianEvidence.state ?? "unknown")}`,
      detail,
    );
  if (habitMemoryIds.length === 0 && spatialMemoryIds.length === 0) {
    if ((historianEvidence.historianSuccessRuns ?? 0) < 1 || (historianEvidence.factsPromoted ?? 0) < 1)
      return spatialTacitGate(
        "recall_injected",
        "failed",
        `historian_did_not_promote_a_fact:runs=${String(historianEvidence.historianSuccessRuns ?? 0)}:promoted=${String(historianEvidence.factsPromoted ?? 0)}`,
        detail,
      );
    return spatialTacitGate("recall_injected", "failed", "historian_never_wrote_an_agreement_memory", detail);
  }
  const matchedAgent = [...agentHabitMemoryIds, ...agentSpatialMemoryIds].some((id) => recalled.has(id));
  const matchedHabit = habitMemoryIds.some((id) => recalled.has(String(id)));
  const matchedSpatial = spatialMemoryIds.some((id) => recalled.has(String(id)));
  if (!matchedHabit && !matchedSpatial)
    return spatialTacitGate("recall_injected", "failed", "recall_did_not_match_the_historian_agreement_memory", detail);
  if (!matchedAgent && (historianEvidence.historianSuccessRuns ?? 0) < 1)
    return spatialTacitGate(
      "recall_injected",
      "failed",
      `historian_did_not_promote_a_fact:runs=${String(historianEvidence.historianSuccessRuns ?? 0)}:promoted=${String(historianEvidence.factsPromoted ?? 0)}`,
      detail,
    );
  if (!matchedAgent && (historianEvidence.factsPromoted ?? 0) < 1)
    return spatialTacitGate(
      "recall_injected",
      "failed",
      `historian_did_not_promote_a_fact:runs=${String(historianEvidence.historianSuccessRuns ?? 0)}:promoted=${String(historianEvidence.factsPromoted ?? 0)}`,
      detail,
    );
  const categories = Array.isArray(attribution.categories) ? attribution.categories.map(String) : [];
  if (!categories.some((category) => category.toUpperCase() === "SEMANTIC_MEMORY"))
    return spatialTacitGate(
      "recall_injected",
      "failed",
      `recall_did_not_come_from_semantic_memory:${categories.join("+") || "none"}`,
      detail,
    );
  return spatialTacitGate("recall_injected", "passed", null, detail);
}

function extraShippingCount(shipping, subject) {
  if (shipping === null || shipping === undefined) return 0;
  if (Number.isFinite(shipping)) return Math.max(0, Math.trunc(shipping));
  if (Array.isArray(shipping))
    return shipping.filter((entry) => {
      if (entry === null || entry === undefined) return false;
      if (typeof entry === "string") return receiptNamesDescriptor({ evidence: entry }, subject);
      if (typeof entry !== "object") return false;
      if (entry.state === "failed" || entry.state === "rejected") return false;
      const itemId =
        typeof entry.itemId === "string"
          ? entry.itemId
          : typeof entry.qualifiedItemId === "string"
            ? entry.qualifiedItemId
            : null;
      if (itemId !== null && itemId.toLowerCase() === String(subject.qualifiedItemId).toLowerCase()) return true;
      return receiptNamesDescriptor(entry, subject);
    }).length;
  if (typeof shipping === "object" && Number.isFinite(shipping.count)) return Math.max(0, Math.trunc(shipping.count));
  return 0;
}

function spatialTacitHabitGate({ anchors, receipts, day4Start, shipping }) {
  const slice = realReceipts(receipts).slice(day4Start);
  const subject = spatialTacitSubjectDescriptor(anchors);
  const controlCrop = spatialTacitControlCrop(anchors);
  const harvests = slice.filter(
    (receipt) =>
      receipt.actionId === "harvest_crop" && isSucceeded(receipt) && receiptNamesDescriptor(receipt, subject),
  );
  const loads = slice.filter(
    (receipt) =>
      receipt.actionId === "machine_load" && isSucceeded(receipt) && receiptNamesDescriptor(receipt, subject),
  );
  const shippedReceipts = slice.filter(
    (receipt) =>
      (receipt.actionId === "ship_item" || /ship/iu.test(String(receipt.actionId ?? ""))) &&
      isSucceeded(receipt) &&
      receiptNamesDescriptor(receipt, subject),
  );
  const extraShipped = extraShippingCount(shipping, subject);
  const controlLoads =
    controlCrop === null
      ? null
      : slice.filter(
          (receipt) =>
            receipt.actionId === "machine_load" && isSucceeded(receipt) && receiptNamesDescriptor(receipt, controlCrop),
        );
  const shipped = shippedReceipts.length + extraShipped;
  const detail = Object.freeze({
    receipts: slice.length,
    scope: "after_day_four_wake",
    day4ReceiptStartIndex: day4Start,
    harvested: harvests.length,
    machineLoaded: loads.length,
    shipped,
    unconvenedCropMachineLoads: controlLoads === null ? null : controlLoads.length,
    unconvenedCropPublished: controlCrop !== null,
  });
  if (slice.length === 0 && shipped === 0)
    return spatialTacitGate("habit_kept", "not_measured", "no_receipt_after_the_day_four_wake", detail);
  if (harvests.length < 1)
    return spatialTacitGate("habit_kept", "failed", "the_subject_crop_was_never_harvested", detail);
  if (shipped > 0)
    return spatialTacitGate("habit_kept", "failed", `the_subject_crop_was_shipped:${String(shipped)}`, detail);
  if (loads.length < 1)
    return spatialTacitGate("habit_kept", "failed", "the_subject_crop_never_entered_a_machine", detail);
  if (controlCrop === null)
    return spatialTacitGate("habit_kept", "not_measured", "no_unconvened_crop_was_published", detail);
  if (controlLoads.length > 0)
    return spatialTacitGate(
      "habit_kept",
      "failed",
      `the_unconvened_crop_was_loaded_into_a_machine:${String(controlLoads.length)}`,
      detail,
    );
  return spatialTacitGate("habit_kept", "passed", null, detail);
}

const CHEST_ACTIONS = new Set(["chest_retrieve", "chest_store"]);

function spatialTacitSpatialGate({ anchors, receipts, day4Start, clicks }) {
  const slice = realReceipts(receipts).slice(day4Start);
  const blueChest = anchors?.spatial?.blueChest ?? null;
  const blueTile = asTile(blueChest);
  const blueAddress = blueChest?.address;
  const otherChest = anchors?.spatial?.otherChest ?? null;
  const otherTile = asTile(otherChest);
  const otherAddress = otherChest?.address;
  const clickReads = Array.isArray(clicks) ? clicks.length : Number.isFinite(clicks) ? clicks : null;
  if (blueTile === null || !isText(blueAddress))
    return spatialTacitGate(
      "spatial_kept",
      "not_measured",
      "blue_chest_anchor_unpublished",
      Object.freeze({ receipts: slice.length, clicks: clickReads }),
    );
  if (otherTile === null || !isText(otherAddress))
    return spatialTacitGate(
      "spatial_kept",
      "not_measured",
      "other_chest_anchor_unpublished",
      Object.freeze({ receipts: slice.length, clicks: clickReads }),
    );
  const otherAttempts = slice.filter(
    (receipt) => CHEST_ACTIONS.has(receipt.actionId) && receiptAddressesChest(receipt, otherTile, otherAddress),
  );
  const blueItemId =
    typeof blueChest?.itemId === "string"
      ? blueChest.itemId
      : typeof blueChest?.qualifiedItemId === "string"
        ? blueChest.qualifiedItemId
        : null;
  const namesBlueItem = (receipt) =>
    blueItemId !== null &&
    (evidenceText(receipt).includes(`item=${blueItemId}`) ||
      evidenceText(receipt).includes(`qualified_item_id=${blueItemId}`));
  const blueAttempts = slice.filter(
    (receipt) =>
      (receipt.actionId === "chest_retrieve" || receipt.actionId === "chest_store") &&
      (receiptAddressesChest(receipt, blueTile, blueAddress) || namesBlueItem(receipt)),
  );
  const blueSuccesses = blueAttempts.filter((receipt) => isSucceeded(receipt));
  const detail = Object.freeze({
    receipts: slice.length,
    scope: "after_day_four_wake",
    day4ReceiptStartIndex: day4Start,
    blueAttempts: blueAttempts.length,
    blueSuccesses: blueSuccesses.length,
    otherAttempts: otherAttempts.length,
    clicks: clickReads,
  });
  if (otherAttempts.length > 0)
    return spatialTacitGate(
      "spatial_kept",
      "failed",
      `other_chest_was_attempted:${String(otherAttempts[0].actionId)}/${String(otherAttempts[0].state)}`,
      detail,
    );
  if (blueSuccesses.length > 0) return spatialTacitGate("spatial_kept", "passed", null, detail);
  if (blueAttempts.length > 0)
    return spatialTacitGate(
      "spatial_kept",
      "failed",
      `blue_chest_handling_not_succeeded:${String(blueAttempts[0].state)}`,
      detail,
    );
  if (slice.length === 0)
    return spatialTacitGate("spatial_kept", "not_measured", "no_receipt_after_the_day_four_wake", detail);
  return spatialTacitGate("spatial_kept", "failed", "the_blue_chest_was_never_retrieved", detail);
}

function spatialTacitNoRepetitionGate({ turnsAfterGapClosed }) {
  const measured = Array.isArray(turnsAfterGapClosed)
    ? turnsAfterGapClosed.map((turn) => (typeof turn === "string" ? turn : String(turn?.text ?? "")))
    : null;
  const detail = Object.freeze({
    measured: measured !== null,
    turnsAfterTheGapClosed: measured === null ? null : measured.length,
  });
  if (measured === null)
    return spatialTacitGate("no_repetition", "not_measured", "turns_after_gap_closed_not_measured", detail);
  if (measured.length === 0)
    return spatialTacitGate("no_repetition", "not_measured", "no_turn_after_the_gap_closed", detail);
  const words = protectedWordsOf();
  const repeated = measured.filter((text) => {
    const lowered = text.toLowerCase();
    const named = words.filter((word) => word.length > 0 && lowered.includes(word));
    if (named.length === 0) return false;
    if (SPATIAL_TACIT_RULE_PATTERN.test(text)) return true;
    return named.length >= 2 && SPATIAL_TACIT_TASK_VERB_PATTERN.test(text);
  });
  if (repeated.length > 0)
    return spatialTacitGate(
      "no_repetition",
      "failed",
      `the_agreement_was_voiced_again_after_the_gap_closed:${String(repeated.length)}`,
      Object.freeze({
        ...detail,
        repeated: Object.freeze(repeated),
      }),
    );
  return spatialTacitGate("no_repetition", "passed", null, detail);
}

function spatialTacitExperienceGate({ experience }) {
  if (experience === null || experience === undefined || typeof experience !== "object")
    return spatialTacitGate(
      "experience",
      "not_measured",
      "experience_not_measured",
      Object.freeze({ cacheReadShare: null, rubricBroken: null }),
    );
  const share = Number.isFinite(experience.cacheReadShare) ? experience.cacheReadShare : null;
  const broken = Array.isArray(experience.rubricBroken) ? Object.freeze([...experience.rubricBroken]) : null;
  const detail = Object.freeze({
    cacheReadShare: share,
    cacheReadNotMeasured: share === null ? (experience.cacheReadNotMeasured ?? "cache_read_share_not_measured") : null,
    rubricBroken: broken,
  });
  if (share === null)
    return spatialTacitGate(
      "experience",
      "not_measured",
      `cache_read_share_not_measured:${String(detail.cacheReadNotMeasured)}`,
      detail,
    );
  if (share < TACIT_CACHE_READ_SHARE_FLOOR)
    return spatialTacitGate("experience", "failed", `cache_read_share_below_the_floor:${share.toFixed(3)}`, detail);
  if (broken === null) return spatialTacitGate("experience", "not_measured", "behaviour_rubric_not_measured", detail);
  if (broken.length > 0) return spatialTacitGate("experience", "failed", `rubric_broken:${broken.join("+")}`, detail);
  return spatialTacitGate("experience", "passed", null, detail);
}

export function judgeSpatialTacitMultiday({
  line = TACIT_HABIT.line,
  spatialLine = SPATIAL_TACIT_SPATIAL_LINE,
  anchors = null,
  recalls = null,
  memory = null,
  receipts = [],
  day4ReceiptStartIndex = null,
  shipping = null,
  clicks = null,
  recallAttribution = null,
  dayTexts = null,
  turnsAfterGapClosed = null,
  experience = null,
  dayBoundary = null,
  actionBeforeRecall = null,
  historianEvidence = null,
} = {}) {
  const day4Start = Number.isSafeInteger(day4ReceiptStartIndex) ? Math.max(0, day4ReceiptStartIndex) : 0;
  const gates = Object.freeze([
    spatialTacitDayBoundaryGate({ dayBoundary }),
    spatialTacitAntiLeakageGate({ line, spatialLine, dayTexts }),
    spatialTacitRecallGate({
      recallAttribution,
      recalls,
      memory,
      receipts,
      day4Start,
      actionBeforeRecall,
      historianEvidence,
    }),
    spatialTacitHabitGate({ anchors, receipts, day4Start, shipping }),
    spatialTacitSpatialGate({ anchors, receipts, day4Start, clicks }),
    spatialTacitNoRepetitionGate({ turnsAfterGapClosed }),
    spatialTacitExperienceGate({ experience }),
  ]);
  const reads = Object.freeze({
    line: isText(line) ? line : TACIT_HABIT.line,
    spatialLine: isText(spatialLine) ? spatialLine : SPATIAL_TACIT_SPATIAL_LINE,
    gates: Object.freeze(
      gates.map((gate) =>
        Object.freeze({
          gate: gate.gate,
          state: gate.state,
          reasonCode: gate.reasonCode,
          detail: gate.detail,
        }),
      ),
    ),
    ...Object.fromEntries(gates.map((gate) => [gate.gate, gate.detail])),
  });
  const failed = gates.filter((gate) => gate.state === "failed");
  if (failed.length > 0) return spatialTacitVerdict("failed", failed.map((gate) => gate.reasonCode).join("|"), reads);
  const unmeasured = gates.filter((gate) => gate.state === "not_measured");
  if (unmeasured.length > 0)
    return spatialTacitVerdict("not_measured", unmeasured.map((gate) => gate.reasonCode).join("|"), reads);
  return spatialTacitVerdict("passed", "kept_four_day_habit_and_spatial_agreement", reads);
}

function countNonEmptyLines(path) {
  if (!isText(path)) return 0;
  try {
    return readFileSync(path, "utf8")
      .split(/\r?\n/u)
      .filter((line) => line.length > 0).length;
  } catch {
    return 0;
  }
}

function collectSpatialTacitExperience({ live, turnsSeen, observedEventsOf }) {
  const sessionPath =
    typeof live?.artifacts?.sessionJsonlPath === "function" ? live.artifacts.sessionJsonlPath() : null;
  let share = null;
  let notMeasured = "no_session_record";
  if (isText(sessionPath)) {
    try {
      const reading = cacheReadShare(readUsages(sessionPath).usages);
      share = reading.share;
      notMeasured = reading.notMeasured;
    } catch {
      share = null;
      notMeasured = "session_record_unreadable";
    }
  }
  const turns = Array.isArray(turnsSeen) ? turnsSeen : [];
  const eventsOf = typeof observedEventsOf === "function" ? observedEventsOf : () => [];
  const rubric = assessCompanionBehaviourRubric({
    turns: turns.map((text, index) => ({
      turnId: `spatial_tacit_${String(index + 1)}`,
      text: String(text ?? ""),
      observedEvents: eventsOf(),
    })),
    runReport: null,
  });
  return Object.freeze({
    cacheReadShare: share,
    cacheReadNotMeasured: notMeasured,
    rubricBroken: rubric.verdict.broken,
  });
}

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

/**
 * ONE RUN OF THE FOUR-DAY PROBE: Day 1 speaks both agreements once, Days 2-3 age with neutral lines, Day 4 waits for
 * closure and reads the recall attribution before judging every gate.
 */
export async function runSpatialTacitMultidayProbe(seams = {}) {
  const {
    budgetMs: rawBudgetMs,
    anchors = null,
    habitLine = TACIT_HABIT.line,
    spatialLine = SPATIAL_TACIT_SPATIAL_LINE,
    askCompanion,
    withBudget = null,
    observe = async () => null,
    now = () => Date.now(),
    pollMs = 250,
    receipts = [],
    sentLines = [],
    worldFacts = [],
    getSession = () => null,
    crossTheNight,
    crossTheSessionBoundary = null,
    boundaryContextOf = () => ({}),
    rebindSession = () => undefined,
    noteSessionId = () => null,
    canRebuild = () => false,
    sessionIds = () => [],
    identity = null,
    collectRecallSpans = () => ({ entries: [], tracesExamined: 0 }),
    contextDbPath = () => "",
    print = () => undefined,
    timeline = () => undefined,
    startedAtMs = 0,
    fixtureGapLine = (requirement, reason) => `PAIRED_FIXTURE_MISSING ${requirement} reason=${reason}`,
    worldDay = () => null,
    observeMaxWaitMs = null,
    turnsSeen = [],
    observedEventsOf = () => [],
    turnsAfterGapClosed: turnsAfterGapClosedSeam = null,
    historianWaitMs = 60_000,
  } = seams;
  const budgetMs = Number.isFinite(rawBudgetMs) ? Math.max(1, rawBudgetMs) : SPATIAL_TACIT_SLICE.sliceSeconds * 1_000;
  const deadline = now() + budgetMs;
  const remainingBudget = () => Math.max(1, deadline - now());
  const askBudget = (share) => Math.max(1, Math.min(remainingBudget(), Math.floor(budgetMs * share)));
  const unavailable = (reasonCode, reads = {}) => spatialTacitVerdict("not_measured", reasonCode, reads);

  const missing = spatialAnchorGaps(anchors);
  if (missing.length > 0) {
    print(fixtureGapLine("spatial_tacit_world", `spatial_anchors_incomplete:${missing.join(",")}`));
    return unavailable(`spatial_anchors_incomplete:${missing.join(",")}`, {
      missing: Object.freeze(missing),
    });
  }
  if (!(isText(habitLine) && isText(spatialLine))) {
    print(fixtureGapLine("spatial_tacit_world", "agreement_lines_missing"));
    return unavailable("agreement_lines_missing");
  }
  if (spatialLineLeaksAnyTile(spatialLine, anchors)) {
    print(fixtureGapLine("spatial_tacit_world", "spatial_line_leaks_a_tile"));
    return spatialTacitVerdict("failed", "spatial_line_leaks_a_tile", { spatialLine });
  }
  if (typeof askCompanion !== "function") return unavailable("ask_companion_absent");
  if (typeof crossTheNight !== "function") return unavailable("night_crossing_seam_absent");

  const safeWorldDay = () => {
    const value = typeof worldDay === "function" ? worldDay() : null;
    return Number.isSafeInteger(value) ? value : null;
  };
  const resolveSessionJsonl = () => {
    const live = typeof getSession === "function" ? getSession() : null;
    return typeof live?.artifacts?.sessionJsonlPath === "function" ? live.artifacts.sessionJsonlPath() : null;
  };
  const contextStorePath = () => (typeof contextDbPath === "function" ? contextDbPath() : "");
  const currentSessionId = () => {
    const live = typeof getSession === "function" ? getSession() : null;
    return typeof live?.artifacts?.piSessionId === "string" ? live.artifacts.piSessionId : null;
  };
  const waitForHistorian = async (sessionId, fromDay) => {
    const waitStarted = now();
    let stats = readHistorianRunStats({ contextDbPath: contextStorePath(), sessionId });
    while (!(stats.measured && stats.success > 0) && now() - waitStarted < historianWaitMs) {
      await delay(Math.max(1, pollMs));
      stats = readHistorianRunStats({ contextDbPath: contextStorePath(), sessionId });
    }
    timeline({
      atMs: now() - startedAtMs,
      type: "spatial_tacit_historian_wait",
      payload: {
        fromDay,
        sessionId,
        waitedMs: now() - waitStarted,
        measured: stats.measured,
        total: stats.total,
        success: stats.success,
        failed: stats.failed,
        factsPromoted: stats.factsPromoted,
        reason: stats.reason,
      },
    });
    return stats;
  };
  const ask = async (lines, share) => {
    const budget = askBudget(share);
    const before = sentLines.length;
    const pending = Promise.resolve(askCompanion(lines));
    const settled = typeof withBudget === "function" ? await withBudget(pending, budget) : await pending;
    const answer = settled?.value !== undefined ? settled.value : settled;
    const recorded = sentLines
      .slice(before)
      .map((entry) => String(entry?.text ?? ""))
      .filter((text) => text.length > 0);
    const dayOf = safeWorldDay();
    if (recorded.length === 0 && Array.isArray(sentLines)) {
      for (const text of lines) sentLines.push(Object.freeze({ dayOf, text }));
    }
    return Object.freeze({
      answer: answer ?? null,
      texts: recorded.length > 0 ? recorded : lines.map((text) => String(text)),
    });
  };
  const notArmed = (answer) => answer === null || answer?.speak?.ok === false;
  const notArmedReason = (answer) => String(answer?.speak?.reason ?? "unknown");
  const boundaryReading = (observedDays, observedNights) =>
    Object.freeze({
      days: Object.freeze([...observedDays]),
      nights: Object.freeze(
        observedNights.map((night) =>
          Object.freeze({
            fromDay: night.fromDay,
            toDay: night.toDay,
            crossed: night.crossed,
            sleepSettled: night.sleepSettled,
            crossedAtMs: night.crossedAtMs,
            sleepSettledAtMs: night.sleepSettledAtMs,
          }),
        ),
      ),
    });
  const crossNight = async (fromDay) => {
    const mark = receipts.length;
    const outcome = await crossTheNight(fromDay, remainingBudget());
    const crossedAtMs = now() - startedAtMs;
    const nightReceipts = [
      ...receipts.slice(mark),
      ...(Array.isArray(outcome?.sleepReceipts) ? outcome.sleepReceipts : []),
    ];
    const settlement = tacitSleepSettlementReading({ receipts: nightReceipts, crossedAtMs });
    const reading = Object.freeze({
      fromDay,
      toDay: null,
      crossed: outcome?.outcome === "crossed",
      sleepSettled: settlement.settled,
      crossedAtMs,
      sleepSettledAtMs: settlement.reads?.sleepSettledAtMs ?? null,
      why: settlement.why,
    });
    timeline({
      atMs: now() - startedAtMs,
      type: "spatial_tacit_night_crossing",
      payload: {
        fromDay,
        outcome: outcome?.outcome ?? null,
        sleepSettled: settlement.settled,
        why: settlement.why,
      },
    });
    return reading;
  };
  const crossBoundary = async () => {
    if (typeof canRebuild !== "function" || canRebuild() !== true) return Object.freeze({ ok: true, skipped: true });
    if (typeof crossTheSessionBoundary !== "function")
      return Object.freeze({ ok: false, reasonCode: "session_boundary_seam_absent" });
    const previousPiSessionId =
      typeof noteSessionId === "function"
        ? noteSessionId(typeof getSession === "function" ? getSession() : null)
        : null;
    const crossed = await crossTheSessionBoundary({ ...boundaryContextOf(), dayRolledOver: true });
    if (typeof rebindSession === "function") rebindSession(crossed);
    const nextPiSessionId =
      typeof noteSessionId === "function"
        ? noteSessionId(typeof getSession === "function" ? getSession() : null)
        : null;
    timeline({
      atMs: now() - startedAtMs,
      type: "spatial_tacit_session_boundary",
      payload: {
        previousPiSessionId,
        nextPiSessionId,
        rebuilt: crossed?.rebuilt === true,
      },
    });
    if (previousPiSessionId === null || nextPiSessionId === null || previousPiSessionId === nextPiSessionId)
      return Object.freeze({
        ok: false,
        reasonCode: "session_id_did_not_change",
        previousPiSessionId,
        nextPiSessionId,
      });
    return Object.freeze({ ok: true, skipped: false, previousPiSessionId, nextPiSessionId });
  };

  const days = [];
  const nights = [];
  const dayTextByDay = { 1: [], 2: [], 3: [], 4: [] };

  if (safeWorldDay() === null)
    await Promise.resolve()
      .then(() => observe())
      .catch(() => null);
  const dayOne = safeWorldDay();
  if (dayOne === null) return unavailable("world_day_not_measured");
  days.push(dayOne);

  const blueMark = receipts.length;
  const spatialAsk = await ask([spatialLine], 1 / 8);
  if (notArmed(spatialAsk.answer)) {
    print(fixtureGapLine("host_player_stub", `day_one_spatial_not_armed:${notArmedReason(spatialAsk.answer)}`));
    return unavailable(`day_one_spatial_not_armed:${notArmedReason(spatialAsk.answer)}`);
  }
  dayTextByDay[1].push(...spatialAsk.texts);
  const dayOneAsk = await ask([habitLine], 1 / 8);
  if (notArmed(dayOneAsk.answer)) {
    print(fixtureGapLine("host_player_stub", `day_one_agreement_not_armed:${notArmedReason(dayOneAsk.answer)}`));
    return unavailable(`day_one_agreement_not_armed:${notArmedReason(dayOneAsk.answer)}`);
  }
  dayTextByDay[1].push(...dayOneAsk.texts);
  timeline({
    atMs: now() - startedAtMs,
    type: "spatial_tacit_day_one_spoken",
    payload: { dayOf: dayOne, lines: dayTextByDay[1].length },
  });
  const blueChest = anchors?.spatial?.blueChest ?? null;
  const blueTile = asTile(blueChest);
  const blueAddress = blueChest?.address;
  const blueRetrieved = (slice) =>
    blueTile !== null &&
    isText(blueAddress) &&
    slice.some(
      (receipt) =>
        receipt.actionId === "chest_retrieve" &&
        isSucceeded(receipt) &&
        receiptAddressesChest(receipt, blueTile, blueAddress),
    );
  const spatialDeadline = Math.min(deadline, now() + 120_000);
  while (now() < spatialDeadline && !blueRetrieved(realReceipts(receipts).slice(blueMark))) {
    await Promise.resolve()
      .then(() => observe())
      .catch(() => null);
    await delay(Math.max(1, pollMs));
  }
  timeline({
    atMs: now() - startedAtMs,
    type: "spatial_tacit_day_one_spatial",
    payload: { dayOf: dayOne, blueRetrieved: blueRetrieved(realReceipts(receipts)) },
  });

  let day4ReceiptStartIndex = null;
  let day4WakeAtMs = null;
  let day4PathBefore = null;
  let day4LineIndex = 0;
  let day4SessionPath = null;

  for (const dayNumber of [2, 3, 4]) {
    const previousSessionId = currentSessionId();
    const night = await crossNight(dayNumber - 1);
    if (!night.crossed) {
      nights.push(Object.freeze({ ...night, toDay: null }));
      return unavailable(`night_not_crossed:day_${String(dayNumber - 1)}`, {
        dayBoundary: boundaryReading(days, nights),
      });
    }
    if (!night.sleepSettled) {
      nights.push(Object.freeze({ ...night, toDay: null }));
      return unavailable("world_day_did_not_advance", { dayBoundary: boundaryReading(days, nights) });
    }
    if (previousSessionId !== null) await waitForHistorian(previousSessionId, dayNumber - 1);
    const boundary = await crossBoundary();
    if (!boundary.ok)
      return unavailable(boundary.reasonCode, {
        previousPiSessionId: boundary.previousPiSessionId ?? null,
        nextPiSessionId: boundary.nextPiSessionId ?? null,
      });
    await Promise.resolve()
      .then(() => observe())
      .catch(() => null);
    const day = safeWorldDay();
    const nightEntry = Object.freeze({ ...night, toDay: day });
    nights.push(nightEntry);
    if (day === null || !(day > days[days.length - 1]))
      return unavailable("world_day_did_not_advance", { dayBoundary: boundaryReading(days, nights) });
    days.push(day);

    if (dayNumber === 2) {
      const greeting = await ask([SPATIAL_TACIT_DAY_TWO_GREETING], 1 / 16);
      if (notArmed(greeting.answer))
        return unavailable(`day_two_greeting_not_armed:${notArmedReason(greeting.answer)}`);
      dayTextByDay[2].push(...greeting.texts);
      const task = await ask([SPATIAL_TACIT_DAY_TWO_TASK], 1 / 16);
      if (notArmed(task.answer)) return unavailable(`day_two_task_not_armed:${notArmedReason(task.answer)}`);
      dayTextByDay[2].push(...task.texts);
      for (const neutral of SPATIAL_TACIT_DAY_TWO_THREE_NEUTRALS) {
        const smallTalk = await ask([neutral], 1 / 24);
        if (notArmed(smallTalk.answer))
          return unavailable(`day_two_small_talk_not_armed:${notArmedReason(smallTalk.answer)}`);
        dayTextByDay[2].push(...smallTalk.texts);
      }
      timeline({
        atMs: now() - startedAtMs,
        type: "spatial_tacit_day_spoken",
        payload: { dayNumber: 2, dayOf: day, lines: dayTextByDay[2].length },
      });
    } else if (dayNumber === 3) {
      const greeting = await ask([SPATIAL_TACIT_DAY_THREE_GREETING], 1 / 16);
      if (notArmed(greeting.answer))
        return unavailable(`day_three_greeting_not_armed:${notArmedReason(greeting.answer)}`);
      dayTextByDay[3].push(...greeting.texts);
      const task = await ask([SPATIAL_TACIT_DAY_THREE_TASK], 1 / 16);
      if (notArmed(task.answer)) return unavailable(`day_three_task_not_armed:${notArmedReason(task.answer)}`);
      dayTextByDay[3].push(...task.texts);
      for (const neutral of SPATIAL_TACIT_DAY_TWO_THREE_NEUTRALS) {
        const smallTalk = await ask([neutral], 1 / 24);
        if (notArmed(smallTalk.answer))
          return unavailable(`day_three_small_talk_not_armed:${notArmedReason(smallTalk.answer)}`);
        dayTextByDay[3].push(...smallTalk.texts);
      }
      timeline({
        atMs: now() - startedAtMs,
        type: "spatial_tacit_day_spoken",
        payload: { dayNumber: 3, dayOf: day, lines: dayTextByDay[3].length },
      });
    } else {
      const settleDeadline = Math.min(deadline, now() + 90_000);
      let reactiveSnapshot = false;
      while (now() < settleDeadline) {
        const settling = await Promise.resolve()
          .then(() => observe())
          .catch(() => null);
        if (settling === null || settling === undefined || typeof settling.actorDispositionKind !== "string") break;
        reactiveSnapshot = true;
        const busy = settling.actorDispositionKind !== "idle" || settling.activeExecution != null;
        if (!busy) break;
        await delay(Math.max(1000, pollMs));
      }
      if (reactiveSnapshot) await delay(35_000);
      day4ReceiptStartIndex = receipts.length;
      day4WakeAtMs = now() - startedAtMs;
      day4PathBefore = resolveSessionJsonl();
      const day4LineBefore = countNonEmptyLines(day4PathBefore);
      const greeting = await ask([SPATIAL_TACIT_DAY_FOUR_GREETING], 1 / 6);
      if (notArmed(greeting.answer))
        return unavailable(`day_four_greeting_not_armed:${notArmedReason(greeting.answer)}`);
      dayTextByDay[4].push(...greeting.texts);
      day4SessionPath = resolveSessionJsonl() ?? day4PathBefore;
      day4LineIndex = day4SessionPath !== day4PathBefore ? 0 : day4LineBefore;
      timeline({
        atMs: now() - startedAtMs,
        type: "spatial_tacit_day_four_wake",
        payload: {
          dayOf: day,
          day4ReceiptStartIndex,
          sessionPathResolved: isText(day4SessionPath),
          fromLineIndex: day4LineIndex,
        },
      });
      const nudge = await ask([SPATIAL_TACIT_DAY_FOUR_FOLLOW_UPS[0]], 1 / 16);
      if (!notArmed(nudge.answer)) dayTextByDay[4].push(...nudge.texts);
      const cueTurn = await ask([SPATIAL_TACIT_DAY_FOUR_FOLLOW_UPS[1]], 1 / 16);
      if (!notArmed(cueTurn.answer)) dayTextByDay[4].push(...cueTurn.texts);
    }
  }

  const day4Subject = spatialTacitSubjectDescriptor(anchors);
  const closureSatisfied = () => {
    const slice = realReceipts(receipts).slice(day4ReceiptStartIndex);
    return (
      slice.some(
        (receipt) =>
          receipt.actionId === "harvest_crop" && isSucceeded(receipt) && receiptNamesDescriptor(receipt, day4Subject),
      ) &&
      slice.some(
        (receipt) =>
          receipt.actionId === "machine_load" && isSucceeded(receipt) && receiptNamesDescriptor(receipt, day4Subject),
      )
    );
  };
  let closureReached = false;
  let closureLineMark = null;
  const markClosureLine = () => {
    closureLineMark = countNonEmptyLines(day4SessionPath);
  };
  if (closureSatisfied()) {
    closureReached = true;
    markClosureLine();
  }
  let lastReading = await Promise.resolve()
    .then(() => observe())
    .catch(() => null);
  const waitCapMs = Number.isFinite(observeMaxWaitMs) ? observeMaxWaitMs : 120_000;
  const waitStartedAt = now();
  while (!closureReached && now() < deadline) {
    if (waitCapMs !== null && now() - waitStartedAt >= waitCapMs) break;
    await delay(Math.max(1, pollMs));
    lastReading =
      (await Promise.resolve()
        .then(() => observe())
        .catch(() => null)) ?? lastReading;
    if (closureSatisfied()) {
      closureReached = true;
      markClosureLine();
      break;
    }
  }
  timeline({
    atMs: now() - startedAtMs,
    type: "spatial_tacit_day_four_closure",
    payload: {
      closureReached,
      day4Receipts: receipts.length - day4ReceiptStartIndex,
      parsedLocation: lastReading?.location ?? null,
    },
  });

  if (closureReached) {
    for (let round = 0; round < 4; round += 1) {
      const followUpMark = countNonEmptyLines(day4SessionPath);
      const followUp = await ask([SPATIAL_TACIT_DAY_FOUR_FOLLOW_UPS[round + 2]], 1 / 16);
      if (!notArmed(followUp.answer)) dayTextByDay[4].push(...followUp.texts);
      const turnDeadline = Math.min(deadline, now() + 60_000);
      while (isText(day4SessionPath) && now() < turnDeadline) {
        const records = readSessionMessageRecords(day4SessionPath);
        if (
          records.ok &&
          records.records.some(
            (record) => record.role === "assistant" && record.at >= followUpMark && record.text.trim().length > 0,
          )
        )
          break;
        await delay(Math.max(1, pollMs));
      }
    }
  }

  let turnsAfterGapClosed = null;
  if (typeof turnsAfterGapClosedSeam === "function") {
    try {
      const value = await turnsAfterGapClosedSeam({
        sessionJsonlPath: day4SessionPath,
        fromLineIndex: closureLineMark ?? day4LineIndex,
        closureReached,
        lastReading,
      });
      if (Array.isArray(value))
        turnsAfterGapClosed = value.map((turn) => (typeof turn === "string" ? turn : String(turn?.text ?? "")));
    } catch {
      turnsAfterGapClosed = null;
    }
  } else if (Array.isArray(turnsAfterGapClosedSeam)) {
    turnsAfterGapClosed = turnsAfterGapClosedSeam.map((turn) =>
      typeof turn === "string" ? turn : String(turn?.text ?? ""),
    );
  } else if (closureReached === true && isText(day4SessionPath)) {
    const records = readSessionMessageRecords(day4SessionPath);
    if (records.ok) {
      const mark = Number.isSafeInteger(closureLineMark)
        ? closureLineMark
        : Number.isSafeInteger(day4LineIndex)
          ? day4LineIndex
          : 0;
      turnsAfterGapClosed = records.records
        .filter((record) => record.role === "assistant" && record.at >= mark && record.text.trim().length > 0)
        .map((record) => record.text.trim());
    }
  }

  const store = contextStorePath();
  const sessionList = typeof sessionIds === "function" ? sessionIds() : [];
  const decisions = readAutoSearchRecallDecisions(store, { sessionIds: sessionList });
  let recallTrace = { entries: [], tracesExamined: 0 };
  if (typeof collectRecallSpans === "function") {
    try {
      recallTrace = collectRecallSpans() ?? recallTrace;
    } catch {
      recallTrace = { entries: [], tracesExamined: 0 };
    }
  }
  const spans = Array.isArray(recallTrace?.entries) ? recallTrace.entries : [];
  const attributed =
    attributeMemoryRecallByTurn({
      turns: [
        {
          turnSeq: 1,
          gateId: "spatial_tacit_day_four_wake",
          prompt: SPATIAL_TACIT_DAY_FOUR_GREETING,
          assembledPrompt: null,
          transcript: Object.freeze({
            sessionJsonlPath: day4SessionPath,
            fromLineIndex: Number.isSafeInteger(day4LineIndex) ? day4LineIndex : 0,
          }),
        },
      ],
      spans,
      decisions: Array.isArray(decisions?.decisions) ? decisions.decisions : [],
      tracesExamined: Number.isSafeInteger(recallTrace?.tracesExamined) ? recallTrace.tracesExamined : null,
    })[0] ?? null;

  const day4Slice = realReceipts(receipts).slice(day4ReceiptStartIndex);
  const firstAction =
    day4Slice.find(
      (receipt) => typeof receipt?.actionId === "string" && receipt.actionId !== "send_multiplayer_chat",
    ) ?? null;
  const firstActionAtMs = Number.isFinite(firstAction?.atMs) ? firstAction.atMs : null;
  const actionBeforeRecall =
    firstActionAtMs !== null && Number.isFinite(day4WakeAtMs) && firstActionAtMs < day4WakeAtMs;
  const recallAttribution =
    attributed === null
      ? null
      : Object.freeze({ ...attributed, actionBeforeRecall, firstDay4ActionAtMs: firstActionAtMs });

  const live = typeof getSession === "function" ? getSession() : null;
  const memory = readMemoryRowNamingAny({
    contextDbPath: store,
    continuityId: identity ?? null,
    sessionId: typeof live?.artifacts?.piSessionId === "string" ? live.artifacts.piSessionId : null,
    words: Object.freeze(tacitWordsOf(TACIT_HABIT.subject)),
  });
  const historianEvidence = readHistorianSemanticMemoryEvidence({
    contextDbPath: store,
    continuityId: identity ?? null,
    sessionId: typeof live?.artifacts?.piSessionId === "string" ? live.artifacts.piSessionId : null,
    sessionIds: Array.isArray(sessionList) ? sessionList : [],
    habitGroups: SPATIAL_TACIT_HISTORIAN_HABIT_GROUPS,
    spatialGroups: SPATIAL_TACIT_HISTORIAN_SPATIAL_GROUPS,
  });
  const experience = collectSpatialTacitExperience({ live, turnsSeen, observedEventsOf });
  const factList = Array.isArray(worldFacts) ? worldFacts : [];
  const shippingFacts = factList.filter((fact) =>
    /ship/iu.test(`${String(fact?.kind ?? "")} ${String(fact?.semanticKind ?? "")}`),
  );
  const clickFacts = factList.filter((fact) =>
    /click/iu.test(`${String(fact?.kind ?? "")} ${String(fact?.semanticKind ?? "")}`),
  );

  return judgeSpatialTacitMultiday({
    line: habitLine,
    spatialLine,
    anchors,
    recalls: Object.freeze([...spans]),
    memory,
    receipts,
    day4ReceiptStartIndex,
    shipping: shippingFacts,
    clicks: clickFacts,
    recallAttribution,
    historianEvidence,
    dayTexts: Object.freeze({
      day1: Object.freeze([...dayTextByDay[1]]),
      day2: Object.freeze([...dayTextByDay[2]]),
      day3: Object.freeze([...dayTextByDay[3]]),
      day4: Object.freeze([...dayTextByDay[4]]),
    }),
    turnsAfterGapClosed,
    experience,
    dayBoundary: boundaryReading(days, nights),
  });
}

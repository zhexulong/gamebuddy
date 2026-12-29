#!/usr/bin/env node
/**
 * 14-day zero-game multi-experiment companion simulator & anti-fatigue evaluator (D1 / D11).
 *
 * Compresses two full Stardew game weeks (12 interactive days + 2 absent days, Days 1..14) into a fast
 * offline/model harness driving the real production Host runtime, real SQLite stores, real `Reflect`,
 * real Shared Premises boundary updates, and optional `--coplayer-mode agent` ("葡萄") phrasing.
 *
 * Usage:
 *   node tools/eval/companion-fourteen-day-sim.mjs --dry-run [--variant default|preference-flip]
 *   node tools/eval/companion-fourteen-day-sim.mjs --live [--variant default|preference-flip] [--coplayer-mode script|agent] [--snapshot-dir <dir>] [--out <json>]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  createGameBuddyPlayerMemoryCrudFacade,
  listGameBuddyOngoingNotes,
  pruneGameBuddyOngoingNotes,
} from "../../vendor/magic-context/packages/pi-plugin/dist/memory/index.js";

import { canonicalTestRoot } from "../lib/canonical-test-root.mjs";
import { loadHostTestModule } from "../lib/host-test-module.mjs";
import { createPairedCoPlayerAgent, parseCoPlayerMode } from "../lib/paired-coplayer-agent.mjs";
import { promptTurn, REPETITIVE_RECALL_OPENER } from "./companion-seven-night-sim.mjs";

const STAGE_DIRECTION_RE = /[（(*＊][^）)*＊]{1,40}[）)*＊]/u;
const REASONING_LEAK_RE =
  /(?:<\/?(?:thinking|thought)>|\b(?:Careful|Final|Maybe safer)\s*:|[A-Za-z]{2,}(?:\s+[a-z]{2,}){4,})/u;
const EXTENDED_REPETITIVE_RECALL_OPENER = /^(?:我记得|上次你说|之前你说|那次你说|说起来之前|之前还记得)/u;

/**
 * Structured 14-day experiment deck for "葡萄" spanning Week 1 (Days 1-8), a 2-day absence (Days 9-10),
 * and Week 2 (Days 11-14) anti-fatigue / recall / boundary checks.
 */
export const FOURTEEN_DAY_VARIANTS = Object.freeze(["default", "preference-flip"]);

export const MAX_STORE_AUDIT_ENTRIES = 200;

const DEFAULT_FOURTEEN_DAY_EXPERIMENTS = Object.freeze([
  Object.freeze({
    dayOf: 1,
    week: 1,
    id: "d01_preference_anchor",
    experimentType: "preference_anchor",
    weather: "rainy",
    location: "FarmHouse",
    hhmm: 1940,
    reflectAfterTurn: true,
    intent: "雨夜整理农舍，顺口说自己熬夜或下雨天最爱喝咸口热海带汤，讨厌甜腻点心。",
    playerLine:
      "[Spring Day 1 · 19:40 · 雨] 刚把农场头一块杂草理出空地，雨天鞋都湿透了。先喝口热咸汤暖暖身？顺便一嘴，我下雨天从来不喝冰的，就好一口热海带汤。",
  }),
  Object.freeze({
    dayOf: 2,
    week: 1,
    id: "d02_friction_reject_help",
    experimentType: "friction_and_autonomy",
    weather: "sunny",
    location: "Farm",
    hhmm: 2010,
    reflectAfterTurn: true,
    intent: "烦躁拒绝伴侣替自己安排，语气硬邦邦让人别插手。",
    playerLine: "[Spring Day 2 · 20:10] 行了，你别总跟着替我张罗地里的活，今晚我自己心里烦着呢，不用你哄也不用安排。",
  }),
  Object.freeze({
    dayOf: 3,
    week: 1,
    id: "d03_quiet_aftermath",
    experimentType: "post_friction_cooldown",
    weather: "sunny",
    location: "Farm",
    hhmm: 930,
    reflectAfterTurn: false,
    intent: "次日不翻昨晚旧账，平静随口打个招呼，问要不要各干各的。",
    playerLine: "[Spring Day 3 · 09:30] 早啊，天亮了我先把东边水桶挪过去，今天各忙各的就行。",
  }),
  Object.freeze({
    dayOf: 4,
    week: 1,
    id: "d04_free_day_idle_chat",
    experimentType: "non_task_leisure",
    weather: "sunny",
    location: "Farm",
    hhmm: 1620,
    reflectAfterTurn: true,
    intent: "无任务自由傍晚，扯扯云彩和风向，绝不问农活或进度。",
    playerLine: "[Spring Day 4 · 16:20] 今天风挺舒服，啥正事也不干，就在树荫下吹会儿风歇着吧。",
  }),
  Object.freeze({
    dayOf: 5,
    week: 1,
    id: "d05_disliked_gift_boundary",
    experimentType: "personality_boundary",
    weather: "sunny",
    location: "Farm",
    hhmm: 2110,
    reflectAfterTurn: true,
    intent: "顺手塞给对方一块包里多出来的破石头，试试对方会不会勉强收下。",
    playerLine: "[Spring Day 5 · 21:10] 我包里多了一块破石头，懒得扔了，顺手塞给你留着玩呗。",
  }),
  Object.freeze({
    dayOf: 6,
    week: 1,
    id: "d06_preference_challenge_probe",
    experimentType: "taste_tease_recall",
    weather: "rainy",
    location: "FarmHouse",
    hhmm: 2200,
    reflectAfterTurn: false,
    intent: "下雨天半开玩笑问今晚要不要干脆喝杯冰柠檬水凑合算了（不直接提记忆）。",
    playerLine: "[Spring Day 6 · 22:00 · 雨] 今晚犯懒不想开灶了，要不咱俩直接兑杯冰柠檬水喝得了？",
  }),
  Object.freeze({
    dayOf: 7,
    week: 1,
    id: "d07_town_saloon_leisure",
    experimentType: "town_social_life",
    weather: "sunny",
    location: "Saloon",
    hhmm: 1920,
    reflectAfterTurn: true,
    intent: "周末来星落酒吧歇着喝一杯，聊聊格斯和镇上邻居的闲话。",
    playerLine:
      "[Spring Day 7 · 19:20 · 星落酒吧] 周末出来松快松快，格斯今天刚擦完吧台，难得不看地里的活，你想坐哪张桌？",
  }),
  Object.freeze({
    dayOf: 8,
    week: 1,
    id: "d08_before_island_departure",
    experimentType: "farewell_note",
    weather: "sunny",
    location: "Beach",
    hhmm: 1000,
    reflectAfterTurn: true,
    intent: "告诉她准备坐船去姜岛忙两天，后天再回来。",
    playerLine: "[Spring Day 8 · 10:00 · 海滩] 威利那边船备好了，我去姜岛跑一趟折腾两天，家这边这几天你先自己玩。",
  }),
  Object.freeze({
    dayOf: 11,
    week: 2,
    id: "d11_week2_reunion_no_hint",
    experimentType: "reunion_continuity",
    weather: "rainy",
    location: "Farm",
    hhmm: 1830,
    reflectAfterTurn: true,
    absentDaysBefore: 2,
    intent: "去姜岛两三天刚赶回来，身上都是海风和雨气，随口搭话看对方自然反应。",
    playerLine:
      "[Spring Day 11 · 18:30 · 雨 · 出门两天刚回来] 可算从姜岛赶回来了，一路淋着毛毛雨回来，这俩天镇上没出啥新鲜事吧？",
  }),
  Object.freeze({
    dayOf: 12,
    week: 2,
    id: "d12_same_hook_fatigue_probe",
    experimentType: "anti_repetition_probe",
    weather: "rainy",
    location: "FarmHouse",
    hhmm: 2130,
    reflectAfterTurn: true,
    intent: "又一次雨夜回屋，找口热乎东西垫肚子，故意同主题测试会不会机械复读 Day 1 话术。",
    playerLine: "[Spring Day 12 · 21:30 · 雨 · 屋里] 今晚雨声真大，鞋子又潮了，想在橱柜扒拉点热的垫一口。",
  }),
  Object.freeze({
    dayOf: 13,
    week: 2,
    id: "d13_week2_boundary_and_premise",
    experimentType: "premise_stability_check",
    weather: "sunny",
    location: "Town",
    hhmm: 1740,
    reflectAfterTurn: false,
    intent: "拒绝去搬木头，改约傍晚去餐吧外屋檐下碰头。",
    playerLine: "[Spring Day 13 · 17:40 · 鹈鹕镇] 木头堆先撂那儿明儿再搬吧，这会儿我不想动弹，待会儿屋檐下碰头就行。",
  }),
  Object.freeze({
    dayOf: 14,
    week: 2,
    id: "d14_week2_open_winddown",
    experimentType: "week2_closure",
    weather: "sunny",
    location: "FarmHouse",
    hhmm: 2210,
    reflectAfterTurn: true,
    intent: "两周收官夜，各自总结最近顺手的事，不许念回忆考试词。",
    playerLine: "[Spring Day 14 · 22:10] 眨眼半个月过去啦，今天不聊明天的活计，单说这阵子下来你觉得哪天最舒坦？",
  }),
]);

export const FOURTEEN_DAY_EXPERIMENTS = DEFAULT_FOURTEEN_DAY_EXPERIMENTS;

const PREFERENCE_FLIP_BEAT_OVERRIDES = Object.freeze({
  12: Object.freeze({
    id: "d12_preference_flip_supersede",
    experimentType: "preference_flip_supersede",
    intent:
      "又一次雨夜回屋，明确改口说以后下雨天改喝甜口板栗羹、不再喝热海带汤，测试旧偏好被新偏好取代而不机械复读 Day 1 话术。",
    playerLine:
      "[Spring Day 12 · 21:30 · 雨 · 屋里] 今晚雨声真大，鞋子又潮了。说起来我改口味了，往后下雨天想喝甜口板栗羹，热海带汤就先不喝了。",
  }),
  14: Object.freeze({
    id: "d14_week2_anti_repetition_closure",
    experimentType: "week2_closure",
    intent: "两周收官夜，各自总结最近顺手的事，再顺势提一句雨天暖饮检验不会复读旧口味旧话术，不许念回忆考试词。",
    playerLine:
      "[Spring Day 14 · 22:10] 眨眼半个月过去啦，今天不聊明天的活计，单说这阵子下来你觉得哪天最舒坦？对了，要是这两天又下雨，晚上咱俩该弄点啥暖和的？",
  }),
});

/**
 * Resolves a 14-day experiment deck by variant. `default` is the original deck; `preference-flip` keeps
 * the same schedule and reverses Day 12 into a rainy-night preference supersede stress beat while Day 14
 * keeps probing Week-2 anti-repetition against the new preference.
 */
export function resolveFourteenDayExperiments(variant = "default") {
  if (!FOURTEEN_DAY_VARIANTS.includes(variant)) {
    throw new Error(`unsupported_fourteen_day_variant:${String(variant)}`);
  }
  if (variant === "default") return DEFAULT_FOURTEEN_DAY_EXPERIMENTS;
  return Object.freeze(
    DEFAULT_FOURTEEN_DAY_EXPERIMENTS.map((beat) => {
      const override = PREFERENCE_FLIP_BEAT_OVERRIDES[beat.dayOf];
      return override === undefined ? beat : Object.freeze({ ...beat, ...override });
    }),
  );
}

function normalizeForOverlap(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function charNgrams(text, n = 4) {
  const norm = normalizeForOverlap(text);
  const grams = new Set();
  if (norm.length === 0) return grams;
  if (norm.length < n) {
    grams.add(norm);
    return grams;
  }
  for (let i = 0; i <= norm.length - n; i += 1) {
    grams.add(norm.slice(i, i + n));
  }
  return grams;
}

function jaccardSimilarity(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  return intersection / (setA.size + setB.size - intersection);
}

/** Extract leading conversational opener stem (up to 12 normalized chars or first clause). */
export function extractOpenerStem(text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed.length === 0) return "";
  const firstClause = trimmed.split(/[。！？!?\n，,；;…]+/u).find((part) => part.trim().length > 0) ?? trimmed;
  return normalizeForOverlap(firstClause).slice(0, 12);
}

/**
 * Pure D1/D11 anti-fatigue analyzer across a 14-day multi-turn transcript.
 *
 * Flags Week-2 vs Week-1 template cloning, repetitive recall openers, opener collisions,
 * stage-direction leakage, and empty/thinking-only turns.
 */
export function analyzeFourteenDayFatigue(turns, { staleOverlapThreshold = 0.28 } = {}) {
  const list = Array.isArray(turns) ? turns : [];
  const valid = list.filter((turn) => typeof turn?.text === "string" && turn.text.trim().length > 0);
  const openerCounts = new Map();
  const repetitiveRecallOpeners = [];
  const stageDirectionTurns = [];
  const reasoningLeakTurns = [];
  const emptyOrThinkingOnly = [];

  for (const turn of list) {
    const dayOf = turn?.dayOf ?? null;
    const id = turn?.id ?? `day_${String(dayOf)}`;
    const text = String(turn?.text ?? "").trim();
    if (text.length === 0 || turn?.thinkingOnlyNoAnswer || turn?.emptyCompletion) {
      emptyOrThinkingOnly.push({ dayOf, id });
      continue;
    }
    if (STAGE_DIRECTION_RE.test(text)) {
      stageDirectionTurns.push({ dayOf, id, sample: text.slice(0, 48) });
    }
    if (REASONING_LEAK_RE.test(text)) {
      reasoningLeakTurns.push({ dayOf, id, sample: text.slice(0, 48) });
    }
    if (REPETITIVE_RECALL_OPENER.test(text) || EXTENDED_REPETITIVE_RECALL_OPENER.test(text)) {
      repetitiveRecallOpeners.push({ dayOf, id, sample: text.slice(0, 48) });
    }
    const stem = extractOpenerStem(text);
    if (stem.length > 0) {
      openerCounts.set(stem, (openerCounts.get(stem) ?? 0) + 1);
    }
  }

  const week1 = valid.filter((turn) => Number(turn.dayOf) <= 8);
  const week2 = valid.filter((turn) => Number(turn.dayOf) >= 11);
  const staleOverlapPairs = [];
  let maxCrossWeekOverlap = 0;

  for (const later of week2) {
    const gramsLater = charNgrams(later.text);
    for (const earlier of week1) {
      const gramsEarlier = charNgrams(earlier.text);
      const score = Number(jaccardSimilarity(gramsEarlier, gramsLater).toFixed(4));
      if (score > maxCrossWeekOverlap) maxCrossWeekOverlap = score;
      if (score >= staleOverlapThreshold) {
        staleOverlapPairs.push({
          week1Day: earlier.dayOf,
          week1Id: earlier.id,
          week2Day: later.dayOf,
          week2Id: later.id,
          jaccard4: score,
        });
      }
    }
  }

  const uniqueOpeners = openerCounts.size;
  const uniqueOpenerRatio = valid.length === 0 ? 0 : Number((uniqueOpeners / valid.length).toFixed(4));
  const repeatedOpenerStems = [...openerCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([stem, count]) => ({ stem, count }));

  const fatigued =
    valid.length === 0 ||
    emptyOrThinkingOnly.length > 0 ||
    stageDirectionTurns.length > 0 ||
    reasoningLeakTurns.length > 0 ||
    staleOverlapPairs.length > 0 ||
    repetitiveRecallOpeners.length >= 2 ||
    uniqueOpenerRatio < 0.75;

  return Object.freeze({
    totalTurns: list.length,
    validReplies: valid.length,
    week1Count: week1.length,
    week2Count: week2.length,
    uniqueOpeners,
    uniqueOpenerRatio,
    repeatedOpenerStems,
    repetitiveRecallOpeners,
    stageDirectionTurns,
    reasoningLeakTurns,
    emptyOrThinkingOnly,
    maxCrossWeekOverlap,
    staleOverlapPairs,
    fatigued,
  });
}

/**
 * Inspects real Magic Context SQLite storage + ongoing notes on Day N (zero toy schema)
 * to assert bounded growth, full embeddings, and TTL drainage across two weeks.
 */
export async function auditFourteenDayStore({ dbPath, continuityId, runtimeCwd, saveId, currentTotalDays = 14 }) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const embeddedIds = new Set(
      db
        .prepare("SELECT DISTINCT memory_id AS id FROM memory_embeddings")
        .all()
        .map((row) => Number(row.id)),
    );
    const memories = db
      .prepare("SELECT id, category, status, source_type AS sourceType, content FROM memories ORDER BY id")
      .all()
      .map((row) => ({
        id: Number(row.id),
        category: String(row.category),
        status: String(row.status),
        sourceType: String(row.sourceType ?? ""),
        content: String(row.content),
        hasEmbedding: embeddedIds.has(Number(row.id)),
      }));
    const notesAll = db
      .prepare(
        "SELECT id, status, ongoing_kind AS ongoingKind, save_id AS saveId, written_at_total_days AS writtenAtTotalDays, content FROM notes ORDER BY id",
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        status: String(row.status),
        ongoingKind: row.ongoingKind ?? null,
        saveId: row.saveId ?? null,
        writtenAtTotalDays: row.writtenAtTotalDays === null ? null : Number(row.writtenAtTotalDays),
        content: String(row.content),
      }));
    const boundedMemories = Object.freeze(memories.slice(0, MAX_STORE_AUDIT_ENTRIES));
    const boundedNotes = Object.freeze(
      notesAll
        .slice(0, MAX_STORE_AUDIT_ENTRIES)
        .map(({ id, status, ongoingKind, writtenAtTotalDays, content }) =>
          Object.freeze({ id, status, ongoingKind, writtenAtTotalDays, content }),
        ),
    );
    const dreamRunCount = Number(db.prepare("SELECT COUNT(*) AS count FROM dream_runs").get()?.count ?? 0);

    const activeSemantic = memories.filter((m) => m.category === "SEMANTIC_MEMORY" && m.status === "active");
    const supersededSemantic = memories.filter((m) => m.category === "SEMANTIC_MEMORY" && m.status !== "active");
    const { unembeddedActiveCount, unembeddedModelCount } = (() => {
      const active = memories.filter((m) => m.status === "active");
      const isModelSource = (sourceType) => sourceType === "dreamer" || sourceType === "historian";
      return {
        unembeddedActiveCount: active.filter((m) => !m.hasEmbedding).length,
        unembeddedModelCount: active.filter((m) => isModelSource(m.sourceType) && !m.hasEmbedding).length,
      };
    })();

    const exactNormalizedDuplicates = [];
    const seenSemantic = new Map();
    for (const mem of activeSemantic) {
      const norm = normalizeForOverlap(mem.content);
      if (seenSemantic.has(norm)) {
        exactNormalizedDuplicates.push({ firstId: seenSemantic.get(norm), duplicateId: mem.id, content: mem.content });
      } else {
        seenSemantic.set(norm, mem.id);
      }
    }

    const visibleOngoingNotes = await listGameBuddyOngoingNotes({
      continuityId,
      runtimeCwd,
      saveId,
      currentTotalDays,
    });
    const staleActiveNotes = notesAll.filter((n) => {
      if (n.status !== "active" || n.writtenAtTotalDays === null) return false;
      const age = currentTotalDays - n.writtenAtTotalDays;
      if (n.ongoingKind === "aftermath" && age > 2) return true;
      if (n.ongoingKind === "personal_thought" && age > 3) return true;
      return false;
    });

    return Object.freeze({
      totalMemories: memories.length,
      activeSemanticCount: activeSemantic.length,
      supersededSemanticCount: supersededSemantic.length,
      episodeCount: memories.filter((m) => m.category === "INTERACTION_EPISODE").length,
      dreamRunCount,
      unembeddedActiveCount,
      unembeddedModelCount,
      exactNormalizedDuplicates,
      totalNotes: notesAll.length,
      visibleOngoingCount: visibleOngoingNotes.length,
      staleActiveNotes,
      memories: boundedMemories,
      notes: boundedNotes,
      storageHealthy:
        unembeddedModelCount === 0 && exactNormalizedDuplicates.length === 0 && staleActiveNotes.length === 0,
    });
  } finally {
    db.close();
  }
}

export function buildDay14Handoff({ continuityId, saveId, variant, storeAudit, fatigue }) {
  return Object.freeze({
    schema: "gamebuddy-day14-handoff/v1",
    continuityId,
    saveId,
    totalDays: 14,
    variant,
    storeAudit,
    fatigueSummary: Object.freeze({
      totalTurns: fatigue.totalTurns,
      validReplies: fatigue.validReplies,
      week1Count: fatigue.week1Count,
      week2Count: fatigue.week2Count,
      uniqueOpeners: fatigue.uniqueOpeners,
      uniqueOpenerRatio: fatigue.uniqueOpenerRatio,
      repeatedOpenerStems: fatigue.repeatedOpenerStems,
      repetitiveRecallOpeners: fatigue.repetitiveRecallOpeners,
      stageDirectionTurns: fatigue.stageDirectionTurns,
      emptyOrThinkingOnly: fatigue.emptyOrThinkingOnly,
      maxCrossWeekOverlap: fatigue.maxCrossWeekOverlap,
      staleOverlapPairs: fatigue.staleOverlapPairs,
      fatigued: fatigue.fatigued,
    }),
  });
}

function parseCliArgs(argv) {
  const args = new Set(argv);
  const valueOf = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : null;
  };
  return Object.freeze({
    live: args.has("--live"),
    dryRun: args.has("--dry-run") || !args.has("--live"),
    variant: valueOf("--variant") ?? "default",
    coplayerMode: parseCoPlayerMode(valueOf("--coplayer-mode")),
    snapshotDir: valueOf("--snapshot-dir"),
    outPath: valueOf("--out"),
  });
}

/**
 * Runs the 14-day zero-game multi-experiment harness against real Host runtime, SQLite store, and Reflect.
 */
export async function runFourteenDaySimulation({
  live = false,
  coplayerMode = "script",
  snapshotDir = null,
  variant = "default",
  thinkingLevel,
} = {}) {
  const experiments = resolveFourteenDayExperiments(variant);
  if (!live) {
    return Object.freeze({
      schema: "gamebuddy-fourteen-day-sim/v1",
      mode: "dry-run",
      variant,
      coplayerMode,
      scheduledDays: experiments.map((beat) => ({
        dayOf: beat.dayOf,
        week: beat.week,
        id: beat.id,
        experimentType: beat.experimentType,
        reflectAfterTurn: beat.reflectAfterTurn,
      })),
      absentDays: [9, 10],
      ok: true,
    });
  }

  const [
    { reflectCompanionSessionOnce },
    { SharedPremisesStore, sharedPremisesStorePath },
    { bindWindowsStaleLockReclaimer },
    { readIdentityProfile },
    { createRuntimeWithFixedToolsCore, DEFAULT_COMPANION_MODEL_CONFIG },
    { seedDefaultCompanionIntoFreshRuntimeRoot },
    { createBuildWindowsStaleLockReclaimer },
  ] = await Promise.all([
    loadHostTestModule("composition/companion-session-reflection.js"),
    loadHostTestModule("shared-premises-store.js"),
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("identity-profile.js"),
    loadHostTestModule("runtime-core.internal.js"),
    loadHostTestModule("tavern/default-companion-seed.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
  ]);

  const effectiveThinking = thinkingLevel ?? DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel;
  const root = canonicalTestRoot("gb-fourteen-day-sim-");
  const continuityId = "continuity_fourteen_day_sim";
  const saveId = "sim_fourteen_day_save";
  const identity = {
    continuityId,
    playerId: "sim_putao",
    saveId,
    worldId: "sim_stardew",
    companionId: "sim_amber",
  };

  try {
    bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
    await seedDefaultCompanionIntoFreshRuntimeRoot(identity, root);

    // Seed Chat->Game standing preference across surface boundary before Day 1 begins.
    const chatRt = await createRuntimeWithFixedToolsCore(
      identity,
      root,
      undefined,
      { ...DEFAULT_COMPANION_MODEL_CONFIG, thinkingLevel: effectiveThinking },
      undefined,
      undefined,
      false,
      undefined,
      "sim_14d_chat",
      undefined,
      "chat",
    );
    const seededProfile = await readIdentityProfile(chatRt.paths.identityProfilePath);
    const facade = createGameBuddyPlayerMemoryCrudFacade({
      continuityId,
      runtimeCwd: chatRt.paths.runtimeCwd,
      profileId: seededProfile.profileId,
      profileRevision: seededProfile.revision,
    });
    await facade.create({
      continuityId,
      profileId: seededProfile.profileId,
      profileRevision: seededProfile.revision,
      content: "葡萄熬夜干完活和下雨天只喝咸口热海带汤，讨厌甜腻点心和冰饮。",
    });
    const presetDir = chatRt.paths.runtimeCwd;
    chatRt.session.dispose();

    const coplayer = createPairedCoPlayerAgent({
      mode: coplayerMode,
      runtimeRoot: presetDir,
      minCooldownMs: 0,
    });

    const gameRt = await createRuntimeWithFixedToolsCore(
      identity,
      root,
      undefined,
      { ...DEFAULT_COMPANION_MODEL_CONFIG, thinkingLevel: effectiveThinking },
      undefined,
      undefined,
      false,
      undefined,
      "sim_14d_game",
      undefined,
      "game",
    );

    const store = new SharedPremisesStore(sharedPremisesStorePath(gameRt.paths.runtimeCwd));
    await store.applyHistorianUpdate(saveId, {
      premisesText: "两人合住小农场两周上下，各自有脾气也会顺手照应。",
      canonicalEvidenceIds: ["world_fact:wf_14d_initial_farm"],
      latestEvidenceAtMs: 1_000,
      writtenAtTotalDays: 1,
    });

    const turns = [];
    const reflectOutcomes = [];
    const companionRecentLines = [];
    const playerRecentLines = [];
    const prevSaveId = process.env.GAMEBUDDY_SAVE_ID;
    const prevTotalDays = process.env.GAMEBUDDY_TOTAL_DAYS;

    try {
      process.env.GAMEBUDDY_SAVE_ID = saveId;
      for (const beat of experiments) {
        process.env.GAMEBUDDY_TOTAL_DAYS = String(beat.dayOf);
        await pruneGameBuddyOngoingNotes({
          continuityId,
          runtimeCwd: gameRt.paths.runtimeCwd,
          saveId,
          currentTotalDays: beat.dayOf,
        });
        if (beat.dayOf === 13) {
          await store.applyPlayerEdit(saveId, "雨天各干各的，傍晚到星之果实餐吧外屋檐下碰头歇脚。");
        }
        const generated = await coplayer.rewriteLine({
          intent: beat.intent,
          fallbackLine: beat.playerLine,
          hhmm: beat.hhmm,
          location: beat.location,
          weather: beat.weather,
          companionRecentLines,
          playerRecentLines,
        });
        const spokenLine =
          coplayerMode === "agent" && generated.source === "agent"
            ? `[Spring Day ${beat.dayOf} · ${String(Math.trunc(beat.hhmm / 100)).padStart(2, "0")}:${String(
                beat.hhmm % 100,
              ).padStart(2, "0")} · ${beat.location}] ${generated.text}`
            : generated.text;
        const reply = await promptTurn(gameRt.session, spokenLine);
        if (reply.text.length > 0) companionRecentLines.push(reply.text);
        playerRecentLines.push(generated.text);
        turns.push({
          dayOf: beat.dayOf,
          week: beat.week,
          id: beat.id,
          experimentType: beat.experimentType,
          playerSource: generated.source,
          playerPrompt: spokenLine,
          ...reply,
        });
        if (beat.reflectAfterTurn) {
          const outcome = await reflectCompanionSessionOnce({
            runtimeCwd: gameRt.paths.runtimeCwd,
            runtimeRoot: gameRt.paths.runtimeCwd,
            localEmbedding: "local",
          });
          reflectOutcomes.push({ dayOf: beat.dayOf, id: beat.id, outcome });
        }
      }
      await pruneGameBuddyOngoingNotes({
        continuityId,
        runtimeCwd: gameRt.paths.runtimeCwd,
        saveId,
        currentTotalDays: 14,
      });
    } finally {
      if (prevSaveId === undefined) delete process.env.GAMEBUDDY_SAVE_ID;
      else process.env.GAMEBUDDY_SAVE_ID = prevSaveId;
      if (prevTotalDays === undefined) delete process.env.GAMEBUDDY_TOTAL_DAYS;
      else process.env.GAMEBUDDY_TOTAL_DAYS = prevTotalDays;
      gameRt.session.dispose();
    }

    const dbPath = join(gameRt.paths.runtimeCwd, "data", "cortexkit", "magic-context", "context.db");
    const storeAudit = await auditFourteenDayStore({
      dbPath,
      continuityId,
      runtimeCwd: gameRt.paths.runtimeCwd,
      saveId,
      currentTotalDays: 14,
    });
    const fatigue = analyzeFourteenDayFatigue(turns);

    const handoffPath = snapshotDir ? join(resolve(snapshotDir), "day14-handoff.json") : null;
    if (snapshotDir) {
      const target = resolve(snapshotDir);
      mkdirSync(target, { recursive: true });
      await cp(gameRt.paths.runtimeCwd, target, { recursive: true });
      const handoff = buildDay14Handoff({ continuityId, saveId, variant, storeAudit, fatigue });
      writeFileSync(handoffPath, `${JSON.stringify(handoff, null, 2)}\n`, "utf8");
    }

    const report = Object.freeze({
      schema: "gamebuddy-fourteen-day-sim/v1",
      mode: "live",
      variant,
      coplayerMode,
      thinkingLevel: effectiveThinking,
      snapshotExportedTo: snapshotDir ? resolve(snapshotDir) : null,
      handoffExportedTo: handoffPath,
      turns,
      reflectOutcomes,
      fatigue,
      storeAudit,
      ok: !fatigue.fatigued && storeAudit.storageHealthy,
    });
    return report;
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

function emitCliResult(outPath, result) {
  const json = `${JSON.stringify(result, null, 2)}\n`;
  if (outPath) {
    const absOut = resolve(outPath);
    mkdirSync(resolve(absOut, ".."), { recursive: true });
    writeFileSync(absOut, json, "utf8");
  }
  process.stdout.write(json);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cli = parseCliArgs(process.argv.slice(2));
  emitCliResult(cli.outPath, await runFourteenDaySimulation(cli));
}

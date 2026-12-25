import { recordGameBuddyInteractionEpisode } from "@cortexkit/pi-magic-context/memory";
import type { WorldFact } from "../../event-pump.js";
import type { Snapshot } from "../../games/stardew/bridge/protocol.js";
import { SEASON_NAMES_EN } from "../../game-world-vocabulary.js";
import { SharedPremisesStore, sharedPremisesStorePath } from "../../shared-premises-store.js";
import { sanitizeMemoryProtocolText } from "../../untrusted-prompt-content.js";

export type ExperienceEpisodeRecorder = (
  input: Readonly<{
    continuityId: string;
    runtimeCwd: string;
    content: string;
    sourceSessionId?: string;
    maxRetainedEpisodes?: number;
  }>,
) => Promise<Readonly<{ recorded: boolean; stateToken: string; archivedCount: number }>>;

export type StardewExperienceSummaryOptions = Readonly<{
  continuityId: string;
  runtimeCwd: string;
  sourceSessionId?: string;
  locale?: string;
  recorder?: ExperienceEpisodeRecorder;
}>;

export type StardewExperienceFlushOutcome = Readonly<{
  recorded: boolean;
  status: "recorded" | "empty" | "duplicate" | "failed";
  reason: string | null;
  failureCount: number;
}>;

export type StardewExperienceSummaryTracker = Readonly<{
  observeProgramNodes: (
    nodes: readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[],
    snapshot?: Snapshot | null,
  ) => void;
  observeActionOutcome: (
    actionId: string,
    state: string,
    reasonCode?: string,
    snapshot?: Snapshot | null,
    executionId?: string,
    evidence?: unknown,
  ) => void;
  observeWorldFact: (fact: WorldFact, snapshot?: Snapshot | null) => Promise<void>;
  flush: () => Promise<StardewExperienceFlushOutcome>;
  syncSharedPremisesForDayBoundary: (
    input: Readonly<{ saveId: string; totalDays: number | null; store?: SharedPremisesStore }>,
  ) => Promise<boolean>;
  formatLivedExperienceForReflection: () => string | null;
}>;

const EPISODE_TEXT_BOUND = 280;
const MAX_FLUSHED_SIGNATURES = 64;
const SEASON_LABELS_ZH = ["春", "夏", "秋", "冬"] as const;

const WEATHER_LABELS_ZH: Readonly<Record<string, string>> = Object.freeze({
  sunny: "晴",
  rain: "雨",
  storm: "雷雨",
  snow: "雪",
  wind: "微风",
  green_rain: "绿雨",
});

const ACTION_ACTIVITY_BUCKETS: readonly Readonly<{
  actions: readonly string[];
  zh: string;
  en: string;
}>[] = Object.freeze([
  {
    actions: [
      "cut_weeds",
      "cut_grass",
      "break_rock",
      "remove_placed_item",
      "clear_twig",
      "break_resource_clump",
      "chop_tree",
    ],
    zh: "清理地里杂草与石块",
    en: "cleared farm debris and weeds",
  },
  {
    actions: [
      "harvest_crop",
      "water_crop",
      "plant_seed",
      "fertilize_tile",
      "till_soil",
      "harvest_bush",
      "harvest_fruit_tree",
    ],
    zh: "照料并收种作物",
    en: "tended and harvested crops",
  },
  {
    actions: ["machine_load", "machine_collect_output", "clear_cask"],
    zh: "使用小桶或加工机器",
    en: "worked farm machines and kegs",
  },
  {
    actions: ["chest_store", "chest_retrieve", "ship_item"],
    zh: "整理箱子或出货",
    en: "sorted chests or shipped produce",
  },
  {
    actions: ["feed_animal", "pet_animal", "collect_animal_product"],
    zh: "照料农场动物",
    en: "tended farm animals",
  },
  {
    actions: ["sit_seat", "stand_up", "accompany_player", "hold_up_item"],
    zh: "坐在椅凳旁歇脚",
    en: "rested on a seat together",
  },
  {
    actions: ["fish_here"],
    zh: "在岸边钓鱼",
    en: "fished by the water",
  },
  {
    actions: ["enter_mine", "exit_mine"],
    zh: "下矿探索",
    en: "explored the mines",
  },
]);

const ACTION_PHRASE_BY_ID: Readonly<Record<string, Readonly<{ zh: string; en: string }>>> = Object.freeze(
  Object.fromEntries(
    ACTION_ACTIVITY_BUCKETS.flatMap((bucket) =>
      bucket.actions.map((action) => [action, Object.freeze({ zh: bucket.zh, en: bucket.en })] as const),
    ),
  ),
);

const LOCATION_LABELS_ZH: Readonly<Record<string, string>> = Object.freeze({
  Town: "鹈鹕镇",
  Mine: "矿洞",
  Saloon: "星落酒吧",
  SeedShop: "皮埃尔杂货店",
  Forest: "煤矿森林",
  Beach: "海滩",
  Mountain: "山区",
  BusStop: "巴士站",
  Backwoods: "后山",
  AnimalShop: "玛妮牧场",
  ScienceHouse: "木匠工坊",
  Blacksmith: "铁匠铺",
  ArchaeologyHouse: "博物馆",
  CommunityCenter: "社区中心",
  WizardHouse: "法师塔",
  Railroad: "铁路",
  Sewer: "下水道",
  Desert: "沙漠",
  IslandSouth: "姜岛",
  IslandEast: "姜岛",
  IslandNorth: "姜岛",
  IslandWest: "姜岛",
  IslandFarmHouse: "姜岛农舍",
  FishShop: "鱼店",
  JojaMart: "Joja 超市",
  ManorHouse: "镇长庄园",
  SandyHouse: "绿洲",
});

function relaxedConcreteName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/gu, " ").trim();
  if (trimmed.length === 0 || trimmed.length > 32) return null;
  if (/[()={};|,\n\r\t]/u.test(trimmed)) return null;
  return trimmed;
}

function boundedConcreteName(value: unknown): string | null {
  const name = relaxedConcreteName(value);
  if (name === null || /^[A-Za-z0-9_]+$/u.test(name)) return null;
  return name;
}

function concretePlaceName(value: unknown): string | null {
  const name = boundedConcreteName(value);
  return name !== null && !/[A-Za-z]/u.test(name) ? name : null;
}

function observedConcreteName(value: unknown): string | null {
  const name = relaxedConcreteName(value);
  if (name === null) return null;
  if (/^[a-z][a-z0-9_]*$/u.test(name)) return null;
  if (/^[A-Za-z0-9_-]+$/u.test(name) && /\d|_/u.test(name)) return null;
  return name;
}

function observedPlaceName(value: unknown): string | null {
  return observedConcreteName(value);
}

function observedPersonName(value: unknown): string | null {
  const name = observedConcreteName(value);
  if (name === null) return null;
  if (/\p{Script=Han}/u.test(name)) return name;
  if (/^[A-Z][A-Za-z'.-]*(?:\s+[A-Z][A-Za-z'.-]*)*$/u.test(name)) return name;
  return /^[A-Za-z][A-Za-z' .-]{1,31}$/u.test(name) ? name : null;
}

function prefersChineseLocale(locale: string | undefined): boolean {
  return typeof locale === "string" ? locale.toLowerCase().startsWith("zh") : true;
}

function receiptEvidenceFields(evidence: unknown): Readonly<Record<string, string>> {
  const record = evidence && typeof evidence === "object" ? (evidence as { detail?: unknown }) : null;
  const detail = typeof record?.detail === "string" ? record.detail : "";
  const fields: Record<string, string> = {};
  for (const segment of detail.split(";")) {
    const index = segment.indexOf("=");
    if (index <= 0) continue;
    fields[segment.slice(0, index)] = segment.slice(index + 1);
  }
  return fields;
}

function displayNameByQualifiedId(snapshot: Snapshot | null | undefined, id: string): string | null {
  if (!snapshot || typeof id !== "string" || id.length === 0) return null;
  const families: readonly (readonly Readonly<{ qualifiedItemId?: string; displayName?: string }>[] | undefined)[] = [
    snapshot.seedSupplyTargets,
    snapshot.seedTargets,
    snapshot.fertilizerTargets,
    snapshot.foodTargets,
    snapshot.shippingBinTargets,
    snapshot.inventoryItemFacts,
  ];
  for (const family of families) {
    if (!Array.isArray(family)) continue;
    for (const row of family) {
      if (row.qualifiedItemId === id) {
        const name = boundedConcreteName(row.displayName);
        if (name !== null) return name;
      }
    }
  }
  return null;
}

export type RecentRhythmDay = Readonly<{
  year: number;
  seasonIndex: number;
  dayOfMonth: number;
  /** Observed real place names for the day; null/undefined means the day's location history was NOT measured. */
  visitedLocations?: readonly string[] | null;
}>;

export type RecentRhythmInput = Readonly<{
  days?: readonly RecentRhythmDay[] | null;
  /** A measured population of real place names to compare against; omit when no such population was measured. */
  knownLocations?: readonly string[] | null;
  /** Explicit false when the caller knows location history collection did not run. */
  historyMeasured?: boolean;
  locale?: string;
}>;

function compareRhythmDays(left: RecentRhythmDay, right: RecentRhythmDay): number {
  return left.year - right.year || left.seasonIndex - right.seasonIndex || left.dayOfMonth - right.dayOfMonth;
}

function validRhythmDay(value: unknown): value is RecentRhythmDay {
  if (!value || typeof value !== "object") return false;
  const day = value as { year?: unknown; seasonIndex?: unknown; dayOfMonth?: unknown };
  return (
    typeof day.year === "number" &&
    Number.isFinite(day.year) &&
    typeof day.seasonIndex === "number" &&
    Number.isFinite(day.seasonIndex) &&
    typeof day.dayOfMonth === "number" &&
    Number.isFinite(day.dayOfMonth)
  );
}

/**
 * Pure factual one-line rhythm summary over the last 2-3 observed game days.
 * Never claims a place was unvisited unless the day history and the candidate place population were both measured.
 */
export function summarizeRecentRhythm(input?: RecentRhythmInput | null): string {
  const zh = prefersChineseLocale(input?.locale);
  if (input?.historyMeasured === false) {
    return zh ? "最近地点记录：未测量（not_measured）" : "Recent place history: not measured (not_measured)";
  }
  const rawDays = Array.isArray(input?.days) ? input.days : [];
  const days = rawDays.filter(validRhythmDay).slice().sort(compareRhythmDays).slice(-3);
  if (days.length === 0) {
    return zh ? "最近地点记录：未测量（not_measured）" : "Recent place history: not measured (not_measured)";
  }
  const measuredDays = days.filter((day) => Array.isArray(day.visitedLocations));
  const unmeasuredCount = days.length - measuredDays.length;
  if (measuredDays.length === 0) {
    return zh
      ? `最近${String(days.length)}天地点记录：未测量（not_measured）`
      : `Recent ${String(days.length)}-day place history: not measured (not_measured)`;
  }
  const visited: string[] = [];
  for (const day of measuredDays) {
    for (const raw of day.visitedLocations ?? []) {
      const name = observedPlaceName(raw);
      if (name !== null && !visited.includes(name) && visited.length < 8) visited.push(name);
    }
  }
  const span = days.length;
  const visitedText = visited.length > 0 ? visited.join(zh ? "、" : ", ") : zh ? "无记录" : "none recorded";
  if (unmeasuredCount > 0) {
    return zh
      ? `最近${String(span)}天地点（${String(unmeasuredCount)}天未测量）：观测到到访 ${visitedText}；未到访：未测量`
      : `Recent ${String(span)} days of places (${String(unmeasuredCount)} unmeasured day(s)): observed visits ${visitedText}; unvisited: not measured`;
  }
  const rawKnown = Array.isArray(input?.knownLocations) ? input?.knownLocations : null;
  if (rawKnown === null || rawKnown.length === 0) {
    return zh
      ? `最近${String(span)}天地点：到访 ${visitedText}；未到访范围未测量`
      : `Recent ${String(span)} days of places: visited ${visitedText}; unvisited range not measured`;
  }
  const known: string[] = [];
  for (const raw of rawKnown) {
    const name = observedPlaceName(raw);
    if (name !== null && !known.includes(name) && known.length < 12) known.push(name);
  }
  const unvisited = known.filter((name) => !visited.includes(name));
  return zh
    ? `最近${String(span)}天地点：到访 ${visitedText}；未到访 ${unvisited.length > 0 ? unvisited.join("、") : "无"}`
    : `Recent ${String(span)} days of places: visited ${visitedText}; unvisited ${unvisited.length > 0 ? unvisited.join(", ") : "none"}`;
}

/**
 * Pure factual morning digest composed ONLY from real existing Snapshot fields; missing fields are omitted.
 * Zero coaching, zero imperatives.
 */
export function buildMorningValleyDigest(
  snapshot: Snapshot | null | undefined,
  recentRhythm?: string | null,
): string | null {
  if (!snapshot) return null;
  const zh = prefersChineseLocale(snapshot.presentationLocale);
  const lines: string[] = [];
  const year = typeof snapshot.year === "number" && Number.isFinite(snapshot.year) ? snapshot.year : 1;
  const seasonIndex =
    typeof snapshot.seasonIndex === "number" && Number.isFinite(snapshot.seasonIndex) ? snapshot.seasonIndex : 0;
  const dayOfMonth =
    typeof snapshot.dayOfMonth === "number" && Number.isFinite(snapshot.dayOfMonth) ? snapshot.dayOfMonth : 1;
  const season = zh ? (SEASON_LABELS_ZH[seasonIndex] ?? "春") : (SEASON_NAMES_EN[seasonIndex] ?? "Spring");
  const rawWeather = typeof snapshot.weather === "string" ? snapshot.weather.trim() : "";
  const weather =
    rawWeather.length === 0 || rawWeather === "unknown"
      ? zh
        ? "天气未知"
        : "weather unknown"
      : zh
        ? (WEATHER_LABELS_ZH[rawWeather] ?? rawWeather)
        : rawWeather;
  lines.push(
    zh
      ? `第${String(year)}年${season}第${String(dayOfMonth)}天 · ${weather}`
      : `Year ${String(year)} ${season} Day ${String(dayOfMonth)} · ${weather}`,
  );
  if (Array.isArray(snapshot.mailboxTargets)) {
    let pending = 0;
    for (const row of snapshot.mailboxTargets) {
      const count = (row as { pendingCount?: unknown }).pendingCount;
      if (typeof count === "number" && Number.isFinite(count) && count > 0) pending += Math.trunc(count);
    }
    lines.push(zh ? `邮箱待取邮件：${String(pending)} 封` : `Mailbox waiting: ${String(pending)} letter(s)`);
  }
  if (Array.isArray(snapshot.shopTargets)) {
    const names: string[] = [];
    for (const row of snapshot.shopTargets) {
      const candidate =
        observedPersonName((row as { ownerName?: unknown }).ownerName) ??
        observedPersonName((row as { shopId?: unknown }).shopId);
      if (candidate !== null && !names.includes(candidate) && names.length < 4) names.push(candidate);
    }
    const count = snapshot.shopTargets.length;
    if (zh) {
      lines.push(
        names.length > 0 ? `可见商店：${String(count)} 家（${names.join("、")}）` : `可见商店：${String(count)} 家`,
      );
    } else {
      lines.push(
        names.length > 0 ? `Visible shops: ${String(count)} (${names.join(", ")})` : `Visible shops: ${String(count)}`,
      );
    }
  }
  const playerBits: string[] = [];
  if (typeof snapshot.money === "number" && Number.isFinite(snapshot.money)) {
    playerBits.push(zh ? `金币 ${String(snapshot.money)}` : `gold ${String(snapshot.money)}`);
  }
  if (typeof snapshot.stamina === "number" && Number.isFinite(snapshot.stamina)) {
    playerBits.push(zh ? `体力 ${String(snapshot.stamina)}` : `stamina ${String(snapshot.stamina)}`);
  }
  const deepestMineLevel = (snapshot as { deepestMineLevel?: unknown }).deepestMineLevel;
  if (typeof deepestMineLevel === "number" && Number.isFinite(deepestMineLevel)) {
    playerBits.push(
      zh ? `矿洞最深第 ${String(deepestMineLevel)} 层` : `deepest mine floor ${String(deepestMineLevel)}`,
    );
  } else if (deepestMineLevel === null) {
    playerBits.push(zh ? "矿洞：尚未下到矿层（地表）" : "mine: not entered yet (surface)");
  }
  if (playerBits.length > 0) lines.push(playerBits.join(zh ? " · " : " · "));
  const rhythm = typeof recentRhythm === "string" ? recentRhythm.trim() : "";
  if (rhythm.length > 0) lines.push(rhythm);
  return lines.length > 0 ? lines.join("\n") : null;
}

function locationNameFromToken(raw: unknown, zh: boolean): string | null {
  if (typeof raw !== "string") return null;
  const token = raw.trim();
  if (token.length === 0 || token === "Farm" || token === "FarmHouse") return null;
  if (zh) return LOCATION_LABELS_ZH[token] ?? concretePlaceName(token);
  return observedPlaceName(token);
}

const NON_FARM_ACTIVITY_BUCKETS: readonly Readonly<{
  actions: readonly string[];
  zh: string;
  en: string;
}>[] = Object.freeze([
  {
    actions: ["talk_to_npc", "interact_npc_with_item", "offer_gift_to_player", "npc_relationship", "answer_dialogue"],
    zh: "与村民打交道",
    en: "interacted with villagers",
  },
  {
    actions: ["shop_purchase", "redeem_prize_ticket", "tailor_clothing"],
    zh: "在商店购物",
    en: "shopped at a store",
  },
  { actions: ["claim_mail_attachment"], zh: "收取邮件", en: "collected mail" },
  {
    actions: ["enter_mine", "use_mine_ladder", "select_mine_elevator_floor"],
    zh: "下矿探索",
    en: "explored the mines",
  },
  { actions: ["fish_here"], zh: "在岸边钓鱼", en: "fished by the water" },
  { actions: ["ride_minecart", "ride_bus"], zh: "乘车出行", en: "rode transport" },
  {
    actions: ["accept_daily_quest", "accept_special_order", "claim_museum_reward"],
    zh: "处理委托与奖励",
    en: "handled quests and rewards",
  },
  {
    actions: ["pickup_item", "pan_ore", "dig_artifact_spot", "shake_tree", "harvest_tree_moss"],
    zh: "在户外采集拾取",
    en: "gathered outdoors",
  },
]);

const NON_FARM_ACTIVITY_BY_ID: Readonly<Record<string, Readonly<{ zh: string; en: string }>>> = Object.freeze(
  Object.fromEntries(
    NON_FARM_ACTIVITY_BUCKETS.flatMap((bucket) =>
      bucket.actions.map((action) => [action, Object.freeze({ zh: bucket.zh, en: bucket.en })] as const),
    ),
  ),
);

const NPC_ACTION_IDS = new Set(["talk_to_npc", "interact_npc_with_item", "offer_gift_to_player", "npc_relationship"]);
const SHOP_ACTION_IDS = new Set(["shop_purchase"]);
const MINE_ACTION_IDS = new Set(["enter_mine", "use_mine_ladder", "select_mine_elevator_floor"]);

function safeReasonToken(value: unknown): string {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,47}$/u.test(value) ? value : "";
}

function safeActionToken(value: string): string | null {
  return /^[a-z][a-z0-9_]{0,39}$/u.test(value) ? value : null;
}

const PREMISE_PHRASE_BY_ACTIVITY_ZH: Readonly<Record<string, string>> = Object.freeze({
  清理地里杂草与石块: "顺手把田埂边的杂草碎石清开",
  照料并收种作物: "在地里照看收种庄稼",
  使用小桶或加工机器: "守着小桶和机子倒腾酿货",
  整理箱子或出货: "把零碎杂物归置进共用箱子",
  照料农场动物: "一道照料畜棚里的小家伙",
  在岸边钓鱼: "去水边甩几竿碰碰运气",
  下矿探索: "往矿洞深处探探矿石",
});

function buildLivedInPremisesText(activities: readonly string[], notables: readonly string[], zh: boolean): string {
  const restingLabel = zh ? "坐在椅凳旁歇脚" : "rested on a seat together";
  const restedTogether = activities.includes(restingLabel);
  const workActivities = activities.filter((label) => label !== restingLabel);
  if (zh) {
    const mappedWork = workActivities.map((label) => PREMISE_PHRASE_BY_ACTIVITY_ZH[label] ?? label);
    let baseLine: string;
    if (mappedWork.length > 0 && restedTogether) {
      baseLine = `这阵子常在农场一块${mappedWork.join("、")}，也会顺道在椅凳旁歇着。`;
    } else if (mappedWork.length > 0) {
      baseLine = `这阵子在农场常搭手${mappedWork.join("、")}，各自忙活手头那摊。`;
    } else if (restedTogether) {
      baseLine = "这阵子曾一块在椅凳旁歇脚透气。";
    } else {
      baseLine = "这两天在农场各自忙活。";
    }
    const notableLine = notables.length > 0 ? `前头碰上${notables[0]}。` : "";
    return `${baseLine}${notableLine}`;
  }
  const workText = workActivities.join(", ");
  const baseLine =
    workText.length > 0 && restedTogether
      ? `Lately we've been ${workText} side by side, and resting on the seats between chores.`
      : workText.length > 0
        ? `Lately we've been sharing ${workText} work around the farm.`
        : restedTogether
          ? "Lately we've taken quiet breaks together on the seats."
          : "Over the last couple of days, we've been working around the farm together.";
  const notableLine = notables.length > 0 ? ` Recently we ran into ${notables[0]}.` : "";
  return `${baseLine}${notableLine}`;
}

const SUCCEEDED_STATES = new Set(["succeeded", "partially_succeeded"]);

type DayHeader = Readonly<{
  year: number;
  seasonIndex: number;
  dayOfMonth: number;
  weather: string;
}>;

function readDayHeader(snapshot: Snapshot | null | undefined, current: DayHeader | null): DayHeader | null {
  if (!snapshot) return current;
  const year =
    typeof snapshot.year === "number" && Number.isFinite(snapshot.year) ? snapshot.year : (current?.year ?? 1);
  const seasonIndex =
    typeof snapshot.seasonIndex === "number" && Number.isFinite(snapshot.seasonIndex)
      ? snapshot.seasonIndex
      : (current?.seasonIndex ?? 0);
  const dayOfMonth =
    typeof snapshot.dayOfMonth === "number" && Number.isFinite(snapshot.dayOfMonth)
      ? snapshot.dayOfMonth
      : (current?.dayOfMonth ?? 1);
  const weather =
    typeof snapshot.weather === "string" && snapshot.weather.length > 0
      ? snapshot.weather
      : (current?.weather ?? "sunny");
  return Object.freeze({ year, seasonIndex, dayOfMonth, weather });
}

function dayKeyOf(header: DayHeader | null): string {
  if (!header) return "session";
  return `${String(header.year)}-${String(header.seasonIndex)}-${String(header.dayOfMonth)}`;
}

function boundEpisodeText(value: string): string {
  if (value.length <= EPISODE_TEXT_BOUND) return value;
  let compact = "";
  for (const character of value) {
    if (compact.length + character.length > EPISODE_TEXT_BOUND - 1) break;
    compact += character;
  }
  return `${compact}…`;
}

async function defaultEpisodeRecorder(
  input: Parameters<ExperienceEpisodeRecorder>[0],
): Promise<Awaited<ReturnType<ExperienceEpisodeRecorder>>> {
  return recordGameBuddyInteractionEpisode(input);
}

/**
 * Accumulates settled game actions and day/night world events into one neutral
 * factual `INTERACTION_EPISODE` per experienced day, without inventing emotion.
 */
export function createStardewExperienceSummaryTracker(
  options: StardewExperienceSummaryOptions,
): StardewExperienceSummaryTracker {
  const zh = typeof options.locale === "string" ? options.locale.toLowerCase().startsWith("zh") : true;
  const recorder = options.recorder ?? defaultEpisodeRecorder;
  let activeDay: DayHeader | null = null;
  const activityLabels = new Set<string>();
  const notableEvents = new Set<string>();
  const visitedPlaces = new Set<string>();
  const caughtFish = new Set<string>();
  const handledItems = new Set<string>();
  const canonicalEvidenceIds = new Set<string>();
  let latestEvidenceAtMs = 0;
  const recentSharedActivities: string[] = [];
  let pendingSharedPremisesContext: Readonly<{
    activities: readonly string[];
    notables: readonly string[];
    evidenceIds: readonly string[];
    latestEvidenceAtMs: number;
  }> | null = null;
  const flushedSignatures = new Set<string>();
  let lastFlushedDayKey: string | null = null;
  let failureCount = 0;

  const makeFlushOutcome = (
    recorded: boolean,
    status: StardewExperienceFlushOutcome["status"],
    reason: string | null = null,
  ): StardewExperienceFlushOutcome => Object.freeze({ recorded, status, reason, failureCount });

  const rememberFlushedSignature = (signature: string): void => {
    flushedSignatures.add(signature);
    while (flushedSignatures.size > MAX_FLUSHED_SIGNATURES) {
      const oldest = flushedSignatures.values().next().value;
      if (oldest === undefined) break;
      flushedSignatures.delete(oldest);
    }
  };

  let livedSucceededReceipts = 0;
  let livedObstacleReceipts = 0;
  const livedVisitedPlaces = new Set<string>();
  const livedNonFarmLabels = new Set<string>();
  const livedNpcNames = new Set<string>();
  const livedNoticings = new Set<string>();
  const livedObstacles = new Set<string>();
  const livedOpenShopNames = new Set<string>();
  const recentDayRecords: Array<{
    year: number;
    seasonIndex: number;
    dayOfMonth: number;
    visitedLocations: Set<string>;
  }> = [];
  let livedMailClaimed = 0;
  let livedMailboxPendingMax = 0;
  let livedShopPurchases = 0;
  let livedMineVisits = 0;
  let livedDeepestMineLevel: number | null = null;

  const addLived = (bucket: Set<string>, value: string | null | undefined, cap: number): void => {
    if (typeof value !== "string" || value.trim().length === 0) return;
    if (bucket.has(value)) return;
    if (bucket.size < cap) bucket.add(value);
  };

  const snapshotLocationName = (snapshot: Snapshot | null | undefined): string | null => {
    if (!snapshot) return null;
    const rawLocation = typeof snapshot.location === "string" ? snapshot.location : "";
    if (rawLocation.length === 0 || rawLocation === "Farm" || rawLocation === "FarmHouse") return null;
    if (zh) {
      return (
        LOCATION_LABELS_ZH[rawLocation] ??
        concretePlaceName(snapshot.locationDisplayName) ??
        concretePlaceName(rawLocation) ??
        null
      );
    }
    return (
      boundedConcreteName(snapshot.locationDisplayName) ??
      (rawLocation.length <= 32 && !/^[A-Za-z_]+$/u.test(rawLocation) ? rawLocation : null)
    );
  };

  const mergeRecentDayRecord = (header: DayHeader | null, snapshot: Snapshot | null | undefined): void => {
    if (!snapshot || header === null) return;
    const hasRealDay =
      typeof snapshot.year === "number" &&
      Number.isFinite(snapshot.year) &&
      typeof snapshot.seasonIndex === "number" &&
      Number.isFinite(snapshot.seasonIndex) &&
      typeof snapshot.dayOfMonth === "number" &&
      Number.isFinite(snapshot.dayOfMonth);
    if (!hasRealDay) return;
    const key = `${String(header.year)}-${String(header.seasonIndex)}-${String(header.dayOfMonth)}`;
    let record = recentDayRecords.find(
      (row) => `${String(row.year)}-${String(row.seasonIndex)}-${String(row.dayOfMonth)}` === key,
    );
    if (record === undefined) {
      record = {
        year: header.year,
        seasonIndex: header.seasonIndex,
        dayOfMonth: header.dayOfMonth,
        visitedLocations: new Set<string>(),
      };
      recentDayRecords.push(record);
      recentDayRecords.sort(
        (left, right) =>
          left.year - right.year || left.seasonIndex - right.seasonIndex || left.dayOfMonth - right.dayOfMonth,
      );
      if (recentDayRecords.length > 3) recentDayRecords.splice(0, recentDayRecords.length - 3);
    }
    const place = snapshotLocationName(snapshot);
    if (place !== null) record.visitedLocations.add(place);
  };

  const recordSnapshotLivedFacts = (snapshot: Snapshot | null | undefined): void => {
    if (!snapshot) return;
    if (Array.isArray(snapshot.mailboxTargets)) {
      let pending = 0;
      for (const row of snapshot.mailboxTargets) {
        const count = (row as { pendingCount?: unknown }).pendingCount;
        if (typeof count === "number" && Number.isFinite(count) && count > 0) pending += Math.trunc(count);
      }
      if (pending > livedMailboxPendingMax) livedMailboxPendingMax = pending;
    }
    if (Array.isArray(snapshot.shopTargets)) {
      for (const row of snapshot.shopTargets) {
        const name =
          observedPersonName((row as { ownerName?: unknown }).ownerName) ??
          observedPersonName((row as { shopId?: unknown }).shopId);
        addLived(livedOpenShopNames, name, 4);
      }
    }
    const deepest = (snapshot as { deepestMineLevel?: unknown }).deepestMineLevel;
    if (typeof deepest === "number" && Number.isFinite(deepest) && deepest > 0) {
      livedDeepestMineLevel = Math.max(livedDeepestMineLevel ?? 0, Math.trunc(deepest));
    }
    if (Array.isArray(snapshot.npcRelationshipTargets)) {
      for (const row of snapshot.npcRelationshipTargets) {
        const talked = (row as { talkedToToday?: unknown }).talkedToToday === true;
        const gifts = (row as { giftsToday?: unknown }).giftsToday;
        if (!talked && !(typeof gifts === "number" && gifts > 0)) continue;
        const name =
          observedPersonName((row as { npcName?: unknown }).npcName) ??
          observedPersonName((row as { displayName?: unknown }).displayName);
        addLived(livedNpcNames, name, 6);
        addLived(livedNonFarmLabels, zh ? "与村民打交道" : "interacted with villagers", 6);
      }
    }
  };

  const recordEvidence = (id: string, atMs = Date.now()): void => {
    const trimmed = id.trim();
    if (trimmed.length === 0 || /\s/u.test(trimmed)) return;
    if (canonicalEvidenceIds.size < 16) canonicalEvidenceIds.add(trimmed);
    latestEvidenceAtMs = Math.max(latestEvidenceAtMs, atMs);
  };

  const addBounded = (bucket: Set<string>, value: unknown): void => {
    const name = boundedConcreteName(value);
    if (name !== null && bucket.size < 4) bucket.add(name);
  };

  const recordSnapshotNouns = (snapshot: Snapshot | null | undefined): void => {
    const display = snapshotLocationName(snapshot);
    if (display !== null) {
      addBounded(visitedPlaces, display);
      addLived(livedVisitedPlaces, display, 8);
    }
  };

  const afterNoticing = (): void => {
    for (const label of caughtFish) addLived(livedNoticings, label, 8);
    for (const label of handledItems) addLived(livedNoticings, label, 8);
  };

  const recordReceiptNouns = (actionId: string, evidence: unknown, snapshot: Snapshot | null | undefined): void => {
    const fields = receiptEvidenceFields(evidence);
    if (actionId === "fish_here") {
      addBounded(caughtFish, fields.display_name);
      return;
    }
    const itemId = fields.item ?? fields.planted_item ?? fields.output ?? fields.harvested_item;
    if (actionId === "harvest_crop") {
      const tile = snapshot?.cropTargets?.find((row) => {
        const evidenceTile = fields.tile;
        return typeof evidenceTile === "string" && evidenceTile === `${String(row.x)},${String(row.y)}`;
      });
      addBounded(handledItems, tile?.displayName ?? displayNameByQualifiedId(snapshot, itemId ?? ""));
      return;
    }
    if (
      actionId === "shop_purchase" ||
      actionId === "plant_seed" ||
      actionId === "craft_item" ||
      actionId === "cook_recipe"
    ) {
      addBounded(handledItems, displayNameByQualifiedId(snapshot, itemId ?? "") ?? fields.display_name ?? fields.name);
    }
  };

  const resetDayCounters = (): void => {
    activityLabels.clear();
    notableEvents.clear();
    visitedPlaces.clear();
    caughtFish.clear();
    handledItems.clear();
    canonicalEvidenceIds.clear();
    latestEvidenceAtMs = 0;
  };

  const observeActionOutcome = (
    actionId: string,
    state: string,
    reasonCode?: string,
    snapshot?: Snapshot | null,
    executionId?: string,
    evidence?: unknown,
  ): void => {
    activeDay = readDayHeader(snapshot, activeDay);
    recordSnapshotNouns(snapshot);
    recordSnapshotLivedFacts(snapshot);
    mergeRecentDayRecord(activeDay, snapshot);
    const fields = receiptEvidenceFields(evidence);
    const evidencePlace = locationNameFromToken(fields.location, zh);
    if (evidencePlace !== null) {
      addLived(livedVisitedPlaces, evidencePlace, 8);
      const header = activeDay;
      if (header !== null && snapshot) {
        const record = recentDayRecords.find(
          (row) =>
            `${String(row.year)}-${String(row.seasonIndex)}-${String(row.dayOfMonth)}` ===
            `${String(header.year)}-${String(header.seasonIndex)}-${String(header.dayOfMonth)}`,
        );
        if (record !== undefined) record.visitedLocations.add(evidencePlace);
      }
    }
    if (reasonCode === "clear_step_blocked") {
      notableEvents.add(zh ? "途中被杂草路障挡过路" : "ran into a path blocker");
      addLived(livedObstacles, zh ? "途中被杂草路障挡过路" : "ran into a path blocker", 6);
      recordEvidence(executionId ? `receipt:${executionId}` : `action:${actionId}`);
    }
    if (!SUCCEEDED_STATES.has(state)) {
      if (state !== "cancelled") {
        livedObstacleReceipts += 1;
        const nonFarm = NON_FARM_ACTIVITY_BY_ID[actionId];
        const farmPhrase = ACTION_PHRASE_BY_ID[actionId];
        const actionLabel = zh
          ? (nonFarm?.zh ?? farmPhrase?.zh ?? safeActionToken(actionId) ?? "其它动作")
          : (nonFarm?.en ?? farmPhrase?.en ?? safeActionToken(actionId) ?? "another action");
        const reason = safeReasonToken(reasonCode);
        const label = zh
          ? `动作未完成：${actionLabel}${reason ? `（${reason}）` : ""}`
          : `action incomplete: ${actionLabel}${reason ? ` (${reason})` : ""}`;
        addLived(livedObstacles, label, 6);
      }
      return;
    }
    recordEvidence(executionId ? `receipt:${executionId}` : `action:${actionId}`);
    livedSucceededReceipts += 1;
    recordReceiptNouns(actionId, evidence, snapshot);
    afterNoticing();
    const nonFarmLabel = zh ? NON_FARM_ACTIVITY_BY_ID[actionId]?.zh : NON_FARM_ACTIVITY_BY_ID[actionId]?.en;
    if (nonFarmLabel !== undefined) addLived(livedNonFarmLabels, nonFarmLabel, 6);
    if (NPC_ACTION_IDS.has(actionId)) {
      const npc =
        observedPersonName(fields.npc) ??
        observedPersonName(fields.npc_name) ??
        observedPersonName(fields.display_name) ??
        observedPersonName(fields.name);
      addLived(livedNpcNames, npc, 6);
    }
    if (actionId === "claim_mail_attachment") livedMailClaimed += 1;
    if (SHOP_ACTION_IDS.has(actionId)) livedShopPurchases += 1;
    if (MINE_ACTION_IDS.has(actionId)) livedMineVisits += 1;
    const phrase = ACTION_PHRASE_BY_ID[actionId];
    if (phrase !== undefined) {
      const label = zh ? phrase.zh : phrase.en;
      activityLabels.add(label);
      if (!recentSharedActivities.includes(label)) {
        recentSharedActivities.push(label);
        if (recentSharedActivities.length > 3) recentSharedActivities.shift();
      }
    }
  };

  const observeProgramNodes = (
    nodes: readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[],
    snapshot?: Snapshot | null,
  ): void => {
    for (const node of nodes) {
      if (typeof node.actionId !== "string" || typeof node.state !== "string") continue;
      observeActionOutcome(node.actionId, node.state, node.reasonCode, snapshot);
    }
  };

  const buildNeutralSummary = (): string | null => {
    if (activityLabels.size === 0 && notableEvents.size === 0) return null;
    const parts = [...activityLabels, ...notableEvents];
    if (activeDay === null) {
      return zh ? `游戏中一起${parts.join("、")}。` : `In the game, ${parts.join(", ")}.`;
    }
    const season = zh
      ? (SEASON_LABELS_ZH[activeDay.seasonIndex] ?? "春")
      : (SEASON_NAMES_EN[activeDay.seasonIndex] ?? "Spring");
    const weather = zh ? (WEATHER_LABELS_ZH[activeDay.weather] ?? activeDay.weather) : activeDay.weather;
    const concreteZh = [
      visitedPlaces.size > 0 ? `去过地点：${[...visitedPlaces].join("、")}` : "",
      caughtFish.size > 0 || handledItems.size > 0 ? `具体见闻：${[...caughtFish, ...handledItems].join("、")}` : "",
    ].filter(Boolean);
    const concreteEn = [
      visitedPlaces.size > 0 ? `visited ${[...visitedPlaces].join(", ")}` : "",
      caughtFish.size > 0 || handledItems.size > 0 ? `noticed ${[...caughtFish, ...handledItems].join(", ")}` : "",
    ].filter(Boolean);
    const concrete = zh
      ? concreteZh.length > 0
        ? `（${concreteZh.join("；")}）`
        : ""
      : concreteEn.length > 0
        ? ` (${concreteEn.join("; ")})`
        : "";
    return zh
      ? `游戏第${String(activeDay.year)}年${season}第${String(activeDay.dayOfMonth)}天（${weather}）：${parts.join("、")}${concrete}。`
      : `Game Year ${String(activeDay.year)} ${season} ${String(activeDay.dayOfMonth)} (${weather}): ${parts.join(", ")}.${concrete}`;
  };

  const capturePendingSharedPremisesContext = (): void => {
    if (activityLabels.size === 0 && notableEvents.size === 0) return;
    if (canonicalEvidenceIds.size === 0) return;
    pendingSharedPremisesContext = Object.freeze({
      activities: Object.freeze([...recentSharedActivities]),
      notables: Object.freeze([...notableEvents]),
      evidenceIds: Object.freeze([...canonicalEvidenceIds]),
      latestEvidenceAtMs: latestEvidenceAtMs > 0 ? latestEvidenceAtMs : Date.now(),
    });
  };

  const flush = async (): Promise<StardewExperienceFlushOutcome> => {
    capturePendingSharedPremisesContext();
    const dayKey = dayKeyOf(activeDay);
    const rawContent = buildNeutralSummary();
    if (rawContent === null) {
      return makeFlushOutcome(false, lastFlushedDayKey === dayKey ? "duplicate" : "empty");
    }
    const content = boundEpisodeText(sanitizeMemoryProtocolText(rawContent, EPISODE_TEXT_BOUND));
    if (content.length === 0) return makeFlushOutcome(false, "empty");
    const signature = `${dayKey}::${content}`;
    if (flushedSignatures.has(signature)) return makeFlushOutcome(false, "duplicate");
    try {
      const outcome = await recorder({
        continuityId: options.continuityId,
        runtimeCwd: options.runtimeCwd,
        content,
        ...(options.sourceSessionId === undefined ? {} : { sourceSessionId: options.sourceSessionId }),
      });
      if (outcome.recorded) {
        rememberFlushedSignature(signature);
        lastFlushedDayKey = dayKey;
        resetDayCounters();
        return makeFlushOutcome(true, "recorded");
      }
      failureCount += 1;
      return makeFlushOutcome(false, "failed", "recorder_not_recorded");
    } catch (error) {
      failureCount += 1;
      const reason =
        error instanceof Error && error.message.trim().length > 0
          ? error.message.trim()
          : String(error).trim() || "recorder_failed";
      return makeFlushOutcome(false, "failed", reason);
    }
  };

  const observeWorldFact = async (fact: WorldFact, snapshot?: Snapshot | null): Promise<void> => {
    const kind = String(fact?.semanticKind ?? fact?.kind ?? "");
    const nextDay = readDayHeader(snapshot, activeDay);
    if (kind === "day_started" && activeDay !== null && nextDay !== null && dayKeyOf(nextDay) !== dayKeyOf(activeDay)) {
      capturePendingSharedPremisesContext();
      await flush();
      activeDay = nextDay;
      recordSnapshotNouns(snapshot);
      recordSnapshotLivedFacts(snapshot);
      mergeRecentDayRecord(activeDay, snapshot);
      return;
    }
    activeDay = nextDay;
    recordSnapshotNouns(snapshot);
    recordSnapshotLivedFacts(snapshot);
    mergeRecentDayRecord(activeDay, snapshot);
    if (typeof fact?.eventId === "string" && fact.eventId.trim().length > 0) {
      recordEvidence(
        `world_fact:${fact.eventId.trim()}`,
        typeof fact.occurredAtMs === "number" ? fact.occurredAtMs : Date.now(),
      );
    }
    if (kind === "night_ended_pass_out") {
      notableEvents.add(zh ? "熬太晚在野外晕倒" : "passed out late outdoors");
      addLived(livedObstacles, zh ? "熬太晚在野外晕倒" : "passed out late outdoors", 6);
    }
    if (kind === "npc_dialogue_presented") {
      const payload = fact?.payload && typeof fact.payload === "object" ? fact.payload : {};
      const speaker = observedPersonName((payload as { speaker?: unknown }).speaker);
      addLived(livedNpcNames, speaker, 6);
      addLived(livedNonFarmLabels, zh ? "与村民打交道" : "interacted with villagers", 6);
    }
    if (kind === "execution_stalled") {
      const payload = fact?.payload && typeof fact.payload === "object" ? fact.payload : {};
      const actionId = safeActionToken(String((payload as { actionId?: unknown }).actionId ?? ""));
      const nonFarm = actionId === null ? undefined : NON_FARM_ACTIVITY_BY_ID[actionId];
      const farmPhrase = actionId === null ? undefined : ACTION_PHRASE_BY_ID[actionId];
      const actionLabel = zh
        ? (nonFarm?.zh ?? farmPhrase?.zh ?? actionId ?? "其它动作")
        : (nonFarm?.en ?? farmPhrase?.en ?? actionId ?? "another action");
      const reason = safeReasonToken((payload as { reason?: unknown }).reason);
      addLived(
        livedObstacles,
        zh
          ? `动作卡住：${actionLabel}${reason ? `（${reason}）` : ""}`
          : `action stalled: ${actionLabel}${reason ? ` (${reason})` : ""}`,
        6,
      );
    }
  };

  const formatLivedExperienceForReflection = (): string | null => {
    const parts: string[] = [];
    if (livedSucceededReceipts > 0 || livedObstacleReceipts > 0) {
      parts.push(
        zh
          ? `实况回执：成功 ${String(livedSucceededReceipts)} 次，受阻 ${String(livedObstacleReceipts)} 次`
          : `Lived receipts: ${String(livedSucceededReceipts)} succeeded, ${String(livedObstacleReceipts)} blocked`,
      );
    }
    if (livedVisitedPlaces.size > 0) {
      parts.push(
        zh
          ? `去过地点：${[...livedVisitedPlaces].join("、")}`
          : `Visited places: ${[...livedVisitedPlaces].join(", ")}`,
      );
    }
    if (livedNoticings.size > 0) {
      parts.push(zh ? `具体见闻：${[...livedNoticings].join("、")}` : `Noticed: ${[...livedNoticings].join(", ")}`);
    }
    if (livedNonFarmLabels.size > 0 || livedNpcNames.size > 0) {
      const bits = [...livedNonFarmLabels];
      if (livedNpcNames.size > 0) {
        bits.push(
          zh ? `接触的村民：${[...livedNpcNames].join("、")}` : `villagers met: ${[...livedNpcNames].join(", ")}`,
        );
      }
      parts.push(zh ? `非农场活动：${bits.join("、")}` : `Off-farm activity: ${bits.join(", ")}`);
    }
    const placeFacts: string[] = [];
    if (livedMailClaimed > 0 || livedMailboxPendingMax > 0) {
      const bits: string[] = [];
      if (livedMailboxPendingMax > 0) {
        bits.push(
          zh
            ? `邮箱待取邮件 ${String(livedMailboxPendingMax)} 封`
            : `${String(livedMailboxPendingMax)} letters waiting in the mailbox`,
        );
      }
      if (livedMailClaimed > 0) {
        bits.push(zh ? `已收取邮件 ${String(livedMailClaimed)} 封` : `${String(livedMailClaimed)} mail collected`);
      }
      placeFacts.push(`${zh ? "邮件：" : "Mail: "}${bits.join(zh ? "，" : ", ")}`);
    }
    if (livedOpenShopNames.size > 0 || livedShopPurchases > 0) {
      const bits: string[] = [];
      if (livedOpenShopNames.size > 0) {
        bits.push(
          zh ? `可见商店 ${[...livedOpenShopNames].join("、")}` : `visible shops ${[...livedOpenShopNames].join(", ")}`,
        );
      }
      if (livedShopPurchases > 0) {
        bits.push(zh ? `购物 ${String(livedShopPurchases)} 次` : `${String(livedShopPurchases)} purchases`);
      }
      placeFacts.push(`${zh ? "商店：" : "Shops: "}${bits.join(zh ? "，" : ", ")}`);
    }
    if (livedDeepestMineLevel !== null || livedMineVisits > 0) {
      const bits: string[] = [];
      if (livedDeepestMineLevel !== null) {
        bits.push(
          zh
            ? `最深到达第 ${String(livedDeepestMineLevel)} 层`
            : `deepest floor reached ${String(livedDeepestMineLevel)}`,
        );
      }
      if (livedMineVisits > 0) {
        bits.push(zh ? `下矿 ${String(livedMineVisits)} 次` : `${String(livedMineVisits)} mine visits`);
      }
      placeFacts.push(`${zh ? "矿洞：" : "Mine: "}${bits.join(zh ? "，" : ", ")}`);
    }
    if (placeFacts.length > 0) parts.push(placeFacts.join(zh ? "；" : "; "));
    if (livedObstacles.size > 0) {
      parts.push(zh ? `受阻记录：${[...livedObstacles].join("、")}` : `Obstacles: ${[...livedObstacles].join(", ")}`);
    }
    if (recentDayRecords.length > 0) {
      parts.push(
        summarizeRecentRhythm({
          days: recentDayRecords.map((row) => ({
            year: row.year,
            seasonIndex: row.seasonIndex,
            dayOfMonth: row.dayOfMonth,
            visitedLocations: [...row.visitedLocations],
          })),
          historyMeasured: true,
          ...(options.locale === undefined ? {} : { locale: options.locale }),
        }),
      );
    }
    return parts.length > 0 ? parts.join(zh ? "；" : "; ") : null;
  };

  const syncSharedPremisesForDayBoundary = async (
    input: Readonly<{ saveId: string; totalDays: number | null; store?: SharedPremisesStore }>,
  ): Promise<boolean> => {
    if (typeof input.saveId !== "string" || input.saveId.trim().length === 0) return false;
    if (input.totalDays === null || !Number.isSafeInteger(input.totalDays) || input.totalDays < 1) return false;
    capturePendingSharedPremisesContext();
    const ctx = pendingSharedPremisesContext;
    if (ctx === null || ctx.evidenceIds.length === 0) return false;
    if (activityLabels.size > 0 || notableEvents.size > 0) resetDayCounters();
    const premisesText = buildLivedInPremisesText(ctx.activities, ctx.notables, zh);
    const store = input.store ?? new SharedPremisesStore(sharedPremisesStorePath(options.runtimeCwd));
    await store.applyHistorianUpdate(input.saveId, {
      premisesText,
      canonicalEvidenceIds: ctx.evidenceIds,
      latestEvidenceAtMs: ctx.latestEvidenceAtMs,
      writtenAtTotalDays: Math.max(1, input.totalDays - 1),
    });
    if (pendingSharedPremisesContext === ctx) pendingSharedPremisesContext = null;
    return true;
  };

  return Object.freeze({
    observeProgramNodes,
    observeActionOutcome,
    observeWorldFact,
    flush,
    syncSharedPremisesForDayBoundary,
    formatLivedExperienceForReflection,
  });
}

export interface MaterializerExperienceBridge {
  attachFactSource: (onFact: (listener: (fact: WorldFact) => void) => () => void) => () => void;
  onSettledProgramNodes: (
    nodes: readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[],
  ) => void;
  wrapReceiptBinder: <
    T extends Readonly<{
      actionId: string;
      state: string;
      reasonCode?: string;
      executionId?: string;
      evidence?: unknown;
    }>,
  >(
    inner: ((receipt: T) => void) | undefined,
  ) => (receipt: T) => void;
  wrapHostFactAcceptor: <P>(
    inner: (fact: WorldFact, producedBy: P) => void,
  ) => (fact: WorldFact, producedBy: P) => void;
  syncSharedPremisesForDayBoundary: (totalDays: number | null) => Promise<void>;
  formatLivedExperienceForReflection: () => string | null;
  flushAndDispose: () => Promise<void>;
}

/**
 * Connects `createStardewExperienceSummaryTracker` to a Game runtime without inflating control-flow nesting inside the materializer.
 */
export function createMaterializerExperienceBridge(
  args: Readonly<{
    continuityId: string;
    runtimeCwd: string;
    saveId?: string;
    sourceSessionId: string;
    locale: string | undefined;
    readSnapshot: () => Snapshot | null;
    settledDigestKind: string;
  }>,
): MaterializerExperienceBridge {
  const tracker = createStardewExperienceSummaryTracker({
    continuityId: args.continuityId,
    runtimeCwd: args.runtimeCwd,
    sourceSessionId: args.sourceSessionId,
    ...(args.locale === undefined ? {} : { locale: args.locale }),
  });
  let unsubscribe: (() => void) | undefined;
  const bridge: MaterializerExperienceBridge = Object.freeze<MaterializerExperienceBridge>({
    attachFactSource: (onFact) => {
      unsubscribe?.();
      unsubscribe = onFact((fact) => {
        void tracker.observeWorldFact(fact, args.readSnapshot());
      });
      return () => {
        unsubscribe?.();
        unsubscribe = undefined;
      };
    },
    onSettledProgramNodes: (nodes) => {
      tracker.observeProgramNodes(nodes, args.readSnapshot());
    },
    wrapReceiptBinder: (inner) => (receipt) => {
      tracker.observeActionOutcome(
        receipt.actionId,
        receipt.state,
        receipt.reasonCode,
        args.readSnapshot(),
        receipt.executionId,
        receipt.evidence,
      );
      inner?.(receipt);
    },
    wrapHostFactAcceptor: (inner) => (fact, producedBy) => {
      if (fact.semanticKind === args.settledDigestKind) {
        const nodes = Array.isArray(fact.payload?.nodes)
          ? (fact.payload.nodes as readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[])
          : [];
        tracker.observeProgramNodes(nodes, args.readSnapshot());
      } else {
        void tracker.observeWorldFact(fact, args.readSnapshot());
      }
      inner(fact, producedBy);
    },
    syncSharedPremisesForDayBoundary: async (totalDays) => {
      if (typeof args.saveId !== "string" || args.saveId.trim().length === 0) return;
      await tracker.syncSharedPremisesForDayBoundary({ saveId: args.saveId, totalDays }).catch(() => false);
    },
    formatLivedExperienceForReflection: () => tracker.formatLivedExperienceForReflection(),
    flushAndDispose: async () => {
      unsubscribe?.();
      unsubscribe = undefined;
      await tracker.flush();
    },
  });
  return bridge;
}

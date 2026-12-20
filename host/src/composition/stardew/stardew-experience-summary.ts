import { recordGameBuddyInteractionEpisode } from "@cortexkit/pi-magic-context/memory";
import type { WorldFact } from "../../event-pump.js";
import type { Snapshot } from "../../games/stardew/bridge/protocol.js";
import { SEASON_NAMES_EN } from "../../game-world-vocabulary.js";
import { SharedPremisesStore, sharedPremisesStorePath } from "../../shared-premises-store.js";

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
  flush: () => Promise<boolean>;
  syncSharedPremisesForDayBoundary: (
    input: Readonly<{ saveId: string; totalDays: number | null; store?: SharedPremisesStore }>,
  ) => Promise<boolean>;
}>;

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
    actions: ["cut_weeds", "cut_grass", "break_rock", "remove_placed_item", "break_resource_clump", "chop_tree"],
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
    actions: ["enter_mine", "use_mine_ladder"],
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

function boundedConcreteName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/gu, " ").trim();
  if (trimmed.length === 0 || trimmed.length > 32) return null;
  if (/[()={};|,\n\r\t]/u.test(trimmed)) return null;
  if (/^[A-Za-z0-9_]+$/u.test(trimmed)) return null;
  return trimmed;
}

function concretePlaceName(value: unknown): string | null {
  const name = boundedConcreteName(value);
  return name !== null && !/[A-Za-z]/u.test(name) ? name : null;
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
    if (!snapshot) return;
    const rawLocation = typeof snapshot.location === "string" ? snapshot.location : "";
    if (rawLocation.length > 0 && rawLocation !== "Farm" && rawLocation !== "FarmHouse") {
      const display = zh
        ? (LOCATION_LABELS_ZH[rawLocation] ??
          concretePlaceName(snapshot.locationDisplayName) ??
          concretePlaceName(rawLocation))
        : (boundedConcreteName(snapshot.locationDisplayName) ??
          (rawLocation.length <= 32 && !/^[A-Za-z_]+$/u.test(rawLocation) ? rawLocation : null));
      if (display !== null && display !== undefined) addBounded(visitedPlaces, display);
    }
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
    if (reasonCode === "clear_step_blocked") {
      notableEvents.add(zh ? "途中被杂草路障挡过路" : "ran into a path blocker");
      recordEvidence(executionId ? `receipt:${executionId}` : `action:${actionId}`);
    }
    if (!SUCCEEDED_STATES.has(state)) return;
    recordEvidence(executionId ? `receipt:${executionId}` : `action:${actionId}`);
    recordReceiptNouns(actionId, evidence, snapshot);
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

  const flush = async (): Promise<boolean> => {
    capturePendingSharedPremisesContext();
    const content = buildNeutralSummary();
    if (content === null) return false;
    const signature = `${dayKeyOf(activeDay)}::${content}`;
    if (flushedSignatures.has(signature)) return false;
    try {
      const outcome = await recorder({
        continuityId: options.continuityId,
        runtimeCwd: options.runtimeCwd,
        content,
        ...(options.sourceSessionId === undefined ? {} : { sourceSessionId: options.sourceSessionId }),
      });
      if (outcome.recorded) {
        flushedSignatures.add(signature);
        resetDayCounters();
      }
      return outcome.recorded;
    } catch {
      return false;
    }
  };

  const observeWorldFact = async (fact: WorldFact, snapshot?: Snapshot | null): Promise<void> => {
    const kind = String(fact?.semanticKind ?? fact?.kind ?? "");
    const nextDay = readDayHeader(snapshot, activeDay);
    if (kind === "day_started" && activeDay !== null && nextDay !== null && dayKeyOf(nextDay) !== dayKeyOf(activeDay)) {
      capturePendingSharedPremisesContext();
      await flush();
      activeDay = nextDay;
      return;
    }
    activeDay = nextDay;
    if (typeof fact?.eventId === "string" && fact.eventId.trim().length > 0) {
      recordEvidence(
        `world_fact:${fact.eventId.trim()}`,
        typeof fact.occurredAtMs === "number" ? fact.occurredAtMs : Date.now(),
      );
    }
    if (kind === "night_ended_pass_out") {
      notableEvents.add(zh ? "熬太晚在野外晕倒" : "passed out late outdoors");
    }
  };

  const syncSharedPremisesForDayBoundary = async (
    input: Readonly<{ saveId: string; totalDays: number | null; store?: SharedPremisesStore }>,
  ): Promise<boolean> => {
    if (typeof input.saveId !== "string" || input.saveId.trim().length === 0) return false;
    if (input.totalDays === null || !Number.isSafeInteger(input.totalDays) || input.totalDays < 1) return false;
    capturePendingSharedPremisesContext();
    const ctx = pendingSharedPremisesContext;
    if (ctx === null || ctx.evidenceIds.length === 0) return false;
    pendingSharedPremisesContext = null;
    if (activityLabels.size > 0 || notableEvents.size > 0) resetDayCounters();
    const premisesText = buildLivedInPremisesText(ctx.activities, ctx.notables, zh);
    const store = input.store ?? new SharedPremisesStore(sharedPremisesStorePath(options.runtimeCwd));
    await store.applyHistorianUpdate(input.saveId, {
      premisesText,
      canonicalEvidenceIds: ctx.evidenceIds,
      latestEvidenceAtMs: ctx.latestEvidenceAtMs,
      writtenAtTotalDays: Math.max(1, input.totalDays - 1),
    });
    return true;
  };

  return Object.freeze({
    observeProgramNodes,
    observeActionOutcome,
    observeWorldFact,
    flush,
    syncSharedPremisesForDayBoundary,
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
    flushAndDispose: async () => {
      unsubscribe?.();
      unsubscribe = undefined;
      await tracker.flush();
    },
  });
  return bridge;
}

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
  ) => void;
  observeWorldFact: (fact: WorldFact, snapshot?: Snapshot | null) => Promise<void>;
  flush: () => Promise<StardewExperienceFlushOutcome>;
  syncSharedPremisesForDayBoundary: (
    input: Readonly<{ saveId: string; totalDays: number | null; store?: SharedPremisesStore }>,
  ) => Promise<boolean>;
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
      baseLine = `这阵子常在农场一块${mappedWork.join("、")}，忙完也不急着赶工，顺道就在椅凳旁歇着唠几句。`;
    } else if (mappedWork.length > 0) {
      baseLine = `这阵子常搭手${mappedWork.join("、")}，各管一摊也不用多废话，心里都有数。`;
    } else if (restedTogether) {
      baseLine = "这阵子常一块在椅凳旁歇脚透气，不忙着赶活时就这么松弛待着。";
    } else {
      baseLine = "这两天在农场各自忙活，搭手和歇气的节奏渐渐摸顺了。";
    }
    const notableLine = notables.length > 0 ? `前头碰上${notables[0]}，往后各自留点余地别硬赶。` : "";
    return `${baseLine}${notableLine}`;
  }
  const workText = workActivities.join(", ");
  const baseLine =
    workText.length > 0 && restedTogether
      ? `Lately we've been ${workText} side by side, then taking a breather on the seats without rushing.`
      : workText.length > 0
        ? `Lately we've fallen into an easy rhythm ${workText} without needing to micromanage each other.`
        : restedTogether
          ? "Lately we've been taking quiet breaks together on the seats whenever the farm slows down."
          : "Over the last couple of days on the farm, we've got a good read on each other's pace.";
  const notableLine = notables.length > 0 ? ` After ${notables[0]}, we take things steady without rushing.` : "";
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

  const recordEvidence = (id: string, atMs = Date.now()): void => {
    const trimmed = id.trim();
    if (trimmed.length === 0 || /\s/u.test(trimmed)) return;
    if (canonicalEvidenceIds.size < 16) canonicalEvidenceIds.add(trimmed);
    latestEvidenceAtMs = Math.max(latestEvidenceAtMs, atMs);
  };

  const resetDayCounters = (): void => {
    activityLabels.clear();
    notableEvents.clear();
    canonicalEvidenceIds.clear();
    latestEvidenceAtMs = 0;
  };

  const observeActionOutcome = (
    actionId: string,
    state: string,
    reasonCode?: string,
    snapshot?: Snapshot | null,
    executionId?: string,
  ): void => {
    activeDay = readDayHeader(snapshot, activeDay);
    if (reasonCode === "clear_step_blocked") {
      notableEvents.add(zh ? "途中被杂草路障挡过路" : "ran into a path blocker");
      recordEvidence(executionId ? `receipt:${executionId}` : `action:${actionId}`);
    }
    if (!SUCCEEDED_STATES.has(state)) return;
    recordEvidence(executionId ? `receipt:${executionId}` : `action:${actionId}`);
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
    return zh
      ? `游戏第${String(activeDay.year)}年${season}第${String(activeDay.dayOfMonth)}天（${weather}）：${parts.join("、")}。`
      : `Game Year ${String(activeDay.year)} ${season} ${String(activeDay.dayOfMonth)} (${weather}): ${parts.join(", ")}.`;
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
  });
}

export interface MaterializerExperienceBridge {
  attachFactSource: (onFact: (listener: (fact: WorldFact) => void) => () => void) => () => void;
  onSettledProgramNodes: (
    nodes: readonly Readonly<{ actionId?: string; state?: string; reasonCode?: string }>[],
  ) => void;
  wrapReceiptBinder: <
    T extends Readonly<{ actionId: string; state: string; reasonCode?: string; executionId?: string }>,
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

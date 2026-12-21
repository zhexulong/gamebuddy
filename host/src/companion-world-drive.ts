import {
  IDLE_INTENTION_SEMANTIC_KIND,
  PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
  type WorldFact,
} from "./event-pump-contracts.js";

export type WorldDriveDeltaKind =
  | "none"
  | "path_friction_cleared"
  | "exertion_resting"
  | "dusk_settling"
  | "rain_started"
  | "weather_clearing"
  | "new_location_entered"
  | "quiet_company"
  | "social_tension_easing"
  | "warm_company_growing";

export type WorldDriveTraitWeights = Readonly<{
  /** Scales company accumulation from shared presence (default 1, clamped [0.4, 1.8]). */
  sociability?: number;
  /** Scales physical exertion sensitivity (default 1, clamped [0.4, 1.8]). */
  diligence?: number;
  /** Scales weather/dusk/friction sensitivity (default 1, clamped [0.4, 1.8]). */
  sensitivity?: number;
}>;

export type WorldDriveProvenanceReason =
  | "blocker_encountered"
  | "physical_work_settled"
  | "stamina_low"
  | "rest_settled"
  | "shared_presence"
  | "dusk_transition"
  | "late_night_curfew"
  | "weather_rain"
  | "weather_clear"
  | "first_visit_location"
  | "social_reconciled"
  | "social_chat"
  | "day_reset";

export type WorldDriveReading = Readonly<{
  exertion: number;
  friction: number;
  company: number;
  socialFriction: number;
  warmth: number;
  pendingDelta: WorldDriveDeltaKind;
  recentCauses: readonly WorldDriveProvenanceReason[];
}>;

export type IdleDriveCueDecision = Readonly<{
  deltaKind: WorldDriveDeltaKind;
  hasInformationIncrement: boolean;
  cueTextZh: string;
}>;

/** Minimum interval before the same calm cue category may surface again without fresh friction/weather change. */
export const WORLD_DRIVE_REFRACTORY_MS = 3 * 60_000;
const HALF_LIFE_MS = 4 * 60_000;
const MAX_RECENT_CAUSES = 8;
const MAX_SEEN_LOCATIONS = 64;

const WORK_ACTIONS = new Set([
  "till_soil",
  "plant_seed",
  "water_crop",
  "harvest_crop",
  "chop_tree",
  "break_rock",
  "break_resource_clump",
  "cut_weeds",
  "cut_grass",
  "machine_load",
  "machine_collect_output",
]);

const CUE_PROSE_ZH: Readonly<Record<WorldDriveDeltaKind, string>> = Object.freeze({
  none: "四周跟刚才没什么新变化；没必要刻意搭话或找活干，保持安静歇着就好",
  path_friction_cleared: "刚才绕开或碰上了脚边小阻碍；觉得顺口就简短提半句，不说话也行",
  exertion_resting: "刚忙完手头活计有点沉，顺便找处椅凳歇口气，不必写成汇报",
  dusk_settling: "天色渐渐沉下来了；忙完这阵适合收心陪着待会儿，不想开口就保持安静",
  rain_started: "外头雨落下来了，顺眼留意一下就行；觉得自然再轻声搭半句",
  weather_clearing: "外头雨雾散开了、天色放晴，顺嘴带一句或继续忙都可以",
  new_location_entered: "头一次转到这处地方，顺眼打量一下周围，有话说再开口",
  quiet_company: "身旁这阵有人一块待着，按当下分寸顺其自然相处就好",
  social_tension_easing: "刚刚那点小别扭已经散得差不多了，按眼下松弛的分寸自然处着就行",
  warm_company_growing: "这阵一块待着挺暖和顺心的，不用端着，顺嘴搭句或继续忙都自然",
});

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function clampWeight(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return 1;
  return Math.max(0.4, Math.min(1.8, raw));
}

function applyExponentialDecay(value: number, elapsedMs: number, rateMultiplier = 1): number {
  if (elapsedMs <= 0 || value <= 0) return value;
  const factor = 0.5 ** ((elapsedMs * rateMultiplier) / HALF_LIFE_MS);
  const next = value * factor;
  return next < 0.01 ? 0 : next;
}

function strField(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function dispatchOutcomePayload(
  payload: Readonly<Record<string, unknown>>,
  observeOutcome: (actionId: string | undefined, state: string | undefined, reasonCode: string | undefined) => void,
): void {
  observeOutcome(strField(payload, "actionId"), strField(payload, "state"), strField(payload, "reasonCode"));
}

function observeProgramNodeList(
  rawNodes: unknown,
  observeOutcome: (actionId: string | undefined, state: string | undefined, reasonCode: string | undefined) => void,
): void {
  if (!Array.isArray(rawNodes)) return;
  for (const node of rawNodes) {
    if (typeof node !== "object" || node === null) continue;
    dispatchOutcomePayload(node as Readonly<Record<string, unknown>>, observeOutcome);
  }
}

function classifyWeatherTransition(
  lastWeather: string | undefined,
  weather: string,
):
  | Readonly<{ kind: "rain_started" | "weather_clearing"; cause: "weather_rain" | "weather_clear"; transition: string }>
  | undefined {
  if (lastWeather === undefined || weather === lastWeather) return undefined;
  const rainy = weather.includes("rain") || weather.includes("storm") || weather.includes("snow");
  const wasRainy = lastWeather.includes("rain") || lastWeather.includes("storm") || lastWeather.includes("snow");
  if (rainy && !wasRainy)
    return { kind: "rain_started", cause: "weather_rain", transition: `${lastWeather}->${weather}` };
  if (!rainy && wasRainy)
    return { kind: "weather_clearing", cause: "weather_clear", transition: `${lastWeather}->${weather}` };
  return undefined;
}

function observeLocationEntry(seenLocations: string[], rawLocation: unknown): boolean {
  const location = typeof rawLocation === "string" ? rawLocation.trim() : "";
  if (location.length === 0) return false;
  const known = seenLocations.includes(location);
  const isFirstVisit = seenLocations.length > 0 && !known && location !== "Farm" && location !== "FarmHouse";
  if (!known) {
    if (seenLocations.length >= MAX_SEEN_LOCATIONS) {
      const keep = seenLocations.slice(-(MAX_SEEN_LOCATIONS - 1));
      seenLocations.length = 0;
      seenLocations.push(...keep);
    }
    seenLocations.push(location);
  }
  return isFirstVisit;
}

export interface CompanionWorldDriveTracker {
  observeFact(fact: WorldFact, nowMs: number): void;
  consumeIdleCue(nowMs: number): IdleDriveCueDecision;
  consumeWeatherTransitionCue(): string | undefined;
  peekWeatherTransitionCue(): string | undefined;
  reading(nowMs: number): WorldDriveReading;
  reset(): void;
}

/**
 * Maintains bounded `[0, 1]` world-touched internal drives for a companion session and gates
 * idle micro-reactions on genuine world information increments (anti-KPI chatter).
 */
export function createCompanionWorldDriveTracker(weights: WorldDriveTraitWeights = {}): CompanionWorldDriveTracker {
  const sociability = clampWeight(weights.sociability);
  const diligence = clampWeight(weights.diligence);
  const sensitivity = clampWeight(weights.sensitivity);

  let exertion = 0;
  let friction = 0;
  let company = 0;
  let socialFriction = 0;
  let warmth = 0;
  let lastUpdatedAtMs: number | undefined;
  let lastCueAtMs: number | undefined;
  let lastCueKind: WorldDriveDeltaKind = "none";
  let lastDuskDayKey: string | undefined;
  let lastCurfewDayKey: string | undefined;
  let lastWeather: string | undefined;
  let pendingWeatherTransition: string | undefined;
  const seenLocations: string[] = [];
  let pendingDelta: WorldDriveDeltaKind = "none";
  const recentCauses: WorldDriveProvenanceReason[] = [];

  const pushCause = (cause: WorldDriveProvenanceReason): void => {
    if (recentCauses[recentCauses.length - 1] === cause) return;
    if (recentCauses.length >= MAX_RECENT_CAUSES) {
      const keep = recentCauses.slice(-(MAX_RECENT_CAUSES - 1));
      recentCauses.length = 0;
      recentCauses.push(...keep);
    }
    recentCauses.push(cause);
  };

  const decayTo = (nowMs: number): void => {
    if (lastUpdatedAtMs === undefined) {
      lastUpdatedAtMs = nowMs;
      return;
    }
    const elapsedMs = Math.max(0, nowMs - lastUpdatedAtMs);
    lastUpdatedAtMs = nowMs;
    if (elapsedMs === 0) return;
    exertion = applyExponentialDecay(exertion, elapsedMs, 1);
    friction = applyExponentialDecay(friction, elapsedMs, 1.6);
    company = applyExponentialDecay(company, elapsedMs, 0.75);
    socialFriction = applyExponentialDecay(socialFriction, elapsedMs, 1.4);
    warmth = applyExponentialDecay(warmth, elapsedMs, 0.7);
  };

  const applySocialWarmth = (deltaWarmth: number, recoveryFactor: number): void => {
    const prevTension = socialFriction;
    warmth = clampUnit(warmth + deltaWarmth * sociability);
    socialFriction = clampUnit(socialFriction * recoveryFactor);
    if (prevTension >= 0.25 && socialFriction < prevTension) {
      pushCause("social_reconciled");
      markPending("social_tension_easing");
    } else if (warmth >= 0.35) {
      markPending("warm_company_growing");
    }
  };

  const markPending = (candidate: Exclude<WorldDriveDeltaKind, "none">): void => {
    const priority: readonly WorldDriveDeltaKind[] = [
      "path_friction_cleared",
      "social_tension_easing",
      "rain_started",
      "weather_clearing",
      "new_location_entered",
      "dusk_settling",
      "exertion_resting",
      "warm_company_growing",
      "quiet_company",
      "none",
    ];
    if (priority.indexOf(candidate) < priority.indexOf(pendingDelta)) {
      pendingDelta = candidate;
    }
  };

  const observeSnapshotPayload = (payload: Readonly<Record<string, unknown>>): void => {
    const dayKey = `${String(typeof payload.year === "number" ? payload.year : 1)}-${String(
      typeof payload.seasonIndex === "number" ? payload.seasonIndex : 0,
    )}-${String(typeof payload.dayOfMonth === "number" ? payload.dayOfMonth : 0)}`;
    const timeOfDay = typeof payload.timeOfDay === "number" ? payload.timeOfDay : 0;
    if (timeOfDay >= 1800 && lastDuskDayKey !== dayKey) {
      lastDuskDayKey = dayKey;
      pushCause("dusk_transition");
      markPending("dusk_settling");
    }
    if (timeOfDay >= 2330 && lastCurfewDayKey !== dayKey) {
      lastCurfewDayKey = dayKey;
      exertion = clampUnit(Math.max(exertion, 0.65 * sensitivity));
      pushCause("late_night_curfew");
      markPending("exertion_resting");
    }

    const weather = typeof payload.weather === "string" ? payload.weather.trim().toLowerCase() : undefined;
    if (weather !== undefined && weather.length > 0) {
      const shift = classifyWeatherTransition(lastWeather, weather);
      if (shift !== undefined) {
        pushCause(shift.cause);
        markPending(shift.kind);
        pendingWeatherTransition = shift.transition;
      }
      lastWeather = weather;
    }

    if (observeLocationEntry(seenLocations, payload.location)) {
      pushCause("first_visit_location");
      markPending("new_location_entered");
    }

    const stamina = typeof payload.stamina === "number" ? payload.stamina : undefined;
    if (stamina !== undefined && stamina < 90) {
      exertion = clampUnit(Math.max(exertion, 0.55 * sensitivity));
      pushCause("stamina_low");
      markPending("exertion_resting");
    }
  };

  const observeOutcome = (
    actionId: string | undefined,
    state: string | undefined,
    reasonCode: string | undefined,
  ): void => {
    if (reasonCode === "clear_step_blocked") {
      friction = clampUnit(friction + 0.45 * sensitivity);
      socialFriction = clampUnit(socialFriction + 0.14 * sensitivity);
      pushCause("blocker_encountered");
      markPending("path_friction_cleared");
      return;
    }
    if (state === "rejected" || state === "failed") {
      socialFriction = clampUnit(socialFriction + 0.12 * sensitivity);
      return;
    }
    if (state !== "succeeded" || actionId === undefined) return;
    if (actionId === "sit_seat") {
      exertion = clampUnit(exertion * 0.55);
      friction = clampUnit(friction * 0.5);
      company = clampUnit(company + 0.2 * sociability);
      applySocialWarmth(0.24, 0.55);
      pushCause("rest_settled");
      return;
    }
    if (actionId === "accompany_player" || actionId === "hold_up_item" || actionId === "give_gift") {
      company = clampUnit(company + 0.25 * sociability);
      applySocialWarmth(0.28, 0.5);
      pushCause("shared_presence");
      if (actionId === "accompany_player") markPending("quiet_company");
      return;
    }
    if (WORK_ACTIONS.has(actionId)) {
      exertion = clampUnit(exertion + 0.14 * diligence);
      friction = clampUnit(friction * 0.85);
      pushCause("physical_work_settled");
      if (exertion >= 0.42) markPending("exertion_resting");
    }
  };

  const observeFact = (fact: WorldFact, nowMs: number): void => {
    decayTo(nowMs);
    if (fact.kind === "snapshot") {
      observeSnapshotPayload(fact.payload);
      return;
    }
    const semanticKind = typeof fact.semanticKind === "string" ? fact.semanticKind : "";
    if (semanticKind === "day_started") {
      exertion = 0;
      friction = 0;
      company = clampUnit(company * 0.4);
      socialFriction = clampUnit(socialFriction * 0.35);
      warmth = clampUnit(warmth * 0.6);
      const keepWeatherDelta =
        pendingWeatherTransition !== undefined &&
        (pendingDelta === "rain_started" || pendingDelta === "weather_clearing");
      if (!keepWeatherDelta) pendingDelta = "none";
      pushCause("day_reset");
      return;
    }
    if (semanticKind === PARTNER_PRESENCE_EDGE_SEMANTIC_KIND) {
      company = clampUnit(company + 0.3 * sociability);
      applySocialWarmth(0.18, 0.75);
      pushCause("shared_presence");
      markPending("quiet_company");
      return;
    }
    if (semanticKind === "multiplayer_chat") {
      company = clampUnit(company + 0.15 * sociability);
      applySocialWarmth(0.22, 0.55);
      pushCause("social_chat");
      return;
    }
    if (fact.kind === "execution_receipt") {
      dispatchOutcomePayload(fact.payload, observeOutcome);
      return;
    }
    if (semanticKind === "program_settled") {
      observeProgramNodeList(fact.payload.nodes, observeOutcome);
    }
  };

  const consumeIdleCue = (nowMs: number): IdleDriveCueDecision => {
    decayTo(nowMs);
    const candidate = pendingDelta;
    if (candidate === "none") {
      return Object.freeze({
        deltaKind: "none",
        hasInformationIncrement: false,
        cueTextZh: CUE_PROSE_ZH.none,
      });
    }
    const inRefractory =
      lastCueAtMs !== undefined && nowMs - lastCueAtMs < WORLD_DRIVE_REFRACTORY_MS && candidate === lastCueKind;
    if (inRefractory) {
      pendingDelta = "none";
      return Object.freeze({
        deltaKind: "none",
        hasInformationIncrement: false,
        cueTextZh: CUE_PROSE_ZH.none,
      });
    }
    pendingDelta = "none";
    lastCueAtMs = nowMs;
    lastCueKind = candidate;
    return Object.freeze({
      deltaKind: candidate,
      hasInformationIncrement: true,
      cueTextZh: CUE_PROSE_ZH[candidate],
    });
  };

  const reading = (nowMs: number): WorldDriveReading => {
    decayTo(nowMs);
    return Object.freeze({
      exertion,
      friction,
      company,
      socialFriction,
      warmth,
      pendingDelta,
      recentCauses: Object.freeze([...recentCauses]),
    });
  };

  const reset = (): void => {
    exertion = 0;
    friction = 0;
    company = 0;
    socialFriction = 0;
    warmth = 0;
    lastUpdatedAtMs = undefined;
    lastCueAtMs = undefined;
    lastCueKind = "none";
    lastDuskDayKey = undefined;
    lastWeather = undefined;
    pendingWeatherTransition = undefined;
    seenLocations.length = 0;
    pendingDelta = "none";
    recentCauses.length = 0;
  };

  return Object.freeze({
    observeFact,
    consumeIdleCue,
    consumeWeatherTransitionCue: () => {
      const cue = pendingWeatherTransition;
      pendingWeatherTransition = undefined;
      return cue;
    },
    peekWeatherTransitionCue: () => pendingWeatherTransition,
    reading,
    reset,
  });
}

/** @public */
export { IDLE_INTENTION_SEMANTIC_KIND };

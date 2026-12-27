import {
  HOST_MINTED_FACT_SOURCE,
  MEASURED_TURN_CADENCE_MS,
  PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
  PARTNER_PRESENCE_PING_SEMANTIC_KIND,
  type WorldFact,
} from "./event-pump-contracts.js";

export { PARTNER_PRESENCE_EDGE_SEMANTIC_KIND } from "./event-pump-contracts.js";

export function isPartnerPresencePingFact(fact: WorldFact): boolean {
  if (fact.kind === "world_fact" && fact.semanticKind === PARTNER_PRESENCE_PING_SEMANTIC_KIND) return true;
  return (
    fact.kind === "semantic_event" &&
    fact.payload.kind === "snapshot_changed" &&
    fact.payload.reasonCode === "partner_presence"
  );
}

import { EDGE_FIELD_GROUPS, type EdgeKind, type ObservationEdge } from "./observation-compressor.js";

/**
 * Brief settle delay after a partner outfits/exertion/social edge before opening a calm turn,
 * so multi-slot garment swaps across adjacent snapshots coalesce into one observation.
 *
 * policy-anchor: derived coalesce window (1.5 s) across adjacent ticks, shorter than a human pause
 */
export const PARTNER_PRESENCE_SETTLE_MS = 1_500;

/**
 * Late-evening social window cutoff (midnight 24:00) for noticing partner presence edges
 * when players hang out past the 22:00 task curfew.
 *
 * policy-anchor: partner presence reaction window ends at midnight curfew (2400), derived from Stardew late-evening social loop
 */
export const PARTNER_PRESENCE_LATEST_TIME = 2400;

/**
 * Minimum quiet gap between consecutive unprompted partner-presence wakes, anchored on
 * one measured turn duration (`MEASURED_TURN_CADENCE_MS`).
 */
export const PARTNER_PRESENCE_COOLDOWN_MS = MEASURED_TURN_CADENCE_MS;

export const PARTNER_PRESENCE_WAKE_KINDS: ReadonlySet<EdgeKind> = new Set([
  ...EDGE_FIELD_GROUPS.map((group) => group.kind),
  "held",
]);

/**
 * Decides whether a Track-C edge merits an unprompted presence check: rare outfit/exertion/witness shifts, plus
 * everyday co-living moments (stepping onto the companion's map or sitting down for a breather).
 */
export function isPartnerPresenceWakeEdge(edge: ObservationEdge, companionLocation?: string | undefined): boolean {
  if (PARTNER_PRESENCE_WAKE_KINDS.has(edge.kind)) return true;
  if (edge.kind === "appeared") return true;
  if (edge.kind === "location") {
    return (
      companionLocation !== undefined &&
      companionLocation.length > 0 &&
      edge.detail.startsWith(`->${companionLocation}(`)
    );
  }
  return edge.kind === "doing" && edge.detail.startsWith("sitting@");
}

export function companionLocationOf(payload: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const locationId = payload?.locationId;
  if (typeof locationId === "string" && locationId.length > 0) return locationId;
  const location = payload?.location;
  return typeof location === "string" && location.length > 0 ? location : undefined;
}

export const PARTNER_PRESENCE_DEFERRALS = Object.freeze({
  noReading: "no_reading",
  noEdge: "no_edge",
  actorBusy: "actor_busy",
  nightWindow: "night_window",
  playerWaiting: "player_waiting",
  bodyBusy: "body_busy",
  planRunning: "plan_running",
  factsPending: "facts_pending",
  cooldown: "cooldown",
} as const);

export type PartnerPresenceDeferral = (typeof PARTNER_PRESENCE_DEFERRALS)[keyof typeof PARTNER_PRESENCE_DEFERRALS];

export type PartnerPresenceWakeReading = Readonly<{
  edges: readonly ObservationEdge[];
  newestEdgeAtMs: number | undefined;
  dueInMs: number | undefined;
  deferred: PartnerPresenceDeferral | undefined;
  asked: number;
}>;

export type PartnerPresenceState = { asked: number; notBeforeMs: number };

const FARM_OR_INDOOR_RE = /^(?:Farm|FarmHouse|Cabin|Greenhouse)\b/u;

function isLowDropExertionEdge(edge: ObservationEdge): boolean {
  return edge.kind === "exertion" && (edge.to === "low" || edge.detail.endsWith("->low"));
}

function allowExertionEdge(
  edge: ObservationEdge,
  suppressLowExertion: boolean,
  companionLocation: string | undefined,
): boolean {
  if (edge.kind !== "exertion") return true;
  if (edge.to === "exhausted" || edge.detail.endsWith("->exhausted")) return true;
  if (!isLowDropExertionEdge(edge)) return false;
  if (suppressLowExertion) return false;
  return companionLocation === undefined || companionLocation.length === 0 || FARM_OR_INDOOR_RE.test(companionLocation);
}

export function computePartnerPresenceWakeReading(
  input: Readonly<{
    edges: readonly ObservationEdge[];
    nowMs: number;
    notBeforeMs: number;
    asked: number;
    calmDeferral: Exclude<PartnerPresenceDeferral, "no_edge" | "cooldown"> | undefined;
    companionLocation?: string | undefined;
    suppressLowExertion?: boolean | undefined;
  }>,
): PartnerPresenceWakeReading {
  const salientEdges = input.edges.filter(
    (edge) =>
      isPartnerPresenceWakeEdge(edge, input.companionLocation) &&
      allowExertionEdge(edge, input.suppressLowExertion === true, input.companionLocation),
  );
  if (salientEdges.length === 0) {
    return Object.freeze({
      edges: Object.freeze([]),
      newestEdgeAtMs: undefined,
      dueInMs: undefined,
      deferred: PARTNER_PRESENCE_DEFERRALS.noEdge,
      asked: input.asked,
    });
  }
  const newestEdgeAtMs = salientEdges.reduce((max, edge) => Math.max(max, edge.atMs), 0);
  if (input.calmDeferral !== undefined) {
    return Object.freeze({
      edges: Object.freeze(salientEdges),
      newestEdgeAtMs,
      dueInMs: undefined,
      deferred: input.calmDeferral,
      asked: input.asked,
    });
  }
  const settleDueAtMs = newestEdgeAtMs + PARTNER_PRESENCE_SETTLE_MS;
  const dueAtMs = Math.max(input.notBeforeMs, settleDueAtMs);
  const dueInMs = Math.max(0, dueAtMs - input.nowMs);
  const deferred = input.nowMs < input.notBeforeMs ? PARTNER_PRESENCE_DEFERRALS.cooldown : undefined;
  return Object.freeze({
    edges: Object.freeze(salientEdges),
    newestEdgeAtMs,
    dueInMs,
    deferred,
    asked: input.asked,
  });
}

export function takePartnerPresenceEdgeMetadata(
  reading: PartnerPresenceWakeReading,
): Readonly<{ hasLowExertion: boolean }> {
  return {
    hasLowExertion: reading.edges.some(isLowDropExertionEdge),
  };
}

export function deferredPresenceEdgeDelivery(
  hasPlayerInput: boolean,
  facts: readonly WorldFact[],
  calmDeferral: Exclude<PartnerPresenceDeferral, "no_edge" | "cooldown"> | undefined,
): Readonly<{ excludeEdgeKinds?: ReadonlySet<EdgeKind>; preserveKinds?: ReadonlySet<EdgeKind> }> | undefined {
  if (hasPlayerInput || calmDeferral === undefined) return undefined;
  if (facts.some((fact) => fact.semanticKind === PARTNER_PRESENCE_EDGE_SEMANTIC_KIND)) return undefined;
  return { excludeEdgeKinds: PARTNER_PRESENCE_WAKE_KINDS, preserveKinds: PARTNER_PRESENCE_WAKE_KINDS };
}

function edgeSalienceRank(kind: EdgeKind): number {
  if (kind === "outfit" || kind === "exertion" || kind === "social_witness" || kind === "held") return 0;
  if (kind === "emote") return 1;
  return 2;
}

export function takePartnerPresenceWakeFact(
  input: Readonly<{
    reading: PartnerPresenceWakeReading;
    state: PartnerPresenceState;
    timeOfDay: number;
    nowMs: number;
    revision: number;
    cooldownMs?: number | undefined;
  }>,
): WorldFact | undefined {
  if (input.reading.dueInMs !== 0 || input.reading.edges.length === 0) {
    return undefined;
  }
  const orderedEdges = [...input.reading.edges].sort(
    (left, right) => edgeSalienceRank(left.kind) - edgeSalienceRank(right.kind),
  );
  input.state.asked += 1;
  input.state.notBeforeMs = input.nowMs + (input.cooldownMs ?? PARTNER_PRESENCE_COOLDOWN_MS);
  const eventId = `${PARTNER_PRESENCE_EDGE_SEMANTIC_KIND}_${String(input.state.asked)}`;
  return Object.freeze({
    source: HOST_MINTED_FACT_SOURCE,
    kind: "world_fact" as const,
    eventId,
    sourceEventId: eventId,
    correlationId: eventId,
    revision: input.revision,
    occurredAtMs: input.nowMs,
    semanticKind: PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
    payload: Object.freeze({
      kind: PARTNER_PRESENCE_EDGE_SEMANTIC_KIND,
      timeOfDay: input.timeOfDay,
      edgeKinds: Object.freeze([...new Set(orderedEdges.map((edge) => edge.kind))]),
      actors: Object.freeze([...new Set(orderedEdges.map((edge) => edge.actor))]),
      edges: Object.freeze(orderedEdges.map((edge) => `${edge.actor} ${edge.detail}`)),
      asked: input.state.asked,
    }),
  });
}

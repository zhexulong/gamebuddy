import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";

/**
 * Procedural, zero-LLM spatiotemporal observation compressor (`ADR-0014` Host boundary).
 *
 * Compresses continuous Mod snapshots across three domain-agnostic tracks without inventing
 * social-intent heuristics:
 *   - Track A (`State-Key RLE`): merges contiguous unchanged `(location, doing, emote)` into bounded spans.
 *   - Track B (`Deadband + SQUISH β=4`): simplifies intermediate movement ticks via Synchronized Euclidean Distance.
 *   - Track C (`Turn-Carry Edge Queue`): buffers discrete edge jumps across `observation_moved` ticks until consumed by a
 *     real LLM turn.
 *
 * TRACK C IS TABLE-DRIVEN, because it now watches two kinds of fact. The five BASE edges (`appeared`, `departed`,
 * `location`, `emote`, `doing`, `held`) are transitions of the row's own precondition fields and are computed from the
 * field names the sentence prints. The four FIELD-GROUP edges watch the `edge_diff_only` members of `PLAYER_STATE_POLICY`
 * (`host/src/player-state-policy.ts`): `outfit` (four garment display names), `exertion` (`staminaBand`),
 * `social_witness` (`witnessedNpcEvents`) and `fishing_catch` (`caughtDisplayName`). They are declared in
 * `EDGE_FIELD_GROUPS` rather than in an `if` chain so that
 * `gates/product/check-observation-edge-contract.mjs` can hold the declaration against the policy in both directions - a
 * field classified `edge_diff_only` with no group here is a fact the compressor silently drops.
 *
 * FOUR INVARIANTS hold for every group, and the gate drives all four through this real module:
 *   1. FIRST SIGHT IS A BASELINE, NOT A DIFF. `prev === undefined` (the first time this player is in a snapshot) records
 *      the values and emits nothing: a companion entering a session must not announce 「你戴了草帽」 about a hat that was
 *      already on.
 *   2. THE SAME OBSERVATION IS THE SAME FRAME. A repeated revision, or a frame whose values did not move, emits nothing.
 *   3. ONLY A CROSSED BOUNDARY IS AN EDGE. A band that stays inside `normal` while stamina drifts is not a change; a value
 *      that reads `not_measured` on either side of the pair is not a change either, because a measurement gap is not a
 *      fact about the player.
 *   4. DELIVERY CLEARS THE QUEUE. `markTurnDelivered()` empties `pendingEdges`, so a consumed edge cannot be re-narrated on
 *      the next turn - the "喝奶茶了吗" repetition.
 *
 * COMPOSITE CHANGES ARE ONE EDGE. Changing hat, shirt and pants in one frame is one act (getting dressed), so the outfit
 * group emits ONE edge carrying all three changes: four garment rows must never consume four of the six edge slots.
 */

export const MAX_OBSERVATION_SPANS = 5;
export const MAX_OBSERVATION_EDGES = 6;
export const MAX_SQUISH_WAYPOINTS = 8;
export const MAX_CROSS_MAP_WAYPOINTS = 4;
export const MAX_SELF_WAYPOINTS = 3;
export const MAX_SEGMENTS_PER_ACTOR = 3;
export const DEADBAND_MANHATTAN_TILES = 2;
export const EDGE_TTL_MS = 180_000;
export const TRACE_WINDOW_MS = 120_000;
export const TRACE_GAP_MS = 30_000;
export const RECENCY_HALF_LIFE_MS = 30_000;
export const MAX_OBSERVATION_DIGEST_BYTES = 1000;

export type Waypoint = Readonly<{ x: number; y: number; atMs: number }>;

type TraceMode = "relative" | "cross_map" | "location_only";

type MutableSegment = {
  actor: string;
  mode: TraceMode;
  location: string;
  startMs: number;
  endMs: number;
  samples: number;
  closed: boolean;
  selfMovedTiles: number;
  lastSelfX: number | undefined;
  lastSelfY: number | undefined;
  anchorX: number;
  anchorY: number;
  waypoints: Waypoint[];
  selfWaypoints: Waypoint[];
};

type TraceFormatConfig = Readonly<{
  maxWaypoints: number;
  crossMapMaxWaypoints: number;
  recencyHalfLifeMs: number;
}>;

type TraceRenderProfile = Readonly<{
  activeWaypointCap: number;
  activeSelfCap: number;
  closedWaypointCap: number;
  closedSelfCap: number;
}>;

/**
 * The six edges the row's own precondition fields produce, unchanged from the first version of this module.
 *
 * `location`, `emote` and `doing` are `world_state_precondition` members: they are printed every turn anyway, and the edge
 * exists so a CHANGE survives to the turn that answers it. `appeared`/`departed` are the family's own two membership
 * events. They are named here, as a closed list, because a gate must be able to say what the base set is.
 */
export const BASE_EDGE_KINDS = Object.freeze(["appeared", "departed", "location", "emote", "doing", "held"] as const);
export const HELD_EDGE_MAX_TILES = 8;

/**
 * The `doing` values an edge may announce: the active tool uses and `sitting`.
 *
 * `fishing_caught` is deliberately left out - the `fishing_catch` field group carries the richer fish-name edge for that
 * same frame. `emoting` has its own edge, and `walking`/`idle`/`not_measured` are not moments a companion reacts to.
 */
const ACTIVE_DOING_EDGE_VALUES: ReadonlySet<string> = new Set([
  "fishing",
  "fishing_reeling",
  "watering",
  "hoeing",
  "chopping",
  "mining",
  "scything",
  "fighting",
  "shooting",
  "milking",
  "shearing",
  "panning",
  "using_wand",
  "using_tool",
  "sitting",
]);
/** The kind of one field-group edge, in the closed vocabulary the policy and the gates share. */
export type EdgeFieldGroupKind = "outfit" | "exertion" | "social_witness" | "fishing_catch";

export type EdgeKind = (typeof BASE_EDGE_KINDS)[number] | EdgeFieldGroupKind;

/** One member of a group: the wire field it reads and the short word the digest prints before the change. */
export type EdgeFieldReading = Readonly<{ field: string; label: string }>;

/**
 * One declared field group.
 *
 * `transition` reads one value per field and reports the pairs that CROSSED; `occurrence` reads a SET per field and reports
 * the members that are new. The two modes are the only shapes the four groups need, and stating which one a group is
 * keeps the emitter from guessing at a list.
 */
export type EdgeFieldGroup = Readonly<{
  kind: EdgeFieldGroupKind;
  mode: "transition" | "occurrence";
  fields: readonly EdgeFieldReading[];
}>;

/**
 * THE DECLARATION the policy is held against: every `edge_diff_only` member of `PLAYER_STATE_POLICY` appears in exactly one
 * group here, and every field named here is classified `edge_diff_only` there.
 *
 * The outfit group carries four fields because dressing is one act; the witness group carries one field whose VALUE is a
 * list, which is why its mode is `occurrence` rather than `transition`.
 */
export const EDGE_FIELD_GROUPS: readonly EdgeFieldGroup[] = Object.freeze([
  Object.freeze({
    kind: "outfit",
    mode: "transition",
    fields: Object.freeze([
      Object.freeze({ field: "hatDisplayName", label: "帽子" }),
      Object.freeze({ field: "shirtDisplayName", label: "上衣" }),
      Object.freeze({ field: "pantsDisplayName", label: "裤子" }),
      Object.freeze({ field: "bootsDisplayName", label: "靴子" }),
    ]),
  }),
  Object.freeze({
    kind: "exertion",
    mode: "transition",
    fields: Object.freeze([Object.freeze({ field: "staminaBand", label: "体力" })]),
  }),
  Object.freeze({
    kind: "social_witness",
    mode: "occurrence",
    fields: Object.freeze([Object.freeze({ field: "witnessedNpcEvents", label: "目击" })]),
  }),
  Object.freeze({
    kind: "fishing_catch",
    mode: "transition",
    fields: Object.freeze([Object.freeze({ field: "caughtDisplayName", label: "钓上" })]),
  }),
]);

const STAMINA_BAND_GLOSS: Readonly<Record<string, string>> = Object.freeze({
  normal: "充足(normal)",
  low: "偏低(low)",
  exhausted: "透支(exhausted)",
});

function formatTransitionFieldValue(field: string, value: string): string {
  if (field === "hatDisplayName" && value === "none") return "未戴";
  if (
    (field === "shirtDisplayName" || field === "pantsDisplayName" || field === "bootsDisplayName") &&
    value === "none"
  )
    return "未穿";
  if (field === "staminaBand") return STAMINA_BAND_GLOSS[value] ?? value;
  if (field === "caughtDisplayName" && value === "none") return "无";
  return value;
}

function buildTransitionGroupEdge(
  name: string,
  group: EdgeFieldGroup,
  prevValues: Readonly<Record<string, string | undefined>>,
  nextValues: Readonly<Record<string, string | undefined>>,
  nowMs: number,
): ObservationEdge | null {
  const changes: string[] = [];
  const postValues: string[] = [];
  let lastAfter: string | undefined;
  for (const reading of group.fields) {
    const before = prevValues[reading.field];
    const after = nextValues[reading.field];
    if (before === undefined || after === undefined || before === after) continue;
    if (reading.field === "caughtDisplayName" && after === MEASURED_ABSENCE) continue;
    lastAfter = after;
    if (after !== MEASURED_ABSENCE && after !== NOT_MEASURED && !postValues.includes(after)) {
      postValues.push(after);
    }
    changes.push(
      `${reading.label} ${formatTransitionFieldValue(reading.field, before)}->${formatTransitionFieldValue(reading.field, after)}`,
    );
  }
  if (changes.length === 0) return null;
  return {
    atMs: nowMs,
    actor: name,
    kind: group.kind,
    detail: changes.join(" · "),
    ...(changes.length === 1 && lastAfter !== undefined ? { to: lastAfter } : {}),
    ...(postValues.length > 0 ? { postValues: Object.freeze(postValues) } : {}),
  };
}

/** Every edge kind this module can emit: the base set plus the groups' own kinds. */
export const EDGE_KINDS: readonly EdgeKind[] = Object.freeze([
  ...BASE_EDGE_KINDS,
  ...EDGE_FIELD_GROUPS.map((group) => group.kind),
]);

export type ObservationEdge = Readonly<{
  atMs: number;
  actor: string;
  kind: EdgeKind;
  detail: string;
  /** Raw post-transition value for policy-driven wakes, decoupled from display formatting. */
  to?: string;
  /** Post-transition or occurred values for structured recall cues, decoupled from display formatting. */
  postValues?: readonly string[];
}>;

export interface ObservationCompressor {
  observeSnapshot(snapshot: Snapshot, nowMs?: number): void;
  markTurnDelivered(nowMs?: number, options?: Readonly<{ preserveKinds?: ReadonlySet<EdgeKind> }>): void;
  pendingEdges(
    nowMs?: number,
    options?: Readonly<{ excludeEdgeKinds?: ReadonlySet<EdgeKind> }>,
  ): readonly ObservationEdge[];
  formatDigest(nowMs?: number, options?: Readonly<{ excludeEdgeKinds?: ReadonlySet<EdgeKind> }>): string;
  readonly spanCount: number;
  readonly pendingEdgeCount: number;
}

type ActorSnapshotState = {
  location: string;
  x: number;
  y: number;
  doing: string;
  emote: string;
  heldDisplayName: string;
  seenAtMs: number;
  /** Each `edge_diff_only` field's normalised value, absent when the row did not measure it. */
  values: Readonly<Record<string, string | undefined>>;
  /** The social moments already reported for this actor, as `kind|npcName`. */
  events: readonly string[];
};

/** The row a snapshot carries, as the fields every track reads. */
type OtherFarmerRow = NonNullable<Snapshot["otherFarmers"]>[number];

/** Synchronized Euclidean Distance error of omitting `point` along linear `(prev -> next)`. */
function synchronizedEuclideanDistance(prev: Waypoint, point: Waypoint, next: Waypoint): number {
  const spanMs = next.atMs - prev.atMs;
  if (spanMs <= 0) return Math.hypot(point.x - prev.x, point.y - prev.y);
  const ratio = Math.max(0, Math.min(1, (point.atMs - prev.atMs) / spanMs));
  const interpX = prev.x + (next.x - prev.x) * ratio;
  const interpY = prev.y + (next.y - prev.y) * ratio;
  return Math.hypot(point.x - interpX, point.y - interpY);
}

/**
 * Online SQUISH simplification (fixed capacity `maxPoints`): keeps start/end anchors and evicts
 * interior waypoints with minimum Synchronized Euclidean Distance error. When `recencyHalfLifeMs`
 * is provided, older points are discounted so recent motion retains higher waypoint density.
 */
export function simplifyWaypointsSquish(
  points: readonly Waypoint[],
  maxPoints = MAX_SQUISH_WAYPOINTS,
  recencyHalfLifeMs?: number,
): Waypoint[] {
  const cap = Math.max(1, maxPoints);
  if (points.length <= cap) return [...points];
  if (cap === 1) return [points[points.length - 1]!];
  const buffer = [...points];
  const refMs = buffer[buffer.length - 1]!.atMs;
  while (buffer.length > cap) {
    let minError = Number.POSITIVE_INFINITY;
    let evictIndex = 1;
    for (let index = 1; index < buffer.length - 1; index += 1) {
      const point = buffer[index]!;
      const rawError = synchronizedEuclideanDistance(buffer[index - 1]!, point, buffer[index + 1]!);
      const weight =
        recencyHalfLifeMs !== undefined && recencyHalfLifeMs > 0
          ? 1 / (1 + Math.max(0, refMs - point.atMs) / recencyHalfLifeMs)
          : 1;
      const weightedError = rawError * weight;
      if (weightedError < minError) {
        minError = weightedError;
        evictIndex = index;
      }
    }
    buffer.splice(evictIndex, 1);
  }
  return buffer;
}

function manhattan(x1: number, y1: number, x2: number, y2: number): number {
  return Math.abs(x1 - x2) + Math.abs(y1 - y2);
}

function formatAgeShort(deltaMs: number): string {
  const sec = Math.max(0, Math.round(deltaMs / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.round(min / 60);
  return `${hr}h`;
}

function boundUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffix = "…";
  const limit = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let acc = "";
  for (const ch of text) {
    if (Buffer.byteLength(acc + ch, "utf8") > limit) break;
    acc += ch;
  }
  return acc.trimEnd() + suffix;
}

function formatSigned(value: number): string {
  return value >= 0 ? `+${String(value)}` : String(value);
}

function hasSelfMovement(segment: MutableSegment): boolean {
  if (segment.selfMovedTiles <= 0 || segment.selfWaypoints.length === 0) return false;
  const first = segment.selfWaypoints[0]!;
  return segment.selfWaypoints.some((point) => point.x !== first.x || point.y !== first.y);
}

function formatTrace(segment: MutableSegment, waypointCap: number, selfCap: number, config: TraceFormatConfig): string {
  const modeCap = segment.mode === "cross_map" ? config.crossMapMaxWaypoints : config.maxWaypoints;
  const effectiveCap = Math.max(1, Math.min(waypointCap, modeCap));
  const dur = formatAgeShort(segment.endMs - segment.startMs);
  const frameTag = `共${String(segment.samples)}帧`;
  if (segment.mode === "location_only" || segment.waypoints.length === 0) {
    return `${segment.actor}@${segment.location} ${dur} · ${frameTag}`;
  }
  const pts = simplifyWaypointsSquish(segment.waypoints, effectiveCap, config.recencyHalfLifeMs);
  const formatPoint = (pt: Waypoint): string =>
    segment.mode === "relative" ? `(${formatSigned(pt.x)},${formatSigned(pt.y)})` : `(${String(pt.x)},${String(pt.y)})`;
  let path: string;
  if (pts.length === 1) {
    path = `${formatPoint(pts[0]!)} ${dur}`;
  } else if (segment.mode === "relative") {
    const originMs = segment.startMs;
    path = pts.map((pt) => `${formatPoint(pt)}@${formatAgeShort(pt.atMs - originMs)}`).join("→");
  } else {
    path = `${pts.map((pt) => formatPoint(pt)).join("→")} ${dur}`;
  }
  const prefix = segment.mode === "relative" ? "相对" : "";
  let selfTag = "";
  if (segment.mode === "relative" && selfCap > 0 && hasSelfMovement(segment)) {
    const selfPts = simplifyWaypointsSquish(
      segment.selfWaypoints,
      Math.max(1, Math.min(selfCap, MAX_SELF_WAYPOINTS)),
      config.recencyHalfLifeMs,
    );
    if (selfPts.length >= 2) {
      selfTag = ` · 你${selfPts.map((pt) => `(${String(pt.x)},${String(pt.y)})`).join("→")}`;
    }
  }
  return `${segment.actor}@${segment.location} ${prefix}${path}${selfTag} · ${frameTag}`;
}

/** The wire's word for "the engine answered, and the answer is that there is nothing there". */
const MEASURED_ABSENCE = "none";
/** The wire's word for "nobody asked the engine", i.e. a measurement gap rather than a value. */
const NOT_MEASURED = "not_measured";

/**
 * One row field as the edge queue sees it: a value, or `undefined` when the row did not measure it.
 *
 * `not_measured` is deliberately `undefined` here: a body whose stamina the engine would not answer has no band, and a
 * gap that later becomes `normal` is not a crossing from one state to another.
 */
function normalisedFieldValue(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (value.length === 0 || value === NOT_MEASURED) return undefined;
  return value;
}

/** One row's social moments as `kind|npcName`, the pair that makes one gift one edge. */
function observedEvents(row: OtherFarmerRow): string[] {
  const events = Array.isArray(row.witnessedNpcEvents) ? row.witnessedNpcEvents : [];
  const keys: string[] = [];
  for (const event of events) {
    const kind = typeof event?.kind === "string" ? event.kind : "";
    const npcName = typeof event?.npcName === "string" ? event.npcName : "";
    if (kind.length === 0 || npcName.length === 0) continue;
    keys.push(`${kind}|${npcName}`);
  }
  return keys;
}

function otherFarmersSignature(rows: readonly OtherFarmerRow[]): string {
  if (rows.length === 0) return "";
  return rows
    .map((row) =>
      [
        row.name.trim(),
        row.location,
        String(row.x),
        String(row.y),
        row.doing,
        row.emote ?? "none",
        row.heldDisplayName ?? "none",
        ...EDGE_FIELD_GROUPS.flatMap((group) =>
          group.mode === "transition"
            ? group.fields.map((f) => String((row as Record<string, unknown>)[f.field] ?? ""))
            : [observedEvents(row).join(",")],
        ),
      ].join("|"),
    )
    .join(";");
}

function readCompanionTile(snapshot: Snapshot): Readonly<{ x: number; y: number }> | undefined {
  return snapshot.tile !== null &&
    typeof snapshot.tile === "object" &&
    typeof snapshot.tile.x === "number" &&
    typeof snapshot.tile.y === "number"
    ? { x: snapshot.tile.x, y: snapshot.tile.y }
    : undefined;
}

export function isSameGameLocation(rowLocation: string, companionLocation: string | undefined): boolean {
  return companionLocation !== undefined && rowLocation === companionLocation;
}

function resolveTraceInput(
  row: OtherFarmerRow,
  companionLocation: string | undefined,
  companionTile: Readonly<{ x: number; y: number }> | undefined,
): Readonly<{
  mode: TraceMode;
  coordX: number;
  coordY: number;
  selfTile: Readonly<{ x: number; y: number }> | undefined;
}> {
  const hasCoords = Number.isFinite(row.x) && Number.isFinite(row.y);
  if (!hasCoords) return { mode: "location_only", coordX: 0, coordY: 0, selfTile: undefined };
  if (isSameGameLocation(row.location, companionLocation) && companionTile !== undefined) {
    return {
      mode: "relative",
      coordX: row.x - companionTile.x,
      coordY: row.y - companionTile.y,
      selfTile: companionTile,
    };
  }
  return { mode: "cross_map", coordX: row.x, coordY: row.y, selfTile: undefined };
}

function uniqueDescendingCaps(values: readonly number[], max: number, min: number): number[] {
  const out: number[] = [];
  for (const cap of values) {
    const bounded = Math.max(min, Math.min(cap, max));
    if (!out.includes(bounded)) out.push(bounded);
  }
  return out;
}

function fitDigestWithinBudget(
  edgeLine: string,
  liveSegments: readonly MutableSegment[],
  maxWaypoints: number,
  maxSelfWaypoints: number,
  maxDigestBytes: number,
  traceFormatConfig: TraceFormatConfig,
): string {
  const composeWith = (segmentList: readonly MutableSegment[], profile: TraceRenderProfile): string => {
    const parts: string[] = [];
    if (edgeLine.length > 0) parts.push(edgeLine);
    if (segmentList.length > 0) {
      parts.push(
        `spans: ${segmentList
          .map((segment) =>
            formatTrace(
              segment,
              segment.closed ? profile.closedWaypointCap : profile.activeWaypointCap,
              segment.closed ? profile.closedSelfCap : profile.activeSelfCap,
              traceFormatConfig,
            ),
          )
          .join(" | ")}`,
      );
    }
    return parts.join("; ");
  };
  const fits = (text: string): boolean => Buffer.byteLength(text, "utf8") <= maxDigestBytes;
  const profiles: TraceRenderProfile[] = [
    {
      activeWaypointCap: maxWaypoints,
      activeSelfCap: maxSelfWaypoints,
      closedWaypointCap: maxWaypoints,
      closedSelfCap: maxSelfWaypoints,
    },
    ...[4, 2, 1].map((closedWaypointCap) => ({
      activeWaypointCap: maxWaypoints,
      activeSelfCap: maxSelfWaypoints,
      closedWaypointCap,
      closedSelfCap: 0,
    })),
  ];
  for (const activeWaypointCap of uniqueDescendingCaps([maxWaypoints, 6, 4, 2, 1], maxWaypoints, 1)) {
    for (const activeSelfCap of uniqueDescendingCaps([maxSelfWaypoints, 2, 0], maxSelfWaypoints, 0)) {
      profiles.push({ activeWaypointCap, activeSelfCap, closedWaypointCap: 1, closedSelfCap: 0 });
    }
  }
  for (const profile of profiles) {
    const candidate = composeWith(liveSegments, profile);
    if (fits(candidate)) return candidate;
  }
  const minimalProfile: TraceRenderProfile = {
    activeWaypointCap: 1,
    activeSelfCap: 0,
    closedWaypointCap: 1,
    closedSelfCap: 0,
  };
  let remaining = [...liveSegments];
  while (remaining.some((segment) => segment.closed)) {
    const oldestClosedIndex = remaining.findIndex((segment) => segment.closed);
    remaining = [...remaining.slice(0, oldestClosedIndex), ...remaining.slice(oldestClosedIndex + 1)];
    const candidate = composeWith(remaining, minimalProfile);
    if (fits(candidate)) return candidate;
  }
  return boundUtf8(composeWith(remaining, minimalProfile), maxDigestBytes);
}

export function createObservationCompressor(
  options: Readonly<{
    maxSpans?: number;
    maxEdges?: number;
    edgeTtlMs?: number;
    deadbandTiles?: number;
    maxWaypoints?: number;
    crossMapMaxWaypoints?: number;
    maxSelfWaypoints?: number;
    maxSegmentsPerActor?: number;
    traceWindowMs?: number;
    traceGapMs?: number;
    recencyHalfLifeMs?: number;
    maxDigestBytes?: number;
  }> = {},
): ObservationCompressor {
  const maxSpans = options.maxSpans ?? MAX_OBSERVATION_SPANS;
  const maxEdges = options.maxEdges ?? MAX_OBSERVATION_EDGES;
  const edgeTtlMs = options.edgeTtlMs ?? EDGE_TTL_MS;
  const deadbandTiles = options.deadbandTiles ?? DEADBAND_MANHATTAN_TILES;
  const maxWaypoints = options.maxWaypoints ?? MAX_SQUISH_WAYPOINTS;
  const crossMapMaxWaypoints = options.crossMapMaxWaypoints ?? MAX_CROSS_MAP_WAYPOINTS;
  const maxSelfWaypoints = options.maxSelfWaypoints ?? MAX_SELF_WAYPOINTS;
  const maxSegmentsPerActor = options.maxSegmentsPerActor ?? MAX_SEGMENTS_PER_ACTOR;
  const traceWindowMs = options.traceWindowMs ?? TRACE_WINDOW_MS;
  const traceGapMs = options.traceGapMs ?? TRACE_GAP_MS;
  const recencyHalfLifeMs = options.recencyHalfLifeMs ?? RECENCY_HALF_LIFE_MS;
  const maxDigestBytes = options.maxDigestBytes ?? MAX_OBSERVATION_DIGEST_BYTES;
  const traceFormatConfig: TraceFormatConfig = { maxWaypoints, crossMapMaxWaypoints, recencyHalfLifeMs };

  const segments: MutableSegment[] = [];
  const activeSegmentByActor = new Map<string, MutableSegment>();
  const lastByActor = new Map<string, ActorSnapshotState>();
  const pendingEdges: ObservationEdge[] = [];
  let lastRevision = -1;
  let lastRowsSignature: string | undefined;
  let observationSamples = 0;

  const pushEdge = (edge: ObservationEdge, nowMs: number): void => {
    const cutoff = nowMs - edgeTtlMs;
    while (pendingEdges.length > 0 && pendingEdges[0]!.atMs < cutoff) pendingEdges.shift();
    if (edge.kind === "held" || edge.kind === "doing" || edge.kind === "fishing_catch") {
      for (;;) {
        const idx = pendingEdges.findIndex(
          (candidate) => candidate.kind === edge.kind && candidate.actor === edge.actor,
        );
        if (idx < 0) break;
        pendingEdges.splice(idx, 1);
      }
    }
    pendingEdges.push(edge);
    while (pendingEdges.length > maxEdges) pendingEdges.shift();
  };

  const pruneExpiredSegments = (nowMs: number): void => {
    for (let index = segments.length - 1; index >= 0; index -= 1) {
      const segment = segments[index]!;
      if (nowMs - segment.endMs <= traceWindowMs) continue;
      segments.splice(index, 1);
      if (activeSegmentByActor.get(segment.actor) === segment) activeSegmentByActor.delete(segment.actor);
    }
  };

  const removeSegment = (segment: MutableSegment): void => {
    const index = segments.indexOf(segment);
    if (index < 0) return;
    segments.splice(index, 1);
    if (activeSegmentByActor.get(segment.actor) === segment) activeSegmentByActor.delete(segment.actor);
  };

  const evictOldestClosedSegment = (actor?: string): boolean => {
    const index = segments.findIndex((segment) => segment.closed && (actor === undefined || segment.actor === actor));
    if (index < 0) return false;
    const removed = segments[index]!;
    segments.splice(index, 1);
    if (activeSegmentByActor.get(removed.actor) === removed) activeSegmentByActor.delete(removed.actor);
    return true;
  };

  const enforceSegmentBounds = (actor: string): void => {
    const countActorSegments = (): number =>
      segments.reduce((count, segment) => count + (segment.actor === actor ? 1 : 0), 0);
    while (countActorSegments() > maxSegmentsPerActor) {
      if (evictOldestClosedSegment(actor)) continue;
      const oldestActorSegment = segments.find((segment) => segment.actor === actor);
      if (oldestActorSegment === undefined) break;
      removeSegment(oldestActorSegment);
    }
    while (segments.length > maxSpans) {
      if (evictOldestClosedSegment()) continue;
      const oldestSegment = segments[0];
      if (oldestSegment === undefined) break;
      removeSegment(oldestSegment);
    }
  };

  const updateSelfTrack = (
    segment: MutableSegment,
    selfTile: Readonly<{ x: number; y: number }>,
    nowMs: number,
  ): void => {
    if (segment.lastSelfX !== undefined && segment.lastSelfY !== undefined) {
      segment.selfMovedTiles += manhattan(selfTile.x, selfTile.y, segment.lastSelfX, segment.lastSelfY);
    }
    segment.lastSelfX = selfTile.x;
    segment.lastSelfY = selfTile.y;
    if (segment.mode !== "relative") return;
    const cutoff = nowMs - traceWindowMs;
    const pruned = segment.selfWaypoints.filter((point) => point.atMs >= cutoff);
    const existing = pruned.length > 0 ? pruned : segment.selfWaypoints.slice(-1);
    const last = existing[existing.length - 1];
    if (last === undefined) {
      segment.selfWaypoints = [{ x: selfTile.x, y: selfTile.y, atMs: nowMs }];
      return;
    }
    if (last.x === selfTile.x && last.y === selfTile.y) {
      if (existing.length > 1) existing[existing.length - 1] = { x: last.x, y: last.y, atMs: nowMs };
      segment.selfWaypoints = existing;
      return;
    }
    if (existing.length <= 1 || manhattan(selfTile.x, selfTile.y, last.x, last.y) > deadbandTiles) {
      segment.selfWaypoints = simplifyWaypointsSquish(
        [...existing, { x: selfTile.x, y: selfTile.y, atMs: nowMs }],
        maxSelfWaypoints,
        recencyHalfLifeMs,
      );
      return;
    }
    existing[existing.length - 1] = { x: selfTile.x, y: selfTile.y, atMs: nowMs };
    segment.selfWaypoints = existing;
  };

  const stateOf = (row: OtherFarmerRow, nowMs: number): ActorSnapshotState => {
    const values: Record<string, string | undefined> = {};
    for (const group of EDGE_FIELD_GROUPS)
      for (const reading of group.fields)
        values[reading.field] = normalisedFieldValue((row as Record<string, unknown>)[reading.field]);
    return {
      location: row.location,
      x: row.x,
      y: row.y,
      doing: row.doing,
      emote: row.emote ?? "none",
      heldDisplayName: row.heldDisplayName ?? "none",
      seenAtMs: nowMs,
      values,
      events: observedEvents(row),
    };
  };

  const emitActorEdgeTransitions = (
    name: string,
    row: OtherFarmerRow,
    emote: string,
    prev: ActorSnapshotState | undefined,
    nowMs: number,
    companionLocation: string | undefined,
    companionTile: Readonly<{ x: number; y: number }> | undefined,
  ): void => {
    if (prev === undefined) {
      if (observationSamples > 1) {
        pushEdge({ atMs: nowMs, actor: name, kind: "appeared", detail: `@${row.location}(${row.x},${row.y})` }, nowMs);
      }
      if (emote !== MEASURED_ABSENCE && emote !== NOT_MEASURED) {
        pushEdge({ atMs: nowMs, actor: name, kind: "emote", detail: `emote:${emote}@(${row.x},${row.y})` }, nowMs);
      }
      return;
    }
    if (prev.location !== row.location) {
      pushEdge({ atMs: nowMs, actor: name, kind: "location", detail: `->${row.location}(${row.x},${row.y})` }, nowMs);
    }
    const nextHeld = row.heldDisplayName ?? MEASURED_ABSENCE;
    const sameMapAndNear =
      prev.location === row.location &&
      (companionLocation === undefined || isSameGameLocation(row.location, companionLocation)) &&
      (companionTile === undefined || manhattan(companionTile.x, companionTile.y, row.x, row.y) <= HELD_EDGE_MAX_TILES);
    if (
      sameMapAndNear &&
      nextHeld !== MEASURED_ABSENCE &&
      nextHeld !== NOT_MEASURED &&
      prev.heldDisplayName !== nextHeld
    ) {
      pushEdge(
        {
          atMs: nowMs,
          actor: name,
          kind: "held",
          detail: `拿起 ${nextHeld}`,
          postValues: Object.freeze([nextHeld]),
        },
        nowMs,
      );
    }
    if (emote !== MEASURED_ABSENCE && emote !== NOT_MEASURED && (prev.emote !== emote || prev.doing !== "emoting")) {
      pushEdge({ atMs: nowMs, actor: name, kind: "emote", detail: `emote:${emote}@(${row.x},${row.y})` }, nowMs);
      return;
    }
    if (
      prev.doing !== row.doing &&
      prev.doing !== NOT_MEASURED &&
      row.doing !== NOT_MEASURED &&
      prev.location === row.location &&
      ACTIVE_DOING_EDGE_VALUES.has(row.doing)
    ) {
      pushEdge({ atMs: nowMs, actor: name, kind: "doing", detail: `${row.doing}@(${row.x},${row.y})` }, nowMs);
    }
  };

  /**
   * The three field groups, over one actor's two readings.
   *
   * A FIRST READING IS A BASELINE. `prev === undefined` means this player was not in the previous snapshot, and every value
   * in it is something the companion has never seen change - so nothing is emitted, and the state is stored for the next
   * frame to compare against.
   */
  const emitFieldGroupEdges = (
    name: string,
    next: ActorSnapshotState,
    prev: ActorSnapshotState | undefined,
    nowMs: number,
  ): void => {
    if (prev === undefined) return;
    for (const group of EDGE_FIELD_GROUPS) {
      if (group.mode === "transition") {
        const edge = buildTransitionGroupEdge(name, group, prev.values, next.values, nowMs);
        if (edge !== null) pushEdge(edge, nowMs);
        continue;
      }
      const known = new Set(prev.events);
      for (const event of next.events) {
        if (known.has(event)) continue;
        const separator = event.indexOf("|");
        const kind = event.slice(0, separator);
        const npcName = event.slice(separator + 1);
        pushEdge(
          {
            atMs: nowMs,
            actor: name,
            kind: group.kind,
            detail: `${group.fields[0]?.label ?? group.kind} ${kind}->${npcName}`,
            postValues: Object.freeze([npcName]),
          },
          nowMs,
        );
      }
    }
  };

  const advanceActorSegment = (
    name: string,
    row: OtherFarmerRow,
    mode: TraceMode,
    coordX: number,
    coordY: number,
    selfTile: Readonly<{ x: number; y: number }> | undefined,
    nowMs: number,
  ): void => {
    const currentSegment = activeSegmentByActor.get(name);
    const gapExceeded = currentSegment !== undefined && nowMs - currentSegment.endMs > traceGapMs;
    const contextChanged =
      currentSegment === undefined ||
      currentSegment.location !== row.location ||
      currentSegment.mode !== mode ||
      gapExceeded;
    if (contextChanged) {
      if (currentSegment !== undefined) currentSegment.closed = true;
      const fresh: MutableSegment = {
        actor: name,
        mode,
        location: row.location,
        startMs: nowMs,
        endMs: nowMs,
        samples: 1,
        closed: false,
        selfMovedTiles: 0,
        lastSelfX: selfTile?.x,
        lastSelfY: selfTile?.y,
        anchorX: coordX,
        anchorY: coordY,
        waypoints: mode === "location_only" ? [] : [{ x: coordX, y: coordY, atMs: nowMs }],
        selfWaypoints:
          mode === "relative" && selfTile !== undefined ? [{ x: selfTile.x, y: selfTile.y, atMs: nowMs }] : [],
      };
      activeSegmentByActor.set(name, fresh);
      segments.push(fresh);
      enforceSegmentBounds(name);
      return;
    }
    currentSegment.endMs = nowMs;
    currentSegment.samples += 1;
    if (mode === "relative" && selfTile !== undefined) updateSelfTrack(currentSegment, selfTile, nowMs);
    if (mode === "location_only") return;

    const cutoff = nowMs - traceWindowMs;
    const previousWaypointCount = currentSegment.waypoints.length;
    const filtered = currentSegment.waypoints.filter((pt) => pt.atMs >= cutoff);
    const modeCap = mode === "cross_map" ? crossMapMaxWaypoints : maxWaypoints;
    if (filtered.length === 0) {
      currentSegment.anchorX = coordX;
      currentSegment.anchorY = coordY;
      currentSegment.startMs = nowMs;
      currentSegment.waypoints = [{ x: coordX, y: coordY, atMs: nowMs }];
      return;
    }
    currentSegment.waypoints = filtered;
    if (filtered.length < previousWaypointCount && filtered[0]!.atMs > currentSegment.startMs) {
      currentSegment.startMs = filtered[0]!.atMs;
    }
    if (manhattan(coordX, coordY, currentSegment.anchorX, currentSegment.anchorY) > deadbandTiles) {
      currentSegment.anchorX = coordX;
      currentSegment.anchorY = coordY;
      currentSegment.waypoints = simplifyWaypointsSquish(
        [...currentSegment.waypoints, { x: coordX, y: coordY, atMs: nowMs }],
        modeCap,
        recencyHalfLifeMs,
      );
      return;
    }
    const lastIdx = currentSegment.waypoints.length - 1;
    const anchor = currentSegment.waypoints[lastIdx]!;
    if (lastIdx === 0) return;
    currentSegment.waypoints[lastIdx] = { x: anchor.x, y: anchor.y, atMs: nowMs };
  };

  const pruneDepartedActors = (seenNow: ReadonlySet<string>, nowMs: number): void => {
    for (const [name, prev] of [...lastByActor.entries()]) {
      if (seenNow.has(name)) continue;
      pushEdge({ atMs: nowMs, actor: name, kind: "departed", detail: `left ${prev.location}` }, nowMs);
      lastByActor.delete(name);
      activeSegmentByActor.delete(name);
      for (let index = segments.length - 1; index >= 0; index -= 1) {
        if (segments[index]!.actor === name) segments.splice(index, 1);
      }
    }
  };

  return {
    get spanCount(): number {
      return segments.length;
    },
    get pendingEdgeCount(): number {
      return pendingEdges.length;
    },
    observeSnapshot(snapshot: Snapshot, nowMs: number = Date.now()): void {
      if (snapshot === null || typeof snapshot !== "object") return;
      pruneExpiredSegments(nowMs);
      const revision = typeof snapshot.revision === "number" ? snapshot.revision : undefined;
      if (revision !== undefined && revision < lastRevision) return;
      const rows = snapshot.otherFarmers;
      if (rows === undefined) return;
      const rowsSignature = otherFarmersSignature(rows);
      if (revision !== undefined && revision === lastRevision && rowsSignature === lastRowsSignature) return;
      if (revision !== undefined) lastRevision = revision;
      lastRowsSignature = rowsSignature;
      observationSamples += 1;

      const companionLocation =
        snapshot.locationId ?? (typeof snapshot.location === "string" ? snapshot.location : undefined);
      const companionTile = readCompanionTile(snapshot);
      const seenNow = new Set<string>();
      for (const row of rows) {
        const name = row.name.trim() || "Partner";
        seenNow.add(name);
        const prev = lastByActor.get(name);
        const next = stateOf(row, nowMs);
        emitActorEdgeTransitions(name, row, row.emote ?? "none", prev, nowMs, companionLocation, companionTile);
        emitFieldGroupEdges(name, next, prev, nowMs);
        lastByActor.set(name, next);
        const trace = resolveTraceInput(row, companionLocation, companionTile);
        advanceActorSegment(name, row, trace.mode, trace.coordX, trace.coordY, trace.selfTile, nowMs);
      }
      pruneDepartedActors(seenNow, nowMs);
    },

    markTurnDelivered(nowMs: number = Date.now(), options?: Readonly<{ preserveKinds?: ReadonlySet<EdgeKind> }>): void {
      const preserveKinds = options?.preserveKinds;
      if (preserveKinds === undefined || preserveKinds.size === 0) {
        pendingEdges.length = 0;
        return;
      }
      const cutoff = nowMs - edgeTtlMs;
      const retained = pendingEdges.filter((edge) => edge.atMs >= cutoff && preserveKinds.has(edge.kind));
      pendingEdges.length = 0;
      for (const edge of retained.slice(-maxEdges)) pendingEdges.push(edge);
    },

    pendingEdges(
      nowMs: number = Date.now(),
      options?: Readonly<{ excludeEdgeKinds?: ReadonlySet<EdgeKind> }>,
    ): readonly ObservationEdge[] {
      const cutoff = nowMs - edgeTtlMs;
      while (pendingEdges.length > 0 && pendingEdges[0]!.atMs < cutoff) pendingEdges.shift();
      const excludeKinds = options?.excludeEdgeKinds;
      if (excludeKinds === undefined || excludeKinds.size === 0) return Object.freeze([...pendingEdges]);
      return Object.freeze(pendingEdges.filter((edge) => !excludeKinds.has(edge.kind)));
    },

    formatDigest(nowMs: number = Date.now(), options?: Readonly<{ excludeEdgeKinds?: ReadonlySet<EdgeKind> }>): string {
      const cutoff = nowMs - edgeTtlMs;
      while (pendingEdges.length > 0 && pendingEdges[0]!.atMs < cutoff) pendingEdges.shift();
      pruneExpiredSegments(nowMs);
      const excludeKinds = options?.excludeEdgeKinds;
      const visibleEdges =
        excludeKinds === undefined || excludeKinds.size === 0
          ? pendingEdges
          : pendingEdges.filter((edge) => !excludeKinds.has(edge.kind));

      const liveSegments = [...segments];
      const hasMultiFrameHistory =
        visibleEdges.length > 0 || liveSegments.length > 1 || liveSegments.some((segment) => segment.samples > 1);
      if (!hasMultiFrameHistory) return "";

      const edgeLine =
        visibleEdges.length > 0
          ? `edges: ${visibleEdges.map((edge) => `-${formatAgeShort(nowMs - edge.atMs)} ${edge.actor} ${edge.detail}`).join("; ")}`
          : "";
      if (edgeLine.length === 0 && liveSegments.length === 0) return "";
      return fitDigestWithinBudget(
        edgeLine,
        liveSegments,
        maxWaypoints,
        maxSelfWaypoints,
        maxDigestBytes,
        traceFormatConfig,
      );
    },
  };
}

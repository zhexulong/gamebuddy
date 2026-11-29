import type { Snapshot } from "./protocol.js";

/**
 * Procedural, zero-LLM spatiotemporal observation compressor (`ADR-0014` Host boundary).
 *
 * Compresses continuous Mod snapshots across three domain-agnostic tracks without inventing
 * social-intent heuristics:
 *   - Track A (`State-Key RLE`): merges contiguous unchanged `(location, doing, emote)` into bounded spans.
 *   - Track B (`Deadband + SQUISH β=4`): simplifies intermediate movement ticks via Synchronized Euclidean Distance.
 *   - Track C (`Turn-Carry Edge Queue`): buffers discrete edge jumps (`location`, `emote`, `doing`, `appeared`, `departed`)
 *     across `observation_moved` ticks until consumed by a real LLM turn.
 */

export const MAX_OBSERVATION_SPANS = 5;
export const MAX_OBSERVATION_EDGES = 6;
export const MAX_SQUISH_WAYPOINTS = 4;
export const DEADBAND_MANHATTAN_TILES = 2;
export const EDGE_TTL_MS = 180_000;
export const MAX_OBSERVATION_DIGEST_BYTES = 450;

export type Waypoint = Readonly<{ x: number; y: number; atMs: number }>;

type MutableSpan = {
  actor: string;
  key: string;
  location: string;
  doing: string;
  emote: string;
  startMs: number;
  endMs: number;
  samples: number;
  anchorX: number;
  anchorY: number;
  lastX: number;
  lastY: number;
  waypoints: Waypoint[];
};

export type EdgeKind = "appeared" | "departed" | "location" | "emote" | "doing";

export type ObservationEdge = Readonly<{
  atMs: number;
  actor: string;
  kind: EdgeKind;
  detail: string;
}>;

export interface ObservationCompressor {
  observeSnapshot(snapshot: Snapshot, nowMs?: number): void;
  markTurnDelivered(nowMs?: number): void;
  formatDigest(nowMs?: number): string;
  readonly spanCount: number;
  readonly pendingEdgeCount: number;
}

type ActorSnapshotState = {
  location: string;
  x: number;
  y: number;
  doing: string;
  emote: string;
  seenAtMs: number;
};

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
 * interior waypoints with minimum Synchronized Euclidean Distance interpolation error.
 */
export function simplifyWaypointsSquish(points: readonly Waypoint[], maxPoints = MAX_SQUISH_WAYPOINTS): Waypoint[] {
  const cap = Math.max(2, maxPoints);
  if (points.length <= cap) return [...points];
  const buffer = [...points];
  while (buffer.length > cap) {
    let minError = Number.POSITIVE_INFINITY;
    let evictIndex = 1;
    for (let index = 1; index < buffer.length - 1; index += 1) {
      const error = synchronizedEuclideanDistance(buffer[index - 1]!, buffer[index]!, buffer[index + 1]!);
      if (error < minError) {
        minError = error;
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

function actorKey(row: Readonly<{ location: string; doing: string; emote?: string }>): string {
  return `${row.location}|${row.doing}|${row.emote ?? "none"}`;
}

export function createObservationCompressor(
  options: Readonly<{
    maxSpans?: number;
    maxEdges?: number;
    edgeTtlMs?: number;
    deadbandTiles?: number;
    maxWaypoints?: number;
    maxDigestBytes?: number;
  }> = {},
): ObservationCompressor {
  const maxSpans = options.maxSpans ?? MAX_OBSERVATION_SPANS;
  const maxEdges = options.maxEdges ?? MAX_OBSERVATION_EDGES;
  const edgeTtlMs = options.edgeTtlMs ?? EDGE_TTL_MS;
  const deadbandTiles = options.deadbandTiles ?? DEADBAND_MANHATTAN_TILES;
  const maxWaypoints = options.maxWaypoints ?? MAX_SQUISH_WAYPOINTS;
  const maxDigestBytes = options.maxDigestBytes ?? MAX_OBSERVATION_DIGEST_BYTES;

  const spans: MutableSpan[] = [];
  const activeSpanByActor = new Map<string, MutableSpan>();
  const lastByActor = new Map<string, ActorSnapshotState>();
  const pendingEdges: ObservationEdge[] = [];
  let lastRevision = -1;
  let observationSamples = 0;

  const pushEdge = (edge: ObservationEdge, nowMs: number): void => {
    const cutoff = nowMs - edgeTtlMs;
    while (pendingEdges.length > 0 && pendingEdges[0]!.atMs < cutoff) pendingEdges.shift();
    pendingEdges.push(edge);
    while (pendingEdges.length > maxEdges) pendingEdges.shift();
  };

  const pushSpan = (span: MutableSpan): void => {
    spans.push(span);
    while (spans.length > maxSpans) spans.shift();
  };

  const emitActorEdgeTransitions = (
    name: string,
    row: NonNullable<Snapshot["otherFarmers"]>[number],
    emote: string,
    prev: ActorSnapshotState | undefined,
    nowMs: number,
  ): void => {
    if (prev === undefined) {
      if (observationSamples > 1) {
        pushEdge({ atMs: nowMs, actor: name, kind: "appeared", detail: `@${row.location}(${row.x},${row.y})` }, nowMs);
      }
      if (emote !== "none" && emote !== "not_measured") {
        pushEdge({ atMs: nowMs, actor: name, kind: "emote", detail: `emote:${emote}@(${row.x},${row.y})` }, nowMs);
      }
      return;
    }
    if (prev.location !== row.location) {
      pushEdge({ atMs: nowMs, actor: name, kind: "location", detail: `->${row.location}(${row.x},${row.y})` }, nowMs);
    }
    if (emote !== "none" && emote !== "not_measured" && (prev.emote !== emote || prev.doing !== "emoting")) {
      pushEdge({ atMs: nowMs, actor: name, kind: "emote", detail: `emote:${emote}@(${row.x},${row.y})` }, nowMs);
      return;
    }
    if (
      prev.doing !== row.doing &&
      row.doing !== "not_measured" &&
      prev.location === row.location &&
      (row.doing === "using_tool" || row.doing === "sitting")
    ) {
      pushEdge({ atMs: nowMs, actor: name, kind: "doing", detail: `${row.doing}@(${row.x},${row.y})` }, nowMs);
    }
  };

  const advanceActorSpan = (
    name: string,
    row: NonNullable<Snapshot["otherFarmers"]>[number],
    emote: string,
    key: string,
    nowMs: number,
  ): void => {
    const currentSpan = activeSpanByActor.get(name);
    if (currentSpan === undefined || currentSpan.key !== key) {
      const fresh: MutableSpan = {
        actor: name,
        key,
        location: row.location,
        doing: row.doing,
        emote,
        startMs: nowMs,
        endMs: nowMs,
        samples: 1,
        anchorX: row.x,
        anchorY: row.y,
        lastX: row.x,
        lastY: row.y,
        waypoints: [{ x: row.x, y: row.y, atMs: nowMs }],
      };
      activeSpanByActor.set(name, fresh);
      pushSpan(fresh);
      return;
    }
    currentSpan.endMs = nowMs;
    currentSpan.samples += 1;
    currentSpan.lastX = row.x;
    currentSpan.lastY = row.y;
    if (manhattan(row.x, row.y, currentSpan.anchorX, currentSpan.anchorY) > deadbandTiles) {
      currentSpan.anchorX = row.x;
      currentSpan.anchorY = row.y;
      currentSpan.waypoints = simplifyWaypointsSquish(
        [...currentSpan.waypoints, { x: row.x, y: row.y, atMs: nowMs }],
        maxWaypoints,
      );
      return;
    }
    const lastIdx = currentSpan.waypoints.length - 1;
    if (lastIdx >= 0) {
      const anchor = currentSpan.waypoints[lastIdx]!;
      currentSpan.waypoints[lastIdx] = { x: anchor.x, y: anchor.y, atMs: nowMs };
    }
  };

  return {
    get spanCount(): number {
      return spans.length;
    },
    get pendingEdgeCount(): number {
      return pendingEdges.length;
    },
    observeSnapshot(snapshot: Snapshot, nowMs: number = Date.now()): void {
      if (snapshot === null || typeof snapshot !== "object") return;
      const revision = typeof snapshot.revision === "number" ? snapshot.revision : undefined;
      if (revision !== undefined && revision < lastRevision) return;
      // THE SAME REVISION IS THE SAME OBSERVATION, and re-reading it must not extend anything. `endMs` is printed as the
      // span's DURATION, so a poll that hands back the snapshot it already read would otherwise measure the poll rate:
      // a span observed every 10 s for a minute printed "1m" while nothing in the world had changed. Only a new revision
      // is a new sample; a label-only snapshot (no revision) keeps the old behaviour because nothing can be deduped there.
      if (revision !== undefined && revision === lastRevision) return;
      if (revision !== undefined) lastRevision = revision;

      const rows = snapshot.otherFarmers;
      if (rows === undefined) return;
      observationSamples += 1;

      const seenNow = new Set<string>();
      for (const row of rows) {
        const name = row.name.trim() || "Partner";
        seenNow.add(name);
        const emote = row.emote ?? "none";
        const key = actorKey({ location: row.location, doing: row.doing, emote });
        emitActorEdgeTransitions(name, row, emote, lastByActor.get(name), nowMs);
        lastByActor.set(name, {
          location: row.location,
          x: row.x,
          y: row.y,
          doing: row.doing,
          emote,
          seenAtMs: nowMs,
        });
        advanceActorSpan(name, row, emote, key, nowMs);
      }

      for (const [name, prev] of [...lastByActor.entries()]) {
        if (seenNow.has(name)) continue;
        pushEdge({ atMs: nowMs, actor: name, kind: "departed", detail: `left ${prev.location}` }, nowMs);
        lastByActor.delete(name);
        activeSpanByActor.delete(name);
      }
    },

    markTurnDelivered(): void {
      pendingEdges.length = 0;
    },

    formatDigest(nowMs: number = Date.now()): string {
      const cutoff = nowMs - edgeTtlMs;
      while (pendingEdges.length > 0 && pendingEdges[0]!.atMs < cutoff) pendingEdges.shift();

      const hasMultiFrameHistory =
        pendingEdges.length > 0 || spans.length > 1 || spans.some((span) => span.samples > 1);
      if (!hasMultiFrameHistory) return "";

      const lines: string[] = [];
      if (pendingEdges.length > 0) {
        const edgeText = pendingEdges
          .map((edge) => `-${formatAgeShort(nowMs - edge.atMs)} ${edge.actor} ${edge.detail}`)
          .join("; ");
        lines.push(`edges: ${edgeText}`);
      }
      if (spans.length > 0) {
        const spanText = spans
          .map((span) => {
            const path =
              span.waypoints.length <= 1
                ? `(${span.waypoints[0]!.x},${span.waypoints[0]!.y})`
                : span.waypoints.map((pt) => `(${pt.x},${pt.y})`).join("->");
            const action = span.emote !== "none" && span.emote !== "not_measured" ? `emote:${span.emote}` : span.doing;
            const dur = formatAgeShort(span.endMs - span.startMs);
            return `${span.actor}@${span.location}${path} ${action} ${dur}`;
          })
          .join(" | ");
        lines.push(`spans: ${spanText}`);
      }
      if (lines.length === 0) return "";
      return boundUtf8(lines.join("; "), maxDigestBytes);
    },
  };
}

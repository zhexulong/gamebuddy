import { Buffer } from "node:buffer";
import {
  hasExactKeys,
  hasOnlyKeys,
  isNonNegativeSafeInteger,
  isOpaqueId,
  isReasonCode,
  isRecord,
  isTileCoordinate,
} from "./protocol-target-facts.js";

/** World-fact JSON is bounded below the frame limit so conversion never accepts an unbounded raw blob. */
export const MAX_WORLD_FACT_PAYLOAD_JSON_BYTES = 8 * 1024;

export type BodyTraceCategory =
  | "execution_started"
  | "route_progress"
  | "execution_settled_succeeded"
  | "execution_settled_cancelled"
  | "execution_settled_failed"
  | "execution_invalidated"
  | "body_idle";

const WORLD_FACT_ALLOWED_KEYS = [
  "eventId",
  "sourceEventId",
  "kind",
  "observedTick",
  "gameTime",
  "revision",
  "deduplicationKey",
  "payload",
  "payloadJson",
] as const;

const WORLD_FACT_REQUIRED_KEYS = ["eventId", "sourceEventId", "kind", "observedTick", "revision"] as const;

const LOCAL_OBSERVATION_KEYS = [
  "location",
  "tileX",
  "tileY",
  "facing",
  "inGameTime",
  "playerNearby",
  "revision",
] as const;

const BODY_TRACE_KEYS = [
  "category",
  "executionId",
  "requestId",
  "tick",
  "revision",
  "origin",
  "location",
  "tile",
] as const;

export function isBodyTraceCategory(value: unknown): value is BodyTraceCategory {
  return (
    value === "execution_started" ||
    value === "route_progress" ||
    value === "execution_settled_succeeded" ||
    value === "execution_settled_cancelled" ||
    value === "execution_settled_failed" ||
    value === "execution_invalidated" ||
    value === "body_idle"
  );
}

/** Named clause fault for `ExecutionOrigin`, or `null` when valid. */
export function executionOriginFault(value: unknown): string | null {
  if (!isRecord(value)) return "not_an_object";
  if (value.kind === "programme") {
    if (!hasExactKeys(value, ["kind", "programId", "nodeId"])) return "programme_keys";
    if (!isOpaqueId(value.programId)) return "programId";
    if (!isOpaqueId(value.nodeId)) return "nodeId";
    return null;
  }
  if (value.kind === "standalone" || value.kind === "unattributed") {
    return hasExactKeys(value, ["kind"]) ? null : "keys";
  }
  return "kind";
}

export function validateExecutionOrigin(value: unknown): string | null {
  return executionOriginFault(value) === null ? null : "invalid_execution_origin";
}

/** Named clause fault for `LocalObservation`, or `null` when valid. */
export function localObservationFault(value: unknown): string | null {
  if (!isRecord(value)) return "not_an_object";
  if (!hasExactKeys(value, [...LOCAL_OBSERVATION_KEYS])) return "keys";
  if (typeof value.location !== "string" || value.location.length < 1 || value.location.length > 256) return "location";
  if (!Number.isSafeInteger(value.tileX)) return "tileX";
  if (!Number.isSafeInteger(value.tileY)) return "tileY";
  if (!Number.isSafeInteger(value.facing) || (value.facing as number) < 0 || (value.facing as number) > 3)
    return "facing";
  if (typeof value.inGameTime !== "string" || value.inGameTime.length > 64) return "inGameTime";
  if (typeof value.playerNearby !== "boolean") return "playerNearby";
  if (!isNonNegativeSafeInteger(value.revision)) return "revision";
  return null;
}

export function validateLocalObservation(value: unknown): string | null {
  return localObservationFault(value) === null ? null : "invalid_local_observation";
}

/** Named clause fault for `WorldFact`, or `null` when valid. */
export function worldFactFault(value: Record<string, unknown>): string | null {
  if (!hasOnlyKeys(value, [...WORLD_FACT_ALLOWED_KEYS])) return "unexpected_key";
  if (!WORLD_FACT_REQUIRED_KEYS.every((k) => k in value)) return "missing_required_keys";
  if (!isOpaqueId(value.eventId)) return "eventId";
  if (!isOpaqueId(value.sourceEventId)) return "sourceEventId";
  if (typeof value.kind !== "string" || value.kind.length === 0 || value.kind.length > 128 || !isReasonCode(value.kind))
    return "kind";
  if (!isNonNegativeSafeInteger(value.observedTick)) return "observedTick";
  if (!isNonNegativeSafeInteger(value.revision)) return "revision";
  if (
    value.gameTime !== undefined &&
    value.gameTime !== null &&
    (typeof value.gameTime !== "string" || value.gameTime.length === 0 || value.gameTime.length > 64)
  )
    return "gameTime";
  if (value.deduplicationKey !== undefined && !isOpaqueId(value.deduplicationKey)) return "deduplicationKey";
  const hasPayload = value.payload !== undefined && value.payload !== null;
  const hasPayloadJson = value.payloadJson !== undefined && value.payloadJson !== null;
  if (hasPayload === hasPayloadJson) return "payload_xor";
  if (hasPayload && !isRecord(value.payload)) return "payload_not_record";
  if (hasPayloadJson) {
    if (
      typeof value.payloadJson !== "string" ||
      Buffer.byteLength(value.payloadJson, "utf8") > MAX_WORLD_FACT_PAYLOAD_JSON_BYTES
    )
      return "payloadJson_bytes";
    try {
      if (!isRecord(JSON.parse(value.payloadJson))) return "payloadJson_not_record";
    } catch {
      return "payloadJson_parse";
    }
  }
  return null;
}

export function validateWorldFact(value: Record<string, unknown>): string | null {
  return worldFactFault(value) === null ? null : "invalid_world_fact";
}

/** Named clause fault for `PlayerControl`, or `null` when valid. */
export function playerControlFault(value: Record<string, unknown>): string | null {
  const isPlayerInput = value.kind === "player_input";
  const isStopAll = value.kind === "stop_all";
  if (!isPlayerInput && !isStopAll) return "kind";
  const expectedKeys = isPlayerInput
    ? ["kind", "controlId", "sourceEventId", "text", "locale", "issuerPlayerId"]
    : ["kind", "controlId", "sourceEventId", "locale", "issuerPlayerId"];
  if (!hasExactKeys(value, expectedKeys)) return "keys";
  if (!isOpaqueId(value.controlId)) return "controlId";
  if (!isOpaqueId(value.sourceEventId)) return "sourceEventId";
  if (!isOpaqueId(value.issuerPlayerId)) return "issuerPlayerId";
  if (typeof value.locale !== "string" || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3}$/.test(value.locale))
    return "locale";
  if (isPlayerInput && (typeof value.text !== "string" || value.text.trim().length === 0 || value.text.length > 4_000))
    return "text";
  return null;
}

/** @public */
export function validatePlayerControl(value: Record<string, unknown>): string | null {
  return playerControlFault(value) === null ? null : "invalid_player_control";
}

/** Named clause fault for `StopObservation`, or `null` when valid. */
export function stopObservationFault(value: Record<string, unknown>): string | null {
  if (!hasExactKeys(value, ["kind", "stopId", "sourceEventId", "epoch"])) return "keys";
  if (value.kind !== "body_settled") return "kind";
  if (!isOpaqueId(value.stopId)) return "stopId";
  if (!isOpaqueId(value.sourceEventId)) return "sourceEventId";
  if (!Number.isSafeInteger(value.epoch) || (value.epoch as number) < 1) return "epoch";
  return null;
}

/** @public */
export function validateStopObservation(value: Record<string, unknown>): string | null {
  return stopObservationFault(value) === null ? null : "invalid_stop_observation";
}

/** Named clause fault for `BodyTrace`, or `null` when valid. */
export function bodyTraceFault(value: Record<string, unknown>): string | null {
  if (!hasOnlyKeys(value, [...BODY_TRACE_KEYS])) return "unexpected_key";
  if (!isBodyTraceCategory(value.category)) return "category";
  if (!isOpaqueId(value.executionId)) return "executionId";
  if (!isOpaqueId(value.requestId)) return "requestId";
  const originError = executionOriginFault(value.origin);
  if (originError !== null) return `origin:${originError}`;
  if (typeof value.tick !== "number" || !Number.isSafeInteger(value.tick) || value.tick < 0) return "tick";
  if (!Number.isSafeInteger(value.revision)) return "revision";
  if (
    value.location !== undefined &&
    (typeof value.location !== "string" || value.location.length < 1 || value.location.length > 256)
  )
    return "location";
  if (value.tile !== undefined) {
    if (!isRecord(value.tile) || !hasExactKeys(value.tile, ["x", "y"])) return "tile_keys";
    if (!isTileCoordinate(value.tile.x) || !isTileCoordinate(value.tile.y)) return "tile_coordinate";
  }
  return null;
}

/** @public */
export function validateBodyTrace(value: Record<string, unknown>): string | null {
  return bodyTraceFault(value) === null ? null : "invalid_body_trace";
}

const PLAIN_SEMANTIC_EVENT_KINDS = new Set(["snapshot_changed", "execution_state", "connection_state", "lifecycle"]);

function semanticEventSubpayloadFault(
  value: Record<string, unknown>,
  kinds: Readonly<{ bodyTraceKind: boolean; playerControlKind: boolean; stopObservationKind: boolean }>,
): string | null {
  if (kinds.bodyTraceKind) {
    if (!isRecord(value.bodyTrace)) return "bodyTrace:not_an_object";
    const traceFault = bodyTraceFault(value.bodyTrace);
    if (traceFault !== null) return `bodyTrace:${traceFault}`;
    return value.bodyTrace.category === value.kind ? null : "bodyTrace:category_mismatch";
  }
  if (kinds.playerControlKind) {
    if (!isRecord(value.playerControl)) return "playerControl:not_an_object";
    const pcFault = playerControlFault(value.playerControl);
    return pcFault === null ? null : `playerControl:${pcFault}`;
  }
  if (kinds.stopObservationKind) {
    if (!isRecord(value.stopObservation)) return "stopObservation:not_an_object";
    const stopFault = stopObservationFault(value.stopObservation);
    return stopFault === null ? null : `stopObservation:${stopFault}`;
  }
  return null;
}

/** Named clause fault for `SemanticEvent`, or `null` when valid. */
export function semanticEventFault(
  value: Record<string, unknown>,
  validateActiveExecution: (v: Record<string, unknown>) => string | null,
): string | null {
  const bodyTraceKind = isBodyTraceCategory(value.kind);
  const playerControlKind = value.kind === "player_input" || value.kind === "stop_all";
  const stopObservationKind = value.kind === "body_settled";
  const expectedKeys = ["kind", "revision", "activeExecution", "reasonCode"];
  if (bodyTraceKind) expectedKeys.push("bodyTrace");
  else if (playerControlKind) expectedKeys.push("playerControl");
  else if (stopObservationKind) expectedKeys.push("stopObservation");
  if (!hasExactKeys(value, expectedKeys)) return "keys";
  if (
    !(
      (typeof value.kind === "string" && PLAIN_SEMANTIC_EVENT_KINDS.has(value.kind)) ||
      playerControlKind ||
      stopObservationKind ||
      bodyTraceKind
    )
  )
    return "kind";
  if (!Number.isSafeInteger(value.revision)) return "revision";
  if (!isReasonCode(value.reasonCode)) return "reasonCode";
  if (value.activeExecution !== null) {
    if (!isRecord(value.activeExecution)) return "activeExecution:not_an_object";
    const activeFault = validateActiveExecution(value.activeExecution);
    if (activeFault !== null) return `activeExecution:${activeFault}`;
  }
  return semanticEventSubpayloadFault(value, { bodyTraceKind, playerControlKind, stopObservationKind });
}

export function validateSemanticEvent(
  value: Record<string, unknown>,
  validateActiveExecution: (v: Record<string, unknown>) => string | null,
): string | null {
  return semanticEventFault(value, validateActiveExecution) === null ? null : "invalid_semantic_event";
}

/** Named clause diagnosis for frames extracted to this module plus receipt frames. */
export function diagnoseFramePayload(
  type: unknown,
  payload: Record<string, unknown>,
  options: Readonly<{
    validateActiveExecution: (v: Record<string, unknown>) => string | null;
    describeReceipt: (v: unknown) => string | null;
  }>,
): string | null {
  if (type === "world_fact") {
    const fault = worldFactFault(payload);
    return fault === null ? null : `invalid_world_fact:${fault}`;
  }
  if (type === "semantic_event") {
    const fault = semanticEventFault(payload, options.validateActiveExecution);
    return fault === null ? null : `invalid_semantic_event:${fault}`;
  }
  if (type === "execution_receipt") {
    const fault = options.describeReceipt(payload);
    return fault === null ? null : `invalid_receipt:${fault}`;
  }
  return null;
}

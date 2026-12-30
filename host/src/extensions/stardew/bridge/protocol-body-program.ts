/**
 * Body-program wire types and payload validators extracted from `protocol.ts`.
 * Imports only lower-layer modules; `protocol.ts` supplies its state-set authority via
 * `BodyProgramValidationRules` so no circular dependency exists.
 */

import type { BodyProgramPriority } from "../../../bridge-protocol/program-node-vocabulary.js";
import { readDestinationSelector } from "./protocol-observe-navigation.js";

export type { BodyProgramPriority };

import {
  hasExactKeys,
  hasExactKeysOrOptional,
  isEvictedAddress,
  isNonNegativeInt32,
  isNonNegativeSafeInteger,
  isOpaqueId,
  isReasonCode,
  isRecord,
} from "./protocol-target-facts.js";

/** Typed destination selector accepted by the C# Body Program wire contract. */
export type BodyProgramDestinationSelector = Readonly<{ kind: "label"; label: string } | { kind: "ref"; ref: string }>;
export type BodyProgramRuntimeValue =
  | Readonly<{ type: "integer" | "string" | "boolean"; canonicalValue: string }>
  | Readonly<{ type: "destination_selector"; destination: BodyProgramDestinationSelector }>;
export type BodyProgramFactReference = Readonly<{ nodeId: string; factName: string }>;
export type BodyProgramNode = Readonly<{
  nodeId: string;
  actionId: string;
  arguments: Readonly<Record<string, BodyProgramRuntimeValue>>;
  dependsOn: readonly string[];
  orderedAfter?: readonly string[];
  bindings: Readonly<Record<string, BodyProgramFactReference>>;
}>;
export type BodyProgramCandidateRequest = Readonly<{
  programId: string;
  nodes: readonly BodyProgramNode[];
  priority?: BodyProgramPriority;
  clearPathKinds?: string;
}>;

export const CLEAR_PATH_KIND_TOKENS: readonly string[] = Object.freeze(["weed", "stone", "twig", "grass"]);

/** Whether `clearPathKinds` is a supported comma-separated allowlist (or empty/`none` to disable auto-clearing). */
export function isValidClearPathKindsSpec(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 128) return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed === "none") return true;
  for (const raw of trimmed.split(",")) {
    const token = raw.trim();
    if (token.length === 0 || token === "none" || !CLEAR_PATH_KIND_TOKENS.includes(token)) return false;
  }
  return true;
}
export type BodyProgramStatusRequest = Readonly<{ programId?: string }>;
export type BodyProgramStopRequest = Readonly<{ programId: string; stopEpoch: number }>;
export type BodyProgramReprioritizeRequest = Readonly<{ programId: string; priority: BodyProgramPriority }>;
export type BodyProgramEventsRequest = Readonly<{ programId: string; cursor: number; pageSize: number }>;
export type BodyProgramDiagnostic = Readonly<{
  severity: string;
  code: string;
  nodeId: string | null;
  path: string;
  message: string;
}>;
export type BodyProgramVerification = Readonly<{
  accepted: boolean;
  catalogRevision: number;
  diagnostics: readonly BodyProgramDiagnostic[];
}>;
export type BodyProgramNodeStatus = Readonly<{
  nodeId: string;
  state: string;
  nodeAttempt: number;
  admissionAttempt: number;
  rejectionCode?: string | null;
  failureCode?: string | null;
  hint?: string | null;
  refusalDetail?: string | null;
  recoveryDiagnostic?: string | null;
  evidence?: string | null;
  postconditionVerification?: string | null;
  chore?: string | null;
  evicted?: readonly string[] | null;
  receiptReasonCode?: string | null;
  actionId: string;
  x?: number | null;
  y?: number | null;
}>;
export type BodyProgramStatusSnapshot = Readonly<{
  programId: string;
  state: string;
  catalogRevision: number;
  stopEpoch: number;
  eventHighWater: number;
  nodes: readonly BodyProgramNodeStatus[];
}>;
export type BodyProgramSubmitResult = Readonly<{
  code: "accepted" | "rejected" | "idempotent" | "conflict" | "persistence_failure" | "quarantined";
  verification: BodyProgramVerification;
  snapshot: BodyProgramStatusSnapshot | null;
}>;
export type BodyProgramStatusResult = Readonly<{
  code: "found" | "not_found" | "invalid_input";
  snapshot: BodyProgramStatusSnapshot | null;
  programs: readonly BodyProgramStatusSnapshot[] | null;
  programCount: number;
}>;
export type BodyProgramStopResult = Readonly<{
  code:
    | "succeeded"
    | "not_found"
    | "invalid_input"
    | "program_not_active"
    | "node_not_eligible"
    | "policy_identity_stale"
    | "grant_mismatch"
    | "execution_binding_mismatch"
    | "fact_provenance_mismatch"
    | "invalid_fact"
    | "terminal_proof_missing"
    | "recovery_required"
    | "persistence_write_failed"
    | "deadline_expired";
  snapshot: BodyProgramStatusSnapshot | null;
}>;
export type BodyProgramReprioritizeResult = BodyProgramStopResult;
export type BodyProgramEvent = Readonly<{
  cursor: number;
  programId: string;
  kind: string;
  catalogRevision: number;
  nodeId: string | null;
  nodeAttempt: number | null;
  atMs: number;
}>;
export type BodyProgramEventsResult = Readonly<{
  programId: string;
  code: "found" | "not_found" | "invalid_input";
  events: readonly BodyProgramEvent[];
  nextCursor: number;
  highWater: number;
}>;

export type BodyProgramValidationRules = Readonly<{
  maxNodes: number;
  maxBindingsPerNode: number;
  maxRecentPrograms: number;
  maxRefusalDetailLength: number;
  maxRecoveryDiagnosticLength: number;
  maxProofLength: number;
  isHintWithinBound: (value: { readonly hint: string }) => boolean;
  isValidNodeState: (value: unknown) => boolean;
  allowsRefusalDetail: (state: unknown) => boolean;
  allowsProof: (state: unknown) => boolean;
}>;

const BODY_PROGRAM_STOP_CODES = new Set([
  "succeeded",
  "not_found",
  "invalid_input",
  "program_not_active",
  "node_not_eligible",
  "policy_identity_stale",
  "grant_mismatch",
  "execution_binding_mismatch",
  "fact_provenance_mismatch",
  "invalid_fact",
  "terminal_proof_missing",
  "recovery_required",
  "persistence_write_failed",
  "deadline_expired",
]);

export function isBodyProgramPriority(value: unknown): value is BodyProgramPriority {
  return value === "background" || value === "normal" || value === "foreground";
}

export function validateBodyProgramCandidate(
  value: Record<string, unknown>,
  rules: Pick<BodyProgramValidationRules, "maxNodes" | "maxBindingsPerNode">,
): string | null {
  if (
    !(
      hasExactKeysOrOptional(value, ["programId", "nodes"], ["priority", "clearPathKinds"]) &&
      isOpaqueId(value.programId)
    ) ||
    (value.priority !== undefined && !isBodyProgramPriority(value.priority)) ||
    !Array.isArray(value.nodes) ||
    value.nodes.length < 1 ||
    value.nodes.length > rules.maxNodes
  )
    return "invalid_body_program_request";
  if (value.clearPathKinds !== undefined && !isValidClearPathKindsSpec(value.clearPathKinds)) return "invalid_args";
  return value.nodes.every((node) => isBodyProgramNode(node, rules.maxBindingsPerNode))
    ? null
    : "invalid_body_program_request";
}

function isBodyProgramNode(value: unknown, maxBindingsPerNode: number): boolean {
  if (
    !(
      isRecord(value) &&
      hasExactKeysOrOptional(value, ["nodeId", "actionId", "arguments", "dependsOn", "bindings"], ["orderedAfter"]) &&
      isOpaqueId(value.nodeId) &&
      isOpaqueId(value.actionId) &&
      isRecord(value.arguments) &&
      hasUniqueKeys(value.arguments) &&
      Array.isArray(value.dependsOn)
    ) ||
    value.dependsOn.length > 8 ||
    !value.dependsOn.every(isOpaqueId) ||
    !isOrderingPredecessors(value.orderedAfter) ||
    !isRecord(value.bindings) ||
    !hasUniqueKeys(value.bindings) ||
    Object.keys(value.bindings).length > maxBindingsPerNode
  )
    return false;
  return (
    Object.entries(value.arguments).every(
      ([name, argument]) => isOpaqueId(name) && isBodyProgramRuntimeValue(argument),
    ) &&
    Object.entries(value.bindings).every(([name, binding]) => isOpaqueId(name) && isBodyProgramFactReference(binding))
  );
}

function isOrderingPredecessors(value: unknown): boolean {
  if (value === undefined) return true;
  return Array.isArray(value) && value.length <= 8 && value.every(isOpaqueId);
}

function isBodyProgramRuntimeValue(value: unknown): boolean {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  if (value.type === "destination_selector")
    return (
      hasExactKeys(value, ["type", "destination"]) && readDestinationSelector(value.destination, "argument") !== null
    );
  return (
    (value.type === "integer" || value.type === "string" || value.type === "boolean") &&
    hasExactKeys(value, ["type", "canonicalValue"]) &&
    typeof value.canonicalValue === "string" &&
    value.canonicalValue.length <= 512
  );
}

function isBodyProgramFactReference(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["nodeId", "factName"]) &&
    isOpaqueId(value.nodeId) &&
    isOpaqueId(value.factName)
  );
}

export function validateBodyProgramVerification(value: Record<string, unknown>): string | null {
  return hasExactKeys(value, ["accepted", "catalogRevision", "diagnostics"]) &&
    typeof value.accepted === "boolean" &&
    isNonNegativeSafeInteger(value.catalogRevision) &&
    Array.isArray(value.diagnostics) &&
    value.diagnostics.length <= 64 &&
    value.diagnostics.every(isBodyProgramDiagnostic)
    ? null
    : "invalid_body_program_result";
}

export function validateBodyProgramSubmit(
  value: Record<string, unknown>,
  rules: BodyProgramValidationRules,
): string | null {
  if (
    !(hasExactKeys(value, ["code", "verification", "snapshot"]) && isBodyProgramSubmitCode(value.code)) ||
    validateBodyProgramVerification(value.verification as Record<string, unknown>) !== null
  )
    return "invalid_body_program_result";
  const code = value.code;
  const verification = value.verification as Readonly<{ accepted: boolean }>;
  const snapshot = value.snapshot;
  if (code === "accepted" || code === "idempotent" || code === "conflict") {
    if (!(verification.accepted && isBodyProgramStatusSnapshot(snapshot, rules))) return "invalid_body_program_result";
  } else if (code === "rejected" || code === "quarantined") {
    if (verification.accepted || !(snapshot === null)) return "invalid_body_program_result";
  } else if (code === "persistence_failure") {
    if (!(verification.accepted && snapshot === null)) return "invalid_body_program_result";
  }
  return null;
}

function validateBodyProgramControlResult(
  payload: Record<string, unknown>,
  rules: BodyProgramValidationRules,
  errorCode: string,
): string | null {
  if (!hasExactKeys(payload, ["code", "snapshot"])) return errorCode;
  if (typeof payload.code !== "string" || !BODY_PROGRAM_STOP_CODES.has(payload.code)) return errorCode;
  if (payload.snapshot === null) return payload.code === "succeeded" ? errorCode : null;
  if (!isBodyProgramStatusSnapshot(payload.snapshot, rules)) return errorCode;
  return payload.code === "succeeded" ? null : errorCode;
}

export function validateBodyProgramReprioritize(
  payload: Record<string, unknown>,
  rules: BodyProgramValidationRules,
): string | null {
  return validateBodyProgramControlResult(payload, rules, "invalid_body_program_reprioritize_result");
}

export function validateBodyProgramControlRequest(
  type: "program_stop" | "program_reprioritize",
  payload: Record<string, unknown>,
): string | null {
  if (type === "program_stop") {
    return hasExactKeys(payload, ["programId", "stopEpoch"]) &&
      isOpaqueId(payload.programId) &&
      isNonNegativeSafeInteger(payload.stopEpoch)
      ? null
      : "invalid_body_program_stop_request";
  }
  return hasExactKeys(payload, ["programId", "priority"]) &&
    isOpaqueId(payload.programId) &&
    isBodyProgramPriority(payload.priority)
    ? null
    : "invalid_body_program_reprioritize_request";
}

/** @public */
export function validateBodyProgramControlResultEnvelope(
  type: "program_stop_result" | "program_reprioritize_result",
  payload: Record<string, unknown>,
  rules: BodyProgramValidationRules,
): string | null {
  return type === "program_stop_result"
    ? validateBodyProgramStop(payload, rules)
    : validateBodyProgramReprioritize(payload, rules);
}

export function validateBodyProgramStop(
  payload: Record<string, unknown>,
  rules: BodyProgramValidationRules,
): string | null {
  return validateBodyProgramControlResult(payload, rules, "invalid_body_program_stop_result");
}

export function validateBodyProgramStatus(
  value: Record<string, unknown>,
  rules: BodyProgramValidationRules,
): string | null {
  if (
    !(
      hasExactKeys(value, ["code", "snapshot", "programs", "programCount"]) &&
      isBodyProgramQueryCode(value.code) &&
      isNonNegativeSafeInteger(value.programCount)
    )
  )
    return "invalid_body_program_result";
  if (value.snapshot !== null && !isBodyProgramStatusSnapshot(value.snapshot, rules))
    return "invalid_body_program_result";
  if (value.programs !== null) {
    if (
      !Array.isArray(value.programs) ||
      value.programs.length > rules.maxRecentPrograms ||
      !value.programs.every((program) => isBodyProgramStatusSnapshot(program, rules)) ||
      value.programs.length > (value.programCount as number)
    )
      return "invalid_body_program_result";
  }
  if (value.code !== "found")
    return value.snapshot === null && value.programs === null ? null : "invalid_body_program_result";
  return (value.snapshot === null) !== (value.programs === null) ? null : "invalid_body_program_result";
}

export function validateBodyProgramEvents(value: Record<string, unknown>): string | null {
  if (
    !(
      hasExactKeys(value, ["programId", "code", "events", "nextCursor", "highWater"]) &&
      isOpaqueId(value.programId) &&
      isBodyProgramQueryCode(value.code) &&
      Array.isArray(value.events)
    ) ||
    value.events.length > 32 ||
    !isNonNegativeSafeInteger(value.nextCursor) ||
    !isNonNegativeSafeInteger(value.highWater) ||
    (value.code !== "found" && value.events.length !== 0)
  )
    return "invalid_body_program_result";
  return value.events.every(isBodyProgramEvent) &&
    value.events.every((event) => event.programId === value.programId && event.cursor <= (value.highWater as number)) &&
    (value.events.length === 0 || hasExactPageContinuation(value.events as unknown[], value.nextCursor as number))
    ? null
    : "invalid_body_program_result";
}

function hasExactPageContinuation(events: readonly unknown[], nextCursor: number): boolean {
  if (events.length === 0) return true;
  for (let index = 1; index < events.length; index += 1) {
    const prior = (events[index - 1] as BodyProgramEvent).cursor;
    const current = (events[index] as BodyProgramEvent).cursor;
    if (current <= prior) return false;
  }
  return nextCursor === (events[events.length - 1] as BodyProgramEvent).cursor;
}

function isBodyProgramEvent(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["cursor", "programId", "kind", "catalogRevision", "nodeId", "nodeAttempt", "atMs"]) &&
    isNonNegativeSafeInteger(value.cursor) &&
    isOpaqueId(value.programId) &&
    isReasonCode(value.kind) &&
    isNonNegativeSafeInteger(value.catalogRevision) &&
    (value.nodeId === null || isOpaqueId(value.nodeId)) &&
    (value.nodeAttempt === null || isNonNegativeInt32(value.nodeAttempt)) &&
    isNonNegativeSafeInteger(value.atMs)
  );
}

function isBodyProgramSubmitCode(value: unknown): boolean {
  return (
    value === "accepted" ||
    value === "rejected" ||
    value === "idempotent" ||
    value === "conflict" ||
    value === "persistence_failure" ||
    value === "quarantined"
  );
}

function isBodyProgramQueryCode(value: unknown): boolean {
  return value === "found" || value === "not_found" || value === "invalid_input";
}

function isBodyProgramDiagnostic(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["severity", "code", "nodeId", "path", "message"]) &&
    value.severity === "error" &&
    isReasonCode(value.code) &&
    (value.nodeId === null || isOpaqueId(value.nodeId)) &&
    typeof value.path === "string" &&
    typeof value.message === "string"
  );
}

function isBodyProgramStatusSnapshot(value: unknown, rules: BodyProgramValidationRules): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["programId", "state", "catalogRevision", "stopEpoch", "eventHighWater", "nodes"]) &&
    isOpaqueId(value.programId) &&
    isBodyProgramState(value.state) &&
    isNonNegativeSafeInteger(value.catalogRevision) &&
    isNonNegativeSafeInteger(value.stopEpoch) &&
    isNonNegativeSafeInteger(value.eventHighWater) &&
    Array.isArray(value.nodes) &&
    value.nodes.length <= rules.maxNodes &&
    value.nodes.every((node) => isBodyProgramNodeStatus(node, rules))
  );
}

function isBodyProgramNodeStatus(value: unknown, rules: BodyProgramValidationRules): boolean {
  return (
    isRecord(value) &&
    hasExactKeysOrOptional(
      value,
      ["nodeId", "state", "nodeAttempt", "admissionAttempt", "actionId"],
      [
        "rejectionCode",
        "failureCode",
        "hint",
        "refusalDetail",
        "recoveryDiagnostic",
        "evidence",
        "postconditionVerification",
        "chore",
        "evicted",
        "receiptReasonCode",
        "x",
        "y",
      ],
    ) &&
    isOpaqueId(value.nodeId) &&
    isOpaqueId(value.actionId) &&
    isCoordinateOrAbsent(value.x) &&
    isCoordinateOrAbsent(value.y) &&
    isAbsentCoordinate(value.x) === isAbsentCoordinate(value.y) &&
    (value.rejectionCode === undefined || value.rejectionCode === null || isReasonCode(value.rejectionCode)) &&
    (value.failureCode === undefined || value.failureCode === null || isReasonCode(value.failureCode)) &&
    (value.hint === undefined ||
      value.hint === null ||
      (typeof value.hint === "string" && rules.isHintWithinBound({ hint: value.hint }))) &&
    isOptionalBoundedReason(value.refusalDetail, rules.maxRefusalDetailLength) &&
    (value.refusalDetail === undefined || value.refusalDetail === null || rules.allowsRefusalDetail(value.state)) &&
    isOptionalBoundedReason(value.recoveryDiagnostic, rules.maxRecoveryDiagnosticLength) &&
    (value.recoveryDiagnostic === undefined ||
      value.recoveryDiagnostic === null ||
      value.state === "recovery_required") &&
    isOptionalBoundedReason(value.evidence, rules.maxProofLength) &&
    (value.evidence === undefined || value.evidence === null || rules.allowsProof(value.state)) &&
    isOptionalBoundedReason(value.postconditionVerification, rules.maxProofLength) &&
    (value.postconditionVerification === undefined ||
      value.postconditionVerification === null ||
      rules.allowsProof(value.state)) &&
    (value.chore === undefined ||
      value.chore === null ||
      (typeof value.chore === "string" && rules.allowsProof(value.state))) &&
    (value.evicted === undefined ||
      value.evicted === null ||
      (Array.isArray(value.evicted) && value.evicted.every(isEvictedAddress) && rules.allowsProof(value.state))) &&
    (value.receiptReasonCode === undefined ||
      value.receiptReasonCode === null ||
      (isReasonCode(value.receiptReasonCode) && rules.allowsProof(value.state))) &&
    rules.isValidNodeState(value.state) &&
    isNonNegativeInt32(value.nodeAttempt) &&
    isNonNegativeInt32(value.admissionAttempt)
  );
}

function isAbsentCoordinate(value: unknown): boolean {
  return value === undefined || value === null;
}

function isCoordinateOrAbsent(value: unknown): boolean {
  return isAbsentCoordinate(value) || isNonNegativeInt32(value);
}

function isOptionalBoundedReason(value: unknown, maximum: number): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === "string" && value.length >= 1 && value.length <= maximum && !/\p{Cc}/u.test(value);
}

function isBodyProgramState(value: unknown): boolean {
  return (
    value === "active" ||
    value === "succeeded" ||
    value === "failed" ||
    value === "cancelled" ||
    value === "recovery_required" ||
    value === "quarantined"
  );
}

function hasUniqueKeys(value: Record<string, unknown>): boolean {
  return Object.keys(value).length <= 32;
}

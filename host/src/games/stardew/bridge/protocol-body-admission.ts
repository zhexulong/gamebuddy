/**
 * Body-program node admission wire types and validators extracted from `protocol.ts`.
 * Imports only lower-layer protocol modules (`protocol-target-facts`, `protocol-observe-navigation`).
 */

import { readDestinationSelector } from "./protocol-observe-navigation.js";
import {
  hasExactKeys,
  isNonNegativeSafeInteger,
  isOpaqueId,
  isPositiveSafeInteger,
  isReasonCode,
  isRecord,
} from "./protocol-target-facts.js";

export type BodyCanonicalValue = Readonly<
  | { type: "integer" | "string" | "boolean"; canonicalValue: string }
  | {
      type: "destination_selector";
      destination: Readonly<{ kind: "label"; label: string } | { kind: "ref"; ref: string }>;
    }
>;
export type FarmhandPolicyIdentity = Readonly<{ value: string; capabilityRevision: number }>;
export type BodyPolicyIdentity = Readonly<{ value: string; capabilityRevision: number }>;
export type BodyExecutionBinding = Readonly<{
  programId: string;
  nodeId: string;
  nodeAttempt: number;
  requestId: string;
  idempotencyKey: string;
  executionId: string;
}>;
export type BodyNodeAdmissionChallenge = Readonly<{
  programId: string;
  nodeId: string;
  nodeAttempt: number;
  admissionAttempt: number;
  stopEpoch: number;
  catalogRevision: number;
  policyIdentity: BodyPolicyIdentity;
  actionId: string;
  canonicalBoundArgs: Readonly<Record<string, BodyCanonicalValue>>;
  derivedResourceClaims: Readonly<Record<string, string>>;
  deadlineMs: number;
}>;
export type BodyNodeAdmissionGrant = BodyNodeAdmissionChallenge &
  Readonly<{
    grantId: string;
    attachmentGeneration: string;
    policyRevision: string;
    executionBinding: BodyExecutionBinding | null;
  }>;
export type BodyNodeAdmissionResult =
  | (BodyNodeAdmissionGrant & Readonly<{ result: "granted" }>)
  | (BodyNodeAdmissionChallenge & Readonly<{ result: "rejected"; code: string }>)
  | (BodyNodeAdmissionChallenge & Readonly<{ result: "unavailable"; code: string }>);

export type BodyNodeAdmissionChallengeHandler = (
  challenge: BodyNodeAdmissionChallenge,
) => Promise<BodyNodeAdmissionResult> | BodyNodeAdmissionResult;

export function validateBodyNodeAdmissionPayload(value: unknown, grant = false): string | null {
  if (!isRecord(value)) return grant ? "invalid_body_node_admission_grant" : "invalid_body_node_admission_challenge";
  return grant ? validateBodyNodeAdmissionGrant(value) : validateBodyNodeAdmissionChallenge(value);
}

export function validateBodyNodeAdmissionResult(value: Record<string, unknown>): string | null {
  if (value.result === "granted") {
    if (
      !hasExactKeys(value, [
        "result",
        "programId",
        "nodeId",
        "nodeAttempt",
        "admissionAttempt",
        "stopEpoch",
        "catalogRevision",
        "policyIdentity",
        "actionId",
        "canonicalBoundArgs",
        "derivedResourceClaims",
        "deadlineMs",
        "grantId",
        "attachmentGeneration",
        "policyRevision",
        "executionBinding",
      ])
    )
      return "invalid_body_node_admission_result";
    const { result: _result, ...grant } = value;
    return validateBodyNodeAdmissionGrant(grant);
  }
  if (value.result === "rejected" || value.result === "unavailable") {
    if (
      !hasExactKeys(value, [
        "result",
        "code",
        "programId",
        "nodeId",
        "nodeAttempt",
        "admissionAttempt",
        "stopEpoch",
        "catalogRevision",
        "policyIdentity",
        "actionId",
        "canonicalBoundArgs",
        "derivedResourceClaims",
        "deadlineMs",
      ])
    )
      return "invalid_body_node_admission_result";
    if (
      typeof value.code !== "string" ||
      !isReasonCode(value.code) ||
      (value.result === "unavailable" && !value.code.startsWith("admission_unavailable"))
    )
      return "invalid_body_node_admission_result";
    const { result: _result, code: _code, ...challenge } = value;
    return validateBodyNodeAdmissionChallenge(challenge);
  }
  return "invalid_body_node_admission_result";
}

export function validateBodyNodeAdmissionChallenge(value: Record<string, unknown>, grant = false): string | null {
  const base = [
    "programId",
    "nodeId",
    "nodeAttempt",
    "admissionAttempt",
    "stopEpoch",
    "catalogRevision",
    "policyIdentity",
    "actionId",
    "canonicalBoundArgs",
    "derivedResourceClaims",
    "deadlineMs",
  ];
  if (grant) base.push("grantId", "attachmentGeneration", "policyRevision", "executionBinding");
  if (
    !hasExactKeys(value, base) ||
    !isOpaqueId(value.programId) ||
    !isOpaqueId(value.nodeId) ||
    !isOpaqueId(value.actionId)
  )
    return "invalid_body_node_admission_challenge";
  if (
    !["nodeAttempt", "admissionAttempt"].every(
      (k) => isPositiveSafeInteger(value[k]) && (value[k] as number) <= 2_147_483_647,
    ) ||
    !["stopEpoch", "catalogRevision"].every((k) => isNonNegativeSafeInteger(value[k])) ||
    !isPositiveSafeInteger(value.deadlineMs)
  )
    return "invalid_body_node_admission_challenge";
  if (
    !isRecord(value.policyIdentity) ||
    !hasExactKeys(value.policyIdentity, ["value", "capabilityRevision"]) ||
    !isAdmissionOpaque(value.policyIdentity.value) ||
    !isNonNegativeSafeInteger(value.policyIdentity.capabilityRevision) ||
    !isRecord(value.canonicalBoundArgs) ||
    !isRecord(value.derivedResourceClaims)
  )
    return "invalid_body_node_admission_challenge";
  return Object.keys(value.derivedResourceClaims).length <= 16 &&
    Object.keys(value.canonicalBoundArgs).length <= 32 &&
    Object.entries(value.derivedResourceClaims).every(
      ([k, v]) => isResourceClaimKey(k) && isDerivedResourceClaimValue(v),
    ) &&
    Object.entries(value.canonicalBoundArgs).every(([k, v]) => isAdmissionMapKey(k) && isBodyCanonicalValue(v))
    ? null
    : "invalid_body_node_admission_challenge";
}

export function validateBodyNodeAdmissionGrant(value: Record<string, unknown>): string | null {
  const err = validateBodyNodeAdmissionChallenge(value, true);
  if (err) return "invalid_body_node_admission_grant";
  if (
    !hasExactKeys(value, [
      "programId",
      "nodeId",
      "nodeAttempt",
      "admissionAttempt",
      "stopEpoch",
      "catalogRevision",
      "policyIdentity",
      "actionId",
      "canonicalBoundArgs",
      "derivedResourceClaims",
      "deadlineMs",
      "grantId",
      "attachmentGeneration",
      "policyRevision",
      "executionBinding",
    ]) ||
    !isOpaqueId(value.grantId) ||
    !isAdmissionOpaque(value.attachmentGeneration) ||
    !isAdmissionOpaque(value.policyRevision)
  )
    return "invalid_body_node_admission_grant";
  const binding = value.executionBinding;
  return binding === null ||
    (isRecord(binding) &&
      hasExactKeys(binding, ["programId", "nodeId", "nodeAttempt", "requestId", "idempotencyKey", "executionId"]) &&
      binding.programId === value.programId &&
      binding.nodeId === value.nodeId &&
      binding.nodeAttempt === value.nodeAttempt &&
      isOpaqueId(binding.requestId) &&
      isOpaqueId(binding.idempotencyKey) &&
      isOpaqueId(binding.executionId))
    ? null
    : "invalid_body_node_admission_grant";
}

export function isFarmhandPolicyIdentity(value: unknown): value is FarmhandPolicyIdentity {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["value", "capabilityRevision"]) &&
    typeof value.value === "string" &&
    /^[0-9a-f]{32}$/iu.test(value.value) &&
    isPositiveSafeInteger(value.capabilityRevision)
  );
}

function isAdmissionMapKey(value: unknown): value is string {
  return isOpaqueId(value) && value !== "__proto__";
}

const MAX_RESOURCE_CLAIM_KEY_LENGTH = 128;
const MAX_RESOURCE_CLAIM_KEY_SEGMENTS = 64;

function isResourceClaimKey(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > MAX_RESOURCE_CLAIM_KEY_LENGTH) return false;
  if (value === "__proto__") return false;
  const segments = value.split(":");
  if (segments.length > MAX_RESOURCE_CLAIM_KEY_SEGMENTS) return false;
  return segments.every((segment) => /^[a-z0-9_]+$/u.test(segment));
}

function isDerivedResourceClaimValue(value: unknown): value is string {
  return isOpaqueId(value) || isResourceClaimKey(value);
}

function isAdmissionOpaque(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 4096 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
  );
}

function isBodyCanonicalValue(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.type === "destination_selector")
    return (
      hasExactKeys(value, ["type", "destination"]) && readDestinationSelector(value.destination, "argument") !== null
    );
  if (
    !hasExactKeys(value, ["type", "canonicalValue"]) ||
    typeof value.canonicalValue !== "string" ||
    value.canonicalValue.length > 512
  )
    return false;
  if (value.type === "string") return true;
  if (value.type === "boolean") return value.canonicalValue === "true" || value.canonicalValue === "false";
  if (value.type !== "integer" || !/^(?:0|-?[1-9][0-9]*)$/u.test(value.canonicalValue)) return false;
  const integer = BigInt(value.canonicalValue);
  return integer >= -9223372036854775808n && integer <= 9223372036854775807n;
}

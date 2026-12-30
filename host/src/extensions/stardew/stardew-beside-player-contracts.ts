import { hasTileEvidenceValue } from "./stardew-completion-evidence-primitives.js";

const BESIDE_PLAYER_EVIDENCE_KEYS = Object.freeze([
  "player_tile",
  "actor_tile",
  "requested_tile",
  "requested_player_tile",
  "beside_player_after",
  "distance_now",
  "distance_after",
]);
const ALREADY_BESIDE_EVIDENCE_KEYS = Object.freeze(["player_tile", "actor_tile", "distance_now", "already_beside"]);

const BESIDE_PLAYER_EXTRA_KEYS = Object.freeze([
  "player_name",
  "beside_player_before",
  "already_beside",
  "stale_reading_accepted_by",
  "steps",
  "folded",
]);

function distanceEvidenceValue(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export type EvidenceParser = Readonly<{
  evidenceFields: (detail: string) => Readonly<Record<string, string>> | null;
  hasOnlyDeclaredEvidenceFields: (
    evidence: Readonly<Record<string, string>>,
    allowedKeys: readonly string[],
  ) => boolean;
}>;

/** Verifies `accompany_player` arrival receipt against the Mod's live distance fields. */
export function hasBesidePlayerEvidence(detail: string, parser: EvidenceParser): boolean {
  const evidence = parser.evidenceFields(detail);
  if (evidence === null) return false;
  if (!BESIDE_PLAYER_EVIDENCE_KEYS.every((key) => key in evidence)) return false;
  if (!parser.hasOnlyDeclaredEvidenceFields(evidence, [...BESIDE_PLAYER_EVIDENCE_KEYS, ...BESIDE_PLAYER_EXTRA_KEYS]))
    return false;
  return (
    hasTileEvidenceValue(evidence.player_tile) &&
    hasTileEvidenceValue(evidence.actor_tile) &&
    hasTileEvidenceValue(evidence.requested_tile) &&
    hasTileEvidenceValue(evidence.requested_player_tile) &&
    evidence.beside_player_after === "true" &&
    distanceEvidenceValue(evidence.distance_now) === 1 &&
    distanceEvidenceValue(evidence.distance_after) === 1
  );
}

/** Verifies `accompany_player` already-adjacent receipt against `distance_now=1` and `already_beside=true`. */
export function hasAlreadyBesideEvidence(detail: string, parser: EvidenceParser): boolean {
  const evidence = parser.evidenceFields(detail);
  if (evidence === null) return false;
  if (!ALREADY_BESIDE_EVIDENCE_KEYS.every((key) => key in evidence)) return false;
  if (!parser.hasOnlyDeclaredEvidenceFields(evidence, [...ALREADY_BESIDE_EVIDENCE_KEYS, "stale_reading_accepted_by"]))
    return false;
  return (
    hasTileEvidenceValue(evidence.player_tile) &&
    hasTileEvidenceValue(evidence.actor_tile) &&
    distanceEvidenceValue(evidence.distance_now) === 1 &&
    evidence.already_beside === "true"
  );
}

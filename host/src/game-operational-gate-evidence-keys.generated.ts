// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/game-operational-gate-evidence-keys.v1.json --write
export const GAME_OPERATIONAL_GATE_EVIDENCE_KEYS = [
  "schema",
  "nonceSha256",
  "piSessionId",
  "surface",
  "capabilityRevision",
  "capabilityCount",
  "transitions",
  "terminalState",
  "stopSettled",
] as const;

/** The nine exact wire keys of a game operational gate terminal evidence record shared by the Host validator and operational gate runner. */
/** @public */
export type GameOperationalGateEvidenceKey = (typeof GAME_OPERATIONAL_GATE_EVIDENCE_KEYS)[number];

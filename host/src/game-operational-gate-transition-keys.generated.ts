// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/game-operational-gate-transition-keys.v1.json --write
export const GAME_OPERATIONAL_GATE_TRANSITION_KEYS = [
  "count",
  "distinctActionCount",
  "freshObservationCount",
  "allPostconditionsObserved",
] as const;

/** The four exact wire keys of the transitions summary nested inside game operational gate terminal evidence. */
/** @public */
export type GameOperationalGateTransitionKey = (typeof GAME_OPERATIONAL_GATE_TRANSITION_KEYS)[number];

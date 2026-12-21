// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/turn-terminal-failure-reasons.v1.json --write
export const TURN_TERMINAL_FAILURE_REASONS = [
  "interrupted",
  "no_visible_presentation",
  "runtime_unavailable",
  "storage_unavailable",
] as const;

/** The four closed problemCode values a failed Chat turn can carry across the store, wire contract, and browser UI. */
/** @public */
export type TurnTerminalFailureReason = (typeof TURN_TERMINAL_FAILURE_REASONS)[number];

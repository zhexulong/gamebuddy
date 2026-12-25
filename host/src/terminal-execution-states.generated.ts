// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/terminal-execution-states.v1.json --write
export const TERMINAL_EXECUTION_STATES = [
  "blocked",
  "invalidated",
  "succeeded",
  "partially_succeeded",
  "failed",
  "cancelled",
  "expired",
  "rejected",
  "uncertain",
] as const;

/** The nine terminal execution states after which a Mod-owned execution never resumes, shared between the Host correlation ledger and live-run tools. */
/** @public */
export type TerminalExecutionState = (typeof TERMINAL_EXECUTION_STATES)[number];

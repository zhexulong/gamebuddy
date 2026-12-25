// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/live-run-window-modes.v1.json --write
export const LIVE_RUN_WINDOW_MODES = ["visible", "foreground", "minimized", "background"] as const;

/** The four window behaviours a Stardew launch accepts across Host, tools, and live-run harnesses. */
/** @public */
export type LiveRunWindowMode = (typeof LIVE_RUN_WINDOW_MODES)[number];

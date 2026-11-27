// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/live-run-window-modes.v1.json --write
export const LIVE_RUN_WINDOW_MODES = ["visible", "foreground", "minimized", "hidden", "background"] as const;

/** The five window behaviours for Stardew launches across Host, tools, and live-run harnesses. */
export type LiveRunWindowMode = (typeof LIVE_RUN_WINDOW_MODES)[number];

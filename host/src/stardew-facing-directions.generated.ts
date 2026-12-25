// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/stardew-facing-directions.v1.json --write
export const STARDEW_FACING_DIRECTIONS = ["up", "right", "down", "left"] as const;

/** The four canonical cardinal directions accepted by Stardew actions and failure dumps across the Mod, Host, and tools. */
/** @public */
export type StardewFacingDirection = (typeof STARDEW_FACING_DIRECTIONS)[number];

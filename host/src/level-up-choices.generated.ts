// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/level-up-choices.v1.json --write
export const LEVEL_UP_CHOICES = ["confirm", "branch_a", "branch_b"] as const;

/** The three choices accepted by respond_level_up across the Mod and Host. */
/** @public */
export type LevelUpChoice = (typeof LEVEL_UP_CHOICES)[number];

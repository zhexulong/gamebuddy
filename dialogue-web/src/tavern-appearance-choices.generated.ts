// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/tavern-appearance-choices.v1.json --write
export const APPEARANCE_CHOICES = ["system", "light", "dark"] as const;

/** The three appearance choices this browser paints itself in; system follows the operating system. */
/** @public */
export type AppearanceChoice = (typeof APPEARANCE_CHOICES)[number];

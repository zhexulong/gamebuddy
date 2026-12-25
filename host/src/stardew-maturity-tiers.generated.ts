// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/stardew-maturity-tiers.v1.json --write
export const STARDEW_MATURITY_TIERS = ["published", "live_verified", "experimental"] as const;

/** The three Stardew action lifecycle maturity tiers across the Host registration protocol and multiplayer sensitivity register. */
/** @public */
export type StardewMaturityTier = (typeof STARDEW_MATURITY_TIERS)[number];

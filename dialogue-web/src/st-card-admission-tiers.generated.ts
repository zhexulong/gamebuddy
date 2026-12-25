// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/st-card-admission-tiers.v1.json --write
export const ST_CARD_ADMISSION_TIERS = [
  "candidate_only",
  "profile_eligible_after_explicit_review",
  "never_runtime",
] as const;

/** The three admission eligibility tiers classifying how ST-card fields enter candidate vs explicit-review profile state. */
/** @public */
export type StCardAdmissionTier = (typeof ST_CARD_ADMISSION_TIERS)[number];

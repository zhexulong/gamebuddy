// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/player-preference-consent-states.v1.json --write
export const PLAYER_PREFERENCE_CONSENT_STATES = ["undecided", "accepted", "revoked"] as const;

/** The three persisted consent states for cloud TTS disclosure across the preference store and browser management surface. */
/** @public */
export type PlayerPreferenceConsentState = (typeof PLAYER_PREFERENCE_CONSENT_STATES)[number];

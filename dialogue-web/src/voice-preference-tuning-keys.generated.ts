// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-preference-tuning-keys.v1.json --write
export const VOICE_PREFERENCE_TUNING_KEYS = [
  "pttHotkey",
  "transcriptDeliveryMode",
  "vadMode",
  "vadSensitivity",
  "vadHangoverMs",
  "bargeInEnabled",
  "bargeInSensitivity",
  "asrLocale",
  "outputVolume",
  "speechSpeed",
  "speechPitch",
  "stripActionBeats",
  "gameSurfaceTtsEnabled",
] as const;

/** The closed set of Voice tuning fields a player may change in the preference store and browser settings surface. */
/** @public */
export type VoicePreferenceTuningKey = (typeof VOICE_PREFERENCE_TUNING_KEYS)[number];

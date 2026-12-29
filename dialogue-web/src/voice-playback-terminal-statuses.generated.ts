// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-playback-terminal-statuses.v1.json --write
export const VOICE_PLAYBACK_TERMINAL_STATUSES = [
  "not_accepted",
  "completed",
  "cancelled",
  "failed_before_side_effect",
  "unknown_after_admission",
  "quarantined",
] as const;

/** The closed playback terminal statuses the Host observe schema and the browser playback client agree on. */
/** @public */
export type VoicePlaybackTerminalStatus = (typeof VOICE_PLAYBACK_TERMINAL_STATUSES)[number];

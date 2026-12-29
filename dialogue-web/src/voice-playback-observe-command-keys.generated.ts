// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-playback-observe-command-keys.v1.json --write
export const VOICE_PLAYBACK_OBSERVE_COMMAND_KEYS = [
  "speechJobId",
  "playbackEpoch",
  "framesRendered",
  "terminalStatus",
] as const;

/** The exact observe command keys shared by the Host bridge and the browser playback client validators. */
/** @public */
export type VoicePlaybackObserveCommandKey = (typeof VOICE_PLAYBACK_OBSERVE_COMMAND_KEYS)[number];

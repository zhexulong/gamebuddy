// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-playback-text-frame-slice-keys.v1.json --write
export const VOICE_PLAYBACK_TEXT_FRAME_SLICE_KEYS = ["text", "startFrame", "endFrame"] as const;

/** The exact text frame slice keys shared by the Host bridge and the browser playback client validators. */
/** @public */
export type VoicePlaybackTextFrameSliceKey = (typeof VOICE_PLAYBACK_TEXT_FRAME_SLICE_KEYS)[number];

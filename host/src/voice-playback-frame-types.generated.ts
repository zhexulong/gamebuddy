// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-playback-frame-types.v1.json --write
export const VOICE_PLAYBACK_FRAME_TYPES = ["data", "cancel", "end"] as const;

/** The GBPB Voice playback frame types shared by the Host bridge and the browser playback client. */
/** @public */
export type VoicePlaybackFrameType = (typeof VOICE_PLAYBACK_FRAME_TYPES)[number];

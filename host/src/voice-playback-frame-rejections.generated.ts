// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-playback-frame-rejections.v1.json --write
export const VOICE_PLAYBACK_FRAME_REJECTIONS = [
  "frame_too_short",
  "magic_mismatch",
  "version_unsupported",
  "frame_type_unsupported",
  "numeric_range",
  "speech_job_id_invalid",
  "payload_length_mismatch",
  "odd_payload_length",
  "control_frame_payload_present",
  "epoch_mismatch",
  "speech_job_id_mismatch",
  "sequence_mismatch",
] as const;

/** The closed GBPB Voice playback frame rejection reasons shared by the Host bridge and the browser playback client. */
/** @public */
export type VoicePlaybackFrameRejection = (typeof VOICE_PLAYBACK_FRAME_REJECTIONS)[number];

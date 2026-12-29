// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-provider-tts-modes.v1.json --write
export const VOICE_PROVIDER_TTS_MODES = ["builtin_mimo", "openai_compatible", "local"] as const;

/** The closed TTS provider modes accepted by the Host voice provider store and mirrored by the browser settings surface. */
/** @public */
export type TavernVoiceProviderTtsModeV1 = (typeof VOICE_PROVIDER_TTS_MODES)[number];

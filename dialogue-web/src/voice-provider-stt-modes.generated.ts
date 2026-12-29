// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-provider-stt-modes.v1.json --write
export const VOICE_PROVIDER_STT_MODES = ["builtin_groq", "local_sensevoice", "openai_compatible", "local"] as const;

/** The closed STT provider modes accepted by the Host voice provider store and mirrored by the browser settings surface. */
/** @public */
export type TavernVoiceProviderSttModeV1 = (typeof VOICE_PROVIDER_STT_MODES)[number];

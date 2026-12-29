// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-provider-tts-modes.v1.json --write
import { type Static, Type } from "typebox";

/** The closed TTS provider modes accepted by the Host voice provider store and mirrored by the browser settings surface. */
export const TavernVoiceProviderTtsModeV1Schema = Type.Union([
  Type.Literal("builtin_mimo"),
  Type.Literal("openai_compatible"),
  Type.Literal("local"),
]);
/** @public */
export type TavernVoiceProviderTtsModeV1 = Static<typeof TavernVoiceProviderTtsModeV1Schema>;

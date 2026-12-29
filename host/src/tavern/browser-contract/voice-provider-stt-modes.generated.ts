// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-provider-stt-modes.v1.json --write
import { type Static, Type } from "typebox";

/** The closed STT provider modes accepted by the Host voice provider store and mirrored by the browser settings surface. */
export const TavernVoiceProviderSttModeV1Schema = Type.Union([
  Type.Literal("builtin_groq"),
  Type.Literal("local_sensevoice"),
  Type.Literal("openai_compatible"),
  Type.Literal("local"),
]);
/** @public */
export type TavernVoiceProviderSttModeV1 = Static<typeof TavernVoiceProviderSttModeV1Schema>;

// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/voice-playback-terminal-statuses.v1.json --write
import { type Static, Type } from "typebox";

/** The closed playback terminal statuses the Host observe schema and the browser playback client agree on. */
export const TavernVoicePlaybackTerminalStatusV1Schema = Type.Union([
  Type.Literal("not_accepted"),
  Type.Literal("completed"),
  Type.Literal("cancelled"),
  Type.Literal("failed_before_side_effect"),
  Type.Literal("unknown_after_admission"),
  Type.Literal("quarantined"),
]);
/** @public */
export type TavernVoicePlaybackTerminalStatusV1 = Static<typeof TavernVoicePlaybackTerminalStatusV1Schema>;

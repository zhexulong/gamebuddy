// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/chat-event-stream-resync-reasons.v1.json --write
import { type Static, Type } from "typebox";

/** The four closed reasons the Chat browser SSE channel emits a stream.resync_required frame. */
export const BrowserEventResyncReasonV1Schema = Type.Union([
  Type.Literal("gap"),
  Type.Literal("epoch_changed"),
  Type.Literal("restart"),
  Type.Literal("ambiguous_cursor"),
]);
/** @public */
export type BrowserEventResyncReasonV1 = Static<typeof BrowserEventResyncReasonV1Schema>;

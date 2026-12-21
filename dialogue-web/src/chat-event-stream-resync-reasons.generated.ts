// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/chat-event-stream-resync-reasons.v1.json --write
export const RESYNC_REASONS = ["gap", "epoch_changed", "restart", "ambiguous_cursor"] as const;

/** The four closed reasons the Chat browser SSE channel emits a stream.resync_required frame. */
/** @public */
export type ChatResyncReasonV1 = (typeof RESYNC_REASONS)[number];

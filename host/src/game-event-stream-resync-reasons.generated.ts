// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/game-event-stream-resync-reasons.v1.json --write
export const GAME_EVENT_STREAM_RESYNC_REASONS = ["gap", "epoch_changed", "ambiguous_cursor"] as const;

/** The three closed reasons the Game browser SSE channel emits a stream_resync_required frame. */
/** @public */
export type GameResyncReason = (typeof GAME_EVENT_STREAM_RESYNC_REASONS)[number];

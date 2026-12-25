// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/chat-lifecycle-statuses.v1.json --write
export const CHAT_LIFECYCLE_STATUSES = ["active", "archived", "trashed"] as const;

/** @public */
export type ChatLifecycleStatus = (typeof CHAT_LIFECYCLE_STATUSES)[number];

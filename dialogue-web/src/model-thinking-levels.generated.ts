// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/model-thinking-levels.v1.json --write
export const CONNECTION_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** The thinking levels the embedded runtime accepts and the browser connection panel advertises. */
/** @public */
export type TavernConnectionThinkingLevelV1 = (typeof CONNECTION_THINKING_LEVELS)[number];

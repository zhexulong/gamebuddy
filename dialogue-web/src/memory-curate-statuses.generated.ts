// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/tavern-memory-curate-statuses.v1.json --write
export const MEMORY_CURATE_STATUSES = ["completed", "not_applicable", "busy", "unavailable", "failed"] as const;

/** The five outcomes a memory curate request reports to the browser, owned by the Tavern browser contract's curate status union. */
/** @public */
export type TavernMemoryCurateStatusV1 = (typeof MEMORY_CURATE_STATUSES)[number];

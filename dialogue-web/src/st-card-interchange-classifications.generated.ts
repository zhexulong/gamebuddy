// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/st-card-interchange-classifications.v1.json --write
export const ST_CARD_INTERCHANGE_CLASSIFICATIONS = [
  "accepted_typed",
  "dropped_unsupported",
  "rejected_invalid",
] as const;

/** How Tavern interchange import/export classifies each field in chat JSONL and world-book interchange payloads. */
/** @public */
export type StCardInterchangeClassification = (typeof ST_CARD_INTERCHANGE_CLASSIFICATIONS)[number];

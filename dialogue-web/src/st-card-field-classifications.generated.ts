// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/st-card-field-classifications.v1.json --write
export const ST_CARD_FIELD_CLASSIFICATIONS = [
  "accepted_typed",
  "preserved_opaque",
  "dropped_unsupported",
  "rejected_invalid",
] as const;

/** How the inert ST-card importer and compatibility manifest classify each incoming raw card field. */
/** @public */
export type StCardFieldClassification = (typeof ST_CARD_FIELD_CLASSIFICATIONS)[number];

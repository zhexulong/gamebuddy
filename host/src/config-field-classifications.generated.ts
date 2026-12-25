// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/config-field-classifications.v1.json --write
export const CONFIG_FIELD_CLASSIFICATIONS = [
  "player_setting",
  "runtime_binding",
  "fixture_only",
  "deployment_only",
] as const;

/** The four classes every configuration field belongs to, and nowhere else. */
/** @public */
export type ConfigFieldClassification = (typeof CONFIG_FIELD_CLASSIFICATIONS)[number];

// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/observe-scene-truncation-reasons.v1.json --write
export const OBSERVE_SCENE_TRUNCATION_REASONS = ["maximum_affordances", "payload_limit", "ground_limit"] as const;

/** Why an `observe_scene` result was truncated: the closed wire set `truncatedReason` carries. */
/** @public */
export type ObserveSceneTruncationReason = (typeof OBSERVE_SCENE_TRUNCATION_REASONS)[number];

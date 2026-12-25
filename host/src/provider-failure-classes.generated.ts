// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/provider-failure-classes.v1.json --write
export const PROVIDER_FAILURE_CLASSES = [
  "credential_rejected",
  "model_not_served",
  "rate_limited",
  "context_overflow",
  "endpoint_unreachable",
] as const;

/** The closed set of classified provider failure causes published to the browser when a turn fails. */
/** @public */
export type ProviderFailureClass = (typeof PROVIDER_FAILURE_CLASSES)[number];

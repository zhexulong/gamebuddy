// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/deployment-manifest-top-level-keys.v1.json --write
export const DEPLOYMENT_MANIFEST_TOP_LEVEL_KEYS = [
  "schemaVersion",
  "topology",
  "runtimeRoot",
  "principal",
  "bootstrapOperationId",
  "authorityGeneration",
] as const;

/** The exact top-level keys a Host deployment manifest must carry, and no others. */
/** @public */
export type DeploymentManifestTopLevelKey = (typeof DEPLOYMENT_MANIFEST_TOP_LEVEL_KEYS)[number];

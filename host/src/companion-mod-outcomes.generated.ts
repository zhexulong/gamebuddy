// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/companion-mod-deployment-outcomes.v1.json --write
export const COMPANION_GAME_MOD_DEPLOYMENT_OUTCOMES = [
  "companion-mod-current",
  "companion-mod-installed",
  "companion-mod-updated",
  "companion-mod-game-not-found",
  "companion-mod-choice-required",
  "companion-mod-unavailable",
  "companion-mod-game-installation-not-found",
  "companion-mod-smapi-not-installed",
  "companion-mod-mods-directory-missing",
  "companion-mod-mods-directory-not-writable",
  "companion-mod-existing-mod-version-requires-consent",
  "companion-mod-foreign-mod-present",
  "companion-mod-installed-mod-manifest-unreadable",
  "companion-mod-package-invalid",
  "companion-mod-deployment-incomplete",
] as const;

/** The closed set of outcomes emitted by companion Mod deployment across launcher, lifecycle, contract, and browser UI. */
/** @public */
export type CompanionGameModDeploymentOutcome = (typeof COMPANION_GAME_MOD_DEPLOYMENT_OUTCOMES)[number];

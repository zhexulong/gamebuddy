// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/companion-mod-deployment-outcomes.v1.json --write
import { type Static, Type } from "typebox";

/** The closed set of outcomes emitted by companion Mod deployment across launcher, lifecycle, contract, and browser UI. */
export const CompanionModOutcome = Type.Union([
  Type.Literal("companion-mod-current"),
  Type.Literal("companion-mod-installed"),
  Type.Literal("companion-mod-updated"),
  Type.Literal("companion-mod-game-not-found"),
  Type.Literal("companion-mod-choice-required"),
  Type.Literal("companion-mod-unavailable"),
  Type.Literal("companion-mod-game-installation-not-found"),
  Type.Literal("companion-mod-smapi-not-installed"),
  Type.Literal("companion-mod-mods-directory-missing"),
  Type.Literal("companion-mod-mods-directory-not-writable"),
  Type.Literal("companion-mod-existing-mod-version-requires-consent"),
  Type.Literal("companion-mod-foreign-mod-present"),
  Type.Literal("companion-mod-installed-mod-manifest-unreadable"),
  Type.Literal("companion-mod-package-invalid"),
  Type.Literal("companion-mod-deployment-incomplete"),
]);
/** @public */
export type CompanionModOutcomeV1 = Static<typeof CompanionModOutcome>;

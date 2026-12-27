// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/brand-icon-variants.v1.json --write
import { type Static, Type } from "typebox";

/** The three player-selectable GameBuddy brand icon variants; core is the default D-0 squircle. */
export const TavernBrandIconVariantV1Schema = Type.Union([
  Type.Literal("core"),
  Type.Literal("dots"),
  Type.Literal("bars"),
]);
/** @public */
export type TavernBrandIconVariantV1 = Static<typeof TavernBrandIconVariantV1Schema>;

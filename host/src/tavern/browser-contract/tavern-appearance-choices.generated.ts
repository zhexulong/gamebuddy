// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/tavern-appearance-choices.v1.json --write
import { type Static, Type } from "typebox";

/** The three appearance choices this browser paints itself in; system follows the operating system. */
export const TavernAppearanceChoiceV1Schema = Type.Union([
  Type.Literal("system"),
  Type.Literal("light"),
  Type.Literal("dark"),
]);
/** @public */
export type TavernAppearanceChoiceV1 = Static<typeof TavernAppearanceChoiceV1Schema>;

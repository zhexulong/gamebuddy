// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/turn-terminal-failure-reasons.v1.json --write
import { type Static, Type } from "typebox";

/** The four closed problemCode values a failed Chat turn can carry across the store, wire contract, and browser UI. */
export const BrowserTurnProblemCodeV1Schema = Type.Union([
  Type.Literal("interrupted"),
  Type.Literal("no_visible_presentation"),
  Type.Literal("runtime_unavailable"),
  Type.Literal("storage_unavailable"),
]);
/** @public */
export type BrowserTurnProblemCodeV1 = Static<typeof BrowserTurnProblemCodeV1Schema>;

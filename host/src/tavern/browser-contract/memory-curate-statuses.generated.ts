// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/tavern-memory-curate-statuses.v1.json --write
import { type Static, Type } from "typebox";

/** The five outcomes a memory curate request reports to the browser, owned by the Tavern browser contract's curate status union. */
export const TavernMemoryCurateStatusV1Schema = Type.Union([
  Type.Literal("completed"),
  Type.Literal("not_applicable"),
  Type.Literal("busy"),
  Type.Literal("unavailable"),
  Type.Literal("failed"),
]);
/** @public */
export type TavernMemoryCurateStatusV1 = Static<typeof TavernMemoryCurateStatusV1Schema>;

// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/tavern-navigation-item-ids.v1.json --write
import { type Static, Type } from "typebox";

/** The three primary tavern navigation item identifiers declared by the browser contract and live gates. */
export const NavigationItemId = Type.Union([Type.Literal("chat"), Type.Literal("memory"), Type.Literal("characters")]);
/** @public */
export type TavernBrowserNavigationItemIdV1 = Static<typeof NavigationItemId>;

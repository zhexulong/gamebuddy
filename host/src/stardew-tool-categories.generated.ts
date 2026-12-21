// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/stardew-tool-categories.v1.json --write
export const STARDEW_TOOL_CATEGORIES = [
  "axe",
  "pickaxe",
  "hoe",
  "watering_can",
  "fishing_rod",
  "weapon",
  "scythe",
  "shears",
  "milk_pail",
  "pan",
  "lantern",
  "raft",
] as const;

/** The twelve canonical tool categories published by the Mod and accepted by the Host wire. */
/** @public */
export type StardewToolCategory = (typeof STARDEW_TOOL_CATEGORIES)[number];

// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/game-adapter-capabilities.v1.json --write
export const GAME_ADAPTER_CAPABILITIES = [
  "install",
  "session",
  "action",
  "observation",
  "speech",
  "settings",
  "presentation",
] as const;

/** The game adapter extension capabilities shared between Host validation and dialogue-web. */
/** @public */
export type GameAdapterCapability = (typeof GAME_ADAPTER_CAPABILITIES)[number];

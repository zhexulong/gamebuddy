// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/production-game-task-ready-keys.v1.json --write
export const PRODUCTION_GAME_TASK_READY_KEYS = [
  "gameSessionId",
  "kind",
  "nonceSha256",
  "piSessionId",
  "schema",
  "surface",
] as const;

/** The six exact IPC frame keys of the production game task ready signal shared by the Host ingress parser and operational gate runner. */
/** @public */
export type ProductionGameTaskReadyKey = (typeof PRODUCTION_GAME_TASK_READY_KEYS)[number];

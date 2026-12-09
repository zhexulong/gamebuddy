/**
 * The Stardew browser contract's problem vocabulary: the codes the game surface can return, the clause each cause gets, and the
 * sentence each code reads as.
 *
 * WHY IT IS A PACKAGE AND NOT A CONSTANT IN THE FRONT END. `dialogue-web/src` is the product shell and is meant to be game
 * agnostic: it renders whatever surface is bound. It carried thirty `stardew_*` literals anyway - eighteen in
 * `composed-problem-view.ts`, eight in `composed-reference-game-browser-api.ts`, and four in two components that compare one
 * code by name - so a second game's vocabulary had nowhere to go, and renaming a Stardew code meant editing the shell. The
 * codes belong to the game that emits them; `dialogue-web` reads this table and renders whatever it says.
 *
 * WHAT STAYS IN THE SHELL: the sentence functions themselves (they resolve `Messages`, which is the shell's own catalogue) and
 * the exhaustiveness proof (`Record<GameProblemCode, GameProblemView>`). This module names the rows; the shell says the words.
 */

/** The problem codes the Stardew arm of the browser contract can return, in the order the contract lists them. */
export const STARDEW_PROBLEM_CODES = Object.freeze([
  "stardew_cabin_choice_stale",
  "stardew_manifest_handoff_uncertain",
  "stardew_settings_revision_conflict",
  "stardew_player_host_exited",
  "stardew_player_host_cabin_missing",
  "stardew_bootstrap_registration_held",
  "stardew_game_create_world_held_by_player",
  "stardew_game_create_slot_held_by_earlier_attempt",
] as const);

export type StardewProblemCode = (typeof STARDEW_PROBLEM_CODES)[number];

/**
 * The bounded coordinator causes that say which step failed, and the catalogue key of the clause a player reads instead of the
 * name. `player-vocabulary` witnesses every key against `host/src`: an entry whose cause leaves the tree goes red instead of
 * lingering as a sentence for a fault that can no longer happen.
 */
export const STARDEW_GAME_CAUSE_LABEL_KEYS: Readonly<Record<string, string>> = Object.freeze({
  stardew_contained_player_host_launch_failed: "gameCauseContainedPlayerHostLaunchFailed",
  stardew_contained_ai_client_launch_failed: "gameCauseContainedAiClientLaunchFailed",
  stardew_player_host_launch_failed: "gameCausePlayerHostLaunchFailed",
  stardew_player_host_launch_runtime_unavailable: "gameCauseLaunchRuntimeUnavailable",
  stardew_native_launch_plan_executable_invalid: "gameCauseLaunchExecutableInvalid",
  stardew_cabin_handoff_unavailable: "gameCauseCabinHandoffUnavailable",
  stardew_player_host_cabin_unavailable: "gameCauseCabinUnavailable",
  stardew_cabin_publication_uncertain: "gameCauseCabinPublicationUncertain",
  stardew_game_create_world_held_by_player_resume_required: "gameCauseWorldHeldByPlayer",
  stardew_game_create_slot_holder_not_proven_gone: "gameCauseSlotHolderNotGone",
});

/**
 * Each code's own meaning, which the game panel needs: `refused` is "the Host stated it did not run the command", `unsettled`
 * is "the effect is unknown". A per-operation line that says "the result is uncertain" is true after a transport failure and
 * false after `unauthorized` or `idempotency_conflict`.
 *
 * `sentenceKey` names the shell's own sentence function; the shell resolves it against its catalogue, so no wording lives here.
 */
export const STARDEW_PROBLEM_VIEW_ROWS: Readonly<
  Record<StardewProblemCode, Readonly<{ outcome: "refused" | "unsettled"; sentenceKey: string }>>
> = Object.freeze({
  stardew_cabin_choice_stale: Object.freeze({ outcome: "refused", sentenceKey: "gameCabinChoiceStale" }),
  stardew_manifest_handoff_uncertain: Object.freeze({ outcome: "unsettled", sentenceKey: "gameHandoffUncertain" }),
  stardew_settings_revision_conflict: Object.freeze({ outcome: "refused", sentenceKey: "revisionConflict" }),
  stardew_player_host_exited: Object.freeze({ outcome: "refused", sentenceKey: "gamePlayerHostExited" }),
  stardew_player_host_cabin_missing: Object.freeze({ outcome: "refused", sentenceKey: "gameCabinMissing" }),
  stardew_bootstrap_registration_held: Object.freeze({ outcome: "refused", sentenceKey: "gameRegistrationHeld" }),
  stardew_game_create_world_held_by_player: Object.freeze({ outcome: "refused", sentenceKey: "gameCreateWorldHeldByPlayer" }),
  stardew_game_create_slot_held_by_earlier_attempt: Object.freeze({
    outcome: "refused",
    sentenceKey: "gameCreateSlotHeldByEarlierAttempt",
  }),
});

/**
 * The codes a component compares by name rather than by reading the table: the two the game panel branches on, and the cause the
 * setup panel looks for. Named here so the shell does not spell them.
 */
export const STARDEW_NAMED_CODES = Object.freeze({
  cabinMissing: "stardew_player_host_cabin_missing",
  cabinChoiceStale: "stardew_cabin_choice_stale",
  settingsRevisionConflict: "stardew_settings_revision_conflict",
  bootstrapRegistrationUnavailable: "stardew_bootstrap_registration_unavailable",
});

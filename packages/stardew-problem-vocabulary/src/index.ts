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
export const STARDEW_PROBLEM_CODES = [
  // source-expiry: wave3-problem-vocabulary-split
  "stardew_settings_revision_conflict",
] as const;

export type StardewProblemCode = (typeof STARDEW_PROBLEM_CODES)[number];

/**
 * The bounded coordinator causes that say which step failed, and the catalogue key of the clause a player reads instead of the
 * name. `player-vocabulary` witnesses every key against `host/src`: an entry whose cause leaves the tree goes red instead of
 * lingering as a sentence for a fault that can no longer happen.
 */
export const STARDEW_GAME_CAUSE_LABEL_KEYS: Readonly<Record<string, string>> = Object.freeze({});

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
  stardew_settings_revision_conflict: Object.freeze({ outcome: "refused", sentenceKey: "revisionConflict" }),
});

/**
 * The codes a component compares by name rather than by reading the table: the two the game panel branches on, and the cause the
 * setup panel looks for. Named here so the shell does not spell them.
 */
export const STARDEW_NAMED_CODES = Object.freeze({
  settingsRevisionConflict: "stardew_settings_revision_conflict",
});

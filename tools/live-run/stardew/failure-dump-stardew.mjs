/**
 * The game-facing half of the failure dump: the same producers, with this game's facing vocabulary.
 *
 * `tools/lib/failure-dump.mjs` is generic on purpose - `check-tools-boundaries` refuses a `tools/lib/` module that reaches
 * into a game-facing generated module (`generic-tools-must-not-depend-on-game-tools`) - so the producers take the facing
 * names as an argument and the caller supplies them. This module is that caller for Stardew runs, which keeps the
 * vocabulary in one place instead of at every `buildFailureSnapshot` call site.
 */
import { STARDEW_FACING_DIRECTIONS } from "../../stardew-facing-directions.generated.mjs";
import { buildFailureSnapshot } from "../../lib/failure-dump.mjs";

export { buildReproPlan, classifyFailure } from "../../lib/failure-dump.mjs";

/** `buildFailureSnapshot` with the engine's own facing mapping (`0: up … 3: left`), so a dump names the direction. */
export function buildStardewFailureSnapshot(input = {}) {
  return buildFailureSnapshot({ ...input, facingNames: STARDEW_FACING_DIRECTIONS });
}

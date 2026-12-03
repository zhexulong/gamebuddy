/**
 * HOW LONG A TURN MAY GO UNANSWERED BEFORE THE LANE CALLS IT SILENT.
 *
 * <p>
 * ONE constant for both Game live lanes, because the two harnesses ask the same question of the same model and answering it
 * with two different numbers made a run-to-run comparison meaningless: the single lane waited 45s and the paired lane
 * waited 150s, measured 2026-11-30 (`paired-verify-59`) as the largest avoidable block in a paired day - the paired day
 * spent 12.2 minutes of wall clock on 11 in-game hours while the single lane spent 5.8 minutes on ~18, and three of the
 * waits per day were turns that had already been answered within the window.
 * </p>
 *
 * <p>
 * THE SHORT WINDOW IS ONLY SAFE BECAUSE A LATE ANSWER IS NO LONGER A LOST ONE. Both lanes re-read the turn's own records
 * after the window closes and report `companion_answered_late:<ms>` with her words, so a slow turn costs a named reading
 * rather than the answer. Before that, a short window would have manufactured silence.
 * </p>
 *
 * <p>
 * THE VALUE IS A WAIT, NOT A BUDGET, AND IT IS MEASURED RATHER THAN INHERITED. The single lane's 45s was the first
 * number imported, and `paired-verify-60` promptly showed the cost: `turn-initiative-split` answered
 * `companion_never_answered:45000` while the same day's turn was still working. Measured reply latencies (`insidePi`)
 * across `paired-verify-54/55/60` run 14.5-92.5s, and a SeedShop shopping turn with a 72s provider tail in paired live
 * reached 128.2s (`turn-initiative-split` arrived 269ms after 100s closed) while fast replies still return in 5-17s.
 * So the window is 150s, and the environment can move it for an experiment without editing either lane.
 * </p>
 */
export const DIALOGUE_REPLY_WINDOW_MS = Number(process.env.GAMEBUDDY_DIALOGUE_REPLY_WINDOW_MS ?? 240_000);

/**
 * The same window, for a caller that must not exceed a slice's own remaining budget.
 *
 * @param budgetMs The slice's remaining wall-clock budget.
 * @returns The reply window, clamped to the budget.
 */
export function replyWindowWithin(budgetMs) {
  return Math.max(0, Math.min(budgetMs, DIALOGUE_REPLY_WINDOW_MS));
}

/**
 * Whether an action's own tool survives a plan-builder surface.
 *
 * <p>
 * A surface that carries the builder replaces the flat per-action tools for EXACTLY the actions its vocabulary
 * carries - one builder method per plannable action, so a second spelling of the same act is a one-step tool beside
 * it. An action the plan really cannot carry therefore keeps its own tool, because the plan is not a route it has.
 * </p>
 *
 * <p>
 * WHICH VOCABULARY IS THE AUTHORITY. The kernel used to read two declarations here: this rule and the expression-only
 * list, because an emote is one step by nature and a plan would make a gesture queue behind the work steps in front of
 * it. It reads ONE now - the plan vocabulary the caller passes - because that vocabulary already answers both:
 * `planActionsFromRegistrations` drops every expression-only action by the game's own declaration before a caller can
 * see the set (`body-program-script.ts`), so every action the plan cannot carry is absent from `planActionIds`. The
 * second clause could only re-state a fact this set already carries, and `game-surface-prompt-floor.test.ts` fails if
 * this layer decides expression for itself again.
 * </p>
 */
export function keepsOwnToolOnPlanSurface(actionId: string | null, planActionIds: ReadonlySet<string>): boolean {
  // A tool the adapter does not publish as an action is not part of the plan surface's replacement at all.
  if (actionId === null) return true;
  return !planActionIds.has(actionId);
}

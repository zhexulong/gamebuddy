import { PLAN_ACTION_LIFECYCLES } from "../../../plan-lifecycles/plan-action-lifecycles.js";
import { isExpressionOnlyAction } from "./action-registry.js";

/**
 * The expression-only action whose production compiler still accepts one atomic builder method.
 *
 * The advertised plan vocabulary excludes every `EXPRESSION_ONLY_ACTION_IDS` member so a gesture keeps its own tool
 * route, but a one-node program slice compiled through the production compiler still writes
 * `builder.express_emote({ emote })`. Its registered declaration is kept beside the frozen vocabulary rather than in it,
 * so `compilePlanScript` can compile that atomic call without the model being advertised a second route to the gesture.
 */
const EXPRESS_EMOTE_ACTION_ID = "express_emote";

const ATOMIC_PLAN_ACTIONS_BY_VOCABULARY = new WeakMap<readonly object[], readonly object[]>();

function isAtomicPlanActionId(actionId: string): boolean {
  return actionId === EXPRESS_EMOTE_ACTION_ID && isExpressionOnlyAction(actionId);
}

/** Build the advertised plan vocabulary while retaining the atomic builder declarations the compiler also accepts. */
export function planActionsWithAtomicBuilder<
  T extends { actionId: string },
  R extends { actionId: string; lifecycle: string; kind: string },
>(
  registrations: readonly R[],
  buildAction: (registration: R) => T | undefined,
  stepUndoneActionIds: readonly string[],
): readonly T[] {
  const actions: T[] = [];
  const atomicActions: T[] = [];
  for (const registration of registrations) {
    if (!PLAN_ACTION_LIFECYCLES.includes(registration.lifecycle) || registration.kind !== "execution") continue;
    const atomic = isAtomicPlanActionId(registration.actionId);
    if (isExpressionOnlyAction(registration.actionId) && !atomic) continue;
    if (stepUndoneActionIds.includes(registration.actionId)) continue;
    const action = buildAction(registration);
    if (action === undefined) continue;
    if (atomic) atomicActions.push(action);
    else actions.push(action);
  }
  const vocabulary = Object.freeze(actions);
  ATOMIC_PLAN_ACTIONS_BY_VOCABULARY.set(vocabulary, Object.freeze(atomicActions));
  return vocabulary;
}

/** The vocabulary `compilePlanScript` compiles against: the advertised actions plus any atomic methods kept beside them. */
export function planCompilerActions<T extends { actionId: string }>(actions: readonly T[]): readonly T[] {
  const atomic = ATOMIC_PLAN_ACTIONS_BY_VOCABULARY.get(actions) as readonly T[] | undefined;
  if (atomic === undefined || atomic.length === 0) return actions;
  const present = new Set(actions.map((action) => action.actionId));
  const missing = atomic.filter((action) => !present.has(action.actionId));
  return missing.length === 0 ? actions : Object.freeze([...actions, ...missing]);
}

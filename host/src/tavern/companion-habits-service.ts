/**
 * THE PLAYER'S OWN SWITCHES on the habits a card gave her.
 *
 * <p>
 * WHAT IS WRITTEN AND WHAT IS NOT. The card's rules stay exactly what the card wrote - the card export writes them back -
 * and this writes only the OVERRIDE: the ids (`behaviourHookId`) the player switched off. Restoring the card's own set
 * removes the override entirely rather than storing an empty list, so a continuity that never switched anything reads as a
 * card that was never touched.
 * </p>
 * <p>
 * THE REVISION IS THE BROWSER'S. An edit against a revision the panel did not see is refused by name, exactly as her
 * directive and her examples are: two panels open on the same companion would otherwise silently overwrite each other.
 * </p>
 */
import { type ActionPolicyCatalogue, actionPolicyCatalogue } from "../action-policy/action-policy.js";
import {
  cancelSafeHookActionIdsFromAdapters,
  effectiveBehaviourHooks,
  listBehaviourHabits,
  validateBehaviourHooks,
} from "../behaviour-hooks.js";
import type { IdentityProfile } from "../identity-profile.js";
import { type CompanionProfileBindingRefresh, writeMountedIdentityProfile } from "./mounted-identity-profile-write.js";

export type CompanionHabitsProjection = Readonly<{
  /** False when this card gave her nothing she acts on by herself, or when what it gave is not a valid table. */
  present: boolean;
  items: readonly Readonly<{ id: string; text: string; disabled: boolean }>[];
  staleDisabledIds: readonly string[];
}>;

/**
 * The habit list, projected the way the PUSH judges it: the composed game's own adapters decide what a hook may name, so
 * a card whose hooks are invalid produces NO list rather than a list of things that will never happen.
 *
 * The adapters arrive through the installed action-policy catalogue: they are the game's declarations, and this file is
 * the kernel.
 */
export function projectCompanionHabits(
  profile: IdentityProfile | null,
  catalogue: ActionPolicyCatalogue = actionPolicyCatalogue(),
): CompanionHabitsProjection {
  const verdict = validateBehaviourHooks(profile?.behaviourHooks, {
    cancelSafeActionIds: cancelSafeHookActionIdsFromAdapters(catalogue.adapters),
  });
  if (!verdict.ok)
    return Object.freeze({ present: false, items: Object.freeze([]), staleDisabledIds: Object.freeze([]) });
  const disabled = profile?.disabledBehaviourHooks ?? [];
  const effective = effectiveBehaviourHooks(verdict.hooks, disabled);
  return Object.freeze({
    present: verdict.hooks.length > 0,
    items: listBehaviourHabits(verdict.hooks, disabled),
    staleDisabledIds: effective.staleDisabledIds,
  });
}

export async function updateMountedCompanionHabits(
  input: Readonly<{
    identityProfilePath: string;
    runtimeCwd: string;
    containmentRoot: string;
    identityKey: string;
    expectedProfileRevision: number;
    /** The ids to switch off; an empty list restores the card's own set by removing the override. */
    disabledHookIds: readonly string[];
    refreshThreadBindings: CompanionProfileBindingRefresh;
  }>,
): Promise<Readonly<{ profileRevision: number; disabledHookIds: readonly string[] }>> {
  // SORTED AND DEDUPED ON THE WAY IN, because the set is what it MEANS: two spellings of "these three are off" must not be
  // two different profile identities.
  const requested = Object.freeze(
    [...new Set(input.disabledHookIds.map((id) => id.trim()))].filter((id) => id.length > 0).sort(),
  );

  const written = await writeMountedIdentityProfile({
    identityProfilePath: input.identityProfilePath,
    runtimeCwd: input.runtimeCwd,
    containmentRoot: input.containmentRoot,
    identityKey: input.identityKey,
    expectedProfileRevision: input.expectedProfileRevision,
    conflict: "companion_habits_conflict",
    bindingUnavailable: "companion_habits_binding_unavailable",
    refreshThreadBindings: input.refreshThreadBindings,
    next(current) {
      const withoutOverrides: Record<string, unknown> = { ...current };
      delete withoutOverrides.disabledBehaviourHooks;
      // THE REVISION ADVANCES HERE: `writeMountedIdentityProfile` writes exactly what this returns, so a next record
      // without a bump would store the switch under the revision the browser already read - and the panel's next save
      // would CAS against a value that never moved.
      const bumped = { ...withoutOverrides, revision: current.revision + 1 };
      if (requested.length === 0) return bumped;
      return { ...bumped, disabledBehaviourHooks: [...requested] };
    },
  });

  return Object.freeze({
    profileRevision: written.revision,
    disabledHookIds: Object.freeze([...(written.disabledBehaviourHooks ?? [])]),
  });
}

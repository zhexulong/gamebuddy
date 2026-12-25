/**
 * The artifact-derived CancelSafe population, which is the SPECIFICATION of what a card rule may name.
 *
 * <p>
 * It lives here rather than in `behaviour-hooks.ts` because production does not read the published artifact at runtime -
 * the coordinator derives the same population from the Host's own adapters (`cancelSafeHookActionIdsFromAdapters`). The
 * artifact half is what a test compares against, so it is where its one caller is.
 * </p>
 */
export type SurfaceActionFacts = Readonly<{
  actionId: string;
  kind?: string;
  effects?: Readonly<{ none?: string }>;
  targetKinds?: readonly string[];
}>;

/**
 * The actions a hook may name, read from the Mod's published surface.
 *
 * A read-only action is excluded by `kind`, an action with any declared effect is excluded by `effects.none`, and the
 * `character_` prefix is what keeps gear writes out. The population is printed by the caller's gate so a shrinking set
 * (a posture whose effects were reclassified) is visible rather than silently smaller.
 */
export function cancelSafeHookActionIds(
  artifact: Readonly<{ actions?: readonly SurfaceActionFacts[] }>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const action of artifact.actions ?? []) {
    if (action.kind !== "execution") continue;
    if (action.effects?.none !== "actor_body_only") continue;
    if (!(action.targetKinds ?? []).some((kind) => kind.startsWith("character_"))) continue;
    ids.add(action.actionId);
  }
  return ids;
}

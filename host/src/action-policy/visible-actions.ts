import {
  type ActionPolicy,
  type ActionPolicyCatalogue,
  type CataloguedActionAdapter,
  type CataloguedActionRegistration,
  DEFAULT_ACTION_POLICY,
} from "./action-policy.js";

/** One action this build can offer: the Host's adapter, carrying the Mod's own registration facts beside it. */
export type CataloguedVisibleAction<
  TAdapter extends CataloguedActionAdapter,
  TRegistration extends CataloguedActionRegistration,
> = TAdapter &
  Readonly<{
    familyId: string;
    identityVersion: number;
    lifecycle: TRegistration["lifecycle"];
    kind: TRegistration["kind"];
    descriptor?: TRegistration["descriptor"];
  }>;

/**
 * Intersect a game's concrete adapters with the Mod's authenticated registration catalogue, its fresh capabilities,
 * and a restrictive policy.
 *
 * <p>
 * The Mod owns registration identity, family, version and lifecycle; the Host contributes presentation plus the
 * concrete adapter, and the game's catalogue contributes every fact that names the game. Two doors admit an action,
 * and both are declared on the action itself: the ordinary one is lifecycle (`admittingLifecycles` means the action
 * already proved itself), and the other is `adapter.declaredExperimental`, which says why an unproved action may be
 * offered and what retires that offer. No predicate opens either door - the declaration check below only ever CLOSES
 * one: measured 2026-11-20, a descriptor predicate admitted exactly the two actions that carry a declaration anyway,
 * a second answer to a question that already had one.
 * </p>
 */
export function visibleActionsFromCatalogue<
  TAdapter extends CataloguedActionAdapter,
  TRegistration extends CataloguedActionRegistration,
>(
  registrations: readonly TRegistration[],
  liveCapabilities: readonly string[],
  catalogue: ActionPolicyCatalogue<TAdapter>,
  policy: ActionPolicy = DEFAULT_ACTION_POLICY,
): readonly CataloguedVisibleAction<TAdapter, TRegistration>[] {
  if (registrations.length === 0 || liveCapabilities.length === 0) return Object.freeze([]);

  const adapters = new Map<string, TAdapter>(catalogue.adapters.map((entry) => [entry.actionId, entry]));
  const admittingLifecycles = new Set(catalogue.admittingLifecycles);
  const live = new Set(liveCapabilities);
  const deniedActions = new Set(policy.deniedActions);
  const deniedFamilies = new Set(policy.deniedFamilies);
  const visible: CataloguedVisibleAction<TAdapter, TRegistration>[] = [];

  for (const registration of registrations) {
    const adapter = adapters.get(registration.actionId);
    const hasAnAdmissionPath =
      admittingLifecycles.has(registration.lifecycle) || adapter?.declaredExperimental !== undefined;
    if (
      adapter === undefined ||
      !adapter.supportedIdentityVersions.includes(registration.identityVersion) ||
      !hasAnAdmissionPath ||
      // The Host mounts an action it may EXECUTE; `kind` is the Mod's own word for that.
      registration.kind !== "execution" ||
      !live.has(adapter.requiredCapability) ||
      deniedActions.has(registration.actionId) ||
      deniedFamilies.has(registration.familyId)
    ) {
      continue;
    }
    // Whichever path admitted it, an action whose mount is derived from the declaration is subject to the
    // completeness gate: `live_verified` records that a run succeeded, it does not guarantee the Mod still sends a
    // usable argument shape.
    if (!catalogue.describesItsMount(registration)) continue;
    visible.push(
      Object.freeze({
        ...adapter,
        familyId: registration.familyId,
        identityVersion: registration.identityVersion,
        lifecycle: registration.lifecycle,
        kind: registration.kind,
        ...(registration.descriptor !== undefined ? { descriptor: registration.descriptor } : {}),
      }),
    );
  }
  return Object.freeze(visible);
}

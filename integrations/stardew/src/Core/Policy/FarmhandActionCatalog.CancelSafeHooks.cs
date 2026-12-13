using System;
using System.Collections.Generic;
using System.Linq;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// THE CANCEL-SAFE HOOK FAMILY: the character body-language actions a card's declarative hooks may launch.
///
/// <para>
/// Derived from the same two catalogue facts the Host uses (<c>host/src/behaviour-hooks.ts</c>): an execution whose
/// declared effect is body-only (<see cref="FarmhandActionEffects.ActorBodyOnly"/>) and whose presentation targets
/// the character (<c>character_*</c>). That pair admits expressions, facing, accompany and postures while refusing gear
/// writes (<c>equip_tool</c>, <c>mount_transport</c>) and every world/destructive action.
/// </para>
/// </summary>
public static partial class FarmhandActionCatalog
{
    private static IReadOnlyList<string>? cancelSafeHookActionIds;

    /// <summary>The catalogue's cancel-safe character expression actions, in catalogue order.</summary>
    public static IReadOnlyList<string> CancelSafeHookActionIds =>
        cancelSafeHookActionIds ??= Registrations
            .Where((registration) =>
                registration.Kind == FarmhandOperationKind.Execution
                && string.Equals(registration.Descriptor?.Effects?.None, FarmhandActionEffects.ActorBodyOnly, StringComparison.Ordinal)
                && (FarmhandActionPresentationCatalog.For(registration.ActionId)?.TargetKinds.Any((kind) =>
                    kind.StartsWith("character_", StringComparison.Ordinal)) == true))
            .Select((registration) => registration.ActionId)
            .ToArray();

    /// <summary>Whether this action is safe for a declarative card behaviour hook to request.</summary>
    public static bool IsCancelSafeHookAction(string actionId) =>
        CancelSafeHookActionIds.Contains(actionId, StringComparer.Ordinal);
}

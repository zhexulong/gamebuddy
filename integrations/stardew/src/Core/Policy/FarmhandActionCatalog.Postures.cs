using System;
using System.Collections.Generic;
using System.Linq;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// THE POSTURE FAMILY: the actions that decide where the body sits, stands or holds, and therefore the ones whose own
/// admission must NOT release the posture it is about to change.
///
/// <para>
/// WHY IT IS DERIVED. The one-frame yield in <c>ExecutionAdmission.Admit</c> releases a seated body before any request
/// that wants it to work. That rule must not fire for the request that IS the posture change, or <c>stand_up</c> would
/// stand the body up and then refuse itself with <c>stand_up_not_sitting</c>. The population is read from the catalogue's
/// own postconditions - an action whose native postcondition is <c>seated</c>, <c>stood_up</c> or <c>item_held_up</c> is
/// the posture family - so a fourth posture joins by declaring its postcondition rather than by being added here.
/// </para>
/// </summary>
public static partial class FarmhandActionCatalog
{
    /// <summary>The postcondition names that make an action a posture, as the registrations spell them.</summary>
    private static readonly IReadOnlySet<string> PosturePostconditions =
        new HashSet<string>(StringComparer.Ordinal) { "seated", "stood_up", "item_held_up" };

    private static IReadOnlyList<string>? postureActionIds;

    /// <summary>The catalogue's posture actions, in catalogue order.</summary>
    public static IReadOnlyList<string> PostureActionIds =>
        postureActionIds ??= Registrations
            .Where((registration) => PosturePostconditions.Contains(registration.Descriptor?.Postcondition ?? string.Empty))
            .Select((registration) => registration.ActionId)
            .ToArray();

    /// <summary>Whether this action decides the body's own posture.</summary>
    public static bool IsPostureAction(string actionId) => PostureActionIds.Contains(actionId, StringComparer.Ordinal);
}

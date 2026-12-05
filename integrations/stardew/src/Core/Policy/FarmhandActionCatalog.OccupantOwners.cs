using System;
using System.Collections.Generic;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// THE CATALOGUE READ FROM THE TILE'S SIDE: what stands there names the action that removes it.
///
/// <para>
/// WHY THIS IS NOT IN `FarmhandActionDefinitions`. That file is under a line ratchet and it holds the registrations; a
/// lookup that only walks them belongs beside the other derived readings, not inside the declaration block it reads. This
/// partial exists for the same reason `FarmhandActionCatalog.CallerIntents` does: one cohesive question, one file, and the
/// ratchet stays where it was.
/// </para>
/// </summary>
public static partial class FarmhandActionCatalog
{
    /// <summary>
    /// The actions whose own <c>Clears</c> declaration names this occupant, joined for one code token, or null when nobody
    /// clears it.
    ///
    /// <para>
    /// THE OTHER DIRECTION OF THE SAME DECLARATION. A refusal says what the tile CARRIES (<c>found=twig</c>) and what the
    /// action it was aimed at expects (<c>expected=stump+hollow_log+…</c>), and a caller holding those two words still has to
    /// guess which action owns the thing that is there. MEASURED `multiplayer-loop-5b8e09e7`: two `break_resource_clump`
    /// refusals over twigs, after which her own notes weigh `sweep_scythe`, `cut_weeds`, `chop_tree` and
    /// `remove_placed_item` and abandon both tiles - the tile stayed unsown and the day missed its declaration by two.
    /// </para>
    /// <para>
    /// BUILT FROM <see cref="Registrations"/>, never from a table beside it: a new action that starts clearing a kind is
    /// named here the moment its descriptor says so, and an action that stops is dropped the same way.
    /// </para>
    /// </summary>
    public static string? ActionsClearingOccupant(string? occupantKind)
    {
        if (string.IsNullOrEmpty(occupantKind)) return null;
        List<string> callers = new();
        foreach (FarmhandActionRegistration registration in Registrations)
        {
            FarmhandClearingDeclaration? clears = registration.Descriptor?.Clears;
            if (clears is null || !clears.Occupants.Contains(occupantKind)) continue;
            if (!callers.Contains(registration.ActionId)) callers.Add(registration.ActionId);
        }
        return callers.Count == 0 ? null : string.Join("+", callers);
    }
}

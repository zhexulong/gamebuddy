using System.Collections.Generic;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;

namespace GameBuddy.Stardew;

/// <summary>
/// WHAT A LANDED SCYTHE SWING IS WORTH, decided from the arc the engine actually swept.
///
/// <para>
/// A scythe is the one tool whose whole effect the engine already runs itself: `MeleeWeapon.DoDamage` is evaluated seven times per swing
/// (`MeleeWeapon.cs:1246-1305` for the tick that arms it, `Farmer.cs:6599-6611` for each sword-swipe frame), and the rectangle comes from
/// `getAreaOfEffect` (`MeleeWeapon.cs:694-867`). So the settle reads the arc AFTER those frames and answers what happened, rather than
/// deciding it from a single aimed tile.
/// </para>
///
/// <para>
/// THREE OUTCOMES, not two. A sweep that changed nothing did not land (`sweep_postcondition_unavailable`); a sweep that moved the tile the
/// request named AND every sweepable tile it covered is a cut (`scythe_sweep_cut`); anything else really is partial - the engine's arc
/// reaches behind her as well as in front, and a request that named one tile can come back having cleared some of the others.
/// </para>
/// </summary>
internal static class ScytheSweepSettlement
{
    internal const string Cut = "scythe_sweep_cut";

    internal const string Partial = "scythe_sweep_partial";

    internal const string Unavailable = "sweep_postcondition_unavailable";

    internal static (ExecutionState State, string ReasonCode) Verdict(int changedCount, bool namedMoved, bool everySweepableMoved)
    {
        if (changedCount == 0) return (ExecutionState.Uncertain, Unavailable);
        return namedMoved && everySweepableMoved
            ? (ExecutionState.Succeeded, Cut)
            : (ExecutionState.PartiallySucceeded, Partial);
    }
}

/// <summary>
/// The sweep's own pre-swing reading, carried through the generic slot: the arc the engine will sweep and what stood on each of its tiles.
/// `HashSet&lt;Vector2&gt;` cannot hold this, which is why `LocalManagedSwingSpec.Payload` exists.
/// </summary>
internal sealed record ScytheSweepPayload(
    IReadOnlyList<Vector2> Arc,
    IReadOnlyDictionary<Vector2, MeleeSweepTile> Before,
    Vector2 Named);

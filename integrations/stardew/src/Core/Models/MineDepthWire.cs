namespace GameBuddy.Stardew.Core.Models;

/// <summary>
/// How the engine's mine depth becomes a value the wire may carry.
///
/// <para>
/// THE TWO SIDES OF THIS FIELD DISAGREED AND THE BRIDGE WENT SILENT. <c>Farmer.deepestMineLevel</c> is <c>0</c> on a save
/// nobody has taken into the mine, which is every fresh world. The Host reads the field as the engine's own vocabulary
/// does - level 0 does not exist, and <c>null</c> alone means the surface - so it refuses <c>0</c> as
/// <c>invalid_snapshot:deepestMineLevel</c> and closes the connection. MEASURED <c>multiplayer-loop-5216d7f2</c>
/// (2026-12-07): the AI client joined, the Host published, and the peer disconnected three seconds later, so no fresh
/// save could run a live gate at all.
/// </para>
///
/// <para>
/// THE PRODUCER OWNS THE PROJECTION. Publishing a number the contract says does not exist forces every reader to guess
/// whether <c>0</c> is the surface or a missing read; publishing <c>null</c> states it. Kept here, apart from the snapshot
/// constructor, so the rule is exercisable without a game running.
/// </para>
/// </summary>
public static class MineDepthWire
{
    /// <summary>The depth the wire carries: a reached floor, or <c>null</c> when none has been reached.</summary>
    public static int? DeepestFloor(int deepestMineLevel) => deepestMineLevel >= 1 ? deepestMineLevel : null;
}

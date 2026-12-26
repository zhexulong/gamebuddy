using System.Collections.Generic;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>One farmer standing on this map, as the selection needs them: identity and tile, nothing else.</summary>
public readonly record struct AccompanyCandidate(long Id, int X, int Y);

/// <summary>
/// WHICH FARMER THE `accompany_player` REQUEST MEANS.
///
/// <para>
/// THE QUESTION IS A TILE, THE ANSWER IS A BODY. The wire carries the player's tile as the caller observed it (`x`, `y`),
/// because the snapshot publishes other players as perception facts with no address of their own
/// (`BridgeOtherFarmerTarget` says so in its own declaration). So the Mod resolves that tile to the farmer standing on it,
/// and remembers that farmer's id - because the walk takes time, and the tile is exactly the thing that stops being true
/// while she walks.
/// </para>
///
/// <para>
/// WHY THE BODY IS EXCLUDED BY IDENTITY. A rule that skipped "the first farmer in the list" or "whoever is not
/// <c>Game1.player</c>" names a different person the moment two of them stand together. <c>UniqueMultiplayerID</c> is the
/// engine's own answer to "which body is this", so that is what the lookup keys on.
/// </para>
///
/// <para>
/// WHY THIS LIVES IN CORE, AND WHY IT TAKES PLAIN VALUES. It is pure selection: no native call, no game thread, no state.
/// It takes <see cref="AccompanyCandidate"/> rather than the engine's <c>Farmer</c> because Core does not reference the
/// game assembly - the Mod projects the location's own collection into these three fields, which is also the one place
/// that knows the collection. The alternative was no test at all: the handler that owns the walk needs a running game.
/// </para>
/// </summary>
public static class AccompanyTargetSelection
{
    /// <summary>
    /// The id of the farmer standing on <paramref name="x"/>,<paramref name="y"/> other than <paramref name="bodyId"/>,
    /// or <c>null</c> when nobody is.
    /// </summary>
    public static long? At(IReadOnlyList<AccompanyCandidate> candidates, long bodyId, int x, int y)
    {
        for (int index = 0; index < candidates.Count; index++)
        {
            AccompanyCandidate candidate = candidates[index];
            if (candidate.Id == bodyId) continue;
            if (candidate.X != x || candidate.Y != y) continue;
            return candidate.Id;
        }

        return null;
    }

    /// <summary>Parse a decimal multiplayer player id from <c>expectedPlayerId</c>, or <c>null</c> when malformed.</summary>
    public static long? ParsePlayerId(string? raw) =>
        long.TryParse(
            raw?.Trim(),
            System.Globalization.NumberStyles.Integer,
            System.Globalization.CultureInfo.InvariantCulture,
            out long parsed)
            ? parsed
            : null;

    /// <summary>Resolve a target farmer directly by live multiplayer id (ignoring stale snapshot tiles), excluding the body itself.</summary>
    public static long? ById(IReadOnlyList<AccompanyCandidate> candidates, long bodyId, long targetId)
    {
        if (targetId == bodyId) return null;
        for (int index = 0; index < candidates.Count; index++)
            if (candidates[index].Id == targetId) return targetId;
        return null;
    }

    /// <summary>Single resolution seam for `accompany_player`: prefers `expectedPlayerId` (live id) over `(x, y)` (snapshot tile).</summary>
    public static (long? PlayerId, string? RefusalCode, bool IsDynamic) Resolve(
        IReadOnlyList<AccompanyCandidate> candidates,
        long bodyId,
        string? expectedPlayerId,
        int x,
        int y)
    {
        string? trimmed = string.IsNullOrWhiteSpace(expectedPlayerId) ? null : expectedPlayerId.Trim();
        if (trimmed is null)
        {
            long? byTile = At(candidates, bodyId, x, y);
            return byTile is null ? (null, "accompany_player_no_farmer_at_tile", false) : (byTile, null, false);
        }
        long? parsed = ParsePlayerId(trimmed);
        if (parsed is null) return (null, "invalid_args", true);
        long? byId = ById(candidates, bodyId, parsed.Value);
        return byId is null ? (null, "accompany_player_target_left", true) : (byId, null, true);
    }
}

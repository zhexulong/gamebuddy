namespace GameBuddy.Stardew;

internal static class NavigationWarpLifecycle
{
    /// <summary>
    /// On a multiplayer client, <c>requestLocationInfoFromServer</c> moves <c>player.Position</c> to the destination tile and
    /// clears <c>Game1.currentLocation</c> before the target map arrives over the network. Defer premature warp callbacks until
    /// <c>Game1.currentLocation</c> matches the warped location (and differs from <paramref name="oldLocation"/> unless the active
    /// target expects the same map).
    /// </summary>
    internal static bool ShouldDeferClientWarp(
        bool isClient,
        string? gameCurrentLocation,
        string? oldLocation,
        string? eventNewLocation,
        bool sameLocationTargetAllowed) =>
        isClient
        && (string.IsNullOrEmpty(gameCurrentLocation)
            || string.IsNullOrEmpty(eventNewLocation)
            || !string.Equals(gameCurrentLocation, eventNewLocation, StringComparison.Ordinal)
            || (!sameLocationTargetAllowed && string.Equals(oldLocation, eventNewLocation, StringComparison.Ordinal)));

    internal static void Settle(
        ExecutionManager executions,
        bool isLocalPlayer,
        string? oldLocation,
        string? newLocation,
        int newTileX,
        int newTileY)
    {
        ArgumentNullException.ThrowIfNull(executions);
        executions.CompleteNavigationAfterWarp(
            isLocalPlayer,
            oldLocation,
            newLocation,
            newTileX,
            newTileY);
        executions.CompleteTravelAfterWarp();
        // A plain move is not settled by the warp itself: its native path controller captured the
        // location it was planned against, so a location change releases it by name instead of
        // letting the body keep driving the actor on the old map.
        executions.InvalidateLocalMoveAfterLocationChange(oldLocation, newLocation);
    }
}

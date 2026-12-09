using System.Globalization;
using Microsoft.Xna.Framework;
using StardewValley;

namespace GameBuddy.Stardew;

internal static class WaterTargetDiscovery
{
    internal static IReadOnlyList<BridgeWaterTarget>? Resolve(
        BridgeSnapshot? spatialFamilies,
        IReadOnlyList<string> advertisedCapabilities,
        Farmer player,
        out int omitted)
    {
        if (spatialFamilies is not null)
        {
            omitted = spatialFamilies.WaterTargetsOmitted ?? 0;
            return spatialFamilies.WaterTargets;
        }
        if (!advertisedCapabilities.Contains("fish_here", StringComparer.Ordinal))
        {
            omitted = 0;
            return null;
        }
        return FarmhandTargetDiscovery.DiscoverWaterTargets(player, out omitted);
    }

    internal static IReadOnlyList<BridgeWaterTarget> Discover(Farmer player, out int omitted)
    {
        GameLocation? location = player.currentLocation;
        omitted = 0;
        if (location?.map is null || location.map.Layers.Count == 0 || !location.canFishHere())
            return Array.Empty<BridgeWaterTarget>();
        int width = location.map.Layers[0].LayerWidth;
        int height = location.map.Layers[0].LayerHeight;
        (int X, int Y) actor = ((int)player.Tile.X, (int)player.Tile.Y);
        Func<(int X, int Y), bool> isStandable = tile =>
            StardewBodyController.IsStandableTile(location, player, new Vector2(tile.X, tile.Y))
            && !ExecutionManager.IsWarpBufferTile(location, tile);
        Func<(int X, int Y), bool> isReachable = StardewBodyController.BuildWalkableComponent(location, player) is { } component
            ? tile => component(new Vector2(tile.X, tile.Y))
            : _ => true;
        List<(int X, int Y)> candidates = new();
        for (int y = 0; y < height; y++)
        for (int x = 0; x < width; x++)
        {
            if (!location.isTileFishable(x, y)) continue;
            if (ExecutionManager.SelectToolApproachTile((x, y), actor, isStandable, isReachable) is null)
            {
                omitted += 1;
                continue;
            }
            candidates.Add((x, y));
        }
        return candidates
            .OrderBy(tile => ExecutionManager.ChebyshevDistance(player, tile.X, tile.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Take(ExecutionManager.MaximumWaterTargets)
            .Select(tile => new BridgeWaterTarget(ExecutionManager.BuildWaterTargetId(location, tile.X, tile.Y), tile.X, tile.Y))
            .ToArray();
    }
}

using GameBuddy.Stardew.Core.Models;
using StardewValley;

namespace GameBuddy.Stardew;

internal sealed partial class FarmhandTargetDiscovery
{
    private static IReadOnlyList<TTarget> DiscoverFilteredTreeTargets<TTarget>(
        Farmer player,
        Func<StardewValley.TerrainFeatures.Tree, bool> includeTree,
        Func<GameLocation, int, int, StardewValley.TerrainFeatures.Tree, TTarget> projectTarget)
    {
        GameLocation? location = player.currentLocation;
        if (location is null || string.IsNullOrEmpty(location.NameOrUniqueName) || location.NameOrUniqueName.Length > 256)
            return Array.Empty<TTarget>();

        return ExecutionManager.NearestFirst(location.terrainFeatures.Pairs
            .Where(pair => pair.Value is StardewValley.TerrainFeatures.Tree tree
                && includeTree(tree)
                && IsPublishedTargetTileInRadius(player, (int)pair.Key.X, (int)pair.Key.Y, ExecutionManager.TargetDiscoveryRadius)), player)
            .Take(16)
            .Select(pair => projectTarget(location, (int)pair.Key.X, (int)pair.Key.Y, (StardewValley.TerrainFeatures.Tree)pair.Value))
            .ToArray();
    }

    internal static IReadOnlyList<BridgeWildTreeSaplingTarget> DiscoverWildTreeSaplingTargets(Farmer player) =>
        DiscoverFilteredTreeTargets(
            player,
            static tree => !tree.stump.Value && tree.growthStage.Value < StardewValley.TerrainFeatures.Tree.treeStage,
            static (location, x, y, tree) => new BridgeWildTreeSaplingTarget(
                ExecutionManager.BuildWildTreeSaplingTargetId(location, x, y, tree),
                location.NameOrUniqueName, x, y, tree.treeType.Value, tree.growthStage.Value, tree.health.Value));

    internal static IReadOnlyList<BridgeMossyTreeTarget> DiscoverMossyTreeTargets(Farmer player) =>
        DiscoverFilteredTreeTargets(
            player,
            static tree => !tree.stump.Value && tree.growthStage.Value >= StardewValley.TerrainFeatures.Tree.treeStage && tree.hasMoss.Value && tree.health.Value > 0f,
            static (location, x, y, tree) => new BridgeMossyTreeTarget(
                ExecutionManager.BuildMossyTreeTargetId(location, x, y, tree),
                location.NameOrUniqueName, x, y, tree.treeType.Value, tree.growthStage.Value, tree.hasMoss.Value, tree.tapped.Value));
}

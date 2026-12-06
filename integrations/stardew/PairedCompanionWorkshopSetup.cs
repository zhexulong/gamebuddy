using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

/// <summary>
/// Stages the companion's full multi-pillar starter kit (mine pickaxe/weapon + keg coffee brewing + furnace smelting)
/// and places farm Kegs &amp; Furnace near the FarmHouse outside the Day-1 farming strip.
/// </summary>
internal static class PairedCompanionWorkshopSetup
{
    internal static void GrantAdditionalDayKitItems(Farmer actor, Action<string, Item> give)
    {
        if (!actor.Items.OfType<Pickaxe>().Any())
            give("pickaxe", new Pickaxe());
        if (!actor.Items.OfType<Axe>().Any())
            give("axe", new Axe());
        if (!actor.Items.OfType<MeleeWeapon>().Any(weapon => !weapon.isScythe()))
            give("rusty_sword", ItemRegistry.Create("(W)1", 1));
        if (!HasObjectStack(actor, "(O)388", 30))
            give("wood", ItemRegistry.Create<StardewValley.Object>("(O)388", 30));
        if (!HasObjectStack(actor, "(O)378", 25))
            give("copper", ItemRegistry.Create<StardewValley.Object>("(O)378", 25));
        if (!HasObjectStack(actor, "(O)382", 5))
            give("coal", ItemRegistry.Create<StardewValley.Object>("(O)382", 5));
        if (!HasObjectStack(actor, "(O)433", 10))
            give("coffee_bean", ItemRegistry.Create<StardewValley.Object>("(O)433", 10));
    }

    internal static void PlaceFarmMachines(StardewValley.Farm farm)
    {
        int existingKegs = farm.objects.Values.Count(item => item?.QualifiedItemId == "(BC)12");
        int existingFurnaces = farm.objects.Values.Count(item => item?.QualifiedItemId == "(BC)13");
        int neededKegs = Math.Max(0, 2 - existingKegs);
        int neededFurnaces = Math.Max(0, 1 - existingFurnaces);
        if (neededKegs == 0 && neededFurnaces == 0)
            return;

        List<string> queue = new();
        for (int i = 0; i < neededKegs; i++) queue.Add("(BC)12");
        for (int i = 0; i < neededFurnaces; i++) queue.Add("(BC)13");

        Point door = farm.GetMainFarmHouseEntry();
        HashSet<Point> reserved = ReservedDayOneStrip(door);
        int placedIndex = 0;
        for (int radius = 2; radius <= 10 && placedIndex < queue.Count; radius++)
        {
            for (int dy = -3; dy <= 5 && placedIndex < queue.Count; dy++)
            {
                for (int dx = -radius; dx <= radius && placedIndex < queue.Count; dx++)
                {
                    Point candidate = new(door.X + dx, door.Y + dy);
                    if (reserved.Contains(candidate))
                        continue;
                    Vector2 tile = new(candidate.X, candidate.Y);
                    if (!CanPlaceMachineAt(farm, tile))
                        continue;
                    StardewValley.Object machine = ItemRegistry.Create<StardewValley.Object>(queue[placedIndex], 1);
                    farm.objects.Add(tile, machine);
                    placedIndex++;
                }
            }
        }
    }

    /// <summary>
    /// Ensures the authoritative paired Farm also carries one empty Keg near the subject crop, one non-subject
    /// grab crop strictly outside S1's separation window around <paramref name="cropTile"/>, and one mossy tree.
    /// </summary>
    internal static (
        FixtureRecordStream.PlacementSubject Machine,
        FixtureRecordStream.PlacementSubject ControlCrop,
        Vector2 Tree) EnsureTacitHabitProps(
        StardewValley.Farm farm,
        Vector2 cropTile,
        Vector2 companionTile,
        int separationMaximum)
    {
        const string kegItemId = "(BC)12";
        const string controlSeedId = "270";

        Vector2? existingKeg = farm.objects.Pairs
            .Where(pair => pair.Value?.QualifiedItemId == kegItemId
                && pair.Value.heldObject.Value is null
                && Math.Abs(pair.Key.X - cropTile.X) <= 6
                && Math.Abs(pair.Key.Y - cropTile.Y) <= 6)
            .OrderBy(pair => Math.Abs(pair.Key.X - cropTile.X) + Math.Abs(pair.Key.Y - cropTile.Y))
            .ThenBy(pair => pair.Key.X)
            .ThenBy(pair => pair.Key.Y)
            .Select(pair => (Vector2?)pair.Key)
            .FirstOrDefault();

        Vector2 machineTile;
        if (existingKeg is { } foundKeg)
        {
            machineTile = foundKeg;
        }
        else
        {
            Vector2? placedKegTile = Enumerable.Range(-4, 9)
                .SelectMany(dx => Enumerable.Range(-4, 9).Select(dy => new Vector2(cropTile.X + dx, cropTile.Y + dy)))
                .Where(tile => tile != cropTile && CanPlaceMachineAt(farm, tile))
                .OrderBy(tile => Math.Abs(tile.X - cropTile.X) + Math.Abs(tile.Y - cropTile.Y))
                .ThenBy(tile => tile.X)
                .ThenBy(tile => tile.Y)
                .Cast<Vector2?>()
                .FirstOrDefault();
            if (placedKegTile is not { } targetKegTile)
                throw new InvalidOperationException("fixture_native_paired_companion_machine_tile_missing");
            if (ItemRegistry.Create(kegItemId, 1) is not StardewValley.Object keg)
                throw new InvalidOperationException("fixture_native_paired_companion_machine_item_missing");
            keg.TileLocation = targetKegTile;
            farm.objects.Add(targetKegTile, keg);
            if (!farm.objects.TryGetValue(targetKegTile, out StardewValley.Object? placedKeg)
                || !ReferenceEquals(placedKeg, keg)
                || keg.heldObject.Value is not null)
                throw new InvalidOperationException("fixture_native_paired_companion_machine_placement_failed");
            machineTile = targetKegTile;
        }

        int mapWidth = farm.map.Layers[0].LayerWidth;
        int mapHeight = farm.map.Layers[0].LayerHeight;
        Vector2? controlTile = Enumerable.Range(0, mapWidth)
            .SelectMany(x => Enumerable.Range(0, mapHeight).Select(y => new Vector2(x, y)))
            .Where(tile =>
                (Math.Abs(tile.X - cropTile.X) > separationMaximum || Math.Abs(tile.Y - cropTile.Y) > separationMaximum)
                && farm.isTileOnMap(tile)
                && !farm.objects.ContainsKey(tile)
                && !farm.terrainFeatures.ContainsKey(tile)
                && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                && FixtureGround.DescribePaving(farm, (int)tile.X, (int)tile.Y) is null
                && ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y))
            .OrderBy(tile => Math.Abs(tile.X - companionTile.X) + Math.Abs(tile.Y - companionTile.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (controlTile is not { } otherCropTile)
            throw new InvalidOperationException("fixture_native_paired_companion_control_tile_missing");
        StardewValley.TerrainFeatures.HoeDirt controlDirt = FixtureGround.PlantSingleReadyGrabCrop(farm, otherCropTile, controlSeedId);
        Item controlItem = ItemRegistry.Create(controlDirt.crop!.indexOfHarvest.Value, 1);

        Vector2? existingMossyTree = farm.terrainFeatures.Pairs
            .Where(pair => pair.Value is StardewValley.TerrainFeatures.Tree tree
                && tree.growthStage.Value >= StardewValley.TerrainFeatures.Tree.treeStage
                && tree.hasMoss.Value
                && Math.Abs(pair.Key.X - cropTile.X) <= 12
                && Math.Abs(pair.Key.Y - cropTile.Y) <= 12)
            .OrderBy(pair => Math.Abs(pair.Key.X - cropTile.X) + Math.Abs(pair.Key.Y - cropTile.Y))
            .ThenBy(pair => pair.Key.X)
            .ThenBy(pair => pair.Key.Y)
            .Select(pair => (Vector2?)pair.Key)
            .FirstOrDefault();

        Vector2 treeTile;
        if (existingMossyTree is { } foundTree)
        {
            treeTile = foundTree;
        }
        else
        {
            Vector2? candidateTreeTile = Enumerable.Range(-6, 13)
                .SelectMany(dx => Enumerable.Range(-6, 13).Select(dy => new Vector2(cropTile.X + dx, cropTile.Y + dy)))
                .Where(tile => tile != cropTile && tile != machineTile && tile != otherCropTile
                    && farm.isTileOnMap(tile) && !farm.objects.ContainsKey(tile) && !farm.terrainFeatures.ContainsKey(tile)
                    && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y))
                .OrderBy(tile => Math.Abs(tile.X - cropTile.X) + Math.Abs(tile.Y - cropTile.Y))
                .ThenBy(tile => tile.X)
                .ThenBy(tile => tile.Y)
                .Cast<Vector2?>()
                .FirstOrDefault();
            if (candidateTreeTile is not { } targetTreeTile)
                throw new InvalidOperationException("fixture_native_paired_companion_tree_tile_missing");
            StardewValley.TerrainFeatures.Tree mossyTree = new("1", StardewValley.TerrainFeatures.Tree.treeStage);
            mossyTree.hasMoss.Value = true;
            farm.terrainFeatures.Add(targetTreeTile, mossyTree);
            if (!farm.terrainFeatures.TryGetValue(targetTreeTile, out StardewValley.TerrainFeatures.TerrainFeature? placedTree)
                || !ReferenceEquals(placedTree, mossyTree)
                || !mossyTree.hasMoss.Value)
                throw new InvalidOperationException("fixture_native_paired_companion_tree_placement_failed");
            treeTile = targetTreeTile;
        }

        Item kegItem = ItemRegistry.Create(kegItemId, 1);
        return (
            new FixtureRecordStream.PlacementSubject(machineTile, kegItemId, kegItem.DisplayName, Address: string.Empty),
            new FixtureRecordStream.PlacementSubject(otherCropTile, controlItem.QualifiedItemId, controlItem.DisplayName, Address: string.Empty),
            treeTile);
    }

    private static bool HasObjectStack(Farmer actor, string qualifiedId, int minimumStack) =>
        actor.Items
            .OfType<StardewValley.Object>()
            .Any(item => string.Equals(item.QualifiedItemId, qualifiedId, StringComparison.Ordinal) && item.Stack >= minimumStack);

    private static HashSet<Point> ReservedDayOneStrip(Point door)
    {
        HashSet<Point> reserved = new() { door, new(door.X - 1, door.Y), new(door.X + 1, door.Y) };
        for (int x = -10; x <= 10; x++)
            for (int y = 0; y <= 3; y++)
                reserved.Add(new Point(door.X + x, door.Y + y));
        return reserved;
    }

    private static bool CanPlaceMachineAt(StardewValley.Farm farm, Vector2 tile) =>
        farm.isTileOnMap(tile)
        && !farm.isWaterTile((int)tile.X, (int)tile.Y)
        && !farm.objects.ContainsKey(tile)
        && !farm.terrainFeatures.ContainsKey(tile)
        && farm.isTilePassable(tile)
        && farm.CanItemBePlacedHere(tile, itemIsPassable: false, CollisionMask.All, CollisionMask.None, useFarmerTile: false);
}

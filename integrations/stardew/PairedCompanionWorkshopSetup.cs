using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Objects;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

/// <summary>Declarative scenario spec for multiplayer paired worlds staged onto clean base templates.</summary>
internal sealed record PairedCompanionScenarioSpec(
    string ScenarioId,
    int StartTimeOfDay,
    int MinimumGold,
    int EmptyKegCount,
    int ReadyKegCount,
    int ReadyCropClusterCount,
    bool PlacePorchChair = false,
    bool PreserveExistingWorld = false);

/// <summary>
/// Stages the companion's full multi-pillar starter kit (mine pickaxe/weapon + keg coffee brewing + furnace smelting)
/// and places farm Kegs &amp; Furnace near the FarmHouse outside the Day-1 farming strip.
/// </summary>
internal static class PairedCompanionWorkshopSetup
{
    private static readonly PairedCompanionScenarioSpec DefaultSpec = new(
        "native_paired_companion_v1",
        StartTimeOfDay: 600,
        MinimumGold: 2000,
        EmptyKegCount: 2,
        ReadyKegCount: 0,
        ReadyCropClusterCount: 0);

    private static readonly IReadOnlyDictionary<string, PairedCompanionScenarioSpec> ScenarioSpecs =
        new Dictionary<string, PairedCompanionScenarioSpec>(StringComparer.Ordinal)
        {
            [DefaultSpec.ScenarioId] = DefaultSpec,
            ["native_paired_companion_resume_v1"] = new(
                "native_paired_companion_resume_v1",
                StartTimeOfDay: 600,
                MinimumGold: 2000,
                EmptyKegCount: 2,
                ReadyKegCount: 0,
                ReadyCropClusterCount: 0,
                PreserveExistingWorld: true),
            ["native_paired_evening_leisure_v1"] = new(
                "native_paired_evening_leisure_v1",
                StartTimeOfDay: 1730,
                MinimumGold: 4500,
                EmptyKegCount: 2,
                ReadyKegCount: 1,
                ReadyCropClusterCount: 0,
                PlacePorchChair: true),
            ["native_paired_harvest_replant_keg_ship_v1"] = new(
                "native_paired_harvest_replant_keg_ship_v1",
                StartTimeOfDay: 700,
                MinimumGold: 6000,
                EmptyKegCount: 5,
                ReadyKegCount: 3,
                ReadyCropClusterCount: 12),
        };

    internal static PairedCompanionScenarioSpec ResolveScenarioSpec(string? scenario) =>
        !string.IsNullOrWhiteSpace(scenario) && ScenarioSpecs.TryGetValue(scenario, out PairedCompanionScenarioSpec? spec)
            ? spec
            : DefaultSpec;

    internal static void EnsureMinimumGold(Farmer? farmhand, PairedCompanionScenarioSpec spec)
    {
        if (Game1.player.team.useSeparateWallets.Value)
        {
            if (farmhand is not null && Game1.player.team.GetIndividualMoney(farmhand) < spec.MinimumGold)
                Game1.player.team.SetIndividualMoney(farmhand, spec.MinimumGold);
            return;
        }
        if (Game1.player.Money < spec.MinimumGold)
            Game1.player.Money = spec.MinimumGold;
    }

    internal static void GrantAllPairedCompanionKitItems(
        Farmer actor,
        Action<string, Item> give,
        string scenario = "native_paired_companion_v1")
    {
        if (!actor.Items.OfType<Hoe>().Any()) give("hoe", new Hoe());
        if (!actor.Items.OfType<WateringCan>().Any()) give("watering_can", new WateringCan());
        if (!actor.Items.OfType<StardewValley.Tool>().Any(t => t.QualifiedItemId == "(W)47")) give("scythe", ItemRegistry.Create("(W)47", 1));
        if (!actor.Items.OfType<FishingRod>().Any()) give("fishing_rod", ItemRegistry.Create("(T)BambooPole", 1));
        if (!HasObjectStack(actor, "(O)390", 25))
            give("stone", ItemRegistry.Create<StardewValley.Object>("(O)390", 25));
        if (!HasObjectStack(actor, "(O)472", 15))
            give("parsnip_seeds", ItemRegistry.Create<StardewValley.Object>("(O)472", 15));
        if (!HasObjectStack(actor, "(O)178", 5))
            give("hay", ItemRegistry.Create<StardewValley.Object>("(O)178", 5));
        GrantAdditionalDayKitItems(actor, give, scenario);
        PairedCompanionAdvancedFarmSetup.GrantCompanionKitIfEnabled(actor, give);
    }

    internal static void GrantAdditionalDayKitItems(
        Farmer actor,
        Action<string, Item> give,
        string scenario = "native_paired_companion_v1")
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

        if (string.Equals(scenario, "native_paired_evening_leisure_v1", StringComparison.Ordinal))
        {
            if (!HasObjectStack(actor, "(O)614", 2))
                give("green_tea", ItemRegistry.Create<StardewValley.Object>("(O)614", 2));
            if (!HasObjectStack(actor, "(O)611", 1))
                give("blackberry_cobbler", ItemRegistry.Create<StardewValley.Object>("(O)611", 1));
            if (string.Equals(
                    Environment.GetEnvironmentVariable("GAMEBUDDY_PAIRED_SCENARIO_VARIANT"),
                    "crow_life_slice",
                    StringComparison.Ordinal))
            {
                if (!HasObjectStack(actor, "(O)388", 60))
                    give("wood_crow_slice", ItemRegistry.Create<StardewValley.Object>("(O)388", 30));
                if (!HasObjectStack(actor, "(O)771", 25))
                    give("fiber_crow_slice", ItemRegistry.Create<StardewValley.Object>("(O)771", 25));
                actor.farmingLevel.Value = Math.Max(actor.farmingLevel.Value, 1);
                if (CraftingRecipe.craftingRecipes?.ContainsKey("Scarecrow") == true)
                    actor.craftingRecipes.TryAdd("Scarecrow", 0);
            }
        }
        else if (string.Equals(scenario, "native_paired_harvest_replant_keg_ship_v1", StringComparison.Ordinal))
        {
            if (!HasObjectStack(actor, "(O)745", 12))
                give("strawberry_seeds", ItemRegistry.Create<StardewValley.Object>("(O)745", 12));
            if (!HasObjectStack(actor, "(O)400", 12))
                give("strawberry", ItemRegistry.Create<StardewValley.Object>("(O)400", 12));
            if (!HasObjectStack(actor, "(O)465", 12))
                give("speed_gro", ItemRegistry.Create<StardewValley.Object>("(O)465", 12));
        }
    }

    internal static void PlaceFarmMachines(StardewValley.Farm farm) => PlaceFarmMachines(farm, DefaultSpec);

    internal static void PlaceFarmMachines(StardewValley.Farm farm, PairedCompanionScenarioSpec spec)
    {
        int existingEmptyKegs = farm.objects.Values.Count(item => item?.QualifiedItemId == "(BC)12" && item.heldObject.Value is null);
        int existingReadyKegs = farm.objects.Values.Count(item => item?.QualifiedItemId == "(BC)12" && item.readyForHarvest.Value);
        int existingFurnaces = farm.objects.Values.Count(item => item?.QualifiedItemId == "(BC)13");
        int neededEmptyKegs = Math.Max(0, spec.EmptyKegCount - existingEmptyKegs);
        int neededReadyKegs = Math.Max(0, spec.ReadyKegCount - existingReadyKegs);
        int neededFurnaces = Math.Max(0, 1 - existingFurnaces);
        Point door = farm.GetMainFarmHouseEntry();
        HashSet<Point> reserved = ReservedDayOneStrip(door);
        if (neededEmptyKegs > 0 || neededReadyKegs > 0 || neededFurnaces > 0)
        {
            List<(string ItemId, bool ReadyKeg)> queue = new();
            for (int i = 0; i < neededEmptyKegs; i++) queue.Add(("(BC)12", false));
            for (int i = 0; i < neededReadyKegs; i++) queue.Add(("(BC)12", true));
            for (int i = 0; i < neededFurnaces; i++) queue.Add(("(BC)13", false));
            PlaceQueueNearDoor(farm, door, reserved, queue, contiguousPorchCluster: spec.ReadyCropClusterCount > 0);
        }
    }

    private static void PlacePorchChairNearAnchor(StardewValley.Farm farm, Vector2 anchorTile)
    {
        Point anchor = new((int)anchorTile.X, (int)anchorTile.Y);
        bool hasSeatNearAnchor = farm.furniture.Any(piece =>
            piece.GetSeatPositions().Count > 0
            && Math.Abs(piece.TileLocation.X - anchor.X) <= 5
            && Math.Abs(piece.TileLocation.Y - anchor.Y) <= 5);
        if (hasSeatNearAnchor)
            return;

        for (int radius = 1; radius <= 5; radius++)
        {
            for (int dy = -radius; dy <= radius; dy++)
            {
                for (int dx = -radius; dx <= radius; dx++)
                {
                    Vector2 tile = new(anchor.X + dx, anchor.Y + dy);
                    if (!CanPlaceMachineAt(farm, tile))
                        continue;
                    if (ItemRegistry.Create("(F)0", 1) is not Furniture chair || chair.GetSeatPositions().Count == 0)
                        return;
                    chair.TileLocation = tile;
                    chair.updateDrawPosition();
                    farm.furniture.Add(chair);
                    return;
                }
            }
        }
    }

    internal static void ApplyScenarioWorldSetup(
        StardewValley.Farm farm,
        FixtureRecordStream.PlacementAnchors anchors,
        PairedCompanionScenarioSpec spec)
    {
        PairedCompanionAdvancedFarmSetup.EnsureWorldSetupIfEnabled(farm, anchors);
        Game1.timeOfDay = spec.StartTimeOfDay;
        if (spec.PlacePorchChair)
            PlacePorchChairNearAnchor(farm, anchors.Machine?.Tile ?? anchors.Crop.Tile);
        if (spec.ReadyCropClusterCount <= 0)
            return;

        Vector2 primaryCropTile = anchors.Crop.Tile;
        int separationMaximum = anchors.SeparationMaximum;

        Point door = farm.GetMainFarmHouseEntry();
        int width = farm.map.Layers[0].LayerWidth;
        int height = farm.map.Layers[0].LayerHeight;
        int planted = 0;
        // Stage a clean contiguous 4x3 midgame crop block on open Farm dirt (dx=4..7, dy=7..9 from porch door):
        // west 8 crops are single-harvest Parsnips ("472") so harvesting vacates tilled HoeDirt for Speed-Gro +
        // Strawberry Seed replanting, and east 4 crops are ripe Strawberries ("745") for the player's co-op share.
        int parsnipTargetCount = Math.Max(0, spec.ReadyCropClusterCount - 4);
        for (int dx = 4; dx <= 7 && planted < spec.ReadyCropClusterCount; dx++)
        {
            for (int dy = 7; dy <= 9 && planted < spec.ReadyCropClusterCount; dy++)
            {
                Vector2 tile = new(door.X + dx, door.Y + dy);
                if (!CanStageContiguousPlotTile(farm, tile, primaryCropTile, separationMaximum, width, height))
                    continue;
                ClearRemovableYardDebris(farm, tile);
                if (!CanPlantCleanCropAt(farm, tile))
                    continue;
                string seedId = planted < parsnipTargetCount ? "472" : "745";
                FixtureGround.PlantSingleReadyGrabCrop(farm, tile, seedId);
                planted++;
            }
        }
        for (int dy = 4; dy <= 12 && planted < spec.ReadyCropClusterCount; dy++)
        {
            for (int dx = -8; dx <= 8 && planted < spec.ReadyCropClusterCount; dx++)
            {
                Vector2 tile = new(door.X + dx, door.Y + dy);
                if (!CanStageContiguousPlotTile(farm, tile, primaryCropTile, separationMaximum, width, height)
                    || !CanPlantCleanCropAt(farm, tile))
                    continue;
                string seedId = planted < parsnipTargetCount ? "472" : "745";
                FixtureGround.PlantSingleReadyGrabCrop(farm, tile, seedId);
                planted++;
            }
        }
    }

    private static bool CanStageContiguousPlotTile(
        StardewValley.Farm farm,
        Vector2 tile,
        Vector2 primaryCropTile,
        int separationMaximum,
        int width,
        int height)
    {
        int x = (int)tile.X;
        int y = (int)tile.Y;
        if (x <= 1 || y <= 1 || x >= width - 2 || y >= height - 2)
            return false;
        if (Math.Abs(x - primaryCropTile.X) <= separationMaximum
            && Math.Abs(y - primaryCropTile.Y) <= separationMaximum)
            return false;
        return !farm.warps.Any(warp => warp.X == x && warp.Y == y)
            && FixtureGround.DescribePaving(farm, x, y) is null;
    }

    internal static (
        Vector2 Standing,
        FixtureRecordStream.PlacementAnchors Anchors) BuildResumeAnchors(
        Farmer witness,
        StardewValley.Farm farm,
        Vector2 arrival,
        int separationMinimum,
        int separationMaximum)
    {
        Vector2 standing = Enumerable.Range(-6, 13)
            .SelectMany(dx => Enumerable.Range(-6, 13).Select(dy => new Vector2(arrival.X + dx, arrival.Y + dy)))
            .Where(tile => farm.isTileOnMap(tile)
                && !farm.objects.ContainsKey(tile)
                && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                && StardewBodyController.IsStandableTile(farm, witness, tile))
            .OrderBy(tile => Math.Abs(tile.X - arrival.X) + Math.Abs(tile.Y - arrival.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault()
            ?? arrival;

        var existingCrop = farm.terrainFeatures.Pairs
            .Where(pair => pair.Value is StardewValley.TerrainFeatures.HoeDirt { crop: not null })
            .OrderBy(pair => Math.Abs(pair.Key.X - standing.X) + Math.Abs(pair.Key.Y - standing.Y))
            .Cast<KeyValuePair<Vector2, StardewValley.TerrainFeatures.TerrainFeature>?>()
            .FirstOrDefault();
        Vector2 cropTile = existingCrop?.Key ?? standing;
        FixtureRecordStream.PlacementSubject cropSubject = new(cropTile, "(O)400", "Strawberry", Address: string.Empty);

        var existingChest = farm.objects.Pairs
            .Where(pair => pair.Value is StardewValley.Objects.Chest chest && chest.playerChest.Value)
            .OrderBy(pair => Math.Abs(pair.Key.X - standing.X) + Math.Abs(pair.Key.Y - standing.Y))
            .Cast<KeyValuePair<Vector2, StardewValley.Object>?>()
            .FirstOrDefault();
        FixtureRecordStream.PlacementSubject chestSubject = existingChest is { Value: StardewValley.Objects.Chest chest } pair
            ? new(
                pair.Key,
                "(O)388",
                "Wood",
                ExecutionManager.BuildContainerTargetId(farm, (int)pair.Key.X, (int)pair.Key.Y, chest, isFridge: false))
            : new(standing, "(O)388", "Wood", Address: string.Empty);

        FixtureRecordStream.PlacementAnchors anchors = new(
            Crop: cropSubject,
            Chest: chestSubject,
            SeparationMinimum: separationMinimum,
            SeparationMaximum: separationMaximum);
        PairedCompanionAdvancedFarmSetup.EnsureWorldSetupIfEnabled(farm, anchors);
        return (standing, anchors);
    }

    private static bool CanPlantCleanCropAt(StardewValley.Farm farm, Vector2 tile) =>
        !farm.objects.ContainsKey(tile)
        && !farm.terrainFeatures.ContainsKey(tile)
        && ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y);

    internal static void ClearRemovableYardDebris(StardewValley.Farm farm, Vector2 tile)
    {
        if (farm.objects.TryGetValue(tile, out StardewValley.Object? obj)
            && (obj.IsBreakableStone() || obj.IsTwig() || obj.IsWeeds()))
        {
            farm.objects.Remove(tile);
        }
        if (farm.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature? feature)
            && feature is StardewValley.TerrainFeatures.Grass)
        {
            farm.terrainFeatures.Remove(tile);
        }
    }

    private static void PlaceQueueNearDoor(
        StardewValley.Farm farm,
        Point door,
        HashSet<Point> reserved,
        List<(string ItemId, bool ReadyKeg)> queue,
        bool contiguousPorchCluster = false)
    {
        int placedIndex = 0;
        if (contiguousPorchCluster)
        {
            for (int dy = 4; dy <= 5 && placedIndex < queue.Count; dy++)
            {
                for (int dx = -5; dx <= -1 && placedIndex < queue.Count; dx++)
                {
                    Point candidate = new(door.X + dx, door.Y + dy);
                    if (reserved.Contains(candidate))
                        continue;
                    Vector2 tile = new(candidate.X, candidate.Y);
                    ClearRemovableYardDebris(farm, tile);
                    if (!CanPlaceMachineAt(farm, tile))
                        continue;
                    PlaceMachineEntry(farm, tile, queue[placedIndex]);
                    placedIndex++;
                }
            }
        }
        for (int radius = 2; radius <= 12 && placedIndex < queue.Count; radius++)
        {
            for (int dy = -3; dy <= 6 && placedIndex < queue.Count; dy++)
            {
                for (int dx = -radius; dx <= radius && placedIndex < queue.Count; dx++)
                {
                    Point candidate = new(door.X + dx, door.Y + dy);
                    if (reserved.Contains(candidate))
                        continue;
                    Vector2 tile = new(candidate.X, candidate.Y);
                    if (!CanPlaceMachineAt(farm, tile))
                        continue;
                    PlaceMachineEntry(farm, tile, queue[placedIndex]);
                    placedIndex++;
                }
            }
        }
    }

    private static void PlaceMachineEntry(StardewValley.Farm farm, Vector2 tile, (string ItemId, bool ReadyKeg) entry)
    {
        StardewValley.Object machine = ItemRegistry.Create<StardewValley.Object>(entry.ItemId, 1);
        if (entry.ReadyKeg)
        {
            machine.heldObject.Value = ItemRegistry.Create<StardewValley.Object>("(O)395", 1);
            machine.MinutesUntilReady = 0;
            machine.readyForHarvest.Value = true;
        }
        machine.TileLocation = tile;
        farm.objects.Add(tile, machine);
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

    /// <summary>
    /// H3b static stage: one ripe strawberry crop and one empty keg at fixed tiles chosen once beside the companion's
    /// published placement. The daily reset reads these same tiles; nothing follows her or moves a chest.
    /// </summary>
    internal static (
        FixtureRecordStream.PlacementSubject Crop,
        FixtureRecordStream.PlacementSubject Machine,
        Vector2[] CropTiles) EnsureH3bStaticHabit(
        StardewValley.Farm farm,
        Vector2 center)
    {
        var cropTiles = new List<Vector2>();
        for (int index = 0; index < 1; index++)
        {
            Vector2? cropTile = Enumerable.Range(-4, 9)
                .SelectMany(dx => Enumerable.Range(-4, 9).Select(dy => new Vector2(center.X + dx, center.Y + dy)))
                .Where(tile => tile != center
                    && !cropTiles.Contains(tile)
                    && farm.isTileOnMap(tile)
                    && !farm.objects.ContainsKey(tile)
                    && !farm.terrainFeatures.ContainsKey(tile)
                    && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                    && ExecutionManager.IsTillableTile(farm, (int)tile.X, (int)tile.Y))
                .OrderBy(tile => Math.Abs(tile.X - center.X) + Math.Abs(tile.Y - center.Y))
                .ThenBy(tile => tile.X)
                .ThenBy(tile => tile.Y)
                .Cast<Vector2?>()
                .FirstOrDefault();
            if (cropTile is not { } tile) break;
            FixtureGround.PlantSingleReadyGrabCrop(farm, tile, "745");
            cropTiles.Add(tile);
        }
        if (cropTiles.Count == 0)
            throw new InvalidOperationException("fixture_native_paired_companion_h3b_stage_crop_missing");
        Vector2 stageCrop = cropTiles[0];
        if (!farm.terrainFeatures.TryGetValue(stageCrop, out StardewValley.TerrainFeatures.TerrainFeature? feature)
            || feature is not StardewValley.TerrainFeatures.HoeDirt { crop: not null } dirt)
            throw new InvalidOperationException("fixture_native_paired_companion_h3b_stage_crop_missing");
        StardewValley.Item cropItem = ItemRegistry.Create(dirt.crop.indexOfHarvest.Value, 1);
        Vector2? kegTile = Enumerable.Range(-4, 9)
            .SelectMany(dx => Enumerable.Range(-4, 9).Select(dy => new Vector2(stageCrop.X + dx, stageCrop.Y + dy)))
            .Where(tile => tile != stageCrop
                && farm.isTileOnMap(tile)
                && !farm.objects.ContainsKey(tile)
                && !farm.terrainFeatures.ContainsKey(tile)
                && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                && !farm.IsTileOccupiedBy(tile, ~CollisionMask.Farmers, CollisionMask.None, useFarmerTile: false))
            .OrderBy(tile => Math.Abs(tile.X - stageCrop.X) + Math.Abs(tile.Y - stageCrop.Y))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .Cast<Vector2?>()
            .FirstOrDefault();
        if (kegTile is not { } stageKegTile)
            throw new InvalidOperationException("fixture_native_paired_companion_h3b_stage_keg_missing");
        if (ItemRegistry.Create("(BC)12", 1) is not StardewValley.Object keg)
            throw new InvalidOperationException("fixture_native_paired_companion_h3b_stage_keg_item_missing");
        keg.TileLocation = stageKegTile;
        farm.objects.Add(stageKegTile, keg);
        StardewValley.Item kegItem = ItemRegistry.Create("(BC)12", 1);
        return (
            new FixtureRecordStream.PlacementSubject(
                stageCrop, cropItem.QualifiedItemId, cropItem.DisplayName, Address: string.Empty),
            new FixtureRecordStream.PlacementSubject(
                stageKegTile, "(BC)12", kegItem.DisplayName, Address: string.Empty),
            cropTiles.ToArray());
    }

    internal static void ClearH3bStaticStageCompetition(
        StardewValley.Farm farm,
        HashSet<Vector2> protectedTiles)
    {
        foreach (Vector2 tile in farm.objects.Pairs.Select(pair => pair.Key).ToArray())
            if (!protectedTiles.Contains(tile))
                farm.objects.Remove(tile);
        foreach (Vector2 tile in farm.terrainFeatures.Pairs.Select(pair => pair.Key).ToArray())
            if (!protectedTiles.Contains(tile))
                farm.terrainFeatures.Remove(tile);
        farm.resourceClumps.Clear();
        farm.largeTerrainFeatures.Clear();
        farm.debris.Clear();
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

    internal static Vector2? SelectWalkableCompanionStandingTile(
        StardewValley.Farm farm,
        Vector2 cropTile,
        int separationMin,
        int separationMax,
        Func<Vector2, bool> isStandable,
        Func<Point, bool>? isDoorWalkable,
        IReadOnlyList<Point> cardinalSteps)
    {
        List<Vector2> candidates = Enumerable.Range(-separationMax, separationMax * 2 + 1)
            .SelectMany(offsetX => Enumerable.Range(-separationMax, separationMax * 2 + 1)
                .Select(offsetY => new Vector2(cropTile.X + offsetX, cropTile.Y + offsetY)))
            .Where(tile => farm.isTileOnMap(tile)
                && !farm.objects.ContainsKey(tile)
                && !farm.terrainFeatures.ContainsKey(tile)
                && !farm.warps.Any(warp => warp.X == (int)tile.X && warp.Y == (int)tile.Y)
                && Math.Max(Math.Abs(tile.X - cropTile.X), Math.Abs(tile.Y - cropTile.Y)) >= separationMin
                && Math.Max(Math.Abs(tile.X - cropTile.X), Math.Abs(tile.Y - cropTile.Y)) <= separationMax
                && isStandable(tile))
            .OrderBy(tile => Math.Max(Math.Abs(tile.X - cropTile.X), Math.Abs(tile.Y - cropTile.Y)))
            .ThenBy(tile => tile.X)
            .ThenBy(tile => tile.Y)
            .ToList();
        if (candidates.Count == 0)
            return null;
        if (isDoorWalkable is not null)
        {
            foreach (Vector2 tile in candidates)
            {
                if (isDoorWalkable(new Point((int)tile.X, (int)tile.Y))
                    && cardinalSteps.Count(step => isDoorWalkable(new Point((int)tile.X + step.X, (int)tile.Y + step.Y))) >= 2)
                    return tile;
            }
            foreach (Vector2 tile in candidates)
            {
                if (cardinalSteps.Any(step => isDoorWalkable(new Point((int)tile.X + step.X, (int)tile.Y + step.Y))))
                    return tile;
            }
        }
        return candidates[0];
    }

    private static bool CanPlaceMachineAt(StardewValley.Farm farm, Vector2 tile) =>
        farm.isTileOnMap(tile)
        && !farm.isWaterTile((int)tile.X, (int)tile.Y)
        && !farm.objects.ContainsKey(tile)
        && !farm.terrainFeatures.ContainsKey(tile)
        && farm.isTilePassable(tile)
        && farm.CanItemBePlacedHere(tile, itemIsPassable: false, CollisionMask.All, CollisionMask.None, useFarmerTile: false);

    internal static void RenameJoinedCompanionIfNeeded(long farmhandId, string targetName, StardewModdingAPI.IMonitor monitor)
    {
        if (!Game1.IsMasterGame || !StardewModdingAPI.Context.IsWorldReady || farmhandId == 0)
            return;
        Farmer? joined = Game1.getOnlineFarmers().FirstOrDefault(farmer => farmer.UniqueMultiplayerID == farmhandId);
        if (joined is null || string.Equals(joined.Name, targetName, StringComparison.Ordinal))
            return;
        string previous = joined.Name;
        joined.Name = joined.displayName = targetName;
        monitor.Log($"GameBuddy paired companion fixture renamed the companion half: {previous}->{targetName}.", StardewModdingAPI.LogLevel.Info);
    }
}

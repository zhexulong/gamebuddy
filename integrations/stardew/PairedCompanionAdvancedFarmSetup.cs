using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.TerrainFeatures;

namespace GameBuddy.Stardew;

internal sealed record AdvancedFarmKitEntry(string Name, string QualifiedItemId, int Count);

internal sealed record AdvancedFarmWorldSummary(
    Vector2 PatchOrigin,
    Vector2[] PatchTiles,
    bool PatchCreated,
    Vector2 CoopTile,
    bool CoopCreated,
    Vector2 SiloTile,
    bool SiloCreated,
    int Hay,
    int Chickens);

internal static class PairedCompanionAdvancedFarmSetup
{
    internal const string EnvironmentVariable = "GAMEBUDDY_PAIRED_ADVANCED_FARM";
    internal const string OptInValue = "1";
    internal const int PatchWidth = 7;
    internal const int PatchHeight = 7;
    internal const int StarterChickenCount = 2;
    internal const string CoopBuildingType = "Coop";
    internal const string SiloBuildingType = "Silo";
    internal const string ChickenType = "White Chicken";

    internal static readonly AdvancedFarmKitEntry[] StarterKit =
    {
        new("quality_sprinkler", "(O)621", 2),
        new("iridium_sprinkler", "(O)645", 1),
        new("scarecrow", "(BC)8", 1),
        new("cauliflower_seeds", "(O)474", 15),
        new("iron_bar", "(O)335", 1),
        new("gold_bar", "(O)336", 1),
        new("refined_quartz", "(O)338", 1),
    };

    internal static readonly string[] UnlockedRecipes =
    {
        "Scarecrow",
        "Sprinkler",
        "Quality Sprinkler",
        "Iridium Sprinkler",
    };

    internal static bool IsEnabled(string? environmentValue) =>
        string.Equals(environmentValue, OptInValue, StringComparison.Ordinal);

    internal static bool IsEnabledFromEnvironment() =>
        IsEnabled(Environment.GetEnvironmentVariable(EnvironmentVariable));

    internal static void GrantCompanionKitIfEnabled(Farmer actor, Action<string, Item> give)
    {
        if (!IsEnabledFromEnvironment())
            return;
        GrantCompanionKit(actor, give);
    }

    internal static void GrantCompanionKit(Farmer actor, Action<string, Item> give)
    {
        UnlockRecipes(actor);
        foreach (AdvancedFarmKitEntry entry in StarterKit)
        {
            int missing = entry.Count - CountHeld(actor, entry.QualifiedItemId);
            if (missing <= 0)
                continue;
            give(entry.Name, ItemRegistry.Create(entry.QualifiedItemId, missing));
        }
    }

    private static void UnlockRecipes(Farmer actor)
    {
        foreach (string recipe in UnlockedRecipes)
            if (CraftingRecipe.craftingRecipes?.ContainsKey(recipe) == true)
                actor.craftingRecipes.TryAdd(recipe, 0);
    }

    private static int CountHeld(Farmer actor, string qualifiedItemId)
    {
        int total = 0;
        foreach (Item? item in actor.Items)
            if (item is not null && string.Equals(item.QualifiedItemId, qualifiedItemId, StringComparison.Ordinal))
                total += item.Stack;
        return total;
    }

    internal static AdvancedFarmWorldSummary? EnsureWorldSetupIfEnabled(
        StardewValley.Farm farm,
        FixtureRecordStream.PlacementAnchors anchors) =>
        EnsureWorldSetup(farm, anchors.Chest.Tile, IsEnabledFromEnvironment());

    internal static AdvancedFarmWorldSummary? EnsureWorldSetup(
        StardewValley.Farm farm,
        Vector2 anchor,
        bool enabled,
        Func<string, long, long, FarmAnimal>? chickenFactory = null,
        Action<AnimalHouse, FarmAnimal>? adopt = null)
    {
        if (!enabled)
            return null;
        (Vector2 coopTile, bool coopCreated) = EnsureCoop(farm, anchor);
        (Vector2 siloTile, bool siloCreated) = EnsureSilo(farm, anchor);
        Building coop = farm.buildings.First(building =>
            building is not null && string.Equals(building.buildingType.Value, CoopBuildingType, StringComparison.Ordinal));
        if (coop.GetIndoors() is not AnimalHouse house)
            throw new InvalidOperationException("paired_advanced_farm_coop_interior_missing");
        int chickens = EnsureAdultChickens(house, chickenFactory, adopt);
        int hay = EnsureSiloHay(farm, house);
        (Vector2 patchOrigin, Vector2[] patchTiles, bool patchCreated) = EnsureTilledPatch(farm, anchor);
        return new AdvancedFarmWorldSummary(
            patchOrigin,
            patchTiles,
            patchCreated,
            coopTile,
            coopCreated,
            siloTile,
            siloCreated,
            hay,
            chickens);
    }

    private static (Vector2 Tile, bool Created) EnsureCoop(StardewValley.Farm farm, Vector2 anchor)
    {
        Building? coop = farm.buildings.FirstOrDefault(building =>
            building is not null && string.Equals(building.buildingType.Value, CoopBuildingType, StringComparison.Ordinal));
        if (coop is not null)
        {
            FinishBuilding(farm, coop);
            return (new Vector2(coop.tileX.Value, coop.tileY.Value), false);
        }
        Building created = PlaceBuilding(farm, CoopBuildingType, anchor);
        return (new Vector2(created.tileX.Value, created.tileY.Value), true);
    }

    private static (Vector2 Tile, bool Created) EnsureSilo(StardewValley.Farm farm, Vector2 anchor)
    {
        Building? silo = farm.buildings.FirstOrDefault(building =>
            building is not null && string.Equals(building.buildingType.Value, SiloBuildingType, StringComparison.Ordinal));
        if (silo is not null)
        {
            FinishBuilding(farm, silo);
            return (new Vector2(silo.tileX.Value, silo.tileY.Value), false);
        }
        Building created = PlaceBuilding(farm, SiloBuildingType, anchor);
        return (new Vector2(created.tileX.Value, created.tileY.Value), true);
    }

    private static void FinishBuilding(StardewValley.Farm farm, Building building)
    {
        building.daysOfConstructionLeft.Value = 0;
        building.parentLocationName.Value = farm.NameOrUniqueName;
        if (building.GetIndoors() is null)
            building.ReloadBuildingData(forUpgrade: false, forConstruction: true);
        building.UpdateIndoorParent();
    }

    private static Building PlaceBuilding(StardewValley.Farm farm, string buildingType, Vector2 anchor)
    {
        if (Game1.buildingData is null || !Game1.buildingData.TryGetValue(buildingType, out StardewValley.GameData.Buildings.BuildingData? data) || data is null)
            throw new InvalidOperationException($"paired_advanced_farm_building_data_missing:{buildingType}");
        Vector2? site = FindBuildingSite(farm, data, anchor)
            ?? throw new InvalidOperationException($"paired_advanced_farm_building_site_missing:{buildingType}");
        ClearBuildingFootprint(farm, data, site.Value);
        Building building = new(buildingType, site.Value);
        building.ReloadBuildingData(forUpgrade: false, forConstruction: true);
        FinishBuilding(farm, building);
        farm.buildings.Add(building);
        farm.updateLayout();
        building.UpdateIndoorParent();
        return building;
    }

    private static Vector2? FindBuildingSite(StardewValley.Farm farm, StardewValley.GameData.Buildings.BuildingData data, Vector2 anchor)
    {
        int width = farm.map.Layers[0].LayerWidth;
        int height = farm.map.Layers[0].LayerHeight;
        int sizeX = data.Size.X;
        int sizeY = data.Size.Y;
        List<Vector2> origins = new();
        for (int x = 0; x + sizeX <= width; x++)
            for (int y = 0; y + sizeY <= height; y++)
                origins.Add(new Vector2(x, y));
        origins.Sort((left, right) =>
        {
            int distanceLeft = Math.Abs((int)left.X + sizeX / 2 - (int)anchor.X) + Math.Abs((int)left.Y + sizeY / 2 - (int)anchor.Y);
            int distanceRight = Math.Abs((int)right.X + sizeX / 2 - (int)anchor.X) + Math.Abs((int)right.Y + sizeY / 2 - (int)anchor.Y);
            if (distanceLeft != distanceRight)
                return distanceLeft.CompareTo(distanceRight);
            int xCompare = left.X.CompareTo(right.X);
            return xCompare != 0 ? xCompare : left.Y.CompareTo(right.Y);
        });
        foreach (Vector2 origin in origins)
        {
            if (!IsBuildingSiteClean(farm, data, origin))
                continue;
            if (ExecutionManager.FindFarmBuildingSiteBlockage(farm, data, (int)origin.X, (int)origin.Y) is not null)
                continue;
            return origin;
        }
        return null;
    }

    private static bool IsBuildingSiteClean(
        StardewValley.Farm farm,
        StardewValley.GameData.Buildings.BuildingData data,
        Vector2 origin)
    {
        for (int offsetX = 0; offsetX < data.Size.X; offsetX++)
            for (int offsetY = 0; offsetY < data.Size.Y; offsetY++)
                if (!IsClearableBuildingTile(farm, new Vector2(origin.X + offsetX, origin.Y + offsetY)))
                    return false;
        return true;
    }

    private static bool IsClearableBuildingTile(StardewValley.Farm farm, Vector2 tile)
    {
        int x = (int)tile.X;
        int y = (int)tile.Y;
        if (!farm.isTileOnMap(tile) || farm.isWaterTile(x, y))
            return false;
        if (farm.warps.Any(warp => warp.X == x && warp.Y == y))
            return false;
        if (FixtureGround.DescribePaving(farm, x, y) is not null)
            return false;
        if (farm.buildings.Any(building => building is not null && building.occupiesTile(x, y)))
            return false;
        if (farm.resourceClumps.Any(clump => clump is not null && clump.occupiesTile(x, y)))
            return false;
        if (farm.terrainFeatures.TryGetValue(tile, out TerrainFeature? feature)
            && feature is not null
            && feature is not Grass)
            return false;
        if (farm.objects.TryGetValue(tile, out StardewValley.Object? obj)
            && obj is not null
            && !IsRemovableDebris(obj))
            return false;
        return ExecutionManager.DescribeSoilGroundRefusal(farm, x, y) is null;
    }

    private static void ClearBuildingFootprint(
        StardewValley.Farm farm,
        StardewValley.GameData.Buildings.BuildingData data,
        Vector2 origin)
    {
        for (int offsetX = 0; offsetX < data.Size.X; offsetX++)
            for (int offsetY = 0; offsetY < data.Size.Y; offsetY++)
                PairedCompanionWorkshopSetup.ClearRemovableYardDebris(farm, new Vector2(origin.X + offsetX, origin.Y + offsetY));
    }

    private static bool IsRemovableDebris(StardewValley.Object obj) =>
        obj.IsBreakableStone() || obj.IsTwig() || obj.IsWeeds();

    private static int EnsureAdultChickens(
        AnimalHouse house,
        Func<string, long, long, FarmAnimal>? chickenFactory = null,
        Action<AnimalHouse, FarmAnimal>? adopt = null)
    {
        int count = house.animals.Values.Count(animal =>
            animal is not null
            && string.Equals(animal.type.Value, ChickenType, StringComparison.Ordinal)
            && animal.isAdult());
        while (count < StarterChickenCount && !house.isFull())
        {
            long id = Game1.random.Next(int.MaxValue);
            long ownerId = Game1.player.UniqueMultiplayerID;
            FarmAnimal chicken = chickenFactory is null
                ? new FarmAnimal(ChickenType, id, ownerId)
                : chickenFactory(ChickenType, id, ownerId);
            if (adopt is null)
                house.adoptAnimal(chicken);
            else
                adopt(house, chicken);
            if (!chicken.isAdult())
                chicken.growFully(Game1.random);
            if (!chicken.isAdult())
                throw new InvalidOperationException("paired_advanced_farm_chicken_not_adult");
            count++;
        }
        if (count < StarterChickenCount)
            throw new InvalidOperationException($"paired_advanced_farm_coop_capacity_missing:{house.animalLimit.Value}");
        return count;
    }

    private static int EnsureSiloHay(StardewValley.Farm farm, AnimalHouse house)
    {
        int capacity = farm.GetHayCapacity();
        if (capacity < 1)
            throw new InvalidOperationException("paired_advanced_farm_silo_capacity_missing");
        int target = Math.Max(capacity, StarterChickenCount);
        if (farm.piecesOfHay.Value < target)
            farm.piecesOfHay.Value = target;
        house.feedAllAnimals();
        return farm.piecesOfHay.Value;
    }

    private static (Vector2 Origin, Vector2[] Tiles, bool Created) EnsureTilledPatch(StardewValley.Farm farm, Vector2 anchor)
    {
        List<Vector2> origins = PatchOrigins(farm, anchor);
        foreach (Vector2 origin in origins)
        {
            Vector2[] tiles = PatchTiles(origin);
            if (tiles.All(tile => farm.terrainFeatures.TryGetValue(tile, out TerrainFeature? feature) && feature is HoeDirt))
                return (origin, tiles, false);
        }
        foreach (Vector2 origin in origins)
        {
            Vector2[] tiles = PatchTiles(origin);
            if (!tiles.All(tile => IsFreshPatchTile(farm, tile)))
                continue;
            foreach (Vector2 tile in tiles)
            {
                PairedCompanionWorkshopSetup.ClearRemovableYardDebris(farm, tile);
                FixtureGround.RequireOrMakeSoil(farm, tile);
            }
            return (origin, tiles, true);
        }
        throw new InvalidOperationException($"paired_advanced_farm_tilled_patch_missing:{PatchWidth}x{PatchHeight}");
    }

    private static List<Vector2> PatchOrigins(StardewValley.Farm farm, Vector2 anchor)
    {
        int width = farm.map.Layers[0].LayerWidth;
        int height = farm.map.Layers[0].LayerHeight;
        List<Vector2> origins = new();
        for (int x = 0; x + PatchWidth <= width; x++)
            for (int y = 0; y + PatchHeight <= height; y++)
                origins.Add(new Vector2(x, y));
        origins.Sort((left, right) =>
        {
            int distanceLeft = Math.Abs((int)left.X + PatchWidth / 2 - (int)anchor.X) + Math.Abs((int)left.Y + PatchHeight / 2 - (int)anchor.Y);
            int distanceRight = Math.Abs((int)right.X + PatchWidth / 2 - (int)anchor.X) + Math.Abs((int)right.Y + PatchHeight / 2 - (int)anchor.Y);
            if (distanceLeft != distanceRight)
                return distanceLeft.CompareTo(distanceRight);
            int xCompare = left.X.CompareTo(right.X);
            return xCompare != 0 ? xCompare : left.Y.CompareTo(right.Y);
        });
        return origins;
    }

    private static Vector2[] PatchTiles(Vector2 origin)
    {
        Vector2[] tiles = new Vector2[PatchWidth * PatchHeight];
        int index = 0;
        for (int offsetX = 0; offsetX < PatchWidth; offsetX++)
            for (int offsetY = 0; offsetY < PatchHeight; offsetY++)
                tiles[index++] = new Vector2(origin.X + offsetX, origin.Y + offsetY);
        return tiles;
    }

    private static bool IsFreshPatchTile(StardewValley.Farm farm, Vector2 tile)
    {
        if (!IsClearableBuildingTile(farm, tile))
            return false;
        if (farm.terrainFeatures.TryGetValue(tile, out TerrainFeature? feature) && feature is not Grass)
            return false;
        if (farm.furniture.Any(piece => piece is not null && piece.TileLocation == tile))
            return false;
        if (farm.largeTerrainFeatures.Any(feature => feature is not null && feature.Tile == tile))
            return false;
        return true;
    }
}

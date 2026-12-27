using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Network;
using StardewValley.TerrainFeatures;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class PairedCompanionAdvancedFarmSetupTests
{
    private const string EnvironmentVariable = "GAMEBUDDY_PAIRED_ADVANCED_FARM";

    [Fact]
    public void AdvancedFarmIsOptInAndLeavesTheDefaultPairedSetupUnchanged()
    {
        PairedCompanionAdvancedFarmSetup.IsEnabled(null).Should().BeFalse();
        PairedCompanionAdvancedFarmSetup.IsEnabled(string.Empty).Should().BeFalse();
        PairedCompanionAdvancedFarmSetup.IsEnabled("0").Should().BeFalse();
        PairedCompanionAdvancedFarmSetup.IsEnabled("true").Should().BeFalse();
        PairedCompanionAdvancedFarmSetup.IsEnabled("1").Should().BeTrue();

        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        using StaticScope _ = StaticScope.Install();
        Farm farm = CreateFarm();
        SeedActorCraftingRecipes(harness.Actor);
        string? previous = Environment.GetEnvironmentVariable(EnvironmentVariable);
        try
        {
            Environment.SetEnvironmentVariable(EnvironmentVariable, null);
            FixtureRecordStream.PlacementAnchors anchors = Anchors(new Vector2(8, 8), new Vector2(14, 8));
            PairedCompanionWorkshopSetup.ApplyScenarioWorldSetup(
                farm,
                anchors,
                PairedCompanionWorkshopSetup.ResolveScenarioSpec("native_paired_companion_v1"));
            farm.objects.Count().Should().Be(0, "the default paired setup places no advanced-farm props");
            farm.buildings.Count.Should().Be(0, "the default paired setup creates no starter coop or silo");
            farm.terrainFeatures.Count().Should().Be(0, "the default paired setup tills no advanced-farm patch");
            Game1.timeOfDay.Should().Be(600);

            List<string> given = new();
            PairedCompanionWorkshopSetup.GrantAllPairedCompanionKitItems(
                harness.Actor,
                (name, item) =>
                {
                    if (harness.Actor.addItemToInventory(item) is null)
                        given.Add(name);
                },
                "native_paired_companion_v1");
            given.Should().NotContain(PairedCompanionAdvancedFarmSetup.StarterKit.Select(entry => entry.Name));
            foreach (string recipe in PairedCompanionAdvancedFarmSetup.UnlockedRecipes)
                harness.Actor.craftingRecipes.ContainsKey(recipe).Should().BeFalse(
                    $"the default kit must not unlock the advanced-farm recipe {recipe}");
            foreach (AdvancedFarmKitEntry entry in PairedCompanionAdvancedFarmSetup.StarterKit)
                HeldCount(harness.Actor, entry.QualifiedItemId).Should().Be(0);
        }
        finally
        {
            Environment.SetEnvironmentVariable(EnvironmentVariable, previous);
        }
    }

    [Fact]
    public void AdvancedFarmPreparesTilledPatchCoopSiloHayAndChickensIdempotently()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        using StaticScope _ = StaticScope.Install();
        Farm farm = CreateFarm();
        SeedActorCraftingRecipes(harness.Actor);
        Vector2 anchor = new(8, 8);
        string? previous = Environment.GetEnvironmentVariable(EnvironmentVariable);
        try
        {
            Environment.SetEnvironmentVariable(EnvironmentVariable, PairedCompanionAdvancedFarmSetup.OptInValue);

            AdvancedFarmWorldSummary first = PairedCompanionAdvancedFarmSetup.EnsureWorldSetup(
                farm,
                anchor,
                enabled: true,
                chickenFactory: (type, id, ownerId) =>
                {
                    FarmAnimal chicken = new();
                    chicken.type.Value = type;
                    chicken.myID.Value = id;
                    chicken.ownerID.Value = ownerId;
                    chicken.age.Value = 5;
                    var sprite = (FarmerSprite)System.Runtime.Serialization.FormatterServices.GetUninitializedObject(typeof(FarmerSprite));
                    typeof(AnimatedSprite).GetField("spriteWidth", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public)?.SetValue(sprite, new Netcode.NetInt(16));
                    typeof(AnimatedSprite).GetField("spriteHeight", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public)?.SetValue(sprite, new Netcode.NetInt(16));
                    typeof(Character).GetField("sprite", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public)?.SetValue(chicken, new Netcode.NetRef<AnimatedSprite> { Value = sprite });
                    return chicken;
                },
                adopt: (house, chicken) =>
                {
                    house.animals.Add(chicken.myID.Value, chicken);
                    house.animalsThatLiveHere.Add(chicken.myID.Value);
                    chicken.currentLocation = house;
                    chicken.homeInterior = house;
                })
                ?? throw new InvalidOperationException("advanced setup returned no summary");

            int patchTileCount = farm.terrainFeatures.Values.OfType<HoeDirt>().Count(dirt => dirt.crop is null);
            patchTileCount.Should().Be(PairedCompanionAdvancedFarmSetup.PatchWidth * PairedCompanionAdvancedFarmSetup.PatchHeight,
                "the advanced farm tills one clean, empty 7x7 crop patch");
            first.PatchTiles.Should().HaveCount(patchTileCount);
            first.PatchTiles.Should().OnlyHaveUniqueItems();
            foreach (Vector2 tile in first.PatchTiles)
            {
                farm.terrainFeatures[tile].Should().BeOfType<HoeDirt>();
                ((HoeDirt)farm.terrainFeatures[tile]).crop.Should().BeNull("the patch leaves planting and layout to the companion");
                farm.objects.ContainsKey(tile).Should().BeFalse("no sprinkler or scarecrow is pre-placed on the patch");
            }
            farm.objects.Values.Should().NotContain(item =>
                item.QualifiedItemId == "(O)621" || item.QualifiedItemId == "(O)645" || item.QualifiedItemId == "(BC)8",
                "sprinklers and scarecrows stay in the companion's kit for her to design the layout");

            Building coop = farm.buildings.Should().ContainSingle(building => building.buildingType.Value == "Coop").Subject;
            Building silo = farm.buildings.Should().ContainSingle(building => building.buildingType.Value == "Silo").Subject;
            coop.daysOfConstructionLeft.Value.Should().Be(0);
            silo.daysOfConstructionLeft.Value.Should().Be(0);
            first.CoopCreated.Should().BeTrue();
            first.SiloCreated.Should().BeTrue();
            first.CoopTile.Should().Be(new Vector2(coop.tileX.Value, coop.tileY.Value));
            first.SiloTile.Should().Be(new Vector2(silo.tileX.Value, silo.tileY.Value));

            AnimalHouse house = coop.GetIndoors().Should().BeOfType<AnimalHouse>().Subject;
            house.animals.Values.Should().HaveCount(2);
            house.animals.Values.Should().OnlyContain(animal => animal.type.Value == "White Chicken");
            house.animals.Values.Should().OnlyContain(animal => animal.isAdult());
            farm.GetHayCapacity().Should().BeGreaterThan(0);
            farm.piecesOfHay.Value.Should().BeGreaterThanOrEqualTo(PairedCompanionAdvancedFarmSetup.StarterChickenCount);
            first.Hay.Should().Be(farm.piecesOfHay.Value);
            first.Chickens.Should().Be(2);

            AdvancedFarmWorldSummary second = PairedCompanionAdvancedFarmSetup.EnsureWorldSetup(farm, anchor, enabled: true)
                ?? throw new InvalidOperationException("advanced setup returned no summary on the second call");
            second.PatchCreated.Should().BeFalse("the existing patch is reused");
            second.PatchTiles.Should().Equal(first.PatchTiles);
            second.CoopCreated.Should().BeFalse("no second coop is created on resume");
            second.SiloCreated.Should().BeFalse("no second silo is created on resume");
            second.Chickens.Should().Be(2);
            second.Hay.Should().Be(first.Hay);
            farm.terrainFeatures.Values.OfType<HoeDirt>().Count(dirt => dirt.crop is null).Should().Be(patchTileCount);
            farm.buildings.Should().HaveCount(2);
            house.animals.Values.Should().HaveCount(2);

            FixtureRecordStream.PlacementAnchors anchors = Anchors(anchor, new Vector2(14, 8));
            PairedCompanionWorkshopSetup.ApplyScenarioWorldSetup(
                farm,
                anchors,
                PairedCompanionWorkshopSetup.ResolveScenarioSpec("native_paired_companion_v1"));
            PairedCompanionWorkshopSetup.ApplyScenarioWorldSetup(
                farm,
                anchors,
                PairedCompanionWorkshopSetup.ResolveScenarioSpec("native_paired_companion_v1"));
            farm.buildings.Should().HaveCount(2, "the scenario hook is idempotent too");
            house.animals.Values.Should().HaveCount(2);
            farm.terrainFeatures.Values.OfType<HoeDirt>().Count(dirt => dirt.crop is null).Should().Be(patchTileCount);
        }
        finally
        {
            Environment.SetEnvironmentVariable(EnvironmentVariable, previous);
        }
    }

    [Fact]
    public void AdvancedFarmCompanionKitUnlocksRecipesAndIsIdempotentWhenAlreadyHeld()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        using StaticScope _ = StaticScope.Install();
        Farmer actor = harness.Actor;
        SeedActorCraftingRecipes(actor);
        string? previous = Environment.GetEnvironmentVariable(EnvironmentVariable);
        try
        {
            Environment.SetEnvironmentVariable(EnvironmentVariable, PairedCompanionAdvancedFarmSetup.OptInValue);
            List<string> given = new();
            void Give(string name, Item item)
            {
                if (actor.addItemToInventory(item) is null)
                    given.Add(name);
            }

            PairedCompanionWorkshopSetup.GrantAllPairedCompanionKitItems(actor, Give, "native_paired_companion_v1");

            foreach (string recipe in PairedCompanionAdvancedFarmSetup.UnlockedRecipes)
            {
                CraftingRecipe.craftingRecipes.Should().ContainKey(recipe, $"the game data owns the {recipe} recipe");
                actor.craftingRecipes.ContainsKey(recipe).Should().BeTrue($"the companion unlocks {recipe}");
            }
            foreach (AdvancedFarmKitEntry entry in PairedCompanionAdvancedFarmSetup.StarterKit)
            {
                given.Should().Contain(entry.Name);
                HeldCount(actor, entry.QualifiedItemId).Should().Be(entry.Count);
            }

            int givenAfterFirstGrant = given.Count;
            PairedCompanionWorkshopSetup.GrantAllPairedCompanionKitItems(actor, Give, "native_paired_companion_v1");
            given.Count.Should().Be(givenAfterFirstGrant, "already-held kit items and recipes are not granted again");
            foreach (AdvancedFarmKitEntry entry in PairedCompanionAdvancedFarmSetup.StarterKit)
                HeldCount(actor, entry.QualifiedItemId).Should().Be(entry.Count);
        }
        finally
        {
            Environment.SetEnvironmentVariable(EnvironmentVariable, previous);
        }
    }

    private static void SeedActorCraftingRecipes(Farmer actor)
    {
        FieldInfo field = typeof(Farmer).GetField("craftingRecipes", BindingFlags.Public | BindingFlags.Instance)!;
        if (field.GetValue(actor) is null)
            field.SetValue(actor, new NetStringDictionary<int, NetInt>());
    }

    private static int HeldCount(Farmer actor, string qualifiedItemId) =>
        actor.Items.Where(item => item is not null && item.QualifiedItemId == qualifiedItemId).Sum(item => item.Stack);

    private static FixtureRecordStream.PlacementAnchors Anchors(Vector2 chest, Vector2 crop) =>
        new(
            Crop: new FixtureRecordStream.PlacementSubject(crop, "(O)400", "Strawberry", string.Empty),
            Chest: new FixtureRecordStream.PlacementSubject(chest, "(O)388", "Wood", string.Empty),
            SeparationMinimum: ModEntry.PairedCompanionSeparationMinimumTiles,
            SeparationMaximum: ModEntry.PairedCompanionSeparationMaximumTiles);

    private static Farm CreateFarm()
    {
        var farm = new Farm();
        var map = new xTile.Map();
        var size = new xTile.Dimensions.Size(30, 30);
        var tileSize = new xTile.Dimensions.Size(64, 64);
        var back = new xTile.Layers.Layer("Back", map, size, tileSize);
        var buildings = new xTile.Layers.Layer("Buildings", map, size, tileSize);
        var front = new xTile.Layers.Layer("Front", map, size, tileSize);
        map.AddLayer(back);
        map.AddLayer(buildings);
        map.AddLayer(front);
        var sheet = new xTile.Tiles.TileSheet("spring", map, "Maps/spring_outdoorsTileSheet", tileSize, tileSize);
        map.AddTileSheet(sheet);
        for (int x = 0; x < size.Width; x++)
        {
            for (int y = 0; y < size.Height; y++)
            {
                var tile = new xTile.Tiles.StaticTile(back, sheet, xTile.Tiles.BlendMode.Alpha, 0);
                tile.Properties["Diggable"] = "T";
                tile.Properties["Buildable"] = "T";
                back.Tiles[x, y] = tile;
            }
        }
        farm.map = map;
        farm.IsFarm = true;
        typeof(GameLocation)
            .GetField("name", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(farm, new NetString("Farm"));
        Game1._locationLookup ??= new Dictionary<string, GameLocation>(StringComparer.OrdinalIgnoreCase);
        Game1._locationLookup["Farm"] = farm;
        Game1.game1!._locations!.Add(farm);
        return farm;
    }

    private sealed class StaticScope : IDisposable
    {
        private const BindingFlags AnyStatic = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
        private readonly FieldInfo multiplayerField = typeof(Game1).GetField("multiplayer", AnyStatic)!;
        private readonly FieldInfo logField = typeof(Game1).GetField("log", AnyStatic)!;
        private readonly object? previousMultiplayer;
        private readonly object? previousLog;
        private readonly LocalizedContentManager? previousXTileContent;

        private StaticScope()
        {
            previousMultiplayer = multiplayerField.GetValue(null);
            previousLog = logField.GetValue(null);
            previousXTileContent = Game1.game1!.xTileContent;
            multiplayerField.SetValue(null, new Multiplayer());
            Type loggerType = typeof(Game1).Assembly.GetType("StardewValley.Logging.DefaultLogger")!;
            logField.SetValue(null, Activator.CreateInstance(loggerType, new object[] { false, false }));
            Game1.game1.xTileContent = new SyntheticMapContentManager(new NoServices(), "Content");
        }

        internal static StaticScope Install() => new();

        public void Dispose()
        {
            multiplayerField.SetValue(null, previousMultiplayer);
            logField.SetValue(null, previousLog);
            Game1.game1!.xTileContent = previousXTileContent;
        }
    }

    private sealed class SyntheticMapContentManager : LocalizedContentManager
    {
        public SyntheticMapContentManager(IServiceProvider serviceProvider, string rootDirectory)
            : base(serviceProvider, rootDirectory)
        {
        }

        public override T Load<T>(string assetName) =>
            typeof(T) == typeof(xTile.Map) ? (T)(object)CreateSyntheticMap() : base.Load<T>(assetName);

        public override T Load<T>(string assetName, LanguageCode language) =>
            typeof(T) == typeof(xTile.Map) ? (T)(object)CreateSyntheticMap() : base.Load<T>(assetName, language);

        public override LocalizedContentManager CreateTemporary() =>
            new SyntheticMapContentManager(new NoServices(), "Content");

        private static xTile.Map CreateSyntheticMap()
        {
            var map = new xTile.Map();
            var size = new xTile.Dimensions.Size(8, 8);
            var tileSize = new xTile.Dimensions.Size(64, 64);
            map.AddLayer(new xTile.Layers.Layer("Back", map, size, tileSize));
            map.AddLayer(new xTile.Layers.Layer("Buildings", map, size, tileSize));
            map.AddLayer(new xTile.Layers.Layer("Front", map, size, tileSize));
            return map;
        }
    }

    private sealed class NoServices : IServiceProvider
    {
        public object? GetService(Type serviceType) => null;
    }
}

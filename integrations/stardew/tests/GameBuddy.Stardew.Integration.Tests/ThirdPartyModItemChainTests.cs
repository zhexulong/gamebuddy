using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using StardewValley.GameData.Objects;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class ThirdPartyModItemChainTests
{
    private const string SeedItemId = "ThirdPartyMod.GoldenSeed";
    private const string FoodItemId = "ThirdPartyMod.BerryPie";
    private const string SeedQualifiedId = "(O)" + SeedItemId;
    private const string FoodQualifiedId = "(O)" + FoodItemId;

    [Fact]
    public void AThirdPartyModItemTravelsTheWholeReadChainWithoutABusinessWhitelist()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        var originalObjectData = Game1.objectData;
        var originalCropData = Game1.cropData;
        try
        {
            Game1.objectData = new Dictionary<string, ObjectData>(StringComparer.Ordinal)
            {
                [SeedItemId] = new ObjectData
                {
                    Name = "Golden Seed",
                    DisplayName = "Golden Seed",
                    Description = "A seed a content pack added.",
                    Category = StardewValley.Object.SeedsCategory,
                    Edibility = -300,
                    Price = 10,
                },
                [FoodItemId] = new ObjectData
                {
                    Name = "Berry Pie",
                    DisplayName = "Berry Pie",
                    Category = 0,
                    Edibility = 50,
                    IsDrink = false,
                },
            };
            Game1.cropData = new Dictionary<string, StardewValley.GameData.Crops.CropData>(StringComparer.Ordinal)
            {
                [SeedItemId] = new StardewValley.GameData.Crops.CropData
                {
                    Seasons = new List<Season> { Season.Spring },
                },
            };

            world.PutInPackSlot(0, SeedQualifiedId, 2, StardewValley.Object.SeedsCategory);
            world.PutInPackSlot(1, FoodQualifiedId, 1, category: 0);
            ((StardewValley.Object)world.Actor.Items[1]!).Edibility = 50;
            world.StandAt(4, 4);
            world.PlaceEmptyHoeDirt(5, 4);

            IReadOnlyList<BridgeInventoryItemFact> inventory = FarmhandTargetDiscovery.DiscoverInventoryItemFacts(world.Actor);
            inventory.Should().Contain(row =>
                row.Slot == 0
                && row.QualifiedItemId == SeedQualifiedId
                && row.Stack == 2
                && row.DisplayName.Length > 0
            );
            inventory.Should().Contain(row =>
                row.Slot == 1
                && row.QualifiedItemId == FoodQualifiedId
                && row.Stack == 1
                && row.DisplayName.Length > 0
            );

            IReadOnlyList<BridgeFoodTarget> food = FarmhandTargetDiscovery.DiscoverFoodTargets(world.Actor);
            food.Should().Contain(row =>
                row.Slot == 1
                && row.QualifiedItemId == FoodQualifiedId
                && row.Edibility == 50
                && row.IsDrink == false
            );

            IReadOnlyList<BridgeSeedTarget> seeds = FarmhandTargetDiscovery.DiscoverSeedTargets(world.Actor);
            seeds.Should().Contain(row =>
                row.Slot == 0
                && row.QualifiedItemId == SeedQualifiedId
                && row.X == 5
                && row.Y == 4
                && row.CanPlantThisSeedHere
            );

            BridgeDataQueryRow projected = ContentDataQuery.ObjectRow(
                SeedItemId,
                new ObjectData
                {
                    Name = "Golden Seed",
                    DisplayName = "Golden Seed",
                    Description = "A seed a content pack added.",
                    Category = StardewValley.Object.SeedsCategory,
                }
            );
            projected.Fields["displayName"].Should().Be("Golden Seed");
            projected.Fields["description"].Should().Be("A seed a content pack added.");
        }
        finally
        {
            Game1.objectData = originalObjectData;
            Game1.cropData = originalCropData;
        }
    }
}

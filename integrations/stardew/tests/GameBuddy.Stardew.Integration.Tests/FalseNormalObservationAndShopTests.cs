using System;
using System.Collections.Generic;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using StardewValley;
using StardewValley.GameData.Shops;
using Xunit;
using TargetFamilyWorld = GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests.TargetFamilyWorld;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A failed game read must not be published as a normal-looking world fact: an unreadable clock is not 06:00, an
/// unreadable nearby-player scan is not "nobody nearby", and an unreadable shop stock is not an empty shop.
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class FalseNormalObservationAndShopTests
{
    private static ExecutionManager Manager()
    {
        FarmhandCapabilityPublication publication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal));
        return new ExecutionManager(new DummyMonitor(), () => publication);
    }

    [Fact]
    public void AnUnavailableGameTimeIsNotPublishedAsSixHundred()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        int before = Game1.timeOfDay;
        try
        {
            Game1.timeOfDay = 0;
            BridgeLocalObservation? observation = Manager().CreateLocalObservation(world.Actor);
            observation.Should().BeNull("an unavailable clock must not be fabricated as 06:00");
        }
        finally
        {
            Game1.timeOfDay = before;
        }
    }

    [Fact]
    public void AThrowingPlayerNearbyReadIsNotPublishedAsFalse()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        int before = Game1.timeOfDay;
        object? farmersBefore = typeof(Game1)
            .GetField("otherFarmers", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)!
            .GetValue(null);
        try
        {
            Game1.timeOfDay = 610;
            typeof(Game1)
                .GetField("otherFarmers", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)!
                .SetValue(null, null);
            BridgeLocalObservation? observation = Manager().CreateLocalObservation(world.Actor);
            observation.Should().BeNull("a failed nearby-player read must not be published as playerNearby=false");
        }
        finally
        {
            typeof(Game1)
                .GetField("otherFarmers", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)!
                .SetValue(null, farmersBefore);
            Game1.timeOfDay = before;
        }
    }

    private static ShopData SeedShopData() => new()
    {
        Currency = 0,
        Owners = new List<ShopOwnerData> { new() { Name = "Pierre" } },
        Items = new List<ShopItemData>
        {
            new() { Id = "parsnip-seeds", ItemId = "472", Price = 20, AvailableStock = int.MaxValue },
        },
    };

    [Fact]
    public void AThrowingTimeReadIsNotPublishedAsSixHundred()
    {
        BridgeLocalObservation? observation = ExecutionManager.CreateLocalObservation(
            "Farm",
            1,
            2,
            0,
            readTimeOfDay: () => throw new InvalidOperationException("clock unreadable"),
            readPlayerNearby: () => false,
            revision: 7);

        observation.Should().BeNull("a throwing clock read must not be published as 06:00");
    }

    [Fact]
    public void AThrowingPlayerNearbyDelegateIsNotPublishedAsFalse()
    {
        BridgeLocalObservation? observation = ExecutionManager.CreateLocalObservation(
            "Farm",
            1,
            2,
            0,
            readTimeOfDay: () => 610,
            readPlayerNearby: () => throw new InvalidOperationException("farmers unreadable"),
            revision: 7);

        observation.Should().BeNull("a throwing nearby-player read must not be published as playerNearby=false");
    }

    [Fact]
    public void TheNormalObservationPathIsPreserved()
    {
        BridgeLocalObservation? observation = ExecutionManager.CreateLocalObservation(
            "Farm",
            1,
            2,
            3,
            readTimeOfDay: () => 610,
            readPlayerNearby: () => true,
            revision: 7);

        observation.Should().NotBeNull();
        observation!.Location.Should().Be("Farm");
        observation.TileX.Should().Be(1);
        observation.TileY.Should().Be(2);
        observation.Facing.Should().Be(3);
        observation.InGameTime.Should().Be("0610");
        observation.PlayerNearby.Should().BeTrue();
        observation.Revision.Should().Be(7);
    }

    [Fact]
    public void AThrowingStockReadDoesNotPublishAnEmptyShopTarget()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        ShopData shopData = SeedShopData();
        var counter = new ExecutionManager.DiscoveredShopCounter(
            "shop_target_01",
            "SeedShop",
            shopData,
            "Pierre",
            4,
            8,
            OpensNow: true,
            ClosedMessage: null,
            Owner: shopData.Owners[0]);

        BridgeShopTarget? target = ExecutionManager.PublishShopCounter(counter, world.Farm, world.Actor);

        target.Should().BeNull("a throwing stock read must not be published as an empty shop");
    }

    [Fact]
    public void AThrowingStockReadReportsUnreadableRatherThanEmpty()
    {
        bool readable = ExecutionManager.ReadShopStock(
            "SeedShop",
            SeedShopData(),
            out int stockCount,
            out List<string> stockItemIds,
            out Dictionary<string, int> priceByQualifiedItemId,
            out Dictionary<string, bool> recipeByQualifiedItemId);

        readable.Should().BeFalse("the caller must be able to tell an unreadable stock from an empty shop");
        stockCount.Should().Be(0);
        stockItemIds.Should().BeEmpty();
        priceByQualifiedItemId.Should().BeEmpty();
        recipeByQualifiedItemId.Should().BeEmpty();
    }
}

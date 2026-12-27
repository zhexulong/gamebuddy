using System.Linq;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class PlaceOwnedObjectSprinklerAndSlotResolutionTests
{
    [Fact]
    public void ResolveLiveSlot_DistinguishesFoundPresentButUnsupportedAndMissing()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.PutInPackSlot(1, "(O)297", 1);
        harness.PutInPackSlot(2, "(O)621", 1);
        ConfigureObject((StardewValley.Object)harness.Actor.Items[1]!, "297", "(O)297", "Basic");
        ConfigureObject((StardewValley.Object)harness.Actor.Items[2]!, "621", "(O)621", "Crafting");

        ExecutionManager.LiveSlotResolution found = ExecutionManager.ResolveLiveSlot(
            harness.Actor, "(O)621", ExecutionManager.IsPlaceableOwnedObject);
        found.Status.Should().Be(ExecutionManager.LiveSlotStatus.Found);
        found.Slot.Should().Be(2);
        found.Found.Should().BeTrue();
        found.PresentButUnsupported.Should().BeFalse();
        found.Missing.Should().BeFalse();

        ExecutionManager.LiveSlotResolution unsupported = ExecutionManager.ResolveLiveSlot(
            harness.Actor, "(O)297", ExecutionManager.IsPlaceableOwnedObject);
        unsupported.Status.Should().Be(ExecutionManager.LiveSlotStatus.PresentButUnsupported);
        unsupported.Slot.Should().Be(1);
        unsupported.FoundSlot.Should().Be(-1);
        unsupported.PresentButUnsupported.Should().BeTrue();
        unsupported.Item.Should().NotBeNull();
        unsupported.Item!.QualifiedItemId.Should().Be("(O)297");

        ExecutionManager.LiveSlotResolution missing = ExecutionManager.ResolveLiveSlot(
            harness.Actor, "(O)645", ExecutionManager.IsPlaceableOwnedObject);
        missing.Status.Should().Be(ExecutionManager.LiveSlotStatus.Missing);
        missing.Slot.Should().Be(-1);
        missing.Missing.Should().BeTrue();
        missing.Item.Should().BeNull();
    }

    [Theory]
    [InlineData("599", "(O)599")]
    [InlineData("621", "(O)621")]
    [InlineData("645", "(O)645")]
    public void IsPlaceableOwnedObject_AdmitsEverySprinklerTier(string itemId, string qualifiedItemId)
    {
        var sprinkler = new StardewValley.Object { ItemId = itemId, Type = "Crafting" };
        SetQualifiedItemId(sprinkler, qualifiedItemId);

        sprinkler.IsSprinkler().Should().BeTrue();
        ExecutionManager.IsPlaceableOwnedObject(sprinkler).Should().BeTrue();
    }

    [Fact]
    public void IsPlaceableOwnedObject_RejectsGrassStarterBecauseItLandsInTerrainFeatures()
    {
        var grassStarter = new StardewValley.Object { ItemId = "297", Type = "Basic" };
        SetQualifiedItemId(grassStarter, "(O)297");

        grassStarter.IsSprinkler().Should().BeFalse();
        ExecutionManager.IsPlaceableOwnedObject(grassStarter).Should().BeFalse();
    }

    [Fact]
    public void RequestLocalPlaceOwnedObject_RefusesOwnedGrassStarterWithUnsupportedItemNotMissing()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(4, 4);
        harness.World.MakeDiggable(5, 4);
        harness.PutInPackSlot(3, "(O)297", 1);
        ConfigureObject((StardewValley.Object)harness.Actor.Items[3]!, "297", "(O)297", "Basic");
        ExecutionManager manager = harness.Manager("place_owned_object");

        LocalExecutionReceipt rejected = manager.RequestLocalPlaceOwnedObject(
            "req_place_grass_starter", 3, 5, 4, "(O)297", "", harness.Deadline());

        rejected.State.Should().Be(ExecutionState.Rejected, rejected.Evidence);
        rejected.ReasonCode.Should().Be("place_owned_object_unsupported_item", rejected.Evidence);
        rejected.Evidence.Should().Contain("slot_item=(O)297");
        rejected.Evidence.Should().Contain("sprinkler=false");
        rejected.Evidence.Should().NotContain("slot_item=none");
    }

    [Fact]
    public void RequestLocalPlaceOwnedObject_PlacesAnOwnedQualitySprinklerAndConsumesIt()
    {
        IDictionary<string, StardewValley.GameData.FloorsAndPaths.FloorPathData>? floorPathDataBefore = Game1.floorPathData;
        Game1.floorPathData ??= new Dictionary<string, StardewValley.GameData.FloorsAndPaths.FloorPathData>(StringComparer.Ordinal);
        try
        {
            using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
            harness.World.StandAt(4, 4);
            harness.World.MakeDiggable(5, 4);
            harness.PutInPackSlot(2, "(O)621", 1);
            ConfigureObject((StardewValley.Object)harness.Actor.Items[2]!, "621", "(O)621", "Crafting");
            ExecutionManager manager = harness.Manager("place_owned_object");

            LocalExecutionReceipt accepted = manager.RequestLocalPlaceOwnedObject(
                "req_place_sprinkler", 2, 5, 4, "(O)621", "", harness.Deadline());
            accepted.State.Should().NotBe(ExecutionState.Rejected, accepted.Evidence);

            ActionRunnerRun run = harness.RunUntilSettled(manager, "req_place_sprinkler", limit: 120);
            run.Terminal.Should().NotBeNull("the sprinkler placement must settle");
            run.Terminal!.State.Should().Be(ExecutionState.Succeeded, run.Terminal.Evidence);
            run.Terminal.ReasonCode.Should().Be("owned_object_placed");
            harness.Farm.objects.TryGetValue(new Vector2(5, 4), out StardewValley.Object? placed).Should().BeTrue();
            placed!.QualifiedItemId.Should().Be("(O)621");
            (harness.Actor.Items[2]?.Stack ?? 0).Should().Be(0);
        }
        finally
        {
            Game1.floorPathData = floorPathDataBefore!;
        }
    }

    private static void ConfigureObject(StardewValley.Object obj, string itemId, string qualifiedItemId, string type)
    {
        obj.ItemId = itemId;
        obj.Type = type;
        obj.ParentSheetIndex = int.Parse(itemId);
        obj.bigCraftable.Value = false;
        SetQualifiedItemId(obj, qualifiedItemId);
    }

    private static void SetQualifiedItemId(Item item, string qualifiedItemId) =>
        typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
            .SetValue(item, qualifiedItemId);
}

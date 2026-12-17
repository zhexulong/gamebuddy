using System;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class PlaceOwnedObjectResolvedAtExecutionTests
{
    [Fact]
public void AnOwnedFurnacePlacedBesideTheActorResolvesItsTargetAtExecution()
{
    using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
    harness.World.StandAt(4, 4);
    harness.World.MakeDiggable(5, 4);
    harness.PutInPackSlot(2, "(BC)13", 1);
    var furnace = (StardewValley.Object)harness.Actor.Items[2]!;
    furnace.bigCraftable.Value = true;
    furnace.Type = "Crafting";
    furnace.ParentSheetIndex = 13;
    furnace.Category = -9;
    furnace.Edibility = -300;
    furnace.ItemId = "13";
    typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
        .SetValue(furnace, "(BC)13");
    ExecutionManager manager = harness.Manager("place_owned_object");

    LocalExecutionReceipt accepted = manager.RequestLocalPlaceOwnedObject(
        "req_place_without_target_id", 2, 5, 4, "(BC)13", "", harness.Deadline());
    accepted.State.Should().NotBe(ExecutionState.Rejected, accepted.Evidence);

    ActionRunnerRun run = harness.RunUntilSettled(manager, "req_place_without_target_id", limit: 120);
    run.Terminal.Should().NotBeNull("the placement must settle");
    run.Terminal!.State.Should().Be(ExecutionState.Succeeded, run.Terminal.Evidence);
    run.Terminal.ReasonCode.Should().Be("owned_object_placed");
    harness.Farm.objects.ContainsKey(new Microsoft.Xna.Framework.Vector2(5, 4)).Should().BeTrue("the furnace rests on the requested tile");
    (harness.Actor.Items[2]?.Stack ?? 0).Should().Be(0, "the placed piece was consumed from its own slot");
}

[Fact]
public void AFarTileRequestWithoutATargetIdWalksInsteadOfRefusingAsChanged()
{
    using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
    harness.World.StandAt(4, 4);
    for (int x = 3; x <= 10; x++)
    for (int y = 3; y <= 10; y++)
        harness.World.MakeDiggable(x, y);
    harness.PutInPackSlot(2, "(BC)13", 1);
    var furnace = (StardewValley.Object)harness.Actor.Items[2]!;
    furnace.bigCraftable.Value = true;
    furnace.Type = "Crafting";
    furnace.ParentSheetIndex = 13;
    furnace.Category = -9;
    furnace.Edibility = -300;
    furnace.ItemId = "13";
    typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
        .SetValue(furnace, "(BC)13");
    ExecutionManager manager = harness.Manager("place_owned_object");

    LocalExecutionReceipt accepted = manager.RequestLocalPlaceOwnedObject(
        "req_place_far_without_target_id", 2, 8, 8, "(BC)13", "", harness.Deadline());

    accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
    accepted.Evidence.Should().Contain("approach=adjacent", "a far tile without a candidate id still dispatches the walk rather than refusing");
}

}

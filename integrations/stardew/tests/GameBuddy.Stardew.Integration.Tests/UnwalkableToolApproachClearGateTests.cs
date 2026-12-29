using System;
using System.Collections.Generic;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Tools;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class UnwalkableToolApproachClearGateTests
{
    private const int Row = 3;
    private const int ActorX = 2;
    private const int TargetX = 10;
    private const int FirstWeedX = 6;
    private const int SecondWeedX = 7;
    private const int GoalTileX = 9;

    [Theory]
    [InlineData("refill_watering_can", 201)]
    [InlineData("fish_here", 202)]
    public void AnUnwalkableToolTargetBehindWeedsClearsTheCorridorToItsStandingTile(
        string actionId,
        int suffix)
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        PrepareTarget(world, actionId, TargetX, Row);
        world.PlaceWeed(FirstWeedX, Row);
        world.PlaceWeed(SecondWeedX, Row);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager(actionId, PathClearancePolicy.Action);
        using ToolSwingProcessScope swingScope = ToolSwingProcessScope.Create();
        string requestId = $"req_unwalkable_{actionId}_{suffix}";

        LocalExecutionReceipt accepted = Request(manager, actionId, requestId, TargetX, Row);
        accepted.State.Should().Be(ExecutionState.Accepted, $"{actionId} must walk and clear to a standing tile: {accepted.ReasonCode};{accepted.Evidence}");
        Field(accepted.Evidence!, "approach").Should().Be("clear_step");
        Field(accepted.Evidence!, "clear_step").Should().Be($"weed@{FirstWeedX},{Row}");
        Field(accepted.Evidence!, "stand_at").Should().Be($"{FirstWeedX - 1},{Row}");
        Field(accepted.Evidence!, "requested").Should().Be($"{TargetX},{Row}");
        Field(accepted.Evidence!, "path_clear_leg").Should().Be("approach");

        ArriveAt(world, manager, FirstWeedX - 1, Row);
        LocalExecutionReceipt cutOne = Cut(manager, requestId, 1);
        cutOne.State.Should().Be(ExecutionState.Accepted, cutOne.Evidence);
        cutOne.ReasonCode.Should().Be("tool_swing_started");

        LandTheSwing(manager, world, FirstWeedX, Row, CutId(requestId, 1));
        LocalExecutionReceipt resumedOne = Receipt(manager, requestId);
        resumedOne.State.Should().Be(ExecutionState.Accepted, resumedOne.Evidence);
        Field(resumedOne.Evidence!, "path_clear_leg").Should().Be("approach");
        Field(resumedOne.Evidence!, "cut").Should().Be($"weed@{FirstWeedX},{Row}");
        Field(resumedOne.Evidence!, "clear_step").Should().Be($"weed@{SecondWeedX},{Row}");

        ArriveAt(world, manager, FirstWeedX, Row);
        LocalExecutionReceipt cutTwo = Cut(manager, requestId, 2);
        cutTwo.State.Should().Be(ExecutionState.Accepted, cutTwo.Evidence);
        LandTheSwing(manager, world, SecondWeedX, Row, CutId(requestId, 2));
        LocalExecutionReceipt resumedTwo = Receipt(manager, requestId);
        resumedTwo.State.Should().Be(ExecutionState.Accepted, resumedTwo.Evidence);
        Field(resumedTwo.Evidence!, "path_clear_leg").Should().Be("approach");
        Field(resumedTwo.Evidence!, "cut").Should().Be($"weed@{SecondWeedX},{Row}");
        Field(resumedTwo.Evidence!, "resumed").Should().Be("true");

        StandOn(world, GoalTileX, Row);
        if (actionId == "refill_watering_can")
        {
            manager.Update();
            LocalExecutionReceipt afterArrival = Receipt(manager, requestId);
            afterArrival.State.Should().Be(ExecutionState.Accepted, afterArrival.Evidence);
            afterArrival.ReasonCode.Should().Be("tool_swing_started");
        }
        LocalExecutionReceipt finalReceipt = Receipt(manager, requestId);
        finalReceipt.State.Should().Be(ExecutionState.Accepted, finalReceipt.Evidence);
        finalReceipt.ReasonCode.Should().NotBe(StardewBodyController.ClearStepBlockedReasonCode);
        finalReceipt.ReasonCode.Should().NotStartWith("no_reachable_approach");
        ((int)world.Actor.Tile.X, (int)world.Actor.Tile.Y).Should().Be((GoalTileX, Row));
        world.Farm.objects.ContainsKey(new Vector2(TargetX, Row)).Should().BeFalse(
            "the unwalkable target tile is not walked onto or cleared by the approach");
    }

    [Fact]
    public void AnUnwalkableToolTargetStopsAtANonCutWeedsBlockerWithoutClearingIt()
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        PrepareTarget(world, "refill_watering_can", TargetX, Row);
        world.PlaceRock(FirstWeedX, Row, durability: 1);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager("refill_watering_can", PathClearancePolicy.Action);
        using ToolSwingProcessScope swingScope = ToolSwingProcessScope.Create();
        const string requestId = "req_unwalkable_refill_stone";

        LocalExecutionReceipt accepted = Request(manager, "refill_watering_can", requestId, TargetX, Row);
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
        Field(accepted.Evidence!, "clear_step").Should().Be($"rock@{FirstWeedX},{Row}");

        ArriveAt(world, manager, FirstWeedX - 1, Row);
        LocalExecutionReceipt settled = Receipt(manager, requestId);
        settled.State.Should().Be(ExecutionState.Failed, settled.Evidence);
        settled.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
        settled.Evidence.Should().Contain($"blocker_occupant=stone@{FirstWeedX},{Row}");
        manager.TryGetReceipt(CutId(requestId, 1), out _).Should().BeFalse(
            "the approach path-clear only cuts the action the clear surface permits");
        world.Farm.objects.ContainsKey(new Vector2(FirstWeedX, Row)).Should().BeTrue();
    }

    private static void PrepareTarget(TargetFamilyWorld world, string actionId, int x, int y)
    {
        if (actionId == "refill_watering_can")
        {
            typeof(Game1).GetField("buildingData", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)!
                .SetValue(null, new Dictionary<string, StardewValley.GameData.Buildings.BuildingData>());
            world.PutToolInPackSlot(1, typeof(WateringCan), "(T)WateringCan", upgradeLevel: 0);
            WateringCan can = (WateringCan)world.Actor.Items[1]!;
            can.waterCanMax = 40;
            can.WaterLeft = 1;
            world.PlaceFishPond(x, y);
            return;
        }

        world.PutToolInPackSlot(1, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
        world.MakeWater(x, y);
        world.Farm.largeTerrainFeatures.Add(new StardewValley.TerrainFeatures.Bush(new Vector2(x, y), 0, world.Farm));
    }

    private static LocalExecutionReceipt Request(ExecutionManager manager, string actionId, string requestId, int x, int y) =>
        actionId == "refill_watering_can"
            ? manager.RequestLocalRefillWateringCan(
                requestId,
                1,
                x,
                y,
                ExecutionManager.BuildRefillWateringCanTargetId(Game1.player.currentLocation, x, y),
                Deadline())
            : manager.RequestLocalFishHere(
                requestId,
                x,
                y,
                ExecutionManager.BuildWaterTargetId(Game1.player.currentLocation, x, y),
                Deadline());

    private static string CutId(string requestId, int hop) => $"{requestId}~pathclear{hop}";

    private static LocalExecutionReceipt Cut(ExecutionManager manager, string requestId, int hop)
    {
        manager.TryGetReceipt(CutId(requestId, hop), out LocalExecutionReceipt receipt).Should().BeTrue(
            $"the approach leg minted path-clear hop {hop}: {Receipt(manager, requestId).Evidence}");
        return receipt;
    }

    private static void LandTheSwing(ExecutionManager manager, TargetFamilyWorld world, int x, int y, string cutRequestId)
    {
        Game1.player.completelyStopAnimatingOrDoingAction();
        world.Farm.objects.Remove(new Vector2(x, y));
        manager.Update();
        manager.TryGetReceipt(cutRequestId, out LocalExecutionReceipt cut).Should().BeTrue();
        cut.State.Should().NotBe(ExecutionState.Accepted, cut.Evidence);
    }

    private static void ArriveAt(TargetFamilyWorld world, ExecutionManager manager, int x, int y)
    {
        world.StandAt(x, y);
        manager.Update();
    }

    private static void StandOn(TargetFamilyWorld world, int x, int y)
    {
        Vector2 standingPixel = TileStopWindow.Centre(new Vector2(x, y));
        world.Actor.Position += standingPixel - world.Actor.StandingPixel.ToVector2();
    }

    private static LocalExecutionReceipt Receipt(ExecutionManager manager, string requestId)
    {
        manager.TryGetReceipt(requestId, out LocalExecutionReceipt receipt).Should().BeTrue($"a receipt exists for {requestId}");
        return receipt;
    }

    private static string? Field(string evidence, string name)
    {
        foreach (string entry in evidence.Split(';'))
        {
            int equals = entry.IndexOf('=');
            if (equals > 0 && entry[..equals] == name)
                return entry[(equals + 1)..];
        }

        return null;
    }

    private static long Deadline() => DateTimeOffset.UtcNow.AddSeconds(30).ToUnixTimeMilliseconds();
}

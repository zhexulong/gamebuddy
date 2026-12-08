using System;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Tools;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A REFILL IS AN ENGINE SWING. The fill runs inside the engine's own `Farmer.useTool` frame, which is later than the frame that accepts
/// the request, so the accepting frame must leave the can in her hand with its water untouched - and the terminal is the one
/// `RefillSettlement.Verdict` grades.
///
/// <para>
/// THE WATER SOURCE IS A BUILDING IDENTITY. `GameLocation.CanRefillWateringCanOnTile` accepts a tile covered by a building whose
/// `CanRefillWateringCan()` answers true, and `FishPond` is the override that does (`daysOfConstructionLeft.Value &lt;= 0`).
/// `TargetFamilyWorld.PlaceFishPond` builds it the way this fixture builds every engine object: an uninitialised instance whose net fields
/// are seeded the way their initialisers would have been.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class RefillWateringCanSwingTests
{
    private const int TargetX = 10;
    private const int TargetY = 8;

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    [Fact]
    public void ARefillRequestIsAcceptedAndTheEngineAimsTheSwingAtTheWaterItAsked()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(WateringCan), "(T)WateringCan", upgradeLevel: 0);
        WateringCan can = (WateringCan)Game1.player.Items[0]!;
        // `WateringCan.waterCanMax` is `public int waterCanMax = 40;` (`WateringCan.cs:21`) - a field initialiser an uninitialised tool
        // never ran, and the engine's own refill guard reads `WaterLeft >= waterCanMax`, so a can that reports 0 refuses every refill.
        can.waterCanMax = 40;
        can.WaterLeft = 1;
        can.Should().NotBeNull("the slot holds the can the request names");
        can.waterCanMax.Should().BeGreaterThan(
            1,
            $"a can that reports waterCanMax={can.waterCanMax} refuses every refill: the guard reads WaterLeft >= waterCanMax");
        world.PlaceFishPond(TargetX, TargetY);
        string targetId = ExecutionManager.BuildRefillWateringCanTargetId(world.Farm, TargetX, TargetY);
        world.StandAt(TargetX + 1, TargetY);
        ExecutionManager manager = world.NewExecutionManager("refill_watering_can");

        LocalExecutionReceipt accepted = manager.RequestLocalRefillWateringCan(
            "req_refill_swing",
            0,
            TargetX,
            TargetY,
            targetId,
            Deadline());

        accepted.State.Should().Be(
            ExecutionState.Accepted,
            $"a refill is a swing the engine plays - got {accepted.State}/{accepted.ReasonCode}: {accepted.Evidence}");
        accepted.ReasonCode.Should().Be("tool_swing_started");
        Game1.player.UsingTool.Should().BeTrue("the accepting frame is the frame the swing was lit in");
        can.WaterLeft.Should().Be(1, "the fill runs in the engine's own useTool frame, not on acceptance");
        Game1.player.CurrentToolIndex.Should().Be(
            0,
            "the can must stay in the hand for the fill - restoring here would hand the engine the previous tool");
        BodySlotSeeding.Peek(manager, "activeToolSwing").Should().NotBeNull("the body is held for the whole swing");
        Game1.player.GetToolLocation().Should().Be(
            new Vector2((TargetX * 64f) + 32f, (TargetY * 64f) + 32f),
            "the engine's own aim answers the water tile the request named");

        Game1.player.completelyStopAnimatingOrDoingAction();
        manager.Update();
        Game1.player.UsingTool.Should().BeFalse("the engine's own stop ends the swing");
        BodySlotSeeding.Peek(manager, "activeToolSwing").Should().BeNull("an interrupted swing must not keep the body");
    }
}

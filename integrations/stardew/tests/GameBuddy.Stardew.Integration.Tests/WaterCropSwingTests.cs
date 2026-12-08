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
/// A WATERING IS AN ENGINE SWING. The handler used to call `UseNativeToolOnTile` and settle in the same tick, which meant a receipt
/// could report `crop_watered` for a swing the player never saw.
///
/// <para>
/// WHAT THIS FILE CAN AND CANNOT PROVE, stated because the difference is a measured fact rather than a preference: the accepting
/// half (the request is <c>Accepted</c>, the engine is animating, the body slot is held, and the engine's own aim answers the tile
/// the request named) runs headless, and the verdict that turns two readings into a terminal is a pure function tested directly.
/// The LANDING is not driven here - `WateringCan.DoFunction` spawns an animated water sprite on the frame the effect lands and
/// `TemporaryAnimatedSprite.loadTexture` (`:675`) needs content a headless fixture does not carry - so a swing's landing is measured
/// by a live run's receipt, `till_soil` being the family's existing example (`bdc21ca6`, `485147d9`).
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class WaterCropSwingTests
{
    private const int TargetX = 10;
    private const int TargetY = 8;

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    private static string CropTargetId(TargetFamilyWorld world, int x, int y, StardewValley.TerrainFeatures.HoeDirt dirt) =>
        ExecutionManager.BuildCropTargetId(world.Farm, x, y, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value);

    [Fact]
    public void AWateringRequestIsAcceptedAndTheEngineAimsTheSwingAtTheCropItAsked()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(WateringCan), "(T)WateringCan", upgradeLevel: 0);
        StardewValley.TerrainFeatures.HoeDirt dirt = world.PlaceWaterableCrop(TargetX, TargetY);
        string targetId = CropTargetId(world, TargetX, TargetY, dirt);
        world.StandAt(TargetX + 1, TargetY);
        ExecutionManager manager = world.NewExecutionManager("water_crop");

        LocalExecutionReceipt accepted = manager.RequestLocalWaterCrop(
            "req_water_swing",
            TargetX,
            TargetY,
            targetId,
            charge: 0,
            requestedDeadlineMs: Deadline());

        accepted.State.Should().Be(
            ExecutionState.Accepted,
            $"a watering is a swing the engine plays - got {accepted.State}/{accepted.ReasonCode}: {accepted.Evidence}");
        accepted.ReasonCode.Should().Be("tool_swing_started");
        Game1.player.UsingTool.Should().BeTrue("the accepting frame is the frame the swing was lit in");
        BodySlotSeeding.Peek(manager, "activeToolSwing").Should().NotBeNull(
            "the body is held for the whole swing, so a second action cannot stand her on another tile mid-animation");
        Game1.player.GetToolLocation().Should().Be(
            new Vector2((TargetX * 64f) + 32f, (TargetY * 64f) + 32f),
            "the engine's own aim answers the crop the request named, on the click path and on the facing path alike");

        // END THE SWING THE WAY AN INTERRUPTION DOES, and check what that leaves behind: the engine's own stop clears `UsingTool`, the
        // frame loop then gives the aim back and frees the body. Without this teardown the test leaves a frozen arm on a process-wide
        // Harmony patch for every later case in the collection - measured: `EngineToolSwingTests` went red on exactly that.
        Game1.player.completelyStopAnimatingOrDoingAction();
        manager.Update();
        Game1.player.UsingTool.Should().BeFalse("the engine's own stop ends the swing");
        BodySlotSeeding.Peek(manager, "activeToolSwing").Should().BeNull("an interrupted swing must not keep the body");
    }

    [Theory]
    [InlineData(false, true, ExecutionState.Succeeded, CropWaterSettlement.Watered)]
    [InlineData(false, false, ExecutionState.Uncertain, CropWaterSettlement.Unavailable)]
    [InlineData(true, true, ExecutionState.Succeeded, "crop_already_watered")]
    [InlineData(true, false, ExecutionState.Succeeded, "crop_already_watered")]
    public void TheVerdictIsTheTwoReadingsAndNothingElse(bool beforeWatered, bool afterWatered, ExecutionState state, string reasonCode)
    {
        (ExecutionState actualState, string actualReason) = CropWaterSettlement.Verdict(beforeWatered, afterWatered, "crop_already_watered");

        actualState.Should().Be(state, "a swing that wrote the tile the request named is what the terminal reports");
        actualReason.Should().Be(reasonCode, "the reason code names the clause the reading answered");
    }
}

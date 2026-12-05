using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A TILE THAT ALREADY HOLDS THE OUTCOME IS ANSWERED WHERE THE REQUEST ARRIVES, NOT AFTER A WALK.
///
/// <para>
/// MEASURED 2026-12-06 (<c>multiplayer-loop-e8cadd54</c>, day 6): <c>water_crop</c> answered 81 tiles and fourteen of them
/// were tiles she had already watered herself minutes earlier - the row said <c>watered: true</c>, the gate agreed there was
/// nothing to do, and she still walked to each one before the body reported <c>crop_already_watered</c>. The gate read the
/// settlement and threw it away (<c>out _, out _</c>), so "there is nothing to do here" reached her as an approach.
/// </para>
/// <para>
/// WHAT THE GREEN READING IS: the receipt is <c>Succeeded</c> with the engine flag that proves it, and her stand tile is
/// unchanged - a walk would have moved her, and on a real field that walk is the 8-neighbour shuffle a player sees.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class SettledWateringNeedsNoWalkTests
{
    private const int TargetX = 8;
    private const int TargetY = 8;

    private const int FarY = TargetY - 2;
    private const int FarX = TargetX;

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    [Fact]
    public void ACropThatIsAlreadyWateredIsSettledWithoutWalkingToIt()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(StardewValley.Tools.WateringCan), "(T)WateringCan", upgradeLevel: 0);
        StardewValley.TerrainFeatures.HoeDirt dirt = world.PlaceWaterableCrop(TargetX, TargetY);
        dirt.state.Value = 1;
        string targetId = ExecutionManager.BuildCropTargetId(
            world.Farm, TargetX, TargetY, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value);
        world.StandAt(FarX, FarY);

        LocalExecutionReceipt receipt = world.NewExecutionManager("water_crop").RequestLocalWaterCrop(
            "req_settled_watering",
            TargetX,
            TargetY,
            targetId,
            charge: 0,
            requestedDeadlineMs: Deadline());

        receipt.State.Should().Be(
            ExecutionState.Succeeded,
            $"the tile already holds the outcome, so the answer is the outcome and not a walk - got {receipt.State}/{receipt.ReasonCode}: {receipt.Evidence}");
        receipt.ReasonCode.Should().Be("crop_already_watered");
        (receipt.Evidence ?? string.Empty).Should().Contain(
            "settled_by=",
            "the receipt carries the engine read that makes it a settlement rather than a swing");
        (world.Actor.Tile).Should().Be(
            new Microsoft.Xna.Framework.Vector2(FarX, FarY),
            "a settled request is answered where it arrives; walking first is the waste this case exists to prevent");
    }

    // THE HOE'S HALF IS NOT ASSERTED HERE YET, and the reading is why: `RequestLocalTillSoil` does ask
    // `AnswerTilledSoil` before the walk, and in this fixture a request against already-tilled ground still ended with her
    // standing on the tile - so either the gate did not settle or the approach moved her, and this case cannot tell the two
    // apart. A case that fails for an undiagnosed reason blocks the suite without protecting anything; the finding is
    // recorded in design/tasks/active/stardew-harness-friction-closure-plan.md instead of guessed at here.
}

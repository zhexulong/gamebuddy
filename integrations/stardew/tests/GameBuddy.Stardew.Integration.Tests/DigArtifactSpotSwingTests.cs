using System;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A DIG IS AN ENGINE SWING. The handler used to call `UseNativeToolOnTile` and settle in the same tick, so a receipt could claim
/// `artifact_spot_dug` for a swing the player never saw.
///
/// <para>
/// WHAT IS PROVEN HERE AND WHAT IS NOT, for the same measured reason as <see cref="WaterCropSwingTests"/>: the accepting half runs
/// headless (the request is <c>Accepted</c>, the engine is animating, the body is held, and the engine's own aim answers the tile the
/// request named) and the verdict is a pure function tested directly; the LANDING spawns debris the headless content cannot load, so
/// it is a live receipt's job.
/// </para>
///
/// <para>
/// THE SPOT IS BUILT THE WAY THIS SUITE ALREADY BUILDS ENGINE ITEMS, without the item registry: `new Object()` then the qualified id
/// through the same private field `ChestStoreCarriedItemTests.Carry` sets. `new Object("(O)590", 1)` reads
/// `ItemRegistry.RequireTypeDefinition` and throws `KeyNotFoundException: No item type definition found with ID '(O)'` on a headless
/// tree - measured while writing this file - so the parameterless shape is the content-free one.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class DigArtifactSpotSwingTests
{
    private const int TargetX = 10;
    private const int TargetY = 8;

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    private static void SetField(object target, string name, object value)
    {
        FieldInfo field = target.GetType().GetField(name, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!;
        field.SetValue(target, value);
    }

    private static StardewValley.Object PlaceArtifactSpot(TargetFamilyWorld world, int x, int y)
    {
        StardewValley.Object spot = new();
        SetField(spot, "_qualifiedItemId", "(O)590");
        SetField(spot, "stack", new NetInt(1));
        world.Farm.objects[new Vector2(x, y)] = spot;
        return spot;
    }

    [Fact]
    public void ADigRequestIsAcceptedAndTheEngineAimsTheSwingAtTheSpotItAsked()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 0);
        StardewValley.Object spot = PlaceArtifactSpot(world, TargetX, TargetY);
        string targetId = ExecutionManager.BuildArtifactSpotTargetId(world.Farm, TargetX, TargetY, spot.QualifiedItemId);
        world.StandAt(TargetX + 1, TargetY);
        ExecutionManager manager = world.NewExecutionManager("dig_artifact_spot");

        LocalExecutionReceipt accepted = manager.RequestLocalDigArtifactSpot(
            "req_dig_swing",
            0,
            TargetX,
            TargetY,
            targetId,
            Deadline());

        accepted.State.Should().Be(
            ExecutionState.Accepted,
            $"a dig is a swing the engine plays - got {accepted.State}/{accepted.ReasonCode}: {accepted.Evidence}");
        accepted.ReasonCode.Should().Be("tool_swing_started");
        Game1.player.UsingTool.Should().BeTrue("the accepting frame is the frame the swing was lit in");
        world.Farm.objects.ContainsKey(new Vector2(TargetX, TargetY)).Should().BeTrue(
            "the accepting frame precedes the frame the engine removes the spot");
        BodySlotSeeding.Peek(manager, "activeToolSwing").Should().NotBeNull(
            "the body is held for the whole swing, so a second action cannot stand her elsewhere mid-animation");
        Game1.player.GetToolLocation().Should().Be(
            new Vector2((TargetX * 64f) + 32f, (TargetY * 64f) + 32f),
            "the engine's own aim answers the spot the request named");

        // END THE SWING THE WAY AN INTERRUPTION DOES, and check what that leaves behind: the engine's own stop clears `UsingTool`, the
        // frame loop then gives the aim back and frees the body. Without this teardown the test leaves a frozen arm on a process-wide
        // Harmony patch for every later case in the collection.
        Game1.player.completelyStopAnimatingOrDoingAction();
        manager.Update();
        Game1.player.UsingTool.Should().BeFalse("the engine's own stop ends the swing");
        BodySlotSeeding.Peek(manager, "activeToolSwing").Should().BeNull("an interrupted swing must not keep the body");
    }

    [Theory]
    [InlineData(false, false, true, ExecutionState.Succeeded, ArtifactSpotSettlement.Dug)]
    [InlineData(true, false, true, ExecutionState.Uncertain, ArtifactSpotSettlement.Unavailable)]
    [InlineData(false, true, true, ExecutionState.Uncertain, ArtifactSpotSettlement.Unavailable)]
    [InlineData(false, false, false, ExecutionState.Uncertain, ArtifactSpotSettlement.Unavailable)]
    public void TheVerdictIsTheThreeReadingsAndNothingElse(
        bool hoeDirtPresentBefore,
        bool sourcePresentAfter,
        bool hoeDirtPresentAfter,
        ExecutionState state,
        string reasonCode)
    {
        (ExecutionState actualState, string actualReason) = ArtifactSpotSettlement.Verdict(
            hoeDirtPresentBefore,
            sourcePresentAfter,
            hoeDirtPresentAfter);

        actualState.Should().Be(state, "a spot the engine removed onto new dirt is a dig; anything else is not observed");
        actualReason.Should().Be(reasonCode, "the reason code names the clause the reading answered");
    }
}

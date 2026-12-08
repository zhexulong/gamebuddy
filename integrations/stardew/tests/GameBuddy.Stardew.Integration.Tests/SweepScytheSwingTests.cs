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
/// A SWEEP IS AN ENGINE SWING. `MeleeWeapon.DoDamage` is evaluated seven times per swing - once for the tick that arms it
/// (`MeleeWeapon.cs:1246-1305`) and once per sword-swipe frame (`Farmer.cs:6599-6611`) - so a receipt written in the tick of the call
/// would describe a swing nobody saw.
///
/// <para>
/// THE SHAPE IS THE ONE THE MIGRATED FAMILIES ALREADY HAVE: `Accepted` with `tool_swing_started`, the engine animating
/// (`Farmer.UsingTool`), the body slot holding the swing, and the engine's own aim (`Character.GetToolLocation`) answering the tile the
/// request named. What the swing cut belongs to a later tick and to `ScytheSweepSettlement.Verdict`, tested directly.
/// </para>
///
/// <para>
/// THE WEED COSTS NO CONTENT: the occupancy reader asks `Object.IsWeeds()` (`Category == -999` plus a name carrying "weeds"), and
/// `TargetFamilyWorld.PlaceWeed` writes exactly those two properties on a parameterless object, so the item registry is never read.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class SweepScytheSwingTests
{
    private const int TargetX = 10;
    private const int TargetY = 8;

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    [Fact]
    public void ASweepRequestIsAcceptedAndTheEngineAimsTheSwingAtTheTileItAsked()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(MeleeWeapon), "(W)47", upgradeLevel: 0);
        world.PlaceWeed(TargetX, TargetY);
        // A CARDINAL neighbour, because the facing IS the arc's orientation and the row refuses a diagonal with
        // `sweep_needs_cardinal_stance`.
        world.StandAt(TargetX + 1, TargetY);
        ExecutionManager manager = world.NewExecutionManager("sweep_scythe");

        LocalExecutionReceipt accepted = manager.RequestLocalSweepScythe(
            "req_sweep_swing",
            TargetX,
            TargetY,
            Deadline());

        accepted.State.Should().Be(
            ExecutionState.Accepted,
            $"a sweep is a swing the engine plays - got {accepted.State}/{accepted.ReasonCode}: {accepted.Evidence}");
        accepted.ReasonCode.Should().Be("tool_swing_started");
        Game1.player.UsingTool.Should().BeTrue("the accepting frame is the frame the swing was lit in");
        world.Farm.objects.ContainsKey(new Vector2(TargetX, TargetY)).Should().BeTrue(
            "the accepting frame precedes the frames `DoDamage` runs on, so the named tile has not been cut yet");
        BodySlotSeeding.Peek(manager, "activeToolSwing").Should().NotBeNull(
            "the body is held for the whole swing, so a second action cannot stand her elsewhere mid-animation");
        Game1.player.GetToolLocation().Should().Be(
            new Vector2((TargetX * 64f) + 32f, (TargetY * 64f) + 32f),
            "the engine's own aim answers the tile the request named");

        // END THE SWING THE WAY AN INTERRUPTION DOES, and check what that leaves behind: the engine's own stop clears `UsingTool`, the
        // frame loop then gives the aim back and frees the body. Without this teardown the test leaves a frozen arm on a process-wide
        // Harmony patch for every later case in the collection.
        Game1.player.completelyStopAnimatingOrDoingAction();
        manager.Update();
        Game1.player.UsingTool.Should().BeFalse("the engine's own stop ends the swing");
        BodySlotSeeding.Peek(manager, "activeToolSwing").Should().BeNull("an interrupted swing must not keep the body");
    }
}

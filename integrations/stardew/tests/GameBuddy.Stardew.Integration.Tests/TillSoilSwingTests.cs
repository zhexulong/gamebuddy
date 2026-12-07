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
/// `till_soil` SETTLES FROM A LATER TICK, because the engine's own tool use does: the request lights the swing and
/// answers <c>Accepted</c>, `Hoe.DoFunction` runs on the sprite frame that carries `Farmer.useTool`, and the terminal is
/// written on the first tick where `Farmer.UsingTool` is false again.
///
/// <para>
/// WHY THIS IS THE CONTRACT AND NOT AN IMPLEMENTATION DETAIL. A receipt written in the tick of the call would describe a
/// swing that had not landed: the soil feature, the stamina the engine charges and the tiles a charged use covers are all
/// consequences of `Hoe.DoFunction`, which the engine calls from its animation. So the two readings are asserted where
/// the engine produces them - the `Accepted` receipt names the swing that is running, the terminal names what it did.
/// </para>
///
/// <para>
/// THE STAMINA PAIR COMES FROM THE ENGINE, not from the Mod's arithmetic: `stamina_before` is what the actor held when the
/// swing was lit and `stamina_after` is what `Hoe.cs:58` (`2 * power - FarmingLevel * 0.1`) left behind after it landed.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class TillSoilSwingTests
{
    private const int TargetX = 8;
    private const int TargetY = 8;

    [Fact]
    public void AnAcceptedTillReachesItsTerminalOnALaterTickAndNamesTheTileItTilled()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(Hoe), "(T)Hoe", upgradeLevel: 0);
        world.MakeDiggable(TargetX, TargetY);
        // A cardinal neighbour: the engine's own swing geometry steps one tile in `FacingDirection`
        // (`Character.GetToolLocation`, Character.cs:1243), which is what `SwingFacing.For` answers for.
        world.StandAt(TargetX, TargetY - 1);
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = GameBuddy.Stardew.Core.SwingFacing.Down;
        float staminaBefore = Game1.player.Stamina;
        ExecutionManager executions = world.NewExecutionManager("till_soil");

        LocalExecutionReceipt accepted;
        using (ToolSwingProcessScope.Create())
        {
            accepted = executions.RequestLocalTillSoil("req_till_swing", TargetX, TargetY, charge: 0, requestedDeadlineMs: Deadline());

            accepted.State.Should().Be(
                ExecutionState.Accepted,
                $"the swing is lit and lands on a later frame - got {accepted.State}/{accepted.ReasonCode}: {accepted.Evidence}");
            Game1.player.UsingTool.Should().BeTrue(
                "`BeginUsingTool` is the engine's own entry and `UsingTool` is the flag it keeps while the animation runs");
            world.Farm.GetHoeDirtAtTile(new Vector2(TargetX, TargetY)).Should().BeNull(
                "nothing is tilled by the call that lights the swing: `Hoe.DoFunction` has not run yet");

            int frames = EngineSwingPump.UntilSettled(executions, "req_till_swing");
            frames.Should().BeGreaterThan(0, "a swing takes engine frames, so the terminal cannot be in the calling tick");
        }

        executions.TryGetReceipt("req_till_swing", out LocalExecutionReceipt terminal).Should().BeTrue(
            "the request owes exactly one terminal receipt, published when the swing ended");
        terminal!.State.Should().Be(ExecutionState.Succeeded, terminal.Evidence);
        terminal.ReasonCode.Should().Be("soil_tilled");
        terminal.Evidence.Should().Contain($"changed={TargetX}:{TargetY}", "the tilled tile IS the address the terminal names");
        terminal.Evidence.Should().Contain("tiles_changed=1", "one uncharged use covers the engine's one tile");
        terminal.Evidence.Should().Contain(
            $"stamina_before={staminaBefore.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture)}",
            "the reading taken when the swing was lit travels in the terminal");
        terminal.Evidence.Should().Contain(
            $"stamina_after={(staminaBefore - 2f).ToString("0.####", System.Globalization.CultureInfo.InvariantCulture)}",
            "`Hoe.cs:58` charges 2.0 at power 1 and FarmingLevel 0, so the engine is the one that spent it");
        world.Farm.GetHoeDirtAtTile(new Vector2(TargetX, TargetY)).Should().NotBeNull("the swing landed on the named tile");
        Game1.player.toolPower.Value.Should().Be(0, "the charge belongs to the use, and the engine's own reset is what ends it");
        BodySlotSeeding.Peek(executions, "activeSoilTilling").Should().BeNull("the body is released once the swing has settled");
    }

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;
}

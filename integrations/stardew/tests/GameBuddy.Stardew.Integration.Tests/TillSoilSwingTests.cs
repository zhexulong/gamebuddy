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

    /// <summary>
    /// A SECOND TILL WHILE THE FIRST SWING IS STILL ANIMATING IS REFUSED, AND COSTS NOTHING.
    ///
    /// <para>
    /// `UsingTool` is the engine's flag for "a swing is running", not for "MY swing is running". Live round `bdc21ca6` measured
    /// 5 of 22 `till_soil` receipts as `uncertain / soil_postcondition_unavailable` with `stamina_delta=-2` and `tiles_changed=0`,
    /// each ~536 ms after a success. This case pins the half that was already true: while a swing is in flight the body slot is
    /// held, so a second request is refused by name and spends nothing. The other half - which tile the engine actually works -
    /// is `AnUnchargedTillWorksTheTileTheRequestNamesEvenWhenTheActorClickedElsewhere` below.
    /// </para>
    /// </summary>
    [Fact]
    public void ASecondTillWhileASwingIsInFlightIsRefusedByNameAndSpendsNothing()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(Hoe), "(T)Hoe", upgradeLevel: 0);
        world.MakeDiggable(TargetX, TargetY);
        // A cardinally adjacent tile, so the only thing that can refuse the second request is the swing already in flight.
        world.MakeDiggable(TargetX + 1, TargetY - 1);
        world.StandAt(TargetX, TargetY - 1);
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = GameBuddy.Stardew.Core.SwingFacing.Down;
        ExecutionManager executions = world.NewExecutionManager("till_soil");

        using (ToolSwingProcessScope.Create())
        {
            LocalExecutionReceipt first = executions.RequestLocalTillSoil("req_first_swing", TargetX, TargetY, charge: 0, requestedDeadlineMs: Deadline());
            first.State.Should().Be(ExecutionState.Accepted, $"the first swing is lit - got {first.State}/{first.ReasonCode}");
            Game1.player.UsingTool.Should().BeTrue("the engine keeps `UsingTool` while the animation runs");
            float staminaAfterTheFirstSwingWasLit = Game1.player.Stamina;

            LocalExecutionReceipt second = executions.RequestLocalTillSoil("req_second_swing", TargetX + 1, TargetY - 1, charge: 0, requestedDeadlineMs: Deadline());

            second.State.Should().Be(
                ExecutionState.Rejected,
                $"a second swing cannot be lit while the first is animating - got {second.State}/{second.ReasonCode}: {second.Evidence}");
            Game1.player.Stamina.Should().Be(
                staminaAfterTheFirstSwingWasLit,
                "a refused request must not spend the engine's stamina for a swing it did not start");
            world.Farm.GetHoeDirtAtTile(new Vector2(TargetX + 1, TargetY - 1)).Should().BeNull("nothing was tilled by the refusal");
        }
    }

    /// <summary>
    /// THE SEAM SETS THE CLICK POINT THE ENGINE'S `GetToolLocation` PREFERS, SO THE SWING WORKS THE NAMED TILE.
    ///
    /// <para>
    /// Round `bdc21ca6` sits the consequence in the receipts: `target=46,17` tilled, then `target=46,16` came back
    /// `before=none;after=none;tiles_changed=0` with `stamina_delta=-2` - a swing the engine played, at a tile the receipt never
    /// named. `Tool.DoFunction` asks `GetToolLocation()`, and the engine's answer prefers the actor's click point whenever the mouse
    /// was visible that frame, which is the state the live game is in and the harness is not: setting `wasMouseVisibleThisFrame`
    /// here drives the engine into the click path and NREs at `Character.cs:1029`, so this case pins the engine-visible state the
    /// seam must leave behind instead of pretending to exercise a cursor it does not have.
    /// </para>
    ///
    /// <para>
    /// `milk_animal` / `shear_animal` (`machinesanimalsitemsactions.cs:488`) set `lastClick` to the target's centre before
    /// `BeginUsingTool` for exactly this reason. The soil seam set the facing and the charge but never the click point.
    /// </para>
    /// </summary>
    [Fact]
    public void AnUnchargedTillLeavesTheEnginesOwnClickPointOnTheTileTheRequestNames()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(Hoe), "(T)Hoe", upgradeLevel: 0);
        world.MakeDiggable(TargetX, TargetY);
        world.StandAt(TargetX, TargetY - 1);
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = GameBuddy.Stardew.Core.SwingFacing.Down;
        // What a previous swing leaves behind: a click point that is not this tile.
        Game1.player.lastClick = new Vector2((TargetX - 1) * 64f + 32f, TargetY * 64f + 32f);
        ExecutionManager executions = world.NewExecutionManager("till_soil");

        using (ToolSwingProcessScope.Create())
        {
            executions.RequestLocalTillSoil("req_click_point", TargetX, TargetY, charge: 0, requestedDeadlineMs: Deadline())
                .State.Should().Be(ExecutionState.Accepted);
            Game1.player.lastClick.Should().Be(
                new Vector2(TargetX * 64f + 32f, TargetY * 64f + 32f),
                "the seam has to leave the engine's click point on the tile the request names, or `GetToolLocation` can answer with the previous one");
            EngineSwingPump.UntilSettled(executions, "req_click_point");
        }

        executions.TryGetReceipt("req_click_point", out LocalExecutionReceipt terminal).Should().BeTrue();
        terminal!.State.Should().Be(ExecutionState.Succeeded, terminal.Evidence);
        world.Farm.GetHoeDirtAtTile(new Vector2(TargetX, TargetY)).Should().NotBeNull("the named tile is the one the swing worked");
    }

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;
}

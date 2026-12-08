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
    /// RED TEST 1 OF THE MIGRATION PLAN: the aimed swing works the requested tile on BOTH engine paths, and on a legal diagonal
    /// fallback stance.
    ///
    /// <para>
    /// `Character.GetToolLocation` chooses between the cursor's tile and the facing tile (`Character.cs:1243-1250`), and the suite
    /// used to turn the cursor fact off so only the facing path ever ran - the same behaviour on the live game and on the fixture
    /// could therefore never be compared. Each case below plants a click point on a NEIGHBOUR tile first, so the click path answers
    /// the wrong tile unless something overrides it, and the stance is given explicitly so the facing path answers the wrong tile on
    /// the diagonal case too.
    /// </para>
    ///
    /// <para>
    /// The seam must also leave `lastClick` exactly as it found it: a handler that steers the engine by writing the actor's click
    /// point is the fallback `game-embodied-operator-runtime-architecture.md:99-106` forbids, and it only worked while the cursor was
    /// visible (`485147d9`).
    /// </para>
    /// </summary>
    [Theory]
    [InlineData(true, 0, 1)]
    [InlineData(false, 0, 1)]
    [InlineData(true, 1, 1)]
    [InlineData(false, 1, 1)]
    public void TheAimedSwingWorksTheRequestedTileOnBothEnginePathsAndOnADiagonal(bool cursorVisible, int dx, int dy)
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(Hoe), "(T)Hoe", upgradeLevel: 0);
        world.MakeDiggable(TargetX, TargetY);
        // The stance is what the approach contract chose: orthogonal next to the tile, or the legal diagonal fallback.
        world.StandAt(TargetX - dx, TargetY - dy);
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = GameBuddy.Stardew.Core.SwingFacing.Down;
        // A click point a previous swing left behind, on a tile that is NOT the request's.
        Vector2 staleClick = new((TargetX - 1) * 64f + 32f, TargetY * 64f + 32f);
        Game1.player.lastClick = staleClick;
        Game1.wasMouseVisibleThisFrame = cursorVisible;
        ExecutionManager executions = world.NewExecutionManager("till_soil");

        try
        {
            using (ToolSwingProcessScope.Create())
            {
                executions.RequestLocalTillSoil("req_aimed", TargetX, TargetY, charge: 0, requestedDeadlineMs: Deadline())
                    .State.Should().Be(ExecutionState.Accepted);
                // THE SEAM DID NOT STEER BY CLICK POINT: the engine zeroes `lastClick` while it animates, so the claim is about
                // what this handler wrote - at the moment it lit the swing the value was still the stale one.
                Game1.player.lastClick.Should().Be(
                    staleClick,
                    "the seam must not steer the engine by writing the actor's click point (plan `:99-106`)");
                EngineSwingPump.UntilSettled(executions, "req_aimed");
            }
        }
        finally
        {
            Game1.wasMouseVisibleThisFrame = false;
        }

        executions.TryGetReceipt("req_aimed", out LocalExecutionReceipt terminal).Should().BeTrue();
        terminal!.State.Should().Be(
            ExecutionState.Succeeded,
            $"cursorVisible={cursorVisible}; diagonal={dx != 0 && dy != 0}: {terminal.Evidence}");
        world.Farm.GetHoeDirtAtTile(new Vector2(TargetX, TargetY)).Should().NotBeNull(
            "the swing works the tile the request named, whatever the engine's own aim would have answered");
    }

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;
}

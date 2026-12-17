using System;
using System.Runtime.CompilerServices;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Monsters;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class HazardEvadeProductionTests
{
    [Fact]
    public void AnAdjacentSlimeStartsTheSeventeenthBodySlotWithARealPath()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(4, 4);
        harness.SpawnGreenSlime(3, 4);
        ExecutionManager manager = harness.Manager("till_soil");

        manager.Update();

        LocalHazardEvadeSpec? evade = BodySlotSeeding.Peek(manager, "activeHazardEvade") as LocalHazardEvadeSpec;
        evade.Should().NotBeNull("an adjacent hostile monster must occupy the HazardEvade slot");
        evade!.Chosen.X.Should().Be(5);
        evade.Chosen.Y.Should().Be(4);
        evade.Path.Should().NotBeEmpty("the policy found a real cardinally reachable safe cell");
        manager.IsBodySettled.Should().BeFalse("a hazard evade owns the body until it settles");
    }

    [Fact]
    public void HazardEvadePreemptsDeliberateMovementAndNamesTheInterruptedReceipt()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(4, 4);
        ExecutionManager manager = harness.Manager("move_to_tile");
        LocalExecutionReceipt move = manager.RequestLocalMove("req_move_under_attack", new Vector2(10f, 4f), harness.Deadline());
        move.State.Should().Be(ExecutionState.Accepted, move.Evidence);
        harness.SpawnGreenSlime(3, 4);

        manager.Update();

        manager.TryGetReceipt("req_move_under_attack", out LocalExecutionReceipt interrupted).Should().BeTrue();
        interrupted.State.Should().Be(ExecutionState.Cancelled, "the preempted deliberate work must mint its own terminal");
        interrupted.ReasonCode.Should().Be("combat_interrupted");
        BodySlotSeeding.Peek(manager, "activeHazardEvade").Should().NotBeNull();
    }

    [Fact]
    public void AnAtomicToolSwingIsNotTornDownByHazardEvadeAndTheOwnerTableHasAllSeventeenRows()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(4, 4);
        ExecutionManager manager = harness.Manager("till_soil");
        object slots = typeof(ExecutionManager).GetField("slots", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!.GetValue(manager)!;
        var rows = (System.Collections.Generic.IReadOnlyList<(string Slot, string ReasonCode)>)slots.GetType()
            .GetProperty("DeclaredOwnerRows", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
            .GetValue(slots)!;
        rows.Should().Contain(row => row.Slot == "HazardEvade");
        rows.Count.Should().Be(17, "HazardEvade is the seventeenth declared body slot");
        harness.World.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 0);
        harness.World.MakeDiggable(8, 8);
        harness.World.StandAt(8, 7);
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = 2;
        harness.SpawnGreenSlime(7, 7);
        using (ToolSwingProcessScope.Create())
        {
            LocalExecutionReceipt accepted = manager.RequestLocalTillSoil(
                "replay_atomic_till_under_slime", 8, 8, charge: 0, requestedDeadlineMs: harness.Deadline());
            accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
            manager.Update();
            BodySlotSeeding.Peek(manager, "activeHazardEvade").Should().BeNull("an atomic tool swing is not torn down");
            BodySlotSeeding.Peek(manager, "activeToolSwing").Should().NotBeNull("the atomic holder still owns the body");
        }
    }

    [Fact]
    public void AMonsterTwoTilesAwayDoesNotPreemptDeliberateWork()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(4, 4);
        ExecutionManager manager = harness.Manager("move_to_tile");
        LocalExecutionReceipt accepted = manager.RequestLocalMove(
            "req_move_distance_two",
            new Vector2(10f, 4f),
            harness.Deadline());
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
        harness.SpawnGreenSlime(6, 4);

        manager.Update();

        manager.TryGetReceipt("req_move_distance_two", out LocalExecutionReceipt move).Should().BeTrue();
        move.State.Should().Be(ExecutionState.Accepted, "two tiles away is outside the danger radius and must not cancel work");
        BodySlotSeeding.Peek(manager, "activeHazardEvade").Should().BeNull();
    }

    [Fact]
    public void HazardEvadeClearsWhenTheThreatLeaves()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.World.StandAt(4, 4);
        GreenSlime slime = harness.SpawnGreenSlime(3, 4);
        ExecutionManager manager = harness.Manager("till_soil");
        manager.Update();
        BodySlotSeeding.Peek(manager, "activeHazardEvade").Should().NotBeNull();

        slime.currentLocation = harness.Farm;
        harness.Farm.characters.Remove(slime);
        manager.Update();

        BodySlotSeeding.Peek(manager, "activeHazardEvade").Should().BeNull("the reflex releases its slot when no hostile is near");
        manager.IsBodySettled.Should().BeTrue();
    }
}

using System;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class ActionRunnerHarnessTests
{
    [Fact]
    public void MachineLoadNoCoalScenarioRunsThroughTheRealRunnerAndKeepsTheTerminalTrace()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        harness.Farm.objects.Clear();
        harness.PlaceFurnace(3, 2);
        harness.PutInPackSlot(0, "(O)378", 5);
        harness.World.StandAt(2, 2);

        ExecutionManager manager = harness.Manager("machine_load");
        LocalExecutionReceipt accepted = manager.RequestLocalLoadMachineInput(
            "replay_machine_load_no_coal",
            0,
            3,
            2,
            "(O)378",
            string.Empty,
            harness.Deadline());

        ActionRunnerRun run = harness.RunUntilSettled(manager, accepted.RequestId);
        run.Terminal.Should().NotBeNull("the runner must settle the request");
        run.Terminal!.State.Should().Be(ExecutionState.Rejected);
        run.Terminal.ReasonCode.Should().Be("machine_load_unsupported_input");
        run.Terminal.Evidence.Should().Contain("additional=");
        run.Terminal.Evidence.Should().Contain("382");
        run.Ticks.Should().NotBeEmpty("the runner records the receipt transition it observed");
        run.Frames.Should().Be(0, "a synchronous machine refusal settles on the request call");
    }

    [Fact]
    public void TillSoilScenarioSettlesThroughTheRealRunnerAndLeavesHoeDirt()
    {
        using ActionRunnerHarness harness = ActionRunnerHarness.Create();
        harness.World.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 0);
        harness.World.MakeDiggable(8, 8);
        harness.World.StandAt(8, 7);
        Game1.netWorldState.Value!.LocationWeather["Default"] = new StardewValley.Network.LocationWeather();
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = SwingFacing.Down;

        ExecutionManager manager = harness.Manager("till_soil");
        ActionRunnerRun run;
        using (ToolSwingProcessScope.Create())
        {
            LocalExecutionReceipt accepted = manager.RequestLocalTillSoil(
                "replay_till_soil",
                8,
                8,
                charge: 0,
                requestedDeadlineMs: harness.Deadline());
            run = harness.RunUntilSettled(manager, accepted.RequestId);
        }
        run.Terminal.Should().NotBeNull("the runner must settle the till swing");
        run.Terminal!.State.Should().Be(ExecutionState.Succeeded, $"{run.Terminal.ReasonCode}: {run.Terminal.Evidence}");
        run.Frames.Should().BeGreaterThan(0, "the engine swing is a multi-tick lifecycle");
        harness.Farm.terrainFeatures.ContainsKey(new Microsoft.Xna.Framework.Vector2(8, 8)).Should().BeTrue();
    }
}

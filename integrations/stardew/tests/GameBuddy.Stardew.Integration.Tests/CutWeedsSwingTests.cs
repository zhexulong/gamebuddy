using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Tools;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A WEED CUT IS AN ENGINE SWING, AND THE ENGINE NEEDS TWO OF THEM. `Object.performToolAction`'s weeds branch deals one damage per swing
/// while a common weed carries two health, so one request has to swing twice.
///
/// <para>
/// BOTH SWINGS BELONG TO ONE EXECUTION. The ledger's contract is one published settlement per execution
/// (`ExecutionTerminalUniquenessTests`: "one execution is one fact, and it is the settled one"), so the second pass re-arms through the same
/// managed entry inside the same request, the body slot stays held, and the terminal reports how many swings it folded.
/// </para>
///
/// <para>
/// WHAT THIS PROVES AND WHAT IT DOES NOT. The accepting frame, the held body, the engine's own aim and the re-arm decision are proven here;
/// what a landing removes is a live run's receipt, for the same measured reason the other swung actions keep their verdicts pure: the melee
/// animation's own completion needs engine state a headless fixture does not carry (the sweep's accepting test learned that first).
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class CutWeedsSwingTests
{
    private const int TargetX = 10;
    private const int TargetY = 8;

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    [Fact]
    public void ACutRequestIsAcceptedAndTheSameExecutionReArmsWhileTheWeedStillHasHealth()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(MeleeWeapon), "(W)47", upgradeLevel: 0);
        world.PlaceWeed(TargetX, TargetY);
        world.Farm.objects[new Vector2(TargetX, TargetY)].MinutesUntilReady = 2;
        world.StandAt(TargetX, TargetY - 1);
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = GameBuddy.Stardew.Core.SwingFacing.Down;
        ExecutionManager executions = world.NewExecutionManager("cut_weeds");

        LocalExecutionReceipt accepted;
        using (ToolSwingProcessScope.Create())
        {
            accepted = executions.RequestLocalCutWeeds(
                "req_cut_weed",
                0,
                TargetX,
                TargetY,
                ExecutionManager.BuildWeedTargetId(world.Farm, TargetX, TargetY, world.Farm.objects[new Vector2(TargetX, TargetY)]),
                Deadline());

            accepted.State.Should().Be(
                ExecutionState.Accepted,
                $"a weed cut is a swing the engine plays - got {accepted.State}/{accepted.ReasonCode}: {accepted.Evidence}");
            accepted.ReasonCode.Should().Be("tool_swing_started");
            Game1.player.UsingTool.Should().BeTrue("the accepting frame is the frame the swing was lit in");
            Game1.player.CurrentToolIndex.Should().Be(0, "the scythe stays in the hand for the swings it drives");
            Game1.player.GetToolLocation().Should().Be(
                new Vector2((TargetX * 64f) + 32f, (TargetY * 64f) + 32f),
                "the engine's own aim answers the tile the request named");
            world.Farm.objects.ContainsKey(new Vector2(TargetX, TargetY)).Should().BeTrue(
                "the accepting frame precedes the frames the cut lands on, so the weed is still there");

            LocalManagedSwingSpec? swing = BodySlotSeeding.Peek(executions, "activeToolSwing") as LocalManagedSwingSpec;
            swing.Should().NotBeNull("the body is held for the whole execution");
            swing!.ActionId.Should().Be("cut_weeds");
            swing.Rearm.Should().NotBeNull("a two-health weed cannot be cut by one engine swing, so this action must say how it repeats");

            // THE RE-ARM DECISION, asked directly: while the weed is standing with health left the same execution swings again.
            swing.Rearm!(executions, swing).Should().BeTrue(
                "the weed still has health and one engine swing only deals one, so the second pass belongs to this request");
            world.Farm.objects[new Vector2(TargetX, TargetY)].MinutesUntilReady = 0;
            swing.Rearm!(executions, swing).Should().BeFalse(
                "a weed with no health left needs no further swing, so the execution settles instead of swinging again");
            world.Farm.objects.Remove(new Vector2(TargetX, TargetY));
            swing.Rearm!(executions, swing).Should().BeFalse("a weed that has left the map needs no further swing");

            Game1.player.completelyStopAnimatingOrDoingAction();
            executions.Update();
            executions.TryGetReceipt("req_cut_weed", out LocalExecutionReceipt terminal).Should().BeTrue(
                "one terminal is published for the execution, however many swings it folded");
            terminal.ReasonCode.Should().Be("weeds_cut");
            terminal.State.Should().Be(ExecutionState.Succeeded, terminal.Evidence);
            terminal.Evidence.Should().Contain("removed=true", "the weed left the map between the swings");
            BodySlotSeeding.Peek(executions, "activeToolSwing").Should().BeNull("the body is free once the terminal is published");
        }
    }

    [Fact]
    public void EveryScytheManagedSwingActionDeclaresCardinalApproachStance()
    {
        IReadOnlyList<string> scytheSwingActions = GameBuddy.Stardew.Core.Policy.FarmhandActionCatalog.Registrations
            .Where(reg => reg.Descriptor?.ResourceTemplate?.Any(c => c.Key == "tool:scythe") == true)
            .Select(reg => reg.ActionId)
            .Where(id => id is "cut_weeds" or "sweep_scythe")
            .ToArray();
        scytheSwingActions.Should().NotBeEmpty();

        foreach (string actionId in scytheSwingActions)
        {
            GameBuddy.Stardew.Core.Policy.FarmhandActionCatalog.ApproachOf(actionId)?.Stance.Should().Be(
                GameBuddy.Stardew.Core.ApproachStance.Cardinal,
                $"{actionId} drives MeleeWeapon whose hitbox sweeps only in FacingDirection, never diagonally");
        }
    }

    [Fact]
    public void DiagonalCutWeedsApproachesACardinalStandTileInsteadOfSwingingBlindly()
    {
        AnimalBuildingSiteGroundTests.SeedFloorPathLookup();
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(MeleeWeapon), "(W)47", upgradeLevel: 0);
        world.PlaceWeed(TargetX, TargetY);
        world.Farm.objects[new Vector2(TargetX, TargetY)].MinutesUntilReady = 2;
        world.StandAt(TargetX - 1, TargetY - 1);
        Game1.player.CurrentToolIndex = 0;
        Game1.player.FacingDirection = GameBuddy.Stardew.Core.SwingFacing.Up;
        ExecutionManager executions = world.NewExecutionManager("cut_weeds");

        LocalExecutionReceipt accepted = executions.RequestLocalCutWeeds(
            "req_cut_weed_diagonal",
            0,
            TargetX,
            TargetY,
            ExecutionManager.BuildWeedTargetId(world.Farm, TargetX, TargetY, world.Farm.objects[new Vector2(TargetX, TargetY)]),
            Deadline());

        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
        accepted.ReasonCode.Should().Be(
            "accepted",
            $"diagonal stand tile cannot face a melee swing cleanly, so cut_weeds must enter tool approach first (got {accepted.ReasonCode}: {accepted.Evidence})");
        BodySlotSeeding.Peek(executions, "activeToolSwing").Should().BeNull("swing must not light before walking to a cardinal stand tile");
    }
}

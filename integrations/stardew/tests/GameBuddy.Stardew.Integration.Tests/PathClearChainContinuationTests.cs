using System;
using System.Collections.Generic;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;
using Xunit.Abstractions;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE CLEAR CHAIN BELONGS TO THE BODY, not to the plan she writes next.
///
/// <para>
/// Measured `multiplayer-loop-1908e417`: a walk stopped beside two colliding weeds answering
/// <c>clear_step_blocked;remaining_clears=2</c>, the pass ended there, and her own world facts read back as
/// 「the pass stopped with 2 clear(s) left … dispatch cut_weeds(...) with stardew_plan_work」. `c586e09a` and
/// `7ad5cb95` hit the same wall. Nothing about that world was hard: the scythe was in her hand, a weed costs the body
/// no stamina, and the second weed was reachable only THROUGH the first. What was missing was that the body kept the
/// chain it was already standing beside instead of handing it back as a decision.
/// </para>
///
/// <para>
/// THE WORK IS REAL AND SO IS THE SWING. Every cut below is a `cut_weeds` execution with its own request and its own
/// terminal, dispatched by the walk, and its tile leaves the world through the engine's own
/// <c>Object.performToolAction</c> frames - the fixture never deletes an object to make a hop come out. What is asserted
/// is therefore the property the approval names: the body finishes the chain in the ENGINE's dependency order and walks
/// on, and it returns control only for a price, a world that moved, or a route no clear opens.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class PathClearChainContinuationTests
{
    private const int Row = 3;
    private const int ActorX = 2;
    private const int FirstWeedX = 6;
    private const int TargetX = 9;
    private const string MoveRequest = "req_chain";

    /// <summary>The approach leg's own shape: a blocker two tiles deep, and a farming tile beyond both of them.</summary>
    private const int ApproachBlockerX = 4;
    private const int ApproachTargetX = 7;
    private const string ApproachRequest = "req_approach_chain";

    private readonly ITestOutputHelper output;

    public PathClearChainContinuationTests(ITestOutputHelper output) => this.output = output;

    /// <summary>The request ids the walk mints for itself: one per cut it buys.</summary>
    private static string Cut(int hop) => $"{MoveRequest}~pathclear{hop}";

    /// <summary>The same, under the request a tool action's approach leg serves.</summary>
    private static string ApproachCut(int hop) => $"{ApproachRequest}~pathclear{hop}";

    /// <summary>
    /// THE CASE THE APPROVAL WAS GIVEN FOR. A walk into a corridor closed by two colliding weeds: the body cuts the one
    /// it stopped beside, walks through where it stood, cuts the second, and reaches the tile the caller asked for.
    ///
    /// <para>
    /// RED BEFORE THE CHANGE, in the measured shape: the arrival settled <c>failed/clear_step_blocked</c> with
    /// <c>remaining_clears=2</c> and no <c>cut_weeds</c> request was ever minted.
    /// </para>
    /// </summary>
    [Fact]
    public void TheBodyClearsTheCollidingChainItStandsBesideAndReachesTheTarget()
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        world.PlaceCollidingWeedChain(FirstWeedX, Row, count: 2);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager("move_to_tile", "cut_weeds");
        using ToolSwingProcessScope swingScope = ToolSwingProcessScope.Create();

        LocalExecutionReceipt accepted = manager.RequestLocalMove(MoveRequest, new Vector2(TargetX, Row), Deadline());
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
        Field(accepted.Evidence!, "clear_step").Should().Be($"weed@{FirstWeedX},{Row}");
        Field(accepted.Evidence!, "remaining_clears").Should().Be("2", "the chain's own size, as the search measured it");

        // THE ARRIVAL. The body walks to the tile a swing reaches the first weed from, and this is the tick that used to
        // hand the chain back.
        ArriveAt(world, manager, FirstWeedX - 1, Row);
        LocalExecutionReceipt arrival = Receipt(manager, MoveRequest);
        this.output.WriteLine($"first arrival: {arrival.State}/{arrival.ReasonCode} {arrival.Evidence}");
        manager.TryGetReceipt(Cut(1), out LocalExecutionReceipt firstCut).Should().BeTrue(
            $"the body stands beside the blocker with a scythe in the pack, so the chain is its own to keep: "
            + $"{arrival.State}/{arrival.ReasonCode} {arrival.Evidence}");
        firstCut.State.Should().Be(ExecutionState.Accepted, "a weed cut is a swing the engine plays: " + firstCut.Evidence);
        firstCut.ReasonCode.Should().Be("tool_swing_started");

        // THE SWING LANDS, and the walk continues through the tile the weed stood on.
        LandTheSwing(manager, world, FirstWeedX, Row, Cut(1));
        Receipt(manager, Cut(1)).State.Should().Be(ExecutionState.Succeeded, Receipt(manager, Cut(1)).Evidence);
        Receipt(manager, Cut(1)).ReasonCode.Should().Be("weeds_cut");

        LocalExecutionReceipt resumed = Receipt(manager, MoveRequest);
        this.output.WriteLine($"after the first cut: {resumed.State}/{resumed.ReasonCode} {resumed.Evidence}");
        resumed.State.Should().Be(
            ExecutionState.Accepted, $"the walk the caller asked for resumes from where the cut left it: {resumed.Evidence}");
        Field(resumed.Evidence!, "cut").Should().Be($"weed@{FirstWeedX},{Row}", "the receipt names the tile it took out");
        Field(resumed.Evidence!, "resumed").Should().Be("true", "and that the walk the caller asked for is running again");
        Field(resumed.Evidence!, "clear_step").Should().Be(
            $"weed@{FirstWeedX + 1},{Row}", "the next tile is the one the first cut opened, not the next one in a list");

        // THE SECOND TILE IS THE ONE THE FIRST CUT OPENED: the body stands where the weed stood, beside the next one.
        ArriveAt(world, manager, FirstWeedX, Row);
        manager.TryGetReceipt(Cut(2), out LocalExecutionReceipt secondCut).Should().BeTrue(
            $"the chain's second tile is the one this body is now beside: {Receipt(manager, MoveRequest).Evidence}");
        secondCut.State.Should().Be(ExecutionState.Accepted, secondCut.Evidence);
        LandTheSwing(manager, world, FirstWeedX + 1, Row, Cut(2));
        Receipt(manager, Cut(2)).State.Should().Be(ExecutionState.Succeeded, Receipt(manager, Cut(2)).Evidence);

        // AND THE WALK ARRIVES. The route the caller asked for is open, so the last leg ends on its tile.
        LocalExecutionReceipt reached = Receipt(manager, MoveRequest);
        this.output.WriteLine($"after the second cut: {reached.State}/{reached.ReasonCode} {reached.Evidence}");
        StandOn(world, TargetX, Row);
        manager.Update();
        Receipt(manager, MoveRequest).State.Should().Be(ExecutionState.Succeeded, Receipt(manager, MoveRequest).Evidence);
        Receipt(manager, MoveRequest).ReasonCode.Should().Be("target_reached");
        ((int)world.Actor.Tile.X, (int)world.Actor.Tile.Y).Should().Be((TargetX, Row));
    }

    /// <summary>
    /// THE OTHER LEG, which is the one the measured run was on. An approach leg is the walk every tool action takes to
    /// reach the tile it works on, and it ends at the same blocker a plain walk does - but `requested` is then ANOTHER
    /// ACTION'S TILE rather than a standing point, which is the whole difference.
    ///
    /// <para>
    /// Measured `multiplayer-loop-b7aa8017`: four `clear_step_blocked` in one round, every one of them
    /// `approach=clear_step` with `remaining_clears=2`, while every `move_to_tile` in the same run cut its way through.
    /// The chain was wired into the walk and not into the leg an action uses, so the body stood beside a free weed with a
    /// scythe in the pack and handed the decision back.
    /// </para>
    ///
    /// <para>
    /// RED BEFORE THE CHANGE, in that shape: the arrival at `stand_at` settled `failed/clear_step_blocked` naming
    /// `remaining_clears=2`, and no `cut_weeds` request was ever minted for the leg.
    /// </para>
    /// </summary>
    [Fact]
    public void AToolActionsApproachCutsTheChainItStandsBesideAndReachesItsOwnTile()
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        world.PlaceWeed(ApproachBlockerX, Row);
        world.PlaceWeed(ApproachTargetX, Row);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager("cut_weeds");
        using ToolSwingProcessScope swingScope = ToolSwingProcessScope.Create();

        LocalExecutionReceipt accepted = ToolApproachClearStepTests.Request(
            manager, ApproachRequest, "cut_weeds", ApproachTargetX, Row, corridor.WeedTargetId());
        this.output.WriteLine($"approach accepted: {accepted.State}/{accepted.ReasonCode} {accepted.Evidence}");
        accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
        Field(accepted.Evidence!, "approach").Should().Be("clear_step", "this is the approach leg, not a plain walk");
        Field(accepted.Evidence!, "clear_step").Should().Be($"weed@{ApproachBlockerX},{Row}");
        Field(accepted.Evidence!, "stand_at").Should().Be($"{ApproachBlockerX - 1},{Row}");
        Field(accepted.Evidence!, "requested").Should().Be(
            $"{ApproachTargetX},{Row}", "`requested` is the tile the ACTION works on, not a standing point");
        Field(accepted.Evidence!, "remaining_clears").Should().Be(
            "1", "the corridor blocker is the approach's own clear; the action target tile is not part of the route to a standing tile");

        // THE ARRIVAL the measured run recorded four times: the blocker is still there and the tile beyond it is what the
        // action asked for.
        ArriveAt(world, manager, ApproachBlockerX - 1, Row);
        LocalExecutionReceipt arrival = Receipt(manager, ApproachRequest);
        this.output.WriteLine($"approach arrival: {arrival.State}/{arrival.ReasonCode} {arrival.Evidence}");
        manager.TryGetReceipt(ApproachCut(1), out LocalExecutionReceipt firstCut).Should().BeTrue(
            $"the approach leg stands beside the blocker with a scythe in the pack, so the chain is the body's here too: "
            + $"{arrival.State}/{arrival.ReasonCode} {arrival.Evidence}");
        firstCut.State.Should().Be(ExecutionState.Accepted, firstCut.Evidence);
        firstCut.ReasonCode.Should().Be("tool_swing_started");
        Field(accepted.Evidence!, "path_clear_leg").Should().Be(
            "approach", "the leg was armed for the chain before it walked, exactly as a move's walk is");
        Receipt(manager, ApproachRequest).State.Should().Be(
            ExecutionState.Accepted, "a swing is not instant: the action's own request stays accepted until it lands");

        // THE SWING LANDS, and the hop it bought names the tile that came out, the leg that cut it, and the walk that follows.
        LandTheSwing(manager, world, ApproachBlockerX, Row, ApproachCut(1));
        LocalExecutionReceipt resumed = Receipt(manager, ApproachRequest);
        this.output.WriteLine($"approach after the first cut: {resumed.State}/{resumed.ReasonCode} {resumed.Evidence}");
        resumed.State.Should().Be(ExecutionState.Accepted, resumed.Evidence);
        Field(resumed.Evidence!, "cut").Should().Be($"weed@{ApproachBlockerX},{Row}", "the receipt names the tile it took out");
        Field(resumed.Evidence!, "path_clear_leg").Should().Be("approach", "and which leg of the body's route cut it");
        Field(resumed.Evidence!, "hop").Should().Be("1");
        Field(resumed.Evidence!, "resumed").Should().Be("true", "the approach the chain was walking for is running again");

        // AND THE TILE THE ACTION ASKED FOR IS REACHED: the walk the cut bought ends beside it and the action itself runs.
        StandOn(world, ApproachTargetX - 1, Row);
        manager.Update();
        LocalExecutionReceipt working = Receipt(manager, ApproachRequest);
        this.output.WriteLine($"approach at the action's tile: {working.State}/{working.ReasonCode} {working.Evidence}");
        working.State.Should().Be(ExecutionState.Accepted, working.Evidence);
        working.ReasonCode.Should().Be("tool_swing_started", "the action the chain was walking towards is the one that runs");
        LandTheSwing(manager, world, ApproachTargetX, Row, ApproachRequest);
        Receipt(manager, ApproachRequest).State.Should().Be(ExecutionState.Succeeded, Receipt(manager, ApproachRequest).Evidence);
        Receipt(manager, ApproachRequest).ReasonCode.Should().Be("weeds_cut");
        world.Farm.objects.ContainsKey(new Vector2(ApproachTargetX, Row)).Should().BeFalse(
            "the tile the action was walking towards through the chain is the one its own swing took out");
    }

    /// <summary>
    /// THE ENGINE'S ORDER ON THIS LEG TOO. Two colliding weeds close the corridor: the approach cuts the one it stopped
    /// beside, walks to where it stood, cuts the SECOND - the tile the first cut opened rather than the next one in a list -
    /// and only then reaches the tile the action works on.
    /// </summary>
    [Fact]
    public void AToolActionsApproachCutsTheChainInTheEnginesOwnOrder()
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        world.PlaceCollidingWeedChain(ApproachBlockerX, Row, count: 2);
        world.PlaceWeed(ApproachTargetX, Row);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager("cut_weeds");
        using ToolSwingProcessScope swingScope = ToolSwingProcessScope.Create();

        LocalExecutionReceipt accepted = ToolApproachClearStepTests.Request(
            manager, ApproachRequest, "cut_weeds", ApproachTargetX, Row, corridor.WeedTargetId());
        this.output.WriteLine($"two-deep approach accepted: {accepted.State}/{accepted.ReasonCode} {accepted.Evidence}");
        Field(accepted.Evidence!, "remaining_clears").Should().Be("2", "both corridor blockers, without counting the action's own target tile");

        ArriveAt(world, manager, ApproachBlockerX - 1, Row);
        manager.TryGetReceipt(ApproachCut(1), out LocalExecutionReceipt firstCut).Should().BeTrue(
            $"the first tile is the one the body is standing beside: {Receipt(manager, ApproachRequest).Evidence}");
        LandTheSwing(manager, world, ApproachBlockerX, Row, ApproachCut(1));
        Field(Receipt(manager, ApproachRequest).Evidence!, "clear_step").Should().Be(
            $"weed@{ApproachBlockerX + 1},{Row}", "the second tile is the one the first cut opened, not index 1 of a list");

        ArriveAt(world, manager, ApproachBlockerX, Row);
        manager.TryGetReceipt(ApproachCut(2), out LocalExecutionReceipt secondCut).Should().BeTrue(
            $"the chain's second tile is the one this body is now beside: {Receipt(manager, ApproachRequest).Evidence}");
        secondCut.State.Should().Be(ExecutionState.Accepted, secondCut.Evidence);
        LandTheSwing(manager, world, ApproachBlockerX + 1, Row, ApproachCut(2));
        Field(Receipt(manager, ApproachRequest).Evidence!, "hop").Should().Be("2");

        StandOn(world, ApproachTargetX - 1, Row);
        manager.Update();
        LocalExecutionReceipt working = Receipt(manager, ApproachRequest);
        this.output.WriteLine($"two-deep approach at the action's tile: {working.State}/{working.ReasonCode} {working.Evidence}");
        working.ReasonCode.Should().Be("tool_swing_started", "the action the chain was walking towards is the one that runs");
        LandTheSwing(manager, world, ApproachTargetX, Row, ApproachRequest);
        Receipt(manager, ApproachRequest).ReasonCode.Should().Be("weeds_cut");
    }

    /// <summary>
    /// THE SHAPE THE MEASURED RUN WAS IN, and the caller's own veto that keeps it: a walk told not to clear stops where
    /// it always did, with the whole chain named. This is the half of the boundary the plan still owns - "do not cut
    /// anything on my route" - and it is what makes the default above a decision rather than an absence of one.
    /// </summary>
    [Fact]
    public void AWalkTheCallerToldNotToClearStillStopsWithTheWholeChain()
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        world.PlaceCollidingWeedChain(FirstWeedX, Row, count: 2);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager("move_to_tile", "cut_weeds");

        manager.RequestLocalMove(MoveRequest, new Vector2(TargetX, Row), Deadline(), clearPathWeeds: false)
            .State.Should().Be(ExecutionState.Accepted);

        ArriveAt(world, manager, FirstWeedX - 1, Row);

        LocalExecutionReceipt settled = Receipt(manager, MoveRequest);
        this.output.WriteLine($"vetoed arrival: {settled.State}/{settled.ReasonCode} {settled.Evidence}");
        settled.State.Should().Be(ExecutionState.Failed);
        settled.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
        Field(settled.Evidence!, "remaining_clears").Should().Be("2", "the whole idea's size, named to the caller that vetoed it");
        manager.TryGetReceipt(Cut(1), out _).Should().BeFalse("a veto is a veto: no cut was dispatched");
    }

    /// <summary>
    /// A BLOCKER THIS SESSION CANNOT DISPATCH IS NOT CLEARED. The rock is a one-hit stone and the pack holds a pickaxe,
    /// but `break_rock` is not advertised by this manager, so the walk refuses at `clear_step_blocked` and names the
    /// clearer and its required tool instead of dispatching an unadvertised action.
    /// </summary>
    [Fact]
    public void ABlockerWhoseClearerIsNotAdvertisedStopsTheWalkWithItsPrice()
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        world.PlaceRock(FirstWeedX, Row, durability: 1);
        world.PutToolInPackSlot(1, typeof(StardewValley.Tools.Pickaxe), "(T)Pickaxe", upgradeLevel: 0);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager("move_to_tile", "cut_weeds");

        manager.RequestLocalMove(MoveRequest, new Vector2(TargetX, Row), Deadline()).State.Should().Be(ExecutionState.Accepted);
        ArriveAt(world, manager, FirstWeedX - 1, Row);

        LocalExecutionReceipt settled = Receipt(manager, MoveRequest);
        this.output.WriteLine($"stone arrival: {settled.State}/{settled.ReasonCode} {settled.Evidence}");
        settled.State.Should().Be(ExecutionState.Failed);
        settled.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
        settled.Evidence.Should().Contain($"blocker_occupant=stone@{FirstWeedX},{Row}");
        settled.Evidence.Should().Contain("clears_with=break_rock(", "the action that DOES clear it, with its own price");
        settled.Evidence.Should().Contain($"path_clear_refusal={PathClearancePolicy.CapabilityUnavailable}");
        settled.Evidence.Should().Contain("clearer=break_rock;required_tool=pickaxe");
        manager.TryGetReceipt(Cut(1), out _).Should().BeFalse(
            "a clearer this session has not advertised is not dispatched by the walk");
    }

    /// <summary>
    /// THE CHAIN LONGER THAN THE BODY MAY SPEND. A caller may tighten the spend; the body finishes what the ceiling
    /// covers, and when the next tile is outside it the refusal says exactly that instead of walking on.
    /// </summary>
    [Fact]
    public void AChainLongerThanTheCeilingStopsWhereTheCeilingEnds()
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        world.PlaceCollidingWeedChain(FirstWeedX, Row, count: 2);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager("move_to_tile", "cut_weeds");
        using ToolSwingProcessScope swingScope = ToolSwingProcessScope.Create();

        manager.RequestLocalMove(MoveRequest, new Vector2(TargetX, Row), Deadline(), maxPathClears: 1).State
            .Should().Be(ExecutionState.Accepted);

        ArriveAt(world, manager, FirstWeedX - 1, Row);
        manager.TryGetReceipt(Cut(1), out LocalExecutionReceipt cut).Should().BeTrue("one tile is inside a ceiling of one");
        cut.State.Should().Be(ExecutionState.Accepted, cut.Evidence);
        LandTheSwing(manager, world, FirstWeedX, Row, Cut(1));

        ArriveAt(world, manager, FirstWeedX, Row);

        LocalExecutionReceipt settled = Receipt(manager, MoveRequest);
        this.output.WriteLine($"capped arrival: {settled.State}/{settled.ReasonCode} {settled.Evidence}");
        settled.State.Should().Be(ExecutionState.Failed, settled.Evidence);
        settled.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
        Field(settled.Evidence!, "path_clear_budget_reached").Should().Be(
            "true", "the walk stopped for the ceiling it was given, and the refusal says which fact stopped it");
        Field(settled.Evidence!, "path_clear_budget").Should().Be("1");
        manager.TryGetReceipt(Cut(2), out _).Should().BeFalse("the ceiling is a ceiling");
    }

    /// <summary>
    /// A CUT THE BODY CANNOT MAKE LEAVES THE REFUSAL STANDING. No scythe in the pack is not a route question: the path
    /// clear policy refuses before dispatch, the walk keeps `clear_step_blocked`, and the refusal names the clearer and
    /// required tool - never a silent hop to the next tile.
    /// </summary>
    [Fact]
    public void ACutTheBodyCannotMakeLeavesTheRefusalStandingAndNamesWhy()
    {
        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        world.PlaceCollidingWeedChain(FirstWeedX, Row, count: 2);
        world.StandAt(ActorX, Row);
        Game1.player.Items[0] = null!;
        ExecutionManager manager = world.NewExecutionManager("move_to_tile", "cut_weeds");

        manager.RequestLocalMove(MoveRequest, new Vector2(TargetX, Row), Deadline()).State.Should().Be(ExecutionState.Accepted);
        ArriveAt(world, manager, FirstWeedX - 1, Row);

        LocalExecutionReceipt settled = Receipt(manager, MoveRequest);
        this.output.WriteLine($"no scythe: {settled.State}/{settled.ReasonCode} {settled.Evidence}");
        manager.TryGetReceipt(Cut(1), out _).Should().BeFalse(
            "a missing tool refuses before a doomed request is minted");
        settled.State.Should().Be(ExecutionState.Failed);
        settled.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
        settled.Evidence.Should().Contain($"path_clear_refusal={PathClearancePolicy.ToolUnavailable}");
        settled.Evidence.Should().Contain("clearer=cut_weeds;required_tool=scythe");
    }

    /// <summary>
    /// A ONE-HIT STONE ON THE ROUTE IS CLEARED BY THE WALK ITSELF through the real `break_rock` execution receipt.
    /// </summary>
    [Fact]
    public void AOneHitStoneOnTheRouteIsBrokenByTheWalkAndTheWalkReachesItsTarget()
    {
        using PathClearanceContentCorridor corridor = PathClearanceContentCorridor.Create(Row);
        TargetFamilyWorld world = corridor.World;
        world.PlaceRock(FirstWeedX, Row, durability: 1);
        world.PutToolInPackSlot(1, typeof(StardewValley.Tools.Pickaxe), "(T)Pickaxe", upgradeLevel: 0);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = corridor.Manager("move_to_tile", "break_rock");

        manager.RequestLocalMove(MoveRequest, new Vector2(TargetX, Row), Deadline()).State.Should().Be(ExecutionState.Accepted);
        ArriveAt(world, manager, FirstWeedX - 1, Row);

        manager.TryGetReceipt(Cut(1), out LocalExecutionReceipt cut).Should().BeTrue(
            $"the one-hit stone is cleared by the walk: {Receipt(manager, MoveRequest).Evidence}");
        cut.State.Should().Be(ExecutionState.Succeeded, cut.Evidence);
        cut.ReasonCode.Should().Be("rock_source_broken", cut.Evidence);
        cut.Evidence.Should().Contain("tool=pickaxe");
        cut.Evidence.Should().Contain("durability_before=1");
        cut.Evidence.Should().Contain("removed=true");
        world.Farm.objects.ContainsKey(new Vector2(FirstWeedX, Row)).Should().BeFalse("the engine's own swing removed the stone");
        LocalExecutionReceipt resumed = Receipt(manager, MoveRequest);
        resumed.State.Should().Be(ExecutionState.Accepted, resumed.Evidence);
        Field(resumed.Evidence!, "cut").Should().Be($"stone@{FirstWeedX},{Row}");
        Field(resumed.Evidence!, "resumed").Should().Be("true");

        StandOn(world, TargetX, Row);
        manager.Update();
        Receipt(manager, MoveRequest).State.Should().Be(ExecutionState.Succeeded, Receipt(manager, MoveRequest).Evidence);
        Receipt(manager, MoveRequest).ReasonCode.Should().Be("target_reached");
    }

    /// <summary>
    /// A ONE-HIT TWIG ON THE ROUTE IS CLEARED BY THE WALK ITSELF through the real `clear_twig` execution receipt, with
    /// its empty `expectedTargetId` minted from the live twig.
    /// </summary>
    [Fact]
    public void AOneHitTwigOnTheRouteIsClearedByTheWalkAndTheWalkReachesItsTarget()
    {
        using PathClearanceContentCorridor corridor = PathClearanceContentCorridor.Create(Row);
        TargetFamilyWorld world = corridor.World;
        StardewValley.Object twig = world.PlaceObjectAt(FirstWeedX, Row, "(O)294", name: "Twig", category: -999);
        twig.Type = "Crafting";
        world.PutToolInPackSlot(1, typeof(StardewValley.Tools.Axe), "(T)Axe", upgradeLevel: 0);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = corridor.Manager("move_to_tile", "clear_twig");

        manager.RequestLocalMove(MoveRequest, new Vector2(TargetX, Row), Deadline()).State.Should().Be(ExecutionState.Accepted);
        ArriveAt(world, manager, FirstWeedX - 1, Row);

        manager.TryGetReceipt(Cut(1), out LocalExecutionReceipt cut).Should().BeTrue(
            $"the one-hit twig is cleared by the walk: {Receipt(manager, MoveRequest).Evidence}");
        cut.State.Should().Be(ExecutionState.Succeeded, cut.Evidence);
        cut.ReasonCode.Should().Be("placed_item_removed", cut.Evidence);
        cut.Evidence.Should().Contain("tool_kind=axe");
        cut.Evidence.Should().Contain("removed=true");
        world.Farm.objects.ContainsKey(new Vector2(FirstWeedX, Row)).Should().BeFalse("the axe swing removed the twig");
        LocalExecutionReceipt resumed = Receipt(manager, MoveRequest);
        resumed.State.Should().Be(ExecutionState.Accepted, resumed.Evidence);
        Field(resumed.Evidence!, "cut").Should().Be($"twig@{FirstWeedX},{Row}");
        Field(resumed.Evidence!, "resumed").Should().Be("true");

        StandOn(world, TargetX, Row);
        manager.Update();
        Receipt(manager, MoveRequest).State.Should().Be(ExecutionState.Succeeded, Receipt(manager, MoveRequest).Evidence);
        Receipt(manager, MoveRequest).ReasonCode.Should().Be("target_reached");
    }

    /// <summary>High-cost/multi-hit, low-stamina and missing-tool blockers all stop cleanly at `clear_step_blocked`.</summary>
    [Fact]
    public void HighCostLowStaminaAndMissingToolBlockersStopCleanlyAtClearStepBlocked()
    {
        using (ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create())
        {
            TargetFamilyWorld world = corridor.World;
            world.PlaceRock(FirstWeedX, Row, durability: 2);
            world.PutToolInPackSlot(1, typeof(StardewValley.Tools.Pickaxe), "(T)Pickaxe", upgradeLevel: 0);
            world.StandAt(ActorX, Row);
            ExecutionManager manager = world.NewExecutionManager("move_to_tile", "break_rock");
            manager.RequestLocalMove("req_multihit", new Vector2(TargetX, Row), Deadline()).State.Should().Be(ExecutionState.Accepted);
            ArriveAt(world, manager, FirstWeedX - 1, Row);
            LocalExecutionReceipt multiHit = Receipt(manager, "req_multihit");
            multiHit.State.Should().Be(ExecutionState.Failed, multiHit.Evidence);
            multiHit.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
            multiHit.Evidence.Should().Contain($"path_clear_refusal={PathClearancePolicy.MultiHitNotPermitted}");
            multiHit.Evidence.Should().Contain("clearer=break_rock;required_tool=pickaxe");
            manager.TryGetReceipt("req_multihit~pathclear1", out _).Should().BeFalse();
            world.Farm.objects.ContainsKey(new Vector2(FirstWeedX, Row)).Should().BeTrue();
        }

        using (ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create())
        {
            TargetFamilyWorld world = corridor.World;
            world.PlaceRock(FirstWeedX, Row, durability: 1);
            world.PutToolInPackSlot(1, typeof(StardewValley.Tools.Pickaxe), "(T)Pickaxe", upgradeLevel: 0);
            world.Actor.Stamina = 32f;
            world.StandAt(ActorX, Row);
            ExecutionManager manager = world.NewExecutionManager("move_to_tile", "break_rock");
            manager.RequestLocalMove("req_lowstamina", new Vector2(TargetX, Row), Deadline()).State.Should().Be(ExecutionState.Accepted);
            ArriveAt(world, manager, FirstWeedX - 1, Row);
            LocalExecutionReceipt lowStamina = Receipt(manager, "req_lowstamina");
            lowStamina.State.Should().Be(ExecutionState.Failed, lowStamina.Evidence);
            lowStamina.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
            lowStamina.Evidence.Should().Contain($"path_clear_refusal={PathClearancePolicy.BelowStaminaFloor}");
            manager.TryGetReceipt("req_lowstamina~pathclear1", out _).Should().BeFalse();
            world.Farm.objects.ContainsKey(new Vector2(FirstWeedX, Row)).Should().BeTrue();
        }

        using (ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create())
        {
            TargetFamilyWorld world = corridor.World;
            world.PlaceRock(FirstWeedX, Row, durability: 1);
            world.StandAt(ActorX, Row);
            ExecutionManager manager = world.NewExecutionManager("move_to_tile", "break_rock");
            manager.RequestLocalMove("req_notool", new Vector2(TargetX, Row), Deadline()).State.Should().Be(ExecutionState.Accepted);
            ArriveAt(world, manager, FirstWeedX - 1, Row);
            LocalExecutionReceipt noTool = Receipt(manager, "req_notool");
            noTool.State.Should().Be(ExecutionState.Failed, noTool.Evidence);
            noTool.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
            noTool.Evidence.Should().Contain($"path_clear_refusal={PathClearancePolicy.ToolUnavailable}");
            noTool.Evidence.Should().Contain("clearer=break_rock;required_tool=pickaxe");
            manager.TryGetReceipt("req_notool~pathclear1", out _).Should().BeFalse();
            world.Farm.objects.ContainsKey(new Vector2(FirstWeedX, Row)).Should().BeTrue();
        }
    }

    /// <summary>
    /// THE RUNTIME ALLOWLIST. Grass is refused until the session explicitly opts into it; `clearPathKinds` is validated
    /// fail-closed and persists across requests until changed again or the session unloads.
    /// </summary>
    [Fact]
    public void RuntimeClearPathKindsOptInClearsGrassAndPersistsUntilChangedOrUnloaded()
    {
        using PathClearanceContentCorridor corridor = PathClearanceContentCorridor.Create(Row);
        TargetFamilyWorld world = corridor.World;
        world.MakeWall(FirstWeedX, Row);
        world.Farm.terrainFeatures[new Vector2(FirstWeedX, Row)] = new StardewValley.TerrainFeatures.Grass(2, 4);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = corridor.Manager("move_to_tile", "cut_grass");
        manager.PathClearanceSessionSettings.AllowedOccupants.Should().Equal(
            new[] { "weed", "stone", "twig" }, "a fresh session starts from the safe defaults");

        manager.RequestLocalMove("req_grass_default", new Vector2(TargetX, Row), Deadline()).State.Should().Be(ExecutionState.Accepted);
        ArriveAt(world, manager, FirstWeedX - 1, Row);
        LocalExecutionReceipt defaultGrass = Receipt(manager, "req_grass_default");
        defaultGrass.State.Should().Be(ExecutionState.Failed, defaultGrass.Evidence);
        defaultGrass.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
        defaultGrass.Evidence.Should().Contain($"path_clear_refusal={PathClearancePolicy.ActionDestructive}");
        defaultGrass.Evidence.Should().Contain("clearer=cut_grass");
        manager.TryGetReceipt("req_grass_default~pathclear1", out _).Should().BeFalse();

        LocalExecutionReceipt badOverride = manager.RequestLocalMove(
            "req_grass_bad", new Vector2(TargetX, Row), Deadline(), clearPathKinds: "weed,crop");
        badOverride.State.Should().Be(ExecutionState.Rejected, badOverride.Evidence);
        badOverride.ReasonCode.Should().Be("invalid_args");
        badOverride.Evidence.Should().Contain("refused_occupant=crop");
        manager.PathClearanceSessionSettings.AllowedOccupants.Should().Equal(
            new[] { "weed", "stone", "twig" }, "a refused override leaves the active session allowlist unchanged");

        world.StandAt(ActorX, Row);
        LocalExecutionReceipt grassOverride = manager.RequestLocalMove(
            "req_grass_optin", new Vector2(TargetX, Row), Deadline(), clearPathKinds: "weed,stone,twig,grass");
        grassOverride.State.Should().Be(ExecutionState.Accepted, grassOverride.Evidence);
        manager.PathClearanceSessionSettings.AllowedOccupants.Should().Equal(
            new[] { "weed", "stone", "twig", "grass" });
        ArriveAt(world, manager, FirstWeedX - 1, Row);
        manager.TryGetReceipt("req_grass_optin~pathclear1", out LocalExecutionReceipt grassCut).Should().BeTrue(
            $"grass explicitly opted in is cleared by the walk: {Receipt(manager, "req_grass_optin").Evidence}");
        grassCut.State.Should().Be(ExecutionState.Succeeded, grassCut.Evidence);
        grassCut.ReasonCode.Should().Be("grass_cut", grassCut.Evidence);
        world.Farm.terrainFeatures.ContainsKey(new Vector2(FirstWeedX, Row)).Should().BeFalse("the scythe cut the grass tuft");

        world.StandAt(ActorX, Row);
        manager.RequestLocalMove("req_disable", new Vector2(ActorX + 1, Row), Deadline(), clearPathKinds: "none")
            .State.Should().Be(ExecutionState.Accepted);
        manager.PathClearanceSessionSettings.AllowedOccupants.Should().BeEmpty("none disables all automatic clearing for the session");

        manager.InvalidateForLifecycle("returned_to_title");
        manager.PathClearanceSessionSettings.AllowedOccupants.Should().Equal(
            new[] { "weed", "stone", "twig" }, "game unload resets the session allowlist to the safe defaults");
    }

    /// <summary>
    /// THE SPAWN-POCKET CASE (`already_in_reach`). When the actor is ALREADY standing directly beside a permitted blocker
    /// (`ActorX == BlockerX - 1`, `clear_step_walk=none;already_in_reach=true`), `move_to_tile` must immediately mint
    /// the clearing action and walk on once it lands — unless `clearPathKinds` excludes that occupant kind.
    /// </summary>
    [Fact]
    public void TheBodyClearsAnImmediatelyAdjacentStoneWithoutTakingAZeroLengthWalk()
    {
        using (PathClearanceContentCorridor corridor = PathClearanceContentCorridor.Create(Row))
        {
            TargetFamilyWorld world = corridor.World;
            world.PutToolInPackSlot(2, typeof(StardewValley.Tools.Pickaxe), "(T)Pickaxe", upgradeLevel: 0);
            world.PlaceRock(FirstWeedX, Row, durability: 1);
            world.StandAt(FirstWeedX - 1, Row);
            ExecutionManager manager = corridor.Manager("move_to_tile", "break_rock");
            using ToolSwingProcessScope swingScope = ToolSwingProcessScope.Create(preserveContent: true);

            LocalExecutionReceipt accepted = manager.RequestLocalMove("req_imm_stone", new Vector2(TargetX, Row), Deadline());
            accepted.State.Should().Be(ExecutionState.Accepted, accepted.Evidence);
            Field(accepted.Evidence!, "cut").Should().Be($"stone@{FirstWeedX},{Row}");
            Field(accepted.Evidence!, "resumed").Should().Be("true");
            manager.TryGetReceipt("req_imm_stone~pathclear1", out LocalExecutionReceipt firstCut).Should().BeTrue(
                $"standing directly beside stone@{FirstWeedX},{Row} must immediately dispatch break_rock: {accepted.Evidence}");
            firstCut.State.Should().Be(ExecutionState.Succeeded, firstCut.Evidence);
            firstCut.ReasonCode.Should().Be("rock_source_broken");
            world.Farm.objects.ContainsKey(new Vector2(FirstWeedX, Row)).Should().BeFalse("break_rock removed the stone");

            StandOn(world, TargetX, Row);
            manager.Update();
            LocalExecutionReceipt finalReceipt = Receipt(manager, "req_imm_stone");
            finalReceipt.State.Should().Be(ExecutionState.Succeeded, finalReceipt.Evidence);
            finalReceipt.ReasonCode.Should().Be("target_reached");
        }

        using (ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create())
        {
            TargetFamilyWorld world = corridor.World;
            world.PutToolInPackSlot(2, typeof(StardewValley.Tools.Pickaxe), "(T)Pickaxe", upgradeLevel: 0);
            world.PlaceRock(FirstWeedX, Row, durability: 1);
            world.StandAt(FirstWeedX - 1, Row);
            ExecutionManager manager = world.NewExecutionManager("move_to_tile", "break_rock");

            LocalExecutionReceipt refused = manager.RequestLocalMove("req_imm_stone_vetoed", new Vector2(TargetX, Row), Deadline(), clearPathKinds: "weed");
            refused.State.Should().Be(ExecutionState.Rejected, refused.Evidence);
            refused.ReasonCode.Should().Be(StardewBodyController.NoNativePathReasonCode);
            manager.TryGetReceipt("req_imm_stone_vetoed~pathclear1", out _).Should().BeFalse(
                "excluding stone via clearPathKinds=weed must refuse instead of breaking the rock");
        }
    }

    /// <summary>
    /// THE ENGINE'S OWN CHANGE IS THE WALK'S OWN REFUSAL. A continuation the engine refuses must be reported in the
    /// engine's words when the world moved under it, and as the walk's refusal otherwise - never as a quiet advance to
    /// the next tile of a chain whose head is no longer what the search priced.
    /// </summary>
    [Fact]
    public void ARefusedContinuationKeepsTheEnginesOwnTargetChangedCode()
    {
        ExecutionManager.PathClearRefusalCode("weed_target_changed").Should().Be("weed_target_changed");
        ExecutionManager.PathClearRefusalCode("tile_target_changed").Should().Be("tile_target_changed");
        ExecutionManager.PathClearRefusalCode("weed_target_gone").Should().Be(
            PathClearancePolicy.RefusalCode, "a tile that is already bare is not a change the caller has to re-read");
        ExecutionManager.PathClearRefusalCode("tool_not_available").Should().Be(
            PathClearancePolicy.RefusalCode, "only the change family keeps its own code; every other refusal is the walk's");

        FarmhandExecutionJournal.IsValidReasonCode("weed_target_changed").Should().BeTrue(
            "and the code a continuation can surface is one the journal accepts, or the refusal would become a validation failure");
    }

    /// <summary>
    /// A TILE WITH NO STANDABLE NEIGHBOUR IS STILL UNREACHABLE, not something to cut. The weed is walled in on all four
    /// sides, so the tool action's own leg refuses the placement instead of walking at a swing it could never make - and
    /// the walk refuses the route rather than promising a step.
    /// </summary>
    [Fact]
    public void AWeedWithNoStandableNeighbourIsStillUnreachable()
    {
        // The hatch itself, at its owner: a placement whose ring has nowhere to stand answers `no_reachable_approach:
        // <x>:<y>`, with the ring's own count beside it.
        (string code, string evidence, _) = ExecutionManager.DescribeNoReachableApproach(
            target: (5, 5),
            actor: (0, 0),
            isStandable: _ => false);
        code.Should().Be("no_reachable_approach:5:5");
        evidence.Should().Contain("standable_neighbour=none");

        using ToolApproachClearStepTests.CorridorWorld corridor = ToolApproachClearStepTests.CorridorWorld.Create();
        TargetFamilyWorld world = corridor.World;
        int weedX = FirstWeedX + 1;
        world.PlaceWeed(weedX, Row);
        world.MakeWall(FirstWeedX, Row);
        world.MakeWall(weedX + 1, Row);
        world.MakeWall(weedX, Row - 1);
        world.MakeWall(weedX, Row + 1);
        world.StandAt(ActorX, Row);
        ExecutionManager manager = world.NewExecutionManager("move_to_tile", "cut_weeds");

        // The walk's own clearing search cannot price an approach to the weed either, so the move keeps the refusal it has
        // always given rather than promising a step.
        LocalExecutionReceipt refusedMove = manager.RequestLocalMove("req_walled", new Vector2(weedX, Row), Deadline());
        this.output.WriteLine($"walled weed, walk: {refusedMove.State}/{refusedMove.ReasonCode} {refusedMove.Evidence}");
        refusedMove.State.Should().Be(ExecutionState.Rejected);
        refusedMove.ReasonCode.Should().Be(StardewBodyController.NoNativePathReasonCode);

        // And the tool action's own leg refuses the placement, naming the rim it could not open.
        LocalExecutionReceipt refusedCut = manager.RequestLocalCutWeeds(
            "req_walled_cut", 0, weedX, Row, string.Empty, Deadline());
        this.output.WriteLine($"walled weed, cut: {refusedCut.State}/{refusedCut.ReasonCode} {refusedCut.Evidence}");
        refusedCut.State.Should().Be(ExecutionState.Rejected);
        refusedCut.ReasonCode.Should().StartWith("no_");
        refusedCut.Evidence.Should().Contain("approach=none");
    }

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    /// <summary>
    /// The frame the engine's own swing lands on.
    ///
    /// <para>
    /// WHAT A HEADLESS PROCESS CANNOT DO, stated rather than worked around: a melee swing's effect is dealt by the
    /// animation's hit frame, and a process with no game loop never reaches it - `SweepScytheSwingTests` records the same
    /// limit for `sweep_scythe`, and `TargetFamilyRoundTripTests` records that the engine's own `Object.performToolAction`
    /// throws here (`TemporaryAnimatedSprite.loadTexture`). So this ends the animation through the engine's own
    /// `completelyStopAnimatingOrDoingAction`, applies the one thing the swing's landing does - the row leaves the object
    /// layer - and lets the manager read the result. What the cut's own postcondition is, and that it is read from the live
    /// object layer, is pinned by `CutWeedsSwingTests`; what this file is about is the WALK's use of that terminal.
    /// </para>
    /// </summary>
    private static void LandTheSwing(ExecutionManager manager, TargetFamilyWorld world, int x, int y, string cutRequestId)
    {
        Game1.player.completelyStopAnimatingOrDoingAction();
        world.Farm.objects.Remove(new Vector2(x, y));
        manager.Update();
        manager.TryGetReceipt(cutRequestId, out LocalExecutionReceipt cut).Should().BeTrue();
        cut.State.Should().NotBe(ExecutionState.Accepted, $"the swing this frame ended has to settle: {cut.Evidence}");
    }

    private static LocalExecutionReceipt Receipt(ExecutionManager manager, string requestId)
    {
        manager.TryGetReceipt(requestId, out LocalExecutionReceipt receipt).Should().BeTrue($"a receipt exists for {requestId}");
        return receipt;
    }

    /// <summary>
    /// The tick the walk reaches the tile it was sent to, which is where every clear step is decided.
    /// </summary>
    private static void ArriveAt(TargetFamilyWorld world, ExecutionManager manager, int x, int y)
    {
        world.StandAt(x, y);
        manager.Update();
    }

    /// <summary>
    /// The same, with the body's FEET on the tile's centre: an ordinary walk's success asks the stop window, and
    /// <see cref="TargetFamilyWorld.StandAt"/> puts the bounding box's corner where a standing pixel is expected.
    /// </summary>
    private static void StandOn(TargetFamilyWorld world, int x, int y)
    {
        Vector2 standingPixel = TileStopWindow.Centre(new Vector2(x, y));
        world.Actor.Position += standingPixel - world.Actor.StandingPixel.ToVector2();
    }

    /// <summary>One `k=v` field of a receipt's evidence, or null when the field is absent.</summary>
    private static string? Field(string evidence, string name)
    {
        foreach (string entry in evidence.Split(';'))
        {
            int equals = entry.IndexOf('=');
            if (equals > 0 && entry[..equals] == name)
                return entry[(equals + 1)..];
        }

        return null;
    }
}

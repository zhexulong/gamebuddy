using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Policy;
using Microsoft.Xna.Framework;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Gate 4C: the `clear_chain` a refusal carries IS the clearing search's own list, in the search's own order, with each
/// tile's occupant read from the live tile.
///
/// <para>
/// WHY THE ORDER AND NOT JUST THE SET. The chain is advice about what to do NEXT, so its first tile is the one a walk gets
/// to and its later tiles are what the refusal is telling the caller it has not reached yet. A set with the order lost -
/// or re-derived by interpolating a line between the actor and the goal - reads as a route and is not one: the walk arrives
/// at a tile its own search never priced. So the comparison here is positional, tile by tile, against what
/// <see cref="ClearingPlanner.Plan"/> answers for the SAME walkable and clearable map, and the last case builds the two
/// constructs the plan forbids (reversed, tail-dropped) and shows both of them fail the comparison.
/// </para>
///
/// <para>
/// The occupant is cross-checked from the engine's container to the published word: <see cref="TileOccupancy.Of"/> walks the
/// map, the objects and the terrain features independently of the clearing search's own priced read, so a `kind@x,y` in a
/// receipt that disagreed with the tile under it would be a second answer about one tile rather than a re-derivation.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class ClearChainEvidenceTests
{
    private readonly ITestOutputHelper output;

    public ClearChainEvidenceTests(ITestOutputHelper output) => this.output = output;

    /// <summary>The corridor the search is asked about: a walkable row, two weeds in it, and walls everywhere else.</summary>
    private static readonly HashSet<(int X, int Y)> Corridor = Enumerable.Range(0, 10).Select(x => (X: x, Y: 3)).ToHashSet();

    /// <summary>The same row with the weed tiles taken out of the WALKABLE set: a weed is a price, not a step.</summary>
    private static readonly HashSet<(int X, int Y)> CorridorWithWeedsRemoved =
        Corridor.Where(tile => tile.X is not (6 or 7)).ToHashSet();

    private static readonly Dictionary<(int X, int Y), int> Weeds = new()
    {
        [(6, 3)] = ClearCostTable.Cost("weed", toolPower: 1, skillLevel: 0, efficient: false)!.Value,
        [(7, 3)] = ClearCostTable.Cost("weed", toolPower: 1, skillLevel: 0, efficient: false)!.Value,
    };

    /// <summary>
    /// The receipt's chain is the search's list, in the search's order, spelled `kind@x,y` - nothing added, nothing dropped,
    /// nothing re-sorted.
    /// </summary>
    [Fact]
    public void TheChainIsTheSearchsOwnListInItsOwnOrder()
    {
        ClearingPlan plan = ClearingPlanner.Plan((2, 3), (9, 3), CorridorWithWeedsRemoved, Weeds);
        plan.Reachable.Should().BeTrue("two weeds in one corridor are a price, not a wall");
        plan.Clear.Should().Equal(new[] { (6, 3), (7, 3) }, "the route runs west to east, so the first weed met is the first tile cleared");

        string? chain = ClearingEvidence.DescribeClearChain(plan, KindAt);
        chain.Should().Be(
            $"{PathClearancePolicy.ChainField}=weed@6,3,weed@7,3",
            "the receipt is the plan, position by position: the same tiles in the same order with the same names");
        this.output.WriteLine($"clear-chain: examined {plan.Clear.Count} chain tile(s) of a {plan.Cost} cost plan [{chain}]");
    }

    /// <summary>
    /// The order is the ROUTE's, not a convention: the plan to the nearer weed is the plan to the farther one, so a list
    /// that started at `7,3` would describe a route the search never found.
    /// </summary>
    [Fact]
    public void TheOrderIsTheRoutesOwnAndNotTheLists()
    {
        ClearingPlan toTheFarWeed = ClearingPlanner.Plan((2, 3), (9, 3), CorridorWithWeedsRemoved, Weeds);
        ClearingPlan toTheNearWeed = ClearingPlanner.Plan((2, 3), (7, 3), CorridorWithWeedsRemoved, Weeds);

        toTheFarWeed.Clear.Should().Equal(
            toTheNearWeed.Clear,
            "the route to the far weed is the route to the nearer one plus the nearer one itself");
        toTheNearWeed.Clear[0].Should().Be(
            (6, 3),
            "a list that began at the FAR tile would be a route with its first step missing, which is what a reversed chain is");
    }

    /// <summary>
    /// THE FALSIFIERS THE PLAN NAMES. A reversed chain and a chain that lost its last tile are both constructs of
    /// <see cref="ClearingPlan.Clear"/>, and neither describes this world.
    /// </summary>
    [Fact]
    public void AReversedOrTailDroppedChainIsNotTheSearchesAnswer()
    {
        ClearingPlan plan = ClearingPlanner.Plan((2, 3), (9, 3), CorridorWithWeedsRemoved, Weeds);
        IReadOnlyList<string> authoritative = ClearingEvidence.Chain(plan, KindAt);

        var reversed = authoritative.Reverse().ToArray();
        var tailDropped = authoritative.Take(authoritative.Count - 1).ToArray();

        authoritative.Should().Equal(new[] { "weed@6,3", "weed@7,3" });
        reversed.Should().NotEqual(authoritative, "a reversed chain names the far tile first, which is not the step a walk gets to");
        tailDropped.Should().NotEqual(authoritative, "a chain that lost its tail claims the route is one tile shorter than the search found");
        this.output.WriteLine(
            $"clear-chain falsifiers: authoritative [{string.Join(",", authoritative)}] · reversed [{string.Join(",", reversed)}] · tail-dropped [{string.Join(",", tailDropped)}]");
    }

    /// <summary>
    /// The world's half: the one `kind@x,y` a real receipt carries names the occupant the map's own read answers for that
    /// address - the engine's containers, not the search's price list.
    /// </summary>
    [Fact]
    public void EveryKindInARealChainMatchesTheLiveTile()
    {
        using ClearStepMoveTests.CorridorHarness harness = ClearStepMoveTests.CorridorHarness.Create();
        harness.BuildCorridor();
        harness.PlaceWeed(6, 3);

        StardewBodyController.PathClearance? clearance = harness.BlindController()
            .ResolvePathClearance(harness.Actor, new Vector2(9f, 3f), actionAdvertised: true);

        clearance.Should().NotBeNull("a weed closes this corridor, so a chain must resolve");
        PathClearStep step = clearance!.Chain.Should().ContainSingle().Subject;
        string live = TileOccupancy.Of(harness.Location, step.X, step.Y);
        step.Kind.Should().Be(
            live,
            $"the chain says {step.Describe()} and the tile at {step.X},{step.Y} answers `{live}`; a receipt that named a "
                + "different occupant would be a second answer about one tile");
        clearance.Evidence.Should().Be($"{PathClearancePolicy.ChainField}={live}@6,3");
        this.output.WriteLine($"clear-chain: examined 1 live tile [{clearance.Evidence}] against TileOccupancy.Of");
    }

    private static string? KindAt((int X, int Y) tile) => Weeds.ContainsKey(tile) ? "weed" : null;
}

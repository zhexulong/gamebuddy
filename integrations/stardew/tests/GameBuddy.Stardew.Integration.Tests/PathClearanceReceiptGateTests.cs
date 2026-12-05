using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using FluentAssertions;
using StardewModdingAPI;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Microsoft.Xna.Framework;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Gate 4B: a tile the walk cleared is a tile with a `cut_weeds` receipt, and a tile without one is a tile the walk did
/// not touch.
///
/// <para>
/// THE INTERESTING DEFECT IS THE SILENT EDIT. A walk that took an occupant out of the world on its own authority would
/// report an open route and leave nothing behind that says what it removed - and a caller reading only the route would
/// have no way to tell that from a route that was never blocked. So the population is the clearing search's own chain,
/// the comparison is the production conservation (<see cref="PathClearancePolicy.PlanChain"/>), and the assertion is
/// that the number of tiles the walk MAY cut is exactly the number of executions it owes - one `cut_weeds` request per
/// tile, in the search's order, stopped by the first tile the catalogue refuses.
/// </para>
///
/// <para>
/// The last two cases ask the real manager, not the arithmetic: a request that says nothing about clearing must keep the
/// non-destructive walk it always had (the default half of the same boundary), and the same request WITH the permission
/// must name the chain it was authorised over. What neither case can do headlessly is walk; the swing itself is pinned
/// where it lives, by a source invariant over the one site that can dispatch it.
/// </para>
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the conservation and the request half construct and call product code for real, while the one pin asserts on repository source text because the native swing it covers needs the game assembly and a save the headless runner does not have; keeping both in one file keeps each pin beside the behaviour it protects.
[Collection(HeadlessGameWorld.Collection)]
public sealed class PathClearanceReceiptGateTests
{
    private readonly ITestOutputHelper output;

    public PathClearanceReceiptGateTests(ITestOutputHelper output) => this.output = output;

    /// <summary>`Context.IsWorldReady`, resolved the way the other headless fixtures resolve it: a per-screen static.</summary>
    private static readonly System.Reflection.FieldInfo WorldReadyPerScreen = typeof(StardewModdingAPI.Context)
        .GetProperty("IsWorldReady", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)!
        .GetGetMethod()!
        .Module.ResolveField(BitConverter.ToInt32(typeof(StardewModdingAPI.Context)
            .GetProperty("IsWorldReady", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)!
            .GetGetMethod()!.GetMethodBody()!.GetILAsByteArray()!, 1))!;

    /// <summary>Every occupant the whitelist names, so a chain built here is a chain production would accept.</summary>
    private static string WhitelistedOccupant => PathClearancePolicy.Whitelist()[0];

    private static PathClearStep Permitted(int x, int y, string kind) =>
        new(x, y, kind, new PathClearanceDecision(true, "permitted"));

    private static PathClearStep Refused(int x, int y, string kind, string reason) =>
        new(x, y, kind, new PathClearanceDecision(false, reason));

    /// <summary>
    /// K permitted tiles and a ceiling of K are K cuts - and K is the number of `cut_weeds` executions the request owes,
    /// because the cut IS the execution (`path_clear_cut` names its request).
    /// </summary>
    [Fact]
    public void OnePermittedTileOwesExactlyOneCutWeedsReceipt()
    {
        string weed = WhitelistedOccupant;
        var covered = new List<string>();
        for (int tiles = 1; tiles <= 4; tiles += 1)
        {
            IReadOnlyList<PathClearStep> chain = Enumerable.Range(0, tiles)
                .Select(index => Permitted(10 + index, 7, weed))
                .ToArray();
            PathClearancePolicy.PathClearanceWalk plan = PathClearancePolicy.PlanChain(chain, maximumClears: tiles);

            plan.Clears.Count.Should().Be(
                tiles,
                $"a chain of {tiles} permitted tile(s) with a ceiling of {tiles} owes {tiles} cut_weeds execution(s), one per tile");
            plan.Clears.Select(step => step.Describe()).Should().Equal(
                chain.Select(step => step.Describe()),
                "the cuts are the search's own tiles, in the search's own order - a reordered list is a different route");
            plan.StoppedAt.Should().BeNull("the chain ended inside the ceiling, so nothing stopped it");
            plan.Clears.Should().OnlyContain(step => step.Decision.Permitted,
                "a tile the catalogue refuses is never counted as a cut");
            covered.Add($"{tiles}->{plan.Clears.Count}");
        }

        this.output.WriteLine($"clearance-receipts: examined {covered.Count} chain length(s) [{string.Join(",", covered)}]");
    }

    /// <summary>
    /// A ceiling shortens the list and nothing else: the first N tiles are still the first N tiles.
    /// </summary>
    [Fact]
    public void TheCeilingShortensTheChainAndNeverReordersIt()
    {
        string weed = WhitelistedOccupant;
        IReadOnlyList<PathClearStep> chain = new[]
        {
            Permitted(4, 4, weed),
            Permitted(5, 4, weed),
            Permitted(6, 4, weed),
        };

        PathClearancePolicy.PathClearanceWalk plan = PathClearancePolicy.PlanChain(chain, maximumClears: 2);

        plan.Clears.Select(step => step.Describe()).Should().Equal(
            new[] { $"{weed}@4,4", $"{weed}@5,4" },
            "a ceiling takes tiles off the END of the search's order, so the walk clears what it was told to and stops");
        plan.StoppedAt!.Describe().Should().Be($"{weed}@6,4");
        plan.StopReason.Should().Be(
            PathClearancePolicy.BudgetReached,
            "the third tile is not refused - it is simply not this walk's, and the two answers lead to different next steps");
    }

    /// <summary>
    /// THE SILENT-EDIT FALSIFIER. A tile the catalogue refuses ends the list AT ITSELF: nothing at or after it is counted,
    /// so no tile can be "cleared" without being cut. Reversing this - keeping the later tiles after a refusal - is the
    /// silent edit: the walk would report the far side of an obstacle it never removed.
    /// </summary>
    [Fact]
    public void ATileTheCatalogueRefusesEndsTheListAndNothingAfterItIsCounted()
    {
        string weed = WhitelistedOccupant;
        IReadOnlyList<PathClearStep> chain = new[]
        {
            Permitted(4, 4, weed),
            Refused(5, 4, "quarry_boulder", PathClearancePolicy.OccupantNotDeclared),
            Permitted(6, 4, weed),
        };

        PathClearancePolicy.PathClearanceWalk plan = PathClearancePolicy.PlanChain(chain, maximumClears: 8);

        plan.Clears.Select(step => step.Describe()).Should().Equal(new[] { $"{weed}@4,4" });
        plan.StoppedAt!.Describe().Should().Be("quarry_boulder@5,4");
        plan.StopReason.Should().Be(PathClearancePolicy.OccupantNotDeclared);

        // The property, stated as a property: EVERY plan this function returns counts only permitted tiles. The refused
        // tile and the one behind it would both have to appear for the silent edit to be possible.
        plan.Clears.Where(step => !step.Decision.Permitted).Should().BeEmpty(
            "a walk that counted a tile it may not cut would report a route through an occupant nothing removed");

        this.output.WriteLine($"clearance-receipts: chain of {chain.Count} examined, {plan.Clears.Count} cut, stopped at {plan.StoppedAt.Describe()}");
    }

    /// <summary>
    /// The world's half of the same conservation: the chain the real corridor produces for a real weed is one permitted
    /// tile, and the plan owes one cut for it.
    /// </summary>
    [Fact]
    public void TheChainsRealCorridorProducesAreTheChainsTheConservationCounts()
    {
        using ClearStepMoveTests.CorridorHarness harness = ClearStepMoveTests.CorridorHarness.Create();
        harness.BuildCorridor();
        harness.PlaceWeed(6, 3);

        StardewBodyController.PathClearance? clearance = harness.BlindController()
            .ResolvePathClearance(harness.Actor, new Vector2(9f, 3f), actionAdvertised: true);

        clearance.Should().NotBeNull("a weed closes this corridor, so there is a chain to count");
        PathClearancePolicy.PathClearanceWalk plan = PathClearancePolicy.PlanChain(clearance!.Chain, maximumClears: 1);

        plan.Clears.Should().ContainSingle("one authorised clear, one cut, one cut_weeds receipt");
        plan.Clears[0].Describe().Should().Be($"{WhitelistedOccupant}@6,3");
    }

    /// <summary>
    /// THE DEFAULT HALF. A request that says nothing about clearing keeps the non-destructive walk it has always had, and
    /// a walk that DOES ask names the chain it was authorised over - both read from the receipt the real manager minted.
    /// </summary>
    [Fact]
    public void TheDefaultWalkIsNotAuthorisedAndTheAskingWalkNamesItsChain()
    {
        string defaultEvidence = RequestCorridorMove(clearPathWeeds: false, maxPathClears: null);
        defaultEvidence.Should().Contain("clear_step_approach=true",
            "a route closed by a weed still walks to the blocker's standing tile, which is what the refusal has always answered");
        defaultEvidence.Should().NotContain("path_clear_authorised",
            "a walk nobody authorised must not clear: clear_step_blocked is the caller's decision until the caller makes it");

        string authorisedEvidence = RequestCorridorMove(clearPathWeeds: true, maxPathClears: 2);
        authorisedEvidence.Should().Contain("path_clear_authorised=true",
            "the permission the request carried is what makes this walk allowed to cut");
        authorisedEvidence.Should().Contain($"{PathClearancePolicy.ChainField}={WhitelistedOccupant}@6,3",
            "the authorised walk names the search's own chain, so the caller can see the tiles its permission covers");
        authorisedEvidence.Should().Contain("max_path_clears=2",
            "the ceiling travels with the permission rather than being assumed by the walk");
    }

    /// <summary>
    /// The one place a walk can take an occupant out of the world is a `cut_weeds` REQUEST: the hop below names that
    /// request and nothing else, so the receipt count and the cleared count are one number.
    /// </summary>
    [Fact]
    public void TheOnlySiteAWalkCanClearFromIsTheCutWeedsRequest()
    {
        string source = File.ReadAllText(RepositorySourcePath(
            Path.Combine("integrations", "stardew", "farmhandexecutioncontroller.movementactions.cs")));
        // source-invariant: the path-clear hop is the only site in this file that dispatches a clearing action, and it
        // dispatches `cut_weeds` through the action's own request (which mints the receipt), never by editing the world.
        // source-expiry: revisit if the hop is moved out of `TryContinueAuthorizedPathClear` or if another clearing
        // action is added to the walk's whitelist (`PathClearancePolicy.Action` is the one name it may dispatch).
        int hop = source.IndexOf("private bool TryContinueAuthorizedPathClear(", StringComparison.Ordinal);
        hop.Should().BeGreaterThanOrEqualTo(0);
        int end = source.IndexOf("private bool TryResumeWalkAfterClear(", hop, StringComparison.Ordinal);
        end.Should().BeGreaterThan(hop);
        string body = source[hop..end];

        body.Should().Contain("RequestLocalCutWeeds(",
            "the cut is the action's own request, which is what mints the receipt the caller reads");
        body.Should().Contain("PathClearancePolicy.PlanChain(",
            "the number of tiles this walk may cut is the conservation's answer, not a second count kept beside it");
        foreach (string forbidden in new[] { "objects.Remove", "terrainFeatures.Remove", "resourceClumps.Remove", ".Clear();" })
            body.Should().NotContain(
                forbidden,
                $"`{forbidden}` would edit the world without a cut_weeds receipt: a cleared tile with no receipt is a silent edit");
        CountOccurrences(body, "RequestLocalCutWeeds(").Should().Be(
            1,
            "one tile, one request: the hop asks for exactly one cut per tile it counts, so K tiles are K receipts");
    }

    /// <summary>`move_to_tile` through the real manager over a real corridor, answered with the receipt's own evidence.</summary>
    private static string RequestCorridorMove(bool clearPathWeeds, int? maxPathClears)
    {
        using ClearStepMoveTests.CorridorHarness harness = ClearStepMoveTests.CorridorHarness.Create();
        harness.BuildCorridor();
        harness.PlaceWeed(6, 3);
        // The manager refuses before it reads a tile when the world is not ready, and that flag is per screen (the same
        // reflection `ContainerActionTests` uses, because `Context.IsWorldReady` is a static this process has no save for).
        WorldReadyPerScreen.GetValue(null)!.GetType()
            .GetMethod("SetValueForScreen", new[] { typeof(int), typeof(bool) })!
            .Invoke(WorldReadyPerScreen.GetValue(null), new object[] { Context.ScreenId, true });
        try
        {
            var publication = FarmhandCapabilityPublication.Initial(
                new HashSet<string>(StringComparer.Ordinal) { "move_to_tile", PathClearancePolicy.Action });
            var executions = new ExecutionManager(new DummyMonitor(), () => publication, executionScope: null);
            LocalExecutionReceipt receipt = executions.RequestLocalMove(
                $"req_path_clear_{clearPathWeeds}_{maxPathClears}",
                new Vector2(9f, 3f),
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000,
                clearPathWeeds: clearPathWeeds,
                maxPathClears: maxPathClears);
            receipt.Evidence.Should().NotBeNull($"the move must answer with evidence rather than a bare {receipt.ReasonCode}");
            return receipt.Evidence!;
        }
        finally
        {
            WorldReadyPerScreen.GetValue(null)!.GetType().GetMethod("ResetAllScreens")!
                .Invoke(WorldReadyPerScreen.GetValue(null), null);
        }
    }

    private static int CountOccurrences(string text, string needle)
    {
        int count = 0;
        for (int index = text.IndexOf(needle, StringComparison.Ordinal); index >= 0; index = text.IndexOf(needle, index + needle.Length, StringComparison.Ordinal))
            count += 1;
        return count;
    }

    private static string RepositorySourcePath(string relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++)
            {
                string candidate = Path.Combine(directory.FullName, relative);
                if (File.Exists(candidate))
                    return candidate;
                directory = directory.Parent;
            }
        }

        throw new FileNotFoundException($"repository source not found: {relative}");
    }
}

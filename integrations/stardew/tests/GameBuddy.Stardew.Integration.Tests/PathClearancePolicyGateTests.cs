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
/// Gate 4A: a walk may clear ONLY the occupant its own declared action removes, and it may not clear it destructively,
/// for stamina, or with a capability this session has withdrawn.
///
/// <para>
/// THE POPULATION IS THE SURFACE'S, NOT THIS FILE'S. Every occupant ANY published action declares its swing removes
/// (`FarmhandActionDescriptor.Clears`) is examined, derived from <see cref="FarmhandActionCatalog.Registrations"/> on
/// every run, so an occupant added to a row tomorrow is examined the moment the row exists - and the failure names the
/// occupant that drifted rather than a count. The whitelist is not written here either: it is
/// <c>cut_weeds</c>' own <c>Clears</c> row, read through <see cref="PathClearancePolicy.Whitelist"/>, which is why the
/// cases below can prove a drifting row goes red instead of agreeing with a copy of itself.
/// </para>
///
/// <para>
/// WHY THE MUTATION HALF IS A WORLD. The policy is a predicate, and a predicate that refuses says nothing about whether
/// anything was removed. The last two cases therefore build a real corridor with a real occupant in it, ask the real
/// controller for the chain a walk would be authorised to cut, and count the engine's own containers before and after: a
/// weed is on the chain and permitted, a boulder is on the chain and refused, and neither one is taken out of the world by
/// asking. Nothing here swings - the swing is `cut_weeds`' own receipt and belongs to
/// <c>PathClearanceReceiptGateTests</c>.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class PathClearancePolicyGateTests
{
    private readonly ITestOutputHelper output;

    public PathClearancePolicyGateTests(ITestOutputHelper output) => this.output = output;

    /// <summary>
    /// The whitelist is one declaration: the occupant(s) `cut_weeds` says it removes. Anything else - a second table,
    /// a literal "weed" in the walk, a list in this file - would be a second authority over the same fact.
    /// </summary>
    [Fact]
    public void TheWhitelistIsThePathClearActionsOwnDeclaration()
    {
        FarmhandClearingDeclaration? declared = FarmhandActionCatalog.ClearsOf(PathClearancePolicy.Action);
        declared.Should().NotBeNull($"{PathClearancePolicy.Action} must declare what its swing removes for a walk to have anything to clear");

        PathClearancePolicy.Whitelist().Should().Equal(
            declared!.Occupants,
            "the whitelist is read from the action's own row, so the two cannot list different occupants");
        declared.Destructive.Should().BeFalse(
            $"{PathClearancePolicy.Action} is the ONE action a walk may dispatch on its own behalf, so its declaration must say the swing is not destructive");
        PathClearancePolicy.Whitelist().Should().Equal(
            new[] { "weed" },
            $"the occupancy vocabulary names weed as {PathClearancePolicy.Action}'s subject (declared occupants={string.Join("+", declared.Occupants)}); "
                + "a whitelist that grew beyond it is a walk that levels whatever else it is pointed at");
    }

    /// <summary>
    /// Every occupant the surface declares it can remove is examined, and the ONLY one a walk may cut is the one the
    /// path-clearing action declares. The failure names the drifting occupant.
    /// </summary>
    [Fact]
    public void EveryDeclaredOccupantIsExaminedAndOnlyTheWhitelistMayBeWalkedThrough()
    {
        IReadOnlyList<string> population = PathClearancePolicy.DeclaredOccupants();
        IReadOnlyList<string> whitelist = PathClearancePolicy.Whitelist();
        population.Should().NotBeEmpty(
            "the population is derived from the clearing declarations, so an empty one means the surface declares no clears at all");

        var permitted = new List<string>();
        foreach (string occupant in population)
        {
            PathClearanceDecision decision = PathClearancePolicy.Decide(occupant, staminaCharge: 0, actionAdvertised: true);
            bool onWhitelist = whitelist.Contains(occupant, StringComparer.Ordinal);
            decision.Permitted.Should().Be(
                onWhitelist,
                $"`{occupant}` is declared by a clearing row, and a walk may only cut the occupant `{PathClearancePolicy.Action}` declares "
                    + $"[whitelist={string.Join("+", whitelist)}] (decision={(decision.Permitted ? "permitted" : decision.Reason)})");
            if (decision.Permitted)
                permitted.Add(occupant);
        }

        this.output.WriteLine(
            $"clearance-policy: examined {population.Count} declared occupant(s) [{string.Join(",", population)}] - "
                + $"permitted {permitted.Count} [{string.Join(",", permitted)}], refused {population.Count - permitted.Count}");
        permitted.Should().BeEquivalentTo(whitelist, "the permitted set and the declared whitelist are one fact");
    }

    /// <summary>
    /// The destructive half, read from the rows that declare it: no occupant of a destructive clearing swing is one a walk
    /// may cut, whatever the walking action's own row says about it.
    /// </summary>
    [Fact]
    public void EveryOccupantAClearingSwingCallsDestructiveIsRefused()
    {
        IReadOnlyList<string> destructive = PathClearancePolicy.OccupantsWithADestructiveOwner();
        destructive.Should().NotBeEmpty(
            "the surface declares destructive swings (a crop, grass), and a population of none would make this gate green by emptiness");

        foreach (string occupant in destructive)
        {
            PathClearanceDecision decision = PathClearancePolicy.Decide(occupant, staminaCharge: 0, actionAdvertised: true);
            decision.Permitted.Should().BeFalse(
                $"`{occupant}` belongs to an action whose own declaration says its swing is destructive, so a walk may not cut it "
                    + $"and must refuse with {PathClearancePolicy.RefusalCode} (decision={(decision.Permitted ? "permitted" : decision.Reason)})");
        }

        this.output.WriteLine(
            $"clearance-policy: destructive occupants refused {destructive.Count} [{string.Join(",", destructive)}]");
    }

    /// <summary>
    /// The same question at the owning declaration: if `cut_weeds` itself were declared destructive, the tile it names
    /// would stop being clearable - proven by handing the policy that declaration rather than by editing the catalogue.
    /// </summary>
    [Fact]
    public void AWhitelistedOccupantWhoseSwingIsDeclaredDestructiveIsRefused()
    {
        FarmhandClearingDeclaration declared = FarmhandActionCatalog.ClearsOf(PathClearancePolicy.Action)!;
        var flipped = new FarmhandClearingDeclaration(declared.Occupants, declared.Cost, Destructive: true);

        PathClearanceDecision decision = PathClearancePolicy.Decide("weed", staminaCharge: 0, actionAdvertised: true, declared: flipped);

        decision.Permitted.Should().BeFalse("a destructive swing is not a clearing step, even at the tile the whitelist names");
        decision.Reason.Should().Be(PathClearancePolicy.ActionDestructive);
    }

    /// <summary>
    /// Stamina is the second currency: a tile whose swing costs the body anything is not a free step of a walk, and an
    /// unmeasured charge is not zero.
    /// </summary>
    [Fact]
    public void AChargedOrUndecidedSwingIsNeverAFreeClearingStep()
    {
        PathClearancePolicy.Decide("weed", staminaCharge: 4, actionAdvertised: true)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.ChargeNotFree));
        PathClearancePolicy.Decide("weed", staminaCharge: null, actionAdvertised: true)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.ChargeUndecided),
                "an unmeasured charge is not a zero one: the walk would spend stamina nobody authorised");
        PathClearancePolicy.Decide("weed", staminaCharge: 0, actionAdvertised: true)
            .Permitted.Should().BeTrue("the whitelisted occupant costs the scythe nothing, which is the one case this permission exists for");
    }

    /// <summary>
    /// Withdrawing `cut_weeds` withdraws the permission. The capability set, not the action row, answers what this session
    /// can dispatch - and a walk that cut with an action it may not invoke is the same defect in a third currency.
    /// </summary>
    [Fact]
    public void AWithdrawnPathClearCapabilityRefusesTheSameTile()
    {
        PathClearancePolicy.Decide("weed", staminaCharge: 0, actionAdvertised: false)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.CapabilityUnavailable));
    }

    /// <summary>
    /// An occupant nothing declares is refused rather than guessed at.
    /// </summary>
    [Fact]
    public void AnOccupantNothingDeclaresIsRefusedByName()
    {
        PathClearancePolicy.Decide("bush", staminaCharge: 0, actionAdvertised: true)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.OccupantNotDeclared),
                "a bush blocks a body and no published action opens a way through one");
    }

    /// <summary>
    /// THE WORLD'S HALF, weed: the chain a real corridor walk would be authorised to cut names the weed it really holds,
    /// the policy permits it, and nothing was removed by asking.
    /// </summary>
    [Fact]
    public void AWeedOnTheRouteIsOnTheChainAndIsTheOnlyTileAWalkMayCut()
    {
        using ClearStepMoveTests.CorridorHarness harness = ClearStepMoveTests.CorridorHarness.Create();
        harness.BuildCorridor();
        harness.PlaceWeed(6, 3);
        int objectsBefore = harness.Location.objects.Keys.Count;

        StardewBodyController.PathClearance? clearance = harness.BlindController()
            .ResolvePathClearance(harness.Actor, new Vector2(9f, 3f), actionAdvertised: true);

        clearance.Should().NotBeNull("a weed closes this corridor, so the route to 9,3 has exactly one clear to plan");
        PathClearStep step = clearance!.Chain.Should().ContainSingle().Subject;
        step.X.Should().Be(6);
        step.Y.Should().Be(3);
        step.Kind.Should().Be("weed", "the kind is the engine's own name for the occupant, read from the live tile");
        step.Decision.Permitted.Should().BeTrue($"a weed is {PathClearancePolicy.Action}'s declared subject and its swing is free");
        clearance.Evidence.Should().Be(
            $"{PathClearancePolicy.ChainField}=weed@6,3",
            "the receipt's chain is the search's own list, in its own order");

        harness.Location.objects.Keys.Count.Should().Be(objectsBefore, "planning a clear removes nothing: the swing is a receipt of its own");
        this.output.WriteLine($"clearance-world: examined {clearance.Chain.Count} chain tile(s) [{(clearance.Evidence ?? "none")}]");
    }

    /// <summary>
    /// THE WORLD'S HALF, everything else: a boulder that blocks the same corridor is on the chain and is REFUSED, and the
    /// world's own clump count is unchanged - the destructive-authorisation falsifier, on a real occupant.
    /// </summary>
    [Fact]
    public void AProtectedOccupantOnTheSameRouteIsRefusedAndNothingIsRemoved()
    {
        using ClearStepMoveTests.CorridorHarness harness = ClearStepMoveTests.CorridorHarness.Create();
        harness.BuildCorridor();
        harness.PlaceRock(6, 3);
        int clumpsBefore = harness.Location.resourceClumps.Count;

        StardewBodyController.PathClearance? clearance = harness.BlindController()
            .ResolvePathClearance(harness.Actor, new Vector2(9f, 3f), actionAdvertised: true);

        clearance.Should().NotBeNull("the boulder closes the corridor, so the route has one clear to plan");
        PathClearStep step = clearance!.Chain.Should().ContainSingle().Subject;
        // The ENGINE's own name for the occupant, not the cost table's: the boulder in this corridor is priced as a `rock`
        // and is called a `quarry_boulder` by the tile it stands on, and it is the second word the caller is shown.
        step.Kind.Should().Be("quarry_boulder");
        step.Decision.Permitted.Should().BeFalse(
            $"a boulder costs the body stamina and is not {PathClearancePolicy.Action}'s declared subject, so a walk may not cut it (decision={(step.Decision.Permitted ? "permitted" : step.Decision.Reason)})");
        step.Decision.Reason.Should().Be(
            PathClearancePolicy.OccupantNotDeclared,
            "the boulder is refused by the declaration that owns the whitelist, before its price is even consulted");

        harness.Location.resourceClumps.Count.Should().Be(clumpsBefore, "a refusal removes nothing from the world");
        this.output.WriteLine($"clearance-world: examined 1 protected occupant [{step.Describe()}] - refused {step.Decision.Reason}");
    }
}

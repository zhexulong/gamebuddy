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
/// Gate 4A: a walk may auto-clear ONLY safe bounded non-destructive debris, within the single-swing stamina cap,
/// remaining-stamina floor, charged-walk budget, single-hit default, tool availability and capability publication.
///
/// <para>
/// THE POPULATION IS THE SURFACE'S, NOT THIS FILE'S. Every occupant ANY published action declares its swing removes
/// (`FarmhandActionDescriptor.Clears`) is examined, derived from <see cref="FarmhandActionCatalog.Registrations"/> on
/// every run. The supported dispatch map is checked against those same declarations so a drifting catalog row or a
/// growing allow-list fails by name rather than silently admitting crops, chests, buildings or trees.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class PathClearancePolicyGateTests
{
    private readonly ITestOutputHelper output;

    public PathClearancePolicyGateTests(ITestOutputHelper output) => this.output = output;

    /// <summary>The supported local clearers are exactly the catalogue declarations they claim to be.</summary>
    [Fact]
    public void TheSupportedClearersMatchTheirCatalogDeclarations()
    {
        var declarations = new List<string>();
        foreach (PathClearanceClearer clearer in PathClearancePolicy.SupportedClearers)
        {
            FarmhandClearingDeclaration? declared = FarmhandActionCatalog.ClearsOf(clearer.ActionId);
            declared.Should().NotBeNull(
                $"`{clearer.ActionId}` is in the supported auto-clear dispatch map and must declare what its swing removes");
            declared!.Occupants.Should().Equal(
                new[] { clearer.Occupant },
                $"`{clearer.ActionId}` and occupant `{clearer.Occupant}` are one dispatch pair");
            declared.Destructive.Should().Be(
                clearer.DestructiveOptIn,
                $"`{clearer.ActionId}`'s destructive declaration and the policy's explicit-opt-in flag describe the same fact");
            FarmhandActionCatalog.DescriptorOf(clearer.ActionId)!.ResourceTemplate
                .Should().Contain(claim => claim.Key.StartsWith("tool:", StringComparison.Ordinal),
                    $"`{clearer.ActionId}` must declare the tool its clearer offer names");
            ClearingActionSurface.ClearersOf(clearer.Occupant, FarmhandActionCatalog.Registrations)
                .Should().Contain(offer => offer.ActionId == clearer.ActionId,
                    $"the clearing surface must offer `{clearer.ActionId}` for `{clearer.Occupant}`");
            declarations.Add($"{clearer.Occupant}->{clearer.ActionId}(destructive_opt_in={clearer.DestructiveOptIn})");
        }

        PathClearancePolicy.SupportedOccupants.Should().Equal(
            new[] { "weed", "stone", "twig", "grass" },
            "the runtime allowlist supports exactly the four locally dispatchable occupant kinds");
        PathClearancePolicy.DefaultAllowedOccupants.Should().Equal(
            new[] { "weed", "stone", "twig" },
            "safe defaults never include grass (a destructive declaration) without explicit runtime opt-in");
        this.output.WriteLine($"clearance-policy: examined {declarations.Count} supported clearer(s) [{string.Join(",", declarations)}]");
    }

    /// <summary>
    /// Every declared occupant is examined: only the default non-destructive debris is permitted, and every other
    /// occupant declared anywhere on the surface refuses closed by name.
    /// </summary>
    [Fact]
    public void EveryDeclaredOccupantIsExaminedAndOnlySafeDefaultDebrisIsPermitted()
    {
        IReadOnlyList<string> population = PathClearancePolicy.DeclaredOccupants();
        IReadOnlyList<string> allowed = PathClearancePolicy.DefaultAllowedOccupants;
        population.Should().NotBeEmpty(
            "the population is derived from the clearing declarations, so an empty one means the surface declares no clears at all");

        var permitted = new List<string>();
        var refused = new List<string>();
        foreach (string occupant in population)
        {
            PathClearanceDecision decision = PathClearancePolicy.Decide(occupant, staminaCharge: 0, actionAdvertised: true);
            bool expected = allowed.Contains(occupant, StringComparer.Ordinal);
            decision.Permitted.Should().Be(
                expected,
                $"`{occupant}` is declared by a clearing row and default auto-clear permits only [{string.Join("+", allowed)}] "
                    + $"(decision={(decision.Permitted ? "permitted" : decision.Reason)})");
            (decision.Permitted ? permitted : refused).Add(occupant);
            if (!decision.Permitted)
                decision.Reason.Should().NotBe("permitted");
        }

        this.output.WriteLine(
            $"clearance-policy: examined {population.Count} declared occupant(s) [{string.Join(",", population)}] - "
                + $"permitted {permitted.Count} [{string.Join(",", permitted)}], refused {refused.Count} [{string.Join(",", refused)}]");
        permitted.Should().BeEquivalentTo(allowed, "the permitted set and the safe default allowlist are one fact");
    }

    /// <summary>Destructive declarations are refused unless the policy explicitly opts that occupant in at runtime.</summary>
    [Fact]
    public void EveryDestructiveOccupantIsRefusedUnlessExplicitlyOptedIn()
    {
        IReadOnlyList<string> destructive = PathClearancePolicy.OccupantsWithADestructiveOwner();
        destructive.Should().NotBeEmpty(
            "the surface declares destructive swings (crop, grass), and an empty population would make this gate green by emptiness");

        foreach (string occupant in destructive)
        {
            PathClearanceDecision byDefault = PathClearancePolicy.Decide(occupant, staminaCharge: 0, actionAdvertised: true);
            byDefault.Permitted.Should().BeFalse(
                $"`{occupant}` belongs to a destructive clearing swing and must not be auto-cleared by default "
                    + $"(decision={(byDefault.Permitted ? "permitted" : byDefault.Reason)})");
        }

        PathClearanceDecision grassDefault = PathClearancePolicy.Decide("grass", staminaCharge: 0, actionAdvertised: true);
        grassDefault.Permitted.Should().BeFalse("grass requires an explicit runtime opt-in");
        PathClearancePolicy.TryParseAllowedOccupants("weed,stone,twig,grass", out IReadOnlyList<string>? withGrass, out _)
            .Should().BeTrue();
        PathClearanceDecision grassOptIn = PathClearancePolicy.Decide(
            "grass",
            staminaCharge: 0,
            actionAdvertised: true,
            settings: PathClearancePolicy.DefaultSettings.WithAllowedOccupants(withGrass!));
        grassOptIn.Permitted.Should().BeTrue("explicitly allowing grass is the one way cut_grass may be dispatched by a walk");
        grassOptIn.ClearerAction.Should().Be("cut_grass");
        grassOptIn.RequiredTool.Should().Be("scythe");

        this.output.WriteLine(
            $"clearance-policy: destructive occupants refused by default {destructive.Count} [{string.Join(",", destructive)}]");
    }

    /// <summary>If the catalogue declares a default occupant's swing destructive, the tile stops being auto-clearable.</summary>
    [Fact]
    public void AWhitelistedOccupantWhoseSwingIsDeclaredDestructiveIsRefused()
    {
        FarmhandClearingDeclaration declared = FarmhandActionCatalog.ClearsOf("cut_weeds")!;
        var flipped = new FarmhandClearingDeclaration(declared.Occupants, declared.Cost, Destructive: true);

        PathClearanceDecision decision = PathClearancePolicy.Decide("weed", staminaCharge: 0, actionAdvertised: true, declared: flipped);

        decision.Permitted.Should().BeFalse("a destructive swing is not a clearing step, even at a default occupant");
        decision.Reason.Should().Be(PathClearancePolicy.ActionDestructive);
    }

    /// <summary>Stamina caps, undecided charges, remaining-stamina floor and the per-walk charged budget all refuse closed.</summary>
    [Fact]
    public void OverChargeUndecidedFloorAndBudgetAllRefuseClosed()
    {
        PathClearancePolicy.Decide("stone", staminaCharge: 5, actionAdvertised: true)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.SwingStaminaCapExceeded, "break_rock", "pickaxe", 5, 1));
        PathClearancePolicy.Decide("stone", staminaCharge: 4, actionAdvertised: true).Permitted
            .Should().BeTrue("a four-stamina single swing fits the default cap when the floor and budget allow");
        PathClearancePolicy.Decide("weed", staminaCharge: null, actionAdvertised: true)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.ChargeUndecided, "cut_weeds", "scythe", 0, 1),
                "an unmeasured charge is not a zero one");

        PathClearancePolicy.Decide("stone", staminaCharge: 4, actionAdvertised: true, playerStamina: 33)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.BelowStaminaFloor, "break_rock", "pickaxe", 4, 1),
                "33 - 4 = 29 is below the hard 30 remaining-stamina floor");
        PathClearancePolicy.Decide("stone", staminaCharge: 4, actionAdvertised: true, playerStamina: 34).Permitted
            .Should().BeTrue("34 - 4 = 30 meets the floor exactly");

        PathClearancePolicy.Decide("stone", staminaCharge: 4, actionAdvertised: true, chargedStaminaSpent: 5)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.ChargedWalkBudgetExceeded, "break_rock", "pickaxe", 4, 1),
                "5 already spent + 4 = 9 exceeds the default 8 charged-stamina walk budget");
        PathClearancePolicy.Decide("stone", staminaCharge: 4, actionAdvertised: true, chargedStaminaSpent: 4).Permitted
            .Should().BeTrue("4 + 4 = 8 fits the default charged-stamina walk budget");

        PathClearancePolicy.Decide("stone", staminaCharge: 4, actionAdvertised: true, occupantHits: 2)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.MultiHitNotPermitted, "break_rock", "pickaxe", 4, 2),
                "multi-hit debris is refused by the one-hit default so a walk cannot stop mid-stone silently");
    }

    /// <summary>Capability publication and pack tool availability are both required, and refusals name clearer + tool.</summary>
    [Fact]
    public void MissingCapabilityOrToolRefusesByName()
    {
        PathClearancePolicy.Decide("weed", staminaCharge: 0, actionAdvertised: false)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.CapabilityUnavailable, "cut_weeds", "scythe", 0, 1));
        PathClearancePolicy.Decide("stone", staminaCharge: 4, actionAdvertised: true, toolAvailable: false)
            .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.ToolUnavailable, "break_rock", "pickaxe", 4, 1),
                "a missing pickaxe refuses cleanly naming break_rock and pickaxe instead of dispatching a doomed swing");
    }

    /// <summary>Occupants with no supported clearer (crop, bush, building, clumps, trees, other objects) refuse by declaration.</summary>
    [Fact]
    public void UnclearableAndUnsupportedOccupantsAreRefusedByName()
    {
        foreach (string occupant in new[]
                 {
                     TileOccupantKind.Crop, TileOccupantKind.Bush, TileOccupantKind.Building, TileOccupantKind.Tree,
                     TileOccupantKind.TreeStump, TileOccupantKind.TreeSapling, TileOccupantKind.FruitTree,
                     TileOccupantKind.QuarryBoulder, TileOccupantKind.Boulder, TileOccupantKind.ClumpStump,
                     TileOccupantKind.HollowLog, TileOccupantKind.Meteorite, TileOccupantKind.OtherObject,
                 })
        {
            PathClearancePolicy.Decide(occupant, staminaCharge: 0, actionAdvertised: true)
                .Should().Be(new PathClearanceDecision(false, PathClearancePolicy.OccupantNotDeclared),
                    $"`{occupant}` is never auto-cleared without an explicit supported clearer");
        }
    }

    /// <summary>The runtime override parses supported tokens, disables on none/empty, and strictly refuses unknown tokens.</summary>
    [Fact]
    public void TheRuntimeAllowlistParsesSupportedKindsAndRefusesSmuggledOnes()
    {
        PathClearancePolicy.TryParseAllowedOccupants("weed,stone,twig", out IReadOnlyList<string>? defaults, out _)
            .Should().BeTrue();
        defaults.Should().Equal(new[] { "weed", "stone", "twig" });
        PathClearancePolicy.TryParseAllowedOccupants("grass", out IReadOnlyList<string>? grass, out _).Should().BeTrue();
        grass.Should().Equal(new[] { "grass" });
        PathClearancePolicy.TryParseAllowedOccupants("", out IReadOnlyList<string>? empty, out _).Should().BeTrue();
        empty.Should().BeEmpty("an empty list disables all automatic clearing");
        PathClearancePolicy.TryParseAllowedOccupants("none", out IReadOnlyList<string>? none, out _).Should().BeTrue();
        none.Should().BeEmpty();
        PathClearancePolicy.TryParseAllowedOccupants(" weed , twig ", out IReadOnlyList<string>? spaced, out _).Should().BeTrue();
        spaced.Should().Equal(new[] { "weed", "twig" });

        foreach ((string spec, string token) in new[]
                 {
                     ("crop", "crop"), ("bush", "bush"), ("building", "building"), ("chest", "chest"),
                     ("tree", "tree"), ("quarry_boulder", "quarry_boulder"), ("weed,crop", "crop"),
                     ("none,weed", "none"), ("weed,,twig", "(empty)"), ("Weed", "Weed"),
                     ("weed,all", "all"), ("", ""),
                 })
        {
            if (spec.Length == 0)
                continue;
            PathClearancePolicy.TryParseAllowedOccupants(spec, out _, out string? refused)
                .Should().BeFalse($"`{spec}` must be refused fail-closed");
            refused.Should().Be(token, $"the refusal must name the drifting token in `{spec}`");
        }

        PathClearancePolicy.TryParseAllowedOccupants(new string('a', PathClearancePolicy.MaximumAllowedKindsLength + 1), out _, out string? tooLong)
            .Should().BeFalse("an oversized spec fails closed");

        PathClearanceSettings narrowed = PathClearancePolicy.DefaultSettings.WithAllowedOccupants(new[] { "weed" });
        PathClearancePolicy.Decide("weed", staminaCharge: 0, actionAdvertised: true, settings: narrowed).Permitted
            .Should().BeTrue();
        PathClearancePolicy.Decide("stone", staminaCharge: 4, actionAdvertised: true, settings: narrowed)
            .Reason.Should().Be(PathClearancePolicy.OccupantNotAllowed, "narrowing to weed refuses stone by the allowlist");
        PathClearancePolicy.Decide("twig", staminaCharge: 2, actionAdvertised: true, settings: narrowed)
            .Reason.Should().Be(PathClearancePolicy.OccupantNotAllowed, "narrowing to weed refuses twig by the allowlist");

        PathClearanceSettings smuggled = PathClearancePolicy.DefaultSettings.WithAllowedOccupants(new[] { "weed", "crop", "bush" });
        PathClearancePolicy.Decide("crop", staminaCharge: 0, actionAdvertised: true, settings: smuggled)
            .Reason.Should().Be(PathClearancePolicy.OccupantNotDeclared, "even a hand-built settings object cannot smuggle a crop in");
        PathClearancePolicy.Decide("bush", staminaCharge: 0, actionAdvertised: true, settings: smuggled)
            .Reason.Should().Be(PathClearancePolicy.OccupantNotDeclared);
    }

    /// <summary>THE WORLD'S HALF, weed: the chain names the live weed, the policy permits it, and nothing was removed by asking.</summary>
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
        step.Decision.Permitted.Should().BeTrue("a weed is in the default allowlist and its scythe swing is free");
        step.Decision.ClearerAction.Should().Be("cut_weeds");
        step.Decision.RequiredTool.Should().Be("scythe");
        clearance.Evidence.Should().Be(
            $"{PathClearancePolicy.ChainField}=weed@6,3",
            "the receipt's chain is the search's own list, in its own order");

        harness.Location.objects.Keys.Count.Should().Be(objectsBefore, "planning a clear removes nothing: the swing is a receipt of its own");
        this.output.WriteLine($"clearance-world: examined {clearance.Chain.Count} chain tile(s) [{(clearance.Evidence ?? "none")}]");
    }

    /// <summary>THE WORLD'S HALF, twig: a default twig is permitted and names clear_twig/axe.</summary>
    [Fact]
    public void ATwigOnTheRouteIsPermittedByDefaultAndNamesItsClearer()
    {
        using ClearStepMoveTests.CorridorHarness harness = ClearStepMoveTests.CorridorHarness.Create();
        harness.BuildCorridor();
        harness.PlaceTwig(6, 3);

        StardewBodyController.PathClearance? clearance = harness.BlindController()
            .ResolvePathClearance(harness.Actor, new Vector2(9f, 3f), actionAdvertised: true);

        clearance.Should().NotBeNull("a twig closes this corridor");
        PathClearStep step = clearance!.Chain.Should().ContainSingle().Subject;
        step.Kind.Should().Be("twig");
        step.Decision.Permitted.Should().BeTrue("a twig is in the default allowlist");
        step.Decision.ClearerAction.Should().Be("clear_twig");
        step.Decision.RequiredTool.Should().Be("axe");
    }

    /// <summary>
    /// THE WORLD'S HALF, everything else: a boulder that blocks the same corridor is on the chain and is REFUSED, and the
    /// world's own clump count is unchanged.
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
        step.Kind.Should().Be("quarry_boulder");
        step.Decision.Permitted.Should().BeFalse("a boulder is not in any supported allowlist");
        step.Decision.Reason.Should().Be(PathClearancePolicy.OccupantNotDeclared);
        clearance.Evidence.Should().Contain($"path_clear_refusal={PathClearancePolicy.OccupantNotDeclared}");

        harness.Location.resourceClumps.Count.Should().Be(clumpsBefore, "a refusal removes nothing from the world");
        this.output.WriteLine($"clearance-world: examined 1 protected occupant [{step.Describe()}] - refused {step.Decision.Reason}");
    }
}

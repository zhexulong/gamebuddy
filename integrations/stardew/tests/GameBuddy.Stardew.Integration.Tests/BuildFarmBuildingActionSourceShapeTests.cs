using System;
using System.IO;
using FluentAssertions;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// build_farm_building contract pins, for the action whose boundary card is
/// <c>design/tasks/active/cards/card-build-farm-building-boundary.md</c>.
///
/// SEAM DECISION. The carpenter menu has FOUR branches behind
/// <c>CarpenterMenu.receiveLeftClick</c>: build (<c>:898</c> -&gt; <c>setUpForBuildingPlacement</c>
/// -&gt; the second click's <c>tryToBuild</c> at <c>:1083</c>), demolish (<c>:858</c>), move
/// (<c>:865</c>) and paint (<c>:872</c>). Only the BUILD branch is this action's subject; the
/// other three change different world state with different preconditions and are deferred. The
/// settlement the build branch reaches is the public
/// <c>GameLocation.buildStructure(string, Vector2, Farmer, out Building, bool)</c>
/// (GameLocation.cs:16926, delegating to the data overload at :16800 which does
/// <c>buildings.Add(building)</c> and fires <c>SendBuildingConstructedEvent</c>).
///
/// WHAT THIS FILE PINS, and why these are the assertions worth having: the seam call, the
/// ABSENCE of every menu-driving or input path, the one-execution-body shape, the reach rule, the
/// argument quadruple, the single admission, the cost debit (which the seam does NOT perform), and
/// the honest terminal when the world does not change. The native construction itself and the
/// stale-target negative belong to the native-local fixture gate.
/// </summary>
[Trait("kind", "source-shape")]
public sealed class BuildFarmBuildingActionSourceShapeTests
{
    private const string HandlerFile = "farmhandexecutioncontroller.buildfarmbuildingactions.cs";

    private static readonly string[] BuildFarmBuildingReasonCodes =
    {
        "farm_building_built",
        "build_farm_building_postcondition_unavailable",
        "build_farm_building_unknown_type",
        "build_farm_building_upgrade_only",
        "build_farm_building_not_buildable_here",
        "build_farm_building_site_blocked",
        "build_farm_building_target_changed",
        "build_farm_building_insufficient_funds",
        "build_farm_building_insufficient_materials",
        "build_farm_building_out_of_range",
        "build_farm_building_placement_refused",
        "build_farm_building_native_exception",
    };

    [Fact]
    public void Handler_BuildsThroughThePublicNativeSeam_AndNeverDrivesTheMenu()
    {
        string source = ReadHandlerSource();
        string code = StripLineComments(source);
        string executed = MethodBody(source, "private LocalExecutionReceipt ExecuteBuildFarmBuilding(");

        foreach (string reasonCode in BuildFarmBuildingReasonCodes)
            code.Should().Contain($"\"{reasonCode}\"", $"the action must be able to report {reasonCode}");

        // The seam is the public UI-free settlement, called on the game thread with the building
        // data's own MagicalConstruction flag (the value the menu passes at CarpenterMenu.cs:1087).
        executed.Should().Contain("location.buildStructure(buildingType, new Vector2(x, y), Game1.player, out constructed, data.MagicalConstruction)");

        // NEGATIVE: none of the menu path, the input path or the other three branches may appear
        // in CODE (the header names what it does not call, so scanning the raw file would flag prose).
        code.Should().NotContain("CarpenterMenu");
        code.Should().NotContain("receiveLeftClick");
        code.Should().NotContain("setUpForBuildingPlacement");
        code.Should().NotContain("tryToBuild");
        code.Should().NotContain("okButton");
        code.Should().NotContain("demolishButton");
        code.Should().NotContain("moveButton");
        code.Should().NotContain("paintButton");
        code.Should().NotContain("globalFadeToBlack");
        code.Should().NotContain("exitThisMenu");
        code.Should().NotContain("ConsumeResources");
        code.Should().NotContain("createQuestionDialogue");
    }

    [Fact]
    public void Handler_HasOneExecutionBody_ReachedFromBothPaths_AndAdmitsOnceWithTheGeneralProfile()
    {
        string source = ReadHandlerSource();
        string request = MethodBody(source, "public LocalExecutionReceipt RequestLocalBuildFarmBuilding(");

        // Design 5.2: a thin request path (admission, target, geometry, then either an approach leg
        // or the shared body) and ONE execution body, so a walk cannot run a second copy of the
        // contract. The approach leg is the family's own TryBeginToolApproach.
        request.Should().Contain("TryBeginToolApproach(");
        request.Should().Contain("this.ExecuteBuildFarmBuilding(arrivalExecutionId, arrivalRequestId");
        request.Should().Contain("return this.ExecuteBuildFarmBuilding(executionId, requestId");

        // Reach is Chebyshev-1 of the named footprint tile, the facility family's own rule.
        request.Should().Contain("IsTileWithinChebyshevRadius(Game1.player, targetX, targetY, 1)");

        // General, not Physical: the seam drives no tool lifecycle and starts no swing.
        request.Should().Contain("AdmissionActionabilityProfile.General");
        request.Should().Contain("this.AdmitLocalExecution(requestId, requestedDeadlineMs, AdmissionActionabilityProfile.General");
        request.Should().NotContain("AdmissionActionabilityProfile.Physical");

        // The seam takes no tool, no slot and no held item, so this action must not have grown any.
        string code = StripLineComments(source);
        code.Should().NotContain("args.Slot");
        code.Should().NotContain("CurrentToolIndex");
        code.Should().NotContain("beginUsing");
    }

    [Fact]
    public void Handler_ReadsThePostconditionOffTheWorld_AndIsUncertainWhenNothingChanged()
    {
        string source = ReadHandlerSource();
        string executed = MethodBody(source, "private LocalExecutionReceipt ExecuteBuildFarmBuilding(");

        // The decision is the WORLD after the call, never "we called the function": the building
        // resolved at the tile, the money, the materials and the construction days. The account is
        // rendered by the ONE helper from this body's OWN before/after readings - the body reads the
        // wallet again after the debit and hands both numbers over rather than restating either.
        executed.Should().Contain("location.getBuildingAt(new Vector2(x, y))");
        executed.Should().Contain("placed.tileX.Value == x");
        executed.Should().Contain(
            "DescribeBuildFarmBuildingAccount(moneyBefore, moneyAfter, materialsBefore, materialsAfter)",
            "the account is published from the pair the body read, not from a literal beside it");
        string account = MethodBody(source, "internal static string DescribeBuildFarmBuildingAccount(");
        account.Should().Contain("money_before=");
        account.Should().Contain("money_after=");
        account.Should().Contain("money_delta=");
        account.Should().Contain("materials_before=");
        account.Should().Contain("materials_after=");
        account.Should().Contain("materials_delta=");
        executed.Should().Contain("materials_required=");
        executed.Should().Contain("days_of_construction_left=");

        // The seam returns bool and refuses, so a false return is a REJECTED receipt; a build that
        // ran but whose fresh postcondition cannot be read is Uncertain - never a success.
        executed.Should().Contain("ExecutionState.Rejected");
        executed.Should().Contain("\"build_farm_building_placement_refused\"");
        executed.Should().Contain("ExecutionState.Uncertain");
        executed.Should().Contain("\"build_farm_building_postcondition_unavailable\"");
    }

    [Fact]
    public void Handler_DebitsTheDeclaredCostItself_BecauseTheSeamDoesNotCharge()
    {
        string source = ReadHandlerSource();
        string executed = MethodBody(source, "private LocalExecutionReceipt ExecuteBuildFarmBuilding(");

        // `buildStructure` writes the structure only; the player pays through the menu's own
        // ConsumeResources. There is no non-menu settlement for the debit, so the handler performs
        // the same two native statements against the building's OWN Data/Buildings entry.
        executed.Should().Contain("Game1.player.Money -= data.BuildCost");
        executed.Should().Contain("Game1.player.Items.ReduceId(qualifiedItemId, amount)");
        MethodBody(source, "internal static IReadOnlyList<(string QualifiedItemId, int Amount)> BuildFarmBuildingMaterials(")
            .Should().Contain("ItemRegistry.Create(material.ItemId, material.Amount)");
    }

    [Fact]
    public void Handler_RefusesBeforeTheSeam_ForEveryTargetFact()
    {
        string source = ReadHandlerSource();
        string resolve = MethodBody(source, "private static BuildFarmBuildingSiteResolution ResolveBuildFarmBuildingSite(");

        // Each refusal is decided from a LIVE read, and the stale-target case is an equality check
        // against the id discovery published rather than a re-target.
        resolve.Should().Contain("build_farm_building_unknown_type");
        resolve.Should().Contain("build_farm_building_upgrade_only");
        resolve.Should().Contain("build_farm_building_not_buildable_here");
        resolve.Should().Contain("build_farm_building_site_blocked");
        resolve.Should().Contain("build_farm_building_insufficient_funds");
        resolve.Should().Contain("build_farm_building_insufficient_materials");
        resolve.Should().Contain("IsBuildableLocation()");
        // The footprint is asked through the ONE predicate discovery, the fixture's Given and this refusal share - now
        // the blockage form of it, because a site refusal has to name the tile and the reason the engine refuses it.
        resolve.Should().Contain("FindFarmBuildingSiteBlockage(");
        resolve.Should().Contain("string.Equals(liveId, expectedTargetId, StringComparison.Ordinal)");
    }

    [Fact]
    public void Action_IsRegisteredWithTheFrozenArgumentQuadruple()
    {
        string definitions = ReadRepositoryFile(Path.Combine("integrations", "stardew", "src", "Core", "Policy", "FarmhandActionDefinitions.cs"));
        definitions.Should().Contain("\"build_farm_building\"");
        definitions.Should().Contain("\"farm_building_built\"", "the descriptor's terminal must be the code the handler mints");
        definitions.Should().Contain("GameLocation.buildStructure", "the descriptor's seam field must name the settlement");

        int at = definitions.IndexOf("\"build_farm_building\"", StringComparison.Ordinal);
        string entry = definitions[at..Math.Min(definitions.Length, at + 800)];
        entry.Should().Contain("\"buildingType\"");
        entry.Should().Contain("\"x\"");
        entry.Should().Contain("\"y\"");
        entry.Should().Contain("\"expectedTargetId\"");
        // Promoted 2026-10-13: its native-local gate passed (`farm_building_built` - money fell by exactly the
        // declared cost, the declared materials were consumed, and the tile held the commissioned type with a
        // durable id). The assertion still pins the ONE lifecycle the catalog declares.
        entry.Should().Contain("FarmhandActionLifecycle.LiveVerified", "a promoted action must declare the lifecycle its live gate earned");

        // The wire argument-name list is what the parser reads before any handler sees the request, and it is the
        // catalogue row's own list - asked through the product's own API rather than read out of the protocol's source.
        BridgeProtocol.ExecutionArgumentProperties("build_farm_building")
            .Should().Equal("buildingType", "x", "y", "expectedTargetId");

        string router = ReadRepositoryFile(Path.Combine("integrations", "stardew", "Handlers", "ResourceToolActionHandler.cs"));
        router.Should().Contain("\"build_farm_building\" => this.executions.RequestLocalBuildFarmBuilding(");
    }

    [Fact]
    public void Snapshot_PublishesTheSiteProjectionUnderItsOwnCapabilityGate()
    {
        string publication = ReadRepositoryFile(Path.Combine("integrations", "stardew", "farmhandexecutioncontroller.cs"));
        // The projection is read as the STATEMENT that declares it, not as one line of it: the site list gained an
        // `out` count for the cap it applies (2026-11-09), which wrapped the ternary. What has to hold is that the
        // list exists only for the branch that advertises the action - an agent that cannot act on a site must not be
        // shown one - so the gate, the discovery and the null branch are asserted where they are written.
        const string declaration = "IReadOnlyList<BridgeFarmBuildingTarget>? farmBuildingTargets =";
        int start = publication.IndexOf(declaration, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"the snapshot must declare the site projection: {declaration}");
        int end = publication.IndexOf(';', start);
        end.Should().BeGreaterThan(start, "the declaration must be a statement that ends");
        string projection = publication[start..end];
        projection.Should().Contain("advertisedCapabilities.Contains(\"build_farm_building\", StringComparer.Ordinal)",
            "the site list is published under the action's own capability gate");
        projection.Should().Contain("? FarmhandTargetDiscovery.DiscoverBuildFarmBuildingTargets(player",
            "and it is the same discovery the fixture's Given asks");
        projection.Should().Contain(": null", "a snapshot that does not advertise the action publishes no site at all");
    }

    [Fact]
    public void Fixture_EstablishesTheGivenThroughTheProductPredicate_AndIsWiredIn()
    {
        string fixture = ReadRepositoryFile(Path.Combine("integrations", "stardew", "ModEntry.Fixtures.BuildFarmBuilding.cs"));
        fixture.Should().Contain("ExecutionManager.TryDescribeBuildFarmBuildingSite(",
            "the fixture's Given must be asserted through the product's own admission predicate");
        // The advertisement moved to the RUNNER: the published site is a function of where the actor STANDS while
        // the fixture's warp is queued, so asserting it in the fixture raced between two correct searches. The runner
        // reads `farmBuildingTargets` from a fresh observation, which is the only honest moment to check it.
        fixture.Should().NotContain("FarmhandTargetDiscovery.DiscoverBuildFarmBuildingTargets(",
            "and through the same discovery the snapshot publishes");
        fixture.Should().Contain("ExecutionManager.FindFarmBuildingSite(", "the fixture must ask the SAME search the product advertises from");
        fixture.Should().Contain("ExecutionManager.IsFarmBuildingFootprintFree(", "and the ONE predicate, not a second copy of the rule");
        fixture.Should().NotContain("RequestLocalBuildFarmBuilding",
            "the fixture must never call the action");

        string config = ReadRepositoryFile(Path.Combine("integrations", "stardew", "ModConfig.cs"));
        config.Should().Contain("\"native_build_farm_building_v1\"");

        string dispatcher = ReadFixturePartials();
        dispatcher.Should().Contain("\"native_build_farm_building_v1\"");
        dispatcher.Should().Contain("mod.InitializeNativeLocalBuildFarmBuildingFixture(player, farm))", "the row must name this initializer");
    }

    /// <summary>Extract one member body by brace balance from its declaration.</summary>
    private static string MethodBody(string source, string declaration)
    {
        int start = source.IndexOf(declaration, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{declaration} must exist");

        int depth = 0;
        bool started = false;
        for (int index = start; index < source.Length; index++)
        {
            char character = source[index];
            if (character == '{')
            {
                depth++;
                started = true;
            }
            else if (character == '}')
            {
                depth--;
                if (started && depth == 0)
                    return source[start..(index + 1)];
            }
        }

        throw new InvalidOperationException($"unbalanced body for {declaration}");
    }

    /// <summary>Drop <c>//</c>/<c>///</c> comments so negative pins test code, not prose.</summary>
    private static string StripLineComments(string source)
    {
        var builder = new System.Text.StringBuilder(source.Length);
        foreach (string line in source.Split('\n'))
        {
            int comment = line.IndexOf("//", StringComparison.Ordinal);
            builder.AppendLine(comment >= 0 ? line[..comment] : line);
        }
        return builder.ToString();
    }

    private static string ReadHandlerSource() =>
        ReadRepositoryFile(Path.Combine("integrations", "stardew", HandlerFile));

    /// <summary>Tests run from the project or its bin output; walk up to the repository root.</summary>
/// <summary>
    /// Every fixture partial concatenated. The scenario initializers moved out of `ModEntry.Fixtures.cs` into
    /// `ModEntry.Fixtures.ScenarioInitializers.cs` (one method per scenario, dispatched from a table), so a pin that read
    /// the single file would now fail on a fact that still holds. The set comes from the directory, so the next split
    /// cannot leave this reading a file that no longer contains the fixture.
    /// </summary>
    private static string ReadFixturePartials()
    {
        string directory = Path.GetDirectoryName(RepositoryPath(Path.Combine("integrations", "stardew", "ModEntry.Fixtures.cs")))!;
        string[] partialPaths = Directory.GetFiles(directory, "ModEntry.Fixtures*.cs").OrderBy(path => path, StringComparer.Ordinal).ToArray();
        partialPaths.Should().NotBeEmpty("the fixture partials are where every scenario initializer lives");
        return string.Join("\n", partialPaths.Select(File.ReadAllText));
    }

    private static string RepositoryPath(string relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++, directory = directory.Parent)
            {
                string candidate = Path.Combine(directory.FullName, relative);
                if (File.Exists(candidate))
                    return candidate;
            }
        }

        throw new FileNotFoundException($"repository path not found: {relative}");
    }

    private static string ReadRepositoryFile(string relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++, directory = directory.Parent)
            {
                string candidate = Path.Combine(directory.FullName, relative);
                if (File.Exists(candidate))
                    return File.ReadAllText(candidate);
            }
        }

        throw new FileNotFoundException($"repository path not found: {relative}");
    }
}

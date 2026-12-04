using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Handlers;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The FELLED PHASE of the one tree row, as one action's second terminal.
///
/// Target-entity orthogonality (2026-09-23 decision): this phase listens ONLY
/// to a TerrainFeature Tree with stump.Value == true; ResourceClump stumps
/// (600/602) stay exclusively with `break_resource_clump`. Any Axe upgrade is
/// accepted (no tool_level_insufficient reject); success is the stump gone
/// after the native swings.
///
/// The phase used to be its own `actionId` (`chop_tree`). It is now `chop_tree`'s own
/// second dispatch: `treeChopSourceTargets` publishes a felled Tree as the same row with
/// `stump` set, so the caller reads the phase off the row instead of choosing a name.
///
/// Structural assertions run without a Game1 harness (world-not-ready path);
/// full native behavior belongs to the native-local fixture lane per
/// fixtures/stardew/RUNBOOK.md.
/// </summary>
public sealed class StumpActionTests
{
    private const string TreeAction = "chop_tree";

    [Fact]
    public void Catalog_ChopTree_DeclaresBothPhasesOfTheOneTreeRow()
    {
        FarmhandActionRegistration? reg = FarmhandActionCatalog.Registrations
            .FirstOrDefault(r => r.ActionId == TreeAction);

        reg.Should().NotBeNull();
        reg!.FamilyId.Should().Be("resource_gathering");
        reg.Kind.Should().Be(FarmhandOperationKind.Execution);
        reg.HandlerGroup.Should().Be(FarmhandActionHandlerGroup.ResourceTools);
        reg.Descriptor.Should().NotBeNull();
        reg.Descriptor!.Arguments.Select(a => a.Name)
            .Should().BeEquivalentTo(new[] { "x", "y", "slot", "expectedTargetId" });
        reg.Descriptor.Effect.Should().Be("write");
        reg.Descriptor.TargetFamily.Should().Be("treeChopSourceTargets");
        reg.Descriptor.Clears!.Occupants.Should().BeEquivalentTo(
            new[] { TileOccupantKind.Tree, TileOccupantKind.TreeStump },
            "a felled trunk and the stump it leaves are two phases of ONE published row");
    }

    [Fact]
    public void Catalog_NoActionIdIsRegisteredForTheStumpAlone()
    {
        FarmhandActionCatalog.Registrations
            .Where(registration => registration.Descriptor?.Clears?.Occupants.Contains(TileOccupantKind.TreeStump, StringComparer.Ordinal) == true)
            .Select(registration => registration.ActionId)
            .Should().Equal(
                new[] { TreeAction },
                "one published row with two phases is one id, so a second registration clearing only the stump is the split back");
    }

    [Fact]
    public void Router_ChopTree_WhenWorldNotReady_Rejects()
    {
        var publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal) { TreeAction });
        var executions = new ExecutionManager(new DummyMonitor(), () => publication);
        var handler = new ResourceToolActionHandler(executions);

        var request = new BridgeExecutionRequest(
            "req_stump_1", "idemp_stump_1", TreeAction,
            new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "stump_target_1" },
            1, 5000);
        var receipt = handler.Execute(request, executions);

        receipt.Should().NotBeNull();
        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("world_not_ready");
    }
}

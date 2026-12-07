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
/// The tree row's PHASES, as one action's three terminals: a standing trunk felled, the felled stump cleared, and the
/// growing sapling before it cleared.
///
/// Target-entity orthogonality (2026-09-23 decision): this row listens ONLY
/// to a TerrainFeature Tree (`stump` and `growthStage` say which phase); ResourceClump stumps
/// (600/602) stay exclusively with `break_resource_clump`. Any Axe upgrade is
/// accepted (no tool_level_insufficient reject); success is the stump gone
/// after the native swings.
///
/// The stump and the sapling each used to be their own `actionId` (`chop_stump`, `clear_tree_sapling`). They are now
/// `chop_tree`'s own dispatch: `treeChopSourceTargets` publishes all three phases as the same row, so the caller reads
/// the phase off the row instead of choosing a name.
///
/// Structural assertions run without a Game1 harness (world-not-ready path);
/// full native behavior belongs to the native-local fixture lane per
/// fixtures/stardew/RUNBOOK.md.
/// </summary>
public sealed class StumpActionTests
{
    private const string TreeAction = "chop_tree";

    [Fact]
    public void Catalog_ChopTree_DeclaresEveryPhaseOfTheOneTreeRow()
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
            new[] { TileOccupantKind.Tree, TileOccupantKind.TreeStump, TileOccupantKind.TreeSapling },
            "a standing trunk, the felled stump it leaves and the growing sapling before it are three phases of ONE "
            + "published row, and the row's own `stump` and `growthStage` say which one stands there");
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

        var request = WireExecutionRequest.From(
            "req_stump_1",
            TreeAction,
            new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "stump_target_1" },
            idempotencyKey: "idemp_stump_1",
            deadlineMs: 5000);
        var receipt = handler.Execute(request, executions);

        receipt.Should().NotBeNull();
        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("world_not_ready");
    }
}

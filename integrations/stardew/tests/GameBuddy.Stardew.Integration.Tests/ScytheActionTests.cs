using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Handlers;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Lane C.3: cut_weeds / harvest_crop contract pins.
///
/// Both take the scythe their own `tool:scythe` claim declares and restore the
/// actor's selection. cut_weeds targets Weed objects only (Object.performToolAction weeds
/// branch); stones/twigs/debris clumps stay in their own actions. `harvest_crop` is ONE
/// id whose scythe half targets ready Scythe-method crops and dead crops
/// (HoeDirt.performToolAction scythe branch) and never uses the Golden Scythe grab
/// override - its hand half is the ordinary Grab-method crop.
///
/// Structural assertions run without a Game1 harness (world-not-ready path);
/// full native cutting/harvesting belongs to the native-local fixture lane per
/// fixtures/stardew/RUNBOOK.md.
/// </summary>
public sealed class ScytheActionTests
{
    [Fact]
    public void Catalog_CutWeeds_RegisteredAsLiveVerifiedResourceToolsWithSlotTarget()
    {
        FarmhandActionRegistration? reg = FarmhandActionCatalog.Registrations
            .FirstOrDefault(r => r.ActionId == "cut_weeds");

        reg.Should().NotBeNull();
        reg!.FamilyId.Should().Be("resource_gathering");
        reg.Lifecycle.Should().Be(FarmhandActionLifecycle.LiveVerified);
        reg.Kind.Should().Be(FarmhandOperationKind.Execution);
        reg.HandlerGroup.Should().Be(FarmhandActionHandlerGroup.ResourceTools);
        reg.Descriptor.Should().NotBeNull();
        reg.Descriptor!.Arguments.Select(a => a.Name)
            .Should().BeEquivalentTo(new[] { "x", "y", "slot", "expectedTargetId" });
    }

    [Fact]
    public void Catalog_HarvestCrop_IsOneFarmingEntryWhoseScytheHalfClaimsItsTool()
    {
        FarmhandActionRegistration? reg = FarmhandActionCatalog.Registrations
            .FirstOrDefault(r => r.ActionId == "harvest_crop");

        reg.Should().NotBeNull();
        reg!.FamilyId.Should().Be("farming_crops");
        reg.Lifecycle.Should().BeOneOf(FarmhandActionLifecycle.Published, FarmhandActionLifecycle.LiveVerified);
        reg.Kind.Should().Be(FarmhandOperationKind.Execution);
        reg.HandlerGroup.Should().Be(FarmhandActionHandlerGroup.Farming);
        reg.Descriptor.Should().NotBeNull();
        // NO `slot`: the scythe comes from the row's own claim, exactly as `water_crop` takes its can. The tile is the
        // address, so `expectedTargetId` is the body's, and the item is the body's too - a scythe-method crop's produce
        // lands on the ground and a dead crop yields nothing.
        reg.Descriptor!.Arguments.Select(a => a.Name)
            .Should().BeEquivalentTo(new[] { "x", "y", "expectedQualifiedItemId", "expectedTargetId" });
        reg.Descriptor.Arguments.Should().OnlyContain(argument =>
            argument.Name == "x" || argument.Name == "y" || argument.ResolvedAtExecution);
        FarmhandActionCatalog.Registrations.Should().NotContain(
            candidate => candidate.ActionId == "scythe_crop",
            "the scythe's crop act is one intent, so it is one id");
    }

    [Fact]
    public void Router_CutWeeds_WhenWorldNotReady_Rejects()
    {
        var publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal) { "cut_weeds" });
        var executions = new ExecutionManager(new DummyMonitor(), () => publication);
        var handler = new ResourceToolActionHandler(executions);

        var request = WireExecutionRequest.From(
            "req_weeds_1",
            "cut_weeds",
            new BridgeExecutionArgs { X = 5, Y = 5, Slot = 0, ExpectedTargetId = "weed_target_1" },
            idempotencyKey: "idemp_weeds_1",
            deadlineMs: 5000);
        var receipt = handler.Execute(request, executions);

        receipt.Should().NotBeNull();
        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("world_not_ready");
    }

    [Fact]
    public void Router_HarvestCropScytheHalf_WhenWorldNotReady_Rejects()
    {
        var publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal) { "harvest_crop" });
        var executions = new ExecutionManager(new DummyMonitor(), () => publication);
        var handler = new FarmingActionHandler(executions);

        var request = WireExecutionRequest.From(
            "req_scythe_1",
            "harvest_crop",
            new BridgeExecutionArgs { X = 5, Y = 5, ExpectedTargetId = "scythe_target_1" },
            idempotencyKey: "idemp_scythe_1",
            deadlineMs: 5000);
        var receipt = handler.Execute(request, executions);

        receipt.Should().NotBeNull();
        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("world_not_ready");
    }
}
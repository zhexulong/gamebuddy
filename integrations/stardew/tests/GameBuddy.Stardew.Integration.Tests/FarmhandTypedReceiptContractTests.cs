using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Handlers;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

public sealed class FarmhandTypedReceiptContractTests
{
    [Fact]
    public void LocalPipeBridge_CompletionsTrackActualGenerationBoundDelivery()
    {
        FarmhandLocalPipeBridgeDeliveryTests.Run();
    }

    [Fact]
    public void RegisteredMachineInspect_ProducesExactWorldNotReadyReceipt()
    {
        FarmhandCapabilityPublication publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal) { "machine_inspect" });
        var executions = new ExecutionManager(new DummyMonitor(), () => publication);
        FarmhandActionRegistration registration = FarmhandActionCatalog.Registrations.Single(candidate => candidate.ActionId == "machine_inspect");
        var router = new FarmhandActionRouter();
        router.Register(registration, new MachineAndAnimalActionHandler(executions));

        bool routed = router.TryRoute(
            WireExecutionRequest.From(
                "typed_request_router",
                "machine_inspect",
                new BridgeExecutionArgs { X = 1, Y = 1, ExpectedTargetId = "machine_target_contract" },
                idempotencyKey: "typed_idempotency_router",
                expectedRevision: 0),
            executions,
            out LocalExecutionReceipt receipt,
            out string reasonCode);

        routed.Should().BeTrue();
        reasonCode.Should().Be("accepted");
        receipt.RequestId.Should().Be("typed_request_router");
        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be("world_not_ready");
        receipt.Revision.Should().Be(1);

    }
}

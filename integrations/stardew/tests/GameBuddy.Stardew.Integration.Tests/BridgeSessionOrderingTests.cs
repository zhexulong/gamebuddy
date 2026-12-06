using FluentAssertions;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Pins the monotonic ordering floors enforced inside <see cref="BridgeSession"/> across non-status commands and
/// incoming companion-status frames.
/// </summary>
public sealed class BridgeSessionOrderingTests
{
    private static readonly BridgeScope Scope = new("stardew", "save_01", "world_01", "player_01", "companion_01");
    private const string Token = "ordering_token_0123456789abcdef";

    [Fact]
    public void TryCancel_RejectsLowerCancelEpochAsStaleCancelAndAcceptsMonotonicIncrease()
    {
        (BridgeSession session, ExecutionManager executions) = CreateAuthenticatedSession();
        ((IExecutionLedger)executions).BindAction("req_cancel_1", "move_to_tile");
        ((IExecutionLedger)executions).RememberTerminal("req_cancel_1", "exec_cancel_1", ExecutionState.Cancelled, "player_requested_stop", null);

        BridgeEnvelope<BridgeCancelRequest> epochTwo = Envelope(
            "cancel_msg_2",
            "cancel_request",
            new BridgeCancelRequest("req_cancel_1", "exec_cancel_1", "cancel_1", CancelEpoch: 2, "player_requested_stop"));
        session.TryCancel(1, epochTwo, out BridgeEnvelope<BridgeReceipt>? firstReceipt, out string firstReason)
            .Should().BeTrue(firstReason);
        firstReceipt.Should().NotBeNull();

        BridgeEnvelope<BridgeCancelRequest> staleEpochOne = Envelope(
            "cancel_msg_1",
            "cancel_request",
            new BridgeCancelRequest("req_cancel_1", "exec_cancel_1", "cancel_1", CancelEpoch: 1, "player_requested_stop"));
        session.TryCancel(1, staleEpochOne, out BridgeEnvelope<BridgeReceipt>? staleReceipt, out string staleReason)
            .Should().BeFalse();
        staleReceipt.Should().BeNull();
        staleReason.Should().Be("stale_cancel");

        BridgeEnvelope<BridgeCancelRequest> epochThree = Envelope(
            "cancel_msg_3",
            "cancel_request",
            new BridgeCancelRequest("req_cancel_1", "exec_cancel_1", "cancel_1", CancelEpoch: 3, "player_requested_stop"));
        session.TryCancel(1, epochThree, out BridgeEnvelope<BridgeReceipt>? thirdReceipt, out string thirdReason)
            .Should().BeTrue(thirdReason);
        thirdReceipt.Should().NotBeNull();
    }

    [Fact]
    public void TryPresentCompanionStatus_RejectsOutOfOrderSequenceAndAcceptsAdvancingSequence()
    {
        (BridgeSession session, _) = CreateAuthenticatedSession();
        var delivered = new List<long>();

        BridgeEnvelope<BridgeCompanionStatusRequest> second = Envelope(
            "status_msg_2",
            "companion_status_request",
            new BridgeCompanionStatusRequest("status_2", Sequence: 2, CompanionStatusProtocol.Idle, string.Empty, CompanionStatusProtocol.DefaultStateLifetimeMs));
        session.TryPresentCompanionStatus(1, second, (request, _) => { delivered.Add(request.Sequence); return true; }, out string firstReason)
            .Should().BeTrue(firstReason);

        BridgeEnvelope<BridgeCompanionStatusRequest> outOfOrder = Envelope(
            "status_msg_1",
            "companion_status_request",
            new BridgeCompanionStatusRequest("status_1", Sequence: 1, CompanionStatusProtocol.Thinking, string.Empty, CompanionStatusProtocol.DefaultStateLifetimeMs));
        session.TryPresentCompanionStatus(1, outOfOrder, (request, _) => { delivered.Add(request.Sequence); return true; }, out string staleReason)
            .Should().BeFalse();
        staleReason.Should().Be("companion_status_out_of_order");

        BridgeEnvelope<BridgeCompanionStatusRequest> third = Envelope(
            "status_msg_3",
            "companion_status_request",
            new BridgeCompanionStatusRequest("status_3", Sequence: 3, CompanionStatusProtocol.Acting, string.Empty, CompanionStatusProtocol.DefaultStateLifetimeMs));
        session.TryPresentCompanionStatus(1, third, (request, _) => { delivered.Add(request.Sequence); return true; }, out string nextReason)
            .Should().BeTrue(nextReason);

        delivered.Should().Equal(2, 3);
    }

    private static (BridgeSession Session, ExecutionManager Executions) CreateAuthenticatedSession()
    {
        FarmhandCapabilityPublication publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal)
        {
            "move_to_tile",
        });
        var executions = new ExecutionManager(new DummyMonitor(), () => publication);
        var session = new BridgeSession(
            executions,
            new FarmhandActionRouter(),
            Scope,
            Token,
            () => publication,
            () => "en-US");
        BridgeEnvelope<BridgeHello> hello = Envelope("hello_ordering_01", "hello", new BridgeHello(Token));
        session.TryAuthenticate(1, hello, out _, out string reasonCode).Should().BeTrue(reasonCode);
        return (session, executions);
    }

    private static BridgeEnvelope<TPayload> Envelope<TPayload>(string messageId, string type, TPayload payload) =>
        new(
            BridgeProtocol.Version,
            messageId,
            messageId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            Scope,
            type,
            payload);
}

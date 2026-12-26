using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Coverage of the stored-receipt to wire-receipt projection.
///
/// The projection names every wire field by hand, so a field added to the ledger
/// model stays unpublished until it is named there too. Two fields have already been
/// lost this way: the scene ground summary and the native notices. These cases pin
/// the carried fields directly against the projection, so an omission fails here
/// instead of silently dropping a fact the Agent was supposed to receive.
/// </summary>
public sealed class BridgeReceiptProjectionTests
{
    private const string ExecutionId = "exec_01";
    private const string RequestId = "req_01";
    private const string ActionId = "plant_seed";

    /// <summary>A structurally valid observation id: "so1_" plus 22 wire characters.</summary>
    private const string ObservationId = "so1_0123456789abcdefghijkl";

    [Fact]
    public void TryProjectReceipt_CarriesNativeNoticesToTheWire()
    {
        string[] notices = { "Out of season.", "Inventory Full" };
        LocalExecutionReceipt receipt = Receipt() with { NativeNotices = notices };

        BridgeSession.TryProjectReceipt(receipt, ActionId, Programme(), out BridgeReceipt bridge).Should().BeTrue();

        bridge.NativeNotices.Should().Equal(notices);
    }

    /// <summary>
    /// THE PROVENANCE IS A REQUIRED ARGUMENT, so this projection cannot publish a receipt without one - and the value it
    /// publishes is the one it was handed, never one it derived. That is the whole contract: the journal says which
    /// programme an execution belongs to, and this layer's only job is to carry it.
    /// </summary>
    [Fact]
    public void TryProjectReceipt_CarriesTheProvenanceTheJournalStated()
    {
        BridgeSession.TryProjectReceipt(Receipt(), ActionId, Programme(), out BridgeReceipt bridge).Should().BeTrue();

        bridge.Origin.Kind.Should().Be("programme");
        bridge.Origin.ProgramId.Should().Be("plan_01");
        bridge.Origin.NodeId.Should().Be("n01");
    }

    /// <summary>
    /// A PROGRAMME NODE'S TERMINAL IS NOT PUBLISHED TWICE.
    ///
    /// <para>
    /// The programme reports its own node outcomes through `program_status` / `program_settled`, and the receipt used to be
    /// broadcast as well, so the Host kept `alreadyAnsweredReceipt` whose only job was to drop the second copy. The decision
    /// lives here rather than inside the publisher so it can be pinned without a live pipe.
    /// </para>
    /// <para>
    /// A PROGRESS STATE IS NOT A TERMINAL: `accepted` and `running` are still published, because at that moment the programme
    /// has not settled and the reader has nothing else to look at.
    /// </para>
    /// </summary>
    [Fact]
    public void AProgrammeNodesTerminalIsAlreadyOnTheWireAndIsNotPublishedTwice()
    {
        BridgeSession.ReceiptIsAnsweredByProgrammeStatus(Receipt(), Programme()).Should().BeTrue();
        BridgeSession
            .ReceiptIsAnsweredByProgrammeStatus(Receipt() with { State = ExecutionState.Accepted }, Programme())
            .Should()
            .BeFalse("a progress state is not the terminal the programme settles with");
        BridgeSession
            .ReceiptIsAnsweredByProgrammeStatus(Receipt(), new BridgeExecutionOrigin("standalone"))
            .Should()
            .BeFalse("nothing else carries a standalone execution's outcome, so its receipt must be sent");
    }

    [Fact]
    public void InvalidatedProgrammeReceiptIsNotAnsweredByProgrammeStatus()
    {
        // The Host's `alreadyAnsweredReceipt` returns false for `invalidated` so the interruption wake/freeze path fires.
        // A programme node's invalidated receipt therefore must not be suppressed at the producer either.
        BridgeSession
            .ReceiptIsAnsweredByProgrammeStatus(Receipt() with { State = ExecutionState.Invalidated }, Programme())
            .Should()
            .BeFalse("an invalidated programme receipt is the interruption news the Host must receive");
    }

    /// <summary>
    /// FULL `ExecutionState` PARITY WITH THE HOST'S `alreadyAnsweredReceipt`.
    ///
    /// <para>
    /// The Mod suppresses a programme node's receipt only when the Host's `alreadyAnsweredReceipt` would drop it as
    /// already answered by `program_status` / `program_settled`: every terminal state except `invalidated` (which the Host
    /// deliberately lets through so the interruption wake and materialization freeze fire). Progress states are not
    /// terminal, so they keep travelling; a standalone execution's receipt always travels because nothing else states it.
    /// </para>
    /// </summary>
    [Fact]
    public void ReceiptSuppressionMatchesAlreadyAnsweredReceiptForEveryExecutionState()
    {
        HashSet<ExecutionState> hostSuppresses = new()
        {
            ExecutionState.Blocked,
            ExecutionState.Succeeded,
            ExecutionState.PartiallySucceeded,
            ExecutionState.Failed,
            ExecutionState.Cancelled,
            ExecutionState.Rejected,
            ExecutionState.Expired,
            ExecutionState.Uncertain,
        };
        ExecutionState[] allStates = Enum.GetValues<ExecutionState>();
        allStates.Should().Contain(hostSuppresses);
        allStates.Should().Contain(ExecutionState.Invalidated);
        foreach (ExecutionState state in allStates)
        {
            LocalExecutionReceipt receipt = Receipt() with { State = state };
            BridgeSession
                .ReceiptIsAnsweredByProgrammeStatus(receipt, Programme())
                .Should()
                .Be(
                    hostSuppresses.Contains(state),
                    $"programme suppression for {state} must match Host alreadyAnsweredReceipt");
            BridgeSession
                .ReceiptIsAnsweredByProgrammeStatus(receipt, new BridgeExecutionOrigin("standalone"))
                .Should()
                .BeFalse($"standalone {state} has no programme status channel");
        }
    }

    [Fact]
    public void TryProjectReceipt_RefusesAReceiptWithNoProvenanceAtAll()
    {
        // A null is not "no programme": `standalone` is. Refusing it here is what keeps the wire's union total, so a
        // reader downstream never has to decide what an absent origin meant.
        BridgeSession.TryProjectReceipt(Receipt(), ActionId, null!, out _).Should().BeFalse();
    }

    [Fact]
    public void TryProjectReceipt_LeavesNativeNoticesNullWhenThereWereNone()
    {
        // A dispatch that produced no notice must stay absent rather than become an
        // empty list: publishing an empty array would read as a claim that the game
        // said nothing, when the truth is only that nothing was captured.
        BridgeSession.TryProjectReceipt(Receipt(), ActionId, Programme(), out BridgeReceipt bridge).Should().BeTrue();

        bridge.NativeNotices.Should().BeNull();
    }

    [Fact]
    public void TryProjectReceipt_CarriesEveryOptionalFieldTheWireModels()
    {
        var observation = new BridgeLocalObservation("Farm", 1, 2, 0, "0600", false, 7);
        var scene = new ObserveSceneResultPayload(
            ObservationId,
            "Farm",
            "Farm",
            System.Array.Empty<ObserveSceneAffordancePayload>(),
            "Farm",
            false,
            null);
        LocalExecutionReceipt receipt = Receipt() with
        {
            Evidence = "target=seed;slot=0",
            Observation = observation,
            PiggybackedScene = scene,
            NativeNotices = new[] { "Out of season." },
        };

        BridgeSession.TryProjectReceipt(receipt, ActionId, Programme(), out BridgeReceipt bridge).Should().BeTrue();

        bridge.Evidence.Should().NotBeNull();
        bridge.Evidence!["detail"].Should().Be("target=seed;slot=0");
        bridge.Observation.Should().Be(observation);
        bridge.PiggybackedScene.Should().Be(scene);
        bridge.NativeNotices.Should().Equal("Out of season.");
    }

    [Fact]
    public void TryProjectReceipt_RefusesAnIdentityThatCannotGoOnTheWire()
    {
        // The wire identity charset is the contract; a receipt whose action lineage
        // cannot be represented must fail closed rather than publish a broken id.
        BridgeSession.TryProjectReceipt(Receipt(), "not a valid id!", Programme(), out _).Should().BeFalse();
    }

    private static BridgeExecutionOrigin Programme() => new("programme", "plan_01", "n01");

    private static LocalExecutionReceipt Receipt() =>
        new(ExecutionId, RequestId, ExecutionState.Succeeded, "seed_planted", 12, null, ActionId);
}

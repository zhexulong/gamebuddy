using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The gift proposal's sender can make exactly three observations, and each has to answer differently.
///
/// <para>
/// This is the falsifier for `gift-gate-131630`, where the sender's team entry was already gone and the receipt still said
/// `result=pending` - a word about a proposal that no longer existed. The state that matters most is the one this code
/// cannot prevent: the recipient decides and the engine removes the entry before the sender can read which way.
/// </para>
/// </summary>
public sealed class GiftProposalSettlementTests
{
    [Fact]
    public void AProposalThatIsGoneIsNeverReportedAsPending()
    {
        GiftProposalSettlement.Verdict? verdict = GiftProposalSettlement.Decide(
            proposalPresent: false,
            accepted: false,
            rejected: false,
            deadlinePassed: false);

        Assert.NotNull(verdict);
        Assert.Equal(ExecutionState.Uncertain, verdict.State);
        Assert.Equal("gift_proposal_gone", verdict.ReasonCode);
        Assert.Equal("gone", verdict.Result);
        Assert.NotEqual("pending", verdict.Result);
    }

    [Fact]
    public void AGoneProposalSettlesEvenBeforeTheDeadlineBecauseNothingIsLeftToWaitFor()
    {
        Assert.NotNull(GiftProposalSettlement.Decide(false, false, false, false));
    }

    [Fact]
    public void AnUndecidedProposalBeforeItsDeadlineIsNotAVerdictYet()
    {
        Assert.Null(GiftProposalSettlement.Decide(true, false, false, false));
    }

    [Fact]
    public void AnUndecidedProposalPastItsDeadlineIsUnansweredAndStillPending()
    {
        GiftProposalSettlement.Verdict? verdict = GiftProposalSettlement.Decide(true, false, false, true);

        Assert.NotNull(verdict);
        Assert.Equal(ExecutionState.Uncertain, verdict.State);
        Assert.Equal("gift_unanswered", verdict.ReasonCode);
        Assert.Equal("pending", verdict.Result);
    }

    [Fact]
    public void AnAcceptedProposalSucceeds()
    {
        GiftProposalSettlement.Verdict? verdict = GiftProposalSettlement.Decide(true, true, false, false);

        Assert.NotNull(verdict);
        Assert.Equal(ExecutionState.Succeeded, verdict.State);
        Assert.Equal("gift_accepted", verdict.ReasonCode);
        Assert.Equal("accepted", verdict.Result);
    }

    [Fact]
    public void ARejectedProposalFails()
    {
        GiftProposalSettlement.Verdict? verdict = GiftProposalSettlement.Decide(true, false, true, false);

        Assert.NotNull(verdict);
        Assert.Equal(ExecutionState.Failed, verdict.State);
        Assert.Equal("gift_declined", verdict.ReasonCode);
        Assert.Equal("rejected", verdict.Result);
    }

    [Fact]
    public void EveryTerminalNameSaysWhatWasObservedRatherThanWhatWasHoped()
    {
        string[] names =
        {
            GiftProposalSettlement.Decide(false, false, false, false)!.Result,
            GiftProposalSettlement.Decide(true, true, false, false)!.Result,
            GiftProposalSettlement.Decide(true, false, true, false)!.Result,
            GiftProposalSettlement.Decide(true, false, false, true)!.Result,
        };

        Assert.Equal(new[] { "gone", "accepted", "rejected", "pending" }, names);
        Assert.Equal(names.Length, System.Linq.Enumerable.Distinct(names).Count());
    }
}

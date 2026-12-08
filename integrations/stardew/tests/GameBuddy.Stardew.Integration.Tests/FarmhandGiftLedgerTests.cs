using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE GIFT LEDGER IS BOUNDED AND IT ONLY HOLDS DECISIONS. Both rules exist because of measured shapes elsewhere in this Mod: an
/// unbounded append (the live-run staging trees) filled a disk, and a record written at offer time would have told her a gift arrived
/// while the other player was still deciding (the proposal is the answer, `FarmerTeam.cs:1405-1420`).
/// </summary>
public sealed class FarmhandGiftLedgerTests
{
    private static FarmhandGiftLedger Ledger() => new();

    [Fact]
    public void APendingProposalIsNotAnEntry()
    {
        FarmhandGiftLedger ledger = Ledger();

        ledger.TryRecord("p1", "to", "4242", "Amy", "(O)200", "pending", 1000L).Should().BeFalse(
            "nothing has happened yet: the recipient has not answered");
        ledger.TryRecord("p1", "to", "4242", "Amy", "(O)200", "accepted", 2000L).Should().BeTrue(
            "the same proposal becomes an entry the moment a result settles");
        ledger.Recent.Should().HaveCount(1);
        ledger.Recent[0].Result.Should().Be("accepted");
    }

    [Fact]
    public void OneDecisionIsOneEntryHoweverOftenItIsReadBack()
    {
        FarmhandGiftLedger ledger = Ledger();

        ledger.TryRecord("p1", "to", "4242", "Amy", "(O)200", "accepted", 2000L).Should().BeTrue();
        ledger.TryRecord("p1", "to", "4242", "Amy", "(O)200", "accepted", 2100L).Should().BeFalse(
            "a frame loop re-reading the same proposal must not append the same exchange twice");
        ledger.Recent.Should().HaveCount(1);
    }

    [Fact]
    public void TheLedgerKeepsTheMostRecentExchangesAndDropsTheOldest()
    {
        FarmhandGiftLedger ledger = Ledger();

        for (int index = 0; index < FarmhandGiftLedger.MaximumEntries + 3; index++)
            ledger.TryRecord($"p{index}", "to", "4242", "Amy", "(O)200", "accepted", 1000L + index).Should().BeTrue();

        ledger.Recent.Should().HaveCount(
            FarmhandGiftLedger.MaximumEntries,
            "everything appended during a run needs a drain, and a settled exchange is the drain unit");
        ledger.Recent[0].ProposalId.Should().Be("p3", "the three oldest exchanges are the ones that left");
        ledger.Recent[^1].ProposalId.Should().Be($"p{FarmhandGiftLedger.MaximumEntries + 2}");
    }

    [Fact]
    public void TheWorldStateLineStatesTheExchangeAndStops()
    {
        FarmhandGiftLedger empty = Ledger();
        empty.Describe().Should().BeEmpty("a companion with no exchanges says nothing about them");

        empty.TryRecord("p1", "to", "4242", "Amy", "(O)200", "accepted", 2000L);
        empty.TryRecord("p2", "from", "4242", "Amy", "(O)90", "accepted", 3000L);

        string line = empty.Describe();
        line.Should().Contain("gave (O)200 to Amy (accepted)");
        line.Should().Contain("received (O)90 from Amy (accepted)");
        line.Should().NotContain("should", "the world states what happened; what to do about it is the prompt's business");
    }
}

using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The companion drawer's two pure halves: what it remembers, and what it refuses to forget.
///
/// <para>
/// WHY DRAFT PRESERVATION IS THE ASSERTION THAT MATTERS. The native chat box clears its line the moment Enter is pressed,
/// whatever happens next, so a player who typed a paragraph before her companion joined the farm had to type it again from
/// memory. The drawer's promise is the opposite one, and it has to hold on every failure shape - a refusal, a close, an
/// emergency shutdown - not only on the happy path.
/// </para>
/// </summary>
public sealed class CompanionDrawerTests
{
    private const long T0 = 1_000;

    [Fact]
    public void TheConversationKeepsOnlyTheTwoSpeakersItIsFor()
    {
        CompanionConversationLog log = new();
        log.Append(CompanionSpeaker.Player, "meet me at the cabin", T0).Should().BeTrue();
        log.Append(CompanionSpeaker.Companion, "on my way.", T0 + 1).Should().BeTrue();
        log.Append(CompanionSpeaker.Companion, "   ", T0 + 2).Should().BeFalse();

        log.Count.Should().Be(2, "a blank line is not something anyone said");
        log.Recent(10).Should().HaveCount(2);
        log.Recent(10)[0].Speaker.Should().Be(CompanionSpeaker.Player);
    }

    [Fact]
    public void ARepeatedLineByTheSameSpeakerIsTheSameInstantSeenTwice()
    {
        CompanionConversationLog log = new();
        log.Append(CompanionSpeaker.Player, "hello", T0).Should().BeTrue();
        log.Append(CompanionSpeaker.Player, "hello", T0 + 5).Should().BeFalse();
        log.Append(CompanionSpeaker.Companion, "hello", T0 + 6).Should().BeTrue(
            "the same word from the other speaker is a second line");
    }

    [Fact]
    public void TheLogIsBoundedAndDropsItsOldestLineNotItsNewest()
    {
        CompanionConversationLog log = new();
        for (int index = 0; index < CompanionConversationLog.Capacity + 5; index++)
            log.Append(CompanionSpeaker.Player, $"line {index}", T0 + index).Should().BeTrue();

        log.Count.Should().Be(CompanionConversationLog.Capacity, "a long session cannot grow this without limit");
        log.Recent(1)[0].Text.Should().Be($"line {CompanionConversationLog.Capacity + 4}", "the newest line is the one kept");
    }

    [Fact]
    public void RecentHandsBackTheNewestLinesOldestFirst()
    {
        CompanionConversationLog log = new();
        log.Append(CompanionSpeaker.Player, "one", T0);
        log.Append(CompanionSpeaker.Companion, "two", T0 + 1);
        log.Append(CompanionSpeaker.Player, "three", T0 + 2);

        IReadOnlyList<CompanionConversationLine> recent = log.Recent(2);
        recent.Should().HaveCount(2);
        recent[0].Text.Should().Be("two");
        recent[1].Text.Should().Be("three");
    }

    [Fact]
    public void ARefusedLineStaysInTheBoxWithTheReasonItWasRefused()
    {
        CompanionDrawerState state = new();
        state.Open();

        state.Submit("water the parsnips", _ => PlayerInteractionNotice.FarmhandNotConnected).Should().BeFalse();

        state.Draft.Should().Be("water the parsnips", "the words are the player's and a refusal does not delete them");
        state.Refusal.Should().Be(PlayerInteractionNotice.FarmhandNotConnected);
    }

    [Fact]
    public void ADeliveredLineEndsItsDraftAndItsReason()
    {
        CompanionDrawerState state = new();
        state.Submit("water the parsnips", _ => PlayerInteractionNotice.FarmhandNotConnected).Should().BeFalse();
        state.Submit("water the parsnips", _ => null).Should().BeTrue();

        state.Draft.Should().BeEmpty("only a delivery that actually happened ends the words");
        state.Refusal.Should().BeEmpty();
    }

    [Fact]
    public void ABlankDraftIsNeverSentAndNeverBlamesAnyone()
    {
        CompanionDrawerState state = new();
        int calls = 0;
        state.Submit("   ", _ =>
        {
            calls++;
            return null;
        }).Should().BeFalse();

        calls.Should().Be(0, "there was nothing to deliver");
        state.Refusal.Should().BeEmpty("an empty line is not a lost message");
    }

    [Fact]
    public void AClosedDrawerKeepsTheDraftAndReopeningDoesNotStackASecondOne()
    {
        CompanionDrawerState state = new();
        state.Open();
        state.Open();
        state.IsOpen.Should().BeTrue();

        state.SetDraft("half a sentence");
        state.Close();
        state.IsOpen.Should().BeFalse();
        state.Draft.Should().Be("half a sentence");

        state.Open();
        state.IsOpen.Should().BeTrue();
        state.Draft.Should().Be("half a sentence", "reopening resumes the sentence rather than starting it over");
    }

    [Fact]
    public void OpeningClearsTheLastRefusalAndNotTheDraft()
    {
        CompanionDrawerState state = new();
        state.Open();
        state.Submit("bring the axe", _ => PlayerInteractionNotice.FarmhandNotConnected).Should().BeFalse();
        state.Close();
        state.Open();

        state.Refusal.Should().BeEmpty("a reason from before the drawer was closed is not about this moment");
        state.Draft.Should().Be("bring the axe");
    }
}

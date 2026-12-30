using System;
using System.Globalization;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using StardewValley.Tools;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A GIFT TO A TEAMMATE IS A PROPOSAL, NOT AN EFFECT. `Farmer.cs:7499` hands the held item to the team
/// (`who.team.SendProposal(this, ProposalType.Gift, who.ActiveObject.getOne())`), the recipient answers on `PendingProposalDialog` (`:43`
/// -> `FarmerTeam.cs:1405-1420`), and only that answer turns the offer into a transfer.
///
/// <para>
/// SO THE SENDER CANNOT MINT THE TERMINAL. Every case here is about the frame that OFFERS: what it refuses by name, and what it says it
/// has not yet learned. A pending proposal answers <c>Uncertain</c> when its deadline passes - a fabricated acceptance would tell her the
/// gift arrived when the other player never answered.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class OfferGiftBoundaryTests
{
    private const int TargetX = 10;
    private const int TargetY = 8;
    private const long Teammate = 4242;

    private static long Deadline(long afterMs = 30_000) =>
        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + afterMs;

    private static TargetFamilyWorld WorldWithGiftInHand()
    {
        TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutItemInPackSlot(0, "(O)200", stack: 3);
        world.StandAt(TargetX + 1, TargetY);
        Game1.player.CurrentToolIndex = 0;
        return world;
    }

    [Fact]
    public void ASinglePlayerWorldRefusesByName()
    {
        using TargetFamilyWorld world = WorldWithGiftInHand();
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        LocalExecutionReceipt refused = manager.GiftProposals.Offer(
            manager,
            "req_gift_solo",
            0,
            Teammate.ToString(CultureInfo.InvariantCulture),
            "(O)200",
            Deadline());

        refused.State.Should().Be(ExecutionState.Rejected, refused.Evidence);
        refused.ReasonCode.Should().Be(
            "multiplayer_unavailable",
            "a proposition needs a team: a single-player save has no player to offer anything to");
    }

    [Fact]
    public void AnUnknownRecipientIsRefusedByName()
    {
        using TargetFamilyWorld world = WorldWithGiftInHand();
        world.AddOtherFarmer(Teammate, TargetX, TargetY);
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        LocalExecutionReceipt refused = manager.GiftProposals.Offer(
            manager,
            "req_gift_absent",
            0,
            "99",
            "(O)200",
            Deadline());

        refused.ReasonCode.Should().Be(
            "recipient_not_present",
            "the id the request named belongs to nobody here, and guessing a different recipient is not this action's business");
    }

    [Fact]
    public void AToolCannotBeOfferedAsAGift()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(Hoe), "(T)Hoe", upgradeLevel: 0);
        world.StandAt(TargetX + 1, TargetY);
        world.AddOtherFarmer(Teammate, TargetX, TargetY);
        Game1.player.CurrentToolIndex = 0;
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        LocalExecutionReceipt refused = manager.GiftProposals.Offer(
            manager,
            "req_gift_tool",
            0,
            Teammate.ToString(CultureInfo.InvariantCulture),
            "(T)Hoe",
            Deadline());

        refused.ReasonCode.Should().Be(
            "gift_item_is_tool",
            "a tool is the actor's body, not a gift: handing it over would leave her unable to work");
    }

    [Fact]
    public void AnItemSheIsNotHoldingIsRefusedByName()
    {
        using TargetFamilyWorld world = WorldWithGiftInHand();
        world.AddOtherFarmer(Teammate, TargetX, TargetY);
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        LocalExecutionReceipt refused = manager.GiftProposals.Offer(
            manager,
            "req_gift_missing",
            0,
            Teammate.ToString(CultureInfo.InvariantCulture),
            "(O)999",
            Deadline());

        refused.ReasonCode.Should().Be(
            "gift_item_not_held",
            "the request names what it is offering, and the slot holds something else");
    }

    [Fact]
    public void ATeammateOutOfRangeOnTheSameMapAdmitsAnApproachInsteadOfRefusing()
    {
        using TargetFamilyWorld world = WorldWithGiftInHand();
        world.AddOtherFarmer(Teammate, TargetX - 5, TargetY);
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        LocalExecutionReceipt accepted = manager.GiftProposals.Offer(
            manager,
            "req_gift_walk",
            0,
            Teammate.ToString(CultureInfo.InvariantCulture),
            "(O)200",
            Deadline());

        accepted.State.Should().Be(
            ExecutionState.Accepted,
            $"a teammate walking in the same location should trigger approach+reaim instead of refusing: {accepted.ReasonCode};{accepted.Evidence}");
        accepted.ReasonCode.Should().Be("accepted");
        accepted.Evidence.Should().Contain($"target={Teammate}");
    }

    [Fact]
    public void ATeammateInAnotherLocationIsRefusedOutOfReach()
    {
        using TargetFamilyWorld world = WorldWithGiftInHand();
        Farmer remote = world.AddOtherFarmer(Teammate, TargetX, TargetY);
        remote.currentLocation = new StardewValley.GameLocation();
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        LocalExecutionReceipt refused = manager.GiftProposals.Offer(
            manager,
            "req_gift_other_map",
            0,
            Teammate.ToString(CultureInfo.InvariantCulture),
            "(O)200",
            Deadline());

        refused.State.Should().Be(ExecutionState.Rejected, refused.Evidence);
        refused.ReasonCode.Should().Be("recipient_out_of_reach");
        refused.Evidence.Should().Contain("same_location=False");
    }

    [Fact]
    public void AnOfferTheEngineCannotCopyIsRefusedByNameRatherThanThrown()
    {
        using TargetFamilyWorld world = WorldWithGiftInHand();
        world.AddOtherFarmer(Teammate, TargetX, TargetY);
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        LocalExecutionReceipt refused = manager.GiftProposals.Offer(
            manager,
            "req_gift_ok",
            0,
            Teammate.ToString(CultureInfo.InvariantCulture),
            "(O)200",
            Deadline());

        // `Farmer.cs:7499` offers `who.ActiveObject.getOne()`, and `Item.getOne` is registry-backed: a headless fixture cannot create an
        // item's type definition, so the copy throws `KeyNotFoundException: No item type definition found with ID '(O)'`. What matters
        // here is the PRODUCT's answer to that: a named refusal with the team left holding nothing, never an exception escaping the
        // game thread and never a proposal the recipient could answer. The accepted path is a live run's claim.
        refused.State.Should().Be(ExecutionState.Rejected, refused.Evidence);
        refused.ReasonCode.Should().Be("gift_proposal_failed");
        refused.Evidence.Should().Contain("recipient=4242", "the refusal names who the offer was for");
        Game1.player.team.GetOutgoingProposal().Should().BeNull(
            "a proposal that could not be made must not be left with the team for the recipient to answer");
        Game1.player.Items[0].Should().NotBeNull("the offer took nothing from her pack");
    }

    [Fact]
    public void AnUnansweredProposalTimeoutRemovesTheTeamProposal()
    {
        using TargetFamilyWorld world = WorldWithGiftInHand();
        Farmer teammate = world.AddOtherFarmer(Teammate, TargetX, TargetY);
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        var sentProposal = new Proposal();
        sentProposal.sender.Value = Game1.player;
        sentProposal.receiver.Value = teammate;
        sentProposal.proposalType.Value = ProposalType.Gift;
        Game1.player.team.SendProposal(teammate, ProposalType.Gift, null);

        var authority = new GiftProposalAuthority();
        typeof(GiftProposalAuthority)
            .GetField("outgoingGift", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!
            .SetValue(
                authority,
                Activator.CreateInstance(
                    typeof(GiftProposalAuthority).GetNestedType("OutgoingGift", System.Reflection.BindingFlags.NonPublic)!,
                    "req_timeout",
                    "exec_timeout",
                    Game1.player.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture),
                    Teammate.ToString(CultureInfo.InvariantCulture),
                    teammate.Name ?? string.Empty,
                    "(O)200",
                    100L,
                    10L));

        authority.Pump(manager, 200L);

        Game1.player.team.GetOutgoingProposal().Should().BeNull(
            "an expired gift proposal must be removed from FarmerTeam instead of staying live indefinitely");
    }

    [Fact]
    public void CancellingActiveGiftProposalClearsTeamProposalAndSettlesCancelled()
    {
        using TargetFamilyWorld world = WorldWithGiftInHand();
        Farmer teammate = world.AddOtherFarmer(Teammate, TargetX, TargetY);
        ExecutionManager manager = world.NewExecutionManager("offer_gift_to_player");

        Game1.player.team.SendProposal(teammate, ProposalType.Gift, null);
        typeof(GiftProposalAuthority)
            .GetField("outgoingGift", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!
            .SetValue(
                manager.GiftProposals,
                Activator.CreateInstance(
                    typeof(GiftProposalAuthority).GetNestedType("OutgoingGift", System.Reflection.BindingFlags.NonPublic)!,
                    "req_cancel_gift",
                    "exec_cancel_gift",
                    Game1.player.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture),
                    Teammate.ToString(CultureInfo.InvariantCulture),
                    teammate.Name ?? string.Empty,
                    "(O)200",
                    60_000L,
                    10L));

        LocalExecutionReceipt wrongReq = manager.Cancel("wrong_req", "exec_cancel_gift", "superseded");
        wrongReq.ReasonCode.Should().Be("execution_mismatch");
        Game1.player.team.GetOutgoingProposal().Should().NotBeNull(
            "a mismatched cancel must leave the live team proposal untouched");

        LocalExecutionReceipt cancelled = manager.Cancel("req_cancel_gift", "exec_cancel_gift", "superseded");
        cancelled.State.Should().Be(ExecutionState.Cancelled);
        cancelled.ReasonCode.Should().Be("superseded");
        Game1.player.team.GetOutgoingProposal().Should().BeNull(
            "cancelling an unanswered gift proposal must withdraw it from FarmerTeam immediately");
    }
}

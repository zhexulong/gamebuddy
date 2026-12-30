using System;
using System.Globalization;
using System.Linq;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using StardewValley.Tools;

namespace GameBuddy.Stardew;

/// <summary>
/// offer_gift_to_player: a gift to a TEAMMATE is a proposal, not an effect. The engine's own entry is `Farmer.cs:7499` -
/// `who.team.SendProposal(this, ProposalType.Gift, who.ActiveObject.getOne())` - which stores the offer in
/// <c>FarmerTeam.proposals[Game1.player.UniqueMultiplayerID]</c>; the recipient answers on `PendingProposalDialog` (`:43` ->
/// `FarmerTeam.cs:1405-1420`), and only that answer moves the item.
///
/// <para>
/// SO THE OFFER FRAME CANNOT MINT THE TERMINAL. It answers <c>Accepted/gift_proposed</c> and names the proposal it left with the team; the
/// terminal is minted later from the team's OWN proposal, and one whose deadline passes unanswered answers <c>Uncertain</c> rather than a
/// fabricated acceptance.
/// </para>
/// </summary>
internal sealed class GiftProposalAuthority
{
    /// <summary>One offer this companion has made and not yet settled.</summary>
    private sealed record OutgoingGift(
        string RequestId,
        string ExecutionId,
        string ProposalId,
        string RecipientPlayerId,
        string RecipientName,
        string QualifiedItemId,
        long DeadlineMs,
        long SentAtMs);

    private OutgoingGift? outgoingGift;

    /// <summary>The settled exchanges this companion keeps, bounded and deduplicated (see <see cref="FarmhandGiftLedger"/>).</summary>
    private readonly FarmhandGiftLedger giftLedger = new();

    /// <summary>One prepared gift offer after verifying multiplayer presence, recipient location, and live pack item.</summary>
    internal readonly record struct OfferTargetCandidate(
        Farmer? Recipient,
        Item? HeldItem,
        int HeldSlot,
        string? RefusalCode,
        string? RefusalEvidence);

    /// <summary>Finds an online teammate currently standing on <paramref name="location"/> by multiplayer id.</summary>
    internal static Farmer? FindOtherFarmerById(GameLocation location, string expectedRecipientPlayerId)
    {
        if (Game1.otherFarmers is null || Game1.otherFarmers.Count == 0 || !Game1.IsMultiplayer)
            return null;
        Farmer? recipient = Game1.otherFarmers.Values.FirstOrDefault(
            candidate => candidate is not null
                && string.Equals(candidate.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture), expectedRecipientPlayerId, StringComparison.Ordinal));
        return recipient is not null && ReferenceEquals(recipient.currentLocation, location) ? recipient : null;
    }

    /// <summary>
    /// Offers the item in <paramref name="slot"/> to the teammate the request names, walking and re-aiming via
    /// <see cref="ExecutionManager.RequestLocalOfferGiftToPlayer"/> when the teammate moves in the same location.
    /// </summary>
    internal LocalExecutionReceipt Offer(
        ExecutionManager manager,
        string requestId,
        int slot,
        string expectedRecipientPlayerId,
        string expectedQualifiedItemId,
        long requestedDeadlineMs) =>
        manager.RequestLocalOfferGiftToPlayer(requestId, slot, expectedRecipientPlayerId, expectedQualifiedItemId, requestedDeadlineMs);

    internal OfferTargetCandidate PrepareOffer(
        GameLocation location,
        int slot,
        string expectedRecipientPlayerId,
        string expectedQualifiedItemId,
        ExecutionManager.LiveSlotResolution held)
    {
        // `Game1.IsMultiplayer` is `otherFarmers.Count > 0` (Game1.cs:1799): the lobby IS the list of other players.
        if (Game1.otherFarmers is null || Game1.otherFarmers.Count == 0 || !Game1.IsMultiplayer)
            return new(null, null, -1, "multiplayer_unavailable",
                $"other_farmers={Game1.otherFarmers?.Count ?? 0};multiplayer_mode={Game1.multiplayerMode}");

        Farmer? recipient = Game1.otherFarmers.Values.FirstOrDefault(
            candidate => candidate is not null
                && string.Equals(candidate.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture), expectedRecipientPlayerId, StringComparison.Ordinal));
        if (recipient is null)
            return new(null, null, -1, "recipient_not_present",
                $"recipient={expectedRecipientPlayerId};present={string.Join(",", Game1.otherFarmers.Values.Select(peer => peer.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture)))}");

        // A TOOL IS NEVER A GIFT, and that is answerable from the named slot alone: `ResolveLiveSlot` walks the object layer's items, so the
        // refusal has to be decided before the item is resolved or a tool would read as an item she does not hold.
        Item? named = slot >= 0 && slot < Game1.player.Items.Count ? Game1.player.Items[slot] : null;
        if (named is Tool)
            return new(null, null, -1, "gift_item_is_tool",
                $"slot={slot};item={named.QualifiedItemId}");

        if (held.PresentButUnsupported)
            return new(null, null, -1, "gift_rejected_not_giftable",
                $"slot={held.Slot};expected={expectedQualifiedItemId};item={held.Item?.QualifiedItemId ?? "none"};item_type={held.Item?.GetType().Name ?? "none"};named_slot={slot}");
        if (held.Missing)
            return new(null, null, -1, "gift_item_not_held",
                $"slot={slot};expected={expectedQualifiedItemId};held=none");
        if (held.Item is not Item heldItem)
            return new(null, null, -1, "gift_rejected_not_giftable",
                $"slot={held.Slot};expected={expectedQualifiedItemId};item=none;item_type=none;named_slot={slot}");

        // THE TEAM ALREADY OWNS THE OFFER. A second `SendProposal` would overwrite the pending one - the recipient would then answer a
        // question about a gift nobody is holding.
        if (this.outgoingGift is not null || Game1.player.team.GetOutgoingProposal() is not null)
            return new(null, null, -1, "proposal_already_in_flight",
                $"pending_proposal={this.outgoingGift?.ProposalId ?? "team:" + Game1.player.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture)}");

        bool sameLocation = ReferenceEquals(recipient.currentLocation, location);
        if (!sameLocation)
        {
            int distance = Math.Max(
                Math.Abs((int)Game1.player.Tile.X - (int)recipient.Tile.X),
                Math.Abs((int)Game1.player.Tile.Y - (int)recipient.Tile.Y));
            return new(null, null, -1, "recipient_out_of_reach",
                $"recipient={expectedRecipientPlayerId};distance={distance};same_location=False");
        }

        return new(recipient, heldItem, held.Slot, null, null);
    }

    internal LocalExecutionReceipt CommitOffer(
        ExecutionManager manager,
        string requestId,
        string executionId,
        Farmer recipient,
        Item heldItem,
        int heldSlot,
        string expectedRecipientPlayerId,
        string expectedQualifiedItemId,
        long requestedDeadlineMs,
        long nowMs)
    {
        int previousSlot = Game1.player.CurrentToolIndex;
        try
        {
            // PendingProposalDialog settles acceptance via `Game1.player.reduceActiveItemByOne()`, which consumes `Items[CurrentToolIndex]`.
            // Selecting the offered item's live slot ensures acceptance consumes the gift itself rather than whatever tool she held before.
            Game1.player.CurrentToolIndex = heldSlot;
            Game1.player.team.SendProposal(recipient, ProposalType.Gift, heldItem.getOne());
        }
        catch (Exception error)
        {
            Game1.player.CurrentToolIndex = previousSlot;
            return manager.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_proposal_failed",
                $"recipient={expectedRecipientPlayerId};error={error.GetType().Name};message={error.Message}");
        }

        string proposalId = Game1.player.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture);
        this.outgoingGift = new OutgoingGift(
            requestId,
            executionId,
            proposalId,
            expectedRecipientPlayerId,
            recipient.Name ?? string.Empty,
            expectedQualifiedItemId,
            requestedDeadlineMs,
            nowMs);
        return manager.RememberTerminal(
            requestId,
            executionId,
            ExecutionState.Accepted,
            "gift_proposed",
            $"proposal_id={proposalId};recipient_player_id={expectedRecipientPlayerId};recipient_name={recipient.Name};qualified_item_id={expectedQualifiedItemId};stack={heldItem.Stack.ToString(CultureInfo.InvariantCulture)};slot={heldSlot.ToString(CultureInfo.InvariantCulture)};sent_at={nowMs.ToString(CultureInfo.InvariantCulture)}");
    }

    internal bool TryHandleCancel(
        ExecutionManager manager,
        string requestId,
        string executionId,
        string reasonCode,
        Func<long> bumpRevision,
        out LocalExecutionReceipt receipt)
    {
        if (this.outgoingGift is not { } gift)
        {
            receipt = default!;
            return false;
        }
        if (!string.Equals(gift.RequestId, requestId, StringComparison.Ordinal)
            || !string.Equals(gift.ExecutionId, executionId, StringComparison.Ordinal))
        {
            receipt = new(executionId, requestId, ExecutionState.Rejected, "execution_mismatch", ((IExecutionLedger)manager).CurrentRevision, null);
            return true;
        }
        bumpRevision();
        receipt = this.CancelOutgoing(manager, gift, reasonCode, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        return true;
    }

    internal bool TryCancelActive(ExecutionManager manager, string reasonCode, out LocalExecutionReceipt receipt)
    {
        if (this.outgoingGift is not { } gift)
        {
            receipt = default!;
            return false;
        }
        receipt = this.CancelOutgoing(manager, gift, reasonCode, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        return true;
    }

    private LocalExecutionReceipt CancelOutgoing(ExecutionManager manager, OutgoingGift gift, string reasonCode, long nowMs)
    {
        this.outgoingGift = null;
        Proposal? proposal = Game1.player.team.GetOutgoingProposal();
        if (proposal is not null)
        {
            proposal.canceled.Value = true;
            Game1.player.team.RemoveOutgoingProposal();
        }
        if (Game1.activeClickableMenu is StardewValley.Menus.PendingProposalDialog pendingDialog)
            pendingDialog.closeDialog(Game1.player);
        this.giftLedger.TryRecord(
            gift.ProposalId,
            "to",
            gift.RecipientPlayerId,
            gift.RecipientName,
            gift.QualifiedItemId,
            "cancelled",
            nowMs);
        return manager.RememberTerminal(
            gift.RequestId,
            gift.ExecutionId,
            ExecutionState.Cancelled,
            reasonCode,
            $"proposal_id={gift.ProposalId};recipient_player_id={gift.RecipientPlayerId};recipient_name={gift.RecipientName};qualified_item_id={gift.QualifiedItemId};sent_at={gift.SentAtMs.ToString(CultureInfo.InvariantCulture)};answered_at={nowMs.ToString(CultureInfo.InvariantCulture)};result=cancelled");
    }

    /// <summary>
    /// What the recipient decided, read from the team's own proposal rather than from anything this Mod remembers: an accepted gift is
    /// <c>Accepted</c> with the gift taken (`FarmerTeam.cs:1417-1420`), a declined one is <c>Rejected</c>, and a proposal whose deadline
    /// passed unanswered is <c>Uncertain</c> - she was never told the gift arrived.
    /// </summary>
    internal void Pump(ExecutionManager manager, long nowMs)
    {
        if (this.outgoingGift is not { } gift)
            return;

        Proposal? proposal = Game1.player.team.GetOutgoingProposal();
        GiftProposalSettlement.Verdict? verdict = GiftProposalSettlement.Decide(
            proposal is not null,
            proposal?.response.Value == ProposalResponse.Accepted,
            proposal?.response.Value == ProposalResponse.Rejected,
            nowMs >= gift.DeadlineMs);
        if (verdict is null)
            return;
        string decision = verdict.Result;
        this.outgoingGift = null;
        if (proposal is not null)
        {
            if (decision == "pending")
                proposal.canceled.Value = true;
            Game1.player.team.RemoveOutgoingProposal();
        }
        if (Game1.activeClickableMenu is StardewValley.Menus.PendingProposalDialog pendingDialog)
            pendingDialog.closeDialog(Game1.player);
        this.giftLedger.TryRecord(
            gift.ProposalId,
            "to",
            gift.RecipientPlayerId,
            gift.RecipientName,
            gift.QualifiedItemId,
            decision,
            nowMs);
        manager.RememberTerminal(
            gift.RequestId,
            gift.ExecutionId,
            verdict.State!.Value,
            verdict.ReasonCode,
            $"proposal_id={gift.ProposalId};recipient_player_id={gift.RecipientPlayerId};recipient_name={gift.RecipientName};qualified_item_id={gift.QualifiedItemId};sent_at={gift.SentAtMs.ToString(CultureInfo.InvariantCulture)};answered_at={nowMs.ToString(CultureInfo.InvariantCulture)};result={decision};sender_saw_proposal={(proposal is null ? "absent" : "present")};sender_saw_response={(proposal is null ? "absent" : proposal.response.Value.ToString())}");
    }
}

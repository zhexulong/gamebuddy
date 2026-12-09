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

    /// <summary>
    /// Offers the item in <paramref name="slot"/> to the teammate the request names. Refusals, by name: <c>multiplayer_unavailable</c>
    /// when there is no lobby, <c>recipient_not_present</c> when that id belongs to nobody here, <c>gift_item_is_tool</c> for a tool,
    /// <c>gift_item_not_held</c> when the slot does not hold what the request names, <c>recipient_out_of_reach</c> beyond the engine's own
    /// Chebyshev-1 reach, and <c>proposal_already_in_flight</c> while another offer is unanswered.
    /// </summary>
    internal LocalExecutionReceipt Offer(
        ExecutionManager manager,
        string requestId,
        int slot,
        string expectedRecipientPlayerId,
        string expectedQualifiedItemId,
        long requestedDeadlineMs)
    {
        if (manager.AdmitLocalExecution(requestId, requestedDeadlineMs, ExecutionManager.AdmissionActionabilityProfile.General, out string executionId, out long nowMs) is { } rejection)
            return rejection;

        // `Game1.IsMultiplayer` is `otherFarmers.Count > 0` (Game1.cs:1799): the lobby IS the list of other players.
        if (Game1.otherFarmers is null || Game1.otherFarmers.Count == 0 || !Game1.IsMultiplayer)
            return manager.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "multiplayer_unavailable",
                $"other_farmers={Game1.otherFarmers?.Count ?? 0};multiplayer_mode={Game1.multiplayerMode}");

        Farmer? recipient = Game1.otherFarmers.Values.FirstOrDefault(
            candidate => candidate is not null
                && string.Equals(candidate.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture), expectedRecipientPlayerId, StringComparison.Ordinal));
        if (recipient is null)
            return manager.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "recipient_not_present",
                $"recipient={expectedRecipientPlayerId};present={string.Join(",", Game1.otherFarmers.Values.Select(peer => peer.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture)))}");

        // A TOOL IS NEVER A GIFT, and that is answerable from the named slot alone: `ResolveLiveSlot` walks the object layer's items, so the
        // refusal has to be decided before the item is resolved or a tool would read as an item she does not hold.
        Item? named = slot >= 0 && slot < Game1.player.Items.Count ? Game1.player.Items[slot] : null;
        if (named is Tool)
            return manager.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_item_is_tool",
                $"slot={slot};item={named.QualifiedItemId}");

        // THE SLOT IS RE-RESOLVED ON THE GAME THREAD. The request names the item, not the slot it happened to sit in when the plan was written:
        // the pack shifts between the request and this frame, so `slot` is only a hint and a stale index must never decide what leaves her hands.
        if (ExecutionManager.ResolveLiveSlot(Game1.player, expectedQualifiedItemId, _ => true) is not { } held)
            return manager.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "gift_item_not_held",
                $"slot={slot};expected={expectedQualifiedItemId};held=none");

        bool sameLocation = ReferenceEquals(recipient.currentLocation, Game1.player.currentLocation);
        int distance = Math.Max(
            Math.Abs((int)Game1.player.Tile.X - (int)recipient.Tile.X),
            Math.Abs((int)Game1.player.Tile.Y - (int)recipient.Tile.Y));
        if (!sameLocation || distance > 1)
            return manager.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "recipient_out_of_reach",
                $"recipient={expectedRecipientPlayerId};distance={distance};same_location={sameLocation}");

        // THE TEAM ALREADY OWNS THE OFFER. A second `SendProposal` would overwrite the pending one - the recipient would then answer a
        // question about a gift nobody is holding.
        if (this.outgoingGift is not null || Game1.player.team.GetOutgoingProposal() is not null)
            return manager.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "proposal_already_in_flight",
                $"pending_proposal={this.outgoingGift?.ProposalId ?? "team:" + Game1.player.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture)}");

        try
        {
            Game1.player.team.SendProposal(recipient, ProposalType.Gift, held.Item.getOne());
        }
        catch (Exception error)
        {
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
            $"proposal_id={proposalId};recipient_player_id={expectedRecipientPlayerId};recipient_name={recipient.Name};qualified_item_id={expectedQualifiedItemId};stack={held.Item.Stack.ToString(CultureInfo.InvariantCulture)};slot={held.Slot.ToString(CultureInfo.InvariantCulture)};sent_at={nowMs.ToString(CultureInfo.InvariantCulture)}");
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
        // "NO PROPOSAL" IS NOT "STILL PENDING", AND THE TWO MUST NOT SHARE A WORD. The engine removes the team's entry as
        // soon as the recipient answers (`FarmerTeam.cs` closes the dialog on a decided response), and that removal
        // replicates - so a sender that waits for `Accepted` may only ever observe that the proposal is gone. Measured
        // `gift-gate-131630`: `sender_saw_proposal=absent` at the deadline, reported as `gift_unanswered` with
        // `result=pending` - `pending` about an entry that no longer existed.
        string decision = proposal is null
            ? "gone"
            : proposal.response.Value switch
            {
                ProposalResponse.Accepted => "accepted",
                ProposalResponse.Rejected => "rejected",
                _ => "pending",
            };
        if (decision == "pending" && nowMs < gift.DeadlineMs)
            return;

        ExecutionState state = decision switch
        {
            "accepted" => ExecutionState.Succeeded,
            "rejected" => ExecutionState.Failed,
            _ => ExecutionState.Uncertain,
        };
        string reason = decision switch
        {
            "accepted" => "gift_accepted",
            "rejected" => "gift_declined",
            "gone" => "gift_proposal_gone",
            _ => "gift_unanswered",
        };
        this.outgoingGift = null;
        if (proposal is not null && decision != "pending")
            Game1.player.team.RemoveOutgoingProposal();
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
            state,
            reason,
            $"proposal_id={gift.ProposalId};recipient_player_id={gift.RecipientPlayerId};recipient_name={gift.RecipientName};qualified_item_id={gift.QualifiedItemId};sent_at={gift.SentAtMs.ToString(CultureInfo.InvariantCulture)};answered_at={nowMs.ToString(CultureInfo.InvariantCulture)};result={decision};sender_saw_proposal={(proposal is null ? "absent" : "present")};sender_saw_response={(proposal is null ? "absent" : proposal.response.Value.ToString())}");
    }
}

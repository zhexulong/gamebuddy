using System;
using GameBuddy.Stardew.Core.Models;
using StardewValley;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    /// <summary>The gift-proposal state this companion owns; the authority itself lives in <see cref="GiftProposalAuthority"/>.</summary>
    internal readonly GiftProposalAuthority GiftProposals = new();

    /// <summary>
    /// Offers an item to an online teammate, automatically walking and re-aiming via the shared moving-target leg
    /// whenever the teammate stands more than one tile away on the same map.
    /// </summary>
    public LocalExecutionReceipt RequestLocalOfferGiftToPlayer(
        string requestId,
        int slot,
        string expectedRecipientPlayerId,
        string expectedQualifiedItemId,
        long requestedDeadlineMs)
    {
        return this.RequestLocalTileTarget(
            "offer_gift_to_player",
            requestId,
            expectedRecipientPlayerId,
            requestedDeadlineMs,
            AdmissionActionabilityProfile.General,
            location =>
            {
                LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, _ => true);
                GiftProposalAuthority.OfferTargetCandidate prepared = this.GiftProposals.PrepareOffer(location, slot, expectedRecipientPlayerId, expectedQualifiedItemId, held);
                return prepared.RefusalCode is not null || prepared.Recipient is null
                    ? TileTargetGate.Refused(new TileTargetRefusal(prepared.RefusalCode ?? "recipient_not_present", prepared.RefusalEvidence))
                    : TileTargetGate.Resolved((int)prepared.Recipient.Tile.X, (int)prepared.Recipient.Tile.Y);
            },
            (executionId, admittedRequestId) => this.ExecuteOfferGiftToPlayer(executionId, admittedRequestId, slot, expectedRecipientPlayerId, expectedQualifiedItemId, requestedDeadlineMs),
            resolveLiveTargetTile: location => GiftProposalAuthority.FindOtherFarmerById(location, expectedRecipientPlayerId) is Farmer liveRecipient
                ? ((int)liveRecipient.Tile.X, (int)liveRecipient.Tile.Y)
                : null);
    }

    private LocalExecutionReceipt ExecuteOfferGiftToPlayer(
        string executionId,
        string requestId,
        int slot,
        string expectedRecipientPlayerId,
        string expectedQualifiedItemId,
        long requestedDeadlineMs)
    {
        LiveSlotResolution held = ResolveLiveSlot(Game1.player, expectedQualifiedItemId, _ => true);
        GiftProposalAuthority.OfferTargetCandidate prepared = this.GiftProposals.PrepareOffer(Game1.player.currentLocation, slot, expectedRecipientPlayerId, expectedQualifiedItemId, held);
        if (prepared.RefusalCode is not null || prepared.Recipient is not { } recipient || prepared.HeldItem is not { } heldItem)
            return this.RememberTileTargetAnswer(requestId, executionId, TileTargetGate.Refused(new TileTargetRefusal(prepared.RefusalCode ?? "recipient_not_present", prepared.RefusalEvidence)));

        int targetX = (int)recipient.Tile.X;
        int targetY = (int)recipient.Tile.Y;
        if (!IsTileWithinChebyshevRadius(Game1.player, targetX, targetY, 1))
        {
            int distance = Math.Max(Math.Abs((int)Game1.player.Tile.X - targetX), Math.Abs((int)Game1.player.Tile.Y - targetY));
            return this.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Rejected,
                "recipient_out_of_reach",
                $"recipient={expectedRecipientPlayerId};distance={distance};same_location=True;reach=1;approach=target_moved");
        }

        return this.GiftProposals.CommitOffer(
            this,
            requestId,
            executionId,
            recipient,
            heldItem,
            prepared.HeldSlot,
            expectedRecipientPlayerId,
            expectedQualifiedItemId,
            requestedDeadlineMs,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }
}

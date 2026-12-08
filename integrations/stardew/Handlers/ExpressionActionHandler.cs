using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew.Handlers;

internal sealed class ExpressionActionHandler : IFarmhandActionHandler
{
    private readonly ExecutionManager executions;

    public ExpressionActionHandler(ExecutionManager executions)
    {
        this.executions = executions ?? throw new ArgumentNullException(nameof(executions));
    }

    public LocalExecutionReceipt Execute(BridgeExecutionRequest request, IExecutionLedger ledger)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(ledger);

        return request.Action switch
        {
            "express_emote" => this.executions.RequestLocalExpressEmote(request, ledger),
            "sit_seat" => this.executions.RequestLocalSitSeat(request, ledger),
            "stand_up" => this.executions.RequestLocalStandUp(request, ledger),
            "hold_up_item" => this.executions.RequestLocalHoldUpItem(request, ledger),
            "accompany_player" => this.executions.RequestLocalAccompanyPlayer(request, ledger),
            "send_multiplayer_chat" => this.executions.RequestLocalSendMultiplayerChat(
                request.RequestId,
                request.Args.Text ?? string.Empty,
                request.DeadlineMs),
            // A GIFT IS A PROPOSAL: the offer frame names the recipient and the item, and the terminal waits for the teammate's answer.
            "offer_gift_to_player" => this.executions.GiftProposals.Offer(
                this.executions,
                request.RequestId,
                request.Args.Slot ?? 0,
                request.Args.ExpectedTargetId ?? string.Empty,
                request.Args.ExpectedQualifiedItemId ?? string.Empty,
                request.DeadlineMs),
            _ => new LocalExecutionReceipt(
                Guid.NewGuid().ToString("N"),
                request.RequestId,
                ExecutionState.Blocked,
                "unsupported_action",
                ledger.CurrentRevision,
                null),
        };
    }
}

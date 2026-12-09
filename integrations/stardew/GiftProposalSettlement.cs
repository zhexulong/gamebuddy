using GameBuddy.Stardew.Core.Models;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// What a gift proposal's sender can actually observe, decided in one place and provable without a world.
///
/// <para>
/// THREE OBSERVATIONS, THREE ANSWERS. The engine removes the team's proposal the moment the recipient decides, and that
/// removal replicates, so a sender sees `present + None` and then `absent` - never `present + Accepted` (measured
/// `gift-gate-132247`: the host pressed Yes, the sender read `sender_saw_proposal=absent`). Spelling "absent" as
/// "still pending" would report `result=pending` about an entry that no longer exists, which is what
/// `gift-gate-131630` caught.
/// </para>
/// </summary>
internal static class GiftProposalSettlement
{
    /// <summary>One reading of the team's own proposal, and what it means for the offer that made it.</summary>
    internal sealed record Verdict(ExecutionState? State, string ReasonCode, string Result);

    /// <summary>
    /// <c>null</c> means keep waiting: the proposal is still there and its deadline has not passed, so nothing has been
    /// decided and nothing has been learned.
    /// </summary>
    internal static Verdict? Decide(bool proposalPresent, bool accepted, bool rejected, bool deadlinePassed)
    {
        if (!proposalPresent)
        {
            // THE RECIPIENT DECIDED AND THE ENGINE REMOVED THE ENTRY BEFORE THE SENDER COULD READ WHICH WAY. `Uncertain`
            // is the whole truth: the item left her hands, and only the recipient knows what became of it.
            return new Verdict(ExecutionState.Uncertain, "gift_proposal_gone", "gone");
        }
        if (accepted)
            return new Verdict(ExecutionState.Succeeded, "gift_accepted", "accepted");
        if (rejected)
            return new Verdict(ExecutionState.Failed, "gift_declined", "rejected");
        if (!deadlinePassed)
            return null;
        return new Verdict(ExecutionState.Uncertain, "gift_unanswered", "pending");
    }
}


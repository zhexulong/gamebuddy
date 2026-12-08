namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    /// <summary>The gift-proposal state this companion owns; the authority itself lives in <see cref="GiftProposalAuthority"/>.</summary>
    internal readonly GiftProposalAuthority GiftProposals = new();
}

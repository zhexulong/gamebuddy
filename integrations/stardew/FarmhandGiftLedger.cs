using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace GameBuddy.Stardew;

/// <summary>One settled gift exchange, in the direction the companion experienced it.</summary>
internal sealed record GiftLedgerEntry(
    string ProposalId,
    string Direction,
    string OtherPlayerId,
    string OtherName,
    string QualifiedItemId,
    string Result,
    long AnsweredAtMs);

/// <summary>
/// The recent gift exchanges the companion has taken part in. Two rules make it a ledger rather than a log:
///
/// <para>
/// A PENDING PROPOSAL IS NOT AN ENTRY. `FarmerTeam.cs:1405-1420` is where an offer becomes a transfer, so an entry exists only once a
/// result has settled - a ledger that recorded offers would tell her a gift arrived while the other player was still deciding.
/// </para>
/// <para>
/// IT IS BOUNDED, because everything appended during a run needs a drain: one entry per settled proposal, deduplicated by proposal id,
/// and only the most recent <see cref="MaximumEntries"/> survive. Without the bound a long session would keep every exchange it ever had
/// and the world-state line would grow without limit.
/// </para>
/// </summary>
internal sealed class FarmhandGiftLedger
{
    /// <summary>How many settled exchanges the companion keeps. Small on purpose: this is "recent", not a history.</summary>
    internal const int MaximumEntries = 8;

    private readonly List<GiftLedgerEntry> entries = new();

    /// <summary>The kept entries, newest last: what a projection reads.</summary>
    internal IReadOnlyList<GiftLedgerEntry> Recent => this.entries;

    /// <summary>
    /// Records one settled exchange. False when the result is still pending (nothing happened yet) or when this proposal is already in
    /// the ledger (one decision is one entry, however many frames re-read it).
    /// </summary>
    internal bool TryRecord(string proposalId, string direction, string otherPlayerId, string otherName, string qualifiedItemId, string result, long answeredAtMs)
    {
        if (string.IsNullOrEmpty(proposalId)
            || string.Equals(result, "pending", StringComparison.Ordinal)
            || this.entries.Any(entry => string.Equals(entry.ProposalId, proposalId, StringComparison.Ordinal)))
        {
            return false;
        }

        this.entries.Add(new GiftLedgerEntry(proposalId, direction, otherPlayerId, otherName, qualifiedItemId, result, answeredAtMs));
        if (this.entries.Count > MaximumEntries)
            this.entries.RemoveRange(0, this.entries.Count - MaximumEntries);
        return true;
    }

    /// <summary>
    /// One line for the world-state projection: who, what, and how it ended. It states the exchange and stops - telling her what to do
    /// about it is the prompt's business, not the world's.
    /// </summary>
    internal string Describe()
    {
        if (this.entries.Count == 0)
            return string.Empty;

        return string.Join(
            "; ",
            this.entries.Select(entry =>
                $"{(entry.Direction == "to" ? "gave" : "received")} {entry.QualifiedItemId} {(entry.Direction == "to" ? "to" : "from")} {entry.OtherName} ({entry.Result}) at {entry.AnsweredAtMs.ToString(CultureInfo.InvariantCulture)}"));
    }
}

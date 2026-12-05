namespace GameBuddy.Stardew;

/// <summary>One line in the companion drawer, and who said it.</summary>
internal readonly record struct CompanionConversationLine(CompanionSpeaker Speaker, string Text, long AtMs);

/// <summary>Who a drawer line belongs to.</summary>
internal enum CompanionSpeaker
{
    /// <summary>The player at this keyboard.</summary>
    Player,

    /// <summary>The companion.</summary>
    Companion,
}

/// <summary>
/// The conversation the drawer shows: the player's own lines and the companion's, and nothing else.
///
/// <para>
/// WHY IT EXISTS AT ALL. The native chat log is the lobby's, so it also carries joins, leaves, system notices and every
/// broadcast the farm emits - and it fades. A player who wants to re-read what she said has to scroll a log that has
/// already blended two kinds of message together. This keeps only the two speakers a conversation has, in order, bounded
/// so a long session cannot grow it without limit.
/// </para>
/// </summary>
internal sealed class CompanionConversationLog
{
    /// <summary>
    /// How many lines are kept. A drawer shows about a dozen at once, and a player re-reading scroll-back reaches for the
    /// last few minutes; two hundred lines is past that and still a fixed cost per session.
    /// </summary>
    internal const int Capacity = 200;

    private readonly List<CompanionConversationLine> lines = new(Capacity);

    /// <summary>How many lines the log currently holds.</summary>
    internal int Count => this.lines.Count;

    /// <summary>
    /// How many times the log's contents changed. The drawer wraps and measures on a change only, so an open drawer that
    /// nobody is writing to does no text work per frame.
    /// </summary>
    internal int Version { get; private set; }

    /// <summary>
    /// Appends one line, or ignores one that is not a line: blank text is not something anyone said, and an exact repeat
    /// of the previous line by the same speaker is the same instant seen twice.
    /// </summary>
    internal bool Append(CompanionSpeaker speaker, string? text, long atMs)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        string trimmed = text.Trim();
        if (this.lines.Count > 0)
        {
            CompanionConversationLine last = this.lines[this.lines.Count - 1];
            if (last.Speaker == speaker && string.Equals(last.Text, trimmed, StringComparison.Ordinal)) return false;
        }
        if (this.lines.Count == Capacity) this.lines.RemoveAt(0);
        this.lines.Add(new CompanionConversationLine(speaker, trimmed, atMs));
        this.Version++;
        return true;
    }

    /// <summary>
    /// The newest <paramref name="count"/> lines, oldest first, so a drawer can draw them downward. Handed out as a
    /// slice of the log's own list rather than a copy per frame.
    /// </summary>
    internal IReadOnlyList<CompanionConversationLine> Recent(int count)
    {
        if (count <= 0 || this.lines.Count == 0) return System.Array.Empty<CompanionConversationLine>();
        int start = System.Math.Max(0, this.lines.Count - count);
        return this.lines.GetRange(start, this.lines.Count - start);
    }

    /// <summary>Forgets everything, for a new world.</summary>
    internal void Clear()
    {
        if (this.lines.Count == 0) return;
        this.lines.Clear();
        this.Version++;
    }
}

/// <summary>
/// The drawer's own state, kept out of the engine overlay so the promises it makes are testable without a frame.
///
/// <para>
/// THE ONE PROMISE THAT MATTERS: a message the player typed is never thrown away because it could not be delivered.
/// Measured on the native chat box: pressing Enter in a farm that has no bound Farmhand cleared the line and said
/// nothing, so a player who typed a paragraph before her companion joined had to type it again from memory. Here the
/// draft survives a failed delivery, an engine close and a reopen - the words are the player's, and only a delivery that
/// actually happened ends them.
/// </para>
/// </summary>
internal sealed class CompanionDrawerState
{
    /// <summary>Whether the drawer overlay is on screen.</summary>
    internal bool IsOpen { get; private set; }

    /// <summary>The undelivered text, kept across closes.</summary>
    internal string Draft { get; private set; } = string.Empty;

    /// <summary>The last refusal, as a registered reason, or empty when the last submit was delivered.</summary>
    internal string Refusal { get; private set; } = string.Empty;

    /// <summary>Opens the drawer. Re-opening while open is a no-op, never a second overlay.</summary>
    internal void Open()
    {
        if (this.IsOpen) return;
        this.IsOpen = true;
        this.Refusal = string.Empty;
    }

    /// <summary>Closes the drawer, keeping the draft exactly as it is.</summary>
    internal void Close() => this.IsOpen = false;

    /// <summary>Records what is currently in the input box, so a close cannot lose it.</summary>
    internal void SetDraft(string? text) => this.Draft = text ?? string.Empty;

    /// <summary>
    /// Tries to deliver the draft once.
    ///
    /// <paramref name="deliver"/> returns null when the line actually went out, and one of
    /// <see cref="PlayerInteractionNotice"/>'s reasons when it did not. A delivered line clears the draft and the
    /// refusal; a refused line keeps both the words and the reason.
    /// </summary>
    internal bool Submit(string? draft, Func<string, string?> deliver)
    {
        System.ArgumentNullException.ThrowIfNull(deliver);
        this.SetDraft(draft);
        if (string.IsNullOrWhiteSpace(this.Draft)) return false;
        string? refusal = deliver(this.Draft);
        if (refusal is null)
        {
            this.Draft = string.Empty;
            this.Refusal = string.Empty;
            return true;
        }
        this.Refusal = refusal;
        return false;
    }
}

using System;
using StardewModdingAPI;

namespace GameBuddy.Stardew;

/// <summary>
/// The bounded grace a partially-written script document gets before it is called broken.
///
/// <para>
/// THE DOCUMENT IS READ WHILE IT IS WRITTEN. Run 106 ended a whole paired run with <c>script_unreadable</c>: the fixture
/// had created the file and was still appending when the channel read it, and one partial read must not end the script.
/// The grace is bounded and named, so a genuinely broken document still stops the channel with its own reason code once
/// the writer has had time to finish.
/// </para>
/// </summary>
internal sealed class DocumentReadGrace
{
    private static readonly TimeSpan Grace = TimeSpan.FromSeconds(15);

    private DateTime? since;
    private int lastSecond = -1;

    /// <summary>Forget the wait: the next read that fails starts a fresh grace.</summary>
    internal void Reset() => this.since = null;

    /// <summary>True while the caller may keep waiting; false once the grace is spent.</summary>
    internal bool Retry(string detail, IMonitor monitor)
    {
        this.since ??= DateTime.UtcNow;
        TimeSpan waited = DateTime.UtcNow - this.since.Value;
        if (waited >= Grace)
            return false;
        int second = (int)waited.TotalSeconds;
        if (second == this.lastSecond)
            return true;
        this.lastSecond = second;
        monitor.Log(
            $"GameBuddy HostPlayerScript cannot read the document yet;{detail};waited={second}s;grace={Grace.TotalSeconds}s.",
            LogLevel.Info);
        return true;
    }
}

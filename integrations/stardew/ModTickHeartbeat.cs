using System;
using System.IO;
using System.Threading;

namespace GameBuddy.Stardew;

/// <summary>
/// The two readings that tell "the Mod stopped being called" apart from "the game loop stopped".
///
/// <para>
/// A host that froze at 96 ticks while the client ran looked identical from outside whether SMAPI stopped raising the
/// event or the process stopped turning; the counter is written from <c>UpdateTicking</c>, which runs earlier than
/// <c>UpdateTicked</c>, and both numbers are compared side by side. A diagnostic must never be the reason a run stops,
/// so every failure here is swallowed.
/// </para>
/// </summary>
internal static class ModTickHeartbeat
{
    internal static void Publish(string modDirectory, long ticking, long ticked)
    {
        // Throttled HERE, so the tick handler stays one call: the first 500 ticks are written one by one (the turn a process
        // freezes is in that window) and then every 600.
        if (ticking > 500 && ticking % 600 != 0)
            return;
        try
        {
            string directory = Path.Combine(modDirectory, "tick-heartbeat");
            string trace = Environment.GetEnvironmentVariable("GAMEBUDDY_LOOP_TRACE_DIR") ?? directory;
            Directory.CreateDirectory(trace);
            File.WriteAllText(
                Path.Combine(trace, $"gamebuddy-tick-heartbeat.{Environment.ProcessId}.json"),
                $"{{\n  \"ticking\": {ticking},\n  \"ticked\": {ticked}\n}}\n");
        }
        catch (Exception)
        {
            // A diagnostic must never be the reason a run stops.
        }
    }
}

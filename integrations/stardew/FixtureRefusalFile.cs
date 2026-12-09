using System;
using System.IO;
using StardewModdingAPI;

namespace GameBuddy.Stardew;

/// <summary>
/// The one place a fixture refusal is written where a driver OUTSIDE the game process can read it.
///
/// <para>
/// A fixture whose Given throws stops the world from ever becoming ready, and all the launcher could say was
/// `Host did not become native-LAN ready` with a UTF-16 mangled tail (measured `sweep-gate-134449`). The Mod's own log line
/// carries the reason; this file is the copy a harness can read, and it lives beside `gamebuddy-stalled-ticks.txt` for the
/// same reason - a logger nobody outside the process can read is not a report.
/// </para>
/// </summary>
internal static class FixtureRefusalFile
{
    /// <summary>Append one refusal. Best effort: a refusal must never fail the process that is already refusing.</summary>
    internal static void Record(IMonitor? monitor, string scenario, string stage, Exception exception, string description)
    {
        try
        {
            string directory = Path.Combine(Constants.DataPath, "ErrorLogs");
            Directory.CreateDirectory(directory);
            File.AppendAllText(
                Path.Combine(directory, "gamebuddy-fixture-refused.jsonl"),
                $"{{\"schema\":\"gamebuddy-fixture-refused/v1\",\"atUnixMs\":{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()},\"scenario\":\"{scenario}\",\"stage\":\"{stage}\",\"exceptionType\":\"{exception.GetType().Name}\",\"reason\":\"{description.Replace("\\", "\\\\").Replace("\"", "\\\"")}\"}}{Environment.NewLine}");
        }
        catch
        {
            monitor?.Log("GameBuddy could not write the fixture refusal file; the log line above is the report.", LogLevel.Trace);
        }
    }
}

using System;
using System.IO;
using System.Text.Json;
using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// The channel's own reading, written beside the script document every <see cref="Interval"/> frames.
///
/// <para>
/// Every fact about this channel lived in a log the host buffers, and the driver saw a process that was armed
/// (<c>armed: true</c>) with no record and no <c>adopted</c> line - which cannot tell "never updated" from "updated and
/// waiting on <c>Context.IsWorldReady</c>". <c>worldReady</c> and <c>playerPresent</c> are SMAPI's own answers, so this
/// file cannot disagree with the branch it explains.
/// </para>
///
/// <para>
/// The name carries <see cref="Environment.ProcessId"/>: both the host and the AI client configure a script, and a fixed
/// path let the client's copy (which never arms) overwrite the host's reading - measured as three mutually contradictory
/// files on 2026-12-09.
/// </para>
/// </summary>
internal static class HostScriptStateFile
{
    private const int Interval = 60;

    private static int frames;

    internal static void Tick(
        string scriptPath,
        int stepsAdopted,
        int stepIndex,
        bool sealedDocument,
        bool finished,
        string? stopReason,
        IMonitor monitor)
    {
        if (frames++ % Interval != 0)
            return;
        try
        {
            string? directory = Path.GetDirectoryName(scriptPath);
            if (directory is null)
                return;
            File.WriteAllText(
                Path.Combine(directory, "host-player-script-state." + Environment.ProcessId + ".json"),
                $"{{\n  \"schema\": \"gamebuddy-host-player-script-state/v1\",\n  \"frames\": {frames},\n  \"worldReady\": {(Context.IsWorldReady ? "true" : "false")},\n  \"playerPresent\": {(Game1.player is null ? "false" : "true")},\n  \"stepsAdopted\": {stepsAdopted},\n  \"stepIndex\": {stepIndex},\n  \"sealed\": {(sealedDocument ? "true" : "false")},\n  \"finished\": {(finished ? "true" : "false")},\n  \"scriptPath\": {JsonSerializer.Serialize(scriptPath)},\n  \"scriptExists\": {(File.Exists(scriptPath) ? "true" : "false")},\n  \"stopReason\": {(stopReason is null ? "null" : JsonSerializer.Serialize(stopReason))}\n}}\n");
        }
        catch (Exception error)
        {
            monitor.Log($"GameBuddy HostPlayerScript could not publish its state: {error.GetType().Name}.", LogLevel.Trace);
        }
    }
}

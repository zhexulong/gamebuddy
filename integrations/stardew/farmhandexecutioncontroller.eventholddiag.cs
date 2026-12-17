using System;
using System.Globalization;
using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    internal const long EventHoldDiagnosticAfterMs = 30_000;
    internal const long EventHoldDiagnosticRepeatMs = 60_000;

    private long? eventHoldStartedAtMs;
    private long eventHoldLastLoggedAtMs;

    private void UpdateEventHoldDiagnostic()
    {
        GameLocation? currentLocation = Game1.game1 is null ? null : Game1.currentLocation;
        Event? currentEvent = currentLocation?.currentEvent;
        bool held = Game1.eventUp || currentEvent is not null || ProjectDispositionKind(this.disposition.Kind) == LocalDispositionKind.Event;
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (!held)
        {
            if (this.eventHoldStartedAtMs is { } startedAt)
            {
                long elapsed = now - startedAt;
                if (elapsed >= EventHoldDiagnosticAfterMs)
                    this.monitor.Log(
                        $"[event-hold-diagnostic] state=released;elapsed_ms={elapsed.ToString(CultureInfo.InvariantCulture)}",
                        LogLevel.Trace);
            }
            this.eventHoldStartedAtMs = null;
            this.eventHoldLastLoggedAtMs = 0;
            return;
        }
        if (this.eventHoldStartedAtMs is null)
        {
            this.eventHoldStartedAtMs = now;
            this.eventHoldLastLoggedAtMs = 0;
        }
        long heldMs = now - this.eventHoldStartedAtMs.Value;
        if (heldMs < EventHoldDiagnosticAfterMs || now - this.eventHoldLastLoggedAtMs < EventHoldDiagnosticRepeatMs)
            return;
        this.eventHoldLastLoggedAtMs = now;
        Farmer? player = Game1.player;
        var farmEvent = Game1.farmEvent;
        string eventId = currentEvent?.id ?? "none";
        string location = player?.currentLocation?.NameOrUniqueName ?? "unknown";
        string tile = player is null
            ? "unknown"
            : $"{player.TilePoint.X.ToString(CultureInfo.InvariantCulture)},{player.TilePoint.Y.ToString(CultureInfo.InvariantCulture)}";
        this.monitor.Log(
            $"[event-hold-diagnostic] state=held;event_id={eventId};elapsed_ms={heldMs.ToString(CultureInfo.InvariantCulture)};" +
            $"location={location};tile={tile};event_up={Game1.eventUp.ToString().ToLowerInvariant()};" +
            $"current_event={(currentEvent is null ? "none" : "present")};farm_event={(farmEvent is null ? "none" : "present")};" +
            $"can_move={(player?.CanMove.ToString().ToLowerInvariant() ?? "unknown")};" +
            $"menu={(Game1.activeClickableMenu is null ? "none" : "open")};disposition={this.disposition}",
            LogLevel.Warn);
    }
}

using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using GameBuddy.Stardew.Core.Models;
using StardewModdingAPI;

namespace GameBuddy.Stardew;

internal static class BridgeObserveTelemetry
{
    private static readonly HashSet<string> RoutineObserveStages = new(StringComparer.Ordinal)
    {
        "navigation_observe_dequeued",
        "navigation_observe_response_created",
        "navigation_observe_response_queued",
        "navigation_observe_response_flushed",
    };

    internal static LogLevel? IngressLogLevel(string stage) =>
        RoutineObserveStages.Contains(stage) ? null : LogLevel.Debug;

    internal static string TraceDirectory(string? configuredDirectory, string fallbackDirectory, int processId)
    {
        if (string.IsNullOrWhiteSpace(configuredDirectory))
            return fallbackDirectory;
        return Path.Combine(configuredDirectory.Trim(), $"mod-{processId.ToString(CultureInfo.InvariantCulture)}");
    }

    internal static long Timestamp() => Stopwatch.GetTimestamp();

    internal static void SetElapsedTag(Activity? span, string key, long startTicks)
    {
        if (span is null) return;
        double ms = (Stopwatch.GetTimestamp() - startTicks) * 1000.0 / Stopwatch.Frequency;
        span.SetTag(key, ms.ToString("0.00", CultureInfo.InvariantCulture));
    }

    internal static void SetDeltaTag(Activity? span, bool isDelta)
    {
        span?.SetTag("delta", isDelta ? "1" : "0");
    }

    internal static void PublishServed(Activity? span, string json, ExecutionManager.BridgeObservationServed served)
    {
        if (span is null) return;
        span.SetTag("requested", RequestsBodySync(json) ? "body" : "full");
        span.SetTag("served", served.Served);
        span.SetTag("spatial_revision", served.SpatialRevision.ToString(CultureInfo.InvariantCulture));
        if (served.FallbackReason is not null) span.SetTag("fallback_reason", served.FallbackReason);
        if (served.UniqueLocation is not null) span.SetTag("location", served.UniqueLocation);
    }

    internal static void RecordMsValue(Activity? span, string key, long ticks)
    {
        if (span is null) return;
        double ms = ticks * 1000.0 / Stopwatch.Frequency;
        span.SetTag(key, ms.ToString("0.00", CultureInfo.InvariantCulture));
    }
    /// <summary>
    /// The asker an observe frame names, or `undeclared` when it names none or names a word the contract does not have.
    /// </summary>
    /// <remarks>
    /// Read from the frame itself, for the same reason the look is: a frame this cannot parse has no asker to report, and
    /// `undeclared` is then a true reading rather than a missing one. An undeclared word is normalised, never refused -
    /// killing a run's bridge over a billing label would cost more than the label is worth, and the label still travels.
    /// </remarks>
    internal static string Asker(string json)
    {
        try
        {
            using JsonDocument document = JsonDocument.Parse(json);
            if (!document.RootElement.TryGetProperty("payload", out JsonElement payload)
                || payload.ValueKind != JsonValueKind.Object
                || !payload.TryGetProperty("asker", out JsonElement asker)
                || asker.ValueKind != JsonValueKind.String)
                return "undeclared";
            return new BridgeObserveRequest(Asker: asker.GetString()).AskerOrUndeclared();
        }
        catch (JsonException)
        {
            return "undeclared";
        }
    }

    internal static bool RequestsBodySync(string json)
    {
        try
        {
            using JsonDocument document = JsonDocument.Parse(json);
            return document.RootElement.TryGetProperty("payload", out JsonElement payload)
                && payload.ValueKind == JsonValueKind.Object
                && payload.TryGetProperty("light", out JsonElement light)
                && light.ValueKind == JsonValueKind.True;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}

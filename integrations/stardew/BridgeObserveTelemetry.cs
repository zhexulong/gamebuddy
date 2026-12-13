using System.Text.Json;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew;

internal static class BridgeObserveTelemetry
{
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

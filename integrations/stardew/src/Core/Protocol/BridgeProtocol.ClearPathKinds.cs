using System.Text.Json;

namespace GameBuddy.Stardew.Core.Protocol;

public static partial class BridgeProtocol
{
    private static bool TryReadOptionalClearPathKinds(JsonElement value, out string? clearPathKinds)
    {
        clearPathKinds = null;
        if (!value.TryGetProperty("clearPathKinds", out JsonElement raw))
            return true;
        if (raw.ValueKind != JsonValueKind.String)
            return false;
        string? text = raw.GetString();
        if (text is null || text.Length > PathClearancePolicy.MaximumAllowedKindsLength)
            return false;
        clearPathKinds = text;
        return true;
    }
}

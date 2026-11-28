using System.Text.Json;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew.Core.Protocol;

public static partial class BridgeProtocol
{
    public static bool TryDeserializeBodyProgramReprioritizeRequest(
        string json,
        out BridgeEnvelope<BridgeBodyProgramReprioritizeRequest>? envelope,
        out string reasonCode)
    {
        envelope = null;
        if (!TryReadInboundPayload(json, "program_reprioritize", out JsonDocument? document, out JsonElement payload, out reasonCode))
            return false;

        JsonDocument parsedDocument = document ?? throw new InvalidOperationException("Inbound body program reprioritize parser returned no document.");
        using (parsedDocument)
        {
            if (!HasExactProperties(payload, "programId", "priority")
                || !payload.TryGetProperty("programId", out JsonElement programId)
                || programId.ValueKind != JsonValueKind.String
                || !IsOpaqueId(programId.GetString())
                || !payload.TryGetProperty("priority", out JsonElement priority)
                || priority.ValueKind != JsonValueKind.String
                || !IsBodyProgramPriority(priority.GetString()))
            {
                reasonCode = "invalid_body_program_reprioritize_request";
                return false;
            }
            return TryDeserializeEnvelope(parsedDocument, out envelope, out reasonCode);
        }
    }

    private static bool TryDeserializeEnvelope<T>(
        JsonDocument parsedDocument,
        out BridgeEnvelope<T>? envelope,
        out string reasonCode)
    {
        try
        {
            envelope = JsonSerializer.Deserialize<BridgeEnvelope<T>>(parsedDocument.RootElement.GetRawText(), JsonOptions);
            if (envelope is null)
            {
                reasonCode = "invalid_envelope";
                return false;
            }
            reasonCode = "accepted";
            return true;
        }
        catch (JsonException)
        {
            envelope = null;
            reasonCode = "invalid_json";
            return false;
        }
    }
}

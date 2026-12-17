using System.Globalization;
using System.Text;
using System.Text.Json;

namespace GameBuddy.Stardew.HeadlessActionRunner;

internal sealed record WorkerCommand(
    string CommandId,
    string Kind,
    int ProtocolVersion,
    long DeadlineMs,
    bool Cancel,
    string WorkerBuildHash,
    string ModDllIdentity,
    long ActionSurfaceRevision,
    JsonElement? Payload,
    string RawPayloadJson);

internal static class WorkerFrames
{
    private static readonly JsonSerializerOptions DataJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    internal static string SerializeReady(WorkerIdentity identity) =>
        JsonSerializer.Serialize(new
        {
            type = "ready",
            protocolVersion = identity.ProtocolVersion,
            workerBuildHash = identity.WorkerBuildHash,
            modDllIdentity = identity.ModDllIdentity,
            actionSurfaceRevision = identity.ActionSurfaceRevision,
            workerAssembly = identity.WorkerAssembly,
            pid = identity.ProcessId,
        });

    internal static string SerializeResponse(
        string? commandId,
        bool ok,
        string reasonCode,
        string? frameJson = null,
        object? data = null)
    {
        var builder = new StringBuilder(256);
        builder.Append("{\"type\":\"response\",\"commandId\":");
        builder.Append(commandId is null ? "null" : JsonSerializer.Serialize(commandId));
        builder.Append(",\"ok\":").Append(ok ? "true" : "false");
        builder.Append(",\"reasonCode\":").Append(JsonSerializer.Serialize(reasonCode));
        if (frameJson is not null)
        {
            builder.Append(",\"frame\":").Append(frameJson);
        }
        if (data is not null)
        {
            builder.Append(",\"data\":").Append(JsonSerializer.Serialize(data, DataJsonOptions));
        }
        builder.Append('}');
        return builder.ToString();
    }

    internal static string SerializeEvent(string eventName, string? frameJson = null, object? data = null)
    {
        var builder = new StringBuilder(256);
        builder.Append("{\"type\":\"event\",\"event\":").Append(JsonSerializer.Serialize(eventName));
        if (frameJson is not null)
        {
            builder.Append(",\"frame\":").Append(frameJson);
        }
        if (data is not null)
        {
            builder.Append(",\"data\":").Append(JsonSerializer.Serialize(data, DataJsonOptions));
        }
        builder.Append('}');
        return builder.ToString();
    }

    internal static bool TryParseCommand(string line, out WorkerCommand? command, out string reasonCode, out string? echoCommandId)
    {
        command = null;
        reasonCode = "invalid_command_envelope";
        echoCommandId = null;
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(line);
        }
        catch (JsonException)
        {
            reasonCode = "invalid_json";
            return false;
        }

        using (document)
        {
            JsonElement root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
                return false;
            if (root.TryGetProperty("commandId", out JsonElement commandIdElement)
                && commandIdElement.ValueKind == JsonValueKind.String
                && !string.IsNullOrEmpty(commandIdElement.GetString()))
            {
                echoCommandId = commandIdElement.GetString();
            }
            if (!TryString(root, "commandId", out string commandId, out string? fieldError)
                || !TryString(root, "kind", out string kind, out fieldError)
                || !TryInt(root, "protocolVersion", out int protocolVersion, out fieldError)
                || !TryLong(root, "deadlineMs", out long deadlineMs, out fieldError)
                || !TryBool(root, "cancel", out bool cancel, out fieldError)
                || !TryString(root, "workerBuildHash", out string workerBuildHash, out fieldError)
                || !TryString(root, "modDllIdentity", out string modDllIdentity, out fieldError)
                || !TryLong(root, "actionSurfaceRevision", out long actionSurfaceRevision, out fieldError))
            {
                reasonCode = fieldError ?? "invalid_command_envelope";
                return false;
            }

            JsonElement? payload = root.TryGetProperty("payload", out JsonElement payloadElement) ? payloadElement.Clone() : null;
            string rawPayload = payload is null ? string.Empty : payload.Value.GetRawText();
            command = new WorkerCommand(
                commandId,
                kind,
                protocolVersion,
                deadlineMs,
                cancel,
                workerBuildHash,
                modDllIdentity,
                actionSurfaceRevision,
                payload,
                rawPayload);
            reasonCode = "accepted";
            return true;
        }
    }

    internal static string IdentityMismatch(WorkerIdentity identity, WorkerCommand command)
    {
        if (command.ProtocolVersion != identity.ProtocolVersion) return "identity_mismatch:protocolVersion";
        if (!string.Equals(command.WorkerBuildHash, identity.WorkerBuildHash, StringComparison.Ordinal))
            return "identity_mismatch:workerBuildHash";
        if (!string.Equals(command.ModDllIdentity, identity.ModDllIdentity, StringComparison.Ordinal))
            return "identity_mismatch:modDllIdentity";
        if (command.ActionSurfaceRevision != identity.ActionSurfaceRevision)
            return "identity_mismatch:actionSurfaceRevision";
        return string.Empty;
    }

    internal static void WriteLine(string line)
    {
        Console.Out.Write(line);
        Console.Out.Write('\n');
        Console.Out.Flush();
    }

    private static bool TryString(JsonElement root, string name, out string value, out string? error)
    {
        value = string.Empty;
        if (!root.TryGetProperty(name, out JsonElement element))
        {
            error = "missing_field:" + name;
            return false;
        }
        if (element.ValueKind != JsonValueKind.String || (value = element.GetString()!).Length == 0)
        {
            error = "invalid_field:" + name;
            return false;
        }
        error = null;
        return true;
    }

    private static bool TryInt(JsonElement root, string name, out int value, out string? error)
    {
        value = 0;
        if (!root.TryGetProperty(name, out JsonElement element))
        {
            error = "missing_field:" + name;
            return false;
        }
        if (element.ValueKind != JsonValueKind.Number || !element.TryGetInt32(out value))
        {
            error = "invalid_field:" + name;
            return false;
        }
        error = null;
        return true;
    }

    private static bool TryLong(JsonElement root, string name, out long value, out string? error)
    {
        value = 0;
        if (!root.TryGetProperty(name, out JsonElement element))
        {
            error = "missing_field:" + name;
            return false;
        }
        if (element.ValueKind != JsonValueKind.Number || !element.TryGetInt64(out value))
        {
            error = "invalid_field:" + name;
            return false;
        }
        error = null;
        return true;
    }

    private static bool TryBool(JsonElement root, string name, out bool value, out string? error)
    {
        value = false;
        if (!root.TryGetProperty(name, out JsonElement element))
        {
            error = "missing_field:" + name;
            return false;
        }
        if (element.ValueKind != JsonValueKind.True && element.ValueKind != JsonValueKind.False)
        {
            error = "invalid_field:" + name;
            return false;
        }
        value = element.GetBoolean();
        error = null;
        return true;
    }
}

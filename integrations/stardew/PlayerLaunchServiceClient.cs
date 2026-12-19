using System.IO.Pipes;
using System.Text;
using System.Text.Json;

namespace GameBuddy.Stardew;

internal enum PlayerLaunchProbeState
{
    Ready,
    SetupRequired,
    ServiceUnavailable,
    VersionMismatch,
    InvalidResponse,
}

internal sealed record PlayerLaunchSetupStatus(bool Ready, IReadOnlyList<string> Missing);

internal sealed record PlayerLaunchProbeResult(
    PlayerLaunchProbeState State,
    PlayerLaunchSetupStatus? Setup,
    string ReasonCode);

internal sealed record PlayerLaunchSessionMaterial(
    string SessionId,
    string SessionDirectory,
    string SessionToken,
    string LaunchGeneration,
    string CompanionId,
    string FarmhandName,
    string IntegrationVersion,
    long ExpiresAtUnixMs);

internal sealed record PlayerLaunchRequestResult(
    bool Ok,
    PlayerLaunchSessionMaterial? Material,
    PlayerLaunchSetupStatus? Setup,
    string ReasonCode);

/// <summary>
/// Same-user client for the local Host service that owns player-launched
/// companion sessions. The discovery record only names the random pipe; every
/// call performs a fresh challenge handshake and never reads config.json or
/// stores credentials.
/// </summary>
internal sealed class PlayerLaunchServiceClient
{
    private const int ProtocolVersion = 1;
    private const int MaxLineBytes = 16 * 1024;
    private const int ConnectTimeoutMilliseconds = 5_000;
    private const int ReadTimeoutMilliseconds = 10_000;
    private static readonly UTF8Encoding Utf8NoBom = new(false);

    internal static string DiscoveryPath =>
        Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "GameBuddy",
            "data",
            "player-launched-service.json");

    internal async Task<PlayerLaunchProbeResult> ProbeAsync(string modVersion, CancellationToken cancellationToken, string? discoveryPath = null)
    {
        Discovery? discovery = TryReadDiscovery(out string discoveryReason, discoveryPath);
        if (discovery is null)
            return new(PlayerLaunchProbeState.ServiceUnavailable, null, discoveryReason);
        using PipeExchange? exchange = await PipeExchange.ConnectAsync(discovery.PipeName, cancellationToken).ConfigureAwait(false);
        if (exchange is null)
            return new(PlayerLaunchProbeState.ServiceUnavailable, null, "service_not_running");
        return await exchange.ProbeAsync(modVersion, cancellationToken).ConfigureAwait(false);
    }

    internal async Task<PlayerLaunchRequestResult> RequestSessionAsync(
        string saveId,
        string worldId,
        string playerId,
        string modVersion,
        CancellationToken cancellationToken,
        string? discoveryPath = null)
    {
        Discovery? discovery = TryReadDiscovery(out string discoveryReason, discoveryPath);
        if (discovery is null)
            return new(false, null, null, discoveryReason);
        using PipeExchange? exchange = await PipeExchange.ConnectAsync(discovery.PipeName, cancellationToken).ConfigureAwait(false);
        if (exchange is null)
            return new(false, null, null, "service_not_running");
        return await exchange.RequestSessionAsync(saveId, worldId, playerId, modVersion, cancellationToken).ConfigureAwait(false);
    }

    internal async Task<bool> EndSessionAsync(string sessionId, string reasonCode, string modVersion, CancellationToken cancellationToken, string? discoveryPath = null)
    {
        Discovery? discovery = TryReadDiscovery(out _, discoveryPath);
        if (discovery is null)
            return false;
        using PipeExchange? exchange = await PipeExchange.ConnectAsync(discovery.PipeName, cancellationToken).ConfigureAwait(false);
        if (exchange is null)
            return false;
        return await exchange.EndSessionAsync(sessionId, reasonCode, modVersion, cancellationToken).ConfigureAwait(false);
    }

    private Discovery? TryReadDiscovery(out string reasonCode, string? discoveryPath = null)
    {
        reasonCode = "service_discovery_unavailable";
        string path = discoveryPath ?? DiscoveryPath;
        try
        {
            if (!File.Exists(path))
                return null;
            using JsonDocument document = JsonDocument.Parse(File.ReadAllText(path, Utf8NoBom));
            JsonElement root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("schemaVersion", out JsonElement schema) || schema.GetInt32() != 1
                || !root.TryGetProperty("protocolVersion", out JsonElement version) || version.GetInt32() != ProtocolVersion
                || !root.TryGetProperty("pipeName", out JsonElement pipeName) || pipeName.ValueKind != JsonValueKind.String
                || !root.TryGetProperty("serviceInstanceId", out JsonElement instanceId) || instanceId.ValueKind != JsonValueKind.String)
                return null;
            string name = pipeName.GetString() ?? string.Empty;
            if (!IsIdentifier(name))
                return null;
            reasonCode = "service_discovery_invalid";
            return new(name);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException or FormatException)
        {
            return null;
        }
    }

    private static bool IsIdentifier(string? value) =>
        value is not null
        && value.Length is >= 1 and <= 128
        && value.All(character => (character is >= 'A' and <= 'Z') || (character is >= 'a' and <= 'z') || (character is >= '0' and <= '9') || character is '_' or '-');

    private sealed record Discovery(string PipeName);

    private sealed class PipeExchange : IDisposable
    {
        private readonly NamedPipeClientStream pipe;
        private readonly StreamReader reader;
        private readonly StreamWriter writer;

        private PipeExchange(NamedPipeClientStream pipe)
        {
            this.pipe = pipe;
            this.reader = new StreamReader(pipe, Utf8NoBom, detectEncodingFromByteOrderMarks: false, bufferSize: MaxLineBytes, leaveOpen: true);
            this.writer = new StreamWriter(pipe, Utf8NoBom, bufferSize: 1024, leaveOpen: true) { AutoFlush = true };
        }

        internal static async Task<PipeExchange?> ConnectAsync(string pipeName, CancellationToken cancellationToken)
        {
            NamedPipeClientStream pipe = new(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
            try
            {
                using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                timeout.CancelAfter(ConnectTimeoutMilliseconds);
                await pipe.ConnectAsync(timeout.Token).ConfigureAwait(false);
                return new PipeExchange(pipe);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or TimeoutException or OperationCanceledException)
            {
                pipe.Dispose();
                return null;
            }
        }

        internal async Task<PlayerLaunchProbeResult> ProbeAsync(string modVersion, CancellationToken cancellationToken)
        {
            await SendAsync(new { type = "hello", protocolVersion = ProtocolVersion, integrationId = "stardew", modVersion }, cancellationToken).ConfigureAwait(false);
            JsonElement? reply = await ReadReplyAsync(cancellationToken).ConfigureAwait(false);
            if (reply is null)
                return new(PlayerLaunchProbeState.InvalidResponse, null, "service_reply_invalid");
            return ParseChallenge(reply.Value, out PlayerLaunchProbeResult result)
                ? new(PlayerLaunchProbeState.Ready, result.Setup, "ready")
                : result;
        }

        internal async Task<PlayerLaunchRequestResult> RequestSessionAsync(
            string saveId,
            string worldId,
            string playerId,
            string modVersion,
            CancellationToken cancellationToken)
        {
            if (!IsIdentifier(saveId) || !IsIdentifier(worldId) || !IsIdentifier(playerId) || modVersion.Length is < 1 or > 64)
                return new(false, null, null, "invalid_world_identity");
            await SendAsync(new { type = "hello", protocolVersion = ProtocolVersion, integrationId = "stardew", modVersion }, cancellationToken).ConfigureAwait(false);
            JsonElement? challengeReply = await ReadReplyAsync(cancellationToken).ConfigureAwait(false);
            if (challengeReply is null)
                return new(false, null, null, "service_reply_invalid");
            if (!TryGetChallenge(challengeReply.Value, out string? challenge, out PlayerLaunchProbeResult probe))
                return new(false, null, probe.Setup, probe.ReasonCode);
            if (!probe.Setup!.Ready)
                return new(false, null, probe.Setup, "setup_required");
            string requestId = Guid.NewGuid().ToString("N");
            await SendAsync(
                new
                {
                    type = "request_session",
                    challenge,
                    requestId,
                    integrationId = "stardew",
                    saveId,
                    worldId,
                    playerId,
                    modVersion,
                    confirmed = true,
                },
                cancellationToken).ConfigureAwait(false);
            JsonElement? reply = await ReadReplyAsync(cancellationToken).ConfigureAwait(false);
            if (reply is null)
                return new(false, null, probe.Setup, "service_reply_invalid");
            return ParseSession(reply.Value);
        }

        internal async Task<bool> EndSessionAsync(string sessionId, string reasonCode, string modVersion, CancellationToken cancellationToken)
        {
            if (!IsIdentifier(sessionId) || reasonCode is not ("player_disarmed" or "player_stop"))
                return false;
            await SendAsync(new { type = "hello", protocolVersion = ProtocolVersion, integrationId = "stardew", modVersion }, cancellationToken).ConfigureAwait(false);
            JsonElement? challengeReply = await ReadReplyAsync(cancellationToken).ConfigureAwait(false);
            if (challengeReply is null || !TryGetChallenge(challengeReply.Value, out string? challenge, out _) || challenge is null)
                return false;
            await SendAsync(
                new
                {
                    type = "end_session",
                    challenge,
                    requestId = Guid.NewGuid().ToString("N"),
                    sessionId,
                    reasonCode,
                },
                cancellationToken).ConfigureAwait(false);
            JsonElement? reply = await ReadReplyAsync(cancellationToken).ConfigureAwait(false);
            return reply is { } value
                && value.TryGetProperty("ok", out JsonElement ok) && ok.ValueKind == JsonValueKind.True
                && value.TryGetProperty("type", out JsonElement type) && type.ValueKind == JsonValueKind.String && type.GetString() == "ended";
        }

        private async Task SendAsync(object message, CancellationToken cancellationToken)
        {
            string line = JsonSerializer.Serialize(message);
            if (Encoding.UTF8.GetByteCount(line) > MaxLineBytes)
                throw new InvalidOperationException("player_launch_request_too_large");
            await this.writer.WriteLineAsync(line.AsMemory(), cancellationToken).ConfigureAwait(false);
        }

        private async Task<JsonElement?> ReadReplyAsync(CancellationToken cancellationToken)
        {
            using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(ReadTimeoutMilliseconds);
            string? line;
            try
            {
                line = await this.reader.ReadLineAsync().WaitAsync(timeout.Token).ConfigureAwait(false);
            }
            catch (Exception exception) when (exception is IOException or OperationCanceledException)
            {
                return null;
            }
            if (line is null || Encoding.UTF8.GetByteCount(line) > MaxLineBytes)
                return null;
            try
            {
                using JsonDocument document = JsonDocument.Parse(line);
                if (document.RootElement.ValueKind != JsonValueKind.Object)
                    return null;
                if (!document.RootElement.TryGetProperty("ok", out JsonElement ok) || ok.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                    return null;
                return document.RootElement.Clone();
            }
            catch (JsonException)
            {
                return null;
            }
        }

        private static bool ParseChallenge(JsonElement reply, out PlayerLaunchProbeResult result)
        {
            result = new(PlayerLaunchProbeState.InvalidResponse, null, "service_reply_invalid");
            if (!reply.TryGetProperty("ok", out JsonElement ok) || ok.ValueKind != JsonValueKind.True)
            {
                string code = ErrorCode(reply);
                result = new(PlayerLaunchProbeState.VersionMismatch, null, code);
                return false;
            }
            if (!reply.TryGetProperty("type", out JsonElement type) || type.GetString() != "challenge"
                || !reply.TryGetProperty("protocolVersion", out JsonElement version) || version.GetInt32() != ProtocolVersion
                || !reply.TryGetProperty("challenge", out JsonElement challenge) || challenge.ValueKind != JsonValueKind.String
                || !IsToken(challenge.GetString())
                || !reply.TryGetProperty("setup", out JsonElement setupElement)
                || !TryParseSetup(setupElement, out PlayerLaunchSetupStatus? setup)
                || setup is null)
                return false;
            result = new(setup.Ready ? PlayerLaunchProbeState.Ready : PlayerLaunchProbeState.SetupRequired, setup, setup.Ready ? "ready" : "setup_required");
            return true;
        }

        private static bool TryGetChallenge(JsonElement reply, out string? challenge, out PlayerLaunchProbeResult probe)
        {
            challenge = null;
            if (!ParseChallenge(reply, out probe))
                return false;
            challenge = reply.GetProperty("challenge").GetString();
            return challenge is not null;
        }

        private static PlayerLaunchRequestResult ParseSession(JsonElement reply)
        {
            if (!reply.TryGetProperty("ok", out JsonElement ok) || ok.ValueKind != JsonValueKind.True)
            {
                string code = ErrorCode(reply);
                PlayerLaunchSetupStatus? setup = reply.TryGetProperty("missing", out JsonElement missing) && missing.ValueKind == JsonValueKind.Array
                    ? new(false, missing.EnumerateArray().Where(element => element.ValueKind == JsonValueKind.String).Select(element => element.GetString() ?? string.Empty).ToArray())
                    : null;
                return new(false, null, setup, code);
            }
            if (!reply.TryGetProperty("type", out JsonElement type) || type.GetString() != "session"
                || !reply.TryGetProperty("sessionId", out JsonElement sessionId) || !IsIdentifier(sessionId.GetString())
                || !reply.TryGetProperty("sessionDirectory", out JsonElement sessionDirectory) || string.IsNullOrWhiteSpace(sessionDirectory.GetString())
                || !reply.TryGetProperty("sessionToken", out JsonElement sessionToken) || !IsToken(sessionToken.GetString())
                || !reply.TryGetProperty("launchGeneration", out JsonElement launchGeneration) || !IsIdentifier(launchGeneration.GetString())
                || !reply.TryGetProperty("companionId", out JsonElement companionId) || !IsIdentifier(companionId.GetString())
                || !reply.TryGetProperty("farmhandName", out JsonElement farmhandName) || farmhandName.ValueKind != JsonValueKind.String
                || !reply.TryGetProperty("integrationVersion", out JsonElement integrationVersion) || integrationVersion.ValueKind != JsonValueKind.String
                || !reply.TryGetProperty("expiresAtUnixMs", out JsonElement expiresAt) || !expiresAt.TryGetInt64(out long expiresAtUnixMs))
                return new(false, null, null, "service_reply_invalid");
            return new(
                true,
                new PlayerLaunchSessionMaterial(
                    sessionId.GetString()!,
                    sessionDirectory.GetString()!,
                    sessionToken.GetString()!,
                    launchGeneration.GetString()!,
                    companionId.GetString()!,
                    farmhandName.GetString() ?? "GameBuddy",
                    integrationVersion.GetString() ?? "0.1.0",
                    expiresAtUnixMs),
                null,
                "ready");
        }

        private static bool TryParseSetup(JsonElement element, out PlayerLaunchSetupStatus? status)
        {
            status = null;
            if (element.ValueKind != JsonValueKind.Object
                || !element.TryGetProperty("ready", out JsonElement ready) || ready.ValueKind is not (JsonValueKind.True or JsonValueKind.False)
                || !element.TryGetProperty("missing", out JsonElement missing) || missing.ValueKind != JsonValueKind.Array)
                return false;
            string[] missingNames = missing.EnumerateArray()
                .Where(item => item.ValueKind == JsonValueKind.String)
                .Select(item => item.GetString() ?? string.Empty)
                .ToArray();
            if (missingNames.Length != missing.GetArrayLength())
                return false;
            status = new(ready.GetBoolean(), missingNames);
            return true;
        }

        private static string ErrorCode(JsonElement reply) =>
            reply.TryGetProperty("code", out JsonElement code) && code.ValueKind == JsonValueKind.String
                ? code.GetString() ?? "service_rejected"
                : "service_rejected";

        private static bool IsToken(string? value) =>
            value is not null && value.Length is >= 16 and <= 256 && value.All(character => character is >= (char)0x21 and <= (char)0x7e);

        public void Dispose() => this.pipe.Dispose();
    }
}

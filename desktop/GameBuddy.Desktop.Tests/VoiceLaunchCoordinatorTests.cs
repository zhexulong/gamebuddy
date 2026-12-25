using System.Security.Cryptography;

namespace GameBuddy.Desktop.Tests;

public sealed class VoiceLaunchCoordinatorTests
{
    private const string ValidToken = "vGQf7mKx2LpR9sBw4Aa1";

    [Fact]
    public void GenerateToken_matches_the_channel_contract_and_is_opaque()
    {
        var token = VoiceLaunchCoordinator.GenerateToken();
        Assert.Matches("^[A-Za-z0-9_-]{16,256}$", token);
        Assert.DoesNotContain("+", token);
        Assert.DoesNotContain("/", token);
        Assert.DoesNotContain("=", token);
        Assert.NotEqual(token, VoiceLaunchCoordinator.GenerateToken());
    }

    [Fact]
    public void PickFreeLoopbackPort_returns_a_boundable_loopback_port()
    {
        var port = VoiceLaunchCoordinator.PickFreeLoopbackPort();
        Assert.InRange(port, 1, 65_535);
        // The port was free moments ago; a fresh listener on the same loopback
        // port must bind successfully, proving the value is a real usable port.
        var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, port);
        try
        {
            listener.Start();
            Assert.Equal(port, ((System.Net.IPEndPoint)listener.LocalEndpoint).Port);
        }
        finally { listener.Stop(); }
    }

    [Fact]
    public void Resolve_returns_null_when_the_artifact_sidecar_is_missing()
    {
        using var root = TemporaryRoot.Create();
        WriteAcceptedPreference(root);
        // No voice-gateway-admission.json in the generation root.
        Assert.Null(ResolveLaunch(root.Path, "g-voice-1-00000000000000000000000000000000", "a".PadLeft(64, 'a'), root.PreferencePath));
    }
    [Fact]
    public void Resolve_returns_null_for_undecided_or_revoked_consent()
    {
        using var root = TemporaryRoot.Create();
        WriteSidecar(root);
        // Undecided default (no preference file).
        Assert.Null(ResolveLaunch(root.Path, "g-voice-1-00000000000000000000000000000000", "a".PadLeft(64, 'a'), root.PreferencePath));
        // Revoked.
        WritePreference(root, "revoked", null, 1);
        Assert.Null(ResolveLaunch(root.Path, "g-voice-1-00000000000000000000000000000000", "a".PadLeft(64, 'a'), root.PreferencePath));
    }

    [Fact]
    public void Resolve_returns_a_paired_launch_for_accepted_consent_with_an_admitted_artifact()
    {
        using var root = TemporaryRoot.Create();
        var gateway = WriteSidecar(root);
        WriteAcceptedPreference(root);
        var generation = "g-voice-1-00000000000000000000000000000000";
        var digest = "a".PadLeft(64, 'a');

        var launch = ResolveLaunch(root.Path, generation, digest, root.PreferencePath);

        Assert.NotNull(launch);
        Assert.InRange(launch.Port, 1, 65_535);
        Assert.Matches("^[A-Za-z0-9_-]{16,256}$", launch.Token);
        Assert.Equal(gateway.EntryPath, launch.Gateway.EntryPath);
        Assert.Equal(gateway.ProtocolPath, launch.Gateway.ProtocolPath);
        Assert.True(File.Exists(launch.Gateway.EntryPath));
        Assert.True(File.Exists(launch.Gateway.ProtocolPath));
        // No stored endpoint selection => the Windows default output.
        Assert.Equal("default", launch.OutputDevice);
    }

    [Fact]
    public void Resolve_carries_the_players_stored_output_endpoint()
    {
        using var root = TemporaryRoot.Create();
        WriteSidecar(root);
        WritePreference(root, "accepted", "mimo-cloud-tts-v1", 3, outputDevice: "waveout:3");
        const string generation = "g-voice-1-00000000000000000000000000000000";

        var launch = ResolveLaunch(root.Path, generation, "a".PadLeft(64, 'a'), root.PreferencePath);

        // The stored endpoint is projected verbatim once consent is provable; there is no
        // device probe on this path, so a test host without audio hardware reads the same value.
        Assert.NotNull(launch);
        Assert.Equal("waveout:3", launch.OutputDevice);
    }

    [Fact]
    public void Resolve_carries_the_players_stored_persona_verbatim_and_an_unset_one_as_null()
    {
        using var root = TemporaryRoot.Create();
        WriteSidecar(root);
        const string generation = "g-voice-1-00000000000000000000000000000000";

        // No stored persona: the launch carries null - the player's "System default" -
        // and the launch plan resolves that to the product's default persona rather
        // than leaving the child with neither a voice nor a persona.
        WriteAcceptedPreference(root);
        var withoutPersona = ResolveLaunch(root.Path, generation, "a".PadLeft(64, 'a'), root.PreferencePath);
        Assert.NotNull(withoutPersona);
        Assert.Null(withoutPersona.Persona);

        // A stored persona is projected verbatim.
        WritePreference(root, "accepted", "mimo-cloud-tts-v1", 4, outputDevice: null, persona: "soft_maid");
        var withPersona = ResolveLaunch(root.Path, generation, "a".PadLeft(64, 'a'), root.PreferencePath);
        Assert.NotNull(withPersona);
        Assert.Equal("soft_maid", withPersona.Persona);
    }

    [Fact]
    public void Resolve_returns_null_when_the_preference_file_is_corrupt()
    {
        using var root = TemporaryRoot.Create();
        WriteSidecar(root);
        File.WriteAllText(root.PreferencePath, "not json");
        const string generation = "g-voice-1-00000000000000000000000000000000";

        // The strict reader refuses the corrupt file; the composition declines
        // Voice (pure text) instead of letting the optional capability break
        // Chat. The reader itself remains fail-closed on its own contract.
        Assert.Null(ResolveLaunch(root.Path, generation, "a".PadLeft(64, 'a'), root.PreferencePath));
    }

    [Fact]
    public void Resolve_keeps_voice_enabled_when_the_record_carries_a_field_this_gate_does_not_consume()
    {
        // The Host owns one preference record for every settings surface, so it grows
        // fields this launch gate has no opinion about. Declining Voice here is silent -
        // the capability is optional and the composition goes on with pure-text Chat -
        // so a field added on the Host side must be ignored here rather than switch a
        // player's voice off with nothing said.
        using var root = TemporaryRoot.Create();
        WriteSidecar(root);
        WriteAcceptedPreference(root, ("aFieldAddedAfterThisGateWasWritten", (object?)true));
        const string generation = "g-voice-1-00000000000000000000000000000000";

        var launch = ResolveLaunch(root.Path, generation, "a".PadLeft(64, 'a'), root.PreferencePath);

        Assert.NotNull(launch);
    }

    [Fact]
    public void Resolve_reports_the_field_a_refused_record_is_missing_and_still_declines_voice()
    {
        // A record the reader refuses is the one decline nobody sees: Voice absent looks
        // exactly like Voice never consented to. The decision carries the reader's named
        // code, which is what the launch entry records.
        using var root = TemporaryRoot.Create();
        WriteSidecar(root);
        File.WriteAllText(
            root.PreferencePath,
            """{"schemaVersion":1,"revision":3,"disclosureVersion":"mimo-cloud-tts-v1","consent":"accepted","decidedAtMs":1700000000000,"outputDevice":null}""");
        const string generation = "g-voice-1-00000000000000000000000000000000";

        var decision = VoiceLaunchCoordinator.Resolve(root.Path, generation, "a".PadLeft(64, 'a'), root.PreferencePath);

        Assert.Null(decision.Launch);
        Assert.Equal("invalid_player_preference_store:missing_field:persona", decision.Refusal);
    }

    private static VoiceLaunchCoordinator.VoiceLaunch? ResolveLaunch(string generationRoot, string generation, string digest, string preferencePath) =>
        VoiceLaunchCoordinator.Resolve(generationRoot, generation, digest, preferencePath).Launch;

    private static AdmittedVoiceGateway WriteSidecar(TemporaryRoot root)
    {
        var entry = root.Write("voice-gateway/entry/gateway.mjs", "entry-body\n");
        var protocol = root.Write("voice-gateway/protocol/protocol.js", "protocol-body\n");
        var sidecar = new
        {
            schema = "gamebuddy-host-voice-gateway-admission/v1",
            generation = "g-voice-1-00000000000000000000000000000000",
            inventoryDigest = "a".PadLeft(64, 'a'),
            entryPath = "voice-gateway/entry/gateway.mjs",
            entrySha256 = Digest(File.ReadAllBytes(entry)),
            protocolPath = "voice-gateway/protocol/protocol.js",
            protocolSha256 = Digest(File.ReadAllBytes(protocol)),
            nodeVersion = "v24.20.0",
            platform = "win32",
            arch = "x64",
        };
        File.WriteAllText(Path.Combine(root.Path, "voice-gateway-admission.json"), System.Text.Json.JsonSerializer.Serialize(sidecar));
        return new AdmittedVoiceGateway(entry, protocol);
    }

    private static void WriteAcceptedPreference(TemporaryRoot root, (string Key, object? Value)? addedHostField = null) =>
        WritePreference(root, "accepted", "mimo-cloud-tts-v1", 3, addedHostField: addedHostField);

    private static void WritePreference(
        TemporaryRoot root,
        string consent,
        string? disclosureVersion,
        long revision,
        string? outputDevice = null,
        string? persona = null,
        (string Key, object? Value)? addedHostField = null)
    {
        // Everything the Host writes today (host/src/settings/player-preference-store.ts,
        // `validateStored`): one record for every settings surface, so most of these fields
        // belong to Chat, appearance or the interface and are none of this gate's business.
        // A test fixture that wrote a narrower record would pass while the real one was
        // refused - which is exactly how Voice stopped starting.
        var preference = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["schemaVersion"] = 1,
            ["revision"] = revision,
            ["locale"] = null,
            ["disclosureVersion"] = disclosureVersion,
            ["consent"] = consent,
            ["decidedAtMs"] = consent == "undecided" ? null : 1_700_000_000_000L,
            ["outputDevice"] = outputDevice,
            ["persona"] = persona,
            ["paced"] = false,
            ["gamePromptAddition"] = string.Empty,
            ["appearance"] = "system",
            ["uiLocale"] = null,
            ["samplingTemperature"] = null,
        };
        if (addedHostField is { } added) preference[added.Key] = added.Value;
        File.WriteAllText(root.PreferencePath, System.Text.Json.JsonSerializer.Serialize(preference));
    }

    private static string Digest(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    private sealed class TemporaryRoot : IDisposable
    {
        internal string Path { get; } = System.IO.Path.Combine(System.IO.Path.GetTempPath(), Random.Shared.Next().ToString("x8") + "-voice-launch");
        internal string PreferencePath => System.IO.Path.Combine(Path, "preference.json");
        internal static TemporaryRoot Create() { var root = new TemporaryRoot(); Directory.CreateDirectory(root.Path); return root; }
        internal string Write(string relative, string content) { var path = System.IO.Path.Combine(Path, relative.Replace('/', System.IO.Path.DirectorySeparatorChar)); Directory.CreateDirectory(System.IO.Path.GetDirectoryName(path)!); File.WriteAllText(path, content); return path; }
        public void Dispose() { if (Directory.Exists(Path)) Directory.Delete(Path, true); }
    }
}

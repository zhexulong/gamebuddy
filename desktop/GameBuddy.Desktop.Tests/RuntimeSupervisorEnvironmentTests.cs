using GameBuddy.Desktop.Tests.Fixtures;
using Xunit.Sdk;

namespace GameBuddy.Desktop.Tests;

public sealed class RuntimeSupervisorEnvironmentTests
{
    private const string Nonce = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private const string NonceKey = "GAMEBUDDY_TAVERN_NARRATIVE_GATE_NONCE_SHA256";

    // The declared block is the contract: exactly these names, no more and no fewer,
    // apart from the ambient names which are forwarded only when the launcher environment
    // happens to carry them. Counting entries could not express that - it went stale
    // every time a required name was added, and it reported a healthy launch as broken
    // while saying nothing about which name was missing.
    private static readonly string[] FrozenWireKeys =
    [
        "GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST",
        "GAMEBUDDY_HOST_SURFACE",
        "GAMEBUDDY_EMBEDDED_RUNTIME",
        "LOCALAPPDATA",
        "OS",
        "PATH",
        "SystemRoot",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "WINDIR",
    ];

    // Ambient names the launcher forwards only when it has them: the three proxy names, and the
    // environment-managed provider credential the composed chat's default connection resolves
    // (`CPA_OAI_API_KEY`).
    private static readonly string[] ForwardedAmbientKeys = ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "CPA_OAI_API_KEY"];

    private static string[] SortedKeys(IEnumerable<string> keys) =>
        keys.OrderBy(key => key, StringComparer.Ordinal).ToArray();

    // Shared with the supervisor's own live-launch case: the declared block has ONE authority in
    // the tests, because the copy that lived in HostBootstrapSupervisorTests went stale when three
    // names were added here and reported a healthy launch as broken.
    internal static void AssertDeclaredBlock(IReadOnlyDictionary<string, string> environment, params string[] conditionalKeys)
    {
        Assert.Empty(FrozenWireKeys.Except(environment.Keys));
        Assert.All(environment.Keys, key => Assert.Contains(key, FrozenWireKeys.Concat(ForwardedAmbientKeys).Concat(conditionalKeys)));
    }

    [Fact]
    public void BuildBootstrapEnvironment_injects_the_frozen_wire_environment_with_the_default_assembly_input()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        var environment = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout));

        AssertDeclaredBlock(environment);
        Assert.Equal("Windows_NT", environment["OS"]);
        Assert.Equal(Path.Combine(layout.Layout.OperationalRoot, "deployment-manifest.json"), environment["GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST"]);
        Assert.Equal("composed-reference-game", environment["GAMEBUDDY_HOST_SURFACE"]);
        Assert.False(environment.ContainsKey("GAMEBUDDY_TAVERN_NARRATIVE_GATE_NONCE_SHA256"));
        Assert.Equal(Environment.GetEnvironmentVariable("SystemRoot"), environment["SystemRoot"]);
        Assert.Equal(Environment.GetEnvironmentVariable("TEMP"), environment["TEMP"]);
        Assert.Equal(Environment.GetEnvironmentVariable("TMP"), environment["TMP"]);
        Assert.Equal(Environment.GetEnvironmentVariable("LOCALAPPDATA"), environment["LOCALAPPDATA"]);
    }

    [Fact]
    public void BuildBootstrapEnvironment_injects_the_nonce_only_when_a_valid_nonce_is_configured()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        var withoutNonce = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions { TavernNarrativeGateNonceSha256 = null }));
        Assert.False(withoutNonce.ContainsKey(NonceKey));
        AssertDeclaredBlock(withoutNonce);

        var withNonce = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions { TavernNarrativeGateNonceSha256 = Nonce }));
        Assert.Equal(Nonce, withNonce[NonceKey]);
        Assert.Equal(SortedKeys(withoutNonce.Keys), SortedKeys(withNonce.Keys.Where(key => key != NonceKey)));
    }

    [Fact]
    public void BuildBootstrapEnvironment_injects_explicit_overrides_only_after_strict_validation()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        var environment = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions
        {
            Surface = HostBootstrapEnvironmentOptions.ChatOnlySurface,
            TavernNarrativeGateNonceSha256 = Nonce,
        }));

        Assert.Equal("chat-only", environment["GAMEBUDDY_HOST_SURFACE"]);
        Assert.Equal(Nonce, environment[NonceKey]);
        AssertDeclaredBlock(environment, NonceKey);
    }

    [Fact]
    public void BuildBootstrapEnvironment_fails_closed_when_the_deployment_manifest_is_absent()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();

        Assert.Throws<HostLaunchUnavailableException>(() => RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout));
    }

    [Theory]
    [InlineData("web")]
    [InlineData("composed")]
    [InlineData("Composed-reference-game")]
    public void BuildBootstrapEnvironment_fails_closed_on_invalid_surface(string surface)
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        Assert.Throws<HostLaunchUnavailableException>(() => RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions { Surface = surface }));
    }

    [Theory]
    [InlineData("ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789")]
    [InlineData("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde")]
    [InlineData("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdeg")]
    [InlineData("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0")]
    public void BuildBootstrapEnvironment_fails_closed_on_invalid_nonce_values(string nonce)
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        Assert.Throws<HostLaunchUnavailableException>(() => RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions { TavernNarrativeGateNonceSha256 = nonce }));
    }

    [Fact]
    public void BuildBootstrapEnvironment_injects_the_voice_port_and_token_only_as_a_paired_set()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        var withVoice = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions
        {
            VoicePort = 49731,
            VoiceToken = "vGQf7mKx2LpR9sBw4Aa1",
        }));

        Assert.Equal("49731", withVoice["GAMEBUDDY_VOICE_PORT"]);
        Assert.Equal("vGQf7mKx2LpR9sBw4Aa1", withVoice["GAMEBUDDY_VOICE_TOKEN"]);
        AssertDeclaredBlock(withVoice, "GAMEBUDDY_VOICE_PORT", "GAMEBUDDY_VOICE_TOKEN");

        // Both absent means pure text; no Voice environment is delivered.
        var withoutVoice = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout));
        Assert.False(withoutVoice.ContainsKey("GAMEBUDDY_VOICE_PORT"));
        Assert.False(withoutVoice.ContainsKey("GAMEBUDDY_VOICE_TOKEN"));
        AssertDeclaredBlock(withoutVoice);
        Assert.Equal(
            SortedKeys(withoutVoice.Keys),
            SortedKeys(withVoice.Keys.Where(key => key is not ("GAMEBUDDY_VOICE_PORT" or "GAMEBUDDY_VOICE_TOKEN"))));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(65_536)]
    public void BuildBootstrapEnvironment_fails_closed_on_out_of_range_voice_port(int port)
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        Assert.Throws<HostLaunchUnavailableException>(() => RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions
        {
            VoicePort = port,
            VoiceToken = "vGQf7mKx2LpR9sBw4Aa1",
        }));
    }

    [Theory]
    [InlineData("short")]
    [InlineData("has spaces")]
    [InlineData("has@invalid")]
    [InlineData("has+plus")]
    [InlineData("has=equals")]
    [InlineData("" )]
    public void BuildBootstrapEnvironment_fails_closed_on_invalid_voice_token(string token)
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        Assert.Throws<HostLaunchUnavailableException>(() => RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions
        {
            VoicePort = 49731,
            VoiceToken = token,
        }));
    }

    [Fact]
    public void BuildBootstrapEnvironment_fails_closed_when_only_one_voice_variable_is_present()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        Assert.Throws<HostLaunchUnavailableException>(() => RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions { VoicePort = 49731 }));
        Assert.Throws<HostLaunchUnavailableException>(() => RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions { VoiceToken = "vGQf7mKx2LpR9sBw4Aa1" }));
    }

    [Fact]
    public void BuildBootstrapEnvironment_forwards_the_environment_managed_provider_credential_only_when_the_launcher_has_one()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        const string name = "CPA_OAI_API_KEY";
        var previous = Environment.GetEnvironmentVariable(name);
        try
        {
            // Presented: the declared block must carry it, because the Host child is the only
            // process that can resolve the composed chat's environment-managed connection, and a
            // declared block does not inherit it.
            Environment.SetEnvironmentVariable(name, "cpaoai-synthetic-desktop-test-value");
            var withCredential = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout));
            Assert.Equal("cpaoai-synthetic-desktop-test-value", withCredential[name]);
            AssertDeclaredBlock(withCredential);

            // Absent: nothing is carried, and the launch is not failed for it.
            Environment.SetEnvironmentVariable(name, null);
            var withoutCredential = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout));
            Assert.False(withoutCredential.ContainsKey(name));
            AssertDeclaredBlock(withoutCredential);
            Assert.Equal(SortedKeys(withoutCredential.Keys), SortedKeys(withCredential.Keys.Where(key => key != name)));
        }
        finally
        {
            Environment.SetEnvironmentVariable(name, previous);
        }
    }

    [Fact]
    public void BuildBootstrapEnvironment_forwards_proxy_settings_only_when_present()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        var names = new[] { "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY" };
        var previous = names.ToDictionary(name => name, Environment.GetEnvironmentVariable, StringComparer.Ordinal);
        try
        {
            Environment.SetEnvironmentVariable("HTTP_PROXY", "http://proxy.invalid:8080");
            Environment.SetEnvironmentVariable("HTTPS_PROXY", "https://proxy.invalid:8443");
            Environment.SetEnvironmentVariable("NO_PROXY", "localhost;127.0.0.1");
            var withProxy = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout));
            Assert.Equal("http://proxy.invalid:8080", withProxy["HTTP_PROXY"]);
            Assert.Equal("https://proxy.invalid:8443", withProxy["HTTPS_PROXY"]);
            Assert.Equal("localhost;127.0.0.1", withProxy["NO_PROXY"]);
            AssertDeclaredBlock(withProxy);

            // A blank or absent proxy name is not carried as an empty variable.
            Environment.SetEnvironmentVariable("HTTP_PROXY", "   ");
            Environment.SetEnvironmentVariable("HTTPS_PROXY", string.Empty);
            Environment.SetEnvironmentVariable("NO_PROXY", null);
            var withoutProxy = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout));
            foreach (var name in names) Assert.False(withoutProxy.ContainsKey(name), $"{name} was carried when absent or blank");
            AssertDeclaredBlock(withoutProxy);
        }
        finally
        {
            foreach (var (name, value) in previous) Environment.SetEnvironmentVariable(name, value);
        }
    }

    [Fact]
    public void BuildBootstrapEnvironment_accepts_the_management_surface()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);

        var environment = ParseEnvironmentBlock(RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout, new HostBootstrapEnvironmentOptions
        {
            Surface = HostBootstrapEnvironmentOptions.ManagementSurface,
        }));

        Assert.Equal("management", environment["GAMEBUDDY_HOST_SURFACE"]);
        AssertDeclaredBlock(environment);
    }

    [Theory]
    [InlineData("PATH", null)]
    [InlineData("WINDIR", null)]
    [InlineData("WINDIR", "   ")]
    [InlineData("USERPROFILE", null)]
    [InlineData("SystemRoot", null)]
    [InlineData("TEMP", null)]
    [InlineData("TMP", null)]
    [InlineData("LOCALAPPDATA", null)]
    public void BuildBootstrapEnvironment_fails_closed_when_a_required_environment_variable_is_missing_or_blank(string name, string? blankValue)
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var layout = CreateLayout();
        TestDeploymentManifest.WriteDeploymentManifest(layout.Layout.OperationalRoot);
        var previous = Environment.GetEnvironmentVariable(name);
        Assert.False(string.IsNullOrWhiteSpace(previous), $"the test host does not provide {name}; the case cannot observe a refusal");
        try
        {
            Environment.SetEnvironmentVariable(name, blankValue);
            Assert.Throws<HostLaunchUnavailableException>(() => RuntimeSupervisor.BuildBootstrapEnvironment(layout.Layout));
        }
        finally
        {
            Environment.SetEnvironmentVariable(name, previous);
        }
    }

    private static Dictionary<string, string> ParseEnvironmentBlock(string block)
    {
        // The child environment block is sorted by key and terminated by a
        // doubled NULL; each entry is exactly "KEY=VALUE\0".
        Assert.EndsWith("\0\0", block, StringComparison.Ordinal);
        var entries = block[..^2].Split('\0');
        Assert.Equal(entries.OrderBy(entry => entry, StringComparer.Ordinal), entries);
        var environment = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var entry in entries)
        {
            var separator = entry.IndexOf('=');
            Assert.True(separator > 0, $"Environment entry has no key/value separator: {entry}");
            var key = entry[..separator];
            var value = entry[(separator + 1)..];
            Assert.False(string.IsNullOrEmpty(key));
            Assert.DoesNotContain('\0', value);
            environment.Add(key, value);
        }
        return environment;
    }

    private sealed class LayoutFixture : IDisposable
    {
        private readonly string root;

        internal LayoutFixture(string root, CurrentUserRootLayout layout)
        {
            this.root = root;
            Layout = layout;
        }

        internal CurrentUserRootLayout Layout { get; }

        public void Dispose()
        {
            try { Directory.Delete(root, recursive: true); }
            catch { /* Best-effort test cleanup. */ }
        }
    }

    private static LayoutFixture CreateLayout()
    {
        var root = Path.Combine(Path.GetTempPath(), "GameBuddy.Desktop.Tests", "environment", Guid.NewGuid().ToString("N"));
        var registration = new CurrentUserRootRegistrationRecord(
            CurrentUserRootRegistration.SchemaVersion,
            Path.Combine(root, "Programs", "GameBuddy"));
        foreach (var path in new[] { registration.ProgramRoot, Path.Combine(root, "GameBuddy", "data"), Path.Combine(root, "GameBuddy", "operational"), Path.Combine(root, "GameBuddy", "presentation") })
        {
            Directory.CreateDirectory(path);
        }
        return new LayoutFixture(root, CurrentUserRootLayout.DeriveForTesting(registration, new LocalApplicationDataProvider(root)));
    }

    private sealed class LocalApplicationDataProvider(string path) : ILocalApplicationDataProvider
    {
        public string GetLocalApplicationDataPath() => path;
    }

}

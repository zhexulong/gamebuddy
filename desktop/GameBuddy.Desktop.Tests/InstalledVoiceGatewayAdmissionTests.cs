using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace GameBuddy.Desktop.Tests;

public sealed class InstalledVoiceGatewayAdmissionTests
{
    [Fact]
    public void Admit_returns_full_paths_for_valid_sidecar_and_files()
    {
        using var root = TemporaryRoot.Create();
        var entry = root.Write("voice/entry.js", "entry");
        var protocol = root.Write("voice/protocol.js", "protocol");
        root.WriteSidecar("g-test-1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "b".PadLeft(64, 'a'),
            "voice/entry.js", root.Digest("voice/entry.js"),
            "voice/protocol.js", root.Digest("voice/protocol.js"));

        var admitted = new InstalledVoiceGatewayAdmission().Admit(root.Path, "g-test-1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "b".PadLeft(64, 'a'));

        Assert.Equal(entry, admitted.EntryPath);
        Assert.Equal(protocol, admitted.ProtocolPath);
    }

    [Theory]
    [InlineData("generation")]
    [InlineData("inventoryDigest")]
    public void Admit_rejects_wrong_binding(string field)
    {
        using var root = TemporaryRoot.Create();
        root.Write("entry.js", "entry");
        root.Write("protocol.js", "protocol");
        root.WriteSidecar("g", "d", "entry.js", root.Digest("entry.js"), "protocol.js", root.Digest("protocol.js"));
        Assert.Throws<HostLaunchUnavailableException>(() => new InstalledVoiceGatewayAdmission().Admit(root.Path, field == "generation" ? "other" : "g", field == "inventoryDigest" ? "other" : "d"));
    }

    [Fact]
    public void Admit_rejects_missing_sidecar_or_file_and_digest_mismatch()
    {
        using var root = TemporaryRoot.Create();
        Assert.Throws<HostLaunchUnavailableException>(() => new InstalledVoiceGatewayAdmission().Admit(root.Path, "g", "d"));
        var entry = root.Write("entry.js", "entry");
        var protocol = root.Write("protocol.js", "protocol");
        root.WriteSidecar("g", "d", "entry.js", root.Digest("entry.js"), "missing.js", "0".PadLeft(64, '0'));
        Assert.Throws<HostLaunchUnavailableException>(() => new InstalledVoiceGatewayAdmission().Admit(root.Path, "g", "d"));
        root.WriteSidecar("g", "d", "entry.js", "0".PadLeft(64, '0'), "protocol.js", root.Digest("protocol.js"));
        Assert.Throws<HostLaunchUnavailableException>(() => new InstalledVoiceGatewayAdmission().Admit(root.Path, "g", "d"));
    }

    [Theory]
    [InlineData("entryPath")]
    [InlineData("protocolPath")]
    public void Admit_rejects_a_path_that_escapes_the_generation(string field)
    {
        using var root = TemporaryRoot.Create();
        // The escaped target exists one directory above the generation root with a matching
        // digest, so the refusal can come only from the path checks and not from a missing file
        // or a digest mismatch.
        var entryPath = field == "entryPath" ? "../entry.js" : "entry.js";
        var protocolPath = field == "protocolPath" ? "../protocol.js" : "protocol.js";
        root.Write("../entry.js", "entry");
        root.Write("entry.js", "entry");
        root.Write("../protocol.js", "protocol");
        root.Write("protocol.js", "protocol");
        root.WriteSidecar("g", "d",
            entryPath, root.Digest(entryPath),
            protocolPath, root.Digest(protocolPath));
        Assert.Throws<HostLaunchUnavailableException>(() => new InstalledVoiceGatewayAdmission().Admit(root.Path, "g", "d"));
    }

    [Theory]
    [InlineData("schema")]
    [InlineData("nodeVersion")]
    [InlineData("platform")]
    [InlineData("arch")]
    public void Admit_rejects_a_sidecar_that_names_another_runtime_contract(string field)
    {
        using var root = TemporaryRoot.Create();
        root.Write("entry.js", "entry");
        root.Write("protocol.js", "protocol");
        root.WriteSidecar("g", "d", "entry.js", root.Digest("entry.js"), "protocol.js", root.Digest("protocol.js"),
            schema: field == "schema" ? "gamebuddy-host-voice-gateway-admission/v2" : null,
            nodeVersion: field == "nodeVersion" ? "v24.99.0" : null,
            platform: field == "platform" ? "linux" : null,
            arch: field == "arch" ? "arm64" : null);
        Assert.Throws<HostLaunchUnavailableException>(() => new InstalledVoiceGatewayAdmission().Admit(root.Path, "g", "d"));
    }

    [Fact]
    public void Admit_rejects_an_unknown_sidecar_key()
    {
        using var root = TemporaryRoot.Create();
        root.Write("entry.js", "entry");
        root.Write("protocol.js", "protocol");
        root.WriteSidecar("g", "d", "entry.js", root.Digest("entry.js"), "protocol.js", root.Digest("protocol.js"), unknown: true);
        Assert.Throws<HostLaunchUnavailableException>(() => new InstalledVoiceGatewayAdmission().Admit(root.Path, "g", "d"));
    }

    private sealed class TemporaryRoot : IDisposable
    {
        private readonly string workspace = System.IO.Path.Combine(System.IO.Path.GetTempPath(), System.IO.Path.GetRandomFileName());
        internal string Path => System.IO.Path.Combine(workspace, "generation");
        internal static TemporaryRoot Create() { var root = new TemporaryRoot(); Directory.CreateDirectory(root.Path); return root; }
        internal string Write(string relative, string content) { var path = System.IO.Path.Combine(Path, relative.Replace('/', System.IO.Path.DirectorySeparatorChar)); Directory.CreateDirectory(System.IO.Path.GetDirectoryName(path)!); File.WriteAllText(path, content); return path; }
        internal string Digest(string relative) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(System.IO.Path.Combine(Path, relative.Replace('/', System.IO.Path.DirectorySeparatorChar))))).ToLowerInvariant();
        internal void WriteSidecar(string generation, string digest, string entryPath, string entryDigest, string protocolPath, string protocolDigest, bool unknown = false, string? schema = null, string? nodeVersion = null, string? platform = null, string? arch = null) => File.WriteAllText(System.IO.Path.Combine(Path, "voice-gateway-admission.json"), JsonSerializer.Serialize(new { schema = schema ?? "gamebuddy-host-voice-gateway-admission/v1", generation, inventoryDigest = digest, entryPath, entrySha256 = entryDigest.Length == 64 ? entryDigest : Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(System.IO.Path.Combine(Path, entryPath.Replace('/', System.IO.Path.DirectorySeparatorChar))))).ToLowerInvariant(), protocolPath, protocolSha256 = protocolDigest.Length == 64 ? protocolDigest : Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(System.IO.Path.Combine(Path, protocolPath.Replace('/', System.IO.Path.DirectorySeparatorChar))))).ToLowerInvariant(), nodeVersion = nodeVersion ?? "v24.20.0", platform = platform ?? "win32", arch = arch ?? "x64", extra = unknown ? "x" : null }, new JsonSerializerOptions { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull }));
        public void Dispose() { if (Directory.Exists(workspace)) Directory.Delete(workspace, true); }
    }
}

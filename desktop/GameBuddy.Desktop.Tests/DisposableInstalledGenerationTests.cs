using GameBuddy.Desktop.Tests.Fixtures;

namespace GameBuddy.Desktop.Tests;

/// <summary>
/// Handshake fixtures share the large immutable generation payload through hard links while
/// replacing the runtime, admission sidecars, inventory and current pointer with private copies.
/// Mutating every mutable path must leave the source template byte-identical, and disposing the
/// fixture must remove only its own links, not the source's files.
/// </summary>
public sealed class DisposableInstalledGenerationTests
{
    [Fact]
    public void Handshake_copy_hard_links_only_immutable_payload_and_keeps_mutable_paths_private()
    {
        var root = Path.Combine(Path.GetTempPath(), "gamebuddy-handshake-copy-" + Guid.NewGuid().ToString("N"));
        try
        {
            var source = Path.Combine(root, "source");
            var copy = Path.Combine(root, "copy");
            Write(source, "current.json", "pointer");
            Write(source, "generations/g1/host-runtime-admission.json", "admission");
            Write(source, "generations/g1/voice-gateway-admission.json", "voice");
            Write(source, "generations/g1/production-inventory.json", "inventory");
            Write(source, "generations/g1/runtime/node.exe", "runtime");
            Write(source, "generations/g1/node_modules/pkg/index.js", "module");
            Write(source, "generations/g1/native/helper.exe", "native");

            var hardLinked = DisposableInstalledGeneration.CopyHandshakeTreeForTesting(source, copy);

            Assert.Equal(1, hardLinked);
            var junction = Path.Combine(copy, "generations/g1/node_modules");
            Assert.True((File.GetAttributes(junction) & FileAttributes.ReparsePoint) != 0, "the dependency directory was copied instead of junctioned");
            Assert.Equal("module", File.ReadAllText(Path.Combine(junction, "pkg/index.js")));
            File.WriteAllText(Path.Combine(copy, "current.json"), "changed pointer");
            File.WriteAllText(Path.Combine(copy, "generations/g1/host-runtime-admission.json"), "changed admission");
            File.WriteAllText(Path.Combine(copy, "generations/g1/voice-gateway-admission.json"), "changed voice");
            File.WriteAllText(Path.Combine(copy, "generations/g1/production-inventory.json"), "changed inventory");
            File.WriteAllText(Path.Combine(copy, "generations/g1/runtime/node.exe"), "changed runtime");

            Assert.Equal("pointer", File.ReadAllText(Path.Combine(source, "current.json")));
            Assert.Equal("admission", File.ReadAllText(Path.Combine(source, "generations/g1/host-runtime-admission.json")));
            Assert.Equal("voice", File.ReadAllText(Path.Combine(source, "generations/g1/voice-gateway-admission.json")));
            Assert.Equal("inventory", File.ReadAllText(Path.Combine(source, "generations/g1/production-inventory.json")));
            Assert.Equal("runtime", File.ReadAllText(Path.Combine(source, "generations/g1/runtime/node.exe")));

            // A hard link is a shared inode, not a copy that merely reported a count: writing
            // through the copy is visible in the source until it is restored.
            var sharedNative = Path.Combine(copy, "generations/g1/native/helper.exe");
            File.WriteAllText(sharedNative, "shared through the hard link");
            Assert.Equal("shared through the hard link", File.ReadAllText(Path.Combine(source, "generations/g1/native/helper.exe")));
            File.WriteAllText(Path.Combine(source, "generations/g1/native/helper.exe"), "native");

            RemoveNodeModulesJunction(copy);
            Directory.Delete(copy, recursive: true);

            Assert.Equal("module", File.ReadAllText(Path.Combine(source, "generations/g1/node_modules/pkg/index.js")));
            Assert.Equal("native", File.ReadAllText(Path.Combine(source, "generations/g1/native/helper.exe")));
        }
        finally
        {
            RemoveNodeModulesJunction(Path.Combine(root, "copy"));
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void Mutation_copy_hard_links_only_dependency_and_native_payload_and_copies_mutable_files()
    {
        var root = Path.Combine(Path.GetTempPath(), "gamebuddy-mutation-copy-" + Guid.NewGuid().ToString("N"));
        try
        {
            var source = Path.Combine(root, "source");
            var copy = Path.Combine(root, "copy");
            Write(source, "current.json", "pointer");
            Write(source, "generations/g1/host-runtime-admission.json", "admission");
            Write(source, "generations/g1/bootstrap/entry/desktop-host-entry.internal.js", "entry");
            Write(source, "generations/g1/runtime/node.exe", "runtime");
            Write(source, "generations/g1/node_modules/pkg/index.js", "module");
            Write(source, "generations/g1/native/helper.exe", "native");

            var hardLinked = DisposableInstalledGeneration.CopyTreeForTesting(source, copy, DisposableInstalledGeneration.CopyPolicy.Mutation);

            Assert.Equal(1, hardLinked);
            var junction = Path.Combine(copy, "generations/g1/node_modules");
            Assert.True((File.GetAttributes(junction) & FileAttributes.ReparsePoint) != 0, "the dependency directory was copied instead of junctioned");
            Assert.Equal("module", File.ReadAllText(Path.Combine(junction, "pkg/index.js")));
            File.WriteAllText(Path.Combine(copy, "current.json"), "changed pointer");
            File.WriteAllText(Path.Combine(copy, "generations/g1/host-runtime-admission.json"), "changed admission");
            File.WriteAllText(Path.Combine(copy, "generations/g1/bootstrap/entry/desktop-host-entry.internal.js"), "changed entry");
            File.WriteAllText(Path.Combine(copy, "generations/g1/runtime/node.exe"), "changed runtime");

            Assert.Equal("pointer", File.ReadAllText(Path.Combine(source, "current.json")));
            Assert.Equal("admission", File.ReadAllText(Path.Combine(source, "generations/g1/host-runtime-admission.json")));
            Assert.Equal("entry", File.ReadAllText(Path.Combine(source, "generations/g1/bootstrap/entry/desktop-host-entry.internal.js")));
            Assert.Equal("runtime", File.ReadAllText(Path.Combine(source, "generations/g1/runtime/node.exe")));

            // The payload hard link is the same inode as the source, not a copy.
            var sharedNative = Path.Combine(copy, "generations/g1/native/helper.exe");
            File.WriteAllText(sharedNative, "shared through the hard link");
            Assert.Equal("shared through the hard link", File.ReadAllText(Path.Combine(source, "generations/g1/native/helper.exe")));
            File.WriteAllText(Path.Combine(source, "generations/g1/native/helper.exe"), "native");
        }
        finally
        {
            RemoveNodeModulesJunction(Path.Combine(root, "copy"));
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    private static void RemoveNodeModulesJunction(string copy)
    {
        var junction = Path.Combine(copy, "generations/g1/node_modules");
        if (Directory.Exists(junction)) Directory.Delete(junction, recursive: false);
    }

    private static void Write(string root, string relative, string contents)
    {
        var path = Path.Combine(root, relative);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, contents);
    }
}

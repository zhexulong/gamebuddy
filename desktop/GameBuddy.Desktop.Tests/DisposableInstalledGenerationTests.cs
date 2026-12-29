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

    [Fact]
    public void ReapStaleTestRoots_removes_dead_pid_and_expired_legacy_roots_without_disturbing_live_owners_or_junction_targets()
    {
        var sandbox = Path.Combine(Path.GetTempPath(), "gamebuddy-reap-roots-" + Guid.NewGuid().ToString("N"));
        var testTempRoot = Path.Combine(sandbox, "GameBuddy.Desktop.Tests");
        try
        {
            var source = Path.Combine(sandbox, "live-canonical-source");
            Write(source, "generations/g1/node_modules/pkg/index.js", "keep-target");

            // Dead-PID fixture root holding a real junction to the live source's node_modules.
            var deadFixture = Path.Combine(testTempRoot, "dead-fixture");
            Write(deadFixture, "Programs/GameBuddy/current.json", "dead");
            _ = DisposableInstalledGeneration.CopyHandshakeTreeForTesting(source, Path.Combine(deadFixture, "Programs/GameBuddy"));
            File.WriteAllText(Path.Combine(deadFixture, ".owner-pid"), "999111\n123456\n");

            // Dead-PID canonical generation inside canonical-host-generation/.
            var deadCanonical = Path.Combine(testTempRoot, "canonical-host-generation", "dead-canon");
            Write(deadCanonical, "Programs/GameBuddy/current.json", "dead-canon");
            File.WriteAllText(Path.Combine(deadCanonical, ".owner-pid"), "999111\n123456\n");

            // Live-PID owner (simulated live external runner + current process).
            var liveExternal = Path.Combine(testTempRoot, "live-external");
            Write(liveExternal, "Programs/GameBuddy/current.json", "live");
            File.WriteAllText(Path.Combine(liveExternal, ".owner-pid"), "999222\n123456\n");

            var ownDir = Path.Combine(testTempRoot, "current-process");
            Directory.CreateDirectory(ownDir);
            DisposableInstalledGeneration.WriteOwnerPidMarker(ownDir);

            // Legacy unmarked directories: one expired (>6h), one recent.
            var expiredLegacy = Path.Combine(testTempRoot, "legacy-old");
            Write(expiredLegacy, "old.txt", "old");
            var now = DateTimeOffset.UtcNow;
            Directory.SetLastWriteTimeUtc(expiredLegacy, now.AddHours(-8).UtcDateTime);

            var freshLegacy = Path.Combine(testTempRoot, "legacy-fresh");
            Write(freshLegacy, "fresh.txt", "fresh");
            Directory.SetLastWriteTimeUtc(freshLegacy, now.AddMinutes(-10).UtcDateTime);

            var result = DisposableInstalledGeneration.ReapStaleTestRoots(
                testTempRoot,
                isOwnerAlive: (pid, _) => pid == 999222,
                fallbackMaxAge: TimeSpan.FromHours(6),
                now: now);

            Assert.Equal(6, result.Examined);
            Assert.Equal(3, result.Removed);
            Assert.Equal(3, result.Spared);
            Assert.False(Directory.Exists(deadFixture));
            Assert.False(Directory.Exists(deadCanonical));
            Assert.True(Directory.Exists(Path.Combine(testTempRoot, "canonical-host-generation")));
            Assert.False(Directory.Exists(expiredLegacy));
            Assert.True(Directory.Exists(liveExternal));
            Assert.True(Directory.Exists(ownDir));
            Assert.True(Directory.Exists(freshLegacy));
            Assert.Equal("keep-target", File.ReadAllText(Path.Combine(source, "generations/g1/node_modules/pkg/index.js")));

            // Verify real OS process probe matches current PID alive and bogus PID dead.
            Assert.True(DisposableInstalledGeneration.IsProcessOwnerAlive(Environment.ProcessId, null));
            Assert.False(DisposableInstalledGeneration.IsProcessOwnerAlive(int.MaxValue, null));
        }
        finally
        {
            if (Directory.Exists(sandbox)) Directory.Delete(sandbox, recursive: true);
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

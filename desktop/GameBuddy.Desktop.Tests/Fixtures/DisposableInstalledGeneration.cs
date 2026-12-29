using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

namespace GameBuddy.Desktop.Tests.Fixtures;

/// <summary>Test-only consumer of the canonical Host production artifact publisher.</summary>
/// <remarks>
/// The installed generation can come from two places. By default it is published here and now through
/// the canonical publisher, which typechecks the whole Host production closure — so a lane part-way
/// through an unrelated Host edit reddens every test in this assembly. Setting
/// <see cref="PrebuiltGenerationRootEnvironmentVariable"/> to an already-published generation payload
/// root installs THAT generation instead and never reaches the publisher, which is what a run that is
/// only about the launcher needs. There is no fallback between the two: a fixture path that is set but
/// unusable fails closed, so a misconfigured harness can never hide behind a fresh build.
/// </remarks>
internal sealed class DisposableInstalledGeneration : IAsyncDisposable
{
    /// <summary>
    /// Optional path to a directory shaped like the publisher's output root: `current.json` plus exactly
    /// one `generations/&lt;id&gt;/`. Point it at the output of
    /// `node host/scripts/build-desktop-launcher-test-generation.mjs &lt;root&gt; &lt;runtime&gt; --full-runtime-tree`.
    /// </summary>
    internal const string PrebuiltGenerationRootEnvironmentVariable = "GAMEBUDDY_DESKTOP_TEST_GENERATION_ROOT";
    private const string TestFolderName = "GameBuddy.Desktop.Tests";
    private const string CanonicalFolderName = "canonical-host-generation";
    private const string OwnerPidFileName = ".owner-pid";
    private static readonly TimeSpan LegacyOrphanMaxAge = TimeSpan.FromHours(6);

    private static readonly Lazy<Task<string>> CanonicalProgramRoot = new(BuildCanonicalProgramRootAsync);
    private static int startupReaped;
    private static string? ownedCanonicalTemplateRoot;
    private readonly string root;
    private readonly List<string> junctions = [];
    private string? generationsJunction;
    private string? generationsTarget;

    static DisposableInstalledGeneration() =>
        AppDomain.CurrentDomain.ProcessExit += (_, _) => DisposeOwnedCanonicalTemplateRoot();

    private DisposableInstalledGeneration(string root) => this.root = root;

    internal string LocalApplicationData => root;
    internal string ProgramRoot => Path.Combine(root, "Programs", "GameBuddy");
    internal string CurrentPointerPath => Path.Combine(ProgramRoot, "current.json");
    internal string GenerationRoot => Directory.GetDirectories(Path.Combine(ProgramRoot, "generations")).Single();
    internal string ExactChildReportPath => Path.Combine(GenerationRoot, "runtime", "exact-child-bootstrap-report.json");
    internal string ExactChildRuntimePath => Path.Combine(GenerationRoot, "runtime", "node.exe");
    internal string HostRuntimeFixturePath => Path.Combine(AppContext.BaseDirectory, "Fixtures", "DesktopHostRuntimeFixture", "DesktopHostRuntimeFixture.exe");
    internal string GenerationId => Path.GetFileName(GenerationRoot);

    internal enum CopyPolicy { Full, Handshake, Mutation }

    internal static async Task<DisposableInstalledGeneration> BuildAsync() =>
        await BuildFromCanonicalAsync(CopyPolicy.Full).ConfigureAwait(false);

    /// <summary>
    /// A handshake fixture only replaces the runtime directory, the admission sidecar and the current
    /// pointer; every other generation file is read-only. Hard-linking those immutable files avoids
    /// copying the packed runtime (node_modules and native helpers are the bulk of the payload) for
    /// every handshake case, while the mutable paths remain private copies. Read-only generation
    /// cases (voice admission, a single supervisor launch) share the same read-only policy.
    /// </summary>
    internal static async Task<DisposableInstalledGeneration> BuildForHandshakeAsync() =>
        await BuildFromCanonicalAsync(CopyPolicy.Handshake).ConfigureAwait(false);

    internal static async Task<DisposableInstalledGeneration> BuildReadOnlyAsync() =>
        await BuildFromCanonicalAsync(CopyPolicy.Handshake).ConfigureAwait(false);

    /// <summary>
    /// Admission mutation cases write runtime, bootstrap, admission and pointer paths, but never the
    /// dependency and native helper payloads. Only those large payload trees are hard-linked; every
    /// other file is a private copy so a test's tamper write cannot reach the shared template.
    /// </summary>
    internal static async Task<DisposableInstalledGeneration> BuildForMutationAsync() =>
        await BuildFromCanonicalAsync(CopyPolicy.Mutation).ConfigureAwait(false);

    private static async Task<DisposableInstalledGeneration> BuildFromCanonicalAsync(CopyPolicy policy)
    {
        var source = await CanonicalProgramRoot.Value.ConfigureAwait(false);
        var tempRoot = Path.Combine(DefaultTestTempRoot(), Guid.NewGuid().ToString("N"));
        var root = policy != CopyPolicy.Full && !SameVolume(source, tempRoot)
            ? Path.Combine(Path.GetDirectoryName(source) ?? Path.GetTempPath(), "fixture-root-" + Guid.NewGuid().ToString("N"))
            : tempRoot;
        var fixture = new DisposableInstalledGeneration(root);
        try
        {
            Directory.CreateDirectory(fixture.root);
            WriteOwnerPidMarker(fixture.root);
            _ = CopyDirectory(source, fixture.ProgramRoot, policy, "", fixture.junctions);
            if (!File.Exists(fixture.HostRuntimeFixturePath)) throw new InvalidOperationException("The Desktop Host runtime fixture was not published.");
            return fixture;
        }
        catch
        {
            await fixture.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }

    private static string DefaultTestTempRoot() => Path.Combine(Path.GetTempPath(), TestFolderName);

    private static bool SameVolume(string left, string right) =>
        string.Equals(Path.GetPathRoot(Path.GetFullPath(left)), Path.GetPathRoot(Path.GetFullPath(right)), StringComparison.OrdinalIgnoreCase);

    private static async Task<string> BuildCanonicalProgramRootAsync()
    {
        if (Interlocked.Exchange(ref startupReaped, 1) == 0)
            _ = ReapStaleTestRoots(DefaultTestTempRoot());
        var prebuilt = Environment.GetEnvironmentVariable(PrebuiltGenerationRootEnvironmentVariable);
        if (!string.IsNullOrWhiteSpace(prebuilt)) return RequirePublishedGenerationRoot(prebuilt);
        var templateRoot = Path.Combine(DefaultTestTempRoot(), CanonicalFolderName, Guid.NewGuid().ToString("N"));
        var programRoot = Path.Combine(templateRoot, "Programs", "GameBuddy");
        Directory.CreateDirectory(templateRoot);
        WriteOwnerPidMarker(templateRoot);
        Volatile.Write(ref ownedCanonicalTemplateRoot, templateRoot);
        var script = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "host", "scripts", "build-desktop-launcher-test-generation.mjs"));
        var fixtureRuntimeRoot = Path.Combine(AppContext.BaseDirectory, "Fixtures", "ExactChildBootstrapFixture");
        if (!File.Exists(Path.Combine(fixtureRuntimeRoot, "node.exe")))
            throw new InvalidOperationException("The self-contained exact-child fixture was not published.");
        await RunHostPublisherAsync(script, programRoot, fixtureRuntimeRoot).ConfigureAwait(false);
        return programRoot;
    }

    internal readonly record struct StaleRootReapResult(int Examined, int Removed, int Spared);

    internal static void WriteOwnerPidMarker(string directoryPath)
    {
        long startTicks = GetCurrentProcessStartTimeUtcTicks();
        File.WriteAllText(Path.Combine(directoryPath, OwnerPidFileName), $"{Environment.ProcessId}\n{startTicks}\n");
    }

    /// <summary>
    /// Removes orphaned test fixture trees and cached `canonical-host-generation` builds whose owning process
    /// has exited (or unmarked legacy trees past <paramref name="fallbackMaxAge"/>), unlinking junctions first so
    /// linked targets remain untouched.
    /// </summary>
    internal static StaleRootReapResult ReapStaleTestRoots(
        string testTempRoot,
        Func<int, long?, bool>? isOwnerAlive = null,
        TimeSpan? fallbackMaxAge = null,
        DateTimeOffset? now = null)
    {
        if (!Directory.Exists(testTempRoot)) return new StaleRootReapResult(0, 0, 0);
        isOwnerAlive ??= IsProcessOwnerAlive;
        var effectiveMaxAge = fallbackMaxAge ?? LegacyOrphanMaxAge;
        var effectiveNow = now ?? DateTimeOffset.UtcNow;
        int examined = 0, removed = 0, spared = 0;

        foreach (var container in EnumerateContainers(testTempRoot))
        {
            IEnumerable<string> children;
            try { children = Directory.EnumerateDirectories(container); }
            catch { continue; }
            foreach (var child in children)
            {
                if (container == testTempRoot && string.Equals(Path.GetFileName(child), CanonicalFolderName, StringComparison.OrdinalIgnoreCase))
                    continue;
                examined++;
                if (ShouldReapDirectory(child, isOwnerAlive, effectiveMaxAge, effectiveNow))
                {
                    DeleteTreeWithJunctionUnlink(child);
                    if (!Directory.Exists(child)) removed++;
                    else spared++;
                }
                else
                {
                    spared++;
                }
            }
        }
        return new StaleRootReapResult(examined, removed, spared);
    }

    private static IEnumerable<string> EnumerateContainers(string testTempRoot)
    {
        yield return testTempRoot;
        var canonicalContainer = Path.Combine(testTempRoot, CanonicalFolderName);
        if (Directory.Exists(canonicalContainer)) yield return canonicalContainer;
    }

    private static bool ShouldReapDirectory(string directoryPath, Func<int, long?, bool> isOwnerAlive, TimeSpan maxAge, DateTimeOffset now)
    {
        var markerPath = Path.Combine(directoryPath, OwnerPidFileName);
        if (File.Exists(markerPath))
        {
            try
            {
                var lines = File.ReadAllLines(markerPath);
                if (lines.Length >= 1 && int.TryParse(lines[0].Trim(), out var pid))
                {
                    long? startTicks = lines.Length >= 2 && long.TryParse(lines[1].Trim(), out var parsedTicks) ? parsedTicks : null;
                    if (pid == Environment.ProcessId) return false;
                    return !isOwnerAlive(pid, startTicks);
                }
            }
            catch
            {
                return false;
            }
        }
        try { return now - new DateTimeOffset(Directory.GetLastWriteTimeUtc(directoryPath), TimeSpan.Zero) >= maxAge; }
        catch { return false; }
    }

    internal static bool IsProcessOwnerAlive(int pid, long? expectedStartTimeUtcTicks)
    {
        if (pid <= 0) return false;
        try
        {
            using var process = Process.GetProcessById(pid);
            if (process.HasExited) return false;
            if (expectedStartTimeUtcTicks is { } recorded && recorded > 0)
            {
                try
                {
                    if (process.StartTime.ToUniversalTime().Ticks != recorded) return false;
                }
                catch
                {
                    // Access denied checking another process's start time proves it is still running.
                    return true;
                }
            }
            return true;
        }
        catch (ArgumentException)
        {
            return false;
        }
        catch
        {
            return true;
        }
    }

    private static long GetCurrentProcessStartTimeUtcTicks()
    {
        try
        {
            using var current = Process.GetCurrentProcess();
            return current.StartTime.ToUniversalTime().Ticks;
        }
        catch
        {
            return 0;
        }
    }

    private static void DisposeOwnedCanonicalTemplateRoot()
    {
        var templateRoot = Interlocked.Exchange(ref ownedCanonicalTemplateRoot, null);
        if (string.IsNullOrWhiteSpace(templateRoot) || !Directory.Exists(templateRoot)) return;
        DeleteTreeWithJunctionUnlink(templateRoot, bestEffort: true);
    }

    private static void DeleteTreeWithJunctionUnlink(string rootPath, bool bestEffort = false)
    {
        try
        {
            UnlinkReparsePointsWithoutFollowing(rootPath);
            DeleteTreeWhenReleased(rootPath, recursive: true, bestEffort);
        }
        catch when (bestEffort)
        {
        }
    }

    private static void UnlinkReparsePointsWithoutFollowing(string directoryPath)
    {
        IEnumerable<string> subdirs;
        try { subdirs = Directory.EnumerateDirectories(directoryPath); }
        catch { return; }
        foreach (var sub in subdirs)
        {
            try
            {
                if ((File.GetAttributes(sub) & FileAttributes.ReparsePoint) != 0)
                {
                    Directory.Delete(sub, recursive: false);
                }
                else
                {
                    UnlinkReparsePointsWithoutFollowing(sub);
                }
            }
            catch
            {
            }
        }
    }

    /// <summary>Structural admission for a fixture generation root; every refusal names what is wrong.</summary>
    internal static string RequirePublishedGenerationRoot(string candidate)
    {
        if (string.IsNullOrWhiteSpace(candidate)) throw new InvalidOperationException("desktop_test_generation_fixture_path_empty");
        string root;
        try { root = Path.GetFullPath(candidate); }
        catch (Exception error) { throw new InvalidOperationException($"desktop_test_generation_fixture_path_invalid:{candidate}", error); }
        if (!File.Exists(Path.Combine(root, "current.json")))
            throw new InvalidOperationException($"desktop_test_generation_fixture_current_pointer_missing:{root}");
        var generationsRoot = Path.Combine(root, "generations");
        string[] generations = Directory.Exists(generationsRoot) ? Directory.GetDirectories(generationsRoot) : [];
        if (generations.Length != 1)
            throw new InvalidOperationException($"desktop_test_generation_fixture_generation_count:{generations.Length}");
        if (!File.Exists(Path.Combine(generations[0], "host-runtime-admission.json")))
            throw new InvalidOperationException($"desktop_test_generation_fixture_host_runtime_admission_missing:{generations[0]}");
        if (!File.Exists(Path.Combine(generations[0], "runtime", "node.exe")))
            throw new InvalidOperationException($"desktop_test_generation_fixture_runtime_missing:{generations[0]}");
        return root;
    }

    internal void ReplaceHostRuntimeWithFixture()
    {
        var sourceDirectory = Path.GetDirectoryName(HostRuntimeFixturePath)!;
        if (sourceDirectory is null || !Directory.Exists(sourceDirectory)) throw new InvalidOperationException("The Desktop Host runtime fixture was not published.");
        var destinationDirectory = Path.GetDirectoryName(ExactChildRuntimePath)!;
        // The fixture is a self-contained managed runtime image: the runtime/
        // directory must receive the entire publish closure (hostfxr, coreclr,
        // hostpolicy and the framework DLLs) so the renamed node.exe can start.
        foreach (var sourceFile in Directory.EnumerateFiles(sourceDirectory))
            PlaceFixtureFile(sourceFile, Path.Combine(destinationDirectory, Path.GetFileName(sourceFile)));
        // The replacement node.exe is the managed fixture host; it is always
        // run through the hostfxr apphost of the fixture pair.
        PlaceFixtureFile(Path.Combine(sourceDirectory, "DesktopHostRuntimeFixture.exe"), ExactChildRuntimePath);
        foreach (var extension in new[] { ".dll", ".deps.json", ".runtimeconfig.json" })
        {
            var source = Path.Combine(sourceDirectory, "DesktopHostRuntimeFixture" + extension);
            var destination = Path.Combine(destinationDirectory, "node" + extension);
            if (source != destination) PlaceFixtureFile(source, destination);
        }
        var admissionPath = Path.Combine(GenerationRoot, "host-runtime-admission.json");
        using var admission = JsonDocument.Parse(File.ReadAllBytes(admissionPath));
        var properties = admission.RootElement.EnumerateObject().ToDictionary(property => property.Name, property => property.Value.Clone(), StringComparer.Ordinal);
        properties["runtimeSha256"] = JsonDocument.Parse($"\"{DigestFile(ExactChildRuntimePath)}\"").RootElement.Clone();
        File.WriteAllText(admissionPath, JsonSerializer.Serialize(properties) + "\n");
        var admissionDigest = DigestFile(admissionPath);
        var pointerPath = Path.Combine(ProgramRoot, "current.json");
        using var pointer = JsonDocument.Parse(File.ReadAllBytes(pointerPath));
        var pointerProperties = pointer.RootElement.EnumerateObject().ToDictionary(property => property.Name, property => property.Value.Clone(), StringComparer.Ordinal);
        pointerProperties["runtimeAdmissionSha256"] = JsonDocument.Parse($"\"{admissionDigest}\"").RootElement.Clone();
        File.WriteAllText(pointerPath, JsonSerializer.Serialize(pointerProperties) + "\n");
    }

    private static string DigestFile(string path) => Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path))).ToLowerInvariant();

    private static void PlaceFixtureFile(string source, string destination)
    {
        if (File.Exists(destination)) File.Delete(destination);
        if (!TryCreateHardLink(destination, source)) File.Copy(source, destination);
    }

    internal void ReplaceGenerationsWithJunction()
    {
        var generations = Path.Combine(ProgramRoot, "generations");
        var replacement = Path.Combine(root, "self-consistent-generations");
        Directory.Move(generations, replacement);
        generationsJunction = generations;
        generationsTarget = replacement;
        using var process = Process.Start(new ProcessStartInfo("cmd.exe", $"/d /c mklink /J \"{generations}\" \"{replacement}\"")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
        }) ?? throw new InvalidOperationException("Could not create generations junction.");
        process.WaitForExit();
        if (process.ExitCode != 0) throw new InvalidOperationException("Could not create generations junction.");
    }

    private static int CopyDirectory(string source, string destination, CopyPolicy policy, string relative, List<string> junctions)
    {
        Directory.CreateDirectory(destination);
        var hardLinked = 0;
        foreach (var file in Directory.EnumerateFiles(source))
        {
            var name = Path.GetFileName(file);
            var path = Path.Combine(destination, name);
            var childRelative = relative.Length == 0 ? name : Path.Combine(relative, name);
            if (CanHardLink(policy, childRelative) && TryCreateHardLink(path, file)) hardLinked++;
            else File.Copy(file, path);
        }
        foreach (var directory in Directory.EnumerateDirectories(source))
        {
            var name = Path.GetFileName(directory);
            var childRelative = relative.Length == 0 ? name : Path.Combine(relative, name);
            var destinationDirectory = Path.Combine(destination, name);
            if (CanJunctionDirectory(policy, childRelative) && TryCreateJunction(destinationDirectory, directory))
            {
                junctions.Add(destinationDirectory);
                continue;
            }
            hardLinked += CopyDirectory(directory, destinationDirectory, policy, childRelative, junctions);
        }
        return hardLinked;
    }

    internal static int CopyTreeForTesting(string source, string destination, CopyPolicy policy) =>
        CopyDirectory(source, destination, policy, "", []);

    internal static int CopyHandshakeTreeForTesting(string source, string destination) =>
        CopyDirectory(source, destination, CopyPolicy.Handshake, "", []);

    private static bool CanHardLink(CopyPolicy policy, string relative)
    {
        if (policy == CopyPolicy.Full) return false;
        var parts = relative.Split([Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar], StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length < 3 || !string.Equals(parts[0], "generations", StringComparison.Ordinal)) return false;
        if (policy == CopyPolicy.Mutation)
            return string.Equals(parts[2], "node_modules", StringComparison.Ordinal)
                || string.Equals(parts[2], "native", StringComparison.Ordinal);
        var inner = string.Join('/', parts.Skip(2));
        return !(string.Equals(inner, "host-runtime-admission.json", StringComparison.Ordinal)
            || string.Equals(inner, "voice-gateway-admission.json", StringComparison.Ordinal)
            || string.Equals(inner, "production-inventory.json", StringComparison.Ordinal)
            || inner.StartsWith("runtime/", StringComparison.Ordinal));
    }

    private static bool CanJunctionDirectory(CopyPolicy policy, string relative)
    {
        if (policy == CopyPolicy.Full) return false;
        var parts = relative.Split([Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar], StringSplitOptions.RemoveEmptyEntries);
        return parts.Length == 3 && string.Equals(parts[0], "generations", StringComparison.Ordinal) && string.Equals(parts[2], "node_modules", StringComparison.Ordinal);
    }

    private static bool TryCreateJunction(string linkPath, string targetPath)
    {
        try
        {
            using var process = Process.Start(new ProcessStartInfo("cmd.exe", $"/d /c mklink /J \"{linkPath}\" \"{targetPath}\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            });
            if (process is null) return false;
            process.WaitForExit();
            if (process.ExitCode == 0) return true;
            if (Directory.Exists(linkPath)) Directory.Delete(linkPath, recursive: false);
            return false;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            return false;
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateHardLinkW(string fileName, string existingFileName, IntPtr securityAttributes);

    private static bool TryCreateHardLink(string linkPath, string existingPath)
    {
        if (!OperatingSystem.IsWindows()) return false;
        try { return CreateHardLinkW(linkPath, existingPath, IntPtr.Zero); }
        catch (Exception error) when (error is DllNotFoundException or EntryPointNotFoundException) { return false; }
    }

    private static async Task RunHostPublisherAsync(string script, string outputRoot, string fixtureRuntimeRoot)
    {
        var start = new ProcessStartInfo(TestNodeRuntime.ResolveExecutable())
        {
            WorkingDirectory = Path.GetDirectoryName(script)!,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        start.ArgumentList.Add(script);
        start.ArgumentList.Add(outputRoot);
        start.ArgumentList.Add(fixtureRuntimeRoot);
        using var process = Process.Start(start) ?? throw new InvalidOperationException("Could not start the canonical Host production artifact publisher.");
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromMinutes(15)).ConfigureAwait(false); }
        catch (TimeoutException) { try { process.Kill(entireProcessTree: true); } catch { } throw new InvalidOperationException("The canonical Host production artifact publisher timed out."); }
        if (process.ExitCode != 0) throw new InvalidOperationException($"The canonical Host production artifact publisher failed: {await stderr.ConfigureAwait(false)}");
        _ = await stdout.ConfigureAwait(false);
        _ = await stderr.ConfigureAwait(false);
    }

    public ValueTask DisposeAsync()
    {
        foreach (var junction in junctions) DeleteTreeWhenReleased(junction, recursive: false);
        junctions.Clear();
        if (generationsJunction is not null) DeleteTreeWhenReleased(generationsJunction, recursive: false);
        if (generationsTarget is not null) DeleteTreeWhenReleased(generationsTarget, recursive: true);
        DeleteTreeWhenReleased(root, recursive: true);
        return ValueTask.CompletedTask;
    }

    private static void DeleteTreeWhenReleased(string path, bool recursive, bool bestEffort = false)
    {
        var deadline = bestEffort ? DateTimeOffset.UtcNow + TimeSpan.FromMilliseconds(250) : DateTimeOffset.UtcNow + TimeSpan.FromSeconds(5);
        while (Directory.Exists(path))
        {
            try
            {
                Directory.Delete(path, recursive);
                return;
            }
            catch (Exception error) when ((error is IOException or UnauthorizedAccessException) && DateTimeOffset.UtcNow < deadline)
            {
                Thread.Sleep(25);
            }
            catch when (bestEffort)
            {
                return;
            }
        }
    }
}

using System.IO.Compression;
using System.Reflection;
using System.Text;

namespace GameBuddy.Setup;

/// <summary>
/// The per-user installer. It is the only thing besides its own uninstaller that
/// writes the product registration, and the only thing that lays a generation
/// payload into the program root. It never needs elevation: everything it owns
/// lives under the current user's LocalApplicationData and current-user registry.
/// </summary>
internal static class Program
{
    private const string EmbeddedPayloadResourceName = "payload.zip";

    // The installed uninstaller has to run on its own, from the program root, with no Setup
    // beside it. A self-contained single-file Release build IS one image, so the set is
    // whichever of these the build produced: the apphost plus assembly set of a
    // framework-dependent build, or the single self-contained executable.
    private static readonly string[] UninstallerExecutableSet =
    [
        "GameBuddy.Setup.exe",
        "GameBuddy.Setup.dll",
        "GameBuddy.Setup.deps.json",
        "GameBuddy.Setup.runtimeconfig.json",
    ];

    private static int Main(string[] args)
    {
        try
        {
            var request = SetupRequest.Parse(args);
            var layout = SetupLayout.Resolve(request.LocalApplicationData);
            if (request.Operation == SetupOperation.Install)
            {
                Install(layout, request);
            }
            else
            {
                Uninstall(layout, request);
            }

            Console.WriteLine(SetupOutcome.Code(SetupFailure.None));
            return 0;
        }
        catch (SetupException exception)
        {
            Console.Error.WriteLine(SetupOutcome.Code(exception.Failure));
            if (exception.Detail is not null)
            {
                Console.Error.WriteLine(exception.Detail);
            }

            return 1;
        }
        catch (Exception)
        {
            // An unexpected failure is still a failed setup. The runtime's own report would be a
            // stack trace carrying installed paths, so it is replaced by one bounded code.
            //
            // The code is `installer_failed`, not a named cause: this used to reuse
            // `payload_unavailable`, so an uninstall that could not delete its own program root
            // reported a payload problem - a cause that names the wrong layer and sends the reader
            // looking at the archive instead of at the file lock.
            Console.Error.WriteLine(SetupOutcome.Code(SetupFailure.Unhandled));
            return 1;
        }
    }

    private static void Install(SetupLayout layout, SetupRequest request)
    {
        RefuseWhenProductRunning(layout);

        // A previous removal marker outside the program root is stale the moment a new program
        // root is laid down; read it first so an interrupted removal is not mistaken for either a
        // completed one or a removal that never ran.
        if (ReadRemovalMarker(layout) != RemovalOutcome.None)
        {
            Console.WriteLine($"previous_removal:{(PreviousRemovalIncomplete(layout) ? "incomplete" : "complete")}");
        }

        try
        {
            File.Delete(RemovalMarkerPath(layout));
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            // A leftover marker cannot change what this install writes, so it never fails one.
        }

        LayPayloadIntoProgramRoot(OpenPayload(), layout);
        InstallUninstaller(layout);
        SetupRegistration.Write(layout, request.DisplayVersion ?? CurrentDisplayVersion());
        // Last, and never a precondition: the product is installed and registered by the
        // three steps above, so a desktop folder this process cannot write leaves the player
        // with a working install reachable from Start rather than a half-finished setup.
        DesktopShortcut.TryCreate(
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            Path.Combine(layout.ProgramRoot, SetupLayout.LauncherEntryRelativePath),
            layout.ProgramRoot);
    }

    /// <summary>
    /// The one precondition the install has, and it runs before the first write: the install
    /// overwrites the generation the pointer names, deletes the generations the payload does not
    /// carry, and copies the uninstaller over the one already there. Windows refuses to replace
    /// or delete a file a process has loaded, and that refusal used to arrive after the first
    /// generation directory had already been deleted - a half-updated install and a code that
    /// named the archive instead of the lock.
    /// </summary>
    internal static void RefuseWhenProductRunning(SetupLayout layout)
    {
        var running = RunningProductInstances.Detect(layout);
        if (running.Count == 0)
        {
            return;
        }

        throw new SetupException(
            SetupFailure.ProductRunning,
            $"Close GameBuddy ({string.Join(", ", running.Distinct(StringComparer.OrdinalIgnoreCase))}) and run Setup again. Nothing was changed.");
    }

    /// <summary>
    /// The half of the install that is the payload's own contract with the program root:
    /// lay the archive down, then require the result to be one the launcher can admit. It
    /// is separated from the registration and the uninstaller copy because those two write
    /// the current user's registry and copy this process's own image, while this half runs
    /// against a scratch root and a synthetic archive - the case the project's
    /// <c>InternalsVisibleTo</c> seam exists for.
    /// </summary>
    internal static void LayPayloadIntoProgramRoot(Stream payload, SetupLayout layout)
    {
        // The ancestors are established first so a reparse point anywhere on the
        // fixed layout is refused before anything is written.
        layout.EnsureOrdinaryAncestors(layout.ProgramRoot);
        Directory.CreateDirectory(layout.ProgramRoot);
        if (!GameBuddy.Release.CurrentUserDirectoryOwnership.EnsureCurrentUserOwner(layout.ProgramRoot))
        {
            throw new SetupException(SetupFailure.ProgramRootUnavailable);
        }
        ExtractPayload(payload, layout.ProgramRoot);
        VerifyInstalledProgramRoot(layout.ProgramRoot);
        // Last, and only after verification: the record names the release whose files are actually there, and an update
        // check has nothing to compare without it.
        InstalledReleaseRecord.Write(layout.ProgramRoot);
    }

    private static void Uninstall(SetupLayout layout, SetupRequest request)
    {
        RefuseWhenProductRunning(layout);
        DesktopShortcut.Remove(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
        // Which branch is chosen decides whether the program root can be removed at all, and the
        // two branches used to be indistinguishable from outside: the scheduled one reported the
        // same `installer_ok` whether or not its child ever ran. Naming it on stdout makes the
        // uninstall's own account checkable, and costs nothing a player would notice.
        var runningFromProgramRoot = SetupLayout.IsRunningFrom(layout.ProgramRoot);
        Console.WriteLine($"uninstall_strategy:{(runningFromProgramRoot ? "scheduled" : "synchronous")}");
        layout.WriteBranchDiagnostics();
        if (runningFromProgramRoot)
        {
            // The uninstaller cannot delete the directory it is executing from.
            // It stages the removal and hands it to the command processor, which
            // runs after this process has exited.
            ScheduleProgramRootRemoval(layout, request);
        }
        else
        {
            RemoveProgramRoot(layout, request);
            ClearRemovalMarker(layout);
        }

        // Registration goes first in every case: a launcher that finds a program
        // root without a registration fails closed, which is the safe direction.
        SetupRegistration.Remove();
    }

    private static void RemoveProgramRoot(SetupLayout layout, SetupRequest request)
    {
        if (!Directory.Exists(layout.ProgramRoot))
        {
            return;
        }

        try
        {
            DeleteTreeIfPresent(layout.ProgramRoot);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            throw new SetupException(SetupFailure.UninstallUnavailable);
        }

        RemoveDisposableRoots(layout, request);
    }

    private static void ScheduleProgramRootRemoval(SetupLayout layout, SetupRequest request)
    {
        var roots = DisposableRootArguments(layout, request).Where(Directory.Exists).ToArray();
        if (roots.Length == 0)
        {
            return;
        }

        // The removal is done by a detached helper, because this process cannot delete the
        // directory it is executing from. The helper outlives Setup, waits for this process to
        // exit, removes each root with the same reparse-point guard as DeleteTreeIfPresent, and
        // records `removed` only after verifying every root is gone. The marker is written as
        // `pending` before the hand-off so a helper that never runs (or dies) is distinguishable
        // from one that finished.
        var marker = RemovalMarkerPath(layout);
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(marker)!);
            WriteRemovalMarker(marker, RemovalOutcome.Pending, roots);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            throw new SetupException(SetupFailure.UninstallUnavailable);
        }

        var start = BuildScheduledRemovalStart(roots, marker, Environment.ProcessId);
        try
        {
            System.Diagnostics.Process.Start(start)?.Dispose();
        }
        catch (Exception exception) when (
            exception is InvalidOperationException
                or System.ComponentModel.Win32Exception
                or IOException
                or UnauthorizedAccessException)
        {
            TryWriteRemovalMarker(marker, RemovalOutcome.Incomplete, roots);
            throw new SetupException(SetupFailure.UninstallUnavailable);
        }
    }

    internal enum RemovalOutcome
    {
        None,
        Pending,
        Completed,
        Incomplete,
    }

    internal static System.Diagnostics.ProcessStartInfo BuildScheduledRemovalStart(
        IReadOnlyList<string> roots,
        string markerPath,
        int waitForProcessId)
    {
        var script = BuildScheduledRemovalScript(roots, markerPath, waitForProcessId);
        return BuildPowerShellStart(script);
    }

    internal static string BuildScheduledRemovalScript(
        IReadOnlyList<string> roots,
        string markerPath,
        int waitForProcessId)
    {
        var rootLiterals = string.Join(", ", roots.Select(QuotePowerShellLiteral));
        var markerLiteral = QuotePowerShellLiteral(markerPath);
        return $$"""
            $ErrorActionPreference = 'Stop'
            function Test-RootPresent([string]$path) {
                try { return ($null -ne (Get-Item -LiteralPath $path -Force -ErrorAction Stop)) } catch { return $false }
            }
            function Remove-Root([string]$root) {
                if (-not (Test-RootPresent $root)) { return $true }
                for ($attempt = 0; $attempt -lt 5; $attempt++) {
                    try {
                        $item = Get-Item -LiteralPath $root -Force
                        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                            [IO.Directory]::Delete($root, $false)
                        } else {
                            [IO.Directory]::Delete($root, $true)
                        }
                    } catch { }
                    if (-not (Test-RootPresent $root)) {
                        $parent = [IO.Path]::GetDirectoryName($root)
                        while ($parent -and [IO.Directory]::Exists($parent)) {
                            try {
                                $entries = [IO.Directory]::EnumerateFileSystemEntries($parent).GetEnumerator()
                                $hasEntries = $entries.MoveNext()
                                $entries.Dispose()
                                if ($hasEntries) { break }
                                [IO.Directory]::Delete($parent, $false)
                            } catch { break }
                            $parent = [IO.Path]::GetDirectoryName($parent)
                        }
                        return $true
                    }
                    if ($attempt -lt 4) { Start-Sleep -Milliseconds (100 * (1 -shl $attempt)) }
                }
                return $false
            }
            $waitFor = {{waitForProcessId}}
            if ($waitFor -gt 0) {
                $waited = $null
                try { $waited = [Diagnostics.Process]::GetProcessById($waitFor) } catch { }
                if ($null -ne $waited) {
                    try { [void]$waited.WaitForExit(30000) } finally { $waited.Dispose() }
                    Start-Sleep -Milliseconds 150
                }
            }
            $roots = @({{rootLiterals}})
            $failed = @()
            foreach ($root in $roots) {
                if (-not (Remove-Root $root)) { $failed += $root }
            }
            $marker = {{markerLiteral}}
            $markerDirectory = [IO.Path]::GetDirectoryName($marker)
            if ($markerDirectory -and -not [IO.Directory]::Exists($markerDirectory)) {
                [void][IO.Directory]::CreateDirectory($markerDirectory)
            }
            if ($failed.Count -eq 0) {
                [IO.File]::WriteAllText($marker, "removed`n" + ($roots -join "`n"))
            } else {
                [IO.File]::WriteAllText($marker, "incomplete`n" + ($failed -join "`n"))
            }
            """;
    }

    internal static string QuotePowerShellLiteral(string value) => $"'{value.Replace("'", "''")}'";

    private static System.Diagnostics.ProcessStartInfo BuildPowerShellStart(string script)
    {
        var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
        return new System.Diagnostics.ProcessStartInfo(
            PowerShellExecutablePath(),
            $"-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {encoded}")
        {
            CreateNoWindow = true,
            UseShellExecute = true,
            WindowStyle = System.Diagnostics.ProcessWindowStyle.Hidden,
        };
    }

    internal static string PowerShellExecutablePath() =>
        Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");

    /// <summary>
    /// Where a scheduled removal records its outcome. It lives outside the program root, because
    /// the program root is what the removal deletes.
    /// </summary>
    internal static string RemovalMarkerPath(SetupLayout layout) =>
        Path.Combine(layout.LocalApplicationData, "GameBuddy", "uninstall-removal-complete.txt");

    internal static RemovalOutcome ReadRemovalMarker(SetupLayout layout)
    {
        try
        {
            var marker = RemovalMarkerPath(layout);
            if (!File.Exists(marker))
            {
                return RemovalOutcome.None;
            }

            var first = File.ReadLines(marker).FirstOrDefault()?.Trim();
            return first switch
            {
                "removed" => RemovalOutcome.Completed,
                "pending" => RemovalOutcome.Pending,
                "incomplete" => RemovalOutcome.Incomplete,
                _ => RemovalOutcome.Incomplete,
            };
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return RemovalOutcome.Incomplete;
        }
    }

    internal static bool PreviousRemovalIncomplete(SetupLayout layout)
    {
        var outcome = ReadRemovalMarker(layout);
        if (outcome == RemovalOutcome.None)
        {
            return false;
        }

        return outcome != RemovalOutcome.Completed || Directory.Exists(layout.ProgramRoot);
    }

    private static void WriteRemovalMarker(string marker, RemovalOutcome outcome, IEnumerable<string> roots)
    {
        var lines = new List<string> { RemovalToken(outcome) };
        lines.AddRange(roots);
        File.WriteAllLines(marker, lines);
    }

    private static void TryWriteRemovalMarker(string marker, RemovalOutcome outcome, IEnumerable<string> roots)
    {
        try
        {
            WriteRemovalMarker(marker, outcome, roots);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
        }
    }

    private static string RemovalToken(RemovalOutcome outcome) => outcome switch
    {
        RemovalOutcome.Pending => "pending",
        RemovalOutcome.Completed => "removed",
        RemovalOutcome.Incomplete => "incomplete",
        _ => throw new ArgumentOutOfRangeException(nameof(outcome)),
    };

    private static void ClearRemovalMarker(SetupLayout layout)
    {
        try
        {
            File.Delete(RemovalMarkerPath(layout));
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
        }
    }

    private static void RemoveDisposableRoots(SetupLayout layout, SetupRequest request)
    {
        foreach (var root in DisposableRootArguments(layout, request).Skip(1))
        {
            DeleteTreeIfPresent(root);
        }
    }

    /// <summary>
    /// The preserve/purge policy: the first entry is the program root, which always
    /// goes. <c>operational</c> and <c>presentation</c> are disposable and always
    /// go. Durable <c>data</c> is preserved unless the caller asks for a purge.
    /// </summary>
    private static IEnumerable<string> DisposableRootArguments(SetupLayout layout, SetupRequest request)
    {
        yield return layout.ProgramRoot;
        yield return layout.OperationalRoot;
        yield return layout.PresentationRoot;
        if (request.PurgeData)
        {
            yield return layout.DataRoot;
        }
    }

    private static void DeleteTreeIfPresent(string path)
    {
        if (!Directory.Exists(path))
        {
            return;
        }

        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
        {
            // Never follow a link out of the fixed layout.
            Directory.Delete(path, recursive: false);
            return;
        }

        Directory.Delete(path, recursive: true);
        PruneEmptyParents(Path.GetDirectoryName(path));
    }

    private static void PruneEmptyParents(string? directory)
    {
        while (!string.IsNullOrEmpty(directory) && Directory.Exists(directory))
        {
            try
            {
                if (Directory.EnumerateFileSystemEntries(directory).Any())
                {
                    return;
                }

                Directory.Delete(directory, recursive: false);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                return;
            }

            directory = Path.GetDirectoryName(directory);
        }
    }

    private static void InstallUninstaller(SetupLayout layout)
    {
        var running = Environment.ProcessPath
            ?? throw new SetupException(SetupFailure.UninstallUnavailable);
        var target = layout.UninstallerPath;
        var source = Path.GetDirectoryName(running)
            ?? throw new SetupException(SetupFailure.UninstallUnavailable);
        if (StringComparer.OrdinalIgnoreCase.Equals(Path.GetFullPath(running), Path.GetFullPath(target)))
        {
            // Already executing from the installed uninstaller location: copying a
            // running image onto itself would fail.
            return;
        }

        var targetDirectory = Path.GetDirectoryName(target)!;
        Directory.CreateDirectory(targetDirectory);
        // The uninstaller must run on its own from the program root, without the Setup that
        // installed it and without any repository checkout. Which files that takes depends on
        // how this build was produced: a self-contained single-file Release is one image, while
        // a framework-dependent build is an apphost plus its assembly and configuration.
        //
        // The executable is required; the rest are copied only when this build emitted them.
        // Requiring the whole set would make a correct single-file Release fail its own install,
        // and requiring only the executable would ship an uninstaller that cannot start on the
        // framework-dependent builds the tests use.
        foreach (var file in UninstallerExecutableSet)
        {
            var sourceFile = Path.Combine(source, file);
            if (!File.Exists(sourceFile))
            {
                if (StringComparer.Ordinal.Equals(file, "GameBuddy.Setup.exe"))
                {
                    throw new SetupException(SetupFailure.UninstallUnavailable);
                }

                continue;
            }

            var targetFile = Path.Combine(targetDirectory, file);
            if (StringComparer.OrdinalIgnoreCase.Equals(Path.GetFullPath(sourceFile), Path.GetFullPath(targetFile)))
            {
                continue;
            }

            File.Copy(sourceFile, targetFile, overwrite: true);
        }
    }

    private static Stream OpenPayload()
    {
        var stream = typeof(Program).Assembly.GetManifestResourceStream(EmbeddedPayloadResourceName);
        return stream ?? throw new SetupException(SetupFailure.PayloadUnavailable);
    }

    /// <summary>
    /// Lays the embedded payload into the program root. Generations are immutable:
    /// the payload is the complete set of generations that may remain installed, so
    /// a generation the payload does not contain is removed rather than left to be
    /// selected by a stale pointer.
    /// </summary>
    private static void ExtractPayload(Stream payload, string programRoot)
    {
        var generationsRoot = Path.Combine(programRoot, SetupLayout.GenerationsDirectoryName);
        var staged = new List<string>();
        // Read before extraction: the payload carries the new pointer and overwrites it entry by entry.
        var pointerPath = Path.Combine(programRoot, SetupLayout.PointerFileName);
        byte[]? previousPointer = File.Exists(pointerPath) ? File.ReadAllBytes(pointerPath) : null;
        var previousGeneration = InstalledGenerationRetention.ReadGeneration(previousPointer);
        using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
        {
            foreach (var entry in archive.Entries)
            {
                if (entry.FullName.EndsWith('/'))
                {
                    continue;
                }

                var target = SafeTarget(programRoot, entry.FullName);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                entry.ExtractToFile(target, overwrite: true);
                if (target.StartsWith(generationsRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                {
                    var relative = Path.GetRelativePath(generationsRoot, target);
                    var generation = relative.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)[0];
                    if (!staged.Contains(generation, StringComparer.Ordinal))
                    {
                        staged.Add(generation);
                    }
                }
            }
        }

        if (!Directory.Exists(generationsRoot))
        {
            return;
        }

        // One generation back survives the prune, so a release that fails to start is recoverable. Everything older is
        // still removed: two generations are enough to step back once.
        var keep = InstalledGenerationRetention.GenerationToKeep(previousGeneration, staged);
        foreach (var existing in Directory.GetDirectories(generationsRoot))
        {
            var name = Path.GetFileName(existing);
            if (staged.Contains(name, StringComparer.Ordinal)) continue;
            if (keep is not null && string.Equals(name, keep, StringComparison.Ordinal)) continue;
            Directory.Delete(existing, recursive: true);
        }

        InstalledGenerationRetention.WriteRollbackPointer(
            programRoot, previousPointer, previousGeneration, staged, generationsRoot);
    }

    private static string SafeTarget(string programRoot, string entryName)
    {
        var target = Path.GetFullPath(Path.Combine(programRoot, entryName.Replace('/', Path.DirectorySeparatorChar)));
        if (!target.StartsWith(Path.TrimEndingDirectorySeparator(programRoot) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
        {
            throw new SetupException(SetupFailure.PayloadUnavailable);
        }

        return target;
    }

    /// <summary>
    /// The installed program root must be one the launcher can admit. A payload
    /// that is missing its pointer or the generation the pointer names is refused
    /// instead of being registered, so the installer never leaves a machine in a
    /// state where the product entry fails closed for a reason the player cannot act on.
    /// </summary>
    private static void VerifyInstalledProgramRoot(string programRoot)
    {
        var pointer = Path.Combine(programRoot, SetupLayout.PointerFileName);
        if (!File.Exists(pointer))
        {
            throw new SetupException(SetupFailure.PayloadUnavailable);
        }

        string? generation;
        try
        {
            using var document = System.Text.Json.JsonDocument.Parse(File.ReadAllText(pointer));
            var root = document.RootElement;
            if (root.ValueKind != System.Text.Json.JsonValueKind.Object ||
                !root.TryGetProperty("schema", out var schema) ||
                !StringComparer.Ordinal.Equals(schema.GetString(), SetupLayout.PointerSchema) ||
                !root.TryGetProperty("generation", out var generationValue))
            {
                throw new SetupException(SetupFailure.PayloadUnavailable);
            }

            generation = generationValue.GetString();
        }
        catch (System.Text.Json.JsonException)
        {
            throw new SetupException(SetupFailure.PayloadUnavailable);
        }

        if (string.IsNullOrWhiteSpace(generation) || generation.Contains("..", StringComparison.Ordinal) ||
            generation.Contains('/', StringComparison.Ordinal) || generation.Contains('\\', StringComparison.Ordinal))
        {
            throw new SetupException(SetupFailure.PayloadUnavailable);
        }

        var generationRoot = Path.Combine(programRoot, SetupLayout.GenerationsDirectoryName, generation);
        if (!Directory.Exists(generationRoot))
        {
            throw new SetupException(SetupFailure.PayloadUnavailable);
        }

        // The pointer and its generation are what the launcher SELECTS; the launcher itself is
        // what the player double-clicks, and the registration this install writes names the
        // program root as the product's install location. A payload holding a generation but no
        // launcher entry - the shape a bare generation root has, which is what this build's
        // payload default used to name - would register an entry that can never start, for a
        // reason the player cannot act on. So the entry is required here, not at launch.
        if (!File.Exists(Path.Combine(programRoot, SetupLayout.LauncherEntryRelativePath)))
        {
            throw new SetupException(SetupFailure.PayloadUnavailable);
        }
    }

    private static string CurrentDisplayVersion()
    {
        var informational = typeof(Program).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        if (!string.IsNullOrWhiteSpace(informational))
        {
            var plus = informational.IndexOf('+');
            return plus < 0 ? informational : informational[..plus];
        }

        return typeof(Program).Assembly.GetName().Version?.ToString() ?? "0.0.0";
    }
}

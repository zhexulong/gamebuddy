using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using System.Text;

namespace GameBuddy.Desktop;

/// <summary>
/// The install half of an update: download, verify, stage, hand off.
///
/// It exists because the only thing vouching for these bytes is TLS to the host the manifest names - so the four things that
/// make that anchor real are the whole implementation, not decoration:
///
///   1. the download may not leave the repository the manifest names, and a redirect is refused rather than followed (a hop is
///      exactly where a pinned URL stops meaning what it says);
///   2. the installer's SHA-256 is checked before anything is executed, which also catches a truncated file from a dropped
///      connection and a stale edge-cached object;
///   3. the bytes land in a temporary file beside their final path and are renamed into place only after verification, so a
///      half-written binary is never executable and never has the executable's name;
///   4. only a strictly greater version is installed, so an old manifest replayed at the player cannot silently downgrade the
///      product.
///
/// The hand-off is a delayed launch rather than a direct one: the installer refuses to run while the product runs
/// (`installer_product_running`), and this process *is* the product. So the launcher starts the installer after it exits and
/// says so, instead of fighting its own guard.
/// </summary>
internal static class UpdateInstaller
{
    internal enum Outcome
    {
        Staged,
        NotNewer,
        Unusable,
        DownloadFailed,
        DigestMismatch,
        StagingFailed,
    }

    internal sealed record Result(
        Outcome Outcome,
        string? StagedPath = null,
        string? Version = null,
        string? Reason = null);

    private const string StagingDirectoryName = ".updates";
    private const string ActiveMarkerFileName = ".update-active";
    private const string InstallerFileName = "GameBuddy.Setup.exe";

    /// <summary>
    /// The explicit updater-active marker published before the first network request and removed on every exit.
    /// A temporary-data clear reads its presence as an update in flight even before `.updates` exists.
    /// </summary>
    internal static string ActiveMarkerPath(string programRoot) => Path.Combine(programRoot, ActiveMarkerFileName);

    /// <summary>Any redirect at all is a refusal: the pinned URL is the anchor, and a hop is where it stops holding.</summary>
    internal static bool IsRedirect(HttpStatusCode status) => (int)status is >= 300 and < 400;

    /// <summary>
    /// Compares a downloaded body with what the manifest promised. Pure, so the two ways an update can be wrong - a truncated
    /// file and a substituted one - are testable without a network.
    /// </summary>
    internal static bool Matches(ReadOnlySpan<byte> body, long expectedBytes, string expectedSha256, out string reason)
    {
        if (body.Length != expectedBytes)
        {
            reason = $"length:{body.Length}!={expectedBytes}";
            return false;
        }

        var digest = Convert.ToHexString(SHA256.HashData(body)).ToLowerInvariant();
        if (!string.Equals(digest, expectedSha256, StringComparison.Ordinal))
        {
            reason = "sha256";
            return false;
        }

        reason = string.Empty;
        return true;
    }

    /// <summary>
    /// Downloads, verifies, stages and hands off. `source` is a manifest path or an `https:` URL for the manifest itself.
    /// </summary>
    /// <param name="download">
    /// The network, as a boundary this code does not own. Production passes null and gets the pinned HTTP client; a test passes
    /// the bytes, because the manifest validation already forbids a `file:` URL for the installer itself and weakening that to
    /// test the download would trade a real guarantee for a test.
    /// </param>
    /// <param name="handOff">How the staged installer is started; production passes null.</param>
    internal static async Task<Result> ApplyAsync(
        string programRoot,
        string source,
        CancellationToken cancellationToken,
        Func<string, Task<byte[]?>>? download = null,
        Action<string>? handOff = null)
    {
        var markerPath = ActiveMarkerPath(programRoot);
        if (File.Exists(markerPath))
        {
            return new Result(Outcome.StagingFailed, Reason: "update_already_active");
        }

        var markerCreated = false;
        try
        {
            try
            {
                await using var stream = new FileStream(markerPath, FileMode.CreateNew, FileAccess.Write, FileShare.Read);
                markerCreated = true;
                var marker = new UTF8Encoding(false).GetBytes($"{{\"schema\":\"gamebuddy-update-active/v1\",\"pid\":{Environment.ProcessId}}}\n");
                await stream.WriteAsync(marker, cancellationToken).ConfigureAwait(false);
            }
            catch (IOException)
            {
                return new Result(Outcome.StagingFailed, Reason: File.Exists(markerPath) ? "update_already_active" : "updater_marker_unwritable");
            }
            catch (UnauthorizedAccessException)
            {
                return new Result(Outcome.StagingFailed, Reason: "updater_marker_unwritable");
            }

            var check = await UpdateCheck.CheckAsync(programRoot, source, cancellationToken).ConfigureAwait(false);
            switch (check.Verdict)
            {
                case UpdateCheck.Verdict.Available:
                    break;
                case UpdateCheck.Verdict.UpToDate:
                    // Pillar 4: nothing here installs a version that is not strictly newer.
                    return new Result(Outcome.NotNewer, Version: check.AvailableVersion, Reason: "not_newer");
                default:
                    return new Result(Outcome.Unusable, Reason: check.Reason ?? check.Verdict.ToString());
            }

            if (!ReleaseManifest.TryParse(await ReadSourceAsync(source, cancellationToken).ConfigureAwait(false) ?? [], out var manifest, out var manifestReason))
            {
                return new Result(Outcome.Unusable, Reason: manifestReason);
            }

            byte[]? body;
            try
            {
                body = await (download ?? (url => DownloadAsync(url, cancellationToken)))(manifest.DownloadUrl).ConfigureAwait(false);
            }
            catch (HttpRequestException exception)
            {
                return new Result(Outcome.DownloadFailed, Version: manifest.Version, Reason: exception.Message);
            }

            if (body is null) return new Result(Outcome.DownloadFailed, Version: manifest.Version, Reason: "unreachable");

            if (!Matches(body, manifest.InstallerBytes, manifest.InstallerSha256, out var mismatch))
            {
                return new Result(Outcome.DigestMismatch, Version: manifest.Version, Reason: mismatch);
            }

            try
            {
                var staged = await StageAsync(programRoot, body, cancellationToken).ConfigureAwait(false);
                handOff?.Invoke(staged);
                return new Result(Outcome.Staged, staged, manifest.Version);
            }
            catch (IOException exception)
            {
                return new Result(Outcome.StagingFailed, Version: manifest.Version, Reason: exception.Message);
            }
            catch (UnauthorizedAccessException exception)
            {
                return new Result(Outcome.StagingFailed, Version: manifest.Version, Reason: exception.Message);
            }
        }
        finally
        {
            if (markerCreated) TryDeleteActiveMarker(markerPath);
        }
    }

    private static void TryDeleteActiveMarker(string markerPath)
    {
        try
        {
            File.Delete(markerPath);
        }
        catch
        {
            // A marker that cannot be removed keeps the clear refused, which is the safe answer.
        }
    }

    /// <summary>
    /// Writes the verified bytes to a temporary name beside their final one, then renames.
    ///
    /// Pillar 3: the rename is the only step that gives the file the installer's name, so nothing can execute a partially
    /// written binary - and a rename within one directory is atomic on the volume that matters.
    /// </summary>
    internal static async Task<string> StageAsync(string programRoot, byte[] body, CancellationToken cancellationToken)
    {
        var stagingRoot = Path.Combine(programRoot, StagingDirectoryName);
        Directory.CreateDirectory(stagingRoot);

        // Drain: every run is a new attempt, and a previous attempt's leftovers are not a collection anything reads.
        foreach (var stale in Directory.GetDirectories(stagingRoot))
        {
            try
            {
                Directory.Delete(stale, recursive: true);
            }
            catch (IOException)
            {
                // A still-running previous hand-off owns it; leaving it is safer than fighting it.
            }
        }

        var attempt = Path.Combine(stagingRoot, Guid.NewGuid().ToString("n"));
        Directory.CreateDirectory(attempt);
        var temporary = Path.Combine(attempt, InstallerFileName + "." + Guid.NewGuid().ToString("n") + ".tmp");
        var final = Path.Combine(attempt, InstallerFileName);
        try
        {
            await File.WriteAllBytesAsync(temporary, body, cancellationToken).ConfigureAwait(false);
            File.Move(temporary, final, overwrite: true);
            return final;
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    /// <summary>The hosts a release asset may be served from: GitHub itself and its asset delivery.</summary>
    private static readonly string[] AllowedDownloadHosts =
    [
        "github.com",
        "release-assets.githubusercontent.com",
    ];

    private const int MaxDownloadRedirects = 3;

    /// <summary>
    /// Whether a hop stays inside GitHub's own asset delivery.
    ///
    /// Measured on the published release: `github.com/.../download/...` answers 302 to `release-assets.githubusercontent.com`.
    /// Refusing every redirect made every real download fail, so a hop is accepted for those two hosts only - and never for
    /// another host, which is what a redirect out of the pin would look like.
    /// </summary>
    internal static bool AllowedDownloadHost(Uri uri) =>
        uri.Scheme == Uri.UriSchemeHttps &&
        AllowedDownloadHosts.Contains(uri.Host, StringComparer.OrdinalIgnoreCase);

    private static async Task<byte[]?> DownloadAsync(string url, CancellationToken cancellationToken)
    {
        using var handler = new HttpClientHandler
        {
            // No automatic redirect: each hop is decided here, so a hop out of the pinned hosts is a refusal rather than
            // something the HTTP stack does on the caller's behalf.
            AllowAutoRedirect = false,
        };
        using var client = new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(10) };
        var current = new Uri(url);
        for (var hop = 0; hop <= MaxDownloadRedirects; hop++)
        {
            if (!AllowedDownloadHost(current)) return null;
            using var response = await client
                .GetAsync(current, HttpCompletionOption.ResponseHeadersRead, CancellationToken.None)
                .ConfigureAwait(false);
            if (IsRedirect(response.StatusCode))
            {
                var location = response.Headers.Location;
                if (location is null) return null;
                current = location.IsAbsoluteUri ? location : new Uri(current, location);
                continue;
            }

            if (!response.IsSuccessStatusCode) return null;
            await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
            using var buffer = new MemoryStream();
            await stream.CopyToAsync(buffer, cancellationToken).ConfigureAwait(false);
            return buffer.ToArray();
        }

        // More hops than GitHub's own delivery needs: refused rather than chased.
        return null;
    }

    private static async Task<byte[]?> ReadSourceAsync(string source, CancellationToken cancellationToken)
    {
        if (Uri.TryCreate(source, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https")
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
            using var response = await client.GetAsync(uri, cancellationToken).ConfigureAwait(false);
            return response.IsSuccessStatusCode
                ? await response.Content.ReadAsByteArrayAsync(cancellationToken).ConfigureAwait(false)
                : null;
        }

        var path = Uri.TryCreate(source, UriKind.Absolute, out var file) && file.IsFile ? file.LocalPath : source;
        return File.Exists(path) ? await File.ReadAllBytesAsync(path, cancellationToken).ConfigureAwait(false) : null;
    }

    /// <summary>
    /// Starts the staged installer after this process exits, and returns immediately.
    ///
    /// The installer refuses to run while the product runs, and this process *is* the product, so the hand-off is a
    /// detached helper rather than a direct launch. The helper waits for this process to exit, launches the staged
    /// installer with `install`, retries a bounded number of times while the installer reports the product still
    /// running, and records its outcome beside the staging directory. The script travels as an encoded command, so the
    /// staged path is never reinterpreted by a command processor, and the helper runs through the shell so it outlives
    /// this process.
    /// </summary>
    internal static void HandOff(string stagedPath)
    {
        var resultPath = HandOffResultPath(stagedPath);
        TryWriteHandOffResult(resultPath, "pending");
        var start = BuildHandOffStart(
            stagedPath,
            resultPath,
            Environment.ProcessId,
            waitForParentExitMs: 60_000,
            installerWaitMs: 600_000);
        try
        {
            using var process = Process.Start(start)
                ?? throw new InvalidOperationException("the update hand-off helper did not start");
        }
        catch (Exception exception) when (
            exception is InvalidOperationException
                or System.ComponentModel.Win32Exception
                or IOException
                or UnauthorizedAccessException)
        {
            TryWriteHandOffResult(resultPath, "failed:helper_not_started");
            throw;
        }
    }

    internal static string HandOffResultPath(string stagedPath)
    {
        var attempt = Path.GetDirectoryName(Path.GetFullPath(stagedPath));
        var staging = attempt is null ? null : Path.GetDirectoryName(attempt);
        if (string.IsNullOrEmpty(staging) ||
            !StringComparer.OrdinalIgnoreCase.Equals(Path.GetFileName(staging), StagingDirectoryName))
        {
            throw new ArgumentException("the staged installer is not inside the staging directory", nameof(stagedPath));
        }

        return Path.Combine(staging, "last-handoff.txt");
    }

    internal static ProcessStartInfo BuildHandOffStart(
        string stagedPath,
        string resultPath,
        int waitForProcessId,
        int waitForParentExitMs,
        int installerWaitMs,
        int attempts = 3,
        int retryDelayMs = 2_000)
    {
        var script = BuildHandOffScript(
            stagedPath,
            resultPath,
            waitForProcessId,
            waitForParentExitMs,
            installerWaitMs,
            attempts,
            retryDelayMs);
        return BuildPowerShellStart(script);
    }

    internal static string BuildHandOffScript(
        string stagedPath,
        string resultPath,
        int waitForProcessId,
        int waitForParentExitMs,
        int installerWaitMs,
        int attempts,
        int retryDelayMs)
    {
        var stagedLiteral = QuotePowerShellLiteral(stagedPath);
        var resultLiteral = QuotePowerShellLiteral(resultPath);
        var stderrLiteral = QuotePowerShellLiteral(resultPath + ".stderr");
        return $$"""
            $ErrorActionPreference = 'Stop'
            $staged = {{stagedLiteral}}
            $result = {{resultLiteral}}
            $stderr = {{stderrLiteral}}
            $parentId = {{waitForProcessId}}
            $waitForParentMs = {{waitForParentExitMs}}
            $installerWaitMs = {{installerWaitMs}}
            $attempts = {{attempts}}
            $retryDelayMs = {{retryDelayMs}}
            function Write-Result([string]$text) {
                try {
                    $directory = [IO.Path]::GetDirectoryName($result)
                    if ($directory -and -not [IO.Directory]::Exists($directory)) {
                        [void][IO.Directory]::CreateDirectory($directory)
                    }
                    [IO.File]::WriteAllText($result, $text)
                } catch { }
            }
            Write-Result 'pending'
            if ($parentId -gt 0) {
                $parent = $null
                try { $parent = [Diagnostics.Process]::GetProcessById($parentId) } catch { }
                if ($null -ne $parent) {
                    try { [void]$parent.WaitForExit($waitForParentMs) } finally { $parent.Dispose() }
                    Start-Sleep -Milliseconds 150
                }
            }
            if (-not [IO.File]::Exists($staged)) {
                Write-Result 'failed:missing_installer'
                exit 1
            }
            for ($attempt = 1; $attempt -le $attempts; $attempt++) {
                $process = $null
                try {
                    $process = Start-Process -FilePath $staged -ArgumentList 'install' -PassThru -WindowStyle Hidden -RedirectStandardError $stderr
                    if ($null -ne $process) { try { $null = $process.Handle } catch { } }
                } catch {
                    $process = $null
                }
                if ($null -eq $process) {
                    if ($attempt -lt $attempts) {
                        Start-Sleep -Milliseconds $retryDelayMs
                        continue
                    }
                    Write-Result ('failed:launch:' + $attempt)
                    exit 1
                }
                $exited = $process.WaitForExit($installerWaitMs)
                if (-not $exited) {
                    try { $process.Dispose() } catch { }
                    Write-Result 'failed:timeout'
                    exit 1
                }
                $code = $null
                try { $code = $process.ExitCode } catch { }
                $process.Dispose()
                if ($code -eq 0) {
                    Write-Result 'installed'
                    exit 0
                }
                $detail = ''
                try {
                    if ([IO.File]::Exists($stderr)) { $detail = ([IO.File]::ReadAllText($stderr)).Trim() }
                } catch { }
                if ($detail -like '*installer_product_running*') {
                    if ($attempt -lt $attempts) {
                        Start-Sleep -Milliseconds $retryDelayMs
                        continue
                    }
                    Write-Result 'failed:product_running'
                    exit 1
                }
                if ($null -eq $code) { $code = 'unknown' }
                Write-Result ('failed:exit:' + $code)
                exit 1
            }
            """;
    }

    internal static string QuotePowerShellLiteral(string value) => $"'{value.Replace("'", "''")}'";

    internal static string PowerShellExecutablePath() =>
        Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");

    private static ProcessStartInfo BuildPowerShellStart(string script)
    {
        var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
        return new ProcessStartInfo(
            PowerShellExecutablePath(),
            $"-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {encoded}")
        {
            CreateNoWindow = true,
            UseShellExecute = true,
            WindowStyle = ProcessWindowStyle.Hidden,
        };
    }

    private static void TryWriteHandOffResult(string resultPath, string outcome)
    {
        try
        {
            var directory = Path.GetDirectoryName(resultPath);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            File.WriteAllText(resultPath, outcome);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
        }
    }
}

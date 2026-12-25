using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using Xunit.Sdk;

namespace GameBuddy.Desktop.Tests;

/// <summary>
/// The four pillars that make "TLS to the repository the manifest names" a real anchor rather than a phrase.
///
/// Each case is a failure the flow has to survive, and each is named after the failure rather than the method:
///
///   * a redirect, which is where a pinned URL stops meaning what it says;
///   * a truncated download, which is what a dropped connection leaves behind;
///   * a substituted body, which is what the digest is for;
///   * an equal or older version, which is what a replayed manifest would install.
///
/// Staging is driven against a scratch program root, so the atomic-rename property is measured on real files.
/// </summary>
public sealed class UpdateInstallerTests
{
    [Theory]
    [InlineData(301)]
    [InlineData(302)]
    [InlineData(303)]
    [InlineData(307)]
    [InlineData(308)]
    public void Every_redirect_status_is_detected(int status)
    {
        Assert.True(UpdateInstaller.IsRedirect((HttpStatusCode)status));
    }

    [Theory]
    [InlineData("https://github.com/zhexulong/gamebuddy/releases/download/v0.1.0/GameBuddy.Setup.exe", true)]
    [InlineData("https://release-assets.githubusercontent.com/github-production-release-asset/1/x?sig=y", true)]
    [InlineData("https://example.com/GameBuddy.Setup.exe", false)]
    [InlineData("http://github.com/zhexulong/gamebuddy/releases/download/v0.1.0/GameBuddy.Setup.exe", false)]
    [InlineData("https://github.com.evil.example/x", false)]
    [InlineData("https://objects.githubusercontent.com/x", false)]
    public void A_hop_is_only_allowed_inside_GitHubs_own_asset_delivery(string url, bool allowed)
    {
        // Measured on the published release: the asset URL answers 302 to release-assets.githubusercontent.com, so a policy
        // that refused every redirect refused every real download. Any other host is refused - a redirect out of the pin.
        Assert.Equal(allowed, UpdateInstaller.AllowedDownloadHost(new Uri(url)));
    }

    [Theory]
    [InlineData(200)]
    [InlineData(404)]
    [InlineData(500)]
    public void A_non_redirect_status_is_decided_by_success_not_by_hops(int status)
    {
        Assert.False(UpdateInstaller.IsRedirect((HttpStatusCode)status));
    }

    [Fact]
    public void A_truncated_body_is_refused_by_length_before_the_digest_is_even_studied()
    {
        var body = new byte[] { 1, 2, 3 };
        Assert.False(UpdateInstaller.Matches(body, expectedBytes: 4, expectedSha256: "unused", out var reason));
        Assert.StartsWith("length:", reason, StringComparison.Ordinal);
    }

    [Fact]
    public void A_body_of_the_right_length_with_the_wrong_bytes_is_refused_by_digest()
    {
        var body = new byte[] { 1, 2, 3, 4 };
        Assert.False(UpdateInstaller.Matches(body, 4, new string('a', 64), out var reason));
        Assert.Equal("sha256", reason);
    }

    [Fact]
    public void The_exact_bytes_and_digest_pass()
    {
        var body = new byte[] { 9, 8, 7 };
        var digest = Convert.ToHexString(SHA256.HashData(body)).ToLowerInvariant();
        Assert.True(UpdateInstaller.Matches(body, 3, digest, out var reason));
        Assert.Equal(string.Empty, reason);
    }

    [Fact]
    public async Task Staging_writes_the_verified_bytes_under_the_installers_name_and_leaves_no_temporary_file()
    {
        using var root = new ScratchProgramRoot();
        var body = new byte[] { 5, 5, 5, 5 };

        var staged = await UpdateInstaller.StageAsync(root.Path, body, CancellationToken.None);

        Assert.Equal("GameBuddy.Setup.exe", Path.GetFileName(staged));
        Assert.Equal(body, await File.ReadAllBytesAsync(staged));
        Assert.Empty(Directory.GetFiles(root.Path, "*.tmp", SearchOption.AllDirectories));
    }

    [Fact]
    public async Task Staging_drains_the_previous_attempt_so_the_directory_is_bounded()
    {
        using var root = new ScratchProgramRoot();
        var first = await UpdateInstaller.StageAsync(root.Path, new byte[] { 1 }, CancellationToken.None);

        var second = await UpdateInstaller.StageAsync(root.Path, new byte[] { 2 }, CancellationToken.None);

        // One attempt remains: the new one. The previous directory is gone rather than accumulating on every update.
        var attempts = Directory.GetDirectories(Path.Combine(root.Path, ".updates"));
        Assert.Single(attempts);
        Assert.NotEqual(Path.GetDirectoryName(first), Path.GetDirectoryName(second));
        Assert.False(File.Exists(first));
    }

    /// <summary>
    /// The whole chain with the network supplied: a manifest, bytes that match it, a staging directory, and the path a
    /// hand-off would receive.
    /// </summary>
    [Fact]
    public async Task A_matching_download_is_staged_and_handed_off_with_the_path_that_was_written()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.1.0");
        var body = new byte[] { 7, 7, 7, 7, 7, 7 };
        var manifest = root.WriteManifest("0.2.0", body);
        string? handedOff = null;

        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            manifest,
            CancellationToken.None,
            _ => Task.FromResult<byte[]?>(body),
            staged => handedOff = staged);

        Assert.Equal(UpdateInstaller.Outcome.Staged, result.Outcome);
        Assert.NotNull(result.StagedPath);
        Assert.Equal(result.StagedPath, handedOff);
        Assert.Equal(body, await File.ReadAllBytesAsync(result.StagedPath!));
    }

    [Fact]
    public async Task An_update_in_flight_marker_is_published_before_the_download_and_removed_after_staging()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.1.0");
        var body = new byte[] { 4, 4, 4, 4 };
        var manifest = root.WriteManifest("0.2.0", body);
        var markerPath = Path.Combine(root.Path, ".update-active");
        Assert.Equal(markerPath, UpdateInstaller.ActiveMarkerPath(root.Path));
        var markerBeforeDownload = false;
        var stagingAbsentBeforeDownload = true;

        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            manifest,
            CancellationToken.None,
            _ =>
            {
                markerBeforeDownload = File.Exists(markerPath);
                stagingAbsentBeforeDownload = !Directory.Exists(Path.Combine(root.Path, ".updates"));
                return Task.FromResult<byte[]?>(body);
            });

        Assert.Equal(UpdateInstaller.Outcome.Staged, result.Outcome);
        Assert.True(markerBeforeDownload);
        Assert.True(stagingAbsentBeforeDownload);
        Assert.False(File.Exists(markerPath));
    }

    [Fact]
    public async Task An_existing_update_marker_refuses_a_second_update_and_is_not_removed()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.1.0");
        var manifest = root.WriteManifest("0.2.0", new byte[] { 1, 2, 3 });
        var markerPath = Path.Combine(root.Path, ".update-active");
        File.WriteAllText(markerPath, "{\"schema\":\"gamebuddy-update-active/v1\"}\n");

        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            manifest,
            CancellationToken.None,
            _ => Task.FromException<byte[]?>(new InvalidOperationException("download must not start")),
            _ => Assert.Fail("nothing may be handed off while another update is active"));

        Assert.Equal(UpdateInstaller.Outcome.StagingFailed, result.Outcome);
        Assert.Equal("update_already_active", result.Reason);
        Assert.True(File.Exists(markerPath));
    }

    [Fact]
    public async Task A_download_that_does_not_match_the_manifest_is_never_staged_and_never_handed_off()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.1.0");
        var manifest = root.WriteManifest("0.2.0", new byte[] { 1, 1, 1 });
        var handedOff = false;

        // Same length, different bytes: the digest is the only thing that catches it.
        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            manifest,
            CancellationToken.None,
            _ => Task.FromResult<byte[]?>(new byte[] { 2, 2, 2 }),
            _ => handedOff = true);

        Assert.Equal(UpdateInstaller.Outcome.DigestMismatch, result.Outcome);
        Assert.False(handedOff);
        Assert.False(Directory.Exists(Path.Combine(root.Path, ".updates")));
        Assert.False(File.Exists(Path.Combine(root.Path, ".update-active")));
    }

    [Fact]
    public async Task An_older_manifest_is_refused_rather_than_installed_over_a_newer_release()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.3.0");
        var manifest = root.WriteManifest("0.2.0", new byte[] { 1 });

        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            manifest,
            CancellationToken.None,
            _ => Task.FromResult<byte[]?>(new byte[] { 1 }),
            _ => Assert.Fail("nothing may be handed off for an older version"));

        Assert.Equal(UpdateInstaller.Outcome.NotNewer, result.Outcome);
        Assert.False(File.Exists(Path.Combine(root.Path, ".update-active")));
    }

    [Fact]
    public async Task A_download_that_returns_nothing_is_reported_and_never_handed_off()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.1.0");
        var manifest = root.WriteManifest("0.2.0", new byte[] { 1, 2, 3 });
        var handedOff = false;

        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            manifest,
            CancellationToken.None,
            _ => Task.FromResult<byte[]?>(null),
            _ => handedOff = true);

        Assert.Equal(UpdateInstaller.Outcome.DownloadFailed, result.Outcome);
        Assert.Equal("unreachable", result.Reason);
        Assert.False(handedOff);
        Assert.False(Directory.Exists(Path.Combine(root.Path, ".updates")));
        Assert.False(File.Exists(Path.Combine(root.Path, ".update-active")));
    }

    [Fact]
    public async Task A_download_that_throws_is_reported_and_never_handed_off()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.1.0");
        var manifest = root.WriteManifest("0.2.0", new byte[] { 1, 2, 3 });
        var handedOff = false;

        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            manifest,
            CancellationToken.None,
            _ => Task.FromException<byte[]?>(new HttpRequestException("network unavailable")),
            _ => handedOff = true);

        Assert.Equal(UpdateInstaller.Outcome.DownloadFailed, result.Outcome);
        Assert.Contains("network unavailable", result.Reason ?? string.Empty, StringComparison.Ordinal);
        Assert.False(handedOff);
        Assert.False(Directory.Exists(Path.Combine(root.Path, ".updates")));
        Assert.False(File.Exists(Path.Combine(root.Path, ".update-active")));
    }

    [Fact]
    public async Task A_staging_failure_is_reported_and_never_handed_off()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.1.0");
        var body = new byte[] { 1, 2, 3 };
        var manifest = root.WriteManifest("0.2.0", body);
        File.WriteAllText(Path.Combine(root.Path, ".updates"), "occupied");
        var handedOff = false;

        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            manifest,
            CancellationToken.None,
            _ => Task.FromResult<byte[]?>(body),
            _ => handedOff = true);

        Assert.Equal(UpdateInstaller.Outcome.StagingFailed, result.Outcome);
        Assert.False(handedOff);
        Assert.False(File.Exists(Path.Combine(root.Path, ".update-active")));
    }

    [Fact]
    public async Task A_missing_manifest_is_unusable_and_never_handed_off()
    {
        using var root = new ScratchProgramRoot();
        root.InstallRecord("0.1.0");
        var handedOff = false;

        var result = await UpdateInstaller.ApplyAsync(
            root.Path,
            Path.Combine(root.Path, "absent.json"),
            CancellationToken.None,
            _ => Task.FromResult<byte[]?>(new byte[] { 1 }),
            _ => handedOff = true);

        Assert.Equal(UpdateInstaller.Outcome.Unusable, result.Outcome);
        Assert.False(handedOff);
        Assert.False(Directory.Exists(Path.Combine(root.Path, ".updates")));
        Assert.False(File.Exists(Path.Combine(root.Path, ".update-active")));
    }

    [Fact]
    public void The_hand_off_starts_a_detached_helper_without_putting_the_staged_path_on_the_command_line()
    {
        var staged = @"C:\Users\a&b %PATH% 'q' ""d""\AppData\Local\Programs\GameBuddy\.updates\attempt\GameBuddy.Setup.exe";
        var result = @"C:\Users\a&b %PATH% 'q' ""d""\AppData\Local\Programs\GameBuddy\.updates\last-handoff.txt";

        var start = UpdateInstaller.BuildHandOffStart(
            staged,
            result,
            waitForProcessId: 4242,
            waitForParentExitMs: 5_000,
            installerWaitMs: 5_000);

        Assert.Equal(UpdateInstaller.PowerShellExecutablePath(), start.FileName);
        Assert.True(start.UseShellExecute, "the helper has to be detached from this process's lifetime");
        Assert.DoesNotContain("cmd.exe", start.FileName, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(staged, start.Arguments, StringComparison.Ordinal);
        Assert.DoesNotContain("%PATH%", start.Arguments, StringComparison.Ordinal);
        Assert.DoesNotContain("&", start.Arguments, StringComparison.Ordinal);
        Assert.Contains("-EncodedCommand ", start.Arguments, StringComparison.Ordinal);
    }

    [Fact]
    public void The_hand_off_script_quotes_hostile_paths_and_waits_for_the_product_to_exit()
    {
        var staged = @"C:\Users\a&b %PATH% 'q'\AppData\Local\Programs\GameBuddy\.updates\attempt\GameBuddy.Setup.exe";
        var result = @"C:\Users\a&b %PATH% 'q'\AppData\Local\Programs\GameBuddy\.updates\last-handoff.txt";
        var start = UpdateInstaller.BuildHandOffStart(
            staged,
            result,
            waitForProcessId: 4242,
            waitForParentExitMs: 5_000,
            installerWaitMs: 5_000,
            attempts: 2,
            retryDelayMs: 25);

        var script = DecodeEncodedCommand(start.Arguments);

        Assert.Contains("$staged = 'C:\\Users\\a&b %PATH% ''q''\\AppData\\Local\\Programs\\GameBuddy\\.updates\\attempt\\GameBuddy.Setup.exe'", script, StringComparison.Ordinal);
        Assert.Contains("$result = 'C:\\Users\\a&b %PATH% ''q''\\AppData\\Local\\Programs\\GameBuddy\\.updates\\last-handoff.txt'", script, StringComparison.Ordinal);
        Assert.Contains("$parentId = 4242", script, StringComparison.Ordinal);
        Assert.Contains("GetProcessById($parentId)", script, StringComparison.Ordinal);
        Assert.Contains("WaitForExit($waitForParentMs)", script, StringComparison.Ordinal);
        Assert.Contains("-ArgumentList 'install'", script, StringComparison.Ordinal);
        Assert.Contains("installer_product_running", script, StringComparison.Ordinal);
        Assert.Contains("$attempts = 2", script, StringComparison.Ordinal);
        Assert.Contains("$retryDelayMs = 25", script, StringComparison.Ordinal);
        Assert.Contains("Write-Result 'installed'", script, StringComparison.Ordinal);
        Assert.Contains("Write-Result ('failed:exit:' + $code)", script, StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_hand_off_result_lives_beside_the_staging_attempt_not_inside_it()
    {
        using var root = new ScratchProgramRoot();
        var staged = await UpdateInstaller.StageAsync(root.Path, new byte[] { 1, 2, 3 }, CancellationToken.None);

        var result = UpdateInstaller.HandOffResultPath(staged);

        // StageAsync drains attempt directories on the next run, so a result inside the attempt would be deleted
        // before anyone could read it. It belongs one level up, beside the attempt.
        Assert.Equal(Path.Combine(root.Path, ".updates"), Path.GetDirectoryName(result));
        Assert.Equal("last-handoff.txt", Path.GetFileName(result));
        Assert.NotEqual(Path.GetDirectoryName(staged), Path.GetDirectoryName(result));
        Assert.Throws<ArgumentException>(() => UpdateInstaller.HandOffResultPath(Path.Combine(root.Path, "GameBuddy.Setup.exe")));
    }

    [Fact]
    public void The_hand_off_helper_records_a_successful_installer_exit()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var root = new ScratchProgramRoot();
        var (staged, result) = StageFakeInstaller(root.Path, "@exit /b 0");

        var exitCode = RunHandOff(staged, result, waitForProcessId: 0, attempts: 1, retryDelayMs: 10);

        Assert.Equal(0, exitCode);
        Assert.Equal("installed", File.ReadAllText(result));
    }

    [Fact]
    public void The_hand_off_helper_records_a_failed_installer_exit()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var root = new ScratchProgramRoot();
        var (staged, result) = StageFakeInstaller(root.Path, "@echo boom 1>&2" + Environment.NewLine + "@exit /b 9");

        var exitCode = RunHandOff(staged, result, waitForProcessId: 0, attempts: 1, retryDelayMs: 10);

        Assert.Equal(1, exitCode);
        Assert.Equal("failed:exit:9", File.ReadAllText(result));
    }

    [Fact]
    public void The_hand_off_helper_retries_while_the_installer_reports_the_product_running()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var root = new ScratchProgramRoot();
        var attempt = Path.Combine(root.Path, ".updates", Guid.NewGuid().ToString("n"));
        var marker = Path.Combine(attempt, "first-run.txt");
        var script = string.Join(
            Environment.NewLine,
            "@echo off",
            "if exist \"%~dp0first-run.txt\" goto second",
            "echo first > \"%~dp0first-run.txt\"",
            "echo installer_product_running 1>&2",
            "exit /b 1",
            ":second",
            "exit /b 0");
        var (staged, result) = StageFakeInstaller(root.Path, script, attempt);

        var exitCode = RunHandOff(staged, result, waitForProcessId: 0, attempts: 2, retryDelayMs: 10);

        Assert.Equal(0, exitCode);
        Assert.Equal("installed", File.ReadAllText(result));
        Assert.True(File.Exists(marker), "the first attempt has to run before the retry can succeed");
    }

    private static (string Staged, string Result) StageFakeInstaller(string programRoot, string script, string? attempt = null)
    {
        attempt ??= Path.Combine(programRoot, ".updates", Guid.NewGuid().ToString("n"));
        Directory.CreateDirectory(attempt);
        var staged = Path.Combine(attempt, "GameBuddy.Setup.cmd");
        File.WriteAllText(staged, script);
        return (staged, UpdateInstaller.HandOffResultPath(staged));
    }

    private static int RunHandOff(string staged, string result, int waitForProcessId, int attempts, int retryDelayMs)
    {
        var start = UpdateInstaller.BuildHandOffStart(
            staged,
            result,
            waitForProcessId,
            waitForParentExitMs: 1_000,
            installerWaitMs: 10_000,
            attempts: attempts,
            retryDelayMs: retryDelayMs);
        start.UseShellExecute = false;
        using var process = Process.Start(start) ?? throw new InvalidOperationException("hand-off helper did not start");
        Assert.True(process.WaitForExit(20_000), "hand-off helper did not finish within the test's bound");
        return process.ExitCode;
    }

    private static string DecodeEncodedCommand(string arguments)
    {
        const string marker = "-EncodedCommand ";
        var index = arguments.IndexOf(marker, StringComparison.Ordinal);
        Assert.True(index >= 0, "the helper must carry its script as an encoded command");
        var encoded = arguments[(index + marker.Length)..].Trim();
        return Encoding.Unicode.GetString(Convert.FromBase64String(encoded));
    }

    private sealed class ScratchProgramRoot : IDisposable
    {
        internal ScratchProgramRoot()
        {
            Path = System.IO.Path.Combine(
                System.IO.Path.GetTempPath(), "GameBuddy.Desktop.Tests", "update-installer", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(Path);
        }

        /// <summary>The release record the installer writes, so the installed version is a real fact about the root.</summary>
        internal void InstallRecord(string version)
        {
            File.WriteAllText(
                System.IO.Path.Combine(Path, GameBuddy.Release.ReleaseRecord.FileName),
                $"{{\"schema\":\"{GameBuddy.Release.ReleaseRecord.Schema}\",\"version\":\"{version}\"}}");
        }

        /// <summary>
        /// A manifest at the published shape, whose installer digest describes <paramref name="body"/> - so a test states the one
        /// fact it is changing and everything else is internally consistent.
        /// </summary>
        internal string WriteManifest(string version, byte[] body)
        {
            var digest = Convert.ToHexString(SHA256.HashData(body)).ToLowerInvariant();
            var payloadBytes = Math.Max(1, body.Length / 2);
            var json =
                "{" +
                "\"schema\":\"gamebuddy-player-release-manifest/v1\"," +
                $"\"version\":\"{version}\"," +
                "\"repository\":\"zhexulong/gamebuddy\"," +
                $"\"downloadUrl\":\"https://github.com/zhexulong/gamebuddy/releases/download/v{version}/GameBuddy.Setup.exe\"," +
                "\"generation\":\"g-mw6k4d6g-31568-00000000000000000000000000000000\"," +
                $"\"inventoryDigest\":\"{new string('d', 64)}\"," +
                $"\"runtimeAdmissionSha256\":\"{new string('e', 64)}\"," +
                $"\"payload\":{{\"sha256\":\"{new string('b', 64)}\",\"bytes\":{payloadBytes}}}," +
                "\"configuration\":\"Debug\"," +
                $"\"installer\":{{\"file\":\"GameBuddy.Setup.exe\",\"bytes\":{body.Length},\"sha256\":\"{digest}\"}}," +
                "\"signature\":{\"required\":false,\"scheme\":\"none\",\"thumbprint\":null}" +
                "}";
            var path = System.IO.Path.Combine(Path, "release-manifest.json");
            File.WriteAllText(path, json);
            return path;
        }

        internal string Path { get; }

        public void Dispose()
        {
            if (Directory.Exists(Path)) Directory.Delete(Path, recursive: true);
        }
    }
}

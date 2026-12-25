using System.Diagnostics;
using GameBuddy.Setup;
using Xunit.Sdk;

namespace GameBuddy.Desktop.Tests;

/// <summary>
/// The scheduled removal an uninstaller running from inside the program root hands to a detached
/// helper. The marker it writes is the only account that the removal finished, so it may only say
/// `removed` after the roots are actually gone, and the roots must reach the helper without being
/// reinterpreted by a command processor.
/// </summary>
public sealed class ScheduledUninstallRemovalTests
{
    [Fact]
    public void Scheduled_removal_writes_removed_only_after_the_roots_are_actually_gone()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var scratch = new ScratchDirectory();
        var layout = SetupLayout.Resolve(scratch.Path);
        Directory.CreateDirectory(layout.ProgramRoot);
        File.WriteAllText(Path.Combine(layout.ProgramRoot, "payload.txt"), "payload");
        Directory.CreateDirectory(layout.OperationalRoot);

        RunScheduledRemoval(
            layout,
            [layout.ProgramRoot, layout.OperationalRoot],
            waitForProcessId: 0);

        Assert.False(Directory.Exists(layout.ProgramRoot));
        Assert.False(Directory.Exists(layout.OperationalRoot));
        Assert.Equal("removed", MarkerStatus(layout));
    }

    [Fact]
    public void Scheduled_removal_does_not_claim_success_when_a_root_could_not_be_removed()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var scratch = new ScratchDirectory();
        var layout = SetupLayout.Resolve(scratch.Path);
        Directory.CreateDirectory(layout.ProgramRoot);
        var heldPath = Path.Combine(layout.ProgramRoot, "held.bin");
        File.WriteAllText(heldPath, "held");
        using (new FileStream(heldPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            RunScheduledRemoval(
                layout,
                [layout.ProgramRoot],
                waitForProcessId: 0);

            // The handle makes the root undeletable for the duration of the run. A marker that
            // says the removal succeeded is a false account of a directory that is still there.
            Assert.True(Directory.Exists(layout.ProgramRoot));
            Assert.NotEqual("removed", MarkerStatus(layout));
            Assert.Equal("incomplete", MarkerStatus(layout));
        }
    }

    [Fact]
    public void Scheduled_removal_removes_a_root_whose_path_carries_command_metacharacters()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var scratch = new ScratchDirectory();
        var hostile = Path.Combine(scratch.Path, "a&b %PATH% 'q' (x) ^ y");
        var layout = SetupLayout.Resolve(hostile);
        Directory.CreateDirectory(layout.ProgramRoot);
        File.WriteAllText(Path.Combine(layout.ProgramRoot, "payload.txt"), "payload");

        RunScheduledRemoval(
            layout,
            [layout.ProgramRoot],
            waitForProcessId: 0);

        Assert.False(Directory.Exists(layout.ProgramRoot));
        Assert.Equal("removed", MarkerStatus(layout));
    }

    [Fact]
    public void Scheduled_removal_unlinks_a_reparse_point_without_touching_its_target()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        using var scratch = new ScratchDirectory();
        var layout = SetupLayout.Resolve(scratch.Path);
        var target = Path.Combine(scratch.Path, "outside-target");
        Directory.CreateDirectory(target);
        var victim = Path.Combine(target, "victim.txt");
        File.WriteAllText(victim, "keep");
        Directory.CreateDirectory(Path.GetDirectoryName(layout.ProgramRoot)!);
        using (var link = Process.Start(new ProcessStartInfo("cmd.exe", $"/d /c mklink /J \"{layout.ProgramRoot}\" \"{target}\"")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        }))
        {
            Assert.NotNull(link);
            Assert.True(link.WaitForExit(10_000));
            Assert.Equal(0, link.ExitCode);
        }

        RunScheduledRemoval(layout, [layout.ProgramRoot], waitForProcessId: 0);

        Assert.False(Directory.Exists(layout.ProgramRoot));
        Assert.True(File.Exists(victim));
        Assert.Equal("removed", MarkerStatus(layout));
    }

    [Fact]
    public void Scheduled_removal_hand_off_keeps_root_paths_out_of_the_command_line()
    {
        var root = @"C:\Users\a&b %PATH% 'q'\AppData\Local\Programs\GameBuddy";
        var marker = @"C:\Users\a&b %PATH% 'q'\AppData\Local\GameBuddy\uninstall-removal-complete.txt";

        var start = GameBuddy.Setup.Program.BuildScheduledRemovalStart([root], marker, waitForProcessId: 0);

        Assert.Equal(GameBuddy.Setup.Program.PowerShellExecutablePath(), start.FileName);
        Assert.True(start.UseShellExecute, "the helper has to be detached from this process's lifetime");
        Assert.DoesNotContain("cmd.exe", start.FileName, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(root, start.Arguments, StringComparison.Ordinal);
        Assert.DoesNotContain("%PATH%", start.Arguments, StringComparison.Ordinal);
        Assert.Contains("-EncodedCommand ", start.Arguments, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null, "None")]
    [InlineData("removed", "Completed")]
    [InlineData("pending", "Pending")]
    [InlineData("incomplete", "Incomplete")]
    [InlineData("anything else", "Incomplete")]
    public void The_removal_marker_outcome_is_read_from_what_the_helper_recorded(
        string? firstLine,
        string expected)
    {
        using var scratch = new ScratchDirectory();
        var layout = SetupLayout.Resolve(scratch.Path);
        if (firstLine is not null)
        {
            var marker = GameBuddy.Setup.Program.RemovalMarkerPath(layout);
            Directory.CreateDirectory(Path.GetDirectoryName(marker)!);
            File.WriteAllText(marker, firstLine + Environment.NewLine + layout.ProgramRoot);
        }

        Assert.Equal(expected, GameBuddy.Setup.Program.ReadRemovalMarker(layout).ToString());
    }

    [Fact]
    public void A_previous_removal_is_incomplete_when_the_marker_is_unfinished_or_disagrees_with_the_root()
    {
        using var scratch = new ScratchDirectory();
        var layout = SetupLayout.Resolve(scratch.Path);
        var marker = GameBuddy.Setup.Program.RemovalMarkerPath(layout);
        Directory.CreateDirectory(Path.GetDirectoryName(marker)!);

        Assert.False(GameBuddy.Setup.Program.PreviousRemovalIncomplete(layout));

        File.WriteAllText(marker, "pending");
        Assert.True(GameBuddy.Setup.Program.PreviousRemovalIncomplete(layout));

        File.WriteAllText(marker, "incomplete");
        Assert.True(GameBuddy.Setup.Program.PreviousRemovalIncomplete(layout));

        File.WriteAllText(marker, "removed");
        Assert.False(GameBuddy.Setup.Program.PreviousRemovalIncomplete(layout));

        Directory.CreateDirectory(layout.ProgramRoot);
        Assert.True(GameBuddy.Setup.Program.PreviousRemovalIncomplete(layout));
    }

    private static void RunScheduledRemoval(SetupLayout layout, IReadOnlyList<string> roots, int waitForProcessId)
    {
        var marker = GameBuddy.Setup.Program.RemovalMarkerPath(layout);
        Directory.CreateDirectory(Path.GetDirectoryName(marker)!);
        var start = GameBuddy.Setup.Program.BuildScheduledRemovalStart(roots, marker, waitForProcessId);
        start.UseShellExecute = false;
        using var process = Process.Start(start) ?? throw new InvalidOperationException("removal helper did not start");
        Assert.True(process.WaitForExit(20_000), "removal helper did not finish within the test's bound");
        Assert.Equal(0, process.ExitCode);
    }

    private static string MarkerStatus(SetupLayout layout)
    {
        var marker = GameBuddy.Setup.Program.RemovalMarkerPath(layout);
        if (!File.Exists(marker)) return "absent";
        return File.ReadLines(marker).FirstOrDefault()?.Trim() ?? string.Empty;
    }

    private sealed class ScratchDirectory : IDisposable
    {
        internal ScratchDirectory() =>
            Path = System.IO.Path.Combine(
                System.IO.Path.GetTempPath(),
                "GameBuddy.Desktop.Tests",
                "scheduled-removal",
                Guid.NewGuid().ToString("N"));
        internal string Path { get; }

        public void Dispose()
        {
            try
            {
                if (Directory.Exists(Path)) Directory.Delete(Path, recursive: true);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
            }
        }
    }
}

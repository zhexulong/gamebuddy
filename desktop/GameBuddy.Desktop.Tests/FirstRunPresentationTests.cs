namespace GameBuddy.Desktop.Tests;

public sealed class FirstRunPresentationTests
{
    [Fact]
    public void First_launch_opens_once_only_after_an_entry_is_adopted()
    {
        var root = Path.Combine(Path.GetTempPath(), "gb-first-run-presentation-" + Guid.NewGuid().ToString("N"));
        var marker = Path.Combine(root, FirstRunPresentation.MarkerFileName);
        var opens = 0;
        try
        {
            Assert.False(FirstRunPresentation.OpenIfFirstRun(marker, hasEntry: false, () => { opens++; return true; }));
            Assert.Equal(0, opens);
            Assert.False(File.Exists(marker));

            Assert.False(FirstRunPresentation.OpenIfFirstRun(marker, hasEntry: true, () => { opens++; return false; }));
            Assert.Equal(1, opens);
            Assert.False(File.Exists(marker));

            Assert.True(FirstRunPresentation.OpenIfFirstRun(marker, hasEntry: true, () => { opens++; return true; }));
            Assert.Equal(2, opens);
            Assert.True(File.Exists(marker));

            Assert.False(FirstRunPresentation.OpenIfFirstRun(marker, hasEntry: true, () => { opens++; return true; }));
            Assert.Equal(2, opens);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void A_marker_that_cannot_be_written_is_reported_as_not_opened()
    {
        var root = Path.Combine(Path.GetTempPath(), "gb-first-run-presentation-" + Guid.NewGuid().ToString("N"));
        var blocker = Path.Combine(root, "blocker");
        Directory.CreateDirectory(root);
        File.WriteAllText(blocker, "not a directory");
        var marker = Path.Combine(blocker, FirstRunPresentation.MarkerFileName);
        var opens = 0;
        try
        {
            Assert.False(FirstRunPresentation.OpenIfFirstRun(marker, hasEntry: true, () => { opens++; return true; }));
            Assert.Equal(1, opens);
            Assert.Equal("not a directory", File.ReadAllText(blocker));
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void An_existing_marker_never_opens_the_browser_again()
    {
        var root = Path.Combine(Path.GetTempPath(), "gb-first-run-presentation-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        var marker = Path.Combine(root, FirstRunPresentation.MarkerFileName);
        File.WriteAllText(marker, "{}\n");
        var opens = 0;
        try
        {
            Assert.False(FirstRunPresentation.OpenIfFirstRun(marker, hasEntry: true, () => { opens++; return true; }));
            Assert.Equal(0, opens);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }
}

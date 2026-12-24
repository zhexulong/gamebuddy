using GameBuddy.Release;
using Xunit.Sdk;

namespace GameBuddy.Desktop.Tests;

public sealed class DirectoryOwnershipTests
{
    [Fact]
    public void A_fresh_directory_created_by_this_user_keeps_that_owner()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        var directory = System.IO.Path.Combine(
            System.IO.Path.GetTempPath(),
            "GameBuddy.Desktop.Tests",
            "ownership",
            Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        try
        {
            Assert.True(CurrentUserDirectoryOwnership.EnsureCurrentUserOwner(directory));
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }
}

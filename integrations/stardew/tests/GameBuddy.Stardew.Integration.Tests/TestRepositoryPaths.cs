namespace GameBuddy.Stardew.Tests;

internal static class TestRepositoryPaths
{
    public static string FindRepositoryRoot()
    {
        DirectoryInfo? directory = new(AppContext.BaseDirectory);
        while (directory is not null && !IsRepositoryRoot(directory.FullName))
        {
            directory = directory.Parent;
        }

        if (directory is null)
        {
            throw new InvalidOperationException("repository root not found");
        }

        return directory.FullName;
    }

    public static string Resolve(params string[] segments) =>
        Path.Combine(FindRepositoryRoot(), Path.Combine(segments));

    private static bool IsRepositoryRoot(string path) =>
        File.Exists(Path.Combine(path, "package.json"))
        && Directory.Exists(Path.Combine(path, "integrations", "stardew"))
        && File.Exists(Path.Combine(path, "protocol", "bridge-v1.schema.json"));
}

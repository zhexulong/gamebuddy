namespace GameBuddy.Desktop;

internal static class FirstRunPresentation
{
    internal const string MarkerFileName = "presentation-onboarding-opened.json";

    internal static bool OpenIfFirstRun(string markerPath, bool hasEntry, Func<bool> open)
    {
        if (!hasEntry || File.Exists(markerPath)) return false;
        if (!open()) return false;
        try
        {
            var directory = Path.GetDirectoryName(markerPath);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            File.WriteAllText(markerPath, "{\"schema\":\"gamebuddy-presentation-onboarding/v1\"}\n");
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or NotSupportedException or ArgumentException)
        {
            return false;
        }
        return true;
    }
}

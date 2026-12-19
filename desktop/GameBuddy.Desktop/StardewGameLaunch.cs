using System.Diagnostics;

namespace GameBuddy.Desktop;

internal static class StardewGameLaunch
{
    internal const string SteamUri = "steam://rungameid/413150";

    internal static bool TryLaunch(Func<ProcessStartInfo, bool>? start = null)
    {
        try
        {
            var request = new ProcessStartInfo(SteamUri) { UseShellExecute = true };
            if (start is not null) return start(request);
            using var process = Process.Start(request);
            return true;
        }
        catch (Exception exception) when (exception is not OutOfMemoryException and not StackOverflowException)
        {
            return false;
        }
    }
}

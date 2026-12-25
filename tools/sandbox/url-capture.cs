using System;
using System.IO;

// The Desktop launcher hands its one-time presentation entry to the nominated program as one argv element
// (DesktopDevBrowserHook.Run, UseShellExecute=false), so the capture must be an executable image rather than a
// .cmd. It runs inside the clean Windows Sandbox guest, which has .NET Framework but no .NET 8 runtime and no
// Node: this tiny helper records the full entry on the guest's own C: (for the guest-side browser driver) and
// the fragment-free origin in the shared folder (so the gate can ask the real Host for the page). The boot
// token lives in the fragment and never crosses into the shared folder.
internal static class Program
{
    private static int Main(string[] args)
    {
        if (args.Length == 0) return 2;
        string entry = args[0];
        string full = Environment.GetEnvironmentVariable("GB_CAPTURE_FULL");
        if (string.IsNullOrEmpty(full)) full = @"C:\launch-url.txt";
        string origin = Environment.GetEnvironmentVariable("GB_CAPTURE_ORIGIN");
        if (string.IsNullOrEmpty(origin)) origin = @"C:\gamebuddy-share\launch-origin.txt";
        int fragment = entry.IndexOf('#');
        string originOnly = fragment >= 0 ? entry.Substring(0, fragment) : entry;
        try
        {
            File.WriteAllText(full, entry);
            File.WriteAllText(origin, originOnly);
        }
        catch
        {
            return 1;
        }
        return 0;
    }
}

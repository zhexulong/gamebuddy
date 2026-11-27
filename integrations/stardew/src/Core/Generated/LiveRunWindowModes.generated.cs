// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/live-run-window-modes.v1.json --write
#nullable enable

namespace GameBuddy.Stardew.Core.Generated;

/// <summary>The five window behaviours for Stardew launches across Host, tools, and live-run harnesses.</summary>
internal static class LiveRunWindowModes
{
    private static readonly string[] RawValues =
    {
        "visible",
        "foreground",
        "minimized",
        "hidden",
        "background",
    };

    internal static readonly IReadOnlyList<string> Values = Array.AsReadOnly(RawValues);

    internal static bool Contains(string? value) =>
        value is not null && Array.IndexOf(RawValues, value) >= 0;
}

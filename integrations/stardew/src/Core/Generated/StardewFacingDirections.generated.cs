// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/stardew-facing-directions.v1.json --write
#nullable enable

namespace GameBuddy.Stardew.Core.Generated;

/// <summary>The four canonical cardinal directions accepted by Stardew actions and failure dumps across the Mod, Host, and tools.</summary>
internal static class StardewFacingDirections
{
    private static readonly string[] RawValues =
    {
        "up",
        "right",
        "down",
        "left",
    };

    internal static readonly IReadOnlyList<string> Values = Array.AsReadOnly(RawValues);

    internal static bool Contains(string? value) =>
        value is not null && Array.IndexOf(RawValues, value) >= 0;
}

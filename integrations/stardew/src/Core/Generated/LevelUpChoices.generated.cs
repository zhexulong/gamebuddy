// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/level-up-choices.v1.json --write
#nullable enable

namespace GameBuddy.Stardew.Core.Generated;

/// <summary>The three choices accepted by respond_level_up across the Mod and Host.</summary>
internal static class LevelUpChoices
{
    private static readonly string[] RawValues =
    {
        "confirm",
        "branch_a",
        "branch_b",
    };

    internal static readonly IReadOnlyList<string> Values = Array.AsReadOnly(RawValues);

    internal static bool Contains(string? value) =>
        value is not null && Array.IndexOf(RawValues, value) >= 0;
}

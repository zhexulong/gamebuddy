// GENERATED FILE - do not edit.
// Regenerate: node tools/generate-vocabulary.mjs --contract contracts/stardew-tool-categories.v1.json --write
#nullable enable

namespace GameBuddy.Stardew.Core.Generated;

/// <summary>The twelve canonical tool categories published by the Mod and accepted by the Host wire.</summary>
internal static class StardewToolCategories
{
    private static readonly string[] RawValues =
    {
        "axe",
        "pickaxe",
        "hoe",
        "watering_can",
        "fishing_rod",
        "weapon",
        "scythe",
        "shears",
        "milk_pail",
        "pan",
        "lantern",
        "raft",
    };

    internal static readonly IReadOnlyList<string> Values = Array.AsReadOnly(RawValues);

    internal static bool Contains(string? value) =>
        value is not null && Array.IndexOf(RawValues, value) >= 0;
}

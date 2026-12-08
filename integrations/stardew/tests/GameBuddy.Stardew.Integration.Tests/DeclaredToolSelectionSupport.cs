using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using StardewValley;
using StardewValley.Tools;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The readings <see cref="DeclaredToolSelectionTests"/> makes about one source region, kept beside it rather than inside it:
/// a test class that grows a helper per assertion crosses the class-size ceiling, and the ceiling is counting the assertions
/// this file exists to make, not its readers.
/// </summary>
internal static class DeclaredToolSelectionSupport
{
    /// <summary>
    /// Where the handler puts the actor's own selection back: the primitive itself, or the one helper that performs it and
    /// answers what the hand then holds. `RestoreRefusedTool` is not `WithRestoredTool`'s shape - it restores only a use
    /// that did not land, because a landed swing keeps its tool where the next tile needs it - so the helper IS the restore
    /// for those handlers, and the ones that used to inline the pair must not inline it again.
    /// </summary>
    public static int RestoreIndex(string body)
    {
        int direct = body.IndexOf("RestoreToolSelection(Game1.player, selection)", StringComparison.Ordinal);
        return direct >= 0 ? direct : body.IndexOf("RestoreRefusedTool(worked, selection)", StringComparison.Ordinal);
    }

    /// <summary>Whether one tool satisfies the WORD a claim names, asked through the Mod's own vocabulary.</summary>
    public static bool Satisfies(string word, Tool tool) => ExecutionManager.SatisfiesToolRequirement(tool, word);

    /// <summary>The claim an action's own registration publishes, read through the Mod's own resolver.</summary>
    public static FarmhandActionResourceTemplateClaim? Claim(string actionId) =>
        (FarmhandActionResourceTemplateClaim?)typeof(ExecutionManager)
            .GetMethod("DeclaredToolClaim", BindingFlags.NonPublic | BindingFlags.Static)!
            .Invoke(null, new object?[] { actionId });

    /// <summary>What the Mod's own resolver answers for one pack, for the action's declared tool.</summary>
    public static DeclaredToolResolution Resolve(IList<Item?> pack, string actionId) =>
        (DeclaredToolResolution)typeof(ExecutionManager)
            .GetMethod("ResolveDeclaredTool", BindingFlags.NonPublic | BindingFlags.Static)!
            .Invoke(null, new object?[] { pack, actionId })!;

    /// <summary>The evidence keys the Host pins, read out of the first key array of one validator's source region.</summary>
    public static IReadOnlyList<string> HostEvidenceKeys(string source, string marker, string endMarker)
    {
        int start = source.IndexOf(marker, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{marker} must exist in the Host adapter");
        int end = source.IndexOf(endMarker, start, StringComparison.Ordinal);
        end.Should().BeGreaterThan(start, $"{endMarker} must follow {marker}");
        string region = source[start..end];
        int arrayStart = region.IndexOf('[', 0);
        int arrayEnd = region.IndexOf(']', arrayStart);
        arrayStart.Should().BeGreaterThanOrEqualTo(0);
        arrayEnd.Should().BeGreaterThan(arrayStart);
        return Regex.Matches(region[arrayStart..arrayEnd], "\"([A-Za-z0-9_]+)\"")
            .Select(match => match.Groups[1].Value)
            .ToArray();
    }
}

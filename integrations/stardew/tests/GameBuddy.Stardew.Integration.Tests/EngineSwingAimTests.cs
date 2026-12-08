using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using FluentAssertions;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A SWING THE ENGINE PLAYS IS AIMED BY ENGINE STATE, NOT BY THE ARGUMENT.
///
/// <para>
/// `UseNativeToolOnTile(x, y)` passes the tile as a parameter, so the tile the engine works is the tile the caller
/// named. `BeginUsingTool()` is the other entry: the engine plays the animation and `Tool.DoFunction` asks
/// `GetToolLocation()`, whose answer prefers the actor's `lastClick` when the mouse was visible that frame and falls back
/// to the facing tile otherwise (measured live, round `bdc21ca6`: `target=46,17` tilled, then `target=46,16` answered
/// `before=none;after=none;tiles_changed=0` with `stamina_delta=-2`). So a handler that lights a swing must leave BOTH
/// halves of that address pointing at the tile it named, or the engine works a tile the receipt never names.
/// </para>
///
/// <para>
/// THE POPULATION IS THE SOURCE'S OWN: every `BeginUsingTool()` call site under `integrations/stardew`, derived by scanning
/// rather than listed here, so a third action that learns to swing is examined the first time it is written. THE PROPERTY
/// IS PER SITE, not per file: the aim must appear after the previous swing and before this one, so a copied method that
/// relies on an earlier site's `lastClick` fails here instead of only in a live game.
/// </para>
/// </summary>
public sealed class EngineSwingAimTests
{
    private readonly ITestOutputHelper output;

    public EngineSwingAimTests(ITestOutputHelper output)
    {
        this.output = output;
    }

    [Fact]
    public void EveryEngineSwingAimsTheEngineAtTheTileItNames()
    {
        List<(string File, int Line)> sites = SwingSites(out List<string> examinedFiles);
        this.output.WriteLine($"files examined: {testOutput(examinedFiles)}");
        this.output.WriteLine($"swing sites examined: {sites.Count} ({string.Join(", ", sites.Select(site => $"{site.File}:{site.Line}"))})");

        sites.Should().NotBeEmpty(
            "the engine's swing is used by the actions that are a swing; an empty population means this reader stopped "
                + "finding them, not that nothing swings");

        List<string> unaimed = UnaimedSwings();
        unaimed.Should().BeEmpty(
            "a swing that does not aim the engine first works whatever tile `GetToolLocation()` answers - measured "
                + "`bdc21ca6`, 5 of 22 `till_soil` receipts spent stamina and tilled nothing at the requested tile, and "
                + "`7f9c1c046^` is the revision where the soil seam had that shape");
    }

    /// <summary>
    /// THE CHECKER ITSELF MUST BE ABLE TO FAIL. The text below is the soil seam at `7f9c1c046^`, the revision the live
    /// round measured: facing and charge are set, `lastClick` is not, and the swing goes unaimed.
    /// </summary>
    [Fact]
    public void TheCheckerReportsASwingThatLightsWithoutAiming()
    {
        const string beforeTheFix = """
            FaceTileForToolSwing(Game1.player, targetX, targetY);
            Game1.player.toolPower.Value = charge;
            Game1.player.BeginUsingTool();
            Game1.player.EndUsingTool();
            """;
        UnaimedSwingsIn(beforeTheFix).Should().ContainSingle(
            "the revision the live round measured lights the swing after setting the facing and the charge, and never "
                + "sets `lastClick`, which is exactly the shape this gate exists to catch");

        const string afterTheFix = """
            FaceTileForToolSwing(Game1.player, targetX, targetY);
            Game1.player.lastClick = new Vector2(targetX * 64f + 32f, targetY * 64f + 32f);
            Game1.player.toolPower.Value = charge;
            Game1.player.BeginUsingTool();
            """;
        UnaimedSwingsIn(afterTheFix).Should().BeEmpty("with the click point set there is nothing to report");

        UnaimedSwingsIn("Game1.player.FacingDirection = 2;\nGame1.player.lastClick = Vector2.Zero;\nGame1.player.BeginUsingTool();")
            .Should().BeEmpty("both halves present is the whole requirement, whatever they are set to");

        UnaimedSwingsIn("Game1.player.lastClick = Vector2.Zero;\nGame1.player.BeginUsingTool();")
            .Should().ContainSingle("an aim without a facing is half an address, and the engine still decides the rest");
    }

    private static string testOutput(IReadOnlyList<string> files) => $"{files.Count}";

    /// <summary>
    /// The site list, and the files it came from, so a reader can see what was examined before believing the number.
    /// </summary>
    private static List<(string File, int Line)> SwingSites(out List<string> examined)
    {
        examined = SourceFiles();
        List<(string, int)> sites = new();
        foreach (string path in examined)
        {
            string source = File.ReadAllText(path);
            int from = 0;
            while (true)
            {
                int index = source.IndexOf("BeginUsingTool()", from, StringComparison.Ordinal);
                if (index < 0) break;
                sites.Add((Path.GetFileName(path), LineOf(source, index)));
                from = index + 1;
            }
        }

        return sites;
    }

    private static List<string> SourceFiles()
    {
        string directory = Path.Combine(TestRepositoryPaths.FindRepositoryRoot(), "integrations", "stardew");
        return Directory
            .GetFiles(directory, "*.cs", SearchOption.AllDirectories)
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}tests{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
            .OrderBy(path => path, StringComparer.Ordinal)
            .ToList();
    }

    private static List<string> UnaimedSwings()
    {
        List<string> unaimed = new();
        foreach (string path in SourceFiles())
        {
            foreach (string complaint in UnaimedSwingsIn(File.ReadAllText(path), Path.GetFileName(path)))
                unaimed.Add(complaint);
        }

        return unaimed;
    }

    private static List<string> UnaimedSwingsIn(string source, string file = "fixture.cs")
    {
        List<string> unaimed = new();
        int from = 0;
        int previousSwing = -1;
        while (true)
        {
            int index = source.IndexOf("BeginUsingTool()", from, StringComparison.Ordinal);
            if (index < 0) break;

            int aim = source.LastIndexOf("lastClick =", index, StringComparison.Ordinal);
            int facing = Math.Max(
                source.LastIndexOf("FacingDirection =", index, StringComparison.Ordinal),
                source.LastIndexOf("FaceTileForToolSwing(", index, StringComparison.Ordinal));

            if (aim <= previousSwing)
                unaimed.Add($"{file}:{LineOf(source, index)}: a swing that never sets `lastClick` - the engine answers `GetToolLocation()` from its own aim");
            if (facing <= previousSwing)
                unaimed.Add($"{file}:{LineOf(source, index)}: a swing that never sets a facing - the other half of the engine's aim is missing");

            previousSwing = index;
            from = index + 1;
        }

        return unaimed;
    }

    private static int LineOf(string source, int index)
    {
        int line = 1;
        for (int at = 0; at < index; at++)
            if (source[at] == '\n') line++;
        return line;
    }
}

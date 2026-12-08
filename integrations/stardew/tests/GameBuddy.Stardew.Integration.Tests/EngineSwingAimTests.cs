using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using FluentAssertions;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// AN ANIMATED TOOL USE TAKES NO TILE ARGUMENT, SO ITS TILE MUST COME FROM THE ONE PLACE THAT DECIDES IT.
///
/// <para>
/// <c>Tool.beginUsing</c>, <c>MilkPail.beginUsing</c> / <c>Shears.beginUsing</c> and <c>Farmer.useTool</c> all ask
/// <c>who.GetToolLocation()</c>, whose answer is the cursor's tile when the mouse was visible that frame and the facing tile
/// otherwise (<c>Character.cs:1243-1250</c>, <c>:1193-1241</c>). Steering that with <c>lastClick</c> works on exactly one of the two
/// paths, and the suite could not see the difference because the fixture turned the cursor fact off: measured `bdc21ca6`, 5 of 22
/// <c>till_soil</c> receipts spent stamina and tilled nothing at the requested tile once the swing was lit by the engine, and
/// `485147d9` then read 0 of 18 uncertain after the click point was written - the same code passing in one context and failing in the
/// other.
/// </para>
///
/// <para>
/// THE RULE, from `game-embodied-operator-runtime-architecture.md:99-106`: no production handler may steer the engine by writing the
/// actor's click point, and every <c>BeginUsingTool()</c> goes through the single managed entry
/// (<c>StartManagedToolSwing</c>), which arms the managed aim and gives it back when the swing ends. Both halves are derived from the
/// source, so the third action that learns to swing is examined the first time it is written.
/// </para>
/// </summary>
public sealed class EngineSwingAimTests
{
    /// <summary>A write of the actor's click point that steers it at a tile. A reset to zero is the engine's own bookkeeping.</summary>
    private static readonly Regex ClickSteer = new(@"lastClick\s*=\s*([^;]+);", RegexOptions.Compiled | RegexOptions.CultureInvariant);

    private readonly ITestOutputHelper output;

    public EngineSwingAimTests(ITestOutputHelper output)
    {
        this.output = output;
    }

    [Fact]
    public void NoProductionHandlerSteersTheEngineByClickPoint()
    {
        List<string> files = SourceFiles();
        this.output.WriteLine($"files examined: {files.Count}");

        List<string> steering = files.SelectMany(path => ClickPointSteers(File.ReadAllText(path), Path.GetFileName(path))).ToList();
        this.output.WriteLine($"click-point writes examined: {files.Count} file(s) · steering writes: {steering.Count}");

        steering.Should().BeEmpty(
            "a swing's tile must not be steered through the actor's click point: it works only while the cursor is visible, and " +
                "`game-embodied-operator-runtime-architecture.md:99-106` forbids it. `7f9c1c046` is the revision that wrote it for " +
                "`till_soil` and `machinesanimalsitemsactions.cs:488` carried it for `milk_animal`/`shear_animal`");
    }

    [Fact]
    public void EveryEngineSwingGoesThroughTheOneManagedEntry()
    {
        List<string> files = SourceFiles();
        List<string> sites = files
            .SelectMany(path => SwingSites(File.ReadAllText(path), Path.GetFileName(path)))
            .ToList();
        this.output.WriteLine($"files examined: {files.Count}");
        this.output.WriteLine($"swing sites examined: {sites.Count} ({string.Join(", ", sites)})");

        sites.Should().Contain(
            site => site.Contains("StartManagedToolSwing", StringComparison.Ordinal),
            "the managed entry is where a swing is lit; an empty or foreign population means this reader stopped finding it");
        List<string> outside = sites
            .Where(site => !site.Contains("StartManagedToolSwing", StringComparison.Ordinal))
            .ToList();
        outside.Should().BeEmpty(
            "every `BeginUsingTool()` must be inside `StartManagedToolSwing`, which arms the managed aim, sets the charge, releases " +
                "the swing and gives the aim back when it ends - a second site spells that sequence a second way");
    }

    /// <summary>
    /// A SWING NOBODY HOLDS CANNOT BE SETTLED.
    ///
    /// <para>
    /// Lighting the engine's swing is only half of a two-phase action: the body has to be held while the animation plays, or the next
    /// request is admitted over a running swing and no terminal is ever published for the first one. THE HOLD HAS TWO SHAPES and this
    /// reader takes both - a body slot (`slots.X.Assign(spec)`, what `till_soil` and `water_crop` do with `ToolSwing`) or a pending
    /// field the settle block reads (`this.activeX = spec`, what `milk_animal`/`shear_animal` do with their own). Written first as
    /// "must hold `ToolSwing`", this gate accused the animal actions of a defect they do not have: they are held, just by their own
    /// slot. That is why the checker counts mechanisms, not one name.
    /// </para>
    ///
    /// <para>
    /// The population is derived: every production file that calls the managed entry, counted against every file that holds a body.
    /// The entry's own file is the one place a declaration is expected instead of a hand-over, and that exemption is itself checked.
    /// </para>
    /// </summary>
    [Fact]
    public void EveryLitManagedSwingIsHeldByAbodySlotOrAPendingField()
    {
        List<string> examined = new();
        List<string> trouble = new();
        foreach (string path in SourceFiles())
        {
            string name = Path.GetFileName(path);
            if (string.Equals(name, "farmhandexecutioncontroller.managedtoolswing.cs", StringComparison.Ordinal))
            {
                File.ReadAllText(path).Should().Contain(
                    "bool StartManagedToolSwing(",
                    "the managed entry declares itself in its own file, which is the only reason that file may hold no body");
                continue;
            }

            string code = WithoutComments(File.ReadAllText(path));
            int lit = Regex.Matches(code, @"StartManagedToolSwing\s*\(").Count;
            if (lit == 0) continue;
            int held = Regex.Matches(code, @"slots\.\w+\.Assign\s*\(|this\.active\w+\s*=").Count;
            examined.Add($"{name}: {lit} lit / {held} held");
            if (held < lit)
            {
                trouble.Add(
                    $"{name}: {lit} swing(s) lit but only {held} held - a swing no body slot or pending field owns cannot be settled, " +
                    "and the actor is admitted for the next request while the engine is still animating");
            }
        }

        this.output.WriteLine($"managed entry callers examined: {examined.Count} ({string.Join("; ", examined)})");
        examined.Should().NotBeEmpty(
            "an empty population means this reader stopped finding the managed entry, which is the shape a vacuous pass takes");
        trouble.Should().BeEmpty("every lit managed swing must be held by a slot or a pending field: " + string.Join("; ", trouble));
    }

    /// <summary>
    /// THE CHECKER ITSELF MUST BE ABLE TO FAIL. The first text is the soil seam at `7f9c1c046`, the revision the live round measured.
    /// </summary>
    [Fact]
    public void TheCheckersReportTheTwoShapesTheyExistToCatch()
    {
        ClickPointSteers("Game1.player.lastClick = new Vector2(targetX * 64f + 32f, targetY * 64f + 32f);", "before.cs")
            .Should().ContainSingle("the revision `7f9c1c046` steers the engine through the click point");
        ClickPointSteers("Game1.player.lastClick = Vector2.Zero;", "reset.cs")
            .Should().BeEmpty("the engine's own reset is bookkeeping, not steering");
        ClickPointSteers("// a handler that writes Game1.player.lastClick = target is the fallback this gate forbids", "comment.cs")
            .Should().BeEmpty("a comment is not a write");

        SwingSites("Game1.player.BeginUsingTool();", "bare.cs")
            .Should().ContainSingle("a bare `BeginUsingTool()` is the shape this gate forbids");
        SwingSites("ExecutionManager.StartManagedToolSwing(x, y, 0);", "managed.cs")
            .Should().BeEmpty("the managed entry is not itself a site");
    }

    private static List<string> ClickPointSteers(string source, string file)
    {
        List<string> steering = new();
        string code = WithoutComments(source);
        foreach (Match match in ClickSteer.Matches(code))
        {
            string value = match.Groups[1].Value.Trim();
            if (value is "Vector2.Zero" or "default") continue;
            int line = code[..match.Index].Count(character => character == '\n') + 1;
            steering.Add($"{file}:{line}: `lastClick = {value}` steers the engine's aim at a tile");
        }

        return steering;
    }

    private static List<string> SwingSites(string source, string file)
    {
        List<string> sites = new();
        string code = WithoutComments(source);
        int from = 0;
        while (true)
        {
            int index = code.IndexOf("BeginUsingTool()", from, StringComparison.Ordinal);
            if (index < 0) break;
            int line = code[..index].Count(character => character == '\n') + 1;
            // The enclosing managed entry, if any, is the nearest `StartManagedToolSwing` before this site with no other
            // `BeginUsingTool()` between them - a second swing in the same method would be a second spell of the sequence.
            int managed = code.LastIndexOf("StartManagedToolSwing(", index, StringComparison.Ordinal);
            int previous = code.LastIndexOf("BeginUsingTool()", index, StringComparison.Ordinal);
            sites.Add(managed > previous ? $"{file}:{line} inside StartManagedToolSwing" : $"{file}:{line}");
            from = index + 1;
        }

        return sites;
    }

    /// <summary>The source with `///` and `//` comments removed, so a doc comment cannot satisfy or trip either rule.</summary>
    private static string WithoutComments(string source) =>
        string.Join(
            '\n',
            source
                .Split('\n')
                .Select(line =>
                {
                    int comment = line.IndexOf("//", StringComparison.Ordinal);
                    return comment < 0 ? line : line[..comment];
                }));

    private static List<string> SourceFiles()
    {
        string directory = Path.Combine(TestRepositoryPaths.FindRepositoryRoot(), "integrations", "stardew");
        return Directory
            .GetFiles(directory, "*.cs", SearchOption.AllDirectories)
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}tests{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}StrykerOutput{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
            .OrderBy(path => path, StringComparer.Ordinal)
            .ToList();
    }
}

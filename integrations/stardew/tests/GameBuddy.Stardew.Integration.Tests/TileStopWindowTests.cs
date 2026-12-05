using System;
using System.IO;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A WALK THAT STOPS ON THE TILE'S EDGE IS A WALK THAT SHOWS A SNAP BACK.
///
/// <para>
/// MEASURED 2026-12-06 (a 3x20 strip, reported by the player as "it walks, then flickers back"): the body controller halted
/// the moment the actor's integer tile matched the target, which happens one pixel after crossing the boundary. In
/// multiplayer the host extrapolates between the positions it receives, so a halt at the edge renders as a step forward and
/// a pull back.
/// </para>
/// <para>
/// THE FIRST VERSION OF THIS WINDOW COULD NEVER HAVE FIRED, and these cases are why the first version was wrong twice over:
/// the controller passed <see cref="Character.Position"/>, which is the bounding box's TOP-LEFT, while the game's own
/// <c>Tile</c> is <see cref="Character.StandingPixel"/> divided by 64 - a twenty-two pixel gap against a window eight wide;
/// and the branch it was wired into only runs AFTER the engine has ended the path controller, so a body that was still
/// walking never asked the question at all. The pair below is built from a real farmer and asks the body, not a point.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class TileStopWindowTests
{
    private static readonly Vector2 Tile = new(51f, 17f);

    [Fact]
    public void ABodyJustInsideTheBoundaryHasNotArrived()
    {
        // The pixel a tile field flips on: one pixel past the corner, which is thirty-one from the centre.
        Vector2 justInside = (Tile * TileStopWindow.TilePixels) + new Vector2(1f, 1f);

        TileStopWindow.Contains(justInside, Tile).Should().BeFalse(
            "the integer tile already matches here, and that is exactly the reading that halted the walk at the edge");
    }

    [Fact]
    public void ABodyAtTheCentreHasArrived()
    {
        TileStopWindow.Contains(TileStopWindow.Centre(Tile), Tile).Should().BeTrue(
            "the tile's own centre is where the path controller finishes");
        TileStopWindow.Contains(TileStopWindow.Centre(Tile) + new Vector2(3f, -2f), Tile).Should().BeTrue(
            "a few pixels off centre still reads as stopping inside the tile");
    }

    [Fact]
    public void AControllerThatHasFinishedStopsTheWalkWhereverTheFeetAre()
    {
        Vector2 atTheEdge = (Tile * TileStopWindow.TilePixels) + new Vector2(1f, 1f);

        TileStopWindow.HasArrived(atTheEdge, Tile, controllerFinished: true).Should().BeTrue(
            "the engine has no more steps to give, so waiting for a window it will never reach would hang the walk");
    }

    [Fact]
    public void TheWindowIsTheInnerEighthOfATile()
    {
        TileStopWindow.Pixels.Should().Be(TileStopWindow.TilePixels / 8f);
        TileStopWindow.Contains(TileStopWindow.Centre(Tile) + new Vector2(TileStopWindow.Pixels + 1f, 0f), Tile).Should()
            .BeFalse("one pixel outside the window is outside");
    }

    [Fact]
    public void ARealFarmerIsJudgedByItsFeetAndNotByItsBoxCorner()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        Farmer actor = world.Actor;

        MoveStandingPixelTo(actor, TileStopWindow.Centre(Tile));
        TileStopWindow.HasArrivedFor(actor, Tile, controllerFinished: false).Should().BeTrue(
            "the feet are at the tile's centre, which is where a walk ends");
        TileStopWindow.Contains(actor.Position, Tile).Should().BeFalse(
            $"Position is the bounding box's top-left corner ({actor.Position}), roughly (16, 16) from the feet - the "
                + "reading the first version of this fix passed, and which no walking body could ever satisfy");

        MoveStandingPixelTo(actor, (Tile * TileStopWindow.TilePixels) + new Vector2(1f, 1f));
        TileStopWindow.HasArrivedFor(actor, Tile, controllerFinished: false).Should().BeFalse(
            "one pixel past the boundary is the tile field flipping, not the walk arriving");
    }

    [Fact]
    public void TheWalkingBranchAsksTheWindowToo()
    {
        // source-invariant: the two branches of StardewBodyController's arrival check are the DECLARATION of where a walk may
        // stop, and the defect was that only one of them asked. Reading the source is the only way to assert that both do.
        // source-expiry: delete when the arrival decision moves into one function that both branches call.
        string source = File.ReadAllText(Path.Combine(RepositoryRoot(), "integrations", "stardew", "StardewBodyController.cs"));
        int asked = source.IndexOf("TileStopWindow.HasArrivedFor", StringComparison.Ordinal);
        asked.Should().BeGreaterThan(
            0,
            "the arrival decision must ask the window, and it must ask the BODY rather than a point a caller picks");
        source.IndexOf("TileStopWindow.HasArrivedFor", asked + 1, StringComparison.Ordinal).Should().Be(
            -1,
            "one reading, asked once: a second computation of the same window is how 04fbc5b88's two branches came to disagree");
        source.IndexOf("localPlayer.Position", StringComparison.Ordinal).Should().Be(
            -1,
            "Position is the bounding box's top-left corner; a reading of the feet must come from StandingPixel");
    }

    private static void MoveStandingPixelTo(Farmer actor, Vector2 standingPixel) =>
        actor.Position += standingPixel - actor.StandingPixel.ToVector2();

    private static string RepositoryRoot()
    {
        DirectoryInfo? directory = new(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "pnpm-workspace.yaml")))
            directory = directory.Parent;
        return directory?.FullName ?? throw new InvalidOperationException("repository_root_missing");
    }
}

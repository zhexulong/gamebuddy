using FluentAssertions;
using GameBuddy.Stardew.Core;
using Microsoft.Xna.Framework;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A WALK THAT STOPS ON THE TILE'S EDGE IS A WALK THAT SHOWS A SNAP BACK.
///
/// <para>
/// MEASURED 2026-12-06 (a 3x20 strip, reported by the player as "it walks, then flickers back"): the body controller halted
/// the moment the actor's integer tile matched the target, which happens one pixel after crossing the boundary. In
/// multiplayer the host extrapolates between the positions it receives, so a halt at the edge renders as a step forward and
/// a pull back. The fix is to stop INSIDE the tile, and the question that decides it is this predicate.
/// </para>
/// <para>
/// THE NUMBERS ARE THE MEASUREMENT: a tile is 64 pixels across, a fixture body placed with a `+8,+8` corner offset sits 24
/// pixels from the centre (so it is NOT settled), and a body the path controller brought to the tile stops within a few
/// pixels of the centre (so it IS).
/// </para>
/// </summary>
public sealed class TileStopWindowTests
{
    private static readonly Vector2 Tile = new(51f, 17f);

    [Fact]
    public void ABodyJustInsideTheBoundaryHasNotArrived()
    {
        // The pixel a tile field flips on: eight pixels in from the corner, which is twenty-four from the centre.
        Vector2 justInside = (Tile * TileStopWindow.TilePixels) + new Vector2(8f, 8f);

        TileStopWindow.Contains(justInside, Tile).Should().BeFalse(
            "the integer tile already matches here, and that is exactly the reading that halted the walk at the edge");
        TileStopWindow.HasArrived(justInside, Tile, controllerFinished: false).Should().BeFalse(
            "so the walk keeps running its last step instead of stopping at the boundary");
    }

    [Fact]
    public void ABodyAtTheCentreHasArrived()
    {
        TileStopWindow.Contains(TileStopWindow.Centre(Tile), Tile).Should().BeTrue(
            "the tile's own centre is where the path controller finishes");
        TileStopWindow.HasArrived(TileStopWindow.Centre(Tile) + new Vector2(3f, -2f), Tile, controllerFinished: false).Should()
            .BeTrue("a few pixels off centre still reads as stopping inside the tile");
    }

    [Fact]
    public void AControllerThatHasFinishedStopsTheWalkWhereverTheFeetAre()
    {
        Vector2 atTheEdge = (Tile * TileStopWindow.TilePixels) + new Vector2(8f, 8f);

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
}

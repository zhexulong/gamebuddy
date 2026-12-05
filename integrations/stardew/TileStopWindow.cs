using System;
using Microsoft.Xna.Framework;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// WHEN A WALK HAS ACTUALLY ARRIVED, IN PIXELS RATHER THAN IN WHOLE TILES.
///
/// <para>
/// The body controller used to answer "arrived" the moment the actor's integer tile matched the target
/// (<c>Vector2.DistanceSquared(localPlayer.Tile, target) &lt;= 0.04f</c>). A tile field flips as soon as the feet cross
/// one pixel of the boundary, so the walk was halted with the farmer standing on the tile's edge - and in multiplayer the
/// host extrapolates between positions, so it shows a step and then a snap back to where the halt happened. That is the
/// "walked, then flickered back" a player sees on every short step.
/// </para>
/// <para>
/// THE QUESTION HERE IS ONE NOBODY COULD ASK BEFORE because it needs the pixel position and the tile together: is the
/// actor INSIDE the tile it is on, close enough to its centre that stopping there looks like stopping? A tile is 64 pixels
/// across; the window below is the inner eighth, which no ordinary step passes through in a single frame.
/// </para>
/// </summary>
public static class TileStopWindow
{
    /// <summary>A tile is 64 pixels across, so its centre is half that from its corner.</summary>
    public const float TilePixels = 64f;

    /// <summary>
    /// How far from the tile's centre a stop still reads as "in this tile". Eight pixels is one eighth of a tile: inside the
    /// tile by a comfortable margin, and far enough that the path controller's own last step reaches it.
    /// </summary>
    public const float Pixels = 8f;

    /// <summary>Where the middle of <paramref name="tile"/> is, in world pixels.</summary>
    public static Vector2 Centre(Vector2 tile) =>
        new((tile.X * TilePixels) + (TilePixels / 2f), (tile.Y * TilePixels) + (TilePixels / 2f));

    /// <summary>
    /// Whether a body standing at <paramref name="position"/> is inside <paramref name="tile"/>'s stop window. The position is
    /// the actor's own, in world pixels; the tile is the one it is standing on.
    /// </summary>
    public static bool Contains(Vector2 position, Vector2 tile) =>
        Vector2.DistanceSquared(position, Centre(tile)) <= Pixels * Pixels;

    /// <summary>
    /// The stop window for an actor that has just had its tile field change: true when the feet are already deep enough into
    /// the tile to stop, false when the walk should be allowed to finish its last step.
    /// </summary>
    public static bool HasArrived(Vector2 standingPixel, Vector2 tile, bool controllerFinished) =>
        controllerFinished || Contains(standingPixel, tile);

    /// <summary>
    /// The same question asked of a body rather than of a point, because the point is the part that goes wrong:
    /// <see cref="Character.Position"/> is the TOP-LEFT of the bounding box and the game's own <c>Tile</c> is
    /// <see cref="Character.StandingPixel"/> divided by 64. Measured 2026-12-06: the call site passed Position, which sits
    /// roughly (16, 16) away from the feet at scale 4 - twenty-two pixels outside a window eight wide - so no walking body
    /// could ever have satisfied it. A caller cannot pick the wrong field here because it does not name one.
    /// </summary>
    public static bool HasArrivedFor(Character actor, Vector2 tile, bool controllerFinished) =>
        actor is not null && HasArrived(actor.StandingPixel.ToVector2(), tile, controllerFinished);
}

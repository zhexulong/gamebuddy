using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Buildings;
using GameBuddy.Stardew.Core;

namespace GameBuddy.Stardew;

public sealed partial class ModEntry
{
    /// <summary>The explosive this Given puts in the pack: the cheapest Cherry Bomb (`(O)286`), whose blast is three tiles.</summary>
    private const string UseBombFixtureItemId = "(O)286";

    /// <summary>
    /// use_bomb pre-attachment Given: one explosive in the pack, and a Farm tile the engine admits a placement on whose
    /// whole blast square holds nothing at all.
    ///
    /// The declared Givens are exactly the two the action does not produce itself: she must HOLD a bomb (a pack holding
    /// none is `bomb_not_held`, the action's own refusal rather than a fixture fact) and she must stand beside a tile
    /// whose blast cannot reach anything the boundary card protects - another farmer, a building's footprint, or a
    /// placed object/furniture the engine's `onExplosion` would take. The square is required to be EMPTY rather than
    /// merely free of those three classes, so the occupant list this Given hands the Mod's own admission is genuinely
    /// empty: nothing is filtered out, and no classification of the world is re-decided here.
    ///
    /// Nothing is lit. `Object.placementAction` and the engine's own fuse belong to production, and the engine alone
    /// decides when the sprite's counter runs out - the fact `bomb_detonated` may be read from.
    ///
    /// The bomber's own tile is deliberately allowed inside the square: the engine admits a placement only within the
    /// radius-1 ring while a Cherry Bomb reaches three tiles, so counting her would refuse every bomb the pack ever
    /// held. `BombBlastPolicy` states the same rule for the Mod's own refusal.
    /// </summary>
    private void InitializeNativeLocalUseBombFixture(Farmer player, Farm farm)
    {
        if (farm.map is null || farm.map.Layers.Count == 0)
            throw new InvalidOperationException("fixture_native_use_bomb_map_missing");

        if (!player.Items.Any(item => item is not null && BombBlastPolicy.IsBomb(item.QualifiedItemId)))
        {
            StardewValley.Object bomb = ItemRegistry.Create<StardewValley.Object>(UseBombFixtureItemId, 1);
            if (player.addItemToInventory(bomb) is not null)
                throw new InvalidOperationException("fixture_native_use_bomb_inventory_full");
        }

        StardewValley.Object? held = player.Items
            .OfType<StardewValley.Object>()
            .FirstOrDefault(item => BombBlastPolicy.IsBomb(item.QualifiedItemId));
        if (held is null)
            throw new InvalidOperationException("fixture_native_use_bomb_item_not_in_pack");
        // The radius the engine will use, read from the engine's own sprite constructor - the same reading the Mod's
        // admission takes, so the square this Given clears is the square the blast will cover.
        int radius = ExecutionManager.BombBlastRadiusTiles(held);
        if (radius <= 0)
            throw new InvalidOperationException("fixture_native_use_bomb_blast_radius_unreadable");

        int width = farm.map.Layers[0].LayerWidth;
        int height = farm.map.Layers[0].LayerHeight;
        List<(Vector2 Target, Vector2 Standing)> candidates = new();
        for (int x = 0; x < width; x++)
        {
            for (int y = 0; y < height; y++)
            {
                if (IsBombBlastSquareEmpty(farm, player, x, y, radius, out Vector2 standing))
                    candidates.Add((new Vector2(x, y), standing));
            }
        }
        if (candidates.Count == 0)
            throw new InvalidOperationException("fixture_native_use_bomb_clear_square_missing");

        // THE ENGINE'S PREDICATE IS ASKED LAST, because its own reach term depends on where the actor stands: warp to
        // the candidate's standing tile first, then let `playerCanPlaceItemHere` answer. A candidate it refuses is
        // walked past rather than armed, so this either finds a tile the Mod will admit or names the fact that none
        // exists.
        string? lastRefusal = null;
        foreach ((Vector2 target, Vector2 standingTile) in candidates)
        {
            player.warpFarmer(new StardewValley.Warp(0, 0, farm.NameOrUniqueName, (int)standingTile.X, (int)standingTile.Y, false));
            // THE FEET MOVE NOW, NOT ON THE NEXT FRAME. MEASURED 2026-12-08 (fourth live attempt): with `warpFarmer` alone
            // every candidate reported `reach=False;item_can_be_placed=False`, because the engine's reach term reads the actor's
            // CURRENT tile and a warp does not advance a frame in a pre-attachment Given. Placing the feet at the tile's own
            // centre - the same `TileStopWindow.Centre` a settled walk lands on - makes the actor's tile true before the
            // predicate is asked, which is what a controlled prerequisite setup is allowed to do.
            player.Position += TileStopWindow.Centre(standingTile) - player.StandingPixel.ToVector2();
            bool withinReach = Utility.playerCanPlaceItemHere(farm, held, (int)target.X * 64 + 32, (int)target.Y * 64 + 32, player);
            bool itemCanBePlaced = held.canBePlacedHere(farm, target);
            bool engineAdmits = withinReach && itemCanBePlaced;
            BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(new BombPlacementRequest(
                Slot: player.Items.IndexOf(held),
                SlotQualifiedItemId: held.QualifiedItemId,
                MapWidth: width,
                MapHeight: height,
                TileX: (int)target.X,
                TileY: (int)target.Y,
                EngineAdmitsPlacement: engineAdmits,
                BlastRadiusTiles: radius,
                Occupants: Array.Empty<BombBlastOccupant>()));
            if (!verdict.Admitted)
            {
                lastRefusal =
                    $"{verdict.ReasonCode}:{verdict.Evidence};reach={withinReach};item_can_be_placed={itemCanBePlaced};"
                    + $"standing={standingTile.X},{standingTile.Y};slot={player.Items.IndexOf(held)}";
                continue;
            }

            this.nativeLocalPlayerFixtureInitialized = true;
            this.Monitor.Log(
                "GameBuddy native-local-player initialized the use_bomb precondition before bridge attachment: "
                    + $"location={farm.NameOrUniqueName};item={held.QualifiedItemId};slot={player.Items.IndexOf(held)};"
                    + $"target={(int)target.X},{(int)target.Y};standing={(int)standingTile.X},{(int)standingTile.Y};"
                    + $"blast_radius_tiles={radius}; production alone lights the fuse and the engine alone runs it out.",
                LogLevel.Info);
            return;
        }

        throw new InvalidOperationException($"fixture_native_use_bomb_target_not_admitted:{lastRefusal ?? "none"}");
    }

    /// <summary>
    /// Whether a blast centred on (<paramref name="targetX"/>, <paramref name="targetY"/>) would reach nothing, and the
    /// adjacent tile the actor stands on to light it.
    ///
    /// The square is the engine's own bound (`BombBlastPolicy.Covers`, Chebyshev and inclusive), and every tile in it
    /// must be free of objects, furniture, building footprint and other farmers. The actor herself is not an occupant
    /// of a square she may stand inside; every OTHER farmer has to be checked, because a bomb damages every farmer
    /// whose own client puts them in the rectangle.
    /// </summary>
    private static bool IsBombBlastSquareEmpty(Farm farm, Farmer player, int targetX, int targetY, int radius, out Vector2 standing)
    {
        standing = Vector2.Zero;
        for (int x = targetX - radius; x <= targetX + radius; x++)
        {
            for (int y = targetY - radius; y <= targetY + radius; y++)
            {
                if (!BombBlastPolicy.Covers(targetX, targetY, radius, x, y))
                    continue;
                Vector2 tile = new(x, y);
                if (!farm.isTileOnMap(tile))
                    return false;
                if (farm.objects.ContainsKey(tile))
                    return false;
                foreach (StardewValley.Objects.Furniture piece in farm.furniture)
                    if (piece is not null && (int)piece.TileLocation.X == x && (int)piece.TileLocation.Y == y)
                        return false;
                foreach (Building building in farm.buildings)
                    if (building is not null && building.occupiesTile(x, y, applyTilePropertyRadius: true))
                        return false;
                foreach (Farmer farmer in farm.farmers)
                    if (farmer is not null
                        && !ReferenceEquals(farmer, player)
                        && farmer.TilePoint.X == x
                        && farmer.TilePoint.Y == y)
                        return false;
            }
        }

        // The ring the engine's own placement reach admits (`Utility.withinRadiusOfPlayer(x, y, 1, f)`): one step
        // orthogonally or diagonally off the target, standable by the body, and never the target itself.
        foreach ((int dx, int dy) in new[] { (1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1) })
        {
            Vector2 candidate = new(targetX + dx, targetY + dy);
            if (!farm.isTileOnMap(candidate) || !StardewBodyController.IsStandableTile(farm, player, candidate))
                continue;
            standing = candidate;
            return true;
        }

        return false;
    }
}

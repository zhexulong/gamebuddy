using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Objects;
using StardewValley.TerrainFeatures;

namespace GameBuddy.Stardew;

/// <summary>
/// One rectangle of the actor's location, answered in one round trip.
///
/// <para>
/// The published soil family is a square window around the actor with a cap, and the tasks this companion is given have
/// shapes: measured round42, she was asked for a 3x20 patch and received a 7x8 blob at 55% density, because the only
/// question she could ask was "what soil is near me". A planner that cannot ask "what is at (44..46, 12..31)" plans
/// from what it happened to see, which is how a strip becomes a blob.
/// </para>
/// <para>
/// It is a QUERY, not an action: no receipt, no postcondition, no program node, and no capability gate - the answer is a
/// reading of the world the actor is already standing in. Every fact in a row is owned by exactly one function, named
/// once in <see cref="PublishedFacts"/>: <c>tillable</c> is the predicate the soil discovery itself calls,
/// <c>passable</c> is the wrapper over the pathfinder's own step test, <c>occupantKind</c> is the classifier an action's
/// `Clears` declaration is read against, and the rest are the engine's stored state for the tile. A fact this class
/// computed a second way would be a second answer to a question the game already answers.
/// </para>
/// </summary>
internal static class TileAreaQuery
{
    /// <summary>
    /// The largest rectangle one answer carries, in tiles, DERIVED FROM THE FRAME BUDGET rather than guessed.
    ///
    /// <para>
    /// A fixed 1024 was a snapshot of nothing: measured 2026-12-05 (`d8a6f062`), a 36x21 = 756-tile survey serialized to
    /// 198,915 bytes - about 263 bytes per tile - so the answer crossed
    /// <see cref="BridgeProtocol.MaximumMessageBytes"/> (128 KiB) with 268 tiles still inside what this bound allowed, and
    /// the query came back as `tile_area_query_failed(bridge_rejected:response_serialization_failed)`: a transport
    /// explosion where the model needed a tile count. At the measured cost per tile the budget admits ~436 tiles, which
    /// keeps the documented 20x20 survey inside and refuses 32x32 by name.
    /// </para>
    /// </summary>
    internal const int BytesPerTileBudget = 300;

    internal static readonly int AreaLimit = Math.Max(1, BridgeProtocol.MaximumMessageBytes / BytesPerTileBudget);

    /// <summary>The bound on one coordinate and one side of the rectangle, shared with the wire validators on both sides.</summary>
    internal const int CoordinateLimit = 1000;

    /// <summary>
    /// Every fact a row publishes, and the ONE function that owns it.
    ///
    /// <para>
    /// This table is the declaration <c>tools/audit-stardew-discovery-channels.mjs</c> reads against the wire: a field
    /// added to the row without an owner here is a finding, and an owner that no longer exists is a finding. The
    /// <c>SharedWith</c> column names the OTHER publication that must be computed from the same owner - the soil
    /// discovery calls <see cref="ExecutionManager.IsTillableTile"/> for the same tiles this query calls it for, so
    /// "tillable here" and "soil there" cannot become two different questions, and the `for_each` pass reads
    /// <c>occupantKind</c> from the classifier this row publishes it from, so a filter written against the rectangle
    /// claims the rows the pass's own `where: [{ occupant: ... }]` claims.
    /// </para>
    /// </summary>
    internal static readonly (string Fact, string Owner, string? SharedWith)[] PublishedFacts =
    {
        ("x", "TileAreaQuery.DescribeTile", null),
        ("y", "TileAreaQuery.DescribeTile", null),
        ("tillable", "ExecutionManager.IsTillableTile", "ExecutionManager.DiscoverSoilTiles"),
        ("occupant", "ExecutionManager.DescribeTileOccupant", null),
        ("occupantKind", "TileOccupancy.Of", "FarmhandForEachFarmWorld.ReadRow"),
        ("hoed", "TileAreaQuery.DescribeTile", null),
        ("watered", "TileAreaQuery.DescribeTile", null),
        ("crop", "TileAreaQuery.DescribeTile", null),
        ("passable", "StardewBodyController.IsWalkableTile", null),
        ("surface", "GroundSurface.At", "ExecutionManager.DiscoverSoilTiles"),
        ("treeSpecies", "TileAreaQuery.DescribeTile", null),
        ("treeGrowthStage", "TileAreaQuery.DescribeTile", null),
        ("treeMoss", "TileAreaQuery.DescribeTile", null),
        ("treeStump", "TileAreaQuery.DescribeTile", null),
        ("treeTapped", "TileAreaQuery.DescribeTile", null),
        ("detail", "TileAreaQuery.DescribeTileDetail", null),
    };

    /// <summary>
    /// The answer to one rectangle, decided in a fixed order so a refusal never depends on the world it could not read:
    /// a malformed rectangle, then the area bound, then whether there is a world, then the map's own edges.
    ///
    /// <para>
    /// The actor is a parameter rather than a read of <c>Game1.player</c>, for the same reason
    /// <see cref="ExecutionManager.DiscoverSoilTiles"/> takes it: the projection is then driveable against a built
    /// world, and "which tiles" stays a question about the argument instead of about process state.
    /// </para>
    /// </summary>
    internal static BridgeTileAreaQueryResult Answer(Farmer? actor, int x, int y, int w, int h, int revision)
    {
        if (w < 1 || h < 1)
            return Refused("invalid_rectangle", $"inspect_tiles_invalid_rectangle:{Text(w)}x{Text(h)}", x, y, w, h, revision);

        if ((long)w * h > AreaLimit)
            return Refused("area_too_large", $"inspect_tiles_area_too_large:{Text(AreaLimit)}:{Text(w)}x{Text(h)}", x, y, w, h, revision);

        GameLocation? location = actor?.currentLocation;
        if (actor is null || location is null)
            return Refused("world_unavailable", "inspect_tiles_world_unavailable", x, y, w, h, revision);

        List<string> outside = OutsideCorners(location, x, y, w, h, out string bounds);
        if (outside.Count > 0)
            return Refused("off_map", $"inspect_tiles_off_map:{string.Join(",", outside)}:map={bounds}", x, y, w, h, revision);

        GroundSurface surfaces = GroundSurface.Of(location);
        List<BridgeTileAreaRow> rows = new(w * h);
        for (int tileY = y; tileY < y + h; tileY++)
            for (int tileX = x; tileX < x + w; tileX++)
                rows.Add(DescribeTile(location, actor, surfaces, tileX, tileY));

        BridgeTileAreaQueryResult answer = new(
            "answered",
            null,
            x,
            y,
            w,
            h,
            location.NameOrUniqueName,
            revision,
            AreaLimit,
            rows,
            Omitted: w * h - rows.Count);
        // THE BOUND IS THE FRAME, NOT A TILE COUNT. A row's `detail` decides how many bytes a tile costs, so the area limit
        // above can only be an estimate; this is the fact itself. Refused here it reaches the model as a rectangle it can
        // shrink, instead of crossing the pipe as `response_serialization_failed` (measured 2026-12-05, `d8a6f062`:
        // 756 tiles, 198,915 bytes).
        if (!BridgeProtocol.TrySerialize(answer, out _, out string sizeRefusal) && sizeRefusal == "message_too_large")
            return Refused("answer_too_large",
                $"inspect_tiles_answer_too_large:{Text(BridgeProtocol.LastFrameSizeBytes)}:{Text(w * h)}:reduce_the_rectangle",
                x, y, w, h, revision);
        return answer;
    }
    /// <summary>
    /// One tile's facts, read once each: the <c>HoeDirt</c> is fetched a single time so <c>hoed</c>, <c>watered</c> and
    /// <c>crop</c> cannot describe three different readings of one tile.
    /// </summary>
    private static BridgeTileAreaRow DescribeTile(GameLocation location, Farmer actor, GroundSurface surfaces, int x, int y)
    {
        HoeDirt? soil = location.GetHoeDirtAtTile(new Vector2(x, y));
        // THE TREE IS READ ONCE, the same way the soil is, so the five facts below cannot describe five different readings
        // of one tile. A tile with no tree publishes NULL rather than false: "there is no tree here" and "a tree without
        // moss" are two facts, and the row that conflated them would make every grass tile look like a felled tree.
        var tile = new Vector2(x, y);
        StardewValley.TerrainFeatures.Tree? tree =
            location.terrainFeatures.TryGetValue(tile, out StardewValley.TerrainFeatures.TerrainFeature feature)
                && feature is StardewValley.TerrainFeatures.Tree found
                ? found
                : null;
        return new BridgeTileAreaRow(
            X: x,
            Y: y,
            Tillable: ExecutionManager.IsTillableTile(location, x, y),
            Occupant: ExecutionManager.DescribeTileOccupant(location, x, y),
            OccupantKind: TileOccupancy.Of(location, x, y),
            Hoed: soil is not null,
            Watered: soil is not null && soil.state.Value == HoeDirt.watered,
            Crop: soil?.crop is not null,
            Passable: StardewBodyController.IsWalkableTile(location, actor, tile),
            Surface: surfaces.At(x, y).Surface,
            TreeSpecies: tree?.treeType.Value,
            TreeGrowthStage: tree?.growthStage.Value,
            TreeMoss: tree?.hasMoss.Value,
            TreeStump: tree?.stump.Value,
            TreeTapped: tree?.tapped.Value,
            Detail: DescribeTileDetail(location, x, y, tile, soil));
    }

    internal static string? DescribeTileDetail(GameLocation location, int x, int y, Vector2 tile, HoeDirt? soil)
    {
        List<string> parts = new();
        AddCropDetail(soil, parts);
        if (location.objects.TryGetValue(tile, out StardewValley.Object? obj) && obj is not null
            && DescribeObjectDetail(obj) is string objDetail)
            parts.Add(objDetail);
        AddStructureDetail(location, x, y, tile, parts);

        string? action = location.doesTileHaveProperty(x, y, "Action", "Buildings");
        if (!string.IsNullOrWhiteSpace(action))
            parts.Add($"交互:{action.Trim()}");
        if (location.hasTileAt(x, y, "Front"))
            parts.Add("前景(Front)");

        if (parts.Count == 0)
            return null;
        string joined = string.Join(" · ", parts);
        return joined.Length <= 192 ? joined : joined[..192];
    }

    private static void AddCropDetail(HoeDirt? soil, List<string> parts)
    {
        if (soil?.crop is not Crop crop)
            return;
        string? cropName = SafeCropDisplayName(crop);
        string growth = crop.dead.Value
            ? "枯萎"
            : IsCropReady(crop)
                ? "可收"
                : $"阶段{crop.currentPhase.Value}/{Math.Max(1, crop.phaseDays.Count - 1)}";
        parts.Add(string.IsNullOrWhiteSpace(cropName) ? growth : $"{cropName} {growth}");
    }

    private static void AddStructureDetail(GameLocation location, int x, int y, Vector2 tile, List<string> parts)
    {
        if (TileOccupancy.FindFurnitureAt(location, x, y) is Furniture piece)
        {
            string label = SafeItemDisplayName(piece);
            parts.Add(piece.rotations.Value > 1 ? $"{label}(朝向{piece.currentRotation.Value})" : label);
        }
        if (TileOccupancy.FindBuildingAt(location, tile) is Building building)
        {
            string name = string.IsNullOrWhiteSpace(building.buildingType.Value) ? "建筑" : building.buildingType.Value;
            string doorTag = building.humanDoor.X + building.tileX.Value == x && building.humanDoor.Y + building.tileY.Value == y
                ? "(门)"
                : string.Empty;
            string buildTag = building.daysOfConstructionLeft.Value > 0
                ? $"(在建{building.daysOfConstructionLeft.Value}天)"
                : string.Empty;
            parts.Add($"{name}{doorTag}{buildTag}");
        }
    }

    private static string? DescribeObjectDetail(StardewValley.Object obj)
    {
        if (obj.IsBreakableStone() || obj.IsWeeds() || obj.IsTwig())
            return null;

        string name = SafeItemDisplayName(obj);
        bool isMachine = false;
        try
        {
            isMachine = Game1.content is not null && obj.GetMachineData() is not null;
        }
        catch
        {
            isMachine = false;
        }
        if (isMachine)
        {
            if (obj.readyForHarvest.Value && obj.heldObject.Value is not null)
                return $"{name} 可收:{SafeItemDisplayName(obj.heldObject.Value)}";
            if (obj.heldObject.Value is not null && obj.MinutesUntilReady > 0)
                return $"{name} 加工:{SafeItemDisplayName(obj.heldObject.Value)}(剩{obj.MinutesUntilReady}分)";
            return $"{name} 空闲";
        }

        if (obj is Chest chest)
        {
            int itemCount = chest.Items.Count(item => item is not null);
            return $"{name}({itemCount}件)";
        }

        if (obj is Sign sign && sign.displayItem.Value is not null)
            return $"{name}:{SafeItemDisplayName(sign.displayItem.Value)}";

        return name;
    }

    private static bool IsCropReady(Crop crop) =>
        crop.currentPhase.Value >= crop.phaseDays.Count - 1
        && (!crop.fullyGrown.Value || crop.dayOfCurrentPhase.Value <= 0);

    private static string? SafeCropDisplayName(Crop crop)
    {
        string harvestId = crop.indexOfHarvest.Value;
        if (string.IsNullOrWhiteSpace(harvestId))
            return null;
        try
        {
            if (Game1.objectData is not null)
            {
                string qualifiedId = harvestId.StartsWith("(", StringComparison.Ordinal)
                    ? harvestId
                    : ItemRegistry.type_object + harvestId;
                var data = ItemRegistry.GetData(qualifiedId);
                if (data is not null && !string.IsNullOrWhiteSpace(data.DisplayName))
                    return data.DisplayName;
            }
        }
        catch
        {
            // Headless fixtures without loaded content data fall back to harvest item id.
        }
        return harvestId;
    }

    private static string SafeItemDisplayName(Item item)
    {
        try
        {
            if (Game1.content is not null && !string.IsNullOrWhiteSpace(item.DisplayName))
                return item.DisplayName;
        }
        catch
        {
            // Headless mocks without localized content fall back to raw Name / QualifiedItemId.
        }
        return !string.IsNullOrWhiteSpace(item.Name) ? item.Name : item.QualifiedItemId;
    }

    /// <summary>
    /// The named edges of the rectangle that fall outside the map's own bounds, and the map size they were measured
    /// against.
    ///
    /// <para>
    /// Naming the CORNER is what lets a caller repair the request: "off the map" alone leaves it guessing whether to
    /// move the origin, shrink the rectangle or ask a different location. The map is the one authority on its own size,
    /// and a rectangle that starts on the map and runs off the east edge satisfies the area bound while describing
    /// ground that does not exist.
    /// </para>
    /// </summary>
    private static List<string> OutsideCorners(GameLocation location, int x, int y, int w, int h, out string bounds)
    {
        int width = location.map.Layers[0].LayerWidth;
        int height = location.map.Layers[0].LayerHeight;
        bounds = $"{Text(width)}x{Text(height)}";
        List<string> corners = new(2);
        if (x < 0) corners.Add("west");
        if (y < 0) corners.Add("north");
        if ((long)x + w > width) corners.Add("east");
        if ((long)y + h > height) corners.Add("south");
        return corners;
    }

    private static BridgeTileAreaQueryResult Refused(
        string status,
        string detail,
        int x,
        int y,
        int w,
        int h,
        int revision) =>
        new(status, detail, x, y, w, h, null, revision, AreaLimit, null, Omitted: 0);

    private static string Text(int value) => value.ToString(CultureInfo.InvariantCulture);
}

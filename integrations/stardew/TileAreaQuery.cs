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
/// One question about the actor's location: a rectangle of tiles, or a list of named points, answered in one round trip.
///
/// <para>
/// The published soil family is a square window around the actor with a cap, and the tasks this companion is given have
/// shapes: measured round42, she was asked for a 3x20 patch and received a 7x8 blob at 55% density, because the only
/// question she could ask was "what soil is near me". A planner that cannot ask "what is at (44..46, 12..31)" plans
/// from what it happened to see, which is how a strip becomes a blob.
/// </para>
/// <para>
/// One question, TWO SHAPES. A rectangle is ground a task wants shaped (`x..x+w-1` by `y..y+h-1`); a point list is the
/// tiles a caller already named, answered in the order it named them. Both are the same reading of the same world, so
/// both go through the same <see cref="DescribeTile"/>, the same <see cref="PublishedFacts"/> owners and the same frame
/// budget - a point answer that classified a tile differently from a rectangle answer would be a second reading.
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
    /// The largest RECTANGLE one question may name, in tiles: ONE WHOLE MAP, and nothing narrower.
    ///
    /// <para>
    /// THIS NUMBER IS NOT A MESSAGE BUDGET. It used to be `MaximumMessageBytes / BytesPerTileBudget` = 436 tiles, which was
    /// the cost of one FAT row per tile (~263 bytes, measured 2026-12-05 `d8a6f062`: 756 tiles = 198,915 bytes) mistaken for
    /// a bound on the task. A farm region is 80x65 = 5,200 tiles and a 3x20 strip is 60, so a bound derived from the row's
    /// own bloat refused every question a plan actually asks. The grid encoding
    /// (<see cref="GameBuddy.Stardew.Core.Protocol.TileAreaGridEncoding"/>) costs one character per tile, which makes the
    /// message the page's business: a rectangle larger than one message is read in several pages at
    /// <see cref="MaximumTileAreaPages"/> apiece, and the Host assembles them into ONE answer, so the model never writes a
    /// paging loop.
    /// </para>
    /// <para>
    /// What is left here is the ceiling that keeps a malformed or hostile frame from asking for a million tiles: 40,000 is
    /// 200x200, larger than the largest vanilla map (the Farm is 80x65), and a rectangle past it is refused by name with the
    /// ceiling and the requested size - `inspect_tiles_area_too_large:40000:1000x1000`.
    /// </para>
    /// transport-limit: integrations/stardew/src/Core/Protocol/BridgeProtocol.cs MaximumMessageBytes
    /// </summary>
    internal const int MaximumAreaTiles = 40_000;

    /// <summary>
    /// What one page keeps back from the frame for the answer's own header, the page block and the JSON around the grid.
    /// The page's content is measured against the frame afterwards, so this reserve only decides where to STOP reading.
    /// </summary>
    internal const int PageReserveBytes = 6 * 1024;

    /// <summary>
    /// How many bytes of grid one page fills before it stops reading. It is settable because "a paged read equals a direct
    /// read" can only be asserted on a world small enough to read twice: the test lowers it to force several pages of one
    /// rectangle, and restores it.
    /// </summary>
    internal static int PageByteBudget { get; set; } = BridgeProtocol.MaximumMessageBytes - PageReserveBytes;

    /// <summary>
    /// How many pages one assembled rectangle may take before the read is refused BY NAME.
    ///
    /// <para>
    /// The Host loops the Mod's cursor and hands the model one answer, so the loop needs a bound that is the rectangle's,
    /// not the transport's: at the ceiling (40,000 tiles) and the most expensive tile the encoder can write (a 256-character
    /// detail, ~460 tiles per page) that is 87 pages, and a run of shorter ones cannot exceed it either because a page always
    /// carries at least one tile. 128 is that arithmetic rounded up, and a read that somehow needs more is refused rather than
    /// returned short.
    /// </para>
    /// </summary>
    internal const int MaximumTileAreaPages = 128;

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

        if ((long)w * h > MaximumAreaTiles)
            return Refused("area_too_large", $"inspect_tiles_area_too_large:{Text(MaximumAreaTiles)}:{Text(w)}x{Text(h)}", x, y, w, h, revision);

        GameLocation? location = actor?.currentLocation;
        if (actor is null || location is null)
            return Refused("world_unavailable", "inspect_tiles_world_unavailable", x, y, w, h, revision);

        List<string> outside = OutsideCorners(location, x, y, w, h, out string bounds);
        if (outside.Count > 0)
            return Refused("off_map", $"inspect_tiles_off_map:{string.Join(",", outside)}:map={bounds}", x, y, w, h, revision);

        return PageOf(
            actor,
            location,
            new TileAreaQuestion(location.NameOrUniqueName, x, y, w, h, Points: null, Total: w * h),
            start: 0,
            revision);
    }

    /// <summary>
    /// The answer to a DISCRETE POINT LIST: one row per point that was named, read now out of the live location.
    ///
    /// <para>
    /// WHY THIS EXISTS. Measured 2026-12-05 (`cadc09cb`, line 24): `stardew_observe({ tiles: [...] })` with no `kinds`
    /// was answered out of the six-tile published snapshot, so a coordinate twenty tiles away came back `未覆盖` - a
    /// tile the map already held, reported as unreadable because it was outside a publication radius that has nothing to
    /// do with the question. The points name tiles, and the Mod can read a tile wherever it stands, so the answer reads
    /// them.
    /// </para>
    /// <para>
    /// THE SAME THREE THINGS AS THE RECTANGLE, on purpose: <see cref="DescribeTile"/> builds every row (there is no
    /// second row builder and no second occupancy classifier), the same pages carry them and the same words refuse them -
    /// <c>off_map</c> with the coordinate and the map size, <c>world_unavailable</c>, <c>area_too_large</c>. The one shape
    /// difference is the answer's box: a point list has no rectangle, so it states the SIZE OF ITS QUESTION - <c>w</c> is
    /// the number of points asked about, <c>h</c> is one row per point - which keeps the answer's own invariant
    /// <c>rows.Count + Omitted == w * h</c> true for a reader that only knows the rectangle's arithmetic. Because that
    /// box would otherwise read as a strip, the answer also says WHICH FORM it answered in `detail`
    /// (<c>inspect_tiles_points:3</c>), and the coordinates are the points the caller named, in its own order.
    /// </para>
    /// </summary>
    internal static BridgeTileAreaQueryResult AnswerTiles(Farmer? actor, IReadOnlyList<BridgeTilePoint>? tiles, int revision)
    {
        IReadOnlyList<BridgeTilePoint> points = tiles ?? Array.Empty<BridgeTilePoint>();
        // A point list that names nothing covers zero tiles: the same malformed question a zero-sided rectangle is, so it
        // is answered with the same word rather than as an empty reading of the world.
        if (points.Count == 0)
            return RefusedTiles("invalid_rectangle", "inspect_tiles_invalid_rectangle:0x0", points, revision);

        GameLocation? location = actor?.currentLocation;
        if (actor is null || location is null)
            return RefusedTiles("world_unavailable", "inspect_tiles_world_unavailable", points, revision);

        List<string> outside = OutsidePoints(location, points, out string bounds);
        if (outside.Count > 0)
            return RefusedTiles("off_map", $"inspect_tiles_off_map:{string.Join(",", outside)}:map={bounds}", points, revision);

        return PageOf(
            actor,
            location,
            new TileAreaQuestion(location.NameOrUniqueName, points[0].X, points[0].Y, points.Count, 1, points, points.Count),
            start: 0,
            revision);
    }

    /// <summary>
    /// The NEXT page of the question a previous answer's cursor named.
    ///
    /// <para>
    /// THE CURSOR IS THE MOD'S OWN (<see cref="TileAreaCursor"/>): it carries the question and the index this read resumes
    /// at, so a page is decided here rather than by a Host that would have to re-derive the rectangle. Its refusals are
    /// named for the same reason every other refusal is: a cursor that does not parse, or one minted in a location the
    /// actor has since left, must not be answered with tiles from a different world - <c>invalid_cursor</c> and
    /// <c>location_changed</c> say which.
    /// </para>
    /// </summary>
    internal static BridgeTileAreaQueryResult Resume(Farmer? actor, string? cursor, int revision)
    {
        if (!TileAreaCursor.TryRead(cursor, out TileAreaQuestion? question, out string reason) || question is null)
            return Refused("invalid_cursor", $"inspect_tiles_invalid_cursor:{reason}", 0, 0, 0, 0, revision);

        GameLocation? location = actor?.currentLocation;
        if (actor is null || location is null)
            return Refused("world_unavailable", "inspect_tiles_world_unavailable", question.X, question.Y, question.W, question.H, revision);

        if (!string.Equals(question.Location, location.NameOrUniqueName, StringComparison.Ordinal))
            return Refused(
                "location_changed",
                $"inspect_tiles_location_changed:{question.Location}:{location.NameOrUniqueName}",
                question.X,
                question.Y,
                question.W,
                question.H,
                revision);

        string bounds;
        List<string> outside = question.Points is null
            ? OutsideCorners(location, question.X, question.Y, question.W, question.H, out bounds)
            : OutsidePoints(location, question.Points, out bounds);
        if (outside.Count > 0)
            return Refused("off_map", $"inspect_tiles_off_map:{string.Join(",", outside)}:map={bounds}", question.X, question.Y, question.W, question.H, revision);

        return PageOf(actor, location, question, question.Next, revision);
    }

    /// <summary>One page of one question: read from <paramref name="start"/>, measured against the frame, and stated.</summary>
    private static BridgeTileAreaQueryResult PageOf(
        Farmer actor,
        GameLocation location,
        TileAreaQuestion question,
        int start,
        int revision)
    {
        GroundSurface surfaces = GroundSurface.Of(location);
        List<BridgeTileAreaRow> rows = ReadPage(location, actor, surfaces, question, start, out int next);
        return AnswerOf(location, question, start, rows, revision);
    }

    /// <summary>
    /// The tiles one page carries, read through the one row builder until the next tile would cross the page budget.
    ///
    /// <para>
    /// THE PAGE IS READ, NOT RE-READ. A question is answered in pages so that one message never carries more than the frame
    /// admits; reading the WHOLE rectangle once per page would put a farm's thousands of tile lookups on the game thread
    /// once per round trip. The estimate is an upper bound (the encoder's own arithmetic), and
    /// <see cref="AnswerOf"/> measures the finished page against the real serializer - so an estimate that ran low shrinks
    /// a page rather than crossing the pipe.
    /// </para>
    /// <para>
    /// A page always carries at least one tile, even when that one tile alone is over the budget: the page is refused by
    /// name by <see cref="AnswerOf"/> in that case, because a zero-tile answer with <c>hasMore</c> would be a read that
    /// makes no progress.
    /// </para>
    /// </summary>
    private static List<BridgeTileAreaRow> ReadPage(
        GameLocation location,
        Farmer actor,
        GroundSurface surfaces,
        TileAreaQuestion question,
        int start,
        out int next)
    {
        List<BridgeTileAreaRow> rows = new();
        HashSet<BridgeTileAreaCell> legend = new();
        // The answer's own header, its page block and the JSON around the grid: a page budget the grid then fills.
        int bytes = 512;
        int at = start;
        for (; at < question.Total; at++)
        {
            (int x, int y) = question.Position(at);
            BridgeTileAreaRow row = DescribeTile(location, actor, surfaces, x, y);
            BridgeTileAreaCell cell = TileAreaGridEncoding.CellOf(row);
            int added = TileAreaGridEncoding.EstimateTileBytes(row)
                + (legend.Add(cell) ? TileAreaGridEncoding.EstimateCellBytes(cell) : 0);
            if (rows.Count > 0 && bytes + added > PageByteBudget) break;
            bytes += added;
            rows.Add(row);
        }

        next = at;
        return rows;
    }

    /// <summary>
    /// The answer for one page: its box is the QUESTION's, its rows are this page's slice, and `page` says where the slice
    /// starts, how many tiles the question holds and whether a page follows.
    /// </summary>
    private static BridgeTileAreaQueryResult AnswerOf(
        GameLocation location,
        TileAreaQuestion question,
        int start,
        List<BridgeTileAreaRow> rows,
        int revision)
    {
        int count = rows.Count;
        while (true)
        {
            int end = start + count;
            bool hasMore = end < question.Total;
            BridgeTileAreaQueryResult answer = new(
                "answered",
                question.Points is null ? null : $"inspect_tiles_points:{Text(question.Total)}",
                question.X,
                question.Y,
                question.W,
                question.H,
                // The place WORD, the same value `snapshot.location` carries: the Host merges a read rectangle into the
                // map it names and withdraws stale tiles against that window (`tileObservationOf`), so an instanced
                // interior's identity here would answer "no reading for this map" beside a worksheet that has one.
                ExecutionManager.LocationLabel(location),
                revision,
                MaximumAreaTiles,
                rows.GetRange(0, count),
                Omitted: 0,
                new BridgeTileAreaPage(
                    start,
                    question.Total,
                    hasMore,
                    hasMore ? TileAreaCursor.Mint(question, end) : null,
                    question.Points is null ? null : question.Points.Skip(start).Take(count).ToList()));
            if (BridgeProtocol.TrySerialize(answer, out _, out string sizeRefusal) || sizeRefusal != "message_too_large")
                return answer;
            // The page is measured against the FRAME, so a page that does not fit is shrunk rather than refused: halving
            // keeps the trials logarithmic, and only a page of ONE tile that still does not fit is a refusal - the one
            // shape where the grid costs more than the frame for a single tile.
            if (count <= 1)
                return Refused(
                    "answer_too_large",
                    $"inspect_tiles_answer_too_large:{Text(BridgeProtocol.LastFrameSizeBytes)}:{Text(question.W)}:reduce_the_rectangle_width",
                    question.X,
                    question.Y,
                    question.W,
                    question.H,
                    revision);
            count = Math.Max(1, count / 2);
        }
    }

    /// <summary>
    /// One question, whole: a rectangle whose tiles are `x..x+w-1` by `y..y+h-1` in row-major order, or the points a caller
    /// named. <see cref="Position"/> is the ONLY statement of that order, so a page's cells and the Host's decode cannot
    /// disagree about which tile an index names.
    /// </summary>
    internal sealed record TileAreaQuestion(
        string Location,
        int X,
        int Y,
        int W,
        int H,
        IReadOnlyList<BridgeTilePoint>? Points,
        int Total)
    {
        /// <summary>The index this question's next page resumes at, for a question read out of a cursor.</summary>
        internal int Next { get; init; }

        internal (int X, int Y) Position(int index) => this.Points is { } points
            ? (points[index].X, points[index].Y)
            : (this.X + index % this.W, this.Y + index / this.W);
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
            Detail: DescribeTileDetail(location, actor, x, y, tile, soil));
    }

    internal static string? DescribeTileDetail(GameLocation location, Farmer? actor, int x, int y, Vector2 tile, HoeDirt? soil)
    {
        List<string> parts = new();
        AddCropDetail(soil, parts);
        AddResourceClumpDetail(location, actor, x, y, parts);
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
        string growth = DescribeCropGrowth(crop);
        parts.Add(string.IsNullOrWhiteSpace(cropName) ? growth : $"{cropName} {growth}");
    }

    /// <summary>
    /// What state one crop is in, in the words this surface uses - one derivation, so the observe row and any caller
    /// that needs the same fact cannot disagree.
    ///
    /// <para>
    /// A REGROWING CROP IN COOLDOWN IS NOT `阶段5/5`. Measured `7773bb92` (atMs 262912): a strawberry picked with
    /// <c>regrows=true;phase_after=5;day_of_phase_after=4</c> prints its last phase, which reads as "five of five, done"
    /// - so the next observation looked ripe and the companion spent three turns on `harvest_target_unavailable` about
    /// the plant she had just picked (`a28619a4` repeated it). The engine's own <see cref="Crop.RegrowsAfterHarvest"/>
    /// plus <c>fullyGrown</c> decide the state; the word is what makes it readable.
    /// </para>
    /// </summary>
    internal static string DescribeCropGrowth(Crop crop)
    {
        if (crop.dead.Value)
            return "枯萎";
        if (IsCropReady(crop))
            return "可收";
        if (crop.fullyGrown.Value && crop.RegrowsAfterHarvest())
            return "再生冷却";
        return $"阶段{crop.currentPhase.Value}/{Math.Max(1, crop.phaseDays.Count - 1)}";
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

    private static void AddResourceClumpDetail(GameLocation location, Farmer? actor, int x, int y, List<string> parts)
    {
        foreach (ResourceClump clump in location.resourceClumps)
        {
            if (clump is null || !clump.occupiesTile(x, y))
                continue;
            if (!ExecutionManager.TryGetDebrisToolRequirement(clump, out string toolKind, out int requiredUpgrade))
                return;

            string toolLabel = FormatDebrisToolRequirement(toolKind, requiredUpgrade);
            bool clearable = ActorHasValidDebrisTool(actor, clump);
            parts.Add(clearable ? $"需{toolLabel}，当前工具可清" : $"需{toolLabel}，当前工具不可清");
            return;
        }
    }

    private static bool ActorHasValidDebrisTool(Farmer? actor, ResourceClump clump)
    {
        if (actor?.Items is null)
            return false;
        foreach (Item? item in actor.Items)
            if (item is Tool candidate && ExecutionManager.IsValidDebrisTool(clump, candidate, out _, out _))
                return true;
        return false;
    }

    private static string FormatDebrisToolRequirement(string toolKind, int requiredUpgrade)
    {
        string baseName = toolKind == "axe" ? "斧" : "镐";
        if (requiredUpgrade <= 0)
            return toolKind == "axe" ? "斧头" : "十字镐";
        string tier = requiredUpgrade switch
        {
            1 => "铜",
            2 => "钢",
            3 => "金",
            4 => "铱",
            _ => string.Empty,
        };
        return string.IsNullOrEmpty(tier)
            ? $"{baseName}({requiredUpgrade}级)"
            : $"{tier}{baseName}({requiredUpgrade}级)";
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

    /// <summary>
    /// The named points that fall outside the map's own bounds, and the map size they were measured against.
    ///
    /// <para>
    /// A POINT is named by its coordinate, where a rectangle is named by the corner it leaves from: the caller wrote
    /// the coordinate, so the coordinate is what it can correct. The list is capped and its remainder counted, because
    /// one refusal sentence is bounded by the frame's own `detail` limit and a whole map's worth of off-map points would
    /// spend it on repetition.
    /// </para>
    /// </summary>
    private static List<string> OutsidePoints(GameLocation location, IReadOnlyList<BridgeTilePoint> points, out string bounds)
    {
        int width = location.map.Layers[0].LayerWidth;
        int height = location.map.Layers[0].LayerHeight;
        bounds = $"{Text(width)}x{Text(height)}";
        const int NamedCoordinates = 8;
        List<string> outside = new();
        int total = 0;
        foreach (BridgeTilePoint point in points)
        {
            if (point.X >= 0 && point.Y >= 0 && point.X < width && point.Y < height)
                continue;
            total++;
            if (outside.Count < NamedCoordinates)
                outside.Add($"({Text(point.X)},{Text(point.Y)})");
        }
        if (total > outside.Count)
            outside.Add($"+{Text(total - outside.Count)}");
        return outside;
    }

    private static BridgeTileAreaQueryResult Refused(
        string status,
        string detail,
        int x,
        int y,
        int w,
        int h,
        int revision) =>
        new(status, detail, x, y, w, h, null, revision, MaximumAreaTiles, null, Omitted: 0);

    /// <summary>A point-list refusal echoes the question it refused: the first point, and how many were named.</summary>
    private static BridgeTileAreaQueryResult RefusedTiles(
        string status,
        string detail,
        IReadOnlyList<BridgeTilePoint> points,
        int revision) =>
        new(
            status,
            detail,
            points.Count > 0 ? points[0].X : 0,
            points.Count > 0 ? points[0].Y : 0,
            points.Count,
            1,
            null,
            revision,
            MaximumAreaTiles,
            null,
            Omitted: 0);

    private static string Text(int value) => value.ToString(CultureInfo.InvariantCulture);
}

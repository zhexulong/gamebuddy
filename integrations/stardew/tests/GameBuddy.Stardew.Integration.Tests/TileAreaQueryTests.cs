using System.Collections.Generic;
using System.Linq;
using System.Text;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.GameData.Crops;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The tile query: a task with a SHAPE - a rectangle, or the points a caller already named - can be planned in one
/// round trip.
///
/// <para>
/// MEASURED round42, live: the companion was asked to till a 3-wide, 20-long strip and the snapshot's soil family -
/// a square window around the actor with a cap - published a 7x8 blob at 55% density. She planned from the square in
/// 21 scripts of two or three nodes, re-observed every three or four tiles, and inferred her own work from the list's
/// silence. Nothing in her hands could answer "what is at (x..x+2, y..y+19)", which is the prerequisite this unit is.
/// </para>
///
/// <para>
/// MEASURED 2026-12-05 (`cadc09cb`, line 24), live: `stardew_observe({ tiles: [...] })` with no `kinds` was answered
/// out of the six-tile published snapshot, so a coordinate the map already held came back `未覆盖` because it lay
/// outside a publication radius that has nothing to do with the question. The point list is that question answered by
/// the one channel that can read any tile - the tests below pin it on tiles far outside the discovery radius, and pin
/// that its rows and its refusals are the rectangle's own.
/// </para>
///
/// <para>
/// Two things are pinned here beyond the happy path. The cross-check (<see cref="TheTillableRowsAreTheSoilDiscoverysOwnRows"/>)
/// asks the EXISTING authority - <c>ExecutionManager.DiscoverSoilTiles</c> - what the same ground is, so a second
/// re-implementation of the tillable predicate fails the suite instead of shipping; and the refusals are checked for
/// NAMING (the limit, the requested size, the corner, the coordinate), because a bound that refuses without saying what
/// it refused is a bound the caller can only discover by bisecting.
/// </para>
/// </summary>
[Trait("kind", "tile-area")]
[Collection(HeadlessGameWorld.Collection)]
public sealed class TileAreaQueryTests
{
    /// <summary>The revision the answer echoes back; the query creates no revision of its own.</summary>
    private const int Revision = 41;

    private readonly ITestOutputHelper output;

    public TileAreaQueryTests(ITestOutputHelper output) => this.output = output;

    /// <summary>
    /// The unit's own case: 3 wide by 20 long, the strip the round42 run was asked for.
    ///
    /// The map is 20x20, so a 20-long rectangle fits exactly one column of the fixture; every tile in it is dug, so a
    /// row that is not tillable says the query read the wrong ground rather than that the ground is hard.
    /// </summary>
    [Fact]
    public void AThreeByTwentyRectanglePublishesEveryTileItWasAskedAbout()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        for (int x = 4; x <= 6; x++)
            for (int y = 0; y < 20; y++)
                harness.SetDiggable(x, y);

        BridgeTileAreaQueryResult answer = TileAreaQuery.Answer(Game1.player, 4, 0, 3, 20, Revision);

        answer.Status.Should().Be("answered");
        answer.Detail.Should().BeNull();
        answer.Rows.Should().NotBeNull();
        answer.Rows!.Should().HaveCount(60, "3 x 20 is the strip the run was asked for, and a blob of 31 is the defect");
        answer.Rows!.Select(row => (row.X, row.Y)).Should().Equal(
            from y in Enumerable.Range(0, 20)
            from x in Enumerable.Range(4, 3)
            select (x, y),
            "the rows are the rectangle in reading order, so a caller can address them without re-sorting");
        answer.Rows!.Should().OnlyContain(row => row.Tillable, "every tile of the fixture is diggable ground");
        answer.Rows!.Should().OnlyContain(row => row.Occupant == "none", "nothing is stored on these tiles");
        answer.Rows!.Should().OnlyContain(row => !row.Hoed && !row.Watered && !row.Crop);
        (answer.Rows!.Count + answer.Omitted).Should().Be(
            3 * 20,
            "published plus stated-omitted is the whole rectangle, so no bound can truncate in silence");
        answer.Location.Should().Be("ProbeTillSoil", "the answer names the location it describes");
        answer.Revision.Should().Be(Revision, "the reader can tell which snapshot of the world this rectangle describes");
        answer.AreaLimit.Should().Be(TileAreaQuery.MaximumAreaTiles, "the answer states the ceiling it enforced");
    }

    /// <summary>
    /// The cross-check against the EXISTING authority: <c>DiscoverSoilTiles</c> and this query must agree about which
    /// tiles the Hoe admits.
    ///
    /// <para>
    /// The discovery's window is 13x13 around the actor and its cap is 64 rows, so the ground outside the window is
    /// planted deliberately: it is the whole reason this query exists, and the case proves the two channels describe the
    /// same predicate while covering different ground. A hand-rolled second predicate that reads, say, only the map's
    /// `Diggable` property would answer `true` for a tile with a chest on it, and this case fails.
    /// </para>
    /// </summary>
    [Fact]
    public void TheTillableRowsAreTheSoilDiscoverysOwnRows()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        harness.PlaceActorAt(8, 10);
        int radius = ExecutionManager.TargetDiscoveryRadius;
        // A block inside the discovery window, well under its 64-row cap so the published list is complete.
        for (int x = 3; x <= 12; x++)
            for (int y = 6; y <= 9; y++)
                harness.SetDiggable(x, y);
        // And four tiles OUTSIDE the window: the strip a plan needs and the square cannot carry.
        var beyondTheWindow = new List<(int X, int Y)> { (16, 5), (17, 5), (16, 6), (17, 6) };
        foreach ((int x, int y) in beyondTheWindow) harness.SetDiggable(x, y);
        // Two tiles inside the block that are diggable ground and still not hoeable: a placed object and water. They are
        // what a hand-rolled "the map says Diggable" check would call tillable, so the cross-check below has to see them
        // excluded by BOTH channels to mean anything.
        harness.PlaceObject(5, 6, new StardewValley.Objects.Chest());
        harness.SetWater(6, 6);

        IReadOnlyList<BridgeSoilTile> discovered = FarmhandTargetDiscovery.DiscoverSoilTiles(Game1.player, out int omitted);
        omitted.Should().Be(0, "the block inside the window is far below the 64-row cap, so the discovery published it all");
        int windowEast = 8 + radius;
        discovered.Select(row => (row.X, row.Y)).Should().NotContain(
            beyondTheWindow,
            "the discovery window ends at x=" + windowEast + ", so the ground east of it is not in the published list");

        var insideTheWindow = new HashSet<(int X, int Y)>(discovered.Select(row => (row.X, row.Y)));
        var asked = new List<(int X, int Y)>();
        (int X, int Y, int W, int H)[] rectangles =
        {
            // The discovery window (13x13 = 169 tiles) plus the ground east of it fits well inside the 1024-tile bound.
            (2, 4, 13, 13),
            (15, 4, 4, 4),
        };
        foreach ((int x, int y, int w, int h) in rectangles)
        {
            BridgeTileAreaQueryResult answer = TileAreaQuery.Answer(Game1.player, x, y, w, h, Revision);
            answer.Status.Should().Be("answered", answer.Detail);
            answer.Rows!.Where(row => row.Tillable).Select(row => (row.X, row.Y)).ToList().ForEach(asked.Add);
        }

        asked.Should().Contain(insideTheWindow, "every tile the soil discovery calls tillable is tillable here");
        asked.Where(tile => !insideTheWindow.Contains(tile)).Should().BeEquivalentTo(
            beyondTheWindow,
            "the query reaches the ground the square window cannot, which is why it exists");
        asked.Should().HaveCount(insideTheWindow.Count + beyondTheWindow.Count);
    }

    /// <summary>
    /// Over the CEILING the answer REFUSES BY NAME, with the ceiling and the size that was asked for, and a rectangle
    /// bigger than one message is PAGED instead of refused - which is the change this unit is.
    /// </summary>
    [Fact]
    public void AnAreaOverTheCeilingRefusesWithTheCeilingAndTheRequestedSize()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create(32, 32);

        int overTheCeiling = TileAreaQuery.MaximumAreaTiles + 1;
        BridgeTileAreaQueryResult refused = TileAreaQuery.Answer(Game1.player, 0, 0, overTheCeiling, 1, Revision);

        refused.Status.Should().Be("area_too_large");
        refused.Detail.Should().Be(
            $"inspect_tiles_area_too_large:{TileAreaQuery.MaximumAreaTiles}:{overTheCeiling}x1",
            "the refusal names the ceiling AND the size asked for, so a caller can shrink the rectangle instead of bisecting");
        refused.Rows.Should().BeNull("nothing was read, so nothing is published as a short list");
        refused.Omitted.Should().Be(0);
        (refused.X, refused.Y, refused.W, refused.H).Should().Be(
            (0, 0, overTheCeiling, 1),
            "the answer echoes the question it refused");

        // THE OLD BOUND IS GONE, and this is the measurement that removed it: 436 tiles was `MaximumMessageBytes / 300`,
        // the cost of one FAT row per tile, so a 3x20 strip fitted but a farm could not be asked about at all.
        TileAreaQuery.MaximumAreaTiles.Should().BeGreaterThan(
            80 * 65,
            "the largest vanilla farm is 80x65 = 5,200 tiles, and a bound that refuses a farm is not a task bound");

        // AND A RECTANGLE BIGGER THAN ONE MESSAGE IS READ, not refused: 40x40 = 1,600 tiles on this map is one page of the
        // compact grid and was ~420,000 bytes of rows.
        BridgeTileAreaQueryResult big = TileAreaQuery.Answer(Game1.player, 0, 0, 32, 32, Revision);
        big.Status.Should().Be("answered", big.Detail);
        big.Rows.Should().HaveCount(32 * 32, "1,024 tiles is a rectangle the fat encoding could not carry at all");
    }

    /// <summary>
    /// A rectangle with no tiles refuses by name: an empty side is a malformed question, not an empty answer, and an
    /// empty answer would read as "this ground holds nothing".
    /// </summary>
    [Theory]
    [InlineData(0, 5, "inspect_tiles_invalid_rectangle:0x5")]
    [InlineData(5, 0, "inspect_tiles_invalid_rectangle:5x0")]
    [InlineData(-1, 4, "inspect_tiles_invalid_rectangle:-1x4")]
    public void ARectangleWithNoOrNegativeTilesRefusesByName(int w, int h, string detail)
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();

        BridgeTileAreaQueryResult answer = TileAreaQuery.Answer(Game1.player, 3, 3, w, h, Revision);

        answer.Status.Should().Be("invalid_rectangle");
        answer.Detail.Should().Be(detail);
        answer.Rows.Should().BeNull();
    }

    /// <summary>
    /// A rectangle that leaves the map names the CORNER it leaves and the map's own size, because "off the map" alone
    /// leaves the caller guessing whether to move the origin, shrink the rectangle, or ask a different location.
    /// </summary>
    [Fact]
    public void ARectangleThatLeavesTheMapNamesTheCornerAndTheMapSize()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();

        BridgeTileAreaQueryResult southEast = TileAreaQuery.Answer(Game1.player, 18, 18, 3, 3, Revision);
        southEast.Status.Should().Be("off_map");
        southEast.Detail.Should().Be("inspect_tiles_off_map:east,south:map=20x20");
        southEast.Rows.Should().BeNull();

        BridgeTileAreaQueryResult west = TileAreaQuery.Answer(Game1.player, -2, 0, 3, 3, Revision);
        west.Status.Should().Be("off_map");
        west.Detail.Should().Be("inspect_tiles_off_map:west:map=20x20");

        BridgeTileAreaQueryResult atTheEdge = TileAreaQuery.Answer(Game1.player, 17, 17, 3, 3, Revision);
        atTheEdge.Status.Should().Be(
            "answered",
            "the map's own last tile is inside it; only the rectangle that crosses the edge is refused");
        atTheEdge.Rows.Should().HaveCount(9);
    }

    /// <summary>
    /// What is STORED on a tile, as the engine names it - and what is deliberately not: a <c>HoeDirt</c> is the tile's
    /// soil and travels as `hoed`/`watered`/`crop`, so naming it an occupant would read the hoe's own result as an
    /// obstacle.
    /// </summary>
    [Fact]
    public void TheOccupantIsTheEngineThingAndTheSoilIsNotAnOccupant()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        harness.SetDiggable(10, 5);
        harness.PlaceObject(10, 5, new StardewValley.Objects.Chest());
        harness.SetDiggable(11, 5);
        harness.PlaceHoeDirt(11, 5).state.Value = StardewValley.TerrainFeatures.HoeDirt.watered;
        harness.SetDiggable(12, 5);

        BridgeTileAreaQueryResult answer = TileAreaQuery.Answer(Game1.player, 10, 5, 3, 1, Revision);

        BridgeTileAreaRow chest = answer.Rows![0];
        chest.Occupant.Should().Be("chest", "the word is the engine's own type name, lowercased");
        chest.Tillable.Should().BeFalse("the hoe refuses a tile with something on it, which is the same predicate the soil list uses");

        BridgeTileAreaRow soil = answer.Rows![1];
        soil.Occupant.Should().Be("none", "a tilled tile holds no occupant - its soil travels as its own fields");
        soil.Hoed.Should().BeTrue();
        soil.Watered.Should().BeTrue();
        soil.Crop.Should().BeFalse();
        soil.Tillable.Should().BeFalse("the hoe has already been here; that is `hoed`, not `tillable`");

        BridgeTileAreaRow free = answer.Rows![2];
        free.Occupant.Should().Be("none");
        free.Tillable.Should().BeTrue();
        free.Surface.Should().Be("soil");

        harness.SetDiggable(13, 5);
        harness.Location.setTileProperty(13, 5, "Back", "Type", "Grass");
        harness.SetWater(14, 5);
        BridgeTileAreaQueryResult surfaced = TileAreaQuery.Answer(Game1.player, 13, 5, 2, 1, Revision);
        surfaced.Rows![0].Surface.Should().Be("grass");
        surfaced.Rows![1].Surface.Should().Be("water");
    }

    /// <summary>
    /// <c>Buildings</c>/<c>Front</c> map layers, placed furniture/buildings, and rich tile detail
    /// (<c>Chest</c>, shop counter <c>Action:Buy</c>, <c>Front</c> overhang) all travel in the rectangle answer.
    /// </summary>
    [Fact]
    public void LayerChannelsFurnitureBuildingsAndDetailsArePublished()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        harness.PlaceObject(10, 5, new StardewValley.Objects.Chest());
        var furniture = new StardewValley.Objects.Furniture { ItemId = "1226", Name = "Oak Chair" };
        typeof(StardewValley.Item).GetField("_qualifiedItemId", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public)!
            .SetValue(furniture, "(F)1226");
        typeof(StardewValley.Item).GetField("_contextTags", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!
            .SetValue(furniture, new HashSet<string>(System.StringComparer.OrdinalIgnoreCase));
        typeof(StardewValley.Item).GetField("_contextTagsDirty", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!
            .SetValue(furniture, false);
        harness.PlaceFurniture(11, 5, furniture);
        xTile.Layers.Layer buildingsLayer = harness.Location.map.GetLayer("Buildings");
        xTile.Tiles.TileSheet? sheet = harness.Location.map.TileSheets.FirstOrDefault();
        if (sheet is not null)
        {
            buildingsLayer.Tiles[12, 5] = new xTile.Tiles.StaticTile(buildingsLayer, sheet, xTile.Tiles.BlendMode.Alpha, 1);
            harness.Location.setTileProperty(12, 5, "Buildings", "Action", "Buy");
            xTile.Layers.Layer frontLayer = harness.Location.map.GetLayer("Front");
            frontLayer.Tiles[13, 5] = new xTile.Tiles.StaticTile(frontLayer, sheet, xTile.Tiles.BlendMode.Alpha, 2);
        }

        BridgeTileAreaQueryResult answer = TileAreaQuery.Answer(Game1.player, 10, 5, 4, 1, Revision);
        answer.Rows![0].Detail.Should().Contain("(0件)");
        answer.Rows![1].OccupantKind.Should().Be("furniture");
        answer.Rows![1].Detail.Should().NotBeNullOrWhiteSpace();
        if (sheet is not null)
        {
            answer.Rows![2].OccupantKind.Should().Be("map_boundary");
            answer.Rows![2].Detail.Should().Contain("交互:Buy");
            answer.Rows![3].OccupantKind.Should().Be("none");
            answer.Rows![3].Detail.Should().Contain("前景(Front)");
        }
    }

    /// <summary>
    /// The defect this shape exists for: a point list answered by the published snapshot reports `未覆盖` for tiles the
    /// map holds, because the snapshot's square window around the actor has nothing to do with the question asked.
    ///
    /// <para>
    /// Every tile here is outside the discovery radius (measured against the same
    /// <c>ExecutionManager.TargetDiscoveryRadius</c> the discovery publishes from) AND outside the soil family that
    /// discovery returned in this world, so an answer built from published rows would have to say it could not read
    /// them. The answer reads them instead: three live rows, in the order they were named.
    /// </para>
    /// </summary>
    [Fact]
    public void APointListFarOutsideTheDiscoveryRadiusIsAnsweredFromTheLiveMap()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        harness.PlaceActorAt(2, 2);
        int radius = ExecutionManager.TargetDiscoveryRadius;
        var named = new List<BridgeTilePoint> { new(18, 18), new(17, 18), new(18, 1) };
        harness.SetDiggable(18, 18);
        harness.SetWater(17, 18);
        harness.PlaceHoeDirt(18, 1);

        named.Should().OnlyContain(
            point => Math.Max(Math.Abs(point.X - 2), Math.Abs(point.Y - 2)) > radius,
            "the case is only about the defect while every named tile is outside the published radius of " + radius);
        FarmhandTargetDiscovery.DiscoverSoilTiles(Game1.player, out _).Select(row => (row.X, row.Y)).Should().NotContain(
            named.Select(point => (point.X, point.Y)),
            "no published family carries these tiles, so a snapshot-shaped answer could only report them as unreadable");

        BridgeTileAreaQueryResult answer = TileAreaQuery.AnswerTiles(Game1.player, named, Revision);

        answer.Status.Should().Be("answered", answer.Detail);
        answer.Detail.Should().Be(
            "inspect_tiles_points:3",
            "an answered point list says which form it answered, so its 3x1 box cannot be read as a three-tile strip");
        answer.Rows.Should().NotBeNull();
        answer.Rows!.Select(row => (row.X, row.Y)).Should().Equal(
            named.Select(point => (point.X, point.Y)),
            "one row per named point, in the order the caller named them - a point list has no reading order of its own");
        answer.Rows![0].Tillable.Should().BeTrue("the far tile is diggable ground and the answer read it live");
        answer.Rows![1].Surface.Should().Be("water", "the far tile's own ground is read, not inferred from a radius");
        answer.Rows![2].Hoed.Should().BeTrue("the far tile's own soil is read too");
        (answer.Rows!.Count + answer.Omitted).Should().Be(
            named.Count,
            "published plus stated-omitted is every point asked about, so no bound can truncate in silence");
        (answer.W, answer.H).Should().Be(
            (named.Count, 1),
            "a point list states the size of its question, which keeps `rows + omitted == w * h` true for the rectangle's reader");
        answer.Location.Should().Be("ProbeTillSoil", "the answer names the location it describes");
        answer.Revision.Should().Be(Revision);
        answer.AreaLimit.Should().Be(TileAreaQuery.MaximumAreaTiles);
    }

    /// <summary>
    /// A point list is PAGED rather than refused: 900 named tiles used to be 900 fat rows (~230,000 bytes) and an
    /// <c>answer_too_large</c>; the grid carries them in one message, and what a caller gets back is the same rows in the
    /// order it named them.
    /// </summary>
    [Fact]
    public void APointListOfNineHundredTilesIsAnsweredInTheFrameItUsedToCross()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create(32, 32);
        var many = Enumerable.Range(0, 900)
            .Select(index => new BridgeTilePoint(index % 32, index / 32))
            .ToList();

        BridgeTileAreaQueryResult answer = TileAreaQuery.AnswerTiles(Game1.player, many, Revision);

        answer.Status.Should().Be("answered", answer.Detail);
        answer.Rows.Should().HaveCount(many.Count, "one row per named point, however they travel");
        answer.Rows!.Select(row => (row.X, row.Y)).Should().Equal(
            many.Select(point => (point.X, point.Y)),
            "in the caller's own order");
        BridgeProtocol.TrySerialize(answer, out string json, out string reasonCode).Should().BeTrue(reasonCode);
        this.output.WriteLine($"900 points = {Encoding.UTF8.GetByteCount(json)} bytes (budget {BridgeProtocol.MaximumMessageBytes})");
    }

    /// <summary>
    /// The two documented point counts fit one frame, measured rather than assumed: 200 and 400 named tiles serialize
    /// inside <c>BridgeProtocol.MaximumMessageBytes</c>, and the sizes are printed so the Host-side budget can be checked
    /// against the same numbers.
    /// </summary>
    [Fact]
    public void APointAnswerOfTheDocumentedSizesStaysInsideTheFrameBudget()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create(32, 32);

        foreach (int count in new[] { 200, 400 })
        {
            List<BridgeTilePoint> points = Enumerable.Range(0, count)
                .Select(index => new BridgeTilePoint(index % 32, index / 32))
                .ToList();
            BridgeTileAreaQueryResult answer = TileAreaQuery.AnswerTiles(Game1.player, points, Revision);
            answer.Status.Should().Be("answered", answer.Detail);
            BridgeProtocol.TrySerialize(answer, out string json, out string reasonCode).Should().BeTrue(reasonCode);
            int bytes = Encoding.UTF8.GetByteCount(json);
            this.output.WriteLine($"{count} points = {bytes} bytes (budget {BridgeProtocol.MaximumMessageBytes})");
            bytes.Should().BeLessThan(
                BridgeProtocol.MaximumMessageBytes,
                $"{count} named tiles are a documented answer and must fit the frame the Host reads");
        }
    }

    /// <summary>
    /// A point off the map names its own coordinate and the map's size, because the caller wrote that coordinate and
    /// that is what it can correct; the list of them is capped and its remainder counted, so one refusal sentence stays
    /// inside the frame's own `detail` bound.
    /// </summary>
    [Fact]
    public void AnOffMapPointNamesItsCoordinateAndTheMapBounds()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();

        BridgeTileAreaQueryResult outside = TileAreaQuery.AnswerTiles(Game1.player, new[] { new BridgeTilePoint(20, 5) }, Revision);
        outside.Status.Should().Be("off_map");
        outside.Detail.Should().Be("inspect_tiles_off_map:(20,5):map=20x20");
        outside.Rows.Should().BeNull();

        BridgeTileAreaQueryResult atTheEdge = TileAreaQuery.AnswerTiles(
            Game1.player,
            new[] { new BridgeTilePoint(19, 19) },
            Revision);
        atTheEdge.Status.Should().Be(
            "answered",
            "the map's own last tile is inside it; only a point past the edge is refused");
        atTheEdge.Rows.Should().HaveCount(1);

        List<BridgeTilePoint> manyOutside = Enumerable.Range(0, 12).Select(y => new BridgeTilePoint(-1, y)).ToList();
        TileAreaQuery.AnswerTiles(Game1.player, manyOutside, Revision).Detail.Should().Be(
            "inspect_tiles_off_map:(-1,0),(-1,1),(-1,2),(-1,3),(-1,4),(-1,5),(-1,6),(-1,7),+4:map=20x20",
            "eight coordinates are named and the four that were not are counted, so the sentence stays bounded");
    }

    /// <summary>
    /// A point row and a rectangle row describe the SAME tile with the same facts, because there is one row builder and
    /// one occupancy classifier: the shape of the question cannot change what the world is.
    /// </summary>
    [Fact]
    public void APointRowIsTheSameReadingAsTheRectangleRowAtThatTile()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        harness.SetDiggable(12, 7);
        harness.PlaceObject(12, 7, new StardewValley.Objects.Chest());

        BridgeTileAreaRow rectangleRow = TileAreaQuery.Answer(Game1.player, 12, 7, 1, 1, Revision).Rows!.Single();
        BridgeTileAreaRow pointRow = TileAreaQuery
            .AnswerTiles(Game1.player, new[] { new BridgeTilePoint(12, 7) }, Revision)
            .Rows!.Single();

        pointRow.Should().Be(
            rectangleRow,
            "every published fact has one owner, so a point answer may not classify a tile differently from a rectangle answer");
    }

    /// <summary>
    /// A point list that names nothing covers zero tiles, which is the malformed question a zero-sided rectangle is; and
    /// a point list with no world says so rather than answering nothing.
    /// </summary>
    [Fact]
    public void APointListThatNamesNoTilesOrNoWorldRefusesByName()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();

        BridgeTileAreaQueryResult empty = TileAreaQuery.AnswerTiles(Game1.player, new List<BridgeTilePoint>(), Revision);
        empty.Status.Should().Be("invalid_rectangle");
        empty.Detail.Should().Be("inspect_tiles_invalid_rectangle:0x0");
        empty.Rows.Should().BeNull();
        TileAreaQuery.AnswerTiles(Game1.player, tiles: null, Revision).Detail.Should().Be(
            "inspect_tiles_invalid_rectangle:0x0",
            "an absent list and an empty one are the same question about no tiles");

        BridgeTileAreaQueryResult noWorld = TileAreaQuery.AnswerTiles(actor: null, new[] { new BridgeTilePoint(1, 1) }, Revision);
        noWorld.Status.Should().Be("world_unavailable");
        noWorld.Detail.Should().Be("inspect_tiles_world_unavailable");
        noWorld.Rows.Should().BeNull();
    }

    /// <summary>
    /// The rectangle request frame is the frame it has always been: the point list is ABSENT when no points are named, so
    /// no existing caller's bytes change, and it is one `{x,y}` object per point when the question is a point list.
    /// </summary>
    [Fact]
    public void ARectangleRequestFrameCarriesNoTilesKey()
    {
        System.Text.Json.JsonSerializer.Serialize(new BridgeTileAreaQueryRequest(3, 4, 5, 6), BridgeProtocol.JsonOptions)
            .Should().Be("{\"x\":3,\"y\":4,\"w\":5,\"h\":6}", "a rectangle question emits no `tiles` key at all");

        System.Text.Json.JsonSerializer.Serialize(
                new BridgeTileAreaQueryRequest(Tiles: new[] { new BridgeTilePoint(9, 9) }),
                BridgeProtocol.JsonOptions)
            .Should().Be(
                "{\"tiles\":[{\"x\":9,\"y\":9}]}",
                "and a point question emits no rectangle numbers, because a box around scattered points describes ground nobody asked about");
    }

    /// <summary>
    /// The wire admits exactly one question shape: a rectangle frame parses into the four numbers, a point frame parses
    /// into its list, and a frame that names BOTH or NEITHER is refused by name rather than answered about one of them.
    /// </summary>
    [Fact]
    public void TheWireAdmitsExactlyOneQuestionShape()
    {
        BridgeProtocol.TryDeserializeTileAreaRequest(
                TileAreaFrame("{\"x\":3,\"y\":4,\"w\":5,\"h\":6}"),
                out BridgeEnvelope<BridgeTileAreaQueryRequest>? rectangle,
                out string rectangleReason)
            .Should().BeTrue(rectangleReason);
        rectangle!.Payload.Should().Be(new BridgeTileAreaQueryRequest(3, 4, 5, 6));

        BridgeProtocol.TryDeserializeTileAreaRequest(
                TileAreaFrame("{\"tiles\":[{\"x\":9,\"y\":9},{\"x\":18,\"y\":2}]}"),
                out BridgeEnvelope<BridgeTileAreaQueryRequest>? points,
                out string pointsReason)
            .Should().BeTrue(pointsReason);
        points!.Payload.Tiles.Should().Equal(new[] { new BridgeTilePoint(9, 9), new BridgeTilePoint(18, 2) });
        (points.Payload.X, points.Payload.Y, points.Payload.W, points.Payload.H).Should().Be(
            ((int?)null, (int?)null, (int?)null, (int?)null),
            "the rectangle members are absent on a point question, never filled with a guessed box");

        (string Payload, string Because)[] refused =
        {
            ("{\"x\":3,\"y\":4,\"w\":5,\"h\":6,\"tiles\":[{\"x\":9,\"y\":9}]}", "one frame naming both questions"),
            ("{}", "a frame naming neither question"),
            ("{\"tiles\":[]}", "an empty point list, which is the malformed question a zero-sided rectangle is"),
            ("{\"tiles\":[{\"x\":1001,\"y\":9}]}", "a point past the coordinate bound the rectangle corners share"),
            ("{\"tiles\":[{\"x\":9,\"y\":9,\"kind\":\"weed\"}]}", "a point carrying a field the wire does not have"),
        };
        foreach ((string payload, string because) in refused)
        {
            BridgeProtocol.TryDeserializeTileAreaRequest(TileAreaFrame(payload), out _, out string reason)
                .Should().BeFalse(because);
            reason.Should().Be("invalid_tile_area_request", because);
        }
    }

    /// <summary>One inbound frame in the shape the pipe carries, with the payload the case is about.</summary>
    private static string TileAreaFrame(string payload) =>
        "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,"
        + "\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\","
        + "\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},"
        + "\"type\":\"tile_area_request\",\"payload\":" + payload + "}";

    /// <summary>
    /// No world, no rectangle: a query that cannot read the world says so instead of answering an empty list, because
    /// "these sixty tiles hold nothing" and "I could not look" are different facts.
    /// </summary>
    [Fact]
    public void AQueryWithNoWorldSaysSoRatherThanAnsweringNothing()
    {
        BridgeTileAreaQueryResult answer = TileAreaQuery.Answer(actor: null, 0, 0, 3, 20, Revision);

        answer.Status.Should().Be("world_unavailable");
        answer.Detail.Should().Be("inspect_tiles_world_unavailable");
        answer.Rows.Should().BeNull();
    }

    /// <summary>
    /// Every fact a row publishes names its owner in one place, and the two owners that answer for OTHER publications
    /// are the ones those publications actually call. This is the in-assembly half of the drift gate
    /// (`tools/audit-stardew-discovery-channels.mjs` reads the same table against the wire schema).
    /// </summary>
    [Fact]
    public void EveryPublishedFactNamesOneOwner()
    {
        // The population is the ROW's own definition rather than a list here, so a field added to the record without an
        // owner in `PublishedFacts` fails by name, and a table entry the row no longer carries fails too.
        string[] published = typeof(BridgeTileAreaRow)
            .GetProperties()
            .Select(property => char.ToLowerInvariant(property.Name[0]) + property.Name[1..])
            .ToArray();
        TileAreaQuery.PublishedFacts.Select(entry => entry.Fact).Should().OnlyHaveUniqueItems();
        TileAreaQuery.PublishedFacts.Select(entry => entry.Fact).Should().BeEquivalentTo(published);
        TileAreaQuery.PublishedFacts.Should().OnlyContain(entry => entry.Owner.Contains('.'), "an owner names type and member");

        TileAreaQuery.PublishedFacts.Single(entry => entry.Fact == "tillable").Owner.Should().Be(
            "ExecutionManager.IsTillableTile",
            "the cross-check above only holds while the discovery and this query ask one function");
    }

    /// <summary>
    /// A FARM, READ IN PAGES, IS THE SAME READING AS A FARM READ IN ONE MESSAGE.
    ///
    /// <para>
    /// The unit this replaces could not be asked at all: at ~263 bytes per fat row a 60x80 region was ~1.26 MB, so the
    /// frame refused it whole before a single tile was read, and a 3x20 strip was the largest shape a plan could name. The
    /// compact grid carries 4,800 tiles in a few kilobytes, so paging is now about the rare detail-heavy rectangle - and
    /// what this test pins is that the pages ARE the rectangle: same tiles, same order, same facts, and the last page says
    /// how many the question held.
    /// </para>
    /// <para>
    /// The budget is lowered for the duration so that the fixture does not have to hold a megabyte of detail strings to
    /// prove the seam: the arithmetic is the same one the frame imposes, and the direct read above is taken at the real
    /// budget, so the comparison is between ONE page and MANY.
    /// </para>
    /// </summary>
    [Fact]
    public void APagedReadOfASixtyByEightyFarmIsTheDirectRead()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create(80, 80);
        for (int x = 0; x < 60; x++)
            for (int y = 0; y < 80; y++)
                harness.SetDiggable(x, y);

        BridgeTileAreaQueryResult direct = TileAreaQuery.Answer(Game1.player, 0, 0, 60, 80, Revision);
        direct.Status.Should().Be("answered", direct.Detail);
        direct.Rows.Should().HaveCount(60 * 80, "the whole farm is one page at the real budget");
        direct.Page!.HasMore.Should().BeFalse("a page this size fits the frame, which is the point of the grid");
        direct.Page!.Total.Should().Be(60 * 80);

        int budget = TileAreaQuery.PageByteBudget;
        List<BridgeTileAreaQueryResult> pages = new();
        try
        {
            TileAreaQuery.PageByteBudget = 4096;
            BridgeTileAreaQueryResult page = TileAreaQuery.Answer(Game1.player, 0, 0, 60, 80, Revision);
            pages.Add(page);
            while (page.Status == "answered" && page.Page!.HasMore)
            {
                page.Page.Cursor.Should().NotBeNull("a page that says `hasMore` names the next one");
                page = TileAreaQuery.Resume(Game1.player, page.Page.Cursor, Revision);
                pages.Add(page);
            }
        }
        finally
        {
            TileAreaQuery.PageByteBudget = budget;
        }

        pages.Should().OnlyContain(page => page.Status == "answered", "every page of a legal rectangle is an answer");
        pages.Should().HaveCountGreaterThan(2, "a 4 KiB budget forces the farm into more than two messages");
        pages.Select(page => page.Page!.Start).Should().Equal(
            pages.Select(page => page.Page!.Start).OrderBy(start => start),
            "the pages resume in the question's own order, so their union is the rectangle");
        pages.Should().OnlyContain(
            page => page.Page!.Total == 60 * 80,
            "EVERY page states the question's total, so no reader has to count pages to know what is left");
        pages[^1].Page!.HasMore.Should().BeFalse("and the last one says so");

        List<BridgeTileAreaRow> reassembled = pages.SelectMany(page => page.Rows!).ToList();
        reassembled.Should().HaveCount(direct.Rows!.Count, "the pages cover the rectangle exactly once");
        reassembled.Select(row => (row.X, row.Y)).Should().Equal(
            direct.Rows!.Select(row => (row.X, row.Y)),
            "and in the same order, tile for tile");
        reassembled.Should().Equal(
            direct.Rows!,
            "a paged read and a direct read are ONE reading of the ground, fact for fact");
    }

    /// <summary>
    /// THE COST OF A RECTANGLE, MEASURED BOTH WAYS, because the bound this unit removed was a measurement mistaken for a
    /// limit. `rows` is the old wire (the same answer serialized without the grid converter), `grid` is the new one.
    ///
    /// <para>
    /// The two shapes are the ones the task named: the 3x20 strip a run asks for, and the 60x80 farm region that could not
    /// be asked for at all. The numbers are printed so the commit can carry them.
    /// </para>
    /// </summary>
    [Fact]
    public void TheCompactEncodingIsMeasuredAgainstTheFatRowsItReplaced()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create(80, 80);
        for (int x = 0; x < 60; x++)
            for (int y = 0; y < 80; y++)
                harness.SetDiggable(x, y);

        // The OLD wire, reconstructed member by member: `Rows` is no longer a field of the frame at all (the declaration
        // says so with `[JsonIgnore]`, and `TileAreaResultConverter` writes the grid instead), so the only way to measure
        // what the fat form WOULD have cost is to state it here. The members are the frame the Host used to validate.
        var fatRows = new System.Text.Json.JsonSerializerOptions
        {
            PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
        };

        foreach ((int w, int h) in new[] { (3, 20), (60, 80) })
        {
            BridgeTileAreaQueryResult answer = TileAreaQuery.Answer(Game1.player, 0, 0, w, h, Revision);
            answer.Status.Should().Be("answered", answer.Detail);
            var fatFrame = new
            {
                status = answer.Status,
                detail = answer.Detail,
                x = answer.X,
                y = answer.Y,
                w = answer.W,
                h = answer.H,
                location = answer.Location,
                revision = answer.Revision,
                areaLimit = answer.AreaLimit,
                rows = answer.Rows,
                omitted = answer.Omitted,
            };
            int rows = Encoding.UTF8.GetByteCount(System.Text.Json.JsonSerializer.Serialize(fatFrame, fatRows));
            BridgeProtocol.TrySerialize(answer, out string json, out string reasonCode).Should().BeTrue(reasonCode);
            int grid = Encoding.UTF8.GetByteCount(json);
            this.output.WriteLine(
                $"{w}x{h} = {w * h} tiles: rows {rows} bytes, grid {grid} bytes ({(double)rows / Math.Max(1, grid):F1}x), frame {BridgeProtocol.MaximumMessageBytes}");
            grid.Should().BeLessThan(rows, "the compact form costs less than the fat rows for the same tiles");
            grid.Should().BeLessThan(
                BridgeProtocol.MaximumMessageBytes,
                $"{w}x{h} is a rectangle a plan asks for and it must fit one message");
        }
    }

    /// <summary>
    /// A <see cref="StardewValley.TerrainFeatures.ResourceClump"/> carries the native tool-tier requirement and
    /// pack clearability read from <see cref="ExecutionManager.TryGetDebrisToolRequirement"/> and
    /// <see cref="ExecutionManager.IsValidDebrisTool"/>, while a felled wild tree (<c>tree_stump</c>) carries no
    /// upgrade lock.
    /// </summary>
    [Fact]
    public void ResourceClumpDetailReportsToolRequirementAndPackClearabilityDistinctFromTreeStump()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        harness.Location.resourceClumps.Add(
            new StardewValley.TerrainFeatures.ResourceClump(StardewValley.TerrainFeatures.ResourceClump.stumpIndex, 2, 2, new Vector2(10, 5)));
        harness.Location.resourceClumps.Add(
            new StardewValley.TerrainFeatures.ResourceClump(StardewValley.TerrainFeatures.ResourceClump.boulderIndex, 2, 2, new Vector2(14, 5)));
        var felledTree = new StardewValley.TerrainFeatures.Tree("1", StardewValley.TerrainFeatures.Tree.treeStage);
        felledTree.stump.Value = true;
        harness.Location.terrainFeatures[new Vector2(12, 5)] = felledTree;

        Game1.player.Items.Clear();
        Game1.player.Items.Add(SeedTool<StardewValley.Tools.Axe>("(T)Axe", 0));
        Game1.player.Items.Add(SeedTool<StardewValley.Tools.Pickaxe>("(T)Pickaxe", 1));

        BridgeTileAreaQueryResult locked = TileAreaQuery.Answer(Game1.player, 10, 5, 6, 2, Revision);
        BridgeTileAreaRow stumpOrigin = locked.Rows!.Single(row => row.X == 10 && row.Y == 5);
        stumpOrigin.OccupantKind.Should().Be("stump");
        stumpOrigin.ToolBlock.Should().Be(new BridgeTileToolBlock("axe", 1, "upgrade_insufficient", null));
        (stumpOrigin.Detail ?? string.Empty).Should().NotContain("铜斧").And.NotContain("当前工具");

        BridgeTileAreaRow stumpCovered = locked.Rows!.Single(row => row.X == 11 && row.Y == 6);
        stumpCovered.ToolBlock.Should().Be(new BridgeTileToolBlock("axe", 1, "upgrade_insufficient", null));

        BridgeTileAreaRow boulderOrigin = locked.Rows!.Single(row => row.X == 14 && row.Y == 5);
        boulderOrigin.OccupantKind.Should().Be("boulder");
        boulderOrigin.ToolBlock.Should().Be(new BridgeTileToolBlock("pickaxe", 2, "upgrade_insufficient", null));

        BridgeTileAreaRow treeStump = locked.Rows!.Single(row => row.X == 12 && row.Y == 5);
        treeStump.OccupantKind.Should().Be("tree_stump");
        treeStump.TreeStump.Should().BeTrue();
        treeStump.ToolBlock.Should().BeNull("her basic axe is enough for a felled tree stump");

        Game1.player.Items.Clear();
        Game1.player.Items.Add(SeedTool<StardewValley.Tools.Axe>("(T)Axe", 1));
        Game1.player.Items.Add(SeedTool<StardewValley.Tools.Pickaxe>("(T)Pickaxe", 2));

        BridgeTileAreaQueryResult clearable = TileAreaQuery.Answer(Game1.player, 10, 5, 6, 1, Revision);
        clearable.Rows!.Single(row => row.X == 10 && row.Y == 5).ToolBlock.Should().BeNull();
        clearable.Rows!.Single(row => row.X == 14 && row.Y == 5).ToolBlock.Should().BeNull();
    }

    /// <summary>
    /// ONE GENERIC RESOLVER FOR EVERY CLEARABLE OCCUPANT, not a clump special case: a stone and a twig are silent while
    /// the pickaxe/axe is owned, blocked by name when it is gone, and the tool at Clint's answers `being_upgraded` with
    /// the counter; the tree stump answers through `chop_tree`'s own tool claim.
    /// </summary>
    [Fact]
    public void ToolBlockFollowsThePackForEveryClearableOccupantWithoutAnyClumpTable()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        harness.PlaceActorAt(4, 5);
        harness.PlaceGrass(6, 5);
        harness.PlaceObject(7, 5, TargetFamilyCompletenessTests.TargetFamilyWorld.PlacedObject("(O)2", "Stone", -999));
        harness.Location.terrainFeatures[new Microsoft.Xna.Framework.Vector2(8, 5)] =
            new StardewValley.TerrainFeatures.Tree("1", StardewValley.TerrainFeatures.Tree.treeStage);
        var stump = new StardewValley.TerrainFeatures.Tree("1", StardewValley.TerrainFeatures.Tree.treeStage);
        stump.stump.Value = true;
        harness.Location.terrainFeatures[new Microsoft.Xna.Framework.Vector2(9, 5)] = stump;
        harness.PlaceObject(10, 5, TargetFamilyCompletenessTests.TargetFamilyWorld.PlacedObject("(O)294", "Twig", -999));
        Game1.player.Items.Clear();
        Game1.player.Items.Add(SeedTool<StardewValley.Tools.Axe>("(T)Axe", 0));
        Game1.player.Items.Add(SeedTool<StardewValley.Tools.Pickaxe>("(T)Pickaxe", 0));

        BridgeTileAreaQueryResult noScythe = TileAreaQuery.Answer(Game1.player, 6, 5, 5, 1, Revision);
        noScythe.Status.Should().Be("answered", noScythe.Detail);
        noScythe.Rows!.Single(row => row.X == 6).ToolBlock.Should().Be(new BridgeTileToolBlock("scythe", 0, "not_owned", null));
        noScythe.Rows!.Single(row => row.X == 7).ToolBlock.Should().BeNull("a pickaxe is owned");
        noScythe.Rows!.Single(row => row.X == 8).ToolBlock.Should().BeNull("the axe chops the tree");
        noScythe.Rows!.Single(row => row.X == 9).ToolBlock.Should().BeNull("the axe chops the stump");
        noScythe.Rows!.Single(row => row.X == 10).ToolBlock.Should().BeNull("the axe clears the twig");

        Game1.player.Items.Clear();
        Game1.player.Items.Add(SeedTool<StardewValley.Tools.Axe>("(T)Axe", 0));
        BridgeTileAreaQueryResult noPickaxe = TileAreaQuery.Answer(Game1.player, 7, 5, 1, 1, Revision);
        noPickaxe.Rows!.Single(row => row.X == 7).ToolBlock.Should().Be(new BridgeTileToolBlock("pickaxe", 0, "not_owned", null));

    }

    [Fact]
    public void ToolBlockFollowsEveryCatalogClearingDeclarationAndNamesAToolAtClints()
    {
        using TillSoilRefusalNamingTests.TillSoilHarness harness = TillSoilRefusalNamingTests.TillSoilHarness.Create();
        harness.PlaceActorAt(4, 5);
        Game1.player.Items.Clear();

        string[] clearedKinds = FarmhandActionCatalog.Registrations
            .Where(registration => registration.Descriptor?.Clears is not null)
            .SelectMany(registration => registration.Descriptor!.Clears!.Occupants)
            .Distinct(StringComparer.Ordinal)
            .OrderBy(kind => kind, StringComparer.Ordinal)
            .ToArray();
        clearedKinds.Should().NotBeEmpty("the catalogue is the population of clearable kinds, not a list here");

        foreach (string kind in clearedKinds)
        {
            IReadOnlyList<FarmhandClearingOffer> offers = ClearingActionSurface.ClearersOf(kind, FarmhandActionCatalog.Registrations);
            bool everyOfferNamesATool =
                offers.Count > 0 && offers.All(offer => ExecutionManager.DeclaredToolClaim(offer.ActionId) is not null);
            StardewValley.Crop? crop = kind == TileOccupantKind.Crop
                ? CropGrowthWordTests.NewCrop(fullyGrown: true, dayOfCurrentPhase: 4)
                : null;
            if (crop is not null)
                Game1.cropData["400"] = new StardewValley.GameData.Crops.CropData { RegrowDays = 4, HarvestMethod = HarvestMethod.Scythe };

            BridgeTileToolBlock? block = ExecutionManager.ToolBlockFor(harness.Location, Game1.player, 4, 5, kind, crop);
            if (everyOfferNamesATool)
                block.Should().NotBeNull(
                    "{0} is cleared by {1} and an empty pack cannot answer any of those tool claims",
                    kind,
                    string.Join(",", offers.Select(offer => offer.ActionId)));
            else
                block.Should().BeNull(
                    "{0} has at least one clearing offer with no tool claim, so baseline silence keeps it quiet",
                    kind);
        }

        harness.PlaceGrass(6, 5);
        Game1.player.Items.Clear();
        var pending = new Netcode.NetRef<StardewValley.Tool>();
        pending.Value = SeedTool<StardewValley.Tools.MeleeWeapon>("(W)47", 0);
        var previousPending = typeof(Farmer)
            .GetField("toolBeingUpgraded", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic)!
            .GetValue(Game1.player);
        var previousDaysLeft = typeof(Farmer)
            .GetField("daysLeftForToolUpgrade", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic)!
            .GetValue(Game1.player);
        CropGrowthWordTests.SetInstanceField(Game1.player, "toolBeingUpgraded", pending);
        CropGrowthWordTests.SetInstanceField(Game1.player, "daysLeftForToolUpgrade", new Netcode.NetInt(2));
        try
        {
            BridgeTileAreaQueryResult upgrading = TileAreaQuery.Answer(Game1.player, 6, 5, 1, 1, Revision);
            upgrading.Rows!.Single(row => row.X == 6 && row.Y == 5).ToolBlock
                .Should().Be(new BridgeTileToolBlock("scythe", 0, "being_upgraded", 2));
        }
        finally
        {
            CropGrowthWordTests.SetInstanceField(Game1.player, "toolBeingUpgraded", previousPending);
            CropGrowthWordTests.SetInstanceField(Game1.player, "daysLeftForToolUpgrade", previousDaysLeft);
        }
    }

    private static T SeedTool<T>(string qualifiedItemId, int upgradeLevel)
        where T : StardewValley.Tool
    {
        var tool = (T)System.Runtime.Serialization.FormatterServices.GetUninitializedObject(typeof(T));
        typeof(Item).GetField("_qualifiedItemId", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public)!
            .SetValue(tool, qualifiedItemId);
        typeof(StardewValley.Tool).GetField("upgradeLevel", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public)!
            .SetValue(tool, new NetInt(upgradeLevel));
        return tool;
    }
}

/// <summary>
/// ONE CROP, TWO STATES THE PHASE NUMBER CANNOT TELL APART. `Crop.currentPhase` is the last phase both when a regrowing
/// crop is ripe and while it is in its regrow cooldown, so a surface that printed only `阶段5/5` said "done" about a
/// plant the engine refuses to harvest.
///
/// <para>
/// MEASURED `7773bb92` (atMs 262912): a strawberry picked with `regrows=true;phase_after=5;day_of_phase_after=4` was
/// observed again as `有作物 草莓 阶段5/5`, and the companion spent three turns on `harvest_target_unavailable` about the
/// plant she had just picked (`a28619a4` repeated it). The state is the engine's own (`fullyGrown`, `regrowsAfterHarvest`,
/// `dayOfCurrentPhase`); the word is this surface's job.
/// </para>
/// </summary>
public sealed class CropGrowthWordTests
{
    [Fact]
    public void ARegrowingCropInCooldownIsNotCalledReadyAndNotItsLastPhase()
    {
        TileAreaQuery.DescribeCropGrowth(NewCrop(fullyGrown: true, dayOfCurrentPhase: 0)).Should().Be("可收");
        TileAreaQuery.DescribeCropGrowth(NewCrop(fullyGrown: true, dayOfCurrentPhase: 4)).Should().Be("再生冷却");
    }

    [Fact]
    public void ACropThatDoesNotRegrowStaysAPhaseAndADeadOneStaysDead()
    {
        TileAreaQuery.DescribeCropGrowth(NewCrop(fullyGrown: true, dayOfCurrentPhase: 4, regrowDays: 0))
            .Should().Be("阶段4/4", "a crop that never regrows is not in a cooldown");
        TileAreaQuery.DescribeCropGrowth(NewCrop(fullyGrown: false, dayOfCurrentPhase: 1, dead: true))
            .Should().Be("枯萎");
    }

    /// <summary>
    /// The four fields below are what <see cref="TileAreaQuery.DescribeCropGrowth"/> reads, and `RegrowsAfterHarvest()`
    /// reads `Game1.cropData` - which this process loads from nowhere, so the entry is written here rather than the
    /// predicate being restated.
    /// </summary>
    internal static StardewValley.Crop NewCrop(
        bool fullyGrown,
        int dayOfCurrentPhase,
        int regrowDays = 4,
        bool dead = false)
    {
        var crop = (StardewValley.Crop)System.Runtime.Serialization.FormatterServices.GetUninitializedObject(
            typeof(StardewValley.Crop));
        SetInstanceField(crop, "netSeedIndex", new NetString("400"));
        SetInstanceField(crop, "indexOfHarvest", new NetString("(O)400"));
        SetInstanceField(crop, "whichForageCrop", new NetString(null));
        SetInstanceField(crop, "overrideTexturePath", new NetString(null));
        SetInstanceField(crop, "rowInSpriteSheet", new NetInt(0));
        SetInstanceField(crop, "fullyGrown", new NetBool(fullyGrown));
        SetInstanceField(crop, "forageCrop", new NetBool(false));
        SetInstanceField(crop, "raisedSeeds", new NetBool(false));
        SetInstanceField(crop, "dead", new NetBool(dead));
        SetInstanceField(crop, "dayOfCurrentPhase", new NetInt(dayOfCurrentPhase));
        var phases = new NetIntList();
        for (int index = 0; index < 5; index++) phases.Add(1);
        SetInstanceField(crop, "phaseDays", phases);
        SetInstanceField(crop, "currentPhase", new NetInt(fullyGrown ? 4 : 1));
        Game1.cropData ??= new Dictionary<string, StardewValley.GameData.Crops.CropData>(StringComparer.Ordinal);
        // `Crop.GetData()` keys on the SEED's unqualified id (`netSeedIndex`), not on the harvest item.
        Game1.cropData["400"] = new StardewValley.GameData.Crops.CropData { RegrowDays = regrowDays };
        return crop;
    }

    internal static void SetInstanceField(object target, string name, object? value) =>
        target.GetType()
            .GetField(
                name,
                System.Reflection.BindingFlags.Instance
                    | System.Reflection.BindingFlags.Public
                    | System.Reflection.BindingFlags.NonPublic)!            .SetValue(target, value);
}

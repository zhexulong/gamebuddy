using FluentAssertions;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The engine answers "where do you touch this building" in three different shapes, and code that picks
/// one shape for all buildings fails silently on the others:
///
/// - `Building.getPointForHumanDoor()` returns `tileX + humanDoor.X, tileY + humanDoor.Y`
///   (`Building.cs:1925-1928`), reading a field deserialised from building data (`Building.cs:502-503`);
/// - `isActionableTile` guards with `humanDoor.X &gt;= 0` before using that field (`Building.cs:1088`) -
///   the engine admitting there IS a "no door" value;
/// - the animal-door branch uses a RECTANGLE, not a point (`getRectForAnimalDoor`).
///
/// So a silo or a fish pond, whose data declares no human door, would have its interaction point collapse
/// onto the building's own origin tile - and every interaction from where an actor actually stands would be
/// refused as "out of range", naming the distance instead of the missing door.
///
/// These cases pin the three outcomes apart, and pin the ring rule that multi-tile buildings need.
/// </summary>
public sealed class BuildingContactTests
{
    [Fact]
    public void ABuildingWithADoorIsTouchedFromItsOwnOrAnAdjacentTile()
    {
        // A coop at (10,10), 4x3, with a human door at its origin + (1,3) = (11,13).
        var contact = BuildingContact.WithHumanDoor(new TilePoint(11, 13), new FootprintRect(10, 10, 4, 3));

        contact.Kind.Should().Be(BuildingContactKind.HumanDoor);
        contact.HumanDoor.Should().Be(new TilePoint(11, 13));

        contact.IsWithinContact(new TilePoint(11, 13)).Should().BeTrue("standing on the door");
        contact.IsWithinContact(new TilePoint(11, 14)).Should().BeTrue("one tile below it");
        contact.IsWithinContact(new TilePoint(12, 12)).Should().BeTrue("diagonally adjacent");
        contact.IsWithinContact(new TilePoint(11, 15)).Should().BeFalse("two tiles away");
    }

    [Fact]
    public void AHumanDoorContactOffersTheRingAroundTheDoorNotTheBuilding()
    {
        var contact = BuildingContact.WithHumanDoor(new TilePoint(11, 13), new FootprintRect(10, 10, 4, 3));

        System.Collections.Generic.IReadOnlyList<TilePoint> tiles = contact.InteractionTiles();

        tiles.Should().HaveCount(8, "the eight neighbours of the door");
        tiles.Should().Contain(new TilePoint(11, 14));
        // Orthogonals come first so a caller that walks the list in order prefers a straight approach.
        tiles[0].Should().Be(new TilePoint(11, 12));
    }

    [Fact]
    public void ABuildingWithNoHumanDoorIsTouchedFromItsRingNotFromAPoint()
    {
        // A silo: 3x3 at (20,20), no human door. The old code would have used the human-door point, which
        // for an absent door collapses onto the building's own origin - a tile nobody can stand on.
        var contact = BuildingContact.WithoutHumanDoor(new FootprintRect(20, 20, 3, 3));

        contact.Kind.Should().Be(BuildingContactKind.Ring);
        contact.HumanDoor.Should().BeNull("there is no door to name");

        // Every face is contact, which is the whole point: a companion at the south face is not "far away".
        contact.IsWithinContact(new TilePoint(20, 23)).Should().BeTrue("south face");
        contact.IsWithinContact(new TilePoint(23, 20)).Should().BeTrue("east face");
        contact.IsWithinContact(new TilePoint(23, 23)).Should().BeTrue("south-east corner of the ring");
        // A 3x3 footprint at (20,20) covers x 20..22 and y 20..22, so (22,22) is INSIDE it - not a standing tile.
        contact.IsWithinContact(new TilePoint(22, 22)).Should().BeFalse("inside the silo is not a standing tile");
        contact.IsWithinContact(new TilePoint(20, 21)).Should().BeFalse("inside the silo is not a standing tile");
        contact.IsWithinContact(new TilePoint(20, 24)).Should().BeFalse("one tile past the ring");
    }

    [Fact]
    public void TheRingIsTheDilatedRectangleAndExcludesTheFootprint()
    {
        var footprint = new FootprintRect(20, 20, 3, 3);

        footprint.IsWithinRing(new TilePoint(20, 23)).Should().BeTrue();
        footprint.IsWithinRing(new TilePoint(19, 19)).Should().BeTrue("diagonal corner of the ring");
        footprint.IsWithinRing(new TilePoint(21, 21)).Should().BeFalse("inside the footprint");
        footprint.IsWithinRing(new TilePoint(20, 24)).Should().BeFalse("outside the ring");
    }

    [Fact]
    public void TheRingTilesAreDeterministicAndOrthogonalsComeFirst()
    {
        var footprint = new FootprintRect(20, 20, 3, 3);

        System.Collections.Generic.IReadOnlyList<TilePoint> first = footprint.RingTiles();
        System.Collections.Generic.IReadOnlyList<TilePoint> second = footprint.RingTiles();

        first.Should().Equal(second, "an identical world must produce an identical candidate list");

        // A 3x3 footprint has a 5x5 dilated rectangle minus its 9 interior tiles = 16 ring tiles.
        first.Should().HaveCount(16);

        // The first four are the four sides' leading tiles, in lowest-y then lowest-x order.
        first[0].Should().Be(new TilePoint(20, 19), "north face, lowest x");
        first.Should().ContainInOrder(new TilePoint(20, 19), new TilePoint(21, 19), new TilePoint(22, 19));
    }

    [Fact]
    public void ASevenByFourBarnIsTouchedFromItsDoorwayNotFromItsTopLeftCorner()
    {
        // The reviewer's finding: a 7x4 barn's approach used only the top-left corner, so standing at the
        // door reported out_of_range. With the door named, the door's ring is the approach set.
        var contact = BuildingContact.WithHumanDoor(new TilePoint(13, 10), new FootprintRect(10, 10, 7, 4));

        contact.IsWithinContact(new TilePoint(13, 10)).Should().BeTrue("standing in the doorway");
        // The top-left corner (10,10) is NOT what a companion at the door occupies.
        contact.IsWithinContact(new TilePoint(10, 13)).Should().BeFalse("the far south-west corner is not the door");
    }

    [Fact]
    public void AnUnreachableBuildingOffersNoTilesAndContactsNothing()
    {
        var contact = BuildingContact.Unreachable();

        contact.Kind.Should().Be(BuildingContactKind.Unreachable);
        contact.InteractionTiles().Should().BeEmpty("a caller must refuse by name, not pick a tile");
        contact.IsWithinContact(new TilePoint(0, 0)).Should().BeFalse();
    }

    [Fact]
    public void AnEmptyFootprintIsNeverInContact()
    {
        // A zero-size footprint cannot be touched from anywhere; treating it as "always in contact" is how
        // a zero-rect bug becomes a silent success.
        var empty = new FootprintRect(5, 5, 0, 0);

        empty.IsEmpty.Should().BeTrue();
        empty.IsWithinRing(new TilePoint(4, 4)).Should().BeFalse();
        empty.RingTiles().Should().BeEmpty();
    }
    [Fact]
    public void TheDoorRingIsExactlyTheEightNeighboursInTheDocumentedOrder()
    {
        var contact = BuildingContact.WithHumanDoor(new TilePoint(11, 13), new FootprintRect(10, 10, 4, 3));

        // Orthogonals first (lowest y, then lowest x), then diagonals in the same order. Asserting the SEQUENCE is what
        // pins each of the eight offsets: a list of the right length would let any one of them drift by a tile.
        contact
            .InteractionTiles()
            .Should()
            .Equal(
                new TilePoint(11, 12),
                new TilePoint(10, 13),
                new TilePoint(12, 13),
                new TilePoint(11, 14),
                new TilePoint(10, 12),
                new TilePoint(12, 12),
                new TilePoint(10, 14),
                new TilePoint(12, 14)
            );
    }

    [Fact]
    public void TheContactTilesAreTheDoorTileForADoorAndTheFootprintOtherwise()
    {
        // The dual of IsWithinContact: the tiles an approach measures against. A door building's approach target is the
        // door and nothing else - offering the footprint would let a walk stop at a wall.
        BuildingContact
            .WithHumanDoor(new TilePoint(11, 13), new FootprintRect(10, 10, 4, 3))
            .ContactTiles()
            .Should()
            .Equal(new TilePoint(11, 13));

        // A building with no door is approached at its own occupied tiles: those are what the ring is measured from.
        BuildingContact
            .WithoutHumanDoor(new FootprintRect(20, 20, 3, 3))
            .ContactTiles()
            .Should()
            .Equal(
                new TilePoint(20, 20),
                new TilePoint(21, 20),
                new TilePoint(22, 20),
                new TilePoint(20, 21),
                new TilePoint(21, 21),
                new TilePoint(22, 21),
                new TilePoint(20, 22),
                new TilePoint(21, 22),
                new TilePoint(22, 22)
            );

        BuildingContact.Unreachable().ContactTiles().Should().BeEmpty("nothing can be approached");
    }

    [Fact]
    public void TheFootprintTilesAreEveryOccupiedTileInScanOrder()
    {
        new FootprintRect(5, 5, 2, 2)
            .Tiles()
            .Should()
            .Equal(new TilePoint(5, 5), new TilePoint(6, 5), new TilePoint(5, 6), new TilePoint(6, 6));

        // The rectangle is half-open: the tile at X + Width is NOT part of it, which is what keeps a 1-wide building one
        // tile wide rather than two.
        new FootprintRect(5, 5, 1, 1).Tiles().Should().Equal(new TilePoint(5, 5));
        new FootprintRect(5, 5, 0, 4).Tiles().Should().BeEmpty();
        new FootprintRect(5, 5, 4, 0).Tiles().Should().BeEmpty();
    }

    [Fact]
    public void TheFootprintBoundsIncludeTheLastTileAndExcludeTheOnePastIt()
    {
        var footprint = new FootprintRect(10, 10, 3, 3);

        footprint.Contains(new TilePoint(10, 10)).Should().BeTrue("the first tile");
        footprint.Contains(new TilePoint(12, 12)).Should().BeTrue("the last tile");
        footprint.Contains(new TilePoint(13, 12)).Should().BeFalse("one column past the last tile");
        footprint.Contains(new TilePoint(12, 13)).Should().BeFalse("one row past the last tile");
        footprint.Contains(new TilePoint(9, 10)).Should().BeFalse("one column before the first tile");
        new FootprintRect(10, 10, 0, 3).Contains(new TilePoint(10, 10)).Should().BeFalse("an empty rectangle holds nothing");
    }

    [Fact]
    public void ASingleTileFootprintHasTheEightNeighboursAsItsRing()
    {
        // The degenerate footprint: every ring tile is orthogonal, because a 1x1 building has an edge on all four sides.
        new FootprintRect(20, 20, 1, 1)
            .RingTiles()
            .Should()
            .Equal(
                new TilePoint(20, 19),
                new TilePoint(19, 20),
                new TilePoint(21, 20),
                new TilePoint(20, 21),
                new TilePoint(19, 19),
                new TilePoint(21, 19),
                new TilePoint(19, 21),
                new TilePoint(21, 21)
            );
    }

    [Fact]
    public void ANonSquareFootprintHasItsWholeDilatedRectangleMinusTheInterior()
    {
        // 4x2 at (10,10): the dilated rectangle is 6x4, the interior is 8 tiles, so the ring is 2*(4+2)+4 = 16 tiles -
        // twelve orthogonals and four corners. The count alone would not pin WHICH tiles, so the faces and a corner are
        // named.
        System.Collections.Generic.IReadOnlyList<TilePoint> ring = new FootprintRect(10, 10, 4, 2).RingTiles();

        ring.Should().HaveCount(16);
        ring.Should().ContainInOrder(new TilePoint(10, 9), new TilePoint(11, 9), new TilePoint(12, 9), new TilePoint(13, 9));
        ring.Should().ContainInOrder(new TilePoint(10, 12), new TilePoint(11, 12), new TilePoint(12, 12), new TilePoint(13, 12));
        ring.Should().Contain(new TilePoint(9, 10)).And.Contain(new TilePoint(14, 10));
        ring.Should().Contain(new TilePoint(9, 11)).And.Contain(new TilePoint(14, 11));
        ring.Should().NotContain(new TilePoint(10, 10), "the footprint itself is never a standing tile");
        ring[ring.Count - 4].Should().Be(new TilePoint(9, 9), "the diagonals come last, lowest y then lowest x");
    }


    [Fact]
    public void AFootprintIsEmptyWhenEitherDimensionIsNonPositive()
    {
        // ONE zero dimension at a time. A zero-by-zero rectangle cannot distinguish `||` from `&&` (both sides true) nor
        // `<=` from `<` (the other dimension still decides), so it leaves all three of those mutations alive.
        new FootprintRect(5, 5, 0, 4).IsEmpty.Should().BeTrue("no width");
        new FootprintRect(5, 5, 4, 0).IsEmpty.Should().BeTrue("no height");
        new FootprintRect(5, 5, -1, 4).IsEmpty.Should().BeTrue("negative width");
        new FootprintRect(5, 5, 4, -1).IsEmpty.Should().BeTrue("negative height");
        new FootprintRect(5, 5, 1, 1).IsEmpty.Should().BeFalse("one tile is a footprint");

        // And an empty rectangle offers nothing on either side of the ring rule.
        new FootprintRect(5, 5, 0, 4).RingTiles().Should().BeEmpty();
        new FootprintRect(5, 5, 4, 0).RingTiles().Should().BeEmpty();
        new FootprintRect(5, 5, 0, 4).IsWithinRing(new TilePoint(4, 5)).Should().BeFalse("nothing to ring");
    }

}

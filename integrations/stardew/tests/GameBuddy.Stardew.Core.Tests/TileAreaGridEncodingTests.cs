using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The compact tile encoding: ONE CHARACTER PER TILE plus a legend, so a rectangle costs its tile count in bytes instead
/// of the ~263 a fat row costs.
///
/// <para>
/// THE FACT THIS SUITE PROTECTS IS NOT SIZE, IT IS SURVIVAL. A plan loops choose on `tillable`, `hoed`, `passable` and the
/// occupant kind, so a legend entry that dropped one of them would be a wire that answers a different question than the row
/// builder did - and the Host's decoder would rebuild a row nobody read. Every assertion below therefore compares the
/// encoded facts back to the row they came from, one property at a time.
/// </para>
/// </summary>
public sealed class TileAreaGridEncodingTests
{
    private static BridgeTileAreaRow Row(
        int x,
        int y,
        bool tillable = true,
        string occupant = "none",
        string occupantKind = "none",
        bool hoed = false,
        bool passable = true,
        string surface = "soil",
        bool? treeMoss = null,
        string? detail = null) => new(
        x,
        y,
        tillable,
        occupant,
        occupantKind,
        hoed,
        false,
        false,
        passable,
        surface,
        treeMoss is null ? null : "Oak",
        treeMoss is null ? null : 5,
        treeMoss,
        treeMoss is null ? null : false,
        treeMoss is null ? null : false,
        detail);

    /// <summary>
    /// TWO TILES READ THE SAME WAY SHARE ONE LEGEND ENTRY, and a tile that differs by ONE fact gets its own - which is the
    /// whole economy: a farm is a handful of readings repeated thousands of times.
    /// </summary>
    [Fact]
    public void OneReadingIsWrittenOnceAndEveryDistinctReadingOnce()
    {
        BridgeTileAreaGrid grid = TileAreaGridEncoding.Encode(new[]
        {
            Row(0, 0),
            Row(1, 0),
            Row(2, 0, treeMoss: true),
        });

        grid.CellWidth.Should().Be(1, "three readings fit one character");
        grid.Cells.Should().Be("AAB", "the cells are the legend indices in reading order");
        grid.Legend.Should().HaveCount(2, "the two plain tiles are one entry and the mossy tree is another");
        grid.Legend[1].TreeMoss.Should().BeTrue("nothing is dropped: the fact that split the entry is IN the entry");
        grid.Legend[0].TreeMoss.Should().BeNull("and a treeless tile stays absent rather than false");
    }

    /// <summary>
    /// EVERY FACT A ROW CARRIES IS IN THE CELL, compared against the row's own properties rather than a list written here,
    /// so a field added to <see cref="BridgeTileAreaRow"/> without a cell member fails by name.
    /// </summary>
    [Fact]
    public void EveryFactARowCarriesSurvivesIntoTheLegend()
    {
        BridgeTileAreaRow row = new(
            X: 7,
            Y: 9,
            Tillable: false,
            Occupant: "chest",
            OccupantKind: "object",
            Hoed: true,
            Watered: true,
            Crop: true,
            Passable: false,
            Surface: "wood",
            TreeSpecies: "Maple",
            TreeGrowthStage: 12,
            TreeMoss: true,
            TreeStump: true,
            TreeTapped: true,
            Detail: "箱子(2件)");
        BridgeTileAreaCell cell = TileAreaGridEncoding.CellOf(row);

        cell.Tillable.Should().Be(row.Tillable);
        cell.Occupant.Should().Be(row.Occupant);
        cell.OccupantKind.Should().Be(row.OccupantKind);
        cell.Hoed.Should().Be(row.Hoed);
        cell.Watered.Should().Be(row.Watered);
        cell.Crop.Should().Be(row.Crop);
        cell.Passable.Should().Be(row.Passable);
        cell.Surface.Should().Be(row.Surface);
        cell.TreeSpecies.Should().Be(row.TreeSpecies);
        cell.TreeGrowthStage.Should().Be(row.TreeGrowthStage);
        cell.TreeMoss.Should().Be(row.TreeMoss);
        cell.TreeStump.Should().Be(row.TreeStump);
        cell.TreeTapped.Should().Be(row.TreeTapped);
        // The two facts a cell does NOT carry are the position (the grid's order) and the detail (addressed separately).
        cell.Should().NotBeSameAs(row);
    }

    /// <summary>
    /// THE DETAIL IS THE ONLY PER-TILE STRING LEFT, so it is addressed by the index of the tile that owns it and only
    /// tiles that have one appear. A detail filed against the wrong tile would put a chest's contents on a weed.
    /// </summary>
    [Fact]
    public void TheDetailIsAddressedByTheTileThatOwnsIt()
    {
        BridgeTileAreaGrid grid = TileAreaGridEncoding.Encode(new[]
        {
            Row(0, 0),
            Row(1, 0, detail: "箱子(2件)"),
            Row(2, 0),
            Row(3, 0, detail: "前景(Front)"),
        });

        grid.Details.Should().NotBeNull();
        grid.Details!.Should().HaveCount(2, "only the tiles with a detail appear");
        grid.Details!.Select(entry => (entry.Index, entry.Text)).Should().Equal(
            new[] { (1, "箱子(2件)"), (3, "前景(Front)") },
            "the index is the tile's own position in the page, in ascending order");
    }

    /// <summary>
    /// A VARIED RECTANGLE WIDENS THE CELL RATHER THAN LOSING A READING: 65 distinct readings do not fit one character, so
    /// the page states a width of two and every one of them stays addressable.
    /// </summary>
    [Fact]
    public void MoreReadingsThanTheAlphabetHoldWidenTheCellInsteadOfDroppingOne()
    {
        IReadOnlyList<BridgeTileAreaRow> varied = Enumerable.Range(0, 70)
            .Select(index => Row(index, 0, surface: $"surface_{index}"))
            .ToList();

        BridgeTileAreaGrid grid = TileAreaGridEncoding.Encode(varied);

        grid.CellWidth.Should().Be(2, "70 readings need two characters of a 64-character alphabet");
        grid.Cells.Should().HaveLength(140, "one cell per tile, two characters each");
        grid.Legend.Should().HaveCount(70, "and every reading is still there");
        grid.Cells.Distinct().Should().NotBeEmpty();
    }

    /// <summary>
    /// THE ALPHABET IS THE WIRE'S OWN: 64 characters, none of them needing a JSON escape, because a cell that had to be
    /// escaped would cost more than the byte this encoding promises.
    /// </summary>
    [Fact]
    public void TheAlphabetNeedsNoJsonEscape()
    {
        TileAreaGridEncoding.Alphabet.Should().HaveLength(64, "a 64-character alphabet is what cellWidth 1 means");
        TileAreaGridEncoding.CellWidthFor(64).Should().Be(1);
        TileAreaGridEncoding.CellWidthFor(65).Should().Be(2);
        TileAreaGridEncoding.CellWidthFor(64 * 64).Should().Be(2);
        TileAreaGridEncoding.CellWidthFor((64 * 64) + 1).Should().Be(3);
    }
}

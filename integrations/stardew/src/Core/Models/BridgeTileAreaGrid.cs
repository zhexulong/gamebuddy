using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GameBuddy.Stardew.Core.Models;

/// <summary>
/// One tile's facts with NO POSITION: everything <see cref="BridgeTileAreaRow"/> says except <c>x</c>, <c>y</c> and
/// <c>detail</c>.
///
/// <para>
/// The position is the grid's own order and the detail is unbounded per tile, so neither belongs in the shared
/// vocabulary: a legend entry is written once and referenced by every tile that reads the same way, which is what turns a
/// farm from 260 bytes per tile into one character per tile.
/// </para>
/// <para>
/// EVERY FACT A ROW CARRIES IS HERE, because a plan loops choose on them: <c>tillable</c>, <c>hoed</c>, <c>passable</c>
/// and the occupant are the four a rectangle plan decides from, and the rest are the row's own reading. A field left out
/// of this record would be a fact the compact wire silently dropped.
/// </para>
/// </summary>
public sealed record BridgeTileAreaCell(
    bool Tillable,
    string Occupant,
    string OccupantKind,
    bool Hoed,
    bool Watered,
    bool Crop,
    bool Passable,
    string Surface,
    string? TreeSpecies,
    int? TreeGrowthStage,
    bool? TreeMoss,
    bool? TreeStump,
    bool? TreeTapped,
    BridgeTileToolBlock? ToolBlock);

/// <summary>One tile's <c>detail</c>, addressed by its index inside the grid's cells.</summary>
public sealed record BridgeTileAreaDetail(int Index, string Text);

/// <summary>
/// The compact form of one page of tiles: one character per tile into <see cref="Legend"/>, plus the detail strings of
/// the tiles that have one.
///
/// <para>
/// <see cref="CellWidth"/> is the number of characters one cell occupies. It is 1 while the legend holds at most 64
/// entries and 2 (or 3) once it does not, so the page states its own arithmetic instead of refusing a rectangle whose
/// ground is varied. <see cref="Cells"/> therefore holds exactly <c>cellWidth * tiles</c> characters, each an index into
/// <see cref="Legend"/> in the <c>0-9A-Za-z-_</c> alphabet.
/// </para>
/// <para>
/// POSITIONS ARE NOT HERE. A rectangle page's tiles are consecutive in the question's row-major order, which the page
/// states as <see cref="BridgeTileAreaPage.Start"/>; a point page's tiles are the points the caller named, which the page
/// states in <see cref="BridgeTileAreaPage.Points"/>. That is why the grid is positional and the point list is not: a
/// grid cannot express a scatter, and a scatter is not a grid.
/// </para>
/// </summary>
public sealed record BridgeTileAreaGrid(
    int CellWidth,
    string Cells,
    IReadOnlyList<BridgeTileAreaCell> Legend,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] IReadOnlyList<BridgeTileAreaDetail>? Details);

/// <summary>
/// One page of one logical question.
///
/// <para>
/// <see cref="Start"/> is the index of this page's first tile in the question's own order (row-major for a rectangle,
/// the caller's order for a point list), so the page's tiles are <c>start .. start + cells/cellWidth - 1</c> and the
/// union of the pages is the whole question. <see cref="Total"/> is the question's tile count, stated on EVERY page so a
/// reader never has to count pages to know what it has not read yet, and <see cref="HasMore"/> says whether this page is
/// the last - a short page therefore cannot read as a complete read, which is the one failure paging must make
/// impossible.
/// </para>
/// <para>
/// <see cref="Cursor"/> is the Mod's own token: minted here and interpreted only by the Mod that minted it. The Host
/// never parses it, which is what keeps the wire's paging an implementation detail of the Mod rather than a second
/// vocabulary both sides must agree on.
/// </para>
/// </summary>
public sealed record BridgeTileAreaPage(
    int Start,
    int Total,
    bool HasMore,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Cursor,
    // The point form's coordinates for THIS page, in the caller's order. Absent for a rectangle page, whose positions
    // are arithmetic over the question's own box and start index.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] IReadOnlyList<BridgeTilePoint>? Points = null);

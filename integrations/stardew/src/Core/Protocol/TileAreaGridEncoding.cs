using System;
using System.Collections.Generic;
using System.Text;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew.Core.Protocol;

/// <summary>
/// The COMPACT form of a tile page: one character per tile plus a legend, so a rectangle costs its tile count in bytes
/// instead of the ~263 bytes a fat row costs.
///
/// <para>
/// THE BOUND THIS REPLACES WAS NOT A TASK SIZE. `rows` carried sixteen keys per tile - the coordinate, five tree facts,
/// the occupant's two vocabularies, the soil's three flags and a detail string - so the only rectangle that could cross
/// one 128 KiB message was ~436 tiles, and a farm region could never be read at all. Here a tile costs one character
/// into <see cref="BridgeTileAreaGrid.Legend"/>, the legend entry is written once per DISTINCT reading of the ground, and
/// the only per-tile string left is <c>detail</c>, which is the one fact with no closed vocabulary.
/// </para>
/// <para>
/// IT IS AN ENCODING, NOT A NARROWING. Every fact <see cref="BridgeTileAreaRow"/> carries survives: the position is the
/// cell's index in the page (the page states its start and, for a point list, its coordinates), the thirteen vocabulary
/// facts are the legend entry, and the detail is addressed by its index. The Host's decoder rebuilds the same rows, and
/// the round trip is pinned by the black-box conformance suite that drives this encoder and the Host's validator through
/// the real binary.
/// </para>
/// </summary>
public static class TileAreaGridEncoding
{
    /// <summary>
    /// The alphabet a cell is written in: base64url's 64 characters, none of them needing a JSON escape. A cell is one
    /// character per 64 legend entries, which is why <see cref="BridgeTileAreaGrid.CellWidth"/> exists at all.
    /// </summary>
    internal const string Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

    /// <summary>The widest cell this encoder writes: three characters address 262,144 readings, above any legal area.</summary>
    internal const int MaximumCellWidth = 3;

    /// <summary>One row's thirteen vocabulary facts, with the position and the detail left where they belong.</summary>
    internal static BridgeTileAreaCell CellOf(BridgeTileAreaRow row) => new(
        row.Tillable,
        row.Occupant,
        row.OccupantKind,
        row.Hoed,
        row.Watered,
        row.Crop,
        row.Passable,
        row.Surface,
        row.TreeSpecies,
        row.TreeGrowthStage,
        row.TreeMoss,
        row.TreeStump,
        row.TreeTapped,
        row.ToolBlock);

    /// <summary>The characters one cell needs for a legend of this size: 1 up to 64 entries, then 2, then 3.</summary>
    internal static int CellWidthFor(int legendCount)
    {
        int capacity = Alphabet.Length;
        for (int width = 1; width <= MaximumCellWidth; width++)
        {
            if (legendCount <= capacity) return width;
            capacity *= Alphabet.Length;
        }
        throw new InvalidOperationException($"tile_area_legend_exceeds_{MaximumCellWidth}_characters:{legendCount}");
    }

    /// <summary>
    /// An UPPER BOUND on the bytes one legend entry costs on the wire - the thirteen keys and their values.
    ///
    /// It is used to stop a page before it crosses the frame, so an estimate that ran low would be a page the transport
    /// refuses; the page is verified against the real serializer afterwards, and this number only decides where to stop.
    /// Strings are measured in UTF-8 bytes because `detail` and the surface word can be Chinese, where one character is
    /// three bytes.
    /// </summary>
    internal static int EstimateCellBytes(BridgeTileAreaCell cell) =>
        320
        + (cell.ToolBlock is null ? 0 : 160)
        + Encoding.UTF8.GetByteCount(cell.Occupant)
        + Encoding.UTF8.GetByteCount(cell.OccupantKind)
        + Encoding.UTF8.GetByteCount(cell.Surface)
        + (cell.TreeSpecies is null ? 0 : Encoding.UTF8.GetByteCount(cell.TreeSpecies));

    /// <summary>An upper bound on the bytes one cell and its detail cost beyond the legend entry.</summary>
    internal static int EstimateTileBytes(BridgeTileAreaRow row) =>
        MaximumCellWidth + 12 + (row.Detail is null ? 0 : Encoding.UTF8.GetByteCount(row.Detail));

    /// <summary>One page's tiles in their compact form, in the order they were read.</summary>
    public static BridgeTileAreaGrid Encode(IReadOnlyList<BridgeTileAreaRow> rows)
    {
        var index = new Dictionary<BridgeTileAreaCell, int>(rows.Count);
        var legend = new List<BridgeTileAreaCell>();
        foreach (BridgeTileAreaRow row in rows)
        {
            BridgeTileAreaCell cell = CellOf(row);
            if (index.ContainsKey(cell)) continue;
            index[cell] = legend.Count;
            legend.Add(cell);
        }

        int width = CellWidthFor(legend.Count);
        var cells = new StringBuilder(rows.Count * width);
        var details = new List<BridgeTileAreaDetail>();
        for (int at = 0; at < rows.Count; at++)
        {
            WriteIndex(cells, index[CellOf(rows[at])], width);
            if (rows[at].Detail is { Length: > 0 } detail) details.Add(new BridgeTileAreaDetail(at, detail));
        }

        return new BridgeTileAreaGrid(width, cells.ToString(), legend, details);
    }

    private static void WriteIndex(StringBuilder target, int value, int width)
    {
        for (int place = width - 1; place >= 0; place--)
        {
            int digit = value / (int)Math.Pow(Alphabet.Length, place) % Alphabet.Length;
            target.Append(Alphabet[digit]);
        }
    }
}

using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Text.Json.Serialization;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew.Core.Protocol;

/// <summary>
/// One tile-area answer on the wire: the box it answers, the page it carries, and the COMPACT grid of that page.
///
/// <para>
/// `rows` does not exist on the wire any more. A fat row per tile was ~263 bytes (measured 2026-12-05, `d8a6f062`:
/// 756 tiles = 198,915 bytes), which made the frame bound a bound on the TASK - ~436 tiles - rather than on one message.
/// Keeping the rows beside the grid would spend both costs and answer nothing, so the rows became
/// <see cref="BridgeTileAreaGrid"/> and the Host's decoder rebuilds them. The Mod's own answer type keeps its
/// <c>Rows</c> member: the row builder, its owners and every reader of an answer in this assembly are unchanged, and this
/// converter is the single place that decides how they travel.
/// </para>
/// <para>
/// EVERY MEMBER IS WRITTEN, NULLS INCLUDED. The Host validates this payload by its exact key set, so a key dropped by the
/// default `WhenWritingNull` on a treeless or refused answer would close the bridge on the commonest answer there is.
/// </para>
/// </summary>
internal sealed class TileAreaResultConverter : JsonConverter<BridgeTileAreaQueryResult>
{
    public override bool CanConvert(Type typeToConvert) => typeToConvert == typeof(BridgeTileAreaQueryResult);

    public override BridgeTileAreaQueryResult Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        throw new JsonException("tile_area_result_is_outbound_only");

    public override void Write(Utf8JsonWriter writer, BridgeTileAreaQueryResult value, JsonSerializerOptions options)
    {
        writer.WriteStartObject();
        writer.WriteString("status", value.Status);
        writer.WriteString("detail", value.Detail);
        writer.WriteNumber("x", value.X);
        writer.WriteNumber("y", value.Y);
        writer.WriteNumber("w", value.W);
        writer.WriteNumber("h", value.H);
        writer.WriteString("location", value.Location);
        if (value.LocationDisplayName is null) writer.WriteNull("locationDisplayName");
        else writer.WriteString("locationDisplayName", value.LocationDisplayName);
        writer.WriteNumber("revision", value.Revision);
        writer.WriteNumber("areaLimit", value.AreaLimit);
        writer.WriteNumber("omitted", value.Omitted);

        BridgeTileAreaPage page = value.Page ?? new BridgeTileAreaPage(0, 0, false, null);
        writer.WriteStartObject("page");
        writer.WriteNumber("start", page.Start);
        writer.WriteNumber("total", page.Total);
        writer.WriteBoolean("hasMore", page.HasMore);
        writer.WriteString("cursor", page.Cursor);
        writer.WriteEndObject();

        if (value.Rows is null)
        {
            writer.WriteNull("grid");
        }
        else
        {
            WriteGrid(writer, TileAreaGridEncoding.Encode(value.Rows), page.Points);
        }

        writer.WriteEndObject();
    }

    private static void WriteGrid(Utf8JsonWriter writer, BridgeTileAreaGrid grid, IReadOnlyList<BridgeTilePoint>? points)
    {
        writer.WriteStartObject("grid");
        writer.WriteNumber("cellWidth", grid.CellWidth);
        writer.WriteString("cells", grid.Cells);

        writer.WriteStartArray("legend");
        foreach (BridgeTileAreaCell cell in grid.Legend)
        {
            writer.WriteStartObject();
            writer.WriteBoolean("tillable", cell.Tillable);
            writer.WriteString("occupant", cell.Occupant);
            writer.WriteString("occupantKind", cell.OccupantKind);
            writer.WriteBoolean("hoed", cell.Hoed);
            writer.WriteBoolean("watered", cell.Watered);
            writer.WriteBoolean("crop", cell.Crop);
            writer.WriteBoolean("passable", cell.Passable);
            writer.WriteString("surface", cell.Surface);
            writer.WriteString("treeSpecies", cell.TreeSpecies);
            if (cell.TreeGrowthStage is int growth) writer.WriteNumber("treeGrowthStage", growth);
            else writer.WriteNull("treeGrowthStage");
            WriteNullableBoolean(writer, "treeMoss", cell.TreeMoss);
            WriteNullableBoolean(writer, "treeStump", cell.TreeStump);
            WriteNullableBoolean(writer, "treeTapped", cell.TreeTapped);
            if (cell.ToolBlock is null)
            {
                writer.WriteNull("toolBlock");
            }
            else
            {
                writer.WriteStartObject("toolBlock");
                writer.WriteString("toolWord", cell.ToolBlock.ToolWord);
                writer.WriteNumber("requiredUpgrade", cell.ToolBlock.RequiredUpgrade);
                writer.WriteString("state", cell.ToolBlock.State);
                if (cell.ToolBlock.DaysLeft is int daysLeft) writer.WriteNumber("daysLeft", daysLeft);
                else writer.WriteNull("daysLeft");
                writer.WriteEndObject();
            }
            writer.WriteEndObject();
        }

        writer.WriteEndArray();

        writer.WriteStartArray("details");
        foreach (BridgeTileAreaDetail detail in grid.Details ?? Array.Empty<BridgeTileAreaDetail>())
        {
            writer.WriteStartObject();
            writer.WriteNumber("index", detail.Index);
            writer.WriteString("text", detail.Text);
            writer.WriteEndObject();
        }

        writer.WriteEndArray();

        if (points is null)
        {
            writer.WriteNull("points");
        }
        else
        {
            writer.WriteStartArray("points");
            foreach (BridgeTilePoint point in points)
            {
                writer.WriteStartObject();
                writer.WriteNumber("x", point.X);
                writer.WriteNumber("y", point.Y);
                writer.WriteEndObject();
            }

            writer.WriteEndArray();
        }

        writer.WriteEndObject();
    }

    /// <summary>ABSENT IS NOT FALSE: a tile with no tree writes null for the five tree facts, never false.</summary>
    private static void WriteNullableBoolean(Utf8JsonWriter writer, string name, bool? value)
    {
        if (value is bool present) writer.WriteBoolean(name, present);
        else writer.WriteNull(name);
    }
}

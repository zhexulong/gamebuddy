using System;
using System.Collections.Generic;
using System.Text.Json;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew;

/// <summary>
/// The Mod's own page token: what question a page belongs to and where the next page resumes.
///
/// <para>
/// THE HOST NEVER PARSES IT. That is the whole point of a cursor on this wire: paging is a fact about how many bytes one
/// message admits, which is the Mod's frame to fill, so the Mod mints a token and interprets it. The Host's paging helper
/// loops on `hasMore` and echoes `cursor` back verbatim, which means a future page size, page order, or question form
/// needs no Host change and no second vocabulary both sides must keep in step.
/// </para>
/// <para>
/// IT CARRIES THE QUESTION, NOT A RANGE, because the Host's second request names nothing else: a page of `x..x+w-1` by
/// `y..y+h-1` resumes at an INDEX, and the index is only meaningful beside the box it indexes. For a point list the
/// remaining coordinates travel in the token, because a scatter has no arithmetic that recovers them.
/// </para>
/// <para>
/// IT NAMES THE LOCATION, so a cursor that outlives a warp is refused (`location_changed`) rather than answered with
/// whatever ground now stands at those coordinates; and it is bounded by the same coordinate limits the request parser
/// enforces, so nothing a caller can put in a token becomes a read of ground no map declares.
/// </para>
/// </summary>
internal static class TileAreaCursor
{
    private const int Version = 1;

    internal static string Mint(TileAreaQuery.TileAreaQuestion question, int next)
    {
        var buffer = new System.Buffers.ArrayBufferWriter<byte>(256);
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteNumber("v", Version);
            writer.WriteString("l", question.Location);
            writer.WriteNumber("i", next);
            if (question.Points is { } points)
            {
                writer.WriteStartArray("p");
                foreach (BridgeTilePoint point in points)
                {
                    writer.WriteStartObject();
                    writer.WriteNumber("x", point.X);
                    writer.WriteNumber("y", point.Y);
                    writer.WriteEndObject();
                }

                writer.WriteEndArray();
            }
            else
            {
                writer.WriteNumber("x", question.X);
                writer.WriteNumber("y", question.Y);
                writer.WriteNumber("w", question.W);
                writer.WriteNumber("h", question.H);
            }

            writer.WriteEndObject();
        }

        return Convert.ToBase64String(buffer.WrittenSpan)
            .TrimEnd('=')
            .Replace('+', '-')
            .Replace('/', '_');
    }

    /// <summary>
    /// The question a token names, or the reason it names none - `missing`, `not_a_cursor`, `malformed`, `unknown_version`,
    /// `index_out_of_range` or `point_out_of_range`, each of which the refusal sentence carries.
    /// </summary>
    internal static bool TryRead(string? cursor, out TileAreaQuery.TileAreaQuestion? question, out string reason)
    {
        question = null;
        if (string.IsNullOrEmpty(cursor))
        {
            reason = "missing";
            return false;
        }

        byte[] bytes;
        try
        {
            string padded = cursor.Replace('-', '+').Replace('_', '/');
            padded += new string('=', (4 - padded.Length % 4) % 4);
            bytes = Convert.FromBase64String(padded);
        }
        catch (FormatException)
        {
            reason = "not_a_cursor";
            return false;
        }

        try
        {
            using JsonDocument document = JsonDocument.Parse(bytes);
            JsonElement root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("v", out JsonElement version)
                || !version.TryGetInt32(out int declared)
                || declared != Version)
            {
                reason = "unknown_version";
                return false;
            }

            if (!root.TryGetProperty("l", out JsonElement location)
                || location.ValueKind != JsonValueKind.String
                || location.GetString() is not { Length: > 0 and <= 128 } locationName
                || !root.TryGetProperty("i", out JsonElement index)
                || !index.TryGetInt32(out int next)
                || next < 0)
            {
                reason = "malformed";
                return false;
            }

            if (root.TryGetProperty("p", out JsonElement points) && points.ValueKind == JsonValueKind.Array)
            {
                List<BridgeTilePoint> named = new();
                foreach (JsonElement point in points.EnumerateArray())
                {
                    if (!TryCoordinate(point, "x", out int x) || !TryCoordinate(point, "y", out int y))
                    {
                        reason = "point_out_of_range";
                        return false;
                    }

                    named.Add(new BridgeTilePoint(x, y));
                }

                if (named.Count == 0)
                {
                    reason = "malformed";
                    return false;
                }

                if (next > named.Count)
                {
                    reason = "index_out_of_range";
                    return false;
                }

                question = new TileAreaQuery.TileAreaQuestion(locationName, named[0].X, named[0].Y, named.Count, 1, named, named.Count)
                {
                    Next = next,
                };
                reason = "accepted";
                return true;
            }

            if (!TryCoordinate(root, "x", out int originX)
                || !TryCoordinate(root, "y", out int originY)
                || !TrySide(root, "w", out int width)
                || !TrySide(root, "h", out int height))
            {
                reason = "malformed";
                return false;
            }

            if ((long)next > (long)width * height)
            {
                reason = "index_out_of_range";
                return false;
            }

            question = new TileAreaQuery.TileAreaQuestion(locationName, originX, originY, width, height, Points: null, Total: width * height)
            {
                Next = next,
            };
            reason = "accepted";
            return true;
        }
        catch (JsonException)
        {
            reason = "not_a_cursor";
            return false;
        }
    }

    private static bool TryCoordinate(JsonElement owner, string name, out int value)
    {
        value = 0;
        return owner.ValueKind == JsonValueKind.Object
            && owner.TryGetProperty(name, out JsonElement element)
            && element.ValueKind == JsonValueKind.Number
            && element.TryGetInt32(out value)
            && value is >= -1000 and <= 1000;
    }

    private static bool TrySide(JsonElement owner, string name, out int value)
    {
        value = 0;
        return owner.TryGetProperty(name, out JsonElement element)
            && element.ValueKind == JsonValueKind.Number
            && element.TryGetInt32(out value)
            && value is >= 1 and <= 1000;
    }
}

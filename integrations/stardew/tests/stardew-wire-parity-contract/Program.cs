using System.Text;
using System.Text.Json;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;

namespace GameBuddy.Stardew.WireParityContract;

internal static class Program
{
    public static int Main(string[] args)
    {
        try
        {
            if (args.Length != 2)
                return Fail("invalid_arguments");

            byte[] input = ReadInput(args[1]);
            return args[0] switch
            {
                "--decode-execution-request" => DecodeExecutionRequest(input),
                "--decode-execution-receipt-query" => DecodeExecutionReceiptQuery(input),
                "--decode-cancel-request" => DecodeCancelRequest(input),
                "--decode-error" => DecodeError(input),
                "--encode-execution-receipt" => EncodeExecutionReceipt(input),
                "--encode-tile-area-page" => EncodeTileAreaPage(input),
                "--encode-execution-receipt-query" => EncodeExecutionReceiptQuery(input),
                "--encode-cancel-request" => EncodeCancelRequest(input),
                "--encode-error" => EncodeError(input),
                _ => Fail("invalid_arguments"),
            };
        }
        catch (WireContractException exception)
        {
            return Fail(exception.Message);
        }
        catch
        {
            return Fail("wire_contract_failed");
        }
    }

    private static int DecodeExecutionRequest(byte[] input)
    {
        string json = DecodeUtf8(input);
        if (!BridgeProtocol.TryDeserializeExecutionRequest(json, out BridgeEnvelope<BridgeExecutionRequest>? envelope, out string reasonCode)
            || envelope is null)
            return Fail(reasonCode);

        BridgeExecutionRequest request = envelope.Payload;
        Console.WriteLine($"accepted|execution_request|{request.RequestId}|{request.IdempotencyKey}|{request.Action}|{request.Args.Tool?.ToString() ?? "null"}|{request.ExpectedRevision}|{request.DeadlineMs}");
        return 0;
    }

    private static int DecodeExecutionReceiptQuery(byte[] input)
    {
        string json = DecodeUtf8(input);
        if (!BridgeProtocol.TryDeserializeExecutionReceiptQuery(json, out BridgeEnvelope<BridgeExecutionReceiptQuery>? envelope, out string reasonCode)
            || envelope is null)
            return Fail(reasonCode);

        BridgeExecutionReceiptQuery query = envelope.Payload;
        Console.WriteLine($"accepted|execution_receipt_query|{query.RequestId}|{query.IdempotencyKey}");
        return 0;
    }

    private static int DecodeCancelRequest(byte[] input)
    {
        string json = DecodeUtf8(input);
        if (!BridgeProtocol.TryDeserializeInbound(json, "cancel_request", out BridgeEnvelope<BridgeCancelRequest>? envelope, out string reasonCode,
                "requestId", "executionId", "cancelId", "cancelEpoch", "reasonCode")
            || envelope is null)
            return Fail(reasonCode);

        BridgeCancelRequest request = envelope.Payload;
        if (!BridgeProtocol.IsOpaqueId(request.RequestId)
            || !BridgeProtocol.IsOpaqueId(request.ExecutionId)
            || !BridgeProtocol.IsOpaqueId(request.CancelId)
            || request.CancelEpoch < 1
            || !BridgeProtocol.IsReasonCode(request.ReasonCode))
            return Fail("invalid_cancel_request");

        Console.WriteLine($"accepted|cancel_request|{request.RequestId}|{request.ExecutionId}|{request.CancelId}|{request.CancelEpoch}|{request.ReasonCode}");
        return 0;
    }

    private static int DecodeError(byte[] input)
    {
        string json = DecodeUtf8(input);
        if (!BridgeProtocol.TryDeserializeInbound(json, "error", out BridgeEnvelope<BridgeError>? envelope, out string reasonCode, "reasonCode")
            || envelope is null)
            return Fail(reasonCode);

        if (!BridgeProtocol.IsReasonCode(envelope.Payload.ReasonCode))
            return Fail("invalid_error");

        Console.WriteLine($"accepted|error|{envelope.Payload.ReasonCode}");
        return 0;
    }

    private static int EncodeExecutionReceipt(byte[] input)
    {
        ReceiptInput receipt = ParseReceiptInput(DecodeUtf8(input));
        var payload = new
        {
            executionId = receipt.ExecutionId,
            requestId = receipt.RequestId,
            state = receipt.State,
            reasonCode = receipt.ReasonCode,
            revision = receipt.Revision,
            evidence = receipt.Evidence,
        };
        var envelope = new BridgeEnvelope<object>(
            BridgeProtocol.Version,
            receipt.MessageId,
            receipt.CorrelationId,
            receipt.TimestampMs,
            receipt.Scope,
            "execution_receipt",
            payload);
        return WriteEnvelope(envelope);
    }

    /// <summary>
    /// ONE TILE-AREA PAGE, through the Mod's own result type and the Mod's own serializer: the compact grid a rectangle
    /// travels in, so the Host's validator and decoder are driven by the real encoder rather than by a copy of it.
    ///
    /// <para>
    /// The input names the tiles the page carries (the facts `TileAreaQuery.DescribeTile` reads) and where the page sits in
    /// its question, and the output is the answer payload exactly as the pipe would carry it. That is the whole conformance
    /// question: can the Host accept and rebuild what the Mod really writes, with nothing dropped.
    /// </para>
    /// </summary>
    private static int EncodeTileAreaPage(byte[] input)
    {
        TileAreaPageInput? spec;
        try
        {
            spec = JsonSerializer.Deserialize<TileAreaPageInput>(DecodeUtf8(input), BridgeProtocol.JsonOptions);
        }
        catch (JsonException)
        {
            return Fail("invalid_tile_area_page_input");
        }

        if (spec is null || spec.Palette is null || spec.Palette.Count == 0 || spec.Cells is null)
            return Fail("invalid_tile_area_page_input");

        List<BridgeTileAreaRow>? rows = BuildFixtureRows(spec);
        if (rows is null) return Fail("invalid_tile_area_page_input");

        var page = new BridgeTileAreaPage(
            spec.Start,
            spec.Total,
            spec.HasMore,
            spec.Cursor,
            spec.Points ? rows.ConvertAll(row => new BridgeTilePoint(row.X, row.Y)) : null);
        var answer = new BridgeTileAreaQueryResult(
            "answered",
            spec.Points ? $"inspect_tiles_points:{spec.Total}" : null,
            spec.X,
            spec.Y,
            spec.W,
            spec.H,
            spec.Location,
            spec.Revision,
            spec.AreaLimit,
            rows,
            0,
            page);
        if (!BridgeProtocol.TrySerialize(answer, out string output, out string reasonCode)) return Fail(reasonCode);

        using Stream stdout = Console.OpenStandardOutput();
        stdout.Write(Encoding.UTF8.GetBytes(output));
        return 0;
    }

    /// <summary>
    /// The page's rows, built from the fixture's PALETTE and per-tile pattern rather than stated one at a time.
    ///
    /// <para>
    /// A fixture cannot carry 4,800 fat rows inside one frame - that is the very cost this wire removed - so it names the
    /// handful of readings a page repeats (`palette`) and which of them each tile is (`cells`), and the positions follow
    /// from the question's box. The encoder under test still sees the same `BridgeTileAreaRow`s it always did, so nothing
    /// about the compaction is bypassed; only the fixture is compact.
    /// </para>
    /// </summary>
    private static List<BridgeTileAreaRow>? BuildFixtureRows(TileAreaPageInput spec)
    {
        int tiles = spec.Points ? spec.PointsList?.Count ?? 0 : spec.Cells!.Length;
        if (tiles <= 0 || spec.Cells!.Length != tiles) return null;

        var details = new Dictionary<int, string>(spec.Details?.Count ?? 0);
        foreach (TileAreaDetailInput detail in spec.Details ?? new List<TileAreaDetailInput>())
            details[detail.Index] = detail.Text;

        var rows = new List<BridgeTileAreaRow>(tiles);
        for (int at = 0; at < tiles; at++)
        {
            int slot = Convert.ToInt32(spec.Cells[at].ToString(), 16);
            if (slot < 0 || slot >= spec.Palette!.Count) return null;
            BridgeTileAreaCell cell = spec.Palette[slot];
            (int x, int y) = spec.Points
                ? (spec.PointsList![at].X, spec.PointsList[at].Y)
                : (spec.X + ((spec.Start + at) % spec.W), spec.Y + ((spec.Start + at) / spec.W));
            rows.Add(new BridgeTileAreaRow(
                x,
                y,
                cell.Tillable,
                cell.Occupant,
                cell.OccupantKind,
                cell.Hoed,
                cell.Watered,
                cell.Crop,
                cell.Passable,
                cell.Surface,
                cell.TreeSpecies,
                cell.TreeGrowthStage,
                cell.TreeMoss,
                cell.TreeStump,
                cell.TreeTapped,
                details.TryGetValue(at, out string? detail) ? detail : null,
                cell.ToolBlock ?? null));
        }

        return rows;
    }

    private static int EncodeExecutionReceiptQuery(byte[] input)
    {
        ReceiptQueryInput query = ParseReceiptQueryInput(DecodeUtf8(input));
        var envelope = new BridgeEnvelope<BridgeExecutionReceiptQuery>(
            BridgeProtocol.Version,
            query.MessageId,
            query.CorrelationId,
            query.TimestampMs,
            query.Scope,
            "execution_receipt_query",
            new BridgeExecutionReceiptQuery(query.RequestId, query.IdempotencyKey));
        return WriteEnvelope(envelope);
    }

    private static int EncodeCancelRequest(byte[] input)
    {
        CancelInput cancel = ParseCancelInput(DecodeUtf8(input));
        var envelope = new BridgeEnvelope<BridgeCancelRequest>(
            BridgeProtocol.Version,
            cancel.MessageId,
            cancel.CorrelationId,
            cancel.TimestampMs,
            cancel.Scope,
            "cancel_request",
            new BridgeCancelRequest(cancel.RequestId, cancel.ExecutionId, cancel.CancelId, cancel.CancelEpoch, cancel.ReasonCode));
        return WriteEnvelope(envelope);
    }

    private static int EncodeError(byte[] input)
    {
        ErrorInput error = ParseErrorInput(DecodeUtf8(input));
        var envelope = new BridgeEnvelope<BridgeError>(
            BridgeProtocol.Version,
            error.MessageId,
            error.CorrelationId,
            error.TimestampMs,
            error.Scope,
            "error",
            new BridgeError(error.ReasonCode));
        return WriteEnvelope(envelope);
    }

    private static int WriteEnvelope<T>(BridgeEnvelope<T> envelope)
    {
        if (!BridgeProtocol.TrySerialize(envelope, out string output, out string reasonCode))
            return Fail(reasonCode);

        using Stream stdout = Console.OpenStandardOutput();
        stdout.Write(Encoding.UTF8.GetBytes(output));
        return 0;
    }

    private static ReceiptInput ParseReceiptInput(string json)
    {
        try
        {
            using JsonDocument document = JsonDocument.Parse(json);
            JsonElement root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !HasExactProperties(root, "messageId", "correlationId", "timestampMs", "scope", "executionId", "requestId", "state", "reasonCode", "revision", "evidence"))
                throw new WireContractException("invalid_receipt_input");

            ReceiptInput? input = JsonSerializer.Deserialize<ReceiptInput>(root.GetRawText(), BridgeProtocol.JsonOptions);
            if (input is null
                || !BridgeProtocol.IsOpaqueId(input.MessageId)
                || !BridgeProtocol.IsOpaqueId(input.CorrelationId)
                || !input.Scope.IsValid
                || !BridgeProtocol.IsOpaqueId(input.ExecutionId)
                || !BridgeProtocol.IsOpaqueId(input.RequestId)
                || !IsExecutionState(input.State)
                || !BridgeProtocol.IsReasonCode(input.ReasonCode)
                || input.Revision < 0
                || input.Evidence is null)
                throw new WireContractException("invalid_receipt_input");
            return input;
        }
        catch (JsonException)
        {
            throw new WireContractException("invalid_receipt_input");
        }
    }

    private static ReceiptQueryInput ParseReceiptQueryInput(string json) => ParseInput<ReceiptQueryInput>(
        json,
        new[] { "messageId", "correlationId", "timestampMs", "scope", "requestId", "idempotencyKey" },
        input => BridgeProtocol.IsOpaqueId(input.MessageId)
            && BridgeProtocol.IsOpaqueId(input.CorrelationId)
            && input.Scope.IsValid
            && BridgeProtocol.IsOpaqueId(input.RequestId)
            && BridgeProtocol.IsOpaqueId(input.IdempotencyKey));

    private static CancelInput ParseCancelInput(string json) => ParseInput<CancelInput>(
        json,
        new[] { "messageId", "correlationId", "timestampMs", "scope", "requestId", "executionId", "cancelId", "cancelEpoch", "reasonCode" },
        input => BridgeProtocol.IsOpaqueId(input.MessageId)
            && BridgeProtocol.IsOpaqueId(input.CorrelationId)
            && input.Scope.IsValid
            && BridgeProtocol.IsOpaqueId(input.RequestId)
            && BridgeProtocol.IsOpaqueId(input.ExecutionId)
            && BridgeProtocol.IsOpaqueId(input.CancelId)
            && input.CancelEpoch >= 1
            && BridgeProtocol.IsReasonCode(input.ReasonCode));

    private static ErrorInput ParseErrorInput(string json) => ParseInput<ErrorInput>(
        json,
        new[] { "messageId", "correlationId", "timestampMs", "scope", "reasonCode" },
        input => BridgeProtocol.IsOpaqueId(input.MessageId)
            && BridgeProtocol.IsOpaqueId(input.CorrelationId)
            && input.Scope.IsValid
            && BridgeProtocol.IsReasonCode(input.ReasonCode));

    private static T ParseInput<T>(string json, string[] expectedProperties, Func<T, bool> isValid)
        where T : class
    {
        try
        {
            using JsonDocument document = JsonDocument.Parse(json);
            JsonElement root = document.RootElement;
            if (!HasExactProperties(root, expectedProperties))
                throw new WireContractException("invalid_input");

            T? input = JsonSerializer.Deserialize<T>(root.GetRawText(), BridgeProtocol.JsonOptions);
            if (input is null || !isValid(input))
                throw new WireContractException("invalid_input");
            return input;
        }
        catch (JsonException)
        {
            throw new WireContractException("invalid_input");
        }
    }

    private static bool IsExecutionState(string value) => value switch
    {
        "accepted" or "running" or "meaningful_progress" or "blocked" or "invalidated" or "succeeded"
            or "partially_succeeded" or "failed" or "cancelled" or "expired" or "rejected" or "uncertain" => true,
        _ => false,
    };

    private static bool HasExactProperties(JsonElement value, params string[] expected)
    {
        if (value.ValueKind != JsonValueKind.Object) return false;
        HashSet<string> actual = new(StringComparer.Ordinal);
        foreach (JsonProperty property in value.EnumerateObject())
        {
            if (!actual.Add(property.Name)) return false;
        }
        return actual.Count == expected.Length && expected.All(actual.Contains);
    }

    private static byte[] ReadInput(string source)
    {
        byte[] bytes;
        try
        {
            if (source == "-")
            {
                using Stream stdin = Console.OpenStandardInput();
                bytes = ReadAll(stdin);
            }
            else
            {
                bytes = Convert.FromBase64String(source);
            }
        }
        catch (FormatException)
        {
            throw new WireContractException("invalid_base64");
        }
        if (bytes.Length > BridgeProtocol.MaximumMessageBytes) throw new WireContractException("message_too_large");
        return bytes;
    }

    private static byte[] ReadAll(Stream stream)
    {
        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        return buffer.ToArray();
    }

    private static string DecodeUtf8(byte[] bytes)
    {
        try { return new UTF8Encoding(false, true).GetString(bytes); }
        catch (DecoderFallbackException) { throw new WireContractException("invalid_utf8"); }
    }

    private static int Fail(string reasonCode)
    {
        Console.Error.WriteLine(reasonCode);
        return 1;
    }

    private sealed record ReceiptInput(
        string MessageId,
        string CorrelationId,
        long TimestampMs,
        BridgeScope Scope,
        string ExecutionId,
        string RequestId,
        string State,
        string ReasonCode,
        long Revision,
        IReadOnlyDictionary<string, string>? Evidence);

    private sealed record BridgeCancelRequest(
        string RequestId,
        string ExecutionId,
        string CancelId,
        long CancelEpoch,
        string ReasonCode);

    private sealed record ReceiptQueryInput(
        string MessageId,
        string CorrelationId,
        long TimestampMs,
        BridgeScope Scope,
        string RequestId,
        string IdempotencyKey);

    private sealed record CancelInput(
        string MessageId,
        string CorrelationId,
        long TimestampMs,
        BridgeScope Scope,
        string RequestId,
        string ExecutionId,
        string CancelId,
        long CancelEpoch,
        string ReasonCode);

    private sealed record ErrorInput(
        string MessageId,
        string CorrelationId,
        long TimestampMs,
        BridgeScope Scope,
        string ReasonCode);

    /// <summary>One page of a tile answer as a test states it: a palette of readings, which of them each tile is, and where
    /// the page sits in its question.</summary>
    private sealed record TileAreaPageInput(
        int X,
        int Y,
        int W,
        int H,
        string Location,
        int Revision,
        int AreaLimit,
        int Start,
        int Total,
        bool HasMore,
        string? Cursor,
        bool Points,
        List<BridgeTileAreaCell>? Palette,
        string? Cells,
        List<TileAreaDetailInput>? Details,
        List<BridgeTilePoint>? PointsList);

    private sealed record TileAreaDetailInput(int Index, string Text);

    private sealed class WireContractException : Exception
    {
        internal WireContractException(string message) : base(message) { }
    }
}

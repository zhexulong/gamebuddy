using System;
using System.Text.Json;

namespace GameBuddy.Stardew;

/// <summary>
/// The script document parser: JSON in, a HostPlayerScriptDocument out, and a named reason for every refusal.
///
/// <para>
/// It has its own type because parsing a document and driving a body are different jobs, and because the channel class has
/// a bounded summed complexity in which the parser was the largest member. Nothing here touches the world.
/// </para>
/// </summary>
internal static class ScriptDocumentParser
{
internal static bool Parse(
    string text,
    out HostPlayerScriptDocument document,
    out string reasonCode,
    out string detail)
{
    document = new HostPlayerScriptDocument(Array.Empty<HostPlayerScriptStep>(), false);
    reasonCode = string.Empty;
    detail = string.Empty;
    JsonDocument parsed;
    try
    {
        parsed = JsonDocument.Parse(text);
    }
    catch (JsonException error)
    {
        reasonCode = "script_unreadable";
        detail = $"exception={error.GetType().Name}";
        return false;
    }

    using (parsed)
    {
        if (parsed.RootElement.ValueKind != JsonValueKind.Object
            || !parsed.RootElement.TryGetProperty("schema", out JsonElement schema)
            || !string.Equals(schema.GetString(), HostScriptStepNames.Schema, StringComparison.Ordinal))
        {
            reasonCode = "script_schema_unknown";
            detail = $"expected={HostScriptStepNames.Schema}";
            return false;
        }

        if (!parsed.RootElement.TryGetProperty("steps", out JsonElement list) || list.ValueKind != JsonValueKind.Array)
        {
            reasonCode = "script_steps_missing";
            detail = "field=steps";
            return false;
        }

        // ABSENT IS OPEN. A writer that never sealed is a writer that may still append, which waits rather than ends
        // the channel; a `sealed` of any other kind is a writer bug and is refused instead of read as false.
        bool sealedDocument = false;
        if (parsed.RootElement.TryGetProperty("sealed", out JsonElement sealedElement))
        {
            if (sealedElement.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            {
                reasonCode = "script_sealed_invalid";
                detail = "field=sealed";
                return false;
            }
            sealedDocument = sealedElement.ValueKind == JsonValueKind.True;
        }

        var steps = new List<HostPlayerScriptStep>();
        foreach (JsonElement entry in list.EnumerateArray())
        {
            if (!TryReadSequence(entry, steps.Count + 1, out string sequenceDetail))
            {
                reasonCode = "script_step_not_sequenced";
                detail = sequenceDetail;
                return false;
            }
            if (!TryParseStep(entry, steps.Count + 1, out HostPlayerScriptStep? step, out string stepReason))
            {
                reasonCode = "script_step_invalid";
                detail = stepReason;
                return false;
            }
            steps.Add(step!);
        }

        document = new HostPlayerScriptDocument(steps, sealedDocument);
        return true;
    }
}

/// <summary>
/// A step's position, which is the whole of its identity. Required, whole, and exactly this step's place in the
/// document: the channel's cursor advances by position, so a duplicate (2, 2) would make one position performable
/// twice and a gap (1, 3) would leave a number nothing can settle. The detail names the step and the number a reader
/// must write, the way a bad coordinate does.
/// </summary>
private static bool TryReadSequence(JsonElement entry, int expected, out string detail)
{
    string stepId = StringOf(entry, "stepId") ?? "unnamed";
    detail = $"step={stepId};field=seq;expected={expected}";
    if (entry.ValueKind != JsonValueKind.Object
        || !entry.TryGetProperty("seq", out JsonElement seq)
        || seq.ValueKind != JsonValueKind.Number
        || !seq.TryGetInt32(out int value))
        return false;
    if (value != expected)
    {
        detail = $"step={stepId};field=seq;expected={expected};actual={value}";
        return false;
    }
    detail = string.Empty;
    return true;
}

private static bool TryParseStep(JsonElement entry, int seq, out HostPlayerScriptStep? step, out string reason)
{
    step = null;
    reason = "step_not_an_object";
    if (entry.ValueKind != JsonValueKind.Object)
        return false;
    string stepId = StringOf(entry, "stepId") ?? "unnamed";
    string action = StringOf(entry, "action") ?? string.Empty;
    bool optional = BoolOf(entry, "optional");
    switch (action)
    {
        case HostScriptStepNames.WalkStep:
            if (!TryReadTile(entry, "x", out int x))
            {
                reason = $"step={stepId};field=x";
                return false;
            }
            if (!TryReadTile(entry, "y", out int y))
            {
                reason = $"step={stepId};field=y";
                return false;
            }
            step = new HostPlayerScriptStep(
                seq,
                stepId,
                HostPlayerScriptStepKind.WalkToTile,
                StringOf(entry, "location") ?? string.Empty,
                x,
                y,
                BoolOf(entry, "nearby"),
                string.Empty,
                optional);
            reason = string.Empty;
            return true;
        case HostScriptStepNames.EmoteStep:
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.Emote, string.Empty, 0, 0, false, StringOf(entry, "emote") ?? string.Empty, optional);
            reason = string.Empty;
            return true;
        case HostScriptStepNames.ChatEnterStep:
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.ChatEnter, string.Empty, 0, 0, false, StringOf(entry, "text") ?? string.Empty, optional);
            reason = string.Empty;
            return true;
        case HostScriptStepNames.ChatOpenStep:
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.ChatOpen, string.Empty, 0, 0, false, string.Empty, optional);
            reason = string.Empty;
            return true;
        case HostScriptStepNames.AnswerQuestionYesStep:
            // No payload: the question is the engine's, and pressing Yes agrees to whatever it asks.
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.AnswerQuestionYes, string.Empty, 0, 0, false, StringOf(entry, "text") ?? string.Empty, optional);
            reason = string.Empty;
            return true;
        case HostScriptStepNames.SayStep:
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.Say, string.Empty, 0, 0, false, StringOf(entry, "text") ?? string.Empty, optional);
            reason = string.Empty;
            return true;
        case HostScriptStepNames.ChestStep:
            step = new HostPlayerScriptStep(
                seq,
                stepId,
                HostPlayerScriptStepKind.ChestTake,
                string.Empty,
                0,
                0,
                false,
                $"{StringOf(entry, "targetRef") ?? string.Empty}|{StringOf(entry, "expectedQualifiedItemId") ?? string.Empty}",
                optional);
            reason = string.Empty;
            return true;
        case HostScriptStepNames.SleepStep:
            // No payload: WHICH bed is the engine's own answer (`FarmHouse.GetPlayerBedSpot`), and a step that named a
            // tile would be a second spelling of it - one the fixture would have to keep in step with the save's rooms.
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.Sleep, string.Empty, 0, 0, false, string.Empty, optional);
            reason = string.Empty;
            return true;
        default:
            if (HostPlayerScriptCoopActions.TryParseStep(action, entry, seq, stepId, optional, StringOf, out step, out reason))
                return true;
            if (reason.Length == 0)
                reason = $"step={stepId};action={action}";
            return false;
    }
}

private static string? StringOf(JsonElement entry, string name) =>
    entry.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

/// <summary>
/// A tile coordinate as the harness writes it: a JSON number, only a whole one, and never negative - the engine's
/// map coordinates start at (0,0), so a negative tile is a script error rather than a place to walk to, and the step
/// is refused by the field a reader must fix instead of being walked at. Read through the same field name the
/// snapshot publishes, so a script and an observation spell a tile the same way.
/// </summary>
private static bool TryReadTile(JsonElement entry, string name, out int value)
{
    value = 0;
    return entry.TryGetProperty(name, out JsonElement element)
        && element.ValueKind == JsonValueKind.Number
        && element.TryGetInt32(out value)
        && value >= 0;
}

private static bool BoolOf(JsonElement entry, string name) =>
    entry.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.True;
}

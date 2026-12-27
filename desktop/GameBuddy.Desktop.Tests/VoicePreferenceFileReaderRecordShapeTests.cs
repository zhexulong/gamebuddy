using System.Text.RegularExpressions;

namespace GameBuddy.Desktop.Tests;

/// <summary>
/// The one player preference record is written by the Host
/// (host/src/settings/player-preference-store.ts) and read by this launcher
/// (<see cref="VoicePreferenceFileReader"/>), so the writer's declaration is the
/// authority and the launcher projects the fields it consumes out of the record.
///
/// The property that matters is one-directional: every field the launcher consumes
/// must be a field the writer stores. The other direction - a field the writer adds
/// that the launcher has never heard of - is expected and must stay harmless, which
/// is why this guard no longer demands the two key sets be equal. They were equal
/// once, and the Host then added four fields for other surfaces
/// (<c>gamePromptAddition</c>, <c>appearance</c>, <c>uiLocale</c>,
/// <c>samplingTemperature</c>); the launcher refused every record the Host wrote and
/// Voice stopped starting with nothing said. A field added here alone must fail in
/// this test rather than in a player's voice pipeline, and the failure names it.
/// </summary>
public sealed class VoicePreferenceFileReaderRecordShapeTests
{
    [Fact]
    public void Every_field_the_launcher_consumes_is_a_field_the_host_writer_stores()
    {
        var writerKeys = HostWriterStoredKeys();

        // A key the launcher demands that the writer never writes refuses every record
        // the Host produces; a key the writer stores that the launcher does not consume
        // is ignored, and is not this test's business.
        var consumedButNeverWritten = VoicePreferenceFileReader.ConsumedKeys
            .Except(writerKeys, StringComparer.Ordinal)
            .ToArray();
        Assert.True(
            consumedButNeverWritten.Length == 0,
            $"player_preference_record_shape_drift: the launcher consumes [{string.Join(",", consumedButNeverWritten)}], which "
            + "host/src/settings/player-preference-store.ts never stores");
    }

    /// <summary>
    /// The writer's stored record shape, read from the Host source that enforces
    /// it: <c>validateStored</c> requires exactly these keys on every read and
    /// before every write, so they are the set any written file carries.
    /// </summary>
    private static string[] HostWriterStoredKeys()
    {
        var path = Path.GetFullPath(Path.Combine(
            AppContext.BaseDirectory, "..", "..", "..", "..", "..", "host", "src", "settings", "player-preference-store.ts"));
        Assert.True(File.Exists(path), $"player_preference_writer_source_missing: {path}");
        var source = File.ReadAllText(path);

        // One of the writer's key checks applies to the stored record itself and
        // the rest apply to an incoming update; only the stored record carries a
        // schema version, so that is what identifies it - however it is formatted.
        var keyArrays = KeyArrayConstants(source);
        var storedShapes = ExactKeyCalls(source)
            .Select(arguments => KeyNamesIn(arguments, keyArrays))
            .Where(keys => keys.Contains("schemaVersion", StringComparer.Ordinal))
            .ToArray();
        Assert.True(
            storedShapes.Length == 1,
            $"player_preference_writer_shape_not_found: expected one stored-record key check in {path}, found {storedShapes.Length}");

        // Zero keys is not a passing population: it would make the comparison above
        // agree with itself while proving nothing.
        var keys = storedShapes[0];
        Assert.True(keys.Length > 0, $"player_preference_writer_shape_empty: the stored-record key check in {path} named no keys");
        return keys;
    }

    private static string[] KeyNamesIn(string arguments, IReadOnlyDictionary<string, string[]> keyArrays)
    {
        var keys = KeyLiteral.Matches(arguments).Select(literal => literal.Groups["key"].Value).ToList();
        var identifiers = Identifier.Matches(arguments).Select(match => match.Groups["name"].Value).ToHashSet(StringComparer.Ordinal);
        foreach (var (name, arrayKeys) in keyArrays)
            if (identifiers.Contains(name))
                keys.AddRange(arrayKeys);
        return keys.Distinct(StringComparer.Ordinal).ToArray();
    }

    private static Dictionary<string, string[]> KeyArrayConstants(string source)
    {
        var constants = new Dictionary<string, string[]>(StringComparer.Ordinal);
        foreach (Match match in KeyArrayConstant.Matches(source))
        {
            constants[match.Groups["name"].Value] = KeyLiteral
                .Matches(match.Groups["keys"].Value)
                .Select(literal => literal.Groups["key"].Value)
                .ToArray();
        }
        return constants;
    }

    private static IEnumerable<string> ExactKeyCalls(string source)
    {
        foreach (Match match in ExactKeyCallStart.Matches(source))
        {
            var open = source.IndexOf('(', match.Index);
            var depth = 0;
            for (var index = open; index < source.Length; index++)
            {
                if (source[index] == '(') depth++;
                else if (source[index] == ')')
                {
                    depth--;
                    if (depth != 0) continue;
                    yield return source.Substring(open + 1, index - open - 1);
                    break;
                }
            }
        }
    }

    private static readonly Regex ExactKeyCallStart =
        new(@"!\s*hasExactKeys\s*\(", RegexOptions.CultureInvariant);

    private static readonly Regex KeyArrayConstant =
        new(@"\bconst\s+(?<name>[A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*\[(?<keys>[^\]]*)\]\s*as\s+const\s*;", RegexOptions.CultureInvariant);

    private static readonly Regex Identifier =
        new(@"\b(?<name>[A-Za-z_$][A-Za-z0-9_$]*)\b", RegexOptions.CultureInvariant);

    private static readonly Regex KeyLiteral =
        new("\"(?<key>[A-Za-z][A-Za-z0-9]*)\"", RegexOptions.CultureInvariant);
}

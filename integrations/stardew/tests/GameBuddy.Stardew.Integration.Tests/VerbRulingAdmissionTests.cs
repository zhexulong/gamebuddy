using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

[Collection(HeadlessGameWorld.Collection)]
public sealed class VerbRulingAdmissionTests
{
    private const string VerbSeamsGate = "gates/stardew/check-stardew-verb-seams.mjs";

    private static readonly Regex VerbRulingsAssignment = new(
        @"export\s+const\s+VERB_RULINGS\s*=",
        RegexOptions.Compiled | RegexOptions.CultureInvariant);

    private static readonly Regex ActionProperty = new(
        @"(?<![\w$])action\s*:\s*(?:""(?<dq>(?:\\.|[^""\\])*)""|'(?<sq>(?:\\.|[^'\\])*)')",
        RegexOptions.Compiled | RegexOptions.CultureInvariant);

    private sealed record VerbRuling(string Key, string ActionId);

    private sealed record RulingProbe(string ActionId, string RealPredicate, Func<bool> Admits);

    private static readonly IReadOnlyDictionary<string, RulingProbe> Probes = new Dictionary<string, RulingProbe>(StringComparer.Ordinal)
    {
        ["(O)286"] = new("use_bomb", "BombBlastPolicy.IsBomb(item.QualifiedItemId)", () => AdmitsBomb("(O)286")),
        ["(O)287"] = new("use_bomb", "BombBlastPolicy.IsBomb(item.QualifiedItemId)", () => AdmitsBomb("(O)287")),
        ["(O)288"] = new("use_bomb", "BombBlastPolicy.IsBomb(item.QualifiedItemId)", () => AdmitsBomb("(O)288")),
        ["IsSprinkler"] = new("place_owned_object", "ExecutionManager.IsPlaceableOwnedObject(item)", AdmitsEverySprinklerTier),
        ["IsTapper"] = new(
            "place_owned_object",
            "ExecutionManager.IsPlaceableOwnedObject(item)",
            () => ExecutionManager.IsPlaceableOwnedObject(CreateObject("10", "(BC)10", bigCraftable: true, type: "Crafting", parentSheetIndex: 10))),
        ["IsTextSign"] = new(
            "place_owned_object",
            "ExecutionManager.IsPlaceableOwnedObject(item)",
            () => ExecutionManager.IsPlaceableOwnedObject(CreateObject("TextSign", "(BC)TextSign", bigCraftable: true, type: "Crafting"))),
        ["IsWildTreeSapling"] = new(
            "plant_sapling",
            "StardewValley.Object.isWildTreeSeed(item.ItemId)",
            AdmitsWildTreeSapling),
        ["IsFenceItem"] = new(
            "place_wood_fence",
            "ExecutionManager.IsWoodFenceItem(item)",
            AdmitsWoodFence),
        ["tag:sign_item"] = new(
            "place_owned_object",
            "ExecutionManager.IsPlaceableOwnedObject(item)",
            () => ExecutionManager.IsPlaceableOwnedObject(CreateObject("37", "(BC)37", bigCraftable: true, type: "Crafting", parentSheetIndex: 37))),
        ["category:-19"] = new(
            "fertilize_tile",
            "ExecutionManager.IsFertilizerItem(item)",
            () => InvokeCategoryPredicate("IsFertilizerItem", "368", "(O)368", StardewValley.Object.fertilizerCategory)),
        ["category:-74"] = new(
            "plant_seed",
            "ExecutionManager.IsPlantableSeed(item)",
            () => InvokeCategoryPredicate("IsPlantableSeed", "472", "(O)472", StardewValley.Object.SeedsCategory)),
    };

    [Fact]
    public void EveryActionRulingInVerbRulingsHasARealAdmissionProbe()
    {
        IReadOnlyList<VerbRuling> rulings = ParseVerbRulings(ReadRepositoryFile(VerbSeamsGate));
        int examined = rulings.Count;
        examined.Should().BeGreaterThan(
            0,
            "VERB_RULINGS must contribute at least one action-ruled key to examine; an empty population is not a pass");

        IReadOnlyList<string> defects = RulingCoverageDefects(rulings, Probes);
        defects.Should().BeEmpty(
            $"every action-ruled VERB_RULINGS key must have a probe and every probe must match a current action ruling: {string.Join("; ", defects)}");
    }

    [Fact]
    public void EveryProbedActionRuling_AdmitsItsRepresentativeItemThroughTheRealModPredicate()
    {
        var failures = new List<string>();
        foreach (KeyValuePair<string, RulingProbe> probe in Probes.OrderBy(pair => pair.Key, StringComparer.Ordinal))
        {
            bool admitted;
            try
            {
                admitted = probe.Value.Admits();
            }
            catch (Exception error)
            {
                failures.Add(
                    $"{probe.Key} -> {probe.Value.ActionId}: {probe.Value.RealPredicate} threw {error.GetType().Name}: {error.Message}");
                continue;
            }

            if (!admitted)
                failures.Add($"{probe.Key} -> {probe.Value.ActionId} was refused by {probe.Value.RealPredicate}");
        }

        failures.Should().BeEmpty(
            $"each ruled action must admit its representative item through the real Mod predicate: {string.Join("; ", failures)}");
    }

    [Fact]
    public void PlaceOwnedObject_RejectsGrassStarter_AndRefusesTheOwnedRequestExplicitly()
    {
        StardewValley.Object grassStarter = CreateObject("297", "(O)297", bigCraftable: false, type: "Basic", parentSheetIndex: 297);
        ExecutionManager.IsPlaceableOwnedObject(grassStarter).Should().BeFalse(
            "grass starter lands in terrain features rather than objects, so place_owned_object must not admit it");

        IDictionary<string, StardewValley.GameData.FloorsAndPaths.FloorPathData>? floorPathDataBefore = Game1.floorPathData;
        Game1.floorPathData ??= new Dictionary<string, StardewValley.GameData.FloorsAndPaths.FloorPathData>(StringComparer.Ordinal);
        try
        {
            using ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
            harness.World.StandAt(4, 4);
            harness.World.MakeDiggable(5, 4);
            harness.PutInPackSlot(3, "(O)297", 1);
            ConfigureObject((StardewValley.Object)harness.Actor.Items[3]!, "297", "(O)297", "Basic");
            ExecutionManager manager = harness.Manager("place_owned_object");

            LocalExecutionReceipt rejected = manager.RequestLocalPlaceOwnedObject(
                "req_verb_ruling_grass_starter", 3, 5, 4, "(O)297", "", harness.Deadline());

            rejected.State.Should().Be(ExecutionState.Rejected, rejected.Evidence);
            rejected.ReasonCode.Should().Be("place_owned_object_unsupported_item", rejected.Evidence);
            rejected.Evidence.Should().Contain("slot_item=(O)297");
        }
        finally
        {
            Game1.floorPathData = floorPathDataBefore!;
        }
    }

    [Fact]
    public void UnprobedActionRuling_FailsByName()
    {
        var synthetic = new[] { new VerbRuling("IsFuturePredicate", "future_action_id") };

        IReadOnlyList<string> defects = RulingCoverageDefects(
            synthetic,
            new Dictionary<string, RulingProbe>(StringComparer.Ordinal));

        defects.Should().ContainSingle();
        defects[0].Should().Contain("IsFuturePredicate").And.Contain("future_action_id");
    }

    [Fact]
    public void StaleProbeEntry_FailsByName()
    {
        var synthetic = new[] { new VerbRuling("IsSprinkler", "place_owned_object") };
        var probes = new Dictionary<string, RulingProbe>(StringComparer.Ordinal)
        {
            ["IsSprinkler"] = new("place_owned_object", "test double", () => true),
            ["(O)999"] = new("retired_action", "test double", () => true),
        };

        IReadOnlyList<string> defects = RulingCoverageDefects(synthetic, probes);

        defects.Should().ContainSingle();
        defects[0].Should().Contain("(O)999").And.Contain("retired_action");
    }

    [Fact]
    public void Parser_HandlesIdentifierAndQuotedFutureRulingKeysGenerically()
    {
        string source = string.Join(
            "\n",
            "export const VERB_RULINGS = Object.freeze({",
            "  // comment with { action: \"fake\" }",
            "  IsSprinkler: Object.freeze({ action: \"place_owned_object\" }),",
            "  isSapling: Object.freeze({ action: \"plant_sapling\" }),",
            "  \"tag:torch_item\": Object.freeze({ action: \"use_torch\" }),",
            "  'category:-74': Object.freeze({ action: \"plant_seed\" }),",
            "  \"(O)999\": Object.freeze({ action: \"future_item_action\" }),",
            "  IsOther: Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),",
            "  /* block { action: \"ignored\" } */",
            "  \"(O)1\": Object.freeze({ action: 'single_quoted_action' }),",
            "});");

        IReadOnlyList<VerbRuling> rulings = ParseVerbRulings(source);

        rulings.Select(ruling => (ruling.Key, ruling.ActionId)).Should().Equal(
            ("IsSprinkler", "place_owned_object"),
            ("isSapling", "plant_sapling"),
            ("tag:torch_item", "use_torch"),
            ("category:-74", "plant_seed"),
            ("(O)999", "future_item_action"),
            ("(O)1", "single_quoted_action"));
    }

    private static IReadOnlyList<string> RulingCoverageDefects(
        IReadOnlyList<VerbRuling> actionRulings,
        IReadOnlyDictionary<string, RulingProbe> probes)
    {
        var defects = new List<string>();
        var rulingsByKey = actionRulings.ToDictionary(ruling => ruling.Key, ruling => ruling.ActionId, StringComparer.Ordinal);
        foreach (VerbRuling ruling in actionRulings)
        {
            if (!probes.TryGetValue(ruling.Key, out RulingProbe? probe))
            {
                defects.Add($"verb_ruling_unprobed:{ruling.Key}:{ruling.ActionId}");
                continue;
            }

            if (!string.Equals(probe.ActionId, ruling.ActionId, StringComparison.Ordinal))
            {
                defects.Add(
                    $"verb_ruling_probe_action_mismatch:{ruling.Key}:ruling={ruling.ActionId}:probe={probe.ActionId}");
            }
        }

        foreach (KeyValuePair<string, RulingProbe> probe in probes.OrderBy(pair => pair.Key, StringComparer.Ordinal))
        {
            if (!rulingsByKey.TryGetValue(probe.Key, out string? rulingAction)
                || !string.Equals(rulingAction, probe.Value.ActionId, StringComparison.Ordinal))
            {
                defects.Add($"verb_ruling_probe_stale:{probe.Key}:{probe.Value.ActionId}");
            }
        }

        return defects;
    }

    private static IReadOnlyList<VerbRuling> ParseVerbRulings(string source)
    {
        string body = ExtractVerbRulingsBody(source);
        var rulings = new List<VerbRuling>();
        int index = SkipWhitespaceAndComments(body, 0);
        while (index < body.Length)
        {
            if (body[index] == ',')
            {
                index = SkipWhitespaceAndComments(body, index + 1);
                continue;
            }

            string key = ReadRulingKey(body, index, out index);
            index = SkipWhitespaceAndComments(body, index);
            if (index >= body.Length || body[index] != ':')
                throw new InvalidOperationException($"expected ':' after VERB_RULINGS key '{key}'");
            index = SkipWhitespaceAndComments(body, index + 1);

            string value = ReadRulingValue(body, index, out index);
            string? actionId = ExtractActionProperty(value);
            if (actionId is not null)
                rulings.Add(new VerbRuling(key, actionId));

            if (index < body.Length && body[index] == ',')
                index++;
            index = SkipWhitespaceAndComments(body, index);
        }

        return rulings;
    }

    private static string ReadRulingKey(string body, int index, out int nextIndex)
    {
        if (IsQuote(body[index]))
            return ReadStringLiteral(body, index, out nextIndex);

        int keyStart = index;
        while (index < body.Length && !char.IsWhiteSpace(body[index]) && body[index] != ':' && body[index] != ',' && body[index] != '}')
            index++;
        string key = body[keyStart..index];
        if (key.Length == 0)
            throw new InvalidOperationException($"expected a VERB_RULINGS key at offset {index}");
        nextIndex = index;
        return key;
    }

    private static string ReadRulingValue(string body, int index, out int nextIndex)
    {
        int valueStart = index;
        int nesting = 0;
        while (index < body.Length)
        {
            char current = body[index];
            if (IsQuote(current))
            {
                index = SkipQuoted(body, index);
                continue;
            }

            if (current == '/' && index + 1 < body.Length && (body[index + 1] == '/' || body[index + 1] == '*'))
            {
                index = SkipComment(body, index);
                continue;
            }

            if (current is '{' or '(' or '[')
                nesting++;
            else if (current is '}' or ')' or ']')
                nesting--;
            else if (current == ',' && nesting == 0)
                break;
            index++;
        }

        nextIndex = index;
        return body[valueStart..index];
    }

    private static string ExtractVerbRulingsBody(string source)
    {
        Match match = VerbRulingsAssignment.Match(source);
        if (!match.Success)
            throw new InvalidOperationException("VERB_RULINGS assignment was not found in the verb-seams gate");

        int index = SkipWhitespaceAndComments(source, match.Index + match.Length);
        while (index < source.Length && source[index] != '{')
        {
            if (IsQuote(source[index]))
                index = SkipQuoted(source, index);
            else if (source[index] == '/' && index + 1 < source.Length && (source[index + 1] == '/' || source[index + 1] == '*'))
                index = SkipComment(source, index);
            else
                index++;
        }

        if (index >= source.Length)
            throw new InvalidOperationException("VERB_RULINGS assignment has no object literal");

        int depth = 0;
        int bodyStart = index + 1;
        for (; index < source.Length;)
        {
            char current = source[index];
            if (IsQuote(current))
            {
                index = SkipQuoted(source, index);
                continue;
            }

            if (current == '/' && index + 1 < source.Length && (source[index + 1] == '/' || source[index + 1] == '*'))
            {
                index = SkipComment(source, index);
                continue;
            }

            if (current == '{')
                depth++;
            else if (current == '}')
            {
                depth--;
                if (depth == 0)
                    return source[bodyStart..index];
            }

            index++;
        }

        throw new InvalidOperationException("VERB_RULINGS object literal is not closed");
    }

    private static string? ExtractActionProperty(string value)
    {
        string code = StripCommentsPreservingStrings(value);
        Match match = ActionProperty.Match(code);
        if (!match.Success)
            return null;

        string raw = match.Groups["dq"].Success ? match.Groups["dq"].Value : match.Groups["sq"].Value;
        return UnescapeJsString(raw);
    }

    private static string StripCommentsPreservingStrings(string text)
    {
        var builder = new StringBuilder(text.Length);
        int index = 0;
        while (index < text.Length)
        {
            char current = text[index];
            if (IsQuote(current))
            {
                int end = SkipQuoted(text, index);
                builder.Append(text, index, end - index);
                index = end;
                continue;
            }

            if (current == '/' && index + 1 < text.Length && (text[index + 1] == '/' || text[index + 1] == '*'))
            {
                index = SkipComment(text, index);
                continue;
            }

            builder.Append(current);
            index++;
        }

        return builder.ToString();
    }

    private static string ReadStringLiteral(string text, int index, out int next)
    {
        char quote = text[index];
        index++;
        var builder = new StringBuilder();
        while (index < text.Length)
        {
            char current = text[index++];
            if (current == '\\' && index < text.Length)
            {
                builder.Append('\\');
                builder.Append(text[index++]);
                continue;
            }

            if (current == quote)
            {
                next = index;
                return UnescapeJsString(builder.ToString());
            }

            builder.Append(current);
        }

        throw new InvalidOperationException($"unterminated string literal after offset {index}");
    }

    private static string UnescapeJsString(string raw)
    {
        if (raw.IndexOf('\\') < 0)
            return raw;

        var builder = new StringBuilder(raw.Length);
        for (int index = 0; index < raw.Length; index++)
        {
            char current = raw[index];
            if (current != '\\' || index + 1 >= raw.Length)
            {
                builder.Append(current);
                continue;
            }

            char escaped = raw[++index];
            switch (escaped)
            {
                case 'n': builder.Append('\n'); break;
                case 'r': builder.Append('\r'); break;
                case 't': builder.Append('\t'); break;
                case 'u' when index + 4 < raw.Length
                    && int.TryParse(raw.AsSpan(index + 1, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out int codePoint):
                    builder.Append((char)codePoint);
                    index += 4;
                    break;
                default: builder.Append(escaped); break;
            }
        }

        return builder.ToString();
    }

    private static bool IsQuote(char value) => value is '"' or '\'' or '`';

    private static int SkipQuoted(string text, int index)
    {
        char quote = text[index++];
        while (index < text.Length)
        {
            char current = text[index++];
            if (current == '\\' && index < text.Length)
            {
                index++;
                continue;
            }

            if (current == quote)
                break;
        }

        return index;
    }

    private static int SkipWhitespaceAndComments(string text, int index)
    {
        while (index < text.Length)
        {
            if (char.IsWhiteSpace(text[index]))
            {
                index++;
                continue;
            }

            if (text[index] == '/' && index + 1 < text.Length && (text[index + 1] == '/' || text[index + 1] == '*'))
            {
                index = SkipComment(text, index);
                continue;
            }

            break;
        }

        return index;
    }

    private static int SkipComment(string text, int index)
    {
        if (text[index] == '/' && index + 1 < text.Length && text[index + 1] == '/')
        {
            index += 2;
            while (index < text.Length && text[index] != '\n')
                index++;
            return index;
        }

        if (text[index] == '/' && index + 1 < text.Length && text[index + 1] == '*')
        {
            index += 2;
            while (index + 1 < text.Length && !(text[index] == '*' && text[index + 1] == '/'))
                index++;
            return Math.Min(text.Length, index + 2);
        }

        return index + 1;
    }

    private static bool AdmitsBomb(string qualifiedItemId)
    {
        string itemId = qualifiedItemId == "(O)" ? string.Empty : qualifiedItemId[3..];
        StardewValley.Object bomb = CreateObject(
            itemId,
            qualifiedItemId,
            bigCraftable: false,
            type: "Basic",
            parentSheetIndex: int.Parse(itemId, CultureInfo.InvariantCulture));
        return BombBlastPolicy.IsBomb(bomb.QualifiedItemId);
    }

    private static bool AdmitsEverySprinklerTier()
    {
        foreach (string qualifiedItemId in new[] { "(O)599", "(O)621", "(O)645" })
        {
            string itemId = qualifiedItemId[3..];
            StardewValley.Object sprinkler = CreateObject(
                itemId,
                qualifiedItemId,
                bigCraftable: false,
                type: "Crafting",
                parentSheetIndex: int.Parse(itemId, CultureInfo.InvariantCulture));
            if (!ExecutionManager.IsPlaceableOwnedObject(sprinkler))
                return false;
        }

        return true;
    }

    private static bool AdmitsWildTreeSapling()
    {
        FieldInfo lookup = typeof(StardewValley.TerrainFeatures.Tree).GetField(
            "_WildTreeSeedLookup",
            BindingFlags.NonPublic | BindingFlags.Static)!;
        object? before = lookup.GetValue(null);
        try
        {
            lookup.SetValue(
                null,
                new Dictionary<string, List<string>>(StringComparer.Ordinal)
                {
                    ["309"] = new() { "1" },
                    ["(O)309"] = new() { "1" },
                });
            StardewValley.Object acorn = CreateObject("309", "(O)309", bigCraftable: false, type: "Basic", parentSheetIndex: 309);
            return StardewValley.Object.isWildTreeSeed(acorn.ItemId);
        }
        finally
        {
            lookup.SetValue(null, before);
        }
    }

    private static bool AdmitsWoodFence()
    {
        FieldInfo lookup = typeof(StardewValley.Fence).GetField(
            "_FenceLookup",
            BindingFlags.NonPublic | BindingFlags.Static)!;
        object? before = lookup.GetValue(null);
        try
        {
            lookup.SetValue(
                null,
                new Dictionary<string, StardewValley.GameData.Fences.FenceData>(StringComparer.Ordinal)
                {
                    ["322"] = new StardewValley.GameData.Fences.FenceData(),
                });
            MethodInfo predicate = typeof(ExecutionManager).GetMethod(
                "IsWoodFenceItem",
                BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Public)
                ?? throw new InvalidOperationException(
                    "ExecutionManager.IsWoodFenceItem was not found; the wood-fence admission predicate moved");
            StardewValley.Object fence = CreateObject("322", "(O)322", bigCraftable: false, type: "Basic", parentSheetIndex: 322);
            return (bool)predicate.Invoke(null, new object[] { fence })!;
        }
        finally
        {
            lookup.SetValue(null, before);
        }
    }

    private static bool InvokeCategoryPredicate(string methodName, string itemId, string qualifiedItemId, int category)
    {
        MethodInfo predicate = typeof(ExecutionManager).GetMethod(
            methodName,
            BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Public)
            ?? throw new InvalidOperationException(
                $"ExecutionManager.{methodName} was not found; the admission predicate moved");
        StardewValley.Object item = CreateObject(itemId, qualifiedItemId, bigCraftable: false, type: "Basic", parentSheetIndex: int.Parse(itemId, CultureInfo.InvariantCulture));
        item.Category = category;
        return (bool)predicate.Invoke(null, new object[] { item })!;
    }

    private static StardewValley.Object CreateObject(
        string itemId,
        string qualifiedItemId,
        bool bigCraftable,
        string type,
        int? parentSheetIndex = null)
    {
        var item = new StardewValley.Object();
        item.bigCraftable.Value = bigCraftable;
        item.ItemId = itemId;
        item.Type = type;
        if (parentSheetIndex is int index)
            item.ParentSheetIndex = index;
        SetQualifiedItemId(item, qualifiedItemId);
        return item;
    }

    private static void ConfigureObject(StardewValley.Object item, string itemId, string qualifiedItemId, string type)
    {
        item.ItemId = itemId;
        item.Type = type;
        item.ParentSheetIndex = int.Parse(itemId, CultureInfo.InvariantCulture);
        item.bigCraftable.Value = false;
        SetQualifiedItemId(item, qualifiedItemId);
    }

    private static void SetQualifiedItemId(Item item, string qualifiedItemId) =>
        typeof(Item).GetField("_qualifiedItemId", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
            .SetValue(item, qualifiedItemId);

    private static string ReadRepositoryFile(string relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++, directory = directory.Parent)
            {
                string candidate = Path.Combine(directory.FullName, relative);
                if (File.Exists(candidate))
                    return File.ReadAllText(candidate);
            }
        }

        throw new FileNotFoundException($"repository path not found: {relative}");
    }
}

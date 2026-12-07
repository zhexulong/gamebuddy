using ArchUnitNET.Domain;
using ArchUnitNET.Loader;
using FluentAssertions;
using GameBuddy.Stardew;
using Newtonsoft.Json.Linq;
using StardewModdingAPI;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The compiled assembly's own architecture, asserted from IL rather than from source text.
///
/// <para>
/// WHY IL. Three of this integration's boundaries were previously held by reading `.cs` files with regexes, and each
/// reading had the same hole: a call written across two lines, through an alias, or from a partial file the reader did
/// not open was invisible. `ArchUnitNET` loads the assembly the compiler produced, so the dependency it reports is the
/// one the runtime will execute.
/// </para>
///
/// <para>
/// THE THREE RULES:
/// </para>
/// <list type="number">
///   <item>The CORE assembly is a pure domain: it depends on no SMAPI, Stardew Valley or XNA type. A state machine that
///         needs `Game1` is not a state machine, and the moment one reaches for it the game thread and the clock become
///         untestable together.</item>
///   <item>The CONFIG DOCUMENT (`ModConfig`) is bound in one place: only `ModEntry` and its partials may depend on the
///         type at all. SMAPI's reader is `Helper.ReadConfig&lt;T&gt;` - called, never declared in this tree - so a second
///         reader cannot be seen as a declaration; what CAN be seen is the document type being held somewhere else, and
///         that is the shape a second reading authority has to take.</item>
///   <item>`ModConfig`'s classified fields keep their KINDS: a summary field the contract calls `player_setting` is a
///         primitive or a string collection (never a nested object a browser payload could only half fill), and a field
///         the contract calls `fixture_only` is an object or collection that can say "off" - a bare value type cannot.
///         The rows are read from `contracts/config-field-classifications.v1.json`, so the table is the authority and
///         this file never restates it.</item>
/// </list>
///
/// <para>
/// source-invariant: ArchUnitNET reports the dependencies of the assemblies the compiler emitted; the classification
/// rows are the JSON table the config gate also reads.
/// </para>
/// <para>
/// source-expiry: when the compiler can express "this assembly references no game type" and "this reader has one
/// caller", i.e. when these become language or project-level constraints instead of an IL inspection.
/// </para>
/// </summary>
public sealed class IntegrationArchitectureTests
{
    private static readonly System.Reflection.Assembly ModAssembly = typeof(ModEntry).Assembly;
    private static readonly System.Reflection.Assembly CoreAssembly = typeof(GameBuddy.Stardew.Core.Protocol.WireJson).Assembly;
    private static readonly System.Reflection.Assembly SmapiAssembly = typeof(IModHelper).Assembly;

    private static readonly Architecture Architecture = new ArchUnitNET.Loader.ArchLoader()
        .LoadAssemblies(ModAssembly, CoreAssembly, SmapiAssembly, typeof(StardewValley.Game1).Assembly)
        .Build();

    /// <summary>One type and the assemblies it depends on, which is all the boundary rules need.</summary>
    internal sealed record TypeDependencyFact(string TypeName, IReadOnlyList<string> DependencyAssemblies);

    /// <summary>
    /// The types that cross a boundary nobody is allowed to cross, named so the failure says which one and where.
    ///
    /// Pure over the facts on purpose: the same function judges the loaded assembly and the fabricated violation that
    /// proves it can fail, so the negative proof exercises the real rule rather than a second implementation of it.
    /// </summary>
    internal static IReadOnlyList<string> CrossBoundaryOffenders(
        IEnumerable<TypeDependencyFact> types,
        IReadOnlySet<string> forbiddenAssemblies,
        Func<string, bool> isAllowed)
    {
        return types
            .Where((type) => !isAllowed(type.TypeName))
            .SelectMany((type) => type.DependencyAssemblies
                .Where((assembly) => forbiddenAssemblies.Contains(assembly))
                .Select((assembly) => $"{type.TypeName} -> {assembly}"))
            .OrderBy((entry) => entry, StringComparer.Ordinal)
            .ToList();
    }

    private static IReadOnlyList<TypeDependencyFact> FactsOf(IEnumerable<IType> types)
    {
        return types
            .Select((type) => new TypeDependencyFact(
                type.FullName,
                type.Dependencies
                    .Select((dependency) => dependency.Target.Assembly?.Name)
                    .Where((name) => name is not null)
                    .Select((name) => name!)
                    .Distinct(StringComparer.Ordinal)
                    .ToList()))
            .ToList();
    }

    [Fact]
    public void TheCoreAssemblyDependsOnNoGameOrSmapiType()
    {
        IReadOnlySet<string> forbidden = new HashSet<string>(StringComparer.Ordinal)
        {
            SmapiAssembly.GetName().Name!,
            typeof(StardewValley.Game1).Assembly.GetName().Name!,
            typeof(Microsoft.Xna.Framework.Vector2).Assembly.GetName().Name!,
        };
        // The assembly's OWN types: the compiler embeds a couple of attribute types into every assembly
        // (`RefSafetyRulesAttribute`, `EmbeddedAttribute`), and those mention whatever the compiler decided to mention.
        IReadOnlyList<string> offenders = CrossBoundaryOffenders(
            FactsOf(
                Architecture.Types.Where((type) =>
                    type.FullName.StartsWith("GameBuddy.Stardew.Core", StringComparison.Ordinal))),
            forbidden,
            (_) => false);

        offenders.Should().BeEmpty(
            "the Core assembly is the pure domain: a state machine that reads Game1 or SMAPI stops being testable "
                + "without a game, and the crossing is invisible in the file it is written in");
    }

    [Fact]
    public void TheArchitectureRuleNamesAFabricatedCrossing()
    {
        // The negative proof: the rule as written, over one type that crosses and one that does not.
        IReadOnlySet<string> forbidden = new HashSet<string>(StringComparer.Ordinal) { "StardewValley" };
        IReadOnlyList<TypeDependencyFact> facts = new[]
        {
            new TypeDependencyFact("GameBuddy.Stardew.Core.ClearingPlanner", new[] { "GameBuddy.Stardew.Core" }),
            new TypeDependencyFact("GameBuddy.Stardew.Core.LeakyPlanner", new[] { "StardewValley", "System.Runtime" }),
        };

        IReadOnlyList<string> offenders = CrossBoundaryOffenders(facts, forbidden, (_) => false);

        offenders.Should().Equal("GameBuddy.Stardew.Core.LeakyPlanner -> StardewValley");
    }

    [Fact]
    public void TheConfigReaderIsReachedOnlyFromModEntry()
    {
        // The CONFIG DOCUMENT, from the type dependency graph: who depends on `ModConfig` at all. SMAPI's reader is
        // `Helper.Data.ReadJsonFile<T>` / `Helper.ReadConfig<T>` - called, never declared in this tree - so the shape IL
        // can answer is the one that matters anyway: the document type is bound in ONE place, and a state machine that
        // wants the player's config has to hold it, which is what this names.
        string configType = typeof(ModConfig).FullName!;
        List<string> dependents = Architecture.Types
            .Where((type) => type.FullName != configType)
            .Where((type) => type.Dependencies.Any((dependency) => dependency.Target.FullName == configType))
            .Select((type) => type.FullName)
            .Distinct(StringComparer.Ordinal)
            .OrderBy((name) => name, StringComparer.Ordinal)
            .ToList();
        dependents.Should().NotBeEmpty("the reading must find the document's own holder, or it holds nothing");

        List<string> offenders = dependents
            .Where((name) => !name.StartsWith("GameBuddy.Stardew.ModEntry", StringComparison.Ordinal))
            .ToList();

        offenders.Should().BeEmpty(
            "the config document has one reader, reached once at Entry: a second reader inside a state machine decides "
                + "the same file at whatever moment that code runs, which is the two-authorities shape this tree forbids");
    }

    [Fact]
    public void ClassifiedModConfigFieldsKeepTheirKinds()
    {
        JObject contract = JObject.Parse(File.ReadAllText(
            TestRepositoryPaths.Resolve("contracts", "config-field-classifications.v1.json")));
        List<JToken> rows = contract["fields"]!.Where((row) => (string?)row["source"] == "modConfig").ToList();
        rows.Should().NotBeEmpty("the classification table is the authority for these fields");

        List<string> violations = new();
        foreach (JToken row in rows)
        {
            string name = (string)row["name"]!;
            string kind = (string)row["class"]!;
            System.Reflection.PropertyInfo? property = typeof(ModConfig).GetProperty(name);
            property.Should().NotBeNull($"{name} is classified, so it must exist on ModConfig");
            System.Type type = property!.PropertyType;

            if (kind == "player_setting" && !IsScalarOrStringCollection(type))
                violations.Add($"{name} ({kind}) is {type.Name}: a player answer must be a scalar or a string list");
            if (kind == "fixture_only" && type.IsValueType)
                violations.Add($"{name} ({kind}) is {type.Name}: a value type cannot say \"off\"");
        }

        violations.Should().BeEmpty();
    }

    private static bool IsScalarOrStringCollection(System.Type type)
    {
        if (type.IsPrimitive || type == typeof(string)) return true;
        return type.IsGenericType
            && type.GetGenericTypeDefinition() == typeof(List<>)
            && type.GetGenericArguments()[0] == typeof(string);
    }
}

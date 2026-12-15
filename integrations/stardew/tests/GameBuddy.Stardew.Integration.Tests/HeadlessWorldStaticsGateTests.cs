using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.Serialization;
using FluentAssertions;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE GATE FOR ONE DEFECT FAMILY: a world fixture that writes a process-wide static and does not put it back.
///
/// <para>
/// Serialising the classes (<see cref="HeadlessGameWorld.Collection"/>) makes a stale static fail LATER rather than
/// concurrently, and xunit promises no order, so "later" is a different class in every run - which is why the same
/// build produced 0, 1, 6, 8 and 9 failures on consecutive runs of 2026-11-10 with no source change between them. The
/// population is DERIVED, not listed: every nested <see cref="IDisposable"/> type in this assembly that exposes a
/// parameterless static <c>Create()</c> is a world fixture, so a fixture written tomorrow is covered by being written.
/// </para>
///
/// <para>
/// Two properties, because a fixture can leak in two ways and the second one is what the first one hides:
/// </para>
///
/// <list type="number">
/// <item>the statics it found are the statics it leaves (<see cref="HeadlessGameWorld.GameStatics"/> and
/// <see cref="HeadlessGameWorld.GameInstanceFields"/>) - the shape that broke was a snapshot taken AFTER the world was
/// built, so the fixture's own <c>Game1</c> and <c>netWorldState</c> were recorded as the values to restore;</item>
/// <item>a <c>Game1</c> instance it did NOT create keeps its own location book - because the fixture that finds a
/// leftover <c>Game1</c> and registers its location on it poisons the name for every later fixture, and the symptom
/// lands three classes away: a farmer whose <c>currentLocation</c> resolves into somebody else's farm.</item>
/// </list>
///
/// <para>
/// The failure message names the fixture and the static, because "expected true, got false" costs the next reader an
/// afternoon. Fixtures whose <c>Create()</c> takes arguments are printed as NOT COVERED rather than skipped quietly.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class HeadlessWorldStaticsGateTests
{
    private static readonly OpCode[] SingleByteOpCodes = BuildOpCodeTable(twoByte: false);
    private static readonly OpCode[] TwoByteOpCodes = BuildOpCodeTable(twoByte: true);

    /// <summary>
    /// A fixture that builds a world and disposes it must leave every declared static as it found it.
    /// </summary>
    [Fact]
    public void EveryWorldFixtureLeavesTheProcessStaticsAsItFoundThem()
    {
        IReadOnlyList<Type> fixtures = Fixtures(out IReadOnlyList<string> uncovered);
        fixtures.Should().NotBeEmpty(
            "a gate whose population is empty agrees with itself; the fixture types it derives from are the population");

        Dictionary<string, object?> before = HeadlessGameWorld.CaptureStatics();
        Dictionary<string, GameLocation>? lookupBefore = (before["_locationLookup"] as Dictionary<string, GameLocation>) is { } lookup
            ? new Dictionary<string, GameLocation>(lookup, StringComparer.OrdinalIgnoreCase)
            : null;
        var failures = new List<string>();
        try
        {
            foreach (Type fixture in fixtures)
            {
                MethodInfo create = Factory(fixture)!;
                IDisposable? world = null;
                try
                {
                    world = (IDisposable)create.Invoke(null, null)!;
                }
                catch (Exception error)
                {
                    failures.Add($"{fixture.Name}.Create threw {Innermost(error).GetType().Name}: {Innermost(error).Message}");
                    HeadlessGameWorld.RestoreStatics(before);
                    continue;
                }

                world.Dispose();
                foreach (KeyValuePair<string, object?> entry in before)
                {
                    object? now = HeadlessGameWorld.Static(entry.Key).Get();
                    if (!Equals(now, entry.Value))
                    {
                        failures.Add(
                            $"{fixture.Name} left Game1.{entry.Key} as `{Describe(now)}` after disposing, "
                            + $"but found `{Describe(entry.Value)}`");
                    }
                    else if (entry.Key == "_locationLookup" && LocationLookupDrift(lookupBefore, now) is { } drift)
                    {
                        failures.Add($"{fixture.Name} {drift}");
                    }
                }

                HeadlessGameWorld.RestoreStatics(before);
            }
        }
        finally
        {
            HeadlessGameWorld.RestoreStatics(before);
        }

        string.Join(Environment.NewLine, failures).Should().BeEmpty(
            $"every world fixture must restore the statics it writes (population {fixtures.Count} fixtures; "
            + $"not covered: {string.Join(", ", uncovered)})");
    }

    /// <summary>
    /// The half a reference check cannot see: a fixture that caches a location into the dictionary it FOUND leaves the
    /// same reference behind, so <c>Equals</c> passes while every later <c>getLocationFromName</c> answers from the stale
    /// entry. Compared here by key and location identity against the contents captured before any fixture ran.
    /// </summary>
    internal static string? LocationLookupDrift(
        IReadOnlyDictionary<string, GameLocation>? expected,
        object? actual)
    {
        if (expected is null)
            return actual is null ? null : $"left Game1._locationLookup as `{Describe(actual)}` instead of <null>";
        if (actual is not Dictionary<string, GameLocation> lookup)
            return $"left Game1._locationLookup as `{Describe(actual)}` instead of the dictionary it found";

        var changes = new List<string>();
        foreach (KeyValuePair<string, GameLocation> entry in expected)
        {
            if (!lookup.TryGetValue(entry.Key, out GameLocation? value))
                changes.Add($"removed `{entry.Key}` (`{entry.Value?.Name ?? "<null>"}`)");
            else if (!ReferenceEquals(value, entry.Value))
                changes.Add($"replaced `{entry.Key}` with `{value?.Name ?? "<null>"}` (`{entry.Value?.Name ?? "<null>"}`)");
        }

        foreach (string added in lookup.Keys.Where(key => !expected.ContainsKey(key)))
            changes.Add($"added `{added}` (`{lookup[added]?.Name ?? "<null>"}`)");

        return changes.Count == 0
            ? null
            : $"left Game1._locationLookup contents changed after disposing: {string.Join("; ", changes)}";
    }

    /// <summary>
    /// The content comparison is red on the shape it exists to catch: the same dictionary reference, with one entry
    /// replaced and one added, is exactly what a fixture that caches into the lookup it found leaves behind.
    /// </summary>
    [Fact]
    public void TheLookupCheckNamesTheEntryAFixtureCachedInTheDictionaryItFound()
    {
        var found = new Dictionary<string, GameLocation>(StringComparer.OrdinalIgnoreCase)
        {
            ["Farm"] = NewLocation("Farm"),
        };
        var expected = new Dictionary<string, GameLocation>(found, StringComparer.OrdinalIgnoreCase);
        found["Farm"] = NewLocation("StaleFarm");
        found["ProbeFarm"] = NewLocation("ProbeFarm");

        string? drift = HeadlessWorldStaticsGateTests.LocationLookupDrift(expected, found);

        drift.Should().NotBeNull();
        drift.Should().Contain("replaced `Farm` with `StaleFarm`");
        drift.Should().Contain("added `ProbeFarm`");
    }

    /// <summary>
    /// A fixture that finds a <c>Game1</c> already installed must not write that instance's location book: the book is
    /// what <c>getLocationFromName</c> answers from, so a registered location outlives the fixture that built it.
    /// </summary>
    [Fact]
    public void EveryWorldFixtureLeavesAGame1ItDidNotCreateAlone()
    {
        IReadOnlyList<Type> fixtures = Fixtures(out IReadOnlyList<string> uncovered);
        fixtures.Should().NotBeEmpty();

        Dictionary<string, object?> before = HeadlessGameWorld.CaptureStatics();
        var failures = new List<string>();
        try
        {
            foreach (Type fixture in fixtures)
            {
                GameLocation sentinelLocation = NewLocation("SentinelFarm");
                var book = new List<GameLocation> { sentinelLocation };
                var sentinelGame = (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
                HeadlessGameWorld.InstanceField("instanceGameLocation").SetValue(sentinelGame, sentinelLocation);
                HeadlessGameWorld.InstanceField("_locations").SetValue(sentinelGame, book);
                Game1.game1 = sentinelGame;

                IDisposable? world = null;
                try
                {
                    world = (IDisposable)Factory(fixture)!.Invoke(null, null)!;
                }
                catch (Exception error)
                {
                    failures.Add($"{fixture.Name}.Create threw {Innermost(error).GetType().Name}: {Innermost(error).Message}");
                    HeadlessGameWorld.RestoreStatics(before);
                    continue;
                }

                world.Dispose();

                if (!ReferenceEquals(Game1.game1, sentinelGame))
                {
                    failures.Add(
                        $"{fixture.Name} left Game1.game1 as `{Describe(Game1.game1)}` instead of the instance it found");
                }
                else
                {
                    if (!ReferenceEquals(HeadlessGameWorld.InstanceField("_locations").GetValue(sentinelGame), book))
                        failures.Add($"{fixture.Name} replaced the location book of a Game1 it did not create");
                    else if (book.Count != 1 || !ReferenceEquals(book[0], sentinelLocation))
                    {
                        failures.Add(
                            $"{fixture.Name} registered `{string.Join("|", book.Select(entry => entry?.Name ?? "<null>"))}` "
                            + "in the location book of a Game1 it did not create");
                    }

                    if (!ReferenceEquals(HeadlessGameWorld.InstanceField("instanceGameLocation").GetValue(sentinelGame), sentinelLocation))
                    {
                        failures.Add(
                            $"{fixture.Name} left Game1.currentLocation as `{Describe(HeadlessGameWorld.InstanceField("instanceGameLocation").GetValue(sentinelGame))}` "
                            + "on a Game1 it did not create");
                    }
                }

                HeadlessGameWorld.RestoreStatics(before);
            }
        }
        finally
        {
            HeadlessGameWorld.RestoreStatics(before);
        }

        string.Join(Environment.NewLine, failures).Should().BeEmpty(
            $"a fixture may only write the location book of the Game1 it built itself (population {fixtures.Count}; "
            + $"not covered: {string.Join(", ", uncovered)})");
    }

    /// <summary>
    /// Every test class whose compiled methods construct or invoke a headless <see cref="Game1"/> world fixture must carry
    /// <c>[Collection(HeadlessGameWorld.Collection)]</c> so xUnit cannot run it concurrently against other tests that
    /// read or write process-wide <c>Game1</c> statics.
    /// </summary>
    [Fact]
    public void EveryTestClassThatBuildsAHeadlessWorldRunsInTheHeadlessWorldCollection()
    {
        HashSet<Type> worldTypes = WorldFixtureTypes();
        worldTypes.Should().NotBeEmpty("the world-fixture population must be non-empty before checking callers");

        List<Type> testClasses = typeof(HeadlessGameWorld).Assembly.GetTypes()
            .Where(type => type.IsClass && !type.IsAbstract && !type.IsNested && HasXunitTestMethod(type))
            .OrderBy(type => type.Name, StringComparer.Ordinal)
            .ToList();
        testClasses.Should().NotBeEmpty();

        var uncollected = new List<string>();
        foreach (Type testClass in testClasses)
        {
            if (CarriesHeadlessCollection(testClass)) continue;
            string? site = FirstWorldReference(testClass, worldTypes);
            if (site is not null) uncollected.Add($"{testClass.Name} ({site})");
        }

        string.Join(Environment.NewLine, uncollected).Should().BeEmpty(
            $"every test class touching a headless world must belong to [Collection(HeadlessGameWorld.Collection)] "
            + $"(examined {testClasses.Count} test classes across {worldTypes.Count} world fixture types)");
    }

    /// <summary>
    /// The reachability the gate rests on, falsified with types this test owns.
    ///
    /// <para>
    /// `Client` never names the world type. It calls `Helper.Build`, and the world reference lives inside the helper - the
    /// shape the first version of this gate could not see: a test class that shares process-wide `Game1` statics with every
    /// other test while its own IL mentions no fixture. A fixture that deliberately built a world this way cannot live in the
    /// real assembly (the gate above would be permanently red), so the walk is driven directly.
    /// </para>
    /// </summary>
    [Fact]
    public void AWorldBuiltOneCallAwayIsStillThisClasssWorld()
    {
        HashSet<Type> worldTypes = new HashSet<Type> { typeof(IndirectWorldFixture) };

        // The class's OWN methods reference no world type: the old rule answered null here.
        typeof(IndirectClient)
            .GetMethod(nameof(IndirectClient.Run), BindingFlags.Public | BindingFlags.Static)!
            .GetMethodBody()!
            .GetILAsByteArray()
            .Should()
            .NotBeEmpty();
        IndirectWorldFixture.Created.Should().Be(0, "naming a world type must not build one");

        HeadlessWorldStaticsGateTests.WorldReferencePath(new[] { typeof(IndirectClient) }, worldTypes)
            .Should()
            .NotBeNull("the world is built inside the helper this class calls");
        IndirectWorldFixture.Created.Should().Be(0, "the analysis reads IL; it never runs the fixture");

        HeadlessWorldStaticsGateTests.WorldReferencePath(new[] { typeof(IndirectUnrelated) }, worldTypes)
            .Should()
            .BeNull("a class that reaches no world is not this gate's business");
    }

    /// <summary>A world-shaped disposable fixture, counted so the analysis can be shown to never construct it.</summary>
    private sealed class IndirectWorldFixture : IDisposable
    {
        internal static int Created;

        internal IndirectWorldFixture() => Created += 1;

        public void Dispose() { }
    }

    /// <summary>The helper the client calls: this is where the world reference lives.</summary>
    private static class IndirectHelper
    {
        public static object Build() => new IndirectWorldFixture();
    }

    /// <summary>A test-shaped class whose only world connection is the helper it calls.</summary>
    private static class IndirectClient
    {
        public static object Run() => IndirectHelper.Build();
    }

    private static class IndirectUnrelated
    {
        public static int Run() => 1;
    }

    private static HashSet<Type> WorldFixtureTypes()
    {
        var result = new HashSet<Type> { typeof(HeadlessGameWorld) };
        bool changed;
        do
        {
            changed = false;
            foreach (Type type in typeof(HeadlessGameWorld).Assembly.GetTypes())
            {
                if (!type.IsClass || type.IsAbstract || !typeof(IDisposable).IsAssignableFrom(type)) continue;
                if (result.Contains(type)) continue;
                if (ReferencesEngineOrWorldStatics(type, result))
                {
                    result.Add(type);
                    changed = true;
                }
            }
        }
        while (changed);

        return result;
    }

    private static bool ReferencesEngineOrWorldStatics(Type type, HashSet<Type> knownWorldTypes)
    {
        foreach (MethodBase method in OwnMethodsAndConstructors(type))
        {
            foreach (MemberInfo member in ReferencedMembers(method))
            {
                Type? declaring = member.DeclaringType;
                if (declaring is null) continue;
                if (declaring == typeof(Game1)
                    && (member is FieldInfo field && field.IsStatic || member is PropertyInfo prop && prop.GetMethod?.IsStatic == true))
                {
                    return true;
                }

                if (knownWorldTypes.Contains(declaring)) return true;
            }
        }

        return false;
    }

    /// <summary>
    /// The path from a test class to a headless-world fixture, or <see langword="null"/> when it cannot reach one.
    ///
    /// <para>
    /// ONE CALL AWAY IS STILL A WORLD. The first version checked the class's own methods for a member of a world type, which
    /// misses the shape that actually breaks: `class X { void Test() => Helper.BuildAndRead(); }`, where the fixture is built
    /// inside `Helper`. That class shares process-wide `Game1` statics with every other test and was invisible to the gate.
    /// So a called method's declaring type IN THIS ASSEMBLY is followed too, transitively - the question is not "does the
    /// class name a world", it is "can the class reach one". Field references are not followed: a field's static
    /// constructor is not this class's call.
    /// </para>
    /// </summary>
    private static string? FirstWorldReference(Type testClass, HashSet<Type> worldTypes)
    {
        if (worldTypes.Contains(testClass)) return testClass.Name;
        return WorldReferencePath(new[] { testClass }, worldTypes);
    }

    /// <summary>
    /// The first path from any of <paramref name="roots"/> to a world type, over own methods, nested types and CALLED
    /// methods of this assembly - or <see langword="null"/> when there is none.
    ///
    /// <para>
    /// Exposed so the reachability itself can be falsified with types the test owns: the gate's own population is the real
    /// assembly, and a fixture that deliberately builds a world without the collection would make the suite permanently red.
    /// </para>
    /// </summary>
    internal static string? WorldReferencePath(IEnumerable<Type> roots, HashSet<Type> worldTypes)
    {
        var queue = new Queue<Type>();
        var visited = new HashSet<Type>();
        var rootSet = new HashSet<Type>(roots);
        foreach (Type root in rootSet) queue.Enqueue(root);
        while (queue.Count > 0)
        {
            Type current = queue.Dequeue();
            if (!visited.Add(current)) continue;
            foreach (Type nested in current.GetNestedTypes(BindingFlags.Public | BindingFlags.NonPublic))
                queue.Enqueue(nested);

            if (worldTypes.Contains(current) && !rootSet.Contains(current))
                return current.Name;

            foreach (MethodBase method in OwnMethodsAndConstructors(current))
            {
                foreach (MemberInfo member in ReferencedMembers(method))
                {
                    Type? declaring = member.DeclaringType;
                    if (declaring is null) continue;
                    if (worldTypes.Contains(declaring))
                        return $"{method.Name} -> {declaring.Name}.{member.Name}";
                    // A called helper in this assembly is walked: the fixture may be built inside it.
                    if (member is MethodBase && declaring.Assembly == typeof(HeadlessGameWorld).Assembly)
                        queue.Enqueue(declaring);
                }
            }
        }

        return null;
    }

    private static bool CarriesHeadlessCollection(Type testClass) =>
        testClass.CustomAttributes.Any(attr =>
            attr.AttributeType == typeof(CollectionAttribute)
            && attr.ConstructorArguments.Count == 1
            && attr.ConstructorArguments[0].Value is string name
            && string.Equals(name, HeadlessGameWorld.Collection, StringComparison.Ordinal));

    private static bool HasXunitTestMethod(Type type) =>
        type.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static)
            .Any(method => method.CustomAttributes.Any(attr =>
                attr.AttributeType == typeof(FactAttribute) || attr.AttributeType == typeof(TheoryAttribute)));

    private static IEnumerable<MethodBase> OwnMethodsAndConstructors(Type type)
    {
        const BindingFlags Flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly;
        foreach (ConstructorInfo ctor in type.GetConstructors(Flags)) yield return ctor;
        foreach (MethodInfo method in type.GetMethods(Flags)) yield return method;
    }

    private static IEnumerable<MemberInfo> ReferencedMembers(MethodBase method)
    {
        MethodBody? body = method.GetMethodBody();
        if (body is null) yield break;
        byte[] il = body.GetILAsByteArray()!;
        Module module = method.Module;
        Type[] typeArgs = method.DeclaringType?.IsGenericType == true ? method.DeclaringType.GetGenericArguments() : Type.EmptyTypes;
        Type[] methodArgs = method is MethodInfo { IsGenericMethod: true } ? method.GetGenericArguments() : Type.EmptyTypes;

        int i = 0;
        while (i < il.Length)
        {
            byte code = il[i++];
            OpCode op = code == 0xFE && i < il.Length ? TwoByteOpCodes[il[i++]] : SingleByteOpCodes[code];
            MemberInfo? target = TryReadTokenMember(op, module, il, i, typeArgs, methodArgs);
            if (target is not null) yield return target;
            i += OperandByteLength(op, il, i);
        }
    }

    private static MemberInfo? TryReadTokenMember(OpCode op, Module module, byte[] il, int offset, Type[] typeArgs, Type[] methodArgs)
    {
        if (offset + 4 > il.Length) return null;
        int token = BitConverter.ToInt32(il, offset);
        return op.OperandType switch
        {
            OperandType.InlineMethod => TryResolveMethod(module, token, typeArgs, methodArgs),
            OperandType.InlineField => TryResolveField(module, token, typeArgs, methodArgs),
            _ => null,
        };
    }

    private static int OperandByteLength(OpCode op, byte[] il, int offset) => op.OperandType switch
    {
        OperandType.InlineNone => 0,
        OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar => 1,
        OperandType.InlineVar => 2,
        OperandType.InlineI8 or OperandType.InlineR => 8,
        OperandType.InlineSwitch => offset + 4 <= il.Length ? 4 + BitConverter.ToInt32(il, offset) * 4 : 0,
        _ => 4,
    };

    private static OpCode[] BuildOpCodeTable(bool twoByte)
    {
        var table = new OpCode[256];
        foreach (FieldInfo field in typeof(OpCodes).GetFields(BindingFlags.Public | BindingFlags.Static))
        {
            if (field.GetValue(null) is not OpCode op) continue;
            ushort value = unchecked((ushort)op.Value);
            if (twoByte && (value >> 8) == 0xFE) table[value & 0xFF] = op;
            else if (!twoByte && (value >> 8) == 0) table[value] = op;
        }
        return table;
    }

    private static MemberInfo? TryResolveMethod(Module module, int token, Type[] typeArgs, Type[] methodArgs)
    {
        try { return module.ResolveMethod(token, typeArgs, methodArgs); }
        catch { return null; }
    }

    private static MemberInfo? TryResolveField(Module module, int token, Type[] typeArgs, Type[] methodArgs)
    {
        try { return module.ResolveField(token, typeArgs, methodArgs); }
        catch { return null; }
    }

    /// <summary>
    /// Every nested disposable fixture type in this assembly, and - named rather than silently dropped - the ones whose
    /// factory needs arguments, which this gate therefore cannot construct.
    /// </summary>
    private static IReadOnlyList<Type> Fixtures(out IReadOnlyList<string> uncovered)
    {
        var covered = new List<Type>();
        var skipped = new List<string>();
        foreach (Type type in typeof(HeadlessGameWorld).Assembly.GetTypes())
        {
            if (!type.IsNested || !type.IsClass || !typeof(IDisposable).IsAssignableFrom(type)) continue;
            if (type.IsDefined(typeof(System.Runtime.CompilerServices.CompilerGeneratedAttribute), inherit: false)) continue;
            if (type.IsAbstract) continue;
            if (Factory(type) is not null) covered.Add(type);
            else skipped.Add($"{type.DeclaringType?.Name}.{type.Name}");
        }

        uncovered = skipped.OrderBy(name => name, StringComparer.Ordinal).ToArray();
        return covered.OrderBy(type => type.FullName, StringComparer.Ordinal).ToArray();
    }

    /// <summary>The fixture's parameterless static factory, or null when it needs arguments to build a world.</summary>
    private static MethodInfo? Factory(Type type) =>
        type.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)
            .FirstOrDefault(method => method.Name == "Create"
                && method.GetParameters().Length == 0
                && type.IsAssignableFrom(method.ReturnType));

    private static GameLocation NewLocation(string name)
    {
        var location = new GameLocation();
        typeof(GameLocation)
            .GetField("name", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(location, new Netcode.NetString(name));
        return location;
    }

    private static string Describe(object? value) => value switch
    {
        null => "<null>",
        GameLocation location => $"GameLocation:{location.Name}",
        Game1 => "Game1",
        _ => value.GetType().Name,
    };

    private static Exception Innermost(Exception error) =>
        error is TargetInvocationException { InnerException: { } inner } ? Innermost(inner) : error;
}

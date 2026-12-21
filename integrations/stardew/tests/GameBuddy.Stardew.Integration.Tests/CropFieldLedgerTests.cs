using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.BellsAndWhistles;
using StardewValley.TerrainFeatures;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// WHAT THE NIGHT TOOK FROM THE FIELD, in the field's own numbers.
///
/// <para>
/// MEASURED `59547c67`: day one reported `sown 60 · tilled 60 · tillable 60 · refusedReceipts []`, `plant_seed` answered
/// sixty times with no refusal, and twenty-three of those sixty tiles carried no crop in the farm's own snapshot. Nothing
/// in the Mod reported a crop that went missing, so the day verdict could only repeat the receipt count - "she planted
/// sixty" - over a field that held thirty-seven. `Farm.addCrows()` (`Farm.cs:625-680`) is one engine path that does this
/// overnight: it calls `HoeDirt.destroyCrop(showAnimation: false)` on an uncovered tile and fires `spawnCrowEvent` for the
/// same tile, which lands a `Crow` on it in every peer's own `critters` (`doSpawnCrow`, `Farm.cs:682-689`).
/// </para>
///
/// <para>
/// THE ACCOUNT IS THE FIELD'S, NOT HER STORY OF THE FIELD. `CropFieldLedger` censuses the location's living and withered
/// crop tiles, keeps the last reading of the day, and compares it with the reading taken when the next day starts. Every
/// case below therefore builds a real field - real `HoeDirt`s carrying real `Crop`s and real `Crow`s in the location's own
/// critter list - and reads the payload the bridge would carry. A number this account publishes is a tile count from the
/// engine's terrain features, never a restatement of an action.
/// </para>
///
/// <para>
/// THE TYPE IS REACHED BY NAME because it is internal to the Mod assembly, the way `SettlementWithoutLifecycleTests`
/// reaches the lifecycle. That also makes the red reading real on a tree where the account does not exist: the first
/// assertion fails with the name of the thing that is missing, instead of the file failing to compile.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
// MIXED SHAPE AND BEHAVIOUR: the file pins the crop field ledger source while its behaviour tests drive real crop tiles and ledger reads, keeping the source guard beside the behaviour it protects
public sealed class CropFieldLedgerTests
{
    private const string LedgerTypeName = "GameBuddy.Stardew.Sensory.CropFieldLedger";

    /// <summary>The day the field was read last, and the day the night it belongs to ended on.</summary>
    private const int SownDay = 1;

    private const int DawnDay = 2;

    /// <summary>Sixty tiles, the size of the strip `59547c67` was asked for: ten wide, six deep.</summary>
    private static readonly (int X, int Y)[] Field = BuildField(width: 10, height: 6);

    /// <summary>
    /// The red case: sixty sowings went into this field and the engine took twenty-three of them overnight. The account
    /// must state the field's own shortfall and the cause the engine named for it.
    /// </summary>
    [Fact]
    public void TheCropsTheCrowsTookAreCountedWithTheCauseTheEngineNamesForThem()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        Sow(world);
        object ledger = NewLedger();
        Observe(ledger, world, SownDay);

        // The engine's own overnight pass: `HoeDirt.destroyCrop(showAnimation: false)` per destroyed crop, and a `Crow`
        // left standing on that same tile (`Farm.cs:674-675` -> `:682-689`).
        foreach ((int x, int y) in Field[..23])
        {
            DestroyCrop(world, x, y);
            CrowAt(world, x, y);
        }

        JsonElement account = Account(ledger, world, DawnDay);

        account.GetProperty("censusBefore").GetInt32().Should().Be(60, "the field held sixty living crops at the last reading of the day");
        account.GetProperty("censusAfter").GetInt32().Should().Be(37, "and thirty-seven after the night, which is the save's own count");
        account.GetProperty("vanished").GetInt32().Should().Be(23, "twenty-three tiles carry no crop at all now");
        account.GetProperty("withered").GetInt32().Should().Be(0, "no plant was left standing dead");
        account.GetProperty("lost").GetInt32().Should().Be(23, "the shortfall the receipts cannot state for themselves");
        account.GetProperty("lostToCrow").GetInt32().Should().Be(23, "the engine left its own crow on every tile it emptied");
        account.GetProperty("lostUnattributed").GetInt32().Should().Be(0, "so nothing is left unexplained");
    }

    /// <summary>
    /// A field that kept every crop has nothing to report, and the account says zero rather than staying silent: silence
    /// and "nothing was lost" would read the same in a verdict.
    /// </summary>
    [Fact]
    public void AFieldThatKeptItsCropsAccountsForNothingLost()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        Sow(world);
        object ledger = NewLedger();
        Observe(ledger, world, SownDay);

        JsonElement account = Account(ledger, world, DawnDay);

        account.GetProperty("censusBefore").GetInt32().Should().Be(60);
        account.GetProperty("censusAfter").GetInt32().Should().Be(60);
        account.GetProperty("lost").GetInt32().Should().Be(0);
        account.GetProperty("lostToCrow").GetInt32().Should().Be(0);
        account.GetProperty("lostUnattributed").GetInt32().Should().Be(0);
    }

    /// <summary>
    /// The general case behind the crow: a crop that is gone or spent is a loss whether or not a crow caused it, and an
    /// engine state that names no cause must be reported as unattributed rather than folded into one.
    /// </summary>
    [Fact]
    public void AWitheredPlantIsALossAndAFieldWithNoCrowSaysItIsUnattributed()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        Sow(world);
        object ledger = NewLedger();
        Observe(ledger, world, SownDay);

        // Five plants the engine flagged dead in place (`Crop.dead`, the flag `harvest_crop`'s scythe branch owns), and
        // three tiles left with nothing on them - a scuffle, a pick, a bomb: no cause this Mod can name.
        foreach ((int x, int y) in Field[..5]) world.Farm.terrainFeatures[new Vector2(x, y)].Should().BeOfType<HoeDirt>()
            .Subject.crop!.dead.Value = true;
        foreach ((int x, int y) in Field[5..8]) DestroyCrop(world, x, y);

        JsonElement account = Account(ledger, world, DawnDay);

        account.GetProperty("censusAfter").GetInt32().Should().Be(52, "a withered plant is not a living crop");
        account.GetProperty("vanished").GetInt32().Should().Be(3, "three tiles lost the crop entirely");
        account.GetProperty("withered").GetInt32().Should().Be(5, "five were left standing dead");
        account.GetProperty("lost").GetInt32().Should().Be(8, "the two are one shortfall, counted once each");
        account.GetProperty("lostToCrow").GetInt32().Should().Be(0, "no crow stands on this field");
        account.GetProperty("lostUnattributed").GetInt32().Should().Be(8, "so the whole loss is unexplained and says so");
    }

    /// <summary>
    /// A night nobody read the field before cannot be accounted, and the fact says that by name: a zero here would be
    /// indistinguishable from a field that lost nothing, which is the lie this whole surface exists to stop.
    /// </summary>
    [Fact]
    public void ANightWithNoReadingBeforeItNamesTheMissingCensusInsteadOfZero()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        Sow(world);
        object ledger = NewLedger();

        JsonElement account = Account(ledger, world, DawnDay);

        account.GetProperty("unmeasured").GetString().Should().Be("census_before_none", "the missing half is named");
        account.GetProperty("censusAfter").GetInt32().Should().Be(60, "and the half that was measured is still published");
        account.TryGetProperty("lost", out _).Should().BeFalse("an unmeasured night publishes no shortfall, not a zero one");
        account.TryGetProperty("vanished", out _).Should().BeFalse("and no tile count either");
    }

    /// <summary>
    /// One night, one account: the same day starting twice (a reconnect, a second day-start hook) must not publish the
    /// loss twice, and there is no account at all for the first day of a save because nothing came before it.
    /// </summary>
    [Fact]
    public void OneNightIsAccountedOnceAndTheFirstDayHasNoNight()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        Sow(world);
        object ledger = NewLedger();

        Reckon(ledger, world, SownDay).Should().BeNull("day one has no night behind it to account for");

        Observe(ledger, world, SownDay);
        DestroyCrop(world, x: 1, y: 1);
        Reckon(ledger, world, DawnDay).Should().NotBeNull("the night that closed day one is accounted at the day start");
        Reckon(ledger, world, DawnDay).Should().BeNull("and the same day start, arriving twice, cannot account for it twice");
    }

    /// <summary>
    /// The fact itself: one per day, keyed on the day, on the authenticated bridge - and nowhere else. `SendMessage` is the
    /// Mod-to-Mod game-world channel (the frog half of this task), never a channel a world fact may travel on.
    /// </summary>
    [Fact]
    public void TheDayStartPublishesOneDayKeyedFactOnTheBridgeAndNotOverModMessaging()
    {
        string hooks = ReadRepoFile("integrations/stardew/Sensory/StardewSalientEventHooks.cs");

        string timeChanged = MethodBody(hooks, "public void OnTimeChanged(");
        timeChanged.Should().Contain("ObserveCropField(", "the reading of the day is taken as the day passes, not guessed at dawn");

        string dayStarted = MethodBody(hooks, "public void OnDayStarted(");
        dayStarted.Should().Contain("TryEmitCropFieldLedger(", "the day start is when the night behind it is accounted for");

        hooks.Should().Contain(
            "CropFieldLedgerKind = \"crop_field_ledger\"",
            "the kind is the one the owner approved for this fact");

        string emit = MethodBody(hooks, "internal bool TryEmitCropFieldLedger(");
        emit.Should().Contain("CropFieldLedgerKind", "the fact is published under that one declaration");
        emit.Should().Contain("CropFieldLedgerEventId(", "the event id carries the day, so a replay is the same fact");
        emit.Should().Contain("TryCreateWorldFactEvent(", "it leaves on the authenticated bridge, the only world-fact channel");
        emit.Should().NotContain("SendMessage", "a world fact may never travel on the Mod-to-Mod game-world channel");

        string eventId = MethodBody(hooks, "internal static string CropFieldLedgerEventId(");
        eventId.Should().Contain("endedDay", "the id is the day the account belongs to");
    }

    private static (int X, int Y)[] BuildField(int width, int height)
    {
        List<(int X, int Y)> tiles = new();
        for (int y = 1; y <= height; y += 1)
            for (int x = 1; x <= width; x += 1)
                tiles.Add((x, y));
        return tiles.ToArray();
    }

    private static void Sow(TargetFamilyCompletenessTests.TargetFamilyWorld world)
    {
        foreach ((int x, int y) in Field) world.PlaceWaterableCrop(x, y);
    }

    /// <summary>
    /// The engine's own removal, not a hand-written one: `HoeDirt.destroyCrop(showAnimation: false)` (`HoeDirt.cs:665-687`)
    /// is exactly what `Farm.addCrows()` calls, and it leaves the tile hoed with nothing on it.
    ///
    /// <para>
    /// The outgoing plant is given the `NetFields` every real `Crop` carries (`Crop.cs:207`, a get-only auto-property
    /// initializer that an uninitialized instance never ran) before the engine clears the tile: `HoeDirt.crop`'s setter
    /// runs `NetRef.clearValueParent` over the plant it is replacing and dereferences exactly that member
    /// (`NetRef.cs:277`), which is null on a fixture crop and turns the engine's own destroy into a `NullReferenceException`.
    /// That null belongs to the FIXTURE, not to the product - a real crop always carries one.
    /// </para>
    /// </summary>
    private static void DestroyCrop(TargetFamilyCompletenessTests.TargetFamilyWorld world, int x, int y)
    {
        HoeDirt dirt = world.Farm.terrainFeatures[new Vector2(x, y)].Should().BeOfType<HoeDirt>().Subject;
        typeof(Crop).GetField("<NetFields>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(dirt.crop!, new Netcode.NetFields("Crop"));
        dirt.destroyCrop(showAnimation: false);
    }

    /// <summary>
    /// A crow standing on the tile it emptied.
    ///
    /// <para>
    /// `new Crow(x, y)` cannot be built in this process: its constructor passes `TileSheets/critters` to `AnimatedSprite`
    /// (`Crow.cs:21-28` -> `AnimatedSprite.cs:176-179`), whose `LoadTexture` reads `Game1.content`, and a headless runner
    /// has no content manager. So the two facts the account reads are written instead of a whole bird: the TYPE (a `Crow`,
    /// never another critter) and the tile the engine's own constructor would have recorded - `base(14, tile * 64)` then
    /// `position += 32` before `startingPosition = position` (`Crow.cs:22-27`), which is that tile's centre.
    /// </para>
    /// </summary>
    private static void CrowAt(TargetFamilyCompletenessTests.TargetFamilyWorld world, int x, int y)
    {
        var crow = (Crow)FormatterServices.GetUninitializedObject(typeof(Crow));
        crow.startingPosition = new Vector2(x * 64f + 32f, y * 64f + 32f);
        world.Farm.critters ??= new List<Critter>();
        world.Farm.critters.Add(crow);
    }

    private static object NewLedger()
    {
        Type? type = typeof(GameBuddy.Stardew.ModEntry).Assembly.GetType(LedgerTypeName);
        type.Should().NotBeNull(
            $"{LedgerTypeName} is the field's own account of a night; without it a day whose receipts say sixty sowings "
            + "reports sixty while the field holds thirty-seven (`59547c67`), and nothing in the run can tell the two apart");
        return Activator.CreateInstance(type!)!;
    }

    private static void Observe(object ledger, TargetFamilyCompletenessTests.TargetFamilyWorld world, int day) =>
        Method(ledger, "Observe").Invoke(ledger, new object[] { world.Farm, day });

    private static object? Reckon(object ledger, TargetFamilyCompletenessTests.TargetFamilyWorld world, int day) =>
        Method(ledger, "Reckon").Invoke(ledger, new object[] { world.Farm, day });

    private static JsonElement Account(object ledger, TargetFamilyCompletenessTests.TargetFamilyWorld world, int day)
    {
        object? reckoning = Reckon(ledger, world, day);
        reckoning.Should().NotBeNull($"day {day} must be accounted for; the night behind it had a reading");
        Property(reckoning!, "PayloadJson").Should().BeOfType<string>("the account is published as the fact's payload");
        return JsonDocument.Parse((string)Property(reckoning!, "PayloadJson")!).RootElement;
    }

    private static MethodInfo Method(object instance, string name) =>
        instance.GetType().GetMethod(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
        ?? throw new InvalidOperationException($"member_missing:{instance.GetType().Name}.{name}");

    private static object? Property(object instance, string name) =>
        (instance.GetType().GetProperty(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
            ?? throw new InvalidOperationException($"member_missing:{instance.GetType().Name}.{name}"))
        .GetValue(instance);

    private static string MethodBody(string source, string signature)
    {
        int start = source.IndexOf(signature, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{signature} must exist");
        int brace = source.IndexOf('{', start);
        int depth = 0;
        for (int index = brace; index < source.Length; index += 1)
        {
            if (source[index] == '{') depth += 1;
            else if (source[index] == '}')
            {
                depth -= 1;
                if (depth == 0) return source.Substring(brace, index - brace + 1);
            }
        }
        throw new InvalidOperationException($"unbalanced_body:{signature}");
    }

    private static string ReadRepoFile(string relative)
    {
        string directory = AppContext.BaseDirectory;
        for (int depth = 0; depth < 10 && directory is not null; depth += 1)
        {
            string candidate = System.IO.Path.Combine(directory, relative);
            if (System.IO.File.Exists(candidate)) return System.IO.File.ReadAllText(candidate);
            directory = System.IO.Path.GetDirectoryName(directory) ?? string.Empty;
            if (directory.Length == 0) break;
        }
        throw new InvalidOperationException($"source_not_found:{relative}");
    }
}

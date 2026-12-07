using System;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Sensory;
using HarmonyLib;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE FROGS THAT JUMP OUT OF THE GRASS, as the one channel this Mod reports them on.
///
/// <para>
/// THE QUESTION THIS ANSWERS. Measured in a live run: the player asked whether the companion can see the frogs that jump
/// out when grass is cut. She could not, and could not have been: `GameLocation.critters` is a decorative layer the
/// snapshot deliberately keeps closed (`integrations/stardew/navigation/scenecontracts.cs:70` calls it decorative and
/// `:401` says publishing it "would spend budget on noise"). So this is not a layer - it is ONE world fact, published
/// when the engine actually puts a critter into her own world near her, keyed by the game day so a field of weeds being
/// cut cannot become a stream of the same small event.
/// </para>
///
/// <para>
/// THE ENGINE'S OWN ENTRY POINT, not a poll of the list. `GameLocation.addJumperFrog(Vector2)` builds the `Frog` and adds
/// it to the location's own `critters` (read out of the shipped 1.6 assembly: the whole body is
/// `if (critters == null) return; critters.Add(new Frog(tile, 0, 0));`), and its only caller there is
/// `Object.cutWeed` - 17,741 method bodies examined, one caller - which is why the fact can honestly name the action that
/// disturbed the animal. `CritterArrivalProbe` postfixes that one method; everything from the postfix inwards is driven
/// here for real.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
// MIXED SHAPE AND BEHAVIOUR: one test pins repository source text, because the live seam (the engine spawning a frog inside
// `GameLocation.addJumperFrog`) needs a loaded game with its content manager and cannot run in a headless runner, while the
// other four construct and call product code for real; keeping both in one file keeps the pin beside the behaviour it protects.
public sealed class NoticedCritterTests
{
    private const int ObservedTick = 7500;

    private const string ObservedGameTime = "0900";

    /// <summary>The day the arrival belongs to: the key is per game day, so a fixed one makes the identity readable.</summary>
    private const int ArrivalDay = 3;

    /// <summary>
    /// The red case: a frog the engine put into her own world is ONE fact, and it says which animal, where, and what
    /// disturbed it.
    /// </summary>
    [Fact]
    public void ACritterThatAppearsInHerOwnWorldIsOneDayKeyedFact()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        BridgeSession session = ModalFactProbe.CreateAuthenticatedSession(out ModalFactProbe.RecordingSink sink);
        var critters = new NoticedCritters(new SalientEventFilter());

        NoticedCritter? frog = NoticedCritters.Noticed(
            world.Actor, world.Farm, tileX: 3, tileY: 4, CritterArrivalProbe.FrogSpecies, CritterArrivalProbe.FrogDisturbedBy, ArrivalDay);

        frog.Should().NotBeNull("the frog appeared in her own location, two tiles from where she stands");
        critters.TryPublish(session, frog!, ObservedTick, ObservedGameTime).Should().BeTrue(
            "the bridge is authenticated, so the arrival reaches the wire");

        sink.Emissions.Should().Be(1, "one frog that appeared once is one fact");
        BridgeWorldFact fact = sink.FactAt(0);
        fact.Kind.Should().Be(NoticedCritters.Kind);
        fact.EventId.Should().Be("noticed_critter_day_3_frog_ProbeFarm", "the identity names the day, the species and the map");
        fact.EventId.Should().Be(fact.DeduplicationKey, "the identity is deduplicable, so a replay collapses instead of repeating");
        JsonElement payload = ModalFactProbe.PayloadOf(fact);
        payload.GetProperty("species").GetString().Should().Be("frog", "which animal jumped out");
        payload.GetProperty("location").GetString().Should().Be("ProbeFarm", "the map it appeared on, which is the other half of the key");
        payload.GetProperty("x").GetInt32().Should().Be(3, "the tile it appeared on");
        payload.GetProperty("y").GetInt32().Should().Be(4);
        payload.GetProperty("disturbedBy").GetString().Should().Be("cut_weeds", "and the action whose engine path put it there");
        payload.GetProperty("day").GetInt32().Should().Be(ArrivalDay, "`gameTime` carries the hour but not which day it belonged to");
    }

    /// <summary>
    /// A second frog the same day on the same map publishes NOTHING. This is the whole difference between a channel and a
    /// stream: `Object.cutWeed` rolls its frog on two percent of every weed, so a weeding afternoon is dozens of them.
    /// </summary>
    [Fact]
    public void ASecondCritterOfTheSameSpeciesOnTheSameMapTodayIsNotNews()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        BridgeSession session = ModalFactProbe.CreateAuthenticatedSession(out ModalFactProbe.RecordingSink sink);
        var critters = new NoticedCritters(new SalientEventFilter());

        NoticedCritter first = NoticedCritters.Noticed(
            world.Actor, world.Farm, tileX: 3, tileY: 4, CritterArrivalProbe.FrogSpecies, CritterArrivalProbe.FrogDisturbedBy, ArrivalDay)!;
        NoticedCritter second = NoticedCritters.Noticed(
            world.Actor, world.Farm, tileX: 5, tileY: 2, CritterArrivalProbe.FrogSpecies, CritterArrivalProbe.FrogDisturbedBy, ArrivalDay)!;

        critters.TryPublish(session, first, ObservedTick, ObservedGameTime).Should().BeTrue();
        critters.TryPublish(session, second, ObservedTick, ObservedGameTime)
            .Should().BeFalse("the second frog of the day is the same news, so it publishes nothing at all");

        sink.Emissions.Should().Be(1, "one day, one species, one map: one fact");
    }

    /// <summary>
    /// HER WORLD, AND ONLY WHAT SHE CAN SEE. A critter the engine put into a location she is not standing in is not hers,
    /// and one outside the radius her own observation publishes is not something she could have noticed. The bound is the
    /// snapshot's own radius, read from the declaration rather than typed here.
    /// </summary>
    [Fact]
    public void ACritterThatIsNotInHerWorldOrBeyondTheRadiusSheCanSeeIsNotNews()
    {
        using TargetFamilyCompletenessTests.TargetFamilyWorld world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        var elsewhere = new GameLocation();

        NoticedCritters.Noticed(world.Actor, elsewhere, tileX: 3, tileY: 4, CritterArrivalProbe.FrogSpecies, CritterArrivalProbe.FrogDisturbedBy, ArrivalDay)
            .Should().BeNull("she is not standing in that location, so a critter appearing there is not a thing she saw");

        int actorTileX = (int)world.Actor.Tile.X;
        int radius = ExecutionManager.TargetDiscoveryRadius;
        NoticedCritters.Noticed(
                world.Actor, world.Farm, tileX: actorTileX + radius + 1, tileY: (int)world.Actor.Tile.Y,
                CritterArrivalProbe.FrogSpecies, CritterArrivalProbe.FrogDisturbedBy, ArrivalDay)
            .Should().BeNull("outside the radius her own observation covers, the animal is not visible to her at all");

        NoticedCritters.Noticed(
                world.Actor, world.Farm, tileX: actorTileX + radius, tileY: (int)world.Actor.Tile.Y,
                CritterArrivalProbe.FrogSpecies, CritterArrivalProbe.FrogDisturbedBy, ArrivalDay)
            .Should().NotBeNull("the bound is inclusive, so the last tile she can see is inside it");
    }

    /// <summary>
    /// THE CHANNEL'S SHAPE, which no headless process can drive end to end: the observation is a Harmony postfix on the
    /// engine's own frog spawner, it reports through the authenticated bridge and never through Mod messaging, and it adds
    /// no snapshot layer. This test is also the invariant
    /// <see cref="HarmonyEngineTargetCatalog.GameLocationAddJumperFrog"/> names, so the catalog cannot carry an entry
    /// nobody examines.
    /// </summary>
    [Fact]
    public void TheFrogChannelIsTheEnginesOwnEntryPointAndItNeverRidesModMessaging()
    {
        MethodInfo_OrNull(HarmonyEngineTargetCatalog.GameLocationAddJumperFrog)
            .Should().NotBeNull("the entry point this fact is observed at must exist in the shipped assembly");
        HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.GameLocationAddJumperFrog)!
            .GetParameters().Select(parameter => parameter.ParameterType)
            .Should().Equal(new[] { typeof(Vector2) }, "the tile the frog appeared on is that method's own argument");

        string probe = ReadRepoFile("integrations/stardew/Sensory/CritterArrivalProbe.cs");
        probe.Should().Contain("HarmonyEngineTargetCatalog.GameLocationAddJumperFrog", "the target is the catalogue entry, not a string");
        probe.Should().Contain("harmony.Patch(", "the observation is installed as a patch, not polled every frame");
        probe.Should().Contain("postfix:", "a postfix sees the frog the engine already added");
        probe.Should().NotContain("SendMessage", "a world fact may never travel on the Mod-to-Mod game-world channel");

        string hooks = ReadRepoFile("integrations/stardew/Sensory/StardewSalientEventHooks.cs");
        string arrival = MethodBody(hooks, "public bool OnCritterArrived(");
        arrival.Should().Contain("NoticedCritters.Noticed(", "the arrival is judged by her own world and the radius she can see");
        arrival.Should().Contain("TryPublish(", "and published through the one channel that owns the day key");
        arrival.Should().NotContain("SendMessage", "read again here: this side of the fact publishes over the bridge only");

        ReadRepoFile("protocol/bridge-v1.schema.json").Should().NotContain(
            "\"critters\"", "`SceneWorldLayer.Critters` stays closed: the fact is the channel, never a snapshot layer");
        ReadRepoFile("integrations/stardew/navigation/scenecontracts.cs").Should().Contain(
            "publishing them would spend budget on noise",
            "and the reason that layer is closed is still the reason, not a deletion nobody recorded");
    }

    /// <summary>
    /// THE PATCH ACTUALLY BINDS. A Harmony postfix receives one of the original's arguments BY NAME - the engine's own is
    /// `addJumperFrog(Vector2 tileLocation)` - so a rename there is neither a compile error nor a test failure: it is a patch
    /// that throws while the Mod is loading. The probe is installed here for real, against the shipped assembly, and taken
    /// off again.
    /// </summary>
    [Fact]
    public void TheCritterArrivalPostfixBindsToTheEnginesOwnFrogSpawner()
    {
        const string HarmonyId = "gamebuddy.critter-arrival-gate";
        var harmony = new Harmony(HarmonyId);
        try
        {
            CritterArrivalProbe.TryInstall(harmony, (_, _, _, _, _) => { })
                .Should().BeNull("the postfix binds the engine's own argument name, in this build of Stardew");

            MethodInfo target = HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.GameLocationAddJumperFrog)!;
            Harmony.GetPatchInfo(target)!.Postfixes.Should().Contain(
                patch => patch.PatchMethod.DeclaringType == typeof(CritterArrivalProbe),
                "the engine's frog spawner is the method the observation was installed on");
        }
        finally
        {
            harmony.UnpatchAll(HarmonyId);
        }
    }

    /// <summary>
    /// THE PAYLOAD SURVIVES A MAP NAME THAT IS NOT A BARE WORD. A modded location is not required to be free of quotes or
    /// backslashes, and one of either inside `payloadJson` would make the frame refuse as `payloadJson_parse` - so the names
    /// are quoted by the serializer and read back exactly.
    /// </summary>
    [Fact]
    public void ThePayloadKeepsAMapNameThatIsNotABareWord()
    {
        const string oddName = "Bob's \"Farm\\2";
        var critter = new NoticedCritter(ArrivalDay, "frog", oddName, 3, 4, "cut_weeds");

        using JsonDocument parsed = JsonDocument.Parse(critter.PayloadJson);

        parsed.RootElement.GetProperty("location").GetString().Should().Be(oddName, "the map's own name, not a mangled version of it");
    }

    private static System.Reflection.MethodInfo? MethodInfo_OrNull(HarmonyEngineTarget target) =>
        HarmonyEngineTargetCatalog.Resolve(target);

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

    /// <summary>
    /// A FROG ONE PLAYER SAW IS A FROG BOTH PLAYERS SEE, and the sync cannot answer itself.
    ///
    /// <para>
    /// The fact channel is a statement about one world; a frog is an entity in both. MEASURED before this: the player cut
    /// weeds, the frog jumped in the player's world, and the companion's world had nothing - the same the other way round.
    /// </para>
    /// <para>
    /// THE REENTRANCY GUARD IS THE TEST. Applying a remote arrival calls `GameLocation.addJumperFrog`, which is the very
    /// method whose Harmony postfix starts this path, so without `IsApplyingRemote` two clients answer each other until one
    /// of them is killed. The body is read rather than executed because both calls reach the game; what is pinned is that the
    /// broadcast refuses while an arrival is being applied, and that the guard is cleared in a `finally`.
    /// </para>
    /// </summary>
    [Fact]
    public void ARemoteArrivalIsAppliedToThisWorldAndIsNeverBroadcastBack()
    {
        string source = ReadRepoFile(System.IO.Path.Combine(
            "integrations", "stardew", "Sensory", "CritterPresentationSync.cs"));

        string broadcast = MethodBody(source, "internal static void Broadcast(");
        broadcast.Should().Contain("IsApplyingRemote", "a remote copy must not be sent back");
        broadcast.Should().Contain("Context.IsMultiplayer", "a single player's session has nobody to tell");
        broadcast.Should().Contain("MessageType");

        string apply = MethodBody(source, "internal static void Apply(");
        apply.Should().Contain("Game1.getLocationFromName");
        apply.Should().Contain("addJumperFrog", "the entity is placed by the engine's own method");
        apply.Should().Contain("IsApplyingRemote = true");
        apply.Should().Contain("finally", "the guard has to be cleared even if the engine throws");

        // The type is a message type, not a world-fact kind: it carries an entity, and the fact channel is not respelled.
        source.Should().Contain("GameBuddy.CritterJumped");
        // It declares no world-fact kind: the statement stays on the bridge, and only the entity travels here.
        source.Should().NotContain("internal const string Kind");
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

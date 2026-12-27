using System;
using System.Collections.Generic;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Netcode;
using StardewValley;
using StardewValley.ItemTypeDefinitions;
using StardewValley.Tools;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The humans in a co-op session, as the observation publishes them.
///
/// <para>
/// THE FACT THE OBSERVATION DID NOT HAVE. Every entity family published a thing - crops, weeds, objects, chests, animals,
/// villagers, buildings, ground - and none of them was the other PLAYER. `Game1.otherFarmers` was never read, so a
/// companion standing beside a human at (33,17), facing left with a watering can, had no published fact that said a person
/// was there at all.
/// </para>
///
/// <para>
/// These cases drive the SHIPPED `DiscoverOtherFarmers` through <see cref="TargetFamilyCompletenessTests.TargetFamilyWorld"/>
/// with a second real <see cref="Farmer"/> in `Game1.otherFarmers`, so what they assert is the projection the Mod
/// publishes rather than a re-implementation of it. Each row member is an engine answer: the tile and map the farmer
/// stands on, `Name`, `FacingDirection`, `CurrentItem`, and the first of `UsingTool`/`isEmoting`/`IsSitting()`/
/// `isMoving()` that holds.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class OtherFarmerObservationTests
{
    private const long ActorId = 1001;
    private const long OtherFarmerId = 1002;
    private const string OtherFarmerName = "Mika";

    [Fact]
    public void AFarmerStandingBesideHerIsPublishedWithTheFactsTheEngineAnswers()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(
            OtherFarmerName,
            x: 3,
            y: 2,
            id: OtherFarmerId,
            facing: 3,
            heldQualifiedItemId: "(O)24",
            heldDisplayName: "防风草");

        BridgeOtherFarmerTarget row = Single(world, out int omitted);

        row.Name.Should().Be(OtherFarmerName, "the row carries the other player's own character name");
        row.Location.Should().Be(world.Farm.NameOrUniqueName, "the row names the map the player was seen on");
        row.X.Should().Be(3, "the tile is the farmer's own `Tile`, one tile east of the actor");
        row.Y.Should().Be(2);
        row.Facing.Should().Be("left", "`FacingDirection` 3 is the engine's own word for left");
        row.HeldQualifiedItemId.Should().Be("(O)24", "`Farmer.CurrentItem` is what that player is holding right now");
        row.HeldDisplayName.Should().Be(
            ExecutionManager.RequireDisplayName("(O)24"),
            "the row names the held item through the one seam every sibling family names an item with, so this asserts "
            + "the row against that seam rather than against a second copy of the answer");
        row.Doing.Should().Be("idle", "all four of the engine's action predicates answered no, which is a measurement");
        row.Emote.Should().Be("none", "a farmer who is not emoting publishes `none` rather than leaving emote unmeasured");
        omitted.Should().Be(0, "the only other farmer was published, so nothing was withheld");
    }

    [Fact]
    public void AFarmerShowingAnEmotePublishesTheDecodedEmoteWord()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        other.isEmoting = true;
        other.CurrentEmote = 20;

        BridgeOtherFarmerTarget row = Single(world, out _);
        row.Doing.Should().Be("emoting");
        row.Emote.Should().Be("heart");
    }

    [Fact]
    public void APlayerMidSwingIsPublishedAsUsingAToolRatherThanStandingStill()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        // `Farmer.UsingTool` is the engine's own flag for a body in the middle of a tool use (`BeginUsingTool` writes it),
        // and it is the first predicate the row reads: a farmer swinging an axe is not merely standing on a tile.
        other.UsingTool = true;

        Single(world, out _).Doing.Should().Be("using_tool");
    }

    [Fact]
    public void EmptyHandsArePublishedAsNoneRatherThanAsAbsent()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);

        BridgeOtherFarmerTarget row = Single(world, out _);

        // `none` is the wire's word for a MEASURED absence, so a reader can tell "this player's hands are empty" from "the
        // held item was not measured" - the distinction every `null`-means-unmeasured member in this protocol keeps.
        row.HeldQualifiedItemId.Should().Be("none");
        row.HeldDisplayName.Should().Be("none");
    }

    [Fact]
    public void ABodyWithNoFarmerAnimationStateSaysNotMeasuredRatherThanIdle()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId, farmerSprite: false);

        // `Farmer.FarmerSprite` is a cast of `Character.Sprite`, so a body the engine holds no farmer animation for has no
        // action state to ask. The row says so instead of claiming a body that is not being simulated is standing still.
        Single(world, out _).Doing.Should().Be("not_measured");
    }

    [Fact]
    public void AnEngineFacingOutsideTheFourWordsIsPublishedAsNotMeasured()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId, facing: 7);

        // Range boundary (CORRECT): the engine names four directions, and a value outside them is not translated into one
        // it names - `not_measured` is the honest answer for a direction this vocabulary has not met.
        Single(world, out _).Facing.Should().Be("not_measured");
    }

    [Fact]
    public void AFarmerTwentyTilesAwayOnTheSameMapIsPublishedWithItsTile()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        // Twenty tiles away on the SAME map: a person waving from across the farm. She is visible to whoever is watching
        // this screen, and the question this family answers is "who is on my map", which no reach radius answers.
        world.PlaceOtherFarmer(OtherFarmerName, x: 22, y: 2, id: OtherFarmerId);

        BridgeOtherFarmerTarget row = Single(world, out int omitted);

        row.Name.Should().Be(OtherFarmerName, "a person across the farm is still a person on this farm");
        row.X.Should().Be(22, "the row carries the tile she is actually standing on, however far that is from the actor");
        row.Y.Should().Be(2);
        row.Location.Should().Be(world.Farm.NameOrUniqueName, "and the map it belongs to, which is what the bound is now");
        omitted.Should().Be(0, "the only other farmer on this map was published");
    }

    [Fact]
    public void TheRowBudgetIsTheOnlyCapOnThisMapAndTheRowsPastItAreCounted()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        int placed = ExecutionManager.OtherFarmerLimit + 1;
        for (int index = 0; index < placed; index += 1)
            world.PlaceOtherFarmer($"Player{index}", x: 3 + index, y: 2, id: OtherFarmerId + index);

        IReadOnlyList<BridgeOtherFarmerTarget> rows = world.OtherFarmers(out int omitted);

        // Cardinality boundary (CORRECT): the budget is the family's own `maxItems`, not a window, so the map's players
        // are all candidates and exactly one row is the one the budget could not carry - the furthest, because the list is
        // ordered before it is trimmed.
        rows.Should().HaveCount(ExecutionManager.OtherFarmerLimit, "the cap is the wire's declared row budget");
        rows.Select(row => row.X).Should().NotContain(3 + placed - 1, "the cap costs the furthest player, never the nearest");
        omitted.Should().Be(1, "and the row it left out is counted, so the list never reads as the whole map");
    }

    [Fact]
    public void AFarmerOnAnotherMapIsWithheldAndCounted()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        var elsewhere = new GameLocation();
        other.currentLocation = elsewhere;

        IReadOnlyList<BridgeOtherFarmerTarget> rows = world.OtherFarmers(out int omitted);

        rows.Should().BeEmpty("only the actor's own map is read, which is the whole bound this family has");
        omitted.Should().Be(1, "another human player is on no row, so the count is what says they exist");
    }

    [Fact]
    public void TheLocalPlayerIsNeverASubjectOfTheFamily()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        // The engine's own body update walks `otherFarmers` and skips the local id (Game1.cs:9471-9475); a session that
        // somehow holds a self entry must not publish her body twice.
        world.PlaceOtherFarmer(world.Actor.Name ?? string.Empty, x: 2, y: 3, id: ActorId);

        IReadOnlyList<BridgeOtherFarmerTarget> rows = world.OtherFarmers(out int omitted);

        rows.Should().BeEmpty("the local actor's body is the snapshot's own tile, tool and stamina - not a second row");
        omitted.Should().Be(0, "a self entry is not a farmer the family withheld; it is not its subject at all");
    }

    [Fact]
    public void TheNearestFarmerIsPublishedFirstSoTheCapNeverCostsTheOneBesideHer()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer("Far", x: 7, y: 2, id: OtherFarmerId + 1);
        world.PlaceOtherFarmer("Near", x: 3, y: 2, id: OtherFarmerId);

        IReadOnlyList<BridgeOtherFarmerTarget> rows = world.OtherFarmers(out int omitted);

        rows.Should().HaveCount(2, "both farmers are on this map");
        rows[0].Name.Should().Be("Near", "the row order is the actor's: nearest first, like every other discovery family");
        omitted.Should().Be(0);
    }

    /// <summary>
    /// One row, and the assertion that the fixture produced exactly one: a case that passed on an empty list would be a
    /// case about nothing.
    /// </summary>
    private static BridgeOtherFarmerTarget Single(
        TargetFamilyCompletenessTests.TargetFamilyWorld world,
        out int omitted)
    {
        IReadOnlyList<BridgeOtherFarmerTarget> rows = world.OtherFarmers(out omitted);
        rows.Should().ContainSingle("the fixture puts exactly one other farmer on the actor's map");
        return rows[0];
    }

    [Fact]
    public void EveryGarmentSlotAnswersWithAMeasurementRatherThanSilence()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);

        BridgeOtherFarmerTarget row = Single(world, out _);

        // `none` is the engine's answer that the slot is EMPTY (`hat`/`boots` are `NetRef` slots that answer null), and it is
        // a different fact from `not_measured`. The headless world loads no item registry, so a shirt or pants id the engine
        // supplies by default cannot be described - and the row says so instead of publishing `(S)1000`.
        row.HatDisplayName.Should().Be("none", "nothing is worn on a fresh farmer's head");
        row.BootsDisplayName.Should().Be("none", "and nothing on its feet");
        row.ShirtDisplayName.Should().Be(
            FarmhandTargetDiscovery.OtherFarmerNotMeasured,
            "the engine's own default shirt id cannot be described without item data, which is a measurement gap");
        row.PantsDisplayName.Should().Be(
            FarmhandTargetDiscovery.OtherFarmerNotMeasured,
            "same for the default pants");
    }

    [Fact]
    public void AGarmentIsNeverPublishedAsAnInternalItemId()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId, hatQualifiedItemId: "(H)0", bootsQualifiedItemId: "(B)0");

        BridgeOtherFarmerTarget row = Single(world, out _);

        // The whole reason the four members are display names: a companion talking about someone's hat must not read
        // `(H)0`, and an id the registry cannot describe falls back to `not_measured`, NOT to the id.
        foreach (string answer in new[] { row.HatDisplayName, row.BootsDisplayName, row.ShirtDisplayName, row.PantsDisplayName })
        {
            answer.Should().NotStartWith("(", "a garment slot never publishes a qualified item id");
            answer.Should().NotContain("1000", "nor an id in another spelling");
        }
        row.HatDisplayName.Should().Be(FarmhandTargetDiscovery.OtherFarmerNotMeasured, "a worn hat the registry cannot describe");
    }

    [Theory]
    [InlineData(270f, false, "normal")]
    [InlineData(16f, false, "normal")]
    [InlineData(15f, false, "low")]
    [InlineData(1f, false, "low")]
    [InlineData(0f, true, "exhausted")]
    [InlineData(270f, true, "exhausted")]
    public void TheExertionBandCrossesTheEnginesOwnBoundariesAndPublishesNoNumber(float stamina, bool exhausted, string band)
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId, stamina: stamina, exhausted: exhausted);

        BridgeOtherFarmerTarget row = Single(world, out _);

        // `Farmer.checkForExhaustion` warns at `stamina <= 15f` (Farmer.cs:6864-6867) and sets `exhausted` at `stamina <= 0f`
        // (Farmer.cs:6872-6875), so 15 and 0 are the two boundaries the band must respect - not a percentage I invented.
        row.StaminaBand.Should().Be(band);
        row.StaminaBand.Should().NotMatchRegex("^\\d", "the band is a word, never a stamina number");
    }

    [Fact]
    public void ASocialMomentIsWitnessedOncePerIncrementOnTheSameMap()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceVillager("Penny", 4, 2, friendship: null);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 5, y: 2, id: OtherFarmerId);
        // A gift given BEFORE the first observation belongs to the baseline: the companion did not see it happen.
        other.friendshipData["Penny"] = new Friendship { GiftsToday = 1 };

        Single(world, out _).WitnessedNpcEvents.Should().BeEmpty("the first observation is a baseline, not a witness");

        other.friendshipData["Penny"].GiftsToday = 2;
        BridgeOtherFarmerTarget row = Single(world, out _);

        row.WitnessedNpcEvents.Should().ContainSingle("one increment is one moment");
        row.WitnessedNpcEvents[0].NpcName.Should().Be("Penny");
        row.WitnessedNpcEvents[0].Kind.Should().Be("gift");

        // The counter stays at 2 for the rest of the day; a row that republished it would repeat the same gift every frame.
        Single(world, out _).WitnessedNpcEvents.Should().BeEmpty("a counter that does not move is not a new moment");
    }

    [Fact]
    public void AConversationWitnessIsTheFirstWordOfTheDayAndIsReportedOnce()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceVillager("Penny", 4, 2, friendship: null);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 5, y: 2, id: OtherFarmerId);
        other.friendshipData["Penny"] = new Friendship { TalkedToToday = false };
        Single(world, out _);

        other.friendshipData["Penny"].TalkedToToday = true;
        BridgeOtherFarmerTarget row = Single(world, out _);

        row.WitnessedNpcEvents.Should().ContainSingle("`TalkedToToday` turning true is one moment");
        row.WitnessedNpcEvents[0].Kind.Should().Be("talk");
        Single(world, out _).WitnessedNpcEvents.Should().BeEmpty("a measured `talked today` is not an event on every frame");
    }

    [Fact]
    public void AVillagerTwentyTilesAwayIsStillWitnessedBecauseTheBoundIsTheMap()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceVillager("Penny", 22, 2, friendship: null);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 22, y: 3, id: OtherFarmerId);
        other.friendshipData["Penny"] = new Friendship { GiftsToday = 0 };
        Single(world, out _);

        other.friendshipData["Penny"].GiftsToday = 1;
        BridgeOtherFarmerTarget row = Single(world, out _);

        // `npcRelationshipTargets` is Chebyshev-bounded to six tiles, and reusing that window here would make two people
        // interacting across the farm invisible - the same defect the person family itself was fixed for.
        row.WitnessedNpcEvents.Should().ContainSingle("the scan is the whole current map, not the action radius");
    }

    [Fact]
    public void AGiftGivenOnAnotherMapIsNeverWitnessed()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceVillager("Penny", 4, 2, friendship: null);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 5, y: 2, id: OtherFarmerId);
        other.friendshipData["Penny"] = new Friendship { GiftsToday = 0 };
        Single(world, out _);

        // The farmer walks to another map and hands the gift over there. Nothing on THIS map can see it.
        var elsewhere = new GameLocation();
        other.currentLocation = elsewhere;
        other.friendshipData["Penny"].GiftsToday = 1;

        IReadOnlyList<BridgeOtherFarmerTarget> rows = world.OtherFarmers(out int omitted);
        rows.Should().BeEmpty("another map's farmer is not a row of this family");
        omitted.Should().Be(1, "and the count says they exist somewhere else");
    }

    [Fact]
    public void AFirstEverGiftToAVillagerNobodyHasMetIsStillWitnessed()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceVillager("Penny", 4, 2, friendship: null);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 5, y: 2, id: OtherFarmerId);

        // THE BASELINE IS EVERY VILLAGER ON THE MAP, not only the ones the save has a record with. Measured bug: the scan
        // skipped unrecorded villagers, so the FIRST gift or first word ever given to anybody produced a record `current`
        // carried and `previous` did not - and the one increment that created the relationship was the one never reported.
        other.friendshipData.ContainsKey("Penny").Should().BeFalse("nobody has met her yet");
        Single(world, out _).WitnessedNpcEvents.Should().BeEmpty("the first observation is still a baseline");

        other.friendshipData["Penny"] = new Friendship { GiftsToday = 1 };
        BridgeOtherFarmerTarget row = Single(world, out _);

        row.WitnessedNpcEvents.Should().ContainSingle("the gift that CREATED the record is a moment like any other");
        row.WitnessedNpcEvents[0].NpcName.Should().Be("Penny");
        row.WitnessedNpcEvents[0].Kind.Should().Be("gift");
    }

    [Fact]
    public void AFirstEverConversationWithAVillagerNobodyHasMetIsStillWitnessed()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceVillager("Penny", 4, 2, friendship: null);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 5, y: 2, id: OtherFarmerId);
        Single(world, out _);

        other.friendshipData["Penny"] = new Friendship { TalkedToToday = true };
        BridgeOtherFarmerTarget row = Single(world, out _);

        row.WitnessedNpcEvents.Should().ContainSingle("the first conversation is the moment the record appears too");
        row.WitnessedNpcEvents[0].Kind.Should().Be("talk");
    }

    [Fact]
    public void AGiftGivenOnAnotherMapIsNotWitnessedWhenTheFarmerWalksBack()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceVillager("Penny", 4, 2, friendship: null);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 5, y: 2, id: OtherFarmerId);
        other.friendshipData["Penny"] = new Friendship { GiftsToday = 0 };
        Single(world, out _);

        // The farmer leaves, gives Penny a gift in town, and comes back. Measured bug: the latch was keyed by the farmer
        // alone, so the next observation on the FARM compared 1 > the 0 it read before the trip and announced a gift nobody
        // on this map saw. A departure now drops the baseline, so coming back is a first sight.
        GameLocation farm = world.Actor.currentLocation;
        other.currentLocation = new GameLocation();
        other.friendshipData["Penny"].GiftsToday = 1;
        world.OtherFarmers(out int omittedWhileAway);
        omittedWhileAway.Should().Be(1, "the farmer is somewhere else, and the count says so");

        other.currentLocation = farm;
        BridgeOtherFarmerTarget row = Single(world, out _);

        row.WitnessedNpcEvents.Should().BeEmpty("the gift happened on another map, and the companion never saw it");
        // ...and the re-established baseline holds: a real gift HERE, after the return, is reported.
        other.friendshipData["Penny"].GiftsToday = 2;
        Single(world, out _).WitnessedNpcEvents.Should().ContainSingle("a gift given now, on this map, is a moment");
    }

    [Fact]
    public void ABodyWithNoStaminaCapacityIsNotMeasuredRatherThanNearlyExhausted()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId, stamina: 0f, maxStamina: 0);

        // A farmhand the engine has not answered for reads `MaxStamina == 0` beside `Stamina == 0`, which the two thresholds
        // would call `low` - "she is about to pass out" about a body nobody measured. `not_measured` is the vocabulary's word
        // for that, and `PLAYER_STAMINA_BANDS` declares it.
        Single(world, out _).StaminaBand.Should().Be(FarmhandTargetDiscovery.OtherFarmerNotMeasured);
    }

    [Fact]
    public void WitnessingNeverCreatesARelationshipRecordForAVillagerNobodyMet()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceVillager("Penny", 4, 2, friendship: null);
        world.PlaceVillager("Jodi", 6, 2, friendship: null);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 5, y: 2, id: OtherFarmerId);

        world.OtherFarmers(out _);

        // A read is a read. `TryGetValue` only, so the observation cannot write into another player's save - which is the
        // invariant the on-demand query is built to keep.
        other.friendshipData.ContainsKey("Penny").Should().BeFalse();
        other.friendshipData.ContainsKey("Jodi").Should().BeFalse();
    }

    [Theory]
    [InlineData(typeof(WateringCan), "(T)WateringCan", "watering")]
    [InlineData(typeof(Hoe), "(T)Hoe", "hoeing")]
    [InlineData(typeof(Axe), "(T)Axe", "chopping")]
    [InlineData(typeof(Pickaxe), "(T)Pickaxe", "mining")]
    [InlineData(typeof(MeleeWeapon), "(W)47", "scything")]
    [InlineData(typeof(MeleeWeapon), "(W)1", "fighting")]
    [InlineData(typeof(Slingshot), "(T)Slingshot", "shooting")]
    [InlineData(typeof(MilkPail), "(T)MilkPail", "milking")]
    [InlineData(typeof(Shears), "(T)Shears", "shearing")]
    [InlineData(typeof(Pan), "(T)Pan", "panning")]
    [InlineData(typeof(Wand), "(T)Wand", "using_wand")]
    [InlineData(typeof(GenericTool), "(T)GenericTool", "using_tool")]
    public void EachToolSubclassIsPublishedAsItsOwnDoingWord(Type toolType, string qualifiedItemId, string doing)
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        PutOtherFarmerTool(world, other, toolType, qualifiedItemId);
        other.UsingTool = true;

        BridgeOtherFarmerTarget row = Single(world, out _);

        row.Doing.Should().Be(doing, "the tool subclass in hand decides which activity UsingTool publishes");
        row.CaughtDisplayName.Should().Be("none", "only a fishing rod actively pulling or holding a catch names a fish");
    }

    private static Tool PutOtherFarmerTool(TargetFamilyCompletenessTests.TargetFamilyWorld world, Farmer other, Type toolType, string qualifiedItemId)
    {
        world.PutToolInPackSlot(0, toolType, qualifiedItemId, 0);
        var tool = (Tool)world.Actor.Items[0]!;
        world.Actor.Items[0] = null!;
        while (other.Items.Count == 0) other.Items.Add(null!);
        other.Items[0] = tool;
        typeof(Farmer).GetField("currentToolIndex", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!.SetValue(other, new NetInt(0));
        typeof(Farmer).GetField("netItemStowed", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!.SetValue(other, new NetBool(false));
        return tool;
    }

    [Fact]
    public void FishingRodStatesPublishCastingReelingAndCaughtWithTheFishDisplayName()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        var rod = (FishingRod)PutOtherFarmerTool(world, other, typeof(FishingRod), "(T)FishingRod");
        other.UsingTool = true;

        // Casting: the rod is in use and none of the reeling or catch flags is set.
        Single(world, out _).Doing.Should().Be("fishing");
        Single(world, out _).CaughtDisplayName.Should().Be("none");

        rod.isReeling = true;
        Single(world, out _).Doing.Should().Be("fishing_reeling");
        Single(world, out _).CaughtDisplayName.Should().Be("none");

        // Stale whichFish left by doDoneFishing is invisible while neither catch flag holds.
        rod.isReeling = false;
        rod.whichFish = new ItemMetadata("(O)145", "145", "(O)");
        Single(world, out _).CaughtDisplayName.Should().Be("none", "a stale whichFish is never read without pullingOutOfWater or fishCaught");

        rod.pullingOutOfWater = true;
        BridgeOtherFarmerTarget pulling = Single(world, out _);
        pulling.Doing.Should().Be("fishing_caught");
        pulling.CaughtDisplayName.Should().Be(ExecutionManager.RequireDisplayName("(O)145"));

        rod.pullingOutOfWater = false;
        rod.fishCaught = true;
        BridgeOtherFarmerTarget caught = Single(world, out _);
        caught.Doing.Should().Be("fishing_caught");
        caught.CaughtDisplayName.Should().Be(ExecutionManager.RequireDisplayName("(O)145"));

        // Putting the fish away clears both flags but leaves whichFish stale; the row reads none again.
        rod.fishCaught = false;
        BridgeOtherFarmerTarget done = Single(world, out _);
        done.Doing.Should().Be("fishing");
        done.CaughtDisplayName.Should().Be("none");
    }

    [Fact]
    public void ABodyWithNoFarmerSpritePublishesNotMeasuredForCaughtDisplayNameToo()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId, farmerSprite: false);
        var rod = (FishingRod)PutOtherFarmerTool(world, other, typeof(FishingRod), "(T)FishingRod");
        rod.fishCaught = true;
        rod.whichFish = new ItemMetadata("(O)145", "145", "(O)");
        other.UsingTool = true;

        BridgeOtherFarmerTarget row = Single(world, out _);

        row.Doing.Should().Be(FarmhandTargetDiscovery.OtherFarmerNotMeasured);
        row.CaughtDisplayName.Should().Be(FarmhandTargetDiscovery.OtherFarmerNotMeasured);
    }
}

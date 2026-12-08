using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The on-demand social query, driven against the shipped <see cref="PlayerSocialQuery"/> and a real save's dictionary.
///
/// <para>
/// WHAT THESE CASES PROTECT. The query is the ONLY channel another player's relationship ledger has: `otherFarmers` carries
/// the scene (who stands where, what they wear, which band their stamina is in) and never a points value
/// (`PLAYER_STATE_POLICY`: `on_demand_only`). Three things can go wrong with a read like this, and each has a case here:
/// it can WRITE (creating the zero row it was asked to report), it can answer a name nobody has a record with as if it were
/// a friendship of zero points, and it can answer unbounded so one turn carries a village.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class PlayerSocialQueryTests
{
    private const long ActorId = 1001;
    private const long OtherFarmerId = 1002;
    private const string OtherFarmerName = "Mika";

    [Fact]
    public void ANameNobodyHasARecordWithIsAnsweredAsAMeasuredAbsenceAndWritesNothing()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);

        BridgePlayerSocialQueryResult answer = PlayerSocialQuery.Answer(world.Actor, "Penny", revision: 4);

        answer.Status.Should().Be(PlayerSocialQuery.StatusAnswered);
        BridgePlayerSocialAnswer player = answer.Players.Should().ContainSingle().Subject;
        player.PlayerName.Should().Be(OtherFarmerName);
        player.Relationships.Should().ContainSingle("a named question answers exactly one row, record or not");
        BridgePlayerNpcRelationship relationship = player.Relationships[0];
        relationship.NpcName.Should().Be("Penny");
        relationship.HasRecord.Should().BeFalse("the save holds no entry for a villager this player never met");
        relationship.FriendshipStatus.Should().Be("not_recorded", "an invented `Friendly` would be a friendship nobody formed");
        relationship.FriendshipPoints.Should().Be(0);

        // THE INVARIANT: a read is a read. `TryGetValue` only, so the query cannot change the save it describes.
        other.friendshipData.ContainsKey("Penny").Should().BeFalse("the query must not create the record it reported missing");
    }

    [Fact]
    public void ARecordedVillagerAnswersTheLedgersOwnNumbers()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        other.friendshipData["Penny"] = new Friendship
        {
            Points = 250,
            Status = FriendshipStatus.Dating,
            TalkedToToday = true,
            GiftsToday = 1,
            GiftsThisWeek = 2,
        };

        BridgePlayerNpcRelationship relationship = PlayerSocialQuery
            .Answer(world.Actor, "Penny", revision: 1)
            .Players.Should()
            .ContainSingle()
            .Subject.Relationships.Should()
            .ContainSingle()
            .Subject;

        relationship.HasRecord.Should().BeTrue();
        relationship.FriendshipStatus.Should().Be("Dating", "the engine's own `Friendship.Status` word, unchanged");
        relationship.FriendshipPoints.Should().Be(250);
        relationship.TalkedToToday.Should().BeTrue();
        relationship.GiftsToday.Should().Be(1);
        relationship.GiftsThisWeek.Should().Be(2);
    }

    [Fact]
    public void TheOverviewIsBoundedAndSaysHowManyItDropped()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        int recorded = PlayerSocialQuery.OverviewRelationshipLimit + 4;
        for (int index = 0; index < recorded; index += 1)
            other.friendshipData[$"Villager{index:00}"] = new Friendship { Points = index * 10 };

        BridgePlayerSocialAnswer player = PlayerSocialQuery
            .Answer(world.Actor, npcName: null, revision: 1)
            .Players.Should()
            .ContainSingle()
            .Subject;

        player.Relationships.Should().HaveCount(PlayerSocialQuery.OverviewRelationshipLimit, "the overview is bounded");
        player.Omitted.Should().Be(4, "and every row the bound dropped is counted, so a short list is never a short life");
        // Ordered by points, descending: the villagers this player is closest to come first, and the tie-break is the name.
        player.Relationships.Select(row => row.FriendshipPoints).Should().BeInDescendingOrder();
        player.Relationships[0].NpcName.Should().Be($"Villager{recorded - 1:00}");
    }

    [Fact]
    public void TheOverviewNamesThePublicSpouseAndTheMeasuredAbsenceOfOne()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer married = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        married.spouse.Should().BeNullOrEmpty("the fixture starts unmarried");

        PlayerSocialQuery
            .Answer(world.Actor, npcName: null, revision: 1)
            .Players.Single()
            .Spouse.Should()
            .Be(PlayerSocialQuery.NoSpouse, "`none` is the engine's measured answer for a player with nobody");

        married.spouse = "Penny";
        PlayerSocialQuery
            .Answer(world.Actor, npcName: null, revision: 2)
            .Players.Single()
            .Spouse.Should()
            .Be("Penny", "the engine's own public `Farmer.spouse`, which the game shows to everyone");
    }

    [Fact]
    public void APlayerOnAnotherMapIsNotInTheAnswerBecauseTheyAreNotInTheScene()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        Farmer other = world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);
        other.friendshipData["Penny"] = new Friendship { Points = 40 };
        other.currentLocation = new GameLocation();

        BridgePlayerSocialQueryResult answer = PlayerSocialQuery.Answer(world.Actor, "Penny", revision: 1);

        answer.Status.Should().Be(PlayerSocialQuery.StatusNoOtherPlayer, "nobody else is on this map");
        answer.Players.Should().BeEmpty("and the answer does not reach into another map's save");
    }

    [Fact]
    public void NoOtherPlayerIsAMeasurementRatherThanAnEmptyLedger()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);

        BridgePlayerSocialQueryResult answer = PlayerSocialQuery.Answer(world.Actor, npcName: null, revision: 1);

        // "alone" and "nobody has any friends" are two different facts, and a status is what tells them apart.
        answer.Status.Should().Be(PlayerSocialQuery.StatusNoOtherPlayer);
        answer.Players.Should().BeEmpty();
        answer.Detail.Should().BeNull("this is a reading, not a refusal");
    }

    [Fact]
    public void AnOverviewWithNoRecordsIsAnEmptyListRatherThanAnOmittedPlayer()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer(OtherFarmerName, x: 3, y: 2, id: OtherFarmerId);

        BridgePlayerSocialAnswer player = PlayerSocialQuery
            .Answer(world.Actor, npcName: null, revision: 1)
            .Players.Should()
            .ContainSingle()
            .Subject;

        player.Relationships.Should().BeEmpty("this player has met nobody");
        player.Omitted.Should().Be(0, "and nothing was dropped, which is a different number");
    }
}

using System.Reflection;
using FluentAssertions;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// `accompany_player`'s gate answers about the ADDRESS the walk is sent to, and a person is a subject that moves.
///
/// <para>
/// THE TWO FACTS THE WALK DEPENDS ON, asked of the shipped helper. The caller names a person by the tile it observed
/// them on, and the walk is aimed at that tile - so the gate owes both halves of the question: that the named body is
/// still in this location, and that it is still standing there. A gate that asked only the first walked the body to a
/// tile the player had already stepped off, and the postcondition then reported a reading that moved as
/// `accompany_player_not_adjacent` - a failed walk.
/// </para>
///
/// <para>
/// THE TWO ANSWERS ARE NAMED APART because they are two repairs: a body that left the map cannot be followed at all,
/// while one that stepped off the tile is a stale reading, and its refusal names the tile that body stands on now so the
/// caller's next request is a re-observation rather than a guess.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class AccompanyPlayerGateTests
{
    private const long OtherFarmerId = 4242;

    [Fact]
    public void TheGateAcceptsTheWalkWhileTheNamedPlayerStandsOnTheTileItIsSentTo()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer("Mika", x: 3, y: 2, id: OtherFarmerId);

        Answer(world, targetX: 3, targetY: 2, OtherFarmerId).Should().BeNull(
            "the person the caller named is standing where the walk ends, so the gate owes no refusal");
    }

    [Fact]
    public void TheGateRefusesWhenTheNamedPlayerSteppedOffTheTileAndNamesWhereTheyStandNow()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer("Mika", x: 4, y: 2, id: OtherFarmerId);

        Answer(world, targetX: 3, targetY: 2, OtherFarmerId).Should().NotBeNull(
            "the tile the caller observed holds nobody any more, so walking there would end beside an empty tile");
        Refusal refusal = Answer(world, targetX: 3, targetY: 2, OtherFarmerId)!.Value;
        refusal.ReasonCode.Should().Be(
            "accompany_player_target_moved",
            "a body that is still on this map answered a stale READING, which is not the same fact as a body that left");
        refusal.Evidence.Should().Contain("observed_tile=3,2").And.Contain(
            "live_tile=4,2",
            "the refusal names the tile the person stands on now, so the caller's next request is a re-observation");
    }

    [Fact]
    public void TheGateRefusesWhenTheNamedPlayerIsNoLongerInTheLocation()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer("Mika", x: 4, y: 2, id: OtherFarmerId);

        Refusal refusal = Answer(world, targetX: 4, targetY: 2, OtherFarmerId + 1)!.Value;

        refusal.ReasonCode.Should().Be(
            "accompany_player_target_left",
            "a body that is not in this location cannot be followed from any tile, which the caller must not read as a walk it can retry");
    }

    [Fact]
    public void ThePresenceGateAcceptsAMovedPlayerOnTheSameMapAndRefusesOnlyWhenTheyLeft()
    {
        using var world = TargetFamilyCompletenessTests.TargetFamilyWorld.Create();
        world.StandAt(2, 2);
        world.PlaceOtherFarmer("Mika", x: 18, y: 24, id: OtherFarmerId);

        MethodInfo method = typeof(AccompanyPlayerResolution)
            .GetMethod("IsPresent", BindingFlags.NonPublic | BindingFlags.Static)!;
        ((bool)method.Invoke(null, new object[] { world.Farm, OtherFarmerId.ToString(System.Globalization.CultureInfo.InvariantCulture) })!)
            .Should().BeTrue("dynamic target resolution tracks the player by id within the map");
        ((bool)method.Invoke(null, new object[] { world.Farm, (OtherFarmerId + 1).ToString(System.Globalization.CultureInfo.InvariantCulture) })!)
            .Should().BeFalse("a player who left the map is no longer present");
    }

    /// <summary>One gate answer, as the receipt would publish it.</summary>
    private readonly record struct Refusal(string ReasonCode, string? Evidence);

    /// <summary>The SHIPPED gate the request half hands the seam, asked about one address and one id.</summary>
    private static Refusal? Answer(TargetFamilyCompletenessTests.TargetFamilyWorld world, int targetX, int targetY, long targetId)
    {
        object? answer = typeof(ExecutionManager)
            .GetMethod("DescribeAccompanyPlayerRefusal", BindingFlags.NonPublic | BindingFlags.Static)!
            .Invoke(null, new object[] { world.Farm, targetX, targetY, targetId.ToString(System.Globalization.CultureInfo.InvariantCulture) });
        if (answer is null) return null;
        System.Type refusal = answer.GetType();
        return new Refusal(
            (string)refusal.GetProperty("ReasonCode")!.GetValue(answer)!,
            (string?)refusal.GetProperty("Evidence")!.GetValue(answer));
    }
}

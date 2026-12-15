using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// `use_bomb` is the action that makes a crafted explosive usable: measured `multiplayer-loop-73b4a9ec` day 4 she
/// crafted a Cherry Bomb `(O)286` for 4 copper and 1 coal and the product had no verb that could put one into the
/// world. The engine dispatches those three ids in `Object.placementAction` (`Object.cs:6353-6457`), which lights a
/// fuse rather than detonating, so the decision this unit owes is two questions the Mod must not answer twice:
///
/// <list type="number">
/// <item>may this request be admitted at all - and if not, which of the six named refusals says why; and</item>
/// <item>what did the fuse do - `bomb_detonated` only when the engine's own sprite ran its fuse out, never when the
/// sprite went away by some other route.</item>
/// </list>
///
/// <para>
/// EVERY CASE BELOW IS ONE OF THE SIX REFUSAL CODES OR THE POSTCONDITION, because that is the whole frozen
/// vocabulary of the boundary card: a seventh spelling would be an outcome no reader was promised.
/// </para>
/// </summary>
public sealed class BombBlastPolicyTests
{
    /// <summary>The three ids the engine's placement branch dispatches, and one that it does not.</summary>
    [Theory]
    [InlineData("(O)286", true)]
    [InlineData("(O)287", true)]
    [InlineData("(O)288", true)]
    [InlineData("(O)390", false)]
    [InlineData("", false)]
    public void OnlyTheThreeExplosivesTheEngineDispatchesAreBombs(string qualifiedItemId, bool expected)
    {
        BombBlastPolicy.IsBomb(qualifiedItemId).Should().Be(expected);
    }

    [Fact]
    public void ASlotHoldingSomethingElseIsRefusedBombNotHeld()
    {
        BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(
            BombPlacementRequest.Held("(O)390", slot: 4, mapWidth: 60, mapHeight: 40, tileX: 12, tileY: 10));

        verdict.ReasonCode.Should().Be("bomb_not_held");
        verdict.Evidence.Should().Contain("slot=4").And.Contain("slot_item=(O)390");
    }

    /// <summary>A tile outside the map is not a place a bomb can be put, and it is not the same refusal as a tile the engine refuses.</summary>
    [Theory]
    [InlineData(-1, 10)]
    [InlineData(60, 10)]
    [InlineData(12, -1)]
    [InlineData(12, 40)]
    public void ATileOutsideTheMapIsRefusedBombTargetOutOfMap(int tileX, int tileY)
    {
        BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(
            BombPlacementRequest.Held("(O)286", slot: 0, mapWidth: 60, mapHeight: 40, tileX: tileX, tileY: tileY));

        verdict.ReasonCode.Should().Be("bomb_target_out_of_map");
        verdict.Evidence.Should().Contain($"tile={tileX},{tileY}").And.Contain("map=60x40");
    }

    /// <summary>The engine's own admission is the only answer to "may something stand here", so the Mod passes its verdict through.</summary>
    [Fact]
    public void ATileTheEngineWillNotAcceptAPlacementOnIsRefusedBombTargetNotStandable()
    {
        BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(
            BombPlacementRequest.Held("(O)286", slot: 0, mapWidth: 60, mapHeight: 40, tileX: 12, tileY: 10)
                with { EngineAdmitsPlacement = false });

        verdict.ReasonCode.Should().Be("bomb_target_not_standable");
        verdict.Evidence.Should().Contain("engine_placement_admitted=false");
    }

    [Fact]
    public void AFarmerStandingInTheBlastIsRefusedBombWouldCatchAFarmer()
    {
        BombPlacementRequest request = BombPlacementRequest.Held("(O)286", slot: 0, mapWidth: 60, mapHeight: 40, tileX: 12, tileY: 10) with
        {
            BlastRadiusTiles = 3,
            Occupants = new[] { new BombBlastOccupant(BombBlastOccupantKind.Farmer, "Abigail", 14, 12) },
        };

        BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(request);

        verdict.ReasonCode.Should().Be("bomb_would_catch_a_farmer");
        verdict.Evidence.Should().Contain("farmer=Abigail@14,12");
    }

    [Fact]
    public void ABuildingStandingInTheBlastIsRefusedBombWouldCatchABuilding()
    {
        BombPlacementRequest request = BombPlacementRequest.Held("(O)287", slot: 2, mapWidth: 60, mapHeight: 40, tileX: 12, tileY: 10) with
        {
            BlastRadiusTiles = 5,
            Occupants = new[] { new BombBlastOccupant(BombBlastOccupantKind.Building, "Shed", 16, 10) },
        };

        BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(request);

        verdict.ReasonCode.Should().Be("bomb_would_catch_a_building");
        verdict.Evidence.Should().Contain("building=Shed@16,10");
    }

    /// <summary>A machine is not a building, and it is destroyed the same way: the engine's own `onExplosion` takes it out.</summary>
    [Fact]
    public void AMachineStandingInTheBlastIsRefusedBombWouldCatchABuilding()
    {
        BombPlacementRequest request = BombPlacementRequest.Held("(O)288", slot: 1, mapWidth: 60, mapHeight: 40, tileX: 12, tileY: 10) with
        {
            BlastRadiusTiles = 2,
            Occupants = new[] { new BombBlastOccupant(BombBlastOccupantKind.DestructibleObject, "(BC)21", 13, 11) },
        };

        BombBlastPolicy.CheckTarget(request).ReasonCode.Should().Be("bomb_would_catch_a_building");
    }

    [Fact]
    public void AClearTileInsideTheMapIsAdmitted()
    {
        BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(
            BombPlacementRequest.Held("(O)286", slot: 0, mapWidth: 60, mapHeight: 40, tileX: 12, tileY: 10) with
            {
                BlastRadiusTiles = 3,
            });

        verdict.ReasonCode.Should().BeNull();
    }

    /// <summary>
    /// THE BLAST'S EDGE, both readings from the same lattice: the engine's `explode` bounds every affected tile to
    /// `tile ± radius` (`GameLocation.cs:13377-13482`), so radius and radius+1 are the two numbers the refusal
    /// turns on and a bomb at radius 3 must not catch a farmer four tiles away.
    /// </summary>
    [Fact]
    public void APlayersBoxOnTheBlastEdgeIsStillCoveredAfterItsTileIndexLeavesTheSquare()
    {
        BombBlastPolicy.Covers(targetX: 33, targetY: 42, blastRadiusTiles: 3, tileX: 29, tileY: 42).Should().BeFalse();
        BombBlastPolicy.CoversBox(targetX: 33, targetY: 42, blastRadiusTiles: 3, left: 1894, top: 2704, width: 48, height: 32)
            .Should().BeTrue("the box spans x=1894..1942 and the blast starts at x=1920");
        BombBlastPolicy.CoversBox(targetX: 33, targetY: 42, blastRadiusTiles: 3, left: 1864, top: 2704, width: 48, height: 32)
            .Should().BeFalse("at the tile centre the box ends at x=1912, left of the blast");
    }

    [Theory]
    [InlineData(3, 3, true)]
    [InlineData(-3, -3, true)]
    [InlineData(3, 4, false)]
    [InlineData(4, 3, false)]
    public void TheBlastCoversTheSquareOfItsRadiusAndNotOneTileBeyond(int dx, int dy, bool covered)
    {
        BombBlastPolicy.Covers(targetX: 12, targetY: 10, blastRadiusTiles: 3, tileX: 12 + dx, tileY: 10 + dy)
            .Should().Be(covered);
    }

    /// <summary>The card's admission order, in one case: a name the pack does not hold beats a tile outside the map.</summary>
    [Fact]
    public void TheEarliestRefusalInTheCardOrderWins()
    {
        BombBlastPolicy.CheckTarget(
                BombPlacementRequest.Held("(O)390", slot: 4, mapWidth: 60, mapHeight: 40, tileX: -5, tileY: 10))
            .ReasonCode.Should().Be("bomb_not_held");
        BombBlastPolicy.CheckTarget(
                BombPlacementRequest.Held("(O)286", slot: 0, mapWidth: 60, mapHeight: 40, tileX: -5, tileY: 10) with { EngineAdmitsPlacement = false })
            .ReasonCode.Should().Be("bomb_target_out_of_map");
        BombBlastPolicy.CheckTarget(
                BombPlacementRequest.Held("(O)286", slot: 0, mapWidth: 60, mapHeight: 40, tileX: 12, tileY: 10) with
                {
                    EngineAdmitsPlacement = false,
                    Occupants = new[]
                    {
                        new BombBlastOccupant(BombBlastOccupantKind.Building, "Shed", 12, 10),
                        new BombBlastOccupant(BombBlastOccupantKind.Farmer, "Abigail", 12, 11),
                    },
                })
            .ReasonCode.Should().Be("bomb_target_not_standable");
    }

    [Fact]
    public void AFuseThatRanOutIsBombDetonatedWithWhatTheBlastTook()
    {
        BombFuseSettlement settlement = BombBlastPolicy.Settle(
            BombFuseObservation.At(BombFuseOutcome.FuseCompleted, fuseElapsedMs: 2417, destroyedObjects: 2));

        settlement.State.Should().Be(ExecutionState.Succeeded);
        settlement.ReasonCode.Should().Be("bomb_detonated");
        settlement.Evidence.Should().Contain("fuse_ms=2417").And.Contain("destroyed_objects=2");
        settlement.Evidence.Should().Contain("settled_by=engine_flag:");
    }

    /// <summary>The evidence keys are the action's, in the action's order, and the walk is not among them.</summary>
    [Fact]
    public void TheCompletionEvidenceCarriesExactlyTheActionsKeySet()
    {
        BombFuseSettlement settlement = BombBlastPolicy.Settle(
            BombFuseObservation.At(BombFuseOutcome.FuseCompleted, fuseElapsedMs: 2417, destroyedObjects: 2));

        string[] keys = settlement.Evidence
            .Split(';')
            .Select(field => field[..field.IndexOf('=')])
            .ToArray();

        keys.Should().Equal(
            "location",
            "tile",
            "qualified_item_id",
            "fuse_ms",
            "blast_radius_tiles",
            "destroyed_objects",
            "stamina_before",
            "stamina_after",
            "health_before",
            "health_after",
            "escape_blocked",
            "stop_requested_during_fuse",
            "other_farmer_entered_during_fuse",
            "settled_by");
    }

    /// <summary>An empty floor is a real outcome: zero destroyed is a count, not a failure.</summary>
    [Fact]
    public void AFuseThatRanOutOnAnEmptyFloorDetonatesWithZeroDestroyed()
    {
        BombFuseSettlement settlement = BombBlastPolicy.Settle(
            BombFuseObservation.At(BombFuseOutcome.FuseCompleted, fuseElapsedMs: 2401, destroyedObjects: 0));

        settlement.State.Should().Be(ExecutionState.Succeeded);
        settlement.Evidence.Should().Contain("destroyed_objects=0");
    }

    /// <summary>
    /// The one thing this action must never do: call an interrupted fuse a detonation. The engine removes a bomb's
    /// sprite both when its fuse runs out (`TemporaryAnimatedSprite.cs:1955-2062`) and when something takes the
    /// sprite away, so "gone" alone is not "detonated" - the sprite's own loop counter is.
    /// </summary>
    [Fact]
    public void AFuseRemovedBeforeItRanOutIsBombFuseInterrupted()
    {
        BombFuseSettlement settlement = BombBlastPolicy.Settle(
            BombFuseObservation.At(BombFuseOutcome.SpriteRemovedEarly, fuseElapsedMs: 800, destroyedObjects: 0));

        settlement.State.Should().Be(ExecutionState.Rejected);
        settlement.ReasonCode.Should().Be("bomb_fuse_interrupted");
        settlement.Evidence.Should().Contain("settled_by=engine_flag:");
    }

    /// <summary>Leaving the map takes the sprite out of view, which is not an explosion.</summary>
    [Fact]
    public void AFuseLostWithTheLocationIsBombFuseInterrupted()
    {
        BombBlastPolicy.Settle(BombFuseObservation.At(BombFuseOutcome.LocationLost, fuseElapsedMs: 1200, destroyedObjects: 0))
            .ReasonCode.Should().Be("bomb_fuse_interrupted");
    }

    /// <summary>A lookout that ran out measured nothing, so the outcome is `Uncertain` and says so rather than claiming either verdict.</summary>
    [Fact]
    public void ALookoutThatRanOutIsUncertainAndSaysWhatItDidNotSee()
    {
        BombFuseSettlement settlement = BombBlastPolicy.Settle(
            BombFuseObservation.At(BombFuseOutcome.LookoutExpired, fuseElapsedMs: 15000, destroyedObjects: 0));

        settlement.State.Should().Be(ExecutionState.Uncertain);
        settlement.ReasonCode.Should().Be("bomb_fuse_interrupted");
        settlement.Evidence.Should().Contain("settled_by=engine_flag:lookout_expired");
    }
}

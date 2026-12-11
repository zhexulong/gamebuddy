using System;
using System.Collections.Generic;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Handlers;
using StardewValley;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A SELF-WALKED tool action earns the same clear-approach walk a plain move does.
///
/// <para>
/// Measured `multiplayer-loop-dd3a784b`: a farmhand standing at (45,9) issued <c>cut_weeds(53,18)</c> and was answered
/// <c>no_reachable_approach</c> seventeen consecutive times without moving, until she abandoned the action for
/// <c>move_to_tile</c> - which walked the very same world. `multiplayer-loop-13221e7b` repeated the shape twelve times as
/// <c>till_soil:no_standing_tile:unreachable</c>. The tool leg answered "no reachable standing tile" and stopped; only the
/// move action knew what to do about it - walk to the blocker's <c>stand_at</c> tile and stop there, because clearing costs
/// a tool and a decision that belongs to the caller.
/// </para>
///
/// <para>
/// The world is a one-tile corridor on the headless farm: walls on every row but <c>y=3</c>, the actor at its west end, a
/// stone blocking the corridor and the weed the request names beyond it. <c>break_rock</c> declares it clears a stone, so
/// every word asserted below was printed by the producer that owns it rather than by a table written here.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class ToolApproachClearStepTests
{
    private const int CorridorRow = 3;
    private const int ActorX = 2;
    private const int BlockerX = 4;
    private const int WeedX = 7;

    /// <summary>
    /// THE CASE THE PLAN WAS OPENED FOR. The weed's ring is free and unwalkable-to, and one priced stone stands between
    /// the actor and it - so the request walks to the stone's <c>stand_at</c> tile instead of refusing where she stands.
    /// Red before this change: the receipt was <c>no_reachable_approach:7:3</c> and the body never moved, which is the
    /// seventeen-step loop the run measured.
    /// </summary>
    [Fact]
    public void AWeedBehindAClearableBlockerIsWalkedTowardsInsteadOfRefusedInPlace()
    {
        using CorridorWorld corridor = CorridorWorld.Create();
        corridor.World.PlaceRock(BlockerX, CorridorRow, durability: 1);
        corridor.World.PlaceWeed(WeedX, CorridorRow);
        corridor.World.StandAt(ActorX, CorridorRow);

        LocalExecutionReceipt receipt = Request(
            corridor.World.NewExecutionManager("cut_weeds"), "tool_clear_step_1", "cut_weeds", WeedX, CorridorRow, corridor.WeedTargetId());

        receipt.State.Should().Be(
            ExecutionState.Accepted,
            $"the stone is clearable, so there is a step to take and a walk to it: {receipt.ReasonCode};{receipt.Evidence}");
        receipt.ReasonCode.Should().Be("accepted");
        receipt.Evidence.Should().Contain("clear_step_approach=true", "the receipt says which walk this is");
        receipt.Evidence.Should().Contain(
            $"clear_step=rock@{BlockerX},{CorridorRow}",
            "the blocker is named in the clearing search's own word for it - `rock` is what a stone costs to clear");
        receipt.Evidence.Should().Contain(
            $"stand_at={BlockerX - 1},{CorridorRow}",
            "and where she must stand to swing at it, from the same first-step resolution the move action walks to");
        receipt.Evidence.Should().Contain(
            $"requested={WeedX},{CorridorRow}",
            "the walk ends short of the weed, so the receipt has to name the request it serves");
    }

    /// <summary>
    /// THE CONTROL THAT KEEPS THE REFUSAL HONEST. A bush blocks a body and no priced tool removes it, so there is no step
    /// to take and the refusal keeps the code this world already answers with. A version of this change that walked at
    /// every walled ring would be the "clear it anyway" advice the whole clearing surface exists to avoid.
    /// </summary>
    [Fact]
    public void ATargetNoClearOpensKeepsTheExistingRefusal()
    {
        using CorridorWorld corridor = CorridorWorld.Create();
        PlaceBush(corridor, BlockerX, CorridorRow);
        corridor.World.PlaceWeed(WeedX, CorridorRow);
        corridor.World.StandAt(ActorX, CorridorRow);

        LocalExecutionReceipt receipt = Request(
            corridor.World.NewExecutionManager("cut_weeds"), "tool_clear_step_bush", "cut_weeds", WeedX, CorridorRow, corridor.WeedTargetId());

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be(
            "no_cuttable_blocker:bush",
            "nothing we publish removes a bush, so the refusal names what stands there instead of a step");
        receipt.Evidence.Should().NotContain(
            "clear_step_approach=true",
            "nothing was walked, so nothing may claim a clear-approach walk");
    }

    /// <summary>
    /// THE ARRIVAL, through the tool action's own slots. The walk stops at <c>stand_at</c>, the blocker is still there,
    /// and the terminal names both the refusal and the action that clears it - <c>clears_with</c> comes from the published
    /// clearing surface, so this is the same derivation the <c>move_to_tile</c> arrival reports, reaching a tool action.
    /// </summary>
    [Fact]
    public void TheArrivalAtTheBlockerReportsClearStepBlockedAndWhatClearsIt()
    {
        using CorridorWorld corridor = CorridorWorld.Create();
        corridor.World.PlaceRock(BlockerX, CorridorRow, durability: 1);
        corridor.World.PlaceWeed(WeedX, CorridorRow);
        corridor.World.StandAt(ActorX, CorridorRow);
        ExecutionManager manager = corridor.World.NewExecutionManager("cut_weeds");

        Request(manager, "tool_clear_step_arrival", "cut_weeds", WeedX, CorridorRow, corridor.WeedTargetId()).State
            .Should().Be(ExecutionState.Accepted);

        corridor.World.StandAt(BlockerX - 1, CorridorRow);
        manager.Update();

        LocalExecutionReceipt settled = Request(manager, "tool_clear_step_arrival", "cut_weeds", WeedX, CorridorRow, corridor.WeedTargetId());

        settled.State.Should().Be(ExecutionState.Failed, settled.Evidence);
        settled.ReasonCode.Should().Be(StardewBodyController.ClearStepBlockedReasonCode);
        settled.Evidence.Should().Contain(
            $"blocker_occupant=stone@{BlockerX},{CorridorRow}",
            "the engine's own name for what stood there, at the tile it stood on");
        settled.Evidence.Should().Contain(
            "clears_with=break_rock(",
            "the action that declares it clears a stone, read from the published clearing surface rather than a second table");
        settled.Evidence.Should().Contain(
            $"stand_at={BlockerX - 1},{CorridorRow}",
            "and the tile to swing from, so the next plan does not have to re-derive it");
    }

    /// <summary>
    /// A bush where the engine stores one, at the size whose own bounding box is exactly its tile
    /// (<c>Bush.getBoundingBox</c>, Bush.cs:300-304 - sizes 1 and 2 reach a tile further east).
    /// </summary>
    private static void PlaceBush(CorridorWorld corridor, int x, int y) =>
        corridor.World.Farm.largeTerrainFeatures.Add(new StardewValley.TerrainFeatures.Bush(new(x, y), 0, corridor.World.Farm));

    /// <summary>
    /// The request as a plan compiles it - naming the identity the observation published - through the handler the
    /// production router dispatches to.
    /// </summary>
    internal static LocalExecutionReceipt Request(ExecutionManager manager, string requestId, string action, int x, int y, string expectedTargetId)
    {
        var request = WireExecutionRequest.From(
            requestId,
            action,
            new BridgeExecutionArgs { X = x, Y = y, Slot = 0, ExpectedTargetId = expectedTargetId },
            idempotencyKey: $"{requestId}_idem",
            deadlineMs: DateTimeOffset.UtcNow.AddSeconds(30).ToUnixTimeMilliseconds());
        IFarmhandActionHandler handler = new ResourceToolActionHandler(manager);
        return handler.Execute(request, manager);
    }

    /// <summary>
    /// The headless farm with one walkable corridor on row <see cref="CorridorRow"/>, a scythe in the pack and nothing
    /// else placed.
    ///
    /// <para>
    /// It owns the floor-path table as well as the world, because every collision question about a tile carrying an
    /// OBJECT walks `Object.isPassable` into `Flooring.GetFloorPathItemLookup` (Object.cs:6082, :2851) - and
    /// <see cref="TargetFamilyWorld"/> seeds every `Game1` static a walk reads except that one. A test that relied on
    /// another fixture having seeded it passed or threw depending on what ran first.
    /// </para>
    /// </summary>
    internal sealed class CorridorWorld : IDisposable
    {
        private readonly IDictionary<string, StardewValley.GameData.FloorsAndPaths.FloorPathData>? floorPathDataBefore;
        private readonly object? floorPathLookupBefore;

        private CorridorWorld()
        {
            this.floorPathDataBefore = Game1.floorPathData;
            this.floorPathLookupBefore = FloorPathItemLookupField().GetValue(null);
            Game1.floorPathData = new Dictionary<string, StardewValley.GameData.FloorsAndPaths.FloorPathData>(StringComparer.Ordinal);
            FloorPathItemLookupField().SetValue(null, null);

            this.World = TargetFamilyWorld.Create();
            for (int x = 0; x < 16; x++)
            {
                for (int y = 0; y < 16; y++)
                {
                    if (y != CorridorRow)
                        this.World.MakeWall(x, y);
                }
            }

            this.World.PutToolInPackSlot(0, typeof(StardewValley.Tools.MeleeWeapon), "(W)47", upgradeLevel: 0);
        }

        internal TargetFamilyWorld World { get; }

        internal static CorridorWorld Create() => new();

        /// <summary>
        /// The id the frame publishes for the weed this corridor holds - read from the PRODUCER's own builder rather than
        /// rebuilt here, so the request carries the identity a real plan would have copied out of an observation. The
        /// discovery that publishes <c>weedTargets</c> withholds a target nobody can stand beside, which is exactly this
        /// fixture's shape, so the builder is the authority that answers.
        /// </summary>
        internal string WeedTargetId() => ExecutionManager.PublishedBlockerTargetId(this.World.Actor, "weed", WeedX, CorridorRow)!;

        /// <summary>`Flooring`'s process-wide cache of `itemId -> flooring`, built lazily from `Game1.floorPathData`.</summary>
        private static FieldInfo FloorPathItemLookupField() => typeof(StardewValley.TerrainFeatures.Flooring)
            .GetField("_FloorPathItemLookup", BindingFlags.NonPublic | BindingFlags.Static)!;

        public void Dispose()
        {
            this.World.Dispose();
            Game1.floorPathData = this.floorPathDataBefore!;
            FloorPathItemLookupField().SetValue(null, this.floorPathLookupBefore);
        }
    }
}

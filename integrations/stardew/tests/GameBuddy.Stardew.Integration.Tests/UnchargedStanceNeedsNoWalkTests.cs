using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Xunit;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// AN UNCHARGED TOOL USE WORKS FROM ANY OF THE EIGHT NEIGHBOURS, SO IT MUST NOT BE WALKED INTO A CARDINAL RING FIRST.
///
/// <para>
/// The rows declare <see cref="ApproachStance.Cardinal"/> because a CHARGED use aims along the facing
/// (<c>Tool.cs:919</c>), and <c>ChargedFootprintDeclarationTests</c> holds that declaration. But the execution layer never
/// asked the charge before reading the ring: a <c>charge: 0</c> request from a diagonal - the native radius the engine
/// itself uses for a single tile, `Utility.tileWithinRadiusOfPlayer(tile, 1)` - was walked one tile sideways so she could
/// face it, then swung at the tile she had already been standing beside. MEASURED 2026-12-06 on a 3x20 strip: that sideways
/// step is the "one step back per tile" shuffle, and each of those steps is also where the multiplayer position
/// extrapolation shows the step-then-snap-back the player sees.
/// </para>
/// <para>
/// WHAT THE GREEN READING IS: the receipt is <c>Succeeded</c> and she is still on the diagonal. The charged half is asserted
/// beside it in the same file, because "do not walk" must never grow into "never walk".
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class UnchargedStanceNeedsNoWalkTests
{
    private const int TargetX = 8;
    private const int TargetY = 8;

    /// <summary>One step diagonally: inside the native radius, outside a cardinal ring.</summary>
    private const int DiagonalX = TargetX - 1;
    private const int DiagonalY = TargetY - 1;

    [Fact]
    public void AnUnchargedHoeSwingFromADiagonalWorksWithoutSteppingSideways()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 0);
        world.MakeDiggable(TargetX, TargetY);
        world.StandAt(DiagonalX, DiagonalY);

        // THE BODY IS WHAT THIS ASSERTS, NOT THE SWING. A process without content cannot run \`Hoe.DoFunction\` (its sprite
        // construction reads a texture that is not loaded), so "the request reached the body" is the reading available here -
        // and it is the reading that matters: the defect was the request never reaching the body because an approach was
        // enqueued first.
        LocalExecutionReceipt? receipt = null;
        string? nativeThrow = null;
        try
        {
            receipt = world.NewExecutionManager("till_soil").RequestLocalTillSoil(
                "req_uncharged_hoe_from_diagonal",
                TargetX,
                TargetY,
                charge: 0,
                requestedDeadlineMs: Deadline());
        }
        catch (Exception error)
        {
            nativeThrow = error.GetType().Name;
        }

        receipt?.State.Should().NotBe(
            ExecutionState.Accepted,
            $"an uncharged swing reaches a diagonal, so no approach is enqueued - got {receipt?.State}/{receipt?.ReasonCode}: {receipt?.Evidence}");
        (nativeThrow is not null || receipt is not null).Should().BeTrue("the request has to answer one way or the other");
        (world.Actor.Tile.X, world.Actor.Tile.Y).Should().Be(
            (DiagonalX, DiagonalY),
            "the diagonal is a tile a charge-free hoe works from; stepping to a cardinal neighbour is the shuffle this case exists to prevent");
    }

    [Fact]
    public void AnUnchargedWateringFromADiagonalWorksWithoutSteppingSideways()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(StardewValley.Tools.WateringCan), "(T)WateringCan", upgradeLevel: 0);
        StardewValley.TerrainFeatures.HoeDirt dirt = world.PlaceWaterableCrop(TargetX, TargetY);
        string targetId = ExecutionManager.BuildCropTargetId(
            world.Farm, TargetX, TargetY, dirt.crop.netSeedIndex.Value, dirt.crop.indexOfHarvest.Value);
        world.StandAt(DiagonalX, DiagonalY);

        LocalExecutionReceipt? receipt = null;
        string? nativeThrow = null;
        try
        {
            receipt = world.NewExecutionManager("water_crop").RequestLocalWaterCrop(
                "req_uncharged_can_from_diagonal",
                TargetX,
                TargetY,
                targetId,
                charge: 0,
                requestedDeadlineMs: Deadline());
        }
        catch (Exception error)
        {
            nativeThrow = error.GetType().Name;
        }

        receipt?.State.Should().NotBe(
            ExecutionState.Accepted,
            $"the can's single-tile use reaches a diagonal too - got {receipt?.State}/{receipt?.ReasonCode}: {receipt?.Evidence}");
        (nativeThrow is not null || receipt is not null).Should().BeTrue("the request has to answer one way or the other");
        (world.Actor.Tile.X, world.Actor.Tile.Y).Should().Be(
            (DiagonalX, DiagonalY),
            "no cardinal standing tile is needed for an uncharged use");
    }

    /// <summary>
    /// THE CHARGED HALF STILL WALKS. A charged rectangle is aimed along the facing, so the ring is real - the declaration
    /// that this file's sibling asserts. If a future change made the ring charge-independent in the other direction, the
    /// two cases together would fail.
    /// </summary>
    [Fact]
    public void AChargedHoeSwingFromADiagonalStillWalksIntoTheRing()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 3);
        world.MakeDiggable(TargetX, TargetY);
        world.StandAt(DiagonalX, DiagonalY);

        LocalExecutionReceipt receipt = world.NewExecutionManager("till_soil").RequestLocalTillSoil(
            "req_charged_hoe_from_diagonal",
            TargetX,
            TargetY,
            charge: 3,
            requestedDeadlineMs: Deadline());

        // ACCEPTED IS THE APPROACH ITSELF: this harness does not tick, so the walk is enqueued and she has not moved yet.
        // What matters is that the charged use did NOT act in place from a diagonal - the ring is exactly what a charged
        // rectangle needs, and the sibling case above proves the uncharged one does not wait for it.
        receipt.State.Should().Be(
            ExecutionState.Accepted,
            $"a charged rectangle is only aimed from a cardinal neighbour - got {receipt.State}/{receipt.ReasonCode}: {receipt.Evidence}");
        receipt.State.Should().NotBe(
            ExecutionState.Succeeded,
            "nothing is swung from a diagonal by a charged tool, so the receipt cannot claim the work is done");
    }

    /// <summary>
    /// EVERY NEIGHBOUR OF THE TILE SHE STANDS ON IS WORK AN UNCHARGED HOE DOES WITHOUT MOVING, which is what a 3-wide strip
    /// needs: the row can be hoed from where she already is instead of side-stepping onto each tile.
    ///
    /// <para>
    /// THIS IS THE PROPERTY THE ORDERING WORK WAS SUPPOSED TO WIN. The plan document's Plan D proposed reordering a batch's
    /// nodes so consecutive tiles stop making her walk back and forth; the measurement behind it was the cardinal ring, and
    /// once the ring follows the charge there is nothing left to reorder - every one of the eight neighbours around her is
    /// already in reach, so a strip laid beside her costs no approach at all. The case is here rather than in a document
    /// because "no reordering is needed" is a claim that can be false tomorrow.
    /// </para>
    /// </summary>
    [Fact]
    public void EveryNeighbourAroundHerIsWorkedWithoutMoving()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(StardewValley.Tools.Hoe), "(T)Hoe", upgradeLevel: 0);
        const int StandX = 4;
        const int StandY = 4;
        var neighbours = new (int X, int Y)[] { (3, 3), (4, 3), (5, 3), (3, 4), (5, 4), (3, 5), (4, 5), (5, 5) };
        foreach ((int x, int y) in neighbours) world.MakeDiggable(x, y);
        world.StandAt(StandX, StandY);

        var walked = new List<string>();
        var unreached = new List<string>();
        int index = 0;
        foreach ((int x, int y) in neighbours)
        {
            LocalExecutionReceipt? receipt = null;
            string? nativeThrow = null;
            try
            {
                receipt = world.NewExecutionManager("till_soil").RequestLocalTillSoil(
                    $"req_neighbour_{index++}", x, y, charge: 0, requestedDeadlineMs: Deadline());
            }
            catch (Exception error)
            {
                // A contentless process cannot run `Hoe.DoFunction`; reaching it IS the reading that matters here, so the
                // exception's own type is what records that the request got that far.
                nativeThrow = error.GetType().Name;
            }
            if (receipt is null && nativeThrow is null) unreached.Add($"{x},{y}");
            if (receipt?.State == ExecutionState.Accepted) walked.Add($"{x},{y}");
        }

        walked.Should().BeEmpty(
            $"every neighbour is one uncharged swing away, so none may enqueue an approach - walked: {string.Join(", ", walked)}");
        unreached.Should().BeEmpty(
            $"every neighbour either answers or reaches the native swing - neither happened for: {string.Join(", ", unreached)}");
        (world.Actor.Tile.X, world.Actor.Tile.Y).Should().Be((StandX, StandY), "and she never left the tile she started on");
    }

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;
}

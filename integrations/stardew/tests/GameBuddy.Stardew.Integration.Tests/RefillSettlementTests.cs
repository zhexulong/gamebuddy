using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE RULE A LANDED REFILL IS GRADED BY, which is the half of this action that can be proven without a refillable tile.
///
/// <para>
/// The accepting half of `refill_watering_can` needs a tile where `GameLocation.CanRefillWateringCanOnTile` is true, and every route to
/// one reads synthesised content or map data (a well/fish-pond building, a `Water`/`WaterSource` tile property) - the batches handbook
/// records that as the remaining fixture gap (`design/handbook/tool-swing-migration-batches.md`, section 12). So the decision itself is
/// tested here, and the engine's landing is a live receipt's job, exactly as for the other three migrated tool actions.
/// </para>
/// </summary>
public sealed class RefillSettlementTests
{
    [Theory]
    [InlineData(0, 40, 40, true, ExecutionState.Succeeded, RefillSettlement.Refilled)]
    [InlineData(39, 40, 40, true, ExecutionState.Succeeded, RefillSettlement.Refilled)]
    [InlineData(10, 20, 40, true, ExecutionState.Uncertain, RefillSettlement.Unavailable)]
    [InlineData(10, 40, 40, false, ExecutionState.Uncertain, RefillSettlement.Unavailable)]
    [InlineData(-1, 40, 40, true, ExecutionState.Uncertain, RefillSettlement.Unavailable)]
    public void TheVerdictIsTheFourReadingsAndNothingElse(
        int waterBefore,
        int waterAfter,
        int waterMax,
        bool canStillInHand,
        ExecutionState state,
        string reasonCode)
    {
        (ExecutionState actualState, string actualReason) = RefillSettlement.Verdict(waterBefore, waterAfter, waterMax, canStillInHand);

        actualState.Should().Be(state, "a can that came back full, in the hand the request put it in, is what the terminal reports");
        actualReason.Should().Be(reasonCode, "the reason code names the clause the reading answered");
    }

    [Theory]
    [InlineData(40, 40)]
    [InlineData(41, 39)]
    public void ACanThatWasAlreadyFullIsNotARefill(int waterBefore, int waterAfter)
    {
        (ExecutionState state, string reason) = RefillSettlement.Verdict(waterBefore, waterAfter, 40, canStillInHand: true);

        state.Should().Be(
            ExecutionState.Uncertain,
            "the handler refuses an already-full can before it lights a swing, so a settle that sees one has not observed the use: " + reason);
    }
}

using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE RULE A LANDED SCYTHE SWING IS GRADED BY. The engine runs the whole arc itself (seven `MeleeWeapon.DoDamage` evaluations per swing,
/// `MeleeWeapon.cs:1246-1305`, `Farmer.cs:6599-6611`), so the rule reads the arc after those frames rather than a single aimed tile.
/// </summary>
public sealed class ScytheSweepSettlementTests
{
    [Theory]
    [InlineData(3, true, true, ExecutionState.Succeeded, ScytheSweepSettlement.Cut)]
    [InlineData(2, true, false, ExecutionState.PartiallySucceeded, ScytheSweepSettlement.Partial)]
    [InlineData(1, false, true, ExecutionState.PartiallySucceeded, ScytheSweepSettlement.Partial)]
    [InlineData(0, false, false, ExecutionState.Uncertain, ScytheSweepSettlement.Unavailable)]
    public void TheVerdictIsTheThreeReadingsAndNothingElse(
        int changedCount,
        bool namedMoved,
        bool everySweepableMoved,
        ExecutionState state,
        string reasonCode)
    {
        (ExecutionState actualState, string actualReason) = ScytheSweepSettlement.Verdict(changedCount, namedMoved, everySweepableMoved);

        actualState.Should().Be(state, "a sweep is graded by what its arc changed, not by what one tile was asked for");
        actualReason.Should().Be(reasonCode, "the reason code names the clause the reading answered");
    }

    [Fact]
    public void ASweepThatChangedNothingIsNeverAPartial()
    {
        (ExecutionState state, string reason) = ScytheSweepSettlement.Verdict(changedCount: 0, namedMoved: true, everySweepableMoved: true);

        state.Should().Be(
            ExecutionState.Uncertain,
            "a partial means the arc did some of its work; an arc that changed nothing did none of it: " + reason);
    }
}

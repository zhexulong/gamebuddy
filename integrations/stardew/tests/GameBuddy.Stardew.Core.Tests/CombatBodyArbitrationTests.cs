using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

public sealed class CombatBodyArbitrationTests
{
    [Theory]
    [InlineData(CombatBodySlotKind.Navigate, CombatBodyPriorityBand.DeliberateWork)]
    [InlineData(CombatBodySlotKind.Travel, CombatBodyPriorityBand.DeliberateWork)]
    [InlineData(CombatBodySlotKind.Active, CombatBodyPriorityBand.DeliberateWork)]
    [InlineData(CombatBodySlotKind.ToolApproach, CombatBodyPriorityBand.DeliberateWork)]
    [InlineData(CombatBodySlotKind.MountTransport, CombatBodyPriorityBand.DeliberateWork)]
    [InlineData(CombatBodySlotKind.BusRide, CombatBodyPriorityBand.DeliberateWork)]
    [InlineData(CombatBodySlotKind.DayAdvance, CombatBodyPriorityBand.DeliberateWork)]
    [InlineData(CombatBodySlotKind.Pet, CombatBodyPriorityBand.AtomicCommit)]
    [InlineData(CombatBodySlotKind.AnimalProduct, CombatBodyPriorityBand.AtomicCommit)]
    [InlineData(CombatBodySlotKind.ToolSwing, CombatBodyPriorityBand.AtomicCommit)]
    [InlineData(CombatBodySlotKind.ItemUse, CombatBodyPriorityBand.AtomicCommit)]
    [InlineData(CombatBodySlotKind.Fishing, CombatBodyPriorityBand.AtomicCommit)]
    [InlineData(CombatBodySlotKind.ItemPickup, CombatBodyPriorityBand.AtomicCommit)]
    [InlineData(CombatBodySlotKind.PedestalTaking, CombatBodyPriorityBand.AtomicCommit)]
    [InlineData(CombatBodySlotKind.ContainerLock, CombatBodyPriorityBand.AtomicCommit)]
    [InlineData(CombatBodySlotKind.BombFuse, CombatBodyPriorityBand.SurvivalHazard)]
    [InlineData(CombatBodySlotKind.HazardEvade, CombatBodyPriorityBand.SurvivalHazard)]
    [InlineData(CombatBodySlotKind.TerminalWorldOrUser, CombatBodyPriorityBand.TerminalWorldOrUser)]
    public void EverySlotHasItsDeclaredBand(CombatBodySlotKind slot, CombatBodyPriorityBand band)
    {
        CombatBodyArbitration.BandOf(slot).Should().Be(band);
    }

    [Fact]
    public void AtomicCommitWaitsForHigherBandsWhenItIsNotCancelSafe()
    {
        CombatBodyClaim holder = CombatBodyArbitration.ClaimFor(CombatBodySlotKind.ToolSwing, cancelSafe: false);
        foreach (CombatBodySlotKind requester in new[]
                 {
                     CombatBodySlotKind.BombFuse, CombatBodySlotKind.HazardEvade, CombatBodySlotKind.Navigate,
                     CombatBodySlotKind.Active, CombatBodySlotKind.ToolApproach,
                 })
        {
            CombatBodyArbitration.ArbitrateOwnership(CombatBodyArbitration.ClaimFor(requester), holder)
                .Should().Be(CombatBodyArbitrationDecision.WaitAtomic);
        }
    }

    [Fact]
    public void SurvivalHazardPreemptsDeliberateWorkButNotAnAtomicCommit()
    {
        CombatBodyClaim evade = CombatBodyArbitration.ClaimFor(CombatBodySlotKind.HazardEvade);
        foreach (CombatBodySlotKind holder in new[]
                 {
                     CombatBodySlotKind.Navigate, CombatBodySlotKind.Travel, CombatBodySlotKind.Active,
                     CombatBodySlotKind.ToolApproach, CombatBodySlotKind.DayAdvance,
                     CombatBodySlotKind.MountTransport, CombatBodySlotKind.BusRide,
                 })
        {
            CombatBodyArbitration.ArbitrateOwnership(evade, CombatBodyArbitration.ClaimFor(holder))
                .Should().Be(CombatBodyArbitrationDecision.Preempt, $"evade must beat {holder}");
        }
        CombatBodyArbitration.ArbitrateOwnership(evade, CombatBodyArbitration.ClaimFor(CombatBodySlotKind.ToolSwing))
            .Should().Be(CombatBodyArbitrationDecision.Reject, "an atomic commit is not preempted by a cancel-safe path");
    }

    [Fact]
    public void BombFuseBeatsHazardEvadeAndHazardEvadeNeverBeatsBombFuse()
    {
        CombatBodyClaim fuse = CombatBodyArbitration.ClaimFor(CombatBodySlotKind.BombFuse);
        CombatBodyClaim evade = CombatBodyArbitration.ClaimFor(CombatBodySlotKind.HazardEvade);
        CombatBodyArbitration.ArbitrateOwnership(fuse, evade).Should().Be(CombatBodyArbitrationDecision.Preempt);
        CombatBodyArbitration.ArbitrateOwnership(evade, fuse).Should().Be(CombatBodyArbitrationDecision.Reject);
    }

    [Fact]
    public void StopPreemptsWorkAndHazardEvadeButFreezesBombFuseSafetyFinish()
    {
        CombatBodyClaim stop = CombatBodyArbitration.ExternalClaim(CombatBodyArbitration.StopState);
        CombatBodyArbitration.ArbitrateOwnership(stop, CombatBodyArbitration.ClaimFor(CombatBodySlotKind.HazardEvade))
            .Should().Be(CombatBodyArbitrationDecision.Preempt);
        CombatBodyArbitration.ArbitrateOwnership(stop, CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Navigate))
            .Should().Be(CombatBodyArbitrationDecision.Preempt);
        CombatBodyArbitration.ArbitrateOwnership(stop, CombatBodyArbitration.ClaimFor(CombatBodySlotKind.BombFuse))
            .Should().Be(CombatBodyArbitrationDecision.WaitAtomic);
    }

    [Fact]
    public void HigherBandRequestsAreRejectedAndTheWholeMatrixIsTotal()
    {
        foreach (CombatBodySlotKind slot in Enum.GetValues<CombatBodySlotKind>())
        {
            CombatBodyClaim holder = CombatBodyArbitration.ClaimFor(slot);
            CombatBodyArbitration.ArbitrateOwnership(
                CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Navigate), holder)
                .Should().NotBe(CombatBodyArbitrationDecision.WaitAtomic, $"Navigate vs {holder.Slot}");
        }

        CombatBodyArbitration.ArbitrateOwnership(
            CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Navigate),
            CombatBodyArbitration.ClaimFor(CombatBodySlotKind.BombFuse))
            .Should().Be(CombatBodyArbitrationDecision.Reject);
    }

    [Fact]
    public void HazardEvadePicksTheNearestSafeTileDeterministically()
    {
        HazardEvadeVerdict first = HazardEvadePolicy.Decide(new TilePoint(0, 0), new[] { new TilePoint(1, 0) }, AllOpen);
        HazardEvadeVerdict second = HazardEvadePolicy.Decide(
            new TilePoint(20, -17),
            new[] { new TilePoint(21, -17) },
            AllOpen);

        first.Evaded.Should().BeTrue(first.Evidence);
        first.Chosen.Should().NotBeNull();
        first.Chosen!.Value.X.Should().Be(-1);
        first.Chosen!.Value.Y.Should().Be(0, "the nearest tile outside Chebyshev danger radius 1 is left");
        second.Chosen.Should().NotBeNull();
        second.Chosen!.Value.X.Should().Be(19);
        second.Chosen!.Value.Y.Should().Be(-17, "the same relative geometry picks the same tile");
    }

    [Fact]
    public void HazardEvadeKeepsAPreviouslyChosenSafeTileWhenItIsStillValid()
    {
        HazardEvadeVerdict verdict = HazardEvadePolicy.Decide(
            new TilePoint(0, 0),
            new[] { new TilePoint(1, 0) },
            AllOpen,
            previousChosen: new TilePoint(-1, 0));

        verdict.Evaded.Should().BeTrue();
        verdict.Chosen.Should().NotBeNull();
        verdict.Chosen!.Value.X.Should().Be(-1);
        verdict.Chosen!.Value.Y.Should().Be(0);
        verdict.Evidence.Should().Contain("previous_chosen_still_safe");
    }

    [Fact]
    public void HazardEvadeRefusesByNamedCodeWhenNoSafeCellExistsAndBoundsTheSearch()
    {
        HazardEvadeVerdict boxed = HazardEvadePolicy.Decide(
            new TilePoint(0, 0),
            new[]
            {
                new TilePoint(0, 0), new TilePoint(1, 0), new TilePoint(-1, 0),
                new TilePoint(0, 1), new TilePoint(0, -1),
            },
            _ => false);
        boxed.Evaded.Should().BeFalse();
        boxed.ReasonCode.Should().Be(HazardEvadePolicy.NoSafeCellReason);
        boxed.CellsExamined.Should().BeLessThanOrEqualTo(HazardEvadePolicy.DefaultExpansionBudget);

        HazardEvadeVerdict bounded = HazardEvadePolicy.Decide(
            new TilePoint(0, 0),
            new[] { new TilePoint(1, 0) },
            AllOpen,
            expansionBudget: 1);
        bounded.Evaded.Should().BeFalse("a tiny search budget must refuse rather than exceed its bound");
        bounded.CellsExamined.Should().BeLessThanOrEqualTo(1);
    }

    [Fact]
    public void HazardEvadeMayPassThroughADangerTileToReachTheNearestSafeCell()
    {
        static bool Corridor(TilePoint tile) => tile.X == 0 && tile.Y >= -2 && tile.Y <= 2;
        HazardEvadeVerdict verdict = HazardEvadePolicy.Decide(
            new TilePoint(0, 0),
            new[] { new TilePoint(1, 0) },
            Corridor);

        verdict.Evaded.Should().BeTrue(verdict.Evidence);
        verdict.Chosen.Should().Be(new TilePoint(0, -2), "the first safe cell lies beyond one threatened tile");
        verdict.Path.Should().Equal(new TilePoint(0, -1), new TilePoint(0, -2));
    }

    [Fact]
    public void HazardEvadeDoesNotMutateItsMonsterInput()
    {
        var monsters = new List<TilePoint> { new(1, 0) };
        HazardEvadePolicy.Decide(new TilePoint(0, 0), monsters, AllOpen);
        monsters.Should().Equal(new TilePoint(1, 0));
    }

    private static bool AllOpen(TilePoint tile) => tile.X >= -100 && tile.X <= 100 && tile.Y >= -100 && tile.Y <= 100;
}

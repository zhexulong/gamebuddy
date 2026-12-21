using System;
using System.Collections.Generic;

namespace GameBuddy.Stardew.Core;

/// <summary>
/// The explicit priority ladder for body ownership. Lower numbers win: world/user terminal states outrank an atomic
/// native commit, survival hazards outrank deliberate work, and social/subconscious reflexes yield to all of them.
/// </summary>
public enum CombatBodyPriorityBand
{
    TerminalWorldOrUser = 0,
    AtomicCommit = 1,
    SurvivalHazard = 2,
    DeliberateWork = 3,
    ReactiveSocialHabit = 4,
    SubconsciousMicroReflex = 5,
}

/// <summary>
/// The 16 existing body slots plus the hazard-evade slot C2 adds. External Band 0 states are represented by
/// <see cref="CombatBodySlotKind.TerminalWorldOrUser"/>.
/// </summary>
public enum CombatBodySlotKind
{
    Navigate,
    Travel,
    Active,
    ToolApproach,
    MountTransport,
    BusRide,
    DayAdvance,
    Pet,
    AnimalProduct,
    ToolSwing,
    ItemUse,
    Fishing,
    ItemPickup,
    PedestalTaking,
    ContainerLock,
    BombFuse,
    HazardEvade,
    TerminalWorldOrUser,
}

public enum CombatBodyArbitrationDecision
{
    Preempt,
    WaitAtomic,
    Reject,
}

/// <summary>One requester or holder in the arbitration table. External terminal states have no slot name.</summary>
public readonly record struct CombatBodyClaim(
    CombatBodySlotKind Slot,
    CombatBodyPriorityBand Band,
    bool CancelSafe = true,
    string? ExternalState = null);

/// <summary>
/// ONE explicit arbitration function for the whole body, replacing implicit table-order precedence for the
/// combinations C2 owns. The rules are total over every (requester, holder) pair.
/// </summary>
public static class CombatBodyArbitration
{
    public const string StopState = "stop";
    public const string EventState = "event";
    public const string PassOutState = "passout";
    public const string DayAdvanceBegunState = "day_advance_begun";

    /// <summary>The declared band for each slot; the table is exhaustive over the enum.</summary>
    public static CombatBodyPriorityBand BandOf(CombatBodySlotKind slot) =>
        slot switch
        {
            CombatBodySlotKind.TerminalWorldOrUser => CombatBodyPriorityBand.TerminalWorldOrUser,
            CombatBodySlotKind.ToolSwing
                or CombatBodySlotKind.ItemUse
                or CombatBodySlotKind.Fishing
                or CombatBodySlotKind.ItemPickup
                or CombatBodySlotKind.PedestalTaking
                or CombatBodySlotKind.ContainerLock
                or CombatBodySlotKind.Pet
                or CombatBodySlotKind.AnimalProduct => CombatBodyPriorityBand.AtomicCommit,
            CombatBodySlotKind.BombFuse or CombatBodySlotKind.HazardEvade => CombatBodyPriorityBand.SurvivalHazard,
            CombatBodySlotKind.Navigate
                or CombatBodySlotKind.Travel
                or CombatBodySlotKind.Active
                or CombatBodySlotKind.ToolApproach
                or CombatBodySlotKind.MountTransport
                or CombatBodySlotKind.BusRide
                or CombatBodySlotKind.DayAdvance => CombatBodyPriorityBand.DeliberateWork,
            _ => CombatBodyPriorityBand.DeliberateWork,
        };

    /// <summary>
    /// The requester's band at admission. A caller that supplies a claim computes its band from this table rather than
    /// maintaining a second enum spelling.
    /// </summary>
    public static CombatBodyClaim ClaimFor(CombatBodySlotKind slot, bool cancelSafe = true) =>
        new(slot, BandOf(slot), cancelSafe);

    /// <summary>An external Band 0 claim: STOP, Event, PassOut, or a night already advancing.</summary>
    public static CombatBodyClaim ExternalClaim(string state, bool cancelSafe = true) =>
        new(CombatBodySlotKind.TerminalWorldOrUser, CombatBodyPriorityBand.TerminalWorldOrUser, cancelSafe, state);

    /// <summary>
    /// Decide one (requester, holder) pair. A null holder means the body is free and the requester is admitted
    /// (<see cref="CombatBodyArbitrationDecision.Preempt"/> is the grant token for both admission and preemption).
    /// </summary>
    public static CombatBodyArbitrationDecision ArbitrateOwnership(
        CombatBodyClaim requester,
        CombatBodyClaim? holder)
    {
        if (holder is not { } current) return CombatBodyArbitrationDecision.Preempt;
        if (Current(requester) == current && requester.Band != CombatBodyPriorityBand.TerminalWorldOrUser)
            return CombatBodyArbitrationDecision.Preempt;
        if (requester.Band == CombatBodyPriorityBand.TerminalWorldOrUser)
            return TerminalRequestAgainst(requester, current);
        if (current.Band == CombatBodyPriorityBand.TerminalWorldOrUser)
            return CombatBodyArbitrationDecision.Reject;
        if (current.Band == CombatBodyPriorityBand.AtomicCommit && !current.CancelSafe)
            return requester.Band < CombatBodyPriorityBand.AtomicCommit
                ? CombatBodyArbitrationDecision.Preempt
                : CombatBodyArbitrationDecision.WaitAtomic;
        if (requester.Band < current.Band) return CombatBodyArbitrationDecision.Preempt;
        if (requester.Band > current.Band) return CombatBodyArbitrationDecision.Reject;
        if (requester.Band == CombatBodyPriorityBand.SurvivalHazard)
            return SurvivalTie(requester, current);
        return CombatBodyArbitrationDecision.Reject;
    }

    private static CombatBodyArbitrationDecision TerminalRequestAgainst(
        CombatBodyClaim requester,
        CombatBodyClaim current)
    {
        if (current.Slot == CombatBodySlotKind.BombFuse)
        {
            // A lit bomb is not violently torn out of the hand: STOP and world transitions freeze its safety finish and
            // its own settlement owns the terminal (LocationLost / fuse outcome).
            return CombatBodyArbitrationDecision.WaitAtomic;
        }

        return CombatBodyArbitrationDecision.Preempt;
    }

    private static CombatBodyArbitrationDecision SurvivalTie(
        CombatBodyClaim requester,
        CombatBodyClaim current)
    {
        if (requester.Slot == CombatBodySlotKind.BombFuse && current.Slot == CombatBodySlotKind.HazardEvade)
            return CombatBodyArbitrationDecision.Preempt;
        if (requester.Slot == CombatBodySlotKind.HazardEvade && current.Slot == CombatBodySlotKind.BombFuse)
            return CombatBodyArbitrationDecision.Reject;
        return CombatBodyArbitrationDecision.Reject;
    }

    private static CombatBodyClaim Current(CombatBodyClaim claim) => claim;
}

/// <summary>
/// The bounded local hazard-evade policy. It is pure: the caller supplies the live walkability predicate and monster
/// positions, and the policy picks the nearest safe reachable tile without touching game state.
/// </summary>
public static class HazardEvadePolicy
{
    public const int DefaultExpansionBudget = 64; // policy-anchor: integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/CombatBodyArbitrationTests.cs DefaultExpansionBudget
    public const string NoSafeCellReason = "no_safe_cell_within_budget";
    public const int DangerRadiusTiles = 1;

    private static readonly TilePoint[] Offsets =
    {
        new(0, -1),
        new(1, 0),
        new(0, 1),
        new(-1, 0),
    };

    /// <summary>One deterministic decision from the current actor tile and the monster tiles the Mod observed.</summary>
    public static HazardEvadeVerdict Decide(
        TilePoint actor,
        IReadOnlyCollection<TilePoint> monsterTiles,
        Func<TilePoint, bool> canStand,
        TilePoint? previousChosen = null,
        int expansionBudget = DefaultExpansionBudget)
    {
        if (expansionBudget <= 0) throw new ArgumentOutOfRangeException(nameof(expansionBudget));
        ArgumentNullException.ThrowIfNull(canStand);
        IReadOnlyCollection<TilePoint> observed = monsterTiles ?? Array.Empty<TilePoint>();
        var monsters = new HashSet<TilePoint>(observed);
        bool Safe(TilePoint tile) => !observed.Any(monster => Chebyshev(tile, monster) <= DangerRadiusTiles);
        if (Safe(actor))
            return new HazardEvadeVerdict(true, null, actor, Array.Empty<TilePoint>(), 0,
                $"chosen={actor.X},{actor.Y};reason=already_safe");
        if (previousChosen is { } previous
            && Chebyshev(previous, actor) <= 1
            && canStand(previous)
            && Safe(previous))
        {
            return new HazardEvadeVerdict(
                true,
                null,
                previous,
                new[] { previous },
                1,
                $"chosen={previous.X},{previous.Y};reason=previous_chosen_still_safe");
        }

        var visited = new HashSet<TilePoint> { actor };
        var cameFrom = new Dictionary<TilePoint, TilePoint>();
        var pending = new Queue<TilePoint>();
        pending.Enqueue(actor);
        int examined = 0;
        TilePoint? chosen = null;
        while (pending.Count > 0)
        {
            TilePoint current = pending.Dequeue();
            if (current != actor && Safe(current))
            {
                chosen = current;
                break;
            }
            foreach (TilePoint offset in Offsets)
            {
                if (examined >= expansionBudget)
                    return new HazardEvadeVerdict(false, NoSafeCellReason, null, Array.Empty<TilePoint>(), examined,
                        $"examined={examined};budget={expansionBudget}");
                examined += 1;
                var next = new TilePoint(current.X + offset.X, current.Y + offset.Y);
                // A threatened tile may be the only way out: the destination must be safe, not every step on the way.
                if (!visited.Add(next) || !canStand(next) || monsters.Contains(next)) continue;
                cameFrom[next] = current;
                pending.Enqueue(next);
            }
        }

        if (chosen is null)
            return new HazardEvadeVerdict(false, NoSafeCellReason, null, Array.Empty<TilePoint>(), examined,
                $"examined={examined};budget={expansionBudget}");
        var path = new List<TilePoint>();
        for (TilePoint step = chosen.Value; step != actor; step = cameFrom[step]) path.Add(step);
        path.Reverse();
        return new HazardEvadeVerdict(true, null, chosen, path, examined,
            $"chosen={chosen.Value.X},{chosen.Value.Y};examined={examined};steps={path.Count}");
    }

    private static int Chebyshev(TilePoint left, TilePoint right) =>
        Math.Max(Math.Abs(left.X - right.X), Math.Abs(left.Y - right.Y));
}

public readonly record struct HazardEvadeVerdict(
    bool Evaded,
    string? ReasonCode,
    TilePoint? Chosen,
    IReadOnlyList<TilePoint> Path,
    int CellsExamined,
    string Evidence);

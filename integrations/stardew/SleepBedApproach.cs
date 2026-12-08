using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Characters;
using StardewValley.Locations;
using StardewValley.Menus;
using StardewValley.Pathfinding;

namespace GameBuddy.Stardew;

internal static class SleepBedApproach
{
    internal enum AwaitingModalWaitOutcome
    {
        Waiting,
        ReapproachBed,
        NeverAppeared,
    }

    internal static AwaitingModalWaitOutcome DecideAwaitingModalWait(
        int waitFrames,
        int modalAppearBudget,
        int reapproachAttempts,
        int maxReapproaches) =>
        waitFrames < modalAppearBudget
            ? AwaitingModalWaitOutcome.Waiting
            : reapproachAttempts < maxReapproaches
                ? AwaitingModalWaitOutcome.ReapproachBed
                : AwaitingModalWaitOutcome.NeverAppeared;

    internal static bool StepAwaitingModal(
        Func<bool> yieldToNativePassOut,
        Func<bool> advanceEngineCrossingMenu,
        Func<bool> isFinished,
        Action captureDayBaseline,
        Func<int> readDayBefore,
        Action setAwaitingSettlement,
        Action setWalkingToBed,
        Func<string> readTopology,
        Action<string, string, Dictionary<string, object?>> finish,
        IMonitor monitor,
        List<string> trace,
        ref int awaitingModalFrames,
        ref int reapproachAttempts,
        ref bool arrivalDispatched,
        ref bool stepOffBedPending,
        int modalAppearBudget,
        int maxReapproaches)
    {
        // 2:00 AM pass-out occurring while waiting for the bed prompt hands off to the native pass-out
        // pipeline instead of stalling AwaitingModal across midnight into the next morning.
        if (yieldToNativePassOut())
            return false;
        if (advanceEngineCrossingMenu())
            return isFinished();
        if (Game1.activeClickableMenu is DialogueBox)
        {
            awaitingModalFrames = 0;
            captureDayBaseline();
            trace.Add($"modal_observed;menu={Game1.activeClickableMenu.GetType().Name};dialogueUp={Game1.dialogueUp};canMove={Game1.player.CanMove};hasMoved={Game1.player.hasMoved};isInBed={Game1.player.isInBed.Value};day_before={readDayBefore()}");
            setAwaitingSettlement();
            return false;
        }
        if (Game1.activeClickableMenu is not null || Game1.dialogueUp || Game1.player.isInBed.Value)
            return false;
        AwaitingModalWaitOutcome outcome = DecideAwaitingModalWait(++awaitingModalFrames, modalAppearBudget, reapproachAttempts, maxReapproaches);
        switch (outcome)
        {
            case AwaitingModalWaitOutcome.ReapproachBed:
                reapproachAttempts++;
                awaitingModalFrames = 0;
                arrivalDispatched = false;
                stepOffBedPending = true;
                trace.Add($"awaiting_modal_reapproach;attempt={reapproachAttempts}");
                monitor.Log($"GameBuddy sleep lifecycle awaiting_modal -> reapproaching bed tile (attempt={reapproachAttempts}).", LogLevel.Info);
                setWalkingToBed();
                return false;
            case AwaitingModalWaitOutcome.NeverAppeared:
                finish("blocked", "sleep_prompt_never_appeared", new Dictionary<string, object?> { ["topology"] = readTopology(), ["reapproachAttempts"] = reapproachAttempts });
                return true;
            case AwaitingModalWaitOutcome.Waiting:
                return false;
            default:
                throw new InvalidOperationException($"Unsupported AwaitingModalWaitOutcome: {outcome}.");
        }
    }

    internal enum StepOffOutcome
    {
        Inactive,
        Completed,
        Dispatch,
        Walking,
        ResetStalled,
    }

    internal static StepOffOutcome DecideStepOff(
        bool stepOffBedPending,
        bool onBedTile,
        bool arrivalDispatched,
        bool hasActiveController)
    {
        if (!stepOffBedPending)
            return StepOffOutcome.Inactive;
        if (!onBedTile && !hasActiveController)
            return StepOffOutcome.Completed;
        if (onBedTile && !arrivalDispatched)
            return StepOffOutcome.Dispatch;
        if (onBedTile && !hasActiveController)
            return StepOffOutcome.ResetStalled;
        return StepOffOutcome.Walking;
    }

    internal static bool TryHandleStepOff(
        FarmHouse farmHouse,
        Point bedSpot,
        Vector2 bedTile,
        int walkNodeBudget,
        ref bool stepOffBedPending,
        ref bool arrivalDispatched,
        ref PathFindController? installedController,
        List<string> trace)
    {
        StepOffOutcome outcome = DecideStepOff(stepOffBedPending, Game1.player.Tile == bedTile, arrivalDispatched, Game1.player.controller is not null);
        switch (outcome)
        {
            case StepOffOutcome.Inactive:
                return false;
            case StepOffOutcome.Completed:
                stepOffBedPending = false;
                arrivalDispatched = false;
                return false;
            case StepOffOutcome.Dispatch:
                if (CreateStepOffController(farmHouse, bedSpot, walkNodeBudget, out Point? offTile) is { } controller && offTile is { } stepTile)
                {
                    Game1.player.controller = controller;
                    installedController = controller;
                    arrivalDispatched = true;
                    trace.Add($"step_off_bed:{stepTile.X},{stepTile.Y};from={Game1.player.Tile.X},{Game1.player.Tile.Y}");
                    return true;
                }
                stepOffBedPending = false;
                arrivalDispatched = false;
                trace.Add("step_off_bed_unavailable");
                return false;
            case StepOffOutcome.ResetStalled:
                stepOffBedPending = false;
                arrivalDispatched = false;
                installedController = null;
                trace.Add("step_off_bed_stalled");
                return false;
            case StepOffOutcome.Walking:
                return true;
            default:
                throw new InvalidOperationException($"Unsupported StepOffOutcome: {outcome}.");
        }
    }

    internal static PathFindController? CreateStepOffController(
        FarmHouse farmHouse,
        Point bedSpot,
        int walkNodeBudget,
        out Point? chosenTile)
    {
        foreach (Point stepOffTile in StepOffBedCandidates(farmHouse, bedSpot))
        {
            var controller = new PathFindController(
                Game1.player,
                farmHouse,
                (node, target, _location, _character) => node.x == target.X && node.y == target.Y,
                Game1.player.FacingDirection,
                null,
                walkNodeBudget,
                stepOffTile);
            if (controller.pathToEndPoint?.Count > 0)
            {
                chosenTile = stepOffTile;
                return controller;
            }
        }
        chosenTile = null;
        return null;
    }

    internal static bool ShouldRetryBedWalkWithPetPassThrough(
        bool arrivalDispatched,
        bool onBedTile,
        bool hasActiveController,
        bool petPassThroughApplied) =>
        arrivalDispatched && !onBedTile && !hasActiveController && !petPassThroughApplied;

    internal static int AllowFarmHousePetsToPass(FarmHouse farmHouse, List<string>? trace = null)
    {
        int updated = 0;
        foreach (Pet pet in farmHouse.characters.OfType<Pet>())
        {
            if (pet.farmerPassesThrough)
                continue;
            pet.farmerPassesThrough = true;
            updated++;
            trace?.Add($"pet_pass_through:{pet.Name}@{pet.Tile.X},{pet.Tile.Y}");
        }
        return updated;
    }

    private static IEnumerable<Point> StepOffBedCandidates(FarmHouse farmHouse, Point bedSpot)
    {
        (int dx, int dy)[] offsets = { (0, 1), (-1, 0), (1, 0), (0, -1), (0, 2), (-2, 0), (2, 0), (-1, 1), (1, 1) };
        foreach ((int dx, int dy) in offsets)
        {
            Point candidate = new(bedSpot.X + dx, bedSpot.Y + dy);
            if (candidate == bedSpot)
                continue;
            Vector2 candidateVec = new(candidate.X, candidate.Y);
            if (!farmHouse.isTileOnMap(candidateVec)
                || !StardewBodyController.IsStandableTile(farmHouse, Game1.player, candidateVec))
                continue;
            if (string.Equals(
                    farmHouse.doesTileHavePropertyNoNull(candidate.X, candidate.Y, "TouchAction", "Back"),
                    "Sleep",
                    StringComparison.OrdinalIgnoreCase))
                continue;
            yield return candidate;
        }
    }
}

/// <summary>
/// Opt-in, evidence-only configuration for <see cref="SleepAndAdvanceDayLifecycle"/>.
/// It is never part of a user profile.
/// </summary>
public sealed class SleepAndAdvanceDayLifecycleConfig
{
    public bool Enable { get; init; }
    public string EvidencePath { get; init; } = string.Empty;
    public int TimeoutSeconds { get; init; } = 120;
    public int SettleFrameBudget { get; init; } = 4 * SleepAndAdvanceDayLifecycle.EngineTicksPerSecond;

    /// <summary>
    /// Frames to wait for other players to reach the native ready barrier before
    /// reporting <c>requires_other_player</c>. Only used in multiplayer.
    /// </summary>
    public int ReadyBarrierFrameBudget { get; init; } = 60 * SleepAndAdvanceDayLifecycle.EngineTicksPerSecond;

    /// <summary>
    /// Farmers that must be online before a lifecycle may start. A co-op night
    /// must not be advanced alone: the host would otherwise see a single-player
    /// world while its partner is still connecting and roll the day over by
    /// itself. Default 1 keeps an honest single-player run working; a co-op driver
    /// declares 2.
    /// </summary>
    public int MinimumOnlineFarmers { get; init; } = 1;

    internal bool IsValid => this.Enable
        // The evidence file is optional: an execution-owned night is observable
        // through its receipt, so requiring a path would reject every such night.
        && (this.EvidencePath.Length == 0 || Path.IsPathFullyQualified(this.EvidencePath))
        && this.TimeoutSeconds is >= 10 and <= 3600
        && this.SettleFrameBudget is >= 1 and <= 600
        && this.ReadyBarrierFrameBudget is >= 1 and <= 36000
        && this.MinimumOnlineFarmers is >= 1 and <= 8;
}

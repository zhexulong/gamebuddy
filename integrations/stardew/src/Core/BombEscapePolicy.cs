using System;
using System.Collections.Generic;
using System.Globalization;

namespace GameBuddy.Stardew.Core;

/// <summary>
/// One fuse as the engine's own sprite describes it: the interval it was constructed with, how many loops it runs, and
/// where its loop counter and partial timer are now.
///
/// <para>
/// THE FIELDS ARE THE SPRITE'S, NOT A TABLE. The placement branch builds `(286/287/288, 100f, 1, 24)`, and the sprite
/// shortens its interval by a third once the loop counter reaches `totalNumberOfLoops - 5`
/// (`TemporaryAnimatedSprite.cs:1730-1760`, `:2064-2067`). Reading those three fields back is what keeps the fuse budget
/// on the engine's clock; `FuseLookoutCeilingMs` is only the lookout's wall-clock bound.
/// </para>
/// </summary>
public readonly record struct BombFuseTiming(
    double IntervalMs,
    int TotalNumberOfLoops,
    int CurrentNumberOfLoops = 0,
    double TimerMs = 0);

/// <summary>
/// One placement (or replan) precheck: where the actor stands, what she would light, and the terrain facts only the
/// caller can read from the live world.
/// </summary>
public readonly record struct BombEscapeRequest(
    TilePoint Actor,
    int TargetX,
    int TargetY,
    int BlastRadiusTiles,
    BombFuseTiming Fuse,
    double MovementTilesPerSecond,
    Func<TilePoint, bool> CanStand,
    int ExpansionBudget = BombEscapePolicy.DefaultExpansionBudget);

/// <summary>The precheck's answer: the route it found (if any), the budget it was judged against, and the evidence.</summary>
public readonly record struct BombEscapeVerdict(
    bool Admitted,
    string? ReasonCode,
    string Evidence,
    IReadOnlyList<TilePoint> Path,
    int EscapeBudgetSteps,
    double RemainingFuseMs,
    long EscapeBudgetMs);

/// <summary>
/// `use_bomb`'s engine-clock escape budget and placement precheck.
///
/// <para>
/// THE FUSE IS THE SPRITE'S ANIMATION, NOT A LOOKOUT. The engine's bomb sprite runs `totalNumberOfLoops - 5` loops at its
/// constructed interval and shortens the last five, so a Cherry Bomb's real fuse is about 2.2 s. The product's
/// `FuseLookoutCeilingMs` (15 s) is six times that and says only when the Mod stops claiming to know what happened; a
/// precheck that used it would promise an escape the engine never gives a body, which is the defect this policy exists
/// to close. The budget subtracts a named multiplayer/frame-jitter margin and divides by the actor's own live movement
/// speed: the terrain reach is the shared <see cref="TerrainReach"/> walk, so the bomb precheck and the hazard evade
/// that follows it cannot disagree about which tiles a body can use.
/// </para>
/// </summary>
public static class BombEscapePolicy
{
    /// <summary>The refusal for a placement whose actor cannot reach ground outside the blast inside the engine's fuse.</summary>
    public const string NoEscapePathRefusal = "bomb_no_escape_path";

    /// <summary>The five loops the engine shortens after `currentNumberOfLoops == totalNumberOfLoops - 5`.</summary>
    public const int AcceleratedTailLoops = 5;

    /// <summary>
    /// The conservative multiplayer/frame-jitter margin taken off the engine's fuse before any step is promised. A
    /// frame that arrives late, a client-sync hiccup or the sprite's strict `timer &gt; interval` comparison all steal
    /// wall-clock time from the walk, so the budget is deliberately shorter than the fuse the sprite will run.
    /// </summary>
    public const long SafetyMarginMs = 250;

    /// <summary>
    /// The bounded number of cells the precheck may examine. A Cherry Bomb's three-step escape is decided well inside
    /// this; an exhausted search is refused as "not proven", never read as "no such road".
    /// </summary>
    public const int DefaultExpansionBudget = 256; // policy-anchor: integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/BombEscapePolicyTests.cs ExpansionBudget

    /// <summary>The evidence key that marks a fuse whose replan found no safe route.</summary>
    public const string EscapeBlockedField = "escape_blocked";

    /// <summary>The evidence key that marks a fuse a player STOP caught while it was still moving.</summary>
    public const string StopRequestedDuringFuseField = "stop_requested_during_fuse";

    /// <summary>The evidence key for another farmer who walked into the blast square while the fuse burned.</summary>
    public const string OtherFarmerEnteredDuringFuseField = "other_farmer_entered_during_fuse";

    /// <summary>
    /// The engine fuse's full duration in milliseconds: the loops before the shortened tail at the constructed
    /// interval, and the last five at two thirds of it.
    /// </summary>
    public static double FuseDurationMs(double intervalMs, int totalNumberOfLoops)
    {
        if (intervalMs <= 0 || totalNumberOfLoops <= 0)
            return 0;
        // The shortening is armed only once an incremented loop counter can equal `total - 5`, which needs at least
        // six loops; a five-loop sprite never reaches that comparison and runs every loop at the constructed interval.
        if (totalNumberOfLoops <= AcceleratedTailLoops)
            return totalNumberOfLoops * intervalMs;
        double accelerated = intervalMs * 2.0 / 3.0;
        int normalLoops = totalNumberOfLoops - AcceleratedTailLoops;
        return (normalLoops * intervalMs) + (AcceleratedTailLoops * accelerated);
    }

    /// <summary>
    /// What is LEFT of the engine fuse from the sprite's own loop counter and partial timer. The timer belongs to the
    /// loop in progress, so the first interval is shortened by it rather than restarted from zero.
    /// </summary>
    public static double RemainingFuseMs(BombFuseTiming timing)
    {
        if (timing.IntervalMs <= 0 || timing.TotalNumberOfLoops <= 0 || timing.CurrentNumberOfLoops >= timing.TotalNumberOfLoops)
            return 0;
        int current = Math.Max(0, timing.CurrentNumberOfLoops);
        double accelerated = timing.IntervalMs * 2.0 / 3.0;
        bool shortened = timing.TotalNumberOfLoops > AcceleratedTailLoops
            && current >= timing.TotalNumberOfLoops - AcceleratedTailLoops;
        double nextInterval = shortened ? accelerated : timing.IntervalMs;
        double timer = Math.Clamp(timing.TimerMs, 0, nextInterval);
        double remaining = Math.Max(0, nextInterval - timer);
        int loopsLeft = timing.TotalNumberOfLoops - current;
        for (int index = 1; index < loopsLeft; index++)
        {
            int completed = current + index;
            remaining += timing.TotalNumberOfLoops > AcceleratedTailLoops
                && completed >= timing.TotalNumberOfLoops - AcceleratedTailLoops
                    ? accelerated
                    : timing.IntervalMs;
        }

        return remaining;
    }

    /// <summary>The fuse left after the declared jitter margin, or zero when the actor has no walk time at all.</summary>
    public static long EscapeBudgetMs(BombFuseTiming timing) =>
        (long)Math.Floor(Math.Max(0, RemainingFuseMs(timing) - SafetyMarginMs));

    /// <summary>
    /// How many cardinal steps the remaining budget can pay for at <paramref name="tilesPerSecond"/>. The caller reads
    /// that speed from the actor's own `getMovementSpeed()`; this policy only converts it.
    /// </summary>
    public static int MaximumEscapeSteps(long escapeBudgetMs, double tilesPerSecond)
    {
        if (escapeBudgetMs <= 0 || tilesPerSecond <= 0 || double.IsNaN(tilesPerSecond) || double.IsInfinity(tilesPerSecond))
            return 0;
        double steps = escapeBudgetMs / 1000.0 * tilesPerSecond;
        return steps >= int.MaxValue ? int.MaxValue : (int)Math.Floor(steps);
    }

    /// <summary>
    /// The placement precheck: may the actor light a bomb on this tile and still reach a tile outside its blast within
    /// the engine's own fuse? A body already outside the square needs no walk; a route longer than the budget pays for
    /// is refused with the same named code, because a path that cannot be walked in time is not an escape.
    /// </summary>
    public static BombEscapeVerdict Plan(BombEscapeRequest request)
    {
        ArgumentNullException.ThrowIfNull(request.CanStand);
        double remainingFuseMs = RemainingFuseMs(request.Fuse);
        long escapeBudgetMs = (long)Math.Floor(Math.Max(0, remainingFuseMs - SafetyMarginMs));
        int budgetSteps = MaximumEscapeSteps(escapeBudgetMs, request.MovementTilesPerSecond);
        string budget = $"fuse_remaining_ms={FormatMilliseconds(remainingFuseMs)};escape_budget_ms={escapeBudgetMs.ToString(CultureInfo.InvariantCulture)}"
            + $";blast_radius_tiles={request.BlastRadiusTiles.ToString(CultureInfo.InvariantCulture)}"
            + $";escape_budget_steps={budgetSteps.ToString(CultureInfo.InvariantCulture)}";

        if (!BombBlastPolicy.Covers(request.TargetX, request.TargetY, request.BlastRadiusTiles, request.Actor.X, request.Actor.Y))
        {
            return new BombEscapeVerdict(
                true,
                null,
                $"{budget};escape_steps=0;escape_target=none;search=already_outside",
                Array.Empty<TilePoint>(),
                budgetSteps,
                remainingFuseMs,
                escapeBudgetMs);
        }

        TerrainRoute route = TerrainReach.NearestGoal(
            request.Actor,
            request.CanStand,
            tile => !BombBlastPolicy.Covers(request.TargetX, request.TargetY, request.BlastRadiusTiles, tile.X, tile.Y),
            request.ExpansionBudget);
        string target = route.Goal is { } goal ? $"{goal.X.ToString(CultureInfo.InvariantCulture)},{goal.Y.ToString(CultureInfo.InvariantCulture)}" : "none";
        string search = route.Found
            ? route.Steps.Count <= budgetSteps ? "reachable" : "too_slow"
            : route.BudgetExhausted ? "budget_exhausted" : "no_path";
        string evidence = $"{budget};escape_steps={route.Steps.Count.ToString(CultureInfo.InvariantCulture)};escape_target={target};search={search}";
        return route.Found && route.Steps.Count <= budgetSteps
            ? new BombEscapeVerdict(true, null, evidence, route.Steps, budgetSteps, remainingFuseMs, escapeBudgetMs)
            : new BombEscapeVerdict(false, NoEscapePathRefusal, evidence, route.Steps, budgetSteps, remainingFuseMs, escapeBudgetMs);
    }

    private static string FormatMilliseconds(double value) => value.ToString("0.###", CultureInfo.InvariantCulture);
}

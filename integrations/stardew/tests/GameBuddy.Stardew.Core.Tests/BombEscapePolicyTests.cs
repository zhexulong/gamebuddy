using FluentAssertions;
using GameBuddy.Stardew.Core;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The engine-clock half of `use_bomb`: what the lit sprite's own animation fields say the fuse will take, how much of
/// that budget may be spent reaching ground outside the blast, and the named refusal when it cannot be spent at all.
///
/// <para>
/// EVERY CASE BELOW IS ONE OF THE TWO CLOCKS THE ACTION MUST KEEP APART. The engine's sprite is the fuse
/// (`TemporaryAnimatedSprite.update`, last five loops shortened at :2064-2067), and the wall clock is only the
/// lookout's bound (`FuseLookoutCeilingMs`). Reading the 15,000 ms lookout as the fuse duration would promise an
/// escape the engine never gives a body, which is the defect this policy exists to refuse by name.
/// </para>
/// </summary>
public sealed class BombEscapePolicyTests
{
    private const double IntervalMs = 100;
    private const int TotalLoops = 24;
    private const double MovementTilesPerSecond = 2;

    /// <summary>
    /// THE ENGINE'S LAST FIVE LOOPS ARE SHORTER. The placement branch builds `(286/287/288, 100f, 1, 24)`, and the
    /// sprite shortens `interval` by a third once `currentNumberOfLoops == totalNumberOfLoops - 5` — so 19 loops at
    /// 100 ms and 5 at 66.67 ms is the fuse, not 24 × 100 ms and certainly not the lookout's fifteen seconds.
    /// </summary>
    [Fact]
    public void TheFuseDurationIsTheEnginesOwnLoopTail()
    {
        BombEscapePolicy.FuseDurationMs(IntervalMs, TotalLoops).Should().BeApproximately(2233.33, 0.01);
        // The shortcut is armed only once the loop counter can equal `total - 5` after an increment, which needs at
        // least six loops; a five-loop sprite is never shortened (`TemporaryAnimatedSprite.update`, :2064).
        BombEscapePolicy.FuseDurationMs(IntervalMs, 5).Should().Be(500);
        BombEscapePolicy.FuseDurationMs(IntervalMs, 6).Should().BeApproximately(433.33, 0.01);
    }

    /// <summary>
    /// A TEXTBOOK LINE: the budget is the engine's fuse minus a named multiplayer/frame-jitter margin, never the
    /// 15,000 ms lookout. The number below is not a second authority — it is the sum of the two fields the sprite
    /// itself carries.
    /// </summary>
    [Fact]
    public void TheEscapeBudgetIsTheEngineFuseNotTheLookoutCeiling()
    {
        long budget = BombEscapePolicy.EscapeBudgetMs(new BombFuseTiming(IntervalMs, TotalLoops));

        budget.Should().Be(1983, "2233.33 ms of fuse minus the declared 250 ms safety margin is 1983 ms");
        budget.Should().BeLessThan(5_000, "the lookout ceiling is an observation bound, never the fuse duration");
    }

    /// <summary>
    /// The remaining fuse is read from the loop counter and the sprite's own partial timer, not from the wall clock:
    /// the game may pause or lag, and the sprite is what the engine will actually finish.
    /// </summary>
    [Fact]
    public void RemainingFuseComesFromTheSpritesLoopCounterAndTimer()
    {
        BombEscapePolicy.RemainingFuseMs(new BombFuseTiming(IntervalMs, TotalLoops))
            .Should().BeApproximately(2233.33, 0.01);
        // Loop 18 has completed; loop 19 runs at the original interval and the last five then run at two thirds.
        BombEscapePolicy.RemainingFuseMs(new BombFuseTiming(
            IntervalMs,
            TotalLoops,
            CurrentNumberOfLoops: 18,
            TimerMs: 0)).Should().BeApproximately(433.33, 0.01);
        // Loop 19 has completed, so all five remaining loops already run at the shortened interval.
        BombEscapePolicy.RemainingFuseMs(new BombFuseTiming(
            IntervalMs,
            TotalLoops,
            CurrentNumberOfLoops: 19,
            TimerMs: 50)).Should().BeApproximately(283.33, 0.01);
    }

    /// <summary>
    /// The common case: standing beside the tile she lights, a Cherry Bomb's radius leaves a three-step cardinal walk
    /// to open ground, and the engine's own budget covers it under the actor's real movement speed.
    /// </summary>
    [Fact]
    public void ACherryBombFromTheTileBesideItHasAnEscapePathInsideTheFuse()
    {
        BombEscapeVerdict verdict = BombEscapePolicy.Plan(new BombEscapeRequest(
            Actor: new TilePoint(11, 10),
            TargetX: 10,
            TargetY: 10,
            BlastRadiusTiles: 3,
            Fuse: new BombFuseTiming(IntervalMs, TotalLoops),
            MovementTilesPerSecond: MovementTilesPerSecond,
            CanStand: _ => true));

        verdict.Admitted.Should().BeTrue(verdict.Evidence);
        verdict.ReasonCode.Should().BeNull();
        verdict.Path.Should().HaveCount(3);
        verdict.Path[^1].Should().Be(new TilePoint(14, 10));
        verdict.EscapeBudgetSteps.Should().Be(3);
        verdict.Evidence.Should().Contain("escape_steps=3").And.Contain("escape_budget_steps=3");
        verdict.Evidence.Should().Contain("search=reachable");
    }

    /// <summary>
    /// Standing outside the square is already the postcondition; a body that does not need to move must not be refused
    /// because the budget rounds down to a number of steps.
    /// </summary>
    [Fact]
    public void ABodyAlreadyOutsideTheBlastIsAdmittedWithoutWalking()
    {
        BombEscapeVerdict verdict = BombEscapePolicy.Plan(new BombEscapeRequest(
            Actor: new TilePoint(20, 20),
            TargetX: 10,
            TargetY: 10,
            BlastRadiusTiles: 3,
            Fuse: new BombFuseTiming(IntervalMs, TotalLoops),
            MovementTilesPerSecond: MovementTilesPerSecond,
            CanStand: _ => true));

        verdict.Admitted.Should().BeTrue();
        verdict.Path.Should().BeEmpty();
        verdict.Evidence.Should().Contain("escape_steps=0").And.Contain("search=already_outside");
    }

    /// <summary>A walled pocket has no route out, and that is a refusal by name rather than a placement that traps her.</summary>
    [Fact]
    public void APocketWithNoReachableSafeTileIsRefusedBombNoEscapePath()
    {
        var pocket = new HashSet<TilePoint> { new(11, 10), new(10, 10) };
        BombEscapeVerdict verdict = BombEscapePolicy.Plan(new BombEscapeRequest(
            Actor: new TilePoint(11, 10),
            TargetX: 10,
            TargetY: 10,
            BlastRadiusTiles: 3,
            Fuse: new BombFuseTiming(IntervalMs, TotalLoops),
            MovementTilesPerSecond: MovementTilesPerSecond,
            CanStand: pocket.Contains));

        verdict.Admitted.Should().BeFalse();
        verdict.ReasonCode.Should().Be("bomb_no_escape_path");
        verdict.Path.Should().BeEmpty();
        verdict.Evidence.Should().Contain("search=no_path");
    }

    /// <summary>
    /// A route that exists but is longer than the fuse allows is the same refusal: the budget is the engine's, so a
    /// Mega Bomb lit from its own ring leaves no time to leave a seven-tile square at walking speed.
    /// </summary>
    [Fact]
    public void ARouteTooLongForTheFuseIsRefusedBombNoEscapePath()
    {
        BombEscapeVerdict verdict = BombEscapePolicy.Plan(new BombEscapeRequest(
            Actor: new TilePoint(11, 10),
            TargetX: 10,
            TargetY: 10,
            BlastRadiusTiles: 7,
            Fuse: new BombFuseTiming(IntervalMs, TotalLoops),
            MovementTilesPerSecond: MovementTilesPerSecond,
            CanStand: _ => true));

        verdict.Admitted.Should().BeFalse();
        verdict.ReasonCode.Should().Be("bomb_no_escape_path");
        verdict.Path.Should().HaveCount(7);
        verdict.Evidence.Should().Contain("escape_steps=7").And.Contain("escape_budget_steps=3");
        verdict.Evidence.Should().Contain("search=too_slow");
    }

    /// <summary>
    /// An exhausted search proves nothing, and "nothing proven" must fail closed rather than be read as "no path": the
    /// refusal still shares the one code, and the evidence says which of the two stopped it.
    /// </summary>
    [Fact]
    public void AnExhaustedSearchIsRefusedAndNamesItsBudget()
    {
        BombEscapeVerdict verdict = BombEscapePolicy.Plan(new BombEscapeRequest(
            Actor: new TilePoint(11, 10),
            TargetX: 10,
            TargetY: 10,
            BlastRadiusTiles: 3,
            Fuse: new BombFuseTiming(IntervalMs, TotalLoops),
            MovementTilesPerSecond: MovementTilesPerSecond,
            CanStand: _ => true,
            ExpansionBudget: 1));

        verdict.Admitted.Should().BeFalse();
        verdict.ReasonCode.Should().Be("bomb_no_escape_path");
        verdict.Evidence.Should().Contain("search=budget_exhausted");
    }

    /// <summary>The refusal code is declared once, beside the policy that mints it.</summary>
    [Fact]
    public void TheRefusalCodeIsDeclaredByThePolicy()
    {
        BombEscapePolicy.NoEscapePathRefusal.Should().Be("bomb_no_escape_path");
    }
}

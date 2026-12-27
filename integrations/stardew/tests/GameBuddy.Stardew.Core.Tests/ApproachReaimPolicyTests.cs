using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

public sealed class ApproachReaimPolicyTests
{
    private const long Deadline = 10_000;
    private const long Now = 1_000;
    private static readonly Regex ReasonCodeSchema = new("^[a-z0-9_:-]{1,128}$", RegexOptions.CultureInvariant);

    [Fact]
    public void StaticTargetWithoutLiveResolver_ExecutesNow_EvenOutOfReach()
    {
        ApproachReaimDecision decision = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: false,
            liveTile: (10, 10),
            inReachOfTarget: false,
            outsideDeclaredStance: true,
            reaimCount: 3,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Now + Deadline + 1,
            deadlineMs: Deadline);

        decision.Action.Should().Be(ApproachReaimAction.ExecuteNow);
        decision.ReasonCode.Should().BeNull();
        decision.NextReaimCount.Should().Be(3);
    }

    [Fact]
    public void TargetGone_ExecutesNow_SoTheActionEmitsItsCanonicalRefusal()
    {
        ApproachReaimDecision decision = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: null,
            inReachOfTarget: false,
            outsideDeclaredStance: false,
            reaimCount: 0,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Now,
            deadlineMs: Deadline);

        decision.Action.Should().Be(ApproachReaimAction.ExecuteNow);
        decision.TargetTile.Should().BeNull();
        decision.ReasonCode.Should().BeNull();
    }

    [Fact]
    public void AlreadyInReachAndStanceOk_ExecutesNow_IncludingWhenTheTargetWalkedCloser()
    {
        ApproachReaimDecision closer = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: (4, 3),
            inReachOfTarget: true,
            outsideDeclaredStance: false,
            reaimCount: 2,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Now,
            deadlineMs: Deadline);

        closer.Action.Should().Be(ApproachReaimAction.ExecuteNow, "the target walked into reach while the actor was approaching its old tile");
        closer.TargetTile.Should().Be((4, 3));
        closer.NextReaimCount.Should().Be(2);

        ApproachReaimDecision expiredButReached = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: (4, 3),
            inReachOfTarget: true,
            outsideDeclaredStance: false,
            reaimCount: ApproachReaimPolicy.DefaultMaxReaims,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Deadline + 1,
            deadlineMs: Deadline);

        expiredButReached.Action.Should().Be(ApproachReaimAction.ExecuteNow, "a target already in reach is executed rather than refused for a clock read");
    }

    [Fact]
    public void DiagonalAdjacencyWhenCardinalStanceRequired_Reaims()
    {
        (int X, int Y) liveTile = (10, 10);

        ApproachReaimDecision decision = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: liveTile,
            inReachOfTarget: true,
            outsideDeclaredStance: true,
            reaimCount: 0,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Now,
            deadlineMs: Deadline);

        decision.Action.Should().Be(ApproachReaimAction.Reaim);
        decision.TargetTile.Should().Be(liveTile);
        decision.NextReaimCount.Should().Be(1);
        decision.ReasonCode.Should().BeNull();
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(1, 2)]
    [InlineData(2, 3)]
    [InlineData(3, 4)]
    public void OutOfReachLiveTarget_ReaimsBoundedly_UntilTheDefaultCeiling(int reaimCount, int expectedNext)
    {
        ApproachReaimDecision decision = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: (12, 10),
            inReachOfTarget: false,
            outsideDeclaredStance: false,
            reaimCount: reaimCount,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Now,
            deadlineMs: Deadline);

        decision.Action.Should().Be(ApproachReaimAction.Reaim);
        decision.TargetTile.Should().Be((12, 10));
        decision.NextReaimCount.Should().Be(expectedNext);
    }

    [Fact]
    public void AtDefaultMaxReaims_Exhausted_NeverLoopsForever()
    {
        ApproachReaimPolicy.DefaultMaxReaims.Should().Be(4);

        ApproachReaimDecision decision = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: (12, 10),
            inReachOfTarget: false,
            outsideDeclaredStance: false,
            reaimCount: ApproachReaimPolicy.DefaultMaxReaims,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Now,
            deadlineMs: Deadline);

        decision.Action.Should().Be(ApproachReaimAction.Exhausted);
        decision.ReasonCode.Should().Be("target_moved_during_approach");
        decision.TargetTile.Should().Be((12, 10));
        decision.NextReaimCount.Should().Be(ApproachReaimPolicy.DefaultMaxReaims);
    }

    [Fact]
    public void DeadlineExpired_OutOfReach_ReturnsDeadlineExpired_AndWinsOverExhaustion()
    {
        ApproachReaimDecision expired = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: (12, 10),
            inReachOfTarget: false,
            outsideDeclaredStance: false,
            reaimCount: 0,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Deadline + 1,
            deadlineMs: Deadline);

        expired.Action.Should().Be(ApproachReaimAction.DeadlineExpired);
        expired.ReasonCode.Should().Be("tool_approach_deadline_expired");
        expired.NextReaimCount.Should().Be(0);

        ApproachReaimDecision bothExpiredAndExhausted = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: (12, 10),
            inReachOfTarget: false,
            outsideDeclaredStance: false,
            reaimCount: ApproachReaimPolicy.DefaultMaxReaims,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Deadline + 1,
            deadlineMs: Deadline);

        bothExpiredAndExhausted.Action.Should().Be(
            ApproachReaimAction.DeadlineExpired,
            "the deadline check precedes the re-aim ceiling in the policy's own order");

        ApproachReaimDecision exactlyAtDeadline = ApproachReaimPolicy.Decide(
            hasLiveTargetResolver: true,
            liveTile: (12, 10),
            inReachOfTarget: false,
            outsideDeclaredStance: false,
            reaimCount: 0,
            maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
            nowMs: Deadline,
            deadlineMs: Deadline);

        exactlyAtDeadline.Action.Should().Be(ApproachReaimAction.Reaim, "expiry is strictly past the deadline");
    }

    [Fact]
    public void TerminalReasonCodes_MatchReceiptSchemaPattern()
    {
        string exhausted = ApproachReaimPolicy.Decide(
            true, (12, 10), false, false, ApproachReaimPolicy.DefaultMaxReaims,
            ApproachReaimPolicy.DefaultMaxReaims, Now, Deadline).ReasonCode!;
        string expired = ApproachReaimPolicy.Decide(
            true, (12, 10), false, false, 0,
            ApproachReaimPolicy.DefaultMaxReaims, Deadline + 1, Deadline).ReasonCode!;

        ReasonCodeSchema.IsMatch(exhausted).Should().BeTrue($"reasonCode '{exhausted}' must satisfy the bridge schema pattern");
        ReasonCodeSchema.IsMatch(expired).Should().BeTrue($"reasonCode '{expired}' must satisfy the bridge schema pattern");
    }

    [Fact]
    public void DeterministicLinearDrift_ConvergesWithinTheDefaultReaimCeiling()
    {
        RouteOutcome outcome = Simulate(
            actorStart: (0, 5),
            targetAt: tick => (6 + (tick / 2), 5));

        outcome.Action.Should().Be(ApproachReaimAction.ExecuteNow);
        outcome.ReaimCount.Should().BeLessThanOrEqualTo(ApproachReaimPolicy.DefaultMaxReaims);
        outcome.Ticks.Should().BeLessThan(200);
    }

    [Fact]
    public void DeterministicPatrol_ConvergesWithinTheDefaultReaimCeiling()
    {
        RouteOutcome outcome = Simulate(
            actorStart: (0, 6),
            targetAt: PatrolAt);

        outcome.Action.Should().Be(ApproachReaimAction.ExecuteNow);
        outcome.ReaimCount.Should().BeLessThanOrEqualTo(ApproachReaimPolicy.DefaultMaxReaims);
        outcome.Ticks.Should().BeLessThan(200);
    }

    [Fact]
    public void DeterministicZigzagRoute_ConvergesWithinTheDefaultReaimCeiling()
    {
        RouteOutcome outcome = Simulate(
            actorStart: (0, 5),
            targetAt: tick => (6 + (tick / 3), 5 + (tick % 2)));

        outcome.Action.Should().Be(ApproachReaimAction.ExecuteNow);
        outcome.ReaimCount.Should().BeLessThanOrEqualTo(ApproachReaimPolicy.DefaultMaxReaims);
        outcome.Ticks.Should().BeLessThan(200);
    }

    [Fact]
    public void DeterministicCardinalStanceRoute_ReaimsOffTheDiagonalAndConverges()
    {
        RouteOutcome outcome = Simulate(
            actorStart: (4, 4),
            targetAt: tick => tick == 0 ? (5, 5) : (6, 5),
            stance: ApproachStance.Cardinal);

        outcome.Action.Should().Be(ApproachReaimAction.ExecuteNow);
        outcome.ReaimCount.Should().Be(1, "a diagonal adjacency is inside Chebyshev-1 but outside the cardinal ring");
    }

    [Fact]
    public void SeededSlowerRandomWalks_ConvergeWithinDefaultMaxReaims()
    {
        for (int seed = 1; seed <= 60; seed++)
        {
            RouteOutcome outcome = Simulate(
                actorStart: (0, 5),
                targetAt: SlowerRandomRoute(seed));

            outcome.Action.Should().Be(
                ApproachReaimAction.ExecuteNow,
                $"seed {seed} must converge while the target is slower than the actor");
            outcome.ReaimCount.Should().BeLessThanOrEqualTo(
                ApproachReaimPolicy.DefaultMaxReaims,
                $"seed {seed} must not exceed the bounded re-aim count");
        }
    }

    [Fact]
    public void SeededFasterKitingRandomWalks_TerminateCleanlyWithExhausted()
    {
        for (int seed = 1; seed <= 60; seed++)
        {
            RouteOutcome outcome = Simulate(
                actorStart: (0, 5),
                targetAt: FasterKitingRoute(seed),
                maxTicks: 1_000);

            outcome.Action.Should().Be(
                ApproachReaimAction.Exhausted,
                $"seed {seed} cannot be caught by an equal-speed actor and must stop at the ceiling");
            outcome.ReasonCode.Should().Be("target_moved_during_approach");
            outcome.ReaimCount.Should().Be(ApproachReaimPolicy.DefaultMaxReaims);
            outcome.Ticks.Should().BeLessThan(
                1_000,
                $"seed {seed} must terminate rather than loop forever");
        }
    }

    private static (int X, int Y) PatrolAt(int tick)
    {
        const int span = 4;
        const int start = 10;
        int step = tick / 2;
        int offset = step % (2 * span);
        if (offset > span)
            offset = 2 * span - offset;
        return (start + offset, 6);
    }

    private static Func<int, (int X, int Y)> SlowerRandomRoute(int seed)
    {
        Random random = new(seed);
        List<(int X, int Y)> positions = new();
        (int dx, int dy)[] directions = { (1, 0), (-1, 0), (0, 1), (0, -1) };
        int x = 6;
        int y = 5;
        for (int tick = 0; tick < 2_000; tick++)
        {
            positions.Add((x, y));
            if (tick > 0 && tick % 4 == 0)
            {
                (int dx, int dy) step = directions[random.Next(directions.Length)];
                x = Math.Clamp(x + step.dx, 0, 15);
                y = Math.Clamp(y + step.dy, 0, 12);
            }
        }

        return tick => positions[Math.Min(tick, positions.Count - 1)];
    }

    private static Func<int, (int X, int Y)> FasterKitingRoute(int seed)
    {
        Random random = new(seed);
        List<(int X, int Y)> positions = new();
        int x = 6;
        int y = 5;
        for (int tick = 0; tick < 2_000; tick++)
        {
            positions.Add((x, y));
            x += 1;
            y = Math.Clamp(y + random.Next(-1, 2), 0, 20);
        }

        return tick => positions[Math.Min(tick, positions.Count - 1)];
    }

    private sealed record RouteOutcome(
        ApproachReaimAction Action,
        int ReaimCount,
        int Ticks,
        string? ReasonCode,
        (int X, int Y) Actor,
        (int X, int Y) Target);

    private static RouteOutcome Simulate(
        (int X, int Y) actorStart,
        Func<int, (int X, int Y)> targetAt,
        ApproachStance stance = ApproachStance.Any,
        int maxTicks = 10_000)
    {
        const long simulationDeadlineMs = 1_000_000;
        int tick = 0;
        int reaimCount = 0;
        (int X, int Y) actor = actorStart;
        (int X, int Y) liveTarget = targetAt(0);
        (int X, int Y)? stand = ApproachTileSelector.Select(
            new[] { liveTarget }, actor, _ => true, _ => true, stance);
        stand.Should().NotBeNull("the open grid always offers a ring tile");

        while (true)
        {
            while (actor != stand!.Value)
            {
                tick++;
                if (tick > maxTicks)
                    throw new InvalidOperationException($"approach simulation exceeded {maxTicks} ticks without settling");
                actor = StepToward(actor, stand.Value);
            }

            liveTarget = targetAt(tick);
            bool inReach = actor != liveTarget && Chebyshev(actor, liveTarget) <= 1;
            bool outsideDeclaredStance = stance == ApproachStance.Cardinal
                && !ApproachTileSelector.StandsWithin(liveTarget, actor, stance);
            ApproachReaimDecision decision = ApproachReaimPolicy.Decide(
                hasLiveTargetResolver: true,
                liveTile: liveTarget,
                inReachOfTarget: inReach,
                outsideDeclaredStance: outsideDeclaredStance,
                reaimCount: reaimCount,
                maxReaims: ApproachReaimPolicy.DefaultMaxReaims,
                nowMs: tick,
                deadlineMs: simulationDeadlineMs);

            if (decision.Action == ApproachReaimAction.Reaim)
            {
                reaimCount = decision.NextReaimCount;
                liveTarget = decision.TargetTile!.Value;
                stand = ApproachTileSelector.Select(
                    new[] { liveTarget }, actor, _ => true, _ => true, stance);
                stand.Should().NotBeNull();
                continue;
            }

            return new RouteOutcome(
                decision.Action,
                reaimCount,
                tick,
                decision.ReasonCode,
                actor,
                liveTarget);
        }
    }

    private static (int X, int Y) StepToward((int X, int Y) from, (int X, int Y) to) =>
        (from.X + Math.Sign(to.X - from.X), from.Y + Math.Sign(to.Y - from.Y));

    private static int Chebyshev((int X, int Y) a, (int X, int Y) b) =>
        Math.Max(Math.Abs(a.X - b.X), Math.Abs(a.Y - b.Y));
}

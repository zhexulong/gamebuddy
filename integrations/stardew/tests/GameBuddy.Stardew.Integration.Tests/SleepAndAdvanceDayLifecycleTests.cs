using System;
using System.IO;
using System.Linq;
using System.Reflection;
using FluentAssertions;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The cross-day lifecycle (<c>single_player_sleep_and_advance_day</c> plus the
/// multiplayer ready-barrier variants) is a coordinated lifecycle, not a wire
/// action, so its live behavior belongs to the fixture lane. These assertions
/// cover the surface that must fail closed without a live game: the opt-in config
/// gate and the constructor.
///
/// Live evidence (Stardew 1.6.15 / SMAPI 4.5.2, native-local fixture):
///   single player: state=passed; reasonCode=day_advanced; dayBefore=0 ->
///   dayAfter=1; savingObserved/savedObserved/dayStartedObserved=true.
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the pins here assert on repository source text because the native seam they cover cannot load in a headless runner, while the rest of the class constructs and calls product code for real; keeping both in one file keeps each pin beside the behaviour it protects.
public sealed class SleepAndAdvanceDayLifecycleTests
{
    private static string EvidencePath => Path.Combine(Path.GetTempPath(), "gamebuddy-sleep-lifecycle-test.json");

    private static SleepAndAdvanceDayLifecycleConfig ValidConfig => new()
    {
        Enable = true,
        EvidencePath = EvidencePath,
    };

    [Fact]
    public void ValidConfig_IsAccepted()
    {
        ValidConfig.IsValid.Should().BeTrue();
    }

    [Fact]
    public void DisabledConfig_IsRejected()
    {
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = false,
            EvidencePath = EvidencePath,
        };

        config.IsValid.Should().BeFalse();
    }

    [Fact]
    public void EmptyEvidencePath_IsAcceptedForAnExecutionOwnedNight()
    {
        // An execution-owned night (the wire `advance_day` action) has no file to
        // write: the bridge receipt carries the same facts, and the ledger mints
        // it. Requiring a path here would reject every such night.
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = string.Empty,
        };

        config.IsValid.Should().BeTrue();
    }

    [Fact]
    public void NonAbsoluteEvidencePath_IsRejected()
    {
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = "relative/evidence.json",
        };

        config.IsValid.Should().BeFalse();
    }

    [Theory]
    [InlineData(9)]
    [InlineData(3601)]
    public void OutOfRangeTimeout_IsRejected(int timeoutSeconds)
    {
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = EvidencePath,
            TimeoutSeconds = timeoutSeconds,
        };

        config.IsValid.Should().BeFalse();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(601)]
    public void OutOfRangeSettleFrameBudget_IsRejected(int settleFrameBudget)
    {
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = EvidencePath,
            SettleFrameBudget = settleFrameBudget,
        };

        config.IsValid.Should().BeFalse();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(36001)]
    public void OutOfRangeReadyBarrierBudget_IsRejected(int readyBarrierFrameBudget)
    {
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = EvidencePath,
            ReadyBarrierFrameBudget = readyBarrierFrameBudget,
        };

        config.IsValid.Should().BeFalse();
    }

    [Fact]
    public void MultiplayerReadyBarrierBudget_IsAcceptedWithinRange()
    {
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = EvidencePath,
            // A shared-world barrier may legitimately wait far longer than an
            // animation, so the budget must accept large frame counts.
            ReadyBarrierFrameBudget = 36000,
            TimeoutSeconds = 3600,
        };

        config.IsValid.Should().BeTrue();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(9)]
    public void OutOfRangeMinimumOnlineFarmers_IsRejected(int minimumOnlineFarmers)
    {
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = EvidencePath,
            MinimumOnlineFarmers = minimumOnlineFarmers,
        };

        config.IsValid.Should().BeFalse();
    }

    [Fact]
    public void TryStart_WithNullConfig_ReturnsNullAndStartsNothing()
    {
        SleepAndAdvanceDayLifecycle.TryStart(new DummyMonitor(), null).Should().BeNull();
    }

    [Fact]
    public void TryStart_WithInvalidConfig_ReturnsNullAndStartsNothing()
    {
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = "relative/evidence.json",
        };

        SleepAndAdvanceDayLifecycle.TryStart(new DummyMonitor(), config).Should().BeNull();
    }

    [Fact]
    public void TryStart_WithValidConfig_StartsTheLifecycle()
    {
        SleepAndAdvanceDayLifecycle? started = SleepAndAdvanceDayLifecycle.TryStart(new DummyMonitor(), ValidConfig);
        started.Should().NotBeNull();

        // STARTED, not merely constructed: what it hands back is a night waiting on its eligibility barrier with no
        // terminal verdict, which is the only state from which the crossing can still be settled.
        SleepAndAdvanceDayLifecycle lifecycle = started!;
        lifecycle.IsAwaitingEligibility.Should().BeTrue("a started lifecycle begins on the eligibility barrier");
        lifecycle.IsFinished.Should().BeFalse("nothing has happened yet, so no terminal state may be claimed");
        lifecycle.TerminalReasonCode.Should().BeEmpty("a night that has not ended owes no reason code");
    }

    // --- The night's published hour -------------------------------------------
    //
    // `Game1.NewDay` resets `timeOfDay` to 600 before the crossing is observable, so the settlement cannot read the
    // hour where it publishes it. The reading is taken every frame while the night's own day is still current, and it
    // is the maximum of those readings. A night no frame read must stay null: a co-op night judge turns an unreadable
    // hour into `not_measured`, and a fabricated early hour would pass it instead.

    [Fact]
    public void PreCrossingClock_KeepsTheLatestReadingOfTheNightSOwnDay()
    {
        SleepAndAdvanceDayLifecycle.LaterPreCrossingClock(null, 2210, dayStillCurrent: true).Should().Be(2210);
        SleepAndAdvanceDayLifecycle.LaterPreCrossingClock(2210, 2230, dayStillCurrent: true).Should().Be(2230);
        // A stale poll returning an earlier hour may not walk the night backwards.
        SleepAndAdvanceDayLifecycle.LaterPreCrossingClock(2230, 2210, dayStillCurrent: true).Should().Be(2230);
        SleepAndAdvanceDayLifecycle.LaterPreCrossingClock(null, 2600, dayStillCurrent: true).Should().Be(2600);
    }

    [Fact]
    public void PreCrossingClock_IgnoresEveryReadingFromAfterTheCrossing()
    {
        // The crossing reset the clock to 600, and that number belongs to the NEW day.
        SleepAndAdvanceDayLifecycle.LaterPreCrossingClock(2210, 600, dayStillCurrent: false).Should().Be(2210);
        SleepAndAdvanceDayLifecycle.LaterPreCrossingClock(null, 600, dayStillCurrent: false).Should().BeNull(
            "a night that saw no reading of its own day must report none rather than the new day's 06:00");
        foreach (int notAClock in new[] { 0, -10, 2700, 1061, 2261 })
            SleepAndAdvanceDayLifecycle.LaterPreCrossingClock(null, notAClock, dayStillCurrent: true).Should().BeNull();
    }

    [Fact]
    public void TheSettlementPublishesTheNightsHourBesideWhatProducedIt()
    {
        // The evidence file is all the paired co-op run reads, and its S3 slice is decided by this one field: a
        // settlement without `bedTime` makes the slice `not_measured` by construction, however real the night was. This
        // is the writer's OWN settlement, so removing the publication fails here by name instead of only in a live run.
        var lifecycle = SleepAndAdvanceDayLifecycle.TryStart(new DummyMonitor(), ValidConfig);
        lifecycle.Should().NotBeNull();

        var clocked = lifecycle!.NightSettlement(dayAfter: 5, daysAfter: 5, bedTime: 2210);
        clocked["bedTime"].Should().Be(2210);
        clocked["bedTimeSource"].Should().Be("pre_crossing_clock");
        clocked.Should().NotContainKey("bedTimeAbsent");

        // A night no frame read stays unread: the gap is named, never filled with the new day's 06:00.
        var unread = lifecycle.NightSettlement(dayAfter: 5, daysAfter: 5, bedTime: null);
        unread.Should().NotContainKey("bedTime");
        unread["bedTimeAbsent"].Should().Be("no_clock_reading_before_the_crossing");

        // The crossing's own day facts ride beside it, because the reader takes the night's identity from the settlement.
        clocked["dayAfter"].Should().Be(5);
        clocked.Should().ContainKey("dayBefore");
    }

    [Fact]
    public void TheReceiptEvidenceNamesTopologyOnce_EvenWhenTheSettlementAlsoCarriesIt()
    {
        SleepAndAdvanceDayLifecycle lifecycle = SleepAndAdvanceDayLifecycle.TryStart(new DummyMonitor(), ValidConfig)!;
        var settlement = new System.Collections.Generic.Dictionary<string, object?>
        {
            ["topology"] = "single_player",
            ["dayAfter"] = 1,
        };
        MethodInfo? build = typeof(SleepAndAdvanceDayLifecycle).GetMethod(
            "BuildReceiptEvidence", BindingFlags.Instance | BindingFlags.NonPublic);
        build.Should().NotBeNull("the lifecycle's flat receipt projection is the producer this case reads");

        string evidence = (string)build!.Invoke(lifecycle, new object?[] { "passed", "day_advanced", settlement })!;
        string[] topologyKeys = evidence.Split(';', StringSplitOptions.RemoveEmptyEntries)
            .Where(part => part.StartsWith("topology=", StringComparison.Ordinal))
            .ToArray();

        topologyKeys.Should().Equal(
            new[] { "topology=single_player" },
            "a flat key=value receipt can carry its topology once; the settlement's copy was the duplicate the slice parser refused");
    }

    // --- Pass-out hazard predicate --------------------------------------------
    //
    // Pass-out is an automatic native gate (Game1.cs:6452: `timeOfDay >= 2600 ||
    // stamina <= -15f` -> `player.startToPassOut()`), not something this lifecycle
    // may start. It must YIELD to it instead of competing for the same actor: the
    // path finder this lifecycle installs would otherwise keep issuing moves while
    // Farmer.performPassOut() runs `completelyStopAnimatingOrDoingAction()` +
    // `animateOnce(293)` (Farmer.cs:5766-5782).

    [Fact]
    public void PassOutPredicate_IsFalseWhenTheActorIsHealthy()
    {
        SleepAndAdvanceDayLifecycle.IsPassOutHazard(
            passedOut: false,
            spritePassingOut: false,
            nonCancelableBarrier: false).Should().BeFalse();
    }

    [Fact]
    public void PassOutPredicate_IsTrueWhenTheNativePipelineOwnsTheActor()
    {
        SleepAndAdvanceDayLifecycle.IsPassOutHazard(
            passedOut: true,
            spritePassingOut: false,
            nonCancelableBarrier: false).Should().BeTrue();
    }

    [Fact]
    public void PassOutPredicate_IsTrueWhileTheNativeAnimationIsRunning()
    {
        // This is the case that the earlier implementation missed: the animation
        // can be running before `passedOut` flips, and continuing to drive the
        // controller there is exactly the interference this predicate prevents.
        SleepAndAdvanceDayLifecycle.IsPassOutHazard(
            passedOut: false,
            spritePassingOut: true,
            nonCancelableBarrier: false).Should().BeTrue();
    }

    [Fact]
    public void PassOutPredicate_IsTrueForTheNonCancelableSharedWorldBarrier()
    {
        // PassOutNewDay() installs `ReadyCheckDialog("sleep", allowCancel: false)`
        // in a shared world (Game1.cs:10357-10360), which is a different ingress
        // from a normal bedtime ready check (that one is cancelable).
        SleepAndAdvanceDayLifecycle.IsPassOutHazard(
            passedOut: false,
            spritePassingOut: false,
            nonCancelableBarrier: true).Should().BeTrue();
    }

    [Fact]
    public void TheArchivedPassOutLineNamesTheThreeFactsThatProducedIt()
    {
        // The `yielded_to_native_pass_out` trace carries these three booleans and is
        // in memory only; the line that survives in the SMAPI log was one generic
        // sentence, so an archived night could not name the 2:00 AM pass-out.
        string line = SleepAndAdvanceDayLifecycle.FormatPassOutYieldLog(
            passedOut: true,
            spritePassingOut: false,
            nonCancelableBarrier: false);

        line.Should().Contain("passedOut=True");
        line.Should().Contain("spritePassingOut=False");
        line.Should().Contain("nonCancelableBarrier=False");
        // The phase the live runner greps the Mod log for must survive in it.
        line.Should().Contain("sleep lifecycle");

        // The two cases where `passedOut` has NOT flipped yet (the faint animation,
        // and the shared-world barrier) must read differently from the flip itself.
        SleepAndAdvanceDayLifecycle.FormatPassOutYieldLog(
                passedOut: false,
                spritePassingOut: true,
                nonCancelableBarrier: false)
            .Should().Contain("passedOut=False;spritePassingOut=True;");
        SleepAndAdvanceDayLifecycle.FormatPassOutYieldLog(
                passedOut: false,
                spritePassingOut: false,
                nonCancelableBarrier: true)
            .Should().Contain("spritePassingOut=False;nonCancelableBarrier=True");
    }

    [Fact]
    public void TheYieldLogsThatFormattedLineInsteadOfAGenericSentence()
    {
        // Pinning the formatter alone would pass even if the log call went back to a
        // second, generic sentence written beside it, so the call site is pinned too.
        string source = LifecycleSource();
        int method = source.IndexOf("private bool YieldToNativePassOut()", StringComparison.Ordinal);
        method.Should().BeGreaterThan(0, "the pass-out yield is the thing that writes the archived line");
        int next = source.IndexOf("internal static string FormatPassOutYieldLog", method, StringComparison.Ordinal);
        next.Should().BeGreaterThan(method);
        string body = source[method..next];

        body.Should().Contain("monitor.Log(");
        body.Should().Contain(
            "FormatPassOutYieldLog(passedOut, spritePassingOut, nonCancelableBarrier)",
            "the archived line must be the one formatted from the three observed facts");
    }

    private static string LifecycleSource()
    {
        return File.ReadAllText(Path.Combine(TestRepositoryPaths.FindRepositoryRoot(), "integrations/stardew/SleepAndAdvanceDayLifecycle.cs"));
    }

    [Fact]
    public void ValidConfig_AcceptsAMultiplayerMinimumOfTwoFarmers()
    {
        // A co-op night must not be advanced alone, so the driver declares 2.
        var config = new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = EvidencePath,
            MinimumOnlineFarmers = 2,
        };

        config.IsValid.Should().BeTrue();
    }

    // --- Day-start decision ----------------------------------------------------
    //
    // The date counter is NOT the day start. On the master it advances while
    // NewDay's save is still in flight; on a client it syncs over the network.
    // Measured live in co-op: the client saw delta==1 at the same moment the
    // master logged "before save", so a receipt built on the counter alone could
    // report success while the game was still writing to disk and the Agent could
    // dispatch the next action mid-save.

    [Fact]
    public void DayStartDecision_WaitsOnTheCounterAloneEvenWhenItHasAdvanced()
    {
        SleepAndAdvanceDayLifecycle.DecideDayStart(
            delta: 1,
            dayStartedObserved: false,
            dayStartWaitFrames: 0,
            budget: 3600,
            engineCrossingMenuStanding: false).Should().Be(SleepAndAdvanceDayLifecycle.DayStartOutcome.Waiting);
    }

    [Fact]
    public void DayStartDecision_ConfirmsOnlyOnceTheNewDayActuallyBegan()
    {
        SleepAndAdvanceDayLifecycle.DecideDayStart(
            delta: 1,
            dayStartedObserved: true,
            dayStartWaitFrames: 0,
            budget: 3600,
            engineCrossingMenuStanding: false).Should().Be(SleepAndAdvanceDayLifecycle.DayStartOutcome.Confirmed);
    }

    [Fact]
    public void DayStartDecision_ReportsHonestlyWhenTheNewDayNeverBegan()
    {
        // Reporting day_advanced here would forge a success the game never
        // reached, so the terminal must be day_start_not_observed instead.
        SleepAndAdvanceDayLifecycle.DecideDayStart(
            delta: 1,
            dayStartedObserved: false,
            dayStartWaitFrames: 3600,
            budget: 3600,
            engineCrossingMenuStanding: false).Should().Be(SleepAndAdvanceDayLifecycle.DayStartOutcome.NotObserved);
    }

    [Fact]
    public void DayStartDecision_WaitsWhileTheDayHasNotRolled()
    {
        SleepAndAdvanceDayLifecycle.DecideDayStart(
            delta: 0,
            dayStartedObserved: false,
            dayStartWaitFrames: 0,
            budget: 3600,
            engineCrossingMenuStanding: false).Should().Be(SleepAndAdvanceDayLifecycle.DayStartOutcome.Waiting);
    }

    [Fact]
    public void DayStartDecision_RejectsASecondRollover()
    {
        // A +2 jump means two rollovers ran under one bounded lifecycle.
        SleepAndAdvanceDayLifecycle.DecideDayStart(
            delta: 2,
            dayStartedObserved: true,
            dayStartWaitFrames: 0,
            budget: 3600,
            engineCrossingMenuStanding: false).Should().Be(SleepAndAdvanceDayLifecycle.DayStartOutcome.UnexpectedDelta);
    }

    // --- The engine's own end-of-night menu ------------------------------------
    //
    // `showEndOfNightStuff` (Game1.cs:9112-9161) pushes the summary onto `Game1.endOfNightMenus`, and the new day does
    // not begin until that stack has drained (Game1.cs:4292-4305). A summary standing after the sleep prompt was
    // answered is therefore a STEP OF THE CROSSING, not a modal holding the actor: the two waits below must not spend
    // their budget on it, and must not read it as a night that failed to cross.

    [Fact]
    public void TheNightThatCrossedBehindTheEngineSummaryIsNotReadAsAnUnsettledOne()
    {
        // MEASURED 2026-11-09 (`round42`, night 1), verbatim from the run:
        //   execution_receipt  reasonCode=lifecycle_deadline_exceeded   (the sleep request)
        //   world_fact         day_started  day_5                       <- the night DID cross
        //   MULTIDAY_NIGHT     {"day":1,"cause":"sleep_unsettled","bedTime":2040,"menus":["ShippingMenu"]}
        //
        // Replayed through the two waits that night actually spent its time in, frame by frame: the summary stood for
        // the whole of them, so not one frame of either wait was the night's own.
        const int budget = 300;
        int frames = 0;
        for (int frame = 0; frame < budget * 2; frame += 1)
        {
            SleepAndAdvanceDayLifecycle.SaveBoundaryOutcome decision = SleepAndAdvanceDayLifecycle.DecideSaveBoundary(
                saved: false,
                engineCrossingMenuStanding: true,
                frames,
                budget);
            decision.Should().Be(
                SleepAndAdvanceDayLifecycle.SaveBoundaryOutcome.EngineMenuHoldsTheFrame,
                "the save cannot begin while the engine's own summary stands, so no frame of this wait is the night's");
            if (decision == SleepAndAdvanceDayLifecycle.SaveBoundaryOutcome.Waiting)
                frames += 1;
        }

        frames.Should().Be(0, "a save that could not start is not a save the night missed");

        // And the day-start wait on the same frames: the counter had moved 4 -> 5, `DayStarted` had not arrived, and the
        // budget was spent - the reading that used to end this night without the crossing it had already taken.
        SleepAndAdvanceDayLifecycle.DecideDayStart(
                delta: 1,
                dayStartedObserved: false,
                dayStartWaitFrames: budget,
                budget,
                engineCrossingMenuStanding: true)
            .Should().Be(SleepAndAdvanceDayLifecycle.DayStartOutcome.Waiting);
    }

    [Fact]
    public void ANightNothingCrossesStillExpiresWhenNoEngineMenuOwnsTheStep()
    {
        // The distinction the fix must not lose: `sleep_unsettled` has to stay reachable, so a wait with nothing of the
        // engine's standing still spends its budget and still reports the day as unobserved.
        SleepAndAdvanceDayLifecycle.DecideSaveBoundary(
            saved: false,
            engineCrossingMenuStanding: false,
            frames: 300,
            budget: 300).Should().Be(SleepAndAdvanceDayLifecycle.SaveBoundaryOutcome.NotObserved);

        SleepAndAdvanceDayLifecycle.DecideDayStart(
                delta: 1,
                dayStartedObserved: false,
                dayStartWaitFrames: 300,
                budget: 300,
                engineCrossingMenuStanding: false)
            .Should().Be(SleepAndAdvanceDayLifecycle.DayStartOutcome.NotObserved);
    }

    [Fact]
    public void ASaveThatDidArriveOutranksTheEngineMenuThatWasStanding()
    {
        // The order is the invariant: the menu fact may not hold a save the engine has already taken.
        SleepAndAdvanceDayLifecycle.DecideSaveBoundary(
            saved: true,
            engineCrossingMenuStanding: true,
            frames: 299,
            budget: 300).Should().Be(SleepAndAdvanceDayLifecycle.SaveBoundaryOutcome.Saved);
    }

    // --- Fresh event edge ------------------------------------------------------
    //
    // SMAPI raises DayStarted "including when the player loads a save", so the
    // load-time edge already happened before the night is slept. The counter is
    // therefore only meaningful relative to a baseline, and these tests pin the
    // comparison itself: a sticky boolean (or a count compared against zero rather
    // than the baseline) would let the load-time edge satisfy the gate.

    [Fact]
    public void FreshEdge_IsFalseWhenTheBaselineWasNeverCaptured()
    {
        // Before the night begins there is no baseline, so no edge may count.
        SleepAndAdvanceDayLifecycle.HasFreshEdge(
            count: 1,
            baseline: 0,
            baselineCaptured: false).Should().BeFalse();
    }

    [Fact]
    public void FreshEdge_IsFalseForTheLoadTimeEdgeThatAlreadyFired()
    {
        // This is the exact live failure: one DayStarted fired at load, the
        // baseline was captured at 1, and the count is still 1. The night's new day
        // has NOT begun, so the gate must stay closed.
        SleepAndAdvanceDayLifecycle.HasFreshEdge(
            count: 1,
            baseline: 1,
            baselineCaptured: true).Should().BeFalse();
    }

    [Fact]
    public void IsMorningScreenUsable_AcceptsClearScreenAndCompanionLevelUp_WhileRejectingHostDialogs()
    {
        var levelUpMenu = new SleepAndAdvanceDayLifecycle.OvernightMenu(
            typeof(StardewValley.Menus.LevelUpMenu),
            SleepAndAdvanceDayLifecycle.OvernightMenuForwardAction.CompanionAnswers,
            "respond_level_up",
            "companion chooses level-up profession");
        var shippingMenu = new SleepAndAdvanceDayLifecycle.OvernightMenu(
            typeof(StardewValley.Menus.ShippingMenu),
            SleepAndAdvanceDayLifecycle.OvernightMenuForwardAction.LifecycleCommits,
            null,
            "host confirms shipping menu");

        SleepAndAdvanceDayLifecycle.IsMorningScreenUsable(noActiveMenu: true, standingMenu: null).Should().BeTrue();
        SleepAndAdvanceDayLifecycle.IsMorningScreenUsable(noActiveMenu: false, standingMenu: levelUpMenu).Should().BeTrue();
        SleepAndAdvanceDayLifecycle.IsMorningScreenUsable(noActiveMenu: false, standingMenu: shippingMenu).Should().BeFalse();
        SleepAndAdvanceDayLifecycle.IsMorningScreenUsable(noActiveMenu: false, standingMenu: null).Should().BeFalse();
    }

    [Fact]
    public void AwaitingModalWait_WaitsUnderBudgetThenReapproachesOnceThenFailsClosed()
    {
        SleepBedApproach.DecideAwaitingModalWait(
                waitFrames: 119,
                modalAppearBudget: 120,
                reapproachAttempts: 0,
                maxReapproaches: 1)
            .Should().Be(SleepBedApproach.AwaitingModalWaitOutcome.Waiting);

        SleepBedApproach.DecideAwaitingModalWait(
                waitFrames: 120,
                modalAppearBudget: 120,
                reapproachAttempts: 0,
                maxReapproaches: 1)
            .Should().Be(SleepBedApproach.AwaitingModalWaitOutcome.ReapproachBed);

        SleepBedApproach.DecideAwaitingModalWait(
                waitFrames: 120,
                modalAppearBudget: 120,
                reapproachAttempts: 1,
                maxReapproaches: 1)
            .Should().Be(SleepBedApproach.AwaitingModalWaitOutcome.NeverAppeared);
    }

    [Fact]
    public void AwaitingModalPhase_YieldsToPassOutAndDrivesReapproachDecision()
    {
        string source = LifecycleSource();
        int awaitingModal = source.IndexOf("case Phase.AwaitingModal:", StringComparison.Ordinal);
        int awaitingSettlement = source.IndexOf("case Phase.AwaitingSettlement:", awaitingModal, StringComparison.Ordinal);
        awaitingModal.Should().BeGreaterThan(0);
        awaitingSettlement.Should().BeGreaterThan(awaitingModal);
        string branch = source[awaitingModal..awaitingSettlement];
        string approachSource = File.ReadAllText(Path.Combine(TestRepositoryPaths.FindRepositoryRoot(), "integrations/stardew/SleepBedApproach.cs"));

        branch.Should().Contain(
            "this.YieldToNativePassOut",
            "2:00 AM pass-out occurring while AwaitingModal waits for the sleep prompt must hand off to pass-out rather than stalling across midnight");
        branch.Should().Contain(
            "SleepBedApproach.StepAwaitingModal(",
            "standing on the bed tile without a modal opening must re-approach once and fail bounded instead of spinning until the 540s deadline");
        approachSource.Should().Contain("if (yieldToNativePassOut())");
        approachSource.Should().Contain("DecideAwaitingModalWait(");
    }

    [Fact]
    public void StepOffBed_FailsClosedWhenDispatchedControllerClearsOnBedTileAndValidatesPlannedPath()
    {
        SleepBedApproach.DecideStepOff(
                stepOffBedPending: false,
                onBedTile: true,
                arrivalDispatched: false,
                hasActiveController: false)
            .Should().Be(SleepBedApproach.StepOffOutcome.Inactive);

        SleepBedApproach.DecideStepOff(
                stepOffBedPending: true,
                onBedTile: false,
                arrivalDispatched: true,
                hasActiveController: false)
            .Should().Be(SleepBedApproach.StepOffOutcome.Completed);

        SleepBedApproach.DecideStepOff(
                stepOffBedPending: true,
                onBedTile: true,
                arrivalDispatched: false,
                hasActiveController: false)
            .Should().Be(SleepBedApproach.StepOffOutcome.Dispatch);

        SleepBedApproach.DecideStepOff(
                stepOffBedPending: true,
                onBedTile: true,
                arrivalDispatched: true,
                hasActiveController: true)
            .Should().Be(SleepBedApproach.StepOffOutcome.Walking);

        SleepBedApproach.DecideStepOff(
                stepOffBedPending: true,
                onBedTile: true,
                arrivalDispatched: true,
                hasActiveController: false)
            .Should().Be(
                SleepBedApproach.StepOffOutcome.ResetStalled,
                "clearing or aborting the controller while still standing on bedTile must reset instead of blocking WalkToBed until timeout");

        string approachSource = File.ReadAllText(Path.Combine(TestRepositoryPaths.FindRepositoryRoot(), "integrations/stardew/SleepBedApproach.cs"));
        approachSource.Should().Contain(
            "pathToEndPoint?.Count > 0",
            "CreateStepOffController must skip step-off candidates whose PathFindController finds no path");
    }

    [Fact]
    public void PetPassThroughRetry_TriggersOnlyOnceWhenBedWalkStallsBeforeBed()
    {
        SleepBedApproach.ShouldRetryBedWalkWithPetPassThrough(
                arrivalDispatched: true,
                onBedTile: false,
                hasActiveController: false,
                petPassThroughApplied: false)
            .Should().BeTrue("an interrupted or blocked indoor walk before reaching bed must unlock farmhouse pets and replan once");

        SleepBedApproach.ShouldRetryBedWalkWithPetPassThrough(
                arrivalDispatched: true,
                onBedTile: false,
                hasActiveController: false,
                petPassThroughApplied: true)
            .Should().BeFalse("pet pass-through retry must remain bounded to one attempt");

        SleepBedApproach.ShouldRetryBedWalkWithPetPassThrough(
                arrivalDispatched: true,
                onBedTile: false,
                hasActiveController: true,
                petPassThroughApplied: false)
            .Should().BeFalse("an actively walking controller must not be interrupted mid-path");

        SleepBedApproach.ShouldRetryBedWalkWithPetPassThrough(
                arrivalDispatched: true,
                onBedTile: true,
                hasActiveController: false,
                petPassThroughApplied: false)
            .Should().BeFalse();

        string root = TestRepositoryPaths.FindRepositoryRoot();
        string approachSource = File.ReadAllText(Path.Combine(root, "integrations/stardew/SleepBedApproach.cs"));
        string hostScriptSource = File.ReadAllText(Path.Combine(root, "integrations/stardew/HostPlayerScript.cs"));
        approachSource.Should().Contain("AllowFarmHousePetsToPass");
        hostScriptSource.Should().Contain("AllowFarmHousePetsToPass");
    }

    [Fact]
    public void FreshEdge_IsTrueOnlyAfterAnEdgeFiresPastTheBaseline()
    {
        // The night's own DayStarted: the baseline was 1 and the count is now 2.
        SleepAndAdvanceDayLifecycle.HasFreshEdge(
            count: 2,
            baseline: 1,
            baselineCaptured: true).Should().BeTrue();
    }
}

/// <summary>
/// The bed walk is the one movement the lifecycle performs itself, so its shape is pinned here: it must use
/// a form of the native path finder that PLANS, and it must record what it planned.
///
/// PathFindController.cs:133-136 teleports the character onto the end point instead of searching when the
/// goal predicate is exactly isAtEndPoint and the location currently holds no farmers. That branch leaves
/// pathToEndPoint null, so a caller reading only that field cannot tell a silent placement from a failed
/// search. A predicate of our own cannot take the branch, which is why the walk passes one.
///
/// A behaviour test is impossible here (it needs a live FarmHouse and farmer), so this reads the source and
/// says so.
/// </summary>
public sealed class SleepBedWalkShapeTests
{
    private static string Source(string relativePath) =>
        File.ReadAllText(Path.Combine(RepositorySourcePath(), relativePath));

    private static string RepositorySourcePath()
    {
        return TestRepositoryPaths.FindRepositoryRoot();
    }

    [Fact]
    public void BedWalk_DoesNotUseTheTeleportCapableConstructor()
    {
        string source = Source("integrations/stardew/SleepAndAdvanceDayLifecycle.cs");

        source.Should().Contain("pathfind_to_bed_tile", "the trace must still name the walk");
        source.Should().NotContain(
            "new PathFindController(Game1.player, farmHouse, bedSpot, Game1.player.FacingDirection)",
            "that overload passes isAtEndPoint, whose constructor can teleport the actor instead of planning");
        source.Should().Contain("planned_tiles=", "the plan must be recorded so zero tiles cannot read as arrival");
        source.Should().Contain("bed_walk_unplanned");
    }
}

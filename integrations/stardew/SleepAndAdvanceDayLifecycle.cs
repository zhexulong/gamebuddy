using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Locations;
using StardewValley.Menus;
using StardewValley.Pathfinding;

namespace GameBuddy.Stardew;

/// <summary>
/// The cross-day lifecycle (<c>single_player_sleep_and_advance_day</c> and the
/// multiplayer ready-barrier variants, catalog coordinationContract
/// <c>host_save</c> / <c>native_ready_barrier</c>).
///
/// This is deliberately NOT a wire action: the Agent does not submit an execution
/// request and does not receive an action receipt. It is a bounded, typed
/// lifecycle that starts from a legal live sleep-eligible state, lets the native
/// sleep path run the way the native input paths do, and then observes the
/// native <c>Saving → Saved → DayStarted</c> pipeline. Every claim is read from
/// native facts; nothing is mirrored and no day is advanced by hand.
///
/// The two topologies drive genuinely different native machines
/// (<c>GameLocation.startSleep</c>, <c>GameLocation.doSleep</c>):
///
///  - Single player: <c>answerDialogue(Response)</c> → <c>startSleep</c> →
///    <c>doSleep</c> → <c>Game1.NewDay</c>. The lifecycle answers the
///    game-owned DialogueBox because the native keyboard/mouse paths do.
///  - Multiplayer: <c>startSleep</c> calls <c>netReady.SetLocalReady("sleep")</c>
///    and installs the game-owned <see cref="ReadyCheckDialog"/>, whose own
///    <c>update()</c> keeps the local ready state set and calls <c>doSleep</c>
///    once every required farmer is ready. The modal is a ready barrier, not a
///    yes/no question, so the lifecycle MUST NOT answer it. It declares ready by
///    letting the native path run, waits, and reports honestly — it never marks
///    another player ready and never forges the barrier, so a barrier that never
///    completes terminates as <c>requires_other_player</c>.
/// </summary>
internal sealed class SleepAndAdvanceDayLifecycle
{
    private const string Schema = "gamebuddy-sleep-lifecycle/v1";
    private static readonly JsonSerializerOptions EvidenceJsonOptions = new() { WriteIndented = true };
    private const string SleepReadyCheckId = "sleep";

    /// <summary>
    /// The night's one durable precondition: the actor is not in the farmhouse or the cabin she sleeps in.
    ///
    /// <para>
    /// ONE SPELLING, FOUR READERS. <see cref="HomeOf"/> is the declaration; the dispatch that receives the request
    /// (<c>RequestLocalAdvanceDay</c>) refuses from it, the eligibility gate below refuses from it, the receipt maps THIS
    /// name to <c>Rejected</c>, and the projection the companion reads (`snapshot-projection.ts` <c>sleepDayEndText</c>)
    /// states the same refusal about the same field (<c>sleepAdmitsHere</c>).
    /// </para>
    /// <para>
    /// A WAIT CANNOT CLEAR IT, and that is the difference between this reason and every other one below: a menu can be
    /// closed, a dialogue answered, the clock resumed, another farmer connected - but the actor can only stop being
    /// outdoors by WALKING, which is a step of a different programme, and no programme may be composed while this night's
    /// node is still running (`plan_action_not_composable_ahead`). Measured 2026-11-22 (<c>round93</c>, <c>plan_463</c>):
    /// <c>sleep()</c> submitted alone from Town reported <c>not_home</c> for 308 s, the <c>dismiss_modal</c> that could
    /// have changed the screen was refused as a lookahead, and the engine's 2:00 AM pass-out ended the run.
    /// </para>
    /// </summary>
    internal const string NotHomeReason = "not_home";

    /// <summary>The gate's success value: the night is eligible, so this is the one row of the table that is not a hold.</summary>
    internal const string EligibilityEntered = "ok";

    /// <summary>
    /// One reason <see cref="TryEnterEligibility"/> can refuse a night for, and WHO can clear it - the declaration the
    /// eligibility wait is bounded by.
    ///
    /// <para>
    /// THE POPULATION IS THIS TABLE, and its completeness is asserted rather than assumed: the reason literals the live
    /// gate assigns are read and must all be members (<c>BodyStateReachabilityMatrixTests</c>). A refusal added to the
    /// gate tomorrow joins the matrix without an edit here; one whose clearer is forgotten is a waiting state with no
    /// end, which is exactly the 308 s `not_home` measured.
    /// </para>
    /// <para>
    /// An empty <see cref="ClearedBy"/> is the whole distinction: a reason another turn can clear is a legitimately
    /// bounded frame wait, and one nothing can clear is a terminal on its own reason.
    /// </para>
    /// </summary>
    internal sealed record EligibilityReason(string Code, string ClearedBy, bool IsPrefix = false);

    /// <summary>Every reason the eligibility gate can answer with, refusal or not. See <see cref="EligibilityReason"/>.</summary>
    internal static readonly IReadOnlyList<EligibilityReason> EligibilityReasons = new[]
    {
        // The gate's own success value: the night is in, so it is the one row that is not a hold.
        new EligibilityReason(EligibilityEntered, "the gate admitted the night"),
        new EligibilityReason(NotHomeReason, string.Empty),
        new EligibilityReason("already_new_day", "the day has already crossed, so this night is over"),
        new EligibilityReason("time_paused", "the clock resumes when the box that paused it is dismissed"),
        new EligibilityReason("passed_out", "the engine's own pass-out pipeline ends"),
        new EligibilityReason("menu_open", "dismiss_modal closes an audited menu and answer_dialogue answers a box"),
        new EligibilityReason("dialogue_up", "answer_dialogue answers the box"),
        new EligibilityReason("event_up", "the cutscene ends on its own"),
        new EligibilityReason("awaiting_online_farmers:", "another farmer connects", IsPrefix: true),
    };

    /// <summary>The provenance of a settlement's <c>bedTime</c>: the latest clock read while the night's day was current.</summary>
    internal const string PreCrossingClockSource = "pre_crossing_clock";

    /// <summary>The settlement's own reason for a night with no readable hour, named so a gap cannot read as an early night.</summary>
    internal const string PreCrossingClockAbsent = "no_clock_reading_before_the_crossing";

    /// <summary>The engine's last in-day clock value (<c>2600</c> is 02:00 of the following morning).</summary>
    internal const int MaximumTimeOfDay = 2600;

    /// <summary>The engine's native update rate: one tick per sixtieth of a second, so a budget in seconds is a product.</summary>
    internal const int EngineTicksPerSecond = 60;

    /// <summary>Seconds the rollover may take before continuing; the day fact is the authority, so this never blocks.</summary>
    internal const int SaveBoundaryFrameBudget = 5 * EngineTicksPerSecond;

    /// <summary>
    /// Bounds how long the lifecycle may wait to become eligible. The operational
    /// deadline only starts at eligibility, so a lifecycle that never becomes
    /// eligible (actor passed out, menu open, wrong time) would otherwise spin
    /// forever and be misreported as a generic timeout.
    /// </summary>
    internal const int EligibilityFrameBudget = 600 * EngineTicksPerSecond;

    /// <summary>
    /// Frames to keep waiting for the new day to truly begin (SMAPI DayStarted)
    /// once the date counter has advanced. The counter alone is NOT the day
    /// start: on the master it advances while the save is still in flight, and on
    /// a client it syncs over the network; both happen before the new day is
    /// actually playable. Claiming <c>day_advanced</c> before DayStarted would
    /// let the Agent act mid-save.
    ///
    /// The budget is the ACTION's own (its descriptor allows 540 s), not a tighter
    /// one of its own: measured live, a native night had not reached DayStarted 60 s
    /// after the counter advanced - the run reported <c>day_start_not_observed</c> and
    /// then the new day's own snapshot arrived (dayOfMonth +1, clock +120, actionable)
    /// - so the previous 3600-frame budget was reporting the engine as late clock rather
    /// than the night as unfinished. The lifecycle's overall <c>timeoutSeconds</c>
    /// deadline still bounds this, so a night that genuinely never starts cannot spin.
    /// </summary>
    private const int DayStartFrameBudget = 540 * EngineTicksPerSecond;
    private const int ModalAppearFrameBudget = 2 * EngineTicksPerSecond;
    private const int MaxBedPromptReapproaches = 1;

    private readonly int minimumOnlineFarmers;

    private readonly IMonitor monitor;
    private readonly string evidencePath;
    private readonly int settleFrameBudget;
    private readonly int readyBarrierFrameBudget;
    private readonly Func<DateTimeOffset> clock;
    private readonly Func<ShippingMenu, bool> commitShippingSummary;
    private readonly int timeoutSeconds;
    private DateTimeOffset deadline;
    private readonly List<string> trace = new();

    private Phase phase = Phase.AwaitingEligibility;
    private int settlementMenuStandingFrames;
    private string lastEligibilityReason = string.Empty;
    private int eligibilityWaitFrames;
    private PathFindController? installedController;
    private bool yieldedToPassOut;
    private string enteredVia = "native_sleep_prompt";
    private bool arrivalDispatched;
    private bool petPassThroughApplied;
    private int awaitingModalFrames;
    private int bedPromptReapproachAttempts;
    private bool stepOffBedPending;
    private bool answerDispatched;
    private bool savedTraceLogged;
    private int settleFrames;
    private int readyBarrierFrames;
    private int saveBoundaryFrames;
    /// <summary>True once the save-boundary budget expired without observing a save, so the receipt can say so.</summary>
    private bool saveBoundaryNotObserved;
    private int ticks;
    private int dayBefore;
    private int daysBefore;
    private bool dayBaselineCaptured;
    private bool multiPlayer;
    private bool savingObserved;
    private int dayStartWaitFrames;

    /// <summary>
    /// The hour the night took the actor: the latest <c>Game1.timeOfDay</c> read while the night's own day was still
    /// current, or null when no reading was ever taken.
    ///
    /// <para>
    /// NOT the clock at the settlement. <c>Game1.NewDay</c> resets <c>timeOfDay</c> to 600 before the crossing is
    /// observable, so a lifecycle that read the clock where it publishes the settlement would report 06:00 for a night
    /// that took the farmer at 22:10 - and a co-op night judge requiring an hour would then compare two farmers by a
    /// number neither of them produced. The reading is therefore taken every frame while the PRE-CROSSING day is still
    /// current, and it is the maximum rather than the last: the clock only advances within a day, so the latest value
    /// seen is the hour the night began even if a later poll returned a stale projection.
    /// </para>
    /// <para>
    /// The evidence file publishes it as the settlement's <c>bedTime</c> beside its <c>bedTimeSource</c>
    /// (<see cref="PreCrossingClockSource"/>), or as <c>bedTimeAbsent</c> with the reason when this is null. A night
    /// whose clock could not be read must stay unreadable rather than be filled in: the paired run's night judge turns
    /// an unreadable hour into <c>not_measured</c>, a different fact from an early night.
    /// </para>
    /// </summary>
    private int? bedTimeBeforeTheCrossing;

    // Event edges are COUNTERS, not sticky flags. The load-time Saved/DayStarted
    // fire long before the night is slept, so a boolean would already be true when
    // the night begins and the gate below would be vacuous. Measured live: the
    // host's sticky dayStartedObserved was set at 23:02:34 by the initial load,
    // and the lifecycle then minted day_advanced at 23:02:49 while the real save
    // only began at 23:02:49 and the new day started at 23:02:51.
    private int savedCount;
    private int dayStartedCount;
    private int savedBaseline;
    private int dayStartedBaseline;
    private bool eventEdgeBaselineCaptured;
    private bool readyCheckObserved;
    private int readyAtCompletion;
    private int requiredAtCompletion;
    private bool finished;

    /// <summary>
    /// The settlement menu this lifecycle has already dispatched the engine commit for.
    ///
    /// `okClicked` is not idempotent in effect: it restarts the outro fade (ShippingMenu.cs:690-696), so dispatching
    /// it again while that outro runs freezes it. The commit is therefore dispatched once per menu INSTANCE, however
    /// many frames or terminals ask for it.
    /// </summary>
    private ShippingMenu? committedShippingSummary;

    /// <summary>What this lifecycle's terminal left a standing settlement menu as.</summary>
    private SettlementMenuOutcome settlementMenuOutcome;

    /// <summary>
    /// What this lifecycle did with the engine's own end-of-night menu while it waited for its crossing.
    ///
    /// Separate from <see cref="settlementMenuOutcome"/> because the two are different acts at different times: this one
    /// is the crossing's own step (the night could not begin until it drained), that one is what the terminal left
    /// standing after it had already finished. A receipt that reported only the latter said `none` about the menu the
    /// lifecycle itself had just advanced.
    /// </summary>
    private SettlementMenuOutcome engineCrossingMenuOutcome;

    /// <summary>
    /// The last `menu=...;step=...;phase=...` this lifecycle wrote about the engine's menu owning a frame, so a menu that
    /// stands for a whole model turn writes one line instead of thousands.
    /// </summary>
    private string? engineCrossingMenuDetail;

    /// <summary>
    /// The menu instance this lifecycle has already tried to release, so one refusal is one attempt.
    ///
    /// Same reason as <see cref="committedShippingSummary"/>, different cost: a menu whose `readyToClose` answers false, or
    /// whose cancel throws, would otherwise be met again sixty times a second for the rest of the night.
    /// </summary>
    private IClickableMenu? releasedUnrecognisedMenu;

    /// <summary>
    /// Every distinct reading this night produced for a menu no part of it raised, in order, for the receipt and the
    /// evidence file. Bounded by type x phase x outcome rather than by frames: the same menu standing for a whole model
    /// turn is one fact, not three thousand.
    /// </summary>
    private readonly List<string> unrecognisedOvernightMenus = new();

    /// <summary>
    /// Terminal outcome handed back to the owning execution. The lifecycle is the
    /// mechanism owner; the wire receipt is still minted by the one execution
    /// ledger, so both the evidence file and the bridge receipt describe the same
    /// run rather than two authorities.
    /// </summary>
    internal string TerminalState { get; private set; } = string.Empty;

    internal string TerminalReasonCode { get; private set; } = string.Empty;

    internal string TerminalEvidence { get; private set; } = string.Empty;

    /// <summary>
    /// Whether the night is accepted but cannot start yet - the actor is not where the sleep can begin.
    ///
    /// Exposed because body ownership depends on it: a dispatched night that is still waiting does not own the actor,
    /// and the companion has to be able to walk home for it to ever begin (measured 2026-10-20: an outdoor
    /// `advance_day` held the body as committed, refused the `enter_exit` that would have brought the actor inside, and
    /// ran until the engine's 2:00 AM pass-out).
    /// </summary>
    internal bool IsAwaitingEligibility => this.phase == Phase.AwaitingEligibility;

    /// <summary>
    /// True once this lifecycle has handed its terminal back and stopped owning anything.
    ///
    /// `Update` reports completion and the Mod then drops the handle, so a caller that must act only when NOTHING owns
    /// the rollover menus needs to see both that state and the dropped handle. Exposed as a property rather than
    /// inferred from the phase because a finished lifecycle keeps reporting its last phase.
    /// </summary>
    internal bool IsFinished => this.finished;

    /// <summary>
    /// The terminal's disposition of a morning-after settlement menu, named so a receipt can state it.
    /// </summary>
    internal enum SettlementMenuOutcome
    {
        /// <summary>No settlement menu was standing when the lifecycle settled.</summary>
        NotPresent,

        /// <summary>One was standing and this lifecycle had already dispatched its commit, so the outro owns it.</summary>
        AlreadyCommitted,

        /// <summary>One was standing and the engine commit was dispatched now.</summary>
        Committed,

        /// <summary>One was standing and the engine commit seam could not be reached.</summary>
        CommitUnavailable,

        /// <summary>One was standing, the seam ran, and it threw. The menu is still standing and the receipt says so.</summary>
        CommitFailed,
    }

    /// <summary>
    /// What the day boundary did with a question that was still on screen when the new day began.
    /// </summary>
    internal enum StandingQuestionOutcome
    {
        /// <summary>No question was standing.</summary>
        NotAQuestion,

        /// <summary>The question is the day's own: something asked it after this day began, and it is left alone.</summary>
        AskedByThisDay,

        /// <summary>The question was raised before this day began and was closed. Nothing was answered.</summary>
        Dismissed,
    }

    private enum Phase
    {
        AwaitingEligibility,
        WalkingToBed,
        AwaitingModal,
        AwaitingSettlement,
        AwaitingPassOutPipeline,
        AwaitingReadyBarrier,
        AwaitingSave,
        AwaitingDayStart,
    }

    private SleepAndAdvanceDayLifecycle(
        IMonitor monitor,
        SleepAndAdvanceDayLifecycleConfig config,
        Func<DateTimeOffset> clock,
        Func<ShippingMenu, bool>? commitShippingSummary)
    {
        this.monitor = monitor;
        this.commitShippingSummary = commitShippingSummary ?? EngineShippingCommit;
        this.evidencePath = config.EvidencePath;
        this.settleFrameBudget = Math.Clamp(config.SettleFrameBudget, 1, 600);
        // The ready barrier is a different budget from the modal settle: other
        // players may legitimately take much longer than an animation.
        this.readyBarrierFrameBudget = Math.Clamp(config.ReadyBarrierFrameBudget, 1, 36000);
        this.minimumOnlineFarmers = Math.Clamp(config.MinimumOnlineFarmers, 1, 8);
        this.clock = clock;
        this.timeoutSeconds = Math.Clamp(config.TimeoutSeconds, 10, 3600);
        // The budget starts when the lifecycle actually begins, not when the Mod
        // entry constructed it: loading a save and attaching a Farmhand can take
        // tens of seconds, and charging that against the lifecycle would make a
        // healthy run look like a timeout.
        this.deadline = DateTimeOffset.MaxValue;
    }

    /// <summary>Fail-closed construction: an invalid config starts nothing.</summary>
    /// <param name="monitor">The Mod log the lifecycle reports through.</param>
    /// <param name="config">The opt-in configuration; an invalid one starts nothing.</param>
    /// <param name="clock">The wall clock the deadline is measured against.</param>
    /// <param name="commitShippingSummary">
    /// The engine commit seam, or null for the installed engine's own. Injected rather than hidden so a headless test
    /// can observe that a terminal really dispatches the commit, without a running game's audio track and player that
    /// `okClicked` itself dereferences (ShippingMenu.cs:690-696 -> Game1.changeMusicTrack -> Game1.player).
    /// </param>
    internal static SleepAndAdvanceDayLifecycle? TryStart(
        IMonitor monitor,
        SleepAndAdvanceDayLifecycleConfig? config,
        Func<DateTimeOffset>? clock = null,
        Func<ShippingMenu, bool>? commitShippingSummary = null)
    {
        if (config is not { IsValid: true })
            return null;
        var lifecycle = new SleepAndAdvanceDayLifecycle(
            monitor,
            config,
            clock ?? (() => DateTimeOffset.UtcNow),
            commitShippingSummary);
        monitor.Log(
            $"GameBuddy sleep lifecycle started; evidence='{config.EvidencePath}'; "
                + $"settleBudget={lifecycle.settleFrameBudget}; readyBarrierBudget={lifecycle.readyBarrierFrameBudget}.",
            LogLevel.Info);
        return lifecycle;
    }

    /// <summary>
    /// Whether this lifecycle still has a way to commit a standing settlement sheet.
    ///
    /// <para>
    /// The phases that commit one are the ones that meet it: <see cref="Phase.AwaitingModal"/> (the rollover pushes the
    /// summary before the prompt, `Game1.cs:9112-9161`) and the three waits for this lifecycle's own crossing
    /// (<see cref="Phase.AwaitingSettlement"/>, <see cref="Phase.AwaitingSave"/>, <see cref="Phase.AwaitingDayStart"/>),
    /// where the summary is the engine's next step of the very night being crossed and
    /// <see cref="AdvanceEngineCrossingMenu"/> advances it. A night the engine took by its own 2:00 AM pass-out never
    /// walks to the bed - the engine moves the actor - and reaches the summary through the crossing waits instead.
    /// </para>
    /// <para>
    /// MEASURED 2026-10-31: the clock read 2600 (02:00), the engine warped to FarmHouse and ran `NewDay`, the new day
    /// opened at 600, and `menu=ShippingMenu` then stood for the rest of the run. A lifecycle from the previous
    /// `advance_day` was still alive and NOT finished, so the day start's guard answered "someone owns this" and
    /// skipped - while that someone had no way left to act. Four earlier commits (`1b70f08e`, `541775c2`, `4357a95b`,
    /// `76c51da4`) all asked "has the lifecycle FINISHED", which is a question about its progress rather than about
    /// its capability, and the two come apart exactly here.
    /// </para>
    /// </summary>
    internal bool CanStillCommitSettlementMenu => !this.finished && this.phase is Phase.AwaitingModal
        or Phase.AwaitingSettlement
        or Phase.AwaitingSave
        or Phase.AwaitingDayStart;

    /// <summary>The native event edges this lifecycle consumes, forwarded by ModEntry.</summary>
    internal void ObserveSaved()
    {
        this.savedCount++;
    }

    internal void ObserveDayStarted()
    {
        this.dayStartedCount++;
    }

    /// <summary>
    /// True once THIS night's save has been observed. Deliberately derived by
    /// counting edges relative to the baseline captured when the night began, so
    /// the load-time Saved cannot satisfy it.
    /// </summary>
    private bool NightSavedObserved => HasFreshEdge(this.savedCount, this.savedBaseline, this.eventEdgeBaselineCaptured);

    /// <summary>
    /// True once THIS night's new day has actually begun. The date counter alone
    /// is not the day start (it advances mid-save on the master and syncs early on
    /// a client), and the load-time DayStarted is not this night's either.
    /// </summary>
    private bool NightDayStartedObserved =>
        HasFreshEdge(this.dayStartedCount, this.dayStartedBaseline, this.eventEdgeBaselineCaptured);

    /// <summary>
    /// A fresh native edge relative to the baseline captured when this night
    /// began. SMAPI raises DayStarted "including when the player loads a save"
    /// (and Saved on load too), so a sticky boolean is already true before the
    /// night is slept: the load-time edge would satisfy the day-start gate and the
    /// receipt would claim day_advanced while the real save had not even started.
    /// Measured live: the host's sticky flag was set by the initial load at
    /// 23:02:34, and day_advanced was minted at 23:02:49 while the real save began
    /// at 23:02:49 and the new day started at 23:02:51.
    /// </summary>
    internal static bool HasFreshEdge(int count, int baseline, bool baselineCaptured)
        => baselineCaptured && count > baseline;

    /// <summary>Returns true once the lifecycle reached a terminal state.</summary>
    internal bool Update()
    {
        if (this.finished)
            return true;

        if (this.clock() > this.deadline)
        {
            this.Finish("blocked", "lifecycle_deadline_exceeded", null);
            return true;
        }

        if (!Context.IsWorldReady || Game1.player is null)
            return false;

        this.ticks++;
        this.ObservePreCrossingClock();

        Phase phaseBefore = this.phase;
        bool terminal = this.Step();
        if (this.phase != phaseBefore && !this.finished)
            this.monitor.Log($"GameBuddy sleep lifecycle {phaseBefore} -> {this.phase} (topology={this.Topology()}).", LogLevel.Info);
        if (!terminal && this.ticks % 600 == 0 && !this.finished)
            // The three facts the day-start decision is made OF, published with the wait that is made from them.
            // Run g27 crossed the first night with every menu closed by the product and the world reporting day 6,
            // and the receipt was still missing - and there was no way to tell WHICH fact never arrived (the save,
            // its completion, or SMAPI's own DayStarted). `wait_frames` is included because exhausting it is a NAMED
            // outcome (`day_start_not_observed`), not a hang.
            this.monitor.Log(
                $"GameBuddy sleep lifecycle still in {this.phase} (topology={this.Topology()}). "
                + $"saving={this.savingObserved.ToString().ToLowerInvariant()};"
                + $"saved={this.NightSavedObserved.ToString().ToLowerInvariant()};"
                + $"day_started={this.NightDayStartedObserved.ToString().ToLowerInvariant()};"
                + $"delta={(Game1.Date?.TotalDays ?? 0) - this.dayBefore};"
                + $"wait_frames={this.dayStartWaitFrames}/{DayStartFrameBudget};"
                + $"is_saving={Game1.game1.IsSaving.ToString().ToLowerInvariant()};"
                // THE BARRIER'S OWN NUMBERS, beside the wait made from them. Run 36 held this frame at
                // `AwaitingReadyBarrier … day_started=false` for thousands of frames while the Host had already answered the
                // ready check and `Game1.NewDay` had run, and this line could not say whether her client counted him ready.
                + $"ready={this.ReadyCount()}/{this.RequiredCount()};"
                + $"local_ready={Game1.netReady.IsReady(SleepReadyCheckId).ToString().ToLowerInvariant()};"
                // THE EDGE'S OWN COUNT, so "the day never started here" can be split from "the server never sent it":
                // `day_started` is a fresh SMAPI `DayStarted` edge since the baseline, and a count that does not move
                // says the event never fired on this client (run 39: the master had crossed and this side had not).
                + $"day_started_count={this.dayStartedCount};day_started_baseline={this.dayStartedBaseline};"
                // WHERE THE BED ANSWER WENT, beside the readiness that should have followed from it.
                + $"answer={NativeSleepPrompt.LastAnswerTrace}",
                LogLevel.Info);
        return terminal;
    }

    private bool Step()
    {
        switch (this.phase)
        {
            case Phase.AwaitingEligibility:
                // Check the native pass-out hazard BEFORE the eligibility wait.
                // Pass-out can begin while the actor is still ineligible (for
                // example a menu is open, or the actor is not home yet). Without
                // this the lifecycle would block on a reason like "passed_out"
                // until the eligibility budget expired and then misreport a night
                // it should simply have observed.
                if (this.YieldToNativePassOut())
                    return false;
                if (!this.TryEnterEligibility(out string eligibilityReason))
                {
                    // A REASON WAITING CANNOT CLEAR IS NOT A WAIT, AND IT IS NOT A 600 s BUDGET EITHER. The bound below
                    // was the only thing standing between an outdoor `sleep` and the engine's own 2:00 AM pass-out: the
                    // actor cannot walk herself home, the programme that would has been refused while this node runs, and
                    // nothing else can change where she stands. So the night ends here, on the reason itself, and the
                    // receipt says a fact rather than a duration - measured 2026-11-22 (`round93`): 308 s of `not_home`
                    // that the pass-out, not the budget, finally ended.
                    //
                    // THE WAIT ASKS ONE DECISION (`DecideEligibilityWait`): the bound the matrix reads and the bound a
                    // live frame spends are one answer rather than two spellings of it.
                    this.eligibilityWaitFrames++;
                    EligibilityWaitOutcome wait = DecideEligibilityWait(eligibilityReason, this.eligibilityWaitFrames, EligibilityFrameBudget);
                    if (wait == EligibilityWaitOutcome.TerminalOnReason)
                    {
                        this.Finish(
                            NotHomeReason,
                            NotHomeReason,
                            new Dictionary<string, object?>
                            {
                                ["topology"] = this.Topology(),
                                ["eligibilityReason"] = eligibilityReason,
                            });
                        return true;
                    }
                    // A lifecycle that never becomes eligible is indistinguishable
                    // from one that never ran. Report why, bounded, on the game log.
                    if (eligibilityReason != this.lastEligibilityReason)
                    {
                        this.lastEligibilityReason = eligibilityReason;
                        this.monitor.Log($"GameBuddy sleep lifecycle waiting: {eligibilityReason}", LogLevel.Info);
                    }
                    else if (this.eligibilityWaitFrames % 600 == 0)
                    {
                        this.monitor.Log($"GameBuddy sleep lifecycle still waiting: {eligibilityReason}", LogLevel.Info);
                    }
                    // The status budget starts at eligibility, so a lifecycle that
                    // never becomes eligible has no deadline at all and would spin
                    // forever. Bound that separately and report the REAL reason:
                    // "we never slept because the actor was passed out / a menu
                    // was open" is not a generic timeout and must not be reported
                    // as one.
                    if (wait == EligibilityWaitOutcome.BudgetExhausted)
                    {
                        this.Finish(
                            "blocked",
                            $"never_eligible:{eligibilityReason}",
                            new Dictionary<string, object?>
                            {
                                ["topology"] = this.Topology(),
                                ["eligibilityReason"] = eligibilityReason,
                            });
                        return true;
                    }
                    return false;
                }
                this.trace.Add($"eligible={eligibilityReason};topology={this.Topology()}");
                // Start the bounded budget here: this is the first moment the
                // lifecycle owns a live, eligible actor.
                this.deadline = this.clock().AddSeconds(this.timeoutSeconds);
                this.monitor.Log($"GameBuddy sleep lifecycle eligible: {eligibilityReason}; topology={this.Topology()}.", LogLevel.Info);
                // A NIGHT THAT IS ALREADY AT ITS BARRIER HAS NOTHING LEFT TO WALK TO. Her answer ran `startSleep`, which
                // published readiness and installed the engine's `ReadyCheckDialog`, so the bed is behind her and the
                // prompt is gone: the only remaining step is `WaitForReadyBarrier`, which declares her ready through the
                // engine's own call. Walking to the bed (or waiting for a prompt that cannot appear again) would drive the
                // actor the barrier is holding.
                //
                // THE BASELINE IS TAKEN HERE, because every "did this night cross" reading is relative to it: the phase
                // that normally takes it is `AwaitingModal`, which this entry skips.
                if (NativeSleepPrompt.IsReadyBarrier(Game1.activeClickableMenu))
                {
                    this.enteredVia = "native_ready_barrier";
                    this.CaptureDayBaseline();
                    this.trace.Add($"entered_at_own_ready_barrier;ready={this.ReadyCount()}/{this.RequiredCount()}");
                    this.phase = Phase.AwaitingReadyBarrier;
                    return false;
                }
                this.phase = Phase.WalkingToBed;
                return false;

            case Phase.WalkingToBed:
                // Pass-out is an AUTOMATIC native gate, not an action this
                // lifecycle may start or race. Game1.cs:6452 fires
                // `player.startToPassOut()` when `timeOfDay >= 2600 ||
                // player.stamina <= -15f`, and Farmer.performPassOut()
                // (Farmer.cs:5766-5782) answers by calling
                // `completelyStopAnimatingOrDoingAction()` + `animateOnce(293)`.
                // If THAT happened, continuing to drive PathFindController here
                // would fight the native animation for the same actor.
                if (this.YieldToNativePassOut())
                    return false;
                // The prompt may already be standing (the walk finished on an earlier attempt): there is no walk left to
                // do, and the box is this lifecycle's to answer.
                if (NativeSleepPrompt.IsStanding(Game1.activeClickableMenu as DialogueBox) || this.WalkToBed())
                    this.phase = Phase.AwaitingModal;
                return false;

            case Phase.AwaitingModal:
                return SleepBedApproach.StepAwaitingModal(
                    this.YieldToNativePassOut, this.AdvanceEngineCrossingMenu, () => this.finished, this.CaptureDayBaseline,
                    () => this.dayBefore, () => { this.phase = Phase.AwaitingSettlement; }, () => { this.phase = Phase.WalkingToBed; },
                    this.Topology, (s, r, e) => this.Finish(s, r, e), this.monitor, this.trace,
                    ref this.awaitingModalFrames, ref this.bedPromptReapproachAttempts, ref this.arrivalDispatched, ref this.stepOffBedPending,
                    ModalAppearFrameBudget, MaxBedPromptReapproaches);

            case Phase.AwaitingSettlement:
                return this.AnswerSleepPrompt();

            case Phase.AwaitingPassOutPipeline:
                return this.AwaitForPassOutPipeline();

            case Phase.AwaitingReadyBarrier:
                return this.WaitForReadyBarrier();

            case Phase.AwaitingSave:
                return this.ObserveSaveBoundary();

            case Phase.AwaitingDayStart:
                return this.EvaluateDayStart();
        }

        return false;
    }

    /// <summary>
    /// Take this frame's reading of the hour, while the night's own day is still current. See
    /// <see cref="bedTimeBeforeTheCrossing"/> for why the reading is taken here and not at the settlement.
    /// </summary>
    private void ObservePreCrossingClock()
    {
        bool dayStillCurrent = this.dayBaselineCaptured
            && Game1.Date is not null
            && Game1.Date.TotalDays == this.dayBefore;
        this.bedTimeBeforeTheCrossing = LaterPreCrossingClock(this.bedTimeBeforeTheCrossing, Game1.timeOfDay, dayStillCurrent);
    }

    /// <summary>
    /// The later of two readings of the same day's clock, or <paramref name="current"/> unchanged when this frame's
    /// reading may not count.
    ///
    /// <para>
    /// Pure so the rule can be pinned without a running game: a frame from after the crossing (the clock has already
    /// been reset to 600) and a value that is not an <c>HHMM</c> time may not contribute, and a night that never saw one
    /// stays null instead of reporting midnight - the one hour a fabricated reading would happily impersonate.
    /// </para>
    /// </summary>
    internal static int? LaterPreCrossingClock(int? current, int timeOfDay, bool dayStillCurrent)
    {
        if (!dayStillCurrent)
            return current;
        if (timeOfDay is <= 0 or > MaximumTimeOfDay || timeOfDay % 100 > 59)
            return current;
        return current is null || timeOfDay > current.Value ? timeOfDay : current;
    }

    private string Topology()
    {
        if (!this.multiPlayer)
            return "single_player";
        if (Game1.IsServer)
            return "multiplayer_master";
        return Game1.IsMasterGame ? "multiplayer_master" : "multiplayer_client";
    }

    /// <summary>
    /// Whether a paused clock is this lifecycle's obstacle, given whether a phase of the night it owns is standing.
    ///
    /// <para>
    /// THE BED PROMPT IS THE REASON THE CLOCK STOPPED. <c>Game1.shouldTimePass()</c> answers false while a modal is up
    /// (<c>Game1.cs:9300-9303</c>), and the box this lifecycle exists to answer is a modal. So the night's own prompt
    /// made the night ineligible, the prompt stayed standing because nothing answered it, and the two facts held each
    /// other up: measured 2026-11-10 (<c>round43</c>, 22:10, FarmHouse) <c>sleep</c> sat accepted and waiting with the
    /// prompt on screen, <c>answer_dialogue</c> refused the only answer with "dispatch <c>sleep</c> instead", and
    /// <c>sleep</c> refused its own retry with <c>body_owned_by_day_advance</c> - the night refusing itself. No action
    /// in the run could cross it.
    /// </para>
    /// <para>
    /// The ready barrier her answer installs pauses the clock the same way, so it is the same phase of the same night and
    /// reads the same exemption. What is admitted is still ONE identity (<see cref="NativeSleepPrompt"/>), never "a modal
    /// is up": a shipping summary, a level-up card or any other menu still pauses this lifecycle exactly as before.
    /// </para>
    /// </summary>
    internal static bool RefusesForPausedClock(bool timePasses, bool ownNightPhase) => !timePasses && !ownNightPhase;

    /// <summary>
    /// What one frame of the eligibility wait decides: the night is in, the night ends on a reason no wait can clear, one
    /// more frame is worth spending, or the frame budget is spent.
    ///
    /// <para>
    /// THE BOUND AND THE OUTCOME ARE ONE CALL. `Step` asks this instead of comparing a counter to a constant, so the
    /// matrix that asserts "a night that cannot become eligible leaves on its reason rather than on 36 000 frames" drives
    /// the same decision the game thread makes. The terminal is named for the reason (`not_home`), never for the budget.
    /// </para>
    /// </summary>
    internal enum EligibilityWaitOutcome
    {
        /// <summary>The reason is one no wait can clear: the night ends on it now.</summary>
        TerminalOnReason,

        /// <summary>Another frame of the wait is worth spending: something the companion can do clears the reason.</summary>
        Waiting,

        /// <summary>The frame budget is spent, so the night reports the reason it waited for as `never_eligible:`.</summary>
        BudgetExhausted,
    }

    /// <summary>One frame of the eligibility wait. See <see cref="EligibilityWaitOutcome"/>.</summary>
    internal static EligibilityWaitOutcome DecideEligibilityWait(string reason, int waitFrames, int budget) =>
        CannotBecomeEligibleByWaiting(reason)
            ? EligibilityWaitOutcome.TerminalOnReason
            : waitFrames >= budget
                ? EligibilityWaitOutcome.BudgetExhausted
                : EligibilityWaitOutcome.Waiting;

    /// <summary>
    /// Whether an eligibility reason can only be cleared by the actor WALKING somewhere, so waiting for it is not a wait.
    ///
    /// <para>
    /// The eligibility wait exists because a dispatched night that has not begun does not own the body, so the companion
    /// can clear what stands in its way and come back (`IsAwaitingEligibility`). That remedy is real for a menu, a dialogue,
    /// a paused clock and a missing co-op partner, and it is NOT real for the one reason about where she stands: the walk
    /// home is a node of another programme, and the submission path refuses one while this node has not settled
    /// (`planLookaheadRefusals`). A night that waited for it was measured at 308 s and ended by the 2:00 AM pass-out.
    /// </para>
    /// <para>
    /// THE MEMBERSHIP IS THE DECLARATION'S: a row of <see cref="EligibilityReasons"/> with nobody to clear it. The terminal
    /// this sends the night to is <see cref="NotHomeReason"/> itself, which the owning execution already projects as
    /// `Rejected` - a second member would have to arrive with its own receipt state, so the predicate is derived from the
    /// one table rather than restating the one name.
    /// </para>
    /// </summary>
    internal static bool CannotBecomeEligibleByWaiting(string reason) =>
        EligibilityReasons.Any(row => row.ClearedBy.Length == 0
            && (row.IsPrefix ? reason.StartsWith(row.Code, StringComparison.Ordinal) : string.Equals(row.Code, reason, StringComparison.Ordinal)));

    /// <summary>
    /// The room this night's own eligibility admits: the farmhouse, and the cabin the Farmhand lives in (a Cabin is a
    /// FarmHouse, so both answer here). Answers null outside them, which is the <c>not_home</c> refusal.
    ///
    /// <para>
    /// ONE DECLARATION, THREE READERS: the eligibility gate refuses from it, <see cref="WalkToBed"/> needs the same
    /// house to ask for its bed spot, and the snapshot publishes <c>sleepAdmitsHere</c> from it. The projection that tells
    /// the companion where her day can end reads that published answer rather than restating the rule - it said "from
    /// wherever you are" while this gate was already refusing `not_home`, because the check lives here (a few frames
    /// after `RequestLocalAdvanceDay` answered `accepted`) and not in the dispatch the projection's author read.
    /// </para>
    /// </summary>
    internal static FarmHouse? HomeOf(GameLocation? location) => location as FarmHouse;

    private bool TryEnterEligibility(out string reason)
    {
        reason = "ok";
        // Mirrors the native bed-interaction gate (GameLocation.cs:3698) and the
        // preconditions Game1.NewDay relies on (Game1.cs:10363-10388). The
        // multiplayer branch is a different machine, but these guards are shared:
        // both paths need a live, unpaused, mobile, non-passed-out actor with no
        // open modal.
        //
        // THE ENGINE'S OWN PROMPT *AND* THE BARRIER IT INSTALLS ARE THIS ACTION'S WORKING PRECONDITIONS, NOT OBSTACLES.
        //
        // The companion can arrive at the bed on an earlier attempt and leave the `Sleep` prompt standing - the pager
        // no longer offers it to the Agent, so nobody else answers it. `AwaitingModal` exists to answer exactly this
        // box, so refusing `menu_open` / `dialogue_up` / a paused clock for it kept the ONE action that can answer it
        // permanently ineligible, and the only route left was the answer that crosses a day with no receipt behind it.
        //
        // AND ONE PHASE LATER THE SAME NIGHT OWNS A MENU. Her answer runs `startSleep`, which publishes her readiness
        // and installs the engine's `ReadyCheckDialog`; refusing `menu_open` for THAT kept the only publisher of her
        // readiness out of the night it had already started (measured `multiplayer-loop-337333d7`: the barrier stood
        // from 00:20 to the 02:00 pass-out with no action able to join it).
        bool ownSleepPrompt = NativeSleepPrompt.IsStanding(Game1.activeClickableMenu as DialogueBox);
        bool ownNightPhase = ownSleepPrompt || NativeSleepPrompt.IsReadyBarrier(Game1.activeClickableMenu);
        if (Game1.newDay) { reason = "already_new_day"; return false; }
        if (RefusesForPausedClock(Game1.shouldTimePass(), ownNightPhase)) { reason = "time_paused"; return false; }
        if (Game1.player.passedOut) { reason = "passed_out"; return false; }
        if (Game1.activeClickableMenu is not null && !ownNightPhase) { reason = "menu_open"; return false; }
        if (Game1.dialogueUp && !ownNightPhase) { reason = "dialogue_up"; return false; }
        if (Game1.eventUp) { reason = "event_up"; return false; }
        // Cabin derives from FarmHouse, so this admits the AI Farmhand's own
        // cabin as well as the host's farmhouse.
        if (HomeOf(Game1.currentLocation) is null) { reason = NotHomeReason; return false; }
        // A co-op night must not be started alone, and this MUST hold before the
        // multiplayer branch is chosen: `Game1.IsMultiplayer` is
        // `otherFarmers.Count > 0`, so a host that sleeps while its partner is
        // still connecting sees a single-player world, takes the single-player
        // native path, and advances the day by itself. Measured: the host slept
        // 7 seconds before the Farmhand reached readyToPlay.
        int online = Game1.getOnlineFarmers().Count;
        if (online < this.minimumOnlineFarmers)
        {
            reason = $"awaiting_online_farmers:{online}/{this.minimumOnlineFarmers}";
            return false;
        }
        this.multiPlayer = Game1.IsMultiplayer;
        return true;
    }

    /// <summary>
    /// Return true when the native pass-out path has taken the actor over.
    ///
    /// Pass-out is an AUTOMATIC native gate (Game1.cs:6452), so the lifecycle
    /// must yield rather than compete for the actor. Every signal here is a
    /// public native fact:
    ///  - <c>Farmer.passedOut</c>;
    ///  - <c>FarmerSprite.isPassingOut()</c>, which is what
    ///    <c>Farmer.performPassOut()</c> (Farmer.cs:5766-5782) installs via
    ///    <c>completelyStopAnimatingOrDoingAction()</c> + <c>animateOnce(293)</c>;
    ///  - the non-cancelable <see cref="ReadyCheckDialog"/> that
    ///    <c>Game1.PassOutNewDay()</c> (Game1.cs:10357-10360) installs in a
    ///    shared world.
    ///
    /// <c>CanMove</c> alone is deliberately NOT a signal: it is also false for
    /// benign reasons, and a false yield would misreport a healthy night.
    /// </summary>
    private bool YieldToNativePassOut()
    {
        bool passedOut = Game1.player.passedOut;
        bool spritePassingOut = Game1.player.FarmerSprite is { } sprite && sprite.isPassingOut();
        bool nonCancelableBarrier = Game1.activeClickableMenu is ReadyCheckDialog { } barrier
            && !barrier.isCancelable();
        if (!IsPassOutHazard(passedOut, spritePassingOut, nonCancelableBarrier))
            return false;

        if (this.yieldedToPassOut)
            return true;

        this.yieldedToPassOut = true;
        this.enteredVia = "native_pass_out";
        // The native path owns the actor from here. Stop driving it: the path
        // finder this lifecycle installed must not keep issuing moves against
        // the pass-out animation.
        if (this.installedController is not null && ReferenceEquals(Game1.player.controller, this.installedController))
            Game1.player.controller = null;
        this.CaptureDayBaseline();
        this.trace.Add(
            $"yielded_to_native_pass_out;passedOut={passedOut};spritePassingOut={spritePassingOut};"
                + $"nonCancelableBarrier={nonCancelableBarrier};day_before={this.dayBefore}");
        // The trace is in memory; this line is what survives in the SMAPI log, so it has to carry the same three
        // facts - otherwise an archived night cannot say whether the 2:00 AM pass-out owned the actor or the
        // animation had merely started.
        this.monitor.Log(
            FormatPassOutYieldLog(passedOut, spritePassingOut, nonCancelableBarrier),
            LogLevel.Info);
        this.phase = Phase.AwaitingPassOutPipeline;
        return true;
    }

    /// <summary>
    /// The archived wording of a pass-out yield, naming the three native facts that produced it.
    ///
    /// <c>yielded_to_native_pass_out</c> in <c>trace</c> carries the same names, but a trace never reaches the
    /// archived artifacts: only this line does. It used to be one generic sentence, so a reader of the run's SMAPI
    /// log could not tell the automatic 2:00 AM pass-out from any other yield. Built by a pure function rather than
    /// inline so the archived text itself is pinned without a live game.
    /// </summary>
    internal static string FormatPassOutYieldLog(bool passedOut, bool spritePassingOut, bool nonCancelableBarrier)
        => "GameBuddy sleep lifecycle yielded to the native pass-out path "
            + $"(passedOut={passedOut};spritePassingOut={spritePassingOut};nonCancelableBarrier={nonCancelableBarrier}); "
            + "the lifecycle will only observe from here.";

    /// <summary>
    /// The pass-out hazard predicate, separated from the live game so it can be
    /// pinned without a running instance.
    ///
    /// Every signal is a distinct native fact, and each is deliberately narrow:
    ///  - <paramref name="passedOut"/>: <c>Farmer.passedOut</c>, set by the native
    ///    pass-out pipeline (Game1.cs:10351) and by <c>NewDay</c> (Game1.cs:10380);
    ///  - <paramref name="spritePassingOut"/>: the <c>animateOnce(293)</c> frame
    ///    that <c>Farmer.performPassOut()</c> installs (Farmer.cs:5766-5782);
    ///  - <paramref name="nonCancelableBarrier"/>: the non-cancelable
    ///    <c>ReadyCheckDialog("sleep", allowCancel: false)</c> that
    ///    <c>Game1.PassOutNewDay()</c> installs in a shared world
    ///    (Game1.cs:10357-10360).
    ///
    /// <c>CanMove</c> is deliberately NOT part of this predicate. It is false for
    /// many benign reasons, and yielding on it would abandon a healthy night.
    /// </summary>
    internal static bool IsPassOutHazard(bool passedOut, bool spritePassingOut, bool nonCancelableBarrier)
        => passedOut || spritePassingOut || nonCancelableBarrier;

    /// <summary>
    /// Pure day-start decision, separated from the live game so it can be pinned.
    /// The date counter is NOT the day start: on the master it advances while the
    /// save is still in flight, on a client it syncs over the network. Claiming
    /// <c>day_advanced</c> before DayStarted would let the Agent act mid-save, so
    /// the counter alone must wait, and exhausting the wait must report
    /// <c>day_start_not_observed</c> instead of forging success.
    ///
    /// <paramref name="engineCrossingMenuStanding"/> is the fact that the engine's own end-of-night menu is holding the
    /// transition to the new day (<c>Game1.cs:4292-4305</c>). It is deliberately NOT a way to claim the day started: it
    /// only keeps the wait honest about who owns the frame.
    /// </summary>
    internal enum DayStartOutcome
    {
        Waiting,
        Confirmed,
        UnexpectedDelta,
        NotObserved,
    }

    internal static DayStartOutcome DecideDayStart(
        int delta,
        bool dayStartedObserved,
        int dayStartWaitFrames,
        int budget,
        bool engineCrossingMenuStanding,
        bool dayCounterIsTheAuthority = false,
        int counterGraceFrames = 90,
        bool screenIsUsable = false)
    {
        if (delta == 0)
            return DayStartOutcome.Waiting;
        if (delta != 1)
            return DayStartOutcome.UnexpectedDelta;
        if (dayStartedObserved)
            return DayStartOutcome.Confirmed;
        // The engine's own end-of-night menu is the crossing's next step, and `DayStarted` cannot arrive until it drains
        // (Game1.cs:4292-4305): a frame spent on it is not a frame without a day start, so the wait may not call an
        // exhausted budget a missing day while that menu owns the step. The lifecycle's wall-clock deadline still
        // bounds the wait, so a menu that never drains still expires - as `lifecycle_deadline_exceeded`, which is what
        // it is.
        // THE MENU GATE IS THE HOST'"'"'S BUSINESS. On a client the engine'"'"'s crossing menu can stand for the whole night, and it was answering
        // `Waiting` before the counter could ever confirm - measured 2026-11-26 (run 94): `frames=0;delta=1;observed=false` forever, because the
        // frame count only advanced while no menu stood.
        if (engineCrossingMenuStanding && !dayCounterIsTheAuthority)
            return DayStartOutcome.Waiting;
        if (dayStartWaitFrames < budget)
        {
            // ON A CLIENT THE EVENT MAY NEVER ARRIVE. Measured 2026-11-26 (run 92): her SMAPI `DayStarted` fired once, at save load, and never at the
            // crossing (one `day_started observed` line in 5601), while the engine's own counter moved 5 -> 6 - so the lifecycle sat at
            // `AwaitingDayStart` for the whole night. Where the counter is the only authority this screen has, it confirms after a grace long
            // enough for a real event to win the race; the settlement still records `dayStartedObserved=false`, so nothing is forged.
            // A COUNTER IS NOT A PLAYABLE MORNING. Measured 2026-11-26 (run 99): the counter confirmed at frame 60 and the very next snapshot still answered
            // `actionable=false` with `menu=ShippingMenu;fadeToBlack=true` - so the settlement named a day the screen had not reached. The counter may
            // confirm only once nothing owns the screen.
            if (dayCounterIsTheAuthority && screenIsUsable && dayStartWaitFrames >= counterGraceFrames)
                return DayStartOutcome.Confirmed;
            return DayStartOutcome.Waiting;
        }
        return DayStartOutcome.NotObserved;
    }

    /// <summary>
    /// Observe what the native pass-out path does next without ever driving it.
    /// In a shared world it installs the ready barrier; in single player
    /// <c>Game1.PassOutNewDay()</c> (Game1.cs:10344-10347) calls
    /// <c>NewDay(0f)</c> itself, so the day rollover is simply observed.
    /// </summary>
    private bool AwaitForPassOutPipeline()
    {
        if (this.multiPlayer && Game1.activeClickableMenu is ReadyCheckDialog { } barrier)
        {
            this.readyCheckObserved = true;
            this.trace.Add(
                $"pass_out_ready_barrier_observed;cancelable={barrier.isCancelable()};"
                    + $"ready={this.ReadyCount()}/{this.RequiredCount()}");
            this.phase = Phase.AwaitingReadyBarrier;
            return false;
        }

        // Single player (and the tail of the shared-world path) reaches the day
        // fact without any modal of this lifecycle's making.
        if (Game1.Date.TotalDays != this.dayBefore)
        {
            this.trace.Add("pass_out_day_advanced");
            this.phase = Phase.AwaitingDayStart;
            return false;
        }

        if (this.ticks % 120 == 0 && this.trace.Count < 64)
            this.trace.Add(
                $"pass_out_pipeline_waiting;canMove={Game1.player.CanMove};passedOut={Game1.player.passedOut};"
                    + $"menu={(Game1.activeClickableMenu?.GetType().Name ?? "none")}");
        return false;
    }

    /// <summary>Capture the pre-advance day baseline exactly once.</summary>
    private void CaptureDayBaseline()
    {
        if (this.dayBaselineCaptured)
            return;
        this.dayBefore = Game1.Date.TotalDays;
        this.daysBefore = (int)Game1.stats.DaysPlayed;
        this.dayBaselineCaptured = true;
        // Anchor the event-edge counters at the same moment, so only edges that
        // fire after the night actually began can satisfy the day-start gate.
        this.savedBaseline = this.savedCount;
        this.dayStartedBaseline = this.dayStartedCount;
        this.eventEdgeBaselineCaptured = true;
    }

    /// <summary>
    /// Return true once the actor is standing on the bed tile, so the game
    /// itself raises the Sleep touch action.
    /// </summary>
    /// <summary>
    /// The walk-to-bed search budget. The game s own settler walk uses 10000
    /// (`PathFindController.cs:62`); the bed is a handful of tiles away, so this only has to be a
    /// bound on the game thread rather than a tuned number, and the trace records how many tiles the
    /// plan actually had so a refusal can never be read as an arrival.
    /// </summary>
    private const int BedWalkNodeBudget = 10000;

    private bool WalkToBed()
    {        if (HomeOf(Game1.player.currentLocation) is not { } farmHouse)
            return false;
        Point bedSpot = farmHouse.GetPlayerBedSpot();
        var bedTile = new Vector2(bedSpot.X, bedSpot.Y);

        if (SleepBedApproach.TryHandleStepOff(farmHouse, bedSpot, bedTile, BedWalkNodeBudget, ref this.stepOffBedPending, ref this.arrivalDispatched, ref this.installedController, this.trace))
            return false;

        if (Game1.player.Tile == bedTile)
        {
            this.trace.Add($"arrival=already_on_bed_tile:{bedSpot.X},{bedSpot.Y};isInBed={Game1.player.isInBed.Value}");
            return true;
        }

        if (!this.arrivalDispatched)
        {
            // The native path finder is the same route the game's own villagers use; it is not input
            // injection.
            //
            // NOT the four-argument constructor: that one passes `PathFindController.isAtEndPoint` directly,
            // and it is the only form whose constructor can TELEPORT the actor instead of planning
            // (`PathFindController.cs:133-136` moves the player onto the end point when the location has no
            // farmers, and leaves `pathToEndPoint` null). With a predicate of our own that branch cannot be
            // taken, so the trace below always describes a real plan rather than a silent placement.
            var controller = new PathFindController(
                Game1.player,
                farmHouse,
                (node, target, _location, _character) => node.x == target.X && node.y == target.Y,
                Game1.player.FacingDirection,
                null,
                BedWalkNodeBudget,
                bedSpot);
            Game1.player.controller = controller;
            this.installedController = controller;
            this.arrivalDispatched = true;
            int plannedTiles = controller.pathToEndPoint?.Count ?? 0;
            this.trace.Add(
                $"pathfind_to_bed_tile:{bedSpot.X},{bedSpot.Y};planned_tiles={plannedTiles};"
                    + $"location_farmers={farmHouse.farmers.Count};from={Game1.player.Tile.X},{Game1.player.Tile.Y}");
            if (plannedTiles == 0)
                this.trace.Add($"bed_walk_unplanned;tile={Game1.player.Tile.X},{Game1.player.Tile.Y}");
            return false;
        }

        if (SleepBedApproach.ShouldRetryBedWalkWithPetPassThrough(
                this.arrivalDispatched,
                Game1.player.Tile == bedTile,
                Game1.player.controller is not null,
                this.petPassThroughApplied)
            && SleepBedApproach.AllowFarmHousePetsToPass(farmHouse, this.trace) > 0)
        {
            this.petPassThroughApplied = true;
            this.arrivalDispatched = false;
            return false;
        }

        if (this.ticks % 30 == 0 && this.trace.Count < 64)
            this.trace.Add(
                $"en_route;tile={Game1.player.Tile.X},{Game1.player.Tile.Y};target={bedSpot.X},{bedSpot.Y};"
                    + $"controller={(Game1.player.controller?.GetType().Name ?? "none")}");
        return false;
    }

    /// <summary>
    /// Close the morning-after shipping summary through the engine's own commit path, once per menu instance.
    ///
    /// `ShippingMenu` overrides neither `exitThisMenu` nor `cleanupBeforeExit`, so a generic close is a pure cancel - and
    /// the save does not live on the close path. `okClicked` (ShippingMenu.cs:690-696) starts the outro, and the outro is
    /// what creates `SaveGameMenu`, which is the menu whose completion runs the save and raises `Saved`/`DayStarted`.
    ///
    /// The action `dismiss_modal` already does exactly this for the same menu, and the two must not diverge: this is a
    /// thin call into the same private method rather than a second implementation, because a lifecycle that closes the
    /// summary differently from the published action would make one of them the wrong answer to "what does dismissing
    /// a shipping summary do".
    ///
    /// The two classes genuinely cannot share ONE body today: `RequestLocalDismissModal` is an admission-bound method
    /// on `ExecutionManager` (it needs the request, the ledger and the bound actor, and it mints a receipt of its own),
    /// while this runs from a lifecycle that has none of the three, and the only genuinely shared part is the reflection
    /// reach into `okClicked`. Extracting that reach into a helper would require editing `dismiss_modal`'s file, which
    /// this change deliberately does not touch.
    /// </summary>
    private SettlementMenuOutcome CommitShippingSummary(ShippingMenu menu)
    {
        bool alreadyCommitted = ReferenceEquals(this.committedShippingSummary, menu);
        SettlementMenuOutcome decision = DecideSettlementMenuCommit(true, alreadyCommitted);
        if (decision != SettlementMenuOutcome.Committed)
            return decision;

        // Recorded BEFORE the seam runs. A seam that throws half-way has still left the engine's outro flags where the
        // dispatch put them, and `okClicked` restarts the fade (ShippingMenu.cs:690-696) - so the dispatch, not its
        // success, is what may happen only once.
        this.committedShippingSummary = menu;
        try
        {
            if (!this.commitShippingSummary(menu))
            {
                this.trace.Add("shipping_summary_commit_unavailable");
                return SettlementMenuOutcome.CommitUnavailable;
            }
        }
        catch (Exception error)
        {
            // `Finish` now reaches engine code on EVERY terminal, so an exception from the seam may not escape into the
            // game loop: the outro did not start, the menu is still standing, and the receipt has to say so.
            this.trace.Add($"shipping_summary_commit_threw;exception={error.GetType().Name}");
            return SettlementMenuOutcome.CommitFailed;
        }

        this.trace.Add("shipping_summary_committed");
        return SettlementMenuOutcome.Committed;
    }

    /// <summary>
    /// The installed engine's own commit seam on `ShippingMenu`: `okClicked`, or false when this game build no longer
    /// has it (so the caller refuses rather than falling back to a generic close, which would cancel the settlement).
    ///
    /// Read once per class, not per menu: it is a fact about the installed engine. Not a second closing implementation -
    /// it is the same private method `dismiss_modal` reaches for, and the reason both reach for it instead of calling
    /// `exitThisMenu` is the comment above.
    /// </summary>
    private static bool EngineShippingCommit(ShippingMenu menu)
    {
        if (ShippingCommitSeam is null)
            return false;
        ShippingCommitSeam.Invoke(menu, null);
        return true;
    }

    private static readonly MethodInfo? ShippingCommitSeam =
        HarmonyEngineTargetCatalog.Resolve(HarmonyEngineTargetCatalog.ShippingMenuOkClicked);

    /// <summary>
    /// The menus the engine's own end-of-night stack raises, and the step that moves each one.
    ///
    /// <para>
    /// THIS IS THE STACK, NOT THE WHOLE NIGHT. `showEndOfNightStuff` (Game1.cs:9112-9161) makes exactly three pushes
    /// onto `Game1.endOfNightMenus` - `ShippingMenu` (9121), `SaveGameMenu` (9128, and the fallback at 9159) and one
    /// `LevelUpMenu` per pending level (9132) - and the new day does not begin until that stack has drained: the gate is
    /// `showingEndOfNightStuff && endOfNightMenus.Count == 0 && activeClickableMenu == null` (Game1.cs:4292-4305). Each of
    /// those three therefore owns a frame of the wait for the crossing, and this table names the step that moves it.
    /// </para>
    /// <para>
    /// THE NIGHT HAS A SECOND MENU SOURCE, AND IT IS NOT IN THIS TABLE. The day-start farm event prints and asks, and the
    /// engine will not drain what it raises either: `Utility.pickFarmEvent` (Utility.cs:4559-4687) and
    /// `pickPersonalFarmEvent` (Utility.cs:4739-4788) can mount a `NamingMenu` (QuestionEvent.cs:123, BirthingEvent.cs:92,
    /// PlayerCoupleBirthingEvent.cs:173) or a `DialogueBox` (QuestionEvent.cs:42/61/79/83, BirthingEvent.cs:84,
    /// PlayerCoupleBirthingEvent.cs:141/160, SoundInTheNightEvent.cs:180). Neither may be declared here: closing a naming
    /// prompt drops the animal or the baby that prompt exists to create, and answering a box is the companion's decision,
    /// not a lifecycle's. They are handled as what they are - menus this table does not know -
    /// by <see cref="DecideOvernightMenuStep"/> and the named release below.
    /// </para>
    /// <para>
    /// THE POPULATION IS PINNED AGAINST THE ENGINE by `OvernightMenuPopulationTests`: it reads the pushes and the farm
    /// events out of the decompiled source and fails by name on a type that has neither a step here nor a release.
    /// </para>
    /// <para>
    /// The level-up member is not an accommodation: a companion earns experience while it works, so a night that raises
    /// that menu is the ordinary case. The multi-day Given used to pin every skill to 10 so this menu could not arrive,
    /// which made the path unprovable in the one world that runs several nights; the world now starts where a new save
    /// starts and lets her work raise it.
    /// </para>
    /// <para>
    /// <see cref="OvernightMenuForwardActionViolations"/> holds the property every member must keep, and
    /// `OvernightMenuForwardActionTests` runs it over this declaration and names the member that broke it.
    /// </para>
    /// </summary>
    internal static readonly IReadOnlyList<OvernightMenu> OvernightMenus = new[]
    {
        new OvernightMenu(
            typeof(ShippingMenu),
            OvernightMenuForwardAction.LifecycleCommits,
            null,
            "presents numbers, and its own click only starts the outro (ShippingMenu.cs:690-696), so closing it takes no decision and this lifecycle performs that click itself"),
        new OvernightMenu(
            typeof(SaveGameMenu),
            OvernightMenuForwardAction.EngineDrives,
            null,
            "its own update runs the save and exits the menu (SaveGameMenu.cs:56-135), so it advances with no action and no decision"),
        new OvernightMenu(
            typeof(LevelUpMenu),
            OvernightMenuForwardAction.CompanionAnswers,
            "respond_level_up",
            "closing it grants the level's perk and, at a milestone, writes a profession (LevelUpMenu.cs:629-648), so the answer is the companion's and never the lifecycle's"),
    };

    /// <summary>What moves one member of <see cref="OvernightMenus"/>.</summary>
    internal enum OvernightMenuForwardAction
    {
        /// <summary>The lifecycle performs the menu's own step: the settlement sheet's `okClicked`.</summary>
        LifecycleCommits,

        /// <summary>The menu advances itself: nothing to dispatch and nothing to decide.</summary>
        EngineDrives,

        /// <summary>The menu holds the crossing until a published action answers it.</summary>
        CompanionAnswers,
    }

    /// <summary>One overnight menu: the engine's own type, what moves it, and why that is the step.</summary>
    internal sealed record OvernightMenu(
        Type MenuType,
        OvernightMenuForwardAction Forward,
        string? ActionId,
        string Reason);

    /// <summary>The declaration's entry for a menu TYPE, or null when the engine raised nothing for the night.</summary>
    internal static OvernightMenu? OvernightMenuFor(Type? menuType) =>
        menuType is null ? null : OvernightMenus.FirstOrDefault(entry => entry.MenuType == menuType);

    /// <summary>
    /// Move the engine's own settlement menu from a body that has NO lifecycle, once per standing frame.
    ///
    /// <para>
    /// THE PAIRED HOST IS EXACTLY THAT BODY. Nobody is at its keyboard, the night reached the engine by the 2:00 AM pass-out
    /// (`Farmer.passOutFromTired`), and the settlement sheet standing there belongs to the engine - so a master with no
    /// lifecycle leaves `Game1.NewDay` half-finished and the next day's clock at 06:00 (measured 2026-11-27: zero `sleep
    /// lifecycle` lines in the Host process while its own body held inside `Game1.NewDay`, and the run's day two never armed a
    /// single clock threshold).
    /// </para>
    /// <para>
    /// It is the SAME step the lifecycle performs - the engine's own `okClicked`, then, when the menu still stands after a
    /// second, the engine's own `exitThisMenu` - because a second spelling of "what does dismissing a settlement menu do" is
    /// the defect this class exists to prevent. The caller owns the counters, so this stays stateless and testable.
    /// </para>
    /// </summary>
    /// <returns>True when a menu this helper owns was standing, so the caller may not spend the frame on its own work.</returns>
    internal static bool TryForwardStandingSettlementMenu(
        IMonitor monitor,
        ref int standingFrames,
        ref ShippingMenu? committedMenu)
    {
        if (Game1.activeClickableMenu is not ShippingMenu menu)
        {
            standingFrames = 0;
            return false;
        }
        bool alreadyCommitted = ReferenceEquals(committedMenu, menu);
        if (DecideSettlementMenuCommit(true, alreadyCommitted) == SettlementMenuOutcome.Committed)
        {
            committedMenu = menu;
            if (!EngineShippingCommit(menu))
            {
                monitor.Log(
                    "GameBuddy settlement menu;menu=ShippingMenu;commit=unavailable: this game build no longer carries `okClicked`.",
                    LogLevel.Error);
                return true;
            }
            monitor.Log("GameBuddy settlement menu;menu=ShippingMenu;commit=ok_clicked.", LogLevel.Info);
        }
        standingFrames++;
        if (standingFrames == 120)
        {
            monitor.Log(
                $"GameBuddy settlement menu;menu={menu.GetType().Name};dismissal=exitThisMenu_after_120;",
                LogLevel.Info);
            menu.exitThisMenu(false);
        }
        return true;
    }

    /// <summary>The same lookup for a standing menu. The engine's own instance is the caller's; its type is the fact.</summary>
    internal static OvernightMenu? OvernightMenuFor(IClickableMenu? activeMenu) => OvernightMenuFor(activeMenu?.GetType());

    internal static bool IsMorningScreenUsable(bool noActiveMenu, OvernightMenu? standingMenu) =>
        noActiveMenu || standingMenu is { Forward: OvernightMenuForwardAction.CompanionAnswers };

    /// <summary>
    /// What a standing menu means to the overnight step: a declared step of the night, one of the two surfaces this
    /// lifecycle already owns, or something neither the declaration nor this lifecycle raised.
    ///
    /// <para>
    /// THE THIRD ANSWER IS A DECISION, NOT A NULL. `OvernightMenuFor` answering null used to mean "not mine, keep
    /// spending the budget": the phases then waited for a rollover a standing menu was blocking, nothing in the product
    /// could move it, and the only terminal left was the lifecycle's wall clock
    /// (<c>lifecycle_deadline_exceeded</c>) with the companion still behind it. The engine's farm events are exactly
    /// this case, and so is any mod screen: the day does not begin until `activeClickableMenu` is null
    /// (Game1.cs:4292-4305).
    /// </para>
    /// </summary>
    internal enum OvernightMenuStep
    {
        /// <summary>No menu is standing.</summary>
        NothingStanding,

        /// <summary>A declared member of <see cref="OvernightMenus"/>: the entry's own step applies.</summary>
        Declared,

        /// <summary>The engine's bed prompt, which this lifecycle's own phases answer (`NativeSleepPrompt`).</summary>
        OwnSleepPrompt,

        /// <summary>The native ready barrier, whose own budget owns it in the multiplayer and pass-out phases.</summary>
        ReadyBarrier,

        /// <summary>A menu nothing here raised: name it, say what was done, and release it.</summary>
        NotRecognised,
    }

    /// <summary>
    /// Which of the four readings applies to the menu standing on this frame.
    ///
    /// The declaration is asked FIRST, so a member can never be released by the fallback: the two surfaces below are
    /// inputs rather than type tests because the same `DialogueBox` is this lifecycle's own bed prompt on one frame and a
    /// stranger's message box on the next - the type cannot tell them apart, and `NativeSleepPrompt.IsStanding` can.
    /// </summary>
    internal static OvernightMenuStep DecideOvernightMenuStep(Type? menuType, bool ownSleepPrompt, bool readyBarrier)
    {
        if (menuType is null)
            return OvernightMenuStep.NothingStanding;
        if (OvernightMenuFor(menuType) is not null)
            return OvernightMenuStep.Declared;
        if (ownSleepPrompt)
            return OvernightMenuStep.OwnSleepPrompt;
        if (readyBarrier)
            return OvernightMenuStep.ReadyBarrier;
        return OvernightMenuStep.NotRecognised;
    }

    /// <summary>What releasing a menu the overnight step does not know actually did.</summary>
    internal enum OvernightMenuRelease
    {
        /// <summary>The menu's own cancel ran, and the slot is free.</summary>
        Released,

        /// <summary>The engine refused: `readyToClose` answered false, so the menu is not this lifecycle's to close yet.</summary>
        Refused,

        /// <summary>The cancel seam threw. The menu is still standing and the reading says so.</summary>
        Failed,
    }

    /// <summary>
    /// The named reading for a menu the overnight step does not know: what stood, on which day, in which phase, and what
    /// was done about it. Never a silent success - a night that released a stranger's menu has to be able to say which.
    ///
    /// Commas, not the `;` the trace lines use, because this reading is also published in the flat `key=value;...`
    /// receipt and a second spelling of it there is how the two would come to disagree.
    /// </summary>
    internal static string DescribeOvernightMenuNotRecognised(
        Type menuType,
        int day,
        string phase,
        OvernightMenuRelease release)
        => $"overnight_menu_not_recognised:{menuType.Name},day={day},phase={phase},action={DescribeOvernightMenuRelease(release)}";

    /// <summary>The receipt vocabulary for <see cref="OvernightMenuRelease"/>.</summary>
    internal static string DescribeOvernightMenuRelease(OvernightMenuRelease release) => release switch
    {
        OvernightMenuRelease.Released => "released",
        OvernightMenuRelease.Refused => "refused",
        OvernightMenuRelease.Failed => "failed",
    };

    /// <summary>
    /// Whether a standing menu is the morning-after settlement this lifecycle commits.
    ///
    /// Deliberately one member of the declaration. `ShippingMenu` presents numbers and its own click action only starts
    /// the outro (ShippingMenu.cs:690-696), so committing it takes no decision. `LevelUpMenu` grants a perk when it
    /// closes and a `DialogueBox` carries a question, so neither is residue a terminal may settle.
    /// </summary>
    internal static bool IsRolloverSettlementMenu(IClickableMenu? activeMenu) =>
        OvernightMenuFor(activeMenu) is { Forward: OvernightMenuForwardAction.LifecycleCommits };

    /// <summary>
    /// What each declared overnight menu must satisfy, as the list of members that broke it: either a PUBLISHED
    /// modal-family action answers the menu, or the entry states why the menu needs no action at all.
    ///
    /// <para>
    /// WHY the modal family and not "some published action": <see cref="AdmissionActionabilityProfile.Modal"/> is the
    /// only profile exempt from `body_owned` and from the menu hold, and a menu's answer necessarily arrives while the
    /// menu stands. Measured 2026-10-17 (run g18): the family listed the two dialogue ids, `respond_level_up` was not one
    /// of them, every dispatch was refused, and the night ended `actor_held_by_unclosable_menu:LevelUpMenu`.
    /// </para>
    /// <para>
    /// `modalResolvingActionIds` is a parameter rather than a read of the catalog so the RULE can be driven with the
    /// population and each other's failures: the same family minus `respond_level_up` is precisely that run.
    /// </para>
    /// </summary>
    internal static IReadOnlyList<string> OvernightMenuForwardActionViolations(
        IEnumerable<OvernightMenu> menus,
        IReadOnlyCollection<string> modalResolvingActionIds)
    {
        List<string> violations = new();
        int examined = 0;
        foreach (OvernightMenu menu in menus)
        {
            examined++;
            string name = menu.MenuType.Name;
            // One code for both shapes of the same defect: a menu with no published answer, and a menu nobody explained.
            if (menu.Forward == OvernightMenuForwardAction.CompanionAnswers)
            {
                if (menu.ActionId is not { Length: > 0 } actionId || !modalResolvingActionIds.Contains(actionId))
                    violations.Add($"overnight_menu_without_forward_action:{name}:action={menu.ActionId ?? "none"}");
            }
            else if (string.IsNullOrWhiteSpace(menu.Reason))
            {
                violations.Add($"overnight_menu_without_forward_action:{name}:reason=empty");
            }
        }
        // A population of zero agrees with itself, so it is blocked by name instead of passing quietly.
        if (examined == 0)
            violations.Add("overnight_menu_population_empty");
        return violations;
    }

    /// <summary>
    /// Commit a standing morning-after summary through the engine seam, or refuse a menu whose close would take a
    /// decision.
    ///
    /// The mechanism only. Whether any lifecycle could commit this menu, and the measurement that put the question
    /// there, belong to <see cref="SettleStandingSettlementMenuNoLifecycleCanCommit"/>.
    ///
    /// `okClicked` only starts the outro (ShippingMenu.cs:690-696) and settles nothing - the settlement happened
    /// before the menu existed - so this takes no decision and may be done on the companion's behalf. A `LevelUpMenu`
    /// grants a perk when it closes, which is why this refuses anything else.
    /// </summary>
    internal static SettlementMenuOutcome SettleStandingSettlementMenuWithoutLifecycle(IClickableMenu? standing)
    {
        if (!IsRolloverSettlementMenu(standing))
            return SettlementMenuOutcome.NotPresent;
        return EngineShippingCommit((ShippingMenu)standing!) ? SettlementMenuOutcome.Committed : SettlementMenuOutcome.CommitUnavailable;
    }

    /// <summary>
    /// A day that begins with the summary still standing, and no lifecycle to commit it, is the pass-out night.
    ///
    /// The lifecycle is the ordinary owner of this menu (`Phase.AwaitingModal`), but it exists only because
    /// `advance_day` started one - so a night the engine took by its own 2:00 AM pass-out has nobody to discharge
    /// the obligation. `shouldTimePass` then returns false while the menu is up (Game1.cs:9300-9303), which means
    /// the companion can neither act nor wait the blockage out. Measured 2026-10-28 (`round6`): the clock sat at
    /// 06:00 for 31 real minutes and the run died.
    ///
    /// Committed here rather than by the harness, because a harness that clicks it proves the harness: in a real
    /// session nobody is standing at the screen. This is the same engine seam the lifecycle and `dismiss_modal`
    /// reach for, on the one menu whose close takes no decision.
    ///
    /// Both facts arrive from the caller: `owner` is its handle, null on a night no `advance_day` started, and a
    /// finished lifecycle keeps reporting its last phase so the handle alone does not settle the question;
    /// `standing` is the menu it read. Neither is read here, so this decides ownership and nothing else.
    /// </summary>
    internal static void SettleStandingSettlementMenuNoLifecycleCanCommit(
        SleepAndAdvanceDayLifecycle? owner,
        IClickableMenu? standing)
    {
        // "No lifecycle can commit it" is a question about CAPABILITY, not about progress.
        //
        // This used to read `owner is not null && !owner.IsFinished` and return, i.e. it treated any unfinished
        // lifecycle as an owner. But the only phase that commits a settlement sheet is `AwaitingModal`, which is
        // reachable only through `WalkToBed()` - so a pass-out night's lifecycle, or a stale one left from an earlier
        // `advance_day`, holds the guard while having no route to the commit. The menu then stands for the rest of the
        // run with the clock frozen (measured 2026-10-31, and four prior attempts).
        //
        // A lifecycle that CAN still commit keeps its ownership, which is the property the earlier guard was protecting:
        // two `okClicked` dispatches on one menu restart the outro and freeze the settlement (ShippingMenu.cs:690-696).
        if (owner is not null && owner.CanStillCommitSettlementMenu)
            return;
        SettleStandingSettlementMenuWithoutLifecycle(standing);
    }

    /// <summary>
    /// A QUESTION STILL ON SCREEN WHEN A NEW DAY BEGINS BELONGS TO THE DAY THAT ENDED. Nothing about the new day has
    /// asked it, and it cannot be answered without acting on the day nobody has played yet.
    ///
    /// Measured 2026-11-06 (`round38`, `.live-runs/.../18-41-39-799Z-multiday_routine`): the native sleep prompt
    /// (`Strings\Locations:FarmHouse_Bed_GoToSleep`, raised at `GameLocation.cs:3765`) outlived the night it asked
    /// about, was re-published at 06:00 as a fresh `npc_dialogue_presented` question, and each `Yes` ended the day that
    /// had just begun - three `day_started` facts in 8.7 s. The prompt also refused the next `advance_day`
    /// (`sleep` receipt: `actor_held_by_modal;modal_type=DialogueBox;is_question=true`), because a question nobody
    /// can answer holds the actor exactly as a menu does.
    ///
    /// The close is `DialogueBox.closeDialogue()` (DialogueBox.cs:192), the box's own pure cancel: it exits the menu,
    /// clears `questionChoices`, restores `CanMove` and calls no answer handler - the same seam `SleepModalProbe`
    /// already falls back to, and the one this class uses for a standing settlement menu it cannot commit. Answering
    /// is deliberately NOT what happens here: the game's `Sleep_Yes` handler is what starts a night, and nobody
    /// chose it.
    ///
    /// `raisedOnDay` is the day the box APPEARED, read by the dialogue pager when it first saw it. The comparison is
    /// strict (`<`), so a question something asked after this day began is never touched by the boundary.
    /// </summary>
    internal static bool IsQuestionLeftFromAnEndedDay(DialogueBox? standing, int raisedOnDay, int currentDay) =>
        standing is { isQuestion: true } && raisedOnDay < currentDay;

    internal static StandingQuestionOutcome DismissQuestionLeftFromAnEndedDay(
        DialogueBox? standing,
        int raisedOnDay,
        int currentDay)
    {
        if (standing is not { isQuestion: true })
            return StandingQuestionOutcome.NotAQuestion;
        if (!IsQuestionLeftFromAnEndedDay(standing, raisedOnDay, currentDay))
            return StandingQuestionOutcome.AskedByThisDay;
        standing.closeDialogue();
        return StandingQuestionOutcome.Dismissed;
    }

    /// <summary>
    /// The commit decision, separated from the live game so the whole table can be pinned without a running instance.
    ///
    /// The ORDER is the invariant, not the branch shape: a menu this lifecycle already committed must report that
    /// instead of committing again, because `okClicked` restarts the outro fade (ShippingMenu.cs:690-696) and a second
    /// dispatch while the first outro runs freezes the settlement instead of finishing it. That is the same reason
    /// `dismiss_modal` reports what it cleared rather than closing twice.
    /// </summary>
    internal static SettlementMenuOutcome DecideSettlementMenuCommit(bool settlementMenuStanding, bool alreadyCommitted)
    {
        if (!settlementMenuStanding)
            return SettlementMenuOutcome.NotPresent;
        return alreadyCommitted ? SettlementMenuOutcome.AlreadyCommitted : SettlementMenuOutcome.Committed;
    }

    /// <summary>The receipt vocabulary for <see cref="SettlementMenuOutcome"/>.</summary>
    internal static string DescribeSettlementMenuOutcome(SettlementMenuOutcome outcome) => outcome switch
    {
        SettlementMenuOutcome.Committed => "committed",
        SettlementMenuOutcome.AlreadyCommitted => "already_committed",
        SettlementMenuOutcome.CommitUnavailable => "commit_unavailable",
        SettlementMenuOutcome.CommitFailed => "commit_failed",
        SettlementMenuOutcome.NotPresent => "none",
    };

    /// <summary>
    /// Discharge the one obligation that outlives the phase which raised it.
    ///
    /// The rollover pushes `ShippingMenu` onto `Game1.endOfNightMenus` (Game1.cs:9112-9160) and, until `okClicked`
    /// starts its outro, that menu holds the actor for every later request as well as for `advance_day`'s own
    /// eligibility gate (`menu_open`). A night that settled before reaching `Phase.AwaitingModal` - or through a
    /// day-start route that never went through the modal at all - used to hand the actor back with the menu standing
    /// and nothing left to own it, which is why the crossing waits reach it through
    /// <see cref="AdvanceEngineCrossingMenu"/> and why the terminal discharges it once more before letting go.
    ///
    /// That second route is the measured one (2026-10-26): `DayStarted` fires both when the active menu LEAVES a
    /// ShippingMenu/SaveGameMenu (Game1.cs:1686-1703) AND on the day-transition game mode settling (Game1.cs:4393-4395),
    /// so a night can confirm its new day while the settlement is still standing. Measured consequence: day 5 began at
    /// 06:00, the companion could not act, could not move, and could not start another night, because a modal outlived
    /// the process that owned it.
    ///
    /// Runs from the terminal BEFORE the receipt evidence is built, so the receipt states what happened instead of
    /// leaving a reader to infer it, and before the owning execution drops the lifecycle handle - after that drop
    /// nothing in the product looks at this menu again except the `dismiss_modal` action.
    ///
    /// Internal rather than private so the terminal's own obligation can be exercised headless against a seeded
    /// `Game1.activeClickableMenu`; it is not part of the execution surface.
    /// </summary>
    internal SettlementMenuOutcome SettleStandingSettlementMenu()
    {
        IClickableMenu? standing = Game1.activeClickableMenu;
        if (!IsRolloverSettlementMenu(standing))
            return SettlementMenuOutcome.NotPresent;
        // IsRolloverSettlementMenu admits exactly one type, so this cast cannot fail.
        return this.CommitShippingSummary((ShippingMenu)standing!);
    }

    /// <summary>
    /// Release a menu the overnight step does not recognise, and report whether this frame carried one.
    ///
    /// <para>
    /// THE ENGINE'S OWN CANCEL, NOT A FIELD WRITE. `Game1.exitActiveMenu()` (Game1.cs:6128-6131) only nulls the slot: a
    /// `DialogueBox` released that way keeps `Game1.dialogueUp` true, so the box's own cancel is used
    /// (`DialogueBox.cs:192-220`, the same seam this class already uses for a question left over from an ended day);
    /// every other menu goes through `exitThisMenu()` (IClickableMenu.cs:865-893), which runs the `cleanupBeforeExit` and
    /// exit function its type put on the close path - the path the engine's own escape key takes
    /// (IClickableMenu.cs:772-785).
    /// </para>
    /// <para>
    /// `readyToClose` is the engine's veto, and it is respected: a menu that answers false is recorded as
    /// `action=refused` and left standing rather than forced. Forcing it would be this lifecycle taking a decision the
    /// menu's own author said was not available yet.
    /// </para>
    /// </summary>
    private bool ReleaseUnrecognisedOvernightMenu()
    {
        IClickableMenu? standing = Game1.activeClickableMenu;
        if (DecideOvernightMenuStep(
                standing?.GetType(),
                NativeSleepPrompt.IsStanding(standing as DialogueBox),
                standing is ReadyCheckDialog) != OvernightMenuStep.NotRecognised)
            return false;
        if (ReferenceEquals(standing, this.releasedUnrecognisedMenu))
            return true;

        // Recorded BEFORE the seam runs, like the settlement commit: a cancel that threw has still been attempted once.
        this.releasedUnrecognisedMenu = standing;
        OvernightMenuRelease release = ReleaseOvernightMenu(standing!);
        string reading = DescribeOvernightMenuNotRecognised(
            standing!.GetType(),
            Game1.Date.TotalDays,
            this.phase.ToString(),
            release);
        if (!this.unrecognisedOvernightMenus.Contains(reading))
        {
            this.unrecognisedOvernightMenus.Add(reading);
            this.trace.Add(reading);
            this.monitor.Log($"GameBuddy sleep lifecycle released a menu it does not recognise: {reading}.", LogLevel.Warn);
        }

        return true;
    }

    private OvernightMenuRelease ReleaseOvernightMenu(IClickableMenu menu)
    {
        try
        {
            if (menu is DialogueBox box)
            {
                box.closeDialogue();
                return OvernightMenuRelease.Released;
            }

            if (!menu.readyToClose())
                return OvernightMenuRelease.Refused;
            menu.exitThisMenu();
            return OvernightMenuRelease.Released;
        }
        catch (Exception error)
        {
            // An exception from engine code may not escape into the game loop: the menu is still standing and the
            // receipt says which type threw rather than reading as a night that simply ended.
            this.trace.Add($"overnight_menu_release_threw;exception={error.GetType().Name}");
            return OvernightMenuRelease.Failed;
        }
    }

    /// <summary>
    /// Deal with the engine's own end-of-night menu while this lifecycle waits for its crossing, and report whether this
    /// frame belonged to that crossing.
    ///
    /// <para>
    /// THE MENU THE ENGINE RAISES FOR THE NIGHT IS A STEP OF THE NIGHT, NOT A MODAL HOLDING THE ACTOR.
    /// `showEndOfNightStuff` (Game1.cs:9112-9161) pushes the settlement sheet, then any `SaveGameMenu`, then one
    /// `LevelUpMenu` per pending level onto `Game1.endOfNightMenus`, and the new day does not begin until that stack has
    /// drained: the gate is `showingEndOfNightStuff && endOfNightMenus.Count == 0 && activeClickableMenu == null`
    /// (Game1.cs:4292-4305), which is what reaches `globalFadeToClear(doMorningStuff)` (Game1.cs:4304) and, through
    /// `OnDayStarted` (Game1.cs:4400), SMAPI's `DayStarted`. Which step moves which menu is <see cref="OvernightMenus"/>,
    /// and this method reads it rather than re-deciding.
    /// </para>
    /// <para>
    /// MEASURED 2026-11-09 (`round42`, night 1): the bed prompt was answered, the summary was mounted, the world
    /// published `day_started day_5` - and the receipt that owns the crossing ended
    /// `blocked/lifecycle_deadline_exceeded`, so the harness recorded the night as `sleep_unsettled`. Nothing in the
    /// waits looked at the menu the engine had raised for the very night they were waiting on. The same wait expired
    /// on its own day-start budget in the 2026-11-05 run (`delta=1;day_started=false;menu=ShippingMenu` for 100 s).
    /// </para>
    /// <para>
    /// THE TWO MEMBERS THIS LIFECYCLE DOES NOT ADVANCE ARE STILL THE CROSSING'S FRAMES, and both were spending a wait's
    /// budget before the declaration existed. A `LevelUpMenu` is answered by the companion's own `respond_level_up`,
    /// which takes a whole turn to arrive while the menu is on screen; the save boundary allows 300 frames (5 s) and then
    /// reports `save_boundary_not_observed`, so a night whose save was taken right after the level-ups described itself as
    /// a night that never saved. The `SaveGameMenu` is in the same window and has the same owner (itself).
    /// </para>
    /// </summary>
    /// <returns>
    /// True when one of the engine's end-of-night menus was standing, so the caller may not spend this frame on its own
    /// budget. False when no such menu stands, and also when one could not be reached - in that case the terminal is
    /// already reported, which <see cref="finished"/> carries to the caller.
    /// </returns>
    private bool AdvanceEngineCrossingMenu()
    {
        // A menu the declaration does not claim is decided FIRST: the engine will not drain it, so leaving it to a wait
        // below can only spend that wait's budget on a frame the wait does not own. See ReleaseUnrecognisedOvernightMenu.
        if (this.ReleaseUnrecognisedOvernightMenu())
            return true;
        OvernightMenu? standing = OvernightMenuFor(Game1.activeClickableMenu);
        if (standing is null)
            return false;
        // `SaveGameMenu` drains itself and `LevelUpMenu` is the companion's to answer: neither is this lifecycle's to
        // close, and neither may be charged to a wait's budget.
        if (standing.Forward != OvernightMenuForwardAction.LifecycleCommits)
        {
            string step = standing.Forward == OvernightMenuForwardAction.EngineDrives
                ? "engine_drives"
                : $"companion_answers:{standing.ActionId}";
            this.RecordEngineCrossingMenu(standing, step);
            return true;
        }
        SettlementMenuOutcome outcome = this.SettleStandingSettlementMenu();
        // THE WHOLE MENU DECISION, ONCE PER SECOND: whether the stack classifies this menu, whether the engine seam exists and what the commit answered -
        // run 100 left `menu=ShippingMenu;fadeToBlack=true` standing for the whole wait while the settlement did not even report `CommitUnavailable`.
        // THE OUTRO NEEDS A FRAME THAT NEVER COMES. `ShippingMenu.okClicked` only sets `outro=true; outroFadeTimer=800` (`ShippingMenu.cs:690-696`) and the menu
        // closes from its own `update()`; measured 2026-11-26 (run 101): `outcome=AlreadyCommitted` on every frame while the menu stood for the whole wait, so the
        // engine never closed what the commit had already accepted. After a second of that, the engine own dismissal is invoked once.
        if (outcome == SettlementMenuOutcome.AlreadyCommitted && Game1.activeClickableMenu is not null)
        {
            this.settlementMenuStandingFrames++;
            if (this.settlementMenuStandingFrames == 120)
            {
                this.monitor.Log(
                    $"GameBuddy overnight menu;menu={Game1.activeClickableMenu.GetType().Name};dismissal=exitThisMenu_after_120.",
                    LogLevel.Info);
                Game1.activeClickableMenu.exitThisMenu(false);
            }
        }
        else
        {
            this.settlementMenuStandingFrames = 0;
        }
        if ((this.dayStartWaitFrames + this.trace.Count) % 60 == 0)
            this.monitor.Log(
                $"GameBuddy overnight menu;menu={Game1.activeClickableMenu?.GetType().Name ?? "none"};recognised=true;"
                + $"seam={(ShippingCommitSeam is not null).ToString().ToLowerInvariant()};outcome={outcome};finished={this.finished.ToString().ToLowerInvariant()}.",
                LogLevel.Info);
        if (outcome == SettlementMenuOutcome.CommitUnavailable)
        {
            this.Finish("blocked", "shipping_summary_commit_unavailable", null);
            return true;
        }
        if (outcome == SettlementMenuOutcome.NotPresent)
            return false;
        this.engineCrossingMenuOutcome = outcome;
        this.RecordEngineCrossingMenu(standing, $"commit={DescribeSettlementMenuOutcome(outcome)}");
        return true;
    }

    /// <summary>
    /// Name the menu that owns this frame once per distinct step, not once per frame: the menu stands for seconds - or
    /// for a whole model turn - and sixty identical trace lines say less than the one that names the step and its owner.
    /// </summary>
    private void RecordEngineCrossingMenu(OvernightMenu standing, string step)
    {
        string detail = $"menu={standing.MenuType.Name};step={step};phase={this.phase}";
        if (this.engineCrossingMenuDetail == detail)
            return;
        this.engineCrossingMenuDetail = detail;
        this.trace.Add($"engine_crossing_menu;{detail}");
    }
    private bool AnswerSleepPrompt()
    {
        if (Game1.activeClickableMenu is not DialogueBox dialogueBox)
        {
            if (this.answerDispatched)
            {
                // The game's own outro finished the modal between frames.
                this.trace.Add($"modal_settled_by_game;frames={this.settleFrames}");
            }
            else
            {
                // The modal resolved before we could answer (an event, or the
                // game itself finished it). Keep observing instead of failing.
                this.trace.Add("dialogue_gone_before_answer");
            }
            this.phase = this.multiPlayer ? Phase.AwaitingReadyBarrier : Phase.AwaitingSave;
            return false;
        }

        if (!this.answerDispatched)
        {
            // ONE SPELLING OF "YES": the same call the Host player's script `sleep` step takes, because answering this box
            // is what ends a day and two implementations of it would be two owners of the same ending.
            if (!NativeSleepPrompt.TryAccept(dialogueBox, out bool answered, out string refusal))
            {
                this.Finish("blocked", refusal, null);
                return true;
            }
            this.answerDispatched = true;
            this.trace.Add($"answered={answered};answered_via=answerDialogue;outro=beginOutro");
            this.monitor.Log($"GameBuddy sleep lifecycle answered the native Sleep prompt; answered={answered}.", LogLevel.Info);
            return false;
        }

        // The game's own update loop performs the settle; this only counts frames
        // (one per call) and never forces it.
        this.settleFrames++;

        if (this.multiPlayer && Game1.activeClickableMenu is ReadyCheckDialog)
        {
            // The native multiplayer answer path already installed the barrier.
            // That IS this phase's settlement; the barrier has its own budget.
            this.trace.Add(
                $"ready_check_observed;frames={this.settleFrames};check={SleepReadyCheckId};"
                    + $"ready={this.ReadyCount()}/{this.RequiredCount()}");
            this.phase = Phase.AwaitingReadyBarrier;
            return false;
        }

        // THE ENGINE'S OWN END-OF-NIGHT MENU IS THIS MODAL'S SUCCESSOR, NOT ITS REPLACEMENT.
        //
        // Answering `Yes` runs `Sleep_Yes` -> `startSleep` -> `doSleep` -> `Game1.NewDay`, and the rollover's own
        // `showEndOfNightStuff` then mounts the summary (Game1.cs:9112-9161). So a summary here means the modal DID
        // settle - into the crossing it asked about - and a settle wait that counted frames against it reported
        // `modal_not_settled` about the one modal that settled exactly as the engine intends (and, on the night that
        // was measured, let the receipt expire while the day was already being crossed).
        if (this.AdvanceEngineCrossingMenu())
        {
            if (this.finished)
                return true;
            this.trace.Add($"modal_settled_into_engine_crossing_menu;frames={this.settleFrames}");
            this.phase = this.multiPlayer ? Phase.AwaitingReadyBarrier : Phase.AwaitingSave;
            return false;
        }

        if (Game1.activeClickableMenu is null && !Game1.dialogueUp && Game1.player.CanMove)
        {
            this.trace.Add($"modal_settled;frames={this.settleFrames}");
            this.phase = this.multiPlayer ? Phase.AwaitingReadyBarrier : Phase.AwaitingSave;
            return false;
        }

        if (this.settleFrames < this.settleFrameBudget)
            return false;

        this.trace.Add($"modal_settlement_budget_exhausted;frames={this.settleFrames}");
        this.Finish("blocked", "modal_not_settled", null);
        return true;
    }

    /// <summary>
    /// One frame of the save-boundary wait, separated from the live game so the night it was measured on can be
    /// replayed headless.
    /// </summary>
    internal enum SaveBoundaryOutcome
    {
        /// <summary>The save may still begin: spend the frame on the budget and keep waiting.</summary>
        Waiting,

        /// <summary>
        /// The engine's own end-of-night menu stands, so the save cannot begin yet and this frame is the crossing's
        /// rather than the wait's.
        /// </summary>
        EngineMenuHoldsTheFrame,

        /// <summary>This night's save was observed.</summary>
        Saved,

        /// <summary>The budget expired with no save: the transition is taken without one, and the receipt says so.</summary>
        NotObserved,
    }

    /// <summary>
    /// The save-boundary decision. See <see cref="ObserveSaveBoundary"/> for what each reading means and for the night
    /// that produced the middle one.
    ///
    /// The ORDER is the invariant: an observed save outranks everything, and the engine's own menu outranks the budget -
    /// a summary standing where the save should be is the crossing's next step, and the wait has not missed anything
    /// yet. Only a frame on which nothing of the engine's owned the step may count against the budget.
    /// </summary>
    internal static SaveBoundaryOutcome DecideSaveBoundary(
        bool saved,
        bool engineCrossingMenuStanding,
        int frames,
        int budget)
    {
        if (saved)
            return SaveBoundaryOutcome.Saved;
        if (engineCrossingMenuStanding)
            return SaveBoundaryOutcome.EngineMenuHoldsTheFrame;
        return frames >= budget ? SaveBoundaryOutcome.NotObserved : SaveBoundaryOutcome.Waiting;
    }

    /// <summary>
    /// Observe the native end-of-night save without ever triggering it. The save
    /// may already have completed while the outro settled (the day rollover is
    /// synchronous in single player), so this phase is bounded and never blocks
    /// the lifecycle: it reports exactly what it saw.
    /// </summary>
    private bool ObserveSaveBoundary()
    {
        if (Game1.game1.IsSaving)
        {
            if (!this.savingObserved)
                this.trace.Add("saving_observed");
            this.savingObserved = true;
            this.saveBoundaryFrames = 0;
            return false;
        }

        switch (DecideSaveBoundary(
            this.NightSavedObserved,
            // Every one of the engine's end-of-night menus holds the transition to the new day (Game1.cs:4292-4305), so a
            // frame on which one stands is the crossing's and no wait may charge it to a budget.
            OvernightMenuFor(Game1.activeClickableMenu) is not null,
            this.saveBoundaryFrames,
            SaveBoundaryFrameBudget))
        {
            case SaveBoundaryOutcome.Saved:
                if (!this.savedTraceLogged)
                {
                    this.trace.Add("saved_observed");
                    this.savedTraceLogged = true;
                }
                this.phase = Phase.AwaitingDayStart;
                return false;

            case SaveBoundaryOutcome.EngineMenuHoldsTheFrame:
                // The save cannot begin until the engine's own menu drains (Game1.cs:4292-4305), so this frame is the
                // crossing's and the budget is not spent on it. The terminal this call may reach is reported through
                // `finished`, which the caller reads as its own return value.
                this.AdvanceEngineCrossingMenu();
                return this.finished;

            case SaveBoundaryOutcome.NotObserved:
                // The budget expiring is a FACT ABOUT THIS NIGHT, not an internal detail: the transition that follows is
                // taken without an observed save, and a receipt that does not say so reads as if one happened. Measured
                // 2026-10-17/18 (run g28): `AwaitingSave -> AwaitingDayStart` fired exactly 300 frames after the wait
                // began - the budget, not a save - while `is_saving=false` for the whole run, and the receipt could not
                // state that because the fact lived only in this in-memory trace.
                this.saveBoundaryNotObserved = true;
                this.trace.Add("save_boundary_not_observed");
                this.phase = Phase.AwaitingDayStart;
                return false;

            default:
                // A menu no part of this lifecycle raised blocks the save exactly as the engine's own menus do, and the
                // engine will not drain it either - so it is released here, BEFORE the frame is charged to the budget.
                // Charging it would report `save_boundary_not_observed` about a save the menu was holding.
                if (this.ReleaseUnrecognisedOvernightMenu())
                    return this.finished;
                // No save is in flight and none was seen. Give the native pipeline a
                // bounded window, then continue: the day fact is the authority, and a
                // client observes the rollover over the network without saving at all.
                this.saveBoundaryFrames++;
                return false;
        }
    }

    /// <summary>
    /// The multiplayer branch: the native ready barrier owns everything from
    /// here. This method never answers the dialog, never marks another player
    /// ready and never calls doSleep/NewDay. It only observes.
    /// </summary>
    private bool WaitForReadyBarrier()
    {
        // HER OWN READINESS IS HERS TO PUBLISH. Run 37 printed `ready=1/2;local_ready=false` while she waited here: the Host had
        // answered his dialog, and this side had never said it was ready - so the count could not reach the required number and
        // the night could not cross. The engine's own call is the one the dialog's ok button makes
        // (`ReadyCheckDialog.cs:51`); answering the bed prompt is not the same statement.
        if (!Game1.netReady.IsReady(SleepReadyCheckId))
        {
            Game1.netReady.SetLocalReady(SleepReadyCheckId, ready: true);
            this.monitor.Log(
                $"GameBuddy sleep lifecycle declared itself ready at the barrier;ready={this.ReadyCount()}/{this.RequiredCount()}.",
                LogLevel.Info);
        }
        // Once every required farmer is ready the dialog confirms itself and
        // native doSleep runs; the modal then leaves the menu stack.
        if (Game1.activeClickableMenu is not ReadyCheckDialog)
        {
            // Capture the counts while the check is still live: the
            // synchronizer resets its checks once the night is over, so a later
            // read would honestly report 0/0 and hide what was actually achieved.
            // Reaching this phase at all means the native multiplayer sleep path
        // installed its ready barrier; the flag must not depend on which of the
        // two native settlement routes got us here.
        this.readyCheckObserved = true;
        this.readyAtCompletion = this.ReadyCount();
            this.requiredAtCompletion = this.RequiredCount();
            this.trace.Add(
                $"ready_barrier_completed;frames={this.readyBarrierFrames};"
                    + $"ready={this.readyAtCompletion}/{this.requiredAtCompletion};isReady={Game1.netReady.IsReady(SleepReadyCheckId)}");
            this.phase = Phase.AwaitingDayStart;
            return false;
        }

        this.readyBarrierFrames++;
        if (this.readyBarrierFrames % 30 == 0 && this.trace.Count < 64)
            this.trace.Add($"ready_barrier_waiting;ready={this.ReadyCount()}/{this.RequiredCount()}");

        if (this.readyBarrierFrames < this.readyBarrierFrameBudget)
            return false;

        // Honest terminal state: the AI declared ready through the native path
        // and is still waiting. Reporting "blocked" would misattribute the cause;
        // the barrier is owned by the other players.
        int ready = this.ReadyCount();
        int required = this.RequiredCount();
        this.trace.Add($"ready_barrier_incomplete;ready={ready}/{required}");
        // ZERO FORWARD PATH, MEASURED. Ending as `waiting` used to leave our ready flag set and the barrier standing, so the farmer
        // stayed in the bed: every later action met a body that could not stand up and the only events left were observations -
        // measured `multiplayer-loop-cea1e9a5` at 1694 s, four minutes of nothing. The engine's own way out is the dialog's cancel
        // (`ReadyCheckDialog.closeDialog` withdraws the ready flag), and we take it only when the engine reports it cancelable.
        string releasedBy = this.ReleaseReadyBarrier();
        this.trace.Add($"ready_barrier_released;by={releasedBy}");
        this.Finish(
            "waiting",
            "requires_other_player",
            new Dictionary<string, object?>
            {
                ["ready"] = ready,
                ["required"] = required,
                ["topology"] = this.Topology(),
                ["released_by"] = releasedBy,
            });
        return true;
    }

    /// <summary>
    /// The way out of the barrier, so a night that cannot complete does not leave the body in the bed.
    ///
    /// <para>
    /// THREE ANSWERS, EACH NAMED. `ready_check_cancelled` is the engine's own cancel path, `ready_withdrawn` is the flag alone when
    /// no dialog is standing, and `not_cancelable` is the honest remainder: the engine says this barrier may not be withdrawn by the
    /// player who raised it, so there is nothing we may do and the caller reads that rather than a success.
    /// </para>
    /// </summary>
    private string ReleaseReadyBarrier()
    {
        if (Game1.activeClickableMenu is ReadyCheckDialog dialog && dialog.isCancelable())
        {
            Game1.exitActiveMenu();
            return "ready_check_cancelled";
        }
        if (Game1.netReady.IsReadyCheckCancelable(SleepReadyCheckId) && Game1.netReady.IsReady(SleepReadyCheckId))
        {
            Game1.netReady.SetLocalReady(SleepReadyCheckId, ready: false);
            return "ready_withdrawn";
        }
        return "not_cancelable";
    }

    private int ReadyCount() => Game1.netReady.GetNumberReady(SleepReadyCheckId);

    private int RequiredCount() => Game1.netReady.GetNumberRequired(SleepReadyCheckId);

    private bool EvaluateDayStart()
    {
        // The engine's own summary may still be standing between this night and its new day: advancing it is the
        // crossing's next step, and this frame is the crossing's rather than the day-start budget's.
        bool engineCrossingMenuStanding = this.AdvanceEngineCrossingMenu();
        if (this.finished)
            return true;

        if (Game1.game1.IsSaving)
            this.savingObserved = true;

        int dayAfter = Game1.Date.TotalDays;
        int daysAfter = (int)Game1.stats.DaysPlayed;
        int delta = dayAfter - this.dayBefore;

        // A save can only be mid-flight on the master; on a client the day fact
        // arrives over the network. Either way the rollover must not be reported
        // while the save barrier is still open.
        if (Game1.game1.IsSaving)
        {
            this.savingObserved = true;
            return false;
        }

        switch (DecideDayStart(
            delta,
            this.NightDayStartedObserved,
            this.dayStartWaitFrames,
            DayStartFrameBudget,
            engineCrossingMenuStanding,
            dayCounterIsTheAuthority: this.multiPlayer && !Game1.IsMasterGame,
            // Morning decision menus like LevelUpMenu (`CompanionAnswers`) stay locked behind an in-flight `sleep`
            // until the lifecycle settles, so treat them as a playable morning once the day counter advances.
            screenIsUsable: IsMorningScreenUsable(
                Game1.activeClickableMenu is null,
                OvernightMenuFor(Game1.activeClickableMenu))))
        {
            case DayStartOutcome.Waiting:
                if (delta != 0 && (!engineCrossingMenuStanding || this.multiPlayer))
                    this.dayStartWaitFrames++;
                if (this.dayStartWaitFrames % 120 == 0 && this.trace.Count < 64)
                    this.trace.Add(
                        $"awaiting_day_start;counter_advanced=true;frames={this.dayStartWaitFrames}");
                // THE WAIT ITSELF, in the log and not only in the evidence file: 93 runs of `no_receipt` could not tell "this lifecycle stopped being pumped"
                // from "the window is shorter than the grace", and the trace below only reaches the evidence path (run 93: 65 log lines after AwaitingDayStart).
                // THE WHOLE VECTOR, ONCE. Four runs were spent adding one field per run to this line; a live run costs four to eight minutes, so the
                // question "what is standing in this client's way" is answered in one reading instead of four.
                if (this.dayStartWaitFrames % 60 == 0)
                    this.monitor.Log(
                        $"GameBuddy sleep lifecycle awaiting day start;phase={this.phase};menu={Game1.activeClickableMenu?.GetType().Name ?? "none"};"
                        + $"dayBefore={this.dayBefore};dayAfter={dayAfter};delta={delta};frames={this.dayStartWaitFrames};"
                        + $"observed={this.NightDayStartedObserved.ToString().ToLowerInvariant()};"
                        + $"saving={(Game1.game1?.IsSaving ?? false).ToString().ToLowerInvariant()};"
                        + $"fadeToBlack={(Game1.fadeToBlack).ToString().ToLowerInvariant()};fadeIn={(Game1.fadeIn).ToString().ToLowerInvariant()};"
                        + $"canMove={Game1.player.canMove.ToString().ToLowerInvariant()};"
                        + $"master={Game1.IsMasterGame.ToString().ToLowerInvariant()};multi={this.multiPlayer.ToString().ToLowerInvariant()};"
                        + $"readyCheck={Game1.netReady.IsReadyCheckCancelable("sleep").ToString().ToLowerInvariant()}.",
                        LogLevel.Info);
                return false;

            case DayStartOutcome.UnexpectedDelta:
                // A +2 jump means a second rollover was triggered (e.g. an overnight
                // event that also calls NewDay). That is not one bounded lifecycle.
                this.Finish("blocked", $"unexpected_day_delta:{delta}", null);
                return true;

            case DayStartOutcome.Confirmed:
                this.trace.Add("day_started_observed");
                break;

            case DayStartOutcome.NotObserved:
                // The day counter moved but the new day never became playable within
                // the budget. Report honestly instead of forging day_advanced, so the
                // Agent cannot act mid-save off a counter that raced ahead of the
                // save boundary.
                this.Finish(
                    "blocked",
                    "day_start_not_observed",
                    new Dictionary<string, object?>
                    {
                        ["topology"] = this.Topology(),
                        ["dayAfter"] = dayAfter,
                        ["deltas"] = delta,
                        ["savingObserved"] = this.savingObserved,
                        ["savedObserved"] = this.NightSavedObserved,
                        ["readyCheckObserved"] = this.readyCheckObserved,
                    });
                return true;
        }

        this.Finish("passed", "day_advanced", this.NightSettlement(dayAfter, daysAfter, this.bedTimeBeforeTheCrossing));
        return true;
    }

    /// <summary>
    /// The settlement the passed terminal publishes: the crossing's own day facts, plus the hour it took the actor.
    ///
    /// <para>
    /// The hour arrives as an argument because <c>Game1.timeOfDay</c> at the settlement already belongs to the NEW day
    /// (see <see cref="bedTimeBeforeTheCrossing"/>); the caller passes the reading it took while the night's own day was
    /// still current.
    /// </para>
    /// <para>
    /// A seam rather than a block inside the crossing wait because the hour is the one field of this file the paired
    /// co-op run reads to decide its S3 slice (<c>readHostNightRecord</c>: <c>settlement.bedTime</c> beside
    /// <c>settlement.bedTimeSource</c>), and a publication whose only other proof is a live night can stop being written
    /// with every headless suite still green.
    /// </para>
    /// </summary>
    internal Dictionary<string, object?> NightSettlement(int dayAfter, int daysAfter, int? bedTime)
    {
        var settlement = new Dictionary<string, object?>
        {
            ["enteredVia"] = this.enteredVia,
            ["topology"] = this.Topology(),
            ["dayBefore"] = this.dayBefore,
            ["dayAfter"] = dayAfter,
            ["daysPlayedBefore"] = this.daysBefore,
            ["daysPlayedAfter"] = daysAfter,
            ["savingObserved"] = this.savingObserved,
            ["savedObserved"] = this.NightSavedObserved,
            ["dayStartedObserved"] = this.NightDayStartedObserved,
            // The transition was taken WITHOUT an observed save, and the receipt says so rather than leaving a reader
            // to infer that a save happened (see ObserveSaveBoundary).
            ["saveBoundaryNotObserved"] = this.saveBoundaryNotObserved,
            ["readyCheckObserved"] = this.readyCheckObserved,
        };
        // THE HOUR, AND WHAT PRODUCED IT. Published only when a reading exists, so a consumer cannot read a fabricated
        // 06:00: the settlement is built after the crossing, when `Game1.timeOfDay` already belongs to the new day.
        if (bedTime is { } hour)
        {
            settlement["bedTime"] = hour;
            settlement["bedTimeSource"] = PreCrossingClockSource;
        }
        else
        {
            settlement["bedTimeAbsent"] = PreCrossingClockAbsent;
        }
        if (this.multiPlayer)
        {
            settlement["readyAtCompletion"] = this.readyAtCompletion;
            settlement["requiredAtCompletion"] = this.requiredAtCompletion;
        }
        return settlement;
    }

    /// <summary>
    /// Bounded, content-safe projection of the terminal for a bridge receipt.
    /// Deliberately a flat key=value evidence string, the shape every other
    /// action receipt uses, so no receipt consumer needs a lifecycle-specific
    /// parser.
    /// </summary>
    private string BuildReceiptEvidence(string state, string reasonCode, Dictionary<string, object?>? settlement)
    {
        var parts = new List<string>
        {
            $"state={state}",
            $"reason={reasonCode}",
            $"topology={this.Topology()}",
            $"entered_via={this.enteredVia}",
            $"saving_observed={this.savingObserved.ToString().ToLowerInvariant()}",
            $"saved_observed={this.NightSavedObserved.ToString().ToLowerInvariant()}",
            $"day_started_observed={this.NightDayStartedObserved.ToString().ToLowerInvariant()}",
            // A receipt that claims a day advanced without saying whether a save was ever observed lets a reader
            // assume one. Published unconditionally, because "false" here is the informative value.
            $"save_boundary_not_observed={this.saveBoundaryNotObserved.ToString().ToLowerInvariant()}",
            // What the night's last owner did with a settlement menu the engine still held when the night ended.
            // Published unconditionally: "none" is the ordinary case, and its absence would leave a reader unable to
            // tell an owned settlement from a receipt written before the menu was ever looked at.
            $"shipping_summary_settled={DescribeSettlementMenuOutcome(this.settlementMenuOutcome)}",
            // What the crossing itself did with the engine's own end-of-night menu. The summary is a step of the night
            // (Game1.cs:4292-4305), so a receipt that crossed a night where one was mounted and says `none` here hides
            // the step the lifecycle took to get there.
            $"engine_crossing_menu={DescribeSettlementMenuOutcome(this.engineCrossingMenuOutcome)}",
            // The menus nothing here raised, by name, with the day, the phase and what was done about them. Published
            // unconditionally: "none" is the ordinary case, and a release that happened has to be readable from the
            // receipt rather than only from the in-memory trace.
            $"overnight_menu_not_recognised={(this.unrecognisedOvernightMenus.Count == 0 ? "none" : string.Join('|', this.unrecognisedOvernightMenus))}",
        };
        if (this.dayBaselineCaptured)
        {
            parts.Add($"day_before={this.dayBefore}");
            parts.Add($"days_before={this.daysBefore}");
            parts.Add($"day_after={Game1.Date.TotalDays}");
            parts.Add($"days_after={Game1.stats.DaysPlayed}");
            // The night's hour in the same flat shape as every other receipt key, so the bridge receipt and the
            // evidence file say the same fact rather than only one of them carrying it.
            parts.Add($"bed_time={(this.bedTimeBeforeTheCrossing?.ToString(CultureInfo.InvariantCulture) ?? PreCrossingClockAbsent)}");
        }
        if (this.multiPlayer)
        {
            parts.Add($"ready_check_observed={this.readyCheckObserved.ToString().ToLowerInvariant()}");
            parts.Add($"ready_at_completion={this.readyAtCompletion}");
            parts.Add($"required_at_completion={this.requiredAtCompletion}");
        }
        var emittedKeys = parts.Select(part => part[..Math.Max(0, part.IndexOf('='))]).ToHashSet(StringComparer.Ordinal);
        if (settlement is not null)
            foreach (KeyValuePair<string, object?> entry in settlement)
                if (emittedKeys.Add(entry.Key)) parts.Add($"{entry.Key}={entry.Value}");
        return string.Join(';', parts);
    }

    /// <summary>
    /// Build the event chain from what this run actually observed.
    ///
    /// This must never be a topology-shaped template: a yielded pass-out run
    /// answers no dialogue and settles no modal of its own, so listing
    /// <c>answerDialogue(Yes)+beginOutro</c> or <c>modality_settled</c> there
    /// would report events that did not happen. Each entry is derived from the
    /// recorded trace instead.
    /// </summary>
    private object[] BuildEventChain()
    {
        var chain = new List<string>();
        // Only claim eligibility when this run actually became eligible: a
        // yielded pass-out can fire before that, and reporting "eligibility"
        // there would describe a gate that never opened.
        if (this.trace.Any(entry => entry.StartsWith("eligible=", StringComparison.Ordinal)))
            chain.Add("eligibility");
        if (this.enteredVia == "native_pass_out")
            chain.Add("native_pass_out_before_eligibility");
        if (this.trace.Any(entry => entry.StartsWith("pathfind_to_bed_tile", StringComparison.Ordinal)))
            chain.Add("pathfind_to_bed_tile");
        if (this.trace.Any(entry => entry.StartsWith("modal_observed", StringComparison.Ordinal)))
        {
            chain.Add("native_sleep_touch_action");
            chain.Add("game_owned_dialogue_box");
        }
        if (this.answerDispatched)
        {
            chain.Add("answerDialogue(Yes)+beginOutro");
            chain.Add("modality_settled");
        }
        if (this.enteredVia == "native_pass_out" && !chain.Contains("native_pass_out_before_eligibility"))
            chain.Add("native_pass_out_yielded");
        if (this.readyCheckObserved)
            chain.Add("native_ready_barrier");
        if (this.savingObserved)
            chain.Add("saving");
        if (this.NightSavedObserved)
            chain.Add("saved");
        if (this.NightDayStartedObserved)
            chain.Add("day_started");
        if (this.engineCrossingMenuOutcome is SettlementMenuOutcome.Committed or SettlementMenuOutcome.AlreadyCommitted)
            chain.Add("engine_crossing_menu");
        if (this.unrecognisedOvernightMenus.Any(
                reading => reading.EndsWith(",action=released", StringComparison.Ordinal)))
            chain.Add("overnight_menu_released");
        if (this.settlementMenuOutcome is SettlementMenuOutcome.Committed or SettlementMenuOutcome.AlreadyCommitted)
            chain.Add("shipping_summary_committed");
        return chain.ToArray();
    }

    private void Finish(string state, string reasonCode, Dictionary<string, object?>? settlement)
    {
        if (this.finished)
            return;
        this.finished = true;

        // The night's last owner is handing the actor back on this tick, and the owning execution drops the handle as
        // soon as this returns. Anything the rollover raised and this lifecycle still holds is settled HERE, before
        // the terminal is projected, so that dropping the handle ends an ownership that is complete rather than
        // abandoning a modal nothing else in the product will close.
        this.settlementMenuOutcome = this.SettleStandingSettlementMenu();

        var evidence = new Dictionary<string, object?>
        {
            ["schema"] = Schema,
            ["state"] = state,
            ["reasonCode"] = reasonCode,
            ["topology"] = this.Topology(),
            ["targetVersion"] = new Dictionary<string, object?> { ["game"] = Game1.version },
            ["settlement"] = settlement,
            ["settlementMenu"] = DescribeSettlementMenuOutcome(this.settlementMenuOutcome),
            ["overnightMenusNotRecognised"] = this.unrecognisedOvernightMenus.ToArray(),
            ["trace"] = this.trace.ToArray(),
            ["eventChain"] = this.BuildEventChain(),
        };

        // The same facts feed the bridge receipt when an execution owns this
        // lifecycle. Never a second authority: this is the evidence projection of
        // the identical terminal, and the ledger mints the receipt.
        this.TerminalState = state;
        this.TerminalReasonCode = reasonCode;
        this.TerminalEvidence = BuildReceiptEvidence(state, reasonCode, settlement);

        try
        {
            // An execution-owned night has no file to write; its receipt carries
            // the same facts. Only the configured evidence lane writes a file.
            if (this.evidencePath.Length == 0)
            {
                this.monitor.Log(
                    $"GameBuddy sleep lifecycle finished: state={state}; reason={reasonCode}; evidence=receipt.",
                    LogLevel.Info);
                return;
            }
            string? directory = Path.GetDirectoryName(this.evidencePath);
            if (!string.IsNullOrWhiteSpace(directory))
                Directory.CreateDirectory(directory);
            File.WriteAllText(this.evidencePath, JsonSerializer.Serialize(evidence, EvidenceJsonOptions));
            this.monitor.Log(
                $"GameBuddy sleep lifecycle finished: state={state}; reason={reasonCode}; evidence='{this.evidencePath}'.",
                LogLevel.Info);
        }
        catch (Exception error)
        {
            this.monitor.Log($"GameBuddy sleep lifecycle could not write evidence: {error.GetType().Name}.", LogLevel.Error);
        }
    }
}

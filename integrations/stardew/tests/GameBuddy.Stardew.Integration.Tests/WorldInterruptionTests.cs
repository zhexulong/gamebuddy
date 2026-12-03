using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core.Policy;
using Microsoft.Xna.Framework;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Lane B of the WIA contract: the StardewBodyController's disposition-driven
/// interruption rulings, pinned as BEHAVIOUR on the pure seams (classification,
/// transient window, evidence shape) so the rulings survive refactors that change
/// source text. The Update wiring itself is probed by source text where the ruling
/// cannot run without a live game thread (the same split as the path-goal tests).
///
/// The classifier is the local equivalent of Lane A's `WorldModel.ComputeDisposition`
/// (wia-contract lane A/B/C); when WorldModel.cs lands, the production call site
/// switches over and this file's classification pins move with it.
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the pins here assert on repository source text because the native seam they cover cannot load in a headless runner, while the rest of the class constructs and calls product code for real; keeping both in one file keeps each pin beside the behaviour it protects.
public sealed class WorldInterruptionTests
{
    /// <summary>
    /// The pure classification, with every fact explicit. The body controller and admission both feed
    /// `WorldModel.Classify` from `WorldModel.ReadFacts`, so pinning the ruling order HERE pins the
    /// authority - a wrapper that fabricated one of those facts could no longer satisfy these tests.
    /// </summary>
    private static ActorDispositionKind Classify(
        bool eventUp,
        bool menuOpen,
        int timeOfDay,
        float stamina,
        bool freezePaused,
        bool usingTool,
        bool dialogueUp = false,
        bool eating = false,
        string? menuType = "menu")
    {
        return WorldModel.Classify(
            new ActorWorldFacts(
                EventUp: eventUp,
                MenuType: menuOpen ? menuType : null,
                DialogueUp: dialogueUp,
                TimeOfDay: timeOfDay,
                Stamina: stamina,
                FreezePaused: freezePaused,
                Eating: eating,
                UsingTool: usingTool,
                ToolCharged: false,
                SelfAnimation: false,
                Warping: false,
                DayTransition: false,
                ControlsFrozen: false,
                Minigame: false,
                ScreenFade: false)).Kind;
    }
    // ---- disposition classification (WIA §4.1; ≈ Lane A ComputeDisposition) ----

    [Fact]
    public void Classify_EventAbsorbsEverything()
    {
        Classify(eventUp: true, menuOpen: true, timeOfDay: 2600, stamina: -20f, freezePaused: true, usingTool: true)
            .Should().Be(ActorDispositionKind.Event,
                "a cutscene absorbs the actor and outranks every lower lock");
    }

    [Fact]
    public void Classify_ModalWinsOverPassOutAndTransient()
    {
        Classify(eventUp: false, menuOpen: true, timeOfDay: 2600, stamina: -20f, freezePaused: true, usingTool: true)
            .Should().Be(ActorDispositionKind.Modal,
                "an open modal outranks an imminent pass-out: the player is still deciding, e.g. at the ReadyCheck");
    }

    [Fact]
    public void Classify_PassOutWinsOverTheFaintAnimationFreeze()
    {
        // startToPassOut() arms freezePause=7000 (WIA §2-6), so counting the faint
        // as "transient" would hide the terminal behind the pass-out animation.
        Classify(eventUp: false, menuOpen: false, timeOfDay: 2500, stamina: -15f, freezePaused: true, usingTool: false)
            .Should().Be(ActorDispositionKind.PassOut);
    }

    [Fact]
    public void Classify_TimeOfDay2600IsPassOut_WithFullStamina()
    {
        Classify(eventUp: false, menuOpen: false, timeOfDay: 2600, stamina: 200f, freezePaused: false, usingTool: false)
            .Should().Be(ActorDispositionKind.PassOut,
                "the forced cross-day pass-out is a world fact regardless of stamina");
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void Classify_FreezePauseAndToolAnimationAreTransient(bool freezePaused, bool usingTool)
    {
        Classify(eventUp: false, menuOpen: false, timeOfDay: 1200, stamina: 200f, freezePaused: freezePaused, usingTool: usingTool)
            .Should().Be(ActorDispositionKind.Transient,
                "a short-lived body lock is transient, not a terminal");
    }

    [Fact]
    public void Classify_PlainFrameIsIdle()
    {
        Classify(eventUp: false, menuOpen: false, timeOfDay: 1200, stamina: 200f, freezePaused: false, usingTool: false)
            .Should().Be(ActorDispositionKind.Idle);
    }

    // ---- transient window (WIA §4.4) -----------------------------------------

    [Fact]
    public void TransientWindow_UnarmedFrameOpensAtCurrentTime()
    {
        StardewBodyController.AssessTransientWindow(
            transientSinceMs: 0, nowMs: 1234, windowMs: 2000)
            .Should().Be(1234,
                "the first transient frame arms the window at its own clock value");
    }

    [Fact]
    public void TransientWindow_InsideWindowKeepsTheOriginalAnchor()
    {
        StardewBodyController.AssessTransientWindow(
            transientSinceMs: 1000, nowMs: 2999, windowMs: 2000)
            .Should().Be(1000,
                "frames inside the window keep the ORIGINAL anchor, never rolling forward");
    }

    [Fact]
    public void TransientWindow_AtTheWindowBoundaryTheWindowExpires()
    {
        // The window is "≤2000ms" (WIA §4.4): a lock still asserted at exactly the
        // boundary stops being tolerable and falls through to the regular rulings.
        StardewBodyController.AssessTransientWindow(
            transientSinceMs: 1000, nowMs: 3000, windowMs: 2000)
            .Should().BeNull();
    }

    [Fact]
    public void TransientWindow_PastTheWindowExpires()
    {
        StardewBodyController.AssessTransientWindow(
            transientSinceMs: 1000, nowMs: 4000, windowMs: 2000)
            .Should().BeNull();
    }

    // ---- modal_interrupted intent breakpoint (WIA §4.1 ②) --------------------

    [Fact]
    public void ModalInterruptedEvidence_CarriesTheFullIntentBreakpoint()
    {
        StardewBodyController.FormatModalInterruptedEvidence(
            "DialogueBox", new Vector2(5f, 5f), new Vector2(4f, 5f), 1f, 7)
            .Should().Be("interrupted_by=DialogueBox;target_tile=5,5;interrupted_at=4,5;remaining_distance=1;revision=7");
    }

    [Theory]
    [InlineData("LetterViewerMenu")]
    [InlineData("ReadyCheckDialog")]
    [InlineData("GameMenu")]
    public void ModalInterruptedEvidence_ReportsTheLiveMenuType(string menuType)
    {
        StardewBodyController.FormatModalInterruptedEvidence(
            menuType, new Vector2(9f, 10f), new Vector2(9f, 9f), 1f, 41)
            .Should().StartWith($"interrupted_by={menuType};");
    }

    [Fact]
    public void ModalInterruptedEvidence_FormatsFractionalDistanceInvariantly()
    {
        StardewBodyController.FormatModalInterruptedEvidence(
            "DialogueBox", new Vector2(6f, 5f), new Vector2(4f, 5f), 1.5f, 2)
            .Should().Contain("remaining_distance=1.5");
    }

    // ---- pass_out body facts (WIA §4.3) --------------------------------------

    [Fact]
    public void PassOutEvidence_CarriesStaminaTimeAndTile()
    {
        StardewBodyController.FormatPassOutEvidence(-15f, 2600, new Vector2(4f, 5f), 3)
            .Should().Be("stamina=-15;time_of_day=2600;tile=4,5;revision=3");
    }

    // ---- L2 movement stall watchdog (blocker diagnostics §5.3) ---------------

    [Fact]
    public void StallWatchdog_EmitsWaitingAtTheTwoSecondBoundary_BeforeTimeout()
    {
        StardewBodyController.AssessStall(119, 0, waitingAlreadyEmitted: false)
            .Should().Be(StardewBodyController.StallWatchdogAction.None);
        StardewBodyController.AssessStall(120, 0, waitingAlreadyEmitted: false)
            .Should().Be(StardewBodyController.StallWatchdogAction.Waiting,
                "the frozen two-second L2 window is 120 native 60 FPS ticks");
        StardewBodyController.AssessStall(121, 0, waitingAlreadyEmitted: true)
            .Should().Be(StardewBodyController.StallWatchdogAction.None,
                "stalled_waiting is non-terminal progress, not a halt");
    }

    [Fact]
    public void StallWatchdog_TerminatesAtTheBoundedFiveSecondBudget()
    {
        StardewBodyController.AssessStall(299, 0, waitingAlreadyEmitted: true)
            .Should().Be(StardewBodyController.StallWatchdogAction.None);
        StardewBodyController.AssessStall(300, 0, waitingAlreadyEmitted: true)
            .Should().Be(StardewBodyController.StallWatchdogAction.TimedOut,
                "the bounded budget is 300 native 60 FPS ticks");
    }

    [Fact]
    public void StallWatchdog_ProgressResetsTheWindow()
    {
        // A tile advance at tick 150 writes lastProgressTick=150, so the old
        // window cannot time out at tick 300.
        StardewBodyController.AssessStall(269, 150, waitingAlreadyEmitted: false)
            .Should().Be(StardewBodyController.StallWatchdogAction.None);
        StardewBodyController.AssessStall(270, 150, waitingAlreadyEmitted: false)
            .Should().Be(StardewBodyController.StallWatchdogAction.Waiting);
    }

    [Fact]
    public void StallWait_IsQuietForOneSecondThenAllowsANativeReplan()
    {
        StardewBodyController.HasStallWaitElapsed(59, 0, waitTicks: 60).Should().BeFalse();
        StardewBodyController.HasStallWaitElapsed(60, 0, waitTicks: 60).Should().BeTrue();
        StardewBodyController.HasStallWaitElapsed(300, 240, waitTicks: 60).Should().BeTrue();
    }

    [Fact]
    public void StallEvidence_ReportsAConservativeStoppedByVocabulary()
    {
        string source = File.ReadAllText(RepositorySourcePath(Path.Combine("integrations", "stardew", "StardewBodyController.cs")));
        // The token names the THING, not its class, and it is the SAME vocabulary the refusal probe uses for a world step:
        // `character:<name>@<tile>` for a body, `location_constraint:<gate>@<tile>` for the map's own gate. The class words
        // (`Pet`, `Horse`, `Npc`) are gone - they named a type the caller cannot wait for or ask about - and so is the bare
        // `unknown` the 2026-11-19 Mountain stall published about a boulder it never asked the map about.
        source.Should().Contain("stopped_by={DescribeStallBlocker(localPlayer.currentLocation, localPlayer, specification.TargetTile)}");
        source.Should().Contain("RefusalProbe.DescribeWorld(null, location, tile, localPlayer.Tile, localPlayer)",
            "the stall asks the one layer probe every refusal asks, so both fields spell an occupant the same way");
        source.Should().Contain("return \"none_of_the_four_steps_refuses\";",
            "four open steps under a still body is the walk ending, and it is said rather than shrugged at");
        source.Should().NotContain("return \"unknown\";",
            "the field that exists to say what is in the way may not answer that nobody knows");
    }

    // ---- Update wiring (source probe; the ruling needs a live game thread) ----

    [Fact]
    public void Update_ConsumesTheDispositionRulings_AndRetiresMenuOpened()
    {
        string source = File.ReadAllText(RepositorySourcePath(Path.Combine("integrations", "stardew", "StardewBodyController.cs")));

        // The WIA modal ruling replaces the retired menu_opened self-check terminal:
        // the new reasonCode vocabulary must not coexist with the old one.
        source.Should().Contain("\"modal_interrupted\"");
        source.Should().Contain("\"pass_out\"");
        source.Should().NotContain("\"menu_opened\"",
            "the disposition-driven modal_interrupted ruling replaces the old menu_opened terminal outright");
        source.Should().Contain("ClassifyLocalDisposition(",
            "Update must consume the projected disposition instead of re-checking the menu/event/movement trio");
        source.Should().NotContain("TODO(WIA): 换用 WorldModel.ComputeDisposition",
            "ClassifyLocalDisposition now delegates to the landed WorldModel authority");
        source.Should().Contain("WorldModel.Classify(",
            "the body disposition projection must consume the shared WorldModel authority");
        // The window is SOURCED from the World Model rather than written twice: an Agent told to wait one number while
        // the body loop waits another would retry into a live lock. Since the transient kinds declare their own windows
        // (`WorldModel.SettleWindowMs`), the pin is that the loop reads THAT declaration - the window the refusal
        // publishes and the window this loop waits are then one fact with one spelling.
        source.Should().Contain("WorldModel.SettleWindowMs(transient)",
            "the transient window and the retry window reported to the Agent must be the same number");
        File.ReadAllText(RepositorySourcePath(Path.Combine("integrations", "stardew", "WorldModel.cs")))
            .Should().Contain("TransientRetryWindowMs = 2000",
                "and the shared window every producer the Mod can bound completes inside is still 2000ms (WIA §4.4)");

        int dispositionSwitch = source.IndexOf("switch (disposition)", StringComparison.Ordinal);
        int stallWatchdog = source.IndexOf("StallWatchdogAction stallAction = AssessStall", StringComparison.Ordinal);
        dispositionSwitch.Should().BeGreaterThanOrEqualTo(0);
        stallWatchdog.Should().BeGreaterThan(dispositionSwitch,
            "disposition rulings must precede L2 stall handling");
        // A STALL'S FIRST ATTRIBUTION IS ITS ENDING, NOT A NOTIFICATION WHILE IT WAITS. Waiting is body state, so the
        // non-terminal `stalled_waiting` notification this pin used to require is gone with the rest of the per-step
        // facts. What must survive is that the quiet window ends in a NAMED refusal carrying the evidence of the wait.
        //
        // BOTH endings count, and they are read from the FAMILY: the timeout (`FailOrDetourOnStall`) and a replan that
        // came back empty (`ResumeOrDetourFromStall`). e0d57af69 moved them, and the refusal they mint, into the
        // character-detour partial - so the population is every stall refusal the controller mints rather than one
        // file's spelling of one of them, and a THIRD ending cannot arrive without the evidence either.
        string bodyController = BodyControllerSource();
        int stallEndings = Regex.Matches(bodyController, @"this\.Fail\(StallRefusalCode\(DescribeStallBlocker\(").Count;
        stallEndings.Should().BeGreaterThan(
            0, "the quiet window ends in a refusal that names the blocker standing in front of her");
        Regex.Matches(bodyController, @"this\.Fail\(StallRefusalCode\(DescribeStallBlocker\([^;]*FormatStallEvidence\(")
            .Count.Should()
            .Be(
                stallEndings,
                "every stall ending says how long she waited as well as what stood in front of her, wherever it ends");
        source.Should().NotContain("transition(ExecutionState.Running, \"stalled_waiting\"",
            "and the wait itself is body state: it is not a fact, and the notification that said so is retired");
        source.Should().Contain("this.HaltNativeMovement(localPlayer)",
            "stall detection must stop native pushing before the quiet window");
        MethodBody(source, "private void HaltNativeMovement(")
            .Should().Contain("localPlayer.Halt();",
                "the native Farmhand must have movement intent cleared while waiting");
        source.Should().Contain("this.isStallWaiting = true;");
        source.Should().Contain("this.BuildNativePath(specification, localPlayer)",
            "the controller replans through the native path finder after quiet waiting");
        source.Should().Contain(";stalled_ticks={stalledTicks}",
            "the timeout keeps tile/target evidence and adds elapsed stall ticks");
    }

    // ---- WIA §4.2 action-owned modal lease ----------------------------------

    /// <summary>
    /// The lease is a NAME, and the ruling requires an execution behind it: an owner that is finished, refused,
    /// cancelled, invalidated or unknown suppresses nothing. This is the half that turns the fix into a policy break if
    /// it is missing - a stale lease would silently stop every later interruption from reaching the player.
    /// </summary>
    [Fact]
    public void TheModalOwnerLeaseSuppressesOnlyWhileItsExecutionIsActive()
    {
        WorldModel.OwnsCurrentModal(null, _ => true).Should().BeFalse(
            "no action registered a lease, so the modal is world-owned");
        WorldModel.OwnsCurrentModal("execution-1", id => id == "execution-1").Should().BeTrue(
            "the owning execution is still active, so the modal it opened is its own");
        WorldModel.OwnsCurrentModal("execution-1", _ => false).Should().BeFalse(
            "a lease naming an execution that already ended must not suppress the world interruption");
    }

    [Fact]
    public void AReleasedLeaseNoLongerSuppressesEvenForAnActiveExecution()
    {
        var publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal));
        var executions = new ExecutionManager(new DummyMonitor(), () => publication);
        try
        {
            executions.RegisterModalOwner("execution-1");
            executions.ActiveModalOwnerExecutionId.Should().Be("execution-1");

            executions.ReleaseModalOwner("execution-1");

            executions.ActiveModalOwnerExecutionId.Should().BeNull();
            WorldModel.OwnsCurrentModal(executions.ActiveModalOwnerExecutionId, _ => true).Should().BeFalse(
                "a released lease names nothing, so no execution can hide behind it");
        }
        finally
        {
            WorldModel.ModalActionOwnedCheck = null;
        }
    }

    [Fact]
    public void ArbitrationSkipsAnOwnedModalAndTheLeaseIsReleasedWhereAnExecutionEnds()
    {
        string arbitrationPartial = ControllerPartials.Declaring("ArbitrateWorldChangeInterruptions");
        // The forwarding count stays scoped to the dispatcher, which is what it has always read: the ledger's one
        // interface forwarding. `this.ReleaseModalOwner(` also appears in an action partial, and counting the family
        // here would answer a different question (does any action release the lease it opened) in this test's name.
        string dispatcher = ControllerPartials.Read(ControllerPartials.Main);
        string store = File.ReadAllText(RepositorySourcePath(Path.Combine("integrations", "stardew", "ExecutionReceiptStore.cs")));

        // The ruling: a modal interrupts only when it is NOT the owning execution's own.
        MethodBody(arbitrationPartial, "private void ArbitrateWorldChangeInterruptions(")
            .Should().Contain("case ActorDispositionKind.Modal when !this.disposition.ModalActionOwned:",
                "WIA §4.2: an actionOwned modal is closed by its own action, so it cannot interrupt that action");

        // The release lives in the receipt funnel every terminal passes through, keyed by the execution, and nowhere
        // else: a second release site is a lifecycle that can disagree with this one. The funnel moved to the store; the
        // controller keeps one forwarding implementation of the lease it owns.
        MethodBody(store, "internal LocalExecutionReceipt Remember(LocalExecutionReceipt receipt)")
            .Should().Contain("this.ownership.ReleaseModalLease(receipt.ExecutionId);");
        CountReleaseCalls(store).Should().Be(1, "one owner, one release");
        CountReleaseCalls(dispatcher).Should().Be(1, "the controller only forwards ReleaseModalLease to the owner lease it holds");
    }

    private static int CountReleaseCalls(string source)
    {
        int calls = 0;
        foreach (string line in source.Split('\n'))
        {
            if (line.Contains("this.ownership.ReleaseModalLease(", StringComparison.Ordinal)
                || line.Contains("this.ReleaseModalOwner(", StringComparison.Ordinal))
                calls++;
        }

        return calls;
    }

    [Fact]
    public void ArbitrationLetsACommittedArrivalOwnTheTerminal()
    {
        string source = ControllerPartials.Declaring("ArbitrateWorldChangeInterruptions");
        string arbitration = MethodBody(source, "private void ArbitrateWorldChangeInterruptions(");

        // A world-change disposition must not void a travel the engine already warped: the actor left the origin, so the
        // arrival fact wins and the terminal is minted by the ONE funnel that owns warp arrivals.
        arbitration.Should().Contain("this.TravelOriginHasBeenLeft(departedTravel)");
        arbitration.Should().Contain("this.CompleteTravelAfterWarp();",
            "the arrival terminal has one owner; the arbiter may not mint its own version of it");
        int originLeft = arbitration.IndexOf("this.TravelOriginHasBeenLeft(departedTravel)", StringComparison.Ordinal);
        int modalRuling = arbitration.IndexOf("case ActorDispositionKind.Modal when", StringComparison.Ordinal);
        originLeft.Should().BeLessThan(modalRuling,
            "the already-warped check must precede every world-change ruling, including the modal one");
    }

    private static string MethodBody(string source, string signature)
    {
        int start = source.IndexOf(signature, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"method signature must exist: {signature}");
        int bodyStart = source.IndexOf('{', start);
        bodyStart.Should().BeGreaterThan(start, $"method body must exist: {signature}");
        int depth = 0;
        for (int index = bodyStart; index < source.Length; index++)
        {
            if (source[index] == '{')
                depth++;
            else if (source[index] == '}' && --depth == 0)
                return source.Substring(bodyStart, index - bodyStart + 1);
        }

        throw new InvalidOperationException($"method body was not balanced: {signature}");
    }

    /// <summary>
    /// Every <c>StardewBodyController*.cs</c> partial as one text. The controller is split across partials, and a pin
    /// that reads one FILE goes red when a MEMBER moves - which is what happened to the stall evidence (e0d57af69 moved
    /// the endings into the character-detour partial), not a change in what an ending has to say.
    /// </summary>
    private static string BodyControllerSource()
    {
        string folder = Path.GetDirectoryName(RepositorySourcePath(Path.Combine("integrations", "stardew", "StardewBodyController.cs")))!;
        return string.Join(
            "\n",
            Directory.GetFiles(folder, "StardewBodyController*.cs")
                .OrderBy(path => path, StringComparer.Ordinal)
                .Select(File.ReadAllText));
    }

    private static string RepositorySourcePath(string relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++, directory = directory.Parent)
            {
                string candidate = Path.Combine(directory.FullName, relative);
                if (File.Exists(candidate))
                    return candidate;
            }
        }

        throw new FileNotFoundException($"repository path not found: {relative}");
    }
}
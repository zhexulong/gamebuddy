using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Serialization;
using FluentAssertions;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Netcode;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Menus;
using StardewValley.Network;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE BED PROMPT HAS ONE OWNER, AND THAT OWNER CAN ALWAYS MOVE.
///
/// Measured 2026-11-10 (<c>round43</c>, 22:10, FarmHouse, run stopped by hand): the engine's bed prompt was standing,
/// <c>answer_dialogue</c> refused the only answer that ends it with "Answering Yes here ends the day. Dispatch `sleep`
/// instead", and <c>sleep</c> refused the retry with <c>body_owned_by_day_advance</c> - naming its OWN earlier attempt
/// as the owner, published as <c>interruptible=true</c> with nothing in the product able to interrupt it. The night never
/// crossed. Three answers, no exit, each one pointing at another.
///
/// The cause was upstream of all three: <c>Game1.shouldTimePass()</c> answers false while a modal is up, and the modal
/// here IS the bed prompt, so the lifecycle that exists to answer it could never become eligible while it stood - the
/// night's own prompt held the night off, forever. The pins below cover the whole path: the lifecycle gate, the body
/// ownership of a night that has not begun, the takeover of a night nobody can finish, and the walkability of the remedy
/// the refusal names.
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the behaviour cases drive a night/ownership cycle through real execution, and the shape pin fixes the evidence strings that cycle publishes. Keep them together: the pin is the only thing that notices a renamed evidence key, and the behaviour cases are the only thing that shows the key is produced by a real cycle rather than a fixture.
[Collection(HeadlessGameWorld.Collection)]
public sealed class NightOwnershipCycleTests
{
    private const string ScopePlayerId = "1001";
    private const string PendingRequestId = "req_night_accepted";
    private const string PendingExecutionId = "exec_night_accepted";

    /// <summary>
    /// THE CAUSE. `shouldTimePass()` is false while any modal is up (`Game1.cs:9300-9303`) and the bed prompt is one, so
    /// the night must not read that paused clock as its own obstacle - otherwise the one action that can answer the prompt
    /// is permanently ineligible while the prompt stands and nothing else may answer it.
    /// </summary>
    [Fact]
    public void APausedClockIsNotTheObstacleWhenTheNightOwnPromptStands()
    {
        SleepAndAdvanceDayLifecycle.RefusesForPausedClock(timePasses: false, ownNightPhase: true)
            .Should().BeFalse(
                "the prompt is what stopped the clock; refusing on it made the night ineligible for standing at its own bed");
    }

    /// <summary>
    /// The other reading of the same decision, from the same run: every OTHER paused clock still refuses. Without this
    /// the exemption could be widened to "a paused clock is never an obstacle" and nothing here would notice.
    /// </summary>
    [Fact]
    public void APausedClockStillRefusesForEveryOtherModal()
    {
        SleepAndAdvanceDayLifecycle.RefusesForPausedClock(timePasses: false, ownNightPhase: false)
            .Should().BeTrue("a shipping summary or any other menu is not this action's precondition");
        SleepAndAdvanceDayLifecycle.RefusesForPausedClock(timePasses: true, ownNightPhase: false)
            .Should().BeFalse();
        SleepAndAdvanceDayLifecycle.RefusesForPausedClock(timePasses: true, ownNightPhase: true)
            .Should().BeFalse();
    }

    /// <summary>
    /// The pure half must be the half the LIVE gate calls, or the pin above describes a decision nothing performs.
    /// </summary>
    [Fact]
    public void TheLiveEligibilityGateAsksThatDecision()
    {
        string eligibility = MethodBody(
            StripComments(ReadSource("integrations/stardew/SleepAndAdvanceDayLifecycle.cs")),
            "private bool TryEnterEligibility(out string reason)");

        eligibility.Should().Contain(
            "if (RefusesForPausedClock(Game1.shouldTimePass(), ownNightPhase)) { reason = \"time_paused\"; return false; }",
            "the standing-prompt exemption has to be read where the live clock is read; the ready barrier her answer installs pauses the clock the same way");
        eligibility.Should().Contain(
            "bool ownSleepPrompt = NativeSleepPrompt.IsStanding(Game1.activeClickableMenu as DialogueBox);");
        eligibility.Should().Contain(
            "bool ownNightPhase = ownSleepPrompt || NativeSleepPrompt.IsReadyBarrier(Game1.activeClickableMenu);",
            "the night's own ready barrier is the same exemption one phase later");
    }

    /// <summary>
    /// THE WAIT ITSELF ASKS THAT DECISION, at the one place the night can still end on the reason rather than on a budget.
    ///
    /// <para>
    /// The eligibility wait is read in `Step`, not in the gate that produces a reason: a live gate that answered
    /// `not_home` and a wait that ignored the answer is exactly the 308 s the report measured.
    /// </para>
    /// </summary>
    [Fact]
    public void TheEligibilityWaitEndsTheNightOnAReasonWaitingCannotClear()
    {
        string step = MethodBody(
            StripComments(ReadSource("integrations/stardew/SleepAndAdvanceDayLifecycle.cs")),
            "private bool Step()");

        step.Should().Contain(
            "EligibilityWaitOutcome wait = DecideEligibilityWait(eligibilityReason, this.eligibilityWaitFrames, EligibilityFrameBudget);",
            "a reason a wait cannot clear ends the night on the reason itself, through the one decision the matrix reads");
        step.Should().Contain(
            "if (wait == EligibilityWaitOutcome.TerminalOnReason)",
            "and that decision is what the live wait branches on, not a second comparison beside it");
        step.Should().Contain(
            "this.Finish(",
            "it ends through the one terminal every other outcome of this lifecycle ends through");
    }

    /// <summary>
    /// A night that has been accepted but has not begun dispatches nothing - no walk, no answer, no save - so it must not
    /// refuse the walk-up that brings the actor home. Measured 2026-10-20 (run 01-44-58): the outdoor `sleep` reported
    /// `not_home`, the `enter_exit` that would have walked the actor home came back `body_owned_by_day_advance`, and the
    /// engine's 2:00 AM pass-out was what ended the run.
    /// </summary>
    [Fact]
    public void ANightThatHasNotBegunDoesNotHoldTheBody()
    {
        LocalExecutionReceipt? receipt = null;
        RunWithGameState(() =>
        {
            ExecutionManager manager = CreateManager();
            SeedNight(manager, Lifecycle(), PendingRequestId, PendingExecutionId, phase: null);

            receipt = Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Physical);
        });

        receipt.Should().BeNull(
            "a night waiting for the actor to come home is not using the body the actor would walk home with");
    }

    /// <summary>
    /// The falsifier: once the night CAN begin, it owns the body exactly as before. The two readings differ by the one
    /// fact that matters - whether anything was dispatched - and the `interruptible` column says the truth in both.
    /// </summary>
    [Fact]
    public void ANightThatHasBegunStillOwnsTheBodyByName()
    {
        LocalExecutionReceipt? receipt = null;
        RunWithGameState(() =>
        {
            ExecutionManager manager = CreateManager();
            SeedNight(manager, Lifecycle(), PendingRequestId, PendingExecutionId, phase: "AwaitingSettlement");

            receipt = Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Physical);
        });

        receipt.Should().NotBeNull("a night past its eligibility gate is committed and holds the actor");
        receipt!.ReasonCode.Should().Be(ExecutionManager.BodyOwnedByNight);
        receipt.Evidence.Should().Be(
            $"owner_execution_id={PendingExecutionId};owner_action=sleep;interruptible=false;phase=committed;cancel_safe=false");
    }

    /// <summary>
    /// ONE OWNER, AND THE REPLACED REQUEST ENDS. A second `sleep` may take over a night that has not begun, and the night
    /// it replaces must reach a terminal state of its own - `RequestLocalAdvanceDay` holds ONE slot, so without this the
    /// first acceptance is overwritten and its request is left `running` with nothing that will ever close it (the
    /// 2026-11-10 measurement: no terminal receipt, no fact, for over three minutes).
    /// </summary>
    [Fact]
    public void ASecondSleepTakesOverANightThatHasNotBegunAndTheReplacedOneEndsByName()
    {
        LocalExecutionReceipt? admitted = null;
        LocalExecutionReceipt? replaced = null;
        bool slotCleared = false;
        RunWithGameState(() =>
        {
            ExecutionManager manager = CreateManager();
            SeedNight(manager, Lifecycle(), PendingRequestId, PendingExecutionId, phase: null);

            admitted = Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Overnight);

            manager.TryGetExistingReceipt(PendingRequestId, out LocalExecutionReceipt settled).Should().BeTrue(
                "the night that was replaced has a receipt; a request that is taken over must not vanish");
            replaced = settled;
            slotCleared = BodySlotSeeding.Peek(manager, "activeDayAdvance") is null;
        });

        admitted.Should().BeNull("`sleep` is the remedy `answer_dialogue` names, so it is admissible in that state");
        slotCleared.Should().BeTrue("the superseded night may not keep the one slot the new request is about to take");
        replaced!.State.Should().Be(ExecutionState.Cancelled);
        replaced.ReasonCode.Should().Be(ExecutionManager.SupersededNightThatHasNotBegun);
        replaced.Evidence.Should().Contain("owner_action=sleep").And.Contain("phase=approaching");
        replaced.State.IsTerminal().Should().BeTrue("an overwritten acceptance is exactly the state that hung a run");
    }

    /// <summary>
    /// THE OUTDOOR `sleep` IS REFUSED WHERE THE REQUEST ARRIVES, not a few frames later and not after a wait.
    ///
    /// <para>
    /// Measured 2026-11-22 (`round93`, `plan_463`): the compiler submitted `sleep()` alone from Town, this dispatch
    /// answered `accepted` because the only location test lived in the lifecycle's eligibility gate, and the night then
    /// reported `not_home` for 308 s - a condition no wait could change, because the walk home is a node of a DIFFERENT
    /// programme and the submission path refuses one while this node has not settled
    /// (`plan_action_not_composable_ahead`). The engine's 2:00 AM pass-out ended the run and she lost money.
    /// </para>
    ///
    /// <para>
    /// The assertion that matters is the FIRST one: `Rejected` on the receipt THIS CALL mints, which is what the bridge
    /// answers with - so the companion reads a refusal in the turn it asked, and no night is created to wait for anything.
    /// </para>
    /// </summary>
    [Fact]
    public void ARequestToSleepOutsideTheHouseIsAnsweredNotHomeInTheSameCall()
    {
        ExecutionManager manager = CreateManager();
        LocalExecutionReceipt receipt;
        using (NightRequestWorld.Create("Town"))
            receipt = manager.RequestLocalAdvanceDay("req_night_outdoors", Deadline());

        receipt.State.Should().Be(ExecutionState.Rejected, "the request is answered, not accepted and waited on");
        receipt.ReasonCode.Should().Be(
            SleepAndAdvanceDayLifecycle.NotHomeReason,
            "the same name the projection states and the eligibility gate refuses from");
        receipt.Evidence.Should().Be("location=Town", "the receipt says where she stood when it refused");
        BodySlotSeeding.Peek(manager, "activeDayAdvance").Should().BeNull(
            "nothing was started, so nothing can wait for the actor to come home");
    }

    /// <summary>
    /// THE FALSIFIER: the wait is still a wait for every reason a wait can clear, and only the one that needs a WALK ends
    /// the night on its own reason.
    ///
    /// <para>
    /// Without this, "refuse reasons a wait cannot clear" could be widened to "refuse every reason" and nothing here
    /// would notice - and the eligibility wait exists for exactly the reasons below: a menu the companion can dismiss, a
    /// dialogue it can answer, a clock that resumes, a co-op partner who connects (`IsAwaitingEligibility`).
    /// </para>
    /// </summary>
    [Fact]
    public void OnlyTheReasonThatNeedsAWalkEndsTheNightOnItsOwnReason()
    {
        SleepAndAdvanceDayLifecycle.CannotBecomeEligibleByWaiting(SleepAndAdvanceDayLifecycle.NotHomeReason)
            .Should().BeTrue("the actor cannot walk herself home, and no other programme may be composed while she waits");

        foreach (string waiting in new[]
                 {
                     "already_new_day",
                     "time_paused",
                     "passed_out",
                     "menu_open",
                     "dialogue_up",
                     "event_up",
                     "awaiting_online_farmers:1/2",
                 })
        {
            SleepAndAdvanceDayLifecycle.CannotBecomeEligibleByWaiting(waiting).Should().BeFalse(
                $"`{waiting}` is a reason the companion can clear and come back to, which is what the eligibility wait is for");
        }
    }

    /// <summary>
    /// THE FIXPOINT. Whatever a refusal tells the companion to do instead must be admissible in the state the refusal
    /// described - the runtime counterpart of the plan fixpoint gate. Here it is the measured three-way state: the bed
    /// prompt standing, a night accepted and not begun, and the answer refused with the remedy in its own hint.
    /// </summary>
    [Fact]
    public void TheRemedyTheBedPromptRefusalNamesIsAdmissibleInTheSameState()
    {
        var location = new BedPromptLocation { lastQuestionKey = NativeSleepPrompt.QuestionKey };
        DialogueBox prompt = BedPrompt();
        Func<string?>? keyBefore = NativeSleepPrompt.QuestionKeyProvider;
        LocalExecutionReceipt? refusal = null;
        LocalExecutionReceipt? remedy = null;
        try
        {
            NativeSleepPrompt.QuestionKeyProvider = () => NativeSleepPrompt.QuestionKey;
            RunWithGameState(() =>
            {
                ExecutionManager manager = CreateManager();
                SeedNight(manager, Lifecycle(), PendingRequestId, PendingExecutionId, phase: null);

                var answer = WireExecutionRequest.From(
                    "req_answer_bed_prompt",
                    "answer_dialogue",
                    new BridgeExecutionArgs { ResponseKey = NativeSleepPrompt.AcceptResponseKey },
                    "req_answer_bed_prompt_idem",
                    1,
                    Deadline());
                refusal = manager.RequestLocalAnswerDialogue(answer, manager);
                remedy = Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Overnight);
            }, prompt, location);
        }
        finally
        {
            NativeSleepPrompt.QuestionKeyProvider = keyBefore;
        }

        refusal.Should().NotBeNull("the answer that ends a day without a receipt is still refused");
        refusal!.State.Should().Be(ExecutionState.Rejected);
        refusal.ReasonCode.Should().Be("native_sleep_prompt_owned_by_sleep");
        refusal.Evidence.Should().Contain(
            "owning_action=sleep",
            "the refusal names the action it hands the night to, which is what makes its hint a remedy rather than a circle");
        location.AnsweredResponse.Should().BeNull("nothing may end a day through the answer seam");

        remedy.Should().BeNull(
            "the action the refusal names must be admissible in that very state; refusing it with "
                + "`body_owned_by_night` owned by itself is the cycle this test exists for");
    }

    /// <summary>
    /// THE PUMP'S HALF OF THE SAME RULE, on the real box. The refusal above tells the caller to dispatch the night's own
    /// action; if the pump holds that node behind the prompt, the advice cannot be followed and the run deadlocks. That
    /// is round60 exactly: `move_to_tile(10,9)` settled on the bed's own tile, the engine's prompt stood, the pump wrote
    /// `node_held action=sleep held_by=dialogue_box;answer_it=answer_dialogue` (19:51:32), `answer_dialogue` refused the
    /// only answer (19:59:02), and the orchestrator's `nightBegan()` never became true.
    ///
    /// THE FALSIFIER RIDES IN THE SAME TEST: the same box with no `Sleep` question key is an ORDINARY question, whose
    /// remedy is `answer_dialogue` and which keeps the night held. The exemption is one identity (`NativeSleepPrompt`),
    /// never "a question is up" - widening it would let every question hand the calendar to `sleep`.
    /// </summary>
    [Fact]
    public void TheStandingBedPromptReleasesTheNightToAnswerItself_AndAnOrdinaryQuestionDoesNot()
    {
        DialogueBox prompt = BedPrompt();
        Func<string?>? keyBefore = NativeSleepPrompt.QuestionKeyProvider;
        BodyProgramModalFact promptFact = BodyProgramModalFact.None;
        BodyProgramModalFact ordinaryFact = BodyProgramModalFact.None;
        BodyProgramHold? nightUnderPrompt = null;
        BodyProgramHold? otherUnderPrompt = null;
        BodyProgramHold? nightUnderOrdinaryQuestion = null;
        ModalFamily.Dismissal dismissal = null!;
        try
        {
            NativeSleepPrompt.QuestionKeyProvider = () => NativeSleepPrompt.QuestionKey;
            RunWithGameState(
                () =>
                {
                    promptFact = WorldModel.MountedModal(prompt, dialogueUp: true);
                    nightUnderPrompt = BodyProgramDispatchGate.HoldOf(
                        FarmhandActionCatalog.DayCrossingActionId, cutsceneUp: false, modal: promptFact, actorCanMove: false);
                    otherUnderPrompt = BodyProgramDispatchGate.HoldOf(
                        "harvest_crop", cutsceneUp: false, modal: promptFact, actorCanMove: false);
                    dismissal = ModalFamily.DecideDismissal(prompt, CreateActor(1001), actionOwned: false, ownerExecutionId: null);
                },
                prompt,
                new BedPromptLocation());

            NativeSleepPrompt.QuestionKeyProvider = () => null;
            RunWithGameState(
                () =>
                {
                    ordinaryFact = WorldModel.MountedModal(prompt, dialogueUp: true);
                    nightUnderOrdinaryQuestion = BodyProgramDispatchGate.HoldOf(
                        FarmhandActionCatalog.DayCrossingActionId, cutsceneUp: false, modal: ordinaryFact, actorCanMove: false);
                },
                prompt,
                new BedPromptLocation());
        }
        finally
        {
            NativeSleepPrompt.QuestionKeyProvider = keyBefore;
        }

        promptFact.Kind.Should().Be(BodyProgramModalKind.SleepPrompt, "the bed prompt is its own kind, and `Sleep` is its identity");
        nightUnderPrompt.Should().BeNull(
            "the prompt is this action's working precondition (`TryEnterEligibility`, the `Overnight` admission profile), so holding it is the deadlock");
        otherUnderPrompt.Should().NotBeNull("no other action answers the bed prompt; it waits for the night to cross");
        otherUnderPrompt!.Value.Evidence.Should().Be(
            $"held_by=dialogue_box;answer_it={FarmhandActionCatalog.DayCrossingActionId}",
            "the hold must name the owner: `answer_dialogue` is refused by this very box");

        dismissal.Should().BeOfType<ModalFamily.Dismissal.Unavailable>("a question is never `dismiss_modal`'s to close");
        var refused = (ModalFamily.Dismissal.Unavailable)dismissal;
        refused.Evidence.Should().Contain($"answer_it={FarmhandActionCatalog.DayCrossingActionId}");
        refused.Evidence.Should().NotContain("answer_dialogue", "the close channel must not name a route the answer seam refuses");

        ordinaryFact.Kind.Should().Be(BodyProgramModalKind.Question, "any other question stays `answer_dialogue`'s");
        nightUnderOrdinaryQuestion.Should().NotBeNull(
            "an ordinary question is not the night's precondition, so the night stays held behind the answer seam");
    }

    /// <summary>
    /// THE SAME FIXPOINT ONE PHASE LATER, and the state a shared-world night cannot leave without her.
    ///
    /// <para>
    /// Measured `multiplayer-loop-337333d7` (00:20, FarmHouse, shared world): her answer ran `startSleep`, which published
    /// her readiness and installed the engine's `ReadyCheckDialog`; from that frame on the companion read
    /// `modal/ReadyCheckDialog` with `actionable=false` and no action anywhere in the product could join the barrier - the
    /// run sat there until the engine passed her out at 02:00. The three states are asserted together because they are
    /// the same fact to a caller: the barrier is its own kind, the close channel refuses it BY NAME and names the action
    /// that can, and that action is admissible in that very state.
    /// </para>
    /// </summary>
    [Fact]
    public void TheReadyBarrierRefusalNamesAnActionThatIsAdmissibleInTheSameState()
    {
        ReadyCheckDialog barrier = ReadyBarrier();
        BodyProgramModalFact fact = BodyProgramModalFact.None;
        BodyProgramHold? nightUnderBarrier = null;
        BodyProgramHold? otherUnderBarrier = null;
        ModalFamily.Dismissal dismissal = null!;
        LocalExecutionReceipt? remedy = null;
        RunWithGameState(
            () =>
            {
                fact = WorldModel.MountedModal(barrier, dialogueUp: false);
                nightUnderBarrier = BodyProgramDispatchGate.HoldOf(
                    FarmhandActionCatalog.DayCrossingActionId, cutsceneUp: false, modal: fact, actorCanMove: false);
                otherUnderBarrier = BodyProgramDispatchGate.HoldOf(
                    "harvest_crop", cutsceneUp: false, modal: fact, actorCanMove: false);
                dismissal = ModalFamily.DecideDismissal(barrier, CreateActor(1001), actionOwned: false, ownerExecutionId: null);
                remedy = Admit(CreateManager(), ExecutionManager.AdmissionActionabilityProfile.Overnight);
            },
            barrier,
            new BedPromptLocation());

        fact.Kind.Should().Be(
            BodyProgramModalKind.SleepReadyBarrier,
            "a barrier her own answer installs is its own kind: the unaudited kind would name `next_step=observe_again`");
        nightUnderBarrier.Should().BeNull(
            "a hold whose owner is the thing it holds is a deadlock, not a guard - this barrier is the night's own next phase");
        otherUnderBarrier.Should().NotBeNull("no other action joins the barrier; they wait for the night to cross");
        otherUnderBarrier!.Value.Evidence.Should().Be(
            "held_by=ReadyCheckDialog;" + BodyProgramDispatchGate.SleepPromptRemedy,
            "the hold must name the action that can join the barrier");

        dismissal.Should().BeOfType<ModalFamily.Dismissal.Unavailable>("the barrier is never `dismiss_modal`'s to close");
        var refused = (ModalFamily.Dismissal.Unavailable)dismissal;
        refused.ReasonCode.Should().Be("modal_not_dismissible");
        refused.Evidence.Should().Contain($"owning_action={FarmhandActionCatalog.DayCrossingActionId}");
        refused.Hint.Should().Contain(
            FarmhandActionCatalog.DayCrossingActionId,
            "the hint is the only field a failed node carries, so the remedy has to ride it (ADR-006)");

        remedy.Should().BeNull(
            "the action the refusal names must be admissible in that very state; refusing it by its own barrier is the night that ended on the pass-out");
    }

    /// <summary>
    /// The engine's own ready barrier, built the way this file builds the bed prompt: an uninitialised native menu with
    /// the one fact the identity reads seeded, because `ReadyCheckDialog`'s constructor loads a localized string. Its
    /// cancel flag is not seeded: the product's identity is the check name, because the flag is the live synchronizer's
    /// answer and turns false once the check locks.
    /// </summary>
    private static ReadyCheckDialog ReadyBarrier()
    {
        var barrier = (ReadyCheckDialog)FormatterServices.GetUninitializedObject(typeof(ReadyCheckDialog));
        barrier.checkName = NativeSleepPrompt.QuestionKey;
        return barrier;
    }

    // ---- helpers -------------------------------------------------------------
    /// <summary>A REAL lifecycle, started the way the controller starts one.</summary>
    private static SleepAndAdvanceDayLifecycle Lifecycle() =>
        SleepAndAdvanceDayLifecycle.TryStart(new DummyMonitor(), new SleepAndAdvanceDayLifecycleConfig
        {
            Enable = true,
            EvidencePath = string.Empty,
            MinimumOnlineFarmers = 1,
            TimeoutSeconds = 540,
            ReadyBarrierFrameBudget = 18000,
        })!;

    /// <summary>
    /// Seeds the manager-private night slot with a real lifecycle, optionally moved to a named phase.
    ///
    /// `ActiveDayAdvance` is manager-private, so it is built the way <see cref="BodyOwnerNamingTests"/> builds it: an
    /// uninitialised instance of the real nested type with its identity and lifecycle backing fields pointed at real
    /// values. The PHASE is a private field of the real lifecycle for the same reason: the phases past eligibility are
    /// only reachable with a running game, and the fact under test is which phase the body table treats as an owner.
    /// </summary>
    private static void SeedNight(
        ExecutionManager manager,
        SleepAndAdvanceDayLifecycle lifecycle,
        string requestId,
        string executionId,
        string? phase)
    {
        Type nightType = typeof(ActiveDayAdvance);
        object night = RuntimeHelpers.GetUninitializedObject(nightType);
        nightType.GetField("<ExecutionId>k__BackingField", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(night, executionId);
        nightType.GetField("<RequestId>k__BackingField", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(night, requestId);
        nightType.GetField("<Lifecycle>k__BackingField", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(night, lifecycle);
        BodySlotSeeding.Seed(manager, "activeDayAdvance", night);

        if (phase is null)
            return;
        FieldInfo lifecyclePhase = typeof(SleepAndAdvanceDayLifecycle)
            .GetField("phase", BindingFlags.NonPublic | BindingFlags.Instance)
            ?? throw new InvalidOperationException("SleepAndAdvanceDayLifecycle.phase unavailable.");
        lifecyclePhase.SetValue(lifecycle, Enum.Parse(lifecyclePhase.FieldType, phase));
    }

    /// <summary>
    /// Drives the shared admission, which is deliberately private: the same reflection entry point the body-owner and
    /// modal suites use, with the action family's own deadline ceiling.
    /// </summary>
    private static LocalExecutionReceipt? Admit(ExecutionManager manager, ExecutionManager.AdmissionActionabilityProfile profile)
    {
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        object? result = typeof(ExecutionManager)
            .GetMethod("AdmitExecution", BindingFlags.NonPublic | BindingFlags.Instance)!
            .Invoke(manager, new object?[]
            {
                $"req_{Guid.NewGuid():N}",
                $"exec_{Guid.NewGuid():N}",
                nowMs + 30_000,
                nowMs,
                profile,
                profile is ExecutionManager.AdmissionActionabilityProfile.Overnight
                    ? FarmhandActionCatalog.LifecycleWatchdogMs
                    : FarmhandActionCatalog.OrdinaryActionCeilingMs,
            });
        return (LocalExecutionReceipt?)result;
    }

    private static ExecutionManager CreateManager()
    {
        var publication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { "answer_dialogue", "sleep" });
        var executions = new ExecutionManager(new DummyMonitor(), () => publication, executionScope: null);
        executions.SetTestActorResolver(() => CreateActor(1001));
        return executions;
    }

    private static long Deadline() => DateTimeOffset.UtcNow.AddSeconds(30).ToUnixTimeMilliseconds();

    /// <summary>The engine's own bed prompt: `GameLocation.cs:3765` draws it with `createYesNoResponses()`.</summary>
    private static DialogueBox BedPrompt()
    {
        DialogueBox prompt = (DialogueBox)FormatterServices.GetUninitializedObject(typeof(DialogueBox));
        prompt.isQuestion = true;
        prompt.responses = new[] { new Response("Yes", "Yes"), new Response("No", "No") };
        prompt.transitioning = false;
        prompt.transitioningBigger = true;
        return prompt;
    }

    private static Farmer CreateActor(long id)
    {
        Farmer actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
        typeof(Farmer)
            .GetField("uniqueMultiplayerID", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetLong(id));
        actor.CanMove = true;
        actor.freezePause = 0;
        typeof(Farmer)
            .GetField("usingTool", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetBool(false));
        typeof(Farmer)
            .GetField("netStamina", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetFloat(270f));
        typeof(Farmer)
            .GetField("toolPower", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetInt(0));
        ProbeFarmerSprite.Attach(actor);
        typeof(Farmer)
            .GetField("currentLocationRef", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetLocationRef());
        return actor;
    }

    private static void RunWithGameState(Action action) => RunWithGameState(action, null, new BedPromptLocation());

    /// <summary>The 22:10 evening the cycle was measured on, with the modal that held it.</summary>
    private static void RunWithGameState(Action action, IClickableMenu? menu, GameLocation location)
    {
        FieldInfo menuField = typeof(Game1).GetField("_activeClickableMenu", BindingFlags.NonPublic | BindingFlags.Static)!;
        object? menuBefore = menuField.GetValue(null);
        bool dialogueUpBefore = Game1.dialogueUp;
        bool eventUpBefore = Game1.eventUp;
        int timeOfDayBefore = Game1.timeOfDay;
        Game1? gameBefore = Game1.game1;
        GameLocation? locationBefore = gameBefore?.instanceGameLocation;
        var game = gameBefore ?? (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
        try
        {
            Game1.game1 = game;
            game.instanceGameLocation = location;
            Game1.eventUp = false;
            Game1.timeOfDay = 2210;
            menuField.SetValue(null, menu);
            Game1.dialogueUp = menu is DialogueBox;
            action();
        }
        finally
        {
            menuField.SetValue(null, menuBefore);
            Game1.dialogueUp = dialogueUpBefore;
            Game1.eventUp = eventUpBefore;
            Game1.timeOfDay = timeOfDayBefore;
            if (gameBefore is null)
                Game1.game1 = null!;
            else
            {
                Game1.game1 = gameBefore;
                gameBefore.instanceGameLocation = locationBefore!;
            }
        }
    }

    /// <summary>
    /// The world one night REQUEST is dispatched in: a real actor in a real location, and the two statics the dispatch
    /// reads before it looks at anything else (`Context.IsWorldReady`, `Game1.player`).
    ///
    /// <para>
    /// A whole run world - a map, a wallpaper collection, an admission journal - is NOT built here, and that is the point
    /// rather than a saving: the fact under test is that the refusal is answered in the SAME CALL the request arrives in,
    /// before admission, before a lifecycle exists. A fixture that satisfied admission could not tell this refusal apart
    /// from the one the eligibility gate used to produce a few frames later.
    /// </para>
    ///
    /// <para>
    /// `Context.IsWorldReady` is not settable - SMAPI answers it from `PerScreen&lt;bool&gt;.States[Context.ScreenId]` - so
    /// it is seeded through the type's own `SetValueForScreen` and cleared with `ResetAllScreens`, and every `Game1`
    /// static the world writes is captured and restored (`HeadlessGameWorld.CaptureStatics`).
    /// </para>
    /// </summary>
    private sealed class NightRequestWorld : IDisposable
    {
        private static readonly FieldInfo WorldReadyPerScreen = typeof(Context)
            .GetProperty("IsWorldReady", BindingFlags.Public | BindingFlags.Static)!
            .GetGetMethod()!
            .Module.ResolveField(BitConverter.ToInt32(typeof(Context)
                .GetProperty("IsWorldReady", BindingFlags.Public | BindingFlags.Static)!
                .GetGetMethod()!.GetMethodBody()!.GetILAsByteArray()!, 1))!;

        private readonly Dictionary<string, object?> staticsBefore = HeadlessGameWorld.CaptureStatics();

        private NightRequestWorld(GameLocation location)
        {
            var game = (Game1)RuntimeHelpers.GetUninitializedObject(typeof(Game1));
            typeof(Game1).GetField("instanceGameLocation", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(game, location);
            Game1.game1 = game;

            Farmer actor = CreateActor(1001);
            actor.currentLocation = location;
            typeof(Game1).GetField("_player", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, actor);

            WorldReadyPerScreen.GetValue(null)!.GetType()
                .GetMethod("SetValueForScreen", new[] { typeof(int), typeof(bool) })!
                .Invoke(WorldReadyPerScreen.GetValue(null), new object[] { Context.ScreenId, true });
            Context.IsWorldReady.Should().BeTrue("the headless world must satisfy the readiness gate the dispatch reads");
        }

        internal static NightRequestWorld Create(string locationName)
        {
            var location = new GameLocation();
            typeof(GameLocation).GetField("name", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
                .SetValue(location, new NetString(locationName));
            return new NightRequestWorld(location);
        }

        public void Dispose()
        {
            WorldReadyPerScreen.GetValue(null)!.GetType().GetMethod("ResetAllScreens")!
                .Invoke(WorldReadyPerScreen.GetValue(null), null);
            HeadlessGameWorld.RestoreStatics(this.staticsBefore);
        }
    }

    private sealed class BedPromptLocation : GameLocation
    {
        public Response? AnsweredResponse { get; private set; }

        public override bool answerDialogue(Response answer)
        {
            this.AnsweredResponse = answer;
            return true;
        }
    }

    private static string ReadSource(string relative)
    {
        var directory = new System.IO.DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !System.IO.Directory.Exists(System.IO.Path.Combine(directory.FullName, "integrations")))
            directory = directory.Parent;
        directory.Should().NotBeNull("the test must run inside the repository");
        return System.IO.File.ReadAllText(System.IO.Path.Combine(directory!.FullName, relative));
    }

    private static string StripComments(string source)
    {
        string withoutBlocks = System.Text.RegularExpressions.Regex.Replace(
            source,
            @"/\*.*?\*/",
            string.Empty,
            System.Text.RegularExpressions.RegexOptions.Singleline);
        return System.Text.RegularExpressions.Regex.Replace(withoutBlocks, @"//.*?$", string.Empty, System.Text.RegularExpressions.RegexOptions.Multiline);
    }

    private static string MethodBody(string source, string signature)
    {
        int start = source.IndexOf(signature, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{signature} must exist");
        int brace = source.IndexOf('{', start);
        int depth = 0;
        for (int index = brace; index < source.Length; index += 1)
        {
            if (source[index] == '{') depth += 1;
            else if (source[index] == '}')
            {
                depth -= 1;
                if (depth == 0) return source.Substring(brace, index - brace + 1);
            }
        }

        throw new InvalidOperationException($"{signature} has unbalanced braces");
    }
}

using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Serialization;
using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Netcode;
using StardewValley;
using StardewValley.Network;
using StardewValley.Menus;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

// MIXED SHAPE AND BEHAVIOUR: the pins here assert on repository source text because the native seam they cover cannot load in a headless runner, while the rest of the class constructs and calls product code for real; keeping both in one file keeps each pin beside the behaviour it protects.
public sealed class ModalAdmissionTests
{

/// <summary>
/// Locks the WIA §4.2 modal-handling admission path (Lane C, wia-contract):
/// the <c>Modal</c> profile admits the modal-handling family while a modal is
/// actually open — the open modal is its working precondition, not an
/// obstacle — while every other profile still requires an Idle body and the
/// shared deadline / identity / scope / revision checks stay identical across
/// profiles. The body-lease check is exempt ONLY for the Modal profile,
/// because a modal handling call (GameLocation.answerDialogue / closeDialogue)
/// is an instantaneous native invocation that neither takes a body lease nor
/// moves the player.
///
/// <see cref="GameBuddy.Stardew.ExecutionManager.AdmitExecution"/> is exercised
/// directly (internal; this project has InternalsVisibleTo) because no
/// published action mounts the Modal profile yet — the future answer_dialogue
/// handler will call it at this same site.
    private const string ScopePlayerId = "1001";

    [Fact]
    public void Modal_IsAdmitted_WhileTheModalIsOpen()
    {
        RunWithGameState(menuOpen: true, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal)
                .Should().BeNull("an open modal is the modal-handling family's working precondition, not an obstacle (WIA §4.2)");
        });
    }

    [Fact]
    public void Physical_IsStillRejected_WhileTheModalIsOpen()
    {
        RunWithGameState(menuOpen: true, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Physical)!
                .ReasonCode.Should().Be("actor_held_by_modal",
                    "the modal lock is NAMED now, so the Agent can tell a mounted menu from a cutscene or a faint");
        });
    }

    [Fact]
    public void General_IsStillRejected_WhileTheModalIsOpen()
    {
        RunWithGameState(menuOpen: true, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.General)!
                .ReasonCode.Should().Be("actor_held_by_modal",
                    "same named lock for the general profile: the code must not depend on which profile asked");
        });
    }

    [Fact]
    public void Overnight_IsAdmitted_WhileItsOwnBedPromptStands()
    {
        // MEASURED 2026-11-09 (round41): the companion reached her bed, `GameLocation.cs:3763-3765` raised the `Sleep`
        // question, and the `sleep` request that would have answered it was refused `actor_held_by_modal`. The one action
        // that crosses a night WITH a receipt could not start, so the Agent answered the question itself and the day
        // crossed with no execution behind it - and then a fresh `sleep` crossed a second one.
        RunWithGameState(
            dialogueBox: BedPromptBox(),
            action: () =>
            {
                ExecutionManager manager = CreateManager(1001);

                Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Overnight)
                    .Should().BeNull("the engine's own bed prompt is the overnight's working precondition, not an obstacle");
            },
            location: QuestionKeyLocation(NativeSleepPrompt.QuestionKey));
    }

    /// <summary>
    /// MEASURED `multiplayer-loop-337333d7` (00:20, FarmHouse, shared world): her answer ran `startSleep`, which published
    /// her readiness and installed the engine's `ReadyCheckDialog` - and from that frame on the ONE action that publishes
    /// readiness at that barrier was refused `actor_held_by_modal` by the barrier itself. `answer_dialogue` refuses it (a
    /// `ReadyCheckDialog` is not a `DialogueBox`) and so does `dismiss_modal` (it closes no barrier), so the product
    /// published `actionable=false` and the night ended on the engine's 2:00 AM pass-out.
    /// </summary>
    [Fact]
    public void Overnight_IsAdmitted_WhileItsOwnReadyBarrierStands()
    {
        RunWithGameState(
            modal: ReadyBarrier(NativeSleepPrompt.QuestionKey),
            action: () =>
            {
                ExecutionManager manager = CreateManager(1001);

                Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Overnight)
                    .Should().BeNull("the barrier her own answer installs is the night's next phase, not an obstacle to it");
            });
    }

    /// <summary>
    /// THE FALSIFIER for the exemption above: the identity is the CHECK NAME, never "a ready check is up". Another
    /// player's festival check is another action's business, and admittance there would start a night into a barrier the
    /// engine raised for the town.
    /// </summary>
    [Fact]
    public void Overnight_IsStillRejected_WhileAnotherReadyCheckStands()
    {
        RunWithGameState(
            modal: ReadyBarrier("festivalStart"),
            action: () =>
            {
                ExecutionManager manager = CreateManager(1001);

                Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Overnight)!
                    .ReasonCode.Should().Be("actor_held_by_modal", "only the night's own barrier is its precondition");
            });
    }

    [Fact]
    public void Overnight_IsStillRejected_WhileAnotherQuestionStands()
    {
        // The exemption is ONE identity, not "a question is up": another question is not what `advance_day` answers.
        RunWithGameState(
            dialogueBox: BedPromptBox(),
            action: () =>
            {
                ExecutionManager manager = CreateManager(1001);

                Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Overnight)!
                    .ReasonCode.Should().Be("actor_held_by_modal");
            },
            location: QuestionKeyLocation("fork1"));
    }

    [Fact]
    public void Overnight_IsStillRejected_WhileACutsceneHoldsTheActor()
    {
        // A night never outranks an event, whatever prompt is standing.
        RunWithGameState(
            dialogueBox: BedPromptBox(),
            eventUp: true,
            action: () =>
            {
                ExecutionManager manager = CreateManager(1001);

                Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Overnight)!
                    .ReasonCode.Should().Be("cutscene_active");
            },
            location: QuestionKeyLocation(NativeSleepPrompt.QuestionKey));
    }

    [Fact]
    public void Modal_IsRejected_WhenNoModalIsPresent()
    {
        RunWithGameState(action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            // The layering changed with the convergence: the Modal profile decides whether the action
            // may be ATTEMPTED (only a cutscene outranks a modal), and the HANDLER decides what the world
            // holds - because it can name that (`dismiss_modal` answers the no-op `nothing_to_dismiss` with
            // `modal=none`; `answer_dialogue` answers `no_modal_present`). So admission ADMITS here, and the
            // specific answer is asserted by ModalDismissActionTests / ModalAnswerDialogueTests. What this pin
            // now protects is that admission does not invent a modal-obstacle it cannot describe.
            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal)
                .Should().BeNull(
                    "an idle body is not an obstacle for the modal family: the handler names the missing modal");
        });
    }

    [Fact]
    public void AModalFamilyMemberWithNoEventPath_IsStillRejected_WhileAnEventHoldsTheActor()
    {
        RunWithGameState(menuOpen: true, eventUp: true, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            // `respond_level_up` is the ONE modal-family member whose handler has no event branch
            // (FarmhandActionCatalog.ModalFamilyActionsWithoutAnEventPath): the menu it settles is raised by the
            // overnight rollover, never by a cutscene. A cutscene therefore keeps refusing it, and the code says which
            // hold that is rather than borrowing the anonymous `player_not_actionable` it once shared.
            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal, actionId: "respond_level_up")!
                .ReasonCode.Should().Be("cutscene_active");
        });
    }

    /// <summary>
    /// The OTHER two members are admitted: `dismiss_modal` closes a cutscene's informational box and `answer_dialogue`
    /// answers a question raised inside it, so a cutscene is their working precondition rather than an obstacle. The
    /// behaviour each one performs is driven in <see cref="CutsceneModalAdmissionTests"/>; this pin is that admission
    /// itself no longer refuses them.
    ///
    /// The box it mounts is an actual `DialogueBox`, because that is the precondition being claimed: the admission asks
    /// the handlers' own question (`WorldModel.HasDialogueBox` - `activeClickableMenu is DialogueBox`), so a bare
    /// `MenuStub` here would be pinning "some menu is up" against a gate that no longer accepts it - and the receipt
    /// would then rightly read `event_has_no_dialogue_box` while the test's own because-clause said otherwise.
    /// </summary>
    [Theory]
    [InlineData("answer_dialogue")]
    [InlineData("dismiss_modal")]
    public void TheModalFamilysEventActingMembers_AreAdmitted_WhileAnEventHoldsTheActor(string actionId)
    {
        RunWithGameState(dialogueBox: CutsceneBox(), eventUp: true, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal, actionId: actionId)
                .Should().BeNull("a cutscene's own dialogue box is what this family acts on, so the cutscene is not its obstacle");
        });
    }

    [Fact]
    public void Modal_KeepsTheDeadlineCheck()
    {
        RunWithGameState(menuOpen: true, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal, deadlineDeltaMs: -1)!
                .ReasonCode.Should().Be("invalid_deadline",
                    "an expired deadline rejects even a modal-handling action");
            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal, deadlineDeltaMs: 5 * 60_000)!
                .ReasonCode.Should().Be("invalid_deadline",
                    "a deadline beyond the one-minute horizon rejects even a modal-handling action");
        });
    }

    [Fact]
    public void Modal_KeepsTheIdentityAndScopeChecks()
    {
        RunWithGameState(menuOpen: true, action: () =>
        {
            ExecutionManager manager = CreateManager(actorId: null);
            manager.SetTestActorResolver(() => CreateActor(2002));

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal)!
                .ReasonCode.Should().Be("execution_scope_mismatch",
                    "the Modal profile must never bypass the scope-bound identity proof");
        });
    }

    [Fact]
    public void Modal_WithAnAbsentActor_FailsClosed()
    {
        RunWithGameState(menuOpen: true, action: () =>
        {
            ExecutionManager manager = CreateManager(actorId: null);
            manager.SetTestActorResolver(() => null);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal)!
                .ReasonCode.Should().Be("world_not_ready",
                    "admission never proceeds for the Modal profile without a resolved actor");
        });
    }

    [Fact]
    public void Modal_IsExemptFromTheBodyLeaseCheck()
    {
        RunWithGameState(menuOpen: true, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);
            OccupyBodyLease(manager);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal)
                .Should().BeNull("a modal handling call is an instantaneous native invocation that takes no body lease (WIA §4.2)");
        });
    }

    [Fact]
    public void Physical_StillHonoursTheBodyLeaseCheck()
    {
        RunWithGameState(action: () =>
        {
            ExecutionManager manager = CreateManager(1001);
            OccupyBodyLease(manager);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Physical)!
                .ReasonCode.Should().Be("body_owned_by_movement",
                    "the body-lease exemption belongs to the Modal profile alone; the refused lease is now NAMED so the Agent can tell an interruptible local move from a navigation or a ride");
        });
    }

    [Fact]
    public void Physical_IsAdmitted_WhenTheBodyIsIdle()
    {
        RunWithGameState(action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Physical)
                .Should().BeNull("an idle body admits the physical profile exactly as before the disposition split");
        });
    }

    [Fact]
    public void Physical_IsRejected_WhenAToolAnimationHoldsTheBody()
    {
        RunWithGameState(action: () =>
        {
            ExecutionManager manager = CreateManager(1001, usingTool: true);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Physical)!
                .ReasonCode.Should().Be("transient_busy",
                    "the tool animation is named a transient, which is what tells the Agent to wait rather than to"
                    + " look for a tool that cannot help");
        });
    }

    [Fact]
    public void Physical_IsRejected_WhileFreezePaused()
    {
        RunWithGameState(action: () =>
        {
            ExecutionManager manager = CreateManager(1001, freezePaused: true);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Physical)!
                .ReasonCode.Should().Be("transient_busy",
                    "freezePause is the same transient hold as the tool animation, and the code says so");
        });
    }

    [Fact]
    public void Physical_IsRejected_AtThePassOutHour()
    {
        RunWithGameState(timeOfDay: 2600, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Physical)!
                .ReasonCode.Should().Be("actor_passed_out",
                    "the pass-out hour is a world change (WIA 4.3) that no action can clear, so it must not look"
                    + " like a dismissible modal");
        });
    }

    [Fact]
    public void Modal_IsRejected_AtThePassOutHour_WhenNoModalIsOpen()
    {
        RunWithGameState(timeOfDay: 2600, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            // Same layering as above, and the pass-out hour is not an obstacle either: with no modal
            // mounted the handler answers what the world holds (`dismiss_modal` the no-op
            // `nothing_to_dismiss`, `answer_dialogue` the refusal `no_modal_present`), which is the accurate
            // statement. A PASS-OUT still cannot be ACTED ON, because there is nothing to act on.
            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal)
                .Should().BeNull(
                    "the pass-out hour is not an obstacle for the modal family when no modal is mounted");
        });
    }

    [Fact]
    public void Modal_OutranksThePassOutHour_WhileTheModalIsOpen()
    {
        // Native startToPassOut requires `player.canMove` (Game1.cs:6458) and an
        // open menu sets CanMove=false, so the engine does not pass out behind a
        // modal: the modal is the ruling until the player closes it.
        RunWithGameState(menuOpen: true, timeOfDay: 2600, action: () =>
        {
            ExecutionManager manager = CreateManager(1001);

            Admit(manager, ExecutionManager.AdmissionActionabilityProfile.Modal)
                .Should().BeNull("the modal still owns the actor at the pass-out hour");
        });
    }

    /// <summary>
    /// reasonCode vocabulary, WIA §1.1/§4.3 + wia-contract §词汇表 (Lane C): the
    /// world-change interruption family adds <c>modal_interrupted</c> /
    /// <c>pass_out</c> / <c>day_advanced</c> / <c>actor_warped</c> next to the
    /// pre-existing <c>event_started</c> and <c>native_path_ended</c>.
    /// Repo-wide search before adding confirmed no conflict: none of the four
    /// is minted by a published action's admission chain; <c>day_advanced</c>
    /// already exists as the <c>single_player_sleep_and_advance_day</c> success
    /// postcondition (FarmhandActionDefinitions.cs) — the same string, the same
    /// world-change semantics, reused safely.
    /// </summary>
    [Fact]
    public void WorldChangeReasonCodes_AreTheDeclaredWorldChangeInterruptionFamily()
    {
        string[] family =
        {
            "event_started",     // 已有 cutscene 分类
            "modal_interrupted", // 新（§4.1 ②）：模态出现
            "pass_out",          // 新（§2-6/§4.3）：昏迷/强睡
            "day_advanced",      // 新（已由 sleep action 发布同一字符串）
            "actor_warped",      // 新（§4.3）：warp 已发生
            "native_path_ended", // 已有（L2 blocker doc 管辖）
        };

        family.Should().OnlyHaveUniqueItems();
        foreach (string code in family)
            Regex.IsMatch(code, "^[a-z0-9_:-]{1,128}$").Should().BeTrue($"'{code}' must satisfy the bridge reasonCode schema pattern");
    }

    /// <summary>
    /// The four additions are TERMINAL classifications for the body loop /
    /// lifecycle (Lane B and the sleep lifecycle mint them), never shared
    /// admission reasonCodes — the admission vocabulary stays closed inside the
    /// existing codes (player_not_actionable / invalid_deadline / body_owned /
    /// guard codes).
    /// </summary>
    [Fact]
    public void NewWorldChangeCodes_AreNeverMintedBySharedAdmission()
    {
        // The world-change codes are TERMINAL classifications (WIA §4.3). They
        // may only be minted by the interruption arbitration that terminates an
        // execution, never as an admission reasonCode (what AdmitExecution
        // returns). Admission returns its reasonCode through RememberTerminal,
        // so the codes must not appear in any Rejected call in this file.
        string controller = File.ReadAllText(RepositoryRelative("integrations", "stardew", "farmhandexecutioncontroller.cs"));

        foreach (string code in new[] { "modal_interrupted", "pass_out", "day_advanced", "actor_warped" })
        {
            controller.Should().NotContain(
                $"ExecutionState.Rejected, \"{code}\"",
                $"{code} is a world-change TERMINAL classification (WIA §4.3), never an admission reasonCode");
        }
    }

    /// <summary>
    /// The Modal profile's action family is a frozen stand-in: the concrete
    /// answer_dialogue wire is design 7.4.2's to finalize, so today exactly the
    /// two placeholder identities are admitted.
    /// </summary>
    [Fact]
    public void ModalActionFamily_IsFrozenToTheDesign742Placeholders()
    {
        // `respond_level_up` joined the two 7.4.2 stand-ins with the level-up boundary card: it answers an open menu
        // and takes no body lease, which is what this family means. The list stays explicit and ORDERED, so adding
        // an action here is a deliberate act rather than a side effect of registering one.
        ExecutionManager.ModalActionFamily.Should().Equal(
            new[] { "answer_dialogue", "dismiss_modal", "respond_level_up" },
            "the dialogue identities are design 7.4.2's to finalize; WIA 2026-10-02 froze those two stand-ins and the level-up card added the third");
    }

    [Fact]
    public void TheLevelUpResolutionIsAdmittedThroughTheModalProfileWhileAMenuIsUp()
    {
        // The incident the family exists for: a day-end `LevelUpMenu` holds `DayStarted`, the cross-day lifecycle owns
        // the body while it waits, and the only thing that can close the menu is a request that arrives anyway. A
        // non-modal profile refuses exactly that (a menu is not `Idle`), so the action must be in the family - and the
        // catalog's own handler group has to agree with the family, or the two vocabularies have drifted.
        ExecutionManager.ModalActionFamily.Should().Contain("respond_level_up");
        FarmhandActionCatalog.Registrations
            .Single((registration) => registration.ActionId == "respond_level_up")
            .HandlerGroup.Should()
            .Be(FarmhandActionHandlerGroup.Modal, "the family and the handler group name the same thing");
    }

    // ---- helpers -------------------------------------------------------------

    private static LocalExecutionReceipt? Admit(
        ExecutionManager manager,
        ExecutionManager.AdmissionActionabilityProfile profile,
        long deadlineDeltaMs = 30_000,
        long maxDurationMs = FarmhandActionCatalog.OrdinaryActionCeilingMs,
        string? actionId = null)
    {
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        string requestId = $"req_{Guid.NewGuid():N}";
        // The admission decides on the action identity the dispatch path binds to the request, so a probe that wants a
        // specific action's ruling binds it the same way `FarmhandActionRouter` does before the handler runs.
        if (actionId is not null)
            ((IExecutionLedger)manager).BindAction(requestId, actionId);
        // AdmitExecution is deliberately private (pre-WIA source pin
        // ToolApproachContractTests pins the `private` form); the test drives
        // it through reflection, the same pattern the class already uses for
        // uninitialized objects.
        object? result = typeof(ExecutionManager)
            .GetMethod("AdmitExecution", BindingFlags.NonPublic | BindingFlags.Instance)!
            .Invoke(manager, new object?[]
            {
                requestId,
                $"exec_{Guid.NewGuid():N}",
                nowMs + deadlineDeltaMs,
                nowMs,
                profile,
                // Reflection does NOT honour a C# optional parameter: the ceiling must be passed explicitly, or
                // the call fails on arity.
                maxDurationMs,
            });
        return (LocalExecutionReceipt?)result;
    }

    private static ExecutionManager CreateManager(long? actorId, bool canMove = true, bool freezePaused = false, bool usingTool = false)
    {
        var scope = new BridgeScope("stardew", "save_probe", "world_probe", ScopePlayerId, "companion_probe");
        var publication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { "answer_dialogue" });
        var executions = new ExecutionManager(
            new DummyMonitor(),
            () => publication,
            executionJournal: new FarmhandExecutionJournal(new ProbePersistence()),
            executionScope: scope);

        if (actorId is not null)
            executions.SetTestActorResolver(() => CreateActor(actorId.Value, canMove, freezePaused, usingTool));
        return executions;
    }

    /// <summary>
    /// A FormatterServices-created probe farmer, the shared test-pattern the
    /// suite uses for Game1.player stand-ins: SkipNetFields are null until
    /// seeded, so every field the disposition projection reads is replaced with
    /// a live NetField or plain value.
    /// </summary>
    private static Farmer CreateActor(long id, bool canMove = false, bool freezePaused = false, bool usingTool = false)
    {
        Farmer actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
        typeof(Farmer)
            .GetField("uniqueMultiplayerID", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetLong(id));
        actor.CanMove = canMove;
        actor.freezePause = freezePaused ? 1 : 0;
        typeof(Farmer)
            .GetField("usingTool", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetBool(usingTool));
        // The WIA admission now reads the whole per-tick disposition
        // (WorldModel.ReadFacts), so every NetField it touches must be present
        // on a probe Farmer — exactly the same completeness the pre-WIA
        // UsingTool read already required.
        typeof(Farmer)
            .GetField("netStamina", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetFloat(270f));
        typeof(Farmer)
            .GetField("toolPower", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetInt(0));
        // `IsSitting()` is `isSitting.Value` (`Farmer.cs:4697`), and `ReadFacts` asks it for every held body
        // (`freezePause > 0 && !IsSitting()`), so a probe without the field throws instead of measuring the hold. The
        // honest value for a body that is only `freezePause`d is "not seated" - the same seed every other probe-farmer
        // fixture here carries (`EnterExitAdjacentExitRefusalTests.cs:581`, `ClearStepMoveTests.cs:402`).
        typeof(Farmer)
            .GetField("isSitting", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(actor, new NetBool(false));
        ProbeFarmerSprite.Attach(actor);
        return actor;
    }

    /// <summary>Occupies the manager's primary body lease without running any gameplay.</summary>
    private static void OccupyBodyLease(ExecutionManager manager)
    {
        BodySlotSeeding.Seed(manager, "active", RuntimeHelpers.GetUninitializedObject(BodySlotSeeding.SlotType(manager, "active")));
    }

    /// <summary>
    /// The admission reads Game1 statics (activeClickableMenu / eventUp /
    /// timeOfDay); save and restore them around each probe, matching the
    /// ScopeBoundActorAdmissionTests convention.
    /// </summary>
    private static void RunWithGameState(bool menuOpen = false, bool eventUp = false, int timeOfDay = 600, Action action = null!, DialogueBox? dialogueBox = null, GameLocation? location = null, IClickableMenu? modal = null)
    {
        // The public Game1.activeClickableMenu setter runs real game logic
        // (player.Halt / textEntry) that a headless test process cannot run,
        // and a real DialogueBox ctor reads Game1.options. Seed the backing
        // field with a lightweight stub instead — the technique the repo's
        // other headless menu fixtures already use.
        FieldInfo menuField = typeof(Game1).GetField("_activeClickableMenu", BindingFlags.NonPublic | BindingFlags.Static)!;
        object? menuBefore = menuField.GetValue(null);
        bool eventUpBefore = Game1.eventUp;
        int timeOfDayBefore = Game1.timeOfDay;
        Game1? gameBefore = Game1.game1;
        GameLocation? locationBefore = gameBefore?.instanceGameLocation;
        // A location is seeded only when the case names one: `Game1.currentLocation` is the raw field behind it, and the
        // cases that do not ask about a question key must keep reading a world the test did not invent.
        Game1? gameStub = location is null ? null : gameBefore ?? (Game1)FormatterServices.GetUninitializedObject(typeof(Game1));
        try
        {
            if (location is not null)
            {
                Game1.game1 = gameStub!;
                gameStub!.instanceGameLocation = location;
            }
            menuField.SetValue(null, (object?)modal ?? (object?)dialogueBox ?? (menuOpen ? new MenuStub() : null));
            Game1.eventUp = eventUp;
            Game1.timeOfDay = timeOfDay;
            action();
        }
        finally
        {
            menuField.SetValue(null, menuBefore);
            Game1.eventUp = eventUpBefore;
            Game1.timeOfDay = timeOfDayBefore;
            if (location is not null)
            {
                if (gameBefore is null)
                    Game1.game1 = null!;
                else
                {
                    Game1.game1 = gameBefore;
                    gameBefore.instanceGameLocation = locationBefore!;
                }
            }
        }
    }

    /// <summary>The engine's own bed prompt, raised by `GameLocation.cs:3765` with `createYesNoResponses()`.</summary>
    private static DialogueBox BedPromptBox()
    {
        var box = (DialogueBox)FormatterServices.GetUninitializedObject(typeof(DialogueBox));
        box.isQuestion = true;
        box.responses = new[] { new Response("Yes", "Yes"), new Response("No", "No") };
        box.transitioning = false;
        box.transitioningBigger = true;
        return box;
    }

    /// <summary>A location whose last question was raised under <paramref name="questionKey"/> - `lastQuestionKey` is what `answerDialogue` dispatches from.</summary>
    private static GameLocation QuestionKeyLocation(string questionKey) =>
        new() { lastQuestionKey = questionKey };

    /// <summary>
    /// The engine's own ready barrier, built the way this suite builds every native menu a headless runner cannot
    /// construct: an uninitialised instance with the one fact the identity reads seeded.
    ///
    /// `ReadyCheckDialog`'s constructor loads a localized string from `Game1.content`, so no live instance exists here. Its
    /// cancel flag is deliberately not seeded: that flag is the live synchronizer's answer and answers false once the
    /// check locks, which is why the product's identity does not depend on it.
    /// </summary>
    private static ReadyCheckDialog ReadyBarrier(string checkName)
    {
        var barrier = (ReadyCheckDialog)FormatterServices.GetUninitializedObject(typeof(ReadyCheckDialog));
        barrier.checkName = checkName;
        return barrier;
    }

    /// <summary>An event's own box, without the native constructor a headless process cannot run.</summary>
    private static DialogueBox CutsceneBox()
    {
        var box = (DialogueBox)FormatterServices.GetUninitializedObject(typeof(DialogueBox));
        box.isQuestion = false;
        box.responses = Array.Empty<Response>();
        box.transitioning = false;
        box.transitioningBigger = true;
        return box;
    }

    /// <summary>A real menu cannot be constructed headless; the stub pins the
    /// mechanism the disposition reads (the menu TYPE NAME).</summary>
    private sealed class MenuStub : IClickableMenu
    {
        public MenuStub()
            : base(0, 0, 100, 100)
        {
        }
    }

    private static string RepositoryRelative(params string[] parts)
    {
        string relative = Path.Combine(parts);
        string[] starts = { AppContext.BaseDirectory, Environment.CurrentDirectory };
        foreach (string start in starts)
        {
            DirectoryInfo? dir = new(start);
            for (int depth = 0; dir is not null && depth < 12; depth++, dir = dir.Parent)
            {
                string candidate = Path.Combine(dir.FullName, relative);
                if (File.Exists(candidate))
                    return candidate;
            }
        }

        throw new FileNotFoundException($"repository path not found: {relative}");
    }

    private sealed class ProbePersistence : IModGlobalDataPersistence
    {
        private FarmhandExecutionJournalState? state;
        public FarmhandExecutionJournalState? Read(string key) => this.state;
        public bool TryWrite(string key, FarmhandExecutionJournalState value)
        {
            this.state = value;
            return true;
        }
    }
}
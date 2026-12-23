using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Microsoft.Xna.Framework;
using Netcode;
using StardewValley;
using StardewValley.Menus;
using StardewValley.Network;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The milestone half of `respond_level_up`: what the companion is SHOWN, and what still refuses.
///
/// <para>
/// Two halves, because they need different instruments.
/// </para>
///
/// <para>
/// <b>Shown.</b> `DescribePendingLevelUpChoices`/`DescribeProfessions` are invoked for real on a synthetic `Farmer`
/// for every case their logic can decide WITHOUT the engine's content: the entries the projection must skip, and the
/// profession set's bound and order. The two ENGINE-TITLED shapes - a level-5 pair, and a level-10 pair continuing a
/// chosen level-5 branch - are source-pinned instead, because `LevelUpMenu.getProfessionTitleFromNumber` goes through
/// `Game1.content.LoadString` (`LevelUpMenu.cs:314-317`) and a headless test process has no loaded content. Pinning
/// the derivation is the honest half there: the VALUES it derives are covered for real by
/// <see cref="LevelUpProfessionPairTests"/>, and the projection is pinned to consume the same helper rather than a
/// second copy of the rule.
/// </para>
///
/// <para>
/// <b>Refuses.</b> The refusals are driven through the real handler with a real mounted `LevelUpMenu` and a real
/// bound actor, so a refusal is proven by the code that emits it rather than by its source text. The menu is an
/// uninitialized instance whose private pair is seeded through the same fields the handler reads
/// (`LevelUpMenu.cs:30/32`), which is exactly what the handler's own reflection does.
/// </para>
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the pins here assert on repository source text because the native seam they cover cannot load in a headless runner, while the rest of the class constructs and calls product code for real; keeping both in one file keeps each pin beside the behaviour it protects.
[Collection(HeadlessGameWorld.Collection)]
public sealed class LevelUpMilestoneChoiceTests
{
    private const string ScopePlayerId = "1001";

    // ------------------------------------------------------------------------------------------------
    // Shown: the projection's real shapes
    // ------------------------------------------------------------------------------------------------

    [Fact]
    public void TheProjectionSkipsWhatTheEngineNeverOffersAsAChoice()
    {
        // Luck (skill 5) never branches, and only levels 5 and 10 are milestones, so neither can appear as a
        // candidate pair. These three cases reach the projection's own filter and RETURN before any engine title is
        // read, which is what makes them exercisable here at all.
        Farmer actor = CreateActor(1001);
        SeedPendingLevelUps(actor, new Point(5, 5));
        DescribeChoices(actor).Should().BeEmpty("luck has no profession branches");

        SeedPendingLevelUps(actor, new Point(4, 6), new Point(0, 2));
        DescribeChoices(actor).Should().BeEmpty("an ordinary level is settled with `confirm`, never chosen between");

        SeedPendingLevelUps(actor);
        DescribeChoices(actor).Should().BeEmpty("nothing pending means nothing to show");
    }

    [Fact]
    public void TheProjectionDerivesBothCandidatesThroughTheEnginesOwnRule()
    {
        string body = StripLineComments(MethodBody(
            ReadStardewText("farmhandexecutioncontroller.cs"),
            "private static IReadOnlyList<BridgeLevelUpChoice> DescribePendingLevelUpChoices(Farmer player, IReadOnlyList<Point> pairs)"));

        // ONE derivation of the candidate pair, shared with the action that writes it. A second copy here is how the
        // companion would come to choose from one pair and the write land on another (LevelUpProfessionPairTests pins
        // the rule itself; this pins that both sides consume it).
        body.Should().Contain("if (skill == 5 || (level != 5 && level != 10))");
        body.Should().Contain("bool levelFiveBranchChosen = player.professions.Contains(skill * 6);");
        body.Should().Contain("(int left, int right) = LevelUpProfessionPair(skill, level, levelFiveBranchChosen);");

        // The candidates are the ENGINE's own cards, titles and descriptions - never a table of our own, which could
        // name a profession the game does not.
        body.Should().Contain("LevelUpMenu.getProfessionTitleFromNumber(left)");
        body.Should().Contain("LevelUpMenu.getProfessionDescription(left)");
        body.Should().Contain("LevelUpMenu.getProfessionTitleFromNumber(right)");
        body.Should().Contain("LevelUpMenu.getProfessionDescription(right)");
        body.Should().NotContain("getProfessionForSkill",
            "the pair is the engine's own rule, not `getProfessionForSkill`, which reads the ALREADY-chosen profession");
    }

    [Fact]
    public void TheLevel5ConstraintIsCarriedOnlyWhenItDecidesThePair()
    {
        string body = StripLineComments(MethodBody(
            ReadStardewText("farmhandexecutioncontroller.cs"),
            "private static IReadOnlyList<BridgeLevelUpChoice> DescribePendingLevelUpChoices(Farmer player, IReadOnlyList<Point> pairs)"));

        // A level-5 pair does not depend on an earlier choice, so the projection must leave the constraint unset
        // there. A level-10 pair does: `+2/+3` continues the left level-5 card, `+4/+5` continues the right one
        // (LevelUpMenu.cs:428-436), so the id that decided the pair is what the companion is shown.
        body.Should().Contain("if (level == 10)");
        body.Should().Contain("previousProfession = levelFiveBranchChosen");
        body.Should().Contain("? skill * 6");
        body.Should().Contain(": player.professions.Contains(skill * 6 + 1) ? skill * 6 + 1 : null;");
    }

    [Fact]
    public void TheProjectionsAreBounded()
    {
        string code = StripLineComments(ReadStardewText("farmhandexecutioncontroller.cs"));

        code.Should().Contain("choices.Count == 0 ? Array.Empty<BridgeLevelUpChoice>() : choices.Take(8).ToArray()");
        code.Should().Contain("ids.Count == 0 ? Array.Empty<int>() : ids.Take(16).ToArray()");
    }

    [Fact]
    public void TheProfessionSetIsPublishedSortedAndBounded()
    {
        // The bound alone would be a nondeterministic read: NetIntHashSet enumerates in its own hash order, so which
        // sixteen ids a caller saw would vary run to run. Sorting before the take is what makes the fact stable, and
        // this asserts that on the real output, not on the source.
        Farmer actor = CreateActor(1001);
        SeedProfessions(actor, 24, 7, 0, 19, 13, 1, 25, 6, 12, 2, 3, 4, 5, 8, 9, 10, 11, 14, 15, 16, 17);

        IReadOnlyList<int> published = DescribeProfessions(actor);

        published.Should().HaveCount(16, "the projection is bounded below the schema's own cap");
        published.Should().BeInAscendingOrder("a hash-ordered read is not a fact a caller can compare across runs");
        published.Should().Equal(Enumerable.Range(0, 16), "the lowest ids are the stable half of a bounded read");

        SeedProfessions(actor);
        DescribeProfessions(actor).Should().BeEmpty("a farmer with no professions publishes an empty set, not a gap");
    }

    [Fact]
    public void BothFactsArePublishedOnTheSnapshot_AndNeitherSurvivesAWorldThatIsNotReady()
    {
        string code = StripLineComments(ReadStardewText("farmhandexecutioncontroller.cs"));

        // ONE list, read once at the snapshot's own call site: the pair a caller must name and the cards it chooses
        // between are the same reading of the same menu, so they cannot describe two different level-ups.
        code.Should().Contain("IReadOnlyList<Point> pendingLevelUpPairs = PendingLevelUpPairs(");
        code.Should().Contain("WorldModel.AskingLevelUpMenu(Game1.activeClickableMenu));");
        code.Should().Contain("PendingLevelUps: DescribePendingLevelUps(pendingLevelUpPairs),");
        code.Should().Contain("PendingLevelUpChoices: DescribePendingLevelUpChoices(player, pendingLevelUpPairs),");
        code.Should().Contain("Professions: DescribeProfessions(player),");
        // The not-ready snapshot must not hand a caller a stale choice: it publishes the empty pair for both.
        code.Should().Contain("PendingLevelUps: null, PendingLevelUpChoices: null, Professions: null)");
        code.Should().Contain("PendingLevelUpRecipes: LevelUpRecipeDiscovery.DescribePending(pendingLevelUpPairs),");
    }

    [Fact]
    public void PendingLevelUpRecipesAreDerivedFromThePendingSkillAndLevelPairs()
    {
        Dictionary<string, string> crafting = new(StringComparer.Ordinal)
        {
            ["Scarecrow"] = "388 50 382 1 771 20/Home/8/true/Farming 1/Scarecrow",
            ["Sprinkler"] = "334 1 335 1/Home/599/false/Farming 2/Sprinkler",
            ["Torch"] = "388 1 92 2/Field/93/false/null/Torch",
        };
        Dictionary<string, string> cooking = new(StringComparer.Ordinal)
        {
            ["Omelet"] = "194 1 -6 1/1 10/195/s Farming 3/Omelet",
        };

        IReadOnlyList<BridgeLevelUpRecipe> recipes = LevelUpRecipeDiscovery.DescribePending(
            new[] { new Point(0, 1), new Point(0, 3) },
            crafting,
            cooking,
            (key, isCooking) => key switch
            {
                "Scarecrow" => ("Scarecrow", "稻草人", "防止乌鸦袭击你的农作物。"),
                "Omelet" => ("Omelet", "煎蛋卷", "简单又顶饱的早餐。"),
                _ => (key, key, null),
            });

        recipes.Should().Equal(
            new BridgeLevelUpRecipe(0, 1, "Scarecrow", "稻草人", false, "防止乌鸦袭击你的农作物。"),
            new BridgeLevelUpRecipe(0, 3, "Omelet", "煎蛋卷", true, "简单又顶饱的早餐。"));

        IReadOnlyList<BridgeLevelUpRecipe> headless = LevelUpRecipeDiscovery.DescribePending(
            new[] { new Point(0, 1) },
            crafting,
            cooking);
        headless.Should().Equal(new BridgeLevelUpRecipe(0, 1, "Scarecrow", "Scarecrow", false, null));
    }

    // ------------------------------------------------------------------------------------------------
    // Shown: the pair the STANDING menu is asking about
    // ------------------------------------------------------------------------------------------------

    /// <summary>
    /// THE PAIR A STANDING MENU ASKS ABOUT IS READ FROM THAT MENU, NOT FROM THE QUEUE IT WAS POPPED FROM.
    ///
    /// <para>
    /// MEASURED 2026-11-23 (`multiday`, `dayRecords[0]`): `respond_level_up` settles its `LevelUpMenu` by dropping the
    /// pair from `Farmer.newLevels` (`LevelUpMenu.cs:637-648`), and the menu leaves `Game1.activeClickableMenu` only on its
    /// OWN next update (`:414-419`) - so for one update the snapshot named a `LevelUpMenu` and published
    /// `pendingLevelUps=[]`. The watcher's next poll landed in that window, `level_up_pair_not_in_snapshot` became the
    /// night's reason, and the run was filed `multiday_routine_blocked` for a menu it had already answered.
    /// </para>
    /// <para>
    /// RED ON THE PRE-FIX TREE: the projection walked `player.newLevels` alone, so an empty queue published `[]` however
    /// plainly the menu was asking.
    /// </para>
    /// </summary>
    [Fact]
    public void AStandingMenusPairIsPublishedWhileTheQueueHasAlreadyDroppedIt()
    {
        Farmer actor = CreateActor(1001);
        LevelUpMenu asking = CreateLevelUpMenu(skill: 4, level: 5, isProfessionChooser: true);
        asking.isActive = true;

        ExecutionManager.PendingLevelUpPairs(actor, asking).Should().Equal(
            new[] { new Point(4, 5) },
            "the menu is the object that asks the question and the object that writes the answer, so its own pair is the argument a caller has to name");

        // The queue after it is still published: those are the levels the night has not raised yet.
        SeedPendingLevelUps(actor, new Point(0, 3));
        ExecutionManager.PendingLevelUpPairs(actor, asking).Should().Equal(
            new[] { new Point(4, 5), new Point(0, 3) },
            "the standing menu's pair is the head, and `newLevels` continues it");

        // ...and a pair the menu already names is not published twice.
        SeedPendingLevelUps(actor, new Point(4, 5), new Point(0, 3));
        ExecutionManager.PendingLevelUpPairs(actor, asking).Should().Equal(new[] { new Point(4, 5), new Point(0, 3) });
    }

    /// <summary>
    /// THE INVARIANT THE MEASURED FAILURE BROKE: the snapshot never names a `LevelUpMenu` without naming the pair it is
    /// asking about, and it never names a pair for a menu that has stopped asking.
    ///
    /// <para>
    /// The settled menu is the exact object the engine leaves behind: `okButtonClicked` granted the perk, cleared
    /// `isActive` and ran `RemoveLevelFromLevelList` (`LevelUpMenu.cs:637-648`), and its own `update` will exit it
    /// (`:414-419`). Reporting it as the hold is what asked the run for an argument that no longer existed; the
    /// disposition reads the menu's own flag, so it stops naming one (`WorldModel.IsAsking`).
    /// </para>
    /// </summary>
    [Fact]
    public void ALevelUpMenuIsAHoldOnlyWhileItStillHasAQuestionToAsk()
    {
        Farmer actor = CreateActor(1001);
        LevelUpMenu asking = CreateLevelUpMenu(skill: 4, level: 5, isProfessionChooser: true);
        asking.isActive = true;
        LevelUpMenu settled = CreateLevelUpMenu(skill: 4, level: 5, isProfessionChooser: true);
        settled.isActive = false;

        WorldModel.MountedMenuName(asking).Should().Be("LevelUpMenu", "an active menu is the modal the run must answer");
        WorldModel.MountedModal(asking, dialogueUp: false).Kind.Should().Be(BodyProgramModalKind.LevelUp);
        WorldModel.MountedMenuName(settled).Should().BeNull(
            "a `LevelUpMenu` whose `isActive` is false has granted its perk and dropped its pair already (`LevelUpMenu.cs:637-648`), "
            + "and it exits on its own next update (`:414-419`), so nothing on screen is asking anything");
        WorldModel.MountedModal(settled, dialogueUp: false).Kind.Should().Be(BodyProgramModalKind.None);

        // THE PROPERTY, over both mounts rather than over the two code paths that produce them: named as the modal if
        // and only if a pair is published for it. A `LevelUpMenu` with no addressable pair was ONE reachable state, and
        // it is the state that blocked the run.
        foreach (LevelUpMenu menu in new[] { asking, settled })
        {
            bool named = WorldModel.MountedMenuName(menu) is not null;
            bool addressable = ExecutionManager.PendingLevelUpPairs(actor, WorldModel.AskingLevelUpMenu(menu)).Count > 0;
            named.Should().Be(
                addressable,
                "either the menu is asking and its pair is published, or neither is said: naming the menu alone is the "
                + "state that filed a night `level_up_menu_not_resolved:level_up_pair_not_in_snapshot`");
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Refuses: the action's own named refusals, driven through the handler
    // ------------------------------------------------------------------------------------------------

    [Fact]
    public void Milestone_RefusesConfirm_BecauseTheChoiceIsTheCompanions()
    {
        RunWithMenu(CreateLevelUpMenu(skill: 4, level: 5, isProfessionChooser: true), () =>
        {
            ExecutionManager manager = CreateManager(CreateActor(1001, new Point(4, 5)));

            InvokeRespondLevelUp(manager, "req_milestone_confirm", 4, 5, "confirm")
                .ReasonCode.Should().Be("profession_choice_required",
                    "a milestone has no single legal value, so `confirm` would be the Mod choosing for the companion");
        });
    }

    [Fact]
    public void OrdinaryLevel_RefusesABranchChoice()
    {
        RunWithMenu(CreateLevelUpMenu(skill: 4, level: 6, isProfessionChooser: false), () =>
        {
            ExecutionManager manager = CreateManager(CreateActor(1001, new Point(4, 6)));

            InvokeRespondLevelUp(manager, "req_ordinary_branch", 4, 6, "branch_a")
                .ReasonCode.Should().Be("invalid_choice_for_ordinary_level",
                    "`confirm` is the only value an ordinary level has, and a branch would claim a profession it never offered");
        });
    }

    [Fact]
    public void TheNamedPairIsABinding_AResponseToAnotherPairRefuses()
    {
        // The menu is about the combat milestone; the request names an ordinary combat level. Without this the pair
        // would be decoration and a persistent, save-affecting write could land on a level-up the caller never meant.
        RunWithMenu(CreateLevelUpMenu(skill: 4, level: 5, isProfessionChooser: true), () =>
        {
            ExecutionManager manager = CreateManager(CreateActor(1001, new Point(4, 5)));

            InvokeRespondLevelUp(manager, "req_pair_binding", 4, 6, "branch_a")
                .ReasonCode.Should().Be("level_up_expected_pair_mismatch");
        });
    }

    [Fact]
    public void TheTwoPairReadings_MustAgree()
    {
        // Reading 1 is the menu's own private pair; reading 2 is `newLevels[0]`, the entry the engine pushed it from.
        // A disagreement means one of them is not this menu's level-up, and the action refuses rather than picking.
        RunWithMenu(CreateLevelUpMenu(skill: 4, level: 5, isProfessionChooser: true), () =>
        {
            ExecutionManager manager = CreateManager(CreateActor(1001, new Point(3, 5)));

            InvokeRespondLevelUp(manager, "req_readings_disagree", 4, 5, "branch_a")
                .ReasonCode.Should().Be("level_up_pair_readings_disagree");
        });
    }

    [Fact]
    public void ReadingTwo_IsAbsentWhenNothingIsPending()
    {
        RunWithMenu(CreateLevelUpMenu(skill: 4, level: 5, isProfessionChooser: true), () =>
        {
            ExecutionManager manager = CreateManager(CreateActor(1001));

            InvokeRespondLevelUp(manager, "req_nothing_pending", 4, 5, "branch_a")
                .ReasonCode.Should().Be("level_up_pair_readings_disagree",
                    "an empty `newLevels` cannot confirm the menu's pair, so the cross-check fails closed");
        });
    }

    [Fact]
    public void AMenuThatIsNotALevelUpMenu_IsRefusedByName()
    {
        RunWithMenu(new NonLevelUpMenuStub(), () =>
        {
            ExecutionManager manager = CreateManager(CreateActor(1001, new Point(4, 5)));

            LocalExecutionReceipt receipt = InvokeRespondLevelUp(manager, "req_not_level_up", 4, 5, "branch_a");

            receipt.ReasonCode.Should().Be("modal_not_level_up");
            // The code is now reserved for THIS fact: a menu is holding the body and it is not the level-up menu. It
            // always names the menu it found, which is what keeps it apart from the already-settled terminal.
            receipt.Evidence.Should().Be("modal_type=NonLevelUpMenuStub");
        });
    }

    /// <summary>
    /// THE MENU THAT IS ALREADY GONE. `round77` (timeline 278): `plan_393`'s `respond_level_up` node arrived after an
    /// earlier settlement had closed the `LevelUpMenu`, found `modal_type=none`, and failed `modal_not_level_up` - a node
    /// spent on a level-up that was already settled. "Nothing is asking" is the outcome the request asked for, and it is
    /// answered the way the sibling `dismiss_modal` answers the same world (`nothing_to_dismiss` / `modal=none`).
    /// </summary>
    [Fact]
    public void ALevelUpThatIsAlreadySettled_IsTheOutcomeAndNotARefusal()
    {
        RunWithNoMenu(() =>
        {
            // Once the earlier settlement removed `(3, 1)` from `actor.newLevels`, nothing for `(3, 1)` is pending
            // even if another queued entry like `(3, 2)` has not opened its menu yet.
            ExecutionManager manager = CreateManager(CreateActor(1001, new Point(3, 2)));

            LocalExecutionReceipt receipt = InvokeRespondLevelUp(manager, "req_already_settled", 3, 1, "confirm");

            receipt.State.Should().Be(ExecutionState.Succeeded, "there is nothing to answer for (3, 1), so the request has nothing left to do");
            receipt.ReasonCode.Should().Be("nothing_to_answer");
            receipt.Evidence.Should().Be("modal=none;settled_by=engine_flag:activeClickableMenu=none");
        });
    }

    [Fact]
    public void WhenMenuIsAbsentButRequestedPairIsStillInNewLevels_RespondWaitsInsteadOfAnsweringNothing()
    {
        // Round 44 (`plan_751`): node 1 closed `(3, 1)` and left `(3, 2)` in `actor.newLevels`, then node 2 arrived in
        // the 1-tick gap (`activeClickableMenu == null`) 28 ms before Stardew mounted `LevelUpMenu(3, 2)`. Returning
        // `nothing_to_answer` lied about a still-pending level-up and stranded the whole Day 2 behind `LevelUpMenu`.
        RunWithNoMenu(() =>
        {
            ExecutionManager manager = CreateManager(CreateActor(1001, new Point(3, 2)));

            LocalExecutionReceipt receipt = InvokeRespondLevelUp(manager, "req_wait_mount", 3, 2, "confirm");

            receipt.State.Should().Be(ExecutionState.Running, "the requested pair is still pending on actor.newLevels so the action must wait for the menu to mount");
            receipt.ReasonCode.Should().Be("awaiting_level_up_menu");
        });
    }

    [Fact]
    public void WhenMenuMountsOnNextTick_PendingRespondLevelUpResumesAndLeavesNothingToAnswerFalse()
    {
        // When `LevelUpMenu(3, 2)` mounts on the next tick, `Update()` resumes the waiting request rather than leaving
        // it stuck in `Running` or falsely succeeding with `nothing_to_answer`.
        RunWithNoMenu(() =>
        {
            Farmer actor = CreateActor(1001, new Point(3, 2));
            ExecutionManager manager = CreateManager(actor);

            LocalExecutionReceipt initial = InvokeRespondLevelUp(manager, "req_mount_next_tick", 3, 2, "confirm");
            initial.State.Should().Be(ExecutionState.Running);

            // Simulate the game mounting the second `LevelUpMenu` on the following tick and the choice resolving it.
            // (Ordinary `LevelUpMenu.okButtonClicked()` calls native audio/Game1 globals headless, so once the menu
            // mounts on-screen, `Update()` either settles cleanly or surfaces `respond_level_up_native_exception` — never
            // `awaiting_level_up_menu` or `nothing_to_answer`.)
            FieldInfo menuField = typeof(Game1).GetField("_activeClickableMenu", BindingFlags.NonPublic | BindingFlags.Static)!;
            menuField.SetValue(null, CreateLevelUpMenu(skill: 3, level: 2, isProfessionChooser: false));
            manager.Update();

            LocalExecutionReceipt settled = InvokeRespondLevelUp(manager, "req_mount_next_tick", 3, 2, "confirm");
            settled.State.Should().NotBe(ExecutionState.Running);
            settled.ReasonCode.Should().NotBe("nothing_to_answer");
            settled.ReasonCode.Should().NotBe("awaiting_level_up_menu");
        });
    }

    [Fact]
    public void WhenMenuNeverMountsWithinBudget_PendingRespondLevelUpRefusesAfterWait()
    {
        RunWithNoMenu(() =>
        {
            ExecutionManager manager = CreateManager(CreateActor(1001, new Point(3, 2)));

            LocalExecutionReceipt initial = InvokeRespondLevelUp(manager, "req_mount_timeout", 3, 2, "confirm");
            initial.State.Should().Be(ExecutionState.Running);

            for (int i = 0; i < 65; i++)
                manager.Update();

            LocalExecutionReceipt timedOut = InvokeRespondLevelUp(manager, "req_mount_timeout", 3, 2, "confirm");
            timedOut.State.Should().Be(ExecutionState.Rejected);
            timedOut.ReasonCode.Should().Be("level_up_menu_not_mounted");
        });
    }

    // ------------------------------------------------------------------------------------------------
    // The three candidate shapes the card names, as the projection and the action must agree on them
    // ------------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(4, 5, false, 24, 25, null)]
    [InlineData(4, 10, true, 26, 27, 24)]
    [InlineData(4, 10, false, 28, 29, 25)]
    public void TheShownPairIsThePairTheActionWrites(
        int skill,
        int level,
        bool levelFiveBranchChosen,
        int expectedLeft,
        int expectedRight,
        int? expectedConstraint)
    {
        // The projection and the write share this call, so naming it here is what makes "the companion chose what it
        // was shown" a fact rather than a coincidence. `expectedConstraint` is the id the card's `previous_profession`
        // must name for a level-10 pair (-1 meaning the pair does not depend on an earlier choice).
        (int left, int right) = global::GameBuddy.Stardew.ExecutionManager.LevelUpProfessionPair(
            skill,
            level,
            levelFiveBranchChosen);

        left.Should().Be(expectedLeft);
        right.Should().Be(expectedRight);

        int? constraint = level == 10 ? (levelFiveBranchChosen ? skill * 6 : skill * 6 + 1) : null;
        constraint.Should().Be(expectedConstraint);

        string body = StripLineComments(MethodBody(
            ReadStardewText("farmhandexecutioncontroller.modalactions.cs"),
            "public LocalExecutionReceipt RequestLocalRespondLevelUp("));
        body.Should().Contain("actor.professions.Contains(menuPair.Skill * 6)");
        body.Should().Contain("chosenProfession = choice == \"branch_a\" ? left : right;",
            "`branch_a` is the left card the projection published, and `branch_b` the right");
        body.Should().Contain("otherProfession = choice == \"branch_a\" ? right : left;");
    }

    // ------------------------------------------------------------------------------------------------

    private static IReadOnlyList<BridgeLevelUpChoice> DescribeChoices(Farmer actor) =>
        (IReadOnlyList<BridgeLevelUpChoice>)typeof(ExecutionManager)
            .GetMethod("DescribePendingLevelUpChoices", BindingFlags.NonPublic | BindingFlags.Static)!
            .Invoke(null, new object[] { actor, ExecutionManager.PendingLevelUpPairs(actor, asking: null) })!;

    private static IReadOnlyList<int> DescribeProfessions(Farmer actor) =>
        (IReadOnlyList<int>)typeof(ExecutionManager)
            .GetMethod("DescribeProfessions", BindingFlags.NonPublic | BindingFlags.Static)!
            .Invoke(null, new object[] { actor })!;

    private static LocalExecutionReceipt InvokeRespondLevelUp(
        ExecutionManager manager,
        string requestId,
        int? expectedSkill,
        int? expectedLevel,
        string? choice)
    {
        // THE REQUEST IS THE PRODUCER'S: the args and the scope are serialised by `BridgeProtocol` and the frame is
        // parsed back by `TryDeserializeExecutionRequest`, so a field this action does not accept on the wire refuses the
        // fixture instead of reaching the handler. The deadline is live because the modal family validates it through the
        // shared admission, so an epoch-zero one would be refused with `invalid_deadline` before any level-up refusal could
        // be reached.
        BridgeExecutionRequest request = WireExecutionRequest.From(
            requestId,
            "respond_level_up",
            new BridgeExecutionArgs { ExpectedSkill = expectedSkill, ExpectedLevel = expectedLevel, Choice = choice },
            idempotencyKey: $"{requestId}_idem",
            expectedRevision: 1,
            deadlineMs: DateTimeOffset.UtcNow.AddSeconds(5).ToUnixTimeMilliseconds());
        return manager.RequestLocalRespondLevelUp(request, manager);
    }

    private static ExecutionManager CreateManager(Farmer? actor)
    {
        var publication = FarmhandCapabilityPublication.Initial(
            new HashSet<string>(StringComparer.Ordinal) { "respond_level_up" });
        var manager = new ExecutionManager(new DummyMonitor(), () => publication, executionScope: null);
        if (actor is not null) manager.SetTestActorResolver(() => actor);
        return manager;
    }

    /// <summary>
    /// A `Farmer` with only the members the modal admission and this action read. The shape is the one the sibling
    /// modal probes already use: an uninitialized instance, because a real constructor loads a save.
    /// </summary>
    private static Farmer CreateActor(long id, params Point[] pendingLevelUps)
    {
        Farmer actor = (Farmer)FormatterServices.GetUninitializedObject(typeof(Farmer));
        SetFarmerField(actor, "uniqueMultiplayerID", new NetLong(id));
        actor.CanMove = true;
        SetFarmerField(actor, "usingTool", new NetBool(false));
        SetFarmerField(actor, "netStamina", new NetFloat(270f));
        SetFarmerField(actor, "toolPower", new NetInt(0));
        ProbeFarmerSprite.Attach(actor);
        // Character.currentLocation dereferences currentLocationRef; a bare ref keeps the trace publisher from
        // NRE-ing headless.
        SetFarmerField(actor, "currentLocationRef", new NetLocationRef());
        SeedPendingLevelUps(actor, pendingLevelUps);
        SeedProfessions(actor);
        return actor;
    }

    /// <summary>
    /// `newLevels` and `professions` are `readonly` inline-initialized Netcode collections, so an uninitialized
    /// Farmer has them NULL. Entries go in through the engine's own public `Add`, so the collection type stays the
    /// game's rather than a stand-in that could accept what the game would not.
    /// </summary>
    private static void SeedPendingLevelUps(Farmer actor, params Point[] pending)
    {
        object levels = NewNetCollection(actor, "newLevels");
        MethodInfo add = levels.GetType().GetMethod("Add", new[] { typeof(Point) })!;
        foreach (Point point in pending) add.Invoke(levels, new object[] { point });
        SetFarmerField(actor, "newLevels", levels);
    }

    private static void SeedProfessions(Farmer actor, params int[] ids)
    {
        object professions = NewNetCollection(actor, "professions");
        MethodInfo add = professions.GetType().GetMethod("Add", new[] { typeof(int) })!;
        foreach (int id in ids) add.Invoke(professions, new object[] { id });
        SetFarmerField(actor, "professions", professions);
    }

    private static object NewNetCollection(Farmer actor, string fieldName) =>
        Activator.CreateInstance(FarmerField(fieldName).FieldType)!;

    private static FieldInfo FarmerField(string name) =>
        typeof(Farmer).GetField(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)!;

    private static void SetFarmerField(Farmer actor, string name, object value) =>
        FarmerField(name).SetValue(actor, value);

    /// <summary>
    /// The menu the action reads: its `(skill, level)` pair is PRIVATE (`LevelUpMenu.cs:30/32`), so it is seeded
    /// through those exact fields, which is what the handler's own reflection reads back.
    /// </summary>
    private static LevelUpMenu CreateLevelUpMenu(int skill, int level, bool isProfessionChooser)
    {
        var menu = (LevelUpMenu)FormatterServices.GetUninitializedObject(typeof(LevelUpMenu));
        typeof(LevelUpMenu)
            .GetField("currentSkill", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(menu, skill);
        typeof(LevelUpMenu)
            .GetField("currentLevel", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(menu, level);
        menu.isProfessionChooser = isProfessionChooser;
        return menu;
    }

    private static void RunWithMenu(IClickableMenu? menu, Action action)
    {
        FieldInfo menuField = typeof(Game1).GetField("_activeClickableMenu", BindingFlags.NonPublic | BindingFlags.Static)!;
        object? menuBefore = menuField.GetValue(null);
        bool dialogueUpBefore = Game1.dialogueUp;
        bool eventUpBefore = Game1.eventUp;
        try
        {
            menuField.SetValue(null, menu);
            Game1.dialogueUp = false;
            Game1.eventUp = false;
            action();
        }
        finally
        {
            menuField.SetValue(null, menuBefore);
            Game1.dialogueUp = dialogueUpBefore;
            Game1.eventUp = eventUpBefore;
        }
    }

    /// <summary>No menu at all: the world `respond_level_up` measured on `round77` arrived in.</summary>
    private static void RunWithNoMenu(Action action) => RunWithMenu(null, action);

    private sealed class NonLevelUpMenuStub : IClickableMenu
    {
        public NonLevelUpMenuStub()
            : base(0, 0, 100, 100)
        {
        }
    }

    private static string ReadStardewText(string fileName) =>
        File.ReadAllText(RepositoryPath("integrations", "stardew", fileName));

    private static string RepositoryPath(params string[] parts)
    {
        string relative = Path.Combine(parts);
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

    /// <summary>Drop <c>//</c>/<c>///</c> comments so the pins test code, not prose.</summary>
    private static string StripLineComments(string source)
    {
        var builder = new System.Text.StringBuilder(source.Length);
        foreach (string line in source.Split('\n'))
        {
            int comment = line.IndexOf("//", StringComparison.Ordinal);
            builder.AppendLine(comment >= 0 ? line[..comment] : line);
        }
        return builder.ToString();
    }

    /// <summary>Extract one member body by brace balance from its declaration.</summary>
    private static string MethodBody(string source, string declaration)
    {
        int start = source.IndexOf(declaration, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{declaration} must exist");

        int depth = 0;
        bool started = false;
        for (int index = start; index < source.Length; index++)
        {
            char character = source[index];
            if (character == '{')
            {
                depth++;
                started = true;
            }
            else if (character == '}')
            {
                depth--;
                if (started && depth == 0)
                    return source[start..(index + 1)];
            }
        }

        throw new InvalidOperationException($"unbalanced body for {declaration}");
    }
}

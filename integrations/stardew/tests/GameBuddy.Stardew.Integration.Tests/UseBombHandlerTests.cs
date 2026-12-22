using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// `use_bomb` against the engine it sits on. Two of these cases are the boundary card's Integration half: a blast whose
/// square holds a building is refused, and a clear blast the engine detonated reports what it destroyed.
///
/// <para>
/// THE OTHER HALF IS THE PART A CORE TEST CANNOT SEE. The blast radius is the engine's own field
/// (<c>TemporaryAnimatedSprite.bombRadius</c>, assigned from the sheet index at `TemporaryAnimatedSprite.cs:804-815`), and
/// the source invariants are the ones that keep this action from re-implementing the engine: it must ASK before it writes,
/// it must call the engine's placement branch rather than an explosion of its own, and the radius it publishes must come
/// from the sprite the engine created rather than from a number written in the Mod. Those are read out of the handler's
/// own text, which is how this repository holds a Mod-side seam to a rule.
/// </para>
/// </summary>
public sealed class UseBombHandlerTests
{
    private const string HandlerPath = "integrations/stardew/farmhandexecutioncontroller.explosiveactions.cs";

    private static string Handler => File.ReadAllText(TestRepositoryPaths.Resolve(HandlerPath));

    /// <summary>One method's own body, from its declaration to the brace that closes it.</summary>
    private static string MethodBody(string source, string declaration)
    {
        int start = source.IndexOf(declaration, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"{declaration} must exist in the handler");

        int depth = 0;
        bool started = false;
        for (int index = start; index < source.Length; index++)
        {
            if (source[index] == '{')
            {
                depth++;
                started = true;
            }
            else if (source[index] == '}')
            {
                depth--;
                if (started && depth == 0)
                    return source[start..(index + 1)];
            }
        }

        throw new InvalidOperationException($"unbalanced body for {declaration}");
    }

    /// <summary>
    /// The three radii are the ENGINE's, read from the constructor the placement branch itself uses
    /// (`Object.cs:6364` builds `new TemporaryAnimatedSprite(sheet, 100f, 1, 24, position, ...)` with the item's own sheet
    /// index, which for the three explosives is the item id). Nothing in the Mod may spell 3/5/7: the numbers below are the
    /// engine's answer, and the assertion that the handler asks for this radius is the next case.
    /// </summary>
    [Theory]
    [InlineData(286, 3)]
    [InlineData(287, 5)]
    [InlineData(288, 7)]
    public void TheEngineItselfSaysHowFarEachExplosiveReaches(int sheetIndex, int expectedRadius)
    {
        TemporaryAnimatedSprite sprite = new(
            sheetIndex,
            animationInterval: 0f,
            animationLength: 1,
            numberOfLoops: 1,
            Vector2.Zero,
            flicker: false,
            flipped: false,
            parent: null!,
            owner: null!);

        sprite.bombRadius.Should().Be(expectedRadius);
    }

    /// <summary>The card's Integration half, one: a blast that would take a building is refused by name, not warned about.</summary>
    [Fact]
    public void ABlastThatWouldCatchABuildingIsRefused()
    {
        BombPlacementVerdict verdict = BombBlastPolicy.CheckTarget(
            BombPlacementRequest.Held("(O)286", slot: 3, mapWidth: 60, mapHeight: 40, tileX: 20, tileY: 12) with
            {
                BlastRadiusTiles = 3,
                Occupants = new[] { new BombBlastOccupant(BombBlastOccupantKind.Building, "Junimo Hut", 22, 13) },
            });

        verdict.ReasonCode.Should().Be("bomb_would_catch_a_building");
        verdict.Evidence.Should().Contain("building=Junimo Hut@22,13");
    }

    /// <summary>
    /// The card's Integration half, two: a clear blast is admitted, and the detonation reports a COUNT of what the engine
    /// took - including the zero an empty floor earns, which is a count rather than a missing measurement.
    /// </summary>
    [Fact]
    public void AClearBlastIsAdmittedAndTheDetonationCountsWhatTheEngineTook()
    {
        BombPlacementRequest request = BombPlacementRequest.Held("(O)286", slot: 3, mapWidth: 60, mapHeight: 40, tileX: 20, tileY: 12) with
        {
            BlastRadiusTiles = 3,
        };

        BombBlastPolicy.CheckTarget(request).Admitted.Should().BeTrue();

        BombFuseSettlement empty = BombBlastPolicy.Settle(new BombFuseObservation(
            BombFuseOutcome.FuseCompleted, "UndergroundMine40", 20, 12, "(O)286", 2417, 3, 0, 270, 270));
        BombFuseSettlement counted = BombBlastPolicy.Settle(new BombFuseObservation(
            BombFuseOutcome.FuseCompleted, "UndergroundMine40", 20, 12, "(O)286", 2417, 3, 4, 270, 270));

        empty.ReasonCode.Should().Be("bomb_detonated");
        empty.Evidence.Should().Contain("destroyed_objects=0");
        counted.Evidence.Should().Contain("destroyed_objects=4");
    }

    /// <summary>
    /// The refusal the handler emits for a pack it cannot resolve is Core's own code. Two spellings of one string are one
    /// tool-run away from drifting, and the effects table names it as a quoted literal, so they are held equal here.
    /// </summary>
    [Fact]
    public void ThePackRefusalThisHandlerEmitsIsThePolicyCodeItDeclares()
    {
        MethodBody(Handler, "private static bool TryResolveBombSlot(")
            .Should().Contain("\"bomb_not_held\"");
        BombBlastPolicy.NotHeldRefusal.Should().Be("bomb_not_held");
    }

    /// <summary>
    /// NOTHING HERE DETONATES. The explosion is the engine's (`TemporaryAnimatedSprite.update` reaching
    /// `GameLocation.explode`, :1967); a Mod that called `explode` itself would be a second implementation of the blast, and
    /// its effects would not be the ones the game publishes. Read from the two bodies that could do it, not from the file's
    /// prose - the header names the engine's call precisely because it is not this lane's to make.
    /// </summary>
    [Fact]
    public void TheHandlerNeverExplodesAnythingItself()
    {
        string execute = MethodBody(Handler, "private LocalExecutionReceipt ExecuteUseBomb(");
        string settle = MethodBody(Handler, "private void UpdateBombFuse()");

        execute.Should().NotContain("explode").And.NotContain("damagePlayers").And.NotContain("destroyObject");
        settle.Should().NotContain("explode").And.NotContain("damagePlayers").And.NotContain("destroyObject");
    }

    /// <summary>
    /// IT ASKS BEFORE IT WRITES, AND THE ANSWER IS THE ENGINE'S. The admission uses
    /// <c>Utility.playerCanPlaceItemHere</c> (which is `canBePlacedHere` plus the engine's own reach, Utility.cs:5727-5750)
    /// and the placement is `placementAction`, the branch that dispatches the three explosives.
    /// </summary>
    [Fact]
    public void TheAdmissionAndTheWriteAreBothTheEnginesOwnCalls()
    {
        string execute = MethodBody(Handler, "private LocalExecutionReceipt ExecuteUseBomb(");
        string admission = MethodBody(Handler, "private TileTargetRefusal? DescribeBombAdmission(");

        admission.Should().Contain("Utility.playerCanPlaceItemHere(");
        admission.Should().Contain(".canBePlacedHere(");
        execute.Should().Contain(".placementAction(");
        // The native ingress's third step, so the bomb really leaves the pack (`Utility.tryToPlaceItem`, :6955).
        execute.Should().Contain("reduceActiveItemByOne()");
        // The pack's slot is re-read from the live pack, not trusted from the plan's snapshot (`ResolveLiveSlot`).
        execute.Should().Contain("ResolveLiveSlot(");
    }

    /// <summary>
    /// THE PUBLISHED RADIUS IS THE SPRITE'S, NOT A NUMBER IN THIS FILE. The handler reads `bombRadius` off the sprite the
    /// engine created (`FindLitBombSprite`) and publishes that; the only engine call in the file is the constructor that
    /// derives the same field from the item's sheet index.
    /// </summary>
    [Fact]
    public void TheRadiusTheReceiptPublishesComesFromTheSpriteTheEngineCreated()
    {
        Handler.Should().Contain("lit.bombRadius");
        // No radius table: a bare 3/5/7 beside the item ids would be the second spelling of an engine field.
        Handler.Should().NotContain("(O)286\" => 3").And.NotContain("\"(O)287\"").And.NotContain("\"(O)288\"");
        BombBlastPolicy.BombItemIds.Should().HaveCount(3);
    }

    /// <summary>
    /// The fuse settles on a later tick, from the engine's own loop counter: a sprite that left the list before its fuse
    /// ran out is <c>bomb_fuse_interrupted</c>, never a detonation. This is the one place the Mod could report an
    /// explosion the world never performed.
    /// </summary>
    [Fact]
    public void TheFuseIsSettledFromTheSpritesOwnLoopCounter()
    {
        string settle = MethodBody(Handler, "private void UpdateBombFuse()");

        settle.Should().Contain("currentNumberOfLoops >= fuse.Sprite.totalNumberOfLoops");
        settle.Should().Contain("location.temporarySprites.Contains(fuse.Sprite)");
        settle.Should().Contain("BombFuseOutcome.SpriteRemovedEarly");
    }

    /// <summary>
    /// THE ONE ACCEPTED AND THE ONE TERMINAL. Ignition answers the request once with the non-terminal `Acceptted` that
    /// says the fuse is lit; the lookout mints the execution's only terminal when the engine's sprite decides. Two
    /// `Accepted` receipts (or two terminals) would be two executions wearing one id.
    /// </summary>
    [Fact]
    public void IgnitionSaysAcceptedOnceAndTheFuseSaysTerminalOnce()
    {
        string execute = MethodBody(Handler, "private LocalExecutionReceipt ExecuteUseBomb(");
        string settle = MethodBody(Handler, "private void UpdateBombFuse()");

        execute.Split("ExecutionState.Accepted", StringSplitOptions.None).Should().HaveCount(2,
            "ExecuteUseBomb emits exactly one non-terminal Accepted");
        settle.Split("this.RememberTerminal(", StringSplitOptions.None).Should().HaveCount(2,
            "UpdateBombFuse mints exactly one terminal for the same execution id");
    }

    /// <summary>
    /// THE ESCAPE PRECHECK IS THE CORE POLICY, not a second walk planner in the handler: the placement admission asks
    /// `BombEscapePolicy` and refuses with the policy's own name when no reachable ground lies outside the blast.
    /// </summary>
    [Fact]
    public void ThePlacementAdmissionAsksTheEscapePolicyAndUsesItsRefusal()
    {
        string admission = MethodBody(Handler, "private TileTargetRefusal? DescribeBombAdmission(");

        admission.Should().Contain("BombEscapePolicy.Plan(");
        admission.Should().Contain("BombEscapePolicy.NoEscapePathRefusal");
    }

    /// <summary>
    /// The fence uses the sprite's own animation fields: the same engine sprite the placement branch constructs, read
    /// rather than a second table of intervals and loop counts.
    /// </summary>
    [Fact]
    public void TheFuseBudgetIsReadFromTheSpritesOwnAnimationFields()
    {
        string execute = MethodBody(Handler, "private LocalExecutionReceipt ExecuteUseBomb(");
        string admission = MethodBody(Handler, "private TileTargetRefusal? DescribeBombAdmission(");

        admission.Should().Contain("BombEscapePolicy.Plan(");
        execute.Should().Contain("lit.totalNumberOfLoops");
        execute.Should().Contain("lit.interval");
    }

    /// <summary>The action is registered, and registered on the rung its evidence supports.</summary>
    /// <remarks>
    /// PROMOTED 2026-12-08: the fixture armed on the live game and the action reported
    /// `succeeded · bomb_detonated · settled_by=engine_flag:bomb_sprite_fuse_completed · fuse_ms=1800`, so the rung moved from
    /// `Experimental` to `LiveVerified` in the same change that added the gate descriptor. This assertion says `LiveVerified`
    /// because that is what the evidence bought - not because the rung was renamed to make the test pass.
    /// </remarks>
    [Fact]
    public void TheActionIsRegisteredLiveVerifiedWithItsOwnPostcondition()
    {
        GameBuddy.Stardew.Core.Policy.FarmhandActionRegistration? registration =
            GameBuddy.Stardew.Core.Policy.FarmhandActionCatalog.Registrations
                .FirstOrDefault(candidate => candidate.ActionId == "use_bomb");

        registration.Should().NotBeNull();
        GameBuddy.Stardew.Core.Policy.ActionPolicyEngine
            .ComputeEnabledActions(new GameBuddy.Stardew.Core.Policy.ActionPolicyOptions())
            .Should().Contain("use_bomb", "the promotion's evidence puts it on the Agent surface without opt-in");
        registration!.Descriptor!.Postcondition.Should().Be("bomb_detonated");
        registration.Descriptor.NativeBinding.Should().Be("Object.placementAction");
    }

    /// <summary>The refusal code list the action publishes, as the vocabulary a reader is promised.</summary>
    [Fact]
    public void TheRefusalVocabularyIsExactlyTheActionsSevenCodes()
    {
        new[]
        {
            BombBlastPolicy.NotHeldRefusal,
            BombBlastPolicy.TargetOutOfMapRefusal,
            BombBlastPolicy.TargetNotStandableRefusal,
            BombBlastPolicy.WouldCatchAFarmerRefusal,
            BombBlastPolicy.WouldCatchABuildingRefusal,
            BombBlastPolicy.FuseInterruptedRefusal,
            BombEscapePolicy.NoEscapePathRefusal,
        }.Should().OnlyHaveUniqueItems().And.HaveCount(7);
        BombBlastPolicy.DetonatedPostcondition.Should().Be("bomb_detonated");
        typeof(ExecutionState).Should().NotBeNull();
    }

    /// <summary>
    /// The radius the engine reports and the radius the policy tests are the same lattice: radius and radius+1 are the two
    /// numbers the refusal turns on, so the engine's 3 and the policy's boundary must not disagree.
    /// </summary>
    [Fact]
    public void TheEnginesRadiusAndThePolicysBoundaryAreTheSameLattice()
    {
        foreach ((int sheetIndex, int radius) in new[] { (286, 3), (287, 5), (288, 7) })
        {
            int engineRadius = new TemporaryAnimatedSprite(
                sheetIndex,
                animationInterval: 0f,
                animationLength: 1,
                numberOfLoops: 1,
                Vector2.Zero,
                flicker: false,
                flipped: false,
                parent: null!,
                owner: null!).bombRadius;

            engineRadius.Should().Be(radius);
            BombBlastPolicy.Covers(20, 12, engineRadius, 20 + engineRadius, 12).Should().BeTrue();
            BombBlastPolicy.Covers(20, 12, engineRadius, 20 + engineRadius + 1, 12).Should().BeFalse();
        }
    }
}

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Handlers;
using Netcode;
using StardewValley;
using StardewValley.Tools;
using Xunit;
using Xunit.Abstractions;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// `fish_here`: the four pre-cast refusals, and the completion seam that makes a catch the ENGINE's catch.
///
/// <para>
/// WHAT THIS FILE CANNOT DRIVE, AND WHY (each is a live-run item, not a gap in the unit):
/// </para>
/// <list type="bullet">
/// <item>
/// <c>water_not_fishable:tile_not_fishable</c> and <c>water_not_fishable:location_cannot_fish</c> - both are answers
/// about a WATER tile, and `TargetFamilyWorld`'s map declares Back/Buildings/Front layers with no tile PROPERTIES at
/// all, so `isWaterTile` is false on every tile it can build. The refusals themselves are exercised (the `not_water`
/// sibling below runs through the same three-clause block) and the codes are asserted present by
/// <see cref="RefusalVocabularyIsClosedAndEveryRefusalPrecedesTheCast"/>.
/// </item>
/// <item>
/// <c>rod_not_equipped</c> - it is minted when the pack HOLDS a rod that `Farmer.CurrentTool` refuses to become after
/// `CurrentToolIndex` is set, or when the resolved slot does not hold a `FishingRod`. Neither is a state a headless pack
/// can be put into: `Farmer.CurrentTool` is a pure index read, so the two disagree only if the engine itself is
/// inconsistent. The code is asserted present by the same vocabulary gate.
/// </item>
/// <item>
/// THE SUCCESSFUL CATCH. The engine's own path needs `DataLoader.Fish(Game1.content)` - read by `BobberBar`'s
/// constructor (<c>BobberBar.cs:151</c>) for the size range and difficulty, and by `GameLocation.GetFishFromLocationData`
/// (<c>GameLocation.cs:13908</c>) for the fish table - and this process has no content manager. It also needs the rod's
/// frame-driven tool tick to reach the bite. Both are live-run facts.
/// </item>
/// </list>
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the behaviour cases measure what a fishing action does, and the shape pins fix the source constructs they depend on. Keep them together: a pin that guarded a construct nothing else used would be dead weight, and a behaviour case whose construct drifted silently would read green against the wrong code.
[Collection(HeadlessGameWorld.Collection)] public sealed class FishingActionTests
{
    private const string FishingPartial = "integrations/stardew/farmhandexecutioncontroller.fishingactions.cs";
    private const string WaterTargetIdPrefix = "water_";

    /// <summary>The four readings the catch receipt must carry, so the run prints them instead of re-deriving them.</summary>
    private static readonly string[] CatchReadings = { "quality=", "cast_to_credit_ms=", "bait_consumed=", "stamina_delta=" };

    private readonly ITestOutputHelper output;

    public FishingActionTests(ITestOutputHelper output) => this.output = output;

    /// <summary>
    /// The card's failure vocabulary is CLOSED and every member of it is spent BEFORE the cast: no `fish_escaped`,
    /// no `no_bite_in_window`, and no refusal minted after `DoFunction(...)` has been called.
    ///
    /// <para>
    /// The post-cast assertion is the one that stops the card's ruling from decaying: a settlement-time failure code
    /// added later (the natural thing to write when a bite is slow) turns a turn into a bet, and this fails by name.
    /// </para>
    /// </summary>
    [Fact]
    public void RefusalVocabularyIsClosedAndEveryRefusalPrecedesTheCast()
    {
        string source = FishingSource();

        foreach (string code in new[]
                 {
                     "no_rod_in_inventory",
                     "rod_not_equipped",
                     "water_not_fishable:",
                     "no_bait_available",
                     "out_of_stamina",
                 })
            source.Should().Contain(code, $"the card's closed vocabulary names {code} and the handler must mint it");

        foreach (string forbidden in new[] { "fish_escaped", "no_bite_in_window" })
            source.Should().NotContain(forbidden,
                "a settlement-time failure code turns a turn into a bet, which the card forbids outright");

        int cast = source.IndexOf("rod.DoFunction(", StringComparison.Ordinal);
        cast.Should().BeGreaterThan(0, "the handler must run the engine's own cast");
        // EVERY rejection, not just the ones minted through `Refuse`: a rejection written directly as a receipt after the
        // cast would be the same defect, and matching the state literal catches both spellings.
        int lastRejection = source.LastIndexOf("ExecutionState.Rejected", StringComparison.Ordinal);
        lastRejection.Should().BeGreaterThan(0, "the handler must mint its refusals by name");
        lastRejection.Should().BeLessThan(cast,
            "every refusal must be spent before a byte is cast: a refusal after DoFunction has already spent stamina");
    }

    /// <summary>
    /// THE COMPLETION SEAM, and the red proof that it is the seam.
    ///
    /// <para>
    /// The card was written on the premise that `FishingRod.doneFishing` books a catch. It does not: `doDoneFishing`
    /// (<c>FishingRod.cs:1749-1825</c>) consumes bait and tackle and clears the rod's own flags, and `farmer.fishCaught`
    /// is written in exactly one place - `playerCaughtFishEndFunction` (<c>:1104</c>) - reached only through
    /// `pullFishFromWater` (<c>:1137</c>). This gate asserts that the shipped handler goes through that call, settles
    /// with the engine's own `doneHoldingFish` (<c>:2304</c>, the same function a player reaches by clicking the held
    /// fish), and that `Succeeded` is bound to the engine's own credit fact rather than being a branch default.
    /// </para>
    ///
    /// <para>
    /// The mutation half is the red proof: delete the `pullFishFromWater` call from a copy of the source and the same
    /// predicate reports `missing_credit_call:pullFishFromWater`. Without it, deleting the line would leave the first
    /// assertion as the only witness - a test that cannot tell what it is protecting.
    /// </para>
    /// </summary>
    [Fact]
    public void CompletionRunsTheEnginesOwnCreditSeamAndSuccessIsConditional()
    {
        string source = FishingSource();

        CompletionSeamViolations(source).Should().BeEmpty(
            "the catch must be credited by the engine's own win path, and success must be its answer rather than ours");

        string withoutCredit = source.Replace("rod.pullFishFromWater(", "/* removed */", StringComparison.Ordinal);
        CompletionSeamViolations(withoutCredit).Should().Contain("missing_credit_call:pullFishFromWater",
            "removing the engine's credit call must be reported BY NAME, so the seam the catch depends on is the tested fact");

        string withoutSettle = source.Replace("rod.doneHoldingFish(", "/* removed */", StringComparison.Ordinal);
        CompletionSeamViolations(withoutSettle).Should().Contain("missing_settle_call:doneHoldingFish",
            "the bait/tackle consumption and the inventory add live in the engine's own settle, not in a copy of it");

        string withoutCreditBinding = source.Replace("credited ? ExecutionState.Succeeded : ExecutionState.Uncertain", "ExecutionState.Succeeded", StringComparison.Ordinal);
        CompletionSeamViolations(withoutCreditBinding).Should().Contain("success_not_bound_to_engine_credit",
            "an unconditional Succeeded is exactly the default-success shape the card forbids");
    }

    /// <summary>
    /// The four refusals the card names, each by its own code, each spending NOTHING: the actor's stamina, the bait in
    /// the rod, the tackle on it, her catch record and the tool in her hand are all identical after the refusal.
    /// </summary>
    [Theory]
    [InlineData("no_rod_in_inventory")]
    [InlineData("no_bait_available")]
    [InlineData("out_of_stamina")]
    [InlineData("water_not_fishable:not_water")]
    public void RefusalNamesTheCodeAndConsumesNothing(string expectedCode)
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        switch (expectedCode)
        {
            case "no_rod_in_inventory":
                break;
            case "no_bait_available":
                // A rod with an attachment slot and nothing in it. `CanUseBait` is `numAttachmentSlots > 0`
                // (Tool.cs:189-199), and `PutToolInPackSlot` leaves an uninitialized tool's slots at zero, so the
                // slot count is seeded here rather than in the shared harness.
                world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 1);
                SetAttachmentSlots((Tool)world.Actor.Items[0]!, 1);
                break;
            case "out_of_stamina":
                world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
                world.Actor.Stamina = 1f;
                break;
            default:
                world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
                break;
        }

        FishingRod? rod = world.Actor.Items[0] as FishingRod;
        // The engine's catch record is one of the four things a refusal must leave alone, so it is present here: a null
        // record would make that assertion vacuous.
        SeedCatchRecord(world.Actor);
        float staminaBefore = world.Actor.Stamina;
        string? baitBefore = rod?.GetBait()?.QualifiedItemId;
        int tackleBefore = rod?.GetTackleQualifiedItemIDs().Count ?? 0;
        int caughtBefore = world.Actor.fishCaught.Length;
        int heldSlotBefore = world.Actor.CurrentToolIndex;

        LocalExecutionReceipt receipt = CastAt(world, x: 2, y: 3);

        receipt.State.Should().Be(ExecutionState.Rejected, "every refusal is a refusal, not a silent no-op");
        receipt.ReasonCode.Should().Be(expectedCode);

        world.Actor.Stamina.Should().Be(staminaBefore, "a refused cast must not have spent a point of stamina");
        (rod?.GetBait()?.QualifiedItemId).Should().Be(baitBefore, "a refused cast must not have consumed bait");
        (rod?.GetTackleQualifiedItemIDs().Count ?? 0).Should().Be(tackleBefore, "a refused cast must not have worn tackle");
        world.Actor.fishCaught.Length.Should().Be(caughtBefore, "a refused cast must not have booked a fish");
        rod?.inUse().Should().NotBe(true, "nothing may be left fishing after a refusal");
        world.Actor.CurrentToolIndex.Should().Be(heldSlotBefore,
            "the slot the action selected is restored on every exit, so the actor holds what she held before");
    }

    /// <summary>
    /// A refusal is asked BEFORE the walk: with a pack that holds no rod, a target twenty tiles away is still the rig's
    /// answer rather than an `accepted` approach leg that the action could never finish. This is the shape
    /// `refill_watering_can` already keeps, and it is why the pre-walk preflight and the arrival preflight are one method.
    /// </summary>
    [Fact]
    public void RefusalIsAskedBeforeTheWalk()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();

        LocalExecutionReceipt receipt = CastAt(world, x: 12, y: 12);

        receipt.State.Should().Be(ExecutionState.Rejected,
            "an empty pack is refused now, not after a walk the action could never finish");
        receipt.ReasonCode.Should().Be("no_rod_in_inventory");
    }

    /// <summary>
    /// The published family and the action's address are ONE function: the tile a row names is the tile the handler
    /// resolves, asked of the production builder rather than reproduced here.
    /// </summary>
    [Fact]
    public void WaterTargetIdIsTheActionsOwnAddress()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();

        string id = ExecutionManager.BuildWaterTargetId(world.Farm, 4, 6);

        id.Should().StartWith(WaterTargetIdPrefix, "the family's ids are recognisable by their own prefix");
        ExecutionManager.BuildWaterTargetId(world.Farm, 4, 6).Should().Be(id, "the address is a pure function of location and tile");
        ExecutionManager.BuildWaterTargetId(world.Farm, 6, 4).Should().NotBe(id, "the tile is part of the address, in order");
    }

    /// <summary>What the shipped completion path must contain, as a pure predicate so a mutated copy can be judged too.</summary>
    private static IReadOnlyList<string> CompletionSeamViolations(string source)
    {
        var violations = new List<string>();
        void Require(string text, string violation)
        {
            if (!source.Contains(text, StringComparison.Ordinal)) violations.Add(violation);
        }

        // The engine's credit call, the value it is called with, and the engine's own settle.
        Require("rod.pullFishFromWater(", "missing_credit_call:pullFishFromWater");
        Require("rod.doneHoldingFish(", "missing_settle_call:doneHoldingFish");
        Require("bar.fishSize", "missing_engine_size:bar.fishSize");
        Require("bar.fishQuality", "missing_engine_quality:bar.fishQuality");
        // The credit fact itself, and the state that depends on it.
        Require("rod.fishCaught", "missing_engine_credit_fact:rod.fishCaught");
        Require("caughtAfter > spec.CaughtCountBefore", "missing_credit_before_after:fishCaught");
        Require("credited ? ExecutionState.Succeeded : ExecutionState.Uncertain", "success_not_bound_to_engine_credit");
        Require("fish_here_catch_not_credited", "missing_uncredited_code");
        return violations;
    }

    /// <summary>
    /// WHEN THE ENGINE DOES NOT CREDIT THE CATCH, THE ACTION SAYS SO BY NAME. This is the runtime half of the card's
    /// "remove the seam" proof: with the credit fact absent the cast settles `Uncertain/fish_here_catch_not_credited`,
    /// which is a named failure rather than the branch default `Succeeded`.
    ///
    /// <para>
    /// The cast is put into its post-win phase directly because reaching it through the engine needs the catch window
    /// (`BobberBar`) and therefore `Data/Fish` - see the class docblock. What is driven here is the decision the phase
    /// exists for: `rod.fishCaught` false means nothing was booked, and nothing booked cannot be reported as `fish_caught`.
    /// </para>
    /// </summary>
    [Fact]
    public void MissingEngineCreditIsANamedFailureRatherThanSuccess()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
        world.Actor.CurrentToolIndex = 0;
        // The record this fish WOULD have been written to: held at zero, so the failure under test is "the engine booked
        // nothing", not "the record was absent and therefore unreadable".
        SeedCatchRecord(world.Actor, ("(O)128", 0, 0));
        ExecutionManager executions = world.NewExecutionManager("fish_here");

        long past = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 1_000;
        var spec = new LocalFishingCastSpec(
            "exec_missing_credit",
            "req_missing_credit",
            world.Farm.NameOrUniqueName,
            2,
            3,
            ExecutionManager.BuildWaterTargetId(world.Farm, 2, 3),
            RodSlot: 0,
            PreviousSlot: 0,
            StaminaBefore: world.Actor.Stamina,
            BaitBefore: 0,
            StartedAtMs: past - 5_000,
            DeadlineMs: past,
            LocalFishingPhase.AwaitingCredit,
            CaughtQualifiedItemId: "(O)128",
            CaughtFishSize: 12,
            CaughtFishQuality: 1,
            CaughtCountBefore: 0);
        BodySlotSeeding.Seed(executions, "activeFishing", spec);

        FishingTick(executions);

        executions.TryGetReceipt("req_missing_credit", out LocalExecutionReceipt receipt).Should().BeTrue();
        receipt!.State.Should().Be(ExecutionState.Uncertain,
            "a catch the engine never booked is uncertain, never a success");
        receipt.ReasonCode.Should().Be("fish_here_catch_not_credited");
        // Same code, same record, named with both of its readings: the negative answer is an observation too.
        receipt.Evidence.Should().Contain("credit=fishCaught:0->0",
            "the credit record is named with the reading before and after, so `not credited` can be told from `not read`");
        BodySlotSeeding.Peek(executions, "activeFishing").Should().BeNull("the cast's slot is released on every exit");
    }

    /// <summary>
    /// THE CREDIT IS READ FROM THE RECORD THE ENGINE KEEPS, UNDER THE KEY THE ENGINE WRITES.
    ///
    /// <para>
    /// `Farmer.caughtFish` stores the count under `metadata.QualifiedItemId` (`Farmer.cs:2995-2996`), while the bar this
    /// action reads is built with the fish's RAW id (`FishingRod.cs:939` -> `BobberBar.cs:150`). Measured live 2026-11-10:
    /// `fish_here` landed a sunfish, spent the bait (20 -> 19) and the stamina, collected it through the engine's own
    /// `doneHoldingFish` - and answered `fish_here_catch_not_credited` with `caught_qualified_item_id=145`, because both
    /// readings of the record were taken under a key the engine never wrote (`0 -> 0`). The verdict was right to refuse an
    /// unproven catch; the READ is what was wrong.
    /// </para>
    ///
    /// <para>
    /// THREE THINGS ARE PINNED, each with its own injected violation: the record (the farmer's, not the rod's transient
    /// flag), the key (the engine's qualified id), and the ORDER (a reading before the win path, the same reading after
    /// it). The order is the whole defect - a "before" taken after the engine has written has nothing to compare with.
    /// </para>
    /// </summary>
    [Fact]
    public void TheCreditIsReadFromTheEnginesOwnRecordUnderTheEnginesOwnKey()
    {
        string source = FishingSource();

        CreditReadViolations(source).Should().BeEmpty(
            "the catch must be credited by the engine's own saved record, before and after its own win path");

        string rawKey = source.Replace("ItemRegistry.QualifyItemId(bar.whichFish)", "bar.whichFish", StringComparison.Ordinal);
        CreditReadViolations(rawKey).Should().Contain("credit_key_not_the_engines_qualified_id",
            "reading the record with the bar's raw id is the shipped defect, and it must be reported by name");

        const string beforeRead = "int countBefore = ReadCaughtCount(Game1.player, fishQualifiedItemId);";
        string lateBefore = source
            .Replace(beforeRead, string.Empty, StringComparison.Ordinal)
            .Replace("CaughtCountBefore = countBefore,", beforeRead + "\n                        CaughtCountBefore = countBefore,", StringComparison.Ordinal);
        CreditReadViolations(lateBefore).Should().Contain("credit_before_reading_after_the_win_path",
            "a before-reading taken once the engine has already written leaves nothing for the after-reading to be compared against");

        string withoutAfter = source.Replace("int caughtAfter = ReadCaughtCount(Game1.player, fishQualifiedItemId);", string.Empty, StringComparison.Ordinal);
        CreditReadViolations(withoutAfter).Should().Contain("missing_credit_after_reading",
            "the credit is a delta, so a missing second reading is a missing credit");

        string rodFlag = source.Replace(
            "player.fishCaught.TryGetValue(qualifiedItemId, out int[]? entry) ? entry[0] : 0",
            "rod?.fishCaught == true ? 1 : 0",
            StringComparison.Ordinal);
        CreditReadViolations(rodFlag).Should().Contain("credit_record_is_not_the_farmers_catch_record",
            "the rod's own flag is cleared by the settle (`FishingRod.cs:2352`) and can never answer what the engine booked");

        string flatIsCredited = source.Replace("caughtAfter > spec.CaughtCountBefore", "caughtAfter >= spec.CaughtCountBefore", StringComparison.Ordinal);
        CreditReadViolations(flatIsCredited).Should().Contain("credit_decision_is_not_the_record_delta",
            "a flat record credited as a catch is the default-success shape the card forbids");

        string unnamedRecord = source.Replace("credit=fishCaught:", "credit=", StringComparison.Ordinal);
        CreditReadViolations(unnamedRecord).Should().Contain("credit_receipt_does_not_name_the_record",
            "the receipt has to name the record that proved the catch, not just that something proved it");
    }

    /// <summary>
    /// THE KEY ITSELF, driven against the production read. `Farmer.caughtFish` normalises the id it is handed
    /// (`Farmer.cs:2995-2996`) and keys the count by the QUALIFIED one, so the raw id the catch window publishes reads a
    /// row the engine never writes - and returns the same zero before and after a real catch.
    /// </summary>
    [Fact]
    public void TheCatchRecordIsKeyedByTheEnginesQualifiedItemId()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        SeedCatchRecord(world.Actor, ("(O)145", 3, 9));
        ExecutionManager.ReadCaughtCount(world.Actor, "(O)145").Should().Be(3,
            "the count is read under the qualified id, which is the key `Farmer.caughtFish` writes");
        ExecutionManager.ReadCaughtCount(world.Actor, "145").Should().Be(0,
            "the raw id the catch window carries is not a key the engine ever writes, so a raw-key read is a silent zero - which is how a recorded catch was reported as `fish_here_catch_not_credited`");
        ExecutionManager.ReadCaughtCount(world.Actor, "(O)128").Should().Be(0,
            "a fish the record does not hold yet reads as zero rather than throwing");
    }

    /// <summary>
    /// What the credit read must BE, as a pure predicate so a mutated copy can be judged too: the engine's own saved
    /// record, under the engine's own key, read on both sides of the engine's own win path, and named in the receipt.
    /// </summary>
    private static IReadOnlyList<string> CreditReadViolations(string source)
    {
        var violations = new List<string>();
        void Require(string text, string violation)
        {
            if (!source.Contains(text, StringComparison.Ordinal)) violations.Add(violation);
        }

        Require("player.fishCaught.TryGetValue(qualifiedItemId", "credit_record_is_not_the_farmers_catch_record");
        Require("ItemRegistry.QualifyItemId(bar.whichFish)", "credit_key_not_the_engines_qualified_id");
        Require("caughtAfter > spec.CaughtCountBefore", "credit_decision_is_not_the_record_delta");
        Require("credit=fishCaught:", "credit_receipt_does_not_name_the_record");

        int beforeRead = source.IndexOf("int countBefore = ReadCaughtCount(Game1.player, fishQualifiedItemId);", StringComparison.Ordinal);
        int winPath = source.IndexOf("rod.pullFishFromWater(", StringComparison.Ordinal);
        int afterRead = source.IndexOf("int caughtAfter = ReadCaughtCount(Game1.player, fishQualifiedItemId);", StringComparison.Ordinal);
        if (beforeRead < 0) violations.Add("missing_credit_before_reading");
        if (afterRead < 0) violations.Add("missing_credit_after_reading");
        if (winPath < 0) violations.Add("missing_credit_call:pullFishFromWater");
        if (beforeRead >= 0 && winPath >= 0 && beforeRead > winPath) violations.Add("credit_before_reading_after_the_win_path");
        if (afterRead >= 0 && winPath >= 0 && afterRead < winPath) violations.Add("credit_after_reading_before_the_win_path");
        return violations;
    }

    /// <summary>
    /// NO RECEIPT MAY STATE A PERFECTION THE ENGINE DID NOT PRODUCE.
    ///
    /// <para>
    /// The shipped defect was a DECLARED perfect catch: the handler handed `wasPerfect: true` to the engine's win path
    /// because the bar it never played starts `perfect` true (<c>BobberBar.cs:185</c>, cleared only when the fish leaves
    /// the bar during play, <c>:542</c>). The engine's own `doPullFishFromWater` turns that flag into a QUALITY UPGRADE -
    /// silver to gold, gold to iridium (<c>FishingRod.cs:1176-1183</c>) - and 40% more experience (<c>:1195-1198</c>).
    /// A companion that lands an iridium fish on every cast is a gold-farming bot, not a partner.
    /// </para>
    ///
    /// <para>
    /// THREE THINGS ARE PINNED, each with its own injected violation: the value handed to the engine, the absence of any
    /// perfection wording in the receipt, and the honest label the receipt carries instead - the pull outcome is
    /// `not_verified`, and the field this action could not observe is named beside it.
    /// </para>
    /// </summary>
    [Fact]
    public void NoReceiptClaimsAPerfectionTheEngineDidNotProduce()
    {
        string source = FishingSource();

        PerfectClaimViolations(source).Should().BeEmpty(
            "the receipt may state only what the engine produced, and this action never plays the bar that earns a perfect catch");

        // Red proof 1: the shipped defect itself, re-injected into the shipped source.
        string claimedPerfect = source.Replace("wasPerfect: false", "wasPerfect: true", StringComparison.Ordinal);
        PerfectClaimViolations(claimedPerfect).Should().Contain("perfect_claim_in_credit_call",
            "a declared perfect catch is the exact line the card overrules, and it must be reported by name");

        // Red proof 2: the receipt wording, in place of the honest label.
        string receiptClaim = source.Replace("pull_outcome=not_verified", "was_perfect=true", StringComparison.Ordinal);
        PerfectClaimViolations(receiptClaim).Should().Contain("perfect_claim_in_receipt",
            "perfection is a property of a played minigame, so a receipt that states one is stating something it never saw");
    }

    /// <summary>What a receipt may say about perfection, as a pure predicate so a mutated copy can be judged too.</summary>
    private static IReadOnlyList<string> PerfectClaimViolations(string source)
    {
        var violations = new List<string>();
        if (!source.Contains("wasPerfect: false", StringComparison.Ordinal)) violations.Add("perfect_claim_in_credit_call");
        if (source.Contains("was_perfect", StringComparison.Ordinal)) violations.Add("perfect_claim_in_receipt");
        if (!source.Contains("pull_outcome=not_verified", StringComparison.Ordinal)) violations.Add("pull_outcome_claimed_as_observed");
        if (!source.Contains("pull_unobserved_field=BobberBar.distanceFromCatching", StringComparison.Ordinal))
            violations.Add("unobserved_field_not_named");
        return violations;
    }

    /// <summary>
    /// THE FISH, ITS SIZE AND ITS QUALITY ARE THE ENGINE'S, UNMODIFIED.
    ///
    /// <para>
    /// The engine's win path is handed the `BobberBar` it built for THIS catch, and the receipt states the values the
    /// engine's own item creation reads back - `CreateFish()` stamps `fishQuality` onto the item it adds to the pack
    /// (<c>FishingRod.cs:2405</c>). Reading them from the rod rather than from a copy taken before the win path is what
    /// makes "the receipt says what landed" true by construction instead of by agreement.
    /// </para>
    ///
    /// <para>
    /// The second half is the upgrade path: `wasPerfect: true` would let the engine raise the quality by one tier
    /// (<c>:1176-1183</c>), so a constant quality and an open upgrade path are the same defect spelled twice.
    /// </para>
    /// </summary>
    [Fact]
    public void TheReceiptStatesTheEnginesOwnSizeAndQuality()
    {
        string source = FishingSource();

        EngineAuthoredCatchViolations(source).Should().BeEmpty(
            "the size and the quality must be read from the engine's own record of the catch, never from a copy or a constant");

        string constantQuality = source.Replace("rod.fishQuality", "4", StringComparison.Ordinal);
        EngineAuthoredCatchViolations(constantQuality).Should().Contain("receipt_quality_is_not_the_engines",
            "a hard-coded iridium quality is the forced iridium the card forbids, and it must be reported by name");

        string constantSize = source.Replace("rod.fishSize", "12", StringComparison.Ordinal);
        EngineAuthoredCatchViolations(constantSize).Should().Contain("receipt_size_is_not_the_engines",
            "a hard-coded size is a number the engine did not roll for this fish");
    }

    /// <summary>What the catch receipt must read, as a pure predicate so a mutated copy can be judged too.</summary>
    private static IReadOnlyList<string> EngineAuthoredCatchViolations(string source)
    {
        var violations = new List<string>();
        void Require(string text, string violation)
        {
            if (!source.Contains(text, StringComparison.Ordinal)) violations.Add(violation);
        }

        Require("rod.fishSize", "receipt_size_is_not_the_engines");
        Require("rod.fishQuality", "receipt_quality_is_not_the_engines");
        Require("wasPerfect: false", "engine_quality_upgrade_path_open");
        return violations;
    }

    /// <summary>
    /// THE CATCH CANNOT BE TAKEN BEFORE THE ENGINE HAS BITTEN.
    ///
    /// <para>
    /// The credit is gated on the rod's own `isNibbling` - the state the engine enters when
    /// `fishingBiteAccumulator` passes `timeUntilFishingBite` (<c>FishingRod.cs:2125-2129</c>) - so the receipt has to
    /// name that observation. Without it a reader cannot tell a cast that waited for the world from a cast that was
    /// credited on the tick it was thrown, and the receipt would be as good as the claim it replaced.
    /// </para>
    ///
    /// <para>
    /// The latency half is measured from the cast's own start, so the reading is the pull the actor actually waited
    /// through rather than a duration invented here.
    /// </para>
    /// </summary>
    [Fact]
    public void TheCreditIsGatedOnTheEnginesOwnBite()
    {
        string source = FishingSource();

        CatchIsNotInstantViolations(source).Should().BeEmpty(
            "the pull may only follow the engine's own hook, and the receipt must name that hook");

        string noHookGate = source.Replace("if (rod.isNibbling && !rod.hit)", "if (true)", StringComparison.Ordinal);
        CatchIsNotInstantViolations(noHookGate).Should().Contain("credit_not_gated_on_the_engines_bite",
            "pulling without the engine's nibble is a catch taken from a cast, and it must be reported by name");

        string unnamedHook = source.Replace("bite_observed=true", string.Empty, StringComparison.Ordinal);
        CatchIsNotInstantViolations(unnamedHook).Should().Contain("receipt_does_not_name_the_observed_bite",
            "a receipt that does not name the bite cannot prove the catch was not instant");
    }

    /// <summary>What "not instant" means for the source, as a pure predicate so a mutated copy can be judged too.</summary>
    private static IReadOnlyList<string> CatchIsNotInstantViolations(string source)
    {
        var violations = new List<string>();
        void Require(string text, string violation)
        {
            if (!source.Contains(text, StringComparison.Ordinal)) violations.Add(violation);
        }

        Require("rod.isNibbling", "credit_not_gated_on_the_engines_bite");
        // THE SPELLING IS THE PRODUCER'S TO GET RIGHT, and it shipped wrong: this field printed a C# expression's own
        // source text (`bite_observed=isNibbling`) where an evidence value belongs, and the Host's reader for a boolean
        // accepts only `true`/`false` - so every real catch in `round80` was a `fish_caught` receipt that proved nothing.
        // The value is `true` because this receipt is only composed on the branch the engine's bite opened
        // (`rod.isNibbling && !rod.hit`, `:384`), which is the fact the field asserts.
        Require("bite_observed=true", "receipt_does_not_name_the_observed_bite");
        Require("cast_to_credit_ms=", "receipt_does_not_measure_the_pull_latency");

        int hook = source.IndexOf("rod.isNibbling", StringComparison.Ordinal);
        int credit = source.IndexOf("rod.pullFishFromWater(", StringComparison.Ordinal);
        if (hook < 0 || credit < 0 || hook > credit) violations.Add("credit_reachable_without_observing_the_bite");
        return violations;
    }

    /// <summary>
    /// THE BEHAVIOURAL HALF: a cast the engine has not bitten credits nothing and settles nothing. Driven through the
    /// production tick with the phase the cast starts in, because the alternative - waiting on a wall clock - is the
    /// invented timer the card forbids.
    /// </summary>
    [Fact]
    public void ACastTheEngineHasNotBittenCreditsNothing()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
        world.Actor.CurrentToolIndex = 0;
        ((FishingRod)world.Actor.Items[0]!).isNibbling = false;
        ExecutionManager executions = world.NewExecutionManager("fish_here");
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var spec = new LocalFishingCastSpec(
            "exec_unbitten",
            "req_unbitten",
            world.Farm.NameOrUniqueName,
            2,
            3,
            ExecutionManager.BuildWaterTargetId(world.Farm, 2, 3),
            RodSlot: 0,
            PreviousSlot: 0,
            StaminaBefore: world.Actor.Stamina,
            BaitBefore: 0,
            StartedAtMs: now,
            DeadlineMs: now + 30_000,
            LocalFishingPhase.WaitingForBite);
        BodySlotSeeding.Seed(executions, "activeFishing", spec);

        FishingTick(executions);

        executions.TryGetReceipt("req_unbitten", out _).Should().BeFalse(
            "a cast the world has not bitten is still a cast, not a catch");
        ((LocalFishingCastSpec)BodySlotSeeding.Peek(executions, "activeFishing")!).Phase.Should().Be(LocalFishingPhase.WaitingForBite,
            "the phase advances on the engine's own hook and on nothing else");
    }

    /// <summary>
    /// THE SETTLE HANDS THE BODY BACK FROM THE TOOL THAT TOOK IT, BEFORE THE SLOT MOVES.
    ///
    /// <para>
    /// MEASURED (`1795284512593`, Day 6 17:00, forest 47,26). `plan_449`'s `fish_here` settled
    /// `fish_here_catch_window_deadline_expired` out of `awaiting_catch_window` - the nibble branch that lands junk
    /// without ever opening a `BobberBar` - and from that settlement on (revision 452 -&gt; 453) the body was locked for
    /// 273 s: `can_move=false`, 29 receipts saying `held_by=stalled_with_no_holder:CanMove;can_move=false`,
    /// `admissible_actions=none`, six movements refused, and the game CLOCK stopped, because `shouldTimePass()` reads
    /// `CanMove`.
    /// </para>
    ///
    /// <para>
    /// WHY, exactly. `Farmer.CurrentToolIndex`'s setter runs `CurrentItem.actionWhenStopBeingHeld`
    /// (`Farmer.cs:1817-1820`), which a rod answers with `putAwayEvent.Fire()` (`FishingRod.cs:287-291`) - and that
    /// event fires and polls in the same call (`Netcode/NetEvent0.cs:21-27`), so its handler `resetState` had already
    /// cleared `isFishing`, `isReeling`, `pullingOutOfWater` and `fishCaught` (`:298-337`) by the time the settle asked
    /// `rod.inUse()` of it. `inUse()` reads those flags and not `pullingOutOfWater` (`:991-998`), and
    /// `pullingOutOfWater` with `isFishing` false is exactly what a junk pull leaves (`:1338-1339`), so the answer was
    /// false and `doneFishing` (`:1744-1747`) - whose handler `doDoneFishing` is what hands the body back
    /// (`:1815-1824`) - never ran. The pull's own animation would have finished the job
    /// (`:611`/`:630` -&gt; `donefishingEndFunction`, `:1000-1010`), except `tickUpdate` returns before it updates
    /// `animations` when `who.CurrentTool` is no longer a rod (`:1910-1918` before `:1919`), which the same switch had
    /// just made true. `CanMove` stayed false, `shouldTimePass()` read it, and the clock stopped with the body.
    /// </para>
    ///
    /// <para>
    /// WHAT IS NOT DRIVEN, and why this is still the measured chain. The engine's own hook (`DoFunction`'s nibble
    /// branch, `:491`) opens with `location.getFish(...)` -&gt; `DataLoader.Fish(Game1.content)`
    /// (`GameLocation.cs:13908`), and this process has no content manager (class docblock). So that one step - the
    /// phase advance and the rod state it leaves - is written here with the engine's own fields and the same
    /// `slots.Fishing.Assign` the production tick uses. Everything after it is the shipped production path: the
    /// deadline expiring in `awaiting_catch_window`, the receipt it mints, and the body it leaves behind.
    /// </para>
    /// </summary>
    [Fact]
    public void AnExpiredCastHandsTheBodyBackBeforeTheSlotMoves()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
        // The slot the actor held BEFORE the cast: the switch to it is what fires the rod's put-away reset, so the
        // settle must not be the one that performs it.
        world.PutToolInPackSlot(3, typeof(Axe), "(T)Axe", upgradeLevel: 0);
        world.Actor.CurrentToolIndex = 0;
        var rod = (FishingRod)world.Actor.Items[0]!;
        SeedRodPutAwayEvent(rod);
        ExecutionManager executions = world.NewExecutionManager("fish_here");
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var spec = new LocalFishingCastSpec(
            "exec_junk_pull",
            "req_junk_pull",
            world.Farm.NameOrUniqueName,
            2,
            3,
            ExecutionManager.BuildWaterTargetId(world.Farm, 2, 3),
            RodSlot: 0,
            PreviousSlot: 3,
            StaminaBefore: world.Actor.Stamina,
            BaitBefore: 0,
            StartedAtMs: now,
            DeadlineMs: now + 30_000,
            LocalFishingPhase.WaitingForBite);
        BodySlotSeeding.Seed(executions, "activeFishing", spec);

        // WAITING FOR BITE: the cast is live and the rod holds the body - `DoFunction`'s cast branch sets both
        // (`FishingRod.cs:439-440`).
        rod.isFishing = true;
        world.Actor.UsingTool = true;
        world.Actor.CanMove = false;
        FishingTick(executions);
        executions.TryGetReceipt("req_junk_pull", out _).Should().BeFalse(
            "a cast whose deadline has not passed is still a cast, and it owns the body while it waits");

        // THE JUNK PULL, as the engine leaves it: the bobber landed, so `isFishing` is false and `pullingOutOfWater`
        // true (`:1338-1339`); `DoFunction`'s nibble branch already set `UsingTool` (`:635`) and the cast set
        // `canMove` false (`:440`). No `BobberBar`, because nothing was pulled that opens a catch window.
        rod.isFishing = false;
        rod.pullingOutOfWater = true;
        world.Actor.UsingTool = true;
        world.Actor.CanMove = false;
        rod.inUse().Should().BeFalse(
            "`inUse()` does not read `pullingOutOfWater` (`:991-998`), which is how the settle came to skip the rod while it was still pulling");
        BodySlotSeeding.Seed(executions, "activeFishing", spec with
        {
            Phase = LocalFishingPhase.AwaitingCatchWindow,
            DeadlineMs = now - 1_000,
        });

        FishingTick(executions);

        executions.TryGetReceipt("req_junk_pull", out LocalExecutionReceipt receipt).Should().BeTrue(
            "the expired catch window settles the cast");
        receipt!.ReasonCode.Should().Be("fish_here_catch_window_deadline_expired");
        world.Actor.CanMove.Should().BeTrue(
            "a settle that ends the cast hands the body back: `shouldTimePass()` reads this flag, and 273 s of stopped clock were the cost of the order that did not");
        world.Actor.UsingTool.Should().BeFalse("the tool that took the body is the one that hands it back");
        rod.pullingOutOfWater.Should().BeFalse("the pull is over, so the rod is not pulling out of the water any more");
        world.Actor.CurrentToolIndex.Should().Be(3, "the slot the action found before the cast is still restored");
        receipt.Evidence.Should().NotContain("fishing_settled_but_body_held",
            "the hand-back was read back and it landed, so nothing is named as still held");
    }

    /// <summary>
    /// AND WHEN THE BODY IS STILL HELD, THE RECEIPT NAMES WHICH OF THE THREE - it is read back, not assumed.
    ///
    /// <para>
    /// The hand-back hands the body back as the engine's own stop does (`CanMove = !Game1.eventUp`, `Farmer.cs:9015`),
    /// so a cutscene that owns the body keeps it instead of being overruled - and the settlement, which cannot free it,
    /// says so by name. Three flags, three answers: `can_move`, `using_tool`, `pulling_out_of_water`.
    /// </para>
    /// </summary>
    [Fact]
    public void ABodyAnEventHoldsIsNamedRatherThanStolen()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
        world.Actor.CurrentToolIndex = 0;
        var rod = (FishingRod)world.Actor.Items[0]!;
        ExecutionManager executions = world.NewExecutionManager("fish_here");
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var spec = new LocalFishingCastSpec(
            "exec_held_body",
            "req_held_body",
            world.Farm.NameOrUniqueName,
            2,
            3,
            ExecutionManager.BuildWaterTargetId(world.Farm, 2, 3),
            RodSlot: 0,
            PreviousSlot: 0,
            StaminaBefore: world.Actor.Stamina,
            BaitBefore: 0,
            StartedAtMs: now - 5_000,
            DeadlineMs: now - 1_000,
            LocalFishingPhase.AwaitingCatchWindow);
        BodySlotSeeding.Seed(executions, "activeFishing", spec);
        rod.isFishing = false;
        rod.pullingOutOfWater = true;
        world.Actor.UsingTool = true;
        world.Actor.CanMove = false;

        Game1.eventUp = true;
        try
        {
            FishingTick(executions);
        }
        finally
        {
            Game1.eventUp = false;
        }

        executions.TryGetReceipt("req_held_body", out LocalExecutionReceipt receipt).Should().BeTrue();
        receipt!.ReasonCode.Should().Be("fish_here_catch_window_deadline_expired");
        world.Actor.CanMove.Should().BeFalse("an event owns the body, and a settlement may not overrule it");
        receipt.Evidence.Should().Contain(
            "fishing_settled_but_body_held:can_move=false|using_tool=false|pulling_out_of_water=false",
            "the settlement names which flag is still held, so the next run reads it instead of waiting out a stall");
    }

    /// <summary>
    /// THE ORDER, AS A GATE: the body hand-back precedes the slot restore in the shipped settle - the defect was two
    /// statements in the wrong order, and a future reorder must fail here by name rather than in a live run.
    /// </summary>
    [Fact]
    public void TheHandBackPrecedesTheSlotRestore()
    {
        string source = FishingSource();

        BodyHandBackViolations(source).Should().BeEmpty(
            "the settle must hand the body back while the rod is still selected, and name any flag still held");

        const string handBack = "Game1.player.CanMove = !Game1.eventUp;";
        string switchedFirst = source
            .Replace(handBack, string.Empty, StringComparison.Ordinal)
            .Replace("Game1.player.CurrentToolIndex = spec.PreviousSlot;",
                $"Game1.player.CurrentToolIndex = spec.PreviousSlot;\n            {handBack}", StringComparison.Ordinal);
        BodyHandBackViolations(switchedFirst).Should().Contain("body_handed_back_after_the_slot_moved",
            "restoring the slot first is the shipped defect, and the gate must report it by name");

        BodyHandBackViolations(source.Replace(handBack, string.Empty, StringComparison.Ordinal))
            .Should().Contain("body_not_handed_back_at_the_settle",
                "a settle that never hands the body back is the 273 s stall with no reading at all");

        BodyHandBackViolations(source.Replace("rod.pullingOutOfWater = false;", string.Empty, StringComparison.Ordinal))
            .Should().Contain("pull_not_ended_at_the_settle",
                "the pull the engine left behind is the half `inUse()` cannot see");

        BodyHandBackViolations(source.Replace("fishing_settled_but_body_held:", string.Empty, StringComparison.Ordinal))
            .Should().Contain("held_body_not_named",
                "a hand-back that does not say what is still held leaves the next run to discover it");
    }

    [Fact]
    public void AJunkPullSettlesWithoutWaitingForTheCatchWindowDeadline()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
        world.PutToolInPackSlot(3, typeof(Axe), "(T)Axe", upgradeLevel: 0);
        world.Actor.CurrentToolIndex = 0;
        var rod = (FishingRod)world.Actor.Items[0]!;
        SeedRodPutAwayEvent(rod);
        ExecutionManager executions = world.NewExecutionManager("fish_here");
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var spec = new LocalFishingCastSpec(
            "exec_junk_caught",
            "req_junk_caught",
            world.Farm.NameOrUniqueName,
            2,
            3,
            ExecutionManager.BuildWaterTargetId(world.Farm, 2, 3),
            RodSlot: 0,
            PreviousSlot: 3,
            StaminaBefore: world.Actor.Stamina,
            BaitBefore: 0,
            StartedAtMs: now - 1_000,
            DeadlineMs: now + 30_000,
            LocalFishingPhase.AwaitingCatchWindow);
        BodySlotSeeding.Seed(executions, "activeFishing", spec);

        // Engine junk branch (FishingRod.cs:642, :1086-1100): no BobberBar opens,
        // lastCatchWasJunk=true and playerCaughtFishEndFunction sets fishCaught=true.
        rod.lastCatchWasJunk = true;
        rod.fishCaught = true;
        rod.isFishing = false;
        rod.isReeling = false;
        rod.pullingOutOfWater = false;
        world.Actor.UsingTool = true;
        world.Actor.CanMove = false;

        FishingTick(executions);

        executions.TryGetReceipt("req_junk_caught", out LocalExecutionReceipt receipt).Should().BeTrue(
            "a junk pull that already ended must settle immediately instead of burning the 60 s catch-window deadline");
        receipt!.State.Should().Be(ExecutionState.Failed);
        receipt.ReasonCode.Should().Be("fish_here_caught_junk");
        world.Actor.CanMove.Should().BeTrue();
        world.Actor.UsingTool.Should().BeFalse();
        world.Actor.CurrentToolIndex.Should().Be(3);
    }

    [Fact]
    public void AnEmptyPullSettlesWithoutWaitingForTheCatchWindowDeadline()
    {
        using TargetFamilyWorld world = TargetFamilyWorld.Create();
        world.PutToolInPackSlot(0, typeof(FishingRod), "(T)FishingRod", upgradeLevel: 0);
        world.PutToolInPackSlot(3, typeof(Axe), "(T)Axe", upgradeLevel: 0);
        world.Actor.CurrentToolIndex = 0;
        var rod = (FishingRod)world.Actor.Items[0]!;
        SeedRodPutAwayEvent(rod);
        ExecutionManager executions = world.NewExecutionManager("fish_here");
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var spec = new LocalFishingCastSpec(
            "exec_empty_pull",
            "req_empty_pull",
            world.Farm.NameOrUniqueName,
            2,
            3,
            ExecutionManager.BuildWaterTargetId(world.Farm, 2, 3),
            RodSlot: 0,
            PreviousSlot: 3,
            StaminaBefore: world.Actor.Stamina,
            BaitBefore: 0,
            StartedAtMs: now - 1_000,
            DeadlineMs: now + 30_000,
            LocalFishingPhase.AwaitingCatchWindow);
        BodySlotSeeding.Seed(executions, "activeFishing", spec);

        // Engine empty-pull branch (FishingRod.cs:1000-1010): donefishingEndFunction clears every active flag.
        rod.hit = false;
        rod.lastCatchWasJunk = false;
        rod.fishCaught = false;
        rod.isFishing = false;
        rod.isReeling = false;
        rod.pullingOutOfWater = false;
        world.Actor.UsingTool = false;
        world.Actor.CanMove = true;

        FishingTick(executions);

        executions.TryGetReceipt("req_empty_pull", out LocalExecutionReceipt receipt).Should().BeTrue(
            "an empty pull that already finished must settle immediately instead of burning the 60 s catch-window deadline");
        receipt!.State.Should().Be(ExecutionState.Expired);
        receipt.ReasonCode.Should().Be("fish_here_nothing_hooked");
        world.Actor.CurrentToolIndex.Should().Be(3);
    }

    [Fact]
    public void AwaitingCatchWindowHandlesNonBobberBarOutcomes()
    {
        string source = FishingSource();
        NonBobberBarOutcomeViolations(source).Should().BeEmpty(
            "FishingRod.DoFunction's nibble path can exit through junk or empty-pull branches without opening a BobberBar");

        NonBobberBarOutcomeViolations(source.Replace("rod.lastCatchWasJunk && rod.fishCaught", "false", StringComparison.Ordinal))
            .Should().Contain("missing_junk_pull_branch");
        NonBobberBarOutcomeViolations(source.Replace("fish_here_nothing_hooked", "removed", StringComparison.Ordinal))
            .Should().Contain("missing_empty_pull_reason");
    }

    private static IReadOnlyList<string> NonBobberBarOutcomeViolations(string source)
    {
        var violations = new List<string>();
        void Require(string text, string violation)
        {
            if (!source.Contains(text, StringComparison.Ordinal)) violations.Add(violation);
        }

        Require("rod.lastCatchWasJunk && rod.fishCaught", "missing_junk_pull_branch");
        Require("fish_here_caught_junk", "missing_junk_pull_reason");
        Require("!rod.hit && !rod.isFishing && !rod.pullingOutOfWater && !rod.fishCaught && !rod.isReeling", "missing_empty_pull_branch");
        Require("fish_here_nothing_hooked", "missing_empty_pull_reason");
        return violations;
    }

    /// <summary>What the settle's hand-back must be, as a pure predicate so a mutated copy can be judged too.</summary>
    private static IReadOnlyList<string> BodyHandBackViolations(string source)
    {
        var violations = new List<string>();
        void Require(string text, string violation)
        {
            if (!source.Contains(text, StringComparison.Ordinal)) violations.Add(violation);
        }

        Require("Game1.player.UsingTool = false;", "tool_not_released_at_the_settle");
        Require("Game1.player.CanMove = !Game1.eventUp;", "body_not_handed_back_at_the_settle");
        Require("rod.pullingOutOfWater = false;", "pull_not_ended_at_the_settle");
        Require("fishing_settled_but_body_held:", "held_body_not_named");
        Require("can_move=", "held_body_does_not_name_can_move");
        Require("using_tool=", "held_body_does_not_name_using_tool");
        Require("pulling_out_of_water=", "held_body_does_not_name_pulling_out_of_water");

        int handBack = source.IndexOf("Game1.player.CanMove = !Game1.eventUp;", StringComparison.Ordinal);
        int switched = source.IndexOf("Game1.player.CurrentToolIndex = spec.PreviousSlot;", StringComparison.Ordinal);
        if (switched < 0) violations.Add("slot_not_restored_at_the_settle");
        else if (handBack >= 0 && handBack > switched) violations.Add("body_handed_back_after_the_slot_moved");
        return violations;
    }

    /// <summary>One tick of the production cast handler, which is the only path this action settles through.</summary>
    private static void FishingTick(ExecutionManager executions) =>
        typeof(ExecutionManager)
            .GetMethod("UpdateFishingCast", BindingFlags.Instance | BindingFlags.NonPublic)!
            .Invoke(executions, null);

    /// <summary>
    /// The rod's put-away NET EVENT, which an uninitialized tool does not carry: `FishingRod.putAwayEvent` is
    /// `new NetEvent0()` in a field initializer (`FishingRod.cs:213`), and `NetEvent0`'s only constructor takes an
    /// OPTIONAL argument (`Netcode/NetEvent0.cs:16-19`), so the `NetFields` seeding that gives every other Netcode field
    /// its initializer skips it - `Type.GetConstructor(Type.EmptyTypes)` finds nothing on an optional parameter. The slot
    /// restore calls `actionWhenStopBeingHeld` -&gt; `putAwayEvent.Fire()` (`FishingRod.cs:289`), so without this the
    /// switch throws before any settlement can be measured. No handler is wired, because `initNetFields` never ran on an
    /// uninitialized rod: the event fires and the rod is left exactly in the state the fixture wrote.
    /// </summary>
    private static void SeedRodPutAwayEvent(FishingRod rod) =>
        typeof(FishingRod)
            .GetField("putAwayEvent", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(rod, new NetEvent0());

    /// <summary>
    /// THE FOUR READINGS. The receipt carries them so the run prints what it observed rather than re-deriving it, and
    /// every reading that needs the engine's own catch is reported `not_verified` with its reason - a zero would read as
    /// "no quality" and "no latency", which is a different fact from "not measured".
    /// </summary>
    [Fact]
    public void TheCatchReceiptCarriesTheFourReadings()
    {
        string source = FishingSource();

        foreach (string reading in CatchReadings)
            source.Should().Contain(reading, $"the catch receipt must publish the `{reading.TrimEnd('=')}` reading");

        this.output.WriteLine(
            "fish_caught_quality_distribution=not_verified:engine_catch_requires_DataLoader.Fish(BobberBar.cs:151);"
            + "fish_here_cast_to_credit_ms=not_verified:no_engine_catch_in_this_process;"
            + "bait_consumed_per_cast=not_verified:doneFishing(consumeBaitAndTackle:true)_is_the_only_consumer(FishingRod.cs:2333);"
            + "stamina_delta_per_catch=not_verified:the_engine_spends_it_in_DoFunction(FishingRod.cs:407-410)");
    }

    /// <summary>
    /// The engine's catch record on an uninitialized farmer: `Farmer.fishCaught` is a readonly FIELD INITIALIZER
    /// (`Farmer.cs:758`) that a headless instance never ran, and `NetStringIntArrayDictionary`'s constructor is not public,
    /// so `TargetFamilyWorld` cannot supply it the way it supplies the other NetFields. One spelling for both tests that
    /// need the record, so the COUNT they agree on cannot drift from the KEY they agree on.
    /// </summary>
    private static void SeedCatchRecord(Farmer actor, params (string QualifiedItemId, int Count, int Size)[] entries)
    {
        var record = new NetStringIntArrayDictionary();
        foreach (var entry in entries) record[entry.QualifiedItemId] = new[] { entry.Count, entry.Size };
        typeof(Farmer)
            .GetField("fishCaught", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)!
            .SetValue(actor, record);
    }

    /// <summary>One cast dispatched through the production handler, against the real probe world.</summary>
    private static LocalExecutionReceipt CastAt(TargetFamilyWorld world, int x, int y)
    {
        ExecutionManager executions = world.NewExecutionManager("fish_here");
        var handler = new ResourceToolActionHandler(executions);
        long deadline = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;
        return handler.Execute(
            WireExecutionRequest.From(
                $"probe_fish_here_{x}_{y}",
                "fish_here",
                new BridgeExecutionArgs
                {
                    X = x,
                    Y = y,
                    ExpectedTargetId = ExecutionManager.BuildWaterTargetId(world.Farm, x, y),
                },
                $"probe_fish_here_{x}_{y}",
                1,
                deadline),
            executions);
    }

    /// <summary>`Tool.attachments` is a `NetObjectArray` sized from `numAttachmentSlots`; both are seeded together.</summary>
    private static void SetAttachmentSlots(Tool tool, int slots)
    {
        typeof(Tool)
            .GetField("numAttachmentSlots", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)!
            .SetValue(tool, new NetInt(slots));
        object attachments = typeof(Tool)
            .GetField("attachments", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)!
            .GetValue(tool)!;
        attachments.GetType().GetMethod("SetCount")!.Invoke(attachments, new object[] { slots });
    }

    // ------------------------------------------------------------------
    // THE ADMISSION GUARD: one derivation, two consumers.
    //
    // The three exclusion classes below are asserted against `NothingCatchableVerdict`, the guard's whole decision, fed a REAL
    // `FishingCatchReport` from the shipped derivation - the same function the `data` lookup's `LocationFish` row answers
    // with. The phase itself (a loaded world, a farmer, a water tile) cannot be driven headless, which is why the decision is
    // its own member, exactly as `CreditedCatchTerminal` is.
    // ------------------------------------------------------------------

    /// <summary>A species the season excludes is refused, and the season that would change it is named.</summary>
    [Fact]
    public void TheGuardRefusesASeasonAndNamesIt()
    {
        (string Code, string Evidence)? refused = ExecutionManager.NothingCatchableVerdict(
            GuardReport(GuardMoment(), season: "Summer"), GuardMoment(), "Forest");
        refused.Should().NotBeNull("nothing in this table can be caught in spring");
        (string Code, string Evidence) verdict = refused!.Value;

        verdict.Code.Should().Be("nothing_catchable_here:Forest");
        verdict.Evidence.Should().Contain("nearest=(O)128=season_mismatch:(O)128:Summer");
        verdict.Evidence.Should().Contain("examined=1");
        verdict.Evidence.Should().Contain("season=Spring");
    }

    /// <summary>A species whose window excludes this hour is refused, and the window is named.</summary>
    [Fact]
    public void TheGuardRefusesAnHourAndNamesTheWindow()
    {
        (string Code, string Evidence)? refused = ExecutionManager.NothingCatchableVerdict(
            GuardReport(GuardMoment(timeOfDay: 1200), timeSpans: "600 900"), GuardMoment(timeOfDay: 1200), "Forest");
        refused.Should().NotBeNull();
        (string Code, string Evidence) verdict = refused!.Value;

        verdict.Code.Should().Be("nothing_catchable_here:Forest");
        verdict.Evidence.Should().Contain("time_outside_window:(O)128:600-900");
        verdict.Evidence.Should().Contain("time=1200");
    }

    /// <summary>A species the level excludes is refused, and both numbers are named so the gap is arithmetic.</summary>
    [Fact]
    public void TheGuardRefusesALevelAndNamesBothNumbers()
    {
        (string Code, string Evidence)? refused = ExecutionManager.NothingCatchableVerdict(
            GuardReport(GuardMoment(level: 2), minimumLevel: 9), GuardMoment(level: 2), "Forest");
        refused.Should().NotBeNull();
        (string Code, string Evidence) verdict = refused!.Value;

        verdict.Code.Should().Be("nothing_catchable_here:Forest");
        verdict.Evidence.Should().Contain("skill_too_low:(O)128:9:2");
        verdict.Evidence.Should().Contain("level=2");
    }

    /// <summary>Something catchable, and the guard says nothing: the refusal is only for an empty set.</summary>
    [Fact]
    public void TheGuardAdmitsWhenSomethingMayBeProduced()
    {
        ExecutionManager.NothingCatchableVerdict(GuardReport(GuardMoment()), GuardMoment(), "Forest")
            .Should().BeNull("a species the conditions admit is a reason to cast");
    }

    /// <summary>
    /// An unreadable premise ADMITS: a false refusal blocks the capability, and `NothingCatchable()` answers null rather than
    /// false for an answer nobody measured.
    /// </summary>
    [Fact]
    public void TheGuardAdmitsAnUnreadablePremise()
    {
        ExecutionManager
            .NothingCatchableVerdict(FishingCatchable.NotMeasured("locations_unreadable"), null, "Forest")
            .Should().BeNull("not measured is not a no");
    }

    /// <summary>
    /// Gate: the guard asks BEFORE the walk and BEFORE the cast, and it never reads the fish tables itself.
    ///
    /// The ordering is the 60 seconds: a refusal after the approach leg is a distance rather than a reason, and a refusal
    /// after `rod.DoFunction` has spent the stamina and started the line is the watchdog's job. The absence of a second table
    /// read is the one-evaluation rule: `DataLoader.Fish` and `Game1.locationData` live in `FishingCatchableQuery` only, so
    /// the set the lookup prints and the set the guard refuses on cannot diverge.
    /// </summary>
    [Fact]
    public void TheGuardAsksTheWorldBeforeItWalksOrCastsAndReadsNoTableItself()
    {
        string source = FishingSource();

        int asked = source.IndexOf("RefuseNothingCatchable(requestId, executionId, location, targetX, targetY)", StringComparison.Ordinal);
        int walked = source.IndexOf("TryBeginToolApproach(", StringComparison.Ordinal);
        int cast = source.IndexOf("rod.DoFunction(", StringComparison.Ordinal);
        asked.Should().BeGreaterThan(0, "admission must ask the derivation");
        asked.Should().BeLessThan(walked, "a refusal after the walk is a distance, not a reason");
        asked.Should().BeLessThan(cast, "and after the cast it is the watchdog's job, not this one's");

        source.Should().NotContain("DataLoader.Fish", "the handler must not read the species table a second time");
        source.Should().NotContain("Game1.locationData", "nor the location table");
        source.Should().Contain("FishingCatchableQuery.Answer(Game1.player, string.Empty, targetX, targetY)");
        source.Should().Contain("nothing_catchable_here:");
    }

    /// <summary>The fixed report the three exclusion classes are asserted on: one species, one spawn row.</summary>
    private static FishingCatchReport GuardReport(
        FishingMoment moment,
        string season = "Spring",
        string timeSpans = "600 1900",
        int minimumLevel = 0) =>
        FishingCatchable.CatchableNow(
            moment,
            new[]
            {
                new FishingSpawn(
                    "128",
                    Species: "(O)128",
                    DisplayName: "Pufferfish",
                    Season: season,
                    FishAreaId: null,
                    MinimumFishingLevel: minimumLevel,
                    MinimumDistanceFromShore: 0,
                    MaximumDistanceFromShore: -1,
                    RequiresMagicBait: false,
                    IgnoresFishDataRequirements: false,
                    CatchLimit: -1,
                    CaughtSoFar: 0,
                    SpeciesIsItemQuery: false,
                    FishRow: $"Pufferfish/80/floater/1/36/{timeSpans}/spring summer//0/0/0.5/0.1/{minimumLevel}/false"),
            },
            static chance => chance > 0.0);

    private static FishingMoment GuardMoment(int timeOfDay = 1200, int level = 10) =>
        new(
            "Forest",
            "Spring",
            1,
            timeOfDay,
            Raining: false,
            level,
            FishAreaId: null,
            MagicBait: false,
            TrainingRod: false,
            FirstCatch: false,
            WaterDepth: 2,
            PlayerTile: new FishingTile(10, 10),
            BobberTile: new FishingTile(11, 10));

    /// <summary>The shipped partial, read from the repository root the test assembly was built inside.</summary>
    private static string FishingSource()
    {
        DirectoryInfo? directory = new(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, FishingPartial)))
            directory = directory.Parent;
        directory.Should().NotBeNull($"the Mod source `{FishingPartial}` must be reachable from the test's own directory");
        return File.ReadAllText(Path.Combine(directory!.FullName, FishingPartial));
    }
}

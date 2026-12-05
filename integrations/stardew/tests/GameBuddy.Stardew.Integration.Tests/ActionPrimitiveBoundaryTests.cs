using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Policy;
using StardewValley.GameData.Crops;
using Xunit;
using Xunit.Abstractions;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE ACTION PRIMITIVES ARE DIVIDED BY THE CHOICE THE CALLER MUST MAKE, and the population of every check here is the
/// catalogue's own registrations.
///
/// <para>
/// WHY. Measured 2026-12-04 (`d9en`, `vfus`): one twig cost four rounds of guessing an action name, a felled-and-growing
/// tree was three separate words, and a crop could be "harvested" or "scythed" depending on which engine subclass the
/// planner happened to pick. None of that is a prompt problem - the tool surface published an `actionId` per engine
/// subclass rather than per caller intent, so the model had to reverse-engineer the engine's class hierarchy to name the
/// tile in front of it.
/// </para>
///
/// <para>
/// WHAT THIS FILE IS. Three gates over <see cref="FarmhandActionCatalog.Registrations"/>, each deriving what it examines
/// from a declaration the catalogue already owns (<see cref="FarmhandActionDescriptor.Clears"/>,
/// <see cref="FarmhandClearingDeclaration.Cost"/>, <see cref="FarmhandClearingDeclaration.Destructive"/>,
/// <see cref="FarmhandActionDescriptor.TargetFamily"/>, <c>TileOccupantKind</c> and - for the third -
/// <see cref="FarmhandActionCatalog.SharedCallerIntents"/>), never from a list of today's actions. Each gate prints the
/// population it examined and the offenders it found. The first two carry an EXPIRING exemption list whose entries are
/// asserted in both directions, so an entry that stops matching a real offender fails instead of quietly widening the
/// gate; the third's exemption list is the catalogue's own intent declaration, which expires the same way. The plan that
/// owns the repair is `design/tasks/active/stardew-coding-harness-loop-closure-plan.md`, Task 3 Step 2.
/// </para>
/// </summary>
public sealed class ActionPrimitiveBoundaryTests
{
    /// <summary>
    /// The snapshot family that publishes what the PLAYER put on the map - a machine, a fence, a chest, a sign, a piece
    /// of furniture. It is the family <see cref="PlayerFixtureAction"/> itself is bound to, and the binding is checked
    /// here rather than assumed: a constant that drifted off the action would leave the second gate examining a family
    /// nothing in the fixture lane addresses.
    /// </summary>
    private const string PlayerFixtureFamily = "worldObjectTargets";

    /// <summary>The one action that takes a placed fixture back, at the family above.</summary>
    private const string PlayerFixtureAction = "remove_placed_item";

    /// <summary>
    /// The occupant kinds the FARM'S OWN MAP drops and no player put there: the stone litter, the weed and the twig an
    /// axe or a scythe or a pickaxe takes away. They are the three words <see cref="TileOccupantKind"/> declares as
    /// object-layer litter, and a fixture-lane action that clears one is addressing something the player never placed.
    /// </summary>
    private static readonly IReadOnlyList<string> NaturalMapLitter = new[]
    {
        TileOccupantKind.Twig,
        TileOccupantKind.Weed,
        TileOccupantKind.Stone,
    };

    /// <summary>
    /// GATE 1, HALF ONE: the clearing actions still sharing one <c>(TargetFamily, ToolKind, Destructive)</c> bucket after
    /// the exemptions are taken out.
    ///
    /// <para>
    /// EMPTY IS THE MEASUREMENT. Every bucket that split one swing by a field the row itself publishes has merged into that
    /// row's phases, and `clear_tree_sapling` was the last one of this pair: it was `chop_tree`'s own
    /// `treeChopSourceTargets` row, tool and risk, differing only in the engine's growth stage the row publishes, so the
    /// entry was deleted with the id rather than left excusing a row the catalogue no longer registers. The list stays
    /// because the NEXT bucket that splits one swing needs a place to be named with its reason, and the falsifier below is
    /// what keeps it from becoming a silence.
    /// </para>
    /// </summary>
    private static readonly IReadOnlyDictionary<string, string> PhaseSplitExemptions =
        new Dictionary<string, string>(StringComparer.Ordinal);

    /// <summary>
    /// GATE 1, HALF TWO: the occupant kinds with more than one non-destructive clearing entry. Empty today - every
    /// occupant word in the catalogue has exactly one non-destructive clearer - and kept as a list because the NEXT
    /// duplicate needs a place to be named with its reason rather than a silenced assertion.
    /// </summary>
    private static readonly IReadOnlyDictionary<string, string> ShadowClearingExemptions =
        new Dictionary<string, string>(StringComparer.Ordinal);

    /// <summary>
    /// The snapshot family that publishes ONE entity per crop tile - the `HoeDirt` and the `Crop` on it - whatever state
    /// that entity is in. It is the row `water_crop` and `harvest_crop` both addressed, and the third gate
    /// below reads it rather than a list of actions.
    /// </summary>
    private const string CropRowFamily = "cropTargets";

    /// <summary>The one caller intent over that row: taking the crop off the tile. Watering it is a different intent.</summary>
    private const string CropHarvestIntent = "harvest_crop";

    /// <summary>
    /// GATE 2: the actions bound to the player-fixture family that also clear natural map litter, by action id.
    /// </summary>
    private static readonly IReadOnlyDictionary<string, string> WildLitterExemptions =
        new Dictionary<string, string>(StringComparer.Ordinal)
        {
            [PlayerFixtureAction] =
                "wild `twig` litter is bound to the player-fixture family: an axe takes a twig away, and the caller has to "
                + "guess that the action which removes her own fence is also the one that removes a twig. Task 3 Step 2 "
                + "moves the litter off this family and leaves it the player's own placed objects.",
        };

    private readonly ITestOutputHelper output;

    public ActionPrimitiveBoundaryTests(ITestOutputHelper output) => this.output = output;

    /// <summary>
    /// One clearing action read off the catalogue, grouped the way both halves of Gate 1 group it: by the family its
    /// targets come from, the tool family its swing selects and whether that swing destroys what the player put there.
    /// </summary>
    private sealed record ClearingRow(string ActionId, string TargetFamily, string ToolKind, bool Destructive, IReadOnlyList<string> Occupants)
    {
        public string Bucket => $"{this.TargetFamily}/{this.ToolKind}/{(this.Destructive ? "destructive" : "non-destructive")}";
    }

    /// <summary>
    /// NO PHASE SPLIT OR SHADOW CLEARING ACTION: one bucket holds one swing, and one occupant kind holds one
    /// non-destructive way through.
    ///
    /// <para>
    /// A bucket that holds three axe clears is not three choices for the caller - the tool, the risk and the target
    /// family are identical, so the only thing the extra rows do is make the model pick a growth stage it cannot see in
    /// the action list. And a second non-destructive clearer for one occupant kind is the same defect one level down: two
    /// names for the one swing that opens that tile. The exemptions below are the rows where today's catalogue does it
    /// anyway; nothing here is a hand-written list of the catalogue.
    /// </para>
    /// </summary>
    [Fact]
    public void NoPhaseSplitOrShadowClearingActions()
    {
        IReadOnlyList<FarmhandActionRegistration> surface = FarmhandActionCatalog.Registrations;
        IReadOnlyList<ClearingRow> rows = ClearingRows(surface);
        List<IGrouping<string, ClearingRow>> buckets = Bucketed(rows);
        IReadOnlyList<string> occupantWords = rows
            .SelectMany(row => row.Occupants)
            .Distinct(StringComparer.Ordinal)
            .OrderBy(occupant => occupant, StringComparer.Ordinal)
            .ToList();
        string population = $"examined {rows.Count} clearing declarations in {buckets.Count} (TargetFamily,ToolKind,Destructive) buckets "
            + $"across {surface.Count} registrations: {Describe(rows)}; occupant words examined {occupantWords.Count} "
            + $"({string.Join(", ", occupantWords)}); exempted phase splits {PhaseSplitExemptions.Count} "
            + $"({string.Join(", ", PhaseSplitExemptions.Keys)}), exempted shadow clears {ShadowClearingExemptions.Count}. "
            + "The felled stump and the growing sapling are not visible to either half here - `chop_tree` clears `tree`, "
            + "`tree_stump` and `tree_sapling`, three occupant words for one row - so `OneActionIdAnswersForAFelledTreeStump` "
            + "carries the stump.";

        this.output.WriteLine(population);

        rows.Should().NotBeEmpty(
            "no_clearing_declarations: the population is the catalogue's own `Clears` rows, and an empty one would agree with both halves of this gate");
        PhaseSplitExemptions.Keys.Should().BeSubsetOf(
            rows.Select(row => row.ActionId),
            "a phase-split exemption names an action the catalogue no longer registers, so it has outlived the row it excused: {0}",
            population);
        ShadowClearingExemptions.Keys.Should().BeSubsetOf(
            rows.Select(row => row.ActionId),
            "a shadow-clear exemption names an action the catalogue no longer registers, so it has outlived the row it excused: {0}",
            population);

        List<string> phaseSplits = PhaseSplitFindings(rows, PhaseSplitExemptions.Keys);
        List<string> shadowClears = ShadowClearingFindings(rows, ShadowClearingExemptions.Keys);
        this.output.WriteLine($"phase splits {phaseSplits.Count}: {string.Join("; ", phaseSplits)}");
        this.output.WriteLine($"shadow clears {shadowClears.Count}: {string.Join("; ", shadowClears)}");

        phaseSplits.Should().BeEmpty(
            "no_phase_split_clearing_actions: one bucket is one caller choice, so a second action in it must be merged "
            + "into the first (or exempted with the reason it is not the same choice). Offenders: {0}",
            string.Join("; ", phaseSplits));
        shadowClears.Should().BeEmpty(
            "no_shadow_clearing_actions: a non-destructive occupant kind has ONE way through it, and a second entry is a "
            + "second name for the same swing. Offenders: {0}",
            string.Join("; ", shadowClears));

        foreach ((string actionId, string reason) in PhaseSplitExemptions)
        {
            int bucketSize = rows.Count(row => row.Bucket == rows.Single(row => row.ActionId == actionId).Bucket);
            bucketSize.Should().BeGreaterThan(
                1,
                "stale_phase_split_exemption:{0}: the exemption claims {1}, but its bucket now holds one action - delete the entry",
                actionId,
                reason);
        }

        foreach ((string actionId, string reason) in ShadowClearingExemptions)
        {
            List<string> occupants = rows.Single(row => row.ActionId == actionId).Occupants.ToList();
            occupants.Should().Contain(
                occupant => rows.Any(row => row.ActionId != actionId && !row.Destructive && row.Occupants.Contains(occupant, StringComparer.Ordinal)),
                "stale_shadow_clear_exemption:{0}: the exemption claims {1}, but no other non-destructive action clears the same kind - delete the entry",
                actionId,
                reason);
        }

        // THE FALSIFIER. Both halves are run over the same catalogue with one MORE id carrying `chop_tree`'s own row, which
        // is the shape a phase split is: the real pair is merged, so the reading is produced by appending the surface a
        // stale exemption would have excused instead of by asserting it in prose.
        FarmhandActionRegistration tree = surface.Single(registration => registration.ActionId == "chop_tree");
        IReadOnlyList<ClearingRow> withASecondTreeClearer = ClearingRows(surface.Append(tree with { ActionId = "chop_tree_clone" }).ToList());
        PhaseSplitFindings(withASecondTreeClearer, Array.Empty<string>()).Should().Contain(
            finding => finding.StartsWith("treeChopSourceTargets/axe/non-destructive:", StringComparison.Ordinal)
                && finding.Contains("chop_tree/chop_tree_clone", StringComparison.Ordinal),
            "the gate has to name a second id inside `chop_tree`'s own axe bucket; without that reading the exemptions would "
            + "be excusing nothing ({0})",
            population);
        ShadowClearingFindings(withASecondTreeClearer, Array.Empty<string>()).Should().Contain(
            finding => finding == $"{TileOccupantKind.Tree}: chop_tree/chop_tree_clone",
            "a second non-destructive clearer of one occupant kind has to be reported by name, or this half would pass over "
            + "the duplicate it exists for ({0})",
            population);
    }

    /// <summary>
    /// WILD LITTER IS ISOLATED FROM PLAYER FIXTURES: no action bound to the player-fixture family may clear what the
    /// map itself dropped.
    ///
    /// <para>
    /// A twig, a weed and a stone are the FARM's litter; a fence, a chest and a sign are the PLAYER's. Binding the two to
    /// one family means the caller reads "remove this player-placed object" and is expected to work out that a twig is
    /// included - the `d9en` run spent four rounds on exactly that. The population is every registration whose own
    /// <see cref="FarmhandActionDescriptor.TargetFamily"/> is the fixture family, so the next row that clears about the
    /// farm's litter from this lane fails by name.
    /// </para>
    /// </summary>
    [Fact]
    public void WildLitterIsolatedFromPlayerFixtures()
    {
        IReadOnlyList<FarmhandActionRegistration> surface = FarmhandActionCatalog.Registrations;
        IReadOnlyList<FarmhandActionRegistration> fixtureLane = surface
            .Where(registration => string.Equals(registration.Descriptor?.TargetFamily, PlayerFixtureFamily, StringComparison.Ordinal))
            .ToList();
        string population = $"examined {fixtureLane.Count} actions bound to `{PlayerFixtureFamily}` out of {surface.Count} registrations "
            + $"({string.Join(", ", fixtureLane.Select(registration => registration.ActionId))}) "
            + $"against {NaturalMapLitter.Count} natural-litter occupant kinds ({string.Join(", ", NaturalMapLitter)}); "
            + $"exempted {WildLitterExemptions.Count} ({string.Join(", ", WildLitterExemptions.Keys)})";

        this.output.WriteLine(population);

        FarmhandActionCatalog.TargetFamilyOf(PlayerFixtureAction).Should().Be(
            PlayerFixtureFamily,
            "the fixture action and the fixture family are one lane, and the gate reads the family: {0}",
            population);

        List<string> findings = WildLitterFindings(fixtureLane, WildLitterExemptions.Keys);
        this.output.WriteLine($"wild-litter bindings {findings.Count}: {string.Join("; ", findings)}");

        findings.Should().BeEmpty(
            "wild_litter_bound_to_player_fixtures: an action over the player's placed objects must not also be the way a "
            + "twig, a weed or a stone is removed - the natural clearers own those. Offenders: {0}",
            string.Join("; ", findings));

        string[] offenderIds = WildLitterFindings(fixtureLane, Array.Empty<string>())
            .Select(finding => finding[..finding.IndexOf(':')])
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        WildLitterExemptions.Keys.Should().BeSubsetOf(
            offenderIds,
            "stale_wild_litter_exemption: an exemption that no longer names a real offender has outlived its reason - delete it. "
            + "Offenders without exemptions: {0}",
            string.Join(", ", offenderIds));

        // THE FALSIFIER. The checker is run over the same catalogue with the exemption removed, so the red reading this
        // gate exists for is produced by the real rows rather than asserted about them in prose.
        WildLitterFindings(fixtureLane, Array.Empty<string>()).Should().Contain(
            finding => finding.StartsWith($"{PlayerFixtureAction}:", StringComparison.Ordinal)
                && NaturalMapLitter.Any(litter => finding.Contains(litter, StringComparison.Ordinal)),
            "the gate has to report a fixture action that clears natural litter; without that reading it would pass over the defect it was written for: {0}",
            population);
    }

    /// <summary>
    /// NO ENGINE SUBCLASS SPLIT FOR THE SAME CALLER INTENT: one caller choice is one <c>actionId</c>, and an intent the
    /// catalogue still splits is declared with the engine classes it splits over.
    ///
    /// <para>
    /// THE INTENT IS A PRODUCT FACT AND THE CATALOGUE NAMES IT.
    /// <see cref="FarmhandActionCatalog.CallerIntentOf"/> answers the one word an action serves - its declared shared
    /// intent, or its own id - so the checked population is every registration, and the pairs this gate can name are the
    /// pairs the catalogue itself declares rather than a list kept here. The declaration is what Task 3 Step 2 merges
    /// along, which is why an entry dies the moment its merge lands: the checker reports
    /// <c>intent_declared_without_a_split</c> for a declared intent that no longer serves two actions, and
    /// <c>intent_declaration_drift</c> for one whose members moved.
    /// </para>
    ///
    /// <para>
    /// TWO MORE DIMENSIONS, BECAUSE "same intent" ALONE IS NOT A DEFECT. A split is only a defect when the caller's own
    /// choice dimensions agree - otherwise the two ids are two choices and must stay apart - so the checker refuses a
    /// declared intent whose members disagree on their normalized argument dimensions. Destructiveness is grouped with
    /// them and reported, not required to match: `cut_grass` takes animals' hay and `cut_weeds` takes nothing but the way
    /// through, and the two are one intent for a reason that is exactly the difference in what the swing destroys - which
    /// is what an entry's reason has to say.
    /// </para>
    /// </summary>
    [Fact]
    public void NoEngineSubclassSplitForSameCallerIntent()
    {
        IReadOnlyList<FarmhandActionRegistration> surface = FarmhandActionCatalog.Registrations;
        IReadOnlyList<FarmhandCallerIntent> declared = FarmhandActionCatalog.SharedCallerIntents;
        IReadOnlyList<IntentRow> rows = IntentRows(surface, surface.ToDictionary(
            registration => registration.ActionId,
            registration => FarmhandActionCatalog.CallerIntentOf(registration.ActionId)!,
            StringComparer.Ordinal));
        IReadOnlyList<string> intents = rows.Select(row => row.Intent).Distinct(StringComparer.Ordinal).ToList();
        int declaredActions = declared.Sum(intent => intent.ActionIds.Count);
        int singleIdIntents = rows.GroupBy(row => row.Intent, StringComparer.Ordinal).Count(group => group.Count() == 1);
        string population = $"examined {surface.Count} registrations as {intents.Count} caller intents: {declared.Count} declared "
            + $"shared ({string.Join(", ", declared.Select(intent => $"{intent.Intent}=[{string.Join("+", intent.ActionIds)}]"))}) "
            + $"covering {declaredActions} actions, plus {singleIdIntents} single-id intents; "
            + $"dimensions read from Arguments minus the `expected*` binding guards and the auto-selected tool slot";

        this.output.WriteLine(population);

        // THE NON-VACUITY IS THE FALSIFIERS', NOT THIS ASSERTION'S. `declared` is empty because every split the catalogue
        // ever held has merged, and an assertion that it is never empty would forbid the finished state - while the two
        // synthetic readings above prove the checker still reports a split the day one returns.
        declared.Count.Should().Be(
            declared.Count(intent => intent.ActionIds.Count > 1),
            "a declared entry that serves one id has outlived its merge: {0}",
            population);

        List<string> findings = IntentSplitFindings(rows, declared);
        this.output.WriteLine($"intent splits {findings.Count}: {string.Join("; ", findings)}");

        findings.Should().BeEmpty(
            "no_engine_subclass_split_for_same_caller_intent: one caller intent is one action id, and every split the "
            + "catalogue still serves is declared with the engine classes it splits over. Findings: {0}",
            string.Join("; ", findings));

        foreach (FarmhandCallerIntent intent in declared)
            intent.Reason.Should().NotBeNullOrWhiteSpace(
                "intent_without_a_reason:{0}: which engine classes the ids split over is the fact that makes the entry actionable",
                intent.Intent);

        // THE FALSIFIER. The same checker is run over a surface with one more action serving an already-declared intent,
        // and over the same surface with no declaration at all - both readings have to go red, or this gate would pass
        // over the split it was written for.
        FarmhandActionRegistration enterExit = surface.Single(registration => registration.ActionId == "enter_exit");
        IReadOnlyList<FarmhandActionRegistration> withAClone = surface.Append(enterExit with { ActionId = "enter_exit_clone" }).ToList();
        Dictionary<string, string> clonedIntents = withAClone.ToDictionary(
            registration => registration.ActionId,
            registration => registration.ActionId is "enter_exit" or "enter_exit_clone"
                ? "enter_exit"
                : FarmhandActionCatalog.CallerIntentOf(registration.ActionId)!,
            StringComparer.Ordinal);
        IReadOnlyList<IntentRow> clonedRows = IntentRows(withAClone, clonedIntents);
        // THE DECLARATION IS THE FALSIFIER'S OWN, because the catalogue's is empty: NOTHING is split any more, so a
        // synthetic entry is the only way to hand the checker the shape it exists to refuse - two ids under one intent,
        // one of them declared.
        var namesOneOfTwo = new[]
        {
            new FarmhandCallerIntent(
                "enter_exit",
                new[] { "enter_exit" },
                "a declaration naming one of the two ids the clone serves, kept here to prove drift fails rather than passes"),
        };
        IntentSplitFindings(clonedRows, namesOneOfTwo).Should().Contain(
            finding => finding.StartsWith("intent_declaration_drift:enter_exit", StringComparison.Ordinal)
                && finding.Contains("enter_exit_clone", StringComparison.Ordinal),
            "an action joining a declared intent has to be reported: a declaration that names two of three is the "
            + "silent widening this gate exists to refuse ({0})",
            population);
        IntentSplitFindings(clonedRows, Array.Empty<FarmhandCallerIntent>()).Should().Contain(
            finding => finding.StartsWith("intent_split_undeclared:enter_exit", StringComparison.Ordinal),
            "an intent with more than one action and no declaration is the defect itself, and the checker has to say so ({0})",
            population);

        // THE EXPIRY, PROVED THE SAME WAY. A declared intent whose merge HAS landed serves one action, and the entry has
        // to be reported as the thing to delete rather than passing as an exemption that excuses nothing. THE PET PAIR
        // IS THE MERGE THAT LANDED (this unit's): the two ids are one action now, so the falsifier hands the checker the
        // declaration the catalogue has already outlived - which is the same reading the real table gave before the
        // entry was deleted.
        var outlived = new[]
        {
            new FarmhandCallerIntent(
                "pet_animal",
                new[] { "pet_animal", "pet_farm_animal" },
                "a pair the catalogue no longer serves, kept here to prove the expiry fails rather than exempts"),
        };
        IntentSplitFindings(IntentRows(surface, surface.ToDictionary(
                registration => registration.ActionId,
                registration => FarmhandActionCatalog.CallerIntentOf(registration.ActionId)!,
                StringComparer.Ordinal)), outlived)
            .Should().Contain(
                finding => finding.StartsWith("intent_declared_without_a_split:pet_animal", StringComparison.Ordinal),
                "the entry has to die with the merge, or it would sit here excusing a split that no longer exists ({0})",
                population);
    }

    /// <summary>
    /// ONE ACTION ID ANSWERS FOR EVERY PHASE OF A TREE ROW - the felled stump and the growing sapling included.
    ///
    /// <para>
    /// A felled `Tree`, the stump it leaves and the growing tree below the mature stage are THREE PHASES OF ONE ROW:
    /// `treeChopSourceTargets` publishes all of them, with `stump` and `growthStage` saying which phase stands there.
    /// Measured 2026-12-04: that one act arrived as three ids (`chop_tree` for the trunk, `chop_stump` for what it left,
    /// `clear_tree_sapling` for the growth stage before it), so the model had to know the engine's stump flag and growth
    /// stage before it could name the swing - and the catalogue stated the split itself in
    /// <see cref="FarmhandActionCatalog.SharedCallerIntents"/>, because no per-bucket or per-occupant half of Gate 1 can
    /// see two ids that declare different occupant words on different families.
    /// </para>
    ///
    /// <para>
    /// THE POPULATION IS THE CATALOGUE, READ TWICE: the clearing declarations, for the id whose `Clears` names each phase,
    /// and the intent declaration, for any split the catalogue has already written down. The two facts have to agree in one
    /// direction only - every phase of the row is cleared by ONE id, and that id is the one that clears the trunk, because
    /// the phases are one row. The `break_resource_clump` entry that used to declare this split is gone; a declaration that
    /// outlives its merge is what `intent_declared_without_a_split` refuses.
    /// </para>
    /// </summary>
    [Fact]
    public void OneActionIdAnswersForEveryPhaseOfOneTreeRow()
    {
        IReadOnlyList<ClearingRow> rows = ClearingRows(FarmhandActionCatalog.Registrations);
        IReadOnlyList<FarmhandCallerIntent> declared = FarmhandActionCatalog.SharedCallerIntents;
        ClearingRow[] stumpClearers = StumpClearers(rows);
        ClearingRow[] trunkClearers = TrunkClearers(rows);
        ClearingRow[] saplingClearers = SaplingClearers(rows);
        string population = $"examined {rows.Count} clearing declarations for the three phases of one tree row: clearing "
            + $"`{TileOccupantKind.TreeStump}` {DescribeIds(stumpClearers)}, clearing `{TileOccupantKind.Tree}` {DescribeIds(trunkClearers)}, "
            + $"clearing `{TileOccupantKind.TreeSapling}` {DescribeIds(saplingClearers)}; "
            + $"against {declared.Count} declared caller intents ({string.Join(", ", declared.Select(intent => intent.Intent))})";

        this.output.WriteLine(population);

        stumpClearers.Should().NotBeEmpty(
            "no_clearing_declaration_for_a_felled_stump: no action declares it clears `{0}`, so the phase nothing addresses "
            + "is the silent gap this fact exists to refuse: {1}",
            TileOccupantKind.TreeStump,
            population);
        trunkClearers.Should().NotBeEmpty(
            "no_clearing_declaration_for_a_trunk: no action declares it clears `{0}`, so there is no trunk phase to "
            + "compare the stump against: {1}",
            TileOccupantKind.Tree,
            population);
        saplingClearers.Select(row => row.ActionId).Should().Equal(
            trunkClearers.Select(row => row.ActionId),
            "the growing sapling is the same row's pre-maturity phase, so the id that clears the trunk clears it and no "
            + "second id answers for it ({0})",
            population);

        List<string> findings = StumpSplitFindings(rows, declared);
        this.output.WriteLine($"stump splits {findings.Count}: {string.Join("; ", findings)}");

        findings.Should().BeEmpty(
            "one_action_id_answers_for_every_phase_of_one_tree_row: a felled trunk, the stump it leaves and the growing "
            + "sapling are three phases of ONE published row, so one action id dispatches on the phase and no caller intent "
            + "may declare them apart. Findings: {0}",
            string.Join("; ", findings));

        // THE FALSIFIER. Both halves are read off the REAL declarations, so each is re-run over a surface carrying the
        // defect it exists for: a second id that declares the stump, and a declaration that still names the stump a
        // split. Neither reading may come out empty, or the assertions above would agree with a catalogue they never
        // asked.
        ClearingRow trunk = trunkClearers.Single();
        List<ClearingRow> withASecondStumpClearer = rows
            .Select(row => row.ActionId == trunk.ActionId ? row with { Occupants = row.Occupants.Append(TileOccupantKind.TreeStump).ToArray() } : row)
            .Append(new ClearingRow("chop_stump_clone", trunk.TargetFamily, trunk.ToolKind, trunk.Destructive, new[] { TileOccupantKind.TreeStump }))
            .ToList();
        StumpSplitFindings(withASecondStumpClearer, Array.Empty<FarmhandCallerIntent>()).Should().Contain(
            finding => finding.StartsWith("stump_clearing_ids_split:", StringComparison.Ordinal),
            "a second id declaring the same stump has to be reported by name, or this gate would pass over the split it "
            + "was written for ({0})",
            population);
        List<ClearingRow> withASecondSaplingClearer = rows
            .Append(new ClearingRow("clear_tree_sapling_clone", trunk.TargetFamily, trunk.ToolKind, trunk.Destructive, new[] { TileOccupantKind.TreeSapling }))
            .ToList();
        SaplingClearers(withASecondSaplingClearer).Select(row => row.ActionId).Should().NotEqual(
            TrunkClearers(withASecondSaplingClearer).Select(row => row.ActionId),
            "a second id answering for the growing phase is the split this assertion exists for, and the falsifier has to "
            + "make it come out by name ({0})",
            population);
        FarmhandCallerIntent stillSplit = new("break_resource_clump", new[] { "break_resource_clump", stumpClearers[0].ActionId }, "the engine keeps one act in two classes");
        StumpSplitFindings(rows, new[] { stillSplit }).Should().Contain(
            finding => finding.StartsWith("stump_intent_declared:break_resource_clump:", StringComparison.Ordinal),
            "a declared intent that names the stump's clearing id has to be reported, because the declaration is what "
            + "tells a caller two names exist ({0})",
            population);
    }

    /// <summary>
    /// ONE ACTION ID ANSWERS FOR ONE PUBLISHED CROP ROW.
    ///
    /// <para>
    /// The `cropTargets` family publishes ONE row per crop tile - `HoeDirt` plus the `Crop` standing on it - and that row
    /// already states which native path takes the crop off it (`harvestMethod`). Measured 2026-12-04: the same act arrived
    /// as two ids (`harvest_crop` for the hand pick, `scythe_crop` for the sweep), so the caller had to read a field of the
    /// row and then work out which of two action names that field selected. The catalogue stated the split itself in
    /// <see cref="FarmhandActionCatalog.SharedCallerIntents"/>.
    /// </para>
    ///
    /// <para>
    /// THE POPULATION IS THE CATALOGUE, READ AS A ROW AND AS AN INTENT: every registration whose own
    /// <see cref="FarmhandActionDescriptor.TargetFamily"/> is <see cref="CropRowFamily"/>, grouped by the caller intent
    /// <see cref="FarmhandActionCatalog.CallerIntentOf"/> answers for it. The intent that takes the crop off the tile is the
    /// one this gate reads, and it must be ONE id - because the row, not the caller, decides whether that act is a hand
    /// pick or a scythe sweep.
    /// </para>
    /// </summary>
    [Fact]
    public void OneActionIdAnswersForOnePublishedCropRow()
    {
        IReadOnlyList<FarmhandActionRegistration> surface = FarmhandActionCatalog.Registrations;
        IReadOnlyList<FarmhandActionRegistration> cropRows = CropRowRegistrations(surface);
        List<string> ids = CropRowIntentIds(cropRows, FarmhandActionCatalog.CallerIntentOf);
        List<string> families = cropRows
            .Select(registration => FarmhandActionCatalog.CallerIntentOf(registration.ActionId)!)
            .Distinct(StringComparer.Ordinal)
            .OrderBy(intent => intent, StringComparer.Ordinal)
            .ToList();
        string population = $"examined {cropRows.Count} of {surface.Count} registrations bound to `{CropRowFamily}` "
            + $"({string.Join(", ", cropRows.Select(registration => registration.ActionId))}) as {families.Count} caller "
            + $"intents ({string.Join(", ", families)}); the harvest intent `{CropHarvestIntent}` is served by "
            + $"{ids.Count} id(s) ({string.Join(", ", ids)})";

        this.output.WriteLine(population);

        ids.Should().Equal(
            new[] { CropHarvestIntent },
            "one_published_row_served_by_two_ids: a crop tile is ONE published row and its own `harvestMethod` decides "
            + "whether the engine answers a hand pick or a scythe sweep, so one intent over that row is one action id - "
            + "the Mod dispatches on the live crop rather than handing the caller two names to choose between ({0})",
            population);

        // THE FLIPPED HALF: THE ONE ID ANSWERS FOR BOTH KINDS OF CROP. The route is the production decision the handler
        // dispatches on, driven here with the two words the engine's own `HarvestMethod` publishes and the dead flag that
        // overrides both - so a grab crop and a scythe crop are two answers from ONE id rather than two ids.
        ExecutionManager.HarvestCropRouteOf(HarvestMethod.Grab, dead: false).Should().Be(
            HarvestCropRoute.Grab, "a ripe ordinary crop is the hand pick ({0})", population);
        ExecutionManager.HarvestCropRouteOf(HarvestMethod.Scythe, dead: false).Should().Be(
            HarvestCropRoute.Scythe, "a scythe-method crop is the scythe's, from the same id ({0})", population);
        ExecutionManager.HarvestCropRouteOf(HarvestMethod.Grab, dead: true).Should().Be(
            HarvestCropRoute.Scythe, "a dead crop is the scythe's whatever its data says - nothing else can clear the tile ({0})", population);

        // AND THE ONE REGISTRATION DECLARES WHAT BOTH HALVES NEED: the crop it takes off the tile, the scythe that half
        // takes, and the item id a hand pick promises (omittable, because a scythe-method crop drops its produce and a
        // dead one yields nothing).
        FarmhandActionRegistration harvest = cropRows
            .Single(registration => string.Equals(registration.ActionId, CropHarvestIntent, StringComparison.Ordinal));
        harvest.Descriptor!.Clears.Should().NotBeNull(
            "the one harvest id has to say which occupant it takes off the row, or `ClearingActionSurface` answers nothing for a crop ({0})",
            population);
        harvest.Descriptor.Clears!.Occupants.Should().Contain(
            TileOccupantKind.Crop, "the occupant a crop tile is cleared of ({0})", population);
        harvest.Descriptor.Clears.Cost.Tool.Should().Be(
            "scythe", "the tool the scythe half of the one id takes ({0})", population);
        harvest.Descriptor.ResourceTemplate.Should().Contain(
            claim => claim.Key == "tool:scythe",
            "the scythe half takes its tool from its own claim, so `tool_not_owned:scythe` is the refusal a pack with no scythe earns ({0})",
            population);
        harvest.Descriptor.Arguments.Should().Contain(
            argument => argument.Name == "expectedQualifiedItemId" && argument.ResolvedAtExecution,
            "the item a hand pick promises is the body's, because a scythe-method crop drops its produce and a dead one drops nothing ({0})",
            population);

        // THE FALSIFIER. The checker is re-run over the REAL crop rows with one more id serving the same intent, so the
        // defect it exists for is produced instead of asserted about in prose.
        IReadOnlyList<FarmhandActionRegistration> withASecondHarvester = surface
            .Single(registration => string.Equals(registration.ActionId, CropHarvestIntent, StringComparison.Ordinal))
            is FarmhandActionRegistration harvester
            ? cropRows.Append(harvester with { ActionId = "harvest_crop_clone" }).ToList()
            : cropRows;
        CropRowIntentIds(withASecondHarvester, actionId => actionId == "harvest_crop_clone" ? CropHarvestIntent : FarmhandActionCatalog.CallerIntentOf(actionId))
            .Should().HaveCount(
                2,
                "a second id serving the harvest intent over the same row has to be reported by name, or this gate would "
                + "pass over the split it was written for ({0})",
                population);
    }

    /// <summary>Every registration whose own row declaration names the crop family.</summary>
    private static IReadOnlyList<FarmhandActionRegistration> CropRowRegistrations(IEnumerable<FarmhandActionRegistration> surface) =>
        surface
            .Where(registration => string.Equals(registration.Descriptor?.TargetFamily, CropRowFamily, StringComparison.Ordinal))
            .ToList();

    /// <summary>
    /// The ids serving the harvest intent over those rows, read through the intent resolver the catalogue owns so the
    /// falsifier can drive the same checker from a synthetic answer.
    /// </summary>
    private static List<string> CropRowIntentIds(
        IReadOnlyList<FarmhandActionRegistration> cropRows,
        Func<string?, string?> intentOf) =>
        cropRows
            .Where(registration => string.Equals(intentOf(registration.ActionId), CropHarvestIntent, StringComparison.Ordinal))
            .Select(registration => registration.ActionId)
            .OrderBy(actionId => actionId, StringComparer.Ordinal)
            .ToList();

    /// <summary>
    /// One registration read the way Gate 3 groups it: the intent it serves, the caller's own choice dimensions, and what
    /// its swing would destroy.
    /// </summary>
    private sealed record IntentRow(string ActionId, string Intent, string Dimensions, string Destructive)
    {
        public string Shape => $"{this.Dimensions} / {this.Destructive}";
    }

    /// <summary>
    /// Every registration with its intent already resolved (<paramref name="intentsByAction"/>), so the gate reads the
    /// catalogue's resolver while the falsifier can drive the same checker from a synthetic one.
    /// </summary>
    private static IReadOnlyList<IntentRow> IntentRows(
        IReadOnlyList<FarmhandActionRegistration> surface,
        IReadOnlyDictionary<string, string> intentsByAction) =>
        surface
            .Where(registration => registration.Descriptor is not null)
            .Select(registration => new IntentRow(
                registration.ActionId,
                intentsByAction[registration.ActionId],
                DimensionsOf(registration.Descriptor!),
                registration.Descriptor!.Clears is { } clears
                    ? clears.Destructive ? "destructive" : "non-destructive"
                    : "no-clearing-declared"))
            .ToList();

    /// <summary>
    /// The caller's own choice dimensions: the argument names and types with the two kinds of argument removed that are
    /// not choices at all - an <c>expected*</c> binding guard (the caller's proof the target has not changed) and the
    /// tool slot the action selects for itself.
    /// </summary>
    private static string DimensionsOf(FarmhandActionDescriptor descriptor) =>
        string.Join(",", descriptor.Arguments
            .Where(argument => !argument.Name.StartsWith("expected", StringComparison.Ordinal) && !argument.ResolvedAtExecution)
            .Select(argument => $"{argument.Name}:{argument.Type}")
            .OrderBy(dimension => dimension, StringComparer.Ordinal));

    /// <summary>
    /// Everything wrong with the intent table as it stands: a declared intent that no longer serves two actions, one whose
    /// members moved, one whose members do not agree on the caller's dimensions, and an intent several actions serve that
    /// nothing declares.
    /// </summary>
    private static List<string> IntentSplitFindings(IReadOnlyList<IntentRow> rows, IReadOnlyList<FarmhandCallerIntent> declared)
    {
        Dictionary<string, IntentRow[]> membersByIntent = rows
            .GroupBy(row => row.Intent, StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.OrderBy(row => row.ActionId, StringComparer.Ordinal).ToArray(), StringComparer.Ordinal);
        Dictionary<string, FarmhandCallerIntent> declaredByIntent = declared.ToDictionary(intent => intent.Intent, StringComparer.Ordinal);

        List<string> findings = new();
        foreach ((string intent, IntentRow[] members) in membersByIntent.OrderBy(pair => pair.Key, StringComparer.Ordinal))
        {
            if (!declaredByIntent.TryGetValue(intent, out FarmhandCallerIntent? declaration))
            {
                if (members.Length > 1)
                    findings.Add($"intent_split_undeclared:{intent}: {string.Join("/", members.Select(member => member.ActionId))}");
                continue;
            }

            if (members.Length < 2)
            {
                findings.Add($"intent_declared_without_a_split:{intent}: {intent} is served by {members[0].ActionId} alone, so the entry has outlived its merge");
                continue;
            }

            string[] declaredIds = declaration.ActionIds.OrderBy(actionId => actionId, StringComparer.Ordinal).ToArray();
            string[] servedIds = members.Select(member => member.ActionId).ToArray();
            if (!declaredIds.SequenceEqual(servedIds, StringComparer.Ordinal))
                findings.Add($"intent_declaration_drift:{intent}: declared [{string.Join("/", declaredIds)}] but served [{string.Join("/", servedIds)}]");

            if (members.Select(member => member.Dimensions).Distinct(StringComparer.Ordinal).Count() > 1)
                findings.Add(
                    $"intent_members_do_not_share_dimensions:{intent}: {string.Join(" vs ", members.Select(member => $"{member.ActionId}[{member.Shape}]"))} - "
                    + "two ids under one intent have to be the same caller choice, or they are two choices and stay apart");
        }

        foreach (string intent in declaredByIntent.Keys.Where(intent => !membersByIntent.ContainsKey(intent)).OrderBy(name => name, StringComparer.Ordinal))
            findings.Add($"intent_declared_without_a_split:{intent}: no registration serves it any more");

        return findings;
    }

    /// <summary>Every clearing declaration in the catalogue, in registration order.</summary>
    private static IReadOnlyList<ClearingRow> ClearingRows(IEnumerable<FarmhandActionRegistration> surface) =>
        surface
            .Where(registration => registration.Descriptor?.Clears is not null)
            .Select(registration => new ClearingRow(
                registration.ActionId,
                registration.Descriptor!.TargetFamily ?? FarmhandClearingOffer.NoTargetFamily,
                registration.Descriptor!.Clears!.Cost.Tool,
                registration.Descriptor!.Clears!.Destructive,
                registration.Descriptor!.Clears!.Occupants))
            .ToList();

    /// <summary>Every clearing declaration that names the felled phase of a tree row.</summary>
    private static ClearingRow[] StumpClearers(IReadOnlyList<ClearingRow> rows) =>
        rows.Where(row => row.Occupants.Contains(TileOccupantKind.TreeStump, StringComparer.Ordinal)).ToArray();

    /// <summary>Every clearing declaration that names the standing phase of a tree row.</summary>
    private static ClearingRow[] TrunkClearers(IReadOnlyList<ClearingRow> rows) =>
        rows.Where(row => row.Occupants.Contains(TileOccupantKind.Tree, StringComparer.Ordinal)).ToArray();

    /// <summary>Every clearing declaration that names the pre-maturity phase of a tree row.</summary>
    private static ClearingRow[] SaplingClearers(IReadOnlyList<ClearingRow> rows) =>
        rows.Where(row => row.Occupants.Contains(TileOccupantKind.TreeSapling, StringComparer.Ordinal)).ToArray();

    private static string DescribeIds(IReadOnlyList<ClearingRow> rows) =>
        rows.Count == 0 ? "nothing" : string.Join("/", rows.Select(row => $"`{row.ActionId}` on {row.TargetFamily}"));

    /// <summary>
    /// Everything that still makes the felled stump a second name rather than a second phase of the id that clears the
    /// trunk: more than one id declaring it, an id that is not the trunk's own, a family the row is not published on, or a
    /// caller intent naming a stump clearer at all.
    /// </summary>
    private static List<string> StumpSplitFindings(IReadOnlyList<ClearingRow> rows, IReadOnlyList<FarmhandCallerIntent> declared)
    {
        List<string> findings = new();
        ClearingRow[] stumpClearers = StumpClearers(rows);
        ClearingRow[] trunkClearers = TrunkClearers(rows);
        if (stumpClearers.Length > 1)
            findings.Add($"stump_clearing_ids_split: {string.Join("/", stumpClearers.Select(row => row.ActionId))} all declare they clear `{TileOccupantKind.TreeStump}`");
        if (stumpClearers.Length == 1 && trunkClearers.Length == 1)
        {
            if (!string.Equals(stumpClearers[0].ActionId, trunkClearers[0].ActionId, StringComparison.Ordinal))
                findings.Add(
                    $"stump_cleared_by_another_id: `{stumpClearers[0].ActionId}` clears the felled stump while `{trunkClearers[0].ActionId}` "
                    + "clears the trunk it was - one published row carries both phases, so one id dispatches on the phase");
            if (!string.Equals(stumpClearers[0].TargetFamily, trunkClearers[0].TargetFamily, StringComparison.Ordinal))
                findings.Add(
                    $"stump_cleared_from_another_family: the stump is cleared from `{stumpClearers[0].TargetFamily}` and the trunk from "
                    + $"`{trunkClearers[0].TargetFamily}`, so one of the two is not the family that publishes the row it addresses");
        }

        foreach (FarmhandCallerIntent intent in declared)
            foreach (string actionId in intent.ActionIds.Where(actionId => stumpClearers.Any(row => string.Equals(row.ActionId, actionId, StringComparison.Ordinal))))
                findings.Add(
                    $"stump_intent_declared:{intent.Intent}: the catalogue declares caller intent `{intent.Intent}` = "
                    + $"[{string.Join("+", intent.ActionIds)}], and `{actionId}` is one of the names it serves the felled stump with - "
                    + "the entry has to be deleted with the merge");
        return findings;
    }

    private static List<IGrouping<string, ClearingRow>> Bucketed(IReadOnlyList<ClearingRow> rows) =>
        rows.GroupBy(row => row.Bucket, StringComparer.Ordinal).ToList();

    /// <summary>
    /// The buckets that still hold more than one non-exempt clearing action, each naming its members as `a/b` pairs so
    /// the failure says which two rows are the same choice.
    /// </summary>
    private static List<string> PhaseSplitFindings(IReadOnlyList<ClearingRow> rows, IEnumerable<string> exemptActionIds)
    {
        HashSet<string> exempt = new(exemptActionIds, StringComparer.Ordinal);
        return Bucketed(rows)
            .Select(bucket => new
            {
                bucket.Key,
                Members = bucket.Select(row => row.ActionId).Where(actionId => !exempt.Contains(actionId)).Distinct(StringComparer.Ordinal).ToList(),
            })
            .Where(bucket => bucket.Members.Count > 1)
            .Select(bucket => $"{bucket.Key}: {string.Join("/", bucket.Members)}")
            .ToList();
    }

    /// <summary>
    /// The occupant kinds with more than one non-exempt NON-DESTRUCTIVE clearer. A destructive swing is a different
    /// caller choice (`cut_grass` may take the animals' hay, `harvest_crop` levels a planting), so the two halves are not
    /// duplicates of each other and only the non-destructive half is what "the way through this tile" means.
    /// </summary>
    private static List<string> ShadowClearingFindings(IReadOnlyList<ClearingRow> rows, IEnumerable<string> exemptActionIds)
    {
        HashSet<string> exempt = new(exemptActionIds, StringComparer.Ordinal);
        return rows
            .Where(row => !row.Destructive && !exempt.Contains(row.ActionId))
            .SelectMany(row => row.Occupants.Select(occupant => (Occupant: occupant, row.ActionId)))
            .GroupBy(pair => pair.Occupant, StringComparer.Ordinal)
            .Select(group => new
            {
                group.Key,
                Clearers = group.Select(pair => pair.ActionId).Distinct(StringComparer.Ordinal).ToList(),
            })
            .Where(group => group.Clearers.Count > 1)
            .Select(group => $"{group.Key}: {string.Join("/", group.Clearers)}")
            .ToList();
    }

    /// <summary>
    /// The registrations in the fixture lane that declare a natural-litter occupant, each as
    /// `action_id: occupant (TargetFamily)`. The occupant words come from
    /// <see cref="FarmhandActionDescriptor.Clears"/>, so the finding names what the row itself claims to remove.
    /// </summary>
    private static List<string> WildLitterFindings(
        IReadOnlyList<FarmhandActionRegistration> fixtureLane,
        IEnumerable<string> exemptActionIds)
    {
        HashSet<string> exempt = new(exemptActionIds, StringComparer.Ordinal);
        return fixtureLane
            .Where(registration => registration.Descriptor?.Clears is not null && !exempt.Contains(registration.ActionId))
            .SelectMany(registration => registration.Descriptor!.Clears!.Occupants
                .Where(occupant => NaturalMapLitter.Contains(occupant, StringComparer.Ordinal))
                .Select(occupant => $"{registration.ActionId}: {occupant} ({registration.Descriptor!.TargetFamily})"))
            .ToList();
    }

    private static string Describe(IReadOnlyList<ClearingRow> rows) =>
        string.Join(", ", rows.Select(row => $"{row.ActionId}[{row.Bucket}]=>{string.Join("|", row.Occupants)}"));
}

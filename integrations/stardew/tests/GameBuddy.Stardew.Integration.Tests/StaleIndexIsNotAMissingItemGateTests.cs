using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using Netcode;
using StardewValley;
using StardewValley.Objects;
using Xunit;
using Xunit.Abstractions;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// `a_stale_index_is_not_a_missing_item`: every action whose request names a SLOT AND the ITEM it expects to find there
/// must look the item up in the live pack, instead of reading the slot the plan's snapshot named.
///
/// <para>
/// WHY THE POPULATION IS "slot AND expected item", and not "any action with a slot". A slot in a request is decided one
/// of FOUR ways, and the census prints one number for each. A slot the caller SAW is a pack index into
/// <c>Game1.player.Items</c>: the plan observed it, a sibling node of the same plan may have emptied or shortened that
/// stack since, and the item the request also names is the fact that survives the re-packing - so the executor
/// re-resolves it (<see cref="ExecutionManager.ResolveLiveSlot"/>, printed as <c>migrated</c>). A slot the caller MEANS is
/// part of the request itself, and it can be meant in two DIFFERENT ways - which is why there are two tables and not one:
/// as an ADDRESS (<see cref="SlotIsAnAddress"/>: a chest's own index, a body slot, a crank's slot), where the slot names a
/// container cell; or as part of the action's own PUBLISHED IDENTITY (<see cref="SlotIsInTheIdentity"/>), where the id the
/// receipt must match is BUILT FROM the slot, so re-resolving it does not repair a stale index - it changes what the
/// receipt is about. Both kinds are recorded with their reason and printed, never "fixed". An action that declares a slot
/// and NO expected item is the fourth case: nobody wrote down what should be there, so a stale index is undetectable -
/// printed as <c>declares-only-a-slot</c>, because that is a fact about the catalogue worth seeing.
///
/// <para>
/// MEASURED 2026-11-19 (`round77`): 40 planned plantings, 6 done, <c>seed_not_owned_in_slot</c> 22 times. The planting
/// family was the first walked and the four farming members - <c>fertilize_tile</c>, <c>place_wood_fence</c>,
/// <c>place_crab_pot</c>, <c>bait_crab_pot</c> - the second, driven rather than only declared by
/// <see cref="StaleSlotWalkTests"/> below, and <c>use_item</c>, <c>machine_load</c> and <c>interact_npc_with_item</c> the
/// third. <c>equip_wearable</c> was the last, and it is the reason the resolution seam is typed to an
/// <see cref="Item"/> rather than to a <see cref="StardewValley.Object"/>: a hat is not an Object, so the seam as it was
/// signed could not see one at all. The walk is now complete - <see cref="PendingWalk"/> is empty - and that table stays
/// as the gate's refusal direction rather than as a record of work outstanding.
/// </para>
///
/// <para>
/// WHY <see cref="SlotIsAnAddress"/> IS EMPTY, and why that is an answer rather than a gap. The container family states
/// this boundary in its own header - `chest_store` and `chest_retrieve` take a `chestId` and an item id "and nothing
/// else", because "a slot is perception (which stack the snapshot happened to row up), not intent"
/// (<c>farmhandexecutioncontroller.containeractions.cs</c>). They therefore declare no `slot` at all and never enter
/// this population, and the address table's own invariant - its keys are members of the population - would reject an
/// entry for them anyway. So their absence is not a hole in the table: it is the table saying they were never in this
/// family. An action that DOES declare a slot and makes it an address belongs here with its reason; none does today.
/// </para>
///
/// <para>
/// WHY <see cref="SlotIsInTheIdentity"/> IS NOT EMPTY, and why that is a measurement rather than a debt.
/// <c>place_owned_object</c> hands out an id built from `{location}:{slot}:{qualifiedItemId}:owned-object`
/// (<c>BuildOwnedObjectPlacementTargetId</c>), and the request has to echo that id back; re-resolving the slot therefore
/// produces an id the request can no longer match, which is not a stale index repaired but a different receipt. Its tile
/// is the part the game thread re-decides; its SOURCE is the identity. Each row here names the builder it rests on, and
/// the gate re-reads that builder - so the exemption expires the moment the id stops carrying the slot instead of
/// outliving its reason.
/// </para>
///
/// <para>
/// WHAT IT READS, and therefore what it can miss: it is a source-shape gate over the action's whole request path (its
/// handler arm, the request half, and every Mod method that half calls). It proves each member resolves through the ONE
/// helper that asks the live pack; that the helper answers with the live slot is driven against a real world in
/// <c>PlantSeedStaleSlotTests</c> and <c>SaplingApproachWiringTests</c>, and the builders the in-the-identity rows rest
/// on are re-read in the Mod's source, so an exemption there fails once its id stops carrying the slot. An action that
/// re-resolved inline, without the helper, would be reported here - which is the intent: one seat for that decision.
/// </para>
/// </summary>
public sealed class StaleIndexIsNotAMissingItemGateTests
{
    private const string ModDirectory = "integrations/stardew";
    private const string HandlersDirectory = "integrations/stardew/Handlers";
    private const string SlotArgument = "slot";
    private const string ExpectedItemArgument = "expectedQualifiedItemId";

    /// <summary>The one helper that turns an item name into the slot the pack holds it in.</summary>
    private const string ResolutionSeam = "ResolveLiveSlot(";

    /// <summary>
    /// The population members whose slot is an ADDRESS rather than something the caller saw, with the reason. Recorded
    /// here rather than asserted, because the gate has no business deciding that an address is a stale index. A member
    /// whose slot is part of its own published identity goes in <see cref="SlotIsInTheIdentity"/> instead: both are "the
    /// caller means it", but they are different facts and the census prints them apart.
    /// </summary>
    private static readonly IReadOnlyDictionary<string, string> SlotIsAnAddress = new Dictionary<string, string>(StringComparer.Ordinal);

    /// <summary>
    /// The members whose slot is part of the action's own PUBLISHED IDENTITY - the id the request must echo is built from
    /// the slot, so re-resolving it does not fix a stale index, it changes what the receipt is about. Each row names the
    /// builder it rests on.
    ///
    /// <para>
    /// EVERY ROW EXPIRES, and the gate checks it rather than trusting the sentence: it re-reads the named builder and
    /// fails when that builder's id no longer interpolates the slot. That is the whole expiry test, and it is one grep for
    /// a reader - `{slot}` in <c>BuildOwnedObjectPlacementTargetId</c>. When it fires, the slot has stopped being what the
    /// request is about: delete the row and put the member back in <see cref="PendingWalk"/>, because a slot the id does
    /// not carry is an ordinary stale index again.
    /// </para>
    /// </summary>
    private static readonly IReadOnlyDictionary<string, SlotCarriesTheIdentity> SlotIsInTheIdentity =
        new Dictionary<string, SlotCarriesTheIdentity>(StringComparer.Ordinal)
        {
            ["place_owned_object"] = new SlotCarriesTheIdentity(
                "BuildOwnedObjectPlacementTargetId",
                "the id this request has to echo IS the carried source: the build hashes "
                    + "`{location}:{slot}:{qualifiedItemId}:owned-object`, so the slot is what the receipt is ABOUT. The "
                    + "TILE is the half the game thread re-decides (`Utility.playerCanPlaceItemHere`); the source is the "
                    + "identity, and re-resolving it answers `place_owned_object_target_changed` against the caller's own "
                    + "published id. DELETE THIS ROW if BuildOwnedObjectPlacementTargetId no longer includes the slot - the "
                    + "gate reads that builder and fails first, and the member then belongs back in PendingWalk."),
        };

    /// <summary>
    /// The members that still trust the index, each with the reason it has not been walked yet. EVERY ENTRY EXPIRES: the
    /// gate fails on one that has become a re-resolution, so this list can only shrink, and cannot silently outlive the
    /// walk it records.
    ///
    /// <para>
    /// EMPTY, and that is the finished state rather than an unmeasured one: the last member, <c>equip_wearable</c>, now
    /// re-resolves its bag side like the other twelve. The table stays because it is the gate's refusal DIRECTION - a
    /// member that starts trusting the index again is reported by name as <c>unwalked</c>, so the only ways to pass are to
    /// walk it or to explain it here.
    /// </para>
    /// </summary>
    private static readonly IReadOnlyDictionary<string, string> PendingWalk = new Dictionary<string, string>(StringComparer.Ordinal);

    private static readonly Lazy<Measurement> Measured = new(Measure);

    private readonly ITestOutputHelper output;

    public StaleIndexIsNotAMissingItemGateTests(ITestOutputHelper output)
    {
        this.output = output;
    }

    [Fact]
    public void EverySlotTheCallerSawIsResolvedAgainstTheLivePack()
    {
        Measurement measured = Measured.Value;

        measured.Unresolved.Should().BeEmpty(
            "an action whose handler arm resolves to no request half is an action this gate cannot read, and the census "
                + "below would shrink while still reporting nothing:\n  " + string.Join("\n  ", measured.Unresolved));

        List<Row> trusting = measured.Rows
            .Where(row => row.DeclaresSlotAndItem && !row.SlotIsAnAddress && !row.SlotIsInTheIdentity && !row.ReResolves)
            .ToList();
        List<Row> unwalked = trusting.Where(row => !row.PendingWalk).ToList();
        List<Row> population = measured.Rows.Where(row => row.DeclaresSlotAndItem).ToList();
        HashSet<string> trustingIds = trusting.Select(row => row.ActionId).ToHashSet(StringComparer.Ordinal);
        List<string> pendingThatLeftTheWalk = PendingWalk.Keys.Where(actionId => !trustingIds.Contains(actionId)).ToList();
        List<string> expiredIdentityExemptions = ExpiredIdentityExemptions();
        List<Row> conflicting = population
            .Where(row => (row.SlotIsAnAddress && row.SlotIsInTheIdentity)
                || (row.SlotIsInTheIdentity && row.ReResolves)
                || (row.SlotIsAnAddress && row.ReResolves))
            .ToList();

        this.output.WriteLine(
            $"actions examined {measured.Rows.Count} · trusting {trusting.Count}"
                + $" · address {measured.Rows.Count(row => row.SlotIsAnAddress)}"
                + $" · in-the-identity {measured.Rows.Count(row => row.SlotIsInTheIdentity)}"
                + $" · migrated {measured.Rows.Count(row => row.ReResolves)}"
                + $" · declares-only-a-slot {measured.Rows.Count(row => row.DeclaresOnlySlot)}");
        this.output.WriteLine(
            $"  migrated: {string.Join(", ", measured.Rows.Where(row => row.ReResolves).Select(row => row.ActionId))}");
        this.output.WriteLine(
            $"  slot is an address: {string.Join(", ", measured.Rows.Where(row => row.SlotIsAnAddress).Select(row => row.ActionId))}");
        this.output.WriteLine(
            "  slot is part of the published identity: "
                + string.Join(", ", measured.Rows.Where(row => row.SlotIsInTheIdentity)
                    .Select(row => $"{row.ActionId} ({SlotIsInTheIdentity[row.ActionId].Builder})")));
        this.output.WriteLine($"  awaiting the walk (each entry expires): {string.Join(", ", trusting.Select(row => row.ActionId))}");
        this.output.WriteLine(
            "  declares only a slot, so a stale index is undetectable there: "
                + string.Join(", ", measured.Rows.Where(row => row.DeclaresOnlySlot).Select(row => row.ActionId)));

        population.Should().NotBeEmpty(
            "the population is derived from the catalogue's own argument declarations, so an empty one means the "
                + $"derivation broke, not that nothing needs re-resolving (examined {measured.Rows.Count} registered actions)");

        measured.Rows.Should().Contain(
            row => row.ReResolves,
            "the planting family is the walk that opened this population, so a census whose members all still trust the "
                + "index means the resolution seam was removed, not that nothing needed it");

        unwalked.Select(row => row.ActionId).Should().BeEmpty(
            "these actions name both a slot and the item they expect in it, and they read the slot the plan's snapshot "
                + "named as if it were the item - so a pack that re-ordered reads to the caller as a missing item:\n  "
                + string.Join("\n  ", unwalked.Select(row => $"{row.ActionId}: {row.Site} - resolve the item through {ResolutionSeam}) against the live pack")));

        pendingThatLeftTheWalk.Should().BeEmpty(
            "an entry in the pending walk claims the action still trusts the plan's index, and this census reads that "
                + "claim being false. A slot is exempt for exactly one reason and neither reason is a debt:\n  "
                + string.Join("\n  ", pendingThatLeftTheWalk.Select(WhyItIsNotPending)));

        expiredIdentityExemptions.Should().BeEmpty(
            "an in-the-identity exemption is true only while the id the request has to echo is built from the slot. The "
                + "moment that builder stops carrying it, re-resolving the slot no longer changes what the receipt is "
                + "about and the member is an ordinary stale index:\n  " + string.Join("\n  ", expiredIdentityExemptions));

        conflicting.Select(row => row.ActionId).Should().BeEmpty(
            "a slot is exempt for one reason, and each of the three answers excludes the other two: an address or an "
                + "identity cannot also be re-resolved through the live pack, and one slot cannot be both. One of the rows "
                + "below is wrong about what the request means:\n  " + string.Join("\n  ", conflicting.Select(row => row.Site)));

        SlotIsAnAddress.Keys.Should().BeSubsetOf(population.Select(row => row.ActionId),
            "the address table is read against the population, so an entry for an action that no longer declares both "
                + "arguments is stale");

        SlotIsInTheIdentity.Keys.Should().BeSubsetOf(population.Select(row => row.ActionId),
            "the identity table is read against the same population, so an entry for an action that no longer declares "
                + "both arguments is stale");
    }

    // -----------------------------------------------------------------------------------------------------------

    private static Measurement Measure()
    {
        Dictionary<string, string> bodies = MethodBodies();
        Dictionary<string, (string Method, string Site)> arms = HandlerArms();
        List<Row> rows = new();
        List<string> unresolved = new();

        foreach (FarmhandActionRegistration registration in FarmhandActionCatalog.Registrations)
        {
            if (registration.Kind != FarmhandOperationKind.Execution) continue;
            string[] arguments = registration.Descriptor?.Arguments.Select(argument => argument.Name).ToArray() ?? Array.Empty<string>();
            bool declaresSlot = arguments.Contains(SlotArgument, StringComparer.Ordinal);
            bool declaresItem = arguments.Contains(ExpectedItemArgument, StringComparer.Ordinal);
            if (!declaresSlot) continue;
            if (!arms.TryGetValue(registration.ActionId, out (string Method, string Site) arm))
            {
                unresolved.Add($"{registration.ActionId} -> no handler arm");
                continue;
            }

            string path = RequestPath(bodies, arm.Method);
            if (path.Length == 0)
            {
                unresolved.Add($"{registration.ActionId} -> {arm.Method} ({arm.Site})");
                continue;
            }

            rows.Add(new Row(
                registration.ActionId,
                arm.Site,
                declaresItem,
                path.Contains(ResolutionSeam, StringComparison.Ordinal),
                SlotIsAnAddress.ContainsKey(registration.ActionId),
                SlotIsInTheIdentity.ContainsKey(registration.ActionId),
                PendingWalk.ContainsKey(registration.ActionId)));
        }

        return new Measurement(rows, unresolved);
    }

    /// <summary>
    /// Where an action that claims to still trust the index in <see cref="PendingWalk"/> actually belongs. Read from the two
    /// exemption tables, so the failure names the reason the census disagrees instead of only the id.
    /// </summary>
    private static string WhyItIsNotPending(string actionId) =>
        SlotIsInTheIdentity.TryGetValue(actionId, out SlotCarriesTheIdentity? identity)
            ? $"{actionId}: in-the-identity - {identity.Builder} builds the id this request must echo out of its slot, so "
                + "re-resolving the slot answers a different id instead of repairing a stale one; exempt for good, never a pending walk"
            : SlotIsAnAddress.TryGetValue(actionId, out string? address)
                ? $"{actionId}: address - {address}; exempt for good, never a pending walk"
                : $"{actionId}: migrated - it resolves the item through {ResolutionSeam} already; the walk happened, delete the entry";

    /// <summary>
    /// The in-the-identity rows whose reason has gone. The gate re-reads, in the Mod's own source, the builder each row
    /// rests on and asks only whether that id still interpolates the slot - which is the same one grep the declaration
    /// tells a reader to make, run for them and made to fail.
    /// </summary>
    private static List<string> ExpiredIdentityExemptions()
    {
        Dictionary<string, string> builders = IdentityBuilderBodies();
        List<string> expired = new();
        foreach (KeyValuePair<string, SlotCarriesTheIdentity> exemption in SlotIsInTheIdentity)
        {
            if (!builders.TryGetValue(exemption.Value.Builder, out string? body))
            {
                expired.Add($"{exemption.Key}: {exemption.Value.Builder} is not a builder in the Mod any more");
                continue;
            }

            if (!body.Contains("{slot}", StringComparison.Ordinal))
                expired.Add($"{exemption.Key}: {exemption.Value.Builder} no longer puts the slot in the id");
        }

        return expired;
    }

    /// <summary>
    /// Every <c>Build*TargetId</c> in the Mod, by name, with its declaration slice: the same "to the next declaration in the
    /// same file" reading <see cref="MethodBodies"/> makes, applied to the identity builders.
    /// </summary>
    private static Dictionary<string, string> IdentityBuilderBodies()
    {
        Dictionary<string, string> bodies = new(StringComparer.Ordinal);
        Regex declaration = new(@"static\s+string\s+(?<method>Build\w+TargetId)\s*\(", RegexOptions.CultureInvariant);
        foreach (string file in Directory.EnumerateFiles(RepositoryDirectory(ModDirectory), "farmhandexecutioncontroller*.cs"))
        {
            string source = File.ReadAllText(file);
            MatchCollection declarations = declaration.Matches(source);
            for (int index = 0; index < declarations.Count; index++)
            {
                int end = index + 1 < declarations.Count ? declarations[index + 1].Index : source.Length;
                bodies.TryAdd(declarations[index].Groups["method"].Value, source[declarations[index].Index..end]);
            }
        }

        return bodies;
    }

    /// <summary>Action id to the request half its own handler arm names, read from the production switch arms.</summary>
    private static Dictionary<string, (string Method, string Site)> HandlerArms()
    {
        Dictionary<string, (string, string)> arms = new(StringComparer.Ordinal);
        // `this.executions.RequestLocal*` is a request half on the controller; `this.executions.<Authority>.*` is one an
        // authority the controller owns declares (`GiftProposals.Offer`), so the owned type is allowed for as a segment.
        Regex arm = new("\"(?<action>[a-z0-9_]+)\"\\s*=>\\s*this\\.executions\\.(?:[A-Za-z0-9_]+\\.)?(?<method>\\w+)\\(", RegexOptions.CultureInvariant);
        foreach (string file in Directory.EnumerateFiles(RepositoryDirectory(HandlersDirectory), "*.cs"))
        {
            string source = File.ReadAllText(file);
            foreach (Match match in arm.Matches(source))
                arms.TryAdd(match.Groups["action"].Value, (match.Groups["method"].Value, Path.GetFileName(file)));
        }

        return arms;
    }

    /// <summary>
    /// The Mod's request halves and execution bodies, by method name, with their bodies: the two declaration shapes the
    /// request path is made of (<c>LocalExecutionReceipt RequestLocal*</c> and <c>LocalExecutionReceipt Execute*</c>), plus
    /// the gift-proposal authority's own body, which is where <c>offer_gift_to_player</c>'s request half now lives.
    ///
    /// <para>
    /// A body runs from its declaration to the NEXT one in the same file. Counting braces answers a different question:
    /// the members are expression-bodied, so the first balanced pair of braces can belong to a lambda or to an
    /// interpolated string (<c>$"item={expectedQualifiedItemId}"</c>), and the slice then ends before the
    /// <c>this.Execute...</c> call the member really makes - which read <c>place_wood_fence</c> and <c>place_crab_pot</c>
    /// as members that never resolve while their own bodies did.
    /// </para>
    /// </summary>
    private static Dictionary<string, string> MethodBodies()
    {
        Dictionary<string, string> bodies = new(StringComparer.Ordinal);
        Regex declaration = new(
            @"LocalExecutionReceipt\s+(?<method>(?:(?:RequestLocal|Execute)\w+|Offer))\s*\(",
            RegexOptions.CultureInvariant);
        string modDirectory = RepositoryDirectory(ModDirectory);
        IEnumerable<string> files = Directory.EnumerateFiles(modDirectory, "farmhandexecutioncontroller*.cs")
            .Concat(new[] { Path.Combine(modDirectory, "GiftProposalAuthority.cs") });
        foreach (string file in files)
        {
            string source = File.ReadAllText(file);
            MatchCollection declarations = declaration.Matches(source);
            for (int index = 0; index < declarations.Count; index++)
            {
                int end = index + 1 < declarations.Count ? declarations[index + 1].Index : source.Length;
                bodies.TryAdd(declarations[index].Groups["method"].Value, source[declarations[index].Index..end]);
            }
        }

        return bodies;
    }

    /// <summary>
    /// The action's WHOLE request path, not one method: the request half plus every half it delegates to, because the
    /// receipt is produced in the second one.
    /// </summary>
    private static string RequestPath(IReadOnlyDictionary<string, string> bodies, string requestHalf)
    {
        List<string> parts = new();
        Queue<string> pending = new();
        HashSet<string> seen = new(StringComparer.Ordinal);
        pending.Enqueue(requestHalf);
        while (pending.Count > 0 && seen.Count <= 8)
        {
            string method = pending.Dequeue();
            if (!seen.Add(method) || !bodies.TryGetValue(method, out string? body)) continue;
            parts.Add(body);
            foreach (Match call in Regex.Matches(body, @"this\.(?<method>\w+)\(", RegexOptions.CultureInvariant))
            {
                string called = call.Groups["method"].Value;
                if (bodies.ContainsKey(called) && !seen.Contains(called)) pending.Enqueue(called);
            }
        }

        return string.Join("\n", parts);
    }

    private static string RepositoryDirectory(string relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++, directory = directory.Parent)
            {
                string candidate = Path.Combine(directory.FullName, relative);
                if (Directory.Exists(candidate)) return candidate;
            }
        }

        throw new DirectoryNotFoundException($"repository path not found: {relative}");
    }

    private sealed record Row(
        string ActionId,
        string Site,
        bool DeclaresSlotAndItem,
        bool ReResolves,
        bool SlotIsAnAddress,
        bool SlotIsInTheIdentity,
        bool PendingWalk)
    {
        public bool DeclaresOnlySlot => !this.DeclaresSlotAndItem;
    }

    /// <summary>
    /// One in-the-identity exemption: the builder whose id carries the slot, and the reason a reader can re-check. See
    /// <see cref="SlotIsInTheIdentity"/>.
    /// </summary>
    private sealed record SlotCarriesTheIdentity(string Builder, string Reason);

    private sealed record Measurement(IReadOnlyList<Row> Rows, IReadOnlyList<string> Unresolved);
}

/// <summary>
/// THE WALK THE GATE ONLY DECLARES. <see cref="StaleIndexIsNotAMissingItemGateTests"/> proves by shape that a member of
/// the population resolves the item through the live pack; these cases drive the four farming members, and the three
/// slot-carrying members of the machine/animal/item file (<c>use_item</c>, <c>machine_load</c>,
/// <c>interact_npc_with_item</c>), through their own production entry points and read which half answered.
///
/// <para>
/// Each case builds the measured shape: the plan's node named a slot it OBSERVED, and by the time the body armed the pack
/// had re-packed, so the item the request also names sits in another slot. A body that reads the index answers
/// <c>fertilizer_not_owned_in_slot</c> - or, for the fertilizer, <c>fertilizer_slot_changed</c> - which is a refusal
/// telling the companion she owns no bait while five of them lie three slots along. What the receipt must instead say is
/// the action's own target answer, with the slot the pack answered beside the slot the plan named.
/// </para>
///
/// <para>
/// WHAT THIS CANNOT PROVE, and says so rather than leaving it inferred: the four native effects cannot be completed in
/// this process - a fertilizer application, a fence and a crab pot each reach an engine entry that reads content, and bait
/// is spent by <c>GameLocation.checkAction</c>, which loads item data - so "consumed from the new slot" is read here as
/// the ITEM gate answering with the live slot, the same reading <c>PlantSeedStaleSlotTests</c> takes of the planting
/// family. The one place a body hands the slot on is <c>Game1.player.CurrentToolIndex</c>, and each of the four sets it
/// to the slot the pack answered.
/// </para>
/// </summary>
[Collection(HeadlessGameWorld.Collection)]
public sealed class StaleSlotWalkTests
{
    /// <summary>One step from the actor, which is the radius these actions use for their native call.</summary>
    private const int TileX = 3;
    private const int TileY = 2;

    /// <summary>The slot the plan's node named, and the slot the pack answers after it re-packed.</summary>
    private const int NamedSlot = 0;
    private const int LiveSlot = 5;

    private const string FertilizerItem = "(O)368";
    private const string BaitItem = "(O)685";
    private const string WoodFenceItem = "(O)322";
    private const string CrabPotItem = "(O)710";
    private const string CarryableItem = "(O)24";
    private const string CoffeeBeanItem = "(O)433";
    private const string WearableItem = "(H)0";

    [Fact]
    public void AFertilizerThatMovedInThePackIsFoundWhereThePackHoldsIt()
    {
        using var world = TargetFamilyWorld.Create();
        world.StandAt(TileX - 1, TileY);
        world.PutInPackSlot(NamedSlot, "(O)369", 4, StardewValley.Object.fertilizerCategory);
        world.PutInPackSlot(LiveSlot, FertilizerItem, 3, StardewValley.Object.fertilizerCategory);
        string targetId = TargetId("BuildFertilizerTargetId", world.Farm, NamedSlot, TileX, TileY, FertilizerItem);

        LocalExecutionReceipt receipt = world.NewExecutionManager("fertilize_tile")
            .RequestLocalFertilizeTile("req_fertilize_moved", NamedSlot, TileX, TileY, FertilizerItem, targetId, Deadline());

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be(
            "fertilizer_target_unavailable",
            $"the pack holds the fertilizer the request named, so the tile is the layer that answers (evidence: {receipt.Evidence})");
        receipt.Evidence.Should().Contain(
            $"slot={LiveSlot};named_slot={NamedSlot}",
            "the receipt names the slot the pack answered and the slot the plan named");
        world.Actor.Items[NamedSlot]!.Stack.Should().Be(4, "the named slot's occupant was never the item this request spends");
        world.Actor.Items[LiveSlot]!.Stack.Should().Be(3, "and a refused request consumes nothing from the slot it resolved");
    }

    [Fact]
    public void ABaitThatMovedInThePackIsFoundWhereThePackHoldsIt()
    {
        using var world = TargetFamilyWorld.Create();
        world.StandAt(TileX - 1, TileY);
        world.PutBaitInPackSlot(LiveSlot, BaitItem, 2);
        string targetId = TargetId("BuildCrabPotTargetId", world.Farm, TileX, TileY);

        LocalExecutionReceipt receipt = world.NewExecutionManager("bait_crab_pot")
            .RequestLocalBaitCrabPot("req_bait_moved", NamedSlot, TileX, TileY, BaitItem, targetId, Deadline());

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be(
            "bait_crab_pot_target_unavailable",
            $"the pack holds the bait the request named, so the pot on the tile is what answers (evidence: {receipt.Evidence})");
        receipt.Evidence.Should().Contain(
            $"item={BaitItem};slot={LiveSlot};named_slot={NamedSlot}",
            "the receipt names the item it resolved, the slot the pack answered and the slot the plan named");
        world.Actor.Items[LiveSlot]!.Stack.Should().Be(2, "a refused request consumes nothing from the slot it resolved");
    }

    [Fact]
    public void AWoodFenceThatMovedInThePackIsFoundWhereThePackHoldsIt()
    {
        using var world = TargetFamilyWorld.Create();
        world.StandAt(TileX - 1, TileY);
        world.PutInPackSlot(LiveSlot, WoodFenceItem, 5);
        Farm farm = TheFarmTheHarnessLocationIsNot(world);
        // The tile answers, and it answers BEFORE the native placement: `Utility.playerCanPlaceItemHere` asks
        // `Object.canBePlacedHere`, whose context tags come from `Data/Objects`, a table this process has not loaded.
        // An occupied tile is the world fact that keeps the case on the half it is about.
        farm.objects[new Microsoft.Xna.Framework.Vector2(TileX, TileY)] = TargetFamilyWorld.PlacedObject("(O)324", name: null, category: 0);
        string targetId = TargetId("BuildWoodFenceTargetId", farm, NamedSlot, TileX, TileY);

        LocalExecutionReceipt receipt = PlaceWoodFence(world, "req_fence_moved", NamedSlot, targetId);

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be(
            "wood_fence_target_unavailable",
            $"the pack holds the fence the request named, so the tile is what answers (evidence: {receipt.Evidence})");
        receipt.Evidence.Should().Contain(
            $"slot={LiveSlot};named_slot={NamedSlot}",
            "the receipt names the slot the pack answered and the slot the plan named");
        world.Actor.Items[LiveSlot]!.Stack.Should().Be(5, "a refused request consumes nothing from the slot it resolved");
    }

    [Fact]
    public void ACrabPotThatMovedInThePackIsFoundWhereThePackHoldsIt()
    {
        using var world = TargetFamilyWorld.Create();
        world.StandAt(TileX - 1, TileY);
        world.PutInPackSlot(LiveSlot, CrabPotItem, 2);
        Farm farm = TheFarmTheHarnessLocationIsNot(world);
        string targetId = TargetId("BuildCrabPotPlacementTargetId", farm, NamedSlot, TileX, TileY);

        LocalExecutionReceipt receipt = world.NewExecutionManager("place_crab_pot")
            .RequestLocalPlaceCrabPot("req_pot_moved", NamedSlot, TileX, TileY, CrabPotItem, targetId, Deadline());

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be(
            "crab_pot_target_unavailable",
            $"the pack holds the crab pot the request named, so the water tile is what answers (evidence: {receipt.Evidence})");
        receipt.Evidence.Should().Contain(
            $"slot={LiveSlot};named_slot={NamedSlot}",
            "the receipt names the slot the pack answered and the slot the plan named");
        world.Actor.Items[LiveSlot]!.Stack.Should().Be(2, "a refused request consumes nothing from the slot it resolved");
    }

    /// <summary>
    /// <c>use_item</c>: the plan saw the item in slot 0, and by the time the body arms the stack sits in slot 5. The body
    /// reads the item the request NAMES out of the live pack, so the answer is the item's own (a bare object is inedible)
    /// and the receipt names the slot the pack answered beside the slot the plan named.
    /// </summary>
    [Fact]
    public void AnItemToUseThatMovedInThePackIsFoundWhereThePackHoldsIt()
    {
        using var world = TargetFamilyWorld.Create();
        world.PutInPackSlot(LiveSlot, CarryableItem, 1);

        LocalExecutionReceipt receipt = WithEmptyObjectData(() =>
            world.NewExecutionManager("use_item").RequestLocalUseItem("req_use_moved", NamedSlot, CarryableItem, Deadline()));

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be(
            "item_not_consumable",
            $"the pack holds the item the request named, so the item's own edibility is what answers (evidence: {receipt.Evidence})");
        receipt.Evidence.Should().Contain(
            $"slot={LiveSlot};named_slot={NamedSlot}",
            "the receipt names the slot the pack answered and the slot the plan named");
        world.Actor.Items[LiveSlot]!.Stack.Should().Be(1, "a refused request consumes nothing from the slot it resolved");
    }

    /// <summary>
    /// <c>machine_load</c> carries the input in the pack and addresses the machine by its own identity, so its input is
    /// re-resolved the same way: the harness has no machine at the tile, and THAT is the answer the receipt must reach
    /// instead of "there is nothing in slot 0".
    /// </summary>
    [Fact]
    public void AMachineLoadThatMovedInThePackIsFoundWhereThePackHoldsIt()
    {
        using var world = TargetFamilyWorld.Create();
        world.StandAt(TileX - 1, TileY);
        world.PutInPackSlot(LiveSlot, CoffeeBeanItem, 5);
        string targetId = TargetId("BuildMachineTargetId", world.Farm, TileX, TileY, "(BC)12");

        LocalExecutionReceipt receipt = world.NewExecutionManager("machine_load")
            .RequestLocalLoadMachineInput("req_machine_moved", NamedSlot, TileX, TileY, CoffeeBeanItem, targetId, Deadline());

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be(
            "machine_load_target_changed",
            $"the pack holds the input the request named, so the tile is what answers (evidence: {receipt.Evidence})");
        receipt.Evidence.Should().Contain(
            $"slot={LiveSlot};named_slot={NamedSlot}",
            "the receipt names the slot the pack answered and the slot the plan named");
        world.Actor.Items[LiveSlot]!.Stack.Should().Be(5, "a refused request consumes nothing from the slot it resolved");
    }

    /// <summary>
    /// <c>interact_npc_with_item</c> carries the gift in the pack and addresses the villager by identity, so the gift is
    /// re-resolved the same way: what answers is the villager the request named, not the slot the plan wrote down.
    /// </summary>
    [Fact]
    public void ANpcGiftThatMovedInThePackIsFoundWhereThePackHoldsIt()
    {
        using var world = TargetFamilyWorld.Create();
        world.StandAt(TileX - 1, TileY);
        world.PutInPackSlot(LiveSlot, CarryableItem, 1);

        LocalExecutionReceipt receipt = world.NewExecutionManager("interact_npc_with_item").RequestLocalInteractNpcWithItem(
            "req_gift_moved", NamedSlot, TileX, TileY, CarryableItem, "npc_relationship_0000000000000000", Deadline());

        receipt.State.Should().Be(ExecutionState.Rejected);
        receipt.ReasonCode.Should().Be(
            "npc_interaction_target_gone",
            $"the pack holds the gift the request named, so the villager is the layer that answers (evidence: {receipt.Evidence})");
        receipt.Evidence.Should().Contain("target=npc_relationship_0000000000000000");
    }

    /// <summary>
    /// <c>equip_wearable</c>, the thirteenth member and the one the walk opened its last row for: the plan saw the hat in
    /// slot 0, the pack re-packed it into slot 5, and the request names both. The BAG side is the slot the caller SAW, so
    /// it is re-resolved against the live pack; the EQUIPMENT side - the hat slot inside `expectedTargetId` - is an
    /// address and is NOT re-resolved, because a hat slot is not "some hat slot".
    ///
    /// <para>
    /// This is the one member whose item is not a <c>StardewValley.Object</c>: a <c>Hat</c> derives from <c>Item</c>
    /// directly, which is why the live-pack seam had to widen before this case could pass.
    /// </para>
    /// </summary>
    [Fact]
    public void AWearableThatMovedInThePackIsEquippedFromWhereThePackHoldsIt()
    {
        using var world = TargetFamilyWorld.Create();
        world.PutWearableInPackSlot(LiveSlot, typeof(Hat), WearableItem);
        string targetId = ExecutionManager.BuildWearableTargetId(world.Actor, "hat");

        LocalExecutionReceipt receipt = world.NewExecutionManager("equip_wearable")
            .RequestLocalEquipWearable("req_wearable_moved", NamedSlot, WearableItem, targetId, Deadline());

        receipt.State.Should().Be(
            ExecutionState.Succeeded,
            $"the pack holds the hat the request named, so the equipment side of the move is what answers (evidence: {receipt.Evidence})");
        receipt.ReasonCode.Should().Be("wearable_equipped");
        receipt.Evidence.Should().Contain(
            $"slot={LiveSlot};named_slot={NamedSlot}",
            "the receipt names the slot the pack answered and the slot the plan named");
        world.Actor.hat.Value!.QualifiedItemId.Should().Be(WearableItem, "the hat went onto the body slot the id named");
        world.Actor.Items[LiveSlot].Should().BeNull("the hat left the slot the pack answered");
    }

    /// <summary>
    /// <c>use_item</c> reads <c>Game1.objectData</c> for the drink bit, a table only a loaded save supplies. An empty
    /// table is supplied for the length of the call and taken back afterwards, the same way <see cref="PlaceWoodFence"/>
    /// supplies the one fence row it needs.
    /// </summary>
    private static LocalExecutionReceipt WithEmptyObjectData(Func<LocalExecutionReceipt> request)
    {
        FieldInfo field = typeof(Game1).GetField("objectData", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)!;
        object? before = field.GetValue(null);
        try
        {
            field.SetValue(null, new Dictionary<string, StardewValley.GameData.Objects.ObjectData>(StringComparer.Ordinal));
            return request();
        }
        finally
        {
            field.SetValue(null, before);
        }
    }

    private static long Deadline() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000;

    /// <summary>
    /// One <c>place_wood_fence</c> request with the fence row the resolution asks for in place.
    ///
    /// <para>
    /// <c>Object.IsFenceItem</c> answers from <c>Data/Fences</c> (<c>Fence.GetFenceLookup</c> -&gt;
    /// <c>DataLoader.Fences</c>, Object.cs:6025-6032), which this process never loads. The one row the request names is
    /// supplied for the length of the call and taken back afterwards, because that lookup is process-wide state the next
    /// case must not inherit - the same reason <c>SaplingHarness</c> saves and restores <c>Data/WildTrees</c>.
    /// </para>
    /// </summary>
    private static LocalExecutionReceipt PlaceWoodFence(TargetFamilyWorld world, string requestId, int namedSlot, string targetId)
    {
        FieldInfo lookup = typeof(StardewValley.Fence).GetField("_FenceLookup", BindingFlags.NonPublic | BindingFlags.Static)!;
        object? before = lookup.GetValue(null);
        try
        {
            lookup.SetValue(null, new Dictionary<string, StardewValley.GameData.Fences.FenceData>(StringComparer.Ordinal)
            {
                ["322"] = new StardewValley.GameData.Fences.FenceData(),
            });
            return world.NewExecutionManager("place_wood_fence")
                .RequestLocalPlaceWoodFence(requestId, namedSlot, TileX, TileY, WoodFenceItem, targetId, Deadline());
        }
        finally
        {
            lookup.SetValue(null, before);
        }
    }

    /// <summary>
    /// The two farmstead members authorize before they read anything else - <c>currentLocation is Farm</c> - so the
    /// harness's own <c>GameLocation</c> answers <c>farm_required</c> and never reaches the half under test. This puts a
    /// real <c>Farm</c>, sharing the harness's map, where the actor stands.
    ///
    /// <para>
    /// The construction follows <c>SaplingApproachWiringTests.SaplingHarness</c>, the existing farm fixture: a plain
    /// <c>Farm</c> whose map is the harness's own, named the way the target builders read it, with
    /// <c>Game1._locationLookup</c> present because <c>GameLocation</c>'s own constructor registers into it.
    /// </para>
    /// </summary>
    private static Farm TheFarmTheHarnessLocationIsNot(TargetFamilyWorld world)
    {
        if (HeadlessGameWorld.Static("_locationLookup").Get() is null)
            HeadlessGameWorld.Static("_locationLookup").Set(new Dictionary<string, GameLocation>(StringComparer.OrdinalIgnoreCase));

        var farm = new Farm();
        farm.map = world.Farm.map;
        farm.IsFarm = true;
        farm.IsOutdoors = true;
        typeof(GameLocation)
            .GetField("name", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(farm, new NetString("ProbeFarm"));
        typeof(Game1)
            .GetField("instanceGameLocation", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(Game1.game1, farm);
        world.Actor.currentLocation = farm;
        return farm;
    }

    /// <summary>
    /// One target id from the production builder the snapshot publishes with. Read by reflection because the builders are
    /// private to the partial class: the alternative is a second copy of the hash in the test, which would agree with the
    /// production id only until one of them changed.
    /// </summary>
    private static string TargetId(string builder, params object?[] arguments) =>
        (string)typeof(ExecutionManager)
            .GetMethod(builder, BindingFlags.NonPublic | BindingFlags.Static)!
            .Invoke(null, arguments)!;
}

using System;
using System.Collections.Generic;
using System.Linq;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// ONE CALLER INTENT SERVED BY SEVERAL <c>actionId</c>s, with the reason the split is the engine's rather than the
/// caller's.
///
/// <para>
/// WHY THIS DECLARATION EXISTS. The catalogue's action ids were divided by the ENGINE's class hierarchy - `Pet` against
/// `FarmAnimal`, `SpawnedObject` against `Debris`, a felled `Tree` against an old `ResourceClump` stump - so one physical
/// act arrived at the caller as two names, and the caller had to work out which engine subclass it was standing in front
/// of. Measured 2026-12-04: `d9en` spent four rounds naming the removal of one twig, and one tree was read as
/// `chop_tree`, `clear_tree_sapling` and `chop_stump`. An intent several ids serve is therefore a fact the catalogue
/// states, not a preference.
/// </para>
/// <para>
/// IT IS AN EXPIRING DECLARATION, NOT A PERMANENT EXEMPTION. `NoEngineSubclassSplitForSameCallerIntent` refuses an entry
/// that no longer serves two registered actions (`intent_declared_without_a_split`), so the merge the plan calls for
/// cannot leave the entry behind: deleting it is how the repair is recorded.
/// </para>
/// </summary>
/// <param name="Intent">The intent's one word: the action id the merge keeps, so the future surface is readable off the declaration.</param>
/// <param name="ActionIds">The ids that serve it today, in catalogue order, one of which is <paramref name="Intent"/>.</param>
/// <param name="Reason">Why the engine made it two ids, and which of its two classes each one addresses.</param>
public sealed record FarmhandCallerIntent(string Intent, IReadOnlyList<string> ActionIds, string Reason);

/// <summary>
/// The caller-intent half of the catalogue.
///
/// <para>
/// IT IS A PARTIAL OF <see cref="FarmhandActionCatalog"/> AND A SEPARATE FILE, because the registration file is recorded in
/// `tools/scripts/file-complexity-baseline.json`: its ratchet only allows that file to SHRINK, and a table of intents put
/// beside the registrations would have to grow it. Nothing here reads a registration block, and the one consumer is the
/// gate that refuses an undeclared split.
/// </para>
/// </summary>
public static partial class FarmhandActionCatalog
{
    /// <summary>
    /// The intents the catalogue serves with more than one <c>actionId</c>, each with the engine split that caused it.
    ///
    /// <para>
    /// ONLY THE SPLITS APPEAR HERE. Every other action's intent is its own id (<see cref="CallerIntentOf"/>), so this list
    /// stays the length of the repair rather than the length of the catalogue: an intent joins it when the engine, and
    /// not the caller, decides which of two ids runs.
    /// </para>
    /// </summary>
    public static IReadOnlyList<FarmhandCallerIntent> SharedCallerIntents => sharedCallerIntents ??= new[]
    {
        new FarmhandCallerIntent(
            "pet_animal",
            new[] { "pet_animal", "pet_farm_animal" },
            "petting a creature: `Pet` and `FarmAnimal` are two classes with two interaction paths and two daily flags "
            + "(`Pet.lastPetDay` vs `FarmAnimal.wasPet`), so one act was published as two ids and the caller had to know "
            + "which kind of animal stood on the tile."),
        new FarmhandCallerIntent(
            "harvest_crop",
            new[] { "harvest_crop", "scythe_crop" },
            "taking a ripe crop off its tile: `Crop.harvestMethod` decides whether the engine answers a hand pull or a "
            + "scythe sweep (`HoeDirt.performToolAction`), which is a fact about the crop rather than a choice the caller "
            + "makes - including the risk, since that is what the two declarations disagree about."),
        new FarmhandCallerIntent(
            "pickup_item",
            new[] { "pickup_item", "pickup_forage" },
            "picking a loose thing off the ground: `SpawnedObject` and `Debris` are two engine classes for one act, and "
            + "the reading a caller copies its target id from does not say which class produced the row."),
        new FarmhandCallerIntent(
            "enter_exit",
            new[] { "enter_exit", "travel" },
            "walking through the door or warp the row named: both run through `RequestLocalDoorTransition` and differ only "
            + "in the native entry (`GameLocation.checkAction`'s Warp family vs `Game1.player.warpFarmer`), which the "
            + "caller can neither see nor want."),
        new FarmhandCallerIntent(
            "break_resource_clump",
            new[] { "break_resource_clump", "chop_stump" },
            "clearing what is left of a felled tree: the engine keeps a felled `Tree` as `Tree.stump` and an old stump as "
            + "a `ResourceClump` (`ResourceClump.stumpIndex`), so one act arrives as two ids whose clearing words "
            + "(`tree_stump` and `stump`) do not even match."),
    };

    /// <summary>The one list <see cref="SharedCallerIntents"/> builds on first use; null until then.</summary>
    private static IReadOnlyList<FarmhandCallerIntent>? sharedCallerIntents;

    /// <summary>
    /// The single intent an <c>actionId</c> serves: the id shared by every action that spells the same caller choice, or
    /// the action's OWN id when nothing else serves it, or null for an id the catalogue does not register.
    ///
    /// <para>
    /// THE FALLBACK LIVES HERE and not at each reader: a caller asking "is this intent split" and one asking "which
    /// actions are one intent" would otherwise each carry "unlisted means itself", and the two answers could disagree the
    /// day the declaration grows.
    /// </para>
    /// </summary>
    public static string? CallerIntentOf(string? actionId)
    {
        if (actionId is null) return null;
        foreach (FarmhandCallerIntent shared in SharedCallerIntents)
            if (shared.ActionIds.Contains(actionId, StringComparer.Ordinal))
                return shared.Intent;
        return Registrations.Any(registration => string.Equals(registration.ActionId, actionId, StringComparison.Ordinal))
            ? actionId
            : null;
    }

    /// <summary>
    /// Refuse an intent table the catalogue cannot back, at TYPE INITIALISATION rather than only in a test: an entry that
    /// names an unregistered action, names fewer than two, omits its own id, states no reason, or claims an action a
    /// second intent already owns.
    ///
    /// <para>
    /// ALL FIVE ARE "the declaration outran or outlived the catalogue". Two intents claiming one action is the one that
    /// changes an answer rather than a message: <see cref="CallerIntentOf"/> would return whichever entry it scanned
    /// first. The gate reads the same table and names the same faults, so the production path fails before the suite.
    /// </para>
    /// </summary>
    public static void ValidateSharedCallerIntents(
        IReadOnlyList<FarmhandActionRegistration> registrations,
        IReadOnlyList<FarmhandCallerIntent> intents)
    {
        Dictionary<string, string> ownedBy = new(StringComparer.Ordinal);
        foreach (FarmhandCallerIntent intent in intents)
        {
            if (intent.ActionIds.Count < 2)
                throw new InvalidOperationException($"shared caller intent '{intent.Intent}' names {intent.ActionIds.Count} action(s): an intent only several ids serve is a SPLIT, so a single-id entry has outlived its merge and must be deleted");
            if (!intent.ActionIds.Contains(intent.Intent, StringComparer.Ordinal))
                throw new InvalidOperationException($"shared caller intent '{intent.Intent}' does not name its own id among {string.Join(", ", intent.ActionIds)}: the intent's word is the action the merge keeps, so the future surface is readable off it");
            if (string.IsNullOrWhiteSpace(intent.Reason))
                throw new InvalidOperationException($"shared caller intent '{intent.Intent}' states no reason: which engine classes the ids split over is the fact that makes the entry actionable");
            foreach (string actionId in intent.ActionIds)
            {
                if (!registrations.Any(registration => string.Equals(registration.ActionId, actionId, StringComparison.Ordinal)))
                    throw new InvalidOperationException($"shared caller intent '{intent.Intent}' names unregistered action '{actionId}'");
                if (ownedBy.TryGetValue(actionId, out string? other))
                    throw new InvalidOperationException($"action '{actionId}' is declared under both caller intent '{other}' and '{intent.Intent}': one action serves one intent");
                ownedBy[actionId] = intent.Intent;
            }
        }
    }
}

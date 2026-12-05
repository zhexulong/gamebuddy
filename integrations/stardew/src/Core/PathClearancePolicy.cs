using System;
using System.Collections.Generic;
using System.Linq;
using GameBuddy.Stardew.Core.Policy;

namespace GameBuddy.Stardew.Core;

/// <summary>One tile on the clearing search's own path, with the ruling the catalogue gives it.</summary>
/// <param name="X">The tile's x, as the search named it.</param>
/// <param name="Y">The tile's y, as the search named it.</param>
/// <param name="Kind">What stands there, in the engine's own words (`TileOccupancy.Of`'s name for the tile).</param>
/// <param name="Decision">Whether a walk may clear this tile as part of reaching its goal, and why not when it may not.</param>
public sealed record PathClearStep(int X, int Y, string Kind, PathClearanceDecision Decision)
{
    /// <summary>The one spelling every evidence field uses for a tile of the chain: `kind@x,y`.</summary>
    public string Describe() => $"{this.Kind}@{this.X},{this.Y}";
}

/// <summary>Whether the walk may clear one occupant, and the reason a refusal is refused.</summary>
public sealed record PathClearanceDecision(bool Permitted, string Reason);

/// <summary>
/// Whether a walk that was EXPLICITLY authorised to clear the weeds in its way may clear a given occupant, and why not
/// when it may not.
///
/// <para>
/// THE WHITELIST IS THE CATALOGUE'S, NOT THIS FILE'S. Which occupant a path clear may remove, whether that removal is
/// destructive, and which action performs it are three facts about ONE declaration
/// (<see cref="FarmhandActionDescriptor.Clears"/> on <see cref="Action"/>) and none of them is copied here. A second table
/// of "harmless things in the way" beside the catalogue is the two-spellings defect this repository keeps paying for: it
/// would go on naming a weed after `cut_weeds`' own row said `destructive: true`, and the day it did, a walking request
/// would level the crops behind the one kind it was written for. The gate
/// <c>PathClearancePolicyGateTests</c> reads the same declaration and refuses every occupant whose own entry is
/// destructive, costs stamina, or is not declared by the path-clearing action at all.
/// </para>
/// <para>
/// STAMINA IS AN ARGUMENT RATHER THAN A CONSTANT because the charge is the engine's formula over the live tool and skill
/// (`CostTable.Price`), computed where the actor is, and a walk that spent her stamina under an authorisation that said
/// "free" would be the same defect in the other currency. `null` - undecided - refuses: an unmeasured charge is not zero.
/// </para>
/// </summary>
public static class PathClearancePolicy
{
    /// <summary>The one action a walk is allowed to dispatch on its own behalf, and the whitelist's entry point.</summary>
    public const string Action = "cut_weeds";

    /// <summary>The refusal a walk reports when the tile in its way is not one it may clear.</summary>
    public const string RefusalCode = "clear_step_blocked";

    /// <summary>How many tiles one authorised walk clears when the caller states no ceiling.</summary>
    public const int DefaultMaximumClears = 1;

    /// <summary>The ceiling a caller's <c>maxPathClears</c> is clamped to, so no request can turn a walk into a sweep.</summary>
    public const int MaximumClears = 16;

    /// <summary>The evidence field that carries the search's own chain, in its own order.</summary>
    public const string ChainField = "clear_chain";

    /// <summary>Why a path clear was refused, as tokens a receipt can carry.</summary>
    public const string OccupantNotDeclared = "occupant_not_declared_by_path_clear";
    public const string ActionDestructive = "path_clear_action_is_destructive";
    public const string ChargeNotFree = "path_clear_costs_stamina";
    public const string ChargeUndecided = "path_clear_stamina_undecided";
    public const string CapabilityUnavailable = "path_clear_capability_unavailable";
    public const string NoPublishedClearer = "no_published_action_clears";

    /// <summary>
    /// May a walk clear <paramref name="occupant"/> on its way through?
    ///
    /// Every argument has a default that reads the LIVE authority (the catalogue's own declaration, the published
    /// clearing offers), so a caller with nothing to prove asks one question and a gate that wants to show what a drifting
    /// declaration would do passes its own.
    /// </summary>
    /// <param name="occupant">The engine's name for what stands on the tile (`weed`, `stone`, `tree`).</param>
    /// <param name="staminaCharge">The engine's charge for one swing at it, or null when it could not be decided.</param>
    /// <param name="actionAdvertised">
    /// Whether the path-clearing action is dispatchable at all in this session - the capability set, not the action row:
    /// a caller who has withdrawn `cut_weeds` has withdrawn the permission the authorisation was given under.
    /// </param>
    /// <param name="declared">The action's own `Clears` declaration, or null when the catalogue declares none.</param>
    /// <param name="clearers">Every published action that removes the occupant, with its own declared price.</param>
    public static PathClearanceDecision Decide(
        string occupant,
        int? staminaCharge,
        bool actionAdvertised,
        FarmhandClearingDeclaration? declared = null,
        IReadOnlyList<FarmhandClearingOffer>? clearers = null)
    {
        ArgumentNullException.ThrowIfNull(occupant);
        declared ??= FarmhandActionCatalog.ClearsOf(Action);
        clearers ??= ClearingActionSurface.ClearersOf(occupant, FarmhandActionCatalog.Registrations);

        if (declared is null)
            return new PathClearanceDecision(false, OccupantNotDeclared);
        // A DESTRUCTIVE SWING IS NOT A CLEARING STEP, whatever it is aimed at. This arm is the one a drifting catalogue
        // reaches first: the owner of "a weed is not a crop" is that declaration's own `Destructive` flag.
        if (declared.Destructive)
            return new PathClearanceDecision(false, ActionDestructive);
        if (!declared.Occupants.Contains(occupant, StringComparer.Ordinal))
            return new PathClearanceDecision(false, OccupantNotDeclared);
        if (staminaCharge is not int charge)
            return new PathClearanceDecision(false, ChargeUndecided);
        if (charge != 0)
            return new PathClearanceDecision(false, ChargeNotFree);
        if (!actionAdvertised)
            return new PathClearanceDecision(false, CapabilityUnavailable);
        if (clearers.Count == 0)
            return new PathClearanceDecision(false, NoPublishedClearer);
        return new PathClearanceDecision(true, "permitted");
    }

    /// <summary>The occupants the path-clearing action's own declaration names - the whitelist, read from its owner.</summary>
    public static IReadOnlyList<string> Whitelist(FarmhandClearingDeclaration? declared = null) =>
        (declared ?? FarmhandActionCatalog.ClearsOf(Action))?.Occupants ?? Array.Empty<string>();

    /// <summary>
    /// Every occupant ANY published action declares its swing removes, in catalogue order.
    ///
    /// This is the population a gate over "what may a walk clear" has to examine, and it is derived from the declarations
    /// rather than listed here, so an occupant added to the surface tomorrow is examined the moment its row exists.
    /// </summary>
    public static IReadOnlyList<string> DeclaredOccupants(IEnumerable<FarmhandActionRegistration>? surface = null) =>
        (surface ?? FarmhandActionCatalog.Registrations)
            .Where(registration => registration.Descriptor?.Clears is not null)
            .SelectMany(registration => registration.Descriptor!.Clears!.Occupants)
            .Distinct(StringComparer.Ordinal)
            .ToArray();

    /// <summary>
    /// The same population narrowed to the occupants NO declaration other than the path-clearing action's calls
    /// destructive-free and free of charge - i.e. the ones a drift in either direction would silently admit.
    /// </summary>
    public static IReadOnlyList<string> OccupantsWithADestructiveOwner(IEnumerable<FarmhandActionRegistration>? surface = null) =>
        (surface ?? FarmhandActionCatalog.Registrations)
            .Where(registration => registration.Descriptor?.Clears is { Destructive: true })
            .SelectMany(registration => registration.Descriptor!.Clears!.Occupants)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
}

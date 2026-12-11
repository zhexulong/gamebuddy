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
/// Whether a walk may clear the one tile standing in its own route, and why not when it may not.
///
/// <para>
/// THE BODY KEEPS THE CHAIN IT IS STANDING BESIDE. Measured `multiplayer-loop-1908e417`: a walk stopped beside two
/// colliding weeds answering `clear_step_blocked;remaining_clears=2`, and the pass ended there - so the one decision a
/// walk has all the facts for (this tile, this tool, this charge, right now) was being handed to a caller that would have
/// to walk back to ask it. What returns control is a PRICE: a swing that costs stamina, an occupant no path-clearing
/// action declares, one whose removal is destructive, or an action this session has withdrawn. Those four are the
/// trade-off, and they are exactly the arms below.
/// </para>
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

    /// <summary>
    /// How many chain tiles ONE walk may clear, whether the caller stated a ceiling or not.
    ///
    /// <para>
    /// THE WALK CLEARS BY DEFAULT AND THE POLICY IS THE AUTHORITY, so the number a caller states is a TIGHTENING rather
    /// than a permission: a chain longer than this stops and asks, which is the one case where the size of the chain - as
    /// opposed to one tile's own price - is the caller's decision. The ceiling is also what a caller's
    /// <c>maxPathClears</c> is clamped to, so no request can turn a walk into a sweep.
    /// </para>
    /// </summary>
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

    /// <summary>
    /// What one walk may cut out of a chain, and where it stops.
    ///
    /// <para>
    /// THIS IS THE CONSERVATION. <see cref="Clears"/> is the number of tiles the walk is allowed to cut and therefore the
    /// number of `cut_weeds` executions its request owes: the cut is a real execution whose terminal is the only thing that
    /// removes an occupant, so a tile that is counted here and has no receipt is a tile edited silently. The ceiling can only
    /// SHORTEN the list, and the first tile that is not permitted ENDS it - everything after the stop is untouched, so a
    /// refused tile cannot be reached by a walk that was authorised for the tiles before it.
    /// </para>
    /// </summary>
    /// <param name="Clears">The chain's permitted prefix, in the search's own order, up to the ceiling.</param>
    /// <param name="StoppedAt">The first tile the walk may NOT cut, or null when the chain ends within the ceiling.</param>
    /// <param name="StopReason">The stopping tile's own reason, or the ceiling's own token when the budget ran out.</param>
    public sealed record PathClearanceWalk(IReadOnlyList<PathClearStep> Clears, PathClearStep? StoppedAt, string? StopReason);

    /// <summary>The ceiling's own stop reason: the tiles past it are not refused, they are simply not this walk's.</summary>
    public const string BudgetReached = "path_clear_budget_reached";

    /// <summary>
    /// How far down <paramref name="chain"/> this walk may go, as the number of cuts it owes and the tile that ends it.
    /// </summary>
    /// <param name="chain">The clearing search's chain, each tile with the catalogue's ruling.</param>
    /// <param name="maximumClears">The request's own ceiling, already clamped by the caller.</param>
    public static PathClearanceWalk PlanChain(IReadOnlyList<PathClearStep> chain, int maximumClears)
    {
        ArgumentNullException.ThrowIfNull(chain);
        var clears = new List<PathClearStep>(Math.Min(chain.Count, Math.Max(0, maximumClears)));
        for (int index = 0; index < chain.Count; index += 1)
        {
            PathClearStep step = chain[index];
            if (!step.Decision.Permitted)
                return new PathClearanceWalk(clears, step, step.Decision.Reason);
            if (clears.Count >= maximumClears)
                return new PathClearanceWalk(clears, step, BudgetReached);
            clears.Add(step);
        }

        return new PathClearanceWalk(clears, null, null);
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

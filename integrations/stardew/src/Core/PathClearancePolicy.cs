using System;
using System.Collections.Generic;
using System.Globalization;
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
public sealed record PathClearanceDecision(
    bool Permitted,
    string Reason,
    string? ClearerAction = null,
    string? RequiredTool = null,
    int StaminaCharge = 0,
    int OccupantHits = 1);

/// <summary>One local clearer action a path clear may dispatch, with the occupant token it is allowed to remove.</summary>
public sealed record PathClearanceClearer(string Occupant, string ActionId, bool DestructiveOptIn);

/// <summary>
/// The safety policy a walk applies when it clears debris on its own route.
///
/// <para>
/// DEFAULTS ARE SAFE: only loose non-destructive debris (`weed`, `stone`, `twig`), one-hit occupants, at most four
/// stamina per swing, a hard stamina floor of thirty, and a charged-stamina budget of eight per walk/approach. Grass is
/// supported only through an explicit runtime opt-in (`clearPathKinds`), never by default.
/// </para>
/// </summary>
public sealed record PathClearanceSettings(
    IReadOnlyList<string> AllowedOccupants,
    int MaxSwingStamina = PathClearancePolicy.DefaultMaxSwingStamina,
    int MaxOccupantHits = PathClearancePolicy.DefaultMaxOccupantHits,
    int MinRemainingStamina = PathClearancePolicy.DefaultMinRemainingStamina,
    int MaxChargedWalkStamina = PathClearancePolicy.DefaultMaxChargedWalkStamina)
{
    public static PathClearanceSettings Default => PathClearancePolicy.DefaultSettings;

    public PathClearanceSettings WithAllowedOccupants(IReadOnlyList<string> allowed) => this with { AllowedOccupants = allowed };
}

/// <summary>
/// Whether a walk may clear the one tile standing in its own route, and why not when it may not.
///
/// <para>
/// THE BODY KEEPS THE CHAIN IT IS STANDING BESIDE. Measured `multiplayer-loop-1908e417`: a walk stopped beside two
/// colliding weeds answering `clear_step_blocked;remaining_clears=2`, and the pass ended there - so the one decision a
/// walk has all the facts for (this tile, this tool, this charge, right now) was being handed to a caller that would have
/// to walk back to ask it. What returns control is a PRICE: an occupant outside the active allowlist, one whose removal
/// is destructive without an explicit opt-in, a swing above the single-swing stamina cap, a multi-hit occupant, a swing
/// below the hard stamina floor or past the charged walk budget, a tool the pack does not hold, or an action this
/// session has withdrawn.
/// </para>
/// <para>
/// THE CLEARER COMES FROM THE CATALOGUE. Which action removes an occupant and which tool it requires are read from
/// <see cref="FarmhandClearingOffer"/> (`ClearingActionSurface.ClearersOf`) over the supported local dispatch map, so a
/// drifting declaration goes red in `PathClearancePolicyGateTests` rather than silently dispatching the wrong verb.
/// </para>
/// </summary>
public static class PathClearancePolicy
{
    /// <summary>The refusal a walk reports when the tile in its way is not one it may clear.</summary>
    public const string RefusalCode = "clear_step_blocked";

    /// <summary>How many chain tiles ONE walk may clear, whether the caller stated a ceiling or not.</summary>
    public const int MaximumClears = 16;

    /// <summary>The evidence field that carries the search's own chain, in its own order.</summary>
    public const string ChainField = "clear_chain";

    public const int DefaultMaxSwingStamina = 4;
    public const int DefaultMaxOccupantHits = 1;
    public const int DefaultMinRemainingStamina = 30;
    public const int DefaultMaxChargedWalkStamina = 8;
    public const int MaximumAllowedKindsLength = 128;

    /// <summary>
    /// The local clearer actions a path clear may dispatch. `DestructiveOptIn` marks an occupant whose catalogue
    /// declaration is destructive and which is therefore permitted only when the session allowlist names it.
    /// </summary>
    public static readonly IReadOnlyList<PathClearanceClearer> SupportedClearers = Array.AsReadOnly(new[]
    {
        new PathClearanceClearer("weed", "cut_weeds", DestructiveOptIn: false),
        new PathClearanceClearer("stone", "break_rock", DestructiveOptIn: false),
        new PathClearanceClearer("twig", "clear_twig", DestructiveOptIn: false),
        new PathClearanceClearer("grass", "cut_grass", DestructiveOptIn: true),
    });

    public static readonly IReadOnlyList<string> SupportedOccupants = Array.AsReadOnly(
        SupportedClearers.Select(clearer => clearer.Occupant).ToArray());

    public static readonly IReadOnlyList<string> DefaultAllowedOccupants = Array.AsReadOnly(
        SupportedClearers.Where(clearer => !clearer.DestructiveOptIn).Select(clearer => clearer.Occupant).ToArray());

    public static readonly PathClearanceSettings DefaultSettings = new(DefaultAllowedOccupants);

    /// <summary>Why a path clear was refused, as tokens a receipt can carry.</summary>
    public const string OccupantNotDeclared = "occupant_not_declared_by_path_clear";
    public const string OccupantNotAllowed = "path_clear_occupant_not_allowed";
    public const string ActionDestructive = "path_clear_action_is_destructive";
    public const string ChargeUndecided = "path_clear_stamina_undecided";
    public const string SwingStaminaCapExceeded = "path_clear_swing_stamina_cap_exceeded";
    public const string MultiHitNotPermitted = "path_clear_multi_hit_not_permitted";
    public const string BelowStaminaFloor = "path_clear_below_stamina_floor";
    public const string ChargedWalkBudgetExceeded = "path_clear_charged_walk_budget_exceeded";
    public const string ToolUnavailable = "path_clear_tool_unavailable";
    public const string CapabilityUnavailable = "path_clear_capability_unavailable";
    public const string NoPublishedClearer = "no_published_action_clears";

    /// <summary>The supported clearer entry for one occupant, or null when the occupant is never auto-clearable.</summary>
    public static PathClearanceClearer? ClearerFor(string occupant) =>
        SupportedClearers.FirstOrDefault(clearer => string.Equals(clearer.Occupant, occupant, StringComparison.Ordinal));

    /// <summary>The local action id that clears one occupant, or null when no supported clearer exists.</summary>
    public static string? ClearerActionFor(string occupant) => ClearerFor(occupant)?.ActionId;

    /// <summary>
    /// Parses a `clearPathKinds` specification: a comma-separated subset of <see cref="SupportedOccupants"/>, or
    /// `none`/empty to disable all automatic clearing. Unknown tokens fail closed and name the refused token.
    /// </summary>
    public static bool TryParseAllowedOccupants(string? specification, out IReadOnlyList<string>? allowed, out string? refusedToken)
    {
        allowed = null;
        refusedToken = null;
        if (specification is null)
            return false;
        if (specification.Length > MaximumAllowedKindsLength)
        {
            refusedToken = specification[..Math.Min(specification.Length, 64)];
            return false;
        }

        string trimmed = specification.Trim();
        if (trimmed.Length == 0 || string.Equals(trimmed, "none", StringComparison.Ordinal))
        {
            allowed = Array.Empty<string>();
            return true;
        }

        var requested = new HashSet<string>(StringComparer.Ordinal);
        foreach (string raw in trimmed.Split(','))
        {
            string token = raw.Trim();
            if (token.Length == 0
                || string.Equals(token, "none", StringComparison.Ordinal)
                || ClearerFor(token) is null)
            {
                refusedToken = token.Length == 0 ? "(empty)" : token;
                return false;
            }
            requested.Add(token);
        }

        allowed = Array.AsReadOnly(SupportedOccupants.Where(requested.Contains).ToArray());
        return true;
    }

    /// <summary>
    /// May a walk clear <paramref name="occupant"/> on its way through?
    ///
    /// Every argument has a default that reads the LIVE authority (the catalogue's own declaration, the published
    /// clearing offers), so a caller with nothing to prove asks one question and a gate that wants to show what a
    /// drifting declaration would do passes its own.
    /// </summary>
    /// <param name="occupant">The engine's name for what stands on the tile (`weed`, `stone`, `twig`).</param>
    /// <param name="staminaCharge">The engine's charge for one swing at it, or null when it could not be decided.</param>
    /// <param name="actionAdvertised">Whether the resolved clearing action is dispatchable in this session.</param>
    /// <param name="declared">The clearer action's own `Clears` declaration, or null to read the catalogue.</param>
    /// <param name="clearers">Every published action that removes the occupant, with its own declared price.</param>
    /// <param name="settings">The active session safety policy, or null for the safe defaults.</param>
    /// <param name="playerStamina">The actor's current stamina, for the hard remaining-stamina floor.</param>
    /// <param name="chargedStaminaSpent">Charged stamina already spent by this walk/approach leg.</param>
    /// <param name="occupantHits">How many separate swings this occupant needs, for the single-hit default.</param>
    /// <param name="toolAvailable">Whether the pack holds the tool the resolved clearer declares.</param>
    public static PathClearanceDecision Decide(
        string occupant,
        int? staminaCharge,
        bool actionAdvertised,
        FarmhandClearingDeclaration? declared = null,
        IReadOnlyList<FarmhandClearingOffer>? clearers = null,
        PathClearanceSettings? settings = null,
        int playerStamina = int.MaxValue,
        int chargedStaminaSpent = 0,
        int occupantHits = 1,
        bool toolAvailable = true)
    {
        ArgumentNullException.ThrowIfNull(occupant);
        settings ??= DefaultSettings;
        PathClearanceClearer? clearer = ClearerFor(occupant);
        if (clearer is null)
            return new PathClearanceDecision(false, OccupantNotDeclared);

        clearers ??= ClearingActionSurface.ClearersOf(occupant, FarmhandActionCatalog.Registrations);
        FarmhandClearingOffer? offer = clearers.FirstOrDefault(candidate =>
            string.Equals(candidate.ActionId, clearer.ActionId, StringComparison.Ordinal));
        if (offer is null)
            return new PathClearanceDecision(false, NoPublishedClearer, clearer.ActionId);

        declared ??= FarmhandActionCatalog.ClearsOf(clearer.ActionId);
        PathClearanceDecision Refuse(string reason, int charge = 0, int hits = 1) =>
            new(false, reason, clearer.ActionId, offer.Cost.Tool, charge, hits);

        if (declared is null || !declared.Occupants.Contains(occupant, StringComparer.Ordinal))
            return Refuse(OccupantNotDeclared);
        bool explicitlyAllowed = settings.AllowedOccupants.Contains(occupant, StringComparer.Ordinal);
        if (declared.Destructive && !(clearer.DestructiveOptIn && explicitlyAllowed))
            return Refuse(ActionDestructive);
        if (!explicitlyAllowed)
            return Refuse(OccupantNotAllowed);
        if (staminaCharge is not int charge || charge < 0)
            return Refuse(ChargeUndecided);
        if (occupantHits < 1 || occupantHits > settings.MaxOccupantHits)
            return Refuse(MultiHitNotPermitted, charge, occupantHits);
        if (charge > settings.MaxSwingStamina)
            return Refuse(SwingStaminaCapExceeded, charge, occupantHits);
        if ((long)playerStamina - charge < settings.MinRemainingStamina)
            return Refuse(BelowStaminaFloor, charge, occupantHits);
        if (chargedStaminaSpent < 0 || (long)chargedStaminaSpent + charge > settings.MaxChargedWalkStamina)
            return Refuse(ChargedWalkBudgetExceeded, charge, occupantHits);
        if (!actionAdvertised)
            return Refuse(CapabilityUnavailable, charge, occupantHits);
        if (!toolAvailable)
            return Refuse(ToolUnavailable, charge, occupantHits);
        if (clearers.Count == 0)
            return Refuse(NoPublishedClearer, charge, occupantHits);
        return new PathClearanceDecision(true, "permitted", clearer.ActionId, offer.Cost.Tool, charge, occupantHits);
    }

    /// <summary>The refusal fields a blocked chain step publishes beside the chain itself.</summary>
    public static string DescribeRefusal(PathClearStep step)
    {
        ArgumentNullException.ThrowIfNull(step);
        PathClearanceDecision decision = step.Decision;
        var parts = new List<string> { $"path_clear_refusal={decision.Reason}" };
        if (decision.ClearerAction is { Length: > 0 } action)
            parts.Add($"clearer={action}");
        if (decision.RequiredTool is { Length: > 0 } tool)
            parts.Add($"required_tool={tool}");
        if (decision.StaminaCharge != 0)
            parts.Add($"stamina_charge={decision.StaminaCharge.ToString(CultureInfo.InvariantCulture)}");
        if (decision.OccupantHits > 1)
            parts.Add($"occupant_hits={decision.OccupantHits.ToString(CultureInfo.InvariantCulture)}");
        return string.Join(";", parts);
    }

    /// <summary>What one walk may cut out of a chain, and where it stops.</summary>
    public sealed record PathClearanceWalk(IReadOnlyList<PathClearStep> Clears, PathClearStep? StoppedAt, string? StopReason);

    /// <summary>The ceiling's own stop reason: the tiles past it are not refused, they are simply not this walk's.</summary>
    public const string BudgetReached = "path_clear_budget_reached";

    /// <summary>
    /// How far down <paramref name="chain"/> this walk may go, as the number of cuts it owes and the tile that ends it.
    /// </summary>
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

    /// <summary>The occupants of declarations flagged destructive.</summary>
    public static IReadOnlyList<string> OccupantsWithADestructiveOwner(IEnumerable<FarmhandActionRegistration>? surface = null) =>
        (surface ?? FarmhandActionCatalog.Registrations)
            .Where(registration => registration.Descriptor?.Clears is { Destructive: true })
            .SelectMany(registration => registration.Descriptor!.Clears!.Occupants)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
}

using System;
using System.Collections.Generic;
using GameBuddy.Stardew.Core.Policy;

namespace GameBuddy.Stardew.Sensory;

/// <summary>
/// ONE WORLD'S WORTH OF CARD RULES, and the debounce table that belongs to exactly those rules.
///
/// <para>
/// The Host judges a card's hooks when it loads them (`host/src/behaviour-hooks.ts`): the closed points, the cancel-safe
/// bodies, the edge and the debounce floor are all decided there, and a rule that reached this class has already passed.
/// What is left is the half that needs the world - the four boundaries, the single winner, the debounce window - and that
/// is <see cref="HookSafetyEnvelope"/>'s.
/// </para>
/// <para>
/// THE SCAN NEVER EXECUTES. A launch is a CANDIDATE published to the Host as a world fact, and the Host issues the action
/// through the ordinary request path with its own ledger and receipt. A scan that dispatched natively would be a second
/// execution authority with no receipt the conversation could see, which is the failure this split exists to prevent.
/// </para>
/// </summary>
internal sealed class CompanionHookScan
{
    private readonly List<HookRule> rules = new();
    private readonly Dictionary<string, long> lastLaunchedMs = new(StringComparer.Ordinal);

    // The crossings, per hook point: a rule that names an edge answers the crossing, not the level, and this is where the
    // level's memory lives. Cleared with the rule set, because a card that changed its hooks asked for a different world.
    private readonly HookSafetyEnvelope.HookEdgeTracker edges = new();

    private const int IdleDwellScansRequired = 15;
    private int consecutiveIdleScans;
    private string? lastIdleLocation;

    /// <summary>Whether this world carries any rule at all. A world with none skips the scan entirely.</summary>
    internal bool HasRules => this.rules.Count > 0;

    /// <summary>The rules currently in force, in the order the Host published them.</summary>
    internal IReadOnlyList<HookRule> Rules => this.rules;

    /// <summary>
    /// Replaces the rule set. The debounce table is NOT carried over between sets: a rule's window belongs to the rule,
    /// and a card that changed its hooks asked for a different behaviour rather than for a cooldown.
    /// </summary>
    internal void Apply(IReadOnlyList<HookRule> next)
    {
        this.consecutiveIdleScans = 0;
        this.lastIdleLocation = null;
        this.rules.Clear();
        this.lastLaunchedMs.Clear();
        this.edges.Reset();
        this.rules.AddRange(next);
    }

    internal bool StabilizeIdleTick(bool rawIdle, string? locationName)
    {
        if (!rawIdle || !string.Equals(locationName, this.lastIdleLocation, StringComparison.Ordinal))
        {
            this.consecutiveIdleScans = 0;
            this.lastIdleLocation = locationName;
            return false;
        }
        if (this.consecutiveIdleScans < IdleDwellScansRequired)
            this.consecutiveIdleScans++;
        return this.consecutiveIdleScans >= IdleDwellScansRequired;
    }

    /// <summary>
    /// One scan: the envelope decides, and a launch stamps its own rule so the next window is measured from this instant.
    /// </summary>
    internal HookLaunchDecision Advance(HookEnvelopeFacts facts, long nowMs)
    {
        IReadOnlyDictionary<string, HookEdge> crossed = this.edges.Observe(
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                ["on_player_nearby"] = facts.PlayerNearby,
                ["on_weather_rain"] = facts.WeatherRain,
                ["on_idle_tick"] = facts.IdleTick,
                ["on_near_facility"] = facts.NearFacility,
            });
        HookLaunchDecision decision = HookSafetyEnvelope.Decide(facts, this.rules, this.lastLaunchedMs, nowMs, crossed);
        if (decision.Launches && decision.ActionId is not null && decision.Point is not null)
            this.lastLaunchedMs[HookSafetyEnvelope.RuleKey(new HookRule(decision.Point, decision.ActionId, 0))] = nowMs;
        return decision;
    }
}

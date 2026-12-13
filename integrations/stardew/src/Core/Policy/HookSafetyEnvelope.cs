using System;
using System.Collections.Generic;
using System.Linq;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// One card rule as the envelope reads it: a closed hook point, a body-language action, and how long the same rule must
/// stay quiet after it fires.
/// </summary>
/// <summary>Which crossing of a hook point's condition a rule answers.</summary>
public enum HookEdge
{
    /// <summary>The condition became true this scan (they walked up to her; the rain started).</summary>
    Enter,

    /// <summary>The condition became false this scan (they walked away; the rain stopped).</summary>
    Leave,
}

/// <summary>
/// One card rule as the envelope reads it: a closed hook point, a body-language action, how long the same rule stays quiet
/// after it fires, and WHICH CROSSING it answers.
///
/// <para>
/// THE EDGE IS PART OF THE RULE, NOT A REFINEMENT OF IT. A rule that names no edge answers the level - "is it true now" -
/// which is what every card written so far means. A rule that names an edge answers only the crossing, so a condition that
/// stays true opens ONE turn instead of one per debounce window.
/// </para>
/// </summary>
public readonly record struct HookRule(string Point, string ActionId, int DebounceMs, HookEdge? Edge = null);

/// <summary>
/// Everything the envelope is allowed to know, as plain data.
///
/// <para>
/// IT IS PLAIN DATA ON PURPOSE. The envelope's whole job is to answer "may this rule fire, and which one wins" for the
/// four boundary classes the plan names, and a decision that could only be tested with a running game is a decision
/// nobody tests. The Mod fills this struct from the live world; the suite fills it by hand.
/// </para>
/// </summary>
public readonly record struct HookEnvelopeFacts(
    int ActiveBodySlotCount,
    bool ActorCanMove,
    string DispositionKind,
    bool HostileMonsterNearby,
    int TimeOfDay,
    bool PlayerNearby,
    bool IdleTick,
    bool WeatherRain,
    bool NearFacility);

/// <summary>What the envelope decided, with the reason the caller can act on.</summary>
public readonly record struct HookLaunchDecision(
    bool Launches,
    string ReasonCode,
    string? ActionId,
    string? Point,
    string Evidence)
{
    public static HookLaunchDecision Refused(string reasonCode, string evidence) => new(false, reasonCode, null, null, evidence);

    public static HookLaunchDecision Launch(string actionId, string point, string evidence) =>
        new(true, "hook_launched", actionId, point, evidence);
}

/// <summary>
/// THE HOOK SAFETY ENVELOPE: the boundary classes that must produce strictly zero automatic launches, the fixed-priority
/// arbitration that makes at most one rule win when several conditions hold, and the per-rule debounce that stops two
/// rules from ping-ponging.
///
/// <para>
/// THE FOUR BOUNDARIES ARE CHECKED BEFORE ANY RULE IS CONSIDERED, in a fixed order, so a card that says nothing about
/// work still cannot sit down while a plan is running:
/// </para>
/// <list type="number">
///   <item>a body slot is busy (<c>DayAdvance</c>, <c>BombFuse</c>, <c>Fishing</c>, any execution);</item>
///   <item>the actor cannot move;</item>
///   <item>the scenario is not idle (a dialogue box, a cutscene, a shop, a pass-out);</item>
///   <item>a hostile monster is inside the safe radius;</item>
///   <item>the clock is at or past the curfew minute.</item>
/// </list>
///
/// <para>
/// THE SCAN IS LOW FREQUENCY BY CONTRACT: <see cref="ScanHz"/> is the 4-6 Hz beat the plan asks for, and the debounce
/// floor in the Host's own validation is above one scan period, so a rule cannot fire on consecutive scans.
/// </para>
/// </summary>
public static class HookSafetyEnvelope
{
    /// <summary>The scan rate the world-side caller must use. Below the debounce floor, so one rule cannot run twice per scan.</summary>
    public const int ScanHz = 5;

    /// <summary>The minute after which no rule may fire: bedtime is the body's, not the card's.</summary>
    public const int CurfewMinute = 2200;

    /// <summary>
    /// The fixed priority of each hook point. A rule's priority comes from its POINT, never from the card, so a card
    /// cannot buy precedence by writing a bigger number: the player's proximity answers first, then the facility in front
    /// of her, then the weather, and the idle tick is the filler that loses every tie.
    /// </summary>
    private static readonly IReadOnlyDictionary<string, int> PointPriority =
        new Dictionary<string, int>(StringComparer.Ordinal)
        {
            ["on_player_nearby"] = 4,
            ["on_near_facility"] = 3,
            ["on_weather_rain"] = 2,
            ["on_idle_tick"] = 1,
        };

    /// <summary>Whether this word is one of the closed hook points.</summary>
    public static bool IsKnownPoint(string point) => PointPriority.ContainsKey(point);

    /// <summary>Whether the companion is settled in an idle disposition so <c>on_idle_tick</c> holds.</summary>
    public static bool IsIdleTick(bool settled, string? disposition) =>
        settled && string.Equals(disposition, "idle", StringComparison.Ordinal);

    /// <summary>Whether one rule's own condition holds in these facts.</summary>
    public static bool ConditionHolds(string point, HookEnvelopeFacts facts) =>
        point switch
        {
            "on_player_nearby" => facts.PlayerNearby,
            "on_idle_tick" => facts.IdleTick,
            "on_weather_rain" => facts.WeatherRain,
            "on_near_facility" => facts.NearFacility,
            _ => false,
        };

    /// <summary>
    /// The boundary the plan refuses to let a card cross, or <c>null</c> when the world is safe to act on.
    ///
    /// <para>
    /// THE ORDER IS THE EVIDENCE. Two boundaries can hold at once - a plan running at 22:30 - and the reason code must
    /// name the one that decided, so the first match wins and later ones are not evaluated.
    /// </para>
    /// </summary>
    public static string? BoundaryRefusal(HookEnvelopeFacts facts)
    {
        if (facts.ActiveBodySlotCount > 0) return "hook_envelope_body_busy";
        if (!facts.ActorCanMove) return "hook_envelope_cannot_move";
        if (!string.Equals(facts.DispositionKind, "idle", StringComparison.Ordinal))
            return $"hook_envelope_disposition_{facts.DispositionKind}";
        if (facts.HostileMonsterNearby) return "hook_envelope_monster_nearby";
        if (facts.TimeOfDay >= CurfewMinute) return "hook_envelope_curfew";
        return null;
    }

    /// <summary>
    /// Whether the body must yield what a hook already gave it, this frame and before any admission.
    ///
    /// <para>
    /// THE ONE PLACE THIS DIFFERS FROM <see cref="BoundaryRefusal"/>: a body that is ALREADY seated or standing somewhere is
    /// not "busy", so the slot count is not part of this question - a work command is. The caller passes
    /// <paramref name="workWaiting"/> and the same danger facts, and true means "call Halt()/StopSitting(animate: false)
    /// before the next admission, never answer <c>body_held</c>".
    /// </para>
    /// </summary>
    public static bool MustYield(HookEnvelopeFacts facts, bool workWaiting)
    {
        if (workWaiting) return true;
        if (!facts.ActorCanMove) return true;
        if (!string.Equals(facts.DispositionKind, "idle", StringComparison.Ordinal)) return true;
        if (facts.HostileMonsterNearby) return true;
        return facts.TimeOfDay >= CurfewMinute;
    }

    /// <summary>
    /// The single winner among the rules whose conditions hold, or the refusal that says why nothing may fire.
    /// </summary>
    /// <param name="facts">The live world, already reduced to the facts this envelope is allowed to read.</param>
    /// <param name="rules">The card's validated rules (see the Host's <c>behaviour-hooks.ts</c>).</param>
    /// <param name="lastFiredMs">Per-rule millisecond stamp of the last launch, keyed by <see cref="RuleKey"/>.</param>
    /// <param name="nowMs">The clock the debounce is judged against.</param>
    public static HookLaunchDecision Decide(
        HookEnvelopeFacts facts,
        IReadOnlyList<HookRule> rules,
        IReadOnlyDictionary<string, long> lastFiredMs,
        long nowMs,
        IReadOnlyDictionary<string, HookEdge>? observedEdges = null)
    {
        if (rules.Count == 0) return HookLaunchDecision.Refused("hook_envelope_no_rules", $"scan_hz={ScanHz}");
        string? boundary = BoundaryRefusal(facts);
        if (boundary is not null)
            return HookLaunchDecision.Refused(
                boundary,
                $"slots={facts.ActiveBodySlotCount};can_move={Lower(facts.ActorCanMove)};disposition={facts.DispositionKind};"
                + $"monster={Lower(facts.HostileMonsterNearby)};time={facts.TimeOfDay};scan_hz={ScanHz}");

        // THE LEVEL IS NOT THE EVENT. A rule that names an edge answers only the crossing, because a condition that stays
        // true (rain, a player standing beside her, an idle tick) would otherwise re-fire once per debounce window and open a
        // model turn each time. `null` means the caller keeps no edge state (a single-shot diagnostic) and every rule is a
        // candidate exactly as before.
        List<HookRule> candidates = rules
            .Where((rule) => ConditionHolds(rule.Point, facts))
            .Where(
                (rule) =>
                    observedEdges is null
                    || rule.Edge is null
                    || (observedEdges.TryGetValue(rule.Point, out HookEdge observed) && observed == rule.Edge))
            .ToList();
        if (candidates.Count == 0)
            return HookLaunchDecision.Refused(
                "hook_envelope_no_condition",
                $"player_nearby={Lower(facts.PlayerNearby)};idle_tick={Lower(facts.IdleTick)};rain={Lower(facts.WeatherRain)};"
                + $"near_facility={Lower(facts.NearFacility)};scan_hz={ScanHz}");

        // FIXED PRIORITY, THEN THE ACTION ID: the tie-break is ordinal so the same two rules always resolve the same way,
        // which is what stops two equal-priority rules from alternating between scans.
        candidates.Sort(
            (left, right) =>
            {
                int byPoint = Priority(right.Point).CompareTo(Priority(left.Point));
                return byPoint != 0 ? byPoint : string.CompareOrdinal(left.ActionId, right.ActionId);
            });

        List<string> cooling = new List<string>();
        foreach (HookRule candidate in candidates)
        {
            string key = RuleKey(candidate);
            if (lastFiredMs.TryGetValue(key, out long last) && nowMs - last < candidate.DebounceMs)
            {
                cooling.Add($"{key}={nowMs - last}ms");
                continue;
            }

            return HookLaunchDecision.Launch(
                candidate.ActionId,
                candidate.Point,
                $"point={candidate.Point};priority={Priority(candidate.Point)};candidates={candidates.Count};"
                + $"scan_hz={ScanHz}{(cooling.Count == 0 ? string.Empty : $";cooling={string.Join(",", cooling)}")}");
        }

        return HookLaunchDecision.Refused(
            "hook_envelope_debounced",
            $"candidates={candidates.Count};cooling={string.Join(",", cooling)};scan_hz={ScanHz}");
    }

    /// <summary>
    /// THE CROSSINGS THIS SCAN MADE, remembered per hook point.
    ///
    /// <para>
    /// A condition is a level ("is it raining"); an edge is the crossing ("the rain just started"). Nothing in the facts says
    /// which crossing happened, because a level has no memory - so the memory lives here, one previous reading per point, and a
    /// point that did not change crossed nothing. The FIRST reading of a point is not an edge: a body that starts the session
    /// standing in the rain did not just see it start.
    /// </para>
    ///
    /// <para>
    /// WHY THE MEMORY IS PER POINT AND NOT PER RULE: two rules on the same point (two actions, or one action with both edges)
    /// answer the same crossing. Keyed on the pair, whichever rule was read first would consume the edge the other needs, and
    /// the order the card listed them in would decide who saw it.
    /// </para>
    /// </summary>
    public sealed class HookEdgeTracker
    {
        private readonly Dictionary<string, bool> lastHolds = new Dictionary<string, bool>(StringComparer.Ordinal);

        /// <summary>
        /// Record this scan's readings and answer the edges they crossed. A point absent from <paramref name="holds"/> is left
        /// alone - the caller reports only the points it can read.
        /// </summary>
        public IReadOnlyDictionary<string, HookEdge> Observe(IReadOnlyDictionary<string, bool> holds)
        {
            Dictionary<string, HookEdge> crossed = new Dictionary<string, HookEdge>(StringComparer.Ordinal);
            foreach (KeyValuePair<string, bool> reading in holds)
            {
                if (this.lastHolds.TryGetValue(reading.Key, out bool previous) && previous != reading.Value)
                    crossed[reading.Key] = reading.Value ? HookEdge.Enter : HookEdge.Leave;
                this.lastHolds[reading.Key] = reading.Value;
            }

            return crossed;
        }

        /// <summary>Forget every reading, so the next scan is a first reading and crosses nothing.</summary>
        public void Reset() => this.lastHolds.Clear();
    }
    /// <summary>The identity of one rule in the debounce table: the pair, never the row's position.</summary>
    public static string RuleKey(HookRule rule) => $"{rule.Point}:{rule.ActionId}";

    private static int Priority(string point) => PointPriority.TryGetValue(point, out int priority) ? priority : 0;

    private static string Lower(bool value) => value ? "true" : "false";
}

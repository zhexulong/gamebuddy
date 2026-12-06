using GameBuddy.Stardew;
using GameBuddy.Stardew.Core.Models;

namespace GameBuddy.Stardew.Navigation;

/// <summary>
/// A private admission which copies the destination binding exactly once. It is
/// intentionally not serializable and does not retain the public selector or
/// its opaque reference.
/// </summary>
internal sealed record NavigationAdmission(
    NavigationRuntimeSnapshot Runtime,
    NavigationDestinationResolution Resolution)
{
    internal bool IsAccepted => this.Resolution.FailureReason is null && this.Resolution.Binding is not null;
}

/// <summary>
/// Owns the private Navigation lifecycle decision. The connected execution
/// controller remains the sole receipt/ledger authority; this class exposes
/// at most one ordinary next leg and never a public route.
/// </summary>
internal sealed class AcceptedNavigationExecution
{
    private readonly NavigationRuntimeSnapshot runtime;
    private readonly NavigationDestinationResolution? acceptedResolution;
    private readonly HashSet<NavigationTransitionLeg> blockedLegs = new();
    private long observationSequence;

    /// <summary>
    /// Direct-transition planner used for first-hop navigation.
    /// This constructor creates a planner that re-resolves the selector each time.
    /// </summary>
    internal AcceptedNavigationExecution(NavigationRuntimeSnapshot runtime)
    {
        this.runtime = runtime;
    }

    private AcceptedNavigationExecution(NavigationAdmission admission)
    {
        this.runtime = admission.Runtime;
        this.acceptedResolution = admission.Resolution;
    }

    internal NavigationReferenceStore References => this.runtime.References;

    /// <summary>
    /// Resolves a public selector once and copies its private destination
    /// binding. Later <see cref="PlanNextRouteLeg"/> calls never consult references or
    /// re-resolve the selector, so a subsequently expired ref cannot revoke an
    /// already accepted execution.
    /// </summary>
    internal static NavigationAdmission Admit(
        NavigationDestinationSelector selector,
        NavigationRuntimeSnapshot runtime)
    {
        DerivedDestinationSet? set = runtime.SetProvider();
        if (set is null)
            return new NavigationAdmission(runtime, new NavigationDestinationResolution(
                null, null, null, "destination_access_indeterminate")
            { FailureDetail = "destination_set=unavailable" });

        NavigationBindingContext context = new(
            runtime.RuntimeInstanceId,
            runtime.Scope,
            set.Generation,
            1,
            DateTimeOffset.UtcNow);
        return new NavigationAdmission(runtime, Resolve(selector, set, context, runtime.References));
    }

    /// <summary>Constructs an execution-private route-leg planner from
    /// an accepted admission. The public selector is deliberately absent.</summary>
    internal static AcceptedNavigationExecution ForAcceptedDestination(NavigationAdmission admission) =>
        new(admission);

    internal bool HasAcceptedDestination => this.acceptedResolution?.Binding is not null
        && this.acceptedResolution.FailureReason is null;

    /// <summary>
    /// Records a leg whose approach the body cannot take, so the next plan looks for another PUBLISHED route.
    ///
    /// <para>
    /// The leg is not removed from the world, and the topology is not edited: this is a fact about this execution's
    /// attempts, so it lives with the execution and dies with it. Bounded by the topology's own edge count - every
    /// call removes one leg from what <see cref="PlanNextRouteLeg"/> may cross, so the caller's retry loop can only
    /// run as many times as there are legs to refuse.
    /// </para>
    /// </summary>
    internal void ExcludeBlockedLeg(NavigationTransitionLeg leg) => this.blockedLegs.Add(leg);

    /// <summary>
    /// Re-resolves the passed selector and decides the next exclusive outcome on
    /// the game thread. Every admission/arm/commit boundary revalidates the
    /// current destination authority and the live source facts.
    /// </summary>
    internal NavigationPlan PlanDirectTransition(NavigationDestinationSelector selector)
    {
        DerivedDestinationSet? set = this.runtime.SetProvider();
        if (set is null)
            return NavigationPlan.Blocked("destination_access_indeterminate", "world_map_unavailable");

        NavigationBindingContext context = new(
            this.runtime.RuntimeInstanceId,
            this.runtime.Scope,
            set.Generation,
            ++this.observationSequence,
            DateTimeOffset.UtcNow);

        NavigationDestinationResolution resolution = Resolve(selector, set, context, this.runtime.References);
        if (resolution.Binding is null)
            return PlanWithoutLiveWorld(resolution);

        NavigationWorldView view = this.runtime.WorldSource.CurrentView(resolution.Binding);
        return new NavigationPlan(resolution, view, NavigationOutcomeDecider.DecideDirectTransition(resolution, view));
    }

    /// <summary>
    /// Reads fresh current-world and all-loaded ordinary-warp facts, then plans
    /// only the next private edge. This path never resolves a selector,
    /// reads a reference store, publishes a receipt, or starts native movement;
    /// it relies on the binding already accepted during admission.
    /// </summary>
    internal NavigationPlan PlanNextRouteLeg()
    {
        NavigationDestinationResolution resolution = this.acceptedResolution
            ?? new NavigationDestinationResolution(null, null, null, "navigation_admission_required")
            { FailureDetail = "admission=none" };
        NavigationDestinationBinding? binding = resolution.Binding;
        if (binding is null)
            return PlanWithoutLiveWorld(resolution);

        NavigationWorldView view = this.runtime.WorldSource.CurrentView(binding);
        NavigationOutcome? terminal = NavigationOutcomeDecider.DecideTerminalBeforeRouting(resolution, view);
        if (terminal is not null)
            return new NavigationPlan(resolution, view, terminal);

        INavigationConnectivitySource? connectivity = this.runtime.ConnectivitySource;
        string reason = "connectivity_unavailable";
        NavigationOrdinaryWarpTopology? topology = null;
        if (connectivity is null || !connectivity.TryCreateCurrentOrdinaryWarpTopology(binding, out topology, out reason))
            return new NavigationPlan(resolution, view, new NavigationOutcome(
                ExecutionState.Blocked,
                "destination_access_indeterminate",
                $"destination={resolution.DisplayLabel ?? "destination"};topology={reason}"));

        NavigationRoutePlanResult route = new NavigationRoutePlanner().Plan(
            topology!, view.CurrentSourceLocation!, binding, leg => !this.blockedLegs.Contains(leg));
        NavigationOutcome outcome = route.Kind switch
        {
            NavigationRoutePlanKind.Arrived => new NavigationOutcome(
                ExecutionState.Succeeded,
                "navigation_completed",
                $"destination={resolution.DisplayLabel ?? "destination"};location={view.CurrentSourceLocation};arrived=true;postcondition=true"),
            NavigationRoutePlanKind.NextEdge => new NavigationOutcome(ExecutionState.Running, "accepted", null, route.NextLeg),
            NavigationRoutePlanKind.Terminal => MapTopologyTerminal(resolution, view, route.ReasonCode),
            _ => throw new InvalidOperationException($"Unexpected NavigationRoutePlanKind: {route.Kind}"),
        };
        return new NavigationPlan(resolution, view, outcome);
    }

    private static NavigationPlan PlanWithoutLiveWorld(NavigationDestinationResolution resolution)
    {
        var emptyView = new NavigationWorldView(
            false, null, null, 0, 0, false,
            Array.Empty<NavigationTransitionLeg>(), false, false, false, false);
        return new NavigationPlan(resolution, emptyView, NavigationOutcomeDecider.DecideTerminalBeforeRouting(resolution, emptyView)!);
    }

    private static NavigationOutcome MapTopologyTerminal(
        NavigationDestinationResolution resolution,
        NavigationWorldView view,
        string reasonCode) => reasonCode switch
    {
        "destination_identity_invalid" => new NavigationOutcome(
            ExecutionState.Rejected, "destination_selector_invalid",
            $"destination={resolution.DisplayLabel ?? "destination"};topology=destination_identity_invalid"),
        // A GRAPH THAT DOES NOT HOLD WHERE THE BODY STANDS IS NOT AN UNREAD FACT. `route_source_unloaded` is the planner
        // saying the source it was asked to plan from is not one of its nodes, and `destination_unreachable` is the same
        // answer for a graph that does hold the source and still reaches nowhere: nothing in this map's own topology walks
        // to the destination. Neither is `destination_access_indeterminate` - that word says a fact could not be read, and
        // a caller can only answer it by observing again, which is what `round99` did five times in one day.
        "destination_unreachable" or "route_source_unloaded" => new NavigationOutcome(
            ExecutionState.Blocked, "destination_unreachable", DescribeUnroutedDestination(resolution, view)),
        _ => new NavigationOutcome(
            ExecutionState.Blocked, "destination_access_indeterminate",
            $"destination={resolution.DisplayLabel ?? "destination"};topology={reasonCode}"),
    };

    /// <summary>
    /// `destination_unreachable` said as ONE answer: the map the body stands on, and - when this map's own way out is not
    /// an ordinary warp - the leg that leaves it and the map it lands on, so the destination has a place it IS reachable
    /// from instead of a verdict that leaves the caller to guess.
    ///
    /// <para>
    /// MEASURED `round99` (`plan_441`, `plan_443`): `navigate_to_destination` from `UndergroundMine1` answered twice with
    /// <c>blocked / destination_access_indeterminate</c> and nothing else, and the companion spent the rest of the day on
    /// single steps. The step is spelled <c>&lt;action&gt;@&lt;published target id&gt;</c>, the shape the reachability gate
    /// already publishes for a clear plan, and it names the SAME id `MineEntranceTargets` advertises for
    /// <c>use_mine_ladder</c>, so it can be acted on without a second lookup.
    /// </para>
    /// <para>
    /// It states its own <c>next_step=</c> only when it has a specific one: <see cref="NavigationNextStep.Describe"/> leaves
    /// a sentence that already names a step alone, which is how a site that knows the game's own condition wins over the
    /// generic word, and how a map with no such exit keeps the table's <c>choose_a_reachable_destination</c> instead of a
    /// second spelling of it.
    /// </para>
    /// </summary>
    private static string DescribeUnroutedDestination(
        NavigationDestinationResolution resolution,
        NavigationWorldView view)
    {
        string evidence = $"destination={resolution.DisplayLabel ?? "destination"};topology=unreachable"
            + $";from={view.CurrentSourceLocation ?? "unknown"}";
        if (view.SourceExitStep is not { Length: > 0 } step)
            return evidence;

        return $"{evidence};leg={step};landing={view.SourceExitLanding ?? "unknown"};next_step={step}";
    }

    private static NavigationDestinationResolution Resolve(
        NavigationDestinationSelector selector,
        DerivedDestinationSet set,
        NavigationBindingContext context,
        NavigationReferenceStore references)
    {
        if (selector.Kind == "ref")
        {
            if (!references.TryResolveDestination(selector, context, out NavigationDestinationBinding? binding, out string reasonCode, out string? failureDetail))
                return new NavigationDestinationResolution(null, null, null, MapRefFailure(reasonCode)) { FailureDetail = failureDetail };
            string? label = set.SearchDestinations.FirstOrDefault(
                destination => destination.CanonicalIdentity == binding!.CanonicalDestinationIdentity)?.CanonicalLabel;
            return new NavigationDestinationResolution(null, binding!, label, null);
        }

        // Label selectors resolve through the SAME text normalization the search uses, over every spelling a destination
        // declares. Measured `plan_339`: `{kind:'label', label:'Farmhouse'}` answered `destination_selector_invalid` for the
        // farmhouse the directory itself holds as `FarmHouse`, while a label spelled exactly (`皮埃尔的杂货店`) resolved -
        // one table read with two spellings of "equal", ordinal here and FormKC-lowercase in `DestinationSearch`. The
        // English fallback label was invisible to this path for the same reason: the search matched it, a label selector
        // did not. Nothing is bound that the directory does not declare, and nothing fuzzy is bound at all.
        string normalized = DestinationSearchText.Normalize(selector.Label);
        if (normalized.Length == 0)
            return new NavigationDestinationResolution(null, null, selector.Label, "destination_selector_invalid")
            { FailureDetail = "label=blank" };

        // Label selectors must be provably unique in the current generation.
        NavigationDestination[] matches = set.SearchDestinations
            .Where(destination => DeclaresSpelling(destination, normalized))
            .GroupBy(destination => destination.CanonicalIdentity, StringComparer.Ordinal)
            .Select(group => group.First())
            .ToArray();
        if (matches.Length == 0)
            return new NavigationDestinationResolution(null, null, selector.Label, "destination_selector_invalid")
            { FailureDetail = "matches=0" };
        if (matches.Length != 1)
            return new NavigationDestinationResolution(null, null, selector.Label, "destination_selector_ambiguous")
            { FailureDetail = $"matches={matches.Length}" };
        NavigationDestination match = matches[0];
        return new NavigationDestinationResolution(
            null,
            new NavigationDestinationBinding("stardew", match.CanonicalIdentity, context.SourceGeneration, context.ObservationSequence),
            match.CanonicalLabel,
            null);
    }

    /// <summary>Whether this destination declares this normalized spelling: its label, its English fallback label, or one
    /// of its aliases (which always include the internal identity - see `DerivedDestinationSet.WithIdentityAlias`).</summary>
    private static bool DeclaresSpelling(NavigationDestination destination, string normalized) =>
        string.Equals(DestinationSearchText.Normalize(destination.CanonicalLabel), normalized, StringComparison.Ordinal)
        || string.Equals(DestinationSearchText.Normalize(destination.FallbackLabel), normalized, StringComparison.Ordinal)
        || (destination.ExplicitAliases ?? Array.Empty<string>())
            .Any(alias => string.Equals(DestinationSearchText.Normalize(alias), normalized, StringComparison.Ordinal));

    /// <summary>
    /// The public code a failed reference lookup is published under, and the ONE vocabulary the Host's remedies key on.
    ///
    /// <para>
    /// The store splits a stale destination handle into one code per condition, because a reader has to be able to tell
    /// an outlived handle from a destination set that moved. A RECEIPT cannot carry four codes: `destination_selector_stale`
    /// is what the Host knows and what the caller's next step is keyed on, so every stale cause maps here and the cause
    /// itself travels in <see cref="NavigationDestinationResolution.FailureDetail"/>.
    /// </para>
    /// </summary>
    private static string MapRefFailure(string reason) =>
        reason == "destination_ref_invalid" ? "destination_selector_invalid"
        : reason.StartsWith("destination_ref_", StringComparison.Ordinal) ? "destination_selector_stale"
        : "destination_selector_invalid";
}
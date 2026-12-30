using System;
using System.Globalization;
using GameBuddy.Stardew.Core;
using Microsoft.Xna.Framework;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>
/// THE CLEAR CHAIN A BODY OWES ITS OWN ROUTE: what it may spend, the tile it cuts, and the walk that cut buys.
///
/// <para>
/// BOTH LEGS THE BODY WALKS ARE HERE, because both end the same way. Measured `multiplayer-loop-1908e417`: a walk stopped
/// beside two colliding weeds answering `clear_step_blocked;remaining_clears=2`, and the pass ended there while a scythe sat
/// in her pack and the second weed stood where the first had been. Measured `multiplayer-loop-b7aa8017`: the same refusal
/// four times in one round, every one of them on a TOOL ACTION's approach (`approach=clear_step`, `requested` being the
/// tile the action works on) while every plain walk in that run cut its way through. What was missing both times was that
/// the body keeps the chain it is standing beside instead of handing it back as a decision.
/// </para>
/// <para>
/// The tiles below are therefore resolved from the LIVE world at the moment the body stands beside one - never carried
/// across a walk - and what returns control is a price (<see cref="PathClearancePolicy"/>), an engine word for a tile that
/// moved, or a chain longer than the body may spend.
/// </para>
/// </summary>
internal sealed partial class ExecutionManager
{
    /// <summary>
    /// WHICH LEG OF THE BODY'S OWN ROUTE A CUT BELONGS TO - and therefore what the walk after the cut is for.
    ///
    /// <para>
    /// A `move_to_tile` walk serves the caller's own tile; an approach leg serves an action's reach of ITS tile. Both emit
    /// `clear_step_blocked` at the same place and are ruled on by the same function here, so the only thing the leg decides
    /// is what to resume and what the receipt should call it.
    /// </para>
    /// </summary>
    internal enum PathClearLegKind
    {
        /// <summary>The caller asked for a tile and the chain is on the way to it.</summary>
        Walk,

        /// <summary>An action asked for a tile and the chain is on the way into reach of it.</summary>
        Approach,
    }

    /// <summary>
    /// The chain a request owes, and how much of it it has spent.
    ///
    /// <para>
    /// THERE IS NO CHAIN FIELD HERE, AND THAT IS THE POINT. The tiles are resolved from the live world at the moment the
    /// body stands beside one, because a chain computed before a walk is a claim about a world that no longer exists: the
    /// first tile may have been cut by somebody else, the third may have grown, and the tile the search named second is
    /// reachable only once the first is gone. What crosses the walk is what it owns - which caller request it serves, which
    /// leg it is, how many cuts it has already bought, and what it allowed itself to spend.
    /// </para>
    /// <para>
    /// THE HOP COUNT IS THE RECEIPT'S SUBJECT, not a counter for its own sake: every cut is a separate `cut_weeds`
    /// execution with its own request and its own terminal, and the walk that follows it names where it now stands.
    /// </para>
    /// </summary>
    /// <param name="Walk">The walk this leg serves: its goal is the tile the request was for, and it keeps its identity across hops.</param>
    /// <param name="Kind">Which leg of the body's route this is, so the hop receipt can say which one cut.</param>
    /// <param name="CutsSoFar">How many tiles this request has already cut.</param>
    /// <param name="Budget">How many it may cut at all, from the caller's ceiling or the policy's own.</param>
    /// <param name="CutRequestId">The cut whose swing is in flight, or null when the body is walking.</param>
    /// <param name="Cut">The tile that cut was for, so the hop it buys can name what came out of the world.</param>
    /// <param name="Approach">
    /// The approach an action is waiting on, kept while the body is given to a cut and given back when the walk the cut buys
    /// resumes. The body can only hold one owner, and the swing is not admitted while a slot still claims it.
    /// </param>
    internal sealed record PathClearLeg(
        LocalMoveSpec Walk,
        PathClearLegKind Kind,
        int CutsSoFar,
        int Budget,
        string? CutRequestId = null,
        PathClearStep? Cut = null,
        LocalApproachSpec? Approach = null,
        int ChargedStaminaSpent = 0,
        IReadOnlyList<(int X, int Y)>? ApproachTiles = null);

    private PathClearLeg? pendingPathClear;
    private PathClearanceSettings pathClearanceSettings = PathClearancePolicy.DefaultSettings;

    /// <summary>The active session path-clear policy, including any runtime `clearPathKinds` override.</summary>
    internal PathClearanceSettings PathClearanceSessionSettings => this.pathClearanceSettings;

    /// <summary>
    /// Parses and applies one `clearPathKinds` override to this session. Unknown/unclearable tokens fail closed with
    /// `invalid_args` and leave the active session allowlist unchanged.
    /// </summary>
    internal bool TryApplyPathClearanceAllowedOccupants(string? specification, out string reasonCode, out string? evidence)
    {
        if (!PathClearancePolicy.TryParseAllowedOccupants(specification, out IReadOnlyList<string>? occupants, out string? refusedToken))
        {
            reasonCode = "invalid_args";
            evidence = $"clearPathKinds={specification ?? "null"};refused_occupant={refusedToken ?? "none"};supported={string.Join(",", PathClearancePolicy.SupportedOccupants)}";
            return false;
        }

        this.pathClearanceSettings = this.pathClearanceSettings.WithAllowedOccupants(occupants!);
        reasonCode = "accepted";
        evidence = $"path_clear_allowed={string.Join(",", occupants!)};path_clear_supported={string.Join(",", PathClearancePolicy.SupportedOccupants)}";
        return true;
    }

    private void ResetPathClearanceSettings()
    {
        this.pathClearanceSettings = PathClearancePolicy.DefaultSettings;
        this.pendingPathClear = null;
    }

    private StardewBodyController.PathClearance? ResolvePathClearanceFor(
        Vector2 target,
        int chargedStaminaSpent,
        IReadOnlyList<(int X, int Y)>? approachTiles = null) =>
        this.controller.ResolvePathClearance(
            Game1.player,
            target,
            actionAdvertised: false,
            settings: this.pathClearanceSettings,
            chargedStaminaSpent: chargedStaminaSpent,
            actionAdvertisedFor: this.PathClearActionAdvertised,
            toolAvailableFor: actionId => ResolveDeclaredTool(Game1.player.Items, actionId).RefusalCode is null,
            approachTiles: approachTiles);

    /// <summary>The evidence word for a leg, so the receipt and the refusal spell it the one way.</summary>
    private static string PathClearLegWord(PathClearLegKind kind) => kind == PathClearLegKind.Approach ? "approach" : "walk";

    /// <summary>
    /// Records what this leg may spend on its own route, before the walk to `stand_at` starts, so the arrival that finds
    /// the blocker already knows whose decision it is.
    ///
    /// False means only that this leg has no chain to spend - no budget, or nothing priced between the body and the tile.
    /// The walk itself still runs, and the refusal it eventually gives names the blocker and its price exactly as it always
    /// did.
    /// </summary>
    private bool ArmPathClearance(
        LocalMoveSpec specification,
        PathClearLegKind kind,
        int budget,
        out string? evidence,
        IReadOnlyList<(int X, int Y)>? approachTiles = null)
    {
        evidence = null;
        if (budget <= 0)
            return false;
        if (this.ResolvePathClearanceFor(specification.TargetTile, chargedStaminaSpent: 0, approachTiles) is not { } clearance)
            return false;
        this.pendingPathClear = new PathClearLeg(specification, kind, CutsSoFar: 0, Budget: budget, ApproachTiles: approachTiles);
        evidence = $"path_clear=body;path_clear_leg={PathClearLegWord(kind)};clear_chain_steps={clearance.Chain.Count};clear_chain_permitted={clearance.Chain.Count(step => step.Decision.Permitted)};max_path_clears={budget}"
            + (clearance.Evidence is { Length: > 0 } chain ? $";{chain}" : string.Empty);
        return true;
    }

    private bool CanStartImmediatePathClear(
        LocalMoveSpec specification,
        PathClearLegKind kind,
        int remainingBudget,
        int chargedStaminaSpent,
        IReadOnlyList<(int X, int Y)>? approachTiles,
        out StardewBodyController.PathClearance? clearance)
    {
        clearance = null;
        if (remainingBudget <= 0)
            return false;
        if (this.ResolvePathClearanceFor(specification.TargetTile, chargedStaminaSpent, approachTiles) is not { } resolved)
            return false;
        if (resolved.FirstStep is not { Reachable: true, ApproachTile: { } approachTile })
            return false;
        if ((int)Game1.player.Tile.X != approachTile.X || (int)Game1.player.Tile.Y != approachTile.Y)
            return false;
        PathClearancePolicy.PathClearanceWalk plan = PathClearancePolicy.PlanChain(resolved.Chain, remainingBudget);
        if (plan.Clears.Count == 0)
            return false;
        PathClearStep step = plan.Clears[0];
        Vector2 protectedTarget = kind == PathClearLegKind.Approach
            ? specification.RequestedTile ?? specification.TargetTile
            : specification.TargetTile;
        if (kind == PathClearLegKind.Approach
            && step.X == (int)protectedTarget.X
            && step.Y == (int)protectedTarget.Y)
            return false;
        clearance = resolved;
        return true;
    }

    private bool TryStartImmediatePathClear(
        LocalMoveSpec specification,
        PathClearLegKind kind,
        int budget,
        out LocalExecutionReceipt? receipt)
    {
        receipt = null;
        if (!this.CanStartImmediatePathClear(specification, kind, budget, chargedStaminaSpent: 0, approachTiles: null, out StardewBodyController.PathClearance? clearance))
            return false;
        string initialEvidence = $"route_revision={specification.RouteRevision};requested={FormatTile(specification.TargetTile)};clear_step_approach=true;already_in_reach=true;path_clear=body;path_clear_leg={PathClearLegWord(kind)};clear_chain_steps={clearance!.Chain.Count};clear_chain_permitted={clearance.Chain.Count(step => step.Decision.Permitted)};max_path_clears={budget}"
            + (clearance.Evidence is { Length: > 0 } chain ? $";{chain}" : string.Empty);
        this.slots.Active.Clear();
        this.pendingPathClear = new PathClearLeg(specification, kind, CutsSoFar: 0, Budget: budget);
        this.TryContinuePathClear(specification, ExecutionState.Failed, PathClearancePolicy.RefusalCode, initialEvidence);
        if (!this.receiptsByRequestId.TryGetValue(specification.RequestId, out receipt))
            receipt = this.RememberTerminal(specification.RequestId, specification.ExecutionId, ExecutionState.Accepted, "accepted", $"{initialEvidence};path_clear_immediate=true");
        return true;
    }

    private bool TryStartImmediateToolApproach(
        LocalMoveSpec towardsTarget,
        IReadOnlyList<(int X, int Y)> approachTiles,
        LocalApproachSpec approach,
        bool reaimContinuation,
        out LocalExecutionReceipt? receipt)
    {
        receipt = null;
        if (!this.CanStartImmediatePathClear(towardsTarget, PathClearLegKind.Approach, PathClearancePolicy.MaximumClears, chargedStaminaSpent: 0, approachTiles, out StardewBodyController.PathClearance? clearance)
            || clearance!.GoalTile is not { } clearGoal)
            return false;
        LocalMoveSpec clearingLeg = towardsTarget with
        {
            TargetTile = new Vector2(clearGoal.X, clearGoal.Y),
            AllowAdjacentArrival = false,
            RequestedTile = towardsTarget.TargetTile,
        };
        string initialEvidence = $"location={approach.Location};target={approach.ExpectedTargetId};tile={(int)towardsTarget.TargetTile.X},{(int)towardsTarget.TargetTile.Y};reach=1;approach=clear_step;clear_step_approach=true;already_in_reach=true;path_clear=body;path_clear_leg=approach;clear_chain_steps={clearance.Chain.Count};clear_chain_permitted={clearance.Chain.Count(step => step.Decision.Permitted)};max_path_clears={PathClearancePolicy.MaximumClears}"
            + (clearance.Evidence is { Length: > 0 } chain ? $";{chain}" : string.Empty);
        this.slots.ToolApproach.Clear();
        this.slots.Active.Clear();
        this.pendingPathClear = new PathClearLeg(clearingLeg, PathClearLegKind.Approach, CutsSoFar: 0, Budget: PathClearancePolicy.MaximumClears, Approach: approach, ApproachTiles: approachTiles);
        this.TryContinuePathClear(clearingLeg, ExecutionState.Failed, PathClearancePolicy.RefusalCode, initialEvidence);
        if (!this.receiptsByRequestId.TryGetValue(towardsTarget.RequestId, out receipt) && !reaimContinuation)
            receipt = this.RememberTerminal(towardsTarget.RequestId, towardsTarget.ExecutionId, ExecutionState.Accepted, "accepted", $"{initialEvidence};path_clear_immediate=true");
        if (receipt is null && this.receiptsByRequestId.TryGetValue(towardsTarget.RequestId, out LocalExecutionReceipt? existing))
            receipt = existing;
        return receipt is not null;
    }

    /// <summary>Whether this session can dispatch the clearing action a resolved step names.</summary>
    private bool PathClearActionAdvertised(string actionId) =>
        this.capabilityPublicationProvider().CapabilitySet.AllowsExecutionAction(actionId);

    /// <summary>
    /// The refusal a continuation reports when the thing it was continuing from is no longer the thing the search priced.
    ///
    /// <para>
    /// A tile whose occupant CHANGED keeps the engine's own word, because that is the one answer the caller has to act on
    /// differently: re-observe a tile that moved under the walk. Every other refusal is the walk's own
    /// (<see cref="PathClearancePolicy.RefusalCode"/>), with the action's word carried in the evidence beside it - so a
    /// missing tool reads as a missing tool rather than as a route that closed. What a continuation may never do is skip the
    /// tile and cut the next one: a chain whose head is not what the search saw is a chain nobody measured.
    /// </para>
    /// </summary>
    internal static string PathClearRefusalCode(string cutReasonCode) =>
        cutReasonCode.EndsWith("_target_changed", StringComparison.Ordinal)
            ? cutReasonCode
            : PathClearancePolicy.RefusalCode;

    /// <summary>
    /// The arrival that found its blocker still standing: the body cuts THIS tile, waits for the swing, and walks on.
    ///
    /// <para>
    /// THE CUT IS A REAL EXECUTION, not an edit. <see cref="RequestLocalCutWeeds"/> mints its own request, its own
    /// execution id and its own terminal, and the tile is only "cleared" because that receipt says `succeeded` after the
    /// engine's own swing removed it - so the count of cut tiles and the count of `cut_weeds` receipts are one number
    /// rather than two that could drift.
    /// </para>
    /// <para>
    /// THE TILE IS THE FRESH SEARCH'S HEAD. The search is re-asked here, over the world the body is standing in, and only
    /// its FIRST tile is cut: that head is the engine's own dependency edge (the tile a tile it can reach right now opens),
    /// where a position in a chain computed before the walk would be an index into a world that has since moved. The
    /// permission is re-decided at the same moment, tile by tile, so the stamina a swing costs is the charge the engine
    /// would take NOW rather than the one it would have taken before the walk.
    /// </para>
    /// <para>
    /// A SWING IS NOT INSTANT. `RequestLocalCutWeeds` lights an animated use, so the walk keeps the request and publishes no
    /// receipt until the swing's own terminal lands (<see cref="ContinuePathClearAfterCut"/>): the caller asked for a tile,
    /// and between the arrival and the cut's outcome the honest state of that request is still `accepted`.
    /// </para>
    /// </summary>
    private bool TryContinuePathClear(LocalMoveSpec specification, ExecutionState state, string reasonCode, string? evidence)
    {
        if (this.pendingPathClear is not { } leg)
            return false;
        if (leg.Walk.ExecutionId != specification.ExecutionId)
            return false;
        if (state != ExecutionState.Failed || !string.Equals(reasonCode, PathClearancePolicy.RefusalCode, StringComparison.Ordinal))
        {
            this.pendingPathClear = null;
            return false;
        }
        if (leg.CutRequestId is not null)
            return false;
        if (leg.CutsSoFar >= leg.Budget)
        {
            // THE THIRD ESCAPE HATCH: the chain is longer than this body may spend without asking, and the refusal says
            // which fact stopped it rather than reading like a blocker the body could not handle.
            this.AbandonPathClearLeg(leg);
            this.RememberTerminal(
                leg.Walk.RequestId,
                leg.Walk.ExecutionId,
                ExecutionState.Failed,
                reasonCode,
                $"{evidence};path_clear_leg={PathClearLegWord(leg.Kind)};path_clear_budget_reached=true;path_clear_cuts={leg.CutsSoFar};path_clear_budget={leg.Budget}");
            return true;
        }

        if (this.ResolvePathClearanceFor(leg.Walk.TargetTile, leg.ChargedStaminaSpent, leg.ApproachTiles) is not { } clearance)
        {
            // No search at all means nothing priced this route, so the walk's own refusal is the whole answer.
            this.pendingPathClear = null;
            return false;
        }

        PathClearancePolicy.PathClearanceWalk plan = PathClearancePolicy.PlanChain(clearance.Chain, leg.Budget - leg.CutsSoFar);
        if (plan.Clears.Count == 0)
        {
            // A PRICE. The head tile is one this body may not clear - an occupant outside the allowlist, a destructive
            // swing without explicit opt-in, stamina above the cap or below the floor, a multi-hit blocker, a missing
            // tool or a withdrawn capability. The refusal names the clearer and tool so the caller knows what to supply.
            if (plan.StoppedAt is not { } stopped)
            {
                this.pendingPathClear = null;
                return false;
            }
            this.AbandonPathClearLeg(leg);
            string refusedEvidence = (evidence ?? string.Empty)
                + (string.IsNullOrEmpty(evidence) ? string.Empty : ";")
                + PathClearancePolicy.DescribeRefusal(stopped)
                + $";blocker={stopped.Describe()};path_clear_leg={PathClearLegWord(leg.Kind)};path_clear_cuts={leg.CutsSoFar.ToString(CultureInfo.InvariantCulture)};path_clear_budget={leg.Budget.ToString(CultureInfo.InvariantCulture)};charged_stamina_spent={leg.ChargedStaminaSpent.ToString(CultureInfo.InvariantCulture)}";
            string? refusedHint = leg.Kind == PathClearLegKind.Walk ? ClearingEvidence.DescribeRouteHint(refusedEvidence) : null;
            this.RememberTerminal(leg.Walk.RequestId, leg.Walk.ExecutionId, ExecutionState.Failed, reasonCode, refusedEvidence, hint: refusedHint);
            return true;
        }

        PathClearStep step = plan.Clears[0];
        Vector2 protectedTarget = leg.Kind == PathClearLegKind.Approach
            ? leg.Walk.RequestedTile ?? leg.Walk.TargetTile
            : leg.Walk.TargetTile;
        if (leg.Kind == PathClearLegKind.Approach
            && step.X == (int)protectedTarget.X
            && step.Y == (int)protectedTarget.Y)
        {
            // THE TILE THE ACTION WORKS ON IS THE ACTION'S OWN. An approach leg whose chain head is the very tile the
            // action was asked to work on would have the path clear DO the action: the swing would take the target out and
            // the action would then have nothing to execute. The arrival's refusal - which names the tile, its price and
            // the action that pays it - is the whole answer, and the action's own execution is what clears it.
            this.pendingPathClear = null;
            return false;
        }

        if (leg.Kind == PathClearLegKind.Approach && this.activeToolApproach is { } waiting && waiting.ExecutionId == leg.Walk.ExecutionId)
            leg = this.ParkPathClearApproach(leg, waiting);

        int hop = leg.CutsSoFar + 1;
        string cutRequestId = $"{leg.Walk.RequestId}~pathclear{hop.ToString(CultureInfo.InvariantCulture)}";
        LocalExecutionReceipt? cut = step.Decision.ClearerAction switch
        {
            "cut_weeds" => this.RequestLocalCutWeeds(cutRequestId, Game1.player.CurrentToolIndex, step.X, step.Y, string.Empty, specification.DeadlineMs),
            "break_rock" => this.RequestLocalBreakRockSource(cutRequestId, Game1.player.CurrentToolIndex, step.X, step.Y, string.Empty, specification.DeadlineMs),
            "clear_twig" => this.RequestLocalClearTwig(cutRequestId, step.X, step.Y, string.Empty, specification.DeadlineMs),
            "cut_grass" => this.RequestLocalCutGrass(cutRequestId, Game1.player.CurrentToolIndex, step.X, step.Y, string.Empty, specification.DeadlineMs),
            _ => null,
        };
        if (cut is null)
        {
            this.AbandonPathClearLeg(leg);
            this.RememberTerminal(
                leg.Walk.RequestId,
                leg.Walk.ExecutionId,
                ExecutionState.Failed,
                reasonCode,
                $"{(string.IsNullOrEmpty(evidence) ? string.Empty : evidence + ";")}path_clear_refusal=unsupported_clearer_action;clearer={step.Decision.ClearerAction ?? "none"};blocker={step.Describe()};path_clear_leg={PathClearLegWord(leg.Kind)}");
            return true;
        }
        if (cut.State == ExecutionState.Accepted)
        {
            this.pendingPathClear = leg with
            {
                CutsSoFar = hop,
                CutRequestId = cutRequestId,
                Cut = step,
                ChargedStaminaSpent = leg.ChargedStaminaSpent + step.Decision.StaminaCharge,
            };
            return true;
        }
        if (cut.State == ExecutionState.Succeeded)
        {
            // The tile's own outcome already held or landed synchronously - so the route is that much more open and
            // the walk continues on this tick.
            this.ResumePathClearWalk(
                leg with { CutsSoFar = hop, ChargedStaminaSpent = leg.ChargedStaminaSpent + step.Decision.StaminaCharge },
                step,
                cutRequestId,
                evidence);
            return true;
        }

        this.AbandonPathClearLeg(leg);
        this.RememberTerminal(
            leg.Walk.RequestId,
            leg.Walk.ExecutionId,
            ExecutionState.Failed,
            PathClearRefusalCode(cut.ReasonCode),
            $"path_clear_cut={cut.State.ToWireValue()}:{cut.ReasonCode};path_clear_leg={PathClearLegWord(leg.Kind)};blocker={step.Describe()};clearer={step.Decision.ClearerAction};cut_request={cutRequestId};hop={hop.ToString(CultureInfo.InvariantCulture)};{cut.Evidence};route={evidence}");
        return true;
    }

    /// <summary>
    /// The tick a swing this leg bought has landed: the request answers then, and only then.
    ///
    /// Reads the CUT's own terminal rather than anything the walk remembers, because that terminal is the one fact that says
    /// what the swing did - `succeeded` is a tile the engine removed, and every other state is a tile that is still there,
    /// reported in the cut's own words.
    /// </summary>
    private void ContinuePathClearAfterCut()
    {
        if (this.pendingPathClear is not { CutRequestId: { } cutRequestId } leg)
            return;
        if (!this.receiptsByRequestId.TryGetValue(cutRequestId, out LocalExecutionReceipt? cut) || cut.State == ExecutionState.Accepted)
            return;

        this.pendingPathClear = leg with { CutRequestId = null };
        if (cut.State != ExecutionState.Succeeded)
        {
            this.AbandonPathClearLeg(leg);
            this.RememberTerminal(
                leg.Walk.RequestId,
                leg.Walk.ExecutionId,
                ExecutionState.Failed,
                PathClearRefusalCode(cut.ReasonCode),
                $"path_clear_cut={cut.State.ToWireValue()}:{cut.ReasonCode};path_clear_leg={PathClearLegWord(leg.Kind)};cut_request={cutRequestId};path_clear_cuts={leg.CutsSoFar.ToString(CultureInfo.InvariantCulture)};{cut.Evidence}");
            return;
        }

        this.ResumePathClearWalk(leg, leg.Cut, cutRequestId, null);
    }

    /// <summary>
    /// Gives back what a leg that will not continue holds: the chain, the body slot the hop took, and the approach an
    /// action was waiting on.
    ///
    /// <para>
    /// The approach is released only when it is THIS execution's: a plain walk's own hop releases the walk, and whatever
    /// action happens to hold the body beside it is not this leg's to give back. A slot left assigned after its request
    /// settled is a body nobody can ask for.
    /// </para>
    /// </summary>
    private void AbandonPathClearLeg(PathClearLeg leg)
    {
        this.pendingPathClear = null;
        this.slots.Active.Clear();
        if (this.activeToolApproach is { } approach && approach.ExecutionId == leg.Walk.ExecutionId)
            this.slots.ToolApproach.Clear();
    }

    /// <summary>
    /// Gives the body to the swing: the action's approach still owns it, and a cut minted under that ownership is refused
    /// `body_owned_by_approach`. The approach therefore travels ON THE LEG rather than staying in the slot, and the walk the
    /// cut buys puts it back (<see cref="ResumePathClearWalk"/>).
    ///
    /// <para>
    /// This is the same release the walk leg has already had: `RecordControllerTransition` clears the move slot before the
    /// chain is consulted, so a hop is minted against a body nobody holds. One body, one owner - the swing's.
    /// </para>
    /// </summary>
    private PathClearLeg ParkPathClearApproach(PathClearLeg leg, LocalApproachSpec waiting)
    {
        this.slots.ToolApproach.Clear();
        return leg with { Approach = waiting };
    }
    /// <summary>
    /// The walk the cut buys: the request's own leg, restarted from the tile the body now stands on.
    ///
    /// <para>
    /// THE IDENTITY IS THE CALLER'S, because the caller is waiting on it. A hop is internal bookkeeping (which cut was for
    /// which tile, how many are left), so it names itself in the evidence rather than in a request id: a walk that reported
    /// its later legs under `~hopN` would leave its own caller holding an `accepted` receipt for ever, with the refusal that
    /// actually stopped it recorded where the caller never asked about.
    /// </para>
    /// <para>
    /// The same two-step start the request's own walk took - a plain walk, and the walk to the next blocker's `stand_at`
    /// when the engine still has no route - because after a cut the route may be open or may hold another tile, and both are
    /// this request's business. A resume that finds neither is reported in the engine's own words rather than as a chain
    /// that quietly ended.
    /// </para>
    /// </summary>
    private void ResumePathClearWalk(PathClearLeg leg, PathClearStep? step, string cutRequestId, string? arrivalEvidence)
    {
        LocalMoveSpec resumed = leg.Walk with { RouteRevision = this.revision + 1 };
        if (leg.Approach is { } approach)
            this.slots.ToolApproach.Assign(approach);
        this.slots.Active.Assign(resumed);
        if (this.controller.TryStart(resumed, Game1.player, this.tick, out string reasonCode, out string? reasonEvidence, out string? hint))
        {
            this.pendingPathClear = leg with { CutRequestId = null };
            this.PublishPathClearHop(leg, step, cutRequestId, $"resumed=true;route_revision={resumed.RouteRevision}", arrivalEvidence);
            return;
        }

        if (reasonCode == StardewBodyController.NoNativePathReasonCode
            && this.controller.TryStartClearApproach(resumed, Game1.player, this.tick, leg.ApproachTiles, out string? clearEvidence, out _)
            && clearEvidence is not null)
        {
            this.pendingPathClear = leg with { CutRequestId = null };
            this.PublishPathClearHop(leg, step, cutRequestId, $"resumed=true;clear_step_approach=true;{clearEvidence}", arrivalEvidence);
            return;
        }

        if (reasonCode == StardewBodyController.NoNativePathReasonCode
            && this.CanStartImmediatePathClear(resumed, leg.Kind, leg.Budget - leg.CutsSoFar, leg.ChargedStaminaSpent, leg.ApproachTiles, out _))
        {
            this.slots.Active.Clear();
            LocalApproachSpec? parkedApproach = leg.Approach;
            if (leg.Kind == PathClearLegKind.Approach && this.activeToolApproach is { } waiting && waiting.ExecutionId == resumed.ExecutionId)
            {
                this.slots.ToolApproach.Clear();
                parkedApproach = waiting;
            }
            this.pendingPathClear = leg with { Walk = resumed, CutRequestId = null, Approach = parkedApproach };
            if (this.TryContinuePathClear(resumed, ExecutionState.Failed, PathClearancePolicy.RefusalCode, $"{(step is null ? string.Empty : $"cut={step.Describe()};")}cut_request={cutRequestId};resumed=immediate_clear"))
                return;
        }

        this.AbandonPathClearLeg(leg);
        this.RememberTerminal(
            leg.Walk.RequestId,
            leg.Walk.ExecutionId,
            ExecutionState.Failed,
            reasonCode,
            $"{(step is null ? string.Empty : $"cut={step.Describe()};")}cut_request={cutRequestId};path_clear_leg={PathClearLegWord(leg.Kind)};resumed=false;{reasonEvidence ?? "none"}"
                + (hint is { Length: > 0 } kept ? $";hint={kept}" : string.Empty));
    }

    /// <summary>
    /// One hop's receipt: the tile that came out, the execution that took it out, the leg that bought it, and the walk this
    /// request takes next.
    /// </summary>
    private void PublishPathClearHop(PathClearLeg leg, PathClearStep? step, string cutRequestId, string resumed, string? arrivalEvidence)
    {
        this.RememberTerminal(
            leg.Walk.RequestId,
            leg.Walk.ExecutionId,
            ExecutionState.Accepted,
            "path_clear_cut",
            (step is null ? string.Empty : $"cut={step.Describe()};")
                + $"cut_request={cutRequestId};hop={leg.CutsSoFar.ToString(CultureInfo.InvariantCulture)};"
                + $"path_clear_leg={PathClearLegWord(leg.Kind)};"
                + $"path_clear_cuts={leg.CutsSoFar.ToString(CultureInfo.InvariantCulture)};path_clear_budget={leg.Budget.ToString(CultureInfo.InvariantCulture)};{resumed}"
                + (arrivalEvidence is { Length: > 0 } route ? $";route={route}" : string.Empty));
    }
}

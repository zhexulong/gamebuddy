using System;
using System.Collections.Generic;
using System.Globalization;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Abstractions;
using GameBuddy.Stardew.Core.Diagnostics;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Menus;

// The two pieces of admission vocabulary the manager still owns, aliased rather than re-spelled: its 94 call sites
// spell the actionability profile unqualified, eight suites spell it `ExecutionManager.AdmissionActionabilityProfile`,
// and the `CanMove` read inside the disposition projection is pinned to that file by
// `tools/audit-stardew-state-coverage.mjs`, so both stay declared there.
using AdmissionProfile = GameBuddy.Stardew.ExecutionManager.AdmissionActionabilityProfile;
using LocalDispositionKind = GameBuddy.Stardew.ExecutionManager.LocalDispositionKind;

namespace GameBuddy.Stardew;

/// <summary>
/// The three things an admission ruling can be, as three types rather than as a nullable receipt plus a look at the
/// reason code.
///
/// <para>
/// A REFUSAL ends the request and answers it with a <see cref="ExecutionState.Rejected"/> receipt; a HOLD keeps the
/// request parked so the tick pump can dispatch it the moment the body frees, and answers with the
/// <see cref="ExecutionManager.HeldRequestMarker"/> receipt the bridge reads as "the Mod is holding this". Those two
/// used to be one return type distinguished at the call site by reading a string, so a caller that skipped the read
/// answered a parked request as if it had been refused. Here the case is the type: a caller that needs the receipt
/// reads <see cref="Withholding"/>, and a caller that needs to know WHICH it is pattern-matches, which it cannot
/// forget to do because <see cref="Admitted"/> carries no receipt at all.
/// </para>
/// </summary>
internal abstract class AdmissionOutcome
{
    private AdmissionOutcome()
    {
    }

    /// <summary>
    /// The receipt that answers the dispatch INSTEAD of performing the action, or <see langword="null"/> when the
    /// request was admitted and the caller must do its work.
    /// </summary>
    internal abstract LocalExecutionReceipt? Withholding { get; }

    /// <summary>Admitted: the caller performs the action; nothing answers on its behalf.</summary>
    internal sealed class Admitted : AdmissionOutcome
    {
        internal override LocalExecutionReceipt? Withholding => null;
    }

    /// <summary>Refused: the request ends here, with the receipt the Host reads as its answer.</summary>
    internal sealed class Refused : AdmissionOutcome
    {
        internal Refused(LocalExecutionReceipt receipt) => this.Receipt = receipt;

        internal LocalExecutionReceipt Receipt { get; }

        internal override LocalExecutionReceipt? Withholding => this.Receipt;
    }

    /// <summary>
    /// Held: the body is held by something that clears on its own, so the request is parked and dispatched when it
    /// frees - inside the retry window for a lock the engine releases, or until the deadline the request itself
    /// declared for a condition that ends when the world says so (<see cref="BodyHoldWait"/>). <see cref="Marker"/> is
    /// the acceptance the bridge reads as "still waiting".
    /// </summary>
    internal sealed class Held : AdmissionOutcome
    {
        internal Held(LocalExecutionReceipt marker) => this.Marker = marker;

        internal LocalExecutionReceipt Marker { get; }

        internal override LocalExecutionReceipt? Withholding => this.Marker;
    }
}

/// <summary>
/// What a dispatch request's envelope already is, as two types rather than as a nullable receipt beside a string: a
/// request this Mod already ANSWERED is answered again with the receipt it already has, and every other request is
/// OPEN - its body runs under the execution identity the resolver handed back with it.
///
/// <para>
/// The choice is the type because the two answers are not interchangeable: reading an answered request as "run this"
/// would start a second body for a request that already has one, and reading an open one as "already answered" would
/// drop the request. The execution identity travels on the resolver's <c>out</c> parameter instead of on
/// <see cref="Opened"/>, because it is the body's INPUT and every action reads it a dozen times: a payload here would be
/// one fact spelled twice, and every one of those reads would be a cast.
/// </para>
/// </summary>
internal abstract class DispatchEnvelope
{
    private DispatchEnvelope()
    {
    }

    /// <summary>Already answered: this receipt answers the request instead of any body running.</summary>
    internal sealed class Answered : DispatchEnvelope
    {
        internal Answered(LocalExecutionReceipt receipt) => this.Receipt = receipt;

        internal LocalExecutionReceipt Receipt { get; }
    }

    /// <summary>Nothing answers it: its body runs under the execution identity that came back with this envelope.</summary>
    internal sealed class Opened : DispatchEnvelope
    {
    }
}

/// <summary>
/// What an admission ruling asks of the type that owns the terminal commit, the world revision and the accepted
/// night's slot. None of it can happen inside the admission, and none of it is a second authority:
/// <see cref="RememberTerminal"/> is the one terminal seam, <see cref="NoteUndeliveredHeldRequest"/> is the one report a
/// wait makes when nothing was left to take it, and <see cref="SupersedeNightThatHasNotBegun"/> moves the shared
/// revision counter.
/// </summary>
internal interface IAdmissionCommit
{
    /// <summary>The revision a parked request's acceptance is minted with.</summary>
    long CurrentRevision { get; }

    LocalExecutionReceipt RememberTerminal(string requestId, string executionId, ExecutionState state, string reasonCode, string? evidence);

    /// <summary>
    /// A wait ended with no bridge left to take either its dispatch or its refusal: nothing to answer, nothing to
    /// publish, and no receipt to mint. Reported rather than swallowed so the park's drain is a line in the log instead
    /// of an absence.
    /// </summary>
    void NoteUndeliveredHeldRequest(string requestId, HeldRequest held, string because);

    void SupersedeNightThatHasNotBegun(string incomingExecutionId);
}

/// <summary>
/// The end of a wait that never became a dispatch: the hold code the wait names and the hold's own evidence.
///
/// <para>
/// IT IS NOT A RECEIPT, AND THAT IS THE WHOLE POINT. A parked request has not started, so it has no execution state to
/// publish - the park's own marker is deliberately never stored or published ("the Host never sees a transition for an
/// action that has not started"). So the end of the wait is answered on the bridge's refusal channel
/// (<c>bridge_rejected:&lt;code&gt;</c>), the same answer every other pre-dispatch refusal gives, and the request's
/// identity stays unspent: whatever it does later - this same request re-dispatched, or the pump catching the body as
/// it frees - mints the execution's FIRST receipt, which is legal, instead of rewriting one the wait had claimed.
/// </para>
/// <para>
/// MEASURED, TWICE, AS A SESSION DEATH. `round66` (`cut_weeds`, execution <c>6a9da5e0…-exec-r1c3</c>): a park expired
/// into <c>rejected/waiting_for_body:body_owned_by_movement</c> at revision 840, the walk underneath it settled
/// <c>succeeded</c> under the SAME executionId, and the Host's receipt-order audit ended the run with
/// <c>execution_receipt_replay_rejected:terminal_state_rewritten</c>. `round73` repeated it at 252 s with the same pair,
/// 1.4 s apart. The Host was right both times: one execution has one outcome, and a wait is not an outcome.
/// </para>
/// </summary>
internal sealed record HeldRequestRefusal(string ReasonCode, string Evidence);

/// <summary>
/// Answers one request the admission parked while the actor was Transiently held. <paramref name="refusal"/> is null
/// when the body is free and the request must be dispatched now through the normal path, and names the hold when the
/// bounded wait passed without the body freeing. Registered by the bridge, which owns the request as received and
/// produces its response; the admission owns only the wait.
/// </summary>
internal delegate void HeldRequestResolver(string requestId, HeldRequestRefusal? refusal);

/// <summary>
/// One parked request: the action identity the request was dispatched with, the execution the admission minted for
/// it, the hold it was parked for, when the bounded wait started, and the instant that wait must end.
///
/// <para>
/// <see cref="WaitUntilUnixMs"/> is the wait's OWN bound rather than one window for every park: the retry window for a
/// lock the engine releases, the request's own deadline for a condition that ends when the world says so
/// (<see cref="BodyHoldWait"/>). It is stored, not recomputed, because the two clocks that could disagree - the park's
/// arrival and the pump's later tick - must not be able to move a deadline the caller declared.
/// </para>
/// </summary>
internal sealed record HeldRequest(
    string ActionId,
    string ExecutionId,
    string HoldCode,
    string HoldEvidence,
    long ParkedAtUnixMs,
    long WaitUntilUnixMs);

/// <summary>
/// The one admission authority: the mechanical order an executing action shares (identity → actionability → deadline
/// → body exclusivity), the actor it is bound to, and the bounded wait a request is parked in when the body is held by
/// something that clears on its own.
///
/// <para>
/// It reads the body through <see cref="ActiveBodySlots"/> (the one declaration of who owns the actor), the receipts
/// through <see cref="ExecutionReceiptStore"/> (their only writer), the durable admission journal through
/// <see cref="FarmhandExecutionJournal"/>, and commits its rulings through <see cref="IAdmissionCommit"/>.
/// </para>
/// </summary>
internal sealed class ExecutionAdmission
{
    private readonly ActiveBodySlots slots;
    private readonly StardewBodyController controller;
    private readonly ExecutionReceiptStore store;
    private readonly IAdmissionCommit commit;
    private readonly FarmhandExecutionJournal? executionJournal;
    private readonly BridgeScope? executionScope;

    /// <summary>
    /// The durable admission tuple each request's journal write produced, kept for the rest of the request's life: a
    /// receipt transition is persisted with the action identity and canonical request it was admitted under, and a
    /// request whose admission is journalled is never parked, because its tuple is recorded WITHOUT a receipt and a
    /// later dispatch of it would read as a lost-receipt recovery rather than a first dispatch.
    /// </summary>
    private readonly Dictionary<string, FarmhandExecutionAdmission> durableAdmissionsByRequestId = new(StringComparer.Ordinal);

    // Requests whose admission found the body held by something that clears on its own, parked so it can free inside
    // the Mod instead of being refused back to the Agent for a model round-trip. The bound is the HOLD's own:
    // WorldModel.TransientRetryWindowMs for an engine lock, the request's declared deadline for a world condition
    // (BodyHoldWait). Keyed by requestId, holding the request as the admission saw it.
    private readonly Dictionary<string, HeldRequest> heldRequestsByRequestId = new(StringComparer.Ordinal);

    private HeldRequestResolver? heldRequestResolver;
    private Func<Farmer?>? testActorResolver;

    internal ExecutionAdmission(
        ActiveBodySlots slots,
        StardewBodyController controller,
        ExecutionReceiptStore store,
        IAdmissionCommit commit,
        FarmhandExecutionJournal? executionJournal,
        BridgeScope? executionScope)
    {
        this.slots = slots;
        this.controller = controller;
        this.store = store;
        this.commit = commit;
        this.executionJournal = executionJournal;
        this.executionScope = executionScope;
    }

    internal void SetTestActorResolver(Func<Farmer?>? resolver) => this.testActorResolver = resolver;

    internal void SetHeldRequestResolver(HeldRequestResolver? resolver) => this.heldRequestResolver = resolver;

    /// <summary>
    /// Whether the named execution still holds work, asked of the stored receipt record:
    /// <see cref="ExecutionReceiptStore.Remember"/> is its only writer, so "the latest receipt is not terminal" is the
    /// one place that knows an execution ended. An execution that never reported - or that has already settled -
    /// answers false, which keeps its lease from suppressing a world interruption.
    /// </summary>
    internal bool IsExecutionActive(string executionId)
    {
        foreach (LocalExecutionReceipt receipt in this.store.ByRequestId.Values)
        {
            if (string.Equals(receipt.ExecutionId, executionId, StringComparison.Ordinal))
                return !receipt.State.IsTerminal();
        }
        return false;
    }

    /// <summary>
    /// The durable admission a request was journalled under, for the receipt transition that carries its action
    /// identity. Absent for every request that was never bound to the journal.
    /// </summary>
    internal bool TryGetDurableAdmission(string requestId, out FarmhandExecutionAdmission admission) =>
        this.durableAdmissionsByRequestId.TryGetValue(requestId, out admission!);

    internal bool TryAdmitNavigation(BridgeExecutionRequest request, string executionId, out string reasonCode)
    {
        if (this.store.HasDurabilityFailure(request.RequestId))
        {
            reasonCode = "execution_durability_quarantined";
            return false;
        }
        reasonCode = "accepted";
        if (this.executionJournal is null || this.executionScope is null || request.Args.Destination is null)
        {
            reasonCode = "execution_durability_unavailable";
            return false;
        }

        if (!this.store.TryBindDispatch(request.RequestId, request.Action, executionId, out reasonCode)
            && reasonCode != "execution_identity_already_bound")
        {
            return false;
        }

        BridgeNavigationDestinationSelector destination = request.Args.Destination;
        FarmhandExecutionAdmission admission = new(
            this.executionScope,
            request.RequestId,
            request.IdempotencyKey,
            request.Action,
            FarmhandCanonicalRequest.NavigationDestination(request.Action, destination.Kind, destination.Label, destination.Ref),
            request.ExpectedRevision,
            request.DeadlineMs,
            executionId);
        FarmhandExecutionJournalResult<FarmhandExecutionJournalRecord> result = this.executionJournal.TryRecordAdmission(admission);
        if (!result.IsSuccess)
        {
            this.store.MarkDurabilityFailure(request.RequestId, result.Code);
            reasonCode = ExecutionReceiptStore.DurabilityFailureReason(result.Code);
            return false;
        }

        this.durableAdmissionsByRequestId[request.RequestId] = admission;
        reasonCode = "accepted";
        return true;
    }

    internal bool TryAdmitCandidate(BridgeExecutionRequest request, string executionId, out string reasonCode)
    {
        if (this.store.HasDurabilityFailure(request.RequestId))
        {
            reasonCode = "execution_durability_quarantined";
            return false;
        }
        reasonCode = "accepted";
        if (this.executionJournal is null || this.executionScope is null)
        {
            reasonCode = "execution_durability_unavailable";
            return false;
        }

        FarmhandCanonicalRequest canonicalRequest;
        if (!FarmhandCanonicalRequest.TryCreate(request, out canonicalRequest))
        {
            reasonCode = "invalid_execution_request";
            return false;
        }

        if (!this.store.TryBindDispatch(request.RequestId, request.Action, executionId, out reasonCode)
            && reasonCode != "execution_identity_already_bound")
        {
            return false;
        }

        FarmhandExecutionAdmission admission = new(
            this.executionScope,
            request.RequestId,
            request.IdempotencyKey,
            request.Action,
            canonicalRequest,
            request.ExpectedRevision,
            request.DeadlineMs,
            executionId);
        FarmhandExecutionJournalResult<FarmhandExecutionJournalRecord> result = this.executionJournal.TryRecordAdmission(admission);
        if (!result.IsSuccess)
        {
            this.store.MarkDurabilityFailure(request.RequestId, result.Code);
            reasonCode = ExecutionReceiptStore.DurabilityFailureReason(result.Code);
            return false;
        }

        this.durableAdmissionsByRequestId[request.RequestId] = admission;
        reasonCode = "accepted";
        return true;
    }

    internal bool TryGetBoundActor(out Farmer? actor, out string reasonCode)
    {
        if (this.testActorResolver is not null)
        {
            actor = this.testActorResolver();
            if (actor is null)
            {
                reasonCode = "world_not_ready";
                return false;
            }
            if (this.executionScope is not null
                && !string.Equals(this.executionScope.PlayerId, actor.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture), StringComparison.Ordinal))
            {
                actor = null;
                reasonCode = "execution_scope_mismatch";
                return false;
            }
            reasonCode = "accepted";
            return true;
        }

        if (!Context.IsWorldReady || Game1.player is null || Game1.player.currentLocation is null)
        {
            actor = null;
            reasonCode = "world_not_ready";
            return false;
        }

        actor = Game1.player;
        if (this.executionScope is not null
            && !string.Equals(this.executionScope.PlayerId, actor.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture), StringComparison.Ordinal))
        {
            actor = null;
            reasonCode = "execution_scope_mismatch";
            return false;
        }

        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// The owner of the body right now, or <see langword="null"/> when nothing of this actor's own is in flight.
    ///
    /// <para>
    /// Null is the fact a WAIT needs: the parked-wait pump re-reads this every tick, so "the body is free again" and
    /// "who was in the way" are one answer from one describer rather than a second predicate that could disagree with
    /// the refusal that parked the request. <see cref="Describe"/> keeps the non-null shape the refusal vocabulary and
    /// the snapshot's occupant projection read.
    /// </para>
    /// </summary>
    internal BodyOwner? Peek() => this.slots.PeekOwner();

    /// <summary>
    /// The SINGLE describer of who owns the body. Every body-exclusivity refusal (the shared admission path and
    /// each action's own guard) mints its receipt through <see cref="RejectBodyOwned"/>, and the snapshot's
    /// occupant projection reads the same result, so no site can carry its own judgement of who is in the way.
    /// </summary>
    internal BodyOwner Describe() =>
        this.Peek() ?? new BodyOwner(ExecutionManager.BodyOwned, "owner_execution_id=unknown;owner_action=unknown;interruptible=false;phase=unknown;cancel_safe=false", false, "unknown", false);

    /// <summary>
    /// Opens the envelope every dispatch request arrives with, before its handler does any work: a request this Mod
    /// already answered is ANSWERED again with the receipt it has, and every other request is OPEN, with
    /// <paramref name="executionId"/> set to the identity its body runs under.
    ///
    /// <para>
    /// This is the hop BETWEEN the two owners that already exist - <see cref="ExecutionReceiptStore"/> holds the receipts,
    /// the bindings and <see cref="ExecutionReceiptStore.NewExecutionId"/>, and <see cref="Admit"/> rules on a request
    /// whose identity is already resolved - so hand-written it was nine copies of one `if` plus one ternary, each of them
    /// restating the same `is IDispatchExecutionLedger` test for "did the caller bring a dispatch lineage". The ledger is
    /// the ARGUMENT and the store is this Mod's own: a caller may dispatch through a ledger of its own, while the identity
    /// a body runs under is minted once, here.
    /// </para>
    ///
    /// <para>
    /// It is not the same hop as the manager's revision-advancing <c>BeginLocalExecution</c>, which mints an identity no
    /// dispatch lineage bound and advances the revision before the body's own checks run: that one serves the action
    /// families that answer a bare request, while this one hands back the id a dispatch already owns and leaves the
    /// revision to the body.
    /// </para>
    /// </summary>
    internal DispatchEnvelope OpenDispatchEnvelope(
        BridgeExecutionRequest request,
        IExecutionLedger ledger,
        out string executionId)
    {
        if (ledger.TryGetExistingReceipt(request.RequestId, out LocalExecutionReceipt existing))
        {
            executionId = existing.ExecutionId;
            return new DispatchEnvelope.Answered(existing);
        }

        executionId = ledger is IDispatchExecutionLedger dispatchLedger
            && dispatchLedger.TryGetBoundExecutionId(request.RequestId, out string boundExecutionId)
            ? boundExecutionId
            : this.store.NewExecutionId(request.RequestId);
        return new DispatchEnvelope.Opened();
    }

    /// <summary>
    /// The mechanical admission every executing action shares, in the single order invariant 1 fixes: identity →
    /// actionability → deadline → body exclusivity. Geometry, target identity and postconditions are deliberately
    /// absent — they belong to the action body.
    ///
    /// Actionability is disposition-driven (WIA §4.2): the non-Modal profiles require the body to be Idle; the Modal
    /// profile (modal-handling family) requires the modal to actually be present — the open modal is its working
    /// precondition — and is exempt from the body-lease check, while deadline and identity/scope/revision checks stay
    /// unchanged. A running event is a refusal for every action EXCEPT the modal family's two event-acting members,
    /// whose working precondition a cutscene's own dialogue box is.
    ///
    /// Answers <see cref="AdmissionOutcome.Admitted"/> when the request may start. Otherwise it answers the terminal
    /// rejection, whose reasonCode is byte-identical to the pre-convergence inline sequence (behavior equivalence is a
    /// hard requirement: no reasonCode may change), or the park marker for a request that waits the body out.
    /// </summary>
    internal AdmissionOutcome Admit(
        string requestId,
        string executionId,
        long requestedDeadlineMs,
        long nowMs,
        AdmissionProfile profile,
        // The deadline ceiling the caller's action family declares. One minute for an ordinary action; the
        // lifecycle passes its own ten-minute watchdog rather than forking this gate to get one.
        long maxDurationMs = FarmhandActionCatalog.OrdinaryActionCeilingMs)
    {
        // THE GATE NAMES ITS OWN COST. Admission reads the actor's world facts, classifies its disposition and walks
        // the body-slot table on the game thread, so it is measured here rather than at its one caller in the
        // execution manager: the scope covers every refusal and the admitted answer alike.
        using GameThreadCost.SeamScope admissionCost = new(GameThreadCost.AdmissionSeam);
        if (!this.TryGetBoundActor(out Farmer? boundActor, out string guardReason) || boundActor is null)
            return new AdmissionOutcome.Refused(this.commit.RememberTerminal(requestId, executionId, ExecutionState.Rejected, guardReason, null));

        // THE ONE-FRAME YIELD, BEFORE ANYTHING IS CLASSIFIED.
        //
        // A companion who sat down is IDLE, and the engine nevertheless holds her: `Farmer.BeginSitting` adds 100 to
        // `freezePause` (Farmer.cs:4553) so the walk loop leaves the body alone. Reading that as a transient lock turned every
        // seated body into `transient_busy` for any work request - the defect this plan names by its outcome, "在坐空闲态拒绝
        // 工作请求". The posture is OURS and it costs one synchronous call to release, so the body yields here, before the
        // disposition is read, and the request goes on to be judged against a free body.
        //
        // THE POSTURE FAMILY IS EXEMPT: `stand_up` and `sit_seat` decide the posture, so releasing it first would stand her
        // up and then refuse `stand_up_not_sitting`. The exemption is the catalogue's own postcondition family, not a list.
        this.YieldOwnedPosture(boundActor, requestId);

        // WIA §4.2: read the disposition projection instead of re-deriving
        // CanMove/menu/event. Only the Modal profile may act while the world
        // holds a modal; every other profile still requires Idle (menu / event /
        // pass-out / transient → player_not_actionable as before). The explicit
        // eventUp clause keeps the §4.2 "and !eventUp" precondition even if the
        // WorldModel swap ever reorders the precedence.
        ActorWorldFacts admissionFacts = WorldModel.ReadFacts(boundActor);
        ActorDisposition admissionDisposition = WorldModel.Classify(admissionFacts);
        LocalDispositionKind disposition = ExecutionManager.ProjectAdmissionDisposition(admissionDisposition, boundActor);
        bool eventRunning = disposition == LocalDispositionKind.Event || Game1.eventUp;
        bool actsOnRunningEvent = eventRunning && this.RequestHasEventPath(requestId);
        // The cross-day lifecycle is the ONE caller whose own prompt is its precondition: `advance_day` answers the
        // engine's bed question, and that box is what holds the actor. The exemption is the ONE identity
        // (`NativeSleepPrompt`), never "a question is up" - another question, a cutscene, a faint or a transient swing
        // still refuses exactly as it does for every other profile.
        bool ownBedPrompt = profile is AdmissionProfile.Overnight
            && disposition is LocalDispositionKind.Modal
            && WorldModel.HasDialogueBox(admissionFacts)
            && NativeSleepPrompt.IsStanding(Game1.activeClickableMenu as DialogueBox);
        // AND THE NIGHT'S OWN NEXT PHASE IS THE SAME EXEMPTION, one step later. Answering the prompt runs `startSleep`,
        // which publishes her readiness and installs the engine's `ReadyCheckDialog`; the night then has nothing left to
        // walk to and no prompt to answer - its whole remaining work is to declare ready at that barrier. Without this the
        // ONE action that can do it is refused `actor_held_by_modal` by its own barrier, and the modal family's two
        // members both refuse it as well (`answer_dialogue`: a `ReadyCheckDialog` is not a `DialogueBox`;
        // `dismiss_modal`: it closes no barrier). Measured `multiplayer-loop-337333d7`: the barrier stood at 00:20 with
        // fewer ready than required and no action in the product could join it, so the night ended on the 2:00 AM
        // pass-out. ONE identity (`NativeSleepPrompt`), which also excludes the engine's non-cancelable pass-out copy.
        bool ownReadyBarrier = profile is AdmissionProfile.Overnight
            && disposition is LocalDispositionKind.Modal
            && NativeSleepPrompt.IsReadyBarrier(Game1.activeClickableMenu);
        bool ownNightPhase = ownBedPrompt || ownReadyBarrier;
        // THE RULING IS THE MODAL FAMILY'S (<see cref="ModalFamily.StandingOf"/>), because a mounted menu means the
        // opposite thing to two profiles: the modal family's working PRECONDITION, and every other profile's hold. The
        // facts stay here - the profile, the projected disposition, whether an event is running, whether THIS request's
        // action acts on one, and whether the night this request owns is the thing standing.
        if (ModalFamily.StandingOf(profile, disposition, eventRunning, actsOnRunningEvent, ownNightPhase) is ModalFamily.Standing.Obstructed)
        {
            // WIA 4.?? : the refusal NAMES the hold and carries the facts a countermeasure needs. A single
            // `player_not_actionable` for a menu, a cutscene, a faint, an eating animation and a tool swing
            // told the Agent nothing it could act on, and the Agent's only visible option was to retry the
            // same request. `DescribeCurrentHeldBody` is the one owner of that sentence, and it names the HOLDER
            // as well - the `CanMove` tail this gate refuses on (`ProjectAdmissionDisposition`) used to publish
            // `can_move=false` and nothing else, which is the shrug `round83` removed from the navigation refusal.
            (string holdCode, string holdEvidence) = WorldModel.DescribeCurrentHeldBody(boundActor);
            // WHICH HOLDS ARE WAITED OUT IS CLASSIFIED ONCE (`ExecutionManager.HoldWait`), and the two kinds it
            // names are two different world facts. A Transient hold is an engine lock that releases inside
            // WorldModel.TransientRetryWindowMs - a tool swing, an eating pause, a warp fade - and it is right to park
            // the request for exactly that window. An Event hold is ENGINE-OWNED: a running event advances itself or the
            // player advances it, the engine raises `Game1.eventUp` for exactly as long as it runs, and the request it
            // holds is the same request afterwards - so its bound is the deadline the request itself declared, which
            // is the instant its admission can no longer be consumed at all.
            //
            // MEASURED, because this comment used to assert the opposite. `round56`, day 6 06:00, the furnace cutscene:
            // the event began at 19:55:53, `equip_tool` was refused `cutscene_active` at 19:55:54.61, the rows were
            // refused from 19:55:56.62, and the world was free again at 19:55:59 - 2.4 s after the last refusal and
            // 4.4 s after the first. The window did not cover the event and the comment said no window ever could; both
            // were wrong, and the request was spent on a condition that had ended before the companion could react.
            //
            // The other holds keep refusing right here, each for its own stated reason: a menu is cleared by an ACTION
            // (the catalog's own modal-resolving family) or by the player and never by waiting; a pass-out is the day
            // ending, which clears on its own but in minutes, so no deadline a request may declare can outlast it. This
            // is the gate that owns the refusal, so it is also the gate that decides to wait instead - and only while
            // something can resolve the wait: with no bridge attached (a fixture, or the body-program re-entry) the same
            // caller reads the same named refusal it always has.
            if (ExecutionManager.HoldWait(disposition) is { } wait
                && this.heldRequestResolver is not null
                // A request whose admission tuple is journalled is never parked, because its exact tuple is recorded
                // WITHOUT a receipt, so a later dispatch of it would be read as a lost-receipt recovery rather than a
                // first dispatch. Those are the candidate actions, which carry no actionability gate of their own.
                && !this.durableAdmissionsByRequestId.ContainsKey(requestId))
                return new AdmissionOutcome.Held(this.ParkHeldRequest(
                    requestId,
                    executionId,
                    holdCode,
                    holdEvidence,
                    WaitUntil(wait, requestedDeadlineMs)));
            return new AdmissionOutcome.Refused(this.commit.RememberTerminal(requestId, executionId, ExecutionState.Rejected, holdCode, holdEvidence));
        }

        // The event-acting half, refused by a DIFFERENT name. A modal is these actions' working precondition in a
        // cutscene exactly as it is outside one: with nothing on screen there is no box to answer or dismiss, and no
        // action in the catalog advances an event's command program. Refusing that here is what keeps the two facts
        // apart - the cutscene hold every other action reads, and the missing box these two need.
        if (actsOnRunningEvent && !WorldModel.HasMountedModal(admissionFacts))
            return new AdmissionOutcome.Refused(this.commit.RememberTerminal(
                requestId,
                executionId,
                ExecutionState.Rejected,
                ExecutionManager.EventHasNoDialogueBox,
                WorldModel.DescribeCurrentHeldBody(boundActor).Evidence));

        if (requestedDeadlineMs <= nowMs || requestedDeadlineMs > nowMs + maxDurationMs)
            return new AdmissionOutcome.Refused(this.commit.RememberTerminal(requestId, executionId, ExecutionState.Rejected, "invalid_deadline",
                $"deadline={requestedDeadlineMs};now={nowMs};ceiling={nowMs + maxDurationMs}"));

        if (profile is not AdmissionProfile.Modal
            && (this.slots.Active.Peek() is not null || this.slots.Travel.Peek() is not null || this.slots.Pet.Peek() is not null || this.slots.AnimalProduct.Peek() is not null || this.slots.ToolSwing.Peek() is not null || this.slots.ItemUse.Peek() is not null || this.slots.ItemPickup.Peek() is not null || this.slots.PedestalTaking.Peek() is not null || this.slots.ContainerLock.Peek() is not null || this.slots.ToolApproach.Peek() is not null
            // Three long-lived slots were missing here, which meant a mount pending, a bus
            // ride in flight, or an owned overnight could coexist with any action admitted
            // through this path: two executions owning one body. Each of those actions
            // checked only its own slot inline, so nothing caught the overlap.
            || this.slots.MountTransport.Peek() is not null || this.slots.BusRide.Peek() is not null
            // The navigation slot is added for the same reason those three were: a navigation in
            // AwaitingWarp has released active/travel but still owns the body, and
            // IsBodySettled counts it. This chain and IsBodySettled now cover the SAME ownership
            // set — keep them that way, because they answer the same question and a divergence means
            // one of them is lying: this one refuses an action, that one tells the Host the actor is
            // idle. (An earlier version of this comment claimed four slots were missing from THIS
            // list; they were not, and the real gap was the other way round.)
            || this.slots.Navigate.Peek() is not null
            || this.slots.Fishing.Peek() is not null
            // A LIT BOMB IS AN OWNER TOO. The engine's fuse outlives the request that lit it, so the body is not free
            // while one burns: a second request admitted there would act under an explosion owed a receipt.
            || this.slots.BombFuse.Peek() is not null
            || this.slots.HazardEvade.Peek() is not null
            // The night is an occupier once it can begin, and ONLY then: a night that has not begun dispatches
            // nothing, so refusing a request against it denies a body nobody is using (that is how the `enter_exit`
            // that would have brought the actor home was refused until the engine passed it out at 2 AM, and how a
            // `sleep` retry came back owned by itself). It keeps its slot in this sentence so the body-set gate still
            // reads the slot, and its one conditional is named here rather than hidden in the describer.
            || (this.slots.DayAdvance.Peek() is not null && !this.slots.NightAcceptedButNotBegun)
            || this.controller.HasActiveExecution))
            return this.RejectBodyOwned(requestId, executionId);

        // The request is admitted, and if it IS a night it now owns the slot exclusively: a night already accepted but
        // not begun cannot keep the handle the next `sleep` is about to take (RequestLocalAdvanceDay holds ONE slot), so
        // it is retired here with its own terminal rather than being overwritten into a receipt nobody ever closes.
        if (profile is AdmissionProfile.Overnight)
            this.commit.SupersedeNightThatHasNotBegun(executionId);

        return new AdmissionOutcome.Admitted();
    }

    /// <summary>
    /// Whether THIS request's action is one whose handler acts on a running event
    /// (<see cref="FarmhandActionCatalog.EventActingActionIds"/>), read from the action identity the dispatch path bound
    /// to the request before the handler ran.
    ///
    /// The bound lineage, not a parameter: `FarmhandActionRouter` writes `request.Action` into the ledger before it
    /// hands the request to a handler, so this is the same identity the receipt carries and a handler cannot claim to
    /// be an action it is not. An unbound request (a direct in-process call outside the router) answers false, which
    /// is the behaviour every caller had before this gate.
    /// </summary>
    private bool RequestHasEventPath(string requestId) =>
        this.store.TryGetActionId(requestId, out string boundActionId)
        && FarmhandActionCatalog.IsEventActing(boundActionId);

    /// <summary>
    /// Releases a posture the Body owns, so the admission that follows is judged against a free body.
    ///
    /// <para>
    /// It is deliberately NOT gated on the action: a work request, an emergency, a nap - anything that needs the body to act
    /// releases the seat first. The only requests exempt are the posture family's own, and that is a catalogue fact
    /// (<see cref="FarmhandActionCatalog.IsPostureAction"/>). `Halt()` is called beside `StopSitting` because a body that was
    /// lerped to a chair may still be mid-step.
    /// </para>
    /// </summary>
    private void YieldOwnedPosture(Farmer actor, string requestId)
    {
        // THE POSTURE IS READ OFF THE FIELD, TOLERATING AN ACTOR THAT NEVER CARRIED ONE. `IsSitting()` is `isSitting.Value`
        // (`Farmer.cs:4697`) and `isSitting` is a public `NetBool` the engine's own constructor supplies (`:822`); a farmer built by
        // `GetUninitializedObject` has null there, and asking it threw `NullReferenceException` through every admission - measured
        // at HEAD `31e35f833`: 145 integration cases red, `ModalAnswerDialogueTests` 12 of 15, stack pointing at this line.
        // "I cannot read a posture" is not "she is sitting": the request is admitted and nothing is yielded.
        if (actor.isSitting?.Value != true) return;
        if (this.store.TryGetActionId(requestId, out string actionId) && FarmhandActionCatalog.IsPostureAction(actionId)) return;
        actor.StopSitting(animate: false);
        actor.Halt();
    }

    /// <summary>
    /// Mints the named body-exclusivity refusal through the single owner describer.
    ///
    /// One ownership is parked instead of refused: a collision with the actor's OWN in-flight work is a queue. Measured
    /// 2026-10-19 by the hold-absorption gate, a follow-up sent 400 ms into an in-flight move came back
    /// `body_owned_by_movement`; measured 2026-10-19 19:31, a request that met a background `pickup_item` came back
    /// `body_owned_by_activity` and the run went quiet. Either way the Mod already knows the owner clears inside the
    /// bounded window and pays the wait itself rather than the model round-trip whose median is 3.4 s and whose p90 is
    /// 25 s. Everything else - a mount, a bus ride, an owned overnight, a day advance, a journalled admission - keeps
    /// the named refusal it always had. The two exceptions are checked here, together, because they answer one question:
    /// may this request wait for that owner?
    /// </summary>
    internal AdmissionOutcome RejectBodyOwned(string requestId, string executionId)
    {
        BodyOwner owner = this.Describe();
        if (IsQueueableBodyOwner(owner.ReasonCode)
            && this.heldRequestResolver is not null
            // A durable admission is never waited out: its tuple is journalled WITHOUT a receipt, so re-dispatching it
            // later would read as a lost-receipt recovery rather than a first dispatch.
            && !this.durableAdmissionsByRequestId.ContainsKey(requestId))
            return new AdmissionOutcome.Held(this.ParkHeldRequest(
                requestId,
                executionId,
                WaitingForBodyHold(owner.ReasonCode),
                owner.Evidence,
                WaitUntil(BodyHoldWait.RetryWindow, requestedDeadlineMs: null)));
        return new AdmissionOutcome.Refused(this.commit.RememberTerminal(requestId, executionId, ExecutionState.Rejected, owner.ReasonCode, owner.Evidence));
    }

    /// <summary>
    /// Parks one request whose body is held and answers it with the marker the bridge reads as "still waiting", instead
    /// of starting the native effect: the wait is the Mod's, and the request is dispatched through the path it arrived
    /// on the moment the body frees. The marker is returned rather than stored or published, so the request's single
    /// published identity is the one its dispatch (or its refusal) mints, and the Host never sees a transition for an
    /// action that has not started.
    /// </summary>
    private LocalExecutionReceipt ParkHeldRequest(
        string requestId,
        string executionId,
        string holdCode,
        string holdEvidence,
        long waitUntilUnixMs)
    {
        string actionId = this.store.TryGetActionId(requestId, out string boundAction) ? boundAction : requestId;
        // The FIRST park owns the request's answer and its window: a caller that retries while the body is
        // still held does not buy itself a fresh window.
        if (!this.heldRequestsByRequestId.ContainsKey(requestId))
            this.heldRequestsByRequestId[requestId] = new HeldRequest(
                actionId,
                executionId,
                holdCode,
                holdEvidence,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                waitUntilUnixMs);
        return new LocalExecutionReceipt(executionId, requestId, ExecutionState.Accepted, ExecutionManager.HeldRequestMarker, this.commit.CurrentRevision, holdEvidence, ActionId: actionId);
    }

    /// <summary>
    /// When a park of <paramref name="wait"/> must end. One reading of <see cref="BodyHoldWait"/>, here, because the
    /// bound is a property of the hold and not of the call site that met it.
    /// </summary>
    private static long WaitUntil(BodyHoldWait wait, long? requestedDeadlineMs) => wait switch
    {
        BodyHoldWait.RetryWindow => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + WorldModel.TransientRetryWindowMs,
        BodyHoldWait.RequestDeadline => requestedDeadlineMs
            ?? throw new ArgumentNullException(nameof(requestedDeadlineMs), "a request-deadline wait is bounded by the request's own deadline"),
        _ => throw new ArgumentOutOfRangeException(nameof(wait), wait, "a hold with no declared wait cannot be parked"),
    };

    /// <summary>
    /// Re-attempts every parked request, once per game tick. The body is re-read through the same authority the
    /// admission reads, so the wait's two ends cannot disagree with the gate that parked the request: the moment it is
    /// free the request goes back to the bridge, which dispatches it through the path it arrived on - every revision,
    /// deadline, profile and ownership check runs again at THAT moment, because this is a wait and not a replay. Past
    /// the wait's own bound (<see cref="HeldRequest.WaitUntilUnixMs"/>) the wait ends in the named hold the admission
    /// captured on arrival, answered as a REFUSAL (<see cref="HeldRequestRefusal"/>) rather than as an outcome.
    ///
    /// <para>
    /// That bound is enforced whether or not a bridge is left to take the answer. A park exists only while a bridge
    /// does, so a missing resolver means the bridge that parked it went away mid-wait - and the park must still end,
    /// in the same bound every other park ends in: it is drained and reported, never left to be dispatched into a
    /// session that is gone.
    /// </para>
    /// </summary>
    internal void PumpHeld()
    {
        if (this.heldRequestsByRequestId.Count == 0)
            return;
        foreach ((string requestId, HeldRequest held) in this.heldRequestsByRequestId.ToArray())
        {
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            (string HoldCode, string HoldEvidence)? hold = this.ReadCurrentHold();
            HeldRequestResolver? resolver = this.heldRequestResolver;
            if (hold is null)
            {
                this.heldRequestsByRequestId.Remove(requestId);
                if (resolver is null)
                {
                    // The bridge that parked this request is gone: there is nobody to dispatch it to. The park is still
                    // drained - a bounded collection with no drain is a leak - and the fact that it ended nowhere is
                    // reported, so the wait's end is visible instead of inferred.
                    this.commit.NoteUndeliveredHeldRequest(requestId, held, "body_freed_with_no_bridge");
                    continue;
                }
                this.store.RecordHoldWait(requestId, nowMs - held.ParkedAtUnixMs);
                resolver(requestId, null);
                continue;
            }
            // The bound is the hold's own and it is the SAME with or without a bridge to answer it: losing the bridge
            // is not a shorter deadline.
            if (nowMs <= held.WaitUntilUnixMs)
                continue;
            // The wait ended in a hold that is still in force. While it is the parked hold, the code and
            // evidence are the pair the admission captured on arrival - byte for byte the refusal the Agent
            // would have read then; a world that changed behind the wait is named as it is NOW, because
            // pointing the Agent at a hold that has ended would give it the wrong countermeasure. A body that
            // freed with no bridge left to take the dispatch names the hold that arrived with the park, which is
            // the only one this wait can claim.
            (string holdCode, string holdEvidence) = hold is null || hold.Value.HoldCode == held.HoldCode
                ? (held.HoldCode, held.HoldEvidence)
                : (hold.Value.HoldCode, hold.Value.HoldEvidence);
            this.heldRequestsByRequestId.Remove(requestId);
            if (resolver is null)
            {
                this.commit.NoteUndeliveredHeldRequest(requestId, held, "wait_ended_with_no_bridge");
                continue;
            }
            resolver(requestId, new HeldRequestRefusal(holdCode, holdEvidence));
        }
    }

    /// <summary>
    /// The hold the body is under right now, or null when it is free. Read through the same authority the admission
    /// reads, so the wait can never dispatch into a body the admission would have refused.
    ///
    /// <para>
    /// Two things can hold the body, and this asks about BOTH: the actor's disposition (a menu, a cutscene, a tool
    /// swing) and an execution of the actor's own that owns it. The second is what makes a queued request wait for the
    /// owner that parked it instead of dispatching on the next tick straight back into `body_owned_by_activity`, and the
    /// code it reports is the wait's own name for that owner.
    /// </para>
    /// </summary>
    private (string HoldCode, string HoldEvidence)? ReadCurrentHold()
    {
        if (!this.TryGetBoundActor(out Farmer? boundActor, out _) || boundActor is null)
            return null;
        ActorWorldFacts facts = WorldModel.ReadFacts(boundActor);
        ActorDisposition disposition = WorldModel.Classify(facts);
        LocalDispositionKind projected = ExecutionManager.ProjectAdmissionDisposition(disposition, boundActor);
        if (projected == LocalDispositionKind.Idle)
            return this.Peek() is { } owner
                ? (WaitingForBodyHold(owner.ReasonCode), owner.Evidence)
                : null;
        (string holdCode, string holdEvidence) = WorldModel.DescribeCurrentHeldBody(boundActor);
        return (holdCode, holdEvidence);
    }

    /// <summary>
    /// Ends every parked wait at once, with the named refusal for the hold that is still in force. A
    /// lifecycle boundary or a halt must never leave a request parked to dispatch later: the wait belongs to
    /// the hold, and the world that held the body is the one that just ended.
    /// </summary>
    internal void Close()
    {
        foreach ((string requestId, HeldRequest held) in this.heldRequestsByRequestId.ToArray())
        {
            this.heldRequestsByRequestId.Remove(requestId);
            if (this.heldRequestResolver is not { } resolver)
                continue;
            resolver(requestId, new HeldRequestRefusal(held.HoldCode, held.HoldEvidence));
        }
    }

    /// <summary>
    /// The hold a request waits out when the actor's OWN in-flight execution owns the body, named after that owner and
    /// carrying the owner's own evidence (`owner_execution_id`, `owner_action`).
    ///
    /// <para>
    /// The name is derived from the owner code rather than spelled again, so the wait and the refusal vocabulary cannot
    /// drift. It travels on the existing receipt fields - <c>reasonCode</c> plus the evidence detail string - which is
    /// why no wire field was added for it.
    /// </para>
    /// </summary>
    private static string WaitingForBodyHold(string ownerCode) => $"{ExecutionManager.WaitingForBodyPrefix}{ownerCode}";

    /// <summary>
    /// Whether a request that collides with this owner may WAIT for it instead of being refused.
    ///
    /// <para>
    /// These are the executions whose whole life is one short intent of the actor's own: an in-flight local move and the
    /// activity family (petting, animal produce, item use, pickup, pedestal taking). They end on their own inside the
    /// bounded window, so the collision is a QUEUE. The other owners are not queued: a ride, a map transition, a
    /// navigation or a committed night outlives the window every time, so parking behind one would delay the same named
    /// refusal and hold a request that cannot be dispatched in time. A request whose admission tuple is JOURNALLED is
    /// refused for a different reason - a different lineage owns it, and a later dispatch would read as a lost-receipt
    /// recovery - which <see cref="RejectBodyOwned"/> checks beside this one.
    /// </para>
    /// </summary>
    private static bool IsQueueableBodyOwner(string ownerCode) =>
        ownerCode is ExecutionManager.BodyOwnedByMovement or ExecutionManager.BodyOwnedByActivity;

    /// <summary>
    /// The named refusal for the ONE ownership the body controller itself can hold: an in-flight local move, which
    /// a newer movement directive may supersede. Shared with <see cref="StardewBodyController"/> so the code, the
    /// action and the interruptible verdict keep the single definition the owner table gives them.
    /// </summary>
    internal static (string ReasonCode, string Evidence) LocalMoveOwner(string? executionId) =>
        (ExecutionManager.BodyOwnedByMovement, $"owner_execution_id={ActiveBodySlots.OwnerToken(executionId)};owner_action=move_to_tile;interruptible=true");
}

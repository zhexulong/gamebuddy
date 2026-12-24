using System.Security.Cryptography;
using System.Linq;
using System.Text.Json;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Navigation;
using GameBuddy.Stardew.Sensory;
using Microsoft.Xna.Framework;
using StardewValley;

namespace GameBuddy.Stardew;

/// <summary>Transport-neutral, SMAPI-game-thread-only authenticated session.</summary>
internal sealed class BridgeSession : IBodyProgramAdmissionTransport
{
    /// <summary>
    /// Where admission decisions are reported. The Mod wires this to SMAPI's log;
    /// `Console.WriteLine` was used here and reaches nothing, so four named early exits produced zero lines.
    /// </summary>
    public Action<string>? Diagnostics { get; set; }

    private void Diagnose(string detail) => this.Diagnostics?.Invoke($"[GameBuddy-admission] {detail}");
    private const int MaximumRememberedIdempotencyKeys = 256;
    private const int MaximumPendingPlayerControls = 64;
    private const int MaximumRememberedCancelIdentities = 256;
    private const int MaximumPresentationTextLength = 4_000;
    private readonly ExecutionManager executions;
    private readonly FarmhandActionRouter actionRouter;
    private readonly BridgeScope scope;
    private readonly string token;
    private readonly Func<FarmhandCapabilityPublication> capabilityPublicationProvider;
    private readonly OpenBodyProgramJournalAuthority? bodyProgramAuthority;
    private readonly string? bodyProgramUnavailableReason;
    private readonly Func<string> presentationLocale;
    private readonly Func<DerivedDestinationSet?> navigationSetProvider;
    private readonly NavigationReferenceStore navigationReferences;
    private readonly Func<SceneObservationInput?> sceneObservationProvider;
    private SceneObservationStore sceneObservations = new();
    private SceneObservationProjection sceneObservationProjection;
    private readonly string navigationRuntimeInstanceId = Guid.NewGuid().ToString("N");
    private long navigationObservationSequence;
    private long sceneObservationSequence;
    private long sceneMovementSequence;
    private long sceneObservationGeneration = -1;
    private string? sceneObservationId;
    private string? sceneLocationName;
    private int sceneActorTileX;
    private int sceneActorTileY;
    private readonly Dictionary<string, IdempotentExecution> idempotency = new(StringComparer.Ordinal);
    private readonly Queue<string> idempotencyOrder = new();
    // Presentation receipts cannot be evicted or cleared on re-authentication:
    // a duplicate authenticated request must never become a second native chat
    // line merely because its bridge transport generation changed.
    private readonly Dictionary<string, IdempotentPresentation> presentations = new(StringComparer.Ordinal);
    // System notices are separate from model expressions but retain the same
    // terminal-before-native-send rule so transport replay cannot duplicate chat.
    private readonly Dictionary<string, IdempotentSystemNotice> systemNotices = new(StringComparer.Ordinal);
    // Companion status frames are ordered per authenticated generation, and an accepted frame is remembered by its own
    // identity so a transport replay is answered with the same receipt rather than being relayed to the player twice.
    private readonly Dictionary<string, IdempotentCompanionStatus> companionStatuses = new(StringComparer.Ordinal);
    // MEASURED BY REVIEW 2026-12-06: an in-progress state is RE-ASSERTED every 30 s, and every assertion carries a fresh
    // `statusId` - so this dictionary grew for as long as the session ran. A bounded ring drains the oldest identity first,
    // which is the one a replay is least likely to still name; evicting it can only make a very old replay be relayed again,
    // never make a current frame be refused.
    private readonly Queue<string> companionStatusOrder = new();
    private const int MaximumRememberedCompanionStatuses = 256;
    private readonly Dictionary<long, long> companionStatusSequence = new();
    private readonly Dictionary<string, string> pendingPlayerControls = new(StringComparer.Ordinal);
    // Cancel identities survive re-authentication exactly like idempotency
    // records: a duplicate or stale bridge cancel can never settle a different
    // execution merely because its transport generation changed.
    private readonly Dictionary<string, CancelIdentityRecord> cancelIdentities = new(StringComparer.Ordinal);
    private readonly Queue<string> cancelIdentityOrder = new();
    private long authenticatedGeneration = -1;
    private long presentationEpoch;
    // Execution requests whose admission parked them because the actor was Transiently held: the Mod holds
    // the request as received and answers it when the body frees (or with the named refusal once the
    // window passes), instead of refusing it back to the Agent for a model round-trip.
    private readonly Dictionary<string, HeldExecution> heldExecutions = new(StringComparer.Ordinal);
    private readonly Queue<(long Generation, string Json)> heldExecutionResponses = new();

    /// <summary>
    /// One parked execution request: the envelope as it arrived (its correlation is what its answer must
    /// carry) and the transport generation it arrived on.
    /// </summary>
    private sealed record HeldExecution(BridgeEnvelope<BridgeExecutionRequest> Envelope, long Generation);

    private readonly BridgeRuntimeAttestation runtimeAttestation;
    private LocalPipeBridge? pipeBridge;
    private Func<long, string, bool>? outboundSink;

    internal LocalPipeBridge? PipeBridge
    {
        get => this.pipeBridge;
        set => this.pipeBridge = value;
    }

    internal void SetPipeBridge(LocalPipeBridge? bridge) => this.pipeBridge = bridge;
    internal void SetOutboundSink(Func<long, string, bool>? sink) => this.outboundSink = sink;
    internal BridgeScope Scope => this.scope;
    internal int CurrentRevision => (int)this.executions.Revision;

    /// <summary>
    /// What the most recent observe request actually served, beside what it asked for.
    /// </summary>
    /// <remarks>
    /// The dispatch span publishes this, because a body ask that quietly became a census is the whole defect: before
    /// 2026-12-08 the trace kept `light=true` through the fallback, so a reader could not tell a caller asking for the world
    /// from the reuse gate refusing it.
    /// </remarks>
    internal ExecutionManager.BridgeObservationServed LastObserveServed { get; private set; } =
        new("full_census", null, 0);

    internal BridgeSession(
        ExecutionManager executions,
        FarmhandActionRouter actionRouter,
        BridgeScope scope,
        string token,
        Func<FarmhandCapabilityPublication> capabilityPublicationProvider,
        Func<string>? presentationLocale = null,
        Func<DerivedDestinationSet?>? navigationSetProvider = null,
        NavigationReferenceStore? navigationReferences = null,
        BridgeRuntimeAttestation? runtimeAttestation = null,
        LocalPipeBridge? pipeBridge = null,
        OpenBodyProgramJournalAuthority? bodyProgramAuthority = null,
        // Null means the caller declared the routes usable. The default USED to be the refusal string, which made a
// composed controller publish a reason anyway - the Host then refused to mount the tools while the Mod was
// serving them (measured 2026-10-18: routes live in the log, `body_program_unavailable` on the ack).
string? bodyProgramUnavailableReason = null,
        Func<SceneObservationInput?>? sceneObservationProvider = null)
    {
        this.runtimeAttestation = runtimeAttestation ?? BridgeRuntimeAttestation.Default;
        this.pipeBridge = pipeBridge;
        this.bodyProgramAuthority = bodyProgramAuthority;
        this.bodyProgramUnavailableReason = bodyProgramUnavailableReason;
        this.executions = executions;
        this.actionRouter = actionRouter ?? throw new ArgumentNullException(nameof(actionRouter));
        this.scope = scope;
        this.token = token;
        this.capabilityPublicationProvider = capabilityPublicationProvider ?? throw new ArgumentNullException(nameof(capabilityPublicationProvider));
        this.presentationLocale = presentationLocale ?? NativeChatPresentationPolicy.CurrentBcp47Locale;
        this.navigationSetProvider = navigationSetProvider ?? (() => null);
        this.navigationReferences = navigationReferences ?? new NavigationReferenceStore();
        this.sceneObservationProvider = sceneObservationProvider ?? (() => null);
        this.sceneObservationProjection = new SceneObservationProjection(this.sceneObservations);
        this.executions.SetHeldRequestResolver(this.ResolveHeldRequest);
        this.executions.SetNavigationRuntimeFactory(() => new NavigationRuntimeSnapshot(
            this.navigationReferences,
            this.navigationRuntimeInstanceId,
            this.scope,
            this.navigationSetProvider,
            new Game1NavigationWorldSource()));
        // Optional piggybackedScene attachment: a successful Navigation terminal
        // may attach the fresh destination scene via the same bounded projection
        // pipeline (minted observation identity and refs). Attachment failure
        // never revokes the already-completed navigation.
        this.executions.SetNavigationPiggybackedSceneProvider(this.TryCreatePiggybackedSceneForNavigation);
    }

    /// <summary>
    /// Game-thread bounded scene projection for a Navigation success attachment.
    /// Reuses the observe_scene pipeline so identity/ref lifecycle rules hold;
    /// any failure yields null (attachment is optional).
    /// </summary>
    private ObserveSceneResultPayload? TryCreatePiggybackedSceneForNavigation()
    {
        if (!this.actionRouter.IsOnOwnerThread)
            return null;
        SceneObservationInput? input;
        try
        {
            input = this.sceneObservationProvider();
        }
        catch
        {
            return null;
        }
        if (input is null || !input.IsValid)
            return null;

        string locationName = input.CurrentRegion;
        bool moved = this.sceneLocationName is not null
            && (!string.Equals(this.sceneLocationName, locationName, StringComparison.Ordinal)
                || this.sceneActorTileX != input.ActorTileX
                || this.sceneActorTileY != input.ActorTileY);
        if (moved)
            this.sceneMovementSequence++;
        if (moved || this.sceneLocationName is null)
            this.sceneObservations.InvalidateForMove(this.navigationRuntimeInstanceId, this.scope, locationName, this.sceneMovementSequence);
        this.sceneLocationName = locationName;
        this.sceneActorTileX = input.ActorTileX;
        this.sceneActorTileY = input.ActorTileY;

        SceneObservationContext context = new(
            this.navigationRuntimeInstanceId,
            this.scope,
            locationName,
            this.sceneMovementSequence,
            ++this.sceneObservationSequence);
        SceneObservationProjectionResult projection = this.sceneObservationProjection.Observe(
            context,
            input,
            SceneObservationProjection.DefaultRadius,
            // One flood for the whole observation, so each affordance can say whether the actor can act on it from
            // here. `null` (component beyond budget) publishes undecided rather than guessing.
            StardewBodyController.BuildSceneActionability(Game1.player));
        if (!projection.IsValid)
            return null;

        this.sceneObservationId = projection.ObservationId;
        return BuildObserveScenePayload(projection);
    }

    /// <summary>
    /// Map a projection onto the wire payload. Both the parsed-request path and the
    /// Navigation piggyback path go through here: they used to build the record
    /// separately and both silently dropped <c>Ground</c>, so the Agent could see an
    /// affordance but never the surface underfoot.
    /// </summary>
    internal static ObserveSceneResultPayload BuildObserveScenePayload(SceneObservationProjectionResult projection) =>
        new(
            projection.ObservationId,
            projection.CurrentLocation,
            projection.CurrentRegion,
            projection.Affordances.Select(affordance => new ObserveSceneAffordancePayload(
                affordance.Ref,
                affordance.Kind,
                affordance.Name,
                affordance.Distance,
                affordance.Direction,
                affordance.ActionHint,
                affordance.Reachable,
                affordance.Identity)).ToArray(),
            projection.Summary,
            projection.IsPartial,
            projection.TruncatedReason,
            projection.Ground is null
                ? null
                : new ObserveSceneGroundPayload(
                    projection.Ground.DominantKind,
                    projection.Ground.DominantTileCount,
                    projection.Ground.ScannedTileCount,
                    projection.Ground.Exceptions.Select(exception => new ObserveSceneGroundTilePayload(
                        exception.TileX,
                        exception.TileY,
                        exception.Kind)).ToArray(),
                    projection.Ground.OmittedExceptionTileCount));

    internal bool TryAuthenticate(long generation, BridgeEnvelope<BridgeHello>? envelope, out BridgeEnvelope<BridgeHelloAck>? acknowledgement, out string reasonCode)
    {
        acknowledgement = null;
        if (!IsValidEnvelope(envelope, "hello", out reasonCode) || envelope!.Payload is null || !FixedEquals(envelope.Payload.Token, this.token))
        { reasonCode = "authentication_failed"; return false; }
        if (this.authenticatedGeneration == generation) { reasonCode = "already_authenticated"; return false; }
        if (!TryCurrentPresentationLocale(out string locale))
        { reasonCode = "invalid_presentation_locale"; return false; }
        if (this.authenticatedGeneration != -1 && this.authenticatedGeneration != generation)
            this.ClearSceneForBridgeLifecycle();
        this.authenticatedGeneration = generation;
        this.pendingPlayerControls.Clear();
        FarmhandCapabilityPublication publication = this.capabilityPublicationProvider();
        FarmhandCapabilitySet capabilitySet = publication.CapabilitySet;
        acknowledgement = Reply("hello_ack", envelope.CorrelationId, new BridgeHelloAck(
            Guid.NewGuid().ToString("N"),
             capabilitySet.AdvertisedCapabilityIds,
             FarmhandActionSurfacePublication.CatalogRevision,
             new FarmhandPolicyIdentityWire(publication.PolicyIdentity.Value, publication.CapabilityRevision),
             capabilitySet.EnabledActionIds,
            locale,
             // THE ACTIONS ONLY. `FarmhandPlanFormCatalog` registers a form so the Body Program catalog can admit a node
             // naming it, which is a statement about what this Mod can RUN - not one a Host can act on: the Host declares
             // no plan form (`PLAN_FORM_ACTION_IDS` is empty) and refuses a node carrying one by name, so advertising the
             // form here is a claim no frame could honour. `AdvertisedActionReachabilityTests` holds the line.
             FarmhandActionCatalog.Registrations.Select(registration => new FarmhandActionRegistrationWire(
                 registration.ActionId,
                 registration.FamilyId,
                 registration.IdentityVersion,
                 registration.Lifecycle.ToWireValue(),
                 registration.Kind.ToWireValue(),
                 registration.Descriptor is { } descriptor
                     ? WireDescriptor(descriptor, FarmhandActionPresentationCatalog.For(registration.ActionId))
                     : null)).ToArray(),
            this.runtimeAttestation.RuntimeRole,
            this.runtimeAttestation.LaunchGeneration,
            this.bodyProgramUnavailableReason));
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// One registration's descriptor on the hello_ack wire, in the Mod's own declaration.
    ///
    /// <para>
    /// A method rather than a `new` inside the projection above because the presentation is a second lookup by action id
    /// (`FarmhandActionPresentationCatalog`), and a call site that repeated that lookup per field would read as several
    /// facts. The presentation is optional on both sides: an action that publishes none says so by omitting it.
    /// </para>
    /// </summary>
    private static FarmhandActionDescriptorWire WireDescriptor(
        FarmhandActionDescriptor descriptor,
        FarmhandActionPresentation? presentation) =>
        new(
            descriptor.Arguments.Select(argument => FarmhandActionArgumentPublication.ToWire(descriptor, argument)).ToArray(),
            new Dictionary<string, string>(descriptor.OutputFacts, StringComparer.Ordinal),
            new FarmhandActionResourceTemplateWire(descriptor.ResourceTemplate.Select(claim =>
                new FarmhandActionResourceTemplateClaimWire(claim.Key, claim.Value.ToString())).ToArray()),
            descriptor.Effect,
            new FarmhandActionPostconditionWire(descriptor.Postcondition),
            descriptor.NativeBinding,
            // The observation binding the action declares, or null when it addresses nothing a scene read names. Passed
            // positionally here would have shifted every later argument when the field was added, so the call site names
            // what it means.
            descriptor.SceneTarget is { } sceneTarget
                ? new FarmhandActionObservationBindingDescriptorWire(
                    sceneTarget.Type,
                    sceneTarget.Version,
                    sceneTarget.Required,
                    sceneTarget.RequiredProperties.ToArray())
                : null,
            // The Mod's own watchdog for this action, so the Host can wait as long as the action was designed to be
            // waited on (see the wire record).
            descriptor.WatchdogMs,
            // The declared spatial precondition, or null when this action declares none.
            descriptor.Approach is { } approach
                ? new FarmhandActionApproachRequirementWire(approach.Relation, approach.WithinTiles)
                : null,
            // The snapshot family this action's targets come from, or null when it addresses none.
            descriptor.TargetFamily,
            // What the action is called and the kinds it acts on - the two facts a mounted tool states about the action
            // itself rather than about the model's experience of it, which stays in the Host.
            presentation?.Label,
            presentation?.TargetKinds,
            descriptor.Effects is { } effects ? new FarmhandActionEffectsWire(Array.AsReadOnly(effects.Declared.Select(effect => new FarmhandActionEffectWire(effect.Class.ToWireValue(), effect.Subject, effect.ObservedBy)).ToArray()), effects.None) : null);

    internal bool TryObserve(long generation, BridgeEnvelope<BridgeObserveRequest>? envelope, out BridgeEnvelope<BridgeSnapshot>? response, out string reasonCode)
    {
        response = null;
        if (!TryObserve(generation, envelope, out BridgeEnvelope<BridgeSnapshot>? snapshotResponse, out BridgeEnvelope<BridgeSnapshotDelta>? _, out reasonCode)) return false;
        if (snapshotResponse is null) { reasonCode = "unexpected_snapshot_delta"; return false; }
        response = snapshotResponse;
        return true;
    }

    internal bool TryObserve(long generation, BridgeEnvelope<BridgeObserveRequest>? envelope, out BridgeEnvelope<BridgeSnapshot>? snapshotResponse, out BridgeEnvelope<BridgeSnapshotDelta>? deltaResponse, out string reasonCode)
    {
        snapshotResponse = null; deltaResponse = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "observe_request", out reasonCode)) return false;
        if (!TryCurrentPresentationLocale(out string locale)) { reasonCode = "invalid_presentation_locale"; return false; }
        if (envelope!.Payload.Light)
        {
            BridgeSnapshot? full = this.executions.CreateLightBridgeObservation(envelope.Payload.KnownSpatialRevision, out BridgeSnapshotDelta? delta, out ExecutionManager.BridgeObservationServed served);
            this.LastObserveServed = served;
            if (delta is not null) { deltaResponse = Reply("snapshot_delta", envelope.CorrelationId, delta with { PresentationLocale = locale }); reasonCode = "accepted"; return true; }
            snapshotResponse = Reply("snapshot", envelope.CorrelationId, Sensory.PartnerPresenceObserver.WithLiveOtherFarmers(full!) with { PresentationLocale = locale }); reasonCode = "accepted"; return true;
        }
        BridgeSnapshot freshCensus = this.executions.CreateFullBridgeSnapshot(out ExecutionManager.BridgeObservationServed fullServed) with { PresentationLocale = locale }; this.LastObserveServed = fullServed;
        snapshotResponse = Reply("snapshot", envelope.CorrelationId, freshCensus); reasonCode = "accepted"; return true;
    }

    /// <summary>
    /// Authenticated read-only scene projection. The provider copies live native
    /// facts on the game thread; this method owns only observation identity and
    /// opaque reference lifetime and never routes an execution.
    /// </summary>
    internal bool TryObserveScene(
        long generation,
        BridgeEnvelope<ObserveSceneRequestPayload>? envelope,
        out BridgeEnvelope<ObserveSceneResultPayload>? response,
        out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "observe_scene_request", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        if (!this.capabilityPublicationProvider().CapabilitySet.AllowsReadOperation("observe_scene"))
        { reasonCode = "operation_not_available"; return false; }

        SceneObservationInput? input;
        try
        {
            input = this.sceneObservationProvider();
        }
        catch
        {
            this.ClearSceneForBridgeLifecycle();
            reasonCode = "scene_observation_unavailable";
            return false;
        }
        if (input is null || !input.IsValid)
        {
            this.ClearSceneForBridgeLifecycle();
            reasonCode = "scene_observation_unavailable";
            return false;
        }

        string locationName = input.CurrentRegion;
        bool moved = this.sceneLocationName is not null
            && (!string.Equals(this.sceneLocationName, locationName, StringComparison.Ordinal)
                || this.sceneActorTileX != input.ActorTileX
                || this.sceneActorTileY != input.ActorTileY);
        if (moved)
            this.sceneMovementSequence++;
        if (moved || this.sceneLocationName is null)
            this.sceneObservations.InvalidateForMove(this.navigationRuntimeInstanceId, this.scope, locationName, this.sceneMovementSequence);
        this.sceneLocationName = locationName;
        this.sceneActorTileX = input.ActorTileX;
        this.sceneActorTileY = input.ActorTileY;

        SceneObservationContext context = new(
            this.navigationRuntimeInstanceId,
            this.scope,
            locationName,
            this.sceneMovementSequence,
            ++this.sceneObservationSequence);
        SceneObservationProjectionResult projection = this.sceneObservationProjection.Observe(
            context,
            input,
            envelope!.Payload.Radius,
            // The piggyback path builds the SAME payload the parsed-request path builds, so it must carry the same
            // reachability answer -- this is exactly the shape that dropped `Ground` once when the two paths diverged.
            StardewBodyController.BuildSceneActionability(Game1.player));
         if (!projection.IsValid)
         {
             reasonCode = projection.TruncatedReason ?? "scene_observation_invalid";
             return false;
         }

         // The observation store minted this identity with the active context;
         // never derive it from the transport envelope/message identity.
          this.sceneObservationId = projection.ObservationId;
          this.sceneObservationGeneration = generation;
          ObserveSceneResultPayload payload = BuildObserveScenePayload(projection);
         response = Reply("observe_scene_result", envelope.CorrelationId, payload);
         reasonCode = "accepted";
        return true;
    }

    internal void ClearSceneForWorldUnload()
    {
        this.sceneObservationId = null;
        this.sceneObservationGeneration = -1;
        this.sceneLocationName = null;
        this.sceneActorTileX = 0;
        this.sceneActorTileY = 0;
        this.sceneObservations.Close();
        this.pendingBodyProgramAdmissions.Clear();
        this.bodyProgramResults.Clear();
    }

    /// <summary>
    /// Invalidates opaque scene refs at a bridge lifecycle boundary without
    /// closing the observation store. A reconnect on the same loaded world may
    /// observe again, but it must never reuse refs from another generation.
    /// </summary>
    internal void ClearSceneForBridgeLifecycle()
    {
        this.sceneObservations.Close();
        this.sceneObservations = new SceneObservationStore();
        this.sceneObservationProjection = new SceneObservationProjection(this.sceneObservations);
        this.sceneObservationId = null;
        this.sceneObservationGeneration = -1;
        this.sceneLocationName = null;
        this.sceneActorTileX = 0;
        this.sceneActorTileY = 0;
        this.sceneMovementSequence++;
        this.pendingBodyProgramAdmissions.Clear();
        this.bodyProgramResults.Clear();
    }

    internal bool TryNavigationRead(long generation, BridgeEnvelope<BridgeNavigationReadRequest>? envelope, out BridgeEnvelope<BridgeNavigationReadResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "navigation_read_request", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }

        // `find_destination` is NOT read here any more: searching is text matching over a published name list and needs no
        // game thread, so the Host answers it from `TryDestinationIndex` (`design/adr/0014-thin-stardew-mod.md`). This
        // route serves the live world map, which does need the game thread.
        string operation = envelope!.Payload.Operation;
        if (operation != "inspect_world_map"
            || !this.capabilityPublicationProvider().CapabilitySet.AllowsReadOperation(operation))
        { reasonCode = "operation_not_available"; return false; }

        DerivedDestinationSet? set = this.navigationSetProvider();
        if (set is null) { reasonCode = "world_map_unavailable"; return false; }

        BridgeNavigationReadArgs args = envelope.Payload.Args;
        var context = new NavigationBindingContext(
            this.navigationRuntimeInstanceId,
            this.scope,
            set.Generation,
            ++this.navigationObservationSequence,
            DateTimeOffset.UtcNow);
        WorldMapProjection projection = new(this.navigationReferences);
        WorldMapProjectionResult result = args.NodeRef is not null && args.Cursor is null
            ? projection.ProjectNode(set, args.NodeRef, context)
            : args.Cursor is not null && args.NodeRef is null
                ? projection.ProjectCursor(set, args.Cursor, context)
                : args.NodeRef is null && args.Cursor is null
                    ? projection.ProjectRoot(set, context)
                    : WorldMapProjectionResult.Blocked("world_map_unavailable");
        BridgeNavigationReadResult payload = result.BlockedReason is null
            ? new BridgeNavigationReadResult(
                "succeeded",
                "world_map_observed",
                result.Entries!.Select(entry => new BridgeWorldMapEntry(
                    entry.Label,
                    entry.ContextLabel,
                    entry.NodeRef,
                    entry.Destination is null ? null : ToBridgeSelector(entry.Destination))).ToArray(),
                result.NextCursor)
            : new BridgeNavigationReadResult("blocked", result.BlockedReason, null, null);
        response = Reply("navigation_read_result", envelope.CorrelationId, payload);
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// One generation's flat destination name list, published so the Host can answer `find_destination` itself.
    ///
    /// <para>
    /// Deliberately not gated on a published capability, for the same reason the content-table and rectangle reads are
    /// not: the names are the world the actor already stands in, the route is still authenticated and owner-thread only,
    /// and the action policy is enforced where the model asks it (`stardew_find_destination`'s own readiness check). It
    /// creates no execution and no receipt. The answer is a refusal with `destination_index_too_large` rather than a
    /// partial list when the world holds more places than one frame states.
    /// </para>
    /// </summary>
    internal bool TryDestinationIndex(long generation, BridgeEnvelope<BridgeDestinationIndexRequest>? envelope, out BridgeEnvelope<BridgeDestinationIndexResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "destination_index_request", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }

        DerivedDestinationSet? set = this.navigationSetProvider();
        if (set is null) { reasonCode = "world_map_unavailable"; return false; }

        var context = new NavigationBindingContext(
            this.navigationRuntimeInstanceId,
            this.scope,
            set.Generation,
            ++this.navigationObservationSequence,
            DateTimeOffset.UtcNow);
        BridgeDestinationIndexResult payload = DestinationIndexPublication.Build(set, this.navigationReferences, context);
        response = Reply("destination_index_result", envelope!.CorrelationId, payload);
        reasonCode = "accepted";
        return true;
    }

    private static BridgeNavigationDestinationSelector ToBridgeSelector(NavigationDestinationSelector selector) =>
        new(selector.Kind, selector.Label, selector.Ref);

    internal void ClearNavigationForWorldUnload() => this.navigationReferences.ClearForWorldUnload();

    /// <summary>
    /// One content-table query, answered from the engine's own loaders on the game thread.
    ///
    /// <para>
    /// Deliberately not gated on a published capability: the answer is static game content, it creates no receipt and
    /// mutates nothing, and "what does a chicken cost" is a question a companion must be able to ask before any action
    /// of that family has been advertised. The route is still authenticated, still owner-thread-only, and still
    /// resolves its table name against the Mod's own registry, so an unknown name is a named refusal rather than a read.
    /// </para>
    /// </summary>
    internal bool TryDataQuery(long generation, BridgeEnvelope<BridgeDataQueryRequest>? envelope, out BridgeEnvelope<BridgeDataQueryResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "data_query_request", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }

        BridgeDataQueryResult payload = ContentDataQuery.Answer(envelope!.Payload.Table, envelope.Payload.Key);
        response = Reply("data_query_result", envelope.CorrelationId, payload);
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// One tile question of the actor's location, answered from the live world on the game thread - a rectangle, or the
    /// discrete points the caller named.
    ///
    /// <para>
    /// Read-only and receipt-free for the same reason the content-table query is: it mutates nothing, creates no
    /// execution, and "what is on these sixty tiles" is a question a plan has to be able to ask before it commits to a
    /// single till. It is deliberately not gated on a published capability - the facts are the world the actor already
    /// stands in, and a companion asked to till a strip needs the strip whether or not `till_soil` was advertised.
    /// </para>
    ///
    /// <para>
    /// WHICH SHAPE IS WHICH IS THE PARSER'S DECISION, not this one: `BridgeProtocol.TryDeserializeTileAreaRequest` admits
    /// exactly one of the two forms, so a payload that reaches here is one of them and neither shape can be answered for
    /// the other. A frame with neither form cannot come through the wire, and answering it as a zero-sided rectangle
    /// keeps that refusal named instead of throwing at the reader.
    /// </para>
    /// </summary>
    internal bool TryTileAreaQuery(long generation, BridgeEnvelope<BridgeTileAreaQueryRequest>? envelope, out BridgeEnvelope<BridgeTileAreaQueryResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "tile_area_request", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }

        BridgeTileAreaQueryRequest request = envelope!.Payload;
        BridgeTileAreaQueryResult answer;
        if (request.Cursor is { Length: > 0 } cursor)
            answer = TileAreaQuery.Resume(Game1.player, cursor, this.CurrentRevision);
        else if (request.Tiles is { Count: > 0 } points)
            answer = TileAreaQuery.AnswerTiles(Game1.player, points, this.CurrentRevision);
        else if (request is { X: int x, Y: int y, W: int w, H: int h })
            answer = TileAreaQuery.Answer(Game1.player, x, y, w, h, this.CurrentRevision);
        else
            answer = TileAreaQuery.AnswerTiles(Game1.player, tiles: null, this.CurrentRevision);
        response = Reply("tile_area_result", envelope.CorrelationId, answer);
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// One social question about another human player, answered from the live save on the game thread.
    ///
    /// <para>
    /// Read-only and receipt-free for the same reason the tile and content queries are: it mutates nothing, creates no
    /// execution and touches no NPC, so it is deliberately not gated on a published capability. `PLAYER_STATE_POLICY` files
    /// this channel `on_demand_only`, which is why the answer exists at all instead of riding on every snapshot row.
    /// </para>
    /// </summary>
    internal bool TryPlayerSocialQuery(long generation, BridgeEnvelope<BridgePlayerSocialQueryRequest>? envelope, out BridgeEnvelope<BridgePlayerSocialQueryResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "player_social_query_request", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }

        BridgePlayerSocialQueryResult answer = PlayerSocialQuery.Answer(Game1.player, envelope!.Payload.NpcName, this.CurrentRevision);
        response = Reply("player_social_query_result", envelope.CorrelationId, answer);
        reasonCode = "accepted";
        return true;
    }

    internal bool TryExecute(long generation, BridgeEnvelope<BridgeExecutionRequest>? envelope, out BridgeEnvelope<BridgeReceipt>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "execution_request", out reasonCode)) return false;
        BridgeExecutionRequest request = envelope!.Payload;
        if (!IsStructurallyValidExecutionRequest(request, out reasonCode)) return false;
        string fingerprint = ExecutionRequestFingerprint.Of(request);
        // Replays return a durable receipt but remain current bridge requests:
        // they must satisfy the same owner-thread, published-capability, revision,
        // and deadline gates before the ledger is consulted.
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        if (!this.capabilityPublicationProvider().CapabilitySet.AllowsExecutionAction(request.Action)) { reasonCode = "action_not_available"; return false; }
        if (!IsFreshExecutionRequest(request, out reasonCode)) return false;
        // A request the Mod is already HOLDING has no answer yet: the newest arrival owns the live
        // correlation (a caller that retried while the body was still held), and routing it again would mint
        // a second execution for one request. Checked before the replay caches, because a held request has
        // deliberately remembered none of them.
        if (this.heldExecutions.TryGetValue(request.RequestId, out HeldExecution? held))
        {
            this.heldExecutions[request.RequestId] = held with { Envelope = envelope!, Generation = generation };
            reasonCode = ExecutionManager.HeldRequestMarker;
            return true;
        }
        if (this.idempotency.TryGetValue(request.IdempotencyKey, out IdempotentExecution? existing))
        {
            if (existing.Fingerprint != fingerprint) { reasonCode = "idempotency_key_conflict"; return false; }
            if (!this.executions.TryGetReceipt(existing.RequestId, out LocalExecutionReceipt latest)) { reasonCode = "idempotency_receipt_unavailable"; return false; }
            if (!TryToBridgeReceipt(latest, out BridgeReceipt replayReceipt)) { reasonCode = "receipt_lineage_unavailable"; return false; }
            response = Reply("execution_receipt", envelope.CorrelationId, replayReceipt); reasonCode = "idempotent_replay"; return true;
        }
        IdempotentExecution? existingRequest = this.idempotency.Values.FirstOrDefault(candidate => candidate.RequestId == request.RequestId);
        if (existingRequest is not null)
        {
            if (existingRequest.Fingerprint != fingerprint) { reasonCode = "request_id_conflict"; return false; }
            if (!this.executions.TryGetReceipt(existingRequest.RequestId, out LocalExecutionReceipt latest)) { reasonCode = "idempotency_receipt_unavailable"; return false; }
            if (!TryToBridgeReceipt(latest, out BridgeReceipt replayReceipt)) { reasonCode = "receipt_lineage_unavailable"; return false; }
            response = Reply("execution_receipt", envelope.CorrelationId, replayReceipt); reasonCode = "idempotent_replay"; return true;
        }
        // ONE PREDICATE FOR THREE DECISIONS, AND A GESTURE IS NOT ONE OF THEM. Whether a replay can be answered from the
        // journal, whether a journal answer other than `receipt_not_found` is this request's refusal, and whether the
        // request is durably admitted before dispatch all read this one answer. Its population is the request's own
        // declared argument shape (`FarmhandCanonicalRequest.TryCreate`) INTERSECTED with
        // `FarmhandActionCatalog.ChangesTheWorld`, which is where the exemption carries its reason:
        // `ActionsThatChangeNothing` names the actions whose native call cannot change the world
        // (`express_emote`, `face_direction`), and the receipt funnel already answers a row it could not write for those
        // with `ignored=expression_changes_nothing` - the row buys replay convenience and nothing else.
        //
        // SO A GESTURE KEEPS NO DURABLE ROW, AND THAT IS SAFE FOR EXACTLY THE ACTIONS IN THAT LIST: re-executing such a
        // gesture after a crash IS replaying it - the balloon is the whole effect, and a second balloon is the same
        // visible outcome - while for every action that changes the world the journalled tuple is the only record that
        // the change happened, so it is still written, still read before dispatch, and still required. What a gesture
        // keeps: its receipt is minted, stored in the process ledger, published, and answers an idempotent retry with
        // `idempotent_replay`; the single-body admission is unchanged, because that is a live invariant (one body at a
        // time) and not a durable one.
        //
        // WHAT IT COSTS TO KEEP THE ROW: the journal is one app-global payload holding every record of the session, so
        // one gesture paid two whole-payload rewrites (admission, then terminal) on the game thread - measured
        // `round99`, 18.58 ms of an instant gesture's 18.58 ms at a 1.14 MB payload.
        bool durablyAdmitted = FarmhandCanonicalRequest.TryCreate(request, out _)
            && FarmhandActionCatalog.ChangesTheWorld(request.Action);
        string durableReason = "receipt_not_found";
        if (durablyAdmitted
            && this.executions.TryGetDurableAdmission(request.RequestId, request.IdempotencyKey, out FarmhandExecutionJournalRecord durableAdmission, out durableReason))
        {
            if (!MatchesDurableAdmission(request, durableAdmission))
            {
                reasonCode = "durable_execution_tuple_mismatch";
                return false;
            }
            if (durableAdmission.Receipt is not FarmhandExecutionReceipt durableReceipt)
            {
                reasonCode = "execution_recovery_pending";
                return false;
            }
            if (!TryToBridgeReceipt(
                    new LocalExecutionReceipt(
                        durableReceipt.ExecutionId,
                        durableReceipt.RequestId,
                        durableReceipt.State,
                        durableReceipt.ReasonCode,
                        durableReceipt.Revision,
                        durableReceipt.Evidence,
                        durableReceipt.ActionId,
                        durableReceipt.Observation),
                    out BridgeReceipt recoveredReceipt,
                    durableReceipt.ActionId))
            {
                reasonCode = "receipt_lineage_unavailable";
                return false;
            }
            response = Reply("execution_receipt", envelope.CorrelationId, recoveredReceipt);
            reasonCode = "durable_replay";
            return true;
        }
        else if (durablyAdmitted && durableReason != "receipt_not_found")
        {
            reasonCode = durableReason;
            return false;
        }

        string? executionId = durablyAdmitted
            ? Guid.NewGuid().ToString("N")
            : null;
        if (executionId is not null)
        {
            // Candidate admissions are durable; routing availability must be
            // proven before one is recorded so a handler mismatch never leaves
            // a pending admission that later replays as an unrecoverable tuple.
            if (!this.actionRouter.CanExecute(request.Action, out reasonCode))
                return false;
            bool admitted = request.Args.Destination is not null
                ? this.executions.TryAdmitNavigation(request, executionId, out reasonCode)
                : this.executions.TryAdmitCandidate(request, executionId, out reasonCode);
            if (!admitted)
                return false;
        }
        // Bind immutable request/action lineage before routing because a handler
        // may synchronously publish its first receipt.
        RememberIdempotency(request.IdempotencyKey, fingerprint, request.RequestId, request.Action);
        // Sample the native notice list across the dispatch. Anything the game posts
        // while a handler runs is the game's own account of what it just refused or
        // did ("Out of season.", "Inventory Full"), and this is the one synchronous
        // window that wraps every handler. The request is already authenticated and
        // owner-thread gated above, so this reads Game1 state where it is legal.
        IReadOnlyList<string> noticesBefore = NativeNoticeObserver.Capture();
        if (!this.actionRouter.TryRoute(request, this.executions, executionId, out LocalExecutionReceipt receipt, out reasonCode))
        {
            ForgetIdempotency(request.IdempotencyKey);
            return false;
        }
        // The admission PARKED this request for a transient body hold: it returned without starting anything,
        // so the Mod holds the request and answers it the moment the body frees. Nothing is remembered here:
        // this is a wait, not a dispatch, and the idempotency binding must not answer a replay with a receipt
        // that does not exist yet.
        if (receipt.State == ExecutionState.Accepted
            && string.Equals(receipt.ReasonCode, ExecutionManager.HeldRequestMarker, StringComparison.Ordinal))
        {
            this.heldExecutions[request.RequestId] = new HeldExecution(envelope!, generation);
            ForgetIdempotency(request.IdempotencyKey);
            reasonCode = ExecutionManager.HeldRequestMarker;
            return true;
        }
        string[] nativeNotices = NativeNoticeObserver.Delta(noticesBefore);
        if (nativeNotices.Length > 0)
        {
            // The handler already stored its receipt, and that stored record is the
            // replay authority, so the notices are folded into it rather than only
            // into this response: a replay must return the identical receipt.
            receipt = this.executions.AttachNativeNotices(receipt, nativeNotices);
        }
        if (this.executions.TryGetDurabilityFailureReason(request.RequestId, out string durabilityReason))
        {
            ForgetIdempotency(request.IdempotencyKey);
            reasonCode = durabilityReason;
            return false;
        }
        if (!TryToBridgeReceipt(receipt, out BridgeReceipt bridgeReceipt)) { reasonCode = "receipt_lineage_unavailable"; return false; }
        response = Reply("execution_receipt", envelope.CorrelationId, bridgeReceipt); reasonCode = "accepted"; return true;
    }

    /// <summary>
    /// Takes one response frame for a request the admission parked for a transient body hold, for the
    /// transport to deliver. The response is the dispatch's own receipt, or the named refusal the bounded
    /// wait ended in.
    /// </summary>
    internal bool TryDequeueHeldExecutionResponse(out long generation, out string json)
    {
        if (this.heldExecutionResponses.Count == 0)
        {
            generation = 0;
            json = string.Empty;
            return false;
        }
        (generation, json) = this.heldExecutionResponses.Dequeue();
        return true;
    }

    /// <summary>
    /// Answers one request the bridge parked: either it dispatches it now, or it answers it with the refusal
    /// the bounded wait ended in. Called from the execution pump, on the game thread, once per parked request
    /// per tick.
    /// </summary>
    private void ResolveHeldRequest(string requestId, HeldRequestRefusal? refusal)
    {
        if (!this.heldExecutions.Remove(requestId, out HeldExecution? held))
            return;
        if (refusal is not null)
        {
            // A WAIT IS NOT AN OUTCOME. Nothing was dispatched, so this request has no execution state to publish: it
            // never started, and the identity it would run under has minted no receipt. The pending request is answered
            // on the bridge's refusal channel (`bridge_rejected:<hold code>`) - the same answer every other
            // pre-dispatch refusal gives, and the one the Host reads as proof that no write happened - instead of with a
            // `rejected` receipt.
            //
            // WHY THAT MATTERS, MEASURED TWICE. A receipt is a statement about an EXECUTION, and publishing one here
            // claimed a terminal for an execution whose only artifact would be that terminal. The same request could
            // still be dispatched afterwards (the Host re-issues it once the remedy says nothing was started, or the
            // pump catches the body as it frees), and its real `succeeded` then arrived for an executionId the Host had
            // already settled: `round66` ended that way at revision 840, and `round73` repeated it at 252 s with the
            // identical pair - `rejected/waiting_for_body:body_owned_by_movement`, then `succeeded/weeds_cut` 1.4 s
            // later under one executionId - and the Host's receipt-order audit ended the session with
            // `execution_receipt_replay_rejected:terminal_state_rewritten`. The Host was right; the receipt was the lie.
            //
            // The hold's evidence has no field on the refusal channel, and that is the whole price of this: the code
            // survives (it is derived from the owner code, so `waiting_for_body:body_owned_by_movement` still names what
            // held the request) and the host's own remedy turns it into "re-issue the same request".
            this.EnqueueHeldExecutionResponse(held, this.CreateError(held.Envelope.CorrelationId, refusal.ReasonCode));
            return;
        }
        // The body is free: the request is dispatched through the path it arrived on, so the freshness,
        // deadline, capability, routing and admission checks all run again at THIS moment. Nothing is
        // replayed and nothing is relaxed - the action had not started.
        //
        // Its freshness basis is re-based to the world as it is NOW. The action never started, so waiting is not a
        // replay - and the alternative is exactly what the hold gate's first live run showed: a parked follow-up came
        // back `stale_snapshot` because the revision it carried had moved on while it waited (measured 2026-10-20, 475 ms
        // in flight). The checks still run at this moment; they run against the revision the world has.
        BridgeEnvelope<BridgeExecutionRequest> rebased = held.Envelope with
        {
            Payload = held.Envelope.Payload with { ExpectedRevision = this.executions.Revision },
        };
        if (!this.TryExecute(held.Generation, rebased, out BridgeEnvelope<BridgeReceipt>? response, out string reasonCode)
            || response is null)
        {
            // The body went back to being held between this park resolving and the dispatch, so the admission parked it
            // AGAIN and answered with the marker. That is not a failure to report: the request is still being waited on,
            // and this bridge keeps owning it until a later tick dispatches it - or until the bounded window passes,
            // which answers the SAME hold as a refusal (never as a receipt: nothing was started, so there is no execution
            // state to state). Measured 2026-10-20 (the hold gate): answering the marker here surfaced to the Host as
            // `bridge_rejected:held_awaiting_actionability`.
            if (string.Equals(reasonCode, ExecutionManager.HeldRequestMarker, StringComparison.Ordinal))
            {
                this.heldExecutions[requestId] = held;
                return;
            }
            this.EnqueueHeldExecutionResponse(held, this.CreateError(held.Envelope.CorrelationId, reasonCode));
            return;
        }
        // The answer is the receipt the ledger STORED, which is the one its publish funnel already sent and
        // the one a replay returns: the held_ms annotation can replace the handler's own copy, and a response
        // that differed from the published fact would be refused by the Host's receipt-order audit.
        if (this.executions.TryGetReceipt(requestId, out LocalExecutionReceipt stored)
            && TryToBridgeReceipt(stored, out BridgeReceipt storedReceipt, held.Envelope.Payload.Action))
        {
            this.EnqueueHeldExecutionResponse(held, Reply("execution_receipt", held.Envelope.CorrelationId, storedReceipt));
            return;
        }
        this.EnqueueHeldExecutionResponse(held, response);
    }

    /// <summary>Serializes one answer to a held request onto the transport's delivery queue.</summary>
    private void EnqueueHeldExecutionResponse<T>(HeldExecution held, BridgeEnvelope<T> response)
    {
        if (BridgeProtocol.TrySerialize(response, out string json, out _))
            this.heldExecutionResponses.Enqueue((held.Generation, json));
    }

    /// <summary>
    /// Authenticated read-only exact receipt recovery. The query carries only
    /// the original dispatch tuple (requestId, idempotencyKey) because the Host
    /// may not yet know the Mod-generated executionId when the first response or
    /// a terminal receipt was lost. It never routes an action, never creates an
    /// execution, never cancels, never changes revision, never publishes a
    /// receipt callback, and does not require current capability, revision, or
    /// deadline. It fails closed in frozen order: authenticated current
    /// generation -> exact envelope/scope/timestamp -> game thread -> exact
    /// {requestId,idempotencyKey} -> durable ledger receipt lookup. The bounded
    /// idempotency cache is consulted only as an identity cross-check while its
    /// binding is still remembered; an evicted binding never hides a terminal
    /// receipt that the action-owned ledger still holds.
    /// </summary>
    internal bool TryQueryExecutionReceipt(
        long generation,
        BridgeEnvelope<BridgeExecutionReceiptQuery>? envelope,
        out BridgeEnvelope<BridgeReceipt>? response,
        out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "execution_receipt_query", out reasonCode)) return false;
        // Historical read-only recovery is still a current bridge request: it
        // satisfies the same owner-thread gate as execution and cancel requests
        // before any ledger state is consulted.
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        BridgeExecutionReceiptQuery query = envelope!.Payload;
        if (!BridgeProtocol.IsOpaqueId(query.RequestId) || !BridgeProtocol.IsOpaqueId(query.IdempotencyKey))
        { reasonCode = "invalid_execution_receipt_query"; return false; }
        // The exact tuple is verified only while the immutable binding is still
        // remembered. Eviction is not lineage loss: the ledger receipt owns
        // requestId and actionId independently of this bounded cache.
        if (this.idempotency.TryGetValue(query.IdempotencyKey, out IdempotentExecution? binding)
            && !string.Equals(binding.RequestId, query.RequestId, StringComparison.Ordinal))
        { reasonCode = "idempotency_key_conflict"; return false; }
        if (this.executions.TryGetDurableReceipt(query.RequestId, query.IdempotencyKey, out LocalExecutionReceipt durableReceipt, out reasonCode))
        {
            if (!TryToBridgeReceipt(durableReceipt, out BridgeReceipt durableBridgeReceipt, durableReceipt.ActionId))
            { reasonCode = "receipt_lineage_unavailable"; return false; }
            response = Reply("execution_receipt", envelope.CorrelationId, durableBridgeReceipt);
            reasonCode = "accepted";
            return true;
        }
        if (this.executions.TryGetDurabilityFailureReason(query.RequestId, out string durabilityReason))
        {
            reasonCode = durabilityReason;
            return false;
        }
        if (!this.executions.TryGetReceipt(query.RequestId, out LocalExecutionReceipt receipt)
            || !string.Equals(receipt.RequestId, query.RequestId, StringComparison.Ordinal))
        {
            // The receipt is unknown. A requestId still bound under a different
            // remembered key is an identity conflict, never a silent read.
            bool requestBoundElsewhere = this.idempotency.Values.Any(candidate =>
                string.Equals(candidate.RequestId, query.RequestId, StringComparison.Ordinal));
            reasonCode = requestBoundElsewhere ? "idempotency_key_conflict" : "receipt_not_found";
            return false;
        }
        // Solicited read-only response correlated to the query envelope. No
        // RememberIdempotency, no route, no cancel, no callback, no revision.
        if (!TryToBridgeReceipt(receipt, out BridgeReceipt bridgeReceipt))
        { reasonCode = "receipt_lineage_unavailable"; return false; }
        response = Reply("execution_receipt", envelope.CorrelationId, bridgeReceipt);
        reasonCode = "accepted";
        return true;
    }


    /// <summary>
    /// Authenticated durable accept/reject of one Body Program candidate. The
    /// Mod-owned journal authority is the only admission: success means the
    /// canonical program was persisted before this reply, not that its nodes
    /// have run.
    /// </summary>
    internal bool TryProgramSubmit(long generation, BridgeEnvelope<ActionProgramCandidate>? envelope, out BridgeEnvelope<BridgeBodyProgramSubmitResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "program_submit", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        if (this.bodyProgramAuthority is null) { reasonCode = this.bodyProgramUnavailableReason ?? "body_program_unavailable"; return false; }
        BodyProgramSubmitResult result = this.bodyProgramAuthority.Submit(envelope!.Payload, this.EnabledBodyProgramActionIds());
        response = Reply("program_submit_result", envelope.CorrelationId,
            new BridgeBodyProgramSubmitResult(ToWire(result.Code), ToBridgeVerification(result.Verification), ToBridgeSnapshot(result.Snapshot)));
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// Authenticated read-only query of the Mod journal authority: one program by id, or its newest programs when the
    /// caller names none.
    /// </summary>
    internal bool TryProgramStatus(long generation, BridgeEnvelope<BridgeBodyProgramStatusRequest>? envelope, out BridgeEnvelope<BridgeBodyProgramStatusResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "program_status", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        if (this.bodyProgramAuthority is null) { reasonCode = this.bodyProgramUnavailableReason ?? "body_program_unavailable"; return false; }
        BodyProgramStatusResult result = this.bodyProgramAuthority.Status(envelope!.Payload.ProgramId);
        response = Reply("program_status_result", envelope.CorrelationId,
            new BridgeBodyProgramStatusResult(ToWire(result.Code), ToBridgeSnapshot(result.Snapshot),
                result.Programs is { } programs ? programs.Select(program => ToBridgeSnapshot(program)!).ToArray() : null, result.ProgramCount));
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// Authenticated cancellation of one program, fenced by the caller's STOP epoch.
    ///
    /// <para>
    /// This is the last mile of "the player speaks and the work stops". The authority has had `TryStop` since the journal
    /// was written - it cancels every non-terminal node and releases each node's claim - but nothing on the bridge called
    /// it, so a Body Program could not be interrupted from outside the Mod at all: `stardew_stop_action` binds to the
    /// flat single-step execution and answers `no_active_execution` while a program runs.
    /// </para>
    /// <para>
    /// Batched with STATUS deliberately, not with submit: both are addressed to one existing program and neither creates
    /// one, so a stopped program is answered the same way a queried one is - with its own snapshot, which is where the
    /// caller reads the `Cancelled` state back.
    /// </para>
    /// </summary>
    internal bool TryProgramStop(long generation, BridgeEnvelope<BridgeBodyProgramStopRequest>? envelope, out BridgeEnvelope<BridgeBodyProgramStopResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "program_stop", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        if (this.bodyProgramAuthority is null) { reasonCode = this.bodyProgramUnavailableReason ?? "body_program_unavailable"; return false; }
        BridgeBodyProgramStopRequest request = envelope!.Payload;
        BodyProgramControllerResult<BodyProgramStatusSnapshot> result = this.bodyProgramAuthority.TryStop(request.ProgramId, request.StopEpoch);
        response = Reply("program_stop_result", envelope.CorrelationId,
            new BridgeBodyProgramStopResult(ToWire(result.Code), result.IsSuccess ? ToBridgeSnapshot(result.Value!) : null));
        reasonCode = "accepted";
        return true;
    }

    internal bool TryReprioritizeProgram(long generation, BridgeEnvelope<BridgeBodyProgramReprioritizeRequest>? envelope, out BridgeEnvelope<BridgeBodyProgramReprioritizeResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "program_reprioritize", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        if (this.bodyProgramAuthority is null) { reasonCode = this.bodyProgramUnavailableReason ?? "body_program_unavailable"; return false; }
        BridgeBodyProgramReprioritizeRequest request = envelope!.Payload;
        BodyProgramPriority priority = request.Priority switch
        {
            "background" => BodyProgramPriority.Background,
            "normal" => BodyProgramPriority.Normal,
            "foreground" => BodyProgramPriority.Foreground,
            _ => (BodyProgramPriority)(-1),
        };
        BodyProgramControllerResult<BodyProgramStatusSnapshot> result = this.bodyProgramAuthority.TryReprioritize(request.ProgramId, priority);
        response = Reply("program_reprioritize_result", envelope.CorrelationId,
            new BridgeBodyProgramReprioritizeResult(ToWire(result.Code), result.IsSuccess ? ToBridgeSnapshot(result.Value!) : null));
        reasonCode = "accepted";
        return true;
    }

    /// <summary>Authenticated read-only cursor-addressed event projection from the Mod journal authority.</summary>
    internal bool TryProgramEvents(long generation, BridgeEnvelope<BridgeBodyProgramEventsRequest>? envelope, out BridgeEnvelope<BridgeBodyProgramEventsResult>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "program_events", out reasonCode)) return false;
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        if (this.bodyProgramAuthority is null) { reasonCode = this.bodyProgramUnavailableReason ?? "body_program_unavailable"; return false; }
        BridgeBodyProgramEventsRequest request = envelope!.Payload;
        BodyProgramEventsResult result = this.bodyProgramAuthority.Events(request.ProgramId, request.Cursor, request.PageSize);
        response = Reply("program_events_result", envelope.CorrelationId,
            new BridgeBodyProgramEventsResult(result.ProgramId, ToWire(result.Code), result.Events.Select(ToBridgeEvent).ToArray(), result.NextCursor, result.HighWater));
        reasonCode = "accepted";
        return true;
    }

    private IReadOnlySet<string> EnabledBodyProgramActionIds()
    {
        IReadOnlyList<string> enabled = this.capabilityPublicationProvider().EnabledActionIds;
        return enabled is IReadOnlySet<string> set ? set : new HashSet<string>(enabled, StringComparer.Ordinal);
    }

    /// <summary>Publishes one complete newer availability replacement for this authenticated generation.</summary>
    internal bool TryCreateBodyNodeAdmissionChallenge(long generation, NodeAdmissionChallenge challenge, string correlationId, out string json)
    {
        json = string.Empty;
        if (!IsAuthenticated(generation, out _)
            || challenge is null
            || !BridgeProtocol.IsOpaqueId(correlationId)) return false;
        return BridgeProtocol.TrySerialize(Reply("body_node_admission_challenge", correlationId, BridgeProtocol.ProjectBodyNodeAdmissionChallenge(challenge)), out json, out _);
    }

    internal bool TryDepositBodyNodeAdmissionResult(long generation, BridgeEnvelope<BodyNodeAdmissionResult>? envelope, out string reasonCode)
    {
        reasonCode = "invalid_body_node_admission";
        if (!IsAuthenticated(generation, out reasonCode))
            return false;
        if (this.pipeBridge is null || this.pipeBridge.CurrentGeneration != generation)
        {
            reasonCode = "unauthenticated";
            return false;
        }
        if (!IsValidEnvelope(envelope, "body_node_admission_result", out reasonCode)
            || !BridgeProtocol.IsOpaqueId(envelope!.CorrelationId))
            return false;
        return this.TryDepositResult(generation, envelope.CorrelationId, envelope.Payload, out reasonCode);
    }

    string? IBodyProgramAdmissionTransport.Send(NodeAdmissionChallenge challenge)
    {
        // Every failure below used to return silently, and the consequence was measured on 2026-10-25: twenty-two nodes
        // sat in `AwaitingHostAdmission`, the Host received zero challenges, and nothing anywhere said why. The
        // companion diagnosed it from the outside - "the door action keeps sitting in awaiting_host_admission ... The
        // host isn't processing new actions" - while four separate return points inside this method were dropping the
        // frame without a word.
        //
        // They now return WHY. A challenge that never left this process is a node no Host answer can ever arrive for, so
        // the pump settles that node `rejected/<code>` instead of leaving it awaiting for ever (measured `round73`:
        // `send_skipped; reason=enqueue_failed; program=plan_311; node=n15`, a node dropped in silence).
        if (challenge is null)
        {
            this.Diagnose("send_skipped;reason=no_challenge");
            return "no_challenge";
        }

        if (!IsAuthenticated(this.authenticatedGeneration, out _) || this.pipeBridge is null)
        {
            this.Diagnose($"send_skipped;reason=not_authenticated_or_no_pipe;program={challenge.ProgramId};node={challenge.NodeId}");
            return "admission_not_delivered";
        }

        string correlationId = Guid.NewGuid().ToString("N");
        if (!TryCreateBodyNodeAdmissionChallenge(this.authenticatedGeneration, challenge, correlationId, out string json))
        {
            this.Diagnose($"send_skipped;reason=challenge_not_serialisable;program={challenge.ProgramId};node={challenge.NodeId}");
            return "challenge_not_serialisable";
        }

        this.pendingBodyProgramAdmissions[(challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt)] = correlationId;
        if (!this.pipeBridge.TryEnqueueOutbound(this.authenticatedGeneration, json))
        {
            this.pendingBodyProgramAdmissions.Remove((challenge.ProgramId, challenge.NodeId, challenge.NodeAttempt, challenge.AdmissionAttempt));
            this.Diagnose($"send_skipped;reason=enqueue_failed;program={challenge.ProgramId};node={challenge.NodeId}");
            return "enqueue_failed";
        }

        this.Diagnose($"sent;program={challenge.ProgramId};node={challenge.NodeId};attempt={challenge.NodeAttempt}");
        return null;
    }

    BodyNodeAdmissionResult? IBodyProgramAdmissionTransport.TryTakeResult(string programId, string nodeId, int nodeAttempt, int admissionAttempt)
    {
        (string ProgramId, string NodeId, int NodeAttempt, int AdmissionAttempt) key = (programId, nodeId, nodeAttempt, admissionAttempt);
        if (!this.pendingBodyProgramAdmissions.TryGetValue(key, out _)
            || !this.bodyProgramResults.Remove(key, out BodyNodeAdmissionResult? result))
            return null;
        this.pendingBodyProgramAdmissions.Remove(key);
        return result;
    }

    /// <summary>
    /// The generation of the authenticated attachment this session is currently speaking through, or -1 while no
    /// attachment is authenticated. It is the same field every outbound frame is already stamped with, so a reader
    /// cannot see one attachment while the frames go out on another.
    /// </summary>
    long IBodyProgramAdmissionTransport.AttachmentGeneration => this.authenticatedGeneration;

    private readonly Dictionary<(string ProgramId, string NodeId, int NodeAttempt, int AdmissionAttempt), string> pendingBodyProgramAdmissions = new();
    private readonly Dictionary<(string ProgramId, string NodeId, int NodeAttempt, int AdmissionAttempt), BodyNodeAdmissionResult> bodyProgramResults = new();

    private bool TryDepositResult(long generation, string correlationId, BodyNodeAdmissionResult result, out string reasonCode)
    {
        reasonCode = "invalid_body_node_admission";
        if (!IsAuthenticated(generation, out reasonCode) || result is null) return false;
        (string ProgramId, string NodeId, int NodeAttempt, int AdmissionAttempt) key = result switch
        {
            BodyNodeAdmissionGrantedResult granted => (granted.Grant.ProgramId, granted.Grant.NodeId, granted.Grant.NodeAttempt, granted.Grant.AdmissionAttempt),
            BodyNodeAdmissionRejectedResult rejected => (rejected.Challenge.ProgramId, rejected.Challenge.NodeId, rejected.Challenge.NodeAttempt, rejected.Challenge.AdmissionAttempt),
            BodyNodeAdmissionUnavailableResult unavailable => (unavailable.Challenge.ProgramId, unavailable.Challenge.NodeId, unavailable.Challenge.NodeAttempt, unavailable.Challenge.AdmissionAttempt),
            _ => default,
        };
        if (string.IsNullOrEmpty(key.ProgramId)
            || !this.pendingBodyProgramAdmissions.TryGetValue(key, out string? expectedCorrelation)
            || !FixedEquals(expectedCorrelation, correlationId))
        {
            reasonCode = "body_node_admission_correlation_mismatch";
            return false;
        }
        if (this.bodyProgramResults.ContainsKey(key))
        {
            reasonCode = "body_node_admission_duplicate";
            return false;
        }
        this.bodyProgramResults[key] = result;
        reasonCode = "accepted";
        return true;
    }

    internal bool TryCreateCatalogUpdate(long generation, long previouslyPublishedRevision, string correlationId, out string json)
    {
        json = string.Empty;
        FarmhandCapabilityPublication publication = this.capabilityPublicationProvider();
        if (!IsAuthenticated(generation, out _)
            || publication.CapabilityRevision <= previouslyPublishedRevision
            || !BridgeProtocol.IsOpaqueId(correlationId))
            return false;
        return BridgeProtocol.TrySerialize(Reply("catalog_update", correlationId,
              new BridgeCatalogUpdate(FarmhandActionSurfacePublication.CatalogRevision,
                  new FarmhandPolicyIdentityWire(publication.PolicyIdentity.Value, publication.CapabilityRevision),
                 publication.EnabledActionIds)), out json, out _);
    }

    internal long CurrentCatalogRevision => this.capabilityPublicationProvider().CapabilityRevision;

    internal bool TryCreateReceiptEvent(long generation, LocalExecutionReceipt receipt, out string json)
    {
        json = string.Empty;
        return IsAuthenticated(generation, out _)
            && TryToBridgeReceipt(receipt, out BridgeReceipt bridgeReceipt)
            && BridgeProtocol.TrySerialize(Reply("execution_receipt", receipt.RequestId, bridgeReceipt), out json, out _);
    }

    /// <summary>
    /// Whether a world fact submitted right now would leave on the
    /// authenticated bridge generation. A producer that has to MUTATE the world
    /// to observe something (the native dialogue pager is the only one today)
    /// checks this first, so it never runs a native side effect whose resulting
    /// fact could not be reported.
    /// </summary>
    internal bool CanPublishWorldFact =>
        this.authenticatedGeneration >= 0
        && (this.outboundSink is not null
            || (this.pipeBridge is not null && this.pipeBridge.CurrentGeneration == this.authenticatedGeneration));

    internal bool TryCreateWorldFactEvent(BridgeWorldFact fact)
    {
        if (fact is null
            || !BridgeProtocol.IsOpaqueId(fact.EventId)
            || !BridgeProtocol.IsOpaqueId(fact.SourceEventId)
            || string.IsNullOrWhiteSpace(fact.Kind)
            || fact.ObservedTick < 0
            || fact.Revision < 0)
        {
            return false;
        }

        long generation = this.authenticatedGeneration;
        if (generation < 0)
            return false;

        if (this.pipeBridge is not null && this.pipeBridge.CurrentGeneration != generation)
            return false;

        BridgeEnvelope<BridgeWorldFact> envelope = Reply("world_fact", fact.EventId, fact);
        if (!BridgeProtocol.TrySerialize(envelope, out string json, out _))
            return false;

        if (this.outboundSink is not null)
            return this.outboundSink(generation, json);

        if (this.pipeBridge is not null)
            return this.pipeBridge.TryEnqueueOutbound(generation, json);

        return false;
    }

    internal bool TryCreateWorldFactEvent(long generation, BridgeWorldFact fact, string correlationId, out string json)
    {
        json = string.Empty;
        if (!IsAuthenticated(generation, out _)
            || fact is null
            || !BridgeProtocol.IsOpaqueId(correlationId)
            || !BridgeProtocol.IsOpaqueId(fact.EventId)
            || !BridgeProtocol.IsOpaqueId(fact.SourceEventId)
            || string.IsNullOrWhiteSpace(fact.Kind)
            || fact.ObservedTick < 0
            || fact.Revision < 0)
        {
            return false;
        }

        BridgeEnvelope<BridgeWorldFact> envelope = Reply("world_fact", correlationId, fact);
        return BridgeProtocol.TrySerialize(envelope, out json, out _);
    }

    internal bool TryCreateWorldFactEvent(long generation, BridgeWorldFact fact, out string json)
        => this.TryCreateWorldFactEvent(generation, fact, fact.EventId, out json);

    internal bool TryCreateSemanticEvent(long generation, string kind, string correlationId, string reasonCode, out string json)
    {
        json = string.Empty;
        if (!IsAuthenticated(generation, out _) || !BridgeProtocol.IsOpaqueId(correlationId) || !BridgeProtocol.IsReasonCode(reasonCode)) return false;
        // One field, from the projection that names it - never the whole world: asking `CreateBridgeSnapshot()` walked
        // every radar source and minted a SHA-256 id per target on the game thread to read `ActiveExecution` and nothing
        // else. No body trace is published: the executor states outcomes, not the steps it took to reach them, so this
        // event carries the active execution and nothing about the body's own path.
        BridgeActiveExecution? active = this.executions.DescribeActiveExecution();
        return BridgeProtocol.TrySerialize(Reply("semantic_event", correlationId, new BridgeSemanticEvent(kind, this.executions.Revision, active, reasonCode)), out json, out _);
    }

    internal bool TryCreatePlayerControlEvent(long generation, BridgePlayerControlFact control, string correlationId, out string json)
    {
        json = string.Empty;
        if (!IsAuthenticated(generation, out _)
            || !BridgeProtocol.IsOpaqueId(correlationId)
            || control.Kind is not (PlayerControlProtocol.PlayerInput or PlayerControlProtocol.StopAll)
            || !BridgeProtocol.IsOpaqueId(control.ControlId)
            || !BridgeProtocol.IsOpaqueId(control.SourceEventId)
            || !BridgeProtocol.IsOpaqueId(control.IssuerPlayerId)
            || control.Locale.Length is < 2 or > 64
            || (control.Kind == PlayerControlProtocol.PlayerInput && (string.IsNullOrWhiteSpace(control.Text) || control.Text.Length > PlayerControlProtocol.MaximumTextLength))
            || (control.Kind == PlayerControlProtocol.StopAll && control.Text is not null))
            return false;
        if (this.pendingPlayerControls.ContainsKey(control.ControlId)
            || this.pendingPlayerControls.Count >= MaximumPendingPlayerControls)
            return false;
        BridgeActiveExecution? active = this.executions.DescribeActiveExecution();
        if (!BridgeProtocol.TrySerialize(Reply("semantic_event", correlationId,
            new BridgeSemanticEvent(control.Kind, this.executions.Revision, active, "player_control", PlayerControl: control)), out json, out _))
            return false;
        this.pendingPlayerControls.Add(control.ControlId, control.SourceEventId);
        return true;
    }

    /// <summary>
    /// Removes a reservation only when its frame could not enter this same
    /// authenticated connection's outbound queue. Writer completion is not an
    /// admission failure and remains pending because it may have reached Host.
    /// </summary>
    internal bool TryAbandonPlayerControl(long generation, string controlId, string sourceEventId)
    {
        return IsAuthenticated(generation, out _)
            && BridgeProtocol.IsOpaqueId(controlId)
            && BridgeProtocol.IsOpaqueId(sourceEventId)
            && this.pendingPlayerControls.TryGetValue(controlId, out string? pendingSourceEventId)
            && FixedEquals(pendingSourceEventId, sourceEventId)
            && this.pendingPlayerControls.Remove(controlId);
    }

    internal bool TryAcceptPlayerControlReceipt(
        long generation,
        BridgeEnvelope<BridgePlayerControlReceipt>? envelope,
        out string reasonCode)
    {
        if (!IsAuthenticated(generation, out reasonCode)
            || !IsValidEnvelope(envelope, "player_control_receipt", out reasonCode))
            return false;
        BridgePlayerControlReceipt receipt = envelope!.Payload;
        if (receipt.Status != "accepted"
            || !BridgeProtocol.IsOpaqueId(receipt.ControlId)
            || !BridgeProtocol.IsOpaqueId(receipt.SourceEventId)
            || !this.pendingPlayerControls.TryGetValue(receipt.ControlId, out string? sourceEventId)
            || !FixedEquals(sourceEventId, receipt.SourceEventId))
        {
            reasonCode = "invalid_player_control_receipt";
            return false;
        }
        this.pendingPlayerControls.Remove(receipt.ControlId);
        reasonCode = "accepted";
        return true;
    }

    internal bool TryCreateStopBodySettledEvent(long generation, BridgeStopObservation observation, string correlationId, out string json)
    {
        json = string.Empty;
        if (!IsAuthenticated(generation, out _)
            || !BridgeProtocol.IsOpaqueId(correlationId)
            || observation.Kind != "body_settled"
            || !BridgeProtocol.IsOpaqueId(observation.StopId)
            || !BridgeProtocol.IsOpaqueId(observation.SourceEventId)
            || observation.Epoch < 1)
            return false;
        if (this.executions.DescribeActiveExecution() is not null)
            return false;
        return BridgeProtocol.TrySerialize(Reply("semantic_event", correlationId,
            new BridgeSemanticEvent("body_settled", this.executions.Revision, null, "stop_body_settled", StopObservation: observation)), out json, out _);
    }

    internal bool TryCreateLifecycleEvent(long generation, string state, string correlationId, string reasonCode, out string json)
    {
        json = string.Empty;
        if (!IsAuthenticated(generation, out _) || !BridgeProtocol.IsOpaqueId(correlationId) || !BridgeProtocol.IsReasonCode(reasonCode) || state is not ("connected" or "disconnected" or "world_unavailable")) return false;
        return BridgeProtocol.TrySerialize(Reply("lifecycle", correlationId, new BridgeLifecycle(state, reasonCode)), out json, out _);
    }

    internal void AdvancePresentationEpoch() => this.presentationEpoch++;

    internal bool TryPresentCompanionText(
        long generation,
        BridgeEnvelope<BridgeCompanionPresentationRequest>? envelope,
        Func<BridgeCompanionPresentationRequest, bool> present,
        out BridgeEnvelope<BridgeCompanionPresentationReceipt>? response,
        out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "companion_presentation_request", out reasonCode)) return false;
        BridgeCompanionPresentationRequest request = envelope!.Payload;
        string fingerprint = $"{request.SourceEventId}\n{request.Text}\n{request.Locale}\n{request.PresentationEpoch}";
        if (this.presentations.TryGetValue(request.ExpressionId, out IdempotentPresentation? existing))
        {
            if (existing.Fingerprint != fingerprint) { reasonCode = "companion_presentation_expression_conflict"; return false; }
            if (existing.Receipt is null)
            {
                // The sender was unavailable or threw after possibly emitting
                // native chat. Replay must preserve that terminal failure, not
                // acknowledge a presentation that never succeeded.
                reasonCode = existing.ReasonCode;
                return false;
            }
            response = Reply("companion_presentation_receipt", envelope.CorrelationId, existing.Receipt);
            reasonCode = "companion_presentation_replay";
            return true;
        }
        if (!TryNamePresentationRefusal(request, out reasonCode)) return false;
        // Terminalize before the native side effect. A throwing sender can have
        // sent chat before reporting failure; replay must never send twice.
        this.presentations.Add(request.ExpressionId, new(fingerprint, null, "companion_presentation_send_failed"));
        try
        {
            if (!present(request))
            {
                this.presentations[request.ExpressionId] = new(fingerprint, null, "companion_presentation_target_unavailable");
                reasonCode = "companion_presentation_target_unavailable";
                return false;
            }
        }
        catch
        {
            reasonCode = "companion_presentation_send_failed";
            return false;
        }
        BridgeCompanionPresentationReceipt receipt = new(request.ExpressionId, this.presentationEpoch);
        this.presentations[request.ExpressionId] = new(fingerprint, receipt, "accepted");
        response = Reply("companion_presentation_receipt", envelope.CorrelationId, receipt);
        reasonCode = "accepted";
        return true;
    }

    internal bool TryPresentSystemNotice(
        long generation,
        BridgeEnvelope<BridgeSystemNoticeRequest>? envelope,
        Func<BridgeSystemNoticeRequest, bool> present,
        out BridgeEnvelope<BridgeSystemNoticeReceipt>? response,
        out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "system_notice_request", out reasonCode)) return false;
        BridgeSystemNoticeRequest request = envelope!.Payload;
        string fingerprint = $"{request.Key}\n{request.Text}\n{request.Locale}";
        if (this.systemNotices.TryGetValue(request.NoticeId, out IdempotentSystemNotice? existing))
        {
            if (existing.Fingerprint != fingerprint) { reasonCode = "system_notice_conflict"; return false; }
            if (existing.Receipt is null) { reasonCode = existing.ReasonCode; return false; }
            response = Reply("system_notice_receipt", envelope.CorrelationId, existing.Receipt);
            reasonCode = "system_notice_replay";
            return true;
        }
        if (!TryCurrentPresentationLocale(out string locale)
            || !BridgeProtocol.IsOpaqueId(request.NoticeId)
            || !IsValidSystemNoticeCopy(request, locale))
        { reasonCode = "invalid_system_notice"; return false; }
        // Terminalize before calling native chat: sender exceptions can happen
        // after their side effect, so replays must retain this failure.
        this.systemNotices.Add(request.NoticeId, new(fingerprint, null, "system_notice_send_failed"));
        try
        {
            if (!present(request))
            {
                this.systemNotices[request.NoticeId] = new(fingerprint, null, "system_notice_target_unavailable");
                reasonCode = "system_notice_target_unavailable";
                return false;
            }
        }
        catch
        {
            reasonCode = "system_notice_send_failed";
            return false;
        }
        BridgeSystemNoticeReceipt receipt = new(request.NoticeId, this.executions.Revision);
        this.systemNotices[request.NoticeId] = new(fingerprint, receipt, "accepted");
        response = Reply("system_notice_receipt", envelope.CorrelationId, receipt);
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// Validates, orders and relays one companion status frame, or names why it is not a fact.
    ///
    /// <para>
    /// THREE RULES, EACH ABLE TO REFUSE ON ITS OWN. The frame must be well formed against the closed state/reason
    /// vocabulary the Player Host also enforces; its identity must be idempotent, so a transport replay is answered with
    /// the receipt the first delivery produced instead of being relayed again; and its sequence must advance inside the
    /// authenticated generation it arrived on, so a frame that overtakes an older one cannot draw the past.
    /// </para>
    /// </summary>
    internal bool TryPresentCompanionStatus(
        long generation,
        BridgeEnvelope<BridgeCompanionStatusRequest>? envelope,
        Func<BridgeCompanionStatusRequest, long, bool> present,
        out string reasonCode)
    {
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "companion_status_request", out reasonCode)) return false;
        BridgeCompanionStatusRequest request = envelope!.Payload;
        string fingerprint = $"{request.Sequence}\n{request.State}\n{request.ReasonKey}\n{request.TtlMs}";
        if (this.companionStatuses.TryGetValue(request.StatusId, out IdempotentCompanionStatus? existing))
        {
            if (existing.Fingerprint != fingerprint) { reasonCode = "companion_status_conflict"; return false; }
            // A replay already reached the player under this identity, so it is answered as done rather than relayed
            // twice - and an identity whose first delivery failed keeps that failure, exactly as the notice ledger does.
            reasonCode = existing.ReasonCode;
            return existing.ReasonCode == "accepted";
        }
        if (!BridgeProtocol.IsOpaqueId(request.StatusId)
            || request.Sequence < 1
            || !CompanionStatusProtocol.IsWellFormed(
                new CompanionStatusMessage(generation, request.Sequence, request.State, request.ReasonKey, request.TtlMs),
                out reasonCode))
        { return false; }
        if (this.companionStatusSequence.TryGetValue(generation, out long lastSequence) && request.Sequence <= lastSequence)
        { reasonCode = "companion_status_out_of_order"; return false; }
        this.RememberCompanionStatus(request.StatusId, new(fingerprint, "companion_status_relay_failed"));
        try
        {
            if (!present(request, generation))
            {
                this.RememberCompanionStatus(request.StatusId, new(fingerprint, "companion_status_relay_unavailable"));
                reasonCode = "companion_status_relay_unavailable";
                return false;
            }
        }
        catch
        {
            reasonCode = "companion_status_relay_failed";
            return false;
        }
        this.companionStatusSequence[generation] = request.Sequence;
        this.RememberCompanionStatus(request.StatusId, new(fingerprint, "accepted"));
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// Whether an arriving line is the exact copy this build draws for its key, in the locale the player is reading.
    ///
    /// The table itself is <see cref="SystemNoticeCopy"/>, so the key set this accepts is the set a test can cross with
    /// the language-neutral schema - and a Host build whose words drifted produces a refused frame instead of arbitrary
    /// text in a chat every farmhand reads.
    /// </summary>
    private static bool IsValidSystemNoticeCopy(BridgeSystemNoticeRequest request, string locale)
    {
        if (string.IsNullOrWhiteSpace(request.Text) || request.Text.Length > 256 || request.Locale != locale)
            return false;
        if (request.Key == SystemNoticeCopy.ProviderUnavailable)
            return SystemNoticeCopy.IsRegisteredProviderLine(
                request.Text,
                SystemNoticeCopy.ProviderUnavailablePrefix(locale));
        return SystemNoticeCopy.TryResolve(request.Key, locale, out string expected) && request.Text == expected;
    }

    internal bool TryCancel(long generation, BridgeEnvelope<BridgeCancelRequest>? envelope, out BridgeEnvelope<BridgeReceipt>? response, out string reasonCode)
    {
        response = null;
        if (!IsAuthenticated(generation, out reasonCode) || !IsValidEnvelope(envelope, "cancel_request", out reasonCode)) return false;
        BridgeCancelRequest request = envelope!.Payload;
        // The typed cancel identity tuple must bind request, execution, cancel
        // epoch/identifier, and current state before the action-owned ledger
        // converges; a missing, stale, or mismatched identity is rejected
        // without cancelling a different execution.
        if (!BridgeProtocol.IsOpaqueId(request.RequestId)
            || !BridgeProtocol.IsOpaqueId(request.ExecutionId)
            || !BridgeProtocol.IsOpaqueId(request.CancelId)
            || request.CancelEpoch < 1
            || !BridgeProtocol.IsReasonCode(request.ReasonCode))
        { reasonCode = "invalid_cancel_request"; return false; }
        // Cancels — including exact receipt-replay cancels — remain current
        // bridge requests: they must satisfy the same owner-thread gate as
        // execution requests before the remembered cancel identity or the
        // action-owned ledger is consulted.
        if (!this.actionRouter.IsOnOwnerThread) { reasonCode = "game_thread_required"; return false; }
        if (!this.TryValidateCancelIdentity(request, out reasonCode)) return false;
        LocalExecutionReceipt receipt = this.executions.Cancel(request.RequestId, request.ExecutionId, request.ReasonCode);
        // Bind the identity only when the ledger actually converged the exact
        // execution. Rejections stay unrecorded so a later exact cancel for a
        // different execution is never blocked by a stale identity.
        if (receipt.State != ExecutionState.Rejected)
            this.RememberCancelIdentity(request.RequestId, new CancelIdentityRecord(request.ExecutionId, request.CancelId, request.CancelEpoch));
        if (!TryToBridgeReceipt(receipt, out BridgeReceipt bridgeReceipt))
        { reasonCode = "receipt_lineage_unavailable"; return false; }
        response = Reply("execution_receipt", envelope.CorrelationId, bridgeReceipt);
        reasonCode = "accepted";
        return true;
    }

    private bool TryValidateCancelIdentity(BridgeCancelRequest request, out string reasonCode)
    {
        if (this.cancelIdentities.TryGetValue(request.RequestId, out CancelIdentityRecord? existing))
        {
            if (!string.Equals(existing.ExecutionId, request.ExecutionId, StringComparison.Ordinal)
                || !string.Equals(existing.CancelId, request.CancelId, StringComparison.Ordinal))
            { reasonCode = "cancel_identity_mismatch"; return false; }
            if (request.CancelEpoch < existing.CancelEpoch)
            { reasonCode = "stale_cancel"; return false; }
            if (request.CancelEpoch > existing.CancelEpoch)
                this.cancelIdentities[request.RequestId] = existing with { CancelEpoch = request.CancelEpoch };
        }
        reasonCode = "accepted";
        return true;
    }

        /// <summary>
    /// Remembers one accepted status identity, draining the oldest first once the ring is full.
    /// </summary>
    private void RememberCompanionStatus(string statusId, IdempotentCompanionStatus record)
    {
        if (this.companionStatuses.TryAdd(statusId, record)) this.companionStatusOrder.Enqueue(statusId);
        else this.companionStatuses[statusId] = record;
        while (this.companionStatusOrder.Count > MaximumRememberedCompanionStatuses)
            this.companionStatuses.Remove(this.companionStatusOrder.Dequeue());
    }

private void RememberCancelIdentity(string requestId, CancelIdentityRecord record)
    {
        if (this.cancelIdentities.TryGetValue(requestId, out CancelIdentityRecord? existing)
            && existing.CancelEpoch >= record.CancelEpoch)
            return;
        this.cancelIdentities[requestId] = record;
        this.cancelIdentityOrder.Enqueue(requestId);
        while (this.cancelIdentityOrder.Count > MaximumRememberedCancelIdentities)
            this.cancelIdentities.Remove(this.cancelIdentityOrder.Dequeue());
    }

    private bool IsAuthenticated(long generation, out string reasonCode)
    {
        if (this.authenticatedGeneration != generation) { reasonCode = "unauthenticated"; return false; }
        reasonCode = "accepted";
        return true;
    }
    private bool TryCurrentPresentationLocale(out string locale)
    {
        try
        {
            locale = this.presentationLocale();
            return NativeChatPresentationPolicy.IsValidBcp47Locale(locale);
        }
        catch
        {
            locale = string.Empty;
            return false;
        }
    }

    /// <summary>
    /// One named refusal per cause. This gate used to answer `invalid_or_stale_companion_presentation`
    /// for six unrelated conditions, so a live run that lost its voice could not say which one it hit:
    /// the two sides then argued from guesses (2026-10-22, `game-ladder` blocked right after eight
    /// successful tool selections with nothing but that code). Every branch now names itself, and the
    /// ones a caller can act on carry both values so a reader never has to re-measure them.
    ///
    /// Presentation is a projection: it mutates no world state, so it is not revision-gated. The Mod
    /// mints a new action-transaction revision for every receipt it publishes -- progress receipts and
    /// auto-collected program nodes included -- and a saturated outbound queue drops those facts, so no
    /// caller can know the exact current revision without a round trip that is itself racy. The
    /// `presentationEpoch` stays: it is the STOP authority that invalidates a request queued before the
    /// stop, and `expressionId` plus the fingerprint already make replay exact.
    /// </summary>
    private bool TryNamePresentationRefusal(BridgeCompanionPresentationRequest request, out string reasonCode)
    {
        if (!TryCurrentPresentationLocale(out string locale))
        { reasonCode = "companion_presentation_locale_unavailable"; return false; }
        if (!BridgeProtocol.IsOpaqueId(request.ExpressionId))
        { reasonCode = "companion_presentation_expression_id_invalid"; return false; }
        if (!BridgeProtocol.IsOpaqueId(request.SourceEventId))
        { reasonCode = "companion_presentation_source_event_invalid"; return false; }
        if (string.IsNullOrWhiteSpace(request.Text))
        { reasonCode = "companion_presentation_text_empty"; return false; }
        if (request.Text.Length > MaximumPresentationTextLength)
        {
            reasonCode = $"companion_presentation_text_too_long:{request.Text.Length}:{MaximumPresentationTextLength}";
            return false;
        }
        if (request.Locale != locale)
        {
            // Reason codes stay inside the wire grammar (lowercase, digits, `_:-`), so the locales are
            // reported in their BCP-47-insensitive lowercase form.
            reasonCode = $"companion_presentation_locale_mismatch:{request.Locale.ToLowerInvariant()}:{locale.ToLowerInvariant()}";
            return false;
        }
        if (request.PresentationEpoch != this.presentationEpoch)
        {
            reasonCode = $"companion_presentation_stale_epoch:{request.PresentationEpoch}:{this.presentationEpoch}";
            return false;
        }
        reasonCode = "accepted";
        return true;
    }
    private static bool IsStructurallyValidExecutionRequest(BridgeExecutionRequest? request, out string reasonCode)
    {
        if (request is null || !BridgeProtocol.IsOpaqueId(request.RequestId) || !BridgeProtocol.IsOpaqueId(request.IdempotencyKey) || request.Args is null)
        { reasonCode = "invalid_execution_request"; return false; }
        // Execution acceptance is fully registry-owned: the registered descriptor
        // carries the exact argument shape, and the registry-owned acceptance
        // facts carry bounds and product facts. Unknown actions fail closed.
        FarmhandActionRegistration? registration = FarmhandActionCatalog.Registrations
            .FirstOrDefault(candidate => string.Equals(candidate.ActionId, request.Action, StringComparison.Ordinal));
        if (registration is null || registration.Descriptor is not { } descriptor)
        { reasonCode = "invalid_execution_request"; return false; }
        return FarmhandExecutionAcceptance.TryValidate(
            descriptor,
            request.Args,
            out reasonCode,
            destinationValidator: destination => NavigationDestinationSelector.TryCreateFromWire(destination, out _));
    }

    private static bool MatchesDurableAdmission(
        BridgeExecutionRequest request,
        FarmhandExecutionJournalRecord durableAdmission)
    {
        if (!string.Equals(request.Action, durableAdmission.ActionId, StringComparison.Ordinal)
            || durableAdmission.Request is null
            || durableAdmission.ExpectedRevision != request.ExpectedRevision
            || durableAdmission.DeadlineMs != request.DeadlineMs)
        {
            return false;
        }

        return FarmhandCanonicalRequest.TryCreate(request, out FarmhandCanonicalRequest expected)
            && Equals(durableAdmission.Request, expected);
    }

    private bool IsFreshExecutionRequest(BridgeExecutionRequest request, out string reasonCode)
    {
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        // THE REVISION IS A PRECONDITION ONLY FOR AN ACTION THAT CAN ACT ON THE WORLD. `stale_snapshot` exists because
        // a mutation dispatched against a reading that has moved can write the WRONG THING - a tile another action
        // just planted, a machine another execution just filled. An action that changes nothing has nothing to get
        // wrong (the worst case is a balloon aimed at a world one tick older), so refusing it on a reading it cannot
        // act on spends the caller's request on a fact that costs it nothing: measured day 1 at the sleep transition,
        // an `express_emote(sleep)` arriving as the `ShippingMenu` opened was answered `stale_snapshot` and then
        // `emote_busy`, two refusals for one race.
        //
        // The predicate is NOT new and it is not spelled here: `FarmhandActionCatalog.ChangesTheWorld` is the same
        // declaration that scopes the durability alarm (`ActionsThatChangeNothing`), so one table decides both what
        // must be journalled and what must be fresh. The relaxation leaves a trace: a side-effect-free handler says in
        // its own receipt when the reading it was accepted against had moved.
        if (FarmhandActionCatalog.ChangesTheWorld(request.Action)
            && request.ExpectedRevision != this.executions.Revision) { reasonCode = "stale_snapshot"; return false; }
        // The bound is the ACTION'S OWN published window and it is not computed here: `FarmhandActionDeadlineAdmission`
        // owns it, the same declaration the senders are held against. The hard-coded split that used to live here -
        // ten minutes for `navigate_to_destination`, one minute for everything else - could not accept `advance_day`
        // at all (600 s watchdog, because a night waits on the other players, the save and the day start), and a
        // local lookup beside it let the number drift from what a sender was told: measured 2026-11-10, `fish_here`
        // answered `invalid_deadline` to a runner that had written twice the window this file admits.
        long maxDeadlineMs = nowMs + FarmhandActionDeadlineAdmission.WindowMs(request.Action);
        if (request.DeadlineMs < nowMs || request.DeadlineMs > maxDeadlineMs) { reasonCode = "invalid_deadline"; return false; }
        reasonCode = "accepted"; return true;
    }
    private bool IsValidEnvelope<TPayload>(BridgeEnvelope<TPayload>? envelope, string expectedType, out string reasonCode)
    {
        if (envelope is null || envelope.Scope is null || envelope.Payload is null || envelope.ProtocolVersion != BridgeProtocol.Version || envelope.Type != expectedType || !BridgeProtocol.IsOpaqueId(envelope.MessageId) || !BridgeProtocol.IsOpaqueId(envelope.CorrelationId) || !envelope.Scope.Equals(this.scope)) { reasonCode = "invalid_envelope"; return false; }
        if (Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - envelope.TimestampMs) > TimeSpan.FromMinutes(5).TotalMilliseconds) { reasonCode = "stale_or_invalid_timestamp"; return false; }
        reasonCode = "accepted"; return true;
    }
    private void RememberIdempotency(string key, string fingerprint, string requestId, string actionId)
    {
        this.idempotency[key] = new(fingerprint, requestId, actionId);
        this.idempotencyOrder.Enqueue(key);
        if (this.idempotencyOrder.Count > MaximumRememberedIdempotencyKeys)
            this.idempotency.Remove(this.idempotencyOrder.Dequeue());
    }

    private void ForgetIdempotency(string key) => this.idempotency.Remove(key);

    private bool TryToBridgeReceipt(LocalExecutionReceipt receipt, out BridgeReceipt bridgeReceipt, string? actionId = null)
    {
        bridgeReceipt = default!;
        IdempotentExecution? binding = this.idempotency.Values.FirstOrDefault(candidate =>
            string.Equals(candidate.RequestId, receipt.RequestId, StringComparison.Ordinal));
        string? resolvedActionId = actionId ?? receipt.ActionId ?? binding?.ActionId;
        if (!BridgeProtocol.IsOpaqueId(resolvedActionId))
            return false;
        return TryProjectReceipt(receipt, resolvedActionId!, this.OriginOf(receipt.ExecutionId), out bridgeReceipt);
    }

    /// <summary>
    /// What this Mod's journal says about the programme an execution belongs to.
    ///
    /// <para>
    /// ONE LOOKUP, TWO PROJECTIONS. A receipt and its body trace are the same step stated twice, so both read this and
    /// neither can state a different programme for one execution. A composition with no body-program journal has no
    /// programmes at all, so every execution in it is genuinely <c>standalone</c> - a complete statement, not a guess.
    /// </para>
    /// </summary>
    internal BridgeExecutionOrigin OriginOf(string? executionId)
    {
        if (this.bodyProgramAuthority is null) return new BridgeExecutionOrigin("standalone");
        BodyProgramExecutionOrigin origin = this.bodyProgramAuthority.AttributeExecution(executionId);
        return origin.Kind switch
        {
            BodyProgramExecutionOriginKind.Node => new BridgeExecutionOrigin("programme", origin.ProgramId, origin.NodeId),
            BodyProgramExecutionOriginKind.Standalone => new BridgeExecutionOrigin("standalone"),
            BodyProgramExecutionOriginKind.Unattributed => new BridgeExecutionOrigin("unattributed"),
        };
    }

    /// <summary>
    /// Whether this execution belongs to a Body Program node, whose terminal the programme's own status events already
    /// carry to the Host.
    /// </summary>
    /// <remarks>
    /// Used by the receipt publisher to stop a programme node's terminal from being broadcast twice. MEASURED before this:
    /// the Mod published every terminal through `PublishReceipt`, and the Host learned the same outcome twice - once from
    /// `program_status` and once from the receipt - so `stardew-integration-launcher-body-program.internal.ts` grew
    /// `alreadyAnsweredReceipt` to drop the second copy. Dropping it at the producer is the same fact stated once, at the
    /// layer that knows which it is; the Host's filter stays as the reader that would catch a regression.
    /// </remarks>
    internal bool IsProgrammeExecution(string? executionId) => this.OriginOf(executionId).Kind == "programme";

    /// <summary>
    /// Whether this receipt's outcome is ALREADY on the wire through its own programme's status event.
    /// </summary>
    /// <remarks>
    /// The decision, separated from the publisher so it can be pinned without a live pipe: a PROGRAMME node's terminal is
    /// reported by `program_status` / `program_settled`, so broadcasting the receipt as well states one fact twice - which
    /// is why the Host grew `alreadyAnsweredReceipt`. A progress state (`accepted`, `running`) is not a terminal and is
    /// still published, because the programme's status has not settled yet at that moment.
    /// </remarks>
    internal static bool ReceiptIsAnsweredByProgrammeStatus(LocalExecutionReceipt receipt, BridgeExecutionOrigin origin) =>
        ModEntry.IsUnconfirmedTerminal(receipt.State) && origin.Kind == "programme";

    /// <summary>
    /// One-to-one projection of a stored receipt onto its wire form.
    ///
    /// Every field of <see cref="LocalExecutionReceipt"/> that the wire carries must
    /// be named here. This is a hand-written field list, so a field added to the
    /// ledger model is not published until it is added below -- the scene ground
    /// summary and the native notices were both silently dropped this way. Kept
    /// pure and internal so that omission is testable directly.
    ///
    /// <paramref name="origin"/> is required rather than defaulted for the same reason: an origin that a caller could
    /// leave out is an origin the wire would silently stop carrying, which is the defect this field exists to end. The
    /// journal supplies it (<see cref="OriginOf"/>), so "which programme" is never this projection's opinion.
    /// </summary>
    internal static bool TryProjectReceipt(LocalExecutionReceipt receipt, string resolvedActionId, BridgeExecutionOrigin origin, out BridgeReceipt bridgeReceipt)
    {
        bridgeReceipt = default!;
        if (!BridgeProtocol.IsOpaqueId(resolvedActionId)
            || !BridgeProtocol.IsOpaqueId(receipt.ExecutionId)
            || !BridgeProtocol.IsOpaqueId(receipt.RequestId)
            || origin is null)
            return false;

        bridgeReceipt = new BridgeReceipt(
            receipt.ExecutionId,
            receipt.RequestId,
            resolvedActionId,
            receipt.State.ToWireValue(),
            receipt.ReasonCode,
            receipt.Revision,
            ReceiptEvidence(receipt),
            origin,
            receipt.Observation,
            receipt.PiggybackedScene,
            receipt.NativeNotices);
        return true;
    }

    /// <summary>
    /// A receipt's evidence on the wire: its detail, the family its work consumed, and the addresses it took out.
    ///
    /// <para>
    /// `chore` and `evicted` are the TYPED statements of the same facts the detail's `chore=` clause and its
    /// `target=`/`expected=`/`removed=`/`changed=` pairs spell, projected from <see cref="LocalExecutionReceipt.Chore"/> and
    /// <see cref="LocalExecutionReceipt.Evicted"/> rather than parsed back out of the detail. A reader that needs them reads
    /// these fields; a human reading a run's log reads the clause. One value fills both, where the receipt is minted.
    /// </para>
    /// <para>
    /// `evicted` IS A LIST OF ADDRESSES AND NOT A STRING, which is why this map's values are `object`: a comma-joined
    /// spelling would be the `key=val;` protocol one layer down, and the whole reason the field exists is that the reader
    /// could not survive a separator it had to guess at.
    /// </para>
    /// </summary>
    private static IReadOnlyDictionary<string, object?>? ReceiptEvidence(LocalExecutionReceipt receipt)
    {
        if (receipt.Evidence is null && receipt.Chore is null && receipt.Evicted is null) return null;
        Dictionary<string, object?> evidence = new(StringComparer.Ordinal);
        if (receipt.Evidence is not null) evidence["detail"] = receipt.Evidence;
        if (receipt.Chore is not null) evidence["chore"] = receipt.Chore;
        if (receipt.Evicted is not null) evidence["evicted"] = receipt.Evicted;
        return evidence;
    }

    internal bool IsAuthenticatedGeneration(long generation) => IsAuthenticated(generation, out _);
    internal BridgeEnvelope<BridgeError> CreateError(string? correlationId, string reasonCode) => Reply("error", BridgeProtocol.IsOpaqueId(correlationId) ? correlationId! : Guid.NewGuid().ToString("N"), new BridgeError(reasonCode));
    private BridgeEnvelope<TPayload> Reply<TPayload>(string type, string correlationId, TPayload payload) => new(BridgeProtocol.Version, Guid.NewGuid().ToString("N"), correlationId, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), this.scope, type, payload);
    /// <summary>
    /// Exact one-to-one projection of Core Body Program journal facts into the
    /// frozen Bridge models. No state is synthesized; wire tokens are the same
    /// tokens the protocol validates.
    /// </summary>
    private static string ToWire(BodyProgramSubmitCode code) => code switch
    {
        BodyProgramSubmitCode.Accepted => "accepted",
        BodyProgramSubmitCode.Rejected => "rejected",
        BodyProgramSubmitCode.Idempotent => "idempotent",
        BodyProgramSubmitCode.Conflict => "conflict",
        BodyProgramSubmitCode.PersistenceFailure => "persistence_failure",
        BodyProgramSubmitCode.Quarantined => "quarantined",
    };
    private static string ToWire(BodyProgramControllerResultCode code) => code switch
    {
        BodyProgramControllerResultCode.Succeeded => "succeeded",
        BodyProgramControllerResultCode.NotFound => "not_found",
        BodyProgramControllerResultCode.InvalidInput => "invalid_input",
        BodyProgramControllerResultCode.ProgramNotActive => "program_not_active",
        BodyProgramControllerResultCode.NodeNotEligible => "node_not_eligible",
        BodyProgramControllerResultCode.PolicyIdentityStale => "policy_identity_stale",
        BodyProgramControllerResultCode.GrantMismatch => "grant_mismatch",
        BodyProgramControllerResultCode.ExecutionBindingMismatch => "execution_binding_mismatch",
        BodyProgramControllerResultCode.FactProvenanceMismatch => "fact_provenance_mismatch",
        BodyProgramControllerResultCode.InvalidFact => "invalid_fact",
        BodyProgramControllerResultCode.TerminalProofMissing => "terminal_proof_missing",
        BodyProgramControllerResultCode.RecoveryRequired => "recovery_required",
        BodyProgramControllerResultCode.PersistenceWriteFailed => "persistence_write_failed",
        BodyProgramControllerResultCode.DeadlineExpired => "deadline_expired",
    };
    private static string ToWire(BodyProgramQueryCode code) => code switch
    {
        BodyProgramQueryCode.Found => "found",
        BodyProgramQueryCode.NotFound => "not_found",
        BodyProgramQueryCode.InvalidInput => "invalid_input",
    };
    private static string ToWire(BodyProgramState state) => state switch
    {
        BodyProgramState.Active => "active",
        BodyProgramState.Succeeded => "succeeded",
        BodyProgramState.Failed => "failed",
        BodyProgramState.Cancelled => "cancelled",
        BodyProgramState.RecoveryRequired => "recovery_required",
        BodyProgramState.Quarantined => "quarantined",
    };
    /// <summary>
    /// The wire name of one durable node state - EVERY state the journal can settle a node in.
    ///
    /// <para>
    /// `BodyProgramNodeState` has thirteen values and this switch once named nine: `SkippedDependency` (10) and
    /// `Abandoned` (11) fell through a `_ => "recovery_required"` arm, so both arrived at the Host wearing the name of a
    /// state that means "the outcome could not be determined". Measured 2026-11-08: 30 skipped and 1 abandoned node in
    /// the Mod's own journal, 31 `recovery_required` in the run's bundle, and no way to tell either fact from the other.
    /// </para>
    /// <para>
    /// The arm for a state this build cannot name FAILS CLOSED and names the state it could not name
    /// (`body_program_node_state_unmapped:&lt;value&gt;`), which `BridgeProtocol.IsBodyProgramNodeState` refuses: a
    /// projection that ever meets such a value publishes a frame rather than a lie. An arm that relabels an unknown
    /// state as a meaningful one is the defect this replaces, not the pattern to copy.
    /// </para>
    /// <para>
    /// THE SWITCH ITSELF HAS NO CATCH-ALL. The value the arm above answers is not a member of the enum but a
    /// cast-invalid int, so it is answered before the switch, and the switch names all thirteen members - a fourteenth
    /// fails the build at this projection, where its word belongs, instead of reaching a live run as
    /// `body_program_node_state_unmapped:13`.
    /// </para>
    /// </summary>
    private static string ToWire(BodyProgramNodeState state) => !Enum.IsDefined(state)
        ? $"body_program_node_state_unmapped:{(int)state}"
        : state switch
    {
        BodyProgramNodeState.Pending => "pending",
        BodyProgramNodeState.AwaitingHostAdmission => "awaiting_host_admission",
        BodyProgramNodeState.HostAdmitted => "host_admitted",
        BodyProgramNodeState.Running => "running",
        BodyProgramNodeState.Succeeded => "succeeded",
        // A settled pass that did PART of its rows. Its own arm, because the two neighbours would both be lies about it:
        // `succeeded` would contradict the row table the same node carries, and the catch-all below would report a
        // verdict this product can state as a value it could not name.
        BodyProgramNodeState.PartiallySucceeded => "partially_succeeded",
        BodyProgramNodeState.Failed => "failed",
        BodyProgramNodeState.Cancelled => "cancelled",
        BodyProgramNodeState.RecoveryRequired => "recovery_required",
        BodyProgramNodeState.Rejected => "rejected",
        BodyProgramNodeState.SkippedDependency => "skipped_dependency",
        // Never attempted, and never will be, because the PROGRAMME was abandoned - not because a dependency failed.
        // `round85`'s `plan_180` closed three untilled tiles under the dependency word and the plan's answer blamed them
        // for one stale dispatch; the two causes travel as two tokens.
        BodyProgramNodeState.SkippedProgramAbandoned => "skipped_program_abandoned",
        BodyProgramNodeState.Abandoned => "abandoned",
    };
    private static BridgeBodyProgramSubmitVerification ToBridgeVerification(BodyProgramVerificationReport report) => new(
        report.Accepted,
        report.CatalogRevision,
        report.Diagnostics.Select(diagnostic => new BridgeBodyProgramDiagnostic(
            "error",
            diagnostic.Code,
            diagnostic.NodeId is not null && BridgeProtocol.IsOpaqueId(diagnostic.NodeId) ? diagnostic.NodeId : null,
            diagnostic.Path,
            diagnostic.WireMessage)).ToArray());
    /// <summary>
    /// The ONE projection of a program's node states onto the wire, used by submit, status and stop alike.
    ///
    /// <para>
    /// `internal` rather than `private` so the projection can be driven directly by a test: the alternative is a fake
    /// game-thread session behind a pipe, and a test that can only reach this through a whole session cannot say which
    /// layer turned a state into a word. Every durable <see cref="BodyProgramNodeState"/> value that can be settled has
    /// its own wire name here; a value that is not a member of the enum is reported as
    /// `body_program_node_state_unmapped:<state>` rather than borrowing a name that already means something else, and a
    /// member added without a word here does not compile.
    /// </para>
    /// </summary>
    internal static BridgeBodyProgramStatusSnapshot? ToBridgeSnapshot(BodyProgramStatusSnapshot? snapshot) => snapshot is null
        ? null
        : new BridgeBodyProgramStatusSnapshot(
            snapshot.ProgramId,
            ToWire(snapshot.State),
            snapshot.CatalogRevision,
            snapshot.StopEpoch,
            snapshot.EventHighWater,
            snapshot.Nodes.Select(node => NodeStatus(snapshot, node)).ToArray());
    /// <summary>
    /// One node on the wire: its durable state plus the <see cref="BodyProgramNodeWork"/> row the authority projected beside
    /// it.
    ///
    /// <para>
    /// The two lists are built from one program in one expression (`SnapshotFor`), so a missing row is a broken invariant
    /// rather than a state some journal can reach - and it fails here, loudly, instead of quietly publishing a node with no
    /// action.
    /// </para>
    /// </summary>
    private static BridgeBodyProgramNodeStatus NodeStatus(BodyProgramStatusSnapshot snapshot, BodyProgramJournalNode node)
    {
        BodyProgramNodeWork work = snapshot.Work.Single(candidate => candidate.NodeId == node.NodeId);
        return new BridgeBodyProgramNodeStatus(node.NodeId, ToWire(node.State), node.NodeAttempt, node.AdmissionAttempt, node.RejectionCode, node.FailureCode, node.Hint, node.RefusalDetail, node.RecoveryDiagnostic, work.ActionId, work.X, work.Y, node.Evidence, node.PostconditionVerification, node.Chore, node.Evicted, node.ReceiptReasonCode);
    }
    private static BridgeBodyProgramEvent ToBridgeEvent(BodyProgramJournalEvent @event) => new(
        @event.Cursor, @event.ProgramId, @event.Kind, @event.CatalogRevision, @event.NodeId, @event.NodeAttempt, @event.AtMs);

    private static bool FixedEquals(string? left, string right) => CryptographicOperations.FixedTimeEquals(System.Text.Encoding.UTF8.GetBytes(left ?? string.Empty), System.Text.Encoding.UTF8.GetBytes(right));
}

internal sealed record IdempotentExecution(string Fingerprint, string RequestId, string ActionId);
internal sealed record IdempotentPresentation(string Fingerprint, BridgeCompanionPresentationReceipt? Receipt, string ReasonCode);
internal sealed record IdempotentSystemNotice(string Fingerprint, BridgeSystemNoticeReceipt? Receipt, string ReasonCode);
internal sealed record IdempotentCompanionStatus(string Fingerprint, string ReasonCode);
internal sealed record BridgeHello(string Token);
internal sealed record BridgeHelloAck(
    string SessionId,
    IReadOnlyList<string> Capabilities,
    long CatalogRevision,
    FarmhandPolicyIdentityWire PolicyIdentity,
    IReadOnlyList<string> EnabledActionIds,
    string PresentationLocale,
    IReadOnlyList<FarmhandActionRegistrationWire> Registrations,
    string RuntimeRole,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.Never)] string? LaunchGeneration,
    /// <summary>
    /// Why the Mod cannot honour an ActionProgram right now, or null when it can.
    ///
    /// Published because the Host MOUNTS the program tools, and mounting them while the Mod refuses every
    /// submission publishes a capability that cannot be honoured: measured 2026-10-18, the companion submitted real
    /// programs and every one came back `body_program_journal_unavailable`, in a session where the journal opened
    /// only as far as `RecoveryRequired` and composed no controller. The owner of the capability surface is the Mod
    /// (architecture #635), so the Mod says so here and the Host projects it by NOT mounting them.
    ///
    /// Serialized only when present: an available route keeps the ack byte-identical to before, so every existing
    /// wire fixture and golden sequence stays valid.
    /// </summary>
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] string? BodyProgramUnavailableReason = null);
internal sealed record BridgeCatalogUpdate(long CatalogRevision, FarmhandPolicyIdentityWire PolicyIdentity, IReadOnlyList<string> EnabledActionIds);
/// <summary>
/// One observation request.
///
/// <para>
/// `Light` asks for a BODY SYNC rather than a spatial census: the Mod answers with the same `snapshot` shape, its body
/// and clock read live and its spatial row families reused from the last full observation while that reading is still
/// valid for this world (`ExecutionManager.CreateLightBridgeSnapshot`). The default is false - a full census - so every
/// caller that says nothing keeps asking exactly what it asked before, and an explicit `stardew_observe` stays full.
/// </para>
/// </summary>
internal sealed record BridgeObserveRequest(
    // Serialized only when true: an unchanged request keeps the `{}` payload every existing caller and fixture sends.
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)] bool Light = false,
    // WHO ASKED, declared here FIRST so no sender can be the only end that knows the name. MEASURED 2026-12-07: a run bought
    // 1,049 observations from six possible callers (the aged pump, the opening pump, the catalog chase, the stale re-take,
    // the model, the launcher) and nothing in the frame could say which one, so every attribution was a guess - and the one
    // time this field was sent before the Mod declared it (`262a35377`, reverted by `eb26c41aa`) the strict inbound
    // validator refused the frame and the bridge died with `ai_player_control_pipe_reader_ended`. Accept-then-send is the
    // only order that cannot break a running world.
    //
    // The vocabulary is closed by `protocol/bridge-v1.schema.json`; an undeclared word is normalised to `undeclared` rather
    // than refused, because refusing a frame over a billing label would cost the run its bridge while the label itself is
    // still worth recording.
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] string? Asker = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] long? KnownSpatialRevision = null)
{
    /// <summary>The askers the contract names. A value outside this set is reported as <c>undeclared</c>.</summary>
    internal static readonly System.Collections.Generic.IReadOnlySet<string> DeclaredAskers =
        new System.Collections.Generic.HashSet<string>(System.StringComparer.Ordinal)
        {
            "pump_aged",
            "pump_opening",
            "catalog_chase",
            "stale_retake",
            "model",
            "launcher",
        };

    /// <summary>The asker this frame names, or <c>undeclared</c> when it named none or named one the contract does not have.</summary>
    internal string AskerOrUndeclared() =>
        this.Asker is not null && DeclaredAskers.Contains(this.Asker) ? this.Asker : "undeclared";
}
internal sealed record BridgeCancelRequest(string RequestId, string ExecutionId, string CancelId, long CancelEpoch, string ReasonCode);
/// <summary>Last accepted cancel identity bound to one exact request/execution.</summary>
internal sealed record CancelIdentityRecord(string ExecutionId, string CancelId, long CancelEpoch);
internal sealed record BridgeCompanionPresentationRequest(string ExpressionId, string SourceEventId, string Text, string Locale, long PresentationEpoch);
internal sealed record BridgeCompanionPresentationReceipt(string ExpressionId, long PresentationEpoch);
internal sealed record BridgeSystemNoticeRequest(string NoticeId, string Key, string Text, string Locale);
internal sealed record BridgeSystemNoticeReceipt(string NoticeId, long Revision);
/// <summary>
/// One companion activity frame: the narrowest shape a status dot needs.
///
/// <para>
/// No action name, no tile, no coordinate and no error text - the panel that draws it is a corner of a player's farm, and
/// anything richer than this would be this Mod publishing the Host's internals onto a screen that cannot use them. The
/// generation is NOT here: it is the authenticated bridge's own value, stamped by the Mod when it relays the frame, so a
/// receiver can refuse a frame left over from a connection that has since ended.
/// </para>
/// </summary>
internal sealed record BridgeCompanionStatusRequest(string StatusId, long Sequence, string State, string ReasonKey, int TtlMs);
internal sealed record BridgePlayerControlReceipt(string ControlId, string SourceEventId, string Status);
internal sealed record BridgeLifecycle(string State, string ReasonCode);

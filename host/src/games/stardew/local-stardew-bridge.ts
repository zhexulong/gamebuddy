import { randomUUID } from "node:crypto";
import { assertNever } from "../../assert-never.js";
import {
  retainTileRead,
  retainTileReads,
  type StardewBridgeConnection,
  type StardewBridgeConnectionState,
  type StardewTileWorkspace,
} from "../../game-connection.js";
import type { GameIntegrationAdapter } from "../../game-integration-adapter.js";
import type { KnowledgeBundle } from "../../knowledge.js";
import { NamedPipeTransport } from "../../named-pipe.js";
import {
  type ActionRegistration,
  type BodyNodeAdmissionChallenge,
  type BodyNodeAdmissionResult,
  type BodyProgramCandidateRequest,
  type BodyProgramEventsRequest,
  type BodyProgramEventsResult,
  type BodyProgramReprioritizeRequest,
  type BodyProgramReprioritizeResult,
  type BodyProgramStatusRequest,
  type BodyProgramStatusResult,
  type BodyProgramStopRequest,
  type BodyProgramStopResult,
  type BodyProgramSubmitResult,
  type BridgeMessage,
  type CancelIdentity,
  type CompanionPresentationRequest,
  type CompanionStatusRequest,
  type DataQueryRequest,
  type DataQueryResult,
  type DestinationIndexRequest,
  type DestinationIndexResult,
  describeReceiptRefusalClause,
  diagnoseBridgeMessage,
  type ExecutionReceipt,
  type ExecutionReceiptQuery,
  type ExecutionRequest,
  type FactKind,
  type FarmhandActionPolicyRequest,
  type FarmhandBehaviourHooksRequest,
  type FarmhandPolicyIdentity,
  type NavigationReadRequest,
  type NavigationReadResult,
  newEnvelope,
  nextCancelIdentity,
  OBSERVATION_LOOK,
  type ObservationLook,
  type ObserveAsker,
  type ObserveSceneRequest,
  type ObserveSceneResult,
  type PlayerSocialQueryRequest,
  type PlayerSocialQueryResult,
  type Scope,
  serializeBounded,
  SNAPSHOT_BODY_DELTA_FIELDS,
  type Snapshot,
  type SnapshotDelta,
  type SystemNoticeRequest,
  type TileAreaPageResult,
  type TileAreaQuery,
  type TileAreaResult,
  validateBridgeMessage,
} from "./bridge/protocol.js";
import { readTileAreaPaged } from "./bridge/tile-area-paging.js";
import { findDestination } from "./stardew-destination-search.js";

export type LocalStardewBridgeState = StardewBridgeConnectionState &
  Readonly<{
    authenticated: boolean;
    /** Current authenticated Mod availability publication for this bridge generation. */
    catalogRevision?: number;
    policyIdentity?: FarmhandPolicyIdentity;
    enabledActionIds?: readonly string[];
  }>;
/** Validated Mod-originated facts forwarded to the Host event pump. */
export type LocalStardewBridgeFact = Extract<BridgeMessage, { type: FactKind }>;
/** Local transport facts never claim a Mod/world transition. */
/**
 * The reason a bridge drop is published with.
 *
 * A transport can close without a reason, and interpolating that verbatim produced
 * a bare `bridge_disconnected` - a failure that names nothing, which is exactly how
 * the two-process preview's only failure became unattributable (measured
 * 2026-10-06). An absent or blank reason becomes an explicit code instead, so the
 * gap is visible rather than silent. Non-empty reasons pass through unchanged.
 */
export function normalizeDisconnectReasonCode(reportedReasonCode: unknown): string {
  return typeof reportedReasonCode === "string" && reportedReasonCode.trim().length > 0
    ? reportedReasonCode
    : "transport_closed_without_reason";
}

/**
 * A bounded, content-free token for WHY a fact listener threw.
 *
 * The message is reduced to its identifier-shaped prefix, KEEPING a trailing `:`-separated fault so a
 * `execution_receipt_replay_rejected:non_monotonic_revision` stays diagnosable instead of collapsing to the bare
 * class name. Both parts are protocol enums: enough to tell a protocol bug from a serialization bug from an
 * adapter bug, and never enough to carry a frame, a payload, a path, or player text.
 */
export function classifyFactListenerFailure(error: unknown): string {
  if (!(error instanceof Error)) return "non_error";
  const message = error.message.trim();
  if (message.length === 0) return error.name;
  const token = /^[A-Za-z][A-Za-z0-9_]*(?::[A-Za-z0-9_]+)?/.exec(message)?.[0] ?? "opaque";
  return token === error.name ? token : `${error.name}:${token}`;
}

/** The shape of a protocol identifier a reason code may carry: a kind from an enum, never prose. */
const REASON_KIND_TOKEN = /^[a-z][a-z0-9_]{0,63}$/u;

/**
 * How long the catalog-refresh chase may keep re-reading before it reports that the publication never bound.
 *
 * <p>
 * MEASURED 2026-12-07 (`multiplayer-loop-6e800437`): 547 snapshots in 7 minutes across 31 distinct revisions, 516 of them
 * consecutive repeats - the same revision re-read ~18 times in a row, each a full census on the game thread. The loop existed
 * for a reason (a catalog publication must bind before a caller reads the world through it) but had no way to END, so a
 * publication that never binds becomes an unbounded poll. Ten seconds is many round trips on this pipe.
 * </p>
 */
export const CATALOG_REFRESH_CHASE_MS = 10_000;
/** The shape of the ids the Mod and the Host mint: opaque, and bounded so one reason cannot carry a payload. */
const REASON_ID_TOKEN = /^[A-Za-z0-9_-]{1,64}$/u;

/**
 * The reason a closed bridge publishes when a FACT LISTENER threw: which fact, which id, and the error's own token.
 *
 * <p>
 * MEASURED 2026-11-17 (`round66`): the run's only failure was `fact_listener_failed`, thrown by a listener while an
 * `execution_receipt` was being delivered - and the artifact could not say which listener, over which fact, or why. The
 * thrown error was `execution_receipt_replay_rejected:terminal_state_rewritten`, a name the wrapper HAD in hand and
 * dropped. The same drop recurred on the best run of that night, which is why the wrapper's name alone is no longer an
 * acceptable answer: a reason that does not name its own cause sends the next reader to the wrong layer.
 * </p>
 * <p>
 * ONE SPELLING for every wrapper: the bridge's own fact listeners and the launcher's integration event source both
 * compose their reason here, so the two cannot drift into two vocabularies that a reader has to cross-reference.
 * </p>
 * <p>
 * Everything in the result is a bounded protocol token - a message type, a semantic kind from the wire's unions, an id
 * the Mod minted, and an error's identifier-shaped prefix - never a frame, a payload, a path, or player text.
 * `event_pump_event_overflow` keeps its own leading code because it is a LOAD condition the pump owns, not an arbitrary
 * listener bug, and its token is the reason's own name, so it is printed once.
 * </p>
 */
export function factListenerFailureReasonCode(fact: unknown, error: unknown): string {
  const record = typeof fact === "object" && fact !== null ? (fact as Record<string, unknown>) : {};
  const payload =
    typeof record.payload === "object" && record.payload !== null && !Array.isArray(record.payload)
      ? (record.payload as Record<string, unknown>)
      : {};
  // A world fact's semantic kind is the narrowest name it has: the bridge message carries it on the wire payload, the
  // converted fact carries it as `semanticKind`, and only then does the transport's own type (`world_fact`) have to do.
  const factKind =
    firstBoundedToken([payload.kind, record.semanticKind, record.type, record.kind], REASON_KIND_TOKEN) ??
    "unnamed_fact";
  const factId = firstBoundedToken(
    [
      record.executionId,
      payload.executionId,
      record.requestId,
      payload.requestId,
      record.eventId,
      payload.eventId,
      record.sourceEventId,
      record.correlationId,
    ],
    REASON_ID_TOKEN,
  );
  const detail = classifyFactListenerFailure(error);
  const overflow = error instanceof Error && error.message === "event_pump_event_overflow";
  const tokens = [overflow ? "event_pump_event_overflow" : "fact_listener_failed", factKind];
  if (factId !== null) tokens.push(factId);
  if (!overflow) tokens.push(detail);
  return tokens.join(":");
}

function firstBoundedToken(candidates: readonly unknown[], pattern: RegExp): string | null {
  for (const candidate of candidates) if (typeof candidate === "string" && pattern.test(candidate)) return candidate;
  return null;
}

/**
 * The shape of a bridge message type as the wire spells it (`program_events_result`, `snapshot`, ...).
 *
 * A refused frame is named by that type, so the name has to be bounded to the shape the protocol's own enums have: an
 * identifier, never a payload fragment and never an arbitrary string a peer chose to put in the field.
 */
const FRAME_KIND_PATTERN = /^[a-z][a-z0-9_]{0,63}$/u;

export type LocalStardewConnectionFact = Readonly<{ state: "disconnected"; reasonCode: string }>;
/** Fixed, content-free local diagnostic emitted immediately before a fail-closed inbound rejection. */
export type LocalStardewBridgeDiagnostic = Readonly<{
  stage:
    | "pipe_bytes_received"
    | "pipe_frame_header_accepted"
    | "pipe_frame_payload_complete"
    | "pipe_frame_dispatched"
    | "pipe_write_completed"
    | "pipe_write_failed"
    | "mod_refusal_received"
    | "native_chat_pipe_data_received"
    | "native_chat_bridge_inbound_frame_received"
    | "native_chat_bridge_player_control_validated"
    | "native_chat_bridge_inbound_rejected"
    // Emitted immediately before the close a refused frame causes, naming the frame's own type and the validator code:
    // `bridge_frame_refused:<kind>:<validatorCode>` (see `publishFrameRefusal`).
    | "bridge_frame_refused"
    // Emitted when a body-program answer arrives for a request this client already stopped waiting for. The frame is
    // NAMED and dropped; it does not close the attachment (see the `#abandonedCorrelations` check in `receive`).
    | "bridge_late_reply_dropped"
    // Emitted just before a fact listener's failure closes the transport, carrying the bounded failure token so
    // the close is attributable (see the catch in `receive`).
    | "native_chat_bridge_fact_listener_failed";
  reasonCode: string;
}>;
type PendingRequest = Readonly<{
  type: OutboundRequestType;
  resolve: (message: BridgeMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}>;

/**
 * How many abandoned correlations one bridge generation remembers.
 *
 * A timeout is rare (the deadline is 5 s against a Mod that normally answers in milliseconds), so this is sized for a
 * game thread that froze for minutes rather than for steady state - and it is a DRAIN, not a log: the oldest entry is
 * evicted when the bound is reached, so the set cannot grow with the process's lifetime.
 */
const ABANDONED_CORRELATION_MEMORY = 64;

type BodyNodeAdmissionHandler = (challenge: BodyNodeAdmissionChallenge) => Promise<BodyNodeAdmissionResult>;
type BodyNodeAdmissionBinder = (handler: BodyNodeAdmissionHandler) => void;

const bodyNodeAdmissionBinders = new WeakMap<LocalStardewBridgeClient, BodyNodeAdmissionBinder>();

/** Construction-private launcher seam; the client exposes no public binder method. */
export function bindLocalStardewBridgeBodyNodeAdmission(
  bridge: LocalStardewBridgeClient,
  handler: BodyNodeAdmissionHandler,
): void {
  const bind = bodyNodeAdmissionBinders.get(bridge);
  if (bind === undefined) throw new Error("stardew_body_node_admission_binder_unavailable");
  bind(handler);
}

type OutboundRequestType =
  | "hello"
  | "observe_request"
  | "navigation_read_request"
  | "destination_index_request"
  | "data_query_request"
  | "tile_area_request"
  | "player_social_query_request"
  | "observe_scene_request"
  | "execution_request"
  | "execution_receipt_query"
  | "cancel_request"
  | "companion_presentation_request"
  | "system_notice_request"
  | "companion_status_request"
  | "program_submit"
  | "program_status"
  | "program_stop"
  | "program_reprioritize"
  | "program_events";

/**
 * Production Windows-local bridge adapter. The Mod's advertised capabilities
 * are the only action-policy summary; this transport never creates authority.
 */
export class LocalStardewBridgeClient implements StardewBridgeConnection {
  readonly #pending = new Map<string, PendingRequest>();
  /**
   * Correlations whose request this client STOPPED WAITING FOR.
   *
   * <p>
   * Deleting a pending request on its deadline is not the same as never having asked: the peer's answer to it is
   * merely late, and `receive` has to be able to tell the two apart. Without this record the only exit available for
   * a late body-program answer is the one for a frame answering nothing - closing the attachment - which loses the
   * live game to our own timer. Measured round65: a `program_status` passed its 5 s deadline while the game thread was
   * busy, the Mod's answer arrived with the next flush, and the bridge closed on
   * `body_program_protocol_invalid:unsolicited:got=program_status_result;pending=none`. The game then ran for another
   * twenty minutes with the Host unable to reach it, `PROVIDER_RETRY` 0 and `reconnect` 0.
   * </p>
   */
  readonly #abandonedCorrelations = new Set<string>();
  #authenticated = false;
  #sessionId: string | null = null;
  #capabilities: readonly string[] = [];
  #catalogRegistrations: readonly ActionRegistration[] = [];
  #snapshot: Snapshot | null = null;
  #catalogRevision: number | undefined;
  #policyIdentity: FarmhandPolicyIdentity | undefined;
  readonly #acceptedPolicyIdentityValues = new Set<string>();
  #enabledActionIds: readonly string[] | undefined;
  /**
   * The Modits own statement that it cannot honour an ActionProgram, read from hello_ack. Null means it did not
   * say, which the mount gate treats as available (the pre-existing behaviour).
   */
  #bodyProgramUnavailableReason: string | null = null;
  #catalogRefresh: Promise<Snapshot> | undefined;
  #catalogRefreshGeneration = 0;
  #latestReceipt: LocalStardewBridgeState["latestReceipt"] = null;
  #fullSnapshotBase: Snapshot | null = null;
  #latestReasonCode: string | null = null;
  /**
   * EVERY ANSWERED RECTANGLE this generation of the session has read, kept per map.
   *
   * Held here because this is where the snapshot and the receipt are held: the answer arrives on this client's own
   * transport, so "what this session has read" is a fact this object owns and nothing else has to be told twice. The
   * retention's bounds live in `game-connection.ts` with it.
   */
  #tileWorkspace: StardewTileWorkspace | undefined;
  #initialSnapshotReceived = false;
  readonly #factListeners = new Set<(fact: LocalStardewBridgeFact) => void>();
  readonly #connectionListeners = new Set<(fact: LocalStardewConnectionFact) => void>();
  readonly #diagnosticListeners = new Set<(diagnostic: LocalStardewBridgeDiagnostic) => void>();
  /** One stable cancelId per request; cancelEpoch strictly increases per distinct cancel attempt. */
  readonly #cancelIdentities = new Map<string, CancelIdentity>();
  #bodyNodeAdmissionHandler: BodyNodeAdmissionHandler | undefined;
  readonly #bodyNodeAdmissionCorrelations = new Set<string>();

  private constructor(
    readonly scope: Scope,
    readonly transport: NamedPipeTransport,
    readonly token: string,
    readonly expectedRuntimeAttestation:
      | Readonly<{
          runtimeRole: "farmhand_client";
          launchGeneration: string;
        }>
      | undefined,
    readonly module: GameIntegrationAdapter,
    readonly knowledge?: KnowledgeBundle,
    readonly gameVersion?: string,
  ) {
    bodyNodeAdmissionBinders.set(this, (handler) => {
      this.requireAuthenticated();
      if (this.#bodyNodeAdmissionHandler !== undefined) throw new Error("body_node_admission_handler_already_bound");
      this.#bodyNodeAdmissionHandler = handler;
    });
    transport.onMessage((json) => this.receive(json));
    transport.onFrameStage((stage) => {
      for (const listener of this.#diagnosticListeners) listener({ stage, reasonCode: "observed" });
    });
    transport.onData(() => {
      if (!this.#initialSnapshotReceived) return;
      for (const listener of this.#diagnosticListeners)
        listener({ stage: "native_chat_pipe_data_received", reasonCode: "received" });
    });
    transport.onClose((reportedReasonCode) => {
      // A drop with NO reason names nothing: the preview's every attempt reported a
      // bare `bridge_disconnected`, because the transport can close without a reason
      // and this publisher interpolated it verbatim (measured 2026-10-06 - the
      // launcher could not attribute the run's only failure at all). Publish an
      // explicit code instead of an empty one, so the gap is visible and named.
      const reasonCode = normalizeDisconnectReasonCode(reportedReasonCode);
      this.#authenticated = false;
      this.#initialSnapshotReceived = false;
      this.#sessionId = null;
      this.#capabilities = Object.freeze([]);
      this.#catalogRegistrations = Object.freeze([]);
      this.#catalogRevision = undefined;
      this.#policyIdentity = undefined;
      this.#acceptedPolicyIdentityValues.clear();
      this.#enabledActionIds = undefined;
      this.#bodyProgramUnavailableReason = null;
      this.#bodyNodeAdmissionHandler = undefined;
      this.#bodyNodeAdmissionCorrelations.clear();
      bodyNodeAdmissionBinders.delete(this);
      this.#catalogRefresh = undefined;
      this.#catalogRefreshGeneration++;
      this.#snapshot = null;
      this.#fullSnapshotBase = null;
      this.#latestReceipt = null;
      this.#latestReasonCode = reasonCode;
      this.#tileWorkspace = undefined;
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(
          new Error(
            // A body-program request that the Invariant rejected carries its own detail in `reasonCode`; dropping it
            // here is how the close reason and the thrown error diverged (two producers, one bare code). Only a
            // disconnect that says nothing about the invariant needs the generic name.
            isBodyProgramRequest(pending.type)
              ? reasonCode.startsWith("body_program_protocol_invalid")
                ? reasonCode
                : "body_program_protocol_invalid"
              : `bridge_disconnected:${reasonCode}`,
          ),
        );
      }
      this.#pending.clear();
      for (const listener of this.#connectionListeners) listener({ state: "disconnected", reasonCode });
    });
  }

  public static async connect(
    scope: Scope,
    pipeName: string,
    token: string,
    module: GameIntegrationAdapter,
    knowledge?: KnowledgeBundle,
    gameVersion?: string,
  ): Promise<LocalStardewBridgeClient> {
    return LocalStardewBridgeClient.connectWithRuntimeAttestation(
      scope,
      pipeName,
      token,
      undefined,
      module,
      knowledge,
      gameVersion,
    );
  }

  public static async connectFarmhand(
    scope: Scope,
    pipeName: string,
    token: string,
    launchGeneration: string,
    deadlineMs: number,
    module: GameIntegrationAdapter,
    knowledge?: KnowledgeBundle,
    gameVersion?: string,
  ): Promise<LocalStardewBridgeClient> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(launchGeneration)) throw new Error("invalid_bridge_launch_generation");
    if (!Number.isSafeInteger(deadlineMs) || deadlineMs <= Date.now())
      throw new Error("bridge_connect_deadline_exceeded");
    return LocalStardewBridgeClient.connectWithRuntimeAttestation(
      scope,
      pipeName,
      token,
      Object.freeze({ runtimeRole: "farmhand_client", launchGeneration }),
      module,
      knowledge,
      gameVersion,
      deadlineMs,
    );
  }

  private static async connectWithRuntimeAttestation(
    scope: Scope,
    pipeName: string,
    token: string,
    expectedRuntimeAttestation:
      | Readonly<{
          runtimeRole: "farmhand_client";
          launchGeneration: string;
        }>
      | undefined,
    module: GameIntegrationAdapter,
    knowledge?: KnowledgeBundle,
    gameVersion?: string,
    deadlineMs?: number,
  ): Promise<LocalStardewBridgeClient> {
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(token)) throw new Error("invalid_bridge_token");
    if (knowledge !== undefined && gameVersion === undefined) throw new Error("knowledge_version_required");
    const client = new LocalStardewBridgeClient(
      scope,
      await NamedPipeTransport.connect(pipeName, serializeBounded, deadlineMs),
      token,
      expectedRuntimeAttestation,
      module,
      knowledge,
      gameVersion,
    );
    try {
      await client.hello(deadlineMs);
      return client;
    } catch (error) {
      client.transport.close("bridge_handshake_failed");
      throw error;
    }
  }

  public get state(): LocalStardewBridgeState {
    return Object.freeze({
      connected: this.transport.connected && this.#authenticated,
      authenticated: this.#authenticated,
      sessionId: this.#sessionId,
      capabilities: this.#capabilities,
      catalogRegistrations: this.#catalogRegistrations,
      ...(this.#catalogRevision === undefined ? {} : { catalogRevision: this.#catalogRevision }),
      ...(this.#policyIdentity === undefined ? {} : { policyIdentity: this.#policyIdentity }),
      ...(this.#enabledActionIds === undefined ? {} : { enabledActionIds: this.#enabledActionIds }),
      ...(this.#bodyProgramUnavailableReason === null
        ? {}
        : { bodyProgramUnavailableReason: this.#bodyProgramUnavailableReason }),
      snapshot: this.#snapshot,
      latestReceipt: this.#latestReceipt,
      latestReasonCode: this.#latestReasonCode,
      ...(this.#tileWorkspace === undefined ? {} : { tileWorkspace: this.#tileWorkspace }),
    });
  }

  /** True only after this client verified the exact Farmhand launch attestation in hello_ack. */
  public get hasExactFarmhandRuntimeAttestation(): boolean {
    return this.#authenticated && this.expectedRuntimeAttestation !== undefined;
  }

  /**
   * Ask the Mod for an observation. `OBSERVATION_LOOK.light` asks for a body sync - the same snapshot frame, its row
   * families reused while the last full reading still holds - and `full` (the default) asks for the census. Only the pump's
   * ambient look says `light`; the model's `stardew_observe` and the stale-snapshot re-take below say nothing and get the
   * census they have always got.
   */
  public async observe(look: ObservationLook, asker: ObserveAsker): Promise<Snapshot> {
    this.requireAuthenticated();
    // NEITHER ARGUMENT HAS A DEFAULT, on purpose: `observe()` used to mean "the full census", and that default is how a
    // facade which swallowed its caller's look (`830a18dcf^`) and a loop that only read a clock (`62b045078^`) both bought
    // 78 `Discover*` walks without anyone writing it down. Naming the look and the asker is now the price of asking.
    const payload =
      look === OBSERVATION_LOOK.light
        ? this.#fullSnapshotBase !== null
          ? { light: true, asker, knownSpatialRevision: this.#fullSnapshotBase.revision }
          : { light: true, asker }
        : { asker };
    const response = await this.request("observe_request", payload);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type === "snapshot_delta") {
      if (this.#snapshot === null) throw new Error("unexpected_observe_response");
      return this.#snapshot;
    }
    if (response.type !== "snapshot") throw new Error("unexpected_observe_response");
    return response.payload;
  }

  /**
   * Refresh the world projection once after a catalog publication changes.
   * Concurrent callers share one exact observe request, while the response is
   * admitted only if it still binds the current authenticated publication.
   */
  public refreshAfterCatalogUpdate(): Promise<Snapshot> {
    this.requireAuthenticated();
    if (this.#catalogRefresh !== undefined) return this.#catalogRefresh;
    const refresh = this.chaseCatalogRefresh();
    this.#catalogRefresh = refresh;
    const clear = () => {
      if (this.#catalogRefresh === refresh) this.#catalogRefresh = undefined;
    };
    void refresh.then(clear, clear);
    return refresh;
  }

  private async chaseCatalogRefresh(): Promise<Snapshot> {
    // BOUNDED, and by the clock rather than by an attempt count: this loop re-observes until the frame binds the publication it
    // is chasing, so a catalog that never binds would spin forever, one full census at a time. MEASURED 2026-12-07
    // (`multiplayer-loop-6e800437`): 547 snapshots in 7 minutes across 31 distinct revisions, 516 of them consecutive repeats -
    // the same revision re-read ~18 times in a row. Ten seconds is many times the round trip it waits on, and a publish that
    // genuinely takes longer than that is a fact the caller has to see rather than wait out silently.
    const deadline = Date.now() + CATALOG_REFRESH_CHASE_MS;
    let attempts = 0;
    while (true) {
      if (Date.now() > deadline)
        throw new Error(`catalog_refresh_never_bound:${String(attempts)}:${String(CATALOG_REFRESH_CHASE_MS)}ms`);
      attempts += 1;
      const generation = this.#catalogRefreshGeneration;
      const targetRevision = this.#catalogRevision;
      if (targetRevision === undefined) throw new Error("catalog_revision_unavailable");
      let snapshot: Snapshot;
      try {
        // LIGHT: this loop only needs the frame's identity (`catalogRevision`, `revision`) to bind the publication it is
        // chasing, never the spatial rows. It is also the loop that buys the most frames of any caller - MEASURED 2026-12-07
        // (`multiplayer-loop-6e800437`): 547 snapshots over 7 minutes, 31 distinct revisions and 516 consecutive repeats, i.e.
        // the same revision re-read ~18 times in a row, every one a full census (`light: false` on all 388 asks of the trace).
        snapshot = await this.observe(OBSERVATION_LOOK.light, "catalog_chase");
      } catch {
        // observe() rejects a stale solicited snapshot fail-closed. Never fall
        // through to an un-admitted payload: only a current-generation response
        // may resolve the refresh, so retry the current generation.
        if (!(this.transport.connected && this.#authenticated)) throw new Error("bridge_not_authenticated");
        continue;
      }
      if (!(this.transport.connected && this.#authenticated)) throw new Error("bridge_not_authenticated");
      if (generation !== this.#catalogRefreshGeneration || targetRevision !== this.#catalogRevision) continue;
      if (snapshot.catalogRevision !== targetRevision) throw new Error("catalog_refresh_stale_snapshot");
      return snapshot;
    }
  }

  /**
   * The read-only Navigation port: the world map as the Mod projects it, and the destination search as the HOST answers
   * it.
   *
   * <p>
   * WHY `find_destination` IS ANSWERED HERE AND NOT BY THE MOD. Searching a destination needs no game thread, no engine
   * object and no world state - it is text matching over a name list - so it is Host business (`design/adr/0014-thin-
   * stardew-mod.md`: the Mod does not interpret, sort or compose), and keeping it in C# meant every tuning attempt needed
   * a real game launch. The Mod publishes what only it can read (`destinationIndex`, one flat list of the names the live
   * directory declares); the ranking below runs over that list, in the Host, offline.
   * </p>
   * <p>
   * WHAT A CALLER SEES IF THIS BRANCH WERE ABSENT. The request would be forwarded to the Mod as
   * `navigation_read_request/operation=find_destination`, and the Mod - which no longer searches - would answer the
   * envelope with `error: operation_not_available`, so `navigationRead` would throw `bridge_rejected:
   * operation_not_available` and `stardew_find_destination` would report a refused read rather than a place. Nothing would
   * silently answer with a list: the seam is visible as a named wire refusal, not as a degraded-but-working search.
   * </p>
   */
  public async navigationRead(request: NavigationReadRequest): Promise<NavigationReadResult> {
    this.requireAuthenticated();
    if (request.operation === "find_destination")
      return findDestination(await this.destinationIndex(), request.args.query);
    const response = await this.request("navigation_read_request", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "navigation_read_result") throw new Error("unexpected_navigation_read_response");
    return response.payload;
  }

  /**
   * The current generation's flat destination directory, published by the Mod.
   *
   * Read-only and receipt-free, like `dataQuery` and `tileArea`: it creates no execution, mutates nothing, and is
   * deliberately not gated on a published capability - the names are the world the actor can already see, and the action
   * policy is enforced where the model asks (`stardew_find_destination`'s own readiness check), not on the facts behind it.
   * A publication the Mod could not complete is refused by NAME and thrown as the same `bridge_rejected:<reason>` a
   * Mod-side refusal always produced, because a partial directory would answer "no such place" for places it holds.
   */
  public async destinationIndex(): Promise<Extract<DestinationIndexResult, { status: "index" }>> {
    this.requireAuthenticated();
    const response = await this.request("destination_index_request", {} satisfies DestinationIndexRequest);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "destination_index_result") throw new Error("unexpected_destination_index_response");
    if (response.payload.status === "blocked") throw new Error(`bridge_rejected:${response.payload.reason}`);
    return response.payload;
  }

  /**
   * Ask the game's own content tables one question.
   *
   * Read-only and receipt-free, like `navigationRead`: the answer is static game content (`Data/FarmAnimals`,
   * `Data/Shops`, ...), resolved by the Mod against the engine's own loaders. It is deliberately not gated on a
   * published capability - "what does a chicken cost" must be answerable before that family is advertised.
   */
  public async dataQuery(request: DataQueryRequest): Promise<DataQueryResult> {
    this.requireAuthenticated();
    const response = await this.request("data_query_request", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "data_query_result") throw new Error("unexpected_data_query_response");
    return response.payload;
  }

  /**
   * Ask one rectangle of the actor's location.
   *
   * Read-only and receipt-free like `dataQuery`: it mutates nothing and creates no execution, so it is not gated on a
   * published capability - a companion asked to till a sixty-tile strip needs the strip whether or not `till_soil` was
   * advertised. The Mod's own answer states its bound (`area_too_large`), which is why the request carries no area
   * check here.
   */
  public async tileArea(request: TileAreaQuery): Promise<TileAreaResult> {
    this.requireAuthenticated();
    // ONE QUESTION, ONE ANSWER. A rectangle that does not fit one message is paged by the Mod; this loop asks for each
    // page with the Mod's own token and hands back the assembled read, so no caller above this line ever sees a cursor.
    const result = await readTileAreaPaged(request, (question) => this.requestTileAreaPage(question));
    this.rememberTileRead(result);
    return result;
  }

  /** One page of a tile question: the wire's own shape, before any page is decoded or assembled. */
  private async requestTileAreaPage(question: TileAreaQuery): Promise<TileAreaPageResult> {
    const response = await this.request("tile_area_request", question);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "tile_area_result") throw new Error("unexpected_tile_area_response");
    return response.payload;
  }

  /**
   * Ask one question about another human player's relationship ledger.
   *
   * Read-only and receipt-free like `tileArea`: it mutates nothing and creates no execution, so it is not gated on a
   * published capability - and `PLAYER_STATE_POLICY` files it `on_demand_only`, which is why those numbers are reachable
   * here and nowhere in the per-turn block.
   */
  public async playerSocial(request: PlayerSocialQueryRequest): Promise<PlayerSocialQueryResult> {
    this.requireAuthenticated();
    const response = await this.request("player_social_query_request", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "player_social_query_result") throw new Error("unexpected_player_social_response");
    return response.payload;
  }

  /**
   * Keeps every ANSWERED rectangle, per map, inside the retention's two bounds.
   *
   * <p>
   * A refusal read is not recorded (`retainTileRead` answers null): `area_too_large` proves nothing about any tile, and a
   * record that kept it would answer "this session read a rectangle" about a reading nobody made. The rows are kept
   * whole, because the same answer is what a plan loops (`snapshot.observed`).
   * </p>
   * <p>
   * EACH MAP KEEPS ITS OWN RECTANGLES (`retainTileReads`), which is the whole of this change: reading the doorway after
   * the strip adds a rectangle instead of replacing it. The bounds - `RETAINED_TILE_READS_PER_MAP` rectangles per map and
   * `RETAINED_TILE_READ_MAPS` maps - are applied there, and what they dropped travels with the record so a plan answer
   * can state it.
   * </p>
   */
  private rememberTileRead(result: Readonly<TileAreaResult>): void {
    const kept = retainTileRead(result, (this.#tileWorkspace?.reads ?? 0) + 1, Date.now());
    if (kept === null) return;
    this.#tileWorkspace = retainTileReads(this.#tileWorkspace, kept);
  }

  /** Read the Mod-advertised scene projection; this route cannot dispatch or create a receipt. */
  public async observeScene(request: ObserveSceneRequest = {}): Promise<ObserveSceneResult> {
    this.requireAuthenticated();
    const refusal = this.readOnlyGateFailure("observe_scene", "world_perception");
    if (refusal !== null) throw new Error(`bridge_capability_not_ready:${refusal}`);
    const response = await this.request("observe_scene_request", request as Record<string, unknown>);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "observe_scene_result") throw new Error("unexpected_observe_scene_response");
    return response.payload;
  }

  /**
   * Which term of the read-only gate fails, or null when all of them hold.
   *
   * The gate used to answer a bare `false`, and a bare false is why this was undiagnosed for a long time:
   * measured 2026-10-28, across 60 sessions, `stardew_read_scene` was called 72 times, `stardew_find_destination`
   * 25 and `stardew_inspect_world_map` 9 - and every single one failed with `bridge_capability_not_ready` in
   * under a millisecond. Six terms, one boolean, and no way to tell which one.
   */
  private readOnlyGateFailure(actionId: string, familyId: string): string | null {
    const state = this.state;
    if (!state.connected) return "disconnected";
    if (state.snapshot === null) return "no_snapshot";
    if (state.catalogRevision !== state.snapshot.catalogRevision)
      return `catalog_revision_mismatch:hello_ack=${String(state.catalogRevision)};snapshot=${String(state.snapshot.catalogRevision)}`;
    if (!state.capabilities.includes(actionId)) return "not_in_advertised_capabilities";
    if (!state.snapshot.capabilities.includes(actionId)) return "not_in_snapshot_capabilities";
    const registration = (state.catalogRegistrations ?? []).find((entry) => entry.actionId === actionId);
    if (registration === undefined) return "not_registered";
    if (registration.familyId !== familyId)
      return `family_mismatch:registered=${registration.familyId};expected=${familyId}`;
    if (registration.identityVersion !== 1) return `identity_version:value=${String(registration.identityVersion)}`;
    if (registration.lifecycle !== "published") return `lifecycle:value=${String(registration.lifecycle)}`;
    if (registration.kind !== "read_only") return `kind:value=${String(registration.kind)}`;
    return null;
  }

  /** The same six terms, exposed so the tool layer can NAME the one that failed instead of answering a bare false. */
  public readOnlyCapabilityRefusal(actionId: string): string | null {
    const family = actionId === "observe_scene" ? "world_perception" : "world_navigation";
    return this.readOnlyGateFailure(actionId, family);
  }

  /**
   * Dispatch one game action.
   *
   * Two things happen here that the raw request path cannot decide on its own:
   *
   * 1. `stale_snapshot` is the Mod's revision CAS refusing the request **before any side effect**
   *    (`BridgeSession.IsFreshExecutionRequest`), and it means exactly one thing: the caller's view of
   *    the action-transaction revision is behind. The Mod mints a fresh revision for every durable
   *    receipt — including ones this Host may not have carried — so a well-formed request can still
   *    arrive one revision late (live evidence: a play session lost three `harvest_crop` dispatches
   *    to this while neighbouring actions succeeded). It is answered the way it is meant to be:
   *    re-observe ONCE, then re-dispatch the same envelope with the refreshed revision.
   *
   * 2. A TRANSPORT TIMEOUT is not a refusal and not a failure: the request may be executing right
   *    now. Re-dispatching it would be a second native action (the caller's next attempt carries a
   *    new requestId, so nothing would dedupe it), so the only honest move is to read the action's
   *    own receipt back by its immutable dispatch tuple and report what actually happened.
   *
   * The action's own `deadlineMs` is the transport budget, not the client's 5 s default: a native
   * action that walks and swings legitimately outlives a short client timer, and timing out such a
   * request reported `bridge_response_timeout` for actions that completed moments later.
   */
  public async execute(
    request: ExecutionRequest,
    options: { reobserveOnStaleSnapshot?: boolean; recoverOnTimeout?: boolean } = {},
  ): Promise<NonNullable<LocalStardewBridgeState["latestReceipt"]>> {
    this.requireAuthenticated();
    let response: BridgeMessage;
    try {
      response = await this.request("execution_request", request, request.deadlineMs);
    } catch (error) {
      const message = String((error as Error).message);
      if (message !== "bridge_response_timeout" || options.recoverOnTimeout === false) throw error;
      const recovered = await this.queryExecutionReceipt({
        requestId: request.requestId,
        idempotencyKey: request.idempotencyKey,
      });
      // The query is authoritative about this exact dispatch tuple; whatever it reports is the
      // action's real state. Surfacing the timeout instead would tell the caller an action failed
      // when it is running or already done.
      return recovered;
    }
    if (response.type === "error") {
      if (response.payload.reasonCode === "stale_snapshot" && options.reobserveOnStaleSnapshot !== false) {
        const refreshed = await this.observe(OBSERVATION_LOOK.full, "stale_retake");
        if (refreshed.revision !== request.expectedRevision) {
          const retried = await this.request(
            "execution_request",
            {
              ...request,
              expectedRevision: refreshed.revision,
            },
            request.deadlineMs,
          );
          if (retried.type === "error") throw new Error(`bridge_rejected:${retried.payload.reasonCode}`);
          if (retried.type !== "execution_receipt") throw new Error("unexpected_execution_response");
          return retried.payload;
        }
      }
      throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    }
    if (response.type !== "execution_receipt") throw new Error("unexpected_execution_response");
    return response.payload;
  }

  /** Bounded companion text presentation; it is not a game action or capability. */
  public async presentCompanionText(request: CompanionPresentationRequest): Promise<void> {
    this.requireAuthenticated();
    const response = await this.request("companion_presentation_request", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (
      response.type !== "companion_presentation_receipt" ||
      response.payload.expressionId !== request.expressionId ||
      response.payload.presentationEpoch !== request.presentationEpoch
    )
      throw new Error("unexpected_companion_presentation_response");
  }

  /**
   * Push the player's action policy to a RUNNING Mod.
   *
   * One-way on purpose, and the answer is not a receipt frame: the Mod applies the policy and republishes its
   * capability through the `catalog_update` it already emits for every policy change, which this client already
   * validates (`#enabledActionIds`) and treats as the authoritative enabled set. Awaiting a second, correlated receipt
   * for the same fact would be two spellings of one answer.
   *
   * Returns false - it never throws for a disconnected pipe - when there is no running world to tell. That is a state
   * rather than a failure: the durable record was already committed and the next world load reads it from
   * `config.json`, which is the half of this payload that a pipe cannot deliver.
   */
  /**
   * Push the card's behaviour hooks to a RUNNING Mod.
   *
   * One-way, exactly like `pushActionPolicy`: the Mod applies the table and the scan it feeds publishes its own
   * candidates as world facts, so awaiting a receipt here would be a second spelling of an answer the fact channel
   * already carries. Returns false when no world is attached - a state rather than a failure, because a table is only
   * meaningful to a world that is running.
   */
  public pushBehaviourHooks(hooks: FarmhandBehaviourHooksRequest): boolean {
    if (!(this.transport.connected && this.#authenticated)) return false;
    try {
      this.transport.send(newEnvelope("farmhand_behaviour_hooks_request", this.scope, hooks, randomUUID()));
      return true;
    } catch {
      return false;
    }
  }
  public pushActionPolicy(policy: FarmhandActionPolicyRequest): boolean {
    if (!(this.transport.connected && this.#authenticated)) return false;
    try {
      this.transport.send(newEnvelope("farmhand_action_policy_request", this.scope, policy, randomUUID()));
      return true;
    } catch {
      return false;
    }
  }

  /** Fixed Host-owned system copy; it is never a Pi/model presentation. */
  public async presentSystemNotice(request: SystemNoticeRequest): Promise<void> {
    this.requireAuthenticated();
    const response = await this.request("system_notice_request", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "system_notice_receipt" || response.payload.noticeId !== request.noticeId)
      throw new Error("unexpected_system_notice_response");
  }

  /**
   * Broadcast one companion activity state to her own Game client.
   *
   * One-way, exactly like `pushActionPolicy`: a status is a state, not a question, so a correlated receipt would be a
   * second spelling of the same fact. Returns false - it never throws for a disconnected pipe - when there is no live
   * authenticated bridge. That is a state rather than a failure: the Player Host's own lobby reading is what the capsule
   * falls back to, and it is the half that survives a dead AI process.
   */
  public pushCompanionStatus(request: CompanionStatusRequest): boolean {
    if (!(this.transport.connected && this.#authenticated)) return false;
    try {
      this.transport.send(newEnvelope("companion_status_request", this.scope, request, randomUUID()));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Read one Mod-owned receipt by the immutable original dispatch tuple.
   * This is never an action replay: the query has no action, args, revision,
   * deadline, or cancel identity and its correlated response is deliberately
   * withheld from the unsolicited fact route.
   */
  public async queryExecutionReceipt(query: ExecutionReceiptQuery): Promise<ExecutionReceipt> {
    this.requireAuthenticated();
    const response = await this.request("execution_receipt_query", query);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "execution_receipt") throw new Error("unexpected_execution_receipt_query_response");
    if (response.payload.requestId !== query.requestId) throw new Error("execution_receipt_query_request_mismatch");
    return response.payload;
  }

  public async cancel(
    requestId: string,
    executionId: string,
    reasonCode: string,
  ): Promise<NonNullable<LocalStardewBridgeState["latestReceipt"]>> {
    this.requireAuthenticated();
    // The typed cancel identity is minted and remembered per request before
    // the envelope leaves the Host; a cancel without it can never be emitted.
    const identity = nextCancelIdentity(this.#cancelIdentities.get(requestId) ?? null);
    this.#cancelIdentities.set(requestId, identity);
    const response = await this.request("cancel_request", {
      requestId,
      executionId,
      cancelId: identity.cancelId,
      cancelEpoch: identity.cancelEpoch,
      reasonCode,
    });
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "execution_receipt") throw new Error("unexpected_cancel_response");
    return response.payload;
  }

  public async programSubmit(request: BodyProgramCandidateRequest): Promise<BodyProgramSubmitResult> {
    this.requireAuthenticated();
    const response = await this.request("program_submit", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (
      response.type !== "program_submit_result" ||
      (response.payload.snapshot !== null && response.payload.snapshot.programId !== request.programId)
    )
      return this.rejectBodyProgramProtocol(
        `program_submit:expected=program_submit_result;got=${String(response.type)};requested=${request.programId};returned=${String(response.type === "program_submit_result" ? response.payload.snapshot?.programId : "-")}`,
      );
    return response.payload;
  }

  public async programStatus(request: BodyProgramStatusRequest): Promise<BodyProgramStatusResult> {
    this.requireAuthenticated();
    const response = await this.request("program_status", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    // An unaddressed query answers the journal's newest programs, so there is no requested id for a returned snapshot to
    // match. An ADDRESSED one still must: the Mod answering about a program nobody asked for is the poison the check exists
    // for, and "no id" would silently turn that check off if it were written as an optional comparison.
    const addressed = request.programId;
    if (
      response.type !== "program_status_result" ||
      (addressed !== undefined &&
        response.payload.snapshot !== null &&
        response.payload.snapshot.programId !== addressed)
    )
      return this.rejectBodyProgramProtocol(
        `program_status:expected=program_status_result;got=${String(response.type)};requested=${addressed ?? "-"};returned=${String(response.type === "program_status_result" ? response.payload.snapshot?.programId : "-")}`,
      );
    return response.payload;
  }

  /**
   * Ask the Mod to cancel one program, fenced by the caller's STOP epoch.
   *
   * The Mod answers with the program's own snapshot on success, so the caller reads `cancelled` back from the same shape
   * a status call returns - there is no second vocabulary for "it stopped".
   */
  public async programStop(request: BodyProgramStopRequest): Promise<BodyProgramStopResult> {
    this.requireAuthenticated();
    const response = await this.request("program_stop", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (
      response.type !== "program_stop_result" ||
      (response.payload.snapshot !== null && response.payload.snapshot.programId !== request.programId)
    )
      return this.rejectBodyProgramProtocol(
        `program_stop:expected=program_stop_result;got=${String(response.type)};requested=${request.programId};returned=${String(response.type === "program_stop_result" ? response.payload.snapshot?.programId : "-")}`,
      );
    return response.payload;
  }

  public async programReprioritize(request: BodyProgramReprioritizeRequest): Promise<BodyProgramReprioritizeResult> {
    this.requireAuthenticated();
    const response = await this.request("program_reprioritize", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (
      response.type !== "program_reprioritize_result" ||
      (response.payload.snapshot !== null && response.payload.snapshot.programId !== request.programId)
    )
      return this.rejectBodyProgramProtocol(
        `program_reprioritize:expected=program_reprioritize_result;got=${String(response.type)};requested=${request.programId};returned=${String(response.type === "program_reprioritize_result" ? response.payload.snapshot?.programId : "-")}`,
      );
    return response.payload;
  }

  public async programEvents(request: BodyProgramEventsRequest): Promise<BodyProgramEventsResult> {
    this.requireAuthenticated();
    const response = await this.request("program_events", request);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "program_events_result" || response.payload.programId !== request.programId)
      return this.rejectBodyProgramProtocol(
        `program_events:expected=program_events_result;got=${String(response.type)};requested=${request.programId};returned=${String(response.type === "program_events_result" ? response.payload.programId : "-")}`,
      );
    const result = response.payload;
    if (
      result.events.length > request.pageSize ||
      result.nextCursor < request.cursor ||
      result.events.some(
        (event, index) =>
          event.programId !== request.programId ||
          event.cursor <= request.cursor ||
          event.cursor > result.nextCursor ||
          event.cursor > result.highWater ||
          (index > 0 && event.cursor <= result.events[index - 1]!.cursor),
      ) ||
      (result.events.length === 0
        ? result.nextCursor !== request.cursor
        : result.highWater < request.cursor || result.nextCursor !== result.events[result.events.length - 1]!.cursor)
    )
      return this.rejectBodyProgramProtocol(
        `program_events:cursor=${request.cursor};next=${result.nextCursor};highWater=${result.highWater};pageSize=${request.pageSize};events=${result.events.length};first=${result.events[0]?.cursor ?? "-"};last=${result.events.at(-1)?.cursor ?? "-"}`,
      );
    return result;
  }

  /**
   * The reason string is the whole point: `body_program_protocol_invalid` was reported for a run on 2026-11-06 whose
   * bridge closed after a night crossing, and that name says nothing about WHICH invariant broke. Each caller now
   * states what it expected and what it got, so the next occurrence names its own cause instead of a hunt.
   */
  private rejectBodyProgramProtocol(detail: string): never {
    this.transport.close(`body_program_protocol_invalid:${detail}`);
    throw new Error(`body_program_protocol_invalid:${detail}`);
  }

  /**
   * Name the frame the validator refused, before the close that refusal causes.
   *
   * Closing on a protocol violation is the policy; being silent about WHICH frame earned it is not. Measured round46: the
   * Mod sent one frame carrying `partially_succeeded`, `validateBridgeMessage` refused it, the transport closed, and the
   * only trace of the refusal was that close - so the turn it killed read `turn_ended_by_transport_loss:...` with no
   * frame attached, and the next reader had to reconstruct the frame from the Mod's log.
   *
   * The kind is the frame's own declared type, bounded to identifier shape and `unknown` when the refusal happened before
   * the type was proven (`invalid_envelope`, `unknown_message_type`) - so the fact never carries a payload, and never a
   * peer's arbitrary text. One per connection by construction: a refusal closes the transport and `receive` refuses
   * frames from a closed one, so there is no population here to cap and nothing to omit.
   */
  private publishFrameRefusal(message: BridgeMessage, validatorCode: string): void {
    const type = (message as { type?: unknown }).type;
    const kind =
      validatorCode !== "unknown_message_type" && typeof type === "string" && FRAME_KIND_PATTERN.test(type)
        ? type
        : "unknown";
    // WHICH CLAUSE, for a receipt: `invalid_receipt` alone named nothing while six clauses could produce it.
    const receiptClause =
      kind === "execution_receipt" && validatorCode === "invalid_receipt"
        ? `:${describeReceiptRefusalClause((message as { payload?: unknown }).payload) ?? "unknown_clause"}`
        : "";
    for (const listener of this.#diagnosticListeners)
      listener({
        stage: "bridge_frame_refused",
        reasonCode: `bridge_frame_refused:${kind}:${validatorCode}${receiptClause}`,
      });
    // AND IT GOES SOMEWHERE A RUN KEEPS. Measured `multiplayer-loop-dfa64643`: the transport closed with
    // `invalid_snapshot:activeExecution`, the diagnostic was published to a listener set that production never subscribes to,
    // and the only trace left was the close itself - so the run could not say WHICH frame it was, and the defect could not be
    // acted on after the fact. A refusal closes the connection, so this is one bounded line per connection, carries the frame's
    // own declared type and the validator's clause (never a payload), and lands in the Host's own log where the run keeps it.
    process.stderr.write(`[GameBuddy-diagnostic] bridge_frame_refused:${kind}:${validatorCode}${receiptClause}\n`);
  }

  /**
   * Confirms only that a validated Mod-originated control fact was synchronously
   * delivered to the Host listener. It is not a model, action, or presentation receipt.
   */
  public acknowledgePlayerControl(controlId: string, sourceEventId: string): void {
    this.requireAuthenticated();
    this.transport.send(
      newEnvelope("player_control_receipt", this.scope, { controlId, sourceEventId, status: "accepted" }, controlId),
    );
  }

  /**
   * Close the transport, naming WHY.
   *
   * The reason must survive the boundary: a caller that closes the bridge does so for a reason it already knows,
   * and dropping it made every consumer see the transport's generic default. Measured 2026-10-17 on the first
   * multi-day run: the launcher decided a named cause, the client reported `local_close`, and the run's only
   * failure was unattributable - the same defect this file's `normalizeDisconnectReasonCode` was written for one
   * layer down.
   */
  public close(reasonCode = "local_close"): void {
    this.transport.close(reasonCode);
  }
  public onFact(listener: (fact: LocalStardewBridgeFact) => void): () => void {
    this.#factListeners.add(listener);
    return () => this.#factListeners.delete(listener);
  }
  public onConnectionFact(listener: (fact: LocalStardewConnectionFact) => void): () => void {
    this.#connectionListeners.add(listener);
    return () => this.#connectionListeners.delete(listener);
  }
  public onDiagnostic(listener: (diagnostic: LocalStardewBridgeDiagnostic) => void): () => void {
    this.#diagnosticListeners.add(listener);
    return () => this.#diagnosticListeners.delete(listener);
  }

  private async hello(deadlineMs?: number): Promise<void> {
    const response = await this.request("hello", { token: this.token }, deadlineMs);
    if (response.type === "error") throw new Error(`bridge_rejected:${response.payload.reasonCode}`);
    if (response.type !== "hello_ack") throw new Error("unexpected_hello_response");
    if (response.payload.policyIdentity === undefined) throw new Error("invalid_policy_identity");
    if (
      this.expectedRuntimeAttestation !== undefined &&
      (response.payload.runtimeRole !== this.expectedRuntimeAttestation.runtimeRole ||
        response.payload.launchGeneration !== this.expectedRuntimeAttestation.launchGeneration)
    ) {
      throw new Error("bridge_runtime_attestation_mismatch");
    }
    this.#authenticated = true;
    this.#sessionId = response.payload.sessionId;
    this.#capabilities = Object.freeze([...response.payload.capabilities]);
    this.#catalogRegistrations = Object.freeze([...response.payload.registrations]);
    this.#catalogRevision = response.payload.catalogRevision;
    this.#policyIdentity = Object.freeze({ ...response.payload.policyIdentity });
    this.#acceptedPolicyIdentityValues.add(response.payload.policyIdentity.value);
    this.#enabledActionIds = Object.freeze([...response.payload.enabledActionIds]);
  }

  private request(
    type: OutboundRequestType,
    payload: Record<string, unknown>,
    deadlineMs?: number,
  ): Promise<BridgeMessage> {
    if (!this.transport.connected) return Promise.reject(new Error("pipe_disconnected"));
    const timeoutMs = deadlineMs === undefined ? 5_000 : deadlineMs - Date.now();
    if (timeoutMs <= 0) return Promise.reject(new Error("bridge_connect_deadline_exceeded"));
    const correlationId = randomUUID();
    const message = newEnvelope(type, this.scope, payload as never, correlationId);
    return new Promise<BridgeMessage>((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(correlationId);
        this.#rememberAbandoned(correlationId);
        reject(new Error(deadlineMs === undefined ? "bridge_response_timeout" : "bridge_connect_deadline_exceeded"));
      }, timeoutMs);
      this.#pending.set(correlationId, { type, resolve: resolvePromise, reject, timer });
      try {
        this.transport.send(message);
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(correlationId);
        reject(error);
      }
    });
  }

  /** Remember that this correlation WAS asked and is no longer awaited, bounded by `ABANDONED_CORRELATION_MEMORY`. */
  #rememberAbandoned(correlationId: string): void {
    this.#abandonedCorrelations.add(correlationId);
    if (this.#abandonedCorrelations.size > ABANDONED_CORRELATION_MEMORY) {
      const oldest = this.#abandonedCorrelations.values().next().value;
      if (oldest !== undefined) this.#abandonedCorrelations.delete(oldest);
    }
  }

  private receive(json: string): void {
    // A transport that already closed this generation must never accept a
    // later inbound frame, including one buffered in the same pipe chunk.
    if (!this.transport.connected) return;
    let message: BridgeMessage;
    try {
      // Plain JSON.parse: the Mod's own serializer (BridgeProtocol.TrySerialize, System.Text.Json over typed records) cannot
      // emit the same object key twice, and a duplicate could not survive `validateBridgeMessage` below anyway — a
      // duplicate would take JSON.parse's last value, and that value is what the exact-key schemas then judge.
      message = JSON.parse(json) as BridgeMessage;
    } catch {
      this.transport.close("malformed_inbound_json");
      return;
    }
    // A narrow pre-validation discriminator adds observability only for a
    // purported native control event. It proves the frame reached Node but
    // grants no authority; validateBridgeMessage below still decides whether
    // the adapter may use it.
    if (isPurportedPlayerControlSemanticEvent(message)) {
      for (const listener of this.#diagnosticListeners)
        listener({ stage: "native_chat_bridge_inbound_frame_received", reasonCode: "received" });
    }
    const fault = validateBridgeMessage(message, this.scope);
    const bodyProgramPending = this.#pending.get(message.correlationId);
    if (fault !== null && bodyProgramPending !== undefined && isBodyProgramRequest(bodyProgramPending.type)) {
      // Name the frame and the fault: a body-program reply the validator refuses used to close the bridge with the
      // bare code, which cannot be told apart from a wrong-program snapshot or a cursor regression.
      const detail = `frame_validation:pending=${bodyProgramPending.type};got=${String(message.type)};fault=${fault}`;
      this.publishFrameRefusal(message, fault);
      this.#pending.delete(message.correlationId);
      clearTimeout(bodyProgramPending.timer);
      bodyProgramPending.reject(new Error(`body_program_protocol_invalid:${detail}`));
      this.transport.close(`body_program_protocol_invalid:${detail}`);
      return;
    }
    if (
      fault !== null ||
      message.type === "hello" ||
      message.type === "observe_request" ||
      message.type === "navigation_read_request" ||
      message.type === "observe_scene_request" ||
      message.type === "execution_request" ||
      message.type === "execution_receipt_query" ||
      message.type === "cancel_request" ||
      message.type === "companion_presentation_request" ||
      message.type === "system_notice_request" ||
      message.type === "farmhand_action_policy_request" ||
      message.type === "program_submit" ||
      message.type === "program_status" ||
      message.type === "program_events" ||
      message.type === "player_control_receipt"
    ) {
      // A diagnosis is only usable when it names a problem. diagnoseBridgeMessage returns
      // its SUCCESS sentinel ("accepted") for anything it has no rule for, and the old
      // `diagnose(...) ?? fault` used that truthy string as the close reason — turning
      // "I do not recognise this fault" into a bogus reason that hides the real one. That
      // is exactly how a rejected snapshot surfaced as `bridge_disconnected:accepted`.
      // The two frames whose refusal has enough members to be worth naming. A snapshot's families and a handshake's
      // members are each a list of unrelated predicates behind one code, and a live failure that names only the code
      // cannot be acted on (see `helloAckMemberFaults`). Every other frame's code already names its own rule.
      const diagnosis =
        fault === "invalid_snapshot" || fault === "invalid_hello_ack"
          ? diagnoseBridgeMessage(message, this.scope)
          : null;
      const reasonCode =
        diagnosis !== null && diagnosis !== "accepted" ? diagnosis : (fault ?? "unexpected_inbound_request");
      // The externally visible diagnostic taxonomy is deliberately narrower
      // than protocol internals. It never includes a frame, player text,
      // identity, scope, credential, or an implementation type name.
      const diagnosticReasonCode = reasonCode === "invalid_semantic_event" ? "malformed_player_control" : reasonCode;
      for (const listener of this.#diagnosticListeners)
        listener({ stage: "native_chat_bridge_inbound_rejected", reasonCode: diagnosticReasonCode });
      this.publishFrameRefusal(message, reasonCode);
      this.transport.close(reasonCode);
      return;
    }
    if (message.type === "semantic_event" && isPlayerControlSemanticEvent(message)) {
      for (const listener of this.#diagnosticListeners)
        listener({ stage: "native_chat_bridge_player_control_validated", reasonCode: "accepted" });
    }
    const pending = this.#pending.get(message.correlationId);
    if (message.type === "hello_ack" && pending?.type !== "hello") {
      this.transport.close("unexpected_hello_ack");
      return;
    }
    if (message.type === "error") {
      // An error frame is the typed response to the exact request it refuses, and the caller that asked owns what
      // to do with it: `execute` answers `stale_snapshot` with one re-observe and one re-dispatch, and every other
      // refusal is surfaced as `bridge_rejected:<reasonCode>`. Settling the pending call here would pre-empt that
      // policy and hand the refusal to the caller as an opaque string, so record it and let the normal response
      // path below deliver the frame. (A Mod refusal proves no write; an opaque message reads as an unknown write.)
      this.#latestReasonCode = message.payload.reasonCode;
      for (const listener of this.#diagnosticListeners)
        listener({ stage: "mod_refusal_received", reasonCode: message.payload.reasonCode });
    }
    // A QUERY RESPONSE is a solicited recovery result. Its only consumer is
    // the caller (the reconnect supervisor), which then routes it through the
    // coordinator's normal receipt admission. Never race that authority with
    // an unsolicited fact listener or mutable adapter receipt state for the
    // same exact frame.
    const isSolicitedReceiptQueryResponse =
      pending?.type === "execution_receipt_query" && message.type === "execution_receipt";
    // AN `execution_receipt` THAT ANSWERS A PENDING REQUEST IS AN ANSWER, NOT A FACT.
    //
    // The fact stream is the UNSOLICITED push: the Mod publishes every receipt it mints
    // (`ExecutionManager.AddTrace` -> `ModEntry.PublishReceipt` -> `BridgeSession.TryCreateReceiptEvent`,
    // correlated to the receipt's own requestId) so a consumer learns about work it did not ask for - a held park
    // resolving, a body settling ticks later, a lifecycle transition. The SAME receipt also travels back as the
    // response to the `execution_request` that asked for it (and to a `cancel_request`, and again to a replay of
    // a settled request), correlated to that envelope. Both frames are byte-identical, so a consumer listening for
    // facts counted one execution's terminal TWICE: measured 2026-11-09 in two live slices - one `feed_animal`
    // execution published `succeeded/hay_placed_in_trough` twice and one `pet_farm_animal` execution published
    // `rejected/farm_animal_already_petted_today` twice, while a `collect_animal_product` execution published one.
    //
    // Which layer knows the difference: only this one. The Mod cannot suppress the duplicate, because the answer
    // to a replayed request is legitimately re-sent and the fact is what a consumer that never asked depends on.
    // The pending-request set decides it - the same source `isSolicitedReceiptQueryResponse` reads - and NOT a
    // property of the payload: a pushed fact is correlated to the receipt's requestId, which is never a correlation
    // this client is waiting on.
    const isSolicitedReceiptAnswer = pending !== undefined && message.type === "execution_receipt";
    const isSolicitedNavigationResponse =
      pending?.type === "navigation_read_request" && message.type === "navigation_read_result";
    const isSolicitedObserveSceneResponse =
      pending?.type === "observe_scene_request" && message.type === "observe_scene_result";
    let snapshotAdmitted = true;
    if (message.type === "navigation_read_result" && !isSolicitedNavigationResponse) {
      this.transport.close("unexpected_navigation_read_result");
      return;
    }
    if (message.type === "observe_scene_result" && !isSolicitedObserveSceneResponse) {
      this.transport.close("unexpected_observe_scene_result");
      return;
    }
    if (message.type === "snapshot_delta" && pending?.type !== "observe_request") {
      this.transport.close("unexpected_snapshot_delta");
      return;
    }
    if (isBodyProgramResponse(message.type) && (pending === undefined || !isBodyProgramRequest(pending.type))) {
      // A reply to a request this client STOPPED WAITING FOR is late news, never a protocol violation. `request`'s own
      // deadline removed the correlation, so the peer's answer arrives with nothing to match it - and closing the
      // attachment for that loses the live game to our own timer. The rule is the snapshot channel's, stated there and
      // applied here: our own lateness never tears down the bridge. A frame answering a correlation this client never
      // sent stays fatal below, because that is the shape a foreign or replayed frame arrives in.
      if (pending === undefined && this.#abandonedCorrelations.delete(message.correlationId)) {
        const kind =
          typeof message.type === "string" && FRAME_KIND_PATTERN.test(message.type) ? message.type : "unknown";
        for (const listener of this.#diagnosticListeners)
          listener({ stage: "bridge_late_reply_dropped", reasonCode: `bridge_late_reply_dropped:${kind}` });
        return;
      }
      this.transport.close(
        `body_program_protocol_invalid:unsolicited:got=${String(message.type)};pending=${String(pending?.type ?? "none")}`,
      );
      return;
    }
    if (pending !== undefined && !isExpectedResponse(pending.type, message.type)) {
      this.#pending.delete(message.correlationId);
      clearTimeout(pending.timer);
      pending.reject(
        new Error(
          isBodyProgramRequest(pending.type)
            ? `body_program_protocol_invalid:mismatched:pending=${pending.type};got=${String(message.type)}`
            : pending.type === "navigation_read_request"
              ? "unexpected_navigation_read_response"
              : "unexpected_bridge_response",
        ),
      );
      if (isBodyProgramRequest(pending.type))
        this.transport.close(
          `body_program_protocol_invalid:mismatched:pending=${pending.type};got=${String(message.type)}`,
        );
      return;
    }
    if (message.type === "hello_ack") {
      if (message.payload.policyIdentity === undefined) {
        this.transport.close("invalid_hello_ack");
        return;
      }
      this.#snapshot = null;
      this.#initialSnapshotReceived = false;
      this.#latestReceipt = null;
      this.#catalogRevision = message.payload.catalogRevision;
      this.#policyIdentity = Object.freeze({ ...message.payload.policyIdentity });
      this.#acceptedPolicyIdentityValues.add(message.payload.policyIdentity.value);
      this.#enabledActionIds = Object.freeze([...message.payload.enabledActionIds]);
      this.#capabilities = Object.freeze([...message.payload.capabilities]);
      this.#catalogRegistrations = Object.freeze([...message.payload.registrations]);
      this.#latestReasonCode = null;
      this.#bodyProgramUnavailableReason =
        typeof message.payload.bodyProgramUnavailableReason === "string"
          ? message.payload.bodyProgramUnavailableReason
          : null;
    } else if (message.type === "body_node_admission_challenge") {
      const bodyNodeAdmissionHandler = this.#bodyNodeAdmissionHandler;
      if (!this.#authenticated || bodyNodeAdmissionHandler === undefined) {
        this.transport.close("body_node_admission_unavailable");
        return;
      }
      if (this.#bodyNodeAdmissionCorrelations.has(message.correlationId)) {
        this.transport.close("body_node_admission_duplicate");
        return;
      }
      this.#bodyNodeAdmissionCorrelations.add(message.correlationId);
      void bodyNodeAdmissionHandler(message.payload).then(
        (result) => {
          if (!(this.transport.connected && this.#authenticated)) return;
          if (!this.#bodyNodeAdmissionCorrelations.has(message.correlationId)) return;
          const response = newEnvelope("body_node_admission_result", this.scope, result, message.correlationId);
          try {
            this.transport.send(response);
          } catch {
            this.transport.close("body_node_admission_result_write_failed");
          }
        },
        () => {
          this.#bodyNodeAdmissionCorrelations.delete(message.correlationId);
          if (this.transport.connected) this.transport.close("body_node_admission_unavailable");
        },
      );
    } else if (message.type === "catalog_update") {
      if (message.payload.policyIdentity === undefined) {
        this.transport.close("invalid_catalog_update");
        return;
      }
      const registeredIds = new Set(
        this.#catalogRegistrations
          .filter((registration) => registration.kind === "execution")
          .map((registration) => registration.actionId),
      );
      if (
        !this.#authenticated ||
        this.#catalogRevision === undefined ||
        this.#policyIdentity === undefined ||
        message.payload.catalogRevision !== this.#catalogRevision ||
        message.payload.policyIdentity.capabilityRevision <= this.#policyIdentity.capabilityRevision ||
        this.#acceptedPolicyIdentityValues.has(message.payload.policyIdentity.value) ||
        message.payload.enabledActionIds.some((actionId) => !registeredIds.has(actionId))
      ) {
        this.transport.close("invalid_catalog_update_authority");
        return;
      }
      this.#catalogRevision = message.payload.catalogRevision;
      this.#policyIdentity = Object.freeze({ ...message.payload.policyIdentity });
      this.#acceptedPolicyIdentityValues.add(message.payload.policyIdentity.value);
      this.#enabledActionIds = Object.freeze([...message.payload.enabledActionIds]);
      this.#catalogRefreshGeneration++;
      // Catalog availability is immutable per publication. Do not rewrite an
      // old snapshot into the new revision; the next fresh observe must bind it.
      this.#snapshot = null;
      this.#fullSnapshotBase = null;
      void this.refreshAfterCatalogUpdate().catch(() => undefined);
    } else if (message.type === "snapshot") {
      // A delayed or publication-stale snapshot is still the response to its
      // exact observe correlation. Never let a stale payload replace the last
      // admitted state or tear down the bridge; a solicited one is rejected
      // fail-closed below so its caller can only chase the current generation.
      snapshotAdmitted = this.acceptSnapshot(message.payload);
      if (snapshotAdmitted) this.#initialSnapshotReceived = true;
    } else if (message.type === "snapshot_delta") {
      snapshotAdmitted = this.acceptSnapshotDelta(message.payload);
      if (snapshotAdmitted) this.#initialSnapshotReceived = true;
    } else if (message.type === "execution_receipt" && !isSolicitedReceiptQueryResponse) {
      this.#latestReceipt = message.payload;
      // The Mod mints a fresh revision for every durable execution receipt and
      // the presentation gate requires expectedRevision == executions.Revision.
      // Synchronize the admitted snapshot's monotonic revision (nothing else)
      // so an Agent turn that drove a native action can still present its
      // companion text without an extra observe race. Never rewrite world
      // fields; a later fresh observe reconciles the full projection.
      const currentSnapshot = this.#snapshot;
      if (currentSnapshot !== null && message.payload.revision > currentSnapshot.revision) {
        this.#snapshot = Object.freeze({
          ...currentSnapshot,
          revision: message.payload.revision,
        });
        // The revision advanced but the world fields are still from before the
        // action; the next solicited snapshot replaces them. That snapshot may
        // legitimately carry the same revision (see acceptSnapshot), which is
        // exactly how the real post-action location reaches the Agent.
      }
    } else if (message.type === "semantic_event" || message.type === "lifecycle") {
      this.#latestReasonCode = message.payload.reasonCode;
    }
    const inboundFact: LocalStardewBridgeFact | null =
      message.type === "snapshot_delta" && snapshotAdmitted && this.#snapshot !== null
        ? ({ ...message, type: "snapshot", payload: this.#snapshot } as LocalStardewBridgeFact)
        : message.type === "snapshot" && snapshotAdmitted
          ? message
          : message.type === "execution_receipt" ||
              message.type === "semantic_event" ||
              message.type === "lifecycle" ||
              message.type === "world_fact"
            ? message
            : null;
    if (!isSolicitedReceiptAnswer && inboundFact !== null) {
      try {
        for (const listener of this.#factListeners) listener(inboundFact);
      } catch (error) {
        const reasonCode = factListenerFailureReasonCode(inboundFact, error);
        for (const listener of this.#diagnosticListeners)
          listener({ stage: "native_chat_bridge_fact_listener_failed", reasonCode });
        this.transport.close(reasonCode);
        return;
      }
    }
    if (pending !== undefined) {
      this.#pending.delete(message.correlationId);
      clearTimeout(pending.timer);
      if ((message.type === "snapshot" || message.type === "snapshot_delta") && !snapshotAdmitted) {
        // A solicited observe whose snapshot failed admission is fail-closed:
        // it must never surface an un-admitted projection to the caller.
        pending.reject(new Error("observe_snapshot_not_admitted"));
      } else {
        pending.resolve(message);
      }
    }
  }

  private acceptSnapshot(snapshot: Snapshot): boolean {
    // A snapshot is always the response to a solicited observe: the protocol has
    // no unsolicited snapshot push, so the caller asked for the world as it is
    // now and is entitled to receive it.
    //
    // `revision` is the ACTION-TRANSACTION version, not a world frame counter. The
    // Mod mints a new one when a handler is dispatched or a receipt is published,
    // and mutates nothing else -- so in a live world it stays put while the world
    // does not: time advances, villagers walk their schedules, a Pet wanders. The
    // earlier rule treated "same revision" as "duplicate frame" and refused it,
    // which reads a static-sandbox assumption (world changes only when the
    // companion acts) into a 60Hz simulation.
    //
    // That misfiled a READ as a STALE WRITE. A solicited observe whose payload
    // carried real world fields was rejected before the caller ever saw it, and
    // the caller could not recover: nothing generates a new revision while the
    // companion stands still, so there was no newer revision to chase, and the
    // client fell back to a cached projection that described a place the world had
    // already left. Concretely, a driver watching a Pet could only ever see the
    // instant of its first observation, so it could never notice the Pet settle.
    //
    // Authorisation is unaffected and stays exactly as strict. Isolation is scope
    // (integration/save/world/player/companion), authority is policyIdentity, and
    // both capability checks below -- catalogRevision and enabledActionIds -- are
    // untouched. Action CAS is untouched too: it compares the request's
    // expectedRevision to the admitted revision, and this only decides whether a
    // projection may be shown, never what revision a request may claim against.
    // Replaying an OLDER revision is still refused. That is the property the
    // receipt path relies on: a receipt may advance the cached revision while the
    // world fields still describe the pre-action moment, and the next solicited
    // observe must be able to fill them in without an older frame ever replacing a
    // newer one. Out-of-order substitution is not a hazard here: pending requests
    // are matched by correlationId on a single ordered pipe, so each response
    // resolves its own call.
    if (
      snapshot.catalogRevision !== this.#catalogRevision ||
      !sameActionIds(snapshot.enabledActionIds, this.#enabledActionIds ?? []) ||
      (this.#snapshot !== null && snapshot.revision < this.#snapshot.revision)
    )
      return false;
    const frozen = Object.freeze({
      ...snapshot,
      capabilities: Object.freeze([...snapshot.capabilities]),
      enabledActionIds: Object.freeze([...snapshot.enabledActionIds]),
    });
    this.#snapshot = frozen;
    this.#fullSnapshotBase = frozen;
    return true;
  }

  private acceptSnapshotDelta(delta: SnapshotDelta): boolean {
    const base = this.#fullSnapshotBase;
    if (
      !this.#authenticated ||
      base === null ||
      delta.spatialRevision !== base.revision ||
      delta.catalogRevision !== this.#catalogRevision ||
      !sameActionIds(delta.enabledActionIds, this.#enabledActionIds ?? []) ||
      (this.#snapshot !== null && delta.revision < this.#snapshot.revision)
    )
      return false;
    const merged: Record<string, unknown> = { ...base };
    for (const key of SNAPSHOT_BODY_DELTA_FIELDS) delete merged[key];
    for (const key of SNAPSHOT_BODY_DELTA_FIELDS) {
      const value = delta[key];
      if (value !== undefined) merged[key] = value;
    }
    this.#snapshot = Object.freeze({
      ...(merged as Snapshot),
      capabilities: Object.freeze([...delta.capabilities]),
      enabledActionIds: Object.freeze([...delta.enabledActionIds]),
      ...(delta.pendingLevelUps === undefined ? {} : { pendingLevelUps: Object.freeze([...delta.pendingLevelUps]) }),
      ...(delta.pendingLevelUpChoices === undefined
        ? {}
        : { pendingLevelUpChoices: Object.freeze([...delta.pendingLevelUpChoices]) }),
      ...(delta.professions === undefined ? {} : { professions: Object.freeze([...delta.professions]) }),
    });
    return true;
  }

  private requireAuthenticated(): void {
    if (!(this.transport.connected && this.#authenticated)) throw new Error("bridge_not_authenticated");
  }
}

/** Safe discriminator used only for a content-free inbound-stage label. */
function isPurportedPlayerControlSemanticEvent(message: unknown): boolean {
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const record = message as Record<string, unknown>;
  if (
    record.type !== "semantic_event" ||
    !record.payload ||
    typeof record.payload !== "object" ||
    Array.isArray(record.payload)
  )
    return false;
  const kind = (record.payload as Record<string, unknown>).kind;
  return kind === "player_input" || kind === "stop_all";
}

function isExpectedResponse(requestType: OutboundRequestType, responseType: BridgeMessage["type"]): boolean {
  if (responseType === "error") return true;
  switch (requestType) {
    case "hello":
      return responseType === "hello_ack";
    case "observe_request":
      return responseType === "snapshot" || responseType === "snapshot_delta";
    case "navigation_read_request":
      return responseType === "navigation_read_result";
    case "destination_index_request":
      return responseType === "destination_index_result";
    case "data_query_request":
      return responseType === "data_query_result";
    case "tile_area_request":
      return responseType === "tile_area_result";
    case "player_social_query_request":
      return responseType === "player_social_query_result";
    case "observe_scene_request":
      return responseType === "observe_scene_result";
    case "execution_request":
    case "execution_receipt_query":
    case "cancel_request":
      return responseType === "execution_receipt";
    case "companion_presentation_request":
      return responseType === "companion_presentation_receipt";
    case "system_notice_request":
      return responseType === "system_notice_receipt";
    case "companion_status_request":
      // One-way: the Mod answers this frame with nothing, so no response can ever match it. It reaches `request()` only
      // through a caller's mistake, which is answered rather than hung.
      return false;
    case "program_submit":
      return responseType === "program_submit_result";
    case "program_status":
      return responseType === "program_status_result";
    case "program_stop":
      return responseType === "program_stop_result";
    case "program_reprioritize":
      return responseType === "program_reprioritize_result";
    case "program_events":
      return responseType === "program_events_result";
    default:
      return assertNever(requestType);
  }
}

function isBodyProgramRequest(type: OutboundRequestType): boolean {
  return type === "program_submit" || type === "program_status" || type === "program_events";
}
function isBodyProgramResponse(type: BridgeMessage["type"]): boolean {
  return type === "program_submit_result" || type === "program_status_result" || type === "program_events_result";
}

function sameActionIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((actionId, index) => actionId === right[index]);
}

function isPlayerControlSemanticEvent(message: BridgeMessage): boolean {
  return (
    message.type === "semantic_event" &&
    (message.payload.kind === "player_input" || message.payload.kind === "stop_all")
  );
}

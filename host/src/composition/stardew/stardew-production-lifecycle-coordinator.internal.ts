import {
  consumeComposedReferenceGameBrowserLifecycleActivationAdmission,
  type ComposedReferenceGameBrowserLifecycleActivationAdmission,
  type ComposedReferenceGameBrowserLifecycleActivationIssuer,
} from "../../composed-reference-game-browser.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import type { GameOperationalGateEvidence } from "../../game-operational-gate-evidence.js";
import type { ConnectedSemanticGameLease } from "../../continuity-semantic-deployment-composition/continuity-semantic-game-facade.internal.js";
import { randomBytes, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  admitStardewInstallation,
  STARDEW_REPARSE_POINT_REFUSED,
  type AdmittedStardewInstallation,
} from "../../games/stardew/stardew-installation-admission.js";
import {
  publishStardewReadyInstallationRegistration,
  readStardewInstallationRegistration,
} from "../../games/stardew/stardew-installation-registration.internal.js";
import {
  STARDEW_MOD_LOADER_MISSING,
  STARDEW_NOT_A_STARDEW_INSTALL,
  createWindowsGogDiscoveryProposal,
  createWindowsMicrosoftStoreDiscoveryProposal,
  probeStardewGameRoot,
  requireStardewGameInstalled,
  requireStardewModLoaderInstalled,
} from "../../stardew-game-install/discovery.js";
import { companionModOutcomeFor } from "../../stardew-game-install/desktop-entry-mod-deployment.js";
import { deployStardewCompanionMod, readStardewCompanionModPackage } from "../../stardew-game-install/deployment.js";
import { createPublishedWindowsReparseInspector } from "../../windows-reparse-inspector/index.js";
import { probeWindowsStardewGuardianObjects } from "../../composition/stardew/stardew-guardian-object-presence.js";
import {
  selectStardewFolder,
  type WindowsStardewFolderPickerCapability,
} from "../../windows-stardew-folder-picker/index.js";
import {
  createStardewInstallationDiscoveryProvider,
  createWindowsSteamInstallationSource,
  STARDEW_CANDIDATE_INVALID,
} from "../../windows-stardew-installation-discovery/index.js";
import { readIdentityProfile } from "../../identity-profile.js";
import { STARDEW_ACTION_ADAPTERS } from "../../games/stardew/tools/action-registry.js";
import { cancelSafeHookActionIdsFromAdapters, effectiveBehaviourHooks, validateBehaviourHooks } from "../../behaviour-hooks.js";
import { resolveRuntimePaths } from "../../runtime-identity.js";
import { createStardewPrivateBootstrapComposition } from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.internal.js";
import type {
  StardewBootstrapRegistrationReconcileReport,
  StardewPrivateBootstrapInternalComposition,
  StardewCabinOccupancyEvidence,
  StardewCabinQuarantineReleaseRefusal,
  StardewManifestHandoffCoordinator,
} from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.js";
import type { StardewOwnedPlayerHostBootstrap } from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.js";
import {
  StardewPlayerSettingsStore,
  type StardewPlayerSettings,
  type StardewPlayerSettingsUpdate,
} from "../../games/stardew/stardew-player-settings.js";
import {
  projectStardewModActionPolicy,
  projectStardewModActionPolicyFrame,
  type StardewModActionPolicyProjection,
} from "../../games/stardew/stardew-mod-action-policy-projection.js";
import { STARDEW_ACTION_FAMILIES } from "../../games/stardew/stardew-action-families.js";
import {
  createStardewOwnedFarmhandGameSessionMaterializer,
  type StardewFarmhandGameSessionFacade,
  type StardewOwnedFarmhandGameSessionMaterializer,
} from "./stardew-owned-farmhand-game-session-materializer.internal.js";
import {
  didStardewOwnedPlayerHostStageCEnterControlledLaunch,
  finalizeRecoveredPlayerHostAiSettledRuntimeAttempt,
  isManifestHandoffUncertainRefusal,
  openRecoverableStardewBootstrapOwner,
  readRecoverableStardewBootstrapOwnerRecoveryBinding,
  STARDEW_BOOTSTRAP_OWNER_RECOVERY_TERMINAL_REFUSAL,
  stardewCabinQuarantineRefusalOf,
  type StardewManifestHandoffChoice,
  type StardewRecoverableBootstrapOwner,
} from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.js";
import { decideStardewCabinQuarantineStep } from "../../games/stardew/lifecycle/stardew-cabin-quarantine-forward-step.internal.js";
import type {
  GameCreateCommandV1,
  GameCreateResultV1,
  GameDisconnectCommandV1,
  GameEndgameCommandV1,
  GameEndgameResultV1,
  GameFactPatchV1,
  GamePrerequisitesSetupCommandV1,
  GameLaunchCommandV1,
  GameResumeCancelCommandV1,
  GameResumeCancelResultV1,
  GameResumeResultV1,
  GameResumeCommandV1,
  GameReopenActionAuthorityCommandV1,
  GameReopenActionAuthorityResultV1,
  GameStopCommandV1,
  StardewCabinChoicesV1,
  StardewCabinConfirmCommandV1,
  StardewCabinConfirmResultV1,
  StardewCabinOccupancyAnswerV1,
  StardewPlayerSettingsCommandV1,
  StardewPlayerSettingsV1,
} from "../../game-browser-contract/index.js";
import type { StopOwnedAiClientResult } from "../../games/stardew/stardew-ai-client-process-owner.js";
import {
  createStardewWorldBindingResolverFromGameAuthority,
  type CreateWorldBindingSeam,
  STARDEW_GAME_INTEGRATION_ID,
  type StardewWorldBindingResolver,
} from "../../games/stardew/stardew-owned-farmhand-game-world-binding-resolver.internal.js";
import {
  createStardewIssuedJoinManifestSource,
  createStardewWorldCreationBindingSeam,
  STARDEW_GAME_CREATE_CANCELLED,
} from "../../games/stardew/stardew-owned-farmhand-game-world-creation-seam.internal.js";
import type { SemanticGameProductionAuthority } from "../../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import type {
  ProductionGameSessionBindingInput,
  ProductionGameSessionCreateInput,
  ProductionGameSessionMetadata,
  ProductionGameSessionWorldBinding,
  ProductionGameSessionWorldBindingInput,
  ProductionGameSessionWorldBindingSlotHolder,
  ProductionGameSessionWorldBindingSlotReleaseInput,
  ProductionGameSessionWorldBindingTerminalInput,
} from "../../continuity-semantic-store/continuity-semantic-production-store.js";
import type { RedactedRecoveryOutcome, RoleLaunchOperation } from "../../containment/runtime/contract/game-runtime.js";
import { FarmhandBridgeConnectionNotAvailableError } from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.js";
import { createStardewRoleLifecycleFacade, type StardewRoleLifecycleReader } from "../../games/stardew/stardew-role-lifecycle-facade.js";
import type { HostGameLifecycleSnapshot } from "../../game-status/game-status.js";
import { composeCoordinatorRoleLifecycleView } from "../../games/stardew/lifecycle/stardew-role-lifecycle-projection.internal.js";
import {
  STARDEW_GAME_LIFECYCLE_INITIAL_STATE,
  hasGameLifecycleTransition,
  isGameLifecycleClosing,
  isGameLifecyclePlayerHostUp,
  type StardewGameLifecycleState,
} from "../../games/stardew/lifecycle/stardew-game-lifecycle-state.internal.js";
import type {
  StardewOwnedPlayerHostStageCResult,
  StardewOwnedAiClientStageDResult,
  StardewContainedPlayerHostLaunchSeam,
  StardewContainedAiClientLaunchSeam,
  StardewPlayerHostRuntimeLaunchCollaborator,
} from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.js";
import { readStardewOwnerRecoveryDriver } from "../../composition/stardew/stardew-guardian-platform.js";
import type {
  StardewCompanionModOutcome,
  StardewFolderPickerCapability,
  StardewInstallationDiscoveryView,
  StardewLifecyclePlatform,
  StardewOwnerRecoveryRequest,
} from "../../games/stardew/lifecycle/stardew-lifecycle-platform-ports.js";

export type StardewPrivateActivationSnapshot = Readonly<{
  schemaVersion: 1;
  requestId: string;
  authorityGeneration: number;
  revision: number;
  /**
   * The one Game lifecycle state. The browser never reads this word directly: it reaches
   * the surface through `game.state.read`, which projects it (see
   * `stardew-game-lifecycle-state.internal.ts` for the graph and the projection rule).
   */
  state: StardewGameLifecycleState;
}>;

export type StardewLifecycleActivationIssuerBindingSink = Readonly<{
  bindBrowserAdmissionIssuer(issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer): void;
}>;

export type StardewGameSurfaceAttachmentView = Readonly<{
  status: "none" | "attached";
  generation: number;
  /**
   * Coordinator-owned resume phase vocabulary. The fresh resume activation
   * projects `reconnecting` while the attempt is accepted/pending, `syncing`
   * while the fresh bridge/session construction, observation and Game-owned
   * conversation runtime are being established, and `connected_idle` exactly
   * when the resumed world is attached with actions paused
   * (ready-actions-paused; see the action authority view). The browser-facing
   * layer maps this vocabulary onto its schema in the projection slice.
   */
  connectionStatus:
    | "none"
    | "connected_idle"
    | "reconnecting"
    | "syncing"
    | "stopping"
    | "stopped"
    | "failed"
    | "disconnected";
}>;

/**
 * The cabin this attachment bound: the Mod's own identity for it, and the word the offer list rendered for that
 * identity at the moment the press named it.
 *
 * Both halves travel together on purpose. The identity is content - it names a cabin in the world's own document -
 * while the word is only a rendering of that identity's position in that document, so a word published without the
 * identity could be re-attributed to a different cabin by the next reader.
 */
export type StardewGameSurfaceAttachmentCabinView = Readonly<{ cabinId: string; label: string }>;

export type StardewGameSurfaceAttachmentReader = Readonly<{
  readAttachmentView(): StardewGameSurfaceAttachmentView;
  /**
   * The cabin the attachment bound, or `null` for an attachment this lifecycle did not establish through a cabin
   * confirmation (a created world, the headless operational lease) and while nothing is attached.
   *
   * It rides this reader rather than `readAttachmentView` because it is a fact about the cabin, not about the
   * attachment's standing: those two words are read by every consumer, while the cabin is only ever published beside
   * them. The guard is the attachment itself - `null` whenever the generation reached this read as 0 - so a word
   * cannot outlive the binding it was recorded for, and every path that establishes a different binding replaces or
   * clears it.
   *
   * Optional because it is the one read a reader can honestly not offer: a reader that has no cabin to publish (a
   * mock, or a Host from before the fact) answers by omission, and the projection then publishes no word at all.
   */
  readAttachmentCabinView?(): StardewGameSurfaceAttachmentCabinView | null;
}>;

/**
 * Narrow durable consumer surface for `game.create` (boundary card D2/D6): the
 * Slice-0 store facade slice the lifecycle owner needs to persist the binding
 * intent and transition the session state. It is a structural pick of
 * `SemanticGameProductionAuthority`; no second store or authority is created.
 */
export type StardewGameSessionCreationAuthority = Readonly<{
  createGameSessionMetadata(input: ProductionGameSessionCreateInput): Promise<ProductionGameSessionMetadata>;
  registerGameSessionWorldBinding(
    input: ProductionGameSessionWorldBindingInput,
  ): Promise<ProductionGameSessionWorldBinding>;
  completeGameSessionBinding(input: ProductionGameSessionBindingInput): Promise<ProductionGameSessionMetadata>;
  failGameSessionCreation(input: ProductionGameSessionBindingInput): Promise<ProductionGameSessionMetadata>;
  markGameSessionWorldBindingTerminal(
    input: ProductionGameSessionWorldBindingTerminalInput,
  ): Promise<ProductionGameSessionWorldBinding>;
  /**
   * Slot-addressed holder readback: what - if anything - still holds the world
   * slot an (integration, binding ref) names, including the opaque handle its
   * release demands. A create that observes a holder is looking at an attempt
   * whose own registration never closed out.
   */
  readGameSessionWorldBindingSlotHolder(
    input: Readonly<{ integrationId: string; bindingRef: string }>,
  ): Promise<ProductionGameSessionWorldBindingSlotHolder | null>;
  /**
   * Releases one slot whose holder is proven gone, landing it on the canonical
   * terminal shape. It takes the holder's own handle plus the native-lease
   * verdict correlated to that handle; the store refuses every weaker proof, so
   * this member is not a way to free a slot whose holder was not proven gone.
   *
   * It is a CAPABILITY of the store slice, not part of crash healing: the world
   * slot binds the player's world, and the ruling makes that slot the player's to
   * keep, so the create path no longer calls this member at all. It stays on the
   * seam (and on the store) because an explicit operation, such as an explicit
   * endgame, may still need it.
   */
  releaseGameSessionWorldBindingSlot(
    input: ProductionGameSessionWorldBindingSlotReleaseInput,
  ): Promise<ProductionGameSessionWorldBinding>;
}>;

/**
 * Integration-private PER-CREATE world-creation seam builder (Loop 4 path B').
 *
 * The Stardew seam may only report the physical save slot the exact launched
 * Player Host observed, and the only authority for that slot is the signed join
 * manifest the Player Host issued for THIS create's own attachment request. The
 * builder therefore receives the admitted join request identity and the exact
 * owner that manifest belongs to, and returns the seam for that one create: the
 * coordinator can never hand it a caller-supplied world identity, and a create
 * that has no admitted manifest has no seam to call. The returned seam is
 * bounded by the coordinator's own create deadline and by `isCancelled`, the
 * create attempt's cancel epoch: the wait for the manifest is the longest thing
 * a create does, so it is also the one a cancelled create must not finish.
 */
export type StardewWorldCreationSeamFactory = (
  input: Readonly<{
    owner: StardewOwnedPlayerHostBootstrap;
    joinRequestId: string;
    deadlineMs: number;
    /** The create attempt's cancel epoch, read inside the manifest wait. */
    isCancelled: () => boolean;
  }>,
) => CreateWorldBindingSeam;

/**
 * The single durable failure closure of an admitted create attempt.
 *
 * Both legal failure shapes of the frozen create protocol (design card 114,
 * "Create durable protocol") live here and nowhere else: a failure before the
 * world binding was registered fails the pending metadata intent and leaves no
 * binding row, while a failure after registration marks the binding terminal and
 * fails the metadata inside the store's own single transaction. The repository
 * never removes a save the native game may already have produced, and a create
 * whose failure cannot be durably applied is never reported as a clean
 * unavailable outcome: its caller turns this throw into the terminal
 * `stardew_game_create_failed`.
 */
async function settleFailedCreateAttempt(
  input: Readonly<{
    authority: StardewGameSessionCreationAuthority | undefined;
    creationRequestId: string;
    integrationId: string;
    operationId: string;
    metadata: ProductionGameSessionMetadata | null;
    bindingRegistered: boolean;
  }>,
): Promise<void> {
  const authority = input.authority;
  // An unmounted seam/authority fails the create before any durable write, so
  // there is nothing this closure may settle.
  if (authority === undefined) return;
  if (input.bindingRegistered) {
    await authority.markGameSessionWorldBindingTerminal({
      gameSessionId: input.metadata!.gameSessionId,
      integrationId: input.integrationId,
      expectedRevision: 1,
      operationId: input.operationId,
    });
    return;
  }
  if (input.metadata !== null) {
    await authority.failGameSessionCreation({
      creationRequestId: input.creationRequestId,
      gameSessionId: input.metadata.gameSessionId,
      expectedRevision: 1,
    });
  }
}

/**
 * The Guardian's report that the Player Host role ended, as this lifecycle records it.
 *
 * `exitCode` is the native code the OS reported for the process that ended. `atMs` is when the
 * Host OBSERVED the report - the Guardian's frame carries no timestamp, so this is deliberately
 * not the instant the process ended and is never presented as one.
 */
export type StardewPlayerHostExitRecord = Readonly<{
  role: "player_host";
  exitCode: number;
  atMs: number;
}>;

/**
 * The one fact only the containment transport can know: whether the role Guardian
 * reported the player's game process ending, and with what native exit code.
 *
 * It is injected by whoever holds the authenticated Guardian session, because the
 * coordinator owns the lifecycle but never the session or the process. Null is
 * "unknown" - a Host that observed no exit has said nothing about the process either
 * way - and is never read as "still running".
 */
export type StardewPlayerHostRoleExitReader = Readonly<{
  readPlayerHostRoleExit(): Readonly<{ role: "player_host" | "ai_client"; exitCode: number }> | null;
}>;

/**
 * Narrowest coordinator-owned launch-readiness fact: the exact expected Player
 * Host instance generation this lifecycle can launch. It is 0 until the
 * coordinator owns and stages the instance, and is never sourced from the UI,
 * a manifest default, or the attachment reader.
 *
 * `playerHostExitCode` is the exit the Guardian reported for this lifecycle's game
 * process, or null while none was reported. It rides this view rather than a second
 * channel because a failed launch and a game that ended are the same readiness answer
 * (`failed`) and the same instance word (`crashed`); only the code distinguishes "it
 * never started" from "it ended", and this is the one place the browser reads it.
 */
/**
 * How the attempt this lifecycle owns ended, once an ending is known.
 *
 * Two endings are knowledge and they are not the same story: the Guardian reporting the game
 * process gone (a death, and the OS's own code for it) and the player's explicit endgame (the
 * ending they chose). ONE value carries whichever came last, so "this attempt ended" has one
 * spelling and the projection derives only the newest ending - a player who ends a game that
 * had already crashed must not be told, on the screen, that their deliberate action crashed it.
 * The observed exit itself is not lost: `playerHostExit` keeps the record this lifecycle's
 * launch and cabin reads answer with, and the durable attempt record keeps the ending it took.
 */
type StardewAttemptEnding = Readonly<{ kind: "endgame" }> | Readonly<{ kind: "player_host_exit"; exitCode: number }>;

/** One result of the last attempt: ended, still launcher-able, or nothing yet. */
export type StardewGameSurfaceLaunchReadinessView = Readonly<{
  generation: number;
  /**
   * `ended` is the ending the player performed, and it is a distinct word from `failed`: a
   * death is a failure of the game, an endgame is the ending the player asked for. A launch or
   * an attestation whose outcome nobody knows stays `failed` with no code (`launch_quarantined`)
   * and never becomes `ended`.
   */
  status: "none" | "ready" | "failed" | "ended";
  playerHostExitCode: number | null;
}>;

export type StardewGameSurfaceLaunchReadinessReader = Readonly<{
  readLaunchReadinessView(): StardewGameSurfaceLaunchReadinessView;
}>;

/**
 * The one authoritative fact about whether the player has BOUND an installation:
 * the Host's own registration record at the deployment runtime root, read by the
 * same function the launch path gates on. Without it the surface derived "is the
 * game installed" from launch readiness alone, so a registered, ready
 * installation still read as "no Stardew Valley installation was found" until a
 * launch happened to be staged.
 */
export type StardewGameSurfaceInstallationReader = Readonly<{
  readInstallationView(): Promise<"registered" | "absent">;
}>;

/**
 * Coordinator-owned redacted action authority projection. `active` means the
 * attached runtime can admit new Game instructions (only a fresh explicit Game
 * instruction reopens admission after a resume); `paused` is projected during
 * and after a resume that created a newer activation and while no new
 * instruction reopened the authority (equivalent to ready-actions-paused);
 * `unavailable` is projected when there is no attached runtime behind the
 * projection.
 */
export type StardewGameSurfaceActionAuthorityView = Readonly<{
  status: "unavailable" | "active" | "paused";
}>;

export type StardewGameSurfaceActionAuthorityReader = Readonly<{
  readActionAuthorityView(): StardewGameSurfaceActionAuthorityView;
}>;

/**
 * What the live capability surface published, or why this lifecycle could not read it.
 *
 * `published` carries a count the runtime itself produced - `0` there is a measured zero, a Mod that answered and
 * advertised nothing. `not_measured` carries NO count: a projection that could not see the surface does not know the
 * number, and a `0` in its place is the browser telling the player a fact nobody measured.
 */
export type StardewGameSurfaceCapabilityView = Readonly<
  { status: "published"; count: number } | { status: "not_measured"; reason: string }
>;

export type StardewGameSurfaceCapabilityReader = Readonly<{
  readCapabilityView(): StardewGameSurfaceCapabilityView;
}>;

/**
 * Integration-private redacted projection of the world this lifecycle currently
 * holds bound.
 *
 * It is the read-side consumer of the integration-private world-binding resolver:
 * the ONE durable `production_game_session_world_binding` row the lifecycle's own
 * active game session resolves to, and nothing else. `bound` carries the opaque
 * bindingRef the store holds (the slot basename the launched Player Host's signed
 * join manifest named) because that is the only world identity the product has;
 * `none` means this lifecycle holds no bound session - the row may still exist and
 * be resumable, which is a different surface; `unavailable` means the durable read
 * itself produced no fact, and it is a distinct word so a store failure is never
 * projected as "no world". It never carries a dataRoot, process id, pipe, token or
 * native frame.
 */
export type StardewGameSurfaceWorldBindingView = Readonly<
  { status: "none" } | { status: "unavailable" } | { status: "bound"; worldRef: string }
>;

export type StardewGameSurfaceWorldBindingReader = Readonly<{
  readWorldBindingView(): Promise<StardewGameSurfaceWorldBindingView>;
}>;

/**
 * The live connection's capability count, as the ONE redacted fact the browser publishes about it.
 *
 * <p>
 * The number already exists: `IntegrationLifecycleSnapshot` reduces the attached connection to
 * `availableCapabilities` (`continuity-semantic-game-runtime-materializer.ts`), counting the integrations the policy
 * keeps visible, and `ConnectedSemanticGameLease.lifecycleSnapshot()` is the only handle on it. This maps that reading
 * and adds nothing: no second count, no default.
 * </p>
 *
 * <p>
 * THREE ZEROS STAY APART. `unavailable` means the source produced no reading at all and a non-`current` freshness means
 * the reading it produced is not this moment's - both are `not_measured`, and neither carries a count, because the
 * number is unknown. A measured `0` is `published` with `count: 0`: the runtime answered and advertised nothing.
 * </p>
 */
export function projectCapabilityView(
  lifecycle: HostGameLifecycleSnapshot | undefined,
): StardewGameSurfaceCapabilityView {
  if (lifecycle === undefined) return Object.freeze({ status: "not_measured", reason: "no_attached_runtime" });
  if (lifecycle.availability !== "available")
    return Object.freeze({ status: "not_measured", reason: "host_game_state_unavailable" });
  if (lifecycle.freshness !== "current")
    return Object.freeze({ status: "not_measured", reason: `host_game_state_${lifecycle.freshness}` });
  return Object.freeze({ status: "published", count: lifecycle.availableCapabilities.count });
}

/**
 * The one consumer of the integration-private resolver: turns the lifecycle's own
 * active game session into the world-binding projection the browser read publishes.
 * It owns no store, no cache and no second session identity - it resolves through
 * the same resolver the resume seam uses, so a projection can never name a world
 * the resume path would refuse.
 */
export function createStardewGameSurfaceWorldBindingReader(
  resolver: StardewWorldBindingResolver,
  readActiveGameSessionId: () => string | undefined,
): StardewGameSurfaceWorldBindingReader {
  return Object.freeze({
    async readWorldBindingView(): Promise<StardewGameSurfaceWorldBindingView> {
      const gameSessionId = readActiveGameSessionId();
      if (gameSessionId === undefined) return Object.freeze({ status: "none" });
      try {
        const outcome = await resolver.resolveWorldBinding(gameSessionId);
        // A missing, foreign or terminal binding is a lifecycle that holds no world
        // here: the create/resume seam that produced this id settles such a row by
        // failing or terminating it, so there is no world to name.
        if (!outcome.ok) return Object.freeze({ status: "none" });
        return Object.freeze({ status: "bound", worldRef: outcome.binding.bindingRef });
      } catch {
        return Object.freeze({ status: "unavailable" });
      }
    },
  });
}

/**
 * The outcome of confirming or picking an installation.
 *
 * `mod_loader_missing` is the refusal a player can act on: the folder holds
 * Stardew Valley but no mod loader, so the Companion Mod can never load in it.
 * `not_stardew_installation` is the other one: the folder holds no game at all, so
 * there is nothing there to accept. `reparse_point` is the third: the folder's path
 * reaches the game through a shortcut, a junction or a virtual folder - a Mod
 * Organizer 2 instance, for example - and the game's own installation folder is
 * what the player must pick instead. `expired` is the fourth, and it is not a fact
 * about the folder at all: the search offer the press named is no longer one this
 * Host will take, so the player's step is a fresh search. `unavailable` is what is
 * left - the Host is stopping, or the registration's own write failed - and it is
 * the only member that names no cause.
 */
export type StardewInstallationSelectionResult = Readonly<{
  status:
    | "registered"
    | "cancelled"
    | "unavailable"
    | "expired"
    | "mod_loader_missing"
    | "not_stardew_installation"
    | "reparse_point";
  /**
   * What happened to the companion Mod in the folder that was just registered.
   *
   * Present exactly on `registered`: registering is the first moment the folder provably holds a mod loader,
   * and therefore the first moment our Mod can go where the game will load it. Reported rather than assumed,
   * so a deployment that refused names its refusal instead of the panel implying the companion is ready while
   * `Mods/GameBuddy` is absent.
   */
  companionMod?: StardewCompanionModOutcome;
}>;

export type StardewProductionLifecycleActivationOwner = Readonly<{
  bindBrowserAdmissionIssuer(issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer): void;
  activate(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewPrivateActivationSnapshot>;
  setupPlayerHost(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GamePrerequisitesSetupCommandV1,
  ): Promise<void>;
  launchPlayerHost(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameLaunchCommandV1,
  ): Promise<StardewPrivateActivationSnapshot>;
  readPrivateActivationSnapshot(): StardewPrivateActivationSnapshot;
  readCabinChoices(admission: ComposedReferenceGameBrowserLifecycleActivationAdmission): Promise<StardewCabinChoicesV1>;
  /**
   * The cabin press's own forward question: does this save hold her, and if it does not, may the
   * quarantined attempt be released?
   *
   * It answers with the Mod's three answers (`StardewCabinOccupancyAnswerV1`), never with a step: the
   * surface states the answer it was given, and which step the answer licenses is decided here, once,
   * by `decideStardewCabinQuarantineStep`. Only `not_bound` reaches the release, and only with the four
   * assertions of `releaseCabinPublicationQuarantine` satisfied; every other answer, and every failed
   * assertion, names what kept the quarantine.
   */
  readCabinOccupancy(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewCabinOccupancyAnswerV1>;
  confirmCabinChoice(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: StardewCabinConfirmCommandV1,
  ): Promise<StardewCabinConfirmResultV1>;
  /**
   * Coordinator-owned fresh-generation resume seam. Resolves the game
   * session's registered world binding, and only after an ok resolve creates a
   * new activation: any stale failed attachment is torn down through the shared
   * teardown machinery, attachmentGeneration strictly increments to >= 2
   * (never reusing 0/1), the fresh bridge/session attach chain runs through the
   * existing materializer seam (hello, observation, Game-owned conversation
   * runtime, committed ingress), and action authority stays paused until a new
   * explicit Game instruction reopens it (no old task is resumed). Typed
   * outcomes: `attached` only after the real attach completed, `accepted` when
   * the attempt is admitted but the attach is not yet complete inside this
   * instance, unavailable when the command names no session at all (nothing to
   * resolve, no activation created). A command that DOES name a session the
   * store holds no resumable world for is refused by name
   * (`stardew_game_resume_session_unavailable`), because "the session you chose
   * cannot be resumed" is a fact the player can act on and "unavailable" is not.
   * Fail-closed on stale tuples and in-progress overlap; the browser contract
   * schema stays unmodified.
   */
  resume(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameResumeCommandV1,
  ): Promise<GameResumeResultV1>;
  /**
   * Coordinator-owned `game.create` seam (boundary card D1/D2). A new Game
   * session/world binding is created in two phases: persist the binding intent
   * (pending), then have the selected integration's private createWorldBinding
   * seam produce an opaque bindingRef, register it, complete the session, and
   * run the first activation (generation 1, actions paused until a fresh
   * explicit Game instruction reopens them). Typed outcomes: `attached` only
   * after the first activation completed, `accepted` when the durable session
   * is bound but the attach is still pending inside this instance,
   * `unavailable` when the create failed without any resumable half-record
   * (failure paths are mutually exclusive and store-enforced). It never
   * fabricates an attached result and never touches the Player world.
   */
  createGameSession(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameCreateCommandV1,
  ): Promise<GameCreateResultV1>;
  /**
   * Coordinator-owned `game.resume.cancel` seam (boundary card D3). It
   * terminates only the exact in-flight reconnect epoch (matching generation):
   * the resume retry loop stops, the armed AI activation is abandoned, a
   * partial facade is closed, and the projection becomes disconnected/
   * unavailable while the attachment generation keeps its armed value (a
   * retry mints a fresh attempt identity). The Player world and the durable
   * session state are never touched; the session stays resumable. Fail-closed
   * when no in-flight resume matches.
   */
  cancelResume(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameResumeCancelCommandV1,
  ): Promise<GameResumeCancelResultV1>;
  /**
   * Coordinator-owned action-authority reopen seam. A new explicit Game
   * instruction is the only path that reopens the paused authority to active;
   * it never touches an old task/facade/lease and never changes the
   * attachment generation. Fail-closed on any authority state other than
   * `paused` and on stale idempotency tuples.
   */
  reopenActionAuthority(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameReopenActionAuthorityCommandV1,
  ): Promise<GameReopenActionAuthorityResultV1>;
  stopGame(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameStopCommandV1,
  ): Promise<void>;
  disconnectGame(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameDisconnectCommandV1,
  ): Promise<void>;
  /**
   * Explicit endgame seam. This is the only operation that terminates the
   * Player and projects `gameended`; ordinary close, AI crash, controller EOF
   * and reconnect failure are forbidden from reaching it. It is also the only
   * operation that settles the contained Guardian attempt, which is what
   * releases the registration's active-attempt pointer.
   */
  endgameGame(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameEndgameCommandV1,
  ): Promise<GameEndgameResultV1>;
  readInstallationDiscovery(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewInstallationDiscoveryView>;
  confirmInstallation(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    candidateId: string,
  ): Promise<StardewInstallationSelectionResult>;
  retryInstallationDiscovery(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewInstallationDiscoveryView>;
  cancelInstallationSelection(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewInstallationSelectionResult>;
  openInstallationPicker(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewInstallationSelectionResult>;
  /**
   * The player's own Stardew settings, read and written through the one durable
   * record (`stardew/player-settings.json`).
   *
   * They are not the Mod's config: that document is machine-minted, deleted at
   * settlement, and carries the bridge credentials and fixture fields beside the two
   * settings a player owns. The record is durable, and the private-bootstrap composer
   * projects it into the config.json it writes for the AI client, so the Mod needs no
   * change: it reads the config it is handed, as it does today.
   *
   * `update` is a compare-and-swap on the revision the caller read. A save that
   * arrives after someone else's is refused with `StardewPlayerSettingsRevisionConflict`
   * rather than overwriting it, and the fresh record is what the surface then acts on.
   */
  readPlayerSettings(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewPlayerSettingsV1>;
  updatePlayerSettings(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: StardewPlayerSettingsCommandV1,
  ): Promise<StardewPlayerSettingsV1>;
}>;

/** Internal production lifecycle authority; no launch or browser admission is returned. */
export type StardewProductionLifecycleCoordinator = Readonly<{
  readonly lifecycleReader: StardewRoleLifecycleReader;
  readonly attachmentReader: StardewGameSurfaceAttachmentReader;
  readonly launchReadinessReader: StardewGameSurfaceLaunchReadinessReader;
  readonly installationReader: StardewGameSurfaceInstallationReader;
  readonly actionAuthorityReader: StardewGameSurfaceActionAuthorityReader;
  /**
   * The capability surface the attached runtime published, as ONE count this lifecycle measured.
   *
   * It is a reader rather than a field the browser derives because the number already exists one layer down:
   * `IntegrationLifecycleSnapshot` reduces the live connection to `availableCapabilities` (the count of actions the
   * Mod advertises that the policy keeps visible), and `ConnectedSemanticGameLease.lifecycleSnapshot()` is the only
   * handle on it. A second count here would be a second authority for one fact.
   */
  readonly capabilityReader: StardewGameSurfaceCapabilityReader;
  /** The world this lifecycle holds bound, resolved through the integration-private resolver. */
  readonly worldBindingReader: StardewGameSurfaceWorldBindingReader;
  /**
   * Subscribes to the transitions of the facts that can change without a player acting (`instance`, `attachment`,
   * `selectedWorld`).
   *
   * The listener is told WHICH fact moved, never its new value: the value is read through the same projection
   * `/game` answers from (`game-browser/game-browser-state-provider.ts`), which is the only place a fact can be
   * spelled. The returned function ends the subscription.
   */
  subscribeGameFacts(listener: (fact: GameFactPatchV1["fact"]) => void): () => void;
  readonly activationOwner: StardewProductionLifecycleActivationOwner;
  readonly headlessOperationalGame: HeadlessOperationalGame;
  /**
   * Host-boot reconcile of the one durable bootstrap attempt pointer.
   *
   * Every ordinary close and every crash leaves that pointer bound, so the next
   * launch is refused until something releases it. It is released here only when
   * the OS proves the attempt's Guardian-owned lease and player Job are gone, and
   * only for an attempt whose owner record is already terminal. The pass is
   * bookkeeping: it claims no containment.
   */
  reconcileHeldBootstrapRegistration(): Promise<StardewBootstrapRegistrationReconcileReport>;
  close(): Promise<void>;
}>;

/**
 * Composition-only one-shot operational lease. It exposes no installation,
 * bridge, process, session, or browser admission surface: ingress activation
 * and termination are the only operations the operational runner may drive.
 * On top of that, it exposes exactly the session/dispatch/evidence faces the
 * existing production-game-task-ingress composition requires (piSessionId,
 * gameSessionId, dispatchPromptDefinedTask, cancelPromptDefinedTask,
 * nextOperationalGateEvidence).
 */
export type HeadlessOperationalGameLease = Readonly<{
  piSessionId: string;
  gameSessionId: string;
  activateCommittedIngress(): void;
  dispatchPromptDefinedTask(task: string): Promise<void>;
  cancelPromptDefinedTask(): void;
  nextOperationalGateEvidence?(): Promise<Omit<GameOperationalGateEvidence, "nonceSha256" | "piSessionId">>;
  close(): Promise<void>;
}>;

/** Non-exported coordinator-private headless admission consumed by production composition only. */
export type HeadlessOperationalGame = Readonly<{
  activateHeadlessOperationalGame(manifest: HostDeploymentManifest): Promise<HeadlessOperationalGameLease>;
}>;

type BootstrapComposition = StardewPrivateBootstrapInternalComposition;
type MaterializeFarmhandGameSession = StardewOwnedFarmhandGameSessionMaterializer["materialize"];

/**
 * Which of the two legal AI-client activation shapes a fresh attach asks for.
 * `re_arm` is the resume shape: a resume is only admitted over an activation
 * that already ended, so it always arms a genuinely new one-shot generation
 * first. `core_admitted` is the create shape: the core itself decides between
 * that fresh generation and the owner's still intact first activation, and the
 * coordinator is not allowed to guess which one applies.
 */
type FreshAiClientActivation = "re_arm" | "core_admitted";

/**
 * Lifecycle-owned launch strategy for the staged Player Host. The coordinator
 * treats it as opaque: the testing composition wires the direct-spawn Stage C
 * consumer (test reference), while the formal Desktop composition wires the
 * contained Player Host runtime launch seam. Production has no runtime
 * fallback; each composition root selects exactly one launch strategy.
 */
export type StardewLifecyclePlayerHostLaunch = (
  owner: StardewOwnedPlayerHostBootstrap,
  installation: AdmittedStardewInstallation,
) => Promise<StardewOwnedPlayerHostStageCResult>;

/**
 * Lifecycle-owned launch strategy for the staged AI client. Mirrors
 * `StardewLifecyclePlayerHostLaunch`: the testing composition wires the
 * direct-spawn Stage D consumer (test reference), while the formal Desktop
 * composition wires the contained AI-client runtime launch seam. Production
 * has no raw-spawn fallback; each composition root selects exactly one path.
 */
export type StardewLifecycleAiClientLaunch = (
  owner: StardewOwnedPlayerHostBootstrap,
  installation: AdmittedStardewInstallation,
) => Promise<StardewOwnedAiClientStageDResult>;

/**
 * Lifecycle-owned runtime containment horizon. The coordinator invokes it only
 * for roles that were actually launched through the contained runtime; the
 * generic runtime itself rejects contain of a role it never launched, and the
 * coordinator tracks which roles reached the launched state so no contain/close
 * is invented for the direct-spawn test reference.
 */
export type StardewContainedRuntimeTeardown = Readonly<{
  containPlayerHost(owner: StardewOwnedPlayerHostBootstrap): Promise<void>;
  containAiClient(owner: StardewOwnedPlayerHostBootstrap): Promise<void>;
  /**
   * Protected terminal settlement. Only the explicit endgame operation may call
   * it: it terminates and drains both role Jobs, advances the durable owner
   * attempt to `contained`, and releases the bound registration pointer through
   * the matching Guardian settlement proof.
   */
  settle(owner: StardewOwnedPlayerHostBootstrap): Promise<void>;
  /**
   * Recovery drive for the exact owner's non-terminal attempt. The owner-held
   * half of the collaborator is what makes this reachable from the lifecycle at
   * all, so it is forwarded here rather than reachable only from the composition
   * that owns the binding; the recovery actor and the post-CAS binding facts
   * arrive per invocation from the caller that observed the crashed attempt.
   */
  recover(
    owner: StardewOwnedPlayerHostBootstrap,
    request: StardewOwnerRecoveryRequest,
  ): Promise<RedactedRecoveryOutcome>;
  /**
   * Terminal closure of a recovery THIS seam drove, on the same owner path as
   * `recover` and through the same consumed one-shot owner binding: the durable
   * parent record advances to its terminal state and the bound registration
   * pointer is released, so the attempt stops occupying the registration.
   *
   * It is not a second authority: it can only be reached for an owner whose own
   * binding is already consumed (that is what drove the recovery), and the request
   * it takes is the one the recovery took, so the actor the durable CASes recorded
   * and the actor this must match cannot drift apart.
   *
   * This is the closure for a recovery that reached CONTAINMENT. The AI-side
   * terminal has its own member below, because it records a different fact and
   * must never be closed out as a containment the recovery did not observe.
   */
  finalizeRecovered(owner: StardewOwnedPlayerHostBootstrap, request: StardewOwnerRecoveryRequest): Promise<void>;
  /**
   * Terminal closure of the AI-side recovery terminal THIS seam drove, on the
   * same owner path, the same request, the same consumed one-shot owner binding
   * and the same registration release as `finalizeRecovered`.
   *
   * It exists as its own member rather than as a parameter of `finalizeRecovered`
   * for exactly the reason the two outcomes are named separately everywhere else:
   * the durable record has two different terminals, and a single member would make
   * "recovered" and "the AI side is settled, the player's world was preserved"
   * indistinguishable at the one place that closes an attempt out. On this
   * terminal NO role is recorded contained, the attempt's transaction is consumed
   * rather than left as a retry-required debt, and the world slot is still never
   * released - it belongs to the player.
   */
  finalizeRecoveredAiSettled(
    owner: StardewOwnedPlayerHostBootstrap,
    request: StardewOwnerRecoveryRequest,
  ): Promise<void>;
  close(owner: StardewOwnedPlayerHostBootstrap): Promise<void>;
}>;

/**
 * Lifecycle-owned horizon for one contained role-launch invocation (Player
 * Host or AI client; both roles share the same per-invocation launch budget).
 * It is created only after fresh admission, recipe, and reservation
 * preconditions pass; it is never derived from a bootstrap timeout, browser
 * admission expiry, owner/attempt expiry, or game lifetime.
 */
export const STARDEW_PLAYER_HOST_ROLE_LAUNCH_OPERATION_BUDGET_MS = 60_000;

/** Creates the per-invocation `RoleLaunchOperation` at the launch-decision point. */
export function createStardewPlayerHostRoleLaunchOperation(nowMs: () => number = Date.now): RoleLaunchOperation {
  const deadlineUnixMs = nowMs() + STARDEW_PLAYER_HOST_ROLE_LAUNCH_OPERATION_BUDGET_MS;
  if (!Number.isSafeInteger(deadlineUnixMs) || deadlineUnixMs <= Date.now())
    throw new Error("stardew_player_host_role_launch_operation_deadline_invalid");
  return Object.freeze({ deadlineUnixMs });
}

/**
 * The bounded code each role's contained launch answers when the refusal it carried named nothing
 * that may cross. One per role, because the two launches are two different runtime roles and a
 * reader acting on one must not be sent to the other.
 */
const CONTAINED_ROLE_LAUNCH_FAILED_CODE = Object.freeze({
  player_host: "stardew_contained_player_host_launch_failed",
  ai_client: "stardew_contained_ai_client_launch_failed",
} as const);

/**
 * The refusal a role-launch outcome that is not `succeeded` becomes.
 *
 * A failed role launch is not one failure: it is the refusal the runtime's launch step caught, and
 * that step is the only place the reason ever existed. The runtime hands it over as a bounded name,
 * and the name IS the answer; the seam's own class code stays on the `cause` chain, so the wire's
 * bounded-cause projection names why the launch failed instead of one word standing for a lost
 * Guardian session, a refused native plan and an authorization failure alike.
 *
 * An outcome that named nothing keeps the class code alone: inventing a name for a refusal that gave
 * none is the opaque word again, wearing a longer spelling.
 */
function containedRoleLaunchRefusal(
  role: keyof typeof CONTAINED_ROLE_LAUNCH_FAILED_CODE,
  refusal: string | null,
): Error {
  const classCode = CONTAINED_ROLE_LAUNCH_FAILED_CODE[role];
  return refusal === null ? new Error(classCode) : new Error(refusal, { cause: new Error(classCode) });
}

/**
 * One operator line naming a failure and every cause behind it.
 *
 * The wrapper is the word the surface says, and the wire's bounded-cause projection reads at most one token off this
 * chain. A failure that names no bounded token - an OS error, a path, a transport's own prose - must not cross that
 * boundary at all, so the chain is written down here instead. The Host's operator log is the entry's stderr, which a
 * launched run keeps beside its own root (`<stage>/state/entry-stderr.log`).
 *
 * Two callers, one spelling: the Player Host launch and the cabin press both fail through a deep chain whose leaf is
 * the only thing that tells one refusal from another, and neither leaf is durable anywhere else. The cabin press had
 * no such line at all, which is why the attempt generation 2 quarantined at 04:35:02 could not be attributed from the
 * attempt's own record, the durable store, the Mod's log or the Host's stderr (`.tmp/lane-quarantinewhy.md`).
 */
const FAILURE_CHAIN_DEPTH = 6;
function failureChainLine(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < FAILURE_CHAIN_DEPTH && current instanceof Error; depth += 1) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages.join(" <- ");
}

/**
 * Composes the coordinator-side launch decision for the contained runtime
 * path: after the core claim seam is handed over, create the invocation's
 * RoleLaunchOperation, request the contained role launch through the
 * composition collaborator, and convert an outcome failure into the same
 * terminal classification the direct-spawn Stage C consumer produces.
 */
export async function containedPlayerHostLaunchDecision(
  runtimeLaunchPlayerHost: StardewPlayerHostRuntimeLaunchCollaborator,
  owner: StardewOwnedPlayerHostBootstrap,
  launch: StardewContainedPlayerHostLaunchSeam,
  nowMs: () => number = Date.now,
): Promise<void> {
  // `async` is part of the contract of this adapter, not a formatting choice.
  // Every failure it can produce is a failure of the launch decision -- the
  // role-launch operation's own deadline check, or the collaborator's guards
  // and transport -- and the caller consumes the decision by awaiting the
  // returned value without a try/catch of its own. A non-async body that only
  // chains `.then()` turns any synchronous throw in that path into an
  // out-of-band exception at the caller's frame instead of a rejection, which
  // is indistinguishable from a crash. Awaiting here keeps every failure on the
  // returned promise.
  const outcome = await runtimeLaunchPlayerHost.launchPlayerHost(
    owner,
    createStardewPlayerHostRoleLaunchOperation(nowMs),
    launch,
  );
  if (outcome.status !== "succeeded") throw containedRoleLaunchRefusal("player_host", outcome.refusal);
}

/**
 * Composes the coordinator-side launch decision for the contained AI-client
 * path: the same preconditions and deadline model as the Player Host decision,
 * with the AI-client role receiver.
 */
export async function containedAiClientLaunchDecision(
  runtimeLaunchAiClient: StardewPlayerHostRuntimeLaunchCollaborator,
  owner: StardewOwnedPlayerHostBootstrap,
  launch: StardewContainedAiClientLaunchSeam,
  nowMs: () => number = Date.now,
): Promise<void> {
  // Same rejection contract as the Player Host decision above: the AI-client
  // launch decision fails on its returned promise, never as a synchronous throw
  // out of this call.
  const outcome = await runtimeLaunchAiClient.launchAiClient(
    owner,
    createStardewPlayerHostRoleLaunchOperation(nowMs),
    launch,
  );
  if (outcome.status !== "succeeded") throw containedRoleLaunchRefusal("ai_client", outcome.refusal);
}

/**
 * Adapts the composition collaborator's per-owner runtime into the lifetime-
 * owned containment seam. Containment outcome failures never count as success.
 */
export function containedRuntimeTeardownFromCollaborator(
  runtimeLaunch: StardewPlayerHostRuntimeLaunchCollaborator,
): StardewContainedRuntimeTeardown {
  // The recovery half is read once, here. A collaborator that cannot drive a
  // recovery (a test reference, or any adapter without an owner-held Guardian
  // binding) keeps the contain/close/settle behavior it always had and refuses a
  // recovery instead of reporting one that never ran.
  const recoveryDriver = readStardewOwnerRecoveryDriver(runtimeLaunch);
  // Every member below resolves a `Promise` in the seam's contract, so every
  // member is `async`. The seam's consumers await it (or attach only a rejection
  // handler) and hold no try/catch around the call, so a synchronous throw from
  // this adapter or from the collaborator beneath it would escape their frame as
  // an unhandled exception instead of arriving as the awaited failure they
  // handle. `async` is what keeps a refusal, a refusal reported by the
  // collaborator as a failed outcome, and a synchronous throw from the
  // collaborator all on the same rejection path.
  return Object.freeze({
    containPlayerHost: async (owner) => {
      const outcome = await runtimeLaunch.containPlayerHost(owner);
      if (outcome.status !== "succeeded") throw new Error("stardew_contained_player_host_contain_failed");
    },
    containAiClient: async (owner) => {
      const outcome = await runtimeLaunch.containAiClient(owner);
      if (outcome.status !== "succeeded") throw new Error("stardew_contained_ai_client_contain_failed");
    },
    recover: async (owner, request) => {
      if (recoveryDriver === undefined) throw new Error("stardew_contained_recovery_drive_unavailable");
      return recoveryDriver.recover(owner, request);
    },
    finalizeRecovered: async (owner, request) => {
      // The same refusal as `recover`, for the same reason: without the
      // owner-held recovery half there is nothing that could close the attempt
      // out, and reporting a finalization that never ran is exactly the
      // fabricated success this seam must never produce.
      if (recoveryDriver === undefined) throw new Error("stardew_contained_recovery_drive_unavailable");
      await recoveryDriver.finalizeRecovered(owner, request);
    },
    finalizeRecoveredAiSettled: async (owner, request) => {
      // The AI-side terminal's own closure, under the same refusal for the same
      // reason: with no owner-held recovery half nothing can have consumed the
      // binding this needs, so there is nothing that could close the attempt out.
      //
      // It is forwarded to the composer's dedicated finalize rather than through
      // the collaborator, because the collaborator's `finalizeRecovered` is the
      // CONTAINMENT closure: the terminal is chosen by the outcome the drive
      // observed, and only the composer owns those terminals. It is still one
      // owner path and one durable seam - the composer's finalize requires the
      // exact owner's consumed one-shot binding, which is the same binding
      // `recover` above just drove through.
      if (recoveryDriver === undefined) throw new Error("stardew_contained_recovery_drive_unavailable");
      await finalizeRecoveredPlayerHostAiSettledRuntimeAttempt(owner, request.recoveryInstanceId);
    },
    close: async (owner) => runtimeLaunch.close(owner),
    settle: async (owner) => runtimeLaunch.settle(owner),
  });
}

/**
 * The drive's own bounded refusal for a recovery whose native gate was HELD.
 *
 * It is a distinct code rather than the drive's generic unavailable because the
 * two answer different questions: `stardew_owner_recovery_unavailable` says the
 * recovery did not reach containment, while this one is the lease VERDICT - a
 * live handle exists at the lease name, so the holder was NOT PROVEN GONE. It is
 * never proof that the holder is alive (the handle may be a recovery gate this
 * Host itself opened), and it never means the recovery ran: nothing native ran and
 * the previous lease stays authority. A caller that has to decide whether a
 * holder's slot may be released must tell the two apart, and this is the one
 * identity it reads.
 */
export const STARDEW_OWNER_RECOVERY_GATE_HELD_REFUSAL = "stardew_owner_recovery_gate_held";

/**
 * The drive's own bounded refusal for the AI-side recovery terminal.
 *
 * It is a distinct code rather than the drive's generic unavailable because the
 * two answer different questions, exactly like the held-gate verdict above:
 * `stardew_owner_recovery_unavailable` says the recovery did not reach
 * containment AND nothing about the two sides is settled, while this one says
 * the AI side IS settled - the broker classified it and cleaned its Job up on
 * its kill-on-close path - and the PLAYER'S WORLD was deliberately preserved,
 * because the player's world is not an AI containment artifact and recovery
 * must leave it untouched.
 *
 * It is never `recovered`: the player's world was not contained and is not
 * proven gone, so nothing here establishes a containment of the player's world.
 * It is never `gate_held` either: the gate DID open (the conversation reached
 * the role classification), so this is not a lease verdict about the holder.
 *
 * The AI-side terminal DOES finalize the attempt now, and it is why this drive
 * exists in its current shape. The attempt's own durable terminal -
 * `ai_settled_player_preserved`, reached from `recovering` and recording NO role
 * containment - is what `finalizeRecoveredPlayerHostAiSettledRuntimeAttempt`
 * drives, and on it the attempt's bound registration pointer is released and its
 * transaction consumed. Without that the crashed attempt kept occupying the
 * registration whose own admission path refuses a non-pristine record, so the
 * next lifecycle could neither create nor resume: the two-way wedge this
 * terminal closes.
 *
 * The finalize is attempted BEFORE this refusal is reported, and a finalize the
 * durable engine refuses is not swallowed: the refusal travels out of the drive
 * and the caller's own failure path settles. What never happens here is
 * fabrication - the terminal this path records claims only what the recovery
 * observed (the AI side settled, the player's world deliberately preserved).
 */
export const STARDEW_OWNER_RECOVERY_AI_SETTLED_PLAYER_PRESERVED = "stardew_owner_recovery_ai_settled_player_preserved";

/**
 * The create's own bounded refusal for a world slot whose leftover holder was
 * NOT proven gone.
 *
 * It is the create-side reading of the drive's held-gate verdict above, and it
 * is a code of the create rather than of the drive because the two answer
 * different questions: the drive answers "did this recovery reach containment"
 * (it did not, and its own refusal says exactly that), while the create has to
 * answer "may this slot be released so this create can register on it" - and on
 * a held gate the answer is NO, because a live handle exists at the holder's
 * lease name and it may be a recovery gate this Host itself opened. Nothing is
 * finalized, nothing is released, and the leftover attempt's durable state is
 * left exactly as it was found.
 *
 * It deliberately mirrors the store's own name for the same fact
 * (`game_session_world_binding_slot_holder_not_proven_gone`) rather than
 * claiming the holder is alive: a held name proves only that SOME handle exists
 * under it, and Windows exposes no mutex-owner query that could attribute it.
 */
export const STARDEW_GAME_CREATE_SLOT_HOLDER_NOT_PROVEN_GONE = "stardew_game_create_slot_holder_not_proven_gone";

/**
 * The create's own bounded refusal for a world this create must not take over.
 *
 * It is the create-side reading of the drive's `ai_settled_player_preserved`
 * terminal (and of a recovery that reached containment): the recovery settled
 * the AI side, the player's world was deliberately preserved, and this create
 * must NOT release the world slot to register its own world on it. The world
 * belongs to the player, so the product answer is `resumeGameSession`, never a
 * fresh create: after a crash the world is still there and only the session
 * needs resuming.
 *
 * This is why the create path no longer releases the world slot at all. The
 * store's slot-release capability stays (it keeps its own tests), but it is not
 * part of crash healing any more: releasing a slot whose holder was not proven
 * gone - or whose world is the player's to keep - was the untruth this code
 * replaces.
 */
export const STARDEW_GAME_CREATE_WORLD_HELD_BY_PLAYER_RESUME_REQUIRED =
  "stardew_game_create_world_held_by_player_resume_required";

/**
 * One bounded recovery of an attempt whose durable record is not terminal,
 * closed out in the same step: drive the existing per-owner recovery seam, and
 * when that recovery reached one of the two terminal outcomes the Host accepts
 * - containment, or the AI-side terminal where the player's world was
 * deliberately preserved - finalize it so the attempt's parent record becomes
 * terminal and its registration pointer is released. A recovery that reached
 * neither is not finalized at all.
 *
 * The finalization deliberately takes the SAME request object the recovery took,
 * so the recovery actor the durable CASes recorded and the actor the finalization
 * must match cannot drift apart, and a caller cannot close out a recovery under
 * an actor it never drove.
 *
 * Nothing short of `recovered` or the AI-side terminal is ever finalized, and the
 * failing outcomes are deliberately NOT folded into one code. A recovery that did
 * not reach containment reports `stardew_owner_recovery_unavailable`: the native
 * position stays unproven, an uncertain native recovery is neither closed out as
 * if it had succeeded nor re-driven here, and nothing is finalized. A recovery
 * whose gate was held reports `STARDEW_OWNER_RECOVERY_GATE_HELD_REFUSAL` instead,
 * the lease verdict rather than a recovery result. Everything else this can fail
 * with is likewise bounded: a missing seam, and whatever the finalization itself
 * refuses with.
 *
 * The AI-side terminal is finalized through the seam's OWN terminal member (see
 * the constant above) and then reports `STARDEW_OWNER_RECOVERY_AI_SETTLED_PLAYER_PRESERVED`,
 * checked BEFORE the generic non-recovered refusal so it takes its own path: it
 * is checked after the held-gate verdict, and it is never reached through a
 * default arm. Its terminal is not `recovered` and must never be reported as
 * one, which is exactly why the outcome keeps its own name after the finalize.
 */
export async function driveStardewOwnedPlayerHostRecovery(
  teardown: StardewContainedRuntimeTeardown | undefined,
  owner: StardewOwnedPlayerHostBootstrap,
  request: StardewOwnerRecoveryRequest,
): Promise<void> {
  if (teardown === undefined) throw new Error("stardew_owner_recovery_seam_unavailable");
  const outcome = await teardown.recover(owner, request);
  if (outcome.status === "gate_held") throw new Error(STARDEW_OWNER_RECOVERY_GATE_HELD_REFUSAL);
  // Before the generic non-recovered refusal below: the AI-side terminal is not
  // an uncertainty, so it must not be reported as one. It is closed out FIRST -
  // through the seam's own AI-side terminal member, so its own durable terminal,
  // its registration pointer release and its transaction consumption all happen
  // before the code below is reported - and only then reported under its own
  // code. The finalize above the throw is why the next lifecycle's reservation is
  // no longer refused by this attempt; the code is still this outcome's own,
  // because the world slot stays the player's and the product answer stays
  // "resume this world", never "this recovered". A finalize that refuses is not
  // swallowed either: it travels out instead of this code being reported for an
  // attempt that was not actually closed out.
  if (outcome.status === "ai_settled_player_preserved") {
    await teardown.finalizeRecoveredAiSettled(owner, request);
    throw new Error(STARDEW_OWNER_RECOVERY_AI_SETTLED_PLAYER_PRESERVED);
  }
  if (outcome.status !== "recovered") throw new Error("stardew_owner_recovery_unavailable");
  await teardown.finalizeRecovered(owner, request);
}

class StardewProductionLifecycleCloseError extends Error {
  public constructor() {
    super("stardew_lifecycle_close_incomplete");
    this.name = "StardewProductionLifecycleCloseError";
  }
}

function successfulAiStop(result: StopOwnedAiClientResult): boolean {
  return result.kind === "no_owned_ai_client" || result.kind === "already_stopped" || result.kind === "terminated";
}

function isTransientFarmhandBridgeConnectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ECONNREFUSED";
}

/**
 * What the Farmhand join wait is made of, and why it can no longer be one flat number.
 *
 * `STARDEW_FARMHAND_JOIN_BASE_BUDGET_MS` is what an attach pays with no player Mod installed, and it is not a round
 * number: the wait it bounds contains phases that already carry their own budgets. The contained role launch owns
 * `STARDEW_PLAYER_HOST_ROLE_LAUNCH_OPERATION_BUDGET_MS` (60 s), the AI-client Mod's own provisioner owns the
 * `FarmhandProvisioner.TimeoutSeconds` the composer writes into its profile (45 s), and the authenticated pipe connect
 * plus `hello` handshake owns the last 45 s. A deadline smaller than the sum of the budgets beneath it fires on a
 * launch every one of those layers still considers healthy - which is what the flat 60 s cap did, being smaller than
 * the role-launch budget alone.
 *
 * `STARDEW_FARMHAND_JOIN_PER_PLAYER_MOD_MS` is the workload term. The world the companion joins is the Player Host's
 * world, and a launched Player Host reports exactly the player Mod directories it carried into its `--mods-path` root
 * (`StardewPlayerHostModsRoot.entries`). A joining client loads and validates each of them against the host's Mod list
 * before its own bridge listener can exist, so the count of player Mods is the cheap, already-measured evidence of how
 * long the join itself takes: an empty `Mods` folder and a 100-Mod SVE world are not the same wait, and a constant
 * sized for the first one reports the second as a hang.
 *
 * The join is a CEILING for a whole attach, not the budget of any single attempt inside it:
 * `STARDEW_FARMHAND_BRIDGE_CONNECT_BUDGET_MS` below is what one authenticated connect/`hello` attempt may spend, so a
 * single hung attempt can no longer consume the join the workload term bought.
 */
export const STARDEW_FARMHAND_JOIN_BASE_BUDGET_MS = 150_000;
export const STARDEW_FARMHAND_JOIN_PER_PLAYER_MOD_MS = 1_000;

/** The join budget for a world carrying this many player Mods. */
export function stardewFarmhandJoinBudgetMs(playerModCount: number): number {
  if (!Number.isSafeInteger(playerModCount) || playerModCount < 0)
    throw new Error("stardew_farmhand_join_mod_count_invalid");
  return STARDEW_FARMHAND_JOIN_BASE_BUDGET_MS + playerModCount * STARDEW_FARMHAND_JOIN_PER_PLAYER_MOD_MS;
}

/**
 * What ONE authenticated bridge connect attempt may spend.
 *
 * The join budget above already counts it: "the authenticated pipe connect plus
 * `hello` handshake owns the last 45 s". Until this constant existed the code
 * passed the WHOLE remaining join deadline to `NamedPipeTransport.connect` and to
 * `hello`, so a Mod whose game thread stopped answering owned the entire join - a
 * budget the docblock stated and the code never passed, which is the defect this
 * number removes. The retry loop around the attempt keeps the join deadline
 * (`waitForFarmhandBridgeRetry`), so a bridge that is merely late is still
 * retried for the whole join; only one hung attempt stops owning it.
 */
export const STARDEW_FARMHAND_BRIDGE_CONNECT_BUDGET_MS = 45_000;

/**
 * The deadline one connect attempt gets: its own budget, never more than the join
 * still allows.
 *
 * Exported because it is the number the exit's own step bound is derived from: a
 * close that joins an attempt can be waiting on at most this, so
 * `drain_game_lifecycle` must cover it and nothing wider.
 */
export function stardewFarmhandBridgeConnectDeadlineMs(joinDeadlineMs: number, nowMs: number): number {
  return Math.min(joinDeadlineMs, nowMs + STARDEW_FARMHAND_BRIDGE_CONNECT_BUDGET_MS);
}

/**
 * How long the cabin offer this Host draws stays pressable by a PERSON.
 *
 * The advertisement's `expiresAtUnixMs` is one publication beat out
 * (`integrations/stardew/HostFarmhandProvisioner.cs:284`, `now + 3_000`, republished every second). That lease
 * says how long the Mod's DOCUMENT is evidence about the world - which is what
 * `STARDEW_CABIN_OCCUPANCY_PUBLISHED_WITHIN_MS` reads it as - and it says nothing about how long a human needs
 * to read a panel and click. Handing it to the browser as the choice's own deadline made the press window
 * ~2.8 s, so a press failed `stardew_cabin_choice_expired` for a publication beat (lane CABINDEADLINE).
 *
 * The safety this gives up nothing to: whether the pressed cabin is still free is the WORLD's answer, made at
 * press time from the advertisement the Mod has republished since the render - `verifyCabinChoice` and
 * `confirmAndRequest` refuse `cabin_missing`, `target_farmhand_busy`, `cabin_bound_to_other_companion`,
 * `stardew_session_changed` and `stardew_session_expired`. This number only decides how long an offer may sit
 * in a page before it must be drawn again.
 *
 * The one constraint on it: the Mod accepts a signed press within `FarmhandRequestRefusal.ConfirmationWindowMs`
 * (5 min) of its confirmation, so an offer may not outlive that or the Host would be offering a press the game
 * answers `request_confirmation_expired`. A minute is ~21 times the 2.8 s it replaces and a fifth of that
 * ceiling.
 */
export const STARDEW_CABIN_PRESS_WINDOW_MS = 60_000;

/**
 * The join wait ran out: the authenticated pipe handshake did not answer inside the budget.
 *
 * It is the one attach failure that proves nothing bad, which is why it has its own predicate instead of sharing the
 * quarantine path with a real failure. The transport's own code names what expired (`bridge_connect_deadline_exceeded`,
 * the bridge connect), and the core restores the owner's connection state on that path, so the AI client is still
 * owned and the attempt is still ordinary-closable. The create and resume paths already treat an expired join as a
 * failure of THIS attempt (`unavailable` / a failed attachment projection); the cabin path was the only one that read
 * the same clock as a native state unknown enough to quarantine.
 */
function isFarmhandJoinDeadlineError(error: unknown): boolean {
  return error instanceof Error && error.message === "bridge_connect_deadline_exceeded";
}

/**
 * The two shapes of "the leftover attempt this world slot names is already closed
 * out", read at the one place that opens it.
 *
 * A durable record that reached a terminal state is refused by the sanctioned
 * opener under its own bounded code; a record an earlier close-out CONSUMED is
 * simply not on disk any more, which surfaces as the strict read's ENOENT. The
 * slot's own holder handle names an attempt that really did register a binding,
 * so either answer means the same product fact: nothing is recoverable here and
 * the world is still the player's. Read as the closed case below, that keeps the
 * create's answer the bounded "resume this world" instead of degrading into the
 * generic unavailable outcome the caller cannot act on.
 */
function isClosedLeftoverAttemptError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.message === STARDEW_BOOTSTRAP_OWNER_RECOVERY_TERMINAL_REFUSAL) return true;
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * Errors that mean the fresh resume attach cannot be built inside this
 * coordinator instance because the one-shot owner/connection seam is not
 * available (the prior activation consumed it) or was never armed (the AI
 * profile was never materialized). They defer the attach to the next layer's
 * fresh connection/launch authority instead of classifying the attempt as
 * failed; every other error (owner quarantined/expired, launch generation
 * mismatch, bridge protocol failures, deadlines) stays a hard failure.
 *
 * Left on message comparison deliberately: it also covers the
 * profile-not-materialized refusal, which has no typed identity yet, so
 * converting only one of its two arms would mix the two classification styles
 * inside one predicate. It keeps working across the connection refusal's own
 * conversion because that refusal still carries the same message text.
 */
export function isResumeAttachDeferredError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.message === "stardew_farmhand_bridge_connection_not_available" ||
    error.message === "stardew_farmhand_bridge_profile_not_materialized"
  );
}

/**
 * The composition's own "this owner has no ended activation to supersede"
 * rejection. `prepareFreshFarmhandAiClientActivation` fails closed with it
 * before it reserves a generation, rotates the durable record or stops any
 * process, so it is also the one side-effect-free answer the coordinator can ask
 * for: read as "the owner's first one-shot activation is still intact", it is
 * exactly the state the untouched-reservation launch needs. Any other error is
 * left alone, so a genuinely unavailable fresh generation still fails closed.
 *
 * The test is the composition's typed identity rather than the refusal's message
 * text, because the composition is the only side that can see the text: renaming
 * it there would silently reclassify this state as a hard failure here, with no
 * test on either side going red. The identity is declared beside the composition
 * fact it reports on, so the two cannot drift without the shared type changing.
 */
export function isFirstFarmhandAiClientActivationIntact(error: unknown): boolean {
  return error instanceof FarmhandBridgeConnectionNotAvailableError;
}

/** The resume cancel epoch terminated the in-flight attach; the cancel seam owns its teardown and projection. */
function isResumeCancelledError(error: unknown): boolean {
  return error instanceof Error && error.message === "stardew_game_resume_cancelled";
}

/**
 * The resume named a session the store holds no resumable world for. It is refused
 * before any activation exists, so it is not a failed attachment either: the
 * projection of the live world must stay exactly as it was.
 */
function isResumeSessionUnavailableError(error: unknown): boolean {
  return error instanceof Error && error.message === "stardew_game_resume_session_unavailable";
}

async function waitForFarmhandBridgeRetry(deadlineMs: number): Promise<void> {
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) throw new Error("bridge_connect_deadline_exceeded");
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, Math.min(25, remainingMs)));
}

/**
 * The press's answer for a Host that holds no admitted manifest.
 *
 * It is `manifest_farmhand_unavailable` rather than a fourth answer because that reason already names this
 * exact situation: the companion column alone cannot tell a world the publication never reached from one
 * where the Mod bound the farmhand a beat ago, so absence cannot be proven and nothing may be released. It
 * is the case a restart lands in, and answering it here keeps the probe's vocabulary whole.
 */
function notAnsweredCabinOccupancy(): StardewCabinOccupancyAnswerV1 {
  return Object.freeze({
    apiVersion: 1 as const,
    occupancy: Object.freeze({
      answer: "unknown" as const,
      reason: "manifest_farmhand_unavailable" as const,
      cabinId: null,
      boundBy: null,
      publishedAtUnixMs: null,
      observedAtUnixMs: Date.now(),
    }),
    release: "not_licensed" as const,
  });
}

/**
 * Whether the attempt whose record the evidence carries is the publication quarantine the probe answers for:
 * the state and the cleanup disposition only the cabin press's post-admission failure writes.
 *
 * Asked of the RECORD rather than of this Host's memory, because the release re-checks the same two fields
 * under its own lock: a decision taken from a remembered classification could disagree with the record the
 * release then reads, and the disagreement would be discovered by the release refusing instead of by the
 * decision refusing.
 */
function isQuarantinedPublicationAttempt(evidence: StardewCabinOccupancyEvidence): boolean {
  return evidence.record.state === "quarantined" && evidence.record.cleanupDisposition === "retry_required";
}

function createCoordinator(
  manifest: HostDeploymentManifest,
  internal: BootstrapComposition,
  platform: StardewLifecyclePlatform,
  materializeFarmhandGameSession: MaterializeFarmhandGameSession,
  folderPicker: StardewFolderPickerCapability,
  worldBindingResolver: StardewWorldBindingResolver,
  playerHostLaunch: StardewLifecyclePlayerHostLaunch,
  aiClientLaunch: StardewLifecycleAiClientLaunch,
  gameSessionCreationAuthority?: StardewGameSessionCreationAuthority,
  createWorldBindingSeam?: StardewWorldCreationSeamFactory,
  containedRuntimeTeardown?: StardewContainedRuntimeTeardown,
  /**
   * The Guardian's player-role exit reader for the SAME contained runtime the
   * teardown above drives. It is a separate member rather than part of the teardown
   * seam because it is a read of a fact, not a containment operation, and this
   * lifecycle is the only layer that can turn that fact into an answer the player acts
   * on. Absent, no exit is ever recorded and every answer keeps its previous shape.
   */
  readPlayerHostRoleExit?: () => Readonly<{ role: "player_host" | "ai_client"; exitCode: number }> | null,
  /**
   * The admitted generation root whose `native/smapi/` payload this lifecycle installs.
   * It is supplied by the production entry (the only party that knows the admitted
   * generation) and is absent in the internal test join, where the mod-loader install is
   * therefore refused as `mod_loader_payload_unavailable`.
   */
  hostArtifactRoot?: string,
  /**
   * Test-only seam for the companion-Mod deployment the one-click install performs.
   *
   * The file-level deployment is proven twice against real directories
   * (`deployment.test.ts` and the custom-install-directory gate in `smapi-deployment.test.ts`). What only a
   * seam can prove here is the wiring: that this route deploys into the SAME folder it just made loadable,
   * and reports the outcome instead of claiming success. A test cannot drive the real deployment through
   * this coordinator because the coordinator's reparse inspector is itself injected with chains sized for the
   * installation folder, while the package verifier checks chains at the generation's own depth.
   */
  companionModDeploy?: (installRoot: string) => Promise<StardewCompanionModOutcome>,
): StardewProductionLifecycleCoordinator {
  const runtimeRoot = `${manifest.runtimeRoot}`;
  const playerId = `${manifest.principal.playerId}`;
  const companionId = `${manifest.principal.companionId}`;
  const requestId = `${manifest.bootstrapOperationId}`;
  const authorityGeneration = manifest.authorityGeneration;
  const composition = internal.composition;
  const facade = createStardewRoleLifecycleFacade(
    null,
    composition.aiClientProcessOwner,
    composition.playerHostProcessOwner,
  );

  let lifecycleState: StardewGameLifecycleState = STARDEW_GAME_LIFECYCLE_INITIAL_STATE;
  let revision = 0;
  let issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer | undefined;
  let acceptedAdmission: ComposedReferenceGameBrowserLifecycleActivationAdmission | undefined;
  let activationPromise: Promise<StardewPrivateActivationSnapshot> | undefined;
  let exactOwner: StardewOwnedPlayerHostBootstrap | undefined;
  let ownerQuarantined = false;
  /**
   * Which Player Host instance this lifecycle is about, `0` before an attempt has bound.
   *
   * It is read from the durable installation registration at the instant this lifecycle's
   * own attempt takes the pointer (`bindPreparedPointer` issues the next number there), so
   * the number the browser is handed for a launch and the number it is checked against are
   * one fact, and the second attempt in a process - or in the next process - is `2`.
   *
   * It is held rather than read per answer because `launchReadinessReader` is synchronous:
   * the registration lock is not something a projection may wait on.
   */
  let playerHostInstanceGeneration = 0;
  let launchPromise: Promise<StardewPrivateActivationSnapshot> | undefined;
  const installationDiscoveryProvider = platform.installation.discovery;
  /**
   * Whether THIS lifecycle asked the Player Host to start. It is the one fact the composed
   * role view needs beyond the lifecycle state, because an ordinary close deliberately
   * preserves a launched Player Host: after that, "the game is up but unattested" and "nothing
   * was ever started" are different facts about the same closed state.
   */
  let playerHostLaunchAttempted = false;
  /**
   * The transitions of the facts that can change without a player acting.
   *
   * Three facts are announced here - `instance` (the game's own fate, with the compatibility attested beside it),
   * `attachment` (the AI client's own connection, which the world's Mod opens, drops and re-syncs without being
   * asked) and `selectedWorld` (the world this lifecycle holds bound). They are the facts the Game surface cannot
   * learn from the result of one of its own commands, and they are announced AT the assignment that changed them,
   * so nothing on this side has to compare two projections on a timer to notice one moved.
   *
   * The other facts the browser reads are deliberately not announced: `prerequisites` and `actionAuthority` only
   * move when a command moved them (and every command's own confirmation read sees them), and
   * `role`/`companionName`/`selectedSave` are `null` on every Host that has ever answered.
   *
   * A listener's failure is not this lifecycle's: the announcement happens inside command paths that have already
   * decided their outcome, and a push that could fail a command would make the surface's transport part of the
   * game's authority.
   */
  const gameFactListeners = new Set<(fact: GameFactPatchV1["fact"]) => void>();
  const publishGameFact = (fact: GameFactPatchV1["fact"]): void => {
    for (const listener of [...gameFactListeners]) {
      try {
        listener(fact);
      } catch {
        // The push is best effort: `/game` stays the authority and answers the same fact on the next read.
      }
    }
  };
  /**
   * The one durable home of "the game this lifecycle launched is gone".
   *
   * It is latched rather than sampled per reader so every answer this lifecycle gives
   * about its own game - the cabin read, launch readiness, the role lifecycle view -
   * names the SAME exit, with the same code and the same observation instant. The
   * Guardian reports an exit once and the platform keeps the last one, so first
   * sighting wins and a later frame can never rewrite what the player was told.
   */
  let playerHostExit: StardewPlayerHostExitRecord | null = null;
  /**
   * The ending this lifecycle publishes when no new attempt has taken the instance slot.
   *
   * It is deliberately separate from `playerHostExit`. That one is the LIVE attempt's own
   * ending and it is what the launch, the cabin read and the attestation answer with, so it
   * must be empty again the moment the attempt is handed back - otherwise the next attempt
   * would be refused by the last one's exit forever. This one is what the surface publishes:
   * while no new attempt is staged the player's game is the one that ended, and the surface
   * must keep saying so rather than claim a game it has not started.
   *
   * BOTH ends an attempt can get write it - a settle after the Guardian's reported exit, and a
   * successful explicit endgame - because it is the fact "this attempt ended", and the
   * projection needs exactly one of those. It is cleared at the one point a new attempt owns
   * the instance slot (`staged`), which is also the point its generation is published.
   */
  let attemptEnding: StardewAttemptEnding | null = null;
  /**
   * Reads the Guardian's exit report and latches it. Returns the latched record, or
   * null while the transport whose process this is reported none.
   *
   * It records the FACT only, and never quarantines the attempt: a reported exit is
   * knowledge - the process this attempt launched is gone and the Guardian said with what
   * code - while `launch_quarantined` is ignorance about a native effect nobody can prove.
   * `launchEndedRefusal` is where the two are kept apart.
   */
  const recordPlayerHostExit = (): StardewPlayerHostExitRecord | null => {
    if (playerHostExit !== null) return playerHostExit;
    // Only an attempt that LAUNCHED a role can own an exit. The platform's exit slot is
    // the lifecycle's own read of "the role this attempt ran has ended", and after a
    // settle it still carries the attempt that ended, so reading it for an attempt that has
    // not launched yet would attribute the last attempt's ending to this one. The flags
    // below are set by the one launch path and cleared by the one settle, so they are the
    // exact statement of "this lifecycle has launched a role for the attempt it holds".
    if (!playerHostLaunchThroughRuntime && !aiClientLaunchThroughRuntime) return null;
    const reported = readPlayerHostRoleExit === undefined ? null : readPlayerHostRoleExit();
    if (reported === null || reported.role !== "player_host") return null;
    playerHostExit = Object.freeze({ role: "player_host" as const, exitCode: reported.exitCode, atMs: Date.now() });
    publishGameFact("instance");
    return playerHostExit;
  };
  /**
   * The refusal the cabin read answers with when the game it would read cabins from has
   * ended, as this lifecycle's own bounded code.
   *
   * It is not `state_unavailable` ("this Host does not know") and not
   * `stardew_cabin_handoff_unavailable` ("no launch is awaiting attestation"): both
   * would send a player whose game just crashed back to a retry that cannot succeed.
   * The code states the condition only - the exit code itself is published once, in the
   * state read's `game.instance.playerHostExitCode`.
   *
   * The cabin read and the launch command both answer with it, because both would
   * otherwise act on a game that is gone: the cabin read would ask a dead process for
   * its cabins, and a launch would re-use this attempt's owner, lease and attestation.
   */
  const PLAYER_HOST_EXITED_REFUSAL = "stardew_player_host_exited";
  /**
   * The refusal for an attempt that already ended, or undefined while it has not.
   *
   * The two endings are different facts and keep their own names, because they ask
   * different things of this Host:
   *
   * - A REPORTED exit (`recordPlayerHostExit`) is knowledge: the process this attempt
   *   launched is gone and the Guardian said with what code. Nothing about this Host is
   *   in doubt, so the answer is that fact and not a quarantine.
   * - `launch_quarantined` is ignorance: a launch or an attestation whose outcome nobody
   *   knows. Re-driving it would repeat a native effect this lifecycle cannot prove, so
   *   the state itself is the terminal and it never returns to `staged`.
   *
   * Both are answered ahead of `launchPromise`, because that promise belongs to the
   * ATTEMPT: it is cleared where the attempt is settled, so a settled launch is never a
   * launch in flight. Answering "in progress" forever would hide the ending from the
   * player, and a promise that outlived its attempt would be the one-attempt assumption
   * surviving in a second place.
   */
  const launchEndedRefusal = (): Error | undefined => {
    if (recordPlayerHostExit() !== null) return new Error(PLAYER_HOST_EXITED_REFUSAL);
    if (lifecycleState === "launch_quarantined") return new Error("stardew_player_host_launch_quarantined");
    return undefined;
  };
  /**
   * The player Mods the launched Player Host carried into its `--mods-path` root, as that
   * launch reported them. It is the workload reading every attach deadline in this lifecycle
   * is sized by: the world the companion joins is this one, so the count is both cheap and
   * already measured, and no attach has to scan the player's `Mods` folder a second time.
   */
  let playerModCount = 0;
  // Roles launched through the contained runtime. Containment/close at close()
  // is invoked only for roles that actually reached the launched state through
  // the runtime; the direct-spawn test reference has no runtime and must never
  // invent contain/close.
  let playerHostLaunchThroughRuntime = false;
  let aiClientLaunchThroughRuntime = false;
  const runtimeContained: { playerHost: boolean; aiClient: boolean } = { playerHost: false, aiClient: false };
  let runtimeClosed = false;
  let brokerClosed = false;
  let farmhandGameRuntimeFacade: StardewFarmhandGameSessionFacade | undefined;
  let farmhandGameRuntimeLease: ConnectedSemanticGameLease | undefined;
  let farmhandGameRuntimeFacadeClosed = false;
  let attachmentGeneration = 0;
  /**
   * The cabin the live attachment bound, recorded by the confirmation that bound her.
   *
   * It is kept beside the generation rather than inside it because a resume re-attaches the SAME world (same cabin)
   * while a create binds a new one, and the two must not be confused: the reader publishes this record only while
   * something is attached, every path that establishes a different binding replaces or clears it, and a word that
   * outlived its binding therefore cannot reach the surface.
   */
  let attachmentCabin: StardewGameSurfaceAttachmentCabinView | null = null;
  let attachmentConnectionStatus: StardewGameSurfaceAttachmentView["connectionStatus"] = "none";
  // Coordinator-owned action authority: a resume creates a newer activation
  // whose authority pauses until a fresh explicit Game instruction reopens it.
  let actionAuthorityStatus: StardewGameSurfaceActionAuthorityView["status"] = "unavailable";
  let resumedGameSessionId: string | undefined;
  const gameResumes = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      /** The session the attempt named, or `undefined` when it named none. */
      gameSessionId: string | undefined;
      expectedAttachmentGeneration: number;
      promise: Promise<GameResumeResultV1>;
    }>
  >();
  let resumePromise: Promise<GameResumeResultV1> | undefined;
  /**
   * Resume cancel epoch (boundary card D3): set only by an admitted cancel,
   * reset only when a genuinely new resume attempt starts. The attach machinery
   * checks it at safe points (before every retry wait and before committing the
   * ingress) so no stale reconnect can complete after a cancel.
   */
  let resumeCancelRequested = false;
  const gameResumeCancels = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      expectedAttachmentGeneration: number;
      promise: Promise<GameResumeCancelResultV1>;
    }>
  >();
  const gameCreates = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      integrationId: string;
      continuityIdentityId: string | null;
      /** Store-level creation request identity minted inside the coordinator's idempotency slot. */
      creationRequestId: string;
      /** Store-level world binding operation identity minted by the coordinator and retained for the terminal path. */
      operationId: string;
      promise: Promise<GameCreateResultV1>;
    }>
  >();
  let createPromise: Promise<GameCreateResultV1> | undefined;
  /**
   * Create cancel epoch (lane CREATECANCEL): set by the exit before it joins an
   * in-flight create, reset when a genuinely new create attempt starts. It is
   * the same shape the resume cancel epoch has, and it ends the attempt at the
   * same kind of place: every phase boundary reads it (`assertCreateNotCancelled`),
   * and the two waits that own the join budget read it inside the wait - the
   * world-creation seam's manifest poll and the attach's bridge retry loop.
   *
   * The epoch itself writes nothing: a cancelled create runs the attempt's ONE
   * durable failure closure (`settleFailedCreateAttempt`), so it ends in the
   * same durable state a create that ran to its end would, only sooner.
   */
  let createCancelRequested = false;
  /**
   * Coordinator-owned record of the AI-client bridge profile it materialized
   * for its exact owner. The composition materializes that profile at most
   * once per owner, so this lifecycle must know whether the profile it depends
   * on already exists instead of re-materializing it (which the composition
   * rejects as not admissible).
   */
  let aiClientProfileMaterialized = false;
  const gameReopens = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      expectedAttachmentGeneration: number;
      promise: Promise<GameReopenActionAuthorityResultV1>;
    }>
  >();
  const gameStops = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      expectedAttachmentGeneration: number;
      promise: Promise<void>;
    }>
  >();
  const gameDisconnects = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      expectedAttachmentGeneration: number;
      promise: Promise<void>;
    }>
  >();
  const gameEndgames = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      expectedAttachmentGeneration: number;
      promise: Promise<GameEndgameResultV1>;
    }>
  >();
  let attachmentTeardownPromise: Promise<void> | undefined;
  const gameSetups = new Map<string, Readonly<{ browserSessionId: string; promise: Promise<void> }>>();
  let setupPromise: Promise<void> | undefined;
  const gameLaunches = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      expectedInstanceGeneration: number;
      promise: Promise<StardewPrivateActivationSnapshot>;
    }>
  >();
  let aiStopped = false;
  /**
   * Set once an explicit endgame settled this attempt. The durable owner record
   * is already terminal (`contained`) and both role Jobs are already drained, so
   * the later ordinary close must not re-quarantine it or re-drive the runtime.
   */
  let endgameSettled = false;
  let closePromise: Promise<void> | undefined;
  /**
   * The one in-flight attempt settle, so two callers that both want the next attempt
   * settle this one once. The latch lives exactly as long as the settle does: a settle that
   * could not finish left the attempt exactly where it was and must be retryable, and a settle
   * that DID finish handed the attempt back - so a resolved promise left behind here would make
   * every later press take `runActivationAfterSettle`'s "a refusal that reserved nothing returns
   * to `inactive`" path for an attempt that has nothing left to settle.
   */
  let attemptSettlePromise: Promise<void> | undefined;
  const handoffCoordinator = internal.createOwnedPlayerHostManifestHandoffCoordinator();
  const cabinHandles = new Map<
    string,
    Readonly<{
      browserSessionId: string;
      owner: StardewOwnedPlayerHostBootstrap;
      revision: number;
      expiresAtMs: number;
      choice: StardewManifestHandoffChoice;
      consumed: { value: boolean };
    }>
  >();
  const cabinConfirmations = new Map<
    string,
    Readonly<{
      payload: string;
      promise: Promise<StardewCabinConfirmResultV1>;
      uncertain: { value: boolean };
    }>
  >();
  let cabinConfirmationKey: string | undefined;
  /**
   * The admission whose publication this Host's cabin press left unknown.
   *
   * Held only while the press that could have quarantined the attempt is the one being asked about: the
   * world and farmhand the manifest named exist nowhere else once the press is over, and a Host that has
   * no admission in hand cannot prove absence - the probe answers `manifest_farmhand_unavailable` - so the
   * press that finds none answers `unknown` instead of releasing. That is why a restart can never release
   * an attempt with a probe alone.
   */
  let cabinPublication: Awaited<ReturnType<StardewManifestHandoffCoordinator["confirmAndAdmit"]>> | undefined;

  const attachmentReader: StardewGameSurfaceAttachmentReader = Object.freeze({
    readAttachmentView(): StardewGameSurfaceAttachmentView {
      return Object.freeze({
        status: attachmentGeneration === 0 ? "none" : "attached",
        generation: attachmentGeneration,
        connectionStatus: attachmentConnectionStatus,
      });
    },
    readAttachmentCabinView(): StardewGameSurfaceAttachmentCabinView | null {
      return attachmentGeneration === 0 ? null : attachmentCabin;
    },
  });
  const launchReadinessReader: StardewGameSurfaceLaunchReadinessReader = Object.freeze({
    readLaunchReadinessView(): StardewGameSurfaceLaunchReadinessView {
      // The ending this surface publishes, from ONE fact: whichever ending the attempt got.
      // The live attempt's own exit is the first sighting and latches into `attemptEnding` here,
      // so a death is named the instant the Guardian reports it and an endgame that follows it
      // supersedes it rather than being outranked by it.
      const ending =
        attemptEnding ??
        (recordPlayerHostExit() === null
          ? null
          : Object.freeze({ kind: "player_host_exit" as const, exitCode: playerHostExit!.exitCode }));
      if (ending !== null)
        return ending.kind === "endgame"
          ? // The player's own authenticated ending: no exit code belongs to it, and keeping the
            // crash's code here would attach a crash story to a deliberate action (#506).
            Object.freeze({ generation: 0, status: "ended", playerHostExitCode: null })
          : Object.freeze({ generation: 0, status: "failed", playerHostExitCode: ending.exitCode });
      // NOT an ending: a launch or an attestation whose outcome nobody knows. It is the one
      // terminal that never becomes `ended` or `failed`-with-a-code, and no endgame can reach it,
      // because an endgame requires the owner an unknown outcome never gives back.
      if (lifecycleState === "launch_quarantined")
        return Object.freeze({ generation: 0, status: "failed", playerHostExitCode: null });
      if (exactOwner !== undefined && lifecycleState === "staged") {
        return Object.freeze({
          generation: playerHostInstanceGeneration,
          status: "ready",
          playerHostExitCode: null,
        });
      }
      return Object.freeze({ generation: 0, status: "none", playerHostExitCode: null });
    },
  });
  const installationReader: StardewGameSurfaceInstallationReader = Object.freeze({
    async readInstallationView(): Promise<"registered" | "absent"> {
      // Malformed storage propagates rather than being flattened to "absent": a
      // registration the Product cannot read is never evidence that no
      // installation is bound, and the launch path refuses on the same fact.
      const registration = await readStardewInstallationRegistration(runtimeRoot);
      return registration !== null && registration.state === "ready" && registration.locator !== null
        ? "registered"
        : "absent";
    },
  });
  const actionAuthorityReader: StardewGameSurfaceActionAuthorityReader = Object.freeze({
    readActionAuthorityView(): StardewGameSurfaceActionAuthorityView {
      return Object.freeze({ status: actionAuthorityStatus });
    },
  });
  const capabilityReader: StardewGameSurfaceCapabilityReader = Object.freeze({
    readCapabilityView(): StardewGameSurfaceCapabilityView {
      return projectCapabilityView(farmhandGameRuntimeLease?.lifecycleSnapshot());
    },
  });
  // The lifecycle's own launch facts compose the Player Host slot for every
  // state the coordinator knows definitively (see
  // `stardew-role-lifecycle-projection.internal.ts` for why a merely staged
  // attempt must not project as a launch in flight); the facade remains
  // authoritative for idle/stopped/unavailable states.
  const lifecycleReader: StardewRoleLifecycleReader = Object.freeze({
    async readRoleLifecycleView() {
      // A launch whose advertisement had not landed yet is retried here: this read is the
      // only place that can observe the late advertisement, and the state it transitions to
      // is the one state the whole projection follows.
      if (lifecycleState === "awaiting_player_host_attestation") await correlatePlayerHostAttestation();
      return composeCoordinatorRoleLifecycleView(
        lifecycleState,
        await facade.readRoleLifecycleView(),
        playerHostLaunchAttempted,
      );
    },
  });
  const isClosing = (): boolean => isGameLifecycleClosing(lifecycleState);

  /**
   * The ONE transition function, and the reason the graph is not a second description.
   *
   * An edge `stardew-game-lifecycle-state.internal.ts` does not declare is refused here by
   * name, at the site that tried it, so the code and the graph cannot disagree: a state
   * added to the union without an edge fails the first time anything reaches for it, and the
   * reachability gate reads the very table this refuses against.
   */
  const transition = (next: StardewGameLifecycleState): void => {
    if (lifecycleState === next) return;
    if (!hasGameLifecycleTransition(lifecycleState, next))
      throw new Error(`stardew_lifecycle_transition_undeclared:${lifecycleState}->${next}`);
    lifecycleState = next;
    revision += 1;
  };
  const snapshot = (): StardewPrivateActivationSnapshot =>
    Object.freeze({
      schemaVersion: 1,
      requestId,
      authorityGeneration,
      revision,
      state: lifecycleState,
    });

  const bindBrowserAdmissionIssuer = (candidate: ComposedReferenceGameBrowserLifecycleActivationIssuer): void => {
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    if (issuer !== undefined) throw new Error("stardew_lifecycle_activation_issuer_already_bound");
    issuer = candidate;
  };

  /**
   * Reserves the owned Player Host for this attempt and stages its profile. It is the body
   * both the admitted activation and the retry of a settled failure run, so the two paths
   * cannot diverge: `reserving` is the state the caller has already transitioned into.
   *
   * It throws `stardew_lifecycle_closing` after quarantining what it just reserved, which is
   * why it never returns an owner it has not staged.
   */
  /**
   * The instance number the attempt this lifecycle has just bound is, read from the record
   * that issued it.
   *
   * Called at the one instant the pointer provably names this lifecycle's attempt - the
   * reservation that bound it has returned - so the read cannot return another attempt's
   * number, and the number is never derived a second way here.
   */
  const readBoundInstanceGeneration = async (): Promise<number> => {
    const registration = await readStardewInstallationRegistration(runtimeRoot);
    if (registration === null || registration.state !== "ready" || registration.activeAttempt === null)
      throw new Error("stardew_bootstrap_registration_unavailable");
    return registration.instanceGeneration;
  };

  const reserveAndStageOwnedPlayerHost = async (
    browserSessionId: string,
    expiresAtMs: number,
  ): Promise<StardewOwnedPlayerHostBootstrap> => {
    const claim = composition.broker
      .confirm({
        playerId,
        companionId,
        browserSessionId,
        expiresAtMs: Math.min(expiresAtMs, Date.now() + 10 * 60_000),
      })
      .consume(browserSessionId);
    const owner = await internal.reserveOwnedPlayerHostBootstrapForActivation(runtimeRoot, claim);
    playerHostInstanceGeneration = await readBoundInstanceGeneration();
    exactOwner = owner;
    if (isClosing()) {
      await internal.quarantineOwnedPlayerHostOwner(owner);
      ownerQuarantined = true;
      throw new Error("stardew_lifecycle_closing");
    }
    transition("staging");
    await internal.stageOwnedPlayerHostProfile(owner);
    if (isClosing()) {
      await internal.quarantineOwnedPlayerHostOwner(owner);
      ownerQuarantined = true;
      internal.terminalizeOwnedPlayerHostOwner(owner);
      throw new Error("stardew_lifecycle_closing");
    }
    transition("staged");
    return owner;
  };

  const runActivation = async (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewPrivateActivationSnapshot> => {
    const boundIssuer = issuer;
    if (boundIssuer === undefined) throw new Error("stardew_lifecycle_activation_issuer_unbound");
    transition("reserving");
    try {
      const ownerPromise = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        boundIssuer,
        admission,
        "lifecycle_activation",
        ({ browserSessionId, expiresAtMs }) => reserveAndStageOwnedPlayerHost(browserSessionId, expiresAtMs),
      );
      if (ownerPromise === undefined) throw new Error("stardew_lifecycle_activation_admission_invalid");
      await ownerPromise;
      // A new attempt owns the instance slot from here - `reserveAndStageOwnedPlayerHost`
      // returned only after it reached `staged` - so the generation it publishes is its own
      // and the ending the last attempt left behind stops being this surface's game.
      attemptEnding = null;
      publishGameFact("instance");
      return snapshot();
    } catch (error) {
      if (!isClosing()) transition("activation_failed");
      throw new Error("stardew_lifecycle_activation_failed", { cause: error });
    }
  };

  /**
   * The activation that follows a settle.
   *
   * It differs from `runActivation` in exactly one respect, and only for the shape this
   * unit creates: a refusal that reserved nothing. The attempt it would have replaced is
   * already handed back, so leaving this lifecycle in the terminal `failed` would put the
   * surface in a state no press can leave - the very latch the settle exists to unbind.
   * Nothing was reserved, so nothing of the refused attempt exists: the coordinator goes
   * back to where a first attempt starts, and the next press asks again (and is answered
   * by the same honest refusal until the fact behind it changes).
   *
   * Every other activation failure keeps `runActivation`'s own semantics untouched.
   */
  const runActivationAfterSettle = async (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewPrivateActivationSnapshot> => {
    try {
      return await runActivation(admission);
    } catch (error) {
      if (!isClosing() && exactOwner === undefined) {
        acceptedAdmission = undefined;
        activationPromise = undefined;
        transition("inactive");
      }
      throw error;
    }
  };

  const activate = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewPrivateActivationSnapshot> => {
    if (isClosing()) return Promise.reject(new Error("stardew_lifecycle_closing"));
    // Activation is where an attempt is PREPARED, so an attempt that ended has to be
    // handed back before this one begins. `settleEndedAttempt` answers `undefined` for
    // every shape that has nothing to hand back - a fresh lifecycle, an attempt that only
    // staged, and an attempt whose outcome nobody knows (its state is `launch_quarantined`,
    // which the settle refuses by name) - and then this activation runs exactly as it
    // always has.
    const settling = settleEndedAttempt();
    if (acceptedAdmission !== undefined) {
      // The second press of an attempt that is already being prepared, including one
      // still waiting on the settle above: it joins that attempt, it does not start a
      // second one behind the same hand-back.
      if (acceptedAdmission !== admission) return Promise.reject(new Error("stardew_lifecycle_activation_conflict"));
      return activationPromise!;
    }
    acceptedAdmission = admission;
    activationPromise =
      settling === undefined
        ? runActivation(admission)
        : settling.then(
            () => runActivationAfterSettle(admission),
            (error: unknown) => {
              // The ended attempt still holds what a new one needs, and nothing of the
              // new attempt was reserved. Drop this activation's own latch so the next
              // press asks again instead of replaying a promise that never ran.
              acceptedAdmission = undefined;
              activationPromise = undefined;
              throw error;
            },
          );
    return activationPromise;
  };

  /**
   * The one terminal for a launch this lifecycle could not complete.
   *
   * The Player Host may have started, so its containment cannot be proven from inside this
   * process: the attempt is quarantined, which is the durable state that records exactly
   * that. Settlement is deliberately not called and could not help: a launch that never reached
   * the contained runtime has no runtime to contain, and where it did, the settlement's first
   * durable transition (`arm`) requires the `reserved` predecessor the quarantine consumed. The
   * exit this shape needs is a proof of non-existence - `never_spawned` - not a containment, so
   * no `settle` belongs here. That is the gap named rather than papered over: see
   * `STARDEW_GAME_LIFECYCLE_TRAPPED_TERMINALS` in
   * `stardew-game-lifecycle-state.internal.ts`.
   */
  const failPlayerHostAttempt = async (owner: StardewOwnedPlayerHostBootstrap): Promise<void> => {
    // One failure, one terminal. The attestation correlation quarantines the attempt from its
    // own catch before rethrowing, and the launch's catch then sees the SAME error: without
    // this guard the second visit would drive a second terminal for one attempt, which the
    // declared graph refuses by name (and which the previous boolean latch silently absorbed).
    // A closing lifecycle no longer advances at all.
    if (isClosing() || lifecycleState === "launch_quarantined") return;
    transition("launch_quarantined");
    // The attempt is over, so the in-flight latch must not outlive it: `game_launch` reads
    // this latch to refuse an overlapping launch, and a quarantined attempt is the shape the
    // graph's own trapped-terminal declaration describes, not a launch in flight.
    launchPromise = undefined;
    try {
      await internal.quarantineOwnedPlayerHostOwner(owner);
      ownerQuarantined = true;
    } catch {
      // Close retains and retries the exact-owner quarantine.
    }
  };

  const correlatePlayerHostAttestation = async (): Promise<void> => {
    const owner = exactOwner;
    if (owner === undefined) throw new Error("stardew_player_host_attestation_owner_missing");
    let correlated: boolean;
    try {
      correlated = await internal.readAndCorrelateOwnedPlayerHostSession(owner);
    } catch (error) {
      await failPlayerHostAttempt(owner);
      throw new Error("stardew_player_host_attestation_failed", { cause: error });
    }
    // A world that has not advertised yet is still a live launch, not a failure: the read
    // that observes the late advertisement is the one that advances this state.
    if (correlated && !isClosing()) transition("player_host_attested");
  };

  const runPlayerHostLaunch = async (): Promise<StardewPrivateActivationSnapshot> => {
    const owner = exactOwner;
    if (owner === undefined) throw new Error("stardew_player_host_launch_owner_missing");
    // From here on this attempt has asked the Player Host to start, which is what the composed
    // role view reports for the states that outlive the attempt (a failed launch, a close that
    // deliberately preserves the game).
    playerHostLaunchAttempted = true;
    transition("launching_player_host");
    let launchCompleted = false;
    try {
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      const result = await withFreshRegisteredInstallation((installation) => playerHostLaunch(owner, installation));
      launchCompleted = true;
      if (result.status.kind !== "awaiting_player_host_attestation")
        throw new Error("stardew_player_host_launch_terminal_projection_invalid");
      // The launch's own reading of what it carried: the world the companion will join is this
      // Mod list, so this is the workload every later attach deadline is sized by.
      playerModCount = result.modsRoot.kind === "carried" ? result.modsRoot.entries.length : 0;
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      transition("awaiting_player_host_attestation");
      if (containedRuntimeTeardown !== undefined) playerHostLaunchThroughRuntime = true;
      await correlatePlayerHostAttestation();
      return snapshot();
    } catch (error) {
      const launchMayHaveRun = launchCompleted || didStardewOwnedPlayerHostStageCEnterControlledLaunch(error);
      if (launchMayHaveRun) {
        await failPlayerHostAttempt(owner);
      } else if (!isClosing()) {
        launchPromise = undefined;
        transition("staged");
      }
      console.error(`GameBuddy Stardew Player Host launch failed: ${failureChainLine(error)}`);
      throw new Error("stardew_player_host_launch_failed", { cause: error });
    }
  };

  const launchSelectedPlayerHost = (): Promise<StardewPrivateActivationSnapshot> => {
    if (isClosing()) return Promise.reject(new Error("stardew_lifecycle_closing"));
    const ended = launchEndedRefusal();
    if (ended !== undefined) return Promise.reject(ended);
    if (launchPromise !== undefined) return launchPromise;
    if (lifecycleState !== "staged") return Promise.reject(new Error("stardew_player_host_launch_not_staged"));
    launchPromise = runPlayerHostLaunch();
    return launchPromise;
  };

  const consumeBrowserAdmission = <T>(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    expectedOperation:
      | "cabin_read"
      | "cabin_confirm"
      | "cabin_occupancy"
      | "discovery_read"
      | "discovery_confirm"
      | "discovery_retry"
      | "discovery_cancel"
      | "discovery_picker"
      | "game_setup"
      | "game_launch"
      | "game_stop"
      | "game_resume"
      | "game_resume_cancel"
      | "game_reopen"
      | "game_disconnect"
      | "game_endgame"
      | "game_create"
      | "settings_read"
      | "settings_update",
    callback: (browserSessionId: string, expiresAtMs: number) => T,
  ): T => {
    const boundIssuer = issuer;
    if (boundIssuer === undefined) throw new Error("stardew_lifecycle_activation_issuer_unbound");
    const result = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
      boundIssuer,
      admission,
      expectedOperation,
      ({ browserSessionId, expiresAtMs }) => callback(browserSessionId, expiresAtMs),
    );
    if (result === undefined) throw new Error("stardew_cabin_browser_admission_invalid");
    return result;
  };

  const withFreshRegisteredInstallation = async <T>(
    callback: (installation: AdmittedStardewInstallation) => Promise<T>,
  ): Promise<T> => {
    const registration = await readStardewInstallationRegistration(runtimeRoot);
    if (
      registration === null ||
      registration.state !== "ready" ||
      registration.locator === null ||
      registration.activeAttempt === null
    )
      throw new Error("stardew_registered_installation_unavailable");
    // A game directory without SMAPI cannot load the Mod, so the launch is
    // refused by name here - before any admission, transition or spawn - instead
    // of starting a vanilla game whose attached world would never answer.
    await requireStardewModLoaderInstalled(registration.locator);
    const inspector = await platform.installation.createReparseInspector();
    const installation = await admitStardewInstallation(inspector, registration.locator);
    return await callback(installation);
  };

  /**
   * The deadline every attach in this lifecycle waits under, sized by the world it attaches to
   * and never longer than the browser session (or the advertised cabin) it was admitted under.
   */
  const joinDeadlineMs = (sessionExpiryMs: number): number =>
    Math.min(sessionExpiryMs, Date.now() + stardewFarmhandJoinBudgetMs(playerModCount));

  /**
   * The holder handle a world-binding registration must carry is the attempt's
   * own opaque correlation: the registration pointer's `activeAttempt` is bound
   * to the owner record's `bootstrapId`, so the two always name the same attempt.
   * The store deliberately neither mints nor derives this value, so it is read
   * here and passed through verbatim.
   *
   * An interrupted owner transaction (a marker) means the pointer and the
   * attempt's owner record are mid-transition. Marker presence is never evidence
   * of a holder, so this fails closed rather than adopting a correlation it
   * cannot trust; a missing, non-ready or attempt-less pointer fails closed the
   * same way. This is the registration module's own read-only selector - the
   * interface the registration plan names as the coordinator's - and it holds
   * the registration's own exclusive lock, so the correlation cannot be re-bound
   * between the check and the read, and it refuses a marker or a malformed
   * record under its own bounded code instead of handing back a mid-transition
   * pointer. This path only reads: binding and releasing the pointer stay with
   * the bootstrap owner (stardew-private-bootstrap-composer.core.internal).
   */
  const readWorldBindingHolderHandle = async (): Promise<string> => {
    const registration = await readStardewInstallationRegistration(runtimeRoot);
    if (registration === null || registration.state !== "ready" || registration.activeAttempt === null)
      throw new Error("stardew_game_create_holder_unavailable");
    return registration.activeAttempt.bootstrapCorrelation;
  };

  /**
   * The world-slot crash-recovery trigger: the create-side half of the SLOT
   * WEDGE.
   *
   * `game.create` registers its world binding and only then completes the
   * session, so a create that died between the two - or whose settle closure
   * could not be applied - leaves the world slot held by a session that can
   * never settle itself: the per-command `operationId` its terminal settle
   * demands lived only in the dead process's memory. The slot-addressed read
   * below is what reports that leftover holder, and the holder's own handle is
   * the one thing that can name the attempt to recover.
   *
   * The trigger is deliberately narrow, and every branch of it is fail-closed:
   *
   * - NO holder - or only a settled (`terminal`) one - means there is nothing to
   *   recover, and this create then behaves exactly as it did before this seam
   *   existed.
   * - A `registered` holder means the slot is occupied. Its handle IS the crashed
   *   attempt's bootstrap id - the registration pointer's `activeAttempt.bootstrapCorrelation`
   *   is the owner record's `bootstrapId` - so the attempt to open is the one the
   *   slot names, and it is never derived, defaulted or invented here.
   * - The opener is the ONE sanctioned way to open an existing crashed
   *   (non-pristine, non-terminal) attempt. It refuses a terminal or quarantined
   *   record with its own bounded code, so a terminal attempt is never recovered
   *   through this path.
   * - An attempt that is ALREADY CLOSED OUT is read as closed, not as an unknown
   *   failure: a terminal record (the opener's bounded refusal, which now
   *   includes the AI-side terminal) and a record an earlier close-out consumed
   *   (no record on disk at all) both mean nothing is recoverable here and the
   *   world is still the player's, so this create refuses under the SAME
   *   resume-instead code. That is the ordinary state of a world slot after the
   *   AI-side terminal has been closed out: the slot deliberately keeps the
   *   player's world bound, and every later create on it must keep getting the
   *   bounded product answer rather than a generic outcome.
   * - The drive is the existing one (`driveStardewOwnedPlayerHostRecovery`): the
   *   same teardown seam, the same consumed one-shot owner binding, one attempt,
   *   one recovery. A recovery that did not reach containment is never retried,
   *   and nothing short of `recovered` or the AI-side terminal is ever finalized.
   * - The WORLD SLOT is never released by this create. The slot binds the
   *   PLAYER'S WORLD, and the player's world does not die with the AI attempt, so
   *   the ruling makes the slot the player's to keep: after a crash the next stop
   *   is `resumeGameSession`, never a fresh create on the same world. The store's
   *   slot-release capability keeps its own tests, but it is not part of crash
   *   healing any more, so no path here calls it.
   * - A HELD gate is refused under this create's own bounded code: the holder
   *   was NOT proven gone, so nothing is finalized, nothing is released, and the
   *   leftover attempt's durable state is left exactly as it was found.
   * - The AI-side terminal - the broker settled and cleaned up the AI side and
   *   deliberately preserved the player's world - is finalized through its own
   *   durable terminal (the attempt's registration pointer released and its
   *   transaction consumed) and then refused under its own bounded code, whose
   *   meaning is that the world is still the player's and the session must be
   *   RESUMED rather than created again.
   * - A recovery that did reach containment is finalized (its own registration
   *   pointer released, its transaction consumed) and then this create is refused
   *   under the SAME resume-instead code, because the world slot is still the
   *   previous session's and this create must not free it either.
   */
  const recoverLeftoverWorldBindingSlotHolder = async (
    authority: StardewGameSessionCreationAuthority,
    integrationId: string,
    bindingRef: string,
  ): Promise<void> => {
    // Closing stops a create before it does new durable work, so the one
    // authority member below is never reached once the lifecycle is closing -
    // neither before the read nor after any await that observed closing.
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    const holder = await authority.readGameSessionWorldBindingSlotHolder({ integrationId, bindingRef });
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    // Only a `registered` holder is an occupant. The readback deliberately also
    // returns a slot's settled (`terminal`) row when nothing is registered, so
    // that a release against such a slot is refused as `holderTerminal` instead
    // of being mistaken for an unknown slot - but a settled row is NOT an
    // occupant, and treating it as one would wedge every later create on a slot
    // that has ever been settled. That is not a theoretical case here: the
    // binding ref is the physical save slot the Player Host observed, whose
    // basename is derived from the farm name, so a create that failed once
    // leaves a terminal row under exactly the ref the next create will observe.
    // The store's own cross-session rule agrees: only another `registered` row
    // refuses a registration, and a terminal binding never blocks a later
    // create. The release refuses a terminal holder too, so driving one here
    // could not even make progress.
    if (holder === null || holder.status !== "registered") return;
    let opened: StardewRecoverableBootstrapOwner;
    try {
      opened = await openRecoverableStardewBootstrapOwner({
        // The root the reservation path persists the attempt's `owner.json`
        // under: the same `runtimeRoot` this lifecycle read the registration and
        // the holder correlation from.
        transactionRoot: runtimeRoot,
        // The slot's own handle names the attempt, so the attempt opened is the
        // one the slot names - passed through verbatim, never derived.
        bootstrapFacts: { bootstrapId: holder.holderHandle, playerId, companionId },
      });
    } catch (error) {
      // The attempt this slot names is already closed out; see the branch doc
      // above. The world slot is deliberately NOT released - the world is still
      // the player's - so this refuses under the resume-instead code, exactly
      // like a leftover that was just closed out by this same path.
      if (isClosedLeftoverAttemptError(error))
        throw new Error(STARDEW_GAME_CREATE_WORLD_HELD_BY_PLAYER_RESUME_REQUIRED, { cause: error });
      throw error;
    }
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    // ONE request for both halves of the recovery: the actor the durable CASes
    // record and the actor the finalization must match are the same value, and
    // the post-CAS binding read is this attempt's own current record projected
    // through the composer's strict validator - not a second durable seam and
    // not a second copy of that validator. The durable record's recorded actor
    // is adopted when it has one (an interrupted recovery resumes its exact
    // recorded actor); only a record with none mints a fresh one here.
    const request: StardewOwnerRecoveryRequest = Object.freeze({
      recoveryInstanceId: opened.recoveryInstanceId ?? randomUUID(),
      readRecoveryBinding: () => readRecoverableStardewBootstrapOwnerRecoveryBinding(opened),
    });
    try {
      await driveStardewOwnedPlayerHostRecovery(containedRuntimeTeardown, opened.owner, request);
    } catch (error) {
      // A held gate is the lease VERDICT, not a recovery result: the holder was
      // NOT proven gone, so this create refuses under its own bounded code and
      // leaves the leftover attempt exactly as it found it - no finalize, no
      // release, and no durable change to that attempt's slot. The create's own
      // single failure closure still settles its own intent; the code it fails
      // under is what tells the two apart.
      if (error instanceof Error && error.message === STARDEW_OWNER_RECOVERY_GATE_HELD_REFUSAL)
        throw new Error(STARDEW_GAME_CREATE_SLOT_HOLDER_NOT_PROVEN_GONE, { cause: error });
      // The AI-side terminal is the create-side reading of the ruling: the AI
      // side is settled and the player's world was deliberately preserved, so
      // this create must not take that world over. It is refused under its own
      // code - never folded into the held-gate verdict above, which would claim
      // a lease fact that was never observed, and never into the generic
      // unavailable one, which would hide the product answer (resume the
      // session). The create's own single failure closure still settles its own
      // intent, and nothing here releases the world slot.
      if (error instanceof Error && error.message === STARDEW_OWNER_RECOVERY_AI_SETTLED_PLAYER_PRESERVED)
        throw new Error(STARDEW_GAME_CREATE_WORLD_HELD_BY_PLAYER_RESUME_REQUIRED, { cause: error });
      // Everything else keeps its own bounded identity and is not folded into
      // the codes above; nothing here mints a verdict or releases anything.
      throw error;
    }
    // Reachable only after the drive reported `recovered` AND finalized the
    // attempt: its recovery's own gate proved the holder's lease gone, its
    // registration pointer is released and its transaction consumed. The world
    // SLOT is deliberately NOT released even here. The slot binds the player's
    // world, and this create must not free the player's world to register its own
    // - so this create refuses under the same resume-instead code rather than
    // registering on a slot the previous session still holds.
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    throw new Error(STARDEW_GAME_CREATE_WORLD_HELD_BY_PLAYER_RESUME_REQUIRED);
  };

  /**
   * Registers the player's chosen folder as the bound Stardew installation.
   *
   * There are four cases, and only ONE of them is keyed by the owner:
   *
   * 1. No record at all (a fresh Host, and the first-run player this exists for) and
   * 2. a record no attempt occupies - both publish the locator at the next revision.
   *    Their authority is the admission that already ran above them in this same
   *    callback: the authenticated browser request, `requireStardewGameInstalled`,
   *    `requireStardewModLoaderInstalled` and `admitStardewInstallation` on exactly this
   *    locator. No staged attempt is claimed or needed, because a player who has never
   *    run the lifecycle has none to key a write by - requiring one is what refused
   *    every first-time player.
   * 3. A record whose live attempt pointer is set: only that attempt's owner may move
   *    the locator under it, which is why this is the case that still demands one.
   * 4. A record that is not ready: refused by name rather than overwritten.
   *
   * The answer is read back from storage, never taken from the write: `registered`
   * means the durable record says ready, carries this exact locator, and sits at the
   * revision this call produced.
   */
  const registerInstallationLocator = async (locator: string): Promise<StardewInstallationSelectionResult> => {
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    // The two refusals a player can act on come first, and in this order: a folder with
    // no game at all is not a folder whose mod loader is missing, and neither is a
    // failed search.
    await requireStardewGameInstalled(locator);
    await requireStardewModLoaderInstalled(locator);
    const inspector = await platform.installation.createReparseInspector();
    await admitStardewInstallation(inspector, locator);
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    const current = await readStardewInstallationRegistration(runtimeRoot);
    const owner = exactOwner;
    if (current !== null && current.state !== "ready") throw new Error("stardew_installation_registration_not_ready");
    // A live attempt owns the pointer, so a caller that is not its owner may not move
    // the locator out from under it. This is a different fact from "no record yet",
    // and the player's next step differs, so it keeps its own name.
    if (current !== null && current.activeAttempt !== null) {
      if (owner === undefined) throw new Error("stardew_installation_registration_owner_missing");
      await internal.replaceStagedInstallationLocator(owner, current.revision, locator);
    } else {
      await publishStardewReadyInstallationRegistration(
        runtimeRoot,
        current === null ? null : current.revision,
        locator,
        current === null ? 0 : current.instanceGeneration,
      );
    }
    const expectedRevision = (current === null ? 0 : current.revision) + 1;
    const registered = await readStardewInstallationRegistration(runtimeRoot);
    if (
      registered === null ||
      registered.state !== "ready" ||
      registered.locator !== locator ||
      registered.revision !== expectedRevision
    )
      throw new Error("stardew_installation_registration_unconfirmed");
    // The folder is now bound AND provably holds a loader - `requireStardewModLoaderInstalled` above is what
    // guarantees the second half - so this is the only moment our Mod can be put where the game will load it.
    // Deploying here rather than leaving it to the launcher's startup is what closes the loop: the player
    // installs SMAPI outside this app, re-detects, and would otherwise hold a registered folder with no
    // `Mods/GameBuddy` until the next restart.
    const companionMod = await deployCompanionModInto(locator);
    return Object.freeze({ status: "registered" as const, companionMod });
  };
  /**
   * The outcome a registration refusal names.
   *
   * Registration refuses for several causes, and every one the player can act on has
   * its own name: a folder holding Stardew Valley but no mod loader, where the Companion
   * Mod can never load; a folder holding no game at all; a folder whose path reaches the
   * game through a shortcut, a junction or a virtual folder such as a Mod Organizer 2
   * instance; and a search offer this Host will no longer take (`STARDEW_CANDIDATE_INVALID`
   * - it was spent, its scan was replaced, or its five minutes ran out). Reporting any of
   * them as `unavailable` told a player their installation search had failed - on a machine
   * where the search had found their game, or when they had picked the wrong folder or a
   * link to the right one - or, for a spent offer, that the folder could not be used at all.
   * `unavailable` is left for the causes that name nothing about the folder or the search:
   * this Host is closing, or the registration's own write failed.
   */
  const registrationRefusal = (error: unknown): StardewInstallationSelectionResult =>
    Object.freeze({
      status:
        error instanceof Error && error.message === STARDEW_MOD_LOADER_MISSING
          ? ("mod_loader_missing" as const)
          : error instanceof Error && error.message === STARDEW_NOT_A_STARDEW_INSTALL
            ? ("not_stardew_installation" as const)
            : error instanceof Error && error.message === STARDEW_REPARSE_POINT_REFUSED
              ? ("reparse_point" as const)
              : error instanceof Error && error.message === STARDEW_CANDIDATE_INVALID
                ? ("expired" as const)
                : ("unavailable" as const),
    });
  /**
   * Picks a folder and registers it.
   *
   * `registered` or `cancelled` for a dismissed dialog; a refusal is thrown to the caller, which names it
   * with `registrationRefusal` so every route reports the same cause the same way.
   */
  const selectAndRegisterPlayerHostInstallation = async (): Promise<StardewInstallationSelectionResult> => {
    const result = await platform.installation.selectFolder(folderPicker);
    if (result.status === "cancelled") return Object.freeze({ status: "cancelled" as const });
    // The registration result is returned whole, so the route that registers through the dialog reports the same
    // facts as the route that registers from a candidate - including what happened to the Mod.
    return await registerInstallationLocator(result.path);
  };

  const setupPlayerHost = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GamePrerequisitesSetupCommandV1,
  ): Promise<void> =>
    consumeBrowserAdmission(admission, "game_setup", (browserSessionId) => {
      const prior = gameSetups.get(command.idempotencyKey);
      if (prior !== undefined) {
        if (prior.browserSessionId !== browserSessionId)
          return Promise.reject(new Error("stardew_game_setup_idempotency_conflict"));
        return prior.promise;
      }
      if (setupPromise !== undefined) return Promise.reject(new Error("stardew_game_setup_in_progress"));
      if (isClosing()) return Promise.reject(new Error("stardew_lifecycle_closing"));
      if (lifecycleState !== "staged") return Promise.reject(new Error("stardew_player_host_launch_not_staged"));
      let promise!: Promise<void>;
      promise = (async () => {
        try {
          const registered = await selectAndRegisterPlayerHostInstallation();
          // A dismissed dialog registers nothing, so its outcome may not stay cached under this
          // idempotency key: the next click on the same key would replay a success that never
          // happened and leave the setup believing in an installation that was never bound. The
          // outcome is a discriminated value and is read as one - as a boolean it is truthy for
          // every status, which is exactly how a cancellation fell through this guard.
          if (registered.status === "cancelled") {
            gameSetups.delete(command.idempotencyKey);
            return;
          }
          if (isClosing()) throw new Error("stardew_lifecycle_closing");
        } catch (error) {
          if (isClosing()) throw new Error("stardew_lifecycle_closing", { cause: error });
          throw new Error("stardew_game_setup_failed", { cause: error });
        } finally {
          if (setupPromise === promise) setupPromise = undefined;
        }
      })();
      setupPromise = promise;
      gameSetups.set(command.idempotencyKey, Object.freeze({ browserSessionId, promise }));
      return promise;
    });

  const launchPlayerHost = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameLaunchCommandV1,
  ): Promise<StardewPrivateActivationSnapshot> =>
    consumeBrowserAdmission(admission, "game_launch", (browserSessionId) => {
      const prior = gameLaunches.get(command.idempotencyKey);
      if (prior !== undefined) {
        if (
          prior.browserSessionId !== browserSessionId ||
          prior.expectedInstanceGeneration !== command.expectedInstanceGeneration
        )
          return Promise.reject(new Error("stardew_game_launch_idempotency_conflict"));
        return prior.promise;
      }
      if (isClosing()) return Promise.reject(new Error("stardew_lifecycle_closing"));
      const ended = launchEndedRefusal();
      if (ended !== undefined) return Promise.reject(ended);
      if (setupPromise !== undefined) return Promise.reject(new Error("stardew_game_setup_in_progress"));
      if (launchPromise !== undefined) return Promise.reject(new Error("stardew_game_launch_in_progress"));
      if (lifecycleState === "launch_quarantined")
        return Promise.reject(new Error("stardew_player_host_launch_quarantined"));
      if (command.expectedInstanceGeneration !== playerHostInstanceGeneration)
        return Promise.reject(new Error("stardew_game_instance_generation_conflict"));
      if (lifecycleState !== "staged") return Promise.reject(new Error("stardew_player_host_launch_not_staged"));
      const promise = launchSelectedPlayerHost();
      gameLaunches.set(
        command.idempotencyKey,
        Object.freeze({
          browserSessionId,
          expectedInstanceGeneration: command.expectedInstanceGeneration,
          promise,
        }),
      );
      return promise;
    });

  /**
   * The Player Host a cabin read may ask, or the refusal that answers for it.
   *
   * The state and the recorded exit can disagree: `player_host_attested` is the state that
   * advertises `running`, and the Guardian's reported exit is a fact that the process it names is
   * gone. A read that would ask that process cannot answer from the state alone, so the exit is
   * answered FIRST and by name - knowledge, not a quarantine (see `launchEndedRefusal`) - and only
   * then the ordinary "no handoff can be made from here" refusal. Both cabin reads go through this
   * one seam, so neither can ask a game that has ended.
   */
  const cabinListingPlayerHost = (): StardewOwnedPlayerHostBootstrap => {
    if (recordPlayerHostExit() !== null) throw new Error(PLAYER_HOST_EXITED_REFUSAL);
    const owner = exactOwner;
    if (owner === undefined || !isGameLifecyclePlayerHostUp(lifecycleState))
      throw new Error("stardew_cabin_handoff_unavailable");
    return owner;
  };

  const readCabinChoices = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewCabinChoicesV1> =>
    consumeBrowserAdmission(admission, "cabin_read", async (browserSessionId, sessionExpiry) => {
      const owner = cabinListingPlayerHost();
      const boundRevision = revision;
      const choices = await handoffCoordinator.list(owner);
      // A live, generation-correlated advertisement with no cabin this companion
      // may use is not "nothing to confirm yet": the AI-client launch is reached
      // only through a confirmed cabin handoff, so an empty list here is the fact
      // that this host world cannot host the companion at all. Name it instead of
      // returning an empty choice list the browser surfaces as no options.
      if (choices.length === 0) throw new Error("stardew_player_host_cabin_unavailable");
      if (revision !== boundRevision || isClosing()) throw new Error("stardew_cabin_handoff_revision_changed");
      // The one deadline the OFFER carries: how long a person may take over it (`STARDEW_CABIN_PRESS_WINDOW_MS`),
      // under this attempt's own deadline and the browser session's. It is deliberately not the advertisement's
      // ~3 s lease - the world answers whether the cabin is still free when the press arrives.
      const pressWindowEndsAtMs = Date.now() + STARDEW_CABIN_PRESS_WINDOW_MS;
      return {
        apiVersion: 1 as const,
        choices: choices.map((choice) => {
          const choiceHandle = randomBytes(32).toString("base64url");
          const expiresAtMs = Math.min(choice.expiresAtMs, joinDeadlineMs(sessionExpiry), pressWindowEndsAtMs);
          cabinHandles.set(
            choiceHandle,
            Object.freeze({
              browserSessionId,
              owner,
              revision: boundRevision,
              expiresAtMs,
              choice,
              consumed: { value: false },
            }),
          );
          return { displayLabel: choice.displayLabel, availability: "available" as const, choiceHandle, expiresAtMs };
        }),
      };
    });

  const confirmCabinChoice = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: StardewCabinConfirmCommandV1,
  ): Promise<StardewCabinConfirmResultV1> =>
    consumeBrowserAdmission(admission, "cabin_confirm", (browserSessionId, sessionExpiry) => {
      const payload = JSON.stringify(command);
      const existing = cabinConfirmations.get(command.idempotencyKey);
      if (existing !== undefined) {
        if (existing.payload !== payload) throw new Error("stardew_cabin_idempotency_conflict");
        if (existing.uncertain.value) throw new Error("stardew_cabin_publication_uncertain");
        return existing.promise;
      }
      const handle = cabinHandles.get(command.choiceHandle);
      if (handle === undefined) throw new Error("stardew_cabin_choice_handle_invalid");
      if (handle.browserSessionId !== browserSessionId) throw new Error("stardew_cabin_choice_session_conflict");
      if (handle.owner !== exactOwner || handle.revision !== revision)
        throw new Error("stardew_cabin_choice_revision_stale");
      if (handle.expiresAtMs <= Date.now()) throw new Error("stardew_cabin_choice_expired");
      if (handle.consumed.value) throw new Error("stardew_cabin_choice_consumed");
      if (cabinConfirmationKey !== undefined) throw new Error("stardew_cabin_confirmation_conflict");

      handle.consumed.value = true;
      cabinConfirmationKey = command.idempotencyKey;
      // What the connect this press triggers may spend, and why it is NOT the offer's window.
      //
      // `handle.expiresAtMs` is the PRESS window (`STARDEW_CABIN_PRESS_WINDOW_MS`, checked above): how long a
      // person may take over the offer, under this attempt's own deadline. It is not the advertisement's ~3 s
      // lease either - that lease says when the Mod's document stops being evidence, and the game decides whether
      // the choice went stale when the press arrives (`confirmAndRequest` re-reads it). Handing this window (or,
      // before it existed, the lease) to the bridge connect made the attempt's budget electrical noise: by the time
      // the loop below runs, the manifest has been admitted, the AI-client profile materialized and the client
      // launched, so the window can already be spent and one attempt failed immediately as
      // `bridge_connect_deadline_exceeded`. The attach is the join this lifecycle's own budget
      // owns, read here exactly as the resume and create paths read it.
      const joinDeadline = joinDeadlineMs(sessionExpiry);
      const uncertain = { value: false };
      let manifestAdmitted = false;
      const promise = handoffCoordinator
        .confirmAndAdmit(handle.choice.selection, { confirmed: true })
        .then(async (admission) => {
          manifestAdmitted = true;
          // Retained before anything can fail: the world and farmhand this manifest named are the only
          // identity the forward question can be asked with, and the failure below is exactly when it is
          // asked.
          cabinPublication = admission;
          await internal.materializeAiClientProfileAfterManifestAdmission(handle.owner, admission);
          aiClientProfileMaterialized = true;
          if (isClosing()) throw new Error("stardew_lifecycle_closing");
          if (isClosing()) throw new Error("stardew_lifecycle_closing");
          const result = await withFreshRegisteredInstallation((installation) =>
            aiClientLaunch(handle.owner, installation),
          );
          if (result.status.kind !== "awaiting_ai_client_attestation")
            throw new Error("stardew_ai_client_launch_terminal_projection_invalid");
          if (containedRuntimeTeardown !== undefined) aiClientLaunchThroughRuntime = true;
          while (farmhandGameRuntimeFacade === undefined) {
            if (isClosing()) throw new Error("stardew_lifecycle_closing");
            try {
              farmhandGameRuntimeFacade = await internal.consumeOwnedFarmhandBridgeConnection(
                handle.owner,
                (connection) =>
                  materializeFarmhandGameSession(
                    connection,
                    stardewFarmhandBridgeConnectDeadlineMs(joinDeadline, Date.now()),
                  ),
              );
            } catch (error) {
              if (!isTransientFarmhandBridgeConnectError(error)) throw error;
              await waitForFarmhandBridgeRetry(joinDeadline);
            }
          }
          const enteredLease = await farmhandGameRuntimeFacade.runEnter();
          farmhandGameRuntimeLease = enteredLease;
          if (isClosing()) {
            await farmhandGameRuntimeFacade.close();
            farmhandGameRuntimeFacade = undefined;
            farmhandGameRuntimeLease = undefined;
            farmhandGameRuntimeFacadeClosed = true;
            throw new Error("stardew_lifecycle_closing");
          }
          // The browser Game surface has no Voice attachment. Bind the tracked
          // production absent-Voice STOP adapter before releasing the committed,
          // receipt-owned initial facts. Only then publish this surface incarnation.
          enteredLease.host.attachVoiceStopper(async () => undefined);
          enteredLease.activateCommittedIngress();
      // THE CARD'S HOOKS, ONCE PER ATTACH. They are a card fact rather than a setting, so there is no document to write
      // and no revision to CAS: the table goes to the running world exactly like the action policy beside it, and an
      // empty table is a statement that this card has no hooks (which stops a scan that was running).
      await pushCardBehaviourHooks(
        farmhandGameRuntimeFacade,
        resolveRuntimePaths(manifest.principal, manifest.runtimeRoot).identityProfilePath,
      );
          if (isClosing()) throw new Error("stardew_lifecycle_closing");
          attachmentGeneration = 1;
          // The cabin this press bound, by the Mod's own identity for it and the word its offer carried. The join
          // manifest the admission above verified is the same cabin (`stardew-attachment.ts` matches it against the
          // live session document), so this record is a fact the binding established rather than a copy of the offer.
          attachmentCabin = Object.freeze({ cabinId: handle.choice.cabinId, label: handle.choice.displayLabel });
          attachmentConnectionStatus = "connected_idle";
          actionAuthorityStatus = "active";
          publishGameFact("attachment");
          return Object.freeze({ apiVersion: 1 as const, status: "manifest_admitted" as const });
        })
        .catch(async (error: unknown) => {
          // Written before the classification below, because the leaf this line names is the only copy of the reason
          // that exists: the confirm answer is not durable, the owner record has no field for it, and the surface keeps
          // only the wrapper's own name (`stardew_cabin_publication_uncertain`). See `failureChainLine`.
          console.error(`GameBuddy Stardew cabin handoff failed: ${failureChainLine(error)}`);
          // A wait that ran out proves nothing bad. Quarantine is the durable "this attempt's native
          // state is unknown" terminal - nothing may be opened, recovered or ordinarily closed over
          // it - and it is reachable only from a failure of an operation that really ran. On an
          // expired join the AI client is still owned and the core has restored the owner's
          // connection state, so the attempt stays closable, exactly as the create and resume paths
          // already treat the same expiry. `uncertain` still holds: the manifest WAS admitted, so a
          // replay of this key must not re-publish one.
          if (isFarmhandJoinDeadlineError(error)) {
            uncertain.value = true;
            throw new Error("stardew_farmhand_join_deadline_exceeded", { cause: error });
          }
          // The composer names which of its post-publication questions refused; all of them mean the
          // attachment request may be on disk, so the attempt cannot be re-armed for a second press.
          if (manifestAdmitted || isManifestHandoffUncertainRefusal(error)) {
            uncertain.value = true;
            if (manifestAdmitted && !ownerQuarantined) {
              try {
                await internal.quarantineOwnedPlayerHostOwner(handle.owner);
                ownerQuarantined = true;
              } catch {
                // close() retains the exact owner and retries durable quarantine.
              }
            }
            throw new Error("stardew_cabin_publication_uncertain", { cause: error });
          }
          cabinConfirmations.delete(command.idempotencyKey);
          cabinConfirmationKey = undefined;
          handle.consumed.value = false;
          throw error;
        });
      cabinConfirmations.set(command.idempotencyKey, Object.freeze({ payload, promise, uncertain }));
      return promise;
    });

  /**
   * The press that asks the Mod's own document whether this save holds her.
   *
   * It is the ONE caller of the probe and of the release the probe licenses, and the order is the
   * answer's own: the evidence is read, the ONE decision mapping says what it licenses, and only the
   * `release_and_offer_cabin` step reaches a write - behind the four assertions the composer re-checks
   * under the registration lock. Every other answer leaves the quarantine exactly where it is and names
   * why.
   *
   * Nothing here decides a third outcome: the answer is the Host's, the step is `decideStardewCabinQuarantineStep`'s,
   * and the surface is given the answer plus what the release did with it.
   */
  const readCabinOccupancy = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewCabinOccupancyAnswerV1> =>
    consumeBrowserAdmission(admission, "cabin_occupancy", async () => {
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      const owner = exactOwner;
      const publication = cabinPublication;
      if (owner === undefined || publication === undefined) return notAnsweredCabinOccupancy();
      const evidence = await handoffCoordinator.readCabinOccupancy(owner, publication);
      const step = decideStardewCabinQuarantineStep({
        occupancy: evidence.reading.occupancy,
        record: isQuarantinedPublicationAttempt(evidence) ? "publication_uncertain_quarantine" : "other_attempt_state",
      });
      const release =
        step.step === "release_and_offer_cabin"
          ? await releaseQuarantinedPublication(owner, publication, evidence)
          : "not_licensed";
      return Object.freeze({
        apiVersion: 1 as const,
        occupancy: Object.freeze({
          answer: evidence.reading.occupancy.status,
          reason: evidence.reading.occupancy.status === "unknown" ? evidence.reading.occupancy.reason : null,
          cabinId: evidence.reading.occupancy.status === "already_bound" ? evidence.reading.occupancy.cabinId : null,
          boundBy: evidence.reading.occupancy.status === "already_bound" ? evidence.reading.occupancy.boundBy : null,
          publishedAtUnixMs: evidence.reading.publishedAtUnixMs,
          observedAtUnixMs: evidence.reading.observedAtUnixMs,
        }),
        release,
      });
    });

  /**
   * The release, or the ONE refusal name that kept the quarantine.
   *
   * A refusal is an answer, not a thrown failure: the player's press did what it could, and the fact that
   * kept the attempt held is what the surface has to state. Only a failure with no name of its own escapes,
   * because an unnamed failure is not a fact this layer can account for.
   */
  const releaseQuarantinedPublication = async (
    owner: StardewOwnedPlayerHostBootstrap,
    publication: NonNullable<typeof cabinPublication>,
    evidence: StardewCabinOccupancyEvidence,
  ): Promise<StardewCabinQuarantineReleaseRefusal | "released"> => {
    try {
      await handoffCoordinator.releaseQuarantinedCabinPublication(
        owner,
        publication,
        evidence,
        platform.guardian.probeNamedObjects,
      );
      return "released";
    } catch (error) {
      const refusal = stardewCabinQuarantineRefusalOf(error);
      if (refusal === null) throw error;
      console.error(`GameBuddy Stardew cabin quarantine release refused: ${refusal}`);
      return refusal;
    }
  };

  const stopGame = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameStopCommandV1,
  ): Promise<void> =>
    consumeBrowserAdmission(admission, "game_stop", (browserSessionId) => {
      const existing = gameStops.get(command.idempotencyKey);
      if (existing !== undefined) {
        if (
          existing.browserSessionId !== browserSessionId ||
          existing.expectedAttachmentGeneration !== command.expectedAttachmentGeneration
        )
          throw new Error("stardew_game_stop_idempotency_conflict");
        return existing.promise;
      }
      const lease = farmhandGameRuntimeLease;
      if (
        lease === undefined ||
        attachmentGeneration === 0 ||
        attachmentConnectionStatus === "failed" ||
        attachmentTeardownPromise !== undefined ||
        isClosing()
      )
        throw new Error("stardew_game_runtime_unavailable");
      if (command.expectedAttachmentGeneration !== attachmentGeneration)
        throw new Error("stardew_game_attachment_generation_conflict");
      attachmentConnectionStatus = "stopping";
      publishGameFact("attachment");
      let settled: Promise<void>;
      try {
        settled = lease.host.stopAll({
          stopId: command.idempotencyKey,
          sourceEventId: randomUUID(),
          reasonCode: "player_stop_all",
        }).settled;
      } catch (error) {
        attachmentConnectionStatus = "failed";
        publishGameFact("attachment");
        settled = Promise.reject(error);
      }
      const stopGeneration = attachmentGeneration;
      const promise = settled.then(
        () => {
          if (attachmentGeneration === stopGeneration) {
            attachmentConnectionStatus = "stopped";
            publishGameFact("attachment");
          }
        },
        (error: unknown) => {
          if (attachmentGeneration === stopGeneration) {
            attachmentConnectionStatus = "failed";
            publishGameFact("attachment");
          }
          throw error;
        },
      );
      gameStops.set(
        command.idempotencyKey,
        Object.freeze({
          browserSessionId,
          expectedAttachmentGeneration: command.expectedAttachmentGeneration,
          promise,
        }),
      );
      return promise;
    });

  const teardownAttachment = (): Promise<void> => {
    if (attachmentTeardownPromise !== undefined) return attachmentTeardownPromise;
    const facadeToClose = farmhandGameRuntimeFacade;
    const leaseToCancel = farmhandGameRuntimeLease;
    const generationToClose = attachmentGeneration;
    if (facadeToClose === undefined || leaseToCancel === undefined || generationToClose === 0) return Promise.resolve();

    let resolveAttempt!: () => void;
    let rejectAttempt!: (error: unknown) => void;
    const attempt = new Promise<void>((resolve, reject) => {
      resolveAttempt = resolve;
      rejectAttempt = reject;
    });
    // Publish the shared teardown linearization point before cancellation can
    // synchronously throw or re-enter STOP/disconnect admission.
    attachmentTeardownPromise = attempt;
    attachmentConnectionStatus = "stopping";
    publishGameFact("attachment");

    try {
      leaseToCancel.cancelPromptDefinedTask();
      const stopsToJoin = [...gameStops.values()]
        .filter((stop) => stop.expectedAttachmentGeneration === generationToClose)
        // A terminal STOP failure still permits the stronger containment action
        // of closing the exact semantic facade, but teardown must wait for it.
        .map((stop) => stop.promise.catch(() => undefined));
      void (async () => {
        await Promise.all(stopsToJoin);
        await facadeToClose.close();
        if (
          farmhandGameRuntimeFacade === facadeToClose &&
          farmhandGameRuntimeLease === leaseToCancel &&
          attachmentGeneration === generationToClose
        ) {
          farmhandGameRuntimeFacadeClosed = true;
          farmhandGameRuntimeFacade = undefined;
          farmhandGameRuntimeLease = undefined;
          attachmentGeneration = 0;
          attachmentConnectionStatus = "none";
          actionAuthorityStatus = "unavailable";
          resumedGameSessionId = undefined;
          publishGameFact("attachment");
          publishGameFact("selectedWorld");
        }
      })().then(() => {
        if (attachmentTeardownPromise === attempt) attachmentTeardownPromise = undefined;
        resolveAttempt();
      }, rejectAttempt);
    } catch (error) {
      rejectAttempt(error);
    }

    void attempt.catch(() => {
      if (attachmentTeardownPromise === attempt) attachmentTeardownPromise = undefined;
      if (attachmentGeneration === generationToClose) {
        attachmentConnectionStatus = "failed";
        publishGameFact("attachment");
      }
    });
    return attempt;
  };

  const disconnectGame = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameDisconnectCommandV1,
  ): Promise<void> =>
    consumeBrowserAdmission(admission, "game_disconnect", (browserSessionId) => {
      const existing = gameDisconnects.get(command.idempotencyKey);
      if (existing !== undefined) {
        if (
          existing.browserSessionId !== browserSessionId ||
          existing.expectedAttachmentGeneration !== command.expectedAttachmentGeneration
        )
          throw new Error("stardew_game_disconnect_idempotency_conflict");
        return existing.promise;
      }
      if (attachmentTeardownPromise !== undefined) throw new Error("stardew_game_disconnect_in_progress");
      if (command.expectedAttachmentGeneration !== attachmentGeneration)
        throw new Error("stardew_game_attachment_generation_conflict");
      if (farmhandGameRuntimeFacade === undefined || farmhandGameRuntimeLease === undefined || isClosing())
        throw new Error("stardew_game_runtime_unavailable");
      // A disconnect is the one ending that also says WHERE the session went. The shared teardown's terminal
      // word is `none` - "this browser holds no attachment" - which is exactly what a session that was never
      // connected publishes, so the surface could not tell "you let go" from "you never joined" and offered no
      // step for either. `disconnected` is the contract's own member for it (`ConnectionStatus`), the word the
      // cancelled reconnect publishes, and the fact this route is declared to leave behind
      // (`design/handbook/live-run-chains.md`: `game/disconnect` -> `attachment=none`,
      // `connectionStatus=disconnected`, `actionAuthority=unavailable`, the world still running).
      // It is published HERE and not in the shared teardown, so an ordinary close and the endgame keep `none`;
      // the attachment itself stays `none`/generation 0, which is the shape a successful disconnect owes.
      const promise = teardownAttachment().then(() => {
        // Only the frame where the teardown really landed: a concurrent operation that armed a new attachment
        // in the meantime keeps its own word.
        if (attachmentGeneration !== 0) return;
        attachmentConnectionStatus = "disconnected";
        publishGameFact("attachment");
      });
      gameDisconnects.set(
        command.idempotencyKey,
        Object.freeze({
          browserSessionId,
          expectedAttachmentGeneration: command.expectedAttachmentGeneration,
          promise,
        }),
      );
      return promise;
    });

  const closePartialAttachment = async (): Promise<void> => {
    const stale = farmhandGameRuntimeFacade;
    if (stale === undefined) return;
    await stale.close();
    if (farmhandGameRuntimeFacade === stale) {
      farmhandGameRuntimeLease = undefined;
      farmhandGameRuntimeFacade = undefined;
      farmhandGameRuntimeFacadeClosed = true;
    }
  };

  /**
   * Explicit endgame. This is the only operation that terminates the Player and
   * projects `gameended`, and the only one that settles the contained Guardian
   * attempt (which is what releases the registration's active-attempt pointer).
   *
   * Order matters and mirrors the survival task: terminate/contain both role
   * Jobs through the contained runtime's protected settlement, then settle the
   * durable attempt and release the pointer, then tear the attachment down. A
   * normal close never reaches any of this, so it cannot end the Player world.
   */
  const endgameGame = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameEndgameCommandV1,
  ): Promise<GameEndgameResultV1> =>
    consumeBrowserAdmission(admission, "game_endgame", (browserSessionId) => {
      // The attempt is already ended, so this is the same terminal outcome rather
      // than a new operation -- whether the caller replays the exact key or sends a
      // fresh one. This must be checked before the attachment-generation guard below,
      // because the successful endgame tears the attachment down and resets
      // `attachmentGeneration` to 0, so a repeat with the original generation would
      // otherwise be rejected as a conflict for a game that is already over. Re-driving
      // the runtime would likewise reach its settled latch and surface an opaque
      // `stardew_contained_runtime_settlement_unavailable` to the browser.
      if (endgameSettled) {
        return Promise.resolve(Object.freeze({ apiVersion: 1 as const, status: "gameended" as const }));
      }
      const existing = gameEndgames.get(command.idempotencyKey);
      if (existing !== undefined) {
        if (
          existing.browserSessionId !== browserSessionId ||
          existing.expectedAttachmentGeneration !== command.expectedAttachmentGeneration
        )
          throw new Error("stardew_game_endgame_idempotency_conflict");
        return existing.promise;
      }
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      if (command.expectedAttachmentGeneration !== attachmentGeneration)
        throw new Error("stardew_game_attachment_generation_conflict");
      const owner = exactOwner;
      if (owner === undefined) throw new Error("stardew_game_endgame_unavailable");
      const promise = (async (): Promise<GameEndgameResultV1> => {
        // Nothing else may still be mutating this attempt while it is ended.
        const stopsToJoin = [...gameStops.values()].map((stop) => stop.promise.catch(() => undefined));
        await Promise.all(stopsToJoin);
        if (containedRuntimeTeardown === undefined) throw new Error("stardew_game_endgame_unavailable");
        // Tear the semantic attachment down first, exactly like the proven
        // disconnect path: this cancels the prompt-defined task and closes the
        // facade before anything else touches the attempt. Doing this after the
        // roles are contained would leave a lease whose task was never cancelled.
        await teardownAttachment();
        // Terminate and drain both role Jobs through the Guardian. The contained
        // runtime's settlement is deliberately guarded: it refuses unless every
        // role that actually launched is already contained, so the endgame must
        // contain them itself and can never settle an attempt whose processes are
        // still live.
        if (playerHostLaunchThroughRuntime && !runtimeContained.playerHost) {
          await containedRuntimeTeardown.containPlayerHost(owner);
          runtimeContained.playerHost = true;
        }
        if (aiClientLaunchThroughRuntime && !runtimeContained.aiClient) {
          await containedRuntimeTeardown.containAiClient(owner);
          runtimeContained.aiClient = true;
        }
        // Settle the contained attempt exactly once. This is where the durable
        // owner attempt advances to `contained` and the registration pointer is
        // released. Without it the pointer would stay bound forever, because an
        // ordinary close deliberately never contains the Player.
        await containedRuntimeTeardown.settle(owner);
        endgameSettled = true;
        actionAuthorityStatus = "unavailable";
        // The ending the player performed is the LATER fact and it supersedes the exit it
        // followed: from here the surface publishes an ending, not a crash, and publishes it
        // now rather than waiting for the next state read to notice. The observed exit itself
        // is kept in `playerHostExit`, which is the record the launch and cabin refusals still
        // answer with, and the durable attempt record carries the containment this settle wrote.
        attemptEnding = Object.freeze({ kind: "endgame" as const });
        publishGameFact("instance");
        return Object.freeze({ apiVersion: 1 as const, status: "gameended" as const });
      })();
      gameEndgames.set(
        command.idempotencyKey,
        Object.freeze({
          browserSessionId,
          expectedAttachmentGeneration: command.expectedAttachmentGeneration,
          promise,
        }),
      );
      return promise;
    });

  /**
   * Rolls a fresh AI-client activation this lifecycle started back to the
   * composition's fully consumed base, the shape in which the core admits the
   * next activation.
   *
   * The composition consumes the owner's one-shot AI-client launch and bridge
   * connection reservations unconditionally here -- including when the FIRST
   * launch of this owner failed, and including a launch that was claimed while
   * its bridge connection had not been consumed yet -- so both states are
   * `consumed` afterwards no matter how far the attempt got. Every failure exit
   * of a started activation therefore runs through this rollback rather than
   * leaving the core partially consumed.
   */
  const abandonAiClientActivation = async (owner: StardewOwnedPlayerHostBootstrap): Promise<void> => {
    try {
      await internal.abandonFarmhandAiClientActivation(owner);
    } catch {
      // The composition rejects a forged, unknown or cross-composition owner
      // before the consumed transition. The rollback is best effort and the
      // failure that caused it stays primary.
      return;
    }
  };

  /**
   * Leaves the owner's AI-client activation in the one shape the core admits for
   * a fresh attach: a genuinely new generation when the previous activation
   * already ran to its end, or the still intact first activation when it never
   * did. Both shapes then run the same launch below.
   *
   * The core is the only authority for that fact -- `launchStates.aiClient` and
   * `bridgeConnectionState` are its own fields -- and
   * `prepareFreshFarmhandAiClientActivation` asserts exactly that pair before it
   * reserves, rotates or stops anything, failing closed with its own
   * `FarmhandBridgeConnectionNotAvailableError` while the previous
   * activation was not fully consumed. Asking it here, with no side effect
   * before its own assertion, is what makes the two impossible to disagree: a
   * mirrored coordinator latch could not see the composition's partial
   * transition (a launch that was claimed while its bridge connection was still
   * armed), and a latch that disagreed made the next create report a permanent
   * `accepted` that never progresses. Every other failure is a real one and is
   * never reclassified.
   */
  const beginFarmhandAiClientActivation = async (owner: StardewOwnedPlayerHostBootstrap): Promise<void> => {
    try {
      await internal.prepareFreshFarmhandAiClientActivation(owner);
    } catch (error) {
      if (!isFirstFarmhandAiClientActivationIntact(error)) throw error;
    }
  };

  /**
   * Closes any stale previous-activation attachment (facade/lease) through the
   * shared teardown machinery before the fresh resume activation is minted, so
   * no old-activation in-memory objects outlive the new activation. A facade
   * left without a lease (a failed enter) is closed directly; a facade+lease
   * pair goes through the full teardown timing (prompt-task cancel, stops
   * join, exact facade close, generation/authority reset).
   */
  const closeStaleAttachment = async (): Promise<void> => {
    if (farmhandGameRuntimeLease !== undefined && farmhandGameRuntimeFacade !== undefined) {
      await teardownAttachment();
      return;
    }
    await closePartialAttachment();
  };

  /**
   * The refusal a settle answers with when the ended attempt still holds the durable
   * registration pointer. It is not a launch refusal and not a close failure: the
   * attempt is over, but the one bookkeeping fact a NEW attempt needs - a free
   * pointer - is still held, and only the OS proving the attempt's Guardian-owned
   * objects gone can free it.
   */
  const ATTEMPT_SETTLE_REFUSED = "stardew_player_host_attempt_settle_refused";
  /**
   * Hands an attempt that really ended back to the surface, so the next attempt can be
   * prepared. Returns `undefined` when there is nothing to hand back - the common case
   * for a lifecycle that never launched, for an attempt that only staged, and for an
   * attempt whose outcome nobody knows.
   *
   * Two endings are knowledge and both settle: the Guardian reported the Player Host
   * process gone, or an explicit endgame already settled the attempt durably.
   * `launch_quarantined` is the opposite fact - a launch or an attestation whose outcome
   * nobody knows - and it is answered first, because re-driving an unprovable native
   * effect is exactly what must never be reachable through this door. Such an attempt
   * keeps its generation and never settles, for this Host's life.
   *
   * What makes the settle SAFE is that the next attempt can reach nothing of this one.
   * Under ADR-0015 the attempt is the Guardian session: its lease, both its Jobs, its
   * arm binding and its attestation are minted per owner reservation and its other
   * attempt identity (bootstrap id, revision, instance id, all three native names)
   * comes from that reservation, not from this lifecycle. So the settle's whole job is
   * to stop holding the ended attempt and prove the durable pointer is free - never to
   * reuse, repair or re-attest anything it built:
   *
   * 1. This attempt's own authority ends. The exact semantic facade goes first (through
   *    the shared teardown timing), then the AI client's role, then the platform
   *    session that holds the Guardian. The PLAYER role is never contained here: its
   *    world ended on its own and `contain_role` stays the explicit endgame's own
   *    authenticated operation (ADR-0007).
   * 2. The durable attempt is released by the ONE pass allowed to release it -
   *    `reconcileHeldBootstrapRegistration`, the same bookkeeping the boot runs. It
   *    finalises an attempt whose Guardian-owned objects the OS proves gone as
   *    `ai_settled_player_preserved`, never claims containment, and leaves everything
   *    untouched when the objects are present or unverifiable. A pointer still bound
   *    afterwards refuses the settle by name instead of letting a second attempt be
   *    prepared on top of the first one.
   * 3. Only then does this lifecycle forget the attempt. Its owner, admission,
   *    activation promise, launch promise, exit record, mod count and runtime flags were
   *    the attempt's alone, and the generation advances so nothing it bound can be sent
   *    again. The Player Host process owner is told the attempt ended too, so the one-shot
   *    launch reservation it minted belongs to an attempt that is over. The attestation
   *    needed no reset of its own: it is the `player_host_attested`
   *    state this lifecycle is leaving for `inactive`.
   */
  const settleEndedAttempt = (): Promise<void> | undefined => {
    if (attemptSettlePromise !== undefined) return attemptSettlePromise;
    const owner = exactOwner;
    if (owner === undefined || lifecycleState === "launch_quarantined" || isClosing()) return undefined;
    const endedByReportedExit = recordPlayerHostExit() !== null;
    if (!endedByReportedExit && !endgameSettled) return undefined;
    // The ended attempt's own activation latch belongs to the attempt being handed back,
    // not to the one being prepared, and it is released here - synchronously, before the
    // first await - so the very call that settles the attempt is the one that may prepare
    // the next one. It is safe because an ended attempt runs no command of its own any
    // more, and a settle that then refuses leaves nothing latched: the next press asks
    // again, which is exactly what a refused settle needs.
    acceptedAdmission = undefined;
    activationPromise = undefined;
    const settling = (async (): Promise<void> => {
      // A teardown already in flight owns the facade this settle would otherwise read.
      const sharedTeardown = attachmentTeardownPromise;
      if (sharedTeardown !== undefined) await sharedTeardown.catch(() => undefined);
      await closeStaleAttachment();
      if (containedRuntimeTeardown !== undefined) {
        if (aiClientLaunchThroughRuntime && !runtimeContained.aiClient) {
          await containedRuntimeTeardown.containAiClient(owner);
          runtimeContained.aiClient = true;
        }
        if ((playerHostLaunchThroughRuntime || aiClientLaunchThroughRuntime) && !runtimeClosed) {
          await containedRuntimeTeardown.close(owner);
          runtimeClosed = true;
        }
      }
      const heldBefore = (await readStardewInstallationRegistration(runtimeRoot))?.activeAttempt ?? null;
      if (heldBefore !== null) {
        await internal.reconcileHeldBootstrapRegistration(runtimeRoot, platform.guardian.probeNamedObjects);
        const heldAfter = (await readStardewInstallationRegistration(runtimeRoot))?.activeAttempt ?? null;
        if (heldAfter !== null) throw new Error(ATTEMPT_SETTLE_REFUSED);
      }
      // 3. Only now does this lifecycle forget the attempt. Its activation latch was
      // released when the settle began (it belongs to the attempt handed back, and
      // the one being prepared has taken it since); everything below was this
      // attempt's alone.
      //
      // The attempt's private session material goes HERE and nowhere earlier: the quarantine keeps it because the
      // cabin-occupancy probe authenticates a READ of the Mod's document with its token, and this is the moment the
      // attempt stops existing for this Host.
      internal.forgetOwnedPlayerHostMaterial(owner);
      exactOwner = undefined;
      ownerQuarantined = false;
      launchPromise = undefined;
      if (playerHostExit !== null)
        attemptEnding = Object.freeze({ kind: "player_host_exit" as const, exitCode: playerHostExit.exitCode });
      playerHostExit = null;
      playerModCount = 0;
      aiClientProfileMaterialized = false;
      endgameSettled = false;
      playerHostLaunchThroughRuntime = false;
      aiClientLaunchThroughRuntime = false;
      // The attempt's one-shot Player Host and AI-client launch reservations are spent with the
      // attempt. Without this the process owners refuse every later attempt with
      // `owned_player_host_launch_already_active` / `owned_ai_client_launch_already_active` - the
      // latches left below this lifecycle, and the reason a second game needed a second Host process
      // (ADR-0015 §6 U4a).
      internal.noteAttemptEnded();
      runtimeContained.playerHost = false;
      runtimeContained.aiClient = false;
      runtimeClosed = false;
      farmhandGameRuntimeFacadeClosed = false;
      gameLaunches.clear();
      gameSetups.clear();
      gameEndgames.clear();
      cabinHandles.clear();
      cabinConfirmations.clear();
      cabinConfirmationKey = undefined;
      cabinPublication = undefined;
      attachmentGeneration = 0;
      attachmentConnectionStatus = "none";
      actionAuthorityStatus = "unavailable";
      resumedGameSessionId = undefined;
      playerHostInstanceGeneration = 0;
      transition("inactive");
      publishGameFact("instance");
      publishGameFact("attachment");
      publishGameFact("selectedWorld");
    })();
    attemptSettlePromise = settling;
    /** Released when the settle finishes, by handing the attempt back or by refusing to. */
    const releaseSettleLatch = (): void => {
      if (attemptSettlePromise === settling) attemptSettlePromise = undefined;
    };
    // One settle per ATTEMPT, not one per lifecycle: the attempt this one handed back is over, and
    // the next press asks afresh what - if anything - still has to be settled.
    void settling.then(releaseSettleLatch, releaseSettleLatch);
    return settling;
  };

  /**
   * Builds the fresh resume activation over the registered world binding: a
   * new Farmhand bridge connection (hello/instance-binding check), a new
   * unmounted semantic facade and entered lease (fresh observation and the
   * Game-owned companion conversation runtime), then the committed ingress
   * publication. Only the coordinator's existing materializer attach seam is
   * reused; no old activation task or prompt state is resumed. Each resume
   * first arms a fresh per-activation connection/launch generation in the core
   * (ending the previous activation's AI, never reusing its connection,
   * callback, lease, or attachment), then relaunches the AI client under the
   * existing launch authority before consuming the freshly armed connection.
   * `isCancelRequested` lets an attempt's own cancel epoch terminate the retry
   * loop at every safe point and prevent any stale reconnect from completing,
   * and `cancelledCode` is the bounded code that epoch reports. Both callers now
   * pass a live epoch: a resume its `game.resume.cancel` epoch, a create the
   * epoch the exit sets before it joins (`assertCreateNotCancelled` reads the
   * same one at the phase boundaries). The create used to pass a never-requested
   * check, which is what made the exit wait out a whole join for a world nobody
   * would attach to.
   * `aiClientActivation` selects which of the two legal activation shapes runs:
   * a resume (`re_arm`) arms a fresh one-shot launch/connection generation first
   * because a resume is only admitted over an activation that already ended,
   * while a create (`core_admitted`) lets the core admit either that fresh
   * generation or the owner's still intact first activation, so a create that
   * owns the very first activation of its Player Host launches through the
   * still-untouched reservations without the coordinator having to guess.
   * Returns true when the attach completed, false when the attempt stays
   * accepted because the attach cannot be built inside this instance (the
   * profile was never materialized or no prior activation exists to supersede).
   */
  const attachResumedWorld = async (
    deadlineMs: number,
    isCancelRequested: () => boolean,
    aiClientActivation: FreshAiClientActivation,
    cancelledCode: string,
  ): Promise<boolean> => {
    const owner = exactOwner;
    if (owner === undefined) return false;
    attachmentConnectionStatus = "syncing";
    publishGameFact("attachment");
    try {
      if (farmhandGameRuntimeFacade === undefined) {
        // Fresh activation: leave the owner's one-shot activation in the shape
        // the core admits, then relaunch the AI client through the existing
        // Stage D seam (fresh installation reread before the exact claim at the
        // launch decision). Only the arm above can fail without having touched
        // the activation; from the launch on, every exit is rolled back by the
        // single catch below.
        if (aiClientActivation === "re_arm") {
          await internal.prepareFreshFarmhandAiClientActivation(owner);
          if (isCancelRequested()) throw new Error(cancelledCode);
        } else {
          await beginFarmhandAiClientActivation(owner);
        }
        try {
          await withFreshRegisteredInstallation((installation) => aiClientLaunch(owner, installation));
          if (isCancelRequested()) throw new Error(cancelledCode);
          while (farmhandGameRuntimeFacade === undefined) {
            if (isClosing()) throw new Error("stardew_lifecycle_closing");
            if (isCancelRequested()) throw new Error(cancelledCode);
            try {
              farmhandGameRuntimeFacade = await internal.consumeOwnedFarmhandBridgeConnection(owner, (connection) =>
                materializeFarmhandGameSession(
                  connection,
                  stardewFarmhandBridgeConnectDeadlineMs(deadlineMs, Date.now()),
                ),
              );
            } catch (error) {
              if (!isTransientFarmhandBridgeConnectError(error)) throw error;
              // Cancel epoch check before every retry wait (card D3.3): a cancel
              // terminates the retry loop instead of letting it continue.
              if (isCancelRequested()) throw new Error(cancelledCode);
              await waitForFarmhandBridgeRetry(deadlineMs);
            }
          }
        } catch (error) {
          if (isCancelRequested()) throw new Error(cancelledCode);
          // ONE rollback for the whole started activation, so no exit can leave
          // the core partially consumed: a failed launch, a refused or failed
          // bridge connection, a deferred error and an expired retry wait alike.
          // The retry wait used to escape without it -- leaving the AI launch
          // claimed while its bridge connection stayed armed -- and the next
          // activation then asked the core for a fresh generation, was refused
          // as not available, and was reported as a permanent `accepted` that
          // never progresses.
          await abandonAiClientActivation(owner);
          if (isResumeAttachDeferredError(error)) {
            // The attempt stays accepted: the fresh attach is pending on the next
            // layer's fresh connection/launch authority for this owner.
            attachmentConnectionStatus = "reconnecting";
            publishGameFact("attachment");
            return false;
          }
          throw error;
        }
        if (isCancelRequested()) {
          await closePartialAttachment();
          throw new Error(cancelledCode);
        }
      }
    } catch (error) {
      if (isResumeAttachDeferredError(error)) {
        // The attempt stays accepted: the fresh attach is pending on the next
        // layer's fresh connection/launch authority for this owner.
        attachmentConnectionStatus = "reconnecting";
        publishGameFact("attachment");
        return false;
      }
      throw error;
    }
    const enteredLease = await farmhandGameRuntimeFacade.runEnter();
    farmhandGameRuntimeLease = enteredLease;
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    if (isCancelRequested()) {
      // The reconnect epoch is terminated before its ingress commits; only a
      // partial facade (never a committed attachment) is closed here.
      await closePartialAttachment();
      throw new Error(cancelledCode);
    }
    enteredLease.host.attachVoiceStopper(async () => undefined);
    enteredLease.activateCommittedIngress();
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    // The resumed world is attached with actions paused: the authority is
    // reopened only by a fresh explicit Game instruction (ready-actions-paused).
    attachmentConnectionStatus = "connected_idle";
    publishGameFact("attachment");
    return true;
  };

  const resume: StardewProductionLifecycleActivationOwner["resume"] = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameResumeCommandV1,
  ): Promise<GameResumeResultV1> =>
    consumeBrowserAdmission(admission, "game_resume", (browserSessionId, sessionExpiryMs) => {
      const prior = gameResumes.get(command.idempotencyKey);
      if (prior !== undefined) {
        if (
          prior.browserSessionId !== browserSessionId ||
          prior.gameSessionId !== command.gameSessionId ||
          prior.expectedAttachmentGeneration !== command.expectedAttachmentGeneration
        )
          throw new Error("stardew_game_resume_idempotency_conflict");
        return prior.promise;
      }
      if (resumePromise !== undefined || createPromise !== undefined)
        throw new Error("stardew_game_resume_in_progress");
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      // Resume is the recovery seam over a previously ended activation. A live,
      // healthy attached runtime is still a single-activation authority, so a
      // fresh generation is never minted on top of one; a stale attachment
      // marked failed is closed through the shared teardown machinery instead.
      if (farmhandGameRuntimeLease !== undefined && attachmentConnectionStatus !== "failed")
        throw new Error("stardew_game_runtime_unavailable");
      // One coordinator owns one resumed world binding; resuming a different
      // Game session under the same lifecycle is a stale cross-session command.
      if (resumedGameSessionId !== undefined && command.gameSessionId !== resumedGameSessionId)
        throw new Error("stardew_game_resume_idempotency_conflict");
      // Fresh resume generations start at >= 2, strictly increment, and never
      // reuse the 0/1 pair owned by the initial activation.
      const nextGeneration = Math.max(attachmentGeneration + 1, 2);
      if (command.expectedAttachmentGeneration !== nextGeneration)
        throw new Error("stardew_game_attachment_generation_conflict");
      const resumeDeadlineMs = joinDeadlineMs(sessionExpiryMs);
      // A genuinely new attempt resets the cancel epoch; a cancel is only
      // admitted while THIS attempt is in flight, so no stale flag survives.
      resumeCancelRequested = false;
      let attempt!: Promise<GameResumeResultV1>;
      attempt = (async (): Promise<GameResumeResultV1> => {
        try {
          const gameSessionId = command.gameSessionId;
          if (gameSessionId === undefined) {
            // Nothing was named, so there is nothing to resolve and no world was
            // touched. This is the typed answer the command has always had, and
            // it stays a 200 outcome rather than a refusal: the player asked for
            // a reconnect without saying which session, and no session was
            // rejected.
            return Object.freeze({ apiVersion: 1, status: "unavailable" });
          }
          const outcome = await worldBindingResolver.resolveWorldBinding(gameSessionId);
          if (isClosing()) throw new Error("stardew_lifecycle_closing");
          if (!outcome.ok) {
            // The player NAMED a session and the store holds no resumable world
            // for it (absent, another integration's, or terminal). Refusing by
            // name is the difference between "that game cannot be resumed, pick
            // another" and the generic retry that never succeeds; no activation
            // is created for any of the three.
            throw new Error("stardew_game_resume_session_unavailable");
          }
          // Close any stale failed attachment so no old-activation facade/lease
          // outlives the fresh activation.
          await closeStaleAttachment();
          if (isClosing()) throw new Error("stardew_lifecycle_closing");
          // Fresh activation: the world binding is registered and resumable.
          // Actions pause until a new explicit Game instruction reopens the
          // authority; no old task or prompt state is resumed.
          resumedGameSessionId = gameSessionId;
          publishGameFact("selectedWorld");
          attachmentGeneration = nextGeneration;
          attachmentConnectionStatus = "reconnecting";
          actionAuthorityStatus = "paused";
          publishGameFact("attachment");
          const attached = await attachResumedWorld(
            resumeDeadlineMs,
            () => resumeCancelRequested,
            "re_arm",
            "stardew_game_resume_cancelled",
          );
          if (isClosing()) throw new Error("stardew_lifecycle_closing");
          // A cancel epoch that terminated the attempt (deferred path) must
          // never surface as a successful accepted result.
          if (resumeCancelRequested) throw new Error("stardew_game_resume_cancelled");
          return Object.freeze({
            apiVersion: 1,
            status: attached ? "attached" : "accepted",
          });
        } catch (error) {
          if (isClosing()) throw new Error("stardew_lifecycle_closing", { cause: error });
          if (isResumeCancelledError(error)) {
            // The cancel seam owns the reconnect teardown and the disconnected
            // projection; the failed-attachment projection must not overwrite it.
            throw error;
          }
          if (isResumeSessionUnavailableError(error)) {
            // Nothing was resolved, so nothing failed: reporting `failed` here
            // would tell the player their world is broken when the only wrong
            // thing was the session identity they chose.
            throw error;
          }
          attachmentConnectionStatus = "failed";
          publishGameFact("attachment");
          // A partial facade created before its lease entered must not outlive
          // the failed attempt; a facade+lease pair is retained for the shared
          // teardown on retry/close.
          if (farmhandGameRuntimeLease === undefined && farmhandGameRuntimeFacade !== undefined) {
            try {
              await closePartialAttachment();
            } catch {
              // Retained for the coordinator close retry.
            }
          }
          throw error;
        } finally {
          if (resumePromise === attempt) resumePromise = undefined;
        }
      })();
      resumePromise = attempt;
      gameResumes.set(
        command.idempotencyKey,
        Object.freeze({
          browserSessionId,
          gameSessionId: command.gameSessionId,
          expectedAttachmentGeneration: command.expectedAttachmentGeneration,
          promise: attempt,
        }),
      );
      return attempt;
    });

  /**
   * The create attempt's phase boundary, in the one place every phase hands
   * control to the next.
   *
   * `isClosing` comes first and keeps its own code, so an ordinary close still
   * reports `stardew_lifecycle_closing` exactly as before; the create cancel
   * epoch is the second reader of the same boundary. Both end the attempt
   * BEFORE the next phase starts anything, and both are then settled by the
   * attempt's own catch, which is the only place that decides the durable end
   * state. Cancelling between phases is therefore not a new mechanism: it is the
   * same stop the exit already performed through `isClosing`, made reachable for
   * the one wait that outlives the exit.
   */
  const assertCreateNotCancelled = (): void => {
    if (isClosing()) throw new Error("stardew_lifecycle_closing");
    if (createCancelRequested) throw new Error(STARDEW_GAME_CREATE_CANCELLED);
  };

  /**
   * Coordinator-owned start-new-game seam (boundary card D1/D2). Admitted
   * creates persist the binding intent (pending rev1), re-admit their own
   * manifest handoff, invoke the selected integration's private
   * createWorldBinding seam, register the world binding (registered rev1),
   * complete the session (resumable rev2), ensure the AI client profile is
   * materialized and then run the first activation (generation 1) with actions
   * paused (ready-actions-paused; only game.reopen reopens). The two failure
   * paths are mutually exclusive and store-enforced, and both are driven by the
   * ONE closure `settleFailedCreateAttempt`: before registration the pending
   * intent fails closed to failed rev2 with no binding row; after registration
   * the binding goes terminal (rev2) with the metadata failed (rev3) in one
   * transaction. The result is never `attached` unless the first activation
   * completed; a closed/unmounted createWorldBinding seam or any phase failure
   * yields `unavailable` with a null gameSessionId. Create is a post-launch
   * operation (path B'): it is admitted only over the exact Player Host this
   * lifecycle already launched and attested, and the opaque bindingRef it
   * persists is the one the private seam derived from the slot that launched
   * Player Host observed - the slot published in the signed join manifest this
   * create's own handoff admission issued, never a caller-supplied, derived or
   * reassembled world identity.
   */
  const createGameSession: StardewProductionLifecycleActivationOwner["createGameSession"] = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameCreateCommandV1,
  ): Promise<GameCreateResultV1> =>
    consumeBrowserAdmission(admission, "game_create", (browserSessionId, sessionExpiryMs) => {
      const prior = gameCreates.get(command.idempotencyKey);
      if (prior !== undefined) {
        if (
          prior.browserSessionId !== browserSessionId ||
          prior.integrationId !== command.integrationId ||
          prior.continuityIdentityId !== command.continuityIdentityId
        )
          throw new Error("stardew_game_create_idempotency_conflict");
        return prior.promise;
      }
      if (createPromise !== undefined || resumePromise !== undefined)
        throw new Error("stardew_game_create_in_progress");
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      // Single-activation authority (card D4): a live healthy attachment is a
      // live world; create is a Start-new-game operation for the post-resume
      // surface and never mints on top of one.
      if (farmhandGameRuntimeLease !== undefined && attachmentConnectionStatus !== "failed")
        throw new Error("stardew_game_runtime_unavailable");
      // Card D6: integrationId must be the coordinator's own published
      // integration; anything else would register a session this surface could
      // never attach (cross-session/world misconnect prevention).
      if (command.integrationId !== STARDEW_GAME_INTEGRATION_ID)
        throw new Error("stardew_game_create_integration_conflict");
      // Owner ruling (a)/(b): path B' creates the world through the Player Host
      // that is already running (the Mod drives the game's own native new-game
      // entry), so create is a post-launch operation: launch-before-create. The
      // exact owner this lifecycle launched must exist and must already have
      // passed its host attestation; a create that arrives before that launch is
      // a stale command and fails closed here, instead of silently persisting a
      // binding intent and sitting at `accepted` forever. Create never launches:
      // the single launch authority stays `launchPlayerHost`.
      if (exactOwner === undefined || lifecycleState !== "player_host_attested")
        throw new Error("stardew_game_create_player_host_unavailable");
      // The store-level creation request and world binding operation identities
      // are minted inside the coordinator's idempotency slot and retained in it
      // for the terminal failure path (card D1 decision 3 / D2).
      const creationRequestId = randomBytes(32).toString("base64url");
      const operationId = randomBytes(32).toString("base64url");
      const createDeadlineMs = joinDeadlineMs(sessionExpiryMs);
      // Resolved once per admitted command so the failure closure below always
      // reaches the same durable surface and the same seam builder the attempt
      // started with, after the attempt's own block scope has unwound.
      const creationAuthority = gameSessionCreationAuthority;
      const createWorldBindingSeamFactory = createWorldBindingSeam;
      // A genuinely new attempt resets the cancel epoch: only the exit sets it,
      // and a stale flag must never cancel an attempt it did not start (the same
      // reset the resume epoch has).
      createCancelRequested = false;
      let attempt!: Promise<GameCreateResultV1>;
      attempt = (async (): Promise<GameCreateResultV1> => {
        let metadata: ProductionGameSessionMetadata | null = null;
        let bindingRegistered = false;
        try {
          // A closed/unmounted integration seam fails the create before any
          // durable write: never a fabricated attached result, never a resumable
          // half-record (the fake second integration implements the same seam).
          if (creationAuthority === undefined || createWorldBindingSeamFactory === undefined)
            throw new Error("stardew_game_world_creation_unavailable");
          // Owner ruling (d): re-attest the same exact owner's Player Host
          // session before consuming it. The world this create now binds must be
          // the one the launched Player Host observed, so the durable create is
          // never based on a stale, pre-launch attestation; a correlation
          // failure is terminal for the exact owner (quarantine + failed launch)
          // and no binding intent is written.
          await correlatePlayerHostAttestation();
          assertCreateNotCancelled();
          // Phase 1: persist the binding intent (pending rev1 + store-minted
          // gameSessionId). The id is opaque; every later durable step re-verifies
          // it through the store's own CAS checks. It is written first, before the
          // game is asked for a world, so a create that has already reached the
          // native handoff always has a durable row the failure closure can settle.
          metadata = await creationAuthority.createGameSessionMetadata({
            creationRequestId,
            integrationId: command.integrationId,
            continuityIdentityId: command.continuityIdentityId,
          });
          assertCreateNotCancelled();
          // Phase 2a: admit THIS create's own manifest handoff before the
          // integration-private world-binding seam. The seam's only authority for
          // the observed slot is the signed join manifest the exact launched
          // Player Host issued for this create's own attachment request, and that
          // manifest exists only once this admission has confirmed the cabin and
          // waited for it to be issued; running the seam first would make it read
          // a manifest that belongs to another request (or to no request at all)
          // and it would fail closed on every create. This mirrors the proven
          // cabin-handoff order - `confirmAndAdmit` first, then the owner-scoped
          // work that depends on the admitted manifest (the headless topology's
          // list/confirmAndAdmit/materialize sequence). The exact owner is
          // re-checked here because the activation guard above ran synchronously.
          const handoffOwner = exactOwner;
          if (handoffOwner === undefined) throw new Error("stardew_game_create_player_host_unavailable");
          const choices = await handoffCoordinator.list(handoffOwner);
          const choice = choices[0];
          if (choice === undefined) throw new Error("stardew_game_create_cabin_unavailable");
          const manifestAdmission = await handoffCoordinator.confirmAndAdmit(choice.selection, { confirmed: true });
          assertCreateNotCancelled();
          // Phase 2b: the selected integration creates the actual world and only
          // then returns an opaque bindingRef. The seam is built per create from
          // the same production composition, closed over the exact owner and the
          // join request identity this create's admission minted; the builder
          // never receives a caller-supplied world identity and the seam never
          // names, derives or reassembles a slot.
          const worldCreationSeam = createWorldBindingSeamFactory({
            owner: handoffOwner,
            joinRequestId: handoffCoordinator.readAdmittedJoinRequestId(handoffOwner, manifestAdmission),
            deadlineMs: createDeadlineMs,
            isCancelled: () => createCancelRequested,
          });
          const world = await worldCreationSeam.createWorldBinding({
            gameSessionId: metadata.gameSessionId,
            integrationId: command.integrationId,
            // No integration-private world request exists on this wire; the
            // generic seam consumes it as an opaque payload for later tasks.
            worldRequest: Object.freeze({}),
          });
          assertCreateNotCancelled();
          // Phase 2c-pre (world-slot crash-recovery trigger): the slot this create
          // is about to register on may still be held by an attempt that never
          // closed out. No holder changes nothing - this create then behaves
          // exactly as it did before this seam existed - while a holder is driven
          // through the existing recovery seam and refused under this create's own
          // bounded code. The world slot is never released here: it is the
          // player's to keep. See `recoverLeftoverWorldBindingSlotHolder`.
          await recoverLeftoverWorldBindingSlotHolder(creationAuthority, command.integrationId, world.bindingRef);
          assertCreateNotCancelled();
          // Phase 2c: register the world binding under the coordinator-minted
          // operation identity (registered rev1), carrying the attempt's own
          // opaque correlation as the holder handle. A read that cannot produce a
          // trustworthy correlation fails this create closed (bounded
          // `stardew_game_create_holder_unavailable`, settled by the same failure
          // closure below) instead of registering a guessed or empty handle.
          const holderHandle = await readWorldBindingHolderHandle();
          assertCreateNotCancelled();
          await creationAuthority.registerGameSessionWorldBinding({
            gameSessionId: metadata.gameSessionId,
            integrationId: command.integrationId,
            bindingRef: world.bindingRef,
            operationId,
            holderHandle,
          });
          bindingRegistered = true;
          assertCreateNotCancelled();
          // Phase 2d: complete the session (resumable rev2).
          await creationAuthority.completeGameSessionBinding({
            creationRequestId,
            gameSessionId: metadata.gameSessionId,
            expectedRevision: 1,
          });
          assertCreateNotCancelled();
          // Phase 2e (owner ruling (c)): the first activation builds a fresh
          // authenticated AI-client connection, which requires the owner's
          // AI-client bridge profile to be materialized first. A Player Host that
          // never admitted a cabin has no materialized profile, so materialize it
          // from the manifest admission this create already holds, exactly like the
          // handoff paths do (the create command carries no cabin choice, and this
          // surface owns one AI Farmhand attachment, so the first available cabin
          // is selected the same way the headless operational topology selects it). The
          // composition materializes a profile at most once per owner, so an owner
          // whose profile already exists (create after a disconnected activation)
          // keeps it and only this create's fresh admission was used for the new
          // world binding. Without this step the first activation would fail
          // deferred with `stardew_farmhand_bridge_profile_not_materialized` and
          // the create would only ever report `accepted`.
          if (!aiClientProfileMaterialized) {
            await internal.materializeAiClientProfileAfterManifestAdmission(handoffOwner, manifestAdmission);
            aiClientProfileMaterialized = true;
            assertCreateNotCancelled();
          }
          // Phase 2f: first activation (generation 1 from a clean surface, else
          // strictly incrementing). This is a new world session, not a resume:
          // the previous resume lineage's in-memory guard is cleared by the stale
          // teardown so it can never shadow the new session, and actions stay
          // paused until a fresh explicit Game instruction reopens them. Whether
          // this owner still holds its intact first activation or must be re-armed
          // onto a fresh one is not the coordinator's to decide: the attach asks
          // the core, which is the only owner of that fact (see
          // `beginFarmhandAiClientActivation`).
          resumedGameSessionId = undefined;
          publishGameFact("selectedWorld");
          await closeStaleAttachment();
          assertCreateNotCancelled();
          // The world this create just bound is now the world this lifecycle owns,
          // so the browser read resolves it through the same integration-private
          // resolver the resume seam uses. Without this the binding was durable but
          // invisible: every projection of a just-created world said `selectedWorld:
          // null` while the session was already resumable.
          resumedGameSessionId = metadata.gameSessionId;
          publishGameFact("selectedWorld");
          attachmentGeneration = Math.max(attachmentGeneration + 1, 1);
          // A created world is a new binding, and the cabin she is given in it is not the cabin this record names.
          attachmentCabin = null;
          attachmentConnectionStatus = "reconnecting";
          actionAuthorityStatus = "paused";
          publishGameFact("attachment");
          const attached = await attachResumedWorld(
            createDeadlineMs,
            () => createCancelRequested,
            "core_admitted",
            STARDEW_GAME_CREATE_CANCELLED,
          );
          assertCreateNotCancelled();
          return Object.freeze({
            apiVersion: 1,
            status: attached ? "attached" : "accepted",
            gameSessionId: metadata.gameSessionId,
          });
        } catch (error) {
          // The ONE durable failure closure of an admitted create, driven by every
          // failure exit above - including a create that close interrupted, since
          // close joins this attempt before it tears anything down. An unfinished
          // create is therefore settled by the durable failure rules instead of
          // leaving a registered binding with resumable metadata behind.
          try {
            await settleFailedCreateAttempt({
              authority: creationAuthority,
              creationRequestId,
              integrationId: command.integrationId,
              operationId,
              metadata,
              bindingRegistered,
            });
          } catch (failureError) {
            // A failure path that cannot be durably applied must never be
            // reported as a clean unavailable outcome.
            throw new Error("stardew_game_create_failed", { cause: failureError });
          }
          // The close that interrupted this create still reaches its caller; the
          // durable state above is already settled.
          if (isClosing()) throw new Error("stardew_lifecycle_closing", { cause: error });
          // The trigger's own bounded refusals are the create failures that are
          // reported as themselves rather than as the generic unavailable outcome:
          // a live holder occupying the slot, and a world that is still the
          // player's to keep, are known, expected product states, and folding them
          // into the same shape as an arbitrary internal failure would hide which
          // one happened. The durable rows above are already settled by the
          // closure, so this cannot leave an inconsistent row behind.
          if (
            error instanceof Error &&
            (error.message === STARDEW_GAME_CREATE_SLOT_HOLDER_NOT_PROVEN_GONE ||
              error.message === STARDEW_GAME_CREATE_WORLD_HELD_BY_PLAYER_RESUME_REQUIRED)
          )
            throw error;
          return Object.freeze({ apiVersion: 1, status: "unavailable", gameSessionId: null });
        } finally {
          if (createPromise === attempt) createPromise = undefined;
        }
      })();
      createPromise = attempt;
      gameCreates.set(
        command.idempotencyKey,
        Object.freeze({
          browserSessionId,
          integrationId: command.integrationId,
          continuityIdentityId: command.continuityIdentityId,
          creationRequestId,
          operationId,
          promise: attempt,
        }),
      );
      return attempt;
    });

  /**
   * Coordinator-owned resume cancel seam (boundary card D3). Only an in-flight
   * resume attempt whose armed generation matches exactly is cancellable; a
   * stale or absent epoch fails closed. The cancel epoch stops the attach
   * retry loop at its safe points, the armed AI activation is abandoned, a
   * partial facade is closed, and the projection becomes disconnected/
   * unavailable while the attachment generation keeps its armed value (a
   * retry mints a fresh attempt identity). The Player world and the durable
   * session state are never touched: no endgame, no terminal binding, no
   * metadata change, the session stays resumable.
   */
  const cancelResume: StardewProductionLifecycleActivationOwner["cancelResume"] = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameResumeCancelCommandV1,
  ): Promise<GameResumeCancelResultV1> =>
    consumeBrowserAdmission(admission, "game_resume_cancel", (browserSessionId) => {
      const prior = gameResumeCancels.get(command.idempotencyKey);
      if (prior !== undefined) {
        if (
          prior.browserSessionId !== browserSessionId ||
          prior.expectedAttachmentGeneration !== command.expectedAttachmentGeneration
        )
          throw new Error("stardew_game_resume_cancel_idempotency_conflict");
        return prior.promise;
      }
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      const inFlight = resumePromise;
      if (inFlight === undefined) throw new Error("stardew_game_resume_cancel_unavailable");
      if (command.expectedAttachmentGeneration !== attachmentGeneration)
        throw new Error("stardew_game_attachment_generation_conflict");
      resumeCancelRequested = true;
      const owner = exactOwner;
      const promise = (async (): Promise<GameResumeCancelResultV1> => {
        // Terminate the armed AI activation and close any partial facade of the
        // reconnect epoch. Both are idempotent against the attempt's own
        // cancelled cleanup and never touch the Player world or durable state.
        if (owner !== undefined) {
          await abandonAiClientActivation(owner);
        }
        await closePartialAttachment().catch(() => undefined);
        // The attempt settles at its next safe point; no stale reconnect can
        // complete afterward.
        await inFlight.catch(() => undefined);
        // If the reconnect epoch committed before the cancel epoch landed, the
        // cancel fails closed instead of tearing down a live attachment (cancel
        // is not disconnect).
        if (farmhandGameRuntimeLease !== undefined && attachmentConnectionStatus === "connected_idle")
          throw new Error("stardew_game_resume_cancel_conflict");
        // Card D3.6: disconnected/unavailable projection; the generation keeps
        // its armed value so Retry mints the next attempt identity (G+1).
        attachmentConnectionStatus = "disconnected";
        actionAuthorityStatus = "unavailable";
        publishGameFact("attachment");
        return Object.freeze({ apiVersion: 1, status: "cancelled" });
      })();
      gameResumeCancels.set(
        command.idempotencyKey,
        Object.freeze({
          browserSessionId,
          expectedAttachmentGeneration: command.expectedAttachmentGeneration,
          promise,
        }),
      );
      return promise;
    });

  /**
   * Coordinator-owned action-authority reopen seam. A resume is the only path
   * that pauses the authority (ready-actions-paused); a fresh explicit Game
   * instruction is the only path that reopens it to active. No old task,
   * facade, lease, or attachment is touched and attachmentGeneration never
   * changes. Fail-closed on any other authority state and on stale idempotency
   * tuples.
   */
  const reopenActionAuthority: StardewProductionLifecycleActivationOwner["reopenActionAuthority"] = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: GameReopenActionAuthorityCommandV1,
  ): Promise<GameReopenActionAuthorityResultV1> =>
    consumeBrowserAdmission(admission, "game_reopen", (browserSessionId) => {
      const prior = gameReopens.get(command.idempotencyKey);
      if (prior !== undefined) {
        if (
          prior.browserSessionId !== browserSessionId ||
          prior.expectedAttachmentGeneration !== command.expectedAttachmentGeneration
        )
          throw new Error("stardew_game_reopen_idempotency_conflict");
        return prior.promise;
      }
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      // Only a fresh explicit Game instruction may reopen a paused authority;
      // it never touches an old task/facade/lease and never changes the
      // attachment generation. A stale tuple from an older attachment fails
      // closed like every other generation-bound mutation command.
      if (actionAuthorityStatus !== "paused") throw new Error("stardew_game_action_authority_not_paused");
      if (command.expectedAttachmentGeneration !== attachmentGeneration)
        throw new Error("stardew_game_attachment_generation_conflict");
      actionAuthorityStatus = "active";
      const result: GameReopenActionAuthorityResultV1 = Object.freeze({ apiVersion: 1, status: "reopened" });
      const promise = Promise.resolve(result);
      gameReopens.set(
        command.idempotencyKey,
        Object.freeze({
          browserSessionId,
          expectedAttachmentGeneration: command.expectedAttachmentGeneration,
          promise,
        }),
      );
      return promise;
    });

  const readInstallationDiscovery = (admission: ComposedReferenceGameBrowserLifecycleActivationAdmission) =>
    consumeBrowserAdmission(admission, "discovery_read", async () => {
      if (installationDiscoveryProvider === undefined) throw new Error("stardew_installation_discovery_unavailable");
      return installationDiscoveryProvider.discover();
    });
  const confirmInstallation = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    candidateId: string,
  ) =>
    consumeBrowserAdmission(admission, "discovery_confirm", async () => {
      if (isClosing() || installationDiscoveryProvider === undefined)
        return Object.freeze({ status: "unavailable" as const });
      let locator: string;
      try {
        locator = installationDiscoveryProvider.confirm(candidateId);
      } catch (error) {
        return registrationRefusal(error);
      }
      try {
        return await registerInstallationLocator(locator);
      } catch (error) {
        return registrationRefusal(error);
      }
    });
  const retryInstallationDiscovery = (admission: ComposedReferenceGameBrowserLifecycleActivationAdmission) =>
    consumeBrowserAdmission(admission, "discovery_retry", async (): Promise<StardewInstallationDiscoveryView> => {
      if (isClosing() || installationDiscoveryProvider === undefined)
        throw new Error("stardew_installation_discovery_unavailable");
      installationDiscoveryProvider.reset();
      return installationDiscoveryProvider.discover();
    });
  /**
   * Abandons the search, and only the search.
   *
   * It does not reset the session, because the offers the Host already issued are not the search: they
   * are folders this Host really found on this machine, and a surface is entitled to hold the last scan's
   * answer across a tab switch (`GameSurface` keeps it so a return does not buy another walk of the disk).
   * Resetting them made that stored answer a list of dead tokens - the player remounted into their own
   * candidates, pressed 确认, and the Host refused the folder it had just found, naming no cause. The
   * five-minute window and `retryInstallationDiscovery`'s own reset are what bound an offer's life.
   */
  const cancelInstallationSelection = (admission: ComposedReferenceGameBrowserLifecycleActivationAdmission) =>
    consumeBrowserAdmission(admission, "discovery_cancel", async () => {
      if (isClosing()) return { status: "unavailable" as const };
      return { status: "cancelled" as const };
    });
  const openInstallationPicker = (admission: ComposedReferenceGameBrowserLifecycleActivationAdmission) =>
    consumeBrowserAdmission(admission, "discovery_picker", async () => {
      if (isClosing()) return { status: "unavailable" as const };
      try {
        return await selectAndRegisterPlayerHostInstallation();
      } catch (error) {
        return registrationRefusal(error);
      }
    });

  const playerSettingsStore = new StardewPlayerSettingsStore(runtimeRoot);

  /**
   * Bring `Mods/GameBuddy` in the folder the player just made loadable to the shipped package.
   *
   * Never throws: every cause this can hit is already a named deployment failure, and the
   * caller's job is to report which one. The one case that is not the deployment's is a
   * generation whose Mod package cannot be read at all, which is named as unavailable rather
   * than silently reported as success.
   */
  const deployCompanionModInto = async (locator: string): Promise<StardewCompanionModOutcome> => {
    if (companionModDeploy !== undefined) return await companionModDeploy(locator);
    try {
      if (hostArtifactRoot === undefined) return "companion-mod-unavailable";
      const packageRoot = hostArtifactRoot;
      const mod = await readStardewCompanionModPackage(packageRoot);
      const deployed = await deployStardewCompanionMod({
        installRoot: locator,
        package: mod,
        // The player clicked "install" on a folder this launcher just brought up to date; a
        // stale copy of our own Mod from an older generation is exactly what must be replaced.
        allowReplaceDifferentVersion: true,
      });
      return platform.companionMod.outcomeFor(deployed);
    } catch {
      return "companion-mod-unavailable";
    }
  };

  /**
   * The player-owned settings as the route publishes them.
   *
   * The catalogue comes from the Host's derived family list rather than from the
   * Mod's live catalog, because the live catalog is absent whenever no world is
   * running - which is exactly when a player edits settings. The `denied` flag is
   * therefore the player's stored answer against the catalog the Mod always
   * declares, and it is the same list the projection writes back out.
   */
  const projectPlayerSettings = (settings: StardewPlayerSettings): StardewPlayerSettingsV1 => {
    const denied = new Set(settings.deniedActionFamilies);
    return {
      apiVersion: 1,
      revision: settings.revision,
      families: STARDEW_ACTION_FAMILIES.map((familyId) => ({
        familyId,
        denied: denied.has(familyId),
      })),
      advanceDayMinimumOnlineFarmers: settings.advanceDayMinimumOnlineFarmers,
      windowMode: settings.windowMode,
      ...(settings.deniedActions === undefined ? {} : { deniedActions: [...settings.deniedActions] }),
      appliesToRunningGame: {
        actionPolicy: "within_seconds",
        advanceDayMinimumOnlineFarmers: "next_world_load",
        windowMode: "next_world_load",
        deniedActions: "within_seconds",
      },
    };
  };

  const readPlayerSettings = (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
  ): Promise<StardewPlayerSettingsV1> =>
    consumeBrowserAdmission(admission, "settings_read", async () =>
      projectPlayerSettings(await playerSettingsStore.read()),
    );

  /**
   * One settings save: the durable CAS first, then the two projections of the new
   * answer.
   *
   * The CAS is the linearization point. The record is written and read back before
   * anything else is touched, so a refused revision leaves both projections and the
   * Mod's config exactly as they were. After it commits, the live attempt's config
   * is merged on a best-effort basis (`written: false` when no AI-client profile
   * exists yet, or the attempt was settled) - the next bootstrap projects the record
   * again, so a skipped live write loses nothing.
   */
  const updatePlayerSettings = async (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: StardewPlayerSettingsCommandV1,
  ): Promise<StardewPlayerSettingsV1> =>
    await consumeBrowserAdmission(admission, "settings_update", async () => {
      const update: StardewPlayerSettingsUpdate = {
        deniedActionFamilies: [...command.deniedActionFamilies],
        advanceDayMinimumOnlineFarmers: command.advanceDayMinimumOnlineFarmers,
        ...(command.windowMode === undefined ? {} : { windowMode: command.windowMode }),
        ...(command.deniedActions === undefined ? {} : { deniedActions: [...command.deniedActions] }),
      };
      const saved = await playerSettingsStore.update(command.expectedRevision, update);
      const policy: StardewModActionPolicyProjection = projectStardewModActionPolicy(saved);
      const owner = exactOwner;
      if (owner !== undefined) {
        await internal.projectPlayerActionPolicyIntoOwnedAttempt(owner, policy);
      }
      // The live half, and the only path a change takes to a world that is ALREADY running: one frame carrying the same
      // two denial keys the document just received. `false` means no world is attached (or the pipe closed between the
      // CAS above and this line), which is not a failure - the config write above is what the next world load reads.
      // Best effort for the same reason the write is: the durable record already committed, so throwing here would
      // report a failure the player would retry into a stale-revision conflict.
      farmhandGameRuntimeFacade?.pushActionPolicy(projectStardewModActionPolicyFrame(policy));
      return projectPlayerSettings(saved);
    });

  const activationOwner: StardewProductionLifecycleActivationOwner = Object.freeze({
    bindBrowserAdmissionIssuer,
    activate,
    setupPlayerHost,
    launchPlayerHost,
    readPrivateActivationSnapshot: snapshot,
    readCabinChoices,
    confirmCabinChoice,
    readCabinOccupancy,
    resume,
    createGameSession,
    cancelResume,
    reopenActionAuthority,
    stopGame,
    disconnectGame,
    endgameGame,
    readInstallationDiscovery,
    confirmInstallation,
    retryInstallationDiscovery,
    cancelInstallationSelection,
    openInstallationPicker,
    readPlayerSettings,
    updatePlayerSettings,
  });

  /**
   * Composition-only one-shot operational Game admission (Design 100). It is
   * the production operational-gate consumer of the same lifecycle core the
   * browser path uses; it never manufactures a browser admission and never
   * returns an installation, bridge, process, session, or capability fact.
   *
   * Sequence: verify the exact deployment-manifest identity → consume the
   * Design 101 registration owner → fresh-admit the private locator → reserve/
   * stage the Player Host through the same broker/owner core → Player Host
   * launch + attestation → auto-select the single registered Farmhand cabin →
   * AI-client launch → Design 99 materializer → durable runEnter. Committed
   * ingress stays armed (not activated) until the lease owner asks, exactly
   * like the browser surface only after its own ingress composition arms.
   */
  let headlessActivationInFlight = false;
  const headlessOperationalGame: HeadlessOperationalGame = Object.freeze({
    activateHeadlessOperationalGame: async (
      candidate: HostDeploymentManifest,
    ): Promise<HeadlessOperationalGameLease> => {
      if (isClosing()) throw new Error("stardew_lifecycle_closing");
      if (
        headlessActivationInFlight ||
        acceptedAdmission !== undefined ||
        activationPromise !== undefined ||
        exactOwner !== undefined
      )
        throw new Error("stardew_lifecycle_activation_conflict");
      if (
        candidate.schemaVersion !== manifest.schemaVersion ||
        candidate.runtimeRoot !== manifest.runtimeRoot ||
        candidate.bootstrapOperationId !== manifest.bootstrapOperationId ||
        candidate.authorityGeneration !== manifest.authorityGeneration ||
        candidate.principal.playerId !== manifest.principal.playerId ||
        candidate.principal.companionId !== manifest.principal.companionId ||
        candidate.principal.continuityId !== manifest.principal.continuityId
      )
        throw new Error("stardew_headless_manifest_identity_mismatch");
      // The operational runner may not drive a second lifecycle while this
      // one-shot admission is in flight; the returned lease is the only handle.
      headlessActivationInFlight = true;
      try {
        const registered = await readStardewInstallationRegistration(runtimeRoot);
        if (registered === null || registered.state !== "ready" || registered.locator === null)
          throw new Error("stardew_registered_installation_unavailable");
        transition("reserving");
        const headlessSessionId = `headless-${randomUUID()}`;
        // The one-shot operational topology's own session deadline: the join this attach may spend is
        // bounded by it, never by an advertisement's lease (see the cabin press's note on the same number).
        const headlessSessionExpiryMs = Date.now() + 10 * 60_000;
        const claim = composition.broker
          .confirm({
            playerId,
            companionId,
            browserSessionId: headlessSessionId,
            expiresAtMs: headlessSessionExpiryMs,
          })
          .consume(headlessSessionId);
        const owner = await internal.reserveOwnedPlayerHostBootstrapForActivation(runtimeRoot, claim);
        playerHostInstanceGeneration = await readBoundInstanceGeneration();
        exactOwner = owner;
        if (isClosing()) {
          await internal.quarantineOwnedPlayerHostOwner(owner);
          ownerQuarantined = true;
          throw new Error("stardew_lifecycle_closing");
        }
        transition("staging");
        await internal.stageOwnedPlayerHostProfile(owner);
        if (isClosing()) {
          await internal.quarantineOwnedPlayerHostOwner(owner);
          ownerQuarantined = true;
          internal.terminalizeOwnedPlayerHostOwner(owner);
          throw new Error("stardew_lifecycle_closing");
        }
        transition("staged");
        if (isClosing()) throw new Error("stardew_lifecycle_closing");
        // Player Host launch + attestation through the same lifecycle core. The
        // one-shot headless launch never awaits a browser command; the launch
        // gate and the exact-owner attestation correlation run exactly once.
        if (launchPromise !== undefined) throw new Error("stardew_player_host_launch_in_progress");
        launchPromise = runPlayerHostLaunch();
        await launchPromise;
        if (isClosing()) throw new Error("stardew_lifecycle_closing");
        // Auto-select the first registered Farmhand cabin (this one-shot
        // operational topology owns exactly one AI Farmhand attachment).
        const ownerForHandoff = cabinListingPlayerHost();
        const choices = await handoffCoordinator.list(ownerForHandoff);
        const choice = choices[0];
        if (choice === undefined) throw new Error("stardew_headless_cabin_unavailable");
        // The advertisement's lease bounds the choice this one-shot run auto-selected, not the attach it
        // triggers: the connect is the join, and its budget is the session's (as on every other path).
        const joinDeadline = joinDeadlineMs(headlessSessionExpiryMs);
        const admission = await handoffCoordinator.confirmAndAdmit(choice.selection, { confirmed: true });
        await internal.materializeAiClientProfileAfterManifestAdmission(ownerForHandoff, admission);
        aiClientProfileMaterialized = true;
        if (isClosing()) throw new Error("stardew_lifecycle_closing");
        const aiResult = await withFreshRegisteredInstallation((candidateInstallation) =>
          aiClientLaunch(ownerForHandoff, candidateInstallation),
        );
        if (aiResult.status.kind !== "awaiting_ai_client_attestation")
          throw new Error("stardew_ai_client_launch_terminal_projection_invalid");
        if (containedRuntimeTeardown !== undefined) aiClientLaunchThroughRuntime = true;
        while (farmhandGameRuntimeFacade === undefined) {
          if (isClosing()) throw new Error("stardew_lifecycle_closing");
          try {
            farmhandGameRuntimeFacade = await internal.consumeOwnedFarmhandBridgeConnection(
              ownerForHandoff,
              (connection) =>
                materializeFarmhandGameSession(
                  connection,
                  stardewFarmhandBridgeConnectDeadlineMs(joinDeadline, Date.now()),
                ),
            );
          } catch (error) {
            if (!isTransientFarmhandBridgeConnectError(error)) throw error;
            await waitForFarmhandBridgeRetry(joinDeadline);
          }
        }
        const enteredLease = await farmhandGameRuntimeFacade.runEnter();
        farmhandGameRuntimeLease = enteredLease;
        if (isClosing()) {
          await farmhandGameRuntimeFacade.close();
          farmhandGameRuntimeFacade = undefined;
          farmhandGameRuntimeLease = undefined;
          farmhandGameRuntimeFacadeClosed = true;
          throw new Error("stardew_lifecycle_closing");
        }
        // The operational surface has no Voice attachment. Bind the tracked
        // production absent-Voice STOP adapter and persist the durable
        // attachment facts; committed ingress activation is deferred to the
        // lease owner (the task-ingress composition arms before committing).
        enteredLease.host.attachVoiceStopper(async () => undefined);
        attachmentGeneration = 1;
        // The headless operational lease attaches nothing through a cabin confirmation, so it carries no cabin.
        attachmentCabin = null;
        attachmentConnectionStatus = "connected_idle";
        actionAuthorityStatus = "active";
        publishGameFact("attachment");
        let ingressActivated = false;
        let leaseClosed = false;
        const leaseUnavailable = (): never => {
          throw new Error("stardew_headless_lease_unavailable");
        };
        const requireLive = (): ConnectedSemanticGameLease => {
          if (leaseClosed || isClosing() || farmhandGameRuntimeLease !== enteredLease) leaseUnavailable();
          return enteredLease;
        };
        return Object.freeze({
          piSessionId: enteredLease.piSessionId,
          gameSessionId: enteredLease.gameSessionId,
          activateCommittedIngress: (): void => {
            const live = requireLive();
            if (ingressActivated) throw new Error("stardew_headless_ingress_already_activated");
            live.activateCommittedIngress();
            ingressActivated = true;
          },
          dispatchPromptDefinedTask: async (task: string): Promise<void> => {
            const live = requireLive();
            if (!ingressActivated) throw new Error("stardew_headless_ingress_not_activated");
            await live.dispatchPromptDefinedTask(task);
          },
          cancelPromptDefinedTask: (): void => {
            const live = requireLive();
            live.cancelPromptDefinedTask();
          },
          nextOperationalGateEvidence:
            enteredLease.nextOperationalGateEvidence === undefined
              ? undefined
              : () => {
                  const live = requireLive();
                  return live.nextOperationalGateEvidence!();
                },
          close: async (): Promise<void> => {
            if (leaseClosed) return;
            leaseClosed = true;
            await teardownAttachment();
          },
        }) as HeadlessOperationalGameLease;
      } catch (error) {
        if (isClosing()) throw new Error("stardew_lifecycle_closing", { cause: error });
        if (exactOwner !== undefined && !ownerQuarantined) {
          try {
            await internal.quarantineOwnedPlayerHostOwner(exactOwner);
            ownerQuarantined = true;
          } catch {
            // close() retains and retries the exact-owner quarantine.
          }
        }
        throw error;
      } finally {
        headlessActivationInFlight = false;
      }
    },
  });

  const closeAttempt = async (): Promise<void> => {
    if (lifecycleState !== "closed") transition("closing");
    // Both in-flight attempts are asked to STOP at their next safe point before
    // they are joined, and the join stays for the one await no epoch can
    // interrupt (a bridge connect already in flight: abandoning it is exactly
    // the race this join exists to prevent, because the attempt can still
    // assign `farmhandGameRuntimeFacade` after the teardown below).
    //
    // The create's epoch is its own; the resume's is the one its
    // `game.resume.cancel` seam already sets, used here for the same purpose -
    // an exit is not going to read a reconnect's result either. The two epochs
    // say "stop" through the door each attempt already has, which is what reaches
    // the waits a phase boundary cannot: the create's manifest poll (the wait that
    // owns the join budget, and the only one in that path with no `isClosing`
    // inside it), and the resume's retry wait plus its activation rollback. Both
    // were reachable before only at the NEXT phase boundary, which is the join.
    //
    // Joining is what makes close drive the create path's own durable failure
    // closure: an interrupted create settles its rows (no registered binding with
    // resumable metadata may survive a close) before this close starts tearing
    // anything down -- and before this close can RESOLVE, including on the
    // terminal endgame branch below. An endgame does not end the admissibility of
    // a create: its body changes neither `lifecycleState` nor `exactOwner`, so the
    // admission guards still pass afterwards and a create really can be
    // outstanding on the endgame path.
    if (createPromise !== undefined) createCancelRequested = true;
    if (resumePromise !== undefined) resumeCancelRequested = true;
    const create = createPromise;
    if (create !== undefined) await create.catch(() => undefined);
    // An attempt settle already in flight is driven by the same runtime this close is
    // about to touch, so it is joined rather than raced. It cannot start after this
    // point (`settleEndedAttempt` refuses once closing), and a settle that refused left
    // the attempt intact for the teardown below.
    const settling = attemptSettlePromise;
    if (settling !== undefined) await settling.catch(() => undefined);
    // An explicit endgame is terminal: it already drained both role Jobs,
    // released the platform session and drove the durable owner record to
    // `contained`. The ordinary close that follows is pure bookkeeping and must
    // not re-drive the runtime, re-quarantine the terminal owner, or re-stop an
    // owner the endgame already stopped.
    if (endgameSettled) {
      // This branch deliberately skips the teardown below, but it still owns
      // whatever a create built AFTER the endgame tore the attachment down
      // (:1320) -- for example a fresh facade/lease minted at :1449/:1485.
      // Disposing of it here is safe precisely because of the create join
      // above: the attempt has fully settled, so nothing can still be attaching
      // or re-assigning `farmhandGameRuntimeFacade`, and the shared teardown
      // reads the coordinator's own facade/lease/generation (:1179-1183) and
      // closes exactly the leftover. Without both halves, close could resolve
      // while that facade stayed open forever.
      try {
        if (
          farmhandGameRuntimeFacade !== undefined &&
          farmhandGameRuntimeLease !== undefined &&
          attachmentGeneration !== 0
        )
          await teardownAttachment();
        else await closePartialAttachment();
      } catch {
        throw new StardewProductionLifecycleCloseError();
      }
      attachmentGeneration = 0;
      attachmentConnectionStatus = "none";
      actionAuthorityStatus = "unavailable";
      resumedGameSessionId = undefined;
      publishGameFact("attachment");
      publishGameFact("selectedWorld");
      gameResumes.clear();
      gameResumeCancels.clear();
      gameReopens.clear();
      gameSetups.clear();
      gameStops.clear();
      gameDisconnects.clear();
      gameEndgames.clear();
      gameCreates.clear();
      transition("closed");
      return;
    }
    if (attachmentGeneration !== 0) {
      attachmentConnectionStatus = "stopping";
      publishGameFact("attachment");
    }
    const activation = activationPromise;
    if (activation !== undefined) await activation.catch(() => undefined);
    const setup = setupPromise;
    if (setup !== undefined) await setup.catch(() => undefined);
    const launch = launchPromise;
    if (launch !== undefined) await launch.catch(() => undefined);
    const resume = resumePromise;
    if (resume !== undefined) await resume.catch(() => undefined);
    const confirmationKey = cabinConfirmationKey;
    if (confirmationKey !== undefined) {
      await cabinConfirmations.get(confirmationKey)?.promise.catch(() => undefined);
    }
    // Join any in-flight explicit endgame before touching the contained runtime.
    // The endgame is the only route to a terminal attempt, and it drives
    // contain/settle on the same runtime this close is about to close. Without this
    // join both orders are reachable: a close that lands between the endgame's
    // contains would mark the runtime closed, so the endgame's next contain/settle
    // rejects AFTER the Player Job was already terminated -- leaving the Player
    // dead, the durable owner record nonterminal and the registration pointer still
    // bound, with no path back to terminality. Joined exactly like the stop join
    // above.
    const endingsToJoin = [...gameEndgames.values()].map((endgame) => endgame.promise.catch(() => undefined));
    if (endingsToJoin.length > 0) await Promise.all(endingsToJoin);
    let incomplete = false;
    if (!farmhandGameRuntimeFacadeClosed) {
      try {
        if (
          farmhandGameRuntimeFacade !== undefined &&
          farmhandGameRuntimeLease !== undefined &&
          attachmentGeneration !== 0
        )
          await teardownAttachment();
        else {
          await farmhandGameRuntimeFacade?.close();
          farmhandGameRuntimeFacadeClosed = true;
          farmhandGameRuntimeFacade = undefined;
          farmhandGameRuntimeLease = undefined;
        }
      } catch {
        incomplete = true;
      }
    }
    const mayStopOwnedProcesses = farmhandGameRuntimeFacadeClosed;
    if (exactOwner !== undefined && !ownerQuarantined) {
      try {
        await internal.quarantineOwnedPlayerHostOwner(exactOwner);
        ownerQuarantined = true;
      } catch {
        incomplete = true;
      }
    }
    if (!brokerClosed) {
      try {
        composition.broker.close();
        brokerClosed = true;
      } catch {
        incomplete = true;
      }
    }
    if (mayStopOwnedProcesses) {
      if (!aiStopped) {
        try {
          aiStopped = successfulAiStop(composition.aiClientProcessOwner.stopOwnedAiClient());
        } catch {
          /* retry */
        }
        if (!aiStopped) incomplete = true;
      }
    }
    // Ordinary close stops AI authority only. The Player Host keeps running:
    // its Job is non-kill-on-close and this path must not call `contain_role` for
    // it. ADR-0007's superseding clarification is explicit — "default GameBuddy
    // close, AI crash and controller EOF stop AI and do not end Player/world ...
    // Guardian may hold OS containment authority but must not turn last-handle
    // close into an implicit endgame" — and the survival task removes "default
    // close/crash player kill" outright. So this drains the AI role, then closes
    // the platform session (which releases the Guardian's ownership without
    // terminating the Player), and never contains the Player.
    if (containedRuntimeTeardown !== undefined && exactOwner !== undefined) {
      try {
        if (aiClientLaunchThroughRuntime && !runtimeContained.aiClient) {
          await containedRuntimeTeardown.containAiClient(exactOwner);
          runtimeContained.aiClient = true;
        }
        if ((playerHostLaunchThroughRuntime || aiClientLaunchThroughRuntime) && !runtimeClosed) {
          await containedRuntimeTeardown.close(exactOwner);
          runtimeClosed = true;
        }
      } catch {
        incomplete = true;
      }
    }
    if (incomplete) throw new StardewProductionLifecycleCloseError();
    attachmentGeneration = 0;
    attachmentConnectionStatus = "none";
    actionAuthorityStatus = "unavailable";
    resumedGameSessionId = undefined;
    publishGameFact("attachment");
    publishGameFact("selectedWorld");
    gameResumes.clear();
    gameResumeCancels.clear();
    gameReopens.clear();
    gameSetups.clear();
    gameStops.clear();
    gameDisconnects.clear();
    gameCreates.clear();
    // Endgame results are cleared here too: a rejected endgame promise would
    // otherwise be retained for the coordinator's lifetime and a later same-key
    // retry would replay that stale rejection. The endgame already ended the
    // attempt, so nothing here can still need the idempotency record.
    gameEndgames.clear();
    transition("closed");
  };

  const close = (): Promise<void> => {
    if (lifecycleState === "closed") return closePromise ?? Promise.resolve();
    if (closePromise !== undefined) return closePromise;
    // Reject bind/activate synchronously before any drain starts.
    transition("closing");
    const attempt = closeAttempt();
    closePromise = attempt;
    void attempt.catch(() => {
      if (lifecycleState !== "closed") closePromise = undefined;
    });
    return attempt;
  };

  return Object.freeze({
    lifecycleReader,
    attachmentReader,
    launchReadinessReader,
    installationReader,
    actionAuthorityReader,
    capabilityReader,
    worldBindingReader: createStardewGameSurfaceWorldBindingReader(worldBindingResolver, () => resumedGameSessionId),
    subscribeGameFacts(listener) {
      if (typeof listener !== "function") throw new TypeError("stardew_game_fact_listener_invalid");
      gameFactListeners.add(listener);
      return () => {
        gameFactListeners.delete(listener);
      };
    },
    activationOwner,
    headlessOperationalGame,
    reconcileHeldBootstrapRegistration: () =>
      internal.reconcileHeldBootstrapRegistration(runtimeRoot, platform.guardian.probeNamedObjects),
    close,
  });
}

/**
 * Residual internal test join. It is imported only by the source-named
 * `*.test-support-internal.ts` adapter; production composition never accepts
 * caller dependencies. The adapter remains temporary until the wider Host
 * test-support registry is consolidated.
 */
export function createStardewProductionLifecycleCoordinatorFromTestingComposition(
  manifest: HostDeploymentManifest,
  internal: BootstrapComposition,
  platform: StardewLifecyclePlatform,
  materializeFarmhandGameSession: MaterializeFarmhandGameSession,
  folderPicker: StardewFolderPickerCapability,
  worldBindingResolver: StardewWorldBindingResolver,
  playerHostLaunch: StardewLifecyclePlayerHostLaunch = (owner, installation) =>
    internal.launchStagedPlayerHost(owner, installation),
  aiClientLaunch: StardewLifecycleAiClientLaunch = (owner, installation) =>
    internal.launchMaterializedAiClient(owner, installation),
  gameSessionCreationAuthority?: StardewGameSessionCreationAuthority,
  createWorldBindingSeam?: StardewWorldCreationSeamFactory,
  containedRuntimeTeardown?: StardewContainedRuntimeTeardown,
  readPlayerHostRoleExit?: StardewPlayerHostRoleExitReader["readPlayerHostRoleExit"],
  hostArtifactRoot?: string,
  /** Test-only companion-Mod deployment seam; production composition never supplies it. */
  companionModDeploy?: (installRoot: string) => Promise<StardewCompanionModOutcome>,
): StardewProductionLifecycleCoordinator {
  return createCoordinator(
    manifest,
    internal,
    platform,
    materializeFarmhandGameSession,
    folderPicker,
    worldBindingResolver,
    // The dedicated testing adapter keeps the direct-spawn Stage C/D consumers
    // as the deterministic behavioral reference; production composition roots
    // select the contained runtime launch strategy instead.
    playerHostLaunch,
    aiClientLaunch,
    gameSessionCreationAuthority,
    createWorldBindingSeam,
    containedRuntimeTeardown,
    readPlayerHostRoleExit,
    hostArtifactRoot,
    companionModDeploy,
  );
}

/**
 * One bounded operator line for a boot reconcile: the counts, then one
 * `correlation:outcome[:finalisation]` triple per record the pass examined.
 *
 * The finalisation is printed only when the pass wrote a terminal, and it names
 * that terminal: a reader must never have to infer which one freed the player, nor
 * which reason pushed an attempt into quarantine.
 *
 * A pass that examined nothing prints `examined 0` and an empty list, because a
 * counted zero must not read like a pass that found nothing wrong.
 */
export function formatStardewBootstrapRegistrationReconcile(
  report: StardewBootstrapRegistrationReconcileReport,
): string {
  const records = report.records
    .map((record) =>
      record.finalisation === null
        ? `${record.bootstrapCorrelation}:${record.outcome}`
        : `${record.bootstrapCorrelation}:${record.outcome}:${record.finalisation}`,
    )
    .join(",");
  return `GameBuddy Stardew bootstrap registration reconcile: examined ${report.examined}, released ${report.released}, finalised ${report.finalised}${records.length === 0 ? "" : ` [${records}]`}`;
}

/** Constructs the coordinator exclusively from the closed first-party composition. */
/**
 * Sends the card's validated hooks to the running world, or nothing at all when the card has none.
 *
 * <p>
 * THE VALIDATION IS THE SAME JUDGEMENT THE CARD GOT AT LOAD, run against the Host's own adapters: a rule naming a
 * destructive action is refused here, by name, and never reaches the world. A refused table sends the EMPTY table
 * rather than the partial one, because a card whose hooks are wrong should not half-run: the Mod applies what it is
 * given, and half a personality is worse than none of it. Absent hooks and an unreadable profile both send the empty
 * table, which is the state a world with no card hooks is supposed to be in.
 * </p>
 */
async function pushCardBehaviourHooks(
  facade: StardewFarmhandGameSessionFacade,
  identityProfilePath: string,
): Promise<void> {
  let hooks: readonly Readonly<{ point: string; actionId: string; edge: "enter" | "leave"; debounceMs: number }>[] = [];
  try {
    const profile = await readIdentityProfile(identityProfilePath);
    const verdict = validateBehaviourHooks(profile.behaviourHooks, {
      cancelSafeActionIds: cancelSafeHookActionIdsFromAdapters(STARDEW_ACTION_ADAPTERS),
    });
    // THE PLAYER'S OWN SWITCHES APPLY HERE, at the one place the table leaves the Host: the profile still carries every
    // rule the card wrote (so the export writes them all back), and what reaches the world is the effective set. A stale
    // id - what a re-imported card leaves behind - disables nothing, which is why it is reported rather than trusted.
    if (verdict.ok) hooks = effectiveBehaviourHooks(verdict.hooks, profile.disabledBehaviourHooks ?? []).hooks;
  } catch {
    // No profile yet, or one this build cannot parse: no hooks, which is what a card without them means.
  }
  facade.pushBehaviourHooks({ hooks: hooks.map((hook) => ({ ...hook })) });
}

export function createStardewProductionLifecycleCoordinator(
  manifest: HostDeploymentManifest,
  folderPicker: WindowsStardewFolderPickerCapability,
  game: SemanticGameProductionAuthority,
  runtimeLaunchPlayerHost?: StardewPlayerHostRuntimeLaunchCollaborator,
): StardewProductionLifecycleCoordinator {
  const hostArtifactRoot = resolve(dirname(fileURLToPath(import.meta.url)));
  const materializer = createStardewOwnedFarmhandGameSessionMaterializer(manifest, game);
  // Her name in the world is her name on every other surface: the identity profile this root provisioned is that single
  // authority, and this is the first place that can locate it. The reader is built here and passed down, so the staging layer
  // stays free of path knowledge and a fixture that has no profile simply omits it.
  const identityProfilePath = resolveRuntimePaths(manifest.principal, manifest.runtimeRoot).identityProfilePath;

  const internal = createStardewPrivateBootstrapComposition({
    readCompanionDisplayName: async () => {
      try {
        return (await readIdentityProfile(identityProfilePath)).identity.name;
      } catch {
        // No profile yet, or one this build cannot parse: the Mod's own default name applies rather than failing a launch. The
        // surface says the name is fixed at first entry, so a fallback here is visible rather than silent.
        return undefined;
      }
    },
  });
  // Production has no raw-spawn fallback and no second launch authority:
  // without the runtime collaborator both role launches fail closed, and the
  // direct-spawn Stage C/D consumers exist only in the test-support reference.
  const playerHostLaunch: StardewLifecyclePlayerHostLaunch =
    runtimeLaunchPlayerHost === undefined
      ? async () => {
          throw new Error("stardew_player_host_launch_runtime_unavailable");
        }
      : (owner, installation) =>
          internal.launchStagedPlayerHostContained(owner, installation, (launch) =>
            containedPlayerHostLaunchDecision(runtimeLaunchPlayerHost, owner, launch),
          );
  const aiClientLaunch: StardewLifecycleAiClientLaunch =
    runtimeLaunchPlayerHost === undefined
      ? async () => {
          throw new Error("stardew_ai_client_launch_runtime_unavailable");
        }
      : (owner, installation) =>
          internal.launchMaterializedAiClientContained(owner, installation, (launch) =>
            containedAiClientLaunchDecision(runtimeLaunchPlayerHost, owner, launch),
          );
  const containedRuntimeTeardown =
    runtimeLaunchPlayerHost === undefined
      ? undefined
      : containedRuntimeTeardownFromCollaborator(runtimeLaunchPlayerHost);
  // The same collaborator that owns the containment session owns the one report about the
  // process it launched, so the exit reader is taken from it here and nowhere else: a
  // second source could disagree with the Guardian that watched the process end.
  const readPlayerHostRoleExit =
    runtimeLaunchPlayerHost === undefined
      ? undefined
      : () => runtimeLaunchPlayerHost.readPlayerHostRoleExit?.() ?? null;
  /**
   * Loop 4 path B' world-creation seam, built per create from the one
   * production authority (owner ruling 2026-10-04):
   *
   * - the owner-bound attachment flow carries the staged private session
   *   directory and session token, so the joint manifest is read (and its
   *   signature verified) against the exact owner this lifecycle launched;
   * - the join request identity comes from the admission the coordinator just
   *   minted, so only the manifest issued for THIS create's own request can
   *   become its bindingRef;
   * - the seam itself returns only the observed physical save-slot basename
   *   from that manifest and fails closed with bounded codes otherwise. It
   *   never reads worldRequest, never names a slot, and never writes a save.
   */
  const createWorldBindingSeam: StardewWorldCreationSeamFactory = ({ owner, joinRequestId, deadlineMs, isCancelled }) =>
    createStardewWorldCreationBindingSeam({
      manifestSource: createStardewIssuedJoinManifestSource({
        attachmentFlow: internal.createOwnedPlayerHostAttachmentFlow(owner),
        requestId: joinRequestId,
      }),
      deadlineMs,
      isCancelled,
    });
  /**
   * The physical platform this lifecycle runs on, bound once here: the desktop/native installation sources, the
   * Guardian's object probe and the companion-Mod deployment outcome are what `games/stardew` may not import.
   */
  const stardewLifecyclePlatform: StardewLifecyclePlatform = Object.freeze({
    installation: Object.freeze({
      createReparseInspector: () => createPublishedWindowsReparseInspector(hostArtifactRoot),
      selectFolder: selectStardewFolder,
      // Steam, GOG and the Microsoft Store are all mounted: a GOG or Game Pass player whose game no
      // Steam library holds would otherwise be told nothing was found on a machine where it is
      // installed. Whichever source produced a candidate, confirming it runs the same
      // `registerInstallationLocator` admission - the source only proposes.
      discovery: createStardewInstallationDiscoveryProvider({
        source: createWindowsSteamInstallationSource(),
        gog: createWindowsGogDiscoveryProposal(),
        microsoftStore: createWindowsMicrosoftStoreDiscoveryProposal(),
        // Every candidate says whether its folder already holds a mod loader. The player installs the loader
        // themselves, and a machine can hold several installations, so which folder is ready is the fact their
        // choice depends on - the probe that answers it is this one, and it runs before the row is offered.
        probe: probeStardewGameRoot,
      }),
    }),
    guardian: Object.freeze({ probeNamedObjects: probeWindowsStardewGuardianObjects }),
    companionMod: Object.freeze({ outcomeFor: companionModOutcomeFor }),
  });
  return createCoordinator(
    manifest,
    internal,
    stardewLifecyclePlatform,
    materializer.materialize,
    folderPicker,
    createStardewWorldBindingResolverFromGameAuthority(game),
    playerHostLaunch,
    aiClientLaunch,
    // Create consumes the injected Slice-0 store facade slice, and the
    // owner-bound seam below is the only world-creation authority: no caller,
    // provider, mock or second integration can inject one.
    game,
    createWorldBindingSeam,
    containedRuntimeTeardown,
    readPlayerHostRoleExit,
    // Where this build's own artifacts are read from: the companion Mod this product deploys, and the
    // generation the Host runs out of.
    hostArtifactRoot,
  );
}

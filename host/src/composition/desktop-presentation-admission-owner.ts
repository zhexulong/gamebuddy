import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { companionReflectionRuntimeCwd, curateCompanionMemories } from "./companion-session-reflection.js";

import { identityProfileMetadata, readIdentityProfile } from "../identity-profile.js";
import {
  projectCompanionVoice,
  renderCompanionVoiceText,
  updateMountedCompanionVoice,
} from "../tavern/companion-voice-service.js";
import {
  type CompanionExamplesProjection,
  renderCompanionExamples,
  updateMountedCompanionExamples,
} from "../tavern/companion-examples-service.js";
import type { CompanionProfileBindingRefresh } from "../tavern/mounted-identity-profile-write.js";
import { projectRenderedCompanionWorldBook, updateCompanionWorldBook } from "../tavern/companion-world-book-service.js";
import { projectCompanionHabits, updateMountedCompanionHabits } from "../tavern/companion-habits-service.js";
import { createCompanionProfileService } from "../tavern/companion-profile-service.js";
import { createCompanionCardExportService } from "../tavern/companion-card-export-service.js";
import { exportProfileBackup } from "../profile-backup/profile-backup-export.js";
import { stageProfileBackupRestore } from "../profile-backup/profile-backup-restore.js";
import { createCompanionAvatarService, type CompanionAvatarService } from "../tavern/companion-avatar/index.js";
import { createCompanionAvatarRequestHandler } from "../tavern/companion-avatar/face.js";
import { createCompanionDeletionService } from "../tavern/companion-deletion-service.js";
import {
  createCompanionActivationService,
  type CompanionActivationService,
} from "../tavern/companion-activation-service.js";
import { resolveRuntimePaths } from "../runtime-identity.js";
import { identityKey } from "../runtime.js";

import { mergeMountedCompanionList } from "./companion-library-list.js";
import { type ChatLaneFence, createChatLaneFence } from "./chat-lane-fence.js";

import { composeReferenceGameBrowserProfile } from "../composed-browser-contract/index.js";
import type { MountedChatRuntimeLease } from "../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import {
  isCurrentMountedChatRuntimeLease,
  settleMountedAuthoredContext,
} from "../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import type { HostDeploymentManifest } from "../deployment-manifest.js";
import type { GameSettingsCapabilityV1 } from "../game-browser-contract/index.js";
import type { GamePresentationProjection } from "../integration-catalog.js";
import { ModelProfileStore } from "../settings/model-profile-store.js";
import { createVoiceProviderService, type VoiceProviderService } from "../settings/voice-provider-store.js";
import {
  PlayerPreferenceStore,
  playerPreferencePath,
  resolveCompanionLocale,
} from "../settings/player-preference-store.js";
import {
  type ComposedTavernProfile,
  type SubmitMessageCommandV1,
  type TavernVoiceInputDeviceV1,
  TAVERN_NAVIGATION_ITEM_IDS_V1,
  TavernBrowserValidatorsV1,
  composeReferenceTavernProfile,
  composeTavernProfile,
} from "../tavern/browser-contract/index.js";
import {
  type ChatCreateResultV1,
  type ChatSelectResultV1,
  type CreateChatCommandV1,
  type SelectChatCommandV1,
  TAVERN_BROWSER_API_VERSION,
  type TavernConnectionModelCommandV1,
  type UpdateCompanionWorldBookCommandV1,
  chatListPreviewText,
} from "../tavern/browser-contract/index.js";
import { TavernArtifactStore } from "../tavern/artifact-store.js";
import { type MacroTable, macroTable } from "../tavern/macro-engine.js";
import type { ChatEventStream } from "../tavern/chat-event-stream.js";
import {
  type ChatCatalogRead,
  createChatManagementService,
} from "../tavern/chat-management/chat-management-service.js";
import { createChatForkService } from "../tavern/chat-fork-service.js";
import { createChatImportService } from "../tavern/chat-import.js";
import type { ChatManagementService } from "../tavern/chat-management/chat-management-service.js";
import { createChatThreadStore } from "../tavern/chat-thread-store.js";
import {
  createGreetingManagementService,
  withGreetingSurfaceMacros,
} from "../tavern/greeting-management/greeting-management.js";
import { createTavernLibraryService, isTavernArtifactUnreadable } from "../tavern/library-service.js";
import { provisionDirectNewCompanion, provisionNewCompanion } from "../tavern/new-companion-service.js";
import { createPersonaManagementService } from "../tavern/persona-management/persona-management.js";
import { createPresetAssemblyRead } from "../tavern/preset-assembly-read.js";
import { createPresetBindingStore } from "../tavern/preset-binding.js";
import type { PresetDocument } from "../tavern/preset-document.js";
import { createPresetStore } from "../tavern/preset-store.js";
import {
  createScenarioManagementService,
  withScenarioSurfaceMacros,
} from "../tavern/scenario-management/scenario-management.js";
import { StCardImportService } from "../tavern/st-card-import-service.js";
import { createStCardImportHistoryService } from "../tavern/st-card-import-history.js";
import { resolveTavernPaths } from "../tavern/tavern-paths.js";
import { createChatPipelineService } from "../tavern/chat-pipeline-service.js";
import type { ChatPipelineService } from "../tavern/chat-pipeline-service.js";
import { startComposedReferenceGameStaticShellComposition } from "../tavern/composed-reference-game-static-shell-composition.js";
import { createMemoryManagementService } from "../tavern/memory-management/memory-management.js";
import type { MemoryManagementService } from "../tavern/memory-management/memory-management.js";
import { createTavernConnectionService } from "../tavern/connection-service.js";
import type { TavernConnectionService } from "../tavern/connection-service.js";
import type {
  TavernManagementDialogueWebOptions,
  TavernPresetManagementService,
} from "../tavern-management-dialogue-web.js";
import type { TavernManagementDelegatedOptions } from "../tavern-management-dialogue-web.delegated.js";
import {
  createReferencePipelineStateFacade,
  type ReferencePipelineStateFacade,
  type VoiceSurfaceReader,
} from "../tavern/reference-pipeline-state.js";
import { createWorldInfoBindingManagementService } from "../tavern/world-info-binding/world-info-binding-management-service.js";
import type { WorldInfoBindingManagementService } from "../tavern/world-info-binding/world-info-binding-management-service.js";
import { createWorldInfoManagementRepository } from "../tavern/world-info-management/world-info-management.js";
import type {
  ChatVoiceSpeechPublisher,
  FinalVoiceInput,
  VoiceChatSelectionBinding,
  VoiceDraftSnapshot,
  VoiceDraftTarget,
} from "../voice.js";
import { startVoiceIngressLane, type DesktopVoiceIngress, type VoiceIngressLane } from "../voice-ingress.js";
import {
  createPublishedWindowsReparseInspector,
  type WindowsReparseInspectorCapability,
} from "../windows-reparse-inspector/index.js";
import { createShellControlPort } from "../shell-control-port.js";
import {
  createVoicePlaybackCapabilityRegistry,
  type VoicePlaybackCapabilityRegistry,
} from "../voice-playback-bridge.js";

/**
 * Host-owned assembly input for the one browser presentation this product
 * ships. The surface declaration is not selected here or by bootstrap: the
 * owner serves the one reference Chat profile, the management domains' own
 * profile, and - when a Game projection is supplied - that projection's game
 * profile, over the exact mounted Chat lane and the verified browser artifact
 * of the owning Host generation.
 *
 * `presentation` is optional because this product has one frontend but more
 * than one presentation entry point: the composed reference-game surface
 * supplies a Game projection, while the Chat-owned entry points (Chat Core and
 * the Tavern-management surface) serve the same single app and construct no
 * Game authority at all.
 */
export type DesktopPresentationAdmissionInput = Readonly<{
  manifest: HostDeploymentManifest;
  /** Host generation root holding the browser artifact and native helpers. */
  hostArtifactRoot: string;
  bootstrapToken: string;
  /** The one mounted Chat event stream the state facade and the service share. */
  eventStream: ChatEventStream;
  lease: MountedChatRuntimeLease;
  /**
   * Game-owned projection of the lifecycle owner this presentation serves.
   * Absent => the one app's Game surface renders the honest `game: null`
   * projection and no Game route or lifecycle admission exists.
   */
  presentation?: GamePresentationProjection;
  /** Game-specific settings capability handed down to the composed Game broker. */
  gameSettings?: GameSettingsCapabilityV1;
  /** Dev/QA artifact roots supply their own inspector; production uses the published helper. */
  inspector?: WindowsReparseInspectorCapability;
  /** The real operational diagnostics directory, when the Host bootstrap supplied one. */
  diagnosticsDir?: string;
  /** Optional Voice surface reader: projects the additive v1 `voice` snapshot field. */
  voiceSurface?: VoiceSurfaceReader;
  /** Optional WebView2 same-origin playback bridge registry; absent creates one per admission. */
  voicePlaybackRegistry?: VoicePlaybackCapabilityRegistry;
  /**
   * Optional Host-owned Voice ingress bridge: final transcripts route through
   * the draft-aware Chat submission policy and partial/ASR failure events stay
   * bounded and volatile in the shared event stream.
   */
  voiceIngress?: DesktopVoiceIngress;
  /**
   * The shared semantic authority's Chat selection capability (ADR 0009 / ADR-0010). When present, the
   * management domains mount `chat.select`: choosing another Chat switches the mounted conversation
   * inside the same process, aborting a still-generating turn through the same cancel path an explicit
   * browser Stop uses, so the switch always lands. Absent means the route is not mounted and the Chats
   * surface offers no selection control.
   */
  chatSelection?: Readonly<{
    requestChatSelection(
      input: Readonly<{
        kind: "select";
        selectionGeneration: number;
        chatThreadId: string;
        chatSurfaceSessionId: string;
      }>,
    ): Promise<Readonly<{ status: string }>>;
    /** Mints (or returns) the capability for the currently selected Chat. */
    startMountedChatRuntime(): Promise<MountedChatRuntimeLease>;
  }>;
  /**
   * The semantic authority's read-only catalog observation. Required: the retention route refuses a
   * removal that would leave the next start with no Chat it could mount, and only this side can say
   * which Chats are mountable, so a mount that cannot read it is not a mount that may serve Chat
   * removal at all.
   */
  chatCatalog: ChatCatalogRead;
  /** Optional Host-owned streaming speech sink: reads the Chat delta aloud while the turn streams. */
  speechSink?: ChatVoiceSpeechPublisher;
  /**
   * Optional read-only Voice output endpoint enumeration (forwarded to the
   * Voice Gateway). Absent => the settings surface offers the Windows default
   * selection only, never a fabricated device list.
   */
  listVoiceOutputDevices?: () => Promise<readonly Readonly<{ id: string; name: string }>[]>;
  /**
   * Optional read-only Voice input endpoint enumeration. Absent omits
   * `inputDevices` from the devices answer, never fabricating a list.
   */
  listVoiceInputDevices?: () => Promise<readonly TavernVoiceInputDeviceV1[]>;
}>;

/**
 * The Chat Core and Tavern-management presentation entry points serve this
 * same input: one frontend means one assembly, and the two names remain only
 * because the Host's surface selector still calls each of them.
 */
export type ChatOnlyPresentationAdmissionInput = DesktopPresentationAdmissionInput;
export type TavernManagementPresentationAdmissionInput = DesktopPresentationAdmissionInput;

/**
 * Composition-owned presentation admission child. Its one loopback listener and
 * the Chat admission work it carries drain before the mounted Chat lane and the
 * Game lifecycle owner close; the launch URL is the only product-visible fact
 * and is never projectable through the composition facade.
 */
export type DesktopPresentationAdmission = Readonly<{
  launchUrl: string;
  /** Mints a short-TTL, single-use renewal bootstrap token for the internal Host control seam. */
  issueRenewalBootstrapToken(options?: Readonly<{ ttlMs?: number }>): string;
  close(): Promise<void>;
}>;

/**
 * The Chat Core presentation entry point: the one browser app over the exact
 * supplied Chat lease and the verified browser artifact, with no Game
 * projection - so no Game route, lifecycle admission or coordinator exists for
 * this mount, and the app's Game surface renders the honest `game: null`
 * projection.
 */
export async function startChatOnlyPresentationAdmission(
  input: ChatOnlyPresentationAdmissionInput,
): Promise<DesktopPresentationAdmission> {
  return await startDesktopPresentationAdmission(input);
}

/**
 * The management domains the one app's Chats/Characters/Settings/Memory
 * surfaces read and write (design/104 §2, design/26 §4.2). There is one
 * assembly for them, over the same durable stores and the same lease-bound
 * services, so a panel and its surface are two views of one state rather than
 * two owners of it.
 *
 * `owned` lists every created service in creation order: an assembly that fails
 * to construct drains it in reverse order, and one that starts closes it once
 * its listener has drained.
 */
type TavernManagementDomains = Readonly<
  Required<
    Pick<
      TavernManagementDialogueWebOptions,
      | "libraryService"
      | "companionVoiceService"
      | "newCompanionProvisioner"
      | "newChatProvisioner"
      | "personaService"
      | "scenarioService"
      | "greetingService"
      | "stCardImportService"
      | "stCardImportHistoryService"
      | "confirmStCardImport"
      | "companionAvatarService"
    >
  > & {
    /** Records the player's companion choice; the launcher performs the switch at next launch. */
    companionActivationService: CompanionActivationService;
    managementService: ChatManagementService;
    memoryService: MemoryManagementService;
    worldInfoService: WorldInfoBindingManagementService;
    profileBackupService: NonNullable<TavernManagementDialogueWebOptions["profileBackupService"]>;
    presetAssemblyRead: NonNullable<TavernManagementDialogueWebOptions["presetAssemblyRead"]>;
    presetManagementService: TavernPresetManagementService;
    modelProfileStore: ModelProfileStore;
    playerPreferenceStore: PlayerPreferenceStore;
    voiceProviderService: VoiceProviderService;
    /** Present only when the mounted profile advertises `chat.fork`. */
    chatForkService?: NonNullable<TavernManagementDialogueWebOptions["chatForkService"]>;
    /** Present only when the mounted profile advertises `chat.export`. */
    chatImportService?: NonNullable<TavernManagementDialogueWebOptions["chatImportService"]>;
    /** Present only when the shared semantic authority supplied the ADR 0009 selection capability. */
    chatSelectProvisioner?: TavernManagementDialogueWebOptions["chatSelectProvisioner"];
  }
>;

/**
 * The real durable managed repository backs the lease-bound binding service; no
 * browser fixture and no alternate resolver is ever injected. Pristine bindings
 * settle immediately; message-bearing chats keep the desired-state model and
 * converge on the next turn's admission.
 */
function createTavernManagedWorldInfoService(
  manifest: HostDeploymentManifest,
  lease: MountedChatRuntimeLease,
  profile: ComposedTavernProfile,
): WorldInfoBindingManagementService {
  return createWorldInfoBindingManagementService({
    manifest,
    lease,
    profile,
    repository: createWorldInfoManagementRepository(manifest.runtimeRoot),
    settleAuthoredContext: () => settleMountedAuthoredContext(manifest, lease),
  });
}

/**
 * The identity's own PI agent directory for the exact mounted Chat session: the
 * connection service owns the provider/model/credential selection of that one
 * runtime, never a shared one.
 */
function managementAgentDir(manifest: HostDeploymentManifest, lease: MountedChatRuntimeLease): string {
  return resolveRuntimePaths(manifest.principal, manifest.runtimeRoot, lease.chatSurfaceSessionId).agentDir;
}

/**
 * The management domains over the exact mounted lease and the one management
 * profile: the durable Chat management, Memory, World Info, model-profile,
 * player-preference and card-import services, and the Character library whose
 * companion handles are minted through the mounted lease projection so the
 * browser can never decode a durable companion identifier. `worldInfoService`
 * is supplied because the binding service must exist before the domains that
 * share its profile do.
 */
function createTavernManagementDomains(
  manifest: HostDeploymentManifest,
  lease: MountedChatRuntimeLease,
  profile: ComposedTavernProfile,
  worldInfoService: WorldInfoBindingManagementService,
  chatSelection: DesktopPresentationAdmissionInput["chatSelection"],
  chatCatalog: ChatCatalogRead,
  /**
   * Whether this mount serves a Game authority at all. A chat-only or management-only mount
   * constructs none, so no game session can be running there and the companion switch needs no
   * game read; a mount that has one may never switch without proving the game is stopped.
   */
  gameAuthorityPresent: boolean,
): Readonly<{ domains: TavernManagementDomains; owned: readonly { close(): Promise<void> }[] }> {
  const owned: { close(): Promise<void> }[] = [];
  const managementService = createChatManagementService({ manifest, lease, profile, chatCatalog });
  owned.push(managementService);
  const memoryService = createMemoryManagementService({ manifest, lease, profile });
  owned.push(memoryService);
  const curateMemories = async () =>
    curateCompanionMemories({
      runtimeCwd: companionReflectionRuntimeCwd(manifest, lease.chatSurfaceSessionId),
      runtimeRoot: manifest.runtimeRoot,
    });
  // The one Host-owned Chat/Game model profile record (design/28 §2.3). It is
  // the same durable `settings/model-profiles.json` the Chat and Game runtime
  // construction reads at mount, so a profile saved here is the exact profile
  // the next runtime for that surface is built with.
  const modelProfileStore = new ModelProfileStore(resolve(manifest.runtimeRoot, "settings", "model-profiles.json"));
  const voiceProviderService = createVoiceProviderService(manifest.runtimeRoot);
  owned.push(voiceProviderService);
  // The one Host-owned player preference record: the companion language the
  // runtimes read at mount and the cloud TTS consent/output, at the one
  // root-level path every settings surface reads and writes.
  const playerPreferenceStore = new PlayerPreferenceStore(playerPreferencePath(manifest.runtimeRoot));
  // The Character / Persona / Scenario / Greeting library is the real durable
  // tavern artifact store (design/28 §2).
  const runtimePaths = resolveRuntimePaths(manifest.principal, manifest.runtimeRoot, lease.chatSurfaceSessionId);
  const tavernPaths = resolveTavernPaths(runtimePaths, manifest.principal);
  const artifactStore = new TavernArtifactStore(manifest.runtimeRoot);
  // The identity profile the runtime provisioned at mount is the mounted
  // companion's authoritative display name. It is read once here and reused by
  // the companion detail projection, the library list, and the macro table every
  // authored-text surface renders through.
  const mountedNamePromise = readIdentityProfile(runtimePaths.identityProfilePath)
    .then((identityProfile) => identityProfile.identity.name)
    .catch(() => undefined);
  const mountedMacros = async (): Promise<MacroTable> =>
    macroTable({
      char: (await mountedNamePromise) ?? "",
      locale: await resolveCompanionLocale(manifest.runtimeRoot),
    });
  const personaService = createPersonaManagementService(artifactStore, tavernPaths.playerRoot);
  // The scenario projection is the one surface a card's raw `{{user}}`/`{{char}}`
  // macros used to leak through: the durable record keeps them (they are the
  // authored content), so the browser read renders them through the run's macro
  // table with the companion's real name and the player's locale reference.
  const scenarioService = withScenarioSurfaceMacros(
    createScenarioManagementService(artifactStore, tavernPaths.companionRoot),
    mountedMacros,
  );
  const greetingService = withGreetingSurfaceMacros(
    createGreetingManagementService(artifactStore, tavernPaths.companionRoot),
    mountedMacros,
  );
  // The library service owns one lazily opened thread connection; it is opened
  // only if a Chat-creating route ever runs and is closed with this owner's drain.
  const libraryThreads = createChatThreadStore(manifest.runtimeRoot, identityKey(manifest.principal));
  /**
   * Branching the conversation: the same durable thread store the other Chat-creating routes already use,
   * over the exact mounted lease. It is created only for a profile that advertises `chat.fork`, so a mount
   * whose slice has no branch control builds no branch seam at all (and the dispatcher refuses the route
   * before it could be reached).
   */
  const chatForkService = profile.routeIds.includes("chat.fork")
    ? createChatForkService({ threads: libraryThreads, lease, profile })
    : undefined;
  const chatImportService = profile.routeIds.includes("chat.export")
    ? createChatImportService({
        store: libraryThreads,
        profileReader: {
          readExact: async () => identityProfileMetadata(await readIdentityProfile(runtimePaths.identityProfilePath)),
        },
        companionId: manifest.principal.companionId,
        continuityId: manifest.principal.continuityId,
        projectChatHandle: (chatThreadId, chatSurfaceSessionId) =>
          lease.browserProjection.projectChatHandle(chatThreadId, chatSurfaceSessionId),
      })
    : undefined;
  owned.push({
    close: async () => {
      libraryThreads.close?.();
    },
  });
  const libraryBase = createTavernLibraryService(tavernPaths, artifactStore, libraryThreads, {
    async readExact() {
      return identityProfileMetadata(await readIdentityProfile(runtimePaths.identityProfilePath));
    },
  });
  const currentCompanionId = manifest.principal.companionId;
  const companionHandleFor = (companionId: string): string =>
    lease.browserProjection.projectCompanionHandle(companionId);
  /**
   * The roster companion one opaque handle names.
   *
   * The handle is a per-mount HMAC of the durable companion id, so it is not
   * invertible. The reverse map exists only by enumerating the very records the
   * roster was built from and comparing their handles through the SAME projection,
   * which is what makes it total over the roster by construction and impossible
   * for browser input to use to name a durable identity the roster never showed.
   * The mounted companion is spliced into the roster even when her own library
   * record is unreadable (`mergeMountedCompanionList`), so her handle is matched
   * explicitly too.
   */
  const companionForHandle = async (
    handle: string,
  ): Promise<Readonly<{ companionId: string; continuityId: string; name: string | null }> | null> => {
    if (handle === companionHandleFor(currentCompanionId)) {
      return Object.freeze({
        companionId: currentCompanionId,
        continuityId: manifest.principal.continuityId,
        name: (await mountedNamePromise) ?? null,
      });
    }
    const companions = await libraryBase.listCompanions();
    const match = companions.find((companion) => companionHandleFor(companion.companionId) === handle);
    return match === undefined
      ? null
      : Object.freeze({ companionId: match.companionId, continuityId: match.continuityId, name: match.name });
  };
  // The mounted companion is ALWAYS the current library entry: its projected
  // handle is the only handle the detail route will ever resolve. Created
  // companions join the library durably below.
  const libraryService = Object.freeze({
    async listCompanions() {
      const [mountedName, companions] = await Promise.all([mountedNamePromise, libraryBase.listCompanions()]);
      // The mounted companion is spliced in exactly once by its own
      // `companionId`; the library carries it too, so a plain concat renders the
      // current companion twice (same handle, same name).
      return mergeMountedCompanionList(companions, currentCompanionId, mountedName, companionHandleFor);
    },
  });
  /**
   * The mounted companion's own performance directive (the reviewed card's
   * `system_prompt`). `read` projects the durable identity profile; `update`
   * re-authors the text as the player's or clears it, CASed on the exact profile
   * revision the browser read. Only the mounted companion's handle resolves.
   *
   * The save carries the profile revision to every Chat thread of this companion
   * pinned to the revision it replaced - the same shape the world-book edit uses -
   * because the runtime refuses a thread whose pin does not match the profile it
   * read, so a save that left the pins behind would stop every existing Chat from
   * mounting at all.
   */
  const refreshCompanionProfileBinding = libraryThreads.refreshCompanionProfileBinding;
  if (refreshCompanionProfileBinding === undefined) throw new Error("tavern_management_composition_unavailable");
  /**
   * Carries one profile revision to every Chat thread of this companion pinned to the one it
   * replaced. Two authored members of that record are edited from this surface - her directive
   * and her example dialogues - and both have to carry their threads, so the repin is one fact.
   */
  const repinProfile: CompanionProfileBindingRefresh = async (previous, next) =>
    await refreshCompanionProfileBinding({
      companionId: manifest.principal.companionId,
      continuityId: manifest.principal.continuityId,
      previous: Object.freeze({
        profileId: previous.profileId,
        revision: previous.revision,
        canonicalHash: previous.canonicalHash,
      }),
      binding: Object.freeze({
        profileId: next.profileId,
        revision: next.revision,
        canonicalHash: next.canonicalHash,
      }),
    });
  const companionVoiceService = Object.freeze({
    async read(handle: string) {
      if (handle !== companionHandleFor(currentCompanionId)) return null;
      const profile = await readIdentityProfile(runtimePaths.identityProfilePath);
      const voice = projectCompanionVoice(profile);
      return Object.freeze({
        profileRevision: profile.revision,
        characterVoice: voice === null ? null : renderCompanionVoiceText(voice, await mountedMacros()),
      });
    },
    async update(handle: string, command: Readonly<{ expectedProfileRevision: number; text?: string; clear?: true }>) {
      if (handle !== companionHandleFor(currentCompanionId)) return null;
      const macros = await mountedMacros();
      return await updateMountedCompanionVoice({
        identityProfilePath: runtimePaths.identityProfilePath,
        runtimeCwd: runtimePaths.runtimeCwd,
        containmentRoot: runtimePaths.root,
        identityKey: identityKey(manifest.principal),
        expectedProfileRevision: command.expectedProfileRevision,
        macros,
        voice: command.clear === true || command.text === undefined ? null : { text: command.text },
        refreshThreadBindings: repinProfile,
      });
    },
  });
  /**
   * The mounted companion's example dialogues (the reviewed card's `mes_example`).
   *
   * These are the few-shot rows the prompt renders under `[Dialogue Examples]`, and until this
   * pair of routes existed they were the one authored member of her profile with no editor at
   * all: a card could carry them and the card export wrote them back, while a companion the
   * player made directly kept the shipped default's rows for good. Same addressing and same CAS
   * as her directive - the same record, one member over - and the same repin, because a Chat
   * that mounts against this profile mounts against all of it.
   */
  /**
   * The mounted companion's habits, and the player's switches on them.
   *
   * The rules live on the identity profile the runtime pushes from (`behaviourHooks`), and the switches are the
   * `disabledBehaviourHooks` override on that same record - so this pair is addressed and CASed exactly like her
   * directive and her examples: the mounted companion's handle resolves, any other handle is null (404), and a save
   * against a revision the panel did not see is refused by name rather than overwriting another panel's edit.
   */
  const companionHabitsService = Object.freeze({
    async read(handle: string) {
      if (handle !== companionHandleFor(currentCompanionId)) return null;
      const profile = await readIdentityProfile(runtimePaths.identityProfilePath);
      return Object.freeze({
        profileRevision: profile.revision,
        ...projectCompanionHabits(profile),
      });
    },
    async update(
      handle: string,
      command: Readonly<{ expectedProfileRevision: number; disabledHookIds: readonly string[] }>,
    ) {
      if (handle !== companionHandleFor(currentCompanionId)) return null;
      const saved = await updateMountedCompanionHabits({
        identityProfilePath: runtimePaths.identityProfilePath,
        runtimeCwd: runtimePaths.runtimeCwd,
        containmentRoot: runtimePaths.root,
        identityKey: identityKey(manifest.principal),
        expectedProfileRevision: command.expectedProfileRevision,
        disabledHookIds: command.disabledHookIds,
        refreshThreadBindings: repinProfile,
      });
      const profile = await readIdentityProfile(runtimePaths.identityProfilePath);
      return Object.freeze({
        profileRevision: saved.profileRevision,
        ...projectCompanionHabits(profile),
      });
    },
  });
  const companionExamplesService = Object.freeze({
    async read(handle: string) {
      if (handle !== companionHandleFor(currentCompanionId)) return null;
      const profile = await readIdentityProfile(runtimePaths.identityProfilePath);
      return Object.freeze({
        profileRevision: profile.revision,
        examples: renderCompanionExamples(profile, await mountedMacros()),
      });
    },
    async update(
      handle: string,
      command: Readonly<{ expectedProfileRevision: number; examples: CompanionExamplesProjection }>,
    ) {
      if (handle !== companionHandleFor(currentCompanionId)) return null;
      const macros = await mountedMacros();
      return await updateMountedCompanionExamples({
        identityProfilePath: runtimePaths.identityProfilePath,
        runtimeCwd: runtimePaths.runtimeCwd,
        containmentRoot: runtimePaths.root,
        identityKey: identityKey(manifest.principal),
        expectedProfileRevision: command.expectedProfileRevision,
        macros,
        examples: command.examples,
        refreshThreadBindings: repinProfile,
      });
    },
  });
  /**
   * The companion's OWN world book: the reviewed card's `character_book`, which the
   * import persisted at `<runtimeCwd>/worldbook.json`. A different thing from the
   * World Info items a conversation can attach - the surface that read only the
   * library said "no world book" beside a companion that has one. Only the mounted
   * companion's handle resolves.
   *
   * The edit rewrites the durable file and then carries the new revision to every
   * Chat thread of this continuity that pins the previous one: the runtime refuses a
   * book that does not match its thread's pin, so an edit that left the pins behind
   * would stop those Chats from mounting at all. Layer 1 is one book per companion,
   * so its provenance is the same `reviewed-import` the creation seams stamp.
   */
  const refreshCompanionWorldBookBinding = libraryThreads.refreshCompanionWorldBookBinding;
  if (refreshCompanionWorldBookBinding === undefined) throw new Error("tavern_management_composition_unavailable");
  const companionWorldBookService = Object.freeze({
    async read(handle: string) {
      if (handle !== companionHandleFor(currentCompanionId)) return null;
      return await projectRenderedCompanionWorldBook(runtimePaths.runtimeCwd, await mountedMacros());
    },
    async update(handle: string, command: UpdateCompanionWorldBookCommandV1) {
      if (handle !== companionHandleFor(currentCompanionId)) return null;
      const bindingFor = (metadata: Readonly<{ worldBookId: string; revision: number; canonicalHash: string }>) =>
        Object.freeze({
          worldBookId: metadata.worldBookId,
          revision: metadata.revision,
          canonicalHash: metadata.canonicalHash,
          provenance: "reviewed-import" as const,
        });
      return await updateCompanionWorldBook({
        path: join(runtimePaths.runtimeCwd, "worldbook.json"),
        containmentRoot: runtimePaths.root,
        macros: await mountedMacros(),
        expectedRevision: command.expectedRevision,
        entries: command.entries,
        refreshBindings: async (previous, next) =>
          await refreshCompanionWorldBookBinding({
            companionId: manifest.principal.companionId,
            continuityId: manifest.principal.continuityId,
            previous: bindingFor(previous),
            binding: bindingFor(next),
          }),
      });
    },
  });
  /**
   * The read-only character inspector: one roster companion's own authored facts.
   *
   * Every other companion-addressed read resolves the MOUNTED companion only
   * (`companion.worldbook.read`, `characters.voice.read`) or is the PLAYER's own
   * record (`persona.read`), so no route projected what an archived companion
   * actually carries. This one resolves any handle the roster handed out - the
   * roster is built from the library's own records with `companionHandleFor`, so
   * enumerating them is total by construction - and reads her artifacts from the
   * roots her own `companion.json` derives, with the same `identityKey` the mount
   * derives them with. Nothing is written and no thread binding is read: this is a
   * companion, not a Chat.
   */
  const companionProfileService = createCompanionProfileService({
    store: artifactStore,
    runtimeRoot: manifest.runtimeRoot,
    playerId: manifest.principal.playerId,
    locale: () => resolveCompanionLocale(manifest.runtimeRoot),
    resolveCompanion: companionForHandle,
  });
  /**
   * The character-card export: the same roster addressing as the inspector, turned
   * into a standard Tavern V3 card. It reads the companion's own records and writes
   * nothing, so a player can take her work out and back it up without the export
   * becoming a second place that owns her data.
   */
  const companionCardExportService = createCompanionCardExportService({
    store: artifactStore,
    runtimeRoot: manifest.runtimeRoot,
    playerId: manifest.principal.playerId,
    resolveCompanion: companionForHandle,
  });
  const companionAvatarService = createCompanionAvatarService({
    runtimeRoot: manifest.runtimeRoot,
    playerId: manifest.principal.playerId,
    resolveCompanion: companionForHandle,
  });
  /**
   * The whole-profile backup: the deployment manifest is injected because it, not this assembly,
   * owns the runtime root and the authority generation the archive has to describe.
   */
  const profileBackupService = Object.freeze({
    export: () => exportProfileBackup({ deployment: manifest }),
    import: (document: string) => stageProfileBackupRestore({ deployment: manifest, document }),
  });
  /**
   * The preset readout (`presets.read`): every preset the durable store holds, assembled by the one
   * producer, plus which of them is in force.
   *
   * The store is rooted exactly where it defines its own layout
   * (`<playerRoot>/presets/<presetId>/preset.json`), so this read enumerates the same population an
   * importer writes - and its empty state is the store's answer, not this assembly's. The binding is the
   * same player root's own record (`preset-binding.ts`), so the fact the panel shows and the fact the
   * Chat pipeline reads are one file, not two opinions.
   *
   * The two producer inputs this mount cannot supply yet are stated rather than guessed:
   *
   *  - `sampling` is null, and that is a NAMED absence rather than a shrug: the row then reports
   *    `{ unavailable: "no_composed_model" }` (design §5). The composed model is the mounted Chat
   *    runtime's own (`session.agent.state.model` / `.thinkingLevel`, the two facts
   *    `runtime-core.internal.ts` already reads for the Game publication), and this assembly holds no
   *    Chat session - `MountedChatRuntimeLease` exposes `Pick<RuntimeSession, "profile">` and a
   *    read-only live model selection nowhere. What unblocks it is one read-only accessor on that lease
   *    plus a composed-model reader beside the one writer of `models.json`; both are outside this
   *    mount, so nothing here invents them, and the rows say why they are empty instead of printing the
   *    preset's own values as if they were in force;
   *  - `macros` and `markers` are empty. Both are the Chat pipeline's to fill when it assembles a
   *    preset (the companion card's fields and the bound world book); until it does, every marker reads
   *    as a slot with no source, which is the assembly's own answer about the content it was given.
   *
   * Only the BOUND row may carry a sampling reading (`preset-assembly-read.ts`): the runtime composes
   * `models.json` from the preset in force, so a stored preset that is not bound has no composed model of
   * its own, and `preset_sampling_not_applied` stays the signal that the splice did not take.
   *
   * None of the other facts depends on them: the entry partition, the macro findings, the depth injection and
   * the active binding are read from the stored document and the binding record alone.
   */
  const presetStore = createPresetStore({ runtimeRoot: manifest.runtimeRoot, playerRoot: tavernPaths.playerRoot });
  const presetBindingStore = createPresetBindingStore(
    { runtimeRoot: manifest.runtimeRoot, playerRoot: tavernPaths.playerRoot },
    presetStore,
  );
  const presetAssemblyRead = createPresetAssemblyRead({
    store: presetStore,
    binding: presetBindingStore,
    macros: Object.freeze({
      char: "",
      user: "",
      description: "",
      personality: "",
      scenario: "",
      persona: "",
      itemId: "",
    }),
    markers: Object.freeze({}),
    sampling: null,
  });
  const presetManagementService: TavernPresetManagementService = Object.freeze({
    async importPreset(command) {
      await presetStore.import({
        presetId: command.presetId,
        document: command.document as PresetDocument,
      });
      return presetAssemblyRead.read();
    },
    async exportPreset(command) {
      const document = await presetStore.export(command.presetId);
      return Object.freeze({
        apiVersion: TAVERN_BROWSER_API_VERSION,
        presetId: command.presetId,
        document,
      });
    },
    async deletePreset(command) {
      await presetStore.delete(command.presetId);
      return presetAssemblyRead.read();
    },
    async bindPreset(command) {
      if (command.presetId === null) await presetBindingStore.clear();
      else await presetBindingStore.bind(command.presetId);
      return presetAssemblyRead.read();
    },
    async setEntryEnabled(command) {
      await presetStore.setEnabled(command.presetId, command.identifier, command.enabled);
      return presetAssemblyRead.read();
    },
  });
  /**
   * Removing a roster companion for good.
   *
   * The in-play fact is the SAME `manifest.principal.companionId` the roster's `isCurrent` is
   * derived from, injected rather than recomputed, so the service and the roster can never
   * disagree about whose Chats are the mounted ones. Her own record, artifact root and
   * authored files are the deletion unit; her conversations and Memory are deliberately left
   * where they are (see `companion-deletion-service.ts`).
   */
  const companionDeletionService = createCompanionDeletionService({
    store: artifactStore,
    runtimeRoot: manifest.runtimeRoot,
    playerId: manifest.principal.playerId,
    currentCompanionId: manifest.principal.companionId,
    resolveCompanion: companionForHandle,
  });
  /**
   * Choosing which companion this installation plays.
   *
   * It records the choice and says so; it does not switch. The companion in play is the
   * deployment identity's `companionId`, the semantic authority binds its database to that one
   * principal, and `desktop-tauri/src/companion_switch.rs` is that identity's one
   * authority - so the launcher parks the authority root that is in play, brings the chosen
   * companion's back, and replaces the record. Writing the identity here would be a second
   * authority over the same fact. The in-play fact is injected for the same reason the deletion
   * uses it: a second definition of "who is in play" is how the surface and the request would
   * come to disagree about whose conversation is mounted.
   *
   * `readGame` is supplied only on the composed reference-game surface, which is the only
   * mount where a Game authority exists at all. Its absence is the honest answer there - no
   * Game authority, so no session can be running - rather than a refusal the player cannot act
   * on.
   */
  const companionActivationService = createCompanionActivationService({
    runtimeRoot: manifest.runtimeRoot,
    currentCompanionId: manifest.principal.companionId,
    resolveCompanion: companionForHandle,
    gameAuthorityPresent,
  });
  const newCompanionProvisioner = Object.freeze({
    async create(name: string) {
      // The provisioner mints a new Host-owned identity namespace; the browser
      // supplies a display name and receives the safe name back.
      const provision = await provisionDirectNewCompanion(manifest.runtimeRoot, manifest.principal.playerId, name);
      return Object.freeze({ name: provision.companion.name });
    },
  });
  /**
   * New Chat (design/26 §4.4). The browser sends only the selection generation it read; the Host
   * mints the thread identity, resolves the mounted companion's own greeting as the opening and
   * projects the created Chat's metadata-only entry plus the durable message-zero text. The new
   * Chat is not selected here: it joins the active list and becomes the mounted Chat only through
   * the selection a later runtime start settles, so creation can never switch a running turn.
   */
  const newChatProvisioner = Object.freeze({
    async create(command: CreateChatCommandV1): Promise<ChatCreateResultV1> {
      if (command.selectionGeneration !== lease.browserProjection.selectionGeneration)
        throw new Error("chat_management_selection_conflict");
      const suffix = randomUUID().replaceAll("-", "");
      const chatThreadId = `chat-${suffix.slice(0, 16)}`;
      const chatSurfaceSessionId = `surface-${suffix.slice(16, 32)}`;
      let state;
      try {
        // The opening is omitted, not named: the library resolves the mounted
        // companion's own greeting, which is the exact record the opening-variant
        // route later pages through.
        state = await libraryBase.createNewChat({ chatThreadId, chatSurfaceSessionId });
      } catch (error) {
        throw new Error(chatCreationFailureCode(error));
      }
      const opening = state.messages.find((message) => message.kind === "opening");
      return Object.freeze({
        apiVersion: TAVERN_BROWSER_API_VERSION,
        chat: Object.freeze({
          handle: lease.browserProjection.projectChatHandle(chatThreadId, chatSurfaceSessionId),
          title: state.thread.title ?? null,
          status: "active" as const,
          managementRevision: state.thread.managementRevision ?? 1,
          isSelected: false,
          // The created Chat has exactly one message when it has one at all, so the
          // message-zero text IS its preview. The row carries the same two facts a
          // list row carries, projected the same way.
          updatedAtMs: state.thread.updatedAtMs,
          preview: chatListPreviewText(opening === undefined ? null : opening.text),
        }),
        opening: opening === undefined ? null : opening.text,
      });
    },
  });
  /**
   * Chat selection (ADR 0009 / ADR-0010). The browser names the exact Chat it read from `chat.list` and the
   * generation it read; the Host resolves the opaque handle to the exact persisted thread pair and
   * asks the semantic authority to make it the mounted conversation. The authority switches in
   * process and answers `switched`, aborting a still-generating turn through the same cancel path an
   * explicit browser Stop uses. The already-selected Chat is a no-op: the request names the mounted
   * Chat, so nothing is recorded and no second admission is created.
   */
  const chatSelectProvisioner =
    chatSelection === undefined
      ? undefined
      : Object.freeze({
          async select(command: SelectChatCommandV1): Promise<ChatSelectResultV1> {
            if (command.selectionGeneration !== lease.browserProjection.selectionGeneration)
              throw new Error("chat_management_selection_conflict");
            const threads = await libraryThreads.listThreads?.();
            if (threads === undefined) throw new Error("chat_management_service_unavailable");
            const target = threads.find(
              (thread) =>
                thread.companionId === manifest.principal.companionId &&
                thread.continuityId === manifest.principal.continuityId &&
                thread.lifecycleStatus === "active" &&
                lease.browserProjection.projectChatHandle(thread.chatThreadId, thread.chatSurfaceSessionId) ===
                  command.chatHandle,
            );
            if (target === undefined) throw new Error("chat_management_selection_conflict");
            const alreadySelected =
              target.chatThreadId === lease.chatThreadId && target.chatSurfaceSessionId === lease.chatSurfaceSessionId;
            if (alreadySelected) return Object.freeze({ apiVersion: TAVERN_BROWSER_API_VERSION, status: "switched" });
            let status: ChatSelectResultV1["status"];
            try {
              status = (
                await chatSelection.requestChatSelection({
                  kind: "select",
                  selectionGeneration: command.selectionGeneration,
                  chatThreadId: target.chatThreadId,
                  chatSurfaceSessionId: target.chatSurfaceSessionId,
                })
              ).status as ChatSelectResultV1["status"];
            } catch (error) {
              if (
                error instanceof Error &&
                (error.message === "semantic_chat_selection_generation_conflict" ||
                  error.message === "semantic_chat_selection_conflict")
              )
                throw new Error("chat_management_selection_conflict");
              throw error;
            }
            return Object.freeze({ apiVersion: TAVERN_BROWSER_API_VERSION, status });
          },
        });
  // Reviewed ST-card import pipeline: artifacts are persisted by the service
  // under the tavern import path; confirm re-reads the exact reviewed candidate
  // and provisions it (profile + reviewed world book) into a NEW Host-owned
  // namespace through the same library threads.
  const stCardImportService = new StCardImportService(artifactStore, tavernPaths);
  // Durable evidence for every confirmed import (design/28 Import/export row):
  // the player-readable loss report a confirmed card leaves behind. It is
  // written from the same artifacts the import already produced and is never
  // consulted by any keep/drop decision.
  const stCardImportHistoryService = createStCardImportHistoryService(artifactStore, tavernPaths.playerRoot);
  const confirmStCardImport = async (importId: string) => {
    const imported = await stCardImportService.read(importId);
    const review = await stCardImportService.confirmedReview(importId);
    const provision = await provisionNewCompanion(
      manifest.runtimeRoot,
      manifest.principal.playerId,
      imported.candidate.artifact,
      review,
      libraryThreads,
      await stCardImportService.stagedAvatar(importId),
    );
    await stCardImportHistoryService.record({
      importId,
      occurredAtMs: Date.now(),
      cardName: imported.candidate.artifact.name,
      companionId: provision.companion.companionId,
      dispositions: imported.report.artifact.dispositions,
    });
    return Object.freeze({ name: provision.companion.name });
  };
  return Object.freeze({
    domains: Object.freeze({
      managementService,
      memoryService,
      curateMemories,
      worldInfoService,
      modelProfileStore,
      playerPreferenceStore,
      voiceProviderService,
      libraryService,
      ...(chatForkService === undefined ? {} : { chatForkService }),
      ...(chatImportService === undefined ? {} : { chatImportService }),
      companionVoiceService,
      companionExamplesService,
      companionHabitsService,
      companionWorldBookService,
      companionProfileService,
      companionCardExportService,
      profileBackupService,
      presetAssemblyRead,
      presetManagementService,
      companionAvatarService,
      companionDeletionService,
      companionActivationService,
      newCompanionProvisioner,
      newChatProvisioner,
      ...(chatSelectProvisioner === undefined ? {} : { chatSelectProvisioner }),
      personaService,
      scenarioService,
      greetingService,
      stCardImportService,
      stCardImportHistoryService,
      confirmStCardImport,
    }),
    owned: Object.freeze(owned),
  });
}

export async function startTavernManagementPresentationAdmission(
  input: TavernManagementPresentationAdmissionInput,
): Promise<DesktopPresentationAdmission> {
  return await startDesktopPresentationAdmission(input);
}

/**
 * The one presentation admission this product starts, over the exact supplied
 * Chat lease and the verified browser artifact. It declares the one reference
 * Chat profile and the management domains' own profile, and serves the single
 * browser app on one loopback listener; when a Game projection was supplied it
 * also composes that projection's game profile and lifecycle admission on top.
 * A construction failure drains every service it created in reverse order and
 * never touches the Chat lease, the facade, or any Game authority, so those
 * exact owners stay live for their own recovery.
 */
export async function startDesktopPresentationAdmission(
  input: DesktopPresentationAdmissionInput,
): Promise<DesktopPresentationAdmission> {
  const tavernProfile = composeReferenceTavernProfile();
  const profile =
    input.presentation === undefined
      ? composeReferenceGameBrowserProfile({ tavernProfile })
      : composeReferenceGameBrowserProfile({
          tavernProfile,
          gameProfile: input.presentation.gameProfile,
        });
  const inspector = input.inspector ?? (await createPublishedWindowsReparseInspector(input.hostArtifactRoot));
  const managementProfile = composeTavernManagementProfile();
  const voicePlaybackRegistry = input.voicePlaybackRegistry ?? createVoicePlaybackCapabilityRegistry();
  let lane: ChatLane | undefined;
  const currentLane = (): ChatLane => {
    if (lane === undefined) throw new Error("chat_lane_unavailable");
    return lane;
  };

  /**
   * Closes every service one lane built, in reverse creation order: the
   * management domains and the connection service first, then the Chat pipeline
   * service, then the state facade they project through.
   *
   * It takes only the members it drains, so a lane that failed to finish
   * constructing can be drained without inventing the members it never built.
   * A lane that did finish reaches this only through its own fence, which waits
   * for every request still inside it before closing a store under that request.
   */
  const closeLaneServices = async (
    target: Readonly<{
      owned: readonly { close(): Promise<void> }[];
      pipelineService: ChatPipelineService;
      referenceStateFacade: ReferencePipelineStateFacade;
      voiceIngress?: VoiceIngressLane;
    }>,
  ): Promise<void> => {
    if (target.voiceIngress !== undefined) {
      try {
        await target.voiceIngress.stop();
      } catch {
        // Voice polling must drain before the lane's stores and pipeline close.
      }
    }
    for (let index = target.owned.length - 1; index >= 0; index -= 1) {
      try {
        await target.owned[index]!.close();
      } catch {
        // Keep draining the rest; one close failure must not leak the others.
      }
    }
    try {
      await target.pipelineService.close();
    } catch {
      // Preserve the caller's failure, not this one.
    }
    try {
      await target.referenceStateFacade.close();
    } catch {
      // Preserve the caller's failure, not this one.
    }
  };

  /**
   * Everything the admission serves for exactly one mounted Chat, built over
   * exactly one mounted lease: the state facade, the Chat pipeline service and
   * the management domains. A turn-level Chat switch replaces the whole lane,
   * because the mounted thread pair determines each of these services' bearer
   * projection, per-surface paths and stores.
   */
  async function buildChatLane(lease: MountedChatRuntimeLease): Promise<ChatLane> {
    const referenceStateFacade = await createReferencePipelineStateFacade(
      input.manifest,
      lease,
      tavernProfile,
      input.eventStream,
      input.voiceSurface,
    );
    const pipelineService = createChatPipelineService({
      manifest: input.manifest,
      lease,
      profile: tavernProfile,
      eventStream: input.eventStream,
      ...(input.speechSink === undefined ? {} : { speechSink: input.speechSink }),
    });
    let voiceIngressLane: VoiceIngressLane | undefined;
    const owned: { close(): Promise<void> }[] = [];
    try {
      const worldInfoService = createTavernManagedWorldInfoService(input.manifest, lease, managementProfile);
      owned.push(worldInfoService);
      const { domains, owned: domainOwned } = createTavernManagementDomains(
        input.manifest,
        lease,
        managementProfile,
        worldInfoService,
        input.chatSelection,
        input.chatCatalog,
        input.presentation !== undefined,
      );
      const { chatSelectProvisioner, ...domainsWithoutSelection } = domains;
      owned.push(...domainOwned);
      // The connection service owns the player's provider/model/credential
      // selection for the exact mounted Chat runtime. ADR-0010 makes a connection
      // switch Class B: it never disturbs the running turn. Activating a connection
      // (or picking a different model on the active one) is the player telling this
      // Host which model their Chat runs with, so the mounted runtime adopts it at
      // once when it is idle; a turn that is still generating keeps its own and the
      // next prompt adopts the selection before it begins.
      const connectionRecords = createTavernConnectionService({
        agentDir: managementAgentDir(input.manifest, lease),
      });
      const adoptSelectedModel = async (): Promise<void> => {
        try {
          await lease.reloadModelSelection();
        } catch (error) {
          // The selection is durably the player's already. A runtime that cannot
          // adopt it now keeps the model it has, and the next prompt's own reload
          // fails closed there rather than this activation reporting a failure for
          // a selection it did commit.
          process.stderr.write(
            `[connection] the mounted Chat could not adopt the selected model: ${error instanceof Error ? error.message : String(error)}\n`,
          );
        }
      };
      const connectionService: TavernConnectionService = Object.freeze({
        read: connectionRecords.read,
        create: connectionRecords.create,
        test: connectionRecords.test,
        remove: connectionRecords.remove,
        close: connectionRecords.close,
        async activate(connectionId: string, expectedRevision: number) {
          const state = await connectionRecords.activate(connectionId, expectedRevision);
          await adoptSelectedModel();
          return state;
        },
        async selectModel(connectionId: string, command: TavernConnectionModelCommandV1) {
          const state = await connectionRecords.selectModel(connectionId, command);
          await adoptSelectedModel();
          return state;
        },
      });
      owned.push(connectionService);
      const management = Object.freeze({
        profile: managementProfile,
        ...domainsWithoutSelection,
        // The Game state read the activation route needs to prove no session is running. It is
        // only present on a mount that HAS a Game authority, and it is handed the request's own
        // authenticated session by the dispatcher - a reader resolved here would read with a
        // session captured at composition time.
        ...(input.presentation === undefined
          ? {}
          : {
              readGameState: (context: Readonly<{ csrfToken: string; browserSessionExpiresAtMs: number }>) =>
                input.presentation!.readGame(context),
            }),
        ...(chatSelectProvisioner === undefined
          ? {}
          : {
              chatSelectProvisioner: Object.freeze({
                async select(command: SelectChatCommandV1): Promise<ChatSelectResultV1> {
                  const result = await chatSelectProvisioner.select(command);
                  // A turn-level switch already committed the successor mount;
                  // only the presentation lane still has to follow it.
                  if (result.status === "switched") await switchChatLane();
                  return result;
                },
              }),
            }),
        connectionService,
        voicePlaybackRegistry,
        ...(input.listVoiceOutputDevices === undefined ? {} : { listVoiceOutputDevices: input.listVoiceOutputDevices }),
        ...(input.listVoiceInputDevices === undefined ? {} : { listVoiceInputDevices: input.listVoiceInputDevices }),
      });
      if (input.voiceIngress !== undefined) {
        voiceIngressLane = await createLaneVoiceIngress({
          ingress: input.voiceIngress,
          lease,
          chatSelection: input.chatSelection,
          managementService: domains.managementService,
          pipelineService,
          eventStream: input.eventStream,
          eventsEnabled: tavernProfile.routeIds.includes("events"),
          playerPreferenceStore: domains.playerPreferenceStore,
        });
      }
      return Object.freeze({
        // The lane's own fence, bound to this lane's close: it is the only handle to closing the services
        // above, so no caller can close a store another request is still reading through.
        fence: createChatLaneFence(() =>
          closeLaneServices({
            referenceStateFacade,
            pipelineService,
            owned,
            ...(voiceIngressLane === undefined ? {} : { voiceIngress: voiceIngressLane }),
          }),
        ),
        referenceStateFacade,
        pipelineService,
        management,
        // The shell's asset face READS the same service the avatar route WRITES: one
        // reverse map, one file, one digest, so the picture an upload stores is
        // exactly the picture that handle's URL then serves.
        companionAvatarService: domains.companionAvatarService,
        ...(voiceIngressLane === undefined ? {} : { voiceIngress: voiceIngressLane }),
      });
    } catch (error) {
      // No lane exists yet, so nothing can be reading it: this is the construction failure's own drain.
      await closeLaneServices({
        referenceStateFacade,
        pipelineService,
        owned,
        ...(voiceIngressLane === undefined ? {} : { voiceIngress: voiceIngressLane }),
      });
      throw error;
    }
  }

  /**
   * Follows a committed turn-level Chat switch: the coordinator has already
   * released the previous mounted runtime and mounted the selected Chat, so the
   * admission only has to replace its own lane with one built over the successor
   * lease and close the previous lane's services.
   *
   * The swap and the seal happen in one tick, so a request that arrives after the
   * successor is published is admitted on the successor; the previous lane's fence
   * then waits for every request already inside it before closing anything.
   */
  async function switchChatLane(): Promise<void> {
    if (input.chatSelection === undefined) throw new Error("chat_selection_unavailable");
    const lease = await input.chatSelection.startMountedChatRuntime();
    const previous = lane;
    // The Voice gateway keeps one Host-owned session cursor, so the previous
    // lane's poller drains before the successor bootstraps the same session.
    if (previous?.voiceIngress !== undefined) {
      try {
        await previous.voiceIngress.stop();
      } catch {
        // The successor still needs the one ingress session; the fence will retry cleanup.
      }
    }
    const successor = await buildChatLane(lease);
    lane = successor;
    if (previous !== undefined) await previous.fence.close();
  }

  lane = await buildChatLane(input.lease);
  /**
   * Resolves the lane that is current when the request arrives and counts it until `read` settles. The
   * admission and the resolution happen in one tick, so a request cannot slip between resolving a lane
   * and being counted on it, and a switch closes that lane only after this reader returns from it.
   */
  const withCurrentLane: LaneUse = (label, read) => {
    const current = currentLane();
    return current.fence.use(label, () => read(current));
  };
  // The composed shell mounts its one delegated dispatcher and its one
  // reference dispatcher once, so it is handed stable members that resolve to
  // whichever lane is current when a request runs. A lane swap is therefore
  // invisible to the shell and no route can observe a half-switched lane.
  // Every optional member a route can reach MUST be forwarded here, and the type says so (same rule as
  // `stablePipelineService` below): omitting `readMessagesPage` or `searchMessages` makes `/messages` and
  // `/messages/search` fail closed with 404 `profile_operation_unavailable` in the composed shell.
  type ForwardedReferenceStateMember = "readMessagesPage" | "searchMessages";
  const stableReferenceStateFacade: ReferencePipelineStateFacade &
    Required<Pick<ReferencePipelineStateFacade, ForwardedReferenceStateMember>> = Object.freeze({
    read: () => withCurrentLane("state.read", (lane) => lane.referenceStateFacade.read()),
    readDraft: () => withCurrentLane("draft.read", (lane) => lane.referenceStateFacade.readDraft()),
    readMessagesPage: (chatHandle, query) =>
      withCurrentLane("messages.page", (lane) => lane.referenceStateFacade.readMessagesPage!(chatHandle, query)),
    searchMessages: (chatHandle, query) =>
      withCurrentLane("messages.search", (lane) => lane.referenceStateFacade.searchMessages!(chatHandle, query)),
    // The admission owns every lane's lifetime; the shell closes only its own
    // dispatchers, never a lane another owner built.
    close: async () => undefined,
  });
  // Every optional member a route can reach MUST be forwarded here, and the type says so: a member the
  // delegated dispatcher can call but this object omits fails closed with `runtime_unavailable`, which is
  // exactly what rewind/edit/delete did on the first real turn-driven run after they landed (three lanes
  // added the member to `ChatPipelineService` and to their own route tests, and the composed shell - the
  // only place that builds the object the dispatcher actually receives - was never told). A missing forward
  // is now a compile error rather than a screenshot.
  type ForwardedChatPipelineMember = "selectSwipe" | "regenerate" | "rewind" | "edit" | "delete";
  const stablePipelineService: ChatPipelineService & Required<Pick<ChatPipelineService, ForwardedChatPipelineMember>> =
    Object.freeze({
      submitAfterResponseCommit: (command, idempotencyKey, commit202) =>
        withCurrentLane("chat.submit", (lane) =>
          lane.pipelineService.submitAfterResponseCommit(command, idempotencyKey, commit202),
        ),
      readSubmissionStatus: (query) =>
        withCurrentLane("chat.submission_status", (lane) => lane.pipelineService.readSubmissionStatus(query)),
      cancel: (turnHandle, command) =>
        withCurrentLane("chat.cancel", (lane) => lane.pipelineService.cancel(turnHandle, command)),
      // Swipe selection, Regenerate, rewind, edit and delete are Chat-owned mutations the reference surface
      // serves through the same lane-swapped service: the delegated dispatcher must reach the current lane's
      // own implementation rather than a snapshot taken at admission time.
      selectSwipe: (command) => withCurrentLane("chat.swipe", (lane) => lane.pipelineService.selectSwipe!(command)),
      regenerate: (command, idempotencyKey) =>
        withCurrentLane("chat.regenerate", (lane) => lane.pipelineService.regenerate!(command, idempotencyKey)),
      rewind: (command) => withCurrentLane("chat.rewind", (lane) => lane.pipelineService.rewind!(command)),
      edit: (command) => withCurrentLane("chat.edit", (lane) => lane.pipelineService.edit!(command)),
      delete: (command) => withCurrentLane("chat.delete", (lane) => lane.pipelineService.delete!(command)),
      close: async () => undefined,
    });
  const stableManagementOptions = createStableManagementOptions(currentLane, withCurrentLane);
  // The avatar face, mounted on the shell's own `/assets/companions/` path space.
  // It resolves through whichever lane is current, exactly like the management
  // options: a turn-level Chat switch replaces the mounted lease, and with it the
  // per-mount handles that name a companion.
  const companionAvatar = createCompanionAvatarRequestHandler(
    Object.freeze({
      read: (handle: string) =>
        withCurrentLane("companion.avatar.read", (lane) => lane.companionAvatarService.read(handle)),
    }),
  );
  let server: Awaited<ReturnType<typeof startComposedReferenceGameStaticShellComposition>>;
  try {
    server = await startComposedReferenceGameStaticShellComposition({
      profile,
      bootstrapToken: input.bootstrapToken,
      referenceStateFacade: stableReferenceStateFacade,
      pipelineService: stablePipelineService,
      eventStream: input.eventStream,
      // The Game projection's own routes and lifecycle admission exist exactly
      // when a projection was supplied: the Chat-owned entry points construct no
      // Game authority, so the one app's Game surface reads the honest
      // `game: null` projection and offers no mutation control.
      ...(input.presentation === undefined
        ? {}
        : {
            readGame: input.presentation.readGame,
            ...(input.presentation.gameEventStream === undefined
              ? {}
              : { gameEventStream: input.presentation.gameEventStream }),
            lifecycleActivationBindingSink: input.presentation.lifecycleActivationBindingSink,
          }),
      ...(input.gameSettings === undefined ? {} : { gameSettings: input.gameSettings }),
      inspector,
      // The immutable browser artifact destination of one Host generation.
      artifactRoot: resolve(input.hostArtifactRoot, "browser", "tavern", "v1"),
      extensionsRoot: join(input.manifest.runtimeRoot, "extensions"),
      // The management domains' services: the composed shell serves the Chats,
      // drafts, Memory, World Info, Settings, Characters, Persona/Scenario/
      // Greeting and card-import routes under /api/tavern/v1/ from them.
      management: stableManagementOptions,
      companionAvatar,
      shellControlPort: createShellControlPort({
        ...(input.diagnosticsDir === undefined ? {} : { diagnosticsDir: input.diagnosticsDir }),
      }),
    });
  } catch (error) {
    // No listener exists yet; the lane this admission just built is the only
    // owner it holds, so close it and preserve the construction failure.
    const built = currentLane();
    lane = undefined;
    await built.fence.close();
    throw error;
  }
  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    launchUrl: server.launchUrl,
    issueRenewalBootstrapToken: server.issueRenewalBootstrapToken,
    // Closing the listener drains its delegated Chat admission and the Chat
    // pipeline service behind it; the mounted lease stays its own owner's. The
    // state facade holds its own store, so it is released here too.
    close: () =>
      (closePromise ??= (async () => {
        try {
          await server.close();
        } finally {
          // Listener first, then the lane it served: creation order reversed.
          const current = lane;
          lane = undefined;
          if (current !== undefined) await current.fence.close();
        }
      })()),
  });
}

/** One mounted Chat lane: every service the admission built over one mounted lease. */
type ChatLane = Readonly<{
  /**
   * The lane's own close, and the only handle to it: it seals the lane, waits for every request
   * still inside it, then closes the services below. Neither of the two services is closeable
   * through this type, so a lane cannot be closed without passing that barrier.
   */
  fence: ChatLaneFence;
  referenceStateFacade: Omit<ReferencePipelineStateFacade, "close">;
  pipelineService: Omit<ChatPipelineService, "close">;
  management: Omit<TavernManagementDelegatedOptions, "capability">;
  /** Served by the shell's own asset face, so it rides the lane rather than `management`. */
  companionAvatarService: CompanionAvatarService;
  /** Optional Voice polling session owned by this exact mounted Chat lane. */
  voiceIngress?: VoiceIngressLane;
}>;

async function createLaneVoiceIngress(
  options: Readonly<{
    ingress: DesktopVoiceIngress;
    lease: MountedChatRuntimeLease;
    chatSelection: DesktopPresentationAdmissionInput["chatSelection"];
    managementService: ChatManagementService;
    pipelineService: ChatPipelineService;
    eventStream: ChatEventStream;
    eventsEnabled: boolean;
    playerPreferenceStore: PlayerPreferenceStore;
  }>,
): Promise<VoiceIngressLane | undefined> {
  const lease = options.lease;
  const binding: VoiceChatSelectionBinding = Object.freeze({
    chatThreadId: lease.chatThreadId,
    selectionGeneration: lease.browserProjection.selectionGeneration,
  });
  const readActiveSelection = async (): Promise<VoiceChatSelectionBinding> => {
    if (options.chatSelection !== undefined) {
      const active = await options.chatSelection.startMountedChatRuntime();
      return Object.freeze({
        chatThreadId: active.chatThreadId,
        selectionGeneration: active.browserProjection.selectionGeneration,
      });
    }
    if (isCurrentMountedChatRuntimeLease(lease)) return binding;
    throw new Error("chat_selection_unavailable");
  };
  const target: VoiceDraftTarget = Object.freeze({
    readActiveSelection,
    async readDraft(selection) {
      if (
        selection.chatThreadId !== binding.chatThreadId ||
        selection.selectionGeneration !== binding.selectionGeneration
      )
        throw new Error("chat_selection_unavailable");
      const draft = await options.managementService.readDraft();
      return Object.freeze({ revision: draft.revision, text: draft.text });
    },
    async saveDraft(selection, input) {
      if (
        selection.chatThreadId !== binding.chatThreadId ||
        selection.selectionGeneration !== binding.selectionGeneration
      )
        throw new Error("chat_selection_unavailable");
      const draft = await options.managementService.saveDraft({
        apiVersion: 1,
        selectionGeneration: selection.selectionGeneration,
        expectedRevision: input.expectedDraftRevision,
        text: input.text,
      });
      return Object.freeze({ revision: draft.revision, text: draft.text });
    },
  });
  try {
    return await startVoiceIngressLane({
      ingress: options.ingress,
      binding,
      target,
      submit: async (transcript: FinalVoiceInput, draft: VoiceDraftSnapshot) => {
        const command = buildVoiceSubmitCommand(transcript, draft, binding.selectionGeneration);
        const idempotencyKey = randomUUID().replaceAll("-", "").slice(0, 22);
        await options.pipelineService.submitAfterResponseCommit(command, idempotencyKey, async () => undefined);
      },
      eventStream: options.eventStream,
      eventsEnabled: options.eventsEnabled,
      mode: async () => {
        try {
          const preference = await options.playerPreferenceStore.read();
          return preference.transcriptDeliveryMode ?? "auto_submit";
        } catch {
          return "auto_submit";
        }
      },
    });
  } catch {
    // Voice is an optional capability: a failed session bootstrap must not block the Chat lane.
    return undefined;
  }
}

function buildVoiceSubmitCommand(
  transcript: FinalVoiceInput,
  draft: VoiceDraftSnapshot,
  selectionGeneration: number,
): SubmitMessageCommandV1 {
  const locale = voiceSubmitLocale(transcript.locale);
  if (locale === null) throw new Error("voice_transcript_invalid_locale");
  const command: SubmitMessageCommandV1 = Object.freeze({
    apiVersion: 1,
    selectionGeneration,
    text: transcript.text,
    locale,
    expectedDraftRevision: draft.revision,
  });
  if (!TavernBrowserValidatorsV1.SubmitMessageCommandV1Schema.Check(command))
    throw new Error("voice_transcript_invalid");
  return command;
}

function voiceSubmitLocale(locale: string): "en" | "zh-CN" | null {
  if (locale === "en" || /^en[-_]/i.test(locale)) return "en";
  if (locale === "zh-CN" || /^zh(?:[-_]|$)/i.test(locale)) return "zh-CN";
  return null;
}

/**
 * The lane-owned services the management dispatcher resolves per request and
 * the exact methods it may call on each. Forwarding is explicit rather than
 * reflective so a service method cannot silently escape the lane swap, and
 * `close` is deliberately absent: the presentation admission owns every lane's
 * lifetime, never the shell's delegated dispatcher.
 */
const LANE_SERVICE_METHODS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  managementService: [
    "listChats",
    "renameChatTitle",
    "transitionLifecycle",
    "commitOpeningVariant",
    "readDraft",
    "saveDraft",
    "discardDraft",
    "exportChat",
  ],
  memoryService: ["read", "mutate"],
  worldInfoService: ["read", "setBinding", "detail", "create", "importLorebook", "exportLorebook", "update", "delete"],
  connectionService: ["read", "create", "test", "activate", "selectModel", "remove"],
  voiceProviderService: ["read", "update", "test"],
  libraryService: ["listCompanions"],
  companionVoiceService: ["read", "update"],
  companionExamplesService: ["read", "update"],
  companionHabitsService: ["read", "update"],
  companionWorldBookService: ["read", "update"],
  companionProfileService: ["read"],
  companionCardExportService: ["read"],
  profileBackupService: ["export", "import"],
  presetAssemblyRead: ["read"],
  presetManagementService: ["importPreset", "exportPreset", "deletePreset", "bindPreset", "setEntryEnabled"],
  companionAvatarService: ["update"],
  companionDeletionService: ["delete"],
  newCompanionProvisioner: ["create"],
  newChatProvisioner: ["create"],
  // `chatSelectProvisioner` is deliberately absent from this table: that call IS the switch, so it is
  // forwarded below without admitting a use on the lane it replaces (a use there would wait for itself).
  // Lane-bound like the services above: a turn-level Chat switch replaces the mounted lease, and with it
  // the handle projection every branch is cut through.
  chatForkService: ["fork"],
  chatImportService: ["importChat"],
  personaService: ["read", "update"],
  scenarioService: ["read", "update"],
  greetingService: ["read", "update"],
  stCardImportService: ["import", "read", "recordReview", "readReview"],
  stCardImportHistoryService: ["list"],
  modelProfileStore: ["read", "update"],
  playerPreferenceStore: ["read", "update"],
});

/**
 * Admits one use of whichever lane is current when the request arrives: every member below that reaches a
 * lane-owned service does so through this, so a Chat switch closes that lane only after the last reader
 * returns from it.
 */
type LaneUse = <T>(label: string, read: (lane: ChatLane) => Promise<T>) => Promise<T>;

/**
 * The stable management-options projection the composed shell mounts once. Each
 * member resolves to the lane that is current when its route runs, so a
 * turn-level Chat switch replaces every thread-scoped service while the shell's
 * delegated dispatcher stays exactly where it was.
 */
function createStableManagementOptions(
  current: () => ChatLane,
  withLane: LaneUse,
): Omit<TavernManagementDelegatedOptions, "capability"> {
  const laneOptions = (): Record<string, unknown> => current().management as unknown as Record<string, unknown>;
  const sample = laneOptions();
  const stable: Record<string, unknown> = { profile: sample.profile };
  for (const [serviceName, methods] of Object.entries(LANE_SERVICE_METHODS)) {
    if (!(serviceName in sample)) continue;
    const forwarded: Record<string, unknown> = {};
    for (const method of methods) {
      const member = (laneOptions()[serviceName] as Record<string, unknown> | undefined)?.[method];
      if (typeof member !== "function") continue;
      forwarded[method] = (...args: unknown[]) =>
        withLane(`management.${serviceName}.${method}`, (lane) =>
          Promise.resolve(
            (
              (lane.management as unknown as Record<string, Record<string, (...callArgs: unknown[]) => unknown>>)[
                serviceName
              ] as Record<string, (...callArgs: unknown[]) => unknown>
            )[method]!(...args),
          ),
        );
    }
    stable[serviceName] = Object.freeze(forwarded);
  }
  // Chat selection: the one management call that is not a read of the lane it arrives on. The Host
  // already committed the successor mount by the time this returns, and the lane swap follows it, so a
  // use admitted here would be a use the fence waits for while the same call waits for the fence.
  if (typeof sample.chatSelectProvisioner === "object")
    stable.chatSelectProvisioner = Object.freeze({
      select: (command: SelectChatCommandV1) => current().management.chatSelectProvisioner!.select(command),
    });
  if (typeof sample.confirmStCardImport === "function")
    stable.confirmStCardImport = (importId: string) =>
      withLane("management.confirmStCardImport", (lane) => lane.management.confirmStCardImport!(importId));
  // The activation route takes a PER-REQUEST context (the Game read needs the request's own
  // authenticated session), so it is forwarded with both arguments rather than through the
  // argument-less method table above - a generic forward would silently drop the session and
  // leave the service unable to prove no game is running.
  if (typeof sample.companionActivationService === "object")
    stable.companionActivationService = Object.freeze({
      activate: (handle: string, context?: unknown) =>
        withLane("management.companionActivationService.activate", (lane) =>
          Promise.resolve(
            (
              (lane.management as unknown as Record<string, unknown>).companionActivationService as {
                activate(handle: string, context?: unknown): Promise<unknown>;
              }
            ).activate(handle, context),
          ),
        ),
    });
  // These two reach the Host and the Game projection rather than a lane-owned service, so they are
  // forwarded as they are: the lane's fence never closes either of them.
  if (typeof sample.readGameState === "function")
    stable.readGameState = (context: { csrfToken: string; browserSessionExpiresAtMs: number }) =>
      (current().management as unknown as Record<string, any>).readGameState(context);
  if (typeof sample.listVoiceOutputDevices === "function")
    stable.listVoiceOutputDevices = () => current().management.listVoiceOutputDevices!();
  if (typeof sample.listVoiceInputDevices === "function")
    stable.listVoiceInputDevices = () =>
      (current().management as unknown as Record<string, () => Promise<readonly TavernVoiceInputDeviceV1[]>>)
        .listVoiceInputDevices!();
  if (typeof sample.voicePlaybackRegistry === "object" && sample.voicePlaybackRegistry !== null)
    stable.voicePlaybackRegistry = sample.voicePlaybackRegistry;
  return Object.freeze(stable) as Omit<TavernManagementDelegatedOptions, "capability">;
}

/**
 * The one Tavern-management surface the management browser root serves. The
 * composed surface contract fixes this exact identity, so the declaration
 * lives here rather than in an operator-, bootstrap-, or browser-selected
 * input. Exported so a gate can hold this exact declaration against the
 * dispatcher's canonical groups without mounting the surface.
 */
export function composeTavernManagementProfile(): ComposedTavernProfile {
  return composeTavernProfile({
    profileId: "gamebuddy.tavern-management.chat-list-title",
    releaseTier: "tavern_management",
    routeIds: [
      "bootstrap",
      "state.read",
      "draft.read",
      "draft.save",
      "draft.discard",
      "chat.list",
      "chat.rename",
      "memory.read",
      "memory.mutate",
      "world-info.read",
      "world-info.bind",
      "settings.voice.read",
      "settings.voice.consent",
      "settings.voice.devices",
      "settings.voice.providers.read",
      "settings.voice.providers.update",
      "settings.voice.providers.test",
      "voice.playback.open",
      "voice.playback.stream",
      "voice.playback.observe",
      "settings.language.read",
      "settings.language.update",
      "settings.delivery.read",
      "settings.delivery.update",
      "settings.sampler.read",
      "settings.sampler.update",
      "settings.game-prompt.read",
      "settings.game-prompt.update",
      "settings.appearance.read",
      "settings.appearance.update",
      "settings.brand-icon.read",
      "settings.brand-icon.update",
      "settings.embedding.read",
      "settings.embedding.update",
      "settings.memory-collection.read",
      "settings.memory-collection.update",
      "settings.memory-curate.read",
      "settings.memory-curate.update",
      "memory.curate",
      "settings.ui-language.read",
      "settings.ui-language.update",
      "settings.connection.read",
      "settings.connection.create",
      "settings.connection.test",
      "settings.connection.activate",
      "settings.connection.model",
      "settings.connection.remove",
      "settings.profiles.read",
      "settings.profiles.update",
      "companion.list",
      "companion.worldbook.read",
      "companion.worldbook.update",
      "companion.create",
      "persona.read",
      "persona.update",
      "scenario.read",
      "scenario.update",
      "greeting.read",
      "greeting.update",
      "chat.archive",
      "chat.restore",
      "chat.trash",
      "character.voice.read",
      "character.voice.update",
      "character.examples.read",
      "character.examples.update",
      "character.habits.read",
      "character.habits.update",
      "character.import.stage",
      "character.import.read",
      "character.import.review",
      "character.import.confirm",
      "character.import.history",
      // The optional new-chat opening variant is declared after every other
      // group, in the dispatcher's own canonical group order.
      "chat.opening",
      // New Chat follows the opening choice in that same canonical order.
      "chat.create",
      // Chat selection (ADR 0009) follows New Chat: choosing an existing Chat the
      // next runtime start mounts.
      "chat.select",
      // Branching the conversation from one message follows Chat selection: the one route that
      // MINTS a second Chat and leaves this one exactly as the player is reading it.
      "chat.fork",
      // The managed World Info library's authoring surface follows the last group in
      // the dispatcher's own canonical order.
      "world-info.detail",
      "world-info.create",
      "world-info.update",
      "world-info.delete",
      // The read-only character inspector appends after the World Info authoring
      // group, in that same canonical order.
      "companion.profile.read",
      // The card export follows the inspector: a read-only projection of one roster
      // companion's own records into a standard Tavern V3 card.
      "companion.card.export",
      // The player's own picture for a roster companion follows the card export in that
      // same canonical order: the one write in this group, and the one that takes a
      // hand-made companion off the monogram.
      "companion.avatar.update",
      // Removing a roster companion for good follows the avatar group in that same
      // canonical order: the one irreversible operation this surface can offer.
      "companion.delete",
      // Choosing which companion this installation plays follows the deletion in that same
      // canonical order. It records the choice; the launcher performs the switch at the next
      // launch, so the surface can show "chosen for next launch" and mean it.
      "companion.activate",
      // Lorebook import follows the companion group in that same canonical order: the route
      // that serves the managed library's existing importer to the player.
      "world-info.import",
      // The export that closes the loop follows it: one library item written back as the external
      // lorebook file the import above reads.
      "world-info.export",
      // The Chat transcript export is last in that same order: one Chat's own transcript as a
      // SillyTavern chat file.
      "chat.export",
      // The whole-profile backup appends after it in the same canonical order: every declared
      // durable authority as one archive the player keeps.
      "profile.backup.export",
      // The restore half of that same archive: a saved backup the player carries back in, staged for
      // the next Host start.
      "profile.backup.import",
      // The preset readout appends last: the assembly's own reading of every preset the store holds,
      // which the Preset panel reads on mount instead of a route nothing served.
      "presets.read",
      "presets.import",
      "presets.export",
      "presets.delete",
      "presets.bind",
      "presets.entry.set-enabled",
    ],
    operationIds: [
      "draft.save",
      "draft.discard",
      "chat.rename",
      "memory.mutate",
      "world-info.bind",
      "settings.voice.read",
      "settings.voice.consent",
      "settings.voice.devices",
      "settings.voice.providers.read",
      "settings.voice.providers.update",
      "settings.voice.providers.test",
      "voice.playback.open",
      "voice.playback.stream",
      "voice.playback.observe",
      "settings.language.read",
      "settings.language.update",
      "settings.delivery.read",
      "settings.delivery.update",
      "settings.sampler.read",
      "settings.sampler.update",
      "settings.game-prompt.read",
      "settings.game-prompt.update",
      "settings.appearance.read",
      "settings.appearance.update",
      "settings.brand-icon.read",
      "settings.brand-icon.update",
      "settings.embedding.read",
      "settings.embedding.update",
      "settings.memory-collection.read",
      "settings.memory-collection.update",
      "settings.memory-curate.read",
      "settings.memory-curate.update",
      "memory.curate",
      "settings.ui-language.read",
      "settings.ui-language.update",
      "settings.connection.read",
      "settings.connection.create",
      "settings.connection.test",
      "settings.connection.activate",
      "settings.connection.model",
      "settings.connection.remove",
      "settings.profiles.read",
      "settings.profiles.update",
      "companion.list",
      "companion.worldbook.read",
      "companion.worldbook.update",
      "companion.create",
      "persona.read",
      "persona.update",
      "scenario.read",
      "scenario.update",
      "greeting.read",
      "greeting.update",
      "chat.archive",
      "chat.restore",
      "chat.trash",
      "character.voice.read",
      "character.voice.update",
      "character.examples.read",
      "character.examples.update",
      "character.habits.read",
      "character.habits.update",
      "character.import.stage",
      "character.import.read",
      "character.import.review",
      "character.import.confirm",
      "character.import.history",
      "chat.opening",
      "chat.create",
      "chat.select",
      "world-info.detail",
      "world-info.create",
      "world-info.update",
      "world-info.delete",
      "companion.profile.read",
      "companion.card.export",
      "companion.avatar.update",
      "companion.delete",
      "companion.activate",
    ],
    // A mounted Memory route is paired with the Memory navigation item; the
    // item only projects `available` after the exact-bound read succeeds. The
    // characters item is paired with the companion library routes.
    navigationItemIds: [...TAVERN_NAVIGATION_ITEM_IDS_V1],
  });
}

/**
 * The one bounded vocabulary a failed New Chat may report: a durable storage
 * failure stays a storage failure, and nothing else escapes as a second
 * invented code. The dispatcher's own `problemFor` maps these to
 * `storage_unavailable` / `runtime_unavailable`.
 */
function chatCreationFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  // A companion record the library itself writes, but cannot read back, is a
  // data-integrity fact with its own bounded code. Mapping it to the runtime
  // outage code would answer a retryable 503 for something retrying cannot fix.
  if (isTavernArtifactUnreadable(error)) return "chat_management_companion_unreadable";
  if (/storage|sqlite|eio|enoent/i.test(message)) return "chat_management_storage_unavailable";
  return "chat_management_service_unavailable";
}

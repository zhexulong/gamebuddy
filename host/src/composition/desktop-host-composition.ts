import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildDesktopHostExitReason,
  runDesktopHostReclamation,
  type DesktopHostExitReason,
  type DesktopHostReclamationOperation,
  type DesktopHostReclamationStep,
} from "./desktop-host-reclamation.js";
import {
  createChatSemanticFacadeFromSharedAuthority,
  type ConstructedUnmountedChatSemanticFacade,
} from "../continuity-semantic-deployment-composition/continuity-semantic-chat-facade.internal.js";
import {
  abortMountedTurnThroughCancelSeam,
  createSharedSemanticProductionAuthorityFromDeploymentManifest,
} from "../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import type { HostDeploymentManifest } from "../deployment-manifest.js";
import { installStardewActionPolicyCatalogue } from "./stardew/stardew-action-policy-install.js";
import { createChatEventStream } from "../tavern/chat-event-stream.js";
import type { VoiceSurfaceReader } from "../tavern/reference-pipeline-state.js";
import type { TavernVoiceInputDeviceV1 } from "../tavern/browser-contract/index.js";
import {
  startChatOnlyPresentationAdmission,
  startDesktopPresentationAdmission,
  startTavernManagementPresentationAdmission,
  type DesktopPresentationAdmission,
} from "./desktop-presentation-admission-owner.js";
import type { ChatVoiceSpeechPublisher } from "../voice.js";
import type { DesktopVoiceIngress } from "../voice-ingress.js";
import {
  createVoicePlaybackCapabilityRegistry,
  type VoicePlaybackCapabilityRegistry,
} from "../voice-playback-bridge.js";
import {
  createCompanionSessionReflectionChild,
  runPendingCompanionReflectionBesideShell,
} from "./companion-session-reflection.js";
import {
  ensureCompanionGameModDeployed,
  type CompanionGameModDeploymentOutcome,
} from "../stardew-game-install/desktop-entry-mod-deployment.js";
import { resolveRuntimePaths } from "../runtime-identity.js";
import { PlayerLaunchedCompanionSessionService } from "../player-launched-companion-session.js";
import {
  playerLaunchedDiscoveryPath,
  startPlayerLaunchedCompanionPipeServer,
} from "../player-launched-companion-pipe-server.js";
import { createPlayerLaunchedCompanionTarget } from "./stardew/player-launched-companion-target.js";
import { createPlayerLaunchedGamePresentation } from "./stardew/player-launched-game-presentation.js";
import { createStardewBrowserSettings } from "./stardew/browser/settings.js";
import { readPlayerLaunchedInstallationLocator } from "./stardew/player-launched-installation-registration.js";

declare const desktopRootLayoutCapabilityBrand: unique symbol;
/** Opaque capability minted only after bootstrap root/layout validation. */
export type DesktopRootLayoutCapability = object & {
  readonly [desktopRootLayoutCapabilityBrand]: true;
};

/**
 * Generic desktop composition surface; game-specific Guardian seams stay closure-private.
 * `close()` reports the named per-step reclamation outcome instead of a bare
 * rejection, so a launch that could not fully reclaim is visible to its caller
 * and to the diagnostic it leaves behind.
 */
export type DesktopPrivateHostComposition = Readonly<{
  close(): Promise<DesktopHostExitReason>;
}>;

/**
 * One composition child under its reclamation step name. The order the children
 * are registered in is the reverse order they close in.
 */
export type DesktopHostCompositionChild = Readonly<{
  step: DesktopHostReclamationStep;
  close(): Promise<void>;
}>;

/**
 * The composed product surface the Host-owned formal entry seam selects. The
 * chat-only and management variants assemble the Chat surface alone and never
 * construct a Stardew coordinator; the composed-reference-game variant adds
 * the Game child. The default keeps the Game surface for the existing desktop
 * entry, which supplies no explicit selection.
 */
export type DesktopHostSurface = "composed-reference-game" | "chat-only" | "management";

/** Explicit product input supplied by the Host-owned formal entry seam. */
export type DesktopHostAssemblyInput = Readonly<{
  manifest: HostDeploymentManifest;
  /** Composed surface selection; defaults to the composed reference-game surface. */
  surface?: DesktopHostSurface;
  /**
   * Chat-gate marker nonce digest (never a secret) for the narrative-gate
   * provider-boundary contract; supplied only when the bootstrap caller runs that gate.
   */
  tavernNarrativeGateNonceSha256?: string;
  /**
   * Host-owned one-shot publication of the composed surface launch URL after
   * the presentation admission started. The Desktop launcher consumes it as the
   * gate readiness fact; the URL never enters the composition facade.
   */
  publishLaunchUrl?: (launchUrl: string) => void;
  /**
   * Host-owned publication of the presentation admission's renewal bootstrap token issuer.
   * The Desktop launcher consumes it through the private renewal control pipe; the
   * issuer itself never enters the composition facade.
   */
  publishRenewalBootstrapTokenIssuer?: (issue: (options?: Readonly<{ ttlMs?: number }>) => string) => void;
  /**
   * Optional Voice surface reader (from a healthy local Voice client). When
   * supplied, the reference Chat facade projects the additive v1 snapshot
   * `voice` field so the browser mic icon lights up; absent => no mic icon.
   */
  voiceSurface?: VoiceSurfaceReader;
  /**
   * Optional Host-owned Voice ingress bridge (same Voice client). When supplied,
   * the mounted Chat lane bootstraps and polls the Voice session, routes final
   * transcripts through the draft-aware Chat submission policy, and publishes
   * bounded transient partial/ASR failure events.
   */
  voiceIngress?: DesktopVoiceIngress;
  /**
   * Host-owned streaming speech sink (same Voice client). When supplied, the
   * Chat presentation feeds LLM deltas to the Voice Gateway v2 lane so the
   * companion reads aloud while it generates. Absent => text-only.
   */
  speechSink?: ChatVoiceSpeechPublisher;
  /**
   * Read-only Voice output endpoint enumeration (same Voice client). When
   * supplied, the Tavern-management settings surface can list physical output
   * endpoints; absent => the Windows default selection only.
   */
  listVoiceOutputDevices?: () => Promise<readonly Readonly<{ id: string; name: string }>[]>;
  /** Shared WebView2 same-origin playback bridge registry populated by the Voice bridge. */
  voicePlaybackRegistry?: VoicePlaybackCapabilityRegistry;
  /**
   * Optional read-only Voice input endpoint enumeration (same Voice client). When
   * supplied, the Tavern-management settings surface can list capture input
   * endpoints; absent => the settings surface offers no fabricated device list.
   */
  listVoiceInputDevices?: () => Promise<readonly TavernVoiceInputDeviceV1[]>;
  /** The real operational diagnostics directory supplied by the Host bootstrap. */
  diagnosticsDir?: string;
}>;

/**
 * One announced launch preparation: the stage token the launcher prints as its last stage,
 * and the bounded outcome that stage reached. Both are the wire's own token shape, so the
 * wire can publish a preparation the composition root performed without knowing what it is.
 */
export type DesktopHostLaunchPreparation = Readonly<{
  stage: string;
  outcome: CompanionGameModDeploymentOutcome;
}>;

/**
 * The stage every launch preparation announces, and the base of every outcome token the
 * deployment reports (`companion-mod-installed`, `companion-mod-current`, ...). The outcome
 * vocabulary belongs to the deployment module; naming the stage here is what keeps the two
 * from drifting apart silently.
 */
const COMPANION_MOD_STAGE = "companion-mod";

// THE KERNEL'S ACTION-POLICY SLOT IS FILLED HERE, once, before any surface is assembled. The QUESTIONS - which actions
// this build can mount, which of them are expression rather than work, whether a plan-builder surface keeps a flat tool
// for one - belong to the kernel (`host/src/action-policy/`), and the ANSWERS belong to the game this generation
// selects. The install itself lives in `composition/stardew/stardew-action-policy-install.ts`, the one layer allowed to
// bind both sides; this file states it because every surface it assembles reaches the kernel's questions and none of
// them resolves the slot itself.
//
// It is stated at module scope because every surface this file assembles - Chat-only and management included - reaches
// the kernel's questions through the mounted Chat lane or the Game adapter.
installStardewActionPolicyCatalogue();

/**
 * What a launch of this generation performs before the Host composition is built: the
 * player's own installation is brought to the content this generation ships, and the step
 * never rejects, so a player whose game is missing, locked or several still gets the app.
 *
 * It is declared and performed here, not by the bootstrap wire, because this is game
 * assembly: the composition root is the one layer that knows which adapter it selects, and
 * the wire is the one layer that must not (`bootstrap/** -/→ any game, Mod, action or game
 * recipe`, `host/src/composition/README.md`). The wire receives the two bounded tokens and
 * publishes them on its own status channel; it never learns which installation, which game
 * or which Mod they are about.
 */
export async function prepareDesktopHostLaunch(
  artifactRoot: string,
  manifest: HostDeploymentManifest,
): Promise<DesktopHostLaunchPreparation> {
  return Object.freeze({
    stage: COMPANION_MOD_STAGE,
    outcome: await ensureCompanionGameModDeployed(artifactRoot, {
      readRegisteredLocator: () => readPlayerLaunchedInstallationLocator(manifest.runtimeRoot),
    }),
  });
}

/**
 * Builds the one long-lived Desktop Host product composition. The returned
 * facade deliberately exposes only lifecycle; all semantic, Chat, Stardew, and
 * presentation owners remain in this closure. Chat and Game are independent
 * composition children sharing one semantic authority; neither surface owns,
 * pauses, or closes the other, and the presentation admission owner serves the
 * composed browser surface over both without becoming a third authority.
 */
function diagnosticsDirOption(dir: string | undefined): Readonly<{ diagnosticsDir?: string }> {
  return dir === undefined ? {} : { diagnosticsDir: dir };
}

function voicePresentationAdmissionOptions(
  input: DesktopHostAssemblyInput,
  voicePlaybackRegistry: VoicePlaybackCapabilityRegistry,
) {
  return {
    voicePlaybackRegistry,
    ...(input.voiceSurface === undefined ? {} : { voiceSurface: input.voiceSurface }),
    ...(input.speechSink === undefined ? {} : { speechSink: input.speechSink }),
    ...(input.voiceIngress === undefined ? {} : { voiceIngress: input.voiceIngress }),
    ...(input.listVoiceOutputDevices === undefined ? {} : { listVoiceOutputDevices: input.listVoiceOutputDevices }),
    ...(input.listVoiceInputDevices === undefined ? {} : { listVoiceInputDevices: input.listVoiceInputDevices }),
  };
}

function publishPresentationAdmissionRenewal(
  input: DesktopHostAssemblyInput,
  presentation: Readonly<{ issueRenewalBootstrapToken(options?: Readonly<{ ttlMs?: number }>): string }>,
): void {
  input.publishRenewalBootstrapTokenIssuer?.(presentation.issueRenewalBootstrapToken);
}

function bindStardewGameSettings(
  presentation: ReturnType<typeof createPlayerLaunchedGamePresentation>,
): ReturnType<typeof createStardewBrowserSettings> {
  const settingsSink = presentation.lifecycleActivationBindingSink;
  if (settingsSink.readPlayerSettings === undefined || settingsSink.updatePlayerSettings === undefined) {
    throw new Error("stardew_browser_settings_seam_missing");
  }
  return createStardewBrowserSettings({
    readPlayerSettings: settingsSink.readPlayerSettings.bind(settingsSink),
    updatePlayerSettings: settingsSink.updatePlayerSettings.bind(settingsSink),
  });
}

export async function createDesktopProductComposition(
  rootLayoutCapability: DesktopRootLayoutCapability,
  input: DesktopHostAssemblyInput,
): Promise<DesktopPrivateHostComposition> {
  const voicePlaybackRegistry = input.voicePlaybackRegistry ?? createVoicePlaybackCapabilityRegistry();
  const voiceAdmissionOptions = voicePresentationAdmissionOptions(input, voicePlaybackRegistry);
  let shared: Awaited<ReturnType<typeof createSharedSemanticProductionAuthorityFromDeploymentManifest>> | undefined;
  let chatFacade: ConstructedUnmountedChatSemanticFacade | undefined;
  let chatRuntime: { close(): Promise<void> } | undefined;
  let presentationAdmission: DesktopPresentationAdmission | undefined;
  let playerLaunchedServiceClose: (() => Promise<void>) | undefined;
  try {
    const mountOptions =
      input.tavernNarrativeGateNonceSha256 === undefined
        ? undefined
        : Object.freeze({ tavernNarrativeGateNonceSha256: input.tavernNarrativeGateNonceSha256 });
    shared = await createSharedSemanticProductionAuthorityFromDeploymentManifest(
      input.manifest,
      ...(mountOptions === undefined ? [] : [mountOptions]),
    );
    // The mounted Chat runtime is a sibling composition child of the Stardew
    // lifecycle owner over the same shared semantic authority. The reference
    // facade entry keeps the lease after the coordinator; here it starts before
    // the coordinator so a coordinator construction failure still drains the
    // Chat child alongside the shared owner.
    const mountedFacade = await createChatSemanticFacadeFromSharedAuthority(shared.chat);
    chatFacade = mountedFacade;
    const mountedLease = await mountedFacade.startMountedChatRuntime();
    chatRuntime = Object.freeze({
      close: async () => {
        // Mirrors the reference entry's Chat lane: the mounted runtime authority
        // closes first, then the facade drains its Chat runtime projection.
        //
        // The turn this runtime is generating is ended before the lane is released, through the
        // same cancel seam an authenticated browser Stop uses. The presentation port closed before
        // this step, so that turn's stream has no reader left: waiting for it to finish would wait
        // on output nobody can see, and the lease's own close would hold the exit for as long as
        // the model keeps generating. The lane is released either way.
        try {
          await abortMountedTurnThroughCancelSeam(input.manifest, mountedLease, "host_exit");
        } finally {
          await mountedLease.close();
          await mountedFacade.close();
        }
      },
    });
    // E1: the chat-only and management surfaces are Chat-owned composition
    // variants. They assemble their Chat pipeline / management services over
    // the mounted Chat lane and the shared semantic authority, and never
    // construct the Stardew coordinator, guardian, or folder picker; the
    // composed-reference-game surface below keeps the Game child.
    // This module lives at `<artifact>/composition`, so the artifact root - the directory
    // that holds both `bootstrap` and `native` - is exactly one level up. It is derived
    // here, once, and shared by every surface below instead of being derived again where
    // a path is needed. A second derivation for the folder picker previously went two
    // levels up and therefore named the directory that contains the generation rather
    // than the generation, so the picker helper at
    // `<artifact>/native/windows-stardew-folder-picker/<rid>` was never found and every
    // launch ended in windows_stardew_folder_picker_unavailable.
    const hostArtifactRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const surface = input.surface ?? "composed-reference-game";
    const diagnosticsOption = diagnosticsDirOption(input.diagnosticsDir);
    if (surface === "chat-only" || surface === "management") {
      const variantInput = Object.freeze({
        manifest: input.manifest,
        hostArtifactRoot,
        bootstrapToken: randomBytes(32).toString("base64url"),
        eventStream: createChatEventStream(),
        lease: mountedLease,
        // ADR 0009 Chat selection: the management domains mount `chat.select`
        // over the same shared semantic authority the mounted Chat lane owns.
        chatSelection: shared.chat,
        // The retention route refuses a removal that would leave the next start with no Chat it
        // could mount, and that answer is the catalog's alone.
        chatCatalog: shared.catalog,
        ...diagnosticsOption,
      });
      presentationAdmission =
        surface === "chat-only"
          ? await startChatOnlyPresentationAdmission({
              ...variantInput,
              ...voiceAdmissionOptions,
            })
          : await startTavernManagementPresentationAdmission({
              ...variantInput,
              ...voiceAdmissionOptions,
            });
      // The composed surface is ready at the Host-owned seam: the launch URL is
      // published exactly once and never projects through the composition facade.
      input.publishLaunchUrl?.(presentationAdmission.launchUrl);
      publishPresentationAdmissionRenewal(input, presentationAdmission);
      // The shell is serving: the reflection an earlier exit deferred runs beside it, where its
      // output can still be read. Unawaited by construction - a launch never waits on a model
      // call - and every failure is answered as a bounded outcome of its own.
      runPendingCompanionReflectionBesideShell(input.manifest, mountedLease.chatSurfaceSessionId);
      // Children close in reverse registration order as the named reclamation steps:
      // stop admission and release the presentation port first, then drain the Chat
      // runtime, then release the shared semantic authority. No Game owner
      // participates in this surface.
      const sharedAuthorityChild = shared;
      const chatRuntimeChild = chatRuntime;
      const presentationChild = presentationAdmission;
      // One reflection on the session that just ended: the exit records that this root is owed one
      // (a single file write) and the next launch runs it beside the shell. Owner ruling E: reflection
      // is a session-end act here, not a cron task - Magic Context's own timer was measured never to
      // reach a tick inside a play session.
      const reflectionChild = createCompanionSessionReflectionChild(input.manifest, mountedLease.chatSurfaceSessionId);
      return createDesktopPrivateHostComposition(rootLayoutCapability, [
        { step: "release_shared_authority", close: () => sharedAuthorityChild.close() },
        { step: "reflect_session", close: () => reflectionChild.close() },
        { step: "drain_chat_runtime", close: () => chatRuntimeChild.close() },
        { step: "stop_admission", close: () => presentationChild.close() },
      ]);
    }
    const runtimePaths = resolveRuntimePaths(
      input.manifest.principal,
      input.manifest.runtimeRoot,
      mountedLease.chatSurfaceSessionId,
    );
    const sessionRoot = join(input.manifest.runtimeRoot, "player-launched-sessions");
    const target = createPlayerLaunchedCompanionTarget({
      manifest: input.manifest,
      artifactRoot: hostArtifactRoot,
      agentDir: runtimePaths.agentDir,
      identityProfilePath: resolveRuntimePaths(input.manifest.principal, input.manifest.runtimeRoot)
        .identityProfilePath,
      sessionRoot,
      game: shared.game,
    });
    const presentation = createPlayerLaunchedGamePresentation({
      manifest: input.manifest,
      artifactRoot: hostArtifactRoot,
      readState: target.readPresentationState,
      pushActionPolicy: target.pushPlayerActionPolicy,
    });
    const stardewGameSettings = bindStardewGameSettings(presentation);
    // The presentation admission child is the last sibling: it serves the
    // composed reference-game surface over the mounted Chat lane and the Game
    // projection, so it must drain before both of them close.
    presentationAdmission = await startDesktopPresentationAdmission({
      ...voiceAdmissionOptions,
      manifest: input.manifest,
      hostArtifactRoot: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
      bootstrapToken: randomBytes(32).toString("base64url"),
      eventStream: createChatEventStream(),
      lease: mountedLease,
      presentation,
      gameSettings: stardewGameSettings,
      chatSelection: shared.chat,
      chatCatalog: shared.catalog,
      ...diagnosticsOption,
    });
    // The composed reference-game surface is ready at the Host-owned seam; the
    // launch URL is published exactly once and never projects through the
    // composition facade.
    input.publishLaunchUrl?.(presentationAdmission.launchUrl);
    publishPresentationAdmissionRenewal(input, presentationAdmission);
    // The shell is serving: the reflection an earlier exit deferred runs beside it, where its output
    // can still be read. Unawaited by construction, and every failure is a bounded outcome of its own.
    runPendingCompanionReflectionBesideShell(input.manifest, mountedLease.chatSurfaceSessionId);
    const service = new PlayerLaunchedCompanionSessionService({ sessionRoot, target });
    try {
      const pipeServer = await startPlayerLaunchedCompanionPipeServer(service, {
        discoveryPath: playerLaunchedDiscoveryPath(input.manifest.runtimeRoot),
      });
      playerLaunchedServiceClose = async () => {
        try {
          await pipeServer.close();
        } finally {
          await service.close();
        }
      };
    } catch {
      await service.close().catch(() => undefined);
    }
    const closePlayerLaunchedService = async (): Promise<void> => {
      const closeService = playerLaunchedServiceClose;
      playerLaunchedServiceClose = undefined;
      if (closeService !== undefined) await closeService();
    };
    // Children close in reverse registration order as the named reclamation steps:
    // stop admission and release the presentation port first; then drain the Chat
    // runtime; then stop the player-launched companion service and its AI client;
    // then release the shared semantic authority. This matches the reference entry's
    // server -> facade -> coordinator -> shared order.
    const sharedAuthorityChild = shared;
    const chatRuntimeChild = chatRuntime;
    const presentationChild = presentationAdmission;
    const reflectionChild = createCompanionSessionReflectionChild(input.manifest, mountedLease.chatSurfaceSessionId);
    return createDesktopPrivateHostComposition(rootLayoutCapability, [
      { step: "release_shared_authority", close: () => sharedAuthorityChild.close() },
      { step: "reflect_session", close: () => reflectionChild.close() },
      { step: "drain_game_lifecycle", close: closePlayerLaunchedService },
      { step: "drain_chat_runtime", close: () => chatRuntimeChild.close() },
      { step: "stop_admission", close: () => presentationChild.close() },
    ]);
  } catch (error) {
    try {
      await presentationAdmission?.close();
    } catch {
      // Preserve the product construction failure.
    }
    try {
      if (chatRuntime !== undefined) await chatRuntime.close();
      else await chatFacade?.close();
    } catch {
      // Preserve the product construction failure.
    }
    try {
      const closeService = playerLaunchedServiceClose;
      playerLaunchedServiceClose = undefined;
      if (closeService !== undefined) await closeService();
    } catch {
      // Preserve the product construction failure.
    }
    try {
      await shared?.close();
    } catch {
      // Preserve the product construction failure.
    }
    throw error;
  }
}

/**
 * Retains the verified root/layout capability until the host lifecycle closes.
 * It is never exposed to product or browser consumers.
 *
 * `close()` runs the declared reclamation steps in the order the children are
 * registered (reverse of registration). It resolves with the named per-step
 * outcome rather than rejecting, so a partial reclamation is a reported fact
 * the caller can act on instead of an error that hides which step failed.
 */
export function createDesktopPrivateHostComposition(
  rootLayoutCapability: DesktopRootLayoutCapability,
  children: readonly DesktopHostCompositionChild[] = [],
): DesktopPrivateHostComposition {
  let retainedRootLayoutCapability: DesktopRootLayoutCapability | undefined = rootLayoutCapability;
  let compositionClosePromise: Promise<DesktopHostExitReason> | undefined;
  return Object.freeze({
    close: () => (compositionClosePromise ??= closeComposition()),
  });

  async function closeComposition(): Promise<DesktopHostExitReason> {
    const operations: DesktopHostReclamationOperation[] = [...children]
      .reverse()
      .map((child) => ({ step: child.step, close: () => child.close() }));
    const outcomes = await runDesktopHostReclamation(operations);
    // Keep the capability captured until every child has fully closed; it is not projected.
    void retainedRootLayoutCapability;
    retainedRootLayoutCapability = undefined;
    return buildDesktopHostExitReason(outcomes);
  }
}

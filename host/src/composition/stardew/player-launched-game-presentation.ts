import {
  consumeComposedReferenceGameBrowserLifecycleActivationAdmission,
  type ComposedReferenceGameBrowserLifecycleActivationAdmission,
  type ComposedReferenceGameBrowserLifecycleActivationIssuer,
} from "../../composed-reference-game-browser.js";
import {
  composeGameProfile,
  type StardewPlayerSettingsCommandV1,
  type StardewPlayerSettingsV1,
} from "../../game-browser-contract/index.js";
import { createGameBrowserStateProvider } from "../../game-browser/game-browser-state-provider.js";
import { createGameEventStream } from "../../game-browser/game-event-stream.js";
import type { GamePresentationProjection } from "../../integration-catalog.js";
import { STARDEW_ACTION_FAMILIES } from "../../games/stardew/stardew-action-families.js";
import {
  projectStardewModActionPolicy,
  projectStardewModActionPolicyFrame,
} from "../../games/stardew/stardew-mod-action-policy-projection.js";
import {
  StardewPlayerSettingsStore,
  type StardewPlayerSettings,
  type StardewPlayerSettingsUpdate,
} from "../../games/stardew/stardew-player-settings.js";
import type { FarmhandActionPolicyRequest } from "../../games/stardew/bridge/protocol.js";
import type {
  StardewGameSurfaceActionAuthorityReader,
  StardewGameSurfaceAttachmentReader,
  StardewGameSurfaceCapabilityReader,
  StardewGameSurfaceInstallationReader,
  StardewGameSurfaceLaunchReadinessReader,
  StardewGameSurfaceWorldBindingReader,
} from "../../game-browser/game-surface-reader-types.js";
import type {
  StardewRoleLifecycleReader,
  StardewRoleLifecycleView,
} from "../../games/stardew/stardew-role-lifecycle-view.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import type { PlayerLaunchedRuntimePresentationState } from "./player-launched-companion-target.js";
import {
  createPlayerLaunchedInstallationOwner,
  type PlayerLaunchedInstallationOwnerSeams,
} from "./player-launched-installation-owner.js";
import { readPlayerLaunchedInstallationLocator } from "./player-launched-installation-registration.js";

export type PlayerLaunchedGamePresentationOptions = Readonly<{
  manifest: HostDeploymentManifest;
  artifactRoot: string;
  readState(): PlayerLaunchedRuntimePresentationState;
  pushActionPolicy?: (policy: FarmhandActionPolicyRequest) => boolean;
  installation?: PlayerLaunchedInstallationOwnerSeams;
}>;

export function createPlayerLaunchedGamePresentation(
  options: PlayerLaunchedGamePresentationOptions,
): GamePresentationProjection {
  const gameProfile = composeGameProfile({
    profileId: "gamebuddy.game.preview",
    releaseTier: "game_preview",
    operationIds: [
      "game.state.read",
      "game.installation.discovery.read",
      "game.installation.discovery.confirm",
      "game.installation.discovery.retry",
      "game.installation.discovery.cancel",
      "game.installation.discovery.manual_picker",
      "game.stardew.settings.read",
      "game.stardew.settings.update",
    ],
    navigationItemIds: ["game"],
  });
  const gameEventStream = createGameEventStream();
  const settingsStore = new StardewPlayerSettingsStore(options.manifest.runtimeRoot);
  const installationOwner = createPlayerLaunchedInstallationOwner({
    manifest: options.manifest,
    artifactRoot: options.artifactRoot,
    ...(options.installation === undefined ? {} : { seams: options.installation }),
  });
  let boundIssuer: ComposedReferenceGameBrowserLifecycleActivationIssuer | undefined;

  const lifecycleReader: StardewRoleLifecycleReader = Object.freeze({
    async readRoleLifecycleView(): Promise<StardewRoleLifecycleView> {
      const state = options.readState();
      const playerHost: StardewRoleLifecycleView["playerHost"] = state.attached
        ? Object.freeze({
            state: "authenticated",
            ownership: "player_external",
            compatibility: "compatible_unverified",
            attachmentAllowed: true,
          })
        : state.phase === "failed"
          ? Object.freeze({ state: "unavailable", ownership: "player_external" })
          : Object.freeze({ state: "unknown", ownership: "player_external" });
      return Object.freeze({
        schemaVersion: 1,
        playerHost,
        aiClient: Object.freeze({ state: "stopped", ownership: "gamebuddy_direct_spawn" }),
      });
    },
  });

  const attachmentReader: StardewGameSurfaceAttachmentReader = Object.freeze({
    readAttachmentView() {
      const state = options.readState();
      return Object.freeze({
        status: state.attached ? "attached" : "none",
        generation: state.generation,
        connectionStatus: state.connectionStatus,
      });
    },
    readAttachmentCabinView() {
      return null;
    },
  });

  const launchReadinessReader: StardewGameSurfaceLaunchReadinessReader = Object.freeze({
    readLaunchReadinessView() {
      const state = options.readState();
      return Object.freeze({
        generation: state.generation,
        status: state.attached ? "ready" : "none",
        playerHostExitCode: null,
      });
    },
  });

  const installationReader: StardewGameSurfaceInstallationReader = Object.freeze({
    async readInstallationView(): Promise<"registered" | "absent"> {
      return (await readPlayerLaunchedInstallationLocator(options.manifest.runtimeRoot)) !== null
        ? "registered"
        : "absent";
    },
  });

  const actionAuthorityReader: StardewGameSurfaceActionAuthorityReader = Object.freeze({
    readActionAuthorityView() {
      return Object.freeze({ status: options.readState().actionAuthority });
    },
  });

  const capabilityReader: StardewGameSurfaceCapabilityReader = Object.freeze({
    readCapabilityView() {
      return options.readState().capability;
    },
  });

  const worldBindingReader: StardewGameSurfaceWorldBindingReader = Object.freeze({
    async readWorldBindingView() {
      const worldRef = options.readState().worldRef;
      return worldRef === null ? Object.freeze({ status: "none" }) : Object.freeze({ status: "bound", worldRef });
    },
  });

  const consumeSettingsAdmission = <T>(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    expectedOperation: "settings_read" | "settings_update",
    callback: () => T,
  ): T => {
    if (boundIssuer === undefined) throw new Error("stardew_settings_admission_issuer_unbound");
    const result = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
      boundIssuer,
      admission,
      expectedOperation,
      () => callback(),
    );
    if (result === undefined) throw new Error("stardew_settings_browser_admission_invalid");
    return result;
  };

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
    consumeSettingsAdmission(admission, "settings_read", async () => projectPlayerSettings(await settingsStore.read()));

  const updatePlayerSettings = async (
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    command: StardewPlayerSettingsCommandV1,
  ): Promise<StardewPlayerSettingsV1> =>
    await consumeSettingsAdmission(admission, "settings_update", async () => {
      const update: StardewPlayerSettingsUpdate = {
        deniedActionFamilies: [...command.deniedActionFamilies],
        advanceDayMinimumOnlineFarmers: command.advanceDayMinimumOnlineFarmers,
        ...(command.windowMode === undefined ? {} : { windowMode: command.windowMode }),
        ...(command.deniedActions === undefined ? {} : { deniedActions: [...command.deniedActions] }),
      };
      const saved = await settingsStore.update(command.expectedRevision, update);
      options.pushActionPolicy?.(projectStardewModActionPolicyFrame(projectStardewModActionPolicy(saved)));
      return projectPlayerSettings(saved);
    });

  const provider = createGameBrowserStateProvider(
    gameProfile,
    lifecycleReader,
    attachmentReader,
    launchReadinessReader,
    actionAuthorityReader,
    installationReader,
    worldBindingReader,
    capabilityReader,
    gameEventStream,
  );

  return Object.freeze({
    gameProfile,
    readGame: provider.readState,
    gameEventStream,
    lifecycleActivationBindingSink: Object.freeze({
      bindBrowserAdmissionIssuer: (issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer) => {
        boundIssuer = issuer;
        installationOwner.bindBrowserAdmissionIssuer(issuer);
      },
      gameDiscovery: installationOwner.gameDiscovery,
      readPlayerSettings,
      updatePlayerSettings,
    }),
    close: () => undefined,
  });
}

import { composeGameProfile } from "../../game-browser-contract/index.js";
import { createGameBrowserStateProvider } from "../../game-browser/game-browser-state-provider.js";
import { createGameEventStream } from "../../game-browser/game-event-stream.js";
import type { GamePresentationProjection } from "../../integration-catalog.js";
import type {
  StardewGameSurfaceActionAuthorityReader,
  StardewGameSurfaceAttachmentReader,
  StardewGameSurfaceCapabilityReader,
  StardewGameSurfaceInstallationReader,
  StardewGameSurfaceLaunchReadinessReader,
  StardewGameSurfaceWorldBindingReader,
} from "../../composition/stardew/stardew-production-lifecycle-coordinator.internal.js";
import { readStardewInstallationRegistration } from "../../games/stardew/stardew-installation-registration.internal.js";
import type {
  StardewRoleLifecycleReader,
  StardewRoleLifecycleView,
} from "../../games/stardew/stardew-role-lifecycle-facade.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import type { PlayerLaunchedRuntimePresentationState } from "./player-launched-companion-target.js";

export type PlayerLaunchedGamePresentationOptions = Readonly<{
  manifest: HostDeploymentManifest;
  readState(): PlayerLaunchedRuntimePresentationState;
}>;

export function createPlayerLaunchedGamePresentation(
  options: PlayerLaunchedGamePresentationOptions,
): GamePresentationProjection {
  const gameProfile = composeGameProfile({
    profileId: "gamebuddy.game.preview",
    releaseTier: "game_preview",
    operationIds: ["game.state.read"],
    navigationItemIds: ["game"],
  });
  const gameEventStream = createGameEventStream();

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
      const registration = await readStardewInstallationRegistration(options.manifest.runtimeRoot);
      return registration !== null && registration.state === "ready" && registration.locator !== null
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
      bindBrowserAdmissionIssuer: () => undefined,
    }),
    close: () => undefined,
  });
}

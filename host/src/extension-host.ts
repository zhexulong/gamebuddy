import type { HostDeploymentManifest } from "./deployment-manifest.js";
import type { DefaultCompanionPreset } from "./tavern/default-companion-preset.js";
import type { GamePresentationProjection } from "./integration-catalog.js";
import type { GameSettingsCapabilityV1 } from "./game-browser-contract/index.js";
import type { PlayerLaunchedCompanionTarget } from "./player-launched-companion-session.js";
import type {
  PlayerLaunchedCompanionTargetOptions,
  PlayerLaunchedOperationalGateRuntime,
  PlayerLaunchedRuntimePresentationState,
} from "./extensions/stardew/player-launched-companion-target.js";
import type { FarmhandActionPolicyRequest } from "./extensions/stardew/bridge/protocol.js";
import type { PlayerLaunchedGamePresentationOptions } from "./extensions/stardew/player-launched-game-presentation.js";
import type { StardewBrowserSettingsSeam } from "./extensions/stardew/browser/settings.js";
import type {
  PlayerLaunchedOperationalGate,
  PlayerLaunchedOperationalGateOptions,
} from "./extensions/stardew/player-launched-operational-gate.js";

/**
 * The neutral Host-side boundary to an optional game extension. Core composition
 * reaches a selected game only through this installed binding; the extension
 * supplies it from its own tree and no core production module imports the
 * extension's runtime.
 */
export type GameExtensionPlayerLaunchedTarget = PlayerLaunchedCompanionTarget &
  Readonly<{
    readPresentationState(): PlayerLaunchedRuntimePresentationState;
    waitForOperationalRuntime(signal?: AbortSignal): Promise<PlayerLaunchedOperationalGateRuntime>;
    pushPlayerActionPolicy(policy: FarmhandActionPolicyRequest): boolean;
  }>;

export type GameExtensionOperationalGateLease = PlayerLaunchedOperationalGateRuntime &
  Readonly<{
    close(): Promise<void>;
  }>;

export type GameExtensionLaunchPreparation = Readonly<{
  stage: string;
  outcome: string;
}>;

export type GameExtensionHostBinding = Readonly<{
  installActionPolicyCatalogue(): void;
  defaultCompanionPreset: DefaultCompanionPreset;
  prepareLaunch(artifactRoot: string, manifest: HostDeploymentManifest): Promise<GameExtensionLaunchPreparation>;
  readPlayerLaunchedInstallationLocator(runtimeRoot: string): Promise<string | null>;
  createPlayerLaunchedCompanionTarget(options: PlayerLaunchedCompanionTargetOptions): GameExtensionPlayerLaunchedTarget;
  createPlayerLaunchedGamePresentation(options: PlayerLaunchedGamePresentationOptions): GamePresentationProjection;
  createGameBrowserSettings(seam: StardewBrowserSettingsSeam): GameSettingsCapabilityV1;
  createPlayerLaunchedOperationalGate(
    options: PlayerLaunchedOperationalGateOptions,
  ): Promise<PlayerLaunchedOperationalGate>;
}>;

let installed: GameExtensionHostBinding | undefined;

export function installGameExtensionHostBinding(binding: GameExtensionHostBinding): void {
  if (binding === null || typeof binding !== "object") throw new Error("game_extension_host_binding_invalid");
  installed = binding;
}

export function optionalGameExtensionHostBinding(): GameExtensionHostBinding | undefined {
  return installed;
}

export function requireGameExtensionHostBinding(): GameExtensionHostBinding {
  if (installed === undefined) throw new Error("game_extension_unavailable");
  return installed;
}

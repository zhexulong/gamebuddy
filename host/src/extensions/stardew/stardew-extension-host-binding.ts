import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import { installGameExtensionHostBinding, type GameExtensionHostBinding } from "../../extension-host.js";
import { ensureCompanionGameModDeployed } from "../../stardew-game-install/desktop-entry-mod-deployment.js";
import { createStardewBrowserSettings } from "./browser/settings.js";
import { STARDEW_AMBER_COMPANION_PRESET } from "./default-companion-preset.js";
import { createPlayerLaunchedCompanionTarget } from "./player-launched-companion-target.js";
import { createPlayerLaunchedGamePresentation } from "./player-launched-game-presentation.js";
import { createPlayerLaunchedOperationalGate } from "./player-launched-operational-gate.js";
import { readPlayerLaunchedInstallationLocator } from "./player-launched-installation-registration.js";
import { installStardewActionPolicyCatalogue } from "./stardew-action-policy-install.js";

const COMPANION_MOD_STAGE = "companion-mod";

export const STARDEW_EXTENSION_HOST_BINDING: GameExtensionHostBinding = Object.freeze({
  installActionPolicyCatalogue: installStardewActionPolicyCatalogue,
  defaultCompanionPreset: STARDEW_AMBER_COMPANION_PRESET,
  prepareLaunch: async (artifactRoot: string, manifest: HostDeploymentManifest) =>
    Object.freeze({
      stage: COMPANION_MOD_STAGE,
      outcome: await ensureCompanionGameModDeployed(artifactRoot, {
        readRegisteredLocator: () => readPlayerLaunchedInstallationLocator(manifest.runtimeRoot),
      }),
    }),
  readPlayerLaunchedInstallationLocator,
  createPlayerLaunchedCompanionTarget,
  createPlayerLaunchedGamePresentation,
  createGameBrowserSettings: createStardewBrowserSettings,
  createPlayerLaunchedOperationalGate,
});

export function installStardewExtensionHostBinding(): void {
  installGameExtensionHostBinding(STARDEW_EXTENSION_HOST_BINDING);
}

export function installExtensionHostBinding(): void {
  installStardewExtensionHostBinding();
}

import { installGameExtensionHostBinding, type GameExtensionHostBinding } from "../../extension-host.js";
import { createStardewBrowserSettings } from "./browser/settings.js";
import { STARDEW_AMBER_COMPANION_PRESET } from "./default-companion-preset.js";
import { createPlayerLaunchedCompanionTarget } from "./player-launched-companion-target.js";
import { createPlayerLaunchedGamePresentation } from "./player-launched-game-presentation.js";
import { createPlayerLaunchedOperationalGate } from "./player-launched-operational-gate.js";
import { readPlayerLaunchedInstallationLocator } from "./player-launched-installation-registration.js";
import { installStardewActionPolicyCatalogue } from "./stardew-action-policy-install.js";

export const STARDEW_EXTENSION_HOST_BINDING: GameExtensionHostBinding = Object.freeze({
  installActionPolicyCatalogue: installStardewActionPolicyCatalogue,
  defaultCompanionPreset: STARDEW_AMBER_COMPANION_PRESET,
  readPlayerLaunchedInstallationLocator,
  createPlayerLaunchedCompanionTarget,
  createPlayerLaunchedGamePresentation,
  createGameBrowserSettings: createStardewBrowserSettings,
  createPlayerLaunchedOperationalGate,
});

export function installStardewExtensionHostBinding(): void {
  installGameExtensionHostBinding(STARDEW_EXTENSION_HOST_BINDING);
}

import {
  deployStardewCompanionMod,
  readStardewCompanionModPackage,
  type StardewCompanionModDeploymentFailure,
  type StardewCompanionModDeploymentInput,
  type StardewCompanionModDeploymentResult,
  type StardewCompanionModPackage,
} from "./deployment.js";
import { discoverStardewGameInstallation, type StardewGameInstallationResolution } from "./discovery.js";
import type { CompanionGameModDeploymentOutcome } from "../companion-mod-outcomes.generated.js";
export type { CompanionGameModDeploymentOutcome };

/** Exhaustive: a new deployment failure cannot be added without naming its token. */
const FAILURE_OUTCOMES: Readonly<Record<StardewCompanionModDeploymentFailure, CompanionGameModDeploymentOutcome>> =
  Object.freeze({
    game_installation_not_found: "companion-mod-game-installation-not-found",
    smapi_not_installed: "companion-mod-smapi-not-installed",
    mods_directory_missing: "companion-mod-mods-directory-missing",
    mods_directory_not_writable: "companion-mod-mods-directory-not-writable",
    existing_mod_version_requires_consent: "companion-mod-existing-mod-version-requires-consent",
    foreign_mod_present: "companion-mod-foreign-mod-present",
    installed_mod_manifest_unreadable: "companion-mod-installed-mod-manifest-unreadable",
    mod_package_invalid: "companion-mod-package-invalid",
    mod_deployment_incomplete: "companion-mod-deployment-incomplete",
  });

/**
 * The three seams this step runs on, defaulted to the production ones and
 * injectable for the same reason the discovery resolver takes its probe and its
 * metadata readers: every branch of the decision - no game, several games, an
 * absent directory, a different version, the shipped version - must be provable
 * on a machine that has no game installed.
 */
export type CompanionGameModDeploymentSeams = Readonly<{
  discover: () => Promise<StardewGameInstallationResolution>;
  readPackage: (artifactRoot: string) => Promise<StardewCompanionModPackage>;
  deploy: (input: StardewCompanionModDeploymentInput) => Promise<StardewCompanionModDeploymentResult>;
  /**
   * The player's durable installation choice, when one has been registered. A
   * registered folder is authoritative over fresh discovery: a launch deploys
   * into it even when discovery would otherwise have to ask the player to choose.
   */
  readRegisteredLocator?: () => Promise<string | null>;
}>;

/**
 * The one mapping from a deployment result to the token a caller publishes.
 *
 * Exported so the one-click mod-loader install can name the same outcome without a second
 * vocabulary: it deploys into the folder the player just made ready, and a player reading the
 * result must not see two different spellings of "the Mod is not there".
 */
export function companionModOutcomeFor(result: StardewCompanionModDeploymentResult): CompanionGameModDeploymentOutcome {
  if (result.kind === "failed") return FAILURE_OUTCOMES[result.failure];
  if (result.kind === "installed") return "companion-mod-installed";
  return result.kind === "updated" ? "companion-mod-updated" : "companion-mod-current";
}

/** Brings one exact installation folder's `Mods/GameBuddy` to the shipped package. Never rejects. */
export async function deployPublishedCompanionModTo(
  artifactRoot: string,
  installRoot: string,
  seams: Partial<Pick<CompanionGameModDeploymentSeams, "readPackage" | "deploy">> = {},
): Promise<CompanionGameModDeploymentOutcome> {
  try {
    const mod = await (seams.readPackage ?? readStardewCompanionModPackage)(artifactRoot);
    const result = await (seams.deploy ?? deployStardewCompanionMod)({
      installRoot,
      package: mod,
      allowReplaceDifferentVersion: true,
    });
    return companionModOutcomeFor(result);
  } catch {
    return "companion-mod-unavailable";
  }
}

/**
 * The desktop entry's pre-launch step: the player's registered installation, or
 * discovery when none is registered, has its `Mods/GameBuddy` directory brought
 * to the Mod package this generation ships.
 *
 * It never rejects, and it never returns a token without also being the only
 * statement of what happened: a player whose game is absent, installed several
 * times, locked, SMAPI-less or already current still gets the app, because no
 * outcome here is a startup failure. The one exception is deliberate - the Mod
 * directory of a *different* author is never touched.
 *
 * An installed copy of our own Mod is replaced when it does not match the shipped
 * package, including a different version: the player launched this generation, and
 * the game has to load the Mod that generation's Host speaks to. Consent by
 * inaction (refusing to touch our own stale directory) would leave exactly the
 * mismatch this step exists to prevent.
 */
export async function ensureCompanionGameModDeployed(
  artifactRoot: string,
  seams: Partial<CompanionGameModDeploymentSeams> = {},
): Promise<CompanionGameModDeploymentOutcome> {
  try {
    const registeredLocator = await seams.readRegisteredLocator?.();
    let installRoot: string;
    if (registeredLocator !== undefined && registeredLocator !== null) {
      installRoot = registeredLocator;
    } else {
      const resolution = await (seams.discover ?? discoverStardewGameInstallation)();
      if (resolution.kind === "not_found") return "companion-mod-game-not-found";
      // Several installed games are the player's one-time choice, and that choice is
      // the game lane's own admitted step; this step never guesses one of them.
      if (resolution.kind === "choice_required") return "companion-mod-choice-required";
      installRoot = resolution.installation.installRoot;
    }
    return await deployPublishedCompanionModTo(artifactRoot, installRoot, seams);
  } catch {
    // Discovery, the published package and the write path all report their own
    // failures as values; anything that still throws is this step's own unknown,
    // and it is named as such rather than failing the launch.
    return "companion-mod-unavailable";
  }
}

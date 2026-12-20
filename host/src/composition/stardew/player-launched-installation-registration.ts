import { readStardewInstallationRegistration } from "../../games/stardew/stardew-installation-registration.internal.js";

/**
 * The one derivation from the durable installation registration to the locator a
 * launch may use. Missing, invalid, or non-ready storage is not a ready locator.
 */
export async function readPlayerLaunchedInstallationLocator(runtimeRoot: string): Promise<string | null> {
  const registration = await readStardewInstallationRegistration(runtimeRoot);
  return registration !== null && registration.state === "ready" && registration.locator !== null
    ? registration.locator
    : null;
}

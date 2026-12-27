import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MODULE_FILE_NAME = "GameBuddy.Stardew.dll";

const digestOf = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * WHOSE MOD IS THE SINGLE-ACTION FIXTURE ABOUT TO LOAD?
 *
 * Single-action slices load the shared fixture copy, so it must be byte-identical to the built module before the run
 * touches the world. Multiplayer runs do not load that copy: `armGateProfiles` stamps `releaseDir`'s built DLL and
 * manifest into every private armed profile and verifies each copy's SHA256 there, so stale pre-copied profiles are not
 * a deployment authority and must not block a run.
 */
export function deployedModuleVerdict({ releaseDir, fixturesDir }) {
  const built = join(releaseDir, MODULE_FILE_NAME);
  if (!existsSync(built)) return `built_mod_missing:${built}`;
  const deployed = join(fixturesDir, "mods", "GameBuddy", MODULE_FILE_NAME);
  if (!existsSync(deployed)) return `deployed_mod_missing:${deployed}`;
  const builtDigest = digestOf(built);
  const deployedDigest = digestOf(deployed);
  if (deployedDigest === builtDigest) return null;
  return `deployed_mod_is_not_the_built_one:fixture:${deployedDigest.slice(0, 12)}:${builtDigest.slice(0, 12)}`;
}

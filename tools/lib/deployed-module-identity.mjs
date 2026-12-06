import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MODULE_FILE_NAME = "GameBuddy.Stardew.dll";

const digestOf = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * WHOSE MOD IS THE GAME ABOUT TO LOAD?
 *
 * The run is declared with `--release-dir`, but the Mod the game actually loads comes from the fixture root
 * (`mods/GameBuddy`), which every lane on this machine shares. Two lanes building into one `bin/Release` and deploying into
 * one fixture directory therefore swap modules without either run noticing: measured 2026-12-06, a run was about to start
 * while another lane's SMAPI was already up on the very DLL this one had just copied in. A night of readings would then be
 * attributed to the wrong commit - the one class of error this harness cannot detect after the fact.
 *
 * So the identity is compared BEFORE the world is touched, and the answer is a named code rather than a boolean:
 * `null` when the loaded module is byte-identical to the built one, and otherwise the code a caller refuses with.
 */
export function deployedModuleVerdict({ releaseDir, fixturesDir }) {
  const built = join(releaseDir, MODULE_FILE_NAME);
  const deployed = join(fixturesDir, "mods", "GameBuddy", MODULE_FILE_NAME);
  if (!existsSync(deployed)) return `deployed_mod_missing:${deployed}`;
  const builtDigest = digestOf(built);
  const deployedDigest = digestOf(deployed);
  if (builtDigest === deployedDigest) return null;
  return `deployed_mod_is_not_the_built_one:${deployedDigest.slice(0, 12)}:${builtDigest.slice(0, 12)}`;
}

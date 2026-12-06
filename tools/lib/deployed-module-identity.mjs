import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MODULE_FILE_NAME = "GameBuddy.Stardew.dll";

/**
 * The profiles a run actually arms. `armGateProfiles` copies exactly these two into the run root, and the game loads the
 * copies - so these are the directories whose module identity decides whose code the run measures. Any other profile on
 * the machine (`native-local-navigation`, a probe profile) belongs to a different run and must not block this one.
 */
export const ARMED_PROFILE_ROLES = Object.freeze(["A-host", "A-ai-client"]);

const digestOf = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * WHOSE MOD IS THE GAME ABOUT TO LOAD?
 *
 * The run is declared with `--release-dir`, but the Mod the game actually loads does not come from there. MEASURED
 * 2026-12-07: this check compared `stardew-fixtures/mods/GameBuddy` and passed, and the round then ran
 * `854675662E4E609B` while the built module was `4CA1289E7BCADE5E` - because the three role profiles
 * (`<profileRoot>/stardew-profiles/A-host`, `A-ai-client`, `A-ai-probe`) each carry their own copy under `Mods/GameBuddy`,
 * and those are what the game loads. A check that measures a directory nobody loads is worse than no check: it prints a
 * green line over the one error this harness cannot detect after the fact.
 *
 * So the population is every directory that carries the module - the fixture copy and every profile that holds one - and
 * every one of them must be byte-identical to the built module. Absent profiles are not a pass: at least one copy must
 * exist, and a copy that differs is named by role.
 */
export function deployedModuleCopies({ fixturesDir, profilesDir, roles = ARMED_PROFILE_ROLES }) {
  const copies = [];
  const fixture = join(fixturesDir, "mods", "GameBuddy", MODULE_FILE_NAME);
  if (existsSync(fixture)) copies.push({ role: "fixture", path: fixture });
  if (typeof profilesDir === "string" && existsSync(profilesDir)) {
    for (const name of roles) {
      const path = join(profilesDir, name, "Mods", "GameBuddy", MODULE_FILE_NAME);
      if (existsSync(path)) copies.push({ role: `profile:${name}`, path });
    }
  }
  return copies;
}

export function deployedModuleVerdict({ releaseDir, fixturesDir, profilesDir = null, roles = ARMED_PROFILE_ROLES }) {
  const built = join(releaseDir, MODULE_FILE_NAME);
  if (!existsSync(built)) return `built_mod_missing:${built}`;
  const copies = deployedModuleCopies({ fixturesDir, profilesDir, roles });
  if (copies.length === 0) return `deployed_mod_missing:${join(fixturesDir, "mods", "GameBuddy", MODULE_FILE_NAME)}`;
  const builtDigest = digestOf(built);
  for (const copy of copies) {
    const digest = digestOf(copy.path);
    if (digest !== builtDigest)
      return `deployed_mod_is_not_the_built_one:${copy.role}:${digest.slice(0, 12)}:${builtDigest.slice(0, 12)}`;
  }
  return null;
}

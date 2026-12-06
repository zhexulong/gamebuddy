import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const MODULE_FILE_NAME = "GameBuddy.Stardew.dll";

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
export function deployedModuleCopies({ fixturesDir, profilesDir }) {
  const copies = [];
  const fixture = join(fixturesDir, "mods", "GameBuddy", MODULE_FILE_NAME);
  if (existsSync(fixture)) copies.push({ role: "fixture", path: fixture });
  if (typeof profilesDir === "string" && existsSync(profilesDir)) {
    for (const entry of readdirSync(profilesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(profilesDir, entry.name, "Mods", "GameBuddy", MODULE_FILE_NAME);
      if (existsSync(path)) copies.push({ role: `profile:${entry.name}`, path });
    }
  }
  return copies;
}

export function deployedModuleVerdict({ releaseDir, fixturesDir, profilesDir = null }) {
  const built = join(releaseDir, MODULE_FILE_NAME);
  if (!existsSync(built)) return `built_mod_missing:${built}`;
  const copies = deployedModuleCopies({ fixturesDir, profilesDir });
  if (copies.length === 0) return `deployed_mod_missing:${join(fixturesDir, "mods", "GameBuddy", MODULE_FILE_NAME)}`;
  const builtDigest = digestOf(built);
  for (const copy of copies) {
    const digest = digestOf(copy.path);
    if (digest !== builtDigest)
      return `deployed_mod_is_not_the_built_one:${copy.role}:${digest.slice(0, 12)}:${builtDigest.slice(0, 12)}`;
  }
  return null;
}

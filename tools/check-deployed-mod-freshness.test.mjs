import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { assessDeployedModFreshness } from "./lib/live-run-artifact-freshness.mjs";

const MOD = "GameBuddy.Stardew.dll";
const CORE = "GameBuddy.Stardew.Core.dll";

function tree({ built = "built-bytes", deployed = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "deployed-mod-"));
  const builtDirectory = join(root, "integrations", "stardew", "bin", "Debug", "net6.0");
  mkdirSync(builtDirectory, { recursive: true });
  if (built !== null) {
    writeFileSync(join(builtDirectory, MOD), built);
    writeFileSync(join(builtDirectory, CORE), `${built}-core`);
  }
  const modsDirectory = join(root, "Mods", "GameBuddy");
  mkdirSync(modsDirectory, { recursive: true });
  if (deployed !== null) {
    writeFileSync(join(modsDirectory, MOD), deployed);
    writeFileSync(join(modsDirectory, CORE), `${deployed}-core`);
  }
  return { root, modsDirectory };
}

test("a Mods folder carrying this build byte for byte is current", async () => {
  const fixture = tree({ built: "same", deployed: "same" });
  const verdict = await assessDeployedModFreshness({
    repositoryRoot: fixture.root,
    modsDirectory: fixture.modsDirectory,
  });
  assert.equal(verdict.stale, false);
  assert.equal(verdict.reason, "deployed_matches_build");
});

test("an older copy is named as the file that differs, not a timestamp", async () => {
  const fixture = tree({ built: "today", deployed: "two-days-ago" });
  const verdict = await assessDeployedModFreshness({
    repositoryRoot: fixture.root,
    modsDirectory: fixture.modsDirectory,
  });
  assert.equal(verdict.stale, true);
  assert.match(verdict.reason, /^deployed_mod_is_not_the_build:GameBuddy\.Stardew\.dll$/u);
  assert.match(verdict.detail, /copy /u, "the detail says what to do about it");
});

test("a Mods folder with nothing in it would load no Mod at all", async () => {
  const fixture = tree({ built: "today", deployed: null });
  const verdict = await assessDeployedModFreshness({
    repositoryRoot: fixture.root,
    modsDirectory: fixture.modsDirectory,
  });
  assert.equal(verdict.stale, true);
  assert.match(verdict.reason, /^deployed_mod_missing:GameBuddy\.Stardew\.dll$/u);
});

test("a tree with no Mod build and a caller with no Mods folder are both not-measured, not stale", async () => {
  const noBuild = await assessDeployedModFreshness({ repositoryRoot: tree({ built: null }).root });
  assert.equal(noBuild.stale, false);
  assert.equal(noBuild.reason, "no_build_output");
  const noMods = await assessDeployedModFreshness({ repositoryRoot: tree({ built: "today" }).root });
  assert.equal(noMods.stale, false);
  assert.equal(noMods.reason, "no_mods_directory");
});

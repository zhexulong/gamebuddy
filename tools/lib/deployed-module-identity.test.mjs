import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MODULE_FILE_NAME, deployedModuleCopies, deployedModuleVerdict } from "./deployed-module-identity.mjs";

/**
 * WHICH DIRECTORY THE GAME LOADS FROM, which is not the one the first version of this check measured.
 *
 * Measured 2026-12-07: `stardew-fixtures/mods/GameBuddy` matched the built module (so this check passed), and the round
 * then ran `854675662E4E609B` while the built module was `4CA1289E7BCADE5E` - because `stardew-profiles/A-host`,
 * `A-ai-client` and `A-ai-probe` each carry their own `Mods/GameBuddy` copy, and those are what SMAPI loads.
 */

function rootsWith({ built, deployed, profiles = {} }) {
  const root = mkdtempSync(join(tmpdir(), "mod-identity-"));
  const releaseDir = join(root, "release");
  const fixturesDir = join(root, "fixtures");
  const profilesDir = join(root, "profiles");
  mkdirSync(releaseDir, { recursive: true });
  mkdirSync(join(fixturesDir, "mods", "GameBuddy"), { recursive: true });
  mkdirSync(profilesDir, { recursive: true });
  writeFileSync(join(releaseDir, MODULE_FILE_NAME), built);
  if (deployed !== null) writeFileSync(join(fixturesDir, "mods", "GameBuddy", MODULE_FILE_NAME), deployed);
  for (const [name, bytes] of Object.entries(profiles)) {
    mkdirSync(join(profilesDir, name, "Mods", "GameBuddy"), { recursive: true });
    writeFileSync(join(profilesDir, name, "Mods", "GameBuddy", MODULE_FILE_NAME), bytes);
  }
  return { root, releaseDir, fixturesDir, profilesDir };
}

test("the module the game will load is the one this run built", () => {
  const { root, releaseDir, fixturesDir, profilesDir } = rootsWith({
    built: "the built bytes",
    deployed: "the built bytes",
    profiles: { "A-host": "the built bytes", "A-ai-client": "the built bytes" },
  });
  try {
    assert.equal(deployedModuleVerdict({ releaseDir, fixturesDir, profilesDir }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("another lane's module is named by role and both digests instead of being measured", () => {
  const { root, releaseDir, fixturesDir } = rootsWith({ built: "mine", deployed: "theirs" });
  try {
    const verdict = deployedModuleVerdict({ releaseDir, fixturesDir });
    assert.match(String(verdict), /^deployed_mod_is_not_the_built_one:fixture:[0-9a-f]{12}:[0-9a-f]{12}$/u);
    assert.notEqual(String(verdict).split(":")[2], String(verdict).split(":")[3]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a profile copy that differs is the one named, even when the fixture copy matches", () => {
  // The exact shape that ran the wrong build: the fixture copy was right, the profiles held yesterday's module.
  const { root, releaseDir, fixturesDir, profilesDir } = rootsWith({
    built: "the built bytes",
    deployed: "the built bytes",
    profiles: { "A-host": "yesterday's module", "A-ai-client": "the built bytes" },
  });
  try {
    const verdict = String(deployedModuleVerdict({ releaseDir, fixturesDir, profilesDir }));
    assert.match(verdict, /^deployed_mod_is_not_the_built_one:profile:A-host:[0-9a-f]{12}:[0-9a-f]{12}$/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every directory that carries the module is in the population", () => {
  const { root, releaseDir, fixturesDir, profilesDir } = rootsWith({
    built: "the built bytes",
    deployed: "the built bytes",
    profiles: { "A-host": "x", "A-ai-probe": "x", "native-local-navigation": "x" },
  });
  try {
    const roles = deployedModuleCopies({ fixturesDir, profilesDir }).map((copy) => copy.role);
    assert.deepEqual(roles, ["fixture", "profile:A-ai-probe", "profile:A-host", "profile:native-local-navigation"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a fixture root with no module at all is a refusal, not a green pass", () => {
  const { root, releaseDir, fixturesDir } = rootsWith({ built: "mine", deployed: null });
  try {
    assert.match(String(deployedModuleVerdict({ releaseDir, fixturesDir })), /^deployed_mod_missing:/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a build directory with no module is named rather than thrown from", () => {
  const { root, releaseDir, fixturesDir } = rootsWith({ built: "mine", deployed: null });
  try {
    rmSync(join(releaseDir, MODULE_FILE_NAME));
    assert.match(String(deployedModuleVerdict({ releaseDir, fixturesDir })), /^built_mod_missing:/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

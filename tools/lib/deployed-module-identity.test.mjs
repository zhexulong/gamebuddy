import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MODULE_FILE_NAME, deployedModuleVerdict } from "./deployed-module-identity.mjs";

/**
 * The module identity check governs the shared fixture copy used by single-action slices. Multiplayer runs arm private
 * profiles from `releaseDir` inside `armGateProfiles`, which verifies the copied bytes there; pre-copied profile DLLs are
 * no longer a deployment authority and must not block a run.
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

test("the fixture module the game will load is the one this run built", () => {
  const { root, releaseDir, fixturesDir } = rootsWith({
    built: "the built bytes",
    deployed: "the built bytes",
  });
  try {
    assert.equal(deployedModuleVerdict({ releaseDir, fixturesDir }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("another lane's fixture module is named by role and both digests instead of being measured", () => {
  const { root, releaseDir, fixturesDir } = rootsWith({ built: "mine", deployed: "theirs" });
  try {
    const verdict = deployedModuleVerdict({ releaseDir, fixturesDir });
    assert.match(String(verdict), /^deployed_mod_is_not_the_built_one:fixture:[0-9a-f]{12}:[0-9a-f]{12}$/u);
    assert.notEqual(String(verdict).split(":")[2], String(verdict).split(":")[3]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stale pre-copied profiles are not the deployment authority and cannot block a run", () => {
  const { root, releaseDir, fixturesDir, profilesDir } = rootsWith({
    built: "the built bytes",
    deployed: "the built bytes",
    profiles: {
      "A-host": "yesterday's module",
      "A-ai-client": "yesterday's module",
      "A-ai-probe": "yesterday's module",
      "native-local-navigation": "yesterday's module",
    },
  });
  try {
    assert.equal(deployedModuleVerdict({ releaseDir, fixturesDir, profilesDir }), null);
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

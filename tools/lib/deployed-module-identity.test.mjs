import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MODULE_FILE_NAME, deployedModuleVerdict } from "./deployed-module-identity.mjs";

function rootsWith({ built, deployed }) {
  const root = mkdtempSync(join(tmpdir(), "mod-identity-"));
  const releaseDir = join(root, "release");
  const fixturesDir = join(root, "fixtures");
  mkdirSync(releaseDir, { recursive: true });
  mkdirSync(join(fixturesDir, "mods", "GameBuddy"), { recursive: true });
  writeFileSync(join(releaseDir, MODULE_FILE_NAME), built);
  if (deployed !== null) writeFileSync(join(fixturesDir, "mods", "GameBuddy", MODULE_FILE_NAME), deployed);
  return { root, releaseDir, fixturesDir };
}

test("the module the game will load is the one this run built", () => {
  const { root, releaseDir, fixturesDir } = rootsWith({ built: "the built bytes", deployed: "the built bytes" });
  try {
    assert.equal(deployedModuleVerdict({ releaseDir, fixturesDir }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("another lane's module is named by both digests instead of being measured", () => {
  // 2026-12-06: one lane's run was about to start while the other lane's SMAPI was up on the DLL this lane had just
  // deployed into the shared fixture directory. Neither run could have told whose code it was holding.
  const { root, releaseDir, fixturesDir } = rootsWith({ built: "mine", deployed: "theirs" });
  try {
    const verdict = deployedModuleVerdict({ releaseDir, fixturesDir });
    assert.match(String(verdict), /^deployed_mod_is_not_the_built_one:[0-9a-f]{12}:[0-9a-f]{12}$/u);
    assert.notEqual(String(verdict).split(":")[1], String(verdict).split(":")[2]);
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

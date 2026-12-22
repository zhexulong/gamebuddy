// red-proof: inject  one byte changed in an input `build-manifest.json` records ->
//   `artifact_content_mismatch:<the edited input>`; a recorded input the tree no longer has ->
//   `artifact_input_missing:<that input>`; an input the build never read -> `artifact_input_unrecorded:<that input>`
//   (tools/lib/live-run-artifact-freshness.test.mjs)
//
// The comparison is pure - a recorded manifest against the inputs read now - so the file system is not needed: each
// case hands `findTestArtifactInputDrift` the two sides it compares. The verdict around it (`current` / `STALE`) is
// driven from these codes, which is why the codes are what a falsifier has to name.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  COPIED_TEST_ARTIFACT_ASSETS,
  TEST_ARTIFACT_BUILD_MANIFEST,
  writeTestArtifactBuildManifest,
} from "../../host/scripts/test-artifact-build-manifest.mjs";
import { canonicalTestRoot, removeTestRoot } from "./canonical-test-root.mjs";
import {
  assertLiveRunArtifactFresh,
  assessDeployedModFreshness,
  assessLiveRunArtifactFreshness,
  findTestArtifactInputDrift,
} from "./live-run-artifact-freshness.mjs";

const recorded = (inputs) => ({ schema: 1, inputs });
const read = (entries) => entries.map(([path, sha256]) => ({ path, sha256 }));

test("an input edited after the build is the drift the live run must refuse", () => {
  // The measured shape: a lane edits one Host source and copies another tree's `host/dist-test` in beside it.
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/tavern/provider-catalog.ts": "aa11" }),
    inputs: read([["host/src/tavern/provider-catalog.ts", "bb22"]]),
  });
  assert.deepEqual(drift, [{ code: "artifact_content_mismatch", path: "host/src/tavern/provider-catalog.ts" }]);
});

test("a recorded input the tree no longer has is its own cause, not the same message", () => {
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/deleted.ts": "aa11" }),
    inputs: read([]),
  });
  assert.deepEqual(drift, [{ code: "artifact_input_missing", path: "host/src/deleted.ts" }]);
});

test("an input the build never read is unrecorded, which is the other half of an added file", () => {
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/kept.ts": "aa11" }),
    inputs: read([
      ["host/src/kept.ts", "aa11"],
      ["host/src/added.ts", "cc33"],
    ]),
  });
  assert.deepEqual(drift, [{ code: "artifact_input_unrecorded", path: "host/src/added.ts" }]);
});

test("every drifting input is named once, in one stable order, so the message does not depend on the walk", () => {
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/b.ts": "22", "host/src/a.ts": "11" }),
    inputs: read([
      ["host/src/c.ts", "33"],
      ["host/src/a.ts", "99"],
    ]),
  });
  assert.deepEqual(
    drift.map((entry) => `${entry.code}:${entry.path}`),
    [
      "artifact_content_mismatch:host/src/a.ts",
      "artifact_input_missing:host/src/b.ts",
      "artifact_input_unrecorded:host/src/c.ts",
    ],
  );
});

test("an artifact whose inputs are byte-identical is current, so the gate is not red on every tree", () => {
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/kept.ts": "aa11" }),
    inputs: read([["host/src/kept.ts", "aa11"]]),
  });
  assert.deepEqual(drift, []);
});

const HOST_CONFIGURATION = ["package.json", "tsconfig.json", "tsconfig.test.json"];

async function artifactFixture({ withManifest = true, emitted = "main.js" } = {}) {
  const root = canonicalTestRoot("artifact-freshness-");
  mkdirSync(join(root, "host", "src"), { recursive: true });
  writeFileSync(join(root, "host", "src", "main.ts"), "export const version = 1;\n");
  for (const name of HOST_CONFIGURATION) writeFileSync(join(root, "host", name), "{}\n");
  for (const asset of COPIED_TEST_ARTIFACT_ASSETS) {
    const target = join(root, "host", asset.source);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `asset:${asset.source}\n`);
  }
  const outputRoot = join(root, "host", "dist-test");
  mkdirSync(outputRoot, { recursive: true });
  if (emitted !== null) writeFileSync(join(outputRoot, emitted), "export {};\n");
  if (withManifest)
    await writeTestArtifactBuildManifest({ repositoryRoot: root, outputRoot, builtAtMs: 1_000_000_000_000 });
  return { root, outputRoot };
}

test("the content rule accepts an artifact whose recorded inputs are byte-identical and names the built stamp", async (t) => {
  const { root, outputRoot } = await artifactFixture();
  t.after(() => removeTestRoot(root));
  const verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: root });
  assert.equal(verdict.stale, false);
  assert.equal(verdict.rule, "content");
  assert.match(verdict.detail, /^all \d+ inputs match build-manifest\.json \(built 2001-09-09T01:46:40\.000Z\)/u);
  assert.equal(verdict.reason, undefined);
  assert.equal(verdict.outputs.path, join(outputRoot, "main.js"));
  assert.ok(verdict.inputs.path.startsWith("host/"), verdict.inputs.path);
  assert.equal(typeof verdict.inputs.mtimeMs, "number");
});

test("the content rule names edited, added and deleted inputs and an unreadable manifest", async (t) => {
  const { root, outputRoot } = await artifactFixture();
  t.after(() => removeTestRoot(root));
  const main = join(root, "host", "src", "main.ts");

  writeFileSync(main, "export const version = 2;\n");
  let verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: root });
  assert.equal(verdict.stale, true);
  assert.equal(verdict.reason, "artifact_content_mismatch:host/src/main.ts");
  assert.deepEqual(verdict.drift, [{ code: "artifact_content_mismatch", path: "host/src/main.ts" }]);

  writeFileSync(main, "export const version = 1;\n");
  writeFileSync(join(root, "host", "src", "extra.ts"), "export const extra = true;\n");
  verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: root });
  assert.equal(verdict.reason, "artifact_input_unrecorded:host/src/extra.ts");

  rmSync(join(root, "host", "src", "extra.ts"));
  rmSync(main);
  verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: root });
  assert.equal(verdict.reason, "artifact_input_missing:host/src/main.ts");

  writeFileSync(join(outputRoot, TEST_ARTIFACT_BUILD_MANIFEST), "{not json", "utf8");
  verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: root });
  assert.equal(verdict.stale, true);
  assert.equal(verdict.reason, "artifact_build_manifest_invalid");
});

test("an absent output, an empty artifact and a tree with no host sources each answer with their own reason", async (t) => {
  const missing = await artifactFixture();
  t.after(() => removeTestRoot(missing.root));
  rmSync(missing.outputRoot, { recursive: true, force: true });
  let verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: missing.root });
  assert.deepEqual([verdict.stale, verdict.rule, verdict.reason], [true, "none", "artifact_missing"]);

  const bare = canonicalTestRoot("artifact-freshness-bare-");
  t.after(() => removeTestRoot(bare));
  verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: bare });
  assert.deepEqual([verdict.stale, verdict.rule, verdict.reason], [false, "none", "no_source_root"]);

  const empty = await artifactFixture({ emitted: null });
  t.after(() => removeTestRoot(empty.root));
  verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: empty.root });
  assert.deepEqual([verdict.stale, verdict.rule, verdict.reason], [true, "content", "artifact_empty"]);
});

test("without a manifest the fallback still compares newest input and output and says so", async (t) => {
  const { root, outputRoot } = await artifactFixture({ withManifest: false });
  t.after(() => removeTestRoot(root));
  const main = join(root, "host", "src", "main.ts");
  const emitted = join(outputRoot, "main.js");
  const old = new Date("2026-01-01T00:00:00.000Z");
  const emittedAt = new Date("2026-01-02T00:00:00.000Z");
  const staleAt = new Date("2026-01-03T00:00:00.000Z");
  for (const path of [main, ...HOST_CONFIGURATION.map((name) => join(root, "host", name))]) utimesSync(path, old, old);
  utimesSync(emitted, emittedAt, emittedAt);

  let verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: root });
  assert.equal(verdict.stale, false);
  assert.equal(verdict.rule, "modification_time");
  assert.match(verdict.detail, /no_manifest: host\/dist-test\/build-manifest\.json is absent/u);

  utimesSync(main, staleAt, staleAt);
  verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: root });
  assert.equal(verdict.stale, true);
  assert.equal(verdict.reason, "artifact_older_than_inputs");
  assert.match(verdict.detail, /newest input host\/src\/main\.ts/u);

  rmSync(emitted);
  verdict = await assessLiveRunArtifactFreshness({ repositoryRoot: root });
  assert.equal(verdict.stale, true);
  assert.equal(verdict.reason, "artifact_empty");
});

test("the fail-closed guard throws on stale artifacts and returns a caller repair reading", async (t) => {
  const { root } = await artifactFixture();
  t.after(() => removeTestRoot(root));
  const current = await assertLiveRunArtifactFresh({ repositoryRoot: root });
  assert.equal(current.stale, false);

  writeFileSync(join(root, "host", "src", "main.ts"), "export const version = 2;\n");
  await assert.rejects(
    assertLiveRunArtifactFresh({ repositoryRoot: root }),
    /live_run_artifact_stale:artifact_content_mismatch:host\/src\/main\.ts:.*rebuild with: cd host && pnpm build:test/u,
  );
  const repaired = await assertLiveRunArtifactFresh({
    repositoryRoot: root,
    onStale: (detail) => `repair:${detail}`,
  });
  assert.match(repaired, /^repair:artifact_content_mismatch:host\/src\/main\.ts:/u);
});

async function deployedModFixture() {
  const root = canonicalTestRoot("deployed-mod-");
  const builtDirectory = join(root, "integrations", "stardew", "bin", "Debug", "net6.0");
  mkdirSync(builtDirectory, { recursive: true });
  writeFileSync(join(builtDirectory, "GameBuddy.Stardew.dll"), "built-mod");
  writeFileSync(join(builtDirectory, "GameBuddy.Stardew.Core.dll"), "built-core");
  return { root, builtDirectory };
}

test("deployed Mod freshness names no build, no Mods directory, a missing file and byte drift", async (t) => {
  const { root, builtDirectory } = await deployedModFixture();
  t.after(() => removeTestRoot(root));

  let verdict = await assessDeployedModFreshness({ repositoryRoot: root, builtAt: "Release" });
  assert.deepEqual(
    [verdict.stale, verdict.reason, verdict.built, verdict.deployed],
    [false, "no_build_output", null, null],
  );

  verdict = await assessDeployedModFreshness({ repositoryRoot: root });
  assert.deepEqual(
    [verdict.stale, verdict.reason, verdict.built, verdict.deployed],
    [false, "no_mods_directory", builtDirectory, null],
  );

  const mods = join(root, "mods");
  mkdirSync(mods, { recursive: true });
  verdict = await assessDeployedModFreshness({ repositoryRoot: root, modsDirectory: mods });
  assert.equal(verdict.stale, true);
  assert.equal(verdict.reason, "deployed_mod_missing:GameBuddy.Stardew.dll");

  writeFileSync(join(mods, "GameBuddy.Stardew.dll"), "other-mod");
  writeFileSync(join(mods, "GameBuddy.Stardew.Core.dll"), "built-core");
  verdict = await assessDeployedModFreshness({ repositoryRoot: root, modsDirectory: mods });
  assert.equal(verdict.stale, true);
  assert.equal(verdict.reason, "deployed_mod_is_not_the_build:GameBuddy.Stardew.dll");

  writeFileSync(join(mods, "GameBuddy.Stardew.dll"), "built-mod");
  writeFileSync(join(mods, "GameBuddy.Stardew.Core.dll"), "other-core");
  verdict = await assessDeployedModFreshness({ repositoryRoot: root, modsDirectory: mods });
  assert.equal(verdict.stale, true);
  assert.equal(verdict.reason, "deployed_mod_is_not_the_build:GameBuddy.Stardew.Core.dll");
});

test("deployed Mod freshness passes only when every built assembly matches byte for byte", async (t) => {
  const { root, builtDirectory } = await deployedModFixture();
  t.after(() => removeTestRoot(root));
  const mods = join(root, "mods");
  mkdirSync(mods, { recursive: true });
  writeFileSync(join(mods, "GameBuddy.Stardew.dll"), "built-mod");
  writeFileSync(join(mods, "GameBuddy.Stardew.Core.dll"), "built-core");
  const verdict = await assessDeployedModFreshness({ repositoryRoot: root, modsDirectory: mods });
  assert.equal(verdict.stale, false);
  assert.equal(verdict.reason, "deployed_matches_build");
  assert.equal(verdict.built, builtDirectory);
  assert.equal(verdict.deployed, mods);
  assert.match(verdict.detail, /byte for byte/u);
});

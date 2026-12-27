import { access, cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { resolveTypeScriptInvocation } from "./build-production-artifact.mjs";
import { applyGameRuntimeMaterializerTestOverlay } from "./test-artifact-overlay.mjs";
import { runBoundedChild } from "./child-process-tool.mjs";
import { readTestArtifactLock } from "./test-artifact-lock.mjs";
import { writeTestArtifactInventory } from "./test-artifact-inventory.mjs";
import { COPIED_TEST_ARTIFACT_ASSETS, writeTestArtifactBuildManifest } from "./test-artifact-build-manifest.mjs";
import { writeHostVerificationArtifactManifest } from "./verification-artifact-manifest.mjs";
import {
  buildWindowsNativeHelperRs,
  defaultOutputRoot as nativeHelperPairRoot,
  HELPER_FILE_NAME,
  MANIFEST_FILE_NAME,
} from "./build-windows-native-helper-rs.mjs";

const hostRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(hostRoot, "..");
const outputRoot = resolve(hostRoot, "dist-test");

/**
 * This module deletes and rewrites `dist-test`. It is the INTERNAL half of the build: it
 * assumes the caller already holds the test-artifact lock, because the public entry
 * (`pnpm build:test` -> `build-test-artifact.mjs`) is what acquires it, and the suite runner
 * holds it around its own build+tests.
 *
 * That assumption was only a convention, and it was broken repeatedly: a direct
 * `node scripts/build-test-artifact-locked.mjs` (which several pairs of hands, mine included,
 * ran while a suite was live) wipes the artifact out from under every running child, and the
 * symptom is not "a build error" - it is a handful of unrelated tests failing with
 * `materialized_runtime_test_observation_unavailable` (the overlay is gone) or with a budget
 * that expired while a rebuild happened. So the module now refuses to run unless the lock
 * belongs to this process.
 */
async function assertArtifactLockHeldByThisProcess() {
  let record;
  try {
    record = await readTestArtifactLock();
  } catch {
    throw new Error("host_test_artifact_lock_required:use `pnpm build:test` (it acquires the lock) instead of invoking this module directly");
  }
  if (record === undefined)
    throw new Error(
      "host_test_artifact_lock_required:no lock is held:use `pnpm build:test` (it acquires the lock) instead of invoking this module directly",
    );
  if (record.pid !== process.pid)
    throw new Error(
      `host_test_artifact_lock_required:held_by_pid=${record.pid}:use \`pnpm build:test\` (it waits for the lock) instead of invoking this module directly`,
    );
}

/**
 * Every regular file below `root`, as paths relative to it.
 */
async function listFilesUnder(root, directory = root, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await listFilesUnder(root, resolve(directory, entry.name), path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

/**
 * `dist-test` is compiled into a private staging tree and published with one swap at the
 * end. It used to be deleted first and compiled in place, so a compile error in ANY lane -
 * a test file mid-edit is enough - left every lane with no artifact, and a killed compile
 * left a partial one. Nothing now touches the published tree until the staged tree is
 * complete, so a compile failure leaves the previous artifact exactly as it was.
 */
await assertArtifactLockHeldByThisProcess();

/**
 * The moment this build froze its inputs. It is captured before the compiler runs and recorded
 * in the inventory, because the runner compares it against the newest source write time: a
 * source written after this point is not reliably in the artifact. Stamping the publish time
 * instead would hide exactly the edits made while the compile was running.
 */
const buildStartedAtMs = Date.now();

const stagingRoot = resolve(hostRoot, `.dist-test-staging-${process.pid}-${Date.now()}`);
try {
  await rm(stagingRoot, { recursive: true, force: true });
  await mkdir(stagingRoot, { recursive: true });
  const typescriptInvocation = await resolveTypeScriptInvocation({ project: "tsconfig.test.json" });
  await runBoundedChild({
    ...typescriptInvocation,
    args: [...typescriptInvocation.args, "--outDir", stagingRoot],
    stdio: "inherit",
  });
  applyGameRuntimeMaterializerTestOverlay(stagingRoot);
  for (const entry of ["main.js", "dialogue-web-main.js"]) {
    try { await access(resolve(stagingRoot, entry)); throw new Error(`test_artifact_contains_production_entry:${entry}`); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
  }
  // TypeScript fixture workers are emitted by the test compiler. Copy only the
  // PowerShell assets that cannot be emitted, so dist-test never mixes source
  // .ts files with its compiled test artifact. The list is the same one the
  // build manifest records as inputs, so a copied asset cannot go unrecorded.
  for (const asset of COPIED_TEST_ARTIFACT_ASSETS) {
    const destination = resolve(stagingRoot, asset.destination);
    await mkdir(dirname(destination), { recursive: true });
    await cp(resolve(hostRoot, asset.source), destination, { force: true, verbatimSymlinks: true });
  }
  if (process.platform === "win32") {
    const pairHelper = resolve(nativeHelperPairRoot, HELPER_FILE_NAME);
    const pairManifest = resolve(nativeHelperPairRoot, MANIFEST_FILE_NAME);
    let pairAvailable = true;
    try {
      await access(pairHelper);
      await access(pairManifest);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      pairAvailable = false;
    }
    if (!pairAvailable) {
      const releaseHelper = resolve(
        hostRoot,
        "native-rs",
        "gamebuddy-win-helper",
        "target",
        "x86_64-pc-windows-msvc",
        "release",
        HELPER_FILE_NAME,
      );
      try {
        await access(releaseHelper);
        await buildWindowsNativeHelperRs({ skipBuild: true, outputRoot: nativeHelperPairRoot });
        pairAvailable = true;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    if (pairAvailable) {
      const destinationRoot = resolve(stagingRoot, "native", "windows-native-helper", "win-x64");
      await mkdir(destinationRoot, { recursive: true });
      await cp(pairHelper, resolve(destinationRoot, HELPER_FILE_NAME), { force: true, verbatimSymlinks: true });
      await cp(pairManifest, resolve(destinationRoot, MANIFEST_FILE_NAME), { force: true, verbatimSymlinks: true });
    }
  }
  // Publish. Windows refuses to rename a directory tree this size (measured: 200 files
  // across 10 directories comes back EPERM), so the staged tree cannot be swapped in with
  // one directory rename. Move its files instead: each move is atomic, which keeps the
  // interval in which a lock-free reader could see a partial tree as short as this
  // filesystem allows. A compile failure never reaches this code at all.
  const stagedFiles = await listFilesUnder(stagingRoot);
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  for (const file of stagedFiles) {
    const destination = resolve(outputRoot, file);
    await mkdir(dirname(destination), { recursive: true });
    await rename(resolve(stagingRoot, file), destination);
  }
} finally {
  await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
}
// The inventory describes what was published, so it is written once the tree is in place,
// and the verification manifest follows it: its digest covers the whole published tree.
// The build manifest must be written BEFORE the verification manifest for that same reason - a
// file added to `dist-test` afterwards would make the recorded output digest disagree with the tree.
await writeTestArtifactInventory({ outputRoot, buildStartedAtMs });
await writeTestArtifactBuildManifest({ repositoryRoot, outputRoot, builtAtMs: buildStartedAtMs });
await writeHostVerificationArtifactManifest({ root: hostRoot, outputRoot });

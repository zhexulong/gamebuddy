import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { bindWindowsStaleLockReclaimer } from "../dist-test/path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "../dist-test/windows-stale-lock-reclaimer/index.js";
import { installStardewActionPolicyCatalogueForTest } from "../dist-test/action-policy/action-policy.test-support.js";

/**
 * The one prerequisite this bootstrap cannot run without, spelled once so the refusal here and the phase that reports
 * it name the same thing.
 *
 * The requirement is NOT weakened when it is unmet: `createBuildWindowsStaleLockReclaimer()` still verifies the
 * complete pair - both regular non-reparse files, a manifest byte-equal to the canonical manifest of the helper's own
 * sha256, and no `.build-test-*-aside` leftover beside them. Only the shape of the refusal changes: one named blocker
 * the phase runner can report, instead of the same import failure in every compiled test file.
 */
/**
 * The parked hold: `dist-test` is not a test artifact unless the test-only overlay was applied to it.
 *
 * <p>
 * The overlay injects one import into the materializer's emitted copy, and nothing else in the tree produces that line.
 * So its ABSENCE is proof that this tree came from a compiler rather than from `build-test-artifact-locked.mjs` - which
 * is what a bare `tsc`, a recovery build, or a partially published artifact looks like. Measured 2026-12-01: such a tree
 * answers 15 of the attestation tests with `materialized_runtime_test_observation_unavailable`, one per test that mounts
 * a materialized runtime, and reads as a code regression rather than as the build it is.
 * </p>
 *
 * <p>
 * It is a CONTENT check and not a marker file: a marker left by an earlier build would still be there after a bare `tsc`
 * overwrote the tree, and would vouch for an artifact nobody built.
 * </p>
 */
const OVERLAY_IMPORT = "./continuity-semantic-game-runtime-materializer.test-support.js";

export const testArtifactOverlayRequirement = Object.freeze({
  code: "test_artifact_built_without_overlay",
  requirement: `dist-test/composition/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js imports ${OVERLAY_IMPORT} (the test-only overlay's own edge; no compiler emits it)`,
  publish: "pnpm --filter @gamebuddy/companion-host build:test (the overlay is applied by build-test-artifact-locked.mjs, which also holds the artifact lock)",
});

export function assertTestArtifactCarriesOverlay(root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist-test")) {
  const module = resolve(
    root,
    "composition",
    "stardew",
    "continuity-semantic-game-runtime-materializer",
    "continuity-semantic-game-runtime-materializer.js",
  );
  const source = readFileSync(module, "utf8");
  if (!source.includes(OVERLAY_IMPORT))
    throw new Error(
      `${testArtifactOverlayRequirement.code}: ${module} does not import ${OVERLAY_IMPORT}; ${testArtifactOverlayRequirement.publish}`,
    );
  return source.length;
}

export const reclaimerHelperPairRequirement = Object.freeze({
  code: "windows_stale_lock_reclaimer_unavailable",
  requirement:
    "the verified build helper pair host/native/windows-stale-lock-reclaimer/.dist/win-x64 (GameBuddy.WindowsStaleLockReclaimer.exe and windows-stale-lock-reclaimer.manifest.json): two regular non-reparse files whose manifest is the canonical manifest of the helper's own sha256, with no .build-test-*-aside leftover beside them",
  publish: "node host/scripts/build-windows-stale-lock-reclaimer.mjs (on Windows, with the .NET SDK pinned by global.json)",
});

/**
 * Mint the repository build pair and bind it for every compiled test in this process - or refuse with the named
 * blocker above.
 *
 * The refusal travels as an error carrying `.blocker`, which is the record the suite runner reads to report the whole
 * phase as `blocked` rather than turning one missing prerequisite into one failure per test file. On any non-Windows
 * runtime the mint returns the unavailable capability instead of throwing, so nothing here changes that platform.
 */
export async function bindVerifiedReclaimerHelperPair() {
  try {
    bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    const { code, requirement, publish } = reclaimerHelperPairRequirement;
    const blocker = new Error(`${code}: ${requirement} · publish: ${publish} · cause: ${cause}`);
    blocker.blocker = Object.freeze({ ...reclaimerHelperPairRequirement, cause });
    throw blocker;
  }
}

// THE KERNEL'S ACTION-POLICY SLOT IS FILLED ONCE FOR EVERY COMPILED TEST CHILD. A test imports the module it measures
// rather than a composition root, so a test that asks a kernel question - the expression turn gate, the knowledge tools,
// the companion habits projection - would otherwise throw `action_policy_catalogue_not_installed`. The install is the
// composition root's own statement, reused through `action-policy.test-support.ts`: stated here so two hundred test
// files do not each spell it, and applied by the preload `run-tests.mjs` passes to every child rather than by an import
// order a test file happens to create.
installStardewActionPolicyCatalogueForTest();

await bindVerifiedReclaimerHelperPair();

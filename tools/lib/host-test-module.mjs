import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertLiveRunArtifactFresh } from "./live-run-artifact-freshness.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const hostRoot = resolve(repositoryRoot, "host");
const testOutputRoot = resolve(hostRoot, "dist-test");

/**
 * Loads one emitted Host module from the compiled test artifact
 * (`host/dist-test`) for the native-local smoke harness.
 *
 * The native-local lane follows the same committed pattern as
 * `run-stardew-native-local-agent-ab-live.mjs`, which already imports
 * `LocalStardewBridgeClient` and the other live clients directly from
 * `host/dist-test`. This helper lets the shared smoke harness
 * (`stardew-native-smoke-harness-v1.mjs`) resolve that same carrier through its
 * injectable `loadModule` seam without each runner hard-coding a relative
 * import. It is a loader only: it grants no capability and changes no lifecycle.
 */
export async function loadHostTestModule(module) {
  const resolvedPath = hostTestModulePath(module, testOutputRoot);
  // Refuse to run a live gate against an artifact older than the sources it was compiled from. This is the one
  // place every native-local runner passes through, and a stale artifact is otherwise invisible: the run tests
  // the wrong code and the failure looks like a product bug (observed as an unsupported committed action, a fix
  // with "no effect", and a bridge that rejected every snapshot).
  await assertLiveRunArtifactFresh();
  return await import(pathToFileURL(resolvedPath).href);
}

/** One emitted module by file name, anywhere under `host/dist-test`; two matches is an error, not a pick. */
function findEmittedModule(module) {
  const wanted = basename(module);
  const matches = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.name === wanted) matches.push(full);
    }
  };
  walk(testOutputRoot);
  if (matches.length === 0) throw new Error(`host_test_module_missing:${module}`);
  if (matches.length > 1) throw new Error(`host_test_module_ambiguous:${module}:${String(matches.length)}`);
  return matches[0];
}

/**
 * The path of one emitted Host module, for the callers that need a path rather than a namespace - a child process argv, a
 * script that is spawned, a manifest field.
 *
 * Same resolution as the loader and no freshness check: asking where a module is does not run it. A runner that spawns a child
 * with this path still goes through `assertLiveRunArtifactFresh` on its own side.
 */
export function hostTestModulePath(module, root = testOutputRoot) {
  if (typeof module !== "string" || !/^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.js$/.test(module))
    throw new Error("host_test_module_not_configured");
  const modulePath = resolve(root, module);
  if (!modulePath.startsWith(root)) throw new Error("host_test_module_escapes_test_root");
  return existsSync(modulePath) ? modulePath : findEmittedModule(module);
}

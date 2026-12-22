import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { createSimulatedHelperChild } from "../../host/src/test-fixtures/simulated-helper-child.ts";
import { createTestWindowsStaleLockReclaimer } from "../../host/src/windows-stale-lock-reclaimer/index.test-support.ts";

/**
 * The OS helper boundary these suites do not own: the durable path lock's release protocol.
 *
 * The real helper is a compiled Windows executable under `native/windows-stale-lock-reclaimer/.dist`.
 * Binding it made these pure static suites require a build artifact the static zone declares it does
 * not need, and left them unable to run on a clean checkout or a host without that executable. The
 * store, the lock files and the release semantics still run for real here; only the external process
 * that deletes the lock leaf after proving its owner token is simulated.
 */
export function createSimulatedWindowsStaleLockReclaimer() {
  return createTestWindowsStaleLockReclaimer(() =>
    createSimulatedHelperChild(async (chunk) => {
      const request = JSON.parse(chunk.toString("utf8")) as Readonly<{
        operation: string;
        token?: string;
        root: string;
        segments: readonly string[];
      }>;
      const lockPath = resolve(request.root, ...request.segments);
      try {
        const owner = JSON.parse(await readFile(lockPath, "utf8")) as Readonly<{ token?: unknown }>;
        if (request.operation === "release_owned_lock" && owner.token === request.token) {
          await rm(lockPath, { force: true });
          return "released";
        }
        return request.operation === "reclaim_stale_lock" ? "kept_valid_fresh" : "kept_token_mismatch";
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "kept_not_regular";
      }
    }),
  );
}

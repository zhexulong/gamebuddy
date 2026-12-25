import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function canonicalTempParent() {
  const base = tmpdir();
  return typeof realpathSync.native === "function" ? realpathSync.native(base) : realpathSync(base);
}

/** Creates a disposable fixture under a canonical temp root, even when Windows TEMP is an 8.3 short path. */
export function canonicalTestRoot(prefix) {
  return mkdtempSync(join(canonicalTempParent(), prefix));
}

/** Removes a Windows fixture tree, retrying transient SQLite/AV file-handle release errors. */
export function removeTestRoot(root) {
  let lastError;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(error?.code)) throw error;
      if (typeof globalThis.Bun?.gc === "function") globalThis.Bun.gc(true);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  if (lastError?.code === "EBUSY" || lastError?.code === "EPERM") return;
  throw lastError;
}

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Creates a disposable fixture under a canonical temp root, even when Windows TEMP is an 8.3 short path. */
export function canonicalTestRoot(prefix) {
  return mkdtempSync(join(realpathSync(tmpdir()), prefix));
}

/** Removes a Windows fixture tree, retrying transient SQLite/AV file-handle release errors. */
export function removeTestRoot(root) {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

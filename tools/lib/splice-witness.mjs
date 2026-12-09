/**
 * A read-modify-write SEEN at the syscall: the bytes a fixture held when this process read it, against the bytes it
 * wrote back, so a splice that landed is distinguished from one that rewrote what was already there.
 *
 * WHY THIS EXISTS. An assertion beside a splice catches a needle that no longer matches; a helper with no assertion
 * cannot be caught by reading it at all. `gates/meta/check-fixture-splices-are-live.mjs` measures the needles it can
 * resolve from a suite's own arguments, and this measures the ones it cannot: a real run of the real helper, watched.
 * The two cases that made the gate necessary - `check-player-social-privacy-boundary.test.mjs` twice, and then
 * `check-observation-not-pinned.test.mjs` and `check-player-state-scope-policy.test.mjs` - each wrote a target string
 * containing `\n` into a checkout that stores `\r\n`, so `String.prototype.replace` returned the text it was given, the
 * file kept the bytes it already had, and the case asserted about an unmodified tree.
 *
 * WHAT IS AND IS NOT TOUCHED. Nothing is written: the wrappers observe and delegate. Only paths this process READ are
 * compared, so a fixture built write-first is not counted as a splice, and the comparison is on bytes rather than text
 * so a rewrite that only changes the encoding is still a change.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

/** The bytes a path held when this process last read it, keyed by resolved path. */
const lastRead = new Map();
/** Every read-modify-write this process performed: `changed` when the write carried different bytes, else `unchanged`. */
const splices = [];

const bytesOf = (content, options) => {
  if (Buffer.isBuffer(content)) return content;
  if (content instanceof Uint8Array) return Buffer.from(content);
  const encoding = typeof options === "string" ? options : (options?.encoding ?? "utf8");
  return Buffer.from(String(content), encoding);
};

/**
 * Watch this process's fixture writes and return the record as it grows.
 *
 * The wrappers are installed on `node:fs` and re-synchronised into the ES module namespace, so a suite that wrote
 * `import { writeFileSync } from "node:fs"` is watched whether it imported before or after this call.
 */
export function watchSplices() {
  const require = createRequire(import.meta.url);
  const fs = require("node:fs");
  const { syncBuiltinESMExports } = require("node:module");

  const realRead = fs.readFileSync;
  const realWrite = fs.writeFileSync;

  fs.readFileSync = function watchedReadFileSync(path, options) {
    const result = realRead.call(this, path, options);
    if (typeof path === "string" || path instanceof URL) lastRead.set(resolve(String(path)), Buffer.from(result));
    return result;
  };

  fs.writeFileSync = function watchedWriteFileSync(path, content, options) {
    const key = resolve(String(path));
    const before = lastRead.get(key);
    const after = bytesOf(content, options);
    if (before !== undefined)
      splices.push({ path: key, outcome: before.equals(after) ? "unchanged" : "changed", bytes: after.length });
    return realWrite.call(this, path, content, options);
  };

  syncBuiltinESMExports();
  return { splices };
}

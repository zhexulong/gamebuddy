import { statfsSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * How much room a long-lived run needs before it is allowed to start writing.
 *
 * Six gigabytes is three staging trees: one live run writes about two, and the copy that follows a rebuild writes another. The
 * number is a floor for "the run can finish and still be committed", not a capacity plan — the trees this harness writes have no
 * drain, so the disk is the only bound and the only useful thing to do is fail early and name the number.
 */
export const MIN_FREE_BYTES = 6 * 1024 ** 3;

/**
 * The volume holding `path`, as one of three answers.
 *
 * `state` is the answer and `freeBytes` is the reading behind it: `ok`, `below`, or `unmeasured` when the volume cannot be read
 * at all. Each caller states its OWN code for the same reading — a capture and a round are different entries, and one prefix
 * carrying "below threshold" for a volume nobody could read would be a code that lies.
 *
 * @param path A path on the volume the caller writes to.
 */
export function diskSpace(path, minimumBytes = MIN_FREE_BYTES) {
  // THE PATH MAY NOT EXIST YET - a capture asks before it creates its directory - and `statfs` cannot read a path that is not
  // there. The volume is the question, not the leaf, so the nearest existing ancestor answers it.
  let probe = resolve(String(path));
  let stats;
  for (;;) {
    try {
      stats = statfsSync(probe);
      break;
    } catch {
      const parent = dirname(probe);
      if (parent === probe) return Object.freeze({ state: "unmeasured", freeBytes: null });
      probe = parent;
    }
  }
  const freeBytes = Number(stats.bavail) * Number(stats.bsize);
  if (!Number.isFinite(freeBytes)) return Object.freeze({ state: "unmeasured", freeBytes: null });
  return Object.freeze({ state: freeBytes < minimumBytes ? "below" : "ok", freeBytes });
}

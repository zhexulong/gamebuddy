/**
 * Replace `from` with `to` in ONE file of a fixture tree, asserting the splice landed so a stale case reds as itself.
 *
 * WHY THIS IS ONE HELPER AND NOT A COPY PER SUITE. Three suites in this tree had each written their own version, and the
 * day `protocol/bridge-v1.schema.json` (a `\r\n` file) met a target string written with `\n`, all three wrote back the
 * bytes they had read: the splice matched nothing, the case asserted about an UNMODIFIED tree, and the red read as "the
 * gate changed". `check-player-social-privacy-boundary.test.mjs` was repaired first, in its own copy, which left the
 * other two carrying the defect - the reason a guard this load-bearing is filed once.
 *
 * A MULTI-LINE TARGET IS WRITTEN WITH `\n` AND THE CHECKOUT MAY STORE `\r\n`, so both sides of the comparison are
 * normalised to `\n` and the file's own line ending is restored on write. That is this helper's job, not each case's.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Splice one fixture file, in place.
 *
 * `root` is the fixture tree, `relative` the file inside it - a path this repository also carries, so the reading in
 * `gates/meta/check-fixture-splices-are-live.mjs` can count `from` in the file the fixture is a copy of.
 */
export function splice(root, relative, from, to) {
  const path = join(root, relative);
  const source = readFileSync(path, "utf8");
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const normalized = source.split("\r\n").join("\n");
  const target = typeof from === "string" ? from.split("\r\n").join("\n") : from;
  const present = target instanceof RegExp ? target.test(normalized) : normalized.includes(target);
  assert.ok(present, `the fixture no longer contains the text this case edits in ${relative}: ${String(from)}`);
  const replaced = normalized.replace(target, typeof to === "string" ? to.split("\r\n").join("\n") : to);
  writeFileSync(path, eol === "\n" ? replaced : replaced.split("\n").join("\r\n"));
}

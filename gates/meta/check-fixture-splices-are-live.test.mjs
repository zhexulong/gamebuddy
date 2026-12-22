/**
 * The falsifiers for `check-fixture-splices-are-live`: each one is a tree in which a splice is dead, and the reading
 * that must name it.
 *
 * WHY A TEMP TREE. The gate's verdict on the real tree is a fact about today's fixtures; what it PROVES has to hold for
 * a tree nobody has written yet. Each case here builds the smallest tree carrying one dead splice - a needle the file
 * no longer has, a needle that matches only after `\r\n` is folded through a helper that does not fold, a needle whose
 * value this reader cannot compute - and asserts the code and the member it names. The last case measures the defect
 * the gate exists for in the other direction: a guardless helper whose needle misses WRITES THE FILE IT ALREADY HAD, and
 * `tools/lib/splice-witness.mjs` sees that write for what it is.
 *
 * red-proof: self-check  every case builds a tree in which the injection is dead, so each assertion is red on a gate that counts the
 * needle without folding: the `\r\n`-only case flips from `splice_needle_fragile` to no finding, and the absent case
 * flips to a pass.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { auditFixtureSplices } from "./check-fixture-splices-are-live.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { watchSplices } from "../../tools/lib/splice-witness.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);

/** A tree of exactly the files a case declares, so the only splice in it is the one the case wrote. */
function fixtureTree(t, files) {
  const root = mkdtempSync(join(tmpdir(), "splice-liveness-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

/** A helper with no guard at all: it substitutes and writes, and a miss is indistinguishable from a hit. */
const GUARDLESS_HELPER = [
  'import { readFileSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  "function splice(root, relative, from, to) {",
  "  const path = join(root, relative);",
  '  const source = readFileSync(path, "utf8");',
  "  writeFileSync(path, source.replace(from, to));",
  "}",
].join("\n");

/** The same helper with the fold this tree's repaired helpers carry. */
const FOLDING_HELPER = [
  'import { readFileSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  "function splice(root, relative, from, to) {",
  "  const path = join(root, relative);",
  '  const source = readFileSync(path, "utf8");',
  '  const normalized = source.split("\\r\\n").join("\\n");',
  "  const replaced = normalized.replace(from, to);",
  '  writeFileSync(path, replaced.split("\\n").join("\\r\\n"));',
  "}",
].join("\n");

const suiteWith = (helper, body) =>
  [helper, "export const cases = () => {", ...body.map((line) => `  ${line}`), "};"].join("\n");

test("the real tree passes, over a population it prints", async () => {
  const reading = await auditFixtureSplices({ root: REPOSITORY_ROOT });
  assert.equal(reading.findings.length, 0, JSON.stringify(reading.findings, null, 2));
  assert.equal(reading.status, "passed");
  // The population is the suites' own shape, so a walk that stopped seeing them would pass over nothing.
  assert.ok(reading.population > 500, `examined ${String(reading.population)} suite(s)`);
  assert.ok(reading.mutators >= 8, `found ${String(reading.mutators)} splicing helper(s)`);
  assert.ok(reading.sites >= 30, `found ${String(reading.sites)} splice site(s)`);
  assert.ok(
    reading.examined >= reading.sites,
    `measured ${String(reading.examined)} needle(s) over ${String(reading.sites)} site(s)`,
  );
  // More than one needle lands only after folding on a CRLF checkout, which is the evidence that the fold is
  // load-bearing rather than a fragment of style. A LF checkout has nothing to fold; the synthetic case below proves
  // the counter itself.
  const crlfCheckout = readFileSync(join(REPOSITORY_ROOT, "host/src/fact-brief.ts"), "utf8").includes("\r\n");
  assert.ok(
    crlfCheckout ? reading.folded >= 2 : reading.folded === 0,
    `folded before matching: ${String(reading.folded)} needle(s)`,
  );
  process.stdout.write(
    `real tree: suites ${String(reading.population)} · helpers ${String(reading.mutators)} · ` +
      `sites ${String(reading.sites)} · needles ${String(reading.examined)} · folded ${String(reading.folded)} · ` +
      `ambiguous ${String(reading.ambiguous)}\n`,
  );
});

test("a needle the file no longer carries is absent, and the site is named", async (t) => {
  const root = fixtureTree(t, {
    "tools/product.txt": "one line\ntwo lines\n",
    "tools/stale.test.mjs": suiteWith(GUARDLESS_HELPER, [
      'splice("fixture", "tools/product.txt", "the line this case edits", "the replacement");',
    ]),
  });
  const reading = await auditFixtureSplices({ root });
  const absent = reading.findings.filter((finding) => finding.code === "splice_needle_absent");
  assert.equal(absent.length, 1, JSON.stringify(reading.findings, null, 2));
  assert.equal(absent[0].file, "tools/stale.test.mjs");
  assert.equal(absent[0].line, 9, "the line the splice is called on, in the fixture suite");
  assert.equal(absent[0].target, "tools/product.txt");
  assert.equal(reading.status, "failed");
});

test("a needle that matches only after folding is fragile through a helper that does not fold", async (t) => {
  const root = fixtureTree(t, {
    "tools/product.txt": "one line\r\ntwo lines\r\n",
    "tools/stale.test.mjs": suiteWith(GUARDLESS_HELPER, [
      'splice("fixture", "tools/product.txt", "one line\\ntwo lines", "one line\\ntwo lines\\nthree");',
    ]),
  });
  const reading = await auditFixtureSplices({ root });
  const fragile = reading.findings.filter((finding) => finding.code === "splice_needle_fragile");
  assert.equal(fragile.length, 1, JSON.stringify(reading.findings, null, 2));
  assert.equal(fragile[0].file, "tools/stale.test.mjs");
  assert.equal(reading.folded, 0, "nothing landed only after folding, because the helper does not fold");
});

test("the same needle through a folding helper is evidence, not a finding", async (t) => {
  const root = fixtureTree(t, {
    "tools/product.txt": "one line\r\ntwo lines\r\n",
    "tools/folded.test.mjs": suiteWith(FOLDING_HELPER, [
      'splice("fixture", "tools/product.txt", "one line\\ntwo lines", "one line\\ntwo lines\\nthree");',
    ]),
  });
  const reading = await auditFixtureSplices({ root });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.folded, 1, "the fold is what made the needle land, and the reading says so");
  assert.equal(reading.status, "passed");
});

test("a needle the arguments cannot resolve is printed with its reason, never dropped", async (t) => {
  const root = fixtureTree(t, {
    "tools/product.txt": "one line\n",
    "tools/computed.test.mjs": [
      GUARDLESS_HELPER,
      "function needleFrom(record) {",
      "  return record.missing.field;",
      "}",
      "export const cases = () => {",
      '  splice("fixture", "tools/product.txt", needleFrom({}), "replacement");',
      "};",
    ].join("\n"),
  });
  const reading = await auditFixtureSplices({ root });
  assert.deepEqual(reading.findings, []);
  assert.equal(reading.notMeasured.length, 1, JSON.stringify(reading.notMeasured, null, 2));
  assert.equal(reading.notMeasured[0].file, "tools/computed.test.mjs");
  assert.match(reading.notMeasured[0].reason, /not resolved by this reader/u);
});

test("a tree with no splice at all is blocked, never green", async (t) => {
  const root = fixtureTree(t, { "tools/empty.test.mjs": "export const nothing = 1;\n" });
  const reading = await auditFixtureSplices({ root });
  assert.equal(reading.status, "blocked");
  assert.equal(reading.examined, 0);
});

test("a guardless helper whose needle misses rewrites the file it already had, and the write is counted", (t) => {
  const root = fixtureTree(t, { "fixture/product.txt": "one line\r\ntwo lines\r\n" });
  const target = join(root, "fixture/product.txt");
  const before = readFileSync(target, "utf8");
  const witness = watchSplices();
  // The defect itself, performed: the needle is written with `\n` against a file stored with `\r\n`, so the
  // substitution returns the text it was given and the case continues against an unmodified fixture.
  const source = readFileSync(target, "utf8");
  writeFileSync(target, source.replace("one line\ntwo lines", "the case's own defect"));
  assert.equal(readFileSync(target, "utf8"), before, "the splice changed nothing, which is the class this gate owns");
  const identical = witness.splices.filter((entry) => entry.outcome === "unchanged");
  assert.equal(identical.length, 1, JSON.stringify(witness.splices, null, 2));
  assert.equal(identical[0].path, target);
});

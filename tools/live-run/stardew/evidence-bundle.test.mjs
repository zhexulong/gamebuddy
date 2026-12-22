import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { describeEvidenceBundle } from "./evidence-bundle.mjs";

const testRoots = [];
after(() => {
  for (const root of testRoots) rmSync(root, { recursive: true, force: true });
});

function runRoot(files) {
  const root = mkdtempSync(join(tmpdir(), "paired-evidence-"));
  testRoots.push(root);
  for (const [relative, contents] of Object.entries(files)) {
    const path = join(root, relative);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, contents);
  }
  return root;
}

test("every file the run wrote is named with its bytes and a digest", () => {
  const root = runRoot({ "trace/timeline.jsonl": "a\nb\n", "mod-log.txt": "log" });
  const bundle = describeEvidenceBundle(root);
  assert.equal(bundle.state, "measured");
  assert.equal(bundle.present.length, 2);
  assert.equal(bundle.totalBytes, 7);
  assert.ok(bundle.present.every((entry) => entry.digest.length === 16));
});

test("a file the run did not write is NAMED absent, not omitted", () => {
  const root = runRoot({ "trace/timeline.jsonl": "a\n" });
  const bundle = describeEvidenceBundle(root);
  assert.ok(bundle.absent.includes("trace/paired-report.json"), "the reader can see which evidence is missing");
  assert.equal(bundle.examined, 8, "the population is the declaration, so a new file cannot be silently skipped");
});

test("a run root with nothing in it says so rather than reporting an empty success", () => {
  const root = runRoot({});
  const bundle = describeEvidenceBundle(root);
  assert.equal(bundle.state, "not_measured:no_evidence_file");
  assert.equal(bundle.present.length, 0);
});

test("the same contents digest the same whatever the run order was", () => {
  const first = describeEvidenceBundle(runRoot({ "trace/timeline.jsonl": "same" }));
  const second = describeEvidenceBundle(runRoot({ "trace/timeline.jsonl": "same" }));
  assert.equal(first.present[0].digest, second.present[0].digest);
});

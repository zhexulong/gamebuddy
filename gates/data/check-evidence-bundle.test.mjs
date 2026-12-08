// red-proof: inject  `--run-dir` over a directory whose manifest holds only `{}` -> `"status":"failed"` with
// `schema_version_mismatch` and `timeline_sources_missing`, `examined: 1`, exit 1 (gates/data/check-evidence-bundle.test.mjs)
//
// Two directions, because one of them alone proves nothing: the empty bundle must be refused BY NAME, and the
// documented shape in `fixtures/stardew/evidence-bundle` must still be accepted - a gate that failed on every bundle
// would pass the first half and fail the second.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { validateEvidenceBundle } from "../../tools/lib/evidence-bundle.mjs";

const GATE = path.join(import.meta.dirname, "check-evidence-bundle.mjs");

/** The gate as CI runs it: `node <gate> [--run-dir <dir>]`, judged on its printed report and its exit code. */
const runGate = (args) => {
  const result = spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8" });
  const report = result.stdout.trim() === "" ? null : JSON.parse(result.stdout.trim());
  return { exitCode: result.status, report, stderr: result.stderr };
};

const codes = (violations) => [...new Set(violations.map((violation) => violation.code))].sort();

test("a run directory holding only an empty manifest is refused, and the refusal names the two obligations", () => {
  const runDir = mkdtempSync(path.join(tmpdir(), "evidence-bundle-"));
  try {
    writeFileSync(path.join(runDir, "manifest.json"), "{}\n");
    const { exitCode, report } = runGate(["--run-dir", runDir]);
    assert.equal(exitCode, 1, "a bundle that cannot describe itself is not evidence");
    assert.equal(report.mode, "run_dir");
    assert.equal(report.status, "failed");
    assert.equal(report.examined, 1, "the manifest is the one file the gate read, so the reading is not empty");
    assert.ok(
      codes(report.violations).includes("schema_version_mismatch"),
      `expected schema_version_mismatch, printed ${codes(report.violations).join(",")}`,
    );
    assert.ok(
      codes(report.violations).includes("timeline_sources_missing"),
      `expected timeline_sources_missing, printed ${codes(report.violations).join(",")}`,
    );
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("the documented bundle shape is accepted, so the gate is not red on every bundle", () => {
  const { exitCode, report } = runGate([]);
  assert.deepEqual(report.violations, [], `the canonical bundle must validate: ${JSON.stringify(report.violations)}`);
  assert.equal(report.mode, "contract");
  assert.equal(report.status, "passed");
  assert.equal(exitCode, 0);
  assert.ok(report.examined > 0, "the obligations the canonical shape is checked against were read");
});

test("the version arm is the version, not a blanket refusal", () => {
  const wrong = validateEvidenceBundle({});
  assert.ok(codes(wrong.violations).includes("schema_version_mismatch"));
  const right = validateEvidenceBundle({ schemaVersion: 1 });
  assert.equal(codes(right.violations).includes("schema_version_mismatch"), false);
  assert.ok(
    codes(right.violations).includes("timeline_sources_missing"),
    "the timeline obligation still fires: the two failures are independent, which is why the claim says both",
  );
  assert.equal(right.ok, false);
});

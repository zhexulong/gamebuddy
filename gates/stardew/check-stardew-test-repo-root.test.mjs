// red-proof: inject (1) unbaselined C# test walking parent dirs for `"AGENTS.md"` -> `csharp_test_repo_root_uses_agents_md`; (2) fixed file leaving stale baseline entry -> `stale_test_repo_root_baseline`; (3) empty tree -> exit 2 (`blocked`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateCsharpTestRepoRoot } from "./check-stardew-test-repo-root.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "stardew", "check-stardew-test-repo-root.mjs");

test("check-stardew-test-repo-root passes cleanly with tightening baseline", () => {
  const result = evaluateCsharpTestRepoRoot(REPO, { useBaseline: true });
  assert.equal(result.status, "passed", JSON.stringify(result));
  assert.ok(result.examined > 0);
});

test("check-stardew-test-repo-root --no-baseline passes with zero AGENTS.md repo-root offenders", () => {
  const result = evaluateCsharpTestRepoRoot(REPO, { useBaseline: false });
  assert.equal(result.status, "passed");
  assert.deepEqual(result.offenders, []);
});

test("red proof: injecting a new C# test using AGENTS.md fails by name", () => {
  const root = mkdtempSync(join(tmpdir(), "cs-repo-root-inject-"));
  try {
    const dir = join(root, "integrations", "stardew", "tests", "Sample.Tests");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "BrokenRootTests.cs"),
      'using System.IO;\nclass BrokenRootTests { static string RepositoryRoot() { var d = new DirectoryInfo("."); while (d != null && !File.Exists(Path.Combine(d.FullName, "AGENTS.md"))) d = d.Parent; return d!.FullName; } }',
    );
    const run = spawnSync(process.execPath, [GATE_CLI, "--root", root], { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(
      run.stderr,
      /csharp_test_repo_root_uses_agents_md:integrations\/stardew\/tests\/Sample\.Tests\/BrokenRootTests\.cs/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("red proof: stale baseline entry fails cleanly when a file is fixed", () => {
  const root = mkdtempSync(join(tmpdir(), "cs-repo-root-stale-"));
  try {
    const dir = join(root, "integrations", "stardew", "tests", "Sample.Tests");
    mkdirSync(join(root, "tools"), { recursive: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "FixedRootTests.cs"),
      'using System.IO;\nclass FixedRootTests { static string RepositoryRoot() { return "."; } }',
    );
    writeFileSync(
      join(root, "tools", "stardew-test-repo-root-baseline.json"),
      JSON.stringify({ offenders: ["integrations/stardew/tests/Sample.Tests/FixedRootTests.cs"] }),
    );
    const run = spawnSync(process.execPath, [GATE_CLI, "--root", root], { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(
      run.stderr,
      /stale_test_repo_root_baseline:integrations\/stardew\/tests\/Sample\.Tests\/FixedRootTests\.cs/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("zero population exits 2 rather than passing vacuously", () => {
  const root = mkdtempSync(join(tmpdir(), "cs-repo-root-empty-"));
  try {
    const run = spawnSync(process.execPath, [GATE_CLI, "--root", root], { encoding: "utf8" });
    assert.equal(run.status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

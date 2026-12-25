// red-proof: inject repeating a node leaf in one synthetic workflow job -> duplicate_operation_in_job naming
//   the job, leaf and both step lines; a test leaf in two jobs of one workflow -> duplicate_test_across_jobs;
//   two corpus members naming one suite file -> duplicate_operation_in_job; removing one occurrence passes;
//   no workflow or root package -> exit 2 (gates/meta/check-ci-operation-redundancy.test.mjs)
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { auditCiOperationRedundancy } from "./check-ci-operation-redundancy.mjs";

const roots = [];

function makeRoot({ scripts = {}, workflow = null, files = [] }) {
  const root = mkdtempSync(join(tmpdir(), "gb-operation-graph-"));
  roots.push(root);
  const write = (path, body) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body, "utf8");
  };
  write("package.json", JSON.stringify({ name: "fixture", scripts }, null, 2));
  if (workflow !== null) write(".github/workflows/ci.yml", workflow);
  for (const file of files) write(file, "// fixture\n");
  return root;
}

const workflowWith = (steps) =>
  [
    "name: fixture",
    "on: push",
    "jobs:",
    "  job:",
    "    runs-on: windows-latest",
    "    steps:",
    steps.map((step) => `      - run: ${step}`).join("\n"),
    "",
  ].join("\n");

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("a leaf executed twice in one job is reported by job and both step lines", () => {
  const root = makeRoot({
    workflow: workflowWith(["node host/scripts/leaf.mjs", "node host/scripts/leaf.mjs"]),
  });
  const result = auditCiOperationRedundancy({ root });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].code, "duplicate_operation_in_job");
  assert.equal(result.findings[0].leaf, "script-file:host/scripts/leaf.mjs");
  assert.equal(result.findings[0].occurrences.length, 2);
  assert.match(result.findings[0].occurrences[0].label, /ci\.yml:\d+/);
});

test("the same leaf in two isolated jobs is shared, not a duplicate finding", () => {
  const root = makeRoot({
    workflow: [
      "name: fixture",
      "on: push",
      "jobs:",
      "  one:",
      "    runs-on: windows-latest",
      "    steps:",
      "      - run: node host/scripts/leaf.mjs",
      "  two:",
      "    runs-on: windows-latest",
      "    steps:",
      "      - run: node host/scripts/leaf.mjs",
      "",
    ].join("\n"),
  });
  const result = auditCiOperationRedundancy({ root });
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.shared, [
    ["script-file:host/scripts/leaf.mjs", new Set([".github/workflows/ci.yml:one", ".github/workflows/ci.yml:two"])],
  ]);
});

test("a test leaf run by two jobs of the same workflow is a duplicate test finding", () => {
  const root = makeRoot({
    workflow: [
      "name: fixture",
      "on: push",
      "jobs:",
      "  one:",
      "    runs-on: windows-latest",
      "    steps:",
      "      - run: node --test tools/shared.test.mjs",
      "  two:",
      "    runs-on: windows-latest",
      "    steps:",
      "      - run: node --test tools/shared.test.mjs",
      "",
    ].join("\n"),
    files: ["tools/shared.test.mjs"],
  });
  const result = auditCiOperationRedundancy({ root });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].code, "duplicate_test_across_jobs");
  assert.equal(result.findings[0].leaf, "test-file:tools/shared.test.mjs");
  assert.equal(result.findings[0].occurrences.length, 2);
});

test("script arguments distinguish modes; an identical invocation without arguments still fails", () => {
  const distinct = makeRoot({
    workflow: workflowWith(["node host/scripts/gate.mjs --run", "node host/scripts/gate.mjs"]),
  });
  assert.deepEqual(auditCiOperationRedundancy({ root: distinct }).findings, []);

  const repeated = makeRoot({
    workflow: workflowWith(["node host/scripts/gate.mjs --run", "node host/scripts/gate.mjs --run"]),
  });
  const result = auditCiOperationRedundancy({ root: repeated });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].leaf, "script-file:host/scripts/gate.mjs::--run");
});

test("package scripts are followed transitively and pnpm --filter resolves the workspace package", () => {
  const root = makeRoot({
    scripts: { "test:all": "pnpm --filter pkg-a test" },
    workflow: workflowWith(["pnpm test:all", "pnpm test:all"]),
    files: ["packages/a/package.json", "packages/a/tools/a.test.mjs"],
  });
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n", "utf8");
  writeFileSync(
    join(root, "packages/a/package.json"),
    JSON.stringify({ name: "pkg-a", scripts: { test: "node --test tools/a.test.mjs" } }, null, 2),
    "utf8",
  );
  const result = auditCiOperationRedundancy({ root });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].leaf, "test-file:packages/a/tools/a.test.mjs");
});

test("two corpus members running the same suite file are duplicate operations", () => {
  const root = makeRoot({
    scripts: {
      "test:tool-corpus": "node tools/run-tool-test-corpus.mjs",
      "test:one": "node --test tools/one.test.mjs",
      "test:two": "node --test tools/one.test.mjs",
    },
    workflow: workflowWith(["pnpm test:tool-corpus"]),
    files: ["tools/run-tool-test-corpus.mjs", "tools/one.test.mjs"],
  });
  const result = auditCiOperationRedundancy({ root });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].leaf, "test-file:tools/one.test.mjs");
});

test("dotnet targets and repeated helper script args are normalized as leaf operations", () => {
  const root = makeRoot({
    workflow: workflowWith([
      "dotnet test integrations/stardew/tests/Project.csproj -c Debug",
      "dotnet test integrations/stardew/tests/Project.csproj --no-restore",
    ]),
  });
  const result = auditCiOperationRedundancy({ root });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].leaf, "dotnet:test:integrations/stardew/tests/Project.csproj");
});

test("missing workflow or root package is not measured, never a silent pass", () => {
  const noWorkflow = makeRoot({});
  assert.throws(
    () => auditCiOperationRedundancy({ root: noWorkflow }),
    /operation_graph_not_measured:no_workflow_file/,
  );
  const root = mkdtempSync(join(tmpdir(), "gb-operation-graph-empty-"));
  roots.push(root);
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  writeFileSync(join(root, ".github/workflows/ci.yml"), workflowWith(["node host/scripts/leaf.mjs"]), "utf8");
  assert.throws(() => auditCiOperationRedundancy({ root }), /operation_graph_not_measured:root_package_missing/);
});

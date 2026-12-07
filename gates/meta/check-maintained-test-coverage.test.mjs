// red-proof: fixture  a `dialogue-web/tests` file no script, workflow or project names: `test_file_orphan`; a script
//   that names it and a workflow step that invokes that script turns it green.
// red-proof: fixture  a `test:orphan` script naming one file while no workflow step invokes that script:
//   `test_file_runner_unreachable`.
// red-proof: fixture  one falsifier named by two reachable scripts: `test_file_runner_ambiguous`.
// red-proof: fixture  a `*Tests.cs` no `<IsTestProject>` project compiles: `test_file_not_compiled`; a project that does
//   compile it, run by a workflow's `dotnet test`, turns it green.
// red-proof: fixture  `from "bun:test"` in a `host/src` test: `host_test_imports_bun`; a relative `.ts` import:
//   `host_test_relative_source_import`; a root with no test file: exit 2.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { deriveMaintainedTestCoverage, globToRegExp, tokenCoversFile } from "./check-maintained-test-coverage.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = join(REPOSITORY_ROOT, "gates", "meta", "check-maintained-test-coverage.mjs");

/** One throwaway root holding the given files, keyed by their path inside it. */
function rootWith(files) {
  const root = mkdtempSync(join(tmpdir(), "maintained-test-coverage-"));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof contents === "string" ? contents : JSON.stringify(contents, null, 2),
      "utf8",
    );
  }
  return root;
}

/** The findings for one fixture tree, with the root removed again. */
async function findingsFor(files) {
  const root = rootWith(files);
  try {
    return await deriveMaintainedTestCoverage({ root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The CLI over one fixture root: what an operator sees, including the exit status. */
function runGate(root) {
  const result = spawnSync(process.execPath, [GATE, "--root", root, "--json"], { encoding: "utf8" });
  const lines = String(result.stdout).trim().split("\n");
  return { status: result.status, report: JSON.parse(lines.at(-1)), stderr: String(result.stderr) };
}

/** The codes a reading reported, in order, so a case can assert the whole set rather than one member of it. */
const codesOf = (reading) => reading.findings.map((finding) => finding.code);

/** A root whose one maintained-scope test file is named by a root script, which a workflow step invokes. */
const COVERED_ROOT = {
  "package.json": {
    name: "fixture",
    version: "0.0.0",
    scripts: { "test:covered": "node --test dialogue-web/tests/covered.test.mjs" },
  },
  ".github/workflows/ci.yml": "jobs:\n  gates:\n    steps:\n      - run: pnpm test:covered\n",
  "dialogue-web/tests/covered.test.mjs": "import test from 'node:test';\ntest('x', () => {});\n",
};

test("a runner that names a DIRECTORY claims what the directory holds, and one that names a FILE claims only it", async () => {
  // The directory form is what works through pnpm on Windows: a quoted glob reaches bun unexpanded, and bun then searches the
  // whole tree, finds nothing and exits 1. So the runner names a directory - and the gate must read that as its population.
  const byDirectory = await findingsFor({
    "package.json": { name: "fixture", version: "0.0.0", scripts: { "test:lib": "bun test tools/lib" } },
    ".github/workflows/ci.yml": "jobs:\n  gates:\n    steps:\n      - run: pnpm run test:lib\n",
    "tools/lib/one.test.mjs": "import test from 'node:test';\n",
    "tools/lib/two.test.mjs": "import test from 'node:test';\n",
  });
  assert.deepEqual(codesOf(byDirectory), [], "both files are claimed by the directory runner");
  assert.deepEqual(byDirectory.population[0].runners, ["scripts.test:lib"]);

  // The same shape naming a FILE claims that file alone: a sibling is an orphan, which is how a file/directory confusion
  // would show up rather than as a silent green.
  const byFile = await findingsFor({
    "package.json": { name: "fixture", version: "0.0.0", scripts: { "test:one": "bun test tools/lib/one.test.mjs" } },
    ".github/workflows/ci.yml": "jobs:\n  gates:\n    steps:\n      - run: pnpm run test:one\n",
    "tools/lib/one.test.mjs": "import test from 'node:test';\n",
    "tools/lib/two.test.mjs": "import test from 'node:test';\n",
  });
  assert.deepEqual(codesOf(byFile), ["test_file_orphan"]);
  assert.match(byFile.findings[0].detail, /two\.test\.mjs/u);
});

test("a test file its script names and a workflow step invokes is covered, and nothing is reported", async () => {
  const reading = await findingsFor(COVERED_ROOT);
  assert.deepEqual(codesOf(reading), []);
  assert.equal(reading.examined, 1, "the maintained scopes saw the fixture's one test file");
  assert.deepEqual(reading.population[0].runners, ["scripts.test:covered"]);
});

test("a test file no script, workflow or project names is an orphan, named with its scope", async () => {
  const reading = await findingsFor({
    "package.json": { name: "fixture", version: "0.0.0", scripts: {} },
    "dialogue-web/tests/orphan.test.mjs": "import test from 'node:test';\n",
  });
  assert.deepEqual(codesOf(reading), ["test_file_orphan"]);
  assert.match(reading.findings[0].detail, /dialogue-web\/tests\/orphan\.test\.mjs \(dialogue-web-tests\)/u);
});

test("a script that names the file but that no CI entry invokes leaves the file's runner unreachable", async () => {
  const reading = await findingsFor({
    "package.json": {
      name: "fixture",
      version: "0.0.0",
      scripts: { "test:orphan": "node --test dialogue-web/tests/covered.test.mjs" },
    },
    ".github/workflows/ci.yml": "jobs:\n  gates:\n    steps:\n      - run: pnpm lint\n",
    "dialogue-web/tests/covered.test.mjs": "import test from 'node:test';\n",
  });
  assert.deepEqual(codesOf(reading), ["test_file_runner_unreachable"]);
  assert.match(reading.findings[0].detail, /scripts\.test:orphan/u);
});

test("one falsifier named by two reachable scripts is ambiguous, and naming the pair is what makes it actionable", async () => {
  const reading = await findingsFor({
    "package.json": {
      name: "fixture",
      version: "0.0.0",
      scripts: {
        "test:first": "node --test dialogue-web/tests/covered.test.mjs",
        "test:second": "node --test dialogue-web/tests/covered.test.mjs",
      },
    },
    ".github/workflows/ci.yml":
      "jobs:\n  gates:\n    steps:\n      - run: pnpm test:first\n      - run: pnpm test:second\n",
    "dialogue-web/tests/covered.test.mjs": "import test from 'node:test';\n",
  });
  assert.deepEqual(codesOf(reading), ["test_file_runner_ambiguous"]);
  assert.match(reading.findings[0].detail, /scripts\.test:first, scripts\.test:second/u);
});

test("a workspace package's script names its neighbours package-relative, and that is a claim", async () => {
  const reading = await findingsFor({
    "package.json": {
      name: "fixture",
      version: "0.0.0",
      scripts: { "test:package": "pnpm --filter @fixture/pkg test" },
    },
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/pkg/package.json": {
      name: "@fixture/pkg",
      version: "0.0.0",
      scripts: { test: "node --test tests/pkg.test.mjs" },
    },
    "packages/pkg/tests/pkg.test.mjs": "import test from 'node:test';\n",
    ".github/workflows/ci.yml": "jobs:\n  gates:\n    steps:\n      - run: pnpm test:package\n",
  });
  assert.deepEqual(codesOf(reading), []);
  assert.deepEqual(reading.population[0].runners, ["packages/pkg:test"]);
});

test("a *Tests.cs no <IsTestProject> project compiles is red, and a test project a workflow runs turns it green", async () => {
  const uncompiled = await findingsFor({
    "package.json": { name: "fixture", version: "0.0.0", scripts: {} },
    "integrations/stardew/tests/LonelyTests.cs": "public sealed class LonelyTests { }\n",
  });
  assert.deepEqual(codesOf(uncompiled), ["test_file_not_compiled"]);

  const compiled = await findingsFor({
    "package.json": { name: "fixture", version: "0.0.0", scripts: {} },
    ".github/workflows/ci.yml":
      "jobs:\n  tests:\n    steps:\n      - run: dotnet test integrations/stardew/tests/Suite/Suite.csproj\n",
    "integrations/stardew/tests/Suite/Suite.csproj":
      '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <IsTestProject>true</IsTestProject>\n  </PropertyGroup>\n</Project>\n',
    "integrations/stardew/tests/Suite/CoveredTests.cs": "public sealed class CoveredTests { }\n",
  });
  assert.deepEqual(codesOf(compiled), []);
  assert.deepEqual(compiled.population[0].runners, ["csproj:integrations/stardew/tests/Suite/Suite.csproj"]);
});

test("a link-only row is the Mod's game-free subset, so a file compiled from its one location twice is not ambiguous", async () => {
  const project = (extra) =>
    '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <IsTestProject>true</IsTestProject>\n  </PropertyGroup>\n' +
    `  <ItemGroup>\n${extra}  </ItemGroup>\n</Project>\n`;
  const reading = await findingsFor({
    "package.json": { name: "fixture", version: "0.0.0", scripts: {} },
    ".github/workflows/ci.yml":
      "jobs:\n  tests:\n    steps:\n      - run: dotnet test integrations/stardew/tests/Suite/Suite.csproj\n",
    "integrations/stardew/tests/Suite/Suite.csproj": project(""),
    "integrations/stardew/tests/Subset/Subset.csproj": project(
      '    <Compile Include="..\\Suite\\CoveredTests.cs" Link="CoveredTests.cs" />\n',
    ),
    "integrations/stardew/tests/Suite/CoveredTests.cs": "public sealed class CoveredTests { }\n",
  });
  assert.deepEqual(codesOf(reading), []);
  assert.equal(reading.population[0].runners.length, 2, "both projects compile it");
});

test("a Host test the compiled suite covers is green, and bun:test or a .ts suffix import is red", async () => {
  const hostRoot = (source) => ({
    "package.json": {
      name: "fixture",
      version: "0.0.0",
      scripts: { test: "pnpm --filter @gamebuddy/companion-host test" },
    },
    "pnpm-workspace.yaml": "packages:\n  - host\n",
    "host/package.json": {
      name: "@gamebuddy/companion-host",
      version: "0.0.0",
      scripts: { test: "node scripts/run-tests.mjs" },
    },
    ".github/workflows/ci.yml": "jobs:\n  tests:\n    steps:\n      - run: pnpm test\n",
    "host/tsconfig.test.json": JSON.stringify({ include: ["src/**/*.ts"] }),
    "host/src/covered.test.ts": source,
  });

  const covered = await findingsFor(hostRoot("import { strictEqual } from 'node:assert';\n"));
  assert.deepEqual(codesOf(covered), []);
  assert.deepEqual(covered.population[0].runners, ["host-suite"]);

  const bun = await findingsFor(hostRoot("import { test } from 'bun:test';\n"));
  assert.deepEqual(codesOf(bun), ["host_test_imports_bun"]);

  const suffix = await findingsFor(hostRoot("import { producer } from './producer.ts';\n"));
  assert.deepEqual(codesOf(suffix), ["host_test_relative_source_import"]);
  assert.match(suffix.findings[0].detail, /\.\/producer\.ts/u);
});

test("a comment naming bun:test is not an import, and a workflow step discussed in a YAML comment is not a step", async () => {
  const reading = await findingsFor({
    "package.json": {
      name: "fixture",
      version: "0.0.0",
      scripts: { test: "pnpm --filter @gamebuddy/companion-host test" },
    },
    "pnpm-workspace.yaml": "packages:\n  - host\n",
    "host/package.json": {
      name: "@gamebuddy/companion-host",
      version: "0.0.0",
      scripts: { test: "node scripts/run-tests.mjs" },
    },
    ".github/workflows/ci.yml": "jobs:\n  tests:\n    steps:\n      # - run: pnpm test\n      - run: pnpm lint\n",
    "host/tsconfig.test.json": JSON.stringify({ include: ["src/**/*.ts"] }),
    "host/src/covered.test.ts":
      "// this replaced `from \"bun:test\"` with node:test\nimport { test } from 'node:test';\n",
  });
  assert.deepEqual(codesOf(reading), ["test_file_runner_unreachable"], "the commented-out step runs nothing");
  assert.doesNotMatch(JSON.stringify(reading.findings), /host_test_imports_bun/u);
});

test("the CLI exits 0 on a covered fixture, 1 naming the orphan, and 2 when it measured nothing", () => {
  const covered = rootWith(COVERED_ROOT);
  const orphan = rootWith({
    "package.json": { name: "fixture", version: "0.0.0", scripts: {} },
    "dialogue-web/tests/orphan.test.mjs": "import test from 'node:test';\n",
  });
  const empty = mkdtempSync(join(tmpdir(), "maintained-test-coverage-empty-"));
  try {
    assert.equal(runGate(covered).status, 0);
    const failed = runGate(orphan);
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.report.findings, ["test_file_orphan:dialogue-web/tests/orphan.test.mjs"]);
    assert.match(failed.stderr, /test_file_orphan:dialogue-web\/tests\/orphan\.test\.mjs/u);
    const blocked = runGate(empty);
    assert.equal(blocked.status, 2);
    assert.equal(blocked.report.status, "blocked");
    assert.equal(blocked.report.examined, 0);
    assert.match(blocked.stderr, /maintained_test_coverage_blocked/u);
  } finally {
    for (const root of [covered, orphan, empty]) rmSync(root, { recursive: true, force: true });
  }
});

test("the glob matcher treats ** as spanning directories and * as staying inside one", () => {
  assert.ok(globToRegExp("src/**/*.ts").test("src/a/b.test.ts"));
  assert.ok(globToRegExp("src/**/*.ts").test("src/a.test.ts"), "**/ matches no directory too");
  assert.ok(!globToRegExp("src/*.ts").test("src/a/b.test.ts"));
  assert.ok(tokenCoversFile("tests/*.test.mjs", "tests/x.test.mjs"));
  assert.ok(!tokenCoversFile("tests/*.test.mjs", "tests/nested/x.test.mjs"));
});

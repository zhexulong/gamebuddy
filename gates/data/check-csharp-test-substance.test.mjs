// red-proof: fixture  a `[Fact]` calling a producer and asserting nothing -> `csharp_test_asserts_nothing`; a case with
//   one `.Should().Be(...)` -> clean.
// red-proof: fixture  `.Should().NotBeNull()` alone -> `csharp_test_vacuous_assertion`; `catch { }` around the call ->
//   `csharp_test_bare_catch`; `if (x is null) return;` before the only assertion -> `csharp_test_silent_early_return`.
// red-proof: fixture  `[Fact(Skip = "")]` -> `csharp_test_skip_without_reason`; a stated reason is recorded by the ledger,
//   and the same record fails as `baseline_stale_entry` once the skip is gone; a root with no `Tests.cs` exits 2.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { auditCsharpTestSubstance, evaluateCsharpTestSubstance } from "./check-csharp-test-substance.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = join(REPOSITORY_ROOT, "gates", "data", "check-csharp-test-substance.mjs");

/** One throwaway root holding the given test files, keyed by their path inside it. */
function rootWith(files) {
  const root = mkdtempSync(join(tmpdir(), "csharp-test-substance-"));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents, "utf8");
  }
  return root;
}

/** The reading for one fixture, with the root removed again. */
async function readingFor(files) {
  const root = rootWith(files);
  try {
    return await auditCsharpTestSubstance({ root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The gate CLI over a fixture root: what an operator sees, including the exit status. */
function runGate(root, ...flags) {
  const result = spawnSync(process.execPath, [GATE, "--root", root, "--json", ...flags], { encoding: "utf8" });
  return {
    status: result.status,
    report: JSON.parse(String(result.stdout).trim().split("\n").at(-1)),
    stderr: String(result.stderr),
  };
}

/** The codes a reading reported, in order. */
const codesOf = (reading) => reading.findings.map((finding) => finding.code);

/** One C# test class whose single case has the given body. */
const csharpCase = (body, attribute = "[Fact]") =>
  [
    "using FluentAssertions;",
    "using Xunit;",
    "",
    "namespace GameBuddy.Stardew.Tests;",
    "",
    "public sealed class FixtureTests",
    "{",
    `    ${attribute}`,
    "    public void OneCase()",
    "    {",
    body
      .split("\n")
      .map((line) => `        ${line}`)
      .join("\n"),
    "    }",
    "}",
    "",
  ].join("\n");

test("a case that asserts nothing is red, and one assertion clears it", async () => {
  const silent = await readingFor({ "integrations/stardew/tests/FixtureTests.cs": csharpCase("Produce();") });
  assert.deepEqual(codesOf(silent), ["csharp_test_asserts_nothing"]);
  assert.equal(silent.examined, 1);
  assert.equal(silent.methods, 1);

  const asserting = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase('Produce().Should().Be("done");'),
  });
  assert.deepEqual(codesOf(asserting), []);
});

test("this tree's own assertions count: a local Assert helper, a throw, and a same-file asserting helper", async () => {
  const localAssert = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase('Assert(Produce() == "done", "the producer answers");'),
  });
  assert.deepEqual(codesOf(localAssert), []);

  const throwing = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase(
      'if (Produce() != "done") throw new InvalidOperationException("the producer answers");',
    ),
  });
  assert.deepEqual(codesOf(throwing), []);

  const helper = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": [
      "using FluentAssertions;",
      "using Xunit;",
      "",
      "namespace GameBuddy.Stardew.Tests;",
      "",
      "public sealed class FixtureTests",
      "{",
      "    [Fact]",
      "    public void OneCase()",
      "    {",
      "        RunIt();",
      "    }",
      "",
      "    private static void RunIt() { ExpectMore(); }",
      "",
      "    private static void ExpectMore() { Produce().Should().Be(1); }",
      "}",
      "",
    ].join("\n"),
  });
  assert.deepEqual(codesOf(helper), []);
});

test("presence-only assertions are vacuous, and a catch that asserts or reads the code is not bare", async () => {
  const vacuous = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase("Produce().Should().NotBeNull();"),
  });
  assert.deepEqual(codesOf(vacuous), ["csharp_test_vacuous_assertion"]);

  const bare = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase(
      'try { Produce(); } catch { }\nProduce().Should().Be("done");',
    ),
  });
  assert.deepEqual(codesOf(bare), ["csharp_test_bare_catch"]);

  const named = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase(
      'try { Produce(); } catch (Exception error) { error.Message.Should().Be("refused"); }\nProduce().Should().Be("done");',
    ),
  });
  assert.deepEqual(codesOf(named), []);
});

test("an early return before the assertion is silent, and a return after it is not", async () => {
  const silent = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase(
      'if (installation is null) return;\nProduce().Should().Be("done");',
    ),
  });
  assert.deepEqual(codesOf(silent), ["csharp_test_silent_early_return"]);
  assert.match(silent.findings[0].detail, /leaves at line/u);

  const after = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase('Produce().Should().Be("done");\nreturn;'),
  });
  assert.deepEqual(codesOf(after), []);
});

test("a skip with no reason is red, a stated reason is recorded, and a reason that is gone is stale", async () => {
  const silentSkip = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase('Produce().Should().Be("done");', '[Fact(Skip = "")]'),
  });
  assert.deepEqual(codesOf(silentSkip), ["csharp_test_skip_without_reason"]);

  const stated = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase(
      'Produce().Should().Be("done");',
      '[Fact(Skip = "needs the game install")]',
    ),
  });
  assert.deepEqual(codesOf(stated), ["csharp_test_skip_recorded"]);
  assert.match(stated.findings[0].detail, /needs the game install/u);

  const recorded = stated.findings.map((finding) => finding.key);
  const held = evaluateCsharpTestSubstance({ reading: stated, ledger: { recorded: new Set(recorded) } });
  assert.equal(held.status, "passed");
  const stale = evaluateCsharpTestSubstance({
    reading: { ...stated, findings: [] },
    ledger: { recorded: new Set(recorded) },
  });
  assert.equal(stale.status, "failed");
  assert.match(stale.findings[0].detail, /recorded but no longer observed/u);
});

test("a file tree-sitter cannot parse is counted and named rather than skipped", async () => {
  const reading = await readingFor({
    "integrations/stardew/tests/BrokenTests.cs": "public sealed class BrokenTests { void M( { }",
  });
  assert.deepEqual(codesOf(reading), ["csharp_test_file_unreadable"]);
  assert.equal(reading.unreadable.length, 1);
});

test("the CLI exits 0 on a clean fixture, 1 naming the silent case, and 2 when it measured nothing", () => {
  const clean = rootWith({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase('Produce().Should().Be("done");'),
  });
  const dirty = rootWith({ "integrations/stardew/tests/FixtureTests.cs": csharpCase("Produce();") });
  const empty = mkdtempSync(join(tmpdir(), "csharp-test-substance-empty-"));
  try {
    assert.equal(runGate(clean).status, 0);
    const failed = runGate(dirty);
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.report.findings, [
      "csharp_test_asserts_nothing:integrations/stardew/tests/FixtureTests.cs",
    ]);
    assert.match(failed.stderr, /csharp_test_asserts_nothing/u);
    const blocked = runGate(empty);
    assert.equal(blocked.status, 2);
    assert.equal(blocked.report.status, "blocked");
    assert.equal(blocked.report.examined, 0);
    assert.match(blocked.stderr, /csharp_test_substance_blocked/u);
  } finally {
    for (const root of [clean, dirty, empty]) rmSync(root, { recursive: true, force: true });
  }
});

test("a custom attribute ending in Fact is a case like any other", async () => {
  const silent = await readingFor({
    "integrations/stardew/tests/FixtureTests.cs": csharpCase("Produce();", "[GameFolderFact]"),
  });
  assert.equal(silent.methods, 1);
  assert.deepEqual(codesOf(silent), ["csharp_test_asserts_nothing"]);
});

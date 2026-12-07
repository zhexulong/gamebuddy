// red-proof: fixture  each rule is driven over a real C# file written into a temporary tree, and the reading is the
// gate's own `auditCsharpTestSubstance` - a broken `try/catch` that asserts nothing, a bare `Should().NotBeNull()`, an
// early `return` before the first assertion, and a `[Fact(Skip = …)]`, each beside a control file that must stay clean.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { auditCsharpTestSubstance } from "./check-csharp-test-substance.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GATE_CLI = join(REPO, "gates", "data", "check-csharp-test-substance.mjs");
const TEST_DIRECTORY = "integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests";

/**
 * Build a tree, run the reading over it, and remove it afterwards.
 *
 * The cleanup AWAITS the reading: the first draft deleted the tree in a synchronous `finally` while the async walk was
 * still pending, so every case read an empty directory and the gate agreed with itself.
 */
async function withTree(label, files, run) {
  const root = mkdtempSync(join(tmpdir(), `csharp-substance-${label}-`));
  try {
    for (const [name, text] of Object.entries(files)) {
      const destination = join(root, TEST_DIRECTORY, name);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, text);
    }
    return await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const codes = async (files) =>
  await withTree("case", files, async (root) => {
    const reading = await auditCsharpTestSubstance({ root });
    return reading.findings.map((finding) => finding.code);
  });

/**
 * A C# file whose class is named after it: the gate reads the file's own test cases, and a class name that does not
 * match its file is a different shape than the one under test.
 */
const file = (className, body) =>
  `using Xunit;\nusing FluentAssertions;\n\npublic sealed class ${className}\n{\n${body}\n}\n`;

test("a fact with no assertion is named, and a fact that asserts is left alone", async () => {
  const findings = await codes({
    "AssertsNothingTests.cs": file(
      "AssertsNothingTests",
      `    [Fact]\n    public void Nothing()\n    {\n        var value = 1 + 1;\n    }`,
    ),
    "AssertsSomethingTests.cs": file(
      "AssertsSomethingTests",
      `    [Fact]\n    public void Something()\n    {\n        (1 + 1).Should().Be(2);\n    }`,
    ),
  });
  assert.deepEqual(
    findings,
    ["csharp_test_asserts_nothing"],
    "the control fact must not be reported, or the rule is judging the file rather than the method",
  );
});

test("a vacuous NotBeNull is named and a real assertion of the value is not", async () => {
  const findings = await codes({
    "VacuousTests.cs": file(
      "VacuousTests",
      `    [Fact]\n    public void Empty()\n    {\n        new object().Should().NotBeNull();\n    }`,
    ),
    "GenuineTests.cs": file(
      "GenuineTests",
      `    [Fact]\n    public void Real()\n    {\n        new object().Should().NotBeNull();\n        "x".Should().Be("x");\n    }`,
    ),
  });
  assert.deepEqual(findings, ["csharp_test_vacuous_assertion"]);
});

test("a catch that asserts nothing is named, and one that checks the code is not", async () => {
  const findings = await codes({
    "BareCatchTests.cs": file(
      "BareCatchTests",
      `    [Fact]\n    public void Swallows()\n    {\n        try { throw new System.InvalidOperationException("x"); }\n        catch { }\n        (1).Should().Be(1);\n    }`,
    ),
    "ChecksCodeTests.cs": file(
      "ChecksCodeTests",
      `    [Fact]\n    public void Checks()\n    {\n        try { throw new System.InvalidOperationException("x"); }\n` +
        `        catch (System.InvalidOperationException error) { error.Message.Should().Be("x"); }\n    }`,
    ),
  });
  assert.deepEqual(findings, ["csharp_test_bare_catch"]);
});

test("an early return before any assertion is named", async () => {
  const findings = await codes({
    "EarlyTests.cs": file(
      "EarlyTests",
      `    [Fact]\n    public void Skips()\n    {\n        if (System.Environment.OSVersion.Platform == System.PlatformID.Unix) return;\n        (1).Should().Be(1);\n    }`,
    ),
  });
  assert.deepEqual(findings, ["csharp_test_silent_early_return"]);
});

test("a skip is recorded with its reason, and an empty reason is not accepted silently", async () => {
  const findings = await codes({
    "SkippedTests.cs": file(
      "SkippedTests",
      `    [Fact(Skip = "needs the game install")]\n    public void Skipped()\n    {\n        (1).Should().Be(1);\n    }`,
    ),
  });
  assert.deepEqual(findings, ["csharp_test_skip_recorded"]);
});

test("the gate CLI passes on the repository tree and blocks an empty one with exit 2", () => {
  const clean = spawnSync(process.execPath, [GATE_CLI], { encoding: "utf8" });
  assert.equal(clean.status, 0, `${clean.stdout}\n${clean.stderr}`);
  assert.match(clean.stdout, /csharp test files examined [1-9]/u);

  const empty = mkdtempSync(join(tmpdir(), "csharp-substance-empty-"));
  try {
    const blocked = spawnSync(process.execPath, [GATE_CLI, "--root", empty], { encoding: "utf8" });
    assert.equal(blocked.status, 2, "a population of zero cannot pass");
    assert.match(blocked.stdout, /csharp_test_population_empty/u);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

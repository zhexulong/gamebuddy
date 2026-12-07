// red-proof: fixture  a C# case writing `new Vector2(47, 12)` -> `test_hand_built_standing_coordinate`; the same file
//   asking `TileStopWindow.Centre(...)` -> clean, because the placement helper is the authority.
// red-proof: fixture  a C# case constructing `new BridgeExecutionRequest(...)` -> `test_hand_built_wire_value`.
// red-proof: fixture  a Host case calling `mock.module("./composition.js", …)` -> `test_stubbed_internal_collaborator`,
//   while `mock.module("node:fs/promises", …)` stays clean; a root with no test file exits 2.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { auditTestFixtureAuthority, evaluateTestFixtureAuthority } from "./check-test-fixture-authority.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = join(REPOSITORY_ROOT, "gates", "data", "check-test-fixture-authority.mjs");
const CSHARP_PROJECT =
  '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <IsTestProject>true</IsTestProject>\n  </PropertyGroup>\n</Project>\n';

/** One throwaway root holding the given files, keyed by their path inside it. */
function rootWith(files) {
  const root = mkdtempSync(join(tmpdir(), "test-fixture-authority-"));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents, "utf8");
  }
  return root;
}

/** The reading for one fixture, with the root removed again. */
async function readingFor(files) {
  const root = rootWith({
    "integrations/stardew/tests/Suite/Suite.csproj": CSHARP_PROJECT,
    ...files,
  });
  try {
    return await auditTestFixtureAuthority({ root });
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

/** One C# test class with the given case body. */
const csharpCase = (body) =>
  [
    "using Xunit;",
    "",
    "namespace GameBuddy.Stardew.Tests;",
    "",
    "public sealed class FixtureTests",
    "{",
    "    [Fact]",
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

test("a hand-picked standing tile is red, and the same file asking the placement helper is clean", () => {
  const handPicked = readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase("var tile = new Vector2(47, 12);"),
  });
  return handPicked.then((reading) => {
    assert.deepEqual(codesOf(reading), ["test_hand_built_standing_coordinate"]);
    assert.match(reading.findings[0].detail, /new Vector2\(47, 12\)/u);
    assert.equal(reading.csharpFiles.length, 1);
  });
});

test("a coordinate computed from a fixture value is not a hand-picked tile", () =>
  readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase("var tile = new Vector2(tileX, tileY);"),
  }).then((reading) => assert.deepEqual(codesOf(reading), [])));

test("the placement helper is the authority, so a file that calls it is not hand-picking tiles", () =>
  readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase(
      "var centre = TileStopWindow.Centre(47, 12);\nvar tile = new Vector2(47, 12);",
    ),
  }).then((reading) => assert.deepEqual(codesOf(reading), [])));

// The escape above is a WHOLE-FILE switch: one call clears every coordinate in the file. Two lanes reported the
// consequence (one call clearing fourteen coordinates nobody converted), so the gate must SAY how much it covered - "no
// findings" would otherwise read as "no literals" when it means "not judged".
test("the placement-helper escape is measured: it reports the files and coordinates it clears", async () => {
  const reading = await readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase(
      [
        "var centre = TileStopWindow.Centre(4, 5);",
        "var other = new Vector2(9, 9);",
        "var third = new Vector2(2, 2);",
      ].join("\n"),
    ),
  });

  assert.deepEqual(codesOf(reading), [], "the helper call clears the file, which is the rule");
  assert.equal(reading.helperClearedFiles, 1, "one file was covered by the escape");
  assert.equal(reading.helperClearedCoordinates, 2, "two hand-picked coordinates sit behind that one call");
});

test("a wire value built field by field is red", () =>
  readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase(
      'var request = new BridgeExecutionRequest("request_01", "idempotency_01");',
    ),
  }).then((reading) => {
    assert.deepEqual(codesOf(reading), ["test_hand_built_wire_value"]);
    assert.match(reading.findings[0].detail, /BridgeExecutionRequest/u);
  }));

test("a Host case stubbing a relative collaborator is red, and one stubbing an external boundary is not", async () => {
  const collaborator = await readingFor({
    "host/src/subject.test.ts": [
      'import { mock } from "node:test";',
      'await mock.module("./composition.js", { namedExports: { compose: () => undefined } });',
    ].join("\n"),
  });
  assert.deepEqual(codesOf(collaborator), ["test_stubbed_internal_collaborator"]);
  assert.match(collaborator.findings[0].detail, /\.\/composition\.js/u);

  const boundary = await readingFor({
    "host/src/subject.test.ts": [
      'import { mock } from "node:test";',
      'await mock.module("node:fs/promises", { namedExports: {} });',
    ].join("\n"),
  });
  assert.deepEqual(codesOf(boundary), []);
});

test("prose is not a fixture: a comment naming the constructor is not one, and an unparsed file is named", async () => {
  const comment = await readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase(
      "// this used to be new Vector2(47, 12)\nvar ok = 1;",
    ),
  });
  assert.deepEqual(codesOf(comment), []);

  const broken = await readingFor({
    "integrations/stardew/tests/Suite/BrokenTests.cs": "public sealed class BrokenTests { void M( { }",
  });
  assert.deepEqual(codesOf(broken), ["test_fixture_file_unreadable"]);
  assert.equal(broken.unreadable.length, 1);
});

test("the ledger holds a recorded finding, reddens a new one, and names a record that is gone", async () => {
  const reading = await readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase("var tile = new Vector2(47, 12);"),
  });
  const recorded = reading.findings.map((finding) => finding.key);
  const held = evaluateTestFixtureAuthority({ reading, ledger: { recorded: new Set(recorded) } });
  assert.equal(held.status, "passed");
  assert.equal(held.held, 1);

  const fresh = evaluateTestFixtureAuthority({ reading, ledger: { recorded: new Set() } });
  assert.equal(fresh.status, "failed");
  assert.deepEqual(
    fresh.findings.map((finding) => finding.code),
    ["test_hand_built_standing_coordinate"],
  );

  const stale = evaluateTestFixtureAuthority({
    reading: { ...reading, findings: [] },
    ledger: { recorded: new Set(["test_hand_built_wire_value::host/src/gone.test.ts::ActionSurface"]) },
  });
  assert.equal(stale.status, "failed");
  assert.match(stale.findings[0].detail, /recorded but no longer observed/u);
});

test("the CLI exits 0 on a clean fixture, 1 naming the hand-built tile, and 2 when it measured nothing", () => {
  const clean = rootWith({
    "integrations/stardew/tests/Suite/Suite.csproj": CSHARP_PROJECT,
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase("var tile = new Vector2(tileX, tileY);"),
  });
  const dirty = rootWith({
    "integrations/stardew/tests/Suite/Suite.csproj": CSHARP_PROJECT,
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase("var tile = new Vector2(47, 12);"),
  });
  const empty = mkdtempSync(join(tmpdir(), "test-fixture-authority-empty-"));
  try {
    assert.equal(runGate(clean).status, 0);
    const failed = runGate(dirty);
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.report.findings, [
      "test_hand_built_standing_coordinate:integrations/stardew/tests/Suite/FixtureTests.cs",
    ]);
    assert.match(failed.stderr, /test_hand_built_standing_coordinate/u);
    const blocked = runGate(empty);
    assert.equal(blocked.status, 2);
    assert.equal(blocked.report.status, "blocked");
    assert.equal(blocked.report.examined, 0);
    assert.match(blocked.stderr, /test_fixture_authority_blocked/u);
  } finally {
    for (const root of [clean, dirty, empty]) rmSync(root, { recursive: true, force: true });
  }
});

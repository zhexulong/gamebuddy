// red-proof: fixture  a C# case standing a body at a tile it picked (`var tile = new Vector2(47, 12);
//   actor.position.Set(new Vector2(tile.X * 64 + 8, tile.Y * 64))`) -> `test_hand_built_standing_coordinate`, while the
//   same tile handed to `TileStopWindow.Centre(...)` is cleared and counted as a placement-helper argument.
// red-proof: fixture  a `(skill, level)` pair seeded into `Farmer.newLevels` -> not a coordinate: cleared by the reader it
//   feeds, in a file that also calls the placement helper.
// red-proof: fixture  a world model beside a placement-helper call -> every literal is still judged on its own.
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
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { auditTestFixtureAuthority, evaluateTestFixtureAuthority } from "./check-test-fixture-authority.mjs";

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
    stdout: String(result.stdout),
    report: JSON.parse(String(result.stdout).trim().split("\n").at(-1)),
    stderr: String(result.stderr),
  };
}

/** The codes a reading reported, in order. */
const codesOf = (reading) => reading.findings.map((finding) => finding.code);

/** The reasons the cleared coordinates were cleared for, in source order. */
const clearedReasons = (reading) => reading.cleared.map((entry) => entry.reason);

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

test("a coordinate the case never shows a producer for is red", () =>
  readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase("var tile = new Vector2(47, 12);"),
  }).then((reading) => {
    assert.deepEqual(codesOf(reading), ["test_hand_built_standing_coordinate"]);
    assert.match(reading.findings[0].detail, /new Vector2\(47, 12\)/u);
    assert.equal(reading.csharpFiles.length, 1);
  }));

test("a coordinate computed from a fixture value is not a hand-picked tile", () =>
  readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase("var tile = new Vector2(tileX, tileY);"),
  }).then((reading) => assert.deepEqual(codesOf(reading), [])));

// THE RULE THIS FILE WAS REWRITTEN FOR. The case that stands a body at a tile it picked is the defect; the case that asks
// the placement helper where the body stops is the authority, and the helper clears ITS OWN argument - measured per
// literal, so a second coordinate beside it is still read.
test("a body stood at a tile the case picked is red, and the same tile through the helper is cleared and counted", async () => {
  const picked = await readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase(
      [
        "Farmer actor = CreateActor(1001);",
        "var tile = new Vector2(47, 12);",
        "actor.position.Set(new Vector2(tile.X * 64 + 8, tile.Y * 64));",
      ].join("\n"),
    ),
  });
  assert.deepEqual(
    codesOf(picked),
    ["test_hand_built_standing_coordinate"],
    "the tile becomes the body's position, so the case is standing a body at a coordinate it invented",
  );
  assert.match(picked.findings[0].detail, /the body's position \(actor\.position\.Set\)/u);
  assert.match(picked.findings[0].detail, /TileStopWindow\.Centre/u);

  const throughTheHelper = await readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase(
      [
        "Farmer actor = CreateActor(1001);",
        "var tile = new Vector2(47, 12);",
        "MoveStandingPixelTo(actor, TileStopWindow.Centre(tile));",
      ].join("\n"),
    ),
  });
  assert.deepEqual(
    codesOf(throughTheHelper),
    [],
    "the helper produces the pixel, so the tile is the authority's argument",
  );
  assert.equal(throughTheHelper.helperArguments, 1, "the escape that remains is per literal, and it is counted");
  assert.deepEqual(clearedReasons(throughTheHelper), ["argument of TileStopWindow.Centre"]);
});

// The `(skill, level)` pair a level-up is: `Farmer.newLevels` holds `Point`s whose two numbers are NOT a coordinate, so a
// whole-file rule could not tell it from a standing tile. Its own reader says so, in a file that also calls the helper -
// which is what makes this a per-literal judgement rather than a file switch.
test("a Farmer.newLevels pair is cleared by the reader it feeds, in a file that also calls the helper", async () => {
  const reading = await readingFor({
    "integrations/stardew/tests/Suite/FixtureTests.cs": csharpCase(
      [
        "var centre = TileStopWindow.Centre(new Vector2(4, 5));",
        "Farmer actor = CreateActor(1001);",
        "SeedPendingLevelUps(actor, new Point(4, 5));",
      ].join("\n"),
    ),
  });
  assert.deepEqual(
    codesOf(reading),
    [],
    "a pair is not a body's position, and the placement helper does not decide that",
  );
  assert.equal(reading.helperArguments, 1, "only the helper's own argument is the helper's escape");
  assert.deepEqual(
    clearedReasons(reading),
    ["argument of TileStopWindow.Centre", "argument of SeedPendingLevelUps"],
    "the helper argument is cleared by the helper and the pair by its own reader - never by the file's contents",
  );
});

// The measured regression: `source.includes("TileStopWindow.Centre")` cleared fourteen coordinates nobody converted, so
// "no findings" read as "no literals" when it meant "not judged". Each literal below is judged on its own, and an
// operator can print every clearance beside its reason.
test("a world model beside a placement-helper call is still judged literal by literal, and each clearance is printed", async () => {
  const root = rootWith({
    "integrations/stardew/tests/Suite/Suite.csproj": CSHARP_PROJECT,
    "integrations/stardew/tests/Suite/FixtureTests.cs": [
      "using Microsoft.Xna.Framework;",
      "using Xunit;",
      "",
      "namespace GameBuddy.Stardew.Tests;",
      "",
      "public sealed class FixtureTests",
      "{",
      "    private static bool Room(Point tile) => tile == new Point(3, 3);",
      "",
      "    [Fact]",
      "    public void OneCase()",
      "    {",
      "        var centre = TileStopWindow.Centre(new Vector2(4, 5));",
      "        var stray = new Vector2(9, 9);",
      "    }",
      "}",
      "",
    ].join("\n"),
  });
  try {
    const reading = await auditTestFixtureAuthority({ root });
    assert.equal(reading.standingTilesJudged, 3, "three coordinate literals, and every one of them is read");
    assert.deepEqual(
      codesOf(reading),
      ["test_hand_built_standing_coordinate"],
      "the helper call clears its argument only",
    );
    assert.match(reading.findings[0].detail, /new Vector2\(9, 9\)/u);
    assert.equal(reading.helperArguments, 1, "one literal is the helper's own argument");
    assert.deepEqual(
      clearedReasons(reading),
      ["compared in a world predicate", "argument of TileStopWindow.Centre"],
      "the world model is cleared for its own reason, and the reason is printed beside the helper's",
    );

    const printed = runGate(root, "--cleared").stdout;
    assert.match(
      printed,
      /FixtureTests\.cs: new Point\(3, 3\) -> compared in a world predicate/u,
      "a clearance says why",
    );
    assert.match(printed, /new Vector2\(4, 5\) -> argument of TileStopWindow\.Centre/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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

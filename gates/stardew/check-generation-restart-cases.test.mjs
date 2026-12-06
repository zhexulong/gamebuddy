// red-proof: inject  a receiver that orders frames by a generation floor and a sender whose counter has no initializer ->
//   `activeGeneration is seeded from 0` and `a generation floor (…generationFloor) has no restart case`, exit 1; a
//   clock-seeded counter with one test that feeds a clock generation into `TryApplySemantic` reads clean; a tree with no
//   floor is blocked rather than green (gates/stardew/check-generation-restart-cases.test.mjs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { check } from "./check-generation-restart-cases.mjs";

function fixture(production, tests) {
  const root = mkdtempSync(join(tmpdir(), "gm-generation-"));
  const mod = join(root, "integrations", "stardew");
  const testDirectory = join(mod, "tests", "GameBuddy.Stardew.Integration.Tests");
  mkdirSync(testDirectory, { recursive: true });
  for (const [name, body] of Object.entries(production)) writeFileSync(join(mod, name), body);
  for (const [name, body] of Object.entries(tests)) writeFileSync(join(testDirectory, name), body);
  return root;
}

const BOARD = [
  "internal sealed class Board",
  "{",
  "    private long acceptedGeneration;",
  "    private long generationFloor;",
  "    internal bool Orders(CompanionStatusMessage frame) => frame.Generation > this.acceptedGeneration;",
  "    internal void Raise() => this.generationFloor = this.acceptedGeneration;",
  "}",
].join("\n");

test("a counter that restarts at zero, and a floor with no restart case, are both findings", () => {
  const root = fixture(
    { "Board.cs": BOARD, "Pipe.cs": "internal sealed class Pipe { private long activeGeneration; }" },
    { "BoardTests.cs": "[Fact] public void AppliesAFrame() { board.TryApplySemantic(new CompanionStatusMessage(1, 1), 0); }" },
  );
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("activeGeneration is seeded from 0 (no initializer)")),
      `a per-process counter restarts in the next process: ${JSON.stringify(findings)}`,
    );
    assert.ok(
      findings.some((finding) => finding.includes("has no restart case")),
      `nothing feeds a frame a restarted sender would produce: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a clock-seeded counter with one restart case reads clean", () => {
  const root = fixture(
    {
      "Board.cs": BOARD,
      "Pipe.cs": "internal sealed class Pipe { private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }",
    },
    {
      "BoardTests.cs": [
        "[Fact]",
        "public void ARestartedClientIsNewerThanTheFloor()",
        "{",
        "    long restarted = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();",
        "    // The receiver this restart belongs to: Board.generationFloor.",
        "    new Board().Tick(0);",
        "    board.TryApplySemantic(new CompanionStatusMessage(restarted, 1), 0);",
        "}",
      ].join("\n"),
    },
  );
  try {
    assert.deepEqual(check(root).findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a comment that mentions the clock and the frame covers nothing, because a sentence is not a case", () => {
  const root = fixture(
    {
      "Board.cs": BOARD,
      "Pipe.cs": "internal sealed class Pipe { private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }",
    },
    {
      "BoardTests.cs": [
        "[Fact]",
        "public void MentionsTheShapeWithoutTestingIt()",
        "{",
        "    // DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() and CompanionStatusMessage(restarted, 1)",
        "}",
      ].join("\n"),
    },
  );
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("has no restart case")),
      `a commented-out case is not a case: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tree with no generation floor is blocked, because a walk that finds nothing agrees with itself", () => {
  const root = fixture({ "Plain.cs": "internal sealed class Plain { }" }, {});
  try {
    assert.equal(check(root).floors.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

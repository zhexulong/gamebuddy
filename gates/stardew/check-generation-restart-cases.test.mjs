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
    {
      "BoardTests.cs":
        "[Fact] public void AppliesAFrame() { board.TryApplySemantic(new CompanionStatusMessage(1, 1), 0); }",
    },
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
      "Pipe.cs":
        "internal sealed class Pipe { private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }",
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
      "Pipe.cs":
        "internal sealed class Pipe { private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }",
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

test("a new generation-ordered receiver that omits IEpochOrderedReceiver is caught immediately", () => {
  const root = fixture(
    {
      "Board.cs": [
        "internal interface IEpochOrderedReceiver { }",
        "internal sealed class Board : IEpochOrderedReceiver { private long acceptedGeneration; internal bool Orders(CompanionStatusMessage f) => f.Generation > this.acceptedGeneration; }",
      ].join("\n"),
      "OrphanReceiver.cs":
        "internal sealed class OrphanReceiver { private long acceptedEpoch; internal bool Orders(CompanionStatusMessage f) => f.Generation > this.acceptedEpoch; }\n",
      "Pipe.cs":
        "internal sealed class Pipe { private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }\n",
    },
    {
      "ContractTests.cs":
        "[Fact] public void Contract() { _ = typeof(IEpochOrderedReceiver); long c = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); board.TryApplySemantic(new CompanionStatusMessage(c, 1), 0); }\n",
    },
  );
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("does not implement IEpochOrderedReceiver")),
      `an orphan receiver must not bypass the reflection contract: ${JSON.stringify(findings)}`,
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

test("an untested non-status floor in another session class is caught even when status tests exist", () => {
  const root = fixture(
    {
      "Board.cs": [
        "internal interface IEpochOrderedReceiver { }",
        "internal sealed class Board : IEpochOrderedReceiver { private long acceptedGeneration; internal bool Orders(CompanionStatusMessage f) => f.Generation > this.acceptedGeneration; }",
      ].join("\n"),
      "Session.cs": [
        "internal sealed record CancelReq(long CancelEpoch);",
        "internal sealed class Session {",
        "    internal bool TryCancel(CancelReq next, CancelReq current) => next.CancelEpoch < current.CancelEpoch;",
        "}",
      ].join("\n"),
      "Pipe.cs":
        "internal sealed class Pipe { private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }\n",
    },
    {
      "SessionTests.cs": [
        "[Fact] public void Contract() { _ = typeof(IEpochOrderedReceiver); }",
        "[Fact] public void OtherSessionTest() { _ = typeof(Session); }",
      ].join("\n"),
    },
  );
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some(
        (finding) => finding.includes("Session.cs") && finding.includes("CancelEpoch) has no restart case"),
      ),
      `an untested non-status floor must fail even if the class name is mentioned elsewhere: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unrelated test naming StopEpoch and InvalidInput does not excuse an untested TryStop floor", () => {
  const root = fixture(
    {
      "Authority.cs": [
        "internal sealed record Prog(long StopEpoch);",
        "internal sealed class Authority {",
        "    internal bool TryStop(Prog p, long stopEpoch) => stopEpoch <= p.StopEpoch;",
        "}",
      ].join("\n"),
      "Pipe.cs":
        "internal sealed class Pipe { private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }\n",
    },
    {
      "AuthorityTests.cs":
        '[Fact] public void RejectsAdmission() { var err = "InvalidInput"; _ = nameof(Prog.StopEpoch); }\n',
    },
  );
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some(
        (finding) =>
          finding.includes("Authority.cs") &&
          finding.includes("StopEpoch) has no restart case: no test exercises TryStop"),
      ),
      JSON.stringify(findings),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// red-proof: inject  a board declaring `Tick(long)` with no caller outside its own file, and a `private long activeGeneration;`
//   with no initializer -> `Tick(long) has no production call site` and `activeGeneration is seeded from 0 (no initializer)`,
//   exit 1 (gates/stardew/check-state-machine-clocks.test.mjs). The same fixture with a caller in another file and a
//   clock-seeded counter reads clean, and a tree with no Mod sources is blocked rather than green.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { check } from "./check-state-machine-clocks.mjs";

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "gm-clocks-"));
  const mod = join(root, "integrations", "stardew");
  mkdirSync(mod, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(mod, name), body);
  return root;
}

test("a clocked machine nobody drives, and a counter seeded from zero, are both findings", () => {
  const root = fixture({
    "Board.cs": "internal sealed class Board { internal void Tick(long nowMs) { } }\n",
    "Pipe.cs": [
      "internal sealed class Pipe",
      "{",
      "    private long activeGeneration;",
      "    internal long Next() => Interlocked.Increment(ref this.activeGeneration);",
      "}",
    ].join("\n").concat("\n"),
  });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("Board.cs: Tick(long) has no production call site")),
      `a board only its own frame handler ticks is a clock nobody advances: ${JSON.stringify(findings)}`,
    );
    assert.ok(
      findings.some((finding) => finding.includes("activeGeneration") && finding.includes("seeded from 0")),
      `a per-process counter from zero restarts in the next process: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a driven board with a clock-seeded counter reads clean", () => {
  const root = fixture({
    "Board.cs": "internal sealed class Board { internal void Tick(long nowMs) { if (nowMs > this.ExpiresAtMs) return; } internal long ExpiresAtMs; }\n",
    "Frame.cs": "internal sealed class Frame { private readonly Board board = new(); void Step(long now) { this.board.Tick(now); } }\n",
    "Pipe.cs": [
      "internal sealed class Pipe",
      "{",
      "    private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();",
      "    internal long Next() => Interlocked.Increment(ref this.activeGeneration);",
      "}",
    ].join("\n").concat("\n"),
  });
  try {
    assert.deepEqual(check(root).findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a bound that reads itself inside its own assignment is dead state, not a bound", () => {
  // MEASURED 2026-12-06, on the real tree: `generationFloor` was raised on every disconnect
  // (`generationFloor = Math.Max(generationFloor, accepted)`) and consulted by nothing after the ordering moved to the
  // connection epoch. The first version of this rule counted the mention inside the assignment as a read and passed it.
  const root = fixture({
    "Board.cs": [
      "internal sealed class Board",
      "{",
      "    private long generationFloor;",
      "    internal void Raise(long accepted) { this.generationFloor = System.Math.Max(this.generationFloor, accepted); }",
      "}",
      "internal sealed class Frame { private readonly Board board = new(); void Step(long now) { this.board.Raise(now); } }",
    ].join("\n"),
  });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("generationFloor is written and never read outside its own assignment")),
      `a bound nobody consults is dead state: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a declared clocked machine nobody drives is a finding, whatever its method is called", () => {
  const root = fixture({
    "Board.cs": "internal sealed class Board : IClockedGameState { public void Tick(long nowMs) { } }\n",
  });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("Board implements IClockedGameState and nothing outside it calls Tick")),
      `the interface is the population, so an undriven member of it is named: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lifetime field nothing reads is a timer nobody honours", () => {
  const root = fixture({
    "Board.cs": [
      "internal sealed class Board",
      "{",
      "    internal void Tick(long nowMs) { _ = nowMs; }",
      "    private long requestedSinceMs;",
      "}",
    ].join("\n").concat("\n"),
    "Frame.cs": "internal sealed class Frame { private readonly Board board = new(); void Step(long now) { this.board.Tick(now); } }\n",
  });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("requestedSinceMs is written and never read outside its own assignment")),
      `a declared lifetime with no reader is a bound nothing enforces: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
    "Pipe.cs": "internal sealed class Pipe { private long activeGeneration; }\n",
  });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("Board.cs: Tick(long) has no production call site")),
      `a board only its own frame handler ticks is a clock nobody advances: ${JSON.stringify(findings)}`,
    );
    assert.ok(
      findings.some((finding) => finding.includes("activeGeneration is seeded from 0")),
      `a per-process counter from zero restarts in the next process: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a driven board with a clock-seeded counter reads clean", () => {
  const root = fixture({
    "Board.cs": "internal sealed class Board { internal void Tick(long nowMs) { _ = this.ExpiresAtMs; } internal long ExpiresAtMs; }\n",
    "Entry.cs": "internal sealed class Entry { private readonly Board board = new(); void Frame() { this.board.Tick(1); } }\n",
    "Pipe.cs": "internal sealed class Pipe { private long activeGeneration = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }\n",
  });
  try {
    assert.deepEqual(check(root).findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lifetime field nothing reads is a timer nobody honours", () => {
  const root = fixture({
    "Entry.cs": [
      "internal sealed class Entry",
      "{",
      "    private readonly Board board = new();",
      "    void Frame() { this.board.Tick(1); }",
      "}",
      "",
      "internal sealed class Board",
      "{",
      "    internal void Tick(long nowMs) { }",
      "    private long requestedSinceMs;",
      "}",
    ].join("\n"),
  });
  try {
    const { findings } = check(root);
    assert.ok(
      findings.some((finding) => finding.includes("requestedSinceMs is declared and never read")),
      `a declared lifetime with no reader is a bound nothing enforces: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

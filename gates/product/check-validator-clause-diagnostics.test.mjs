// red-proof: inject  a multi-clause validator collapsing 4 predicates into `"invalid_probe"` without a fault helper -> fails RED (`collapsed_validator_refusal`), and stale baseline / empty `host/src` fail or exit blocked.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkValidatorClauseDiagnostics } from "./check-validator-clause-diagnostics.mjs";

function fixture(files, recorded = []) {
  const root = mkdtempSync(join(tmpdir(), "validator-diag-"));
  const hostSrc = join(root, "host", "src");
  mkdirSync(hostSrc, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    writeFileSync(join(hostSrc, rel), body, "utf8");
  }
  const baselinePath = join(root, "baseline.json");
  writeFileSync(baselinePath, JSON.stringify({ recorded }), "utf8");
  return { root, baselinePath };
}

test("empty host/src blocks with exit-status blocked instead of passing vacuously", () => {
  const { root, baselinePath } = fixture({});
  try {
    const verdict = checkValidatorClauseDiagnostics({ root, baselinePath });
    assert.equal(verdict.status, "blocked");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches both multi-conjunct ternary collapse and multi-return collapse RED", () => {
  const { root, baselinePath } = fixture({
    "validators.ts": [
      "export function validateFrameA(v: any): string | null {",
      '  return v && v.a && v.b && v.c && v.d ? null : "invalid_frame_a";',
      "}",
      "export function validateFrameB(v: any): string | null {",
      '  if (!v.a) return "invalid_frame_b";',
      '  if (!v.b) return "invalid_frame_b";',
      '  if (!v.c) return "invalid_frame_b";',
      "  return null;",
      "}",
    ].join("\n"),
  });
  try {
    const verdict = checkValidatorClauseDiagnostics({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(verdict.findings.some((f) => f.key === "host/src/validators.ts::validateFrameA::invalid_frame_a"));
    assert.ok(verdict.findings.some((f) => f.key === "host/src/validators.ts::validateFrameB::invalid_frame_b"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("passes cleanly when a validator delegates to a multi-clause Fault helper", () => {
  const { root, baselinePath } = fixture({
    "validators.ts": [
      "export function frameAFault(v: any): string | null {",
      '  if (!v.a) return "a";',
      '  if (!v.b) return "b";',
      '  if (!v.c) return "c";',
      "  return null;",
      "}",
      "export function validateFrameA(v: any): string | null {",
      '  return frameAFault(v) === null ? null : "invalid_frame_a";',
      "}",
    ].join("\n"),
  });
  try {
    const verdict = checkValidatorClauseDiagnostics({ root, baselinePath });
    assert.equal(verdict.status, "passed", JSON.stringify(verdict.findings));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stale baseline entry fails once resolved", () => {
  const { root, baselinePath } = fixture(
    {
      "validators.ts": [
        "export function frameFault(v: any): string | null {",
        '  if (!v.a) return "a";',
        '  if (!v.b) return "b";',
        "  return null;",
        "}",
        'export function validateFrame(v: any): string | null { return frameFault(v) === null ? null : "invalid_frame"; }',
      ].join("\n"),
    },
    ["host/src/validators.ts::validateFrame::invalid_frame"],
  );
  try {
    const verdict = checkValidatorClauseDiagnostics({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(verdict.findings.some((f) => f.rule === "stale_validator_diagnostics_baseline"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("real repository passes cleanly with extracted protocol-frame-diagnostics clean of baseline", () => {
  const verdict = checkValidatorClauseDiagnostics();
  assert.equal(verdict.status, "passed", JSON.stringify(verdict.findings));
  assert.ok(verdict.validators >= 15);
});

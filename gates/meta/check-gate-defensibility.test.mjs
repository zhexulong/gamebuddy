// red-proof: inject  gates with raw regex matching over unstripped source, raw brace-depth walking, naive C# string stripping erasing $"...", half-surface AccessTools/ReadConfig checks, and whole-tree .values().some(includes) checks -> each fails with its named finding code (`gate_raw_source_matcher`, `gate_raw_brace_depth_walk`, `gate_csharp_interpolated_string_strip`, `gate_half_surface_coverage`, `gate_whole_tree_token_satisfaction`), and empty `gates/` returns `status: "blocked"` (gates/meta/check-gate-defensibility.test.mjs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkGateDefensibility } from "./check-gate-defensibility.mjs";

function gateFixture(gates, baseline = []) {
  const root = mkdtempSync(join(tmpdir(), "gm-defensibility-"));
  const metaDir = join(root, "gates", "meta");
  const toolsDir = join(root, "tools");
  mkdirSync(metaDir, { recursive: true });
  mkdirSync(toolsDir, { recursive: true });
  for (const [rel, body] of Object.entries(gates)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, body);
  }
  const baselinePath = join(toolsDir, "gate-defensibility-baseline.json");
  writeFileSync(baselinePath, JSON.stringify({ recorded: baseline }, null, 2));
  return { root, baselinePath };
}

test("blocks with status=blocked when gates/ contains no gate files", () => {
  const { root, baselinePath } = gateFixture({});
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "blocked");
    assert.equal(verdict.reason, "population_empty");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches raw unstripped regex scanning, raw brace walking, and naive C# string stripping RED", () => {
  const { root, baselinePath } = gateFixture({
    "gates/stardew/check-raw-regex.mjs": [
      'import { readFileSync } from "node:fs";',
      "export function scan(p) {",
      '  const s = readFileSync(p, "utf8");',
      '  return p.endsWith(".cs") && /\\bBadCall\\(/u.test(s);',
      "}",
    ].join("\n"),
    "gates/stardew/check-raw-brace.mjs": [
      'import { readFileSync } from "node:fs";',
      "function withoutComments(s) { return s.replace(/\\/\\/[^\\n]*/g, ''); }",
      "export function span(p) {",
      '  const s = p.endsWith(".cs") ? withoutComments(readFileSync(p, "utf8")) : "";',
      '  for (const ch of s) { if (ch === "{") return 1; }',
      "  return 0;",
      "}",
    ].join("\n"),
    "gates/stardew/check-naive-strip.mjs": [
      'import { readFileSync } from "node:fs";',
      "function strip(s) {",
      '  return s.replace(/"(?:[^"\\\\]|\\\\.)*"/gu, "\\"\\"");',
      "}",
      "export function scan(p) {",
      '  return p.endsWith(".cs") ? strip(readFileSync(p, "utf8")) : "";',
      "}",
    ].join("\n"),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(verdict.findings.some((f) => f.key === "gates/stardew/check-raw-regex.mjs::gate_raw_source_matcher"));
    assert.ok(verdict.findings.some((f) => f.key === "gates/stardew/check-raw-brace.mjs::gate_raw_brace_depth_walk"));
    assert.ok(
      verdict.findings.some(
        (f) => f.key === "gates/stardew/check-naive-strip.mjs::gate_csharp_interpolated_string_strip",
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches half-surface blind spots and whole-tree token satisfaction RED", () => {
  const { root, baselinePath } = gateFixture({
    "gates/stardew/check-reflection-half.mjs": [
      "const LOOKUP = /AccessTools\\.Method\\(/gu;",
      "export { LOOKUP };",
    ].join("\n"),
    "gates/stardew/check-config-half.mjs": ["const READ = /\\bReadConfig\\s*\\(/gu;", "export { READ };"].join("\n"),
    "gates/stardew/check-whole-tree-token.mjs": [
      'const shipped = new Map([["a.cs", "ok"]]);',
      'export const miss = ["tok"].filter((t) => ![...shipped.values()].some((text) => text.includes(t)));',
    ].join("\n"),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(
      verdict.findings.some((f) => f.key === "gates/stardew/check-reflection-half.mjs::gate_half_surface_coverage"),
    );
    assert.ok(
      verdict.findings.some((f) => f.key === "gates/stardew/check-config-half.mjs::gate_half_surface_coverage"),
    );
    assert.ok(
      verdict.findings.some(
        (f) => f.key === "gates/stardew/check-whole-tree-token.mjs::gate_whole_tree_token_satisfaction",
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("shrinking ratchet rejects stale baseline entries once fixed", () => {
  const { root, baselinePath } = gateFixture({ "gates/meta/check-clean.mjs": "export const ok = true;\n" }, [
    "gates/meta/check-clean.mjs::gate_raw_source_matcher",
  ]);
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(verdict.findings.some((f) => f.rule === "stale_gate_defensibility_baseline"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("legacy tools/ check- and audit- gate files are also governed and catch defects red", () => {
  const { root, baselinePath } = gateFixture({
    "tools/check-legacy-raw.mjs": [
      'import { readFileSync } from "node:fs";',
      'const hit = /\\bFoo\\(/gu.test(readFileSync("a.cs", "utf8"));',
      "export { hit };",
    ].join("\n"),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(verdict.findings.some((f) => f.key === "tools/check-legacy-raw.mjs::gate_raw_source_matcher"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("real repository passes cleanly with zero unrecorded defensibility defects", () => {
  const verdict = checkGateDefensibility();
  assert.equal(verdict.status, "passed", JSON.stringify(verdict.findings));
  assert.ok(verdict.examined >= 200);
});

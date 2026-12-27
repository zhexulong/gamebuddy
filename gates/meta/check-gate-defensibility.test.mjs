// red-proof: inject  gates with raw regex matching over unstripped source, raw brace-depth walking, naive C# string stripping erasing $"...", half-surface AccessTools/ReadConfig checks, and whole-tree .values().some(includes) checks -> each fails with its named finding code (`gate_raw_source_matcher`, `gate_raw_brace_depth_walk`, `gate_csharp_interpolated_string_strip`, `gate_half_surface_coverage`, `gate_whole_tree_token_satisfaction`), and empty `gates/` returns `status: "blocked"` (gates/meta/check-gate-defensibility.test.mjs).
// red-proof: inject  an AST gate whose parse sits in a `try`/`catch` that `continue`s without recording what it could not read ->
//   `gate_silent_unreadable_ast` names it, while the same gate recording `unparsed` stays clean; a gate importing
//   `gates/registry.mjs` that scans the literal directories `["gates/meta"]` -> `gate_narrow_literal_directory_scope`, while
//   the same gate deriving its files from `gateFiles()` stays clean; a gate holding
//   `const ACTION_FAMILIES = ["move_to_tile", …]` -> `gate_hand_maintained_member_enumeration`, while a
//   `RED_PROOF_CASES` array and an array of prose sentences stay clean
//   (gates/meta/check-gate-defensibility.test.mjs).
// red-proof: inject  a gate exporting a `*_RULINGS` or `*_BINDINGS` table with an `action:`/`actionId:` entry and no
//   comment-free executable probe outside its own unit test -> `gate_ruling_table_without_executable_probe`, while an
//   integration test referencing the gate and ruling table stays clean; a gate scanning C# for `HasContextTag` without
//   `HasBaseTag` or uppercase `Is[A-Z]` without lowercase `is[A-Z]` -> Rule 4 (`gate_half_surface_coverage`), while
//   the paired scan stays clean (gates/meta/check-gate-defensibility.test.mjs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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

/** The gate a story about a shrinking population is told on: a parser, and the two ways it may treat what it could not read. */
function astGate({ catchBody, record = null }) {
  return [
    'import { readFileSync } from "node:fs";',
    "export async function scan(paths) {",
    "  const rows = [];",
    ...(record === null ? [] : [`  const ${record} = [];`]),
    "  for (const path of paths) {",
    '    const source = readFileSync(path, "utf8");',
    "    let tree;",
    "    try {",
    "      tree = await parseJavaScript(source, path);",
    "    } catch (error) {",
    `      ${catchBody}`,
    "    }",
    "    rows.push(tree.rootNode.type);",
    "  }",
    `  process.stdout.write(\`examined \${rows.length}\`${record === null ? "" : ` + \` · unreadable \${${record}.length}\``});`,
    "  return rows;",
    "}",
  ].join("\n");
}

test("catches an AST gate that drops what it could not parse without counting it RED", () => {
  const { root, baselinePath } = gateFixture({
    "gates/data/check-silent-parse.mjs": astGate({ catchBody: "continue;" }),
    "gates/data/check-counted-parse.mjs": astGate({
      catchBody: "unparsed.push(`${path}: ${error.message}`); continue;",
      record: "unparsed",
    }),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(
      verdict.findings.some((f) => f.key === "gates/data/check-silent-parse.mjs::gate_silent_unreadable_ast"),
      JSON.stringify(verdict.findings),
    );
    assert.ok(
      !verdict.findings.some((f) => f.key === "gates/data/check-counted-parse.mjs::gate_silent_unreadable_ast"),
      "a gate that records the files it could not parse is exactly the fix, not a finding",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches a population-aware gate that still scans literal directories RED", () => {
  const { root, baselinePath } = gateFixture({
    "gates/meta/check-literal-scope.mjs": [
      'import { readdirSync } from "node:fs";',
      'import { gateFiles } from "../registry.mjs";',
      'const SCAN_DIRECTORIES = ["gates/meta"];',
      "export function scan() {",
      "  return SCAN_DIRECTORIES.flatMap((directory) => readdirSync(directory)).concat(gateFiles());",
      "}",
    ].join("\n"),
    "gates/meta/check-derived-scope.mjs": [
      'import { readdirSync } from "node:fs";',
      'import { gateFiles } from "../registry.mjs";',
      'const DOC_DIRECTORIES = ["gates/meta"];',
      "export function scan() {",
      "  return gateFiles().flatMap((file) => readdirSync(file));",
      "}",
      'export const banner = `covering ${DOC_DIRECTORIES.join(" + ")}`;',
    ].join("\n"),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(
      verdict.findings.some((f) => f.key === "gates/meta/check-literal-scope.mjs::gate_narrow_literal_directory_scope"),
      JSON.stringify(verdict.findings),
    );
    assert.ok(
      !verdict.findings.some(
        (f) => f.key === "gates/meta/check-derived-scope.mjs::gate_narrow_literal_directory_scope",
      ),
      "a gate whose population comes from the registry has no literal scope to narrow, and a literal list it only prints is not a scan",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches a hand-maintained member enumeration RED and leaves the sanctioned shapes clean", () => {
  const listed = ["move_to_tile", "water_crop", "harvest_crop", "place_object", "use_tool"];
  const { root, baselinePath } = gateFixture({
    "gates/stardew/check-hand-listed.mjs": [
      'import { readFileSync } from "node:fs";',
      `const ACTION_FAMILIES = ${JSON.stringify(listed)};`,
      "export function scan(path) {",
      '  const text = readFileSync(path, "utf8");',
      "  return ACTION_FAMILIES.filter((family) => !text.includes(family));",
      "}",
    ].join("\n"),
    "gates/stardew/check-falsifier-cases.mjs": [
      'import { readFileSync } from "node:fs";',
      `const RED_PROOF_CASES = ${JSON.stringify(listed)};`,
      "export function scan(path) {",
      '  const text = readFileSync(path, "utf8");',
      "  return RED_PROOF_CASES.filter((family) => !text.includes(family));",
      "}",
    ].join("\n"),
    "gates/stardew/check-prose-cases.mjs": [
      'import { readFileSync } from "node:fs";',
      'const EXPLANATIONS = ["the action name a reader sees", "the reason it was refused", "the receipt it produced", "the wake it caused", "the line it printed"];',
      "export function scan(path) {",
      '  const text = readFileSync(path, "utf8");',
      "  return EXPLANATIONS.filter((line) => !text.includes(line));",
      "}",
    ].join("\n"),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(
      verdict.findings.some(
        (f) =>
          f.key === "gates/stardew/check-hand-listed.mjs::gate_hand_maintained_member_enumeration::ACTION_FAMILIES",
      ),
      JSON.stringify(verdict.findings),
    );
    assert.ok(
      !verdict.findings.some(
        (f) =>
          f.rule === "gate_hand_maintained_member_enumeration" &&
          f.key.startsWith("gates/stardew/check-falsifier-cases.mjs"),
      ),
      "a falsifier's own case list is what proves a gate, not an enumeration it forgot to derive",
    );
    assert.ok(
      !verdict.findings.some(
        (f) =>
          f.rule === "gate_hand_maintained_member_enumeration" &&
          f.key.startsWith("gates/stardew/check-prose-cases.mjs"),
      ),
      "prose is not a member name",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches a ruling/binding table without a comment-free executable probe outside its own unit test RED", () => {
  const rulingTable = [
    "export const VERB_RULINGS = Object.freeze({",
    '  "(O)286": Object.freeze({ action: "use_bomb" }),',
    '  "(O)79": Object.freeze({ notAnAction: "outside this milestone" }),',
    "});",
  ].join("\n");
  const bindingTable = [
    "export const ITEM_BINDINGS = Object.freeze({",
    '  foo: Object.freeze({ actionId: "use_bomb" }),',
    "});",
  ].join("\n");
  const { root, baselinePath } = gateFixture({
    "gates/stardew/check-unprobed-rulings.mjs": rulingTable,
    "gates/stardew/check-unprobed-rulings.test.mjs": [
      'import { VERB_RULINGS } from "./check-unprobed-rulings.mjs";',
      "export const observed = VERB_RULINGS;",
    ].join("\n"),
    "gates/stardew/check-comment-only-probe.mjs": bindingTable,
    "integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/CommentOnlyProbeTests.cs": [
      "// gates/stardew/check-comment-only-probe.mjs ITEM_BINDINGS",
      "internal sealed class CommentOnlyProbeTests {}",
    ].join("\n"),
    "gates/stardew/check-probed-rulings.mjs": rulingTable,
    "integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/RulingProbeTests.cs": [
      "internal sealed class RulingProbeTests",
      "{",
      '    private const string Gate = "gates/stardew/check-probed-rulings.mjs";',
      '    private const string Table = "VERB_RULINGS";',
      "}",
    ].join("\n"),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(
      verdict.findings.some(
        (f) =>
          f.key ===
          "gates/stardew/check-unprobed-rulings.mjs::gate_ruling_table_without_executable_probe::VERB_RULINGS",
      ),
      JSON.stringify(verdict.findings),
    );
    assert.ok(
      verdict.findings.some(
        (f) =>
          f.key ===
          "gates/stardew/check-comment-only-probe.mjs::gate_ruling_table_without_executable_probe::ITEM_BINDINGS",
      ),
      "a comment mentioning a gate and table name is not an executable probe",
    );
    assert.ok(
      !verdict.findings.some((f) =>
        f.key.startsWith("gates/stardew/check-probed-rulings.mjs::gate_ruling_table_without_executable_probe"),
      ),
      "an integration test that references the gate and reads the ruling table is the executable probe",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Rule 4 catches paired C# syntax gaps (HasContextTag without HasBaseTag, Is[A-Z] without is[A-Z]) without gate-specific names", () => {
  const halfTagGate = [
    'import { readFileSync } from "node:fs";',
    'import { withoutComments } from "../../tools/lib/gate-preamble.mjs";',
    'const FILE = "Object.cs";',
    "export function scan(path) {",
    '  const code = withoutComments(readFileSync(path, "utf8"));',
    "  return /\\bHasContextTag\\s*\\(/u.test(code) ? [FILE] : [];",
    "}",
  ].join("\n");
  const halfCasePredicateGate = [
    'import { readFileSync } from "node:fs";',
    'import { withoutComments } from "../../tools/lib/gate-preamble.mjs";',
    'const FILE = "Object.cs";',
    "const PREDICATE = /\\bIs[A-Z][A-Za-z0-9_]*\\s*\\(\\s*\\)/gu;",
    "export function scan(path) {",
    '  const code = withoutComments(readFileSync(path, "utf8"));',
    "  return [...code.matchAll(PREDICATE)].map((m) => `${FILE}:${m[0]}`);",
    "}",
  ].join("\n");
  const pairedGate = [
    'import { readFileSync } from "node:fs";',
    'import { withoutComments } from "../../tools/lib/gate-preamble.mjs";',
    'const FILE = "Object.cs";',
    "const PREDICATE = /(?:Is|is)[A-Z][A-Za-z0-9_]*\\s*\\(\\s*\\)/gu;",
    "const TAGS = /(?:HasContextTag|HasBaseTag)\\s*\\(/gu;",
    "export function scan(path) {",
    '  const code = withoutComments(readFileSync(path, "utf8"));',
    "  return [...code.matchAll(PREDICATE), ...code.matchAll(TAGS)].map((m) => `${FILE}:${m[0]}`);",
    "}",
  ].join("\n");
  const { root, baselinePath } = gateFixture({
    "gates/stardew/check-half-tag.mjs": halfTagGate,
    "gates/stardew/check-half-case.mjs": halfCasePredicateGate,
    "gates/stardew/check-paired.mjs": pairedGate,
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(
      verdict.findings.some((f) => f.key === "gates/stardew/check-half-tag.mjs::gate_half_surface_coverage"),
      JSON.stringify(verdict.findings),
    );
    assert.ok(
      verdict.findings.some((f) => f.key === "gates/stardew/check-half-case.mjs::gate_half_surface_coverage"),
      JSON.stringify(verdict.findings),
    );
    assert.ok(
      !verdict.findings.some((f) => f.key.startsWith("gates/stardew/check-paired.mjs::")),
      "paired tag and case-invariant predicate scans pass cleanly",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("meta-gate itself never hardcodes another gate's filename or private helper name", () => {
  const source = readFileSync(fileURLToPath(new URL("./check-gate-defensibility.mjs", import.meta.url)), "utf8");
  assert.doesNotMatch(source, /\bidsInsideMethod\b/u);
  assert.doesNotMatch(source, /check-stardew-verb-seams/u);
});

test("Rule 10 catches a meta-gate that hardcodes a non-meta gate filename in decision logic RED", () => {
  const { root, baselinePath } = gateFixture({
    "gates/stardew/check-sample-domain.mjs": "export const ok = true;\n",
    "gates/meta/check-coupled-meta.mjs": [
      'export const OVERFIT = "gates/stardew/check-sample-domain.mjs";',
      "export function run(name) { return name === OVERFIT; }",
    ].join("\n"),
    "gates/meta/check-prose-only-meta.mjs": [
      'export const ENTRY = { detail: "mentions check-sample-domain.mjs in prose only" };',
    ].join("\n"),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(
      verdict.findings.some(
        (f) => f.key === "gates/meta/check-coupled-meta.mjs::gate_meta_domain_coupling::check-sample-domain.mjs",
      ),
      JSON.stringify(verdict.findings),
    );
    assert.ok(
      !verdict.findings.some((f) => f.key.startsWith("gates/meta/check-prose-only-meta.mjs::")),
      "prose detail fields are not decision logic coupling",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catches frozen source-file path enumerations RED while leaving RED_PROOF_FILES clean", () => {
  const paths = ["host/src/a.ts", "host/src/b.ts", "host/src/c.ts", "host/src/d.ts", "host/src/e.ts"];
  const { root, baselinePath } = gateFixture({
    "gates/product/check-hand-listed-files.mjs": [
      'import { readFileSync } from "node:fs";',
      `const WRITER_FILES = Object.freeze(${JSON.stringify(paths)});`,
      "export function scan(path) {",
      '  return WRITER_FILES.map((file) => readFileSync(file, "utf8"));',
      "}",
    ].join("\n"),
    "gates/product/check-falsifier-files.mjs": [
      'import { readFileSync } from "node:fs";',
      `const RED_PROOF_FILES = Object.freeze(${JSON.stringify(paths)});`,
      "export function scan() {",
      '  return RED_PROOF_FILES.map((file) => readFileSync(file, "utf8"));',
      "}",
    ].join("\n"),
  });
  try {
    const verdict = checkGateDefensibility({ root, baselinePath });
    assert.equal(verdict.status, "failed");
    assert.ok(
      verdict.findings.some(
        (f) =>
          f.key === "gates/product/check-hand-listed-files.mjs::gate_hand_maintained_member_enumeration::WRITER_FILES",
      ),
      JSON.stringify(verdict.findings),
    );
    assert.ok(
      !verdict.findings.some(
        (f) =>
          f.rule === "gate_hand_maintained_member_enumeration" &&
          f.key.startsWith("gates/product/check-falsifier-files.mjs"),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

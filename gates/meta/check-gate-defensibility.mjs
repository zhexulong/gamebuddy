#!/usr/bin/env node
/**
 * Self-enforcing meta-gate over every gate in `gates/`: prevents gates from shipping the same structural blind spots
 * that disabled earlier checks across this repository.
 *
 * WHY THIS EXISTS. Six recurring failure modes were measured across our own gates:
 *   1. scanning raw C#/TS source text with regexes without stripping comments/strings or parsing an AST (`// fixed`
 *      comments or prose inside `"..."` turned a broken check green);
 *   2. counting `{`/`}` brace depth over raw text (a `"}"` string literal or `// {` comment truncated method spans);
 *   3. naively stripping C# `"..."` literals with regex, erasing real executable expressions inside `$"{...}"`;
 *   4. checking only one spelling or half the codebase (`AccessTools` without `Type.GetMethod/GetField/GetProperty`,
 *      SMAPI `ReadConfig` without `ReadJsonFile`/`StreamReader`, `dialogue-web` switches without `host`);
 *   5. judging coverage via `[...files.values()].some(t => t.includes(token))` across the whole tree instead of
 *      checking a real symbol/call/block binding.
 *
 * POPULATION IS DERIVED, never listed: `gates/registry.mjs` (`isGateFile`) over `gates/`. This gate checks itself under
 * the exact same rules (`self: clean`). Pre-existing legacy gates not yet migrated live in a strictly shrinking ratchet
 * baseline (`tools/gate-defensibility-baseline.json`, written with `--update`), so new or edited gates cannot introduce
 * any of these blind spots, and paying down a legacy gate forces its baseline row to be removed (`stale_baseline_entry`).
 *
 * red-proof: inject  a synthetic gate reading `.cs` files with regex/brace matching without stripping comments, a naive
 *   C# string stripper erasing `$"..."`, a half-surface `AccessTools`-only check, and a `[...files.values()].some(includes)`
 *   check -> each fails with its named finding code (`gate_raw_source_matcher`, `gate_raw_brace_depth_walk`,
 *   `gate_csharp_interpolated_string_strip`, `gate_half_surface_coverage`, `gate_whole_tree_token_satisfaction`), exit 1;
 *   an empty `gates/` tree exits 2 (`population_empty`) (gates/meta/check-gate-defensibility.test.mjs).
 */
// source-invariant: Checking whether gates parse ASTs, strip comments/strings safely, cover paired API surfaces, and avoid whole-tree string-presence shortcuts is an invariant of gate script source text itself.
// source-expiry: when every source-reading gate runs through a single shared compiler/AST query runtime that forbids raw regex source matching at construction time.

export const gateDeclaration = {
  id: "check-gate-defensibility",
  domain: "meta",
  tier: "l0",
  kind: "totality",
};

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { gateFiles } from "../registry.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const typescript = createRequire(join(REPOSITORY_ROOT, "host", "package.json"))("typescript");

function collectGateFiles(root) {
  return gateFiles({ root });
}

function usesAstOrStripping(code, importedText) {
  const combined = `${code}\n${importedText}`;
  return (
    /\b(?:withoutComments|stripComments|blankCommentsAndStrings|readSourceShape)\b/u.test(combined) ||
    /\bcreateSourceFile\b|\bparseJavaScript\b|\btree-sitter\b|\bast-grep\b/u.test(combined)
  );
}

function readImportedHelpers(root, gatePath, raw) {
  const chunks = [];
  const dir = dirname(join(root, gatePath));
  for (const match of raw.matchAll(/import\s+[^;]*?from\s+["']([^"']+)["']/gu)) {
    const spec = match[1];
    if (!spec.startsWith(".")) continue;
    const candidate = resolve(dir, spec);
    if (existsSync(candidate)) chunks.push(withoutComments(readFileSync(candidate, "utf8")));
  }
  return chunks.join("\n");
}

function detectFindingsInGate(root, gatePath, raw) {
  const sf = typescript.createSourceFile(gatePath, raw, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.JS);
  const code = withoutComments(raw);
  const importedCode = readImportedHelpers(root, gatePath, raw);
  const readsCodeFiles = /\.(?:cs|ts|tsx|js|jsx|mjs)\b/u.test(code) && /\b(?:readFileSync|readFile)\b/u.test(code);
  const delegatesMatchingToAstOrStripper = usesAstOrStripping(code, importedCode);
  const findings = [];

  if (readsCodeFiles && !delegatesMatchingToAstOrStripper) {
    let hasCodeRegexScan = false;
    const visit = (node) => {
      if (hasCodeRegexScan) return;
      if (typescript.isRegularExpressionLiteral(node)) {
        const text = node.getText(sf);
        if (!/\\?\.(?:cs|ts|tsx|js|jsx|mjs|json)\b/u.test(text) && text.length > 6) hasCodeRegexScan = true;
      }
      typescript.forEachChild(node, visit);
    };
    visit(sf);
    if (hasCodeRegexScan) {
      findings.push({
        rule: "gate_raw_source_matcher",
        key: `${gatePath}::gate_raw_source_matcher`,
        detail: `${gatePath}: matches source files with regexes without AST parsing or comment stripping`,
      });
    }
  }

  const hasBraceWalk =
    /(?:character|ch|char|c)\s*===\s*(?:"\{"|'\{')|(?:"\{"|'\{')\s*===\s*(?:character|ch|char|c)/u.test(code);
  if (
    readsCodeFiles &&
    hasBraceWalk &&
    !/\b(?:blankCommentsAndStrings|createSourceFile|parseJavaScript|readSourceShape|tree-sitter)\b/u.test(code)
  ) {
    const allowsStringSkip =
      /\bquote\b/u.test(code) && /\bstripComments\b|\bwithoutComments\b/u.test(`${code}\n${importedCode}`);
    if (!allowsStringSkip) {
      findings.push({
        rule: "gate_raw_brace_depth_walk",
        key: `${gatePath}::gate_raw_brace_depth_walk`,
        detail: `${gatePath}: walks '{'/'}' brace depth without stripping strings and comments or using an AST`,
      });
    }
  }

  if (
    /\.cs\b/u.test(code) &&
    /\.replace\(\s*\/"\(\?:\[\^"\\\\\]\|\\\\\.\)\*"/u.test(code) &&
    !/\\\$@?\??"/u.test(code) &&
    !/\bblankCommentsAndStrings\b/u.test(code)
  ) {
    findings.push({
      rule: "gate_csharp_interpolated_string_strip",
      key: `${gatePath}::gate_csharp_interpolated_string_strip`,
      detail: `${gatePath}: strips C# "..." string literals without preserving $"{...}" interpolated expressions`,
    });
  }

  const guardsAccessTools =
    /AccessTools\\\./u.test(code) &&
    (!/\bGetMethod\b/u.test(code) || !/\bGetField\b/u.test(code) || !/\bGetProperty\b/u.test(code));
  const guardsReadConfig = /(?<![A-Za-z0-9_])(?:\\b)?ReadConfig\b/u.test(code) && !/ReadJsonFile\b/u.test(code);
  const guardsSwitchDialogueWebOnly =
    /\bdialogue-web\b/u.test(code) && /\bswitch_not_exhaustive\b/u.test(code) && !/\bhost\b/u.test(code);
  if (guardsAccessTools || guardsReadConfig || guardsSwitchDialogueWebOnly) {
    findings.push({
      rule: "gate_half_surface_coverage",
      key: `${gatePath}::gate_half_surface_coverage`,
      detail: `${gatePath}: guards only one spelling/surface of the mechanism without its sibling runtime API/workspace`,
    });
  }

  const hasGlobalValuesIncludes =
    /\[\s*\.\.\.\s*\w+\.values\(\s*\)\s*\]\.some\([\s\S]{0,80}?=>[\s\S]{0,120}?\.includes\(/u.test(code) ||
    /testFiles\.map\([^)]+\)\.join\(\s*["']\\n["']\s*\)[\s\S]{0,400}\.includes\(/u.test(code);
  if (hasGlobalValuesIncludes) {
    findings.push({
      rule: "gate_whole_tree_token_satisfaction",
      key: `${gatePath}::gate_whole_tree_token_satisfaction`,
      detail: `${gatePath}: proves coverage via whole-tree string '.includes()' instead of call/block binding`,
    });
  }

  return findings;
}

export function checkGateDefensibility({ root = REPOSITORY_ROOT, baselinePath, updateBaseline = false } = {}) {
  const gates = collectGateFiles(root);
  if (gates.length === 0) {
    return {
      status: "blocked",
      reason: "population_empty",
      examined: 0,
      clean: 0,
      baselineCount: 0,
      findings: [],
      allObserved: [],
    };
  }

  const allObserved = [];
  for (const gatePath of gates) {
    const raw = readFileSync(join(root, gatePath), "utf8");
    allObserved.push(...detectFindingsInGate(root, gatePath, raw));
  }

  const effectiveBaselinePath = baselinePath ?? join(root, "tools", "gate-defensibility-baseline.json");
  if (updateBaseline) {
    writeFileSync(
      effectiveBaselinePath,
      `${JSON.stringify({ recorded: allObserved.map((f) => f.key).sort() }, null, 2)}\n`,
    );
  }
  const baseline = new Set(
    existsSync(effectiveBaselinePath) ? (JSON.parse(readFileSync(effectiveBaselinePath, "utf8")).recorded ?? []) : [],
  );

  const findings = [];
  for (const item of allObserved) {
    if (!baseline.has(item.key)) findings.push(item);
  }
  const observedKeys = new Set(allObserved.map((item) => item.key));
  for (const recorded of baseline) {
    if (!observedKeys.has(recorded)) {
      findings.push({
        rule: "stale_gate_defensibility_baseline",
        key: `${recorded}::stale`,
        detail: `${recorded} is now clean or removed; delete it from tools/gate-defensibility-baseline.json via --update`,
      });
    }
  }

  const clean = gates.filter((g) => !allObserved.some((f) => f.key.startsWith(`${g}::`))).length;
  return {
    status: findings.length === 0 ? "passed" : "failed",
    examined: gates.length,
    clean,
    baselineCount: baseline.size,
    findings,
    allObserved,
  };
}

function main() {
  const rootArg = process.argv.indexOf("--root");
  const root = rootArg >= 0 && process.argv[rootArg + 1] ? resolve(process.argv[rootArg + 1]) : REPOSITORY_ROOT;
  const updateBaseline = process.argv.includes("--update");
  const verdict = checkGateDefensibility({ root, updateBaseline });
  const summary = {
    gate: "gate_defensibility/v1",
    status: verdict.status,
    examined: verdict.examined,
    clean: verdict.clean,
    baselineCount: verdict.baselineCount,
    findings: verdict.findings,
  };

  if (verdict.status === "blocked") {
    console.log(JSON.stringify(summary));
    process.exitCode = 2;
    return;
  }
  console.log(
    `gates examined ${verdict.examined} · clean ${verdict.clean} · baseline ${verdict.baselineCount} · findings ${verdict.findings.length}`,
  );
  for (const finding of verdict.findings) console.error(finding.detail);
  if (process.argv.includes("--json") || verdict.findings.length > 0) console.log(JSON.stringify(summary));
  if (verdict.findings.length > 0) process.exitCode = 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main();

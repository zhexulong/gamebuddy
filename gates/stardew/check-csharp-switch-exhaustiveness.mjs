#!/usr/bin/env node
/**
 * Gate: csharp_switch_exhaustiveness/v1
 *
 * THE DEFECT CLASS: C# `enum` `switch` statements and `switch` expressions do not fail compilation when an
 * `enum` gains a new member or when an existing arm set omits members under a silent `_ => ...` or
 * `default:` fallback. Missing cases silently fall through at runtime.
 *
 * POPULATION IS DERIVED from runtime `.cs` files under `integrations/stardew/` using `tree-sitter-c-sharp`
 * AST parsing (`enum_declaration` -> `switch_expression` / `switch_statement`).
 *
 * Pre-existing legacy partial enum switches sit in `tools/csharp-switch-exhaustiveness-baseline.json`
 * (tightening ratchet: stale entries fail once made exhaustive or annotated with `// switch-partial:`;
 * new partial switches or switches missing throwing fallbacks fail immediately).
 *
 * red-proof: inject  a partial C# enum switch without a throwing fallback or `// switch-partial:` in a
 *   scratch tree -> exits 1 (`csharp_enum_switch_partial_no_default` / `csharp_enum_switch_silent_catchall`);
 *   empty C# tree exits 2 (`population_empty`) (gates/stardew/check-csharp-switch-exhaustiveness.test.mjs).
 */
// source-invariant: C# does not fail compilation on partial enum switches without explicit handling; tree-sitter-c-sharp AST parsing enforces exhaustive coverage or explicit throwing/annotated defaults across integrations/stardew.
// source-expiry: when C# compiler warning CS8524/CS8509 is promoted to error for every enum switch across all Stardew csproj projects.

export const gateDeclaration = {
  id: "check-csharp-switch-exhaustiveness",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createCsharpParser } from "../../tools/lib/csharp-parser.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const DEFAULT_BASELINE = join(REPOSITORY_ROOT, "tools", "csharp-switch-exhaustiveness-baseline.json");

const SKIP_DIRS = new Set(["tests", "obj", "bin", "node_modules"]);

function collectCsharpRuntimeFiles(root) {
  const dir = join(root, "integrations", "stardew");
  if (!existsSync(dir)) return [];
  const found = [];
  const walk = (current) => {
    for (const entry of readdirSync(current)) {
      if (SKIP_DIRS.has(entry) || entry.startsWith(".")) continue;
      const full = join(current, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (entry.endsWith(".cs")) found.push(relative(root, full).split(sep).join("/"));
    }
  };
  walk(dir);
  return found.sort();
}

function astWalk(node, visit) {
  visit(node);
  for (const child of node.namedChildren) astWalk(child, visit);
}

function hasNodeType(node, typeName) {
  let found = false;
  const search = (cur) => {
    if (found) return;
    if (cur.type === typeName) {
      found = true;
      return;
    }
    for (const child of cur.namedChildren) search(child);
  };
  search(node);
  return found;
}

function enclosingSymbolName(node, source) {
  let cur = node.parent;
  const parts = [];
  while (cur) {
    if (
      cur.type === "method_declaration" ||
      cur.type === "constructor_declaration" ||
      cur.type === "property_declaration" ||
      cur.type === "class_declaration" ||
      cur.type === "struct_declaration" ||
      cur.type === "record_declaration"
    ) {
      const nameNode = cur.childForFieldName("name");
      if (nameNode) parts.unshift(source.slice(nameNode.startIndex, nameNode.endIndex));
    }
    cur = cur.parent;
  }
  return parts.length > 0 ? parts.join(".") : "<top>";
}

function collectEnumDeclarations(parsedFiles) {
  const enumsByName = new Map();
  for (const { relPath, source, tree } of parsedFiles) {
    astWalk(tree.rootNode, (node) => {
      if (node.type !== "enum_declaration") return;
      const nameNode = node.childForFieldName("name");
      const bodyNode = node.childForFieldName("body");
      if (!nameNode || !bodyNode) return;
      const enumName = source.slice(nameNode.startIndex, nameNode.endIndex);
      const members = [];
      for (const child of bodyNode.namedChildren) {
        if (child.type !== "enum_member_declaration") continue;
        const memberName = child.childForFieldName("name");
        if (memberName) members.push(source.slice(memberName.startIndex, memberName.endIndex));
      }
      if (members.length === 0) return;
      const list = enumsByName.get(enumName) ?? [];
      list.push({ relPath, members });
      enumsByName.set(enumName, list);
    });
  }
  return enumsByName;
}

function resolveEnumForMembers(enumName, seenMembers, relPath, enumsByName) {
  const candidates = enumsByName.get(enumName);
  if (!candidates || candidates.length === 0) return null;
  const sameFile = candidates.find(
    (entry) => entry.relPath === relPath && [...seenMembers].every((member) => entry.members.includes(member)),
  );
  if (sameFile) return sameFile;
  return candidates.find((entry) => [...seenMembers].every((member) => entry.members.includes(member))) ?? null;
}

function armNodesOfSwitch(switchNode) {
  if (switchNode.type === "switch_expression") {
    return switchNode.namedChildren.filter((child) => child.type === "switch_expression_arm");
  }
  const body = switchNode.namedChildren.find((child) => child.type === "switch_body");
  if (!body) return [];
  return body.namedChildren.filter((child) => child.type === "switch_section");
}

function labelNodesOfArm(switchNode, arm) {
  const stopType = switchNode.type === "switch_expression" ? "=>" : ":";
  const labels = [];
  for (const child of arm.children) {
    if (child.type === stopType) break;
    if (child.type !== "when_clause" && child.type !== "case") labels.push(child);
  }
  return labels;
}

function extractMatchedEnumsFromArms(switchNode, arms, source, enumsByName) {
  const matched = new Map();
  const walkPattern = (node) => {
    if (node.type === "switch_expression" || node.type === "switch_statement" || node.type === "when_clause") return;
    if (node.type === "member_access_expression") {
      const expr = node.childForFieldName("expression");
      const name = node.childForFieldName("name");
      if (expr && name) {
        const exprText = source.slice(expr.startIndex, expr.endIndex).split(".").at(-1);
        const memberText = source.slice(name.startIndex, name.endIndex);
        if (exprText && enumsByName.has(exprText)) {
          const set = matched.get(exprText) ?? new Set();
          set.add(memberText);
          matched.set(exprText, set);
        }
      }
    }
    for (const child of node.namedChildren) walkPattern(child);
  };
  for (const arm of arms) {
    for (const labelNode of labelNodesOfArm(switchNode, arm)) walkPattern(labelNode);
  }
  return matched;
}

function hasPartialExemptionComment(switchNode, lines) {
  const startRow = switchNode.startPosition.row;
  const checkRows = [Math.max(0, startRow - 1), startRow];
  if (checkRows.some((row) => (lines[row] ?? "").includes("switch-partial:"))) return true;
  const endRow = Math.min(lines.length - 1, switchNode.endPosition.row);
  for (let row = startRow; row <= endRow; row += 1) {
    if ((lines[row] ?? "").includes("switch-partial:")) return true;
  }
  return false;
}

function fallbackArmStatus(switchNode, arms) {
  if (switchNode.type === "switch_expression") {
    const fallback = arms.find((arm) =>
      labelNodesOfArm(switchNode, arm).some((c) => c.type === "discard" || c.type === "var_pattern"),
    );
    if (!fallback) return { hasFallback: false, throwsInFallback: false };
    return { hasFallback: true, throwsInFallback: hasNodeType(fallback, "throw_expression") };
  }
  const fallback = arms.find((section) =>
    section.children.some((child) => child.type === "default" || child.type === "default_switch_label"),
  );
  if (!fallback) return { hasFallback: false, throwsInFallback: false };
  return { hasFallback: true, throwsInFallback: hasNodeType(fallback, "throw_statement") };
}

function evaluateFileSwitches({ relPath, source, lines, tree }, enumsByName, keyCounts) {
  let switches = 0;
  let exhaustive = 0;
  const observed = [];
  astWalk(tree.rootNode, (node) => {
    if (node.type !== "switch_expression" && node.type !== "switch_statement") return;
    const arms = armNodesOfSwitch(node);
    const matchedEnums = extractMatchedEnumsFromArms(node, arms, source, enumsByName);
    if (matchedEnums.size !== 1) return;

    const [[enumName, seenMembers]] = [...matchedEnums.entries()];
    const resolvedEnum = resolveEnumForMembers(enumName, seenMembers, relPath, enumsByName);
    if (!resolvedEnum) return;

    switches += 1;
    const missing = resolvedEnum.members.filter((member) => !seenMembers.has(member));
    if (missing.length === 0) {
      exhaustive += 1;
      return;
    }
    if (hasPartialExemptionComment(node, lines)) return;
    const { hasFallback, throwsInFallback } = fallbackArmStatus(node, arms);
    if (hasFallback && throwsInFallback) return;

    const rule = hasFallback ? "csharp_enum_switch_silent_catchall" : "csharp_enum_switch_partial_no_default";
    const symbol = enclosingSymbolName(node, source);
    const baseKey = `${relPath}::${symbol}::${enumName}::${rule}`;
    const occ = (keyCounts.get(baseKey) ?? 0) + 1;
    keyCounts.set(baseKey, occ);
    const key = occ === 1 ? baseKey : `${baseKey}::#${occ}`;
    const line = node.startPosition.row + 1;
    observed.push({
      rule,
      key,
      detail: `${relPath}:${line} (${symbol}): switch on ${enumName} omits [${missing.join(", ")}] (${
        hasFallback ? "silent catch-all fallback" : "no default/discard arm"
      })`,
    });
  });
  return { switches, exhaustive, observed };
}

export async function checkCsharpSwitchExhaustiveness({
  root = REPOSITORY_ROOT,
  baselinePath,
  updateBaseline = false,
} = {}) {
  const files = collectCsharpRuntimeFiles(root);
  if (files.length === 0) {
    return {
      status: "blocked",
      reason: "population_empty",
      examined: 0,
      enums: 0,
      switches: 0,
      exhaustive: 0,
      baselineCount: 0,
      findings: [],
    };
  }

  const parser = await createCsharpParser();
  const parsedFiles = files.map((relPath) => {
    const source = readFileSync(join(root, relPath), "utf8");
    return { relPath, source, lines: source.split("\n"), tree: parser.parse(source) };
  });

  const enumsByName = collectEnumDeclarations(parsedFiles);
  if (enumsByName.size === 0) {
    return {
      status: "blocked",
      reason: "population_empty",
      examined: files.length,
      enums: 0,
      switches: 0,
      exhaustive: 0,
      baselineCount: 0,
      findings: [],
    };
  }

  let totalSwitches = 0;
  let exhaustiveCount = 0;
  const observed = [];
  const keyCounts = new Map();
  for (const parsed of parsedFiles) {
    const result = evaluateFileSwitches(parsed, enumsByName, keyCounts);
    totalSwitches += result.switches;
    exhaustiveCount += result.exhaustive;
    observed.push(...result.observed);
  }

  if (totalSwitches === 0) {
    return {
      status: "blocked",
      reason: "population_empty",
      examined: files.length,
      enums: enumsByName.size,
      switches: 0,
      exhaustive: 0,
      baselineCount: 0,
      findings: [],
    };
  }

  const effectiveBaselinePath = baselinePath ?? DEFAULT_BASELINE;
  if (updateBaseline) {
    mkdirSync(dirname(effectiveBaselinePath), { recursive: true });
    writeFileSync(
      effectiveBaselinePath,
      `${JSON.stringify({ recorded: observed.map((f) => f.key).sort() }, null, 2)}\n`,
    );
  }
  const baseline = new Set(
    existsSync(effectiveBaselinePath) ? (JSON.parse(readFileSync(effectiveBaselinePath, "utf8")).recorded ?? []) : [],
  );

  const findings = observed.filter((f) => !baseline.has(f.key));
  const observedKeys = new Set(observed.map((f) => f.key));
  for (const recorded of baseline) {
    if (!observedKeys.has(recorded)) {
      findings.push({
        rule: "stale_csharp_switch_baseline",
        key: `${recorded}::stale`,
        detail: `${recorded} is now exhaustive or annotated; remove it from tools/csharp-switch-exhaustiveness-baseline.json via --update`,
      });
    }
  }

  return {
    status: findings.length === 0 ? "passed" : "failed",
    examined: files.length,
    enums: enumsByName.size,
    switches: totalSwitches,
    exhaustive: exhaustiveCount,
    baselineCount: baseline.size,
    findings,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf("--root");
  const root = rootIdx >= 0 && args[rootIdx + 1] ? resolve(args[rootIdx + 1]) : REPOSITORY_ROOT;
  const report = await checkCsharpSwitchExhaustiveness({
    root,
    updateBaseline: args.includes("--update"),
  });
  if (report.status === "blocked") {
    console.log(JSON.stringify({ gate: "csharp_switch_exhaustiveness/v1", ...report }));
    process.exit(2);
  }
  console.log(
    `csharp_switch_exhaustiveness files=${report.examined} enums=${report.enums} switches=${report.switches} exhaustive=${report.exhaustive} baseline=${report.baselineCount} findings=${report.findings.length}`,
  );
  for (const f of report.findings) console.error(f.detail);
  if (args.includes("--json") || report.findings.length > 0) {
    console.log(JSON.stringify({ gate: "csharp_switch_exhaustiveness/v1", ...report }));
  }
  process.exit(report.findings.length === 0 ? 0 : 1);
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) await main();

#!/usr/bin/env node
/**
 * Gate: validator_clause_diagnostics/v1
 *
 * THE DEFECT CLASS: multi-clause wire validators that collapse unrelated field/shape predicates into a
 * single opaque `"invalid_*"` string (`return a && b && c && d ? null : "invalid_foo"` or 3+ identical
 * `return "invalid_foo"` statements) without exposing a per-clause diagnostic reader.
 *
 * WHY THIS EXISTS (measured in `cd1210d8c`, `816d0edb5`): runs closed with `invalid_snapshot:activeExecution`
 * or `invalid_world_fact` / `invalid_semantic_event` where the logged frame looked valid by inspection
 * because 6-19 unrelated predicates shared one string literal. `validate*` functions must pair with a
 * multi-clause `*Fault` / `*Clause` / `diagnose*` / `describe*` diagnostic reader (so `validate*` keeps
 * the bounded wire code while `diagnoseBridgeMessage` names the exact failing clause).
 *
 * POPULATION IS DERIVED from every non-test `.ts` file under `host/src/` via the TypeScript AST.
 * Pre-existing legacy collapsed validators sit in `tools/validator-clause-diagnostics-baseline.json`
 * (tightening ratchet: stale entries fail once fixed; new collapsed validators fail immediately).
 *
 * red-proof: inject  a multi-clause validator collapsing 4 predicates into `"invalid_probe"` without
 *   a fault helper -> fails RED (`collapsed_validator_refusal`), exit 1; empty `host/src` -> exit 2
 *   (`population_empty`) (gates/product/check-validator-clause-diagnostics.test.mjs).
 */
// source-invariant: Multi-clause wire validators in host/src must expose per-clause fault diagnostics rather than collapsing predicates into one opaque "invalid_*" literal.
// source-expiry: when wire validators are generated from declarative schemas with structured field diagnostics.

export const gateDeclaration = {
  id: "check-validator-clause-diagnostics",
  domain: "product",
  tier: "l0",
  kind: "totality",
};

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { loadHostTypeScript, runGateMain } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const DEFAULT_BASELINE = join(REPOSITORY_ROOT, "tools", "validator-clause-diagnostics-baseline.json");

function collectHostTsFiles(root) {
  const dir = join(root, "host", "src");
  if (!existsSync(dir)) return [];
  const found = [];
  const visit = (current) => {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        visit(full);
        continue;
      }
      if (entry.endsWith(".ts") && !entry.endsWith(".test.ts") && !entry.endsWith(".d.ts")) {
        found.push(relative(root, full).split(sep).join("/"));
      }
    }
  };
  visit(dir);
  return found.sort();
}

function countBooleanClauses(ts, expr) {
  let count = 1;
  const walk = (node) => {
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      count += 1;
    }
    ts.forEachChild(node, walk);
  };
  walk(expr);
  return count;
}

function isDiagnosticHelperName(name) {
  return /(?:Fault|Faults|Clause|diagnose|describe|Diagnostic)/u.test(name);
}

function collectSameFileHelpers(ts, sf) {
  const helpers = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      let returnsOrPushes = 0;
      const walkBody = (x) => {
        if (ts.isFunctionLike(x) && x !== node) return;
        if (
          ts.isReturnStatement(x) &&
          x.expression &&
          (ts.isStringLiteral(x.expression) ||
            ts.isNoSubstitutionTemplateLiteral(x.expression) ||
            ts.isTemplateExpression(x.expression))
        ) {
          returnsOrPushes += 1;
        }
        if (
          ts.isCallExpression(x) &&
          ts.isPropertyAccessExpression(x.expression) &&
          x.expression.name.text === "push"
        ) {
          returnsOrPushes += 1;
        }
        ts.forEachChild(x, walkBody);
      };
      walkBody(node.body);
      helpers.set(node.name.text, returnsOrPushes);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return helpers;
}

function scanValidatorFunctions(ts, relPath, raw) {
  const sf = ts.createSourceFile(relPath, raw, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const helpers = collectSameFileHelpers(ts, sf);
  const findings = [];
  let validatorsExamined = 0;

  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && /^validate[A-Z]/u.test(node.name.text) && node.body) {
      validatorsExamined += 1;
      const litStats = new Map();
      let callsDiagnosticHelper = false;
      const bump = (lit, clauses, isDirectReturn) => {
        const cur = litStats.get(lit) ?? { returns: 0, maxTernary: 0 };
        if (isDirectReturn) cur.returns += 1;
        cur.maxTernary = Math.max(cur.maxTernary, clauses);
        litStats.set(lit, cur);
      };
      const walkBody = (x) => {
        if (ts.isFunctionLike(x) && x !== node) return;
        if (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && isDiagnosticHelperName(x.expression.text)) {
          const name = x.expression.text;
          const localCount = helpers.get(name);
          if (localCount === undefined || localCount >= 2) callsDiagnosticHelper = true;
        }
        if (ts.isConditionalExpression(x)) {
          const litNode =
            ts.isStringLiteral(x.whenTrue) && /^invalid_/u.test(x.whenTrue.text)
              ? x.whenTrue
              : ts.isStringLiteral(x.whenFalse) && /^invalid_/u.test(x.whenFalse.text)
                ? x.whenFalse
                : null;
          if (litNode !== null) bump(litNode.text, countBooleanClauses(ts, x.condition), false);
        }
        if (
          ts.isReturnStatement(x) &&
          x.expression &&
          ts.isStringLiteral(x.expression) &&
          /^invalid_/u.test(x.expression.text)
        ) {
          bump(x.expression.text, 1, true);
        }
        ts.forEachChild(x, walkBody);
      };
      walkBody(node.body);

      if (!callsDiagnosticHelper) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        for (const [lit, stat] of litStats) {
          if (stat.returns >= 3 || stat.maxTernary >= 4) {
            findings.push({
              rule: "collapsed_validator_refusal",
              key: `${relPath}::${node.name.text}::${lit}`,
              file: relPath,
              line,
              validator: node.name.text,
              literal: lit,
              detail: `${relPath}:${line} ${node.name.text} collapses ${Math.max(stat.returns, stat.maxTernary)} clauses into "${lit}" without clause diagnostics`,
            });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { validatorsExamined, findings };
}

export function checkValidatorClauseDiagnostics({
  root = REPOSITORY_ROOT,
  baselinePath = DEFAULT_BASELINE,
  updateBaseline = false,
} = {}) {
  const files = collectHostTsFiles(root);
  if (files.length === 0) {
    return {
      status: "blocked",
      reason: "population_empty: no TypeScript files found under host/src",
      examined: 0,
      validators: 0,
      baselineCount: 0,
      findings: [],
    };
  }
  const ts = loadHostTypeScript(REPOSITORY_ROOT);
  const observed = [];
  let validators = 0;
  for (const relPath of files) {
    const raw = readFileSync(join(root, relPath), "utf8");
    const res = scanValidatorFunctions(ts, relPath, raw);
    validators += res.validatorsExamined;
    observed.push(...res.findings);
  }
  if (validators === 0) {
    return {
      status: "blocked",
      reason: "population_empty: no validate* functions found under host/src",
      examined: files.length,
      validators: 0,
      baselineCount: 0,
      findings: [],
    };
  }

  if (updateBaseline) {
    const sorted = [...new Set(observed.map((f) => f.key))].sort();
    writeFileSync(baselinePath, `${JSON.stringify({ recorded: sorted }, null, 2)}\n`, "utf8");
    return {
      status: "passed",
      examined: files.length,
      validators,
      baselineCount: sorted.length,
      findings: [],
    };
  }

  const baseline = new Set(
    existsSync(baselinePath) ? (JSON.parse(readFileSync(baselinePath, "utf8")).recorded ?? []) : [],
  );
  const findings = observed.filter((f) => !baseline.has(f.key));
  const observedKeys = new Set(observed.map((f) => f.key));
  for (const recorded of baseline) {
    if (!observedKeys.has(recorded)) {
      findings.push({
        rule: "stale_validator_diagnostics_baseline",
        key: `${recorded}::stale`,
        detail: `${recorded} now provides clause diagnostics or no longer exists; update tools/validator-clause-diagnostics-baseline.json`,
      });
    }
  }
  return {
    status: findings.length === 0 ? "passed" : "failed",
    examined: files.length,
    validators,
    baselineCount: baseline.size,
    findings,
  };
}

runGateMain(
  (args) => {
    const rootIdx = args.indexOf("--root");
    const root = rootIdx >= 0 && args[rootIdx + 1] ? args[rootIdx + 1] : REPOSITORY_ROOT;
    const report = checkValidatorClauseDiagnostics({
      root,
      updateBaseline: args.includes("--update"),
    });
    if (report.status === "blocked") {
      console.log(JSON.stringify({ gate: "validator_clause_diagnostics/v1", ...report }));
      return 2;
    }
    console.log(
      `validator_clause_diagnostics files=${report.examined} validators=${report.validators} baseline=${report.baselineCount} findings=${report.findings.length}`,
    );
    for (const f of report.findings) console.error(f.detail);
    if (args.includes("--json") || report.findings.length > 0) {
      console.log(JSON.stringify({ gate: "validator_clause_diagnostics/v1", ...report }));
    }
    return report.findings.length === 0 ? 0 : 1;
  },
  import.meta.url,
);

#!/usr/bin/env node
/**
 * Filtered observation selections (`stardew_observe({ select })`) must render the same per-row kind words and
 * family suffixes as `<world-state>` (`nearbyTargetFamilies`).
 *
 * `placedTargetTiles` accepts `(rows, state, kindWords, family)` where `ROW_KIND_WORDS` adds sub-kind words (e.g.
 * `空地`) and `family` enables `ROW_FAMILY_SUFFIXES` (e.g. `可收`/`处理中` on machines, actor status on `otherFarmers`).
 * Calling `placedTargetTiles` with only 2 arguments inside `selectObservedRows` silently stripped those suffixes and kind
 * words from every filtered `stardew_observe` answer.
 *
 * Population is derived via TypeScript AST from `host/src/game-world-vocabulary.ts`. Exit 0 when all row-producing
 * call sites pass all 4 arguments and `ROW_KIND_WORDS`/`ROW_FAMILY_SUFFIXES` keys match `TARGET_FAMILY_LABELS`; exit 1
 * on findings; exit 2 when blocked on a missing/empty population.
 */
// source-invariant: `kindWords` and `family` are optional parameters on `placedTargetTiles` (`= undefined`), so TypeScript does not reject a 2-argument call inside selection renderers; this gate enforces 4-argument parity via AST.
// source-expiry: when `kindWords` and `family` are required parameters on `placedTargetTiles` (no `= undefined` default), delete this AST check.
// red-proof: inject  replaying the pre-fix 2-argument call `placedTargetTiles(value, ROW_STATE_FIELDS[family])` inside `selectObservedRows` -> `selection_drops_family_row_renderer` exit 1; omitting `machineTargets` from `TARGET_FAMILY_LABELS` -> `unknown_row_renderer_family` exit 1 (gates/product/check-observation-selection-parity.test.mjs)

export const gateDeclaration = {
  id: "check-observation-selection-parity",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadHostTypeScript, runStructuredGateCli, unwrapTsExpression } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const ts = loadHostTypeScript(REPO_ROOT);

export const VOCABULARY_REL_PATH = "host/src/game-world-vocabulary.ts";

const unwrapExpr = (node) => unwrapTsExpression(ts, node);

function lineNumber(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function enclosingFunctionName(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isFunctionDeclaration(cur) && cur.name) return cur.name.text;
    if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name) && ts.isFunctionLike(cur.initializer)) {
      return cur.name.text;
    }
    cur = cur.parent;
  }
  return "<module>";
}

function extractObjectKeys(sourceFile, varName) {
  const keys = [];
  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === varName &&
      node.initializer
    ) {
      let expr = unwrapExpr(node.initializer);
      if (ts.isCallExpression(expr) && expr.arguments.length === 1) {
        expr = unwrapExpr(expr.arguments[0]);
      }
      if (ts.isObjectLiteralExpression(expr)) {
        for (const prop of expr.properties) {
          if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop)) {
            const name = prop.name;
            if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
              keys.push(name.text);
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return keys;
}

function isBoundingExtentLoop(callNode) {
  let cur = callNode.parent;
  while (cur) {
    if (ts.isForOfStatement(cur)) {
      const text = cur.statement.getText();
      return /\bextent\b/u.test(text) && !/\badmits\b/u.test(text) && !/\bplaced\b/u.test(text);
    }
    if (ts.isFunctionLike(cur)) break;
    cur = cur.parent;
  }
  return false;
}

/** Check `placedTargetTiles(...)` rendering parity and family key consistency in `host/src/game-world-vocabulary.ts`. */
export function evaluateObservationSelectionParity({ root = REPO_ROOT } = {}) {
  const targetFile = resolve(root, VOCABULARY_REL_PATH);
  if (!existsSync(targetFile)) {
    return {
      blocked: `missing_source:${VOCABULARY_REL_PATH}`,
      examinedCalls: 0,
      rowRenderers: 0,
      findings: [],
    };
  }

  const sourceText = readFileSync(targetFile, "utf8");
  const sourceFile = ts.createSourceFile(targetFile, sourceText, ts.ScriptTarget.Latest, true);

  const labelKeys = new Set(extractObjectKeys(sourceFile, "TARGET_FAMILY_LABELS"));
  const kindWordKeys = extractObjectKeys(sourceFile, "ROW_KIND_WORDS");
  const suffixKeys = extractObjectKeys(sourceFile, "ROW_FAMILY_SUFFIXES");
  const stateFieldKeys = extractObjectKeys(sourceFile, "ROW_STATE_FIELDS");

  const callSites = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "placedTargetTiles") {
      callSites.push({
        line: lineNumber(sourceFile, node),
        fn: enclosingFunctionName(node),
        argCount: node.arguments.length,
        argsText: node.arguments.map((a) => a.getText(sourceFile)),
        extentOnly: isBoundingExtentLoop(node),
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  const rowCallSites = callSites.filter((c) => !c.extentOnly);
  if (labelKeys.size === 0 || rowCallSites.length === 0) {
    return {
      blocked: `empty_population:labels=${labelKeys.size},calls=${rowCallSites.length}`,
      examinedCalls: callSites.length,
      rowRenderers: rowCallSites.length,
      findings: [],
    };
  }

  const findings = [];

  for (const call of rowCallSites) {
    if (call.argCount < 4) {
      findings.push({
        code: "selection_drops_family_row_renderer",
        line: call.line,
        fn: call.fn,
        argCount: call.argCount,
        detail: `expected 4 arguments (rows, state, ROW_KIND_WORDS[family], family), saw ${call.argCount}`,
      });
      continue;
    }
    const kindWordArg = call.argsText[2] ?? "";
    if (!kindWordArg.includes("ROW_KIND_WORDS")) {
      findings.push({
        code: "selection_drops_family_row_renderer",
        line: call.line,
        fn: call.fn,
        argCount: call.argCount,
        detail: `3rd argument (${kindWordArg}) must read ROW_KIND_WORDS`,
      });
    }
  }

  for (const family of [...kindWordKeys, ...suffixKeys, ...stateFieldKeys]) {
    if (!labelKeys.has(family)) {
      findings.push({
        code: "unknown_row_renderer_family",
        family,
        detail: `family declared in row renderer table without TARGET_FAMILY_LABELS entry`,
      });
    }
  }

  return {
    blocked: null,
    examinedCalls: callSites.length,
    rowRenderers: rowCallSites.length,
    rowTables: {
      labels: labelKeys.size,
      kindWords: kindWordKeys.length,
      suffixes: suffixKeys.length,
      stateFields: stateFieldKeys.length,
    },
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateObservationSelectionParity,
  blockedText: (report) => `observation_selection_parity_blocked: ${report.blocked}`,
  summaryText: (report) =>
    `observation_selection_parity examined_calls=${report.examinedCalls} row_renderers=${report.rowRenderers} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.fn ?? f.family}:${f.line ?? 0}:${f.detail}`,
});

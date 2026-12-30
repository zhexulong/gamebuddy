#!/usr/bin/env node
/**
 * Model-facing tool definitions and bounded JSON outputs must avoid context bloat, unbounded list dumps, and
 * per-row redundant boilerplate.
 *
 * Compact, denoised, bounded JSON is valid for machine-readable agent tools. This gate catches the three defect
 * classes that waste context budget across `host/src`:
 *   1. `tool_list_output_unbounded` - a list/catalog/shape builder serialized into `content[].text` has no `.slice(` /
 *      limit / `omitted` bound (e.g. `stardew_interaction_catalog`, `stardew_search_interactions`, `planShape`).
 *   2. `tool_json_carries_redundant_row_boilerplate` - an array element builder (`.map(...)`) repeats invocation-wide
 *      invariants (`availableNow: true`, `snapshotRevision`, `location`) on every returned item.
 *   3. `tool_description_exceeds_budget` - a mounted `defineTool` `description` exceeds `MAX_TOOL_DESCRIPTION_CHARS`.
 *   4. `plan_readings_note_repeats_per_node` - `planReadingsNote` emits `boundFromSnapshot` / `resolvedFromObservation` /
 *      `resolvedAtExecution` raw per-node arrays, or pipes them through a helper that does not group by `Map`.
 *
 * Population is derived via TypeScript AST from all `defineTool(...)` calls under `host/src/**\/*.ts` (excluding
 * tests). Exit 0 when compliant, 1 on findings, 2 when blocked on an empty population.
 */
// source-invariant: TypeScript types allow unbounded arrays, repeated per-item envelope fields, and multi-kilobyte `description` strings on `defineTool`; this gate inspects `host/src` ASTs.
// source-expiry: when `defineTool` enforces typed paginated list envelopes and static description length limits, retire this AST scan.
// red-proof: inject  (1) a catalog tool serializing `actions` via `JSON.stringify(actions)` with no `.slice(` / `omitted` -> `tool_list_output_unbounded`; (2) `actions.map((a) => ({ actionId: a.id, availableNow: true, snapshotRevision: 1 }))` -> `tool_json_carries_redundant_row_boilerplate`; (3) a `description` over `MAX_TOOL_DESCRIPTION_CHARS` -> `tool_description_exceeds_budget`; (4) `planReadingsNote` returning raw `compiled.resolvedFromObservation` -> `plan_readings_note_repeats_per_node` (gates/product/check-model-tool-text-efficiency.test.mjs)

export const gateDeclaration = {
  id: "check-model-tool-text-efficiency",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { loadHostTypeScript, runStructuredGateCli, unwrapTsExpression } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const ts = loadHostTypeScript(REPO_ROOT);

/**
 * The ceiling one mounted tool's `description` may reach.
 *
 * LOWERED AFTER THE MEASURED ABLATION, NEVER TO HIDE A REGRESSION. The plan tool's description carries the typed
 * `snapshot.observed` contract and the facts later gates pin there: `sleep()`'s refusal, the per-family iteration condition,
 * one-plan-at-a-time, the two rectangle populations (`snapshot.observed` / `snapshot.observedOnThisMap`) and the crop loop's
 * `watered` guard. The 2026-12-24 plan-work description ablation moved the detailed frozen-snapshot correction to the
 * accepted plan answer and the duplicate status/per-tile lists to their owning tools: measured static lower bounds are now
 * `stardew_plan_work` 1980 chars (was 2675) and `stardew_observe` 2085 chars. Two thousand one hundred leaves those facts
 * intact while still refusing the shapes this gate exists for (`JSON.stringify(actions)` rows, a catalog dump, a repeated
 * envelope key list, a multi-kilobyte description).
 */
export const MAX_TOOL_DESCRIPTION_CHARS = 2100;

const PLAN_READING_FIELDS = new Set(["boundFromSnapshot", "resolvedFromObservation", "resolvedAtExecution"]);

function groupingHelperNames(parsed) {
  const names = new Set();
  for (const { fnBodies } of parsed) {
    for (const [name, nodes] of fnBodies) {
      for (const fnNode of nodes) {
        const text = fnNode.getText();
        const groupsByKey = /\bnew Map\s*[<(]/u.test(text) && /\.set\(/u.test(text) && /\.get\(/u.test(text);
        const reducesGroups = /\.values\(/u.test(text) || /for\s*\(\s*const\s+\[/u.test(text);
        if (groupsByKey && reducesGroups) names.add(name);
      }
    }
  }
  return names;
}

function planReadingViolationOf(node, groupingHelpers, sourceFile) {
  if (!ts.isPropertyAssignment(node)) return null;
  const name = ts.isIdentifier(node.name) ? node.name.text : undefined;
  if (!(name !== undefined && PLAN_READING_FIELDS.has(name))) return null;
  const init = unwrapExpr(node.initializer);
  if (!ts.isCallExpression(init)) {
    return { line: lineNumber(sourceFile, node), detail: `field=${name}:uncompacted=true` };
  }
  const callee = unwrapExpr(init.expression);
  if (ts.isIdentifier(callee) && groupingHelpers.has(callee.text)) return null;
  return {
    line: lineNumber(sourceFile, node),
    detail: `field=${name}:callee=${ts.isIdentifier(callee) ? callee.text : "unknown"}`,
  };
}

function planReadingsNoteViolations(fnNode, groupingHelpers, sourceFile) {
  const violations = [];
  function walk(node) {
    const violation = planReadingViolationOf(node, groupingHelpers, sourceFile);
    if (violation) violations.push(violation);
    ts.forEachChild(node, walk);
  }
  walk(fnNode);
  return violations;
}

function collectPlanReadingsNoteFindings(parsed, groupingHelpers, findings, seenKeys) {
  let examined = 0;
  for (const { filePath, sourceFile, fnBodies } of parsed) {
    const nodes = fnBodies.get("planReadingsNote");
    if (!nodes || nodes.length === 0) continue;
    examined += nodes.length;
    const relPath = filePath.replace(/\\/gu, "/").replace(/^.*\/host\/src\//u, "host/src/");
    for (const fnNode of nodes) {
      for (const violation of planReadingsNoteViolations(fnNode, groupingHelpers, sourceFile)) {
        const key = `${relPath}:planReadingsNote:plan_readings_note_repeats_per_node:${violation.line}:${violation.detail}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        findings.push({
          code: "plan_readings_note_repeats_per_node",
          tool: "planReadingsNote",
          file: relPath,
          line: violation.line,
          detail: violation.detail,
        });
      }
    }
  }
  return examined;
}

const REPEATED_ENVELOPE_ROW_KEYS = new Set(["availableNow", "snapshotRevision", "location"]);

function collectHostTsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectHostTsFiles(full, out);
      continue;
    }
    if (!(entry.isFile() && entry.name.endsWith(".ts"))) continue;
    if (
      entry.name.endsWith(".test.ts") ||
      entry.name.endsWith(".private.test.ts") ||
      entry.name.endsWith(".test-support.ts")
    ) {
      continue;
    }
    out.push(full);
  }
  return out.sort();
}

function lineNumber(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

const unwrapExpr = (node) => unwrapTsExpression(ts, node);

function propertyOf(objLiteral, propName) {
  for (const prop of objLiteral.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === propName) {
      return prop.initializer;
    }
    if (ts.isMethodDeclaration(prop) && ts.isIdentifier(prop.name) && prop.name.text === propName) {
      return prop;
    }
  }
  return undefined;
}

function evalBinaryAddExpr(expr, constMap, opts, depth) {
  const left = evalStringExpr(expr.left, constMap, opts, depth + 1);
  const right = evalStringExpr(expr.right, constMap, opts, depth + 1);
  if (left !== undefined && right !== undefined) return left + right;
  return opts.lowerBoundForCalls ? `${left ?? ""}${right ?? ""}` : undefined;
}

function evalTemplateLiteralExpr(expr, constMap, opts, depth) {
  let text = expr.head.text;
  for (const span of expr.templateSpans) {
    const part = evalStringExpr(span.expression, constMap, opts, depth + 1);
    if (part === undefined && !opts.lowerBoundForCalls) return undefined;
    text += `${part ?? ""}${span.literal.text}`;
  }
  return text;
}

function evalCallStringExpr(expr, constMap, opts, depth) {
  if (!ts.isIdentifier(expr.expression)) return undefined;
  const name = expr.expression.text;
  if (name === "String") {
    const inner = expr.arguments[0] ? evalStringExpr(expr.arguments[0], constMap, opts, depth + 1) : undefined;
    return inner ?? (opts.lowerBoundForCalls ? "0" : undefined);
  }
  if (opts.lowerBoundForCalls && opts.exportedBuilders) {
    return opts.exportedBuilders.get(name)?.minStaticText;
  }
  return undefined;
}

function evalStringExpr(node, constMap, opts = { lowerBoundForCalls: false, exportedBuilders: null }, depth = 0) {
  if (!node || depth > 64) return undefined;
  const expr = unwrapExpr(node);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) || ts.isNumericLiteral(expr)) {
    return expr.text;
  }
  if (ts.isIdentifier(expr)) return constMap.get(expr.text);
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return evalBinaryAddExpr(expr, constMap, opts, depth);
  }
  if (ts.isTemplateExpression(expr)) {
    return evalTemplateLiteralExpr(expr, constMap, opts, depth);
  }
  if (ts.isCallExpression(expr)) {
    return evalCallStringExpr(expr, constMap, opts, depth);
  }
  return undefined;
}

function extractStaticReturnLowerBound(fnNode, constMap) {
  let result;
  function visit(node) {
    if (result !== undefined) return;
    if (ts.isReturnStatement(node) && node.expression) {
      result = evalStringExpr(node.expression, constMap, { lowerBoundForCalls: true, exportedBuilders: null });
    }
    if (node === fnNode || !ts.isFunctionLike(node)) {
      ts.forEachChild(node, visit);
    }
  }
  visit(fnNode.body ?? fnNode);
  return result;
}

function parseHostFile(filePath, exportedFns, exportedDescriptionBuilders) {
  const sourceText = readFileSync(filePath, "utf8");
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const constMap = new Map();
  const fnBodies = new Map();

  function recordFn(name, fnNode) {
    if (!(name && fnNode)) return;
    if (!fnBodies.has(name)) fnBodies.set(name, []);
    fnBodies.get(name).push(fnNode);
    const isExported =
      ts.isFunctionDeclaration(fnNode) && fnNode.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!isExported) return;
    exportedFns.set(name, { filePath, sourceFile, fnNode });
    if (name.endsWith("Description")) {
      const minStaticText = extractStaticReturnLowerBound(fnNode, constMap);
      if (minStaticText !== undefined) exportedDescriptionBuilders.set(name, { minStaticText });
    }
  }

  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const strVal = evalStringExpr(node.initializer, constMap);
      if (strVal !== undefined) constMap.set(node.name.text, strVal);
      const init = unwrapExpr(node.initializer);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) recordFn(node.name.text, init);
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      recordFn(node.name.text, node);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return { filePath, sourceFile, constMap, fnBodies };
}

function collectProgramMetadata(files) {
  const parsed = [];
  const exportedFns = new Map();
  const exportedDescriptionBuilders = new Map();
  for (const filePath of files) {
    parsed.push(parseHostFile(filePath, exportedFns, exportedDescriptionBuilders));
  }
  return { parsed, exportedFns, exportedDescriptionBuilders };
}

function collectLocalVarInitializers(scopeNode) {
  const vars = new Map();
  function walk(node) {
    if (node !== scopeNode && (ts.isFunctionLike(node) || ts.isClassLike(node))) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      vars.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, walk);
  }
  walk(scopeNode);
  return vars;
}

function isJsonStringifyCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = unwrapExpr(node.expression);
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "JSON" &&
    callee.name.text === "stringify"
  );
}

function exprContainsJsonStringify(expr, localVars, visitedVars = new Set()) {
  let found = null;
  function walk(node) {
    if (!node || found) return;
    const unwrapped = unwrapExpr(node);
    if (isJsonStringifyCall(unwrapped)) {
      found = unwrapped;
      return;
    }
    if (ts.isIdentifier(unwrapped) && !visitedVars.has(unwrapped.text) && localVars.has(unwrapped.text)) {
      visitedVars.add(unwrapped.text);
      walk(localVars.get(unwrapped.text));
      return;
    }
    ts.forEachChild(unwrapped, walk);
  }
  walk(expr);
  return found;
}

function hasArrayBoundSignal(fnNode) {
  const text = fnNode.getText();
  return /\.slice\(/u.test(text) || /\bomitted\b/u.test(text) || /\bpageSize\b/u.test(text);
}

function inspectMapObjectBoilerplate(mapCallNode, sourceFile) {
  const cb = unwrapExpr(mapCallNode.arguments[0]);
  if (!(cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)))) return null;
  const body = unwrapExpr(cb.body);
  if (!(body && ts.isObjectLiteralExpression(body))) return null;
  const repeated = [];
  for (const prop of body.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && REPEATED_ENVELOPE_ROW_KEYS.has(prop.name.text)) {
      repeated.push(prop.name.text);
    }
  }
  return repeated.length >= 2 ? { line: lineNumber(sourceFile, body), keys: repeated } : null;
}

function findRepeatedRowBoilerplate(expr, sourceFile) {
  const hits = [];
  function walk(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "map" &&
      node.arguments.length >= 1
    ) {
      const hit = inspectMapObjectBoilerplate(node, sourceFile);
      if (hit) hits.push(hit);
    }
    ts.forEachChild(node, walk);
  }
  walk(expr);
  return hits;
}

function inspectContentArrayElement(el, localVars, fnNode, sourceFile, addFinding) {
  const item = unwrapExpr(el);
  if (!(item && ts.isObjectLiteralExpression(item))) return;
  const textExpr = propertyOf(item, "text");
  if (!textExpr) return;
  const jsonCall = exprContainsJsonStringify(textExpr, localVars);
  if (!jsonCall) return;
  const arg = unwrapExpr(jsonCall.arguments[0]);
  const argName = arg && ts.isIdentifier(arg) ? arg.text : undefined;
  const init = argName ? localVars.get(argName) : undefined;
  if (argName && /^(?:actions|events|rows|entries|matches)$/u.test(argName) && !hasArrayBoundSignal(fnNode)) {
    addFinding("tool_list_output_unbounded", lineNumber(sourceFile, jsonCall), { detail: `unbounded=${argName}` });
  }
  if (init) {
    for (const boilerplate of findRepeatedRowBoilerplate(init, sourceFile)) {
      addFinding("tool_json_carries_redundant_row_boilerplate", boilerplate.line, {
        detail: `repeated_keys=${boilerplate.keys.join(",")}`,
      });
    }
  }
}

function inspectContentObjectLiteral(objLiteral, localVars, fnNode, sourceFile, addFinding) {
  const contentExpr = propertyOf(objLiteral, "content");
  if (!contentExpr) return;
  const arr = unwrapExpr(contentExpr);
  if (!(arr && ts.isArrayLiteralExpression(arr))) return;
  for (const el of arr.elements) {
    inspectContentArrayElement(el, localVars, fnNode, sourceFile, addFinding);
  }
}

function checkListReturnBoundAndBoilerplate(
  fnNode,
  sourceFile,
  exportedFns,
  toolName,
  relPath,
  root,
  findings,
  seenKeys,
) {
  const localVars = collectLocalVarInitializers(fnNode);

  function addFinding(code, line, extra, fileOverride = relPath) {
    const key = `${fileOverride}:${toolName}:${code}:${line}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    findings.push({ code, tool: toolName, file: fileOverride, line, ...extra });
  }

  function walk(node) {
    if (node !== fnNode && ts.isFunctionDeclaration(node)) return;
    if (ts.isObjectLiteralExpression(node)) {
      inspectContentObjectLiteral(node, localVars, fnNode, sourceFile, addFinding);
    } else if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(node.expression);
      const calleeName = ts.isIdentifier(callee) ? callee.text : undefined;
      if (calleeName === "planShape" || calleeName === "visibleActions") {
        const target = exportedFns.get(calleeName);
        if (target && !hasArrayBoundSignal(target.fnNode)) {
          const targetRel = relative(root, target.filePath).replace(/\\/gu, "/");
          addFinding(
            "tool_list_output_unbounded",
            lineNumber(target.sourceFile, target.fnNode),
            { detail: `unbounded=${calleeName}()` },
            targetRel,
          );
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(fnNode);
}

const SUPERSESSION_HINT = /use\s+['"`]([a-z0-9_]+)['"`]\s+instead/iu;

function checkSupersededToolMount(tools, findings) {
  const names = new Set(tools.map((t) => t.tool));
  for (const t of tools) {
    if (!t.descText) continue;
    const m = SUPERSESSION_HINT.exec(t.descText);
    const replacement = m?.[1];
    if (replacement && replacement !== t.tool && names.has(replacement)) {
      findings.push({
        code: "tool_superseded_by_higher_level_tool",
        tool: t.tool,
        file: t.file,
        line: t.line,
        detail: `superseded_by=${replacement}`,
      });
    }
  }
}

function inspectDefineToolNode(node, ctx, tools, findings, seenKeys) {
  const { sourceFile, constMap, exportedFns, exportedDescriptionBuilders, relPath, root } = ctx;
  const arg0 = unwrapExpr(node.arguments[0]);
  if (!(arg0 && ts.isObjectLiteralExpression(arg0))) return;
  const nameProp = propertyOf(arg0, "name");
  const toolName =
    (nameProp ? evalStringExpr(nameProp, constMap) : undefined) ??
    (nameProp ? nameProp.getText(sourceFile) : `unnamed@${lineNumber(sourceFile, node)}`);
  const descProp = propertyOf(arg0, "description");
  const descText = descProp
    ? evalStringExpr(descProp, constMap, { lowerBoundForCalls: true, exportedBuilders: exportedDescriptionBuilders })
    : undefined;
  const descChars = descText === undefined ? null : descText.length;
  tools.push({ tool: toolName, file: relPath, line: lineNumber(sourceFile, node), descChars, descText });

  if (descChars !== null && descChars > MAX_TOOL_DESCRIPTION_CHARS) {
    findings.push({
      code: "tool_description_exceeds_budget",
      tool: toolName,
      file: relPath,
      line: lineNumber(sourceFile, descProp),
      detail: `chars=${descChars} limit=${MAX_TOOL_DESCRIPTION_CHARS}`,
    });
  }

  const executeProp = propertyOf(arg0, "execute");
  const executeFn = executeProp ? unwrapExpr(executeProp) : undefined;
  if (executeFn) {
    checkListReturnBoundAndBoilerplate(executeFn, sourceFile, exportedFns, toolName, relPath, root, findings, seenKeys);
  }
}

/** Analyze every `defineTool(...)` definition under `<root>/host/src`. */
export function evaluateToolTextEfficiency({ root = REPO_ROOT } = {}) {
  const hostSrc = resolve(root, "host", "src");
  const files = collectHostTsFiles(hostSrc);
  const { parsed, exportedFns, exportedDescriptionBuilders } = collectProgramMetadata(files);
  const findings = [];
  const seenKeys = new Set();
  const tools = [];

  for (const { filePath, sourceFile, constMap } of parsed) {
    const relPath = relative(root, filePath).replace(/\\/gu, "/");
    const ctx = { sourceFile, constMap, exportedFns, exportedDescriptionBuilders, relPath, root };
    function visit(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "defineTool" &&
        node.arguments.length >= 1
      ) {
        inspectDefineToolNode(node, ctx, tools, findings, seenKeys);
      }
      ts.forEachChild(node, visit);
    }
    visit(sourceFile);
  }

  checkSupersededToolMount(tools, findings);
  const planReadingsNotesExamined = collectPlanReadingsNoteFindings(
    parsed,
    groupingHelperNames(parsed),
    findings,
    seenKeys,
  );

  return {
    filesExamined: files.length,
    toolsExamined: tools.length,
    planReadingsNotesExamined,
    tools: tools.map(({ descText: _descText, ...rest }) => rest),
    findings,
  };
}

runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: REPO_ROOT,
  evaluate: evaluateToolTextEfficiency,
  isBlocked: (report) => report.filesExamined === 0 || report.toolsExamined === 0,
  blockedText: (report) => `tool_text_efficiency_blocked: files=${report.filesExamined} tools=${report.toolsExamined}`,
  summaryText: (report) =>
    `model_tool_text_efficiency files=${report.filesExamined} tools=${report.toolsExamined} ` +
    `plan_readings_notes=${String(report.planReadingsNotesExamined ?? 0)} findings=${report.findings.length}`,
  formatFinding: (f) => `${f.code}:${f.file}:${f.line}:${f.tool}:${f.detail}`,
});

#!/usr/bin/env node
/**
 * Multi-layer hand-written field forwarding & persistence completeness gate.
 *
 * WHY THIS EXISTS (measured 2026-11-27). Across `StardewPlayerSettingsStore`,
 * `coordinator.updatePlayerSettings()`, and `stageAiClientProfile()`, each layer
 * copied fields out of an input/record/projection object into a new object literal
 * instead of spreading. TypeScript allowed newly added optional fields (`windowMode`,
 * `deniedActions`) to be silently omitted from `writeMergingForeignKeys()`,
 * `updatePlayerSettings()`, and `aiClientConfig` (`JSON.stringify({...})`) with
 * zero compile errors.
 *
 * POPULATION & INVARIANT. Derived from `host/tsconfig.json` (excluding tests and
 * test scaffolding). Every top-level object literal `L` that pulls >= 2 properties
 * from a typed source identifier `srcVar` without `...srcVar` (or an overlapping
 * spread) must preserve:
 *   1. `typed_forwarding_field_dropped` — every property shared by BOTH `Source`
 *      and `L`'s contextual `Target` type (when `Target` is a concrete named/shaped
 *      record and not an index-only map or TypeBox schema option bag).
 *   2. `serialization_field_dropped` — for open targets (`Record<string, unknown>`
 *      or `JSON.stringify({...})`) consuming a Settings / Preference / Profile /
 *      Policy / ConfigIdentity record, every non-envelope property of `Source`
 *      (scanning nested property literals inside `L` as well).
 *
 * red-proof: inject  (1) remove `windowMode` from `coordinator.updatePlayerSettings` ->
 *   `typed_forwarding_field_dropped:...windowMode`; (2) remove `windowMode` from
 *   `writeMergingForeignKeys` -> `serialization_field_dropped:...windowMode`;
 *   (3) remove `WindowMode` from `composer` `aiClientConfig` ->
 *   `serialization_field_dropped:...WindowMode`; (4) empty tree -> exit 2 (`blocked`).
 *   (gates/arch/check-manual-field-forwarding.test.mjs)
 */

export const gateDeclaration = {
  id: "check-manual-field-forwarding",
  domain: "arch",
  tier: "l0",
  kind: "contract",
};

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { rootFromArgv, runGateMain } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const requireFromHost = createRequire(new URL("../../host/package.json", import.meta.url));
const ts = requireFromHost("typescript");

const SKIP_KEYS = new Set(["schemaVersion", "revision"]);
const SETTINGS_CONFIG_SOURCE = /(Settings|Preference|Profile|Policy|ConfigIdentity|ModActionPolicyProjection)/;

function isTestOrGeneratedPath(fileName) {
  const fn = fileName.replaceAll("\\", "/");
  return (
    !fn.includes("/host/src/") ||
    fn.endsWith(".test.ts") ||
    fn.endsWith(".generated.ts") ||
    fn.includes("test-support") ||
    fn.includes("test-fixtures")
  );
}

function getTypeProps(checker, type) {
  if (!type) return new Map();
  const nonNull = checker.getNonNullableType(type);
  if (
    nonNull.isStringLiteral() ||
    nonNull.isNumberLiteral() ||
    nonNull.flags &
      (ts.TypeFlags.String | ts.TypeFlags.Number | ts.TypeFlags.Boolean | ts.TypeFlags.Any | ts.TypeFlags.Unknown)
  ) {
    return new Map();
  }
  const props = new Map();
  for (const sym of nonNull.getProperties()) {
    const name = sym.getName();
    if (sym.flags & ts.SymbolFlags.Method) continue;
    const decl = sym.valueDeclaration ?? sym.declarations?.[0];
    if (!decl) continue;
    const propType = checker.getTypeOfSymbolAtLocation(sym, decl);
    if (checker.getSignaturesOfType(propType, ts.SignatureKind.Call).length > 0) continue;
    const sf = decl.getSourceFile?.();
    if (sf && (sf.fileName.includes("node_modules/typescript/lib") || sf.fileName.includes("@types/node"))) continue;
    props.set(name, (sym.flags & ts.SymbolFlags.Optional) !== 0);
  }
  return props;
}

function isTypeboxSchemaOptionsTarget(type, checker) {
  if (!type) return false;
  const checkSingle = (t) => {
    const declFile = t.symbol?.declarations?.[0]?.getSourceFile?.()?.fileName ?? "";
    const aliasFile = t.aliasSymbol?.declarations?.[0]?.getSourceFile?.()?.fileName ?? "";
    return declFile.includes("@sinclair/typebox") || aliasFile.includes("@sinclair/typebox");
  };
  if (type.isUnion() ? type.types.some(checkSingle) : checkSingle(type)) return true;
  if (type.isIntersection?.() && type.types.some(checkSingle)) return true;
  for (const sym of type.getProperties?.() ?? []) {
    const fn = sym.declarations?.[0]?.getSourceFile?.()?.fileName ?? "";
    if (fn.includes("@sinclair/typebox")) return true;
  }
  const typeStr = checker.typeToString(type);
  return /(TNumberOptions|TIntegerOptions|TStringOptions|TSchema|NumericOptions|StringOptions)/.test(typeStr);
}

function getSourceDeclarationName(checker, exprNode, sf, srcVar) {
  const sym = checker.getSymbolAtLocation(exprNode);
  const decl = sym?.valueDeclaration ?? sym?.declarations?.[0];
  const annotatedType = decl?.type ? decl.type.getText(sf) : "";
  return `${srcVar} ${annotatedType}`;
}

function exprText(sf, expr) {
  return expr.getText(sf);
}

function collectLiteralKeysAndSources(sf, objLit) {
  const explicitKeys = new Set();
  const sources = new Map();
  const spreadExprs = new Map();

  function recordExprSource(expr) {
    if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
      const key = expr.expression.text;
      let entry = sources.get(key);
      if (!entry) {
        entry = { usedKeys: new Set(), exprNode: expr.expression };
        sources.set(key, entry);
      }
      entry.usedKeys.add(expr.name.text);
    } else if (
      ts.isArrayLiteralExpression(expr) &&
      expr.elements.length === 1 &&
      ts.isSpreadElement(expr.elements[0])
    ) {
      recordExprSource(expr.elements[0].expression);
    }
  }

  function scanProps(lit, recurseNested) {
    for (const prop of lit.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const k = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
        if (k) explicitKeys.add(k);
        recordExprSource(prop.initializer);
        if (recurseNested && ts.isObjectLiteralExpression(prop.initializer)) {
          scanProps(prop.initializer, true);
        }
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        explicitKeys.add(prop.name.text);
      } else if (ts.isSpreadAssignment(prop)) {
        let expr = prop.expression;
        if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
          spreadExprs.set(exprText(sf, expr), expr);
        } else {
          if (ts.isParenthesizedExpression(expr)) expr = expr.expression;
          if (ts.isConditionalExpression(expr)) {
            for (const br of [expr.whenTrue, expr.whenFalse]) {
              if (ts.isObjectLiteralExpression(br)) scanProps(br, recurseNested);
            }
          }
        }
      }
    }
  }

  scanProps(objLit, true);
  return { explicitKeys, sources, spreadExprs };
}

function isTopLevelObjectLiteral(node) {
  let cur = node.parent;
  while (cur && (ts.isParenthesizedExpression(cur) || ts.isConditionalExpression(cur))) {
    cur = cur.parent;
  }
  if (cur && ts.isSpreadAssignment(cur)) return false;
  if (cur && ts.isPropertyAssignment(cur)) {
    const outer = cur.parent;
    if (ts.isObjectLiteralExpression(outer) && outer.properties.length >= 3) return false;
  }
  return true;
}

export function evaluateManualFieldForwarding(root = REPO_ROOT) {
  const hostDir = resolve(root, "host");
  const tsconfigPath = join(hostDir, "tsconfig.json");
  if (!existsSync(tsconfigPath)) {
    return {
      status: "blocked",
      reason: `manual_field_forwarding_missing_tsconfig:${tsconfigPath}`,
      sitesExamined: 0,
      typedSites: 0,
      serializationSites: 0,
      findings: [{ code: "manual_field_forwarding_missing_tsconfig", detail: tsconfigPath }],
    };
  }

  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (configFile.error) {
    return {
      status: "blocked",
      reason: "manual_field_forwarding_tsconfig_unreadable",
      sitesExamined: 0,
      typedSites: 0,
      serializationSites: 0,
      findings: [{ code: "manual_field_forwarding_tsconfig_unreadable", detail: tsconfigPath }],
    };
  }

  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, hostDir);
  if (parsed.fileNames.length === 0) {
    return {
      status: "blocked",
      reason: "manual_field_forwarding_empty_population",
      sitesExamined: 0,
      typedSites: 0,
      serializationSites: 0,
      findings: [{ code: "manual_field_forwarding_empty_population", detail: tsconfigPath }],
    };
  }

  const compilerHost = ts.createCompilerHost(parsed.options);
  if (!existsSync(join(hostDir, "node_modules")) && existsSync(join(REPO_ROOT, "host", "node_modules"))) {
    const fallbackRoot = join(REPO_ROOT, "host");
    const defaultResolve = compilerHost.resolveModuleNames?.bind(compilerHost);
    compilerHost.resolveModuleNames = (moduleNames, containingFile, _reused, redirected, options) =>
      moduleNames.map((name) => {
        const direct = defaultResolve
          ? defaultResolve([name], containingFile, _reused, redirected, options)[0]
          : ts.resolveModuleName(name, containingFile, options, compilerHost).resolvedModule;
        if (direct) return direct;
        return ts.resolveModuleName(name, join(fallbackRoot, "src", "index.ts"), options, compilerHost).resolvedModule;
      });
  }

  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options, host: compilerHost });
  const checker = program.getTypeChecker();

  let typedSites = 0;
  let serializationSites = 0;
  let sourceFilesExamined = 0;
  const findings = [];

  for (const sf of program.getSourceFiles()) {
    if (isTestOrGeneratedPath(sf.fileName)) continue;
    sourceFilesExamined += 1;
    const relFile = sf.fileName
      .replaceAll("\\", "/")
      .slice(sf.fileName.replaceAll("\\", "/").indexOf("/host/src/") + 1);

    function visit(node) {
      if (ts.isObjectLiteralExpression(node) && node.properties.length >= 2 && isTopLevelObjectLiteral(node)) {
        const contextual = checker.getContextualType(node);
        const isJsonStringifyArg =
          node.parent &&
          ts.isCallExpression(node.parent) &&
          ts.isPropertyAccessExpression(node.parent.expression) &&
          ts.isIdentifier(node.parent.expression.expression) &&
          node.parent.expression.expression.text === "JSON" &&
          node.parent.expression.name.text === "stringify";
        const isOpenRecordTarget =
          isJsonStringifyArg ||
          (contextual !== undefined &&
            Boolean(contextual.getStringIndexType()) &&
            getTypeProps(checker, contextual).size === 0);

        const targetProps =
          contextual && !isOpenRecordTarget && !isTypeboxSchemaOptionsTarget(contextual, checker)
            ? getTypeProps(checker, contextual)
            : null;
        const { explicitKeys, sources, spreadExprs } = collectLiteralKeysAndSources(sf, node);

        const spreadProvidedKeys = new Set();
        for (const sNode of spreadExprs.values()) {
          for (const k of getTypeProps(checker, checker.getTypeAtLocation(sNode)).keys()) {
            spreadProvidedKeys.add(k);
          }
        }

        for (const [srcVar, { usedKeys, exprNode }] of sources.entries()) {
          if (usedKeys.size < 2 || spreadExprs.has(srcVar)) continue;
          const srcType = checker.getTypeAtLocation(exprNode);
          const srcProps = getTypeProps(checker, srcType);
          if (srcProps.size < 3) continue;
          const symName = srcType.symbol?.name ?? srcType.aliasSymbol?.name ?? "";
          const srcTypeName = checker.typeToString(srcType);
          const declHint = getSourceDeclarationName(checker, exprNode, sf, srcVar);

          if (targetProps && targetProps.size >= 3) {
            typedSites += 1;
            const dropped = [];
            for (const k of srcProps.keys()) {
              if (SKIP_KEYS.has(k)) continue;
              if (targetProps.has(k) && !explicitKeys.has(k) && !usedKeys.has(k) && !spreadProvidedKeys.has(k)) {
                dropped.push(k);
              }
            }
            if (dropped.length > 0) {
              const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
              for (const field of dropped) {
                findings.push({
                  code: "typed_forwarding_field_dropped",
                  detail: `${relFile}:${line}:${srcVar}:${field} (${symName || srcTypeName})`,
                });
              }
            }
          } else if (
            isOpenRecordTarget &&
            (SETTINGS_CONFIG_SOURCE.test(symName) ||
              SETTINGS_CONFIG_SOURCE.test(srcTypeName) ||
              SETTINGS_CONFIG_SOURCE.test(declHint))
          ) {
            serializationSites += 1;
            const dropped = [];
            for (const k of srcProps.keys()) {
              if (SKIP_KEYS.has(k)) continue;
              if (!explicitKeys.has(k) && !usedKeys.has(k) && !spreadProvidedKeys.has(k)) {
                dropped.push(k);
              }
            }
            if (dropped.length > 0) {
              const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
              for (const field of dropped) {
                findings.push({
                  code: "serialization_field_dropped",
                  detail: `${relFile}:${line}:${srcVar}:${field} (${symName || srcTypeName})`,
                });
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(sf);
  }

  const sitesExamined = typedSites + serializationSites;
  if (sourceFilesExamined === 0 || sitesExamined === 0) {
    return {
      status: "blocked",
      reason: "manual_field_forwarding_empty_population",
      examined: 0,
      sourceFilesExamined,
      sitesExamined,
      typedSites,
      serializationSites,
      findings: [{ code: "manual_field_forwarding_empty_population", detail: `${sourceFilesExamined} files` }],
    };
  }

  return {
    status: findings.length === 0 ? "passed" : "failed",
    examined: sitesExamined,
    sourceFilesExamined,
    sitesExamined,
    typedSites,
    serializationSites,
    findings,
  };
}

function main(argv = process.argv) {
  const root = rootFromArgv(argv, REPO_ROOT);
  const result = evaluateManualFieldForwarding(root);
  if (argv.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `forwarding sites examined ${result.sitesExamined} · typed ${result.typedSites} · serialization ${result.serializationSites} · files ${result.sourceFilesExamined ?? 0} · findings ${result.findings.length}`,
    );
    // ONE MACHINE-READABLE LINE beside the summary: `check-harness-conformance` reads a report, and a gate that printed only
    // prose is `falsifier_signature_missing` (measured 2026-11-27).
    console.log(
      JSON.stringify({
        gate: gateDeclaration.id,
        status: result.status,
        examined: result.sitesExamined,
        mode: gateDeclaration.kind,
        findings: result.findings.map((f) => `${f.code}:${f.detail}`),
      }),
    );
    for (const f of result.findings) {
      console.error(`${f.code}:${f.detail}`);
    }
  }
  if (result.status === "blocked") return 2;
  return result.findings.length === 0 ? 0 : 1;
}

runGateMain(main, import.meta.url);

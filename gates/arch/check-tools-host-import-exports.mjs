#!/usr/bin/env node
/**
 * Gate: every `host/dist-test/*.js` (and `host/src/*.ts`) import or dynamic load in `tools/` and `gates/`
 * must name an existing Host module and value export in `host/src/`.
 *
 * WHY THIS EXISTS (measured on real `HEAD` defects):
 *   - `pnpm typecheck` checks TypeScript sources inside `host/src/`, not untyped `.mjs` callers in `tools/`
 *     and `gates/`. When an export moves between Host modules, `tsc` stays green while `.mjs` callers crash
 *     with `SyntaxError` on load (`tools/run-live-chat-card-e2e.mjs` importing `buildChatCompanionSystemPrompt`
 *     from `identity-profile.js`) or silently read `undefined` (`wire-contract.test.mjs`, `wire-capture.mjs`,
 *     `run-wire-contract-live.mjs` reading `COMPANION_ACTION_SYNTAX` from `identity-profile.js`).
 *   - Checking `host/src/*.ts` exports through `@vscode/tree-sitter-wasm` runs at L0 without building
 *     `host/dist-test/`.
 *
 * red-proof: inject  delete or move a Host export named by a `tools/` `.mjs` caller, or point an import
 *   at a missing `host/dist-test` module -> `host_export_missing` / `host_module_missing` naming file,
 *   line, symbol and target module; empty root exits 2 (gates/arch/check-tools-host-import-exports.test.mjs).
 */

// source-invariant: untyped `.mjs` tooling under `tools/` and `gates/` imports `host/dist-test/*.js` (compiled from `host/src/*.ts`) without a TypeScript compiler boundary, so `tsc` never sees when an export moves or is deleted.
// source-expiry: when all `tools/` and `gates/` callers compile through TypeScript project references against `host/` instead of loading untyped `host/dist-test/*.js`.
export const gateDeclaration = {
  id: "check-tools-host-import-exports",
  domain: "arch",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { GATE_TREE_ROOTS } from "../directories.mjs";
import { parseJavaScript } from "../../tools/lib/javascript-ast.mjs";
import { rootFromArgv } from "../../tools/lib/gate-preamble.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "dist-test", "bin", "obj"]);
const CALLER_EXTS = new Set([".mjs", ".js", ".cjs"]);
const SCOPE_NODE_TYPES = new Set([
  "program",
  "function_declaration",
  "function_expression",
  "arrow_function",
  "method_definition",
  "statement_block",
]);

function walkCallerFiles(root, dirRelative, out) {
  const fullDir = path.join(root, dirRelative);
  if (!existsSync(fullDir)) return;
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const rel = path.posix.join(dirRelative, entry.name);
    if (entry.isDirectory()) walkCallerFiles(root, rel, out);
    else if (CALLER_EXTS.has(path.posix.extname(entry.name))) out.push(rel);
  }
}

function unquote(node) {
  if (!node || (node.type !== "string" && node.type !== "template_string")) return null;
  if (node.type === "template_string" && node.namedChildren.some((c) => c.type === "template_substitution"))
    return null;
  return node.text.slice(1, -1);
}

/** Resolve a Host module specifier (static or relative path) to repo-relative `host/src/...` `.ts` candidates. */
function resolveHostModule(root, callerRel, specifier) {
  const clean = specifier.split("?")[0].split("#")[0];
  if (clean.startsWith(".")) {
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(callerRel), clean));
    return hostSubpathCandidates(root, resolved);
  }
  return hostSubpathCandidates(root, clean);
}

function hostSubpathCandidates(root, repoRel) {
  const match = /^(?:host\/(?:dist-test|src)\/)(.+)$/u.exec(repoRel);
  if (match === null) return null;
  const sub = match[1].replace(/\.(?:[cm]?js|[cm]?ts)$/u, "");
  const candidates = [`host/src/${sub}.ts`, `host/src/${sub}/index.ts`, `host/src/${sub}.mts`, `host/src/${sub}.cts`];
  for (const candidate of candidates) {
    if (existsSync(path.join(root, candidate))) return { exists: true, target: candidate };
  }
  return { exists: false, target: candidates[0] };
}

function collectPatternNames(node, outSet) {
  if (!node) return;
  if (node.type === "identifier" || node.type === "shorthand_property_identifier_pattern") {
    outSet.add(node.text);
    return;
  }
  if (node.type === "pair_pattern") {
    collectPatternNames(node.childForFieldName("value"), outSet);
    return;
  }
  if (node.type === "object_assignment_pattern" || node.type === "assignment_pattern") {
    collectPatternNames(node.childForFieldName("left"), outSet);
    return;
  }
  for (const child of node.namedChildren) collectPatternNames(child, outSet);
}

/** Collect all exported runtime symbol names of a TypeScript module (resolving `export *` cleanly). */
async function collectTsExports(root, targetRel, cache, visiting = new Set()) {
  if (cache.has(targetRel)) return cache.get(targetRel);
  if (visiting.has(targetRel)) return new Set();
  visiting.add(targetRel);

  const exportsSet = new Set();
  const fullPath = path.join(root, targetRel);
  if (!existsSync(fullPath)) return exportsSet;
  const tree = await parseJavaScript(readFileSync(fullPath, "utf8"), targetRel);

  const followSource = (specifierNode) => {
    const raw = unquote(specifierNode);
    if (!raw || !raw.startsWith(".")) return null;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(targetRel), raw)).replace(/\.[cm]?js$/u, "");
    for (const ext of [".ts", "/index.ts", ".mts", ".cts"]) {
      const nextRel = `${base}${ext}`;
      if (existsSync(path.join(root, nextRel))) return nextRel;
    }
    return null;
  };

  for (const stmt of tree.rootNode.namedChildren) {
    if (stmt.type !== "export_statement") continue;
    if (stmt.children.some((c) => c.text === "default")) exportsSet.add("default");

    const sourceNode = stmt.childForFieldName("source");
    const exportClause = stmt.namedChildren.find((c) => c.type === "export_clause");
    const nsExport = stmt.namedChildren.find((c) => c.type === "namespace_export");

    if (nsExport) {
      const alias = nsExport.namedChildren.find((c) => c.type === "identifier");
      if (alias) exportsSet.add(alias.text);
      continue;
    }
    if (exportClause) {
      for (const spec of exportClause.namedChildren) {
        if (spec.type !== "export_specifier") continue;
        if (/^type\s/u.test(spec.text.trim())) continue;
        const alias = spec.childForFieldName("alias");
        const name = spec.childForFieldName("name");
        const exported = (alias ?? name)?.text;
        if (exported) exportsSet.add(exported);
      }
      continue;
    }
    if (sourceNode && stmt.children.some((c) => c.text === "*")) {
      const nextRel = followSource(sourceNode);
      if (nextRel) {
        for (const sym of await collectTsExports(root, nextRel, cache, visiting)) {
          if (sym !== "default") exportsSet.add(sym);
        }
      }
      continue;
    }
    for (const child of stmt.namedChildren) {
      if (child.type === "type_alias_declaration" || child.type === "interface_declaration") continue;
      if (
        child.type === "function_declaration" ||
        child.type === "generator_function_declaration" ||
        child.type === "class_declaration" ||
        child.type === "enum_declaration"
      ) {
        const name = child.childForFieldName("name")?.text;
        if (name) exportsSet.add(name);
      } else if (child.type === "lexical_declaration" || child.type === "variable_declaration") {
        for (const decl of child.namedChildren) {
          if (decl.type === "variable_declarator") collectPatternNames(decl.childForFieldName("name"), exportsSet);
        }
      }
    }
  }
  cache.set(targetRel, exportsSet);
  return exportsSet;
}

function collectPatternBindings(patternNode) {
  const symbols = [];
  if (!patternNode) return symbols;
  if (patternNode.type === "object_pattern") {
    for (const prop of patternNode.namedChildren) {
      if (prop.type === "shorthand_property_identifier_pattern") {
        symbols.push({ exported: prop.text, local: prop.text });
      } else if (prop.type === "pair_pattern") {
        const key = prop.childForFieldName("key")?.text;
        const val = prop.childForFieldName("value");
        const local = val?.type === "identifier" ? val.text : null;
        if (key) symbols.push({ exported: key, local });
      }
    }
  } else if (patternNode.type === "identifier") {
    symbols.push({ namespaceVar: patternNode.text });
  }
  return symbols;
}

function extractHostDistTestFromExpr(exprNode, rootVars, loaderFns) {
  if (!exprNode) return null;
  if (exprNode.type === "await_expression")
    return extractHostDistTestFromExpr(exprNode.namedChildren[0], rootVars, loaderFns);
  if (exprNode.type !== "call_expression") return null;
  const fnText = exprNode.childForFieldName("function")?.text ?? "";
  const args = exprNode.childForFieldName("arguments")?.namedChildren ?? [];
  if (loaderFns.has(fnText) && args.length === 1) {
    const lit = unquote(args[0]);
    return lit ? `host/dist-test/${lit.replace(/^\/+/u, "")}` : null;
  }
  if (fnText !== "import" || args.length === 0) return null;
  return extractHostPathFromArg(args[0], rootVars);
}

function extractHostPathFromArg(node, rootVars) {
  if (!node) return null;
  const direct = unquote(node);
  if (direct && /(?:^|\/)host\/(?:dist-test|src)\//u.test(direct)) return direct;
  if (node.type === "member_expression" && node.childForFieldName("property")?.text === "href") {
    return extractHostPathFromArg(node.childForFieldName("object"), rootVars);
  }
  if (node.type === "new_expression") {
    const ctor = node.childForFieldName("constructor")?.text;
    const args = node.childForFieldName("arguments")?.namedChildren ?? [];
    if (ctor === "URL" && args[0]) {
      const lit = unquote(args[0]);
      if (lit && /host\/(?:dist-test|src)\//u.test(lit)) return lit;
    }
  }
  if (node.type === "call_expression") {
    const fn = node.childForFieldName("function")?.text ?? "";
    const args = node.childForFieldName("arguments")?.namedChildren ?? [];
    if ((fn === "pathToFileURL" || fn === "fileUrlOf") && args[0]) return extractHostPathFromArg(args[0], rootVars);
    if (fn === "join" || fn === "resolve") {
      const literalParts = args.map(unquote);
      // Either an explicit `rootVars` identifier (pointing at `host/dist-test`) followed by pure literal segments,
      // or literal segments starting right at `"dist-test"` / `"src"` (ignoring any base path variable before it).
      const firstIsRootVar = args[0]?.type === "identifier" && rootVars.has(args[0].text);
      if (firstIsRootVar && literalParts.slice(1).every((p) => p !== null)) {
        return `host/dist-test/${literalParts.slice(1).join("/")}`;
      }
      const distIdx = literalParts.findIndex((p) => p === "dist-test" || p === "src");
      if (distIdx >= 1 && literalParts.slice(distIdx).every((p) => p !== null)) {
        return `host/${literalParts.slice(distIdx).join("/")}`;
      }
    }
  }
  return null;
}

function findVarNames(treeRoot) {
  const rootVars = new Set();
  const loaderFns = new Set();
  const decls = [];

  const walk = (node) => {
    if (node.type === "variable_declarator") {
      const id = node.childForFieldName("name")?.text;
      const val = node.childForFieldName("value");
      if (id && val) decls.push({ id, val });
      if (id && val && /["']dist-test["']/u.test(val.text) && !/\bimport\s*\(/u.test(val.text)) rootVars.add(id);
    }
    for (const c of node.namedChildren) walk(c);
  };
  walk(treeRoot);
  for (const { id, val } of decls) {
    if (val.type !== "arrow_function" || !/\bimport\s*\(/u.test(val.text)) continue;
    if (
      /["']dist-test["']/u.test(val.text) ||
      [...rootVars].some((v) => new RegExp(`\\b${v}\\b`, "u").test(val.text))
    ) {
      loaderFns.add(id);
    }
  }
  return { rootVars, loaderFns };
}

function enclosingScope(node) {
  for (let cur = node?.parent; cur; cur = cur.parent) {
    if (SCOPE_NODE_TYPES.has(cur.type)) return cur;
  }
  return null;
}

function declaredInNode(node, outSet) {
  if (!node) return;
  if (node.type === "formal_parameters") {
    collectPatternNames(node, outSet);
    return;
  }
  if (node.type === "variable_declarator") collectPatternNames(node.childForFieldName("name"), outSet);
  else if (node.type === "function_declaration" || node.type === "class_declaration") {
    const id = node.childForFieldName("name")?.text;
    if (id) outSet.add(id);
  }
}

function collectScopeBindings(scopeNode, excludeId) {
  const names = new Set();
  const params = scopeNode.childForFieldName("parameters");
  if (params) collectPatternNames(params, names);
  const walk = (node) => {
    if (node !== scopeNode && SCOPE_NODE_TYPES.has(node.type)) return;
    if (node !== scopeNode) declaredInNode(node, names);
    for (const c of node.namedChildren) walk(c);
  };
  walk(scopeNode);
  if (excludeId) names.delete(excludeId);
  return names;
}

function resolveNamespaceInScope(memberNode, scopeStack) {
  const obj = memberNode.childForFieldName("object");
  if (!obj || obj.type !== "identifier") return null;
  const name = obj.text;
  for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
    const frame = scopeStack[i];
    if (frame.namespaces.has(name)) return frame.namespaces.get(name);
    if (frame.locals.has(name)) return null;
  }
  return null;
}

/** Collect all `{ specifier, line, symbols }` checks from one JS caller file. */
async function inspectCallerFile(root, callerRel) {
  const source = readFileSync(path.join(root, callerRel), "utf8");
  if (!source.includes("host") && !source.includes("dist-test")) return [];
  const tree = await parseJavaScript(source, callerRel);
  const { rootVars, loaderFns } = findVarNames(tree.rootNode);
  const refs = [];
  const pushRef = (specifier, line, symbols) => refs.push({ specifier, line, symbols });

  const rootNamespaces = new Map();
  for (const node of tree.rootNode.namedChildren) {
    if (node.type !== "import_statement") continue;
    const spec = unquote(node.childForFieldName("source"));
    if (!spec || !/(?:^|\/)host\/(?:dist-test|src)\//u.test(spec)) continue;
    const line = node.startPosition.row + 1;
    const clause = node.namedChildren.find((c) => c.type === "import_clause");
    const symbols = [];
    if (clause) {
      for (const ch of clause.namedChildren) {
        if (ch.type === "identifier") symbols.push("default");
        else if (ch.type === "named_imports") {
          for (const sp of ch.namedChildren) {
            if (sp.type === "import_specifier") {
              const impName = sp.childForFieldName("name")?.text;
              if (impName) symbols.push(impName);
            }
          }
        } else if (ch.type === "namespace_import") {
          const local = ch.namedChildren.find((x) => x.type === "identifier")?.text;
          if (local) rootNamespaces.set(local, { specifier: spec, line });
        }
      }
    }
    pushRef(spec, line, symbols);
  }

  const recordImportBinding = (spec, line, patternNode, currentNamespaces) => {
    const bindings = collectPatternBindings(patternNode);
    pushRef(
      spec,
      line,
      bindings.filter((b) => b.exported).map((b) => b.exported),
    );
    for (const b of bindings)
      if (b.namespaceVar && currentNamespaces) currentNamespaces.set(b.namespaceVar, { specifier: spec, line });
  };

  const scopeStack = [];
  const walk = (node) => {
    const isScope = SCOPE_NODE_TYPES.has(node.type);
    if (isScope) {
      scopeStack.push({
        node,
        locals: collectScopeBindings(node),
        namespaces: node === tree.rootNode ? rootNamespaces : new Map(),
      });
    }
    const currentNamespaces = scopeStack.at(-1)?.namespaces;

    if (node.type === "variable_declarator") {
      const nameNode = node.childForFieldName("name");
      const valNode = node.childForFieldName("value");
      const inner = valNode?.type === "await_expression" ? valNode.namedChildren[0] : valNode;
      if (
        nameNode?.type === "array_pattern" &&
        inner?.type === "call_expression" &&
        inner.childForFieldName("function")?.text === "Promise.all"
      ) {
        const arrayArg = inner.childForFieldName("arguments")?.namedChildren?.[0];
        if (arrayArg?.type === "array") {
          const pats = nameNode.namedChildren;
          const exprs = arrayArg.namedChildren;
          for (let i = 0; i < pats.length && i < exprs.length; i += 1) {
            const spec = extractHostDistTestFromExpr(exprs[i], rootVars, loaderFns);
            if (spec) recordImportBinding(spec, exprs[i].startPosition.row + 1, pats[i], currentNamespaces);
          }
        }
      } else if (valNode) {
        const spec = extractHostDistTestFromExpr(valNode, rootVars, loaderFns);
        if (spec) recordImportBinding(spec, valNode.startPosition.row + 1, nameNode, currentNamespaces);
      }
    }

    if (node.type === "call_expression") {
      const spec = extractHostDistTestFromExpr(node, rootVars, loaderFns);
      if (spec && node.parent?.type !== "variable_declarator" && node.parent?.type !== "await_expression") {
        pushRef(spec, node.startPosition.row + 1, []);
      }
    }

    if (node.type === "member_expression" && enclosingScope(node) !== null) {
      const prop = node.childForFieldName("property")?.text;
      const info = resolveNamespaceInScope(node, scopeStack);
      if (info && prop) pushRef(info.specifier, node.startPosition.row + 1, [prop]);
    }

    for (const c of node.namedChildren) walk(c);
    if (isScope) scopeStack.pop();
  };
  walk(tree.rootNode);
  return refs;
}

/** Main gate entry point over `root`. */
export async function checkToolsHostImportExports({ root = DEFAULT_ROOT } = {}) {
  const callerFiles = [];
  for (const treeRoot of GATE_TREE_ROOTS) walkCallerFiles(root, treeRoot, callerFiles);
  callerFiles.sort();

  const findings = [];
  const exportCache = new Map();
  const hostModules = new Set();
  let examinedBindings = 0;
  let filesWithHostRefs = 0;

  for (const callerRel of callerFiles) {
    const refs = await inspectCallerFile(root, callerRel);
    if (refs.length === 0) continue;
    filesWithHostRefs += 1;
    for (const ref of refs) {
      const resolved = resolveHostModule(root, callerRel, ref.specifier);
      if (!resolved) continue;
      hostModules.add(resolved.target);
      if (!resolved.exists) {
        examinedBindings += Math.max(1, ref.symbols.length);
        findings.push({
          code: "host_module_missing",
          file: callerRel,
          line: ref.line,
          target: resolved.target,
          detail: `${callerRel}:${ref.line} references ${resolved.target} (via ${ref.specifier}) which does not exist`,
        });
        continue;
      }
      const exportsSet = await collectTsExports(root, resolved.target, exportCache);
      if (ref.symbols.length === 0) examinedBindings += 1;
      for (const symbol of ref.symbols) {
        examinedBindings += 1;
        if (!exportsSet.has(symbol)) {
          findings.push({
            code: "host_export_missing",
            file: callerRel,
            line: ref.line,
            symbol,
            target: resolved.target,
            detail: `${callerRel}:${ref.line} imports/reads missing export \`${symbol}\` from ${resolved.target}`,
          });
        }
      }
    }
  }

  if (callerFiles.length === 0 || examinedBindings === 0) {
    return {
      gate: gateDeclaration.id,
      status: "blocked",
      population: examinedBindings,
      examined: callerFiles.length,
      filesWithHostRefs,
      bindings: examinedBindings,
      hostModules: hostModules.size,
      checks: [
        { id: "host_module_exists", status: "blocked" },
        { id: "host_export_exists", status: "blocked" },
      ],
      findings: [{ code: "tools_host_imports_population_empty", detail: "no Host imports were examined" }],
    };
  }

  const missingModule = findings.filter((f) => f.code === "host_module_missing").length;
  const missingExport = findings.filter((f) => f.code === "host_export_missing").length;
  return {
    gate: gateDeclaration.id,
    status: findings.length === 0 ? "passed" : "failed",
    population: examinedBindings,
    examined: callerFiles.length,
    filesWithHostRefs,
    bindings: examinedBindings,
    hostModules: hostModules.size,
    checks: [
      { id: "host_module_exists", status: missingModule === 0 ? "passed" : "failed" },
      { id: "host_export_exists", status: missingExport === 0 ? "passed" : "failed" },
    ],
    findings,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = rootFromArgv(process.argv.slice(2), DEFAULT_ROOT);
  const report = await checkToolsHostImportExports({ root });
  process.stdout.write(
    `tools_host_imports examined ${report.examined} files (${report.filesWithHostRefs} referencing host) · ${report.bindings} bindings · ${report.hostModules} host modules · findings ${report.findings.length}\n`,
  );
  for (const f of report.findings) process.stderr.write(`  [${f.code}] ${f.detail}\n`);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  process.exitCode = report.status === "passed" ? 0 : report.status === "blocked" ? 2 : 1;
}

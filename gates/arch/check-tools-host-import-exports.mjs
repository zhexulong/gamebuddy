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
 *   - THE POPULATION IS THE GATE. Measured 2026-11-24: nine tools moved their static Host imports to probe loaders (an
 *     `existsSync` probe plus a load at the point of use) and this gate's reading fell from `157` bindings over `28` files
 *     to `143` over `20`, with findings `0`. Fourteen symbol checks stopped being made and the gate went on passing,
 *     because `loaderFns` recognised only an arrow function calling `import()` with a literal `dist-test` argument.
 *     `tools/lib/task-purpose.mjs` and `tools/run-live-chat-card-e2e.mjs` had been outside it for the same reason. So a
 *     load the derivation cannot name is now a FINDING (`host_load_unread`), and the checked population has a recorded
 *     floor it may not fall below (`host_binding_population_shrank`).
 *
 * red-proof: inject  delete or move a Host export named by a `tools/` `.mjs` caller, point an import at a missing
 *   `host/dist-test` module, load a Host module through a probe loader that names a member the Host does not export, hand a
 *   Host artifact to a call this gate does not read as a load, or drop the checked population below its floor ->
 *   `host_export_missing` / `host_module_missing` / `host_load_unread` / `host_binding_population_shrank` naming file,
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

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
  const match = /^(?:host\/(?:dist-test|src)\/(.+))$/u.exec(repoRel);
  if (match === null) return null;
  const sub = match[1].replace(/\.(?:[cm]?js|[cm]?ts)$/u, "");
  const candidates = [`host/src/${sub}.ts`, `host/src/${sub}/index.ts`, `host/src/${sub}.mts`, `host/src/${sub}.cts`];
  for (const candidate of candidates) {
    if (existsSync(path.join(root, candidate))) return { exists: true, target: candidate };
  }
  // A GAME'S MODULES LIVE UNDER `host/src/games/<gameId>/`. The loader that resolves these names searches the emitted tree,
  // so a name it answers - `stardew-attachment.js` - is answered here too. The game directory is derived from the tree, not
  // named: a second game's modules resolve the same way.
  const nested = findNestedHostSource(root, sub);
  if (nested !== null) return { exists: true, target: nested };
  return { exists: false, target: candidates[0] };
}

/** One file named `<sub>.ts` anywhere under `host/src/games/`, or `null` when there is none or more than one. */
function findNestedHostSource(root, sub) {
  const gamesRoot = path.join(root, "host", "src", "games");
  if (!existsSync(gamesRoot)) return null;
  const wanted = `${sub}.ts`;
  const matches = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.name === wanted) matches.push(path.relative(root, full).split(path.sep).join("/"));
    }
  };
  walk(gamesRoot);
  return matches.length === 1 ? matches[0] : null;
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

const LOAD_FUNCTIONS = new Set(["import", "require"]);

/** A `host/dist-test/<module>.<ext>` path written down in code, as opposed to a bare `dist-test` root directory. */
const HOST_MODULE_LITERAL = /(?:^|\/)host\/(?:dist-test|src)\/[^"'\s]*\.[cm]?[jt]s(?:[?#][^"'\s]*)?$/u;

/**
 * The Host module one load expression names, or `null` when this derivation cannot name it.
 *
 * <p>
 * A loader is recognised by SHAPE and never by name: a function whose body loads a value derived from one of its own
 * parameters. Measured on this tree, that shape has four spellings - `(module) => import(...)`, and
 * `function hostArtifact(url, fact) { ... import(url.href) }`, `function hostArtifact(relative, fact) { ...
 * requireFromHere(relative) }` (through `fileURLToPath`/`existsSync` aliases), and a bare `requireFromHere(ARTIFACT)`
 * call at the use site with no wrapper at all. All four are one property: what is loaded comes from an argument the
 * caller supplies.
 * </p>
 */
function extractHostDistTestFromExpr(exprNode, ctx) {
  if (!exprNode) return null;
  if (exprNode.type === "await_expression") return extractHostDistTestFromExpr(exprNode.namedChildren[0], ctx);
  if (exprNode.type !== "call_expression") return null;
  const fnText = exprNode.childForFieldName("function")?.text ?? "";
  const args = exprNode.childForFieldName("arguments")?.namedChildren ?? [];
  const loader = ctx.loaders.get(fnText);
  if (loader) {
    const arg = args[loader.paramIndex];
    const resolved = extractHostPathFromArg(arg, ctx);
    if (resolved) return resolved;
    // The caller supplies a module NAME and the loader body joins it onto a `dist-test` root it names itself.
    const bare = unquote(arg);
    if (bare && loader.distTestRooted) return `host/dist-test/${bare.replace(/^\/+/u, "")}`;
    return null;
  }
  if (!LOAD_FUNCTIONS.has(fnText) && !ctx.requireAliases.has(fnText)) return null;
  if (args.length === 0) return null;
  return extractHostPathFromArg(args[0], ctx);
}

/** The Host path a path expression names - a module file or the `dist-test` directory itself - or `null`. */
function extractHostPathFromArg(node, ctx) {
  if (!node) return null;
  if (node.type === "identifier") return ctx.pathVars.get(node.text) ?? null;
  const direct = unquote(node);
  if (direct && /(?:^|\/)host\/(?:dist-test|src)\//u.test(direct)) return direct;
  // `\`file://${ARTIFACT.replace(...)}\`` and `\`../${ARTIFACT}\``: one interpolation naming a Host artifact, wrapped in a
  // prefix that adds no path segment of its own.
  if (node.type === "template_string") {
    const substitutions = node.namedChildren.filter((c) => c.type === "template_substitution");
    if (substitutions.length !== 1) return null;
    const wrapper = node.namedChildren
      .filter((c) => c.type !== "template_substitution")
      .map((c) => c.text)
      .join("");
    if (/host\//u.test(wrapper)) return null;
    for (const candidate of descendantsNodeAndSelf(substitutions[0].namedChildren[0])) {
      if (candidate.type === "identifier" && ctx.artifactVars.has(candidate.text))
        return ctx.artifactVars.get(candidate.text);
    }
    return null;
  }
  if (node.type === "member_expression" && node.childForFieldName("property")?.text === "href") {
    return extractHostPathFromArg(node.childForFieldName("object"), ctx);
  }
  if (node.type === "new_expression") {
    const ctor = node.childForFieldName("constructor")?.text;
    const args = node.childForFieldName("arguments")?.namedChildren ?? [];
    if (ctor === "URL" && args[0]) return extractHostPathFromArg(args[0], ctx);
  }
  if (node.type === "call_expression") {
    // The callee's own NAME, so `join(...)`, `path.join(...)` and `nodePath.resolve(...)` are the same seam.
    const fn = (node.childForFieldName("function")?.text ?? "").split(".").at(-1);
    const args = node.childForFieldName("arguments")?.namedChildren ?? [];
    // The URL <-> path pair, `pathToFileURL`/`fileUrlOf` in the tools and `fileURLToPath` where the artifact is a `URL` const.
    if ((fn === "pathToFileURL" || fn === "fileUrlOf" || fn === "fileURLToPath") && args[0])
      return extractHostPathFromArg(args[0], ctx);
    if (fn === "join" || fn === "resolve") {
      const literalParts = args.map(unquote);
      // Either an explicit `rootVars` identifier (pointing at `host/dist-test`) followed by pure literal segments,
      // or literal segments starting right at `"dist-test"` / `"src"` (ignoring any base path variable before it).
      const firstIsRootVar = args[0]?.type === "identifier" && ctx.rootVars.has(args[0].text);
      if (firstIsRootVar && literalParts.slice(1).every((p) => p !== null)) {
        return `host/dist-test/${literalParts.slice(1).join("/")}`;
      }
      const distIdx = literalParts.findIndex((p) => p === "dist-test" || p === "src");
      if (distIdx >= 1 && literalParts.slice(distIdx).every((p) => p !== null)) {
        return `host/${literalParts.slice(distIdx).join("/")}`;
      }
      // A base path the gate cannot read (`root`, `import.meta`-relative) followed by the artifact constant itself.
      const artifactIdx = args.findIndex((arg) => arg.type === "identifier" && ctx.artifactVars.has(arg.text));
      if (artifactIdx >= 0 && literalParts.slice(artifactIdx + 1).every((p) => p !== null)) {
        return [ctx.artifactVars.get(args[artifactIdx].text), ...literalParts.slice(artifactIdx + 1)]
          .filter((part) => part !== "")
          .join("/");
      }
    }
  }
  return null;
}

/** Every named node under `node`, depth first - the body walkers below are claims about a whole function, not its first statement. */
function* descendants(node) {
  for (const child of node.namedChildren) {
    yield child;
    yield* descendants(child);
  }
}

/** A node's span, because tree-sitter hands out a fresh wrapper per access and node identity does not survive the walk. */
const nodeKey = (node) => `${node.startIndex}:${node.endIndex}`;

/** The parameter index a value is derived from, or `null` when it is derived from nothing the caller supplied. */
function taintedParamIndex(node, taint) {
  for (const candidate of descendantsNodeAndSelf(node)) {
    if (candidate.type === "identifier" && taint.has(candidate.text)) return taint.get(candidate.text);
  }
  return null;
}

function* descendantsNodeAndSelf(node) {
  if (!node) return;
  yield node;
  yield* descendants(node);
}

/** Whether a loader's own body names `dist-test` (its literal or a variable pointing at it) rather than learning it from the caller. */
function namesDistTest(text, ctx) {
  if (/dist-test/u.test(text)) return true;
  for (const name of [...ctx.rootVars, ...ctx.artifactVars.keys()]) {
    if (new RegExp(`\\b${name}\\b`, "u").test(text)) return true;
  }
  return false;
}

/**
 * The loader a function declares: which of its parameters it loads, and whether that load is rooted at `dist-test` in its own
 * body. `null` when the function loads nothing its caller supplied.
 *
 * <p>
 * Derivation, not a name list: the parameter is tainted, and every `const x = <tainted expression>` inside the body carries
 * the taint - which is how `const artifact = fileURLToPath(url)` and `const modulePath = resolve(testOutputRoot, module)`
 * stay the same fact as the parameter they came from. A load call (`import`, `require`, or a `createRequire` alias) whose
 * argument is tainted is the load, and its argument's taint names the parameter the caller must supply.
 * </p>
 */
function loaderOf(fnNode, ctx) {
  const paramsNode = fnNode.childForFieldName("parameters");
  const body = fnNode.childForFieldName("body");
  if (!paramsNode || !body) return null;
  const taint = new Map();
  paramsNode.namedChildren.forEach((param, index) => {
    if (param.type === "identifier") taint.set(param.text, index);
  });
  if (taint.size === 0) return null;

  const declarators = [];
  const calls = [];
  for (const node of descendantsNodeAndSelf(body)) {
    if (node.type === "variable_declarator") declarators.push(node);
    else if (node.type === "call_expression") calls.push(node);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const node of declarators) {
      const index = taintedParamIndex(node.childForFieldName("value"), taint);
      if (index === null) continue;
      const names = new Set();
      collectPatternNames(node.childForFieldName("name"), names);
      for (const name of names) {
        if (taint.has(name)) continue;
        taint.set(name, index);
        changed = true;
      }
    }
  }

  for (const node of calls) {
    const fnText = node.childForFieldName("function")?.text ?? "";
    if (!LOAD_FUNCTIONS.has(fnText) && !ctx.requireAliases.has(fnText)) continue;
    const arg = node.childForFieldName("arguments")?.namedChildren?.[0];
    const index = taintedParamIndex(arg, taint);
    if (index === null) continue;
    return { paramIndex: index, distTestRooted: namesDistTest(fnNode.text, ctx) };
  }
  return null;
}

/**
 * What this file can tell us about how it loads compiled Host modules: the `dist-test` root variables, the constants that name
 * one Host path each, the `createRequire` aliases, and every loader function it declares.
 */
function deriveLoadContext(treeRoot) {
  const ctx = {
    rootVars: new Set(),
    pathVars: new Map(),
    artifactVars: new Map(),
    requireAliases: new Set(),
    loaders: new Map(),
  };
  const declarators = [];
  for (const node of descendants(treeRoot)) {
    if (node.type !== "variable_declarator") continue;
    const id = node.childForFieldName("name");
    const val = node.childForFieldName("value");
    if (id?.type === "identifier" && val) declarators.push({ id: id.text, val });
  }
  for (const { id, val } of declarators) {
    if (/["']dist-test["']/u.test(val.text) && !/\bimport\s*\(/u.test(val.text)) ctx.rootVars.add(id);
    if (val.type === "call_expression" && val.childForFieldName("function")?.text === "createRequire")
      ctx.requireAliases.add(id);
  }
  for (const { id, val } of declarators) {
    const specifier = extractHostPathFromArg(val, ctx);
    if (!specifier) continue;
    ctx.pathVars.set(id, specifier);
    // A constant naming one COMPILED Host module is a loadable artifact; a constant naming the `dist-test` directory itself is
    // where artifacts live, and the module inside it is chosen by whoever appends to it.
    if (HOST_MODULE_LITERAL.test(specifier)) ctx.artifactVars.set(id, specifier);
  }

  const candidates = [];
  for (const node of descendants(treeRoot)) {
    if (node.type === "function_declaration") {
      const name = node.childForFieldName("name")?.text;
      if (name) candidates.push([name, node]);
    } else if (node.type === "variable_declarator") {
      const id = node.childForFieldName("name");
      const val = node.childForFieldName("value");
      if (id?.type === "identifier" && (val?.type === "arrow_function" || val?.type === "function_expression"))
        candidates.push([id.text, val]);
    }
  }
  const loaderBodies = new Set();
  for (const [name, fnNode] of candidates) {
    const loader = loaderOf(fnNode, ctx);
    if (!loader) continue;
    ctx.loaders.set(name, loader);
    loaderBodies.add(nodeKey(fnNode));
  }
  return { ctx, unreadReferences: collectUnreadReferences(treeRoot, ctx, loaderBodies) };
}

/**
 * Every call in the file that consumes a compiled Host artifact without this derivation being able to name the module.
 *
 * This is the population's own gate, and it is the shape that emptied it: two properties, both derived from the code and
 * neither a file list.
 *
 *   - a load call (`import`, `require`, a `createRequire` alias, or a loader declared here) whose argument is built from a
 *     Host artifact but resolves to no module;
 *   - named members destructured from a call that is handed a Host artifact directly, where that call is not a load this
 *     derivation reads. A file that reads a compiled artifact as TEXT, or only probes it with `existsSync`, is not loading
 *     it and is not claimed to be.
 */
function collectUnreadReferences(treeRoot, ctx, loaderBodies = new Set()) {
  const mentionable = new Set([...ctx.rootVars, ...ctx.artifactVars.keys()]);
  const mentionsArtifact = (node) =>
    !!node &&
    [...descendantsNodeAndSelf(node)].some(
      (candidate) =>
        (candidate.type === "identifier" && mentionable.has(candidate.text)) || /dist-test/u.test(candidate.text),
    );
  const insideLoaderBody = (node) => {
    for (let cur = node.parent; cur; cur = cur.parent) if (loaderBodies.has(nodeKey(cur))) return true;
    return false;
  };
  const unread = [];

  for (const node of descendants(treeRoot)) {
    if (node.type !== "call_expression") continue;
    // A loader's own body is read at its call sites, where the caller supplies the module - not here, where the argument is
    // only ever one of its parameters.
    if (insideLoaderBody(node)) continue;
    const fnText = node.childForFieldName("function")?.text ?? "";
    const loader = ctx.loaders.get(fnText);
    if (!loader && !LOAD_FUNCTIONS.has(fnText) && !ctx.requireAliases.has(fnText)) continue;
    const args = node.childForFieldName("arguments")?.namedChildren ?? [];
    const arg = loader ? args[loader.paramIndex] : args[0];
    // An argument that resolves to a Host directory or module hands the callee a Host path: which module inside it is the
    // callee's own reading, and the callee's own body is checked above. Only an argument that names NO Host path while
    // still being built out of Host parts is a load this derivation failed to read.
    if (!arg || extractHostPathFromArg(arg, ctx) !== null) continue;
    if (!mentionsArtifact(arg) || extractHostDistTestFromExpr(node, ctx)) continue;
    unread.push({
      line: node.startPosition.row + 1,
      detail: `loads ${arg.text.replace(/\s+/gu, " ")} with a shape this derivation does not read, so the module it names was never checked`,
    });
  }

  for (const node of descendants(treeRoot)) {
    if (node.type !== "variable_declarator") continue;
    const nameNode = node.childForFieldName("name");
    if (nameNode?.type !== "object_pattern" && nameNode?.type !== "array_pattern") continue;
    const value = node.childForFieldName("value");
    const inner = value?.type === "await_expression" ? value.namedChildren[0] : value;
    if (inner?.type !== "call_expression") continue;
    const callee = inner.childForFieldName("function")?.text ?? "";
    // `Promise.all([...])` is read element by element, so its own shape is not a load and its elements are checked above.
    if (callee === "Promise.all" || extractHostDistTestFromExpr(inner, ctx)) continue;
    const args = inner.childForFieldName("arguments")?.namedChildren ?? [];
    if (!args.some((arg) => /(?:^|\/)host\/dist-test\//u.test(extractHostPathFromArg(arg, ctx) ?? ""))) continue;
    unread.push({
      line: node.startPosition.row + 1,
      detail: `reads named members from \`${callee}(...)\`, which is handed a Host artifact, but this derivation does not read that call as a load`,
    });
  }
  return unread;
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

/**
 * Collect the `{ specifier, line, symbols }` checks a JS caller file makes, and the Host loads it makes in a shape this
 * derivation could not read.
 *
 * The second half is the population's own gate: a load of a compiled Host artifact that the derivation could not name is
 * how this gate's population emptied for nine tools, so it is reported rather than passed over.
 */
async function inspectCallerFile(root, callerRel) {
  const source = readFileSync(path.join(root, callerRel), "utf8");
  if (!source.includes("host") && !source.includes("dist-test")) return { refs: [], unreadReferences: [] };
  const tree = await parseJavaScript(source, callerRel);
  const { ctx, unreadReferences } = deriveLoadContext(tree.rootNode);
  // AN IMPORTED LOADER IS STILL A LOADER. `deriveLoadContext` reads the loaders a file DECLARES, and
  // `tools/lib/host-test-module.mjs` is the one seam every runner is meant to go through: its body resolves the emitted root
  // and calls `import`, so a caller that imports it loads Host modules. Resolve each relative import ONE level deep, derive
  // that file's loader, and register it under the local name - otherwise the bindings a caller makes through the seam are
  // invisible here, and the population floor reports them as checks that stopped happening.
  for (const node of tree.rootNode.namedChildren) {
    if (node.type !== "import_statement") continue;
    const spec = unquote(node.childForFieldName("source"));
    if (!spec || !spec.startsWith(".")) continue;
    const clause = node.namedChildren.find((child) => child.type === "import_clause");
    const named = clause?.namedChildren.find((child) => child.type === "named_imports");
    if (!named) continue;
    const targetRel = path.posix.normalize(path.posix.join(path.posix.dirname(callerRel), spec));
    let imported;
    try {
      imported = readFileSync(path.join(root, targetRel), "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    const importedTree = await parseJavaScript(imported, targetRel);
    const importedLoaders = deriveLoadContext(importedTree.rootNode).ctx.loaders;
    if (importedLoaders.size === 0) continue;
    for (const specifierNode of named.namedChildren) {
      if (specifierNode.type !== "import_specifier") continue;
      const importedName = specifierNode.childForFieldName("name")?.text;
      const localName = specifierNode.childForFieldName("alias")?.text ?? importedName;
      if (!importedName || !localName) continue;
      const loader = importedLoaders.get(importedName);
      if (loader) ctx.loaders.set(localName, loader);
    }
  }
  const refs = [];
  const seen = new Set();
  const pushRef = (specifier, line, symbols) => {
    // One load is one check: a `Promise.all` element is reached both through the destructuring that pairs it with its
    // pattern and through the call itself, and counting it twice would inflate the population this gate reports.
    const key = `${specifier}\u0000${line}\u0000${symbols.join(",")}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ specifier, line, symbols });
  };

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
            const spec = extractHostDistTestFromExpr(exprs[i], ctx);
            if (spec) recordImportBinding(spec, exprs[i].startPosition.row + 1, pats[i], currentNamespaces);
          }
        }
      } else if (valNode) {
        const spec = extractHostDistTestFromExpr(valNode, ctx);
        if (spec) recordImportBinding(spec, valNode.startPosition.row + 1, nameNode, currentNamespaces);
      }
    }

    if (node.type === "call_expression") {
      const spec = extractHostDistTestFromExpr(node, ctx);
      const owner = node.parent?.type === "await_expression" ? node.parent.parent : node.parent;
      if (spec && owner?.type !== "variable_declarator") {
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
  return { refs, unreadReferences };
}

/**
 * The highest Host-binding population this tree has ever been measured at - a high-water mark, recorded in
 * `tools/baselines/tools-host-import-exports-population.json` and raised with `--update`.
 *
 * The reading alone was not enough: it printed `143 bindings` for a year of nine tools loading their Host modules through
 * probe loaders, and the number was noticed rather than enforced. A constant floor was the first answer and it was the wrong
 * one - it names 157 while the tree measures 243, so the eighty-six checks the probe-loader derivation recovered could have
 * disappeared again without a word. The mark is what this gate has actually seen, so a shrink of ANY size fails, and a
 * legitimate shape change is recorded by raising the mark rather than by editing a number in the gate.
 */
const POPULATION_RECORD = "tools/baselines/tools-host-import-exports-population.json";
const POPULATION_SCHEMA = "gamebuddy-tools-host-import-exports-population/v1";

function readPopulationRecord(root) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path.join(root, POPULATION_RECORD), "utf8"));
  } catch {
    return { bindings: 0, problem: "host_binding_population_record_unreadable" };
  }
  if (parsed?.schema !== POPULATION_SCHEMA)
    return { bindings: 0, problem: "host_binding_population_record_schema_mismatch" };
  if (!Number.isInteger(parsed?.bindings) || parsed.bindings < 0)
    return { bindings: 0, problem: "host_binding_population_record_malformed" };
  return { bindings: parsed.bindings, problem: null };
}

/**
 * Main gate entry point over `root`.
 *
 * `populationFloor` is a reading of THIS tree's population, so it defaults on only for the repository root; a fixture tree
 * states its own floor when it wants one checked.
 */
export async function checkToolsHostImportExports({ root = DEFAULT_ROOT, populationFloor } = {}) {
  const atRepositoryRoot = path.resolve(root) === DEFAULT_ROOT;
  const record = atRepositoryRoot ? readPopulationRecord(root) : { bindings: 0, problem: null };
  const floor = populationFloor ?? record.bindings;
  const callerFiles = [];
  for (const treeRoot of GATE_TREE_ROOTS) walkCallerFiles(root, treeRoot, callerFiles);
  callerFiles.sort();

  const findings = [];
  const exportCache = new Map();
  const hostModules = new Set();
  let examinedBindings = 0;
  let filesWithHostRefs = 0;
  const perFile = [];

  for (const callerRel of callerFiles) {
    const { refs, unreadReferences } = await inspectCallerFile(root, callerRel);
    if (refs.length === 0 && unreadReferences.length === 0) continue;
    filesWithHostRefs += 1;
    const refTargets = new Set();
    let fileBindings = 0;
    for (const ref of refs) {
      const resolved = resolveHostModule(root, callerRel, ref.specifier);
      if (!resolved) continue;
      refTargets.add(resolved.target);
      hostModules.add(resolved.target);
      if (!resolved.exists) {
        fileBindings += Math.max(1, ref.symbols.length);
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
      if (ref.symbols.length === 0) {
        fileBindings += 1;
        examinedBindings += 1;
      }
      for (const symbol of ref.symbols) {
        fileBindings += 1;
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
    perFile.push({ file: callerRel, bindings: fileBindings });
    for (const unread of unreadReferences) {
      findings.push({
        code: "host_load_unread",
        file: callerRel,
        line: unread.line,
        detail: `${callerRel}:${unread.line} ${unread.detail}`,
      });
    }
  }

  // Nothing measured at all is a prerequisite problem, not a pass - but a file that names a Host load this derivation could
  // not read IS a measurement, and it is a defect: `blocked` would drop those findings on the floor.
  if (callerFiles.length === 0 || (examinedBindings === 0 && findings.length === 0)) {
    return {
      gate: gateDeclaration.id,
      status: "blocked",
      population: examinedBindings,
      examined: callerFiles.length,
      filesWithHostRefs,
      bindings: examinedBindings,
      floor,
      perFile,
      hostModules: hostModules.size,
      checks: [
        { id: "host_module_exists", status: "blocked" },
        { id: "host_export_exists", status: "blocked" },
      ],
      findings: [{ code: "tools_host_imports_population_empty", detail: "no Host imports were examined" }],
    };
  }

  if (floor > 0 && examinedBindings < floor) {
    findings.push({
      code: "host_binding_population_shrank",
      detail: `checked ${examinedBindings} Host bindings, below the recorded high-water mark of ${floor}: ${floor - examinedBindings} checks stopped being made. A caller changed shape into something this derivation does not read - teach it the shape, or re-record the mark in the edit that really removes those callers`,
    });
  }
  // GROWTH IS NOT A FAILURE, but it leaves the mark behind, and a mark left behind is the same silent slack the constant
  // floor had. It is named, and the record is raised with `--update`.
  if ((atRepositoryRoot || populationFloor !== undefined) && examinedBindings > floor)
    findings.push({
      code: "host_binding_population_unrecorded_growth",
      detail: `checked ${examinedBindings} Host bindings, ${examinedBindings - floor} more than the recorded high-water mark of ${floor} - raise it with \`node gates/arch/check-tools-host-import-exports.mjs --update\` so that a later shrink of any size is a finding`,
    });

  const missingModule = findings.filter((f) => f.code === "host_module_missing").length;
  const missingExport = findings.filter((f) => f.code === "host_export_missing").length;
  return {
    gate: gateDeclaration.id,
    status: findings.length === 0 ? "passed" : "failed",
    population: examinedBindings,
    examined: callerFiles.length,
    filesWithHostRefs,
    bindings: examinedBindings,
    floor,
    perFile,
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
  if (process.argv.slice(2).includes("--update")) {
    writeFileSync(
      path.join(root, POPULATION_RECORD),
      `${JSON.stringify({ schema: POPULATION_SCHEMA, bindings: report.bindings }, null, 2)}\n`,
      "utf8",
    );
    process.stdout.write(`raised the high-water mark to ${report.bindings} Host bindings\n`);
    process.exitCode = 0;
  } else {
    process.stdout.write(
      `tools_host_imports examined ${report.examined} files (${report.filesWithHostRefs} referencing host) · ${report.bindings} bindings (mark ${report.floor}, delta ${report.bindings - report.floor}) · ${report.hostModules} host modules · findings ${report.findings.length}\n`,
    );
    for (const f of report.findings) process.stderr.write(`  [${f.code}] ${f.detail}\n`);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exitCode = report.status === "passed" ? 0 : report.status === "blocked" ? 2 : 1;
  }
}

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

/**
 * Every workspace package's `exports["."]` source, keyed by package name: `{ "@gamebuddy/x": "/repo/packages/x/src/index.ts" }`.
 * Derived from each package's own `package.json`, so a package added tomorrow is resolvable without a second list.
 */
export function workspacePackageRoots(repositoryRoot) {
  const packagesDirectory = resolve(repositoryRoot, "packages");
  if (!existsSync(packagesDirectory)) return {};
  const roots = {};
  for (const entry of readdirSync(packagesDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = resolve(packagesDirectory, entry.name, "package.json");
    if (!existsSync(manifestPath)) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      continue;
    }
    const exported = typeof manifest.exports === "string" ? manifest.exports : manifest.exports?.["."];
    const target = typeof exported === "string" ? exported : (exported?.import ?? exported?.default);
    if (typeof manifest.name !== "string" || typeof target !== "string") continue;
    roots[manifest.name] = relative(repositoryRoot, resolve(packagesDirectory, entry.name, target)).replace(
      /\\/gu,
      "/",
    );
  }
  return roots;
}

/** A specifier's file: relative to the importing file, or a workspace package's own source. */
export function resolveTsModule(fromFile, specifier, packageRoots = {}) {
  const relative = resolveRelativeTsModule(fromFile, specifier);
  if (relative !== null) return relative;
  const root = packageRoots[specifier];
  return root === undefined ? null : resolve(root);
}

/** Resolve a relative TypeScript import specifier (extensionless or `.js`) from `fromFile`. */
export function resolveRelativeTsModule(fromFile, specifier) {
  if (!specifier.startsWith(".")) return null;
  const dir = dirname(fromFile);
  const candidates = specifier.endsWith(".js")
    ? [resolve(dir, `${specifier.slice(0, -3)}.ts`)]
    : [resolve(dir, `${specifier}.ts`), resolve(dir, specifier)];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/** Resolve a named import binding for `name` inside `sourceFile`. */
export function resolveImportedIdentifier(sourceFile, file, name, ts, packageRoots = {}) {
  for (const statement of sourceFile.statements) {
    if (!(ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier))) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.name.text !== name) continue;
      const target = resolveTsModule(file, statement.moduleSpecifier.text, packageRoots);
      if (target !== null) return { file: target, name: (element.propertyName ?? element.name).text };
    }
  }
  return null;
}

/** The identifiers a declaration spreads, read from its own initializer only. */
function spreadsIn(scope, ts) {
  const spreads = [];
  walkNode(
    scope,
    (node) => {
      if (ts.isSpreadElement(node) && ts.isIdentifier(node.expression)) spreads.push(node.expression.text);
    },
    ts,
  );
  return spreads;
}
function walkNode(node, visit, ts) {
  visit(node);
  ts.forEachChild(node, (child) => walkNode(child, visit, ts));
}

/** Extract string literals inside a named variable declaration (optionally scoped to one property), following relative imports. */
export function collectDeclarationLiterals({
  ts,
  readSourceFile,
  formatWhere,
  pattern,
  file,
  name,
  property = null,
  packageRoots = {},
  seen = new Set(),
}) {
  const visitKey = `${file}::${name}::${property ?? ""}`;
  if (seen.has(visitKey)) return [];
  seen.add(visitKey);
  const sourceFile = readSourceFile(file);
  const found = [];
  walkNode(
    sourceFile,
    (node) => {
      if (!(ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) || node.name.text !== name) return;
      const scope =
        property === null
          ? node
          : (() => {
              let hit = null;
              walkNode(
                node,
                (inner) => {
                  if (ts.isPropertyAssignment(inner) && inner.name.getText(sourceFile) === property) hit = inner;
                },
                ts,
              );
              return hit;
            })();
      if (scope === null) return;
      walkNode(
        scope,
        (inner) => {
          if (ts.isStringLiteral(inner) && pattern.test(inner.text))
            found.push({ value: inner.text, where: formatWhere(inner, sourceFile, file) });
        },
        ts,
      );
      // A DECLARATION THAT DERIVES ITS MEMBERS: `[...STARDEW_PROBLEM_CODES]` writes none of its own, so the spread is
      // followed to the declaration it names - through a relative import, or through the workspace package the file
      // imports it from. Without this a reader sees 21 of 29 codes and calls the other eight missing.
      for (const spread of spreadsIn(scope, ts)) {
        const imported = resolveImportedIdentifier(sourceFile, file, spread, ts, packageRoots);
        const nextFile = imported === null ? file : imported.file;
        const nextName = imported === null ? spread : imported.name;
        found.push(
          ...collectDeclarationLiterals({
            ts,
            readSourceFile,
            formatWhere,
            pattern,
            file: nextFile,
            name: nextName,
            property: null,
            packageRoots,
            seen,
          }),
        );
      }

      if (found.length === 0 && property !== null) {
        walkNode(
          scope,
          (inner) => {
            if (
              ts.isIdentifier(inner) &&
              inner.text !== property &&
              inner.text !== "Type" &&
              inner.text !== "Optional"
            ) {
              found.push(
                ...collectDeclarationLiterals({
                  ts,
                  readSourceFile,
                  formatWhere,
                  pattern,
                  file,
                  name: inner.text,
                  property: null,
                  packageRoots,
                  seen,
                }),
              );
            }
          },
          ts,
        );
      }
    },
    ts,
  );
  if (found.length === 0 && property === null) {
    const imported = resolveImportedIdentifier(sourceFile, file, name, ts, packageRoots);
    if (imported !== null) {
      return collectDeclarationLiterals({
        ts,
        readSourceFile,
        formatWhere,
        pattern,
        file: imported.file,
        name: imported.name,
        property: null,
        packageRoots,
        seen,
      });
    }
  }
  return found;
}

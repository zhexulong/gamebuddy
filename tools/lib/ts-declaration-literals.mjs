import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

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
export function resolveImportedIdentifier(sourceFile, file, name, ts) {
  for (const statement of sourceFile.statements) {
    if (!(ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier))) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.name.text !== name) continue;
      const target = resolveRelativeTsModule(file, statement.moduleSpecifier.text);
      if (target !== null) return { file: target, name: (element.propertyName ?? element.name).text };
    }
  }
  return null;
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
    const imported = resolveImportedIdentifier(sourceFile, file, name, ts);
    if (imported !== null) {
      return collectDeclarationLiterals({
        ts,
        readSourceFile,
        formatWhere,
        pattern,
        file: imported.file,
        name: imported.name,
        property: null,
        seen,
      });
    }
  }
  return found;
}

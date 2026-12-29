/**
 * Recursively collects schema-declared nested row field paths (`a.b.c`) from `$defs` definitions.
 */
export function collectSchemaRowPaths(definitions, definitionName, prefix, paths) {
  const definition = definitions?.[definitionName];
  if (definition?.properties === undefined) return;
  const fields = Object.keys(definition.properties);
  for (const [field, declaration] of Object.entries(definition.properties)) {
    const path = prefix.length === 0 ? field : `${prefix}.${field}`;
    paths.set(path, { definition: definitionName, field, fields });
    const childRef = declaration?.items?.$ref ?? declaration?.$ref;
    if (typeof childRef === "string") {
      const childName = childRef.slice(childRef.lastIndexOf("/") + 1);
      collectSchemaRowPaths(definitions, childName, path, paths);
    }
  }
}

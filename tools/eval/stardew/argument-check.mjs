import { createRequire } from "node:module";
const Ajv = createRequire(new URL("../../../host/package.json", import.meta.url))("ajv");
export function argumentCheck(tools) {
  const ajv = new Ajv({ strict: false });
  const checks = new Map(tools.map((tool) => [tool.name, ajv.compile(tool.parameters)]));
  return (name, args) => checks.get(name)?.(args) ?? null;
}

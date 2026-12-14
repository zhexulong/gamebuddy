import { createRequire } from "node:module";
const Ajv = createRequire(new URL("../../../host/package.json", import.meta.url))("ajv");
export function argumentCheck(tools) {
  const ajv = new Ajv({ strict: false });
  const checks = new Map(tools.map((tool) => [tool.name, ajv.compile(tool.parameters)]));
  return (name, args) => {
    const check = checks.get(name);
    if (!check) return undefined;
    if (check(args)) return null;
    const error = check.errors[0];
    return error.instancePath + ":" + error.keyword;
  };
}

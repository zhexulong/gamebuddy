import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const dir = "tools/eval/stardew/";
const full = { tier: "Full", args: ["tools/prelive.mjs", "--no-game"] };
function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
}
export function selectVerification(files) {
  if (!files.length || files.some((file) => posix.dirname(file) + "/" !== dir || !file.endsWith(".mjs"))) return full;
  const ts = createRequire(new URL("../host/package.json", import.meta.url))("typescript");
  const modules = readdirSync(root + dir)
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => dir + name);
  const edges = new Map();
  for (const path of modules) {
    const source = readFileSync(root + path, "utf8");
    if (/\bimport\s*\(\s*[^'"\s]/u.test(source)) return full;
    const imports = ts
      .preProcessFile(source, true, true)
      .importedFiles.map((entry) => entry.fileName)
      .filter((name) => name.startsWith("./"))
      .map((name) => posix.join(dir, name));
    if (imports.some((name) => !modules.includes(name))) return full;
    edges.set(path, imports);
  }
  const selected = new Set();
  for (const file of files) {
    if (!edges.has(file)) return full;
    const affected = new Set([file]);
    for (const dependency of affected)
      for (const [name, imports] of edges) if (imports.includes(dependency)) affected.add(name);
    const tests = [...affected].filter((name) => name.endsWith(".test.mjs"));
    if (!tests.length) return full;
    for (const name of tests) selected.add(name);
  }
  return {
    tier: files.every((name) => name.endsWith(".test.mjs")) ? "Fast" : "Focused",
    args: ["--test", ...[...selected].sort()],
  };
}
if (import.meta.main) {
  const options = process.argv.slice(2);
  if (!options.includes("--changed") || options.some((x) => !["--changed", "--dry-run"].includes(x)))
    throw new Error("usage: verify --changed [--dry-run]");
  const changed = git("diff", "--no-renames", "--name-only", "-z", "HEAD", "--");
  const structural = git("diff", "--no-renames", "--name-only", "--diff-filter=m", "-z", "HEAD", "--");
  const untracked = git("ls-files", "-o", "--exclude-standard", "-z");
  const plan = structural.length || untracked.length ? full : selectVerification(changed);
  console.log(
    JSON.stringify({
      ...plan,
      examined: changed.length + untracked.length,
      untracked: untracked.length,
      structural: structural.length,
    }),
  );
  if (!options.includes("--dry-run"))
    process.exitCode = spawnSync(process.execPath, plan.args, { cwd: root, stdio: "inherit" }).status ?? 1;
}

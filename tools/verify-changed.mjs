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
const host = "host/src/";
const core = "integrations/stardew/src/Core/";
const coreTests = "integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/GameBuddy.Stardew.Core.Tests.csproj";
function hostImpact(files, modules) {
  const ts = createRequire(new URL("../host/package.json", import.meta.url))("typescript");
  const reverse = new Map();
  for (const path of modules) {
    const source = readFileSync(root + path, "utf8");
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith(".")) continue;
      const dependency = posix.join(posix.dirname(path), fileName.replace(/\.js$/, ".ts"));
      if (!reverse.has(dependency)) reverse.set(dependency, new Set());
      reverse.get(dependency).add(path);
    }
  }
  const tests = new Set();
  for (const file of files) {
    const affected = new Set([file]);
    for (const path of affected) for (const caller of reverse.get(path) ?? []) affected.add(caller);
    const cases = [...affected].filter((x) => x.endsWith(".test.ts"));
    if (!cases.length) return null;
    for (const path of cases) tests.add(path);
  }
  return tests;
}
export function selectVerification(files) {
  if (!files.length) return full;
  if (files.every((file) => file.startsWith(dir))) return evalVerification(files);
  const tracked = new Set(git("ls-files", "-z", "--", host, core, coreTests));
  if (files.some((file) => !tracked.has(file) || /protocol|wire|bridge|contracts?|schema|\.d\.ts$/i.test(file)))
    return full;
  const hosts = files.filter((x) => x.startsWith(host) && x.endsWith(".ts"));
  const mods = files.filter((x) => x.startsWith(core) && x.endsWith(".cs"));
  if (hosts.length + mods.length !== files.length) return full;
  const modules = [...tracked].filter((x) => x.startsWith(host) && x.endsWith(".ts"));
  const direct = hosts.every((x) => x.endsWith(".test.ts"));
  const tests = direct ? new Set(hosts) : hostImpact(hosts, modules);
  if (!tests) return full;
  const steps = [];
  if (mods.length) {
    const project = core + "GameBuddy.Stardew.Core.csproj";
    if (
      !tracked.has(project) ||
      !tracked.has(coreTests) ||
      !readFileSync(root + coreTests, "utf8")
        .replaceAll("\\", "/")
        .includes('ProjectReference Include="' + posix.relative(posix.dirname(coreTests), project) + '"')
    )
      return full;
    const parity = modules.filter((x) => x.endsWith("-wire-parity.test.ts"));
    if (!parity.length) return full;
    for (const file of parity) tests.add(file);
    steps.push(["dotnet", "test", coreTests, "-c", "Release"]);
  }
  if (!tests.size) return full;
  steps.push(["node", "host/scripts/build-test-artifact.mjs"]);
  const paths = [...tests].sort().map((x) => x.replace(host, "host/dist-test/").replace(/\.ts$/, ".js"));
  for (let i = 0; i < paths.length; i += 48)
    steps.push(["node", "--test", "--test-concurrency=1", ...paths.slice(i, i + 48)]);
  return { tier: direct && !mods.length ? "Fast" : "Focused", steps };
}
export function runVerification(plan) {
  for (const [command, ...args] of plan.steps ?? [["node", ...plan.args]]) {
    const status =
      spawnSync(command === "node" ? process.execPath : command, args, { cwd: root, stdio: "inherit" }).status ?? 1;
    if (status !== 0) return status;
  }
  return 0;
}
function evalVerification(files) {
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
export function verificationDiff(options, run = git) {
  const args = [...options];
  const i = args.indexOf("--base");
  const requested = i < 0 ? null : args.splice(i, 2)[1];
  if (
    !args.includes("--changed") ||
    args.some((x) => !["--changed", "--dry-run"].includes(x)) ||
    (i >= 0 && (!requested || requested.startsWith("-")))
  )
    throw new Error("usage: verify --changed [--base <revision>] [--dry-run]");
  const untracked = run("ls-files", "-o", "--exclude-standard", "-z");
  const diff = (base, ...filters) => run("diff", "--no-renames", "--name-only", "-z", ...filters, base, "--");
  let base = requested ? run("rev-parse", "--verify", "--end-of-options", requested + "^{commit}")[0]?.trim() : "HEAD";
  if (!base) throw new Error("invalid_base");
  let changed = diff(base);
  if (
    !requested &&
    !changed.length &&
    !untracked.length &&
    run("rev-list", "--parents", "-n", "1", "HEAD")[0]?.trim().includes(" ")
  ) {
    base = "HEAD^";
    changed = diff(base);
  }
  const structural = diff(base, "--diff-filter=m");
  const plan = structural.length || untracked.length ? full : selectVerification(changed);
  return {
    ...plan,
    base,
    examined: changed.length + untracked.length,
    untracked: untracked.length,
    structural: structural.length,
  };
}
if (import.meta.main) {
  const options = process.argv.slice(2);
  const plan = verificationDiff(options);
  console.log(JSON.stringify(plan));
  if (!options.includes("--dry-run")) process.exitCode = runVerification(plan);
}

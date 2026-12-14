import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const evalDir = "tools/eval/stardew/";
const full = { tier: "Full", args: ["tools/prelive.mjs", "--no-game"] };
function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
}
const host = "host/src/";
const core = "integrations/stardew/src/Core/";
const coreTests = "integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/GameBuddy.Stardew.Core.Tests.csproj";
const modDir = "integrations/stardew/";
const modProj = "integrations/stardew/GameBuddy.Stardew.csproj";
const integrationTestsDir = "integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/";
const integrationTests = integrationTestsDir + "GameBuddy.Stardew.Integration.Tests.csproj";
const SHARED_ESCALATION =
  /protocol|wire|bridge|contracts?|schema|\.d\.ts$|prelive|verify-changed|harness-conformance|ModEntry\.Fixtures|ActionDefinitions|SurfacePublication/i;

function isTrackedToolsModule(path) {
  return (
    (posix.dirname(path) + "/" === evalDir ||
      posix.dirname(path) + "/" === "tools/lib/" ||
      path === "tools/live-action.mjs" ||
      path === "tools/live-action.test.mjs") &&
    path.endsWith(".mjs")
  );
}

function buildModuleGraph(modules, tracked, ts) {
  const reverse = new Map();
  const hostLoaders = new Map();
  const unsafe = new Set();
  const isLeafHarness = (path) =>
    path.endsWith(".test.ts") || path.endsWith(".test.mjs") || path.includes("-fixture-worker");
  for (const path of modules) {
    const source = readFileSync(root + path, "utf8");
    if (!isLeafHarness(path) && /\bimport\s*\(\s*[^'"\s]/u.test(source)) unsafe.add(path);
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith(".")) continue;
      const dependency = posix.join(posix.dirname(path), fileName.replace(/\.js$/, ".ts"));
      const mjsDep = posix.join(posix.dirname(path), fileName);
      if (!tracked.has(mjsDep) && !tracked.has(dependency)) {
        unsafe.add(path);
        continue;
      }
      const target = tracked.has(mjsDep) ? mjsDep : dependency;
      if (!reverse.has(target)) reverse.set(target, new Set());
      reverse.get(target).add(path);
    }
    for (const match of source.matchAll(/loadHostTestModule\(\s*["']([^"']+)["']\s*\)/gu)) {
      const hostPath = host + match[1].replace(/\.js$/, ".ts");
      if (!hostLoaders.has(hostPath)) hostLoaders.set(hostPath, new Set());
      hostLoaders.get(hostPath).add(path);
    }
  }
  return { reverse, hostLoaders, unsafe };
}

function collectReverseClosure(seeds, reverse) {
  const affected = new Set(seeds);
  for (const path of affected) for (const caller of reverse.get(path) ?? []) affected.add(caller);
  return affected;
}

function modIntegrationImpact(files, tracked) {
  if (files.some((file) => !file.startsWith(modDir) || !file.endsWith(".cs"))) return null;
  const project = core + "GameBuddy.Stardew.Core.csproj";
  if (!tracked.has(project) || !tracked.has(coreTests) || !tracked.has(modProj) || !tracked.has(integrationTests))
    return null;
  const integrationXml = readFileSync(root + integrationTests, "utf8").replaceAll("\\", "/");
  if (
    !integrationXml.includes(
      'ProjectReference Include="' + posix.relative(posix.dirname(integrationTests), modProj) + '"',
    ) ||
    !integrationXml.includes(
      'ProjectReference Include="' + posix.relative(posix.dirname(integrationTests), project) + '"',
    )
  )
    return null;
  const integrationTestOnly = files.every((file) => file.startsWith(integrationTestsDir) && file.endsWith("Tests.cs"));
  if (integrationTestOnly) {
    const classes = [];
    for (const file of files) {
      const stem = posix.basename(file, ".cs");
      const src = readFileSync(root + file, "utf8");
      if (!new RegExp(`\\bclass\\s+${stem}\\b`, "u").test(src))
        return { steps: [["dotnet", "test", integrationTests, "--no-restore"]], direct: false };
      classes.push(`FullyQualifiedName~.${stem}.`);
    }
    return {
      direct: true,
      steps: [["dotnet", "test", integrationTests, "--no-restore", "--filter", classes.join("|")]],
    };
  }
  return {
    direct: false,
    steps: [["dotnet", "test", integrationTests, "--no-restore"]],
  };
}

export function selectVerification(files) {
  if (!files.length) return full;
  const tracked = new Set(git("ls-files", "-z", "--", host, modDir, "tools/", "gates/", "packages/", "host/scripts/"));
  if (files.some((file) => !tracked.has(file) || SHARED_ESCALATION.test(file))) return full;

  const hosts = files.filter((x) => x.startsWith(host) && x.endsWith(".ts"));
  const cores = files.filter((x) => x.startsWith(core) && x.endsWith(".cs"));
  const modIntegration = files.filter((x) => x.startsWith(modDir) && !x.startsWith(core) && x.endsWith(".cs"));
  const toolsFiles = files.filter((x) => isTrackedToolsModule(x));
  if (hosts.length + cores.length + modIntegration.length + toolsFiles.length !== files.length) return full;

  const ts = createRequire(new URL("../host/package.json", import.meta.url))("typescript");
  const hostModules = [...tracked].filter((x) => x.startsWith(host) && x.endsWith(".ts"));
  const toolModules = [...tracked].filter((x) => isTrackedToolsModule(x));

  const hostTests = new Set();
  const extraToolTests = new Set();
  const toolGraph = toolsFiles.length || hosts.length ? buildModuleGraph(toolModules, tracked, ts) : null;

  if (hosts.length) {
    const directHostOnly = hosts.every((x) => x.endsWith(".test.ts"));
    if (directHostOnly) {
      for (const h of hosts) hostTests.add(h);
    } else {
      const hostGraph = buildModuleGraph(hostModules, tracked, ts);
      const affectedHost = collectReverseClosure(hosts, hostGraph.reverse);
      if ([...affectedHost].some((x) => hostGraph.unsafe.has(x))) return full;
      const found = [...affectedHost].filter((x) => x.endsWith(".test.ts"));
      if (!found.length) return full;
      for (const t of found) hostTests.add(t);
      if (toolGraph) {
        const toolSeeds = [];
        for (const h of affectedHost) for (const loader of toolGraph.hostLoaders.get(h) ?? []) toolSeeds.push(loader);
        if (toolSeeds.length) {
          const affectedTools = collectReverseClosure(toolSeeds, toolGraph.reverse);
          for (const t of affectedTools) if (t.endsWith(".test.mjs")) extraToolTests.add(t);
        }
      }
    }
  }

  const toolTests = new Set(extraToolTests);
  if (toolsFiles.length) {
    if (!toolGraph) return full;
    const directToolsOnly = toolsFiles.every((x) => x.endsWith(".test.mjs"));
    if (directToolsOnly) {
      if (toolsFiles.some((x) => toolGraph.unsafe.has(x))) return full;
      for (const t of toolsFiles) toolTests.add(t);
    } else {
      const affectedTools = collectReverseClosure(toolsFiles, toolGraph.reverse);
      if ([...affectedTools].some((x) => toolGraph.unsafe.has(x))) return full;
      const foundTools = [...affectedTools].filter((x) => x.endsWith(".test.mjs"));
      if (!foundTools.length) return full;
      for (const t of foundTools) toolTests.add(t);
    }
  }

  const steps = [];
  if (cores.length) {
    const project = core + "GameBuddy.Stardew.Core.csproj";
    if (
      !tracked.has(project) ||
      !tracked.has(coreTests) ||
      !readFileSync(root + coreTests, "utf8")
        .replaceAll("\\", "/")
        .includes('ProjectReference Include="' + posix.relative(posix.dirname(coreTests), project) + '"')
    )
      return full;
    const parity = hostModules.filter((x) => x.endsWith("-wire-parity.test.ts"));
    if (!parity.length) return full;
    for (const file of parity) hostTests.add(file);
    steps.push(["dotnet", "test", coreTests, "-c", "Release"]);
  }

  let modDirect = false;
  if (modIntegration.length) {
    const modPlan = modIntegrationImpact(modIntegration, tracked);
    if (!modPlan) return full;
    modDirect = modPlan.direct;
    steps.push(...modPlan.steps);
  }

  const needsHostBuild = hostTests.size > 0 || (toolTests.size > 0 && hosts.some((x) => !x.endsWith(".test.ts")));
  if (needsHostBuild) steps.push(["node", "host/scripts/build-test-artifact.mjs"]);
  if (hostTests.size) {
    const paths = [...hostTests].sort().map((x) => x.replace(host, "host/dist-test/").replace(/\.ts$/, ".js"));
    for (let i = 0; i < paths.length; i += 48)
      steps.push(["node", "--test", "--test-concurrency=1", ...paths.slice(i, i + 48)]);
  }
  if (toolTests.size) {
    const sorted = [...toolTests].sort();
    if (!needsHostBuild && cores.length === 0 && modIntegration.length === 0 && hosts.length === 0) {
      return {
        tier: toolsFiles.every((name) => name.endsWith(".test.mjs")) ? "Fast" : "Focused",
        args: ["--test", ...sorted],
      };
    }
    steps.push(["node", "--test", ...sorted]);
  }
  if (!steps.length) return full;
  const allDirect =
    (hosts.length === 0 || hosts.every((x) => x.endsWith(".test.ts"))) &&
    (toolsFiles.length === 0 || toolsFiles.every((x) => x.endsWith(".test.mjs"))) &&
    cores.length === 0 &&
    (modIntegration.length === 0 || modDirect);
  return { tier: allDirect ? "Fast" : "Focused", steps };
}
export function runVerification(plan) {
  for (const [command, ...args] of plan.steps ?? [["node", ...plan.args]]) {
    const status =
      spawnSync(command === "node" ? process.execPath : command, args, { cwd: root, stdio: "inherit" }).status ?? 1;
    if (status !== 0) return status;
  }
  return 0;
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

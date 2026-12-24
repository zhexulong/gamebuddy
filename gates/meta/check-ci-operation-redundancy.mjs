#!/usr/bin/env node
/**
 * Gate: a workflow job must not perform the same leaf operation twice.
 *
 * THE DEFECT CLASS, measured 2026-12-24. CI work is a graph: a workflow job reaches package scripts,
 * which reach other package scripts and finally leaf operations (a test file, a gate script, a
 * `dotnet` project, a corpus member). `check:workflow-step-shape` reads step syntax,
 * `check:test-suite-wiring` reads whether a test script is reachable, and `check-code-duplication`
 * reads duplicated source tokens. None reads whether one job executes the same leaf twice.
 *
 * Two live instances existed in this tree:
 *   - the `host` job built `host/scripts/build-windows-stale-lock-reclaimer.mjs` and
 *     `host/scripts/build-windows-reparse-inspector.mjs` twice, once for the frontend gates and
 *     again before `pnpm test` (both pairs are idempotent and nothing removed the first build);
 *   - `test:tool-corpus-derivation` and `test:tool-corpus-suite` were two package scripts naming the
 *     same suite file, so the derived corpus executed `tools/run-tool-test-corpus.test.mjs` twice.
 *
 * THE POPULATION is derived, never listed: every `run:` step in `.github/workflows/*.yml`, every
 * package script it reaches transitively, and the corpus members the tool-corpus runner derives
 * from `package.json` (through its exported `corpusMembers`, not a second rule). The property is per
 * workflow job: a leaf executed twice in one job is redundant. A TEST leaf executed by two different
 * jobs of the same workflow is also redundant (the same test file cannot be sharded by running it
 * whole in both); cross-workflow sharing (push CI versus release) and non-test setup sharing across
 * isolated jobs are reported by `--shared`, not failed, because those jobs have separate workspaces
 * and sharing needs an artifact contract rather than deleting a step.
 *
 * WHAT COUNTS AS A LEAF: a test file from `node --test` / `bun test` (directories expand to their
 * test files), a `node <file>` gate/driver with its arguments, or a `dotnet build|test|restore
 * <target>`. Shell separators, quotes, `pnpm --dir`, `pnpm --filter`, `pnpm run`, `node` flags and
 * workflow `working-directory` are resolved from the producing files. A dynamic expression or
 * unknown package is kept as an opaque named leaf rather than silently dropped; no allow-list exists.
 *
 * Exit codes: 0 passed (and at least one workflow plus root package read), 1 duplicate operation in a
 * job, 2 not measurable (missing/unreadable package or workflow, malformed data, failed corpus
 * derivation).
 *
 * Usage:
 *   node gates/meta/check-ci-operation-redundancy.mjs [--root <dir>] [--shared] [--json]
 *
 * Falsifier: a synthetic job repeating either a `node` leaf, a package script leaf or a `dotnet`
 * target fails with its job, leaf and both step lines; fixing one occurrence makes it pass; no
 * workflow or no package manifest exits 2 (gates/meta/check-ci-operation-redundancy.test.mjs).
 */
// source-invariant: a workflow job's executed leaves are a derived reading of `.github/workflows/*.yml`,
//   `package.json` scripts and the corpus runner's own derivation; no compiler relates those files to
//   each other, and a duplicate leaf runs lazily while every gate stays green.
// source-expiry: when CI steps and package scripts are generated from one typed operation graph and
//   the runner refuses duplicate execution itself.

export const gateDeclaration = {
  id: "check-ci-operation-redundancy",
  domain: "meta",
  tier: "l0",
  kind: "contract",
};

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { rootFromArgv } from "../../tools/lib/gate-preamble.mjs";
import { corpusMembers } from "../../tools/run-tool-test-corpus.mjs";
import { parseWorkflowSteps } from "./check-workflow-step-shape.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOWS_DIRECTORY = ".github/workflows";
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const SCRIPT_FILE = /\.(?:[cm]?js|ts)$/u;
const TEST_LEAF = "test-file";
const SCRIPT_LEAF = "script-file";
const PNPM_NO_OP = new Set(["install", "add", "remove", "exec", "dlx", "why", "outdated", "config"]);
const DOTNET_VERBS = new Set(["build", "test", "restore"]);

const slash = (value) => value.replaceAll("\\", "/");
const relativeTo = (root, absolute) => slash(relative(root, absolute));

function listWorkflowFiles(root) {
  const directory = join(root, WORKFLOWS_DIRECTORY);
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".yml"))
    .map((entry) => join(directory, entry.name))
    .sort();
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function packageAt(root, directoryRelative) {
  const directory = resolve(root, directoryRelative);
  const manifest = readJson(join(directory, "package.json"));
  if (manifest === null || manifest === undefined) return null;
  return {
    dir: relativeTo(root, directory) || ".",
    name: typeof manifest.name === "string" ? manifest.name : "",
    scripts: manifest.scripts && typeof manifest.scripts === "object" ? manifest.scripts : {},
  };
}

function directoriesForPattern(root, pattern) {
  if (!pattern.endsWith("/" + "*")) return [pattern];
  const parent = pattern.slice(0, -2);
  if (!existsSync(join(root, parent))) return [];
  return readdirSync(join(root, parent), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${parent}/${entry.name}`);
}

function workspacePatterns(root) {
  const workspaceFile = join(root, "pnpm-workspace.yaml");
  if (!existsSync(workspaceFile)) return [];
  const patterns = [];
  let inPackages = false;
  for (const line of readFileSync(workspaceFile, "utf8").split(/\r?\n/u)) {
    if (line.startsWith("packages:")) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    if (/^\S/u.test(line)) break;
    const match = /^\s*-\s+['"]?([^'"\s#]+)['"]?/u.exec(line);
    if (match !== null && !match[1].startsWith("!")) patterns.push(match[1]);
  }
  return patterns;
}

function workspacePackages(root) {
  const rootPackage = packageAt(root, ".");
  const packages = new Map();
  if (rootPackage !== null) packages.set(rootPackage.dir, rootPackage);
  for (const pattern of workspacePatterns(root)) {
    for (const directory of directoriesForPattern(root, pattern)) {
      const pkg = packageAt(root, directory);
      if (pkg !== null) packages.set(pkg.dir, pkg);
    }
  }
  return { rootPackage, packages };
}

function shellSeparatorAt(text, index) {
  const char = text[index];
  if (char === "\n" || char === ";") return 1;
  if (char === "&" && text[index + 1] === "&") return 2;
  if (char === "|" && text[index + 1] === "|") return 2;
  return 0;
}

function quotedEnd(text, index, quote) {
  if (text[index] === "\\" && quote === '"' && index + 1 < text.length) return index + 2;
  return text[index] === quote ? index + 1 : -1;
}

function splitShell(text) {
  const segments = [];
  let current = "";
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote !== null) {
      current += char;
      const end = quotedEnd(text, index, quote);
      if (end > index) {
        if (text[index] === "\\") current += text[index + 1];
        else quote = null;
        index = end - 1;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    const separator = shellSeparatorAt(text, index);
    if (separator > 0) {
      if (current.trim() !== "") segments.push(current.trim());
      current = "";
      index += separator - 1;
      continue;
    }
    if (char === "#" && (index === 0 || /\s/u.test(text[index - 1]))) {
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end - 1;
      current += "\n";
      continue;
    }
    current += char;
  }
  if (current.trim() !== "") segments.push(current.trim());
  return segments;
}

function tokensOf(segment) {
  const tokens = [];
  let current = "";
  let quote = null;
  for (const char of segment) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/u.test(char)) {
      if (current !== "") tokens.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current !== "") tokens.push(current);
  return tokens;
}

function insideRepo(root, cwd, token) {
  if (token.includes("$")) return null;
  return relativeTo(root, resolve(root, cwd, token));
}

function expandTestTargets(root, cwd, token, quarantine) {
  const relativePath = insideRepo(root, cwd, token);
  if (relativePath === null) return [`test-dynamic:${token}`];
  if (relativePath.includes("*")) return [`test-glob:${relativePath}`];
  const absolute = resolve(root, cwd, token);
  if (!existsSync(absolute)) return [`${TEST_LEAF}:${relativePath}`];
  if (statSync(absolute).isFile()) return quarantine.has(relativePath) ? [] : [`${TEST_LEAF}:${relativePath}`];
  if (!statSync(absolute).isDirectory()) return [`${TEST_LEAF}:${relativePath}`];
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const child = join(directory, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && TEST_FILE.test(entry.name)) {
        const path = relativeTo(root, child);
        if (!quarantine.has(path)) files.push(`${TEST_LEAF}:${path}`);
      }
    }
  };
  walk(absolute);
  return files.sort();
}

function readQuarantine(root) {
  const path = join(root, "tools/tool-test-corpus-quarantine.json");
  if (!existsSync(path)) return new Set();
  const parsed = readJson(path);
  if (parsed === null || !Array.isArray(parsed.exclusions)) {
    throw new Error("operation_graph_not_measured:corpus_quarantine_malformed");
  }
  return new Set(parsed.exclusions.map((entry) => entry?.file).filter((file) => typeof file === "string"));
}

function parsePnpmArgs(args) {
  let dirArg = null;
  let filter = null;
  let cursor = 0;
  while (cursor < args.length) {
    const token = args[cursor];
    if (token === "--dir" || token === "-C") {
      dirArg = args[cursor + 1] ?? null;
      cursor += 2;
    } else if (token === "--filter" || token === "-F") {
      filter = args[cursor + 1] ?? null;
      cursor += 2;
    } else if (token.startsWith("--filter=")) {
      filter = token.slice("--filter=".length);
      cursor += 1;
    } else if (token === "run" || token.startsWith("-")) cursor += 1;
    else return { dirArg, filter, script: token };
  }
  return { dirArg, filter, script: null };
}

function parseBunArgs(args) {
  const verb = args[0] === "run" || args[0] === "test" ? args[0] : null;
  let cursor = verb === null ? 0 : 1;
  let directory = null;
  while (cursor < args.length && args[cursor].startsWith("-")) {
    if (args[cursor] === "--cwd" || args[cursor] === "-C") {
      directory = args[cursor + 1] ?? null;
      cursor += 2;
    } else cursor += 1;
  }
  return { verb, directory, cursor };
}

function createOperationContext({ root, rootPackage, packages, quarantine }) {
  const byJob = new Map();
  const shared = new Map();
  const packagesByName = new Map([...packages.values()].filter((pkg) => pkg.name !== "").map((pkg) => [pkg.name, pkg]));

  function packageFor({ cwd, dirArg, filter }) {
    if (filter !== null) return packagesByName.get(filter) ?? null;
    const directory = dirArg === null ? cwd : relativeTo(root, resolve(root, cwd, dirArg));
    return packages.get(directory) ?? packageAt(root, directory);
  }

  function pushOccurrence(job, leaf, provenance, label) {
    const list = byJob.get(job) ?? [];
    list.push({ leaf, provenance, label });
    byJob.set(job, list);
    const jobs = shared.get(leaf) ?? new Set();
    jobs.add(job);
    shared.set(leaf, jobs);
  }

  function emitTests(job, cwd, args, provenance, label) {
    for (const token of args) {
      for (const leaf of expandTestTargets(root, cwd, token, quarantine)) {
        pushOccurrence(job, leaf, provenance, label);
      }
    }
  }

  function expandCorpus(job, provenance, label) {
    let members;
    try {
      members = corpusMembers({ root }).members;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`operation_graph_not_measured:corpus_members:${reason}`);
    }
    for (const member of members) {
      walkScript(job, rootPackage, member.name, [...provenance, `corpus:${member.name}`], label);
    }
  }

  function walkScript(job, pkg, scriptName, provenance, label, stack = []) {
    if (scriptName in pkg.scripts === false) return false;
    const identity = `${pkg.dir}#${scriptName}`;
    if (stack.includes(identity)) return true;
    const nextStack = [...stack, identity];
    walkCommand(job, pkg, String(pkg.scripts[scriptName]), [...provenance, `script:${identity}`], label, nextStack);
    return true;
  }

  function walkCommand(job, pkg, command, provenance, label, stack) {
    for (const segment of splitShell(command)) {
      expandTokens({ job, pkg, tokens: tokensOf(segment), provenance, label, stack });
    }
  }

  function expandPnpm({ job, pkg, args, provenance, label, stack }) {
    const { dirArg, filter, script } = parsePnpmArgs(args);
    if (script === null || PNPM_NO_OP.has(script)) return;
    const target = packageFor({ cwd: pkg.dir, dirArg, filter });
    if (target !== null && walkScript(job, target, script, provenance, label, stack)) return;
    pushOccurrence(job, `pnpm-script:${target?.dir ?? dirArg ?? filter ?? pkg.dir}#${script}`, provenance, label);
  }

  function expandBun({ job, pkg, args, provenance, label, stack }) {
    const { verb, directory, cursor } = parseBunArgs(args);
    const target = directory === null ? pkg : (packageFor({ cwd: pkg.dir, dirArg: directory, filter: null }) ?? pkg);
    if (verb === "test") {
      emitTests(
        job,
        target.dir,
        args.slice(cursor).filter((token) => !token.startsWith("-")),
        provenance,
        label,
      );
      return;
    }
    if (verb === "run" && args[cursor] !== undefined) {
      if (!walkScript(job, target, args[cursor], provenance, label, stack))
        pushOccurrence(job, `bun-script:${target.dir}#${args[cursor]}`, provenance, label);
    }
  }

  function expandNode({ job, pkg, args, provenance, label }) {
    const testIndex = args.indexOf("--test");
    if (testIndex >= 0) {
      const testArgs = args.slice(testIndex + 1).filter((token) => !token.startsWith("-"));
      emitTests(job, pkg.dir, testArgs, provenance, label);
      return;
    }
    if (args.includes("-e") || args.includes("--input-type")) return;
    const fileIndex = args.findIndex((token) => !token.startsWith("-") && SCRIPT_FILE.test(token));
    if (fileIndex < 0) return;
    const fileToken = args[fileIndex];
    const fileArgs = args.slice(fileIndex + 1).join(" ");
    const suffix = fileArgs === "" ? "" : `::${fileArgs}`;
    const file = insideRepo(root, pkg.dir, fileToken);
    if (file === null) {
      pushOccurrence(job, `script-dynamic:${fileToken}${fileArgs === "" ? "" : ` ${fileArgs}`}`, provenance, label);
      return;
    }
    pushOccurrence(job, `${SCRIPT_LEAF}:${file}${suffix}`, provenance, label);
    if (file === "tools/run-tool-test-corpus.mjs") expandCorpus(job, provenance, label);
  }

  function expandDotnet({ job, pkg, args, provenance, label }) {
    if (!DOTNET_VERBS.has(args[0])) return;
    const target = args.slice(1).find((token) => !token.startsWith("-"));
    if (target === undefined) return;
    const relativeTarget = insideRepo(root, pkg.dir, target);
    const leaf = relativeTarget === null ? `dotnet:${args[0]}:${target}` : `dotnet:${args[0]}:${relativeTarget}`;
    pushOccurrence(job, leaf, provenance, label);
  }

  function expandTokens(context) {
    const { tokens } = context;
    let index = 0;
    while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index])) index += 1;
    const command = tokens[index];
    if (command === undefined) return;
    const args = tokens.slice(index + 1);
    if (command === "pnpm") expandPnpm({ ...context, args });
    else if (command === "bun") expandBun({ ...context, args });
    else if (command === "node") expandNode({ ...context, args });
    else if (command === "dotnet") expandDotnet({ ...context, args });
  }

  return { byJob, shared, walkCommand };
}

function scanWorkflowOperations(context, root) {
  const workflowFiles = listWorkflowFiles(root);
  let examinedSteps = 0;
  for (const absolute of workflowFiles) {
    const file = relativeTo(root, absolute);
    const reading = parseWorkflowSteps({ text: readFileSync(absolute, "utf8") });
    if (reading.problems.length > 0) {
      throw new Error(`operation_graph_not_measured:workflow_unreadable:${file}:${reading.problems[0].reason}`);
    }
    for (const step of reading.steps) {
      const run = step.entries.get("run");
      if (run === undefined) continue;
      const body = normalizedRunBody(run);
      if (body === "") continue;
      examinedSteps += 1;
      const job = `${file}:${step.job ?? "(job)"}`;
      const workingDirectory = step.entries.get("working-directory")?.value ?? ".";
      const pkg = packageAt(root, workingDirectory) ?? context.rootPackage;
      if (pkg === null) throw new Error(`operation_graph_not_measured:package_missing:${workingDirectory}`);
      const label = `${file}:${run.line} · ${step.entries.get("name")?.value ?? step.entries.get("id")?.value ?? `step ${step.index}`}`;
      context.walkCommand(job, pkg, body, [`step:${file}:${run.line}`], label, []);
    }
  }
  return { examinedSteps, workflows: workflowFiles.length };
}

function normalizedRunBody(run) {
  if (run.body === null) return run.value.trim();
  if (!run.value.startsWith(">")) return run.body.join("\n");
  return run.body
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
    .map((line) => line.trim())
    .join(" ");
}

function collectLeaves({ root, rootPackage, packages, quarantine }) {
  const context = createOperationContext({ root, rootPackage, packages, quarantine });
  const { examinedSteps, workflows } = scanWorkflowOperations({ ...context, rootPackage }, root);
  const findings = [];
  for (const [job, leaves] of context.byJob) {
    const grouped = new Map();
    for (const entry of leaves) {
      const list = grouped.get(entry.leaf) ?? [];
      list.push(entry);
      grouped.set(entry.leaf, list);
    }
    for (const [leaf, occurrences] of grouped) {
      if (occurrences.length < 2) continue;
      findings.push({
        code: "duplicate_operation_in_job",
        job,
        leaf,
        occurrences: occurrences.map((entry) => ({ label: entry.label, provenance: entry.provenance })),
      });
    }
  }
  for (const [leaf, jobs] of context.shared) {
    if (jobs.size < 2 || !/^test(?:-|:)/u.test(leaf)) continue;
    const byWorkflow = new Map();
    for (const job of jobs) {
      const workflow = job.slice(0, job.lastIndexOf(":"));
      const list = byWorkflow.get(workflow) ?? [];
      list.push(job);
      byWorkflow.set(workflow, list);
    }
    for (const [workflow, workflowJobs] of byWorkflow) {
      if (workflowJobs.length < 2) continue;
      const occurrences = workflowJobs.flatMap((job) =>
        (context.byJob.get(job) ?? [])
          .filter((entry) => entry.leaf === leaf)
          .map((entry) => ({ label: `${job} · ${entry.label}`, provenance: entry.provenance })),
      );
      findings.push({ code: "duplicate_test_across_jobs", job: workflow, leaf, occurrences });
    }
  }
  return {
    findings: findings.sort((left, right) => left.job.localeCompare(right.job) || left.leaf.localeCompare(right.leaf)),
    jobs: context.byJob.size,
    steps: examinedSteps,
    workflows,
    leaves: context.shared.size,
    shared: [...context.shared]
      .filter(([, jobs]) => jobs.size > 1)
      .sort(([left], [right]) => left.localeCompare(right)),
  };
}

export function auditCiOperationRedundancy({ root = REPOSITORY_ROOT } = {}) {
  const workflowFiles = listWorkflowFiles(root);
  if (workflowFiles.length === 0) throw new Error("operation_graph_not_measured:no_workflow_file");
  const { rootPackage, packages } = workspacePackages(root);
  if (rootPackage === null) throw new Error("operation_graph_not_measured:root_package_missing");
  return collectLeaves({ root, rootPackage, packages, quarantine: readQuarantine(root) });
}

function report(result, { shared = false, json = false } = {}) {
  const payload = {
    gate: "check-ci-operation-redundancy",
    examined: result.steps,
    workflowFiles: result.workflows,
    jobs: result.jobs,
    leafOperations: result.leaves,
    findings: result.findings,
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `operation_graph examined ${result.steps} run step(s) across ${result.jobs} job(s) in ${result.workflows} workflow file(s) · leaf_operations=${result.leaves} · shared_across_jobs=${result.shared.length}\n`,
  );
  if (shared) {
    for (const [leaf, jobs] of result.shared) process.stdout.write(`  shared ${leaf} · jobs=${[...jobs].join(",")}\n`);
  }
  for (const finding of result.findings) {
    process.stderr.write(`operation_graph_${finding.code}:${finding.job}:${finding.leaf}\n`);
    for (const occurrence of finding.occurrences)
      process.stderr.write(`  ${occurrence.label} · ${occurrence.provenance.join(" -> ")}\n`);
  }
  if (result.findings.length === 0) process.stdout.write("operation_graph_ok\n");
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    const result = auditCiOperationRedundancy({ root: rootFromArgv(args, REPOSITORY_ROOT) });
    report(result, { shared: args.includes("--shared"), json: args.includes("--json") });
    process.exitCode = result.findings.length === 0 ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}

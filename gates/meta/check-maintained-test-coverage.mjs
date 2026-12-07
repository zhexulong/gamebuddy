#!/usr/bin/env node
/**
 * Gate: every maintained test file is run by exactly one runner a CI entry actually reaches.
 *
 * THE DEFECT CLASS (measured 2026-12-07). `tools/lib/maintained-test-population.mjs` names 1412 maintained test files
 * across seven scopes, and nothing asked which run takes any one of them. The shapes that lose a suite are mechanical,
 * which is what makes them a gate rather than a review note:
 *
 *   `test_file_orphan`             `packages/game-action-program/tests` holds five suites, and no workflow step, root
 *                                  script or package script invokes that package: a workspace's tests run by hand or
 *                                  not at all.
 *   `test_file_runner_unreachable` a `test:<name>` script no workflow step and no reachable script invokes is a run that
 *                                  exists in `package.json` and happens nowhere.
 *   `test_file_runner_ambiguous`   one falsifier named by both `test:tools-lib` and a gate's own `test:<gate>` script
 *                                  runs twice per push, and the two lists drift: one learns a file the other does not.
 *   `test_file_not_compiled`       a `*Tests.cs` no `<IsTestProject>` project compiles is a file named like a test that
 *                                  no `dotnet test` can ever run.
 *   `host_test_imports_bun`        a `host/src/**` test importing `bun:test`. The compiled Host suite runs under
 *                                  `node --test`; a `bun:test` file silently never executes there.
 *   `host_test_relative_source_import` a Host test importing `./producer.ts`. The emitted JavaScript resolves `./x.js`,
 *                                  so a TypeScript suffix breaks the compiled run while the editor stays green.
 *
 * HOW A RUNNER IS DERIVED, never listed: the runners are the authorities this tree already has.
 *
 *   package.json   every script of every workspace package, invoked as `pnpm [run] <name>`,
 *                  `pnpm --filter <package name> <name>` or `pnpm --dir <directory> <name>`. A script is REACHABLE when
 *                  a workflow step names it, or a reachable script's command names it, or it is one of the scripts
 *                  `tools/run-tool-test-corpus.mjs` takes - which that runner derives from `package.json` itself.
 *   workflows      every `.github/workflows/*.yml` line, YAML comments stripped first, so a step discussed in prose is
 *                  not a step. A line naming a test file is that file's runner.
 *   host suite     `host/package.json`'s `test` script compiles the globs `host/tsconfig.test.json` declares and runs
 *                  what `host/scripts/run-tests.mjs` discovers, so the globs are read from the tsconfig and the script
 *                  population from that module's own `discoverTestFiles`.
 *   csproj         a `*Tests.cs` runs when an `<IsTestProject>` project compiles it (default items, or an explicit
 *                  `<Compile Include="…">`) and a reachable `dotnet test`/`dotnet run` runs that project. A file the
 *                  Mod's game-free subset links from its one location into a second project is ONE file run on
 *                  purpose, and the `Link` row is what says so - not an exemption written here.
 *
 * WHAT IS RECORDED rather than fixed, in `tools/maintained-test-coverage-baseline.json` with a dated reason per code:
 * the orphans and the two-owner files that exist today, because wiring a package's suite or deleting a duplicate script
 * is its owner's change. Both are red on sight for a file that is not recorded, and a record whose file has since been
 * wired fails as `baseline_stale_entry` - the ledger is a ratchet, never an allow-list.
 *
 * ZERO POPULATION BLOCKS. "maintained test files examined 0" is a reader that lost the tree, not a tree without tests.
 *
 * Usage:
 *   node gates/meta/check-maintained-test-coverage.mjs              # 0 clean / 1 findings / 2 blocked
 *   node gates/meta/check-maintained-test-coverage.mjs --json       # the whole reading
 *   node gates/meta/check-maintained-test-coverage.mjs --root <dir>
 *   node gates/meta/check-maintained-test-coverage.mjs --update     # re-record the ledger
 *
 * red-proof: inject  a `tests/orphan.test.mjs` no script or workflow names -> `test_file_orphan`; a `test:orphan` script
 *   naming one file while no CI entry invokes that script -> `test_file_runner_unreachable`; one falsifier named by two
 *   reachable scripts -> `test_file_runner_ambiguous`; a `*Tests.cs` outside every test project ->
 *   `test_file_not_compiled`; `from "bun:test"` in a `host/src` test -> `host_test_imports_bun`;
 *   `import { x } from "./producer.ts"` -> `host_test_relative_source_import`; a root with no test file exits 2
 *   (gates/meta/check-maintained-test-coverage.test.mjs).
 */

// source-invariant: whether a test file is reached is a fact about package.json scripts, workflow steps and project files - three manifests no compiler relates to each other.
// source-expiry: when the test runner derives its own population from one manifest and refuses to start on a file it would not run.
export const gateDeclaration = {
  id: "check-maintained-test-coverage",
  domain: "meta",
  tier: "l1",
  kind: "totality",
};

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { rootFromArgv, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { csharpTestFiles, maintainedTestFiles } from "../../tools/lib/maintained-test-population.mjs";
import {
  judgeQualityReading,
  readQualityLedger,
  reportQualityReading,
  writeQualityLedger,
} from "../../tools/lib/test-quality-ledger.mjs";
import { corpusMembers } from "../../tools/run-tool-test-corpus.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASELINE_PATH = "tools/maintained-test-coverage-baseline.json";
const WORKFLOW_DIRECTORY = ".github/workflows";

/** What each recorded code's debt means, stated once so the ledger carries a reason beside every class. */
const LEDGER_REASONS = Object.freeze({
  test_file_orphan:
    "no workflow step, root script or package script names the file, so only a human ever runs it; wiring it is its package owner's change",
  test_file_runner_ambiguous:
    "two reachable runners name the same file, so it runs twice per push and the two lists drift apart; deleting one of them is its owner's change",
  test_file_runner_unreachable:
    "the file's only runner is a script no workflow step and no reachable script invokes, so the run exists in package.json and happens nowhere; wiring it is that package's change",
  test_file_not_compiled:
    "the file is named like a test and no <IsTestProject> project compiles it, so no dotnet test can run it; compiling or deleting it is the Mod owner's change",
});

const EXIT_STATUS = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

/** Directories that hold build output, dependencies or the mounted design repository rather than sources. */
const SKIPPED_DIRECTORY_NAMES = new Set([
  "node_modules",
  "bin",
  "obj",
  "dist",
  "dist-test",
  ".git",
  "design",
  "vendor",
]);

/** A repo-relative file a command names: segments, an extension, no whitespace, but a `*` glob allowed. */
const COMMAND_PATH = /^[\w.@*-]+(?:\/[\w.@*-]+)+$/u;

/** The aggregate runner whose derived member list makes a `test:` script reachable. */
const CORPUS_DRIVER = "tools/run-tool-test-corpus.mjs";

/** The Host suite's own configuration: the compile globs, and the script-test root the runner walks. */
const HOST_TS_CONFIG = "host/tsconfig.test.json";
const HOST_SCRIPT_TESTS_DIRECTORY = "host/scripts";
const HOST_SCRIPT_TEST_SUFFIX = ".test.mjs";

/** The scope the two import rules judge: the Host sources the compiled suite loads. */
const HOST_TEST_SCOPE = /^host\/src\/.*\.test\.ts$/u;

/** What a Host test must not import. */
const BUN_TEST_MODULE = "bun:test";

const textOf = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** A YAML comment is a `#` at line start or after whitespace; a step discussed in prose is not a step. */
export function stripYamlComments(text) {
  return text
    .split("\n")
    .map((line) => (/^\s*#/u.test(line) ? "" : line.replace(/\s#.*$/u, "")))
    .join("\n");
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * One path glob as a regular expression: `**` spans directories, `*` and `?` stay inside one, and a `**\/` may match
 * no directory at all - which is how `src/**\/*.ts` also covers `src/a.test.ts`.
 */
export function globToRegExp(pattern) {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*") {
      if (pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else source += ".*";
      } else source += "[^/]*";
      continue;
    }
    if (character === "?") {
      source += "[^/]";
      continue;
    }
    source += escapeRegex(character);
  }
  return new RegExp(`^${source}$`, "u");
}

/**
 * Whether a command token covers a repo-relative file: the same path, or a glob that matches it.
 *
 * A workspace package's script names its neighbours relative to its OWN directory (`tests/i18n.test.mjs`), so the
 * token is resolved against that directory first. Read as repository-relative, 47 of `dialogue-web`'s suites looked
 * like orphans while `dialogue-web/package.json` named every one of them.
 */
export function tokenCoversFile(token, file, base = "", { directory = false } = {}) {
  const cleaned = token.replace(/^["'`]+|["'`;|&]+$/gu, "").replace(/^\.\//u, "");
  // A bare directory name (`gates`) is not a path by `COMMAND_PATH`'s rule - it requires a separator - so the caller that
  // said a directory is possible gets it accepted here, and every other caller keeps the stricter test.
  if (cleaned === "" || (!COMMAND_PATH.test(cleaned) && !(directory && /^[\w.@*-]+$/u.test(cleaned)))) return false;
  for (const candidate of base === "" || cleaned.startsWith(base) ? [cleaned] : [cleaned, `${base}${cleaned}`]) {
    if (candidate.includes("*")) {
      if (globToRegExp(candidate).test(file)) return true;
      continue;
    }
    if (candidate === file) return true;
    // A DIRECTORY token covers the files beneath it, but only where the caller says a directory is possible: the audit's
    // population resolver asks for it on ONE explicit command (`bun test tools/lib`, `bun test gates`), while the coverage
    // gate's own branches never do - a workflow line mentions directories as arguments and in comments, and letting those
    // expand made 1,108 files look doubly claimed.
    if (directory && !/\.[a-z]+$/u.test(candidate) && file.startsWith(`${candidate}/`)) return true;
  }
  return false;
}

/** The repo-relative file tokens a shell command names. */
function commandPaths(command) {
  return command.split(/[\s"'`]+/u).filter((token) => token !== "");
}

/**
 * The directories this workspace declares as its members, from `pnpm-workspace.yaml` or `package.json`'s `workspaces`.
 *
 * The declaration is the authority for two reasons: a `package.json` found anywhere else is not this workspace's, and a
 * walk of the whole tree finds thousands of them inside `.worktrees/`, `ref/` and the subagent artifact drawers - which
 * is how a first draft of this gate read `scripts examined 7656` for a workspace that has 657.
 */
/** The patterns a \`pnpm-workspace.yaml\` declares under \`packages:\`, or none when it declares no such block. */
function declaredWorkspacePatterns(yaml) {
  if (yaml === null) return [];
  const patterns = [];
  let inPackages = false;
  for (const line of yaml.split("\n")) {
    if (/^packages:\s*$/u.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const entry = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/u.exec(line);
    if (entry !== null) {
      patterns.push(entry[1].trim());
      continue;
    }
    if (/^\S/u.test(line)) inPackages = false;
  }
  return patterns;
}

export function workspaceMembers(root) {
  const patterns = declaredWorkspacePatterns(textOf(join(root, "pnpm-workspace.yaml")));
  if (patterns.length === 0) {
    const manifest = textOf(join(root, "package.json"));
    if (manifest === null) return ["."];
    const declared = JSON.parse(manifest).workspaces;
    if (Array.isArray(declared))
      for (const pattern of declared) if (typeof pattern === "string") patterns.push(pattern);
  }
  const members = new Set(["."]);
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) continue;
    const cleaned = pattern.replace(/\/+$/u, "");
    if (!cleaned.includes("*")) {
      members.add(cleaned);
      continue;
    }
    const base = cleaned.replace(/\/\*+$/u, "");
    let entries = [];
    try {
      entries = readdirSync(join(root, base), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries)
      if (entry.isDirectory() && !SKIPPED_DIRECTORY_NAMES.has(entry.name) && !entry.name.startsWith("."))
        members.add(`${base}/${entry.name}`);
  }
  return [...members].sort();
}

/**
 * Every workspace member that declares scripts: its directory, its declared name and its scripts.
 *
 * Derived from the workspace declaration rather than by walking the tree, so a checkout with worktrees, a decompiled
 * reference tree and subagent artifact directories reads the same population a fresh clone does.
 */
export function workspacePackages(root) {
  const packages = [];
  for (const member of workspaceMembers(root)) {
    const source = textOf(join(root, member === "." ? "" : member, "package.json"));
    if (source === null) continue;
    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch {
      continue;
    }
    if (parsed.scripts === undefined || parsed.scripts === null || typeof parsed.scripts !== "object") continue;
    packages.push({
      directory: member,
      name: typeof parsed.name === "string" ? parsed.name : null,
      scripts: parsed.scripts,
    });
  }
  return packages;
}

/** Every workflow file's text, comments stripped, as one blob: the entry points CI actually has. */
export function workflowEntryText(root) {
  const directory = join(root, WORKFLOW_DIRECTORY);
  let names;
  try {
    names = readdirSync(directory)
      .filter((name) => name.endsWith(".yml"))
      .sort();
  } catch {
    return "";
  }
  return names.map((name) => stripYamlComments(readFileSync(join(directory, name), "utf8"))).join("\n");
}

/** The scripts the aggregate corpus runner takes, derived by that runner rather than restated here. */
function corpusMemberNames() {
  try {
    return new Set(corpusMembers().members.map((member) => member.name));
  } catch {
    return new Set();
  }
}

/**
 * Every script with the spellings that invoke it, the subset a CI entry reaches, and the text that reached each one.
 *
 * The closure is over the script graph, seeded by the workflows. The aggregate runner is the one exception to "a script
 * reaches another by naming it": its members are derived from `package.json` by the same rule that runner applies, so a
 * gate falsifier added to a `test:` script deadline is reachable through `test:tool-corpus` without a second list.
 */
export function reachableScripts({ packages, entryText }) {
  const invocations = new Map();
  for (const pkg of packages)
    for (const [name, command] of Object.entries(pkg.scripts)) {
      const spellings = new Set([name]);
      if (pkg.name !== null) spellings.add(`--filter ${pkg.name} ${name}`);
      if (pkg.directory !== ".") spellings.add(`--dir ${pkg.directory} ${name}`);
      invocations.set(`${pkg.directory}:${name}`, { package: pkg, name, command, spellings });
    }
  const members = corpusMemberNames();
  const reachable = new Map();
  /** A command that can invoke a script, with the workspace member it runs in: a bare name means that member's script. */
  const texts = [{ directory: ".", text: entryText }];
  const mentions = (invocation) =>
    texts.some((entry) =>
      [...invocation.spellings].some(
        (spelling) =>
          (spelling === invocation.name ? entry.directory === invocation.package.directory : true) &&
          new RegExp(`(?:^|[^\\w:-])${escapeRegex(spelling)}(?:[^\\w:-]|$)`, "u").test(entry.text),
      ),
    );
  /** Admit every script one of the texts already read names, and record its command as a text to read next. */
  const admitMentioned = () => {
    let admitted = 0;
    for (const [key, invocation] of invocations) {
      if (reachable.has(key) || !mentions(invocation)) continue;
      reachable.set(
        key,
        invocation.package.directory === "."
          ? `scripts.${invocation.name}`
          : `${invocation.package.directory}:${invocation.name}`,
      );
      texts.push({ directory: invocation.package.directory, text: invocation.command });
      admitted += 1;
    }
    return admitted;
  };
  /** The aggregate runner's members, derived by the rule that runner applies rather than listed here. */
  const admitCorpusMembers = () => {
    let admitted = 0;
    for (const [key, invocation] of invocations) {
      if (!(reachable.has(key) && invocation.command.includes(CORPUS_DRIVER))) continue;
      for (const member of members) {
        const memberKey = `.:${member}`;
        if (reachable.has(memberKey) || !invocations.has(memberKey)) continue;
        reachable.set(memberKey, `scripts.${member}`);
        texts.push({ directory: ".", text: invocations.get(memberKey).command });
        admitted += 1;
      }
    }
    return admitted;
  };
  // Both expansions run to a fixed point: a script admitted by one can name a script the other admits.
  let admitted = 1;
  while (admitted > 0) admitted = admitMentioned() + admitCorpusMembers();
  return { invocations, reachable };
}

/** The Host's compile globs, as `host/tsconfig.test.json` spells them, anchored at the repository root. */
export function hostSuiteGlobs(root) {
  const source = textOf(join(root, HOST_TS_CONFIG));
  if (source === null) return [];
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    return [];
  }
  const include = Array.isArray(parsed.include) ? parsed.include : [];
  return include
    .filter((entry) => typeof entry === "string")
    .map((entry) => globToRegExp(`host/${entry.replace(/^\.\//u, "")}`));
}

/** Whether the Host's own `test` script is one a workflow step or a reachable script invokes. */
function hostSuiteReachable({ invocations, reachable }) {
  for (const [key, invocation] of invocations)
    if (invocation.package.directory === "host" && invocation.name === "test") return reachable.has(key);
  return false;
}

/** The Host script suite's population, through the module that discovers it. */
export async function hostScriptTestFiles(root) {
  const relativeOf = (file) =>
    relative(root, file)
      .split(/[\\/]+/u)
      .join("/");
  try {
    const runner = await import("../../host/scripts/run-tests.mjs");
    const files = await runner.discoverTestFiles(join(root, HOST_SCRIPT_TESTS_DIRECTORY), HOST_SCRIPT_TEST_SUFFIX);
    return new Set(files.map(relativeOf));
  } catch {
    return new Set();
  }
}

/**
 * Every `.csproj` under the directories the C# test population lives in: whether it is a test project, the files it
 * compiles, and whether a reachable command runs it. An explicit `<Compile Include>` row keeps its `Link` state, because
 * a linked row is the Mod's spelling of "this file is compiled here from its one location" - the game-free subset's whole
 * mechanism.
 */
export function csharpProjects({ root, directories, entryText, invocations, reachable }) {
  const projects = [];
  const walk = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORY_NAMES.has(entry.name)) walk(join(directory, entry.name));
        continue;
      }
      if (!entry.name.endsWith(".csproj")) continue;
      const absolute = join(directory, entry.name);
      const text = readFileSync(absolute, "utf8");
      const projectDirectory = relative(root, directory)
        .split(/[\\/]+/u)
        .join("/");
      const explicit = [...text.matchAll(/<Compile\b([^>]*)>/gu)]
        .map((match) => {
          const attributes = match[1];
          const include = /Include="([^"]+)"/u.exec(attributes);
          if (include === null) return null;
          const path = relative(root, resolve(directory, include[1].replace(/\\/gu, "/")))
            .split(/[\\/]+/u)
            .join("/");
          return path.endsWith(".cs") ? { path, linked: /Link="/u.test(attributes) } : null;
        })
        .filter((row) => row !== null);
      projects.push({
        file: relative(root, absolute)
          .split(/[\\/]+/u)
          .join("/"),
        directory: projectDirectory,
        testProject: /<IsTestProject>true<\/IsTestProject>/u.test(text),
        defaultItems: !/<EnableDefaultCompileItems>false<\/EnableDefaultCompileItems>/u.test(text),
        explicit,
      });
    }
  };
  for (const directory of directories) walk(join(root, directory));

  const reachableCommands = [];
  for (const [key, invocation] of invocations) if (reachable.has(key)) reachableCommands.push(invocation.command);
  const driverTexts = [];
  for (const token of new Set(entryText.split(/[\s"'`]+/u)))
    if (token.endsWith(".mjs") || token.endsWith(".js")) {
      const source = textOf(join(root, token));
      if (source !== null && /\bdotnet\b/u.test(source)) driverTexts.push(source);
    }
  const runs = (project) => {
    const spellings = [project.file, project.file.replace(/\.csproj$/u, "")];
    const names = (text) => spellings.some((spelling) => text.includes(spelling));
    if (reachableCommands.some(names)) return true;
    if (driverTexts.some(names)) return true;
    return names(entryText);
  };
  for (const project of projects) project.reachable = runs(project);
  return projects;
}

/** Whether one project compiles a `.cs` file: an explicit row names it, or default items walk its own directory. */
export function projectCompiles(project, file) {
  const explicit = project.explicit.find((row) => row.path === file);
  if (explicit !== undefined) return { compiled: true, linked: explicit.linked };
  if (!project.defaultItems) return { compiled: false, linked: false };
  if (project.directory === ".") return { compiled: true, linked: false };
  return { compiled: file.startsWith(`${project.directory}/`), linked: false };
}

/** The import findings for one Host test: what the compiled suite cannot resolve. */
export function hostImportFindings({ file, source }) {
  const findings = [];
  const code = withoutComments(source);
  for (const match of code.matchAll(/\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gmu)) {
    const specifier = match[1] ?? match[2];
    if (specifier === undefined) continue;
    if (specifier === BUN_TEST_MODULE) {
      findings.push({
        code: "host_test_imports_bun",
        key: `host_test_imports_bun::${file}`,
        file,
        detail: `${file} imports "${BUN_TEST_MODULE}", which the compiled Host suite cannot resolve`,
      });
      continue;
    }
    if (!(specifier.startsWith(".") && /\.(?:ts|tsx|mts|cts)$/u.test(specifier))) continue;
    findings.push({
      code: "host_test_relative_source_import",
      key: `host_test_relative_source_import::${file}::${specifier}`,
      file,
      detail: `${file} imports "${specifier}", and the emitted JavaScript cannot resolve a TypeScript specifier`,
    });
  }
  return findings;
}

/**
 * The two runners that NAME a file: a script whose command spells its path, and a workflow line that does.
 *
 * Separate from the derivation because both are one rule over two corpora - the script graph and the workflow entry -
 * and a reader asking "who names this file" should not have to hold the other four claim rules at the same time.
 */
function claimNamedRunners({ population, invocations, reachable, entryText, claim }) {
  for (const [key, invocation] of invocations) {
    const paths = commandPaths(invocation.command);
    if (paths.length === 0) continue;
    const base = invocation.package.directory === "." ? "" : `${invocation.package.directory}/`;
    // A command that is EXACTLY a test-runner invocation of one directory names the population that directory holds.
    const directoryPopulation = /^(?:bun test|node --test|vitest run)\s+(\S+)$/u.exec(invocation.command.trim());
    const runner = {
      id:
        reachable.get(key) ??
        (invocation.package.directory === "."
          ? `scripts.${invocation.name}`
          : `${invocation.package.directory}:${invocation.name}`),
      kind: "script",
      reachable: reachable.has(key),
    };
    for (const { file } of population)
      if (directoryPopulation !== null && !/\.[a-z]+$/u.test(directoryPopulation[1])) {
        const directory = directoryPopulation[1].replace(/^["'`]+|["'`]+$/gu, "").replace(/^\.\//u, "");
        if (!directory.includes("*") && file.startsWith(`${directory}/`)) claim(file, runner);
      } else if (paths.some((token) => tokenCoversFile(token, file, base))) claim(file, runner);
  }
  for (const { file } of population)
    if (commandPaths(entryText).some((token) => tokenCoversFile(token, file)))
      claim(file, { id: "workflow-step", kind: "workflow", reachable: true });
}

/**
 * The whole reading: the population, the runners each member has, and the findings.
 *
 * No execution: `examined` is the population the coverage rule judged, and every file lands in exactly one bucket -
 * claimed by one runner, claimed by several, or claimed by none - so the printed counts add up.
 */
export async function deriveMaintainedTestCoverage({ root = REPOSITORY_ROOT } = {}) {
  const packages = workspacePackages(root);
  const entryText = workflowEntryText(root);
  const { invocations, reachable } = reachableScripts({ packages, entryText });
  const population = maintainedTestFiles({ root });
  const unreadable = [];
  const findings = [];
  const claimed = new Map();
  const claim = (file, runner) => {
    const list = claimed.get(file) ?? [];
    if (!list.some((entry) => entry.id === runner.id)) list.push(runner);
    claimed.set(file, list);
  };

  claimNamedRunners({ population, invocations, reachable, entryText, claim });

  // 3. The Host's compiled and script suites, whose populations their own configuration derives.
  const globs = hostSuiteGlobs(root);
  const scriptTests = await hostScriptTestFiles(root);
  const hostReachable = hostSuiteReachable({ invocations, reachable });
  for (const { file } of population) {
    if (globToRegExp("host/src/**/*.test.ts").test(file) && globs.some((glob) => glob.test(file)))
      claim(file, { id: "host-suite", kind: "host-suite", reachable: hostReachable });
    if (scriptTests.has(file)) claim(file, { id: "host-script-suite", kind: "host-suite", reachable: hostReachable });
  }

  // 4. A C# file an `<IsTestProject>` project compiles, run by whatever reachable `dotnet test` runs that project.
  const csharpFiles = csharpTestFiles({ root });
  const csharpDirectories = [
    ...new Set(population.filter((entry) => csharpFiles.includes(entry.file)).map((entry) => entry.scope.directory)),
  ];
  const projects = csharpProjects({ root, directories: csharpDirectories, entryText, invocations, reachable });
  const testProjects = projects.filter((project) => project.testProject);
  for (const file of csharpFiles) {
    const compiling = testProjects
      .map((project) => ({ project, ...projectCompiles(project, file) }))
      .filter((entry) => entry.compiled);
    if (compiling.length === 0) {
      findings.push({
        code: "test_file_not_compiled",
        key: `test_file_not_compiled::${file}`,
        file,
        detail: `${file} is named like a test, and no <IsTestProject> project compiles it, so no dotnet test runs it`,
      });
      continue;
    }
    for (const entry of compiling)
      claim(file, {
        id: `csproj:${entry.project.file}`,
        kind: "csproj",
        reachable: entry.project.reachable,
        sharedLink: entry.linked,
      });
  }

  // 5. A Host test the compiled suite would load and the emitted JavaScript cannot resolve.
  for (const { file } of population) {
    if (!HOST_TEST_SCOPE.test(file)) continue;
    const source = textOf(join(root, file));
    if (source === null) {
      unreadable.push(file);
      continue;
    }
    findings.push(...hostImportFindings({ file, source }));
  }

  // 6. The verdict per file: no runner, no reachable runner, or several runners that are not one shared suite.
  const uncompiled = new Set(
    findings.filter((entry) => entry.code === "test_file_not_compiled").map((entry) => entry.file),
  );
  for (const { file, scope } of population) {
    if (uncompiled.has(file)) continue;
    const runners = claimed.get(file) ?? [];
    if (runners.length === 0) {
      findings.push({
        code: "test_file_orphan",
        key: `test_file_orphan::${file}`,
        file,
        detail: `${file} (${scope.id}) has no runner: no workflow step, root script or package script names it`,
      });
      continue;
    }
    const reachableRunners = runners.filter((runner) => runner.reachable);
    if (reachableRunners.length === 0) {
      findings.push({
        code: "test_file_runner_unreachable",
        key: `test_file_runner_unreachable::${file}::${runners.map((runner) => runner.id).join(",")}`,
        file,
        detail: `${file} is named only by ${runners.map((runner) => runner.id).join(", ")}, which no CI entry invokes`,
      });
      continue;
    }
    const independent = (ids) => {
      const scriptOf = (id) =>
        /^scripts\.(?:test|suite):/u.test(id) ? id.replace(/^scripts\.(?:test|suite):/u, "") : null;
      return ids.filter((id) => {
        const name = scriptOf(id);
        if (name === null) return true;
        return !ids.some((other) => {
          if (other === id) return false;
          const otherName = scriptOf(other);
          const command = otherName === null ? "" : (invocations.get(`.:${otherName}`)?.command ?? "");
          return command.includes(name);
        });
      });
    };
    const distinct = independent([...new Set(reachableRunners.map((runner) => runner.id))]);
    const linkedShare = runners.filter((runner) => runner.sharedLink === true).length;
    if (distinct.length > 1 && linkedShare === 0)
      findings.push({
        code: "test_file_runner_ambiguous",
        key: `test_file_runner_ambiguous::${file}::${distinct.join(",")}`,
        file,
        detail: `${file} is run by ${distinct.join(", ")}`,
      });
  }

  return {
    examined: population.length,
    population: population.map((entry) => ({
      ...entry,
      runners: (claimed.get(entry.file) ?? []).map((runner) => runner.id),
    })),
    scopes: Object.fromEntries(
      [...new Set(population.map((entry) => entry.scope.id))].map((id) => [
        id,
        population.filter((entry) => entry.scope.id === id).length,
      ]),
    ),
    scripts: {
      examined: invocations.size,
      reachable: reachable.size,
      unreachable: invocations.size - reachable.size,
    },
    projects: projects.map((project) => ({
      file: project.file,
      testProject: project.testProject,
      reachable: project.reachable,
    })),
    workflowLines: entryText.trim() === "" ? 0 : entryText.split("\n").length,
    unreadable,
    findings: [
      ...findings,
      ...unreadable.map((file) => ({
        code: "host_test_import_unreadable",
        key: `host_test_import_unreadable::${file}`,
        file,
        detail: `${file} could not be read, so its imports were not judged`,
      })),
    ],
  };
}

/** The verdict, from the reading and the ledger. */
export function evaluateMaintainedTestCoverage({ reading, ledger }) {
  return judgeQualityReading({ reading, ledger });
}

function report(reading, verdict, ledger) {
  reportQualityReading({
    population: `maintained test files examined ${reading.examined} over ${Object.keys(reading.scopes).length} scopes`,
    reading,
    verdict,
    ledger,
  });
}

async function main(argv) {
  const root = rootFromArgv(argv, REPOSITORY_ROOT);
  const reading = await deriveMaintainedTestCoverage({ root });
  if (reading.examined === 0) {
    process.stdout.write(`maintained test files examined 0 in ${root}, so nothing can be judged\n`);
    process.stdout.write(
      `${JSON.stringify({ gate: gateDeclaration.id, status: "blocked", examined: 0, findings: ["maintained_test_population_empty"] })}\n`,
    );
    process.stderr.write(
      "maintained_test_coverage_blocked:no_test_file_found: the maintained scopes produced no test file, so a green " +
        "run would describe a tree that was never read\n",
    );
    return EXIT_STATUS.blocked;
  }
  const ledger = readQualityLedger(root, BASELINE_PATH);
  if (argv.includes("--update")) {
    const written = writeQualityLedger(join(root, BASELINE_PATH), {
      dated: new Date().toISOString().slice(0, 10),
      note: "Maintained test files whose runner is missing or duplicated, measured at this commit. A record of debt, not an acceptance of it: delete an entry by wiring or de-duplicating the file, never by recording more.",
      reasons: LEDGER_REASONS,
      recorded: reading.findings
        .filter(
          (entry) =>
            entry.code === "test_file_orphan" ||
            entry.code === "test_file_runner_ambiguous" ||
            entry.code === "test_file_runner_unreachable" ||
            entry.code === "test_file_not_compiled",
        )
        .map((entry) => entry.key),
    });
    process.stdout.write(`maintained_test_coverage_baseline_recorded entries=${written} into ${BASELINE_PATH}\n`);
    return EXIT_STATUS.passed;
  }
  const verdict = evaluateMaintainedTestCoverage({ reading, ledger });
  if (argv.includes("--json"))
    for (const finding of verdict.findings)
      process.stderr.write(`${finding.code}:${finding.file}: ${finding.detail}\n`);
  else report(reading, verdict, ledger);
  process.stdout.write(
    `${JSON.stringify({
      gate: gateDeclaration.id,
      status: verdict.status,
      examined: reading.examined,
      scopes: reading.scopes,
      scripts: reading.scripts,
      projects: reading.projects.filter((project) => project.testProject).length,
      workflowLines: reading.workflowLines,
      unreadable: reading.unreadable.length,
      held: verdict.held,
      ledger: ledger.recorded.size,
      findings: verdict.findings.map((entry) => `${entry.code}:${entry.file}`),
    })}\n`,
  );
  return EXIT_STATUS[verdict.status];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));

/**
 * WHICH of a commit's own tests must run, derived from the commit's own file list.
 *
 * WHY THIS FILE EXISTS. `gates/arch/check-head-build.mjs` asks whether a COMMIT compiles, because `prelive`'s L2 build
 * and `pnpm typecheck` both read the working tree. It answered that question for two languages and never asked the next
 * one: measured 2026-11-25 at `cc3469a8`, both layers passed (`host=0 mod=0 errors=0`) while the commit's own
 * `host/src/hello-ack-refusal-naming.test.ts` was red on the commit's own bytes - 1 of its 2 tests passed - and the first
 * reading that noticed was a game launch. A commit that compiles is not a commit whose tests pass, and a test file's name
 * is not evidence that it runs: only running it is.
 *
 * THE POPULATION IS THE COMMIT'S FILE LIST, crossed with the tree it carries:
 *
 *   a changed test file      runs itself. `*.test.ts` and `*.test.mjs`/`*.test.js` alike, because a commit that touched a
 *                            test file has changed what that test says.
 *   a changed module         runs the tests NAMED for it beside it: `<stem>.test.ts`, `<stem>.private.test.ts`,
 *                            `<stem>.internal.test.ts` - one prefix rule, because those three spellings are this tree's
 *                            three ways of saying "the suite of this module".
 *   a changed TypeScript     runs the tests that IMPORT it. This is the rule that finds the historical red above: nothing
 *   module or fixture       is named after `protocol.ts`'s behaviour, and `hello-ack-refusal-naming.test.ts` is one of the
 *                           105 committed suites that import `./protocol.js`. A derived population without it would have
 *                           printed `population=1` for `cc3469a8` and passed - a green reading over the exact commit this
 *                           layer exists for.
 *   a changed `.cs` file     is named `head_tests_skipped:` with the reason there is no mapping: see `CSHARP_LIMIT`.
 *
 * AND A `node` TEST CAN NEED A BUILD OUTPUT NO COMPILER IN THIS RUNG SEES. `gates/arch/check-head-build.mjs` compiles the
 * commit's tests only when the population holds a `ts` test, and a bare worktree carries no `host/dist-test` - it is
 * gitignored (`.gitignore:43,118`), so it is in no commit. A `.test.mjs` that reaches a module loading `host/dist*` then
 * runs against a tree that has none. MEASURED `27e5889dd`: the only changed files were `.mjs`, the population was derived
 * without a compile, `tools/run-stardew-native-local-player-paired-companion-live-run.test.mjs` reached
 * `tools/lib/task-purpose.mjs` - which loads `host/dist-test/extensions/stardew/stardew-completion-contracts.js` on purpose,
 * lazily, from a path it holds in a constant - and the first day-loop case failed at 2 337 ms and then held the file
 * budget to 300 s. The reading that would have said so was never taken: a name for the suite says nothing about what the
 * suite loads.
 *
 *   `deriveArtifactNeed` walks the same relative specifiers from each `node` test and answers with the module that NAMES the
 *   artifact, so the need is derived rather than declared. `artifactReference` is the one spelling of "names it": a CODE
 *   line holding `host/dist` or `host/dist-test`, never a prose line - the headers of this very tree quote those paths, and
 *   a comment is not a load. `declaresHostArtifact` stays as the explicit escape hatch for a reach the walk cannot see
 *   (a path assembled at run time, a specifier this scan does not read), and a declaration the walk does NOT confirm is
 *   reported as stale: the line that outlives its reason is the other half of the same family.
 *
 * THE READING DOES NOT TELL A LOAD FROM A FRESHNESS PROBE, and that is the cost it accepts. `tools/lib/live-run-artifact-
 * freshness.mjs` stats `host/dist-test` and `gates/meta/check-ci-coverage.mjs` checks that CI runs it; neither loads a
 * compiled module, and both are derived as needing the artifact anyway. Telling those apart is the module's behaviour
 * rather than its text, and the two errors are not symmetric: guessing "needs it" wrongly costs one compile, guessing
 * "does not" wrongly is the 300 s hang above. MEASURED 2026-12-10 on this tree: 181 of its 815 `node` suites, in 278 ms,
 * and 119 of them through that one freshness module - so a `.mjs`-only commit over a suite that imports it pays a compile.
 *
 * THE WALK IS BOUNDED AND ITS BOUND IS A READING, not a silent truncation: `ARTIFACT_GRAPH_BUDGET` modules per derivation,
 * measured 2 613 for this tree's 1 381 tests on 2026-12-10, and a derivation that reaches the bound is blocked by the
 * caller instead of answered `reached by 0` - an unread graph is not an artifact-free one.
 *
 * THE LIMITS ARE STATED HERE RATHER THAN DISCOVERED LATER, and each is a boundary of what a FILE LIST can say:
 *
 *   * imports only. A suite that READS a changed file (`readFileSync("fixtures/x.json")`) instead of importing it is not
 *     derived. Following file reads would mean following arbitrary string arguments, which no static reading can do
 *     without running the test it is trying to select. The artifact walk below has the same limit and the same escape
 *     hatch: it follows `from "./x.js"`, `import("./x.js")` and a bare `import "./x.js"`, and a module that builds a
 *     `host/dist*` path without ever writing one down is reached only through a `needsHostArtifact` declaration. A bare
 *     `import "./x.js"` is read for both rules because it is the same fact as the other two: the suite loads that file.
 *   * declaration specifiers only, resolved relative (`./x.js` -> `x.ts`). A package specifier or an absolute path is not
 *     this tree's own file, so it names nothing to run.
 *   * the C# side has no mapping at all, and this is measured rather than assumed: `cc3469a8` changed
 *     `FarmhandActionDefinitions.cs` and added `ArgumentDescriptionFitsTheWireBoundTests.cs`, and no rule turns the first
 *     into the second - the suite is one `dotnet test` assembly per project, its files are named for the behaviour they
 *     pin (`ArgumentDescriptionFitsTheWireBound`), and the source's own name appears in none of them. A name-shaped guess
 *     would silently select nothing, so a `.cs` change is printed as `head_tests_skipped:` with that reason.
 *
 * NOTHING IS DERIVED FROM A WORKING TREE. The file list comes from `git diff-tree <rev>` and the bytes come from the
 * detached worktree `check-head-build` proved is the commit, so a lane's uncommitted test cannot enter the population.
 *
 * A DERIVATION THAT COULD NOT BE TAKEN IS NOT AN EMPTY ONE. `head_tests_population_underivable` (exit 2 at the caller) is
 * what a failed `git diff-tree` produces, and it is a different word from `population=0` - which is a real reading about
 * a commit that touched no test file at all.
 *
 * source-invariant: a relative import specifier in a test file is how this tree declares which module that suite covers,
 *   and it is the only artefact from which a commit's affected suites can be derived without running them.
 * source-expiry: when the TypeScript compiler's own program is the seam this gate reads (a `--listFiles`-style
 *   dependency reading per changed file), the specifier scan here is retired in favour of that authority.
 * source-invariant: a `host/dist*` path on a line of code is how a module declares the build output it loads, and it is
 *   the only artefact from which a suite's need for a compile can be derived without running the suite.
 * source-expiry: when this tree's build writes a machine-readable manifest of the artifacts a module loads (the runtime
 *   import graph `check-tools-host-import-exports` already reads instead of a text scan), the line scan here is retired.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The two ways this tree names a test file: the Host's compiled suite, and a `node --test` script. */
const TYPE_SCRIPT_TEST = /\.test\.ts$/u;
const NODE_TEST = /\.test\.(?:mjs|js)$/u;

/** Directories a walk must not enter: dependencies, build output, and the gitignored mounts this tree keeps. */
const UNWALKED = new Set(["node_modules", "vendor", "obj", "bin", "dist", "dist-test", "ref", ".git"]);

/** `from "./x.js"`, `import("./x.js")` and `import "./x.js"`: the three spellings by which a suite names a file of this tree. */
const RELATIVE_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.[^"']*)["']/gu;

/**
 * Why a changed `.cs` file runs no test here, in the words the reading prints. One constant, so the report line and this
 * module cannot describe the same absence two ways.
 */
export const CSHARP_LIMIT =
  "the C# suite is one `dotnet test` assembly per project and its files are named for the behaviour they pin, so no " +
  "mechanical name maps a changed `.cs` file to its `*Tests.cs`";

/** Does this path name a test this layer can run? */
export function isTestFile(path) {
  return TYPE_SCRIPT_TEST.test(path) || NODE_TEST.test(path);
}

/** How a test file is run: the Host's compiled suite, or `node --test` over the file itself. */
export function runnerOf(path) {
  if (TYPE_SCRIPT_TEST.test(path)) return "ts";
  if (NODE_TEST.test(path)) return "node";
  return null;
}

/** Every `*.test.ts` / `*.test.mjs` / `*.test.js` below `root`, as repo-relative paths with `/` separators. */
export function listTestFiles({ root }) {
  const found = [];
  const walk = (relative) => {
    const entries = readdirSync(relative === "" ? root : join(root, relative), { withFileTypes: true });
    for (const entry of entries) {
      const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!UNWALKED.has(entry.name)) walk(child);
      } else if (isTestFile(child)) found.push(child);
    }
  };
  walk("");
  return found.sort();
}

/**
 * The files a relative specifier names, in the order a resolver would try them: the literal path, then the TypeScript
 * source a `.js` specifier is written for - this tree compiles `import "./protocol.js"` from `protocol.ts`.
 */
export function specifierCandidates({ from, specifier }) {
  const segments = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") segments.pop();
    else segments.push(part);
  }
  const literal = segments.join("/");
  return literal.endsWith(".js") ? [literal, `${literal.slice(0, -".js".length)}.ts`] : [literal];
}

/** The relative specifiers one test file names. */
export function specifiersOf(source) {
  return [...source.matchAll(RELATIVE_SPECIFIER)].map((match) => match[1]);
}

/** The `<stem>.test.*` spellings a module's own suites carry, from one prefix rule rather than three list entries. */
export function siblingPattern(stem) {
  const escaped = stem.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`^${escaped}(?:\\.[A-Za-z0-9_-]+)*\\.test\\.(?:ts|mjs|js)$`, "u");
}

/** The directory a repo-relative path sits in: `""` at the root, so every other reading has one shape. */
const directoryOf = (path) => (path.includes("/") ? path.replace(/\/[^/]*$/u, "") : "");

/** The file name a repo-relative path ends in. */
const nameOf = (path) => {
  const directory = directoryOf(path);
  return directory === "" ? path : path.slice(directory.length + 1);
};

/** The tests named for a changed module, beside it. */
export function siblingTests({ changedPath, candidates }) {
  const directory = directoryOf(changedPath);
  const pattern = siblingPattern(nameOf(changedPath).replace(/\.[^.]*$/u, ""));
  return candidates.filter(
    (candidate) => candidate !== changedPath && directoryOf(candidate) === directory && pattern.test(nameOf(candidate)),
  );
}

/** The TypeScript suites of a commit, each with the relative specifiers it names: one read per file, done once. */
export function typeScriptSuites({ candidates, read }) {
  return candidates
    .filter((candidate) => TYPE_SCRIPT_TEST.test(candidate))
    .map((path) => ({ path, specifiers: specifiersOf(read(path) ?? "") }));
}

/** The suites that import a changed file, from the specifiers already read. */
export function importingTests({ changedPath, suites }) {
  return suites
    .filter((suite) =>
      suite.specifiers.some((specifier) => specifierCandidates({ from: suite.path, specifier }).includes(changedPath)),
    )
    .map((suite) => suite.path);
}

//
// The artifact half: which `node` tests need a build output no compiler in this rung decides to make
//

/**
 * A `host/dist*` path in a line of CODE: `host/dist`, `host/dist-test`, and whatever else a build writes under `host/dist`.
 *
 * Both names are gitignored (`.gitignore:39,118`), so neither is in a commit and a fresh worktree has neither. The leading
 * class keeps `myhost/dist` and `x.host/dist` out: this is a repository path, not a substring.
 */
export const HOST_ARTIFACT_REFERENCE = /(?:^|[^\w.$-])host\/dist(?:-test)?\//u;

/**
 * How many modules one derivation may read. MEASURED 2026-12-10: 2 049 modules expanded for this tree's 815 `node` suites,
 * in 278 ms. A walk that reaches the bound is `exhausted`, and the caller BLOCKS on it: an unread graph is not an
 * artifact-free one, so the bound is ten times the tree rather than the tree's own size.
 */
export const ARTIFACT_GRAPH_BUDGET = 20_000;

/** The declaration a test may write when it needs the artifact and this walk cannot see why. */
export const HOST_ARTIFACT_DECLARATION = "needsHostArtifact";

/**
 * The lines of `source` that are CODE rather than prose.
 *
 * A PROSE LINE IS NOT A LOAD, and this filter is the whole difference: the headers of this tree quote `host/dist-test` in
 * the sentence explaining why a fixture needs it, so a source-text scan that read them would report every module that
 * merely discusses the artifact - including a declaration's own comment, which would then confirm itself. Every line of
 * this repository's block comments starts with `*` and every line comment with `//`, so the three prefixes here are one
 * rule rather than a lexer. What it accepts as the cost: a trailing comment on a code line reads as a mention, which can
 * only ever ask for a compile that was not needed - never the other way.
 */
export function codeLines(source) {
  return (source ?? "").split("\n").filter((line) => {
    const trimmed = line.trimStart();
    return !(trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*"));
  });
}

/** Whether one test file declares that it loads a compiled Host module. A commented-out line is not a declaration. */
export function declaresHostArtifact(source) {
  const declaration = new RegExp(`^export\\s+const\\s+${HOST_ARTIFACT_DECLARATION}\\s*=\\s*true`, "u");
  return codeLines(source).some((line) => declaration.test(line.trimStart()));
}

/** The line of `source` that names a `host/dist*` path, or `null` when no code line does. */
export function artifactReference(source) {
  return codeLines(source).find((line) => HOST_ARTIFACT_REFERENCE.test(line)) ?? null;
}

/**
 * One tree's module graph, expanded once and answered from a worklist.
 *
 * `witness(path)` is the module that NAMES the artifact on `path`'s own import graph (itself included), or `null`.
 *
 * A CYCLIC GRAPH IS THE NORMAL CASE HERE AND A DEPTH-FIRST MEMO IS NOT SOUND ON IT. A module that answers `null` because
 * one of its imports was still being read says nothing about its own reach - the artifact may sit behind the branch that
 * was not read yet - and caching that answer is the under-report this reading exists to prevent. Refusing to cache it
 * instead re-walks every ring once per suite, which MEASURED 20 000 modules and 7 599 cycle hits for this tree and
 * exhausted the budget. So the walk keeps the reverse edges of everything it has expanded and answers from a worklist: a
 * node's own line decides first, a witness found below it lifts to whoever imports it, and a ring settles because the last
 * member to learn a witness passes it round. Every module is expanded once per derivation and every edge is walked once.
 */
export function artifactGraph({ read, budget = ARTIFACT_GRAPH_BUDGET }) {
  const sources = new Map();
  const witnesses = new Map();
  const parents = new Map();
  const pending = [];
  const readings = { modules: 0, exhausted: false };

  const sourceOf = (path) => {
    if (!sources.has(path)) sources.set(path, read(path));
    return sources.get(path);
  };

  /** Hand every witness found below a module up to the modules that import it, until nothing is left to hand up. */
  const propagate = () => {
    while (pending.length > 0) {
      const child = pending.pop();
      const witness = witnesses.get(child);
      if (witness === null || witness === undefined) continue;
      for (const parent of parents.get(child) ?? []) {
        if (witnesses.get(parent) !== null) continue;
        witnesses.set(parent, witness);
        pending.push(parent);
      }
    }
  };

  const expand = (start) => {
    const stack = [start];
    while (stack.length > 0) {
      const path = stack.pop();
      if (witnesses.has(path)) continue;
      const source = sourceOf(path);
      if (source === null || source === undefined) {
        witnesses.set(path, null);
        continue;
      }
      // A module the budget did not reach is left UNEXPANDED rather than answered `null`: the caller blocks on `exhausted`,
      // and an absent answer is the only one that cannot be mistaken for "this suite needs nothing".
      if (readings.modules >= budget) {
        readings.exhausted = true;
        continue;
      }
      readings.modules += 1;
      const own = artifactReference(source) === null ? null : path;
      witnesses.set(path, own);
      if (own !== null) pending.push(path);
      for (const specifier of specifiersOf(source)) {
        for (const candidate of specifierCandidates({ from: path, specifier })) {
          let importers = parents.get(candidate);
          if (importers === undefined) {
            importers = new Set();
            parents.set(candidate, importers);
          }
          importers.add(path);
          // A module that was expanded BEFORE this one already knows its answer and will never re-announce it, so the edge
          // that has just been recorded is what puts it back on the worklist. Without this, a witness found early only
          // ever lifts into the modules expanded before it, and every later importer of it stays `null`.
          const known = witnesses.get(candidate);
          if (known !== null && known !== undefined) pending.push(candidate);
          if (!witnesses.has(candidate)) stack.push(candidate);
        }
      }
    }
    propagate();
  };

  return {
    witness: (path) => {
      expand(path);
      return witnesses.get(path) ?? null;
    },
    source: sourceOf,
    readings,
  };
}

/**
 * Which of these `node` tests need the artifact, which declare it, and which declare a need the graph does not confirm.
 *
 * `ts` tests are not asked: `check-head-build` compiles them by construction, so the question only has an answer to give
 * for a `.test.mjs`. Every test is asked once, and the graph is shared across them.
 */
export function deriveArtifactNeed({ tests, read, budget = ARTIFACT_GRAPH_BUDGET }) {
  const graph = artifactGraph({ read, budget });
  const reached = [];
  const declared = [];
  const stale = [];
  for (const test of tests) {
    const path = typeof test === "string" ? test : test.path;
    const witnessPath = graph.witness(path);
    if (witnessPath !== null) reached.push({ path, witness: witnessPath });
    if (!declaresHostArtifact(graph.source(path))) continue;
    declared.push(path);
    if (witnessPath === null) stale.push(path);
  }
  return {
    examined: tests.length,
    reached,
    declared,
    stale,
    modules: graph.readings.modules,
    exhausted: graph.readings.exhausted,
  };
}

/**
 * The derivation. `changedPaths` is the commit's own file list, `listTests()` the tests the commit carries, and `read()`
 * a file of the commit - so one call answers "which of this commit's tests must run, and what could not be mapped".
 */
export function deriveHeadTestPopulation({ changedPaths, listTests, read }) {
  const candidates = listTests();
  const suites = typeScriptSuites({ candidates, read });
  const chosen = new Set();
  const unmapped = [];
  for (const changedPath of changedPaths) {
    if (isTestFile(changedPath)) {
      if (candidates.includes(changedPath)) chosen.add(changedPath);
      continue;
    }
    for (const test of siblingTests({ changedPath, candidates })) chosen.add(test);
    // A changed file any suite IMPORTS is a file that suite reads, whether it is a module or a fixture: the specifier is
    // the only declaration of that dependency a file list can be crossed with.
    for (const test of importingTests({ changedPath, suites })) chosen.add(test);
    if (changedPath.endsWith(".cs")) unmapped.push({ path: changedPath, reason: CSHARP_LIMIT });
  }
  return {
    examined: changedPaths.length,
    tests: [...chosen].sort().map((path) => ({ path, runner: runnerOf(path) })),
    unmapped,
  };
}

/** The files one commit touched, from `git`'s own answer, or the reason it could not be read. */
export function commitChangedPaths({ git, rev }) {
  const outcome = git([
    "diff-tree",
    "-r",
    "--no-commit-id",
    "--name-only",
    "--no-renames",
    "--root",
    "-m",
    "--first-parent",
    `${rev}^{commit}`,
  ]);
  const paths = outcome.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (outcome.status !== 0)
    return {
      blocked: {
        code: "head_tests_population_underivable",
        detail: `${rev}: \`git diff-tree\` exited ${outcome.status} (${(outcome.stderr || outcome.stdout).trim().slice(0, 200)})`,
      },
    };
  // A commit that touched nothing is a reading; a commit whose file list git could not produce is not. `-m --first-parent`
  // makes a merge answer with its own diff against the first parent, so an empty list is a real empty commit.
  return { paths };
}

/** One file of the commit, or `null` when it is not readable there. */
export function readCommitFile({ worktree, path }) {
  try {
    return readFileSync(join(worktree, path), "utf8");
  } catch {
    return null;
  }
}

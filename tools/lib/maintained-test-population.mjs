/**
 * The maintained test population, spelled once, for the five test-quality gates that judge it.
 *
 * WHY ONE MODULE. Five gates ask "which test files does this repository maintain" - the coverage gate for every one of
 * them, the two substance gates for the C# and Host halves, the fixture-authority gate for the same two halves, and the
 * await-deadline gate for the scopes that can wait on a listener. Spelled in each, one gate learning a suffix the other
 * four do not is a population that shrinks without a symptom: the reading stays green over a smaller set, which is the
 * shape this repository keeps paying for. The set below is therefore the authority, and each gate's own file says which
 * subset of it it reads.
 *
 * WHAT IS IN IT, and nothing else. `gates/**` and `tools/lib/` hold the gates' own falsifiers; `host/src` and
 * `host/scripts` hold the Host suites the compiled and script phases discover; `dialogue-web/tests` holds the frontend
 * unit and journey suites; `packages/<name>/tests` and `integrations/stardew/tests` hold the workspace package and Mod
 * suites. A one-off probe loose under `tools/` is deliberately NOT here: this repository's `tools/` root is a drawer of
 * hand-run scripts, and a quality gate that judged them would either fail on scratch work or force it into a test shape
 * nobody runs.
 *
 * A TEST FILE IS ONE OF TWO SHAPES: a TypeScript/JavaScript file whose name carries a `.test.` segment (`.test.mjs`,
 * `.test.ts`, `.test.cjs`, ...) or a C# file whose name ends in `Tests.cs`. Both are name rules on purpose - a file the
 * repository does not name as a test is not one - and every consumer counts the population it derived so that a rule
 * that stopped matching prints `examined 0` rather than a pass.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** Directories that hold build output or dependencies rather than sources. */
const SKIPPED_DIRECTORY_NAMES = new Set(["node_modules", "bin", "obj", "dist", "dist-test", ".git"]);

/** A script test's name: `.test.` before the extension, whatever the module flavour. */
const SCRIPT_TEST_FILE_NAME = /\.test\.[cm]?[jt]sx?$/u;

/** A C# test's name: the `Tests.cs` suffix xUnit projects are written with. */
const CSHARP_TEST_FILE_NAME = /Tests\.cs$/u;

/**
 * The maintained scopes. `directory` is repo-relative; `pick` decides which of the two name rules a file in it may
 * carry. `runner` names how a file in the scope is normally run, which the coverage gate prints beside an orphan so a
 * reader knows which kind of wiring is missing rather than only that something is missing.
 */
export const MAINTAINED_TEST_SCOPES = Object.freeze([
  Object.freeze({
    id: "gate-falsifiers",
    directory: "gates",
    pick: "script",
    runner: "a root `test:<gate>` script (gates' own falsifiers, run by the tool corpus)",
  }),
  Object.freeze({ id: "host-tests", directory: "host/src", pick: "script", runner: "the Host compiled suite" }),
  Object.freeze({
    id: "host-script-tests",
    directory: "host/scripts",
    pick: "script",
    runner: "the Host script suite",
  }),
  Object.freeze({
    id: "dialogue-web-tests",
    directory: "dialogue-web/tests",
    pick: "script",
    runner: "a dialogue-web zone",
  }),
  Object.freeze({
    id: "stardew-tests",
    directory: "integrations/stardew/tests",
    pick: "both",
    runner: "a C# test project CI runs",
  }),
  Object.freeze({
    id: "shared-library-tests",
    directory: "tools/lib",
    pick: "script",
    runner: "a root `test:`/`suite:` script",
  }),
]);

/** The workspace package suites: `packages/<name>/tests/**`. Derived from the directory, never listed per package. */
const PACKAGE_TESTS_DIRECTORY = "packages";

/** Whether a file name is a script test's: `.test.` before the extension. */
export function isScriptTestFile(path) {
  return SCRIPT_TEST_FILE_NAME.test(path);
}

/** Whether a file name is a C# test's: the `Tests.cs` suffix. */
export function isCsharpTestFile(path) {
  return CSHARP_TEST_FILE_NAME.test(path);
}

/** Whether a path is a maintained test file under either name rule. */
export function isMaintainedTestFile(path) {
  return isScriptTestFile(path) || isCsharpTestFile(path);
}

const toRepoPath = (root, absolute) =>
  absolute
    .slice(root.length + 1)
    .split(/[\\/]+/u)
    .join("/");

/** Every file under `directory`, repo-relative, skipping build output and dependencies. */
function filesUnder(root, directory) {
  const found = [];
  const walk = (current) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORY_NAMES.has(entry.name)) walk(path);
      } else if (entry.isFile()) found.push(toRepoPath(root, path));
    }
  };
  walk(join(root, directory));
  return found;
}

/** The `packages/<name>/tests` directories, derived from the workspace directory rather than listed. */
function packageTestDirectories(root) {
  const directories = [];
  let entries;
  try {
    entries = readdirSync(join(root, PACKAGE_TESTS_DIRECTORY), { withFileTypes: true });
  } catch {
    return directories;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !SKIPPED_DIRECTORY_NAMES.has(entry.name))
      directories.push(`${PACKAGE_TESTS_DIRECTORY}/${entry.name}/tests`);
  }
  return directories.sort();
}

/**
 * The whole population: sorted repo-relative paths, each with the scope that claimed it.
 *
 * A path is claimed by the FIRST scope that names a directory containing it, which is why the scopes are ordered
 * specific-before-general: `integrations/stardew/tests` is inside no other scope today, but the rule has to hold the
 * day one is nested rather than depend on today's layout.
 */
export function maintainedTestFiles({ root }) {
  const files = [];
  const claimed = new Map();
  const scopes = [...MAINTAINED_TEST_SCOPES];
  for (const directory of packageTestDirectories(root))
    scopes.push({ id: "package-tests", directory, pick: "script", runner: "the package's own `test` script" });
  for (const scope of scopes) {
    for (const file of filesUnder(root, scope.directory)) {
      if (claimed.has(file)) continue;
      if (scope.pick === "script" && !isScriptTestFile(file)) continue;
      if (scope.pick === "csharp" && !isCsharpTestFile(file)) continue;
      if (scope.pick === "both" && !isMaintainedTestFile(file)) continue;
      claimed.set(file, scope);
      files.push({ file, scope });
    }
  }
  return files.sort((left, right) => left.file.localeCompare(right.file, "en"));
}

/** The C# half: every `Tests.cs` under the Mod's test tree, with the scope's runner. */
export function csharpTestFiles({ root }) {
  return maintainedTestFiles({ root })
    .filter((entry) => isCsharpTestFile(entry.file))
    .map((entry) => entry.file);
}

/** The Host half: `host/src/**\/*.test.ts` and `host/scripts/**\/*.test.mjs`. */
export function hostTestFiles({ root }) {
  return maintainedTestFiles({ root })
    .filter(
      (entry) =>
        (entry.file.startsWith("host/src/") && entry.file.endsWith(".test.ts")) ||
        (entry.file.startsWith("host/scripts/") && entry.file.endsWith(".test.mjs")),
    )
    .map((entry) => entry.file);
}

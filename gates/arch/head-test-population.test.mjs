/**
 * Falsifiers for `gates/arch/head-test-population.mjs`, the derivation behind the `head_tests` reading.
 *
 * The derivation is the half of that layer a reader can check without a compiler: which of a commit's own tests must run,
 * given the files it touched. Every case here is a synthetic file list over a synthetic tree - except the two that ask
 * `git` itself, because "the commit's own file list" is git's answer and a second reading of it would be a second
 * authority.
 *
 * red-proof: inject  drop the importing-suite rule -> `cc3469a8` derives `protocol.test.ts` and never
 *                    `hello-ack-refusal-naming.test.ts`, i.e. `population` for the commit whose own test was red at 1 of 2
 *                    (the historical red this layer exists for) - the case "a changed module runs the suites that import
 *                    it" fails, naming the missing file
 * red-proof: inject  map a changed `.cs` file to `<Name>Tests.cs` by name -> the case "a changed C# source is named, never
 *                    mapped by a guess" fails on `unmapped` being empty: `cc3469a8` changed
 *                    `FarmhandActionDefinitions.cs` and its new test is `ArgumentDescriptionFitsTheWireBoundTests.cs`,
 *                    which that rule never reaches
 * red-proof: inject  read the walk's `node_modules` -> the case "the walk skips dependencies and build output" fails on a
 *                    test file under `host/node_modules/`
 * red-proof: history  `27e5889dd` changed only `.mjs` files, and the suite that reached `tools/lib/task-purpose.mjs` loaded
 *                    `host/dist-test/extensions/stardew/stardew-completion-contracts.js` from a worktree that had none: the case
 *                    "a node test that reaches a module naming the artifact needs the compile" fails on `reached` being
 *                    empty, and the gate then derives no compile for a commit whose only files are `.mjs`
 * red-proof: inject  read the artifact scan over prose lines -> the case "prose naming the artifact is not a load" fails on
 *                    the declaration's own comment confirming itself
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  ARTIFACT_GRAPH_BUDGET,
  artifactGraph,
  artifactReference,
  commitChangedPaths,
  declaresHostArtifact,
  deriveArtifactNeed,
  deriveHeadTestPopulation,
  listTestFiles,
  siblingTests,
  specifierCandidates,
} from "./head-test-population.mjs";

const roots = [];

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scratch(prefix) {
  const path = mkdtempSync(join(tmpdir(), `${prefix}-`));
  roots.push(path);
  return path;
}

/** A tree of files, as `{ path: text }`, written under a fresh directory. */
function tree(files) {
  const root = scratch("head-test-population");
  for (const [relative, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, relative)), { recursive: true });
    writeFileSync(join(root, relative), contents);
  }
  return root;
}

/** The derivation over a synthetic commit: the file list, the tree's tests, and the tree's bytes. */
function derive({ changedPaths, files }) {
  const read = (path) => files[path] ?? null;
  return deriveHeadTestPopulation({
    changedPaths,
    listTests: () =>
      Object.keys(files)
        .filter((path) => /\.test\.(?:ts|mjs|js)$/u.test(path))
        .sort(),
    read,
  });
}

test("a changed test file runs itself, and a changed module runs the suites named for it", () => {
  const files = {
    "host/src/mod.ts": "export const value = 1;\n",
    "host/src/mod.test.ts": "import test from 'node:test';\n",
    "host/src/mod.private.test.ts": "import test from 'node:test';\n",
    "host/src/mod.internal.test.ts": "import test from 'node:test';\n",
    "host/src/other.test.ts": "import test from 'node:test';\n",
  };
  const derived = derive({ changedPaths: ["host/src/mod.ts", "host/src/other.test.ts"], files });
  assert.deepEqual(
    derived.tests.map((entry) => entry.path),
    ["host/src/mod.internal.test.ts", "host/src/mod.private.test.ts", "host/src/mod.test.ts", "host/src/other.test.ts"],
  );
  assert.equal(
    derived.tests.every((entry) => entry.runner === "ts"),
    true,
  );
  assert.deepEqual(siblingTests({ changedPath: "host/src/mod.ts", candidates: Object.keys(files) }), [
    "host/src/mod.test.ts",
    "host/src/mod.private.test.ts",
    "host/src/mod.internal.test.ts",
  ]);
});

test("a deleted test file is not selected as one of the commit's runnable tests", () => {
  const files = {
    "tools/keep.test.mjs": "",
  };
  const derived = derive({ changedPaths: ["tools/removed.test.mjs", "tools/keep.test.mjs"], files });
  assert.deepEqual(
    derived.tests.map((entry) => entry.path),
    ["tools/keep.test.mjs"],
  );
});

test("a changed module runs the suites that import it, and only those", () => {
  const files = {
    "host/src/extensions/stardew/bridge/protocol.ts": "export const frame = 1;\n",
    "host/src/protocol.test.ts": "import { frame } from './extensions/stardew/bridge/protocol.js';\n",
    "host/src/hello-ack-refusal-naming.test.ts": "import { frame } from './extensions/stardew/bridge/protocol.js';\n",
    "host/src/nested/deep.test.ts": "import { frame } from '../extensions/stardew/bridge/protocol.js';\n",
    "host/src/unrelated.test.ts": "import { other } from './other.js';\n",
    "host/src/other.ts": "export const other = 2;\n",
  };
  const derived = derive({ changedPaths: ["host/src/extensions/stardew/bridge/protocol.ts"], files });
  assert.deepEqual(
    derived.tests.map((entry) => entry.path),
    ["host/src/hello-ack-refusal-naming.test.ts", "host/src/nested/deep.test.ts", "host/src/protocol.test.ts"],
  );
});

test("a changed fixture runs the suites that import it", () => {
  const files = {
    "integrations/stardew/action-development/contracts/generated/action-surface.v1.json": "{}\n",
    "host/src/surface.test.ts": "import surface from '../../integrations/stardew/x/action-surface.v1.json';\n",
  };
  // The specifier is written as the tree spells it, so the derivation resolves the changed path it names and no other.
  const changed = "integrations/stardew/x/action-surface.v1.json";
  const derived = derive({ changedPaths: [changed], files });
  assert.deepEqual(
    derived.tests.map((entry) => entry.path),
    ["host/src/surface.test.ts"],
  );
  assert.deepEqual(specifierCandidates({ from: "host/src/a.test.ts", specifier: "./b.js" }), [
    "host/src/b.js",
    "host/src/b.ts",
  ]);
});

test("a changed C# source is named, never mapped by a guess", () => {
  const derived = derive({
    changedPaths: [
      "integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs",
      "integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/ArgumentDescriptionFitsTheWireBoundTests.cs",
    ],
    files: {},
  });
  assert.deepEqual(derived.tests, []);
  assert.equal(derived.unmapped.length, 2);
  assert.match(derived.unmapped[0].reason, /no mechanical name maps a changed `\.cs` file to its `\*Tests\.cs`/u);
});

test("the walk skips dependencies and build output", () => {
  const root = tree({
    "host/src/real.test.ts": "\n",
    "host/src/nested/deeper.test.ts": "\n",
    "host/node_modules/pkg/x.test.js": "\n",
    "host/dist-test/x.test.js": "\n",
    "vendor/tool/y.test.mjs": "\n",
  });
  assert.deepEqual(listTestFiles({ root }), ["host/src/nested/deeper.test.ts", "host/src/real.test.ts"]);
});

test("the file list is git's own answer, and a refusal is blocked rather than empty", () => {
  const root = tree({ "host/src/mod.ts": "export const value = 1;\n", "documentation/note.md": "# note\n" });
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "no-global-gitconfig") },
    });
  git(["init", "-q"]);
  git(["add", "--", "host/src/mod.ts", "documentation/note.md"]);
  git([
    "-c",
    "user.name=x",
    "-c",
    "user.email=x@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--no-verify",
    "-m",
    "planted",
  ]);
  const runner = (args) => ({ status: 0, stdout: git(args), stderr: "", error: null });
  assert.deepEqual(commitChangedPaths({ git: runner, rev: "HEAD" }).paths, [
    "documentation/note.md",
    "host/src/mod.ts",
  ]);
  const refusal = commitChangedPaths({
    git: () => ({ status: 128, stdout: "", stderr: "fatal: bad object\n", error: null }),
    rev: "no-such-commit",
  });
  assert.equal(refusal.blocked.code, "head_tests_population_underivable");
  assert.match(refusal.blocked.detail, /diff-tree/u);
});

//
// The artifact half: which `node` tests need a build output the compile step has to make
//

/**
 * A tree shaped like the one `27e5889dd` ran against: one loader holding a `host/dist-test` path in a constant (the way
 * `tools/lib/task-purpose.mjs` does), one module that imports it, and suites on both sides of that reach.
 */
const artifactFiles = {
  "tools/lib/task-purpose.mjs":
    'const COMPLETION_CONTRACT_ARTIFACT = "../../host/dist-test/extensions/stardew/stardew-completion-contracts.js";\n',
  "tools/lib/live-action-completion-contract.mjs": 'import { judge } from "./task-purpose.mjs";\n',
  "tools/lib/run.mjs": 'import { contract } from "./live-action-completion-contract.mjs";\n',
  "tools/eval/host-tool-blind-eval.test.mjs": 'import { run } from "../lib/run.mjs";\n',
  "tools/plain.test.mjs": 'import { plain } from "./lib/plain.mjs";\n',
  "tools/lib/plain.mjs": "export const plain = 1;\n",
};

const readArtifactFiles = (path) => artifactFiles[path] ?? null;

test("a node test that reaches a module naming the artifact needs the compile, and the reading names that module", () => {
  const need = deriveArtifactNeed({
    tests: [{ path: "tools/eval/host-tool-blind-eval.test.mjs" }, { path: "tools/plain.test.mjs" }],
    read: readArtifactFiles,
  });
  assert.deepEqual(need.reached, [
    { path: "tools/eval/host-tool-blind-eval.test.mjs", witness: "tools/lib/task-purpose.mjs" },
  ]);
  assert.equal(need.examined, 2);
  assert.deepEqual(need.declared, []);
  assert.deepEqual(need.stale, []);
});

test("prose naming the artifact is not a load, and a code line naming it is", () => {
  assert.equal(artifactReference(" * The lane executes `host/dist-test/games/x.js` on purpose.\n"), null);
  assert.equal(artifactReference("// host/dist-test is gitignored\n"), null);
  assert.equal(artifactReference("/*\n * host/dist-test/x.js\n */\n"), null);
  assert.match(artifactReference('const ARTIFACT = "host/dist-test/games/x.js";\n'), /host\/dist-test\/games\/x\.js/u);
  // The gate that matters: a suite whose only mention is its own header is not derived, so the compile it does not need is
  // never asked for on the strength of a sentence.
  const need = deriveArtifactNeed({
    tests: [{ path: "tools/comment-only.test.mjs" }],
    read: () => "// this suite used to load host/dist-test/games/x.js\nexport const a = 1;\n",
  });
  assert.deepEqual(need.reached, []);
  assert.equal(need.examined, 1);
  assert.equal(need.modules, 1);
});

test("a declaration the graph does not confirm is stale, and one it confirms is not", () => {
  const files = {
    ...artifactFiles,
    "tools/declared-stale.test.mjs": "export const needsHostArtifact = true;\n",
    "tools/declared-live.test.mjs": 'import { run } from "./lib/run.mjs";\n\nexport const needsHostArtifact = true;\n',
  };
  const need = deriveArtifactNeed({
    tests: [{ path: "tools/declared-stale.test.mjs" }, { path: "tools/declared-live.test.mjs" }],
    read: (path) => files[path] ?? null,
  });
  assert.deepEqual(need.declared, ["tools/declared-stale.test.mjs", "tools/declared-live.test.mjs"]);
  assert.deepEqual(need.stale, ["tools/declared-stale.test.mjs"]);
  // A declaration commented out is a line nobody reads, so it is neither a use of the escape hatch nor stale.
  assert.equal(declaresHostArtifact("// export const needsHostArtifact = true;\n"), false);
  assert.equal(declaresHostArtifact("export const needsHostArtifact = true;\n"), true);
});

/**
 * A CYCLE MUST NOT CACHE A WRONG ANSWER. `tools/a.mjs` imports `tools/n.mjs` first and reaches the artifact only through its
 * second import; `tools/n.mjs` imports `tools/a.mjs` back. Reading `n` while `a` is in progress returns "nothing found"
 * because `a` was unfinished, and caching THAT would leave `n` - a suite of its own - running against a tree with no
 * artifact, which is the defect this reading exists to prevent.
 */
test("a cycle neither hides the artifact nor caches the answer a cycle produced", () => {
  const files = {
    "tools/a.mjs": 'import "./n.mjs";\nimport "./m.mjs";\n',
    "tools/n.mjs": 'import "./a.mjs";\n',
    "tools/m.mjs": 'const P = "host/dist-test/games/x.js";\n',
  };
  const graph = artifactGraph({ read: (path) => files[path] ?? null });
  assert.equal(graph.witness("tools/a.mjs"), "tools/m.mjs");
  assert.equal(graph.witness("tools/n.mjs"), "tools/m.mjs");
});

test("the artifact walk is bounded, and a budget it spent is a reading rather than an answer of zero", () => {
  const files = {
    "tools/a.mjs": 'import "./b.mjs";\n',
    "tools/b.mjs": 'import "./c.mjs";\n',
    "tools/c.mjs": 'const P = "host/dist-test/games/x.js";\n',
  };
  const need = deriveArtifactNeed({ tests: [{ path: "tools/a.mjs" }], read: (path) => files[path] ?? null, budget: 2 });
  assert.equal(need.exhausted, true);
  assert.equal(need.reached.length, 0);
  assert.equal(need.modules, 2);
  // The same tree with the bound it was measured against: three modules, one reach, no exhaustion.
  const unbound = deriveArtifactNeed({
    tests: [{ path: "tools/a.mjs" }],
    read: (path) => files[path] ?? null,
    budget: ARTIFACT_GRAPH_BUDGET,
  });
  assert.equal(unbound.exhausted, false);
  assert.deepEqual(unbound.reached, [{ path: "tools/a.mjs", witness: "tools/c.mjs" }]);
});

test("a derivation that read no module is not a derivation that found no artifact", () => {
  const need = deriveArtifactNeed({
    tests: [{ path: "tools/a.test.mjs" }, { path: "tools/b.test.mjs" }],
    read: () => null,
  });
  assert.equal(need.examined, 2);
  assert.equal(need.modules, 0);
  assert.deepEqual(need.reached, []);
  assert.equal(need.exhausted, false);
});

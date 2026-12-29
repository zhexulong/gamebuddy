/**
 * Falsifiers for `gates/arch/check-head-build.mjs`, each on a real `git init` repository.
 *
 * The defect the gate exists for cannot be planted in a directory: it is the difference between the working tree and a
 * commit, so every case below writes a repository, commits it, and asks the gate about a `git worktree add --detach` of
 * it. The two LAYERS are the one thing replaced here, and replacing them is the point: `tsc` and `dotnet` are boundaries
 * this suite does not own, while the worktree, the cleanliness proof, the pair, the not-measured word and the cleanup
 * are the gate, and each is driven through the gate's own code rather than around it.
 *
 * red-proof: inject  a green host layer beside a red Mod layer -> `host=0 mod=1 errors=1` and exit 1 ("a green host layer
 *                    beside red C# is not one green reading")
 * red-proof: inject  both layers red at one commit -> `host=2 mod=1 errors=3` and exit 1
 * red-proof: inject  a layer that exits non-zero printing no diagnostic -> `head_build_failed_without_a_diagnostic:mod`,
 *                    because `errors=0` beside a non-zero exit is the reading that misleads a reader
 * red-proof: inject  a layer whose child outlives its deadline -> `head_build_layer_timeout:mod:300ms`, the layer failed,
 *                    and the worktree this run created is gone ("an interrupted layer is cleaned up after")
 * red-proof: inject  a worktree whose `status --porcelain` is not empty -> `head_build_worktree_not_clean`, exit 2
 *                    ("a worktree holding somebody else's bytes is not the commit")
 * red-proof: inject  a worktree at a different revision -> `head_build_worktree_wrong_revision`, exit 2
 * red-proof: inject  a ref that does not resolve -> `head_build_ref_unresolved`, exit 2, no layer run
 * red-proof: inject  a run whose first layer throws -> `head_build_threw` and the worktree is gone ("a throw is not a
 *                    leftover")
 * red-proof: inject  a layer the environment cannot run -> `head_build_mod_skipped:` on the pair as `mod=not_measured`
 *                    and exit 0 ("not measured is a word, not a zero"), and both layers skipped -> `head_build_nothing_measured`,
 *                    exit 2 ("a run that measured no layer is blocked")
 * red-proof: history  the commit's own test is red on its own bytes -> `head_tests files=2 passed=1 failed=1 [file: …]`
 *                    and exit 1: measured at `cc3469a8`, whose two layers were `host=0 mod=0` and whose
 *                    `host/src/hello-ack-refusal-naming.test.ts` ran 1 of its 2 tests red
 * red-proof: inject  a derived test file that exits non-zero -> `[file: <path>]` on the `head_tests` line and exit 1
 * red-proof: inject  a derived test file the commit's project did not emit -> `head_tests_skipped:`, and a layer that ran
 *                    no file at all -> `head_tests_nothing_measured`, exit 2 (never a pass)
 * red-proof: inject  a test child killed by its own deadline -> `head_tests_file_timeout:<path>:<ms>`, the file counted red
 * red-proof: inject  a commit that touches no test file -> `head_tests population=0 reason=<derived: the commit touched no
 *                    test file>`, exit 0
 * red-proof: inject  a `git diff-tree` that fails -> `head_tests_blocked: head_tests_population_underivable`, exit 2
 * red-proof: inject  an unbound reclaimer in a child's output -> `head_tests_skipped:` (the invocation refused, not the
 *                    commit), and the same output with the pair bound -> a red file
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  buildDialogueWebDist,
  buildWorkspacePackages,
  DIALOGUE_WEB_TSX_LOADER,
  DIALOGUE_WEB_VITE,
  headTestsLines,
  junctionPlan,
  linkNativeHelperPairs,
  measureHeadTests,
  missingRestoreAssets,
  reapStaleHeadBuildWorktrees,
  renderReport,
  runHeadBuild,
  runLayer,
  runTestFile,
  stageNativeHelperInDistTest,
  testFileArgs,
  worktreeBlockedReason,
} from "./check-head-build.mjs";
import {
  HEAD_TESTS_BASELINE_PATH,
  headTestsBaselineDocument,
  headTestsBaselineRow,
  judgeHeadTests,
  readHeadTestsBaseline,
} from "./head-tests-baseline.mjs";

const roots = [];

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scratch(prefix) {
  const path = mkdtempSync(join(tmpdir(), `${prefix}-`));
  roots.push(path);
  return path;
}

/** A git command in a fixture repository, insulated from this machine's own git configuration. */
function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "no-global-gitconfig") },
  });
}

/** A repository with one commit, which is what a worktree at `HEAD` needs. */
function makeRepository(files = { "host/src/main.ts": "export const value = 1;\n" }) {
  const root = scratch("head-build-repo");
  git(root, ["init", "-q"]);
  for (const [relative, contents] of Object.entries(files)) {
    const full = join(root, relative);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, contents, "utf8");
  }
  git(root, ["add", "--", ...Object.keys(files)]);
  git(root, [
    "-c",
    "user.name=head-build-gate",
    "-c",
    "user.email=head-build@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--no-verify",
    "-m",
    "planted",
  ]);
  return root;
}

/** The `git` runner the gate takes, over a fixture repository. */
function gitRunnerFor(root) {
  return (args, cwd = root) => {
    try {
      const stdout = execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "no-global-gitconfig") },
      });
      return { status: 0, stdout, stderr: "", error: null };
    } catch (error) {
      return {
        status: typeof error.status === "number" ? error.status : 1,
        stdout: String(error.stdout ?? ""),
        stderr: String(error.stderr ?? ""),
        error: null,
      };
    }
  };
}

/** A layer that is this process running a snippet: the layer's own command, not a replacement for the gate's code. */
function nodeLayer(name, { script, diagnostic = /error (?:TS|CS)\d+/u, skipReason }) {
  return { name, command: process.execPath, args: ["-e", script], diagnostic, skipReason };
}

const GREEN = (name) => nodeLayer(name, { script: "process.exit(0)" });

/** A layer that prints one diagnostic and exits non-zero, the shape both compilers produce. */
const RED = (name, line, exit) =>
  nodeLayer(name, { script: `console.log(${JSON.stringify(line)}); process.exit(${exit})` });

/** Run the gate over a fixture repository with a chosen worktree path, and always report where that path is. */
function run({ root, layers, timeoutMs = 10_000, run: runner, worktree = join(scratch("head-build-wt"), "wt") }) {
  const report = runHeadBuild({
    root,
    worktree,
    layers,
    timeoutMs,
    git: gitRunnerFor(root),
    ...(runner === undefined ? {} : { run: runner }),
  });
  const rendered = renderReport(report);
  return { report, rendered, worktree, pair: rendered.lines[0] };
}

test("both layers green is the only reading that passes", () => {
  const root = makeRepository();
  const { report, pair, rendered, worktree } = run({ root, layers: [GREEN("host"), GREEN("mod")] });
  assert.equal(report.status, "passed");
  assert.match(pair, / host=0 mod=0 errors=0$/u);
  assert.equal(rendered.exitCode, 0);
  assert.match(rendered.lines.join("\n"), /head_build: passed - both layers compiled the commit/u);
  assert.equal(existsSync(worktree), false);
});
test("a green host layer beside a red Mod layer is not one green reading", () => {
  const root = makeRepository();
  const { report, rendered, worktree, pair } = run({
    root,
    layers: [GREEN("host"), RED("mod", "BridgeSession.cs(443,13): error CS0246: nope", 1)],
  });
  assert.equal(report.status, "failed");
  assert.equal(report.errors, 1);
  assert.equal(pair, `head_build ref=${report.revision.slice(0, 12)} host=0 mod=1 errors=1`);
  assert.equal(rendered.exitCode, 1);
  assert.match(rendered.lines.join("\n"), /a working tree that compiles is not evidence about this commit/u);
  assert.equal(existsSync(worktree), false);
});

test("both layers red at one commit prints both exits", () => {
  const root = makeRepository();
  const { report, pair, rendered } = run({
    root,
    layers: [
      RED("host", "materializer.ts(586,73): error TS2769: no overload matches this call", 2),
      nodeLayer("mod", {
        script: 'console.log("a.cs(1,1): error CS0246: x"); console.log("b.cs(2,2): error CS0246: y"); process.exit(1)',
      }),
    ],
  });
  assert.equal(report.status, "failed");
  assert.equal(report.errors, 3);
  assert.match(pair, / host=2 mod=1 errors=3$/u);
  assert.equal(rendered.exitCode, 1);
});

test("a failure with no diagnostic is named rather than counted as zero errors", () => {
  const root = makeRepository();
  const { report, rendered } = run({ root, layers: [GREEN("host"), nodeLayer("mod", { script: "process.exit(1)" })] });
  assert.equal(report.errors, 0);
  assert.equal(report.status, "failed");
  assert.match(rendered.lines.join("\n"), /head_build_failed_without_a_diagnostic:mod exit=1/u);
});

test("a layer killed by its own deadline leaves no worktree behind", () => {
  const root = makeRepository();
  const { report, rendered, worktree } = run({
    root,
    timeoutMs: 300,
    layers: [GREEN("host"), nodeLayer("mod", { script: "setTimeout(() => {}, 10000)" })],
  });
  assert.equal(report.status, "failed");
  assert.equal(report.layers[1].reason, "head_build_layer_timeout:mod:300ms");
  assert.match(rendered.lines.join("\n"), /head_build_layer_timeout:mod:300ms/u);
  assert.equal(existsSync(worktree), false);
});

test("a throw inside a layer is a blocked reading, and the worktree is still removed", () => {
  const root = makeRepository();
  const { report, worktree } = run({
    root,
    layers: [GREEN("host"), GREEN("mod")],
    run: () => {
      throw new Error("layer spawn exploded");
    },
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.code, "head_build_threw");
  assert.match(report.detail, /layer spawn exploded/u);
  assert.equal(existsSync(worktree), false);
});

test("an unclean worktree is blocked, never measured", () => {
  const refusal = worktreeBlockedReason({
    git: (args) => ({
      status: 0,
      stdout: args[0] === "rev-parse" ? "abc123\n" : " M host/src/main.ts\n?? scratch.txt\n",
      stderr: "",
      error: null,
    }),
    worktree: "D:/scratch/wt",
    revision: "abc123",
  });
  assert.equal(refusal.blocked.code, "head_build_worktree_not_clean");
  assert.match(refusal.blocked.detail, /2 path\(s\) differ from the commit/u);
});

test("a worktree at another revision is blocked, not measured", () => {
  const refusal = worktreeBlockedReason({
    git: () => ({ status: 0, stdout: "def456\n", stderr: "", error: null }),
    worktree: "D:/scratch/wt",
    revision: "abc123",
  });
  assert.equal(refusal.blocked.code, "head_build_worktree_wrong_revision");
});

test("a ref that does not resolve is blocked before any layer runs", () => {
  const root = makeRepository();
  const report = runHeadBuild({
    root,
    rev: "no-such-commit-anywhere",
    layers: [GREEN("host"), GREEN("mod")],
    git: gitRunnerFor(root),
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.code, "head_build_ref_unresolved");
  assert.equal(report.layers.length, 0);
  assert.equal(renderReport(report).exitCode, 2);
});

test("a worktree path already in use is refused rather than measured", () => {
  const root = makeRepository();
  const worktree = join(scratch("head-build-wt"), "wt");
  mkdirSync(worktree, { recursive: true });
  const report = runHeadBuild({ root, worktree, layers: [GREEN("host")], git: gitRunnerFor(root) });
  assert.equal(report.status, "blocked");
  assert.equal(report.code, "head_build_path_in_use");
  assert.equal(existsSync(worktree), true);
});

test("a layer the environment cannot run is not measured, not zero", () => {
  const root = makeRepository();
  const { report, pair, rendered } = run({
    root,
    layers: [
      GREEN("host"),
      nodeLayer("mod", { script: "process.exit(0)", skipReason: () => "dotnet is not on PATH here" }),
    ],
  });
  assert.equal(report.status, "passed");
  assert.match(pair, / mod=not_measured errors=0$/u);
  assert.match(rendered.lines.join("\n"), /head_build_mod_skipped: dotnet is not on PATH here/u);
  assert.equal(rendered.exitCode, 0);
});

test("a layer that declares what it did not cover says so in the reading", () => {
  const root = makeRepository();
  const { rendered } = run({
    root,
    layers: [
      GREEN("host"),
      nodeLayer("mod", {
        script:
          'console.log("csharp_compile_excluded:integrations/stardew/Mod.csproj:no game folder here"); process.exit(0)',
      }),
    ],
  });
  assert.match(
    rendered.lines.join("\n"),
    /! csharp_compile_excluded:integrations\/stardew\/Mod\.csproj:no game folder here/u,
  );
});

test("a run that measured no layer is blocked", () => {
  const root = makeRepository();
  const { report, rendered } = run({
    root,
    layers: [
      nodeLayer("host", { script: "process.exit(0)", skipReason: () => "no typescript here" }),
      nodeLayer("mod", { script: "process.exit(0)", skipReason: () => "no game folder here" }),
    ],
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.code, "head_build_nothing_measured");
  assert.equal(rendered.exitCode, 2);
});

//
// The third reading: the commit's own tests
//

/**
 * The files a commit needs for the tests reading to reach a child: the Host test project, the compiler it runs, and one
 * test file. Nothing is emitted into `dist-test` here - the compile step's stub writes what it "emitted", which is what a
 * real one does, and keeps a build output out of the committed file list.
 */
function headTestRepository({ files = { "host/src/hello.test.ts": "import test from 'node:test';\n" } } = {}) {
  const root = makeRepository({
    // The fixture carries the same ignore the real tree does, because the gate junctions `host/node_modules` in AFTER a
    // commit is checked out and the cleanliness proof then has to still see the commit's own bytes.
    ".gitignore": "node_modules/\ndist-test/\n",
    "host/tsconfig.test.json": "{}\n",
    ...files,
  });
  // The compiler is this checkout's dependency tree rather than a file of the commit, and the gate junctioning it in is the
  // production arrangement: written here AFTER the commit, so it is the source checkout's `host/node_modules` that the
  // worktree sees, exactly as a real run sees this repo's.
  mkdirSync(join(root, "host", "node_modules", "typescript", "lib"), { recursive: true });
  writeFileSync(
    join(root, "host", "node_modules", "typescript", "lib", "tsc.js"),
    "// the compiler this checkout has\n",
  );
  return root;
}

/**
 * The two children `measureHeadTests` spawns, replaced: the TypeScript compiler and Node's test runner are boundaries this
 * suite does not own. Everything the gate does AROUND them - the derivation, the emitted-file check, the counting, the
 * skipped/reclassified rows and the verdict - is the code under test.
 */
function testChildren({
  compileExit = 0,
  emit = ["host/dist-test/hello.test.js"],
  child = { exit: 0, output: "" },
} = {}) {
  return (command, args, options) => {
    if (args.includes("--project")) {
      for (const relative of emit) {
        mkdirSync(dirname(join(options.cwd, relative)), { recursive: true });
        writeFileSync(join(options.cwd, relative), "// emitted\n");
      }
      return { status: compileExit, pid: undefined, stdout: "", stderr: "", error: null };
    }
    if (child.output !== "" && typeof options.stdio?.[1] === "number") writeSync(options.stdio[1], child.output);
    return {
      status: child.exit,
      pid: undefined,
      stdout: "",
      stderr: "",
      error: child.error ?? null,
    };
  };
}

/** One `measureHeadTests` reading over a fixture repository and its stubbed children. */
function headTests(root, { run: runner = testChildren(), rev = "HEAD", git = gitRunnerFor(root), read } = {}) {
  return measureHeadTests({
    worktree: root,
    root,
    rev,
    git,
    run: runner,
    ...(read === undefined ? {} : { read }),
  });
}

test("a commit whose own test is red is a red reading, and it names the file", () => {
  const root = headTestRepository();
  const reading = headTests(root, {
    run: testChildren({ child: { exit: 1, output: "ℹ tests 2\nℹ pass 1\nℹ fail 1\n" } }),
  });
  assert.equal(reading.outcome, "failed");
  assert.equal(reading.files, 1);
  assert.equal(reading.passed, 0);
  assert.equal(reading.failed, 1);
  assert.equal(reading.rows[0].counts.fail, 1);
  assert.equal(
    headTestsLines(reading)[0],
    "head_tests files=1 passed=0 failed=1 baselined=0 skipped=0 [file: host/src/hello.test.ts]",
  );
});

test("a commit whose own test passes is one file, one exit code, no failure", () => {
  const root = headTestRepository();
  const reading = headTests(root, {
    run: testChildren({ child: { exit: 0, output: "ℹ tests 3\nℹ pass 3\nℹ fail 0\n" } }),
  });
  assert.equal(reading.outcome, "passed");
  assert.match(headTestsLines(reading)[0], /^head_tests files=1 passed=1 failed=0 baselined=0 skipped=0$/u);
});

test("a commit that touched no test file is a population of zero, and that is a reading rather than a gap", () => {
  const root = makeRepository({ "documentation/notes.md": "# nothing a test names\n" });
  const reading = headTests(root);
  assert.equal(reading.outcome, "empty");
  assert.deepEqual(headTestsLines(reading), [
    "head_tests population=0 reason=<derived: the commit touched no test file> examined=1",
  ]);
});

test("a file list git cannot produce is blocked, never a zero", () => {
  const root = headTestRepository();
  const reading = headTests(root, {
    git: () => ({ status: 128, stdout: "", stderr: "fatal: bad object", error: null }),
  });
  assert.equal(reading.outcome, "blocked");
  assert.equal(reading.code, "head_tests_population_underivable");
  const lines = headTestsLines(reading);
  assert.match(lines[0], /^head_tests_blocked: head_tests_population_underivable - /u);
});

test("a derived test the commit's project did not emit is skipped by name, and a layer that ran nothing is blocked", () => {
  const root = headTestRepository();
  const reading = headTests(root, { run: testChildren({ emit: [] }) });
  assert.equal(reading.files, 0);
  assert.equal(reading.outcome, "blocked");
  assert.equal(reading.code, "head_tests_nothing_measured");
  const lines = headTestsLines(reading);
  assert.match(lines[0], /^head_tests_blocked: head_tests_nothing_measured - /u);
  assert.match(
    lines.join("\n"),
    /head_tests_skipped: host\/src\/hello\.test\.ts the commit's own test project did not emit it, so nothing could run/u,
  );
});

test("a test child killed by its own deadline is named and counted red, never skipped", () => {
  const root = headTestRepository();
  const reading = headTests(root, {
    run: testChildren({ child: { exit: null, output: "", error: { code: "ETIMEDOUT" } } }),
  });
  assert.equal(reading.outcome, "failed");
  assert.equal(reading.rows[0].exitCode, null);
  assert.match(reading.rows[0].reason, /^head_tests_file_timeout:host\/src\/hello\.test\.ts:\d+ms$/u);
  assert.match(headTestsLines(reading).join("\n"), /exit=none \d+ms head_tests_file_timeout:/u);
});

test("an unbound reclaimer names the invocation, not the commit", () => {
  const root = scratch("head-build-tests");
  const test = { path: "host/src/hello.test.ts", runner: "ts" };
  const unbound = { exit: 1, output: "Error: windows_reclaimer_unavailable\n" };
  const skipped = runTestFile({
    worktree: root,
    test,
    index: 0,
    run: testChildren({ child: unbound }),
    preloadBound: false,
  });
  assert.equal(skipped.outcome, "skipped");
  assert.match(skipped.reason, /^windows_reclaimer_unavailable/u);
  const bound = runTestFile({
    worktree: root,
    test,
    index: 1,
    run: testChildren({ child: unbound }),
    preloadBound: true,
  });
  assert.equal(bound.outcome, "failed");
  assert.equal(bound.exitCode, 1);
});

test("native helper linking covers host/native-rs and gates preloadBound on the Rust helper pair", () => {
  const source = scratch("head-build-native-src");
  const worktree = scratch("head-build-native-wt");
  const nothing = linkNativeHelperPairs({ worktree, root: source });
  assert.equal(nothing.linked + nothing.copied, 0);
  assert.equal(nothing.reclaimerBound, false);

  const rustExe = join(
    source,
    "host",
    "native-rs",
    "gamebuddy-win-helper",
    ".dist",
    "win-x64",
    "gamebuddy-win-helper.exe",
  );
  const rustManifest = join(
    source,
    "host",
    "native-rs",
    "gamebuddy-win-helper",
    ".dist",
    "win-x64",
    "windows-native-helper.manifest.json",
  );
  mkdirSync(dirname(rustExe), { recursive: true });
  writeFileSync(rustExe, "rust-helper");
  writeFileSync(rustManifest, "{}");
  const worktreeBoth = scratch("head-build-native-wt-both");
  const both = linkNativeHelperPairs({ worktree: worktreeBoth, root: source });
  assert.equal(both.linked + both.copied, 2);
  assert.equal(both.reclaimerBound, true);
  assert.equal(
    existsSync(
      join(worktreeBoth, "host", "native-rs", "gamebuddy-win-helper", ".dist", "win-x64", "gamebuddy-win-helper.exe"),
    ),
    true,
  );
  assert.equal(
    existsSync(
      join(
        worktreeBoth,
        "host",
        "native-rs",
        "gamebuddy-win-helper",
        ".dist",
        "win-x64",
        "windows-native-helper.manifest.json",
      ),
    ),
    true,
  );
  assert.equal(stageNativeHelperInDistTest({ worktree: worktreeBoth }), 2);
  assert.equal(
    existsSync(
      join(worktreeBoth, "host", "dist-test", "native", "windows-native-helper", "win-x64", "gamebuddy-win-helper.exe"),
    ),
    true,
  );
  assert.equal(
    existsSync(
      join(
        worktreeBoth,
        "host",
        "dist-test",
        "native",
        "windows-native-helper",
        "win-x64",
        "windows-native-helper.manifest.json",
      ),
    ),
    true,
  );
});

test("a red test of the commit's own fails the run its two layers passed", () => {
  const root = headTestRepository();
  const children = testChildren({ child: { exit: 1, output: "ℹ tests 2\nℹ pass 1\nℹ fail 1\n" } });
  const { report, rendered, worktree } = run({
    root,
    layers: [GREEN("host"), GREEN("mod")],
    run: (command, args, options) =>
      args[0] === "-e" ? spawnSync(command, args, options) : children(command, args, options),
  });
  assert.equal(report.status, "failed");
  const text = rendered.lines.join("\n");
  assert.match(text, /host=0 mod=0 errors=0/u);
  assert.match(
    text,
    /head_tests files=1 passed=0 failed=1 baselined=0 skipped=0 \[file: host\/src\/hello\.test\.ts\]/u,
  );
  assert.match(text, /a commit that compiles is not a commit whose own tests pass/u);
  assert.equal(rendered.exitCode, 1);
  assert.equal(existsSync(worktree), false);
});

test("the report says so when no test file was derived", () => {
  const root = makeRepository({ "documentation/notes.md": "# nothing a test names\n" });
  const { rendered } = run({ root, layers: [GREEN("host"), GREEN("mod")] });
  const text = rendered.lines.join("\n");
  assert.match(text, /head_tests population=0 reason=<derived: the commit touched no test file> examined=1/u);
  assert.match(text, /no test file was derived from it, so no test of it was run/u);
  assert.equal(rendered.exitCode, 0);
});

/**
 * THE PREREQUISITE IS READ, NOT GUESSED FROM A WORD.
 *
 * The classification this replaces matched three substrings of a child's combined output
 * (`stardew_receipt_parity_dotnet_failed|error NETSDK1004|project\.assets\.json`), so a test that failed for a product
 * reason while merely MENTIONING the assets file was recorded as skipped. Each case below is one of those words with the
 * fact behind it missing, present, or verified.
 */
test("a failure that only mentions the assets file is a red, not a skip", () => {
  const root = scratch("head-build-restore");
  const testPath = "host/src/stardew-receipt-wire-parity.test.ts";
  const reading = runTestFile({
    worktree: root,
    test: { path: testPath, runner: "ts" },
    index: 0,
    run: testChildren({
      child: {
        exit: 1,
        output:
          "✖ the parity suite names the file it could not read\nSillyTavern parity: project.assets.json missing?\n" +
          "ℹ tests 1\nℹ pass 0\nℹ fail 1\n",
      },
    }),
  });
  assert.equal(reading.outcome, "failed", "a mention is not a diagnostic");
  assert.equal(reading.failure, "✖ the parity suite names the file it could not read");
});

test("dotnet's own NETSDK1004 over a file that exists is not a missing prerequisite", () => {
  const root = scratch("head-build-restore");
  const assets = join(root, "integrations", "stardew", "tests", "Sample.Tests", "obj", "project.assets.json");
  mkdirSync(dirname(assets), { recursive: true });
  writeFileSync(assets, "{}\n");
  const lines = [`  ${join(root, "Sample.Tests.csproj")} : error NETSDK1004: Assets file '${assets}' not found.`];
  assert.equal(
    missingRestoreAssets(lines, { worktree: root }),
    null,
    "a stale message over a real file proves nothing",
  );
  const absent = join(root, "integrations", "stardew", "tests", "Sample.Tests", "obj", "gone.json");
  // The file really is absent, but this worktree HAS a restore, so the suite was not blocked by the environment.
  assert.equal(
    missingRestoreAssets([`error NETSDK1004: Assets file '${absent}' not found.`], { worktree: root }),
    null,
    "a worktree that carries restores is not a worktree whose suite cannot be measured",
  );
});

test("a verified NETSDK1004 in a worktree with no restore at all is the one skip", () => {
  const root = scratch("head-build-restore");
  const absent = join(root, "integrations", "stardew", "tests", "Sample.Tests", "obj", "project.assets.json");
  const lines = [`  ${join(root, "Sample.Tests.csproj")} : error NETSDK1004: Assets file '${absent}' not found.`];
  assert.equal(missingRestoreAssets(lines, { worktree: root }), absent);
  const reading = runTestFile({
    worktree: root,
    test: { path: "host/src/stardew-receipt-wire-parity.test.ts", runner: "ts" },
    index: 0,
    run: testChildren({ child: { exit: 1, output: `${lines[0]}\nℹ tests 0\nℹ pass 0\nℹ fail 1\n` } }),
  });
  assert.equal(reading.outcome, "skipped");
  assert.match(reading.reason, /^suite_needs_restore - dotnet reported NETSDK1004 for /u);
});

/**
 * THREE ANSWERS FROM THE BASELINE READER, and the third one is why this test exists: `null` used to stand for "absent",
 * "empty" and "unreadable" at once, so a corrupted document read exactly like a clean one.
 */
test("the head-tests baseline separates absent, read and unreadable", () => {
  const root = scratch("head-build-baseline");
  assert.deepEqual(readHeadTestsBaseline({ root }), { status: "absent" });
  const target = join(root, HEAD_TESTS_BASELINE_PATH);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, "{ this is not json");
  assert.equal(readHeadTestsBaseline({ root }).status, "unreadable");
  writeFileSync(target, `${JSON.stringify({ schema: "wrong/v1", rows: [] }, null, 2)}\n`);
  assert.equal(readHeadTestsBaseline({ root }).status, "unreadable");
  writeFileSync(
    target,
    `${JSON.stringify(
      headTestsBaselineDocument([
        headTestsBaselineRow({
          path: "host/src/x.test.ts",
          detail: "✖ the suite disagrees with the product it covers",
          owner: "host/src/product.ts:12",
        }),
      ]),
      null,
      2,
    )}\n`,
  );
  const read = readHeadTestsBaseline({ root });
  assert.equal(read.status, "read");
  assert.equal(read.rows.size, 1);
  // A recorded red is baselined, an unrecorded one is a finding, and a row that turned green is a finding too.
  const judged = judgeHeadTests({
    red: new Set(["host/src/x.test.ts", "host/src/y.test.ts"]),
    ran: new Set(["host/src/x.test.ts", "host/src/y.test.ts"]),
    baseline: read.rows,
  });
  assert.deepEqual(judged.baselined, ["host/src/x.test.ts"]);
  assert.deepEqual(
    judged.findings.map((finding) => `${finding.code}:${finding.path}`),
    ["head_tests_failed_file:host/src/y.test.ts"],
  );
  const stale = judgeHeadTests({ red: new Set(), ran: new Set(["host/src/x.test.ts"]), baseline: read.rows });
  assert.deepEqual(
    stale.findings.map((finding) => finding.code),
    ["head_tests_baseline_stale"],
  );
});

//
// The artifact half: a commit whose only changed files are `.mjs`, and whose suite loads a compiled Host module
//

/**
 * A repository whose ONLY changed file is one `.mjs` test - the shape of `27e5889dd`, where every changed file was `.mjs`
 * and the population therefore derived no `ts` test for the compile step to run for.
 *
 * `tools/lib/task-purpose.mjs` sits in the FIRST commit, which is also the measured shape: a loader is in the tree long
 * before the suite that reaches it, so the commit that has to know is the one that added the suite. The loader holds a
 * `host/dist-test` path in a constant exactly as `tools/lib/task-purpose.mjs:87` does, and a bare `import "./…"` names it
 * from the suite.
 */
function mjsOnlyCommit({ suite, relative = "tools/paired-companion-live-run.test.mjs" }) {
  const root = headTestRepository({
    files: {
      "host/src/hello.test.ts": "import test from 'node:test';\n",
      "tools/lib/task-purpose.mjs":
        'const COMPLETION_CONTRACT_ARTIFACT = "../../host/dist-test/extensions/stardew/stardew-completion-contracts.js";\n',
    },
  });
  writeFileSync(join(root, relative), suite, "utf8");
  git(root, ["add", "--", relative]);
  git(root, [
    "-c",
    "user.name=head-build-gate",
    "-c",
    "user.email=head-build@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--no-verify",
    "-m",
    "the suite that reaches the artifact",
  ]);
  return { root, relative };
}

const REACHING_SUITE = 'import { judge } from "./lib/task-purpose.mjs";\n\ntest("runs", () => {});\n';

test("a commit whose only changed file is a .mjs test that reaches the artifact compiles for it, unasked", () => {
  const { root, relative } = mjsOnlyCommit({ suite: REACHING_SUITE });
  const reading = headTests(root);
  assert.deepEqual(
    reading.rows.map((row) => row.path),
    [relative],
    "the population is the one changed .mjs file: no `ts` test is derived for the compile step",
  );
  assert.equal(reading.compile?.outcome, "passed", "the artifact the suite reaches is what makes the compile run");
  const lines = headTestsLines(reading);
  assert.equal(
    lines[1],
    "head_tests_artifact_need: examined 1 test(s) · artifact reached by 1 · declared 0 · stale declaration 0",
  );
  assert.match(
    lines.join("\n"),
    /head_tests_artifact_reached:tools\/paired-companion-live-run\.test\.mjs via tools\/lib\/task-purpose\.mjs/u,
  );
  assert.equal(reading.outcome, "passed");
});

test("the same commit without the reach compiles nothing, so it is the graph and not the file name that asks", () => {
  const { root, relative } = mjsOnlyCommit({ suite: 'test("runs", () => {});\n' });
  const reading = headTests(root);
  assert.equal(reading.compile, null, "no `ts` test and no artifact reach: the compile is not paid for");
  assert.equal(
    headTestsLines(reading)[1],
    "head_tests_artifact_need: examined 1 test(s) · artifact reached by 0 · declared 0 · stale declaration 0",
  );
  assert.deepEqual(
    reading.rows.map((row) => row.path),
    [relative],
  );
});

test("a declaration the graph does not confirm is a red, and the escape hatch still compiles", () => {
  const { root, relative } = mjsOnlyCommit({
    suite: 'export const needsHostArtifact = true;\n\ntest("runs", () => {});\n',
  });
  const reading = headTests(root);
  assert.equal(reading.compile?.outcome, "passed", "the escape hatch still asks for the compile");
  assert.equal(reading.outcome, "failed");
  const lines = headTestsLines(reading);
  assert.equal(
    lines[1],
    "head_tests_artifact_need: examined 1 test(s) · artifact reached by 0 · declared 1 · stale declaration 1",
  );
  assert.ok(
    lines.some((line) => line.startsWith(`head_tests_artifact_declaration_stale:${relative} `)),
    "the stale declaration is named, with the file that carries it",
  );
  const children = testChildren({ child: { exit: 0, output: "ℹ tests 1\nℹ pass 1\nℹ fail 0\n" } });
  const { report, rendered } = run({
    root,
    layers: [GREEN("host"), GREEN("mod")],
    run: (command, args, options) =>
      args[0] === "-e" ? spawnSync(command, args, options) : children(command, args, options),
  });
  assert.equal(report.status, "failed");
  assert.equal(rendered.exitCode, 1, "a stale declaration is a red commit, not a note");
});

test("an artifact reading that read no module of the graph is blocked, never answered reached by zero", () => {
  const { root } = mjsOnlyCommit({ suite: REACHING_SUITE });
  const reading = headTests(root, { read: () => null });
  assert.equal(reading.outcome, "blocked");
  assert.equal(reading.code, "head_tests_artifact_need_not_measured");
  assert.equal(reading.artifactNeed.modules, 0);
  assert.match(headTestsLines(reading)[0], /^head_tests_blocked: head_tests_artifact_need_not_measured - /u);
});

test("junctionPlan includes dialogue-web/node_modules when present so head_tests browser suites resolve playwright and vite", () => {
  const root = scratch("junction-root");
  const worktree = scratch("junction-wt");
  mkdirSync(join(root, "node_modules"), { recursive: true });
  mkdirSync(join(root, "host", "node_modules"), { recursive: true });
  mkdirSync(join(root, "dialogue-web", "node_modules"), { recursive: true });
  const plan = junctionPlan({ worktree, root });
  assert.deepEqual(
    plan.map((entry) => entry.link),
    [
      join(worktree, "node_modules"),
      join(worktree, "host", "node_modules"),
      join(worktree, "dialogue-web", "node_modules"),
    ],
  );
});

test("buildWorkspacePackages compiles committed workspace tsconfig before Host runs and reports diagnostics on failure", () => {
  const worktree = scratch("workspace-pkg-wt");
  mkdirSync(join(worktree, "host", "node_modules", "typescript", "lib"), { recursive: true });
  mkdirSync(join(worktree, "packages", "voice-protocol"), { recursive: true });
  writeFileSync(join(worktree, "host", "node_modules", "typescript", "lib", "tsc.js"), "");
  writeFileSync(join(worktree, "packages", "voice-protocol", "tsconfig.json"), "{}");

  const calls = [];
  const passed = buildWorkspacePackages({
    worktree,
    run: (command, args) => {
      calls.push([command, ...args]);
      return { status: 0, error: null };
    },
  });
  assert.equal(passed?.outcome, "passed");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(-2), ["--project", "packages/voice-protocol/tsconfig.json"]);

  const failed = buildWorkspacePackages({
    worktree,
    run: (_command, _args, options) => {
      writeSync(options.stdio[1], "packages/voice-protocol/src/v2.ts(10,3): error TS2322: bad\n");
      return { status: 2, error: null };
    },
  });
  assert.equal(failed?.outcome, "failed");
  assert.equal(failed?.name, "host");
  assert.equal(failed?.exitCode, 2);
  assert.equal(failed?.diagnostics.length, 1);
});

test("reapStaleHeadBuildWorktrees removes dead-PID trees without touching live-PID dirs or junction targets", () => {
  const root = makeRepository({ "vendor/sub/index.js": "export {};\n" });
  const container = scratch("hb-reap-container");
  const targetModules = scratch("hb-live-node-modules");
  const markerFile = join(targetModules, "keep-me.txt");
  writeFileSync(markerFile, "intact", "utf8");

  const deadTree = join(container, "gb-head-build-999001");
  const runner = gitRunnerFor(root);
  const added = runner(["worktree", "add", "--detach", deadTree, "HEAD"], root);
  assert.equal(added.status, 0);
  symlinkSync(targetModules, join(deadTree, "node_modules"), "junction");

  const liveTree = join(container, "gb-head-build-999002");
  mkdirSync(liveTree, { recursive: true });
  const foreignDir = join(container, "unrelated-dir");
  mkdirSync(foreignDir, { recursive: true });

  const result = reapStaleHeadBuildWorktrees({
    container,
    root,
    git: runner,
    currentPid: 999003,
    isPidAlive: (pid) => pid === 999002,
  });

  assert.equal(result.examined, 2);
  assert.deepEqual(result.removed, [{ path: deadTree, pid: 999001 }]);
  assert.deepEqual(result.active, [{ path: liveTree, pid: 999002 }]);
  assert.equal(existsSync(deadTree), false);
  assert.equal(existsSync(liveTree), true);
  assert.equal(existsSync(foreignDir), true);
  assert.equal(readFileSync(markerFile, "utf8"), "intact");
  const worktreeList = runner(["worktree", "list", "--porcelain"], root).stdout;
  assert.equal(worktreeList.includes("gb-head-build-999001"), false);
});

test("runHeadBuild reaps dead-PID leftovers inside container automatically before creating its own worktree", () => {
  const root = makeRepository();
  const container = scratch("hb-autorun-container");
  const deadTree = join(container, "gb-head-build-888001");
  mkdirSync(deadTree, { recursive: true });
  writeFileSync(join(deadTree, "leftover.txt"), "stale", "utf8");

  const report = runHeadBuild({
    root,
    container,
    layers: [GREEN("host"), GREEN("mod")],
    git: gitRunnerFor(root),
    isPidAlive: () => false,
  });

  assert.equal(report.status, "passed");
  assert.equal(existsSync(deadTree), false);
});

test("runLayer builds workspace preProjects before host typecheck and reports preProject errors", () => {
  const root = scratch("hb-preproject-root");
  const preProj = "packages/voice-protocol/tsconfig.json";
  mkdirSync(dirname(join(root, preProj)), { recursive: true });
  writeFileSync(join(root, preProj), "{}\n", "utf8");

  const calls = [];
  const layer = {
    name: "host",
    command: process.execPath,
    args: ["host/node_modules/typescript/lib/tsc.js", "--project", "host/tsconfig.json", "--noEmit"],
    preProjects: [preProj],
    diagnostic: /error TS\d+/u,
  };
  const passed = runLayer({
    layer,
    root,
    run: (_cmd, args) => {
      calls.push(args);
      return { status: 0, error: null, pid: 1 };
    },
  });
  assert.equal(passed.outcome, "passed");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ["host/node_modules/typescript/lib/tsc.js", "--project", preProj]);

  const red = runLayer({
    layer,
    root,
    run: (_cmd, args, opts) => {
      if (args.includes(preProj)) {
        writeSync(opts.stdio[1], "packages/voice-protocol/src/index.ts(1,1): error TS2304: nope\n");
        return { status: 2, error: null, pid: 1 };
      }
      throw new Error("main host compile must not run when preProject failed");
    },
  });
  assert.equal(red.outcome, "failed");
  assert.equal(red.exitCode, 2);
  assert.deepEqual(red.diagnostics, ["packages/voice-protocol/src/index.ts(1,1): error TS2304: nope"]);
});

test("testFileArgs loads dialogue-web tsx loader when present and buildDialogueWebDist runs vite build", () => {
  const worktree = scratch("hb-dialogue-web");
  const testPath = "dialogue-web/tests/i18n.test.mjs";
  assert.deepEqual(testFileArgs({ worktree, test: { path: testPath, runner: "node" } }), ["--test", testPath]);

  const tsxLoader = join(worktree, DIALOGUE_WEB_TSX_LOADER);
  mkdirSync(dirname(tsxLoader), { recursive: true });
  writeFileSync(tsxLoader, "// tsx loader\n", "utf8");
  const withTsx = testFileArgs({ worktree, test: { path: testPath, runner: "node" } });
  assert.equal(withTsx[0], "--import");
  assert.equal(withTsx[1].endsWith("/dialogue-web/node_modules/tsx/dist/loader.mjs"), true);
  assert.deepEqual(withTsx.slice(2), ["--test", testPath]);

  assert.equal(buildDialogueWebDist({ worktree }).outcome, "not_measured");

  const viteBin = join(worktree, DIALOGUE_WEB_VITE);
  mkdirSync(dirname(viteBin), { recursive: true });
  writeFileSync(viteBin, "// vite\n", "utf8");
  const calls = [];
  const built = buildDialogueWebDist({
    worktree,
    run: (_cmd, args, opts) => {
      calls.push({ args, cwd: opts.cwd });
      return { status: 0, error: null, pid: 1 };
    },
  });
  assert.equal(built.outcome, "passed");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { args: [viteBin, "build"], cwd: join(worktree, "dialogue-web") });
});

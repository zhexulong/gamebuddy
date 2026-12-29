/**
 * Does the COMMIT build? Both layers, from committed bytes only.
 *
 * THE DEFECT. `prelive`'s L2 build and `pnpm typecheck` both read the WORKING TREE, so a commit whose consumers need a
 * declaration that exists only in somebody's uncommitted file is green for as long as that file is on disk. Measured
 * four times on 2026-11-25, and no rung of the ladder could see any of it:
 *
 *   `cb8e91c7`, `8264f967` (Host side)   the host typechecked against a `program-status-wait.ts` member another lane had
 *                                        not committed, so HEAD failed `TS2769` while the product tree was green
 *   `8264f967` (Mod side)                the commit referenced `FarmhandIntegerArgumentBound`/`FarmhandStringArgumentBound`
 *                                        and committed no definition
 *   `f6ea803a`                           red in both languages at once, green on disk
 *
 * A green working tree is not evidence about a commit. This gate is the reading that says so, and it adds no compile
 * authority of its own - see the next paragraph, which is what this lane cost to learn.
 *
 * THE MOD HALF IS WIRING, NOT COVERAGE. `gates/stardew/check-csharp-compile.mjs` already owns it: `git ls-files
 * '*.csproj'` as the population, four documented exclusions each printing its cost, and `error CS####` as "committed
 * source that does not compile". Measured 2026-11-25 by running it inside a clean worktree at `6574f2b0`: 83.2 s,
 * `csharp_compile projects=30 compiled=24 excluded=4 failed=2`, the two failures being `GameBuddy.Stardew.csproj` and
 * the integration suite, both naming the same `BridgeSession.cs(443,13): error CS0246` this lane found by hand. So it
 * compiles the Mod project on a machine with the game (the mod build package finds the Steam folder by itself; the
 * `EXCLUSIONS` row stands for the machines where it cannot, and prints that cost there). What it has never had is a rung,
 * and what it cannot do alone is read a COMMIT: it builds the tree it lives in. Run from inside this gate's worktree it
 * builds the commit, and there is still exactly one spelling of which C# projects exist and how each is judged.
 *
 * WHAT IT DOES, in four steps, each of which is why the next one is believable:
 *
 *   1. resolve the ref (`--rev`, default `HEAD`) to a sha;
 *   2. `git worktree add --detach` a throwaway worktree at that sha;
 *   3. prove the worktree IS that commit and nothing else: `rev-parse HEAD` equals the resolved sha and
 *      `status --porcelain` is empty. A worktree carrying anything else is not the commit's bytes, so the run is BLOCKED
 *      rather than measured;
 *   4. run BOTH layers there, and print each one's own exit code:
 *
 *        host  `node host/node_modules/typescript/lib/tsc.js --project host/tsconfig.json --noEmit` - the command
 *              `pnpm typecheck` runs, which is the one that cannot see a missing committed file. Nothing else in this
 *              repository typechecks a commit: the two host incidents above had no gate at all.
 *        mod   `node gates/stardew/check-csharp-compile.mjs`, run FROM the worktree, so that gate's project population,
 *              classifications and exclusions are the commit's own bytes. Its `*_excluded:` lines are printed with it:
 *              a layer that measured a narrower population than the tree says so in this gate's output.
 *
 * THE THIRD READING, added 2026-11-25: THE COMMIT'S OWN TESTS. Both layers above compiling is not the commit's tests
 * passing, and nothing in this tree ran a commit's tests on its own bytes. Measured at `cc3469a8`: `host=0 mod=0
 * errors=0` from the two layers above, and `host/src/hello-ack-refusal-naming.test.ts` - which imports the `protocol.ts`
 * the commit changed - ran 2 tests of which 1 passed and 1 failed. The commit shipped a test at 1/2 on its own bytes and
 * the first reading that noticed was a game launch. So a third reading runs the tests the commit's own file list derives,
 * inside the same worktree:
 *
 *   head_tests files=<n> passed=<n> failed=<n>   the derivation is `gates/arch/head-test-population.mjs` - a changed test
 *                                               file runs itself, a changed module runs the suites named for it, and a
 *                                               changed TypeScript module runs the suites that import it. That last rule
 *                                               is what finds the red above: no test is named for `protocol.ts`, and 105
 *                                               of the commit's suites import it.
 *
 * It is a THIRD READING rather than a second gate: the worktree, the cleanliness proof, the deadline and the cleanup are
 * the ones above, and the commit is compiled once for the tests (`host/tsconfig.test.json`, into the worktree's own
 * `host/dist-test`). Each test file is one child, its own exit code and its own deadline, so a red file names itself
 * instead of hiding inside a suite total.
 *
 * THE WORKING TREE IS THE COMMIT'S, SO NOBODY ELSE'S BYTES ARE MEASURED - and three things are not the commit's bytes and
 * say so rather than pretending: the compiler and dependency tree are junctioned from this checkout (as above); the
 * native helper pairs the Host suite's preload VERIFIES (`host/native/<name>/.dist`) are hard-linked from this checkout,
 * because a junction is refused by the pair's own reparse-point check - so they are build outputs of this machine, not
 * files of the commit; and the test project's TYPE errors are allowed to emit (`--noEmitOnError false`) because this
 * tree's test project type-checks red by design (`host/scripts/test-typecheck-baseline.json` records the count), and
 * refusing to emit would hide a red test behind a type error the tree already tolerated.
 *
 * THE PAIR IS THE VERDICT, and it is one line so that neither layer's green can be read as the tree's:
 *
 *   head_build ref=<sha> host=<exit> mod=<exit> errors=<n>
 *
 * Neither layer is skipped to save time, and `errors=` counts compiler diagnostics across both - de-duplicated, because
 * MSBuild prints each C# error once per failing project and once again in its summary, and a failed layer that printed
 * no diagnostic is named separately (`head_build_failed_without_a_diagnostic`), because `errors=0` beside a non-zero
 * exit is the reading that makes a reader trust the wrong half.
 *
 * THE HOST LAYER'S DEPENDENCIES ARE JUNCTIONED, NOT INSTALLED. A bare worktree has no `node_modules`, and a fresh
 * `pnpm install` costs minutes and a package source; the two entries `tsc` resolves are junctioned from this checkout
 * (`node_modules`, `host/node_modules`), as `tools/new-lane-worktree.mjs` documents. What that costs is stated rather
 * than hidden: the compiler and the dependency tree are THIS checkout's, so the layer proves "this commit's sources
 * compile against the installed workspace", not "a fresh install of this commit's lockfile resolves". The Mod layer
 * needs no junction at all: MSBuild restores from the global packages folder.
 *
 * THE FOLDER-PICKER `.dist` PAIR IS NOT NEEDED, and nothing here copies one. That pair is required by the live-run kit's
 * PIN (§4c) because its §4 generation build consumes it. This gate runs neither that phase nor a `dotnet publish`, so a
 * checkout with no `.dist` anywhere still gets both verdicts. The shared cache stays untouched: nothing is written
 * outside the throwaway worktree, and this checkout is never written to.
 *
 * COST, measured 2026-11-25 on this machine with nothing else building: `git worktree add` + removal 3.9 s / 0.4 s, the
 * host layer 9.2-25.5 s depending on how much it has to say, and the Mod layer 83.2 s cold (30 projects). The combined
 * reading is therefore ~100 s - more than L0's whole rung and comparable to `prelive` L2's own 84 s Host artifact build,
 * which is why it is a rung of its own (`l2b`, after `l2`) rather than a member of the millisecond rung, and why
 * `--skip-compile` skips it with that flag's own meaning ("do not pay a compile"). Every run says which of the two it
 * did: a skipped rung prints `not measured: --skip-compile`.
 *
 * THE THIRD READING'S COST is the commit's, not a constant: nothing is compiled or run when the commit touched no file a test
 * names (measured at `ebbd09fa`, whose one `knife.json`-shaped change derived `population=0`: 0 s), while a commit that
 * touches `host/src/extensions/stardew/bridge/protocol.ts` derives that file's 105 importing suites - one 13.8-19.1 s emit of the Host test project
 * plus one child per file, 177 s measured for the 105. That is why the reading is FOLDED INTO this rung: the worktree, the
 * cleanliness proof and the host compile are already paid for here, and a second rung would compile the same commit twice.
 * A file that hits its five-minute deadline is `head_tests_file_timeout:` and counts as red, so a slow tree cannot read as
 * a green one.
 *
 * WHAT WOULD MAKE THIS VACUOUS, and what stops each - the list is the gate:
 *
 *   * reading the working tree (the defect itself): a detached worktree at the resolved sha, plus the two proofs above;
 *     and the Mod authority is spawned from the worktree, so it reads the commit's project list rather than the lane's;
 *   * one layer's green standing for the tree: both layers always run, the pair carries both exit codes, and a layer
 *     that could not run is `not measured` with its reason - never a zero;
 *   * a stale `bin/`/`obj/` from a shared root masking a failure: the worktree is new and both are gitignored, so a
 *     failing commit starts from no build output at all;
 *   * a hung build reported as a pass: each layer has a deadline, a layer that hits it FAILS with
 *     `head_build_layer_timeout:<layer>:<ms>`, and the layer's whole tree is then killed by its exact pid
 *     (`taskkill /T`), because `spawnSync`'s own deadline reaches only the process it started: measured 2026-11-25, the C#
 *     layer at `1fbfac9b` outlived a ten-minute deadline that way (its grandchild held the output pipe) and left two
 *     `check-csharp-compile` processes behind, so the layer's output now goes to a FILE, which has no reader to wait for;
 *   * a run that measured nothing exiting 0: a reading with no layer verdict is `head_build_blocked`, exit 2;
 *   * a leftover worktree (disk, and a stale registration): `finally` removes the junctions and then the worktree on
 *     every path, including a layer that threw or was killed by its deadline, and a removal that fails is named
 *     (`head_build_worktree_left`) with exit 2 rather than swallowed. A HARD kill (TerminateProcess, `kill -9`) cannot
 *     run any JavaScript and is the one case this cannot cover; each run owns a pid-named path and refuses to reuse an
 *     existing one, so a leftover from such a kill can never be measured by the next run.
 *   * the tests reading read as a subset of the pair: `head_tests` is its own line with its own counts, a red file is named
 *     on that line and again per file, and a commit that derived no test prints the reason it derived none instead of
 *     silence;
 *   * a skipped test read as a passed one: `head_tests_skipped:` is its own word and is NOT counted in `files=`; a derived
 *     population whose every file was skipped is `head_tests_nothing_measured` (exit 2), because a suite that ran nothing
 *     agrees with itself. A skip has to be EARNED by the prerequisite, not by a word in the child's output: the only
 *     environment skip is dotnet's own `NETSDK1004` naming a file this gate then checks is really absent, in a worktree
 *     that holds no `project.assets.json` at all (`missingRestoreAssets`); a failing child that merely mentions the assets
 *     file is a red;
 *   * a baseline read as three different answers: `tools/head-tests-baseline.json` absent means no debt is recorded (the
 *     report says so on its own `head_tests_baseline_absent:` line and every red stays a failure), a document the reader
 *     does not accept is `head_tests_baseline_unreadable` (exit 2, never an empty baseline), and a recorded red is the
 *     `baselined=` count that is neither a pass nor a failure;
 *   * a population derived from the WORKING TREE: the file list is `git diff-tree <rev>` and the tests, their import
 *     specifiers and their bytes are read from the worktree this gate proved is the commit - so a lane's uncommitted test
 *     cannot enter the population it is being judged by.
 *
 * NOT MEASURED is its own word, on its own line, and it is what an environment gap prints:
 *
 *   head_build_mod_skipped: <reason>     this commit has no `gates/stardew/check-csharp-compile.mjs` (very old refs), or
 *                                        `dotnet` is not on PATH; the Mod was not compiled here.
 *   head_build_host_skipped: <reason>    `host/node_modules/typescript` is absent from this checkout.
 *   head_build_blocked: <code> - <detail>   the reading could not be taken at all (no git, an unresolvable ref, an
 *                                        unclean worktree, a path already in use). Exit 2.
 *
 * Each of the first two is a `*_skipped:` line, the marker `tools/prelive.mjs` and
 * `gates/meta/check-ci-coverage.mjs` both read as "measured nothing": the run is counted apart from a pass instead of
 * becoming one.
 *
 * USAGE:
 *   node gates/arch/check-head-build.mjs                       # HEAD, both layers
 *   node gates/arch/check-head-build.mjs --rev 8264f967         # any commit, same two layers
 *   node gates/arch/check-head-build.mjs --worktree D:/scratch/hb --keep   # a chosen path, and do not remove it
 *
 * `GAMEBUDDY_HEAD_BUILD_DIR` puts the throwaway worktree somewhere other than the system temporary directory (a machine
 * whose `C:` is full points it at another drive).
 *
 * PINS, read by this gate on 2026-11-25 (the pair is the verdict, and a green host beside a red Mod is the reading no rung
 * could report):
 *
 *   head_build ref=8264f9678d47 host=2 mod=1 errors=16
 *   head_build ref=f6ea803ae89c host=2 mod=1 errors=9
 *   head_build ref=cdf24e8588c3 host=0 mod=1 errors=8
 *   head_build ref=29f9bd8615cd host=0 mod=0 errors=0
 *
 * The first three were read while the product working tree compiled in both languages, which is the defect. The fourth is
 * the same gate green, on the commit that landed the Mod half of the repair (`6018801f` moved the destination search to
 * the Host and left its only call site on the Mod): the reading can pass, so it is a rung rather than a standing red.
 *
 * red-proof: history  `8264f967` -> `head_build ref=8264f9678d47 host=2 mod=1 errors=16`: eight host diagnostics beside
 *   eight C# project failures, the pair a single reading would have collapsed into "red" without saying which layer
 * red-proof: history  `f6ea803a` -> `head_build ref=f6ea803ae89c host=2 mod=1 errors=9`: both layers red at one commit
 *   while the working tree that supplied the missing host declaration was green, which is the defect this gate exists for
 * red-proof: history  `cdf24e85` -> `head_build ref=cdf24e8588c3 host=0 mod=1 errors=8`: a host-green commit whose Mod
 *   does not compile
 * red-proof: history  `29f9bd86` -> `head_build ref=29f9bd8615cd host=0 mod=0 errors=0`, exit 0: the same gate green on
 *   the first commit whose committed bytes build in both languages
 * red-proof: inject  a green host layer beside a red Mod layer -> `host=0 mod=1 errors=1` and exit 1, on real `git init`
 *   repositories through the gate's own code (gates/arch/check-head-build.test.mjs)
 * red-proof: inject  a layer whose child outlives its deadline -> `head_build_layer_timeout:mod:300ms`, the layer failed,
 *   and the worktree is gone; a layer that throws -> `head_build_threw` with the same clean path
 * red-proof: inject  a worktree whose `status --porcelain` is not empty -> `head_build_worktree_not_clean`, exit 2: the
 *   commit's bytes are never measured
 */

// source-invariant: reads no file of this tree's source - openSync/readFileSync below are the CHILD's output log
// source-expiry: when spawnSync can bound a whole process tree on this platform, the log file stops being the fix here

export const gateDeclaration = {
  id: "check-head-build",
  domain: "arch",
  tier: "l2",
  kind: "contract",
};

import { spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  globSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { runGateMain } from "../../tools/lib/gate-preamble.mjs";
import { applyGameRuntimeMaterializerTestOverlay } from "../../host/scripts/test-artifact-overlay.mjs";
import { COPIED_TEST_ARTIFACT_ASSETS } from "../../host/scripts/test-artifact-build-manifest.mjs";
import { repositoryRoot as findRepositoryRoot } from "../../tools/lib/repository-root.mjs";
import { cleanOutputLines } from "../../tools/lib/subprocess-output.mjs";
import {
  HEAD_TESTS_BASELINE_PATH,
  headTestsBaselineDocument,
  headTestsBaselineRow,
  judgeHeadTests,
  readHeadTestsBaseline,
} from "./head-tests-baseline.mjs";
import {
  ARTIFACT_GRAPH_BUDGET,
  commitChangedPaths,
  deriveArtifactNeed,
  deriveHeadTestPopulation,
  listTestFiles,
  readCommitFile,
} from "./head-test-population.mjs";

const REPOSITORY_ROOT = findRepositoryRoot(import.meta.url);

/** The two layers' own inputs, declared here so a moved project is one edit and the header cannot drift from the code. */
export const HOST_TYPESCRIPT = "host/node_modules/typescript/lib/tsc.js";
export const HOST_PROJECT = "host/tsconfig.json";
export const WORKSPACE_PACKAGE_PROJECTS = ["packages/voice-protocol/tsconfig.json"];

/**
 * The Host's own suite: the project its tests are compiled from, the preload every compiled test runs under, and the
 * build outputs that preload verifies against this checkout.
 *
 * `noEmitOnError` is why the compile below passes `--noEmitOnError false` rather than taking the project's own word: this
 * tree's test project does NOT type-check clean, deliberately - `host/scripts/test-typecheck-baseline.json` records the
 * count as debt - so the project as declared would emit nothing at most commits, and this layer would report
 * `head_tests_skipped:` for every test of a commit whose tests are what it was asked about.
 */
export const HOST_TEST_PROJECT = "host/tsconfig.test.json";
export const HOST_TEST_BOOTSTRAP = "host/scripts/compiled-test-bootstrap.mjs";
export const DIALOGUE_WEB_TSX_LOADER = "dialogue-web/node_modules/tsx/dist/loader.mjs";
export const DIALOGUE_WEB_VITE = "dialogue-web/node_modules/vite/bin/vite.js";
export const DIALOGUE_WEB_MANIFEST_TEST = "dialogue-web/tests/manifest-boundary.test.mjs";
export const NATIVE_HELPER_ROOTS = ["host/native-rs"];
export const RECLAIMER_HELPER_PAIR = "host/native-rs/gamebuddy-win-helper/.dist/win-x64";
export const TEST_ARTIFACT_NATIVE_HELPER_DESTINATION = "native/windows-native-helper/win-x64";
const RECLAIMER_HELPER_FILES = ["gamebuddy-win-helper.exe", "windows-native-helper.manifest.json"];

/** One test file gets five minutes; a file still running then is named as failed, never counted as a pass. */
export const TEST_FILE_TIMEOUT_MS = 5 * 60_000;

/**
 * A `.test.mjs` THAT NEEDS A COMPILED HOST MODULE NEEDS THE COMPILE, and the need is DERIVED rather than declared.
 *
 * <p>
 * `measureHeadTests` compiles this checkout's Host tests only when the population holds a `ts` test, so a commit whose
 * changed files are all `.mjs` used to run its tests against a worktree with no `host/dist-test` - which is gitignored
 * (`.gitignore:43,118`) and therefore never in a fresh checkout. A test that loads a Host module lazily, the way
 * `tools/lib/task-purpose.mjs:87` does on purpose, then throws at the first day report and leaves handles open: MEASURED
 * `27e5889dd` - `✖ one launch prints four slice lines…` at 2 337 ms, then silence until the 300 s file budget killed the
 * tree, on a commit whose only changed files were `.mjs`.
 * </p>
 * <p>
 * THE FIRST REPAIR ASKED THE FILE TO SAY SO (`export const needsHostArtifact = true`), which worked and waited for a human:
 * a suite that needs the artifact without the line still hung, and the line was written only after somebody was bitten. So
 * the default is now the derivation - `deriveArtifactNeed` walks each `node` test's own import graph for a module that
 * names a `host/dist*` path - and the declaration survives as the escape hatch for a reach a specifier walk cannot see.
 * The two failures are then different: a suite that reaches the artifact is compiled whether or not anyone wrote the line,
 * and a line whose graph reaches NOTHING is reported (`head_tests_artifact_declaration_stale`, a red) because a
 * declaration that has outlived its reason is how the next reader is told to compile something nobody needs.
 * </p>
 */

/**
 * The Mod side's ONE compile authority, which this gate runs rather than restating.
 *
 * `gates/stardew/check-csharp-compile.mjs` owns the project population (`git ls-files '*.csproj'`), the four documented
 * exclusions with their cost, and the rule that a `CS####` diagnostic is committed source that does not compile. What it
 * has never had is a home in the ladder, and what it cannot do on its own is read a COMMIT - it builds the tree it lives
 * in, which is the blind spot. Run from inside this gate's worktree it builds the commit, and there is still exactly one
 * spelling of "which C# projects exist and how each is judged".
 */
export const MOD_GATE = "gates/stardew/check-csharp-compile.mjs";

/** A layer that has not finished in ten minutes has not measured anything a reader can act on. */
export const LAYER_TIMEOUT_MS = 10 * 60_000;

const MAX_OUTPUT = 32 * 1024 * 1024;

/** A TypeScript diagnostic carries `error TS####`; a C# one carries `error CS####`, in any locale. */
const HOST_DIAGNOSTIC = /(?:^|\s)error TS\d+/u;
const MOD_DIAGNOSTIC = /error CS\d{4}/u;

const usage =
  "usage: node gates/arch/check-head-build.mjs [--rev <rev>] [--worktree <dir>] [--keep] [--update-head-tests-baseline]";

/**
 * The two layers, as data. Each names the program that decides it, and the Mod layer's program is the tree's existing
 * compile authority rather than a second `dotnet build` invocation: the argument is a path relative to the worktree, so
 * the gate runs from the commit's own copy.
 */
export function buildLayers() {
  return [
    {
      name: "host",
      command: process.execPath,
      args: [HOST_TYPESCRIPT, "--project", HOST_PROJECT, "--noEmit"],
      preProjects: ["packages/voice-protocol/tsconfig.json"],
      diagnostic: HOST_DIAGNOSTIC,
      skipReason: (root) =>
        existsSync(join(root, HOST_TYPESCRIPT)) ? null : `${HOST_TYPESCRIPT} is not in this checkout`,
    },
    {
      name: "mod",
      command: process.execPath,
      args: [MOD_GATE],
      diagnostic: MOD_DIAGNOSTIC,
      skipReason: (root) => (existsSync(join(root, MOD_GATE)) ? null : `${MOD_GATE} is not in this commit`),
    },
  ];
}

/**
 * Kill the layer's whole tree, by the one PID `spawnSync` reports: `taskkill /T` on an exact pid (never a name), and a plain
 * signal elsewhere. `spawnSync`'s own deadline reaches only the process it started, and a build that leaves workers behind
 * survives it - which is how the deadline became a hang instead of a verdict.
 */
function killTree(pid) {
  if (typeof pid !== "number") return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** `git` in one place, so every reading below is the same call and a failure is a value rather than a throw. */
export function gitRunner({ root = REPOSITORY_ROOT } = {}) {
  return (args, cwd = root) => {
    const outcome = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: MAX_OUTPUT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      status: typeof outcome.status === "number" ? outcome.status : 1,
      stdout: outcome.stdout ?? "",
      stderr: outcome.stderr ?? "",
      error: outcome.error ?? null,
    };
  };
}

/** A junction is removed with `unlink`, never recursively: recursion through a reparse point deletes the real tree. */
function removeJunction(path) {
  try {
    unlinkSync(path);
  } catch {
    // Nothing to unlink: never created, or already gone.
  }
}

/** The reason this reading could not be taken, in the one word the caller reads. */
const blocked = (code, detail) => ({ blocked: { code, detail } });

/** A reading that did not happen: never a pass, and exit 2 at the CLI, whatever the cause. */
const blockedReading = (rev, code, detail) => ({ status: "blocked", rev, layers: [], errors: 0, code, detail });

/** Resolve `rev` to a commit sha, or say why not. */
export function resolveCommit({ rev = "HEAD", git = gitRunner() } = {}) {
  const outcome = git(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  const sha = outcome.stdout.trim();
  if (outcome.status !== 0 || sha === "")
    return blocked("head_build_ref_unresolved", `${rev} does not resolve to a commit (${firstLine(outcome)})`);
  return { sha };
}

/**
 * The two proofs that the worktree holds the commit and nothing else.
 *
 * A `git worktree add --detach` is clean by construction, which is exactly why an unclean one has to be refused: it means
 * something wrote into it (a shared build root, a copied `node_modules`, another lane's overlay) and the reading would
 * then be about those bytes. `rev-parse HEAD` is the second half: a path that exists and holds a DIFFERENT commit is the
 * same defect with a clean status.
 */
export function worktreeBlockedReason({ git, worktree, revision }) {
  const head = git(["rev-parse", "HEAD"], worktree);
  const resolved = head.stdout.trim();
  if (resolved !== revision)
    return blocked(
      "head_build_worktree_wrong_revision",
      `${worktree} is at ${resolved || "(unreadable)"}, not ${revision}`,
    );
  const porcelain = cleanOutputLines(git(["status", "--porcelain"], worktree).stdout).filter((line) => line !== "");
  if (porcelain.length > 0)
    return blocked(
      "head_build_worktree_not_clean",
      `${porcelain.length} path(s) differ from the commit, so these are not its bytes: ${porcelain.slice(0, 3).join(" · ")}`,
    );
  return null;
}

/** The first non-empty line of a child's output, capped: what a reader needs from a git refusal. */
function firstLine(outcome) {
  const line = cleanOutputLines(`${outcome.stderr ?? ""}${outcome.stdout ?? ""}`).find((entry) => entry !== "");
  return line === undefined ? "(it printed nothing)" : line.slice(0, 200);
}

/**
 * One child whose output goes to a FILE, not a pipe, and that is load-bearing: `spawnSync` waits for its pipes to close,
 * so a build whose grandchildren inherit them keeps this call alive long after the deadline killed the process it
 * started. Measured 2026-11-25: the C# layer at `1fbfac9b` outlived its ten-minute deadline by four minutes that way, and
 * left two `check-csharp-compile` processes behind. A file has no such reader to wait for.
 *
 * One function, because the compile layers and the test children below need the same guarantee and a second copy of it is
 * the copy that forgets the file.
 */
export function runToLog({ command, args, cwd, run = spawnSync, timeoutMs, logPath }) {
  const descriptor = openSync(logPath, "w");
  const startedAt = Date.now();
  let outcome;
  try {
    outcome = run(command, args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: timeoutMs,
      stdio: ["ignore", descriptor, descriptor],
    });
  } finally {
    closeSync(descriptor);
  }
  const ms = Date.now() - startedAt;
  let captured = "";
  try {
    captured = readFileSync(logPath, "utf8");
  } finally {
    rmSync(logPath, { force: true });
  }
  return { outcome, ms, lines: cleanOutputLines(captured).filter((line) => line !== "") };
}

/**
 * One layer, run once.
 *
 * `outcome` has three values and they are not two: `not_measured` is the environment refusing (no compiler, no game
 * folder), `failed` is the commit refusing, `passed` is the compiler agreeing. Only the last two say anything about the
 * commit, which is why `not_measured` never becomes a zero.
 */
function layerVerdictFromRun({ layer, outcome, ms, lines, timeoutMs }) {
  // One diagnostic per fact: MSBuild prints each C# error once per failing project and once again in its summary.
  const diagnostics = [...new Set(lines.filter((line) => layer.diagnostic.test(line)))];
  // What the layer DECLARES it did not cover: the C# authority prints one line per project it excluded, with the cost,
  // and a reader of this gate's output has to see that the population it measured was narrower than the tree.
  const notCovered = lines.filter((line) => /_excluded:/u.test(line));
  const base = { name: layer.name, ms, diagnostics, notCovered, tail: lines.slice(-3) };
  if (outcome.error?.code === "ENOENT")
    return { ...base, outcome: "not_measured", exitCode: null, reason: `\`${layer.command}\` is not on PATH here` };
  if (outcome.error?.code === "ETIMEDOUT") {
    killTree(outcome.pid);
    return {
      ...base,
      outcome: "failed",
      exitCode: null,
      reason: `head_build_layer_timeout:${layer.name}:${timeoutMs}ms`,
    };
  }
  const exitCode = typeof outcome.status === "number" ? outcome.status : 1;
  return { ...base, outcome: exitCode === 0 ? "passed" : "failed", exitCode };
}

export function runLayer({ layer, root, run = spawnSync, timeoutMs = LAYER_TIMEOUT_MS, logDirectory = tmpdir() }) {
  const skipReason = layer.skipReason?.(root) ?? null;
  if (skipReason !== null)
    return {
      name: layer.name,
      outcome: "not_measured",
      exitCode: null,
      ms: 0,
      diagnostics: [],
      notCovered: [],
      tail: [],
      reason: skipReason,
    };
  let preMs = 0;
  for (const [index, preProject] of (layer.preProjects ?? []).entries()) {
    if (!existsSync(join(root, preProject))) continue;
    const preRun = runToLog({
      command: layer.command,
      args: [HOST_TYPESCRIPT, "--project", preProject],
      cwd: root,
      run,
      timeoutMs,
      logPath: join(logDirectory, `head-build-${layer.name}-pre-${index}-${process.pid}.log`),
    });
    preMs += preRun.ms;
    const preVerdict = layerVerdictFromRun({ layer, ...preRun, ms: preMs, timeoutMs });
    if (preVerdict.outcome !== "passed") return preVerdict;
  }
  const mainRun = runToLog({
    command: layer.command,
    args: layer.args,
    cwd: root,
    run,
    timeoutMs,
    logPath: join(logDirectory, `head-build-${layer.name}-${process.pid}.log`),
  });
  return layerVerdictFromRun({ layer, ...mainRun, ms: preMs + mainRun.ms, timeoutMs });
}

/** Every layer's verdict, in the order they are declared: nothing is skipped to save time. */
function readLayers({ layers, root, run, timeoutMs }) {
  return layers.map((layer) => runLayer({ layer, root, run, timeoutMs }));
}

/**
 * Compiles workspace packages consumed via relative pnpm symlinks inside the detached worktree
 * from committed bytes before Host type-checking or compiled Host tests resolve them.
 */
export function buildWorkspacePackages({
  worktree,
  run = spawnSync,
  timeoutMs = LAYER_TIMEOUT_MS,
  logDirectory = tmpdir(),
}) {
  const projects = WORKSPACE_PACKAGE_PROJECTS.filter((project) => existsSync(join(worktree, project)));
  if (projects.length === 0 || !existsSync(join(worktree, HOST_TYPESCRIPT))) return null;
  for (const project of projects) {
    const { outcome, ms, lines } = runToLog({
      command: process.execPath,
      args: [HOST_TYPESCRIPT, "--project", project],
      cwd: worktree,
      run,
      timeoutMs,
      logPath: join(logDirectory, `head-build-workspace-${process.pid}.log`),
    });
    const diagnostics = [...new Set(lines.filter((line) => HOST_DIAGNOSTIC.test(line)))];
    if (outcome.error?.code === "ETIMEDOUT") {
      killTree(outcome.pid);
      return {
        name: "host",
        outcome: "failed",
        exitCode: null,
        ms,
        diagnostics,
        notCovered: [],
        tail: lines.slice(-3),
        reason: `head_build_layer_timeout:host:${timeoutMs}ms`,
      };
    }
    const exitCode = typeof outcome.status === "number" ? outcome.status : 1;
    if (exitCode !== 0)
      return {
        name: "host",
        outcome: "failed",
        exitCode,
        ms,
        diagnostics,
        notCovered: [],
        tail: lines.slice(-3),
      };
  }
  return { outcome: "passed" };
}

//
// The third reading - the commit's own tests
//

/** Where one TypeScript test's compiled file sits: the project emits `src/<x>.test.ts` as `dist-test/<x>.test.js`. */
export function compiledTestPath({ worktree, testPath }) {
  return join(worktree, "host", "dist-test", testPath.replace(/^host\/src\//u, "").replace(/\.ts$/u, ".js"));
}

/**
 * The native helper pairs the Host suite's preload VERIFIES, taken from this checkout.
 *
 * A junction cannot serve them: `verifyFixedPair` walks the pair's every ancestor and refuses a reparse point, which is
 * the check that makes the pair trustworthy, so `host/native-rs/<name>/.dist` is HARD-LINKED instead - measured 2026-11-25,
 * ten files and 435 MB in 38 ms, because a link copies no bytes. A link that the volume refuses falls back to a copy, and
 * the reading says which it did: these are build outputs of this machine, not files of the commit.
 */
export function linkNativeHelperPairs({ worktree, root = REPOSITORY_ROOT }) {
  const reading = { linked: 0, copied: 0, failed: [], reclaimerBound: false };
  for (const helperRoot of NATIVE_HELPER_ROOTS) {
    const source = join(root, helperRoot);
    if (!existsSync(source)) continue;
    const walk = (relative) => {
      for (const entry of readdirSync(join(source, relative), { withFileTypes: true })) {
        const child = `${relative}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(child);
          continue;
        }
        const target = join(worktree, helperRoot, child);
        mkdirSync(dirname(target), { recursive: true });
        try {
          linkSync(join(source, child), target);
          reading.linked += 1;
        } catch {
          try {
            copyFileSync(join(source, child), target);
            reading.copied += 1;
          } catch (error) {
            reading.failed.push(`${helperRoot}/${child} (${error instanceof Error ? error.message : String(error)})`);
          }
        }
      }
    };
    for (const name of readdirSync(source)) if (existsSync(join(source, name, ".dist"))) walk(`${name}/.dist`);
  }
  const reclaimerDir = join(worktree, RECLAIMER_HELPER_PAIR);
  reading.reclaimerBound =
    !reading.failed.some((entry) => entry.startsWith(`${RECLAIMER_HELPER_PAIR}/`)) &&
    RECLAIMER_HELPER_FILES.every((file) => existsSync(join(reclaimerDir, file)));
  return reading;
}

/**
 * Mirrors `build-test-artifact-locked.mjs`: stages the linked Rust helper pair
 * under `host/dist-test/native/windows-native-helper/win-x64` so compiled
 * Host tests invoking `WindowsNamedMutexBroker` resolve it without overrides.
 */
export function stageNativeHelperInDistTest({ worktree }) {
  const sourceDir = join(worktree, RECLAIMER_HELPER_PAIR);
  const targetDir = join(worktree, "host", "dist-test", TEST_ARTIFACT_NATIVE_HELPER_DESTINATION);
  mkdirSync(targetDir, { recursive: true });
  for (const file of RECLAIMER_HELPER_FILES) copyFileSync(join(sourceDir, file), join(targetDir, file));
  return RECLAIMER_HELPER_FILES.length;
}

/**
 * The commit's tests, compiled by the commit's own project into the commit's own worktree.
 *
 * `--noEmitOnError false` is the one flag that is not the project's own word, and the reason is in the header: this tree's
 * test project type-checks red by design, so the project as declared would emit nothing and the layer would answer every
 * commit with `head_tests_skipped:`. Emission is all this step needs; the compile layer above already reported the
 * production sources' type health, and this step's exit code and diagnostic count are printed beside it.
 */
export function compileHostTests({ worktree, run = spawnSync, timeoutMs = LAYER_TIMEOUT_MS, logDirectory = tmpdir() }) {
  if (!existsSync(join(worktree, HOST_TYPESCRIPT)))
    return { outcome: "not_measured", reason: `${HOST_TYPESCRIPT} is not in this checkout` };
  const { outcome, ms, lines } = runToLog({
    command: process.execPath,
    args: [HOST_TYPESCRIPT, "--project", HOST_TEST_PROJECT, "--noEmitOnError", "false"],
    cwd: worktree,
    run,
    timeoutMs,
    logPath: join(logDirectory, `head-tests-compile-${process.pid}.log`),
  });
  const diagnostics = lines.filter((line) => HOST_DIAGNOSTIC.test(line)).length;
  if (outcome.error?.code === "ETIMEDOUT") {
    killTree(outcome.pid);
    return {
      outcome: "failed",
      ms,
      diagnostics,
      reason: `head_tests_compile_timeout:${timeoutMs}ms`,
      tail: lines.slice(-3),
    };
  }
  const exitCode = typeof outcome.status === "number" ? outcome.status : 1;
  if (exitCode === 0) {
    try {
      for (const asset of COPIED_TEST_ARTIFACT_ASSETS) {
        const source = join(worktree, "host", asset.source);
        if (!existsSync(source)) continue;
        const destination = join(worktree, "host", "dist-test", asset.destination);
        mkdirSync(dirname(destination), { recursive: true });
        copyFileSync(source, destination);
      }
    } catch (error) {
      return {
        outcome: "failed",
        exitCode,
        ms,
        diagnostics,
        reason: `head_tests_test_artifact_asset_failed:${error instanceof Error ? error.message : String(error)}`,
        tail: lines.slice(-3),
      };
    }
    try {
      applyGameRuntimeMaterializerTestOverlay(join(worktree, "host", "dist-test"));
    } catch (error) {
      if (error?.code !== "ENOENT")
        return {
          outcome: "failed",
          exitCode,
          ms,
          diagnostics,
          reason: `head_tests_test_overlay_failed:${error instanceof Error ? error.message : String(error)}`,
          tail: lines.slice(-3),
        };
    }
  }
  return { outcome: exitCode === 0 ? "passed" : "failed", exitCode, ms, diagnostics, tail: lines.slice(-3) };
}

/** The counts one test child printed, or `null` when its output holds none: the exit code is the verdict either way. */
export function testCounts(lines) {
  const count = (label) => {
    const match = new RegExp(`^ℹ ${label} (\\d+)$`, "mu").exec(lines.join("\n"));
    return match === null ? null : Number(match[1]);
  };
  const tests = count("tests");
  return tests === null ? null : { tests, pass: count("pass") ?? 0, fail: count("fail") ?? 0 };
}

/**
 * The first test the child's own reporter marked red, so a failed file names a test and not only an exit code.
 *
 * The child's line is quoted rather than re-derived: `✖` is Node's report of the test that failed, and a second reading of
 * what a red test means would be a second authority for the same fact.
 */
export function firstFailure(lines) {
  const line = lines.find((entry) => /^\s*✖ /u.test(entry));
  if (line === undefined) return null;
  const named = line.trim();
  return named.length > 160 ? `${named.slice(0, 160)}…` : named;
}

/**
 * The product file a failing child's own frame named, so a recorded row says what its suite disagrees WITH.
 *
 * Read from the reporter's stack (`file://…/dist-test/fact-brief.js:1454:12`), skipping the test's own compiled file, and
 * written back as the source path a reader opens (`host/src/fact-brief.ts:1454`). Nothing is inferred: a child that names
 * no such frame returns `null`, and the row that is written from it is refused by the reader.
 */
export function failingFrame(lines, testPath) {
  const own = testPath.replace(/^host\/src\//u, "").replace(/\.ts$/u, ".js");
  for (const line of lines) {
    const frame = /dist-test\/([^\s:)]+\.js):(\d+)/u.exec(line);
    if (frame === null || frame[1] === own) continue;
    return `host/src/${frame[1].replace(/\.js$/u, ".ts")}:${frame[2]}`;
  }
  return null;
}

/**
 * One test file, as one child.
 *
 * A compiled Host test runs under the suite's own preload, from the Host root, one file per child - the invocation
 * `host/scripts/run-tests.mjs` gives its children, so what runs here is the suite's own runner and not a second reading
 * of it. A `node --test` script (a `.test.mjs`) runs the way its own package script runs it, with no preload at all.
 *
 * The `windows_reclaimer_unavailable` classification exists because a bare worktree has no native helper pair until
 * `linkNativeHelperPairs` puts one there, and when it could not, the module that says so names the reason: that is the
 * INVOCATION refusing, not the commit, so the file is named as skipped rather than reported red.
 */
export function buildDialogueWebDist({
  worktree,
  run = spawnSync,
  timeoutMs = LAYER_TIMEOUT_MS,
  logDirectory = tmpdir(),
}) {
  const viteBin = join(worktree, DIALOGUE_WEB_VITE);
  if (!existsSync(viteBin)) return { outcome: "not_measured", reason: `${DIALOGUE_WEB_VITE} is not in this checkout` };
  const { outcome, ms, lines } = runToLog({
    command: process.execPath,
    args: [viteBin, "build"],
    cwd: join(worktree, "dialogue-web"),
    run,
    timeoutMs,
    logPath: join(logDirectory, `head-tests-dialogue-web-${process.pid}.log`),
  });
  if (outcome.error?.code === "ETIMEDOUT") {
    killTree(outcome.pid);
    return {
      outcome: "failed",
      ms,
      reason: `head_tests_dialogue_web_build_timeout:${timeoutMs}ms`,
      tail: lines.slice(-3),
    };
  }
  const exitCode = typeof outcome.status === "number" ? outcome.status : 1;
  return { outcome: exitCode === 0 ? "passed" : "failed", exitCode, ms, tail: lines.slice(-3) };
}

export function testFileArgs({ worktree, test }) {
  if (test.runner === "ts")
    return [
      "--import",
      pathToFileURL(join(worktree, HOST_TEST_BOOTSTRAP)).href,
      "--test",
      "--test-concurrency=1",
      compiledTestPath({ worktree, testPath: test.path }),
    ];
  const tsxLoader = join(worktree, DIALOGUE_WEB_TSX_LOADER);
  if (test.path.startsWith("dialogue-web/tests/") && existsSync(tsxLoader))
    return ["--import", pathToFileURL(tsxLoader).href, "--test", test.path];
  return ["--test", test.path];
}

export function runTestFile({
  worktree,
  test,
  index,
  run = spawnSync,
  fileTimeoutMs = TEST_FILE_TIMEOUT_MS,
  logDirectory = tmpdir(),
  preloadBound = false,
}) {
  const compiled = test.runner === "ts";
  const args = testFileArgs({ worktree, test });
  const { outcome, ms, lines } = runToLog({
    command: process.execPath,
    args,
    cwd: compiled ? join(worktree, "host") : worktree,
    run,
    timeoutMs: fileTimeoutMs,
    logPath: join(logDirectory, `head-tests-${process.pid}-${index}.log`),
  });
  const counts = testCounts(lines);
  const tail = lines.slice(-3);
  const failure = firstFailure(lines);
  const owner = failingFrame(lines, test.path);
  if (outcome.error?.code === "ETIMEDOUT") {
    killTree(outcome.pid);
    return {
      path: test.path,
      outcome: "failed",
      exitCode: null,
      ms,
      counts,
      tail,
      failure,
      owner,
      reason: `head_tests_file_timeout:${test.path}:${fileTimeoutMs}ms`,
    };
  }
  const exitCode = typeof outcome.status === "number" ? outcome.status : 1;
  if (exitCode === 0)
    return { path: test.path, outcome: "passed", exitCode, ms, counts, tail, failure: null, owner: null };
  const text = lines.join("\n");
  if (!preloadBound && /windows_(?:stale_lock_)?reclaimer_unavailable/u.test(text))
    return {
      path: test.path,
      outcome: "skipped",
      exitCode,
      ms,
      counts,
      tail,
      failure: null,
      owner: null,
      reason:
        "windows_reclaimer_unavailable - this checkout has no verified native helper pair to bind, so the invocation refused rather than the commit",
    };
  // A SUITE WHOSE PREREQUISITE IS MISSING IS NOT A RED, and the proof is the prerequisite itself rather than a word in the
  // child's output. The rule this replaces matched three substrings of the combined text
  // (`stardew_receipt_parity_dotnet_failed|error NETSDK1004|project\.assets\.json`), so a failing test that merely
  // MENTIONED the assets file - in an assertion message, a fixture path, a temp directory name - was recorded as skipped:
  // a red turned green by a word. Now the diagnostic is parsed (`NETSDK1004` names the file it could not find), that file
  // is checked against the filesystem, and the skip additionally requires the tree-derived fact that made it possible - a
  // worktree with no NuGet restore at all.
  const missingAssets = missingRestoreAssets(lines, { worktree });
  if (missingAssets !== null)
    return {
      path: test.path,
      outcome: "skipped",
      exitCode,
      ms,
      counts,
      tail,
      failure: null,
      owner: null,
      reason:
        `suite_needs_restore - dotnet reported NETSDK1004 for ${missingAssets}, which does not exist in this worktree ` +
        "and no `project.assets.json` does either; CI runs `dotnet restore GameBuddy.sln --locked-mode` before its suite",
    };
  return { path: test.path, outcome: "failed", exitCode, ms, counts, tail, failure, owner };
}

/** Every `project.assets.json` this worktree holds: what a restore leaves behind, and what a bare checkout has none of. */
export function restoredProjectAssets(worktree) {
  try {
    return globSync("**/obj/project.assets.json", {
      cwd: worktree,
      exclude: ["**/node_modules/**", ".git/**"],
    });
  } catch {
    return [];
  }
}

/**
 * The assets file dotnet itself named and could not find, or `null` when the child did not report that at all.
 *
 * Three facts, each read from where it is authored: dotnet's own `NETSDK1004` line (stdout, sometimes prefixed by the
 * project the error belongs to), the path that line names, and whether that path is really absent. The last one is what
 * turns a diagnostic into a measurement: a stale message over a file that exists is not a missing prerequisite, and a
 * worktree that carries restores is not a worktree whose suite cannot be measured.
 */
export function missingRestoreAssets(lines, { worktree, root = worktree }) {
  const named = [];
  for (const line of lines) {
    const match = /error NETSDK1004: Assets file '([^']+)' not found/u.exec(line);
    if (match !== null) named.push(match[1]);
  }
  if (named.length === 0) return null;
  const absent = named.filter((path) => !existsSync(resolve(worktree, path)) && !existsSync(resolve(root, path)));
  if (absent.length === 0) return null;
  if (restoredProjectAssets(worktree).length > 0) return null;
  return absent[0];
}

/**
 * The reading the third layer takes: derive the commit's tests, compile them with the commit's own project, run each one
 * in its own child, and answer with counts rather than with a verdict - the caller's `verdictFor` is the one place the
 * whole run is judged.
 *
 * `empty` is a READING, not a gap: a commit that touched no test and no file any test imports has no tests to run, and
 * the line says so with the count it examined. `blocked` is the different thing - the derivation could not be taken at
 * all (no git, an unreadable file list), which never becomes a zero.
 */
export function measureHeadTests({
  worktree,
  root = REPOSITORY_ROOT,
  rev,
  git = gitRunner({ root }),
  run = spawnSync,
  timeoutMs = LAYER_TIMEOUT_MS,
  fileTimeoutMs = TEST_FILE_TIMEOUT_MS,
  logDirectory = tmpdir(),
  ignoreCompileFailure = false,
  now = Date.now,
  read = (path) => readCommitFile({ worktree, path }),
} = {}) {
  const changed = commitChangedPaths({ git, rev });
  if (changed.blocked !== undefined)
    return {
      outcome: "blocked",
      ...changed.blocked,
      files: 0,
      passed: 0,
      failed: 0,
      skipped: [],
      unmapped: [],
      rows: [],
      artifactNeed: null,
      compile: null,
      native: null,
      ms: 0,
    };
  const population = deriveHeadTestPopulation({
    changedPaths: changed.paths,
    listTests: () => listTestFiles({ root: worktree }),
    read,
  });
  // The artifact half is asked of the `node` tests only: a `ts` test is compiled by this rung by construction, so the graph
  // has nothing to add for it and counting it would inflate the population with the files the compile already covers.
  const artifactNeed = deriveArtifactNeed({
    tests: population.tests.filter((test) => test.runner !== "ts"),
    read,
  });
  const base = {
    examined: population.examined,
    files: 0,
    passed: 0,
    failed: 0,
    skipped: [],
    unmapped: population.unmapped,
    rows: [],
    baselined: [],
    findings: [],
    artifactNeed,
    compile: null,
    native: null,
    ms: 0,
  };
  if (population.tests.length === 0) return { ...base, outcome: "empty" };
  // AN ARTIFACT READING THAT EXAMINED A TEST AND READ NO MODULE IS NOT `artifact reached by 0`: the graph walk could not be
  // taken, and the answer it would give is the silent zero that leaves a suite running against a tree with no artifact.
  if (artifactNeed.examined > 0 && artifactNeed.modules === 0)
    return {
      ...base,
      outcome: "blocked",
      code: "head_tests_artifact_need_not_measured",
      detail:
        `${artifactNeed.examined} derived \`.test.mjs\` file(s) and not one module of their import graph could be read, ` +
        "so no reading about which of them needs `host/dist-test` was taken",
    };
  if (artifactNeed.exhausted)
    return {
      ...base,
      outcome: "blocked",
      code: "head_tests_artifact_need_budget_exhausted",
      detail:
        `the artifact walk read its whole ${ARTIFACT_GRAPH_BUDGET}-module budget without deciding, and an unread graph is ` +
        "not an artifact-free one",
    };
  const startedAt = now();
  const compiled = population.tests.filter((test) => test.runner === "ts");
  // `declared` counts in both halves - a line the graph confirms and a line it does not are both a request for the
  // compile, and the second one is answered and then reported red rather than argued with.
  const compileNeeded = compiled.length > 0 || artifactNeed.reached.length > 0 || artifactNeed.declared.length > 0;
  if (compileNeeded) {
    base.compile = compileHostTests({ worktree, run, timeoutMs, logDirectory });
    // No compiler in this checkout is `not_measured`, not a population of files that silently ran nothing.
    if (base.compile.outcome === "not_measured")
      return { ...base, outcome: "not_measured", reason: base.compile.reason };
    // A COMMIT WHOSE OWN TEST PROJECT DOES NOT COMPILE IS A BLOCKER, NOT DEBT. `--noEmitOnError false` is what lets this
    // step emit at all (this tree's test project type-checks red by design), and a run that emits around type errors is
    // measuring something other than the commit - so the reading stops here and names the count, and no baseline row can
    // absorb it. `--update-head-tests-baseline` is the one caller that reads past it: a recorder measures the debt, it
    // does not judge the commit.
    if (base.compile.outcome === "failed" && !ignoreCompileFailure)
      return {
        ...base,
        outcome: "blocked",
        code: "head_tests_compile_failed",
        detail:
          `${base.compile.diagnostics} type error(s) in the commit's own \`${HOST_TEST_PROJECT}\`` +
          (base.compile.tail.length === 0 ? "" : `: ${base.compile.tail[base.compile.tail.length - 1]}`),
        ms: base.compile.ms,
      };
    base.native = linkNativeHelperPairs({ worktree, root });
    if (base.native.reclaimerBound) stageNativeHelperInDistTest({ worktree });
  }
  if (population.tests.some((test) => test.path === DIALOGUE_WEB_MANIFEST_TEST)) {
    base.dialogueWeb = buildDialogueWebDist({ worktree, run, timeoutMs, logDirectory });
    if (base.dialogueWeb.outcome === "not_measured")
      return { ...base, outcome: "not_measured", reason: base.dialogueWeb.reason };
    if (base.dialogueWeb.outcome === "failed")
      return {
        ...base,
        outcome: "blocked",
        code: "head_tests_dialogue_web_build_failed",
        detail:
          base.dialogueWeb.reason ??
          `dialogue-web vite build exited ${base.dialogueWeb.exitCode ?? 1}` +
            (base.dialogueWeb.tail.length === 0 ? "" : `: ${base.dialogueWeb.tail[base.dialogueWeb.tail.length - 1]}`),
        ms: (base.compile?.ms ?? 0) + base.dialogueWeb.ms,
      };
  }
  const preloadBound = base.native?.reclaimerBound === true;
  let deadline = null;
  for (const [index, test] of population.tests.entries()) {
    if (now() - startedAt >= timeoutMs) {
      deadline = `head_tests_deadline:${timeoutMs}ms:${population.tests.length - index} file(s) not run`;
      break;
    }
    if (test.runner === "ts" && !existsSync(compiledTestPath({ worktree, testPath: test.path }))) {
      base.skipped.push({
        path: test.path,
        reason: "the commit's own test project did not emit it, so nothing could run",
      });
      continue;
    }
    const row = runTestFile({ worktree, test, index, run, fileTimeoutMs, logDirectory, preloadBound });
    if (row.outcome === "skipped") base.skipped.push({ path: row.path, reason: row.reason });
    else {
      base.rows.push(row);
      base.files += 1;
      if (row.outcome === "passed") base.passed += 1;
      else base.failed += 1;
    }
  }
  base.ms = now() - startedAt;
  // THREE ZEROS, TOLD APART. A population of zero was answered above (`empty`, with the count it examined); a population
  // that was derived and ran nothing is `blocked`, because every file it named was skipped for a reason and a suite that
  // measured nothing agrees with itself; a run with real files is `passed` or `failed` by what those files' exits said.
  if (base.files === 0 && base.skipped.length > 0)
    return {
      ...base,
      outcome: "blocked",
      code: "head_tests_nothing_measured",
      detail: `${base.skipped.length} derived test file(s) could not run here: ${base.skipped
        .map((row) => `${row.path} (${row.reason})`)
        .join(" · ")}`,
    };
  // THE DEBT THIS GATE DOES NOT OWN. The reds that predate this reading are recorded by name; a red that is not recorded a
  // failure (this commit made it red, or it is new), and a row that turned green is a failure too - a row nobody removes
  // is how a baseline becomes a silence.
  const baseline = readHeadTestsBaseline({ root });
  // A BASELINE THAT CANNOT BE READ IS A GAP IN THE MEASUREMENT, not an empty one: the reader accepted nothing, so nothing
  // here says which reds are the recorded debt. Blocked, with the reason the reader gave, and no row absorbed.
  if (baseline.status === "unreadable")
    return {
      ...base,
      outcome: "blocked",
      code: "head_tests_baseline_unreadable",
      detail:
        `${HEAD_TESTS_BASELINE_PATH} is not the document this reader accepts (${baseline.detail}), so the reds this ` +
        "commit's own files run cannot be told apart from recorded debt",
    };
  const judged = judgeHeadTests({
    red: new Set(base.rows.filter((row) => row.outcome === "failed").map((row) => row.path)),
    ran: new Set(base.rows.map((row) => row.path)),
    baseline: baseline.status === "read" ? baseline.rows : new Map(),
  });
  base.baselineAbsent = baseline.status === "absent";
  base.baselined = judged.baselined;
  base.findings = judged.findings;
  // `failed` is the UNRECORDED reds, because a recorded one is `baselined=` - the split the report has to keep apart.
  base.failed = judged.findings.filter((finding) => finding.code === "head_tests_failed_file").length;
  // A DECLARATION THE GRAPH DOES NOT CONFIRM IS A RED OF ITS OWN KIND, kept out of `failed=` because that count is about
  // files that ran: the line asks for a compile that nothing it covers needs, and the next person to trust it pays for one.
  const outcome =
    deadline !== null || judged.findings.length > 0 || artifactNeed.stale.length > 0 ? "failed" : "passed";
  return { ...base, outcome, ...(deadline === null ? {} : { reason: deadline }) };
}

/** The pair, with `not_measured` written as that word rather than as a zero. */
function verdictOf(layers, name) {
  const layer = layers.find((entry) => entry.name === name);
  if (layer === undefined) return "absent";
  if (layer.outcome === "not_measured") return "not_measured";
  return String(layer.exitCode);
}

export function junctionPlan({ worktree, root = REPOSITORY_ROOT }) {
  return [
    { link: join(worktree, "node_modules"), target: join(root, "node_modules") },
    { link: join(worktree, "host", "node_modules"), target: join(root, "host", "node_modules") },
    { link: join(worktree, "dialogue-web", "node_modules"), target: join(root, "dialogue-web", "node_modules") },
    {
      link: join(worktree, "packages", "voice", "node_modules"),
      target: join(root, "packages", "voice", "node_modules"),
    },
    {
      link: join(worktree, "packages", "voice-protocol", "node_modules"),
      target: join(root, "packages", "voice-protocol", "node_modules"),
    },
  ].filter((entry) => existsSync(entry.target));
}

/** Gitlink entries of one commit, with the submodule SHA each names. */
export function submoduleLinks({ git, revision }) {
  const tree = git(["ls-tree", "-r", revision]);
  if (tree.status !== 0) return [];
  return cleanOutputLines(tree.stdout ?? "")
    .map((line) => /^160000 commit ([0-9a-f]{40})\t(.+)$/u.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({ commit: match[1], path: match[2] }));
}

/**
 * Junction each submodule whose checkout in `root` is at the exact commit the measured tree names. The clean-worktree
 * proof runs before this, because a junction at a gitlink path makes `git status` refuse the repository; cleanup unlinks
 * these before `git worktree remove` removes the throwaway tree.
 */
export function linkSubmoduleTrees({ git, worktree, root = REPOSITORY_ROOT, revision }) {
  const linked = [];
  for (const entry of submoduleLinks({ git, revision })) {
    const source = join(root, entry.path);
    if (!existsSync(source)) continue;
    const head = git(["rev-parse", "HEAD"], source);
    if (head.status !== 0 || head.stdout.trim() !== entry.commit) continue;
    const link = join(worktree, entry.path);
    if (existsSync(link)) {
      try {
        if (readdirSync(link).length > 0) continue;
        rmdirSync(link);
      } catch {
        continue;
      }
    }
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(source, link, "junction");
    linked.push(entry.path);
  }
  return linked;
}

export function unlinkSubmoduleTrees({ git, worktree, revision }) {
  unlinkSymbolicLinks(submoduleLinks({ git, revision }).map((entry) => join(worktree, entry.path)));
}

function unlinkSymbolicLinks(paths) {
  for (const link of paths) {
    try {
      if (lstatSync(link).isSymbolicLink()) unlinkSync(link);
    } catch {
      // Already unlinked, or never created.
    }
  }
}

function staleGitmodulePaths(worktree) {
  const modulesFile = join(worktree, ".gitmodules");
  if (!existsSync(modulesFile)) return [];
  try {
    return cleanOutputLines(readFileSync(modulesFile, "utf8"))
      .map((line) => /^\s*path\s*=\s*(.+?)\s*$/u.exec(line)?.[1] ?? null)
      .filter((rel) => rel !== null && rel.length > 0)
      .map((rel) => join(worktree, rel));
  } catch {
    return [];
  }
}

export function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/**
 * Reaps leftover `gb-head-build-<pid>` directories whose owning process is dead (e.g. after SIGKILL/TerminateProcess),
 * unlinking junctions and submodule links before `git worktree remove --force` + `prune` so targets are never touched.
 */
export function reapStaleHeadBuildWorktrees({
  container = process.env.GAMEBUDDY_HEAD_BUILD_DIR ?? tmpdir(),
  root = REPOSITORY_ROOT,
  git = gitRunner({ root }),
  currentPid = process.pid,
  isPidAlive = defaultIsPidAlive,
} = {}) {
  if (!existsSync(container)) return { examined: 0, removed: [], active: [] };
  let entries;
  try {
    entries = readdirSync(container, { withFileTypes: true });
  } catch {
    return { examined: 0, removed: [], active: [] };
  }
  let examined = 0;
  const removed = [];
  const active = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = /^gb-head-build-(\d+)$/u.exec(entry.name);
    if (match === null) continue;
    examined += 1;
    const pid = Number.parseInt(match[1], 10);
    const stalePath = join(container, entry.name);
    if (pid === currentPid || isPidAlive(pid)) {
      active.push({ path: stalePath, pid });
      continue;
    }
    unlinkSymbolicLinks([
      ...junctionPlan({ worktree: stalePath, root }).map((plan) => plan.link),
      ...staleGitmodulePaths(stalePath),
    ]);
    if (removeWorktree({ git, worktree: stalePath, root })) removed.push({ path: stalePath, pid });
  }
  return { examined, removed, active };
}

/**
 * The verdict, from the three readings: a layer that did not compile or a test of the commit's own that did not pass is a
 * failure, a derivation that could not be taken is blocked, and no layer verdict at all is blocked.
 *
 * The tests reading is the third because it is the one that would otherwise be read as covered by the pair: `head=0 mod=0`
 * beside no test reading is exactly what `cc3469a8` printed.
 */
function verdictFor(read, errors, tests) {
  const measured = read.filter((layer) => layer.outcome !== "not_measured");
  if (read.some((layer) => layer.outcome === "failed")) return { status: "failed", layers: read, errors, tests };
  if (tests?.outcome === "blocked")
    return { status: "blocked", layers: read, errors, tests, code: tests.code, detail: tests.detail };
  if (tests?.outcome === "failed") return { status: "failed", layers: read, errors, tests };
  if (measured.length === 0)
    return {
      status: "blocked",
      layers: read,
      errors,
      tests,
      code: "head_build_nothing_measured",
      detail: `no layer produced a verdict: ${read.map((layer) => `${layer.name}: ${layer.reason}`).join(" · ")}`,
    };
  return { status: "passed", layers: read, errors, tests };
}

/**
 * One reading inside a worktree that already exists: add it, prove it is the commit, run both layers there, then run the
 * commit's own tests in the same worktree - the worktree, its proof, and its cleanup are spent once.
 *
 * A host layer that did not compile skips the tests reading with that reason instead of paying a second compile for a
 * population that cannot exist: the project the tests are compiled from is that layer's project plus the test files, so
 * the reading would be `head_tests_skipped:` for every file. That is `not_measured`, not a pass, and the run is already
 * failed.
 */
function measureCommit({ git, run, layers, timeoutMs, fileTimeoutMs, updateBaseline, root, worktree, revision, rev }) {
  const added = git(["worktree", "add", "--detach", worktree, revision], root);
  if (added.status !== 0)
    return blockedReading(rev, "head_build_worktree_add_failed", `${firstLine(added)} (path ${worktree})`);
  for (const entry of junctionPlan({ worktree, root })) {
    mkdirSync(dirname(entry.link), { recursive: true });
    symlinkSync(entry.target, entry.link, "junction");
  }
  const refused = worktreeBlockedReason({ git, worktree, revision });
  if (refused !== null) return blockedReading(rev, refused.blocked.code, refused.blocked.detail);
  linkSubmoduleTrees({ git, worktree, root, revision });
  const workspace = layers === null ? buildWorkspacePackages({ worktree, run, timeoutMs }) : null;
  const targetLayers =
    workspace?.outcome === "failed"
      ? buildLayers().filter((layer) => layer.name !== "host")
      : (layers ?? buildLayers());
  const layerResults = readLayers({ layers: targetLayers, root: worktree, run, timeoutMs });
  const read = workspace?.outcome === "failed" ? [workspace, ...layerResults] : layerResults;
  const errors = read.reduce((total, layer) => total + layer.diagnostics.length, 0);
  const host = read.find((layer) => layer.name === "host");
  const tests =
    host?.outcome === "failed"
      ? {
          outcome: "not_measured",
          reason: "the host layer did not compile the commit, so none of its tests can run",
          files: 0,
          passed: 0,
          failed: 0,
          skipped: [],
          unmapped: [],
          rows: [],
          compile: null,
          native: null,
          ms: 0,
        }
      : measureHeadTests({
          worktree,
          root,
          rev,
          git,
          run,
          timeoutMs,
          fileTimeoutMs,
          ignoreCompileFailure: updateBaseline,
        });
  return { ...verdictFor(read, errors, tests), rev, revision, worktree };
}

/**
 * The reading, end to end. Returns data and never prints: the CLI renders it, so a falsifier asserts the same values the
 * operator reads.
 *
 * `finally` covers the layer that threw and the layer its deadline killed, because both leave the worktree behind. The
 * one case no JavaScript can cover is a hard kill of THIS process; each run owns a pid-named path and refuses to reuse
 * an existing one, so such a leftover is never measured.
 */
export function runHeadBuild({
  rev = "HEAD",
  worktree = null,
  keep = false,
  container = process.env.GAMEBUDDY_HEAD_BUILD_DIR ?? tmpdir(),
  layers = null,
  timeoutMs = LAYER_TIMEOUT_MS,
  fileTimeoutMs = TEST_FILE_TIMEOUT_MS,
  root = REPOSITORY_ROOT,
  git = gitRunner({ root }),
  run = spawnSync,
  isPidAlive = defaultIsPidAlive,
  updateBaseline = false,
} = {}) {
  const resolved = resolveCommit({ rev, git });
  if (resolved.blocked !== undefined) return blockedReading(rev, resolved.blocked.code, resolved.blocked.detail);

  if (worktree === null) reapStaleHeadBuildWorktrees({ container, root, git, isPidAlive });
  const path = worktree ?? join(container, `gb-head-build-${process.pid}`);
  if (existsSync(path))
    return blockedReading(
      rev,
      "head_build_path_in_use",
      `${path} already exists; each run owns a fresh path and this one will not measure somebody else's tree`,
    );
  mkdirSync(dirname(path), { recursive: true });

  let reading = null;
  let leftover = null;
  try {
    reading = measureCommit({
      git,
      run,
      layers,
      timeoutMs,
      fileTimeoutMs,
      updateBaseline,
      root,
      worktree: path,
      revision: resolved.sha,
      rev,
    });
  } catch (error) {
    reading = blockedReading(rev, "head_build_threw", error instanceof Error ? error.message : String(error));
  } finally {
    if (!keep) {
      unlinkSubmoduleTrees({ git, worktree: path, revision: resolved.sha });
      for (const entry of junctionPlan({ worktree: path, root })) removeJunction(entry.link);
      if (!removeWorktree({ git, worktree: path, root })) leftover = path;
    }
  }
  if (leftover !== null)
    return blockedReading(
      rev,
      "head_build_worktree_left",
      `${leftover} is still on disk after \`git worktree remove --force\` and a prune; the reading above is not ` +
        "reported as a verdict because this run left a tree behind",
    );
  return keep ? { ...reading, kept: true } : reading;
}

const rmdir = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 3 });

/**
 * `git worktree remove --force`, then the directory, then a prune.
 *
 * Measured on this machine's Windows: `worktree remove` can refuse while the administrative record survives, and the next
 * `add` at the same path then only says `already exists` - a sentence that names neither cause nor remedy
 * (`phases/pin.ps1` hit it and prunes for the same reason). So the directory is removed whatever git says, the record is
 * pruned, and the caller is told if the path is still there.
 */
export function removeWorktree({ git, worktree, root = REPOSITORY_ROOT }) {
  const removed = git(["worktree", "remove", "--force", worktree], root);
  if (removed.status !== 0) rmdir(worktree);
  if (existsSync(worktree)) rmdir(worktree);
  git(["worktree", "prune"], root);
  return !existsSync(worktree);
}

/** What the operator reads: the pair first, then each layer's own exit code and diagnostics. */
export function renderReport(report) {
  const lines = [];
  // No pair can be printed when no worktree was read: there is nothing the pair would be about, and a `0` beside it
  // would be the silent pass this gate exists for.
  if (report.revision === undefined) {
    lines.push(`head_build_blocked: ${report.code} - ${report.detail}`);
    lines.push("head_build: blocked - no layer was measured, which is not a pass");
    return { lines, exitCode: 2 };
  }
  lines.push(
    `head_build ref=${report.revision.slice(0, 12)} host=${verdictOf(report.layers, "host")} ` +
      `mod=${verdictOf(report.layers, "mod")} errors=${report.errors}`,
  );
  lines.push(`head_build: examined ${report.layers.length} layer(s) at ${report.revision}`);
  for (const layer of report.layers) {
    if (layer.outcome === "not_measured") {
      lines.push(`head_build_${layer.name}_skipped: ${layer.reason}`);
      continue;
    }
    lines.push(
      `head_build_layer:${layer.name} exit=${layer.exitCode} ${layer.ms}ms diagnostics=${layer.diagnostics.length}`,
    );
    if (layer.outcome === "failed" && layer.diagnostics.length === 0)
      lines.push(
        `head_build_failed_without_a_diagnostic:${layer.name} exit=${layer.exitCode} - ` +
          `${layer.reason ?? "the compiler printed no diagnostic at all"}; | ${layer.tail.join(" | ")}`,
      );
    for (const diagnostic of layer.diagnostics.slice(0, 20)) lines.push(`  | ${diagnostic}`);
    if (layer.diagnostics.length > 20) lines.push(`  | and ${layer.diagnostics.length - 20} more`);
    for (const line of layer.notCovered) lines.push(`  ! ${line}`);
  }
  if (report.status === "blocked") {
    lines.push(...headTestsLines(report.tests));
    lines.push(`head_build_blocked: ${report.code} - ${report.detail}`);
    return { lines, exitCode: 2 };
  }
  lines.push(...headTestsLines(report.tests));
  if (report.status === "failed") {
    // One sentence per cause: a compile failure and a red test are different verdicts about one commit, and a reader who
    // sees only the first would think the tests had been run and passed.
    if (report.layers.some((layer) => layer.outcome === "failed"))
      lines.push("head_build: failed - a working tree that compiles is not evidence about this commit");
    if (report.tests?.outcome === "failed")
      lines.push(
        "head_build: failed - a commit that compiles is not a commit whose own tests pass, and nothing else ran " +
          "these on its own bytes",
      );
    return { lines, exitCode: 1 };
  }
  const skipped = report.layers.filter((layer) => layer.outcome === "not_measured").length;
  const compile = skipped === 0 ? "both layers compiled the commit" : "the compile layers measured here agreed";
  const tested =
    report.tests?.outcome === "passed"
      ? " and its own tests passed"
      : report.tests?.outcome === "empty"
        ? "; no test file was derived from it, so no test of it was run"
        : `; the tests reading was NOT measured (${report.tests?.reason ?? "no reason recorded"})`;
  lines.push(
    `head_build: passed - ${compile}${tested}` +
      (skipped === 0 ? "" : ` - ${skipped} compile layer(s) NOT measured here, so this is not a whole-tree green`),
  );
  return { lines, exitCode: 0 };
}

/**
 * The artifact share of the population, on one line and in its own rows.
 *
 * THE FOUR NUMBERS ARE TOLD APART because they answer different questions and a reader acts differently on each:
 * `examined` is how many `node` tests were asked, `reached` is how many reach a module that names `host/dist*` (the ones
 * whose compile nobody has to remember), `declared` is how many carry the escape hatch, and `stale` is how many carry it
 * for a graph that reaches nothing. A population with no `node` test at all prints nothing: the compile ran for its `ts`
 * tests, and `reached by 0` would be a zero about a question nobody asked.
 */
export function artifactNeedLines(artifactNeed) {
  if (artifactNeed === undefined || artifactNeed === null || artifactNeed.examined === 0) return [];
  const lines = [
    `head_tests_artifact_need: examined ${artifactNeed.examined} test(s) ` +
      `· artifact reached by ${artifactNeed.reached.length} ` +
      `· declared ${artifactNeed.declared.length} ` +
      `· stale declaration ${artifactNeed.stale.length}`,
  ];
  for (const row of artifactNeed.reached) lines.push(`head_tests_artifact_reached:${row.path} via ${row.witness}`);
  for (const path of artifactNeed.declared) lines.push(`head_tests_artifact_declared:${path}`);
  for (const path of artifactNeed.stale)
    lines.push(
      `head_tests_artifact_declaration_stale:${path} - its import graph reaches no \`host/dist*\` path, so the ` +
        "`needsHostArtifact` line asks for a compile nothing it covers needs; drop the line or name what it loads",
    );
  return lines;
}

/**
 * The third reading's own lines: the counts first, then every file's own exit code, then what could not be run.
 *
 * `files=` counts the files that RAN, so a skip can never be read as one of them, and the reds are split: `failed=` is the
 * ones this commit made red (nothing records them) while `baselined=` are the recorded debt in
 * `tools/head-tests-baseline.json`. A population of zero prints its own `population=0` sentence with the reason it is zero
 * - the zeros this tree insists on telling apart.
 */
export function headTestsLines(tests) {
  if (tests === undefined || tests === null) return [];
  if (tests.outcome === "not_measured") return [`head_tests: not measured - ${tests.reason}`];
  if (tests.outcome === "empty")
    return [`head_tests population=0 reason=<derived: the commit touched no test file> examined=${tests.examined}`];
  const skipped = [...tests.skipped, ...tests.unmapped].map((row) => `head_tests_skipped: ${row.path} ${row.reason}`);
  if (tests.outcome === "blocked")
    return [
      `head_tests_blocked: ${tests.code} - ${tests.detail}`,
      ...artifactNeedLines(tests.artifactNeed),
      ...skipped,
    ];
  const recorded = new Set(tests.baselined ?? []);
  const unrecorded = tests.rows
    .filter((row) => row.outcome === "failed" && !recorded.has(row.path))
    .map((row) => row.path);
  const lines = [
    `head_tests files=${tests.files} passed=${tests.passed} failed=${unrecorded.length} ` +
      `baselined=${recorded.size} skipped=${tests.skipped.length}` +
      (unrecorded.length === 0 ? "" : ` [file: ${unrecorded.join(", ")}]`),
    ...artifactNeedLines(tests.artifactNeed),
  ];
  if (tests.compile !== null)
    lines.push(
      tests.compile.outcome === "not_measured"
        ? `head_tests_compile_skipped: ${tests.compile.reason}`
        : `head_tests_compile exit=${tests.compile.exitCode ?? "none"} ${tests.compile.ms}ms ` +
            `diagnostics=${tests.compile.diagnostics}${tests.compile.reason === undefined ? "" : ` (${tests.compile.reason})`}`,
    );
  if (tests.native !== null)
    lines.push(
      `head_tests_native_pairs: linked=${tests.native.linked} copied=${tests.native.copied}` +
        `${tests.native.failed.length === 0 ? "" : ` failed=${tests.native.failed.length}`} - this checkout's build ` +
        "outputs, not the commit's bytes",
    );
  for (const row of tests.rows)
    lines.push(
      `head_tests_file:${row.path} exit=${row.exitCode ?? "none"} ${row.ms}ms` +
        (row.counts === null ? "" : ` tests=${row.counts.tests} pass=${row.counts.pass} fail=${row.counts.fail}`) +
        (row.reason === undefined ? "" : ` ${row.reason}`) +
        (row.failure === null || row.failure === undefined ? "" : ` - ${row.failure}`),
    );
  for (const path of tests.baselined ?? [])
    lines.push(`head_tests_baselined:${path} recorded in ${HEAD_TESTS_BASELINE_PATH}`);
  // THE MECHANISM SAYS WHETHER IT IS BEING FED. A checkout with no baseline document has no recorded debt, which is a legal
  // state but not a silent one: the line names it, because "nothing is recorded" and "everything is recorded" read the
  // same in `baselined=0` and only one of them means the reading is unfed.
  if (tests.baselineAbsent === true)
    lines.push(
      `head_tests_baseline_absent:${HEAD_TESTS_BASELINE_PATH} - no debt is recorded, so every red file above is a failure; ` +
        "a reading that measures real debt records it with `--update-head-tests-baseline`",
    );
  for (const finding of tests.findings ?? [])
    if (finding.code !== "head_tests_failed_file")
      lines.push(`head_tests_baseline_stale:${finding.path} - ${finding.detail}`);
  for (const line of skipped) lines.push(line);
  return lines;
}

/**
 * The baseline, written from the reading that measured it.
 *
 * `--update-head-tests-baseline` is the ONLY writer, and it writes what a run measured: one row per red file, with the
 * reporter's own failing line and the product file its frame named. A hand edit could write a row that says nothing; this
 * cannot, and the reader refuses a row whose `owner` is `unattributed`. It runs through the same gate, so the worktree, the
 * emit and the children are the ones every other reading pays for.
 */
export function writeHeadTestsBaseline({ root = REPOSITORY_ROOT, tests }) {
  const red = (tests?.rows ?? []).filter((row) => row.outcome === "failed");
  const rows = red.map((row) => headTestsBaselineRow({ path: row.path, detail: row.failure, owner: row.owner }));
  const target = join(root, HEAD_TESTS_BASELINE_PATH);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(headTestsBaselineDocument(rows), null, 2)}\n`);
  return { path: HEAD_TESTS_BASELINE_PATH, rows: rows.length };
}

export function parseArguments(argv) {
  const options = { rev: "HEAD", worktree: null, keep: false, updateBaseline: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--keep") {
      options.keep = true;
      continue;
    }
    if (argument === "--update-head-tests-baseline") {
      options.updateBaseline = true;
      continue;
    }
    if (argument !== "--rev" && argument !== "--worktree" && argument !== "--game-path")
      throw new Error(`unknown argument: ${argument}\n${usage}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${argument} needs a value\n${usage}`);
    index += 1;
    if (argument === "--rev") options.rev = value;
    else options.worktree = resolve(value);
  }
  return options;
}

export function main(argv, { run = spawnSync, git = gitRunner() } = {}) {
  const options = parseArguments(argv);
  const report = runHeadBuild({
    rev: options.rev,
    worktree: options.worktree,
    keep: options.keep,
    run,
    git,
  });
  const rendered = renderReport(report);
  for (const line of rendered.lines) process.stdout.write(`${line}\n`);
  if (options.keep && report.worktree !== undefined)
    process.stdout.write(`head_build_kept_worktree: ${report.worktree}\n`);
  return rendered.exitCode;
}

runGateMain(main, import.meta.url);

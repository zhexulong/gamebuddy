import { lstat, readdir } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { DEFAULT_HEARTBEAT_INTERVAL_MS, runBoundedChild } from "./child-process-tool.mjs";
import { assertTestArtifactFreshness, assertTestArtifactInventory } from "./test-artifact-inventory.mjs";
import { assertHostVerificationArtifactManifest } from "./verification-artifact-manifest.mjs";

export const hostRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const defaultTestRoot = resolve(hostRoot, "dist-test");
const defaultScriptTestRoot = resolve(hostRoot, "scripts");
const DEFAULT_TEST_BATCH_SIZE = 10;
/**
 * How many files one batch carries per concurrent slot.
 *
 * Batches run one after another and each one is bounded by its slowest file, so a batch smaller than
 * the machine's concurrency leaves slots idle and pays a slow file's tail repeatedly. MEASURED on the
 * 32-CPU development machine over the full compiled suite: batches of 10 (53 batches, 2 children)
 * did not finish in 17 minutes, while the same files under the derived concurrency finished in the
 * time reported beside this change. Four files per slot keeps every slot fed and still bounds a
 * fail-fast batch to a few dozen children.
 */
const TEST_FILES_PER_CONCURRENT_SLOT = 4;
/** The share of the machine's own parallelism the suite may use; see `machineDefaultConcurrency`. */
const CONCURRENCY_SHARE_OF_PARALLELISM = 0.75;
/** The highest a derivation may reach, so a very wide machine is not turned into spawn churn. */
const MAX_DEFAULT_TEST_CONCURRENCY = 16;
/**
 * Files that contend on one machine-global resource must not run at the same time, even
 * though every other file may. This is the runner's job because the runner is the only layer
 * that can serialize access to a machine-global resource; it is not a per-test concern.
 *
 * The case that produced it: four compiled files each spawn a real `dotnet test` against
 * `integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/GameBuddy.Stardew.Core.Tests.csproj`,
 * whose `obj/`+`bin/` and shared MSBuild/Roslyn servers are machine-global; four simultaneous
 * cold builds killed three of them with `MSB3491 ... being used by another process` and
 * `CS2012 ... being used by another process`. Staggered starts never stalled, which is why it
 * only ever appeared under concurrency.
 *
 * `runCompiledTests` refuses to run when a declared group matches no compiled file, so a
 * declaration cannot outlive the files that justified it.
 */
export const EXCLUSIVE_FILE_GROUPS = Object.freeze([
  Object.freeze({
    name: "stardew-core-test-project-build",
    pattern: /stardew-(?:execution-request|snapshot|navigation|execution-receipt)-wire-parity\.test\.js$/u,
  }),
  Object.freeze({
    // The other half of the same doctrine: this file is individually FINE and only looks broken
    // under company. It stands up a real named-pipe bridge, drives the real client and the
    // product's frame path over it, so every round trip is a real syscall - and under a loaded
    // machine those round trips stop being microseconds. Measured 2026-10-17: 2s alone here,
    // and PASSING alone on the CI runner with a 60s per-test timeout, while the same file inside
    // a 2-way batch exceeded its 600s stall budget (heartbeats clean, no failing test). The
    // runner's own note above describes this exact signature, so it is the runner's job.
    // The file may be renamed to `*.private.test.js` to declare the internals it pins, and the group's job is to
    // serialize a heavy seam, not to forbid a suffix: the marker is tolerated here for the same reason it is
    // honoured by the audit's test-only-export reading.
    name: "named-pipe-real-time-coordinator",
    pattern: /gameplay-task-subagent(?:\.private)?\.test\.js$/u,
  }),
  Object.freeze({
    // The same signature, measured 2026-10-26 on CI: 117 tests pass alone in 34.5 s, and in a two-file batch the
    // file reported 21 tests and then went silent for 27 minutes with no heartbeat and no failing test. It drives
    // the real Player Host and a real named-pipe bridge, so its round trips degrade under company exactly as the
    // group above does. Grouped by the runner rather than slowed by a bigger budget, because the reading that
    // distinguished the two - a heartbeat age - measured the runner's own timer, not the child's work. See the
    // silence threshold below for the reading that does distinguish them.
    //
    // The family, not one file: the measurement belongs to the seam every one of these files drives, so a group that
    // named a single file would leave the other groups it was split into in the parallel pool.
    name: "stardew-player-host-lifecycle",
    pattern: /stardew-production-lifecycle-coordinator(?:-[a-z0-9]+)*\.internal\.test\.js$/u,
  }),
]);

/**
 * The compiled files whose name begins with this drive one real Player Host over one real named-pipe bridge, so every
 * one of them has to belong to a declared exclusive group. Declared once: the group's pattern above and the coverage
 * assertion below both read it, so a file added to the family cannot miss the group and quietly rejoin the pool that
 * produced the 27-minute silence.
 */
export const PLAYER_HOST_LIFECYCLE_FAMILY = "stardew-production-lifecycle-coordinator";

/**
 * The family's population in one reading: every `dist-test`-relative file that names the family, and the members
 * that belong to no exclusive group. The two counts come from one filter so a file that is ungrouped is also
 * counted as matched - a reading whose numerator and denominator could disagree is the defect it exists for.
 */
export function playerHostLifecycleFamilyReading(relativePaths) {
  const matched = relativePaths.filter((path) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    return name.startsWith(PLAYER_HOST_LIFECYCLE_FAMILY);
  });
  return { matched, ungrouped: matched.filter((path) => exclusiveGroupsFor(path).length === 0) };
}

/** The `dist-test`-relative files that name the family but belong to no exclusive group. */
export function ungroupedPlayerHostLifecycleFiles(relativePaths) {
  return playerHostLifecycleFamilyReading(relativePaths).ungrouped;
}

/** The declared exclusive groups a path belongs to, identified by its `dist-test`-relative shape. */
export function exclusiveGroupsFor(relativePath) {
  const normalized = String(relativePath).replaceAll("\\", "/");
  return EXCLUSIVE_FILE_GROUPS.filter((group) => group.pattern.test(normalized));
}

/**
 * The runner must not add parallelism the machine cannot absorb.
 *
 * Excess concurrency never reports itself as "the runner was too eager"; it reports itself as a
 * per-file stall-budget expiry or a loopback `ECONNRESET` on a file that is individually fine,
 * and both are then attributed to that file. Measured on the development machine: with ~60
 * unrelated node processes already running, `gameplay-task-subagent.private.test.js` exceeds a 180s
 * budget inside a batch although it takes 2s alone, and `tavern-management-dialogue-web.test.js`
 * returned `TypeError: fetch failed / read ECONNRESET` in a full run while passing 28/28 alone.
 *
 * So the default is derived from what THIS machine reports it can run, never from a constant.
 * `availableParallelism()` honours the process's own CPU affinity and CPU-group limits, so a
 * container restricted to one effective CPU decodes to 1; `cpus()` is only the fallback because it
 * reports hardware the process may not be allowed to use. An explicit
 * `GAMEBUDDY_HOST_TEST_COMPILED_CONCURRENCY` still wins, and an invalid one still fails closed with
 * `invalid_test_concurrency`.
 *
 * MEASURED on the 32-CPU development machine over the same 161 compiled files that name the Game /
 * Stardew surface: 2 concurrent children ran the set in 185s, 12 in 95s, 16 in 87s. The wall floor
 * was the slowest single file (72s), so the useful band is wide and a ceiling of two threw most of
 * the machine away - the derivation below is what those readings buy. The share is a fraction of
 * the machine rather than all of it because the suite's children are not the only work on a
 * development machine, and the ceiling stops a wider box from turning the run into spawn churn.
 */
export function machineDefaultConcurrency(parallelism = availableParallelism?.() ?? cpus().length) {
  const reported = Math.ceil(Math.max(1, parallelism) * CONCURRENCY_SHARE_OF_PARALLELISM);
  return Math.max(1, Math.min(MAX_DEFAULT_TEST_CONCURRENCY, reported));
}

const DEFAULT_TEST_CONCURRENCY = machineDefaultConcurrency();
/**
 * A batch sized for the concurrency that will run it: the point of a batch is to keep every slot
 * busy, and a batch smaller than the concurrency cannot.
 */
export function defaultTestBatchSize(concurrency = DEFAULT_TEST_CONCURRENCY) {
  return Math.max(DEFAULT_TEST_BATCH_SIZE, concurrency * TEST_FILES_PER_CONCURRENT_SLOT);
}
/**
 * Per-file budget: a STALL detector, not a speed bound. It exists so a file that never
 * resolves is named and bounded instead of consuming the run; the suite deadline owns the real
 * bound. Sized generously because a legitimately slow file under load is otherwise reported as a
 * hang: measured here, `gameplay-task-subagent.private.test.js` takes 2s alone and exceeded a 180s budget
 * inside a 4-way batch on a machine already running ~60 other node processes.
 */
export const DEFAULT_TEST_FILE_TIMEOUT_MS = 600_000;

/**
 * How long a live child may be silent before the runner names it, and why neither number here is invented.
 *
 * The runner observes silence two ways and only one of them used to exist: its own heartbeat (`onHeartbeat`,
 * every `DEFAULT_HEARTBEAT_INTERVAL_MS`) fires whether or not the child printed anything, so it can only say
 * "I am still supervising". The child's own output (`onOutput`) is the reading that separates a working file
 * from a passed file whose process leaked a handle and stayed alive. Measured 2026-11-12: a lifecycle file's
 * 17 tests all passed 43 ms into its life, the process then sat silent and was killed at its 600 s budget, and
 * the failure said `silent_for_ms=31` - the age of a timer tick, which everyone read as "the file was working".
 *
 * The baseline is that poll interval: silence shorter than the gap between two heartbeats cannot be observed at
 * all, and no passing file in an ordinary batch has ever been quiet for one poll, let alone `MARGIN` of them. A
 * file that COMPLETED raises the baseline to `MARGIN` times its own largest observed gap, so a genuinely slow
 * stretch is not named as a leak - a killed file's silence never raises it, because that silence is the defect
 * rather than the norm. Both the observed maximum and the resulting threshold are printed in the population
 * line, so this stays a reading an operator can revise instead of a constant to be taken on faith.
 */
const OUTPUT_SILENCE_GAP_MARGIN = 4;

export function outputSilenceThresholdMs(observedMaxGapMs = 0) {
  return OUTPUT_SILENCE_GAP_MARGIN * Math.max(DEFAULT_HEARTBEAT_INTERVAL_MS, observedMaxGapMs);
}
// Windows release CI runs each compiled file in an isolated Node coordinator.
// The whole suite remains bounded, but 15 minutes cannot accommodate its
// measured serialized Windows baseline and can shrink a final child below its
// own startup/cleanup minimum.
//
// 45 minutes, not 25: the smaller bound was sized for a suite that stopped at its first failing
// batch, which is a run that could always finish early. A suite that runs every batch cannot use
// that number - measured 2026-11-12 on this machine, batches 1-36 consumed the whole 25 minutes
// (one file alone spent its full 600 s budget) and batches 37-40 were reported
// `not_run: reason=suite_deadline`. A 40-batch run needed ~28 minutes of batch time, plus the build
// and the script phase. Overshooting 45 still says which batches did not run, by name, and exits
// non-zero, so the bound is a stop, never a truncation that reads as success.
const DEFAULT_TEST_SUITE_TIMEOUT_MS = 45 * 60_000;

function configuredCount(value, defaultValue, code) {
  if (value === undefined) return defaultValue;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) throw runnerError(code, String(value));
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw runnerError(code, value);
  return parsed;
}

function configuredBatchSize(value, defaultValue = DEFAULT_TEST_BATCH_SIZE) {
  return configuredCount(value, defaultValue, "invalid_test_batch_size");
}

function configuredConcurrency(value, defaultValue = DEFAULT_TEST_CONCURRENCY) {
  return configuredCount(value, defaultValue, "invalid_test_concurrency");
}

function batchFilesForLog(paths) {
  return paths.map((path) => relativePath(path)).join(",");
}

function runnerError(code, path) {
  return new Error(`${code}:${path}`);
}

// One backslash, so a Windows path is normalized exactly once: the literal had been written with two,
// which matches nothing, so every path this produces kept its backslashes (messages and heartbeat
// labels alike). `exclusiveGroupsFor` always wrote it correctly, which is why the group matching worked
// while the message spelling did not.
function relativePath(path) {
  return relative(hostRoot, path).replaceAll("\\", "/");
}

function assertContained(root, path) {
  const pathRelative = relative(root, path);
  if (isAbsolute(pathRelative) || pathRelative === ".." || pathRelative.startsWith(`..${sep}`)) {
    throw runnerError("test_path_traversal", path);
  }
}

async function assertDirectory(path) {
  let details;
  try {
    details = await lstat(path);
  } catch (error) {
    if (error?.code === "ENOENT") throw runnerError("test_root_missing", path);
    throw error;
  }
  if (details.isSymbolicLink()) throw runnerError("test_path_symlink_or_reparse", path);
  if (!details.isDirectory()) throw runnerError("test_root_not_directory", path);
}

/** Discover only regular test files below a real test root. */
export async function discoverTestFiles(root = defaultTestRoot, extension = ".test.js") {
  const resolvedRoot = resolve(root);
  await assertDirectory(resolvedRoot);
  const tests = [];

  async function walk(directory) {
    assertContained(resolvedRoot, directory);
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = resolve(directory, entry.name);
      assertContained(resolvedRoot, path);
      const details = await lstat(path);
      if (details.isSymbolicLink()) throw runnerError("test_path_symlink_or_reparse", path);
      if (details.isDirectory()) {
        await walk(path);
      } else if (details.isFile() && entry.name.endsWith(extension)) {
        tests.push(path);
      }
    }
  }

  await walk(resolvedRoot);
  tests.sort((left, right) => left.localeCompare(right, "en"));
  if (tests.length === 0) throw runnerError("test_files_missing", resolvedRoot);
  return tests;
}

export async function runDiscoveredTests(paths, { node = process.execPath, runChild = runBoundedChild, timeoutMs = undefined, onHeartbeat = undefined, onOutput = undefined } = {}) {
  if (!Array.isArray(paths) || paths.length === 0) throw runnerError("test_files_missing", defaultTestRoot);
  // The children run under `node`. A compiled test that must spawn its own Node child (node:test's
  // module mocks, a Node-only realpath) cannot trust its own `process.execPath`, because under
  // `bun test` that is bun. Children inherit this environment, so publish the exact command this
  // coordinator runs them under; the resolution stays in one place instead of each test guessing.
  process.env.GAMEBUDDY_HOST_TEST_NODE = node;
  const args = [
    "--import",
    pathToFileURL(resolve(hostRoot, "scripts", "compiled-test-bootstrap.mjs")).href,
    "--test",
    "--test-concurrency=1",
    ...paths,
  ];
  // Tests deliberately resolve repository-owned source and test-only assets
  // relative to the Host package. Supplying an absolute test path does not
  // change Node's cwd, so keep this invariant in the shared runner.
  return await runChild({
    command: node,
    args,
    cwd: hostRoot,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(onHeartbeat === undefined ? {} : { onHeartbeat }),
    ...(onOutput === undefined ? {} : { onOutput }),
  });
}

function reportHeartbeat(suite) {
  return ({ pid, elapsedMs }) => {
    // Node's spec reporter often remains silent while a deliberately
    // serialized long-running test is active. This preserves the global
    // supervisor deadline while making liveness visible to CI and operators.
    console.error(`host_test_suite_heartbeat:suite=${suite}:pid=${pid ?? "unknown"}:elapsed_ms=${elapsedMs}`);
  };
}

export function chunkTestFiles(paths, batchSize = DEFAULT_TEST_BATCH_SIZE) {
  if (!Array.isArray(paths) || paths.length === 0) throw runnerError("test_files_missing", defaultTestRoot);
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw runnerError("invalid_test_batch_size", String(batchSize));
  const batches = [];
  for (let index = 0; index < paths.length; index += batchSize) batches.push(paths.slice(index, index + batchSize));
  return batches;
}

/**
 * Run one batch's files as isolated children, at most `concurrency` at a time.
 * A file that starts still sees the suite's remaining budget. A failure, or an
 * exhausted deadline, stops new files from starting; every already-started
 * child is awaited before this returns, so a batch cannot report success (or a
 * failure) while one of its children is still running.
 */
  async function runBatchFiles({ batch, batchLabel, concurrency, deadlineMs, perFileMs, run, now, suite, outputSilence, keepGoing = false, retryEnvironmental = true }) {
    /**
     * The failure to report for one child, with the runner's own budget kill relabelled to name the
     * file and the budget - and with the killed child's captured output kept. One spelling for both
     * the first attempt and the retry: a second budget kill must still read the same way.
     */
    const describeRunFailure = (path, message, budgetMs, output, moment) =>
      message.startsWith("test_supervisor_timeout:")
        ? runnerError(
            "test_file_timeout",
            // Two clocks, never one: `since_heartbeat_ms` is the supervisor's own timer and `idle_ms` is the
            // child's silence. The timer says the runner still supervises, never that the child is working - the
            // measured leak reported a heartbeat 5 s old beside output 35 s old, and the first number alone read
            // as a slow file.
            `${relativePath(path)}:budget_ms=${budgetMs}:since_heartbeat_ms=${moment?.sinceHeartbeatMs ?? "unknown"}:idle_ms=${moment?.idleMs ?? "unknown"}${output === "" ? "" : `\n${output}`}`,
          )
        : new Error(message);
    const failures = new Array(batch.length);
    /** One reading per file: the child's own summary, or the reason there is none. */
    const fileReadings = new Array(batch.length);
    let nextIndex = 0;
    let stopped = false;
    /**
     * One child, with both of its liveness readings.
     *
     * `onHeartbeat` is an interval timer in the supervisor: it fires whether or not the child has said anything, so
     * a file whose tests all passed and then leaked a listening socket answers it exactly like a working one.
     * `onOutput` is the child's own last word. A child that printed and then went quiet is a leaked handle; a child
     * that never printed at all is usually a wrong entry point or a failed spawn, so the line names which one it is
     * rather than making the next reader guess from one silence.
     */
    const runWatched = async (path, budgetMs) => {
      const label = relativePath(path);
      const startedAtMs = now();
      const silence = { lastOutputAtMs: startedAtMs, lastHeartbeatAtMs: startedAtMs, sawOutput: false, named: false, maxGapMs: 0 };
      const readings = () => ({
        idleMs: Math.max(0, now() - silence.lastOutputAtMs),
        sinceHeartbeatMs: Math.max(0, now() - silence.lastHeartbeatAtMs),
      });
      // `last_output_ms` is when the child last spoke, measured from the file's own start; `idle_ms` is how long it has
      // been quiet since. Together they read as "spoke at 43 ms, quiet for 595 s" instead of one number whose clock the
      // reader has to infer.
      const nameSilence = (moment = readings()) => {
        silence.named = true;
        console.error(
          `child_alive_after_output:${label}:kind=${silence.sawOutput ? "after_output" : "no_output"}:last_output_ms=${silence.sawOutput ? silence.lastOutputAtMs - startedAtMs : "none"}:idle_ms=${moment.idleMs}:since_heartbeat_ms=${moment.sinceHeartbeatMs}`,
        );
      };
      const heartbeat = reportHeartbeat(`${batchLabel}:file=${label}`);
      try {
        const completed = await run([path], {
          timeoutMs: budgetMs,
          onHeartbeat: (beat) => {
            const moment = readings();
            silence.lastHeartbeatAtMs = now();
            heartbeat(beat);
            // The heartbeat is the runner's only periodic look at a child, so it is also where a leak is named
            // before the budget runs out: nothing else in this process observes an alive child between outputs.
            if (!silence.named && moment.idleMs >= outputSilenceThresholdMs(outputSilence.maxGapMs)) nameSilence(moment);
          },
          onOutput: () => {
            const at = now();
            silence.maxGapMs = Math.max(silence.maxGapMs, at - silence.lastOutputAtMs);
            silence.lastOutputAtMs = at;
            silence.sawOutput = true;
          },
        });
        // The child's own summary is read HERE, on the success path: a file that passed is what most of the run's tests
        // are, and a total built only from failures would report the numerator without the denominator.
        const text = typeof completed?.output === "string" ? completed.output : undefined;
        silence.maxGapMs = Math.max(silence.maxGapMs, now() - silence.lastOutputAtMs);
        outputSilence.maxGapMs = Math.max(outputSilence.maxGapMs, silence.maxGapMs);
        return { ok: true, text, summary: readTestSummary(text), textRead: text !== undefined };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const moment = readings();
        // A deadline kill always says why the child was still alive, whether or not the threshold had tripped: the
        // kill with no reason is what let a passed file be read as a slow one for a third of a suite's overshoot.
        if (message.startsWith("test_supervisor_timeout:") && !silence.named) nameSilence(moment);
        // `sawOutput` travels with the failure: it is the reading `child_alive_after_output:kind=` publishes, and
        // the batch summary's `no_output` kind is derived from this same field rather than from a second opinion
        // about the child's text.
        //
        // A FAILING child still reports its own counts (`fail 1`), so its summary is read from the text the supervisor
        // kept beside the message. That is where the run's `fail N` comes from; the failure record says which test.
        const text = childOutput(message);
        return { ok: false, message, moment, sawOutput: silence.sawOutput, text, summary: readTestSummary(text), textRead: true };
      }
    };
  const runOne = async (index) => {
    const path = batch[index];
    const fileRemainingMs = deadlineMs - now();
    if (fileRemainingMs < 100) {
        // A file the suite deadline stopped from starting produced no output itself, and says so in the same
        // fields a run file does, so the batch summary never has to guess.
        failures[index] = { path, error: runnerError("test_suite_timeout", suite), output: "", sawOutput: false };
        fileReadings[index] = { path, summary: undefined, textRead: false, failed: true };
        stopped = true;
        return;
    }
    // A file gets its own budget, not the suite's remaining deadline. A test that
    // never resolves is not a slow test - it is a run that never reports anything,
    // and with only a suite-wide deadline one such file consumes every remaining
    // minute and the suite disappears without a result. This bound is the difference
    // between "this file hung" (named, bounded) and silence; it is deliberately far
    // above the slowest legitimate test (tens of seconds).
    const budgetMs = Math.min(fileRemainingMs, perFileMs);
    const attempt = await runWatched(path, budgetMs);
    fileReadings[index] = { path, summary: attempt.summary, textRead: attempt.textRead, failed: !attempt.ok };
    if (attempt.ok) return;
    // Only a child the supervisor had to KILL is a budget expiry. Anything else - a non-zero
    // exit, a spawn error - is the child's own failure and must keep its own message, output
    // and code: reporting a real failure as "the budget expired" hides the reason it failed,
    // and the budget is not even what ended it (`budgetMs === perFileMs` only says the per-file
    // bound was the smaller of the two). Relabelling must not discard what the killed child had
    // produced: the supervisor's own message carries its bounded output after the first newline.
    const output = childOutput(attempt.message);
    failures[index] = {
      path,
      budgetMs,
      output,
      sawOutput: attempt.sawOutput,
      error: describeRunFailure(path, attempt.message, budgetMs, output, attempt.moment),
    };
    // A batch stops at its first failure unless the caller asked to see everything. The
    // remaining files in the batch are still run under `--keep-going`, which exists because
    // this machine's environmental failures were costing whole batches of information.
    if (!keepGoing) stopped = true;
  };
  // Files that contend on one machine-global resource run one at a time and only after the
  // concurrent pool has drained, so they can never overlap each other while everything else
  // keeps its parallelism.
  const exclusiveIndexes = batch.map((path, index) => index).filter((index) => exclusiveGroupsFor(relativePath(batch[index])).length > 0);
  const ordinaryIndexes = batch.map((path, index) => index).filter((index) => exclusiveGroupsFor(relativePath(batch[index])).length === 0);
  const worker = async () => {
    while (!stopped) {
      const index = ordinaryIndexes[nextIndex++];
      if (index === undefined) return;
      await runOne(index);
    }
  };
  const workers = [];
  for (let index = 0; index < Math.min(concurrency, ordinaryIndexes.length); index++) workers.push(worker());
  await Promise.all(workers);
    for (const index of exclusiveIndexes) {
      if (stopped) break;
      await runOne(index);
    }
    // A failure that is the machine's - no assertion in the child's output, and a named transport or
    // budget cause - gets ONE retry, and it gets it here, after both pools have drained, so the
    // retry really is the file alone. Anything else, and anything that fails again, is a failure.
    //
    // A budget kill is only the machine's when the BATCH shortened the budget
    // (`Math.min(fileRemainingMs, perFileMs)`): then a slow-but-passing file was killed for the suite's
    // remaining time. A kill at the file's own full budget is the file being too slow or hung, and it is
    // reported by name rather than costing a second budget.
    if (retryEnvironmental) {
      for (const [index, failure] of failures.entries()) {
        if (failure === undefined || !isEnvironmentalFailure(failure.error)) continue;
        const budgetKill = (failure.error.message ?? "").startsWith("test_file_timeout:");
        if (budgetKill && failure.budgetMs === perFileMs) continue;
        const path = batch[index];
        const label = relativePath(path);
        const retryRemainingMs = deadlineMs - now();
        console.error(`host_test_suite_file_retry:suite=${batchLabel}:file=${label}:reason=environmental`);
        if (retryRemainingMs < 100) {
          console.error(`host_test_suite_file_retry_skipped:suite=${batchLabel}:file=${label}:reason=suite_deadline`);
          continue;
        }
        const retryBudgetMs = Math.min(retryRemainingMs, perFileMs);
        // The retry is watched the same way as the first attempt: a second budget kill must say why that child was
        // still alive too, and the retry is the run where "it passed alone" is told apart from "it passed and leaked".
        const attempt = await runWatched(path, retryBudgetMs);
        // The retry replaces the first attempt's reading too: the file is reported once, with the counts of the attempt
        // the run actually stands on.
        fileReadings[index] = { path, summary: attempt.summary, textRead: attempt.textRead, failed: !attempt.ok };
        if (attempt.ok) {
          console.error(`host_test_suite_file_retry_outcome:suite=${batchLabel}:file=${label}:outcome=passed`);
          failures[index] = undefined;
          continue;
        }
        // The second failure is what the run reports, and it keeps the child's own message: a
        // retry that fails for a different reason is that reason - relabelled the same way the
        // first attempt was, so a second budget kill still names the file and its budget.
        const output = childOutput(attempt.message);
        console.error(`host_test_suite_file_retry_outcome:suite=${batchLabel}:file=${label}:outcome=failed`);
        failures[index] = {
          path,
          budgetMs: retryBudgetMs,
          output,
          sawOutput: attempt.sawOutput,
          error: describeRunFailure(path, attempt.message, retryBudgetMs, output, attempt.moment),
        };
      }
    }
    // Report the earliest-launched failure so the batch stays deterministic
    // instead of surfacing whichever child happened to lose the race.
    return {
      failures: failures.filter((failure) => failure !== undefined),
      readings: fileReadings.filter((reading) => reading !== undefined),
    };
  }

/**
 * Causes that mean the machine rather than the code, for the one bounded retry below.
 *
 * The rule is deliberately two-sided: a child whose output carries an assertion failure is NEVER
 * environmental, whatever else it printed, and a retry is bounded to one attempt - so a cause that
 * persists still fails the run. This exists because this machine resets loopback sockets under load
 * (a file that failed a batch with `read ECONNRESET` passed 10/10 on its own), and because two
 * publisher fixtures contend on one lock file in a temp root: the loser reports
 * `EPERM ... open '...\\.test-publisher.lock'` in a batch and passes when it runs alone. Without this
 * one such file hides every batch after it.
 *
 * `test_file_timeout` is here too, and that is deliberate: it is the relabel the runner applies when
 * **the supervisor killed the child** for its budget, not a judgement about the code - and a shortened
 * budget is what a batch gets when the suite deadline is near. The two-sided rule still holds: a child
 * whose captured output carries an assertion failure is never retried, so a file that asserted and
 * then hung keeps its own message.
 */
const ENVIRONMENTAL_FAILURE_CAUSES =
  /ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|EAI_AGAIN|EPERM|EBUSY|test_file_timeout|ERR_[A-Z_]+/u;
const ASSERTION_FAILURE_CAUSES = /AssertionError|ERR_ASSERTION|Expected values to be strictly|not ok \d+/u;

/** Whether a batch failure is the machine's, by the rule above - and never a child that asserted. */
export function isEnvironmentalFailure(error) {
  const text = error instanceof Error ? error.message : String(error);
  return !ASSERTION_FAILURE_CAUSES.test(text) && ENVIRONMENTAL_FAILURE_CAUSES.test(text);
}

/**
 * One Node test child's own summary, read from the child's own output.
 *
 * WHY THIS EXISTS. `pnpm --dir host test` published 452 files, 46 batches and "18 failing files" - and could not say
 * how many TESTS failed, because only three of its 46 batch summaries printed a count. Every lane's report for a day
 * read `tests: not measured`, and "18 files failed" cannot tell one failing assertion from four hundred. Node prints the
 * count itself, per child, in six lines of its own report; this reads them.
 *
 * FAIL-CLOSED. The six labels must all be present and `tests` must close as pass + fail + skipped + todo + cancelled.
 * A reporter that changes shape therefore yields `undefined` - "no summary" - rather than a plausible smaller number:
 * the run then names that file instead of publishing a total that quietly lost tests.
 */
const SUMMARY_LABELS = Object.freeze(["tests", "pass", "fail", "skipped", "todo", "cancelled"]);
const SUMMARY_LINE = /^ℹ (tests|pass|fail|skipped|todo|cancelled)\s+(\d+)\s*$/u;

export function readTestSummary(outputText) {
  const counts = new Map();
  for (const line of String(outputText ?? "").split("\n")) {
    const match = SUMMARY_LINE.exec(line.replace(/\r$/u, ""));
    if (match !== null) counts.set(match[1], Number(match[2]));
  }
  if (SUMMARY_LABELS.some((label) => !counts.has(label))) return undefined;
  const [tests, pass, fail, skipped, todo, cancelled] = SUMMARY_LABELS.map((label) => counts.get(label));
  if (tests !== pass + fail + skipped + todo + cancelled) return undefined;
  return Object.freeze({ tests, pass, fail, skipped, todo, cancelled });
}

/**
 * What a run's tests add up to, and what it could not read.
 *
 * `files` counts the files a summary was read for, so it can disagree with the files the run started - and it must,
 * because a file that failed before its first test printed no summary. `batches_without_a_summary` is the batches where
 * NO file produced a readable summary: a batch that prints nothing is `not measured`, not zero.
 */
export function suiteTotalsLine(totals) {
  const parts = [
    `host_test_suite_totals:files ${totals.files}`,
    `tests ${totals.tests}`,
    `pass ${totals.pass}`,
    `fail ${totals.fail}`,
    `skipped ${totals.skipped}`,
    `batches_without_a_summary: ${totals.batchesWithoutSummary}`,
  ];
  if (totals.filesWithoutSummary > 0) parts.push(`files_without_a_summary: ${totals.filesWithoutSummary}`);
  return parts.join(" · ");
}

/** One empty totals record: the accumulator every examined batch folds into. */
function emptyTotals() {
  return {
    files: 0,
    tests: 0,
    pass: 0,
    fail: 0,
    skipped: 0,
    batchesWithoutSummary: 0,
    filesWithoutSummary: 0,
    /** Files whose own text held no summary AND whose failure does not explain it: the reading a run must not pass on. */
    unexplained: [],
  };
}

/** Fold one examined batch's per-file readings into the run's totals. */
function foldBatchTotals(totals, readings) {
  let withSummary = 0;
  for (const reading of readings) {
    if (reading === undefined) continue;
    if (reading.summary === undefined) {
      totals.filesWithoutSummary += 1;
      // A failed file's own failure says why it printed no summary, so only a file that SUCCEEDED without one is a
      // loss of information: nothing else in the run accounts for it.
      if (reading.failed === false && reading.textRead) totals.unexplained.push(relativePath(reading.path));
      continue;
    }
    withSummary += 1;
    totals.files += 1;
    totals.tests += reading.summary.tests;
    totals.pass += reading.summary.pass;
    totals.fail += reading.summary.fail;
    totals.skipped += reading.summary.skipped;
  }
  if (withSummary === 0) totals.batchesWithoutSummary += 1;
  return totals;
}

/** One child's message, bounded: a single file's output must not bury the reading printed beside it. */
function boundedMessage(error, limit = 600) {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** The same message as one field of a `key=value` line, so a newline cannot split a log record. */
function singleLineMessage(message) {
  return message.replaceAll(/\s+/gu, " ").trim();
}

/**
 * The child's own output as it sits inside the supervisor's message: the supervisor's own fields fill the first
 * line, and everything after it is the child's. One helper, so a failure record's `output` and the relabelled
 * timeout message carry the same text instead of two slices of it.
 */
function childOutput(message) {
  const newline = message.indexOf("\n");
  return newline < 0 ? "" : message.slice(newline + 1);
}

/**
 * Which failures a batch summary has to tell apart.
 *
 * `assertions` is a test that failed, and the detail block carries its assertion. `no_output` is a child that
 * never spoke - the SAME reading `child_alive_after_output:...:kind=no_output` publishes, taken from the
 * supervisor's own output observation and carried on the failure, so the two lines cannot disagree.
 * `unparsed` is the third state, and it exists because the only alternative is to report it as one of the first
 * two: the child spoke, but its output holds no failing test this runner can read (a module resolution error,
 * an uncaught throw outside a test, a child killed at its budget after printing only passing tests). A reading
 * that cannot say "I could not read this" reports a passing diagnosis.
 */
export const BATCH_FAILURE_KINDS = Object.freeze(["assertions", "no_output", "unparsed"]);
const [ASSERTION_FAILURE_KIND, NO_OUTPUT_FAILURE_KIND, UNREADABLE_FAILURE_KIND] = BATCH_FAILURE_KINDS;

/**
 * At most this many failing files per batch get a detail block, each bounded to FAILURE_DETAIL_LINE_BUDGET
 * lines. A batch where every file failed must still fit on one screen; the files left out are named with the
 * command that shows them, so the cap costs a second run rather than the information.
 */
export const FAILURE_DETAIL_FILES_PER_BATCH = 3;
export const FAILURE_DETAIL_LINE_BUDGET = 12;

const FAILING_TESTS_SECTION = /^✖ failing tests:\s*$/u;
const TEST_CASE_ANCHOR = /^test at .+:\d+:\d+\s*$/u;
const REPORTED_TEST = /^(\s*)✖ (.+?) \([\d.]+m?s\)\s*$/u;
const ERROR_PROPERTY = /^\s{2,}(actual|expected|operator):\s?(.*)$/u;
const DIFF_LINE = /^\s{0,2}[+-] /u;
const DIFF_HEADER = /^\s*\+ actual - expected\s*$/u;
/** An assertion's `actual` can be a whole record; one property value is one bounded line. */
const PROPERTY_VALUE_LIMIT = 200;

/** A stack frame's file, line and column - or nothing when the frame is not one of the child's own files. */
function frameLocation(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("at ")) return undefined;
  const frame = trimmed.slice(3);
  const parenthesized = /\(([^()]*)\)$/u.exec(frame);
  const target = parenthesized === null ? frame : parenthesized[1];
  const location = /^(.*):(\d+):(\d+)$/u.exec(target);
  if (location === null) return undefined;
  const [, path, lineNumber, column] = location;
  if (path.startsWith("node:")) return undefined;
  let file = path;
  if (path.startsWith("file:")) {
    try {
      file = fileURLToPath(path);
    } catch {
      return undefined;
    }
  }
  const shown = isAbsolute(file) ? relativePath(file) : file.replaceAll("\\", "/");
  return `${shown}:${lineNumber}:${column}`;
}

/** The reporter's blocks inside its `✖ failing tests:` section, each starting at its own `test at` anchor. */
function failingTestBlocks(lines) {
  // The anchor is the separator when the reporter prints one; a reporter that prints only the `✖` line splits
  // there instead, in which case an unindented `✖` - never the one the anchor already introduced - starts a block.
  const anchored = lines.some((line) => TEST_CASE_ANCHOR.test(line));
  const blocks = [];
  let current;
  for (const line of lines) {
    const startsBlock = TEST_CASE_ANCHOR.test(line) || (!anchored && !/^\s/u.test(line) && REPORTED_TEST.test(line));
    if (startsBlock) {
      current = [line];
      blocks.push(current);
      continue;
    }
    current?.push(line);
  }
  return blocks;
}

/** One block's first failing test, field by field: name, message, expected/actual/operator, diff, first frame. */
function readFailingTestBlock(block) {
  const reported = [];
  let messageIndex = -1;
  for (const [index, line] of block.entries()) {
    const test = REPORTED_TEST.exec(line);
    if (test !== null) {
      reported.push({ index, depth: test[1].length, name: test[2] });
      continue;
    }
    if (messageIndex >= 0) continue;
    const trimmed = line.trim();
    // A nested subtest prints its own ✔/✖ line between its parent's name and the error that ended the run, and
    // the block's own anchor line is a location rather than a message.
    if (trimmed === "" || trimmed.startsWith("✔") || TEST_CASE_ANCHOR.test(line)) continue;
    messageIndex = index;
  }
  if (reported.length === 0) return undefined;
  // The innermost test that reported before the error: a nested subtest fails under its parent, and the
  // parent's name alone would send the next reader to the wrong test.
  const beforeError = reported.filter((entry) => messageIndex < 0 || entry.index < messageIndex);
  const named = (beforeError.length > 0 ? beforeError : reported).reduce((deepest, entry) =>
    entry.depth > deepest.depth ? entry : deepest,
  );
  const properties = {};
  for (const line of block) {
    const property = ERROR_PROPERTY.exec(line);
    if (property === null || Object.hasOwn(properties, property[1])) continue;
    const value = property[2].replace(/,$/u, "").trim();
    properties[property[1]] = value.length > PROPERTY_VALUE_LIMIT ? `${value.slice(0, PROPERTY_VALUE_LIMIT)}…` : value;
  }
  const at = block.slice(Math.max(messageIndex, 0)).map(frameLocation).find((location) => location !== undefined);
  const diff = block.filter((line) => !DIFF_HEADER.test(line) && DIFF_LINE.test(line));
  return { name: named.name, message: messageIndex < 0 ? undefined : block[messageIndex].trim(), properties, at, diff };
}

/**
 * The first failing test the child itself printed, read from its own output - or nothing when its output holds
 * no readable failing test.
 *
 * The reporter prints a ✔/✖ line per test as it happens and writes the diagnosis in a `✖ failing tests:`
 * section at the END of its output. A batch's own line shows the first 600 characters of a child's output, so
 * for a Node test child that was the ✔/✖ lines and the reason appeared nowhere: measured 2026-11-12, a
 * 27.5-minute run reported 21 failing batches with a file name, a test name, an exit code - and no assertion
 * message, no expected/actual and no location, so every one of them had to be re-run by hand.
 *
 * The location is the emitted file's own, relative to the Host root: `dist-test` is compiled without source
 * maps, so there is no mapping to apply and the frame is published as the child reported it.
 */
export function firstFailingTest(childOutputText) {
  const lines = String(childOutputText ?? "")
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const section = lines.findLastIndex((line) => FAILING_TESTS_SECTION.test(line));
  if (section < 0) return undefined;
  const [block] = failingTestBlocks(lines.slice(section + 1));
  return block === undefined ? undefined : readFailingTestBlock(block);
}

/** Which of the declared kinds this file's failure was, from the two readings already taken for it. */
export function batchFailureKind(failure, detail) {
  if (detail !== undefined) return ASSERTION_FAILURE_KIND;
  return failure.sawOutput === false ? NO_OUTPUT_FAILURE_KIND : UNREADABLE_FAILURE_KIND;
}

/**
 * One failing file's detail block: the assertion's own message, its expected/actual/operator, the first frame
 * outside Node, and the head of an actual-vs-expected diff - bounded, so a catastrophic batch stays readable.
 */
function failureDetailLines(detail, file) {
  const lines = [
    `host_test_suite_failure_detail:file=${file}:test=${singleLineMessage(detail.name)}:message=${singleLineMessage(detail.message ?? "none")}`,
  ];
  for (const key of ["expected", "actual", "operator"])
    if (detail.properties[key] !== undefined) lines.push(`  ${key}: ${detail.properties[key]}`);
  const room = FAILURE_DETAIL_LINE_BUDGET - lines.length - (detail.at === undefined ? 0 : 1);
  if (detail.diff.length > 0 && room > 1) {
    lines.push("  diff:");
    lines.push(...detail.diff.slice(0, room - 1));
  }
  if (detail.at !== undefined) lines.push(`  at: ${detail.at}`);
  return lines;
}

/**
 * What this suite run covered, published on every exit path.
 *
 * `batches examined M of N` is the reading that tells a complete run from a truncated one: without it,
 * a run that stopped at batch 6 printed the failing test's name and nothing that said 34 batches had
 * not run, so that run and a green suite were indistinguishable.
 */
function suitePopulationLine({ suite, batchesTotal, notRun, failedBatches, files, wallMs, maxSilentGapMs = 0 }) {
  const remaining = notRun.length;
  const parts = [`host_test_suite_population:suite=${suite}`, `batches examined ${batchesTotal - remaining} of ${batchesTotal}`];
  // One number, two readings, derived here so they cannot disagree.
  if (remaining > 0) parts.push(`remaining ${remaining} not run`, `batches_not_run ${remaining}`);
  parts.push(`failed ${failedBatches}`, `files ${files}`, `wall_ms ${wallMs}`);
  // The silence threshold is a reading, not a constant the next agent has to hunt for: the largest gap any COMPLETED
  // file showed in this run, and the threshold those gaps produce. A run where the two have converged is the run
  // where the threshold needs revisiting. Printed only when a file was actually examined - with no child run there is
  // no gap to report, and `max_silent_gap_ms 0` would answer a question nobody asked.
  if (files > 0)
    parts.push(`max_silent_gap_ms ${maxSilentGapMs}`, `output_silence_threshold_ms ${outputSilenceThresholdMs(maxSilentGapMs)}`);
  // `0 of 0` is the one reading that cannot tell "nothing to run" from "nothing ran", so it says which.
  if (batchesTotal === 0) parts.push("zero_population_blocked");
  return parts.join(" · ");
}

/** One batch the run did not examine, named with the files it would have run and why it did not. */
function notRunBatchLine(entry) {
  return `host_test_suite_batch_not_run:suite=${entry.label}:reason=${entry.reason}:files=${entry.files.length}:paths=${batchFilesForLog(entry.files)}`;
}

/**
 * The one error a suite's coverage produces: the failing files by name, each one's own message (a
 * reader needs the reason, not just the name), every batch that did not run, and the population reading
 * itself - so the exit code and the message say the same thing.
 */
function suiteFailureMessage({ suite, failures, notRun, population, totalsLine }) {
  const head =
    failures.length > 0
      ? `test_suite_failed:${failures.length} file(s): ${failures.map((failure) => relativePath(failure.path)).join(", ")}`
      : notRun.some((entry) => entry.reason === "suite_deadline")
        ? `test_suite_timeout:${suite}`
        : `test_suite_batches_not_run:${suite}`;
  return [
    head,
    ...failures.map((failure) => `${relativePath(failure.path)}: ${boundedMessage(failure.error)}`),
    ...notRun.map(notRunBatchLine),
    population,
    ...(totalsLine === undefined ? [] : [totalsLine]),
  ].join("\n");
}

/**
 * Run bounded, deterministic batches instead of giving every compiled test file to one long-lived
 * Node test coordinator. A test worker that fails to release an inherited handle can then affect at
 * most its own batch; the next batch gets a fresh coordinator. The deadline belongs to the entire
 * suite, not to each batch.
 *
 * Every batch runs by default, and the run ends by publishing what it covered. Before this, a failing
 * batch ended the run with its own child error and nothing said where the run had stopped: `batch
 * 6/40 failed` and "the suite is green" carried the same exit code and neither named the 34 batches
 * that never ran, so a truncated run was read as a passing suite. `--fail-fast` restores the old
 * behaviour for interactive use; the ladder's `pnpm --dir host test` and CI run everything.
 *
 * Batches stay sequential - that barrier is the isolation property - but the files inside one batch
 * are separate children, so up to `concurrency` Node startups overlap instead of paying the whole
 * serialized cost.
 *
 * Each file also gets its own budget (`perFileMs`). The suite deadline still bounds the whole run;
 * the per-file budget exists because a file that never resolves is a distinct failure from a slow
 * suite - without it, one hung test file consumes every remaining minute, the run ends with no result
 * at all, and the file that hung is never named.
 */
export async function runTestBatches(paths, {
  suite,
  batchSize = defaultTestBatchSize(),
  concurrency = DEFAULT_TEST_CONCURRENCY,
  timeoutMs = DEFAULT_TEST_SUITE_TIMEOUT_MS,
  perFileMs = DEFAULT_TEST_FILE_TIMEOUT_MS,
  keepGoing = true,
  retryEnvironmental = true,
  run = runDiscoveredTests,
  now = Date.now,
} = {}) {
  if (typeof suite !== "string" || suite.length === 0) throw runnerError("invalid_test_suite", String(suite));
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100) throw runnerError("invalid_test_suite_timeout", String(timeoutMs));
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw runnerError("invalid_test_concurrency", String(concurrency));
  if (!Number.isSafeInteger(perFileMs) || perFileMs < 100) throw runnerError("invalid_test_file_timeout", String(perFileMs));
  if (!Array.isArray(paths) || paths.length === 0) {
    // A suite with no files is a blocked reading, not a green one: it publishes the population it has
    // and then throws, so "nothing to run" still exits non-zero.
    console.error(suitePopulationLine({ suite, batchesTotal: 0, notRun: [], failedBatches: 0, files: 0, wallMs: 0 }));
    throw runnerError("test_files_missing", defaultTestRoot);
  }
  const batches = chunkTestFiles(paths, batchSize);
  const startedAtMs = now();
  const deadlineMs = startedAtMs + timeoutMs;
  const failures = [];
  const notRun = [];
  // The run's one observation of how long a COMPLETED child has ever been quiet: the threshold that names a leak is
  // derived from it, and its final value is published, so the two cannot drift apart.
  const outputSilence = { maxGapMs: 0 };
  let failedBatches = 0;
  // What the run's tests add up to, folded from each child's own summary as its batch is examined. The population line
  // says which files ran; this says how many tests they held, which is the reading no lane could previously publish.
  const totals = emptyTotals();
  // Batches from `from` on are coverage this run does not have. Each keeps the reason the run ended,
  // because "remaining 34 not run" without a reason is the reading this change replaces.
  const markNotRun = (from, reason) => {
    for (let index = from; index < batches.length; index += 1)
      notRun.push({ label: `${suite}:batch=${index + 1}/${batches.length}`, reason, files: batches[index] });
  };
  for (const [index, batch] of batches.entries()) {
    const batchLabel = `${suite}:batch=${index + 1}/${batches.length}`;
    const remainingMs = deadlineMs - now();
    if (remainingMs < 100) {
      markNotRun(index, "suite_deadline");
      break;
    }
    console.error(`host_test_suite_batch_start:suite=${batchLabel}:files=${batch.length}:paths=${batchFilesForLog(batch)}:remaining_ms=${remainingMs}`);
    let batchRun;
    try {
      batchRun = await runBatchFiles({ batch, batchLabel, concurrency, deadlineMs, perFileMs, run, now, suite, outputSilence, keepGoing, retryEnvironmental });
    } catch (error) {
      // A batch whose own run threw handed back no verdict for its files. That is missing coverage, and
      // recording it is what keeps the suite running instead of ending it here.
      notRun.push({ label: batchLabel, reason: `batch_error:${singleLineMessage(boundedMessage(error, 200))}`, files: batch });
      if (!keepGoing) {
        markNotRun(index + 1, "fail_fast");
        break;
      }
      continue;
    }
    foldBatchTotals(totals, batchRun.readings);
    const batchFailures = batchRun.failures;
    if (batchFailures.length === 0) continue;
    failedBatches += 1;
    failures.push(...batchFailures);
    // One reading per failing file, taken once: the detail block and the kind come from the same parse, and the
    // batch's own line names the set of kinds it contains - a batch that mixes an assertion with a child that
    // never spoke has to say both, because those two failures are not the same thing.
    const readings = batchFailures.map((failure) => {
      const detail = firstFailingTest(failure.output);
      return { failure, detail, kind: batchFailureKind(failure, detail) };
    });
    console.error(
      `host_test_suite_batch_failed:suite=${batchLabel}:files=${batchFilesForLog(batchFailures.map((failure) => failure.path))}:batch_failure_kind=${[...new Set(readings.map((entry) => entry.kind))].join(",")}:keeping_going=${keepGoing}`,
    );
    // The child's own message: with every batch running, the aggregate error is a summary, so this is
    // where a failing file's own output stays readable.
    let detailed = 0;
    const undetailed = [];
    for (const { failure, detail, kind } of readings) {
      const file = relativePath(failure.path);
      console.error(`host_test_suite_batch_failure:file=${file}:kind=${kind}\n${boundedMessage(failure.error)}`);
      if (detail === undefined) continue;
      if (detailed >= FAILURE_DETAIL_FILES_PER_BATCH) {
        undetailed.push(file);
        continue;
      }
      detailed += 1;
      for (const line of failureDetailLines(detail, file)) console.error(line);
    }
    if (undetailed.length > 0)
      console.error(
        `host_test_suite_failure_detail_omitted:suite=${batchLabel}:files=${undetailed.join(",")} · and ${undetailed.length} more files in this batch, run them individually for detail`,
      );
    // `--fail-fast` is the interactive mode: the first failing batch ends the run, and the batches it
    // never reached are published rather than dropped.
    if (!keepGoing) {
      markNotRun(index + 1, "fail_fast");
      break;
    }
  }
  const population = suitePopulationLine({
    suite,
    batchesTotal: batches.length,
    notRun,
    failedBatches,
    files: paths.length,
    wallMs: now() - startedAtMs,
    maxSilentGapMs: outputSilence.maxGapMs,
  });
  for (const entry of notRun) console.error(notRunBatchLine(entry));
  console.error(population);
  // The totals, on every exit path: the population says which files ran, this says how many tests they held and how
  // many of those failed. A green suite and a suite of zero tests used to print the same thing.
  const totalsLine = suiteTotalsLine(totals);
  console.error(totalsLine);
  const reading = Object.freeze({
    suite,
    files: totals.files,
    tests: totals.tests,
    pass: totals.pass,
    fail: totals.fail,
    skipped: totals.skipped,
    batchesWithoutSummary: totals.batchesWithoutSummary,
    filesWithoutSummary: totals.filesWithoutSummary,
    totalsLine,
  });
  // A file that PASSED and printed no summary is time the run cannot account for: nothing failed, nothing was killed,
  // and the totals are quietly smaller than the suite. That is the same defect as a batch that printed nothing, one
  // level down, so it fails the run and names the file instead of shrinking the denominator.
  if (totals.unexplained.length > 0) {
    const failure = new Error(
      `test_suite_totals_incomplete:${suite}:${totals.unexplained.length} file(s) printed no readable test summary: ${totals.unexplained.join(", ")}`,
    );
    failure.reading = reading;
    throw failure;
  }
  if (notRun.length === 0 && failures.length === 0) return reading;
  const failure = new Error(suiteFailureMessage({ suite, failures, notRun, population, totalsLine }));
  // The reading travels on the failure: the phase runner above has to be able to publish ONE total for the whole run,
  // and a suite that failed still counted every test it ran.
  failure.reading = reading;
  throw failure;
}

/**
 * Fail fast unless `dist-test` is the complete, current artifact the builder published.
 *
 * The inventory check runs first on purpose: a half-written tree otherwise reports
 * as unrelated `ERR_MODULE_NOT_FOUND` failures that finish in tens of milliseconds,
 * which is the failure that was twice misread as a product defect. It is deliberately
 * light (counts and paths, no digests) and honest about absence: an artifact built
 * before the inventory existed warns once and still runs.
 *
 * The freshness check runs next, and before the verification manifest, for the same reason in
 * the other direction: a COMPLETE artifact is not a CURRENT one, and the manifest proves
 * currency only by hashing the whole source and dependency trees (measured: 13.4s) and then
 * reporting a bare mismatch with no path and no remedy. One walk of `stat` calls names the
 * source that is newer than the build and the command that fixes it, so the cheap, actionable
 * answer comes first.
 */
export async function preflightTestArtifact({
  root = hostRoot,
  outputRoot = resolve(root, "dist-test"),
  sourceRoot = resolve(hostRoot, "src"),
} = {}) {
  const inventory = await assertTestArtifactInventory({ outputRoot });
  const freshness = await assertTestArtifactFreshness({ outputRoot, sourceRoot });
  if (inventory.status === "absent")
    console.error("host_test_artifact_inventory_absent:no test-artifact inventory was recorded; run `pnpm build:test` to record one");
  else if (freshness.status === "unrecorded")
    console.error("host_test_artifact_freshness_unrecorded:this inventory records no source stamp, so whether the artifact is stale can only be settled by its content digest; run `pnpm build:test` to record one");
  await assertHostVerificationArtifactManifest({ root, outputRoot });
}

export async function runCompiledTests({
  batchSize,
  concurrency = configuredConcurrency(process.env.GAMEBUDDY_HOST_TEST_COMPILED_CONCURRENCY),
  perFileMs = configuredCount(
    process.env.GAMEBUDDY_HOST_TEST_COMPILED_FILE_TIMEOUT_MS,
    DEFAULT_TEST_FILE_TIMEOUT_MS,
    "invalid_test_file_timeout",
  ),
  // Every batch runs by default; `--fail-fast` is the interactive mode and the exception. Before this
  // flag existed the default was fail-fast, which is why a green reading could not be told from a suite
  // that stopped at its first failing batch.
  keepGoing = !process.argv.includes("--fail-fast"),
} = {}) {
  // The batch follows the concurrency that will run it, so a machine with more slots gets batches
  // that can fill them. An explicit `GAMEBUDDY_HOST_TEST_COMPILED_BATCH_SIZE` still wins.
  // The concurrency is validated first: it is what the derived batch size is computed from, so an
  // unreadable concurrency must name itself rather than arrive as an unreadable batch size.
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw runnerError("invalid_test_concurrency", String(concurrency));
  const resolvedBatchSize = configuredBatchSize(
    process.env.GAMEBUDDY_HOST_TEST_COMPILED_BATCH_SIZE,
    batchSize ?? defaultTestBatchSize(concurrency),
  );
  if (!Number.isSafeInteger(resolvedBatchSize) || resolvedBatchSize < 1)
    throw runnerError("invalid_test_batch_size", String(resolvedBatchSize));
  // Validated here, beside the other two knobs, so a bad value fails before this function
  // touches the artifact manifest or discovers files - a knob that is off must not cost a build.
  if (!Number.isSafeInteger(perFileMs) || perFileMs < 100)
    throw runnerError("invalid_test_file_timeout", String(perFileMs));
  await preflightTestArtifact();
  const files = await discoverTestFiles(defaultTestRoot, ".test.js");
  const relativeFiles = files.map((file) => relativePath(file));
  for (const group of EXCLUSIVE_FILE_GROUPS) {
    const matched = relativeFiles.filter((path) => group.pattern.test(path));
    // Self-invalidating: a group whose files are gone (renamed, deleted, folded into one
    // build-once step) must fail here rather than quietly keep serializing nothing.
    if (matched.length === 0) throw runnerError("exclusive_group_matches_nothing", group.name);
  }
  // The other half of the same rule: a file that names the family but matched no group is a finding, not an ordinary
  // file. A pattern nobody re-checks would come back as a 27-minute silence under company, so the name is worth
  // nothing unless the runner refuses to run it ungrouped.
  const family = playerHostLifecycleFamilyReading(relativeFiles);
  // The reading before the assertion: "ungrouped=0" means nothing without the population it examined, and a leak
  // that renamed a file out of the family would otherwise print nothing at all.
  console.error(
    `host_test_exclusive_group_reading:family_pattern_matched=${family.matched.length}:grouped=${family.matched.length - family.ungrouped.length}:ungrouped=${family.ungrouped.length}`,
  );
  if (family.ungrouped.length > 0) throw runnerError("ungrouped_heavy_suite", family.ungrouped.join(","));
  return await runTestBatches(files, {
    suite: "compiled",
    // A batch is a barrier: it ends when its slowest file ends, so every file a batch cannot hold is
    // waited for twice. When the run keeps going (the default, and what CI runs) the files are one
    // batch and the concurrency - not an arbitrary group boundary - decides how much of the machine is
    // used. `--fail-fast` keeps the small batch, because stopping soon after a failure is its point.
    batchSize: keepGoing ? Math.max(resolvedBatchSize, files.length) : resolvedBatchSize,
    concurrency,
    perFileMs,
    keepGoing,
  });
}

export async function runScriptTests({
  // Same knob as the compiled phase: every script batch runs by default, and `--fail-fast` stops at the
  // first failing one. It was missing here once, which is why the first run that ever reached this phase
  // reported one file and abandoned the other three batches.
  keepGoing = !process.argv.includes("--fail-fast"),
} = {}) {
  // Script tests run after the artifact lock is released. Some of them
  // intentionally invoke public package scripts to verify lock contention, and
  // one of them removes dist-test on purpose; overlapping those would create
  // the contention they are asserting about, so they stay serialized.
  return await runTestBatches(await discoverTestFiles(defaultScriptTestRoot, ".test.mjs"), {
    suite: "scripts",
    concurrency: 1,
    keepGoing,
  });
}

async function main() {
  await runCompiledTests();
  await runScriptTests();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.stack ?? error.message);
    process.exitCode = 1;
  });
}

/**
 * 性能预算棘轮：每条已测量的路径只许保持或变快，不许变慢。
 *
 * WHY A RATCHET AND NOT AN ABSOLUTE TARGET: ops/sec is a fact about the machine that ran the
 * measurement, not about the code alone. A committed absolute target would be red on every
 * developer box that is not the one it was written on, and a gate that is always red is a gate
 * nobody reads. So `tools/perf/baseline.json` records what each case measured when it was
 * recorded, and this gate only asks "did this path get slower than it was". It is a regression
 * detector for the machine it runs on, which is what a lane needs before it lands a change.
 *
 * WHAT IT COMPARES: per-op cost, because that is the number a regression moves. A case may cost up
 * to `BUDGET_TOLERANCE` (50%) more than it recorded before this gate fails - deliberately loose
 * against scheduler noise, still far short of the regressions this suite exists to catch (a
 * per-transition append becoming a whole-journal rewrite is 2 orders of magnitude, and an O(n)
 * serialisation on a 2000-span trace is tens of times).
 *
 * WHAT `--update` RECORDS: each case's worst reading across `RECORDING_PROCESSES` independent
 * benchmark processes, not the best window of one. The jitter that flips a case red is BETWEEN
 * processes, not inside one - two runs of the same code differed by up to +86.9% on a single case,
 * while sustained CPU load moved one run's own best by only ±10% on 12 of 14 cases - so a number
 * recorded from one process leaves the budget to whichever process a later run happens to get. A
 * worst-of-K recording is what makes the relationship `best <= 1.5 x worst`: a later run has to beat
 * the worst of K readings by half again before it fails, so the noise must be large AND land outside
 * the recorded sample, while a real regression (an O(n) change, an order of magnitude) still crosses it.
 *
 * THE BASELINE BELONGS TO THE MACHINE THAT RECORDED IT, AND A MACHINE THAT CANNOT COMPARE IS NOT A PASS: the
 * tolerance is 50%, and two boxes differ by more than that on the same code (measured 2026-10-22: every
 * large case 57-126% over a baseline recorded elsewhere, with nothing changed). So the baseline records
 * `os.platform()`, `os.arch()`, the processor count and the CPU model, and a run on another machine has
 * compared NOTHING - which it says with `perf_budget_not_measured:machine_identity_changed:<recorded>:<actual>
 * compared=0 recorded=<n>` and exit 1. It used to say `perf_budget_skipped: ...` and exit 0, and that reading
 * was the defect: a box that never compared a number read exactly like one that compared every number. A
 * baseline written before this field existed is the same non-comparison with `machine_identity_unrecorded`,
 * because a machine that is unknown is not this one either.
 *
 * `--accept-machine-skip` IS THE ONLY WAY THIS SKIP EXITS 0, and it is a decision somebody writes down. CI's
 * derived gates job runs `pnpm check:perf-budget`, whose command in package.json passes the flag: its runners
 * are not the machine that recorded the baseline, so a non-comparison there is the intended outcome, and that
 * job's aggregate reads the `perf_budget_skipped:` marker and counts this gate `not_measured` rather than
 * `passed` (tools/check-ci-coverage.mjs). The line still states `compared=0`, so the skip is a flag in a
 * command line and never a silence. A lane that needs the numbers runs the gate without the flag, and a machine
 * that cannot compare then fails closed instead of reading green.
 *
 * THE OTHER DIRECTION IS GATED TOO: a case that is measured but not recorded fails (a new path
 * cannot be added without a budget), and a recorded case that is no longer measured fails (a
 * deleted or renamed benchmark cannot silently leave the gate). Both fail loudly instead of
 * passing a gate that checked less than it claims.
 *
 * THE BASELINE LAGS BY DESIGN, AND THE GATE SAYS BY HOW MUCH: the recorded numbers belong to the
 * revision they were recorded at, and no commit that makes a path faster re-records them - which is
 * exactly why they drift. A run states the distance from that revision to HEAD and what it means: the
 * headroom printed in front of each case belongs to that older code, not to this revision. It is a
 * report and not a verdict - a lagging baseline is the normal state of a ratchet, so the distance
 * never changes the exit code - and a revision this clone does not know (a shallow checkout, a
 * baseline from a branch since squashed away) is a named line rather than a crash or silence.
 *
 * THE RECORDED `revision` IS METADATA, NOT A COMPARISON KEY: `compare` reads `cases` and nothing else, so a
 * baseline recorded 854 commits ago compares exactly as strictly as one recorded at HEAD - the revision only
 * tells the reader whose headroom is printed under each case. That is said here because a stale revision looks
 * like a reason to distrust the numbers (measured 2026-11-12: a lane read `perf_budget_baseline_behind` as part
 * of why the half was unreadable) when it is the ratchet's normal state, so it is maintained by re-recording
 * deliberately when a path gets faster, never by treating the distance as a key.
 *
 * Usage:
 *   node tools/check-perf-budget.mjs                           # re-measure the suite and ratchet
 *   node tools/check-perf-budget.mjs --update                  # re-record the worst of K processes
 *   node tools/check-perf-budget.mjs --results <file>          # compare a saved suite output
 *   node tools/check-perf-budget.mjs --root <dir>              # the gate's own fixture
 *   node tools/check-perf-budget.mjs --accept-machine-skip     # exit 0 where not comparing is the intent (CI)
 *
 * THE HALF THAT CANNOT MEASURE AT ALL SAYS WHICH BYTES ARE STALE: the bench files measure the Host's emitted test
 * artifact, and that artifact refuses to load when its sources have changed (`live_run_artifact_stale`). The refusal
 * is right, and as `perf_suite_failed:exits=1` under six stack traces it was unreadable - no file, no modification
 * time, no build stamp, no worktree state. So the gate asks `tools/perf/artifact-readiness.mjs` before it measures and
 * prints `perf_budget_not_measured:artifact_stale:<reason> compared=0 benchFiles=<n>` with the input, its mtime, the
 * stamp the artifact was built at and whether that input is dirty in this checkout: the four facts that separate
 * "rebuild" from "another lane is mid-flight". It does not rebuild - an artifact this gate rebuilt itself would be
 * compared against itself - and it does not measure a partial suite either.
 *
 * ACTION PACE. The same entry point also holds the game-action performance standard
 * (`tools/lib/action-pace.mjs`): one action's measured game-side milliseconds against what the
 * engine itself forces a player to spend on the same work. It reads run artifacts, not this box,
 * so it runs on a machine the microbenchmark baseline belongs to somebody else.
 *
 * The floor is ONE SWING OF THE ACTION'S ANIMATION PLUS THE WALK THE CHANNEL RECORDED for it.
 * MEASURED 2026-11-24 (`round99`): the Mod has minted no `tile_advanced` receipt since 2026-11-11
 * (the per-tile progress fact was removed - `design/fact-authority.md`), and a modern execution's
 * receipt chain holds ONE receipt. So on a run from today the `receipts` channel has neither a walk
 * nor a duration, and the row falls through to `program`, which charges the LATTICE between the
 * tiles its own nodes report (`walk=lattice`, a lower bound, so the ratio is a ceiling). Every row
 * prints which walk it charged, and a channel that records no position says `walk unrecorded` rather
 * than charging a zero that reads like "nothing walked".
 *
 *   node tools/check-perf-budget.mjs --action-pace-only       # just the pace verdict
 *   node tools/check-perf-budget.mjs --bundles <dir>           # the population (default <root>/.live-runs)
 *   node tools/check-perf-budget.mjs --record-action-pace      # re-record the pace ratchet
 *
 * PROGRAM PACE. The unit that can see where `round99` lost its day: not inside an action but across a
 * program's schedule (`tools/lib/program-pace.mjs`). It divides a program's own wall clock - the Mod's
 * `programTrace.jsonl`, first node's dispatch to last node's settle - by the native floor of the same
 * nodes (one swing each plus the lattice between the tiles they worked). A run's aggregate is the line
 * that is gated, at 0.6: 1.5x the worst of rounds 94-99, 1.33x the pooled corpus (0.45), and below the
 * 0.68 a doubled `round99` reads - the 1.0 it replaced could not see a doubling. Its population is
 * printed, and a run with too few priceable programs says so instead of averaging what is left.
 *
 * EVERY READING NAMES ITS WORST THREE PROGRAMS, on a green run as well as a red one, with the span that
 * held each: `held by node n03 collect_animal_product 1.5s (64% of the wall)` is a node's service time,
 * `held by the 0.2s idle between n01 and n02` is the Host round trip and the model thinking. Measured on
 * `round99`: the run's worst program was three successful barn chores whose 2.3s was one milking node -
 * and that node was NOT a slow node: the Mod's own cost line read `total_ms=12.02;approach_ms=0.00;
 * floods=0` while the 1465 ms was the engine's `MilkPail` animation (four 400 ms frames), which the floor
 * had priced as a generic 480 ms swing. Priced at its own branch the same program reads 1.41, so the
 * corpus max moved from 4.47 to the first-node walks below. Measured over the corpus, the three densest
 * are 21.01, 17.9 and 13.28, and every one of them is held by its FIRST node, whose walk in the floor
 * charges nowhere: a small program's ratio is
 * often the metric's gap rather than the run's defect, which is why the verdict rests on the aggregate.
 *
 *   node tools/check-perf-budget.mjs --program-pace-only      # just the program-schedule verdict
 *
 * TURN WASTE. The other half of the day, and the one no action or program can see: how many of her
 * turns bought nothing (`tools/lib/turn-waste.mjs`). Three numbers, printed apart because they have
 * three causes - the share of submission-bearing turns whose submissions all produced no state change
 * (no receipt, refused, or a receipt the Mod's own words call "already done"), the refused work she
 * re-sent, and identical reads repeated with no action between. A turn the artifacts cannot decide is
 * `not_measured` and is never counted as waste. The ceiling is 0.5, and it is placed by two readings:
 * the last two days' worst (0.472) stays green and twice `round99` (0.562) is red.
 *
 * THE JUDGED RUN'S EMPTY TURNS ARE NAMED, grouped by cause, one line per cause: `refused 14: turn 9
 * stardew_plan_work plan_script_uses_forbidden:Math · turn 30 stardew_express_emote(express_emote)
 * cutscene_active · ...` and `no_receipt:stardew_observe 5: turn 6 stardew_observe · ...`. That is what
 * the number cannot say and a lane needs: `round99`'s 28.1% is 14 refusals under eleven codes - five
 * the Host's script compiler refusing a plan before a node ran, four the body's own animation channel
 * (three `cutscene_active`, one `emote_busy`), five the navigation and movement terminals - plus 13
 * reads that could not change anything by construction.
 *
 * WHAT NEITHER OF THE TWO CAN SEE, stated on their lines as well: program pace prices TIME, never
 * outcome, so a program that is fast and wrong reads as dense; and turn waste counts a turn that got
 * one `succeeded` receipt as work however little it bought, so six refused-then-corrected attempts
 * inside one turn read as a working turn.
 *
 *   node tools/check-perf-budget.mjs --turn-waste-only        # just the turn account
 *
 * SCALING. The same entry point also holds the machine-independent shape gate (`--scaling`): every bench file runs as a
 * size pair in its own process and its ratio must stay in the band the case declares. A band is a claim about how cost
 * follows input (linear vs quadratic) rather than a number about the box, so it needs no recorded baseline and no quiet
 * machine. `--scaling` is its own mode: it compares nothing against tools/perf/baseline.json.
 *
 *   node tools/check-perf-budget.mjs --scaling                 # run every bench file as a pair and check its band
 *   node tools/check-perf-budget.mjs --scaling --json          # machine-readable runs and findings
 *
 * red-proof: fixture  a saved suite reading with `admission.action/large` at 215.72 µs/op against the recorded 107.86
 *                     -> `perf_budget_failed slow=1 ... +100.0%`, exit 1 (tools/perf/budget.test.mjs)
 * red-proof: fixture  a bundle whose `harvest_crop` duration is doubled -> `action_pace_above_native_floor:harvest_crop:`
 *                     naming the action, its ratio, ours and the floor, exit 1 (tools/perf/action-pace.test.mjs)
 * red-proof: fixture  a bundle whose three programs each take 4x their native floor ->
 *                     `program_pace_above_native_floor:4:0.6 examined=3` with the population and the program named,
 *                     exit 1 (tools/perf/program-pace.test.mjs)
 * red-proof: fixture  the same schedules at 0.34 stay green at the 0.6 ceiling while the doubled 0.68 is red
 *                     (tools/perf/program-pace.test.mjs)
 * red-proof: fixture  a run with 10 empty turns of 19 -> `turn_waste_above_ceiling:0.526:0.5`, exit 1, with the ten
 *                     turns named by index and tool (tools/perf/turn-waste.test.mjs)
 * red-proof: fixture  a baseline carrying another machine's `machine` -> `perf_budget_not_measured:machine_identity_changed:`
 *                     with both identities and `compared=0`, exit 1, where it used to exit 0; the same fixture with
 *                     `--accept-machine-skip` -> `perf_budget_skipped: ... compared=0`, exit 0 (tools/perf/budget.test.mjs)
 * red-proof: fixture  one byte changed in an input the artifact's manifest records ->
 *                     `perf_budget_not_measured:artifact_stale:artifact_content_mismatch:<the input>` naming its mtime,
 *                     the artifact's build stamp and `worktree=modified`, exit 1 (tools/perf/artifact-readiness.test.mjs)
 * red-proof: inject  a ratio outside its band (an injected quadratic closure over the measured axis) ->
 *                     `perf_scaling_failed findings=1 ...` with `perf_scaling_ratio_out_of_band:<case>` naming the
 *                     case, both sizes, the ratio and the band (gates/data/check-perf-budget.test.mjs)
 */

export const gateDeclaration = {
  id: "check-perf-budget",
  domain: "data",
  tier: "l2",
  kind: "ratchet",
};

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  actionPaceRecord,
  compareActionPace,
  measureActionPace,
  renderActionPace,
} from "../../tools/lib/action-pace.mjs";
import { compareProgramPace, measureProgramPace, renderProgramPace } from "../../tools/lib/program-pace.mjs";
import { compareTurnWaste, measureTurnWaste, renderTurnWaste } from "../../tools/lib/turn-waste.mjs";
import { assessBenchmarkArtifact } from "../../tools/perf/artifact-readiness.mjs";
import { PERF_SCALING_ENV } from "../../tools/perf/harness.mjs";
import { benchFiles, caseResults, runSuite } from "../../tools/perf/run-benchmarks.mjs";
import { runWhenEntry } from "../../tools/scripts/cli-entry.mjs";
import { repositoryRoot as findRepositoryRoot } from "../../tools/lib/repository-root.mjs";

const repositoryRoot = findRepositoryRoot(import.meta.url);

/** How much more a path may cost than it recorded, before the difference is a regression. */
export const BUDGET_TOLERANCE = 0.5;

/**
 * How many independent benchmark processes `--update` takes the worst of.
 *
 * One is not enough: a best-of-5 inside one process still carries that process's own scheduling
 * luck, and that is the luck a later run cannot reproduce. Three bounds the cost of a re-record
 * (one suite run is about 5 seconds here) while making the recorded number a worst rather than a
 * best; see the header for why the spread lives between processes.
 */
const RECORDING_PROCESSES = 3;

/** One bench file's default: how long a whole --scaling run may take before it is reported as hung. */
const BENCH_TIMEOUT_MS = 10 * 60_000;

const baselineFor = (root) => join(root, "tools", "perf", "baseline.json");
const actionPaceBaselineFor = (root) => join(root, "tools", "perf", "action-pace-baseline.json");

/** What one case may cost per op: its recorded cost plus the tolerance. */
export function budgetMicros(recorded) {
  return recorded.perOpMicros * (1 + BUDGET_TOLERANCE);
}

/** The machine this run measures on, in the fields a baseline records so a later run can tell. */
export function machineIdentity() {
  const processors = cpus();
  return {
    platform: platform(),
    arch: arch(),
    processors: processors.length,
    // Windows pads the model string with spaces; the padding is not part of the identity.
    cpuModel: (processors[0]?.model ?? "unknown").trim(),
  };
}

/** One line naming a machine, for the skip message and for what `--update` prints. */
export function machineLabel(machine) {
  return `${machine.platform}/${machine.arch}/${machine.processors} cpus/${machine.cpuModel}`;
}

/**
 * Why this run cannot compare, or undefined when it can.
 *
 * A missing identity is the older baseline, which recorded nothing about its machine: unknown is not the
 * current one, so it cannot be compared either, and saying that is what lets this field be added without
 * pretending the numbers were portable all along. What this returns is the comparison's identity, not a
 * verdict: the two lines below are the two verdicts a caller may intend, and neither of them is green.
 */
export function machineComparison(recorded, current) {
  if (recorded === undefined)
    return { code: "machine_identity_unrecorded", recorded: "unrecorded", current: machineLabel(current) };
  const same =
    recorded.platform === current.platform &&
    recorded.arch === current.arch &&
    recorded.processors === current.processors &&
    recorded.cpuModel === current.cpuModel;
  if (same) return undefined;
  return { code: "machine_identity_changed", recorded: machineLabel(recorded), current: machineLabel(current) };
}

/**
 * A run that did not compare, and the population it never touched: `compared=0` is the number the reading rests on,
 * and `recorded` is how many cases the baseline holds. `not_measured` is a blocked reading here, so it exits 1.
 */
export function machineNotMeasuredLine({ comparison, recordedCases }) {
  return `perf_budget_not_measured:${comparison.code}:${comparison.recorded}:${comparison.current} compared=0 recorded=${recordedCases}`;
}

/**
 * The same non-comparison under `--accept-machine-skip`: the marker the CI aggregate reads, still stating `compared=0`
 * so accepting the skip never renames it a comparison.
 */
export function machineAcceptedSkipLine({ comparison, recordedCases }) {
  const basis =
    comparison.code === "machine_identity_unrecorded"
      ? `baseline predates the machine identity, measured on ${comparison.current}`
      : `baseline recorded on ${comparison.recorded}, measured on ${comparison.current}`;
  return `perf_budget_skipped: ${basis}, compared=0 recorded=${recordedCases}`;
}

/**
 * The line that says what produced the numbers a budget is measured from: a worst-of-K recording is
 * a different statistic from the single best-of-5 an older baseline holds, and a reader comparing a
 * budget against a measurement needs to know which one is in front of them.
 */
export function recordingLine(recording) {
  if (recording === undefined) {
    return "perf_budget_baseline_recording: none, so each budget is 1.5x a single best-of-5 reading rather than a worst";
  }
  return `perf_budget_baseline_recording: each budget is 1.5x the ${recording.statistic} of ${recording.processes} independent benchmark processes`;
}

/** One `git` call's trimmed stdout, or undefined when git cannot answer (unknown revision, no repo). */
function gitOutput(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

const commits = (count) => `${count} commit${count === 1 ? "" : "s"}`;

/**
 * How far the baseline's revision sits from HEAD: `behind` are HEAD's commits the baseline does not
 * have, `ahead` are the baseline's that HEAD does not have. Undefined when this clone does not know
 * the revision - a fact about the clone, not a defect in the baseline, so it is reported not raised.
 */
export function revisionDistance(revision, root) {
  const output = gitOutput(["rev-list", "--count", "--left-right", `${revision}...HEAD`], root);
  if (output === undefined) return undefined;
  const [ahead, behind] = output.split(/\s+/u).map(Number);
  return { ahead, behind };
}

/**
 * The line placing the baseline's revision against HEAD, and what a reader should conclude from the
 * numbers under it: a case's headroom is measured from the revision its budget was recorded at.
 */
export function revisionLine(revision, distance) {
  if (distance === undefined) {
    return `perf_budget_baseline_unknown: baseline revision ${revision} is not a commit in this clone, so the numbers below cannot be placed against HEAD; the headroom in front of each case is that baseline's, not this revision's`;
  }
  const { ahead, behind } = distance;
  if (ahead === 0 && behind === 0) {
    return `perf_budget_baseline_current: baseline revision ${revision} is HEAD; the numbers below were recorded at this revision`;
  }
  if (ahead === 0) {
    return `perf_budget_baseline_behind: baseline revision ${revision} is ${commits(behind)} behind HEAD; the numbers below describe that older code, so the headroom in front of each case is not this revision's headroom`;
  }
  if (behind === 0) {
    return `perf_budget_baseline_ahead: baseline revision ${revision} is ${commits(ahead)} ahead of HEAD; the numbers below describe code this checkout does not contain, so the headroom in front of each case is not this revision's headroom`;
  }
  return `perf_budget_baseline_diverged: baseline revision ${revision} is ${commits(behind)} behind and ${commits(ahead)} ahead of HEAD; the numbers below describe other code, so the headroom in front of each case is not this revision's headroom`;
}

/**
 * The cases that cost more than their budget, the measured cases no baseline records, the recorded
 * cases nothing measured any more, and any case measured twice.
 */
export function compare({ baselineCases, results }) {
  const slow = [];
  const unrecorded = [];
  const duplicates = [];
  const measured = new Map();
  for (const result of results) {
    const key = `${result.id}/${result.size}`;
    if (measured.has(key)) duplicates.push(key);
    measured.set(key, result);
  }
  for (const [key, result] of measured) {
    const recorded = baselineCases[key];
    if (recorded === undefined) {
      unrecorded.push(key);
      continue;
    }
    const budget = budgetMicros(recorded);
    if (result.perOpMicros > budget) slow.push({ key, result, recorded, budget });
  }
  const missing = Object.keys(baselineCases).filter((key) => !measured.has(key));
  return { slow, unrecorded, duplicates, missing };
}

const valueOf = (argv, name) => {
  const index = argv.indexOf(name);
  return index < 0 ? undefined : argv[index + 1];
};

/** One benchmark file population and one case-output parser, shared by every perf section. */
export { benchFiles as benchmarkFiles, caseResults as benchmarkCaseResults };

/** One bench file's process: its case records, or its failing status and captured output. */
export function runBenchmarkFile(
  file,
  { root = repositoryRoot, timeoutMs, env = {}, marker, notRunCode = "perf_bench_file_not_run" } = {},
) {
  const label = relative(root, file);
  try {
    const stdout = execFileSync(process.execPath, ["--test", label], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 128 * 1024 * 1024,
      timeout: timeoutMs,
      env: { ...process.env, ...env },
    });
    return { file: label, status: 0, readings: caseResults(stdout, marker) };
  } catch (error) {
    if (typeof error.status !== "number" && error.code !== "ETIMEDOUT")
      throw new Error(`${notRunCode}:${label}:${error.message}`);
    return {
      file: label,
      status: typeof error.status === "number" ? error.status : "timeout",
      readings: caseResults(String(error.stdout ?? ""), marker),
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? ""),
    };
  }
}

/** The suite's case results: re-measured, or read from a saved output. */
function measureCases(argv) {
  const resultsPath = valueOf(argv, "--results");
  if (resultsPath !== undefined) return caseResults(readFileSync(resolve(resultsPath), "utf8"));
  const runs = runSuite({ files: benchFiles() });
  const stdout = runs.map((run) => run.stdout).join("\n");
  const failed = runs.filter((run) => run.status !== 0);
  if (failed.length > 0) {
    // A failing benchmark is a failing gate: it means the suite itself could not produce numbers.
    throw new Error(
      `perf_suite_failed:exits=${failed.map((run) => run.status).join(",")}\n${failed
        .map((run) => `${run.stdout}${run.stderr}`)
        .join("\n")}`,
    );
  }
  return caseResults(stdout);
}

/** The cases one suite run measured, keyed the way a baseline keys them. */
function byKey(results) {
  return new Map(results.map((result) => [`${result.id}/${result.size}`, result]));
}

const sortedKeys = (cases) => [...cases.keys()].sort((left, right) => left.localeCompare(right, "en"));

/**
 * What a recording holds: per case, the reading with the highest per-op cost across `readings`, one
 * entry per process. `opsPerSecond` and `detail` come from that same reading, so a recorded number
 * stays one measurement rather than a mixture of K.
 *
 * The processes must have measured the same cases. A bench file that only one of them loaded would
 * otherwise record a number for a case the others never ran, and the gate would compare a later run
 * against it.
 */
export function worstOfProcesses(readings) {
  const keys = sortedKeys(readings[0]);
  for (const reading of readings.slice(1)) {
    const seen = sortedKeys(reading);
    if (seen.join("\n") === keys.join("\n")) continue;
    const drift = seen.find((key) => !keys.includes(key)) ?? keys.find((key) => !seen.includes(key));
    throw new Error(`perf_suite_inconsistent_cases:${drift}`);
  }
  const cases = {};
  for (const key of keys) {
    const worst = readings
      .map((reading) => reading.get(key))
      .reduce((left, right) => (right.perOpMicros > left.perOpMicros ? right : left));
    cases[key] = {
      opsPerSecond: worst.opsPerSecond,
      perOpMicros: worst.perOpMicros,
      ...(worst.detail === undefined ? {} : { detail: worst.detail }),
    };
  }
  return cases;
}

/**
 * Records what `RECORDING_PROCESSES` independent benchmark processes measured, keeping each case's
 * worst reading, and prints every reading - so the number can be argued with later rather than
 * trusted, and so a worst-of-K is visibly not a single best-of-5.
 */
function recordWorst({ root, machine, argv }) {
  if (valueOf(argv, "--results") !== undefined) {
    // A recording states how many processes produced it; a saved output is one process's readings.
    throw new Error("perf_update_reads_no_saved_results: a recording is measured, never copied");
  }
  const readings = [];
  for (let process = 1; process <= RECORDING_PROCESSES; process += 1) readings.push(byKey(measureCases(argv)));
  if (readings[0].size === 0) throw new Error("perf_suite_measured_no_cases");
  const cases = worstOfProcesses(readings);
  const recorded = {
    note: `Per-case perf measurements recorded from this machine, in ops/sec and microseconds per op, at the revision below. Each case is the worst reading across the ${RECORDING_PROCESSES} independent benchmark processes named under \`recording\`, because the spread a budget has to absorb lives between processes rather than inside one. tools/check-perf-budget.mjs re-measures and fails when a case costs more than its recorded per-op cost plus BUDGET_TOLERANCE, or when the set of measured cases no longer matches this file. Re-record deliberately, in its own commit, when a change makes a path faster; never to silence a regression. These are the numbers of the machine under \`machine\`: a run on another machine states perf_budget_skipped instead of comparing, because per-op cost describes the box as much as the code.`,
    revision: execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    }).trim(),
    machine,
    tolerance: BUDGET_TOLERANCE,
    recording: { statistic: "worst", processes: RECORDING_PROCESSES },
    cases,
  };
  writeFileSync(baselineFor(root), `${JSON.stringify(recorded, null, 2)}\n`);
  process.stdout.write(
    `perf_budget_recorded cases=${Object.keys(cases).length} statistic=worst processes=${RECORDING_PROCESSES} ` +
      `revision=${recorded.revision} machine=${machineLabel(machine)}\n`,
  );
  for (const [key, value] of Object.entries(cases)) {
    const each = readings.map((reading) => reading.get(key).perOpMicros).join(" ");
    process.stdout.write(
      `  ${key} worst ${value.perOpMicros} µs/op ${value.opsPerSecond} ops/s readings ${each} µs/op\n`,
    );
  }
}

/**
 * The action-pace section: one action's measured game-side milliseconds against what the
 * engine itself forces a player to spend on the same work.
 *
 * WHY IT LIVES IN THIS SCRIPT AND NOT IN ITS OWN: "one perf entry" is the point. A
 * second perf script is a second thing a lane has to remember to run, and a gate nobody
 * runs is indistinguishable from a passing one. This section runs before the
 * microbenchmark comparison and on a machine the microbenchmark baseline belongs to
 * somebody else, because it measures artifacts rather than the box.
 */
function actionPaceSection({ root, argv }) {
  const bundles = resolve(valueOf(argv, "--bundles") ?? join(root, ".live-runs"));
  const baselinePath = actionPaceBaselineFor(root);
  const measurement = measureActionPace({ bundleRoot: bundles });
  if (argv.includes("--record-action-pace")) {
    if (measurement.status !== "measured")
      throw new Error(`action_pace_record_needs_a_measurement:${measurement.status}:${bundles}`);
    const record = actionPaceRecord({ measurement });
    writeFileSync(baselinePath, `${JSON.stringify(record, null, 2)}\n`);
    process.stdout.write(
      `action_pace_recorded actions=${Object.keys(record.actions).length} examined=${measurement.timedInstances} ` +
        `actionTraceFiles=${measurement.actionTraceFiles} timelineFiles=${measurement.timelineFiles} ` +
        `resultFiles=${measurement.resultFiles}\n`,
    );
    return false;
  }
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : { actions: {} };
  const rendered = renderActionPace({
    measurement,
    verdict: compareActionPace({ measurement, baseline }),
    bundleRoot: bundles,
  });
  for (const line of rendered.lines) process.stdout.write(`${line}\n`);
  return rendered.failed;
}

/**
 * The PROGRAM pace section: how many times the native floor a run's programs took, where the waste
 * `round99` measured sat between actions rather than inside one.
 *
 * WHY IT IS A SECTION OF THIS SCRIPT AND NOT ITS OWN ENTRY POINT: the same reason as the action
 * pace above. One perf entry, or the gate nobody runs is the gate nobody sees. It reads run
 * artifacts (`programTrace.jsonl` + `result.json`), never this box's benchmark baseline.
 */
function programPaceSection({ root, argv }) {
  const bundles = resolve(valueOf(argv, "--bundles") ?? join(root, ".live-runs"));
  const measurement = measureProgramPace({ bundleRoot: bundles });
  const rendered = renderProgramPace({
    measurement,
    verdict: compareProgramPace({ measurement }),
    bundleRoot: bundles,
  });
  for (const line of rendered.lines) process.stdout.write(`${line}\n`);
  return rendered.failed;
}

/**
 * The TURN WASTE section: the share of her working turns that bought nothing, plus the two numbers
 * beside it (refused resubmissions, repeated identical reads) that have their own causes.
 *
 * It reads the session record the bundle publishes by name, so it needs no game and no box: the
 * same artifact the run itself wrote. `round99` is why it exists - a day whose account read
 * `worked: 24, worked_silently: 76` while four read rounds and a refused plan ate its afternoon.
 */
function turnWasteSection({ root, argv }) {
  const bundles = resolve(valueOf(argv, "--bundles") ?? join(root, ".live-runs"));
  const measurement = measureTurnWaste({ bundleRoot: bundles });
  const rendered = renderTurnWaste({
    measurement,
    verdict: compareTurnWaste({ measurement }),
    bundleRoot: bundles,
  });
  for (const line of rendered.lines) process.stdout.write(`${line}\n`);
  return rendered.failed;
}

/**
 * Every finding a set of scaling runs produces: a reading outside its declared band, a reading with no band, and a
 * bench file that reported no pair at all. Pure, so the falsifier can drive it with constructed readings and with the
 * readings a real measurement produced.
 */
export function evaluateScaling(runs) {
  const findings = [];
  for (const run of runs) {
    if (run.readings.length === 0) {
      findings.push({
        code: "scaling_absent",
        detail:
          `${run.file} reported no PERF_SCALING_RESULT: every bench file in the suite must declare the ` +
          "size axis it scales along, so a case cannot leave this instrument by deleting its pair",
      });
      continue;
    }
    for (const reading of run.readings) {
      const where = `${reading.id} in ${run.file}`;
      const band = reading.band;
      if (band === undefined || !Number.isFinite(band.min) || !Number.isFinite(band.max) || !(band.min < band.max)) {
        findings.push({
          code: "band_not_declared",
          case: reading.id,
          detail: `${where} carries no readable band ({ min, max, reason } with min < max)`,
        });
        continue;
      }
      if (!(reading.multiple > 1)) {
        findings.push({
          code: "axis_not_growing",
          case: reading.id,
          detail: `${where} declares axis ${String(reading.axis)} but its input does not grow (x${reading.multiple})`,
        });
        continue;
      }
      if (reading.ratio < band.min || reading.ratio > band.max) {
        findings.push({
          code: "ratio_out_of_band",
          case: reading.id,
          detail:
            `${where}: ${reading.multiple}x ${reading.axis} cost ${reading.ratio}x the per-op time, ` +
            `outside the declared band [${band.min}, ${band.max}] (${band.reason})`,
        });
      }
    }
  }
  return findings;
}

/** One bench file's scaling process: its ratio readings, or its failing status and captured output. */
function runScalingBenchFile(file, root) {
  return runBenchmarkFile(file, {
    root,
    timeoutMs: BENCH_TIMEOUT_MS,
    env: { [PERF_SCALING_ENV]: "1" },
    marker: "PERF_SCALING_RESULT",
    notRunCode: "perf_scaling_bench_not_run",
  });
}

/** The first line a failing scaling bench printed about WHY, rather than only its exit status. */
function scalingFailureDetail(run) {
  const lines = `${run.stderr ?? ""}\n${run.stdout ?? ""}`.split("\n").map((line) => line.trim());
  const named = lines.find(
    (line) =>
      ["Error:", "TypeError:", "AssertionError:"].some((prefix) => line.startsWith(prefix)) ||
      line === "Error" ||
      line === "TypeError" ||
      line === "AssertionError" ||
      line.includes("live_run_artifact_") ||
      line.includes("✖ "),
  );
  return named ?? lines.find((line) => line.length > 0) ?? "the bench printed nothing";
}

/** The per-case line a reader needs: which axis, both sizes, the ratio, and the band it had to clear. */
function scalingReadingLine(reading) {
  const [from, to] = reading.points;
  const verdict = reading.ratio >= reading.band.min && reading.ratio <= reading.band.max ? "✓" : "✖";
  return (
    `${verdict} ${reading.id}: ${reading.multiple}x ${reading.axis} ` +
    `(${from.value} -> ${to.value}) cost ${reading.ratio}x ` +
    `(${from.perOpMicros} -> ${to.perOpMicros} µs/op), band [${reading.band.min}, ${reading.band.max}]`
  );
}

/** The machine-independent scaling mode: each bench file as a size pair, checked against its declared band. */
function scalingSection({ root, argv }) {
  const runs = benchFiles(resolve(root, "tools", "perf")).map((file) => runScalingBenchFile(file, root));
  const failed = runs.filter((run) => run.status !== 0);
  const findings = [
    ...failed.map((run) => ({
      code: "bench_failed",
      detail: `${run.file} exited ${String(run.status)}: ${scalingFailureDetail(run)}`,
    })),
    ...evaluateScaling(runs.filter((run) => run.status === 0)),
  ];
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ runs, findings }, null, 2)}\n`);
    return findings.length === 0 ? 0 : 1;
  }
  for (const run of runs) for (const reading of run.readings) process.stdout.write(`${scalingReadingLine(reading)}\n`);
  const pairs = runs.reduce((total, run) => total + run.readings.length, 0);
  const axes = [...new Set(runs.flatMap((run) => run.readings.map((reading) => reading.axis)))].sort().join(",");
  if (findings.length === 0) {
    process.stdout.write(`perf_scaling_ok files=${runs.length} pairs=${pairs} axes=${axes}\n`);
    return 0;
  }
  process.stdout.write(`perf_scaling_failed findings=${findings.length} files=${runs.length} pairs=${pairs}\n`);
  for (const finding of findings)
    process.stderr.write(`perf_scaling_${finding.code}:${finding.case ?? ""} ${finding.detail}\n`);
  process.stderr.write(
    "fix: a band is a claim about the shape of the operation at two sizes. Widening one without a measurement\n" +
      "     records the wrong shape; re-measure the pair, state the new ratio and what a quadratic reads, and\n" +
      "     put both numbers in the case's reason.\n",
  );
  return 1;
}

async function main(argv) {
  const root = resolve(valueOf(argv, "--root") ?? repositoryRoot);
  if (argv.includes("--scaling")) return scalingSection({ root, argv });
  if (argv.includes("--record-action-pace")) return actionPaceSection({ root, argv }) ? 1 : 0;
  // Each section stands alone for a lane that wants one verdict without paying for the others: the
  // same script, one mode, never a second perf entry point.
  const only = (name) => argv.includes(name);
  const actionOnly = only("--action-pace-only");
  const programOnly = only("--program-pace-only");
  const wasteOnly = only("--turn-waste-only");
  if (actionOnly || programOnly || wasteOnly) {
    const failed = [
      actionOnly ? actionPaceSection({ root, argv }) : false,
      programOnly ? programPaceSection({ root, argv }) : false,
      wasteOnly ? turnWasteSection({ root, argv }) : false,
    ];
    return failed.some(Boolean) ? 1 : 0;
  }
  // The three artifact sections run before the microbenchmark comparison and OUTSIDE the machine
  // skip inside `checkMicrobenchmarks`: they read run artifacts, not ops/sec out of this box, so
  // another machine's microbenchmark baseline has nothing to say about them.
  const paceFailed =
    actionPaceSection({ root, argv }) || programPaceSection({ root, argv }) || turnWasteSection({ root, argv });
  return await checkMicrobenchmarks({ root, argv, paceFailed });
}

async function checkMicrobenchmarks({ root, argv, paceFailed }) {
  const update = argv.includes("--update");
  const machine = machineIdentity();
  const baseline = update ? undefined : JSON.parse(readFileSync(baselineFor(root), "utf8"));
  if (baseline !== undefined) {
    const comparison = machineComparison(baseline.machine, machine);
    if (comparison !== undefined) {
      // Not measured: this machine's numbers are not this baseline's numbers, and measuring them would
      // only produce a red that says "another box" in the shape of a regression. The default reading says
      // exactly that and stops; `--accept-machine-skip` says the same thing and exits 0, because a caller
      // such as CI's derived gates job intended the non-comparison and records that decision in its command.
      const recordedCases = Object.keys(baseline.cases).length;
      if (argv.includes("--accept-machine-skip")) {
        process.stdout.write(`${machineAcceptedSkipLine({ comparison, recordedCases })}\n`);
        return paceFailed ? 1 : 0;
      }
      process.stdout.write(`${machineNotMeasuredLine({ comparison, recordedCases })}\n`);
      process.stdout.write(
        `  this is not the machine that recorded tools/perf/baseline.json, so nothing was compared; pass --accept-machine-skip\n` +
          "  only where that non-comparison is the intended outcome (CI does), never to make a reading green\n",
      );
      return 1;
    }
    // Before the measurement, because it describes the numbers that follow rather than the verdict.
    process.stdout.write(`${revisionLine(baseline.revision, revisionDistance(baseline.revision, root))}\n`);
    process.stdout.write(`${recordingLine(baseline.recording)}\n`);
  }
  // A saved suite output needs no artifact, and no number of bench files: only a re-measurement does.
  if (valueOf(argv, "--results") === undefined) {
    const readiness = await assessBenchmarkArtifact({ root, benchFiles: benchFiles().length });
    if (!readiness.ready) {
      for (const line of readiness.lines) process.stdout.write(`${line}\n`);
      return 1;
    }
  }
  if (update) {
    recordWorst({ root, machine, argv });
    return paceFailed ? 1 : 0;
  }

  const results = measureCases(argv).sort((left, right) =>
    `${left.id}/${left.size}`.localeCompare(`${right.id}/${right.size}`, "en"),
  );
  if (results.length === 0) throw new Error("perf_suite_measured_no_cases");

  const { slow, unrecorded, duplicates, missing } = compare({ baselineCases: baseline.cases, results });
  const measuredByKey = new Map(results.map((result) => [`${result.id}/${result.size}`, result]));
  const keys = [...new Set([...Object.keys(baseline.cases), ...measuredByKey.keys()])].sort((left, right) =>
    left.localeCompare(right, "en"),
  );
  for (const key of keys) {
    const recorded = baseline.cases[key];
    const measured = measuredByKey.get(key);
    const budget = recorded === undefined ? undefined : budgetMicros(recorded);
    const failed =
      measured === undefined || budget === undefined || measured.perOpMicros > budget || duplicates.includes(key);
    const cost =
      measured === undefined ? "not measured" : `${measured.opsPerSecond} ops/s ${measured.perOpMicros} µs/op`;
    const target = budget === undefined ? "no budget" : `budget ${budget.toFixed(2)} µs/op`;
    process.stdout.write(`${failed ? "✖" : "✓"} ${key}: ${cost} (${target})\n`);
  }

  const debt = `cases=${keys.length} recorded=${Object.keys(baseline.cases).length} revision=${baseline.revision}`;
  if (slow.length === 0 && unrecorded.length === 0 && missing.length === 0 && duplicates.length === 0) {
    const slowest = [...measuredByKey.entries()].sort((left, right) => right[1].perOpMicros - left[1].perOpMicros)[0];
    // `compared` first, because `0 findings` means nothing without the population the verdict rests on.
    process.stdout.write(
      `perf_budget_ok compared=${results.length} slowest=${slowest[0]} ${slowest[1].perOpMicros} µs/op debt: ${debt}\n`,
    );
    return paceFailed ? 1 : 0;
  }

  process.stdout.write(
    `perf_budget_failed compared=${results.length} slow=${slow.length} unrecorded=${unrecorded.length} ` +
      `missing=${missing.length} debt: ${debt}\n`,
  );
  for (const { key, result, recorded, budget } of slow) {
    const growth = ((result.perOpMicros / recorded.perOpMicros - 1) * 100).toFixed(1);
    process.stdout.write(
      `  ${key} measured ${result.opsPerSecond} ops/s ${result.perOpMicros} µs/op, budget ${budget.toFixed(2)} µs/op ` +
        `(recorded ${recorded.opsPerSecond} ops/s ${recorded.perOpMicros} µs/op, +${growth}%)\n`,
    );
  }
  for (const key of unrecorded) process.stdout.write(`  ${key} is measured but has no budget\n`);
  for (const key of missing) process.stdout.write(`  ${key} is recorded but was not measured\n`);
  for (const key of duplicates) process.stdout.write(`  ${key} was measured twice\n`);
  process.stdout.write(
    "fix the regression, or if the slower number is the new truth, re-record deliberately with: node tools/check-perf-budget.mjs --update\n",
  );
  return 1;
}

await runWhenEntry(import.meta.url, main);

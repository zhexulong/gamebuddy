import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { digestDirectory, saveCheckpoint, sha256File } from "./lib/live-checkpoint.mjs";

import {
  captureModLog,
  commitHeadroomVerdictAfterReleasingBuildServers,
  deriveLoopVerdict,
  derivePairedVerdict,
  effectivePairedRunOffset,
  freeSpaceVerdict,
  isPairedRunner,
  LOOP_MIN_FREE_BYTES,
  parseLoopArgs,
  parseLoopResult,
  preparePairedHostPlayerChannel,
  publishLoopEntryReport,
  readBridgeDiagnostics,
  readRunnerReport,
  readRuntimeAuthority,
  restoreCleanPairedFixtureSave,
} from "./run-stardew-multiplayer-live-loop.mjs";
import { readPairedOptions } from "./run-stardew-native-local-player-paired-companion-live-run.mjs";

const GAME = "D:\\Steam\\steamapps\\common\\Stardew Valley";
const BASE = [
  "--game-path",
  GAME,
  "--expected-farmhand-id",
  "1791707645062",
  "--save-name",
  "GameBuddyFixtureRebuild_451055244",
];

test("the required arguments are enforced, and every refusal is a stable code", () => {
  assert.throws(() => parseLoopArgs([]), /missing_multiplayer_loop_argument:game-path/u);
  assert.throws(() => parseLoopArgs(["--game-path", GAME]), /missing_multiplayer_loop_argument:save-name/u);
  const minimal = parseLoopArgs(["--game-path", GAME, "--save-name", "GameBuddyFixtureRebuild_451055244"]);
  assert.equal(minimal.expectedFarmhandId, undefined);
  assert.throws(() => parseLoopArgs([...BASE, "--unknown", "x"]), /invalid_multiplayer_loop_argument:--unknown/u);
  assert.throws(
    () => parseLoopArgs(["--game-path", GAME, "--expected-farmhand-id", "abc", "--save-name", "GameBuddyFixture_X"]),
    /invalid_multiplayer_loop_expected_farmhand_id/u,
  );
  assert.throws(
    () => parseLoopArgs(["--game-path", GAME, "--expected-farmhand-id", "1791707645062", "--save-name", "NotAFixture"]),
    /invalid_multiplayer_loop_save_name/u,
  );
});

test("a duration outside the bound is refused rather than clamped", () => {
  const smokeRunner = ["--runner", "run-stardew-native-local-player-multiplayer-live-loop-smoke.mjs"];
  assert.throws(
    () => parseLoopArgs([...BASE, ...smokeRunner, "--duration-seconds", "-1"]),
    /invalid_multiplayer_loop_duration_seconds/u,
  );
  assert.throws(
    () => parseLoopArgs([...BASE, ...smokeRunner, "--duration-seconds", "99999"]),
    /invalid_multiplayer_loop_duration_seconds/u,
  );
  assert.equal(parseLoopArgs([...BASE, ...smokeRunner, "--duration-seconds", "900"]).durationSeconds, 900);
});

test("defaults launch the authoritative paired companion runner, while smoke flags select the smoke runner", () => {
  const pairedDefault = parseLoopArgs(BASE);
  assert.equal(pairedDefault.scenario, "");
  assert.equal(pairedDefault.runner, "run-stardew-native-local-player-paired-companion-live-run.mjs");
  const tacitSlices = parseLoopArgs([...BASE, "--slices", "tacit_habit_action"]);
  assert.equal(tacitSlices.scenario, "");
  assert.equal(tacitSlices.runner, "run-stardew-native-local-player-paired-companion-live-run.mjs");
  // Paired runs control their horizon with `--days` (and hang cap `--timeout-seconds`), never `--duration-seconds`;
  // passing `--duration-seconds 720` with `--days` (or default 4 days) starved `s4_memory` (`run_budget_exhausted`).
  assert.throws(
    () => parseLoopArgs([...BASE, "--duration-seconds", "1200"]),
    /multiplayer_loop_paired_uses_days_not_duration_seconds/u,
  );
  assert.throws(
    () => parseLoopArgs([...BASE, "--days", "2", "--duration-seconds", "1200"]),
    /multiplayer_loop_paired_uses_days_not_duration_seconds/u,
  );
  assert.equal(parseLoopArgs([...BASE, "--days", "2"]).days, 2);
  assert.equal(
    parseLoopArgs([...BASE]).durationSeconds,
    0,
    "no flag means no budget: the runner says how many days with --days, never with a default clock",
  );
  const explicitSmoke = parseLoopArgs([
    ...BASE,
    "--runner",
    "run-stardew-native-local-player-multiplayer-live-loop-smoke.mjs",
  ]);
  assert.throws(
    () =>
      parseLoopArgs([
        ...BASE,
        "--runner",
        "run-stardew-native-local-player-multiplayer-live-loop-smoke.mjs",
        "--days",
        "2",
      ]),
    /multiplayer_loop_days_requires_paired_runner/u,
  );
  assert.equal(explicitSmoke.scenario, "");
  assert.equal(explicitSmoke.runner, "run-stardew-native-local-player-multiplayer-live-loop-smoke.mjs");
  assert.equal(
    parseLoopArgs([...BASE, "--runner", "tools/run-stardew-native-local-player-paired-companion-live-run.mjs"]).runner,
    "run-stardew-native-local-player-paired-companion-live-run.mjs",
  );
  // An absent plan is legal on the smoke runner: it means "observe only".
  assert.equal(explicitSmoke.plan, null);
  assert.equal(explicitSmoke.durationSeconds, 0);
});

test("a plan path that does not exist is refused, not silently ignored", () => {
  assert.throws(() => parseLoopArgs([...BASE, "--plan", "E:\\nope\\plan.json"]), /multiplayer_loop_plan_missing/u);
});

test("the loop's own JSON line is found even behind other output, and a foreign line is not", () => {
  const stdout = [
    "[stardew-fixture-roots] profileRoot=…",
    'SMAPI_LAUNCHED {"pid":1}',
    'LOOP_RESULT {"state":"passed","rubric":{"passed":false},"spoken":3}',
  ].join("\n");
  const parsed = parseLoopResult(stdout);
  assert.equal(parsed.state, "passed");
  assert.equal(parsed.spoken, 3);
  assert.deepEqual(parsed.rubric, { passed: false });
  // A driver record has `state` but no rubric: it must not be mistaken for the loop's.
  assert.equal(parseLoopResult('{"state":"action_passed","actionExitCode":0}'), null);
  assert.equal(parseLoopResult(""), null);
});

test("a gapped session cannot be reported as passed, in either report shape", () => {
  // The audit that found this derived the gate by hand: the agent path published the tail under the nested runReport key,
  // the gate read a top-level one, the value fell back to 0, and a 36 s gap produced `passed`. Both shapes must work, and
  // neither may be assumed gap-free.
  const base = { timedOut: false, exitCode: 0, driverState: "action_passed" };
  const topLevel = deriveLoopVerdict({ ...base, loopResult: { unobservedTailMs: 36_058 } });
  assert.equal(topLevel.state, "degraded");
  assert.equal(topLevel.reasonCode, "multiplayer_loop_observed_gap:36s");
  const nested = deriveLoopVerdict({ ...base, loopResult: { runReport: { unobservedTailMs: 36_058 } } });
  assert.equal(nested.state, "degraded");
  const clean = deriveLoopVerdict({ ...base, loopResult: { unobservedTailMs: 2_000 } });
  assert.equal(clean.state, "passed");
  assert.equal(clean.reasonCode, "multiplayer_loop_completed");
});

test("a plan-mode report that measured nothing is blocked, never passed", () => {
  const verdict = deriveLoopVerdict({
    timedOut: false,
    exitCode: 0,
    driverState: "action_passed",
    // `agentTurns` absent: this is a plan-mode report, so there is no agent liveness signal to accept in place of a
    // sampling measurement, and an unmeasured plan run must not read as gap-free.
    loopResult: { steps: 5 },
  });
  assert.equal(verdict.state, "blocked");
  assert.equal(verdict.reasonCode, "multiplayer_loop_observation_unmeasured");
  assert.equal(verdict.measuredTail, false);
  // A driver failure is still a failure, not a blocked-for-measurement.
  const failed = deriveLoopVerdict({ timedOut: false, exitCode: 1, driverState: "action_failed", loopResult: {} });
  assert.equal(failed.state, "failed");
  assert.match(failed.reasonCode, /^multiplayer_loop_failed:action_failed$/u);
  const timedOut = deriveLoopVerdict({ timedOut: true, exitCode: null, driverState: null, loopResult: null });
  assert.equal(timedOut.state, "blocked");
  assert.equal(timedOut.reasonCode, "multiplayer_loop_timeout");
});

test("agent mode proves liveness by its own signals, not by a latency tail", () => {
  // The audit called the tail a latency proxy: it is model generation plus the harness quiet window, so it must not
  // decide a healthy session's verdict. What decides it: the Agent spoke, and the pipe never dropped.
  const base = { timedOut: false, exitCode: 0, driverState: "action_passed" };
  const spoke = deriveLoopVerdict({ ...base, loopResult: { agentTurns: 4, connectionDropped: false } });
  assert.equal(spoke.state, "passed");
  assert.equal(spoke.reasonCode, "multiplayer_loop_agent_turn_completed");
  const silent = deriveLoopVerdict({ ...base, loopResult: { agentTurns: 0, connectionDropped: false } });
  assert.equal(silent.state, "blocked");
  assert.equal(silent.reasonCode, "multiplayer_loop_agent_spoke_nothing");
  const dropped = deriveLoopVerdict({ ...base, loopResult: { agentTurns: 4, connectionDropped: true } });
  assert.equal(dropped.state, "degraded");
  assert.equal(dropped.reasonCode, "multiplayer_loop_bridge_dropped");
  // A plan-mode report still uses its own sampling measurement, because there it IS a measurement.
  const planGap = deriveLoopVerdict({ ...base, loopResult: { unobservedTailMs: 36_058 } });
  assert.equal(planGap.state, "degraded");
});

/**
 * THE PAIRED RUN'S ROW IS IN THE DRIVER'S OWN TABLE, and that is where its WORLD is named.
 *
 * The entry passes `-Action paired_companion` for that runner, so the row it names must exist in
 * `tools/run-stardew-shared-world-action.ps1`'s `$ACTION_SETUP` and must carry the paired scenario; a name the table does
 * not have is refused by the driver (`shared_world_action_not_wired`) after both games have been materialized, which is
 * the most expensive place to learn about a typo.
 *
 * The row must NOT be `experimental`: `ActionPolicyEngine.ValidateActionPolicy` rejects an `ExperimentalActions` entry
 * that names a published or live-verified action, so a `$true` here would make the AI profile's policy invalid and the
 * companion would never act at all.
 */
test("the paired run names a driver-table row that exists, and that row opts nothing experimental in", () => {
  const script = readFileSync(new URL("./run-stardew-shared-world-action.ps1", import.meta.url), "utf8");
  const start = script.indexOf("$ACTION_SETUP = @{");
  assert.ok(start >= 0, "the driver declares its action table");
  const table = script.slice(start, script.indexOf("\n}", start));
  assert.doesNotMatch(
    table,
    /\bexperimental\s*=\s*\$(?:true|false)/iu,
    "driver action setup must derive experimental lifecycle from action-surface.v1.json instead of hardcoding booleans",
  );
  const rows = new Map(
    [...table.matchAll(/^\s*(\w+)\s*=\s*@\{\s*scenario\s*=\s*"([^"]*)"/gmu)].map((match) => [
      match[1],
      { scenario: match[2] },
    ]),
  );
  for (const [actionName, expectedScenario] of [
    ["paired_companion", "native_paired_companion_v1"],
    ["paired_companion_resume", "native_paired_companion_resume_v1"],
    ["paired_evening_leisure", "native_paired_evening_leisure_v1"],
    ["paired_harvest_replant_keg_ship", "native_paired_harvest_replant_keg_ship_v1"],
  ]) {
    const row = rows.get(actionName);
    assert.ok(row !== undefined, `the driver table has no ${actionName} row: ${JSON.stringify([...rows.keys()])}`);
    assert.equal(row.scenario, expectedScenario);
  }
  assert.match(script, /action-surface\.v1\.json/u, "driver resolves experimental actions from action-surface.v1.json");
});

/**
 * ONE READER, TWO SHAPES - and the paired shape's verdict is its own.
 *
 * The entry used to read `loop-report.json` and nothing else, so a paired launch (whose runner writes
 * `paired-report.json` with `slices`) was `blocked/observation_unmeasured` however the four slices went. The record is
 * read from its FILE first: a real session's Chinese text reached stdout as replacement characters, and `JSON.parse`
 * refused the line.
 */
test("the paired runner's report is read from its own file, and its four slices decide the verdict", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-loop-"));
  try {
    writeFileSync(
      join(dir, "paired-report.json"),
      JSON.stringify({
        state: "passed",
        reasonCode: "all_four_slices_passed",
        slices: [
          { slice: "s1_attention", state: "passed", reasonCode: "went_to_the_other_farmer" },
          { slice: "s2_claim", state: "passed", reasonCode: "one_took_it_one_refused_by_name:host" },
          { slice: "s3_night", state: "passed", reasonCode: "both_farmers_slept_in_the_same_night" },
          { slice: "s4_memory", state: "passed", reasonCode: "covenant_recalled" },
        ],
        rubric: { passed: true },
      }),
    );
    const read = readRunnerReport({ traceRoot: dir, stdout: "" });
    assert.equal(read.kind, "paired");
    assert.equal(read.source, "file");
    const verdict = derivePairedVerdict({
      timedOut: false,
      exitCode: 0,
      driverState: "action_passed",
      pairedReport: read.report,
    });
    assert.equal(verdict.state, "passed");
    assert.equal(verdict.reasonCode, "paired_slices_passed");

    // A report whose own state disagrees with its slices is not accepted: that is the "a verdict that ignores a third of
    // the session" defect this entry already had to fix once.
    const lying = {
      state: "passed",
      reasonCode: "all_four_slices_passed",
      slices: [
        {
          slice: "s1_attention",
          state: "not_measured",
          reasonCode: "paired_companion_placement_unconfirmed:33,16:180000",
        },
      ],
    };
    assert.equal(
      derivePairedVerdict({ timedOut: false, exitCode: 0, driverState: "action_passed", pairedReport: lying })
        .reasonCode,
      "paired_runner_report_ignores_a_slice:s1_attention:paired_companion_placement_unconfirmed:33,16:180000",
    );
    // A failed slice fails the run, and the code names WHICH slice and WHY.
    const failed = derivePairedVerdict({
      timedOut: false,
      exitCode: 0,
      driverState: "action_passed",
      pairedReport: {
        state: "failed",
        reasonCode: "actor_acted_away",
        slices: [{ slice: "s1_attention", state: "failed", reasonCode: "acted_away_from_the_other_farmer" }],
      },
    });
    assert.equal(failed.state, "failed");
    assert.equal(failed.reasonCode, "paired_slice_failed:s1_attention:acted_away_from_the_other_farmer");
    // A missing report and a timed-out driver are both blocked, and both say which one they are.
    assert.equal(
      derivePairedVerdict({ timedOut: false, exitCode: 0, driverState: "action_passed", pairedReport: null })
        .reasonCode,
      "paired_runner_report_missing",
    );
    assert.equal(
      derivePairedVerdict({ timedOut: true, exitCode: null, driverState: null, pairedReport: null }).reasonCode,
      "multiplayer_loop_timeout",
    );
    // The loop's own shape still reads, and still uses the loop's verdict. It is read from ITS OWN trace, because a run
    // writes exactly one of the two records and two in one directory is not a shape any launch produces.
    const loopDir = mkdtempSync(join(tmpdir(), "gb-loop-only-"));
    try {
      writeFileSync(
        join(loopDir, "loop-report.json"),
        JSON.stringify({ state: "passed", unobservedTailMs: 1_500, rubric: {} }),
      );
      const loop = readRunnerReport({ traceRoot: loopDir, stdout: "" });
      assert.equal(loop.kind, "loop");
      assert.equal(
        deriveLoopVerdict({ timedOut: false, exitCode: 0, driverState: "action_passed", loopResult: loop.report })
          .state,
        "passed",
      );
    } finally {
      rmSync(loopDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the paired runner is recognised by file name, and its world is refused from the command line", () => {
  assert.equal(isPairedRunner("run-stardew-native-local-player-paired-companion-live-run.mjs"), true);
  assert.equal(isPairedRunner("C:\\tools\\run-stardew-native-local-player-paired-companion-live-run.mjs"), true);
  assert.equal(isPairedRunner("run-stardew-native-local-player-multiplayer-live-loop-smoke.mjs"), false);
  // The driver's own table names this run's scenario, so a second spelling of it on the command line is refused rather
  // than silently overridden by the driver.
  assert.throws(
    () =>
      parseLoopArgs([
        ...BASE,
        "--runner",
        "run-stardew-native-local-player-paired-companion-live-run.mjs",
        "--scenario",
        "native_harvest_crop_v1",
      ]),
    /multiplayer_loop_paired_scenario_comes_from_the_driver_table/u,
  );
  const paired = parseLoopArgs([
    ...BASE,
    "--runner",
    "run-stardew-native-local-player-paired-companion-live-run.mjs",
    "--slices",
    "s1_attention,s2_claim,s3_night,s4_memory",
  ]);
  assert.equal(paired.scenario, "");
  assert.equal(paired.pairedAction, "paired_companion");
  assert.equal(paired.slices, "s1_attention,s2_claim,s3_night,s4_memory");
  const evening = parseLoopArgs([
    ...BASE,
    "--runner",
    "run-stardew-native-local-player-paired-companion-live-run.mjs",
    "--paired-action",
    "paired_evening_leisure",
  ]);
  assert.equal(evening.pairedAction, "paired_evening_leisure");
  assert.throws(
    () =>
      parseLoopArgs([
        ...BASE,
        "--runner",
        "run-stardew-native-local-player-paired-companion-live-run.mjs",
        "--paired-action",
        "paired_no_such_action",
      ]),
    /invalid_multiplayer_loop_paired_action/u,
  );
  assert.throws(
    () =>
      parseLoopArgs([
        ...BASE,
        "--runner",
        "run-stardew-native-local-player-multiplayer-live-loop-smoke.mjs",
        "--paired-action",
        "paired_evening_leisure",
      ]),
    /invalid_multiplayer_loop_paired_action_non_paired_runner/u,
  );
  // The loop's own runner still takes a scenario, because it has no driver-table row.
  assert.equal(parseLoopArgs([...BASE, "--scenario", "native_harvest_crop_v1"]).scenario, "native_harvest_crop_v1");
});

test("restoreCleanPairedFixtureSave replaces dirty saves from the template and renames mismatched save files", () => {
  const root = mkdtempSync(join(tmpdir(), "gb-paired-restore-"));
  try {
    const templateDir = join(root, "template");
    const savesRoot = join(root, "Saves");
    mkdirSync(templateDir, { recursive: true });
    mkdirSync(join(savesRoot, "GameBuddyFixturePaired_453048112"), { recursive: true });
    writeFileSync(join(templateDir, "GameBuddyFixtureNavigation_447088730"), "<SaveGame>clean</SaveGame>", "utf8");
    writeFileSync(join(templateDir, "SaveGameInfo"), "<Farmer>clean</Farmer>", "utf8");
    writeFileSync(
      join(savesRoot, "GameBuddyFixturePaired_453048112", "GameBuddyFixturePaired_453048112"),
      "<SaveGame>dirty</SaveGame>",
      "utf8",
    );
    writeFileSync(join(savesRoot, "GameBuddyFixturePaired_453048112", "stale_extra_file"), "dirty", "utf8");

    const restored = restoreCleanPairedFixtureSave({
      saveName: "GameBuddyFixturePaired_453048112",
      templateDir,
      savesRoot,
    });
    assert.equal(
      readFileSync(join(restored, "GameBuddyFixturePaired_453048112"), "utf8"),
      "<SaveGame>clean</SaveGame>",
    );
    assert.equal(readFileSync(join(restored, "SaveGameInfo"), "utf8"), "<Farmer>clean</Farmer>");
    assert.throws(() => readFileSync(join(restored, "stale_extra_file"), "utf8"));
    assert.throws(
      () => restoreCleanPairedFixtureSave({ saveName: "MyPersonalFarm_123", templateDir, savesRoot }),
      /invalid_paired_save_name/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readDriverResult prefers driver-result.json over corrupted stdout and falls back to stdout when absent", async () => {
  const { readDriverResult } = await import("./run-stardew-multiplayer-live-loop.mjs");
  const dir = mkdtempSync(join(tmpdir(), "gb-loop-driver-result-"));
  try {
    const resultFile = join(dir, "driver-result.json");
    writeFileSync(resultFile, JSON.stringify({ state: "action_failed", actionExitCode: 1 }), "utf8");
    const fromFile = readDriverResult({
      resultFile,
      stdout: '[driver-phase] action_smoke\n{"state":"action_failed","broken": ',
    });
    assert.deepEqual(fromFile, { state: "action_failed", actionExitCode: 1 });

    const fromStdout = readDriverResult({
      resultFile: join(dir, "missing.json"),
      stdout: '[driver-phase] action_smoke\n{"state":"action_passed","actionExitCode":0}\n',
    });
    assert.deepEqual(fromStdout, { state: "action_passed", actionExitCode: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a_finished_run_is_judged_by_its_report_and_not_by_the_driver_exit_code", () => {
  // Run 68 wrote a complete report and the loop still answered `multiplayer_loop_failed:action_failed`: the driver exits
  // non-zero whenever the runner's own verdict is `failed`, so checking the driver first blames the action for the verdict.
  const report = {
    state: "failed",
    reasonCode: "day_purpose_not_achieved:1:not_achieved:tiles_do_not_form_the_declared_patch",
    slices: [{ slice: "day1", state: "failed", reasonCode: "not_achieved" }],
  };
  const verdict = derivePairedVerdict({
    timedOut: false,
    exitCode: 2,
    driverState: "action_failed",
    pairedReport: report,
  });
  assert.equal(verdict.state, "failed");
  assert.match(verdict.reasonCode, /^paired_slice_failed:day1:/u);

  // With no report, the driver's exit code is the only thing left to read - that is the case it is for.
  const missing = derivePairedVerdict({
    timedOut: false,
    exitCode: 2,
    driverState: "action_failed",
    pairedReport: null,
  });
  assert.equal(missing.reasonCode, "multiplayer_loop_failed:action_failed");
});

test("a driver that breaks after the report still says so, without changing the verdict", async () => {
  const { derivePairedVerdict } = await import("./run-stardew-multiplayer-live-loop.mjs");
  const report = { state: "passed", reasonCode: null, slices: [{ slice: "day1", state: "passed" }] };

  // THE DEFECT THIS PINS: once a report exists, the driver's state and exit code stopped being read at all, so a driver that
  // exploded after writing the report - teardown, reclamation, its own exit path - left no trace anywhere in the artifact.
  const broken = derivePairedVerdict({
    timedOut: false,
    exitCode: 1,
    driverState: "action_failed",
    pairedReport: report,
  });
  assert.equal(broken.state, "passed", "the report still decides the run's verdict");
  assert.deepEqual(
    broken.driver,
    { state: "action_failed", exitCode: 1 },
    "and the driver's own failure is carried beside it",
  );

  const healthy = derivePairedVerdict({
    timedOut: false,
    exitCode: 0,
    driverState: "action_passed",
    pairedReport: report,
  });
  assert.deepEqual(healthy.driver, { state: "action_passed", exitCode: 0 });
  assert.equal(healthy.state, "passed");
});

test("the run carries the Mod's own log, and a missing one is named rather than skipped", () => {
  // MEASURED 2026-12-05: a review quoted `[GameBuddy-authority] open_status=RecoveryRequired` from a run, and no run
  // directory under %LOCALAPPDATA%\GameBuddy carried that string - 75 of them - because the line lives in SMAPI's own log
  // and that file rotates. The bundle names `mod-log.txt` and `mod-log-sources.json`; this is what puts them there.
  const root = mkdtempSync(join(tmpdir(), "loop-mod-log-"));
  try {
    const gamePath = join(root, "game");
    const traceRoot = join(root, "trace");
    mkdirSync(gamePath, { recursive: true });
    mkdirSync(traceRoot, { recursive: true });
    writeFileSync(
      join(gamePath, "SMAPI-latest.txt"),
      "[GameBuddy] boot\n[GameBuddy-authority] open_status=Recovered\n[GameBuddy-authority] open_status=Empty\n",
      "utf8",
    );

    const captured = captureModLog(gamePath, traceRoot);
    assert.equal(captured, join(gamePath, "SMAPI-latest.txt"));
    assert.match(readFileSync(join(traceRoot, "mod-log.txt"), "utf8"), /open_status=Recovered/u);
    const manifest = JSON.parse(readFileSync(join(traceRoot, "mod-log-sources.json"), "utf8"));
    assert.equal(manifest.captured, captured);
    assert.match(String(manifest.digest), /^sha256:[0-9a-f]{64}$/u);
    assert.equal(manifest.authority.smapiLog, 2, "the manifest counts the lines a reviewer is looking for");
    // AND IT COUNTS THE SOURCE THE MARKER ACTUALLY TRAVELS ON. `[GameBuddy-authority] open_status=…` is written by
    // `Console.Error` in `TrySettleRecoveryRequired`, so the driver's own UTF-16 console capture is where it lands; a
    // count that read only SMAPI's log printed a confident zero for a marker that never travels that way.
    const consoleRoot = join(root, "probe", "logs");
    mkdirSync(consoleRoot, { recursive: true });
    writeFileSync(
      join(consoleRoot, "host.stdout.log"),
      Buffer.from("GameBuddy thing\n[GameBuddy-authority] open_status=RecoveryRequired\n", "utf16le"),
    );
    captureModLog(gamePath, traceRoot);
    const withConsole = JSON.parse(readFileSync(join(traceRoot, "mod-log-sources.json"), "utf8"));
    assert.equal(withConsole.authority.modConsole, 1, "the UTF-16 console capture is scanned too");
    assert.equal(withConsole.authority.total, 3);
    assert.match(withConsole.authority.samples.join("\n"), /open_status=RecoveryRequired/u);
    assert.deepEqual(manifest.searched, [
      join(gamePath, "SMAPI-latest.txt"),
      join(process.env.APPDATA ?? "", "StardewValley", "ErrorLogs", "SMAPI-latest.txt"),
    ]);

    // The falsifier: no log anywhere is a NAMED absence, not an empty directory and not a crash. The second candidate
    // is the real machine's APPDATA, so the case pins it to an empty directory first - a test that depended on whether
    // THIS machine has a SMAPI log would pass or fail by coincidence.
    const bare = join(root, "bare");
    mkdirSync(bare, { recursive: true });
    const savedAppData = process.env.APPDATA;
    process.env.APPDATA = bare;
    let none;
    try {
      none = captureModLog(join(bare, "game"), traceRoot);
    } finally {
      if (savedAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = savedAppData;
    }
    assert.equal(none, null, "no candidate existed, so nothing was captured");
    const missing = JSON.parse(readFileSync(join(traceRoot, "mod-log-sources.json"), "utf8"));
    assert.equal(missing.captured, null);
    assert.equal(missing.searched.length, 2, "and what was searched is still on the record");
    assert.equal(missing.digest, undefined, "a digest of nothing would read as a file that existed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a_run_that_failed_for_its_day_names_the_day_and_not_the_slice_that_only_could_not_measure", () => {
  // `multiplayer-loop-cf5a22e4` ended `failed` because day 1 did not reach its purpose; S1 was merely `not_measured`
  // (`s1_placement_never_took`, the code that became `s1_placement_reported_but_she_moved`), and the driver printed
  // `paired_slice_failed:s1_attention:<s1 code>` - blaming the slice for a failure the day caused. The report knows its
  // own reason, so that leads; a slice that really did fail still leads with its own name (the case above).
  const verdict = derivePairedVerdict({
    timedOut: false,
    exitCode: 0,
    driverState: "action_passed",
    pairedReport: {
      state: "failed",
      reasonCode: "day_purpose_not_achieved:1:not_achieved:task_purpose_not_achieved",
      slices: [
        {
          slice: "s1_attention",
          state: "not_measured",
          reasonCode: "s1_placement_reported_but_she_moved:44,10:placed=45,9:attempts=9:first=91ms:within=3067ms",
        },
      ],
    },
  });
  assert.equal(verdict.state, "failed");
  assert.equal(
    verdict.reasonCode,
    "paired_slice_failed:day_purpose_not_achieved:1:not_achieved:task_purpose_not_achieved",
    "the day's own reason leads; the slice that could not measure is not the cause",
  );
});

test("a node that fell into RecoveryRequired mid-run is counted, and a quiet log is a real zero", () => {
  // `multiplayer-loop-cf5a22e4`: `plan_245` walked to the grocery and `plan_249` to the blacksmith, both receipts
  // `Succeeded`, and both nodes immediately answered `terminal_rejected_by_authority` - three minutes of a dead body behind
  // a day report that only said `25/60`. The old recovery check read the STARTUP line alone, so a mid-run fall was invisible.
  const fell = readRuntimeAuthority(
    "[GameBuddy-authority] node=plan_245 terminal_rejected_by_authority\n" +
      "[GameBuddy-authority] node=plan_249 terminal_rejected_by_authority",
  );
  assert.equal(fell.verdict, "failed");
  assert.equal(fell.terminalRejectedByAuthority, 2);
  assert.equal(fell.examined, 2);
  // A run whose authority never complained is a count of zero, not a missing reading.
  const quiet = readRuntimeAuthority("[GameBuddy-authority] open_status=Opened");
  assert.equal(quiet.verdict, "passed");
  assert.equal(quiet.terminalRejectedByAuthority, 0);
  // No log at all measured nothing, and must not read as a pass.
  assert.equal(readRuntimeAuthority("").verdict, "not_measured");
});

test("a refused frame names its kind and clause, and a disconnect with nothing named is the finding", () => {
  // `multiplayer-loop-dfa64643` closed on `invalid_snapshot:activeExecution` and no artifact said which frame kind or which
  // clause, because the diagnostic went to a listener set production never subscribes to. The client now writes one line.
  const written = readBridgeDiagnostics(
    "noise\n[GameBuddy-diagnostic] bridge_frame_refused:snapshot:invalid_snapshot:activeExecution\nmore noise\n",
  );
  assert.equal(written.verdict, "recorded");
  assert.equal(written.examined, 1);
  assert.deepEqual(written.codes, ["bridge_frame_refused:snapshot:invalid_snapshot:activeExecution"]);
  // A log with no such line measured nothing - it must not read as "the bridge refused nothing".
  assert.equal(readBridgeDiagnostics("").verdict, "not_measured");
  assert.equal(readBridgeDiagnostics("plain host chatter\n").verdict, "not_measured");
  // The same code twice is one fact, not two.
  assert.equal(
    readBridgeDiagnostics(
      "[GameBuddy-diagnostic] bridge_frame_refused:a:b\n[GameBuddy-diagnostic] bridge_frame_refused:a:b",
    ).codes.length,
    1,
  );
});

test("a volume with too little room refuses the round by name, before the game starts", () => {
  // MEASURED 2026-12-08: `E:` reached 0 bytes free mid-round and the runner died writing its own log; the round was lost and
  // `git commit` failed at the same moment. The staging trees have no drain, so the disk is the only bound - the failure has to
  // arrive before the game does, and it has to say how much room there was.
  assert.equal(
    freeSpaceVerdict(".", 8 * 1024 ** 3, () => Object.freeze({ state: "ok", freeBytes: 16 * 1024 ** 3 })),
    null,
    "a volume with room answers nothing, so the round proceeds",
  );
  // A path that does not exist yet ANSWERS THROUGH ITS ANCESTOR: the volume is the question, and a run asks before it creates its
  // own directory. Only a volume nobody can read at all is `unmeasured`, and that is a different answer from "there is room".
  assert.equal(freeSpaceVerdict(join(tmpdir(), "gamebuddy-no-such-dir-6f1c2b", "nested"), 0), null);
  assert.equal(freeSpaceVerdict("Z:\\no-such-volume-6f1c2b"), "multiplayer_loop_disk_unmeasured");
  assert.ok(LOOP_MIN_FREE_BYTES >= 2 * 1024 ** 3, "the floor has to cover at least one staging tree");
});

test("the free-space floor is reported in gigabytes to one decimal", async () => {
  const { statfsSync } = await import("node:fs");
  const stats = statfsSync(".");
  const freeBytes = Number(stats.bavail) * Number(stats.bsize);
  const verdict = freeSpaceVerdict(".", freeBytes + 1);
  assert.equal(verdict, `multiplayer_loop_disk_below_threshold:${(freeBytes / 1024 ** 3).toFixed(1)}`);
});

test("preparePairedHostPlayerChannel seeds an empty valid script document before game launch so A-host never dies script_absent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-paired-channel-"));
  const hostPlayerScript = join(dir, "host-player-script.json");
  const hostPlayerScriptRecords = join(dir, "host-player-script-records.jsonl");
  try {
    writeFileSync(hostPlayerScript, '{"stale":true}', "utf8");
    writeFileSync(hostPlayerScriptRecords, '{"stale":true}\n', "utf8");
    await preparePairedHostPlayerChannel({ hostPlayerScript, hostPlayerScriptRecords });
    const parsed = JSON.parse(readFileSync(hostPlayerScript, "utf8"));
    assert.deepEqual(parsed, {
      schema: "gamebuddy-host-player-script/v2",
      sealed: false,
      steps: [],
    });
    assert.equal(readFileSync(hostPlayerScriptRecords, "utf8"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A GUARD THAT CAN FREE WHAT IT MEASURES FREES IT ONCE, THEN REFUSES HONESTLY.
 *
 * <p>
 * MEASURED three times in one evening: `prelive` leaves `VBCSCompiler` holding one to two gigabytes of commit, and the next
 * round refused with `multiplayer_loop_commit_below_threshold` until the compiler server was shut down by hand. The order of
 * the three answers is what this case holds: room already, so no release happens at all; short and then room, so exactly one
 * release; short twice, so the refusal still happens and still names the number.
 * </p>
 *
 * red-proof: on the pre-fix bytes the second and third arrangements both refused without ever calling the release.
 */
test("the commit guard releases the build cache once before refusing", () => {
  const releases = [];
  const release = () => releases.push("shutdown");
  const reading = (freeGiB) => Object.freeze({ state: "measured", freeBytes: freeGiB * 1024 ** 3 });
  const sequence = (values) => {
    let index = 0;
    return () => reading(values[Math.min(index++, values.length - 1)]);
  };

  assert.equal(
    commitHeadroomVerdictAfterReleasingBuildServers({ read: sequence([10]), release }),
    null,
    "a machine with room is not asked to release anything",
  );
  assert.deepEqual(releases, [], "and the release is never called");

  assert.equal(
    commitHeadroomVerdictAfterReleasingBuildServers({ read: sequence([3, 11]), release }),
    null,
    "a machine that gains room after the release proceeds",
  );
  assert.deepEqual(releases, ["shutdown"], "the release is called exactly once");

  releases.length = 0;
  assert.equal(
    commitHeadroomVerdictAfterReleasingBuildServers({ read: sequence([3, 4]), release }),
    "multiplayer_loop_commit_below_threshold:4.0",
    "a machine that is still short is still refused, by its own number",
  );
  assert.deepEqual(releases, ["shutdown"], "and the release is not retried in a loop");
});

test("readPairedOptions accepts --paired-action and --start-day for scenario/resume selection", () => {
  assert.equal(
    readPairedOptions(["node", "runner.mjs", "--paired-action", "paired_evening_leisure"]).pairedAction,
    "paired_evening_leisure",
  );
  const resumed = readPairedOptions([
    "node",
    "runner.mjs",
    "--paired-action",
    "paired_companion_resume",
    "--days",
    "7",
    "--start-day",
    "4",
  ]);
  assert.equal(resumed.pairedAction, "paired_companion_resume");
  assert.equal(resumed.days, 7);
  assert.equal(resumed.startDay, 4);
  assert.throws(
    () => readPairedOptions(["node", "runner.mjs", "--days", "4", "--start-day", "5"]),
    /invalid_paired_start_day/u,
  );
  const loopParsed = parseLoopArgs([
    "--game-path",
    "D:/Steam/steamapps/common/Stardew Valley",
    "--save-name",
    "GameBuddyFixturePaired_447088730",
    "--expected-farmhand-id",
    "3563547065714928753",
    "--paired-action",
    "paired_companion_resume",
    "--days",
    "7",
    "--start-day",
    "4",
  ]);
  assert.equal(loopParsed.pairedAction, "paired_companion_resume");
  assert.equal(loopParsed.startDay, 4);
  const resumedPassed = derivePairedVerdict({
    pairedReport: { state: "passed", startDay: 4, daysRun: 4, slices: [], reasonCode: "all_four_slices_passed" },
    driverState: "action_passed",
    exitCode: 0,
  });
  assert.equal(resumedPassed.state, "passed");
  assert.equal(resumedPassed.reasonCode, "paired_resumed_days_passed");
  const resumedFailed = derivePairedVerdict({
    pairedReport: {
      state: "failed",
      startDay: 4,
      daysRun: 4,
      slices: [],
      reasonCode: "day_purpose_not_achieved:4:not_achieved:task_purpose_not_achieved",
    },
    driverState: "action_failed",
    exitCode: 2,
  });
  assert.equal(resumedFailed.state, "failed");
  assert.match(resumedFailed.reasonCode, /day_purpose_not_achieved:4/u);
});

test("a completed loop report carries harvested friction from its timeline and session records", () => {
  const runRoot = mkdtempSync(join(tmpdir(), "gb-loop-friction-"));
  const emptyRunRoot = mkdtempSync(join(tmpdir(), "gb-loop-friction-empty-"));
  try {
    const traceRoot = join(runRoot, "trace");
    const sessionRoot = join(runRoot, "runtime-root", "sessions");
    mkdirSync(traceRoot, { recursive: true });
    mkdirSync(sessionRoot, { recursive: true });
    const receipt = (atMs, actionId, reasonCode, detail) =>
      JSON.stringify({
        type: "execution_receipt",
        atMs,
        payload: { actionId, reasonCode, evidence: { detail } },
      });
    writeFileSync(
      join(traceRoot, "timeline.jsonl"),
      [
        receipt(1_000, "exit_mine", "mine_ladder_descends", "exit ladder read as descending"),
        receipt(2_000, "exit_mine", "mine_ladder_descends", "exit ladder read as descending again"),
        receipt(3_000, "break_rock", "rock_source_damaged", "durability_before=3"),
        receipt(
          4_000,
          "move_to_tile",
          "no_reachable_approach:blocked",
          "clear_step=12; blocker_target=unpublished:44,10",
        ),
        receipt(5_000, "water_crop", "action_succeeded_before_its_postcondition", "tile not watered"),
      ].join("\n"),
    );
    writeFileSync(
      join(sessionRoot, "session-a.jsonl"),
      ["身体: 忙 · 持有: event", "身体: 忙 · 持有: event", "过场: 内容未发布"].join("\n"),
      "utf8",
    );

    const report = { schemaVersion: 1, state: "passed" };
    const published = publishLoopEntryReport(report, { runRoot, traceRoot });
    assert.equal(published, report, "the published report is the returned report");
    const written = JSON.parse(readFileSync(join(runRoot, "loop-entry-report.json"), "utf8"));
    assert.deepEqual(JSON.parse(readFileSync(join(traceRoot, "entry-report.json"), "utf8")), written);
    assert.equal(written.friction.run, basename(runRoot));
    assert.equal(written.friction.examined, 5);
    const findings = written.friction.findings;
    const ladder = findings.find((finding) => finding.category === "mine_ladder_direction");
    assert.equal(ladder.actionId, "exit_mine");
    assert.equal(ladder.reasonCode, "mine_ladder_descends");
    assert.equal(ladder.count, 2);
    const rock = findings.find((finding) => finding.category === "multi_durability_rock");
    assert.equal(rock.durabilityBefore, "3");
    const blocker = findings.find((finding) => finding.category === "unpublished_blocker");
    assert.match(blocker.example, /blocker_target=unpublished/u);
    assert.equal(findings.find((finding) => finding.category === "unfinished_step").actionId, "water_crop");
    const event = findings.find((finding) => finding.category === "event_body_hold");
    assert.equal(event.count, 2);
    assert.equal(event.holds, 2);
    assert.equal(event.unpublished, 1);
    assert.deepEqual(event.sessions, [{ file: "session-a.jsonl", holds: 2, unpublished: 1 }]);

    const emptyTraceRoot = join(emptyRunRoot, "trace");
    mkdirSync(emptyTraceRoot, { recursive: true });
    const emptyReport = { schemaVersion: 1, state: "blocked" };
    publishLoopEntryReport(emptyReport, { runRoot: emptyRunRoot, traceRoot: emptyTraceRoot });
    const emptyWritten = JSON.parse(readFileSync(join(emptyRunRoot, "loop-entry-report.json"), "utf8"));
    assert.deepEqual(emptyWritten.friction, {
      run: basename(emptyRunRoot),
      examined: 0,
      payloadFormats: { worldFactPayload: 0, payload: 0, unknown: 0 },
      candidates: [],
      candidateCount: 0,
      missingContextPatterns: {},
      unreadableLines: 0,
      errors: ["timeline_absent"],
      findings: [],
    });
  } finally {
    rmSync(runRoot, { recursive: true, force: true });
    rmSync(emptyRunRoot, { recursive: true, force: true });
  }
});

function createForkCheckpointFixture(
  root,
  {
    name = "day1-end",
    saveName = "GameBuddyFixtureOldSlot_1001",
    expectedFarmhandId = "123456789012",
    withSave = true,
  } = {},
) {
  const store = join(root, "checkpoint-store");
  const runDir = join(root, "source-run");
  const runtimeRoot = join(runDir, "runtime-root");
  const contextDir = join(runtimeRoot, "contexts", "continuity_fork_case");
  const dbPath = join(contextDir, "data", "cortexkit", "magic-context", "context.db");
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("CREATE TABLE memories (id INTEGER PRIMARY KEY, content TEXT)");
    db.prepare("INSERT INTO memories(content) VALUES (?)").run("fork memory one");
    db.prepare("INSERT INTO memories(content) VALUES (?)").run("fork memory two");
  } finally {
    db.close();
  }
  writeFileSync(join(contextDir, "shared-premises-by-save.json"), '{"schema":1,"premises":["porch"]}\n', "utf8");
  mkdirSync(join(runtimeRoot, "settings"), { recursive: true });
  writeFileSync(join(runtimeRoot, "settings", "player-preference.json"), '{"schema":1,"locale":"zh-CN"}\n', "utf8");
  const principal = Object.freeze({
    continuityId: "paired-run-fork-1",
    companionId: "gamebuddy-farmhand",
    playerId: expectedFarmhandId,
  });
  writeFileSync(
    join(runtimeRoot, "manifest.json"),
    `${JSON.stringify(
      {
        schemaVersion: 2,
        topology: "independent_chat_and_game_surfaces",
        runtimeRoot,
        principal,
        bootstrapOperationId: "multiplayer-loop-fork-1",
        authorityGeneration: 1,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const sourceSaveDir = join(root, "source-save");
  if (withSave) {
    mkdirSync(sourceSaveDir, { recursive: true });
    writeFileSync(join(sourceSaveDir, saveName), `<SaveGame>${saveName}</SaveGame>`, "utf8");
    writeFileSync(join(sourceSaveDir, "SaveGameInfo"), `<Farmer>${saveName}</Farmer>`, "utf8");
  }
  const saved = saveCheckpoint({
    name,
    fromRun: runDir,
    saveDir: withSave ? sourceSaveDir : null,
    store,
    saveName,
    expectedFarmhandId,
    totalDays: 2,
  });
  return { store, runDir, runtimeRoot, saved, dbPath, sourceSaveDir, saveName, expectedFarmhandId, principal };
}

test("parseLoopArgs accepts --from-checkpoint and --checkpoint-store and rejects invalid checkpoint names", () => {
  const parsed = parseLoopArgs([
    ...BASE,
    "--from-checkpoint",
    "day1-end_2",
    "--checkpoint-store",
    "C:\\Users\\operator\\checkpoints",
  ]);
  assert.equal(parsed.fromCheckpoint, "day1-end_2");
  assert.equal(parsed.checkpointStore, "C:\\Users\\operator\\checkpoints");
  assert.equal(parseLoopArgs(BASE).fromCheckpoint, null);
  assert.equal(parseLoopArgs(BASE).checkpointStore, null);
  for (const invalid of ["Uppercase", "has space", "../escape", "a/b", "-leading", "x".repeat(65)]) {
    assert.throws(
      () => parseLoopArgs([...BASE, "--from-checkpoint", invalid]),
      /invalid_multiplayer_loop_checkpoint_name/u,
      `expected refusal for ${JSON.stringify(invalid)}`,
    );
  }
});

test("a checkpoint fork keeps --days and --start-day as an inclusive day-number range", () => {
  const oneDay = parseLoopArgs([...BASE, "--from-checkpoint", "day1-end", "--start-day", "2", "--days", "2"]);
  assert.equal(oneDay.startDay, 2);
  assert.equal(oneDay.days, 2);
  assert.equal(oneDay.fromCheckpoint, "day1-end");
  assert.equal(oneDay.days - oneDay.startDay + 1, 1, "--days is the inclusive final day number, not a count");
  const twoDays = parseLoopArgs([...BASE, "--from-checkpoint", "day1-end", "--start-day", "2", "--days", "3"]);
  assert.equal(twoDays.days - twoDays.startDay + 1, 2);
  assert.throws(
    () => parseLoopArgs([...BASE, "--from-checkpoint", "day1-end", "--start-day", "3", "--days", "2"]),
    /invalid_multiplayer_loop_start_day:3/u,
  );
  assert.throws(
    () =>
      parseLoopArgs([
        ...BASE,
        "--runner",
        "run-stardew-native-local-player-paired-companion-live-run.mjs",
        "--paired-action",
        "paired_evening_leisure",
        "--from-checkpoint",
        "day1-end",
      ]),
    /multiplayer_loop_checkpoint_requires_preserve_world/u,
  );
  const resumed = parseLoopArgs([
    ...BASE,
    "--runner",
    "run-stardew-native-local-player-paired-companion-live-run.mjs",
    "--paired-action",
    "paired_companion_resume",
    "--from-checkpoint",
    "day1-end",
  ]);
  assert.equal(resumed.pairedAction, "paired_companion_resume");
});

test("prepareCheckpointFork restores a checkpoint, preserves identity, forks the save, and never mutates the store", async () => {
  const { prepareCheckpointFork } = await import("./run-stardew-multiplayer-live-loop.mjs");
  assert.equal(typeof prepareCheckpointFork, "function", "prepareCheckpointFork must be exported");
  const root = mkdtempSync(join(tmpdir(), "gb-loop-fork-"));
  try {
    const fixture = createForkCheckpointFixture(root);
    const forkRunRoot = join(root, "fork-run");
    const savesRoot = join(root, "Saves");
    const checkpointDir = join(fixture.store, "day1-end");
    const storeBefore = digestDirectory(fixture.store);
    const sourceRunBefore = digestDirectory(fixture.runDir);
    const saveName = "GameBuddyFixtureForkedSlot_2002";

    const fork = prepareCheckpointFork({
      checkpointName: "day1-end",
      checkpointStore: fixture.store,
      runRoot: forkRunRoot,
      saveName,
      savesRoot,
    });

    assert.equal(join(fork.toDir), resolve(forkRunRoot));
    assert.equal(fork.expectedFarmhandId, fixture.expectedFarmhandId);
    assert.equal(fork.metadata.checkpointName, "day1-end");
    assert.equal(fork.metadata.sourceRunDir, resolve(fixture.runDir));
    assert.equal(fork.metadata.sourceSaveName, fixture.saveName);
    assert.equal(fork.metadata.continuityId, fixture.principal.continuityId);
    assert.equal(fork.metadata.totalDays, 2);
    assert.equal(fork.metadata.expectedFarmhandId, fixture.expectedFarmhandId);
    assert.equal(fork.metadata.dbSha256, fixture.saved.manifest.db.sha256);
    assert.equal(fork.metadata.saveDigestSha256, fixture.saved.manifest.saveDir.digestSha256);
    assert.ok(Array.isArray(fork.metadata.warnings) && fork.metadata.warnings.length >= 1);

    const restoredDbPath = join(fork.toDir, ...fixture.saved.manifest.db.relPath.split("/"));
    assert.equal(sha256File(restoredDbPath), fixture.saved.manifest.db.sha256, "DB hash survives restore");

    const manifestPath = join(fork.runtimeRoot, "manifest.json");
    assert.equal(existsSync(manifestPath), true, "restored runtime root carries a deployment manifest");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(Object.keys(manifest).sort(), [
      "authorityGeneration",
      "bootstrapOperationId",
      "principal",
      "runtimeRoot",
      "schemaVersion",
      "topology",
    ]);
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.topology, "independent_chat_and_game_surfaces");
    assert.equal(resolve(manifest.runtimeRoot), resolve(join(forkRunRoot, "runtime-root")));
    assert.deepEqual(manifest.principal, fixture.principal);
    assert.equal(manifest.bootstrapOperationId, "multiplayer-loop-fork-1");
    assert.equal(manifest.authorityGeneration, 1);

    const forkedSaveDir = join(savesRoot, saveName);
    assert.equal(fork.forkedSaveDir, forkedSaveDir);
    assert.equal(readFileSync(join(forkedSaveDir, saveName), "utf8"), `<SaveGame>${fixture.saveName}</SaveGame>`);
    assert.equal(readFileSync(join(forkedSaveDir, "SaveGameInfo"), "utf8"), `<Farmer>${fixture.saveName}</Farmer>`);
    assert.equal(existsSync(join(forkedSaveDir, fixture.saveName)), false, "old save file name is renamed");
    assert.equal(
      readFileSync(join(forkRunRoot, "save", fixture.saveName), "utf8"),
      `<SaveGame>${fixture.saveName}</SaveGame>`,
    );
    assert.equal(
      readFileSync(join(checkpointDir, "save", fixture.saveName), "utf8"),
      `<SaveGame>${fixture.saveName}</SaveGame>`,
      "checkpoint store save is untouched",
    );

    assert.deepEqual(digestDirectory(fixture.store), storeBefore, "checkpoint store is never mutated");
    assert.deepEqual(digestDirectory(fixture.runDir), sourceRunBefore, "source run dir is never mutated");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prepareCheckpointFork synthesizes a valid runtime manifest from checkpoint identity when no source manifest remains", async () => {
  const { prepareCheckpointFork } = await import("./run-stardew-multiplayer-live-loop.mjs");
  assert.equal(typeof prepareCheckpointFork, "function");
  const root = mkdtempSync(join(tmpdir(), "gb-loop-fork-synth-"));
  try {
    const fixture = createForkCheckpointFixture(root);
    rmSync(fixture.runDir, { recursive: true, force: true });
    const fork = prepareCheckpointFork({
      checkpointName: "day1-end",
      checkpointStore: fixture.store,
      runRoot: join(root, "synth-run"),
      saveName: "GameBuddyFixtureSynthSlot_6006",
      savesRoot: join(root, "Saves"),
    });
    const manifest = JSON.parse(readFileSync(join(fork.runtimeRoot, "manifest.json"), "utf8"));
    assert.deepEqual(Object.keys(manifest).sort(), [
      "authorityGeneration",
      "bootstrapOperationId",
      "principal",
      "runtimeRoot",
      "schemaVersion",
      "topology",
    ]);
    assert.equal(manifest.principal.continuityId, fixture.principal.continuityId);
    assert.equal(manifest.principal.playerId, fixture.expectedFarmhandId);
    assert.equal(manifest.principal.companionId, "gamebuddy-farmhand");
    assert.equal(resolve(manifest.runtimeRoot), resolve(join(root, "synth-run", "runtime-root")));
    assert.ok(fork.warnings.some((warning) => warning.includes("runtime_manifest_synthesized_from_checkpoint")));
    assert.equal(fork.metadata.continuityId, fixture.principal.continuityId);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prepareCheckpointFork lets an explicit expectedFarmhandId override the checkpoint value", async () => {
  const { prepareCheckpointFork } = await import("./run-stardew-multiplayer-live-loop.mjs");
  assert.equal(typeof prepareCheckpointFork, "function");
  const root = mkdtempSync(join(tmpdir(), "gb-loop-fork-override-"));
  try {
    const fixture = createForkCheckpointFixture(root);
    const fork = prepareCheckpointFork({
      checkpointName: "day1-end",
      checkpointStore: fixture.store,
      runRoot: join(root, "fork-run"),
      saveName: "GameBuddyFixtureOverrideSlot_3003",
      expectedFarmhandId: "987654321012",
      savesRoot: join(root, "Saves"),
    });
    assert.equal(fork.expectedFarmhandId, "987654321012");
    assert.equal(fork.metadata.expectedFarmhandId, "987654321012");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prepareCheckpointFork refuses a missing checkpoint, missing save dir, and invalid names", async () => {
  const { prepareCheckpointFork } = await import("./run-stardew-multiplayer-live-loop.mjs");
  assert.equal(typeof prepareCheckpointFork, "function");
  const root = mkdtempSync(join(tmpdir(), "gb-loop-fork-refusal-"));
  try {
    assert.throws(
      () =>
        prepareCheckpointFork({
          checkpointName: "Bad Name",
          checkpointStore: join(root, "store"),
          runRoot: join(root, "bad-name-run"),
          saveName: "GameBuddyFixtureBadName_1",
          savesRoot: join(root, "Saves"),
        }),
      /invalid_multiplayer_loop_checkpoint_name/u,
    );
    const fixture = createForkCheckpointFixture(root);
    assert.throws(
      () =>
        prepareCheckpointFork({
          checkpointName: "missing-checkpoint",
          checkpointStore: fixture.store,
          runRoot: join(root, "missing-run"),
          saveName: "GameBuddyFixtureMissing_1",
          savesRoot: join(root, "Saves"),
        }),
      (error) => error?.code === "checkpoint_not_found",
    );

    const noSaveRoot = join(root, "no-save-fixture");
    mkdirSync(noSaveRoot, { recursive: true });
    const noSave = createForkCheckpointFixture(noSaveRoot, { name: "no-save", withSave: false });
    assert.equal(noSave.saved.manifest.saveDir, null);
    assert.throws(
      () =>
        prepareCheckpointFork({
          checkpointName: "no-save",
          checkpointStore: noSave.store,
          runRoot: join(root, "no-save-run"),
          saveName: "GameBuddyFixtureNoSave_1",
          savesRoot: join(root, "Saves"),
        }),
      (error) =>
        error?.code === "multiplayer_loop_checkpoint_save_missing" &&
        /multiplayer_loop_checkpoint_save_missing/u.test(String(error.message)),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prepareCheckpointFork refuses a checkpoint/runtime continuity mismatch and preserves an existing restored manifest", async () => {
  const { prepareCheckpointFork } = await import("./run-stardew-multiplayer-live-loop.mjs");
  assert.equal(typeof prepareCheckpointFork, "function");
  const root = mkdtempSync(join(tmpdir(), "gb-loop-fork-manifest-"));
  try {
    const fixture = createForkCheckpointFixture(root);
    const checkpointDir = join(fixture.store, "day1-end");
    const restoredManifestDir = join(checkpointDir, "runtime-root");
    const storedManifest = {
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot: fixture.runtimeRoot,
      principal: fixture.principal,
      bootstrapOperationId: "multiplayer-loop-fork-1",
      authorityGeneration: 1,
    };
    writeFileSync(join(restoredManifestDir, "manifest.json"), `${JSON.stringify(storedManifest, null, 2)}\n`, "utf8");
    const checkpointManifestBefore = readFileSync(join(restoredManifestDir, "manifest.json"), "utf8");
    const forkRunRoot = join(root, "fork-run");
    const fork = prepareCheckpointFork({
      checkpointName: "day1-end",
      checkpointStore: fixture.store,
      runRoot: forkRunRoot,
      saveName: "GameBuddyFixtureManifestSlot_4004",
      savesRoot: join(root, "Saves"),
    });
    const restored = JSON.parse(readFileSync(join(fork.runtimeRoot, "manifest.json"), "utf8"));
    assert.equal(resolve(restored.runtimeRoot), resolve(join(forkRunRoot, "runtime-root")));
    assert.deepEqual(restored.principal, fixture.principal);
    assert.equal(
      readFileSync(join(restoredManifestDir, "manifest.json"), "utf8"),
      checkpointManifestBefore,
      "the checkpoint copy of manifest.json is not rewritten",
    );

    const mismatchDir = join(root, "mismatch-store");
    const mismatchFixture = createForkCheckpointFixture(mismatchDir, { name: "mismatch" });
    const mismatchCheckpointDir = join(mismatchFixture.store, "mismatch");
    writeFileSync(
      join(mismatchCheckpointDir, "runtime-root", "manifest.json"),
      `${JSON.stringify({ ...storedManifest, principal: { ...storedManifest.principal, continuityId: "other-continuity" } }, null, 2)}\n`,
      "utf8",
    );
    assert.throws(
      () =>
        prepareCheckpointFork({
          checkpointName: "mismatch",
          checkpointStore: mismatchFixture.store,
          runRoot: join(root, "mismatch-run"),
          saveName: "GameBuddyFixtureMismatch_5",
          savesRoot: join(root, "Saves"),
        }),
      (error) => error?.code === "multiplayer_loop_checkpoint_continuity_mismatch",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prepareCheckpointFork refuses hashed contexts/ split-brain when manifest is missing or principal disagrees", async () => {
  const { prepareCheckpointFork } = await import("./run-stardew-multiplayer-live-loop.mjs");
  const { createHash } = await import("node:crypto");
  const sha = (principal) =>
    createHash("sha256")
      .update([principal.playerId, principal.companionId, principal.continuityId].join("\u001f"))
      .digest("hex");

  const root = mkdtempSync(join(tmpdir(), "gb-loop-fork-splitbrain-"));
  try {
    const store = join(root, "checkpoint-store");
    const runDir = join(root, "source-run");
    const runtimeRoot = join(runDir, "runtime-root");
    const realPrincipal = Object.freeze({
      continuityId: "paired-run-1797519121971",
      companionId: "gamebuddy-farmhand",
      playerId: "3563547065714928753",
    });
    const expectedKey = sha(realPrincipal);
    const dbPath = join(runtimeRoot, "contexts", expectedKey, "data", "cortexkit", "magic-context", "context.db");
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE memories (id INTEGER PRIMARY KEY, content TEXT)");
    db.close();
    const saveName = "GameBuddyFixtureRealSlot_1001";
    const sourceSaveDir = join(root, "source-save");
    mkdirSync(sourceSaveDir, { recursive: true });
    writeFileSync(join(sourceSaveDir, saveName), `<SaveGame>${saveName}</SaveGame>`, "utf8");
    writeFileSync(join(sourceSaveDir, "SaveGameInfo"), `<Farmer>${saveName}</Farmer>`, "utf8");

    saveCheckpoint({
      name: "hashed-no-manifest",
      fromRun: runDir,
      saveDir: sourceSaveDir,
      store,
      saveName,
      expectedFarmhandId: "23340921684973204",
      totalDays: 8,
    });
    // Simulate checkpoint 804b-longctx-10011: no source manifest remains anywhere.
    rmSync(runDir, { recursive: true, force: true });
    assert.throws(
      () =>
        prepareCheckpointFork({
          checkpointName: "hashed-no-manifest",
          checkpointStore: store,
          runRoot: join(root, "fork-missing"),
          saveName: "GameBuddyFixtureForkMissing_1",
          savesRoot: join(root, "Saves"),
        }),
      (error) => error?.code === "multiplayer_loop_checkpoint_runtime_manifest_missing",
    );

    // Wrong playerId in manifest must fail closed instead of opening a second empty context.db.
    const ckptManifestPath = join(store, "hashed-no-manifest", "runtime-root", "manifest.json");
    writeFileSync(
      ckptManifestPath,
      `${JSON.stringify(
        {
          schemaVersion: 2,
          topology: "independent_chat_and_game_surfaces",
          runtimeRoot,
          principal: { ...realPrincipal, playerId: "23340921684973204" },
          bootstrapOperationId: "multiplayer-loop-fork-bad",
          authorityGeneration: 1,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    assert.throws(
      () =>
        prepareCheckpointFork({
          checkpointName: "hashed-no-manifest",
          checkpointStore: store,
          runRoot: join(root, "fork-bad-pid"),
          saveName: "GameBuddyFixtureForkBadPid_1",
          savesRoot: join(root, "Saves"),
        }),
      (error) => error?.code === "multiplayer_loop_checkpoint_identity_key_mismatch",
    );

    // Matching real principal succeeds and preserves the exact context key.
    writeFileSync(
      ckptManifestPath,
      `${JSON.stringify(
        {
          schemaVersion: 2,
          topology: "independent_chat_and_game_surfaces",
          runtimeRoot,
          principal: realPrincipal,
          bootstrapOperationId: "multiplayer-loop-fork-good",
          authorityGeneration: 1,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const fork = prepareCheckpointFork({
      checkpointName: "hashed-no-manifest",
      checkpointStore: store,
      runRoot: join(root, "fork-good"),
      saveName: "GameBuddyFixtureForkGood_1",
      savesRoot: join(root, "Saves"),
    });
    assert.equal(fork.expectedFarmhandId, "23340921684973204");
    const restoredManifest = JSON.parse(readFileSync(join(fork.runtimeRoot, "manifest.json"), "utf8"));
    assert.deepEqual(restoredManifest.principal, realPrincipal);
    assert.equal(sha(restoredManifest.principal), expectedKey);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("paired loop wires --run-offset and skips Day-1 clearing on mature farm checkpoints", () => {
  assert.equal(parseLoopArgs(BASE).runOffset, null);
  assert.equal(parseLoopArgs([...BASE, "--run-offset", "2"]).runOffset, 2);
  assert.throws(() => parseLoopArgs([...BASE, "--run-offset", "-1"]), /invalid_multiplayer_loop_run_offset:-1/u);
  assert.equal(effectivePairedRunOffset({ requestRunOffset: null, checkpointTotalDays: 8 }), 1);
  assert.equal(effectivePairedRunOffset({ requestRunOffset: 0, checkpointTotalDays: 8 }), 0);
  assert.equal(effectivePairedRunOffset({ requestRunOffset: null, checkpointTotalDays: 1 }), null);
  assert.equal(effectivePairedRunOffset({ requestRunOffset: 2, checkpointTotalDays: 8 }), 2);

  const prev = process.env.GAMEBUDDY_PAIRED_RUN_OFFSET;
  try {
    process.env.GAMEBUDDY_PAIRED_RUN_OFFSET = "1";
    assert.equal(readPairedOptions(["node", "runner.mjs"]).runOffset, 1);
    assert.equal(readPairedOptions(["node", "runner.mjs", "--run-offset", "3"]).runOffset, 3);
  } finally {
    if (prev === undefined) delete process.env.GAMEBUDDY_PAIRED_RUN_OFFSET;
    else process.env.GAMEBUDDY_PAIRED_RUN_OFFSET = prev;
  }
});

test("advanced-farm is an opt-in paired flag forwarded as GAMEBUDDY_PAIRED_ADVANCED_FARM and off by default", () => {
  assert.equal(parseLoopArgs(BASE).advancedFarm, false);
  assert.equal(parseLoopArgs([...BASE, "--advanced-farm"]).advancedFarm, true);
  assert.equal(parseLoopArgs([...BASE, "--advanced-farm", "true"]).advancedFarm, true);
  assert.equal(parseLoopArgs([...BASE, "--advanced-farm", "false"]).advancedFarm, false);
  assert.equal(
    parseLoopArgs([...BASE, "--advanced-farm", "false"]).runner,
    "run-stardew-native-local-player-paired-companion-live-run.mjs",
  );
  assert.equal(parseLoopArgs([...BASE, "--advanced-farm"]).scenario, "");
  assert.throws(
    () =>
      parseLoopArgs([
        ...BASE,
        "--runner",
        "run-stardew-native-local-player-multiplayer-live-loop-smoke.mjs",
        "--advanced-farm",
      ]),
    /multiplayer_loop_advanced_farm_requires_paired_runner/u,
  );
});

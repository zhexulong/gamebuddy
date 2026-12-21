#!/usr/bin/env node
/**
 * One iteration of the multi-day live run, from a clean slate to a result file.
 *
 * This is the loop `tools/live-run/ITERATION-LOOP.md` describes, in the only form that survives a handoff: executable.
 * Everything here was learned by losing runs to it - see the header comments on each step for which failure it prevents.
 *
 *   node tools/live-run/multiday-iterate.mjs            # build, clean, run, report
 *   node tools/live-run/multiday-iterate.mjs --no-build # run only (when nothing under host/src or integrations changed)
 *   node tools/live-run/multiday-iterate.mjs --label x  # name the run
 *
 * It deliberately does NOT interpret the result. Reading `result.json` is judgement, and judgement is the step that must
 * not be automated: an IDEAL run reports `blocked` when the companion simply chose not to sleep, and a script cannot tell
 * that from a defect.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertResultLabel, planResultFile } from "../lib/live-run-bundle.mjs";
import { cleanOutputLines } from "../lib/subprocess-output.mjs";
import { resolveLiveRunRoot } from "../lib/live-run-capture.mjs";
import { judgeResultFreshness, supersedePreviousResult } from "./core/result-freshness.mjs";
import { judgeRunOutcome } from "./core/run-outcome-exit.mjs";
import { readNewestRunProgress } from "../lib/live-run-progress.mjs";

const repo = path.resolve(import.meta.dirname, "..", "..");
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const skipBuild = args.includes("--no-build");
const labelIndex = args.indexOf("--label");
const label = labelIndex >= 0 ? args[labelIndex + 1] : "loop";
// Validated at parse time, not at launch time: this is a path component, and the earlier the refusal the less work an
// invalid label can set in motion (a build, a fixture transaction).
assertResultLabel(label);

/**
 * The fixture save both the fixture profile and the launcher name, read from the binding that owns it.
 *
 * <p>
 * A native save embeds a unique id that the GAME assigns, so there is no value this file can carry that is right on two
 * machines. It was once one hard-coded slot, which only ever named the save created on 2026-10-09: bootstrap a fresh
 * root - which a cleared `%LOCALAPPDATA%\GameBuddy` forces - and every run after it dies in `prepare` with "Fixture
 * template directory is missing: .../451844707", naming a directory nobody asked for.
 * </p>
 * <p>
 * THE FALLBACK IS GONE. It used to return that literal when no binding existed, on the theory that a machine that had
 * never bootstrapped should "keep the answer it had" - but a machine that has never bootstrapped has no answer, and the
 * literal made the failure arrive as a missing template directory twenty lines later instead of as the one thing the
 * operator can act on. Measured 2026-10-30: a cleared root produced
 * `Fixture template directory is missing: GameBuddyFixtureStable2_451844707` and exit 1, which says nothing about the
 * missing bootstrap that caused it.
 * </p>
 */
function resolveFixtureSave() {
  const fixturesRoot =
    process.env.GAMEBUDDY_STARDEW_FIXTURE_ROOT ??
    (RUNTIME_ROOT === null ? null : path.join(RUNTIME_ROOT, "stardew-fixtures"));
  if (fixturesRoot === null)
    throw new Error(
      "no fixture root: LOCALAPPDATA is unset and GAMEBUDDY_STARDEW_FIXTURE_ROOT is not provided, so no binding can exist",
    );
  // More than one binding means this root has bootstrapped more than once; the newest observed slot is the one the
  // current template directory belongs to, because bootstrap writes the template and the binding together.
  const candidates = [];
  if (fs.existsSync(fixturesRoot)) {
    for (const name of fs.readdirSync(fixturesRoot)) {
      if (!name.endsWith(".native-local-binding.json")) continue;
      try {
        const recorded = JSON.parse(fs.readFileSync(path.join(fixturesRoot, name), "utf8"));
        const slot = recorded?.observedSaveSlot;
        if (typeof slot !== "string" || slot.length === 0) continue;
        candidates.push({ slot, at: fs.statSync(path.join(fixturesRoot, name)).mtimeMs });
      } catch {}
    }
  }
  if (candidates.length === 0)
    throw new Error(
      `no fixture binding under ${fixturesRoot}: bootstrap the native-local fixture root once (\`node tools/bootstrap-stardew-native-local-player-fixture.mjs\` with the fixture profile loaded, then launch the game so it writes the save), and this run can resolve the slot the game assigned`,
    );
  candidates.sort((left, right) => right.at - left.at);
  const chosen = candidates[0].slot;
  console.log(`[fixture] using the bootstrapped save slot from its binding: ${chosen}`);
  return chosen;
}

const SCENARIO = "multiday_routine";
const ACTION = "play_session_multi_day";

const GAME_PATH = process.env.GAMEBUDDY_STARDEW_GAME_DIR ?? "D:/Steam/steamapps/common/Stardew Valley";
const RUNTIME_ROOT = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "GameBuddy") : null;
// The lane's own root, declared once. `deployMod` and the save-slot resolver both read it, and it is the same root the ladder
// launcher derives its private --mods path from.
const FIXTURE_ROOT =
  process.env.GAMEBUDDY_STARDEW_FIXTURE_ROOT ??
  (RUNTIME_ROOT === null ? null : path.join(RUNTIME_ROOT, "stardew-fixtures"));
// Resolved here, AFTER `RUNTIME_ROOT`, because the binding lookup reads the root this script cleans and builds (see
// `resolveFixtureSave`). Declaring it above that constant read an uninitialised binding and threw
// `Cannot access 'RUNTIME_ROOT' before initialization`.
const SAVE = resolveFixtureSave();

function run(command, argv, { allowFailure = false } = {}) {
  process.stdout.write(`\n$ ${command} ${argv.join(" ")}\n`);
  if (dryRun) return { status: 0, stdout: "", stderr: "" };
  const result = spawnSync(command, argv, { cwd: repo, encoding: "utf8", shell: false });
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (out.trim()) process.stdout.write(`${cleanOutputLines(out.trim()).slice(-12).join("\n")}\n`);
  if (result.status !== 0 && !allowFailure) {
    console.error(`\nfailed: ${command} exited ${String(result.status)}`);
    process.exit(result.status ?? 1);
  }
  return result;
}

// 1. BUILD - both of them. The game loads `bin/Release`, the runner imports `host/dist-test`; a stale dist-test refuses
//    with `live_run_artifact_stale`, which is correct and reads like a harness bug until you have met it.
if (!skipBuild) {
  run("dotnet", ["build", "integrations/stardew", "-c", "Release", `-p:GamePath=${GAME_PATH}`]);
  run("node", ["host/scripts/build-test-artifact.mjs"]);
}

/**
 * Copy the three assemblies and the manifest the Mod loads into the game's Mods folder.
 *
 * The game holds the DLL open while it runs, so this only works after step 2 has stopped it - and a copy that silently
 * keeps the old build is the worst failure mode here: every following run tests yesterday's code and reports it as
 * today's result.
 */
function deployMod() {
  const build = path.join(repo, "integrations/stardew/bin/Release/net6.0");
  // The LANE's own mods folder, never <game>/Mods: this script used to rewrite the Steam install on every run, which Steam
  // reported - correctly - as the installation being modified. The fixture loads this same path through the ladder
  // launcher's private --mods, so the copy here is the one the run actually loads.
  if (FIXTURE_ROOT === null) {
    console.error("no fixture root: cannot deploy the Mod for this lane");
    process.exit(1);
  }
  const target = path.join(FIXTURE_ROOT, "mods", "GameBuddy");
  if (!fs.existsSync(build)) {
    console.error(`build output missing: ${build}`);
    process.exit(1);
  }
  // Created rather than demanded: the folder is ours, so its absence is a first run, not an error.
  fs.mkdirSync(target, { recursive: true });
  const names = ["GameBuddy.Stardew.dll", "GameBuddy.Stardew.Core.dll", "GameBuddy.Stardew.deps.json"];
  const copied = [];
  for (const name of names) {
    const from = path.join(build, name);
    if (!fs.existsSync(from)) continue;
    fs.copyFileSync(from, path.join(target, name));
    copied.push(`${name} -> ${fs.statSync(path.join(target, name)).mtime.toISOString()}`);
  }
  console.log(`deployed ${String(copied.length)} file(s)`);
  for (const entry of copied) console.log(`  ${entry}`);
}

// 2. STOP the previous game, then deploy the Mod. A live game holds the DLL open, so the copy silently keeps the old build.
if (process.platform === "win32") {
  if (!dryRun) {
    spawnSync("taskkill", ["/IM", "StardewModdingAPI.exe", "/F"], { stdio: "ignore" });
    spawnSync("taskkill", ["/IM", "Stardew Valley.exe", "/F"], { stdio: "ignore" });
  }
  if (!dryRun) deployMod();
} else {
  console.log("\nskip: deploy-mod is Windows-only in this repo");
}

// 3. CLEAN the debris a killed run leaves. Each of these reports as a different, plausible failure:
//    a fixture lock (a directory) -> no_launch; orphaned backups -> restore refused;
//    a cumulative recovery journal -> every admission waits for ever; a leftover work save -> prepare refused.
if (!dryRun && RUNTIME_ROOT !== null) {
  const removed = [];

  const recovery = path.join(RUNTIME_ROOT, "stardew-recovery");
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.name.includes("recovery-journal")) {
        fs.rmSync(full, { force: true });
        removed.push(`journal ${path.relative(RUNTIME_ROOT, full)}`);
      }
    }
  };
  walk(recovery);

  const fixtures = path.join(RUNTIME_ROOT, "stardew-fixtures");
  if (fs.existsSync(fixtures)) {
    for (const name of fs.readdirSync(fixtures)) {
      // Remove the lock, any orphaned directory, AND the plain backup directory a run leaves behind.
      //
      // The backup is written by the fixture transaction and carries no "lock" or "orphaned" in its name, so the
      // previous condition kept it while deleting everything else. The next launch then found a backup with no lock,
      // refused to restore it (`native_local_fixture_restore_failed`), renamed it `orphaned-...` and slept 30
      // seconds before retrying - measured on every run of 2026-10-28. Cleaning the thing that causes the wait is
      // cheaper than waiting for it.
      if (!(name.includes(".lock") || name.includes("orphaned") || name.includes("fixture-backup"))) continue;
      fs.rmSync(path.join(fixtures, name), { recursive: true, force: true });
      removed.push(`fixture ${name}`);
    }
  }

  const saves = process.env.APPDATA ? path.join(process.env.APPDATA, "StardewValley", "Saves") : null;
  if (saves !== null && fs.existsSync(saves)) {
    for (const name of fs.readdirSync(saves)) {
      if (!name.startsWith(SAVE)) continue;
      fs.rmSync(path.join(saves, name), { recursive: true, force: true });
      removed.push(`work save ${name}`);
    }
  }

  console.log(`\ncleaned ${String(removed.length)} item(s)`);
  for (const item of removed.slice(0, 8)) console.log(`  ${item}`);
}

// 4. RUN. `MAGIC_CONTEXT_STORAGE_DIR` inherited from an operator shell makes the runtime open a store it does not own and
//    abort mid-turn; the launcher's own environment is the only one it should see.
if (!dryRun) delete process.env.MAGIC_CONTEXT_STORAGE_DIR;

const env = { ...process.env, GAMEBUDDY_LADDER_WINDOW_MODE: "foreground" };

// The launcher names its bundle after the label, so the label is a path component. It used to be taken from argv
// verbatim, which means `--label ../../x` could have written - or, if a future cleanup deleted it, erased - a file
// outside `tools/`. The pattern is what `launch-ladder-live.mjs` itself accepts, so validating here rejects nothing
// that would have worked.
const resultPath = planResultFile({ repo, scenario: SCENARIO, label });

// A previous attempt's bundle is MOVED ASIDE, never deleted: this file is the only record of a run that may have cost
// 34 minutes, and a review found the launcher reading an old one as if it were this attempt's (round40 attempt 1
// answered `crossings 0 of 2` after attempt 2 had crossed both nights). Renaming keeps the evidence and removes the
// hazard; deletion would have removed both.
if (!dryRun) {
  const aside = supersedePreviousResult({ resultPath });
  if (aside !== null) console.log(`\nprevious bundle moved aside: ${path.basename(aside)}`);
}

const launchedAtMs = Date.now();
// The launcher's own status, kept because it is HALF of what a missing result means: "exited 0 and wrote no bundle" and
// "was killed" are different failures, and the reading below has to name which one happened (see
// `core/run-outcome-exit.mjs`).
let launcherExitCode = null;
if (!dryRun) {
  process.stdout.write(
    `\n$ node tools/live-run/stardew/launch-ladder-live.mjs --scenario ${SCENARIO} --label ${label}\n`,
  );
  const launched = spawnSync(
    "node",
    [
      "tools/live-run/stardew/launch-ladder-live.mjs",
      "--scenario",
      SCENARIO,
      "--action",
      ACTION,
      "--save",
      SAVE,
      "--template",
      SAVE,
      "--label",
      label,
    ],
    { cwd: repo, env, encoding: "utf8", stdio: "inherit" },
  );
  process.stdout.write(`\nlauncher exit: ${String(launched.status)}\n`);
  launcherExitCode = launched.status ?? null;
}

// 5. REPORT what the run says, and stop. Interpreting it is the reader's job.
const result = resultPath;
// A ROUND THAT PRODUCED NOTHING IS NOT A PASS. Until this decision existed, a launcher that died without writing a bundle
// printed one line and exited 0, so the loop that watched `round65`, `round66` and `round67` was green on the failure
// that happened three times running. The decision, its exit status and its reading live in `core/run-outcome-exit.mjs` so
// a test can put a real empty run directory on the other end of it.
const outcome = judgeRunOutcome({
  launched: !dryRun,
  launcherExitCode,
  resultExists: fs.existsSync(result),
  resultPath: result,
});
if (outcome.exitCode !== 0) {
  console.error(`\n${outcome.reading}`);
  // WHAT THE RUN ITSELF REACHED, when it left a record (see `core/run-progress.mjs`). For `round67` this is the reading
  // no artifact could answer: the Host went away at 278.98 s and the run directory held `launch.json` alone.
  const reached = readNewestRunProgress({ root: resolveLiveRunRoot({ repoRoot: repo }) });
  if (reached !== null)
    console.error(
      `the run's own record (${reached.path}, ${String(reached.lines)} line(s)) last said: ${JSON.stringify(reached.last)}`,
    );
  else console.error("no run left a progress record either: nothing about this round can be read from its directory");
  console.error("A round with no result answers nothing about the companion, whatever its exit status said.");
  process.exit(outcome.exitCode);
}
// Freshness is the second half of the same defect: a bundle this launch did not write is not this run's answer,
// whatever it says. Both decisions live in `tools/live-run/core/result-freshness.mjs` so they can be asserted.
const freshness = judgeResultFreshness({ resultPath: result, launchedAtMs });
if (!dryRun && freshness.state === "stale") {
  console.log(`\n${freshness.reading}`);
  process.exit(2);
}
const parsed = JSON.parse(fs.readFileSync(result, "utf8"));
const multiday = parsed.multiday ?? {};
const outcomes = parsed.programOutcomes ?? [];
console.log("\n==== result ====");
console.log(`state        ${String(parsed.state)}`);
// ONE SPELLING. The reason printed is the reason the artifact carries - `failure.reasonCode` - and it is read, never
// re-derived: this line used to read `multiday.reasonCode`, which is the multi-day assessment's own code, so a run
// blocked by any other clause printed `reason       (none)` beside a bundle that named a fault (measured 2026-11-06 on
// round38: `state blocked`, the assessment `passed`, and a 124-character companion line the interaction gate refused).
console.log(`reason       ${String(parsed.failure?.reasonCode ?? "(none)")}`);
console.log(`crossings    ${String(multiday.crossings ?? "(none)")} of 2`);
// WHAT WAS SCHEDULED VERSUS WHAT WAS DELIVERED, and whether a night's lifecycle contradicted the world's crossing. Both
// are READINGS the artifact carries, and the two defects they answer had none: a task decided and never delivered read
// the same as one never scheduled (`round46`), and a lifecycle that reported a deadline for a night the world crossed
// was reported as a night that had not crossed (2026-11-05).
console.log(`tasks        ${multiday.tasks === undefined ? "(not published by this run)" : multiday.tasks.reading}`);
for (const code of [...(multiday.tasks?.notDelivered ?? []), ...(multiday.tasks?.mismatched ?? [])]) {
  console.log(`  ${code}`);
}
// An artifact recorded before this reading existed cannot say the two agreed: `undefined` and `[]` are different facts,
// and only the second one is a statement about the run.
const disagreements = multiday.assessment?.lifecycleDisagreements;
console.log(
  `lifecycle    ${
    disagreements === undefined
      ? "(not published by this run)"
      : disagreements.length === 0
        ? "agrees with the world on every night"
        : disagreements.map((entry) => entry.code).join(", ")
  }`,
);
console.log(`submissions  ${String((parsed.programSubmissions ?? []).length)}`);
console.log(
  `observed     ${String(outcomes.filter((entry) => entry.observed === true).length)} of ${String(outcomes.length)}`,
);
console.log("\nRead the three answers before touching code: what it tried, where it stopped, what it cost.");
console.log("tools/live-run/ITERATION-LOOP.md says what a pass looks like.");

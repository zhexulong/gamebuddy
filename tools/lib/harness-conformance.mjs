/**
 * Harness conformance: the static wiring facts that ended live runs before a game process existed,
 * checked from the file system in seconds.
 *
 * Every failure this covers was already knowable offline - the same class the run preflight,
 * `tools/lib/live-run-preflight.mjs`, reads from a tree. This module does not touch a game, a live run,
 * or the network: it imports the real preflight, the real fixture library, the real runner resolver and
 * the real descriptor tables, and checks them against synthetic trees and the repository's own sources.
 *
 * Five checks, each returning a list of findings (empty = conformant):
 *
 *   1. `checkLiveRunPreflight`      - `preflightLiveRun` passes a GOOD synthetic tree and fails with the
 *                                     RIGHT code on each BAD tree it must catch.
 *   2. `checkScenarioAcceptance`    - every harness action's world is a scenario name the Mod's own
 *                                     fixture switch accepts, read from every `ModEntry.Fixtures*.cs`.
 *   3. `checkRunnerResolution`      - every action's resolved runner exists and imports without starting a session.
 *   4. `checkExperimentalRunners`   - every `STARDEW_EXPERIMENTAL_ACTION_RUNNERS` runner exists on disk.
 *   5. `checkGateFalsifiers`        - every gate in the ONE population (`tools/lib/gate-population.mjs`) either prints a
 *                                     self-verification report in its own default run or is declared in
 *                                     `GATES_WITHOUT_FALSIFIER` with a reason; a report that examined nothing, a report
 *                                     that names no population at all, and a gate the red-proof ledger neither proves nor
 *                                     records are all findings rather than a pass. A gate whose rule lives in another
 *                                     program is neither: the ledger marks it `external`, the census counts that as its
 *                                     own population, and a label whose runner command nothing invokes is a finding.
 *
 * Checks 3 and 5 ask questions about what code DOES, so they run it and read the result: check 3 imports the runner,
 * check 5 runs the gate and reads the report it prints. Reading the source text for the words `import.meta.main` or
 * `checks` answers a different question - a comment satisfies either one - which is why neither is matched here.
 *
 * THE POPULATION IS NOT THIS FILE'S (measured 2026-11-20): this suite used to scan `tools/check-*.mjs` for its own
 * count of gates (106) while `gates/meta/audit-gate-red-proofs.mjs` derived its own (330), so "how many gates are there, and
 * how many have been seen red" had two answers and 203 gates without a red case were invisible here. Both tools now
 * read `tools/lib/gate-population.mjs`, this suite judges the members it can execute, and the census prints the bucket
 * it excluded, the reason, and the two numbers that make a pass honest: gates nobody declared, and gates whose report
 * cannot show that it measured anything.
 *
 * THE POPULATION IS THE INDEX (`tools/lib/indexed-sources.mjs`), because a gate that is not in the index cannot be run by
 * CI and therefore cannot be proven or owed anything yet. A lane's half-written gate file is inert here instead of
 * failing the census for every lane - and it is still published, as `untracked_not_counted N: <paths>`, so it neither
 * blocks nor disappears.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditGateRedProofs,
  describeGateCensus,
  evaluate,
  readBaseline,
} from "../../gates/meta/audit-gate-red-proofs.mjs";
import { resolveStardewActionGateRunner } from "../resolve-stardew-action-gate-runner.mjs";
import {
  STARDEW_EXPERIMENTAL_ACTION_RUNNERS,
  STARDEW_PUBLISHED_ACTION_GATES,
} from "../stardew-action-gate-descriptors.mjs";
import { assertNonVacuous, POPULATION_FIELDS } from "./assert-non-vacuous.mjs";
import { runGateDefaults } from "./gate-default-runs.mjs";
import { GATES_WITH_FALSIFIER, GATES_WITHOUT_FALSIFIER } from "./harness-conformance-declarations.mjs";
import { gateFileNames, gateMemberNames, isGateFile } from "./gate-population.mjs";
import { indexedGatePopulation } from "./indexed-sources.mjs";
import { importsWithoutStarting, preflightLiveRun } from "./live-run-preflight.mjs";
import { STARDEW_MOD_FOLDER } from "../../packages/stardew-tooling/src/stardew-mod-folder.mjs";
import {
  fixtureActions,
  fixtureScenario,
} from "../../packages/stardew-tooling/src/stardew-native-local-player-fixture.mjs";

const finding = (code, detail) => ({ code, detail });

/**
 * The key a gate is CLASSIFIED under: its declaration's name, which is its file's own name with no directory.
 *
 * A gate is run from a path relative to `tools/` (`gates/meta/check-diff.mjs`) and declares itself by a name
 * (`check-diff.mjs`), because a gate keeps its name when its domain files it in a directory. Comparing the path
 * against the ledger read every sorted gate as undeclared - measured on the `meta` pilot, all 14 at once, while the
 * ledger held all 14 entries.
 *
 * It is the declaration that names the gate, not the path: `gates/registry.mjs` refuses an `id` that is not the
 * file's slug and refuses two files claiming one `id`, so the declaration's name is an identity rather than a suffix a
 * reader chose. The name is still DERIVED from the path here - the registry is what keeps the two equal - which is why
 * `declarationKeyCollisions` exists: a derived key that maps two files to one row is a relation, and the second file would
 * be judged by the first file's classification with neither named.
 */
const declaredNameOf = (path) => String(path).replace(/^.*\//u, "");

/**
 * The keys two or more gate files claim for themselves.
 *
 * The incident: a domain move whose copy is committed before the original is deleted, or a rebase that resurrects the
 * old path, leaves `check-diff.mjs` and `gates/meta/check-diff.mjs` in one population. Both derive one key, so the
 * ledger row for `check-diff.mjs` classifies both, `unlisted` stays empty, and the file the row was not written for is
 * never judged - a population that silently collapsed from two gates to one answer. Reported rather than absorbed.
 */
export function declarationKeyCollisions(gateNames) {
  const byKey = new Map();
  for (const path of gateNames) {
    const key = declaredNameOf(path);
    byKey.set(key, [...(byKey.get(key) ?? []), path]);
  }
  return [...byKey].filter(([, paths]) => paths.length > 1);
}

/** Actions whose scenario/runner wiring decides whether a harness run can start at all. */
const HARNESS_ACTIONS = Object.freeze([
  "respond_level_up",
  "respond_level_up_branch",
  "hold_absorption",
  "till_soil",
  "multi_day",
]);

/** A scenario name the Mod's fixture code names literally, e.g. `native_till_soil_v1`. */
const NATIVE_SCENARIO = /"(native_[a-z0-9_]+_v\d+)"/u;

/**
 * Every `native_*_vN` string the Mod's fixture code names, as `name -> <file>:<line>`.
 *
 * `ModEntry` is a partial class, so the fixture switch is spread over all `ModEntry.Fixtures*.cs` files: one
 * `FixtureScenario is not (...)` pre-attachment allowlist plus the `FixtureScenario == "..."` / `is "..."`
 * dispatch blocks that build each world. A scenario named by neither is refused before it can arm, which is the
 * silent failure this check exists to catch. Composed names are not a thing here: the switch compares literals.
 */
function scenariosAcceptedByMod(modSources) {
  const accepted = new Map();
  for (const { file, source } of modSources) {
    source.split("\n").forEach((line, index) => {
      for (const match of line.matchAll(new RegExp(NATIVE_SCENARIO.source, "gu"))) {
        if (!accepted.has(match[1])) accepted.set(match[1], `${file}:${index + 1}`);
      }
    });
  }
  return accepted;
}

/** The world each published gate arms, keyed by action id: the run plan's own record of its fixture scenario. */
const PUBLISHED_FIXTURE_SCENARIOS = new Map(
  STARDEW_PUBLISHED_ACTION_GATES.filter((gate) => gate.fixtureScenario !== null).map((gate) => [
    gate.actionId,
    gate.fixtureScenario,
  ]),
);

// ---------------------------------------------------------------------------------------------------
// Check 1: the run preflight catches each failure on a synthetic tree, and passes a good one.
// ---------------------------------------------------------------------------------------------------

const SECONDS = 1000;
const T_INPUT = new Date(Date.now() - 20 * SECONDS);
const T_OUTPUT = new Date(Date.now() - 10 * SECONDS);
const T_STALE = new Date(Date.now() - 60 * SECONDS);

const touch = (path, mtime) => utimesSync(path, mtime, mtime);
const write = (path, contents, mtime) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, contents, "utf8");
  if (mtime !== undefined) touch(path, mtime);
};

/**
 * Materialize one synthetic run tree and return the `preflightLiveRun` options for it.
 *
 * Each variant is the GOOD tree plus exactly one defect, so the preflight's FIRST failure names the defect.
 */
function materializePreflightTree(baseDir, variant) {
  const hostRoot = join(baseDir, "host");
  const modRoot = join(baseDir, "mod");
  const modsPath = join(baseDir, "mods");
  const releaseDir = join(baseDir, "release");
  const fixtureRoot = join(baseDir, "fixtures");
  const saveName = "GameBuddyFixtureHarness";

  write(join(hostRoot, "src", "main.ts"), "// input\n", T_INPUT);
  write(join(hostRoot, "dist-test", "main.js"), "// artifact\n", T_OUTPUT);
  write(join(modRoot, "ModEntry.cs"), "// c# input\n", T_INPUT);
  write(join(releaseDir, "GameBuddy.Stardew.dll"), "dll", variant === "stale_mod_bundle" ? T_STALE : T_OUTPUT);
  write(join(modsPath, STARDEW_MOD_FOLDER, "config.json"), JSON.stringify({ PipeName: "GameBuddyHarnessConformance" }));
  if (variant === "two_mod_folders") mkdirSync(join(modsPath, "GameBuddy.NativeLocalPlayer"), { recursive: true });

  if (variant !== "missing_fixture_template") {
    mkdirSync(join(fixtureRoot, "templates", saveName), { recursive: true });
  }
  if (variant === "held_fixture_lock") {
    write(join(fixtureRoot, ".stardew-native-local-player-fixture.lock"), "held\n");
  }
  if (variant === "orphaned_fixture_entry") {
    write(join(fixtureRoot, "GameBuddyFixtureHarness.orphaned-1234"), "backup\n");
  }

  return { modsPath, releaseDir, fixtureRoot, saveName, hostRoot, modRoot };
}

/**
 * Run `preflightLiveRun` over a GOOD tree and each BAD tree, and require the FIRST failure to name the
 * defect. A preflight that misses a tree (or names the wrong code) is the finding.
 */
export function checkLiveRunPreflight({ preflight = preflightLiveRun, baseDir } = {}) {
  const root = baseDir ?? mkdtempSync(join(tmpdir(), "harness-conformance-"));
  const trees = [
    { variant: "good", expect: null },
    { variant: "two_mod_folders", expect: "mods_path_exactly_one_gamebuddy" },
    { variant: "stale_mod_bundle", expect: "mod_bundle_fresh" },
    { variant: "missing_fixture_template", expect: "fixture_template_present" },
    { variant: "held_fixture_lock", expect: "fixture_lock_free" },
    { variant: "orphaned_fixture_entry", expect: "fixture_root_has_no_orphan_backups" },
  ];
  const findings = [];
  try {
    for (const { variant, expect } of trees) {
      const options = materializePreflightTree(join(root, variant), variant);
      const result = preflight(options);
      const first = result.firstFailure ?? null;
      if (expect === null) {
        if (!result.ok || first !== null) {
          findings.push(finding("preflight_rejected_a_good_tree", `${variant}: ${first?.code ?? "not ok"}`));
        }
      } else if (result.ok) {
        findings.push(finding("preflight_missed_a_bad_tree", `${variant}: expected ${expect}, preflight passed`));
      } else if (first?.code !== expect) {
        findings.push(finding("preflight_named_the_wrong_code", `${variant}: expected ${expect}, got ${first?.code}`));
      }
    }
  } finally {
    if (baseDir === undefined) rmSync(root, { recursive: true, force: true });
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------------
// Check 2: the scenario every harness action maps to is one the Mod's fixture switch accepts.
// ---------------------------------------------------------------------------------------------------

/**
 * Require every harness action's world to be one the Mod's fixture switch accepts.
 *
 * The authority is the fixture library's own mapping, `fixtureScenario(fixtureActions(id), id)` - what
 * `prepare-stardew-native-local-player-fixture.mjs` writes into the Mod config for that fixture key. That name
 * must be one the switch accepts; nothing substitutes for it.
 *
 * The published action's run-plan record, `STARDEW_PUBLISHED_ACTION_GATES[].fixtureScenario`, is a SECOND
 * authority for the same fact: it names the world a gate is launched against (`launch-ladder-live.mjs --action
 * play_session_multi_day` for `multiday_routine`, whose required scenario is `native_multi_day_play_session_v1`).
 * A second authority cannot rescue the first: where the run plan records a different, accepted world while the
 * derive path names one the switch does not, that disagreement is the finding - not a passing substitute. The run
 * plan's value is only ever reported beside the fixture library's own mapping, never used in its place.
 */
export function checkScenarioAcceptance({
  modSources,
  fixture = { actions: fixtureActions, scenario: fixtureScenario },
  publishedScenarios = PUBLISHED_FIXTURE_SCENARIOS,
  actionIds = HARNESS_ACTIONS,
} = {}) {
  const accepted = scenariosAcceptedByMod(modSources);
  const findings = [];
  for (const actionId of actionIds) {
    let armed;
    try {
      armed = fixture.scenario(fixture.actions(actionId), actionId);
    } catch (error) {
      findings.push(finding("scenario_unresolved", `${actionId}: ${String(error?.message ?? error)}`));
      continue;
    }
    if (typeof armed !== "string" || armed.length === 0) {
      findings.push(finding("scenario_unresolved", `${actionId}: empty scenario`));
      continue;
    }
    if (accepted.has(armed)) continue;
    const planned = publishedScenarios.get(actionId) ?? null;
    const disagreement =
      planned !== null && planned !== armed
        ? `; the run plan records ${planned}, a second authority for the same fact that disagrees and cannot ` +
          "substitute for it"
        : "";
    findings.push(
      finding(
        "scenario_not_accepted_by_mod",
        `${actionId}: the fixture derive path names ${armed}, which is not among the ${String(accepted.size)} ` +
          `scenarios named under integrations/stardew/ModEntry.Fixtures*.cs${disagreement}`,
      ),
    );
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------------
// Check 3: each action resolves to an existing runner that refuses to start on import.
// ---------------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------------
// Check 3: each action resolves to an existing runner that starts nothing when it is imported.
// ---------------------------------------------------------------------------------------------------

export function checkRunnerResolution({
  actionIds = HARNESS_ACTIONS,
  resolve = resolveStardewActionGateRunner,
  toolsDir,
  exists = existsSync,
  probe = importsWithoutStarting,
} = {}) {
  const findings = [];
  for (const actionId of actionIds) {
    let runner;
    try {
      runner = resolve(actionId);
    } catch (error) {
      findings.push(finding("runner_unresolved", `${actionId}: ${String(error?.message ?? error)}`));
      continue;
    }
    // A contract-routed action has no runner: its gate lives in contracts/smoke and its coverage is checked by
    // the contract corpus gate. Only a route that names a runner is asserted to exist here.
    if (runner === null) continue;
    const path = join(toolsDir, runner);
    if (!exists(path)) {
      findings.push(finding("runner_not_found", `${actionId} -> ${runner}`));
      continue;
    }
    const imported = probe(path);
    if (!imported.ok)
      findings.push(
        finding(
          // The probe imports the runner for real, so its failure modes are not one thing. A missing test
          // artifact and a missing dependency both surface here, and reporting either as a missing CLI sends
          // whoever reads it to the wrong file: the artifact is a build step, the CLI is an install step.
          /artifact_missing|artifact_older_than_inputs|live_run_artifact_stale/u.test(String(imported.detail))
            ? "runner_artifact_not_built"
            : /ERR_MODULE_NOT_FOUND|Cannot find (?:package|module)/u.test(String(imported.detail))
              ? "runner_missing_cli"
              : "runner_import_failed",
          `${actionId} -> ${runner}: ${imported.detail}`,
        ),
      );
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------------
// Check 4: every experimental runner the descriptor table names exists on disk.
// ---------------------------------------------------------------------------------------------------

export function checkExperimentalRunners({
  runners = STARDEW_EXPERIMENTAL_ACTION_RUNNERS,
  toolsDir,
  exists = existsSync,
} = {}) {
  const findings = [];
  for (const [actionId, runner] of Object.entries(runners)) {
    if (!exists(join(toolsDir, runner)))
      findings.push(finding("experimental_runner_missing", `${actionId} -> ${runner}`));
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------------
// Check 5: every gate prints a self-verification report in its own default run, or is declared below.
// ---------------------------------------------------------------------------------------------------

/**
 * Gates whose default (offline) run emits a self-verification report - a JSON object carrying a per-check
 * or per-rule outcome list - i.e. it enumerates the rules it can report red. Found by running every gate on
 * 2026-10-20; `checkGateFalsifiers` runs each of them again and reads the report it prints.
 */

/** The gates this suite EXECUTES: the population members whose declaration says their default run prints a report. */
export function selfReportingGatePaths({ gateNames, root, withFalsifier = GATES_WITH_FALSIFIER } = {}) {
  const declared = new Set(withFalsifier);
  return gateNames.filter((name) => declared.has(declaredNameOf(name))).map((name) => join(root, name));
}

/**
 * The self-verification report a gate printed, or null when it printed none.
 *
 * A report is a JSON object carrying the gate's own id and status plus the outcomes of the rules it enumerates:
 * a non-empty `checks` list, or an explicit offline `mode` for a gate whose one judgement is the whole run. A
 * gate that prints a human sentence, or nothing, has no report - whatever its source happens to mention.
 *
 * `population` is the report judged by `tools/lib/assert-non-vacuous.mjs`, the ONE rule for a gate that measured
 * nothing: a gate whose report states how many objects it examined has that number read here, so `passed` beside a
 * zero is not accepted as a measurement. The judge is shared with `gates/meta/check-ci-coverage.mjs` rather than restated,
 * and a gate that already handles its empty population keeps its own answer - a stated `allowEmpty` reason stays
 * `not_measured`, and a report that names no population at all stays unjudged.
 */
function selfVerificationReport(stdout) {
  // `not_measured` is a gate saying it printed a report and could not measure part of it - the honest third answer
  // beside passed and failed, so a report carrying it is still a report.
  const OUTCOME = new Set(["passed", "failed", "blocked", "not_measured"]);
  for (const line of String(stdout).split("\n").reverse()) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed?.gate !== "string" || !OUTCOME.has(parsed.status)) continue;
    const population = assertNonVacuous(parsed);
    if (Array.isArray(parsed.checks)) {
      const outcomes = parsed.checks.filter((entry) => typeof entry?.id === "string" && OUTCOME.has(entry.status));
      if (outcomes.length > 0) return { gate: parsed.gate, status: parsed.status, rules: outcomes.length, population };
      continue;
    }
    if (typeof parsed.mode === "string" && parsed.mode.length > 0)
      return { gate: parsed.gate, status: parsed.status, rules: 0, population };
  }
  return null;
}

/** One line naming how a gate's default run ended, for a finding about a missing report. */
function describeRun(result) {
  const cause = String(result.stderr ?? "")
    .trim()
    .split("\n")
    .find((line) => line.trim().length > 0);
  // No `timed out` case: a run that outlived its budget is `not_measured` before this reader is reached.
  const how = `exit ${String(result.status)}`;
  return cause === undefined ? how : `${how}: ${cause.trim().slice(0, 200)}`;
}

/**
 * The sixteen `tools/audit-*.mjs` gates half B began scanning on 2026-11-13, when `tools/lib/gate-population.mjs`'s
 * gate-file rule became `(check|audit)-*.mjs` - the rule `gates/meta/check-prelive-gate-registry.mjs` already used, so the 17
 * `audit-*.mjs` gates that were in nobody's census became members of this one. Each prints what it found as lines, not as
 * the `{gate, checks[]}` report `checkGateFalsifiers` reads, so each is declared with one reason rather than run.
 * `audit-stardew-receipt-transition-fields.mjs` is the exception and lives in `GATES_WITH_FALSIFIER`: its default run
 * prints `{"gate":"stardew_receipt_transition_field_provenance/v1","population":443,...}`.
 */

/**
 * Gates that do NOT print a self-verification report in their default run. Each names why; a gate whose falsifier
 * lives in its own `check-*.test.mjs` is excused because the project rule is "the falsifier is part of the gate's own
 * test" (design/research/live-run-throughput.md, Tier 5 item 11), and the suite's own run confirms it.
 */

/** Every gate file this suite enumerates: the `check-*.mjs` / `audit-*.mjs` members the index carries, from the root. */
export function harnessGateNames(root) {
  return gateFileNames(indexedGatePopulation({ root }));
}

/**
 * The red-proof ledger, read ONCE per run: what the other half of this population has declared about itself.
 *
 * `gates/meta/audit-gate-red-proofs.mjs` owns that question - has this gate been seen red on a real injected violation - and
 * answers it with a proof marker or a recorded gap. This suite does not restate the reading: it consumes it, so both
 * tools publish the same `gates examined N` and `with a red proof M`, and `undeclared` here is exactly the set the audit
 * reports as a new gap (no proof, and no baseline record saying one is owed).
 */
export function gateRedProofLedger({ root }) {
  const reading = auditGateRedProofs({ root });
  const { findings, held } = evaluate({ reading, baseline: readBaseline(root) });
  return {
    reading,
    withRedProof: reading.proven.length,
    recorded: held,
    // A gate the ledger neither proves nor records. Restricted to the two codes that mean exactly that, so an
    // unreadable claim or an external label with no invoked runner is its own finding instead of an undeclared gate.
    undeclared: findings.filter((entry) => ["no_red_proof", "gate_unassessed"].includes(entry.code)),
    // The gates carrying a claim nobody can read (`malformed`, `pointer_missing`). The audit prints the same bucket and
    // fails on it; here it is counted so the census line partitions the population without a reader having to subtract.
    unreadable: reading.unreadableClaims.map((claim) => claim.gate),
    stale: findings.filter((entry) => entry.code === "baseline_entry_stale"),
    // The gates whose rule lives in another program - or whose every member's does - with the command a reader
    // would run to watch it fail. The count is this list's length in both tools, so the two censuses cannot disagree.
    external: reading.external.map((record) => ({
      gate: record.id,
      commands: record.external.map((runner) => ({ command: runner.command, howItFails: runner.howItFails })),
      inheritedFrom: record.external.length === 0 ? record.members : [],
    })),
    externalWithoutRunner: reading.externalWithoutRunner,
    // The gates whose default run prints a report that names no population the shared judge can read, so a zero in
    // them is indistinguishable from a measurement. Static, because this suite cannot execute 330 gates.
    zeroPopulationPass: reading.zeroPopulationPass.invisible.map((file) => file.replace(/^tools\//u, "")),
  };
}

const EMPTY_LEDGER = Object.freeze({
  withRedProof: 0,
  recorded: 0,
  undeclared: [],
  unreadable: [],
  stale: [],
  external: [],
  externalWithoutRunner: [],
  zeroPopulationPass: [],
});

/**
 * Require every gate file this suite enumerates to be either a `GATES_WITH_FALSIFIER` gate (whose own default run prints
 * a self-verification report) or a declared `GATES_WITHOUT_FALSIFIER` exception. A gate in neither - a new gate that
 * forgot both - is the finding.
 *
 * Three findings are about the population rather than one gate, and they are what a passing run used to hide:
 *
 *   - `gate_undeclared`: a gate in the ONE population that the red-proof ledger neither proves nor records. Named one
 *     per gate, because "7 undeclared" sends a reader counting and "this one has no proof and no record" does not.
 *   - `gate_report_without_population`: a gate that prints a report and names no population field, so its `passed`
 *     next to nothing reads the same as a gate that measured nothing.
 *   - `gate_declaration_stale`: a recorded gate that is proven now, which means the ledger is holding a debt already
 *     paid - the ratchet only tightens.
 *
 * A report that a gate printed AND that examined nothing is the fourth: `0 findings` means nothing without `examined N`,
 * so a report whose population the shared judge reads as zero-with-no-reason is `blocked`, naming the gate.
 */
export function checkGateFalsifiers({
  gateNames,
  withFalsifier = GATES_WITH_FALSIFIER,
  withoutFalsifier = GATES_WITHOUT_FALSIFIER,
  zeroPopulation = [],
  undeclared = [],
  staleDeclarations = [],
  externalWithoutRunner = [],
  root,
  // How the runs happened: `runGateDefaults` over the real tree, a one-entry map in the tests, and no default.
  run,
  // The gates whose own report says it could not measure, collected for the census line rather than for a verdict: a
  // gate whose prerequisite is absent is `not_measured`, which is neither a finding here nor a pass anywhere.
  notMeasured = [],
} = {}) {
  const declared = new Set(withoutFalsifier.map((entry) => entry.gate));
  const withSet = new Set(withFalsifier);
  /**
   * The name a DECLARATION is filed under: the gate file's own name, with no directory.
   *
   * `gateNames` are paths from the repository root, because a gate may live in `tools/` or in a domain directory
   * (`gates/meta/check-diff.mjs`), while the declaration table is keyed by name because a gate keeps its name when its
   * domain files it in a directory.
   */
  const declaredName = declaredNameOf;
  const findings = [];
  if (gateNames.length === 0)
    findings.push(finding("gate_population_empty", "no gate file was enumerated, so no report was read"));
  for (const [key, paths] of declarationKeyCollisions(gateNames))
    findings.push(
      finding(
        "gate_key_collision",
        `${key}: ${paths.join(" and ")} derive one classification key, so one ledger row judges both and ` +
          "neither is named",
      ),
    );
  for (const name of gateNames) {
    const selfReports = withSet.has(declaredName(name));
    const declaredExcept = declared.has(declaredName(name));
    if (selfReports && declaredExcept) {
      findings.push(finding("gate_classified_twice", name));
      continue;
    }
    if (selfReports) {
      const result = run(join(root, name));
      const report = selfVerificationReport(result.stdout);
      if (report === null) {
        // A run that never finished is NOT the same reading as one that finished and printed nothing: the first measures
        // this machine's load. Filing both as `falsifier_signature_missing` reddened this gate on 2026-11-23 for three.
        if (result.timedOut) {
          notMeasured.push({ gate: name, detail: `the default run did not finish within ${result.timeoutMs}ms` });
          continue;
        }
        findings.push(
          finding(
            "falsifier_signature_missing",
            `${name}: the default run printed no self-verification report (${describeRun(result)})`,
          ),
        );
        continue;
      }
      if (report.population?.status === "blocked")
        findings.push(finding("gate_measured_nothing", `${name}: ${report.population.detail}`));
      else if (report.population?.status === "not_measured")
        notMeasured.push({ gate: name, detail: report.population.detail });
      continue;
    }
    // The finding names the row that is missing, not just the file: a gate lands in the population the moment it is
    // committed, and "in neither table" is only actionable next to which table answers what.
    if (!declaredExcept)
      findings.push(
        finding(
          "gate_without_falsifier",
          `${name}: a gate in the population that neither table classifies, so nothing here reads it - add it to ` +
            "`GATES_WITH_FALSIFIER` if its own default run prints a `{gate, checks[]}` report, or, if it prints its " +
            "reading as lines, to `GATES_WITHOUT_FALSIFIER` with the falsifier it names",
        ),
      );
  }
  for (const entry of undeclared) findings.push(finding("gate_undeclared", `${entry.gate}: ${entry.detail}`));
  for (const entry of staleDeclarations)
    findings.push(finding("gate_declaration_stale", `${entry.gate}: ${entry.detail}`));
  // An `external` label is only as good as the runner behind it: a command no script and no workflow invokes names a
  // rule nothing in this repository checks, which is the silencer the label exists to make impossible.
  for (const entry of externalWithoutRunner)
    findings.push(
      finding(
        "external_runner_not_invoked",
        `${entry.gate}: claims \`external ${entry.command}\`, which no package.json script and no workflow invokes`,
      ),
    );
  for (const name of zeroPopulation)
    findings.push(
      finding(
        "gate_report_without_population",
        `${name}: prints a self-verification report and names no ` +
          `${POPULATION_FIELDS.join("/")} field, so a run that examined nothing reads exactly like one that did`,
      ),
    );
  return findings;
}

/**
 * The numbers the verdict rests on - the SAME population line the red-proof audit prints, plus the bucket this suite
 * excludes and why.
 *
 * The population is the union `tools/lib/gate-population.mjs` derives: every `package.json` gate script and every
 * `tools/check-*.mjs` file no script names. This suite can only judge the gate files (it runs each one's own default
 * invocation and reads the report), so the script-backed half is EXCLUDED and named as excluded - never silently
 * dropped, which is how 106 and 330 became two answers to one question. Every excluded member is still declared
 * somewhere: in the red-proof ledger, or in `undeclared` when no ledger covers it.
 *
 * `unlisted` is the debt inside the judged set: a gate file the registry names neither with a report nor without one.
 * It is always a finding (`gate_without_falsifier`), and it is counted here so a reader can see which gate it is without
 * reading 106 lines.
 *
 * `untrackedNotCounted` is the opposite reading, and it belongs on the same line: a gate file on disk that the index does
 * not carry is dropped from `population` before this counts anything, and named here so the drop is published rather
 * than taken on trust.
 */
export function gateFalsifierCensus({
  population = [],
  withFalsifier = GATES_WITH_FALSIFIER,
  withoutFalsifier = GATES_WITHOUT_FALSIFIER,
  ledger = EMPTY_LEDGER,
  untrackedNotCounted = [],
} = {}) {
  const members = population.map((member) => (typeof member === "string" ? { id: member, entryFiles: [] } : member));
  const namesOf = (member) => (member.entryFiles.length === 0 ? [member.id] : gateMemberNames(member));
  const withSet = new Set(withFalsifier);
  const declared = new Set(withoutFalsifier.map((entry) => entry.gate));
  const judged = members.filter((member) => isGateFile(member.entryFiles[0] ?? ""));
  const excluded = members.filter((member) => !judged.includes(member));
  const undeclaredNames = new Set(ledger.undeclared.map((entry) => entry.gate));
  return {
    examined: members.length,
    judged: judged.length,
    withReport: judged.filter((member) => namesOf(member).some((name) => withSet.has(name))).length,
    without: judged.filter((member) => namesOf(member).some((name) => declared.has(name))).length,
    unlisted: judged
      .filter((member) => !namesOf(member).some((name) => withSet.has(name) || declared.has(name)))
      .map((member) => member.id),
    excluded: excluded.map((member) => member.id),
    excludedUndeclared: excluded
      .filter((member) => namesOf(member).some((name) => undeclaredNames.has(name)))
      .map((member) => member.id),
    withRedProof: ledger.withRedProof,
    recorded: ledger.recorded,
    undeclared: [...undeclaredNames],
    unreadable: [...ledger.unreadable],
    external: [...ledger.external],
    zeroPopulationPass: [...ledger.zeroPopulationPass],
    untrackedNotCounted: [...untrackedNotCounted],
  };
}

/**
 * The census as the lines the CLI prints beside the verdict.
 *
 * Line one is the answer to "how much of this is measured", in the words both tools use: the population, the gates with
 * a red proof, the gates whose missing proof someone recorded, the gates carrying a claim nobody can read, the gates
 * nobody declared at all, the gates whose report cannot show whether it measured anything, and the gate files the index
 * does not carry yet. Line two names the bucket this suite excluded and the reason.
 */
export function describeGateFalsifierCensus(census) {
  return [
    describeGateCensus({
      examined: census.examined,
      withRedProof: census.withRedProof,
      external: census.external.length,
      recorded: census.recorded,
      unreadable: census.unreadable.length,
      undeclared: census.undeclared.length,
      zeroPopulationPass: census.zeroPopulationPass.length,
      unlisted: census.unlisted,
      untrackedNotCounted: census.untrackedNotCounted,
    }),
    `judged here ${census.judged} (with a self-report ${census.withReport} · declared without a report ${census.without}) · ` +
      `excluded ${census.excluded.length} (a package.json gate script whose entry is not a gate file, ` +
      `so this suite has no default run to read): ` +
      `${census.excluded.length - census.excludedUndeclared.length} proven, external or recorded in the red-proof ledger` +
      (census.excludedUndeclared.length === 0
        ? ""
        : `, ${census.excludedUndeclared.length} undeclared and named below`),
    // The external rows carry their command: a label a reader cannot run is a label that cannot be checked.
    `external ${census.external.length} (rule lives in another program; run the command to watch it fail): ` +
      (census.external.length === 0
        ? "none"
        : census.external
            .map((entry) =>
              entry.inheritedFrom.length > 0
                ? `${entry.gate} = inherited from ${entry.inheritedFrom.join(", ")}`
                : `${entry.gate} = ${entry.commands.map((each) => `\`${each.command}\``).join(", ")}`,
            )
            .join(" · ")),
  ];
}

/**
 * The declarations themselves, checked against the tree: an entry naming a gate that is not there exempts nothing.
 *
 * `gains a report` is the half this cannot measure - an unlisted gate's default run never happens, so a report it would
 * print is unknowable here; that is why the census above prints the count rather than a promise. `loses a report` is
 * measurable and is what this checks: an exempted gate deleted from `tools/` leaves its reason behind and would
 * otherwise keep excusing a gate that no longer exists.
 */
export function checkGateRegistry({
  gateNames,
  withFalsifier = GATES_WITH_FALSIFIER,
  withoutFalsifier = GATES_WITHOUT_FALSIFIER,
} = {}) {
  const present = new Set(gateNames.map(declaredNameOf));
  const findings = [];
  for (const name of withFalsifier) {
    if (!present.has(name))
      findings.push(
        finding("falsifier_entry_stale", `${name}: declared to print a report, but no such gate file is in the tree`),
      );
  }
  for (const entry of withoutFalsifier) {
    if (!present.has(entry.gate))
      findings.push(
        finding(
          "falsifier_entry_stale",
          `${entry.gate}: declared without a report, but no such gate file is in the tree`,
        ),
      );
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------------
// The suite: run all five checks, in order.
// ---------------------------------------------------------------------------------------------------

/** The `ModEntry.Fixtures*.cs` partials, each with its repo-relative path, so a finding can cite file+line. */
export function readModFixtureSources(repoRoot) {
  const modDir = join(repoRoot, "integrations", "stardew");
  return readdirSync(modDir)
    .filter((name) => /^ModEntry\.Fixtures.*\.cs$/u.test(name))
    .sort()
    .map((name) => ({ file: `integrations/stardew/${name}`, source: readFileSync(join(modDir, name), "utf8") }));
}

/**
 * The gates that ran and reported they could not measure, named rather than counted.
 *
 * `with a self-report N` says a gate printed a report; it cannot say whether that report measured anything. A gate whose
 * input this repository does not carry prints `blocked` with `examined: 0` and a stated reason, which the shared judge
 * reads as `not_measured` - never a pass, and not a finding either, because nothing is wrong with the gate. That leaves
 * the number of such gates invisible in a census built from declarations, so the line names them from the runs instead.
 */
function describeNotMeasuredGates(notMeasured) {
  if (notMeasured.length === 0) return [];
  return [
    `reported not measured ${notMeasured.length} (${notMeasured
      .map((entry) => `${entry.gate}: ${entry.detail}`)
      .join("; ")}), counted here and never among the gates that measured something`,
  ];
}

/** Run the five checks against a real checkout and return `{ id, findings }` for each, plus the numbers it prints. */
export async function runHarnessConformance({ toolsDir, repoRoot }) {
  const population = indexedGatePopulation({ root: repoRoot });
  const ledger = gateRedProofLedger({ root: repoRoot });
  const gateNames = gateFileNames(population);
  // Run first, then describe: the not-measured set is a result of the runs, not of the declarations the census counts.
  const notMeasured = [];
  const runs = await runGateDefaults({ paths: selfReportingGatePaths({ gateNames, root: repoRoot }) });
  const gateFalsifierFindings = [
    ...checkGateFalsifiers({
      gateNames,
      root: repoRoot,
      run: (path) => runs.get(path),
      zeroPopulation: ledger.zeroPopulationPass,
      undeclared: ledger.undeclared,
      staleDeclarations: ledger.stale,
      externalWithoutRunner: ledger.externalWithoutRunner,
      notMeasured,
    }),
    ...checkGateRegistry({ gateNames }),
  ];
  return [
    { id: "preflight_synthetic_trees", findings: checkLiveRunPreflight({}) },
    {
      id: "scenario_mod_acceptance",
      findings: checkScenarioAcceptance({ modSources: readModFixtureSources(repoRoot) }),
    },
    { id: "runner_resolution", findings: checkRunnerResolution({ toolsDir }) },
    { id: "experimental_runner_inventory", findings: checkExperimentalRunners({ toolsDir }) },
    {
      id: "gate_falsifiers",
      // The population the verdict rests on, printed beside it: `0 findings` means nothing without `examined N`, and
      // the excluded half is a DECLARED exclusion (a script-backed gate this suite cannot run), not a scanner gap.
      notes: [
        ...describeGateFalsifierCensus(
          gateFalsifierCensus({
            population: population.gates,
            ledger,
            untrackedNotCounted: population.untrackedNotCounted,
          }),
        ),
        ...describeNotMeasuredGates(notMeasured),
      ],
      // A run that hides an undeclared gate or a report that cannot show its population is not a pass: it is blocked,
      // which is the honest third answer beside passed and failed.
      blocked: ledger.undeclared.length > 0 || ledger.zeroPopulationPass.length > 0,
      findings: gateFalsifierFindings,
    },
  ];
}

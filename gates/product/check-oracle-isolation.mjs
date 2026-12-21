#!/usr/bin/env node
/**
 * THE GRADING CRITERION'S VOCABULARY MUST BE UNABLE TO REACH THE COMPANION'S INPUT.
 *
 * <p>
 * MEASURED, and this gate is the red form of it. `tools/run-stardew-native-local-player-paired-companion-live-run.mjs`
 * used to hand the JUDGE's verdict into the fake player's chat, at three sites:
 * `morningStallNudgeLines(taskSentence, livePurpose?.limitingFactors)` at the stall wake, the same call at the
 * day-purpose restatement, and `dayCanNoLongerFinish(livePurpose?.limitingFactors)` deciding whether the day was
 * restated at all. `livePurpose` is `judgeTaskPurpose(...)`. Because that wire existed, every later attempt to explain a
 * short day invented a GRADER-ONLY fact to put in her ear: `tilled_not_sown`, a seed ledger, and a
 * `largest_rectangle:4x7` that had to be retracted from the record. The companion is a teammate in the world; the
 * grading criterion is our instrument, and an instrument that talks into her ear is grading itself.
 * </p>
 *
 * <p>
 * THE RULE, per module: what it may say about the day comes from the day - `readDayShortfallFacts({ taskId, receipts,
 * observations })` in `tools/lib/day-shortfall-facts.mjs`, which states only facts a receipt or an observation
 * published. No module that reaches her input may reference the judge's aggregates (`limitingFactors`,
 * `largestRectangle`, `patchWindow`, `patchTiles`, `patchExcludedTiles`), and no module that only RECEIVES her input
 * may reference `judgeTaskPurpose` at all: it has no business grading the day it is speaking into. The ONE module that
 * both owns the sink and owns the day's verdict - the runner - may call the judge for the verdict (`achieved`, and the
 * report's own `purpose`), because a harness has to know when the day is done; what it may not do is read an aggregate
 * off it, which is the exact wire that leaked, and that is what this gate fails on.
 * </p>
 *
 * <p>
 * POPULATION, DERIVED, NEVER LISTED. A module reaches the companion's input when its CODE names the sink
 * (`askCompanion`, `armCompanionSpeech` - the two seams every paired interaction is handed) or when it names one of the
 * module's own exported composers, read off the runner's export list beside this file; the runner itself is a member
 * because it DEFINES them. A test drives a fixture and never her ear, and a gate in `gates/` reads the run's record
 * after the fact, so neither is in the population - `tools/` is where her input is composed and delivered. The scan
 * prints `examined N` and blocks at zero, and it strips comments before deciding anything, so prose about the judge in
 * a module's header neither makes it a member nor hides a reference in it.
 * </p>
 *
 * <p>
 * WHAT A FAILURE SAYS. The drifting file, the field, the line, and which accessor to use instead - because the fix is
 * never "rename the identifier": it is "ask the day's own facts, not the criterion's reading of them".
 * </p>
 *
 * USAGE:
 *   node gates/product/check-oracle-isolation.mjs                # the reading; exit 1 on a drift
 *   node gates/product/check-oracle-isolation.mjs --json         # machine output
 *   node gates/product/check-oracle-isolation.mjs --root <dir>   # read another tree (the red proof uses this)
 */
// source-invariant: A companion's input is composed in `tools/`, from JavaScript modules whose identifiers are the only
//   artefact saying which seam they hand a line to — there is no typed boundary between "the day's facts" and "the
//   judge's reading" that a compiler could hold in this tree's `.mjs` harness.
// source-expiry: when the paired harness takes its spoken lines from a typed composer that accepts only the fact
//   module's own return type, retire this source scan and let the type carry the rule.
// red-proof-debt: the history claim was measured by hand against 794c6c5f2 with --root; no committed suite replays that tree or drives a receiver mutation
// red-proof-expiry: when a committed suite replays 794c6c5f2 through --root and asserts the named findings, or adds a receiver mutation
// red-proof: history  `794c6c5f2`'s runner, read through `--root` -> `examined 1 (owner 1 · receivers 0) · findings
//   9`, `oracle_isolation_judge_vocabulary` on `limitingFactors` at lines 1649, 1651, 3426, 3452, 3456, 4721 and 4722
//   (the three wire sites are 3426, 3452 and 3456), exit 1; the same tree with `judgeTaskPurpose` imported into
//   `tools/lib/paired-companion-multiday.mjs` -> `examined 2 (owner 1 · receivers 1) · findings 1`,
//   `oracle_isolation_receiver_grades_the_day` naming that file and line 9, exit 1; this tree reads
//   `examined 6 (owner 1 · receivers 5) · findings 0`, exit 0 (measured 2026-12-14 on 794c6c5f2's bytes and on the
//   fixed tree).

export const gateDeclaration = {
  id: "check-oracle-isolation",
  domain: "product",
  tier: "l0",
  kind: "contract",
  redProof: [
    "history  the runner at `794c6c5f2` reads the judge's own aggregates at three sites: `findings 9`, naming line 3426 " +
      "`morningStallNudgeLines(taskSentence, livePurpose?.limitingFactors …)`, line 3452 `dayCanNoLongerFinish(… limitingFactors …)` " +
      "and line 3456 `restatedLines`, exit 1",
    "inject  one receiver that reads the verdict again -> `findings 1`, naming that file and line, exit 1; this tree reads " +
      "`examined 6 (owner 1 · receivers 5) · findings 0`, exit 0 (the green side re-measured by the supervisor 2026-12-11 on " +
      "`cb2d7883e`)  ",
  ],
};

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { blankCommentsAndStrings, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);

/** The module that owns the sink AND the verdict: the harness every spoken line in a paired run goes through. */
const RUNNER = "tools/run-stardew-native-local-player-paired-companion-live-run.mjs";

/** Where her input is composed and delivered. A gate reads the record after the fact; a test drives a fixture. */
const INPUT_DIRECTORY = "tools";

/** The two seams a module is HANDED to reach her with - the sink itself and the arming half of one delivery. */
const SINK = /\b(?:askCompanion|armCompanionSpeech)\b/u;

/**
 * THE COMPOSERS: the runner's two exported builders of her lines.
 *
 * Named here because they are the surface this rule is about, and CHECKED against the runner's own export list on every
 * run (`importsComposer` below): a rename that leaves this list stale blocks the gate (`oracle_isolation_composer_absent`)
 * rather than quietly emptying its population.
 */
const COMPOSERS = new Set(["morningStallNudgeLines", "pairedMorningPromptLines"]);

/** The judge's aggregates: the reading of the day that must not be spoken. Each is a field the verdict publishes. */
const JUDGE_AGGREGATE = /\b(?:limitingFactors|largestRectangle|patchWindow|patchTiles|patchExcludedTiles)\b/u;

/** The verdict itself, which only the module that owns the sink may call (see the header). */
const JUDGE_VERDICT = /\bjudgeTaskPurpose\b/u;

/** The accessor a failure names, so a reader is handed the remedy rather than a prohibition. */
const FACT_ACCESSOR = "readDayShortfallFacts({ taskId, receipts, observations })";

/** One module's export declaration, so the composers this gate searches for are read off the runner, never listed. */
const EXPORTED = /^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gmu;

/** Every non-test module under `tools/`, as repo-relative paths with `/` separators. */
function moduleFiles(root) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      // A suite drives a fixture and a mutation harness rewrites one; neither is a module the product speaks through.
      if (!entry.name.endsWith(".mjs")) continue;
      if (entry.name.endsWith(".test.mjs") || entry.name.endsWith(".mutation.mjs")) continue;
      files.push(path);
    }
  };
  walk(INPUT_DIRECTORY);
  return files.sort();
}

/** The line a match sits on, read off the comment-stripped text - which keeps every newline it removed nothing from. */
function lineOf(module, index) {
  return module.slice(0, index).split("\n").length;
}

/** Every site in one module that names `pattern`, as the line each sits on. */
function sitesOf(module, pattern) {
  const sites = [];
  for (const match of module.matchAll(new RegExp(pattern.source, `${pattern.flags.includes("g") ? "" : "g"}u`)))
    sites.push({ field: match[0], line: lineOf(module, match.index) });
  return sites;
}

/** Whether a module names one of the four seams her input is built and delivered through. */
function handsHerInput(module) {
  if (SINK.test(module)) return true;
  for (const composer of COMPOSERS) if (new RegExp(`\\b${composer}\\b`, "u").test(module)) return true;
  return false;
}

/**
 * The modules that reach the companion's input, and the findings against them.
 *
 * Pure over the tree it is handed, so the falsifier can call it with a copy that carries a defect.
 */
export function evaluateOracleIsolation({ root = REPO_ROOT } = {}) {
  const files = moduleFiles(root);
  if (files.length === 0)
    return { blocked: "oracle_isolation_population_empty", examined: 0, receivers: 0, findings: [] };

  // COMMENTS ARE STRIPPED BEFORE ANYTHING IS DECIDED, and strings are blanked for MEMBERSHIP only: a header that talks
  // about the judge does not make a module reach her ear, while `purpose["limitingFactors"]` is the same field as
  // `.limitingFactors` and is judged.
  const stripped = new Map(files.map((path) => [path, withoutComments(readFileSync(join(root, path), "utf8"))]));
  if (!stripped.has(RUNNER))
    return { blocked: `oracle_isolation_runner_absent:${RUNNER}`, examined: files.length, receivers: 0, findings: [] };
  // THE COMPOSER LIST IS CHECKED AGAINST THE RUNNER'S OWN EXPORTS, so a rename cannot shrink the population silently.
  const exported = new Set(
    [...blankCommentsAndStrings(stripped.get(RUNNER)).matchAll(EXPORTED)].map((match) => match[1]),
  );
  const absent = [...COMPOSERS].filter((name) => !exported.has(name));
  if (absent.length > 0)
    return {
      blocked: `oracle_isolation_composer_absent:${absent.join(",")}`,
      examined: files.length,
      receivers: 0,
      findings: [],
    };

  const members = [];
  for (const path of files) {
    const owner = path === RUNNER;
    if (!(owner || handsHerInput(blankCommentsAndStrings(stripped.get(path))))) continue;
    members.push({ path, owner });
  }
  const receivers = members.filter((member) => !member.owner).length;

  const findings = [];
  for (const member of members) {
    const module = stripped.get(member.path);
    for (const site of sitesOf(module, JUDGE_AGGREGATE))
      findings.push({
        code: "oracle_isolation_judge_vocabulary",
        file: member.path,
        field: site.field,
        line: site.line,
        remedy: `the judge's reading of the day reached her input; read the day's own facts instead: ${FACT_ACCESSOR}`,
      });
    if (member.owner) continue;
    for (const site of sitesOf(module, JUDGE_VERDICT))
      findings.push({
        code: "oracle_isolation_receiver_grades_the_day",
        file: member.path,
        field: site.field,
        line: site.line,
        remedy: `a module that is handed her input does not grade the day; take the facts from ${FACT_ACCESSOR}`,
      });
  }

  return { blocked: null, examined: members.length, receivers, findings };
}

function formatFinding(finding) {
  return `${finding.code}:${finding.file}:${finding.line}:${finding.field}:${finding.remedy}`;
}

const isEntryPoint = process.argv[1]?.endsWith("check-oracle-isolation.mjs") === true;
if (isEntryPoint) {
  const rootIndex = process.argv.indexOf("--root");
  const root = rootIndex >= 0 && process.argv[rootIndex + 1] !== undefined ? process.argv[rootIndex + 1] : REPO_ROOT;
  const report = evaluateOracleIsolation({ root });
  const json = process.argv.includes("--json");
  if (report.blocked !== null) {
    process.stdout.write(
      json ? `${JSON.stringify({ status: "blocked", ...report }, null, 2)}\n` : `${report.blocked}\n`,
    );
    process.exitCode = 2;
  } else {
    const summary =
      `oracle_isolation examined ${String(report.examined)} (owner 1 · receivers ${String(report.receivers)}) · ` +
      `findings ${String(report.findings.length)}`;
    if (json)
      process.stdout.write(
        `${JSON.stringify({ status: report.findings.length === 0 ? "passed" : "failed", ...report }, null, 2)}\n`,
      );
    else {
      process.stdout.write(`${summary}\n`);
      for (const finding of report.findings) process.stdout.write(`${formatFinding(finding)}\n`);
    }
    process.exitCode = report.findings.length === 0 ? 0 : 1;
  }
}

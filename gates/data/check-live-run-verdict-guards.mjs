#!/usr/bin/env node
/**
 * Guard: a live-run gate must not PASS because there was nothing to look at.
 *
 * WHY (measured 2026-10-06, commit a58a4386)
 *
 * The game ladder reported "assembly passed" for a companion with NO persona,
 * because its judgement was `expectation === null ? true : <check>`: a disposable
 * runtime root has no expectation BY CONSTRUCTION, so the gate passed without
 * observing anything. Three sibling copies existed (content, context, world book)
 * plus a voice clause that passed when voice was configured but never started.
 *
 * The fix is a verdict vocabulary (tools/live-run/core/evidence-verdict.mjs) whose
 * missing-evidence outcome is `unobserved`, never a pass. This guard keeps the old
 * shape from coming back: any `? true` / `?? true` inside a pass-shaped expression
 * must either be rewritten as an evidence verdict or carry an explicit
 * `absence-as-pass: <reason>` marker, so a deliberate exception is always written
 * down and reviewable.
 *
 * Usage: node tools/check-live-run-verdict-guards.mjs [--root <dir>] [--json]
 *
 * The default root is all of `tools/` (not just `tools/live-run`): the same
 * absence-as-pass shape lives in sibling gates such as
 * `tools/lib/companion-interaction-gate.mjs` and `tools/lib/system-findings.mjs`, and a
 * guard scoped to one directory only protects that directory (both are clean today -
 * verified by scanning them).
 * red-proof: inject  a module whose `const speechPassed = persona === null ? true : persona.ok` under --root ->
 * *                    `live-run verdict guards: 1 absence-as-pass branch(es)` naming that file:3, exit 1
 * *                    (tools/check-live-run-verdict-guards.mjs, the scan this marker names)
 */

export const gateDeclaration = {
  id: "check-live-run-verdict-guards",
  domain: "data",
  tier: "l0",
  kind: "contract",
};

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { blankCommentsAndStrings } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot as findRepositoryRoot } from "../../tools/lib/repository-root.mjs";

const repositoryRoot = findRepositoryRoot(import.meta.url);

/**
 * Names whose value is consumed as "this part of the run is OK".
 *
 * Matched case-insensitively and WITHOUT a leading word boundary: camelCase
 * identifiers such as `ladderZeroPassed`, `worldBookPassed` and `covenantPassed` have
 * a word character before `Passed`, so a `\bpassed` pattern silently skipped them -
 * including two real absence-as-pass defects this guard failed to report while
 * claiming zero findings (measured 2026-10-06). A guard that skips its targets is
 * the same disease it exists to catch.
 */
const PASS_SHAPED = /(passed|assembled|verified)/i;
/** A branch whose absence path is literally `true`. */
const ABSENCE_PASS = /\?\s*true\b|\?\?\s*true\b/;
/**
 * The MIRROR spelling, which the first version of this guard missed.
 *
 * `A ? B : true` is the canonical absence-as-pass form - the vacuous value sits after
 * the colon - and `? true` never appears in it. Found by auditing this guard itself
 * against the tree: `worldBookPassed` was written exactly this way and passed the
 * original rule untouched (measured 2026-10-06).
 *
 * Anchored to the END of the statement so an object FIELD named `true` (for example
 * `...(shell ? { assistantShell: true } : {})`) is not mistaken for a verdict.
 */
const ALT_ABSENCE_PASS = /:\s*true\s*;?\s*(?:\/\/.*)?$/;
/** The deliberate-exception marker, which requires a reason. */
const MARKER = /absence-as-pass:\s*\S/;
/**
 * The DISJUNCTION spelling: a pass-shaped name that is true when the observation is ABSENT.
 *
 * Measured 2026-10-06/07: the game ladder computed
 * `const interactionPassed = interactionAssessment === null || interactionAssessment.passed;`
 * — a boolean that cannot distinguish "assessed and fine" from "nobody assessed it", which is the exact
 * presence/absence conflation this guard exists to catch. The two earlier rules (`? true`, `: true`) never
 * looked at `||`, so it survived both.
 *
 * Scoped to an explicit absence TEST on the left of the disjunction (`=== null`, `=== undefined`,
 * `!== undefined` is deliberately NOT matched, nor is a nullable read like `a?.ok`), because
 * `a.flags.length > 0 || a.otherOk` is ordinary logic, not absence-as-pass.
 */
const DISJUNCT_ABSENCE = /(?:===\s*(?:null|undefined))\s*\|\||\?\?\s*[A-Za-z_$][\w$.]*\.(?:ok|passed|verified)\b/;

/**
 * A disjunction that re-tests ONE value for absence is a null-or-empty idiom, not a verdict.
 *
 * `if (failureCode === null || failureCode.length === 0) return refuse(...)` asks whether a lifted fragment is there:
 * both arms test the same value, and the branch it guards REFUSES. Measured 2026-11-22: the disjunction rule reported
 * exactly that line in `tools/migrate-runner-to-template.mjs` - a migration tool that decides no run's verdict - and the
 * pass-shaped word that made it a finding came from an unrelated neighbouring line (`passedCode === null`).
 *
 * The exclusion is on the SHAPE of the right arm, not on a file or a name, so the defect the rule exists for stays red:
 * `assessment === null || assessment.passed` reads a DIFFERENT, pass-shaped fact, and a right arm that only re-tests the
 * same value for null, undefined or an empty length cannot be one.
 */
const NULL_OR_EMPTY_IDIOM = /([A-Za-z_$][\w$.]*)\s*===\s*(?:null|undefined)\s*\|\|\s*\1\s*(?:===|!==|\.length\b)/u;

function collectModules(root) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && /\.mjs$/.test(entry.name) && !/\.test\.mjs$/.test(entry.name)) files.push(path);
    }
  };
  if (statSync(root).isDirectory()) walk(root);
  else files.push(root);
  return files.sort();
}

export function scanAbsencePass({ root }) {
  const modules = collectModules(root);
  const findings = [];
  for (const file of modules) {
    const original = readFileSync(file, "utf8");
    const lines = original.split("\n");
    const maskedLines = blankCommentsAndStrings(original).split("\n");
    maskedLines.forEach((line, index) => {
      // Either spelling counts: `? true` / `?? true`, or `: true` as the alternate of
      // a ternary (the mirror form the first version missed - it early-returned on the
      // narrow rule, so the widened check was dead code until a mutation test caught
      // it: removing a legitimately marked `: true` still reported zero findings).
      const absentByDisjunction = DISJUNCT_ABSENCE.test(line) && !NULL_OR_EMPTY_IDIOM.test(line);
      if (!ABSENCE_PASS.test(line) && !ALT_ABSENCE_PASS.test(line) && !absentByDisjunction) return;
      // The exception must be declared ON the branch or the two lines above it,
      // and it must carry a reason on that same line: a bare marker is not an
      // exception (a reasonless exemption is the silent pass again).
      const window = [lines[index - 2], lines[index - 1], lines[index]].filter((entry) => typeof entry === "string");
      if (window.some((entry) => MARKER.test(entry))) return;
      // A pass-shaped name may sit on this line or on the head of the expression
      // it continues (the ladder spreads one judgement over several lines).
      const head = [maskedLines[index - 3], maskedLines[index - 2], maskedLines[index - 1], line]
        .filter((entry) => typeof entry === "string" && entry.trim().length > 0)
        .slice(-3)
        .join("\n");
      if (!PASS_SHAPED.test(line) && !PASS_SHAPED.test(head)) return;
      findings.push({
        file: relative(repositoryRoot, file).replaceAll("\\", "/"),
        line: index + 1,
        kind: absentByDisjunction ? "absence_by_disjunction" : "absence_default_true",
        snippet: (lines[index] ?? line).trim().slice(0, 160),
      });
    });
  }
  return { modules, findings };
}

/** The findings alone, for a caller that does not need the population beside them. */
export function findAbsencePassBranches({ root }) {
  return scanAbsencePass({ root }).findings;
}

function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  const rootIndex = argv.indexOf("--root");
  const root =
    rootIndex >= 0 && typeof argv[rootIndex + 1] === "string"
      ? resolve(argv[rootIndex + 1])
      : join(repositoryRoot, "tools");
  const label = relative(repositoryRoot, root) || root;
  let scanned;
  try {
    scanned = scanAbsencePass({ root });
  } catch (error) {
    process.stderr.write(
      `live_run_verdict_guards_blocked:root_unreadable: ${label}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }
  const { modules, findings } = scanned;
  // The population is the modules READ. A root with none of them matches no absence-as-pass branch either, and this
  // guard's own history is the reason to say so out loud: its first version reported "zero findings" while skipping
  // the very identifiers it existed to catch.
  if (modules.length === 0) {
    process.stderr.write(
      `live_run_verdict_guards_blocked:no_module_examined: examined 0 modules under ${label}, so no verdict expression was read\n`,
    );
    return 2;
  }
  if (json) {
    process.stdout.write(`${JSON.stringify({ root, examined: modules.length, findings }, null, 2)}\n`);
  } else if (findings.length === 0) {
    process.stdout.write(
      `live-run verdict guards: modules examined ${String(modules.length)} · 0 absence-as-pass branches under ${label}\n`,
    );
  } else {
    process.stdout.write(
      `live-run verdict guards: modules examined ${String(modules.length)} · ${findings.length} absence-as-pass branch(es) - a gate must not pass because there was nothing to look at:\n`,
    );
    for (const finding of findings) process.stdout.write(`  ${finding.file}:${finding.line}  ${finding.snippet}\n`);
    process.stdout.write(
      "  fix: judge it with tools/live-run/core/evidence-verdict.mjs, or mark it `absence-as-pass: <reason>` if the absence genuinely is the expected outcome\n",
    );
  }
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());

#!/usr/bin/env node
/**
 * The neutral shelf, enforced: `.dependency-cruiser.packages.cjs`'s `packages/` rules, run as a gate.
 *
 * WHY THIS EXISTS. The ruleset was written with `packages/` and `integrations/<game>/action-development/` layering and
 * nothing ran it: no `package.json` script, no workflow step and no rung named the config, so a package that started
 * importing `tools/` or `host/` would have been refused by a file nobody executed. That is the same shape
 * `gates/arch/check-tools-boundaries.mjs` closed for `.dependency-cruiser.tools.cjs`, and this gate closes it for the
 * other ruleset - `pnpm check:packages-boundaries` prints what `depcruise` says in its own words, this gate reads the same
 * run as a report that says how many modules produced the verdict, and blocks when it examined none.
 *
 * THE TARGET IS `packages` AND NOT `integrations`. The config also carries the `action-development/` rules, and cruising
 * that tree today answers three errors (a test importing `tools/lib/repository-root.mjs`, and a scenario script importing
 * two `tools/` harness modules). Those are real edges, they belong to the lane that owns `integrations/stardew/
 * action-development/`, and a gate that refused them here would be red for a reason this wiring did not create - so the
 * target is the shelf, and the action-development reading is stated rather than silently folded in.
 *
 * red-proof: inject  a module added under `packages/` that imports `tools/lib/repository-root.mjs` -> exit 1,
 *   `boundary_violation` naming `packages-must-not-import-the-tooling-tree` and both ends, and a tree with no module
 *   under `packages/` -> exit 2, `zero_modules_examined` (gates/arch/check-packages-boundaries.test.mjs)
 */

export const gateDeclaration = {
  id: "check-packages-boundaries",
  domain: "arch",
  tier: "l0",
  kind: "contract",
};

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const ROOT = repositoryRoot(import.meta.url);
export const DEPCRUISE_BIN = "node_modules/dependency-cruiser/bin/dependency-cruise.mjs";
export const DEPCRUISE_CONFIG = ".dependency-cruiser.packages.cjs";
export const TARGET_DIR = "packages";

const normalizeSlashes = (value) => String(value ?? "").replace(/\\/gu, "/");

export function toViolation(entry) {
  return {
    rule: entry?.rule?.name ?? "unknown",
    severity: entry?.rule?.severity ?? "unknown",
    from: normalizeSlashes(entry?.from),
    to: normalizeSlashes(entry?.to),
  };
}

/**
 * The verdict the `depcruise` report supports: `blocked` when the run examined nothing or printed no violations list (a
 * zero that agrees with itself is the defect this gate exists to refuse), `failed` on any edge the ruleset forbids, and
 * `passed` only over a non-empty population with no violations.
 */
export function evaluatePackagesBoundaries(report) {
  const modulesExamined = Array.isArray(report?.modules) ? report.modules.length : 0;
  if (modulesExamined === 0)
    return { verdict: "blocked", reason: "zero_modules_examined", modulesExamined: 0, violations: [] };

  const rawViolations = Array.isArray(report?.summary?.violations) ? report.summary.violations : null;
  if (rawViolations === null)
    return { verdict: "blocked", reason: "missing_summary_violations", modulesExamined, violations: [] };

  const violations = rawViolations
    .map(toViolation)
    .sort((left, right) => `${left.from} ${left.to}`.localeCompare(`${right.from} ${right.to}`));
  return {
    verdict: violations.length === 0 ? "passed" : "failed",
    reason: violations.length === 0 ? "packages_layer_intact" : "boundary_violation",
    modulesExamined,
    violations,
  };
}

export function runDepcruiseJson(root = ROOT) {
  const binPath = resolve(root, DEPCRUISE_BIN);
  if (!existsSync(binPath)) return { ok: false, reason: `missing_depcruise_binary:${DEPCRUISE_BIN}`, report: null };
  const result = spawnSync(
    process.execPath,
    [binPath, "--config", DEPCRUISE_CONFIG, "--output-type", "json", TARGET_DIR],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error) return { ok: false, reason: `depcruise_spawn_error:${result.error.message}`, report: null };
  const stdout = String(result.stdout ?? "").trim();
  if (!stdout) return { ok: false, reason: `depcruise_empty_output:exit_${result.status ?? "null"}`, report: null };
  try {
    return { ok: true, reason: null, report: JSON.parse(stdout) };
  } catch (error) {
    return { ok: false, reason: `depcruise_invalid_json:${error.message}`, report: null };
  }
}

function main(argv = process.argv.slice(2)) {
  const jsonMode = argv.includes("--json");
  const probe = runDepcruiseJson(ROOT);
  if (!probe.ok) {
    if (jsonMode) console.log(JSON.stringify({ verdict: "blocked", reason: probe.reason }));
    else console.error(`BLOCKED ${probe.reason}`);
    return 2;
  }

  const outcome = evaluatePackagesBoundaries(probe.report);
  if (jsonMode) {
    console.log(JSON.stringify(outcome, null, 2));
  } else {
    console.log(
      `packages_boundaries examined ${outcome.modulesExamined} module(s) · violations ${outcome.violations.length}`,
    );
    for (const violation of outcome.violations)
      console.error(`boundary_violation:${violation.rule}:${violation.severity}:${violation.from} -> ${violation.to}`);
  }

  if (outcome.verdict === "blocked") {
    if (!jsonMode) console.error(`BLOCKED ${outcome.reason}`);
    return 2;
  }
  return outcome.verdict === "passed" ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}

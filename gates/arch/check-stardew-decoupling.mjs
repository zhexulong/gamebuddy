/**
 * Gate: the seven decoupling rules of `design/tasks/active/stardew-tool-friction-and-eval-methodology-plan.md`.
 *
 * WHY THIS IS A CHILD PROCESS AND NOT SEVEN REIMPLEMENTATIONS. The rules were written red-first as
 * `tools/migrations/stardew-decoupling-red.test.mjs` - one case per wave, each failing until the wave that closes it - and every
 * case there is already the derivation (a dependency-cruiser pass with its own config, a directory scan, a seam census). Copying
 * them here would give the same seven facts a second spelling, and the copy is the one that goes stale; this gate delegates and
 * reports the suite's own tally by name.
 *
 * The suite keeps its place in `tools/migrations/` because that is where a migration's evidence lives. What changes here is that
 * nothing watches it: a red-first suite that nobody runs is a document, not a gate.
 *
 * red-proof: inject  appending one failing `node:test` case to the suite was measured red (see the conditional
 * falsifier entry in `tools/lib/harness-conformance-declarations.mjs`); no pre-fix revision can leave this gate red because it
 * did not exist until all seven cases had closed.
 */
// red-proof-debt: the injection appended a failing case to tools/migrations/stardew-decoupling-red.test.mjs by hand; no committed fixture makes that suite fail while this gate reports the tally
// red-proof-expiry: when a committed case injects a failing decoupling case and asserts this gate names it
export const gateDeclaration = {
  id: "check-stardew-decoupling",
  domain: "arch",
  tier: "l2",
  kind: "totality",
};

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SUITE = "tools/migrations/stardew-decoupling-red.test.mjs";

const result = spawnSync(process.execPath, ["--test", SUITE], {
  cwd: REPOSITORY_ROOT,
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
});

const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.replace(/\u001b\[[0-9;]*m/gu, "");
const cases = [...output.matchAll(/^([✔✖])\s+Case\s+(\d+)\s+\[[^\]]+\]:\s*(.+)$/gmu)].map((match) => ({
  index: Number(match[2]),
  title: match[3].trim(),
  passed: match[1] === "✔",
}));
const tally = (label) => {
  const match = new RegExp(`^ℹ ${label} (\\d+)$`, "mu").exec(output);
  return match === null ? null : Number(match[1]);
};
const passed = tally("pass");
const failed = tally("fail");

const checks = [
  {
    id: "decoupling_suite_ran",
    status: passed === null || failed === null ? "failed" : "passed",
    detail:
      passed === null || failed === null
        ? "the suite printed no tally, so nothing here is evidence: " +
          output.split("\n").slice(-6).join(" / ").slice(0, 400)
        : `${String(passed + failed)} case(s): ${String(passed)} passed, ${String(failed)} failed`,
  },
  {
    id: "decoupling_cases_pass",
    status: result.status === 0 ? "passed" : "failed",
    detail:
      result.status === 0
        ? `${SUITE} exits 0`
        : `${SUITE} exits ${String(result.status)}: ${cases
            .filter((entry) => !entry.passed)
            .map((entry) => `Case ${String(entry.index)} (${entry.title})`)
            .join(", ")}`,
  },
];

const findings = checks.filter((check) => check.status !== "passed");
console.log(
  JSON.stringify({
    gate: "stardew_decoupling/v1",
    status: findings.length === 0 ? "passed" : "failed",
    suite: SUITE,
    cases: cases.map((entry) => `Case ${String(entry.index)}`),
    pass: passed,
    fail: failed,
    checks,
    findings,
  }),
);
process.exitCode = findings.length === 0 ? 0 : 1;

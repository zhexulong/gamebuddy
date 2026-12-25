/**
 * Gate: the published-action gate batch's offline suite, delegated and reported by its own tally.
 *
 * WHY THIS IS A CHILD PROCESS. `tools/run-stardew-action-gates-batch.test.mjs` is the suite that owns the batch
 * rollup, the runner/contract route split and the precheck refusal. Its route samples went stale when every runner
 * sample migrated to a contract and nothing on the ladder executed the suite. Copying any of its cases here would
 * give the same facts a second spelling; this gate runs the suite and reports the suite's own tally.
 *
 * red-proof: history - at HEAD before this gate was added, the suite was red with two stale route samples
 * (`one blocked and one missing gate make the rollup red and are named`, `a pass whose gates all pass is green`);
 * the gate reports that suite's own non-zero exit and tally as `failed`.
 */
// red-proof-debt: the pre-gate red was observed by hand in the delegated suite; no committed case makes that suite fail while exercising this gate
// red-proof-expiry: when a case injects a failing batch case into the delegated suite and asserts this gate reports failure
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const gateDeclaration = {
  id: "check-stardew-action-gates-batch",
  domain: "stardew",
  tier: "l2",
  kind: "contract",
};

const REPOSITORY_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SUITE = "tools/run-stardew-action-gates-batch.test.mjs";

const result = spawnSync(process.execPath, ["--test", SUITE], {
  cwd: REPOSITORY_ROOT,
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
});

const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.replace(/\u001b\[[0-9;]*m/gu, "");
const tally = (label) => {
  const match = new RegExp(`^ℹ ${label} (\\d+)$`, "mu").exec(output);
  return match === null ? null : Number(match[1]);
};
const tests = tally("tests");
const passed = tally("pass");
const failed = tally("fail");
const failedCases = output
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.startsWith("✖ "))
  .map((line) => line.slice(2).trim())
  .filter((line) => line.length > 0 && !/\(.*ms\)$/u.test(line))
  .slice(0, 20);

const checks = [
  {
    id: "action_gates_batch_suite_ran",
    status: tests === null || passed === null || failed === null ? "failed" : "passed",
    detail:
      tests === null || passed === null || failed === null
        ? "the suite printed no tally, so nothing here is evidence: " +
          output.split("\n").slice(-6).join(" / ").slice(0, 400)
        : `${String(tests)} test(s): ${String(passed)} passed, ${String(failed)} failed`,
  },
  {
    id: "action_gates_batch_cases_pass",
    status: tests !== null && tests > 0 && result.status === 0 && failed === 0 ? "passed" : "failed",
    detail:
      tests !== null && tests > 0 && result.status === 0 && failed === 0
        ? `${SUITE} exits 0`
        : `${SUITE} exits ${String(result.status)}: ${failedCases.join(", ") || "no failing case named"}`,
  },
];

const findings = checks.filter((check) => check.status !== "passed");
console.log(
  JSON.stringify({
    gate: "stardew_action_gates_batch/v1",
    status: findings.length === 0 ? "passed" : "failed",
    suite: SUITE,
    examined: tests ?? 0,
    pass: passed,
    fail: failed,
    checks,
    findings,
  }),
);
process.exitCode = findings.length === 0 ? 0 : 1;

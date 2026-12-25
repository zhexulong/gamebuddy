import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { actionSurfaceContractRung } from "./action-surface-contract-rung.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const TESTS = [
  "host/dist-test/stardew-completion-evidence-coverage.test.js",
  "host/dist-test/action-tool-presentation-derivation.test.js",
  "host/dist-test/stump-identity-vocabulary.test.js",
];
const BOOTSTRAP = "host/scripts/compiled-test-bootstrap.mjs";
const PATTERN =
  "the_receipt_corpus_describes_the_mod_code_that_exists_now|" +
  "every_field_a_real_receipt_carries_is_read_by_its_own_rows|" +
  "a_resolved_at_execution_argument_is_never_described_as_one_the_caller_must_copy|" +
  "two_runtime_stump_identities_render_distinct_words";
const TIMEOUT_MS = 60_000;

export function receiptCorpusLine(result) {
  return `  l2: host contract tests ${result.status} (examined ${result.examined})${result.firstError ? ` - ${result.firstError}` : ""}`;
}

export function receiptCorpusRung({
  run = (executable, args, options) => spawnSync(executable, args, options),
  exists = (relative) => existsSync(path.join(REPO, relative)),
  timeoutMs = TIMEOUT_MS,
} = {}) {
  if (TESTS.some((test) => !exists(test)) || !exists(BOOTSTRAP))
    return { status: "failed", examined: 0, reason: "host_contract_test_artifact_missing" };
  const startedAt = Date.now();
  const outcome = run(
    process.execPath,
    ["--import", `./${BOOTSTRAP}`, "--test", `--test-name-pattern=${PATTERN}`, ...TESTS],
    { cwd: REPO, encoding: "utf8", timeout: timeoutMs },
  );
  const ms = Date.now() - startedAt;
  if (outcome.error?.code === "ETIMEDOUT")
    return { status: "failed", ms, examined: 0, reason: `timeout:${timeoutMs}ms` };
  const output = `${outcome.stdout ?? ""}${outcome.stderr ?? ""}`;
  const tests = Number(/^ℹ tests (\d+)$/mu.exec(output)?.[1] ?? "0");
  const pass = Number(/^ℹ pass (\d+)$/mu.exec(output)?.[1] ?? "0");
  const fail = Number(/^ℹ fail (\d+)$/mu.exec(output)?.[1] ?? "0");
  if (outcome.status !== 0 || tests < 4 || fail > 0 || pass !== tests)
    return {
      status: "failed",
      ms,
      examined: tests,
      firstError:
        output
          .split("\n")
          .find((line) => /^✖ /u.test(line))
          ?.trim() ?? "receipt_corpus_gate_without_failure_line",
    };
  return { status: "passed", ms, examined: tests };
}

export function withReceiptCorpus(
  rung,
  receiptCorpus = receiptCorpusRung(),
  actionSurfaceContract = actionSurfaceContractRung(),
) {
  return {
    ...rung,
    status:
      rung.status === "passed" && (receiptCorpus.status !== "passed" || actionSurfaceContract.status !== "passed")
        ? "failed"
        : rung.status,
    receiptCorpus,
    actionSurfaceContract,
  };
}

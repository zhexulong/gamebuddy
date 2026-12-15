import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const TEST = "host/dist-test/stardew-completion-evidence-coverage.test.js";
const BOOTSTRAP = "host/scripts/compiled-test-bootstrap.mjs";
const PATTERN =
  "the_receipt_corpus_describes_the_mod_code_that_exists_now|every_field_a_real_receipt_carries_is_read_by_its_own_rows";
const TIMEOUT_MS = 60_000;

export function receiptCorpusLine(result) {
  return `  l2: receipt corpus ${result.status} (examined ${result.examined})${result.firstError ? ` - ${result.firstError}` : ""}`;
}

export function receiptCorpusRung({
  run = (executable, args, options) => spawnSync(executable, args, options),
  exists = (relative) => existsSync(path.join(REPO, relative)),
  timeoutMs = TIMEOUT_MS,
} = {}) {
  if (!exists(TEST) || !exists(BOOTSTRAP))
    return { status: "failed", examined: 0, reason: "receipt_corpus_test_artifact_missing" };
  const startedAt = Date.now();
  const outcome = run(
    process.execPath,
    ["--import", `./${BOOTSTRAP}`, "--test", `--test-name-pattern=${PATTERN}`, TEST],
    { cwd: REPO, encoding: "utf8", timeout: timeoutMs },
  );
  const ms = Date.now() - startedAt;
  if (outcome.error?.code === "ETIMEDOUT") return { status: "failed", ms, examined: 0, reason: `timeout:${timeoutMs}ms` };
  const output = `${outcome.stdout ?? ""}${outcome.stderr ?? ""}`;
  const tests = Number(/^ℹ tests (\d+)$/mu.exec(output)?.[1] ?? "0");
  const pass = Number(/^ℹ pass (\d+)$/mu.exec(output)?.[1] ?? "0");
  const fail = Number(/^ℹ fail (\d+)$/mu.exec(output)?.[1] ?? "0");
  if (outcome.status !== 0 || tests < 2 || fail > 0 || pass !== tests)
    return {
      status: "failed",
      ms,
      examined: tests,
      firstError: output.split("\n").find((line) => /^✖ /u.test(line))?.trim() ?? "receipt_corpus_gate_without_failure_line",
    };
  return { status: "passed", ms, examined: tests };
}

export function withReceiptCorpus(rung, receiptCorpus = receiptCorpusRung()) {
  return {
    ...rung,
    status: rung.status === "passed" && receiptCorpus.status !== "passed" ? "failed" : rung.status,
    receiptCorpus,
  };
}

/**
 * Shared loader and CLI output/exit dispatcher for tightening-baseline gates.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { rootFromArgv } from "./gate-preamble.mjs";

/** Reads a JSON baseline array from `<root>/<relPath>` when `--no-baseline` is absent. */
export function loadBaselineSet(root, relPath, key, useBaseline) {
  if (!useBaseline) return new Set();
  const full = join(root, relPath);
  if (!existsSync(full)) return new Set();
  const parsed = JSON.parse(readFileSync(full, "utf8"));
  return new Set(parsed[key] ?? []);
}

/** Runs a baseline-backed gate with standard `--root`, `--no-baseline`, `--json`, and exit codes (0/1/2). */
export function executeBaselineGate({ argv, defaultRoot, evaluate, summary, failureLines }) {
  const root = rootFromArgv(argv, defaultRoot);
  const useBaseline = !argv.includes("--no-baseline");
  const result = evaluate(root, { useBaseline });
  if (argv.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(summary(result));
    for (const line of failureLines(result)) console.error(line);
  }
  if (result.status === "blocked") return 2;
  return result.status === "passed" ? 0 : 1;
}

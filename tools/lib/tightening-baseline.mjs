/**
 * Shared loader and CLI output/exit dispatcher for tightening-baseline gates.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { rootFromArgv } from "./gate-preamble.mjs";

/** Lists sorted repo-relative paths under `<root>/<relDir>` matching `suffix`, skipping `skipPattern`. */
export function listRepoFilesUnder(root, relDir, suffix, skipPattern) {
  const base = resolve(root, relDir);
  if (!existsSync(base)) return [];
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map(
      (entry) =>
        `${relDir}/${join(entry.parentPath, entry.name)
          .slice(base.length + 1)
          .replaceAll("\\", "/")}`,
    )
    .filter((rel) => !skipPattern.test(rel))
    .sort();
}

/** Reads a JSON baseline array from `<root>/<relPath>` when `--no-baseline` is absent. */
export function loadBaselineSet(root, relPath, key, useBaseline) {
  if (!useBaseline) return new Set();
  const full = join(root, relPath);
  if (!existsSync(full)) return new Set();
  const parsed = JSON.parse(readFileSync(full, "utf8"));
  return new Set(parsed[key] ?? []);
}

/** Runs a baseline-backed gate with standard `--root`, `--no-baseline`, `--json`, and exit codes (0/1/2). */
export function executeBaselineGate({ argv, defaultRoot, evaluate, summary, failureLines, gate = null, mode = null }) {
  const root = rootFromArgv(argv, defaultRoot);
  const useBaseline = !argv.includes("--no-baseline");
  const result = evaluate(root, { useBaseline });
  if (argv.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(summary(result));
    // ONE MACHINE-READABLE LINE beside the human summary, because `check-harness-conformance` reads a report and a gate that
    // printed only prose is `falsifier_signature_missing` (measured 2026-11-27 on four baseline gates).
    if (gate !== null)
      console.log(
        JSON.stringify({
          gate,
          status: result.status,
          examined: Number.isFinite(result.examined) ? result.examined : null,
          mode: mode ?? undefined,
          findings: failureLines(result),
        }),
      );
    for (const line of failureLines(result)) console.error(line);
  }
  if (result.status === "blocked") return 2;
  return result.status === "passed" ? 0 : 1;
}

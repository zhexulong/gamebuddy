#!/usr/bin/env node
/**
 * C# test repository-root discovery gate (`AGENTS.md` stop-short trap).
 *
 * WHY THIS EXISTS (measured 2026-11-27). Walking upward from `AppContext.BaseDirectory`
 * looking for `"AGENTS.md"` stops at `integrations/stardew/AGENTS.md` instead of the
 * repository root (`E:\projects\ai-game-companion`). Combining `"integrations/stardew"`
 * with that truncated root produces `...\integrations\stardew\integrations\stardew\...`
 * and failed 96 C# tests across `Core.Tests` (10) and `Integration.Tests` (86) when run
 * unfiltered (`DirectoryNotFoundException`).
 *
 * // source-invariant: Every C# test under `integrations/stardew/tests/` that resolves
 * //   the repository root by walking parent directories must anchor on `.git` or
 * //   `package.json`, never `"AGENTS.md"` (because nested subdomain guides exist).
 * // source-expiry: when all C# tests use a single shared `TestRepositoryPaths` helper
 * //   anchored on `.git`/`package.json` and zero files carry `"AGENTS.md"` lookups.
 *
 * red-proof: inject  a C# test helper with `Path.Combine(dir.FullName, "AGENTS.md")`
 *   in a scratch tree -> `csharp_test_repo_root_uses_agents_md` naming that file, exit 1;
 *   empty tests root -> exit 2 (`blocked`). (gates/stardew/check-stardew-test-repo-root.test.mjs)
 */

export const gateDeclaration = {
  id: "check-stardew-test-repo-root",
  domain: "stardew",
  tier: "l0",
  kind: "hygiene",
};

import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { runGateMain } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { executeBaselineGate, loadBaselineSet } from "../../tools/lib/tightening-baseline.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const BASELINE_REL = "tools/stardew-test-repo-root-baseline.json";

function listCsharpTestFiles(root) {
  const testsRoot = resolve(root, "integrations/stardew/tests");
  if (!existsSync(testsRoot)) return [];
  return globSync("**/*.cs", { cwd: testsRoot, exclude: ["**/bin/**", "**/obj/**"] })
    .map((rel) => `integrations/stardew/tests/${rel.replaceAll("\\", "/")}`)
    .sort();
}

export function evaluateCsharpTestRepoRoot(root = REPO_ROOT, { useBaseline = true } = {}) {
  const files = listCsharpTestFiles(root);
  if (files.length === 0) {
    return {
      status: "blocked",
      reason: "stardew_test_repo_root_empty_population",
      examined: 0,
      offenders: [],
      newOffenders: [],
      staleBaseline: [],
    };
  }

  const offenders = [];
  for (const rel of files) {
    const text = readFileSync(resolve(root, rel), "utf8");
    if (/"AGENTS\.md"/.test(text) && /DirectoryInfo|Parent|RepositoryRoot|RepoRoot|FindRoot/.test(text)) {
      offenders.push(rel);
    }
  }

  const baselineSet = loadBaselineSet(root, BASELINE_REL, "offenders", useBaseline);
  const offenderSet = new Set(offenders);
  const newOffenders = offenders.filter((f) => !baselineSet.has(f));
  const staleBaseline = useBaseline ? [...baselineSet].filter((f) => !offenderSet.has(f)).sort() : [];

  return {
    status: newOffenders.length === 0 && staleBaseline.length === 0 ? "passed" : "failed",
    examined: files.length,
    offenders,
    baselineCount: baselineSet.size,
    newOffenders,
    staleBaseline,
  };
}

const main = (argv = process.argv) =>
  executeBaselineGate({
    argv,
    defaultRoot: REPO_ROOT,
    evaluate: evaluateCsharpTestRepoRoot,
    summary: (r) =>
      `csharp test files examined ${r.examined} · agents-md-root ${r.offenders.length} (baseline ${r.baselineCount ?? 0} · new ${r.newOffenders.length} · stale ${r.staleBaseline.length})`,
    failureLines: (r) => [
      ...r.newOffenders.map((f) => `csharp_test_repo_root_uses_agents_md:${f}`),
      ...r.staleBaseline.map((f) => `stale_test_repo_root_baseline:${f}`),
    ],
  });

runGateMain(main, import.meta.url);

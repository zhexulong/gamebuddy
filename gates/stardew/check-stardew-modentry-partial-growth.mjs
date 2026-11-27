#!/usr/bin/env node
/**
 * Prevents monolithic growth of `partial class ModEntry` across Stardew integration files.
 *
 * WHY THIS EXISTS (measured 2026-11-27). `cs:ModEntry` currently spans 63 partial files
 * (59 `ModEntry.Fixtures.*.cs` files plus 4 core partials: `ModEntry.cs`,
 * `ModEntry.Instrumentation.cs`, `ModEntry.Persistence.cs`, `WindowModeManagement.cs`).
 * Dumping new fixtures or features into additional `partial class ModEntry` files shares
 * mutable private fields across dozens of files and keeps the god-class from shrinking.
 *
 * // source-invariant: Every `partial class ModEntry` declaration under
 * //   `integrations/stardew/` must be one of the tracked baseline files; new behaviors
 * //   and test fixtures must live in separate standalone classes/controllers rather than
 * //   new `ModEntry` partial files.
 * // source-expiry: when `ModEntry` partials are extracted down to `ModEntry.cs` alone
 * //   and zero `ModEntry.Fixtures.*.cs` partials remain.
 *
 * red-proof: inject  a new `integrations/stardew/ModEntry.Fixtures.Injected.cs` declaring
 *   `partial class ModEntry` -> `modentry_partial_added`; remove a recorded baseline partial
 *   -> `stale_modentry_partial_baseline`; empty tree -> exit 2 (`blocked`).
 *   (gates/stardew/check-stardew-modentry-partial-growth.test.mjs)
 */

export const gateDeclaration = {
  id: "check-stardew-modentry-partial-growth",
  domain: "stardew",
  tier: "l0",
  kind: "architecture",
};

import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { runGateMain, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { executeBaselineGate, loadBaselineSet } from "../../tools/lib/tightening-baseline.mjs";

const REPO_ROOT = repositoryRoot(import.meta.url);
const BASELINE_REL = "tools/stardew-modentry-partials-baseline.json";

function listStardewProductionCsharp(root) {
  const stardewRoot = resolve(root, "integrations/stardew");
  if (!existsSync(stardewRoot)) return [];
  return globSync("**/*.cs", { cwd: stardewRoot, exclude: ["**/tests/**", "**/bin/**", "**/obj/**"] })
    .map((rel) => `integrations/stardew/${rel.replaceAll("\\", "/")}`)
    .sort();
}

export function evaluateModEntryPartialGrowth(root = REPO_ROOT, { useBaseline = true } = {}) {
  const csFiles = listStardewProductionCsharp(root);
  if (csFiles.length === 0) {
    return {
      status: "blocked",
      reason: "stardew_modentry_partials_empty_population",
      examined: 0,
      partials: [],
      addedPartials: [],
      staleBaseline: [],
    };
  }

  const partials = [];
  for (const rel of csFiles) {
    const code = withoutComments(readFileSync(resolve(root, rel), "utf8"));
    if (/\bpartial\s+class\s+ModEntry\b/u.test(code)) {
      partials.push(rel);
    }
  }

  const baselineSet = loadBaselineSet(root, BASELINE_REL, "partials", useBaseline);
  const partialSet = new Set(partials);
  const addedPartials = partials.filter((f) => !baselineSet.has(f));
  const staleBaseline = useBaseline ? [...baselineSet].filter((f) => !partialSet.has(f)).sort() : [];

  return {
    status: addedPartials.length === 0 && staleBaseline.length === 0 ? "passed" : "failed",
    examined: csFiles.length,
    partials,
    fixturePartials: partials.filter((f) => f.includes(".Fixtures.")).length,
    baselineCount: baselineSet.size,
    addedPartials,
    staleBaseline,
  };
}

const main = (argv = process.argv) =>
  executeBaselineGate({
    argv,
    defaultRoot: REPO_ROOT,
    evaluate: evaluateModEntryPartialGrowth,
    summary: (r) =>
      `stardew cs files examined ${r.examined} · ModEntry partials ${r.partials.length} (fixtures ${r.fixturePartials ?? 0} · baseline ${r.baselineCount ?? 0} · added ${r.addedPartials.length} · stale ${r.staleBaseline.length})`,
    failureLines: (r) => [
      ...r.addedPartials.map((f) => `modentry_partial_added:${f}`),
      ...r.staleBaseline.map((f) => `stale_modentry_partial_baseline:${f}`),
    ],
  });

runGateMain(main, import.meta.url);

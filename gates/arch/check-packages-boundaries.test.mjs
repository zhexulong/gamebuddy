#!/usr/bin/env node
// red-proof: self-check  the gate's own judge over a report it did not produce: a `packages/` module importing the tooling
//   root is `boundary_violation` naming `packages-must-not-import-the-tooling-tree`, and a report with no modules is
//   blocked on `zero_modules_examined`; the real shelf is cruised as the fourth case, so the synthetic verdicts are read
//   beside a real reading rather than in place of one (measured 2026-12-13)

import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePackagesBoundaries, runDepcruiseJson } from "./check-packages-boundaries.mjs";

test("blocks on zero modules examined rather than passing over an empty run", () => {
  const result = evaluatePackagesBoundaries({ modules: [], summary: { violations: [] } });
  assert.equal(result.verdict, "blocked");
  assert.equal(result.reason, "zero_modules_examined");
  assert.equal(result.modulesExamined, 0);
});

test("blocks when the report carries no violations list, because a missing list is not an absence of edges", () => {
  const result = evaluatePackagesBoundaries({ modules: [{ source: "packages/stardew-tooling/src/a.mjs" }] });
  assert.equal(result.verdict, "blocked");
  assert.equal(result.reason, "missing_summary_violations");
});

test("fails naming the shelf-to-tooling edge, with both ends and the rule that forbids it", () => {
  const result = evaluatePackagesBoundaries({
    modules: [{ source: "packages/stardew-tooling/src/a.mjs" }, { source: "tools/lib/repository-root.mjs" }],
    summary: {
      violations: [
        {
          rule: { name: "packages-must-not-import-the-tooling-tree", severity: "error" },
          from: "packages\\stardew-tooling\\src\\a.mjs",
          to: "tools/lib/repository-root.mjs",
        },
      ],
    },
  });
  assert.equal(result.verdict, "failed");
  assert.equal(result.reason, "boundary_violation");
  assert.equal(result.modulesExamined, 2);
  assert.deepEqual(result.violations, [
    {
      rule: "packages-must-not-import-the-tooling-tree",
      severity: "error",
      from: "packages/stardew-tooling/src/a.mjs",
      to: "tools/lib/repository-root.mjs",
    },
  ]);
});

test("passes over the real shelf, and the reading is the cruiser's own run", () => {
  const probe = runDepcruiseJson();
  assert.equal(probe.ok, true, probe.reason ?? "depcruise should run");
  const result = evaluatePackagesBoundaries(probe.report);
  assert.ok(result.modulesExamined > 0, "the shelf must be a non-empty population");
  assert.deepEqual(result.violations, []);
  assert.equal(result.verdict, "passed");
});

import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { canonicalTestRoot } from "../lib/canonical-test-root.mjs";
import { loadHostTestModule } from "../lib/host-test-module.mjs";
import { verifySevenNightStorageInvariants } from "./companion-seven-night-sim.mjs";

test("seven-night adversarial storage invariants reject biased fake summaries, enforce player lock, isolate saves, and drain TTLs", async () => {
  const [{ bindWindowsStaleLockReclaimer }, { createBuildWindowsStaleLockReclaimer }] = await Promise.all([
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
  ]);
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const runtimeCwd = canonicalTestRoot("gb-seven-night-unit-");
  await mkdir(join(runtimeCwd, "data", "cortexkit", "magic-context"), { recursive: true });
  try {
    const report = await verifySevenNightStorageInvariants({
      continuityId: "continuity_seven_night_unit",
      runtimeCwd,
      saveA: "save_a",
      saveB: "save_b",
    });
    assert.deepEqual(report, {
      biasedFakeSummaryRejected: true,
      zeroPremiseDrift: true,
      saveBIsolated: true,
      rollbackFenced: true,
      aftermathDrainedAfterTwoDays: true,
      personalThoughtDrainedAfterThreeDays: true,
      playerLockedImmutable: true,
    });
  } finally {
    await rm(runtimeCwd, { recursive: true, force: true }).catch(() => undefined);
  }
});

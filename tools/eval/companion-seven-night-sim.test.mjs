import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { bindWindowsStaleLockReclaimer } from "../../host/dist-test/path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "../../host/dist-test/windows-stale-lock-reclaimer/index.js";
import { verifySevenNightStorageInvariants } from "./companion-seven-night-sim.mjs";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

test("seven-night adversarial storage invariants reject biased fake summaries, enforce player lock, isolate saves, and drain TTLs", async () => {
  const runtimeCwd = await mkdtemp(join(tmpdir(), "gb-seven-night-unit-"));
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
      aftermathDrainedAfterOneDay: true,
      personalThoughtDrainedAfterThreeDays: true,
      playerLockedImmutable: true,
    });
  } finally {
    await rm(runtimeCwd, { recursive: true, force: true }).catch(() => undefined);
  }
});

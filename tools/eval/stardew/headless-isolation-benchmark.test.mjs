// red-proof: fixture  an unproven clean reset keeps process isolation -> `clean_reset_unproven` (tools/eval/stardew/headless-isolation-benchmark.test.mjs)
import assert from "node:assert/strict";
import test from "node:test";

import { benchmarkIsolation, selectExecutionPolicy } from "./headless-isolation-benchmark.mjs";

test("Stage E policy keeps process isolation unless both count and clean-reset premises hold", () => {
  assert.deepEqual(
    selectExecutionPolicy({
      heavyScenarioCount: 40,
      isolatedColdStartMs: 900,
      warmReloadMs: 60,
      cleanResetProven: false,
    }),
    { mode: "process_isolated", reason: "clean_reset_unproven" },
  );
  assert.deepEqual(
    selectExecutionPolicy({
      heavyScenarioCount: 3,
      isolatedColdStartMs: 900,
      warmReloadMs: 60,
      cleanResetProven: true,
    }),
    { mode: "process_isolated", reason: "scenario_count_below_threshold:3<10" },
  );
  assert.deepEqual(
    selectExecutionPolicy({
      heavyScenarioCount: 40,
      isolatedColdStartMs: 60,
      warmReloadMs: 900,
      cleanResetProven: true,
    }),
    { mode: "process_isolated", reason: "isolation_not_slower_than_warm" },
  );
  assert.deepEqual(
    selectExecutionPolicy({
      heavyScenarioCount: 40,
      isolatedColdStartMs: 900,
      warmReloadMs: 60,
      cleanResetProven: true,
    }),
    { mode: "warm_worker", reason: "clean_reset_proven_and_count_large" },
  );
});

test(
  "Stage E isolation benchmark measures cold process vs hot resident observe and leaves no temp root or exact PID",
  { timeout: 120_000 },
  async (t) => {
    const reading = await benchmarkIsolation({ isolatedRuns: 3, warmObserves: 50 });
    t.diagnostic(`stage_e_isolation_benchmark ${JSON.stringify(reading)}`);
    assert.ok(reading.isolated.coldStartMs > 0);
    assert.ok(reading.warm.perObserveMs > 0);
    assert.equal(reading.isolated.allPidsDead, true);
    assert.equal(reading.warm.pidDead, true);
    assert.equal(reading.cleanup.allPidsDead, true);
    assert.deepEqual(reading.policy, { mode: "process_isolated", reason: "clean_reset_unproven" });
  },
);

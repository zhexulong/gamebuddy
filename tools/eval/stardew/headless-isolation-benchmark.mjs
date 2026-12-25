import { openHeadlessRunner } from "./headless-action-runner.mjs";

const OBSERVE_SCENARIO = Object.freeze({
  version: 1,
  scenarioId: "isolation_benchmark_observe",
  fixtureTemplate: "farm_content",
  seed: 1337,
  tickClock: { frameMs: 16 },
  arrangeOverrides: {
    actor: { x: 2, y: 2 },
    clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
  },
  actionSteps: [],
  expectedInvariants: [],
});

/**
 * The Stage E default is process isolation. A warm worker is permitted only when BOTH premises hold: the heavy
 * scenario count is large enough that cold starts dominate, and a clean reset (exact PID/tree and temp-root recycling)
 * has been proven. Without clean reset proof the decision stays isolated, whatever the wall-clock saving looks like.
 */
export function selectExecutionPolicy({
  heavyScenarioCount,
  isolatedColdStartMs,
  warmReloadMs,
  cleanResetProven,
  minimumScenarioCount = 10,
}) {
  if (!Number.isInteger(heavyScenarioCount) || heavyScenarioCount < 0)
    return { mode: "process_isolated", reason: "invalid_scenario_count" };
  if (cleanResetProven !== true) return { mode: "process_isolated", reason: "clean_reset_unproven" };
  if (heavyScenarioCount < minimumScenarioCount)
    return {
      mode: "process_isolated",
      reason: `scenario_count_below_threshold:${String(heavyScenarioCount)}<${String(minimumScenarioCount)}`,
    };
  if (
    !(Number.isFinite(isolatedColdStartMs) && Number.isFinite(warmReloadMs)) ||
    isolatedColdStartMs <= 0 ||
    warmReloadMs < 0 ||
    warmReloadMs >= isolatedColdStartMs
  ) {
    return { mode: "process_isolated", reason: "isolation_not_slower_than_warm" };
  }
  return { mode: "warm_worker", reason: "clean_reset_proven_and_count_large" };
}

export async function benchmarkIsolation({ isolatedRuns = 3, warmObserves = 50 } = {}) {
  const isolatedDurations = [];
  const pids = [];
  for (let index = 0; index < isolatedRuns; index += 1) {
    const started = performance.now();
    const runner = await openHeadlessRunner();
    pids.push(runner.process.pid);
    try {
      await runner.initializeScenario(OBSERVE_SCENARIO);
      await runner.authenticate();
      await runner.observe({ light: false });
    } finally {
      await runner.stop();
    }
    isolatedDurations.push(performance.now() - started);
  }
  const deadPids = pids.filter((pid) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });

  const warm = await openHeadlessRunner();
  const warmPid = warm.process.pid;
  let warmMs = 0;
  try {
    await warm.initializeScenario(OBSERVE_SCENARIO);
    await warm.authenticate();
    const observeStarted = performance.now();
    for (let index = 0; index < warmObserves; index += 1) await warm.observe({ light: false });
    warmMs = performance.now() - observeStarted;
  } finally {
    await warm.stop();
  }
  let warmPidDead = false;
  try {
    process.kill(warmPid, 0);
  } catch {
    warmPidDead = true;
  }
  const isolatedColdStartMs = isolatedDurations.reduce((sum, value) => sum + value, 0) / isolatedDurations.length;
  const warmObserveMs = warmMs / Math.max(1, warmObserves);
  const policy = selectExecutionPolicy({
    heavyScenarioCount: isolatedRuns,
    isolatedColdStartMs,
    warmReloadMs: warmObserveMs,
    cleanResetProven: false,
  });
  return {
    isolated: {
      runs: isolatedRuns,
      coldStartMs: Number(isolatedColdStartMs.toFixed(2)),
      durationsMs: isolatedDurations.map((value) => Number(value.toFixed(2))),
      pids,
      allPidsDead: deadPids.length === pids.length,
    },
    warm: {
      observes: warmObserves,
      perObserveMs: Number(warmObserveMs.toFixed(3)),
      pid: warmPid,
      pidDead: warmPidDead,
      note: "hot observe loop only; a full save reload in the real window is not reproduced headlessly and counts as unproven",
    },
    cleanup: { pids: [...pids, warmPid], allPidsDead: deadPids.length === pids.length && warmPidDead },
    policy,
  };
}

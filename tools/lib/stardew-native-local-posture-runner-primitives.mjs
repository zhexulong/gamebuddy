import {
  NativeSmokeHarnessError,
  delay,
  observeFresh,
} from "./stardew-native-smoke-harness-v1.mjs";

/**
 * The two things every native-local runner repeats before it measures anything, in one place.
 *
 * <p>
 * WHY A MODULE AND NOT A COPY IN EACH RUNNER: `check-code-duplication` counted the guard block and the actionable-wait loop
 * as NEW clone groups when the posture runners were added (measured 2026-12-08: `83 tokens / 3 sites` and
 * `59 tokens / 3 sites`). The convention that a runner validates its own topology and waits for the pump's own gate is
 * right; writing it out again in every file is not, and a copy that drifts is exactly how one runner starts accepting a
 * config another refuses.
 * </p>
 *
 * <p>
 * NEITHER FUNCTION GRANTS ANYTHING. The guard re-states the fixture's own declarations (fixture enabled, no portfolio or
 * provisioning topology, the scenario this runner expects) and the wait re-reads the pump's `actionable` bit rather than
 * assuming it - the same two questions every runner asks, answered by the harness the same way.
 * </p>
 */

/** Fail unless the fixture config describes the isolated native-local world this runner measures. */
export function assertIsolatedNativeLocalFixture(config, expectedScenario) {
  if (config.NativeLocalPlayerFixture?.Enable !== true) throw new Error("native_local_fixture_not_enabled");
  if (
    config.Portfolio?.Enable === true ||
    config.HostAutomation?.Enable === true ||
    config.HostFarmhandProvisioning?.Enable === true ||
    config.FarmhandProvisioner?.Enable === true
  )
    throw new Error("native_local_fixture_topology_not_isolated");
  const scenario = config.NativeLocalPlayerFixture?.FixtureScenario ?? "";
  if (scenario !== expectedScenario)
    throw new Error(`native_local_fixture_invalid_scenario:${scenario}`);
  return scenario;
}

/**
 * Wait for a snapshot the pump itself calls actionable and idle.
 *
 * `actionable: false` is a world that is still loading, and dispatching into it measures the fixture's startup instead of the
 * action - so the runner waits rather than assuming, and reports the last thing it saw when the wait runs out.
 */
export async function waitForActionableSnapshot(client, timeoutMs, code = "native_local_actor_never_actionable") {
  const deadline = Date.now() + timeoutMs;
  let latest = await observeFresh(client);
  while (Date.now() < deadline) {
    if (latest?.actionable === true && latest.activeExecution == null) return latest;
    await delay(100);
    try {
      latest = await observeFresh(client);
    } catch (error) {
      if (!(error instanceof NativeSmokeHarnessError && error.code === "stale_native_snapshot")) throw error;
    }
  }
  throw new NativeSmokeHarnessError(
    `${code}:location=${typeof latest?.location === "string" ? latest.location : "unknown"};` +
      `actionable=${String(latest?.actionable)}`,
  );
}

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDirectory = dirname(fileURLToPath(import.meta.url));

type TargetFixtureResult = Readonly<{
  scenario: string;
  started?: boolean;
  waitOutcome?: Readonly<{ ok: boolean; message: string }>;
  secondWaitError?: string;
  live?: boolean;
  pushWhileLive?: boolean;
  pushAfterStop?: boolean;
  pushedPolicies?: readonly unknown[];
  activationBeforeLease?: number;
  activationAfterRelease?: number;
  activationCalls?: number;
  phaseWhileLive?: string;
  projectionMatched?: boolean;
  afterStopError?: string;
  materializerOptions?: unknown;
  runtimeShape?: Readonly<{ piSessionId: string; gameSessionId: string; hasEvidence: boolean }>;
  targetLaunchCwd?: string;
  stagedModFiles?: readonly string[];
  stagedManifest?: string;
  aiClientProfileExists?: boolean;
  calls: readonly string[];
  outcome?: string;
  errorMessage?: string;
}>;

function runTargetFixture(scenario: string): Promise<TargetFixtureResult> {
  const fixturePath = resolve(
    testDirectory,
    "player-launched-companion-target-operational-fixture-worker.test-support.js",
  );
  return new Promise<TargetFixtureResult>((resolveResult, rejectResult) => {
    const child = spawn(process.execPath, ["--experimental-test-module-mocks", fixturePath, scenario], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      rejectResult(new Error(`target_fixture_timeout:${scenario}`));
    }, 30_000);
    timeout.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      rejectResult(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        rejectResult(new Error(`target_fixture_exit_${String(code)}:${stderr || "<no stderr>"}`));
        return;
      }
      try {
        resolveResult(JSON.parse(output) as TargetFixtureResult);
      } catch {
        rejectResult(new Error(`target_fixture_output_invalid:${output || "<no output>"}`));
      }
    });
  });
}

test("player-launched target arms gate evidence, defers ingress, and exposes a narrow runtime only in operational-gate mode", async () => {
  const result = await runTargetFixture("operational");
  assert.equal(result.outcome, undefined, result.errorMessage);
  assert.equal(result.started, true);
  assert.equal(result.activationBeforeLease, 0);
  assert.deepEqual(result.runtimeShape, {
    piSessionId: "pi-session-fixture",
    gameSessionId: "game-session-fixture",
    hasEvidence: true,
  });
  assert.equal(result.activationAfterRelease, 1);
  assert.equal(result.projectionMatched, true);
  assert.equal(result.phaseWhileLive, "live");
  assert.equal(result.afterStopError, "player_launched_operational_runtime_unavailable");
  assert.deepEqual(result.materializerOptions, { gameOperationalGateNonceSha256: "a".repeat(64) });
  assert.deepEqual([...(result.stagedModFiles ?? [])].sort(), [
    "GameBuddy.Stardew.dll",
    "config.json",
    "manifest.json",
  ]);
  assert.match(result.stagedManifest ?? "", /"Version":"0.1.0"/u);
  assert.deepEqual(result.calls, [
    "activate",
    "dispatch:inspect the chest",
    "cancel",
    "evidence",
    "facade_close",
    "ai_stop",
  ]);
});

test("player-launched desktop path still activates ingress at attach and offers no operational runtime", async () => {
  const result = await runTargetFixture("desktop");
  assert.equal(result.outcome, undefined, result.errorMessage);
  assert.equal(result.started, true);
  assert.deepEqual(result.waitOutcome, {
    ok: false,
    message: "player_launched_operational_gate_unconfigured",
  });
  assert.equal(result.live, true);
  assert.equal(result.activationCalls, 1);
  assert.equal(result.materializerOptions, undefined);
  assert.equal(result.pushWhileLive, true);
  assert.deepEqual(result.pushedPolicies, [{ deniedActions: ["eat"], deniedActionFamilies: ["farming_crops"] }]);
  assert.equal(result.pushAfterStop, false);
});

test("player-launched target uses the registered installation when discovery requires a choice", async () => {
  const result = await runTargetFixture("registration-choice");
  assert.equal(result.outcome, undefined, result.errorMessage);
  assert.equal(result.started, true);
  assert.deepEqual(result.waitOutcome, { ok: true, message: "" });
  assert.equal(result.phaseWhileLive, "live");
  assert.ok(
    typeof result.targetLaunchCwd === "string" && result.targetLaunchCwd.endsWith("Stardew Valley"),
    `target launch cwd must come from the durable registration, got ${String(result.targetLaunchCwd)}`,
  );
});

test("player-launched operational wait rejects with the real activation failure and never fabricates a lease", async () => {
  const result = await runTargetFixture("activation-failure");
  assert.equal(result.outcome, undefined, result.errorMessage);
  assert.equal(result.started, true);
  assert.deepEqual(result.waitOutcome, { ok: false, message: "game_installation_not_found" });
  assert.equal(result.secondWaitError, "game_installation_not_found");
  assert.equal(result.activationCalls, 0);
  assert.deepEqual(result.materializerOptions, { gameOperationalGateNonceSha256: "a".repeat(64) });
  assert.equal(result.runtimeShape, undefined);
});

test("player-launched target refuses a staged package whose bytes do not match the published digests", async () => {
  const result = await runTargetFixture("staged-package-integrity-failure");
  assert.equal(result.outcome, undefined, result.errorMessage);
  assert.equal(result.started, true);
  assert.deepEqual(result.waitOutcome, { ok: false, message: "mod_deployment_incomplete" });
  assert.equal(result.stagedModFiles, undefined);
  assert.equal(result.aiClientProfileExists, false);
});

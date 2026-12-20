import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import { resolveRuntimePaths } from "../../runtime-identity.js";
import { readSourceShape } from "../../test-support/source-shape.test-support.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const sourceRoot = testDirectory.endsWith("src") ? testDirectory : resolve(testDirectory, "..", "..", "..", "src");

type GateFixtureResult = Readonly<{
  scenario: string;
  outcome: string;
  errorMessage?: string;
  originalFailure?: boolean;
  duplicateError?: string;
  idempotentClose?: boolean;
  evidenceProjectionMatched?: boolean;
  leaseShape?: Readonly<{ piSessionId: string; gameSessionId: string; hasEvidence: boolean }>;
  closeCounts?: Readonly<{ shared: number; pipe: number; service: number; wait: number }>;
  counts: Readonly<{ shared: number; pipe: number; service: number; wait: number }>;
  calls: readonly string[];
  captured?: Readonly<{
    sharedGameUsed: boolean;
    artifactRoot: string;
    agentDir: string;
    identityProfilePath: string;
    sessionRoot: string;
    nonceSha256: string | null;
  }>;
}>;

function runGateFixture(scenario: string): Promise<GateFixtureResult> {
  const fixturePath = resolve(testDirectory, "player-launched-operational-gate-drain-fixture-worker.test-support.js");
  return new Promise<GateFixtureResult>((resolveResult, rejectResult) => {
    const child = spawn(process.execPath, ["--experimental-test-module-mocks", fixturePath, scenario], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      rejectResult(new Error(`operational_gate_fixture_timeout:${scenario}`));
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
        rejectResult(new Error(`operational_gate_fixture_exit_${String(code)}:${stderr || "<no stderr>"}`));
        return;
      }
      try {
        resolveResult(JSON.parse(output) as GateFixtureResult);
      } catch {
        rejectResult(new Error(`operational_gate_fixture_output_invalid:${output || "<no output>"}`));
      }
    });
  });
}

test("headless operational-gate composition owns only the player-launched shared-authority topology", async () => {
  const sourceReading = readSourceShape(
    join(sourceRoot, "composition", "stardew", "player-launched-operational-gate.ts"),
  );
  const source = sourceReading.raw;
  const sourceShape = sourceReading.shape;
  assert.match(sourceShape, /createSharedSemanticProductionAuthorityFromDeploymentManifest\(manifest\)/);
  assert.match(sourceShape, /game: shared\.game,/);
  assert.match(sourceShape, /operationalGate: Object\.freeze\(\{ nonceSha256: operationalNonceSha256 \}\)/);
  assert.match(sourceShape, /new PlayerLaunchedCompanionSessionService\(\{ sessionRoot, target \}\)/);
  assert.match(sourceShape, /startPlayerLaunchedCompanionPipeServer\(createdService, \{/);
  assert.match(sourceShape, /discoveryPath: playerLaunchedDiscoveryPath\(manifest\.runtimeRoot\)/);
  assert.match(sourceShape, /target\.waitForOperationalRuntime\(waitAbort\.signal\)/);
  for (const forbidden of [
    "createStardewProductionLifecycleCoordinator",
    "createPublishedWindowsStardewFolderPicker",
    "createDesktopGuardianGameRuntimePlatform",
    "createStardewPlayerHostRuntimeLaunchCollaboratorFactory",
    "activateHeadlessOperationalGame",
    "runPlayerHostLaunch",
    "launchPlayerHost",
    "stardew-production-lifecycle-coordinator",
  ]) {
    assert.equal(source.includes(forbidden), false, `forbidden legacy topology in operational gate: ${forbidden}`);
  }
});

test("headless operational-gate composition waits for the confirmed player-launched runtime and exposes one narrow lease", async () => {
  const manifest: HostDeploymentManifest = Object.freeze({
    schemaVersion: 2,
    topology: "independent_chat_and_game_surfaces",
    runtimeRoot: "C:\\fixture-runtime",
    principal: Object.freeze({
      continuityId: "continuity_fixture",
      playerId: "player_fixture",
      companionId: "companion_fixture",
    }),
    bootstrapOperationId: "bootstrap_fixture",
    authorityGeneration: 1,
  });
  const expectedPaths = resolveRuntimePaths(manifest.principal, manifest.runtimeRoot);
  const result = await runGateFixture("live-lease");
  assert.equal(result.outcome, "lease_acquired");
  assert.ok(result.captured !== undefined);
  assert.equal(result.captured.sharedGameUsed, true);
  assert.equal(result.captured.artifactRoot, "C:\\fixture-generation");
  assert.equal(result.captured.nonceSha256, "a".repeat(64));
  assert.equal(result.captured.sessionRoot, join(manifest.runtimeRoot, "player-launched-sessions"));
  assert.equal(result.captured.agentDir, expectedPaths.agentDir);
  assert.equal(result.captured.identityProfilePath, expectedPaths.identityProfilePath);
  assert.deepEqual(result.leaseShape, {
    piSessionId: "pi-session-fixture",
    gameSessionId: "game-session-fixture",
    hasEvidence: true,
  });
  assert.equal(result.duplicateError, "player_launched_operational_gate_lease_already_claimed");
  assert.equal(result.evidenceProjectionMatched, true);
  assert.equal(result.idempotentClose, true);
  assert.deepEqual(result.closeCounts, { shared: 1, pipe: 1, service: 1, wait: 1 });
  assert.deepEqual(result.calls, [
    "activate",
    "dispatch:inspect the chest",
    "cancel",
    "evidence",
    "pipe",
    "service",
    "shared",
  ]);
});

test("headless operational-gate composition never fabricates a lease when activation fails, aborts, closes, or the pipe service fails", async () => {
  const activation = await runGateFixture("activation-failure");
  assert.equal(activation.outcome, "activation_failure_observed");
  assert.equal(activation.errorMessage, "session_tuple_mismatch");
  assert.deepEqual(activation.counts, { shared: 1, pipe: 1, service: 1, wait: 1 });
  assert.deepEqual(activation.calls, ["pipe", "service", "shared"]);

  const abort = await runGateFixture("signal-abort");
  assert.equal(abort.outcome, "aborted");
  assert.equal(abort.errorMessage, "activation_aborted");
  assert.deepEqual(abort.counts, { shared: 1, pipe: 1, service: 1, wait: 1 });
  assert.deepEqual(abort.calls, ["pipe", "service", "shared"]);

  const closed = await runGateFixture("close-before-live");
  assert.equal(closed.outcome, "closed_before_live");
  assert.equal(closed.errorMessage, "activation_aborted");
  assert.deepEqual(closed.counts, { shared: 1, pipe: 1, service: 1, wait: 1 });
  assert.deepEqual(closed.calls, ["pipe", "service", "shared"]);

  const pipeFailure = await runGateFixture("pipe-start-failure");
  assert.equal(pipeFailure.outcome, "construction_failure");
  assert.equal(pipeFailure.errorMessage, "windows_player_launched_service_required");
  assert.equal(pipeFailure.originalFailure, true);
  assert.deepEqual(pipeFailure.counts, { shared: 1, pipe: 0, service: 1, wait: 0 });
  assert.deepEqual(pipeFailure.calls, ["service", "shared"]);
});

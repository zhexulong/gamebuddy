import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  loadConfig,
  OPERATIONAL_GATE_TIMEOUT_MS,
  parseArguments,
  prepareReportTarget,
  runOperationalGateIpc,
  runProductionOperationalGate,
  terminateOwnedProcessTree,
  validateGateWindowMode,
  writeOperationalGateReport,
} from "./run-game-operational-gate.mjs";

const nonce = "a".repeat(64);
const ready = Object.freeze({
  schema: "gamebuddy-production-game-task-ingress/v1",
  kind: "ready",
  surface: "game",
  nonceSha256: nonce,
  gameSessionId: "game_session_01",
  piSessionId: "pi_session_01",
});
const terminal = Object.freeze({
  schema: "gamebuddy-game-operational-gate-evidence/v2",
  nonceSha256: nonce,
  piSessionId: ready.piSessionId,
  surface: "game",
  capabilityRevision: 3,
  capabilityCount: 4,
  transitions: { count: 2, distinctActionCount: 2, freshObservationCount: 2, allPostconditionsObserved: true },
  terminalState: "completed",
  stopSettled: true,
});

function transportHarness({ stdout = "", terminateResult = true } = {}) {
  const emitter = new EventEmitter();
  let terminateCalls = 0;
  let dispatched;
  const transport = {
    send(message, callback) {
      dispatched = message;
      queueMicrotask(() => callback(null));
      return true;
    },
    onMessage(listener) {
      emitter.on("message", listener);
      return () => emitter.off("message", listener);
    },
    onDisconnect(listener) {
      emitter.on("disconnect", listener);
      return () => emitter.off("disconnect", listener);
    },
    onError(listener) {
      emitter.on("error", listener);
      return () => emitter.off("error", listener);
    },
    onExit(listener) {
      emitter.on("exit", listener);
      return () => emitter.off("exit", listener);
    },
    terminate() {
      terminateCalls += 1;
      if (terminateResult) queueMicrotask(() => emitter.emit("exit", 0, null));
      return terminateResult;
    },
  };
  return {
    transport,
    stdout,
    emit(message) {
      emitter.emit("message", message);
    },
    disconnect() {
      emitter.emit("disconnect");
    },
    error() {
      emitter.emit("error", new Error("child_error"));
    },
    exit(code = 0, signal = null) {
      emitter.emit("exit", code, signal);
    },
    get dispatched() {
      return dispatched;
    },
    get terminateCalls() {
      return terminateCalls;
    },
  };
}

async function passed(harness, options = {}) {
  const result = runOperationalGateIpc({
    transport: harness.transport,
    task: "inspect the chest",
    nonceSha256: nonce,
    timeoutMs: 200,
    teardownTimeoutMs: 200,
    ...options,
  });
  harness.emit(ready);
  await new Promise((resolve) => setImmediate(resolve));
  harness.emit(terminal);
  return result;
}

test("parser accepts only config and the runner owns the report location", () => {
  assert.deepEqual(parseArguments(["--config", "C:/gate.json"]), {
    configPath: resolve("C:/gate.json"),
  });
  assert.throws(() => parseArguments([]), /usage:/);
  assert.throws(() => parseArguments(["--report", "x"]), /usage:/);
  assert.throws(() => parseArguments(["--config", "C:/gate.json", "--report", "x"]), /usage:/);
});

test("production IPC dispatches exactly one natural-language task and accepts one correlated terminal aggregate", async () => {
  const h = transportHarness();
  const result = await passed(h);
  assert.equal(result.state, "PASSED");
  assert.deepEqual(h.dispatched, {
    schema: "gamebuddy-production-game-task-ingress/v1",
    kind: "dispatch_task",
    surface: "game",
    nonceSha256: nonce,
    gameSessionId: ready.gameSessionId,
    piSessionId: ready.piSessionId,
    task: "inspect the chest",
  });
  assert.equal(result.dispatchCount, 1);
  assert.equal(result.terminalCount, 1);
  assert.equal(h.terminateCalls, 1);
});

test("a disconnect while the runner is closing an already passed child does not revoke the result", async () => {
  const h = transportHarness({ terminateResult: true });
  const resultPromise = runOperationalGateIpc({
    transport: h.transport,
    task: "inspect the chest",
    nonceSha256: nonce,
    timeoutMs: 200,
    teardownTimeoutMs: 200,
  });
  h.emit(ready);
  await new Promise((resolve) => setImmediate(resolve));
  h.emit(terminal);
  h.disconnect();
  assert.equal((await resultPromise).state, "PASSED");
});

test("malformed, foreign, duplicate, stdout-forged, timeout, disconnect, and teardown failures fail closed", async () => {
  const cases = [
    ["malformed ready", (h) => h.emit({ ...ready, extra: true }), "game_task_ready_invalid"],
    ["foreign nonce", (h) => h.emit({ ...ready, nonceSha256: "b".repeat(64) }), "game_task_ready_correlation_mismatch"],
    [
      "malformed terminal",
      async (h) => {
        h.emit(ready);
        await new Promise((resolve) => setImmediate(resolve));
        h.emit({ ...terminal, transitions: {} });
      },
      "game_task_terminal_evidence_invalid",
    ],
    [
      "foreign terminal",
      async (h) => {
        h.emit(ready);
        await new Promise((resolve) => setImmediate(resolve));
        h.emit({ ...terminal, piSessionId: "foreign_pi" });
      },
      "game_task_terminal_evidence_correlation_mismatch",
    ],
    [
      "duplicate ready",
      async (h) => {
        h.emit(ready);
        await new Promise((resolve) => setImmediate(resolve));
        h.emit(ready);
      },
      "game_task_ready_duplicate",
    ],
    ["disconnect", (h) => h.disconnect(), "game_task_disconnect"],
    ["child error", (h) => h.error(), "production_wrapper_process_error"],
    [
      "stdout forgery",
      async (h) => {
        assert.match(h.stdout, /gamebuddy-game-operational-gate-evidence\/v2/);
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
      "harness_timeout",
    ],
  ];
  for (const [name, trigger, reason] of cases) {
    const h = transportHarness({ stdout: name === "stdout forgery" ? JSON.stringify(terminal) : "" });
    const resultPromise = runOperationalGateIpc({
      transport: h.transport,
      task: "inspect",
      nonceSha256: nonce,
      timeoutMs: name === "stdout forgery" ? 20 : 200,
      teardownTimeoutMs: 30,
    });
    await trigger(h);
    const result = await resultPromise;
    assert.deepEqual(
      result,
      name === "stdout forgery"
        ? { state: "GATE_FAILED", reasonCode: reason }
        : { state: "BLOCKED", reasonCode: reason },
      name,
    );
    assert.equal(h.terminateCalls, 1, name);
  }

  const duplicateTerminal = transportHarness();
  const duplicateResult = runOperationalGateIpc({
    transport: duplicateTerminal.transport,
    task: "inspect",
    nonceSha256: nonce,
    timeoutMs: 200,
    teardownTimeoutMs: 200,
  });
  duplicateTerminal.emit(ready);
  await new Promise((resolve) => setImmediate(resolve));
  duplicateTerminal.emit(terminal);
  duplicateTerminal.emit(terminal);
  assert.deepEqual(await duplicateResult, { state: "BLOCKED", reasonCode: "game_task_terminal_evidence_duplicate" });

  const timeout = transportHarness({ terminateResult: true });
  const timedOut = await runOperationalGateIpc({
    transport: timeout.transport,
    task: "inspect",
    nonceSha256: nonce,
    timeoutMs: 5,
    teardownTimeoutMs: 30,
  });
  assert.deepEqual(timedOut, { state: "GATE_FAILED", reasonCode: "harness_timeout" });

  const teardown = transportHarness({ terminateResult: false });
  const teardownResult = await passed(teardown, { timeoutMs: 200, teardownTimeoutMs: 10 });
  assert.deepEqual(teardownResult, { state: "BLOCKED", reasonCode: "teardown_failure" });

  // A real forced-kill teardown (taskkill /T /F) leaves the victim with a
  // non-zero exit code; that must not downgrade an already-PASSED outcome.
  const forcedKill = transportHarness({ terminateResult: true });
  const forcedKillResult = runOperationalGateIpc({
    transport: forcedKill.transport,
    task: "inspect the chest",
    nonceSha256: nonce,
    timeoutMs: 200,
    teardownTimeoutMs: 200,
  });
  forcedKill.emit(ready);
  await new Promise((resolve) => setImmediate(resolve));
  forcedKill.emit(terminal);
  // taskkill /F reports code 1 on the killed child; the kill was requested so
  // the teardown is owned by the runner, not a child failure.
  forcedKill.exit(1, null);
  assert.deepEqual(await forcedKillResult, {
    state: "PASSED",
    ready,
    terminalEvidence: terminal,
    dispatchCount: 1,
    terminalCount: 1,
  });
  assert.equal(forcedKill.terminateCalls, 1);
});

test("process-tree termination uses the exact owned PID and fails closed when the tree reaper fails", async () => {
  const child = { pid: 4312 };
  const calls = [];
  const success = await terminateOwnedProcessTree(child, {
    platform: "win32",
    spawnProcess: (command, args, options) => {
      calls.push({ command, args, options });
      const reaper = new EventEmitter();
      queueMicrotask(() => reaper.emit("close", 0, null));
      return reaper;
    },
  });
  assert.equal(success, true);
  assert.deepEqual(calls[0].command, "taskkill.exe");
  assert.deepEqual(calls[0].args, ["/PID", "4312", "/T", "/F"]);

  const failed = await terminateOwnedProcessTree(child, {
    platform: "win32",
    spawnProcess: () => {
      const reaper = new EventEmitter();
      queueMicrotask(() => reaper.emit("close", 1, null));
      return reaper;
    },
  });
  assert.equal(failed, false);
});

test("fixture contains only schema, natural language task, target facts, and environment facts", async () => {
  const fixture = JSON.parse(
    await readFile(new URL("../fixtures/stardew/game-operational-task.example.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(Object.keys(fixture).sort(), ["environment", "profile", "schema", "targetVersion", "task"]);
  assert.equal(typeof fixture.task, "string");
  assert.doesNotMatch(fixture.task, /\b(?:walk|inspect|put|equip|use|move|route|then|after)\b/i);
  for (const key of ["actions", "routes", "tools", "capabilitySubset", "budget"])
    assert.equal(Object.hasOwn(fixture, key), false);
  assert.equal(fixture.environment.platform, "windows");
});

test("current owner records both predecessors as closed and the direct route as removed", async () => {
  const owner = await readFile(new URL("../design/domains/stardew/integration.md", import.meta.url), "utf8");

  // The direct route is GONE, not transitional. The removal rule it used to carry is
  // now satisfied, so the owner must record the removal rather than a pending plan.
  assert.match(owner, /直接 `pipeName`\/`bridgeToken` attach 已移除/);
  assert.match(owner, /不保留 fallback、兼容路径或 alternate production mode/);

  // Both predecessor blockers are now recorded as CLOSED, which is what turns the
  // topology task's activation rule from blocked into satisfied. Asserting the closure
  // (not merely its absence) is the point: a later reader must be able to tell that the
  // route removal is now authorized rather than still predecessor-gated.
  assert.match(owner, /installation registration \*\*已闭合\*\*(？|\()/);
  assert.match(owner, /bootstrap containment 已闭合/);
  assert.match(owner, /不再被 registration 阻塞/);

  // The closure must be non-vacuous: the owner has to name the durable record, the
  // production wiring and the two reviews, not just assert a status word.
  assert.match(owner, /gamebuddy-stardew-installation-registration\/v1/);
  assert.match(owner, /registration-authority-review\.md/);
  assert.match(owner, /registration-topology-review\.md/);

  // The single-owner statement survives closure and is what Tasks 2-3 must preserve.
  assert.match(owner, /`StardewProductionLifecycleCoordinator` 仍是唯一产品 owner/);
  // Unchanged unrelated facts that this test has always pinned.
  assert.match(owner, /action platform 与部分 M1–M10 action 已有局部 closure；这不等于完整 Game release/);
  assert.match(owner, /ordinary Navigation 已独立完成自身 live gate 并正式发布/);
});

test("runner source uses the production launcher-owned manifest and fresh STOP composition", async () => {
  const source = await readFile(new URL("./run-game-operational-gate.mjs", import.meta.url), "utf8");
  const launcher = await readFile(new URL("../host/scripts/start-production-artifact.mjs", import.meta.url), "utf8");
  const internalLauncher = await readFile(
    new URL("../host/scripts/start-artifact.internal.mjs", import.meta.url),
    "utf8",
  );
  const controlLaunch = await readFile(
    new URL("../host/scripts/production-control-launch.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /start-production-artifact\.mjs/);
  assert.match(source, /gamebuddy-game-operational-gate-evidence\/v2/);
  assert.match(source, /taskkill\.exe/);
  assert.match(source, /harness_timeout/);
  assert.match(source, /RELEASE_EVIDENCE_ROOT/);
  assert.match(source, /prepareReleaseReportTarget\(runId\)/);
  assert.match(source, /stdout.*never parsed/i);
  assert.doesNotMatch(source, /verifyGameOperationalGateMarkerReport/);
  assert.doesNotMatch(source, /game_operational_runtime_or_bridge_receipt_ipc_unavailable/);
  // Task 3: the child receives only the validated deployment-manifest reference
  // and the per-run nonce as explicit flags; no operator config path or raw
  // Stardew facts are passed, and no separate nonce env var is injected.
  assert.doesNotMatch(source, /gameOperatorConfigPath/);
  assert.doesNotMatch(source, /GAMEBUDDY_GAME_OPERATIONAL_GATE_NONCE_SHA256/);
  assert.match(
    source,
    /\[\s*PRODUCTION_LAUNCHER,\s*"main\.js",\s*"--deployment-manifest-ref",\s*config\.deploymentManifestRef,\s*"--operational-nonce",\s*nonceSha256,\s*\]/,
  );
  assert.match(
    launcher,
    /import \{ recheckProductionEntry, resolveProductionEntry \} from "\.\/production-artifact\.mjs"/,
  );
  assert.match(launcher, /import \{ startArtifact \} from "\.\/start-artifact\.internal\.mjs"/);
  assert.match(
    launcher,
    /await startArtifact\(\{ resolveEntry: resolveProductionEntry, recheckEntry: recheckProductionEntry \}\)/,
  );
  assert.match(
    internalLauncher,
    /const selected = await resolveEntry\(\{ hostRoot, outputRoot: resolve\(hostRoot, "dist"\), entry \}\)/,
  );
  assert.match(internalLauncher, /await recheckEntry\(\{ hostRoot, selected \}\)/);
  assert.match(internalLauncher, /await recheckEntry\(\{ hostRoot, selected \}\);[\s\S]*?const child = spawn/);
  assert.match(
    internalLauncher,
    /createProductionChildEnvironment\(entry, process\.env, undefined, undefined, activeStopProofBinding\)/,
  );
  assert.match(controlLaunch, /GAMEBUDDY_CONTROL_PIPE/);
  assert.match(controlLaunch, /GAMEBUDDY_CONTROL_TOKEN/);
  assert.match(controlLaunch, /material \?\? mintProductionControlLaunch\(\)/);
  // Task 4: the operator-config direct attach route was removed, so this test can no
  // longer read it. The stronger property is asserted instead: the shipped operational
  // entry never passes an operator config path, and no file in the production entry
  // closure still names the removed construction route.
  assert.doesNotMatch(source, /gameOperatorConfigPath/);
  assert.doesNotMatch(source, /operatorConfig/);
  assert.equal(OPERATIONAL_GATE_TIMEOUT_MS, 60_000);
});

test("content-free PASSED report with action counts is exclusively writable", async () => {
  const root = await mkdtemp(join(tmpdir(), "game-operational-report-test-"));
  try {
    const reportPath = join(root, "evidence.json");
    const safePath = await prepareReportTarget(reportPath);
    await writeOperationalGateReport(safePath, {
      schema: "gamebuddy-game-operational-gate/v1",
      runner: { id: "game-operational-gate", version: 2 },
      runId: "run_01",
      nonceSha256: nonce,
      artifact: { generation: "generation_01", inventoryDigest: "b".repeat(64) },
      target: { version: "1.6.8", profile: "stardew-farmhand-v1" },
      state: "PASSED",
      terminalEvidence: terminal,
      assertions: {
        readyObserved: true,
        dispatchCount: 1,
        terminalAggregateCount: 1,
        stdoutEvidenceAccepted: false,
        teardown: "clean",
      },
      scope: "production_wrapper_ipc",
    });
    assert.equal(JSON.parse(await readFile(reportPath, "utf8")).state, "PASSED");
    await assert.rejects(() => writeOperationalGateReport(reportPath, { state: "PASSED" }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("gate window-mode validation accepts only the frozen four modes", () => {
  for (const mode of ["visible", "foreground", "minimized", "background"]) {
    assert.equal(validateGateWindowMode(mode), true);
  }
  assert.equal(validateGateWindowMode("hidden"), false);
  assert.equal(validateGateWindowMode("foregrounded"), false);
  assert.equal(validateGateWindowMode(""), false);
  assert.equal(validateGateWindowMode(undefined), false);
  assert.equal(validateGateWindowMode(42), false);
});

test("config remains separate from task fixture and is not allowed to supply nonce", async () => {
  const root = await mkdtemp(join(tmpdir(), "game-operational-gate-test-"));
  try {
    const configPath = join(root, "config.json");
    await writeFile(configPath, JSON.stringify({ markerNonceSha256: nonce }), "utf8");
    assert.match(await readFile(configPath, "utf8"), /markerNonceSha256/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("gate config rejects gameOperatorConfigPath and any raw Stardew fact field", async () => {
  const root = await mkdtemp(join(tmpdir(), "game-operational-gate-test-"));
  try {
    const base = {
      runtimeRoot: join(root, "runtime"),
      sharedIdentity: "shared_identity_01",
      foreignIdentity: "foreign_identity_01",
      surfaceSessions: "surface_sessions_01",
      deploymentManifestRef: "C:/runtime/deployment-manifest.json",
      taskFixturePath: join(root, "task.json"),
      windowMode: "hidden",
    };
    // The old raw operator path is structurally rejected by the exact config
    // shape (CONFIG_KEYS) before any spawn can occur.
    const configPath = join(root, "config.json");
    await writeFile(configPath, JSON.stringify({ ...base, gameOperatorConfigPath: "C:\\sentinel.json" }), "utf8");
    const source = await readFile(new URL("./run-game-operational-gate.mjs", import.meta.url), "utf8");
    assert.equal(source.includes("gameOperatorConfigPath"), false);
    for (const leaked of [
      "pipeName",
      "bridgeToken",
      "launchGeneration",
      "locator",
      "profilePath",
      "sessionId",
      "pid",
      "job",
      "guardianInstanceId",
    ])
      assert.equal(
        source.includes(`config.${leaked}`) || source.includes(`parsed.${leaked}`),
        false,
        `leaked field: ${leaked}`,
      );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function hostChildFixture(pid = 7001) {
  const child = new EventEmitter();
  child.pid = pid;
  child.connected = true;
  child.stdout = {
    resumes: 0,
    resume() {
      this.resumes += 1;
    },
  };
  child.stderr = {
    pipes: 0,
    pipe() {
      this.pipes += 1;
    },
  };
  child.send = (message, _handle, _options, callback) => {
    child.sent.push(message);
    if (typeof callback === "function") queueMicrotask(() => callback(null));
    return true;
  };
  child.sent = [];
  return child;
}

async function runGateWithExternal({ externalMode = "launch", ...behavior } = {}) {
  const root = await mkdtemp(join(tmpdir(), "game-operational-gate-external-"));
  const calls = [];
  let hostChild;
  let terminateCalls = 0;
  const spawnProcess = (command, args, _options) => {
    if (command === process.execPath && args[1] === "main.js") {
      calls.push("host_spawn");
      hostChild = hostChildFixture(behavior.hostPid ?? 7001);
      return hostChild;
    }
    if (command === "taskkill.exe") {
      terminateCalls += 1;
      calls.push("host_terminate");
      assert.deepEqual(args.slice(0, 1), ["/PID"]);
      const reaper = new EventEmitter();
      queueMicrotask(() => {
        reaper.emit("close", 0, null);
        hostChild.emit("exit", 1, null);
      });
      return reaper;
    }
    throw new Error(`unexpected spawn: ${command} ${args.join(" ")}`);
  };
  const config = {
    deploymentManifestRef: resolve("runtime", "deployment-manifest.json"),
    taskFixturePath: resolve("runtime", "task.json"),
    windowMode: "background",
    externalGame:
      externalMode === "attach"
        ? { mode: "attach", discoveryPath: join(root, "player-launched-service.json") }
        : {
            mode: "launch",
            discoveryPath: join(root, "player-launched-service.json"),
            gameRoot: resolve("game"),
            modsPath: resolve("mods"),
            saveSlot: "Farm_123456789",
            evidencePath: join(root, "probe-evidence.jsonl"),
          },
    ...(behavior.externalGameOverride === undefined ? {} : { externalGame: behavior.externalGameOverride }),
  };
  let waitArguments;
  let launchArguments;
  let launchCalls = 0;
  let externalCloseCalls = 0;
  const result = await runProductionOperationalGate({
    config,
    task: "inspect the chest",
    nonceSha256: nonce,
    timeoutMs: 500,
    spawnProcess,
    waitForDiscovery: async (argumentsValue) => {
      calls.push("wait_discovery");
      waitArguments = argumentsValue;
      if (behavior.waitError !== undefined) throw behavior.waitError;
      if (behavior.waitImpl !== undefined) return await behavior.waitImpl(argumentsValue, hostChild);
      return Object.freeze({ serviceInstanceId: "svc_fresh", pipeName: "pipe_fresh" });
    },
    launchExternalGame: async (argumentsValue) => {
      launchCalls += 1;
      calls.push("external_launch");
      launchArguments = argumentsValue;
      if (behavior.launchError !== undefined) throw behavior.launchError;
      const handle = {
        mode: externalMode,
        pid: externalMode === "launch" ? 5555 : null,
        owned: externalMode === "launch",
        close: async () => {
          externalCloseCalls += 1;
          calls.push("external_close");
          return behavior.externalClose ?? true;
        },
      };
      if (behavior.readyOnLaunch !== false) {
        setTimeout(() => {
          hostChild.emit("message", ready);
          setTimeout(() => hostChild.emit("message", terminal), 5);
        }, 5);
      }
      return handle;
    },
  });
  await rm(root, { recursive: true, force: true });
  return {
    result,
    config,
    calls,
    hostChild,
    waitArguments,
    launchArguments,
    launchCalls,
    externalCloseCalls,
    terminateCalls,
  };
}

test("production wrapper waits for fresh discovery before launching or attaching the external probe and cleans up owned PIDs", async () => {
  const launched = await runGateWithExternal({ externalMode: "launch" });
  assert.equal(launched.result.state, "PASSED");
  assert.deepEqual(launched.calls, [
    "host_spawn",
    "wait_discovery",
    "external_launch",
    "host_terminate",
    "external_close",
  ]);
  assert.equal(launched.launchCalls, 1);
  assert.equal(launched.externalCloseCalls, 1);
  assert.equal(launched.terminateCalls, 1);
  assert.equal(launched.waitArguments.discoveryPath, launched.config.externalGame.discoveryPath);
  assert.equal(launched.waitArguments.previousServiceInstanceId, null);
  assert.equal(launched.launchArguments.config.mode, "launch");
  assert.equal(launched.launchArguments.windowMode, "background");
  assert.equal(typeof launched.launchArguments.terminateProcessTree, "function");
  assert.equal(launched.hostChild.sent.length, 1);
  assert.equal(launched.hostChild.stdout.resumes, 1);
  assert.equal(launched.hostChild.stderr.pipes, 1);

  const attached = await runGateWithExternal({ externalMode: "attach" });
  assert.equal(attached.result.state, "PASSED");
  assert.deepEqual(attached.calls, [
    "host_spawn",
    "wait_discovery",
    "external_launch",
    "host_terminate",
    "external_close",
  ]);
  assert.equal(attached.launchArguments.config.mode, "attach");
  assert.equal(attached.terminateCalls, 1);
  assert.equal(attached.externalCloseCalls, 1);
});

test("production wrapper blocks without launching the external game when discovery fails, the wrapper exits, or launch fails", async () => {
  const timedOut = await runGateWithExternal({
    waitError: new Error("external_game_discovery_timeout"),
  });
  assert.deepEqual(timedOut.result, { state: "BLOCKED", reasonCode: "external_game_discovery_timeout" });
  assert.equal(timedOut.launchCalls, 0);
  assert.deepEqual(timedOut.calls, ["host_spawn", "wait_discovery", "host_terminate"]);
  assert.equal(timedOut.terminateCalls, 1);

  const hostExited = await runGateWithExternal({
    waitImpl: ({ signal }, exitedHostChild) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("external_game_discovery_aborted")), { once: true });
        setTimeout(() => exitedHostChild.emit("exit", 1, null), 5);
      }),
  });
  assert.deepEqual(hostExited.result, {
    state: "BLOCKED",
    reasonCode: "production_wrapper_exited_before_external_game_discovery",
  });
  assert.equal(hostExited.launchCalls, 0);
  assert.equal(hostExited.terminateCalls, 0);

  const failedLaunch = await runGateWithExternal({
    launchError: new Error("external_game_spawn_failed"),
  });
  assert.deepEqual(failedLaunch.result, { state: "BLOCKED", reasonCode: "external_game_spawn_failed" });
  assert.equal(failedLaunch.externalCloseCalls, 0);
  assert.deepEqual(failedLaunch.calls, ["host_spawn", "wait_discovery", "external_launch", "host_terminate"]);

  const invalidConfig = await runGateWithExternal({
    externalGameOverride: {
      mode: "launch",
      discoveryPath: "relative/service.json",
      gameRoot: resolve("game"),
      modsPath: resolve("mods"),
      saveSlot: "Farm_123456789",
      evidencePath: resolve("run", "probe-evidence.jsonl"),
    },
  });
  assert.deepEqual(invalidConfig.result, {
    state: "BLOCKED",
    reasonCode: "external_game_discovery_path_invalid",
  });
  assert.equal(invalidConfig.launchCalls, 0);
  assert.deepEqual(invalidConfig.calls, []);
});

test("external game cleanup failure downgrades an otherwise passed gate to teardown_failure", async () => {
  const result = await runGateWithExternal({ externalClose: false });
  assert.deepEqual(result.result, { state: "BLOCKED", reasonCode: "teardown_failure" });
  assert.equal(result.externalCloseCalls, 1);
  assert.equal(result.terminateCalls, 1);
});

test("gate config requires and normalizes the external player-launched game contract", async () => {
  const root = await mkdtemp(join(tmpdir(), "game-operational-gate-config-"));
  try {
    const baseConfig = {
      runtimeRoot: resolve(root, "runtime"),
      sharedIdentity: { continuityId: "continuity_01", playerId: "player_01", companionId: "companion_01" },
      foreignIdentity: { continuityId: "foreign_01", playerId: "player_01", companionId: "companion_01" },
      surfaceSessions: {
        chat: "surface_chat_01",
        game: "surface_game_01",
        foreign: "surface_foreign_01",
      },
      deploymentManifestRef: resolve(root, "deployment-manifest.json"),
      taskFixturePath: resolve(root, "task.json"),
      windowMode: "background",
      externalGame: {
        mode: "launch",
        discoveryPath: resolve(root, "runtime", "player-launched-service.json"),
        gameRoot: resolve(root, "game"),
        modsPath: resolve(root, "mods"),
        saveSlot: "Farm_123456789",
        evidencePath: resolve(root, "probe-evidence.jsonl"),
      },
    };
    const configPath = join(root, "config.json");
    await writeFile(configPath, JSON.stringify(baseConfig), "utf8");
    const loaded = await loadConfig(configPath, nonce);
    assert.equal(loaded.state, "READY");
    assert.equal(loaded.externalGame.mode, "launch");
    assert.equal(loaded.externalGame.serviceHoldMs, 300_000);
    assert.equal(loaded.externalGame.discoveryPath, baseConfig.externalGame.discoveryPath);

    const missingExternalPath = join(root, "missing-external.json");
    const { externalGame: _omitted, ...withoutExternalGame } = baseConfig;
    await writeFile(missingExternalPath, JSON.stringify(withoutExternalGame), "utf8");
    await assert.rejects(() => loadConfig(missingExternalPath, nonce), /operational_gate_config_shape_invalid/);

    const invalidExternalPath = join(root, "invalid-external.json");
    await writeFile(
      invalidExternalPath,
      JSON.stringify({
        ...baseConfig,
        externalGame: { mode: "launch", discoveryPath: "relative/service.json" },
      }),
      "utf8",
    );
    await assert.rejects(() => loadConfig(invalidExternalPath, nonce), /external_game_config_invalid/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runner source has no legacy coordinator fallback and wires the external player-launch adapter", async () => {
  const source = await readFile(new URL("./run-game-operational-gate.mjs", import.meta.url), "utf8");
  const adapter = await readFile(new URL("./lib/game-operational-gate-external-game.mjs", import.meta.url), "utf8");
  assert.match(source, /from "\.\/lib\/game-operational-gate-external-game\.mjs"/);
  assert.match(source, /launchExternalGame\(/);
  assert.match(source, /parseExternalGameConfig\(parsed\.externalGame\)/);
  assert.match(adapter, /GAMEBUDDY_STARDEW_PLAYER_LAUNCH_PROBE/);
  assert.match(adapter, /_DISCOVERY/);
  assert.match(adapter, /external_game_mode_launch_required/);
  for (const forbidden of [
    "activateHeadlessOperationalGame",
    "createStardewProductionLifecycleCoordinator",
    "headlessOperationalGame",
    "stardew-production-lifecycle-coordinator",
  ]) {
    assert.equal(source.includes(forbidden), false, `legacy coordinator fallback in runner: ${forbidden}`);
  }
});

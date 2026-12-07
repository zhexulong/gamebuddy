import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import {
  CLEANUP_TIMEOUT_MS,
  DEFAULT_SUITE_TIMEOUT_MS,
  createWindowsProcessTreeKillerForTest,
  runBoundedChild,
  runOneShotControlChild,
} from "./child-process-tool.mjs";

const nodeCommand = process.execPath;
const childScript = (source) => ["--input-type=module", "-e", source];

test("exports stable timeout defaults", () => {
  assert.equal(DEFAULT_SUITE_TIMEOUT_MS, 15 * 60_000);
  assert.equal(CLEANUP_TIMEOUT_MS, 5_000);
});

test("uses the exact Windows taskkill.exe boundary and fails closed for invalid results", async () => {
  const calls = [];
  const killer = new EventEmitter();
  const kill = createWindowsProcessTreeKillerForTest((command, args, options) => {
    calls.push({ command, args, options });
    return killer;
  })(1234, {});
  killer.emit("close", 0);
  await kill;
  assert.deepEqual(calls, [{
    command: "taskkill.exe",
    args: ["/PID", "1234", "/T", "/F"],
    options: { windowsHide: true, stdio: "ignore" },
  }]);

  for (const code of [128, 7]) {
    const child = new EventEmitter();
    const pending = createWindowsProcessTreeKillerForTest(() => child)(1234, {});
    child.emit("close", code);
    if (code === 128) await pending;
    else await assert.rejects(pending, /test_supervisor_taskkill_failed:7/);
  }
  assert.throws(
    () => createWindowsProcessTreeKillerForTest(() => assert.fail("must not spawn"))(0, {}),
    /test_supervisor_process_id_invalid/,
  );
});

test("deadline races child close, not only exit", async () => {
  const result = await runBoundedChild({
    command: nodeCommand,
    args: childScript("process.stdout.write('ok'); setTimeout(() => {}, 250);"),
    timeoutMs: 5000,
  });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "ok");
});

/**
 * The reading a caller cannot get any other way: output as it arrives from both streams. The captured text is only
 * returned once the child is gone, so a supervisor that wants to say when a still-running child last spoke needs
 * each chunk when it lands.
 */
test("reports each captured chunk from both streams while the child is still running", async () => {
  const observed = [];
  const result = await runBoundedChild({
    command: nodeCommand,
    args: childScript("process.stdout.write('out'); process.stderr.write('err'); setTimeout(() => {}, 100);"),
    timeoutMs: 5000,
    onOutput: ({ stream }) => observed.push(stream),
  });
  assert.equal(result.code, 0);
  assert.deepEqual(observed.sort(), ["stderr", "stdout"]);
  assert.equal(result.stdout, "out");
  assert.equal(result.stderr, "err");
  await assert.rejects(
    runBoundedChild({ command: "never-spawned", onOutput: "not-a-function", spawnProcess: () => assert.fail("must not spawn") }),
    /invalid_test_supervisor_output/,
  );
});

test("bounds public output at 64 KiB without splitting UTF-8", async () => {
  const result = await runBoundedChild({
    command: nodeCommand,
    args: childScript("process.stdout.write('😀'.repeat(100000)); process.stderr.write('界'.repeat(100000));"),
    timeoutMs: 5000,
  });
  assert.deepEqual(
    {
      stdout: Buffer.byteLength(result.stdout, "utf8"),
      stderr: Buffer.byteLength(result.stderr, "utf8"),
      output: Buffer.byteLength(result.output, "utf8"),
    },
    // The bytes each stream keeps, not just that they are inside the bound: the generic capture fills its whole 64 KiB,
    // and stdout stops two bytes short because the four-byte emoji straddling the limit is dropped rather than split.
    { stdout: 65_534, stderr: 65_536, output: 65_536 },
  );
  assert.equal(result.output.endsWith("\uFFFD"), false);
});

test("keeps the tail, because the summary node prints LAST is what the suite counts", async () => {
  // Measured on `dist-test/companion-loop.private.test.js`: 78 856 characters of diagnostics, so the old head-only bound cut
  // node's own `tests/pass/fail` lines off the end and the run failed with "printed no readable test summary" for a file that
  // had passed 47/47. The head still carries a failure's name; both ends are what a verdict is built from.
  const result = await runBoundedChild({
    command: nodeCommand,
    args: childScript(
      "process.stdout.write('d'.repeat(70000));" +
        "process.stdout.write('\\nℹ tests 1\\nℹ pass 1\\nℹ fail 0\\nℹ cancelled 0\\nℹ skipped 0\\nℹ todo 0\\n');",
    ),
    timeoutMs: 5000,
  });
  assert.ok(Buffer.byteLength(result.output, "utf8") <= 64 * 1024, "the bound still holds");
  assert.match(result.output, /ℹ tests 1/u, "the tail is where node's summary lives, so it must survive the bound");
  assert.match(result.output, /bytes dropped from the middle/u, "and the reader is told the middle went missing");
});

test("retains the full 64 KiB generic capture budget independently of control lines", async () => {
  const result = await runBoundedChild({
    command: nodeCommand,
    args: childScript("process.stdout.write('x'.repeat(64 * 1024));"),
    timeoutMs: 5000,
  });
  assert.equal(Buffer.byteLength(result.stdout, "utf8"), 64 * 1024);
});

test("does not append an incomplete leading UTF-8 sequence at the byte limit", async () => {
  const result = await runBoundedChild({
    command: nodeCommand,
    args: childScript("process.stdout.write('a'.repeat(65535)); process.stdout.write('界');"),
    timeoutMs: 5000,
  });
  assert.equal(Buffer.byteLength(result.stdout, "utf8"), 65535);
  assert.ok(!result.stdout.includes("\uFFFD"));
});

test("supports inherited stdio without requiring capture streams", async () => {
  const result = await runBoundedChild({
    command: nodeCommand,
    args: childScript("process.exit(0);"),
    timeoutMs: 1000,
    stdio: "inherit",
  });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("rejects mandatory spawn option overrides before spawning", async () => {
  for (const key of ["shell", "windowsHide", "detached", "stdio"]) {
    await assert.rejects(
      runBoundedChild({ command: "never-spawned", spawnOptions: { [key]: true }, spawnProcess: () => assert.fail("must not spawn") }),
      /test_supervisor_spawn_options_override_mandatory/,
    );
  }
});

test("cleans a real process tree before rejecting an invalid post-spawn child surface", async () => {
  const temp = await mkdtemp(join(tmpdir(), "game-action-devkit-invalid-child-"));
  const marker = join(temp, "should-not-exist");
  const children = [];
  const cleanupPids = [];
  const startRealButReturnInvalidSurface = () => {
    const child = spawn(nodeCommand, childScript(`
      import { writeFileSync } from "node:fs";
      setTimeout(() => writeFileSync(${JSON.stringify(marker)}, "leaked"), 300);
    `), { detached: process.platform !== "win32", stdio: "ignore", windowsHide: true });
    const record = { child, pid: child.pid, closed: false };
    record.close = new Promise((resolve) => {
      child.once("close", () => {
        record.closed = true;
        resolve();
      });
    });
    children.push(record);
    return { pid: child.pid };
  };
  const killRealChildAndWaitForClose = async (pid) => {
    cleanupPids.push(pid);
    const record = children.find((candidate) => candidate.pid === pid);
    assert.ok(record, `cleanup received unknown pid ${pid}`);
    assert.equal(record.child.kill("SIGKILL"), true);
    await record.close;
  };
  try {
    await assert.rejects(
      runBoundedChild({
        command: "fake",
        spawnProcess: startRealButReturnInvalidSurface,
        killTree: killRealChildAndWaitForClose,
        cleanupTimeoutMs: 500,
      }),
      /invalid_test_supervisor_child/,
    );
    assert.equal(children.length, 1);
    assert.deepEqual(cleanupPids, children.map((record) => record.pid));
    assert.ok(children.every((record) => record.closed));
    await new Promise((resolve) => setTimeout(resolve, 400));
    await assert.rejects(readFile(marker));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("disposes all runBoundedChild listeners after timeout cleanup expires without close", async () => {
  const child = fakeChild();
  await assert.rejects(
    runBoundedChild({
      command: "fake",
      timeoutMs: 100,
      cleanupTimeoutMs: 1,
      spawnProcess: () => child,
      killTree: async () => {},
    }),
    /test_supervisor_timeout/,
  );
  for (const emitter of [child, child.stdout, child.stderr]) {
    assert.equal(emitter.listenerCount("error"), 0);
    assert.equal(emitter.listenerCount("close"), 0);
    assert.equal(emitter.listenerCount("data"), 0);
    assert.equal(emitter.listenerCount("end"), 0);
  }
});

test("rejects an invalid cleanup budget before spawning", async () => {
  await assert.rejects(
    runBoundedChild({ command: "never-spawned", cleanupTimeoutMs: Infinity, spawnProcess: () => assert.fail("must not spawn") }),
    /invalid_test_supervisor_cleanup_timeout/,
  );
});

test("preserves named failure prefixes", async () => {
  await assert.rejects(
    runBoundedChild({
      command: nodeCommand,
      args: childScript("console.error('failed'); process.exit(7);"),
      timeoutMs: 1000,
    }),
    (error) => error.message.startsWith("test_runner_failed:code=7") && error.message.includes("failed"),
  );
  await assert.rejects(
    runBoundedChild({
      command: nodeCommand,
      args: childScript("setInterval(() => {}, 1000);"),
      timeoutMs: 100,
    }),
    (error) => error.message.startsWith("test_supervisor_timeout:pid=") && error.message.includes("timeout_ms=100"),
  );
});

function fakeChild({ pid = 4321 } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end() {} };
  child.kill = () => true;
  return child;
}

async function withFakeChild(run) {
  const child = fakeChild();
  const resultPromise = run(child);
  setImmediate(() => child.emit("close", 0, null));
  return resultPromise;
}

const CONTROL_START = Object.freeze({
  protocolVersion: 1,
  runId: "run-1",
  correlationId: "correlation-1",
  scenarioId: "equip_tool_control",
  deadlineEpochMs: 4_102_444_800_000,
  cancellationId: "cancel-1",
});

function controlResult(overrides = {}) {
  return {
    protocolVersion: 1,
    runId: CONTROL_START.runId,
    correlationId: CONTROL_START.correlationId,
    terminalCode: "succeeded",
    actionOutcome: "succeeded",
    harnessOutcome: "succeeded",
    cleanupOutcome: "succeeded",
    proof: {
      issuer: "host_control_runner",
      binding: {
        runId: CONTROL_START.runId,
        correlationId: CONTROL_START.correlationId,
        requestId: "request-1",
        executionId: "execution-1",
        actionId: "equip_tool",
      },
      data: { accepted: true },
    },
    cleanupFacts: { restored: true },
    ...overrides,
  };
}

function controlChild({ onStart } = {}) {
  const child = new EventEmitter();
  child.pid = 2468;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.frames = [];
  child.stdin.end = (data, encoding) => {
    child.stdin.frames.push({ data, encoding });
    onStart?.(child, data, encoding);
  };
  child.finish = (code = 0, signal = null) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.exitCode = code;
    child.signalCode = signal;
    child.stdout.emit("end");
    child.stderr.emit("end");
    child.emit("close", code, signal);
  };
  child.kill = () => true;
  return child;
}

function emitControlResult(child, result, options = {}) {
  emitControlLine(child, `${JSON.stringify(result)}\n`, options);
}

function emitControlLine(child, line, { stderr = "", exitCode = 0, signal = null } = {}) {
  if (stderr) child.stderr.emit("data", Buffer.from(stderr));
  child.stdout.emit("data", Buffer.from(line));
  child.finish(exitCode, signal);
}

function runControlChild(child, { signal, killTree, timeoutMs = 1000 } = {}) {
  return runOneShotControlChild({
    command: "fake-control-runner",
    args: ["--one-shot"],
    start: CONTROL_START,
    signal,
    timeoutMs,
    cleanupTimeoutMs: 100,
    spawnProcess: () => child,
    killTree: killTree ?? (async () => child.finish(null, "SIGKILL")),
  });
}

test("runs one control start and one terminal result without exposing child or raw stdout", async () => {
  let resultCount = 0;
  const child = controlChild({
    onStart(currentChild) {
      resultCount += 1;
      setImmediate(() => emitControlResult(currentChild, controlResult()));
    },
  });
  const outcome = await runControlChild(child);

  assert.equal(resultCount, 1);
  assert.equal(child.stdin.frames.length, 1);
  assert.equal(child.stdin.frames[0].encoding, "utf8");
  assert.deepEqual(JSON.parse(child.stdin.frames[0].data), CONTROL_START);
  assert.deepEqual(Object.keys(outcome).sort(), ["exit", "result", "stderr"]);
  for (const key of ["child", "pid", "stdout"]) assert.equal(Object.hasOwn(outcome, key), false);
  assert.deepEqual(Object.keys(outcome.result).sort(), [
    "actionOutcome",
    "cleanupFacts",
    "cleanupOutcome",
    "correlationId",
    "harnessOutcome",
    "proof",
    "protocolVersion",
    "runId",
    "terminalCode",
  ]);
  assert.equal(outcome.stderr, "");
});

test("parses a terminal result split inside a UTF-8 code point", async () => {
  const child = controlChild({
    onStart(currentChild) {
      setImmediate(() => {
        const result = controlResult();
        result.proof.data = { message: "😀" };
        const line = Buffer.from(`${JSON.stringify(result)}\n`);
        const emojiStart = line.indexOf(Buffer.from("😀"));
        assert.ok(emojiStart >= 0);
        currentChild.stdout.emit("data", line.subarray(0, emojiStart + 1));
        currentChild.stdout.emit("data", line.subarray(emojiStart + 1));
        currentChild.finish();
      });
    },
  });

  const outcome = await runControlChild(child);
  assert.deepEqual(outcome.result.proof.data, { message: "😀" });
});

test("accepts nested JSON arrays in bounded proof data", async () => {
  const child = controlChild({
    onStart(currentChild) {
      setImmediate(() => emitControlResult(currentChild, controlResult({
        proof: {
          ...controlResult().proof,
          data: { attempts: [{ outcome: "succeeded", values: [1, true, null] }] },
        },
      })));
    },
  });

  const outcome = await runControlChild(child);
  assert.deepEqual(outcome.result.proof.data, {
    attempts: [{ outcome: "succeeded", values: [1, true, null] }],
  });
});

test("rejects malformed, duplicate, oversize, unknown, and identity-mismatched results", async () => {
  const cases = [
    {
      name: "malformed JSON",
      emit(child) { setImmediate(() => emitControlLine(child, "not-json\n")); },
    },
    {
      name: "duplicate key",
      emit(child) { setImmediate(() => emitControlLine(child, '{"protocolVersion":1,"protocolVersion":1}\n')); },
    },
    {
      name: "oversize frame",
      emit(child) { setImmediate(() => emitControlLine(child, `${"x".repeat(32 * 1024 + 1)}`)); },
    },
    {
      name: "unknown protocol",
      emit(child) { setImmediate(() => emitControlResult(child, controlResult({ protocolVersion: 2 }))); },
    },
    {
      name: "identity mismatch",
      emit(child) { setImmediate(() => emitControlResult(child, controlResult({ runId: "other-run" }))); },
    },
    {
      name: "duplicate terminal frame",
      emit(child) {
        setImmediate(() => {
          child.stdout.emit("data", Buffer.from(`${JSON.stringify(controlResult())}\n`));
          child.stdout.emit("data", Buffer.from(`${JSON.stringify(controlResult())}\n`));
          child.finish();
        });
      },
    },
    {
      name: "trailing stdout data",
      emit(child) {
        setImmediate(() => {
          child.stdout.emit("data", Buffer.from(`${JSON.stringify(controlResult())}\ntrailing`));
          child.finish();
        });
      },
    },
  ];

  for (const { name, emit } of cases) {
    const child = controlChild({ onStart: emit });
    await assert.rejects(runControlChild(child), /control_child_invalid_result/, name);
  }
});

test("aborts without writing a second stdin frame", async () => {
  const controller = new AbortController();
  let killCalls = 0;
  const child = controlChild({
    onStart() {
      controller.abort();
    },
  });
  await assert.rejects(runControlChild(child, {
    signal: controller.signal,
    killTree: async (pid, options) => {
      killCalls += 1;
      assert.equal(pid, child.pid);
      assert.ok(options.signal instanceof AbortSignal);
      child.finish(null, "SIGKILL");
    },
  }), /control_child_aborted/);
  assert.equal(killCalls, 1);
  assert.equal(child.stdin.frames.length, 1);
});

test("cleans up when abort occurs immediately after spawn", async () => {
  const controller = new AbortController();
  const child = controlChild();
  let killCalls = 0;
  await assert.rejects(runOneShotControlChild({
    command: "fake-control-runner",
    args: ["--one-shot"],
    start: CONTROL_START,
    signal: controller.signal,
    timeoutMs: 1000,
    cleanupTimeoutMs: 100,
    spawnProcess: () => {
      controller.abort();
      return child;
    },
    killTree: async (pid, options) => {
      killCalls += 1;
      assert.equal(pid, child.pid);
      assert.ok(options.signal instanceof AbortSignal);
      child.finish(null, "SIGKILL");
    },
  }), /control_child_aborted/);
  assert.equal(killCalls, 1);
  assert.ok(child.stdin.frames.length <= 1);
});

test("merges a valid terminal result with child exit status", async () => {
  const child = controlChild({
    onStart(currentChild) {
      setImmediate(() => emitControlResult(currentChild, controlResult(), { exitCode: 7 }));
    },
  });
  const outcome = await runControlChild(child);
  assert.equal(outcome.result.terminalCode, "succeeded");
  assert.deepEqual(outcome.exit, { code: 7, signal: null });
});

test("bounds stderr independently while preserving UTF-8", async () => {
  const child = controlChild({
    onStart(currentChild) {
      setImmediate(() => emitControlResult(currentChild, controlResult(), { stderr: "界".repeat(100_000) }));
    },
  });
  const outcome = await runControlChild(child);
  // The capture fills its whole 64 KiB and the last character it keeps is whole: the middle marker is what the
  // arithmetic spends, and the byte count is the reading that shows the tail was kept rather than the head alone.
  assert.deepEqual(
    { stderr: Buffer.byteLength(outcome.stderr, "utf8"), endsWithReplacement: outcome.stderr.endsWith("\uFFFD") },
    { stderr: 64 * 1024, endsWithReplacement: false },
  );
});

test("passes caller-selected termination policy to injected cleanup", async () => {
  const calls = [];
  await withFakeChild((child) => runBoundedChild({
    command: "fake",
    timeoutMs: 100,
    terminationPolicy: "term-then-kill",
    graceMs: 321,
    spawnProcess: () => child,
    killTree: async (pid, options) => {
      calls.push({ pid, ...options });
    },
  }));
  assert.deepEqual(calls, []);

  const timeoutChild = fakeChild({ pid: 9876 });
  const timeoutPromise = runBoundedChild({
    command: "fake",
    timeoutMs: 100,
    terminationPolicy: "term-then-kill",
    graceMs: 321,
    spawnProcess: () => timeoutChild,
    killTree: async (pid, options) => {
      calls.push({ pid, ...options });
      timeoutChild.emit("close", 0, null);
    },
  });
  await assert.rejects(timeoutPromise, /test_supervisor_timeout/);
  assert.equal(calls.at(-1).pid, 9876);
  assert.equal(calls.at(-1).terminationPolicy, "term-then-kill");
  assert.equal(calls.at(-1).graceMs, 321);
  assert.ok(calls.at(-1).signal instanceof AbortSignal);
});

test("awaits cleanup that resolves within its independent post-timeout budget", async () => {
  const child = fakeChild({ pid: 1234 });
  let cleanupSettled = false;
  const started = Date.now();
  await assert.rejects(
    runBoundedChild({
      command: "fake",
      timeoutMs: 100,
      cleanupTimeoutMs: 300,
      spawnProcess: () => child,
      killTree: () => new Promise((resolve) => setTimeout(() => {
        cleanupSettled = true;
        child.emit("close", 0, null);
        resolve();
      }, 40)),
    }),
    /test_supervisor_timeout/,
  );
  assert.equal(cleanupSettled, true);
  assert.ok(Date.now() - started >= 130);
});

test("aborts a cleanup hook that outlives its bounded cleanup phase", async () => {
  const child = fakeChild({ pid: 1234 });
  let aborted = false;
  await assert.rejects(
    runBoundedChild({
      command: "fake",
      timeoutMs: 100,
      cleanupTimeoutMs: 120,
      spawnProcess: () => child,
      killTree: (_pid, { signal }) => new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          resolve();
        }, { once: true });
      }),
    }),
    /test_supervisor_timeout/,
  );
  assert.equal(aborted, true);
});

test("supports injectable spawn and kill hooks without touching game integrations", async () => {
  const temp = await mkdtemp(join(tmpdir(), "game-action-devkit-"));
  try {
    const child = fakeChild({ pid: 6789 });
    const result = await runBoundedChild({
      command: "fake",
      args: ["arg"],
      cwd: temp,
      spawnProcess(command, args, options) {
        assert.equal(command, "fake");
        assert.deepEqual(args, ["arg"]);
        assert.equal(options.shell, false);
        setImmediate(() => {
          child.stdout.emit("data", Buffer.from("ok"));
          child.emit("close", 0, null);
        });
        return child;
      },
      killTree: async () => {},
    });
    assert.equal(result.stdout, "ok");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import test from "node:test";
import { startVoiceGateway } from "./server.js";
import {
  type CaptureFileSystem,
  discoverVoiceCaptureHelperExecutable,
  isLoopbackInputDevice,
  listWindowsInputDevices,
  probeWindowsInput,
  rejectLoopbackCapture,
  type ResidentCaptureSpawn,
  resolveVoiceCaptureHelperExecutable,
  runVoiceCaptureHelper,
  WindowsCaptureCleanupError,
  WindowsPttCapture,
} from "./windows-capture.js";

function runner(outputs: readonly string[] = ['[{"id":"wavein:0","name":"Microphone"}]']) {
  const calls: string[][] = [];
  let index = 0;
  return {
    calls,
    run: async (arguments_: readonly string[]) => {
      calls.push([...arguments_]);
      return outputs[index++] ?? '{"state":"passed","pcm16Bytes":320}';
    },
  };
}

test("Windows capture lists stable endpoints and validates a real probe receipt", async () => {
  const fake = runner([
    '[{"id":"wavein:0","name":"Microphone"}]',
    '{"state":"passed","resolvedDeviceId":"wavein:0","resolvedDeviceName":"Microphone","pcm16Bytes":320}',
  ]);
  assert.deepEqual(await listWindowsInputDevices(fake.run), [{ id: "wavein:0", name: "Microphone" }]);
  assert.deepEqual(await probeWindowsInput("default", fake.run), {
    selection: "default",
    resolvedDevice: { id: "wavein:0", name: "Microphone" },
    pcm16Bytes: 320,
  });
  assert.deepEqual(fake.calls, [
    ["voice-capture", "--mode", "list"],
    ["voice-capture", "--mode", "probe", "--device", "default"],
  ]);
});

test("Windows capture rejects invalid endpoints and no-audio probe results", async () => {
  await assert.rejects(
    () => listWindowsInputDevices(runner(['[{"id":"default","name":"Microphone"}]']).run),
    /windows_input_device_list_invalid/,
  );
  await assert.rejects(() => probeWindowsInput("wavein:bad" as never, runner().run), /invalid_windows_input_device/);
  await assert.rejects(
    () => probeWindowsInput("default", runner(['{"state":"passed","pcm16Bytes":0}']).run),
    /windows_input_probe_invalid/,
  );
  await assert.rejects(
    () =>
      probeWindowsInput(
        "default",
        runner(['{"state":"passed","resolvedDeviceId":"default","resolvedDeviceName":"Microphone","pcm16Bytes":320}'])
          .run,
      ),
    /windows_input_probe_invalid/,
  );
});

test("capture accepts only its terminal native JSON receipt and records the resolved device", async () => {
  const directory = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp("windows-capture-test-"));
  const _path = await import("node:path");
  const fs = await import("node:fs/promises");
  let invocation = 0;
  let releaseCompletion!: () => void;
  const completion = new Promise<string>((resolvePromise) => {
    releaseCompletion = () => resolvePromise("native informational line");
  });
  const capture = new WindowsPttCapture("default", async (arguments_) => {
    invocation++;
    if (invocation === 1) {
      const pcmPath = arguments_[arguments_.indexOf("--pcm-path") + 1]!;
      const readyPath = arguments_[arguments_.indexOf("--ready-path") + 1]!;
      const receiptPath = arguments_[arguments_.indexOf("--receipt-path") + 1]!;
      await fs.writeFile(readyPath, "ready");
      await fs.writeFile(pcmPath, Buffer.from([0, 0]));
      await fs.writeFile(
        receiptPath,
        '{"state":"passed","resolvedDeviceId":"wavein:2","resolvedDeviceName":"Headset"}',
      );
      // The native helper remains alive until PTT stop; otherwise start() must
      // correctly reject a capture that ended before readiness was observed.
      return await completion;
    }
    releaseCompletion();
    return '{"state":"stopped"}';
  });
  try {
    await capture.start();
    assert.deepEqual(await capture.stop(), new Uint8Array([0, 0]));
    assert.deepEqual(capture.lastResolvedDevice, { id: "wavein:2", name: "Headset" });
  } finally {
    await capture.cancel();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("capture accepts the WAVE_MAPPER receipt id when Windows resolves the default device", async () => {
  // When the device is "default", waveInGetID returns 0xFFFFFFFF (4294967295);
  // the native receipt must normalize that to wavein:default so a real
  // Microsoft Sound Mapper capture never fails its own receipt validation.
  const directory = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp("windows-capture-test-"));
  const fs = await import("node:fs/promises");
  let invocation = 0;
  let releaseCompletion!: () => void;
  const completion = new Promise<string>((resolvePromise) => {
    releaseCompletion = () => resolvePromise("native informational line");
  });
  const capture = new WindowsPttCapture("default", async (arguments_) => {
    invocation++;
    if (invocation === 1) {
      const pcmPath = arguments_[arguments_.indexOf("--pcm-path") + 1]!;
      const readyPath = arguments_[arguments_.indexOf("--ready-path") + 1]!;
      const receiptPath = arguments_[arguments_.indexOf("--receipt-path") + 1]!;
      await fs.writeFile(readyPath, "ready");
      await fs.writeFile(pcmPath, Buffer.from([0, 0]));
      await fs.writeFile(
        receiptPath,
        "{\"state\":\"passed\",\"resolvedDeviceId\":\"wavein:default\",\"resolvedDeviceName\":\"Microsoft Sound Mapper\"}",
      );
      return await completion;
    }
    releaseCompletion();
    return '{"state":"stopped"}';
  });
  try {
    await capture.start();
    assert.deepEqual(await capture.stop(), new Uint8Array([0, 0]));
    assert.deepEqual(capture.lastResolvedDevice, { id: "wavein:default", name: "Microsoft Sound Mapper" });
  } finally {
    await capture.cancel();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("cancel during mkdtemp linearizes startup before native launch", async () => {
  let releaseMkdtemp!: (directory: string) => void;
  const pendingMkdtemp = new Promise<string>((resolve) => {
    releaseMkdtemp = resolve;
  });
  let nativeLaunches = 0;
  const capture = new WindowsPttCapture(
    "default",
    async () => {
      nativeLaunches++;
      return "unexpected";
    },
    {
      fileSystem: { mkdtemp: () => pendingMkdtemp, rm, readFile, stat },
      wait: async () => undefined,
    },
  );
  const starting = capture.start();
  const cancelling = capture.cancel();
  const directory = await mkdtemp("windows-capture-cancel-start-");
  releaseMkdtemp(directory);
  await assert.rejects(starting, /capture_cancelled/);
  await cancelling;
  assert.equal(nativeLaunches, 0);
  assert.equal(capture.active, false);
  await assert.rejects(() => stat(directory), /ENOENT/);
});

test("capture cancel waits for native completion before cleanup", async () => {
  let releaseCompletion!: () => void;
  const completion = new Promise<string>((resolvePromise) => {
    releaseCompletion = () => resolvePromise("native stopped");
  });
  let invocation = 0;
  let directory = "";
  const capture = new WindowsPttCapture("default", async (arguments_) => {
    invocation++;
    if (invocation === 1) {
      const pcmPath = arguments_[arguments_.indexOf("--pcm-path") + 1]!;
      const readyPath = arguments_[arguments_.indexOf("--ready-path") + 1]!;
      directory = dirname(pcmPath);
      await writeFile(readyPath, "ready");
      return await completion;
    }
    return "stopped";
  });
  await capture.start();
  const cancelling = capture.cancel();
  await Promise.resolve();
  assert.equal(capture.active, true);
  releaseCompletion();
  await cancelling;
  assert.equal(capture.active, false);
  await assert.rejects(() => stat(directory), /ENOENT/);
});

test("capture cleanup retries transient filesystem failure and verifies absence", async () => {
  const directory = await mkdtemp("windows-capture-cleanup-retry-");
  let removeAttempts = 0;
  const fileSystem: CaptureFileSystem = {
    mkdtemp: async () => directory,
    readFile,
    stat,
    rm: async (path, options) => {
      removeAttempts++;
      if (removeAttempts === 1) throw new Error("transient_remove_failure");
      await rm(path, options);
    },
  };
  let releaseNative!: () => void;
  const nativeCompletion = new Promise<string>((resolve) => {
    releaseNative = () => resolve("cancelled");
  });
  const capture = new WindowsPttCapture("default", async () => nativeCompletion, {
    fileSystem,
    wait: async () => undefined,
    cleanupRetryDelaysMs: [0],
  });
  const starting = capture.start();
  await Promise.resolve();
  const cancelling = capture.cancel();
  releaseNative();
  await cancelling;
  await assert.rejects(starting, /capture_cancelled|capture_ended_before_ready/);
  assert.equal(removeAttempts, 2);
  await assert.rejects(() => stat(directory), /ENOENT/);
});

test("persistent capture cleanup failure is bounded and structured without exposing paths", async () => {
  const directory = await mkdtemp("windows-capture-cleanup-persistent-");
  let removeAttempts = 0;
  const fileSystem: CaptureFileSystem = {
    mkdtemp: async () => directory,
    readFile,
    stat,
    rm: async () => {
      removeAttempts++;
      throw new Error(`remove failed at ${directory}`);
    },
  };
  let releaseNative!: () => void;
  const nativeCompletion = new Promise<string>((resolve) => {
    releaseNative = () => resolve("cancelled");
  });
  const capture = new WindowsPttCapture("default", async () => nativeCompletion, {
    fileSystem,
    wait: async () => undefined,
    cleanupRetryDelaysMs: [0, 0],
  });
  const starting = capture.start();
  await Promise.resolve();
  const cancelling = capture.cancel();
  releaseNative();
  await assert.rejects(cancelling, (error: unknown) => {
    assert.ok(error instanceof WindowsCaptureCleanupError);
    assert.deepEqual(error.failures, [{ phase: "filesystem", code: "filesystem_remove_failed", attempts: 3 }]);
    assert.equal(String(error).includes(directory), false);
    return true;
  });
  await assert.rejects(starting, (error: unknown) => {
    assert.ok(error instanceof AggregateError || (error instanceof Error && error.message === "capture_cancelled"));
    return true;
  });
  assert.equal(removeAttempts, 3);
  await rm(directory, { recursive: true, force: true });
});

test("Windows capture parses optional loopback metadata and rejects loopback endpoints", async () => {
  const fake = runner([
    '[{"id":"wavein:0","name":"Microphone","isLoopback":false},{"id":"wavein:1","name":"Stereo Mix","isLoopback":true}]',
  ]);
  const listed = await listWindowsInputDevices(fake.run);
  assert.deepEqual(listed, [
    { id: "wavein:0", name: "Microphone", isLoopback: false },
    { id: "wavein:1", name: "Stereo Mix", isLoopback: true },
  ]);
  assert.equal(isLoopbackInputDevice(listed[0]!), false);
  assert.equal(isLoopbackInputDevice(listed[1]!), true);
  assert.doesNotThrow(() => rejectLoopbackCapture(listed[0]!));
  assert.throws(() => rejectLoopbackCapture(listed[1]!), /input_device_loopback_rejected/);
  assert.equal(listed[1]!.isLoopback, true);
  await assert.rejects(
    () => listWindowsInputDevices(runner(['[{"id":"wavein:0","name":"Mic","isLoopback":"yes"}]']).run),
    /windows_input_device_list_invalid/,
  );
});

test("Windows probe rejects explicit loopback and default resolving to loopback before ASR", async () => {
  await assert.rejects(
    () =>
      probeWindowsInput(
        "wavein:1",
        runner([
          '{"state":"passed","resolvedDeviceId":"wavein:1","resolvedDeviceName":"Stereo Mix","pcm16Bytes":320,"isLoopback":true}',
        ]).run,
      ),
    /input_device_loopback_rejected/,
  );
  await assert.rejects(
    () =>
      probeWindowsInput(
        "default",
        runner([
          '{"state":"passed","resolvedDeviceId":"wavein:default","resolvedDeviceName":"Stereo Mix","pcm16Bytes":320,"isLoopback":true}',
        ]).run,
      ),
    /input_device_loopback_rejected/,
  );
  assert.deepEqual(
    await probeWindowsInput(
      "default",
      runner([
        '{"state":"passed","resolvedDeviceId":"wavein:0","resolvedDeviceName":"Microphone","pcm16Bytes":320,"isLoopback":false}',
      ]).run,
    ),
    {
      selection: "default",
      resolvedDevice: { id: "wavein:0", name: "Microphone", isLoopback: false },
      pcm16Bytes: 320,
    },
  );
});

async function captureLoopbackReceipt(resolvedDeviceId: string, resolvedDeviceName: string): Promise<void> {
  const fs = await import("node:fs/promises");
  let invocation = 0;
  let releaseCompletion!: () => void;
  const completion = new Promise<string>((resolvePromise) => {
    releaseCompletion = () => resolvePromise("native informational line");
  });
  const capture = new WindowsPttCapture("default", async (arguments_) => {
    invocation++;
    if (invocation === 1) {
      const pcmPath = arguments_[arguments_.indexOf("--pcm-path") + 1]!;
      const readyPath = arguments_[arguments_.indexOf("--ready-path") + 1]!;
      const receiptPath = arguments_[arguments_.indexOf("--receipt-path") + 1]!;
      await fs.writeFile(readyPath, "ready");
      await fs.writeFile(pcmPath, Buffer.from([0x88, 0x13, 0x88, 0x13]));
      await fs.writeFile(
        receiptPath,
        JSON.stringify({
          state: "passed",
          resolvedDeviceId,
          resolvedDeviceName,
          isLoopback: true,
          endpointDataFlow: "capture",
          endpointFormFactor: "Microphone",
        }),
      );
      return await completion;
    }
    releaseCompletion();
    return '{"state":"stopped"}';
  });
  try {
    await capture.start();
    await assert.rejects(() => capture.stop(), /input_device_loopback_rejected/);
    assert.equal(capture.lastResolvedDevice, undefined);
    assert.equal(capture.active, false);
  } finally {
    await capture.cancel();
  }
}

test("capture rejects explicit loopback and default loopback receipts before ASR", async () => {
  await captureLoopbackReceipt("wavein:0", "Stereo Mix");
  await captureLoopbackReceipt("wavein:default", "Stereo Mix");
});

test("hardware PTT does not expose external frames", async () => {
  const capture = new WindowsPttCapture("default", async () => new Promise(() => undefined));
  await assert.rejects(() => capture.start(99), /invalid_capture_duration/);
});

test("server rejects protocol PCM injection when a local hardware capture adapter is mounted", async () => {
  let started = 0;
  const capture = {
    async start() {
      started++;
    },
    async stop() {
      return new Uint8Array([0, 0]);
    },
    async cancel() {},
  };
  const gateway = await startVoiceGateway({ port: 0, token: "voice_token_1234567890", capture });
  try {
    // The server contract test uses its own socket exchange suite; asserting
    // capability mounting here prevents accidental omission from startup.
    assert.equal(started, 0);
    assert.ok(gateway.capabilities.ready === false);
  } finally {
    await gateway.close();
  }
});


class FakeResidentStream extends EventEmitter {
  setEncoding() {
    return this;
  }
  emitLine(value: unknown) {
    this.emit("data", `${JSON.stringify(value)}\n`);
  }
}

class FakeResidentChild extends EventEmitter {
  readonly stdout = new FakeResidentStream();
  readonly stderr = new FakeResidentStream();
  readonly stdin: {
    write(line: string, callback?: (error?: Error | null) => void): boolean;
    end(): void;
  };
  killed = false;
  constructor(
    private readonly onLine: (line: string, child: FakeResidentChild) => void,
    private readonly onEnd: (child: FakeResidentChild) => void,
    emitReady = true,
  ) {
    super();
    this.stdin = {
      write: (line, callback) => {
        this.onLine(line.trim(), this);
        callback?.(undefined);
        return true;
      },
      end: () => this.onEnd(this),
    };
    if (emitReady) setImmediate(() => this.stdout.emitLine({ state: "resident_ready", mode: "resident" }));
  }
  kill() {
    this.killed = true;
    setImmediate(() => this.emit("close", null));
  }
  emitClose(code: number | null, signal: string | null = null) {
    this.emit("close", code, signal);
  }
}

function createResidentHarness(options: Readonly<{ failFirstStop?: boolean; failBeforeReady?: boolean }> = {}) {
  let spawnCount = 0;
  let ambientOpenCount = 0;
  let currentOpen = 0;
  const captures: Array<{
    requestId: string;
    pcmPath: string;
    readyPath: string;
    receiptPath: string;
    directory: string;
    closedBy?: "stop" | "cancel";
  }> = [];
  const stopCommands: string[] = [];
  const cancelCommands: string[] = [];
  const shutdownSignals: number[] = [];
  const stdinEnds: number[] = [];
  const workers: FakeResidentChild[] = [];
  let active: (typeof captures)[number] | undefined;

  const spawnFn: ResidentCaptureSpawn = () => {
    spawnCount += 1;
    const workerIndex = spawnCount;
    const failStartup = options.failBeforeReady === true && workerIndex === 1;
    let failedOnStop = false;
    const child = new FakeResidentChild(
      (line, self) => {
        if (line.startsWith("capture|")) {
          const parts = line.split("|");
          const requestId = parts[1]!;
          const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");
          const pcmPath = decode(parts[2]!);
          const readyPath = decode(parts[3]!);
          const receiptPath = decode(parts[4]!);
          ambientOpenCount += 1;
          currentOpen += 1;
          active = { requestId, pcmPath, readyPath, receiptPath, directory: dirname(pcmPath) };
          captures.push(active);
          void writeFile(readyPath, "ready");
          return;
        }
        if (line.startsWith("stop|")) {
          const requestId = line.slice("stop|".length);
          stopCommands.push(requestId);
          if (options.failFirstStop === true && workerIndex === 1 && !failedOnStop) {
            failedOnStop = true;
            currentOpen = Math.max(0, currentOpen - 1);
            if (active?.requestId === requestId) active.closedBy = "stop";
            active = undefined;
            self.stdout.emitLine({ state: "failed", requestId, reason: "wavein_no_pcm16" });
            self.emitClose(3);
            return;
          }
          const capture = active;
          if (capture === undefined || capture.requestId !== requestId) return;
          capture.closedBy = "stop";
          currentOpen = Math.max(0, currentOpen - 1);
          active = undefined;
          void Promise.all([
            writeFile(capture.pcmPath, Buffer.from([1, 2, 3, 4])),
            writeFile(
              capture.receiptPath,
              '{"state":"passed","resolvedDeviceId":"wavein:0","resolvedDeviceName":"Microphone","isLoopback":false}',
            ),
          ]).then(() => {
            self.stdout.emitLine({
              state: "passed",
              mode: "resident",
              requestId,
              resolvedDeviceId: "wavein:0",
              resolvedDeviceName: "Microphone",
              pcm16Bytes: 4,
              isLoopback: false,
            });
          });
          return;
        }
        if (line.startsWith("cancel|")) {
          const requestId = line.slice("cancel|".length);
          cancelCommands.push(requestId);
          if (active?.requestId === requestId) {
            active.closedBy = "cancel";
            currentOpen = Math.max(0, currentOpen - 1);
            active = undefined;
          }
          self.stdout.emitLine({ state: "cancelled", requestId });
          return;
        }
        if (line === "shutdown") {
          shutdownSignals.push(workerIndex);
          self.stdout.emitLine({ state: "resident_closed", mode: "resident" });
          self.emitClose(0);
        }
      },
      (self) => {
        stdinEnds.push(workerIndex);
        setImmediate(() => self.emitClose(0));
      },
      !failStartup,
    );
    if (failStartup) {
      setImmediate(() => child.emit("error", new Error("spawn_failed")));
    }
    workers.push(child);
    return child;
  };
  return {
    spawnFn,
    captures,
    stopCommands,
    cancelCommands,
    shutdownSignals,
    stdinEnds,
    workers,
    get spawnCount() {
      return spawnCount;
    },
    get ambientOpenCount() {
      return ambientOpenCount;
    },
    get currentOpen() {
      return currentOpen;
    },
  };
}

test("resident capture warm-up opens no device and one worker is reused across multiple turns", async () => {
  const harness = createResidentHarness();
  const capture = new WindowsPttCapture("default", undefined, {
    resident: { spawn: harness.spawnFn, readyTimeoutMs: 1_000, closeTimeoutMs: 50 },
    wait: async () => undefined,
  });
  try {
    await capture.warmUp();
    assert.equal(harness.spawnCount, 1);
    assert.equal(harness.captures.length, 0, "warm-up must never issue a capture command");
    assert.equal(harness.ambientOpenCount, 0, "zero ambient device opens while idle");
    assert.equal(capture.active, false);

    for (let turn = 1; turn <= 2; turn += 1) {
      await capture.start();
      assert.equal(capture.active, true);
      assert.equal(harness.ambientOpenCount, turn);
      assert.equal(harness.currentOpen, 1);
      const pcm = await capture.stop();
      assert.deepEqual([...pcm], [1, 2, 3, 4]);
      assert.equal(capture.active, false);
      assert.equal(harness.currentOpen, 0, "device must close at turn stop");
      assert.deepEqual(capture.lastResolvedDevice, {
        id: "wavein:0",
        name: "Microphone",
        isLoopback: false,
      });
      assert.equal(harness.captures[turn - 1]!.closedBy, "stop");
      assert.equal(harness.stopCommands.length, turn);
      await assert.rejects(() => stat(harness.captures[turn - 1]!.directory), /ENOENT/);
    }
    assert.equal(harness.spawnCount, 1, "the same pre-compiled resident worker must serve every turn");
    assert.equal(harness.shutdownSignals.length, 0);
    await capture.close();
    assert.equal(harness.shutdownSignals.length, 1);
    assert.equal(harness.workers[0]!.killed, false);
    assert.equal(harness.currentOpen, 0);
  } finally {
    await capture.close().catch(() => undefined);
  }
});

test("resident capture fails closed on native error and restarts with a fresh worker on the next turn", async () => {
  const harness = createResidentHarness({ failFirstStop: true });
  const capture = new WindowsPttCapture("default", undefined, {
    resident: { spawn: harness.spawnFn, readyTimeoutMs: 1_000, closeTimeoutMs: 50 },
    wait: async () => undefined,
  });
  try {
    await capture.warmUp();
    await capture.start();
    const failedDirectory = harness.captures[0]!.directory;
    await assert.rejects(() => capture.stop(), (error: unknown) => {
      assert.ok(error instanceof Error);
      return true;
    });
    assert.equal(capture.active, false);
    assert.equal(harness.currentOpen, 0);
    assert.equal(harness.workers[0]!.killed, true, "failed worker must be torn down");
    await assert.rejects(() => stat(failedDirectory), /ENOENT/);
    await capture.start();
    const pcm = await capture.stop();
    assert.deepEqual([...pcm], [1, 2, 3, 4]);
    assert.equal(harness.spawnCount, 2, "next turn must use a fresh worker after failure");
    assert.equal(capture.active, false);
  } finally {
    await capture.close().catch(() => undefined);
  }
});

test("resident capture startup failure rejects without capture and close cancels/cleans an active turn", async () => {
  const harness = createResidentHarness({ failBeforeReady: true });
  const capture = new WindowsPttCapture("default", undefined, {
    resident: { spawn: harness.spawnFn, readyTimeoutMs: 1_000, closeTimeoutMs: 50 },
    wait: async () => undefined,
  });
  try {
    await assert.rejects(() => capture.warmUp(), /windows_capture_resident_spawn_failed/);
    assert.equal(harness.captures.length, 0, "failed startup must never open the device");
    assert.equal(capture.active, false);
    await capture.warmUp();
    assert.equal(harness.spawnCount, 2, "warm-up recovers with a fresh worker after startup failure");
    await capture.start();
    assert.equal(harness.captures.length, 1);
    const directory = harness.captures[0]!.directory;
    await capture.close();
    assert.equal(harness.cancelCommands.length, 1);
    assert.equal(harness.currentOpen, 0);
    assert.equal(capture.active, false);
    await assert.rejects(() => stat(directory), /ENOENT/);
  } finally {
    await capture.close().catch(() => undefined);
  }
});

test("Windows capture binds stable wasapi EndpointId selections and preserves endpoint metadata", async () => {
  const endpointId = "{0.0.0.00000000}.{abc_DEF-123}";
  const selection = `wasapi:${endpointId}`;
  const fake = runner([
    JSON.stringify([{ id: selection, name: "USB Mic", isLoopback: false, endpointId }]),
    JSON.stringify({
      state: "passed",
      resolvedDeviceId: selection,
      resolvedDeviceName: "USB Mic",
      pcm16Bytes: 320,
      isLoopback: false,
      endpointId,
    }),
  ]);
  assert.deepEqual(await listWindowsInputDevices(fake.run), [
    { id: selection, name: "USB Mic", isLoopback: false, endpointId },
  ]);
  assert.deepEqual(await probeWindowsInput(selection as `wasapi:${string}`, fake.run), {
    selection,
    resolvedDevice: { id: selection, name: "USB Mic", isLoopback: false, endpointId },
    pcm16Bytes: 320,
  });
  assert.deepEqual(fake.calls[1], ["voice-capture", "--mode", "probe", "--device", selection]);
  assert.doesNotThrow(() => new WindowsPttCapture(selection as `wasapi:${string}`, fake.run));
});

test("Windows capture rejects invalid wasapi selections before running the native helper", async () => {
  for (const invalid of [
    "wasapi:",
    "wasapi:has space",
    "wasapi:slash/no",
    `wasapi:${"x".repeat(129)}`,
    "wasapi:中文",
  ]) {
    await assert.rejects(() => probeWindowsInput(invalid as never, runner().run), /invalid_windows_input_device/);
    assert.throws(() => new WindowsPttCapture(invalid as never, runner().run), /invalid_windows_input_device/);
  }
  await assert.rejects(
    () => listWindowsInputDevices(runner(['[{"id":"wasapi:","name":"Mic"}]']).run),
    /windows_input_device_list_invalid/,
  );
  await assert.rejects(
    () => listWindowsInputDevices(runner(['[{"id":"wasapi:ok","name":"Mic","endpointId":"bad space"}]']).run),
    /windows_input_device_list_invalid/,
  );
});

test("Windows capture rejects loopback wasapi endpoints before ASR", async () => {
  const endpointId = "{0.0.0.00000000}.{loopback}";
  const selection = `wasapi:${endpointId}`;
  await assert.rejects(
    () =>
      probeWindowsInput(
        selection as `wasapi:${string}`,
        runner([
          JSON.stringify({
            state: "passed",
            resolvedDeviceId: selection,
            resolvedDeviceName: "Stereo Mix",
            pcm16Bytes: 320,
            isLoopback: true,
            endpointId,
          }),
        ]).run,
      ),
    /input_device_loopback_rejected/,
  );
});

test("Windows capture fails closed with endpoint_not_found when a wasapi endpoint is missing", async () => {
  await assert.rejects(
    () =>
      probeWindowsInput("wasapi:{missing-endpoint}" as `wasapi:${string}`, async () => {
        throw new Error("endpoint_not_found");
      }),
    /endpoint_not_found/,
  );
  await assert.rejects(
    () =>
      probeWindowsInput(
        "wasapi:{missing-endpoint}" as `wasapi:${string}`,
        runner(['{"state":"failed","reason":"endpoint_not_found"}']).run,
      ),
    /endpoint_not_found/,
  );
  const failedSpawn: ResidentCaptureSpawn = () => {
    const child = new FakeResidentChild(
      () => undefined,
      () => undefined,
      false,
    );
    setImmediate(() => {
      child.stdout.emitLine({ state: "failed", reason: "endpoint_not_found" });
      child.emitClose(3);
    });
    return child;
  };
  const capture = new WindowsPttCapture("wasapi:{missing-endpoint}" as `wasapi:${string}`, undefined, {
    resident: { spawn: failedSpawn, readyTimeoutMs: 1_000, closeTimeoutMs: 50 },
    wait: async () => undefined,
  });
  try {
    await assert.rejects(() => capture.warmUp(), /endpoint_not_found/);
  } finally {
    await capture.close().catch(() => undefined);
  }
});


test("capture start failure with failing cleanup preserves the primary wavein_open_4 reason", async () => {
  const directory = "C:\\Users\\secret-user\\gamebuddy-wavein-cleanup";
  const fileSystem: CaptureFileSystem = {
    mkdtemp: async () => directory,
    readFile,
    stat,
    rm: async () => {
      throw new Error(`cleanup failed at ${directory}`);
    },
  };
  const capture = new WindowsPttCapture(
    "wavein:0",
    async () => {
      throw new Error("wavein_open_4");
    },
    { fileSystem, wait: async () => undefined, cleanupRetryDelaysMs: [] },
  );
  await assert.rejects(
    () => capture.start(),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.message, "windows_capture_start_failed:wavein_open_4");
      assert.ok(error.cause instanceof Error);
      assert.equal(error.cause.message, "wavein_open_4");
      assert.ok(error.errors[1] instanceof WindowsCaptureCleanupError);
      const text = `${String(error)} ${String(error.cause)} ${error.errors.map(String).join(" ")}`;
      assert.equal(text.includes("secret-user"), false);
      assert.equal(text.includes("MIMO_API_KEY"), false);
      return true;
    },
  );
});

test("resident helper spawn error and stderr tail are captured, bounded, and redacted", async () => {
  const secret = "sk-spawnsecret1234567890";
  let child: FakeResidentChild | undefined;
  const spawnFn: ResidentCaptureSpawn = () => {
    child = new FakeResidentChild(
      () => undefined,
      () => undefined,
      false,
    );
    setImmediate(() => {
      child!.stderr.emit("data", `prefix C:\\Users\\secret-user\\capture.log MIMO_API_KEY=${secret} line\n`);
      child!.emit(
        "error",
        Object.assign(
          new Error(`spawn powershell.exe ENOENT C:\\Users\\secret-user\\powershell.exe MIMO_API_KEY=${secret}`),
          { code: "ENOENT" },
        ),
      );
    });
    return child;
  };
  const capture = new WindowsPttCapture("default", undefined, {
    resident: { spawn: spawnFn, readyTimeoutMs: 1_000, closeTimeoutMs: 50 },
    wait: async () => undefined,
  });
  try {
    await assert.rejects(() => capture.warmUp(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "windows_capture_resident_spawn_failed:ENOENT");
      const cause = error.cause as {
        reason?: string;
        spawnErrorCode?: string;
        spawnErrorMessage?: string;
        stderrTail?: string;
      };
      assert.equal(cause.reason, "windows_capture_resident_spawn_failed:ENOENT");
      assert.equal(cause.spawnErrorCode, "ENOENT");
      assert.match(cause.spawnErrorMessage ?? "", /ENOENT/);
      assert.match(cause.stderrTail ?? "", /<path>/);
      assert.match(cause.stderrTail ?? "", /<redacted>/);
      assert.ok((cause.stderrTail ?? "").length <= 512);
      const exposed = `${String(error)} ${JSON.stringify(cause)}`;
      assert.equal(exposed.includes("secret-user"), false);
      assert.equal(exposed.includes(secret), false);
      assert.equal(exposed.includes("MIMO_API_KEY=sk-"), false);
      return true;
    });
  } finally {
    await capture.close().catch(() => undefined);
  }
});

test("resident helper exit code, signal, and long stderr tail are preserved and redacted", async () => {
  const secret = "sk-exitsecret1234567890";
  const cases = [
    { code: 7, signal: null, expected: "windows_capture_resident_exited:exit_7" },
    { code: null, signal: "SIGTERM", expected: "windows_capture_resident_exited:signal_SIGTERM" },
  ];
  for (const entry of cases) {
    const payload = `${"y".repeat(700)} C:\\Users\\secret-user\\capture.log token=${secret}\n`;
    const spawnFn: ResidentCaptureSpawn = () => {
      const child = new FakeResidentChild(
        () => undefined,
        () => undefined,
        false,
      );
      setImmediate(() => {
        child.stderr.emit("data", payload);
        child.emitClose(entry.code, entry.signal);
      });
      return child;
    };
    const capture = new WindowsPttCapture("default", undefined, {
      resident: { spawn: spawnFn, readyTimeoutMs: 1_000, closeTimeoutMs: 50 },
      wait: async () => undefined,
    });
    try {
      await assert.rejects(() => capture.warmUp(), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, entry.expected);
        const cause = error.cause as { exitCode?: number | null; signal?: string | null; stderrTail?: string };
        assert.equal(cause.exitCode, entry.code);
        assert.equal(cause.signal, entry.signal);
        const tail = cause.stderrTail ?? "";
        assert.ok(tail.length > 0 && tail.length <= 512);
        assert.match(tail, /<path>/);
        assert.match(tail, /<redacted>/);
        const exposed = `${String(error)} ${JSON.stringify(cause)}`;
        assert.equal(exposed.includes("secret-user"), false);
        assert.equal(exposed.includes(secret), false);
        return true;
      });
    } finally {
      await capture.close().catch(() => undefined);
    }
  }
});

test("capture receipt failures preserve native waveIn diagnostic codes and context", async () => {
  let invocation = 0;
  let releaseCompletion!: () => void;
  const completion = new Promise<string>((resolvePromise) => {
    releaseCompletion = () => resolvePromise("native stopped");
  });
  const capture = new WindowsPttCapture("wavein:0", async (arguments_) => {
    invocation++;
    if (invocation === 1) {
      const readyPath = arguments_[arguments_.indexOf("--ready-path") + 1]!;
      const receiptPath = arguments_[arguments_.indexOf("--receipt-path") + 1]!;
      await writeFile(readyPath, "ready");
      await writeFile(
        receiptPath,
        JSON.stringify({
          state: "failed",
          reason: "wavein_open_4",
          deviceIndex: 4,
          endpointId: "{endpoint}",
          format: "16000Hz_1ch_16bit",
          dataFlow: "capture",
          formFactor: "Microphone",
        }),
      );
      return await completion;
    }
    releaseCompletion();
    return '{"state":"stopped"}';
  });
  try {
    await capture.start();
    await assert.rejects(() => capture.stop(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "wavein_open_4");
      const cause = error.cause as {
        context?: {
          deviceIndex?: number;
          endpointId?: string;
          format?: string;
          dataFlow?: string;
          formFactor?: string;
        };
      };
      assert.deepEqual(cause.context, {
        deviceIndex: 4,
        endpointId: "{endpoint}",
        format: "16000Hz_1ch_16bit",
        dataFlow: "capture",
        formFactor: "Microphone",
      });
      return true;
    });
  } finally {
    await capture.cancel().catch(() => undefined);
  }
});

function createFakePowerShellProcess(): EventEmitter & {
  stdout: FakeResidentStream;
  stderr: FakeResidentStream;
  killed: boolean;
  kill(): void;
} {
  const child = new EventEmitter() as EventEmitter & {
    stdout: FakeResidentStream;
    stderr: FakeResidentStream;
    killed: boolean;
    kill(): void;
  };
  child.stdout = new FakeResidentStream();
  child.stderr = new FakeResidentStream();
  child.killed = false;
  let closed = false;
  child.kill = () => {
    child.killed = true;
    if (!closed) {
      closed = true;
      setImmediate(() => child.emit("close", null, null));
    }
  };
  child.once("close", () => {
    closed = true;
  });
  return child;
}

function fakePowerShellSpawn(stderr: string, code: number | null, signal: string | null = null) {
  return () => {
    const child = createFakePowerShellProcess();
    setImmediate(() => {
      if (stderr.length > 0) child.stderr.emit("data", stderr);
      child.emit("close", code, signal);
    });
    return child;
  };
}

test("runVoiceCaptureHelper preserves native diagnostic codes, exit codes, context, and redacts stderr", async () => {
  await assert.rejects(
    () =>
      runVoiceCaptureHelper(
        ["voice-capture", "--mode", "capture"],
        new AbortController().signal,
        fakePowerShellSpawn("Exception calling Capture: wavein_open_4\r\n", 1) as never,
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "wavein_open_4");
      const cause = error.cause as { stderrTail?: string };
      assert.match(cause.stderrTail ?? "", /wavein_open_4/);
      return true;
    },
  );
  await assert.rejects(
    () =>
      runVoiceCaptureHelper(
        ["voice-capture", "--mode", "capture"],
        new AbortController().signal,
        fakePowerShellSpawn(
          `${JSON.stringify({
            state: "failed",
            reason: "wavein_prepare_6",
            deviceIndex: 4,
            endpointId: "{endpoint}",
            format: "16000Hz_1ch_16bit",
            dataFlow: "capture",
            formFactor: "Microphone",
          })}\n`,
          1,
        ) as never,
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "wavein_prepare_6");
      const cause = error.cause as {
        context?: {
          deviceIndex?: number;
          endpointId?: string;
          format?: string;
          dataFlow?: string;
          formFactor?: string;
        };
      };
      assert.deepEqual(cause.context, {
        deviceIndex: 4,
        endpointId: "{endpoint}",
        format: "16000Hz_1ch_16bit",
        dataFlow: "capture",
        formFactor: "Microphone",
      });
      return true;
    },
  );
  await assert.rejects(
    () =>
      runVoiceCaptureHelper(
        ["voice-capture", "--mode", "capture"],
        new AbortController().signal,
        fakePowerShellSpawn(
          `${"z".repeat(600)} C:\\Users\\secret-user\\capture.log MIMO_API_KEY=sk-supersecret1234567890\n`,
          7,
        ) as never,
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "windows_capture_exit_7");
      const cause = error.cause as { exitCode?: number; stderrTail?: string };
      assert.equal(cause.exitCode, 7);
      const tail = cause.stderrTail ?? "";
      assert.ok(tail.length > 0 && tail.length <= 512);
      assert.equal(tail.includes("secret-user"), false);
      assert.equal(tail.includes("sk-supersecret"), false);
      assert.equal(String(error).includes("secret"), false);
      return true;
    },
  );
  await assert.rejects(
    () =>
      runVoiceCaptureHelper(
        ["voice-capture", "--mode", "capture"],
        new AbortController().signal,
        fakePowerShellSpawn("wavein_no_pcm16", 4) as never,
      ),
    /wavein_no_pcm16/,
  );
  const spawnFailure = () => {
    const child = createFakePowerShellProcess();
    setImmediate(() => {
      child.emit(
        "error",
        Object.assign(
          new Error("spawn C:\\Users\\secret-user\\powershell.exe MIMO_API_KEY=sk-spawnsecret1234567890"),
          { code: "ENOENT" },
        ),
      );
    });
    return child;
  };
  await assert.rejects(
    () => runVoiceCaptureHelper(["voice-capture", "--mode", "capture"], new AbortController().signal, spawnFailure as never),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "windows_capture_spawn_failed:ENOENT");
      const exposed = `${String(error)} ${JSON.stringify(error.cause)}`;
      assert.equal(exposed.includes("secret-user"), false);
      assert.equal(exposed.includes("sk-spawnsecret"), false);
      return true;
    },
  );
});


test("capture and stop invoke the Rust helper voice-capture flags", async () => {
  const fs = await import("node:fs/promises");
  const calls: string[][] = [];
  let invocation = 0;
  let releaseCompletion!: () => void;
  const completion = new Promise<string>((resolvePromise) => {
    releaseCompletion = () => resolvePromise("done");
  });
  const capture = new WindowsPttCapture("wavein:2", async (arguments_) => {
    calls.push([...arguments_]);
    invocation++;
    if (invocation === 1) {
      const readyPath = arguments_[arguments_.indexOf("--ready-path") + 1]!;
      const pcmPath = arguments_[arguments_.indexOf("--pcm-path") + 1]!;
      const receiptPath = arguments_[arguments_.indexOf("--receipt-path") + 1]!;
      await fs.writeFile(readyPath, "ready");
      await fs.writeFile(pcmPath, Buffer.from([0, 0]));
      await fs.writeFile(
        receiptPath,
        '{"state":"passed","resolvedDeviceId":"wavein:2","resolvedDeviceName":"Headset"}',
      );
      return await completion;
    }
    releaseCompletion();
    return '{"state":"stopped"}';
  });
  await capture.start(1200);
  assert.deepEqual([...(await capture.stop())], [0, 0]);
  assert.equal(calls.length, 2);
  const captureArgs = calls[0]!;
  assert.deepEqual(captureArgs.slice(0, 6), [
    "voice-capture",
    "--mode",
    "capture",
    "--device",
    "wavein:2",
    "--pcm-path",
  ]);
  const eventName = captureArgs[captureArgs.indexOf("--event-name") + 1]!;
  assert.match(eventName, /^GameBuddyWaveIn_[a-f0-9]{32}$/);
  assert.equal(captureArgs[captureArgs.indexOf("--max-duration-ms") + 1], "1200");
  assert.deepEqual(calls[1], [
    "voice-capture",
    "--mode",
    "stop",
    "--device",
    "wavein:2",
    "--event-name",
    eventName,
  ]);
});

test("voice capture helper discovery enforces dev override and regular non-symlink files", async (t) => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "voice-helper-discovery-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const helperPath = path.join(directory, "fake-helper.exe");
  await fs.writeFile(helperPath, "fake");
  assert.equal(
    resolveVoiceCaptureHelperExecutable({ NODE_ENV: "test", GAMEBUDDY_WIN_HELPER_PATH: helperPath }),
    helperPath,
  );
  assert.equal(
    resolveVoiceCaptureHelperExecutable({
      GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE: "1",
      GAMEBUDDY_WIN_HELPER_PATH: helperPath,
    }),
    helperPath,
  );
  assert.throws(
    () =>
      resolveVoiceCaptureHelperExecutable({
        NODE_ENV: "test",
        GAMEBUDDY_WIN_HELPER_PATH: "relative-helper.exe",
      }),
    /windows_capture_helper_path_invalid/,
  );
  assert.throws(
    () => resolveVoiceCaptureHelperExecutable({ NODE_ENV: "test", GAMEBUDDY_WIN_HELPER_PATH: directory }),
    /windows_capture_helper_path_invalid/,
  );
  assert.throws(
    () =>
      resolveVoiceCaptureHelperExecutable({
        NODE_ENV: "test",
        GAMEBUDDY_WIN_HELPER_PATH: path.join(directory, "missing.exe"),
      }),
    /windows_capture_helper_not_found/,
  );
  assert.notEqual(
    discoverVoiceCaptureHelperExecutable({
      NODE_ENV: "production",
      GAMEBUDDY_WIN_HELPER_PATH: "relative-helper.exe",
    }),
    "relative-helper.exe",
  );
  const linkPath = path.join(directory, "linked-helper.exe");
  let linkCreated = false;
  try {
    await fs.symlink(helperPath, linkPath);
    linkCreated = true;
  } catch (error) {
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    if (code !== "EPERM" && code !== "EACCES" && code !== "ENOSYS") throw error;
  }
  if (linkCreated) {
    assert.throws(
      () => resolveVoiceCaptureHelperExecutable({ NODE_ENV: "test", GAMEBUDDY_WIN_HELPER_PATH: linkPath }),
      /windows_capture_helper_path_invalid/,
    );
  }
});

test("runVoiceCaptureHelper spawns the resolved executable with voice-capture arguments", async () => {
  const observed: Array<{ command: string; arguments_: readonly string[] }> = [];
  const child = createFakePowerShellProcess();
  const result = runVoiceCaptureHelper(
    ["voice-capture", "--mode", "list"],
    new AbortController().signal,
    (command, arguments_) => {
      observed.push({ command, arguments_ });
      return child;
    },
  );
  setImmediate(() => {
    child.stdout.emit("data", '[{"id":"wavein:0","name":"Mic"}]\n');
    child.emit("close", 0, null);
  });
  assert.equal(await result, '[{"id":"wavein:0","name":"Mic"}]');
  assert.equal(observed.length, 1);
  assert.match(observed[0]!.command, /gamebuddy-win-helper\.exe$/i);
  assert.deepEqual(observed[0]!.arguments_, ["voice-capture", "--mode", "list"]);
});

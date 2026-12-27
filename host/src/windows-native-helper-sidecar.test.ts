import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { startCompanionControlServer } from "./companion-control-server.js";
import { WindowsNativeHelperError, resolveWindowsNativeHelperExecutable } from "./windows-native-helper-client.js";
import {
  WindowsNamedMutexBroker,
  WindowsNamedMutexBrokerError,
  windowsNamedMutexName,
} from "./windows-named-mutex-broker.js";

const hostRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(hostRoot, "..");
const localHelperPath = resolve(
  hostRoot,
  "native-rs",
  "gamebuddy-win-helper",
  "target",
  "x86_64-pc-windows-msvc",
  "release",
  "gamebuddy-win-helper.exe",
);
const helperCratePath = resolve(hostRoot, "native-rs", "gamebuddy-win-helper");

function resolveHelperPath(): string {
  const override = process.env.GAMEBUDDY_WIN_HELPER_PATH;
  if (override !== undefined && override.length > 0) {
    return override;
  }
  if (existsSync(localHelperPath)) {
    return localHelperPath;
  }
  const siblingHelperPath = resolve(
    repositoryRoot,
    "..",
    "platform-wave2a-helper-full",
    "host",
    "native-rs",
    "gamebuddy-win-helper",
    "target",
    "x86_64-pc-windows-msvc",
    "release",
    "gamebuddy-win-helper.exe",
  );
  if (existsSync(siblingHelperPath)) {
    return siblingHelperPath;
  }
  const build = spawnSync("cargo", ["build", "--release", "--target", "x86_64-pc-windows-msvc"], {
    cwd: helperCratePath,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
  });
  if (build.status !== 0 || !existsSync(localHelperPath)) {
    throw new Error(`unable to build helper: ${build.stderr ?? build.error?.message ?? "unknown failure"}`);
  }
  return localHelperPath;
}

const helperPath = resolveHelperPath();

const unique = () => `test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
const delay = (ms: number) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms));

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  throw new Error(`${label}_timeout`);
}

function uniqueLaunch(prefix: string): { pipeName: string; launchToken: string } {
  const suffix = `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return {
    pipeName: `${prefix}_${suffix}`,
    launchToken: `token_${suffix}_${Math.random().toString(36).slice(2, 12)}`,
  };
}

class PipeClient {
  private readonly lines: string[] = [];
  private readonly pending: Array<{ resolve: (line: string) => void; reject: (error: Error) => void }> = [];
  private failure: Error | undefined;
  public constructor(private readonly socket: Socket) {
    socket.setEncoding("utf8");
    const readline = createInterface({ input: socket, crlfDelay: Infinity, terminal: false });
    readline.on("line", (line) => this.handleLine(line));
    socket.on("error", (error: Error) => this.handleFailure(error));
    socket.on("close", () => this.handleFailure(new Error("control_pipe_socket_closed")));
  }
  private handleLine(line: string): void {
    const waiter = this.pending.shift();
    if (waiter !== undefined) waiter.resolve(line);
    else this.lines.push(line);
  }
  private handleFailure(error: Error): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    for (const waiter of this.pending.splice(0)) waiter.reject(error);
  }
  private nextLine(timeoutMs: number): Promise<string> {
    const buffered = this.lines.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    if (this.failure !== undefined) return Promise.reject(this.failure);
    return new Promise<string>((resolveLine, rejectLine) => {
      let timer: NodeJS.Timeout | undefined;
      const waiter = {
        resolve: (line: string) => {
          if (timer !== undefined) clearTimeout(timer);
          resolveLine(line);
        },
        reject: (error: Error) => {
          if (timer !== undefined) clearTimeout(timer);
          rejectLine(error);
        },
      };
      this.pending.push(waiter);
      timer = setTimeout(() => {
        const index = this.pending.indexOf(waiter);
        if (index >= 0) this.pending.splice(index, 1);
        rejectLine(new Error("control_pipe_reply_timeout"));
      }, timeoutMs);
    });
  }
  public async request(payload: unknown, timeoutMs = 5_000): Promise<Record<string, unknown>> {
    const line = await this.sendRaw(JSON.stringify(payload), timeoutMs);
    return JSON.parse(line) as Record<string, unknown>;
  }
  public async sendRaw(line: string, timeoutMs = 5_000): Promise<string> {
    if (this.failure !== undefined) throw this.failure;
    this.socket.write(`${line}\n`);
    return await this.nextLine(timeoutMs);
  }
  public close(): void {
    this.socket.destroy();
  }
}

async function connectControlPipe(pipeName: string, timeoutMs = 10_000): Promise<PipeClient> {
  const path = `\\\\.\\pipe\\${pipeName}`;
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const socket = await new Promise<Socket>((resolveSocket, rejectSocket) => {
        const candidate = createConnection(path);
        const timer = setTimeout(() => {
          candidate.destroy();
          rejectSocket(new Error("control_pipe_connect_timeout"));
        }, timeoutMs);
        const onError = (error: Error) => {
          clearTimeout(timer);
          candidate.destroy();
          rejectSocket(error);
        };
        candidate.once("error", onError);
        candidate.once("connect", () => {
          clearTimeout(timer);
          candidate.removeListener("error", onError);
          resolveSocket(candidate);
        });
      });
      return new PipeClient(socket);
    } catch (error) {
      lastError = error;
      await delay(25);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("control_pipe_connect_timeout");
}

test("Rust mutex broker acquires, releases and closes cleanly", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows named mutex sidecar requires Windows");
    return;
  }
  const previous = process.env.GAMEBUDDY_WIN_HELPER_PATH;
  const previousAllowOverride = process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE;
  process.env.GAMEBUDDY_WIN_HELPER_PATH = helperPath;
  process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = "1";
  let broker: WindowsNamedMutexBroker;
  try {
    broker = new WindowsNamedMutexBroker();
  } finally {
    if (previous === undefined) delete process.env.GAMEBUDDY_WIN_HELPER_PATH;
    else process.env.GAMEBUDDY_WIN_HELPER_PATH = previous;
    if (previousAllowOverride === undefined) delete process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE;
    else process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = previousAllowOverride;
  }
  const name = windowsNamedMutexName(unique());
  try {
    const lease = await broker.acquire(name);
    assert.equal(lease.name, name);
    assert.equal(lease.disposition, "acquired");
    await lease.release();
    await broker.close();
    assert.equal(
      (broker as unknown as { child?: { exitCode?: number | null } }).child?.exitCode,
      0,
      "helper must exit 0 after EOF on close",
    );
  } finally {
    await broker.close().catch(() => undefined);
  }
});

test("Rust mutex broker rejects a duplicate acquire for an already owned name", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows named mutex sidecar requires Windows");
    return;
  }
  const broker = new WindowsNamedMutexBroker({ nativeHelperPath: helperPath });
  const name = windowsNamedMutexName(unique());
  try {
    const lease = await broker.acquire(name);
    await assert.rejects(
      broker.acquire(name),
      (error: unknown) =>
        error instanceof WindowsNamedMutexBrokerError && error.code === "windows_named_mutex_already_owned",
      "duplicate acquire must be refused by the broker",
    );
    await lease.release();
  } finally {
    await broker.close().catch(() => undefined);
  }
});

test("Rust mutex broker settles AbortSignal before and during contention without leaking the mutex", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows named mutex sidecar requires Windows");
    return;
  }
  const name = windowsNamedMutexName(unique());
  const preAborted = new AbortController();
  preAborted.abort();
  const idle = new WindowsNamedMutexBroker({ nativeHelperPath: helperPath });
  try {
    await assert.rejects(
      idle.acquire(name, { signal: preAborted.signal }),
      (error: unknown) =>
        error instanceof WindowsNamedMutexBrokerError && error.code === "windows_named_mutex_cancelled",
    );
  } finally {
    await idle.close();
  }

  const holder = new WindowsNamedMutexBroker({ nativeHelperPath: helperPath });
  const contender = new WindowsNamedMutexBroker({ nativeHelperPath: helperPath });
  try {
    const held = await holder.acquire(name);
    const abort = new AbortController();
    const pending = contender.acquire(name, { timeoutMs: 5_000, signal: abort.signal });
    const rejection = assert.rejects(
      pending,
      (error: unknown) =>
        error instanceof WindowsNamedMutexBrokerError && error.code === "windows_named_mutex_cancelled",
    );
    await delay(100);
    abort.abort();
    await rejection;
    await held.release();
  } finally {
    await contender.close().catch(() => undefined);
    await holder.close().catch(() => undefined);
  }

  const fresh = new WindowsNamedMutexBroker({ nativeHelperPath: helperPath });
  try {
    const reacquired = await fresh.acquire(name, { timeoutMs: 2_000 });
    assert.equal(reacquired.disposition, "acquired");
    await reacquired.release();
  } finally {
    await fresh.close().catch(() => undefined);
  }
});

test("explicit invalid GAMEBUDDY_WIN_HELPER_PATH fails closed without falling back to PowerShell", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows named mutex sidecar requires Windows");
    return;
  }
  const previous = process.env.GAMEBUDDY_WIN_HELPER_PATH;
  const previousAllowOverride = process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE;
  try {
    process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = "1";
    process.env.GAMEBUDDY_WIN_HELPER_PATH = "relative\\gamebuddy-win-helper.exe";
    assert.throws(
      () => resolveWindowsNativeHelperExecutable(process.env, import.meta.url),
      (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "invalid_helper_path",
    );
    const relativeBroker = new WindowsNamedMutexBroker();
    try {
      await assert.rejects(
        relativeBroker.acquire(windowsNamedMutexName(unique())),
        (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "invalid_helper_path",
      );
      assert.equal((relativeBroker as unknown as { child?: unknown }).child, undefined);
    } finally {
      await relativeBroker.close();
    }

    const missingHelperPath = join(tmpdir(), "gb-sidecar-missing-helper", "gamebuddy-win-helper.exe");
    process.env.GAMEBUDDY_WIN_HELPER_PATH = missingHelperPath;
    assert.throws(
      () => resolveWindowsNativeHelperExecutable(process.env, import.meta.url),
      (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "helper_not_found",
    );
    const missingBroker = new WindowsNamedMutexBroker();
    try {
      await assert.rejects(
        missingBroker.acquire(windowsNamedMutexName(unique())),
        (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "helper_not_found",
      );
      assert.equal((missingBroker as unknown as { child?: unknown }).child, undefined);
    } finally {
      await missingBroker.close();
    }
  } finally {
    if (previous === undefined) delete process.env.GAMEBUDDY_WIN_HELPER_PATH;
    else process.env.GAMEBUDDY_WIN_HELPER_PATH = previous;
    if (previousAllowOverride === undefined) delete process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE;
    else process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = previousAllowOverride;
  }
});

test("control server fails closed on an explicit invalid GAMEBUDDY_WIN_HELPER_PATH", (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows control pipe sidecar requires Windows");
    return;
  }
  const previous = process.env.GAMEBUDDY_WIN_HELPER_PATH;
  const previousAllowOverride = process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE;
  try {
    process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = "1";
    process.env.GAMEBUDDY_WIN_HELPER_PATH = "relative\\gamebuddy-win-helper.exe";
    const launch = uniqueLaunch("gb_ctl_invalid");
    const target = {
      acceptPlayerInput: async () => undefined,
      stopAll: () => ({ admission: { accepted: true }, settled: Promise.resolve() }),
    };
    assert.throws(
      () =>
        startCompanionControlServer(launch, target, {
          platform: "win32",
          requestTimeoutMs: 100,
        }),
      (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "invalid_helper_path",
    );
  } finally {
    if (previous === undefined) delete process.env.GAMEBUDDY_WIN_HELPER_PATH;
    else process.env.GAMEBUDDY_WIN_HELPER_PATH = previous;
    if (previousAllowOverride === undefined) delete process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE;
    else process.env.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE = previousAllowOverride;
  }
});

test("raw mutex-broker stdin answers empty and null lines with protocol errors and exits 0 on EOF", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows named mutex sidecar requires Windows");
    return;
  }
  const child = spawn(helperPath, ["mutex-broker"], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.setEncoding("utf8");
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity, terminal: false });
  const iterator = lines[Symbol.asyncIterator]();
  const nextLine = async (): Promise<string> => {
    const next = await iterator.next();
    assert.equal(next.done, false, "helper stdout ended before the expected protocol reply");
    return next.value as string;
  };
  try {
    child.stdin.write("\n");
    assert.deepEqual(JSON.parse(await nextLine()), {
      id: "",
      ok: false,
      code: "invalid_protocol_json",
    });
    child.stdin.write("null\n");
    assert.deepEqual(JSON.parse(await nextLine()), {
      id: "",
      ok: false,
      code: "invalid_protocol_shape",
    });
    assert.equal(child.exitCode, null, "protocol error replies must not crash the helper");
    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
      const timer = setTimeout(() => rejectExit(new Error("mutex_broker_eof_timeout")), 5_000);
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolveExit(code);
      });
    });
    assert.equal(exitCode, 0, "stdin EOF must exit cleanly with code 0");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});

test("real control-pipe helper serves hello, player_input and stop_all over the named pipe", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows control pipe sidecar requires Windows");
    return;
  }
  const launch = uniqueLaunch("gb_ctl_pipe");
  const receivedAwait: Array<Readonly<{ sourceEventId: string; text: string; locale: string }>> = [];
  let stopCalls = 0;
  const target = {
    acceptPlayerInput: async (input: Readonly<{ sourceEventId: string; text: string; locale: string }>) => {
      receivedAwait.push(input);
      return { accepted: true, turnOutcome: "completed" as const };
    },
    stopAll: () => {
      stopCalls += 1;
      return { admission: { accepted: true }, outcome: "no_active_turn" as const, settled: Promise.resolve() };
    },
  };
  const server = startCompanionControlServer(launch, target, {
    platform: "win32",
    nativeHelperPath: helperPath,
    requestTimeoutMs: 5_000,
  });
  let client: PipeClient | undefined;
  try {
    client = await connectControlPipe(launch.pipeName);
    const hello = await client.request({
      type: "hello",
      protocolVersion: 1,
      launchToken: launch.launchToken,
    });
    assert.deepEqual(hello, {
      ok: true,
      runtimeInstanceId: server.runtimeInstanceId,
      protocolVersion: 1,
    });
    const runtimeInstanceId = hello.runtimeInstanceId as string;

    const input = await client.request({
      type: "player_input",
      requestId: "request_pipe_1",
      runtimeInstanceId,
      sourceEventId: "source_pipe_1",
      text: "hello companion",
      locale: "en-US",
    });
    assert.deepEqual(input, { ok: true, accepted: "player_input", turnOutcome: "completed" });
    assert.equal(receivedAwait.length, 1);
    assert.equal(receivedAwait[0]!.text, "hello companion");

    const stop = await client.request({
      type: "stop_all",
      requestId: "request_stop_pipe_1",
      runtimeInstanceId,
      stopId: "stop_pipe_1",
      sourceEventId: "source_stop_pipe_1",
    });
    assert.deepEqual(stop, { ok: true, accepted: "no_active_turn" });
    assert.equal(stopCalls, 1);

    client.close();
    client = undefined;
    await server.close();
  } finally {
    client?.close();
    await server.close().catch(() => undefined);
  }
});

test("real control-pipe helper rejects invalid launch tokens and a second connection cannot hijack the token", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows control pipe sidecar requires Windows");
    return;
  }
  const launch = uniqueLaunch("gb_ctl_claim");
  const target = {
    acceptPlayerInput: async () => undefined,
    stopAll: () => ({ admission: { accepted: true }, settled: Promise.resolve() }),
  };
  const server = startCompanionControlServer(launch, target, {
    platform: "win32",
    nativeHelperPath: helperPath,
    requestTimeoutMs: 5_000,
  });
  let first: PipeClient | undefined;
  let second: PipeClient | undefined;
  try {
    first = await connectControlPipe(launch.pipeName);
    const rejected = await first.request({
      type: "hello",
      protocolVersion: 1,
      launchToken: `wrong_${launch.launchToken.slice(6)}`,
    });
    assert.deepEqual(rejected, { ok: false, code: "control_hello_rejected" });

    const claimed = await first.request({
      type: "hello",
      protocolVersion: 1,
      launchToken: launch.launchToken,
    });
    assert.equal(claimed.ok, true);
    const runtimeInstanceId = claimed.runtimeInstanceId as string;
    first.close();
    first = undefined;

    second = await connectControlPipe(launch.pipeName);
    const hijack = await second.request({
      type: "hello",
      protocolVersion: 1,
      launchToken: launch.launchToken,
    });
    assert.deepEqual(hijack, { ok: false, code: "control_hello_rejected" });

    const unauthorized = await second.request({
      type: "player_input",
      requestId: "request_after_reject",
      runtimeInstanceId,
      sourceEventId: "source_after_reject",
      text: "must not be accepted",
      locale: "en-US",
    });
    assert.deepEqual(unauthorized, { ok: false, code: "control_hello_required" });
    second.close();
    second = undefined;
    await server.close();
  } finally {
    first?.close();
    second?.close();
    await server.close().catch(() => undefined);
  }
});

test("spawned control helper environment strips launcher control token and pipe", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows control pipe sidecar requires Windows");
    return;
  }
  const launch = uniqueLaunch("gb_ctl_env");
  const tempDir = mkdtempSync(join(tmpdir(), "gb-control-env-"));
  const dumpPath = join(tempDir, "child-environment.json");
  const preloadPath = join(tempDir, "capture-environment.cjs");
  writeFileSync(
    preloadPath,
    'require("node:fs").writeFileSync(process.env.ENV_DUMP_PATH, JSON.stringify(process.env));\n',
    "utf8",
  );
  const saved = {
    token: process.env.GAMEBUDDY_CONTROL_TOKEN,
    pipe: process.env.GAMEBUDDY_CONTROL_PIPE,
    nodeOptions: process.env.NODE_OPTIONS,
    dumpPath: process.env.ENV_DUMP_PATH,
  };
  const restore = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    process.env.GAMEBUDDY_CONTROL_TOKEN = launch.launchToken;
    process.env.GAMEBUDDY_CONTROL_PIPE = launch.pipeName;
    process.env.ENV_DUMP_PATH = dumpPath;
    process.env.NODE_OPTIONS = `--require=${preloadPath}`;
    const target = {
      acceptPlayerInput: async () => undefined,
      stopAll: () => ({ admission: { accepted: true }, settled: Promise.resolve() }),
    };
    const server = startCompanionControlServer(launch, target, {
      platform: "win32",
      nativeHelperPath: process.execPath,
      requestTimeoutMs: 500,
    });
    try {
      await waitFor(() => existsSync(dumpPath), 5_000, "control_helper_environment_capture");
      const childEnvironment = JSON.parse(readFileSync(dumpPath, "utf8")) as Record<string, string>;
      assert.equal(childEnvironment.ENV_DUMP_PATH, dumpPath, "environment probe must run in the spawned helper");
      assert.equal(
        Object.hasOwn(childEnvironment, "GAMEBUDDY_CONTROL_TOKEN"),
        false,
        "GAMEBUDDY_CONTROL_TOKEN must not leak into the spawned helper process environment",
      );
      assert.equal(
        Object.hasOwn(childEnvironment, "GAMEBUDDY_CONTROL_PIPE"),
        false,
        "GAMEBUDDY_CONTROL_PIPE must not leak into the spawned helper process environment",
      );
    } finally {
      await server.close().catch(() => undefined);
    }
  } finally {
    restore("GAMEBUDDY_CONTROL_TOKEN", saved.token);
    restore("GAMEBUDDY_CONTROL_PIPE", saved.pipe);
    restore("NODE_OPTIONS", saved.nodeOptions);
    restore("ENV_DUMP_PATH", saved.dumpPath);
    rmSync(tempDir, { recursive: true, force: true });
  }
});

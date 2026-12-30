import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isRecord } from "./windows-audio.js";

const MAX_CAPTURE_BYTES = 960_000;
const HELPER_TIMEOUT_MS = 65_000;
const MAX_DIAGNOSTIC_TAIL_LENGTH = 512;
const MAX_DIAGNOSTIC_BUFFER_LENGTH = 2_048;
const SAFE_DIAGNOSTIC_TOKEN = /^[a-z0-9_:-]{1,96}$/i;
const HELPER_EXECUTABLE_NAME = "gamebuddy-win-helper.exe";
const HELPER_SUBCOMMAND = "voice-capture";
const HELPER_OVERRIDE_ENV = "GAMEBUDDY_WIN_HELPER_PATH";
const HELPER_CANDIDATE_URLS = Object.freeze([
  `../../native/windows-native-helper/win-x64/${HELPER_EXECUTABLE_NAME}`,
  `../../../host/native-rs/gamebuddy-win-helper/target/x86_64-pc-windows-msvc/release/${HELPER_EXECUTABLE_NAME}`,
  `../../../../host/native-rs/gamebuddy-win-helper/target/x86_64-pc-windows-msvc/release/${HELPER_EXECUTABLE_NAME}`,
  `../../../host/native-rs/gamebuddy-win-helper/.dist/win-x64/${HELPER_EXECUTABLE_NAME}`,
  `../../../../host/native-rs/gamebuddy-win-helper/.dist/win-x64/${HELPER_EXECUTABLE_NAME}`,
]);

function devHelperOverrideAllowed(environment: NodeJS.ProcessEnv): boolean {
  return environment.NODE_ENV === "test" || environment.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE === "1";
}

function helperFileState(path: string): "file" | "missing" | "invalid" {
  let stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    return isRecord(error) && error.code === "ENOENT" ? "missing" : "invalid";
  }
  return !stats.isSymbolicLink() && stats.isFile() ? "file" : "invalid";
}

/** Resolves the WinMM capture helper executable without a shell; the packaged
 * generation copies it under native/windows-native-helper/win-x64. */
export function discoverVoiceCaptureHelperExecutable(
  environment: NodeJS.ProcessEnv = process.env,
  moduleUrl: string = import.meta.url,
): string | undefined {
  const configured = environment[HELPER_OVERRIDE_ENV];
  if (configured !== undefined && devHelperOverrideAllowed(environment)) {
    if (!isAbsolute(configured)) throw new Error("windows_capture_helper_path_invalid");
    const state = helperFileState(configured);
    if (state === "missing") throw new Error("windows_capture_helper_not_found");
    if (state !== "file") throw new Error("windows_capture_helper_path_invalid");
    return configured;
  }
  for (const candidateUrl of HELPER_CANDIDATE_URLS) {
    const candidate = fileURLToPath(new URL(candidateUrl, moduleUrl));
    if (helperFileState(candidate) === "file") return candidate;
  }
  return undefined;
}

export function resolveVoiceCaptureHelperExecutable(
  environment: NodeJS.ProcessEnv = process.env,
  moduleUrl: string = import.meta.url,
): string {
  const resolved = discoverVoiceCaptureHelperExecutable(environment, moduleUrl);
  if (resolved === undefined) throw new Error("windows_capture_helper_not_found");
  return resolved;
}

function helperCommandFor(spawnWorker: ResidentCaptureSpawn | undefined): string {
  return spawnWorker === undefined
    ? resolveVoiceCaptureHelperExecutable()
    : (discoverVoiceCaptureHelperExecutable() ?? HELPER_EXECUTABLE_NAME);
}

export type WindowsInputDevice = Readonly<{
  id: string;
  name: string;
  isLoopback?: boolean;
  endpointId?: string;
}>;
export type WindowsInputSelection = "default" | `wavein:${number}` | `wasapi:${string}`;
export type WindowsInputProbe = Readonly<{
  selection: WindowsInputSelection;
  resolvedDevice: WindowsInputDevice;
  pcm16Bytes: number;
}>;
export type WindowsCaptureCleanupFailure = Readonly<{
  phase: "native" | "filesystem";
  code: "native_completion_failed" | "filesystem_remove_failed" | "filesystem_absence_unverified";
  attempts: number;
}>;
export class WindowsCaptureCleanupError extends Error {
  public readonly code = "windows_capture_cleanup_failed";
  public constructor(public readonly failures: readonly WindowsCaptureCleanupFailure[]) {
    super("windows_capture_cleanup_failed");
    this.name = "WindowsCaptureCleanupError";
  }
}
type CommandRunner = (arguments_: readonly string[], signal: AbortSignal) => Promise<string>;
export interface CaptureFileSystem {
  mkdtemp(prefix: string): Promise<string>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  readFile(path: string): Promise<Uint8Array>;
  rm(path: string, options: { recursive: boolean; force: boolean }): Promise<void>;
  stat(path: string): Promise<{ isFile(): boolean }>;
}
export type ResidentCaptureSpawnChild = {
  stdin: {
    write(chunk: string, callback?: (error?: Error | null) => void): unknown;
    end(): void;
  };
  stdout: {
    setEncoding(encoding: string): unknown;
    on(event: string, listener: (...args: any[]) => void): unknown;
  };
  stderr: {
    setEncoding(encoding: string): unknown;
    on(event: string, listener: (...args: any[]) => void): unknown;
  };
  once(event: string, listener: (...args: any[]) => void): unknown;
  kill(): unknown;
};
export type ResidentCaptureSpawn = (
  command: string,
  arguments_: readonly string[],
  options: { windowsHide: boolean; stdio: ["pipe", "pipe", "pipe"] },
) => ResidentCaptureSpawnChild;
export type WindowsResidentCaptureOptions = Readonly<{
  spawn?: ResidentCaptureSpawn;
  readyTimeoutMs?: number;
  closeTimeoutMs?: number;
}>;
export type WindowsPttCaptureOptions = Readonly<{
  fileSystem?: CaptureFileSystem;
  wait?: (milliseconds: number) => Promise<void>;
  cleanupRetryDelaysMs?: readonly number[];
  resident?: false | WindowsResidentCaptureOptions;
}>;
const defaultFileSystem: CaptureFileSystem = { mkdtemp, readFile, rm, stat };
const DEFAULT_CLEANUP_RETRY_DELAYS_MS = Object.freeze([25, 100]);

/** Windows waveIn PTT adapter: no ambient capture, no frame persistence, no fallback endpoint. */
export class WindowsPttCapture {
  #active: ActiveCapture | undefined;
  #lastResolvedDevice: WindowsInputDevice | undefined;
  #residentWorker: ResidentCaptureSession | undefined;
  #closed = false;
  private readonly run: CommandRunner;
  private readonly residentOptions: WindowsResidentCaptureOptions | false;
  private readonly fileSystem: CaptureFileSystem;
  private readonly wait: (milliseconds: number) => Promise<void>;
  private readonly cleanupRetryDelaysMs: readonly number[];
  public constructor(
    public readonly device: WindowsInputSelection,
    run?: CommandRunner,
    options: WindowsPttCaptureOptions = {},
  ) {
    validateSelection(device);
    this.run = run ?? runVoiceCaptureHelper;
    this.residentOptions =
      run !== undefined || options.resident === false
        ? false
        : options.resident === undefined
          ? Object.freeze({})
          : options.resident;
    this.fileSystem = options.fileSystem ?? defaultFileSystem;
    this.wait = options.wait ?? delay;
    this.cleanupRetryDelaysMs = options.cleanupRetryDelaysMs ?? DEFAULT_CLEANUP_RETRY_DELAYS_MS;
    if (this.cleanupRetryDelaysMs.some((milliseconds) => !Number.isSafeInteger(milliseconds) || milliseconds < 0))
      throw new Error("invalid_capture_cleanup_retry_delays");
  }
  public get active(): boolean {
    return this.#active !== undefined;
  }
  /** Resolved only after a completed native PTT capture; no device is guessed. */
  public get lastResolvedDevice(): WindowsInputDevice | undefined {
    return this.#lastResolvedDevice;
  }

  /**
   * Starts the resident waveIn helper without opening the device. The helper
   * compiles its WinMM/Core Audio bridge once and then waits on stdin; zero
   * ambient recording happens until an explicit start() capture command.
   */
  public async warmUp(): Promise<void> {
    if (this.residentOptions === false) return;
    if (this.#closed) throw new Error("capture_closed");
    await this.ensureResidentWorker();
  }

  /** Cancels any active capture and tears down the resident helper cleanly. */
  public async close(): Promise<void> {
    let failure: unknown;
    try {
      if (this.#active !== undefined) await this.cancel();
    } catch (error) {
      failure = error;
    } finally {
      this.#closed = true;
      const worker = this.#residentWorker;
      this.#residentWorker = undefined;
      if (worker !== undefined) await worker.close().catch(() => undefined);
    }
    if (failure !== undefined) throw failure;
  }

  private async ensureResidentWorker(): Promise<ResidentCaptureSession> {
    if (this.residentOptions === false) throw new Error("resident_capture_disabled");
    if (this.#residentWorker !== undefined && this.#residentWorker.healthy) return this.#residentWorker;
    if (this.#residentWorker !== undefined) {
      const stale = this.#residentWorker;
      this.#residentWorker = undefined;
      await stale.close().catch(() => undefined);
    }
    const worker = new ResidentCaptureSession(
      this.device,
      helperCommandFor(this.residentOptions.spawn),
      this.residentOptions.spawn ?? defaultResidentCaptureSpawn,
      this.residentOptions.readyTimeoutMs ?? 15_000,
      this.residentOptions.closeTimeoutMs ?? 2_000,
    );
    this.#residentWorker = worker;
    try {
      await worker.start();
      return worker;
    } catch (error) {
      if (this.#residentWorker === worker) this.#residentWorker = undefined;
      await worker.close().catch(() => undefined);
      throw error;
    }
  }

  public async start(maxDurationMs = 30_000): Promise<void> {
    if (this.#closed) throw new Error("capture_closed");
    if (this.#active !== undefined) throw new Error("capture_already_active");
    if (!Number.isInteger(maxDurationMs) || maxDurationMs < 100 || maxDurationMs > 30_000)
      throw new Error("invalid_capture_duration");
    const completion = deferred<string>();
    const active: ActiveCapture = {
      controller: new AbortController(),
      completion: completion.promise,
      settleCompletion: completion,
      cancelRequested: false,
      nativeStarted: false,
      startupReady: deferred<void>(),
    };
    // Publish the operation before mkdtemp's first await. cancel() can now
    // linearize against startup and prevent the native helper from launching.
    this.#active = active;
    try {
      active.directory = await this.fileSystem.mkdtemp(join(tmpdir(), "gamebuddy-wavein-"));
      if (active.cancelRequested) {
        active.settleCompletion.resolve("capture_cancelled");
        active.startupReady.resolve();
        await this.cleanup(active);
        throw new Error("capture_cancelled");
      }
      const residentWorker =
        this.residentOptions === false ? undefined : await this.ensureResidentWorker();
      if (active.cancelRequested) {
        active.settleCompletion.resolve("capture_cancelled");
        active.startupReady.resolve();
        await this.cleanup(active);
        throw new Error("capture_cancelled");
      }
      active.eventName = `GameBuddyWaveIn_${randomUUID().replaceAll("-", "")}`;
      active.pcmPath = join(active.directory, "capture.pcm");
      const readyPath = join(active.directory, "capture.ready");
      active.receiptPath = join(active.directory, "capture.receipt.json");
      active.nativeStarted = true;
      let nativeCompletion: Promise<string>;
      try {
        if (residentWorker !== undefined) {
          const handle = residentWorker.capture({
            requestId: active.eventName,
            pcmPath: active.pcmPath,
            readyPath,
            receiptPath: active.receiptPath,
            maxDurationMs,
          });
          active.resident = handle;
          nativeCompletion = handle.completion;
        } else {
          nativeCompletion = this.run(
            [
              HELPER_SUBCOMMAND,
              "--mode",
              "capture",
              "--device",
              this.device,
              "--pcm-path",
              active.pcmPath,
              "--ready-path",
              readyPath,
              "--receipt-path",
              active.receiptPath,
              "--event-name",
              active.eventName,
              "--max-duration-ms",
              String(maxDurationMs),
            ],
            active.controller.signal,
          );
        }
      } catch (error) {
        nativeCompletion = Promise.reject(error);
      }
      // Keep one stable completion promise so cancel() during mkdtemp can
      // safely await startup without racing assignment of a native promise.
      void nativeCompletion.then(completion.resolve, completion.reject);
      void active.completion.catch(() => undefined);
      active.startupReady.resolve();
      // Do not report capturing until the wave driver opened, allocated and
      // started its buffer. The helper writes no PCM until PTT stop.
      await waitForFile(readyPath, active.completion, 5_000, this.fileSystem, this.wait);
    } catch (error) {
      if (!active.nativeStarted) active.settleCompletion.resolve("capture_cancelled");
      active.startupReady.resolve();
      try {
        await this.cleanup(active);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          captureDiagnosticReason("windows_capture_start_failed", error),
          { cause: error },
        );
      }
      throw error;
    }
  }

  public async stop(): Promise<Uint8Array> {
    const active = this.requireActive();
    if (active.eventName === undefined || active.pcmPath === undefined || active.receiptPath === undefined)
      throw new Error("capture_not_ready");
    let result: Uint8Array | undefined;
    let failure: unknown;
    try {
      if (active.resident !== undefined) {
        active.resident.stop();
      } else {
        await this.run(
          [HELPER_SUBCOMMAND, "--mode", "stop", "--device", this.device, "--event-name", active.eventName],
          new AbortController().signal,
        );
      }
      await active.completion;
      const receipt = parseCaptureReceipt(await this.fileSystem.readFile(active.receiptPath, "utf8"));
      rejectLoopbackCapture(receipt.resolvedDevice);
      this.#lastResolvedDevice = receipt.resolvedDevice;
      const pcm16 = await this.fileSystem.readFile(active.pcmPath);
      if (pcm16.byteLength === 0 || pcm16.byteLength > MAX_CAPTURE_BYTES || pcm16.byteLength % 2 !== 0)
        throw new Error("invalid_capture_pcm16");
      result = Uint8Array.from(pcm16);
    } catch (error) {
      failure = error;
    }
    try {
      await this.cleanup(active);
    } catch (cleanupError) {
      throw failure === undefined
        ? cleanupError
        : new AggregateError([failure, cleanupError], "windows_capture_stop_failed");
    }
    if (failure !== undefined) throw failure;
    return result!;
  }

  public async cancel(): Promise<void> {
    const active = this.#active;
    if (active === undefined) return;
    active.cancelRequested = true;
    active.controller.abort("capture_cancelled");
    if (active.resident !== undefined) {
      active.resident.cancel();
    } else if (active.eventName !== undefined) {
      try {
        await this.run(
          [HELPER_SUBCOMMAND, "--mode", "stop", "--device", this.device, "--event-name", active.eventName],
          new AbortController().signal,
        );
      } catch {
        /* The native process may already have exited; completion is still awaited below. */
      }
    } else {
      // The startup continuation will resolve completion after mkdtemp returns.
      // cleanup() intentionally waits for that continuation before rm.
    }
    await this.cleanup(active);
  }

  private requireActive(): ActiveCapture {
    if (this.#active === undefined) throw new Error("capture_not_active");
    return this.#active;
  }
  private async cleanup(active: ActiveCapture): Promise<void> {
    const existing = cleanupPromises.get(active);
    if (existing !== undefined) return existing;
    active.controller.abort("capture_finished");
    const cleanup = (async () => {
      const failures: WindowsCaptureCleanupFailure[] = [];
      await active.startupReady.promise;
      try {
        await active.completion;
      } catch (error) {
        if (active.nativeStarted && !isExpectedCancellation(error))
          failures.push({ phase: "native", code: "native_completion_failed", attempts: 1 });
      }
      if (active.directory !== undefined) {
        const filesystemFailure = await removeCaptureDirectory(
          active.directory,
          this.fileSystem,
          this.wait,
          this.cleanupRetryDelaysMs,
        );
        if (filesystemFailure !== undefined) failures.push(filesystemFailure);
      }
      if (this.#active === active) this.#active = undefined;
      if (failures.length > 0) throw new WindowsCaptureCleanupError(failures);
    })();
    cleanupPromises.set(active, cleanup);
    return cleanup;
  }
}
type ActiveCapture = {
  directory?: string;
  eventName?: string;
  pcmPath?: string;
  receiptPath?: string;
  resident?: ResidentCaptureHandle;
  controller: AbortController;
  completion: Promise<string>;
  settleCompletion: ReturnType<typeof deferred<string>>;
  cancelRequested: boolean;
  nativeStarted: boolean;
  startupReady: ReturnType<typeof deferred<void>>;
};
type ResidentCaptureHandle = Readonly<{ completion: Promise<string>; stop(): void; cancel(): void }>;

class ResidentCaptureSession {
  readonly #child: ResidentCaptureSpawnChild;
  readonly #ready = deferred<void>();
  readonly #exit = deferred<void>();
  readonly #pending = new Map<string, ReturnType<typeof deferred<string>>>();
  readonly #readyTimeoutMs: number;
  readonly #closeTimeoutMs: number;
  #buffer = "";
  #stderrBuffer = "";
  #readySettled = false;
  #failedReason: string | undefined;
  #failureContext: ResidentFailureContext | undefined;
  #spawnFailure: Readonly<{ code?: string; message: string }> | undefined;
  #exitCode: number | null | undefined;
  #exitSignal: string | null | undefined;
  #closed = false;
  #exited = false;
  #started = false;

  public constructor(
    device: WindowsInputSelection,
    helperPath: string,
    spawnWorker: ResidentCaptureSpawn,
    readyTimeoutMs: number,
    closeTimeoutMs: number,
  ) {
    this.#readyTimeoutMs = readyTimeoutMs;
    this.#closeTimeoutMs = closeTimeoutMs;
    this.#child = spawnWorker(
      helperPath,
      [HELPER_SUBCOMMAND, "--mode", "resident", "--device", device],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.#child.stdout.setEncoding("utf8");
    this.#child.stderr.setEncoding("utf8");
    this.#child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    this.#child.stderr.on("data", (chunk: string) => this.handleStderr(chunk));
    this.#child.once("error", (error: unknown) => this.handleSpawnError(error));
    this.#child.once("close", (code: number | null, signal: string | null) => this.handleExit(code, signal));
  }

  public get healthy(): boolean {
    return this.#started && !this.#closed && this.#failedReason === undefined && !this.#exited;
  }

  public async start(): Promise<void> {
    const timer = setTimeout(
      () => this.fail("windows_capture_resident_startup_timeout"),
      this.#readyTimeoutMs,
    );
    timer.unref?.();
    try {
      await this.#ready.promise;
      this.#started = true;
    } finally {
      clearTimeout(timer);
    }
  }

  public capture(input: Readonly<{ requestId: string; pcmPath: string; readyPath: string; receiptPath: string; maxDurationMs: number }>): ResidentCaptureHandle {
    if (!this.healthy) return failedResidentHandle("windows_capture_resident_unavailable");
    const completion = this.requestCapture(input.requestId);
    const line = `capture|${input.requestId}|${encodePath(input.pcmPath)}|${encodePath(input.readyPath)}|${encodePath(input.receiptPath)}|${input.maxDurationMs}\n`;
    this.send(line);
    return Object.freeze({
      completion,
      stop: () => this.send(`stop|${input.requestId}\n`),
      cancel: () => this.send(`cancel|${input.requestId}\n`),
    });
  }

  public async close(): Promise<void> {
    if (this.#closed) return;
    if (!this.#exited && this.#failedReason === undefined) {
      this.send("shutdown\n", true);
      this.#closed = true;
      try {
        this.#child.stdin.end();
      } catch {
        /* pipe already closed */
      }
    } else {
      this.#closed = true;
    }
    if (!this.#exited) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.#exit.promise,
        new Promise<void>((resolvePromise) => {
          timer = setTimeout(resolvePromise, this.#closeTimeoutMs);
          timer.unref?.();
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
    }
    if (!this.#exited) {
      try {
        this.#child.kill();
      } catch {
        /* already gone */
      }
    }
    this.failPending("windows_capture_resident_closed");
  }

  private requestCapture(requestId: string): Promise<string> {
    const pending = deferred<string>();
    this.#pending.set(requestId, pending);
    void pending.promise.catch(() => undefined);
    return pending.promise;
  }

  private send(line: string, allowClosed = false): void {
    if ((!allowClosed && this.#closed) || this.#failedReason !== undefined || this.#exited) return;
    try {
      this.#child.stdin.write(line, (error) => {
        if (error !== undefined && error !== null) this.fail("windows_capture_resident_write_failed");
      });
    } catch {
      this.fail("windows_capture_resident_write_failed");
    }
  }

  private handleStdout(chunk: string): void {
    this.#buffer += chunk;
    for (;;) {
      const newline = this.#buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (line.length > 0) this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      value = undefined;
    }
    if (!isRecord(value) || typeof value.state !== "string") {
      this.fail("windows_capture_resident_protocol_error");
      return;
    }
    if (value.state === "resident_ready") {
      if (!this.#readySettled) {
        this.#readySettled = true;
        this.#ready.resolve();
      }
      return;
    }
    if (value.state === "resident_closed") return;
    if (value.state === "failed" && typeof value.requestId !== "string") {
      this.fail(residentFailureReason(value.reason), parseFailureContext(value));
      return;
    }
    if (typeof value.requestId !== "string") {
      this.fail("windows_capture_resident_protocol_error");
      return;
    }
    const pending = this.#pending.get(value.requestId);
    if (pending === undefined) return;
    this.#pending.delete(value.requestId);
    if (value.state === "passed") {
      pending.resolve("resident_capture_passed");
      return;
    }
    if (value.state === "cancelled") {
      pending.reject(this.diagnosticError("windows_capture_cancelled"));
      return;
    }
    const context = parseFailureContext(value);
    const reason = residentFailureReason(value.reason);
    pending.reject(this.diagnosticError(reason, context));
    this.fail(reason, context);
  }

  private handleStderr(chunk: string): void {
    this.#stderrBuffer = `${this.#stderrBuffer}${chunk}`.slice(-MAX_DIAGNOSTIC_BUFFER_LENGTH);
  }

  private handleSpawnError(error: unknown): void {
    const record = isRecord(error) ? error : undefined;
    const rawMessage = error instanceof Error ? error.message : typeof error === "string" ? error : "spawn_error";
    const spawnCode =
      typeof record?.code === "string" && SAFE_DIAGNOSTIC_TOKEN.test(record.code) ? record.code : undefined;
    this.#spawnFailure = Object.freeze({
      ...(spawnCode === undefined ? {} : { code: spawnCode }),
      message: boundedRedactedDiagnostic(rawMessage, 256),
    });
    this.fail(
      captureDiagnosticReason(
        "windows_capture_resident_spawn_failed",
        spawnCode ?? safeDiagnosticToken(rawMessage),
      ),
    );
  }

  private diagnosticError(reason: string, context?: ResidentFailureContext): Error {
    const detail = Object.freeze({
      reason,
      ...(context === undefined
        ? this.#failureContext === undefined
          ? {}
          : { context: this.#failureContext }
        : { context }),
      ...(this.#spawnFailure === undefined
        ? {}
        : {
            ...(this.#spawnFailure.code === undefined ? {} : { spawnErrorCode: this.#spawnFailure.code }),
            spawnErrorMessage: this.#spawnFailure.message,
          }),
      ...(this.#exitCode === undefined ? {} : { exitCode: this.#exitCode }),
      ...(this.#exitSignal === undefined ? {} : { signal: this.#exitSignal }),
      ...(this.#stderrBuffer.length === 0 ? {} : { stderrTail: boundedRedactedDiagnostic(this.#stderrBuffer) }),
    });
    return new Error(reason, { cause: detail });
  }

  private fail(reason: string, context?: ResidentFailureContext): void {
    if (this.#failedReason === undefined) {
      this.#failedReason = reason;
      if (context !== undefined) this.#failureContext = context;
    }
    if (!this.#readySettled) {
      this.#readySettled = true;
      this.#ready.reject(this.diagnosticError(this.#failedReason));
    }
    this.failPending(this.#failedReason);
    if (!this.#exited) {
      try {
        this.#child.kill();
      } catch {
        /* already gone */
      }
    }
  }

  private failPending(reason: string): void {
    for (const pending of this.#pending.values()) pending.reject(this.diagnosticError(reason));
    this.#pending.clear();
  }

  private handleExit(code: number | null = null, signal: string | null = null): void {
    if (this.#exited) return;
    this.#exited = true;
    this.#exitCode = code;
    this.#exitSignal = signal;
    const reason = this.#failedReason ?? this.exitReason(code, signal);
    if (!this.#readySettled) {
      this.#readySettled = true;
      this.#ready.reject(this.diagnosticError(reason));
    }
    this.failPending(reason);
    this.#exit.resolve();
  }

  private exitReason(code: number | null, signal: string | null): string {
    if (this.#closed) return "windows_capture_resident_closed";
    const base = "windows_capture_resident_exited";
    if (code !== null) return `${base}:exit_${code}`;
    const safeSignal = typeof signal === "string" ? signal.replace(/[^A-Za-z0-9]/g, "") : "";
    return safeSignal.length > 0 && safeSignal.length <= 32 ? `${base}:signal_${safeSignal}` : base;
  }
}

function failedResidentHandle(reason: string): ResidentCaptureHandle {
  return Object.freeze({
    completion: Promise.reject(new Error(reason)),
    stop: () => undefined,
    cancel: () => undefined,
  });
}
function encodePath(path: string): string {
  return Buffer.from(path, "utf8").toString("base64");
}
function defaultResidentCaptureSpawn(
  command: string,
  arguments_: readonly string[],
  options: { windowsHide: boolean; stdio: ["pipe", "pipe", "pipe"] },
): ResidentCaptureSpawnChild {
  return spawn(command, arguments_, options) as unknown as ResidentCaptureSpawnChild;
}
const cleanupPromises = new WeakMap<ActiveCapture, Promise<void>>();

export async function listWindowsInputDevices(
  run: CommandRunner = runVoiceCaptureHelper,
): Promise<readonly WindowsInputDevice[]> {
  if (process.platform !== "win32") throw new Error("windows_audio_required");
  const value: unknown = JSON.parse(await run([HELPER_SUBCOMMAND, "--mode", "list"], new AbortController().signal));
  const records = Array.isArray(value) ? value : value === null ? [] : [value];
  const devices = records.map(parseDevice);
  if (devices.length === 0) throw new Error("windows_input_device_missing");
  return Object.freeze(devices);
}

/** Opens a device and receives bounded PCM. This intentionally does not transcribe. */
export async function probeWindowsInput(
  selection: WindowsInputSelection,
  run: CommandRunner = runVoiceCaptureHelper,
): Promise<WindowsInputProbe> {
  validateSelection(selection);
  const text = await run([HELPER_SUBCOMMAND, "--mode", "probe", "--device", selection], new AbortController().signal);
  const value: unknown = JSON.parse(text);
  if (isRecord(value) && value.state === "failed") {
    const reason = safeCaptureFailureCode(value.reason) ?? "windows_input_probe_invalid";
    const context = parseFailureContext(value);
    throw new Error(reason, context === undefined ? undefined : { cause: { reason, context } });
  }
  if (
    !isRecord(value) ||
    value.state !== "passed" ||
    typeof value.pcm16Bytes !== "number" ||
    !Number.isSafeInteger(value.pcm16Bytes) ||
    value.pcm16Bytes <= 0 ||
    value.pcm16Bytes > MAX_CAPTURE_BYTES ||
    value.pcm16Bytes % 2 !== 0 ||
    typeof value.resolvedDeviceId !== "string" ||
    typeof value.resolvedDeviceName !== "string" ||
    (value.isLoopback !== undefined && typeof value.isLoopback !== "boolean")
  )
    throw new Error("windows_input_probe_invalid");
  let resolvedDevice: WindowsInputDevice;
  try {
    resolvedDevice = parseDevice({
      id: value.resolvedDeviceId,
      name: value.resolvedDeviceName,
      ...(value.isLoopback === undefined ? {} : { isLoopback: value.isLoopback }),
      ...(value.endpointId === undefined ? {} : { endpointId: value.endpointId }),
    });
  } catch {
    throw new Error("windows_input_probe_invalid");
  }
  rejectLoopbackCapture(resolvedDevice);
  return Object.freeze({ selection, resolvedDevice, pcm16Bytes: value.pcm16Bytes });
}

export function isLoopbackInputDevice(device: WindowsInputDevice): boolean {
  return device.isLoopback === true;
}

export function rejectLoopbackCapture(device: WindowsInputDevice): void {
  if (isLoopbackInputDevice(device)) throw new Error("input_device_loopback_rejected");
}

function parseDevice(value: unknown): WindowsInputDevice {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !/^(?:wavein:(?:default|[0-9]{1,4})|wasapi:[A-Za-z0-9_.{}:-]{1,128})$/.test(value.id) ||
    typeof value.name !== "string" ||
    value.name.trim().length === 0 ||
    value.name.length > 256 ||
    (value.isLoopback !== undefined && typeof value.isLoopback !== "boolean") ||
    (value.endpointId !== undefined && value.endpointId !== "" && !isEndpointIdValue(value.endpointId))
  )
    throw new Error("windows_input_device_list_invalid");
  return Object.freeze({
    id: value.id,
    name: value.name.trim(),
    ...(value.isLoopback === undefined ? {} : { isLoopback: value.isLoopback }),
    ...(isEndpointIdValue(value.endpointId) ? { endpointId: value.endpointId } : {}),
  });
}
function isEndpointIdValue(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.{}:-]{1,128}$/.test(value);
}
function parseCaptureReceipt(text: string): Readonly<{ resolvedDevice: WindowsInputDevice }> {
  let value: unknown;
  try {
    value = JSON.parse(text.trim().replace(/^\uFEFF/, ""));
  } catch {
    value = undefined;
  }
  if (isRecord(value) && value.state === "failed") {
    const reason = safeCaptureFailureCode(value.reason) ?? "windows_capture_receipt_invalid";
    const context = parseFailureContext(value);
    throw new Error(reason, context === undefined ? undefined : { cause: { reason, context } });
  }
  if (
    !isRecord(value) ||
    value.state !== "passed" ||
    typeof value.resolvedDeviceId !== "string" ||
    typeof value.resolvedDeviceName !== "string" ||
    (value.isLoopback !== undefined && typeof value.isLoopback !== "boolean")
  )
    throw new Error("windows_capture_receipt_invalid");
  try {
    return Object.freeze({
      resolvedDevice: parseDevice({
        id: value.resolvedDeviceId,
        name: value.resolvedDeviceName,
        ...(value.isLoopback === undefined ? {} : { isLoopback: value.isLoopback }),
        ...(value.endpointId === undefined ? {} : { endpointId: value.endpointId }),
      }),
    });
  } catch {
    throw new Error("windows_capture_receipt_invalid");
  }
}
function isExpectedCancellation(error: unknown): boolean {
  return (
    error instanceof Error && (error.message === "windows_capture_cancelled" || error.message === "capture_cancelled")
  );
}
function validateSelection(value: string): WindowsInputSelection {
  if (value === "default" || /^(?:wavein:[0-9]{1,4}|wasapi:[A-Za-z0-9_.{}:-]{1,128})$/.test(value))
    return value as WindowsInputSelection;
  throw new Error("invalid_windows_input_device");
}
function residentFailureReason(value: unknown): string {
  return typeof value === "string" && SAFE_DIAGNOSTIC_TOKEN.test(value)
    ? value
    : "windows_capture_resident_failed";
}
type ResidentFailureContext = Readonly<{
  deviceIndex?: number;
  endpointId?: string;
  format?: string;
  dataFlow?: string;
  formFactor?: string;
}>;
function parseFailureContext(value: Record<string, unknown>): ResidentFailureContext | undefined {
  const context: {
    deviceIndex?: number;
    endpointId?: string;
    format?: string;
    dataFlow?: string;
    formFactor?: string;
  } = {};
  if (
    typeof value.deviceIndex === "number" &&
    Number.isSafeInteger(value.deviceIndex) &&
    value.deviceIndex >= -1 &&
    value.deviceIndex <= 99_999
  )
    context.deviceIndex = value.deviceIndex;
  if (typeof value.endpointId === "string" && /^[A-Za-z0-9_.{}:-]{0,64}$/.test(value.endpointId))
    context.endpointId = value.endpointId;
  if (typeof value.format === "string" && /^[A-Za-z0-9_]{1,32}$/.test(value.format)) context.format = value.format;
  if (typeof value.dataFlow === "string" && /^[A-Za-z0-9_]{1,32}$/.test(value.dataFlow))
    context.dataFlow = value.dataFlow;
  if (typeof value.formFactor === "string" && /^[A-Za-z0-9_]{1,48}$/.test(value.formFactor))
    context.formFactor = value.formFactor;
  return Object.keys(context).length === 0 ? undefined : Object.freeze(context);
}
function safeCaptureFailureCode(value: unknown): string | undefined {
  return typeof value === "string" &&
    SAFE_DIAGNOSTIC_TOKEN.test(value) &&
    /^(?:wavein_[a-z0-9_]+|resident_[a-z0-9_:-]+|endpoint_not_found|input_device_loopback_rejected|invalid_windows_input_device|windows_[a-z0-9_:-]+|exit_-?[0-9]+)$/i.test(
      value,
    )
    ? value
    : undefined;
}
function safeDiagnosticToken(value: unknown, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  if (typeof value === "string") return SAFE_DIAGNOSTIC_TOKEN.test(value) ? value : undefined;
  if (value instanceof Error) {
    const fromMessage = safeDiagnosticToken(value.message, depth + 1);
    if (fromMessage !== undefined) return fromMessage;
    return value.cause === undefined ? undefined : safeDiagnosticToken(value.cause, depth + 1);
  }
  if (isRecord(value)) {
    for (const key of ["reason", "reasonCode", "code"]) {
      const token = safeDiagnosticToken(value[key], depth + 1);
      if (token !== undefined) return token;
    }
    return value.cause === undefined ? undefined : safeDiagnosticToken(value.cause, depth + 1);
  }
  return undefined;
}
function captureDiagnosticReason(prefix: string, error: unknown): string {
  const code = safeDiagnosticToken(error);
  if (code === undefined) return prefix;
  if (code.startsWith(`${prefix}:`)) return SAFE_DIAGNOSTIC_TOKEN.test(code) ? code : prefix;
  const combined = `${prefix}:${code}`;
  return SAFE_DIAGNOSTIC_TOKEN.test(combined) ? combined : prefix;
}
function sanitizeDiagnosticText(value: string): string {
  return value
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[A-Za-z]:\\[^\s"'<>|]+/g, "<path>")
    .replace(/\\\\[^\s"'<>|]+/g, "<path>")
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+\/-]+=*/gi, "$1 <redacted>")
    .replace(
      /\b([A-Za-z0-9_]*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD|AUTHORIZATION)[A-Za-z0-9_]*)\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1=<redacted>",
    )
    .replace(/\b(?:sk|gsk|xai|pk)[-_][A-Za-z0-9_-]{8,}\b/gi, "<redacted>")
    .replace(/\s+/g, " ")
    .trim();
}
function boundedRedactedDiagnostic(value: string, maxLength = MAX_DIAGNOSTIC_TAIL_LENGTH): string {
  const redacted = sanitizeDiagnosticText(value);
  if (redacted.length <= maxLength) return redacted;
  return redacted.slice(redacted.length - maxLength).trimStart();
}
function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}
async function waitForFile(
  path: string,
  completion: Promise<string>,
  timeoutMs: number,
  fileSystem: CaptureFileSystem,
  wait: (milliseconds: number) => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await fileSystem.stat(path)).isFile()) return;
    } catch {
      /* driver has not yet opened. */
    }
    if (Date.now() >= deadline) throw new Error("windows_capture_open_timeout");
    const race = await Promise.race([completion.then(() => "ended" as const), wait(25).then(() => "wait" as const)]);
    if (race === "ended") throw new Error("capture_ended_before_ready");
  }
}
async function removeCaptureDirectory(
  directory: string,
  fileSystem: CaptureFileSystem,
  wait: (milliseconds: number) => Promise<void>,
  retryDelaysMs: readonly number[],
): Promise<WindowsCaptureCleanupFailure | undefined> {
  const attempts = retryDelaysMs.length + 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await fileSystem.rm(directory, { recursive: true, force: true });
    } catch {
      if (attempt + 1 < attempts) {
        await wait(retryDelaysMs[attempt]!);
        continue;
      }
      return { phase: "filesystem", code: "filesystem_remove_failed", attempts };
    }
    try {
      await fileSystem.stat(directory);
      if (attempt + 1 < attempts) {
        await wait(retryDelaysMs[attempt]!);
        continue;
      }
      return { phase: "filesystem", code: "filesystem_absence_unverified", attempts };
    } catch (error) {
      if (isMissingPath(error)) return undefined;
      if (attempt + 1 < attempts) {
        await wait(retryDelaysMs[attempt]!);
        continue;
      }
      return { phase: "filesystem", code: "filesystem_absence_unverified", attempts };
    }
  }
  return { phase: "filesystem", code: "filesystem_remove_failed", attempts };
}
function isMissingPath(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

type HelperChildProcess = {
  stdout: {
    setEncoding(encoding: string): unknown;
    on(event: string, listener: (...args: any[]) => void): unknown;
  };
  stderr: {
    setEncoding(encoding: string): unknown;
    on(event: string, listener: (...args: any[]) => void): unknown;
  };
  once(event: string, listener: (...args: any[]) => void): unknown;
  kill(): unknown;
};
type HelperSpawn = (
  command: string,
  arguments_: readonly string[],
  options: { windowsHide: boolean; stdio: ["ignore", "pipe", "pipe"] },
) => HelperChildProcess;

export function runVoiceCaptureHelper(
  arguments_: readonly string[],
  signal: AbortSignal,
  spawnProcess?: HelperSpawn,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    let child: HelperChildProcess;
    try {
      const executable =
        spawnProcess === undefined
          ? resolveVoiceCaptureHelperExecutable()
          : (discoverVoiceCaptureHelperExecutable() ?? HELPER_EXECUTABLE_NAME);
      const spawnHelper = spawnProcess ?? (spawn as unknown as HelperSpawn);
      child = spawnHelper(executable, arguments_, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let requestedFailure: Error | undefined;
    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      callback();
    };
    const requestTermination = (failure: Error) => {
      requestedFailure ??= failure;
      child.kill();
    };
    const timer = setTimeout(() => requestTermination(new Error("windows_capture_timeout")), HELPER_TIMEOUT_MS);
    const abort = () => requestTermination(new Error("windows_capture_cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-MAX_DIAGNOSTIC_BUFFER_LENGTH * 4);
    });
    child.once("error", (error: unknown) => {
      const record = isRecord(error) ? error : undefined;
      const rawMessage = error instanceof Error ? error.message : typeof error === "string" ? error : "spawn_error";
      const spawnCode =
        typeof record?.code === "string" && SAFE_DIAGNOSTIC_TOKEN.test(record.code) ? record.code : undefined;
      const reason = captureDiagnosticReason(
        "windows_capture_spawn_failed",
        spawnCode ?? safeDiagnosticToken(rawMessage),
      );
      requestedFailure ??= new Error(reason, {
        cause: Object.freeze({
          reason,
          ...(spawnCode === undefined ? {} : { spawnErrorCode: spawnCode }),
          spawnErrorMessage: boundedRedactedDiagnostic(rawMessage, 256),
        }),
      });
      child.kill();
    });
    child.once("close", (code: number | null, closeSignal: string | null) =>
      settle(() => {
        if (requestedFailure !== undefined) {
          reject(requestedFailure);
          return;
        }
        if (code === 0) {
          resolvePromise(stdout.trim());
          return;
        }
        const failure = parseHelperFailure(stderr);
        if (failure.reason !== undefined) {
          reject(
            new Error(failure.reason, {
              cause: Object.freeze({
                reason: failure.reason,
                ...(failure.context === undefined ? {} : { context: failure.context }),
                ...(stderr.length === 0 ? {} : { stderrTail: boundedRedactedDiagnostic(stderr) }),
              }),
            }),
          );
          return;
        }
        const exitReason =
          code !== null
            ? `windows_capture_exit_${code}`
            : typeof closeSignal === "string" && /^[A-Za-z0-9_]{1,32}$/.test(closeSignal)
              ? `windows_capture_exit_signal_${closeSignal}`
              : "windows_capture_exit_-1";
        reject(
          new Error(exitReason, {
            cause: Object.freeze({
              reason: exitReason,
              ...(code === null ? {} : { exitCode: code }),
              ...(closeSignal === null || closeSignal === undefined ? {} : { signal: closeSignal }),
              ...(stderr.length === 0 ? {} : { stderrTail: boundedRedactedDiagnostic(stderr) }),
            }),
          }),
        );
      }),
    );
  });
}
function parseHelperFailure(
  stderr: string,
): Readonly<{ reason?: string; context?: ResidentFailureContext }> {
  const lines = stderr.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!.trim();
    if (!line.startsWith("{")) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(value) || value.state !== "failed") continue;
    const reason = safeCaptureFailureCode(value.reason);
    if (reason === undefined) continue;
    const context = parseFailureContext(value);
    return context === undefined ? { reason } : { reason, context };
  }
  const match =
    /\b((?:wavein_[a-z0-9_]+|resident_[a-z0-9_:-]+|endpoint_not_found|input_device_loopback_rejected|invalid_windows_input_device|windows_[a-z0-9_:-]+))\b/i.exec(
      stderr,
    );
  if (match !== null) {
    const reason = safeCaptureFailureCode(match[1]);
    if (reason !== undefined) return { reason };
  }
  return {};
}

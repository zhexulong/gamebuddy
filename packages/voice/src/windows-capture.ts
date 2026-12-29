import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { resolvePowerShellExecutable } from "./windows-powershell.js";

const MAX_CAPTURE_BYTES = 960_000;
const POWERSHELL_TIMEOUT_MS = 65_000;
const SCRIPT_PATH = fileURLToPath(new URL("../windows-wavein.ps1", import.meta.url));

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
    this.run = run ?? runPowerShell;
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
              "-Mode",
              "capture",
              "-Device",
              this.device,
              "-PcmPath",
              active.pcmPath,
              "-ReadyPath",
              readyPath,
              "-ReceiptPath",
              active.receiptPath,
              "-EventName",
              active.eventName,
              "-MaxDurationMs",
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
        throw new AggregateError([error, cleanupError], "windows_capture_start_failed");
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
          ["-Mode", "stop", "-Device", this.device, "-EventName", active.eventName],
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
          ["-Mode", "stop", "-Device", this.device, "-EventName", active.eventName],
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
  #readySettled = false;
  #failedReason: string | undefined;
  #closed = false;
  #exited = false;
  #started = false;

  public constructor(
    device: WindowsInputSelection,
    spawnWorker: ResidentCaptureSpawn,
    readyTimeoutMs: number,
    closeTimeoutMs: number,
  ) {
    this.#readyTimeoutMs = readyTimeoutMs;
    this.#closeTimeoutMs = closeTimeoutMs;
    this.#child = spawnWorker(
      resolvePowerShellExecutable(),
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT_PATH, "-Mode", "resident", "-Device", device],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.#child.stdout.setEncoding("utf8");
    this.#child.stderr.setEncoding("utf8");
    this.#child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    this.#child.stderr.on("data", () => undefined);
    this.#child.once("error", () => this.fail("windows_capture_resident_spawn_failed"));
    this.#child.once("close", () => this.handleExit());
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
      this.fail(residentFailureReason(value.reason));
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
      pending.reject(new Error("windows_capture_cancelled"));
      return;
    }
    const reason = residentFailureReason(value.reason);
    pending.reject(new Error(reason));
    this.fail(reason);
  }

  private fail(reason: string): void {
    if (this.#failedReason === undefined) this.#failedReason = reason;
    if (!this.#readySettled) {
      this.#readySettled = true;
      this.#ready.reject(new Error(this.#failedReason));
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
    for (const pending of this.#pending.values()) pending.reject(new Error(reason));
    this.#pending.clear();
  }

  private handleExit(): void {
    if (this.#exited) return;
    this.#exited = true;
    if (!this.#readySettled) {
      this.#readySettled = true;
      this.#ready.reject(new Error(this.#failedReason ?? "windows_capture_resident_exited"));
    }
    this.failPending(this.#failedReason ?? (this.#closed ? "windows_capture_resident_closed" : "windows_capture_resident_exited"));
    this.#exit.resolve();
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
  run: CommandRunner = runPowerShell,
): Promise<readonly WindowsInputDevice[]> {
  if (process.platform !== "win32") throw new Error("windows_audio_required");
  const value: unknown = JSON.parse(await run(["-Mode", "list"], new AbortController().signal));
  const records = Array.isArray(value) ? value : value === null ? [] : [value];
  const devices = records.map(parseDevice);
  if (devices.length === 0) throw new Error("windows_input_device_missing");
  return Object.freeze(devices);
}

/** Opens a device and receives bounded PCM. This intentionally does not transcribe. */
export async function probeWindowsInput(
  selection: WindowsInputSelection,
  run: CommandRunner = runPowerShell,
): Promise<WindowsInputProbe> {
  validateSelection(selection);
  const text = await run(["-Mode", "probe", "-Device", selection], new AbortController().signal);
  const value: unknown = JSON.parse(text);
  if (isRecord(value) && value.state === "failed") {
    throw new Error(
      typeof value.reason === "string" &&
        /^(?:endpoint_not_found|input_device_loopback_rejected|invalid_windows_input_device)$/.test(value.reason)
        ? value.reason
        : "windows_input_probe_invalid",
    );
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
    throw new Error(
      typeof value.reason === "string" &&
        /^(?:endpoint_not_found|input_device_loopback_rejected|invalid_windows_input_device)$/.test(value.reason)
        ? value.reason
        : "windows_capture_receipt_invalid",
    );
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
  return typeof value === "string" && /^[a-z0-9_:-]{1,96}$/i.test(value)
    ? value
    : "windows_capture_resident_failed";
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function runPowerShell(arguments_: readonly string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      resolvePowerShellExecutable(),
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT_PATH, ...arguments_],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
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
    const timer = setTimeout(() => requestTermination(new Error("windows_capture_timeout")), POWERSHELL_TIMEOUT_MS);
    const abort = () => requestTermination(new Error("windows_capture_cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      requestedFailure ??= error;
      child.kill();
    });
    child.once("close", (code) =>
      settle(() => {
        if (requestedFailure !== undefined) {
          reject(requestedFailure);
          return;
        }
        if (code === 0) {
          resolvePromise(stdout.trim());
          return;
        }
        const knownReason = /\b(endpoint_not_found|input_device_loopback_rejected|invalid_windows_input_device)\b/.exec(stderr);
        reject(
          new Error(
            knownReason !== null
              ? knownReason[1]!
              : stderr.trim().length === 0
                ? `windows_capture_exit_${code ?? -1}`
                : "windows_capture_failed",
          ),
        );
      }),
    );
  });
}

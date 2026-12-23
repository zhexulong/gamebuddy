import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { validateAdapterObservationKinds } from "../game-adapter-contract/adapter-schema.js";
import {
  GAME_ADAPTER_MAX_FRAME_BYTES,
  GAME_ADAPTER_PROTOCOL,
  gameAdapterMessageDirection,
  validateGameAdapterMessage,
} from "../game-adapter-contract/contract.js";
import { resolveWindowsPowerShell } from "../windows-powershell-executable.js";
import { type AdapterObservationIngressResult, GameAdapterObservationAdmission } from "./observation-admission.js";

export type GameAdapterProcessFailure = Readonly<{
  code: GameAdapterProcessFailureCode;
  detail?: string;
}>;

export type GameAdapterProcessFailureCode =
  | "adapter_spawn_failed"
  | "adapter_stdin_error"
  | "adapter_frame_too_large"
  | "adapter_frame_invalid_json"
  | "adapter_frame_invalid"
  | "adapter_frame_wrong_direction"
  | "adapter_hello_identity_mismatch"
  | "adapter_capability_missing"
  | "adapter_observation_kinds_invalid"
  | "adapter_handshake_timeout"
  | "adapter_claim_tuple_mismatch"
  | "adapter_observation_rejected"
  | "adapter_error"
  | "adapter_unexpected_frame"
  | "adapter_partial_frame"
  | "adapter_process_exited";

export type GameAdapterExpectedSession = Readonly<{
  integrationId: string;
  saveId: string;
  worldId: string;
  playerId: string;
}>;

export type GameAdapterObservationSink = Readonly<{
  acceptAdapterObservation(admission: GameAdapterObservationAdmission, frame: unknown): AdapterObservationIngressResult;
  acceptAdapterDisconnected?(reasonCode: string): void;
}>;

export type GameAdapterProcessOptions = Readonly<{
  command: string;
  args?: readonly string[];
  cwd: string;
  environment?: Readonly<Record<string, string>>;
  expectedAdapterId: string;
  expectedSession: GameAdapterExpectedSession;
  handshakeTimeoutMs: number;
  shutdownTimeoutMs: number;
}>;

export type GameAdapterProcessLaunchOptions = GameAdapterProcessOptions &
  Readonly<{
    sink: GameAdapterObservationSink;
  }>;

type BridgePhase = "awaiting_hello" | "awaiting_claim" | "ready" | "closing" | "closed";

type HelloFrame = Readonly<{
  requestId: string;
  payload: Readonly<{
    adapterId: string;
    capabilities: Readonly<Record<string, number | undefined>>;
    observationKinds: readonly unknown[];
  }>;
}>;

type SessionClaimFrame = Readonly<{
  requestId: string;
  payload: Readonly<{
    integrationId: string;
    saveId: string;
    worldId: string;
    playerId: string;
  }>;
}>;

const SESSION_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/u;

function assertLaunchSpec(options: GameAdapterProcessLaunchOptions): void {
  if (options.command.trim().length === 0 || options.cwd.trim().length === 0)
    throw new Error("game_adapter_process_launch_spec_invalid");
  if (
    !Number.isSafeInteger(options.handshakeTimeoutMs) ||
    options.handshakeTimeoutMs <= 0 ||
    !Number.isSafeInteger(options.shutdownTimeoutMs) ||
    options.shutdownTimeoutMs <= 0
  )
    throw new Error("game_adapter_process_timeout_invalid");
  for (const value of [
    options.expectedAdapterId,
    options.expectedSession.integrationId,
    options.expectedSession.saveId,
    options.expectedSession.worldId,
    options.expectedSession.playerId,
  ])
    if (typeof value !== "string" || value.trim().length === 0)
      throw new Error("game_adapter_process_expected_identity_invalid");
  for (const [key, value] of Object.entries(options.environment ?? {})) {
    if (key.length === 0 || key.includes("=") || key.includes("\0") || value.includes("\0"))
      throw new Error("game_adapter_process_environment_invalid");
  }
}

function windowsHelperEnvironment(): Readonly<Record<string, string>> {
  const environment: Record<string, string> = {};
  for (const key of ["OS", "SystemRoot", "SYSTEMROOT", "windir", "SystemDrive", "PATH"]) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  return environment;
}

export class GameAdapterProcessHost {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #sink: GameAdapterObservationSink;
  readonly #options: GameAdapterProcessLaunchOptions;
  readonly #sessionId = `ses_${randomUUID()}`;
  readonly #closedPromise: Promise<void>;
  #resolveClosed: (() => void) | undefined;
  #resolveReady: (() => void) | undefined;
  #rejectReady: ((error: Error) => void) | undefined;
  #handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  #phase: BridgePhase = "awaiting_hello";
  #buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  #stderrTail = "";
  #hello: unknown;
  #admission: GameAdapterObservationAdmission | undefined;
  #failure: GameAdapterProcessFailure | undefined;
  #acceptedObservations = 0;
  #refusedObservations = 0;
  #requestSequence = 0;
  #disconnectNotified = false;

  private constructor(child: ChildProcessWithoutNullStreams, options: GameAdapterProcessLaunchOptions) {
    this.#child = child;
    this.#sink = options.sink;
    this.#options = options;
    this.#closedPromise = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });
    child.stdout.on("data", (chunk: Buffer) => this.#onStdout(chunk));
    child.stdout.on("end", () => {
      if (this.#isTerminal()) return;
      this.#fail(this.#buffer.length > 0 ? "adapter_partial_frame" : "adapter_process_exited");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      this.#stderrTail = `${this.#stderrTail}${chunk.toString("utf8")}`.slice(-GAME_ADAPTER_MAX_FRAME_BYTES);
    });
    child.stdin.on("error", () => this.#fail("adapter_stdin_error"));
    child.on("error", () => this.#fail("adapter_spawn_failed"));
    child.on("exit", () => {
      if (this.#isTerminal()) return;
      this.#fail(this.#buffer.length > 0 ? "adapter_partial_frame" : "adapter_process_exited");
    });
  }

  static async launch(options: GameAdapterProcessLaunchOptions): Promise<GameAdapterProcessHost> {
    assertLaunchSpec(options);
    let child: ChildProcessWithoutNullStreams;
    let windowsSpecLine: string | undefined;
    if (process.platform === "win32") {
      const powershell = resolveWindowsPowerShell();
      if (powershell === undefined) throw new Error("game_adapter_process_windows_powershell_unavailable");
      const helperAsset = fileURLToPath(new URL("../windows-player-launched-ai-client-job.ps1", import.meta.url));
      windowsSpecLine = JSON.stringify({
        executable: options.command,
        args: [...(options.args ?? [])],
        cwd: options.cwd,
        environment: { ...(options.environment ?? {}) },
        stdio: true,
      });
      if (Buffer.byteLength(windowsSpecLine, "utf8") > GAME_ADAPTER_MAX_FRAME_BYTES)
        throw new Error("game_adapter_process_launch_spec_too_large");
      child = spawn(
        powershell,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helperAsset],
        {
          cwd: options.cwd,
          env: windowsHelperEnvironment(),
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    } else {
      child = spawn(options.command, [...(options.args ?? [])], {
        cwd: options.cwd,
        env: { ...(options.environment ?? {}) },
        shell: false,
        windowsHide: true,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }
    const host = new GameAdapterProcessHost(child, options);
    if (windowsSpecLine !== undefined) {
      try {
        child.stdin.write(`${windowsSpecLine}
`);
      } catch {
        host.#fail("adapter_stdin_error");
      }
    }
    try {
      await host.#beginHandshake();
      return host;
    } catch (error) {
      await host.#closedPromise;
      throw error;
    }
  }

  get sessionId(): string {
    return this.#sessionId;
  }

  get adapterId(): string {
    return this.#options.expectedAdapterId;
  }

  get admission(): GameAdapterObservationAdmission | undefined {
    return this.#admission;
  }

  get phase(): BridgePhase {
    return this.#phase;
  }

  get failure(): GameAdapterProcessFailure | undefined {
    return this.#failure;
  }

  get acceptedObservations(): number {
    return this.#acceptedObservations;
  }

  get refusedObservations(): number {
    return this.#refusedObservations;
  }

  get closed(): Promise<void> {
    return this.#closedPromise;
  }

  get stderrByteLength(): number {
    return Buffer.byteLength(this.#stderrTail, "utf8");
  }

  close(reasonCode = "adapter_closed"): Promise<void> {
    if (this.#phase === "closed" || this.#phase === "closing") return this.#closedPromise;
    if (this.#phase !== "ready") this.#rejectPendingReady(new Error(`game_adapter_process_closed:${reasonCode}`));
    void this.#shutdown(reasonCode);
    return this.#closedPromise;
  }

  async #beginHandshake(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
      this.#handshakeTimer = setTimeout(() => {
        this.#handshakeTimer = undefined;
        this.#fail("adapter_handshake_timeout");
      }, this.#options.handshakeTimeoutMs);
      this.#handshakeTimer.unref?.();
    });
  }

  #rejectPendingReady(error: Error): void {
    const reject = this.#rejectReady;
    this.#resolveReady = undefined;
    this.#rejectReady = undefined;
    reject?.(error);
  }

  #clearHandshakeTimer(): void {
    if (this.#handshakeTimer === undefined) return;
    clearTimeout(this.#handshakeTimer);
    this.#handshakeTimer = undefined;
  }

  #isTerminal(): boolean {
    return this.#phase === "closing" || this.#phase === "closed";
  }

  #onStdout(chunk: Buffer): void {
    if (this.#isTerminal()) return;
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const newline = this.#buffer.indexOf(0x0a);
      if (newline < 0) {
        if (this.#buffer.length > GAME_ADAPTER_MAX_FRAME_BYTES) this.#fail("adapter_frame_too_large");
        return;
      }
      if (newline > GAME_ADAPTER_MAX_FRAME_BYTES) {
        this.#fail("adapter_frame_too_large");
        return;
      }
      const rawLine = this.#buffer.subarray(0, newline).toString("utf8").replace(/\r$/u, "");
      this.#buffer = this.#buffer.subarray(newline + 1);
      if (rawLine.length === 0) {
        this.#fail("adapter_frame_invalid_json");
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawLine) as unknown;
      } catch {
        this.#fail("adapter_frame_invalid_json");
        return;
      }
      this.#handleFrame(parsed);
      if (this.#isTerminal()) return;
    }
  }

  #handleFrame(frame: unknown): void {
    const validation = validateGameAdapterMessage(frame);
    if (!validation.ok) {
      this.#fail("adapter_frame_invalid", validation.reasons.slice(0, 4).join(","));
      return;
    }
    const direction = gameAdapterMessageDirection(validation.type);
    if (direction !== "adapter_to_host" && direction !== "both") {
      this.#fail("adapter_frame_wrong_direction", validation.type);
      return;
    }
    if (this.#phase === "awaiting_hello") {
      this.#handleHello(frame as HelloFrame);
      return;
    }
    if (this.#phase === "awaiting_claim") {
      this.#handleSessionClaim(frame as SessionClaimFrame);
      return;
    }
    if (this.#phase === "ready") {
      this.#handleReadyFrame(frame);
      return;
    }
    this.#fail("adapter_unexpected_frame", validation.type);
  }

  #handleHello(frame: HelloFrame): void {
    if (frame.payload.adapterId !== this.#options.expectedAdapterId) {
      this.#fail("adapter_hello_identity_mismatch");
      return;
    }
    if (frame.payload.capabilities.session !== 1 || frame.payload.capabilities.observation !== 1) {
      this.#fail("adapter_capability_missing");
      return;
    }
    const kindIssues = validateAdapterObservationKinds(frame.payload.observationKinds);
    if (kindIssues.length > 0) {
      this.#fail(
        "adapter_observation_kinds_invalid",
        kindIssues
          .slice(0, 4)
          .map((issue) => `${issue.path}:${issue.code}`)
          .join(","),
      );
      return;
    }
    this.#hello = frame;
    try {
      this.#writeFrame({
        protocol: GAME_ADAPTER_PROTOCOL,
        type: "welcome",
        requestId: this.#nextRequestId(),
        replyTo: frame.requestId,
        payload: {
          adapterId: frame.payload.adapterId,
          negotiatedCapabilities: { session: 1, observation: 1 },
          limits: { maxActionArgsBytes: GAME_ADAPTER_MAX_FRAME_BYTES, maxSpeechChars: 1 },
        },
      });
    } catch {
      this.#fail("adapter_stdin_error");
      return;
    }
    this.#phase = "awaiting_claim";
  }

  #handleSessionClaim(frame: SessionClaimFrame): void {
    const expected = this.#options.expectedSession;
    if (
      frame.payload.integrationId !== expected.integrationId ||
      frame.payload.saveId !== expected.saveId ||
      frame.payload.worldId !== expected.worldId ||
      frame.payload.playerId !== expected.playerId
    ) {
      try {
        this.#writeFrame({
          protocol: GAME_ADAPTER_PROTOCOL,
          type: "session.reject",
          requestId: this.#nextRequestId(),
          replyTo: frame.requestId,
          payload: { code: "claim_tuple_mismatch", detail: "session claim does not match the Host launch scope" },
        });
      } catch {
        /* the refusal below remains the verdict */
      }
      this.#fail("adapter_claim_tuple_mismatch");
      return;
    }
    if (!SESSION_ID_PATTERN.test(this.#sessionId)) {
      this.#fail("adapter_claim_tuple_mismatch");
      return;
    }
    const sessionBind = {
      protocol: GAME_ADAPTER_PROTOCOL,
      type: "session.bind",
      requestId: this.#nextRequestId(),
      replyTo: frame.requestId,
      payload: { sessionId: this.#sessionId },
    };
    let admission: GameAdapterObservationAdmission;
    try {
      admission = GameAdapterObservationAdmission.fromHandshake({ hello: this.#hello, sessionBind });
    } catch {
      this.#fail("adapter_observation_kinds_invalid");
      return;
    }
    try {
      this.#writeFrame(sessionBind);
    } catch {
      this.#fail("adapter_stdin_error");
      return;
    }
    this.#admission = admission;
    this.#phase = "ready";
    this.#clearHandshakeTimer();
    const resolve = this.#resolveReady;
    this.#resolveReady = undefined;
    this.#rejectReady = undefined;
    resolve?.();
  }

  #handleReadyFrame(frame: unknown): void {
    const message = frame as Readonly<{ type: string; payload?: Readonly<{ code?: string }> }>;
    if (message.type === "error") {
      const code = typeof message.payload?.code === "string" ? message.payload.code : "unknown";
      this.#fail("adapter_error", /^[a-z0-9_]{1,64}$/u.test(code) ? code : "unknown");
      return;
    }
    if (message.type !== "observation") {
      this.#fail("adapter_unexpected_frame", message.type);
      return;
    }
    const admission = this.#admission;
    if (admission === undefined) {
      this.#fail("adapter_observation_rejected");
      return;
    }
    let result: AdapterObservationIngressResult;
    try {
      result = this.#sink.acceptAdapterObservation(admission, frame);
    } catch {
      this.#fail("adapter_observation_rejected");
      return;
    }
    if (result.accepted) this.#acceptedObservations += 1;
    else this.#refusedObservations += 1;
  }

  #writeFrame(frame: Record<string, unknown>): void {
    const validation = validateGameAdapterMessage(frame);
    if (!validation.ok) throw new Error(`game_adapter_host_outgoing_invalid:${validation.reasons.join(",")}`);
    const direction = gameAdapterMessageDirection(validation.type);
    if (direction !== "host_to_adapter" && direction !== "both")
      throw new Error(`game_adapter_host_outgoing_direction_invalid:${validation.type}`);
    const text = JSON.stringify(frame);
    if (Buffer.byteLength(text, "utf8") > GAME_ADAPTER_MAX_FRAME_BYTES)
      throw new Error("game_adapter_host_outgoing_too_large");
    this.#child.stdin.write(`${text}\n`);
  }

  #nextRequestId(): string {
    this.#requestSequence += 1;
    return `host_${this.#requestSequence}`;
  }

  #fail(code: GameAdapterProcessFailureCode, detail?: string): void {
    if (this.#phase === "closing" || this.#phase === "closed") return;
    this.#failure = Object.freeze({ code, ...(detail === undefined ? {} : { detail }) });
    this.#admission = undefined;
    const wasReady = this.#phase === "ready";
    if (!wasReady) this.#rejectPendingReady(new Error(this.#failureMessage(this.#failure)));
    void this.#shutdown(code);
  }

  #failureMessage(failure: GameAdapterProcessFailure): string {
    return `game_adapter_process_failed:${failure.code}${failure.detail === undefined ? "" : `:${failure.detail}`}`;
  }

  async #shutdown(reasonCode: string): Promise<void> {
    if (this.#phase === "closed" || this.#phase === "closing") return this.#closedPromise;
    this.#phase = "closing";
    this.#clearHandshakeTimer();
    this.#admission = undefined;
    this.#rejectPendingReady(new Error(`game_adapter_process_closed:${reasonCode}`));
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      this.#terminateChildTree();
      await this.#waitForExit();
    }
    this.#buffer = Buffer.alloc(0);
    this.#phase = "closed";
    this.#notifyDisconnected(this.#failure?.code ?? reasonCode);
    this.#resolveClosed?.();
  }

  #terminateChildTree(): void {
    const pid = this.#child.pid;
    if (process.platform === "win32") {
      if (pid !== undefined)
        spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else this.#child.kill();
      return;
    }
    if (pid !== undefined) {
      try {
        process.kill(-pid, "SIGKILL");
        return;
      } catch {
        /* fall through to the direct child */
      }
    }
    this.#child.kill("SIGKILL");
  }

  #waitForExit(): Promise<void> {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.#child.off("exit", finish);
        resolve();
      };
      const timer = setTimeout(() => {
        this.#child.kill("SIGKILL");
        finish();
      }, this.#options.shutdownTimeoutMs);
      timer.unref?.();
      this.#child.once("exit", finish);
    });
  }

  #notifyDisconnected(reasonCode: string): void {
    if (this.#disconnectNotified) return;
    this.#disconnectNotified = true;
    try {
      this.#sink.acceptAdapterDisconnected?.(reasonCode);
    } catch {
      /* adapter disconnect notification is observational; cleanup remains complete */
    }
  }
}

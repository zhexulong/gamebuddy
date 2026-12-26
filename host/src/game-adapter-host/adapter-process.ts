import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { Static } from "typebox";
import {
  validateAdapterActionArguments,
  validateAdapterCatalogPublish,
  validateAdapterObservationKinds,
} from "../game-adapter-contract/adapter-schema.js";
import {
  GAME_ADAPTER_MAX_FRAME_BYTES,
  GAME_ADAPTER_PROTOCOL,
  type GameAdapterSchemas,
  gameAdapterMessageDirection,
  validateGameAdapterMessage,
} from "../game-adapter-contract/contract.js";
import type { TerminalExecutionState } from "../terminal-execution-states.generated.js";
import { resolveWindowsNativeHelperExecutable } from "../windows-native-helper-client.js";
import { requireWindowsPowerShell } from "../windows-powershell-executable.js";
import { prepareWindowsPlayerLaunchedAiClientJobAssembly } from "../windows-player-launched-ai-client-job-assembly.js";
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
  | "adapter_catalog_rejected"
  | "adapter_observation_rejected"
  | "adapter_response_mismatch"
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
  requestTimeoutMs?: number;
  maxPendingRequests?: number;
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
    observationKinds: readonly Readonly<{ kind: string }>[];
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

type SchemaStatic<K extends keyof typeof GameAdapterSchemas> = Static<(typeof GameAdapterSchemas)[K]>;
type CatalogPublishPayload = SchemaStatic<"CatalogPublish">["payload"];

export type GameAdapterCatalogDescriptor = CatalogPublishPayload["actions"][number];
export type GameAdapterCatalogLimits = CatalogPublishPayload["limits"];

export type GameAdapterPublishedCatalog = Readonly<{
  revision: number;
  actions: readonly GameAdapterCatalogDescriptor[];
  limits: GameAdapterCatalogLimits;
}>;

export type GameAdapterActionRequest = Readonly<{
  actionId: string;
  actionVersion: number;
  arguments: Readonly<Record<string, unknown>>;
  actionIdempotencyKey: string;
  programContext?: Readonly<{ programId: string; nodeId: string }>;
  deadlineMs: number;
  stopEpoch: number;
}>;

export type GameAdapterActionReceipt = Readonly<
  Omit<SchemaStatic<"ActionReceipt">["payload"], "status"> & { status: TerminalExecutionState }
>;

export type GameAdapterObservationQuery = Readonly<{
  queryId: string;
  kind: string;
  parameters: Readonly<Record<string, unknown>>;
  cursor?: string;
  deadlineMs?: number;
  minWorldRevision?: number;
}>;

export type GameAdapterObservationResult = Readonly<SchemaStatic<"ObservationResult">["payload"]>;

export type GameAdapterSpeechRequest = Readonly<{
  deliveryId: string;
  text: string;
  locale?: string;
  mode?: string;
}>;

export type GameAdapterSpeechDelivered = Readonly<SchemaStatic<"SpeechDelivered">["payload"]>;

export type GameAdapterStopRequest = Readonly<{ stopEpoch: number; reason: string }>;

export type GameAdapterStopSettled = Readonly<
  Omit<SchemaStatic<"StopSettled">["payload"], "status"> & { status: TerminalExecutionState }
>;

type CatalogPublishFrame = Readonly<{ sessionId: string; seq: number; payload: CatalogPublishPayload }>;

type OutboundRequestType = "action.execute" | "observation.query" | "speech.deliver" | "session.stop";
type ResponseFrameType = "action.receipt" | "observation.result" | "speech.delivered" | "stop.settled";

type ResponseFrame = Readonly<{
  type: ResponseFrameType;
  replyTo: string;
  payload: Readonly<Record<string, unknown>>;
}>;

type PendingRequest = Readonly<{
  expectedType: ResponseFrameType;
  resolve: (payload: Readonly<Record<string, unknown>>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  correlate: (payload: Readonly<Record<string, unknown>>) => string | undefined;
}>;

const SESSION_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/u;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000; // policy-anchor: contracts/policy-bounds.v1.json DEFAULT_REQUEST_TIMEOUT_MS=30000
// Bounded pending-request map: the next request is refused locally with game_adapter_overloaded.
const DEFAULT_MAX_PENDING_REQUESTS = 64;
const MAX_SPEECH_CHARS = 32_768;

function utf8JsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

function assertLaunchSpec(options: GameAdapterProcessLaunchOptions): void {
  if (options.command.trim().length === 0 || options.cwd.trim().length === 0)
    throw new Error("game_adapter_process_launch_spec_invalid");
  if (
    !Number.isSafeInteger(options.handshakeTimeoutMs) ||
    options.handshakeTimeoutMs <= 0 ||
    !Number.isSafeInteger(options.shutdownTimeoutMs) ||
    options.shutdownTimeoutMs <= 0 ||
    (options.requestTimeoutMs !== undefined &&
      (!Number.isSafeInteger(options.requestTimeoutMs) || options.requestTimeoutMs <= 0))
  )
    throw new Error("game_adapter_process_timeout_invalid");
  if (
    options.maxPendingRequests !== undefined &&
    (!Number.isSafeInteger(options.maxPendingRequests) || options.maxPendingRequests <= 0)
  )
    throw new Error("game_adapter_process_max_pending_requests_invalid");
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
  for (const key of [
    "OS",
    "SystemRoot",
    "SYSTEMROOT",
    "windir",
    "SystemDrive",
    "PATH",
    "PATHEXT",
    "ComSpec",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "CommonProgramFiles",
    "CommonProgramFiles(x86)",
    "PSModulePath",
    "PROCESSOR_ARCHITECTURE",
    "NUMBER_OF_PROCESSORS",
  ]) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  return environment;
}

export class GameAdapterProcessHost {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #sink: GameAdapterObservationSink;
  readonly #options: GameAdapterProcessLaunchOptions;
  readonly #requestTimeoutMs: number;
  readonly #maxPendingRequests: number;
  readonly #sessionId = `ses_${randomUUID()}`;
  readonly #closedPromise: Promise<void>;
  readonly #pendingRequests = new Map<string, PendingRequest>();
  #resolveClosed: (() => void) | undefined;
  #resolveReady: (() => void) | undefined;
  #rejectReady: ((error: Error) => void) | undefined;
  #handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  #phase: BridgePhase = "awaiting_hello";
  #buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  #stderrTail = "";
  #hello: unknown;
  readonly #negotiatedCapabilities = new Set<string>();
  readonly #observationKinds = new Set<string>();
  #admission: GameAdapterObservationAdmission | undefined;
  #catalog: GameAdapterPublishedCatalog | undefined;
  #catalogSeq: number | undefined;
  #failure: GameAdapterProcessFailure | undefined;
  #acceptedObservations = 0;
  #refusedObservations = 0;
  #requestSequence = 0;
  #inFlightActions = 0;
  #activeActionSequence = 0;
  readonly #activeActions = new Map<
    string,
    Readonly<{ actionId: string; requestId: string; executionId: string; state: string }>
  >();
  #latestReceipt: GameAdapterActionReceipt | undefined;
  #lastStopEpoch = 0;
  #disconnectNotified = false;

  private constructor(child: ChildProcessWithoutNullStreams, options: GameAdapterProcessLaunchOptions) {
    this.#child = child;
    this.#sink = options.sink;
    this.#options = options;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.#maxPendingRequests = options.maxPendingRequests ?? DEFAULT_MAX_PENDING_REQUESTS;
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
      windowsSpecLine = JSON.stringify({
        executable: options.command,
        args: [...(options.args ?? [])],
        cwd: options.cwd,
        environment: { ...(options.environment ?? {}) },
        stdio: true,
      });
      if (Buffer.byteLength(windowsSpecLine, "utf8") > GAME_ADAPTER_MAX_FRAME_BYTES)
        throw new Error("game_adapter_process_launch_spec_too_large");
      const nativeHelperPath = resolveWindowsNativeHelperExecutable(process.env);
      if (nativeHelperPath !== undefined) {
        child = spawn(nativeHelperPath, ["job-runner"], {
          cwd: options.cwd,
          env: windowsHelperEnvironment(),
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } else {
        const powershell = requireWindowsPowerShell(process.env, "game_adapter_process_windows_powershell_unavailable");
        const helperAsset = fileURLToPath(new URL("../windows-player-launched-ai-client-job.ps1", import.meta.url));
        const jobAssembly = prepareWindowsPlayerLaunchedAiClientJobAssembly(helperAsset);
        child = spawn(
          powershell,
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            helperAsset,
            "-JobAssemblyPath",
            jobAssembly,
          ],
          {
            cwd: options.cwd,
            env: windowsHelperEnvironment(),
            shell: false,
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"],
          },
        );
      }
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

  get negotiatedCapabilities(): readonly string[] {
    return Object.freeze([...this.#negotiatedCapabilities].sort());
  }

  get activeExecution(): Readonly<{
    actionId: string;
    requestId: string;
    executionId: string;
    state: string;
  }> | null {
    const values = [...this.#activeActions.values()];
    return values.at(-1) ?? null;
  }

  get latestReceipt(): GameAdapterActionReceipt | undefined {
    return this.#latestReceipt;
  }

  get adapterId(): string {
    return this.#options.expectedAdapterId;
  }

  get admission(): GameAdapterObservationAdmission | undefined {
    return this.#admission;
  }

  get catalog(): GameAdapterPublishedCatalog | undefined {
    return this.#catalog;
  }

  get catalogRevision(): number | undefined {
    return this.#catalog?.revision;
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
    void this.#shutdown(reasonCode, true);
    return this.#closedPromise;
  }

  async executeAction(request: GameAdapterActionRequest): Promise<GameAdapterActionReceipt> {
    this.#requireReady();
    this.#requireCapability("action");
    const catalog = this.#catalog;
    if (catalog === undefined) throw new Error("game_adapter_catalog_unavailable");
    const descriptor = catalog.actions.find(
      (action) => action.id === request.actionId && action.version === request.actionVersion,
    );
    if (descriptor === undefined) {
      throw new Error(`game_adapter_action_not_declared:${request.actionId}@${String(request.actionVersion)}`);
    }
    const argumentIssues = validateAdapterActionArguments(descriptor.inputSchema, request.arguments);
    const [firstArgumentIssue] = argumentIssues;
    if (firstArgumentIssue !== undefined) {
      throw new Error(`game_adapter_action_arguments_invalid:${firstArgumentIssue.path}:${firstArgumentIssue.code}`);
    }
    // The published CatalogPublish limits bound what this bridge sends: arguments are measured as UTF-8 JSON bytes,
    // and in-flight action.execute requests are capped per published maxConcurrentActions until the request settles.
    const serializedArgumentBytes = utf8JsonByteLength(request.arguments);
    if (serializedArgumentBytes > catalog.limits.maxInputBytes) {
      throw new Error(
        `game_adapter_action_arguments_too_large:${String(serializedArgumentBytes)}:${String(catalog.limits.maxInputBytes)}`,
      );
    }
    if (this.#inFlightActions >= catalog.limits.maxConcurrentActions) {
      throw new Error(`game_adapter_action_concurrency_exceeded:${String(catalog.limits.maxConcurrentActions)}`);
    }
    const catalogRevision = catalog.revision;
    this.#inFlightActions += 1;
    this.#activeActionSequence += 1;
    const activeKey = `${request.actionIdempotencyKey}:${String(this.#activeActionSequence)}`;
    this.#activeActions.set(
      activeKey,
      Object.freeze({
        actionId: request.actionId,
        requestId: request.actionIdempotencyKey,
        executionId: request.actionIdempotencyKey,
        state: "running",
      }),
    );
    try {
      const receipt = await this.#request<GameAdapterActionReceipt>({
        type: "action.execute",
        sessionId: this.#sessionId,
        payload: {
          actionId: request.actionId,
          actionVersion: request.actionVersion,
          catalogRevision,
          arguments: { ...request.arguments },
          actionIdempotencyKey: request.actionIdempotencyKey,
          ...(request.programContext === undefined
            ? {}
            : {
                programContext: { programId: request.programContext.programId, nodeId: request.programContext.nodeId },
              }),
          deadlineMs: request.deadlineMs,
          stopEpoch: request.stopEpoch,
        },
        expectedType: "action.receipt",
        correlate: (payload) => {
          if (payload.actionId !== request.actionId) return "action_receipt_actionId_mismatch";
          if (payload.actionVersion !== request.actionVersion) return "action_receipt_actionVersion_mismatch";
          if (payload.catalogRevision !== catalogRevision) return "action_receipt_catalogRevision_mismatch";
          if (payload.actionIdempotencyKey !== request.actionIdempotencyKey)
            return "action_receipt_actionIdempotencyKey_mismatch";
          if (!isDeepStrictEqual(payload.programContext, request.programContext))
            return "action_receipt_programContext_mismatch";
          return undefined;
        },
      });
      this.#latestReceipt = receipt;
      return receipt;
    } finally {
      this.#inFlightActions -= 1;
      this.#activeActions.delete(activeKey);
    }
  }

  async queryObservation(request: GameAdapterObservationQuery): Promise<GameAdapterObservationResult> {
    this.#requireReady();
    this.#requireCapability("observation");
    if (!this.#observationKinds.has(request.kind)) {
      throw new Error(`game_adapter_observation_kind_undeclared:${request.kind}`);
    }
    // Observation queries may precede the first catalog.publish, so the published maxInputBytes bounds parameters only
    // once the adapter has published limits; it is the same UTF-8 JSON byte measure as action arguments.
    const catalog = this.#catalog;
    if (catalog !== undefined) {
      const parameterBytes = utf8JsonByteLength(request.parameters);
      if (parameterBytes > catalog.limits.maxInputBytes) {
        throw new Error(
          `game_adapter_observation_parameters_too_large:${String(parameterBytes)}:${String(catalog.limits.maxInputBytes)}`,
        );
      }
    }
    return await this.#request<GameAdapterObservationResult>({
      type: "observation.query",
      sessionId: this.#sessionId,
      payload: {
        queryId: request.queryId,
        kind: request.kind,
        parameters: { ...request.parameters },
        ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
        ...(request.deadlineMs === undefined ? {} : { deadlineMs: request.deadlineMs }),
        ...(request.minWorldRevision === undefined ? {} : { minWorldRevision: request.minWorldRevision }),
      },
      expectedType: "observation.result",
      correlate: (payload) => {
        if (payload.queryId !== request.queryId) return "observation_result_queryId_mismatch";
        if (payload.kind !== request.kind) return "observation_result_kind_mismatch";
        return undefined;
      },
    });
  }

  async deliverSpeech(request: GameAdapterSpeechRequest): Promise<GameAdapterSpeechDelivered> {
    this.#requireReady();
    this.#requireCapability("speech");
    // Speech has no catalog prerequisite either; when limits are published, the published maxInputBytes bounds the
    // UTF-8 byte length of the delivered text.
    const catalog = this.#catalog;
    if (catalog !== undefined) {
      const textBytes = Buffer.byteLength(request.text, "utf8");
      if (textBytes > catalog.limits.maxInputBytes) {
        throw new Error(`game_adapter_speech_too_large:${String(textBytes)}:${String(catalog.limits.maxInputBytes)}`);
      }
    }
    return await this.#request<GameAdapterSpeechDelivered>({
      type: "speech.deliver",
      sessionId: this.#sessionId,
      payload: {
        deliveryId: request.deliveryId,
        text: request.text,
        ...(request.locale === undefined ? {} : { locale: request.locale }),
        ...(request.mode === undefined ? {} : { mode: request.mode }),
      },
      expectedType: "speech.delivered",
      correlate: (payload) => {
        if (payload.deliveryId !== request.deliveryId) return "speech_delivered_deliveryId_mismatch";
        return undefined;
      },
    });
  }

  async stopSession(request: GameAdapterStopRequest): Promise<GameAdapterStopSettled> {
    if (Number.isSafeInteger(request.stopEpoch) && request.stopEpoch > this.#lastStopEpoch) {
      this.#lastStopEpoch = request.stopEpoch;
    }
    return await this.#request<GameAdapterStopSettled>({
      type: "session.stop",
      payload: { stopEpoch: request.stopEpoch, reason: request.reason },
      expectedType: "stop.settled",
      correlate: (payload) => {
        if (payload.stopEpoch !== request.stopEpoch) return "stop_settled_stopEpoch_mismatch";
        return undefined;
      },
    });
  }

  #requireReady(): void {
    if (this.#phase === "ready") return;
    if (this.#failure !== undefined) throw new Error(this.#failureMessage(this.#failure));
    throw new Error(`game_adapter_process_closed:${this.#phase}`);
  }

  #requireCapability(capability: "action" | "observation" | "speech"): void {
    if (this.#negotiatedCapabilities.has(capability)) return;
    throw new Error(`game_adapter_capability_not_negotiated:${capability}`);
  }

  #request<TResponse>(
    input: Readonly<{
      type: OutboundRequestType;
      sessionId?: string;
      payload: Readonly<Record<string, unknown>>;
      expectedType: ResponseFrameType;
      correlate: (payload: Readonly<Record<string, unknown>>) => string | undefined;
    }>,
  ): Promise<TResponse> {
    this.#requireReady();
    // Bounded pending requests reject new calls locally while the bridge stays ready and existing calls keep waiting.
    if (this.#pendingRequests.size >= this.#maxPendingRequests) {
      throw new Error(
        `game_adapter_overloaded:pending_requests:${String(this.#pendingRequests.size)}:${String(this.#maxPendingRequests)}`,
      );
    }
    const requestId = this.#nextRequestId();
    const frame = {
      protocol: GAME_ADAPTER_PROTOCOL,
      type: input.type,
      requestId,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      payload: input.payload,
    };
    return new Promise<TResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.#pendingRequests.get(requestId);
        if (pending === undefined) return;
        this.#pendingRequests.delete(requestId);
        pending.reject(new Error(`game_adapter_request_timeout:${input.type}:${requestId}`));
      }, this.#requestTimeoutMs);
      const pending: PendingRequest = {
        expectedType: input.expectedType,
        resolve: (payload) => resolve(payload as unknown as TResponse),
        reject,
        timer,
        correlate: input.correlate,
      };
      this.#pendingRequests.set(requestId, pending);
      try {
        this.#writeFrame(frame);
      } catch (error) {
        clearTimeout(timer);
        this.#pendingRequests.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  #rejectPendingRequests(error: Error): void {
    const pendingRequests = [...this.#pendingRequests.values()];
    this.#pendingRequests.clear();
    for (const pending of pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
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
    if (frame.payload.capabilities.session !== 1) {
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
    const negotiatedCapabilities: Record<string, number> = { session: 1 };
    if (frame.payload.capabilities.observation === 1) negotiatedCapabilities.observation = 1;
    if (frame.payload.capabilities.action === 1) negotiatedCapabilities.action = 1;
    if (frame.payload.capabilities.speech === 1) negotiatedCapabilities.speech = 1;
    this.#negotiatedCapabilities.clear();
    for (const capability of Object.keys(negotiatedCapabilities)) this.#negotiatedCapabilities.add(capability);
    this.#observationKinds.clear();
    for (const declaration of frame.payload.observationKinds) this.#observationKinds.add(declaration.kind);
    try {
      this.#writeFrame({
        protocol: GAME_ADAPTER_PROTOCOL,
        type: "welcome",
        requestId: this.#nextRequestId(),
        replyTo: frame.requestId,
        payload: {
          adapterId: frame.payload.adapterId,
          negotiatedCapabilities,
          limits: { maxActionArgsBytes: GAME_ADAPTER_MAX_FRAME_BYTES, maxSpeechChars: MAX_SPEECH_CHARS },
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
    const message = frame as Readonly<{ type: string }>;
    if (message.type === "error") {
      const errorFrame = frame as Readonly<{ replyTo: string; payload: Readonly<{ code?: string; detail?: string }> }>;
      const code = typeof errorFrame.payload?.code === "string" ? errorFrame.payload.code : "unknown";
      const detail = typeof errorFrame.payload?.detail === "string" ? errorFrame.payload.detail : "";
      const pending = this.#pendingRequests.get(errorFrame.replyTo);
      if (pending !== undefined) {
        clearTimeout(pending.timer);
        this.#pendingRequests.delete(errorFrame.replyTo);
        pending.reject(new Error(`game_adapter_request_failed:${code}:${detail}`));
        return;
      }
      this.#fail("adapter_error", /^[a-z0-9_]{1,64}$/u.test(code) ? code : "unknown");
      return;
    }
    if (message.type === "catalog.publish") {
      this.#handleCatalogPublish(frame as CatalogPublishFrame);
      return;
    }
    if (message.type === "observation") {
      this.#handleObservationFrame(frame);
      return;
    }
    if (
      message.type === "action.receipt" ||
      message.type === "observation.result" ||
      message.type === "speech.delivered" ||
      message.type === "stop.settled"
    ) {
      this.#handleResponseFrame(frame as ResponseFrame);
      return;
    }
    this.#fail("adapter_unexpected_frame", message.type);
  }

  #handleCatalogPublish(frame: CatalogPublishFrame): void {
    const issues = validateAdapterCatalogPublish(frame.payload);
    if (issues.length > 0) {
      this.#fail(
        "adapter_catalog_rejected",
        issues
          .slice(0, 4)
          .map((issue) => `${issue.path}:${issue.code}`)
          .join(","),
      );
      return;
    }
    if (frame.sessionId !== this.#sessionId) {
      this.#fail("adapter_catalog_rejected", "session_mismatch");
      return;
    }
    const previousSeq = this.#catalogSeq;
    if (previousSeq !== undefined && frame.seq <= previousSeq) {
      this.#fail("adapter_catalog_rejected", `catalog_seq_not_increasing:${String(previousSeq)}:${String(frame.seq)}`);
      return;
    }
    const revision = frame.payload.catalogRevision;
    const previous = this.#catalog?.revision;
    if (previous !== undefined && revision <= previous) {
      this.#fail("adapter_catalog_rejected", `catalog_revision_not_increasing:${String(previous)}:${String(revision)}`);
      return;
    }
    this.#catalogSeq = frame.seq;
    this.#catalog = Object.freeze({
      revision,
      actions: Object.freeze(frame.payload.actions.map((action) => Object.freeze(action))),
      limits: Object.freeze({ ...frame.payload.limits }),
    });
  }

  #handleObservationFrame(frame: unknown): void {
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

  #handleResponseFrame(frame: ResponseFrame): void {
    const pending = this.#pendingRequests.get(frame.replyTo);
    if (pending === undefined) {
      this.#fail("adapter_unexpected_frame", `${frame.type}:${frame.replyTo}`);
      return;
    }
    if (pending.expectedType !== frame.type) {
      this.#fail("adapter_response_mismatch", `expected:${pending.expectedType}:received:${frame.type}`);
      return;
    }
    const mismatch = pending.correlate(frame.payload);
    if (mismatch !== undefined) {
      this.#fail("adapter_response_mismatch", mismatch);
      return;
    }
    clearTimeout(pending.timer);
    this.#pendingRequests.delete(frame.replyTo);
    pending.resolve(frame.payload);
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
    const failureError = new Error(this.#failureMessage(this.#failure));
    const wasReady = this.#phase === "ready";
    if (!wasReady) this.#rejectPendingReady(failureError);
    this.#rejectPendingRequests(failureError);
    void this.#shutdown(code, false);
  }

  #failureMessage(failure: GameAdapterProcessFailure): string {
    return `game_adapter_process_failed:${failure.code}${failure.detail === undefined ? "" : `:${failure.detail}`}`;
  }

  async #shutdown(reasonCode: string, notifyAdapter: boolean): Promise<void> {
    if (this.#phase === "closed" || this.#phase === "closing") return this.#closedPromise;
    const wasReady = this.#phase === "ready";
    this.#phase = "closing";
    this.#clearHandshakeTimer();
    this.#admission = undefined;
    const closedError = new Error(`game_adapter_process_closed:${reasonCode}`);
    this.#rejectPendingReady(closedError);
    this.#rejectPendingRequests(closedError);
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      if (notifyAdapter && wasReady) {
        try {
          this.#writeFrame({
            protocol: GAME_ADAPTER_PROTOCOL,
            type: "session.stop",
            requestId: this.#nextRequestId(),
            payload: { stopEpoch: this.#lastStopEpoch, reason: reasonCode.slice(0, 128) || "adapter_closed" },
          });
        } catch {
          /* the stdin close below remains the graceful notification */
        }
      }
      try {
        this.#child.stdin.end();
      } catch {
        /* child stdin already closed; bounded wait still follows */
      }
      let exited = await this.#waitForExitWithin(this.#options.shutdownTimeoutMs);
      if (!exited && this.#child.exitCode === null && this.#child.signalCode === null) {
        this.#terminateChildTree();
        exited = await this.#waitForExitWithin(this.#options.shutdownTimeoutMs);
      }
      void exited;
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

  #waitForExitWithin(timeoutMs: number): Promise<boolean> {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (exited: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.#child.off("exit", onExit);
        resolve(exited);
      };
      const onExit = (): void => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      this.#child.once("exit", onExit);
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

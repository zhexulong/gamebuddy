import { randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import {
  createBoundedUtf8NdjsonDecoder,
  encodeVoiceGatewayMessage,
  encodeVoiceGatewayMessageV2,
  isFinalTranscriptEvent,
  isOpaqueId,
  isSourceEventId,
  isVoiceGatewayEventV2,
  isVoiceGatewayRequest,
  isVoiceGatewayRequestV2,
  MAX_NDJSON_FRAME_BYTES,
  parseVoiceGatewayResponse,
  VOICE_PROTOCOL_VERSION,
  VOICE_PROTOCOL_VERSION_V2,
  type SpeechJobTerminalStatus,
  type VoiceGatewayEvent,
  type VoiceGatewayEventV2,
  type VoiceGatewayRequest,
  type VoiceGatewayRequestV2,
  type VoiceGatewayResponse,
  type VoiceInputDeviceInfo,
} from "@gamebuddy/voice-protocol";

import { MAX_VOICE_PARTIAL_TRANSCRIPT_CHARS } from "./tavern/browser-contract/schema-primitives.js";

import {
  VOICE_ASR_NO_SPEECH_REASON,
  type FinalVoiceInput,
  type VoiceAudioEpochAdmission,
  type VoiceAudioEpochBinding,
  type VoiceEnqueueAdmission,
  type VoiceExpression,
  type VoiceSpeechPort,
} from "./voice.js";

export { VOICE_ASR_NO_SPEECH_REASON };

/**
 * Opaque construction capability for the semantic Game entry. Its branded
 * payload can only originate from a healthy LocalVoiceGatewayClient; callers
 * cannot substitute a trace sink or arbitrary speech port.
 */
export type GameVoicePresentationAttachment = object;

type GameVoicePresentationPayload = Readonly<{
  voiceProfile: string;
  speechPort: VoiceSpeechPort;
  voiceAudioAdmission: VoiceAudioEpochAdmission;
  stopVoice(reasonCode: string): Promise<void>;
  /**
   * Turn-scoped streaming speech sink (the same v2 job lane Chat uses). Game
   * companion deltas attach to it so the native companion turn is voiced while
   * it generates, not only after a terminal receipt.
   */
  streamingSink: import("./voice.js").ChatVoiceSpeechPublisher;
}>;

const GAME_VOICE_PRESENTATIONS = new WeakMap<object, GameVoicePresentationPayload>();

export const MAX_PARTIAL_TRANSCRIPT_LENGTH = MAX_VOICE_PARTIAL_TRANSCRIPT_CHARS;

export type VoicePartialTranscript = Readonly<{
  sessionId: string;
  inputId: string;
  text: string;
}>;

export type VoiceAsrFailure = Readonly<{
  sessionId: string;
  inputId: string;
  locale: string;
  providerId: string;
  modelRevision: string;
  reasonCode: string;
  timestampMs: number;
  noSpeech: boolean;
}>;

export type VoiceSpeechState = Readonly<{
  sessionId: string;
  jobId: string;
  epoch: number;
  state: "queued" | "started" | "first_audio" | "completed" | "cancelled" | "failed";
  reasonCode: string;
}>;

export type VoiceSpeechQuietResult =
  | Readonly<{ ok: true; reason: "no_active_job" | "speech_stop_confirmed" }>
  | Readonly<{
      ok: false;
      reason: "speech_stop_unknown_after_admission" | "speech_stop_timeout" | "speech_stop_unconfirmed";
    }>;

type SpeechStopOutcome = "ok" | "unknown_after_admission" | "unconfirmed";

type SpeechStopWaiter = {
  readonly jobIds: ReadonlySet<string>;
  readonly outcomes: Map<string, SpeechStopOutcome>;
  finished: boolean;
  finish(result: VoiceSpeechQuietResult): void;
};

const REQUEST_TIMEOUT_MS = 5_000;
type Response = VoiceGatewayResponse;
type VoiceRequestType = VoiceGatewayRequest["type"];
type Pending = Readonly<{
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}>;

export type VoiceGatewayConnection = Readonly<{
  host?: "127.0.0.1" | "::1";
  port: number;
  token: string;
}>;

/**
 * Authenticated, localhost-only Host adapter for the independent Voice
 * Gateway. It has no access to PCM frames, provider credentials, or game
 * authority. Callers explicitly poll final events and route only validated
 * final transcripts into the normal player-input boundary.
 */
export class LocalVoiceGatewayClient implements VoiceSpeechPort {
  readonly #pending = new Map<string, Pending>();
  readonly #finalListeners = new Set<(input: FinalVoiceInput) => void>();
  readonly #playbackListeners = new Set<(observation: VoiceGatewayEventV2) => void>();
  readonly #partialListeners = new Set<(partial: VoicePartialTranscript) => void>();
  readonly #asrFailureListeners = new Set<(failure: VoiceAsrFailure) => void>();
  readonly #speechStateListeners = new Set<(state: VoiceSpeechState) => void>();
  #lastPartialTranscript: VoicePartialTranscript | undefined;
  readonly #activeV1SpeechJobs = new Map<string, Readonly<{ jobId: string; sessionId: string }>>();
  readonly #activeV2SpeechJobs = new Map<string, Readonly<{ jobId: string; sessionId: string }>>();
  readonly #speechStopWaiters = new Set<SpeechStopWaiter>();
  #socket: Socket | undefined;
  readonly #framer = createBoundedUtf8NdjsonDecoder({
    maxRecordBytes: MAX_NDJSON_FRAME_BYTES,
    maxBufferedBytes: MAX_NDJSON_FRAME_BYTES,
  });
  #connected = false;
  #eventCursor = 0;
  #pollPromise: Promise<void> | undefined;
  readonly #deliveredInputs = new Set<string>();
  #eventSessionId: string | undefined;
  #sessionBootstrapped = false;
  readonly #audioEpochBindings = new WeakSet<VoiceAudioEpochBinding>();
  readonly #audioEpochGenerations = new WeakMap<VoiceAudioEpochBinding, number>();
  #audioAdmissionGeneration = 0;
  /** Voice-local surface state for the additive snapshot `voice` projection. */
  /**
   * External (v1 enqueue / v2 stream) accepted utterances. The v2 runtime
   * pushes only terminal playback observations, so speaking is derived here:
   * accepted job +1, terminal observation -1 (clamped).
   */
  #surfaceActiveJobs = 0;

  private constructor(private readonly connection: Required<VoiceGatewayConnection>) {}

  public static async connect(connection: VoiceGatewayConnection): Promise<LocalVoiceGatewayClient> {
    const host = connection.host ?? "127.0.0.1";
    if (host !== "127.0.0.1" && host !== "::1") throw new Error("voice_gateway_loopback_required");
    if (!Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65_535)
      throw new Error("invalid_voice_gateway_port");
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(connection.token)) throw new Error("invalid_voice_gateway_token");
    const client = new LocalVoiceGatewayClient({ ...connection, host });
    await client.open();
    await client.hello();
    return client;
  }

  public get connected(): boolean {
    return this.#connected;
  }
  #capabilities: Readonly<{
    providerId: string;
    modelRevision: string;
    perUtteranceDirection: boolean;
    ready: boolean;
    epoch: number;
  }> = Object.freeze({
    providerId: "unavailable",
    modelRevision: "unavailable",
    perUtteranceDirection: false,
    ready: false,
    epoch: 0,
  });
  public get capabilities() {
    return this.#capabilities;
  }

  /**
   * Narrow voice-surface reader for the browser snapshot (additive v1 field).
   * Returns `null` while the client is not ready: the snapshot then omits the
   * field and the frontend renders no mic icon. Once ready, the reading is
   * `ready` or `speaking` (a v2 playback observation in flight). This never
   * exposes the client, token, epoch, provider, or any audio fact.
   */
  public createVoiceSurfaceReader(): () => Readonly<{ state: "unavailable" | "ready" | "speaking" }> | null {
    return () => {
      if (!this.#connected || !this.#capabilities.ready) return null;
      return Object.freeze({
        state: this.#surfaceActiveJobs > 0 ? ("speaking" as const) : ("ready" as const),
      });
    };
  }

  /** Derives the redacted surface state from accepted jobs and terminal observations. */
  #trackVoiceSurface(value: VoiceGatewayEventV2): void {
    if (value.type !== "playback_observation") return;
    const status = value.terminalStatus;
    if (!isTerminalPlaybackStatus(status)) return;
    if (this.#surfaceActiveJobs > 0) this.#surfaceActiveJobs -= 1;
    const confirmedTerminal =
      status === "completed" ||
      status === "cancelled" ||
      status === "failed_before_side_effect" ||
      status === "not_accepted";
    if (confirmedTerminal) this.#activeV2SpeechJobs.delete(value.speechJobId);
    const outcome: SpeechStopOutcome =
      status === "unknown_after_admission"
        ? "unknown_after_admission"
        : status === "quarantined"
          ? "unconfirmed"
          : "ok";
    this.#recordSpeechJobTerminal(value.speechJobId, outcome);
  }
  public get epoch(): number {
    return this.#capabilities?.epoch ?? 0;
  }

  public get activeSpeechJobCount(): number {
    return this.#activeV1SpeechJobs.size + this.#activeV2SpeechJobs.size;
  }

  public get activeV1SpeechJobIds(): readonly string[] {
    return Object.freeze([...this.#activeV1SpeechJobs.keys()]);
  }

  public get lastPartialTranscript(): VoicePartialTranscript | undefined {
    return this.#lastPartialTranscript;
  }

  /**
   * Produces opaque bindings for the gateway-authenticated ready capability
   * epoch. This is deliberately client-owned: no caller can construct a
   * numeric epoch binding that the enqueue fence will accept.
   */
  public createAudioEpochAdmission(): VoiceAudioEpochAdmission {
    return Object.freeze({
      capture: () => this.captureAudioEpochBinding(),
      assertCurrent: (binding: VoiceAudioEpochBinding) => this.assertCurrentAudioEpochBinding(binding),
      epoch: (binding: VoiceAudioEpochBinding) => this.audioEpoch(binding),
    });
  }

  /**
   * Mints an opaque Game-only attachment after the client has passed its
   * authenticated health check. Only `consumeGameVoicePresentationAttachment`
   * can unwrap it at the materializer boundary.
   */
  public createGameVoicePresentationAttachment(voiceProfile: string): GameVoicePresentationAttachment {
    if (!isOpaque(voiceProfile)) throw new Error("invalid_voice_profile");
    this.currentReadyCapabilities();
    const attachment = Object.freeze({});
    GAME_VOICE_PRESENTATIONS.set(
      attachment,
      Object.freeze({
        voiceProfile,
        speechPort: this,
        voiceAudioAdmission: this.createAudioEpochAdmission(),
        stopVoice: (reasonCode: string) => this.stopAll(reasonCode),
        streamingSink: this.createChatVoiceStreamingSink(voiceProfile),
      }),
    );
    return attachment;
  }

  /**
   * Host-owned streaming speech sink for the Chat presentation lane (the
   * same delta stream the browser preview receives). One Chat turn maps to
   * one v2 speech job: begin() opens it, append() feeds incremental deltas,
   * finalize() commits the last chunk (isFinalChunk=true), cancel() interrupts
   * the exact job. The sink is voice-local: it never touches ChatThreadStore
   * and never cancels any Game action.
   */
  public createChatVoiceStreamingSink(voiceProfile?: string): import("./voice.js").ChatVoiceSpeechPublisher {
    let speechJobId: string | undefined;
    let sessionId: string | undefined;
    let chunkIndex = 0;
    let deadlineMs = 0;
    return Object.freeze({
      begin: async (turnId: string) => {
        if (speechJobId !== undefined) throw new Error("voice_speech_job_already_open");
        sessionId = `chat_turn_${turnId}_session`;
        speechJobId = `chat_turn_${turnId}_${randomUUID()}`;
        chunkIndex = 0;
        // A turn may stream for up to 3 minutes; the job deadline starts at
        // begin so an abandoned turn cannot hold the gateway slot forever.
        deadlineMs = Date.now() + 180_000;
      },
      append: async (delta: string) => {
        if (speechJobId === undefined || sessionId === undefined) return;
        if (delta.length === 0) return;
        await this.streamSpeechChunk(sessionId, speechJobId, chunkIndex, delta, false, deadlineMs, voiceProfile);
        chunkIndex += 1;
      },
      finalize: async () => {
        if (speechJobId === undefined || sessionId === undefined) return;
        if (chunkIndex === 0) {
          // No delta ever arrived: nothing to voice; keep it closed.
          speechJobId = undefined;
          sessionId = undefined;
          return;
        }
        // The protocol requires a non-empty final deltaText. The chunker
        // treats a lone punctuation symbol as noise (skipped, never voiced),
        // so sending "。" settles the job without adding audio.
        await this.streamSpeechChunk(sessionId, speechJobId, chunkIndex, "。", true, deadlineMs, voiceProfile);
        chunkIndex += 1;
        speechJobId = undefined;
        sessionId = undefined;
      },
      cancel: async () => {
        if (speechJobId === undefined || sessionId === undefined) return;
        const jobId = speechJobId;
        const jobSession = sessionId;
        speechJobId = undefined;
        sessionId = undefined;
        await this.cancelSpeechStreamJob(jobSession, jobId, "speech_cancelled");
      },
    });
  }

  public close(): void {
    this.#socket?.destroy();
    this.handleClose("voice_gateway_closed");
  }

  /**
   * Voice-local streaming surface: send a delta text chunk for a speech job.
   * v2 is a push lane — the server confirms via pushed playback_observation,
   * which callers may subscribe to with onPlaybackObservation(). This never
   * touches ChatThreadStore and never cancels any Game action.
   */
  public async streamSpeechChunk(
    sessionId: string,
    speechJobId: string,
    chunkIndex: number,
    deltaText: string,
    isFinalChunk: boolean,
    deadlineMs: number,
    voiceProfile?: string,
  ): Promise<void> {
    if (!this.#connected || this.#socket === undefined || this.#socket.destroyed)
      throw new Error("voice_gateway_disconnected");
    // The v2 lane runs on the authenticated socket with the current healthy
    // gateway epoch as its connectionEpoch; a stale/unhealthy gateway has no
    // usable streaming lane (same gate as v1 speech enqueue).
    const connectionEpoch = this.currentReadyCapabilities().epoch;
    const request: VoiceGatewayRequestV2 = {
      protocolVersion: VOICE_PROTOCOL_VERSION_V2,
      sessionId,
      connectionEpoch,
      timestampMs: Date.now(),
      type: "stream_speech_chunk",
      requestId: randomUUID(),
      speechJobId,
      chunkIndex,
      deltaText,
      isFinalChunk,
      deadlineMs,
      ...(voiceProfile === undefined ? {} : { voiceProfile }),
    };
    if (!isVoiceGatewayRequestV2(request)) throw new Error("invalid_voice_gateway_v2_request");
    this.#socket.write(encodeVoiceGatewayMessageV2(request));
    // A streamed job is an in-flight voice surface until its terminal
    // playback observation arrives back on the same socket. The v2 runtime
    // pushes one observation per job, so the counter increments once per job
    // (first chunk), not once per chunk: multi-chunk turns must still settle
    // back to ready after their single terminal observation.
    if (chunkIndex === 0) {
      this.#surfaceActiveJobs += 1;
      this.#activeV2SpeechJobs.set(speechJobId, Object.freeze({ jobId: speechJobId, sessionId }));
    }
  }

  public onPlaybackObservation(listener: (observation: VoiceGatewayEventV2) => void): () => void {
    this.#playbackListeners.add(listener);
    return () => this.#playbackListeners.delete(listener);
  }

  public onV2GatewayState(listener: (state: VoiceGatewayEventV2) => void): () => void {
    return this.onPlaybackObservation(listener);
  }

  /**
   * Voice-local interrupt of one exact v2 speech job. Never touches Chat or
   * Game state; idempotent and safe to call after the job already settled.
   */
  private async cancelSpeechStreamJob(sessionId: string, speechJobId: string, reason: string): Promise<void> {
    if (!this.#connected || this.#socket === undefined || this.#socket.destroyed) return;
    const connectionEpoch = this.currentReadyCapabilities().epoch;
    const request: VoiceGatewayRequestV2 = {
      protocolVersion: VOICE_PROTOCOL_VERSION_V2,
      sessionId,
      connectionEpoch,
      timestampMs: Date.now(),
      type: "cancel_speech",
      requestId: randomUUID(),
      speechJobId,
      reason,
    };
    if (!isVoiceGatewayRequestV2(request)) return;
    this.#socket.write(encodeVoiceGatewayMessageV2(request));
  }

  public onFinalTranscript(listener: (input: FinalVoiceInput) => void): () => void {
    this.#finalListeners.add(listener);
    return () => this.#finalListeners.delete(listener);
  }

  public onPartialTranscript(listener: (partial: VoicePartialTranscript) => void): () => void {
    this.#partialListeners.add(listener);
    return () => this.#partialListeners.delete(listener);
  }

  public onAsrFailure(listener: (failure: VoiceAsrFailure) => void): () => void {
    this.#asrFailureListeners.add(listener);
    return () => this.#asrFailureListeners.delete(listener);
  }

  public onSpeechState(listener: (state: VoiceSpeechState) => void): () => void {
    this.#speechStateListeners.add(listener);
    return () => this.#speechStateListeners.delete(listener);
  }

  /**
   * Read-only enumeration of the Windows output endpoints the gateway can
   * render to. Returns bounded `{ id: waveout:N, name }` entries; an empty
   * list means no enumerator is available (non-Windows or headless). The
   * result is always authenticated-loopback-only and never appears in public
   * gateway state.
   */
  public async listOutputDevices(): Promise<readonly Readonly<{ id: string; name: string }>[]> {
    if (!this.#connected || this.#socket === undefined || this.#socket.destroyed)
      throw new Error("voice_gateway_disconnected");
    const response = await this.request("list_output_devices", {});
    if (response.type !== "output_devices" || !Array.isArray(response.devices))
      throw new Error("invalid_voice_gateway_devices");
    return Object.freeze(
      response.devices.map((device) =>
        Object.freeze({
          id: device.id,
          name: device.name,
        }),
      ),
    );
  }

  public async listInputDevices(): Promise<readonly VoiceInputDeviceInfo[]> {
    if (!this.#connected || this.#socket === undefined || this.#socket.destroyed)
      throw new Error("voice_gateway_disconnected");
    const response = await this.request("list_input_devices", {});
    if (response.type !== "input_devices" || !Array.isArray(response.devices))
      throw new Error("invalid_voice_gateway_devices");
    return Object.freeze(
      response.devices.map((device) =>
        Object.freeze({
          id: device.id,
          name: device.name,
          ...(device.isLoopback === undefined ? {} : { isLoopback: device.isLoopback }),
        }),
      ),
    );
  }

  public async pttStart(options: Readonly<{ sessionId: string; inputId?: string; locale?: string }>): Promise<void> {
    const response = await this.request("ptt_start", {
      sessionId: options.sessionId,
      ...(options.inputId === undefined ? {} : { inputId: options.inputId }),
      ...(options.locale === undefined ? {} : { locale: options.locale }),
    });
    if (response.type !== "accepted" || response.value === false)
      throw new Error(response.type === "error" ? response.reasonCode : "voice_ptt_start_rejected");
  }

  public async pttStop(options: Readonly<{ reasonCode?: string }> = {}): Promise<void> {
    const response = await this.request(
      "ptt_stop",
      options.reasonCode === undefined ? {} : { reasonCode: options.reasonCode },
    );
    if (response.type !== "accepted" || response.value === false)
      throw new Error(response.type === "error" ? response.reasonCode : "voice_ptt_stop_rejected");
  }

  public async captureCancel(options: Readonly<{ reasonCode?: string }> = {}): Promise<void> {
    const response = await this.request(
      "capture_cancel",
      options.reasonCode === undefined ? {} : { reasonCode: options.reasonCode },
    );
    if (response.type !== "accepted" || response.value === false)
      throw new Error(response.type === "error" ? response.reasonCode : "voice_capture_cancel_rejected");
  }

  public async health(voiceProfile?: string): Promise<
    Readonly<{
      providerId: string;
      modelRevision: string;
      perUtteranceDirection: boolean;
      ready: boolean;
      epoch: number;
    }>
  > {
    // A health refresh is a revalidation boundary. Revoke first so a timeout,
    // protocol failure, or unavailable result cannot retain prior admission.
    const revalidationGeneration = this.invalidateAudioAdmission();
    const response = await this.request("health", voiceProfile === undefined ? {} : { voiceProfile });
    if (
      response.type !== "health" ||
      response.protocolVersion !== VOICE_PROTOCOL_VERSION ||
      response.capabilities === undefined ||
      !isCapabilityProfile(response.capabilities)
    )
      throw new Error("voice_gateway_unhealthy");
    const capabilities = Object.freeze({ ...response.capabilities });
    if (!capabilities.ready || response.status !== "ready") throw new Error("voice_gateway_unavailable");
    // A newer revalidation owns admission from its synchronous revocation.
    // A stale success must not recreate a ready enqueue route.
    if (revalidationGeneration !== this.#audioAdmissionGeneration) throw new Error("voice_gateway_health_superseded");
    this.#capabilities = capabilities;
    return capabilities;
  }

  /**
   * Establish a fresh cursor for a reusable Host-owned session binding. The
   * gateway protocol has no separate cursor query, so an after=MAX_SAFE_INTEGER
   * events request is used as a bounded freshness probe: the gateway returns no
   * events and its current next cursor. Only events committed after that probe
   * can be delivered by subsequent polling.
   */
  public async bootstrapSession(sessionId: string): Promise<void> {
    if (!isOpaque(sessionId) || this.#pollPromise !== undefined) throw new Error("invalid_voice_session");
    this.#eventSessionId = sessionId;
    this.#eventCursor = 0;
    this.#deliveredInputs.clear();
    this.#sessionBootstrapped = false;
    const response = await this.request("events", {
      after: Number.MAX_SAFE_INTEGER,
      sessionId,
    });
    if (response.type !== "events" || !Array.isArray(response.events) || response.events.length !== 0)
      throw new Error("invalid_voice_gateway_session_bootstrap");
    const next = response.type === "events" ? response.next : undefined;
    if (typeof next !== "number" || !Number.isSafeInteger(next) || next < 0)
      throw new Error("invalid_voice_gateway_session_bootstrap");
    this.#eventCursor = next as number;
    this.#sessionBootstrapped = true;
  }

  /** Polling is deliberate: Voice Gateway stays independent and retains no Host callback port. */
  public pollEvents(sessionId = this.#eventSessionId): Promise<void> {
    if (!this.#sessionBootstrapped || !isOpaque(sessionId) || sessionId !== this.#eventSessionId)
      return Promise.reject(new Error("voice_session_required"));
    if (this.#pollPromise !== undefined) return this.#pollPromise;
    this.#pollPromise = this.pollEventsOnce(sessionId).finally(() => {
      this.#pollPromise = undefined;
    });
    return this.#pollPromise;
  }

  private async pollEventsOnce(sessionId: string): Promise<void> {
    const response = await this.request("events", { after: this.#eventCursor, sessionId });
    if (response.type === "error" && response.reasonCode === "voice_event_cursor_expired")
      throw new Error("voice_event_cursor_expired");
    if (
      response.type !== "events" ||
      !Array.isArray(response.events) ||
      !Number.isSafeInteger(response.next) ||
      (response.next as number) < this.#eventCursor
    )
      throw new Error("invalid_voice_gateway_events");
    const next = response.next as number;
    for (const event of response.events) this.#dispatchPolledEvent(event, sessionId);
    this.#eventCursor = next;
  }

  #dispatchPolledEvent(event: VoiceGatewayEvent, sessionId: string): void {
    const final = finalVoiceInput(event);
    if (final !== null && final.sessionId === sessionId && !this.#deliveredInputs.has(final.inputId)) {
      this.#deliverFinalInput(final);
      return;
    }
    if (event.sessionId !== sessionId) return;
    if (event.type === "partial_transcript") this.#emitPartialTranscript(event);
    else if (event.type === "asr_failure") this.#emitAsrFailure(event);
    else if (event.type === "speech_state") this.#handleSpeechState(event);
  }

  #deliverFinalInput(final: FinalVoiceInput): void {
    this.#deliveredInputs.add(final.inputId);
    if (this.#deliveredInputs.size > 4_096) this.#deliveredInputs.delete(this.#deliveredInputs.values().next().value!);
    for (const listener of this.#finalListeners) listener(final);
  }

  #emitPartialTranscript(event: Extract<VoiceGatewayEvent, { type: "partial_transcript" }>): void {
    const text =
      event.text.length > MAX_PARTIAL_TRANSCRIPT_LENGTH
        ? event.text.slice(0, MAX_PARTIAL_TRANSCRIPT_LENGTH)
        : event.text;
    const partial: VoicePartialTranscript = Object.freeze({
      sessionId: event.sessionId,
      inputId: event.inputId,
      text,
    });
    this.#lastPartialTranscript = partial;
    for (const listener of this.#partialListeners) listener(partial);
  }

  #emitAsrFailure(event: Extract<VoiceGatewayEvent, { type: "asr_failure" }>): void {
    const failure: VoiceAsrFailure = Object.freeze({
      sessionId: event.sessionId,
      inputId: event.inputId,
      locale: event.locale,
      providerId: event.providerId,
      modelRevision: event.modelRevision,
      reasonCode: event.reasonCode,
      timestampMs: event.timestampMs,
      noSpeech: event.reasonCode === VOICE_ASR_NO_SPEECH_REASON,
    });
    for (const listener of this.#asrFailureListeners) listener(failure);
  }

  #handleSpeechState(event: Extract<VoiceGatewayEvent, { type: "speech_state" }>): void {
    const state: VoiceSpeechState = Object.freeze({
      sessionId: event.sessionId,
      jobId: event.jobId,
      epoch: event.epoch,
      state: event.state,
      reasonCode: event.reasonCode,
    });
    for (const listener of this.#speechStateListeners) listener(state);
    if (event.state === "completed" || event.state === "cancelled" || event.state === "failed") {
      if (this.#activeV1SpeechJobs.delete(event.jobId) && this.#surfaceActiveJobs > 0) {
        this.#surfaceActiveJobs -= 1;
      }
      this.#recordSpeechJobTerminal(event.jobId, "ok");
    }
  }

  public async enqueue(expression: VoiceExpression, admission: VoiceEnqueueAdmission): Promise<void> {
    // Reading an expression can invoke a caller-controlled getter or Proxy.
    // Materialize its primitive protocol payload before the admission fence so
    // no caller-controlled value can reenter between the final assertions and
    // the socket write.
    const job = snapshotSpeechEnqueueJob(expression);
    // This is the final synchronous fence before request construction and the
    // socket write below. Do not move either assertion before asynchronous work.
    admission.assertHostCurrent(admission.hostBinding);
    admission.assertAudioCurrent(admission.audioBinding);
    // The Host assertion is a distinct final fence, but it cannot establish
    // this client's gateway epoch authority. Validate the opaque binding in
    // the concrete client as the last synchronous step before the write.
    this.assertCurrentAudioEpochBinding(admission.audioBinding);
    const response = await this.request("speech_enqueue", { job });
    if (response.type !== "accepted" || response.value !== true)
      throw new Error(response.type === "error" ? response.reasonCode : "voice_speech_rejected");
    // An accepted utterance is an in-flight voice surface; the terminal
    // playback observation (pushed by the v2 runtime) decrements it.
    this.#surfaceActiveJobs += 1;
    this.#activeV1SpeechJobs.set(job.jobId, Object.freeze({ jobId: job.jobId, sessionId: job.sessionId }));
  }

  public async waitForSpeechQuietBeforeCapture(
    options: Readonly<{ timeoutMs: number }>,
  ): Promise<VoiceSpeechQuietResult> {
    const timeoutMs = options.timeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new Error("invalid_voice_quiet_timeout");
    const v1Jobs = [...this.#activeV1SpeechJobs.values()];
    const v2Jobs = [...this.#activeV2SpeechJobs.values()];
    if (v1Jobs.length === 0 && v2Jobs.length === 0) return Object.freeze({ ok: true, reason: "no_active_job" });
    const jobIds = new Set<string>([...v1Jobs.map((job) => job.jobId), ...v2Jobs.map((job) => job.jobId)]);
    return await new Promise<VoiceSpeechQuietResult>((resolvePromise) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter: SpeechStopWaiter = {
        jobIds,
        outcomes: new Map(),
        finished: false,
        finish: (result) => {
          if (waiter.finished) return;
          waiter.finished = true;
          if (timer !== undefined) clearTimeout(timer);
          this.#speechStopWaiters.delete(waiter);
          resolvePromise(result);
        },
      };
      this.#speechStopWaiters.add(waiter);
      timer = setTimeout(() => waiter.finish(Object.freeze({ ok: false, reason: "speech_stop_timeout" })), timeoutMs);
      void this.#driveSpeechStop(v1Jobs, v2Jobs, waiter);
    });
  }

  async #driveSpeechStop(
    v1Jobs: readonly Readonly<{ jobId: string; sessionId: string }>[],
    v2Jobs: readonly Readonly<{ jobId: string; sessionId: string }>[],
    waiter: SpeechStopWaiter,
  ): Promise<void> {
    try {
      for (const job of v1Jobs) {
        if (waiter.finished) return;
        const response = await this.request("speech_cancel", {
          jobId: job.jobId,
          reasonCode: "speech_stop_for_capture",
        });
        if (response.type !== "accepted" || response.value !== true) {
          waiter.finish(Object.freeze({ ok: false, reason: "speech_stop_unconfirmed" }));
          return;
        }
      }
      for (const job of v2Jobs) {
        if (waiter.finished) return;
        await this.cancelSpeechStreamJob(job.sessionId, job.jobId, "speech_stop_for_capture");
      }
    } catch {
      waiter.finish(Object.freeze({ ok: false, reason: "speech_stop_unconfirmed" }));
      return;
    }
    while (!waiter.finished) {
      if (this.#sessionBootstrapped && this.#eventSessionId !== undefined) {
        try {
          await this.pollEvents(this.#eventSessionId);
        } catch {
          // Poll failure defers to the bounded timeout.
        }
      }
      if (waiter.finished) return;
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));
    }
  }

  #recordSpeechJobTerminal(jobId: string, outcome: SpeechStopOutcome): void {
    for (const waiter of [...this.#speechStopWaiters]) {
      if (!waiter.jobIds.has(jobId) || waiter.outcomes.has(jobId)) continue;
      waiter.outcomes.set(jobId, outcome);
      if (outcome === "unknown_after_admission") {
        waiter.finish(Object.freeze({ ok: false, reason: "speech_stop_unknown_after_admission" }));
        continue;
      }
      if (outcome === "unconfirmed") {
        waiter.finish(Object.freeze({ ok: false, reason: "speech_stop_unconfirmed" }));
        continue;
      }
      let allSettled = true;
      for (const pendingId of waiter.jobIds) {
        if (!waiter.outcomes.has(pendingId)) {
          allSettled = false;
          break;
        }
      }
      if (allSettled) waiter.finish(Object.freeze({ ok: true, reason: "speech_stop_confirmed" }));
    }
  }

  public async stopAll(reasonCode = "player_stop_all"): Promise<void> {
    const response = await this.request("stop_all", { reasonCode });
    if (response.type !== "accepted" || response.value !== true)
      throw new Error(response.type === "error" ? response.reasonCode : "voice_stop_rejected");
    // Stop acceptance changes the remote mixer state. Revoke synchronously,
    // before the asynchronous authenticated revalidation below.
    const revalidate = this.#capabilities !== undefined;
    this.invalidateAudioAdmission();
    if (revalidate) await this.health();
  }

  private invalidateAudioAdmission(): number {
    this.#capabilities = Object.freeze({
      providerId: "unavailable",
      modelRevision: "unavailable",
      perUtteranceDirection: false,
      ready: false,
      epoch: 0,
    });
    this.#audioAdmissionGeneration++;
    return this.#audioAdmissionGeneration;
  }

  private captureAudioEpochBinding(): VoiceAudioEpochBinding {
    this.currentReadyCapabilities();
    const binding = Object.freeze({});
    this.#audioEpochBindings.add(binding);
    this.#audioEpochGenerations.set(binding, this.#audioAdmissionGeneration);
    return binding;
  }

  private assertCurrentAudioEpochBinding(binding: VoiceAudioEpochBinding): void {
    const generation = this.bindingGeneration(binding);
    if (generation !== this.#audioAdmissionGeneration) throw new Error("voice_audio_epoch_stale");
    this.currentReadyCapabilities();
  }

  private audioEpoch(binding: VoiceAudioEpochBinding): number {
    this.assertCurrentAudioEpochBinding(binding);
    return this.currentReadyCapabilities().epoch;
  }

  private bindingGeneration(binding: VoiceAudioEpochBinding): number {
    if (typeof binding !== "object" || binding === null || !this.#audioEpochBindings.has(binding))
      throw new Error("invalid_voice_audio_epoch_binding");
    const generation = this.#audioEpochGenerations.get(binding);
    if (generation === undefined) throw new Error("invalid_voice_audio_epoch_binding");
    return generation;
  }

  private currentReadyCapabilities(): Readonly<{
    providerId: string;
    modelRevision: string;
    perUtteranceDirection: boolean;
    ready: boolean;
    epoch: number;
  }> {
    if (!this.#connected) throw new Error("voice_gateway_disconnected");
    if (this.#capabilities === undefined || !this.#capabilities.ready) throw new Error("voice_gateway_unavailable");
    return this.#capabilities;
  }

  private async open(): Promise<void> {
    await new Promise<void>((resolvePromise, reject) => {
      const socket = createConnection({ host: this.connection.host, port: this.connection.port });
      const fail = (error: Error) => {
        socket.destroy();
        reject(error);
      };
      socket.once("error", fail);
      socket.once("connect", () => {
        socket.off("error", fail);
        this.#socket = socket;
        socket.on("data", (chunk: Buffer) => this.receive(chunk));
        socket.on("error", () => this.handleClose("voice_gateway_socket_error"));
        socket.on("end", () => this.finishReceive());
        socket.on("close", () => this.handleClose("voice_gateway_closed"));
        this.#connected = true;
        resolvePromise();
      });
    });
  }

  private async hello(): Promise<void> {
    const response = await this.request("hello", {
      token: this.connection.token,
      protocolVersion: VOICE_PROTOCOL_VERSION,
    });
    if (response.type !== "hello_ack" || response.protocolVersion !== VOICE_PROTOCOL_VERSION)
      throw new Error(response.type === "error" ? response.reasonCode : "voice_gateway_authentication_failed");
  }

  private request(type: VoiceRequestType, payload: Record<string, unknown>): Promise<Response> {
    if (!this.#connected || this.#socket === undefined || this.#socket.destroyed)
      return Promise.reject(new Error("voice_gateway_disconnected"));
    const requestId = randomUUID();
    const message: unknown = { type, requestId, ...payload };
    if (!isVoiceGatewayRequest(message)) return Promise.reject(new Error("invalid_voice_gateway_request"));
    const line = encodeVoiceGatewayMessage(message);
    return new Promise<Response>((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        reject(new Error("voice_gateway_response_timeout"));
      }, REQUEST_TIMEOUT_MS);
      this.#pending.set(requestId, { resolve: resolvePromise, reject, timer });
      this.#socket!.write(line, (error) => {
        if (error != null) {
          clearTimeout(timer);
          this.#pending.delete(requestId);
          reject(error);
        }
      });
    });
  }

  private receive(chunk: Buffer): void {
    let frames: readonly string[];
    try {
      frames = this.#framer.push(chunk);
    } catch {
      this.close();
      return;
    }
    for (const line of frames) {
      // v2 events arrive pushed on the same authenticated socket; they have
      // no requestId, so they cannot resolve a pending v1 request.
      let value: unknown;
      try {
        value = JSON.parse(line) as unknown;
      } catch {
        value = null;
      }
      if (isVoiceGatewayEventV2(value) && this.#capabilities.ready) {
        // Degradation guard: a quarantined gateway is not a usable audio
        // surface — revoke the audio admission so the Host gracefully falls
        // back to plain text (game action execution is untouched).
        if (value.type === "gateway_state" && value.state.reasonCode === "quarantined") {
          this.invalidateAudioAdmission();
        }
        this.#trackVoiceSurface(value);
        for (const listener of this.#playbackListeners) listener(value);
        continue;
      }
      const response = parseVoiceGatewayResponse(line);
      if (response === null) {
        this.close();
        return;
      }
      if (response.requestId === null) continue;
      const pending = this.#pending.get(response.requestId);
      if (pending === undefined) continue;
      this.#pending.delete(response.requestId);
      clearTimeout(pending.timer);
      pending.resolve(response);
    }
  }

  private finishReceive(): void {
    try {
      this.#framer.finish();
    } catch {
      this.close();
    }
  }

  private handleClose(reasonCode: string): void {
    if (!this.#connected && this.#pending.size === 0) return;
    this.#connected = false;
    this.#socket = undefined;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reasonCode));
    }
    this.#pending.clear();
    for (const waiter of [...this.#speechStopWaiters]) {
      waiter.finish(Object.freeze({ ok: false, reason: "speech_stop_unconfirmed" }));
    }
  }
}

/** Internal unwrapping boundary for the semantic Game materializer. */
export function consumeGameVoicePresentationAttachment(
  attachment: GameVoicePresentationAttachment,
): GameVoicePresentationPayload {
  if (typeof attachment !== "object" || attachment === null)
    throw new Error("invalid_game_voice_presentation_attachment");
  const payload = GAME_VOICE_PRESENTATIONS.get(attachment);
  if (payload === undefined) throw new Error("invalid_game_voice_presentation_attachment");
  return payload;
}

function snapshotSpeechEnqueueJob(expression: VoiceExpression): Readonly<{
  jobId: string;
  sessionId: string;
  epoch: number;
  sourceEventId: string;
  text: string;
  locale: string;
  voiceProfile: string;
  expiresAtMs: number;
  interruptible: true;
  direction?: string;
}> {
  // Explicit property reads make the caller-controlled boundary visible and
  // ensure the request/JSON serialization receives only this plain object.
  const jobId = expression.expressionId;
  const sessionId = expression.sessionId;
  const epoch = expression.epoch;
  const sourceEventId = expression.sourceEventId;
  const text = expression.text;
  const locale = expression.locale;
  const voiceProfile = expression.voiceProfile;
  const expiresAtMs = expression.expiresAtMs;
  const direction = expression.direction;
  if (
    typeof jobId !== "string" ||
    typeof sessionId !== "string" ||
    typeof epoch !== "number" ||
    typeof sourceEventId !== "string" ||
    typeof text !== "string" ||
    typeof locale !== "string" ||
    typeof voiceProfile !== "string" ||
    typeof expiresAtMs !== "number" ||
    (direction !== undefined && typeof direction !== "string")
  )
    throw new Error("invalid_voice_expression");
  return Object.freeze({
    jobId,
    sessionId,
    epoch,
    sourceEventId,
    text,
    locale,
    voiceProfile,
    expiresAtMs,
    interruptible: true,
    ...(direction === undefined ? {} : { direction }),
  });
}

function isCapabilityProfile(value: unknown): value is {
  providerId: string;
  modelRevision: string;
  perUtteranceDirection: boolean;
  ready: boolean;
  epoch: number;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    isOpaque((value as { providerId?: unknown }).providerId) &&
    isOpaque((value as { modelRevision?: unknown }).modelRevision) &&
    typeof (value as { perUtteranceDirection?: unknown }).perUtteranceDirection === "boolean" &&
    typeof (value as { ready?: unknown }).ready === "boolean" &&
    Number.isSafeInteger((value as { epoch?: unknown }).epoch) &&
    (value as { epoch: number }).epoch >= 0
  );
}

function finalVoiceInput(event: VoiceGatewayEvent): FinalVoiceInput | null {
  if (!isFinalTranscriptEvent(event)) return null;
  const format = event.actualFormat;
  if (
    !isOpaqueId(event.sessionId) ||
    !isSourceEventId(event.sourceEventId) ||
    !isOpaqueId(event.inputId) ||
    typeof event.text !== "string" ||
    event.text.length === 0 ||
    event.text.length > 4_000 ||
    typeof event.locale !== "string" ||
    event.locale.length === 0 ||
    event.locale.length > 32 ||
    !isOpaqueId(event.providerId) ||
    !isOpaqueId(event.modelRevision) ||
    !Number.isFinite(event.timestampMs) ||
    format.sampleRate !== 16_000 ||
    format.channels !== 1 ||
    format.encoding !== "pcm_s16le"
  )
    return null;
  return Object.freeze({ ...event, actualFormat: Object.freeze({ ...format }) });
}

function isOpaque(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(value);
}

function isTerminalPlaybackStatus(status: SpeechJobTerminalStatus): boolean {
  return (
    status === "completed" ||
    status === "cancelled" ||
    status === "failed_before_side_effect" ||
    status === "not_accepted" ||
    status === "unknown_after_admission" ||
    status === "quarantined"
  );
}

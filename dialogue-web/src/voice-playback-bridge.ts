import { TavernProtocolError } from "./reference-pipeline-api";
import {
  createVoicePlaybackTransport,
  type TavernVoicePlaybackObservationV1,
  type TavernVoicePlaybackObserveCommandV1,
  type TavernVoicePlaybackOpenCommandV1,
  type TavernVoicePlaybackOpenV1,
  type TavernVoicePlaybackTextFrameSliceV1,
  type VoicePlaybackTransport,
} from "./voice-playback-api";
import {
  decodePcm16LeToFloat32,
  decodeVoicePlaybackFrame,
  encodeVoicePlaybackFrame,
  isVoicePlaybackOpaqueId,
  isVoicePlaybackTerminalStatus,
  VOICE_PLAYBACK_OPERATIONS,
  VOICE_PLAYBACK_SAMPLE_RATE,
  VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME,
  VoicePlaybackFrameDecoder,
  type VoicePlaybackFrameRejection,
  type VoicePlaybackTerminalStatus,
} from "./voice-playback-protocol";
import * as workletAssetModule from "./voice-playback-worklet.ts?worker&url";
import {
  closeVoiceAudioContextSafe,
  registerOpenMicDisarm,
  registerVoiceAudioContext,
  type VoiceAudioContextLike as VoiceRuntimeAudioContextLike,
} from "./voice-runtime-registry";

export {
  VOICE_PLAYBACK_OPERATIONS,
  VOICE_PLAYBACK_SAMPLE_RATE,
  VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME,
  VoicePlaybackFrameDecoder,
  decodePcm16LeToFloat32,
  decodeVoicePlaybackFrame,
  encodeVoicePlaybackFrame,
  isVoicePlaybackOpaqueId,
  isVoicePlaybackTerminalStatus,
};
export type {
  TavernVoicePlaybackObservationV1,
  TavernVoicePlaybackObserveCommandV1,
  TavernVoicePlaybackOpenCommandV1,
  TavernVoicePlaybackOpenV1,
  TavernVoicePlaybackTextFrameSliceV1,
  VoicePlaybackFrameRejection,
  VoicePlaybackTerminalStatus,
  VoicePlaybackTransport,
};

const importedWorkletUrl = (workletAssetModule as Readonly<{ default?: unknown }>).default;
export const VOICE_PLAYBACK_WORKLET_URL =
  typeof importedWorkletUrl === "string" && importedWorkletUrl.length > 0 ? importedWorkletUrl : "";

export function resolveSameOriginWorkletUrl(candidate: string, baseHref: string): string {
  let base: URL;
  let resolved: URL;
  try {
    base = new URL(baseHref);
    resolved = new URL(candidate, base);
  } catch {
    throw new Error("voice_playback_worklet_url_invalid");
  }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    throw new Error("voice_playback_worklet_url_not_same_origin");
  }
  if (resolved.origin !== base.origin) throw new Error("voice_playback_worklet_url_not_same_origin");
  return resolved.href;
}

export type VoiceAudioWorkletPortLike = {
  postMessage(message: unknown, transfer?: readonly Transferable[]): void;
  onmessage: ((event: { data: unknown }) => void) | null;
};

export type VoiceAudioWorkletNodeLike = {
  readonly port: VoiceAudioWorkletPortLike;
  connect(destination: unknown): unknown;
  disconnect?(): void;
};

export const VOICE_PLAYBACK_HEADROOM_GAIN = 0.72;

export function clampOutputVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

export async function playVoiceTestSample(
  options: Readonly<{
    volume?: number;
    pitch?: number;
    durationMs?: number;
    audioContextFactory?: () => VoicePlaybackAudioContextLike & {
      createOscillator?: () => {
        type: string;
        frequency: { setValueAtTime(value: number, startTime: number): void };
        connect(destination: unknown): void;
        start(when?: number): void;
        stop(when?: number): void;
      };
      currentTime?: number;
    };
  }> = {},
): Promise<boolean> {
  const Ctor = (globalThis as unknown as { AudioContext?: new () => unknown }).AudioContext;
  const createContext =
    options.audioContextFactory ??
    (typeof Ctor === "function"
      ? () => new Ctor() as VoicePlaybackAudioContextLike & { createOscillator?: () => never; currentTime?: number }
      : undefined);
  if (createContext === undefined) return false;
  const context = createContext();
  const unregister = registerVoiceAudioContext("playback", context);
  const durationMs = Math.max(80, Math.min(600, Math.round(options.durationMs ?? 240)));
  const volume = clampOutputVolume(options.volume ?? 1) * VOICE_PLAYBACK_HEADROOM_GAIN;
  const pitch = Number.isFinite(options.pitch) ? Math.max(0.5, Math.min(2, options.pitch!)) : 1;
  try {
    if (context.state === "suspended" && typeof context.resume === "function") {
      await context.resume();
    }
    const osc = context.createOscillator?.();
    const gain = context.createGain?.();
    if (osc === undefined || gain === undefined) return false;
    const now = typeof context.currentTime === "number" ? context.currentTime : 0;
    osc.type = "sine";
    osc.frequency.setValueAtTime(440 * pitch, now);
    osc.frequency.setValueAtTime(554.37 * pitch, now + durationMs / 2000);
    gain.gain.value = volume * 0.25;
    osc.connect(gain);
    gain.connect(context.destination);
    osc.start(now);
    osc.stop(now + durationMs / 1000);
    await new Promise<void>((resolve) => setTimeout(resolve, durationMs + 30));
    return true;
  } finally {
    unregister();
    closeVoiceAudioContextSafe(context);
  }
}

export type VoiceGainNodeLike = {
  readonly gain: { value: number };
  connect(destination: unknown): unknown;
  disconnect?(): void;
};

export type VoicePlaybackAudioContextLike = VoiceRuntimeAudioContextLike &
  Readonly<{
    audioWorklet?: Readonly<{ addModule(url: string): Promise<void> }>;
    createGain?: () => VoiceGainNodeLike;
    destination: unknown;
    resume?: () => Promise<void>;
  }>;

export type VoicePlaybackClientOptions = Readonly<{
  transport?: VoicePlaybackTransport;
  fetchLike?: typeof fetch;
  csrfToken?: string | (() => string | Promise<string>);
  workletUrl?: string;
  baseHref?: string;
  location?: Readonly<{ origin?: string; href?: string }>;
  audioContextFactory?: (options: Readonly<{ sampleRate: number }>) => VoicePlaybackAudioContextLike;
  workletNodeFactory?: (context: VoicePlaybackAudioContextLike, processorName: string) => VoiceAudioWorkletNodeLike;
  onFramesRendered?: (framesRendered: number) => void;
  onObservation?: (observation: TavernVoicePlaybackObservationV1) => void;
  terminalWaitTimeoutMs?: number;
}>;

export type VoicePlaybackPlayInput = Readonly<{
  speechJobId: string;
  playbackEpoch: number;
  textFrameSlices?: readonly TavernVoicePlaybackTextFrameSliceV1[];
  csrfToken?: string;
}>;

type ActivePlaybackSession = {
  id: number;
  speechJobId: string;
  playbackEpoch: number;
  streamId: string;
  csrfToken: string;
  framesRendered: number;
  totalFramesPushed: number;
  abortController?: AbortController;
  terminalTimer?: ReturnType<typeof setTimeout>;
  finalized: boolean;
  finalPromise?: Promise<TavernVoicePlaybackObservationV1>;
  resolve?: (observation: TavernVoicePlaybackObservationV1) => void;
  reject?: (error: unknown) => void;
};

function defaultAudioContextFactory(options: Readonly<{ sampleRate: number }>): VoicePlaybackAudioContextLike {
  const scope = globalThis as unknown as {
    AudioContext?: new (contextOptions?: AudioContextOptions) => AudioContext;
    webkitAudioContext?: new (contextOptions?: AudioContextOptions) => AudioContext;
  };
  const Ctor = scope.AudioContext ?? scope.webkitAudioContext;
  if (typeof Ctor !== "function") throw new Error("voice_playback_audio_context_unavailable");
  try {
    return new Ctor({ sampleRate: options.sampleRate }) as unknown as VoicePlaybackAudioContextLike;
  } catch {
    return new Ctor() as unknown as VoicePlaybackAudioContextLike;
  }
}

function defaultWorkletNodeFactory(
  context: VoicePlaybackAudioContextLike,
  processorName: string,
): VoiceAudioWorkletNodeLike {
  const Ctor = (globalThis as unknown as { AudioWorkletNode?: typeof AudioWorkletNode }).AudioWorkletNode;
  if (typeof Ctor !== "function") throw new Error("voice_playback_audio_worklet_unavailable");
  return new Ctor(context as unknown as BaseAudioContext, processorName, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  }) as unknown as VoiceAudioWorkletNodeLike;
}

export class VoicePlaybackClient {
  readonly #transport: VoicePlaybackTransport;
  readonly #options: VoicePlaybackClientOptions;
  readonly #sessions = new Map<number, ActivePlaybackSession>();
  #currentSession: ActivePlaybackSession | undefined;
  #nextSessionId = 1;
  #context: VoicePlaybackAudioContextLike | undefined;
  #node: VoiceAudioWorkletNodeLike | undefined;
  #gainNode: VoiceGainNodeLike | undefined;
  #outputVolume = 1;
  #moduleLoaded = false;
  #unregisterContext: (() => void) | undefined;
  #unregisterDisarm: (() => void) | undefined;

  constructor(options: VoicePlaybackClientOptions = {}) {
    this.#options = options;
    this.#transport =
      options.transport ?? createVoicePlaybackTransport(options.fetchLike ?? globalThis.fetch.bind(globalThis));
  }

  get activeSessionCount(): number {
    return this.#sessions.size;
  }

  get framesRendered(): number {
    return this.#currentSession?.framesRendered ?? 0;
  }

  get outputVolume(): number {
    return this.#outputVolume;
  }

  setOutputVolume(volume: number): void {
    this.#outputVolume = clampOutputVolume(volume);
    if (this.#gainNode !== undefined) {
      this.#gainNode.gain.value = VOICE_PLAYBACK_HEADROOM_GAIN * this.#outputVolume;
    }
  }

  openPlayback(command: TavernVoicePlaybackOpenCommandV1, csrfToken: string): Promise<TavernVoicePlaybackOpenV1> {
    return this.#transport.openVoicePlayback(command, csrfToken);
  }

  streamPlayback(streamId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<Response> {
    return this.#transport.streamVoicePlayback(streamId, options);
  }

  observePlayback(
    command: TavernVoicePlaybackObserveCommandV1,
    csrfToken: string,
  ): Promise<TavernVoicePlaybackObservationV1> {
    return this.#transport.observeVoicePlayback(command, csrfToken);
  }

  async playSpeech(input: VoicePlaybackPlayInput): Promise<TavernVoicePlaybackObservationV1> {
    if (this.#sessions.size > 0) throw new Error("voice_playback_session_in_use");
    if (
      !(isVoicePlaybackOpaqueId(input.speechJobId) && Number.isSafeInteger(input.playbackEpoch)) ||
      input.playbackEpoch < 0
    ) {
      throw new TavernProtocolError();
    }
    const csrfToken = await this.#resolveCsrfToken(input.csrfToken);
    const openCommand: TavernVoicePlaybackOpenCommandV1 = Object.freeze({
      speechJobId: input.speechJobId,
      playbackEpoch: input.playbackEpoch,
      ...(input.textFrameSlices === undefined ? {} : { textFrameSlices: input.textFrameSlices }),
    });
    const opened = await this.#transport.openVoicePlayback(openCommand, csrfToken);
    if (opened.speechJobId !== input.speechJobId || opened.playbackEpoch !== input.playbackEpoch) {
      throw new TavernProtocolError();
    }
    let node: VoiceAudioWorkletNodeLike;
    try {
      node = await this.#ensureAudioGraph();
    } catch (error) {
      try {
        await this.#transport.observeVoicePlayback(
          {
            speechJobId: input.speechJobId,
            playbackEpoch: input.playbackEpoch,
            framesRendered: 0,
            terminalStatus: "failed_before_side_effect",
          },
          csrfToken,
        );
      } catch {
        // The graph failure is the caller's answer; the terminal observation is best-effort release.
      }
      throw error;
    }
    const session: ActivePlaybackSession = {
      id: this.#nextSessionId++,
      speechJobId: input.speechJobId,
      playbackEpoch: input.playbackEpoch,
      streamId: opened.streamId,
      csrfToken,
      framesRendered: 0,
      totalFramesPushed: 0,
      finalized: false,
    };
    this.#sessions.set(session.id, session);
    this.#currentSession = session;
    return await new Promise<TavernVoicePlaybackObservationV1>((resolve, reject) => {
      session.resolve = resolve;
      session.reject = reject;
      void this.#runSession(session, node);
    });
  }

  async play(input: VoicePlaybackPlayInput): Promise<TavernVoicePlaybackObservationV1> {
    return await this.playSpeech(input);
  }

  stopAll(): number {
    const sessions = [...this.#sessions.values()];
    for (const session of sessions) {
      session.abortController?.abort();
      try {
        this.#node?.port.postMessage({ type: "cancel" });
      } catch {
        // A closed context has already silenced its worklet.
      }
      this.#settle(session, "cancelled", session.framesRendered, { ignoreObserveFailure: true, settleCancelled: true });
    }
    this.#closeAudioGraph();
    return sessions.length;
  }

  async #resolveCsrfToken(inputToken?: string): Promise<string> {
    if (typeof inputToken === "string") return inputToken;
    const configured = this.#options.csrfToken;
    if (typeof configured === "string") return configured;
    if (typeof configured === "function") {
      const token = await configured();
      if (typeof token !== "string") throw new TavernProtocolError();
      return token;
    }
    throw new TavernProtocolError();
  }

  #baseHref(): string {
    const location = this.#options.location ?? (globalThis as unknown as { location?: { href?: string } }).location;
    if (typeof this.#options.baseHref === "string") return this.#options.baseHref;
    if (location !== undefined && typeof location.href === "string" && location.href.length > 0) return location.href;
    return "http://127.0.0.1/";
  }

  async #ensureAudioGraph(): Promise<VoiceAudioWorkletNodeLike> {
    let context = this.#context;
    if (context === undefined) {
      const factory = this.#options.audioContextFactory ?? defaultAudioContextFactory;
      context = factory({ sampleRate: VOICE_PLAYBACK_SAMPLE_RATE });
      this.#context = context;
      this.#unregisterContext = registerVoiceAudioContext("playback", context);
      if (this.#unregisterDisarm === undefined) {
        this.#unregisterDisarm = registerOpenMicDisarm(() => {
          this.#handleRuntimeRevocation();
        });
      }
    }
    if (!this.#moduleLoaded) {
      const candidate = this.#options.workletUrl ?? VOICE_PLAYBACK_WORKLET_URL;
      const sameOriginUrl = resolveSameOriginWorkletUrl(candidate, this.#baseHref());
      if (context.audioWorklet === undefined || typeof context.audioWorklet.addModule !== "function") {
        throw new Error("voice_playback_audio_worklet_unavailable");
      }
      await context.audioWorklet.addModule(sameOriginUrl);
      this.#moduleLoaded = true;
    }
    if (this.#node === undefined) {
      const factory = this.#options.workletNodeFactory ?? defaultWorkletNodeFactory;
      const node = factory(context, VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME);
      node.port.onmessage = (event) => {
        this.#onWorkletMessage(event.data);
      };
      if (typeof context.createGain === "function") {
        const gainNode = context.createGain();
        gainNode.gain.value = VOICE_PLAYBACK_HEADROOM_GAIN * this.#outputVolume;
        node.connect(gainNode);
        gainNode.connect(context.destination);
        this.#gainNode = gainNode;
      } else {
        node.connect(context.destination);
      }
      node.port.postMessage({ type: "reset" });
      this.#node = node;
    }
    if (context.state === "suspended" && typeof context.resume === "function") {
      await context.resume();
    }
    return this.#node;
  }

  async #runSession(session: ActivePlaybackSession, node: VoiceAudioWorkletNodeLike): Promise<void> {
    const controller = new AbortController();
    session.abortController = controller;
    try {
      const response = await this.#transport.streamVoicePlayback(session.streamId, { signal: controller.signal });
      const decoder = new VoicePlaybackFrameDecoder({
        playbackEpoch: session.playbackEpoch,
        speechJobId: session.speechJobId,
        nextFrameSequence: 0,
      });
      const consume = (chunk: Uint8Array): "continue" | "stop" => {
        const decoded = decoder.push(chunk);
        if (!decoded.ok) {
          this.#failSession(session, node, decoded.reason, controller);
          return "stop";
        }
        for (const frame of decoded.frames) {
          if (frame.frameType === "data") {
            const samples = decodePcm16LeToFloat32(frame.payload);
            session.totalFramesPushed += samples.length;
            node.port.postMessage({ type: "pcm", samples }, [samples.buffer]);
            continue;
          }
          if (frame.frameType === "cancel") {
            node.port.postMessage({ type: "cancel" });
            this.#settle(session, "cancelled", session.framesRendered, {
              ignoreObserveFailure: true,
              settleCancelled: true,
            });
            return "stop";
          }
          node.port.postMessage({ type: "end" });
          this.#armTerminalTimeout(session, node, "completed");
          return "stop";
        }
        return "continue";
      };
      const reader = response.body?.getReader();
      if (reader !== undefined) {
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if (chunk.value instanceof Uint8Array && consume(chunk.value) === "stop") {
              void reader.cancel().catch(() => {});
              return;
            }
          }
        } finally {
          reader.releaseLock?.();
        }
      } else {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length > 0 && consume(bytes) === "stop") return;
      }
      if (session.finalized) return;
      node.port.postMessage({ type: "end" });
      this.#armTerminalTimeout(session, node, "completed");
    } catch (error) {
      if (session.finalized) return;
      session.abortController?.abort();
      try {
        node.port.postMessage({ type: "cancel" });
      } catch {
        // The context may already be gone.
      }
      this.#settle(
        session,
        session.framesRendered === 0 && session.totalFramesPushed === 0 ? "failed_before_side_effect" : "cancelled",
        session.framesRendered,
        { rejectWith: error, ignoreObserveFailure: true },
      );
    }
  }

  #failSession(
    session: ActivePlaybackSession,
    node: VoiceAudioWorkletNodeLike,
    reason: VoicePlaybackFrameRejection,
    controller: AbortController,
  ): void {
    controller.abort();
    try {
      node.port.postMessage({ type: "cancel" });
    } catch {
      // The context may already be gone.
    }
    this.#settle(
      session,
      session.framesRendered === 0 && session.totalFramesPushed === 0 ? "failed_before_side_effect" : "cancelled",
      session.framesRendered,
      { rejectWith: new TavernProtocolError(), ignoreObserveFailure: true, detail: reason },
    );
  }

  #armTerminalTimeout(
    session: ActivePlaybackSession,
    node: VoiceAudioWorkletNodeLike,
    fallbackStatus: VoicePlaybackTerminalStatus,
  ): void {
    if (session.terminalTimer !== undefined) clearTimeout(session.terminalTimer);
    const remainingFrames = Math.max(0, session.totalFramesPushed - session.framesRendered);
    const defaultTimeout = Math.max(500, Math.ceil(remainingFrames / 16) + 500);
    const timeout =
      this.#options.terminalWaitTimeoutMs !== undefined ? this.#options.terminalWaitTimeoutMs : defaultTimeout;
    session.terminalTimer = setTimeout(() => {
      session.terminalTimer = undefined;
      if (session.finalized) return;
      try {
        node.port.postMessage({ type: "query", requestId: session.id });
      } catch {
        // The graph is already closed.
      }
      this.#settle(session, fallbackStatus, session.framesRendered, { ignoreObserveFailure: true });
    }, timeout);
  }

  #onWorkletMessage(data: unknown): void {
    if (typeof data !== "object" || data === null) return;
    const message = data as Record<string, unknown>;
    const session = this.#currentSession;
    if (session === undefined) return;
    if (message.type === "progress") {
      if (typeof message.framesRendered === "number" && Number.isSafeInteger(message.framesRendered)) {
        session.framesRendered = message.framesRendered;
        this.#options.onFramesRendered?.(session.framesRendered);
      }
      return;
    }
    if (message.type === "terminal") {
      const status = isVoicePlaybackTerminalStatus(message.terminalStatus) ? message.terminalStatus : "completed";
      const frames =
        typeof message.framesRendered === "number" && Number.isSafeInteger(message.framesRendered)
          ? message.framesRendered
          : session.framesRendered;
      session.framesRendered = frames;
      this.#settle(session, status, frames, { ignoreObserveFailure: false });
      return;
    }
    if (message.type === "error") {
      const reason = typeof message.reason === "string" ? message.reason : "unknown";
      this.#settle(
        session,
        session.framesRendered === 0 ? "failed_before_side_effect" : "cancelled",
        session.framesRendered,
        {
          rejectWith: new Error(`voice_playback_worklet_error:${reason}`),
          ignoreObserveFailure: true,
        },
      );
    }
  }

  #settle(
    session: ActivePlaybackSession,
    terminalStatus: VoicePlaybackTerminalStatus,
    framesRendered: number,
    options: Readonly<{
      ignoreObserveFailure?: boolean;
      rejectWith?: unknown;
      settleCancelled?: boolean;
      detail?: string;
    }>,
  ): void {
    if (session.finalized) return;
    if (session.terminalTimer !== undefined) {
      clearTimeout(session.terminalTimer);
      session.terminalTimer = undefined;
    }
    this.#sessions.delete(session.id);
    if (this.#currentSession === session) this.#currentSession = undefined;
    const finalPromise = this.#finalize(session, terminalStatus, framesRendered, options.ignoreObserveFailure === true);
    if (options.rejectWith !== undefined) {
      void finalPromise.then(
        () => session.reject?.(options.rejectWith),
        () => session.reject?.(options.rejectWith),
      );
      return;
    }
    if (options.settleCancelled === true) {
      const localObservation = Object.freeze({
        speechJobId: session.speechJobId,
        audioEndMs: Math.floor(framesRendered / 16),
        terminalStatus,
      });
      void finalPromise.then(
        (observation) => session.resolve?.(observation),
        () => session.resolve?.(localObservation),
      );
      return;
    }
    void finalPromise.then(
      (observation) => session.resolve?.(observation),
      (error) => session.reject?.(error),
    );
  }

  #finalize(
    session: ActivePlaybackSession,
    terminalStatus: VoicePlaybackTerminalStatus,
    framesRendered: number,
    ignoreObserveFailure: boolean,
  ): Promise<TavernVoicePlaybackObservationV1> {
    if (session.finalPromise !== undefined) return session.finalPromise;
    session.finalized = true;
    const command: TavernVoicePlaybackObserveCommandV1 = Object.freeze({
      speechJobId: session.speechJobId,
      playbackEpoch: session.playbackEpoch,
      framesRendered,
      terminalStatus,
    });
    const localObservation: TavernVoicePlaybackObservationV1 = Object.freeze({
      speechJobId: session.speechJobId,
      audioEndMs: Math.floor(framesRendered / 16),
      terminalStatus,
    });
    let observePromise: Promise<TavernVoicePlaybackObservationV1>;
    try {
      observePromise = this.#transport.observeVoicePlayback(command, session.csrfToken);
    } catch (error) {
      observePromise = Promise.reject(error);
    }
    const finalPromise = observePromise
      .then((observation) => {
        this.#options.onObservation?.(observation);
        return observation;
      })
      .catch((error: unknown) => {
        if (ignoreObserveFailure) {
          this.#options.onObservation?.(localObservation);
          return localObservation;
        }
        throw error;
      });
    session.finalPromise = finalPromise;
    return finalPromise;
  }

  #closeAudioGraph(): void {
    if (this.#node !== undefined) {
      try {
        this.#node.port.postMessage({ type: "cancel" });
      } catch {
        // Closing the context is the stop of last resort.
      }
      this.#node = undefined;
    }
    if (this.#gainNode !== undefined) {
      try {
        this.#gainNode.disconnect?.();
      } catch {
        // An already-disconnected gain node is silent.
      }
      this.#gainNode = undefined;
    }
    const context = this.#context;
    this.#context = undefined;
    this.#moduleLoaded = false;
    this.#unregisterDisarm?.();
    this.#unregisterDisarm = undefined;
    this.#unregisterContext?.();
    this.#unregisterContext = undefined;
    closeVoiceAudioContextSafe(context);
  }

  #handleRuntimeRevocation(): void {
    const sessions = [...this.#sessions.values()];
    for (const session of sessions) {
      session.abortController?.abort();
      this.#settle(session, "cancelled", session.framesRendered, {
        ignoreObserveFailure: true,
        settleCancelled: true,
      });
    }
    this.#node = undefined;
    this.#gainNode = undefined;
    this.#context = undefined;
    this.#moduleLoaded = false;
    this.#unregisterContext?.();
    this.#unregisterContext = undefined;
    this.#unregisterDisarm = undefined;
  }
}

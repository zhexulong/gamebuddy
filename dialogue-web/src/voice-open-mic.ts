import {
  closeVoiceAudioContextSafe,
  registerOpenMicDisarm,
  registerVoiceAudioContext,
  registerVoiceMediaStream,
  unregisterVoiceMediaStreamTrack,
  voiceRuntimeRevocationEpoch,
  type VoiceAudioContextLike,
  type VoiceMediaStreamLike,
  type VoiceMediaStreamTrackLike,
} from "./voice-runtime-registry";

export type OpenMicMode = "ptt" | "open";

export type OpenMicRefusalCode = "mic_consent_required" | "open_mic_ptt_mode";

export class OpenMicRefusalError extends Error {
  readonly code: OpenMicRefusalCode;

  constructor(code: OpenMicRefusalCode) {
    super(code);
    this.name = "OpenMicRefusalError";
    this.code = code;
  }
}

export type SpeechVadFrameResult = Readonly<{
  speech: boolean;
  onset: boolean;
  end: boolean;
  score: number;
}>;

export type SpeechVadOptions = Readonly<{
  rmsThreshold?: number;
  scoreThreshold?: number;
  onsetFrames?: number;
  hangoverFrames?: number;
}>;

const DEFAULT_RMS_THRESHOLD = 0.02;
const DEFAULT_SCORE_THRESHOLD = 0.5;
const DEFAULT_ONSET_FRAMES = 2;
const DEFAULT_HANGOVER_FRAMES = 8;

function rootMeanSquare(frame: Float32Array): number {
  if (frame.length === 0) return 0;
  let sumSquares = 0;
  for (let index = 0; index < frame.length; index += 1) {
    const sample = frame[index]!;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / frame.length);
}

export class SpeechOnsetHangoverDetector {
  #rmsThreshold: number;
  #scoreThreshold: number;
  #onsetFrames: number;
  #hangoverFrames: number;
  #onsetCount = 0;
  #silenceCount = 0;
  #speaking = false;
  #last: SpeechVadFrameResult = Object.freeze({ speech: false, onset: false, end: false, score: 0 });

  constructor(options: SpeechVadOptions = {}) {
    this.#rmsThreshold = options.rmsThreshold ?? DEFAULT_RMS_THRESHOLD;
    this.#scoreThreshold = options.scoreThreshold ?? DEFAULT_SCORE_THRESHOLD;
    this.#onsetFrames = Math.max(1, options.onsetFrames ?? DEFAULT_ONSET_FRAMES);
    this.#hangoverFrames = Math.max(1, options.hangoverFrames ?? DEFAULT_HANGOVER_FRAMES);
  }

  updateOptions(options: SpeechVadOptions): void {
    if (options.rmsThreshold !== undefined && Number.isFinite(options.rmsThreshold)) {
      this.#rmsThreshold = Math.max(0.001, Math.min(1, options.rmsThreshold));
    }
    if (options.scoreThreshold !== undefined && Number.isFinite(options.scoreThreshold)) {
      this.#scoreThreshold = Math.max(0.05, Math.min(0.95, options.scoreThreshold));
    }
    if (options.onsetFrames !== undefined && Number.isFinite(options.onsetFrames)) {
      this.#onsetFrames = Math.max(1, Math.round(options.onsetFrames));
    }
    if (options.hangoverFrames !== undefined && Number.isFinite(options.hangoverFrames)) {
      this.#hangoverFrames = Math.max(1, Math.round(options.hangoverFrames));
    }
  }

  get last(): SpeechVadFrameResult {
    return this.#last;
  }

  get speaking(): boolean {
    return this.#speaking;
  }

  reset(): void {
    this.#onsetCount = 0;
    this.#silenceCount = 0;
    this.#speaking = false;
    this.#last = Object.freeze({ speech: false, onset: false, end: false, score: 0 });
  }

  pushFrame(frame: Float32Array): SpeechVadFrameResult {
    const rms = rootMeanSquare(frame);
    return this.#advance(rms >= this.#rmsThreshold, rms);
  }

  pushScore(score: number): SpeechVadFrameResult {
    const safeScore = Number.isFinite(score) ? score : 0;
    return this.#advance(safeScore >= this.#scoreThreshold, safeScore);
  }

  #advance(active: boolean, score: number): SpeechVadFrameResult {
    let onset = false;
    let end = false;
    if (active) {
      this.#silenceCount = 0;
      this.#onsetCount += 1;
      if (!this.#speaking && this.#onsetCount >= this.#onsetFrames) {
        this.#speaking = true;
        onset = true;
      }
    } else {
      this.#onsetCount = 0;
      if (this.#speaking) {
        this.#silenceCount += 1;
        if (this.#silenceCount >= this.#hangoverFrames) {
          this.#speaking = false;
          this.#silenceCount = 0;
          end = true;
        }
      }
    }
    this.#last = Object.freeze({ speech: this.#speaking, onset, end, score });
    return this.#last;
  }
}

export type OpenMicFrameScorer = (
  frame: Float32Array,
  sampleRate: number,
) => number | boolean | Promise<number | boolean>;

export type OpenMicPlaybackStop = Readonly<{
  stopAll(): unknown;
}>;

export type OpenMicMediaStreamTrackLike = VoiceMediaStreamTrackLike;
export type OpenMicMediaStreamLike = VoiceMediaStreamLike;

export type OpenMicAnalyserLike = {
  fftSize?: number;
  getFloatTimeDomainData?: (array: Float32Array) => void;
};

export type OpenMicCaptureSourceLike = Readonly<{
  connect?(destination: unknown): unknown;
  disconnect?(): void;
}>;

export type OpenMicCaptureAudioContextLike = VoiceAudioContextLike &
  Readonly<{
    createMediaStreamSource?: (stream: OpenMicMediaStreamLike) => OpenMicCaptureSourceLike;
    createAnalyser?: () => OpenMicAnalyserLike;
  }>;

export type OpenMicControllerOptions = Readonly<{
  micConsent?: string;
  mode?: OpenMicMode;
  inputDeviceId?: string | null | (() => string | null);
  sampleRate?: number;
  vad?: SpeechVadOptions;
  frameScorer?: OpenMicFrameScorer;
  sileroFrameScorer?: OpenMicFrameScorer;
  speechScorer?: OpenMicFrameScorer;
  playback?: OpenMicPlaybackStop;
  isPlaybackActive?: () => boolean;
  bargeIn?: () => void;
  onBargeIn?: () => void;
  onSpeechStart?: (result: SpeechVadFrameResult) => void;
  onSpeechEnd?: (result: SpeechVadFrameResult) => void;
  onError?: (error: unknown) => void;
  onStateChange?: (state: Readonly<{ enabled: boolean; capturing: boolean; mode: OpenMicMode }>) => void;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<OpenMicMediaStreamLike>;
  audioContextFactory?: () => OpenMicCaptureAudioContextLike;
  frameSource?: (frame: Float32Array) => void;
  schedule?: (callback: () => void, ms: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
  vadIntervalMs?: number;
  frameSize?: number;
}>;

export type OpenMicState = Readonly<{
  enabled: boolean;
  capturing: boolean;
  mode: OpenMicMode;
  micConsent: string;
  speaking: boolean;
}>;

export class OpenMicController {
  readonly #options: OpenMicControllerOptions;
  readonly #detector: SpeechOnsetHangoverDetector;
  readonly #sampleRate: number;
  #micConsent: string;
  #mode: OpenMicMode;
  #enabled = false;
  #generation = 0;
  #enablePromise: Promise<void> | undefined;
  #tracks: OpenMicMediaStreamTrackLike[] = [];
  #unregisterStream: (() => void) | undefined;
  #context: OpenMicCaptureAudioContextLike | undefined;
  #unregisterContext: (() => void) | undefined;
  #unregisterDisarm: (() => void) | undefined;
  #sourceNode: OpenMicCaptureSourceLike | undefined;
  #analyser: OpenMicAnalyserLike | undefined;
  #loopHandle: unknown;
  #loopActive = false;

  constructor(options: OpenMicControllerOptions = {}) {
    this.#options = options;
    this.#detector = new SpeechOnsetHangoverDetector(options.vad);
    this.#sampleRate = options.sampleRate ?? 16_000;
    this.#micConsent = options.micConsent ?? "undecided";
    this.#mode = options.mode ?? "open";
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get capturing(): boolean {
    return this.#tracks.length > 0 && this.#tracks.some((track) => track.readyState !== "ended");
  }

  get mode(): OpenMicMode {
    return this.#mode;
  }

  get micConsent(): string {
    return this.#micConsent;
  }

  get state(): OpenMicState {
    return Object.freeze({
      enabled: this.#enabled,
      capturing: this.capturing,
      mode: this.#mode,
      micConsent: this.#micConsent,
      speaking: this.#detector.speaking,
    });
  }

  setMicConsent(consent: string | undefined): void {
    this.#micConsent = consent ?? "undecided";
    if (this.#micConsent !== "accepted") this.disable();
  }

  setMode(mode: OpenMicMode): void {
    this.#mode = mode;
    if (mode !== "open") this.disable();
  }

  updateVadOptions(options: SpeechVadOptions): void {
    this.#detector.updateOptions(options);
  }

  async enable(): Promise<void> {
    if (this.#mode !== "open") throw new OpenMicRefusalError("open_mic_ptt_mode");
    if (this.#micConsent !== "accepted") throw new OpenMicRefusalError("mic_consent_required");
    if (this.#enabled) return;
    if (this.#enablePromise !== undefined) return await this.#enablePromise;
    const generation = this.#generation;
    this.#enablePromise = this.#acquire(generation);
    try {
      await this.#enablePromise;
    } finally {
      this.#enablePromise = undefined;
    }
  }

  async start(): Promise<void> {
    return await this.enable();
  }

  disable(): void {
    this.#generation += 1;
    const tracks = this.#tracks;
    this.#tracks = [];
    this.#enabled = false;
    this.#cancelFrameLoop();
    this.#unregisterDisarm?.();
    this.#unregisterDisarm = undefined;
    this.#unregisterStream?.();
    this.#unregisterStream = undefined;
    const context = this.#context;
    this.#context = undefined;
    this.#unregisterContext?.();
    this.#unregisterContext = undefined;
    if (this.#sourceNode?.disconnect !== undefined) {
      try {
        this.#sourceNode.disconnect();
      } catch {
        // A disconnected source node is already inert.
      }
    }
    this.#sourceNode = undefined;
    this.#analyser = undefined;
    this.#detector.reset();
    for (const track of tracks) {
      unregisterVoiceMediaStreamTrack(track);
      if (track.readyState === "ended") continue;
      try {
        track.stop();
      } catch {
        // A track that refuses stop is still no longer tracked by this controller.
      }
    }
    closeVoiceAudioContextSafe(context);
    this.#notifyState();
  }

  setEnabled(enabled: boolean): Promise<void> | void {
    if (enabled) return this.enable();
    this.disable();
  }

  processAudioFrame(frame: Float32Array): SpeechVadFrameResult {
    const scorer = this.#frameScorer();
    if (scorer !== undefined) {
      const outcome = scorer(frame, this.#sampleRate);
      if (typeof outcome === "number" || typeof outcome === "boolean") {
        return this.#applyScore(Number(outcome));
      }
      void Promise.resolve(outcome).then(
        (resolved) => {
          this.#applyScore(Number(resolved));
        },
        (error) => this.#options.onError?.(error),
      );
      return this.#detector.last;
    }
    return this.#applyFrame(frame);
  }

  async processAudioFrameAsync(frame: Float32Array): Promise<SpeechVadFrameResult> {
    const scorer = this.#frameScorer();
    if (scorer === undefined) return this.#applyFrame(frame);
    const outcome = await scorer(frame, this.#sampleRate);
    return this.#applyScore(Number(outcome));
  }

  applyFrameScore(score: number): SpeechVadFrameResult {
    return this.#applyScore(score);
  }

  #frameScorer(): OpenMicFrameScorer | undefined {
    return this.#options.frameScorer ?? this.#options.sileroFrameScorer ?? this.#options.speechScorer;
  }

  #applyFrame(frame: Float32Array): SpeechVadFrameResult {
    return this.#handleVadResult(this.#detector.pushFrame(frame));
  }

  #applyScore(score: number): SpeechVadFrameResult {
    return this.#handleVadResult(this.#detector.pushScore(score));
  }

  #handleVadResult(result: SpeechVadFrameResult): SpeechVadFrameResult {
    if (result.onset) {
      const active = this.#options.isPlaybackActive?.() ?? true;
      if (this.#options.playback !== undefined && active) {
        try {
          this.#options.playback.stopAll();
        } catch (error) {
          this.#options.onError?.(error);
        }
      }
      if (active) {
        try {
          this.#options.bargeIn?.();
          this.#options.onBargeIn?.();
        } catch (error) {
          this.#options.onError?.(error);
        }
      }
      this.#options.onSpeechStart?.(result);
    }
    if (result.end) this.#options.onSpeechEnd?.(result);
    return result;
  }

  async #acquire(generation: number): Promise<void> {
    const epoch = voiceRuntimeRevocationEpoch();
    const constraints = this.#constraints();
    const getUserMedia = this.#options.getUserMedia ?? this.#navigatorGetUserMedia();
    const stream = await getUserMedia(constraints);
    const disarmed =
      this.#generation !== generation ||
      voiceRuntimeRevocationEpoch() !== epoch ||
      this.#micConsent !== "accepted" ||
      this.#mode !== "open";
    if (disarmed) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // The late-denied stream still loses every track.
        }
      }
      if (
        this.#generation !== generation ||
        voiceRuntimeRevocationEpoch() !== epoch ||
        this.#micConsent !== "accepted"
      ) {
        throw new OpenMicRefusalError("mic_consent_required");
      }
      throw new OpenMicRefusalError("open_mic_ptt_mode");
    }
    const tracks = [...stream.getTracks()];
    if (tracks.length === 0) throw new Error("open_mic_stream_empty");
    this.#tracks = tracks;
    this.#unregisterStream = registerVoiceMediaStream(stream);
    const context =
      this.#options.audioContextFactory !== undefined
        ? this.#options.audioContextFactory()
        : this.#defaultAudioContextFactory();
    this.#context = context;
    this.#unregisterContext = registerVoiceAudioContext("capture", context);
    this.#unregisterDisarm = registerOpenMicDisarm(() => {
      this.#disarmFromRegistry();
    });
    const source = context.createMediaStreamSource?.(stream);
    if (source !== undefined) {
      this.#sourceNode = source;
      const analyser = context.createAnalyser?.();
      if (analyser !== undefined) {
        this.#analyser = analyser;
        analyser.fftSize = this.#frameSize();
        if (source.connect !== undefined) source.connect(analyser);
      }
    }
    this.#enabled = true;
    this.#detector.reset();
    this.#startFrameLoop();
    this.#notifyState();
  }

  #constraints(): MediaStreamConstraints {
    const rawDevice =
      typeof this.#options.inputDeviceId === "function" ? this.#options.inputDeviceId() : this.#options.inputDeviceId;
    const deviceId = typeof rawDevice === "string" && rawDevice.length > 0 ? rawDevice : null;
    return Object.freeze({
      audio: deviceId === null ? true : { deviceId: { exact: deviceId } },
      video: false,
    }) as MediaStreamConstraints;
  }

  #navigatorGetUserMedia(): (constraints: MediaStreamConstraints) => Promise<OpenMicMediaStreamLike> {
    const navigatorValue = (
      globalThis as unknown as {
        navigator?: { mediaDevices?: { getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream> } };
      }
    ).navigator;
    const mediaDevices = navigatorValue?.mediaDevices;
    if (mediaDevices === undefined || typeof mediaDevices.getUserMedia !== "function") {
      return () => Promise.reject(new Error("open_mic_capture_unavailable"));
    }
    return async (constraints) => (await mediaDevices.getUserMedia!(constraints)) as unknown as OpenMicMediaStreamLike;
  }

  #defaultAudioContextFactory(): OpenMicCaptureAudioContextLike {
    const Ctor = (globalThis as unknown as { AudioContext?: new () => AudioContext }).AudioContext;
    if (typeof Ctor !== "function") throw new Error("open_mic_capture_audio_context_unavailable");
    return new Ctor() as unknown as OpenMicCaptureAudioContextLike;
  }

  #frameSize(): number {
    const size = this.#options.frameSize ?? 1024;
    return Number.isSafeInteger(size) && size > 0 ? size : 1024;
  }

  #startFrameLoop(): void {
    if (this.#loopActive) return;
    const frameSize = this.#frameSize();
    const frame = new Float32Array(frameSize);
    const schedule = this.#options.schedule ?? ((callback: () => void, ms: number) => setInterval(callback, ms));
    const cancelSchedule =
      this.#options.cancelSchedule ?? ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>));
    const pulse = (): void => {
      if (!this.#enabled) return;
      if (this.#options.frameSource !== undefined) {
        this.#options.frameSource(frame);
      } else {
        const analyser = this.#analyser;
        if (analyser?.getFloatTimeDomainData !== undefined) {
          analyser.getFloatTimeDomainData(frame);
        } else {
          return;
        }
      }
      void this.processAudioFrameAsync(frame).catch((error) => this.#options.onError?.(error));
    };
    this.#loopHandle = schedule(pulse, this.#options.vadIntervalMs ?? 20);
    this.#loopActive = true;
    this.#cancelLoop = cancelSchedule;
  }

  #cancelLoop: ((handle: unknown) => void) | undefined;

  #cancelFrameLoop(): void {
    if (!this.#loopActive) return;
    this.#loopActive = false;
    try {
      this.#cancelLoop?.(this.#loopHandle);
    } catch {
      // A cancelled scheduler handle is already inert.
    }
    this.#loopHandle = undefined;
  }

  #disarmFromRegistry(): void {
    this.#generation += 1;
    this.#enabled = false;
    this.#cancelFrameLoop();
    this.#tracks = [];
    this.#unregisterStream = undefined;
    this.#context = undefined;
    this.#unregisterContext = undefined;
    this.#unregisterDisarm = undefined;
    this.#sourceNode = undefined;
    this.#analyser = undefined;
    this.#detector.reset();
    this.#notifyState();
  }

  #notifyState(): void {
    this.#options.onStateChange?.(
      Object.freeze({ enabled: this.#enabled, capturing: this.capturing, mode: this.#mode }),
    );
  }
}

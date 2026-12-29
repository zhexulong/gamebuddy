import {
  closeVoiceAudioContextSafe,
  registerOpenMicDisarm,
  registerVoiceAudioContext,
  registerVoiceMediaStream,
  unregisterVoiceMediaStreamTrack,
  type VoiceAudioContextLike,
  type VoiceMediaStreamLike,
  type VoiceMediaStreamTrackLike,
} from "./voice-runtime-registry";
import { SpeechOnsetHangoverDetector } from "./voice-open-mic";

export type MicCalibrationSnapshot = Readonly<{
  active: boolean;
  levelPercent: number;
  dbfs: number;
  speaking: boolean;
  hasSample: boolean;
}>;

export type MicCalibrationOptions = Readonly<{
  inputDeviceId?: string | null;
  isLoopbackDevice?: boolean;
  vadSensitivity?: number;
  onUpdate?: (snapshot: MicCalibrationSnapshot) => void;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<VoiceMediaStreamLike>;
  audioContextFactory?: () => MicCalibrationAudioContextLike;
  sampleRate?: number;
  maxSampleSeconds?: number;
}>;

export type MicCalibrationAudioContextLike = VoiceAudioContextLike &
  Readonly<{
    destination?: unknown;
    sampleRate?: number;
    resume?: () => Promise<void>;
    createMediaStreamSource?: (stream: VoiceMediaStreamLike) => {
      connect(destination: unknown): unknown;
      disconnect?(): void;
    };
    createAnalyser?: () => {
      fftSize: number;
      getFloatTimeDomainData(buffer: Float32Array): void;
      disconnect?(): void;
    };
    createBuffer?: (channels: number, length: number, sampleRate: number) => AudioBuffer;
    createBufferSource?: () => {
      buffer: AudioBuffer | null;
      connect(destination: unknown): unknown;
      start(): void;
      stop?(): void;
      onended: (() => void) | null;
    };
  }>;

const CALIBRATION_INTERVAL_MS = 50;
const MIN_DBFS = -60;

function rmsThresholdFromSensitivity(sensitivity: number): number {
  const clamped = Number.isFinite(sensitivity) ? Math.max(0.05, Math.min(0.95, sensitivity)) : 0.5;
  return 0.005 + (1 - clamped) * 0.095;
}

export class VoiceMicCalibrationSession {
  readonly #options: MicCalibrationOptions;
  readonly #detector: SpeechOnsetHangoverDetector;
  #active = false;
  #tracks: VoiceMediaStreamTrackLike[] = [];
  #context: MicCalibrationAudioContextLike | undefined;
  #unregisterStream: (() => void) | undefined;
  #unregisterContext: (() => void) | undefined;
  #unregisterDisarm: (() => void) | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #chunks: Float32Array[] = [];
  #recordedSamples = 0;
  #sampleRate: number;
  #maxSamples: number;
  #snapshot: MicCalibrationSnapshot = Object.freeze({
    active: false,
    levelPercent: 0,
    dbfs: MIN_DBFS,
    speaking: false,
    hasSample: false,
  });

  constructor(options: MicCalibrationOptions = {}) {
    this.#options = options;
    this.#sampleRate = options.sampleRate ?? 16_000;
    const seconds = Math.max(1, Math.min(5, options.maxSampleSeconds ?? 3));
    this.#maxSamples = this.#sampleRate * seconds;
    this.#detector = new SpeechOnsetHangoverDetector({
      rmsThreshold: rmsThresholdFromSensitivity(options.vadSensitivity ?? 0.5),
      onsetFrames: 1,
      hangoverFrames: 6,
    });
  }

  get snapshot(): MicCalibrationSnapshot {
    return this.#snapshot;
  }

  async start(micConsent: string | undefined): Promise<void> {
    if (micConsent !== "accepted") throw new Error("mic_consent_required");
    if (this.#options.isLoopbackDevice === true) throw new Error("mic_loopback_unsupported");
    if (this.#active) return;

    const getUserMedia =
      this.#options.getUserMedia ??
      (typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function"
        ? (constraints: MediaStreamConstraints) =>
            navigator.mediaDevices.getUserMedia(constraints) as Promise<VoiceMediaStreamLike>
        : undefined);
    if (getUserMedia === undefined) throw new Error("mic_capture_unavailable");

    const deviceId = this.#options.inputDeviceId;
    const audioConstraint: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
      ...(typeof deviceId === "string" && deviceId.length > 0 && !deviceId.startsWith("wavein:")
        ? { deviceId: { exact: deviceId.startsWith("wasapi:") ? deviceId.slice(7) : deviceId } }
        : {}),
    };
    const stream = await getUserMedia({ audio: audioConstraint });
    this.#tracks = [...stream.getTracks()];
    this.#unregisterStream = registerVoiceMediaStream(stream);
    this.#unregisterDisarm = registerOpenMicDisarm(() => this.stop());
    this.#chunks = [];
    this.#recordedSamples = 0;

    const AudioCtx = (globalThis as unknown as { AudioContext?: new () => MicCalibrationAudioContextLike })
      .AudioContext;
    const factory =
      this.#options.audioContextFactory ?? (typeof AudioCtx === "function" ? () => new AudioCtx() : undefined);
    if (factory === undefined) {
      this.stop();
      throw new Error("mic_audio_context_unavailable");
    }

    const context = factory();
    this.#context = context;
    this.#unregisterContext = registerVoiceAudioContext("capture", context);
    if (typeof context.sampleRate === "number" && context.sampleRate > 0) {
      this.#sampleRate = context.sampleRate;
      const seconds = Math.max(1, Math.min(5, this.#options.maxSampleSeconds ?? 3));
      this.#maxSamples = this.#sampleRate * seconds;
    }
    if (context.state === "suspended" && typeof context.resume === "function") {
      await context.resume();
    }

    const source = context.createMediaStreamSource?.(stream);
    const analyser = context.createAnalyser?.();
    if (source === undefined || analyser === undefined) {
      this.stop();
      throw new Error("mic_analyser_unavailable");
    }
    analyser.fftSize = 1024;
    source.connect(analyser);

    const frame = new Float32Array(analyser.fftSize);
    this.#active = true;
    this.#detector.reset();
    this.#emit({ active: true, levelPercent: 0, dbfs: MIN_DBFS, speaking: false, hasSample: false });

    this.#timer = setInterval(() => {
      if (!this.#active) return;
      analyser.getFloatTimeDomainData(frame);
      const vad = this.#detector.pushFrame(frame);
      const rms = vad.score;
      const dbfs = rms > 0 ? Math.max(MIN_DBFS, Math.min(0, 20 * Math.log10(rms))) : MIN_DBFS;
      const levelPercent = Math.round(((dbfs - MIN_DBFS) / -MIN_DBFS) * 100);
      if (this.#recordedSamples < this.#maxSamples) {
        const copy = new Float32Array(frame);
        this.#chunks.push(copy);
        this.#recordedSamples += copy.length;
      }
      this.#emit({
        active: true,
        levelPercent,
        dbfs: Math.round(dbfs),
        speaking: vad.speech,
        hasSample: this.#recordedSamples > 0,
      });
    }, CALIBRATION_INTERVAL_MS);
  }

  stop(): void {
    this.#active = false;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    this.#unregisterDisarm?.();
    this.#unregisterDisarm = undefined;
    this.#unregisterStream?.();
    this.#unregisterStream = undefined;
    this.#unregisterContext?.();
    this.#unregisterContext = undefined;
    for (const track of this.#tracks.splice(0)) {
      unregisterVoiceMediaStreamTrack(track);
      if (track.readyState === "ended") continue;
      try {
        track.stop();
      } catch {
        // Track stop failure still clears reference.
      }
    }
    const context = this.#context;
    this.#context = undefined;
    closeVoiceAudioContextSafe(context);
    this.#detector.reset();
    this.#emit({
      active: false,
      levelPercent: 0,
      dbfs: MIN_DBFS,
      speaking: false,
      hasSample: this.#recordedSamples > 0,
    });
  }

  async playLoopbackSample(): Promise<boolean> {
    if (this.#chunks.length === 0 || this.#recordedSamples === 0) return false;
    const AudioCtx = (globalThis as unknown as { AudioContext?: new () => MicCalibrationAudioContextLike })
      .AudioContext;
    const factory =
      this.#options.audioContextFactory ?? (typeof AudioCtx === "function" ? () => new AudioCtx() : undefined);
    if (factory === undefined) return false;
    const context = factory();
    const unregister = registerVoiceAudioContext("playback", context);
    try {
      if (context.state === "suspended" && typeof context.resume === "function") {
        await context.resume();
      }
      const total = Math.min(this.#recordedSamples, this.#maxSamples);
      const buffer = context.createBuffer?.(1, total, this.#sampleRate);
      const source = context.createBufferSource?.();
      if (buffer === undefined || source === undefined || context.destination === undefined) return false;
      const channel = buffer.getChannelData(0);
      let offset = 0;
      for (const chunk of this.#chunks) {
        if (offset >= total) break;
        const copyCount = Math.min(chunk.length, total - offset);
        channel.set(chunk.subarray(0, copyCount), offset);
        offset += copyCount;
      }
      source.buffer = buffer;
      source.connect(context.destination);
      await new Promise<void>((resolve) => {
        source.onended = () => resolve();
        source.start();
      });
      return true;
    } finally {
      unregister();
      closeVoiceAudioContextSafe(context);
    }
  }

  #emit(next: MicCalibrationSnapshot): void {
    this.#snapshot = Object.freeze(next);
    this.#options.onUpdate?.(this.#snapshot);
  }
}

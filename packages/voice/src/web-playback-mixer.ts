/**
 * Host WebView2 same-origin playback mixer.
 *
 * The browser's AudioWorklet consumes the Host's `voice.playback.stream`
 * WebView2 bridge, so a desktop build can route the Voice Gateway's 16 kHz mono
 * PCM16LE stream through the same engine that owns microphone AEC instead of
 * the WinMM waveOut device (which is never echo-cancelled and may only remain
 * the PTT capture/fallback path). This adapter implements the Voice Gateway's
 * `Mixer` contract without owning any transport: the Host or a live harness
 * supplies the configurable sink that carries frames to the WebView2 playback
 * stream.
 *
 * Frames are forwarded byte-for-byte. Epoch changes and cancellation release
 * the previous sink cleanly; completion ends it cleanly. Any invalid frame or
 * sink refusal fails the mixer closed instead of silently dropping audio.
 */
import type { Mixer } from "./gateway.js";

export const WEB_PLAYBACK_SAMPLE_RATE = 16_000;
export const WEB_PLAYBACK_CHANNELS = 1;
export const WEB_PLAYBACK_ENCODING = "pcm_s16le" as const;
export const WEB_PLAYBACK_FORMAT = Object.freeze({
  sampleRate: WEB_PLAYBACK_SAMPLE_RATE,
  channels: WEB_PLAYBACK_CHANNELS,
  encoding: WEB_PLAYBACK_ENCODING,
} as const);
export const WEB_PLAYBACK_BRIDGE_MIXER_FORMAT = WEB_PLAYBACK_FORMAT;
export const WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE = "webview2_same_origin_audiocontext" as const;
export const WINMM_PLAYBACK_MODE = "winmm" as const;

export type WebPlaybackSinkPushResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; reason: string; terminalStatus?: string }>;

export type WebPlaybackBridgeSink = Readonly<{
  pushPcm(pcm16: Uint8Array): WebPlaybackSinkPushResult;
  end(): boolean;
  cancel(): boolean;
  dispose?(): void;
  probePcm?(pcm16: Uint8Array): Promise<void>;
}>;

export type WebPlaybackBridgeBinding = Readonly<{ jobId: string; epoch: number }>;

export type WebPlaybackBridgeMixerOptions = Readonly<{
  /**
   * Playback path. Only the WebView2 same-origin AudioContext path may report
   * ready; WinMM is a PTT capture fallback and can never claim AEC passed.
   */
  mode: string;
  /** One configurable sink for a fixed binding, used when `resolveSink` is absent. */
  sink?: WebPlaybackBridgeSink;
  /** Per-(job, epoch) sink resolution; overrides `sink` when supplied. */
  resolveSink?: (binding: WebPlaybackBridgeBinding) => WebPlaybackBridgeSink | undefined;
  /** Whether the path is currently usable (for example the WebView2 bridge is open). */
  enabled?: () => boolean;
  probePcm?: (pcm16: Uint8Array) => Promise<void>;
}>;

export function assertWebPlaybackBridgeMode(
  mode: string,
): asserts mode is typeof WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE {
  if (mode === WINMM_PLAYBACK_MODE) throw new Error("winmm_playback_cannot_mark_aec_pass");
  if (mode !== WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE) throw new Error("webview2_same_origin_playback_required");
}

type ActiveSink = {
  readonly binding: WebPlaybackBridgeBinding;
  readonly sink: WebPlaybackBridgeSink;
};

export class WebPlaybackBridgeMixer implements Mixer {
  public readonly playbackMode = WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE;
  readonly #sink: WebPlaybackBridgeSink | undefined;
  readonly #resolveSink: WebPlaybackBridgeMixerOptions["resolveSink"];
  readonly #enabled: () => boolean;
  readonly #probe: WebPlaybackBridgeMixerOptions["probePcm"];
  #active: ActiveSink | undefined;
  #failureReason: string | undefined;
  #closed = false;
  #frames = 0;
  #bytes = 0;

  public constructor(options: WebPlaybackBridgeMixerOptions) {
    assertWebPlaybackBridgeMode(options.mode);
    if (options.sink === undefined && options.resolveSink === undefined) {
      throw new Error("webview2_playback_sink_required");
    }
    this.#sink = options.sink;
    this.#resolveSink = options.resolveSink;
    this.#enabled = options.enabled ?? (() => true);
    this.#probe = options.probePcm;
  }

  /** True only for the WebView2 path; WinMM is rejected at construction. */
  public get aecPassed(): boolean {
    return this.playbackMode === WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE && this.#failureReason === undefined;
  }

  public get ready(): boolean {
    return !this.#closed && this.#failureReason === undefined && this.#enabled();
  }

  public get failureReason(): string | undefined {
    return this.#failureReason;
  }

  public get activeBinding(): WebPlaybackBridgeBinding | undefined {
    return this.#active?.binding;
  }

  public get activeSink(): WebPlaybackBridgeSink | undefined {
    return this.#active?.sink;
  }

  public get forwardedFrames(): number {
    return this.#frames;
  }

  public get forwardedBytes(): number {
    return this.#bytes;
  }

  public play(jobId: string, epoch: number, pcm16: Uint8Array): void {
    if (this.#closed) throw new Error(this.#failureReason ?? "webview2_playback_mixer_closed");
    if (this.#failureReason !== undefined) throw new Error(this.#failureReason);
    if (!this.ready) throw new Error("webview2_playback_mixer_disabled");
    if (typeof jobId !== "string" || jobId.length === 0 || jobId.length > 128) {
      this.fail("webview2_playback_job_id_invalid");
      throw new Error(this.#failureReason!);
    }
    if (!Number.isSafeInteger(epoch) || epoch < 0) {
      this.fail("webview2_playback_epoch_invalid");
      throw new Error(this.#failureReason!);
    }
    if (!(pcm16 instanceof Uint8Array) || pcm16.byteLength === 0 || pcm16.byteLength % 2 !== 0) {
      this.fail("webview2_playback_pcm_rejected");
      throw new Error(this.#failureReason!);
    }
    const active = this.#activeFor(jobId, epoch);
    const result = active.sink.pushPcm(pcm16);
    if (!result.ok) {
      this.fail(`webview2_playback_${result.reason}`);
      throw new Error(this.#failureReason!);
    }
    this.#frames += 1;
    this.#bytes += pcm16.byteLength;
  }

  public async probePcm(pcm16: Uint8Array): Promise<void> {
    if (!this.ready) throw new Error(this.#failureReason ?? "webview2_playback_mixer_disabled");
    if (!(pcm16 instanceof Uint8Array) || pcm16.byteLength === 0 || pcm16.byteLength % 2 !== 0) {
      this.fail("webview2_playback_pcm_rejected");
      throw new Error(this.#failureReason!);
    }
    if (this.#probe !== undefined) {
      await this.#probe(pcm16);
      return;
    }
    if (this.#sink?.probePcm !== undefined) {
      await this.#sink.probePcm(pcm16);
    }
  }

  /** End the active sink cleanly; returns true when a sink was ended. */
  public end(): boolean {
    const active = this.#active;
    this.#active = undefined;
    if (active === undefined) return false;
    return this.disposeSink(active.sink, "end");
  }

  /** Cancel the active sink immediately (barge-in / STOP). */
  public stop(): void {
    const active = this.#active;
    this.#active = undefined;
    if (active !== undefined) this.disposeSink(active.sink, "cancel");
  }

  /** Permanently close the mixer and release any active sink. */
  public close(): void {
    this.#closed = true;
    this.stop();
  }

  #activeFor(jobId: string, epoch: number): ActiveSink {
    const current = this.#active;
    if (current !== undefined && current.binding.jobId === jobId && current.binding.epoch === epoch) {
      return current;
    }
    if (current !== undefined) {
      this.#active = undefined;
      this.disposeSink(current.sink, "cancel");
    }
    const binding = Object.freeze({ jobId, epoch });
    const sink = this.#resolveSink === undefined ? this.#sink : this.#resolveSink(binding);
    if (sink === undefined) {
      this.fail("webview2_playback_sink_unavailable");
      throw new Error(this.#failureReason!);
    }
    const active: ActiveSink = { binding, sink };
    this.#active = active;
    return active;
  }

  private disposeSink(sink: WebPlaybackBridgeSink, action: "end" | "cancel"): boolean {
    if (action === "end") {
      if (sink.end()) return true;
      sink.dispose?.();
      return false;
    }
    if (!sink.cancel()) {
      sink.dispose?.();
      return false;
    }
    return true;
  }

  private fail(reason: string): void {
    if (this.#failureReason !== undefined) return;
    this.#failureReason = reason;
    const active = this.#active;
    this.#active = undefined;
    if (active !== undefined && !active.sink.cancel()) active.sink.dispose?.();
  }
}

export function createWebPlaybackBridgeMixer(
  options: WebPlaybackBridgeMixerOptions,
): WebPlaybackBridgeMixer {
  return new WebPlaybackBridgeMixer(options);
}

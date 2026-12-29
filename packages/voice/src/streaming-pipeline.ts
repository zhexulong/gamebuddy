/**
 * Phase 2 Slice 2 wiring — StreamingSpeechPipeline.
 *
 * Composes the frozen policy slices into a playable downlink:
 *
 *   pushText(delta)
 *     -> StreamingSentenceChunker (Intl.Segmenter + accumulator)
 *     -> TtsProvider.synthesize per sentence (completed sentences only;
 *        accumulator partials flush on flush())
 *     -> ordered per-sentence buffers (up to two TTS calls in flight)
 *     -> MicroChunkRenderSink (20ms micro-chunks, raised-cosine fade)
 *     -> bounded pump() queue
 *     -> Mixer.play (one micro-chunk per pump tick)
 *
 * The mixer is driven explicitly: `pump()` advances playback by one micro-chunk
 * so tests control pacing with a virtual clock (no real device, no human
 * speaker). `cancelSpeech()` fades the sounded tail within 5ms, pads 10ms
 * silence, and discards queued-but-unplayed audio so a barge-in never sounds
 * stale text. The pipeline is voice-local: it owns no Chat or Game state, and
 * a closed pipeline never emits.
 */
import { StreamingSentenceChunker } from "./streaming-chunker.js";
import { MicroChunkRenderSink } from "./micro-chunk-render.js";
import type { Mixer, TtsProvider } from "./gateway.js";
import {
  emitVoiceLatencyTelemetry,
  type VoiceLatencyTelemetrySink,
} from "./latency-telemetry.js";

export type StreamingLatencyContext = Readonly<{ speechJobId?: string; playbackEpoch?: number }>;

type PlaybackBinding = Readonly<{ jobId: string; epoch: number }>;
type QueuedMicroChunk = Readonly<{ pcm16: Uint8Array; playback?: PlaybackBinding }>;
const DEFAULT_PLAYBACK_BINDING: PlaybackBinding = Object.freeze({ jobId: "pipeline", epoch: 0 });

export type StreamingSpeechPipelineOptions = Readonly<{
  tts: TtsProvider;
  mixer: Mixer;
  sampleRate?: number;
  locale?: string;
  stripActionBeats?: boolean;
  onLatencyTelemetry?: VoiceLatencyTelemetrySink;
}>;

export type StreamingSpeechPipeline = Readonly<{
  /** Feed a text delta; enqueues completed sentences and returns immediately (synthesis runs in the background). */
  pushText(delta: string, nowMs?: number, latency?: StreamingLatencyContext): Promise<void>;
  /** Flush accumulated partials through the background synthesizer; returns immediately. */
  flush(latency?: StreamingLatencyContext): Promise<void>;
  /** Advance playback by one 20ms micro-chunk; false when the queue is empty. */
  pump(): boolean;
  /** Like pump(), but awaits the underlying mixer write (real-device backpressure). */
  pumpAwait(): Promise<boolean>;
  /** True while sentences are still being synthesized or micro-chunks are queued. */
  readonly pendingWork: boolean;
  /** True after a mixer/device write failed; nothing more can be voiced. */
  readonly outputFailed: boolean;
  /** Play until every enqueued and in-flight sentence has been voiced (parallel pre-synthesis drain). */
  pumpToIdle(): Promise<void>;
  /** Fade the sounding tail (5ms raised cosine) and pad 10ms silence; drop the unplayed queue. */
  cancelSpeech(): Promise<void>;
  close(): Promise<void>;
  readonly pendingChunks: number;
  /** Total PCM16 bytes handed to the mixer (16kHz mono; audioEndMs = bytes / 32). */
  readonly playedBytes: number;
}>;

const MAX_CONCURRENT_SYNTHESIS = 2;

type SentenceSlot = {
  readonly text: string;
  readonly speechJobId?: string;
  readonly playback?: PlaybackBinding;
  jobId?: string;
  readonly controller: AbortController;
  readonly chunks: Uint8Array[];
  done: boolean;
  started: boolean;
  error?: unknown;
  notify?: () => void;
};

export async function createStreamingSpeechPipeline(options: StreamingSpeechPipelineOptions): Promise<StreamingSpeechPipeline> {
  const sampleRate = options.sampleRate ?? 16_000;
  const chunker = new StreamingSentenceChunker(
    options.locale ?? "zh-CN",
    options.stripActionBeats === undefined ? {} : { stripActionBeats: options.stripActionBeats },
  );
  const microQueue: QueuedMicroChunk[] = [];
  const slots: SentenceSlot[] = [];
  let currentPlayback: PlaybackBinding | undefined;
  let closed = false;
  let outputFailed = false;
  let playedBytes = 0;
  let generation = 0;
  let activeSyntheses = new Map<SentenceSlot, Promise<void>>();
  let feederRunning = false;
  let feederPromise: Promise<void> | undefined;
  let latencyFirstChunkAtMs: number | undefined;
  let latencyFirstPlayAtMs: number | undefined;
  let latencyInputId: string | undefined;
  let latencySpeechJobId: string | undefined;
  let latencyEmitted = false;

  const maybeEmitLatency = (): void => {
    if (latencyEmitted || latencyFirstChunkAtMs === undefined || latencyFirstPlayAtMs === undefined) return;
    if (latencyInputId === undefined) return;
    latencyEmitted = true;
    emitVoiceLatencyTelemetry(options.onLatencyTelemetry, {
      inputId: latencyInputId,
      ...(latencySpeechJobId === undefined ? {} : { speechJobId: latencySpeechJobId }),
      ttsPath: "v2_streaming",
      ttsFirstChunkAtMs: latencyFirstChunkAtMs,
      firstAudiblePcmAtMs: latencyFirstPlayAtMs,
    });
  };

  const noteFirstPlay = (): void => {
    if (latencyFirstPlayAtMs !== undefined) return;
    latencyFirstPlayAtMs = Date.now();
    maybeEmitLatency();
  };

  const sink = new MicroChunkRenderSink((microChunk) => {
    if (!closed && !outputFailed && microChunk.byteLength > 0)
      microQueue.push({
        pcm16: microChunk,
        ...(currentPlayback === undefined ? {} : { playback: currentPlayback }),
      });
  }, sampleRate);

  const notifySlot = (slot: SentenceSlot): void => {
    const notify = slot.notify;
    slot.notify = undefined;
    notify?.();
  };

  const waitForSlot = (slot: SentenceSlot): Promise<void> =>
    new Promise((resolvePromise) => {
      if (slot.chunks.length > 0 || slot.done) {
        resolvePromise();
        return;
      }
      slot.notify = resolvePromise;
    });

  const failOutput = (): void => {
    if (outputFailed) return;
    outputFailed = true;
    generation += 1;
    for (const slot of slots) {
      slot.controller.abort("speech_failed");
      slot.chunks.length = 0;
      notifySlot(slot);
    }
    slots.length = 0;
    microQueue.length = 0;
  };

  const synthesizeSlot = async (slot: SentenceSlot, slotGeneration: number): Promise<void> => {
    const jobId = `pipeline_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    slot.jobId = jobId;
    const job = {
      jobId,
      sessionId: "pipeline",
      epoch: 0,
      sourceEventId: "pipeline",
      text: slot.text,
      locale: options.locale ?? "zh-CN",
      voiceProfile: "companion.default",
      expiresAtMs: Date.now() + 60_000,
      interruptible: true,
    };
    try {
      for await (const pcm16 of options.tts.synthesize(job, slot.controller.signal)) {
        if (closed || slotGeneration !== generation || slot.controller.signal.aborted) break;
        if (pcm16.byteLength === 0) continue;
        slot.chunks.push(pcm16);
        notifySlot(slot);
      }
    } catch (error) {
      if (
        !closed &&
        slotGeneration === generation &&
        !slot.controller.signal.aborted &&
        !(error instanceof Error && error.name === "AbortError")
      ) {
        slot.error = error;
      }
    } finally {
      slot.done = true;
      activeSyntheses.delete(slot);
      notifySlot(slot);
      if (slot.error !== undefined && !closed && slotGeneration === generation && !outputFailed) {
        failOutput();
      }
      scheduleSynthesis();
      startFeeder();
    }
  };

  const scheduleSynthesis = (): void => {
    if (closed || outputFailed) return;
    while (activeSyntheses.size < MAX_CONCURRENT_SYNTHESIS) {
      const slot = slots.find((candidate) => !candidate.started && !candidate.controller.signal.aborted);
      if (slot === undefined) return;
      const slotGeneration = generation;
      slot.started = true;
      const promise = Promise.resolve().then(() => synthesizeSlot(slot, slotGeneration));
      activeSyntheses.set(slot, promise);
    }
  };

  const startFeeder = (): void => {
    if (feederRunning || closed || outputFailed || slots.length === 0) return;
    const feederGeneration = generation;
    feederRunning = true;
    feederPromise = (async () => {
      try {
        while (!closed && !outputFailed && feederGeneration === generation) {
          const slot = slots[0];
          if (slot === undefined) break;
          if (slot.chunks.length === 0) {
            if (!slot.done) {
              await waitForSlot(slot);
              continue;
            }
            if (slot.error !== undefined) {
              failOutput();
              break;
            }
            slots.shift();
            continue;
          }
          const pcm16 = slot.chunks.shift()!;
          if (slot.controller.signal.aborted) continue;
          if (latencyFirstChunkAtMs === undefined) {
            latencyFirstChunkAtMs = Date.now();
            latencyInputId = slot.speechJobId ?? slot.jobId;
            latencySpeechJobId = slot.speechJobId;
          }
          currentPlayback = slot.playback;
          await sink.play(pcm16);
        }
      } finally {
        feederRunning = false;
        feederPromise = undefined;
        if (!closed && !outputFailed && slots.length > 0) startFeeder();
      }
    })();
  };

  const enqueue = (text: string, latency?: StreamingLatencyContext): void => {
    const speechJobId = latency?.speechJobId;
    const playback: PlaybackBinding | undefined =
      speechJobId === undefined
        ? undefined
        : Object.freeze({ jobId: speechJobId, epoch: latency?.playbackEpoch ?? 0 });
    slots.push({
      text,
      ...(speechJobId === undefined ? {} : { speechJobId }),
      ...(playback === undefined ? {} : { playback }),
      controller: new AbortController(),
      chunks: [],
      done: false,
      started: false,
    });
  };

  const settle = async (): Promise<void> => {
    for (const slot of slots) {
      slot.controller.abort("speech_finished");
      slot.chunks.length = 0;
      notifySlot(slot);
    }
    slots.length = 0;
    await feederPromise?.catch(() => undefined);
  };

  return Object.freeze({
    async pushText(delta: string, nowMs = Date.now(), latency?: StreamingLatencyContext) {
      if (closed) return;
      for (const chunk of chunker.push(delta, nowMs)) enqueue(chunk.text, latency);
      scheduleSynthesis();
      startFeeder();
    },
    async flush(latency?: StreamingLatencyContext) {
      if (closed) return;
      for (const chunk of chunker.flush()) enqueue(chunk.text, latency);
      scheduleSynthesis();
      startFeeder();
    },
    pump(): boolean {
      if (closed) return false;
      const queued = microQueue.shift();
      if (queued === undefined) return false;
      playedBytes += queued.pcm16.byteLength;
      noteFirstPlay();
      const playback = queued.playback ?? DEFAULT_PLAYBACK_BINDING;
      const result = options.mixer.play(playback.jobId, playback.epoch, queued.pcm16);
      if (result instanceof Promise) void result.catch(() => undefined);
      return true;
    },
    async pumpAwait(): Promise<boolean> {
      if (closed) return false;
      const queued = microQueue.shift();
      if (queued === undefined) return false;
      playedBytes += queued.pcm16.byteLength;
      noteFirstPlay();
      const playback = queued.playback ?? DEFAULT_PLAYBACK_BINDING;
      try {
        await options.mixer.play(playback.jobId, playback.epoch, queued.pcm16);
      } catch {
        outputFailed = true;
        generation += 1;
        microQueue.length = 0;
        for (const slot of slots) {
          slot.controller.abort("speech_failed");
          notifySlot(slot);
        }
        slots.length = 0;
        return false;
      }
      return true;
    },
    get pendingWork() {
      return outputFailed ? false : slots.length > 0 || feederRunning || microQueue.length > 0;
    },
    get outputFailed() {
      return outputFailed;
    },
    async pumpToIdle() {
      for (;;) {
        if (await this.pumpAwait()) continue;
        if (this.pendingWork) {
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
          continue;
        }
        return;
      }
    },
    async cancelSpeech() {
      if (closed) return;
      generation += 1;
      await settle();
      const unplayedStart = microQueue.length;
      await sink.stop();
      microQueue.splice(0, unplayedStart);
      sink.reset();
    },
    async close() {
      if (closed) return;
      closed = true;
      generation += 1;
      const active = [...activeSyntheses.values()];
      await settle();
      if (active.length > 0) {
        await Promise.race([
          Promise.allSettled(active),
          new Promise<void>((resolvePromise) => {
            const timer = setTimeout(resolvePromise, 250);
            timer.unref?.();
          }),
        ]);
      }
      chunker.reset();
      await sink.stop();
      microQueue.length = 0;
    },
    get pendingChunks() {
      return microQueue.length;
    },
    get playedBytes() {
      return playedBytes;
    },
  });
}

/**
 * Phase 2 Slice 2 wiring — StreamingSpeechPipeline.
 *
 * Composes the frozen policy slices into a playable downlink:
 *
 *   pushText(delta)
 *     -> StreamingSentenceChunker (Intl.Segmenter + accumulator)
 *     -> TtsProvider.synthesize per sentence (completed sentences only;
 *        accumulator partials flush on flush())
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

export type StreamingLatencyContext = Readonly<{ speechJobId?: string }>;

export type StreamingSpeechPipelineOptions = Readonly<{
  tts: TtsProvider;
  mixer: Mixer;
  sampleRate?: number;
  locale?: string;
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

export async function createStreamingSpeechPipeline(options: StreamingSpeechPipelineOptions): Promise<StreamingSpeechPipeline> {
  const sampleRate = options.sampleRate ?? 16_000;
  const chunker = new StreamingSentenceChunker(options.locale ?? "zh-CN");
  const microQueue: Uint8Array[] = [];
  const sentenceQueue: { text: string; speechJobId?: string }[] = [];
  let closed = false;
  let outputFailed = false;
  let playedBytes = 0;
  let worker: Promise<void> | undefined;
  let workerRunning = false;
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
    if (!closed && !outputFailed && microChunk.byteLength > 0) microQueue.push(microChunk);
  }, sampleRate);

  const synthesizeSentence = async (text: string, speechJobId?: string): Promise<void> => {
    const jobId = `pipeline_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const job = {
      jobId,
      sessionId: "pipeline",
      epoch: 0,
      sourceEventId: "pipeline",
      text,
      locale: options.locale ?? "zh-CN",
      voiceProfile: "companion.default",
      expiresAtMs: Date.now() + 60_000,
      interruptible: true,
    };
    const controller = new AbortController();
    for await (const pcm16 of options.tts.synthesize(job, controller.signal)) {
      if (closed || pcm16.byteLength === 0) continue;
      if (latencyFirstChunkAtMs === undefined) {
        latencyFirstChunkAtMs = Date.now();
        latencyInputId = speechJobId ?? jobId;
        latencySpeechJobId = speechJobId;
      }
      await sink.play(pcm16);
    }
  };

  const enqueue = (text: string, latency?: StreamingLatencyContext): void => {
    const speechJobId = latency?.speechJobId;
    sentenceQueue.push(speechJobId === undefined ? { text } : { text, speechJobId });
  };

  const runWorker = (): void => {
    if (workerRunning || closed) return;
    workerRunning = true;
    worker = (async () => {
      while (!closed) {
        const entry = sentenceQueue.shift();
        if (entry === undefined) break;
        try {
          await synthesizeSentence(entry.text, entry.speechJobId);
        } catch {
          // A provider failure is Voice-local: drop the remaining queue and
          // mark output failed so the runtime settles the job honestly and
          // the gateway survives (same policy as a mixer write failure).
          outputFailed = true;
          sentenceQueue.length = 0;
          microQueue.length = 0;
          return;
        }
      }
    })().finally(() => {
      workerRunning = false;
      worker = undefined;
    });
  };

  return Object.freeze({
    async pushText(delta: string, nowMs = Date.now(), latency?: StreamingLatencyContext) {
      if (closed) return;
      for (const chunk of chunker.push(delta, nowMs)) enqueue(chunk.text, latency);
      runWorker();
      // Fire-and-forget: the worker synthesizes in the background while the
      // caller pumps already-queued audio (parallel pre-synthesis, Phase 2).
    },
    async flush(latency?: StreamingLatencyContext) {
      if (closed) return;
      for (const chunk of chunker.flush()) enqueue(chunk.text, latency);
      runWorker();
    },
    pump(): boolean {
      if (closed) return false;
      const microChunk = microQueue.shift();
      if (microChunk === undefined) return false;
      playedBytes += microChunk.byteLength;
      noteFirstPlay();
      const result = options.mixer.play("pipeline", 0, microChunk);
      if (result instanceof Promise) void result.catch(() => undefined);
      return true;
    },
    async pumpAwait(): Promise<boolean> {
      if (closed) return false;
      const microChunk = microQueue.shift();
      if (microChunk === undefined) return false;
      playedBytes += microChunk.byteLength;
      noteFirstPlay();
      try {
        await options.mixer.play("pipeline", 0, microChunk);
      } catch {
        // A device failure must never take the gateway down or hang a job:
        // drop the unplayed queue, mark the output failed and let pendingWork
        // drain so the v2 runtime settles the job with an honest outcome
        // (failed_before_side_effect when nothing played, otherwise
        // unknown_after_admission) instead of crashing.
        outputFailed = true;
        microQueue.length = 0;
        sentenceQueue.length = 0;
        return false;
      }
      return true;
    },
    get pendingWork() {
      // Once output has failed, nothing more can be voiced: report idle so
      // job settlement is not starved.
      return outputFailed ? false : sentenceQueue.length > 0 || workerRunning || microQueue.length > 0;
    },
    get outputFailed() {
      return outputFailed;
    },
    async pumpToIdle() {
      for (;;) {
        if (await this.pumpAwait()) continue;
        if (sentenceQueue.length > 0 || workerRunning) {
          // Micro-chunks are momentarily drained but synthesis is still
          // producing; yield briefly so it can enqueue the next audio.
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
          continue;
        }
        return;
      }
    },
    async cancelSpeech() {
      if (closed) return;
      const unplayedStart = microQueue.length;
      // Fade the tone the sink is currently holding and pad silence. These
      // micro-chunks append to the queue; everything queued before the cancel
      // (unplayed stale audio) is then dropped.
      await sink.stop();
      microQueue.splice(0, unplayedStart);
    },
    async close() {
      if (closed) return;
      closed = true;
      sentenceQueue.length = 0;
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
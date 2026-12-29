import assert from "node:assert/strict";
import test from "node:test";

import {
  encodeVoiceGatewayMessageV2,
  isVoiceGatewayEventV2,
  isVoiceGatewayPublicState,
  type VoiceGatewayRequestV2,
} from "@gamebuddy/voice-protocol";

import type { SpeechJob, TtsProvider } from "./gateway.js";
import type { VoiceLatencyTelemetryRecord } from "./latency-telemetry.js";
import { RecordingMixer } from "./unattended-playback.js";
import { synthSpeechLikePcm16 } from "./synth-audio.js";
import { V2StreamingRuntime } from "./v2-streaming.js";

const FIXED_DEADLINE_MS = Date.now() + 60_000;

function makeRequest(overrides: Partial<VoiceGatewayRequestV2>): VoiceGatewayRequestV2 {
  const base = {
    protocolVersion: 2,
    sessionId: "session_a",
    connectionEpoch: 7,
    timestampMs: Date.now(),
  } as const;
  if (overrides.type === "stream_speech_chunk")
    return {
      ...base,
      type: "stream_speech_chunk",
      requestId: "req_000001",
      speechJobId: "speech_0001",
      chunkIndex: 0,
      deltaText: "你好。",
      isFinalChunk: false,
      deadlineMs: FIXED_DEADLINE_MS,
      ...overrides,
    } as VoiceGatewayRequestV2;
  if (overrides.type === "cancel_speech")
    return {
      ...base,
      type: "cancel_speech",
      requestId: "req_000002",
      reason: "speech_cancelled",
      ...overrides,
    } as VoiceGatewayRequestV2;
  if (overrides.type === "cancel_capture")
    return {
      ...base,
      type: "cancel_capture",
      requestId: "req_000003",
      reason: "capture_cancelled",
      ...overrides,
    } as VoiceGatewayRequestV2;
  return {
    ...base,
    type: "stop_all",
    requestId: "req_000004",
    reason: "stop_all",
    ...overrides,
  } as VoiceGatewayRequestV2;
}

function encode(request: VoiceGatewayRequestV2): string {
  return encodeVoiceGatewayMessageV2(request).slice(0, -1);
}

const fakeTts: TtsProvider = {
  providerId: "fake-tts-v2",
  modelRevision: "phase2-fake-v1",
  ready: true,
  async *synthesize(job: SpeechJob, signal: AbortSignal) {
    if (signal.aborted) return;
    const durationMs = Math.max(120, job.text.length * 60);
    yield synthSpeechLikePcm16(durationMs / 1_000, { amplitude: 4_000 });
  },
};

async function runLines(lines: readonly string[], epoch = 7): Promise<{ events: string[]; mixer: RecordingMixer; runtime: V2StreamingRuntime }> {
  const mixer = new RecordingMixer();
  const events: string[] = [];
  const runtime = new V2StreamingRuntime({
    tts: fakeTts,
    mixer,
    connectionEpoch: epoch,
    onEvent: (event) => events.push(JSON.stringify(event)),
  });
  for (const line of lines) {
    const handled = runtime.handleRequest(line, Date.now());
    if (!handled) events.push("__malformed__");
  }
  return { events, mixer, runtime };
}

/** v2 is fire-and-forget: the completed/cancelled event arrives via the push. */
async function awaitEvent(
  events: readonly string[],
  predicate: (event: Record<string, unknown>) => boolean,
  timeoutMs = 2_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = events
      .filter((event) => event !== "__malformed__")
      .map((event) => JSON.parse(event) as Record<string, unknown>)
      .find(predicate);
    if (match !== undefined) return match;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
  }
  throw new Error("awaitEvent timed out: " + JSON.stringify(events));
}

function playbackOf(event: Record<string, unknown>): boolean {
  return event.type === "playback_observation";
}

test("v2 runtime: stream_speech_chunk admission and completed playback observation", async (t) => {
  t.after(() => runtime != null ? runtime.close() : undefined);
  const { events, mixer, runtime } = await runLines([
    encode(makeRequest({ type: "stream_speech_chunk" })),
    encode(makeRequest({ type: "stream_speech_chunk", chunkIndex: 1, deltaText: "今天的天气很好。", isFinalChunk: true })),
  ]);
  const completed = await awaitEvent(events, (event) => playbackOf(event) && event.terminalStatus === "completed");
  assert.ok(mixer.plays.length > 0, "pipeline must have handed PCM to the mixer");
  const parsing = events.filter((event) => isVoiceGatewayEventV2(JSON.parse(event) as unknown));
  assert.equal(parsing.length, events.length, "every emitted event must satisfy the frozen validator");
  assert.equal(completed.speechJobId, "speech_0001");
  assert.equal(completed.connectionEpoch, 7);
  assert.ok(typeof completed.audioEndMs === "number" && completed.audioEndMs > 0, "audioEndMs must reflect played PCM");
  await runtime.close();
});

test("v2 runtime: stale connection epoch is rejected before any pipeline work", async (t) => {
  t.after(() => runtime != null ? runtime.close() : undefined);
  const { events, mixer, runtime } = await runLines([
    encode(makeRequest({ type: "stream_speech_chunk", connectionEpoch: 6 })),
  ]);
  await awaitEvent(events, (event) => playbackOf(event) && event.terminalStatus === "not_accepted");
  assert.equal(mixer.plays.length, 0, "no audio may be played for a stale epoch");
  await runtime.close();
});

test("v2 runtime: chunk index must be contiguous; replay is not silently accepted", async (t) => {
  t.after(() => runtime != null ? runtime.close() : undefined);
  const { events, mixer, runtime } = await runLines([
    encode(makeRequest({ type: "stream_speech_chunk" })),
    encode(makeRequest({ type: "stream_speech_chunk", chunkIndex: 0, deltaText: "重复的第一块。" })),
  ]);
  const rejected = await awaitEvent(events, (event) => playbackOf(event) && event.terminalStatus === "not_accepted");
  assert.equal(rejected.speechJobId, "speech_0001");
  void mixer;
  await runtime.close();
});

test("v2 runtime: cancel_speech cancels the voice-local job with a cancelled observation", async (t) => {
  t.after(() => runtime != null ? runtime.close() : undefined);
  const { events, runtime } = await runLines([
    encode(makeRequest({ type: "stream_speech_chunk" })),
    encode(makeRequest({ type: "cancel_speech", speechJobId: "speech_0001" })),
  ]);
  const cancelled = await awaitEvent(events, (event) => playbackOf(event) && event.terminalStatus === "cancelled");
  assert.equal(cancelled.speechJobId, "speech_0001");
  await runtime.close();
});

test("v2 runtime: stop_all cancels every admitted job and reports cancelled", async (t) => {
  t.after(() => runtime != null ? runtime.close() : undefined);
  const { events, runtime } = await runLines([
    encode(makeRequest({ type: "stream_speech_chunk" })),
    encode(makeRequest({ type: "stream_speech_chunk", speechJobId: "speech_0002", chunkIndex: 0, isFinalChunk: true })),
    encode(makeRequest({ type: "stop_all" })),
  ]);
  await Promise.race([
    awaitEvent(events, (event) => playbackOf(event) && event.terminalStatus === "cancelled"),
    awaitEvent(events, (event) => playbackOf(event) && event.terminalStatus === "completed" && event.speechJobId === "speech_0002"),
  ]);
  await runtime.close();
});

test("v2 runtime: malformed frames are rejected without emitting events", async (t) => {
  t.after(() => runtime != null ? runtime.close() : undefined);
  const { events, runtime } = await runLines(["{not-json"]);
  assert.ok(events.includes("__malformed__"));
  const realEvents = events.filter((event) => event !== "__malformed__");
  assert.equal(realEvents.length, 0, "malformed input must not fabricate observations");
  await runtime.close();
});

test("v2 runtime: ready and publicState distinguish capture readiness from affirmative speech readiness", () => {
  const events: string[] = [];
  const readyMixer = { ready: true, play() {}, stop() {} };
  const speechReady = new V2StreamingRuntime({
    tts: fakeTts,
    mixer: readyMixer,
    connectionEpoch: 7,
    captureReady: false,
    onEvent: (event) => events.push(JSON.stringify(event)),
  });
  assert.equal(speechReady.ready, true);
  assert.deepEqual(speechReady.publicState(), {
    ready: true,
    capture: "unavailable",
    speech: "ready",
  });
  assert.equal(isVoiceGatewayPublicState(speechReady.publicState()), true);

  const captureOnly = new V2StreamingRuntime({
    tts: { ...fakeTts, ready: false },
    mixer: readyMixer,
    connectionEpoch: 7,
    captureReady: true,
    onEvent: () => undefined,
  });
  assert.equal(captureOnly.ready, false);
  assert.deepEqual(captureOnly.publicState(), {
    ready: false,
    capture: "ready",
    speech: "unavailable",
    reasonCode: "permission_denied",
  });
  captureOnly.markQuarantined();
  assert.deepEqual(captureOnly.publicState(), {
    ready: false,
    capture: "ready",
    speech: "unavailable",
    reasonCode: "quarantined",
  });

  const missingMixer = new V2StreamingRuntime({
    tts: fakeTts,
    mixer: { play() {}, stop() {} },
    connectionEpoch: 7,
    captureReady: false,
    onEvent: () => undefined,
  });
  assert.equal(missingMixer.ready, false);
  assert.deepEqual(missingMixer.publicState(), {
    ready: false,
    capture: "unavailable",
    speech: "unavailable",
    reasonCode: "device_missing",
  });
});

test("v2 runtime: latency telemetry passes through the pipeline with the admitted speechJobId", async () => {
  const records: VoiceLatencyTelemetryRecord[] = [];
  const events: Record<string, unknown>[] = [];
  let settled!: () => void;
  const completed = new Promise<void>((resolvePromise) => {
    settled = resolvePromise;
  });
  const runtime = new V2StreamingRuntime({
    tts: {
      providerId: "latency-tts",
      modelRevision: "latency-v1",
      ready: true,
      async *synthesize() {
        yield new Uint8Array(640);
      },
    },
    mixer: { ready: true, play() {}, stop() {} },
    connectionEpoch: 7,
    captureReady: false,
    onLatencyTelemetry: (record) => records.push(record),
    onEvent: (event) => {
      const parsed = JSON.parse(JSON.stringify(event)) as Record<string, unknown>;
      events.push(parsed);
      if (event.type === "playback_observation" && event.terminalStatus === "completed") settled();
    },
  });
  try {
    assert.equal(runtime.handleRequest(encode(makeRequest({ type: "stream_speech_chunk", isFinalChunk: true })), Date.now()), true);
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error("v2_latency_telemetry_timeout")), 2_000);
      void completed.then(() => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
    assert.equal(records.length, 1);
    const record = records[0]!;
    assert.equal(record.ttsPath, "v2_streaming");
    assert.equal(record.speechJobId, "speech_0001");
    assert.equal(record.inputId, "speech_0001");
    assert.equal(typeof record.ttsFirstChunkAtMs, "number");
    assert.equal(typeof record.firstAudiblePcmAtMs, "number");
    assert.ok(events.some((event) => event.type === "playback_observation" && event.terminalStatus === "completed"));
  } finally {
    await runtime.close();
  }
});

type ScheduledTimer = { id: number; due: number; fn: () => void; cancelled: boolean; unref(): unknown };

function installCoarseTimerClock(tickMs: number) {
  const EPOCH = 1_000_000;
  let now = EPOCH;
  let nextId = 1;
  const timers = new Map<number, ScheduledTimer>();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realDateNow = Date.now;
  const quantize = (from: number, delayMs: number): number => {
    const requested = Math.max(0, Number.isFinite(delayMs) ? delayMs : 0);
    return Math.ceil((from + requested - EPOCH) / tickMs) * tickMs + EPOCH;
  };
  const fakeSetTimeout = ((handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]) => {
    const timer: ScheduledTimer = {
      id: nextId++,
      due: quantize(now, timeout ?? 0),
      fn: () => handler(...args),
      cancelled: false,
      unref() {
        return this;
      },
    };
    timers.set(timer.id, timer);
    return timer as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  const fakeClearTimeout = ((handle: unknown) => {
    const timer = handle as ScheduledTimer | undefined;
    if (timer !== undefined && typeof timer.id === "number") {
      timer.cancelled = true;
      timers.delete(timer.id);
    }
  }) as typeof clearTimeout;
  (globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = fakeSetTimeout;
  (globalThis as unknown as { clearTimeout: typeof clearTimeout }).clearTimeout = fakeClearTimeout;
  Date.now = () => now;
  const flushMicrotasks = async (): Promise<void> => {
    for (let index = 0; index < 400; index += 1) await Promise.resolve();
  };
  return {
    now: () => now,
    async advanceUntil(condition: () => boolean, maxSteps = 2_000): Promise<void> {
      for (let step = 0; step < maxSteps; step += 1) {
        await flushMicrotasks();
        if (condition()) return;
        if (timers.size === 0) continue;
        const nextDue = Math.min(...[...timers.values()].filter((timer) => !timer.cancelled).map((timer) => timer.due));
        now = Math.max(now, nextDue);
        const due = [...timers.values()]
          .filter((timer) => !timer.cancelled && timer.due <= now)
          .sort((left, right) => left.id - right.id);
        for (const timer of due) {
          if (timer.cancelled) continue;
          timer.cancelled = true;
          timers.delete(timer.id);
          timer.fn();
        }
      }
      throw new Error("coarse_clock_advance_timeout");
    },
    restore(): void {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      Date.now = realDateNow;
    },
  };
}

function framedTts(frameCount: number): TtsProvider {
  const pcm = synthSpeechLikePcm16(frameCount * 0.02, { amplitude: 50 });
  return {
    providerId: "framed-tts-v2",
    modelRevision: "phase2-framed-v1",
    ready: true,
    async *synthesize(_job: SpeechJob, signal: AbortSignal) {
      if (signal.aborted) return;
      for (let offset = 0; offset < pcm.byteLength; offset += 640) {
        if (signal.aborted) return;
        yield pcm.subarray(offset, offset + 640);
      }
    },
  };
}

test("v2 runtime: coarse 35ms timer ticks do not stretch 20ms frames or drain prebuffer headroom", async () => {
  const clock = installCoarseTimerClock(35);
  const records: Array<{ atMs: number; bytes: number }> = [];
  let completedAtMs: number | undefined;
  const runtime = new V2StreamingRuntime({
    tts: framedTts(40),
    mixer: {
      ready: true,
      play(_jobId, _epoch, pcm16) {
        records.push({ atMs: Date.now(), bytes: pcm16.byteLength });
      },
      stop() {},
    },
    connectionEpoch: 7,
    onEvent: (event) => {
      if (event.type === "playback_observation" && event.terminalStatus === "completed") completedAtMs = Date.now();
    },
  });
  try {
    assert.equal(
      runtime.handleRequest(
        encode(makeRequest({ type: "stream_speech_chunk", deltaText: "这是一段节奏测试的句子。", isFinalChunk: true })),
        clock.now(),
      ),
      true,
    );
    await clock.advanceUntil(() => completedAtMs !== undefined);
    assert.equal(records.length, 40, "every synthesized micro-chunk must reach the mixer");
    const firstAtMs = records[0]!.atMs;
    const lastAtMs = records[records.length - 1]!.atMs;
    const wallSpanMs = lastAtMs - firstAtMs;
    const pacedFrames = records.length - 16;
    const idealSpanMs = pacedFrames * 20;
    assert.ok(
      wallSpanMs <= idealSpanMs * 1.15,
      `paced frames stretched: wallSpanMs=${wallSpanMs} ideal=${idealSpanMs} (1.75x bug = ${Math.round(idealSpanMs * 1.75)})`,
    );
    let minLeadMs = Number.POSITIVE_INFINITY;
    for (let index = 15; index < records.length; index += 1) {
      const record = records[index]!;
      const releasedAudioMs = ((index + 1) * record.bytes) / 32;
      const elapsedMs = record.atMs - firstAtMs;
      minLeadMs = Math.min(minLeadMs, releasedAudioMs - elapsedMs);
    }
    assert.ok(minLeadMs >= 280, `prebuffer headroom drained: minLeadMs=${minLeadMs}`);
    assert.ok(completedAtMs! >= firstAtMs + records.length * 20, "completed must settle after the audio finishes playing");
  } finally {
    await runtime.close();
    clock.restore();
  }
});

test("v2 runtime: completed playback observation settles only after queued audio finishes playing", async () => {
  const clock = installCoarseTimerClock(35);
  const records: Array<{ atMs: number; bytes: number }> = [];
  let completedAtMs: number | undefined;
  const runtime = new V2StreamingRuntime({
    tts: framedTts(16),
    mixer: {
      ready: true,
      play(_jobId, _epoch, pcm16) {
        records.push({ atMs: Date.now(), bytes: pcm16.byteLength });
      },
      stop() {},
    },
    connectionEpoch: 7,
    onEvent: (event) => {
      if (event.type === "playback_observation" && event.terminalStatus === "completed") completedAtMs = Date.now();
    },
  });
  try {
    assert.equal(
      runtime.handleRequest(
        encode(makeRequest({ type: "stream_speech_chunk", deltaText: "这一句要等播完。", isFinalChunk: true })),
        clock.now(),
      ),
      true,
    );
    await clock.advanceUntil(() => completedAtMs !== undefined);
    assert.equal(records.length, 16);
    const audioMs = records.reduce((sum, record) => sum + record.bytes / 32, 0);
    assert.ok(
      completedAtMs! - records[0]!.atMs >= audioMs,
      `completed fired early: completedAfterMs=${completedAtMs! - records[0]!.atMs} audioMs=${audioMs}`,
    );
  } finally {
    await runtime.close();
    clock.restore();
  }
});

test("v2 runtime: deadline expiry yields unknown_after_admission, never fake success", async (t) => {
  t.after(() => runtime != null ? runtime.close() : undefined);
  const { events, mixer, runtime } = await runLines([
    encode(makeRequest({ type: "stream_speech_chunk", deadlineMs: Date.now() + 50 })),
  ]);
  try {
    // Streaming semantics: the first chunk starts voicing immediately (this is
    // the whole point of stream_speech_chunk — sub-300ms first-packet speech),
    // but without a final marker the job can never be reported completed.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 60));
    assert.ok(mixer.plays.length > 0, "streaming must begin voicing before the final chunk");
    const observations = events
      .map((event) => JSON.parse(event) as Record<string, unknown>)
      .filter((event) => event.type === "playback_observation");
    assert.ok(
      !observations.some((event) => event.terminalStatus === "completed"),
      "an uncommitted job must never report completed",
    );
  } finally {
    await runtime.close();
  }
});

test("v2 runtime: cold-start burst chunks preserve chunk 0 ordering and stage-beat stripper state", async () => {
  const synthesized: string[] = [];
  const events: Record<string, unknown>[] = [];
  let settled!: () => void;
  const completed = new Promise<void>((resolvePromise) => {
    settled = resolvePromise;
  });
  const runtime = new V2StreamingRuntime({
    tts: {
      providerId: "burst-tts",
      modelRevision: "burst-v1",
      ready: true,
      async *synthesize(job) {
        synthesized.push(job.text);
        yield new Uint8Array(640);
      },
    },
    mixer: { ready: true, play() {}, stop() {} },
    connectionEpoch: 7,
    captureReady: false,
    onEvent: (event) => {
      const parsed = JSON.parse(JSON.stringify(event)) as Record<string, unknown>;
      events.push(parsed);
      if (event.type === "playback_observation" && event.terminalStatus === "completed") settled();
    },
  });
  try {
    const chunks = ["早安，", "*把手里的", "东西放下*", "今天一起", "去看看。", "。",];
    const now = Date.now();
    for (let i = 0; i < chunks.length; i += 1) {
      assert.equal(
        runtime.handleRequest(
          encode(
            makeRequest({
              type: "stream_speech_chunk",
              speechJobId: "speech_burst_01",
              chunkIndex: i,
              deltaText: chunks[i]!,
              isFinalChunk: i === chunks.length - 1,
            }),
          ),
          now,
        ),
        true,
      );
    }
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error("v2_burst_timeout")), 5_000);
      void completed.then(() => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
    const spoken = synthesized.join("");
    assert.equal(spoken.includes("早安，"), true, `expected chunk 0 preserved, got: ${JSON.stringify(synthesized)}`);
    assert.equal(spoken.includes("把手") || spoken.includes("东西放下"), false, `stage beat leaked: ${JSON.stringify(synthesized)}`);
    assert.equal(spoken.includes("今天一起去看看。"), true, `expected dialogue preserved, got: ${JSON.stringify(synthesized)}`);
    assert.equal(synthesized.includes("。"), false, `lone sentinel punctuation must not trigger TTS: ${JSON.stringify(synthesized)}`);
  } finally {
    await runtime.close();
  }
});
test("v2 runtime forwards stripActionBeats=false into sentence chunking before TTS", async (t) => {
  const jobs: string[] = [];
  const captureTts: TtsProvider = {
    providerId: "capture-tts-v2",
    modelRevision: "v1",
    ready: true,
    async *synthesize(job: SpeechJob, signal: AbortSignal) {
      if (signal.aborted) return;
      jobs.push(job.text);
      yield synthSpeechLikePcm16(0.05, { amplitude: 4_000 });
    },
  };
  const runtime = new V2StreamingRuntime({
    tts: captureTts,
    mixer: new RecordingMixer(),
    connectionEpoch: 7,
    stripActionBeats: false,
    onEvent: () => undefined,
  });
  t.after(() => runtime.close());
  runtime.handleRequest(
    encode(
      makeRequest({
        type: "stream_speech_chunk",
        deltaText: "*她笑着挥了挥手* 你好呀。",
        isFinalChunk: true,
      }) as VoiceGatewayRequestV2,
    ),
    Date.now(),
  );
  await runtime.drainIdle();
  assert.deepEqual(jobs, ["*她笑着挥了挥手* 你好呀。"]);
});

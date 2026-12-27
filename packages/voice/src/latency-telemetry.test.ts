import assert from "node:assert/strict";
import test from "node:test";

import type { SpeechJob, TtsProvider } from "./gateway.js";
import { VoiceGatewayCore } from "./gateway.js";
import { RecordingMixer } from "./unattended-playback.js";
import {
  buildVoiceLatencyTelemetryRecord,
  createVoiceLatencyTelemetryEmitter,
  encodeVoiceLatencyTelemetryLine,
  parseVoiceLatencyTelemetryLine,
  VOICE_LATENCY_TELEMETRY_FIELDS,
  type VoiceLatencyTelemetryRecord,
} from "./latency-telemetry.js";
import { createStreamingSpeechPipeline } from "./streaming-pipeline.js";

const tts: TtsProvider = {
  providerId: "fake-tts",
  modelRevision: "fake-v1",
  ready: true,
  async *synthesize() {
    yield new Uint8Array([1, 2, 3, 4]);
  },
};

const job: SpeechJob = {
  jobId: "job_01",
  sessionId: "session_01",
  epoch: 0,
  sourceEventId: "event_01",
  text: "你好",
  locale: "zh-CN",
  voiceProfile: "companion.default",
  expiresAtMs: Date.now() + 5_000,
  interruptible: true,
};

test("latency telemetry builds, encodes, emits and parses allowlisted JSONL records", () => {
  const record = buildVoiceLatencyTelemetryRecord({
    inputId: "input_01",
    speechJobId: "speech_01",
    ttsPath: "v1_queue",
    ttsFirstChunkAtMs: 100,
    firstAudiblePcmAtMs: 125,
    captureStoppedAtMs: 80,
    maxGapMs: 20,
  });
  assert.deepEqual(Object.keys(record), [
    "inputId",
    "ttsPath",
    "speechJobId",
    "ttsFirstChunkAtMs",
    "firstAudiblePcmAtMs",
    "captureStoppedAtMs",
    "maxGapMs",
  ]);
  for (const key of Object.keys(record)) {
    assert.ok((VOICE_LATENCY_TELEMETRY_FIELDS as readonly string[]).includes(key), key);
  }
  const line = encodeVoiceLatencyTelemetryLine(record);
  assert.equal(line.endsWith("\n"), true);
  assert.deepEqual(parseVoiceLatencyTelemetryLine(line), record);
  assert.deepEqual(buildVoiceLatencyTelemetryRecord({ inputId: "input_01", ttsPath: "v2_streaming" }), {
    inputId: "input_01",
    ttsPath: "v2_streaming",
  });
  const lines: string[] = [];
  const emitter = createVoiceLatencyTelemetryEmitter((value) => lines.push(value));
  emitter(record);
  assert.deepEqual(lines, [line]);
});

test("latency telemetry rejects text, audio, credentials and invalid field shapes", () => {
  assert.throws(
    () =>
      buildVoiceLatencyTelemetryRecord({
        inputId: "input_01",
        ttsPath: "v1_queue",
        transcript: "SECRET_TRANSCRIPT",
        audioBase64: "U0VDUkVUX0FVRElP",
        apiKey: "sk-SECRET",
      }),
    /latency_telemetry_unexpected_field/,
  );
  for (const invalid of [
    { inputId: "leaked transcript text", ttsPath: "v1_queue" },
    { inputId: "input_01", ttsPath: "unknown" },
    { ttsPath: "v1_queue" },
    { inputId: "input_01" },
    { inputId: "input_01", ttsPath: "v1_queue", speechJobId: "bad id with spaces" },
    { inputId: "input_01", ttsPath: "v1_queue", ttsFirstChunkAtMs: -1 },
    { inputId: "input_01", ttsPath: "v1_queue", firstAudiblePcmAtMs: Number.NaN },
    { inputId: "input_01", ttsPath: "v1_queue", maxGapMs: "SECRET_NUMBER" },
    { inputId: "input_01", ttsPath: "v1_queue", captureStoppedAtMs: Number.POSITIVE_INFINITY },
    "not-an-object",
  ]) {
    assert.throws(() => buildVoiceLatencyTelemetryRecord(invalid), /latency_telemetry/, JSON.stringify(invalid));
  }
  const rawLeak = JSON.stringify({
    inputId: "input_01",
    ttsPath: "v1_queue",
    transcript: "SECRET_TRANSCRIPT",
    audioBase64: "U0VDUkVUX0FVRElP",
  });
  assert.equal(parseVoiceLatencyTelemetryLine(rawLeak), null);
  const invalidUtf8 = createVoiceLatencyTelemetryEmitter(() => {
    throw new Error("must not write");
  });
  assert.throws(
    () => invalidUtf8({ inputId: "input_01", ttsPath: "v1_queue", transcript: "SECRET" } as never),
    /latency_telemetry/,
  );
});

test("v1_queue telemetry hook fires on first TTS chunk and mixer handoff with IDs only", async () => {
  const records: VoiceLatencyTelemetryRecord[] = [];
  const gateway = new VoiceGatewayCore(
    {
      providerId: "fake-asr",
      modelRevision: "fake-v1",
      async transcribe() {
        return "ignored";
      },
    },
    { ...tts, async *synthesize() { yield new Uint8Array([1, 2]); yield new Uint8Array([3, 4]); } },
    { ready: true, play() {}, stop() {} },
    { onLatencyTelemetry: (record) => records.push(record) },
  );
  assert.equal(gateway.queueSpeech(job), true);
  await gateway.drain();
  assert.equal(records.length, 1);
  const record = records[0]!;
  assert.equal(record.inputId, "event_01");
  assert.equal(record.speechJobId, "job_01");
  assert.equal(record.ttsPath, "v1_queue");
  assert.equal(typeof record.ttsFirstChunkAtMs, "number");
  assert.equal(typeof record.firstAudiblePcmAtMs, "number");
  assert.ok(record.ttsFirstChunkAtMs! <= record.firstAudiblePcmAtMs!);
  const line = encodeVoiceLatencyTelemetryLine(record);
  assert.equal(line.includes(job.text), false);
  assert.equal(line.includes("audio"), false);
  assert.deepEqual(parseVoiceLatencyTelemetryLine(line), record);
});

test("v2_streaming telemetry hook fires with speechJobId and allowlisted timestamps only", async () => {
  const records: VoiceLatencyTelemetryRecord[] = [];
  const mixer = new RecordingMixer(0);
  const pipeline = await createStreamingSpeechPipeline({
    tts: {
      providerId: "synth-tts",
      modelRevision: "synth-v1",
      ready: true,
      async *synthesize() {
        yield new Uint8Array(640);
      },
    },
    mixer: { ready: true, play: (jobId, epoch, pcm16) => mixer.play(jobId, epoch, pcm16), stop: () => mixer.stop() },
    onLatencyTelemetry: (record) => records.push(record),
  });
  try {
    await pipeline.pushText("你好。", 0, { speechJobId: "speech_job_v2" });
    await pipeline.flush({ speechJobId: "speech_job_v2" });
    await pipeline.pumpToIdle();
    assert.equal(records.length, 1);
    const record = records[0]!;
    assert.equal(record.inputId, "speech_job_v2");
    assert.equal(record.speechJobId, "speech_job_v2");
    assert.equal(record.ttsPath, "v2_streaming");
    assert.equal(typeof record.ttsFirstChunkAtMs, "number");
    assert.equal(typeof record.firstAudiblePcmAtMs, "number");
    assert.ok(record.ttsFirstChunkAtMs! <= record.firstAudiblePcmAtMs!);
    const line = encodeVoiceLatencyTelemetryLine(record);
    assert.equal(line.includes("你好"), false);
    assert.equal(line.includes("audio"), false);
    assert.deepEqual(parseVoiceLatencyTelemetryLine(line), record);
  } finally {
    await pipeline.close();
  }
});

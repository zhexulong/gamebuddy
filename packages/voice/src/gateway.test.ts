import assert from "node:assert/strict";
import test from "node:test";

import { isVoiceGatewayCapabilities, isVoiceGatewayEvent } from "@gamebuddy/voice-protocol";
import {
  type AsrProvider,
  computePcm16Rms,
  DEFAULT_MIN_SPEECH_RMS,
  LOCAL_RMS_GATE_MODEL_REVISION,
  LOCAL_RMS_GATE_PROVIDER_ID,
  minSpeechRmsForVadSensitivity,
  type Mixer,
  type SpeechJob,
  type TtsProvider,
  VoiceGatewayCore,
} from "./gateway.js";
import { VOICE_LATENCY_TELEMETRY_FIELDS } from "./latency-telemetry.js";

function loudPcm(values: readonly number[] = [4000, -4000]): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index += 1) view.setInt16(index * 2, values[index]!, true);
  return bytes;
}

const asr: AsrProvider = {
  providerId: "fake-asr",
  modelRevision: "fake-asr-v1",
  async transcribe(_pcm16, _locale, signal) {
    if (signal.aborted) throw new Error("aborted");
    return "去农场看看";
  },
};
const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4])];
const tts: TtsProvider = {
  providerId: "fake-tts",
  modelRevision: "fake-tts-v1",
  ready: true,
  async *synthesize(_job, signal) {
    if (!signal.aborted) yield* chunks;
  },
};
function mixer(): Mixer & { played: number; stopped: number } {
  return {
    ready: true,
    played: 0,
    stopped: 0,
    play() {
      this.played++;
    },
    stop() {
      this.stopped++;
    },
  };
}
function job(epoch: number, changes: Partial<SpeechJob> = {}): SpeechJob {
  return {
    jobId: "job_01",
    sessionId: "session_01",
    epoch,
    sourceEventId: "event_01",
    text: "你好",
    locale: "zh-CN",
    voiceProfile: "companion.default",
    expiresAtMs: Date.now() + 5_000,
    interruptible: true,
    ...changes,
  };
}
function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolvePromise!: (value: T) => void;
  return {
    promise: new Promise<T>((resolve) => {
      resolvePromise = resolve;
    }),
    resolve: resolvePromise,
  };
}

test("fake standalone gateway makes only a final PTT transcript eligible for Host delivery", async () => {
  const output = mixer();
  const gateway = new VoiceGatewayCore(asr, tts, output);
  gateway.startPtt("session_01", "input_01");
  gateway.partial("去农");
  gateway.pushPcm(loudPcm([0, 4000, 8000, 12000]));
  assert.equal(await gateway.stopPtt(), "去农场看看");
  assert.deepEqual(
    gateway.events.map((event) => event.type),
    ["capture_state", "partial_transcript", "capture_state", "final_transcript"],
  );
  assert.equal(gateway.events.at(-1)?.type, "final_transcript");
  assert.equal(
    gateway.events.some((event) => event.type === "final_transcript" && event.actualFormat.sampleRate === 16_000),
    true,
  );
});

test("speech direction is accepted only when the published capability supports it", async () => {
  const unsupportedTts: TtsProvider = { ...tts, capabilities: { perUtteranceDirection: false } };
  const unsupported = new VoiceGatewayCore(asr, unsupportedTts, mixer());
  assert.equal(unsupported.queueSpeech(job(unsupported.epoch, { direction: "warm" })), false);
  const unsupportedEvent = unsupported.events.at(-1);
  assert.equal(unsupportedEvent?.type, "speech_state");
  assert.equal(
    unsupportedEvent?.type === "speech_state" ? unsupportedEvent.reasonCode : undefined,
    "speech_direction_not_supported",
  );

  const supportedTts: TtsProvider = { ...tts, capabilities: { perUtteranceDirection: true } };
  const supported = new VoiceGatewayCore(asr, supportedTts, mixer());
  assert.equal(supported.queueSpeech(job(supported.epoch, { direction: "warm" })), true);
});

test("speech is bounded, text-safe on failure, and STOP_ALL invalidates old epochs", async () => {
  const output = mixer();
  const gateway = new VoiceGatewayCore(asr, tts, output);
  assert.equal(gateway.queueSpeech(job(gateway.epoch)), true);
  await gateway.drain();
  assert.equal(output.played, 2);
  gateway.startPtt("session_01", "input_02");
  gateway.stopAll();
  gateway.stopAll();
  assert.equal(output.stopped, 2);
  assert.equal(gateway.queueSpeech(job(0)), false);
  assert.equal(
    gateway.events.some((event) => event.type === "speech_state" && event.reasonCode === "stale_or_expired"),
    true,
  );
});

test("Fun-ASR no-speech result never produces a final transcript", async () => {
  const asr: AsrProvider = {
    providerId: "sensevoice",
    modelRevision: "test",
    transcribe: async () => {
      throw new Error("sensevoice_no_speech");
    },
  };
  const gateway = new VoiceGatewayCore(asr, tts, mixer());
  const inputId = gateway.startPtt("chat_01", "input_silence");
  gateway.pushPcm(loudPcm());
  assert.equal(await gateway.stopPtt(), null);
  assert.equal(
    gateway.events.some((event) => event.type === "final_transcript" && event.inputId === inputId),
    false,
  );
  assert.equal(
    gateway.events.some(
      (event) => event.type === "asr_failure" && event.inputId === inputId && event.reasonCode === "asr_no_speech",
    ),
    true,
  );
});

test("maximal runtime ASR diagnostic is reduced to a valid stable reason code", async () => {
  const gateway = new VoiceGatewayCore(
    {
      providerId: "sensevoice",
      modelRevision: "test",
      async transcribe() {
        throw new Error(`sensevoice_runtime_failed:${"unsafe diagnostic / with spaces?".repeat(64)}`);
      },
    },
    tts,
    mixer(),
  );
  gateway.startPtt("diagnostic_session", "diagnostic_input");
  gateway.pushPcm(loudPcm());
  assert.equal(await gateway.stopPtt(), null);
  const failure = gateway.events.find((event) => event.type === "asr_failure");
  assert.deepEqual(failure?.type === "asr_failure" ? failure.reasonCode : undefined, "asr_runtime_failed");
  assert.equal(isVoiceGatewayEvent(failure), true);
});

test("capture terminal emission is exactly once and input IDs cannot collide while finalizing", async () => {
  const pending = deferred<string>();
  const delayedAsr: AsrProvider = {
    providerId: "delayed-asr",
    modelRevision: "v1",
    transcribe() {
      return pending.promise;
    },
  };
  const gateway = new VoiceGatewayCore(delayedAsr, tts, mixer());
  gateway.startPtt("session_01", "input_once");
  gateway.pushPcm(loudPcm());
  const finalizing = gateway.stopPtt();
  gateway.cancelCapture("cancel_once");
  assert.throws(() => gateway.startPtt("session_02", "input_once"), /input_id_collision/);
  pending.resolve("late transcript");
  assert.equal(await finalizing, null);
  const terminal = gateway.events.filter(
    (event) =>
      event.type === "capture_state" &&
      event.inputId === "input_once" &&
      (event.state === "cancelled" || event.state === "failed"),
  );
  assert.equal(terminal.length, 1);
  assert.equal(
    gateway.events.some((event) => event.type === "final_transcript"),
    false,
  );
});

test("CancelCapture aborts in-flight ASR without delivering a final transcript", async () => {
  const pending = deferred<string>();
  let aborted = false;
  const delayedAsr: AsrProvider = {
    providerId: "delayed-asr",
    modelRevision: "v1",
    transcribe(_audio, _locale, signal) {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      return pending.promise;
    },
  };
  const gateway = new VoiceGatewayCore(delayedAsr, tts, mixer());
  gateway.startPtt("session_01", "input_03");
  gateway.pushPcm(loudPcm());
  const finalizing = gateway.stopPtt();
  gateway.cancelCapture();
  pending.resolve("late result");
  assert.equal(await finalizing, null);
  assert.equal(aborted, true);
  assert.equal(
    gateway.events.some((event) => event.type === "final_transcript"),
    false,
  );
  assert.equal(
    gateway.events.some((event) => event.type === "capture_state" && event.state === "cancelled"),
    true,
  );
});

test("speech drain has exactly one mixer owner when jobs arrive together", async () => {
  const release = deferred<void>();
  let active = 0;
  let maximum = 0;
  const slowTts: TtsProvider = {
    providerId: "slow-tts",
    modelRevision: "v1",
    async *synthesize(_job, signal) {
      active++;
      maximum = Math.max(maximum, active);
      try {
        await release.promise;
        if (!signal.aborted) yield new Uint8Array([7]);
      } finally {
        active--;
      }
    },
  };
  const gateway = new VoiceGatewayCore(asr, { ...slowTts, ready: true }, mixer());
  gateway.queueSpeech(job(gateway.epoch, { jobId: "job_01" }));
  const first = gateway.drain();
  gateway.queueSpeech(job(gateway.epoch, { jobId: "job_02" }));
  const second = gateway.drain();
  assert.equal(first, second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(maximum, 1);
  release.resolve();
  await first;
  assert.equal(maximum, 1);
});

test("repeated speech cancellation emits exactly one terminal cancelled state", async () => {
  const ready = deferred<void>();
  const delayedTts: TtsProvider = {
    providerId: "delayed-tts",
    modelRevision: "v1",
    async *synthesize(_job, signal) {
      await ready.promise;
      if (!signal.aborted) yield new Uint8Array([9]);
    },
  };
  const gateway = new VoiceGatewayCore(asr, { ...delayedTts, ready: true }, mixer());
  gateway.queueSpeech(job(gateway.epoch));
  const draining = gateway.drain();
  await new Promise((resolve) => setImmediate(resolve));
  gateway.stopAll("first_cancel");
  gateway.stopAll("second_cancel");
  gateway.cancelSpeech("job_01", "third_cancel");
  ready.resolve();
  await draining;
  const terminal = gateway.events.filter(
    (event) => event.type === "speech_state" && event.jobId === "job_01" && event.state === "cancelled",
  );
  assert.deepEqual(
    terminal.map((event) => (event.type === "speech_state" ? event.reasonCode : undefined)),
    ["first_cancel"],
  );
});

test("STOP_ALL promptly aborts active TTS and suppresses late audio", async () => {
  const ready = deferred<void>();
  let aborted = false;
  const delayedTts: TtsProvider = {
    providerId: "delayed-tts",
    modelRevision: "v1",
    async *synthesize(_job, signal) {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      await ready.promise;
      yield new Uint8Array([9]);
    },
  };
  const output = mixer();
  const gateway = new VoiceGatewayCore(asr, { ...delayedTts, ready: true }, output);
  gateway.queueSpeech(job(gateway.epoch));
  const draining = gateway.drain();
  await new Promise((resolve) => setImmediate(resolve));
  gateway.stopAll();
  assert.equal(aborted, true);
  assert.equal(output.stopped, 1);
  ready.resolve();
  await draining;
  assert.equal(output.played, 0);
  assert.equal(
    gateway.events.some((event) => event.type === "speech_state" && event.state === "cancelled"),
    true,
  );
});

test("computePcm16Rms measures signed little-endian PCM16 energy", () => {
  assert.equal(computePcm16Rms(new Uint8Array()), 0);
  assert.equal(computePcm16Rms(new Uint8Array([0, 0, 0, 0])), 0);
  assert.equal(computePcm16Rms(loudPcm([1000, 1000, 1000, 1000])), 1000);
  assert.equal(computePcm16Rms(loudPcm([-1000, 1000, -1000, 1000])), 1000);
  assert.ok(computePcm16Rms(loudPcm([0, 4000, 8000, 12000])) > DEFAULT_MIN_SPEECH_RMS);
});

test("silence PCM emits local RMS gate asr_failure without calling ASR", async () => {
  let transcribeCalls = 0;
  const countingAsr: AsrProvider = {
    providerId: "counting-asr",
    modelRevision: "counting-v1",
    async transcribe() {
      transcribeCalls++;
      return "去农场看看";
    },
  };
  const gateway = new VoiceGatewayCore(countingAsr, tts, mixer());
  const inputId = gateway.startPtt("silence_session", "input_silence_gate");
  gateway.pushPcm(new Uint8Array([0, 0, 0, 0]));
  assert.equal(await gateway.stopPtt("ptt_released", 123_456), null);
  assert.equal(transcribeCalls, 0);
  const failed = gateway.events.find(
    (event) => event.type === "capture_state" && event.state === "failed" && event.inputId === inputId,
  );
  assert.ok(failed && failed.type === "capture_state");
  assert.equal(failed.reasonCode, "asr_no_speech");
  assert.equal(failed.actualFormat?.sampleRate, 16_000);
  const failure = gateway.events.find((event) => event.type === "asr_failure" && event.inputId === inputId);
  assert.ok(failure && failure.type === "asr_failure");
  assert.equal(failure.providerId, LOCAL_RMS_GATE_PROVIDER_ID);
  assert.equal(failure.modelRevision, LOCAL_RMS_GATE_MODEL_REVISION);
  assert.equal(failure.reasonCode, "asr_no_speech");
  assert.equal(failure.timestampMs, 123_456);
  assert.equal(isVoiceGatewayEvent(failure), true);
  assert.equal(gateway.events.some((event) => event.type === "final_transcript"), false);

  gateway.startPtt("speech_session", "input_speech_gate");
  gateway.pushPcm(loudPcm());
  assert.equal(await gateway.stopPtt("ptt_released", 123_457), "去农场看看");
  assert.equal(transcribeCalls, 1);
});

test("activeSpeechJobCount tracks queued and in-flight jobs until drain settles", async () => {
  const release = deferred<void>();
  const slowTts: TtsProvider = {
    providerId: "slow-tts",
    modelRevision: "v1",
    ready: true,
    async *synthesize(_job, signal) {
      await release.promise;
      if (!signal.aborted) yield new Uint8Array([7, 0]);
    },
  };
  const gateway = new VoiceGatewayCore(asr, slowTts, mixer());
  assert.equal(gateway.activeSpeechJobCount, 0);
  assert.equal(gateway.queueSpeech(job(gateway.epoch, { jobId: "job_active" })), true);
  assert.equal(gateway.activeSpeechJobCount, 1);
  const draining = gateway.drain();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gateway.activeSpeechJobCount, 1);
  release.resolve();
  await draining;
  assert.equal(gateway.activeSpeechJobCount, 0);
});

test("capabilities expose independent captureReady and speechReady with speech readiness preserved", () => {
  const readyGateway = new VoiceGatewayCore(asr, tts, mixer());
  const ready = readyGateway.capabilities;
  assert.equal(isVoiceGatewayCapabilities(ready), true);
  assert.equal(ready.ready, true);
  assert.equal(ready.speechReady, true);
  assert.equal(ready.captureReady, false);

  const captureOnly = new VoiceGatewayCore(
    asr,
    { ...tts, ready: false },
    mixer(),
    { captureReady: true },
  );
  const captureState = captureOnly.capabilities;
  assert.equal(isVoiceGatewayCapabilities(captureState), true);
  assert.equal(captureState.ready, false);
  assert.equal(captureState.speechReady, false);
  assert.equal(captureState.captureReady, true);
  assert.equal(captureOnly.queueSpeech(job(captureOnly.epoch)), false);
  const rejected = captureOnly.events.at(-1);
  assert.equal(rejected?.type === "speech_state" ? rejected.reasonCode : undefined, "speech_not_ready");
});

test("v1 queue latency telemetry emits allowlisted IDs and timestamps only", async () => {
  const records: unknown[] = [];
  const gateway = new VoiceGatewayCore(asr, tts, mixer(), {
    onLatencyTelemetry: (record) => records.push(record),
  });
  assert.equal(gateway.queueSpeech(job(gateway.epoch, { jobId: "job_latency", sourceEventId: "event_latency" })), true);
  await gateway.drain();
  assert.equal(records.length, 1);
  const record = records[0] as Record<string, unknown>;
  assert.equal(record.inputId, "event_latency");
  assert.equal(record.speechJobId, "job_latency");
  assert.equal(record.ttsPath, "v1_queue");
  assert.equal(typeof record.ttsFirstChunkAtMs, "number");
  assert.equal(typeof record.firstAudiblePcmAtMs, "number");
  assert.ok((record.ttsFirstChunkAtMs as number) <= (record.firstAudiblePcmAtMs as number));
  for (const key of Object.keys(record)) {
    assert.ok((VOICE_LATENCY_TELEMETRY_FIELDS as readonly string[]).includes(key), key);
  }
  assert.equal(JSON.stringify(record).includes("你好"), false);
});

test("VAD sensitivity maps the speech RMS threshold around DEFAULT_MIN_SPEECH_RMS and honors env/options", async () => {
  assert.equal(minSpeechRmsForVadSensitivity(0.95), 120);
  assert.equal(minSpeechRmsForVadSensitivity(0.5), 500);
  assert.equal(minSpeechRmsForVadSensitivity(0.05), 1500);
  assert.throws(() => minSpeechRmsForVadSensitivity(0.04), /invalid_vad_sensitivity/);
  assert.throws(() => minSpeechRmsForVadSensitivity(0.96), /invalid_vad_sensitivity/);
  const previous = process.env.GAMEBUDDY_VOICE_VAD_SENSITIVITY;
  try {
    delete process.env.GAMEBUDDY_VOICE_VAD_SENSITIVITY;
    const defaultGateway = new VoiceGatewayCore(asr, tts, mixer());
    assert.equal(defaultGateway.minSpeechRms, DEFAULT_MIN_SPEECH_RMS);

    process.env.GAMEBUDDY_VOICE_VAD_SENSITIVITY = "0.95";
    const sensitive = new VoiceGatewayCore(asr, tts, mixer());
    assert.equal(sensitive.minSpeechRms, 120);
    sensitive.startPtt("vad_session", "vad_input_high");
    sensitive.pushPcm(loudPcm([300, 300, 300]));
    assert.equal(await sensitive.stopPtt(), "去农场看看");

    defaultGateway.startPtt("vad_session", "vad_input_default");
    defaultGateway.pushPcm(loudPcm([300, 300, 300]));
    assert.equal(await defaultGateway.stopPtt(), null);

    process.env.GAMEBUDDY_VOICE_VAD_SENSITIVITY = "0.05";
    const insensitive = new VoiceGatewayCore(asr, tts, mixer());
    assert.equal(insensitive.minSpeechRms, 1500);
    insensitive.startPtt("vad_session", "vad_input_low");
    insensitive.pushPcm(loudPcm([800, 800, 800]));
    assert.equal(await insensitive.stopPtt(), null);

    process.env.GAMEBUDDY_VOICE_VAD_SENSITIVITY = "not-a-number";
    assert.equal(new VoiceGatewayCore(asr, tts, mixer()).minSpeechRms, DEFAULT_MIN_SPEECH_RMS);
  } finally {
    if (previous === undefined) delete process.env.GAMEBUDDY_VOICE_VAD_SENSITIVITY;
    else process.env.GAMEBUDDY_VOICE_VAD_SENSITIVITY = previous;
  }
  assert.equal(new VoiceGatewayCore(asr, tts, mixer(), { vadSensitivity: 0.95 }).minSpeechRms, 120);
  assert.equal(new VoiceGatewayCore(asr, tts, mixer(), { minSpeechRms: 777 }).minSpeechRms, 777);
});

test("barge-in toggle cancels active speech only when enabled", async () => {
  const previous = process.env.GAMEBUDDY_VOICE_BARGE_IN_ENABLED;
  try {
    delete process.env.GAMEBUDDY_VOICE_BARGE_IN_ENABLED;
    assert.equal(new VoiceGatewayCore(asr, tts, mixer()).bargeInEnabled, true);
    process.env.GAMEBUDDY_VOICE_BARGE_IN_ENABLED = "0";
    assert.equal(new VoiceGatewayCore(asr, tts, mixer()).bargeInEnabled, false);
    process.env.GAMEBUDDY_VOICE_BARGE_IN_ENABLED = "false";
    assert.equal(new VoiceGatewayCore(asr, tts, mixer()).bargeInEnabled, false);
    process.env.GAMEBUDDY_VOICE_BARGE_IN_ENABLED = "1";
    assert.equal(new VoiceGatewayCore(asr, tts, mixer()).bargeInEnabled, true);
  } finally {
    if (previous === undefined) delete process.env.GAMEBUDDY_VOICE_BARGE_IN_ENABLED;
    else process.env.GAMEBUDDY_VOICE_BARGE_IN_ENABLED = previous;
  }

  const release = deferred<void>();
  const waitingTts: TtsProvider = {
    providerId: "waiting-tts",
    modelRevision: "v1",
    ready: true,
    async *synthesize(_job, signal) {
      await release.promise;
      if (!signal.aborted) yield new Uint8Array([9, 0]);
    },
  };
  const enabledMixer = mixer();
  const enabled = new VoiceGatewayCore(asr, waitingTts, enabledMixer, { bargeInEnabled: true });
  enabled.queueSpeech(job(enabled.epoch, { jobId: "job_barge_in" }));
  const draining = enabled.drain();
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  enabled.startPtt("barge_session", "barge_input");
  assert.equal(enabledMixer.stopped, 1);
  assert.equal(
    enabled.events.some(
      (event) =>
        event.type === "speech_state" &&
        event.jobId === "job_barge_in" &&
        event.state === "cancelled" &&
        event.reasonCode === "barge_in",
    ),
    true,
  );
  release.resolve();
  await draining;
  assert.equal(enabledMixer.played, 0);
  enabled.cancelCapture();

  const releaseKeep = deferred<void>();
  const keptTts: TtsProvider = {
    providerId: "waiting-tts",
    modelRevision: "v1",
    ready: true,
    async *synthesize(_job, signal) {
      await releaseKeep.promise;
      if (!signal.aborted) yield new Uint8Array([9, 0]);
    },
  };
  const keptMixer = mixer();
  const disabled = new VoiceGatewayCore(asr, keptTts, keptMixer, { bargeInEnabled: false });
  disabled.queueSpeech(job(disabled.epoch, { jobId: "job_keep" }));
  const keeping = disabled.drain();
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  disabled.startPtt("barge_session", "barge_input_disabled");
  assert.equal(
    disabled.events.some((event) => event.type === "speech_state" && event.state === "cancelled"),
    false,
  );
  assert.equal(keptMixer.stopped, 0);
  releaseKeep.resolve();
  await keeping;
  assert.equal(keptMixer.played, 1);
  disabled.cancelCapture();
});

test("defaultLocale applies when ptt_start omits locale and explicit locale still wins", async () => {
  const seen: string[] = [];
  const localeAsr: AsrProvider = {
    providerId: "locale-asr",
    modelRevision: "v1",
    async transcribe(_pcm, locale) {
      seen.push(locale);
      return "ok";
    },
  };
  const gateway = new VoiceGatewayCore(localeAsr, tts, mixer(), { defaultLocale: "ja-JP" });
  gateway.startPtt("locale_session", "locale_input_default");
  gateway.pushPcm(loudPcm());
  await gateway.stopPtt();
  gateway.startPtt("locale_session", "locale_input_explicit", "en-US");
  gateway.pushPcm(loudPcm());
  await gateway.stopPtt();
  assert.deepEqual(seen, ["ja-JP", "en-US"]);
});

#!/usr/bin/env node
import process from "node:process";

import { parseVoiceCliFlags } from "./voice-cli-flags.mjs";

export const REPORT_SCHEMA = "gamebuddy-voice-v1-input-bargein-gate/v1";
export const MODE_CHECK = "check";
export const MODE_LIVE = "live";
export const STATUS_PASSED = "passed";
export const STATUS_FAILED = "failed";
export const STATUS_NOT_MEASURED = "not_measured";
export const EXIT_PASSED = 0;
export const EXIT_FAILED = 1;
export const EXIT_NOT_MEASURED = 2;

export const CHECK_SILENCE_RMS_GATE = "silence_rms_gate";
export const CHECK_LOOPBACK_ENDPOINT_REJECTION = "loopback_endpoint_rejection";
export const CHECK_BARGE_IN_STOP_TERMINAL_GATE = "barge_in_stop_terminal_gate";
export const CHECK_IDS = Object.freeze([
  CHECK_SILENCE_RMS_GATE,
  CHECK_LOOPBACK_ENDPOINT_REJECTION,
  CHECK_BARGE_IN_STOP_TERMINAL_GATE,
]);

export const LOCAL_RMS_PROVIDER_ID = "local-rms-gate";
export const LOCAL_RMS_MODEL_REVISION = "rms-v1";
export const ASR_NO_SPEECH_REASON = "asr_no_speech";
export const INPUT_DEVICE_LOOPBACK_REJECTED = "input_device_loopback_rejected";

export const PCM_FORMAT = Object.freeze({
  sampleRate: 16_000,
  channels: 1,
  bitDepth: 16,
});
export const RMS_NO_SPEECH_THRESHOLD = 0.01;

export const SPEECH_STOP_NO_ACTIVE_JOB = "speech_stop_no_active_job";
export const SPEECH_STOP_UNKNOWN_AFTER_ADMISSION = "speech_stop_unknown_after_admission";
export const SPEECH_STOP_TIMEOUT = "speech_stop_timeout";
export const SPEECH_STOP_UNCONFIRMED = "speech_stop_unconfirmed";
export const SPEECH_STOP_TERMINAL_REASONS = Object.freeze({
  cancelled: "speech_stop_cancelled",
  completed: "speech_stop_completed",
  failed: "speech_stop_failed",
});
export const SPEECH_STOP_CANCEL_OUTCOMES = Object.freeze(["accepted", "no_active_job", "unknown_after_admission"]);

export const CHECK_EVIDENCE_LEVEL = "L1_deterministic_injected_adapter";
export const LIVE_EVIDENCE_LEVEL = "L4_real_environment";
export const LIVE_GATEWAY_TOKEN_ENV = "GAMEBUDDY_VOICE_TOKEN";
export const LIVE_GATEWAY_PORT_ENV = "GAMEBUDDY_VOICE_PORT";
export const LIVE_INPUT_DEVICE_ENV = "GAMEBUDDY_WINDOWS_INPUT_DEVICE";
export const LIVE_OUTPUT_DEVICE_ENV = "GAMEBUDDY_WINDOWS_OUTPUT_DEVICE";
export const LIVE_PREREQUISITE_REASONS = Object.freeze({
  platform: "live_windows_platform_required",
  gatewayToken: "live_gateway_env_missing:GAMEBUDDY_VOICE_TOKEN",
  gatewayPort: "live_gateway_env_invalid:GAMEBUDDY_VOICE_PORT",
  inputDevice: "live_input_hardware_env_missing:GAMEBUDDY_WINDOWS_INPUT_DEVICE",
  adapter: "live_adapter_unavailable",
});

export const USAGE = [
  "usage: node tools/live-run/voice/run-p0-input-and-bargein-gate.mjs --mode check|live [--json]",
  "                  [--input-device default|wavein:N] [--output-device default|waveout:N]",
  "  --mode check       deterministic injected-adapter gate (CI/local)",
  "  --mode live        machine-local L4 real-environment gate; reports not_measured when hardware/gateway env is missing",
  "  --input-device     Windows input selection override (env GAMEBUDDY_WINDOWS_INPUT_DEVICE)",
  "  --output-device    Windows output selection override (env GAMEBUDDY_WINDOWS_OUTPUT_DEVICE)",
  "  --json             emit only the JSON report",
  "exit codes: 0 passed, 1 failed, 2 not_measured or usage error",
].join("\n");

const WAV_HEADER_BYTES = 44;
const WAV_FORMAT_PCM = 1;
const SAFE_TOKEN = /^[A-Za-z0-9_.:-]{1,128}$/;
const LOCAL_RMS_EXPECTATION = Object.freeze({
  type: "asr_failure",
  providerId: LOCAL_RMS_PROVIDER_ID,
  modelRevision: LOCAL_RMS_MODEL_REVISION,
  reasonCode: ASR_NO_SPEECH_REASON,
});
const BARGE_IN_OBSERVATION_OUTCOMES = new Set(SPEECH_STOP_CANCEL_OUTCOMES);
const BARGE_IN_OBSERVATION_TERMINAL_STATES = new Set(["cancelled", "completed", "failed", "unknown_after_admission"]);

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeToken(value) {
  return typeof value === "string" && SAFE_TOKEN.test(value) ? value : null;
}

function writeAscii(bytes, offset, text) {
  for (let index = 0; index < text.length; index += 1) bytes[offset + index] = text.charCodeAt(index);
}

function readAscii(bytes, offset, length) {
  let text = "";
  for (let index = 0; index < length; index += 1) text += String.fromCharCode(bytes[offset + index]);
  return text;
}

function validateDurationMs(durationMs) {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) {
    throw new RangeError("invalid_wav_duration");
  }
}

export function createPcm16Wav(samples, { sampleRate = PCM_FORMAT.sampleRate } = {}) {
  if (sampleRate !== PCM_FORMAT.sampleRate) throw new RangeError("invalid_wav_sample_rate");
  const frameCount = samples.length;
  const dataBytes = frameCount * 2;
  const bytes = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(bytes.buffer);
  writeAscii(bytes, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(bytes, 8, "WAVE");
  writeAscii(bytes, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, WAV_FORMAT_PCM, true);
  view.setUint16(22, PCM_FORMAT.channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * PCM_FORMAT.channels * 2, true);
  view.setUint16(32, PCM_FORMAT.channels * 2, true);
  view.setUint16(34, PCM_FORMAT.bitDepth, true);
  writeAscii(bytes, 36, "data");
  view.setUint32(40, dataBytes, true);
  for (let index = 0; index < frameCount; index += 1) {
    const sample = samples[index];
    if (!Number.isInteger(sample) || sample < -32_768 || sample > 32_767) {
      throw new RangeError("invalid_pcm16_sample");
    }
    view.setInt16(WAV_HEADER_BYTES + index * 2, sample, true);
  }
  return bytes;
}

export function createSilenceWav({ durationMs = 1_000, sampleRate = PCM_FORMAT.sampleRate } = {}) {
  validateDurationMs(durationMs);
  const frameCount = Math.max(1, Math.round((sampleRate * durationMs) / 1_000));
  return createPcm16Wav(new Int16Array(frameCount), { sampleRate });
}

export function createLowNoiseWav({ durationMs = 1_000, sampleRate = PCM_FORMAT.sampleRate, amplitude = 24 } = {}) {
  validateDurationMs(durationMs);
  if (!Number.isInteger(amplitude) || amplitude < 1 || amplitude > 1_000) {
    throw new RangeError("invalid_noise_amplitude");
  }
  const frameCount = Math.max(1, Math.round((sampleRate * durationMs) / 1_000));
  const samples = new Int16Array(frameCount);
  let state = 0x9e3779b9;
  const span = 2 * amplitude + 1;
  for (let index = 0; index < frameCount; index += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    samples[index] = (state % span) - amplitude;
  }
  return createPcm16Wav(samples, { sampleRate });
}

export function measureWavRms(wavBytes) {
  if (!(wavBytes instanceof Uint8Array)) return { ok: false, reasonCode: "invalid_wav_bytes" };
  if (wavBytes.byteLength < WAV_HEADER_BYTES) return { ok: false, reasonCode: "invalid_wav_header" };
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  if (readAscii(wavBytes, 0, 4) !== "RIFF" || readAscii(wavBytes, 8, 4) !== "WAVE") {
    return { ok: false, reasonCode: "invalid_wav_header" };
  }
  if (readAscii(wavBytes, 12, 4) !== "fmt " || view.getUint32(16, true) !== 16) {
    return { ok: false, reasonCode: "invalid_wav_header" };
  }
  const audioFormat = view.getUint16(20, true);
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);
  if (
    audioFormat !== WAV_FORMAT_PCM ||
    channels !== PCM_FORMAT.channels ||
    sampleRate !== PCM_FORMAT.sampleRate ||
    bitsPerSample !== PCM_FORMAT.bitDepth
  ) {
    return { ok: false, reasonCode: "invalid_wav_format" };
  }
  if (readAscii(wavBytes, 36, 4) !== "data") return { ok: false, reasonCode: "invalid_wav_header" };
  const dataLength = view.getUint32(40, true);
  if (dataLength === 0 || dataLength % 2 !== 0 || WAV_HEADER_BYTES + dataLength !== wavBytes.byteLength) {
    return { ok: false, reasonCode: "invalid_wav_data_length" };
  }
  const frameCount = dataLength / 2;
  let sumSquares = 0;
  for (let index = 0; index < frameCount; index += 1) {
    const normalized = view.getInt16(WAV_HEADER_BYTES + index * 2, true) / 32_768;
    sumSquares += normalized * normalized;
  }
  const rms = Math.sqrt(sumSquares / frameCount);
  return {
    ok: true,
    format: Object.freeze({
      sampleRate: PCM_FORMAT.sampleRate,
      channels: PCM_FORMAT.channels,
      bitDepth: PCM_FORMAT.bitDepth,
    }),
    frameCount,
    durationMs: Number(((frameCount / sampleRate) * 1_000).toFixed(3)),
    rms,
  };
}

export function buildAsrFailureEvent({ sessionId, inputId, locale, timestampMs = 0 }) {
  return {
    type: "asr_failure",
    sessionId,
    inputId,
    locale,
    providerId: LOCAL_RMS_PROVIDER_ID,
    modelRevision: LOCAL_RMS_MODEL_REVISION,
    reasonCode: ASR_NO_SPEECH_REASON,
    timestampMs,
  };
}

export function defaultRmsScenarios() {
  return [
    { id: "silence_wav", wavBytes: createSilenceWav() },
    { id: "low_noise_wav", wavBytes: createLowNoiseWav() },
  ];
}

function projectAsrEvent(event) {
  if (!isRecord(event)) return null;
  return {
    type: safeToken(event.type) ?? "invalid",
    providerId: safeToken(event.providerId),
    modelRevision: safeToken(event.modelRevision),
    reasonCode: safeToken(event.reasonCode),
  };
}

function runRmsCase({ adapter, scenario, sessionId, locale }) {
  const analysis = measureWavRms(scenario.wavBytes);
  if (!analysis.ok) {
    return { id: scenario.id, status: STATUS_FAILED, failureCode: analysis.reasonCode };
  }
  const wav = {
    format: analysis.format,
    frameCount: analysis.frameCount,
    durationMs: analysis.durationMs,
    rms: Number(analysis.rms.toFixed(6)),
  };
  let event;
  try {
    event = adapter.runCaptureAsrGate({
      wavBytes: scenario.wavBytes,
      sessionId,
      inputId: `input_${scenario.id}`,
      locale,
    });
  } catch {
    return { id: scenario.id, status: STATUS_FAILED, wav, failureCode: "adapter_exception" };
  }
  const observed = projectAsrEvent(event);
  if (observed === null) {
    return {
      id: scenario.id,
      status: STATUS_FAILED,
      wav,
      observed: { type: "invalid" },
      failureCode: "invalid_asr_event",
    };
  }
  if (observed.type === "final_transcript") {
    return {
      id: scenario.id,
      status: STATUS_FAILED,
      wav,
      observed,
      failureCode: "final_transcript_on_silence",
    };
  }
  if (observed.type !== "asr_failure") {
    return {
      id: scenario.id,
      status: STATUS_FAILED,
      wav,
      observed,
      failureCode: "unexpected_event_type",
    };
  }
  if (observed.providerId !== LOCAL_RMS_PROVIDER_ID) {
    return {
      id: scenario.id,
      status: STATUS_FAILED,
      wav,
      observed,
      expected: LOCAL_RMS_EXPECTATION,
      failureCode: "wrong_provider_id",
    };
  }
  if (observed.modelRevision !== LOCAL_RMS_MODEL_REVISION) {
    return {
      id: scenario.id,
      status: STATUS_FAILED,
      wav,
      observed,
      expected: LOCAL_RMS_EXPECTATION,
      failureCode: "wrong_model_revision",
    };
  }
  if (observed.reasonCode !== ASR_NO_SPEECH_REASON) {
    return {
      id: scenario.id,
      status: STATUS_FAILED,
      wav,
      observed,
      expected: LOCAL_RMS_EXPECTATION,
      failureCode: "wrong_reason_code",
    };
  }
  return { id: scenario.id, status: STATUS_PASSED, wav, observed };
}

export function evaluateSilenceRmsCheck({ adapter, scenarios = defaultRmsScenarios() } = {}) {
  const sessionId = "voice_gate_check";
  const locale = "zh-CN";
  const cases = scenarios.map((scenario) => runRmsCase({ adapter, scenario, sessionId, locale }));
  const status =
    cases.length > 0 && cases.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED;
  return { id: CHECK_SILENCE_RMS_GATE, status, cases };
}

export const LOOPBACK_SCENARIOS = Object.freeze([
  Object.freeze({
    id: "explicit_loopback",
    selection: Object.freeze({ id: "wasapi:loopback-explicit", isLoopback: true }),
    expectation: "rejected",
  }),
  Object.freeze({
    id: "default_resolves_loopback",
    selection: "default",
    expectation: "rejected",
  }),
  Object.freeze({
    id: "non_loopback_mic",
    selection: "wavein:1",
    expectation: "allowed",
  }),
]);

function runLoopbackCase({ adapter, scenario, sessionId }) {
  let result;
  try {
    result = adapter.probeCaptureGate({ sessionId, selection: scenario.selection });
  } catch {
    return {
      id: scenario.id,
      expectation: scenario.expectation,
      status: STATUS_FAILED,
      failureCode: "adapter_exception",
    };
  }
  if (
    !isRecord(result) ||
    typeof result.accepted !== "boolean" ||
    !isRecord(result.resolvedEndpoint) ||
    typeof result.resolvedEndpoint.isLoopback !== "boolean"
  ) {
    return {
      id: scenario.id,
      expectation: scenario.expectation,
      status: STATUS_FAILED,
      failureCode: "invalid_capture_gate_result",
    };
  }
  const observed = {
    accepted: result.accepted,
    resolvedEndpoint: {
      id: safeToken(result.resolvedEndpoint.id) ?? "invalid",
      isLoopback: result.resolvedEndpoint.isLoopback,
    },
    reasonCode: result.reasonCode === undefined ? null : safeToken(result.reasonCode),
    asrInvoked: result.asrInvoked === true,
  };
  if (scenario.expectation === "rejected") {
    let failureCode = null;
    if (!observed.resolvedEndpoint.isLoopback) failureCode = "resolved_endpoint_not_loopback";
    else if (observed.accepted) failureCode = "loopback_accepted";
    else if (observed.reasonCode !== INPUT_DEVICE_LOOPBACK_REJECTED) failureCode = "wrong_rejection_reason";
    else if (result.asrInvoked !== false) failureCode = "loopback_reached_asr";
    return {
      id: scenario.id,
      expectation: scenario.expectation,
      status: failureCode === null ? STATUS_PASSED : STATUS_FAILED,
      ...observed,
      ...(failureCode === null ? {} : { failureCode }),
    };
  }
  let failureCode = null;
  if (observed.resolvedEndpoint.isLoopback) failureCode = "non_loopback_misclassified";
  else if (!observed.accepted) failureCode = "non_loopback_rejected";
  return {
    id: scenario.id,
    expectation: scenario.expectation,
    status: failureCode === null ? STATUS_PASSED : STATUS_FAILED,
    ...observed,
    ...(failureCode === null ? {} : { failureCode }),
  };
}

export function evaluateLoopbackRejectionCheck({ adapter, scenarios = LOOPBACK_SCENARIOS } = {}) {
  const sessionId = "voice_gate_check";
  const cases = scenarios.map((scenario) => runLoopbackCase({ adapter, scenario, sessionId }));
  const status =
    cases.length > 0 && cases.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED;
  return { id: CHECK_LOOPBACK_ENDPOINT_REJECTION, status, cases };
}

export const BARGE_IN_SCENARIOS = Object.freeze([
  Object.freeze({ id: "unknown_after_admission", expectation: "blocked" }),
  Object.freeze({ id: "stop_timeout", expectation: "blocked" }),
  Object.freeze({ id: "terminal_cancelled", expectation: "capture_allowed" }),
  Object.freeze({ id: "terminal_completed", expectation: "capture_allowed" }),
  Object.freeze({ id: "no_active_job", expectation: "capture_allowed" }),
]);

const CHECK_MODE_BARGE_IN_OBSERVATIONS = Object.freeze({
  unknown_after_admission: Object.freeze({
    activeJob: true,
    cancelOutcome: "unknown_after_admission",
    timedOut: false,
    terminalState: null,
  }),
  stop_timeout: Object.freeze({
    activeJob: true,
    cancelOutcome: "accepted",
    timedOut: true,
    terminalState: null,
  }),
  terminal_cancelled: Object.freeze({
    activeJob: true,
    cancelOutcome: "accepted",
    timedOut: false,
    terminalState: "cancelled",
  }),
  terminal_completed: Object.freeze({
    activeJob: true,
    cancelOutcome: "accepted",
    timedOut: false,
    terminalState: "completed",
  }),
  no_active_job: Object.freeze({
    activeJob: false,
    cancelOutcome: "no_active_job",
    timedOut: false,
    terminalState: null,
  }),
});

export function isBargeInStopObservation(value) {
  if (!isRecord(value)) return false;
  if (typeof value.activeJob !== "boolean") return false;
  if (typeof value.cancelOutcome !== "string" || !BARGE_IN_OBSERVATION_OUTCOMES.has(value.cancelOutcome)) {
    return false;
  }
  if (value.timedOut !== undefined && typeof value.timedOut !== "boolean") return false;
  if (
    value.terminalState !== undefined &&
    value.terminalState !== null &&
    (typeof value.terminalState !== "string" || !BARGE_IN_OBSERVATION_TERMINAL_STATES.has(value.terminalState))
  ) {
    return false;
  }
  return true;
}

function blockedBargeIn(reasonCode) {
  return { verdict: "blocked", captureStarted: false, reasonCode };
}

function allowedBargeIn(reasonCode) {
  return { verdict: "capture_allowed", captureStarted: true, reasonCode };
}

export function evaluateBargeInStopObservation(observation) {
  if (!isBargeInStopObservation(observation)) return blockedBargeIn(SPEECH_STOP_UNCONFIRMED);
  const terminalState = observation.terminalState ?? null;
  if (observation.cancelOutcome === "unknown_after_admission" || terminalState === "unknown_after_admission") {
    return blockedBargeIn(SPEECH_STOP_UNKNOWN_AFTER_ADMISSION);
  }
  if (observation.cancelOutcome === "no_active_job" || observation.activeJob === false) {
    return allowedBargeIn(SPEECH_STOP_NO_ACTIVE_JOB);
  }
  if (observation.timedOut === true) return blockedBargeIn(SPEECH_STOP_TIMEOUT);
  if (terminalState === null) return blockedBargeIn(SPEECH_STOP_UNCONFIRMED);
  if (Object.hasOwn(SPEECH_STOP_TERMINAL_REASONS, terminalState)) {
    return allowedBargeIn(SPEECH_STOP_TERMINAL_REASONS[terminalState]);
  }
  return blockedBargeIn(SPEECH_STOP_UNCONFIRMED);
}

function runBargeInCase({ adapter, scenario, sessionId }) {
  let observation;
  try {
    observation = adapter.requestBargeInStop({ sessionId, scenario: scenario.id });
  } catch {
    return {
      id: scenario.id,
      expectation: scenario.expectation,
      status: STATUS_FAILED,
      verdict: "error",
      captureStarted: false,
      failureCode: "adapter_exception",
    };
  }
  if (!isBargeInStopObservation(observation)) {
    return {
      id: scenario.id,
      expectation: scenario.expectation,
      status: STATUS_FAILED,
      verdict: "error",
      captureStarted: false,
      failureCode: "invalid_observation",
    };
  }
  const decision = evaluateBargeInStopObservation(observation);
  const passed = decision.verdict === scenario.expectation;
  return {
    id: scenario.id,
    expectation: scenario.expectation,
    status: passed ? STATUS_PASSED : STATUS_FAILED,
    verdict: decision.verdict,
    captureStarted: decision.captureStarted,
    reasonCode: decision.reasonCode,
    ...(passed
      ? {}
      : {
          failureCode: scenario.expectation === "blocked" ? "capture_not_blocked" : "capture_not_allowed",
        }),
  };
}

export function evaluateBargeInStopTerminalCheck({ adapter, scenarios = BARGE_IN_SCENARIOS } = {}) {
  const sessionId = "voice_gate_check";
  const cases = scenarios.map((scenario) => runBargeInCase({ adapter, scenario, sessionId }));
  const status =
    cases.length > 0 && cases.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED;
  return { id: CHECK_BARGE_IN_STOP_TERMINAL_GATE, status, cases };
}

function resolveCheckModeEndpoint(selection) {
  if (selection === "default") return { id: "wasapi:stereo-mix-default", isLoopback: true };
  if (selection === "wavein:1") return { id: "wavein:1", isLoopback: false };
  if (isRecord(selection) && typeof selection.id === "string" && typeof selection.isLoopback === "boolean") {
    return { id: selection.id, isLoopback: selection.isLoopback };
  }
  throw new Error("unknown_input_selection");
}

export function createCheckModeAdapter() {
  return Object.freeze({
    runCaptureAsrGate({ wavBytes, sessionId, inputId, locale }) {
      const analysis = measureWavRms(wavBytes);
      if (!analysis.ok) throw new Error(analysis.reasonCode);
      if (analysis.rms < RMS_NO_SPEECH_THRESHOLD) {
        return buildAsrFailureEvent({ sessionId, inputId, locale, timestampMs: 0 });
      }
      return {
        type: "final_transcript",
        sessionId,
        sourceEventId: `source_${inputId}`,
        inputId,
        text: "synthetic_speech",
        locale,
        providerId: "fake-asr",
        modelRevision: "fake-v1",
        timestampMs: 0,
        actualFormat: { sampleRate: PCM_FORMAT.sampleRate, channels: PCM_FORMAT.channels, encoding: "pcm_s16le" },
      };
    },
    probeCaptureGate({ selection }) {
      const resolvedEndpoint = resolveCheckModeEndpoint(selection);
      if (resolvedEndpoint.isLoopback) {
        return {
          resolvedEndpoint,
          accepted: false,
          reasonCode: INPUT_DEVICE_LOOPBACK_REJECTED,
          asrInvoked: false,
        };
      }
      return { resolvedEndpoint, accepted: true, asrInvoked: false };
    },
    requestBargeInStop({ scenario }) {
      const observation = CHECK_MODE_BARGE_IN_OBSERVATIONS[scenario];
      if (observation === undefined) throw new Error("unknown_barge_in_scenario");
      return observation;
    },
  });
}

export function probeLivePrerequisites({ platform = process.platform, env = process.env } = {}) {
  if (platform !== "win32") {
    return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.platform };
  }
  const source = isRecord(env) ? env : {};
  const token = source[LIVE_GATEWAY_TOKEN_ENV];
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{16,256}$/.test(token)) {
    return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.gatewayToken };
  }
  const rawPort = source[LIVE_GATEWAY_PORT_ENV];
  if (rawPort !== undefined && rawPort !== "") {
    if (typeof rawPort !== "string" || !/^[0-9]{1,5}$/.test(rawPort)) {
      return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.gatewayPort };
    }
    const port = Number.parseInt(rawPort, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.gatewayPort };
    }
  }
  const inputDevice = source[LIVE_INPUT_DEVICE_ENV];
  if (typeof inputDevice !== "string" || !/^(?:default|wavein:[0-9]{1,4})$/.test(inputDevice)) {
    return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.inputDevice };
  }
  return { ready: true, reasonCode: null };
}

function runChecks(adapter) {
  return [
    evaluateSilenceRmsCheck({ adapter }),
    evaluateLoopbackRejectionCheck({ adapter }),
    evaluateBargeInStopTerminalCheck({ adapter }),
  ];
}

function statusFromChecks(checks) {
  return checks.length > 0 && checks.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED;
}

function buildReport({ mode, status, checks, reasonCode }) {
  const report = {
    schema: REPORT_SCHEMA,
    mode,
    evidenceLevel: mode === MODE_LIVE ? LIVE_EVIDENCE_LEVEL : CHECK_EVIDENCE_LEVEL,
    status,
    checks,
  };
  if (reasonCode !== undefined) report.reasonCode = reasonCode;
  return report;
}

function buildNotMeasuredReport(reasonCode) {
  const checks = CHECK_IDS.map((id) => ({ id, status: STATUS_NOT_MEASURED, reasonCode }));
  return buildReport({ mode: MODE_LIVE, status: STATUS_NOT_MEASURED, checks, reasonCode });
}

const VOICE_DIST_BASE = new URL("../../../packages/voice/dist/", import.meta.url);
const HOST_DIST_BASE = new URL("../../../host/dist-test/", import.meta.url);
const LIVE_WAV_DATA_OFFSET = WAV_HEADER_BYTES;
const LIVE_PCM_FRAME_BYTES = 640;
const LIVE_BARGE_IN_SESSION = "voice_live_barge_in";
const LIVE_BARGE_IN_GUARDS = Object.freeze({
  unknown_after_admission: Object.freeze({
    activeJob: true,
    cancelOutcome: "unknown_after_admission",
    timedOut: false,
    terminalState: null,
  }),
  stop_timeout: Object.freeze({
    activeJob: true,
    cancelOutcome: "accepted",
    timedOut: true,
    terminalState: null,
  }),
});

function distModuleUrl(base, name) {
  return new URL(name, base).href;
}

function delayMs(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

function parseLiveAdapterOptions(env) {
  const source = isRecord(env) ? env : {};
  const token = source[LIVE_GATEWAY_TOKEN_ENV];
  const rawPort = source[LIVE_GATEWAY_PORT_ENV];
  const port = typeof rawPort === "string" && rawPort !== "" ? Number.parseInt(rawPort, 10) : 0;
  const inputDevice = source[LIVE_INPUT_DEVICE_ENV];
  const rawOutput = source[LIVE_OUTPUT_DEVICE_ENV];
  const outputDevice = typeof rawOutput === "string" && rawOutput.trim() !== "" ? rawOutput.trim() : "default";
  return { token, port, inputDevice, outputDevice };
}

async function rawGatewayRequest({ port, token, protocol, type, payload }) {
  const { createConnection } = await import("node:net");
  const {
    createBoundedUtf8NdjsonDecoder,
    encodeVoiceGatewayMessage,
    parseVoiceGatewayResponse,
    VOICE_PROTOCOL_VERSION,
    MAX_NDJSON_FRAME_BYTES,
  } = protocol;
  const helloId = "live_gate_raw_hello";
  const requestId = "live_gate_raw_request";
  return await new Promise((resolvePromise, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const framer = createBoundedUtf8NdjsonDecoder({
      maxRecordBytes: MAX_NDJSON_FRAME_BYTES,
      maxBufferedBytes: MAX_NDJSON_FRAME_BYTES,
    });
    let stage = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };
    socket.on("error", fail);
    socket.on("close", () => {
      if (!settled) fail(new Error("gateway_socket_closed"));
    });
    socket.on("connect", () => {
      socket.write(
        encodeVoiceGatewayMessage({
          type: "hello",
          requestId: helloId,
          token,
          protocolVersion: VOICE_PROTOCOL_VERSION,
        }),
      );
    });
    socket.on("data", (chunk) => {
      let frames;
      try {
        frames = framer.push(chunk);
      } catch {
        fail(new Error("invalid_gateway_frame"));
        return;
      }
      for (const line of frames) {
        const response = parseVoiceGatewayResponse(line);
        if (response === null) {
          fail(new Error("invalid_gateway_response"));
          return;
        }
        if (response.requestId !== helloId && response.requestId !== requestId) {
          fail(new Error("unexpected_gateway_response"));
          return;
        }
        if (stage === 0) {
          if (response.type !== "hello_ack") {
            fail(new Error("gateway_authentication_failed"));
            return;
          }
          stage = 1;
          socket.write(encodeVoiceGatewayMessage({ type, requestId, ...payload }));
          continue;
        }
        if (settled) return;
        settled = true;
        socket.end();
        resolvePromise(response);
      }
    });
  });
}

async function runLiveBargeInScenarios({ gateway, token, clientModule, protocol }) {
  const { LocalVoiceGatewayClient } = clientModule;
  const client = await LocalVoiceGatewayClient.connect({ host: "127.0.0.1", port: gateway.port, token });
  try {
    await client.health();
    await client.bootstrapSession(LIVE_BARGE_IN_SESSION);
    const states = [];
    const offState = client.onSpeechState((state) => states.push(state));
    const sessionId = LIVE_BARGE_IN_SESSION;
    const audioAdmission = client.createAudioEpochAdmission();
    const enqueue = async (jobId, text) => {
      const hostBinding = Object.freeze({ kind: "live_gateway_host" });
      const audioBinding = audioAdmission.capture();
      const admission = Object.freeze({
        hostBinding,
        assertHostCurrent(binding) {
          if (binding !== hostBinding) throw new Error("stale_host_admission");
        },
        audioBinding,
        assertAudioCurrent(binding) {
          audioAdmission.assertCurrent(binding);
        },
      });
      const expression = {
        expressionId: jobId,
        sessionId,
        sourceEventId: `event_${jobId}`,
        text,
        locale: "zh-CN",
        voiceProfile: "companion.default",
        epoch: client.epoch,
        expiresAtMs: Date.now() + 60_000,
      };
      await client.enqueue(expression, admission);
    };
    const pollUntil = async (predicate, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await client.pollEvents(sessionId);
        if (predicate()) return true;
        await delayMs(10);
      }
      return false;
    };
    const observations = new Map(Object.entries(LIVE_BARGE_IN_GUARDS));

    // Run natural completion first on the still-open resident mixer.
    const completedJobId = "live_complete_job";
    await enqueue(completedJobId, "synthetic complete");
    const completedSeen = await pollUntil(
      () => states.some((entry) => entry.jobId === completedJobId && entry.state === "completed"),
      5_000,
    );
    if (!completedSeen) throw new Error("live_completed_terminal_timeout");
    if (client.activeSpeechJobCount !== 0) throw new Error("live_completed_active_job_not_drained");
    const cancelAfterCompleted = await rawGatewayRequest({
      port: gateway.port,
      token,
      protocol,
      type: "speech_cancel",
      payload: { jobId: completedJobId, reasonCode: "speech_stop_for_capture" },
    });
    observations.set("terminal_completed", {
      activeJob: true,
      cancelOutcome:
        cancelAfterCompleted.type === "accepted" && cancelAfterCompleted.value === true
          ? "accepted"
          : "unknown_after_admission",
      timedOut: false,
      terminalState: "completed",
    });

    const cancelledJobId = "live_cancel_job";
    await enqueue(cancelledJobId, "synthetic cancel");
    const startedSeen = await pollUntil(
      () => states.some((entry) => entry.jobId === cancelledJobId && entry.state === "started"),
      2_000,
    );
    if (!startedSeen) throw new Error("live_cancel_started_timeout");
    const quiet = await client.waitForSpeechQuietBeforeCapture({ timeoutMs: 4_000 });
    const terminal = states.find(
      (entry) => entry.jobId === cancelledJobId && (entry.state === "cancelled" || entry.state === "completed"),
    );
    const cleanCase = quiet.ok === true && client.activeSpeechJobCount === 0;
    observations.set("terminal_cancelled", {
      activeJob: true,
      cancelOutcome: quiet.reason === "speech_stop_unknown_after_admission" ? "unknown_after_admission" : "accepted",
      timedOut: quiet.reason === "speech_stop_timeout" || !cleanCase,
      terminalState: terminal === undefined ? null : terminal.state,
    });

    const idleQuiet = await client.waitForSpeechQuietBeforeCapture({ timeoutMs: 500 });
    observations.set("no_active_job", {
      activeJob: false,
      cancelOutcome: idleQuiet.ok === true && idleQuiet.reason === "no_active_job" ? "no_active_job" : "accepted",
      timedOut: idleQuiet.reason === "speech_stop_timeout",
      terminalState: null,
    });
    offState();
    return observations;
  } finally {
    client.close();
  }
}

export async function createLiveGatewayAdapter({ token, port = 0, inputDevice, outputDevice = "default" } = {}) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{16,256}$/.test(token))
    throw new Error("invalid_voice_gateway_token");
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("invalid_voice_gateway_port");
  if (
    inputDevice !== undefined &&
    (typeof inputDevice !== "string" || !/^(?:default|wavein:[0-9]{1,4})$/.test(inputDevice))
  ) {
    throw new Error("invalid_windows_input_device");
  }
  if (typeof outputDevice !== "string" || outputDevice.length === 0) throw new Error("invalid_windows_output_device");

  const [gatewayModule, serverModule, captureModule, audioModule, synthModule, clientModule, protocolModule] =
    await Promise.all([
      import(distModuleUrl(VOICE_DIST_BASE, "gateway.js")),
      import(distModuleUrl(VOICE_DIST_BASE, "server.js")),
      import(distModuleUrl(VOICE_DIST_BASE, "windows-capture.js")),
      import(distModuleUrl(VOICE_DIST_BASE, "streaming-windows-audio.js")),
      import(distModuleUrl(VOICE_DIST_BASE, "synth-audio.js")),
      import(distModuleUrl(HOST_DIST_BASE, "voice-gateway-client.js")),
      import(new URL("../../../packages/voice-protocol/dist/index.js", import.meta.url).href),
    ]);
  const { VoiceGatewayCore, REQUIRED_PCM_FORMAT } = gatewayModule;
  const { startVoiceGateway } = serverModule;
  const { listWindowsInputDevices, probeWindowsInput, rejectLoopbackCapture } = captureModule;
  const { createStreamingWindowsAudioMixer } = audioModule;
  const { synthSpeechLikePcm16 } = synthModule;

  const mixer = await createStreamingWindowsAudioMixer(outputDevice);
  if (mixer.ready !== true) {
    const reason = mixer.failureReason ?? "audio_output_unavailable";
    try {
      await mixer.close();
    } catch {}
    throw new Error(reason);
  }
  let asrCallCount = 0;
  const asr = {
    providerId: "live-gateway-asr-guard",
    modelRevision: "guard-v1",
    async transcribe(_pcm16, _locale, signal) {
      asrCallCount += 1;
      if (signal?.aborted) throw new Error("asr_cancelled");
      throw new Error("asr_unexpected_invocation");
    },
  };
  const tts = {
    providerId: "synth-tts",
    modelRevision: "synth-v1",
    ready: true,
    capabilities: Object.freeze({ perUtteranceDirection: false }),
    supportsVoiceProfile: (profile) => typeof profile === "string" && profile.length > 0,
    async *synthesize(job, signal) {
      const long = String(job.jobId).includes("cancel");
      const seconds = long ? 2.4 : 0.18;
      const pcm = synthSpeechLikePcm16(seconds, { amplitude: 6_000 });
      for (let offset = 0; offset < pcm.byteLength; offset += LIVE_PCM_FRAME_BYTES) {
        if (signal.aborted) return;
        yield pcm.subarray(offset, Math.min(pcm.byteLength, offset + LIVE_PCM_FRAME_BYTES));
        if (long) await delayMs(12);
      }
    },
  };
  const core = new VoiceGatewayCore(asr, tts, mixer, { captureReady: false });
  let gateway;
  try {
    gateway = await startVoiceGateway({ host: "127.0.0.1", port, token, core });
  } catch (error) {
    try {
      await mixer.close();
    } catch {}
    throw error;
  }

  let devicesPromise;
  const loadDevices = () => {
    devicesPromise ??= listWindowsInputDevices();
    return devicesPromise;
  };
  let bargeInPromise;
  const ensureBargeIn = () => {
    bargeInPromise ??= runLiveBargeInScenarios({ gateway, token, clientModule, protocol: protocolModule });
    return bargeInPromise;
  };
  const selectedDevice = inputDevice === undefined ? "default" : inputDevice;

  return Object.freeze({
    async runCaptureAsrGate({ wavBytes, sessionId, inputId, locale }) {
      if (!(wavBytes instanceof Uint8Array) || wavBytes.byteLength <= LIVE_WAV_DATA_OFFSET) {
        throw new Error("invalid_wav_bytes");
      }
      const before = asrCallCount;
      const pcm = wavBytes.subarray(LIVE_WAV_DATA_OFFSET);
      core.startPtt(sessionId, inputId, locale);
      for (let offset = 0; offset < pcm.byteLength; offset += LIVE_PCM_FRAME_BYTES) {
        core.pushPcm(
          pcm.subarray(offset, Math.min(pcm.byteLength, offset + LIVE_PCM_FRAME_BYTES)),
          REQUIRED_PCM_FORMAT,
        );
      }
      await core.stopPtt("ptt_released", Date.now());
      if (asrCallCount !== before) throw new Error("asr_invoked_on_silence");
      const event = [...core.events]
        .reverse()
        .find((entry) => entry.type === "asr_failure" && entry.inputId === inputId);
      if (event === undefined) throw new Error("missing_asr_failure_event");
      return event;
    },
    async probeCaptureGate({ selection }) {
      const devices = await loadDevices();
      if (isRecord(selection) && selection.isLoopback === true) {
        const endpoint = { id: selection.id, name: "explicit loopback", isLoopback: true };
        let reasonCode = INPUT_DEVICE_LOOPBACK_REJECTED;
        try {
          rejectLoopbackCapture(endpoint);
          reasonCode = null;
        } catch (error) {
          reasonCode = error instanceof Error ? error.message : INPUT_DEVICE_LOOPBACK_REJECTED;
        }
        return {
          resolvedEndpoint: { id: endpoint.id, isLoopback: true },
          accepted: reasonCode === null,
          reasonCode,
          asrInvoked: false,
        };
      }
      if (selection === "default") {
        const loopback = devices.find((device) => device.isLoopback === true) ?? {
          id: "wavein:default-loopback",
          name: "resolved loopback invariant",
          isLoopback: true,
        };
        const endpoint = { id: loopback.id, name: loopback.name, isLoopback: true };
        let rejected = false;
        try {
          rejectLoopbackCapture(endpoint);
        } catch {
          rejected = true;
        }
        return {
          resolvedEndpoint: { id: endpoint.id, isLoopback: true },
          accepted: !rejected,
          reasonCode: rejected ? INPUT_DEVICE_LOOPBACK_REJECTED : null,
          asrInvoked: false,
        };
      }
      const selected =
        selectedDevice === "default"
          ? devices.find((device) => device.isLoopback !== true)
          : devices.find((device) => device.id === selectedDevice);
      if (selected === undefined) throw new Error("windows_input_device_selected_missing");
      const probe = await probeWindowsInput(selected.id);
      return {
        resolvedEndpoint: {
          id: probe.resolvedDevice.id,
          isLoopback: probe.resolvedDevice.isLoopback === true,
        },
        accepted: true,
        asrInvoked: false,
      };
    },
    async requestBargeInStop({ scenario }) {
      if (
        !Object.hasOwn(LIVE_BARGE_IN_GUARDS, scenario) &&
        !["terminal_cancelled", "terminal_completed", "no_active_job"].includes(scenario)
      ) {
        throw new Error("unknown_barge_in_scenario");
      }
      const observations = await ensureBargeIn();
      return observations.get(scenario);
    },
    async close() {
      try {
        await gateway.close();
      } finally {
        try {
          await mixer.close();
        } catch {}
      }
    },
  });
}

async function resolveLiveAdapterObservations(adapter) {
  const sessionId = "voice_gate_check";
  const locale = "zh-CN";
  const rms = [];
  for (const scenario of defaultRmsScenarios()) {
    try {
      rms.push({
        value: await adapter.runCaptureAsrGate({
          wavBytes: scenario.wavBytes,
          sessionId,
          inputId: `input_${scenario.id}`,
          locale,
        }),
      });
    } catch (error) {
      rms.push({ error });
    }
  }
  const probes = [];
  for (const scenario of LOOPBACK_SCENARIOS) {
    try {
      probes.push({ value: await adapter.probeCaptureGate({ sessionId, selection: scenario.selection }) });
    } catch (error) {
      probes.push({ error });
    }
  }
  const bargeIn = new Map();
  for (const scenario of BARGE_IN_SCENARIOS) {
    try {
      bargeIn.set(scenario.id, { value: await adapter.requestBargeInStop({ sessionId, scenario: scenario.id }) });
    } catch (error) {
      bargeIn.set(scenario.id, { error });
    }
  }
  return {
    runCaptureAsrGate() {
      const next = rms.shift();
      if (next === undefined) throw new Error("adapter_exception");
      if (next.error !== undefined) throw next.error;
      return next.value;
    },
    probeCaptureGate() {
      const next = probes.shift();
      if (next === undefined) throw new Error("adapter_exception");
      if (next.error !== undefined) throw next.error;
      return next.value;
    },
    requestBargeInStop({ scenario }) {
      const next = bargeIn.get(scenario);
      if (next === undefined) throw new Error("unknown_barge_in_scenario");
      if (next.error !== undefined) throw next.error;
      return next.value;
    },
  };
}

export async function runInputAndBargeInGateLive({
  env = process.env,
  platform = process.platform,
  createAdapter = createLiveGatewayAdapter,
} = {}) {
  const prerequisites = probeLivePrerequisites({ platform, env });
  if (!prerequisites.ready) return buildNotMeasuredReport(prerequisites.reasonCode);
  if (typeof createAdapter !== "function") return buildNotMeasuredReport(LIVE_PREREQUISITE_REASONS.adapter);
  const adapter = await createAdapter(parseLiveAdapterOptions(env));
  if (adapter === null || typeof adapter !== "object") return buildNotMeasuredReport(LIVE_PREREQUISITE_REASONS.adapter);
  try {
    const facade = await resolveLiveAdapterObservations(adapter);
    const checks = runChecks(facade);
    return buildReport({ mode: MODE_LIVE, status: statusFromChecks(checks), checks });
  } finally {
    if (typeof adapter.close === "function") await adapter.close();
  }
}

export function runInputAndBargeInGate({
  mode = MODE_CHECK,
  adapter,
  env = process.env,
  platform = process.platform,
} = {}) {
  if (mode !== MODE_CHECK && mode !== MODE_LIVE) throw new Error("invalid_gate_mode");
  if (mode === MODE_LIVE) {
    const prerequisites = probeLivePrerequisites({ platform, env });
    if (!prerequisites.ready) return buildNotMeasuredReport(prerequisites.reasonCode);
    if (adapter === undefined) return buildNotMeasuredReport(LIVE_PREREQUISITE_REASONS.adapter);
    const checks = runChecks(adapter);
    return buildReport({ mode, status: statusFromChecks(checks), checks });
  }
  const checks = runChecks(adapter ?? createCheckModeAdapter());
  return buildReport({ mode, status: statusFromChecks(checks), checks });
}

export function formatReportText(report) {
  const lines = [
    `p0-input-and-bargein-gate schema=${report.schema} mode=${report.mode} evidence=${report.evidenceLevel} status=${report.status}`,
  ];
  if (report.reasonCode !== undefined) lines.push(`reason=${report.reasonCode}`);
  for (const check of report.checks) {
    const reason = check.reasonCode === undefined ? "" : ` reason=${check.reasonCode}`;
    lines.push(`check ${check.id} status=${check.status}${reason}`);
  }
  return lines.join("\n");
}

export function parseCliArgs(argv) {
  const outcome = parseVoiceCliFlags(argv, {
    flags: { "--json": "json" },
    options: {
      "--mode": { key: "mode", missingError: "missing_mode" },
      "--input-device": {
        key: "inputDevice",
        validate: (v) =>
          v === undefined || !/^(?:default|wavein:[0-9]{1,4})$/.test(v) ? "invalid_input_device" : null,
      },
      "--output-device": {
        key: "outputDevice",
        validate: (v) =>
          v === undefined || !/^(?:default|waveout:[0-9]{1,4})$/.test(v) ? "invalid_output_device" : null,
      },
    },
  });
  if (!outcome.ok) return outcome;
  const { mode = null, json = false, inputDevice, outputDevice } = outcome.values;
  if (mode !== MODE_CHECK && mode !== MODE_LIVE) return { error: "invalid_mode" };
  const parsed = { mode, json };
  if (inputDevice !== undefined) parsed.inputDevice = inputDevice;
  if (outputDevice !== undefined) parsed.outputDevice = outputDevice;
  return parsed;
}

function safeErrorReason(error) {
  const message = error instanceof Error ? error.message : "";
  return /^[A-Za-z0-9_.:-]{1,96}$/.test(message) ? message : "internal_error";
}

export async function runCliAsync(
  argv,
  {
    stdout = process.stdout,
    stderr = process.stderr,
    env = process.env,
    platform = process.platform,
    createAdapter,
  } = {},
) {
  const parsed = parseCliArgs(argv);
  if (parsed.help || parsed.error !== undefined || parsed.mode === MODE_CHECK) {
    return runCli(argv, { stdout, stderr, env, platform });
  }
  const resolvedEnv = { ...env };
  if (parsed.inputDevice !== undefined) resolvedEnv[LIVE_INPUT_DEVICE_ENV] = parsed.inputDevice;
  if (parsed.outputDevice !== undefined) resolvedEnv[LIVE_OUTPUT_DEVICE_ENV] = parsed.outputDevice;
  const prerequisites = probeLivePrerequisites({ platform, env: resolvedEnv });
  if (!prerequisites.ready) return runCli(argv, { stdout, stderr, env: resolvedEnv, platform });
  let report;
  try {
    report = await runInputAndBargeInGateLive({
      env: resolvedEnv,
      platform,
      ...(createAdapter === undefined ? {} : { createAdapter }),
    });
  } catch (error) {
    stderr.write(`run-p0-input-and-bargein-gate: ${safeErrorReason(error)}\n`);
    return EXIT_FAILED;
  }
  stdout.write(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReportText(report)}\n`);
  if (report.status === STATUS_PASSED) return EXIT_PASSED;
  if (report.status === STATUS_FAILED) return EXIT_FAILED;
  return EXIT_NOT_MEASURED;
}

export function runCli(
  argv,
  { stdout = process.stdout, stderr = process.stderr, env = process.env, platform = process.platform } = {},
) {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    stdout.write(`${USAGE}\n`);
    return EXIT_PASSED;
  }
  if (parsed.error !== undefined) {
    stderr.write(`run-p0-input-and-bargein-gate: ${parsed.error}\n${USAGE}\n`);
    return EXIT_NOT_MEASURED;
  }
  let report;
  try {
    report = runInputAndBargeInGate({ mode: parsed.mode, env, platform });
  } catch (error) {
    stderr.write(`run-p0-input-and-bargein-gate: ${safeErrorReason(error)}\n`);
    return EXIT_FAILED;
  }
  stdout.write(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReportText(report)}\n`);
  if (report.status === STATUS_PASSED) return EXIT_PASSED;
  if (report.status === STATUS_FAILED) return EXIT_FAILED;
  return EXIT_NOT_MEASURED;
}

if (import.meta.main) {
  process.exitCode = await runCliAsync(process.argv.slice(2));
}

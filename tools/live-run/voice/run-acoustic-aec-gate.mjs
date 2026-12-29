#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";

import { parseVoiceCliFlags } from "./voice-cli-flags.mjs";

import {
  CALIBRATION_REASONS,
  FIXED_UTTERANCES,
  MIN_CALIBRATION_ROUNDS,
  PCM_SPEC,
  PLAYBACK_MODES,
  QUALIFIED_PLAYBACK_MODE,
  WASAPI_CAPTURE_LEAD_MS,
  WASAPI_CAPTURE_TAIL_MS,
  WASAPI_LOOPBACK_SCHEMA,
  WASAPI_TOOL_ENV,
  WASAPI_TOOL_OUTPUT_LIMIT_BYTES,
  WASAPI_TOOL_RELATIVE_PATHS,
  createWasapiCalibrationAdapter,
  extractPlaybackWindowPcm,
  isRecord,
  parseWasapiLoopbackProbeOutput,
  parseWasapiLoopbackRecordSummary,
  parseWasapiLoopbackWav,
  probeWasapiCalibrationPrerequisites,
  resolveWasapiLoopbackToolPath,
  safeToken,
} from "./wasapi-calibration-adapter.mjs";
import {
  createWebview2CalibrationAdapter,
  probeWebview2CalibrationPrerequisites,
  WEBVIEW2_CALIBRATION_REASONS,
} from "./webview2-calibration-adapter.mjs";

export {
  CALIBRATION_REASONS,
  FIXED_UTTERANCES,
  MIN_CALIBRATION_ROUNDS,
  PCM_SPEC,
  PLAYBACK_MODES,
  QUALIFIED_PLAYBACK_MODE,
  WASAPI_CAPTURE_LEAD_MS,
  WASAPI_CAPTURE_TAIL_MS,
  WASAPI_LOOPBACK_SCHEMA,
  WASAPI_TOOL_ENV,
  WASAPI_TOOL_OUTPUT_LIMIT_BYTES,
  WASAPI_TOOL_RELATIVE_PATHS,
  createWasapiCalibrationAdapter,
  extractPlaybackWindowPcm,
  parseWasapiLoopbackProbeOutput,
  parseWasapiLoopbackRecordSummary,
  parseWasapiLoopbackWav,
  probeWasapiCalibrationPrerequisites,
  resolveWasapiLoopbackToolPath,
  createWebview2CalibrationAdapter,
  probeWebview2CalibrationPrerequisites,
  WEBVIEW2_CALIBRATION_REASONS,
};

export const PLAYBACK_MODE_SELECTIONS = Object.freeze({
  AUTO: "auto",
  WINMM: "winmm",
  WEBVIEW2: "webview2",
});

export const REPORT_SCHEMA = "gamebuddy-voice-v2-acoustic-aec-gate/v1";
export const MODE_CHECK = "check";
export const MODE_CALIBRATE = "calibrate";
export const STATUS_PASSED = "passed";
export const STATUS_FAILED = "failed";
export const STATUS_NOT_MEASURED = "not_measured";
export const EXIT_PASSED = 0;
export const EXIT_FAILED = 1;
export const EXIT_NOT_MEASURED = 2;

export const CHECK_EVIDENCE_LEVEL = "L1_deterministic_contract";
export const CALIBRATE_EVIDENCE_LEVEL = "L4_real_environment_wasapi_loopback";

export const CLIPPING_SATURATION = 32_767;
export const ERLE_CAP_DB = 120;

export const THRESHOLDS = Object.freeze({
  clippingCountMax: 0,
  durationRatioMin: 0.95,
  durationRatioMax: 1.05,
  playbackCerMax: 0.15,
  erleMinDb: 15,
  doubleTalkCerMax: 0.2,
});

export const FALSE_BARGEIN_CALIBRATION_MARGIN = 0.04;

export const CHECK_PLAYBACK = "playback_output_validation";
export const CHECK_AEC = "aec_erle_and_double_talk";
export const CHECK_FALSE_BARGEIN = "false_bargein_baseline_freeze";
export const CHECK_WINMM = "winmm_mutual_exclusion";
export const CHECK_IDS = Object.freeze([CHECK_PLAYBACK, CHECK_AEC, CHECK_FALSE_BARGEIN, CHECK_WINMM]);

export const DETERMINISTIC_FROZEN_THRESHOLD = Object.freeze({
  frozen: true,
  calibrationId: "wave_2_5_a_baseline_contract_fixture",
  calibratedRounds: MIN_CALIBRATION_ROUNDS,
  observedBaselineRate: 0.04,
  falseBargeinRateMax: 0.08,
});

export const USAGE = [
  "usage: node tools/live-run/voice/run-acoustic-aec-gate.mjs --mode check|calibrate [--json] [--out <path>] [--playback-mode auto|winmm|webview2]",
  "  --mode check       deterministic digital PCM/CER/ERLE/false-bargein/WinMM-exclusion self-check",
  "  --mode calibrate   machine-local WASAPI loopback baseline calibration; reports not_measured without capture hardware",
  "  --playback-mode    calibration playback backend: auto, winmm, or webview2 (same-origin AudioContext + getUserMedia)",
  "  --out <path>       write the JSON report to <path>",
  "  --json             emit only the JSON report",
  "  WinMM playback mode can never be marked as an AEC pass; only same-origin WebView2 AudioContext playback qualifies.",
  "exit codes: 0 passed, 1 failed, 2 not_measured or usage error",
].join("\n");

function roundFixed(value, digits = 3) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function failedResult(failureCodes, extra = {}) {
  return { status: STATUS_FAILED, ok: false, failureCodes: [...new Set(failureCodes)], ...extra };
}

function passedResult(extra = {}) {
  return { status: STATUS_PASSED, ok: true, failureCodes: [], ...extra };
}

export function isPcmSpec(value) {
  return (
    isRecord(value) &&
    Object.keys(value).length === 3 &&
    value.sampleRate === PCM_SPEC.sampleRate &&
    value.channels === PCM_SPEC.channels &&
    value.encoding === PCM_SPEC.encoding
  );
}

export function encodePcm16Mono16k(samples) {
  if (!samples || typeof samples.length !== "number" || samples.length === 0) {
    throw new RangeError("invalid_pcm_samples");
  }
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    if (!Number.isInteger(sample) || sample < -32_768 || sample > 32_767) {
      throw new RangeError("invalid_pcm16_sample");
    }
    view.setInt16(index * 2, sample, true);
  }
  return bytes;
}

export function decodePcm16Mono16k(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("invalid_pcm_bytes");
  if (bytes.byteLength === 0) throw new RangeError("pcm_empty");
  if (bytes.byteLength % 2 !== 0) throw new RangeError("pcm_odd_length");
  const frameCount = bytes.byteLength / 2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Int16Array(frameCount);
  for (let index = 0; index < frameCount; index += 1) {
    samples[index] = view.getInt16(index * 2, true);
  }
  return samples;
}

export function synthesizePcm16Tone({ durationMs = 1_000, amplitude = 12_000, frequencyHz = 440 } = {}) {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) {
    throw new RangeError("invalid_tone_duration");
  }
  if (!Number.isInteger(amplitude) || amplitude < 1 || amplitude > 32_767) {
    throw new RangeError("invalid_tone_amplitude");
  }
  if (typeof frequencyHz !== "number" || !Number.isFinite(frequencyHz) || frequencyHz <= 0) {
    throw new RangeError("invalid_tone_frequency");
  }
  const frameCount = Math.max(1, Math.round((PCM_SPEC.sampleRate * durationMs) / 1_000));
  const samples = new Int16Array(frameCount);
  for (let index = 0; index < frameCount; index += 1) {
    samples[index] = Math.round(amplitude * Math.sin((2 * Math.PI * frequencyHz * index) / PCM_SPEC.sampleRate));
  }
  return encodePcm16Mono16k(samples);
}

export function scalePcm16(bytes, gain) {
  if (typeof gain !== "number" || !Number.isFinite(gain) || gain < 0) throw new RangeError("invalid_pcm_gain");
  const samples = decodePcm16Mono16k(bytes);
  const scaled = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.round(samples[index] * gain);
    scaled[index] = Math.max(-32_768, Math.min(32_767, value));
  }
  return encodePcm16Mono16k(scaled);
}

export function clipPcm16At(bytes, sampleIndex, value = CLIPPING_SATURATION) {
  if (!Number.isInteger(sampleIndex) || sampleIndex < 0) throw new RangeError("invalid_clip_index");
  if (!Number.isInteger(value) || value < -32_768 || value > 32_767) throw new RangeError("invalid_clip_value");
  const bytesCopy = new Uint8Array(bytes);
  if (sampleIndex * 2 + 2 > bytesCopy.byteLength) throw new RangeError("clip_index_out_of_range");
  new DataView(bytesCopy.buffer).setInt16(sampleIndex * 2, value, true);
  return bytesCopy;
}

export function analyzePcm16(bytes) {
  if (!(bytes instanceof Uint8Array)) return { ok: false, reasonCode: "invalid_pcm_bytes" };
  if (bytes.byteLength === 0) return { ok: false, reasonCode: "pcm_empty" };
  if (bytes.byteLength % 2 !== 0) return { ok: false, reasonCode: "pcm_odd_length" };
  const frameCount = bytes.byteLength / 2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sumSquares = 0;
  let peakAbs = 0;
  let clippingCount = 0;
  for (let index = 0; index < frameCount; index += 1) {
    const sample = view.getInt16(index * 2, true);
    const normalized = sample / 32_768;
    sumSquares += normalized * normalized;
    const abs = Math.abs(sample);
    if (abs > peakAbs) peakAbs = abs;
    if (abs >= CLIPPING_SATURATION) clippingCount += 1;
  }
  const rms = Math.sqrt(sumSquares / frameCount);
  return {
    ok: true,
    format: PCM_SPEC,
    frameCount,
    durationMs: roundFixed((frameCount / PCM_SPEC.sampleRate) * 1_000, 3),
    rms: roundFixed(rms, 6),
    peakAbs,
    clippingCount,
    silent: peakAbs === 0,
  };
}

export function normalizeChineseForCer(text) {
  return text.replace(/[\s\p{P}\p{S}]/gu, "");
}

function levenshteinDistance(left, right) {
  const rows = left.length + 1;
  const columns = right.length + 1;
  const table = new Array(rows);
  for (let row = 0; row < rows; row += 1) {
    table[row] = new Array(columns);
    table[row][0] = row;
  }
  for (let column = 0; column < columns; column += 1) table[0][column] = column;
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      table[row][column] = Math.min(
        table[row - 1][column] + 1,
        table[row][column - 1] + 1,
        table[row - 1][column - 1] + cost,
      );
    }
  }
  return table[rows - 1][columns - 1];
}

export function calculateCer(referenceText, hypothesisText) {
  if (typeof referenceText !== "string" || typeof hypothesisText !== "string") {
    return { ok: false, reasonCode: "invalid_cer_input" };
  }
  const reference = [...normalizeChineseForCer(referenceText)];
  const hypothesis = [...normalizeChineseForCer(hypothesisText)];
  if (reference.length === 0) return { ok: false, reasonCode: "empty_cer_reference" };
  const distance = levenshteinDistance(reference, hypothesis);
  return {
    ok: true,
    cer: roundFixed(distance / reference.length, 6),
    distance,
    referenceLength: reference.length,
    hypothesisLength: hypothesis.length,
  };
}

export function evaluatePlaybackValidation({
  pcmBytes,
  expectedDurationMs,
  transcript,
  referenceText,
  format = PCM_SPEC,
  thresholds = THRESHOLDS,
}) {
  const failureCodes = [];
  if (!isPcmSpec(format)) failureCodes.push("invalid_pcm_format");
  if (typeof expectedDurationMs !== "number" || !Number.isFinite(expectedDurationMs) || expectedDurationMs <= 0) {
    failureCodes.push("invalid_expected_duration");
  }
  const analysis = analyzePcm16(pcmBytes);
  if (!analysis.ok) failureCodes.push(analysis.reasonCode);
  if (failureCodes.length > 0) return failedResult(failureCodes, { metrics: {} });
  const durationRatio = roundFixed(analysis.durationMs / expectedDurationMs, 6);
  const cerResult = calculateCer(referenceText, transcript);
  if (!cerResult.ok)
    return failedResult([cerResult.reasonCode], { metrics: { durationMs: analysis.durationMs, durationRatio } });
  if (analysis.silent) failureCodes.push("playback_silent");
  if (analysis.clippingCount > thresholds.clippingCountMax) failureCodes.push("clipping_detected");
  if (durationRatio < thresholds.durationRatioMin || durationRatio > thresholds.durationRatioMax) {
    failureCodes.push("duration_ratio_out_of_range");
  }
  if (cerResult.cer > thresholds.playbackCerMax) failureCodes.push("playback_cer_exceeded");
  const metrics = {
    frameCount: analysis.frameCount,
    durationMs: analysis.durationMs,
    expectedDurationMs,
    durationRatio,
    clippingCount: analysis.clippingCount,
    peakAbs: analysis.peakAbs,
    rms: analysis.rms,
    cer: cerResult.cer,
    cerDistance: cerResult.distance,
    referenceLength: cerResult.referenceLength,
  };
  return failureCodes.length === 0 ? passedResult({ metrics }) : failedResult(failureCodes, { metrics });
}

function measurePcmPower(pcmBytes) {
  if (!(pcmBytes instanceof Uint8Array)) return { ok: false, reasonCode: "invalid_pcm_bytes" };
  if (pcmBytes.byteLength === 0) return { ok: false, reasonCode: "pcm_empty" };
  if (pcmBytes.byteLength % 2 !== 0) return { ok: false, reasonCode: "pcm_odd_length" };
  const frameCount = pcmBytes.byteLength / 2;
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
  let sumSquares = 0;
  for (let index = 0; index < frameCount; index += 1) {
    const sample = view.getInt16(index * 2, true);
    sumSquares += sample * sample;
  }
  return { ok: true, frameCount, power: sumSquares / frameCount };
}

export function computeErleDb({ echoPcm, residualPcm }) {
  const echo = measurePcmPower(echoPcm);
  if (!echo.ok) return { ok: false, reasonCode: `echo_${echo.reasonCode}` };
  const residual = measurePcmPower(residualPcm);
  if (!residual.ok) return { ok: false, reasonCode: `residual_${residual.reasonCode}` };
  if (echo.frameCount !== residual.frameCount) return { ok: false, reasonCode: "erle_length_mismatch" };
  if (echo.power === 0) return { ok: false, reasonCode: "erle_echo_silent" };
  if (residual.power === 0) {
    return { ok: true, erleDb: ERLE_CAP_DB, echoPower: 0, residualPower: 0, ceiling: true };
  }
  const ratio = echo.power / residual.power;
  const erleDb = roundFixed(10 * Math.log10(ratio), 3);
  return {
    ok: true,
    erleDb,
    echoPower: roundFixed(echo.power, 3),
    residualPower: roundFixed(residual.power, 6),
    ceiling: false,
  };
}

export function evaluateErle({ echoPcm, residualPcm, thresholds = THRESHOLDS }) {
  const computation = computeErleDb({ echoPcm, residualPcm });
  if (!computation.ok) return failedResult([computation.reasonCode], { metrics: {} });
  const failureCodes = computation.erleDb < thresholds.erleMinDb ? ["erle_below_threshold"] : [];
  const metrics = { erleDb: computation.erleDb, thresholdErleDb: thresholds.erleMinDb, ceiling: computation.ceiling };
  return failureCodes.length === 0 ? passedResult({ metrics }) : failedResult(failureCodes, { metrics });
}

export function evaluateDoubleTalkCer({ referenceText, transcript, thresholds = THRESHOLDS }) {
  const cerResult = calculateCer(referenceText, transcript);
  if (!cerResult.ok) return failedResult([cerResult.reasonCode], { metrics: {} });
  const failureCodes = cerResult.cer > thresholds.doubleTalkCerMax ? ["double_talk_cer_exceeded"] : [];
  const metrics = {
    cer: cerResult.cer,
    cerDistance: cerResult.distance,
    referenceLength: cerResult.referenceLength,
    thresholdCerMax: thresholds.doubleTalkCerMax,
  };
  return failureCodes.length === 0 ? passedResult({ metrics }) : failedResult(failureCodes, { metrics });
}

export function validateFrozenFalseBargeinThreshold(threshold) {
  if (!isRecord(threshold) || threshold.frozen !== true) {
    return { ok: false, reasonCode: "false_bargein_threshold_unfrozen" };
  }
  if (
    typeof threshold.falseBargeinRateMax !== "number" ||
    !Number.isFinite(threshold.falseBargeinRateMax) ||
    threshold.falseBargeinRateMax < 0 ||
    threshold.falseBargeinRateMax > 1
  ) {
    return { ok: false, reasonCode: "false_bargein_threshold_invalid" };
  }
  if (safeToken(threshold.calibrationId) === null) {
    return { ok: false, reasonCode: "false_bargein_threshold_invalid" };
  }
  if (!Number.isInteger(threshold.calibratedRounds) || threshold.calibratedRounds < MIN_CALIBRATION_ROUNDS) {
    return { ok: false, reasonCode: "false_bargein_calibration_rounds_insufficient" };
  }
  if (
    typeof threshold.observedBaselineRate !== "number" ||
    !Number.isFinite(threshold.observedBaselineRate) ||
    threshold.observedBaselineRate < 0 ||
    threshold.observedBaselineRate > 1
  ) {
    return { ok: false, reasonCode: "false_bargein_threshold_invalid" };
  }
  if (threshold.falseBargeinRateMax < threshold.observedBaselineRate) {
    return { ok: false, reasonCode: "false_bargein_threshold_below_baseline" };
  }
  return { ok: true, reasonCode: null };
}

function normalizeFalseBargeinRounds(rounds) {
  if (!Array.isArray(rounds) || rounds.length === 0) {
    return { ok: false, reasonCode: "false_bargein_rounds_missing" };
  }
  const normalized = [];
  for (let index = 0; index < rounds.length; index += 1) {
    const round = rounds[index];
    if (!isRecord(round)) return { ok: false, reasonCode: "false_bargein_round_invalid" };
    if (!Number.isInteger(round.falseBargeinEvents) || round.falseBargeinEvents < 0) {
      return { ok: false, reasonCode: "false_bargein_round_invalid" };
    }
    if (round.playbackWindows !== FIXED_UTTERANCES.length) {
      return { ok: false, reasonCode: "false_bargein_script_mismatch" };
    }
    normalized.push({
      round: Number.isInteger(round.round) ? round.round : index + 1,
      falseBargeinEvents: round.falseBargeinEvents,
      playbackWindows: round.playbackWindows,
      rate: roundFixed(round.falseBargeinEvents / round.playbackWindows, 6),
    });
  }
  const totalEvents = normalized.reduce((total, entry) => total + entry.falseBargeinEvents, 0);
  const totalWindows = normalized.reduce((total, entry) => total + entry.playbackWindows, 0);
  return {
    ok: true,
    rounds: normalized,
    falseBargeinEvents: totalEvents,
    totalWindows,
    rate: roundFixed(totalEvents / totalWindows, 6),
  };
}

export function freezeFalseBargeinThreshold({ rounds, calibrationId }) {
  const token = safeToken(calibrationId);
  if (token === null) return { ok: false, reasonCode: "invalid_calibration_id" };
  const normalized = normalizeFalseBargeinRounds(rounds);
  if (!normalized.ok) return { ok: false, reasonCode: normalized.reasonCode };
  if (normalized.rounds.length < MIN_CALIBRATION_ROUNDS) {
    return {
      ok: false,
      reasonCode: "false_bargein_calibration_rounds_insufficient",
      observedBaselineRate: normalized.rate,
      calibratedRounds: normalized.rounds.length,
    };
  }
  const threshold = Object.freeze({
    frozen: true,
    calibrationId: token,
    calibratedRounds: normalized.rounds.length,
    observedBaselineRate: normalized.rate,
    falseBargeinRateMax: roundFixed(Math.min(1, normalized.rate + FALSE_BARGEIN_CALIBRATION_MARGIN), 6),
  });
  return { ok: true, threshold, observedBaselineRate: normalized.rate, calibratedRounds: normalized.rounds.length };
}

export function evaluateFalseBargeinBaseline({ rounds, threshold }) {
  const normalized = normalizeFalseBargeinRounds(rounds);
  if (!normalized.ok) return failedResult([normalized.reasonCode], { metrics: {} });
  const metrics = {
    falseBargeinEvents: normalized.falseBargeinEvents,
    totalWindows: normalized.totalWindows,
    rate: normalized.rate,
    rounds: normalized.rounds,
    thresholdRateMax:
      isRecord(threshold) && typeof threshold.falseBargeinRateMax === "number" ? threshold.falseBargeinRateMax : null,
  };
  if (normalized.rounds.length < MIN_CALIBRATION_ROUNDS) {
    return failedResult(["false_bargein_rounds_insufficient"], { metrics });
  }
  const thresholdCheck = validateFrozenFalseBargeinThreshold(threshold);
  if (!thresholdCheck.ok) return failedResult([thresholdCheck.reasonCode], { metrics });
  if (normalized.rate > threshold.falseBargeinRateMax) {
    return failedResult(["false_bargein_rate_exceeded"], { metrics });
  }
  return passedResult({ metrics });
}

export function evaluateAcousticAecVerdict({ playbackMode, playback, erle, doubleTalk, falseBargein }) {
  if (playbackMode === PLAYBACK_MODES.WINMM) {
    return failedResult(["winmm_playback_cannot_mark_aec_pass"], {
      aecPassEligible: false,
      playbackMode,
      failureCodes: ["winmm_playback_cannot_mark_aec_pass"],
    });
  }
  if (playbackMode !== QUALIFIED_PLAYBACK_MODE) {
    const code =
      typeof playbackMode === "string" && playbackMode.length > 0
        ? "playback_mode_unqualified"
        : "playback_mode_missing";
    return failedResult([code], { aecPassEligible: false, playbackMode: safeToken(playbackMode) ?? "invalid" });
  }
  const failureCodes = [];
  const metricResults = [
    ["playback", playback],
    ["erle", erle],
    ["double_talk", doubleTalk],
    ["false_bargein", falseBargein],
  ];
  for (const [name, result] of metricResults) {
    if (!isRecord(result)) {
      failureCodes.push(`metric_missing:${name}`);
      continue;
    }
    if (result.status !== STATUS_PASSED) {
      if (Array.isArray(result.failureCodes) && result.failureCodes.length > 0) {
        failureCodes.push(...result.failureCodes);
      } else {
        failureCodes.push(`metric_not_passed:${name}`);
      }
    }
  }
  if (failureCodes.length > 0) {
    return failedResult(failureCodes, {
      aecPassEligible: false,
      playbackMode,
      metrics: {
        playback: playback ?? null,
        erle: erle ?? null,
        doubleTalk: doubleTalk ?? null,
        falseBargein: falseBargein ?? null,
      },
    });
  }
  return passedResult({
    aecPassEligible: true,
    playbackMode,
    metrics: { playback, erle, doubleTalk, falseBargein },
  });
}

function verdictCase({ id, expected = "accepted", result, expectedFailureCode }) {
  const failureCodes = isRecord(result) && Array.isArray(result.failureCodes) ? result.failureCodes : [];
  const verdict = isRecord(result) ? result.status : "invalid";
  let matched;
  if (expected === "accepted") {
    matched = verdict === STATUS_PASSED;
  } else if (expected === "rejected") {
    matched =
      verdict === STATUS_FAILED && expectedFailureCode !== undefined && failureCodes.includes(expectedFailureCode);
  } else {
    matched = false;
  }
  const entry = { id, expected, status: matched ? STATUS_PASSED : STATUS_FAILED, verdict, failureCodes };
  if (expectedFailureCode !== undefined) entry.expectedFailureCode = expectedFailureCode;
  if (!matched) entry.failureCode = "unexpected_verdict";
  return entry;
}

function mutateNormalizedText(text, edits) {
  const characters = [...normalizeChineseForCer(text)];
  for (const [index, replacement] of edits) characters[index] = replacement;
  return characters.join("");
}

function createCleanMetrics() {
  const playbackPcm = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const transcript = FIXED_UTTERANCES[1].text;
  const playback = evaluatePlaybackValidation({
    pcmBytes: playbackPcm,
    expectedDurationMs: 1_000,
    transcript,
    referenceText: transcript,
  });
  const echoPcm = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const erle = evaluateErle({ echoPcm, residualPcm: scalePcm16(echoPcm, 0.15) });
  const referenceText = FIXED_UTTERANCES[1].text;
  const doubleTalk = evaluateDoubleTalkCer({
    referenceText,
    transcript: mutateNormalizedText(referenceText, [
      [0, "甲"],
      [1, "乙"],
    ]),
  });
  const falseBargein = evaluateFalseBargeinBaseline({
    rounds: [
      { round: 1, falseBargeinEvents: 1, playbackWindows: 5 },
      { round: 2, falseBargeinEvents: 0, playbackWindows: 5 },
      { round: 3, falseBargeinEvents: 0, playbackWindows: 5 },
      { round: 4, falseBargeinEvents: 0, playbackWindows: 5 },
      { round: 5, falseBargeinEvents: 1, playbackWindows: 5 },
    ],
    threshold: DETERMINISTIC_FROZEN_THRESHOLD,
  });
  return { playback, erle, doubleTalk, falseBargein };
}

function evaluateFixedScriptPlaybackCheck() {
  const failures = [];
  const ids = new Set();
  if (FIXED_UTTERANCES.length !== 5) failures.push("utterance_count_not_five");
  for (const utterance of FIXED_UTTERANCES) {
    if (safeToken(utterance.id) === null || ids.has(utterance.id)) failures.push("invalid_utterance_id");
    ids.add(utterance.id);
    const normalized = normalizeChineseForCer(utterance.text);
    if (normalized.length === 0 || !/\p{Script=Han}/u.test(normalized)) failures.push("utterance_not_chinese");
    const pcm = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 10_000, frequencyHz: 330 });
    const result = evaluatePlaybackValidation({
      pcmBytes: pcm,
      expectedDurationMs: 1_000,
      transcript: utterance.text,
      referenceText: utterance.text,
    });
    if (result.status !== STATUS_PASSED) failures.push(...result.failureCodes);
  }
  if (!isPcmSpec(PCM_SPEC)) failures.push("invalid_fixed_pcm_spec");
  if (failures.length > 0)
    return failedResult([...new Set(failures)], { metrics: { utterances: FIXED_UTTERANCES.length } });
  return passedResult({ metrics: { utterances: FIXED_UTTERANCES.length, sampleRate: PCM_SPEC.sampleRate } });
}

function runPlaybackCheck() {
  const reference = FIXED_UTTERANCES[1].text;
  const tone = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const clean = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: reference,
    referenceText: reference,
  });
  const shortBoundary = evaluatePlaybackValidation({
    pcmBytes: synthesizePcm16Tone({ durationMs: 950, amplitude: 12_000 }),
    expectedDurationMs: 1_000,
    transcript: reference,
    referenceText: reference,
  });
  const longBoundary = evaluatePlaybackValidation({
    pcmBytes: synthesizePcm16Tone({ durationMs: 1_050, amplitude: 12_000 }),
    expectedDurationMs: 1_000,
    transcript: reference,
    referenceText: reference,
  });
  const tooShort = evaluatePlaybackValidation({
    pcmBytes: synthesizePcm16Tone({ durationMs: 940, amplitude: 12_000 }),
    expectedDurationMs: 1_000,
    transcript: reference,
    referenceText: reference,
  });
  const tooLong = evaluatePlaybackValidation({
    pcmBytes: synthesizePcm16Tone({ durationMs: 1_060, amplitude: 12_000 }),
    expectedDurationMs: 1_000,
    transcript: reference,
    referenceText: reference,
  });
  const clipped = evaluatePlaybackValidation({
    pcmBytes: clipPcm16At(tone, 10),
    expectedDurationMs: 1_000,
    transcript: reference,
    referenceText: reference,
  });
  const silent = evaluatePlaybackValidation({
    pcmBytes: encodePcm16Mono16k(new Int16Array(16_000)),
    expectedDurationMs: 1_000,
    transcript: reference,
    referenceText: reference,
  });
  const cerWithin = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: mutateNormalizedText(reference, [[0, "甲"]]),
    referenceText: reference,
  });
  const cerExceeds = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: mutateNormalizedText(reference, [
      [0, "甲"],
      [1, "乙"],
    ]),
    referenceText: reference,
  });
  const wrongFormat = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: reference,
    referenceText: reference,
    format: { sampleRate: 24_000, channels: 1, encoding: "pcm_s16le" },
  });
  const cases = [
    verdictCase({ id: "fixed_five_utterance_script_spec", result: evaluateFixedScriptPlaybackCheck() }),
    verdictCase({ id: "clean_16khz_mono_playback", result: clean }),
    verdictCase({ id: "duration_ratio_lower_boundary_095", result: shortBoundary }),
    verdictCase({ id: "duration_ratio_upper_boundary_105", result: longBoundary }),
    verdictCase({ id: "playback_cer_within_015", result: cerWithin }),
    verdictCase({
      id: "falsifier_clipping_detected",
      expected: "rejected",
      result: clipped,
      expectedFailureCode: "clipping_detected",
    }),
    verdictCase({
      id: "falsifier_scaled_duration_094",
      expected: "rejected",
      result: tooShort,
      expectedFailureCode: "duration_ratio_out_of_range",
    }),
    verdictCase({
      id: "falsifier_scaled_duration_106",
      expected: "rejected",
      result: tooLong,
      expectedFailureCode: "duration_ratio_out_of_range",
    }),
    verdictCase({
      id: "falsifier_silent_playback",
      expected: "rejected",
      result: silent,
      expectedFailureCode: "playback_silent",
    }),
    verdictCase({
      id: "falsifier_playback_cer_exceeds_015",
      expected: "rejected",
      result: cerExceeds,
      expectedFailureCode: "playback_cer_exceeded",
    }),
    verdictCase({
      id: "falsifier_non_16khz_format",
      expected: "rejected",
      result: wrongFormat,
      expectedFailureCode: "invalid_pcm_format",
    }),
  ];
  return {
    id: CHECK_PLAYBACK,
    status: cases.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED,
    cases,
  };
}

function runAecCheck() {
  const echoPcm = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const erleAbove = evaluateErle({ echoPcm, residualPcm: scalePcm16(echoPcm, 0.15) });
  const erleBelow = evaluateErle({ echoPcm, residualPcm: scalePcm16(echoPcm, 0.18) });
  const erleSilentEcho = evaluateErle({
    echoPcm: encodePcm16Mono16k(new Int16Array(16_000)),
    residualPcm: scalePcm16(echoPcm, 0.1),
  });
  const reference = FIXED_UTTERANCES[1].text;
  const doubleTalkBoundary = evaluateDoubleTalkCer({
    referenceText: reference,
    transcript: mutateNormalizedText(reference, [
      [0, "甲"],
      [1, "乙"],
    ]),
  });
  const doubleTalkExceeds = evaluateDoubleTalkCer({
    referenceText: reference,
    transcript: mutateNormalizedText(reference, [
      [0, "甲"],
      [1, "乙"],
      [2, "丙"],
    ]),
  });
  const doubleTalkClean = evaluateDoubleTalkCer({ referenceText: reference, transcript: reference });
  const cases = [
    verdictCase({ id: "erle_above_15db_pass", result: erleAbove }),
    verdictCase({
      id: "falsifier_erle_below_15db",
      expected: "rejected",
      result: erleBelow,
      expectedFailureCode: "erle_below_threshold",
    }),
    verdictCase({
      id: "falsifier_erle_silent_echo",
      expected: "rejected",
      result: erleSilentEcho,
      expectedFailureCode: "erle_echo_silent",
    }),
    verdictCase({ id: "double_talk_cer_clean_pass", result: doubleTalkClean }),
    verdictCase({ id: "double_talk_cer_boundary_020_pass", result: doubleTalkBoundary }),
    verdictCase({
      id: "falsifier_double_talk_cer_exceeds_020",
      expected: "rejected",
      result: doubleTalkExceeds,
      expectedFailureCode: "double_talk_cer_exceeded",
    }),
  ];
  return {
    id: CHECK_AEC,
    status: cases.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED,
    cases,
  };
}

function runFalseBargeinCheck() {
  const boundaryRounds = [
    { round: 1, falseBargeinEvents: 1, playbackWindows: 5 },
    { round: 2, falseBargeinEvents: 0, playbackWindows: 5 },
    { round: 3, falseBargeinEvents: 0, playbackWindows: 5 },
    { round: 4, falseBargeinEvents: 0, playbackWindows: 5 },
    { round: 5, falseBargeinEvents: 1, playbackWindows: 5 },
  ];
  const exceededRounds = [
    { round: 1, falseBargeinEvents: 1, playbackWindows: 5 },
    { round: 2, falseBargeinEvents: 1, playbackWindows: 5 },
    { round: 3, falseBargeinEvents: 1, playbackWindows: 5 },
    { round: 4, falseBargeinEvents: 0, playbackWindows: 5 },
    { round: 5, falseBargeinEvents: 0, playbackWindows: 5 },
  ];
  const boundary = evaluateFalseBargeinBaseline({ rounds: boundaryRounds, threshold: DETERMINISTIC_FROZEN_THRESHOLD });
  const exceeded = evaluateFalseBargeinBaseline({ rounds: exceededRounds, threshold: DETERMINISTIC_FROZEN_THRESHOLD });
  const unfrozen = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds,
    threshold: { falseBargeinRateMax: 0.08 },
  });
  const vagueZero = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds,
    threshold: { frozen: false, falseBargeinRateMax: 0, tolerance: 0 },
  });
  const insufficientCalibration = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds,
    threshold: {
      frozen: true,
      calibrationId: "short_baseline",
      calibratedRounds: 2,
      observedBaselineRate: 0.04,
      falseBargeinRateMax: 0.08,
    },
  });
  const insufficientRounds = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds.slice(0, 2),
    threshold: DETERMINISTIC_FROZEN_THRESHOLD,
  });
  const belowBaseline = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds,
    threshold: { ...DETERMINISTIC_FROZEN_THRESHOLD, falseBargeinRateMax: 0.02 },
  });
  const scriptMismatch = evaluateFalseBargeinBaseline({
    rounds: [{ round: 1, falseBargeinEvents: 0, playbackWindows: 3 }],
    threshold: DETERMINISTIC_FROZEN_THRESHOLD,
  });
  const freeze = freezeFalseBargeinThreshold({
    rounds: boundaryRounds,
    calibrationId: "wave_2_5_a_baseline_contract_fixture",
  });
  const cases = [
    verdictCase({ id: "frozen_baseline_rate_boundary_008_pass", result: boundary }),
    verdictCase({
      id: "calibration_threshold_freezes_from_five_rounds",
      result: freeze.ok
        ? passedResult({ metrics: { calibratedRounds: freeze.calibratedRounds } })
        : failedResult([freeze.reasonCode]),
    }),
    verdictCase({
      id: "falsifier_false_bargein_rate_exceeded",
      expected: "rejected",
      result: exceeded,
      expectedFailureCode: "false_bargein_rate_exceeded",
    }),
    verdictCase({
      id: "falsifier_unfrozen_threshold_fails_closed",
      expected: "rejected",
      result: unfrozen,
      expectedFailureCode: "false_bargein_threshold_unfrozen",
    }),
    verdictCase({
      id: "falsifier_vague_zero_tolerance_fails_closed",
      expected: "rejected",
      result: vagueZero,
      expectedFailureCode: "false_bargein_threshold_unfrozen",
    }),
    verdictCase({
      id: "falsifier_calibration_rounds_insufficient",
      expected: "rejected",
      result: insufficientCalibration,
      expectedFailureCode: "false_bargein_calibration_rounds_insufficient",
    }),
    verdictCase({
      id: "falsifier_observation_rounds_insufficient",
      expected: "rejected",
      result: insufficientRounds,
      expectedFailureCode: "false_bargein_rounds_insufficient",
    }),
    verdictCase({
      id: "falsifier_threshold_below_observed_baseline",
      expected: "rejected",
      result: belowBaseline,
      expectedFailureCode: "false_bargein_threshold_below_baseline",
    }),
    verdictCase({
      id: "falsifier_script_window_count_mismatch",
      expected: "rejected",
      result: scriptMismatch,
      expectedFailureCode: "false_bargein_script_mismatch",
    }),
  ];
  return {
    id: CHECK_FALSE_BARGEIN,
    status: cases.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED,
    cases,
  };
}

function runWinmmCheck() {
  const metrics = createCleanMetrics();
  const qualified = evaluateAcousticAecVerdict({
    playbackMode: QUALIFIED_PLAYBACK_MODE,
    playback: metrics.playback,
    erle: metrics.erle,
    doubleTalk: metrics.doubleTalk,
    falseBargein: metrics.falseBargein,
  });
  const winmm = evaluateAcousticAecVerdict({
    playbackMode: PLAYBACK_MODES.WINMM,
    playback: metrics.playback,
    erle: metrics.erle,
    doubleTalk: metrics.doubleTalk,
    falseBargein: metrics.falseBargein,
  });
  const missingMode = evaluateAcousticAecVerdict({
    playbackMode: null,
    playback: metrics.playback,
    erle: metrics.erle,
    doubleTalk: metrics.doubleTalk,
    falseBargein: metrics.falseBargein,
  });
  const unqualifiedMode = evaluateAcousticAecVerdict({
    playbackMode: "wasapi_loopback_harness",
    playback: metrics.playback,
    erle: metrics.erle,
    doubleTalk: metrics.doubleTalk,
    falseBargein: metrics.falseBargein,
  });
  const qualifiedWithFailedErle = evaluateAcousticAecVerdict({
    playbackMode: QUALIFIED_PLAYBACK_MODE,
    playback: metrics.playback,
    erle: failedResult(["erle_below_threshold"]),
    doubleTalk: metrics.doubleTalk,
    falseBargein: metrics.falseBargein,
  });
  const cases = [
    verdictCase({ id: "same_origin_webview2_audiocontext_qualifies", result: qualified }),
    verdictCase({
      id: "falsifier_winmm_playback_never_aec_pass",
      expected: "rejected",
      result: winmm,
      expectedFailureCode: "winmm_playback_cannot_mark_aec_pass",
    }),
    verdictCase({
      id: "falsifier_missing_playback_mode_fails_closed",
      expected: "rejected",
      result: missingMode,
      expectedFailureCode: "playback_mode_missing",
    }),
    verdictCase({
      id: "falsifier_unqualified_playback_mode_fails_closed",
      expected: "rejected",
      result: unqualifiedMode,
      expectedFailureCode: "playback_mode_unqualified",
    }),
    verdictCase({
      id: "falsifier_qualified_mode_with_drifting_metric_fails",
      expected: "rejected",
      result: qualifiedWithFailedErle,
      expectedFailureCode: "erle_below_threshold",
    }),
  ];
  return {
    id: CHECK_WINMM,
    status: cases.length > 0 && cases.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED,
    cases,
  };
}

function statusFromChecks(checks) {
  return checks.length > 0 && checks.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED;
}

function buildReport({
  mode,
  evidenceLevel,
  status,
  checks,
  reasonCode,
  calibration,
  sideEffects,
  playbackMode,
  measurements,
}) {
  const report = {
    schema: REPORT_SCHEMA,
    mode,
    evidenceLevel,
    status,
    checks,
  };
  if (reasonCode !== undefined) report.reasonCode = reasonCode;
  if (playbackMode !== undefined) report.playbackMode = playbackMode;
  if (measurements !== undefined) report.measurements = measurements;
  if (calibration !== undefined) report.calibration = calibration;
  if (sideEffects !== undefined) report.sideEffects = sideEffects;
  return report;
}

function buildCheckReport() {
  const checks = [runPlaybackCheck(), runAecCheck(), runFalseBargeinCheck(), runWinmmCheck()];
  return buildReport({
    mode: MODE_CHECK,
    evidenceLevel: CHECK_EVIDENCE_LEVEL,
    status: statusFromChecks(checks),
    checks,
  });
}

function buildNotMeasuredCalibrationReport(reasonCode) {
  const checks = CHECK_IDS.map((id) => ({ id, status: STATUS_NOT_MEASURED, reasonCode }));
  return buildReport({
    mode: MODE_CALIBRATE,
    evidenceLevel: CALIBRATE_EVIDENCE_LEVEL,
    status: STATUS_NOT_MEASURED,
    reasonCode,
    checks,
    calibration: { frozen: false, threshold: null, hardwareRequired: true },
    sideEffects: { guiLaunched: false, paidApiCalls: 0 },
  });
}

function evaluateCalibrationObservations(observations) {
  if (!isRecord(observations)) return failedResult(["calibration_observations_invalid"]);
  const playbackCaptures = Array.isArray(observations.playbackCaptures) ? observations.playbackCaptures : [];
  const playbackFailures = [];
  for (const utterance of FIXED_UTTERANCES) {
    const capture = playbackCaptures.find((entry) => isRecord(entry) && entry.utteranceId === utterance.id);
    if (!isRecord(capture)) {
      playbackFailures.push(`calibration_capture_missing:${utterance.id}`);
      continue;
    }
    const result = evaluatePlaybackValidation({
      pcmBytes: capture.pcmBytes,
      expectedDurationMs: capture.expectedDurationMs,
      transcript: capture.transcript,
      referenceText: utterance.text,
    });
    if (result.status !== STATUS_PASSED) playbackFailures.push(...result.failureCodes);
  }
  const playback =
    playbackFailures.length === 0
      ? passedResult({ metrics: { utterances: FIXED_UTTERANCES.length } })
      : failedResult([...new Set(playbackFailures)]);
  const erleInput = isRecord(observations.erle) ? observations.erle : {};
  const erle = evaluateErle({ echoPcm: erleInput.echoPcm, residualPcm: erleInput.residualPcm });
  const doubleTalkInput = isRecord(observations.doubleTalk) ? observations.doubleTalk : {};
  const doubleTalk = evaluateDoubleTalkCer({
    referenceText: doubleTalkInput.referenceText,
    transcript: doubleTalkInput.transcript,
  });
  const falseBargeinInput = isRecord(observations.falseBargein) ? observations.falseBargein : {};
  const freeze = freezeFalseBargeinThreshold({
    rounds: falseBargeinInput.rounds,
    calibrationId: safeToken(observations.calibrationId) ?? "wave25_b_calibration",
  });
  const falseBargein = freeze.ok
    ? evaluateFalseBargeinBaseline({ rounds: falseBargeinInput.rounds, threshold: freeze.threshold })
    : failedResult([freeze.reasonCode]);
  const verdict = evaluateAcousticAecVerdict({
    playbackMode: observations.playbackMode,
    playback,
    erle,
    doubleTalk,
    falseBargein,
  });
  const checks = [
    {
      id: CHECK_PLAYBACK,
      status: playback.status,
      ...(playback.status === STATUS_PASSED ? {} : { failureCodes: playback.failureCodes }),
    },
    {
      id: CHECK_AEC,
      status: erle.status === STATUS_PASSED && doubleTalk.status === STATUS_PASSED ? STATUS_PASSED : STATUS_FAILED,
      ...(erle.status === STATUS_PASSED && doubleTalk.status === STATUS_PASSED
        ? {}
        : { failureCodes: [...erle.failureCodes, ...doubleTalk.failureCodes] }),
    },
    { id: CHECK_FALSE_BARGEIN, status: falseBargein.status },
    { id: CHECK_WINMM, status: observations.playbackMode === QUALIFIED_PLAYBACK_MODE ? STATUS_PASSED : STATUS_FAILED },
  ];
  const calibration = {
    frozen: freeze.ok,
    threshold: freeze.ok ? freeze.threshold : null,
    observedBaselineRate: freeze.ok ? freeze.observedBaselineRate : null,
    calibratedRounds: freeze.ok ? freeze.calibratedRounds : null,
  };
  const measurements = {
    playbackUtterances: playbackCaptures.length,
    erleDb: isRecord(erle.metrics) && typeof erle.metrics.erleDb === "number" ? erle.metrics.erleDb : null,
    doubleTalkCer:
      isRecord(doubleTalk.metrics) && typeof doubleTalk.metrics.cer === "number" ? doubleTalk.metrics.cer : null,
    falseBargeinRate:
      isRecord(falseBargein.metrics) && typeof falseBargein.metrics.rate === "number"
        ? falseBargein.metrics.rate
        : null,
    falseBargeinEvents:
      isRecord(falseBargein.metrics) && typeof falseBargein.metrics.falseBargeinEvents === "number"
        ? falseBargein.metrics.falseBargeinEvents
        : null,
    falseBargeinWindows:
      isRecord(falseBargein.metrics) && typeof falseBargein.metrics.totalWindows === "number"
        ? falseBargein.metrics.totalWindows
        : null,
  };
  const shared = {
    checks,
    playbackMode: safeToken(observations.playbackMode) ?? null,
    measurements,
    calibration,
  };
  return verdict.status === STATUS_PASSED ? passedResult(shared) : failedResult(verdict.failureCodes, shared);
}

function isThenable(value) {
  return (
    value !== null && (typeof value === "object" || typeof value === "function") && typeof value.then === "function"
  );
}

export function probeCalibrationPrerequisites({ platform = process.platform, adapter, notMeasuredReason } = {}) {
  if (platform !== "win32") return { ready: false, reasonCode: CALIBRATION_REASONS.platform };
  if (!isRecord(adapter) || typeof adapter.collectCalibration !== "function") {
    const reason = safeToken(notMeasuredReason) ?? CALIBRATION_REASONS.capture;
    return { ready: false, reasonCode: reason };
  }
  if (isRecord(adapter.prerequisites) && adapter.prerequisites.ready === false) {
    return { ready: false, reasonCode: safeToken(adapter.prerequisites.reasonCode) ?? CALIBRATION_REASONS.capture };
  }
  return { ready: true, reasonCode: null };
}

function buildCalibrationFailureReport(error) {
  const message = error instanceof Error ? error.message : "";
  const reason = /^[A-Za-z0-9_.:-]{1,96}$/.test(message) ? message : "calibration_adapter_exception";
  return buildReport({
    mode: MODE_CALIBRATE,
    evidenceLevel: CALIBRATE_EVIDENCE_LEVEL,
    status: STATUS_FAILED,
    reasonCode: reason,
    checks: CHECK_IDS.map((id) => ({ id, status: STATUS_FAILED, reasonCode: reason })),
    calibration: { frozen: false, threshold: null, hardwareRequired: true },
  });
}

function buildCalibrationObservationReport(observations) {
  const result = evaluateCalibrationObservations(observations);
  return buildReport({
    mode: MODE_CALIBRATE,
    evidenceLevel: CALIBRATE_EVIDENCE_LEVEL,
    status: result.status,
    checks: result.checks,
    calibration: result.calibration,
    playbackMode: result.playbackMode,
    measurements: result.measurements,
    ...(result.status === STATUS_FAILED ? { reasonCode: result.failureCodes?.[0] ?? "calibration_failed" } : {}),
    sideEffects: { guiLaunched: false, paidApiCalls: 0 },
  });
}

export function runAcousticAecGateCalibrate({ platform = process.platform, adapter, notMeasuredReason } = {}) {
  const prerequisites = probeCalibrationPrerequisites({ platform, adapter, notMeasuredReason });
  if (!prerequisites.ready) return buildNotMeasuredCalibrationReport(prerequisites.reasonCode);
  let observations;
  try {
    observations = adapter.collectCalibration();
  } catch (error) {
    return buildCalibrationFailureReport(error);
  }
  if (isThenable(observations)) {
    return Promise.resolve(observations).then(
      (resolved) => buildCalibrationObservationReport(resolved),
      (error) => buildCalibrationFailureReport(error),
    );
  }
  return buildCalibrationObservationReport(observations);
}

export function runAcousticAecGate({
  mode = MODE_CHECK,
  platform = process.platform,
  adapter,
  notMeasuredReason,
} = {}) {
  if (mode === MODE_CHECK) return buildCheckReport();
  if (mode === MODE_CALIBRATE) return runAcousticAecGateCalibrate({ platform, adapter, notMeasuredReason });
  throw new Error("invalid_gate_mode");
}

export function exitCodeForReport(report) {
  if (report.status === STATUS_PASSED) return EXIT_PASSED;
  if (report.status === STATUS_FAILED) return EXIT_FAILED;
  return EXIT_NOT_MEASURED;
}

export function formatReportText(report) {
  const lines = [
    `v2-acoustic-aec-gate schema=${report.schema} mode=${report.mode} evidence=${report.evidenceLevel} status=${report.status}`,
  ];
  if (report.reasonCode !== undefined) lines.push(`reason=${report.reasonCode}`);
  for (const check of report.checks) {
    const reason = check.reasonCode === undefined ? "" : ` reason=${check.reasonCode}`;
    lines.push(`check ${check.id} status=${check.status}${reason}`);
  }
  if (report.calibration !== undefined) {
    lines.push(
      `calibration frozen=${report.calibration.frozen === true} rateMax=${report.calibration.threshold?.falseBargeinRateMax ?? "not_measured"}`,
    );
  }
  return lines.join("\n");
}

export function parseCliArgs(argv) {
  const outcome = parseVoiceCliFlags(argv, {
    flags: { "--json": "json" },
    options: {
      "--mode": { key: "mode", missingError: "missing_mode" },
      "--out": {
        key: "outPath",
        missingError: "missing_out_path",
        validate: (v) => (v.length === 0 ? "missing_out_path" : null),
      },
      "--playback-mode": {
        key: "playbackMode",
        missingError: "missing_playback_mode",
        validate: (v) =>
          v !== PLAYBACK_MODE_SELECTIONS.AUTO &&
          v !== PLAYBACK_MODE_SELECTIONS.WINMM &&
          v !== PLAYBACK_MODE_SELECTIONS.WEBVIEW2
            ? "invalid_playback_mode"
            : null,
      },
    },
  });
  if (!outcome.ok) return outcome;
  const { mode = null, json = false, outPath = null, playbackMode } = outcome.values;
  if (mode !== MODE_CHECK && mode !== MODE_CALIBRATE) return { error: "invalid_mode" };
  const parsed = { mode, json, outPath };
  if (playbackMode !== undefined) parsed.playbackMode = playbackMode;
  return parsed;
}

export function resolveCalibrationAdapter({
  playbackMode = PLAYBACK_MODE_SELECTIONS.AUTO,
  platform = process.platform,
  env = process.env,
  ...options
} = {}) {
  const selection = playbackMode ?? PLAYBACK_MODE_SELECTIONS.AUTO;
  if (selection === PLAYBACK_MODE_SELECTIONS.WEBVIEW2) {
    const probe = probeWebview2CalibrationPrerequisites({
      platform,
      env,
      toolPath: options.toolPath,
      browserPath: options.browserPath,
      fileExists: options.fileExists,
    });
    if (!probe.ready) return { adapter: null, notMeasuredReason: probe.reasonCode, playbackMode: selection };
    return {
      adapter: createWebview2CalibrationAdapter({ ...options, platform, env }),
      notMeasuredReason: null,
      playbackMode: selection,
    };
  }
  if (selection === PLAYBACK_MODE_SELECTIONS.WINMM) {
    const probe = probeWasapiCalibrationPrerequisites({
      platform,
      env,
      toolPath: options.toolPath,
      fileExists: options.fileExists,
    });
    if (!probe.ready) return { adapter: null, notMeasuredReason: probe.reasonCode, playbackMode: selection };
    return {
      adapter: createWasapiCalibrationAdapter({ ...options, platform, env, playbackMode: PLAYBACK_MODES.WINMM }),
      notMeasuredReason: null,
      playbackMode: selection,
    };
  }
  if (selection !== PLAYBACK_MODE_SELECTIONS.AUTO) {
    return { adapter: null, notMeasuredReason: null, playbackMode: selection };
  }
  const webviewProbe = probeWebview2CalibrationPrerequisites({
    platform,
    env,
    toolPath: options.toolPath,
    browserPath: options.browserPath,
    fileExists: options.fileExists,
  });
  if (webviewProbe.ready) {
    return {
      adapter: createWebview2CalibrationAdapter({ ...options, platform, env }),
      notMeasuredReason: null,
      playbackMode: selection,
    };
  }
  if (
    webviewProbe.reasonCode === WEBVIEW2_CALIBRATION_REASONS.browser ||
    webviewProbe.reasonCode === WEBVIEW2_CALIBRATION_REASONS.platform
  ) {
    return { adapter: null, notMeasuredReason: webviewProbe.reasonCode, playbackMode: selection };
  }
  const wasapiProbe = probeWasapiCalibrationPrerequisites({
    platform,
    env,
    toolPath: options.toolPath,
    fileExists: options.fileExists,
  });
  if (!wasapiProbe.ready) return { adapter: null, notMeasuredReason: wasapiProbe.reasonCode, playbackMode: selection };
  return {
    adapter: createWasapiCalibrationAdapter({ ...options, platform, env }),
    notMeasuredReason: null,
    playbackMode: selection,
  };
}

function safeErrorName(error) {
  const message = error instanceof Error ? error.message : "";
  return /^[A-Za-z0-9_.:-]{1,96}$/.test(message) ? message : "internal_error";
}

function writeCliReport(report, parsed, stdout, stderr) {
  if (parsed.outPath !== null) {
    try {
      const target = resolve(parsed.outPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    } catch (error) {
      stderr.write(`run-acoustic-aec-gate: out_write_failed:${safeErrorName(error)}\n`);
    }
  }
  stdout.write(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReportText(report)}\n`);
  return exitCodeForReport(report);
}

export function runCli(
  argv,
  {
    stdout = process.stdout,
    stderr = process.stderr,
    platform = process.platform,
    adapter,
    notMeasuredReason,
    env = process.env,
    calibrationOptions,
  } = {},
) {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    stdout.write(`${USAGE}\n`);
    return EXIT_PASSED;
  }
  if (parsed.error !== undefined) {
    stderr.write(`run-acoustic-aec-gate: ${parsed.error}\n${USAGE}\n`);
    return EXIT_NOT_MEASURED;
  }
  let resolvedAdapter = { adapter, notMeasuredReason: notMeasuredReason ?? null };
  if (parsed.mode === MODE_CALIBRATE && adapter === undefined) {
    resolvedAdapter = resolveCalibrationAdapter({
      playbackMode: parsed.playbackMode ?? PLAYBACK_MODE_SELECTIONS.AUTO,
      platform,
      env,
      ...(isRecord(calibrationOptions) ? calibrationOptions : {}),
    });
  }
  let result;
  try {
    result = runAcousticAecGate({
      mode: parsed.mode,
      platform,
      adapter: resolvedAdapter.adapter,
      notMeasuredReason: resolvedAdapter.notMeasuredReason,
    });
  } catch (error) {
    stderr.write(`run-acoustic-aec-gate: ${safeErrorName(error)}\n`);
    return EXIT_FAILED;
  }
  if (isThenable(result)) {
    return Promise.resolve(result).then(
      (report) => writeCliReport(report, parsed, stdout, stderr),
      (error) => {
        stderr.write(`run-acoustic-aec-gate: ${safeErrorName(error)}\n`);
        return EXIT_FAILED;
      },
    );
  }
  return writeCliReport(result, parsed, stdout, stderr);
}

if (import.meta.main) {
  const result = runCli(process.argv.slice(2));
  if (isThenable(result)) {
    result.then(
      (code) => {
        process.exitCode = code;
      },
      () => {
        process.exitCode = EXIT_FAILED;
      },
    );
  } else {
    process.exitCode = result;
  }
}

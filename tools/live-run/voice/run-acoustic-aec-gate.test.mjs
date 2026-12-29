import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CALIBRATE_EVIDENCE_LEVEL,
  CALIBRATION_REASONS,
  CHECK_EVIDENCE_LEVEL,
  CHECK_IDS,
  DETERMINISTIC_FROZEN_THRESHOLD,
  EXIT_FAILED,
  EXIT_NOT_MEASURED,
  EXIT_PASSED,
  FALSE_BARGEIN_CALIBRATION_MARGIN,
  FIXED_UTTERANCES,
  MIN_CALIBRATION_ROUNDS,
  MODE_CALIBRATE,
  MODE_CHECK,
  PCM_SPEC,
  PLAYBACK_MODE_SELECTIONS,
  PLAYBACK_MODES,
  QUALIFIED_PLAYBACK_MODE,
  REPORT_SCHEMA,
  STATUS_FAILED,
  STATUS_NOT_MEASURED,
  STATUS_PASSED,
  THRESHOLDS,
  WASAPI_CAPTURE_LEAD_MS,
  WASAPI_LOOPBACK_SCHEMA,
  WASAPI_TOOL_ENV,
  analyzePcm16,
  calculateCer,
  clipPcm16At,
  computeErleDb,
  createWasapiCalibrationAdapter,
  decodePcm16Mono16k,
  encodePcm16Mono16k,
  evaluateAcousticAecVerdict,
  evaluateDoubleTalkCer,
  evaluateErle,
  evaluateFalseBargeinBaseline,
  evaluatePlaybackValidation,
  exitCodeForReport,
  extractPlaybackWindowPcm,
  formatReportText,
  freezeFalseBargeinThreshold,
  normalizeChineseForCer,
  parseCliArgs,
  parseWasapiLoopbackProbeOutput,
  parseWasapiLoopbackRecordSummary,
  parseWasapiLoopbackWav,
  probeCalibrationPrerequisites,
  probeWasapiCalibrationPrerequisites,
  resolveWasapiLoopbackToolPath,
  runAcousticAecGate,
  runCli,
  scalePcm16,
  synthesizePcm16Tone,
  validateFrozenFalseBargeinThreshold,
} from "./run-acoustic-aec-gate.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./run-acoustic-aec-gate.mjs", import.meta.url));
const REFERENCE = FIXED_UTTERANCES[1].text;

function mutate(chars) {
  const characters = [...normalizeChineseForCer(REFERENCE)];
  for (const [index, replacement] of chars) characters[index] = replacement;
  return characters.join("");
}

function cleanMetrics() {
  const tone = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const playback = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: REFERENCE,
    referenceText: REFERENCE,
  });
  const echoPcm = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const erle = evaluateErle({ echoPcm, residualPcm: scalePcm16(echoPcm, 0.15) });
  const doubleTalk = evaluateDoubleTalkCer({
    referenceText: REFERENCE,
    transcript: mutate([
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

function calibrateObservations(overrides = {}) {
  const tone = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 10_000, frequencyHz: 330 });
  const echoPcm = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  return {
    calibrationId: "wave25_b_calibrate_test",
    playbackMode: QUALIFIED_PLAYBACK_MODE,
    playbackCaptures: FIXED_UTTERANCES.map((utterance) => ({
      utteranceId: utterance.id,
      pcmBytes: tone,
      expectedDurationMs: 1_000,
      transcript: utterance.text,
    })),
    erle: { echoPcm, residualPcm: scalePcm16(echoPcm, 0.15) },
    doubleTalk: { referenceText: REFERENCE, transcript: REFERENCE },
    falseBargein: {
      rounds: Array.from({ length: MIN_CALIBRATION_ROUNDS }, (_, index) => ({
        round: index + 1,
        falseBargeinEvents: 0,
        playbackWindows: 5,
      })),
    },
    ...overrides,
  };
}

test("fixed script spec and V2 thresholds match the frozen plan values", () => {
  assert.deepEqual(PCM_SPEC, { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" });
  assert.deepEqual(
    FIXED_UTTERANCES.map((entry) => entry.id),
    ["utterance_1", "utterance_2", "utterance_3", "utterance_4", "utterance_5"],
  );
  assert.equal(new Set(FIXED_UTTERANCES.map((entry) => entry.id)).size, FIXED_UTTERANCES.length);
  for (const utterance of FIXED_UTTERANCES) {
    assert.ok(/^utterance_[1-5]$/.test(utterance.id), utterance.id);
    assert.ok(/\p{Script=Han}/u.test(normalizeChineseForCer(utterance.text)), utterance.id);
  }
  assert.deepEqual(THRESHOLDS, {
    clippingCountMax: 0,
    durationRatioMin: 0.95,
    durationRatioMax: 1.05,
    playbackCerMax: 0.15,
    erleMinDb: 15,
    doubleTalkCerMax: 0.2,
  });
  assert.equal(MIN_CALIBRATION_ROUNDS, 5);
  assert.equal(QUALIFIED_PLAYBACK_MODE, PLAYBACK_MODES.WEBVIEW2_SAME_ORIGIN_AUDIOCONTEXT);
});

test("CER normalizes Chinese punctuation and computes character error rate boundaries", () => {
  assert.equal(normalizeChineseForCer("你好，今天天气不错。"), "你好今天天气不错");
  assert.deepEqual(calculateCer("你好，今天天气不错。", "你好今天天气不错"), {
    ok: true,
    cer: 0,
    distance: 0,
    referenceLength: 8,
    hypothesisLength: 8,
  });
  const oneError = calculateCer("你好今天天气不错", "你号今天天气不错");
  assert.equal(oneError.cer, 0.125);
  assert.equal(oneError.distance, 1);
  const twoErrors = calculateCer(
    REFERENCE,
    mutate([
      [0, "甲"],
      [1, "乙"],
    ]),
  );
  assert.equal(twoErrors.cer, 0.2);
  assert.equal(calculateCer("", "x").reasonCode, "empty_cer_reference");
  assert.equal(calculateCer("x", 4).reasonCode, "invalid_cer_input");
});

test("PCM16 analysis detects clipping, silence, odd bytes and duration", () => {
  const silence = encodePcm16Mono16k(new Int16Array(16_000));
  const silenceAnalysis = analyzePcm16(silence);
  assert.equal(silenceAnalysis.ok, true);
  assert.equal(silenceAnalysis.silent, true);
  assert.equal(silenceAnalysis.durationMs, 1_000);
  assert.equal(silenceAnalysis.rms, 0);

  const tone = synthesizePcm16Tone({ durationMs: 500, amplitude: 12_000 });
  const toneAnalysis = analyzePcm16(tone);
  assert.equal(toneAnalysis.durationMs, 500);
  assert.equal(toneAnalysis.clippingCount, 0);
  assert.ok(toneAnalysis.rms > 0);
  assert.equal(toneAnalysis.silent, false);

  const clipped = analyzePcm16(clipPcm16At(tone, 5));
  assert.equal(clipped.clippingCount, 1);
  assert.equal(clipped.peakAbs, 32_767);
  assert.equal(analyzePcm16(tone.subarray(0, 3)).reasonCode, "pcm_odd_length");
  assert.equal(analyzePcm16(new Uint8Array(0)).reasonCode, "pcm_empty");
  assert.equal(analyzePcm16("x").reasonCode, "invalid_pcm_bytes");
  assert.deepEqual([...decodePcm16Mono16k(encodePcm16Mono16k([1, -1, 32_767, -32_768]))], [1, -1, 32_767, -32_768]);
  assert.throws(() => decodePcm16Mono16k(new Uint8Array(3)), /pcm_odd_length/);
});

test("playback validation passes clean 16kHz mono audio and enforces every threshold", () => {
  const tone = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const clean = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: REFERENCE,
    referenceText: REFERENCE,
  });
  assert.equal(clean.status, STATUS_PASSED);
  assert.equal(clean.metrics.cer, 0);
  assert.equal(clean.metrics.clippingCount, 0);
  assert.equal(clean.metrics.durationRatio, 1);
  assert.equal(Object.hasOwn(clean.metrics, "text"), false);

  for (const [durationMs, expectedStatus] of [
    [950, STATUS_PASSED],
    [1_050, STATUS_PASSED],
    [940, STATUS_FAILED],
    [1_060, STATUS_FAILED],
  ]) {
    const result = evaluatePlaybackValidation({
      pcmBytes: synthesizePcm16Tone({ durationMs, amplitude: 12_000 }),
      expectedDurationMs: 1_000,
      transcript: REFERENCE,
      referenceText: REFERENCE,
    });
    assert.equal(result.status, expectedStatus, String(durationMs));
    if (expectedStatus === STATUS_FAILED) assert.ok(result.failureCodes.includes("duration_ratio_out_of_range"));
  }

  const clipped = evaluatePlaybackValidation({
    pcmBytes: clipPcm16At(tone, 10),
    expectedDurationMs: 1_000,
    transcript: REFERENCE,
    referenceText: REFERENCE,
  });
  assert.equal(clipped.status, STATUS_FAILED);
  assert.ok(clipped.failureCodes.includes("clipping_detected"));

  const silent = evaluatePlaybackValidation({
    pcmBytes: encodePcm16Mono16k(new Int16Array(16_000)),
    expectedDurationMs: 1_000,
    transcript: REFERENCE,
    referenceText: REFERENCE,
  });
  assert.equal(silent.status, STATUS_FAILED);
  assert.ok(silent.failureCodes.includes("playback_silent"));

  const cerPass = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: mutate([[0, "甲"]]),
    referenceText: REFERENCE,
  });
  assert.equal(cerPass.status, STATUS_PASSED);
  assert.equal(cerPass.metrics.cer, 0.1);

  const cerFail = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: mutate([
      [0, "甲"],
      [1, "乙"],
    ]),
    referenceText: REFERENCE,
  });
  assert.equal(cerFail.status, STATUS_FAILED);
  assert.ok(cerFail.failureCodes.includes("playback_cer_exceeded"));

  const wrongFormat = evaluatePlaybackValidation({
    pcmBytes: tone,
    expectedDurationMs: 1_000,
    transcript: REFERENCE,
    referenceText: REFERENCE,
    format: { sampleRate: 48_000, channels: 1, encoding: "pcm_s16le" },
  });
  assert.equal(wrongFormat.status, STATUS_FAILED);
  assert.deepEqual(wrongFormat.failureCodes, ["invalid_pcm_format"]);
});

test("ERLE power ratio and double-talk CER enforce 15 dB and 0.20 boundaries", () => {
  const echoPcm = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const above = computeErleDb({ echoPcm, residualPcm: scalePcm16(echoPcm, 0.15) });
  assert.equal(above.ok, true);
  assert.ok(above.erleDb > 15);
  const aboveResult = evaluateErle({ echoPcm, residualPcm: scalePcm16(echoPcm, 0.15) });
  assert.equal(aboveResult.status, STATUS_PASSED);
  assert.equal(aboveResult.metrics.thresholdErleDb, 15);

  const below = evaluateErle({ echoPcm, residualPcm: scalePcm16(echoPcm, 0.18) });
  assert.equal(below.status, STATUS_FAILED);
  assert.ok(below.metrics.erleDb < 15);
  assert.ok(below.failureCodes.includes("erle_below_threshold"));

  const silentEcho = evaluateErle({
    echoPcm: encodePcm16Mono16k(new Int16Array(16_000)),
    residualPcm: scalePcm16(echoPcm, 0.1),
  });
  assert.equal(silentEcho.status, STATUS_FAILED);
  assert.deepEqual(silentEcho.failureCodes, ["erle_echo_silent"]);

  const zeroResidual = computeErleDb({
    echoPcm,
    residualPcm: encodePcm16Mono16k(new Int16Array(16_000)),
  });
  assert.equal(zeroResidual.ok, true);
  assert.equal(zeroResidual.erleDb, 120);
  assert.equal(zeroResidual.ceiling, true);

  assert.equal(evaluateDoubleTalkCer({ referenceText: REFERENCE, transcript: REFERENCE }).status, STATUS_PASSED);
  const boundary = evaluateDoubleTalkCer({
    referenceText: REFERENCE,
    transcript: mutate([
      [0, "甲"],
      [1, "乙"],
    ]),
  });
  assert.equal(boundary.status, STATUS_PASSED);
  assert.equal(boundary.metrics.cer, 0.2);
  const exceeded = evaluateDoubleTalkCer({
    referenceText: REFERENCE,
    transcript: mutate([
      [0, "甲"],
      [1, "乙"],
      [2, "丙"],
    ]),
  });
  assert.equal(exceeded.status, STATUS_FAILED);
  assert.deepEqual(exceeded.failureCodes, ["double_talk_cer_exceeded"]);
});

test("false bargein baseline tracks per-round rate and rejects unfrozen or vague thresholds", () => {
  const boundaryRounds = [
    { round: 1, falseBargeinEvents: 1, playbackWindows: 5 },
    { round: 2, falseBargeinEvents: 0, playbackWindows: 5 },
    { round: 3, falseBargeinEvents: 0, playbackWindows: 5 },
    { round: 4, falseBargeinEvents: 0, playbackWindows: 5 },
    { round: 5, falseBargeinEvents: 1, playbackWindows: 5 },
  ];
  const boundary = evaluateFalseBargeinBaseline({ rounds: boundaryRounds, threshold: DETERMINISTIC_FROZEN_THRESHOLD });
  assert.equal(boundary.status, STATUS_PASSED);
  assert.equal(boundary.metrics.rate, 0.08);
  assert.equal(boundary.metrics.falseBargeinEvents, 2);
  assert.equal(boundary.metrics.totalWindows, 25);
  assert.equal(boundary.metrics.rounds.length, 5);
  assert.deepEqual(
    boundary.metrics.rounds.map((entry) => entry.rate),
    [0.2, 0, 0, 0, 0.2],
  );
  assert.equal(validateFrozenFalseBargeinThreshold(DETERMINISTIC_FROZEN_THRESHOLD).ok, true);

  const exceeded = evaluateFalseBargeinBaseline({
    rounds: [
      { round: 1, falseBargeinEvents: 1, playbackWindows: 5 },
      { round: 2, falseBargeinEvents: 1, playbackWindows: 5 },
      { round: 3, falseBargeinEvents: 1, playbackWindows: 5 },
      { round: 4, falseBargeinEvents: 0, playbackWindows: 5 },
      { round: 5, falseBargeinEvents: 0, playbackWindows: 5 },
    ],
    threshold: DETERMINISTIC_FROZEN_THRESHOLD,
  });
  assert.equal(exceeded.status, STATUS_FAILED);
  assert.deepEqual(exceeded.failureCodes, ["false_bargein_rate_exceeded"]);
  assert.equal(exceeded.metrics.rate, 0.12);

  const unfrozen = evaluateFalseBargeinBaseline({ rounds: boundaryRounds, threshold: { falseBargeinRateMax: 0.08 } });
  assert.equal(unfrozen.status, STATUS_FAILED);
  assert.deepEqual(unfrozen.failureCodes, ["false_bargein_threshold_unfrozen"]);
  const vague = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds,
    threshold: { frozen: false, falseBargeinRateMax: 0, tolerance: 0 },
  });
  assert.equal(vague.status, STATUS_FAILED);
  assert.deepEqual(vague.failureCodes, ["false_bargein_threshold_unfrozen"]);
  assert.equal(validateFrozenFalseBargeinThreshold({ tolerance: 0 }).reasonCode, "false_bargein_threshold_unfrozen");

  const roundsShort = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds.slice(0, 2),
    threshold: DETERMINISTIC_FROZEN_THRESHOLD,
  });
  assert.deepEqual(roundsShort.failureCodes, ["false_bargein_rounds_insufficient"]);
  const calibrationShort = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds,
    threshold: { ...DETERMINISTIC_FROZEN_THRESHOLD, calibratedRounds: 2 },
  });
  assert.deepEqual(calibrationShort.failureCodes, ["false_bargein_calibration_rounds_insufficient"]);
  const belowBaseline = evaluateFalseBargeinBaseline({
    rounds: boundaryRounds,
    threshold: { ...DETERMINISTIC_FROZEN_THRESHOLD, falseBargeinRateMax: 0.02 },
  });
  assert.deepEqual(belowBaseline.failureCodes, ["false_bargein_threshold_below_baseline"]);
  const scriptMismatch = evaluateFalseBargeinBaseline({
    rounds: [{ round: 1, falseBargeinEvents: 0, playbackWindows: 3 }],
    threshold: DETERMINISTIC_FROZEN_THRESHOLD,
  });
  assert.deepEqual(scriptMismatch.failureCodes, ["false_bargein_script_mismatch"]);

  const frozen = freezeFalseBargeinThreshold({ rounds: boundaryRounds, calibrationId: "calibration_fixture" });
  assert.equal(frozen.ok, true);
  assert.equal(frozen.threshold.frozen, true);
  assert.equal(frozen.threshold.calibratedRounds, 5);
  assert.equal(frozen.threshold.observedBaselineRate, 0.08);
  assert.equal(frozen.threshold.falseBargeinRateMax, 0.12);
  assert.equal(frozen.threshold.falseBargeinRateMax, Math.round((0.08 + FALSE_BARGEIN_CALIBRATION_MARGIN) * 1e6) / 1e6);
  assert.equal(
    freezeFalseBargeinThreshold({ rounds: boundaryRounds.slice(0, 2), calibrationId: "x" }).reasonCode,
    "false_bargein_calibration_rounds_insufficient",
  );
  assert.equal(
    freezeFalseBargeinThreshold({ rounds: boundaryRounds, calibrationId: "bad id!" }).reasonCode,
    "invalid_calibration_id",
  );
});

test("acoustic verdict qualifies only same-origin WebView2 AudioContext and fails closed for WinMM", () => {
  const metrics = cleanMetrics();
  const qualified = evaluateAcousticAecVerdict({ playbackMode: QUALIFIED_PLAYBACK_MODE, ...metrics });
  assert.equal(qualified.status, STATUS_PASSED);
  assert.equal(qualified.aecPassEligible, true);
  assert.equal(qualified.playbackMode, QUALIFIED_PLAYBACK_MODE);

  const winmm = evaluateAcousticAecVerdict({ playbackMode: PLAYBACK_MODES.WINMM, ...metrics });
  assert.equal(winmm.status, STATUS_FAILED);
  assert.equal(winmm.aecPassEligible, false);
  assert.deepEqual(winmm.failureCodes, ["winmm_playback_cannot_mark_aec_pass"]);
  assert.equal(metrics.playback.status, STATUS_PASSED);
  assert.equal(metrics.erle.status, STATUS_PASSED);
  assert.equal(metrics.doubleTalk.status, STATUS_PASSED);
  assert.equal(metrics.falseBargein.status, STATUS_PASSED);

  const missing = evaluateAcousticAecVerdict({ playbackMode: undefined, ...metrics });
  assert.equal(missing.status, STATUS_FAILED);
  assert.deepEqual(missing.failureCodes, ["playback_mode_missing"]);
  const unqualified = evaluateAcousticAecVerdict({ playbackMode: "wasapi_loopback_harness", ...metrics });
  assert.equal(unqualified.status, STATUS_FAILED);
  assert.deepEqual(unqualified.failureCodes, ["playback_mode_unqualified"]);

  const failedErle = evaluateAcousticAecVerdict({
    playbackMode: QUALIFIED_PLAYBACK_MODE,
    ...metrics,
    erle: { status: STATUS_FAILED, ok: false, failureCodes: ["erle_below_threshold"] },
  });
  assert.equal(failedErle.status, STATUS_FAILED);
  assert.equal(failedErle.aecPassEligible, false);
  assert.ok(failedErle.failureCodes.includes("erle_below_threshold"));
});

test("check mode gate passes every deterministic check and every falsifier rejects", () => {
  const report = runAcousticAecGate({ mode: MODE_CHECK });
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, MODE_CHECK);
  assert.equal(report.evidenceLevel, CHECK_EVIDENCE_LEVEL);
  assert.equal(report.status, STATUS_PASSED);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
  for (const check of report.checks) {
    assert.equal(check.status, STATUS_PASSED, `${check.id} did not pass`);
    assert.ok(check.cases.length > 0, `${check.id} has no cases`);
    const falsifiers = check.cases.filter((entry) => entry.expected === "rejected");
    assert.ok(falsifiers.length > 0, `${check.id} has no falsifier`);
    for (const entry of check.cases) {
      assert.equal(entry.status, STATUS_PASSED, `${check.id}/${entry.id}: ${JSON.stringify(entry)}`);
      if (entry.expected === "rejected") {
        assert.equal(entry.verdict, STATUS_FAILED, `${entry.id} was not rejected`);
        assert.ok(
          entry.failureCodes.includes(entry.expectedFailureCode),
          `${entry.id} missed ${entry.expectedFailureCode}`,
        );
      }
    }
  }
  const serialized = JSON.stringify(report);
  for (const utterance of FIXED_UTTERANCES) {
    assert.equal(serialized.includes(utterance.text), false);
    assert.equal(serialized.includes(normalizeChineseForCer(utterance.text)), false);
  }
  assert.equal(serialized.includes("pcmBytes"), false);
  assert.equal(serialized.includes("referenceText"), false);
  assert.equal(serialized.includes('"transcript"'), false);
  assert.equal(exitCodeForReport(report), EXIT_PASSED);
  assert.throws(() => runAcousticAecGate({ mode: "bogus" }), /invalid_gate_mode/);
});

test("CLI --mode check --json exits 0 with a passing JSON report", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "check", "--json"], {
    encoding: "utf8",
    env: process.env,
  });
  assert.equal(run.status, EXIT_PASSED, run.stderr);
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.includes("\r"), false);
  const report = JSON.parse(run.stdout);
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, MODE_CHECK);
  assert.equal(report.status, STATUS_PASSED);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
});

test("CLI --mode calibrate --json without hardware is honest not_measured with zero side effects", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "calibrate", "--json"], {
    encoding: "utf8",
    env: { ...process.env, MIMO_API_KEY: "", GROQ_API_KEY: "", GAMEBUDDY_WASAPI_LOOPBACK_TOOL: "" },
  });
  assert.equal(run.status, EXIT_NOT_MEASURED, run.stderr);
  assert.equal(run.stderr, "");
  const report = JSON.parse(run.stdout);
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, MODE_CALIBRATE);
  assert.equal(report.evidenceLevel, CALIBRATE_EVIDENCE_LEVEL);
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.ok([CALIBRATION_REASONS.platform, CALIBRATION_REASONS.capture].includes(report.reasonCode));
  assert.deepEqual(report.calibration, { frozen: false, threshold: null, hardwareRequired: true });
  assert.deepEqual(report.sideEffects, { guiLaunched: false, paidApiCalls: 0 });
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
  for (const check of report.checks) {
    assert.equal(check.status, STATUS_NOT_MEASURED);
    assert.equal(check.reasonCode, report.reasonCode);
  }
  assert.equal(JSON.stringify(report).includes("pcmBytes"), false);
});

test("CLI --playback-mode auto|winmm|webview2 parses cleanly and keeps legacy args unchanged", () => {
  assert.deepEqual(PLAYBACK_MODE_SELECTIONS, { AUTO: "auto", WINMM: "winmm", WEBVIEW2: "webview2" });
  assert.deepEqual(parseCliArgs(["--mode", "check", "--json"]), { mode: "check", json: true, outPath: null });
  assert.deepEqual(parseCliArgs(["--mode=calibrate", "--out=report.json"]), {
    mode: "calibrate",
    json: false,
    outPath: "report.json",
  });
  assert.deepEqual(parseCliArgs(["--mode", "calibrate", "--playback-mode", "webview2", "--json"]), {
    mode: "calibrate",
    json: true,
    outPath: null,
    playbackMode: "webview2",
  });
  assert.deepEqual(parseCliArgs(["--mode", "check", "--playback-mode=winmm"]), {
    mode: "check",
    json: false,
    outPath: null,
    playbackMode: "winmm",
  });
  assert.deepEqual(parseCliArgs(["--mode", "calibrate", "--playback-mode", "auto"]), {
    mode: "calibrate",
    json: false,
    outPath: null,
    playbackMode: "auto",
  });
  assert.equal(parseCliArgs(["--mode", "calibrate", "--playback-mode"]).error, "missing_playback_mode");
  assert.equal(parseCliArgs(["--mode", "calibrate", "--playback-mode", "wasapi"]).error, "invalid_playback_mode");

  const help = spawnSync(process.execPath, [SCRIPT_PATH, "--help"], { encoding: "utf8", env: process.env });
  assert.equal(help.status, EXIT_PASSED);
  assert.ok(help.stdout.includes("--playback-mode auto|winmm|webview2"));

  const stdout = [];
  const stderr = [];
  const code = runCli(["--mode", "calibrate", "--playback-mode", "webview2", "--json"], {
    platform: "linux",
    stdout: { write: (chunk) => stdout.push(chunk) },
    stderr: { write: (chunk) => stderr.push(chunk) },
  });
  assert.equal(code, EXIT_NOT_MEASURED);
  assert.deepEqual(stderr, []);
  const report = JSON.parse(stdout.join(""));
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(report.reasonCode, CALIBRATION_REASONS.platform);
  for (const check of report.checks) assert.equal(check.status, STATUS_NOT_MEASURED);

  const bad = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "calibrate", "--playback-mode", "bogus", "--json"], {
    encoding: "utf8",
    env: process.env,
  });
  assert.equal(bad.status, EXIT_NOT_MEASURED);
  assert.ok(bad.stderr.includes("invalid_playback_mode"));
  assert.equal(bad.stdout.includes("bogus"), false);
});

test("CLI --mode calibrate --json --out writes the nested JSON report to disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-acoustic-aec-gate-test-"));
  try {
    const outPath = join(dir, "nested", "calibrate.json");
    const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "calibrate", "--json", "--out", outPath], {
      encoding: "utf8",
      env: { ...process.env, MIMO_API_KEY: "", GROQ_API_KEY: "", GAMEBUDDY_WASAPI_LOOPBACK_TOOL: "" },
    });
    assert.equal(run.status, EXIT_NOT_MEASURED, run.stderr);
    assert.equal(run.stderr, "");
    assert.deepEqual(JSON.parse(readFileSync(outPath, "utf8")), JSON.parse(run.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI --help exits 0 and documents modes, out, not_measured and WinMM exclusion", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--help"], { encoding: "utf8", env: process.env });
  assert.equal(run.status, EXIT_PASSED);
  assert.equal(run.stderr, "");
  assert.ok(run.stdout.includes("--mode check|calibrate"));
  assert.ok(run.stdout.includes("--out <path>"));
  assert.ok(run.stdout.includes("not_measured"));
  assert.ok(run.stdout.includes("exit codes"));
  assert.ok(run.stdout.includes("WinMM playback mode can never be marked as an AEC pass"));
});

test("CLI parsing validates modes and out, and never echoes an unknown sentinel", () => {
  assert.deepEqual(parseCliArgs(["--mode", "check", "--json"]), { mode: "check", json: true, outPath: null });
  assert.deepEqual(parseCliArgs(["--mode=calibrate", "--out=report.json"]), {
    mode: "calibrate",
    json: false,
    outPath: "report.json",
  });
  assert.deepEqual(parseCliArgs(["--help"]), { help: true });
  assert.equal(parseCliArgs([]).error, "invalid_mode");
  assert.equal(parseCliArgs(["--mode", "probe"]).error, "invalid_mode");
  assert.equal(parseCliArgs(["--mode", "check", "--out"]).error, "missing_out_path");
  assert.equal(parseCliArgs(["--mode"]).error, "missing_mode");
  const sentinel = "ARG_SENTINEL_SECRET_91";
  assert.equal(parseCliArgs(["--mode", "check", `--${sentinel}`]).error, "unknown_argument");
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "check", `--${sentinel}`], {
    encoding: "utf8",
    env: process.env,
  });
  assert.equal(run.status, EXIT_NOT_MEASURED);
  assert.equal(run.stderr.includes(sentinel), false);
  assert.equal(run.stdout.includes(sentinel), false);
});

test("runCli library API returns explicit codes and formatReportText is content-free", () => {
  const out = [];
  const err = [];
  const code = runCli(["--mode", "check", "--json"], {
    stdout: { write: (chunk) => out.push(chunk) },
    stderr: { write: (chunk) => err.push(chunk) },
  });
  assert.equal(code, EXIT_PASSED);
  assert.deepEqual(err, []);
  const report = JSON.parse(out.join(""));
  assert.equal(report.status, STATUS_PASSED);
  const text = formatReportText(report);
  assert.ok(text.includes("status=passed"));
  for (const id of CHECK_IDS) assert.ok(text.includes(`check ${id}`), id);
  assert.equal(text.includes(FIXED_UTTERANCES[0].text), false);
  assert.equal(
    formatReportText({ ...report, checks: [], calibration: { frozen: false, threshold: null } }).includes(
      "not_measured",
    ),
    true,
  );
  assert.equal(exitCodeForReport({ status: STATUS_FAILED }), EXIT_FAILED);
  assert.equal(exitCodeForReport({ status: STATUS_NOT_MEASURED }), EXIT_NOT_MEASURED);
  assert.throws(() => runAcousticAecGate({ mode: "bad" }), /invalid_gate_mode/);
});

test("calibrate prerequisites and injected adapter freeze a baseline threshold", () => {
  assert.deepEqual(probeCalibrationPrerequisites({ platform: "linux", adapter: { collectCalibration() {} } }), {
    ready: false,
    reasonCode: CALIBRATION_REASONS.platform,
  });
  assert.deepEqual(probeCalibrationPrerequisites({ platform: "win32" }), {
    ready: false,
    reasonCode: CALIBRATION_REASONS.capture,
  });
  let observations = calibrateObservations();
  const passed = runAcousticAecGate({
    mode: MODE_CALIBRATE,
    platform: "win32",
    adapter: { collectCalibration: () => observations },
  });
  assert.equal(passed.status, STATUS_PASSED);
  assert.equal(passed.mode, MODE_CALIBRATE);
  assert.equal(passed.calibration.frozen, true);
  assert.equal(passed.calibration.calibratedRounds, MIN_CALIBRATION_ROUNDS);
  assert.equal(passed.calibration.observedBaselineRate, 0);
  assert.equal(passed.calibration.threshold.frozen, true);
  assert.equal(passed.calibration.threshold.calibrationId, "wave25_b_calibrate_test");
  assert.equal(passed.calibration.threshold.falseBargeinRateMax, FALSE_BARGEIN_CALIBRATION_MARGIN);
  assert.ok(passed.checks.every((entry) => entry.status === STATUS_PASSED));
  assert.deepEqual(passed.sideEffects, { guiLaunched: false, paidApiCalls: 0 });
  const serialized = JSON.stringify(passed);
  assert.equal(serialized.includes(FIXED_UTTERANCES[0].text), false);
  assert.equal(serialized.includes("pcmBytes"), false);

  const winmm = runAcousticAecGate({
    mode: MODE_CALIBRATE,
    platform: "win32",
    adapter: { collectCalibration: () => calibrateObservations({ playbackMode: PLAYBACK_MODES.WINMM }) },
  });
  assert.equal(winmm.status, STATUS_FAILED);
  assert.equal(winmm.reasonCode, "winmm_playback_cannot_mark_aec_pass");
  assert.equal(winmm.calibration.frozen, true);

  const throwing = runAcousticAecGate({
    mode: MODE_CALIBRATE,
    platform: "win32",
    adapter: {
      collectCalibration() {
        throw new Error("calibration_capture_failed");
      },
    },
  });
  assert.equal(throwing.status, STATUS_FAILED);
  assert.equal(throwing.reasonCode, "calibration_capture_failed");
  assert.equal(
    throwing.checks.every((entry) => entry.status === STATUS_FAILED),
    true,
  );

  const nonWindows = runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "linux" });
  assert.equal(nonWindows.status, STATUS_NOT_MEASURED);
  assert.equal(nonWindows.reasonCode, CALIBRATION_REASONS.platform);
});

const WASAPI_CREDENTIALS = Object.freeze({
  MIMO_API_KEY: "mimo_key_value_123456",
  GROQ_API_KEY: "groq_key_value_123456",
});

function makeCanonicalWav(samples, overrides = {}) {
  const sampleRate = overrides.sampleRate ?? PCM_SPEC.sampleRate;
  const channels = overrides.channels ?? PCM_SPEC.channels;
  const bitsPerSample = overrides.bitsPerSample ?? 16;
  const audioFormat = overrides.audioFormat ?? 1;
  const dataBytes = samples.length * 2;
  const bytes = new Uint8Array(overrides.byteLength ?? 44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset, text) => {
    for (let index = 0; index < text.length; index += 1) bytes[offset + index] = text.charCodeAt(index);
  };
  writeAscii(0, overrides.riff ?? "RIFF");
  view.setUint32(4, overrides.riffSize ?? 36 + dataBytes, true);
  writeAscii(8, overrides.wave ?? "WAVE");
  writeAscii(12, overrides.fmtTag ?? "fmt ");
  view.setUint32(16, overrides.fmtSize ?? 16, true);
  view.setUint16(20, audioFormat, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, overrides.byteRate ?? sampleRate * channels * 2, true);
  view.setUint16(32, overrides.blockAlign ?? channels * 2, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, overrides.dataTag ?? "data");
  view.setUint32(40, overrides.dataBytes ?? dataBytes, true);
  for (let index = 0; index < samples.length; index += 1) {
    const offset = 44 + index * 2;
    if (offset + 1 < bytes.byteLength) view.setInt16(offset, samples[index], true);
  }
  return bytes;
}

function probeJson(overrides = {}) {
  return JSON.stringify({
    schema: WASAPI_LOOPBACK_SCHEMA,
    ok: true,
    renderEndpointId: "{0.0.0.00000000}.{render-guid}",
    micEndpointId: "{0.0.1.00000000}.{mic-guid}",
    ...overrides,
  });
}

function recordSummaryJson(overrides = {}) {
  return JSON.stringify({
    schema: WASAPI_LOOPBACK_SCHEMA,
    ok: true,
    sampleRate: PCM_SPEC.sampleRate,
    channels: PCM_SPEC.channels,
    loopbackFrames: 4_800,
    micFrames: 4_800,
    silentPackets: 3,
    elapsedMs: 301,
    ...overrides,
  });
}

test("WASAPI loopback probe and record JSON parsing accepts the tool schema and fails closed on drift", () => {
  assert.deepEqual(parseWasapiLoopbackProbeOutput(`${probeJson()}\n`), {
    ok: true,
    renderEndpointId: "{0.0.0.00000000}.{render-guid}",
    micEndpointId: "{0.0.1.00000000}.{mic-guid}",
  });
  assert.equal(parseWasapiLoopbackProbeOutput("not-json").reasonCode, "wasapi_loopback_output_invalid_json");
  assert.equal(parseWasapiLoopbackProbeOutput("").reasonCode, "wasapi_loopback_output_invalid_json");
  assert.equal(
    parseWasapiLoopbackProbeOutput(probeJson({ schema: "other-schema" })).reasonCode,
    "wasapi_loopback_output_schema_mismatch",
  );
  assert.equal(
    parseWasapiLoopbackProbeOutput(
      JSON.stringify({ schema: WASAPI_LOOPBACK_SCHEMA, ok: false, error: "render_endpoint_unavailable" }),
    ).reasonCode,
    "wasapi_loopback_tool_error:render_endpoint_unavailable",
  );
  assert.equal(
    parseWasapiLoopbackProbeOutput(probeJson({ renderEndpointId: "" })).reasonCode,
    "wasapi_loopback_probe_endpoint_invalid",
  );
  assert.equal(
    parseWasapiLoopbackProbeOutput(probeJson({ micEndpointId: "bad\nendpoint" })).reasonCode,
    "wasapi_loopback_probe_endpoint_invalid",
  );

  const parsed = parseWasapiLoopbackRecordSummary(`${recordSummaryJson()}\n`);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.summary, {
    sampleRate: 16_000,
    channels: 1,
    loopbackFrames: 4_800,
    micFrames: 4_800,
    silentPackets: 3,
    elapsedMs: 301,
  });
  assert.equal(
    parseWasapiLoopbackRecordSummary(recordSummaryJson({ sampleRate: 48_000 })).reasonCode,
    "wasapi_loopback_record_format_invalid",
  );
  assert.equal(
    parseWasapiLoopbackRecordSummary(recordSummaryJson({ channels: 2 })).reasonCode,
    "wasapi_loopback_record_format_invalid",
  );
  assert.equal(
    parseWasapiLoopbackRecordSummary(recordSummaryJson({ loopbackFrames: -1 })).reasonCode,
    "wasapi_loopback_record_summary_invalid",
  );
  assert.equal(
    parseWasapiLoopbackRecordSummary(recordSummaryJson({ micFrames: 0 })).reasonCode,
    "wasapi_loopback_record_summary_invalid",
  );
  assert.equal(
    parseWasapiLoopbackRecordSummary(recordSummaryJson({ elapsedMs: 1.5 })).reasonCode,
    "wasapi_loopback_record_summary_invalid",
  );
  assert.equal(
    parseWasapiLoopbackRecordSummary(recordSummaryJson({ ok: false, error: "mic_endpoint_unavailable" })).reasonCode,
    "wasapi_loopback_tool_error:mic_endpoint_unavailable",
  );
  assert.equal(parseWasapiLoopbackRecordSummary("[]").reasonCode, "wasapi_loopback_output_invalid_json");
});

test("WASAPI loopback WAV parsing enforces canonical 16 kHz mono PCM16 layout", () => {
  const samples = Int16Array.from([0, 1, -1, 12_345, -12_345]);
  const wav = makeCanonicalWav(samples);
  const parsed = parseWasapiLoopbackWav(wav);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.format, { sampleRate: 16_000, channels: 1, bitsPerSample: 16, encoding: "pcm_s16le" });
  assert.equal(parsed.frameCount, samples.length);
  assert.equal(parsed.pcmBytes.byteLength, samples.length * 2);
  const view = new DataView(parsed.pcmBytes.buffer, parsed.pcmBytes.byteOffset, parsed.pcmBytes.byteLength);
  assert.deepEqual(
    Array.from({ length: samples.length }, (_, index) => view.getInt16(index * 2, true)),
    Array.from(samples),
  );

  assert.equal(parseWasapiLoopbackWav("not-bytes").reasonCode, "wasapi_wav_bytes_invalid");
  assert.equal(parseWasapiLoopbackWav(new Uint8Array(43)).reasonCode, "wasapi_wav_header_invalid");
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { riff: "RIFX" })).reasonCode,
    "wasapi_wav_header_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { fmtSize: 18 })).reasonCode,
    "wasapi_wav_header_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { dataTag: "junk" })).reasonCode,
    "wasapi_wav_header_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { riffSize: 36 + samples.length * 2 + 2 })).reasonCode,
    "wasapi_wav_header_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { audioFormat: 3 })).reasonCode,
    "wasapi_wav_format_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { channels: 2 })).reasonCode,
    "wasapi_wav_format_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { sampleRate: 24_000 })).reasonCode,
    "wasapi_wav_format_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { bitsPerSample: 24 })).reasonCode,
    "wasapi_wav_format_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { byteRate: 48_000 })).reasonCode,
    "wasapi_wav_format_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { blockAlign: 4 })).reasonCode,
    "wasapi_wav_format_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { dataBytes: 1 })).reasonCode,
    "wasapi_wav_data_length_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav([], { riffSize: 36, dataBytes: 0 })).reasonCode,
    "wasapi_wav_data_length_invalid",
  );
  assert.equal(
    parseWasapiLoopbackWav(makeCanonicalWav(samples, { dataBytes: samples.length * 2 - 2 })).reasonCode,
    "wasapi_wav_data_length_invalid",
  );

  const windowPcm = extractPlaybackWindowPcm(
    encodePcm16Mono16k(
      Int16Array.from([
        ...new Int16Array(160),
        ...decodePcm16Mono16k(synthesizePcm16Tone({ durationMs: 10, amplitude: 10_000 })),
      ]),
    ),
    160,
  );
  const windowView = new DataView(windowPcm.buffer);
  assert.equal(windowPcm.byteLength, 320);
  assert.ok(Math.abs(windowView.getInt16(0, true)) > 4);
});

test("WASAPI calibration adapter reports honest not_measured when the tool or credentials are absent", () => {
  assert.deepEqual(
    probeWasapiCalibrationPrerequisites({
      platform: "win32",
      env: WASAPI_CREDENTIALS,
      toolPath: "C:\\fixture\\wasapi-loopback-tool.exe",
      fileExists: () => true,
    }),
    { ready: true, reasonCode: null, toolPath: "C:\\fixture\\wasapi-loopback-tool.exe" },
  );
  assert.deepEqual(
    probeWasapiCalibrationPrerequisites({
      platform: "win32",
      env: WASAPI_CREDENTIALS,
      toolPath: "C:\\fixture\\missing.exe",
      fileExists: () => false,
    }),
    { ready: false, reasonCode: CALIBRATION_REASONS.capture },
  );
  assert.deepEqual(
    probeWasapiCalibrationPrerequisites({
      platform: "linux",
      env: WASAPI_CREDENTIALS,
      toolPath: "C:\\fixture\\wasapi-loopback-tool.exe",
      fileExists: () => true,
    }),
    { ready: false, reasonCode: CALIBRATION_REASONS.platform },
  );

  const resolvedOverride = resolveWasapiLoopbackToolPath({
    env: { [WASAPI_TOOL_ENV]: "C:\\tools\\wasapi\\custom.exe" },
    fileExists: (candidate) => candidate === "C:\\tools\\wasapi\\custom.exe",
  });
  assert.equal(resolvedOverride, "C:\\tools\\wasapi\\custom.exe");
  assert.equal(
    resolveWasapiLoopbackToolPath({ env: { [WASAPI_TOOL_ENV]: "C:\\tools\\missing.exe" }, fileExists: () => false }),
    null,
  );

  const missingCases = [
    { env: {}, toolPath: "C:\\fixture\\wasapi-loopback-tool.exe", fileExists: () => true },
    { env: WASAPI_CREDENTIALS, toolPath: "C:\\fixture\\missing.exe", fileExists: () => false },
    {
      env: { MIMO_API_KEY: WASAPI_CREDENTIALS.MIMO_API_KEY },
      toolPath: "C:\\fixture\\wasapi-loopback-tool.exe",
      fileExists: () => true,
    },
    {
      env: { GROQ_API_KEY: WASAPI_CREDENTIALS.GROQ_API_KEY },
      toolPath: "C:\\fixture\\wasapi-loopback-tool.exe",
      fileExists: () => true,
    },
    {
      env: { MIMO_API_KEY: "short", GROQ_API_KEY: WASAPI_CREDENTIALS.GROQ_API_KEY },
      toolPath: "C:\\fixture\\wasapi-loopback-tool.exe",
      fileExists: () => true,
    },
  ];
  for (const options of missingCases) {
    const adapter = createWasapiCalibrationAdapter({ platform: "win32", ...options });
    assert.equal(adapter, null, JSON.stringify(options.env));
    const report = runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter });
    assert.equal(report.status, STATUS_NOT_MEASURED);
    assert.equal(report.reasonCode, CALIBRATION_REASONS.capture);
    assert.deepEqual(report.sideEffects, { guiLaunched: false, paidApiCalls: 0 });
    for (const check of report.checks) assert.equal(check.status, STATUS_NOT_MEASURED);
  }

  const missingEnv = { ...process.env };
  delete missingEnv.MIMO_API_KEY;
  delete missingEnv.GROQ_API_KEY;
  delete missingEnv[WASAPI_TOOL_ENV];
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "calibrate", "--json"], {
    encoding: "utf8",
    env: missingEnv,
  });
  assert.equal(run.status, EXIT_NOT_MEASURED, run.stderr);
  assert.equal(run.stderr, "");
  const report = JSON.parse(run.stdout);
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(report.reasonCode, CALIBRATION_REASONS.capture);
});

function createSyntheticWasapiAdapter({ micGain = 0.1, summaryOverrides = {}, wavBytesOverride = null } = {}) {
  const calls = { probe: 0, capture: 0, playback: 0, synthesize: 0, transcribe: 0 };
  let latestPlaybackPcm = null;
  const adapter = createWasapiCalibrationAdapter({
    platform: "win32",
    env: WASAPI_CREDENTIALS,
    toolPath: "C:\\fixture\\wasapi-loopback-tool.exe",
    fileExists: () => true,
    calibrationId: "wasapi_loopback_synthetic",
    async runTool({ args }) {
      calls.probe += 1;
      assert.deepEqual(args, ["--mode", "probe"]);
      return { status: 0, stdout: `${probeJson()}\n`, stderr: "" };
    },
    async synthesizeUtterance({ utterance, index }) {
      calls.synthesize += 1;
      assert.equal(utterance.id, FIXED_UTTERANCES[index].id);
      const samples = decodePcm16Mono16k(synthesizePcm16Tone({ durationMs: 300, amplitude: 12_000, frequencyHz: 330 }));
      return encodePcm16Mono16k(samples);
    },
    async playPcm16({ pcmBytes }) {
      calls.playback += 1;
      latestPlaybackPcm = pcmBytes;
      assert.ok(pcmBytes instanceof Uint8Array);
      assert.ok(pcmBytes.byteLength > 0);
    },
    async transcribeAudio({ utterance, scope }) {
      calls.transcribe += 1;
      return scope === "mic" || scope === "loopback" ? utterance.text : "";
    },
    isFalseBargein: () => false,
    async captureStreams({ durationMs, during }) {
      calls.capture += 1;
      await during();
      const totalFrames = durationMs * (PCM_SPEC.sampleRate / 1_000);
      const leadFrames = WASAPI_CAPTURE_LEAD_MS * (PCM_SPEC.sampleRate / 1_000);
      const playbackSamples = decodePcm16Mono16k(latestPlaybackPcm);
      const loopback = new Int16Array(totalFrames);
      const mic = new Int16Array(totalFrames);
      loopback.set(playbackSamples, leadFrames);
      for (let index = 0; index < playbackSamples.length; index += 1) {
        mic[leadFrames + index] = Math.round(playbackSamples[index] * micGain);
      }
      const summary = {
        schema: WASAPI_LOOPBACK_SCHEMA,
        ok: true,
        sampleRate: PCM_SPEC.sampleRate,
        channels: PCM_SPEC.channels,
        loopbackFrames: totalFrames,
        micFrames: totalFrames,
        silentPackets: 0,
        elapsedMs: durationMs,
        ...summaryOverrides,
      };
      return {
        status: 0,
        stdout: JSON.stringify(summary),
        stderr: "",
        loopbackWavBytes:
          wavBytesOverride === "loopback-invalid"
            ? makeCanonicalWav(loopback, { riff: "NOPE" })
            : makeCanonicalWav(loopback),
        micWavBytes: makeCanonicalWav(mic),
      };
    },
  });
  return { adapter, calls };
}

test("WASAPI calibration adapter invokes probe, playback and capture seams and freezes a passing baseline", async () => {
  const { adapter, calls } = createSyntheticWasapiAdapter();
  assert.ok(adapter !== null);
  assert.equal(adapter.prerequisites.ready, true);
  const report = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter });
  assert.equal(report.status, STATUS_PASSED, JSON.stringify(report));
  assert.equal(report.mode, MODE_CALIBRATE);
  assert.equal(report.evidenceLevel, CALIBRATE_EVIDENCE_LEVEL);
  assert.equal(report.calibration.frozen, true);
  assert.equal(report.calibration.observedBaselineRate, 0);
  assert.equal(report.calibration.calibratedRounds, MIN_CALIBRATION_ROUNDS);
  assert.equal(report.calibration.threshold.frozen, true);
  assert.equal(report.calibration.threshold.calibrationId, "wasapi_loopback_synthetic");
  assert.equal(report.calibration.threshold.falseBargeinRateMax, FALSE_BARGEIN_CALIBRATION_MARGIN);
  assert.ok(
    report.checks.every((entry) => entry.status === STATUS_PASSED),
    JSON.stringify(report.checks),
  );
  assert.equal(calls.probe, 1);
  assert.equal(calls.synthesize, FIXED_UTTERANCES.length);
  assert.equal(calls.capture, FIXED_UTTERANCES.length * MIN_CALIBRATION_ROUNDS);
  assert.equal(calls.playback, FIXED_UTTERANCES.length * MIN_CALIBRATION_ROUNDS);
  assert.equal(calls.transcribe, FIXED_UTTERANCES.length * MIN_CALIBRATION_ROUNDS + FIXED_UTTERANCES.length);
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(FIXED_UTTERANCES[0].text), false);
  assert.equal(serialized.includes("pcmBytes"), false);
  assert.deepEqual(report.sideEffects, { guiLaunched: false, paidApiCalls: 0 });
});

test("WASAPI calibration adapter surfaces ERLE, malformed capture and schema failures as explicit failure codes", async () => {
  const { adapter: erleAdapter } = createSyntheticWasapiAdapter({ micGain: 0.2 });
  const erleReport = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter: erleAdapter });
  assert.equal(erleReport.status, STATUS_FAILED);
  assert.equal(erleReport.reasonCode, "erle_below_threshold");
  assert.equal(erleReport.calibration.frozen, true);

  const { adapter: wavAdapter } = createSyntheticWasapiAdapter({ wavBytesOverride: "loopback-invalid" });
  const wavReport = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter: wavAdapter });
  assert.equal(wavReport.status, STATUS_FAILED);
  assert.equal(wavReport.reasonCode, "loopback_wasapi_wav_header_invalid");

  const { adapter: mismatchAdapter } = createSyntheticWasapiAdapter({
    summaryOverrides: { loopbackFrames: 16_000 - 1 },
  });
  const mismatchReport = await runAcousticAecGate({
    mode: MODE_CALIBRATE,
    platform: "win32",
    adapter: mismatchAdapter,
  });
  assert.equal(mismatchReport.status, STATUS_FAILED);
  assert.equal(mismatchReport.reasonCode, "wasapi_loopback_frame_count_mismatch");

  const { adapter: schemaAdapter } = createSyntheticWasapiAdapter({ summaryOverrides: { schema: "drifted" } });
  const schemaReport = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter: schemaAdapter });
  assert.equal(schemaReport.status, STATUS_FAILED);
  assert.equal(schemaReport.reasonCode, "wasapi_loopback_output_schema_mismatch");
});

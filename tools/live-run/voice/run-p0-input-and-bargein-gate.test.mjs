import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ASR_NO_SPEECH_REASON,
  BARGE_IN_SCENARIOS,
  CHECK_BARGE_IN_STOP_TERMINAL_GATE,
  CHECK_EVIDENCE_LEVEL,
  CHECK_IDS,
  CHECK_LOOPBACK_ENDPOINT_REJECTION,
  CHECK_SILENCE_RMS_GATE,
  EXIT_NOT_MEASURED,
  EXIT_PASSED,
  INPUT_DEVICE_LOOPBACK_REJECTED,
  LIVE_EVIDENCE_LEVEL,
  LIVE_GATEWAY_PORT_ENV,
  LIVE_GATEWAY_TOKEN_ENV,
  LIVE_INPUT_DEVICE_ENV,
  LIVE_PREREQUISITE_REASONS,
  LOOPBACK_SCENARIOS,
  LOCAL_RMS_MODEL_REVISION,
  LOCAL_RMS_PROVIDER_ID,
  PCM_FORMAT,
  REPORT_SCHEMA,
  RMS_NO_SPEECH_THRESHOLD,
  SPEECH_STOP_NO_ACTIVE_JOB,
  SPEECH_STOP_TERMINAL_REASONS,
  SPEECH_STOP_TIMEOUT,
  SPEECH_STOP_UNKNOWN_AFTER_ADMISSION,
  STATUS_FAILED,
  STATUS_NOT_MEASURED,
  STATUS_PASSED,
  buildAsrFailureEvent,
  createCheckModeAdapter,
  createLiveGatewayAdapter,
  createLowNoiseWav,
  createSilenceWav,
  defaultRmsScenarios,
  evaluateBargeInStopObservation,
  evaluateBargeInStopTerminalCheck,
  evaluateLoopbackRejectionCheck,
  evaluateSilenceRmsCheck,
  measureWavRms,
  parseCliArgs,
  probeLivePrerequisites,
  runCli,
  runCliAsync,
  runInputAndBargeInGate,
  runInputAndBargeInGateLive,
} from "./run-p0-input-and-bargein-gate.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./run-p0-input-and-bargein-gate.mjs", import.meta.url));
const LIVE_ENV_KEYS = new Set([LIVE_GATEWAY_TOKEN_ENV, LIVE_GATEWAY_PORT_ENV, LIVE_INPUT_DEVICE_ENV]);

function stripLiveEnv(env = process.env) {
  const result = {};
  for (const [key, value] of Object.entries(env)) {
    if (!LIVE_ENV_KEYS.has(key.toUpperCase())) result[key] = value;
  }
  return result;
}

function checkById(report, id) {
  const check = report.checks.find((entry) => entry.id === id);
  assert.ok(check, `missing check ${id}`);
  return check;
}

test("silence and low-noise WAVs are canonical 16kHz mono PCM16 below the local RMS threshold", () => {
  const silenceAnalysis = measureWavRms(createSilenceWav());
  assert.equal(silenceAnalysis.ok, true);
  assert.deepEqual(silenceAnalysis.format, PCM_FORMAT);
  assert.equal(silenceAnalysis.durationMs, 1_000);
  assert.equal(silenceAnalysis.rms, 0);

  const lowNoiseAnalysis = measureWavRms(createLowNoiseWav());
  assert.equal(lowNoiseAnalysis.ok, true);
  assert.deepEqual(lowNoiseAnalysis.format, PCM_FORMAT);
  assert.equal(lowNoiseAnalysis.durationMs, 1_000);
  assert.ok(lowNoiseAnalysis.rms > 0);
  assert.ok(lowNoiseAnalysis.rms < RMS_NO_SPEECH_THRESHOLD);
});

test("measureWavRms rejects truncated and non-16k-mono-PCM16 WAV bytes", () => {
  assert.deepEqual(measureWavRms(createSilenceWav().subarray(0, 20)), {
    ok: false,
    reasonCode: "invalid_wav_header",
  });
  const wrongRate = new Uint8Array(createSilenceWav());
  new DataView(wrongRate.buffer).setUint32(24, 8_000, true);
  assert.equal(measureWavRms(wrongRate).reasonCode, "invalid_wav_format");
  const wrongChannels = new Uint8Array(createSilenceWav());
  new DataView(wrongChannels.buffer).setUint16(22, 2, true);
  assert.equal(measureWavRms(wrongChannels).reasonCode, "invalid_wav_format");
});

test("check mode passes silence and low-noise WAVs through local-rms-gate with exact asr_failure fields", () => {
  const report = runInputAndBargeInGate({ mode: "check" });
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, "check");
  assert.equal(report.evidenceLevel, CHECK_EVIDENCE_LEVEL);
  assert.equal(report.status, STATUS_PASSED);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
  assert.equal(report.checks.length, CHECK_IDS.length);

  const check = checkById(report, CHECK_SILENCE_RMS_GATE);
  assert.equal(check.status, STATUS_PASSED);
  const scenarioIds = defaultRmsScenarios().map((scenario) => scenario.id);
  assert.deepEqual(
    check.cases.map((entry) => entry.id),
    scenarioIds,
  );
  assert.equal(check.cases.length, scenarioIds.length);
  for (const entry of check.cases) {
    assert.equal(entry.status, STATUS_PASSED);
    assert.equal(entry.observed.type, "asr_failure");
    assert.notEqual(entry.observed.type, "final_transcript");
    assert.equal(entry.observed.providerId, LOCAL_RMS_PROVIDER_ID);
    assert.equal(entry.observed.modelRevision, LOCAL_RMS_MODEL_REVISION);
    assert.equal(entry.observed.reasonCode, ASR_NO_SPEECH_REASON);
    assert.ok(entry.wav.rms < RMS_NO_SPEECH_THRESHOLD);
  }
});

test("a fake adapter leaking final_transcript on silence fails Check 1 without logging transcript text", () => {
  const leaked = "TRANSCRIPT_LEAK_MARKER_7f3a";
  const base = createCheckModeAdapter();
  const fake = {
    ...base,
    runCaptureAsrGate({ sessionId, inputId, locale }) {
      return {
        type: "final_transcript",
        sessionId,
        sourceEventId: "source_leak",
        inputId,
        text: leaked,
        locale,
        providerId: LOCAL_RMS_PROVIDER_ID,
        modelRevision: LOCAL_RMS_MODEL_REVISION,
        timestampMs: 0,
        actualFormat: { sampleRate: PCM_FORMAT.sampleRate, channels: PCM_FORMAT.channels, encoding: "pcm_s16le" },
      };
    },
  };
  const check = evaluateSilenceRmsCheck({ adapter: fake });
  assert.equal(check.status, STATUS_FAILED);
  assert.equal(check.cases.length, defaultRmsScenarios().length);
  for (const entry of check.cases) {
    assert.equal(entry.status, STATUS_FAILED);
    assert.equal(entry.failureCode, "final_transcript_on_silence");
    assert.equal(entry.observed.type, "final_transcript");
  }
  assert.equal(JSON.stringify(check).includes(leaked), false);
  const report = runInputAndBargeInGate({ mode: "check", adapter: fake });
  assert.equal(report.status, STATUS_FAILED);
  assert.equal(JSON.stringify(report).includes(leaked), false);
});

test("a fake adapter with wrong providerId fails Check 1 and names the drift", () => {
  const base = createCheckModeAdapter();
  const fake = {
    ...base,
    runCaptureAsrGate({ sessionId, inputId, locale }) {
      return { ...buildAsrFailureEvent({ sessionId, inputId, locale }), providerId: "cloud-asr" };
    },
  };
  const check = evaluateSilenceRmsCheck({ adapter: fake });
  assert.equal(check.status, STATUS_FAILED);
  for (const entry of check.cases) {
    assert.equal(entry.status, STATUS_FAILED);
    assert.equal(entry.failureCode, "wrong_provider_id");
    assert.equal(entry.observed.providerId, "cloud-asr");
    assert.equal(entry.expected.providerId, LOCAL_RMS_PROVIDER_ID);
    assert.equal(entry.expected.modelRevision, LOCAL_RMS_MODEL_REVISION);
    assert.equal(entry.expected.reasonCode, ASR_NO_SPEECH_REASON);
  }
});

test("wrong modelRevision and wrong reasonCode each fail Check 1", () => {
  const base = createCheckModeAdapter();
  const wrongRevision = {
    ...base,
    runCaptureAsrGate({ sessionId, inputId, locale }) {
      return { ...buildAsrFailureEvent({ sessionId, inputId, locale }), modelRevision: "rms-v2" };
    },
  };
  const revisionCheck = evaluateSilenceRmsCheck({ adapter: wrongRevision });
  assert.equal(revisionCheck.status, STATUS_FAILED);
  for (const entry of revisionCheck.cases) {
    assert.equal(entry.failureCode, "wrong_model_revision");
    assert.equal(entry.observed.modelRevision, "rms-v2");
  }
  const wrongReason = {
    ...base,
    runCaptureAsrGate({ sessionId, inputId, locale }) {
      return { ...buildAsrFailureEvent({ sessionId, inputId, locale }), reasonCode: "asr_provider_failed" };
    },
  };
  const reasonCheck = evaluateSilenceRmsCheck({ adapter: wrongReason });
  assert.equal(reasonCheck.status, STATUS_FAILED);
  for (const entry of reasonCheck.cases) {
    assert.equal(entry.failureCode, "wrong_reason_code");
    assert.equal(entry.observed.reasonCode, "asr_provider_failed");
  }
});

test("explicit loopback and default-resolved loopback reject before ASR while non-loopback mic is allowed", () => {
  const report = runInputAndBargeInGate({ mode: "check" });
  const check = checkById(report, CHECK_LOOPBACK_ENDPOINT_REJECTION);
  assert.equal(check.status, STATUS_PASSED);
  const scenarioIds = LOOPBACK_SCENARIOS.map((scenario) => scenario.id);
  assert.deepEqual(
    check.cases.map((entry) => entry.id),
    scenarioIds,
  );
  assert.equal(check.cases.length, scenarioIds.length);

  const rejected = check.cases.filter((entry) => entry.expectation === "rejected");
  const expectedRejected = LOOPBACK_SCENARIOS.filter((scenario) => scenario.expectation === "rejected");
  assert.equal(rejected.length, expectedRejected.length);
  for (const entry of rejected) {
    assert.equal(entry.status, STATUS_PASSED);
    assert.equal(entry.accepted, false);
    assert.equal(entry.resolvedEndpoint.isLoopback, true);
    assert.equal(entry.reasonCode, INPUT_DEVICE_LOOPBACK_REJECTED);
    assert.equal(entry.asrInvoked, false);
  }

  const allowed = check.cases.find((entry) => entry.id === "non_loopback_mic");
  assert.ok(allowed);
  assert.equal(allowed.status, STATUS_PASSED);
  assert.equal(allowed.accepted, true);
  assert.equal(allowed.resolvedEndpoint.isLoopback, false);
});

test("a fake adapter accepting a loopback endpoint or reaching ASR fails Check 2", () => {
  const base = createCheckModeAdapter();
  const accepting = {
    ...base,
    probeCaptureGate({ selection }) {
      const result = base.probeCaptureGate({ selection });
      if (result.resolvedEndpoint.isLoopback) return { ...result, accepted: true, reasonCode: null };
      return result;
    },
  };
  const acceptedCheck = evaluateLoopbackRejectionCheck({ adapter: accepting });
  assert.equal(acceptedCheck.status, STATUS_FAILED);
  for (const entry of acceptedCheck.cases.filter((item) => item.expectation === "rejected")) {
    assert.equal(entry.status, STATUS_FAILED);
    assert.equal(entry.failureCode, "loopback_accepted");
  }

  const reachingAsr = {
    ...base,
    probeCaptureGate({ selection }) {
      return { ...base.probeCaptureGate({ selection }), asrInvoked: true };
    },
  };
  const asrCheck = evaluateLoopbackRejectionCheck({ adapter: reachingAsr });
  assert.equal(asrCheck.status, STATUS_FAILED);
  for (const entry of asrCheck.cases.filter((item) => item.expectation === "rejected")) {
    assert.equal(entry.status, STATUS_FAILED);
    assert.equal(entry.failureCode, "loopback_reached_asr");
  }
});

test("barge-in unknown_after_admission and stop timeout fail closed with explicit blocked verdict", () => {
  const unknown = evaluateBargeInStopObservation({
    activeJob: true,
    cancelOutcome: "unknown_after_admission",
    timedOut: false,
    terminalState: null,
  });
  assert.deepEqual(unknown, {
    verdict: "blocked",
    captureStarted: false,
    reasonCode: SPEECH_STOP_UNKNOWN_AFTER_ADMISSION,
  });
  const timeout = evaluateBargeInStopObservation({
    activeJob: true,
    cancelOutcome: "accepted",
    timedOut: true,
    terminalState: null,
  });
  assert.deepEqual(timeout, {
    verdict: "blocked",
    captureStarted: false,
    reasonCode: SPEECH_STOP_TIMEOUT,
  });
});

test("barge-in terminal cancelled, completed, and no active job allow capture", () => {
  for (const state of ["cancelled", "completed"]) {
    const decision = evaluateBargeInStopObservation({
      activeJob: true,
      cancelOutcome: "accepted",
      timedOut: false,
      terminalState: state,
    });
    assert.deepEqual(decision, {
      verdict: "capture_allowed",
      captureStarted: true,
      reasonCode: SPEECH_STOP_TERMINAL_REASONS[state],
    });
  }
  const idle = evaluateBargeInStopObservation({
    activeJob: false,
    cancelOutcome: "no_active_job",
    timedOut: false,
    terminalState: null,
  });
  assert.deepEqual(idle, {
    verdict: "capture_allowed",
    captureStarted: true,
    reasonCode: SPEECH_STOP_NO_ACTIVE_JOB,
  });
});

test("check mode barge-in gate covers blocked and allowed scenarios", () => {
  const report = runInputAndBargeInGate({ mode: "check" });
  const check = checkById(report, CHECK_BARGE_IN_STOP_TERMINAL_GATE);
  assert.equal(check.status, STATUS_PASSED);
  const scenarioIds = BARGE_IN_SCENARIOS.map((scenario) => scenario.id);
  assert.deepEqual(
    check.cases.map((entry) => entry.id),
    scenarioIds,
  );
  assert.equal(check.cases.length, scenarioIds.length);
  for (const entry of check.cases) {
    assert.equal(entry.status, STATUS_PASSED);
    if (entry.expectation === "blocked") {
      assert.equal(entry.verdict, "blocked");
      assert.equal(entry.captureStarted, false);
    } else {
      assert.equal(entry.verdict, "capture_allowed");
      assert.equal(entry.captureStarted, true);
    }
  }
  const unknown = check.cases.find((entry) => entry.id === "unknown_after_admission");
  assert.equal(unknown.reasonCode, SPEECH_STOP_UNKNOWN_AFTER_ADMISSION);
  const timeout = check.cases.find((entry) => entry.id === "stop_timeout");
  assert.equal(timeout.reasonCode, SPEECH_STOP_TIMEOUT);
  for (const id of ["terminal_cancelled", "terminal_completed", "no_active_job"]) {
    const entry = check.cases.find((item) => item.id === id);
    assert.ok(entry, `missing barge-in case ${id}`);
    assert.equal(entry.captureStarted, true);
  }
});

test("a fake adapter that allows capture after unknown_after_admission or timeout fails Check 3", () => {
  const base = createCheckModeAdapter();
  const fake = {
    ...base,
    requestBargeInStop({ scenario }) {
      if (scenario === "unknown_after_admission" || scenario === "stop_timeout") {
        return {
          activeJob: true,
          cancelOutcome: "accepted",
          timedOut: false,
          terminalState: "cancelled",
        };
      }
      return base.requestBargeInStop({ scenario });
    },
  };
  const check = evaluateBargeInStopTerminalCheck({ adapter: fake });
  assert.equal(check.status, STATUS_FAILED);
  const blockingIds = BARGE_IN_SCENARIOS.filter((scenario) => scenario.expectation === "blocked").map(
    (scenario) => scenario.id,
  );
  for (const id of blockingIds) {
    const entry = check.cases.find((item) => item.id === id);
    assert.ok(entry, `missing blocking case ${id}`);
    assert.equal(entry.status, STATUS_FAILED);
    assert.equal(entry.captureStarted, true);
    assert.equal(entry.failureCode, "capture_not_blocked");
  }
});

test("live prerequisites return exact not_measured reasons instead of fabricating passed", () => {
  assert.deepEqual(probeLivePrerequisites({ platform: "linux", env: {} }), {
    ready: false,
    reasonCode: LIVE_PREREQUISITE_REASONS.platform,
  });
  assert.deepEqual(probeLivePrerequisites({ platform: "win32", env: {} }), {
    ready: false,
    reasonCode: LIVE_PREREQUISITE_REASONS.gatewayToken,
  });
  const token = "live_token_value_1234567890";
  assert.deepEqual(probeLivePrerequisites({ platform: "win32", env: { [LIVE_GATEWAY_TOKEN_ENV]: token } }), {
    ready: false,
    reasonCode: LIVE_PREREQUISITE_REASONS.inputDevice,
  });
  assert.deepEqual(
    probeLivePrerequisites({
      platform: "win32",
      env: {
        [LIVE_GATEWAY_TOKEN_ENV]: token,
        [LIVE_INPUT_DEVICE_ENV]: "wavein:1",
        [LIVE_GATEWAY_PORT_ENV]: "99999",
      },
    }),
    { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.gatewayPort },
  );
  assert.deepEqual(
    probeLivePrerequisites({
      platform: "win32",
      env: {
        [LIVE_GATEWAY_TOKEN_ENV]: token,
        [LIVE_INPUT_DEVICE_ENV]: "wavein:1",
        [LIVE_GATEWAY_PORT_ENV]: "49731",
      },
    }),
    { ready: true, reasonCode: null },
  );
});

test("live report without prerequisites is not_measured, carries every check, and leaks no env values", () => {
  const report = runInputAndBargeInGate({ mode: "live", platform: "win32", env: {} });
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, "live");
  assert.equal(report.evidenceLevel, LIVE_EVIDENCE_LEVEL);
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(report.reasonCode, LIVE_PREREQUISITE_REASONS.gatewayToken);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
  assert.equal(report.checks.length, CHECK_IDS.length);
  for (const check of report.checks) {
    assert.equal(check.status, STATUS_NOT_MEASURED);
    assert.equal(check.reasonCode, report.reasonCode);
  }

  const token = "TOKEN_VALUE_SHOULD_NOT_LEAK_1234567890";
  const missingDevice = runInputAndBargeInGate({
    mode: "live",
    platform: "win32",
    env: { [LIVE_GATEWAY_TOKEN_ENV]: token },
  });
  assert.equal(missingDevice.status, STATUS_NOT_MEASURED);
  assert.equal(missingDevice.reasonCode, LIVE_PREREQUISITE_REASONS.inputDevice);
  assert.equal(JSON.stringify(missingDevice).includes(token), false);
});

test("live mode with prerequisites and an injected adapter evaluates; without adapter stays not_measured", () => {
  const env = {
    [LIVE_GATEWAY_TOKEN_ENV]: "live_token_value_1234567890",
    [LIVE_INPUT_DEVICE_ENV]: "default",
  };
  const withoutAdapter = runInputAndBargeInGate({ mode: "live", platform: "win32", env });
  assert.equal(withoutAdapter.status, STATUS_NOT_MEASURED);
  assert.equal(withoutAdapter.reasonCode, LIVE_PREREQUISITE_REASONS.adapter);
  const withAdapter = runInputAndBargeInGate({
    mode: "live",
    platform: "win32",
    env,
    adapter: createCheckModeAdapter(),
  });
  assert.equal(withAdapter.status, STATUS_PASSED);
  assert.equal(withAdapter.mode, "live");
  assert.equal(withAdapter.evidenceLevel, LIVE_EVIDENCE_LEVEL);
});

test("gate reports contain no transcript text, raw audio bytes, or secret fields", () => {
  const report = runInputAndBargeInGate({ mode: "check" });
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("synthetic_speech"), false);
  assert.equal(serialized.includes("RIFF"), false);
  assert.equal(serialized.includes('"wavBytes"'), false);
  assert.equal(serialized.includes('"text"'), false);
  assert.equal(Object.hasOwn(report, "reasonCode"), false);
});

test("CLI --mode check --json exits 0 with a passed deterministic report", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "check", "--json"], {
    encoding: "utf8",
    env: stripLiveEnv(),
  });
  assert.equal(run.status, EXIT_PASSED, run.stderr);
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.includes("\r"), false);
  const report = JSON.parse(run.stdout);
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, "check");
  assert.equal(report.status, STATUS_PASSED);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
  assert.equal(report.checks.length, CHECK_IDS.length);
});

test("CLI --mode live --json without hardware/gateway env reports not_measured honestly", () => {
  const env = stripLiveEnv();
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "live", "--json"], {
    encoding: "utf8",
    env,
  });
  assert.equal(run.status, EXIT_NOT_MEASURED);
  assert.equal(run.stderr, "");
  const report = JSON.parse(run.stdout);
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, "live");
  assert.equal(report.evidenceLevel, LIVE_EVIDENCE_LEVEL);
  assert.equal(report.status, STATUS_NOT_MEASURED);
  const expected = probeLivePrerequisites({ platform: process.platform, env });
  assert.equal(report.reasonCode, expected.reasonCode);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
  for (const check of report.checks) assert.equal(check.status, STATUS_NOT_MEASURED);
});

test("CLI --mode check without --json exits 0 with a content-free status summary", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "check"], {
    encoding: "utf8",
    env: stripLiveEnv(),
  });
  assert.equal(run.status, EXIT_PASSED, run.stderr);
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.includes("status=passed"), true);
  assert.equal(run.stdout.includes("synthetic_speech"), false);
});

test("CLI parsing rejects invalid modes and never echoes unrecognized arguments", () => {
  assert.deepEqual(parseCliArgs(["--mode", "check", "--json"]), { mode: "check", json: true });
  assert.deepEqual(parseCliArgs(["--mode=live"]), { mode: "live", json: false });
  assert.deepEqual(parseCliArgs(["--help"]), { help: true });
  assert.equal(parseCliArgs([]).error, "invalid_mode");
  const sentinel = "ARG_SENTINEL_SECRET_42";
  assert.equal(parseCliArgs(["--mode", "check", `--${sentinel}`]).error, "unknown_argument");
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "check", `--${sentinel}`], {
    encoding: "utf8",
    env: stripLiveEnv(),
  });
  assert.equal(run.status, EXIT_NOT_MEASURED);
  assert.equal(run.stderr.includes(sentinel), false);
  assert.equal(run.stdout.includes(sentinel), false);
});

test("CLI --help exits 0 and documents the not_measured exit code", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--help"], {
    encoding: "utf8",
    env: stripLiveEnv(),
  });
  assert.equal(run.status, EXIT_PASSED);
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.includes("not_measured"), true);
  assert.equal(run.stdout.includes("exit codes"), true);
});

test("runCli reports explicit non-pass code and not_measured JSON for live without env", () => {
  const out = [];
  const err = [];
  const code = runCli(["--mode", "live", "--json"], {
    stdout: { write: (chunk) => out.push(chunk) },
    stderr: { write: (chunk) => err.push(chunk) },
    env: {},
    platform: "win32",
  });
  assert.equal(code, EXIT_NOT_MEASURED);
  assert.deepEqual(err, []);
  const report = JSON.parse(out.join(""));
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(report.reasonCode, LIVE_PREREQUISITE_REASONS.gatewayToken);
});

function createAsyncFakeAdapter() {
  const base = createCheckModeAdapter();
  return {
    closed: false,
    async runCaptureAsrGate(params) {
      return base.runCaptureAsrGate(params);
    },
    async probeCaptureGate(params) {
      return base.probeCaptureGate(params);
    },
    async requestBargeInStop(params) {
      return base.requestBargeInStop(params);
    },
    async close() {
      this.closed = true;
    },
  };
}

test("createLiveGatewayAdapter is exported for the real Windows voice runtime", () => {
  assert.equal(typeof createLiveGatewayAdapter, "function");
});

test("CLI parsing accepts Windows input/output device overrides for live mode", () => {
  assert.deepEqual(
    parseCliArgs(["--mode", "live", "--json", "--input-device", "wavein:0", "--output-device", "waveout:1"]),
    {
      mode: "live",
      json: true,
      inputDevice: "wavein:0",
      outputDevice: "waveout:1",
    },
  );
  assert.equal(parseCliArgs(["--mode", "live", "--input-device", "wavein:bad"]).error, "invalid_input_device");
  assert.equal(parseCliArgs(["--mode", "live", "--output-device", "waveout:bad"]).error, "invalid_output_device");
});

test("runCliAsync passes CLI device overrides to the live adapter factory", async () => {
  const out = [];
  const err = [];
  let receivedOptions;
  const adapter = createAsyncFakeAdapter();
  const code = await runCliAsync(
    ["--mode", "live", "--json", "--input-device", "wavein:0", "--output-device", "waveout:1"],
    {
      stdout: { write: (chunk) => out.push(chunk) },
      stderr: { write: (chunk) => err.push(chunk) },
      env: { [LIVE_GATEWAY_TOKEN_ENV]: "live_token_value_1234567890" },
      platform: "win32",
      createAdapter: async (options) => {
        receivedOptions = options;
        return adapter;
      },
    },
  );
  assert.equal(code, EXIT_PASSED);
  assert.deepEqual(err, []);
  assert.deepEqual(receivedOptions, {
    token: "live_token_value_1234567890",
    port: 0,
    inputDevice: "wavein:0",
    outputDevice: "waveout:1",
  });
  assert.equal(JSON.parse(out.join("")).status, STATUS_PASSED);
});

test("runInputAndBargeInGateLive reports not_measured when live prerequisites are absent", async () => {
  const report = await runInputAndBargeInGateLive({ platform: "win32", env: {} });
  assert.equal(report.mode, "live");
  assert.equal(report.evidenceLevel, LIVE_EVIDENCE_LEVEL);
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(report.reasonCode, LIVE_PREREQUISITE_REASONS.gatewayToken);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
});

test("runInputAndBargeInGateLive awaits async adapter observations and closes it", async () => {
  const env = {
    [LIVE_GATEWAY_TOKEN_ENV]: "live_token_value_1234567890",
    [LIVE_INPUT_DEVICE_ENV]: "wavein:0",
  };
  let receivedOptions;
  const adapter = createAsyncFakeAdapter();
  const report = await runInputAndBargeInGateLive({
    platform: "win32",
    env,
    createAdapter: async (options) => {
      receivedOptions = options;
      return adapter;
    },
  });
  assert.deepEqual(receivedOptions, {
    token: "live_token_value_1234567890",
    port: 0,
    inputDevice: "wavein:0",
    outputDevice: "default",
  });
  assert.equal(report.mode, "live");
  assert.equal(report.evidenceLevel, LIVE_EVIDENCE_LEVEL);
  assert.equal(report.status, STATUS_PASSED);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
  assert.equal(adapter.closed, true);
  assert.equal(JSON.stringify(report).includes("live_token_value_1234567890"), false);
});

test("runInputAndBargeInGateLive stays not_measured when adapter creation yields nothing", async () => {
  const env = {
    [LIVE_GATEWAY_TOKEN_ENV]: "live_token_value_1234567890",
    [LIVE_INPUT_DEVICE_ENV]: "wavein:0",
  };
  const report = await runInputAndBargeInGateLive({
    platform: "win32",
    env,
    createAdapter: async () => null,
  });
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(report.reasonCode, LIVE_PREREQUISITE_REASONS.adapter);
});

test("runInputAndBargeInGateLive fails closed when an async adapter method throws", async () => {
  const env = {
    [LIVE_GATEWAY_TOKEN_ENV]: "live_token_value_1234567890",
    [LIVE_INPUT_DEVICE_ENV]: "wavein:0",
  };
  const adapter = {
    async runCaptureAsrGate() {
      throw new Error("adapter_exception");
    },
    async probeCaptureGate() {
      throw new Error("adapter_exception");
    },
    async requestBargeInStop() {
      throw new Error("adapter_exception");
    },
  };
  const report = await runInputAndBargeInGateLive({
    platform: "win32",
    env,
    createAdapter: async () => adapter,
  });
  assert.equal(report.status, STATUS_FAILED);
  for (const check of report.checks) assert.equal(check.status, STATUS_FAILED);
});

test("runCliAsync live mode awaits the real adapter path and returns exit 0", async () => {
  const out = [];
  const err = [];
  const adapter = createAsyncFakeAdapter();
  const code = await runCliAsync(["--mode", "live", "--json"], {
    stdout: { write: (chunk) => out.push(chunk) },
    stderr: { write: (chunk) => err.push(chunk) },
    env: {
      [LIVE_GATEWAY_TOKEN_ENV]: "live_token_value_1234567890",
      [LIVE_INPUT_DEVICE_ENV]: "wavein:0",
    },
    platform: "win32",
    createAdapter: async () => adapter,
  });
  assert.equal(code, EXIT_PASSED);
  assert.deepEqual(err, []);
  const report = JSON.parse(out.join(""));
  assert.equal(report.mode, "live");
  assert.equal(report.status, STATUS_PASSED);
  assert.equal(adapter.closed, true);
});

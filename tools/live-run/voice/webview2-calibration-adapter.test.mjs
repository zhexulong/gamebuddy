import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import vm from "node:vm";
import test from "node:test";

import {
  CALIBRATION_REASONS,
  CHECK_AEC,
  CHECK_IDS,
  CHECK_PLAYBACK,
  EXIT_NOT_MEASURED,
  EXIT_PASSED,
  FALSE_BARGEIN_CALIBRATION_MARGIN,
  FIXED_UTTERANCES,
  MIN_CALIBRATION_ROUNDS,
  MODE_CALIBRATE,
  PCM_SPEC,
  PLAYBACK_MODES,
  QUALIFIED_PLAYBACK_MODE,
  STATUS_FAILED,
  STATUS_NOT_MEASURED,
  STATUS_PASSED,
  WASAPI_CAPTURE_LEAD_MS,
  WASAPI_LOOPBACK_SCHEMA,
  decodePcm16Mono16k,
  encodePcm16Mono16k,
  evaluateAcousticAecVerdict,
  evaluateDoubleTalkCer,
  evaluateErle,
  evaluateFalseBargeinBaseline,
  normalizeChineseForCer,
  resolveCalibrationAdapter,
  runAcousticAecGate,
  runCli,
  scalePcm16,
  synthesizePcm16Tone,
} from "./run-acoustic-aec-gate.mjs";
import {
  WEBVIEW2_CALIBRATION_HARNESS,
  WEBVIEW2_CALIBRATION_REASONS,
  WEBVIEW2_UNQUALIFIED_PLAYBACK_MODE,
  createWebview2CalibrationAdapter,
  defaultIsFalseBargein,
  detectOpenMicVadOnset,
  evaluateWebview2HarnessQualification,
  extractEchoReferenceWindow,
  probeWebview2CalibrationPrerequisites,
} from "./webview2-calibration-adapter.mjs";
import {
  CALIBRATION_BROWSER_FLAGS,
  buildHeadlessBrowserArgs,
  openWebview2CalibrationBrowser,
  resolveCalibrationBrowserPath,
  startCalibrationServer,
  validateHeadlessBrowserArgs,
} from "./webview2-calibration-browser.mjs";
import {
  CALIBRATION_CSP,
  CALIBRATION_MEDIA_CONSTRAINTS,
  buildCalibrationPageHtml,
  buildCalibrationPageScript,
  buildCalibrationWorkletSource,
} from "./webview2-calibration-page.mjs";

const CREDENTIALS = Object.freeze({
  MIMO_API_KEY: "mimo_key_value_123456",
  GROQ_API_KEY: "groq_key_value_123456",
});
const TOOL_PATH = "C:\\fixture\\wasapi-loopback-tool.exe";
const BROWSER_PATH = "C:\\fixture\\msedge.exe";
const REFERENCE = FIXED_UTTERANCES[1].text;

function mutateReference(edits) {
  const characters = [...normalizeChineseForCer(REFERENCE)];
  for (const [index, replacement] of edits) characters[index] = replacement;
  return characters.join("");
}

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

function probeJson() {
  return JSON.stringify({
    schema: WASAPI_LOOPBACK_SCHEMA,
    ok: true,
    renderEndpointId: "{0.0.0.00000000}.{render-guid}",
    micEndpointId: "{0.0.1.00000000}.{mic-guid}",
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
    silentPackets: 0,
    elapsedMs: 301,
    ...overrides,
  });
}

function qualifiedInitStatus(origin, overrides = {}) {
  return {
    ok: true,
    harness: WEBVIEW2_CALIBRATION_HARNESS,
    origin,
    sameOrigin: true,
    secureContext: true,
    loopbackHttp: true,
    audioContextState: "running",
    sampleRate: 16_000,
    playbackProcessorMode: "audioworklet",
    captureProcessorMode: "audioworklet",
    getUserMedia: {
      requestedEchoCancellation: true,
      requestedNoiseSuppression: true,
      requestedAutoGainControl: false,
      echoCancellationApplied: true,
      noiseSuppressionApplied: true,
      autoGainControlApplied: false,
      hasAudioTrack: true,
      trackReadyState: "live",
      trackLabelPresent: true,
    },
    errors: [],
    ...overrides,
  };
}

function createSyntheticWebview2Adapter({
  micGain = 0.15,
  echoCancellationApplied = true,
  initFailure = null,
  loopbackTranscript = null,
  calibrationId = "webview2_synthetic",
} = {}) {
  const calls = { probe: 0, capture: 0, synthesize: 0, transcribe: 0, init: 0, play: 0, close: 0, browserOpen: 0 };
  const pcmByUtterance = new Map();
  const opened = [];
  const adapter = createWebview2CalibrationAdapter({
    platform: "win32",
    env: CREDENTIALS,
    toolPath: TOOL_PATH,
    browserPath: BROWSER_PATH,
    fileExists: () => true,
    calibrationId,
    async runTool({ args }) {
      calls.probe += 1;
      assert.deepEqual(args, ["--mode", "probe"]);
      return { status: 0, stdout: `${probeJson()}\n`, stderr: "" };
    },
    async synthesizeUtterance({ utterance }) {
      calls.synthesize += 1;
      const pcm = encodePcm16Mono16k(
        decodePcm16Mono16k(synthesizePcm16Tone({ durationMs: 300, amplitude: 12_000, frequencyHz: 330 })),
      );
      pcmByUtterance.set(utterance.id, pcm);
      return pcm;
    },
    async transcribeAudio({ utterance, scope, index, round }) {
      calls.transcribe += 1;
      if (scope === "loopback") {
        if (typeof loopbackTranscript === "function") return loopbackTranscript({ utterance, index, round });
        return utterance.text;
      }
      if (round === 0 && index === 0) return utterance.text;
      return "";
    },
    async captureStreams({ durationMs, during }) {
      calls.capture += 1;
      await during();
      const totalFrames = durationMs * (PCM_SPEC.sampleRate / 1_000);
      const leadFrames = WASAPI_CAPTURE_LEAD_MS * (PCM_SPEC.sampleRate / 1_000);
      const loopback = new Int16Array(totalFrames);
      const playbackId = opened.length > 0 ? opened[opened.length - 1].lastUtteranceId : null;
      const playbackPcm = playbackId === null ? null : pcmByUtterance.get(playbackId);
      const playbackSamples = playbackPcm ? decodePcm16Mono16k(playbackPcm) : new Int16Array(0);
      const loopbackFrames = totalFrames;
      assert.ok(leadFrames + playbackSamples.length <= loopbackFrames, "synthetic loopback window overflow");
      loopback.set(playbackSamples, leadFrames);
      const mic = new Int16Array(totalFrames);
      return {
        status: 0,
        stdout: recordSummaryJson({ loopbackFrames: totalFrames, micFrames: totalFrames }),
        stderr: "",
        loopbackWavBytes: makeCanonicalWav(loopback),
        micWavBytes: makeCanonicalWav(mic),
      };
    },
    async openBrowser({ origin }) {
      calls.browserOpen += 1;
      const session = {
        ok: true,
        origin,
        lastUtteranceId: null,
        diagnostics: { headless: true, flags: [...CALIBRATION_BROWSER_FLAGS] },
        async init() {
          calls.init += 1;
          if (typeof initFailure === "function") return initFailure(origin);
          const status = qualifiedInitStatus(origin);
          if (echoCancellationApplied !== true) {
            status.getUserMedia.echoCancellationApplied = false;
            status.ok = true;
          }
          return status;
        },
        async playAndCapture({ utteranceId, captureId }) {
          calls.play += 1;
          session.lastUtteranceId = utteranceId;
          const pcm = pcmByUtterance.get(utteranceId);
          assert.ok(pcm instanceof Uint8Array && pcm.byteLength > 0, utteranceId);
          const residual = scalePcm16(pcm, micGain);
          return {
            ok: true,
            captureId,
            pcmBytes: residual,
            harness: WEBVIEW2_CALIBRATION_HARNESS,
            sameOrigin: true,
            secureContext: true,
            audioContextState: "running",
            playbackProcessorMode: "audioworklet",
            captureProcessorMode: "audioworklet",
            echoCancellationApplied: echoCancellationApplied === true,
          };
        },
        async close() {
          calls.close += 1;
        },
      };
      opened.push(session);
      return session;
    },
  });
  return { adapter, calls, opened };
}

test("webview2 prerequisites fail closed with named not_measured reasons for every missing dependency", () => {
  assert.deepEqual(
    probeWebview2CalibrationPrerequisites({ platform: "linux", env: CREDENTIALS, fileExists: () => true }),
    { ready: false, reasonCode: CALIBRATION_REASONS.platform },
  );
  assert.deepEqual(
    probeWebview2CalibrationPrerequisites({
      platform: "win32",
      env: CREDENTIALS,
      toolPath: TOOL_PATH,
      browserPath: BROWSER_PATH,
      fileExists: (candidate) => candidate !== TOOL_PATH,
    }),
    { ready: false, reasonCode: CALIBRATION_REASONS.capture },
  );
  assert.deepEqual(
    probeWebview2CalibrationPrerequisites({
      platform: "win32",
      env: CREDENTIALS,
      toolPath: TOOL_PATH,
      browserPath: BROWSER_PATH,
      fileExists: (candidate) => candidate === TOOL_PATH,
    }),
    { ready: false, reasonCode: WEBVIEW2_CALIBRATION_REASONS.browser },
  );
  for (const env of [
    {},
    { MIMO_API_KEY: CREDENTIALS.MIMO_API_KEY },
    { GROQ_API_KEY: CREDENTIALS.GROQ_API_KEY },
    { MIMO_API_KEY: "short", GROQ_API_KEY: CREDENTIALS.GROQ_API_KEY },
  ]) {
    assert.deepEqual(
      probeWebview2CalibrationPrerequisites({
        platform: "win32",
        env,
        toolPath: TOOL_PATH,
        browserPath: BROWSER_PATH,
        fileExists: () => true,
      }),
      { ready: false, reasonCode: WEBVIEW2_CALIBRATION_REASONS.credentials },
      JSON.stringify(Object.keys(env)),
    );
    const adapter = createWebview2CalibrationAdapter({
      platform: "win32",
      env,
      toolPath: TOOL_PATH,
      browserPath: BROWSER_PATH,
      fileExists: () => true,
    });
    assert.equal(adapter, null);
    const report = runAcousticAecGate({
      mode: MODE_CALIBRATE,
      platform: "win32",
      adapter,
      notMeasuredReason: WEBVIEW2_CALIBRATION_REASONS.credentials,
    });
    assert.equal(report.status, STATUS_NOT_MEASURED);
    assert.equal(report.reasonCode, WEBVIEW2_CALIBRATION_REASONS.credentials);
    assert.deepEqual(report.calibration, { frozen: false, threshold: null, hardwareRequired: true });
    assert.deepEqual(report.sideEffects, { guiLaunched: false, paidApiCalls: 0 });
    assert.deepEqual(
      report.checks.map((entry) => entry.id),
      CHECK_IDS,
    );
    for (const check of report.checks) assert.equal(check.status, STATUS_NOT_MEASURED);
  }
  assert.deepEqual(
    probeWebview2CalibrationPrerequisites({
      platform: "win32",
      env: CREDENTIALS,
      toolPath: TOOL_PATH,
      browserPath: BROWSER_PATH,
      fileExists: () => true,
    }),
    { ready: true, reasonCode: null, toolPath: TOOL_PATH, browserPath: BROWSER_PATH },
  );

  const stderr = [];
  const stdout = [];
  const code = runCli(["--mode", "calibrate", "--playback-mode", "webview2", "--json"], {
    platform: "win32",
    env: CREDENTIALS,
    calibrationOptions: {
      toolPath: TOOL_PATH,
      browserPath: BROWSER_PATH,
      fileExists: (candidate) => candidate === TOOL_PATH,
    },
    stdout: { write: (chunk) => stdout.push(chunk) },
    stderr: { write: (chunk) => stderr.push(chunk) },
  });
  assert.equal(code, EXIT_NOT_MEASURED, stderr.join(""));
  assert.deepEqual(stderr, []);
  const report = JSON.parse(stdout.join(""));
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(report.reasonCode, WEBVIEW2_CALIBRATION_REASONS.browser);
  for (const check of report.checks) assert.equal(check.status, STATUS_NOT_MEASURED);
});

test("webview2 CSP and loopback page server enforce strict production headers and same-origin token routes", async () => {
  assert.ok(CALIBRATION_CSP.includes("default-src 'self'"));
  assert.ok(CALIBRATION_CSP.includes("worker-src 'self'"));
  assert.ok(CALIBRATION_CSP.includes("media-src 'self'"));
  assert.equal(CALIBRATION_CSP.includes("unsafe-inline"), false);
  assert.equal(CALIBRATION_CSP.includes("unsafe-eval"), false);
  assert.equal(CALIBRATION_CSP.includes("*"), false);

  const html = buildCalibrationPageHtml({ token: "fixture_token_123" });
  assert.ok(html.includes('<script src="/calibration-page.js"></script>'));
  assert.equal(/<script(?![^>]*\bsrc=)/iu.test(html), false);
  assert.equal(/\son[a-z]+\s*=/iu.test(html), false);
  assert.ok(html.includes('name="gb-calibration-token" content="fixture_token_123"'));

  const pageScript = buildCalibrationPageScript();
  const workletSource = buildCalibrationWorkletSource();
  assert.doesNotThrow(() => new vm.Script(pageScript));
  assert.doesNotThrow(() => new vm.Script(workletSource));
  for (const needle of [
    "getUserMedia",
    '"echoCancellation":true',
    '"noiseSuppression":true',
    '"autoGainControl":false',
    "AudioWorkletNode",
    "createScriptProcessor",
    "/calibration-worklet.js",
    "/api/calibration/audio/",
    "getReader()",
    "X-GB-Calibration-Token",
    "webview2_same_origin_audiocontext",
  ]) {
    assert.ok(pageScript.includes(needle), `page script missing ${needle}`);
  }
  assert.equal(CALIBRATION_MEDIA_CONSTRAINTS.echoCancellation, true);
  assert.equal(CALIBRATION_MEDIA_CONSTRAINTS.noiseSuppression, true);
  assert.equal(CALIBRATION_MEDIA_CONSTRAINTS.autoGainControl, false);
  assert.ok(workletSource.includes("calibration-playback-processor"));
  assert.ok(workletSource.includes("calibration-capture-processor"));
  assert.ok(workletSource.includes("registerProcessor"));

  const server = await startCalibrationServer({ token: "fixture_token_abc" });
  try {
    assert.ok(server.url.startsWith("http://127.0.0.1:"));
    const pageResponse = await fetch(server.url);
    assert.equal(pageResponse.status, 200);
    assert.equal(pageResponse.headers.get("content-security-policy"), CALIBRATION_CSP);
    assert.equal(pageResponse.headers.get("x-content-type-options"), "nosniff");
    assert.equal(pageResponse.headers.get("cache-control"), "no-store");
    const pageText = await pageResponse.text();
    assert.ok(pageText.includes("fixture_token_abc"));
    assert.equal(pageText.includes("unsafe-inline"), false);

    const scriptResponse = await fetch(`${server.origin}/calibration-page.js`);
    assert.equal(scriptResponse.status, 200);
    assert.equal(scriptResponse.headers.get("content-security-policy"), CALIBRATION_CSP);
    assert.ok((await scriptResponse.text()).includes("__gbCalibration"));
    const workletResponse = await fetch(`${server.origin}/calibration-worklet.js`);
    assert.equal(workletResponse.status, 200);
    assert.equal(workletResponse.headers.get("content-security-policy"), CALIBRATION_CSP);

    const audioBytes = synthesizePcm16Tone({ durationMs: 50, amplitude: 10_000, frequencyHz: 330 });
    server.registerAudio("utterance_1", audioBytes);
    assert.equal((await fetch(`${server.origin}/api/calibration/audio/utterance_1`)).status, 403);
    assert.equal(
      (
        await fetch(`${server.origin}/api/calibration/audio/utterance_1`, {
          headers: { "X-GB-Calibration-Token": "wrong" },
        })
      ).status,
      403,
    );
    const audioResponse = await fetch(`${server.origin}/api/calibration/audio/utterance_1`, {
      headers: { "X-GB-Calibration-Token": server.token },
    });
    assert.equal(audioResponse.status, 200);
    assert.deepEqual(new Uint8Array(await audioResponse.arrayBuffer()), audioBytes);

    const uploadBytes = encodePcm16Mono16k(new Int16Array(64));
    const wrongOriginUpload = await fetch(`${server.origin}/api/calibration/upload/capture_1`, {
      method: "POST",
      headers: {
        "X-GB-Calibration-Token": server.token,
        "Content-Type": "application/octet-stream",
        Origin: "http://127.0.0.1:1",
      },
      body: uploadBytes,
    });
    assert.equal(wrongOriginUpload.status, 403);
    const uploadResponse = await fetch(`${server.origin}/api/calibration/upload/capture_1`, {
      method: "POST",
      headers: {
        "X-GB-Calibration-Token": server.token,
        "Content-Type": "application/octet-stream",
        Origin: server.origin,
      },
      body: uploadBytes,
    });
    assert.equal(uploadResponse.status, 200);
    assert.equal((await uploadResponse.json()).frames, 64);
    assert.deepEqual(server.getCapture("capture_1"), uploadBytes);
    assert.equal(server.getCapture("missing_capture"), null);
  } finally {
    await server.close();
  }
});

test("headless browser flags require real media stream flags and never fake or mute the audio device", () => {
  const args = buildHeadlessBrowserArgs({ profileDir: "C:\\tmp\\gb-profile", remoteDebuggingPort: 0 });
  for (const required of [
    "--headless=new",
    "--autoplay-policy=no-user-gesture-required",
    "--use-fake-ui-for-media-stream",
  ]) {
    assert.ok(args.includes(required), required);
  }
  assert.ok(args.includes("--remote-debugging-port=0"));
  assert.ok(args.includes("--user-data-dir=C:\\tmp\\gb-profile"));
  for (const forbidden of ["--use-fake-device-for-media-stream", "--mute-audio", "--headless=old"]) {
    assert.equal(
      args.some((argument) => argument === forbidden || argument.startsWith(`${forbidden}=`)),
      false,
      forbidden,
    );
  }
  assert.deepEqual(validateHeadlessBrowserArgs(args), { ok: true, reasonCode: null });
  const withFakeDevice = [...args, "--use-fake-device-for-media-stream"];
  assert.equal(
    validateHeadlessBrowserArgs(withFakeDevice).reasonCode,
    "webview2_calibration_browser_flag_forbidden:--use-fake-device-for-media-stream",
  );
  const withoutFakeUi = args.filter((argument) => argument !== "--use-fake-ui-for-media-stream");
  assert.equal(
    validateHeadlessBrowserArgs(withoutFakeUi).reasonCode,
    "webview2_calibration_browser_flag_missing:--use-fake-ui-for-media-stream",
  );
  assert.throws(() => buildHeadlessBrowserArgs({ profileDir: "" }), /invalid_profile_dir/);

  assert.equal(
    resolveCalibrationBrowserPath({
      env: { ["GAMEBUDDY_CALIBRATION_BROWSER"]: "C:\\custom\\chrome.exe" },
      fileExists: (candidate) => candidate === "C:\\custom\\chrome.exe",
    }),
    "C:\\custom\\chrome.exe",
  );
  assert.equal(resolveCalibrationBrowserPath({ env: {}, fileExists: () => false }), null);
  assert.equal(
    resolveCalibrationBrowserPath({
      env: {},
      browserPath: BROWSER_PATH,
      fileExists: (candidate) => candidate === BROWSER_PATH,
    }),
    BROWSER_PATH,
  );
});

test("echo reference window aligns onset frames to the browser residual length and pads short loopback tails", () => {
  const toneLength = 960;
  const tone = Int16Array.from({ length: toneLength }, (_, index) => (index % 2 === 0 ? 12_345 : -12_345));
  const loopbackSamples = new Int16Array(200 + tone.length + 500);
  loopbackSamples.fill(0);
  loopbackSamples.set(tone, 200);
  const loopbackPcm = encodePcm16Mono16k(loopbackSamples);
  const aligned = extractEchoReferenceWindow(loopbackPcm, tone.length);
  assert.equal(aligned.ok, true);
  assert.equal(aligned.onsetFrame, 200);
  assert.equal(aligned.availableFrames, tone.length);
  assert.equal(aligned.pcmBytes.byteLength, tone.length * 2);
  assert.deepEqual(aligned.pcmBytes, encodePcm16Mono16k(tone));
  const padded = extractEchoReferenceWindow(loopbackPcm, tone.length + 400);
  assert.equal(padded.ok, true);
  assert.equal(padded.pcmBytes.byteLength, (tone.length + 400) * 2);
  assert.deepEqual(padded.pcmBytes.subarray(tone.length * 2), new Uint8Array(400 * 2));
  assert.equal(extractEchoReferenceWindow("not-bytes", 10).reasonCode, "loopback_pcm_invalid");
  assert.equal(extractEchoReferenceWindow(new Uint8Array(0), 10).reasonCode, "loopback_pcm_empty");
  assert.equal(extractEchoReferenceWindow(new Uint8Array(3), 10).reasonCode, "loopback_pcm_odd_length");
  assert.equal(extractEchoReferenceWindow(loopbackPcm, 0).reasonCode, "echo_window_target_invalid");
});

test("harness qualification only accepts the real same-origin AudioContext plus AEC getUserMedia status", () => {
  const origin = "http://127.0.0.1:45678";
  const qualified = evaluateWebview2HarnessQualification(qualifiedInitStatus(origin), { origin });
  assert.equal(qualified.qualified, true);
  assert.equal(qualified.playbackMode, QUALIFIED_PLAYBACK_MODE);
  assert.deepEqual(qualified.reasons, []);

  const scenarios = [
    [
      (status) => {
        status.origin = "http://127.0.0.1:1";
      },
      "origin_mismatch",
    ],
    [
      (status) => {
        status.sameOrigin = false;
      },
      "same_origin_false",
    ],
    [
      (status) => {
        status.secureContext = false;
      },
      "secure_context_false",
    ],
    [
      (status) => {
        status.loopbackHttp = false;
      },
      "loopback_http_false",
    ],
    [
      (status) => {
        status.audioContextState = "suspended";
      },
      "audio_context_not_running",
    ],
    [
      (status) => {
        status.playbackProcessorMode = null;
      },
      "playback_processor_missing",
    ],
    [
      (status) => {
        status.captureProcessorMode = "unknown";
      },
      "capture_processor_missing",
    ],
    [
      (status) => {
        status.getUserMedia.echoCancellationApplied = false;
      },
      "get_user_media_unqualified",
    ],
    [
      (status) => {
        status.getUserMedia.requestedEchoCancellation = false;
      },
      "get_user_media_unqualified",
    ],
    [
      (status) => {
        status.getUserMedia.requestedAutoGainControl = true;
      },
      "get_user_media_unqualified",
    ],
    [
      (status) => {
        status.ok = false;
      },
      "status_not_ok",
    ],
    [
      (status) => {
        status.harness = "untrusted";
      },
      "harness_marker_missing",
    ],
  ];
  for (const [mutate, reason] of scenarios) {
    const status = qualifiedInitStatus(origin);
    mutate(status);
    const result = evaluateWebview2HarnessQualification(status, { origin });
    assert.equal(result.qualified, false, reason);
    assert.equal(result.playbackMode, WEBVIEW2_UNQUALIFIED_PLAYBACK_MODE);
    assert.ok(result.reasons.includes(reason), `${reason} in ${JSON.stringify(result.reasons)}`);
  }
  const scriptProcessor = qualifiedInitStatus(origin, {
    playbackProcessorMode: "scriptprocessor",
    captureProcessorMode: "scriptprocessor",
  });
  assert.equal(evaluateWebview2HarnessQualification(scriptProcessor, { origin }).qualified, true);
});

test("webview2 adapter synthetic calibration passes with ERLE above 15 dB and freezes the false-bargein baseline", async () => {
  const { adapter, calls, opened } = createSyntheticWebview2Adapter({ micGain: 0.15 });
  assert.ok(adapter !== null);
  assert.equal(adapter.playbackMode, QUALIFIED_PLAYBACK_MODE);
  const report = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter });
  assert.equal(report.status, STATUS_PASSED, JSON.stringify(report));
  assert.equal(report.mode, MODE_CALIBRATE);
  assert.equal(report.playbackMode, QUALIFIED_PLAYBACK_MODE);
  assert.equal(report.calibration.frozen, true);
  assert.equal(report.calibration.observedBaselineRate, 0.04);
  assert.equal(report.calibration.calibratedRounds, MIN_CALIBRATION_ROUNDS);
  assert.equal(report.calibration.threshold.frozen, true);
  assert.equal(report.calibration.threshold.calibrationId, "webview2_synthetic");
  assert.equal(report.calibration.threshold.falseBargeinRateMax, 0.04 + FALSE_BARGEIN_CALIBRATION_MARGIN);
  assert.equal(
    report.checks.every((entry) => entry.status === STATUS_PASSED),
    true,
    JSON.stringify(report.checks),
  );
  assert.ok(report.measurements.erleDb > 15, String(report.measurements.erleDb));
  assert.equal(report.measurements.doubleTalkCer, 0);
  assert.equal(report.measurements.falseBargeinRate, 0.04);
  assert.equal(report.measurements.falseBargeinEvents, 1);
  assert.equal(report.measurements.falseBargeinWindows, 25);
  assert.equal(calls.probe, 1);
  assert.equal(calls.synthesize, FIXED_UTTERANCES.length);
  assert.equal(calls.capture, FIXED_UTTERANCES.length * MIN_CALIBRATION_ROUNDS);
  assert.equal(calls.play, FIXED_UTTERANCES.length * MIN_CALIBRATION_ROUNDS);
  assert.equal(calls.transcribe, FIXED_UTTERANCES.length * MIN_CALIBRATION_ROUNDS + FIXED_UTTERANCES.length);
  assert.equal(calls.browserOpen, 1);
  assert.equal(opened.length, 1);
  assert.equal(calls.close, 1);
  assert.deepEqual(report.sideEffects, { guiLaunched: false, paidApiCalls: 0 });
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(FIXED_UTTERANCES[0].text), false);
  assert.equal(serialized.includes("pcmBytes"), false);
  assert.equal(serialized.includes("referenceText"), false);
  assert.equal(serialized.includes('"transcript"'), false);

  const baseline = evaluateFalseBargeinBaseline({
    rounds: Array.from({ length: MIN_CALIBRATION_ROUNDS }, (_, index) => ({
      round: index + 1,
      falseBargeinEvents: index === 0 ? 2 : 0,
      playbackWindows: FIXED_UTTERANCES.length,
    })),
    threshold: { ...report.calibration.threshold, falseBargeinRateMax: 0.06 },
  });
  assert.equal(baseline.status, STATUS_FAILED);
  assert.ok(baseline.failureCodes.includes("false_bargein_rate_exceeded"));
  const unfrozen = evaluateFalseBargeinBaseline({
    rounds: Array.from({ length: MIN_CALIBRATION_ROUNDS }, (_, index) => ({
      round: index + 1,
      falseBargeinEvents: 0,
      playbackWindows: FIXED_UTTERANCES.length,
    })),
    threshold: { falseBargeinRateMax: 0.04 },
  });
  assert.equal(unfrozen.status, STATUS_FAILED);
  assert.ok(unfrozen.failureCodes.includes("false_bargein_threshold_unfrozen"));
});

test("webview2 adapter synthetic calibration fails ERLE below 15 dB and reports honest measurements", async () => {
  const { adapter } = createSyntheticWebview2Adapter({ micGain: 0.2 });
  const report = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter });
  assert.equal(report.status, STATUS_FAILED);
  assert.equal(report.reasonCode, "erle_below_threshold");
  assert.equal(report.playbackMode, QUALIFIED_PLAYBACK_MODE);
  assert.ok(report.measurements.erleDb < 15, String(report.measurements.erleDb));
  const aec = report.checks.find((entry) => entry.id === CHECK_AEC);
  assert.equal(aec.status, STATUS_FAILED);
  assert.ok(aec.failureCodes.includes("erle_below_threshold"));
  assert.equal(report.calibration.frozen, true);
});

test("webview2 adapter synthetic calibration enforces double-talk CER boundary and playback CER", async () => {
  const withinBoundary = createSyntheticWebview2Adapter({
    loopbackTranscript: ({ utterance, index, round }) =>
      index === 1 && round === 0 ? mutateReference([[0, "甲"]]) : utterance.text,
  });
  const passReport = await runAcousticAecGate({
    mode: MODE_CALIBRATE,
    platform: "win32",
    adapter: withinBoundary.adapter,
  });
  assert.equal(passReport.status, STATUS_PASSED, JSON.stringify(passReport));
  assert.equal(passReport.measurements.doubleTalkCer, 0.1);

  const exceeded = createSyntheticWebview2Adapter({
    loopbackTranscript: ({ utterance, index, round }) =>
      index === 1 && round === 0
        ? mutateReference([
            [0, "甲"],
            [1, "乙"],
            [2, "丙"],
          ])
        : utterance.text,
  });
  const failReport = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter: exceeded.adapter });
  assert.equal(failReport.status, STATUS_FAILED);
  const aec = failReport.checks.find((entry) => entry.id === CHECK_AEC);
  assert.ok(aec.failureCodes.includes("double_talk_cer_exceeded"), JSON.stringify(aec));
  assert.ok(
    failReport.checks.find((entry) => entry.id === CHECK_PLAYBACK).failureCodes.includes("playback_cer_exceeded"),
  );
  assert.equal(failReport.checks.find((entry) => entry.id === CHECK_PLAYBACK).status, STATUS_FAILED);
  assert.equal(
    evaluateDoubleTalkCer({
      referenceText: REFERENCE,
      transcript: mutateReference([
        [0, "甲"],
        [1, "乙"],
      ]),
    }).status,
    STATUS_PASSED,
  );
  assert.equal(
    evaluateDoubleTalkCer({
      referenceText: REFERENCE,
      transcript: mutateReference([
        [0, "甲"],
        [1, "乙"],
        [2, "丙"],
      ]),
    }).status,
    STATUS_FAILED,
  );
});

test("webview2 adapter fails closed when echo cancellation is not applied and when WinMM is selected", async () => {
  const unverified = createSyntheticWebview2Adapter({ echoCancellationApplied: false });
  const report = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter: unverified.adapter });
  assert.equal(report.status, STATUS_FAILED);
  assert.equal(report.reasonCode, "playback_mode_unqualified");
  assert.equal(report.playbackMode, WEBVIEW2_UNQUALIFIED_PLAYBACK_MODE);
  assert.equal(report.checks.find((entry) => entry.id === "winmm_mutual_exclusion").status, STATUS_FAILED);

  const initFailed = createSyntheticWebview2Adapter({
    initFailure: (origin) => ({
      ...qualifiedInitStatus(origin),
      ok: false,
      errors: ["get_user_media_failed:NotAllowedError"],
    }),
  });
  const initReport = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter: initFailed.adapter });
  assert.equal(initReport.status, STATUS_FAILED);
  assert.equal(
    initReport.reasonCode.startsWith("webview2_calibration_harness_init_failed"),
    true,
    initReport.reasonCode,
  );
  assert.equal(initFailed.calls.close, 1);

  const tone = synthesizePcm16Tone({ durationMs: 1_000, amplitude: 12_000, frequencyHz: 440 });
  const metrics = {
    playback: { status: STATUS_PASSED },
    erle: evaluateErle({ echoPcm: tone, residualPcm: scalePcm16(tone, 0.15) }),
    doubleTalk: evaluateDoubleTalkCer({ referenceText: REFERENCE, transcript: REFERENCE }),
    falseBargein: evaluateFalseBargeinBaseline({
      rounds: Array.from({ length: MIN_CALIBRATION_ROUNDS }, (_, index) => ({
        round: index + 1,
        falseBargeinEvents: 0,
        playbackWindows: 5,
      })),
      threshold: {
        frozen: true,
        calibrationId: "fixture",
        calibratedRounds: 5,
        observedBaselineRate: 0,
        falseBargeinRateMax: 0.04,
      },
    }),
  };
  const winmm = evaluateAcousticAecVerdict({ playbackMode: PLAYBACK_MODES.WINMM, ...metrics });
  assert.equal(winmm.status, STATUS_FAILED);
  assert.equal(winmm.aecPassEligible, false);
  assert.deepEqual(winmm.failureCodes, ["winmm_playback_cannot_mark_aec_pass"]);
});

test("webview2 adapter CLI playback-mode wiring selects the qualified harness and records its metrics", async () => {
  const { adapter } = createSyntheticWebview2Adapter({ micGain: 0.15, calibrationId: "webview2_cli" });
  assert.ok(adapter !== null);
  const resolved = resolveCalibrationAdapter({
    playbackMode: "webview2",
    platform: "win32",
    env: CREDENTIALS,
    toolPath: TOOL_PATH,
    browserPath: BROWSER_PATH,
    fileExists: () => true,
  });
  assert.equal(resolved.playbackMode, "webview2");
  assert.equal(resolved.notMeasuredReason, null);
  assert.equal(resolved.adapter !== null, true);

  const stdout = [];
  const stderr = [];
  const runCliWithAdapter = runCli(["--mode", "calibrate", "--playback-mode", "webview2", "--json"], {
    platform: "win32",
    env: CREDENTIALS,
    adapter,
    stdout: { write: (chunk) => stdout.push(chunk) },
    stderr: { write: (chunk) => stderr.push(chunk) },
  });
  const code = await runCliWithAdapter;
  assert.equal(code, EXIT_PASSED, stderr.join(""));
  assert.deepEqual(stderr, []);
  const report = JSON.parse(stdout.join(""));
  assert.equal(report.status, STATUS_PASSED);
  assert.equal(report.playbackMode, QUALIFIED_PLAYBACK_MODE);
  assert.ok(report.measurements.erleDb > 15);
  assert.equal(report.measurements.falseBargeinRate, 0.04);
});

test("webview2 adapter never writes calibration secrets or transcripts into its report and cleans its workspace", async () => {
  const { adapter } = createSyntheticWebview2Adapter();
  const report = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter });
  const serialized = JSON.stringify(report);
  for (const secret of [CREDENTIALS.MIMO_API_KEY, CREDENTIALS.GROQ_API_KEY]) {
    assert.equal(serialized.includes(secret), false);
  }
  assert.equal(serialized.includes(normalizeChineseForCer(FIXED_UTTERANCES[0].text)), false);
  assert.equal(serialized.includes("transcript"), false);
});

test("openWebview2CalibrationBrowser reports server unavailability and missing page prerequisites cleanly", async () => {
  const unavailable = await openWebview2CalibrationBrowser({ server: null, browserPath: BROWSER_PATH });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.reasonCode, "webview2_calibration_server_unavailable");
  const launched = await openWebview2CalibrationBrowser({
    server: { url: "http://127.0.0.1:1/", origin: "http://127.0.0.1:1" },
    browserPath: BROWSER_PATH,
    launchImpl: async () => ({ ok: false, reasonCode: "webview2_calibration_browser_launch_failed" }),
  });
  assert.equal(launched.ok, false);
  assert.equal(launched.reasonCode, "webview2_calibration_browser_launch_failed");
});

test("webview2 adapter does not leave temporary workspace directories behind on failure paths", async () => {
  const workspacePrefix = "gb-webview2-calibration-";
  const countWorkspaces = () => readdirSync(tmpdir()).filter((entry) => entry.startsWith(workspacePrefix)).length;
  const before = countWorkspaces();
  const { adapter, calls } = createSyntheticWebview2Adapter({
    initFailure: (origin) => ({ ...qualifiedInitStatus(origin), ok: false, errors: ["audio_context_ctor_failed"] }),
  });
  const report = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter });
  assert.equal(report.status, STATUS_FAILED);
  assert.equal(calls.close, 1);
  assert.equal(report.sideEffects, undefined);
  assert.equal(countWorkspaces(), before);
});

test("defaultIsFalseBargein pairs transcript presence with OpenMic VAD onset threshold", () => {
  const quiet = synthesizePcm16Tone({ durationMs: 200, amplitude: 150 });
  const loud = synthesizePcm16Tone({ durationMs: 200, amplitude: 2_500 });
  assert.equal(detectOpenMicVadOnset(quiet), false);
  assert.equal(detectOpenMicVadOnset(loud), true);
  assert.equal(defaultIsFalseBargein({ micTranscript: "噪声误识别", micPcm: quiet }), false);
  assert.equal(defaultIsFalseBargein({ micTranscript: "真实误触发", micPcm: loud }), true);
  assert.equal(defaultIsFalseBargein({ micTranscript: "", micPcm: loud }), false);
});

test("webview2 adapter skips sub-VAD mic transcription when skipSubVadMicAsr is enabled while keeping loopback ASR", async () => {
  const skippedCalls = { loopback: 0, mic: 0 };
  const skippedAdapter = createWebview2CalibrationAdapter({
    platform: "win32",
    env: CREDENTIALS,
    toolPath: TOOL_PATH,
    browserPath: BROWSER_PATH,
    fileExists: () => true,
    skipSubVadMicAsr: true,
    async runTool({ args }) {
      assert.deepEqual(args, ["--mode", "probe"]);
      return { status: 0, stdout: `${probeJson()}\n`, stderr: "" };
    },
    async synthesizeUtterance() {
      return encodePcm16Mono16k(
        decodePcm16Mono16k(synthesizePcm16Tone({ durationMs: 300, amplitude: 12_000, frequencyHz: 330 })),
      );
    },
    async transcribeAudio({ utterance, scope }) {
      if (scope === "loopback") skippedCalls.loopback += 1;
      else skippedCalls.mic += 1;
      return utterance.text;
    },
    async captureStreams({ durationMs, during }) {
      await during();
      const totalFrames = durationMs * (PCM_SPEC.sampleRate / 1_000);
      const leadFrames = WASAPI_CAPTURE_LEAD_MS * (PCM_SPEC.sampleRate / 1_000);
      const tone = decodePcm16Mono16k(synthesizePcm16Tone({ durationMs: 300, amplitude: 12_000, frequencyHz: 330 }));
      const loopback = new Int16Array(totalFrames);
      loopback.set(tone, leadFrames);
      return {
        status: 0,
        stdout: recordSummaryJson({ loopbackFrames: totalFrames, micFrames: totalFrames }),
        stderr: "",
        loopbackWavBytes: makeCanonicalWav(loopback),
        micWavBytes: makeCanonicalWav(new Int16Array(totalFrames)),
      };
    },
    async openBrowser({ server }) {
      const origin = server.origin;
      return {
        ok: true,
        async init() {
          return qualifiedInitStatus(origin);
        },
        async playAndCapture() {
          return {
            ok: true,
            harness: WEBVIEW2_CALIBRATION_HARNESS,
            sameOrigin: true,
            secureContext: true,
            echoCancellationApplied: true,
            audioContextState: "running",
            playbackProcessorMode: "audioworklet",
            captureProcessorMode: "audioworklet",
            pcmBytes: synthesizePcm16Tone({ durationMs: 300, amplitude: 150, frequencyHz: 330 }),
          };
        },
        async close() {},
      };
    },
  });
  const report = await runAcousticAecGate({ mode: MODE_CALIBRATE, platform: "win32", adapter: skippedAdapter });
  assert.equal(report.status, STATUS_PASSED);
  assert.equal(skippedCalls.loopback, FIXED_UTTERANCES.length);
  assert.equal(skippedCalls.mic, 0);
  assert.equal(report.measurements.falseBargeinRate, 0);
});

import { spawn, spawnSync } from "node:child_process";
import { existsSync as fsExistsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import {
  CALIBRATION_REASONS,
  FIXED_UTTERANCES,
  MIN_CALIBRATION_ROUNDS,
  PCM_SPEC,
  PLAYBACK_MODES,
  WASAPI_CAPTURE_LEAD_MS,
  WASAPI_CAPTURE_TAIL_MS,
  WASAPI_TOOL_OUTPUT_LIMIT_BYTES,
  extractPlaybackWindowPcm,
  isRecord,
  parseWasapiLoopbackProbeOutput,
  parseWasapiLoopbackRecordSummary,
  parseWasapiLoopbackWav,
  resolveWasapiLoopbackToolPath,
  safeToken,
} from "./wasapi-calibration-adapter.mjs";
import {
  openWebview2CalibrationBrowser,
  resolveCalibrationBrowserPath,
  startCalibrationServer,
} from "./webview2-calibration-browser.mjs";

export const WEBVIEW2_CALIBRATION_HARNESS = "webview2_same_origin_audiocontext";
export const WEBVIEW2_UNQUALIFIED_PLAYBACK_MODE = "webview2_same_origin_audiocontext_unqualified";
export const WEBVIEW2_RESIDUAL_TAIL_MS = 400;
export const WEBVIEW2_PAGE_TIMEOUT_MS = 45_000;
export const WEBVIEW2_CALIBRATION_REASONS = Object.freeze({
  platform: CALIBRATION_REASONS.platform,
  capture: CALIBRATION_REASONS.capture,
  captureTool: CALIBRATION_REASONS.capture,
  browser: "webview2_calibration_browser_unavailable",
  credentials: "webview2_calibration_credentials_missing",
});
export const WEBVIEW2_PLAYBACK_PROCESSORS = Object.freeze(["audioworklet", "scriptprocessor"]);

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function hasCredential(env, key) {
  return typeof env?.[key] === "string" && env[key].trim().length >= 16;
}

function concatUint8Arrays(chunks) {
  const byteLength = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const merged = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export function probeWebview2CalibrationPrerequisites({
  platform = process.platform,
  env = process.env,
  toolPath,
  browserPath,
  fileExists = fsExistsSync,
} = {}) {
  if (platform !== "win32") return { ready: false, reasonCode: WEBVIEW2_CALIBRATION_REASONS.platform };
  const resolvedTool = toolPath === undefined ? resolveWasapiLoopbackToolPath({ env, fileExists }) : toolPath;
  if (typeof resolvedTool !== "string" || resolvedTool.length === 0 || !fileExists(resolvedTool)) {
    return { ready: false, reasonCode: WEBVIEW2_CALIBRATION_REASONS.captureTool };
  }
  const resolvedBrowser = resolveCalibrationBrowserPath({ env, browserPath, fileExists });
  if (typeof resolvedBrowser !== "string" || resolvedBrowser.length === 0) {
    return { ready: false, reasonCode: WEBVIEW2_CALIBRATION_REASONS.browser };
  }
  if (!hasCredential(env, "MIMO_API_KEY") || !hasCredential(env, "GROQ_API_KEY")) {
    return { ready: false, reasonCode: WEBVIEW2_CALIBRATION_REASONS.credentials };
  }
  return { ready: true, reasonCode: null, toolPath: resolvedTool, browserPath: resolvedBrowser };
}

export function extractEchoReferenceWindow(loopbackPcmBytes, targetFrames) {
  if (!(loopbackPcmBytes instanceof Uint8Array)) return { ok: false, reasonCode: "loopback_pcm_invalid" };
  if (loopbackPcmBytes.byteLength === 0) return { ok: false, reasonCode: "loopback_pcm_empty" };
  if (loopbackPcmBytes.byteLength % 2 !== 0) return { ok: false, reasonCode: "loopback_pcm_odd_length" };
  if (!Number.isInteger(targetFrames) || targetFrames <= 0)
    return { ok: false, reasonCode: "echo_window_target_invalid" };
  const frameCount = loopbackPcmBytes.byteLength / 2;
  const view = new DataView(loopbackPcmBytes.buffer, loopbackPcmBytes.byteOffset, loopbackPcmBytes.byteLength);
  let start = 0;
  while (start < frameCount && Math.abs(view.getInt16(start * 2, true)) <= 4) start += 1;
  if (start >= frameCount) start = 0;
  const output = new Uint8Array(targetFrames * 2);
  const available = Math.min(Math.max(0, frameCount - start), targetFrames);
  if (available > 0) output.set(loopbackPcmBytes.subarray(start * 2, start * 2 + available * 2), 0);
  return { ok: true, pcmBytes: output, onsetFrame: start, availableFrames: available, targetFrames };
}

function userMediaQualified(getUserMedia) {
  if (!isRecord(getUserMedia)) return false;
  return (
    getUserMedia.hasAudioTrack === true &&
    getUserMedia.requestedEchoCancellation === true &&
    getUserMedia.echoCancellationApplied === true &&
    getUserMedia.requestedNoiseSuppression === true &&
    getUserMedia.requestedAutoGainControl === false
  );
}

export function evaluateWebview2HarnessQualification(status, { origin } = {}) {
  const reasons = [];
  if (!isRecord(status)) {
    return { qualified: false, playbackMode: WEBVIEW2_UNQUALIFIED_PLAYBACK_MODE, reasons: ["status_missing"] };
  }
  if (status.ok !== true) reasons.push("status_not_ok");
  if (status.harness !== WEBVIEW2_CALIBRATION_HARNESS) reasons.push("harness_marker_missing");
  if (typeof origin === "string" && status.origin !== origin) reasons.push("origin_mismatch");
  if (status.sameOrigin !== true) reasons.push("same_origin_false");
  if (status.secureContext !== true) reasons.push("secure_context_false");
  if (status.loopbackHttp !== true) reasons.push("loopback_http_false");
  if (status.audioContextState !== "running") reasons.push("audio_context_not_running");
  if (!WEBVIEW2_PLAYBACK_PROCESSORS.includes(status.playbackProcessorMode)) reasons.push("playback_processor_missing");
  if (!WEBVIEW2_PLAYBACK_PROCESSORS.includes(status.captureProcessorMode)) reasons.push("capture_processor_missing");
  if (!userMediaQualified(status.getUserMedia)) reasons.push("get_user_media_unqualified");
  const qualified = reasons.length === 0;
  return {
    qualified,
    playbackMode: qualified ? PLAYBACK_MODES.WEBVIEW2_SAME_ORIGIN_AUDIOCONTEXT : WEBVIEW2_UNQUALIFIED_PLAYBACK_MODE,
    reasons,
  };
}

function roundQualified(result) {
  if (!isRecord(result)) return false;
  return (
    result.harness === WEBVIEW2_CALIBRATION_HARNESS &&
    result.sameOrigin === true &&
    result.secureContext === true &&
    result.audioContextState === "running" &&
    result.echoCancellationApplied === true &&
    WEBVIEW2_PLAYBACK_PROCESSORS.includes(result.playbackProcessorMode) &&
    WEBVIEW2_PLAYBACK_PROCESSORS.includes(result.captureProcessorMode)
  );
}

function defaultRunTool({ toolPath, args, timeoutMs = 30_000 }) {
  const result = spawnSync(toolPath, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: WASAPI_TOOL_OUTPUT_LIMIT_BYTES,
  });
  if (result.error) throw new Error("wasapi_loopback_tool_spawn_failed");
  return {
    status: result.status ?? 1,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
}

function defaultCaptureStreams({
  toolPath,
  durationMs,
  loopbackWavPath,
  micWavPath,
  during,
  timeoutMs = durationMs + 15_000,
}) {
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(
        toolPath,
        [
          "--mode",
          "record",
          "--duration-ms",
          String(durationMs),
          "--loopback-wav",
          loopbackWavPath,
          "--mic-wav",
          micWavPath,
        ],
        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch {
      rejectPromise(new Error("wasapi_loopback_tool_spawn_failed"));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timeoutHandle;
    const finishReject = (error) => {
      if (settled) return;
      settled = true;
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      try {
        child.kill();
      } catch {}
      rejectPromise(error);
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < WASAPI_TOOL_OUTPUT_LIMIT_BYTES) {
        stdout += chunk.slice(0, WASAPI_TOOL_OUTPUT_LIMIT_BYTES - stdout.length);
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < WASAPI_TOOL_OUTPUT_LIMIT_BYTES) {
        stderr += chunk.slice(0, WASAPI_TOOL_OUTPUT_LIMIT_BYTES - stderr.length);
      }
    });
    child.on("error", () => finishReject(new Error("wasapi_loopback_tool_spawn_failed")));
    timeoutHandle = setTimeout(() => {
      finishReject(new Error("wasapi_loopback_record_timeout"));
    }, timeoutMs);
    (async () => {
      await delay(WASAPI_CAPTURE_LEAD_MS);
      if (settled) return;
      try {
        if (typeof during === "function") await during();
      } catch (error) {
        finishReject(error instanceof Error ? error : new Error("webview2_browser_play_capture_failed"));
      }
    })();
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      let loopbackWavBytes;
      let micWavBytes;
      try {
        loopbackWavBytes = readFileSync(loopbackWavPath);
        micWavBytes = readFileSync(micWavPath);
      } catch {
        rejectPromise(new Error("wasapi_loopback_record_output_missing"));
        return;
      }
      resolvePromise({
        status: code ?? 1,
        stdout,
        stderr,
        loopbackWavBytes: Uint8Array.from(loopbackWavBytes),
        micWavBytes: Uint8Array.from(micWavBytes),
      });
    });
  });
}

async function defaultSynthesizeUtterance({ utterance, index, env, signal }) {
  const moduleUrl = new URL("../../../packages/voice/dist/mimo.js", import.meta.url);
  let mimoModule;
  try {
    mimoModule = await import(moduleUrl.href);
  } catch {
    throw new Error("mimo_provider_unavailable");
  }
  const tts = new mimoModule.MimoTtsProvider({
    apiKey: env.MIMO_API_KEY.trim(),
    voiceByProfile: { "companion.default": "冰糖" },
    admission: { assertCurrent() {} },
  });
  const chunks = [];
  const job = {
    jobId: `webview2_acoustic_calibration_${index}`,
    sessionId: "webview2_acoustic_calibration",
    epoch: 0,
    sourceEventId: `webview2_acoustic_calibration_${index}`,
    text: utterance.text,
    locale: "zh-CN",
    voiceProfile: "companion.default",
    expiresAtMs: Date.now() + 60_000,
    interruptible: true,
  };
  for await (const chunk of tts.synthesize(job, signal ?? new AbortController().signal)) {
    if (!(chunk instanceof Uint8Array) || chunk.byteLength % 2 !== 0) throw new Error("mimo_audio_chunk_invalid");
    chunks.push(chunk);
  }
  const pcmBytes = concatUint8Arrays(chunks);
  if (pcmBytes.byteLength === 0) throw new Error("mimo_no_audio");
  return pcmBytes;
}

async function defaultTranscribeAudio({ pcmBytes, env, signal }) {
  const moduleUrl = new URL("../../../packages/voice/dist/groq.js", import.meta.url);
  let groqModule;
  try {
    groqModule = await import(moduleUrl.href);
  } catch {
    throw new Error("groq_provider_unavailable");
  }
  const asr = new groqModule.GroqWhisperAsrProvider({ apiKey: env.GROQ_API_KEY.trim() });
  return asr.transcribe(pcmBytes, "zh-CN", signal ?? AbortSignal.timeout(60_000));
}

export function detectOpenMicVadOnset(pcmBytes, { rmsThreshold = 0.02, onsetFrames = 2, frameSamples = 320 } = {}) {
  if (!(pcmBytes instanceof Uint8Array) || pcmBytes.byteLength < 2 || pcmBytes.byteLength % 2 !== 0) return false;
  const totalSamples = pcmBytes.byteLength / 2;
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
  let consecutive = 0;
  for (let offset = 0; offset + frameSamples <= totalSamples; offset += frameSamples) {
    let sumSq = 0;
    for (let sampleIndex = 0; sampleIndex < frameSamples; sampleIndex += 1) {
      const normalized = view.getInt16((offset + sampleIndex) * 2, true) / 32_768;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / frameSamples);
    if (rms >= rmsThreshold) {
      consecutive += 1;
      if (consecutive >= onsetFrames) return true;
    } else {
      consecutive = 0;
    }
  }
  return false;
}

export function defaultIsFalseBargein({ micTranscript, micPcm }) {
  return typeof micTranscript === "string" && micTranscript.trim().length > 0 && detectOpenMicVadOnset(micPcm);
}

function validateTranscript(transcript) {
  if (typeof transcript !== "string") throw new Error("acoustic_transcript_invalid");
  return transcript;
}

function normalizePcm16Bytes(pcmBytes) {
  if (!(pcmBytes instanceof Uint8Array) || pcmBytes.byteLength === 0 || pcmBytes.byteLength % 2 !== 0) {
    throw new Error("acoustic_utterance_pcm_invalid");
  }
  return pcmBytes;
}

function initFailureCode(status) {
  const errors = isRecord(status) && Array.isArray(status.errors) ? status.errors : [];
  const first = typeof errors[0] === "string" ? errors[0] : "";
  if (first.length > 0) {
    const cleaned = first.replace(/[^A-Za-z0-9_.:-]/gu, "_").slice(0, 60);
    return `webview2_calibration_harness_init_failed:${cleaned}`;
  }
  return "webview2_calibration_harness_init_failed";
}

function captureFailureCode(result) {
  const raw =
    isRecord(result) && typeof result.reasonCode === "string" ? result.reasonCode : "webview2_browser_capture_failed";
  const cleaned = raw.replace(/[^A-Za-z0-9_.:-]/gu, "_").slice(0, 96);
  return /^[A-Za-z0-9_.:-]{1,96}$/u.test(cleaned) && cleaned.length > 0 ? cleaned : "webview2_browser_capture_failed";
}

async function collectWebview2CalibrationObservations({
  toolPath,
  browserPath,
  env,
  runTool,
  captureStreams,
  synthesizeUtterance,
  transcribeAudio,
  openBrowser,
  isFalseBargein,
  skipSubVadMicAsr,
  calibrationId,
  rounds,
  signal,
  tailMs,
}) {
  const probeRun = await runTool({ toolPath, args: ["--mode", "probe"], timeoutMs: 15_000 });
  const probeResult = parseWasapiLoopbackProbeOutput(probeRun?.stdout ?? "");
  if (!probeResult.ok) throw new Error(probeResult.reasonCode);
  if (!isRecord(probeRun) || probeRun.status !== 0) throw new Error("wasapi_loopback_probe_failed");

  let workspace;
  try {
    workspace = mkdtempSync(join(tmpdir(), "gb-webview2-calibration-"));
  } catch {
    throw new Error("wasapi_loopback_workspace_failed");
  }
  let server = null;
  let session = null;
  try {
    server = await startCalibrationServer();
    const synthesized = [];
    for (let index = 0; index < FIXED_UTTERANCES.length; index += 1) {
      const utterance = FIXED_UTTERANCES[index];
      const pcmBytes = normalizePcm16Bytes(await synthesizeUtterance({ utterance, index, env, signal }));
      server.registerAudio(utterance.id, pcmBytes);
      const playbackFrames = pcmBytes.byteLength / 2;
      const expectedDurationMs = Math.max(1, Math.round((playbackFrames / PCM_SPEC.sampleRate) * 1_000));
      synthesized.push({ utterance, pcmBytes, playbackFrames, expectedDurationMs });
    }

    const opened = await openBrowser({
      server,
      origin: server.origin,
      browserPath,
      env,
      timeoutMs: WEBVIEW2_PAGE_TIMEOUT_MS,
    });
    if (!isRecord(opened) || opened.ok === false) {
      throw new Error(
        isRecord(opened) && typeof opened.reasonCode === "string"
          ? opened.reasonCode
          : "webview2_calibration_browser_launch_failed",
      );
    }
    session = opened;
    const initStatus = await session.init();
    if (!isRecord(initStatus)) throw new Error("webview2_calibration_harness_status_invalid");
    if (initStatus.ok !== true) throw new Error(initFailureCode(initStatus));
    const qualification = evaluateWebview2HarnessQualification(initStatus, { origin: server.origin });
    let playbackMode = qualification.playbackMode;
    const qualificationReasons = [...qualification.reasons];

    const playbackCaptures = [];
    let erle = null;
    let doubleTalk = null;
    const falseBargeinRounds = [];
    for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
      let falseBargeinEvents = 0;
      for (let utteranceIndex = 0; utteranceIndex < FIXED_UTTERANCES.length; utteranceIndex += 1) {
        const item = synthesized[utteranceIndex];
        const baseName = `round_${roundIndex + 1}_utterance_${utteranceIndex + 1}`;
        const loopbackWavPath = join(workspace, `${baseName}_loopback.wav`);
        const micWavPath = join(workspace, `${baseName}_mic.wav`);
        const durationMs = Math.max(
          1_000,
          Math.ceil(item.playbackFrames / (PCM_SPEC.sampleRate / 1_000)) +
            WASAPI_CAPTURE_LEAD_MS +
            WASAPI_CAPTURE_TAIL_MS,
        );
        let roundCapture = null;
        const recording = await captureStreams({
          toolPath,
          durationMs,
          loopbackWavPath,
          micWavPath,
          env,
          signal,
          workspace,
          during: async () => {
            roundCapture = await session.playAndCapture({
              utteranceId: item.utterance.id,
              captureId: baseName,
              tailMs,
              timeoutMs: WEBVIEW2_PAGE_TIMEOUT_MS,
            });
          },
        });
        if (!isRecord(recording)) throw new Error("wasapi_loopback_capture_result_invalid");
        if (recording.status !== 0) {
          const failedSummary = parseWasapiLoopbackRecordSummary(recording.stdout ?? "");
          throw new Error(failedSummary.ok ? "wasapi_loopback_record_failed" : failedSummary.reasonCode);
        }
        const summaryResult = parseWasapiLoopbackRecordSummary(recording.stdout);
        if (!summaryResult.ok) throw new Error(summaryResult.reasonCode);
        const loopbackWav = parseWasapiLoopbackWav(recording.loopbackWavBytes);
        if (!loopbackWav.ok) throw new Error(`loopback_${loopbackWav.reasonCode}`);
        if (summaryResult.summary.loopbackFrames !== loopbackWav.frameCount) {
          throw new Error("wasapi_loopback_frame_count_mismatch");
        }
        if (!isRecord(roundCapture) || roundCapture.ok !== true) throw new Error(captureFailureCode(roundCapture));
        const residualPcm = roundCapture.pcmBytes;
        if (!(residualPcm instanceof Uint8Array) || residualPcm.byteLength === 0 || residualPcm.byteLength % 2 !== 0) {
          throw new Error("webview2_browser_capture_invalid");
        }
        if (playbackMode === PLAYBACK_MODES.WEBVIEW2_SAME_ORIGIN_AUDIOCONTEXT && !roundQualified(roundCapture)) {
          playbackMode = WEBVIEW2_UNQUALIFIED_PLAYBACK_MODE;
          qualificationReasons.push("capture_round_unqualified");
        }
        const micHasVadOnset = detectOpenMicVadOnset(residualPcm);
        const micTranscript =
          skipSubVadMicAsr && !micHasVadOnset
            ? ""
            : validateTranscript(
                await transcribeAudio({
                  pcmBytes: residualPcm,
                  scope: "mic",
                  utterance: item.utterance,
                  index: utteranceIndex,
                  round: roundIndex,
                  env,
                  signal,
                }),
              );
        if (roundIndex === 0) {
          const loopbackTranscript = validateTranscript(
            await transcribeAudio({
              pcmBytes: loopbackWav.pcmBytes,
              scope: "loopback",
              utterance: item.utterance,
              index: utteranceIndex,
              round: roundIndex,
              env,
              signal,
            }),
          );
          playbackCaptures.push({
            utteranceId: item.utterance.id,
            pcmBytes: extractPlaybackWindowPcm(loopbackWav.pcmBytes, item.playbackFrames),
            expectedDurationMs: item.expectedDurationMs,
            transcript: loopbackTranscript,
          });
          if (utteranceIndex === 0) {
            const echoWindow = extractEchoReferenceWindow(loopbackWav.pcmBytes, residualPcm.byteLength / 2);
            if (!echoWindow.ok) throw new Error("webview2_echo_reference_window_invalid");
            erle = { echoPcm: echoWindow.pcmBytes, residualPcm };
          }
          if (utteranceIndex === 1) {
            doubleTalk = { referenceText: item.utterance.text, transcript: loopbackTranscript };
          }
        }
        if (
          isFalseBargein({
            utterance: item.utterance,
            round: roundIndex,
            micTranscript,
            micPcm: residualPcm,
            loopbackPcm: loopbackWav.pcmBytes,
          })
        ) {
          falseBargeinEvents += 1;
        }
      }
      falseBargeinRounds.push({
        round: roundIndex + 1,
        falseBargeinEvents,
        playbackWindows: FIXED_UTTERANCES.length,
      });
    }
    return {
      calibrationId,
      playbackMode,
      playbackCaptures,
      erle,
      doubleTalk,
      falseBargein: { rounds: falseBargeinRounds },
      harness: {
        origin: server.origin,
        harnessKind: initStatus.harness,
        sampleRate: initStatus.sampleRate ?? null,
        playbackProcessorMode: initStatus.playbackProcessorMode,
        captureProcessorMode: initStatus.captureProcessorMode,
        echoCancellationRequested: initStatus.getUserMedia?.requestedEchoCancellation === true,
        echoCancellationApplied: initStatus.getUserMedia?.echoCancellationApplied === true,
        tailMs,
        qualificationReasons,
      },
    };
  } finally {
    if (session !== null) {
      try {
        await session.close();
      } catch {}
    }
    if (server !== null) {
      try {
        await server.close();
      } catch {}
    }
    try {
      rmSync(workspace, { recursive: true, force: true });
    } catch {}
  }
}

export function createWebview2CalibrationAdapter(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const fileExists = options.fileExists ?? fsExistsSync;
  const prerequisites = probeWebview2CalibrationPrerequisites({
    platform,
    env,
    toolPath: options.toolPath,
    browserPath: options.browserPath,
    fileExists,
  });
  if (!prerequisites.ready) return null;
  const runTool = options.runTool ?? defaultRunTool;
  const captureStreams = options.captureStreams ?? defaultCaptureStreams;
  const synthesizeUtterance = options.synthesizeUtterance ?? defaultSynthesizeUtterance;
  const transcribeAudio = options.transcribeAudio ?? defaultTranscribeAudio;
  const openBrowser = options.openBrowser ?? openWebview2CalibrationBrowser;
  const isFalseBargein = options.isFalseBargein ?? defaultIsFalseBargein;
  const skipSubVadMicAsr =
    options.skipSubVadMicAsr ?? (options.transcribeAudio === undefined && options.isFalseBargein === undefined);
  const calibrationId = safeToken(options.calibrationId) ?? "webview2_same_origin_calibration";
  const rounds =
    Number.isInteger(options.rounds) && options.rounds >= MIN_CALIBRATION_ROUNDS
      ? options.rounds
      : MIN_CALIBRATION_ROUNDS;
  const tailMs =
    typeof options.tailMs === "number" && Number.isFinite(options.tailMs) && options.tailMs >= 0
      ? options.tailMs
      : WEBVIEW2_RESIDUAL_TAIL_MS;
  return Object.freeze({
    playbackMode: PLAYBACK_MODES.WEBVIEW2_SAME_ORIGIN_AUDIOCONTEXT,
    prerequisites: Object.freeze({
      ready: true,
      reasonCode: null,
      toolPath: prerequisites.toolPath,
      browserPath: prerequisites.browserPath,
    }),
    collectCalibration(signal) {
      return collectWebview2CalibrationObservations({
        toolPath: prerequisites.toolPath,
        browserPath: prerequisites.browserPath,
        env,
        runTool,
        captureStreams,
        synthesizeUtterance,
        transcribeAudio,
        openBrowser,
        isFalseBargein,
        skipSubVadMicAsr,
        calibrationId,
        rounds,
        signal,
        tailMs,
      });
    },
  });
}

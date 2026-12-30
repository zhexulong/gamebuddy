import { spawn, spawnSync } from "node:child_process";
import { existsSync as fsExistsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const PCM_SPEC = Object.freeze({
  sampleRate: 16_000,
  channels: 1,
  encoding: "pcm_s16le",
});

export const FIXED_UTTERANCES = Object.freeze([
  Object.freeze({ id: "utterance_1", text: "你好，今天天气不错。" }),
  Object.freeze({ id: "utterance_2", text: "请帮我把前面的门关上。" }),
  Object.freeze({ id: "utterance_3", text: "我们现在出发去火车站。" }),
  Object.freeze({ id: "utterance_4", text: "记得明天早上七点叫我起床。" }),
  Object.freeze({ id: "utterance_5", text: "这是一段语音测试，请听清楚。" }),
]);

export const PLAYBACK_MODES = Object.freeze({
  WEBVIEW2_SAME_ORIGIN_AUDIOCONTEXT: "webview2_same_origin_audiocontext",
  WINMM: "winmm",
});
export const QUALIFIED_PLAYBACK_MODE = PLAYBACK_MODES.WEBVIEW2_SAME_ORIGIN_AUDIOCONTEXT;

export const MIN_CALIBRATION_ROUNDS = 5;

export const CALIBRATION_REASONS = Object.freeze({
  platform: "calibration_windows_wasapi_loopback_required",
  capture: "calibration_wasapi_loopback_capture_backend_unavailable",
});

export const WASAPI_LOOPBACK_SCHEMA = "gamebuddy-wasapi-loopback/v1";
export const WASAPI_TOOL_ENV = "GAMEBUDDY_WASAPI_LOOPBACK_TOOL";
export const WASAPI_TOOL_RELATIVE_PATHS = Object.freeze([
  "wasapi-loopback-tool/target/x86_64-pc-windows-msvc/release/wasapi-loopback-tool.exe",
  "wasapi-loopback-tool/target/release/wasapi-loopback-tool.exe",
]);
export const WASAPI_CAPTURE_LEAD_MS = 120;
export const WASAPI_CAPTURE_TAIL_MS = 3_000;
export const WASAPI_TOOL_OUTPUT_LIMIT_BYTES = 64 * 1024;

const SAFE_TOKEN = /^[A-Za-z0-9_.:-]{1,128}$/;

export function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function safeToken(value) {
  return typeof value === "string" && SAFE_TOKEN.test(value) ? value : null;
}

function delay(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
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

function isEndpointId(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
}

function parseToolJson(stdout) {
  if (typeof stdout !== "string") return { ok: false, reasonCode: "wasapi_loopback_output_invalid_json" };
  const trimmed = stdout.replace(/^\uFEFF/, "").trim();
  if (trimmed.length === 0) return { ok: false, reasonCode: "wasapi_loopback_output_invalid_json" };
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, reasonCode: "wasapi_loopback_output_invalid_json" };
  }
  if (!isRecord(parsed)) return { ok: false, reasonCode: "wasapi_loopback_output_invalid_json" };
  if (parsed.schema !== WASAPI_LOOPBACK_SCHEMA) {
    return { ok: false, reasonCode: "wasapi_loopback_output_schema_mismatch" };
  }
  if (parsed.ok !== true) {
    const safeError =
      typeof parsed.error === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(parsed.error) ? parsed.error : "unknown";
    return { ok: false, reasonCode: `wasapi_loopback_tool_error:${safeError}` };
  }
  return { ok: true, parsed };
}

export function parseWasapiLoopbackProbeOutput(stdout) {
  const base = parseToolJson(stdout);
  if (!base.ok) return base;
  if (!isEndpointId(base.parsed.renderEndpointId) || !isEndpointId(base.parsed.micEndpointId)) {
    return { ok: false, reasonCode: "wasapi_loopback_probe_endpoint_invalid" };
  }
  return {
    ok: true,
    renderEndpointId: base.parsed.renderEndpointId,
    micEndpointId: base.parsed.micEndpointId,
  };
}

export function parseWasapiLoopbackRecordSummary(stdout) {
  const base = parseToolJson(stdout);
  if (!base.ok) return base;
  const parsed = base.parsed;
  if (parsed.sampleRate !== PCM_SPEC.sampleRate || parsed.channels !== PCM_SPEC.channels) {
    return { ok: false, reasonCode: "wasapi_loopback_record_format_invalid" };
  }
  const integerFields = ["loopbackFrames", "micFrames", "silentPackets", "elapsedMs"];
  for (const field of integerFields) {
    if (!Number.isInteger(parsed[field]) || parsed[field] < 0) {
      return { ok: false, reasonCode: "wasapi_loopback_record_summary_invalid" };
    }
  }
  if (parsed.loopbackFrames === 0 || parsed.micFrames === 0) {
    return { ok: false, reasonCode: "wasapi_loopback_record_summary_invalid" };
  }
  return {
    ok: true,
    summary: Object.freeze({
      sampleRate: parsed.sampleRate,
      channels: parsed.channels,
      loopbackFrames: parsed.loopbackFrames,
      micFrames: parsed.micFrames,
      silentPackets: parsed.silentPackets,
      elapsedMs: parsed.elapsedMs,
    }),
  };
}

export function parseWasapiLoopbackWav(wavBytes) {
  if (!(wavBytes instanceof Uint8Array)) return { ok: false, reasonCode: "wasapi_wav_bytes_invalid" };
  if (wavBytes.byteLength < 44) return { ok: false, reasonCode: "wasapi_wav_header_invalid" };
  const ascii = (offset, length) => {
    let text = "";
    for (let index = 0; index < length; index += 1) text += String.fromCharCode(wavBytes[offset + index]);
    return text;
  };
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  if (
    ascii(0, 4) !== "RIFF" ||
    ascii(8, 4) !== "WAVE" ||
    ascii(12, 4) !== "fmt " ||
    ascii(36, 4) !== "data" ||
    view.getUint32(16, true) !== 16 ||
    view.getUint32(4, true) !== wavBytes.byteLength - 8
  ) {
    return { ok: false, reasonCode: "wasapi_wav_header_invalid" };
  }
  const audioFormat = view.getUint16(20, true);
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const byteRate = view.getUint32(28, true);
  const blockAlign = view.getUint16(32, true);
  const bitsPerSample = view.getUint16(34, true);
  if (
    audioFormat !== 1 ||
    channels !== PCM_SPEC.channels ||
    sampleRate !== PCM_SPEC.sampleRate ||
    byteRate !== PCM_SPEC.sampleRate * PCM_SPEC.channels * 2 ||
    blockAlign !== PCM_SPEC.channels * 2 ||
    bitsPerSample !== 16
  ) {
    return { ok: false, reasonCode: "wasapi_wav_format_invalid" };
  }
  const dataLength = view.getUint32(40, true);
  if (dataLength === 0 || dataLength % 2 !== 0 || 44 + dataLength !== wavBytes.byteLength) {
    return { ok: false, reasonCode: "wasapi_wav_data_length_invalid" };
  }
  return {
    ok: true,
    format: Object.freeze({
      sampleRate: PCM_SPEC.sampleRate,
      channels: PCM_SPEC.channels,
      bitsPerSample: 16,
      encoding: PCM_SPEC.encoding,
    }),
    frameCount: dataLength / 2,
    pcmBytes: wavBytes.slice(44),
  };
}

export function resolveWasapiLoopbackToolPath({
  env = process.env,
  moduleUrl = import.meta.url,
  fileExists = fsExistsSync,
} = {}) {
  const override = typeof env?.[WASAPI_TOOL_ENV] === "string" ? env[WASAPI_TOOL_ENV].trim() : "";
  if (override.length > 0) {
    const absolute = resolve(override);
    return fileExists(absolute) ? absolute : null;
  }
  for (const relative of WASAPI_TOOL_RELATIVE_PATHS) {
    const candidate = fileURLToPath(new URL(relative, moduleUrl));
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

function hasCredential(env, key) {
  return typeof env?.[key] === "string" && env[key].trim().length >= 16;
}

export function probeWasapiCalibrationPrerequisites({
  platform = process.platform,
  env = process.env,
  toolPath,
  fileExists = fsExistsSync,
} = {}) {
  if (platform !== "win32") return { ready: false, reasonCode: CALIBRATION_REASONS.platform };
  const resolvedTool = toolPath === undefined ? resolveWasapiLoopbackToolPath({ env, fileExists }) : toolPath;
  if (typeof resolvedTool !== "string" || resolvedTool.length === 0 || !fileExists(resolvedTool)) {
    return { ready: false, reasonCode: CALIBRATION_REASONS.capture };
  }
  if (!hasCredential(env, "MIMO_API_KEY") || !hasCredential(env, "GROQ_API_KEY")) {
    return { ready: false, reasonCode: CALIBRATION_REASONS.capture };
  }
  return { ready: true, reasonCode: null, toolPath: resolvedTool };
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
        finishReject(error instanceof Error ? error : new Error("wasapi_loopback_playback_failed"));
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

const WAVE_PLAYBACK_HELPER_ENV = "GAMEBUDDY_WIN_HELPER_PATH";
const WAVE_PLAYBACK_HELPER_PATHS = Object.freeze([
  "../../../host/native-rs/gamebuddy-win-helper/target/x86_64-pc-windows-msvc/release/gamebuddy-win-helper.exe",
  "../../../host/native-rs/gamebuddy-win-helper/.dist/win-x64/gamebuddy-win-helper.exe",
]);

function resolveWavePlaybackHelperPath(env, moduleUrl) {
  const override = typeof env?.[WAVE_PLAYBACK_HELPER_ENV] === "string" ? env[WAVE_PLAYBACK_HELPER_ENV].trim() : "";
  if (override.length > 0) {
    const absolute = resolve(override);
    return fsExistsSync(absolute) ? absolute : null;
  }
  for (const relativePath of WAVE_PLAYBACK_HELPER_PATHS) {
    const candidate = fileURLToPath(new URL(relativePath, moduleUrl));
    if (fsExistsSync(candidate)) return candidate;
  }
  return null;
}

function defaultPlayPcm16({ pcmBytes, env, workspace, playbackName, timeoutMs, moduleUrl = import.meta.url }) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (!(pcmBytes instanceof Uint8Array) || pcmBytes.byteLength === 0 || pcmBytes.byteLength % 2 !== 0) {
      rejectPromise(new Error("windows_waveout_pcm_invalid"));
      return;
    }
    let pcmPath;
    try {
      pcmPath = join(workspace, `${playbackName ?? "playback"}.pcm`);
      writeFileSync(pcmPath, pcmBytes);
    } catch {
      rejectPromise(new Error("windows_waveout_scratch_write_failed"));
      return;
    }
    const helperPath = resolveWavePlaybackHelperPath(env, moduleUrl);
    if (helperPath === null) {
      rejectPromise(new Error("windows_waveout_spawn_failed"));
      return;
    }
    const playTimeoutMs = timeoutMs ?? Math.max(10_000, Math.ceil(pcmBytes.byteLength / 32) + 5_000);
    let child;
    try {
      child = spawn(helperPath, ["voice-playback", "--mode", "play", "--device", "default", "--pcm-path", pcmPath], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      rejectPromise(new Error("windows_waveout_spawn_failed"));
      return;
    }
    let settled = false;
    let timeoutHandle;
    const finishReject = (error) => {
      if (settled) return;
      settled = true;
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      rejectPromise(error);
    };
    child.stdout?.resume();
    child.stderr?.resume();
    child.on("error", () => finishReject(new Error("windows_waveout_spawn_failed")));
    timeoutHandle = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finishReject(new Error("windows_waveout_timeout"));
    }, playTimeoutMs);
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      if (code === 0) resolvePromise();
      else rejectPromise(new Error("windows_waveout_play_failed"));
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
    jobId: `acoustic_calibration_${index}`,
    sessionId: "acoustic_calibration",
    epoch: 0,
    sourceEventId: `acoustic_calibration_${index}`,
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

function defaultIsFalseBargein({ micTranscript }) {
  return typeof micTranscript === "string" && micTranscript.trim().length > 0;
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

export function extractPlaybackWindowPcm(loopbackPcmBytes, expectedFrames) {
  if (!(loopbackPcmBytes instanceof Uint8Array) || !Number.isInteger(expectedFrames) || expectedFrames <= 0) {
    throw new RangeError("invalid_playback_window_input");
  }
  const frameCount = Math.floor(loopbackPcmBytes.byteLength / 2);
  const view = new DataView(loopbackPcmBytes.buffer, loopbackPcmBytes.byteOffset, loopbackPcmBytes.byteLength);
  let start = 0;
  while (start < frameCount && Math.abs(view.getInt16(start * 2, true)) <= 4) start += 1;
  if (start >= frameCount) start = 0;
  const output = new Uint8Array(expectedFrames * 2);
  const available = Math.min(Math.max(0, frameCount - start), expectedFrames);
  if (available > 0) output.set(loopbackPcmBytes.subarray(start * 2, start * 2 + available * 2), 0);
  return output;
}

async function collectWasapiCalibrationObservations({
  toolPath,
  env,
  runTool,
  captureStreams,
  synthesizeUtterance,
  transcribeAudio,
  playPcm16,
  playbackMode,
  isFalseBargein,
  calibrationId,
  rounds,
  signal,
}) {
  const probeRun = await runTool({ toolPath, args: ["--mode", "probe"], timeoutMs: 15_000 });
  const probeResult = parseWasapiLoopbackProbeOutput(probeRun?.stdout ?? "");
  if (!probeResult.ok) throw new Error(probeResult.reasonCode);
  if (!isRecord(probeRun) || probeRun.status !== 0) throw new Error("wasapi_loopback_probe_failed");

  let workspace;
  try {
    workspace = mkdtempSync(join(tmpdir(), "gb-acoustic-calibrate-"));
  } catch {
    throw new Error("wasapi_loopback_workspace_failed");
  }
  try {
    const synthesized = [];
    for (let index = 0; index < FIXED_UTTERANCES.length; index += 1) {
      const utterance = FIXED_UTTERANCES[index];
      const pcmBytes = normalizePcm16Bytes(await synthesizeUtterance({ utterance, index, env, signal }));
      const playbackFrames = pcmBytes.byteLength / 2;
      const expectedDurationMs = Math.max(1, Math.round((playbackFrames / PCM_SPEC.sampleRate) * 1_000));
      synthesized.push({ utterance, pcmBytes, playbackFrames, expectedDurationMs });
    }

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
        const recording = await captureStreams({
          toolPath,
          durationMs,
          loopbackWavPath,
          micWavPath,
          env,
          signal,
          workspace,
          during: () => playPcm16({ pcmBytes: item.pcmBytes, env, signal, workspace, playbackName: baseName }),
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
        const micWav = parseWasapiLoopbackWav(recording.micWavBytes);
        if (!micWav.ok) throw new Error(`mic_${micWav.reasonCode}`);
        if (
          summaryResult.summary.loopbackFrames !== loopbackWav.frameCount ||
          summaryResult.summary.micFrames !== micWav.frameCount
        ) {
          throw new Error("wasapi_loopback_frame_count_mismatch");
        }
        if (loopbackWav.frameCount !== micWav.frameCount) {
          throw new Error("wasapi_loopback_streams_unsynchronized");
        }
        const micTranscript = validateTranscript(
          await transcribeAudio({
            pcmBytes: micWav.pcmBytes,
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
            erle = { echoPcm: loopbackWav.pcmBytes, residualPcm: micWav.pcmBytes };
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
            micPcm: micWav.pcmBytes,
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
    };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export function createWasapiCalibrationAdapter(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const fileExists = options.fileExists ?? fsExistsSync;
  const prerequisites = probeWasapiCalibrationPrerequisites({ platform, env, toolPath: options.toolPath, fileExists });
  if (!prerequisites.ready) return null;
  const runTool = options.runTool ?? defaultRunTool;
  const captureStreams = options.captureStreams ?? defaultCaptureStreams;
  const synthesizeUtterance = options.synthesizeUtterance ?? defaultSynthesizeUtterance;
  const transcribeAudio = options.transcribeAudio ?? defaultTranscribeAudio;
  const playPcm16 = options.playPcm16 ?? defaultPlayPcm16;
  const playbackMode =
    options.playbackMode ?? (options.playPcm16 === undefined ? PLAYBACK_MODES.WINMM : QUALIFIED_PLAYBACK_MODE);
  const isFalseBargein = options.isFalseBargein ?? defaultIsFalseBargein;
  const calibrationId = safeToken(options.calibrationId) ?? "wasapi_loopback_calibration";
  const rounds =
    Number.isInteger(options.rounds) && options.rounds >= MIN_CALIBRATION_ROUNDS
      ? options.rounds
      : MIN_CALIBRATION_ROUNDS;
  return Object.freeze({
    prerequisites: Object.freeze({ ready: true, reasonCode: null, toolPath: prerequisites.toolPath }),
    collectCalibration(signal) {
      return collectWasapiCalibrationObservations({
        toolPath: prerequisites.toolPath,
        env,
        runTool,
        captureStreams,
        synthesizeUtterance,
        transcribeAudio,
        playPcm16,
        playbackMode,
        isFalseBargein,
        calibrationId,
        rounds,
        signal,
      });
    },
  });
}

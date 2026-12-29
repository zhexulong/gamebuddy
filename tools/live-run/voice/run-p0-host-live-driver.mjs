#!/usr/bin/env node
import process from "node:process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import { parseVoiceCliFlags } from "./voice-cli-flags.mjs";

import { COMPANION_THINKING_LEVELS } from "../../model-thinking-levels.generated.mjs";
import { loadHostTestModule } from "../../lib/host-test-module.mjs";
import {
  NOT_MEASURED,
  SEGMENT_SPECS,
  buildLatencyReport,
  formatReportText as formatLatencyReportText,
  percentileNearestRank,
} from "../../eval/voice-latency-timeline.mjs";
import {
  DEFAULT_LIVE_THINKING_LEVEL,
  createLiveHostComposition,
  createLiveRuntimeRoot,
  createLiveSpeechRuntime,
  removeLiveRuntimeRoot,
  startLiveReplyGateway,
  waitForPlaybackOutcome,
} from "./live-host-voice-runtime.mjs";

export const REPORT_SCHEMA = "gamebuddy-voice-p0-host-live-driver/v1";
export const MODE_CHECK = "check";
export const MODE_SPEAKER_LOOPBACK = "speaker-loopback";
export const MODE_INTERACTIVE = "interactive";
export const STATUS_PASSED = "passed";
export const STATUS_FAILED = "failed";
export const STATUS_NOT_MEASURED = "not_measured";
export const EXIT_PASSED = 0;
export const EXIT_FAILED = 1;
export const EXIT_NOT_MEASURED = 2;

export const CHECK_EMPTY_DRAFT_AUTO_SUBMIT = "empty_chat_draft_auto_submit";
export const CHECK_NONEMPTY_DRAFT_PRESERVATION = "nonempty_chat_draft_preservation";
export const CHECK_DRAFT_REVISION_CONFLICT = "chat_draft_revision_conflict";
export const CHECK_SIX_SEGMENT_TIMELINE = "six_segment_latency_timeline";
export const CHECK_IDS = Object.freeze([
  CHECK_EMPTY_DRAFT_AUTO_SUBMIT,
  CHECK_NONEMPTY_DRAFT_PRESERVATION,
  CHECK_DRAFT_REVISION_CONFLICT,
  CHECK_SIX_SEGMENT_TIMELINE,
]);

export const DEFAULT_OPERATOR_GATEWAY_BASE_URL = "http://127.0.0.1:8317/v1";
export const OPERATOR_GATEWAY_BASE_URL_ENV = "GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL";
export const CHECK_EVIDENCE_LEVEL = "L1_deterministic_fake_pipeline";
export const LIVE_EVIDENCE_LEVEL = "L4_real_environment";
export const INTERACTIVE_EVIDENCE_LEVEL = "L5_player_release";

export const LIVE_PREREQUISITE_REASONS = Object.freeze({
  platform: "speaker_loopback_windows_platform_required",
  groqKey: "missing_env:GROQ_API_KEY",
  mimoKey: "missing_env:MIMO_API_KEY",
  cpaKey: "missing_env:CPA_OAI_API_KEY",
  gatewayBaseUrl: "invalid:GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL",
});

export const USAGE = [
  "usage: node tools/live-run/voice/run-p0-host-live-driver.mjs --mode check|speaker-loopback|interactive [--json] [--out <report.json>]",
  "                  [--input-device default|wavein:N] [--output-device default|waveout:N|speaker] [--thinking off|minimal|low|medium|high|xhigh|max]",
  "  --mode check            deterministic offline fake gateway/draft driver (CI/local)",
  "  --mode speaker-loopback machine-local L4 real MiMo TTS -> air -> PTT capture -> Groq ASR -> real Host/Pi -> HostService draft policy -> v2_streaming MiMo TTS",
  "  --mode interactive      human L5 driver with pre-warmed resident capture, real Host/Pi v2_streaming speech, draft retention, audio-path and tray-idle checks",
  "  --json                  emit only the JSON report",
  "  --out <path>            write the machine-local JSON report to this path",
  "  --input-device          Windows input selection override (env GAMEBUDDY_WINDOWS_INPUT_DEVICE)",
  "  --output-device         Windows output selection override (env GAMEBUDDY_WINDOWS_OUTPUT_DEVICE); speaker auto-resolves a non-headset speaker",
  `  --thinking <level>       Host Pi turn thinking level (default ${DEFAULT_LIVE_THINKING_LEVEL} for fast interactive voice turns)`,
  "  --idle-seconds <n>      interactive 2-minute idle check duration (default 120; use 5 for single-segment L5 smoke)",
  "  --rounds <n>            interactive speech/PTT round count (default 3; use --rounds 1 --idle-seconds 5 for one clean L5 segment)",
  "exit codes: 0 passed, 1 failed, 2 not_measured or usage error",
].join("\n");

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SAFE_TOKEN = /^[A-Za-z0-9_.:-]{1,96}$/;
const VOICE_DIST_BASE = new URL("../../../packages/voice/dist/", import.meta.url);
const VOICE_PROFILE = "companion.default";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeToken(value) {
  return typeof value === "string" && SAFE_TOKEN.test(value) ? value : null;
}

function safeErrorCode(error) {
  const message = error instanceof Error ? error.message : "";
  return SAFE_TOKEN.test(message) ? message : "internal_error";
}

let voiceModulePromise;

async function deliverVoiceTranscriptWithDraftPolicy(target, transcript, options) {
  const module = await (voiceModulePromise ??= loadHostTestModule("voice.js"));
  return await module.deliverVoiceTranscriptWithDraftPolicy(target, transcript, options);
}

function delay(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

function distUrl(name) {
  return new URL(name, VOICE_DIST_BASE).href;
}

export function createDraftCasTarget({
  initialText = null,
  revision = 0,
  chatThreadId = "check_chat_thread",
  selectionGeneration = 1,
} = {}) {
  let activeSelection = Object.freeze({ chatThreadId, selectionGeneration });
  let draft = { revision, text: initialText };
  const target = Object.freeze({
    readActiveSelection() {
      return activeSelection;
    },
    readDraft() {
      return { revision: draft.revision, text: draft.text };
    },
    saveDraft(_selection, input) {
      if (!isRecord(input) || typeof input.expectedDraftRevision !== "number" || typeof input.text !== "string") {
        throw new Error("invalid_chat_thread_draft");
      }
      if (draft.revision !== input.expectedDraftRevision) throw new Error("chat_draft_revision_conflict");
      draft = { revision: draft.revision + 1, text: input.text };
      return { revision: draft.revision, text: draft.text };
    },
  });
  return {
    target,
    binding: activeSelection,
    getDraft() {
      return { revision: draft.revision, text: draft.text };
    },
    replaceDraft(text) {
      draft = { revision: draft.revision + 1, text };
    },
  };
}

export function createVoiceTranscript({
  text = "你好，今天天气怎么样？",
  inputId = "check_input_01",
  sessionId = "check_voice_session",
  sourceEventId = "check_source_event_01",
  locale = "zh-CN",
  providerId = "fake-asr",
  modelRevision = "fake-v1",
  timestampMs = 1_000,
} = {}) {
  return Object.freeze({
    sessionId,
    sourceEventId,
    inputId,
    text,
    locale,
    providerId,
    modelRevision,
    timestampMs,
    actualFormat: Object.freeze({ sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" }),
  });
}

function checkResult(id, passed, details, failureCode) {
  return {
    id,
    status: passed ? STATUS_PASSED : STATUS_FAILED,
    ...details,
    ...(passed ? {} : { failureCode: failureCode ?? `${id}_failed` }),
  };
}

async function runEmptyDraftAutoSubmitCheck(transcript) {
  const store = createDraftCasTarget({ initialText: null, revision: 0 });
  const submitted = [];
  const result = await deliverVoiceTranscriptWithDraftPolicy(store.target, transcript, {
    mode: "auto_submit",
    binding: store.binding,
    submit: (input) => {
      submitted.push(input);
    },
  });
  const draft = store.getDraft();
  const passed =
    result === "submitted" &&
    submitted.length === 1 &&
    submitted[0].inputId === transcript.inputId &&
    draft.text === null &&
    draft.revision === 0;
  return checkResult(
    CHECK_EMPTY_DRAFT_AUTO_SUBMIT,
    passed,
    {
      result: safeToken(result) ?? "invalid",
      submittedCount: submitted.length,
      draftRevision: draft.revision,
      draftPresent: draft.text !== null,
    },
    "empty_draft_not_submitted",
  );
}

async function runNonEmptyDraftPreservationCheck(transcript, draftText) {
  const store = createDraftCasTarget({ initialText: draftText, revision: 3 });
  const submitted = [];
  const result = await deliverVoiceTranscriptWithDraftPolicy(store.target, transcript, {
    mode: "auto_submit",
    binding: store.binding,
    submit: (input) => {
      submitted.push(input);
    },
  });
  const draft = store.getDraft();
  const preserved = draft.text === draftText && draft.revision === 3;
  const passed = result === "kept_nonempty_draft" && submitted.length === 0 && preserved;
  return checkResult(
    CHECK_NONEMPTY_DRAFT_PRESERVATION,
    passed,
    {
      result: safeToken(result) ?? "invalid",
      submittedCount: submitted.length,
      draftRevision: draft.revision,
      nonEmptyDraftPreserved: preserved,
    },
    "nonempty_draft_not_preserved",
  );
}

async function runDraftRevisionConflictCheck(transcript, conflictingText) {
  const store = createDraftCasTarget({ initialText: null, revision: 4 });
  const original = store.target;
  const racingTarget = Object.freeze({
    readActiveSelection: () => original.readActiveSelection(),
    readDraft: (selection) => original.readDraft(selection),
    saveDraft: (selection, input) => {
      store.replaceDraft(conflictingText);
      return original.saveDraft(selection, input);
    },
  });
  const result = await deliverVoiceTranscriptWithDraftPolicy(racingTarget, transcript, {
    mode: "manual_confirm",
    binding: store.binding,
    submit: () => {
      throw new Error("manual_confirm_must_not_submit");
    },
  });
  const draft = store.getDraft();
  const preservedPlayerEdit = draft.text === conflictingText && draft.revision === 5;
  const passed = result === "draft_conflict" && preservedPlayerEdit;
  return checkResult(
    CHECK_DRAFT_REVISION_CONFLICT,
    passed,
    {
      result: safeToken(result) ?? "invalid",
      draftRevision: draft.revision,
      playerEditPreserved: preservedPlayerEdit,
    },
    "revision_conflict_not_detected",
  );
}

function buildCheckLatencyJsonl() {
  const turns = [
    {
      suffix: "01",
      pttDownAtMs: 10_000,
      pttHeldMs: 180,
      captureStopLagMs: 12,
      maxGapMs: 21,
      asrMs: 240,
      llmMs: 160,
      ttsChunkMs: 85,
      audibleMs: 45,
      replyAudioMs: 860,
    },
    {
      suffix: "02",
      pttDownAtMs: 20_000,
      pttHeldMs: 220,
      captureStopLagMs: 18,
      maxGapMs: 27,
      asrMs: 300,
      llmMs: 200,
      ttsChunkMs: 110,
      audibleMs: 60,
      replyAudioMs: 1_080,
    },
  ];
  const lines = [];
  const captureDurationsMs = [];
  const totalRoundTripWallMs = [];
  for (const turn of turns) {
    captureDurationsMs.push(turn.pttHeldMs);
    totalRoundTripWallMs.push(
      turn.pttHeldMs + turn.asrMs + turn.llmMs + turn.ttsChunkMs + turn.audibleMs + turn.replyAudioMs,
    );
    const inputId = `check_input_${turn.suffix}`;
    const attemptId = `check_attempt_${turn.suffix}`;
    const requestId = `check_request_${turn.suffix}`;
    const speechJobId = `check_speech_${turn.suffix}`;
    const pttReleasedAtMs = turn.pttDownAtMs + turn.pttHeldMs;
    const captureStoppedAtMs = pttReleasedAtMs + turn.captureStopLagMs;
    const asrFinalAtMs = pttReleasedAtMs + turn.asrMs;
    const llmFirstVisibleTokenAtMs = asrFinalAtMs + turn.llmMs;
    const ttsFirstChunkAtMs = llmFirstVisibleTokenAtMs + turn.ttsChunkMs;
    const firstAudiblePcmAtMs = ttsFirstChunkAtMs + turn.audibleMs;
    lines.push(
      JSON.stringify({
        inputId,
        surface: "chat",
        ttsPath: "v1_queue",
        pttDownAtMs: turn.pttDownAtMs,
        pttReleasedAtMs,
        captureStoppedAtMs,
        maxGapMs: turn.maxGapMs,
      }),
    );
    lines.push(
      JSON.stringify({
        inputId,
        attemptId,
        requestId,
        surface: "chat",
        ttsPath: "v1_queue",
        asrFinalAtMs,
        llmFirstVisibleTokenAtMs,
      }),
    );
    lines.push(
      JSON.stringify({
        requestId,
        speechJobId,
        surface: "chat",
        ttsPath: "v1_queue",
        ttsFirstChunkAtMs,
        firstAudiblePcmAtMs,
      }),
    );
  }
  return { jsonlText: `${lines.join("\n")}\n`, captureDurationsMs, totalRoundTripWallMs };
}

function summarizeValues(values) {
  const numeric = values.filter((value) => typeof value === "number" && Number.isFinite(value) && value >= 0);
  if (numeric.length === 0) {
    return { p50: NOT_MEASURED, p95: NOT_MEASURED, measured: 0, notMeasured: values.length };
  }
  return {
    p50: percentileNearestRank(numeric, 50),
    p95: percentileNearestRank(numeric, 95),
    measured: numeric.length,
    notMeasured: values.length - numeric.length,
  };
}

function buildTimingSummary(latencyReport, { captureDurationsMs = [], totalRoundTripWallMs = [] } = {}) {
  const group = latencyReport.groups[0];
  const timelines = Array.isArray(latencyReport.timelines) ? latencyReport.timelines : [];
  const stageDifference = (timeline, toStage, fromStage) => {
    const to = timeline.stages?.[toStage];
    const from = timeline.stages?.[fromStage];
    return typeof to === "number" && Number.isFinite(to) && typeof from === "number" && Number.isFinite(from)
      ? to - from
      : NOT_MEASURED;
  };
  const captureStopMs = (timeline) => {
    const stopped = timeline.diagnostics?.captureStoppedAtMs;
    const released = timeline.stages?.pttReleasedAtMs;
    return typeof stopped === "number" &&
      Number.isFinite(stopped) &&
      typeof released === "number" &&
      Number.isFinite(released)
      ? stopped - released
      : NOT_MEASURED;
  };
  const summarizeLatency = (extract) => summarizeValues(timelines.map(extract));
  const postReleaseBreakdown = {
    captureStopMs: summarizeLatency(captureStopMs),
    asrMs: summarizeLatency((timeline) => {
      const finalAt = timeline.stages?.asrFinalAtMs;
      const stoppedAt = timeline.diagnostics?.captureStoppedAtMs;
      return typeof finalAt === "number" &&
        Number.isFinite(finalAt) &&
        typeof stoppedAt === "number" &&
        Number.isFinite(stoppedAt)
        ? finalAt - stoppedAt
        : NOT_MEASURED;
    }),
    llmFirstTokenMs: summarizeLatency((timeline) =>
      stageDifference(timeline, "llmFirstVisibleTokenAtMs", "asrFinalAtMs"),
    ),
    ttsFirstChunkMs: summarizeLatency((timeline) =>
      stageDifference(timeline, "ttsFirstChunkAtMs", "llmFirstVisibleTokenAtMs"),
    ),
  };
  return {
    surface: group?.surface ?? NOT_MEASURED,
    ttsPath: group?.ttsPath ?? NOT_MEASURED,
    segments: group?.durations ?? {},
    ttfa: group?.ttfa ?? {},
    diagnostics: group?.diagnostics ?? {},
    maxGapMs: group?.diagnostics?.maxGapMs ?? summarizeValues([]),
    captureDurationMs: summarizeValues(captureDurationsMs),
    totalRoundTripWallMs: summarizeValues(totalRoundTripWallMs),
    responsiveness: {
      ttfa: {
        fromPttReleasedMs: group?.ttfa?.fromPttReleasedMs ?? summarizeValues([]),
      },
      postReleaseBreakdown,
      turnDurationObservations: {
        humanSpeakingMs: group?.durations?.pttDownToPttReleasedMs ?? summarizeValues([]),
        totalRoundTripWallMs: summarizeValues(totalRoundTripWallMs),
        fromPttDownMs: group?.ttfa?.fromPttDownMs ?? summarizeValues([]),
      },
    },
  };
}

function summarizeLatencyReport(report) {
  return {
    schema: report.schema,
    percentileMethod: report.percentileMethod,
    input: report.input,
    rejections: report.rejections,
    anomalyCounts: report.anomalyCounts,
    timelines: report.timelines,
    groups: report.groups,
  };
}

function evaluateLatencyTimeline(jsonlText, { minimumTimelines = 1 } = {}) {
  const report = buildLatencyReport(jsonlText);
  const timelines = report.timelines;
  const segmentsMeasured = timelines.every((timeline) =>
    SEGMENT_SPECS.every((spec) => timeline.durations[spec.field] !== NOT_MEASURED),
  );
  const anomalies = timelines.reduce((sum, timeline) => sum + timeline.anomalies.length, 0);
  const passed =
    report.input.rejected === 0 &&
    timelines.length >= minimumTimelines &&
    segmentsMeasured &&
    anomalies === 0 &&
    report.groups.length > 0;
  return { report, passed, timelines: timelines.length, segmentsMeasured, anomalies };
}

export async function runCheckMode() {
  const transcript = createVoiceTranscript({
    text: "CHECK_TRANSCRIPT_TEXT_SHOULD_NOT_LEAK_91b2",
    inputId: "check_input_01",
  });
  const draftText = "CHECK_DRAFT_TEXT_SHOULD_NOT_LEAK_c4d7";
  const conflictingText = "CHECK_PLAYER_EDIT_SHOULD_NOT_LEAK_f8a3";
  const checks = [
    await runEmptyDraftAutoSubmitCheck(transcript),
    await runNonEmptyDraftPreservationCheck(transcript, draftText),
    await runDraftRevisionConflictCheck(transcript, conflictingText),
  ];
  const checkLatency = buildCheckLatencyJsonl();
  const jsonlText = checkLatency.jsonlText;
  const latency = evaluateLatencyTimeline(jsonlText, { minimumTimelines: 2 });
  checks.push(
    checkResult(
      CHECK_SIX_SEGMENT_TIMELINE,
      latency.passed,
      {
        lines: latency.report.input.lines,
        accepted: latency.report.input.accepted,
        rejected: latency.report.input.rejected,
        timelines: latency.report.timelines.length,
        groups: latency.report.groups.length,
        anomalies: latency.anomalies,
      },
      "latency_timeline_incomplete",
    ),
  );
  const status = checks.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED;
  return {
    schema: REPORT_SCHEMA,
    mode: MODE_CHECK,
    evidenceLevel: CHECK_EVIDENCE_LEVEL,
    status,
    checks,
    timing: buildTimingSummary(latency.report, {
      captureDurationsMs: checkLatency.captureDurationsMs,
      totalRoundTripWallMs: checkLatency.totalRoundTripWallMs,
    }),
    latency: summarizeLatencyReport(latency.report),
    latencyJsonl: jsonlText,
  };
}

export function resolveOperatorGatewayBaseUrl(env = process.env) {
  const source = isRecord(env) ? env : {};
  const configured =
    typeof source[OPERATOR_GATEWAY_BASE_URL_ENV] === "string" ? source[OPERATOR_GATEWAY_BASE_URL_ENV].trim() : "";
  const base = configured === "" ? DEFAULT_OPERATOR_GATEWAY_BASE_URL : configured;
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    throw new Error("operator_gateway_base_url_invalid");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error("operator_gateway_base_url_invalid");
  }
  return base.replace(/\/+$/u, "");
}

export function probeLivePrerequisites({ platform = process.platform, env = process.env } = {}) {
  if (platform !== "win32") return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.platform };
  const source = isRecord(env) ? env : {};
  if (typeof source.GROQ_API_KEY !== "string" || source.GROQ_API_KEY.trim().length < 16) {
    return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.groqKey };
  }
  if (typeof source.MIMO_API_KEY !== "string" || source.MIMO_API_KEY.trim().length < 16) {
    return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.mimoKey };
  }
  if (typeof source.CPA_OAI_API_KEY !== "string" || source.CPA_OAI_API_KEY.trim().length === 0) {
    return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.cpaKey };
  }
  try {
    resolveOperatorGatewayBaseUrl(source);
  } catch {
    return { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.gatewayBaseUrl };
  }
  return { ready: true, reasonCode: null };
}

async function runNonEmptyDraftPreservationLiveCheck(service, transcript, draftText) {
  const store = createDraftCasTarget({ initialText: draftText, revision: 3 });
  const result = await service.acceptFinalVoiceWithDraftPolicy(store.target, transcript, {
    mode: "auto_submit",
    binding: store.binding,
  });
  const draft = store.getDraft();
  const preserved = draft.text === draftText && draft.revision === 3;
  const passed = result === "kept_nonempty_draft" && preserved;
  return checkResult(
    CHECK_NONEMPTY_DRAFT_PRESERVATION,
    passed,
    {
      result: safeToken(result) ?? "invalid",
      submittedCount: 0,
      draftRevision: draft.revision,
      nonEmptyDraftPreserved: preserved,
    },
    "nonempty_draft_not_preserved",
  );
}

async function runDraftRevisionConflictLiveCheck(service, transcript, conflictingText) {
  const store = createDraftCasTarget({ initialText: null, revision: 4 });
  const original = store.target;
  const racingTarget = Object.freeze({
    readActiveSelection: () => original.readActiveSelection(),
    readDraft: (selection) => original.readDraft(selection),
    saveDraft: (selection, input) => {
      store.replaceDraft(conflictingText);
      return original.saveDraft(selection, input);
    },
  });
  const result = await service.acceptFinalVoiceWithDraftPolicy(racingTarget, transcript, {
    mode: "manual_confirm",
    binding: store.binding,
  });
  const draft = store.getDraft();
  const preservedPlayerEdit = draft.text === conflictingText && draft.revision === 5;
  const passed = result === "draft_conflict" && preservedPlayerEdit;
  return checkResult(
    CHECK_DRAFT_REVISION_CONFLICT,
    passed,
    {
      result: safeToken(result) ?? "invalid",
      draftRevision: draft.revision,
      playerEditPreserved: preservedPlayerEdit,
    },
    "revision_conflict_not_detected",
  );
}

function makeSpeechJob({ jobId, text, locale, sessionId }) {
  return Object.freeze({
    jobId,
    sessionId,
    epoch: 0,
    sourceEventId: `source_${jobId}`.replaceAll(/[^A-Za-z0-9_-]/gu, "_"),
    text,
    locale,
    voiceProfile: VOICE_PROFILE,
    expiresAtMs: Date.now() + 120_000,
    interruptible: true,
  });
}

async function playTtsOnMixer({ tts, mixer, job, jobId, timeoutMs }) {
  const signal = AbortSignal.timeout(timeoutMs);
  let ttsFirstChunkAtMs;
  let firstAudiblePcmAtMs;
  let bytes = 0;
  for await (const pcm16 of tts.synthesize(job, signal)) {
    if (pcm16.byteLength === 0) continue;
    bytes += pcm16.byteLength;
    if (ttsFirstChunkAtMs === undefined) ttsFirstChunkAtMs = Date.now();
    await mixer.play(jobId, job.epoch, pcm16);
    if (firstAudiblePcmAtMs === undefined) firstAudiblePcmAtMs = Date.now();
  }
  if (ttsFirstChunkAtMs === undefined || firstAudiblePcmAtMs === undefined || bytes === 0) {
    throw new Error("tts_no_audio");
  }
  return { ttsFirstChunkAtMs, firstAudiblePcmAtMs, bytes };
}

function buildTurnJsonl({
  inputId,
  attemptId,
  requestId,
  speechJobId,
  pttDownAtMs,
  pttReleasedAtMs,
  captureStoppedAtMs,
  maxGapMs,
  asrFinalAtMs,
  llmFirstVisibleTokenAtMs,
  ttsFirstChunkAtMs,
  firstAudiblePcmAtMs,
  surface = "chat",
  ttsPath = "v1_queue",
}) {
  const lines = [
    JSON.stringify({
      inputId,
      surface,
      ttsPath,
      pttDownAtMs,
      pttReleasedAtMs,
      captureStoppedAtMs,
      ...(typeof maxGapMs === "number" && Number.isFinite(maxGapMs) && maxGapMs >= 0 ? { maxGapMs } : {}),
    }),
    JSON.stringify({
      inputId,
      attemptId,
      requestId,
      surface,
      ttsPath,
      asrFinalAtMs,
      llmFirstVisibleTokenAtMs,
    }),
    JSON.stringify({
      requestId,
      speechJobId,
      surface,
      ttsPath,
      ttsFirstChunkAtMs,
      firstAudiblePcmAtMs,
    }),
  ];
  return `${lines.join("\n")}\n`;
}

async function closeMixerOnce(mixer, closedSet) {
  if (closedSet.has(mixer)) return;
  closedSet.add(mixer);
  await mixer.close();
}

export async function resolveOutputDeviceSelection({ requested = "default" } = {}) {
  const selection = typeof requested === "string" && requested.trim() !== "" ? requested.trim() : "default";
  if (!(selection === "default" || selection === "speaker" || /^waveout:[0-9]{1,4}$/.test(selection))) {
    throw new Error("invalid_windows_output_device");
  }
  const { listWindowsOutputDevices } = await import(distUrl("windows-audio.js"));
  const devices = await listWindowsOutputDevices();
  if (selection === "speaker") {
    const match =
      devices.find(
        (device) =>
          /(?:\u626c\u58f0\u5668|speaker)/iu.test(device.name) && !/(?:\u8033\u673a|headset)/iu.test(device.name),
      ) ?? devices.find((device) => /(?:\u626c\u58f0\u5668|speaker)/iu.test(device.name));
    if (match === undefined) throw new Error("speaker_output_device_not_found");
    return Object.freeze({
      requested: selection,
      selection: match.id,
      resolvedId: match.id,
      name: match.name,
      availableDevices: devices.map((device) => ({ id: device.id, name: device.name })),
    });
  }
  if (selection === "default") {
    return Object.freeze({
      requested: selection,
      selection: "default",
      resolvedId: "default",
      name: devices[0]?.name ?? null,
      nameSource: "first_enumerated_waveout",
      availableDevices: devices.map((device) => ({ id: device.id, name: device.name })),
    });
  }
  const match = devices.find((device) => device.id === selection);
  if (match === undefined) throw new Error("output_device_selected_missing");
  return Object.freeze({
    requested: selection,
    selection,
    resolvedId: match.id,
    name: match.name,
    availableDevices: devices.map((device) => ({ id: device.id, name: device.name })),
  });
}

function describeResolvedInput(requested, capture) {
  const device = capture?.lastResolvedDevice;
  if (device === undefined) return { requested, resolvedId: requested, name: null, isLoopback: null };
  return {
    requested,
    resolvedId: device.id,
    name: device.name,
    isLoopback: device.isLoopback === true,
  };
}
async function buildLiveReportPath(outPath, mode) {
  if (typeof outPath === "string" && outPath.trim() !== "") return resolve(outPath.trim());
  const directory = join(tmpdir(), "gamebuddy-voice-p0-host-live-driver");
  await mkdir(directory, { recursive: true });
  return join(directory, `${mode}-${randomUUID().replaceAll("-", "")}.json`);
}

async function writeMachineLocalReport(report, outPath, mode) {
  const reportPath = await buildLiveReportPath(outPath, mode);
  await mkdir(dirname(reportPath), { recursive: true });
  const payload = { ...report, reportPath };
  await writeFile(reportPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

function safeId(prefix, suffix) {
  const value = `${prefix}_${suffix}`;
  if (!SAFE_ID.test(value)) throw new Error("invalid_correlation_id");
  return value;
}

export async function runSpeakerLoopbackMode({
  env = process.env,
  platform = process.platform,
  outPath,
  inputDevice: inputDeviceOverride,
  outputDevice: outputDeviceOverride,
  thinkingLevel,
} = {}) {
  const prerequisites = probeLivePrerequisites({ platform, env });
  if (!prerequisites.ready) {
    return buildNotMeasuredReport(MODE_SPEAKER_LOOPBACK, LIVE_EVIDENCE_LEVEL, prerequisites.reasonCode);
  }
  let runtime;
  let composition;
  let replyGateway;
  let root;
  const openMixers = new Set();
  const closedMixers = new WeakSet();
  let promptMixer;
  let capture;
  let captureStarted = false;
  try {
    runtime = await createLiveSpeechRuntime(env);
    root = await createLiveRuntimeRoot();
    const locale =
      typeof env.GAMEBUDDY_VOICE_LOCALE === "string" && env.GAMEBUDDY_VOICE_LOCALE.trim() !== ""
        ? env.GAMEBUDDY_VOICE_LOCALE.trim()
        : "zh-CN";
    const inputDevice =
      typeof inputDeviceOverride === "string" && inputDeviceOverride.trim() !== ""
        ? inputDeviceOverride.trim()
        : typeof env.GAMEBUDDY_WINDOWS_INPUT_DEVICE === "string" && env.GAMEBUDDY_WINDOWS_INPUT_DEVICE.trim() !== ""
          ? env.GAMEBUDDY_WINDOWS_INPUT_DEVICE.trim()
          : "default";
    const requestedOutputDevice =
      typeof outputDeviceOverride === "string" && outputDeviceOverride.trim() !== ""
        ? outputDeviceOverride.trim()
        : typeof env.GAMEBUDDY_WINDOWS_OUTPUT_DEVICE === "string" && env.GAMEBUDDY_WINDOWS_OUTPUT_DEVICE.trim() !== ""
          ? env.GAMEBUDDY_WINDOWS_OUTPUT_DEVICE.trim()
          : "default";
    const outputResolution = await resolveOutputDeviceSelection({ requested: requestedOutputDevice });
    const mixerOutputDevice = outputResolution.selection;
    const promptText =
      typeof env.GAMEBUDDY_VOICE_LOOPBACK_PROMPT === "string" && env.GAMEBUDDY_VOICE_LOOPBACK_PROMPT.trim() !== ""
        ? env.GAMEBUDDY_VOICE_LOOPBACK_PROMPT.trim()
        : "你好，今天天气不错，请复述这一句。";
    const model =
      typeof env.GAMEBUDDY_HOST_LIVE_MODEL === "string" && env.GAMEBUDDY_HOST_LIVE_MODEL.trim() !== ""
        ? env.GAMEBUDDY_HOST_LIVE_MODEL.trim()
        : "deepseek-v4.1-flash";
    const nonce = randomUUID().replaceAll("-", "");
    const inputId = safeId("live_input", nonce);
    const attemptId = safeId("live_attempt", nonce);
    const requestId = safeId("live_request", nonce);
    const speechJobId = safeId("live_speech", nonce);
    composition = await createLiveHostComposition({
      root,
      modelId: model,
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    });
    capture = new runtime.WindowsPttCapture(inputDevice);
    await capture.warmUp();
    const token = `voice_live_${nonce}`;
    const replyTelemetry = [];
    replyGateway = await startLiveReplyGateway({
      tts: runtime.tts,
      outputSelection: mixerOutputDevice,
      token,
      voiceProfile: VOICE_PROFILE,
      onLatencyTelemetry: (record) => replyTelemetry.push(record),
    });
    composition.speechSink.setCurrent(replyGateway.sink);
    promptMixer = await runtime.createStreamingWindowsAudioMixer(mixerOutputDevice);
    openMixers.add(promptMixer);
    if (promptMixer.ready !== true) throw new Error(promptMixer.failureReason ?? "prompt_mixer_not_ready");
    const pttDownAtMs = Date.now();
    await capture.start(30_000);
    captureStarted = true;
    const promptJob = makeSpeechJob({
      jobId: "loopback_prompt",
      text: promptText,
      locale,
      sessionId: "voice_live_loopback",
    });
    await playTtsOnMixer({
      tts: runtime.tts,
      mixer: promptMixer,
      job: promptJob,
      jobId: promptJob.jobId,
      timeoutMs: 30_000,
    });
    await closeMixerOnce(promptMixer, closedMixers);
    const pttReleasedAtMs = Date.now();
    const capturePcm = await capture.stop();
    captureStarted = false;
    const captureStoppedAtMs = Date.now();
    const inputResolution = describeResolvedInput(inputDevice, capture);
    const transcriptText = await runtime.asr.transcribe(capturePcm, locale, AbortSignal.timeout(30_000));
    const asrFinalAtMs = Date.now();
    if (transcriptText.trim().length === 0) throw new Error("asr_empty_transcript");
    const finalVoiceInput = createVoiceTranscript({
      text: transcriptText,
      inputId,
      sessionId: "voice_live_chat",
      sourceEventId: safeId("live_source", nonce),
      locale,
      providerId: runtime.asr.providerId,
      modelRevision: runtime.asr.modelRevision,
      timestampMs: asrFinalAtMs,
    });
    const preservedCheck = await runNonEmptyDraftPreservationLiveCheck(
      composition.service,
      finalVoiceInput,
      "live_player_draft_preserved",
    );
    const conflictCheck = await runDraftRevisionConflictLiveCheck(
      composition.service,
      finalVoiceInput,
      "live_player_edit_preserved",
    );
    composition.resetTurnObservation();
    const emptyStore = createDraftCasTarget({ initialText: null, revision: 0 });
    const submitResult = await composition.service.acceptFinalVoiceWithDraftPolicy(emptyStore.target, finalVoiceInput, {
      mode: "auto_submit",
      binding: emptyStore.binding,
    });
    if (submitResult !== "submitted") throw new Error("live_draft_auto_submit_failed");
    const playbackObservation = await waitForPlaybackOutcome(replyGateway.playback, 120_000);
    if (playbackObservation.terminalStatus !== "completed") throw new Error("live_playback_not_completed");
    const latencyRecord =
      replyTelemetry.find(
        (record) => record.ttsPath === "v2_streaming" && record.speechJobId === playbackObservation.speechJobId,
      ) ?? replyTelemetry.find((record) => record.ttsPath === "v2_streaming");
    if (
      latencyRecord === undefined ||
      typeof latencyRecord.ttsFirstChunkAtMs !== "number" ||
      typeof latencyRecord.firstAudiblePcmAtMs !== "number"
    ) {
      throw new Error("live_v2_latency_telemetry_missing");
    }
    const llmFirstVisibleTokenAtMs = composition.firstVisibleTokenAtMs;
    if (typeof llmFirstVisibleTokenAtMs !== "number") throw new Error("live_llm_first_token_missing");
    const replyCharCount = composition.replyCharCount;
    if (!Number.isSafeInteger(replyCharCount) || replyCharCount <= 0) throw new Error("live_reply_empty");
    await replyGateway.closeMixer();
    const replyFinishedAtMs = Date.now();
    const maxGapMs = replyGateway.mixer.playoutStats?.maxGapMs;
    const emptyDraft = emptyStore.getDraft();
    const autoSubmitCheck = checkResult(
      CHECK_EMPTY_DRAFT_AUTO_SUBMIT,
      emptyDraft.text === null && emptyDraft.revision === 0,
      {
        result: safeToken(submitResult) ?? "invalid",
        submittedCount: 1,
        replyCharCount,
        draftRevision: emptyDraft.revision,
        draftPresent: emptyDraft.text !== null,
      },
      "live_draft_auto_submit_failed",
    );
    const jsonlText = buildTurnJsonl({
      inputId,
      attemptId,
      requestId,
      speechJobId: safeToken(latencyRecord.speechJobId) ?? speechJobId,
      pttDownAtMs,
      pttReleasedAtMs,
      captureStoppedAtMs,
      maxGapMs,
      asrFinalAtMs,
      llmFirstVisibleTokenAtMs,
      ttsFirstChunkAtMs: latencyRecord.ttsFirstChunkAtMs,
      firstAudiblePcmAtMs: latencyRecord.firstAudiblePcmAtMs,
      surface: "chat",
      ttsPath: "v2_streaming",
    });
    const latency = evaluateLatencyTimeline(jsonlText, { minimumTimelines: 1 });
    const asrCheck = checkResult(
      "speaker_loopback_asr_transcript",
      asrFinalAtMs >= pttReleasedAtMs,
      {
        providerId: safeToken(runtime.asr.providerId),
        modelRevision: safeToken(runtime.asr.modelRevision),
        transcriptCharCount: transcriptText.trim().length,
        audioBytes: capturePcm.byteLength,
      },
      "asr_transcript_missing",
    );
    const latencyCheck = checkResult(
      CHECK_SIX_SEGMENT_TIMELINE,
      latency.passed,
      {
        lines: latency.report.input.lines,
        accepted: latency.report.input.accepted,
        rejected: latency.report.input.rejected,
        timelines: latency.report.timelines.length,
        anomalies: latency.anomalies,
      },
      "live_latency_timeline_incomplete",
    );
    const checks = [asrCheck, preservedCheck, conflictCheck, autoSubmitCheck, latencyCheck];
    const status = checks.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED;
    return await writeMachineLocalReport(
      {
        schema: REPORT_SCHEMA,
        mode: MODE_SPEAKER_LOOPBACK,
        evidenceLevel: LIVE_EVIDENCE_LEVEL,
        status,
        checks,
        outputDevice: outputResolution,
        inputDevice: inputResolution,
        timing: buildTimingSummary(latency.report, {
          captureDurationsMs: [pttReleasedAtMs - pttDownAtMs],
          totalRoundTripWallMs: [replyFinishedAtMs - pttDownAtMs],
        }),
        latency: summarizeLatencyReport(latency.report),
        latencyJsonl: jsonlText,
      },
      outPath,
      MODE_SPEAKER_LOOPBACK,
    );
  } catch (error) {
    return buildFailureReport(MODE_SPEAKER_LOOPBACK, LIVE_EVIDENCE_LEVEL, safeErrorCode(error));
  } finally {
    if (capture !== undefined && captureStarted) {
      try {
        await capture.cancel();
      } catch {}
    }
    if (capture !== undefined) {
      try {
        await capture.close();
      } catch {}
    }
    for (const mixer of openMixers) {
      try {
        await closeMixerOnce(mixer, closedMixers);
      } catch {}
    }
    if (replyGateway !== undefined) {
      try {
        await replyGateway.close();
      } catch {}
    }
    if (composition !== undefined) {
      try {
        await composition.dispose();
      } catch {}
    }
    await removeLiveRuntimeRoot(root);
  }
}
function buildNotMeasuredReport(mode, evidenceLevel, reasonCode) {
  return {
    schema: REPORT_SCHEMA,
    mode,
    evidenceLevel,
    status: STATUS_NOT_MEASURED,
    reasonCode,
    checks: [],
  };
}

function buildFailureReport(mode, evidenceLevel, failureCode) {
  return {
    schema: REPORT_SCHEMA,
    mode,
    evidenceLevel,
    status: STATUS_FAILED,
    reasonCode: failureCode,
    checks: [],
  };
}

export async function runInteractiveMode({
  env = process.env,
  platform = process.platform,
  stdin = process.stdin,
  stdout = process.stdout,
  outPath,
  rounds = 3,
  idleCheckSeconds = 120,
  inputDevice: inputDeviceOverride,
  outputDevice: outputDeviceOverride,
  thinkingLevel,
} = {}) {
  const prerequisites = probeLivePrerequisites({ platform, env });
  if (!prerequisites.ready) {
    return buildNotMeasuredReport(MODE_INTERACTIVE, INTERACTIVE_EVIDENCE_LEVEL, prerequisites.reasonCode);
  }
  let runtime;
  let composition;
  let root;
  let activeGateway;
  let capture;
  let captureStarted = false;
  const rl = createInterface({ input: stdin, output: stdout });
  const ask = (prompt) => rl.question(prompt);
  try {
    runtime = await createLiveSpeechRuntime(env);
    root = await createLiveRuntimeRoot();
    const locale =
      typeof env.GAMEBUDDY_VOICE_LOCALE === "string" && env.GAMEBUDDY_VOICE_LOCALE.trim() !== ""
        ? env.GAMEBUDDY_VOICE_LOCALE.trim()
        : "zh-CN";
    const inputDevice =
      typeof inputDeviceOverride === "string" && inputDeviceOverride.trim() !== ""
        ? inputDeviceOverride.trim()
        : typeof env.GAMEBUDDY_WINDOWS_INPUT_DEVICE === "string" && env.GAMEBUDDY_WINDOWS_INPUT_DEVICE.trim() !== ""
          ? env.GAMEBUDDY_WINDOWS_INPUT_DEVICE.trim()
          : "default";
    const requestedOutputDevice =
      typeof outputDeviceOverride === "string" && outputDeviceOverride.trim() !== ""
        ? outputDeviceOverride.trim()
        : typeof env.GAMEBUDDY_WINDOWS_OUTPUT_DEVICE === "string" && env.GAMEBUDDY_WINDOWS_OUTPUT_DEVICE.trim() !== ""
          ? env.GAMEBUDDY_WINDOWS_OUTPUT_DEVICE.trim()
          : "default";
    const outputResolution = await resolveOutputDeviceSelection({ requested: requestedOutputDevice });
    const mixerOutputDevice = outputResolution.selection;
    const model =
      typeof env.GAMEBUDDY_HOST_LIVE_MODEL === "string" && env.GAMEBUDDY_HOST_LIVE_MODEL.trim() !== ""
        ? env.GAMEBUDDY_HOST_LIVE_MODEL.trim()
        : "deepseek-v4.1-flash";
    const configuredRounds = Number.isInteger(rounds) && rounds >= 1 && rounds <= 50 ? rounds : 3;
    const idleRequiredSeconds = Number.isFinite(idleCheckSeconds) && idleCheckSeconds >= 0 ? idleCheckSeconds : 120;
    composition = await createLiveHostComposition({
      root,
      modelId: model,
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    });
    capture = new runtime.WindowsPttCapture(inputDevice);
    // Pre-warm the resident capture helper before any human interaction so the
    // press->release PTT window measures real capture latency, not C# compilation.
    await capture.warmUp();
    const draftPrompt = (
      await ask("ChatDraft retention check: type a draft text to protect (or Enter for default): ")
    ).trim();
    const protectedDraftText = draftPrompt.length > 0 ? draftPrompt : "玩家未发送的草稿内容";
    let audioPath = null;
    let idleElapsedMs = null;
    let draftRetentionVerified = false;
    let lastInputResolution = describeResolvedInput(inputDevice, undefined);
    const captureDurationsMs = [];
    const totalRoundTripWallMs = [];
    const jsonlParts = [];
    const roundSummaries = [];
    for (let round = 1; round <= configuredRounds; round += 1) {
      if (round === 2) {
        stdout.write(
          `Tray/idle check: hide the app window to tray and wait at least ${idleRequiredSeconds}s before continuing.\n`,
        );
        await ask(`Press Enter after waiting ${idleRequiredSeconds}s (do not interact with the app)... `);
        const idleStart = Date.now();
        await delay(idleRequiredSeconds * 1_000);
        await ask("Press Enter to wake the app after the idle period... ");
        idleElapsedMs = Date.now() - idleStart;
      }
      const nonce = randomUUID().replaceAll("-", "");
      const roundToken = `voice_live_${nonce}`;
      const roundTelemetry = [];
      activeGateway = await startLiveReplyGateway({
        tts: runtime.tts,
        outputSelection: mixerOutputDevice,
        token: roundToken,
        voiceProfile: VOICE_PROFILE,
        onLatencyTelemetry: (record) => roundTelemetry.push(record),
      });
      composition.speechSink.setCurrent(activeGateway.sink);
      await ask(`Round ${round}/${configuredRounds}: press Enter to start PTT capture... `);
      const pttDownAtMs = Date.now();
      await capture.start(30_000);
      captureStarted = true;
      await ask("Speak now, then press Enter to release PTT capture... ");
      const pttReleasedAtMs = Date.now();
      const capturePcm = await capture.stop();
      captureStarted = false;
      const captureStoppedAtMs = Date.now();
      lastInputResolution = describeResolvedInput(inputDevice, capture);
      const transcriptText = await runtime.asr.transcribe(capturePcm, locale, AbortSignal.timeout(30_000));
      const asrFinalAtMs = Date.now();
      if (transcriptText.trim().length === 0) throw new Error("asr_empty_transcript");
      const inputId = safeId(`interactive_input_r${round}`, nonce);
      const attemptId = safeId(`interactive_attempt_r${round}`, nonce);
      const requestId = safeId(`interactive_request_r${round}`, nonce);
      const speechJobId = safeId(`interactive_speech_r${round}`, nonce);
      const finalVoiceInput = {
        sessionId: "voice_live_interactive_chat",
        sourceEventId: safeId(`interactive_source_r${round}`, nonce),
        inputId,
        text: transcriptText,
        locale,
        providerId: runtime.asr.providerId,
        modelRevision: runtime.asr.modelRevision,
        timestampMs: asrFinalAtMs,
        actualFormat: Object.freeze({ sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" }),
      };
      const preservation = await runNonEmptyDraftPreservationLiveCheck(
        composition.service,
        finalVoiceInput,
        protectedDraftText,
      );
      draftRetentionVerified = draftRetentionVerified || preservation.status === STATUS_PASSED;
      const conflict = await runDraftRevisionConflictLiveCheck(
        composition.service,
        finalVoiceInput,
        "interactive_player_edit_preserved",
      );
      if (conflict.status !== STATUS_PASSED) throw new Error("interactive_revision_conflict_failed");
      composition.resetTurnObservation();
      const emptyStore = createDraftCasTarget({ initialText: null, revision: 0 });
      const submitResult = await composition.service.acceptFinalVoiceWithDraftPolicy(
        emptyStore.target,
        finalVoiceInput,
        { mode: "auto_submit", binding: emptyStore.binding },
      );
      if (submitResult !== "submitted") throw new Error("interactive_draft_auto_submit_failed");
      const playbackObservation = await waitForPlaybackOutcome(activeGateway.playback, 120_000);
      if (playbackObservation.terminalStatus !== "completed") throw new Error("interactive_playback_not_completed");
      const latencyRecord =
        roundTelemetry.find(
          (record) => record.ttsPath === "v2_streaming" && record.speechJobId === playbackObservation.speechJobId,
        ) ?? roundTelemetry.find((record) => record.ttsPath === "v2_streaming");
      if (
        latencyRecord === undefined ||
        typeof latencyRecord.ttsFirstChunkAtMs !== "number" ||
        typeof latencyRecord.firstAudiblePcmAtMs !== "number"
      ) {
        throw new Error("interactive_v2_latency_telemetry_missing");
      }
      const llmFirstVisibleTokenAtMs = composition.firstVisibleTokenAtMs;
      if (typeof llmFirstVisibleTokenAtMs !== "number") throw new Error("interactive_llm_first_token_missing");
      const replyCharCount = composition.replyCharCount;
      if (!Number.isSafeInteger(replyCharCount) || replyCharCount <= 0) throw new Error("interactive_reply_empty");
      await activeGateway.closeMixer();
      const replyFinishedAtMs = Date.now();
      const maxGapMs = activeGateway.mixer.playoutStats?.maxGapMs;
      await activeGateway.close();
      activeGateway = undefined;
      composition.speechSink.setCurrent(undefined);
      captureDurationsMs.push(pttReleasedAtMs - pttDownAtMs);
      totalRoundTripWallMs.push(replyFinishedAtMs - pttDownAtMs);
      jsonlParts.push(
        buildTurnJsonl({
          inputId,
          attemptId,
          requestId,
          speechJobId: safeToken(latencyRecord.speechJobId) ?? speechJobId,
          pttDownAtMs,
          pttReleasedAtMs,
          captureStoppedAtMs,
          maxGapMs,
          asrFinalAtMs,
          llmFirstVisibleTokenAtMs,
          ttsFirstChunkAtMs: latencyRecord.ttsFirstChunkAtMs,
          firstAudiblePcmAtMs: latencyRecord.firstAudiblePcmAtMs,
          surface: "chat",
          ttsPath: "v2_streaming",
        }),
      );
      roundSummaries.push({
        round,
        transcriptCharCount: transcriptText.trim().length,
        draftPreserved: preservation.status === STATUS_PASSED,
        replyCharCount,
      });
      const pathAnswer = (await ask("Confirm audio path used for this round [headset/speaker/bluetooth]: "))
        .trim()
        .toLowerCase();
      if (!["headset", "speaker", "bluetooth"].includes(pathAnswer)) {
        throw new Error("interactive_audio_path_unconfirmed");
      }
      audioPath = pathAnswer;
      const heard = (await ask("Did you hear the reply clearly? [y/n]: ")).trim().toLowerCase();
      if (heard !== "y" && heard !== "yes") throw new Error("interactive_reply_not_audible");
    }
    const jsonlText = jsonlParts.join("");
    const latency = evaluateLatencyTimeline(jsonlText, { minimumTimelines: configuredRounds });
    const idlePassed = configuredRounds < 2 || (idleElapsedMs !== null && idleElapsedMs >= idleRequiredSeconds * 1_000);
    const checks = [
      checkResult(
        "interactive_rounds_completed",
        roundSummaries.length === configuredRounds,
        { rounds: roundSummaries.length, configuredRounds },
        "interactive_rounds_incomplete",
      ),
      checkResult(
        "draft_retention_verified",
        draftRetentionVerified,
        { draftRetentionVerified },
        "interactive_draft_not_preserved",
      ),
      checkResult(
        "idle_tray_wake_verified",
        idlePassed,
        {
          idleRequiredSeconds,
          ...(idleElapsedMs === null ? {} : { idleElapsedMs }),
        },
        "interactive_idle_wait_too_short",
      ),
      checkResult(
        "audio_path_verified",
        audioPath !== null,
        { audioPath: safeToken(audioPath) ?? "unknown" },
        "interactive_audio_path_unconfirmed",
      ),
      checkResult(
        CHECK_SIX_SEGMENT_TIMELINE,
        latency.passed,
        {
          lines: latency.report.input.lines,
          accepted: latency.report.input.accepted,
          rejected: latency.report.input.rejected,
          timelines: latency.report.timelines.length,
          anomalies: latency.anomalies,
        },
        "interactive_latency_timeline_incomplete",
      ),
    ];
    const status = checks.every((entry) => entry.status === STATUS_PASSED) ? STATUS_PASSED : STATUS_FAILED;
    return await writeMachineLocalReport(
      {
        schema: REPORT_SCHEMA,
        mode: MODE_INTERACTIVE,
        evidenceLevel: INTERACTIVE_EVIDENCE_LEVEL,
        status,
        checks,
        outputDevice: outputResolution,
        inputDevice: lastInputResolution,
        rounds: roundSummaries,
        timing: buildTimingSummary(latency.report, {
          captureDurationsMs,
          totalRoundTripWallMs,
        }),
        latency: summarizeLatencyReport(latency.report),
        latencyJsonl: jsonlText,
      },
      outPath,
      MODE_INTERACTIVE,
    );
  } catch (error) {
    return buildFailureReport(MODE_INTERACTIVE, INTERACTIVE_EVIDENCE_LEVEL, safeErrorCode(error));
  } finally {
    rl.close();
    if (capture !== undefined && captureStarted) {
      try {
        await capture.cancel();
      } catch {}
    }
    if (capture !== undefined) {
      try {
        await capture.close();
      } catch {}
    }
    if (activeGateway !== undefined) {
      try {
        await activeGateway.close();
      } catch {}
    }
    if (composition !== undefined) {
      try {
        await composition.dispose();
      } catch {}
    }
    await removeLiveRuntimeRoot(root);
  }
}
export function formatReportText(report) {
  const lines = [
    `p0-host-live-driver schema=${report.schema} mode=${report.mode} evidence=${report.evidenceLevel} status=${report.status}`,
  ];
  if (report.reasonCode !== undefined) lines.push(`reason=${report.reasonCode}`);
  for (const check of report.checks ?? []) {
    const reason = check.failureCode === undefined ? "" : ` reason=${check.failureCode}`;
    lines.push(`check ${check.id} status=${check.status}${reason}`);
  }
  if (report.latency !== undefined) {
    lines.push(formatLatencyReportText(report.latency));
  }
  if (report.timing !== undefined) {
    for (const [label, summary] of [
      ["captureDurationMs", report.timing.captureDurationMs],
      ["totalRoundTripWallMs", report.timing.totalRoundTripWallMs],
      ["maxGapMs", report.timing.maxGapMs],
    ]) {
      if (summary !== undefined) {
        lines.push(
          `timing ${label} p50=${summary.p50} p95=${summary.p95} measured=${summary.measured} not_measured=${summary.notMeasured}`,
        );
      }
    }
    const responsiveness = report.timing.responsiveness;
    if (responsiveness !== undefined) {
      const ttfa = responsiveness.ttfa?.fromPttReleasedMs;
      if (ttfa !== undefined) {
        lines.push(
          `timing responsiveness.ttfa.fromPttReleasedMs p50=${ttfa.p50} p95=${ttfa.p95} measured=${ttfa.measured} not_measured=${ttfa.notMeasured}`,
        );
      }
      for (const key of ["captureStopMs", "asrMs", "llmFirstTokenMs", "ttsFirstChunkMs"]) {
        const summary = responsiveness.postReleaseBreakdown?.[key];
        if (summary !== undefined) {
          lines.push(
            `timing postReleaseBreakdown.${key} p50=${summary.p50} p95=${summary.p95} measured=${summary.measured} not_measured=${summary.notMeasured}`,
          );
        }
      }
      const turnDuration = responsiveness.turnDurationObservations;
      if (turnDuration !== undefined) {
        for (const [key, summary] of [
          ["humanSpeakingMs", turnDuration.humanSpeakingMs],
          ["totalRoundTripWallMs", turnDuration.totalRoundTripWallMs],
          ["fromPttDownMs", turnDuration.fromPttDownMs],
        ]) {
          if (summary !== undefined) {
            lines.push(
              `timing turnDurationObservation.${key} p50=${summary.p50} p95=${summary.p95} measured=${summary.measured} not_measured=${summary.notMeasured}`,
            );
          }
        }
      }
    }
  }
  if (typeof report.reportPath === "string") lines.push(`report=${report.reportPath}`);
  return lines.join("\n");
}

export function parseCliArgs(argv) {
  const outcome = parseVoiceCliFlags(argv, {
    flags: { "--json": "json" },
    options: {
      "--mode": { key: "mode", missingError: "missing_mode" },
      "--out": {
        key: "out",
        missingError: "missing_out_value",
        validate: (v) => (v === "" ? "missing_out_value" : null),
      },
      "--idle-seconds": {
        key: "idleSeconds",
        validate: (v) => (v === undefined || !/^[0-9]{1,4}$/.test(v) ? "invalid_idle_seconds" : null),
        parse: (v) => Number.parseInt(v, 10),
      },
      "--rounds": {
        key: "rounds",
        validate: (v) => (v === undefined || !/^[0-9]{1,2}$/.test(v) ? "invalid_rounds" : null),
        parse: (v) => Number.parseInt(v, 10),
      },
      "--input-device": {
        key: "inputDevice",
        validate: (v) =>
          v === undefined || !/^(?:default|wavein:[0-9]{1,4})$/.test(v) ? "invalid_input_device" : null,
      },
      "--output-device": {
        key: "outputDevice",
        validate: (v) =>
          v === undefined || !/^(?:default|speaker|waveout:[0-9]{1,4})$/.test(v) ? "invalid_output_device" : null,
      },
      "--thinking": {
        key: "thinkingLevel",
        validate: (v) => (v === undefined || !COMPANION_THINKING_LEVELS.includes(v) ? "invalid_thinking_level" : null),
      },
    },
  });
  if (!outcome.ok) return outcome;
  const {
    mode = null,
    json = false,
    out,
    idleSeconds,
    rounds,
    inputDevice,
    outputDevice,
    thinkingLevel,
  } = outcome.values;
  if (mode !== MODE_CHECK && mode !== MODE_SPEAKER_LOOPBACK && mode !== MODE_INTERACTIVE) {
    return { error: "invalid_mode" };
  }
  const parsed = { mode, json };
  if (out !== undefined) parsed.out = out;
  if (idleSeconds !== undefined) parsed.idleSeconds = idleSeconds;
  if (rounds !== undefined) parsed.rounds = rounds;
  if (inputDevice !== undefined) parsed.inputDevice = inputDevice;
  if (outputDevice !== undefined) parsed.outputDevice = outputDevice;
  if (thinkingLevel !== undefined) parsed.thinkingLevel = thinkingLevel;
  return parsed;
}

export async function runDriver({
  mode,
  env = process.env,
  platform = process.platform,
  outPath,
  stdin,
  stdout,
  inputDevice,
  outputDevice,
  thinkingLevel,
  idleSeconds,
  rounds,
} = {}) {
  if (mode === MODE_CHECK) return await runCheckMode();
  if (mode === MODE_SPEAKER_LOOPBACK) {
    return await runSpeakerLoopbackMode({
      env,
      platform,
      outPath,
      inputDevice,
      outputDevice,
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    });
  }
  if (mode === MODE_INTERACTIVE) {
    return await runInteractiveMode({
      env,
      platform,
      stdin,
      stdout,
      outPath,
      inputDevice,
      outputDevice,
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      ...(idleSeconds === undefined ? {} : { idleCheckSeconds: idleSeconds }),
      ...(rounds === undefined ? {} : { rounds }),
    });
  }
  throw new Error("invalid_driver_mode");
}

function exitCodeFor(report) {
  if (report.status === STATUS_PASSED) return EXIT_PASSED;
  if (report.status === STATUS_FAILED) return EXIT_FAILED;
  return EXIT_NOT_MEASURED;
}

export async function runCliAsync(
  argv,
  {
    stdout = process.stdout,
    stderr = process.stderr,
    env = process.env,
    platform = process.platform,
    stdin = process.stdin,
  } = {},
) {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    stdout.write(`${USAGE}\n`);
    return EXIT_PASSED;
  }
  if (parsed.error !== undefined) {
    stderr.write(`run-p0-host-live-driver: ${parsed.error}\n${USAGE}\n`);
    return EXIT_NOT_MEASURED;
  }
  let report;
  try {
    report = await runDriver({
      mode: parsed.mode,
      env,
      platform,
      outPath: parsed.out,
      stdin,
      stdout,
      ...(parsed.inputDevice === undefined ? {} : { inputDevice: parsed.inputDevice }),
      ...(parsed.outputDevice === undefined ? {} : { outputDevice: parsed.outputDevice }),
      ...(parsed.thinkingLevel === undefined ? {} : { thinkingLevel: parsed.thinkingLevel }),
      ...(parsed.idleSeconds === undefined ? {} : { idleSeconds: parsed.idleSeconds }),
      ...(parsed.rounds === undefined ? {} : { rounds: parsed.rounds }),
    });
  } catch (error) {
    stderr.write(`run-p0-host-live-driver: ${safeErrorCode(error)}\n`);
    return EXIT_FAILED;
  }
  stdout.write(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReportText(report)}\n`);
  return exitCodeFor(report);
}

if (import.meta.main) {
  process.exitCode = await runCliAsync(process.argv.slice(2));
}

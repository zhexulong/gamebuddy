import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CHECK_DRAFT_REVISION_CONFLICT,
  CHECK_EMPTY_DRAFT_AUTO_SUBMIT,
  CHECK_IDS,
  CHECK_NONEMPTY_DRAFT_PRESERVATION,
  CHECK_SIX_SEGMENT_TIMELINE,
  DEFAULT_OPERATOR_GATEWAY_BASE_URL,
  EXIT_NOT_MEASURED,
  EXIT_PASSED,
  LIVE_PREREQUISITE_REASONS,
  MODE_CHECK,
  MODE_SPEAKER_LOOPBACK,
  REPORT_SCHEMA,
  STATUS_NOT_MEASURED,
  STATUS_PASSED,
  createDraftCasTarget,
  formatReportText,
  parseCliArgs,
  probeLivePrerequisites,
  resolveOperatorGatewayBaseUrl,
  runCheckMode,
  runCliAsync,
  runDriver,
} from "./run-p0-host-live-driver.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./run-p0-host-live-driver.mjs", import.meta.url));
const SECRET_ENV_KEYS = ["GROQ_API_KEY", "MIMO_API_KEY", "CPA_OAI_API_KEY"];

function withoutSecretEnv(env = process.env) {
  const result = { ...env };
  for (const key of SECRET_ENV_KEYS) delete result[key];
  return result;
}

function checkById(report, id) {
  const check = report.checks.find((entry) => entry.id === id);
  assert.ok(check, `missing check ${id}`);
  return check;
}

test("check mode reports empty draft auto-submit, non-empty preservation, revision conflict, and latency p50/p95", async () => {
  const report = await runCheckMode();
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, MODE_CHECK);
  assert.equal(report.status, STATUS_PASSED);
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    CHECK_IDS,
  );
  for (const check of report.checks) assert.equal(check.status, STATUS_PASSED);

  const submitted = checkById(report, CHECK_EMPTY_DRAFT_AUTO_SUBMIT);
  assert.equal(submitted.result, "submitted");
  assert.equal(submitted.submittedCount, 1);
  assert.equal(submitted.draftPresent, false);

  const preserved = checkById(report, CHECK_NONEMPTY_DRAFT_PRESERVATION);
  assert.equal(preserved.result, "kept_nonempty_draft");
  assert.equal(preserved.submittedCount, 0);
  assert.equal(preserved.nonEmptyDraftPreserved, true);
  assert.equal(preserved.draftRevision, 3);

  const conflict = checkById(report, CHECK_DRAFT_REVISION_CONFLICT);
  assert.equal(conflict.result, "draft_conflict");
  assert.equal(conflict.playerEditPreserved, true);
  assert.equal(conflict.draftRevision, 5);

  const timelineCheck = checkById(report, CHECK_SIX_SEGMENT_TIMELINE);
  assert.equal(timelineCheck.timelines, 2);
  assert.equal(timelineCheck.anomalies, 0);

  const { latency, timing } = report;
  assert.equal(latency.input.lines, 6);
  assert.equal(latency.input.accepted, 6);
  assert.equal(latency.input.rejected, 0);
  assert.equal(latency.groups.length, 1);
  const [group] = latency.groups;
  assert.equal(group.surface, "chat");
  assert.equal(group.ttsPath, "v1_queue");
  assert.equal(group.timelines, 2);
  assert.equal(group.durations.pttDownToPttReleasedMs.p50, 180);
  assert.equal(group.durations.pttDownToPttReleasedMs.p95, 220);
  assert.equal(group.durations.pttReleasedToAsrFinalMs.p50, 240);
  assert.equal(group.durations.pttReleasedToAsrFinalMs.p95, 300);
  assert.equal(group.durations.asrFinalToLlmFirstVisibleTokenMs.p50, 160);
  assert.equal(group.durations.asrFinalToLlmFirstVisibleTokenMs.p95, 200);
  assert.equal(group.durations.llmFirstVisibleTokenToTtsFirstChunkMs.p50, 85);
  assert.equal(group.durations.llmFirstVisibleTokenToTtsFirstChunkMs.p95, 110);
  assert.equal(group.durations.ttsFirstChunkToFirstAudiblePcmMs.p50, 45);
  assert.equal(group.durations.ttsFirstChunkToFirstAudiblePcmMs.p95, 60);
  assert.equal(group.durations.pttDownToFirstAudiblePcmMs.p50, 710);
  assert.equal(group.durations.pttDownToFirstAudiblePcmMs.p95, 890);
  assert.equal(group.ttfa.fromPttReleasedMs.p50, 530);
  assert.equal(group.ttfa.fromPttReleasedMs.p95, 670);
  assert.equal(group.ttfa.fromPttDownMs.p50, 710);
  assert.equal(group.ttfa.fromPttDownMs.p95, 890);
  assert.equal(group.diagnostics.maxGapMs.p50, 21);
  assert.equal(group.diagnostics.captureStoppedAtMs.p50, 10_192);
  assert.equal(timing.maxGapMs.p50, 21);
  assert.equal(timing.captureDurationMs.p50, 180);
  assert.equal(timing.captureDurationMs.p95, 220);
  assert.equal(timing.totalRoundTripWallMs.p50, 1_570);
  assert.equal(timing.totalRoundTripWallMs.p95, 1_970);
  const responsiveness = timing.responsiveness;
  assert.equal(responsiveness.ttfa.fromPttReleasedMs.p50, 530);
  assert.equal(responsiveness.ttfa.fromPttReleasedMs.p95, 670);
  assert.deepEqual(Object.keys(responsiveness.postReleaseBreakdown), [
    "captureStopMs",
    "asrMs",
    "llmFirstTokenMs",
    "ttsFirstChunkMs",
  ]);
  assert.equal(responsiveness.postReleaseBreakdown.captureStopMs.p50, 12);
  assert.equal(responsiveness.postReleaseBreakdown.captureStopMs.p95, 18);
  assert.equal(responsiveness.postReleaseBreakdown.asrMs.p50, 228);
  assert.equal(responsiveness.postReleaseBreakdown.asrMs.p95, 282);
  assert.equal(responsiveness.postReleaseBreakdown.llmFirstTokenMs.p50, 160);
  assert.equal(responsiveness.postReleaseBreakdown.llmFirstTokenMs.p95, 200);
  assert.equal(responsiveness.postReleaseBreakdown.ttsFirstChunkMs.p50, 85);
  assert.equal(responsiveness.postReleaseBreakdown.ttsFirstChunkMs.p95, 110);
  assert.equal(responsiveness.turnDurationObservations.humanSpeakingMs.p50, 180);
  assert.equal(responsiveness.turnDurationObservations.humanSpeakingMs.p95, 220);
  assert.equal(responsiveness.turnDurationObservations.totalRoundTripWallMs.p50, 1_570);
  assert.equal(responsiveness.turnDurationObservations.totalRoundTripWallMs.p95, 1_970);
  assert.equal(responsiveness.turnDurationObservations.fromPttDownMs.p50, 710);
  assert.equal(responsiveness.turnDurationObservations.fromPttDownMs.p95, 890);
});

test("check mode report and JSONL leak no transcript, draft text, or credentials", async () => {
  const report = await runCheckMode();
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("CHECK_TRANSCRIPT_TEXT_SHOULD_NOT_LEAK_91b2"), false);
  assert.equal(serialized.includes("CHECK_DRAFT_TEXT_SHOULD_NOT_LEAK_c4d7"), false);
  assert.equal(serialized.includes("CHECK_PLAYER_EDIT_SHOULD_NOT_LEAK_f8a3"), false);
  assert.equal(serialized.includes('"text"'), false);
  assert.equal(serialized.includes("pcm"), false);
  assert.equal(report.latencyJsonl.includes("CHECK_"), false);
  const parsedLines = report.latencyJsonl
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const line of parsedLines) {
    assert.deepEqual(
      Object.keys(line).filter((key) => key.toLowerCase().includes("text") || key.toLowerCase().includes("key")),
      [],
    );
  }
});

test("createDraftCasTarget enforces optimistic revision CAS", () => {
  const store = createDraftCasTarget({ initialText: null, revision: 2 });
  assert.deepEqual(store.getDraft(), { revision: 2, text: null });
  const saved = store.target.saveDraft(store.binding, { expectedDraftRevision: 2, text: "first" });
  assert.deepEqual(saved, { revision: 3, text: "first" });
  assert.throws(
    () => store.target.saveDraft(store.binding, { expectedDraftRevision: 2, text: "second" }),
    /chat_draft_revision_conflict/,
  );
  assert.deepEqual(store.getDraft(), { revision: 3, text: "first" });
});

test("live prerequisites return named not_measured reasons without touching cloud endpoints", () => {
  assert.deepEqual(probeLivePrerequisites({ platform: "linux", env: {} }), {
    ready: false,
    reasonCode: LIVE_PREREQUISITE_REASONS.platform,
  });
  assert.deepEqual(probeLivePrerequisites({ platform: "win32", env: {} }), {
    ready: false,
    reasonCode: LIVE_PREREQUISITE_REASONS.groqKey,
  });
  assert.deepEqual(
    probeLivePrerequisites({
      platform: "win32",
      env: { GROQ_API_KEY: "groq_key_value_123456", MIMO_API_KEY: "mimo_key_value_123456" },
    }),
    { ready: false, reasonCode: LIVE_PREREQUISITE_REASONS.cpaKey },
  );
  assert.deepEqual(
    probeLivePrerequisites({
      platform: "win32",
      env: {
        GROQ_API_KEY: "groq_key_value_123456",
        MIMO_API_KEY: "mimo_key_value_123456",
        CPA_OAI_API_KEY: "test-key",
        GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL: "http://127.0.0.1:8317/v1",
      },
    }),
    { ready: true, reasonCode: null },
  );
});

test("operator gateway base URL defaults and rejects malformed values", () => {
  assert.equal(resolveOperatorGatewayBaseUrl({}), DEFAULT_OPERATOR_GATEWAY_BASE_URL);
  assert.equal(
    resolveOperatorGatewayBaseUrl({ GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL: "https://gateway.example/v1/" }),
    "https://gateway.example/v1",
  );
  assert.throws(
    () => resolveOperatorGatewayBaseUrl({ GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL: "ftp://gateway.example/v1" }),
    /operator_gateway_base_url_invalid/,
  );
  assert.throws(
    () => resolveOperatorGatewayBaseUrl({ GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL: "http://user:pass@gateway.example/v1" }),
    /operator_gateway_base_url_invalid/,
  );
});

test("speaker-loopback without credentials is honestly not_measured and leaks no env values", async () => {
  const secret = "SECRET_SHOULD_NOT_LEAK_1234567890";
  const report = await runDriver({
    mode: MODE_SPEAKER_LOOPBACK,
    platform: "win32",
    env: { GROQ_API_KEY: secret },
  });
  assert.equal(report.mode, MODE_SPEAKER_LOOPBACK);
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(report.reasonCode, LIVE_PREREQUISITE_REASONS.mimoKey);
  assert.equal(JSON.stringify(report).includes(secret), false);
});

test("parseCliArgs accepts device flags, out path, interactive options and rejects invalid values", () => {
  assert.deepEqual(parseCliArgs(["--mode", "check", "--json"]), { mode: "check", json: true });
  assert.deepEqual(
    parseCliArgs(["--mode", "speaker-loopback", "--output-device", "waveout:1", "--input-device", "wavein:0"]),
    {
      mode: "speaker-loopback",
      json: false,
      inputDevice: "wavein:0",
      outputDevice: "waveout:1",
    },
  );
  assert.deepEqual(
    parseCliArgs([
      "--mode=interactive",
      "--json",
      "--out",
      "report.json",
      "--idle-seconds",
      "120",
      "--rounds",
      "3",
      "--output-device=speaker",
    ]),
    {
      mode: "interactive",
      json: true,
      out: "report.json",
      idleSeconds: 120,
      rounds: 3,
      outputDevice: "speaker",
    },
  );
  assert.equal(parseCliArgs([]).error, "invalid_mode");
  assert.equal(parseCliArgs(["--mode", "check", "--output-device", "waveout:bad"]).error, "invalid_output_device");
  assert.equal(parseCliArgs(["--mode", "check", "--input-device", "wavein:bad"]).error, "invalid_input_device");
  const sentinel = "ARG_SENTINEL_SECRET_42";
  assert.equal(parseCliArgs(["--mode", "check", `--${sentinel}`]).error, "unknown_argument");
});

test("CLI --mode check --json exits 0 with passed deterministic report", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "check", "--json"], {
    encoding: "utf8",
    env: withoutSecretEnv(),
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

test("CLI --mode speaker-loopback --json without credentials stays not_measured", () => {
  const secret = "CLI_SECRET_SHOULD_NOT_LEAK_9876543210";
  const env = withoutSecretEnv();
  env.MIMO_API_KEY = secret.slice(0, 12);
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "speaker-loopback", "--json"], {
    encoding: "utf8",
    env,
  });
  assert.equal(run.status, EXIT_NOT_MEASURED, run.stderr);
  assert.equal(run.stderr, "");
  const report = JSON.parse(run.stdout);
  assert.equal(report.mode, MODE_SPEAKER_LOOPBACK);
  assert.equal(report.status, STATUS_NOT_MEASURED);
  assert.equal(JSON.stringify(report).includes(secret), false);
});

test("CLI unknown arguments are rejected without echoing their text", () => {
  const sentinel = "ARG_SENTINEL_SECRET_42";
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "check", `--${sentinel}`], {
    encoding: "utf8",
    env: withoutSecretEnv(),
  });
  assert.equal(run.status, EXIT_NOT_MEASURED);
  assert.equal(run.stderr.includes(sentinel), false);
  assert.equal(run.stdout.includes(sentinel), false);
});

test("CLI --help documents all three modes and exit codes", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--help"], {
    encoding: "utf8",
    env: withoutSecretEnv(),
  });
  assert.equal(run.status, EXIT_PASSED);
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.includes("speaker-loopback"), true);
  assert.equal(run.stdout.includes("interactive"), true);
  assert.equal(run.stdout.includes("not_measured"), true);
});

test("runCliAsync check mode emits textual content-free summary", async () => {
  const out = [];
  const err = [];
  const code = await runCliAsync(["--mode", "check"], {
    stdout: { write: (chunk) => out.push(chunk) },
    stderr: { write: (chunk) => err.push(chunk) },
    env: withoutSecretEnv(),
  });
  assert.equal(code, EXIT_PASSED);
  assert.deepEqual(err, []);
  const text = out.join("");
  assert.equal(text.includes("status=passed"), true);
  assert.equal(text.includes("CHECK_TRANSCRIPT_TEXT"), false);
  assert.equal(text.includes("pttDownToPttReleasedMs"), true);
});

test("formatReportText summarizes checks and segment p50/p95 without secrets", async () => {
  const report = await runCheckMode();
  const text = formatReportText(report);
  assert.equal(text.includes("mode=check"), true);
  assert.equal(text.includes("pttDownToPttReleasedMs"), true);
  assert.equal(text.includes("p50="), true);
  assert.equal(text.includes("timing responsiveness.ttfa.fromPttReleasedMs"), true);
  assert.equal(text.includes("timing postReleaseBreakdown.captureStopMs"), true);
  assert.equal(text.includes("timing turnDurationObservation.humanSpeakingMs"), true);
  assert.equal(text.includes("CHECK_DRAFT_TEXT"), false);
});

test("CLI --help documents single-segment L5 single round/idle options", () => {
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--help"], {
    encoding: "utf8",
    env: withoutSecretEnv(),
  });
  assert.equal(run.status, EXIT_PASSED);
  assert.equal(run.stdout.includes("--rounds 1 --idle-seconds 5"), true);
});

test("parseCliArgs accepts --thinking and rejects unknown thinking levels", () => {
  assert.deepEqual(parseCliArgs(["--mode", "check", "--thinking", "off"]), {
    mode: "check",
    json: false,
    thinkingLevel: "off",
  });
  assert.deepEqual(parseCliArgs(["--mode=interactive", "--thinking=minimal"]), {
    mode: "interactive",
    json: false,
    thinkingLevel: "minimal",
  });
  assert.equal(parseCliArgs(["--mode", "check", "--thinking", "turbo"]).error, "invalid_thinking_level");
  assert.equal(parseCliArgs(["--mode", "check", "--thinking"]).error, "invalid_thinking_level");
});

test("live host voice composition defaults to fast interactive thinking", async () => {
  const { DEFAULT_LIVE_THINKING_LEVEL } = await import("./live-host-voice-runtime.mjs");
  assert.equal(DEFAULT_LIVE_THINKING_LEVEL === "off" || DEFAULT_LIVE_THINKING_LEVEL === "minimal", true);
  const run = spawnSync(process.execPath, [SCRIPT_PATH, "--help"], {
    encoding: "utf8",
    env: withoutSecretEnv(),
  });
  assert.equal(run.status, EXIT_PASSED);
  assert.equal(run.stdout.includes("--thinking"), true);
  assert.equal(run.stdout.includes(DEFAULT_LIVE_THINKING_LEVEL), true);
});

test("delegating speech sink forwards the exact v2 publisher lifecycle and is a no-op when unset", async () => {
  const { createDelegatingSpeechSink, waitForPlaybackOutcome } = await import("./live-host-voice-runtime.mjs");
  const sink = createDelegatingSpeechSink();
  await sink.begin("turn_unset");
  await sink.append("delta");
  await sink.finalize();
  await sink.cancel();
  const calls = [];
  sink.setCurrent({
    async begin(turnId) {
      calls.push(["begin", turnId]);
    },
    async append(delta) {
      calls.push(["append", delta]);
    },
    async finalize() {
      calls.push(["finalize"]);
    },
    async cancel() {
      calls.push(["cancel"]);
    },
  });
  await sink.begin("turn_01");
  await sink.append("你好");
  await sink.finalize();
  await sink.cancel();
  assert.deepEqual(calls, [["begin", "turn_01"], ["append", "你好"], ["finalize"], ["cancel"]]);
  const outcome = await waitForPlaybackOutcome(
    [{ type: "gateway_state" }, { type: "playback_observation", terminalStatus: "completed", speechJobId: "job_01" }],
    50,
  );
  assert.equal(outcome.terminalStatus, "completed");
  await assert.rejects(() => waitForPlaybackOutcome([{ type: "gateway_state" }], 10), /live_playback_timeout/);
});

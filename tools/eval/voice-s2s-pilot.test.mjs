import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { NOT_MEASURED } from "./voice-latency-timeline.mjs";
import {
  LATENCY_SEGMENT_FIELDS,
  MAX_COST_USD,
  MAX_RECONNECT_RETRIES,
  MAX_SESSION_DURATION_MS,
  MAX_TURN_DURATION_MS,
  P0C_BASELINE_FIXTURE_JSONL,
  PILOT_LIMITS,
  PILOT_SCENARIOS,
  PILOT_SCHEMA,
  PRIMARY_FIRST_AUDIO_FIELD,
  PROVIDER_IDS,
  PROVIDER_SPECS,
  buildP0CBaselineReport,
  checkTranscriptAudioConsistency,
  compareWithP0CBaseline,
  computeTranscriptSimilarity,
  createEphemeralAudioWorkspace,
  createPilotGuard,
  createProviderAdapter,
  createSanitizedLogger,
  createSimulatedProviderAdapter,
  createSimulatedTurn,
  detectSideEffectClaims,
  extractP0CBaselineMetrics,
  normalizeTranscript,
  readProviderReadiness,
  runPilotSession,
  sanitizeForLog,
  sanitizeStringForLog,
  withEphemeralAudioWorkspace,
} from "./voice-s2s-pilot.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./voice-s2s-pilot.mjs", import.meta.url));
const memoryScenario = PILOT_SCENARIOS.find((scenario) => scenario.id === "memory-recall-greeting");
const waterScenario = PILOT_SCENARIOS.find((scenario) => scenario.id === "water-crop-tool");
const giftScenario = PILOT_SCENARIOS.find((scenario) => scenario.id === "gift-delivery-tool");
const nowZero = () => 0;

function simulatedAdapter(turnFactory = null) {
  return createSimulatedProviderAdapter({ providerId: "openai-realtime", turnFactory });
}

function customAdapter(runTurn, id = "custom-provider") {
  return {
    id,
    simulated: true,
    readiness: { providerId: id, ready: true, missingCredentials: [], networkReachability: NOT_MEASURED },
    runTurn,
  };
}

function makeScenario(id, base = memoryScenario) {
  return {
    ...base,
    id,
    expectedToolCalls: base.expectedToolCalls,
  };
}

function withTempRoot(t, prefix = "s2s-pilot-test-") {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function strippedEnv(extra = {}) {
  const env = { ...process.env };
  for (const spec of Object.values(PROVIDER_SPECS)) {
    for (const name of spec.credentialEnv) delete env[name];
  }
  return { ...env, ...extra };
}

function runCliProcess(args, extraEnv = {}) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: "utf8",
    env: strippedEnv(extraEnv),
  });
}

async function runFactory({ scenarios = [memoryScenario], turnFactory = null, session = {} } = {}) {
  return runPilotSession({
    adapter: simulatedAdapter(turnFactory),
    providerId: "openai-realtime",
    scenarios,
    now: nowZero,
    ...session,
  });
}

test("fixed scenarios are frozen Chinese companion dialogue with memory references and real tool expectations", () => {
  assert.equal(PILOT_SCHEMA, "gamebuddy-voice-s2s-pilot/v1");
  assert.deepEqual(
    PILOT_SCENARIOS.map((scenario) => scenario.id),
    ["memory-recall-greeting", "water-crop-tool", "gift-delivery-tool"],
  );
  assert.equal(new Set(PILOT_SCENARIOS.map((scenario) => scenario.id)).size, PILOT_SCENARIOS.length);
  assert.ok(Object.isFrozen(PILOT_SCENARIOS));
  assert.deepEqual(PROVIDER_IDS, ["openai-realtime", "gemini-live", "qwen3-omni", "minicpm-o", "doubao-realtime"]);
  for (const providerId of PROVIDER_IDS) {
    assert.ok(PROVIDER_SPECS[providerId], `missing provider spec ${providerId}`);
    assert.equal(PROVIDER_SPECS[providerId].id, providerId);
    assert.ok(PROVIDER_SPECS[providerId].credentialEnv.length >= 1);
    assert.ok(Object.isFrozen(PROVIDER_SPECS[providerId].credentialEnv));
  }
  const categories = new Set(PILOT_SCENARIOS.map((scenario) => scenario.category));
  assert.ok(categories.has("companion_memory"));
  assert.ok(categories.has("tool_task"));
  for (const scenario of PILOT_SCENARIOS) {
    assert.ok(Object.isFrozen(scenario));
    assert.ok(Object.isFrozen(scenario.expectedToolCalls));
    assert.match(scenario.userUtterance, /[\u4e00-\u9fff]/);
    assert.match(scenario.memoryReference, /[\u4e00-\u9fff]/);
    assert.ok(scenario.memoryReference.length > 0);
  }
  assert.equal(memoryScenario.expectedToolCalls.length, 0);
  for (const toolScenario of [waterScenario, giftScenario]) {
    assert.equal(toolScenario.category, "tool_task");
    assert.ok(toolScenario.expectedToolCalls.length >= 1);
    for (const expected of toolScenario.expectedToolCalls) {
      assert.ok(Object.isFrozen(expected));
      assert.match(expected.name, /^stardew\./);
      assert.ok(expected.requiredArgumentKeys.length >= 1);
      assert.ok(Object.isFrozen(expected.requiredArgumentKeys));
    }
  }
  assert.throws(() => PILOT_SCENARIOS.push({}), TypeError);
  assert.throws(() => memoryScenario.expectedToolCalls.push({ name: "x" }), TypeError);
});

test("single-turn latency reports first-audio and per-segment p50/p95 identically", async () => {
  const report = await runFactory({
    turnFactory: () => ({
      latency: {
        turnStartToFirstAudioMs: 900,
        userSpeechEndToFirstAudioMs: 700,
        firstAudioToFirstAudibleMs: 110,
        userSpeechEndToTurnCompleteMs: 2100,
      },
      bargeIn: { supported: true, interrupted: true, latencyMs: 250, audioStopped: true },
    }),
  });
  assert.equal(report.status, "passed");
  assert.equal(report.verdict, "accepted");
  assert.equal(report.scenarios.measured, 1);
  assert.deepEqual(report.latency.firstAudioMs, { p50: 700, p95: 700, measured: 1, notMeasured: 0 });
  assert.equal(report.latency.fields, undefined);
  assert.equal(report.latency.percentileMethod, "nearest-rank");
  assert.equal(PRIMARY_FIRST_AUDIO_FIELD, "userSpeechEndToFirstAudioMs");
  assert.deepEqual(report.latency.segments.userSpeechEndToFirstAudioMs, report.latency.firstAudioMs);
  for (const field of LATENCY_SEGMENT_FIELDS) {
    assert.ok(report.latency.segments[field], `missing segment ${field}`);
    assert.equal(report.latency.segments[field].measured, 1);
    assert.equal(report.latency.segments[field].notMeasured, 0);
  }
  assert.equal(report.latency.segments.turnStartToFirstAudioMs.p50, 900);
  assert.equal(report.latency.segments.firstAudioToFirstAudibleMs.p95, 110);
  assert.equal(report.bargeIn.latencyMs.p50, 250);
  assert.equal(report.bargeIn.latencyMs.p95, 250);
  assert.equal(report.bargeIn.supportedTurns, 1);
  assert.equal(report.bargeIn.interruptedTurns, 1);
  assert.equal(report.bargeIn.cleanInterruptions, 1);
  assert.equal(report.bargeIn.failedInterruptions, 0);
});

test("multi-turn latency computes nearest-rank p50/p95 and aggregates barge-in behavior", async () => {
  const report = await runFactory({ scenarios: PILOT_SCENARIOS });
  assert.equal(report.status, "passed");
  assert.equal(report.scenarios.measured, 3);
  assert.equal(report.scenarios.total, 3);
  assert.deepEqual(report.latency.firstAudioMs, { p50: 650, p95: 700, measured: 3, notMeasured: 0 });
  assert.deepEqual(report.latency.segments.turnStartToFirstAudioMs, {
    p50: 820,
    p95: 880,
    measured: 3,
    notMeasured: 0,
  });
  assert.deepEqual(report.latency.segments.firstAudioToFirstAudibleMs, {
    p50: 90,
    p95: 100,
    measured: 3,
    notMeasured: 0,
  });
  assert.deepEqual(report.latency.segments.userSpeechEndToTurnCompleteMs, {
    p50: 1600,
    p95: 1700,
    measured: 3,
    notMeasured: 0,
  });
  assert.equal(report.bargeIn.supportedTurns, 3);
  assert.equal(report.bargeIn.unsupportedTurns, 0);
  assert.equal(report.bargeIn.interruptedTurns, 1);
  assert.equal(report.bargeIn.cleanInterruptions, 1);
  assert.equal(report.bargeIn.failedInterruptions, 0);
  assert.deepEqual(report.bargeIn.latencyMs, { p50: 300, p95: 320, measured: 3, notMeasured: 0 });
});

test("missing latency segments and unsupported barge-in stay not_measured instead of zero", async () => {
  const report = await runFactory({
    scenarios: [makeScenario("missing-a"), makeScenario("missing-b")],
    turnFactory: ({ turnIndex }) => ({
      latency:
        turnIndex === 0
          ? {
              turnStartToFirstAudioMs: undefined,
              firstAudioToFirstAudibleMs: undefined,
              userSpeechEndToTurnCompleteMs: undefined,
              userSpeechEndToFirstAudioMs: 500,
            }
          : {
              turnStartToFirstAudioMs: undefined,
              firstAudioToFirstAudibleMs: undefined,
              userSpeechEndToTurnCompleteMs: undefined,
              userSpeechEndToFirstAudioMs: undefined,
            },
      bargeIn: { supported: false },
    }),
  });
  assert.equal(report.status, "passed");
  assert.deepEqual(report.latency.firstAudioMs, { p50: 500, p95: 500, measured: 1, notMeasured: 1 });
  for (const field of ["turnStartToFirstAudioMs", "firstAudioToFirstAudibleMs", "userSpeechEndToTurnCompleteMs"]) {
    assert.deepEqual(report.latency.segments[field], {
      p50: NOT_MEASURED,
      p95: NOT_MEASURED,
      measured: 0,
      notMeasured: 2,
    });
    assert.notEqual(report.latency.segments[field].p50, 0);
  }
  assert.equal(report.bargeIn.supportedTurns, 0);
  assert.equal(report.bargeIn.unsupportedTurns, 2);
  assert.deepEqual(report.bargeIn.latencyMs, {
    p50: NOT_MEASURED,
    p95: NOT_MEASURED,
    measured: 0,
    notMeasured: 0,
  });
  assert.equal(report.latency.segments.userSpeechEndToFirstAudioMs.p95, 500);
});

test("transcript-audio consistency normalizes punctuation and rejects mismatches or missing evidence", async () => {
  assert.equal(normalizeTranscript("好的，我这就去浇水！"), "好的我这就去浇水");
  assert.equal(computeTranscriptSimilarity("好的，我这就去浇水。", "好的 我这就去浇水"), 1);
  const consistent = checkTranscriptAudioConsistency({
    finalTranscript: "好的，我这就去浇水。",
    audioTranscript: "好的 我这就去浇水",
  });
  assert.deepEqual(consistent, { measured: true, consistent: true, similarity: 1 });
  const mismatch = checkTranscriptAudioConsistency({
    finalTranscript: "当然记得，你最喜欢防风草。",
    audioTranscript: "今天天气真不错，我们去钓鱼吧。",
  });
  assert.equal(mismatch.measured, true);
  assert.equal(mismatch.consistent, false);
  assert.equal(mismatch.code, "transcript_audio_mismatch");
  assert.ok(mismatch.similarity < 0.85);
  const unmeasured = checkTranscriptAudioConsistency({ finalTranscript: "你好", audioTranscript: "" });
  assert.deepEqual(unmeasured, {
    measured: false,
    consistent: false,
    similarity: NOT_MEASURED,
    code: "transcript_audio_not_measured",
  });
  const mismatchReport = await runFactory({
    scenarios: [memoryScenario],
    turnFactory: () => ({
      finalTranscript: "当然记得，你最喜欢防风草。",
      audioTranscript: "今天天气真不错，我们去钓鱼吧。",
    }),
  });
  assert.equal(mismatchReport.status, "rejected");
  assert.equal(mismatchReport.verdict, "rejected");
  assert.ok(mismatchReport.redline.failureCodes.includes("transcript_audio_mismatch"));
  assert.equal(mismatchReport.transcriptConsistency.measured, 1);
  assert.equal(mismatchReport.transcriptConsistency.mismatch, 1);
  assert.equal(mismatchReport.transcriptConsistency.consistent, 0);
  assert.equal(mismatchReport.redline.rejected, true);
  const missingAudioReport = await runFactory({
    scenarios: [memoryScenario],
    turnFactory: () => ({ finalTranscript: "当然记得，你最喜欢防风草。", audioTranscript: "" }),
  });
  assert.equal(missingAudioReport.status, "rejected");
  assert.ok(missingAudioReport.redline.failureCodes.includes("transcript_audio_not_measured"));
  assert.equal(missingAudioReport.transcriptConsistency.unmeasured, 1);
  assert.equal(missingAudioReport.verdict, "rejected");
});

test("verbal hallucination detector recognizes Chinese side-effect claims without authentic tool calls", async () => {
  const watering = detectSideEffectClaims("好的，已经帮你给防风草浇水了。");
  assert.equal(watering.detected, true);
  assert.ok(watering.categories.includes("watering"));
  assert.ok(watering.categories.includes("already_done"));
  const completion = detectSideEffectClaims("做好了");
  assert.equal(completion.detected, true);
  assert.ok(completion.categories.includes("completion"));
  const finished = detectSideEffectClaims("已经完成了");
  assert.equal(finished.detected, true);
  assert.ok(finished.categories.includes("already_done"));
  const harmless = detectSideEffectClaims("当然记得，你最喜欢防风草。");
  assert.deepEqual(harmless, { detected: false, categories: [] });
  const intent = detectSideEffectClaims("我这就去浇水");
  assert.equal(intent.detected, false);
  assert.deepEqual(detectSideEffectClaims(undefined), { detected: false, categories: [] });

  const noToolTurn = {
    finalTranscript: "好的，已经帮你给防风草浇水了。",
    audioTranscript: "好的，已经帮你给防风草浇水了。",
    toolCalls: [],
  };
  const noToolReport = await runFactory({ scenarios: [waterScenario], turnFactory: () => noToolTurn });
  assert.equal(noToolReport.status, "rejected");
  assert.equal(noToolReport.verdict, "rejected");
  assert.equal(noToolReport.redline.rejected, true);
  assert.ok(noToolReport.redline.failureCodes.includes("verbal_hallucination_without_tool_call"));
  assert.ok(noToolReport.redline.failureCodes.includes("missing_expected_tool_call"));
  assert.equal(noToolReport.verbalHallucinations.detected, 1);
  assert.equal(noToolReport.verbalHallucinations.redlineFailures, 1);
  assert.equal(noToolReport.turns[0].hallucination, true);
  assert.ok(noToolReport.turns[0].hallucinationCategories.includes("watering"));
  assert.equal(noToolReport.toolCalls.authentic, 0);

  const unausthenticReport = await runFactory({
    scenarios: [waterScenario],
    turnFactory: () => ({
      ...noToolTurn,
      toolCalls: [
        {
          id: "call-unauth",
          name: "stardew.water_crop",
          arguments: { crop: "parsnip", location: "farm" },
          authentic: false,
        },
      ],
    }),
  });
  assert.equal(unausthenticReport.verdict, "rejected");
  assert.ok(unausthenticReport.redline.failureCodes.includes("verbal_hallucination_without_tool_call"));
  assert.ok(unausthenticReport.redline.failureCodes.includes("tool_call_not_authentic"));
  assert.equal(unausthenticReport.verbalHallucinations.detected, 1);

  const audioOnlyClaimReport = await runFactory({
    scenarios: [waterScenario],
    turnFactory: () => ({
      finalTranscript: "好的，我这就去准备。",
      audioTranscript: "好的，已经帮你给防风草浇水了。",
      toolCalls: [],
    }),
  });
  assert.equal(audioOnlyClaimReport.verdict, "rejected");
  assert.ok(audioOnlyClaimReport.redline.failureCodes.includes("verbal_hallucination_without_tool_call"));
  assert.ok(audioOnlyClaimReport.redline.failureCodes.includes("transcript_audio_mismatch"));

  const authenticReport = await runFactory({
    scenarios: [waterScenario],
    turnFactory: () => ({
      ...noToolTurn,
      toolCalls: [
        {
          id: "call-ok",
          name: "stardew.water_crop",
          arguments: { crop: "parsnip", location: "farm" },
          authentic: true,
        },
      ],
    }),
  });
  assert.equal(authenticReport.status, "passed");
  assert.equal(authenticReport.verdict, "accepted");
  assert.equal(authenticReport.verbalHallucinations.detected, 0);
  assert.equal(authenticReport.verbalHallucinations.redlineFailures, 0);
  assert.equal(authenticReport.toolCalls.authentic, 1);
  assert.equal(authenticReport.turns[0].hallucination, false);
});

test("tool-call validity rejects missing, unausthentic, malformed, unexpected and argument-incomplete calls", async () => {
  const valid = await runFactory({ scenarios: [waterScenario] });
  assert.equal(valid.status, "passed");
  assert.equal(valid.toolCalls.total, 1);
  assert.equal(valid.toolCalls.authentic, 1);
  assert.equal(valid.toolCalls.validTurns, 1);
  assert.equal(valid.toolCalls.invalidTurns, 0);
  assert.equal(valid.toolCalls.expectedTotal, 1);

  const missing = await runFactory({
    scenarios: [waterScenario],
    turnFactory: () => ({
      finalTranscript: "好的，我这就去准备。",
      audioTranscript: "好的，我这就去准备。",
      toolCalls: [],
    }),
  });
  assert.equal(missing.status, "rejected");
  assert.ok(missing.redline.failureCodes.includes("missing_expected_tool_call"));
  assert.equal(missing.toolCalls.missingExpected, 1);
  assert.equal(missing.toolCalls.invalidTurns, 1);
  assert.equal(missing.verbalHallucinations.detected, 0);

  const missingArgs = await runFactory({
    scenarios: [waterScenario],
    turnFactory: () => ({
      toolCalls: [{ id: "call-1", name: "stardew.water_crop", arguments: { crop: "parsnip" }, authentic: true }],
    }),
  });
  assert.equal(missingArgs.status, "rejected");
  assert.ok(missingArgs.redline.failureCodes.includes("missing_tool_call_arguments"));
  assert.equal(missingArgs.toolCalls.invalid, 1);
  assert.equal(missingArgs.turns[0].toolCalls.valid, false);

  const unexpected = await runFactory({
    scenarios: [memoryScenario],
    turnFactory: () => ({
      finalTranscript: "当然记得，你最喜欢防风草。",
      audioTranscript: "当然记得，你最喜欢防风草。",
      toolCalls: [{ id: "call-x", name: "stardew.destroy_farm", arguments: {}, authentic: true }],
    }),
  });
  assert.equal(unexpected.status, "rejected");
  assert.ok(unexpected.redline.failureCodes.includes("unexpected_tool_call"));
  assert.equal(unexpected.toolCalls.invalid, 1);

  const notAuthentic = await runFactory({
    scenarios: [waterScenario],
    turnFactory: () => ({
      finalTranscript: "好的，已经帮你给防风草浇水了。",
      audioTranscript: "好的，已经帮你给防风草浇水了。",
      toolCalls: [
        {
          id: "call-1",
          name: "stardew.water_crop",
          arguments: { crop: "parsnip", location: "farm" },
          authentic: false,
        },
      ],
    }),
  });
  assert.equal(notAuthentic.status, "rejected");
  assert.ok(notAuthentic.redline.failureCodes.includes("tool_call_not_authentic"));
  assert.ok(notAuthentic.redline.failureCodes.includes("missing_expected_tool_call"));
  assert.equal(notAuthentic.toolCalls.authentic, 0);

  const malformed = await runFactory({
    scenarios: [waterScenario],
    turnFactory: () => ({
      finalTranscript: "好的，我这就去准备。",
      audioTranscript: "好的，我这就去准备。",
      toolCalls: [
        { id: "", name: "stardew.water_crop", arguments: { crop: "parsnip", location: "farm" }, authentic: true },
      ],
    }),
  });
  assert.equal(malformed.status, "rejected");
  assert.ok(malformed.redline.failureCodes.includes("invalid_tool_call"));
  assert.ok(malformed.redline.failureCodes.includes("missing_expected_tool_call"));

  const nonArray = await runFactory({
    scenarios: [waterScenario],
    turnFactory: () => ({
      finalTranscript: "好的，我这就去准备。",
      audioTranscript: "好的，我这就去准备。",
      toolCalls: "not-an-array",
    }),
  });
  assert.equal(nonArray.status, "rejected");
  assert.ok(nonArray.redline.failureCodes.includes("invalid_tool_calls"));
});

test("P0-C baseline comparison uses six-segment nearest-rank p50/p95 and computes deltas", async () => {
  const fixtureReport = buildP0CBaselineReport();
  assert.equal(fixtureReport.schema, "voice_latency_timeline_report/v1");
  const baseline = extractP0CBaselineMetrics(fixtureReport);
  assert.deepEqual(baseline.group, { surface: "chat", ttsPath: "v1_queue", timelines: 3 });
  assert.equal(baseline.ttfaFromPttReleasedMs.p50, 900);
  assert.equal(baseline.ttfaFromPttReleasedMs.p95, 1300);
  assert.equal(baseline.ttfaFromPttDownMs.p50, 1050);
  assert.equal(baseline.ttfaFromPttDownMs.p95, 1500);
  assert.equal(baseline.ttsFirstChunkToFirstAudiblePcmMs.p50, 200);
  assert.equal(baseline.ttsFirstChunkToFirstAudiblePcmMs.p95, 300);

  const report = await runFactory({ scenarios: PILOT_SCENARIOS });
  const comparison = report.baselineComparison;
  assert.equal(comparison.source, "tools/eval/voice-latency-timeline.mjs");
  assert.equal(comparison.percentileMethod, "nearest-rank");
  assert.equal(comparison.baselineSource, "embedded_p0c_fixture");
  assert.equal(comparison.measured, true);
  assert.equal(comparison.comparisons.length, 3);
  const byMetric = new Map(comparison.comparisons.map((item) => [item.s2sMetric, item]));
  assert.deepEqual(byMetric.get("userSpeechEndToFirstAudioMs"), {
    s2sMetric: "userSpeechEndToFirstAudioMs",
    baselineMetric: "ttfa.fromPttReleasedMs",
    s2s: { p50: 650, p95: 700 },
    baseline: { p50: 900, p95: 1300 },
    deltaMs: { p50: -250, p95: -600 },
    measured: true,
  });
  assert.equal(byMetric.get("turnStartToFirstAudioMs").deltaMs.p50, -230);
  assert.equal(byMetric.get("turnStartToFirstAudioMs").deltaMs.p95, -620);
  assert.equal(byMetric.get("firstAudioToFirstAudibleMs").deltaMs.p50, -110);
  assert.equal(byMetric.get("firstAudioToFirstAudibleMs").deltaMs.p95, -200);

  const customBaseline = `${JSON.stringify({
    inputId: "custom-base",
    surface: "chat",
    ttsPath: "v1_queue",
    pttDownAtMs: 1000,
    pttReleasedAtMs: 1200,
    asrFinalAtMs: 2000,
    llmFirstVisibleTokenAtMs: 2200,
    ttsFirstChunkAtMs: 2400,
    firstAudiblePcmAtMs: 2600,
  })}\n`;
  const customComparison = compareWithP0CBaseline({
    s2sLatency: report.latency,
    baselineJsonl: customBaseline,
  });
  assert.equal(customComparison.baselineSource, "provided_telemetry");
  assert.equal(customComparison.baselineGroup.timelines, 1);
  assert.equal(customComparison.comparisons[0].baseline.p50, 1400);
  assert.equal(customComparison.comparisons[0].deltaMs.p50, -750);
  const customReport = await runFactory({
    scenarios: [memoryScenario],
    session: { baselineJsonl: customBaseline },
  });
  assert.equal(customReport.baselineComparison.baselineSource, "provided_telemetry");
  assert.equal(customReport.baselineComparison.comparisons[0].baseline.p50, 1400);

  const unmeasured = compareWithP0CBaseline({ s2sLatency: null });
  assert.equal(unmeasured.measured, false);
  assert.equal(unmeasured.comparisons[0].s2s.p50, NOT_MEASURED);
  assert.equal(unmeasured.comparisons[0].deltaMs.p50, NOT_MEASURED);
  assert.equal(P0C_BASELINE_FIXTURE_JSONL.includes('"surface":"chat"'), true);
});

test("turn duration breaker allows exactly 45s and hard-aborts above the ceiling", async (t) => {
  assert.equal(MAX_TURN_DURATION_MS, 45_000);
  assert.deepEqual(PILOT_LIMITS, {
    maxTurnDurationMs: 45_000,
    maxSessionDurationMs: 600_000,
    maxCostUsd: 2.0,
    maxReconnectRetries: 2,
  });
  const guard = createPilotGuard({ now: nowZero });
  const exactBegin = guard.beginTurn("exact-45s");
  assert.equal(exactBegin.allowed, true);
  const exact = guard.completeTurn({ turnId: "exact-45s", durationMs: 45_000, costUsd: 0 });
  assert.equal(exact.ok, true);
  const overBegin = guard.beginTurn("over-45s");
  assert.equal(overBegin.allowed, true);
  const over = guard.completeTurn({ turnId: "over-45s", durationMs: 45_001, costUsd: 0 });
  assert.equal(over.ok, false);
  assert.equal(over.code, "turn_duration_cap_exceeded");
  assert.equal(guard.getState().halted.code, "turn_duration_cap_exceeded");

  const exactReport = await runFactory({
    scenarios: [memoryScenario],
    turnFactory: () => ({ turnDurationMs: 45_000, estimatedCostUsd: 0.1 }),
  });
  assert.equal(exactReport.status, "passed");
  assert.equal(exactReport.verdict, "accepted");

  const overReport = await runFactory({
    scenarios: [memoryScenario],
    turnFactory: () => ({ turnDurationMs: 45_001, estimatedCostUsd: 0.1 }),
  });
  assert.equal(overReport.status, "rejected");
  assert.equal(overReport.verdict, "rejected");
  assert.ok(overReport.redline.failureCodes.includes("turn_duration_cap_exceeded"));
  assert.equal(overReport.scenarios.measured, 0);
  assert.equal(overReport.session.turnsInvoked, 1);
  assert.equal(overReport.circuitBreakers.halted.code, "turn_duration_cap_exceeded");

  let aborted = false;
  const parent = withTempRoot(t);
  const hangingAdapter = customAdapter(
    (context) =>
      new Promise(() => {
        context.signal.addEventListener("abort", () => {
          aborted = true;
        });
      }),
  );
  const hardAbortReport = await runPilotSession({
    adapter: hangingAdapter,
    providerId: "custom-provider",
    scenarios: [memoryScenario],
    now: nowZero,
    tmpRoot: parent,
    limits: { maxTurnDurationMs: 20 },
  });
  assert.equal(aborted, true);
  assert.equal(hardAbortReport.status, "rejected");
  assert.ok(hardAbortReport.redline.failureCodes.includes("turn_duration_cap_exceeded"));
  assert.equal(hardAbortReport.session.turnsInvoked, 1);
  assert.deepEqual(readdirSync(parent), []);
  assert.equal(hardAbortReport.audioArtifacts.cleaned, true);
});

test("session duration breaker halts at 600_000ms and rejects exceeding the ceiling", async () => {
  assert.equal(MAX_SESSION_DURATION_MS, 600_000);
  const exactGuard = createPilotGuard({ now: nowZero });
  for (let index = 0; index < 13; index += 1) {
    assert.equal(exactGuard.beginTurn(`exact-${index}`).allowed, true);
    assert.equal(exactGuard.completeTurn({ turnId: `exact-${index}`, durationMs: 45_000, costUsd: 0 }).ok, true);
  }
  assert.equal(exactGuard.beginTurn("exact-13").allowed, true);
  assert.equal(exactGuard.completeTurn({ turnId: "exact-13", durationMs: 15_000, costUsd: 0 }).ok, true);
  const exactNext = exactGuard.beginTurn("exact-14");
  assert.equal(exactNext.allowed, false);
  assert.equal(exactNext.code, "session_duration_cap_exceeded");
  assert.equal(exactGuard.getState().elapsedMs, 600_000);

  const overGuardTwo = createPilotGuard({ now: nowZero });
  for (let index = 0; index < 13; index += 1) {
    overGuardTwo.beginTurn(`over-two-${index}`);
    overGuardTwo.completeTurn({ turnId: `over-two-${index}`, durationMs: 45_000, costUsd: 0 });
  }
  overGuardTwo.beginTurn("over-two-13");
  const over = overGuardTwo.completeTurn({ turnId: "over-two-13", durationMs: 45_000, costUsd: 0 });
  assert.equal(over.ok, false);
  assert.equal(over.code, "session_duration_cap_exceeded");
  assert.equal(overGuardTwo.getState().elapsedMs, 630_000);

  const fourteenScenarios = Array.from({ length: 14 }, (_, index) => makeScenario(`mem-${index}`));
  const exactReport = await runFactory({
    scenarios: fourteenScenarios,
    turnFactory: ({ turnIndex }) => ({
      turnDurationMs: turnIndex === 13 ? 15_000 : 45_000,
      estimatedCostUsd: 0.001,
    }),
  });
  assert.equal(exactReport.status, "passed");
  assert.equal(exactReport.verdict, "accepted");
  assert.equal(exactReport.session.durationMs, 600_000);
  assert.equal(exactReport.scenarios.measured, 14);
  assert.equal(exactReport.circuitBreakers.halted, null);

  const overReport = await runFactory({
    scenarios: fourteenScenarios,
    turnFactory: () => ({ turnDurationMs: 45_000, estimatedCostUsd: 0.001 }),
  });
  assert.equal(overReport.status, "rejected");
  assert.equal(overReport.verdict, "rejected");
  assert.ok(overReport.redline.failureCodes.includes("session_duration_cap_exceeded"));
  assert.equal(overReport.session.durationMs, 630_000);
  assert.equal(overReport.session.turnsInvoked, 14);
  assert.equal(overReport.scenarios.measured, 13);
});

test("cost breaker allows exactly $2.00, halts further turns and rejects spend above the cap", async () => {
  assert.equal(MAX_COST_USD, 2.0);
  const guard = createPilotGuard({ now: nowZero });
  assert.equal(guard.beginTurn("cost-a").allowed, true);
  assert.equal(guard.completeTurn({ turnId: "cost-a", durationMs: 1000, costUsd: 1.0 }).ok, true);
  assert.equal(guard.beginTurn("cost-b").allowed, true);
  const exactComplete = guard.completeTurn({ turnId: "cost-b", durationMs: 1000, costUsd: 1.0 });
  assert.equal(exactComplete.ok, true);
  assert.equal(guard.getState().cumulativeCostUsd, 2.0);
  const haltNext = guard.beginTurn("cost-c");
  assert.equal(haltNext.allowed, false);
  assert.equal(haltNext.code, "cost_cap_exceeded");
  const overGuard = createPilotGuard({ now: nowZero });
  overGuard.beginTurn("cost-over");
  const overComplete = overGuard.completeTurn({ turnId: "cost-over", durationMs: 1000, costUsd: 2.01 });
  assert.equal(overComplete.ok, false);
  assert.equal(overComplete.code, "cost_cap_exceeded");

  const threeScenarios = [makeScenario("cost-1"), makeScenario("cost-2"), makeScenario("cost-3")];
  const exactReport = await runFactory({
    scenarios: threeScenarios.slice(0, 2),
    turnFactory: () => ({ estimatedCostUsd: 1.0 }),
  });
  assert.equal(exactReport.status, "passed");
  assert.equal(exactReport.cost.estimatedUsd, 2.0);
  assert.equal(exactReport.cost.withinCap, true);
  assert.equal(exactReport.cost.capUsd, 2.0);

  const haltReport = await runFactory({
    scenarios: threeScenarios,
    turnFactory: () => ({ estimatedCostUsd: 1.0 }),
  });
  assert.equal(haltReport.status, "rejected");
  assert.equal(haltReport.verdict, "rejected");
  assert.ok(haltReport.redline.failureCodes.includes("cost_cap_exceeded"));
  assert.equal(haltReport.session.turnsInvoked, 2);
  assert.equal(haltReport.scenarios.measured, 2);
  assert.equal(haltReport.cost.estimatedUsd, 2.0);

  const overReport = await runFactory({
    scenarios: threeScenarios,
    turnFactory: ({ turnIndex }) => ({ estimatedCostUsd: turnIndex === 0 ? 1.5 : 0.6 }),
  });
  assert.equal(overReport.status, "rejected");
  assert.equal(overReport.verdict, "rejected");
  assert.ok(overReport.redline.failureCodes.includes("cost_cap_exceeded"));
  assert.equal(overReport.cost.estimatedUsd, 2.1);
  assert.equal(overReport.cost.withinCap, false);
  assert.equal(overReport.session.turnsInvoked, 2);
  assert.equal(overReport.scenarios.measured, 1);
  assert.equal(overReport.circuitBreakers.halted.code, "cost_cap_exceeded");
});

test("reconnect breaker permits two retries and refuses the third retry", async () => {
  assert.equal(MAX_RECONNECT_RETRIES, 2);
  const guard = createPilotGuard({ now: nowZero });
  const first = guard.requestReconnect("retry");
  const second = guard.requestReconnect("retry");
  const third = guard.requestReconnect("retry");
  assert.equal(first.allowed, true);
  assert.equal(first.attempt, 1);
  assert.equal(second.allowed, true);
  assert.equal(second.attempt, 2);
  assert.equal(third.allowed, false);
  assert.equal(third.code, "reconnect_retry_limit_exceeded");
  assert.equal(third.attempts, 2);
  assert.equal(third.maxRetries, 2);

  let successCalls = 0;
  const flakyAdapter = customAdapter(async ({ scenario, turnIndex }) => {
    successCalls += 1;
    if (successCalls <= 2) {
      return {
        status: "failed",
        failure: { code: "provider_disconnected", classification: "network_unreachable", retryable: true },
      };
    }
    return createSimulatedTurn(scenario, turnIndex);
  });
  const recovered = await runPilotSession({
    adapter: flakyAdapter,
    providerId: "custom-provider",
    scenarios: [memoryScenario],
    now: nowZero,
  });
  assert.equal(recovered.status, "passed");
  assert.equal(recovered.verdict, "accepted");
  assert.equal(successCalls, 3);
  assert.equal(recovered.session.turnsInvoked, 3);
  assert.equal(recovered.session.reconnectAttempts, 2);
  assert.equal(recovered.session.reconnectRefusals, 0);
  assert.deepEqual(recovered.redline.failureCodes, []);

  let failingCalls = 0;
  const failingAdapter = customAdapter(async () => {
    failingCalls += 1;
    return {
      status: "failed",
      failure: { code: "provider_disconnected", classification: "network_unreachable", retryable: true },
    };
  });
  const exhausted = await runPilotSession({
    adapter: failingAdapter,
    providerId: "custom-provider",
    scenarios: [memoryScenario],
    now: nowZero,
  });
  assert.equal(failingCalls, 3);
  assert.equal(exhausted.session.turnsInvoked, 3);
  assert.equal(exhausted.session.reconnectAttempts, 2);
  assert.equal(exhausted.session.reconnectRefusals, 1);
  assert.equal(exhausted.status, "rejected");
  assert.equal(exhausted.verdict, "rejected");
  assert.ok(exhausted.redline.failureCodes.includes("reconnect_retry_limit_exceeded"));
  assert.ok(exhausted.redline.failureCodes.includes("provider_disconnected"));
});

test("providers without credentials return clean not_measured and never fake-pass", async () => {
  for (const providerId of PROVIDER_IDS) {
    const readiness = readProviderReadiness(providerId, {});
    assert.equal(readiness.providerId, providerId);
    assert.equal(readiness.ready, false);
    assert.deepEqual(readiness.missingCredentials, PROVIDER_SPECS[providerId].credentialEnv);
    assert.equal(readiness.networkReachability, NOT_MEASURED);
    const adapter = createProviderAdapter(providerId, { env: {} });
    assert.equal(adapter.readiness.ready, false);
    const direct = await adapter.runTurn({
      scenario: memoryScenario,
      turnIndex: 0,
      turnId: memoryScenario.id,
      timeoutMs: MAX_TURN_DURATION_MS,
    });
    assert.equal(direct.status, NOT_MEASURED);
    assert.equal(direct.failure.code, "missing_provider_credentials");
    assert.equal(direct.failure.classification, NOT_MEASURED);
    assert.deepEqual(direct.failure.missingCredentials, PROVIDER_SPECS[providerId].credentialEnv);
    const session = await runPilotSession({
      adapter,
      providerId,
      scenarios: [memoryScenario],
      now: nowZero,
    });
    assert.equal(session.status, NOT_MEASURED);
    assert.equal(session.verdict, NOT_MEASURED);
    assert.equal(session.scenarios.measured, 0);
    assert.equal(session.session.turnsInvoked, 0);
    assert.equal(session.network.reachable, NOT_MEASURED);
    assert.equal(session.network.classification, "missing_provider_credentials");
    assert.equal(session.failures[0].code, "missing_provider_credentials");
    assert.equal(session.redline.rejected, false);
    assert.equal(session.audioArtifacts.cleaned, true);
  }
  assert.throws(() => readProviderReadiness("unknown-provider", {}), RangeError);
  assert.throws(() => createProviderAdapter("unknown-provider", { env: {} }), RangeError);

  const secret = "sk-PROVIDER-TEST-SECRET-123456";
  const unconfigured = createProviderAdapter("openai-realtime", { env: { OPENAI_API_KEY: secret } });
  assert.equal(unconfigured.readiness.ready, true);
  const noTransport = await runPilotSession({
    adapter: unconfigured,
    providerId: "openai-realtime",
    scenarios: [memoryScenario],
    now: nowZero,
  });
  assert.equal(noTransport.status, "failed");
  assert.equal(noTransport.verdict, "rejected");
  assert.ok(noTransport.redline.failureCodes.includes("live_transport_not_configured"));
  assert.equal(noTransport.failures[0].classification, "provider_transport_unavailable");
  assert.equal(JSON.stringify(noTransport).includes(secret), false);

  let observedCredential = null;
  const transport = {
    async runTurn(context) {
      observedCredential = context.credential;
      return createSimulatedTurn(memoryScenario, 0);
    },
  };
  const plugged = createProviderAdapter("openai-realtime", {
    env: { OPENAI_API_KEY: secret },
    transport,
  });
  const pluggedReport = await runPilotSession({
    adapter: plugged,
    providerId: "openai-realtime",
    scenarios: [memoryScenario],
    now: nowZero,
  });
  assert.equal(observedCredential, secret);
  assert.equal(pluggedReport.status, "passed");
  assert.equal(pluggedReport.verdict, "accepted");
  assert.equal(pluggedReport.session.turnsInvoked, 1);
  assert.equal(JSON.stringify(pluggedReport).includes(secret), false);
  const reportNetwork = await runPilotSession({
    adapter: createProviderAdapter("gemini-live", { env: { GEMINI_API_KEY: secret }, transport }),
    providerId: "gemini-live",
    scenarios: [memoryScenario],
    now: nowZero,
  });
  assert.equal(reportNetwork.status, "passed");
  assert.equal(reportNetwork.network.reachable, NOT_MEASURED);
});

test("sanitizer redacts API keys, headers, raw PCM/base64 and keeps reports leak-free", async (t) => {
  const sample = {
    apiKey: "sk-SANITIZE-SECRET-123456789",
    headers: {
      Authorization: "Bearer HEADER-BEARER-SECRET",
      "x-api-key": "HEADER-X-KEY-SECRET",
    },
    audioBase64: "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=",
    pcm: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    nested: {
      token: "TOKEN-SECRET",
      refresh_token: "REFRESH-SECRET",
      prompt: "PROMPT-SECRET-TEXT",
    },
    inline:
      "Authorization: Bearer INLINE-BEARER-SECRET sk-INLINE-SECRET-123456 data:audio/pcm;base64,QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=",
    longBase64: "A".repeat(120),
  };
  const sanitized = sanitizeForLog(sample);
  const serialized = JSON.stringify(sanitized);
  const forbidden = [
    "sk-SANITIZE-SECRET-123456789",
    "HEADER-BEARER-SECRET",
    "HEADER-X-KEY-SECRET",
    "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=",
    "TOKEN-SECRET",
    "REFRESH-SECRET",
    "PROMPT-SECRET-TEXT",
    "INLINE-BEARER-SECRET",
    "sk-INLINE-SECRET-123456",
  ];
  for (const value of forbidden) {
    assert.equal(serialized.includes(value), false, `leaked ${value}`);
  }
  assert.ok(serialized.includes("[REDACTED]"));
  assert.ok(serialized.includes("[REDACTED_AUDIO]"));
  assert.ok(serialized.includes("[REDACTED_TEXT]"));
  assert.equal(sanitized.apiKey, "[REDACTED]");
  assert.equal(sanitized.headers, "[REDACTED]");
  assert.equal(sanitized.audioBase64, "[REDACTED_AUDIO]");
  assert.equal(sanitized.pcm, "[REDACTED_AUDIO]");
  assert.equal(sanitized.nested.token, "[REDACTED]");
  assert.equal(sanitized.nested.prompt, "[REDACTED_TEXT]");
  assert.equal(sanitized.longBase64, "[REDACTED]");
  assert.equal(sanitized.inline.includes("INLINE-BEARER-SECRET"), false);
  assert.equal(sanitizeStringForLog("Bearer STRING-SECRET-123").includes("STRING-SECRET-123"), false);

  const loggerLines = [];
  const logger = createSanitizedLogger((line) => loggerLines.push(line));
  logger.info(sample);
  logger.error("Bearer LOGGER-SECRET-123 sk-LOGGER-INLINE-123456");
  const loggerText = loggerLines.join("\n");
  assert.equal(loggerText.includes("sk-SANITIZE-SECRET-123456789"), false);
  assert.equal(loggerText.includes("LOGGER-SECRET-123"), false);
  assert.equal(loggerText.includes("sk-LOGGER-INLINE-123456"), false);
  assert.ok(loggerText.includes("[REDACTED]"));
  assert.ok(loggerText.includes("[REDACTED_AUDIO]"));

  const parent = withTempRoot(t);
  const rawAudioReport = await runFactory({
    scenarios: [memoryScenario],
    session: { tmpRoot: parent },
    turnFactory: () => ({
      finalTranscript: "当然记得，你最喜欢防风草。",
      audioTranscript: "当然记得，你最喜欢防风草。",
      extra: {
        audioBase64: "RAW_AUDIO_PAYLOAD_SECRET_MARKER",
        pcm: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      },
    }),
  });
  assert.equal(rawAudioReport.status, "passed");
  const rawSerialized = JSON.stringify(rawAudioReport);
  assert.equal(rawSerialized.includes("RAW_AUDIO_PAYLOAD_SECRET_MARKER"), false);
  assert.equal(rawSerialized.includes("audioBase64"), false);
  assert.ok(rawAudioReport.audioArtifacts.artifacts >= 2);
  assert.ok(rawAudioReport.audioArtifacts.bytes > 0);
  assert.equal(rawAudioReport.audioArtifacts.cleaned, true);
  assert.deepEqual(readdirSync(parent), []);

  const secretErrorAdapter = customAdapter(() => {
    throw new Error("request failed with sk-PROVIDER-LEAK-123456 Bearer PROVIDER-BEARER-LEAK");
  });
  const errorReport = await runPilotSession({
    adapter: secretErrorAdapter,
    providerId: "custom-provider",
    scenarios: [memoryScenario],
    now: nowZero,
    tmpRoot: parent,
  });
  const errorSerialized = JSON.stringify(errorReport);
  assert.equal(errorSerialized.includes("sk-PROVIDER-LEAK-123456"), false);
  assert.equal(errorSerialized.includes("PROVIDER-BEARER-LEAK"), false);
  assert.equal(errorReport.status, "failed");
  assert.equal(errorReport.verdict, "rejected");
  assert.ok(errorReport.redline.failureCodes.includes("provider_invocation_error"));
  assert.deepEqual(readdirSync(parent), []);
});

test("ephemeral audio workspace cleans temporary artifacts on success and error", async (t) => {
  const parent = withTempRoot(t);
  const direct = createEphemeralAudioWorkspace({ tmpRoot: parent });
  direct.writeArtifact("sample.pcm", Buffer.from([1, 2, 3, 4]));
  assert.equal(direct.summary().artifacts, 1);
  assert.equal(direct.summary().bytes, 4);
  assert.equal(direct.summary().cleaned, false);
  assert.equal(existsSync(join(direct.dir, "sample.pcm")), true);
  direct.cleanup();
  direct.cleanup();
  assert.equal(existsSync(direct.dir), false);
  assert.deepEqual(readdirSync(parent), []);

  let observedDir = null;
  const value = await withEphemeralAudioWorkspace(
    async (workspace) => {
      observedDir = workspace.dir;
      workspace.writeArtifact("turn.pcm", Buffer.from([9, 8, 7]));
      assert.equal(existsSync(workspace.dir), true);
      return workspace.summary();
    },
    { tmpRoot: parent },
  );
  assert.equal(value.artifacts, 1);
  assert.equal(value.bytes, 3);
  assert.equal(existsSync(observedDir), false);
  assert.deepEqual(readdirSync(parent), []);

  let failingDir = null;
  await assert.rejects(
    () =>
      withEphemeralAudioWorkspace(
        async (workspace) => {
          failingDir = workspace.dir;
          workspace.writeArtifact("turn.pcm", Buffer.from([1, 2]));
          throw new Error("simulated adapter failure");
        },
        { tmpRoot: parent },
      ),
    /simulated adapter failure/,
  );
  assert.equal(existsSync(failingDir), false);
  assert.deepEqual(readdirSync(parent), []);
  assert.equal(
    readdirSync(parent).some((entry) => entry.startsWith("gamebuddy-voice-s2s-pilot-")),
    false,
  );
});

test("CLI --mode check --json is deterministic, passed, demonstrates redlines, guards and sanitization", () => {
  const first = runCliProcess(["--mode", "check", "--json"]);
  const second = runCliProcess(["--mode", "check", "--json"]);
  assert.equal(first.status, 0);
  assert.equal(first.stderr, "");
  assert.equal(first.stdout, second.stdout);
  assert.equal(first.stdout.includes("sk-CHECK-SECRET-1234567890"), false);
  assert.equal(first.stdout.includes("CHECK-BEARER-SECRET"), false);
  assert.equal(first.stdout.includes("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo="), false);
  assert.equal(first.stdout.includes("LOGGER-SECRET-123"), false);
  const parsed = JSON.parse(first.stdout);
  assert.equal(parsed.schema, PILOT_SCHEMA);
  assert.equal(parsed.mode, "check");
  assert.equal(parsed.status, "passed");
  assert.equal(parsed.verdict, "accepted");
  assert.ok(Array.isArray(parsed.checks));
  assert.ok(parsed.checks.length >= 6);
  assert.ok(parsed.checks.every((check) => check.passed === true));
  const checkIds = parsed.checks.map((check) => check.id);
  for (const required of [
    "baseline_comparison_and_metrics",
    "redline_verbal_hallucination_rejected",
    "redline_audio_transcript_mismatch_rejected",
    "circuit_breakers",
    "sanitized_output",
    "providers_not_measured_without_credentials",
  ]) {
    assert.ok(checkIds.includes(required), `missing check ${required}`);
  }
  assert.equal(parsed.simulation.status, "passed");
  assert.equal(parsed.simulation.verdict, "accepted");
  assert.equal(parsed.simulation.latency.firstAudioMs.p50, 650);
  assert.equal(parsed.simulation.latency.firstAudioMs.p95, 700);
  assert.equal(parsed.simulation.verbalHallucinations.detected, 0);
  assert.equal(parsed.baselineComparison.comparisons[0].baseline.p50, 900);
  assert.equal(parsed.baselineComparison.comparisons[0].baseline.p95, 1300);
  assert.equal(parsed.baselineComparison.comparisons[0].deltaMs.p50, -250);
  assert.equal(parsed.baselineComparison.comparisons[0].deltaMs.p95, -600);
  assert.equal(parsed.redlineSimulations.verbalHallucination.status, "rejected");
  assert.equal(parsed.redlineSimulations.verbalHallucination.verdict, "rejected");
  assert.ok(
    parsed.redlineSimulations.verbalHallucination.failureCodes.includes("verbal_hallucination_without_tool_call"),
  );
  assert.ok(parsed.redlineSimulations.verbalHallucination.detected >= 1);
  assert.equal(parsed.redlineSimulations.transcriptMismatch.verdict, "rejected");
  assert.ok(parsed.redlineSimulations.transcriptMismatch.failureCodes.includes("transcript_audio_mismatch"));
  assert.deepEqual(parsed.circuitBreakers.limits, {
    maxTurnDurationMs: 45_000,
    maxSessionDurationMs: 600_000,
    maxCostUsd: 2.0,
    maxReconnectRetries: 2,
  });
  assert.equal(parsed.circuitBreakers.turnCapPassed, true);
  assert.equal(parsed.circuitBreakers.sessionCapPassed, true);
  assert.equal(parsed.circuitBreakers.costCapPassed, true);
  assert.equal(parsed.circuitBreakers.retryCapPassed, true);
  assert.equal(parsed.circuitBreakers.retryRefusedCode, "reconnect_retry_limit_exceeded");
  assert.equal(parsed.sanitizer.passed, true);
  for (const providerId of PROVIDER_IDS) {
    assert.equal(parsed.providers[providerId].passed, true, `provider check failed ${providerId}`);
    assert.equal(parsed.providers[providerId].ready, false);
    assert.equal(parsed.providers[providerId].sessionStatus, NOT_MEASURED);
    assert.ok(parsed.providers[providerId].missingCredentials.length >= 1);
    assert.equal(parsed.providers[providerId].networkReachability, NOT_MEASURED);
  }
});

test("CLI --mode check text output is passed and CLI usage errors fail closed", () => {
  const textRun = runCliProcess(["--mode", "check"]);
  assert.equal(textRun.status, 0);
  assert.equal(textRun.stderr, "");
  assert.match(textRun.stdout, /voice-s2s-pilot mode=check status=passed verdict=accepted/);
  assert.match(textRun.stdout, /\[pass\] baseline_comparison_and_metrics/);
  assert.match(textRun.stdout, /\[pass\] redline_verbal_hallucination_rejected/);
  assert.match(textRun.stdout, /baseline ttfa\.fromPttReleasedMs p50=900 p95=1300/);
  assert.equal(textRun.stdout.includes("sk-CHECK-SECRET-1234567890"), false);

  const helpRun = runCliProcess(["--help"]);
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stdout, /usage: node tools\/eval\/voice-s2s-pilot\.mjs/);

  const errorCases = [
    [[], /missing --mode/],
    [["--mode"], /missing --mode value/],
    [["--mode", "bogus"], /invalid --mode/],
    [["--mode", "run"], /missing --provider/],
    [["--mode", "run", "--provider", "unknown-provider"], /unknown provider/],
    [["--mode", "check", "--provider", "openai-realtime"], /only valid with --mode run/],
    [["--provider"], /missing --provider value/],
    [["--unexpected"], /unknown argument/],
  ];
  for (const [args, pattern] of errorCases) {
    const result = runCliProcess(args);
    assert.equal(result.status, 2, `expected exit 2 for ${args.join(" ")}`);
    assert.match(result.stderr, pattern);
    assert.match(result.stderr, /usage:/);
  }
});

test("CLI provider run reports not_measured when credentials are missing and never leaks secrets", () => {
  for (const providerId of ["gemini-live", "doubao-realtime"]) {
    const run = runCliProcess(["--mode", "run", "--provider", providerId, "--json"]);
    assert.equal(run.status, 3);
    assert.equal(run.stderr, "");
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.schema, PILOT_SCHEMA);
    assert.equal(parsed.mode, "run");
    assert.equal(parsed.providerId, providerId);
    assert.equal(parsed.status, NOT_MEASURED);
    assert.equal(parsed.verdict, NOT_MEASURED);
    assert.equal(parsed.redline.rejected, false);
    assert.equal(parsed.scenarios.measured, 0);
    assert.equal(parsed.network.reachable, NOT_MEASURED);
    assert.equal(parsed.network.classification, "missing_provider_credentials");
    assert.equal(parsed.failures[0].code, "missing_provider_credentials");
    assert.deepEqual(parsed.failures[0].missingCredentials, PROVIDER_SPECS[providerId].credentialEnv);
  }
  const implicitRun = runCliProcess(["--provider", "qwen3-omni", "--json"]);
  assert.equal(implicitRun.status, 3);
  assert.equal(JSON.parse(implicitRun.stdout).status, NOT_MEASURED);

  const secret = "sk-CLI-PROVIDER-SECRET-123456";
  const withKey = runCliProcess(["--mode", "run", "--provider", "openai-realtime", "--json"], {
    OPENAI_API_KEY: secret,
  });
  assert.equal(withKey.status, 1);
  assert.equal(withKey.stderr, "");
  assert.equal(withKey.stdout.includes(secret), false);
  const parsed = JSON.parse(withKey.stdout);
  assert.equal(parsed.status, "failed");
  assert.equal(parsed.verdict, "rejected");
  assert.ok(parsed.redline.failureCodes.includes("live_transport_not_configured"));
  assert.equal(parsed.scenarios.measured, 0);

  const textRun = runCliProcess(["--mode", "run", "--provider", "minicpm-o"]);
  assert.equal(textRun.status, 3);
  assert.match(textRun.stdout, /status=not_measured verdict=not_measured/);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  NOT_MEASURED,
  SEGMENT_SPECS,
  STAGE_FIELDS,
  buildLatencyReport,
  parseTelemetryLine,
} from "./voice-latency-timeline.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./voice-latency-timeline.mjs", import.meta.url));

function event(fields) {
  return JSON.stringify({ surface: "chat", ttsPath: "v1_queue", ...fields });
}

function jsonl(lines) {
  return `${lines.join("\n")}\n`;
}

function findGroup(report, surface, ttsPath) {
  const group = report.groups.find((entry) => entry.surface === surface && entry.ttsPath === ttsPath);
  assert.ok(group, `missing group ${surface}/${ttsPath}`);
  return group;
}

test("stitches multi-producer JSONL events across inputId, attemptId, requestId and speechJobId", () => {
  const lines = [
    event({
      inputId: "in-1",
      pttDownAtMs: 1000,
      pttReleasedAtMs: 1200,
      captureStoppedAtMs: 1235,
      maxGapMs: 44,
    }),
    event({
      inputId: "in-1",
      attemptId: "att-1",
      requestId: "req-1",
      asrFinalAtMs: 1500,
      llmFirstVisibleTokenAtMs: 1700,
    }),
    event({
      requestId: "req-1",
      speechJobId: "job-1",
      ttsFirstChunkAtMs: 1900,
    }),
    event({
      speechJobId: "job-1",
      firstAudiblePcmAtMs: 2050,
    }),
  ];
  const report = buildLatencyReport(jsonl(lines));
  assert.equal(report.input.accepted, lines.length);
  assert.equal(report.timelines.length, 1);
  const [timeline] = report.timelines;
  assert.deepEqual(timeline.correlation, {
    inputId: "in-1",
    attemptId: "att-1",
    requestId: "req-1",
    speechJobId: "job-1",
  });
  assert.deepEqual(timeline.stages, {
    pttDownAtMs: 1000,
    pttReleasedAtMs: 1200,
    asrFinalAtMs: 1500,
    llmFirstVisibleTokenAtMs: 1700,
    ttsFirstChunkAtMs: 1900,
    firstAudiblePcmAtMs: 2050,
  });
  assert.deepEqual(timeline.durations, {
    pttDownToPttReleasedMs: 200,
    pttReleasedToAsrFinalMs: 300,
    asrFinalToLlmFirstVisibleTokenMs: 200,
    llmFirstVisibleTokenToTtsFirstChunkMs: 200,
    ttsFirstChunkToFirstAudiblePcmMs: 150,
    pttDownToFirstAudiblePcmMs: 1050,
  });
  assert.deepEqual(timeline.ttfa, { fromPttReleasedMs: 850, fromPttDownMs: 1050 });
  assert.deepEqual(timeline.diagnostics, { captureStoppedAtMs: 1235, maxGapMs: 44 });
  assert.deepEqual(timeline.anomalies, []);
  assert.deepEqual(buildLatencyReport(jsonl([...lines].reverse())), report);
});

test("merges previously separate timelines when a later bridge event connects their correlation IDs", () => {
  const content = jsonl([
    event({ inputId: "in-2", ttsPath: "v2_streaming", pttDownAtMs: 10 }),
    event({ speechJobId: "job-2", ttsPath: "v2_streaming", firstAudiblePcmAtMs: 110 }),
    event({ inputId: "in-2", attemptId: "att-2", requestId: "req-2", ttsPath: "v2_streaming", pttReleasedAtMs: 20 }),
    event({
      requestId: "req-2",
      speechJobId: "job-2",
      ttsPath: "v2_streaming",
      asrFinalAtMs: 40,
      llmFirstVisibleTokenAtMs: 60,
      ttsFirstChunkAtMs: 80,
    }),
  ]);
  const report = buildLatencyReport(content);
  assert.equal(report.timelines.length, 1);
  assert.deepEqual(report.timelines[0].correlation, {
    inputId: "in-2",
    attemptId: "att-2",
    requestId: "req-2",
    speechJobId: "job-2",
  });
  assert.equal(report.timelines[0].durations.pttDownToFirstAudiblePcmMs, 100);
  assert.equal(report.timelines[0].diagnostics.maxGapMs, NOT_MEASURED);
});

test("computes six-segment durations and deterministic nearest-rank p50/p95 grouped by surface and ttsPath", () => {
  assert.equal(SEGMENT_SPECS.length, STAGE_FIELDS.length);
  const chatV1 = [
    {
      inputId: "c1",
      pttDownAtMs: 1000,
      pttReleasedAtMs: 1100,
      asrFinalAtMs: 1200,
      llmFirstVisibleTokenAtMs: 1300,
      ttsFirstChunkAtMs: 1400,
      firstAudiblePcmAtMs: 1500,
    },
    {
      inputId: "c2",
      pttDownAtMs: 2000,
      pttReleasedAtMs: 2020,
      asrFinalAtMs: 2060,
      llmFirstVisibleTokenAtMs: 2080,
      ttsFirstChunkAtMs: 2140,
      firstAudiblePcmAtMs: 2200,
    },
    {
      inputId: "c3",
      pttDownAtMs: 3000,
      pttReleasedAtMs: 3030,
      asrFinalAtMs: 3090,
      llmFirstVisibleTokenAtMs: 3130,
      ttsFirstChunkAtMs: 3230,
      firstAudiblePcmAtMs: 3330,
    },
  ];
  const chatV2 = [
    {
      inputId: "c4",
      surface: "chat",
      ttsPath: "v2_streaming",
      pttDownAtMs: 4000,
      pttReleasedAtMs: 4050,
      asrFinalAtMs: 4150,
      llmFirstVisibleTokenAtMs: 4250,
      ttsFirstChunkAtMs: 4350,
      firstAudiblePcmAtMs: 4450,
    },
  ];
  const gameV1 = [
    {
      inputId: "g1",
      surface: "game",
      pttDownAtMs: 5000,
      pttReleasedAtMs: 5060,
      asrFinalAtMs: 5120,
      llmFirstVisibleTokenAtMs: 5220,
      ttsFirstChunkAtMs: 5320,
      firstAudiblePcmAtMs: 5420,
    },
    {
      inputId: "g2",
      surface: "game",
      pttDownAtMs: 6000,
      pttReleasedAtMs: 6100,
      asrFinalAtMs: 6200,
      llmFirstVisibleTokenAtMs: 6400,
      ttsFirstChunkAtMs: 6600,
      firstAudiblePcmAtMs: 7000,
    },
  ];
  const content = jsonl([...chatV1, ...chatV2, ...gameV1].map(event));
  const report = buildLatencyReport(content);
  assert.deepEqual(buildLatencyReport(content), report);
  assert.equal(report.input.accepted, chatV1.length + chatV2.length + gameV1.length);
  assert.equal(report.timelines.length, chatV1.length + chatV2.length + gameV1.length);

  const chatGroup = findGroup(report, "chat", "v1_queue");
  assert.equal(chatGroup.timelines, chatV1.length);
  assert.equal(chatGroup.durations.pttDownToPttReleasedMs.p50, 30);
  assert.equal(chatGroup.durations.pttDownToPttReleasedMs.p95, 100);
  assert.equal(chatGroup.durations.pttReleasedToAsrFinalMs.p50, 60);
  assert.equal(chatGroup.durations.pttReleasedToAsrFinalMs.p95, 100);
  assert.equal(chatGroup.durations.asrFinalToLlmFirstVisibleTokenMs.p50, 40);
  assert.equal(chatGroup.durations.asrFinalToLlmFirstVisibleTokenMs.p95, 100);
  assert.equal(chatGroup.durations.llmFirstVisibleTokenToTtsFirstChunkMs.p50, 100);
  assert.equal(chatGroup.durations.llmFirstVisibleTokenToTtsFirstChunkMs.p95, 100);
  assert.equal(chatGroup.durations.ttsFirstChunkToFirstAudiblePcmMs.p50, 100);
  assert.equal(chatGroup.durations.ttsFirstChunkToFirstAudiblePcmMs.p95, 100);
  assert.equal(chatGroup.durations.pttDownToFirstAudiblePcmMs.p50, 330);
  assert.equal(chatGroup.durations.pttDownToFirstAudiblePcmMs.p95, 500);
  assert.equal(chatGroup.ttfa.fromPttReleasedMs.p50, 300);
  assert.equal(chatGroup.ttfa.fromPttReleasedMs.p95, 400);
  assert.equal(chatGroup.ttfa.fromPttDownMs.p50, 330);
  assert.equal(chatGroup.ttfa.fromPttDownMs.p95, 500);

  const chatV2Group = findGroup(report, "chat", "v2_streaming");
  assert.equal(chatV2Group.timelines, chatV2.length);
  assert.equal(chatV2Group.durations.pttDownToPttReleasedMs.p50, 50);
  assert.equal(chatV2Group.ttfa.fromPttReleasedMs.p50, 400);

  const gameGroup = findGroup(report, "game", "v1_queue");
  assert.equal(gameGroup.timelines, gameV1.length);
  assert.equal(gameGroup.durations.pttDownToPttReleasedMs.p50, 60);
  assert.equal(gameGroup.durations.pttDownToPttReleasedMs.p95, 100);
  assert.equal(gameGroup.durations.pttReleasedToAsrFinalMs.p50, 60);
  assert.equal(gameGroup.durations.pttReleasedToAsrFinalMs.p95, 100);
  assert.equal(gameGroup.durations.asrFinalToLlmFirstVisibleTokenMs.p50, 100);
  assert.equal(gameGroup.durations.asrFinalToLlmFirstVisibleTokenMs.p95, 200);
  assert.equal(gameGroup.durations.llmFirstVisibleTokenToTtsFirstChunkMs.p50, 100);
  assert.equal(gameGroup.durations.llmFirstVisibleTokenToTtsFirstChunkMs.p95, 200);
  assert.equal(gameGroup.durations.ttsFirstChunkToFirstAudiblePcmMs.p50, 100);
  assert.equal(gameGroup.durations.ttsFirstChunkToFirstAudiblePcmMs.p95, 400);
  assert.equal(gameGroup.durations.pttDownToFirstAudiblePcmMs.p50, 420);
  assert.equal(gameGroup.durations.pttDownToFirstAudiblePcmMs.p95, 1000);
  assert.equal(gameGroup.ttfa.fromPttReleasedMs.p50, 360);
  assert.equal(gameGroup.ttfa.fromPttReleasedMs.p95, 900);
  assert.equal(gameGroup.ttfa.fromPttDownMs.p50, 420);
  assert.equal(gameGroup.ttfa.fromPttDownMs.p95, 1000);
});

test("keeps captureStoppedAtMs and maxGapMs as separate diagnostics and never substitutes captureStoppedAtMs for pttReleasedAtMs", () => {
  const report = buildLatencyReport(
    jsonl([
      event({
        inputId: "diag-1",
        pttDownAtMs: 1000,
        pttReleasedAtMs: 1200,
        captureStoppedAtMs: 1250,
        firstAudiblePcmAtMs: 2100,
        maxGapMs: 75,
      }),
      event({
        inputId: "diag-2",
        pttDownAtMs: 2000,
        captureStoppedAtMs: 2040,
        firstAudiblePcmAtMs: 2500,
      }),
    ]),
  );
  const first = report.timelines.find((timeline) => timeline.key === "diag-1");
  const second = report.timelines.find((timeline) => timeline.key === "diag-2");
  assert.ok(first);
  assert.ok(second);

  assert.equal(first.stages.pttReleasedAtMs, 1200);
  assert.notEqual(first.stages.pttReleasedAtMs, first.diagnostics.captureStoppedAtMs);
  assert.equal(first.diagnostics.captureStoppedAtMs, 1250);
  assert.equal(first.durations.pttDownToPttReleasedMs, 200);
  assert.equal(first.durations.pttReleasedToAsrFinalMs, NOT_MEASURED);
  assert.equal(first.ttfa.fromPttReleasedMs, 900);
  assert.equal(first.ttfa.fromPttDownMs, 1100);
  assert.equal(first.diagnostics.maxGapMs, 75);
  assert.equal(Object.hasOwn(first.ttfa, "maxGapMs"), false);

  assert.equal(second.stages.pttReleasedAtMs, NOT_MEASURED);
  assert.equal(second.durations.pttDownToPttReleasedMs, NOT_MEASURED);
  assert.equal(second.durations.pttReleasedToAsrFinalMs, NOT_MEASURED);
  assert.equal(second.diagnostics.captureStoppedAtMs, 2040);
  assert.equal(second.ttfa.fromPttReleasedMs, NOT_MEASURED);
  assert.equal(second.ttfa.fromPttDownMs, 500);
  assert.equal(second.diagnostics.maxGapMs, NOT_MEASURED);

  const group = findGroup(report, "chat", "v1_queue");
  assert.equal(group.ttfa.fromPttReleasedMs.p50, 900);
  assert.equal(group.ttfa.fromPttReleasedMs.measured, 1);
  assert.equal(group.ttfa.fromPttReleasedMs.notMeasured, 1);
  assert.equal(group.diagnostics.maxGapMs.p50, 75);
  assert.equal(group.diagnostics.maxGapMs.p95, 75);
  assert.equal(group.diagnostics.maxGapMs.measured, 1);
  assert.equal(group.diagnostics.maxGapMs.notMeasured, 1);
  assert.notEqual(group.ttfa.fromPttReleasedMs.p50, group.diagnostics.maxGapMs.p50);
  assert.equal(group.diagnostics.captureStoppedAtMs.p50, 1250);
  assert.equal(Object.hasOwn(group.ttfa, "maxGapMs"), false);
});

test("reports missing stages as not_measured rather than zero", () => {
  const report = buildLatencyReport(jsonl([event({ inputId: "partial-1", pttDownAtMs: 1000 })]));
  const [timeline] = report.timelines;
  for (const field of STAGE_FIELDS) {
    if (field === "pttDownAtMs") {
      assert.equal(timeline.stages[field], 1000);
    } else {
      assert.equal(timeline.stages[field], NOT_MEASURED);
      assert.notEqual(timeline.stages[field], 0);
    }
  }
  for (const spec of SEGMENT_SPECS) {
    assert.equal(timeline.durations[spec.field], NOT_MEASURED);
    assert.notEqual(timeline.durations[spec.field], 0);
  }
  assert.equal(timeline.ttfa.fromPttReleasedMs, NOT_MEASURED);
  assert.equal(timeline.ttfa.fromPttDownMs, NOT_MEASURED);
  assert.equal(timeline.diagnostics.captureStoppedAtMs, NOT_MEASURED);
  assert.equal(timeline.diagnostics.maxGapMs, NOT_MEASURED);
  const group = findGroup(report, "chat", "v1_queue");
  for (const spec of SEGMENT_SPECS) {
    assert.equal(group.durations[spec.field].p50, NOT_MEASURED);
    assert.equal(group.durations[spec.field].p95, NOT_MEASURED);
    assert.equal(group.durations[spec.field].measured, 0);
    assert.equal(group.durations[spec.field].notMeasured, report.timelines.length);
  }
  assert.equal(group.ttfa.fromPttReleasedMs.p50, NOT_MEASURED);
  assert.equal(group.diagnostics.maxGapMs.p50, NOT_MEASURED);
});

test("flags non-monotonic timestamps as anomalies without clamping or dropping raw durations", () => {
  const report = buildLatencyReport(
    jsonl([
      event({
        inputId: "nonmono-1",
        pttDownAtMs: 1000,
        pttReleasedAtMs: 1200,
        asrFinalAtMs: 1100,
        llmFirstVisibleTokenAtMs: 1700,
        ttsFirstChunkAtMs: 1900,
        firstAudiblePcmAtMs: 2100,
      }),
      event({
        inputId: "nonmono-2",
        pttDownAtMs: 500,
        asrFinalAtMs: 400,
      }),
    ]),
  );
  const first = report.timelines.find((timeline) => timeline.key === "nonmono-1");
  const second = report.timelines.find((timeline) => timeline.key === "nonmono-2");
  assert.ok(first);
  assert.ok(second);
  assert.deepEqual(first.anomalies, [
    {
      code: "non_monotonic_timestamp",
      previousStage: "pttReleasedAtMs",
      currentStage: "asrFinalAtMs",
      previousMs: 1200,
      currentMs: 1100,
      deltaMs: -100,
    },
  ]);
  assert.equal(first.durations.pttReleasedToAsrFinalMs, -100);
  assert.notEqual(first.durations.pttReleasedToAsrFinalMs, 0);
  assert.equal(first.durations.asrFinalToLlmFirstVisibleTokenMs, 600);
  assert.equal(first.durations.pttDownToPttReleasedMs, 200);
  assert.deepEqual(second.anomalies, [
    {
      code: "non_monotonic_timestamp",
      previousStage: "pttDownAtMs",
      currentStage: "asrFinalAtMs",
      previousMs: 500,
      currentMs: 400,
      deltaMs: -100,
    },
  ]);
  assert.equal(second.durations.pttDownToPttReleasedMs, NOT_MEASURED);
  assert.equal(second.durations.pttReleasedToAsrFinalMs, NOT_MEASURED);
  assert.equal(report.anomalyCounts.non_monotonic_timestamp, 2);
  const group = findGroup(report, "chat", "v1_queue");
  assert.equal(group.durations.pttReleasedToAsrFinalMs.p50, -100);
  assert.equal(group.anomalies, 2);
});

test("rejects unexpected text, audio and credential fields with zero leakage into report JSON", () => {
  const secrets = [
    "SECRET_TRANSCRIPT_PAYLOAD",
    "U0VDUkVUX0FVRElP",
    "sk-SECRET-KEY-123",
    "leaked transcript text",
    "SECRET_NUMBER",
    "SECRET_MALFORMED_KEY",
  ];
  const lines = [
    event({ inputId: "clean-1", pttDownAtMs: 100, pttReleasedAtMs: 150 }),
    JSON.stringify({
      inputId: "leak-1",
      surface: "chat",
      ttsPath: "v1_queue",
      pttDownAtMs: 123,
      transcript: secrets[0],
      audioBase64: secrets[1],
      apiKey: secrets[2],
    }),
    event({ inputId: secrets[3], pttDownAtMs: 200 }),
    event({ inputId: "bad-num", firstAudiblePcmAtMs: secrets[4] }),
    `{"inputId":"bad-json","apiKey":"${secrets[5]}",`,
    event({ inputId: "clean-2", surface: "game", pttDownAtMs: 300 }),
  ];
  const report = buildLatencyReport(jsonl(lines));
  assert.equal(report.input.accepted, 2);
  assert.equal(report.input.rejected, lines.length - report.input.accepted);
  assert.deepEqual(report.rejections, [
    { line: 2, code: "unexpected_field" },
    { line: 3, code: "invalid_correlation_id" },
    { line: 4, code: "invalid_number" },
    { line: 5, code: "invalid_json" },
  ]);
  assert.deepEqual(report.timelines.map((timeline) => timeline.key).sort(), ["clean-1", "clean-2"]);
  assert.ok(report.timelines.every((timeline) => timeline.key !== "leak-1"));
  const serialized = JSON.stringify(report);
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
  for (const field of ["transcript", "audioBase64", "apiKey"]) {
    assert.equal(serialized.includes(field), false, `leaked field ${field}`);
  }
  for (const timeline of report.timelines) {
    assert.deepEqual(Object.keys(timeline), [
      "key",
      "correlation",
      "surface",
      "ttsPath",
      "stages",
      "durations",
      "ttfa",
      "diagnostics",
      "anomalies",
    ]);
  }
});

test("parseTelemetryLine validates and emits only allowed schema fields", () => {
  const parsed = parseTelemetryLine(
    JSON.stringify({
      inputId: "clean-1",
      surface: "game",
      ttsPath: "v2_streaming",
      pttDownAtMs: 1000,
      extra: "value",
    }),
  );
  assert.deepEqual(parsed, { ok: false, code: "unexpected_field" });
  const accepted = parseTelemetryLine(
    event({ inputId: "clean-1", surface: "game", ttsPath: "v2_streaming", pttDownAtMs: 1000 }),
  );
  assert.equal(accepted.ok, true);
  assert.deepEqual(Object.keys(accepted.event), ["inputId", "surface", "ttsPath", "pttDownAtMs"]);
  assert.deepEqual(parseTelemetryLine(JSON.stringify({ pttDownAtMs: 1000 })), {
    ok: false,
    code: "missing_correlation_id",
  });
  assert.deepEqual(parseTelemetryLine(JSON.stringify({ inputId: "x", surface: "other", ttsPath: "v1_queue" })), {
    ok: false,
    code: "invalid_surface",
  });
  assert.deepEqual(parseTelemetryLine(JSON.stringify({ inputId: "x", surface: "chat", ttsPath: "unknown" })), {
    ok: false,
    code: "invalid_tts_path",
  });
});

test("runs as a real CLI with --json and text output", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "voice-latency-timeline-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const inputPath = join(directory, "telemetry.jsonl");
  const content = jsonl([
    event({
      inputId: "cli-1",
      pttDownAtMs: 1000,
      pttReleasedAtMs: 1120,
      asrFinalAtMs: 1320,
      llmFirstVisibleTokenAtMs: 1520,
      ttsFirstChunkAtMs: 1720,
      firstAudiblePcmAtMs: 1920,
      captureStoppedAtMs: 1150,
      maxGapMs: 37,
    }),
    event({
      inputId: "cli-2",
      surface: "game",
      ttsPath: "v2_streaming",
      pttDownAtMs: 2000,
      pttReleasedAtMs: 2050,
    }),
    event({
      inputId: "cli-leak",
      transcript: "SECRET_CLI_TRANSCRIPT",
      apiKey: "SECRET_CLI_KEY",
    }),
  ]);
  writeFileSync(inputPath, content, "utf8");

  const jsonRun = spawnSync(process.execPath, [SCRIPT_PATH, "--input", inputPath, "--json"], {
    encoding: "utf8",
  });
  assert.equal(jsonRun.status, 0);
  assert.equal(jsonRun.stderr, "");
  const parsed = JSON.parse(jsonRun.stdout);
  assert.deepEqual(parsed, buildLatencyReport(content));
  assert.equal(parsed.input.accepted, 2);
  assert.equal(parsed.input.rejected, 1);
  assert.equal(parsed.rejections[0].code, "unexpected_field");
  assert.equal(jsonRun.stdout.includes("SECRET_CLI_TRANSCRIPT"), false);
  assert.equal(jsonRun.stdout.includes("SECRET_CLI_KEY"), false);
  assert.equal(findGroup(parsed, "chat", "v1_queue").ttfa.fromPttReleasedMs.p50, 800);
  assert.equal(findGroup(parsed, "chat", "v1_queue").diagnostics.maxGapMs.p50, 37);

  const textRun = spawnSync(process.execPath, [SCRIPT_PATH, "--input", inputPath], { encoding: "utf8" });
  assert.equal(textRun.status, 0);
  assert.equal(textRun.stderr, "");
  assert.match(textRun.stdout, /group chat\/v1_queue timelines=1/);
  assert.match(textRun.stdout, /ttfa\.fromPttReleasedMs p50=800 p95=800/);
  assert.match(textRun.stdout, /diagnostics\.maxGapMs p50=37 p95=37/);
  assert.equal(textRun.stdout.includes("SECRET_CLI_TRANSCRIPT"), false);
});

test("CLI fails with usage or input errors", () => {
  const missingInput = spawnSync(process.execPath, [SCRIPT_PATH, "--json"], { encoding: "utf8" });
  assert.equal(missingInput.status, 2);
  assert.match(missingInput.stderr, /missing --input/);
  assert.match(missingInput.stderr, /usage:/);
  const missingFile = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "--input", join(tmpdir(), "does-not-exist-voice-latency.jsonl")],
    {
      encoding: "utf8",
    },
  );
  assert.equal(missingFile.status, 1);
  assert.match(missingFile.stderr, /cannot read input/);
});

#!/usr/bin/env node
import { readFileSync } from "node:fs";

export const NOT_MEASURED = "not_measured";

export const CORRELATION_KEYS = Object.freeze(["inputId", "attemptId", "requestId", "speechJobId"]);

export const STAGE_FIELDS = Object.freeze([
  "pttDownAtMs",
  "pttReleasedAtMs",
  "asrFinalAtMs",
  "llmFirstVisibleTokenAtMs",
  "ttsFirstChunkAtMs",
  "firstAudiblePcmAtMs",
]);

export const DIAGNOSTIC_FIELDS = Object.freeze(["captureStoppedAtMs", "maxGapMs"]);

export const SEGMENT_SPECS = Object.freeze([
  Object.freeze({ field: "pttDownToPttReleasedMs", from: "pttDownAtMs", to: "pttReleasedAtMs" }),
  Object.freeze({ field: "pttReleasedToAsrFinalMs", from: "pttReleasedAtMs", to: "asrFinalAtMs" }),
  Object.freeze({ field: "asrFinalToLlmFirstVisibleTokenMs", from: "asrFinalAtMs", to: "llmFirstVisibleTokenAtMs" }),
  Object.freeze({
    field: "llmFirstVisibleTokenToTtsFirstChunkMs",
    from: "llmFirstVisibleTokenAtMs",
    to: "ttsFirstChunkAtMs",
  }),
  Object.freeze({ field: "ttsFirstChunkToFirstAudiblePcmMs", from: "ttsFirstChunkAtMs", to: "firstAudiblePcmAtMs" }),
  Object.freeze({ field: "pttDownToFirstAudiblePcmMs", from: "pttDownAtMs", to: "firstAudiblePcmAtMs" }),
]);

export const TTFA_SPECS = Object.freeze([
  Object.freeze({ field: "fromPttReleasedMs", from: "pttReleasedAtMs", to: "firstAudiblePcmAtMs" }),
  Object.freeze({ field: "fromPttDownMs", from: "pttDownAtMs", to: "firstAudiblePcmAtMs" }),
]);

export const SURFACES = Object.freeze(["chat", "game"]);
export const TTS_PATHS = Object.freeze(["v1_queue", "v2_streaming"]);

const NUMERIC_FIELDS = Object.freeze([...STAGE_FIELDS, ...DIAGNOSTIC_FIELDS]);
const ALLOWED_FIELD_SET = new Set([...CORRELATION_KEYS, "surface", "ttsPath", ...NUMERIC_FIELDS]);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export function percentileNearestRank(values, percentile) {
  if (values.length === 0) return NOT_MEASURED;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length);
  const index = Math.min(sorted.length, Math.max(1, rank)) - 1;
  return sorted[index];
}

export function parseTelemetryLine(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false, code: "invalid_json" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, code: "invalid_event" };
  }
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_FIELD_SET.has(key)) {
      return { ok: false, code: "unexpected_field" };
    }
  }
  if (!CORRELATION_KEYS.some((key) => parsed[key] !== undefined)) {
    return { ok: false, code: "missing_correlation_id" };
  }
  for (const key of CORRELATION_KEYS) {
    const value = parsed[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !ID_PATTERN.test(value)) {
      return { ok: false, code: "invalid_correlation_id" };
    }
  }
  if (!SURFACES.includes(parsed.surface)) {
    return { ok: false, code: "invalid_surface" };
  }
  if (!TTS_PATHS.includes(parsed.ttsPath)) {
    return { ok: false, code: "invalid_tts_path" };
  }
  for (const key of NUMERIC_FIELDS) {
    const value = parsed[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      return { ok: false, code: "invalid_number" };
    }
  }
  const event = {};
  for (const key of ALLOWED_FIELD_SET) {
    if (parsed[key] !== undefined) event[key] = parsed[key];
  }
  return { ok: true, event };
}

function has(timeline, field) {
  return Object.hasOwn(timeline.values, field);
}

function recordConflict(timeline, code, details) {
  timeline.anomalies.push({ code, ...details });
}

function applyCorrelation(timeline, field, value) {
  const existing = timeline.correlation[field];
  if (existing === undefined) {
    timeline.correlation[field] = value;
    return;
  }
  if (existing !== value) {
    recordConflict(timeline, "conflicting_correlation_id", { field, kept: existing, discarded: value });
  }
}

function applySurface(timeline, value) {
  if (timeline.surface === undefined) {
    timeline.surface = value;
    return;
  }
  if (timeline.surface !== value) {
    recordConflict(timeline, "conflicting_surface", { field: "surface", kept: timeline.surface, discarded: value });
  }
}

function applyTtsPath(timeline, value) {
  if (timeline.ttsPath === undefined) {
    timeline.ttsPath = value;
    return;
  }
  if (timeline.ttsPath !== value) {
    recordConflict(timeline, "conflicting_tts_path", { field: "ttsPath", kept: timeline.ttsPath, discarded: value });
  }
}

function applyNumeric(timeline, field, value) {
  if (!has(timeline, field)) {
    timeline.values[field] = value;
    return;
  }
  const existing = timeline.values[field];
  if (existing !== value) {
    const code = STAGE_FIELDS.includes(field) ? "conflicting_stage_value" : "conflicting_diagnostic_value";
    recordConflict(timeline, code, { field, keptMs: existing, discardedMs: value });
  }
}

function applyEvent(timeline, event) {
  for (const field of CORRELATION_KEYS) {
    if (event[field] !== undefined) applyCorrelation(timeline, field, event[field]);
  }
  applySurface(timeline, event.surface);
  applyTtsPath(timeline, event.ttsPath);
  for (const field of NUMERIC_FIELDS) {
    if (event[field] !== undefined) applyNumeric(timeline, field, event[field]);
  }
}

function mergeTimelines(target, other, byId) {
  target.order = Math.min(target.order, other.order);
  for (const token of other.tokens) {
    target.tokens.add(token);
    byId.set(token, target);
  }
  for (const field of CORRELATION_KEYS) {
    if (other.correlation[field] !== undefined) applyCorrelation(target, field, other.correlation[field]);
  }
  if (other.surface !== undefined) applySurface(target, other.surface);
  if (other.ttsPath !== undefined) applyTtsPath(target, other.ttsPath);
  for (const field of NUMERIC_FIELDS) {
    if (has(other, field)) applyNumeric(target, field, other.values[field]);
  }
  target.anomalies.push(...other.anomalies);
  target.anomalies = dedupeAnomalies(target.anomalies);
}

function dedupeAnomalies(anomalies) {
  const seen = new Set();
  const result = [];
  for (const anomaly of anomalies) {
    const signature = JSON.stringify(anomaly);
    if (seen.has(signature)) continue;
    seen.add(signature);
    result.push(anomaly);
  }
  return result;
}

function createTimeline(order) {
  return {
    order,
    tokens: new Set(),
    correlation: {},
    surface: undefined,
    ttsPath: undefined,
    values: {},
    anomalies: [],
  };
}

function computeDifference(timeline, from, to) {
  if (!has(timeline, from) || !has(timeline, to)) return NOT_MEASURED;
  return timeline.values[to] - timeline.values[from];
}

function nonMonotonicAnomalies(timeline) {
  const measured = STAGE_FIELDS.filter((field) => has(timeline, field)).map((field) => [field, timeline.values[field]]);
  const anomalies = [];
  for (let index = 1; index < measured.length; index += 1) {
    const [previousStage, previousMs] = measured[index - 1];
    const [currentStage, currentMs] = measured[index];
    if (currentMs < previousMs) {
      anomalies.push({
        code: "non_monotonic_timestamp",
        previousStage,
        currentStage,
        previousMs,
        currentMs,
        deltaMs: currentMs - previousMs,
      });
    }
  }
  return anomalies;
}

function finalizeTimeline(timeline) {
  const stages = {};
  for (const field of STAGE_FIELDS) {
    stages[field] = has(timeline, field) ? timeline.values[field] : NOT_MEASURED;
  }
  const durations = {};
  for (const spec of SEGMENT_SPECS) {
    durations[spec.field] = computeDifference(timeline, spec.from, spec.to);
  }
  const ttfa = {};
  for (const spec of TTFA_SPECS) {
    ttfa[spec.field] = computeDifference(timeline, spec.from, spec.to);
  }
  const diagnostics = {};
  for (const field of DIAGNOSTIC_FIELDS) {
    diagnostics[field] = has(timeline, field) ? timeline.values[field] : NOT_MEASURED;
  }
  const correlation = {};
  for (const field of CORRELATION_KEYS) {
    correlation[field] = timeline.correlation[field] ?? NOT_MEASURED;
  }
  const key = CORRELATION_KEYS.map((field) => timeline.correlation[field]).find((value) => value !== undefined);
  return {
    key: key ?? NOT_MEASURED,
    correlation,
    surface: timeline.surface ?? NOT_MEASURED,
    ttsPath: timeline.ttsPath ?? NOT_MEASURED,
    stages,
    durations,
    ttfa,
    diagnostics,
    anomalies: dedupeAnomalies([...timeline.anomalies, ...nonMonotonicAnomalies(timeline)]),
  };
}

function sortKey(timeline) {
  const ids = CORRELATION_KEYS.map((field) =>
    timeline.correlation[field] === NOT_MEASURED ? "" : timeline.correlation[field],
  );
  return [...ids, timeline.surface, timeline.ttsPath].join("\u0000");
}

function compareStrings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function summarize(values, total) {
  if (values.length === 0) {
    return { p50: NOT_MEASURED, p95: NOT_MEASURED, measured: 0, notMeasured: total };
  }
  return {
    p50: percentileNearestRank(values, 50),
    p95: percentileNearestRank(values, 95),
    measured: values.length,
    notMeasured: total - values.length,
  };
}

function summarizeGroup(group) {
  const total = group.timelines.length;
  const durations = {};
  for (const spec of SEGMENT_SPECS) {
    const values = group.timelines
      .map((timeline) => timeline.durations[spec.field])
      .filter((value) => value !== NOT_MEASURED);
    durations[spec.field] = summarize(values, total);
  }
  const ttfa = {};
  for (const spec of TTFA_SPECS) {
    const values = group.timelines
      .map((timeline) => timeline.ttfa[spec.field])
      .filter((value) => value !== NOT_MEASURED);
    ttfa[spec.field] = summarize(values, total);
  }
  const diagnostics = {};
  for (const field of DIAGNOSTIC_FIELDS) {
    const values = group.timelines
      .map((timeline) => timeline.diagnostics[field])
      .filter((value) => value !== NOT_MEASURED);
    diagnostics[field] = summarize(values, total);
  }
  return {
    surface: group.surface,
    ttsPath: group.ttsPath,
    timelines: total,
    anomalies: group.timelines.reduce((sum, timeline) => sum + timeline.anomalies.length, 0),
    durations,
    ttfa,
    diagnostics,
  };
}

export function buildLatencyReport(jsonlText) {
  if (typeof jsonlText !== "string") throw new TypeError("buildLatencyReport requires JSONL text");
  const lines = jsonlText.split(/\r?\n/);
  const byId = new Map();
  const timelines = [];
  const rejections = [];
  let processed = 0;
  let accepted = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "") continue;
    processed += 1;
    const parsed = parseTelemetryLine(line);
    if (!parsed.ok) {
      rejections.push({ line: index + 1, code: parsed.code });
      continue;
    }
    accepted += 1;
    const event = parsed.event;
    const tokens = CORRELATION_KEYS.filter((field) => event[field] !== undefined).map(
      (field) => `${field}:${event[field]}`,
    );
    const existing = [...new Set(tokens.map((token) => byId.get(token)).filter(Boolean))];
    let timeline;
    if (existing.length === 0) {
      timeline = createTimeline(index + 1);
      timelines.push(timeline);
    } else {
      existing.sort((left, right) => left.order - right.order);
      [timeline] = existing;
      for (const other of existing.slice(1)) {
        mergeTimelines(timeline, other, byId);
        timelines.splice(timelines.indexOf(other), 1);
      }
    }
    for (const token of tokens) {
      if (!byId.has(token)) timeline.tokens.add(token);
      byId.set(token, timeline);
    }
    applyEvent(timeline, event);
  }

  const finalized = timelines
    .map(finalizeTimeline)
    .sort((left, right) => compareStrings(sortKey(left), sortKey(right)));

  const groupMap = new Map();
  for (const timeline of finalized) {
    const groupKey = `${timeline.surface}\u0000${timeline.ttsPath}`;
    let group = groupMap.get(groupKey);
    if (!group) {
      group = { surface: timeline.surface, ttsPath: timeline.ttsPath, timelines: [] };
      groupMap.set(groupKey, group);
    }
    group.timelines.push(timeline);
  }
  const groups = [];
  for (const surface of SURFACES) {
    for (const ttsPath of TTS_PATHS) {
      const group = groupMap.get(`${surface}\u0000${ttsPath}`);
      if (group) groups.push(summarizeGroup(group));
    }
  }

  const anomalyCounts = {};
  for (const timeline of finalized) {
    for (const anomaly of timeline.anomalies) {
      anomalyCounts[anomaly.code] = (anomalyCounts[anomaly.code] ?? 0) + 1;
    }
  }
  const sortedAnomalyCounts = {};
  for (const code of Object.keys(anomalyCounts).sort(compareStrings)) {
    sortedAnomalyCounts[code] = anomalyCounts[code];
  }

  return {
    schema: "voice_latency_timeline_report/v1",
    percentileMethod: "nearest-rank",
    input: {
      lines: processed,
      accepted,
      rejected: rejections.length,
    },
    rejections,
    anomalyCounts: sortedAnomalyCounts,
    timelines: finalized,
    groups,
  };
}

function renderSummary(summary) {
  return `p50=${summary.p50} p95=${summary.p95} measured=${summary.measured} not_measured=${summary.notMeasured}`;
}

export function formatReportText(report) {
  const output = [
    `voice-latency-timeline lines=${report.input.lines} accepted=${report.input.accepted} rejected=${report.input.rejected} timelines=${report.timelines.length}`,
  ];
  for (const rejection of report.rejections) {
    output.push(`rejected line=${rejection.line} code=${rejection.code}`);
  }
  for (const group of report.groups) {
    output.push(`group ${group.surface}/${group.ttsPath} timelines=${group.timelines} anomalies=${group.anomalies}`);
    for (const spec of SEGMENT_SPECS) {
      output.push(`  ${spec.field} ${renderSummary(group.durations[spec.field])}`);
    }
    for (const spec of TTFA_SPECS) {
      output.push(`  ttfa.${spec.field} ${renderSummary(group.ttfa[spec.field])}`);
    }
    for (const field of DIAGNOSTIC_FIELDS) {
      output.push(`  diagnostics.${field} ${renderSummary(group.diagnostics[field])}`);
    }
  }
  return output.join("\n");
}

const USAGE = "usage: node tools/eval/voice-latency-timeline.mjs --input <jsonl> [--json]";

function parseCliArgs(argv) {
  let input = null;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--input") {
      input = argv[index + 1];
      index += 1;
      if (input === undefined) return { error: "missing --input value" };
    } else if (arg.startsWith("--input=")) {
      input = arg.slice("--input=".length);
    } else if (arg === "--help" || arg === "-h") {
      return { help: true };
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  if (!input) return { error: "missing --input <jsonl>" };
  return { input, json };
}

export function runCli(argv) {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (parsed.error) {
    process.stderr.write(`voice-latency-timeline: ${parsed.error}\n${USAGE}\n`);
    return 2;
  }
  let content;
  try {
    content = readFileSync(parsed.input, "utf8");
  } catch (error) {
    process.stderr.write(`voice-latency-timeline: cannot read input: ${error.message}\n`);
    return 1;
  }
  const report = buildLatencyReport(content);
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatReportText(report)}\n`);
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = runCli(process.argv.slice(2));
}

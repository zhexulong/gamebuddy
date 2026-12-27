export const VOICE_LATENCY_TELEMETRY_FIELDS = Object.freeze([
  "inputId",
  "speechJobId",
  "ttsPath",
  "ttsFirstChunkAtMs",
  "firstAudiblePcmAtMs",
  "captureStoppedAtMs",
  "maxGapMs",
] as const);

export type VoiceLatencyTelemetryTtsPath = "v1_queue" | "v2_streaming";

export type VoiceLatencyTelemetryRecord = Readonly<{
  inputId: string;
  speechJobId?: string;
  ttsPath: VoiceLatencyTelemetryTtsPath;
  ttsFirstChunkAtMs?: number;
  firstAudiblePcmAtMs?: number;
  captureStoppedAtMs?: number;
  maxGapMs?: number;
}>;

export type VoiceLatencyTelemetrySink = (record: VoiceLatencyTelemetryRecord) => void;

export const NOOP_LATENCY_TELEMETRY: VoiceLatencyTelemetrySink = () => {};

const ALLOWED_FIELDS = new Set<string>(VOICE_LATENCY_TELEMETRY_FIELDS);
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

export function buildVoiceLatencyTelemetryRecord(input: unknown): VoiceLatencyTelemetryRecord {
  if (!isRecord(input)) throw new Error("latency_telemetry_record_required");
  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(key)) throw new Error("latency_telemetry_unexpected_field");
  }
  if (!isTelemetryId(input.inputId)) throw new Error("latency_telemetry_input_id_invalid");
  if (input.ttsPath !== "v1_queue" && input.ttsPath !== "v2_streaming") {
    throw new Error("latency_telemetry_tts_path_invalid");
  }
  if (input.speechJobId !== undefined && !isTelemetryId(input.speechJobId)) {
    throw new Error("latency_telemetry_speech_job_id_invalid");
  }
  const ttsFirstChunkAtMs = readOptionalNonnegativeNumber(input.ttsFirstChunkAtMs);
  const firstAudiblePcmAtMs = readOptionalNonnegativeNumber(input.firstAudiblePcmAtMs);
  const captureStoppedAtMs = readOptionalNonnegativeNumber(input.captureStoppedAtMs);
  const maxGapMs = readOptionalNonnegativeNumber(input.maxGapMs);
  const record: {
    inputId: string;
    speechJobId?: string;
    ttsPath: VoiceLatencyTelemetryTtsPath;
    ttsFirstChunkAtMs?: number;
    firstAudiblePcmAtMs?: number;
    captureStoppedAtMs?: number;
    maxGapMs?: number;
  } = {
    inputId: input.inputId,
    ttsPath: input.ttsPath,
  };
  if (input.speechJobId !== undefined) record.speechJobId = input.speechJobId;
  if (ttsFirstChunkAtMs !== undefined) record.ttsFirstChunkAtMs = ttsFirstChunkAtMs;
  if (firstAudiblePcmAtMs !== undefined) record.firstAudiblePcmAtMs = firstAudiblePcmAtMs;
  if (captureStoppedAtMs !== undefined) record.captureStoppedAtMs = captureStoppedAtMs;
  if (maxGapMs !== undefined) record.maxGapMs = maxGapMs;
  return Object.freeze(record);
}

export function encodeVoiceLatencyTelemetryLine(input: unknown): string {
  return `${JSON.stringify(buildVoiceLatencyTelemetryRecord(input))}\n`;
}

export function parseVoiceLatencyTelemetryLine(line: string): VoiceLatencyTelemetryRecord | null {
  try {
    return buildVoiceLatencyTelemetryRecord(JSON.parse(line) as unknown);
  } catch {
    return null;
  }
}

export function createVoiceLatencyTelemetryEmitter(writeLine: (line: string) => void): VoiceLatencyTelemetrySink {
  return (record) => {
    writeLine(encodeVoiceLatencyTelemetryLine(record));
  };
}

export function emitVoiceLatencyTelemetry(sink: VoiceLatencyTelemetrySink | undefined, input: unknown): void {
  if (sink === undefined || sink === NOOP_LATENCY_TELEMETRY) return;
  try {
    sink(buildVoiceLatencyTelemetryRecord(input));
  } catch {
    return;
  }
}

function readOptionalNonnegativeNumber(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error("latency_telemetry_timestamp_invalid");
  }
  return value;
}

function isTelemetryId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

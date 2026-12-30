import type { ClientDiagnosticEntry } from "./client-diagnostics";
import type { Messages } from "./i18n";

export type VoiceFailureHintKind = "rate_limited" | "capture_start_failed" | "loopback_rejected";

export type VoiceFailureHintInput = Readonly<{
  code?: string | null;
  causeCode?: string | null;
  reasonCode?: string | null;
  summary?: string | null;
  status?: number | null;
}>;

function combinedText(input: VoiceFailureHintInput): string {
  return [input.code, input.causeCode, input.reasonCode, input.summary]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
    .toLowerCase();
}

export function voiceFailureHintKind(input: VoiceFailureHintInput): VoiceFailureHintKind | null {
  const text = combinedText(input);
  if (
    input.status === 429 ||
    text.includes("rate_limited") ||
    text.includes("rate limit") ||
    text.includes("rate-limit") ||
    text.includes("quota_exceeded") ||
    text.includes("cooldown") ||
    text.includes("too many requests") ||
    /\bhttp_429\b|\b429\b/u.test(text)
  ) {
    return "rate_limited";
  }
  if (
    text.includes("input_device_loopback_rejected") ||
    text.includes("loopback_rejected") ||
    text.includes("mic_loopback_unsupported")
  ) {
    return "loopback_rejected";
  }
  if (
    text.includes("windows_capture_start_failed") ||
    text.includes("wavein_open_") ||
    text.includes("endpoint_not_found") ||
    text.includes("windows_capture_") ||
    text.includes("open_mic_capture") ||
    text.includes("open_mic_stream") ||
    text.includes("devicenotfounderror") ||
    text.includes("notfounderror")
  ) {
    return "capture_start_failed";
  }
  return null;
}

export function voiceFailureHintText(kind: VoiceFailureHintKind, labels: Messages): string {
  if (kind === "rate_limited") return labels.voiceFailureHintRateLimited;
  if (kind === "loopback_rejected") return labels.voiceFailureHintLoopbackRejected;
  return labels.voiceFailureHintCaptureStartFailed;
}

export function resolveVoiceFailureHint(input: VoiceFailureHintInput, labels: Messages): string | null {
  const kind = voiceFailureHintKind(input);
  return kind === null ? null : voiceFailureHintText(kind, labels);
}

export function voiceFailureHintFromEntries(
  entries: readonly ClientDiagnosticEntry[],
  labels: Messages,
): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const hint = resolveVoiceFailureHint(
      {
        code: entry.code,
        causeCode: entry.causeCode,
        summary: entry.summary,
        status: entry.status,
      },
      labels,
    );
    if (hint !== null) return hint;
  }
  return null;
}

function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return (value as Record<string, unknown>)[key];
}

function stringField(value: unknown, key: string): string | undefined {
  const raw = fieldOf(value, key);
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

export function voiceFailureInputFromUnknown(error: unknown): Readonly<{
  code?: string;
  causeCode?: string;
  summary?: string;
}> {
  if (typeof error === "string" && error.length > 0) return { code: error, summary: error };
  if (error instanceof Error) {
    const errorCode = fieldOf(error, "code");
    return {
      code: error.message.length > 0 ? error.message.slice(0, 128) : error.name,
      ...(typeof errorCode === "string" ? { causeCode: errorCode } : {}),
      summary: error.message.length > 0 ? error.message.slice(0, 200) : error.name,
    };
  }
  const code = stringField(error, "message") ?? stringField(error, "name") ?? stringField(error, "code");
  const causeCode = stringField(error, "code") ?? stringField(error, "causeCode") ?? stringField(error, "reason");
  const summary = stringField(error, "message");
  return {
    ...(code === undefined ? {} : { code }),
    ...(causeCode === undefined ? {} : { causeCode }),
    ...(summary === undefined ? {} : { summary }),
  };
}

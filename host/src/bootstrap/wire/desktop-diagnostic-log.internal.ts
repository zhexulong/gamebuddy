import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Bounded, rotating, zero-secret Host diagnostic JSONL log.
 *
 * It is written under `<operationalRoot>/logs/host-diagnostics.jsonl` beside
 * the deployment manifest and the exit records, and is a DIAGNOSTIC only:
 * nothing reads it back into the running product. Every field is a bounded
 * token, number or redacted detail BY CONSTRUCTION, so an operator can read it
 * without a second redaction pass.
 */
export const HOST_DIAGNOSTIC_LOG_SCHEMA = "gamebuddy-host-diagnostic/v1";
export const HOST_DIAGNOSTIC_LOG_DIRECTORY = "logs";
export const HOST_DIAGNOSTIC_LOG_FILE = "host-diagnostics.jsonl";
export const HOST_DIAGNOSTIC_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const HOST_DIAGNOSTIC_MAX_FILES = 3;
export const HOST_DIAGNOSTIC_MAX_DETAIL_CHARS = 256;

export type HostDiagnosticLevel = "info" | "warn" | "error";

export type HostDiagnosticEntry = Readonly<{
  level: HostDiagnosticLevel;
  component: string;
  event: string;
  code: string;
  requestId?: string;
  op?: string;
  errorName?: string;
  errorCode?: string;
  httpStatus?: number;
  detail?: string;
}>;

export type HostDiagnosticRecord = Readonly<{
  schema: typeof HOST_DIAGNOSTIC_LOG_SCHEMA;
  at: string;
  level: HostDiagnosticLevel;
  component: string;
  event: string;
  code: string;
  requestId?: string;
  op?: string;
  errorName?: string;
  errorCode?: string;
  httpStatus?: number;
  detail?: string;
}>;

const boundedToken = /^[a-z][a-z0-9_.:-]{1,159}$/;
const boundedErrorToken = /^[A-Za-z][A-Za-z0-9_.:-]{1,159}$/;
const boundedOpaqueToken = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const boundedOperationPath = /^\/[A-Za-z0-9._~:@!$&'()*+,;=%\/-]*$/;

function boundedRequiredToken(value: string, fallback: string): string {
  return typeof value === "string" && boundedToken.test(value) ? value : fallback;
}

function boundedLevel(value: string): HostDiagnosticLevel {
  return value === "info" || value === "warn" || value === "error" ? value : "info";
}

function boundedOptionalToken(value: string | undefined, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

function boundedOperation(value: string | undefined): string | undefined {
  return typeof value === "string" && value.length <= 256 && boundedOperationPath.test(value) ? value : undefined;
}

function boundedHttpStatus(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
}

function errorTokenField(error: unknown, key: "name" | "code"): string {
  if (error instanceof Error) {
    if (key === "name") return error.name;
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === "string" ? code : "";
  }
  if (typeof error === "object" && error !== null) {
    const value = (error as Record<string, unknown>)[key];
    return typeof value === "string" ? value : "";
  }
  return "";
}

export function hostDiagnosticErrorFields(error: unknown): Readonly<{ errorName?: string; errorCode?: string }> {
  const name = errorTokenField(error, "name");
  const code = errorTokenField(error, "code");
  return Object.freeze({
    ...(boundedErrorToken.test(name) ? { errorName: name } : {}),
    ...(boundedErrorToken.test(code) ? { errorCode: code } : {}),
  });
}

function collapseControlCharacters(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    result += code < 0x20 || code === 0x7f ? " " : character;
  }
  return result;
}

function redactCredentialAssignments(value: string): string {
  return value.replace(
    /\b(password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|authorization|auth|credential)\b\s*[:=]\s*[^\s,;"']+/gi,
    "$1=[redacted]",
  );
}

function redactPaths(value: string): string {
  return value
    .replace(/\b[A-Za-z]:\\[^\s"'<>)]*/g, "[path]")
    .replace(/\\\\[^\s"'<>)]+/g, "[path]")
    .replace(/(^|[\s("'=:])(\/(?:[A-Za-z0-9._~@%!$&'()*+,;=:-]+\/)*[A-Za-z0-9._~@%!$&'()*+,;=:-]+)/g, "$1[path]");
}

/** Strips credentials, tokens, URL queries and paths, then caps at 256 characters. */
export function redactHostDiagnosticDetail(value: string): string {
  let text = collapseControlCharacters(value);
  text = text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, "[redacted]")
    .replace(/\b(?:gsk_|sk-|mimo_)[A-Za-z0-9._~+/=-]+/gi, "[redacted]")
    .replace(/\/\/[^\s:@/]+:[^\s@/]+@/g, "//[credentials]@")
    .replace(/\b(?:https?|wss?|file):\/\/[^\s"'<>)]+/gi, "[url]")
    .replace(/\?[A-Za-z0-9._~%!$&'()*+,;=:@/?#-]+/g, "?[redacted]");
  text = redactCredentialAssignments(text);
  text = redactPaths(text);
  text = text.replace(/\s+/g, " ").trim();
  return text.length <= HOST_DIAGNOSTIC_MAX_DETAIL_CHARS
    ? text
    : `${text.slice(0, HOST_DIAGNOSTIC_MAX_DETAIL_CHARS - 1)}…`;
}

export function buildHostDiagnosticRecord(entry: HostDiagnosticEntry, atMs: number = Date.now()): HostDiagnosticRecord {
  const requestId = boundedOptionalToken(entry.requestId, boundedOpaqueToken);
  const op = boundedOperation(entry.op);
  const errorName = boundedOptionalToken(entry.errorName, boundedErrorToken);
  const errorCode = boundedOptionalToken(entry.errorCode, boundedErrorToken);
  const httpStatus = boundedHttpStatus(entry.httpStatus);
  const detail = typeof entry.detail === "string" ? redactHostDiagnosticDetail(entry.detail) : undefined;
  return Object.freeze({
    schema: HOST_DIAGNOSTIC_LOG_SCHEMA,
    at: new Date(Number.isFinite(atMs) ? atMs : 0).toISOString(),
    level: boundedLevel(entry.level),
    component: boundedRequiredToken(entry.component, "unknown_component"),
    event: boundedRequiredToken(entry.event, "unknown_event"),
    code: boundedRequiredToken(entry.code, "unknown_code"),
    ...(requestId === undefined ? {} : { requestId }),
    ...(op === undefined ? {} : { op }),
    ...(errorName === undefined ? {} : { errorName }),
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(detail === undefined ? {} : { detail }),
  });
}

export function hostDiagnosticLogPath(operationalRoot: string): string {
  return join(operationalRoot, HOST_DIAGNOSTIC_LOG_DIRECTORY, HOST_DIAGNOSTIC_LOG_FILE);
}

function rotateHostDiagnosticFiles(logsDirectory: string, activePath: string, maxFiles: number): void {
  if (maxFiles <= 1) {
    try {
      rmSync(activePath, { force: true });
    } catch {
      // The write below refuses to exceed the cap when the active file cannot be removed.
    }
    return;
  }
  for (let index = maxFiles - 1; index >= 1; index -= 1) {
    const destination = join(logsDirectory, `${HOST_DIAGNOSTIC_LOG_FILE}.${index}`);
    const source = index === 1 ? activePath : join(logsDirectory, `${HOST_DIAGNOSTIC_LOG_FILE}.${index - 1}`);
    try {
      rmSync(destination, { force: true });
    } catch {
      // A destination that cannot be removed leaves the rename to fail safely below.
    }
    try {
      renameSync(source, destination);
    } catch {
      // A missing source or a locked destination must never throw out of a diagnostic write.
    }
  }
}

export type HostDiagnosticWriteLimits = Readonly<{ maxBytes?: number; maxFiles?: number }>;

/** Appends one already-serialized line, rotating before the active file would cross the cap. */
export function appendHostDiagnosticLine(
  logsDirectory: string,
  line: string,
  limits: HostDiagnosticWriteLimits = {},
): boolean {
  const maxBytes =
    typeof limits.maxBytes === "number" && Number.isFinite(limits.maxBytes) && limits.maxBytes >= 1
      ? Math.floor(limits.maxBytes)
      : HOST_DIAGNOSTIC_MAX_FILE_BYTES;
  const maxFiles =
    typeof limits.maxFiles === "number" && Number.isFinite(limits.maxFiles) && limits.maxFiles >= 1
      ? Math.floor(limits.maxFiles)
      : HOST_DIAGNOSTIC_MAX_FILES;
  try {
    mkdirSync(logsDirectory, { recursive: true });
    const activePath = join(logsDirectory, HOST_DIAGNOSTIC_LOG_FILE);
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (lineBytes > maxBytes) return false;
    let currentBytes = 0;
    try {
      currentBytes = statSync(activePath).size;
    } catch {
      currentBytes = 0;
    }
    if (currentBytes > 0 && currentBytes + lineBytes > maxBytes) {
      rotateHostDiagnosticFiles(logsDirectory, activePath, maxFiles);
      try {
        currentBytes = statSync(activePath).size;
      } catch {
        currentBytes = 0;
      }
      if (currentBytes > 0 && currentBytes + lineBytes > maxBytes) return false;
    }
    appendFileSync(activePath, line, { encoding: "utf8" });
    return true;
  } catch {
    return false;
  }
}

export type HostDiagnosticWriteOptions = HostDiagnosticWriteLimits & Readonly<{ atMs?: number }>;

/** Builds and writes one record; a diagnostic that cannot be written is never allowed to throw. */
export function writeHostDiagnosticRecord(
  operationalRoot: string,
  entry: HostDiagnosticEntry,
  options: HostDiagnosticWriteOptions = {},
): boolean {
  try {
    const record = buildHostDiagnosticRecord(entry, options.atMs);
    const line = `${JSON.stringify(record)}\n`;
    const limits: HostDiagnosticWriteLimits = {
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
    };
    return appendHostDiagnosticLine(join(operationalRoot, HOST_DIAGNOSTIC_LOG_DIRECTORY), line, limits);
  } catch {
    return false;
  }
}

let configuredOperationalRoot: string | null = null;

/** Configures the module-level writer root; `null` disables recording. */
export function configureHostDiagnosticLog(operationalRoot: string | null): void {
  configuredOperationalRoot =
    typeof operationalRoot === "string" && operationalRoot.length > 0 ? operationalRoot : null;
}

/** Records one diagnostic; a safe no-op while unconfigured and never throws. */
export function recordHostDiagnostic(entry: HostDiagnosticEntry): void {
  const operationalRoot = configuredOperationalRoot;
  if (operationalRoot === null) return;
  try {
    writeHostDiagnosticRecord(operationalRoot, entry);
  } catch {
    // Diagnostics must never become a second failure of the request or operation they describe.
  }
}

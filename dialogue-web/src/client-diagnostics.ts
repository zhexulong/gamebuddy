export type ClientDiagnosticEntry = Readonly<{
  atMs: number;
  source: string;
  code: string;
  causeCode?: string;
  requestId?: string;
  status?: number;
  summary?: string;
}>;

export type ClientDiagnosticInput = Readonly<{
  atMs?: number;
  source: string;
  code: string;
  causeCode?: string;
  requestId?: string;
  status?: number;
  summary?: string;
}>;

const MAX_ENTRIES = 50;
const MAX_SUMMARY_LENGTH = 200;
const REDACTED = "[redacted]";
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/giu,
  /\bgsk_[A-Za-z0-9._-]+/giu,
  /\bsk-[A-Za-z0-9._-]+/giu,
  /\bmimo_[A-Za-z0-9._-]+/giu,
  /\b(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|secret|password)\s*[:=]\s*["']?[^\s,;"']+["']?/giu,
];

const entries: ClientDiagnosticEntry[] = [];

function redactText(raw: string): string {
  let text = raw.replace(/\?[^\s]*/gu, `?${REDACTED}`);
  for (const pattern of TOKEN_PATTERNS) text = text.replace(pattern, REDACTED);
  return text.replace(/[\r\n\t]+/gu, " ").trim();
}

function cleanString(value: unknown, maxLength?: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = redactText(value);
  if (cleaned.length === 0) return undefined;
  return maxLength === undefined ? cleaned : cleaned.slice(0, maxLength);
}

function cleanStatus(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return (value as Record<string, unknown>)[key];
}

function stringField(value: unknown, key: string): string | undefined {
  const raw = fieldOf(value, key);
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

function numberField(value: unknown, key: string): number | undefined {
  const raw = fieldOf(value, key);
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function errorFields(value: unknown): Readonly<{
  causeCode?: string;
  requestId?: string;
  status?: number;
}> {
  const causeCode = stringField(value, "causeCode") ?? stringField(value, "code") ?? stringField(value, "reason");
  const requestId = stringField(value, "requestId");
  const status = numberField(value, "status");
  return {
    ...(causeCode === undefined ? {} : { causeCode }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(status === undefined ? {} : { status }),
  };
}

function describeErrorValue(value: unknown): string | undefined {
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  const name = stringField(value, "name");
  const message = stringField(value, "message");
  if (name !== undefined && message !== undefined) return `${name}: ${message}`;
  if (message !== undefined) return message;
  if (name !== undefined) return name;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function formatTimestamp(atMs: number): string {
  const date = new Date(atMs);
  return Number.isNaN(date.getTime()) ? String(atMs) : date.toISOString();
}

export function recordClientDiagnostic(entry: ClientDiagnosticInput): ClientDiagnosticEntry {
  const atMs = typeof entry.atMs === "number" && Number.isFinite(entry.atMs) ? Math.trunc(entry.atMs) : Date.now();
  const source = cleanString(entry.source) ?? "unknown";
  const code = cleanString(entry.code) ?? "unknown";
  const causeCode = cleanString(entry.causeCode);
  const requestId = cleanString(entry.requestId);
  const status = cleanStatus(entry.status);
  const summary = cleanString(entry.summary, MAX_SUMMARY_LENGTH);
  const record: ClientDiagnosticEntry = Object.freeze({
    atMs,
    source,
    code,
    ...(causeCode === undefined ? {} : { causeCode }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(status === undefined ? {} : { status }),
    ...(summary === undefined ? {} : { summary }),
  });
  entries.push(record);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  return record;
}

export function getClientDiagnostics(): readonly ClientDiagnosticEntry[] {
  return Object.freeze(entries.slice());
}

export function clearClientDiagnostics(): void {
  entries.length = 0;
}

export function formatClientDiagnosticsText(): string {
  return entries
    .map((entry) => {
      const parts = [formatTimestamp(entry.atMs), entry.source, entry.code];
      if (entry.causeCode !== undefined) parts.push(`cause=${entry.causeCode}`);
      if (entry.requestId !== undefined) parts.push(`requestId=${entry.requestId}`);
      if (entry.status !== undefined) parts.push(`status=${entry.status}`);
      if (entry.summary !== undefined) parts.push(`summary=${entry.summary}`);
      return parts.join(" ");
    })
    .join("\n");
}

export function installGlobalErrorCapture(
  win: Pick<EventTarget, "addEventListener" | "removeEventListener"> | null | undefined,
): () => void {
  if (
    win === null ||
    win === undefined ||
    typeof win.addEventListener !== "function" ||
    typeof win.removeEventListener !== "function"
  ) {
    return () => {};
  }

  let active = true;

  const handleError = (event: Event): void => {
    if (!active) return;
    try {
      const error = fieldOf(event, "error");
      const message = describeErrorValue(error) ?? stringField(event, "message") ?? "Uncaught error";
      const filename = stringField(event, "filename");
      const line = numberField(event, "lineno");
      const column = numberField(event, "colno");
      const location =
        filename === undefined
          ? undefined
          : [filename, line === undefined ? undefined : `:${line}`, column === undefined ? undefined : `:${column}`]
              .filter((part): part is string => part !== undefined)
              .join("");
      recordClientDiagnostic({
        source: "window",
        code: "uncaught_error",
        ...errorFields(error),
        summary: location === undefined ? message : `${message} @ ${location}`,
      });
    } catch {
      // Never throw recursively from the global error listener.
      return;
    }
  };

  const handleRejection = (event: Event): void => {
    if (!active) return;
    try {
      const reason = fieldOf(event, "reason");
      recordClientDiagnostic({
        source: "window",
        code: "unhandled_rejection",
        ...errorFields(reason),
        summary: describeErrorValue(reason) ?? "Unhandled promise rejection",
      });
    } catch {
      // Never throw recursively from the global rejection listener.
      return;
    }
  };

  let errorWired = false;
  let rejectionWired = false;
  try {
    win.addEventListener("error", handleError);
    errorWired = true;
  } catch {
    // Best-effort global listener wiring or teardown.
  }
  try {
    win.addEventListener("unhandledrejection", handleRejection);
    rejectionWired = true;
  } catch {
    // Best-effort global listener wiring or teardown.
  }

  return () => {
    if (!active) return;
    active = false;
    if (errorWired) {
      try {
        win.removeEventListener("error", handleError);
      } catch {
        // Best-effort global listener wiring or teardown.
      }
    }
    if (rejectionWired) {
      try {
        win.removeEventListener("unhandledrejection", handleRejection);
      } catch {
        // Best-effort global listener wiring or teardown.
      }
    }
  };
}

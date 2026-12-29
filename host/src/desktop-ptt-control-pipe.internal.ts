import { randomBytes } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";

export const PTT_CONTROL_FRAME_SCHEMA = "gamebuddy-desktop-ptt-control/v1";
export const PTT_CONTROL_PROTOCOL_VERSION = 1 as const;
export const MAX_PTT_FRAME_BYTES = 1_024;
export const PTT_TYPING_COOLDOWN_MS = 400; // policy-anchor: contracts/policy-bounds.v1.json PTT_TYPING_COOLDOWN_MS=400
export const DESKTOP_PTT_CONTROL_PIPE_PREFIX = "\\\\.\\pipe\\gamebuddy-ptt-";
export const DESKTOP_PTT_CONTROL_IDLE_TIMEOUT_MS = 30_000; // policy-anchor: contracts/policy-bounds.v1.json DESKTOP_PTT_CONTROL_IDLE_TIMEOUT_MS=30000
export const DESKTOP_PTT_CONTROL_FRAME_TIMEOUT_MS = 5_000; // policy-anchor: contracts/policy-bounds.v1.json DESKTOP_PTT_CONTROL_FRAME_TIMEOUT_MS=5000

const MAX_U64 = 18_446_744_073_709_551_615n;
const MAX_I64 = 9_223_372_036_854_775_807n;
const MIN_I64 = -9_223_372_036_854_775_808n;
const MAX_JSON_DEPTH = 128;
const PIPE_ENTROPY_PATTERN = /^[a-f0-9]{16,64}$/;
const CONTROL_PIPE_PATTERN = /^\\\\\.\\pipe\\gamebuddy-ptt-[a-f0-9]{16,64}$/;

export type PttFrameRejection =
  | "frame_size"
  | "missing_terminator"
  | "embedded_lf"
  | "bom"
  | "control_character"
  | "invalid_utf8"
  | "invalid_json"
  | "wrong_shape"
  | "schema_mismatch"
  | "protocol_version_unsupported"
  | "frame_type_unsupported"
  | "field_invalid";

export type PttControlFrame =
  | Readonly<{
      schema: typeof PTT_CONTROL_FRAME_SCHEMA;
      protocolVersion: typeof PTT_CONTROL_PROTOCOL_VERSION;
      type: "ptt_start";
      triggeredAtMs: number;
    }>
  | Readonly<{
      schema: typeof PTT_CONTROL_FRAME_SCHEMA;
      protocolVersion: typeof PTT_CONTROL_PROTOCOL_VERSION;
      type: "ptt_stop";
      triggeredAtMs: number;
    }>
  | Readonly<{
      schema: typeof PTT_CONTROL_FRAME_SCHEMA;
      protocolVersion: typeof PTT_CONTROL_PROTOCOL_VERSION;
      type: "typing_state";
      webEditingFocused: boolean;
      heartbeatAtMs: number;
    }>;

export type PttControlFrameParseResult =
  | Readonly<{ ok: true; frame: PttControlFrame }>
  | Readonly<{ ok: false; reason: PttFrameRejection }>;

type ParsedNumber = Readonly<{ kind: "integer"; negative: boolean; magnitude: bigint }> | Readonly<{ kind: "float" }>;

type ParsedJsonValue =
  | Readonly<{ kind: "string"; value: string }>
  | Readonly<{ kind: "number"; value: ParsedNumber }>
  | Readonly<{ kind: "boolean"; value: boolean }>
  | Readonly<{ kind: "null" }>
  | Readonly<{ kind: "array" }>
  | Readonly<{ kind: "object"; entries: ParsedJsonEntry[] }>;

type ParsedJsonEntry = Readonly<{ key: string; value: ParsedJsonValue }>;

function rejectFrame(reason: PttFrameRejection): PttControlFrameParseResult {
  return Object.freeze({ ok: false, reason });
}

const SIMPLE_JSON_ESCAPES = new Map<string, string>([
  ['"', '"'],
  ["\\", "\\"],
  ["/", "/"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

function jsonDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function jsonHexValue(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  return -1;
}

class PttJsonParser {
  private position = 0;

  constructor(private readonly text: string) {}

  parseDocument(): ParsedJsonValue {
    this.skipWhitespace();
    const root = this.parseValue(0);
    this.skipWhitespace();
    if (this.position !== this.text.length) this.fail();
    return root;
  }

  private fail(): never {
    throw new Error("ptt_control_invalid_json");
  }

  private skipWhitespace(): void {
    while (true) {
      const code = this.text.charCodeAt(this.position);
      if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return;
      this.position += 1;
    }
  }

  private skipDigits(): void {
    while (jsonDigit(this.text.charCodeAt(this.position))) this.position += 1;
  }

  private readHex4(): number {
    if (this.position + 4 > this.text.length) this.fail();
    let unit = 0;
    for (let index = 0; index < 4; index += 1) {
      const digit = jsonHexValue(this.text.charCodeAt(this.position + index));
      if (digit < 0) this.fail();
      unit = (unit << 4) | digit;
    }
    this.position += 4;
    return unit;
  }

  private parseString(): string {
    this.position += 1;
    let result = "";
    for (;;) {
      if (this.position >= this.text.length) this.fail();
      const code = this.text.charCodeAt(this.position);
      if (code === 0x22) {
        this.position += 1;
        return result;
      }
      if (code === 0x5c) {
        result += this.parseEscape();
        continue;
      }
      if (code < 0x20) this.fail();
      result += this.text[this.position]!;
      this.position += 1;
    }
  }

  private parseEscape(): string {
    this.position += 1;
    if (this.position >= this.text.length) this.fail();
    const escape = this.text[this.position]!;
    this.position += 1;
    const mapped = SIMPLE_JSON_ESCAPES.get(escape);
    if (mapped !== undefined) return mapped;
    if (escape !== "u") this.fail();
    const unit = this.readHex4();
    if (unit >= 0xdc00 && unit <= 0xdfff) this.fail();
    if (unit < 0xd800 || unit > 0xdbff) return String.fromCharCode(unit);
    if (this.text.slice(this.position, this.position + 2) !== "\\u") this.fail();
    this.position += 2;
    const low = this.readHex4();
    if (low < 0xdc00 || low > 0xdfff) this.fail();
    return String.fromCharCode(unit, low);
  }

  private consumeIntegerDigits(): void {
    const first = this.text[this.position];
    if (first === "0") {
      this.position += 1;
      return;
    }
    if (first === undefined || first < "1" || first > "9") this.fail();
    this.position += 1;
    this.skipDigits();
  }

  private consumeFraction(): boolean {
    if (this.text[this.position] !== ".") return false;
    this.position += 1;
    if (!jsonDigit(this.text.charCodeAt(this.position))) this.fail();
    this.skipDigits();
    return true;
  }

  private consumeExponent(): boolean {
    const marker = this.text[this.position];
    if (marker !== "e" && marker !== "E") return false;
    this.position += 1;
    const sign = this.text[this.position];
    if (sign === "+" || sign === "-") this.position += 1;
    if (!jsonDigit(this.text.charCodeAt(this.position))) this.fail();
    this.skipDigits();
    return true;
  }

  private parseNumber(): ParsedNumber {
    const numberStart = this.position;
    const negative = this.text[this.position] === "-";
    if (negative) this.position += 1;
    const digitsStart = this.position;
    this.consumeIntegerDigits();
    const hasFraction = this.consumeFraction();
    const hasExponent = this.consumeExponent();
    if (hasFraction || hasExponent) {
      if (!Number.isFinite(Number(this.text.slice(numberStart, this.position)))) this.fail();
      return { kind: "float" };
    }
    return {
      kind: "integer",
      negative,
      magnitude: BigInt(this.text.slice(digitsStart, this.position)),
    };
  }

  private parseArray(depth: number): ParsedJsonValue {
    if (depth > MAX_JSON_DEPTH) this.fail();
    this.position += 1;
    this.skipWhitespace();
    if (this.text[this.position] === "]") {
      this.position += 1;
      return { kind: "array" };
    }
    for (;;) {
      this.parseValue(depth + 1);
      this.skipWhitespace();
      if (this.text[this.position] === "]") {
        this.position += 1;
        return { kind: "array" };
      }
      if (this.text[this.position] !== ",") this.fail();
      this.position += 1;
    }
  }

  private parseObject(depth: number): ParsedJsonValue {
    if (depth > MAX_JSON_DEPTH) this.fail();
    this.position += 1;
    this.skipWhitespace();
    const entries: ParsedJsonEntry[] = [];
    if (this.text[this.position] === "}") {
      this.position += 1;
      return { kind: "object", entries };
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.position] !== '"') this.fail();
      const key = this.parseString();
      this.skipWhitespace();
      if (this.text[this.position] !== ":") this.fail();
      this.position += 1;
      entries.push({ key, value: this.parseValue(depth + 1) });
      this.skipWhitespace();
      if (this.text[this.position] === "}") {
        this.position += 1;
        return { kind: "object", entries };
      }
      if (this.text[this.position] !== ",") this.fail();
      this.position += 1;
    }
  }

  private parseValue(depth: number): ParsedJsonValue {
    if (depth > MAX_JSON_DEPTH) this.fail();
    this.skipWhitespace();
    const character = this.text[this.position];
    if (character === '"') return { kind: "string", value: this.parseString() };
    if (character === "{") return this.parseObject(depth);
    if (character === "[") return this.parseArray(depth);
    if (character === "-" || (character !== undefined && character >= "0" && character <= "9")) {
      return { kind: "number", value: this.parseNumber() };
    }
    if (this.text.startsWith("true", this.position)) {
      this.position += 4;
      return { kind: "boolean", value: true };
    }
    if (this.text.startsWith("false", this.position)) {
      this.position += 5;
      return { kind: "boolean", value: false };
    }
    if (this.text.startsWith("null", this.position)) {
      this.position += 4;
      return { kind: "null" };
    }
    return this.fail();
  }
}

function parseJsonDocument(text: string): ParsedJsonValue {
  return new PttJsonParser(text).parseDocument();
}

function parsedString(value: ParsedJsonValue): string | undefined {
  return value.kind === "string" ? value.value : undefined;
}

function parsedBoolean(value: ParsedJsonValue): boolean | undefined {
  return value.kind === "boolean" ? value.value : undefined;
}

function parsedI64(value: ParsedJsonValue): bigint | undefined {
  if (value.kind !== "number" || value.value.kind !== "integer") return undefined;
  const signed = value.value.negative ? -value.value.magnitude : value.value.magnitude;
  if (signed < MIN_I64 || signed > MAX_I64) return undefined;
  return signed;
}

function parsedU64(value: ParsedJsonValue): bigint | undefined {
  if (value.kind !== "number" || value.value.kind !== "integer") return undefined;
  if (value.value.negative) return undefined;
  if (value.value.magnitude > MAX_U64) return undefined;
  return value.value.magnitude;
}

function validateParsedFrame(document: ParsedJsonValue): PttControlFrameParseResult {
  if (document.kind !== "object") return rejectFrame("wrong_shape");
  const entries = document.entries;
  if (entries.length < 3) return rejectFrame("wrong_shape");
  const schemaEntry = entries[0]!;
  const versionEntry = entries[1]!;
  const typeEntry = entries[2]!;
  const tail = entries.slice(3);
  if (schemaEntry.key !== "schema") return rejectFrame("wrong_shape");
  if (schemaEntry.value.kind !== "string" || schemaEntry.value.value !== PTT_CONTROL_FRAME_SCHEMA) {
    return rejectFrame("schema_mismatch");
  }
  if (versionEntry.key !== "protocolVersion" || typeEntry.key !== "type") return rejectFrame("wrong_shape");
  if (parsedI64(versionEntry.value) !== 1n) return rejectFrame("protocol_version_unsupported");
  const frameType = parsedString(typeEntry.value);
  if (frameType === undefined) return rejectFrame("wrong_shape");
  if (frameType === "ptt_start" || frameType === "ptt_stop") {
    return validateTriggeredTail(frameType, tail);
  }
  if (frameType === "typing_state") return validateTypingTail(tail);
  return rejectFrame("frame_type_unsupported");
}

function validateTriggeredTail(
  frameType: "ptt_start" | "ptt_stop",
  tail: readonly ParsedJsonEntry[],
): PttControlFrameParseResult {
  if (tail.length !== 1) return rejectFrame("wrong_shape");
  const triggeredEntry = tail[0]!;
  if (triggeredEntry.key !== "triggeredAtMs") return rejectFrame("wrong_shape");
  const triggeredAtMs = parsedU64(triggeredEntry.value);
  if (triggeredAtMs === undefined) return rejectFrame("field_invalid");
  return Object.freeze({
    ok: true,
    frame: Object.freeze({
      schema: PTT_CONTROL_FRAME_SCHEMA,
      protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
      type: frameType,
      triggeredAtMs: Number(triggeredAtMs),
    }),
  });
}

function validateTypingTail(tail: readonly ParsedJsonEntry[]): PttControlFrameParseResult {
  if (tail.length !== 2) return rejectFrame("wrong_shape");
  const focusedEntry = tail[0]!;
  const heartbeatEntry = tail[1]!;
  if (focusedEntry.key !== "webEditingFocused" || heartbeatEntry.key !== "heartbeatAtMs") {
    return rejectFrame("wrong_shape");
  }
  const webEditingFocused = parsedBoolean(focusedEntry.value);
  if (webEditingFocused === undefined) return rejectFrame("field_invalid");
  const heartbeatAtMs = parsedU64(heartbeatEntry.value);
  if (heartbeatAtMs === undefined) return rejectFrame("field_invalid");
  return Object.freeze({
    ok: true,
    frame: Object.freeze({
      schema: PTT_CONTROL_FRAME_SCHEMA,
      protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
      type: "typing_state",
      webEditingFocused,
      heartbeatAtMs: Number(heartbeatAtMs),
    }),
  });
}

export function parsePttControlFrame(raw: Buffer | string): PttControlFrameParseResult {
  const frame = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
  if (frame.length < 3 || frame.length > MAX_PTT_FRAME_BYTES) return rejectFrame("frame_size");
  if (frame[frame.length - 1] !== 10) return rejectFrame("missing_terminator");
  const body = frame.subarray(0, frame.length - 1);
  if (body.includes(10)) return rejectFrame("embedded_lf");
  if (frame[0] === 0xef && frame[1] === 0xbb && frame[2] === 0xbf) return rejectFrame("bom");
  if (body.some((byte) => byte === 0 || byte === 13)) return rejectFrame("control_character");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    return rejectFrame("invalid_utf8");
  }
  let document: ParsedJsonValue;
  try {
    document = parseJsonDocument(text);
  } catch {
    return rejectFrame("invalid_json");
  }
  return validateParsedFrame(document);
}

function formatPttU64(value: number): string {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error("ptt_control_timestamp_invalid");
  }
  const exact = BigInt(value);
  if (exact < 0n || exact > MAX_U64) throw new Error("ptt_control_timestamp_invalid");
  return exact.toString();
}

export function encodePttControlFrame(frame: PttControlFrame): Buffer {
  if (frame.schema !== PTT_CONTROL_FRAME_SCHEMA || frame.protocolVersion !== PTT_CONTROL_PROTOCOL_VERSION) {
    throw new Error("ptt_control_frame_invalid");
  }
  let wire: string;
  if (frame.type === "ptt_start" || frame.type === "ptt_stop") {
    wire = `{"schema":"${PTT_CONTROL_FRAME_SCHEMA}","protocolVersion":${PTT_CONTROL_PROTOCOL_VERSION},"type":"${frame.type}","triggeredAtMs":${formatPttU64(frame.triggeredAtMs)}}\n`;
  } else {
    if (typeof frame.webEditingFocused !== "boolean") throw new Error("ptt_control_frame_invalid");
    wire = `{"schema":"${PTT_CONTROL_FRAME_SCHEMA}","protocolVersion":${PTT_CONTROL_PROTOCOL_VERSION},"type":"typing_state","webEditingFocused":${frame.webEditingFocused},"heartbeatAtMs":${formatPttU64(frame.heartbeatAtMs)}}\n`;
  }
  const bytes = Buffer.from(wire, "utf8");
  if (bytes.length > MAX_PTT_FRAME_BYTES) throw new Error("ptt_control_frame_oversize");
  const parsed = parsePttControlFrame(bytes);
  if (!parsed.ok) throw new Error(`ptt_control_frame_invalid:${parsed.reason}`);
  return bytes;
}

export type DesktopPttControlArbiterRejection =
  | "ptt_already_active"
  | "suppressed_web_editing"
  | "suppressed_typing_cooldown"
  | "ignored_not_active"
  | "start_rejected";

export type DesktopPttControlArbiterOutcome =
  | Readonly<{ accepted: true; type: "ptt_start"; triggeredAtMs: number }>
  | Readonly<{
      accepted: false;
      type: "ptt_start";
      reason: DesktopPttControlArbiterRejection;
      triggeredAtMs: number;
    }>
  | Readonly<{ accepted: true; type: "ptt_stop"; triggeredAtMs: number }>
  | Readonly<{
      accepted: false;
      type: "ptt_stop";
      reason: "ignored_not_active";
      triggeredAtMs: number;
    }>
  | Readonly<{
      accepted: true;
      type: "typing_state";
      webEditingFocused: boolean;
      heartbeatAtMs: number;
    }>;

export type DesktopPttControlArbiterState = Readonly<{
  active: boolean;
  webEditingFocused: boolean;
  lastHeartbeatAtMs: number | undefined;
}>;

export type DesktopPttControlArbiterOptions = Readonly<{
  onStart?: (event: Readonly<{ triggeredAtMs: number }>) => boolean | void | Promise<boolean | void>;
  onStop?: (event: Readonly<{ triggeredAtMs: number }>) => void | Promise<void>;
  onTypingState?: (event: Readonly<{ webEditingFocused: boolean; heartbeatAtMs: number }>) => void | Promise<void>;
  now?: () => number;
}>;

export type DesktopPttControlArbiter = Readonly<{
  handleFrame(frame: PttControlFrame): Promise<DesktopPttControlArbiterOutcome>;
  state(): DesktopPttControlArbiterState;
}>;

function typingSuppressionReason(
  active: boolean,
  webEditingFocused: boolean,
  lastHeartbeatAtMs: number | undefined,
  nowMs: number,
): DesktopPttControlArbiterRejection | undefined {
  if (active) return "ptt_already_active";
  if (lastHeartbeatAtMs === undefined) return undefined;
  const age = nowMs - lastHeartbeatAtMs;
  if (age >= PTT_TYPING_COOLDOWN_MS) return undefined;
  return webEditingFocused ? "suppressed_web_editing" : "suppressed_typing_cooldown";
}

export function createDesktopPttControlArbiter(options: DesktopPttControlArbiterOptions): DesktopPttControlArbiter {
  const now = options.now ?? (() => Date.now());
  let active = false;
  let webEditingFocused = false;
  let lastHeartbeatAtMs: number | undefined;
  let tail: Promise<void> = Promise.resolve();

  const handleFrame = (frame: PttControlFrame): Promise<DesktopPttControlArbiterOutcome> => {
    const operation = tail.then(async (): Promise<DesktopPttControlArbiterOutcome> => {
      if (frame.type === "ptt_start") {
        const rejection = typingSuppressionReason(active, webEditingFocused, lastHeartbeatAtMs, now());
        if (rejection !== undefined) {
          return Object.freeze({
            accepted: false,
            type: "ptt_start",
            reason: rejection,
            triggeredAtMs: frame.triggeredAtMs,
          });
        }
        active = true;
        let accepted: boolean | void;
        try {
          accepted = await options.onStart?.({ triggeredAtMs: frame.triggeredAtMs });
        } catch (error) {
          active = false;
          throw error;
        }
        if (accepted === false) {
          active = false;
          return Object.freeze({
            accepted: false,
            type: "ptt_start",
            reason: "start_rejected",
            triggeredAtMs: frame.triggeredAtMs,
          });
        }
        return Object.freeze({ accepted: true, type: "ptt_start", triggeredAtMs: frame.triggeredAtMs });
      }
      if (frame.type === "ptt_stop") {
        if (!active) {
          return Object.freeze({
            accepted: false,
            type: "ptt_stop",
            reason: "ignored_not_active",
            triggeredAtMs: frame.triggeredAtMs,
          });
        }
        active = false;
        await options.onStop?.({ triggeredAtMs: frame.triggeredAtMs });
        return Object.freeze({ accepted: true, type: "ptt_stop", triggeredAtMs: frame.triggeredAtMs });
      }
      webEditingFocused = frame.webEditingFocused;
      lastHeartbeatAtMs = frame.heartbeatAtMs;
      await options.onTypingState?.({
        webEditingFocused: frame.webEditingFocused,
        heartbeatAtMs: frame.heartbeatAtMs,
      });
      return Object.freeze({
        accepted: true,
        type: "typing_state",
        webEditingFocused: frame.webEditingFocused,
        heartbeatAtMs: frame.heartbeatAtMs,
      });
    });
    tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  };

  return Object.freeze({
    handleFrame,
    state: () =>
      Object.freeze({
        active,
        webEditingFocused,
        lastHeartbeatAtMs,
      }),
  });
}

export function createDesktopPttControlPipePath(randomHex: string = randomBytes(16).toString("hex")): string {
  if (!PIPE_ENTROPY_PATTERN.test(randomHex)) {
    throw new Error("desktop_ptt_control_pipe_entropy_invalid");
  }
  const pipePath = `${DESKTOP_PTT_CONTROL_PIPE_PREFIX}${randomHex}`;
  if (!CONTROL_PIPE_PATTERN.test(pipePath)) {
    throw new Error("desktop_ptt_control_pipe_path_invalid");
  }
  return pipePath;
}

export type DesktopPttControlFrameHandler = Readonly<{
  handleFrame(frame: PttControlFrame): Promise<DesktopPttControlArbiterOutcome> | DesktopPttControlArbiterOutcome;
}>;

export type DesktopPttControlPipeServerOptions = Readonly<{
  arbiter: DesktopPttControlFrameHandler;
  pipePath?: string;
  idleTimeoutMs?: number;
  frameTimeoutMs?: number;
}>;

export type DesktopPttControlPipeServer = Readonly<{
  pipePath: string;
  close(): Promise<void>;
}>;

export async function startDesktopPttControlPipeServer(
  options: DesktopPttControlPipeServerOptions,
): Promise<DesktopPttControlPipeServer> {
  if (typeof options.arbiter !== "object" || typeof options.arbiter.handleFrame !== "function") {
    throw new Error("desktop_ptt_control_arbiter_invalid");
  }
  const pipePath = options.pipePath ?? createDesktopPttControlPipePath();
  if (typeof pipePath !== "string" || !CONTROL_PIPE_PATTERN.test(pipePath)) {
    throw new Error("desktop_ptt_control_pipe_path_invalid");
  }
  const idleTimeoutMs = options.idleTimeoutMs ?? DESKTOP_PTT_CONTROL_IDLE_TIMEOUT_MS;
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 1) {
    throw new Error("desktop_ptt_control_idle_timeout_invalid");
  }
  const frameTimeoutMs = options.frameTimeoutMs ?? DESKTOP_PTT_CONTROL_FRAME_TIMEOUT_MS;
  if (!Number.isSafeInteger(frameTimeoutMs) || frameTimeoutMs < 1) {
    throw new Error("desktop_ptt_control_frame_timeout_invalid");
  }
  const arbiter = options.arbiter;
  const sockets = new Set<Socket>();
  const pending = new Set<Promise<void>>();
  let closing = false;

  const trackArbiterOperation = (frame: PttControlFrame, socket: Socket): void => {
    let operation: Promise<unknown>;
    try {
      operation = Promise.resolve(arbiter.handleFrame(frame));
    } catch (error) {
      operation = Promise.reject(error);
    }
    const tracked = operation.then(
      () => undefined,
      () => {
        socket.destroy();
        return undefined;
      },
    );
    pending.add(tracked);
    void tracked.then(() => {
      pending.delete(tracked);
    });
  };

  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    if (closing) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    let buffer: Buffer = Buffer.alloc(0);
    let frameTimer: ReturnType<typeof setTimeout> | undefined;
    let rejected = false;
    const clearFrameTimer = (): void => {
      if (frameTimer !== undefined) {
        clearTimeout(frameTimer);
        frameTimer = undefined;
      }
    };
    const armFrameTimer = (): void => {
      if (frameTimer !== undefined) return;
      frameTimer = setTimeout(() => {
        frameTimer = undefined;
        socket.destroy();
      }, frameTimeoutMs);
      frameTimer.unref();
    };
    const rejectSocket = (): void => {
      rejected = true;
      buffer = Buffer.alloc(0);
      clearFrameTimer();
      socket.destroy();
    };
    socket.setTimeout(idleTimeoutMs, () => {
      socket.destroy();
    });
    socket.on("close", () => {
      sockets.delete(socket);
      clearFrameTimer();
    });
    socket.on("error", () => undefined);
    socket.on("end", () => {
      if (rejected) return;
      clearFrameTimer();
      if (buffer.length > 0) {
        buffer = Buffer.alloc(0);
        socket.destroy();
        return;
      }
      socket.end();
    });
    const drainFrames = (): void => {
      for (;;) {
        if (buffer.length === 0) {
          clearFrameTimer();
          return;
        }
        const newline = buffer.indexOf(10);
        if (newline < 0) {
          if (buffer.length >= MAX_PTT_FRAME_BYTES) {
            rejectSocket();
            return;
          }
          armFrameTimer();
          return;
        }
        if (newline + 1 > MAX_PTT_FRAME_BYTES) {
          rejectSocket();
          return;
        }
        const frameBytes = buffer.subarray(0, newline + 1);
        buffer = buffer.subarray(newline + 1);
        const parsed = parsePttControlFrame(frameBytes);
        if (!parsed.ok) {
          rejectSocket();
          return;
        }
        trackArbiterOperation(parsed.frame, socket);
        clearFrameTimer();
      }
    };
    socket.on("data", (chunk: Buffer) => {
      if (rejected || closing) return;
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      drainFrames();
    });
  });
  server.on("error", () => undefined);

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      rejectListen(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(pipePath);
  });

  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    pipePath,
    close: () =>
      (closePromise ??= (async () => {
        closing = true;
        await new Promise<void>((resolveClose) => {
          if (!server.listening) {
            resolveClose();
            return;
          }
          server.close(() => resolveClose());
          for (const socket of sockets) socket.destroy();
        });
        while (pending.size > 0) await Promise.all([...pending]);
      })()),
  });
}

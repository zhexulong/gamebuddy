import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { win32 } from "node:path";

import { parseStrictJson } from "./strict-json-reader.js";
import { resolveWindowsNativeHelperExecutable, WindowsNativeHelperClient } from "./windows-native-helper-client.js";

export const DESKTOP_BOOTSTRAP_RENEWAL_REQUEST_SCHEMA = "gamebuddy-desktop-bootstrap-renewal/v1";
export const DESKTOP_BOOTSTRAP_RENEWAL_RESPONSE_SCHEMA = "gamebuddy-desktop-bootstrap-renewal-response/v1";
export const DESKTOP_HOST_DISCOVERY_SCHEMA = "gamebuddy-desktop-host-discovery/v1";
export const DESKTOP_HOST_DISCOVERY_FILE = "host-discovery.json";
export const DESKTOP_HOST_DISCOVERY_PROTOCOL_VERSION = 1;
export const DESKTOP_HOST_DISCOVERY_TTL_MS = 30_000;
export const DESKTOP_BOOTSTRAP_RENEWAL_HEARTBEAT_MS = 10_000;
export const DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES = 2_048;
export const DESKTOP_BOOTSTRAP_RENEWAL_RATE_LIMIT_MS = 1_000;
export const DESKTOP_BOOTSTRAP_RENEWAL_PIPE_PREFIX = "\\\\.\\pipe\\gamebuddy-renewal-";
export const DESKTOP_HOST_DISCOVERY_KEYS = Object.freeze([
  "schema",
  "owner",
  "root",
  "pid",
  "creationTime",
  "executablePath",
  "port",
  "launchGeneration",
  "protocolVersion",
  "handoffControlPipe",
  "recordedAtUnixMs",
] as const);

const MAX_U64 = 18_446_744_073_709_551_615n;
const RENEWAL_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const RENEWAL_REFUSAL_CODE_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
const RENEWAL_BOOTSTRAP_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const DISCOVERY_IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CONTROL_PIPE_PATTERN = /^\\\\\.\\pipe\\[A-Za-z0-9._-]{1,200}$/;
const RENEWAL_LAUNCH_URL_PATTERN =
  /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/#profile=composed-reference-game&boot=([A-Za-z0-9_-]{22,128})$/;
const REQUEST_TIMEOUT_MS = 5_000;

export const DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES = Object.freeze({
  frameOversize: "renewal_frame_oversize",
  frameMissingTerminator: "renewal_frame_missing_terminator",
  frameEmbeddedLf: "renewal_frame_embedded_lf",
  frameTrailingData: "renewal_frame_trailing_data",
  frameControlCharacter: "renewal_frame_control_character",
  frameBom: "renewal_frame_bom",
  frameInvalidUtf8: "renewal_frame_invalid_utf8",
  frameInvalidJson: "renewal_frame_invalid_json",
  frameTimeout: "renewal_frame_timeout",
  requestShapeInvalid: "renewal_request_shape_invalid",
  schemaMismatch: "renewal_schema_mismatch",
  protocolVersionUnsupported: "renewal_protocol_version_unsupported",
  requestIdInvalid: "renewal_request_id_invalid",
  busy: "renewal_busy",
  rateLimited: "renewal_rate_limited",
  closing: "renewal_closing",
  tokenUnavailable: "renewal_token_unavailable",
  tokenInvalid: "renewal_token_invalid",
  refusedInvalid: "renewal_refused_invalid",
});

export type DesktopBootstrapRenewalBootstrapTokenIssuer = (options?: Readonly<{ ttlMs?: number }>) => string;

export type DesktopBootstrapRenewalOptions = Readonly<{
  operationalRoot: string;
  dataRoot: string;
  executablePath: string;
  launchGeneration: string;
  launchUrl: string;
  issueRenewalBootstrapToken: DesktopBootstrapRenewalBootstrapTokenIssuer;
  heartbeatIntervalMs?: number;
  rateLimitMs?: number;
}>;

export type DesktopBootstrapRenewal = Readonly<{
  pipePath: string;
  discoveryPath: string;
  close(): Promise<void>;
}>;

export type DesktopHostDiscoveryRecordInput = Readonly<{
  root: string;
  pid: number;
  creationTime: string;
  executablePath: string;
  port: number;
  launchGeneration: string;
  handoffControlPipe: string;
  recordedAtUnixMs: number;
}>;

export type DesktopBootstrapRenewalRequestParseResult =
  | Readonly<{ ok: true; requestId: string }>
  | Readonly<{ ok: false; requestId: string; code: string }>;

export type DesktopBootstrapRenewalLaunchOrigin = Readonly<{
  origin: string;
  port: number;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isAbsoluteWindowsPath(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 32 * 1024 &&
    value.trim() === value &&
    !value.includes("\u0000") &&
    win32.isAbsolute(value)
  );
}

export function createDesktopBootstrapRenewalPipePath(randomHex: string = randomBytes(16).toString("hex")): string {
  if (!/^[a-f0-9]{16,64}$/.test(randomHex)) {
    throw new Error("desktop_bootstrap_renewal_pipe_entropy_invalid");
  }
  const pipePath = `${DESKTOP_BOOTSTRAP_RENEWAL_PIPE_PREFIX}${randomHex}`;
  if (!CONTROL_PIPE_PATTERN.test(pipePath)) {
    throw new Error("desktop_bootstrap_renewal_pipe_path_invalid");
  }
  return pipePath;
}

export function parseDesktopBootstrapRenewalLaunchOrigin(
  launchUrl: string,
): DesktopBootstrapRenewalLaunchOrigin | undefined {
  if (typeof launchUrl !== "string" || launchUrl.length === 0 || launchUrl.length > 2_048) {
    return undefined;
  }
  const match = RENEWAL_LAUNCH_URL_PATTERN.exec(launchUrl);
  if (match === null) return undefined;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || port === 80) return undefined;
  return Object.freeze({ origin: `http://127.0.0.1:${port}`, port });
}

function validateDiscoveryRecordInput(input: DesktopHostDiscoveryRecordInput): void {
  if (!isAbsoluteWindowsPath(input.root)) throw new Error("desktop_host_discovery_root_invalid");
  if (!isAbsoluteWindowsPath(input.executablePath)) {
    throw new Error("desktop_host_discovery_executable_path_invalid");
  }
  if (!Number.isInteger(input.pid) || input.pid < 1 || input.pid > 0xffff_ffff) {
    throw new Error("desktop_host_discovery_pid_invalid");
  }
  if (!/^[1-9][0-9]{0,19}$/.test(input.creationTime)) {
    throw new Error("desktop_host_discovery_creation_time_invalid");
  }
  const creationTime = BigInt(input.creationTime);
  if (creationTime <= 0n || creationTime > MAX_U64) {
    throw new Error("desktop_host_discovery_creation_time_invalid");
  }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535) {
    throw new Error("desktop_host_discovery_port_invalid");
  }
  if (!DISCOVERY_IDENTIFIER_PATTERN.test(input.launchGeneration)) {
    throw new Error("desktop_host_discovery_launch_generation_invalid");
  }
  if (!CONTROL_PIPE_PATTERN.test(input.handoffControlPipe)) {
    throw new Error("desktop_host_discovery_handoff_control_pipe_invalid");
  }
  if (
    !Number.isSafeInteger(input.recordedAtUnixMs) ||
    input.recordedAtUnixMs < 0 ||
    input.recordedAtUnixMs > 0xffff_ffff_ffff_ffff
  ) {
    throw new Error("desktop_host_discovery_recorded_at_invalid");
  }
}

export function buildDesktopHostDiscoveryRecord(input: DesktopHostDiscoveryRecordInput): string {
  validateDiscoveryRecordInput(input);
  return `{"schema":"${DESKTOP_HOST_DISCOVERY_SCHEMA}","owner":"spawned","root":${JSON.stringify(input.root)},"pid":${input.pid},"creationTime":${input.creationTime},"executablePath":${JSON.stringify(input.executablePath)},"port":${input.port},"launchGeneration":${JSON.stringify(input.launchGeneration)},"protocolVersion":${DESKTOP_HOST_DISCOVERY_PROTOCOL_VERSION},"handoffControlPipe":${JSON.stringify(input.handoffControlPipe)},"recordedAtUnixMs":${input.recordedAtUnixMs}}\n`;
}

function echoRequestId(value: Record<string, unknown>): string {
  const candidate = value.requestId;
  return typeof candidate === "string" && candidate.length <= 64 ? candidate : "";
}

function decodeRenewalFrame(
  bytes: Uint8Array,
): Readonly<{ ok: true; text: string }> | Readonly<{ ok: false; code: string }> {
  if (bytes.length > DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES) {
    return { ok: false, code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameOversize };
  }
  if (bytes.length === 0) {
    return { ok: false, code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameMissingTerminator };
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { ok: false, code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameBom };
  }
  if (bytes.some((byte) => byte === 0 || byte === 13)) {
    return { ok: false, code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameControlCharacter };
  }
  if (bytes[bytes.length - 1] !== 10) {
    return { ok: false, code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameMissingTerminator };
  }
  if (bytes.subarray(0, bytes.length - 1).includes(10)) {
    return { ok: false, code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameEmbeddedLf };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, -1));
  } catch {
    return { ok: false, code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameInvalidUtf8 };
  }
  return { ok: true, text };
}

export function parseDesktopBootstrapRenewalRequestFrame(bytes: Uint8Array): DesktopBootstrapRenewalRequestParseResult {
  const decoded = decodeRenewalFrame(bytes);
  if (!decoded.ok) return { ok: false, requestId: "", code: decoded.code };
  let value: unknown;
  try {
    value = parseStrictJson(decoded.text);
  } catch {
    return {
      ok: false,
      requestId: "",
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameInvalidJson,
    };
  }
  if (!isRecord(value)) {
    return {
      ok: false,
      requestId: "",
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestShapeInvalid,
    };
  }
  const requestIdEcho = echoRequestId(value);
  const keys = Object.keys(value);
  if (keys.length !== 3 || keys[0] !== "schema" || keys[1] !== "protocolVersion" || keys[2] !== "requestId") {
    return {
      ok: false,
      requestId: requestIdEcho,
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestShapeInvalid,
    };
  }
  if (value.schema !== DESKTOP_BOOTSTRAP_RENEWAL_REQUEST_SCHEMA) {
    return {
      ok: false,
      requestId: requestIdEcho,
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.schemaMismatch,
    };
  }
  if (value.protocolVersion !== 1) {
    return {
      ok: false,
      requestId: requestIdEcho,
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.protocolVersionUnsupported,
    };
  }
  if (typeof value.requestId !== "string" || !RENEWAL_REQUEST_ID_PATTERN.test(value.requestId)) {
    return {
      ok: false,
      requestId: requestIdEcho,
      code: DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.requestIdInvalid,
    };
  }
  return { ok: true, requestId: value.requestId };
}

export function composeDesktopBootstrapRenewalAcceptedFrame(requestId: string, launchUrl: string): Buffer {
  if (!RENEWAL_REQUEST_ID_PATTERN.test(requestId)) {
    throw new Error("renewal_request_id_invalid");
  }
  if (
    typeof launchUrl !== "string" ||
    launchUrl.length === 0 ||
    launchUrl.length > 1_024 ||
    parseDesktopBootstrapRenewalLaunchOrigin(launchUrl) === undefined
  ) {
    throw new Error("renewal_launch_url_invalid");
  }
  const frame = Buffer.from(
    `${JSON.stringify({
      schema: DESKTOP_BOOTSTRAP_RENEWAL_RESPONSE_SCHEMA,
      protocolVersion: 1,
      requestId,
      status: "accepted",
      launchUrl,
    })}\n`,
    "utf8",
  );
  if (frame.length > DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES) {
    throw new Error("renewal_response_oversize");
  }
  return frame;
}

export function composeDesktopBootstrapRenewalRefusedFrame(requestId: string, code: string): Buffer {
  const safeRequestId = typeof requestId === "string" && requestId.length <= 64 ? requestId : "";
  const safeCode = RENEWAL_REFUSAL_CODE_PATTERN.test(code)
    ? code
    : DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.refusedInvalid;
  return Buffer.from(
    `${JSON.stringify({
      schema: DESKTOP_BOOTSTRAP_RENEWAL_RESPONSE_SCHEMA,
      protocolVersion: 1,
      requestId: safeRequestId,
      status: "refused",
      code: safeCode,
    })}\n`,
    "utf8",
  );
}

export async function verifyDesktopBootstrapRenewalCreationTime(pid: number = process.pid): Promise<string> {
  let helperPath: string | undefined;
  try {
    helperPath = resolveWindowsNativeHelperExecutable(process.env, import.meta.url);
  } catch {
    throw new Error("desktop_bootstrap_renewal_creation_time_unavailable");
  }
  if (helperPath === undefined) {
    throw new Error("desktop_bootstrap_renewal_creation_time_unavailable");
  }
  try {
    const verification = await new WindowsNativeHelperClient(helperPath).verifyPid({ pid });
    if (verification.creationFileTime <= 0n || verification.creationFileTime > MAX_U64) {
      throw new Error("desktop_bootstrap_renewal_creation_time_invalid");
    }
    return verification.creationFileTime.toString();
  } catch {
    throw new Error("desktop_bootstrap_renewal_creation_time_unavailable");
  }
}

type RenewalServerState = {
  closing: boolean;
  inFlight: boolean;
  lastIssuedAtMs: number | undefined;
  sockets: Set<Socket>;
};

function issueRenewalResponseFrame(
  state: RenewalServerState,
  options: DesktopBootstrapRenewalOptions,
  launchOrigin: DesktopBootstrapRenewalLaunchOrigin,
  rateLimitMs: number,
  requestId: string,
): Readonly<{ frame: Buffer; release?: () => void }> {
  if (state.closing) {
    return {
      frame: composeDesktopBootstrapRenewalRefusedFrame(requestId, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.closing),
    };
  }
  if (state.inFlight) {
    return {
      frame: composeDesktopBootstrapRenewalRefusedFrame(requestId, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.busy),
    };
  }
  const now = Date.now();
  if (rateLimitMs > 0 && state.lastIssuedAtMs !== undefined && now - state.lastIssuedAtMs < rateLimitMs) {
    return {
      frame: composeDesktopBootstrapRenewalRefusedFrame(requestId, DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.rateLimited),
    };
  }
  state.inFlight = true;
  let token: string;
  try {
    token = options.issueRenewalBootstrapToken();
  } catch {
    state.inFlight = false;
    return {
      frame: composeDesktopBootstrapRenewalRefusedFrame(
        requestId,
        DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.tokenUnavailable,
      ),
    };
  }
  if (typeof token !== "string" || !RENEWAL_BOOTSTRAP_TOKEN_PATTERN.test(token)) {
    state.inFlight = false;
    return {
      frame: composeDesktopBootstrapRenewalRefusedFrame(
        requestId,
        DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.tokenInvalid,
      ),
    };
  }
  const launchUrl = `${launchOrigin.origin}/#profile=composed-reference-game&boot=${token}`;
  state.lastIssuedAtMs = now;
  try {
    return {
      frame: composeDesktopBootstrapRenewalAcceptedFrame(requestId, launchUrl),
      release: () => {
        state.inFlight = false;
      },
    };
  } catch {
    state.inFlight = false;
    return {
      frame: composeDesktopBootstrapRenewalRefusedFrame(
        requestId,
        DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.tokenInvalid,
      ),
    };
  }
}

function handleRenewalFrame(
  buffer: Buffer,
  state: RenewalServerState,
  options: DesktopBootstrapRenewalOptions,
  launchOrigin: DesktopBootstrapRenewalLaunchOrigin,
  rateLimitMs: number,
): Readonly<{ frame: Buffer; release?: () => void }> | undefined {
  const newline = buffer.indexOf(10);
  if (newline < 0) {
    return buffer.length > DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES
      ? { frame: composeDesktopBootstrapRenewalRefusedFrame("", DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameOversize) }
      : undefined;
  }
  if (newline + 1 > DESKTOP_BOOTSTRAP_RENEWAL_MAX_FRAME_BYTES) {
    return {
      frame: composeDesktopBootstrapRenewalRefusedFrame("", DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameOversize),
    };
  }
  const frame = buffer.subarray(0, newline + 1);
  const parsed = parseDesktopBootstrapRenewalRequestFrame(frame);
  if (buffer.length > newline + 1) {
    return {
      frame: composeDesktopBootstrapRenewalRefusedFrame(
        parsed.requestId,
        DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameTrailingData,
      ),
    };
  }
  if (!parsed.ok) {
    return { frame: composeDesktopBootstrapRenewalRefusedFrame(parsed.requestId, parsed.code) };
  }
  return issueRenewalResponseFrame(state, options, launchOrigin, rateLimitMs, parsed.requestId);
}

export async function startDesktopBootstrapRenewal(
  options: DesktopBootstrapRenewalOptions,
): Promise<DesktopBootstrapRenewal> {
  const launchOrigin = parseDesktopBootstrapRenewalLaunchOrigin(options.launchUrl);
  if (launchOrigin === undefined) throw new Error("desktop_bootstrap_renewal_launch_url_invalid");
  if (!isAbsoluteWindowsPath(options.operationalRoot)) {
    throw new Error("desktop_bootstrap_renewal_operational_root_invalid");
  }
  if (!isAbsoluteWindowsPath(options.dataRoot)) {
    throw new Error("desktop_bootstrap_renewal_data_root_invalid");
  }
  if (!isAbsoluteWindowsPath(options.executablePath)) {
    throw new Error("desktop_bootstrap_renewal_executable_path_invalid");
  }
  if (!DISCOVERY_IDENTIFIER_PATTERN.test(options.launchGeneration)) {
    throw new Error("desktop_bootstrap_renewal_launch_generation_invalid");
  }
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DESKTOP_BOOTSTRAP_RENEWAL_HEARTBEAT_MS;
  if (
    !Number.isInteger(heartbeatIntervalMs) ||
    heartbeatIntervalMs < 1 ||
    heartbeatIntervalMs >= DESKTOP_HOST_DISCOVERY_TTL_MS
  ) {
    throw new Error("desktop_bootstrap_renewal_heartbeat_invalid");
  }
  const rateLimitMs = options.rateLimitMs ?? DESKTOP_BOOTSTRAP_RENEWAL_RATE_LIMIT_MS;
  if (!Number.isInteger(rateLimitMs) || rateLimitMs < 0) {
    throw new Error("desktop_bootstrap_renewal_rate_limit_invalid");
  }
  const pipePath = createDesktopBootstrapRenewalPipePath();
  const discoveryPath = win32.join(options.operationalRoot, DESKTOP_HOST_DISCOVERY_FILE);
  const creationTime = await verifyDesktopBootstrapRenewalCreationTime(process.pid);
  const state: RenewalServerState = {
    closing: false,
    inFlight: false,
    lastIssuedAtMs: undefined,
    sockets: new Set<Socket>(),
  };
  let writeChain: Promise<void> = Promise.resolve();
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  const enqueueDiscoveryWrite = (): Promise<void> => {
    const operation = writeChain.then(async () => {
      if (state.closing) return;
      const record = buildDesktopHostDiscoveryRecord({
        root: options.dataRoot,
        pid: process.pid,
        creationTime,
        executablePath: options.executablePath,
        port: launchOrigin.port,
        launchGeneration: options.launchGeneration,
        handoffControlPipe: pipePath,
        recordedAtUnixMs: Date.now(),
      });
      const temporaryPath = `${discoveryPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        await writeFile(temporaryPath, record, { encoding: "utf8", flag: "wx" });
        await rename(temporaryPath, discoveryPath);
      } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    writeChain = operation.catch(() => undefined);
    return operation;
  };

  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    state.sockets.add(socket);
    let buffer: Buffer = Buffer.alloc(0);
    let responded = false;
    let pendingRelease: (() => void) | undefined;
    const release = (): void => {
      const pending = pendingRelease;
      pendingRelease = undefined;
      pending?.();
    };
    const respond = (frame: Buffer, afterWrite?: () => void): void => {
      if (responded) {
        afterWrite?.();
        return;
      }
      responded = true;
      if (afterWrite !== undefined) pendingRelease = afterWrite;
      if (socket.destroyed) {
        release();
        return;
      }
      socket.write(frame, () => {
        release();
        if (!socket.destroyed) socket.end();
      });
    };
    const respondRefused = (requestId: string, code: string): void => {
      respond(composeDesktopBootstrapRenewalRefusedFrame(requestId, code));
    };
    socket.on("close", () => {
      state.sockets.delete(socket);
      release();
    });
    socket.on("error", () => {
      // The peer disconnected; the close handler releases single-flight state.
    });
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => {
      if (!responded) {
        respondRefused("", DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameTimeout);
      } else {
        socket.destroy();
      }
    });
    socket.on("data", (chunk: Buffer) => {
      if (responded) return;
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      const outcome = handleRenewalFrame(buffer, state, options, launchOrigin, rateLimitMs);
      if (outcome === undefined) return;
      buffer = Buffer.alloc(0);
      respond(outcome.frame, outcome.release);
    });
    socket.on("end", () => {
      if (responded) return;
      if (buffer.length === 0) {
        socket.end();
        return;
      }
      respondRefused("", DESKTOP_BOOTSTRAP_RENEWAL_REFUSAL_CODES.frameMissingTerminator);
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

  const closeTransport = async (): Promise<void> => {
    await new Promise<void>((resolveClose) => {
      if (!server.listening) {
        resolveClose();
        return;
      }
      server.close(() => resolveClose());
      for (const socket of state.sockets) socket.destroy();
    });
  };

  try {
    await mkdir(options.operationalRoot, { recursive: true });
    await enqueueDiscoveryWrite();
  } catch (error) {
    state.closing = true;
    await closeTransport();
    throw error;
  }

  heartbeatTimer = setInterval(() => {
    if (state.closing) return;
    void enqueueDiscoveryWrite().catch(() => undefined);
  }, heartbeatIntervalMs);
  heartbeatTimer.unref();

  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    pipePath,
    discoveryPath,
    close: () =>
      (closePromise ??= (async () => {
        state.closing = true;
        if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
        await writeChain.catch(() => undefined);
        await closeTransport();
        await rm(discoveryPath, { force: true });
      })()),
  });
}

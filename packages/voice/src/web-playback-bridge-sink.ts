import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";

import { createBoundedUtf8NdjsonDecoder } from "@gamebuddy/voice-protocol";

import type { WebPlaybackBridgeBinding, WebPlaybackBridgeSink } from "./web-playback-mixer.js";

export const VOICE_PLAYBACK_MODE_ENV = "GAMEBUDDY_VOICE_PLAYBACK_MODE";
export const VOICE_PLAYBACK_BRIDGE_URL_ENV = "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_URL";
export const VOICE_PLAYBACK_BRIDGE_TOKEN_ENV = "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_TOKEN";
export const VOICE_PLAYBACK_WINMM_MODE = "winmm" as const;
export const VOICE_PLAYBACK_WEBVIEW2_BRIDGE_MODE = "webview2_bridge" as const;
export const VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
export const VOICE_PLAYBACK_BRIDGE_MAX_PAYLOAD_BYTES = 4_096;
const MAX_RECORD_BYTES = 16_384;
const MAX_WRITABLE_BYTES = 1_048_576;
const DEFAULT_TIMEOUT_MS = 3_000;

export type VoicePlaybackMode =
  | typeof VOICE_PLAYBACK_WINMM_MODE
  | typeof VOICE_PLAYBACK_WEBVIEW2_BRIDGE_MODE;

export function parseVoicePlaybackMode(raw: string | undefined): VoicePlaybackMode {
  if (raw === undefined || raw.length === 0) return VOICE_PLAYBACK_WINMM_MODE;
  if (raw === VOICE_PLAYBACK_WINMM_MODE) return VOICE_PLAYBACK_WINMM_MODE;
  if (raw === VOICE_PLAYBACK_WEBVIEW2_BRIDGE_MODE) return VOICE_PLAYBACK_WEBVIEW2_BRIDGE_MODE;
  throw new Error("voice_playback_mode_invalid");
}

export function parseVoicePlaybackBridgeUrl(
  raw: string,
): Readonly<{ host: "127.0.0.1"; port: number }> {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 256) {
    throw new Error("voice_playback_bridge_url_invalid");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("voice_playback_bridge_url_invalid");
  }
  if (
    parsed.protocol !== "tcp:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.pathname !== ""
  ) {
    throw new Error("voice_playback_bridge_url_invalid");
  }
  if (!/^[0-9]{1,5}$/.test(parsed.port)) throw new Error("voice_playback_bridge_url_invalid");
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("voice_playback_bridge_url_invalid");
  return Object.freeze({ host: "127.0.0.1", port });
}

export type VoicePlaybackBridgeTransport = Readonly<{
  readonly ready: boolean;
  readonly failureReason: string | undefined;
  sinkFor(binding: WebPlaybackBridgeBinding): WebPlaybackBridgeSink;
  probePcm(pcm16: Uint8Array): Promise<void>;
  close(): Promise<void>;
}>;

type PendingProbe = Readonly<{
  resolve(): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}>;

export async function createVoicePlaybackBridgeTransport(
  options: Readonly<{ url: string; token: string; timeoutMs?: number }>,
): Promise<VoicePlaybackBridgeTransport> {
  if (typeof options.token !== "string" || !VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN.test(options.token)) {
    throw new Error("voice_playback_bridge_token_invalid");
  }
  const endpoint = parseVoicePlaybackBridgeUrl(options.url);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new Error("voice_playback_bridge_timeout_invalid");
  }
  const socket = createConnection({ host: endpoint.host, port: endpoint.port });
  const decoder = createBoundedUtf8NdjsonDecoder({
    maxRecordBytes: MAX_RECORD_BYTES,
    maxBufferedBytes: MAX_RECORD_BYTES,
  });
  const pendingProbes = new Map<string, PendingProbe>();
  let ready = false;
  let closing = false;
  let failureReason: string | undefined;
  let readySettled = false;
  let resolveReady: (() => void) | undefined;
  let rejectReady: ((error: Error) => void) | undefined;
  const readyPromise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolveReady = resolvePromise;
    rejectReady = rejectPromise;
  });
  void readyPromise.catch(() => undefined);
  const handshakeTimer = setTimeout(() => {
    if (!readySettled) fail("voice_playback_bridge_handshake_timeout", true);
  }, timeoutMs);
  handshakeTimer.unref?.();

  const rejectProbes = (reason: string): void => {
    for (const pending of pendingProbes.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    pendingProbes.clear();
  };
  const fail = (reason: string, destroy: boolean): void => {
    if (failureReason === undefined) failureReason = reason;
    ready = false;
    rejectProbes(failureReason);
    if (!readySettled) {
      readySettled = true;
      clearTimeout(handshakeTimer);
      rejectReady?.(new Error(failureReason));
    }
    if (destroy && !socket.destroyed) socket.destroy();
  };
  const writeLine = (message: unknown): boolean => {
    if (!ready || closing || socket.destroyed || !socket.writable) return false;
    const line = `${JSON.stringify(message)}\n`;
    const bytes = Buffer.byteLength(line, "utf8");
    if (bytes > MAX_RECORD_BYTES || socket.writableLength + bytes > MAX_WRITABLE_BYTES) return false;
    socket.write(line);
    return true;
  };
  const handleLine = (line: string): void => {
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch {
      fail("voice_playback_bridge_frame_invalid", true);
      return;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      fail("voice_playback_bridge_frame_invalid", true);
      return;
    }
    const record = value as Record<string, unknown>;
    if (!readySettled) {
      if (record.type !== "ready" || Object.keys(record).length !== 1) {
        fail(
          record.type === "reject" && typeof record.reason === "string"
            ? `voice_playback_bridge_rejected:${record.reason}`
            : "voice_playback_bridge_handshake_rejected",
          true,
        );
        return;
      }
      readySettled = true;
      clearTimeout(handshakeTimer);
      ready = true;
      resolveReady?.();
      return;
    }
    if (record.type === "ack" && typeof record.requestId === "string") {
      const pending = pendingProbes.get(record.requestId);
      if (pending === undefined) {
        fail("voice_playback_bridge_probe_unknown", true);
        return;
      }
      pendingProbes.delete(record.requestId);
      clearTimeout(pending.timer);
      pending.resolve();
      return;
    }
    if (record.type === "reject") {
      const reason = typeof record.reason === "string" && /^[a-z0-9_]{1,64}$/.test(record.reason)
        ? record.reason
        : "rejected";
      fail(`voice_playback_bridge_rejected:${reason}`, true);
      return;
    }
    fail("voice_playback_bridge_frame_invalid", true);
  };
  socket.once("connect", () => {
    if (closing) return;
    socket.write(`${JSON.stringify({ type: "hello", token: options.token })}\n`);
  });
  socket.on("data", (chunk: Buffer) => {
    let frames: readonly string[];
    try {
      frames = decoder.push(chunk);
    } catch {
      fail("voice_playback_bridge_frame_invalid", true);
      return;
    }
    for (const line of frames) {
      if (failureReason !== undefined) return;
      handleLine(line);
    }
  });
  socket.once("error", () => {
    fail(closing ? "voice_playback_bridge_closed" : "voice_playback_bridge_socket_error", false);
  });
  socket.once("close", () => {
    clearTimeout(handshakeTimer);
    if (closing) {
      ready = false;
      rejectProbes("voice_playback_bridge_closed");
      return;
    }
    fail("voice_playback_bridge_closed", false);
  });

  try {
    await readyPromise;
  } catch (error) {
    socket.destroy();
    throw error;
  }

  const sinkFor = (binding: WebPlaybackBridgeBinding): WebPlaybackBridgeSink => {
    const { jobId, epoch } = binding;
    return Object.freeze({
      pushPcm(pcm16: Uint8Array) {
        if (
          !(pcm16 instanceof Uint8Array) ||
          pcm16.byteLength === 0 ||
          pcm16.byteLength % 2 !== 0 ||
          pcm16.byteLength > VOICE_PLAYBACK_BRIDGE_MAX_PAYLOAD_BYTES
        ) {
          return { ok: false as const, reason: "pcm_rejected" };
        }
        return writeLine({
          type: "pcm",
          speechJobId: jobId,
          playbackEpoch: epoch,
          payloadBase64: Buffer.from(pcm16).toString("base64"),
        })
          ? { ok: true as const }
          : { ok: false as const, reason: "transport_unavailable" };
      },
      end() {
        return writeLine({ type: "end", speechJobId: jobId, playbackEpoch: epoch });
      },
      cancel() {
        return writeLine({ type: "cancel", speechJobId: jobId, playbackEpoch: epoch });
      },
      dispose() {},
    });
  };
  const probePcm = async (pcm16: Uint8Array): Promise<void> => {
    if (
      !(pcm16 instanceof Uint8Array) ||
      pcm16.byteLength === 0 ||
      pcm16.byteLength % 2 !== 0 ||
      pcm16.byteLength > VOICE_PLAYBACK_BRIDGE_MAX_PAYLOAD_BYTES
    ) {
      throw new Error("voice_playback_bridge_probe_pcm_invalid");
    }
    if (failureReason !== undefined) throw new Error(failureReason);
    if (!ready) throw new Error("voice_playback_bridge_unavailable");
    const requestId = randomBytes(12).toString("hex");
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pendingProbes.delete(requestId);
        rejectPromise(new Error("voice_playback_bridge_probe_timeout"));
      }, timeoutMs);
      timer.unref?.();
      pendingProbes.set(requestId, { resolve: resolvePromise, reject: rejectPromise, timer });
      if (
        !writeLine({
          type: "probe",
          requestId,
          payloadBase64: Buffer.from(pcm16).toString("base64"),
        })
      ) {
        clearTimeout(timer);
        pendingProbes.delete(requestId);
        rejectPromise(new Error("voice_playback_bridge_unavailable"));
      }
    });
  };
  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closing = true;
    ready = false;
    rejectProbes("voice_playback_bridge_closed");
    closePromise = new Promise<void>((resolvePromise) => {
      if (socket.destroyed) {
        resolvePromise();
        return;
      }
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolvePromise();
      };
      const timer = setTimeout(() => {
        socket.destroy();
        finish();
      }, 500);
      timer.unref?.();
      socket.once("close", () => {
        clearTimeout(timer);
        finish();
      });
      socket.end();
    });
    return closePromise;
  };
  return Object.freeze({
    get ready() {
      return ready && failureReason === undefined && !closing && !socket.destroyed;
    },
    get failureReason() {
      return failureReason;
    },
    sinkFor,
    probePcm,
    close,
  });
}


import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server, type Socket } from "node:net";

import {
  createBoundedUtf8NdjsonDecoder,
  isOpaqueId,
  isSpeechJobTerminalStatus,
  type SpeechJobTerminalStatus,
} from "@gamebuddy/voice-protocol";
import {
  admitBrokerMutation,
  type BrokerMutationAdmission,
  isRecord,
  isSameOriginMutation,
  isSameOriginRead,
} from "./session-broker-auth.js";
import type { VoicePlaybackFrameRejection } from "./voice-playback-frame-rejections.generated.js";
import { VOICE_PLAYBACK_FRAME_TYPES, type VoicePlaybackFrameType } from "./voice-playback-frame-types.generated.js";
import { VOICE_PLAYBACK_OBSERVE_COMMAND_KEYS } from "./voice-playback-observe-command-keys.generated.js";
import { VOICE_PLAYBACK_TEXT_FRAME_SLICE_KEYS } from "./voice-playback-text-frame-slice-keys.generated.js";

export const VOICE_PLAYBACK_SAMPLE_RATE = 16_000;
export const VOICE_PLAYBACK_CHANNELS = 1;
export const VOICE_PLAYBACK_ENCODING = "pcm_s16le";
export const VOICE_PLAYBACK_FORMAT = Object.freeze({
  sampleRate: VOICE_PLAYBACK_SAMPLE_RATE,
  channels: VOICE_PLAYBACK_CHANNELS,
  encoding: VOICE_PLAYBACK_ENCODING,
} as const);
export const VOICE_PLAYBACK_BYTES_PER_SECOND = 32_000;
export const VOICE_PLAYBACK_MAX_QUEUED_BYTES = 64_000;
export const VOICE_PLAYBACK_MAX_QUEUED_DURATION_MS = 2_000;
export const VOICE_PLAYBACK_BACKPRESSURE_TIMEOUT_MS = 2_000; // policy-anchor: contracts/policy-bounds.v1.json
export const VOICE_PLAYBACK_BACKPRESSURE_TERMINAL_STATUS = "cancelled" as const;
export const VOICE_PLAYBACK_FRAME_PAYLOAD_BYTES = 640;
export const VOICE_PLAYBACK_FRAME_MAGIC = "GBPB";
export const VOICE_PLAYBACK_FRAME_VERSION = 1;
export const VOICE_PLAYBACK_TRUNCATION_SUFFIX = "...[被打断]";
export const VOICE_PLAYBACK_MAX_OBSERVATION_TEXT_LENGTH = 4_000;
export const VOICE_PLAYBACK_STREAM_ID_HEADER = "x-gamebuddy-playback-stream";
export const VOICE_PLAYBACK_STREAM_ID_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
export const VOICE_PLAYBACK_OPERATIONS = Object.freeze({
  open: "voice.playback.open",
  stream: "voice.playback.stream",
  observe: "voice.playback.observe",
} as const);
export const VOICE_PLAYBACK_NO_STORE_HEADERS = Object.freeze({ "Cache-Control": "no-store" } as const);

export type { VoicePlaybackFrameRejection, VoicePlaybackFrameType };

export type VoicePlaybackFrame = Readonly<{
  magic: typeof VOICE_PLAYBACK_FRAME_MAGIC;
  version: typeof VOICE_PLAYBACK_FRAME_VERSION;
  frameType: VoicePlaybackFrameType;
  playbackEpoch: number;
  frameSequence: number;
  speechJobId: string;
  payloadLength: number;
  payload: Buffer;
}>;

export type VoicePlaybackFrameInput = Readonly<{
  frameType: VoicePlaybackFrameType;
  playbackEpoch: number;
  frameSequence: number;
  speechJobId: string;
  payload?: Uint8Array;
}>;

export type VoicePlaybackFrameParseResult =
  | Readonly<{ ok: true; frame: VoicePlaybackFrame }>
  | Readonly<{ ok: false; reason: VoicePlaybackFrameRejection }>;

export type VoicePlaybackFrameExpectation = Readonly<{
  playbackEpoch: number;
  speechJobId?: string;
  nextFrameSequence?: number;
}>;

export type VoicePlaybackFrameDecoderPushResult =
  | Readonly<{ ok: true; frames: readonly VoicePlaybackFrame[] }>
  | Readonly<{ ok: false; reason: VoicePlaybackFrameRejection }>;

const FRAME_TYPE_TO_CODE: Readonly<Record<VoicePlaybackFrameType, number>> = Object.freeze({
  data: 0,
  cancel: 1,
  end: 2,
});
const FRAME_CODE_TO_TYPE = new Map<number, VoicePlaybackFrameType>([
  [0, "data"],
  [1, "cancel"],
  [2, "end"],
]);
const FRAME_HEADER_MIN_BYTES = 27;
const MAX_U64 = 0xffff_ffff_ffff_ffffn;
const MAX_U32 = 0xffff_ffff;

function readSafeU64(buffer: Buffer, offset: number): number | undefined {
  const value = buffer.readBigUInt64BE(offset);
  if (value > MAX_U64 || value > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(value);
}

function writeSafeU64(buffer: Buffer, value: number, offset: number, errorCode: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(errorCode);
  buffer.writeBigUInt64BE(BigInt(value), offset);
}

export function encodeVoicePlaybackFrame(input: VoicePlaybackFrameInput): Buffer {
  const frameType = input.frameType;
  if (!(VOICE_PLAYBACK_FRAME_TYPES as readonly string[]).includes(frameType)) {
    throw new Error("voice_playback_frame_type_invalid");
  }
  if (!isOpaqueId(input.speechJobId)) throw new Error("voice_playback_frame_speech_job_id_invalid");
  if (!Number.isSafeInteger(input.playbackEpoch) || input.playbackEpoch < 0) {
    throw new Error("voice_playback_frame_epoch_invalid");
  }
  if (!Number.isSafeInteger(input.frameSequence) || input.frameSequence < 0) {
    throw new Error("voice_playback_frame_sequence_invalid");
  }
  const payload = input.payload === undefined ? Buffer.alloc(0) : Buffer.from(input.payload);
  if (frameType === "data") {
    if (payload.length % 2 !== 0) throw new Error("voice_playback_frame_odd_payload");
  } else if (payload.length !== 0) {
    throw new Error("voice_playback_frame_control_payload_present");
  }
  if (payload.length > MAX_U32) throw new Error("voice_playback_frame_payload_too_large");
  const speechJobIdBytes = Buffer.from(input.speechJobId, "ascii");
  if (speechJobIdBytes.length < 1 || speechJobIdBytes.length > 128) {
    throw new Error("voice_playback_frame_speech_job_id_invalid");
  }
  const buffer = Buffer.alloc(FRAME_HEADER_MIN_BYTES + speechJobIdBytes.length + payload.length);
  Buffer.from(VOICE_PLAYBACK_FRAME_MAGIC, "ascii").copy(buffer, 0);
  buffer.writeUInt8(VOICE_PLAYBACK_FRAME_VERSION, 4);
  buffer.writeUInt8(FRAME_TYPE_TO_CODE[frameType], 5);
  writeSafeU64(buffer, input.playbackEpoch, 6, "voice_playback_frame_epoch_invalid");
  writeSafeU64(buffer, input.frameSequence, 14, "voice_playback_frame_sequence_invalid");
  buffer.writeUInt8(speechJobIdBytes.length, 22);
  speechJobIdBytes.copy(buffer, 23);
  buffer.writeUInt32BE(payload.length, 23 + speechJobIdBytes.length);
  payload.copy(buffer, FRAME_HEADER_MIN_BYTES + speechJobIdBytes.length);
  return buffer;
}

function rejectFrame(reason: VoicePlaybackFrameRejection): VoicePlaybackFrameParseResult {
  return Object.freeze({ ok: false, reason });
}

export function decodeVoicePlaybackFrame(
  bytes: Uint8Array,
  expectation?: VoicePlaybackFrameExpectation,
): VoicePlaybackFrameParseResult {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.length < 23) return rejectFrame("frame_too_short");
  if (buffer.subarray(0, 4).toString("ascii") !== VOICE_PLAYBACK_FRAME_MAGIC) {
    return rejectFrame("magic_mismatch");
  }
  if (buffer.readUInt8(4) !== VOICE_PLAYBACK_FRAME_VERSION) return rejectFrame("version_unsupported");
  const frameType = FRAME_CODE_TO_TYPE.get(buffer.readUInt8(5));
  if (frameType === undefined) return rejectFrame("frame_type_unsupported");
  const playbackEpoch = readSafeU64(buffer, 6);
  const frameSequence = readSafeU64(buffer, 14);
  if (playbackEpoch === undefined || frameSequence === undefined) return rejectFrame("numeric_range");
  const speechJobIdLength = buffer.readUInt8(22);
  if (speechJobIdLength < 1 || speechJobIdLength > 128) return rejectFrame("speech_job_id_invalid");
  const headerBytes = FRAME_HEADER_MIN_BYTES + speechJobIdLength;
  if (buffer.length < headerBytes) return rejectFrame("frame_too_short");
  const speechJobId = buffer.subarray(23, 23 + speechJobIdLength).toString("ascii");
  if (!(isOpaqueId(speechJobId) && /^[\x20-\x7e]+$/.test(speechJobId))) {
    return rejectFrame("speech_job_id_invalid");
  }
  const payloadLengthOffset = 23 + speechJobIdLength;
  const payloadLength = buffer.readUInt32BE(payloadLengthOffset);
  if (payloadLength % 2 !== 0) return rejectFrame("odd_payload_length");
  if (frameType !== "data" && payloadLength !== 0) return rejectFrame("control_frame_payload_present");
  const expectedLength = headerBytes + payloadLength;
  if (buffer.length !== expectedLength) return rejectFrame("payload_length_mismatch");
  const payload = Buffer.from(buffer.subarray(headerBytes, expectedLength));
  if (expectation !== undefined) {
    if (playbackEpoch !== expectation.playbackEpoch) return rejectFrame("epoch_mismatch");
    if (expectation.speechJobId !== undefined && speechJobId !== expectation.speechJobId) {
      return rejectFrame("speech_job_id_mismatch");
    }
    if (expectation.nextFrameSequence !== undefined && frameSequence !== expectation.nextFrameSequence) {
      return rejectFrame("sequence_mismatch");
    }
  }
  return Object.freeze({
    ok: true,
    frame: Object.freeze({
      magic: VOICE_PLAYBACK_FRAME_MAGIC,
      version: VOICE_PLAYBACK_FRAME_VERSION,
      frameType,
      playbackEpoch,
      frameSequence,
      speechJobId,
      payloadLength,
      payload,
    }),
  });
}

export class VoicePlaybackFrameDecoder {
  #buffer = Buffer.alloc(0);
  #nextFrameSequence: number | undefined;
  #failedReason: VoicePlaybackFrameRejection | undefined;

  constructor(private readonly expectation: VoicePlaybackFrameExpectation) {
    if (!Number.isSafeInteger(expectation.playbackEpoch) || expectation.playbackEpoch < 0) {
      throw new Error("voice_playback_frame_epoch_invalid");
    }
    this.#nextFrameSequence = expectation.nextFrameSequence;
  }

  push(chunk: Uint8Array): VoicePlaybackFrameDecoderPushResult {
    if (this.#failedReason !== undefined) return Object.freeze({ ok: false, reason: this.#failedReason });
    this.#buffer = this.#buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.#buffer, Buffer.from(chunk)]);
    const frames: VoicePlaybackFrame[] = [];
    for (;;) {
      if (this.#buffer.length < 23) break;
      if (this.#buffer.subarray(0, 4).toString("ascii") !== VOICE_PLAYBACK_FRAME_MAGIC) {
        return this.fail("magic_mismatch");
      }
      const speechJobIdLength = this.#buffer.readUInt8(22);
      if (speechJobIdLength < 1 || speechJobIdLength > 128) return this.fail("speech_job_id_invalid");
      const headerBytes = FRAME_HEADER_MIN_BYTES + speechJobIdLength;
      if (this.#buffer.length < headerBytes) break;
      const payloadLength = this.#buffer.readUInt32BE(23 + speechJobIdLength);
      if (payloadLength > VOICE_PLAYBACK_MAX_QUEUED_BYTES) return this.fail("payload_length_mismatch");
      const totalLength = headerBytes + payloadLength;
      if (this.#buffer.length < totalLength) break;
      const frameBytes = this.#buffer.subarray(0, totalLength);
      this.#buffer = this.#buffer.subarray(totalLength);
      const decoded = decodeVoicePlaybackFrame(frameBytes, {
        playbackEpoch: this.expectation.playbackEpoch,
        ...(this.expectation.speechJobId === undefined ? {} : { speechJobId: this.expectation.speechJobId }),
        ...(this.#nextFrameSequence === undefined ? {} : { nextFrameSequence: this.#nextFrameSequence }),
      });
      if (!decoded.ok) return this.fail(decoded.reason);
      frames.push(decoded.frame);
      this.#nextFrameSequence = decoded.frame.frameSequence + 1;
    }
    return Object.freeze({ ok: true, frames: Object.freeze(frames) });
  }

  private fail(reason: VoicePlaybackFrameRejection): VoicePlaybackFrameDecoderPushResult {
    this.#failedReason = reason;
    this.#buffer = Buffer.alloc(0);
    return Object.freeze({ ok: false, reason });
  }
}

export type VoicePlaybackTextFrameSlice = Readonly<{
  text: string;
  startFrame: number;
  endFrame: number;
}>;

export type VoicePlaybackObservation = Readonly<{
  speechJobId: string;
  audioEndMs: number;
  truncatedText?: string;
  terminalStatus: SpeechJobTerminalStatus;
}>;

export type VoicePlaybackObservationInput = Readonly<{
  speechJobId: string;
  framesRendered: number;
  textFrameSlices?: readonly VoicePlaybackTextFrameSlice[];
  terminalStatus: SpeechJobTerminalStatus;
}>;

function hasExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value);
  return (
    keys.length >= required.length &&
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

export function isValidVoicePlaybackTextFrameSlice(value: unknown): value is VoicePlaybackTextFrameSlice {
  if (!(isRecord(value) && hasExactKeys(value, VOICE_PLAYBACK_TEXT_FRAME_SLICE_KEYS))) return false;
  return (
    typeof value.text === "string" &&
    Number.isSafeInteger(value.startFrame) &&
    (value.startFrame as number) >= 0 &&
    Number.isSafeInteger(value.endFrame) &&
    (value.endFrame as number) > (value.startFrame as number)
  );
}

export function validateVoicePlaybackTextFrameSlices(value: unknown): readonly VoicePlaybackTextFrameSlice[] {
  if (!Array.isArray(value)) throw new Error("voice_playback_text_slices_invalid");
  const slices: VoicePlaybackTextFrameSlice[] = [];
  let previousEnd = 0;
  for (const item of value) {
    if (!isValidVoicePlaybackTextFrameSlice(item)) throw new Error("voice_playback_text_slices_invalid");
    if (item.startFrame < previousEnd) throw new Error("voice_playback_text_slices_invalid");
    previousEnd = item.endFrame;
    slices.push(Object.freeze({ text: item.text, startFrame: item.startFrame, endFrame: item.endFrame }));
  }
  return Object.freeze(slices);
}

function isVoicePlaybackTerminalStatus(value: unknown): value is SpeechJobTerminalStatus {
  return isSpeechJobTerminalStatus(value) && value !== "accepted_running";
}

function trimSurrogateBoundary(text: string): string {
  if (text.length === 0) return text;
  const lastCode = text.charCodeAt(text.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) return text.slice(0, -1);
  return text;
}

function derivedTruncatedText(
  framesRendered: number,
  slices: readonly VoicePlaybackTextFrameSlice[],
): string | undefined {
  const expectedTotalFrames = slices.length === 0 ? 0 : slices.at(-1)!.endFrame;
  if (expectedTotalFrames === 0 || framesRendered >= expectedTotalFrames) return undefined;
  let prefix = "";
  for (const slice of slices) {
    if (framesRendered <= slice.startFrame) break;
    const sliceFrames = slice.endFrame - slice.startFrame;
    const coveredFrames = Math.min(framesRendered, slice.endFrame) - slice.startFrame;
    if (coveredFrames <= 0) continue;
    if (coveredFrames >= sliceFrames) {
      prefix += slice.text;
      continue;
    }
    const chars = Math.floor((slice.text.length * coveredFrames) / sliceFrames);
    prefix += trimSurrogateBoundary(slice.text.slice(0, chars));
    break;
  }
  const maximumPrefixLength = VOICE_PLAYBACK_MAX_OBSERVATION_TEXT_LENGTH - VOICE_PLAYBACK_TRUNCATION_SUFFIX.length;
  if (prefix.length > maximumPrefixLength) prefix = trimSurrogateBoundary(prefix.slice(0, maximumPrefixLength));
  return `${prefix}${VOICE_PLAYBACK_TRUNCATION_SUFFIX}`;
}

export function projectVoicePlaybackObservation(input: VoicePlaybackObservationInput): VoicePlaybackObservation {
  if (!isOpaqueId(input.speechJobId)) throw new Error("voice_playback_observation_speech_job_id_invalid");
  if (!Number.isSafeInteger(input.framesRendered) || input.framesRendered < 0) {
    throw new Error("voice_playback_observation_frames_rendered_invalid");
  }
  if (!isVoicePlaybackTerminalStatus(input.terminalStatus)) {
    throw new Error("voice_playback_observation_terminal_status_invalid");
  }
  const slices = input.textFrameSlices === undefined ? [] : validateVoicePlaybackTextFrameSlices(input.textFrameSlices);
  const truncatedText = derivedTruncatedText(input.framesRendered, slices);
  return Object.freeze({
    speechJobId: input.speechJobId,
    audioEndMs: Math.floor(input.framesRendered / 16),
    ...(truncatedText === undefined ? {} : { truncatedText }),
    terminalStatus: input.terminalStatus,
  });
}

export type VoicePlaybackTerminalReason =
  | "completed"
  | "cancelled"
  | "backpressure_overflow"
  | "backpressure_timeout"
  | "odd_pcm_length"
  | "stream_released";

export type VoicePlaybackPushResult =
  | Readonly<{ ok: true; frames: readonly VoicePlaybackFrame[] }>
  | Readonly<{
      ok: false;
      reason: "stream_terminal" | "stream_ending" | "stream_idle" | VoicePlaybackTerminalReason;
      terminalStatus?: SpeechJobTerminalStatus;
    }>;

export type VoicePlaybackHostStreamOptions = Readonly<{
  streamId?: string;
  sessionId: string;
  speechJobId: string;
  playbackEpoch: number;
  textFrameSlices?: readonly VoicePlaybackTextFrameSlice[];
  maxQueuedBytes?: number;
  backpressureTimeoutMs?: number;
}>;

export function createVoicePlaybackStreamId(): string {
  const streamId = randomBytes(32).toString("base64url");
  if (!VOICE_PLAYBACK_STREAM_ID_PATTERN.test(streamId)) throw new Error("voice_playback_stream_id_invalid");
  return streamId;
}

export class VoicePlaybackHostStream {
  readonly streamId: string;
  readonly sessionId: string;
  readonly speechJobId: string;
  readonly playbackEpoch: number;
  readonly maxQueuedBytes: number;
  readonly backpressureTimeoutMs: number;
  readonly #frames: VoicePlaybackFrame[] = [];
  #textFrameSlices: readonly VoicePlaybackTextFrameSlice[];
  #queuedBytes = 0;
  #nextFrameSequence = 0;
  #lastDeliveredFrameSequence = -1;
  #controlFrame: VoicePlaybackFrame | undefined;
  #ending = false;
  #terminalStatus: SpeechJobTerminalStatus | undefined;
  #terminalReason: VoicePlaybackTerminalReason | undefined;
  #backpressureTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: VoicePlaybackHostStreamOptions) {
    if (options.streamId !== undefined && !VOICE_PLAYBACK_STREAM_ID_PATTERN.test(options.streamId)) {
      throw new Error("voice_playback_stream_id_invalid");
    }
    if (typeof options.sessionId !== "string" || options.sessionId.length === 0 || options.sessionId.length > 128) {
      throw new Error("voice_playback_session_id_invalid");
    }
    if (!isOpaqueId(options.speechJobId)) throw new Error("voice_playback_speech_job_id_invalid");
    if (!Number.isSafeInteger(options.playbackEpoch) || options.playbackEpoch < 0) {
      throw new Error("voice_playback_epoch_invalid");
    }
    const maxQueuedBytes = options.maxQueuedBytes ?? VOICE_PLAYBACK_MAX_QUEUED_BYTES;
    if (
      !Number.isSafeInteger(maxQueuedBytes) ||
      maxQueuedBytes < 2 ||
      maxQueuedBytes > VOICE_PLAYBACK_MAX_QUEUED_BYTES
    ) {
      throw new Error("voice_playback_max_queued_bytes_invalid");
    }
    const backpressureTimeoutMs = options.backpressureTimeoutMs ?? VOICE_PLAYBACK_BACKPRESSURE_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(backpressureTimeoutMs) ||
      backpressureTimeoutMs < 1 ||
      backpressureTimeoutMs > VOICE_PLAYBACK_BACKPRESSURE_TIMEOUT_MS
    ) {
      throw new Error("voice_playback_backpressure_timeout_invalid");
    }
    this.streamId = options.streamId ?? createVoicePlaybackStreamId();
    this.sessionId = options.sessionId;
    this.speechJobId = options.speechJobId;
    this.playbackEpoch = options.playbackEpoch;
    this.maxQueuedBytes = maxQueuedBytes;
    this.backpressureTimeoutMs = backpressureTimeoutMs;
    this.#textFrameSlices =
      options.textFrameSlices === undefined
        ? Object.freeze([])
        : validateVoicePlaybackTextFrameSlices(options.textFrameSlices);
  }

  get queuedBytes(): number {
    return this.#queuedBytes;
  }

  get desiredSize(): number {
    return this.maxQueuedBytes - this.#queuedBytes;
  }

  get terminalStatus(): SpeechJobTerminalStatus | undefined {
    return this.#terminalStatus;
  }

  get terminalReason(): VoicePlaybackTerminalReason | undefined {
    return this.#terminalReason;
  }

  get textFrameSlices(): readonly VoicePlaybackTextFrameSlice[] {
    return this.#textFrameSlices;
  }

  setTextFrameSlices(slices: readonly VoicePlaybackTextFrameSlice[]): void {
    this.#textFrameSlices = validateVoicePlaybackTextFrameSlices(slices);
  }

  pushPcm(bytes: Uint8Array): VoicePlaybackPushResult {
    if (this.#terminalStatus !== undefined) {
      return Object.freeze({ ok: false, reason: "stream_terminal", terminalStatus: this.#terminalStatus });
    }
    if (this.#ending) return Object.freeze({ ok: false, reason: "stream_ending" });
    if (!(bytes instanceof Uint8Array) || bytes.length % 2 !== 0) {
      const status = this.failClosed("odd_pcm_length", "failed_before_side_effect");
      return Object.freeze({ ok: false, reason: "odd_pcm_length", terminalStatus: status });
    }
    if (bytes.length === 0) return Object.freeze({ ok: true, frames: Object.freeze([]) });
    if (this.#queuedBytes + bytes.length > this.maxQueuedBytes) {
      const status = this.failClosed("backpressure_overflow", "cancelled");
      return Object.freeze({ ok: false, reason: "backpressure_overflow", terminalStatus: status });
    }
    const produced: VoicePlaybackFrame[] = [];
    for (let offset = 0; offset < bytes.length; offset += VOICE_PLAYBACK_FRAME_PAYLOAD_BYTES) {
      const chunk = bytes.subarray(offset, offset + VOICE_PLAYBACK_FRAME_PAYLOAD_BYTES);
      const frame = this.buildFrame("data", chunk);
      this.#frames.push(frame);
      produced.push(frame);
    }
    this.#queuedBytes += bytes.length;
    this.armBackpressureTimer();
    return Object.freeze({ ok: true, frames: Object.freeze(produced) });
  }

  end(): boolean {
    if (this.#terminalStatus !== undefined || this.#ending) return false;
    this.#ending = true;
    this.#controlFrame = this.buildFrame("end", undefined);
    return true;
  }

  cancel(): boolean {
    if (this.#terminalStatus !== undefined) return false;
    this.failClosed("cancelled", "cancelled");
    return true;
  }

  takeFrame(): VoicePlaybackFrame | undefined {
    const frame = this.#frames.shift();
    if (frame !== undefined) {
      this.#lastDeliveredFrameSequence = frame.frameSequence;
      this.#queuedBytes -= frame.payload.length;
      if (this.#queuedBytes === 0) this.clearBackpressureTimer();
      else if (this.#terminalStatus === undefined) this.restartBackpressureTimer();
      return frame;
    }
    if (this.#controlFrame === undefined) return undefined;
    const control = this.#controlFrame;
    this.#controlFrame = undefined;
    this.#lastDeliveredFrameSequence = control.frameSequence;
    this.clearBackpressureTimer();
    this.#ending = false;
    if (this.#terminalStatus === undefined) {
      this.#terminalStatus = control.frameType === "end" ? "completed" : "cancelled";
      this.#terminalReason = control.frameType === "end" ? "completed" : "cancelled";
    }
    return control;
  }

  hasPendingFrame(): boolean {
    return this.#frames.length > 0 || this.#controlFrame !== undefined;
  }

  observation(
    framesRendered: number,
    terminalStatus: SpeechJobTerminalStatus = this.#terminalStatus ?? "cancelled",
  ): VoicePlaybackObservation {
    return projectVoicePlaybackObservation({
      speechJobId: this.speechJobId,
      framesRendered,
      textFrameSlices: this.#textFrameSlices,
      terminalStatus,
    });
  }

  dispose(): void {
    this.clearBackpressureTimer();
    if (this.#terminalStatus === undefined) {
      this.failClosed("stream_released", "cancelled");
    }
  }

  async close(): Promise<void> {
    this.dispose();
  }

  private buildFrame(
    frameType: VoicePlaybackFrameType,
    payload: Uint8Array | undefined,
    sequence?: number,
  ): VoicePlaybackFrame {
    const frameSequence = sequence ?? this.#nextFrameSequence;
    if (sequence === undefined) this.#nextFrameSequence += 1;
    const bytes = encodeVoicePlaybackFrame({
      frameType,
      playbackEpoch: this.playbackEpoch,
      frameSequence,
      speechJobId: this.speechJobId,
      ...(payload === undefined ? {} : { payload }),
    });
    const decoded = decodeVoicePlaybackFrame(bytes);
    if (!decoded.ok) throw new Error(`voice_playback_frame_encode_invalid:${decoded.reason}`);
    return decoded.frame;
  }

  private failClosed(reason: VoicePlaybackTerminalReason, status: SpeechJobTerminalStatus): SpeechJobTerminalStatus {
    this.clearBackpressureTimer();
    this.#frames.length = 0;
    this.#queuedBytes = 0;
    this.#ending = false;
    this.#terminalStatus = status;
    this.#terminalReason = reason;
    const cancelSequence = this.#lastDeliveredFrameSequence + 1;
    this.#nextFrameSequence = cancelSequence + 1;
    this.#controlFrame = this.buildFrame("cancel", undefined, cancelSequence);
    return status;
  }

  private armBackpressureTimer(): void {
    if (this.#backpressureTimer !== undefined || this.#terminalStatus !== undefined || this.#queuedBytes === 0) return;
    this.#backpressureTimer = setTimeout(() => {
      this.#backpressureTimer = undefined;
      if (this.#terminalStatus === undefined && this.#queuedBytes > 0) {
        this.failClosed("backpressure_timeout", "cancelled");
      }
    }, this.backpressureTimeoutMs);
    this.#backpressureTimer.unref?.();
  }

  private restartBackpressureTimer(): void {
    this.clearBackpressureTimer();
    this.armBackpressureTimer();
  }

  private clearBackpressureTimer(): void {
    if (this.#backpressureTimer === undefined) return;
    clearTimeout(this.#backpressureTimer);
    this.#backpressureTimer = undefined;
  }
}

export type VoicePlaybackCapabilityBinding = Readonly<{
  sessionId: string;
  speechJobId: string;
  playbackEpoch: number;
}>;

export type VoicePlaybackOpenInput = VoicePlaybackCapabilityBinding &
  Readonly<{
    textFrameSlices?: readonly VoicePlaybackTextFrameSlice[];
    maxQueuedBytes?: number;
    backpressureTimeoutMs?: number;
  }>;

export type VoicePlaybackCapabilityRegistry = Readonly<{
  open(input: VoicePlaybackOpenInput): VoicePlaybackHostStream;
  get(streamId: string): VoicePlaybackHostStream | undefined;
  resolveBinding(streamId: string, binding: VoicePlaybackCapabilityBinding): VoicePlaybackHostStream | undefined;
  resolveForSession(streamId: string, sessionId: string): VoicePlaybackHostStream | undefined;
  find(sessionId: string, speechJobId: string, playbackEpoch: number): VoicePlaybackHostStream | undefined;
  findByJobBinding(speechJobId: string, playbackEpoch: number): VoicePlaybackHostStream | undefined;
  release(streamId: string): boolean;
  cancelForSession(sessionId: string): number;
  close(): Promise<void>;
  size(): number;
}>;

function streamBindingMatches(stream: VoicePlaybackHostStream, binding: VoicePlaybackCapabilityBinding): boolean {
  return (
    stream.sessionId === binding.sessionId &&
    stream.speechJobId === binding.speechJobId &&
    stream.playbackEpoch === binding.playbackEpoch
  );
}

function bindingKey(binding: VoicePlaybackCapabilityBinding): string {
  return JSON.stringify([binding.sessionId, binding.speechJobId, binding.playbackEpoch]);
}

export function createVoicePlaybackCapabilityRegistry(): VoicePlaybackCapabilityRegistry {
  const streams = new Map<string, VoicePlaybackHostStream>();
  const byBinding = new Map<string, string>();
  const releaseStream = (streamId: string): boolean => {
    const stream = streams.get(streamId);
    if (stream === undefined) return false;
    streams.delete(streamId);
    const key = bindingKey(stream);
    if (byBinding.get(key) === streamId) byBinding.delete(key);
    stream.dispose();
    return true;
  };
  return Object.freeze({
    open(input) {
      const key = bindingKey(input);
      if (byBinding.has(key)) throw new Error("voice_playback_binding_in_use");
      const stream = new VoicePlaybackHostStream(input);
      streams.set(stream.streamId, stream);
      byBinding.set(key, stream.streamId);
      return stream;
    },
    get(streamId) {
      return streams.get(streamId);
    },
    resolveBinding(streamId, binding) {
      const stream = streams.get(streamId);
      if (stream === undefined || !streamBindingMatches(stream, binding)) return undefined;
      return stream;
    },
    resolveForSession(streamId, sessionId) {
      const stream = streams.get(streamId);
      if (stream === undefined || stream.sessionId !== sessionId) return undefined;
      return stream;
    },
    find(sessionId, speechJobId, playbackEpoch) {
      const streamId = byBinding.get(bindingKey({ sessionId, speechJobId, playbackEpoch }));
      return streamId === undefined ? undefined : streams.get(streamId);
    },
    findByJobBinding(speechJobId, playbackEpoch) {
      let matched: VoicePlaybackHostStream | undefined;
      for (const stream of streams.values()) {
        if (stream.speechJobId !== speechJobId || stream.playbackEpoch !== playbackEpoch) continue;
        if (matched !== undefined) return undefined;
        matched = stream;
      }
      return matched;
    },
    release: releaseStream,
    cancelForSession(sessionId) {
      let cancelled = 0;
      for (const stream of [...streams.values()]) {
        if (stream.sessionId !== sessionId) continue;
        if (stream.cancel()) cancelled += 1;
      }
      return cancelled;
    },
    async close() {
      for (const stream of [...streams.values()]) stream.dispose();
      streams.clear();
      byBinding.clear();
    },
    size() {
      return streams.size;
    },
  });
}

export type VoicePlaybackReadAdmission<TSession> =
  | Readonly<{ ok: true; session: TSession }>
  | Readonly<{ ok: false; status: 400 | 401 | 403; code: "unauthorized" | "invalid_request" | "csrf_failed" }>;

export function admitVoicePlaybackMutation<TSession>(
  request: IncomingMessage,
  url: URL,
  origin: string,
  authenticate: (request: IncomingMessage, origin: string) => TSession | null,
  csrfOf: (session: TSession) => string,
): BrokerMutationAdmission<TSession> {
  if (url.search !== "" || !isSameOriginMutation(request, origin)) {
    return Object.freeze({ ok: false, status: 401, code: "unauthorized" });
  }
  return admitBrokerMutation(request, url, origin, authenticate, csrfOf);
}

export function admitVoicePlaybackStreamRead<TSession>(
  request: IncomingMessage,
  url: URL,
  origin: string,
  authenticate: (request: IncomingMessage, origin: string) => TSession | null,
): VoicePlaybackReadAdmission<TSession> {
  if (url.search !== "" || !isSameOriginRead(request, origin)) {
    return Object.freeze({ ok: false, status: 401, code: "unauthorized" });
  }
  const session = authenticate(request, origin);
  if (session === null) return Object.freeze({ ok: false, status: 401, code: "unauthorized" });
  return Object.freeze({ ok: true, session });
}

export type VoicePlaybackRouteRefusal = Readonly<{
  ok: false;
  status: 400 | 401 | 403 | 404 | 409;
  code: "unauthorized" | "invalid_request" | "csrf_failed" | "stream_not_found" | "stream_binding_conflict";
}>;

export type VoicePlaybackOpenRouteResult =
  | Readonly<{
      ok: true;
      status: 200;
      operation: typeof VOICE_PLAYBACK_OPERATIONS.open;
      streamId: string;
      speechJobId: string;
      playbackEpoch: number;
      frameFormat: typeof VOICE_PLAYBACK_FORMAT;
      responseHeaders: typeof VOICE_PLAYBACK_NO_STORE_HEADERS;
    }>
  | VoicePlaybackRouteRefusal;

export type VoicePlaybackStreamRouteResult =
  | Readonly<{
      ok: true;
      status: 200;
      operation: typeof VOICE_PLAYBACK_OPERATIONS.stream;
      stream: VoicePlaybackHostStream;
      frameFormat: typeof VOICE_PLAYBACK_FORMAT;
      responseHeaders: typeof VOICE_PLAYBACK_NO_STORE_HEADERS;
    }>
  | VoicePlaybackRouteRefusal;

export type VoicePlaybackObserveRouteResult =
  | Readonly<{
      ok: true;
      status: 200;
      operation: typeof VOICE_PLAYBACK_OPERATIONS.observe;
      observation: VoicePlaybackObservation;
      responseHeaders: typeof VOICE_PLAYBACK_NO_STORE_HEADERS;
    }>
  | VoicePlaybackRouteRefusal;

export type VoicePlaybackRoutesOptions<TSession> = Readonly<{
  origin: string;
  authenticate: (request: IncomingMessage, origin: string) => TSession | null;
  csrfOf: (session: TSession) => string;
  sessionIdOf: (session: TSession) => string;
  registry: VoicePlaybackCapabilityRegistry;
  textFrameSlicesOf?: (binding: VoicePlaybackCapabilityBinding) => readonly VoicePlaybackTextFrameSlice[];
}>;

export type VoicePlaybackRoutes = Readonly<{
  open(request: IncomingMessage, url: URL, body: unknown): VoicePlaybackOpenRouteResult;
  stream(request: IncomingMessage, url: URL, streamIdFromPath?: string): VoicePlaybackStreamRouteResult;
  observe(request: IncomingMessage, url: URL, body: unknown): VoicePlaybackObserveRouteResult;
}>;

export async function sendVoicePlaybackStream(
  stream: VoicePlaybackHostStream,
  request: IncomingMessage,
  response: ServerResponse,
  onAborted?: () => void,
): Promise<void> {
  await new Promise<void>((resolveDone) => {
    let settled = false;
    let closed = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      request.off("aborted", abort);
      request.off("error", abort);
      response.off("close", onClose);
      resolveDone();
    };
    const releaseIfOpen = (): void => {
      if (stream.terminalStatus === undefined) {
        stream.dispose();
        onAborted?.();
      }
    };
    const abort = (): void => {
      closed = true;
      releaseIfOpen();
      finish();
    };
    const onClose = (): void => {
      closed = true;
      releaseIfOpen();
      finish();
    };
    request.once("aborted", abort);
    request.once("error", abort);
    response.once("close", onClose);
    try {
      response.writeHead(200, {
        ...VOICE_PLAYBACK_NO_STORE_HEADERS,
        "Content-Type": "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      });
    } catch {
      abort();
      return;
    }
    void (async () => {
      try {
        while (!(closed || response.destroyed || response.writableEnded)) {
          const frame = stream.takeFrame();
          if (frame !== undefined) {
            const bytes = encodeVoicePlaybackFrame({
              frameType: frame.frameType,
              playbackEpoch: frame.playbackEpoch,
              frameSequence: frame.frameSequence,
              speechJobId: frame.speechJobId,
              ...(frame.frameType === "data" ? { payload: frame.payload } : {}),
            });
            response.write(bytes);
            if (frame.frameType !== "data") break;
            continue;
          }
          if (stream.terminalStatus !== undefined) break;
          await new Promise<void>((resolveWait) => setTimeout(resolveWait, 4));
        }
      } finally {
        if (!(response.writableEnded || response.destroyed)) response.end();
        if (!closed) releaseIfOpen();
        finish();
      }
    })();
  });
}

type VoicePlaybackObserveBody = Readonly<{
  speechJobId: string;
  playbackEpoch: number;
  framesRendered: number;
  terminalStatus: SpeechJobTerminalStatus;
}>;

function parseOpenBody(value: unknown):
  | Readonly<{
      speechJobId: string;
      playbackEpoch: number;
      textFrameSlices?: readonly VoicePlaybackTextFrameSlice[];
    }>
  | undefined {
  if (!(isRecord(value) && hasExactKeys(value, ["speechJobId", "playbackEpoch"], ["textFrameSlices"]))) {
    return undefined;
  }
  if (!isOpaqueId(value.speechJobId)) return undefined;
  if (!Number.isSafeInteger(value.playbackEpoch) || (value.playbackEpoch as number) < 0) return undefined;
  if (value.textFrameSlices === undefined) {
    return Object.freeze({ speechJobId: value.speechJobId, playbackEpoch: value.playbackEpoch as number });
  }
  try {
    const slices = validateVoicePlaybackTextFrameSlices(value.textFrameSlices);
    return Object.freeze({
      speechJobId: value.speechJobId,
      playbackEpoch: value.playbackEpoch as number,
      textFrameSlices: slices,
    });
  } catch {
    return undefined;
  }
}

function parseObserveBody(value: unknown): VoicePlaybackObserveBody | undefined {
  if (!(isRecord(value) && hasExactKeys(value, VOICE_PLAYBACK_OBSERVE_COMMAND_KEYS))) {
    return undefined;
  }
  if (!isOpaqueId(value.speechJobId)) return undefined;
  if (!Number.isSafeInteger(value.playbackEpoch) || (value.playbackEpoch as number) < 0) return undefined;
  if (!Number.isSafeInteger(value.framesRendered) || (value.framesRendered as number) < 0) return undefined;
  if (!isVoicePlaybackTerminalStatus(value.terminalStatus)) return undefined;
  return Object.freeze({
    speechJobId: value.speechJobId,
    playbackEpoch: value.playbackEpoch as number,
    framesRendered: value.framesRendered as number,
    terminalStatus: value.terminalStatus,
  });
}

function refusalFromAdmission(
  admission: Readonly<{ ok: false; status: 400 | 401 | 403; code: "unauthorized" | "invalid_request" | "csrf_failed" }>,
): VoicePlaybackRouteRefusal {
  return Object.freeze({ ok: false, status: admission.status, code: admission.code });
}

function extractStreamId(request: IncomingMessage, url: URL, fromPath: string | undefined): string | undefined {
  const header = request.headers[VOICE_PLAYBACK_STREAM_ID_HEADER];
  if (header !== undefined) {
    return typeof header === "string" && VOICE_PLAYBACK_STREAM_ID_PATTERN.test(header) ? header : undefined;
  }
  if (fromPath !== undefined) {
    return VOICE_PLAYBACK_STREAM_ID_PATTERN.test(fromPath) ? fromPath : undefined;
  }
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  const last = segments.at(-1);
  return last !== undefined && VOICE_PLAYBACK_STREAM_ID_PATTERN.test(last) ? last : undefined;
}

export function createVoicePlaybackRoutes<TSession>(
  options: VoicePlaybackRoutesOptions<TSession>,
): VoicePlaybackRoutes {
  return Object.freeze({
    open(request, url, body) {
      const admitted = admitVoicePlaybackMutation(request, url, options.origin, options.authenticate, options.csrfOf);
      if (!admitted.ok) return refusalFromAdmission(admitted);
      const parsed = parseOpenBody(body);
      if (parsed === undefined) return Object.freeze({ ok: false, status: 400, code: "invalid_request" });
      const sessionId = options.sessionIdOf(admitted.session);
      let slices = parsed.textFrameSlices;
      if (slices === undefined) {
        slices = options.textFrameSlicesOf?.({
          sessionId,
          speechJobId: parsed.speechJobId,
          playbackEpoch: parsed.playbackEpoch,
        });
      }
      try {
        const stream = options.registry.open({
          sessionId,
          speechJobId: parsed.speechJobId,
          playbackEpoch: parsed.playbackEpoch,
          ...(slices === undefined ? {} : { textFrameSlices: slices }),
        });
        return Object.freeze({
          ok: true,
          status: 200,
          operation: VOICE_PLAYBACK_OPERATIONS.open,
          streamId: stream.streamId,
          speechJobId: stream.speechJobId,
          playbackEpoch: stream.playbackEpoch,
          frameFormat: VOICE_PLAYBACK_FORMAT,
          responseHeaders: VOICE_PLAYBACK_NO_STORE_HEADERS,
        });
      } catch (error) {
        if (error instanceof Error && error.message === "voice_playback_binding_in_use") {
          return Object.freeze({ ok: false, status: 409, code: "stream_binding_conflict" });
        }
        return Object.freeze({ ok: false, status: 400, code: "invalid_request" });
      }
    },
    stream(request, url, streamIdFromPath) {
      const admitted = admitVoicePlaybackStreamRead(request, url, options.origin, options.authenticate);
      if (!admitted.ok) return refusalFromAdmission(admitted);
      const streamId = extractStreamId(request, url, streamIdFromPath);
      if (streamId === undefined) return Object.freeze({ ok: false, status: 400, code: "invalid_request" });
      const stream = options.registry.resolveForSession(streamId, options.sessionIdOf(admitted.session));
      if (stream === undefined) return Object.freeze({ ok: false, status: 404, code: "stream_not_found" });
      return Object.freeze({
        ok: true,
        status: 200,
        operation: VOICE_PLAYBACK_OPERATIONS.stream,
        stream,
        frameFormat: VOICE_PLAYBACK_FORMAT,
        responseHeaders: VOICE_PLAYBACK_NO_STORE_HEADERS,
      });
    },
    observe(request, url, body) {
      const admitted = admitVoicePlaybackMutation(request, url, options.origin, options.authenticate, options.csrfOf);
      if (!admitted.ok) return refusalFromAdmission(admitted);
      const parsed = parseObserveBody(body);
      if (parsed === undefined) return Object.freeze({ ok: false, status: 400, code: "invalid_request" });
      const sessionId = options.sessionIdOf(admitted.session);
      const stream = options.registry.find(sessionId, parsed.speechJobId, parsed.playbackEpoch);
      if (stream === undefined) return Object.freeze({ ok: false, status: 404, code: "stream_not_found" });
      const observation = projectVoicePlaybackObservation({
        speechJobId: parsed.speechJobId,
        framesRendered: parsed.framesRendered,
        textFrameSlices: stream.textFrameSlices,
        terminalStatus: parsed.terminalStatus,
      });
      options.registry.release(stream.streamId);
      return Object.freeze({
        ok: true,
        status: 200,
        operation: VOICE_PLAYBACK_OPERATIONS.observe,
        observation,
        responseHeaders: VOICE_PLAYBACK_NO_STORE_HEADERS,
      });
    },
  });
}

export const VOICE_PLAYBACK_BRIDGE_URL_ENV = "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_URL";
export const VOICE_PLAYBACK_BRIDGE_TOKEN_ENV = "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_TOKEN";
export const VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
export const VOICE_PLAYBACK_BRIDGE_MAX_RECORD_BYTES = 16_384;
export const VOICE_PLAYBACK_BRIDGE_MAX_PAYLOAD_BYTES = 4_096;
const VOICE_PLAYBACK_BRIDGE_MAX_BUFFERED_RECORD_BYTES = 16_384;
const VOICE_PLAYBACK_BRIDGE_BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function parseVoicePlaybackBridgeUrl(raw: string): Readonly<{ host: "127.0.0.1"; port: number }> {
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

export type VoicePlaybackBridgeIngest = Readonly<{
  url: string;
  host: "127.0.0.1";
  port: number;
  registry: VoicePlaybackCapabilityRegistry;
  close(): Promise<void>;
}>;

export type VoicePlaybackBridgeIngestOptions = Readonly<{
  registry: VoicePlaybackCapabilityRegistry;
  token: string;
  host?: "127.0.0.1";
  port: number;
}>;

function decodeVoicePlaybackBridgePayload(value: unknown): Buffer | undefined {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > Math.ceil((VOICE_PLAYBACK_BRIDGE_MAX_PAYLOAD_BYTES * 4) / 3) + 4 ||
    value.length % 4 !== 0 ||
    !VOICE_PLAYBACK_BRIDGE_BASE64_PATTERN.test(value)
  ) {
    return undefined;
  }
  const payload = Buffer.from(value, "base64");
  if (
    payload.length === 0 ||
    payload.length % 2 !== 0 ||
    payload.length > VOICE_PLAYBACK_BRIDGE_MAX_PAYLOAD_BYTES ||
    payload.toString("base64") !== value
  ) {
    return undefined;
  }
  return payload;
}

function parseHelloBridgeRecord(record: Record<string, unknown>): string | undefined {
  if (
    !hasExactKeys(record, ["type", "token"]) ||
    record.type !== "hello" ||
    typeof record.token !== "string" ||
    !VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN.test(record.token)
  ) {
    return undefined;
  }
  return record.token;
}

function tokenMatchesExpected(token: string, expectedToken: Buffer): boolean {
  const givenToken = Buffer.from(token, "utf8");
  return givenToken.length === expectedToken.length && timingSafeEqual(givenToken, expectedToken);
}

function parseProbeBridgeRecord(record: Record<string, unknown>): Readonly<{ requestId: string }> | undefined {
  if (
    !hasExactKeys(record, ["type", "requestId", "payloadBase64"]) ||
    record.type !== "probe" ||
    typeof record.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(record.requestId) ||
    decodeVoicePlaybackBridgePayload(record.payloadBase64) === undefined
  ) {
    return undefined;
  }
  return { requestId: record.requestId };
}

type ParsedPcmBridgeRecord = Readonly<{
  speechJobId: string;
  playbackEpoch: number;
  payload: Buffer;
}>;

function parsePcmBridgeRecord(
  record: Record<string, unknown>,
):
  | Readonly<{ ok: true; record: ParsedPcmBridgeRecord }>
  | Readonly<{ ok: false; reason: "frame_invalid" | "payload_invalid" }> {
  if (
    !hasExactKeys(record, ["type", "speechJobId", "playbackEpoch", "payloadBase64"]) ||
    record.type !== "pcm" ||
    !isOpaqueId(record.speechJobId) ||
    !Number.isSafeInteger(record.playbackEpoch) ||
    (record.playbackEpoch as number) < 0
  ) {
    return { ok: false, reason: "frame_invalid" };
  }
  const payload = decodeVoicePlaybackBridgePayload(record.payloadBase64);
  if (payload === undefined) return { ok: false, reason: "payload_invalid" };
  return {
    ok: true,
    record: {
      speechJobId: record.speechJobId,
      playbackEpoch: record.playbackEpoch as number,
      payload,
    },
  };
}

type ParsedControlBridgeRecord = Readonly<{
  type: "end" | "cancel";
  speechJobId: string;
  playbackEpoch: number;
}>;

function parseControlBridgeRecord(record: Record<string, unknown>): ParsedControlBridgeRecord | undefined {
  if (
    (record.type !== "end" && record.type !== "cancel") ||
    !hasExactKeys(record, ["type", "speechJobId", "playbackEpoch"]) ||
    !isOpaqueId(record.speechJobId) ||
    !Number.isSafeInteger(record.playbackEpoch) ||
    (record.playbackEpoch as number) < 0
  ) {
    return undefined;
  }
  return {
    type: record.type,
    speechJobId: record.speechJobId,
    playbackEpoch: record.playbackEpoch as number,
  };
}

export async function startVoicePlaybackBridgeIngest(
  options: VoicePlaybackBridgeIngestOptions,
): Promise<VoicePlaybackBridgeIngest> {
  if (typeof options.token !== "string" || !VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN.test(options.token)) {
    throw new Error("voice_playback_bridge_token_invalid");
  }
  const host = options.host ?? "127.0.0.1";
  if (host !== "127.0.0.1") throw new Error("voice_playback_bridge_loopback_required");
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65_535) {
    throw new Error("voice_playback_bridge_port_invalid");
  }
  const expectedToken = Buffer.from(options.token, "utf8");
  const registry = options.registry;
  const sockets = new Set<Socket>();
  const attachConnection = (socket: Socket): void => {
    sockets.add(socket);
    const touchedStreams = new Map<string, VoicePlaybackHostStream>();
    const decoder = createBoundedUtf8NdjsonDecoder({
      maxRecordBytes: VOICE_PLAYBACK_BRIDGE_MAX_RECORD_BYTES,
      maxBufferedBytes: VOICE_PLAYBACK_BRIDGE_MAX_BUFFERED_RECORD_BYTES,
    });
    let authenticated = false;
    let finished = false;
    const endWithReject = (reason: string): void => {
      if (finished) return;
      finished = true;
      if (!socket.destroyed && socket.writable) {
        try {
          socket.end(`${JSON.stringify({ type: "reject", reason })}\n`);
        } catch {
          socket.destroy();
        }
      } else {
        socket.destroy();
      }
    };
    const writeRecord = (payload: Readonly<Record<string, unknown>>): void => {
      if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(payload)}\n`);
    };
    const handleHelloRecord = (record: Record<string, unknown>): void => {
      const token = parseHelloBridgeRecord(record);
      if (token === undefined || !tokenMatchesExpected(token, expectedToken)) {
        endWithReject("auth_failed");
        return;
      }
      authenticated = true;
      writeRecord({ type: "ready" });
    };
    const handleProbeRecord = (record: Record<string, unknown>): void => {
      const probe = parseProbeBridgeRecord(record);
      if (probe === undefined) {
        endWithReject("frame_invalid");
        return;
      }
      writeRecord({ type: "ack", requestId: probe.requestId });
    };
    const handlePcmRecord = (record: Record<string, unknown>): void => {
      const parsed = parsePcmBridgeRecord(record);
      if (!parsed.ok) {
        endWithReject(parsed.reason);
        return;
      }
      const stream = registry.findByJobBinding(parsed.record.speechJobId, parsed.record.playbackEpoch);
      if (stream === undefined) {
        endWithReject("stream_not_found");
        return;
      }
      const result = stream.pushPcm(parsed.record.payload);
      if (!result.ok) {
        touchedStreams.delete(stream.streamId);
        endWithReject(result.reason);
        return;
      }
      touchedStreams.set(stream.streamId, stream);
    };
    const handleControlRecord = (record: Record<string, unknown>): void => {
      const parsed = parseControlBridgeRecord(record);
      if (parsed === undefined) {
        endWithReject("frame_invalid");
        return;
      }
      const stream = registry.findByJobBinding(parsed.speechJobId, parsed.playbackEpoch);
      if (stream === undefined) {
        endWithReject("stream_not_found");
        return;
      }
      touchedStreams.delete(stream.streamId);
      const applied = parsed.type === "end" ? stream.end() : stream.cancel();
      if (!applied) {
        endWithReject(parsed.type === "end" ? "stream_not_ending" : "stream_terminal");
      }
    };
    const handleRecord = (record: Record<string, unknown>): void => {
      if (finished) return;
      if (!authenticated) {
        handleHelloRecord(record);
        return;
      }
      if (record.type === "probe") {
        handleProbeRecord(record);
        return;
      }
      if (record.type === "pcm") {
        handlePcmRecord(record);
        return;
      }
      if (record.type === "end" || record.type === "cancel") {
        handleControlRecord(record);
        return;
      }
      endWithReject("frame_invalid");
    };
    const handleLine = (line: string): void => {
      if (finished) return;
      let value: unknown;
      try {
        value = JSON.parse(line) as unknown;
      } catch {
        endWithReject("frame_invalid");
        return;
      }
      if (!isRecord(value)) {
        endWithReject("frame_invalid");
        return;
      }
      handleRecord(value);
    };
    socket.on("data", (chunk: Buffer) => {
      let frames: readonly string[];
      try {
        frames = decoder.push(chunk);
      } catch {
        endWithReject("frame_invalid");
        return;
      }
      for (const line of frames) handleLine(line);
    });
    socket.on("end", () => {
      if (finished) return;
      try {
        decoder.finish();
      } catch {
        endWithReject("frame_invalid");
      }
    });
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      sockets.delete(socket);
      for (const stream of touchedStreams.values()) {
        if (stream.terminalStatus === undefined) stream.cancel();
      }
      touchedStreams.clear();
    });
  };
  const server: Server = createServer(attachConnection);
  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => rejectListen(error);
    server.once("error", onError);
    server.listen(options.port, host, () => {
      server.off("error", onError);
      resolveListen();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    throw new Error("voice_playback_bridge_address_unavailable");
  }
  const port = address.port;
  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    url: `tcp://${host}:${port}`,
    host,
    port,
    registry,
    close() {
      if (closePromise !== undefined) return closePromise;
      closePromise = (async () => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        await new Promise<void>((resolveClose, rejectClose) => {
          server.close((error) => (error === undefined ? resolveClose() : rejectClose(error)));
        });
      })();
      return closePromise;
    },
  });
}

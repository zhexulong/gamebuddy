/**
 * Browser-side mirror of the Host's `voice-playback-bridge` wire format:
 * GBPB binary frames carrying 16 kHz mono PCM16LE audio. One authority for
 * constants and frame validation, shared by the playback client and worklet.
 */

import type { VoicePlaybackFrameRejection } from "./voice-playback-frame-rejections.generated";
import { VOICE_PLAYBACK_FRAME_TYPES, type VoicePlaybackFrameType } from "./voice-playback-frame-types.generated";
import {
  VOICE_PLAYBACK_TERMINAL_STATUSES,
  type VoicePlaybackTerminalStatus,
} from "./voice-playback-terminal-statuses.generated";

export type { VoicePlaybackFrameRejection, VoicePlaybackFrameType };
export { VOICE_PLAYBACK_TERMINAL_STATUSES };
export type { VoicePlaybackTerminalStatus };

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
export const VOICE_PLAYBACK_FRAME_PAYLOAD_BYTES = 640;
export const VOICE_PLAYBACK_FRAME_MAGIC = "GBPB";
export const VOICE_PLAYBACK_FRAME_VERSION = 1;
export const VOICE_PLAYBACK_MAX_OBSERVATION_TEXT_LENGTH = 4_000;
export const VOICE_PLAYBACK_STREAM_ID_HEADER = "x-gamebuddy-playback-stream";
export const VOICE_PLAYBACK_STREAM_ID_PATTERN = /^[A-Za-z0-9_-]{22,128}$/u;
export const VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME = "gamebuddy-voice-playback";
export const VOICE_PLAYBACK_OPERATIONS = Object.freeze({
  open: "voice.playback.open",
  stream: "voice.playback.stream",
  observe: "voice.playback.observe",
} as const);
export const VOICE_PLAYBACK_NO_STORE_HEADERS = Object.freeze({ "Cache-Control": "no-store" } as const);

export type VoicePlaybackFrame = Readonly<{
  magic: typeof VOICE_PLAYBACK_FRAME_MAGIC;
  version: typeof VOICE_PLAYBACK_FRAME_VERSION;
  frameType: VoicePlaybackFrameType;
  playbackEpoch: number;
  frameSequence: number;
  speechJobId: string;
  payloadLength: number;
  payload: Uint8Array;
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
const FRAME_PREFIX_BYTES = 23;
const FRAME_SEQUENCE_OFFSET = 14;
const FRAME_JOB_ID_LENGTH_OFFSET = 22;
const FRAME_JOB_ID_OFFSET = 23;
const FRAME_EPOCH_OFFSET = 6;
const MAX_FRAME_ID_BYTES = 128;
const MAX_U32 = 0xffff_ffff;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/u;

export function isVoicePlaybackOpaqueId(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_ID_PATTERN.test(value);
}

export function isVoicePlaybackTerminalStatus(value: unknown): value is VoicePlaybackTerminalStatus {
  return typeof value === "string" && (VOICE_PLAYBACK_TERMINAL_STATUSES as readonly string[]).includes(value);
}

function readSafeU64(view: DataView, offset: number): number | undefined {
  if (offset + 8 > view.byteLength) return undefined;
  const value = view.getBigUint64(offset, false);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(value);
}

function writeSafeU64(view: DataView, value: number, offset: number, errorCode: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(errorCode);
  view.setBigUint64(offset, BigInt(value), false);
}

function bytesToAscii(bytes: Uint8Array, start: number, end: number): string | undefined {
  let result = "";
  for (let index = start; index < end; index += 1) {
    const code = bytes[index]!;
    if (code < 0x20 || code > 0x7e) return undefined;
    result += String.fromCharCode(code);
  }
  return result;
}

export function encodeVoicePlaybackFrame(input: VoicePlaybackFrameInput): Uint8Array {
  const frameType = input.frameType;
  if (!(VOICE_PLAYBACK_FRAME_TYPES as readonly string[]).includes(frameType)) {
    throw new Error("voice_playback_frame_type_invalid");
  }
  if (!isVoicePlaybackOpaqueId(input.speechJobId)) throw new Error("voice_playback_frame_speech_job_id_invalid");
  if (!Number.isSafeInteger(input.playbackEpoch) || input.playbackEpoch < 0) {
    throw new Error("voice_playback_frame_epoch_invalid");
  }
  if (!Number.isSafeInteger(input.frameSequence) || input.frameSequence < 0) {
    throw new Error("voice_playback_frame_sequence_invalid");
  }
  const payload = input.payload === undefined ? new Uint8Array(0) : input.payload;
  if (frameType === "data") {
    if (payload.length % 2 !== 0) throw new Error("voice_playback_frame_odd_payload");
  } else if (payload.length !== 0) {
    throw new Error("voice_playback_frame_control_payload_present");
  }
  if (payload.length > MAX_U32) throw new Error("voice_playback_frame_payload_too_large");
  const jobIdBytes = new Uint8Array(input.speechJobId.length);
  for (let index = 0; index < input.speechJobId.length; index += 1) {
    jobIdBytes[index] = input.speechJobId.charCodeAt(index) & 0x7f;
  }
  if (jobIdBytes.length < 1 || jobIdBytes.length > MAX_FRAME_ID_BYTES) {
    throw new Error("voice_playback_frame_speech_job_id_invalid");
  }
  const buffer = new Uint8Array(FRAME_HEADER_MIN_BYTES + jobIdBytes.length + payload.length);
  buffer.set([0x47, 0x42, 0x50, 0x42], 0);
  buffer[4] = VOICE_PLAYBACK_FRAME_VERSION;
  buffer[5] = FRAME_TYPE_TO_CODE[frameType]!;
  const view = new DataView(buffer.buffer);
  writeSafeU64(view, input.playbackEpoch, FRAME_EPOCH_OFFSET, "voice_playback_frame_epoch_invalid");
  writeSafeU64(view, input.frameSequence, FRAME_SEQUENCE_OFFSET, "voice_playback_frame_sequence_invalid");
  buffer[FRAME_JOB_ID_LENGTH_OFFSET] = jobIdBytes.length;
  buffer.set(jobIdBytes, FRAME_JOB_ID_OFFSET);
  view.setUint32(FRAME_JOB_ID_OFFSET + jobIdBytes.length, payload.length, false);
  buffer.set(payload, FRAME_HEADER_MIN_BYTES + jobIdBytes.length);
  return buffer;
}

function rejectFrame(reason: VoicePlaybackFrameRejection): VoicePlaybackFrameParseResult {
  return Object.freeze({ ok: false, reason });
}

export function decodeVoicePlaybackFrame(
  bytes: Uint8Array,
  expectation?: VoicePlaybackFrameExpectation,
): VoicePlaybackFrameParseResult {
  if (bytes.length < FRAME_PREFIX_BYTES) return rejectFrame("frame_too_short");
  if (bytes[0] !== 0x47 || bytes[1] !== 0x42 || bytes[2] !== 0x50 || bytes[3] !== 0x42) {
    return rejectFrame("magic_mismatch");
  }
  if (bytes[4] !== VOICE_PLAYBACK_FRAME_VERSION) return rejectFrame("version_unsupported");
  const frameType = FRAME_CODE_TO_TYPE.get(bytes[5]!);
  if (frameType === undefined) return rejectFrame("frame_type_unsupported");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const playbackEpoch = readSafeU64(view, FRAME_EPOCH_OFFSET);
  const frameSequence = readSafeU64(view, FRAME_SEQUENCE_OFFSET);
  if (playbackEpoch === undefined || frameSequence === undefined) return rejectFrame("numeric_range");
  const speechJobIdLength = bytes[FRAME_JOB_ID_LENGTH_OFFSET]!;
  if (speechJobIdLength < 1 || speechJobIdLength > MAX_FRAME_ID_BYTES) {
    return rejectFrame("speech_job_id_invalid");
  }
  const headerBytes = FRAME_HEADER_MIN_BYTES + speechJobIdLength;
  if (bytes.length < headerBytes) return rejectFrame("frame_too_short");
  const speechJobId = bytesToAscii(bytes, FRAME_JOB_ID_OFFSET, FRAME_JOB_ID_OFFSET + speechJobIdLength);
  if (speechJobId === undefined || !isVoicePlaybackOpaqueId(speechJobId)) {
    return rejectFrame("speech_job_id_invalid");
  }
  const payloadLength = view.getUint32(FRAME_JOB_ID_OFFSET + speechJobIdLength, false);
  if (payloadLength % 2 !== 0) return rejectFrame("odd_payload_length");
  if (frameType !== "data" && payloadLength !== 0) return rejectFrame("control_frame_payload_present");
  const expectedLength = headerBytes + payloadLength;
  if (bytes.length !== expectedLength) return rejectFrame("payload_length_mismatch");
  const payload = bytes.slice(headerBytes, expectedLength);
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

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length === 0) return right.slice();
  const merged = new Uint8Array(left.length + right.length);
  merged.set(left, 0);
  merged.set(right, left.length);
  return merged;
}

export class VoicePlaybackFrameDecoder {
  #buffer: Uint8Array = new Uint8Array(0);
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
    this.#buffer = concatBytes(this.#buffer, chunk);
    const frames: VoicePlaybackFrame[] = [];
    for (;;) {
      if (this.#buffer.length < FRAME_PREFIX_BYTES) break;
      if (
        this.#buffer[0] !== 0x47 ||
        this.#buffer[1] !== 0x42 ||
        this.#buffer[2] !== 0x50 ||
        this.#buffer[3] !== 0x42
      ) {
        return this.fail("magic_mismatch");
      }
      const speechJobIdLength = this.#buffer[FRAME_JOB_ID_LENGTH_OFFSET]!;
      if (speechJobIdLength < 1 || speechJobIdLength > MAX_FRAME_ID_BYTES) {
        return this.fail("speech_job_id_invalid");
      }
      const headerBytes = FRAME_HEADER_MIN_BYTES + speechJobIdLength;
      if (this.#buffer.length < headerBytes) break;
      const view = new DataView(this.#buffer.buffer, this.#buffer.byteOffset, this.#buffer.byteLength);
      const payloadLength = view.getUint32(FRAME_JOB_ID_OFFSET + speechJobIdLength, false);
      if (payloadLength > VOICE_PLAYBACK_MAX_QUEUED_BYTES) return this.fail("payload_length_mismatch");
      const totalLength = headerBytes + payloadLength;
      if (this.#buffer.length < totalLength) break;
      const frameBytes = this.#buffer.subarray(0, totalLength);
      this.#buffer = this.#buffer.subarray(totalLength);
      const expectation: VoicePlaybackFrameExpectation = {
        playbackEpoch: this.expectation.playbackEpoch,
        ...(this.expectation.speechJobId === undefined ? {} : { speechJobId: this.expectation.speechJobId }),
        ...(this.#nextFrameSequence === undefined ? {} : { nextFrameSequence: this.#nextFrameSequence }),
      };
      const decoded = decodeVoicePlaybackFrame(frameBytes, expectation);
      if (!decoded.ok) return this.fail(decoded.reason);
      frames.push(decoded.frame);
      this.#nextFrameSequence = decoded.frame.frameSequence + 1;
    }
    return Object.freeze({ ok: true, frames: Object.freeze(frames) });
  }

  private fail(reason: VoicePlaybackFrameRejection): VoicePlaybackFrameDecoderPushResult {
    this.#failedReason = reason;
    this.#buffer = new Uint8Array(0);
    return Object.freeze({ ok: false, reason });
  }
}

export function decodePcm16LeToFloat32(bytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(bytes.length / 2);
  const samples = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < sampleCount; index += 1) {
    const value = view.getInt16(index * 2, true);
    samples[index] = value < 0 ? value / 32768 : value / 32767;
  }
  return samples;
}

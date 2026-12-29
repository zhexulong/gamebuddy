import { hasExactKeys, isNonNegativeSafeInteger, isRecord } from "./memory-curate-api";
import { PROBLEM_KEYS, TavernProblemError, TavernProtocolError, type TavernProblemV1 } from "./reference-pipeline-api";
import { VOICE_PLAYBACK_OBSERVE_COMMAND_KEYS } from "./voice-playback-observe-command-keys.generated";
import { VOICE_PLAYBACK_TEXT_FRAME_SLICE_KEYS } from "./voice-playback-text-frame-slice-keys.generated";
import {
  VOICE_PLAYBACK_FRAME_MAGIC,
  VOICE_PLAYBACK_FRAME_VERSION,
  VOICE_PLAYBACK_SAMPLE_RATE,
  VOICE_PLAYBACK_CHANNELS,
  VOICE_PLAYBACK_ENCODING,
  VOICE_PLAYBACK_OPERATIONS,
  VOICE_PLAYBACK_STREAM_ID_HEADER,
  VOICE_PLAYBACK_STREAM_ID_PATTERN,
  VOICE_PLAYBACK_TERMINAL_STATUSES,
  isVoicePlaybackOpaqueId,
  isVoicePlaybackTerminalStatus,
  type VoicePlaybackTerminalStatus,
} from "./voice-playback-protocol";

export {
  VOICE_PLAYBACK_FRAME_MAGIC,
  VOICE_PLAYBACK_FRAME_VERSION,
  VOICE_PLAYBACK_SAMPLE_RATE,
  VOICE_PLAYBACK_CHANNELS,
  VOICE_PLAYBACK_ENCODING,
  VOICE_PLAYBACK_OPERATIONS,
  VOICE_PLAYBACK_STREAM_ID_HEADER,
  VOICE_PLAYBACK_STREAM_ID_PATTERN,
  VOICE_PLAYBACK_TERMINAL_STATUSES,
  isVoicePlaybackOpaqueId,
  isVoicePlaybackTerminalStatus,
};
export type { VoicePlaybackTerminalStatus };

export const VOICE_PLAYBACK_OPERATION_IDS = Object.freeze([
  VOICE_PLAYBACK_OPERATIONS.open,
  VOICE_PLAYBACK_OPERATIONS.stream,
  VOICE_PLAYBACK_OPERATIONS.observe,
] as const);

export type TavernVoicePlaybackTextFrameSliceV1 = Readonly<{
  text: string;
  startFrame: number;
  endFrame: number;
}>;

export type TavernVoicePlaybackOpenCommandV1 = Readonly<{
  speechJobId: string;
  playbackEpoch: number;
  textFrameSlices?: readonly TavernVoicePlaybackTextFrameSliceV1[];
}>;

export type TavernVoicePlaybackFrameFormatV1 = Readonly<{
  sampleRate: typeof VOICE_PLAYBACK_SAMPLE_RATE;
  channels: typeof VOICE_PLAYBACK_CHANNELS;
  encoding: typeof VOICE_PLAYBACK_ENCODING;
}>;

export type TavernVoicePlaybackOpenV1 = Readonly<{
  operation: typeof VOICE_PLAYBACK_OPERATIONS.open;
  streamId: string;
  speechJobId: string;
  playbackEpoch: number;
  frameFormat: TavernVoicePlaybackFrameFormatV1;
}>;

export type TavernVoicePlaybackObserveCommandV1 = Readonly<{
  speechJobId: string;
  playbackEpoch: number;
  framesRendered: number;
  terminalStatus: VoicePlaybackTerminalStatus;
}>;

export type TavernVoicePlaybackObservationV1 = Readonly<{
  speechJobId: string;
  audioEndMs: number;
  truncatedText?: string;
  terminalStatus: VoicePlaybackTerminalStatus;
}>;

export type TavernVoicePlaybackObserveV1 = Readonly<{
  operation: typeof VOICE_PLAYBACK_OPERATIONS.observe;
  observation: TavernVoicePlaybackObservationV1;
}>;

const OPEN_COMMAND_REQUIRED_KEYS = ["speechJobId", "playbackEpoch"] as const;
const OPEN_COMMAND_OPTIONAL_KEYS = ["textFrameSlices"] as const;
const OPEN_RESPONSE_KEYS = ["operation", "streamId", "speechJobId", "playbackEpoch", "frameFormat"] as const;
const FRAME_FORMAT_KEYS = ["sampleRate", "channels", "encoding"] as const;
const OBSERVATION_REQUIRED_KEYS = ["speechJobId", "audioEndMs", "terminalStatus"] as const;
const OBSERVATION_OPTIONAL_KEYS = ["truncatedText"] as const;
const OBSERVE_RESPONSE_KEYS = ["operation", "observation"] as const;
const MAX_TEXT_SLICE_LENGTH = 16_384;
const MAX_TEXT_FRAMES = 4096;
const MAX_OBSERVATION_TEXT_LENGTH = 4000;
const CSRF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,128}$/u;

function hasExactKeysWithOptional(
  value: Record<string, unknown>,
  optionalKeys: readonly string[],
  requiredKeys: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return (
    keys.length >= requiredKeys.length &&
    keys.length <= requiredKeys.length + optionalKeys.length &&
    requiredKeys.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => requiredKeys.includes(key) || optionalKeys.includes(key))
  );
}

function isOpaqueToken(value: unknown): value is string {
  return typeof value === "string" && CSRF_TOKEN_PATTERN.test(value);
}

function isTextFrameSlice(value: unknown): value is TavernVoicePlaybackTextFrameSliceV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, VOICE_PLAYBACK_TEXT_FRAME_SLICE_KEYS) &&
    typeof value.text === "string" &&
    value.text.length <= MAX_TEXT_SLICE_LENGTH &&
    Number.isSafeInteger(value.startFrame) &&
    (value.startFrame as number) >= 0 &&
    Number.isSafeInteger(value.endFrame) &&
    (value.endFrame as number) > (value.startFrame as number)
  );
}

export function validateVoicePlaybackTextFrameSlices(value: unknown): readonly TavernVoicePlaybackTextFrameSliceV1[] {
  if (!Array.isArray(value) || value.length > MAX_TEXT_FRAMES) throw new TavernProtocolError();
  let previousEnd = 0;
  for (const item of value) {
    if (!isTextFrameSlice(item) || item.startFrame < previousEnd) throw new TavernProtocolError();
    previousEnd = item.endFrame;
  }
  return value as readonly TavernVoicePlaybackTextFrameSliceV1[];
}

export function isVoicePlaybackOpenCommand(value: unknown): value is TavernVoicePlaybackOpenCommandV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeysWithOptional(value, OPEN_COMMAND_OPTIONAL_KEYS, OPEN_COMMAND_REQUIRED_KEYS) &&
      isVoicePlaybackOpaqueId(value.speechJobId) &&
      isNonNegativeSafeInteger(value.playbackEpoch)
    )
  ) {
    return false;
  }
  if (value.textFrameSlices === undefined) return true;
  try {
    validateVoicePlaybackTextFrameSlices(value.textFrameSlices);
    return true;
  } catch {
    return false;
  }
}

export function validateVoicePlaybackOpenCommand(value: unknown): TavernVoicePlaybackOpenCommandV1 {
  if (!isVoicePlaybackOpenCommand(value)) throw new TavernProtocolError();
  return value;
}

export function validateVoicePlaybackOpen(value: unknown): TavernVoicePlaybackOpenV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, OPEN_RESPONSE_KEYS) &&
      value.operation === VOICE_PLAYBACK_OPERATIONS.open &&
      typeof value.streamId === "string" &&
      VOICE_PLAYBACK_STREAM_ID_PATTERN.test(value.streamId) &&
      isVoicePlaybackOpaqueId(value.speechJobId) &&
      isNonNegativeSafeInteger(value.playbackEpoch) &&
      isRecord(value.frameFormat) &&
      hasExactKeys(value.frameFormat, FRAME_FORMAT_KEYS) &&
      value.frameFormat.sampleRate === VOICE_PLAYBACK_SAMPLE_RATE &&
      value.frameFormat.channels === VOICE_PLAYBACK_CHANNELS &&
      value.frameFormat.encoding === VOICE_PLAYBACK_ENCODING
    )
  ) {
    throw new TavernProtocolError();
  }
  return value as unknown as TavernVoicePlaybackOpenV1;
}

export function isVoicePlaybackObserveCommand(value: unknown): value is TavernVoicePlaybackObserveCommandV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, VOICE_PLAYBACK_OBSERVE_COMMAND_KEYS) &&
    isVoicePlaybackOpaqueId(value.speechJobId) &&
    isNonNegativeSafeInteger(value.playbackEpoch) &&
    isNonNegativeSafeInteger(value.framesRendered) &&
    isVoicePlaybackTerminalStatus(value.terminalStatus)
  );
}

export function validateVoicePlaybackObserveCommand(value: unknown): TavernVoicePlaybackObserveCommandV1 {
  if (!isVoicePlaybackObserveCommand(value)) throw new TavernProtocolError();
  return value;
}

export function validateVoicePlaybackObservation(value: unknown): TavernVoicePlaybackObservationV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeysWithOptional(value, OBSERVATION_OPTIONAL_KEYS, OBSERVATION_REQUIRED_KEYS) &&
      isVoicePlaybackOpaqueId(value.speechJobId) &&
      isNonNegativeSafeInteger(value.audioEndMs) &&
      isVoicePlaybackTerminalStatus(value.terminalStatus) &&
      (value.truncatedText === undefined ||
        (typeof value.truncatedText === "string" && value.truncatedText.length <= MAX_OBSERVATION_TEXT_LENGTH))
    )
  ) {
    throw new TavernProtocolError();
  }
  return value as unknown as TavernVoicePlaybackObservationV1;
}

export function validateVoicePlaybackObserve(value: unknown): TavernVoicePlaybackObserveV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, OBSERVE_RESPONSE_KEYS) &&
      value.operation === VOICE_PLAYBACK_OPERATIONS.observe &&
      isRecord(value.observation)
    )
  ) {
    throw new TavernProtocolError();
  }
  const observation = validateVoicePlaybackObservation(value.observation);
  return Object.freeze({ operation: VOICE_PLAYBACK_OPERATIONS.observe, observation });
}

function isProblemBody(value: unknown): value is TavernProblemV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, PROBLEM_KEYS) &&
    typeof value.type === "string" &&
    value.type.length >= 1 &&
    value.type.length <= 256 &&
    typeof value.title === "string" &&
    value.title.length >= 1 &&
    value.title.length <= 256 &&
    typeof value.status === "number" &&
    Number.isSafeInteger(value.status) &&
    value.status >= 400 &&
    value.status <= 599 &&
    typeof value.code === "string" &&
    value.code.length >= 1 &&
    typeof value.requestId === "string" &&
    isOpaqueToken(value.requestId) &&
    typeof value.retryable === "boolean"
  );
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

export type VoicePlaybackOperationObservation = Readonly<{
  operationId: string;
  outcome: "passed";
  projectionRevision?: string;
}>;

export type VoicePlaybackTransport = Readonly<{
  openVoicePlayback(command: TavernVoicePlaybackOpenCommandV1, csrfToken: string): Promise<TavernVoicePlaybackOpenV1>;
  streamVoicePlayback(streamId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<Response>;
  observeVoicePlayback(
    command: TavernVoicePlaybackObserveCommandV1,
    csrfToken: string,
  ): Promise<TavernVoicePlaybackObservationV1>;
}>;

export function createVoicePlaybackTransport(
  fetchLike: typeof fetch = fetch,
  onOperation?: (observation: VoicePlaybackOperationObservation) => void,
): VoicePlaybackTransport {
  if (typeof fetchLike !== "function") throw new TypeError("voice playback transport requires a fetch-like function");
  async function exchange<T>(
    method: string,
    path: string,
    expectedStatus: number,
    decode: (value: unknown) => T,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<T> {
    const init: RequestInit = { method, credentials: "same-origin" };
    if (Object.keys(headers).length > 0) init.headers = headers;
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await fetchLike(path, init);
    const bodyValue = await readJson(response);
    if (!response.ok) {
      if (isProblemBody(bodyValue)) throw new TavernProblemError(bodyValue);
      throw new TavernProtocolError();
    }
    if (response.status !== expectedStatus) throw new TavernProtocolError();
    return decode(bodyValue);
  }
  return Object.freeze({
    async openVoicePlayback(command, csrfToken) {
      if (!(isVoicePlaybackOpenCommand(command) && isOpaqueToken(csrfToken))) throw new TavernProtocolError();
      const result = await exchange(
        "POST",
        "/api/tavern/v1/voice/playback/open",
        200,
        validateVoicePlaybackOpen,
        { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        command,
      );
      onOperation?.({
        operationId: VOICE_PLAYBACK_OPERATIONS.open,
        outcome: "passed",
        projectionRevision: String(result.playbackEpoch),
      });
      return result;
    },
    async streamVoicePlayback(streamId, options = {}) {
      if (typeof streamId !== "string" || !VOICE_PLAYBACK_STREAM_ID_PATTERN.test(streamId)) {
        throw new TavernProtocolError();
      }
      const init: RequestInit = {
        method: "GET",
        credentials: "same-origin",
        headers: { [VOICE_PLAYBACK_STREAM_ID_HEADER]: streamId },
      };
      if (options.signal !== undefined) init.signal = options.signal;
      const response = await fetchLike("/api/tavern/v1/voice/playback/stream", init);
      if (!response.ok) {
        const bodyValue = await readJson(response);
        if (isProblemBody(bodyValue)) throw new TavernProblemError(bodyValue);
        throw new TavernProtocolError();
      }
      if (response.status !== 200) throw new TavernProtocolError();
      return response;
    },
    async observeVoicePlayback(command, csrfToken) {
      if (!(isVoicePlaybackObserveCommand(command) && isOpaqueToken(csrfToken))) throw new TavernProtocolError();
      const result = await exchange(
        "POST",
        "/api/tavern/v1/voice/playback/observe",
        200,
        validateVoicePlaybackObserve,
        { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        command,
      );
      onOperation?.({
        operationId: VOICE_PLAYBACK_OPERATIONS.observe,
        outcome: "passed",
        projectionRevision: String(command.framesRendered),
      });
      return result.observation;
    },
  });
}

export type VoicePlaybackApiMethods = Readonly<{
  openVoicePlayback(command: TavernVoicePlaybackOpenCommandV1, csrfToken: string): Promise<TavernVoicePlaybackOpenV1>;
  streamVoicePlayback(streamId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<Response>;
  observeVoicePlayback(
    command: TavernVoicePlaybackObserveCommandV1,
    csrfToken: string,
  ): Promise<TavernVoicePlaybackObservationV1>;
}>;

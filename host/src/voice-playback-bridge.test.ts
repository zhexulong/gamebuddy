import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { createConnection } from "node:net";
import test from "node:test";

import type { SpeechJobTerminalStatus } from "@gamebuddy/voice-protocol";

import {
  admitVoicePlaybackMutation,
  admitVoicePlaybackStreamRead,
  createVoicePlaybackCapabilityRegistry,
  createVoicePlaybackRoutes,
  createVoicePlaybackStreamId,
  decodeVoicePlaybackFrame,
  encodeVoicePlaybackFrame,
  parseVoicePlaybackBridgeUrl,
  projectVoicePlaybackObservation,
  startVoicePlaybackBridgeIngest,
  validateVoicePlaybackTextFrameSlices,
  VOICE_PLAYBACK_BACKPRESSURE_TIMEOUT_MS,
  VOICE_PLAYBACK_BACKPRESSURE_TERMINAL_STATUS,
  VOICE_PLAYBACK_BYTES_PER_SECOND,
  VOICE_PLAYBACK_FORMAT,
  VOICE_PLAYBACK_FRAME_MAGIC,
  VOICE_PLAYBACK_FRAME_VERSION,
  VOICE_PLAYBACK_MAX_QUEUED_BYTES,
  VOICE_PLAYBACK_MAX_QUEUED_DURATION_MS,
  VOICE_PLAYBACK_NO_STORE_HEADERS,
  VOICE_PLAYBACK_OPERATIONS,
  VOICE_PLAYBACK_STREAM_ID_HEADER,
  VOICE_PLAYBACK_STREAM_ID_PATTERN,
  VOICE_PLAYBACK_TRUNCATION_SUFFIX,
  VoicePlaybackFrameDecoder,
  VoicePlaybackHostStream,
  type VoicePlaybackTextFrameSlice,
} from "./voice-playback-bridge.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

function withDeadline<T>(promise: Promise<T>, label: string, timeoutMs = 5_000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`${label}_timeout`)), timeoutMs);
    }),
  ]);
}

test("playback stream bounds are the frozen 16 kHz mono PCM16LE two-second budget", () => {
  assert.deepEqual(VOICE_PLAYBACK_FORMAT, { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" });
  assert.equal(VOICE_PLAYBACK_BYTES_PER_SECOND, 32_000);
  assert.equal(VOICE_PLAYBACK_MAX_QUEUED_BYTES, 64_000);
  assert.equal(VOICE_PLAYBACK_MAX_QUEUED_BYTES / VOICE_PLAYBACK_BYTES_PER_SECOND, 2);
  assert.equal(VOICE_PLAYBACK_MAX_QUEUED_BYTES / 32, VOICE_PLAYBACK_MAX_QUEUED_DURATION_MS);
  assert.equal(VOICE_PLAYBACK_BACKPRESSURE_TIMEOUT_MS, 2_000);
  assert.equal(VOICE_PLAYBACK_BACKPRESSURE_TERMINAL_STATUS, "cancelled");
  assert.equal(VOICE_PLAYBACK_MAX_QUEUED_DURATION_MS, 2_000);
  assert.match(createVoicePlaybackStreamId(), VOICE_PLAYBACK_STREAM_ID_PATTERN);
  assert.deepEqual(VOICE_PLAYBACK_NO_STORE_HEADERS, { "Cache-Control": "no-store" });
  assert.deepEqual(VOICE_PLAYBACK_OPERATIONS, {
    open: "voice.playback.open",
    stream: "voice.playback.stream",
    observe: "voice.playback.observe",
  });
});

test("playback frame codec round-trips data, cancel and end frames and rejects malformed frames", () => {
  const data = Buffer.alloc(640, 0x22);
  const encoded = encodeVoicePlaybackFrame({
    frameType: "data",
    playbackEpoch: 7,
    frameSequence: 3,
    speechJobId: "speech_1",
    payload: data,
  });
  const decoded = decodeVoicePlaybackFrame(encoded, {
    playbackEpoch: 7,
    speechJobId: "speech_1",
    nextFrameSequence: 3,
  });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;
  assert.equal(decoded.frame.magic, VOICE_PLAYBACK_FRAME_MAGIC);
  assert.equal(decoded.frame.version, VOICE_PLAYBACK_FRAME_VERSION);
  assert.equal(decoded.frame.frameType, "data");
  assert.equal(decoded.frame.playbackEpoch, 7);
  assert.equal(decoded.frame.frameSequence, 3);
  assert.equal(decoded.frame.speechJobId, "speech_1");
  assert.equal(decoded.frame.payloadLength, 640);
  assert.deepEqual(decoded.frame.payload, data);

  const cancel = encodeVoicePlaybackFrame({
    frameType: "cancel",
    playbackEpoch: 7,
    frameSequence: 4,
    speechJobId: "speech_1",
  });
  const decodedCancel = decodeVoicePlaybackFrame(cancel);
  assert.equal(decodedCancel.ok, true);
  if (decodedCancel.ok) {
    assert.equal(decodedCancel.frame.frameType, "cancel");
    assert.equal(decodedCancel.frame.payloadLength, 0);
    assert.equal(decodedCancel.frame.payload.length, 0);
  }
  const end = encodeVoicePlaybackFrame({
    frameType: "end",
    playbackEpoch: 7,
    frameSequence: 5,
    speechJobId: "speech_1",
  });
  const decodedEnd = decodeVoicePlaybackFrame(end);
  assert.equal(decodedEnd.ok, true);
  if (decodedEnd.ok) assert.equal(decodedEnd.frame.frameType, "end");

  assert.throws(
    () =>
      encodeVoicePlaybackFrame({
        frameType: "data",
        playbackEpoch: 7,
        frameSequence: 6,
        speechJobId: "speech_1",
        payload: Buffer.alloc(3),
      }),
    /voice_playback_frame_odd_payload/u,
  );
  assert.throws(
    () =>
      encodeVoicePlaybackFrame({
        frameType: "cancel",
        playbackEpoch: 7,
        frameSequence: 6,
        speechJobId: "speech_1",
        payload: Buffer.alloc(2),
      }),
    /voice_playback_frame_control_payload_present/u,
  );

  const oddPayload = Buffer.from(encoded);
  const speechJobIdLength = oddPayload.readUInt8(22);
  oddPayload.writeUInt32BE(3, 23 + speechJobIdLength);
  assert.deepEqual(decodeVoicePlaybackFrame(oddPayload), { ok: false, reason: "odd_payload_length" });

  const controlWithPayload = Buffer.from(encoded);
  controlWithPayload.writeUInt8(1, 5);
  assert.deepEqual(decodeVoicePlaybackFrame(controlWithPayload), {
    ok: false,
    reason: "control_frame_payload_present",
  });

  const badMagic = Buffer.from(encoded);
  badMagic.write("XXXX", 0, "ascii");
  assert.deepEqual(decodeVoicePlaybackFrame(badMagic), { ok: false, reason: "magic_mismatch" });

  const badVersion = Buffer.from(encoded);
  badVersion.writeUInt8(2, 4);
  assert.deepEqual(decodeVoicePlaybackFrame(badVersion), { ok: false, reason: "version_unsupported" });

  const badType = Buffer.from(encoded);
  badType.writeUInt8(9, 5);
  assert.deepEqual(decodeVoicePlaybackFrame(badType), { ok: false, reason: "frame_type_unsupported" });

  assert.deepEqual(decodeVoicePlaybackFrame(encoded, { playbackEpoch: 8 }), {
    ok: false,
    reason: "epoch_mismatch",
  });
  assert.deepEqual(decodeVoicePlaybackFrame(encoded, { playbackEpoch: 7, nextFrameSequence: 4 }), {
    ok: false,
    reason: "sequence_mismatch",
  });
  assert.deepEqual(decodeVoicePlaybackFrame(encoded, { playbackEpoch: 7, speechJobId: "speech_2" }), {
    ok: false,
    reason: "speech_job_id_mismatch",
  });
  assert.deepEqual(decodeVoicePlaybackFrame(encoded.subarray(0, 20)), {
    ok: false,
    reason: "frame_too_short",
  });
  const truncatedPayload = encoded.subarray(0, encoded.length - 2);
  assert.deepEqual(decodeVoicePlaybackFrame(truncatedPayload), {
    ok: false,
    reason: "payload_length_mismatch",
  });
});

test("streaming frame decoder accepts chunked frames and rejects out-of-order or foreign-epoch frames", () => {
  const frames = [
    encodeVoicePlaybackFrame({
      frameType: "data",
      playbackEpoch: 11,
      frameSequence: 0,
      speechJobId: "speech_stream",
      payload: Buffer.alloc(640, 0x01),
    }),
    encodeVoicePlaybackFrame({
      frameType: "data",
      playbackEpoch: 11,
      frameSequence: 1,
      speechJobId: "speech_stream",
      payload: Buffer.alloc(4, 0x02),
    }),
    encodeVoicePlaybackFrame({
      frameType: "end",
      playbackEpoch: 11,
      frameSequence: 2,
      speechJobId: "speech_stream",
    }),
  ];
  const combined = Buffer.concat(frames);
  const decoder = new VoicePlaybackFrameDecoder({
    playbackEpoch: 11,
    speechJobId: "speech_stream",
    nextFrameSequence: 0,
  });
  const first = decoder.push(combined.subarray(0, 100));
  assert.equal(first.ok, true);
  if (first.ok) assert.equal(first.frames.length, 0);
  const second = decoder.push(combined.subarray(100));
  assert.equal(second.ok, true);
  if (second.ok) {
    assert.deepEqual(
      second.frames.map((frame) => [frame.frameType, frame.frameSequence]),
      [
        ["data", 0],
        ["data", 1],
        ["end", 2],
      ],
    );
  }

  const outOfOrderDecoder = new VoicePlaybackFrameDecoder({ playbackEpoch: 11, nextFrameSequence: 0 });
  const outOfOrder = outOfOrderDecoder.push(frames[1]!);
  assert.deepEqual(outOfOrder, { ok: false, reason: "sequence_mismatch" });
  assert.deepEqual(outOfOrderDecoder.push(frames[2]!), { ok: false, reason: "sequence_mismatch" });

  const foreignEpochDecoder = new VoicePlaybackFrameDecoder({ playbackEpoch: 12, nextFrameSequence: 0 });
  assert.deepEqual(foreignEpochDecoder.push(frames[0]!), { ok: false, reason: "epoch_mismatch" });
});

test("host playback queue enforces the 2.0 s byte ceiling and fails closed on overflow", () => {
  const stream = new VoicePlaybackHostStream({
    sessionId: "session_1",
    speechJobId: "speech_overflow",
    playbackEpoch: 2,
  });
  try {
    const pcm = Buffer.alloc(VOICE_PLAYBACK_MAX_QUEUED_BYTES, 0x10);
    const accepted = stream.pushPcm(pcm);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.ok ? accepted.frames.length : 0, 100);
    assert.equal(stream.queuedBytes, VOICE_PLAYBACK_MAX_QUEUED_BYTES);
    assert.equal(stream.desiredSize, 0);
    const overflow = stream.pushPcm(Buffer.alloc(2));
    assert.equal(overflow.ok, false);
    if (!overflow.ok) {
      assert.equal(overflow.reason, "backpressure_overflow");
      assert.equal(overflow.terminalStatus, "cancelled");
    }
    assert.equal(stream.queuedBytes, 0);
    assert.equal(stream.terminalStatus, "cancelled");
    assert.equal(stream.terminalReason, "backpressure_overflow");
    const cancelFrame = stream.takeFrame();
    assert.ok(cancelFrame !== undefined);
    assert.equal(cancelFrame!.frameType, "cancel");
    assert.equal(cancelFrame!.payload.length, 0);
    assert.equal(cancelFrame!.frameSequence, 0, "undelivered queued frames leave no sequence gap for the consumer");
    assert.equal(stream.takeFrame(), undefined);
  } finally {
    stream.dispose();
  }
});

test("host playback queue cancels a stalled consumer after the backpressure timeout and clears on drain progress", async () => {
  const stalled = new VoicePlaybackHostStream({
    sessionId: "session_1",
    speechJobId: "speech_timeout",
    playbackEpoch: 3,
    backpressureTimeoutMs: 30,
  });
  try {
    const accepted = stalled.pushPcm(Buffer.alloc(640, 0x33));
    assert.equal(accepted.ok, true);
    await delay(80);
    assert.equal(stalled.terminalStatus, "cancelled");
    assert.equal(stalled.terminalReason, "backpressure_timeout");
    assert.equal(stalled.queuedBytes, 0);
    const cancelFrame = stalled.takeFrame();
    assert.equal(cancelFrame?.frameType, "cancel");
  } finally {
    stalled.dispose();
  }

  const drained = new VoicePlaybackHostStream({
    sessionId: "session_1",
    speechJobId: "speech_drained",
    playbackEpoch: 3,
    backpressureTimeoutMs: 30,
  });
  try {
    assert.equal(drained.pushPcm(Buffer.alloc(1280, 0x44)).ok, true);
    assert.equal(drained.takeFrame()?.frameType, "data");
    const remaining = drained.takeFrame();
    assert.equal(remaining?.frameType, "data");
    assert.equal(drained.queuedBytes, 0);
    await delay(60);
    assert.equal(drained.terminalStatus, undefined);
    assert.equal(drained.pushPcm(Buffer.alloc(16, 0x55)).ok, true);
    assert.equal(drained.queuedBytes, 16);
  } finally {
    drained.dispose();
  }
});

test("host playback stream completion, cancellation, and odd PCM fail closed with monotonic control frames", () => {
  const completed = new VoicePlaybackHostStream({
    sessionId: "session_1",
    speechJobId: "speech_complete",
    playbackEpoch: 4,
  });
  try {
    assert.equal(completed.pushPcm(Buffer.alloc(1280, 0x01)).ok, true);
    assert.equal(completed.end(), true);
    assert.equal(completed.end(), false);
    const endedPush = completed.pushPcm(Buffer.alloc(2));
    assert.equal(endedPush.ok, false);
    if (!endedPush.ok) assert.equal(endedPush.reason, "stream_ending");
    const data0 = completed.takeFrame();
    const data1 = completed.takeFrame();
    const endFrame = completed.takeFrame();
    assert.equal(data0?.frameType, "data");
    assert.equal(data1?.frameType, "data");
    assert.equal(endFrame?.frameType, "end");
    assert.deepEqual([data0?.frameSequence, data1?.frameSequence, endFrame?.frameSequence], [0, 1, 2]);
    assert.equal(completed.terminalStatus, "completed");
    assert.equal(completed.terminalReason, "completed");
    assert.equal(completed.takeFrame(), undefined);
    assert.equal(completed.cancel(), false);
  } finally {
    completed.dispose();
  }

  const cancelled = new VoicePlaybackHostStream({
    sessionId: "session_1",
    speechJobId: "speech_cancel",
    playbackEpoch: 4,
  });
  try {
    assert.equal(cancelled.pushPcm(Buffer.alloc(1280, 0x02)).ok, true);
    assert.equal(cancelled.cancel(), true);
    assert.equal(cancelled.cancel(), false);
    assert.equal(cancelled.queuedBytes, 0);
    const cancelFrame = cancelled.takeFrame();
    assert.equal(cancelFrame?.frameType, "cancel");
    assert.equal(cancelFrame?.frameSequence, 0);
    assert.equal(cancelled.terminalStatus, "cancelled");
    assert.equal(cancelled.takeFrame(), undefined);
  } finally {
    cancelled.dispose();
  }

  const odd = new VoicePlaybackHostStream({
    sessionId: "session_1",
    speechJobId: "speech_odd",
    playbackEpoch: 4,
  });
  try {
    const rejected = odd.pushPcm(Buffer.alloc(3, 0x03));
    assert.equal(rejected.ok, false);
    if (!rejected.ok) {
      assert.equal(rejected.reason, "odd_pcm_length");
      assert.equal(rejected.terminalStatus, "failed_before_side_effect");
    }
    assert.equal(odd.terminalStatus, "failed_before_side_effect");
    assert.equal(odd.terminalReason, "odd_pcm_length");
    assert.equal(odd.queuedBytes, 0);
    assert.equal(odd.takeFrame()?.frameType, "cancel");
  } finally {
    odd.dispose();
  }
});

test("stream capability registry binds one opaque streamId to session, job, and epoch", async () => {
  const registry = createVoicePlaybackCapabilityRegistry();
  const binding = { sessionId: "session_1", speechJobId: "speech_registry", playbackEpoch: 5 };
  const stream = registry.open(binding);
  assert.match(stream.streamId, VOICE_PLAYBACK_STREAM_ID_PATTERN);
  assert.equal(registry.size(), 1);
  assert.equal(registry.get(stream.streamId), stream);
  assert.equal(registry.resolveBinding(stream.streamId, binding), stream);
  assert.equal(
    registry.resolveBinding(stream.streamId, { ...binding, playbackEpoch: 6 }),
    undefined,
    "epoch is part of the capability binding",
  );
  assert.equal(registry.resolveBinding(stream.streamId, { ...binding, speechJobId: "speech_other" }), undefined);
  assert.equal(registry.resolveBinding(stream.streamId, { ...binding, sessionId: "session_2" }), undefined);
  assert.equal(registry.resolveForSession(stream.streamId, "session_1"), stream);
  assert.equal(registry.resolveForSession(stream.streamId, "session_2"), undefined);
  assert.equal(registry.find("session_1", "speech_registry", 5), stream);
  assert.equal(registry.find("session_1", "speech_registry", 6), undefined);
  assert.throws(() => registry.open(binding), /voice_playback_binding_in_use/u);
  assert.equal(registry.release(stream.streamId), true);
  assert.equal(registry.release(stream.streamId), false);
  assert.equal(registry.size(), 0);
  assert.equal(stream.terminalStatus, "cancelled");
  assert.equal(stream.terminalReason, "stream_released");

  const first = registry.open({ sessionId: "session_1", speechJobId: "speech_a", playbackEpoch: 1 });
  registry.open({ sessionId: "session_1", speechJobId: "speech_b", playbackEpoch: 1 });
  registry.open({ sessionId: "session_2", speechJobId: "speech_c", playbackEpoch: 1 });
  assert.equal(registry.cancelForSession("session_1"), 2);
  assert.equal(first.terminalStatus, "cancelled");
  await registry.close();
  assert.equal(registry.size(), 0);
});

type FakeSession = Readonly<{ sessionId: string; csrf: string }>;

function fakeRequest(headers: Record<string, string>): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

const ORIGIN = "http://127.0.0.1:4321";

function mutationHeaders(csrf: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    cookie: "sid=session_1",
    "x-csrf-token": csrf,
    ...overrides,
  };
}

function readHeaders(cookie: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    "sec-fetch-site": "same-origin",
    cookie,
    ...overrides,
  };
}

function authenticate(request: IncomingMessage): FakeSession | null {
  if (request.headers.cookie === "sid=session_1") return { sessionId: "session_1", csrf: "csrf_ok" };
  if (request.headers.cookie === "sid=session_2") return { sessionId: "session_2", csrf: "csrf_2" };
  return null;
}

test("playback route seams reuse same-origin, cookie and CSRF admission and never expose CORS", () => {
  const registry = createVoicePlaybackCapabilityRegistry();
  const routes = createVoicePlaybackRoutes<FakeSession>({
    origin: ORIGIN,
    authenticate: (request) => authenticate(request),
    csrfOf: (session) => session.csrf,
    sessionIdOf: (session) => session.sessionId,
    registry,
  });
  const url = new URL("http://127.0.0.1:4321/api/voice/playback/open");
  const body = { speechJobId: "speech_route", playbackEpoch: 9 };

  assert.deepEqual(
    admitVoicePlaybackMutation(
      fakeRequest({}),
      url,
      ORIGIN,
      (request) => authenticate(request),
      (session) => session.csrf,
    ),
    { ok: false, status: 401, code: "unauthorized" },
  );
  assert.deepEqual(
    admitVoicePlaybackStreamRead(fakeRequest({}), url, ORIGIN, (request) => authenticate(request)),
    {
      ok: false,
      status: 401,
      code: "unauthorized",
    },
  );

  const crossPort = routes.open(fakeRequest(mutationHeaders("csrf_ok", { "sec-fetch-site": "same-site" })), url, body);
  assert.equal(crossPort.ok, false);
  if (!crossPort.ok) {
    assert.equal(crossPort.status, 401);
    assert.equal(crossPort.code, "unauthorized");
  }
  const missingCsrf = routes.open(fakeRequest(mutationHeaders("wrong")), url, body);
  assert.equal(missingCsrf.ok, false);
  if (!missingCsrf.ok) assert.equal(missingCsrf.code, "csrf_failed");
  const query = routes.open(fakeRequest(mutationHeaders("csrf_ok")), new URL(`${url.href}?x=1`), body);
  assert.equal(query.ok, false);
  if (!query.ok) assert.equal(query.code, "unauthorized");
  const invalidBody = routes.open(fakeRequest(mutationHeaders("csrf_ok")), url, { speechJobId: "speech_route" });
  assert.equal(invalidBody.ok, false);
  if (!invalidBody.ok) assert.equal(invalidBody.code, "invalid_request");

  const opened = routes.open(fakeRequest(mutationHeaders("csrf_ok")), url, body);
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.equal(opened.operation, VOICE_PLAYBACK_OPERATIONS.open);
  assert.equal(opened.frameFormat, VOICE_PLAYBACK_FORMAT);
  assert.equal(opened.responseHeaders["Cache-Control"], "no-store");
  assert.equal(
    Object.keys(opened.responseHeaders).some((key) => key.toLowerCase().startsWith("access-control-")),
    false,
  );
  assert.match(opened.streamId, VOICE_PLAYBACK_STREAM_ID_PATTERN);

  const duplicate = routes.open(fakeRequest(mutationHeaders("csrf_ok")), url, body);
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) {
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.code, "stream_binding_conflict");
  }

  const streamUrl = new URL(`http://127.0.0.1:4321/api/voice/playback/stream/${opened.streamId}`);
  const foreignSession = routes.stream(fakeRequest(readHeaders("sid=session_2")), streamUrl);
  assert.equal(foreignSession.ok, false);
  if (!foreignSession.ok) assert.equal(foreignSession.code, "stream_not_found");
  const wrongOrigin = routes.stream(
    fakeRequest(readHeaders("sid=session_1", { origin: "http://127.0.0.1:9999" })),
    streamUrl,
  );
  assert.equal(wrongOrigin.ok, false);
  if (!wrongOrigin.ok) assert.equal(wrongOrigin.code, "unauthorized");
  const queryStream = routes.stream(
    fakeRequest(readHeaders("sid=session_1")),
    new URL(`${streamUrl.href}?streamId=${opened.streamId}`),
  );
  assert.equal(queryStream.ok, false);
  if (!queryStream.ok) assert.equal(queryStream.code, "unauthorized");

  const byPath = routes.stream(fakeRequest(readHeaders("sid=session_1")), streamUrl);
  assert.equal(byPath.ok, true);
  if (byPath.ok) {
    assert.equal(byPath.operation, VOICE_PLAYBACK_OPERATIONS.stream);
    assert.equal(byPath.stream.streamId, opened.streamId);
    assert.equal(byPath.responseHeaders["Cache-Control"], "no-store");
  }
  const byHeader = routes.stream(
    fakeRequest(readHeaders("sid=session_1", { [VOICE_PLAYBACK_STREAM_ID_HEADER]: opened.streamId })),
    new URL("http://127.0.0.1:4321/api/voice/playback/stream"),
  );
  assert.equal(byHeader.ok, true);

  const observeUrl = new URL("http://127.0.0.1:4321/api/voice/playback/observe");
  const observeBody = {
    speechJobId: "speech_route",
    playbackEpoch: 9,
    framesRendered: 16_000,
    terminalStatus: "cancelled",
  };
  const observeWrongCsrf = routes.observe(fakeRequest(mutationHeaders("wrong")), observeUrl, observeBody);
  assert.equal(observeWrongCsrf.ok, false);
  if (!observeWrongCsrf.ok) assert.equal(observeWrongCsrf.code, "csrf_failed");
  const observed = routes.observe(fakeRequest(mutationHeaders("csrf_ok")), observeUrl, observeBody);
  assert.equal(observed.ok, true);
  assert.equal(registry.size(), 0);
  if (observed.ok) {
    assert.equal(observed.operation, VOICE_PLAYBACK_OPERATIONS.observe);
    assert.equal(observed.responseHeaders["Cache-Control"], "no-store");
    assert.deepEqual(observed.observation, {
      speechJobId: "speech_route",
      audioEndMs: 1_000,
      terminalStatus: "cancelled",
    });
  }
  const secondObserve = routes.observe(fakeRequest(mutationHeaders("csrf_ok")), observeUrl, observeBody);
  assert.equal(secondObserve.ok, false);
  if (!secondObserve.ok) assert.equal(secondObserve.code, "stream_not_found");
});

test("playback routes project authoritative framesRendered and text slices without playedBytes", () => {
  const registry = createVoicePlaybackCapabilityRegistry();
  const slices: readonly VoicePlaybackTextFrameSlice[] = [
    { text: "早上好", startFrame: 0, endFrame: 16_000 },
    { text: "欢迎回来", startFrame: 16_000, endFrame: 32_000 },
  ];
  const routes = createVoicePlaybackRoutes<FakeSession>({
    origin: ORIGIN,
    authenticate: (request) => authenticate(request),
    csrfOf: (session) => session.csrf,
    sessionIdOf: (session) => session.sessionId,
    registry,
  });
  const opened = routes.open(fakeRequest(mutationHeaders("csrf_ok")), new URL(`${ORIGIN}/api/voice/playback/open`), {
    speechJobId: "speech_observe",
    playbackEpoch: 1,
    textFrameSlices: slices,
  });
  assert.equal(opened.ok, true);
  const observed = routes.observe(
    fakeRequest(mutationHeaders("csrf_ok")),
    new URL(`${ORIGIN}/api/voice/playback/observe`),
    {
      speechJobId: "speech_observe",
      playbackEpoch: 1,
      framesRendered: 24_000,
      terminalStatus: "cancelled",
    },
  );
  assert.equal(observed.ok, true);
  if (observed.ok) {
    assert.deepEqual(observed.observation, {
      speechJobId: "speech_observe",
      audioEndMs: 1_500,
      truncatedText: "早上好欢迎...[被打断]",
      terminalStatus: "cancelled",
    });
    assert.equal("playedBytes" in observed.observation, false);
  }
});

test("WebAudio observation projection derives audioEndMs from framesRendered and truncates from frame slices only", () => {
  const slices: readonly VoicePlaybackTextFrameSlice[] = [
    { text: "早上好", startFrame: 0, endFrame: 16_000 },
    { text: "欢迎回来", startFrame: 16_000, endFrame: 32_000 },
  ];
  assert.deepEqual(
    projectVoicePlaybackObservation({
      speechJobId: "speech_projection",
      framesRendered: 0,
      textFrameSlices: slices,
      terminalStatus: "cancelled",
    }),
    {
      speechJobId: "speech_projection",
      audioEndMs: 0,
      truncatedText: VOICE_PLAYBACK_TRUNCATION_SUFFIX,
      terminalStatus: "cancelled",
    },
  );
  assert.deepEqual(
    projectVoicePlaybackObservation({
      speechJobId: "speech_projection",
      framesRendered: 8_000,
      textFrameSlices: slices,
      terminalStatus: "cancelled",
    }),
    {
      speechJobId: "speech_projection",
      audioEndMs: 500,
      truncatedText: "早...[被打断]",
      terminalStatus: "cancelled",
    },
  );
  assert.deepEqual(
    projectVoicePlaybackObservation({
      speechJobId: "speech_projection",
      framesRendered: 16_000,
      textFrameSlices: slices,
      terminalStatus: "cancelled",
    }),
    {
      speechJobId: "speech_projection",
      audioEndMs: 1_000,
      truncatedText: "早上好...[被打断]",
      terminalStatus: "cancelled",
    },
  );
  assert.deepEqual(
    projectVoicePlaybackObservation({
      speechJobId: "speech_projection",
      framesRendered: 24_000,
      textFrameSlices: slices,
      terminalStatus: "failed_before_side_effect",
    }),
    {
      speechJobId: "speech_projection",
      audioEndMs: 1_500,
      truncatedText: "早上好欢迎...[被打断]",
      terminalStatus: "failed_before_side_effect",
    },
  );
  const fullFrames = projectVoicePlaybackObservation({
    speechJobId: "speech_projection",
    framesRendered: 32_000,
    textFrameSlices: slices,
    terminalStatus: "cancelled",
  });
  assert.deepEqual(fullFrames, {
    speechJobId: "speech_projection",
    audioEndMs: 2_000,
    terminalStatus: "cancelled",
  });
  assert.equal("truncatedText" in fullFrames, false);

  const beyondExpected = projectVoicePlaybackObservation({
    speechJobId: "speech_projection",
    framesRendered: 40_000,
    textFrameSlices: slices,
    terminalStatus: "completed",
  });
  assert.equal(beyondExpected.audioEndMs, 2_500);
  assert.equal("truncatedText" in beyondExpected, false);

  const surrogateSafe = projectVoicePlaybackObservation({
    speechJobId: "speech_surrogate",
    framesRendered: 50,
    textFrameSlices: [{ text: "😀好", startFrame: 0, endFrame: 100 }],
    terminalStatus: "cancelled",
  });
  assert.equal(surrogateSafe.truncatedText, VOICE_PLAYBACK_TRUNCATION_SUFFIX);

  assert.throws(
    () =>
      projectVoicePlaybackObservation({
        speechJobId: "speech_projection",
        framesRendered: -1,
        terminalStatus: "cancelled",
      }),
    /voice_playback_observation_frames_rendered_invalid/u,
  );
  assert.throws(
    () =>
      projectVoicePlaybackObservation({
        speechJobId: "speech_projection",
        framesRendered: 1,
        terminalStatus: "not_a_status" as SpeechJobTerminalStatus,
      }),
    /voice_playback_observation_terminal_status_invalid/u,
  );
  assert.throws(
    () =>
      validateVoicePlaybackTextFrameSlices([
        { text: "a", startFrame: 0, endFrame: 100 },
        { text: "b", startFrame: 99, endFrame: 200 },
      ]),
    /voice_playback_text_slices_invalid/u,
  );
  assert.throws(
    () => validateVoicePlaybackTextFrameSlices([{ text: "a", startFrame: 10, endFrame: 10 }]),
    /voice_playback_text_slices_invalid/u,
  );
});

test("voice playback bridge ingest authenticates loopback frames, rejects bad tokens, and streams into the shared registry", async () => {
  assert.deepEqual(parseVoicePlaybackBridgeUrl("tcp://127.0.0.1:49811"), { host: "127.0.0.1", port: 49811 });
  assert.throws(() => parseVoicePlaybackBridgeUrl("http://127.0.0.1:49811"), /voice_playback_bridge_url_invalid/);
  assert.throws(() => parseVoicePlaybackBridgeUrl("tcp://127.0.0.2:49811"), /voice_playback_bridge_url_invalid/);

  const registry = createVoicePlaybackCapabilityRegistry();
  const token = "bridge_secret_token_0123456789ab";
  const ingest = await startVoicePlaybackBridgeIngest({ registry, token, port: 0 });
  try {
    const stream = registry.open({
      sessionId: "desktop_session",
      speechJobId: "speech_ingest_1",
      playbackEpoch: 4,
    });

    const badSocket = createConnection({ host: ingest.host, port: ingest.port });
    const badReply = await withDeadline(
      new Promise<string>((resolveReply) => {
        let buf = "";
        badSocket.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          if (buf.includes("\n")) resolveReply(buf.trim());
        });
        badSocket.write(`${JSON.stringify({ type: "hello", token: "wrong_token_0123456789abcdefgh" })}\n`);
      }),
      "voice_playback_bad_auth_reply",
    );
    badSocket.destroy();
    assert.deepEqual(JSON.parse(badReply), { type: "reject", reason: "auth_failed" });

    const socket = createConnection({ host: ingest.host, port: ingest.port });
    const lines: string[] = [];
    await withDeadline(
      new Promise<void>((resolveDone, rejectDone) => {
        let buf = "";
        socket.on("error", rejectDone);
        socket.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          let idx = buf.indexOf("\n");
          while (idx >= 0) {
            lines.push(buf.slice(0, idx));
            buf = buf.slice(idx + 1);
            idx = buf.indexOf("\n");
          }
          if (lines.length === 1) {
            socket.write(
              `${JSON.stringify({ type: "probe", requestId: "probe_12345", payloadBase64: Buffer.from([1, 0, 2, 0]).toString("base64") })}\n`,
            );
          } else if (lines.length === 2) {
            const pcm = Buffer.alloc(640, 1);
            socket.write(
              `${JSON.stringify({
                type: "pcm",
                speechJobId: "speech_ingest_1",
                playbackEpoch: 4,
                payloadBase64: pcm.toString("base64"),
              })}\n`,
            );
            socket.write(`${JSON.stringify({ type: "end", speechJobId: "speech_ingest_1", playbackEpoch: 4 })}\n`);
            resolveDone();
          }
        });
        socket.write(`${JSON.stringify({ type: "hello", token })}\n`);
      }),
      "voice_playback_ingest_frames",
    );
    for (let i = 0; i < 40 && stream.queuedBytes === 0; i += 1) {
      await delay(10);
    }
    for (let i = 0; i < 40; i += 1) {
      const firstFrame = stream.takeFrame();
      if (firstFrame !== undefined) {
        assert.equal(firstFrame.frameType, "data");
        assert.equal(firstFrame.payloadLength, 640);
        break;
      }
      await delay(10);
    }
    let secondFrame;
    for (let i = 0; i < 40; i += 1) {
      secondFrame = stream.takeFrame();
      if (secondFrame !== undefined) break;
      await delay(10);
    }
    socket.destroy();
    assert.deepEqual(JSON.parse(lines[0]!), { type: "ready" });
    assert.deepEqual(JSON.parse(lines[1]!), { type: "ack", requestId: "probe_12345" });
    assert.equal(secondFrame?.frameType, "end");
    assert.equal(stream.terminalStatus, "completed");
    assert.equal(stream.takeFrame(), undefined);
  } finally {
    await ingest.close();
    await registry.close();
  }
});

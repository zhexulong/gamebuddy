import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeVoicePlaybackFrame,
  encodeVoicePlaybackFrame,
  resolveSameOriginWorkletUrl,
  type TavernVoicePlaybackObserveCommandV1,
  type TavernVoicePlaybackOpenCommandV1,
  VOICE_PLAYBACK_HEADROOM_GAIN,
  VOICE_PLAYBACK_OPERATIONS,
  VOICE_PLAYBACK_SAMPLE_RATE,
  VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME,
  type VoiceAudioWorkletNodeLike,
  type VoiceAudioWorkletPortLike,
  type VoiceGainNodeLike,
  type VoicePlaybackAudioContextLike,
  VoicePlaybackClient,
  VoicePlaybackFrameDecoder,
  type VoicePlaybackTransport,
} from "./voice-playback-bridge";
import { decodePcm16LeToFloat32 } from "./voice-playback-protocol";
import { VoicePlaybackWorkletCore } from "./voice-playback-worklet";

const JOB_ID = "speech-job-1";

function pcm16Payload(samples: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-32768, Math.min(32767, Math.round(samples[index]! * 32767)));
    view.setInt16(index * 2, value, true);
  }
  return bytes;
}

void test("GBPB frame encode/decode matches the host wire shape and fails closed on every drift", () => {
  const payload = new Uint8Array([1, 2, 3, 4]);
  const encoded = encodeVoicePlaybackFrame({
    frameType: "data",
    playbackEpoch: 9,
    frameSequence: 3,
    speechJobId: JOB_ID,
    payload,
  });
  assert.equal(String.fromCharCode(...encoded.slice(0, 4)), "GBPB");
  assert.equal(encoded[4], 1);
  assert.equal(encoded[5], 0);
  const decoded = decodeVoicePlaybackFrame(encoded, {
    playbackEpoch: 9,
    speechJobId: JOB_ID,
    nextFrameSequence: 3,
  });
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;
  assert.equal(decoded.frame.frameType, "data");
  assert.equal(decoded.frame.playbackEpoch, 9);
  assert.equal(decoded.frame.frameSequence, 3);
  assert.equal(decoded.frame.speechJobId, JOB_ID);
  assert.deepEqual([...decoded.frame.payload], [1, 2, 3, 4]);

  assert.deepEqual(decodeVoicePlaybackFrame(new Uint8Array(4)), { ok: false, reason: "frame_too_short" });
  const badMagic = encoded.slice();
  badMagic[0] = 0;
  assert.deepEqual(decodeVoicePlaybackFrame(badMagic), { ok: false, reason: "magic_mismatch" });
  const badVersion = encoded.slice();
  badVersion[4] = 2;
  assert.deepEqual(decodeVoicePlaybackFrame(badVersion), { ok: false, reason: "version_unsupported" });
  const badType = encoded.slice();
  badType[5] = 9;
  assert.deepEqual(decodeVoicePlaybackFrame(badType), { ok: false, reason: "frame_type_unsupported" });
  assert.deepEqual(decodeVoicePlaybackFrame(encoded, { playbackEpoch: 8 }), { ok: false, reason: "epoch_mismatch" });
  assert.deepEqual(decodeVoicePlaybackFrame(encoded, { playbackEpoch: 9, speechJobId: "other" }), {
    ok: false,
    reason: "speech_job_id_mismatch",
  });
  assert.deepEqual(decodeVoicePlaybackFrame(encoded, { playbackEpoch: 9, nextFrameSequence: 4 }), {
    ok: false,
    reason: "sequence_mismatch",
  });
  const odd = encoded.slice(0, encoded.length - 1);
  new DataView(odd.buffer).setUint32(23 + JOB_ID.length, 3, false);
  assert.deepEqual(decodeVoicePlaybackFrame(odd), { ok: false, reason: "odd_payload_length" });
  const controlPayload = encodeVoicePlaybackFrame({
    frameType: "end",
    playbackEpoch: 9,
    frameSequence: 4,
    speechJobId: JOB_ID,
  });
  const withPayload = new Uint8Array(controlPayload.length + 2);
  withPayload.set(controlPayload);
  new DataView(withPayload.buffer).setUint32(23 + JOB_ID.length, 2, false);
  assert.deepEqual(decodeVoicePlaybackFrame(withPayload), {
    ok: false,
    reason: "control_frame_payload_present",
  });
  assert.deepEqual(decodeVoicePlaybackFrame(encoded.slice(0, encoded.length - 1), undefined), {
    ok: false,
    reason: "payload_length_mismatch",
  });
  assert.throws(
    () =>
      encodeVoicePlaybackFrame({
        frameType: "data",
        playbackEpoch: 9,
        frameSequence: 4,
        speechJobId: JOB_ID,
        payload: new Uint8Array([1]),
      }),
    /voice_playback_frame_odd_payload/,
  );
  assert.throws(
    () =>
      encodeVoicePlaybackFrame({
        frameType: "end",
        playbackEpoch: 9,
        frameSequence: 5,
        speechJobId: JOB_ID,
        payload: new Uint8Array([1, 2]),
      }),
    /voice_playback_frame_control_payload_present/,
  );
});

void test("streaming GBPB decoder carries split frames and keeps sequence/epoch/job checks", () => {
  const first = encodeVoicePlaybackFrame({
    frameType: "data",
    playbackEpoch: 2,
    frameSequence: 0,
    speechJobId: JOB_ID,
    payload: new Uint8Array([0, 0, 1, 0]),
  });
  const second = encodeVoicePlaybackFrame({
    frameType: "end",
    playbackEpoch: 2,
    frameSequence: 1,
    speechJobId: JOB_ID,
  });
  const merged = new Uint8Array(first.length + second.length);
  merged.set(first, 0);
  merged.set(second, first.length);
  const decoder = new VoicePlaybackFrameDecoder({
    playbackEpoch: 2,
    speechJobId: JOB_ID,
    nextFrameSequence: 0,
  });
  const partial = decoder.push(merged.subarray(0, 7));
  assert.equal(partial.ok, true);
  if (partial.ok) assert.equal(partial.frames.length, 0);
  const rest = decoder.push(merged.subarray(7));
  assert.equal(rest.ok, true);
  if (rest.ok) {
    assert.deepEqual(
      rest.frames.map((frame) => [frame.frameType, frame.frameSequence]),
      [
        ["data", 0],
        ["end", 1],
      ],
    );
  }
  const failed = new VoicePlaybackFrameDecoder({ playbackEpoch: 2, nextFrameSequence: 0 });
  assert.deepEqual(failed.push(new Uint8Array(23)), { ok: false, reason: "magic_mismatch" });
  assert.deepEqual(failed.push(new Uint8Array(0)), { ok: false, reason: "magic_mismatch" });
});

void test("worklet core bounds its ring buffer, renders frames, and supports GBPB/cancel/reset", () => {
  const core = new VoicePlaybackWorkletCore({ capacityFrames: 8 });
  assert.equal(core.enqueueFloat32(new Float32Array([1, 2, 3, 4, 5, 6])), 0);
  assert.equal(core.enqueueFloat32(new Float32Array([7, 8, 9, 10, 11, 12])), 4);
  assert.equal(core.queuedFrames, 8);
  assert.equal(core.droppedFrames, 4);
  const firstOutput = new Float32Array(4);
  const firstRender = core.render(firstOutput);
  assert.equal(firstRender.rendered, 4);
  assert.equal(firstRender.terminalStatus, undefined);
  assert.deepEqual([...firstOutput], [5, 6, 7, 8]);
  assert.equal(core.framesRendered, 4);
  core.markEnding();
  const secondOutput = new Float32Array(8);
  const secondRender = core.render(secondOutput);
  assert.equal(secondRender.rendered, 4);
  assert.equal(secondRender.terminalStatus, "completed");
  assert.deepEqual([...secondOutput], [9, 10, 11, 12, 0, 0, 0, 0]);
  assert.equal(core.framesRendered, 8);
  const afterEnd = new Float32Array(4);
  assert.equal(core.render(afterEnd).rendered, 0);
  assert.deepEqual([...afterEnd], [0, 0, 0, 0]);

  core.reset();
  assert.equal(core.framesRendered, 0);
  assert.equal(core.queuedFrames, 0);
  core.enqueueFloat32(new Float32Array([1, 2]));
  const cancelled = core.cancel();
  assert.equal(cancelled.terminalStatus, "cancelled");
  assert.equal(cancelled.framesRendered, 0);
  assert.equal(core.queuedFrames, 0);
  assert.equal(core.isEnded, true);

  core.reset();
  const pcm = pcm16Payload([0, 0.5, -0.5, 1]);
  const dataFrame = encodeVoicePlaybackFrame({
    frameType: "data",
    playbackEpoch: 1,
    frameSequence: 0,
    speechJobId: JOB_ID,
    payload: pcm,
  });
  const gpbpResult = core.enqueueGpbpBytes(dataFrame);
  assert.deepEqual(gpbpResult, { ok: true, frames: 1 });
  const output = new Float32Array(4);
  assert.equal(core.render(output).rendered, 4);
  assert.deepEqual([...output], [...decodePcm16LeToFloat32(pcm)]);
  const endFrame = encodeVoicePlaybackFrame({
    frameType: "end",
    playbackEpoch: 1,
    frameSequence: 1,
    speechJobId: JOB_ID,
  });
  assert.deepEqual(core.enqueueGpbpBytes(endFrame), { ok: true, frames: 0 });
  assert.equal(core.render(new Float32Array(4)).terminalStatus, "completed");

  core.reset();
  const cancelFrame = encodeVoicePlaybackFrame({
    frameType: "cancel",
    playbackEpoch: 1,
    frameSequence: 0,
    speechJobId: JOB_ID,
  });
  const cancelledResult = core.enqueueGpbpBytes(cancelFrame);
  assert.equal(cancelledResult.ok, true);
  if (cancelledResult.ok) assert.equal(cancelledResult.terminalStatus, "cancelled");

  core.reset();
  const bad = dataFrame.slice();
  bad[0] = 0;
  const badResult = core.enqueueGpbpBytes(bad);
  assert.equal(badResult.ok, false);
  if (!badResult.ok) assert.equal(badResult.reason, "magic_mismatch");
  assert.equal(VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME, "gamebuddy-voice-playback");
  assert.equal(VOICE_PLAYBACK_SAMPLE_RATE, 16000);
});

void test("same-origin worklet URL resolution rejects non-http and cross-origin candidates", () => {
  assert.equal(
    resolveSameOriginWorkletUrl("/assets/voice-playback-worklet-abcdef12.js", "http://127.0.0.1:43111/"),
    "http://127.0.0.1:43111/assets/voice-playback-worklet-abcdef12.js",
  );
  assert.equal(
    resolveSameOriginWorkletUrl(
      "http://127.0.0.1:43111/assets/voice-playback-worklet-abcdef12.js",
      "http://127.0.0.1:43111/",
    ),
    "http://127.0.0.1:43111/assets/voice-playback-worklet-abcdef12.js",
  );
  assert.throws(
    () => resolveSameOriginWorkletUrl("https://evil.example/assets/worklet-abcdef12.js", "http://127.0.0.1:43111/"),
    /voice_playback_worklet_url_not_same_origin/,
  );
  assert.throws(
    () => resolveSameOriginWorkletUrl("file:///C:/worklet-abcdef12.js", "http://127.0.0.1:43111/"),
    /voice_playback_worklet_url_not_same_origin/,
  );
  assert.throws(
    () => resolveSameOriginWorkletUrl("http://127.0.0.1:43112/assets/worklet-abcdef12.js", "http://127.0.0.1:43111/"),
    /voice_playback_worklet_url_not_same_origin/,
  );
});

void test("VoicePlaybackClient opens, streams, decodes GBPB, feeds same-origin worklet, and observes", async () => {
  const csrfToken = "C".repeat(43);
  const openCalls: unknown[] = [];
  const streamCalls: unknown[] = [];
  const observations: TavernVoicePlaybackObserveCommandV1[] = [];
  const streamId = "S".repeat(32);
  const pcm = pcm16Payload(new Array<number>(320).fill(0.25));
  const dataFrame = encodeVoicePlaybackFrame({
    frameType: "data",
    playbackEpoch: 7,
    frameSequence: 0,
    speechJobId: JOB_ID,
    payload: pcm,
  });
  const endFrame = encodeVoicePlaybackFrame({
    frameType: "end",
    playbackEpoch: 7,
    frameSequence: 1,
    speechJobId: JOB_ID,
  });
  const merged = new Uint8Array(dataFrame.length + endFrame.length);
  merged.set(dataFrame, 0);
  merged.set(endFrame, dataFrame.length);
  const transport: VoicePlaybackTransport = {
    async openVoicePlayback(command: TavernVoicePlaybackOpenCommandV1, token: string) {
      openCalls.push({ command, token });
      return {
        operation: VOICE_PLAYBACK_OPERATIONS.open,
        streamId,
        speechJobId: command.speechJobId,
        playbackEpoch: command.playbackEpoch,
        frameFormat: { sampleRate: 16000, channels: 1, encoding: "pcm_s16le" },
      };
    },
    async streamVoicePlayback(requestedStreamId: string, options?: Readonly<{ signal?: AbortSignal }>) {
      streamCalls.push({ requestedStreamId, aborted: options?.signal?.aborted ?? false });
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(merged.subarray(0, 10));
            controller.enqueue(merged.subarray(10));
            controller.close();
          },
        }),
        { status: 200 },
      );
    },
    async observeVoicePlayback(command: TavernVoicePlaybackObserveCommandV1, token: string) {
      observations.push(command);
      assert.equal(token, csrfToken);
      return {
        speechJobId: command.speechJobId,
        audioEndMs: Math.floor(command.framesRendered / 16),
        terminalStatus: command.terminalStatus,
      };
    },
  };
  const workletMessages: unknown[] = [];
  let renderedFrames = 0;
  const port: VoiceAudioWorkletPortLike = {
    onmessage: null,
    postMessage(message) {
      workletMessages.push(message);
      const type = (message as { type?: string }).type;
      if (type === "pcm") {
        renderedFrames = (message as { samples: Float32Array }).samples.length;
        queueMicrotask(() => {
          port.onmessage?.({
            data: { type: "progress", framesRendered: renderedFrames, queuedFrames: 0, droppedFrames: 0 },
          });
        });
      }
      if (type === "end") {
        queueMicrotask(() => {
          port.onmessage?.({
            data: { type: "terminal", terminalStatus: "completed", framesRendered: renderedFrames },
          });
        });
      }
    },
  };
  const node: VoiceAudioWorkletNodeLike = {
    port,
    connect() {},
    disconnect() {},
  };
  let addedModuleUrl = "";
  let contextOptions: Readonly<{ sampleRate: number }> | undefined;
  let closed = 0;
  const context: VoicePlaybackAudioContextLike = {
    state: "running",
    destination: {},
    audioWorklet: {
      async addModule(url) {
        addedModuleUrl = url;
      },
    },
    async close() {
      closed += 1;
    },
    async resume() {},
  };
  const client = new VoicePlaybackClient({
    transport,
    workletUrl: "/assets/voice-playback-worklet-abcdef12.js",
    baseHref: "http://127.0.0.1:43111/",
    audioContextFactory: (options) => {
      contextOptions = options;
      return context;
    },
    workletNodeFactory: (_context, processorName) => {
      assert.equal(processorName, VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME);
      return node;
    },
    terminalWaitTimeoutMs: 100,
  });
  const observation = await client.playSpeech({
    speechJobId: JOB_ID,
    playbackEpoch: 7,
    csrfToken,
  });
  assert.deepEqual(openCalls, [
    {
      command: { speechJobId: JOB_ID, playbackEpoch: 7 },
      token: csrfToken,
    },
  ]);
  assert.deepEqual(streamCalls, [{ requestedStreamId: streamId, aborted: false }]);
  assert.equal(contextOptions?.sampleRate, 16000);
  assert.equal(addedModuleUrl, "http://127.0.0.1:43111/assets/voice-playback-worklet-abcdef12.js");
  assert.equal(addedModuleUrl.startsWith("http://127.0.0.1:43111/assets/"), true);
  assert.deepEqual(observations, [
    {
      speechJobId: JOB_ID,
      playbackEpoch: 7,
      framesRendered: 320,
      terminalStatus: "completed",
    },
  ]);
  assert.deepEqual(observation, {
    speechJobId: JOB_ID,
    audioEndMs: 20,
    terminalStatus: "completed",
  });
  assert.deepEqual(workletMessages[0], { type: "reset" });
  const pcmMessage = workletMessages[1] as { type: string; samples: Float32Array };
  assert.equal(pcmMessage.type, "pcm");
  assert.equal(pcmMessage.samples.length, 320);
  assert.ok(Math.abs(pcmMessage.samples[0]! - 0.25) < 0.001);
  assert.deepEqual(workletMessages[2], { type: "end" });
  assert.equal(client.activeSessionCount, 0);
  assert.equal(closed, 0);
});

void test("VoicePlaybackClient.stopAll is synchronous for barge-in and observes the cancellation", async () => {
  const csrfToken = "C".repeat(43);
  const observations: TavernVoicePlaybackObserveCommandV1[] = [];
  const streamId = "T".repeat(32);
  const pcm = pcm16Payload(new Array<number>(160).fill(0.1));
  const dataFrame = encodeVoicePlaybackFrame({
    frameType: "data",
    playbackEpoch: 3,
    frameSequence: 0,
    speechJobId: JOB_ID,
    payload: pcm,
  });
  let aborted = false;
  const transport: VoicePlaybackTransport = {
    async openVoicePlayback(command: TavernVoicePlaybackOpenCommandV1, _token: string) {
      return {
        operation: VOICE_PLAYBACK_OPERATIONS.open,
        streamId,
        speechJobId: command.speechJobId,
        playbackEpoch: command.playbackEpoch,
        frameFormat: { sampleRate: 16000, channels: 1, encoding: "pcm_s16le" },
      };
    },
    async streamVoicePlayback(_streamId: string, options?: Readonly<{ signal?: AbortSignal }>) {
      options?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(dataFrame);
          },
        }),
        { status: 200 },
      );
    },
    async observeVoicePlayback(command: TavernVoicePlaybackObserveCommandV1, _token: string) {
      observations.push(command);
      return {
        speechJobId: command.speechJobId,
        audioEndMs: Math.floor(command.framesRendered / 16),
        terminalStatus: command.terminalStatus,
      };
    },
  };
  const port: VoiceAudioWorkletPortLike = {
    onmessage: null,
    postMessage(message) {
      if ((message as { type?: string }).type === "pcm") {
        port.onmessage?.({
          data: { type: "progress", framesRendered: 160, queuedFrames: 0, droppedFrames: 0 },
        });
      }
    },
  };
  const node: VoiceAudioWorkletNodeLike = { port, connect() {} };
  let closed = 0;
  const context: VoicePlaybackAudioContextLike = {
    state: "running",
    destination: {},
    audioWorklet: { async addModule() {} },
    async close() {
      closed += 1;
    },
  };
  const client = new VoicePlaybackClient({
    transport,
    workletUrl: "/assets/voice-playback-worklet-abcdef12.js",
    baseHref: "http://127.0.0.1:43111/",
    audioContextFactory: () => context,
    workletNodeFactory: () => node,
    terminalWaitTimeoutMs: 50,
  });
  const playPromise = client.playSpeech({ speechJobId: JOB_ID, playbackEpoch: 3, csrfToken });
  for (let turn = 0; turn < 50 && (client.activeSessionCount === 0 || client.framesRendered < 160); turn += 1) {
    await Promise.resolve();
  }
  if (client.framesRendered < 160) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(client.activeSessionCount, 1);
  assert.equal(client.framesRendered, 160);
  const stopped = client.stopAll();
  assert.equal(stopped, 1);
  assert.equal(aborted, true);
  assert.equal(closed, 1);
  assert.equal(client.activeSessionCount, 0);
  assert.equal(observations.length, 1);
  assert.equal(observations[0]!.terminalStatus, "cancelled");
  assert.equal(observations[0]!.framesRendered, 160);
  const result = await playPromise;
  assert.equal(result.terminalStatus, "cancelled");
  assert.equal(result.audioEndMs, 10);
});

void test("VoicePlaybackClient inserts bounded headroom GainNode before destination when createGain is present", async () => {
  const csrfToken = "csrf-token-value-1";
  const transport: VoicePlaybackTransport = {
    async openVoicePlayback(command: TavernVoicePlaybackOpenCommandV1) {
      return {
        operation: VOICE_PLAYBACK_OPERATIONS.open,
        streamId: "G".repeat(32),
        speechJobId: command.speechJobId,
        playbackEpoch: command.playbackEpoch,
        frameFormat: { sampleRate: VOICE_PLAYBACK_SAMPLE_RATE, channels: 1, encoding: "pcm_s16le" },
      };
    },
    async streamVoicePlayback() {
      const endFrame = encodeVoicePlaybackFrame({
        frameType: "end",
        playbackEpoch: 1,
        frameSequence: 0,
        speechJobId: JOB_ID,
      });
      return new Response(new Uint8Array(endFrame), { status: 200 });
    },
    async observeVoicePlayback(command: TavernVoicePlaybackObserveCommandV1) {
      return {
        speechJobId: command.speechJobId,
        audioEndMs: 0,
        terminalStatus: command.terminalStatus,
      };
    },
  };
  const port: VoiceAudioWorkletPortLike = {
    onmessage: null,
    postMessage(message) {
      const payload = message as { type?: string };
      if (payload.type === "end") {
        port.onmessage?.({ data: { type: "terminal", terminalStatus: "completed", framesRendered: 0 } });
      }
    },
  };
  const connects: unknown[] = [];
  let gainDisconnected = 0;
  const gainNode: VoiceGainNodeLike = {
    gain: { value: 1 },
    connect(destination) {
      connects.push({ from: "gain", destination });
    },
    disconnect() {
      gainDisconnected += 1;
    },
  };
  const destination = { kind: "destination" };
  const node: VoiceAudioWorkletNodeLike = {
    port,
    connect(target) {
      connects.push({ from: "worklet", target });
    },
  };
  const context: VoicePlaybackAudioContextLike = {
    state: "running",
    destination,
    audioWorklet: { async addModule() {} },
    createGain: () => gainNode,
    async close() {},
  };
  const client = new VoicePlaybackClient({
    transport,
    workletUrl: "/assets/voice-playback-worklet-abcdef12.js",
    baseHref: "http://127.0.0.1:43111/",
    audioContextFactory: () => context,
    workletNodeFactory: () => node,
    csrfToken,
  });
  const obs = await client.playSpeech({ speechJobId: JOB_ID, playbackEpoch: 1 });
  assert.equal(obs.terminalStatus, "completed");
  assert.equal(gainNode.gain.value, VOICE_PLAYBACK_HEADROOM_GAIN);
  assert.deepEqual(connects, [
    { from: "worklet", target: gainNode },
    { from: "gain", destination },
  ]);
  client.stopAll();
  assert.equal(gainDisconnected, 1);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  type OpenMicCaptureAudioContextLike,
  OpenMicController,
  type OpenMicMediaStreamLike,
  type OpenMicMediaStreamTrackLike,
  OpenMicRefusalError,
  SpeechOnsetHangoverDetector,
} from "./voice-open-mic";
import {
  applyVoicePreferenceRevocation,
  installStopMicrophoneHook,
  registerVoiceMediaStreamTrack,
  type StopMicrophoneHost,
  stopAllVoiceRuntime,
  voiceRuntimeRegistryCounts,
} from "./voice-runtime-registry";

function createFakeTrack(): Readonly<{ track: OpenMicMediaStreamTrackLike; stopped: () => number }> {
  let stopped = 0;
  let readyState = "live";
  const track: OpenMicMediaStreamTrackLike = {
    get readyState() {
      return readyState;
    },
    stop() {
      stopped += 1;
      readyState = "ended";
    },
  };
  return { track, stopped: () => stopped };
}

function createFakeStream(tracks: readonly OpenMicMediaStreamTrackLike[]): OpenMicMediaStreamLike {
  return { getTracks: () => tracks };
}

function createFakeContext(): Readonly<{
  context: OpenMicCaptureAudioContextLike;
  closeCount: () => number;
}> {
  let closed = 0;
  const context: OpenMicCaptureAudioContextLike = {
    get state() {
      return "running";
    },
    close() {
      closed += 1;
      return Promise.resolve();
    },
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    },
    createAnalyser() {
      return { fftSize: 0, getFloatTimeDomainData() {} };
    },
  };
  return { context, closeCount: () => closed };
}

const NO_TIMER_OPTIONS = {
  schedule: () => 1,
  cancelSchedule: () => {},
} as const;

void test("cold startup, accepted consent without an explicit enable, and PTT never call getUserMedia", async () => {
  stopAllVoiceRuntime();
  const track = createFakeTrack();
  const stream = createFakeStream([track.track]);
  const fakeContext = createFakeContext();
  let getUserMediaCalls = 0;
  const controller = new OpenMicController({
    getUserMedia: async () => {
      getUserMediaCalls += 1;
      return stream;
    },
    audioContextFactory: () => fakeContext.context,
    ...NO_TIMER_OPTIONS,
  });
  assert.equal(getUserMediaCalls, 0);
  assert.equal(controller.enabled, false);
  assert.equal(controller.capturing, false);
  assert.equal(controller.micConsent, "undecided");

  controller.setMicConsent("accepted");
  assert.equal(getUserMediaCalls, 0, "accepting mic consent is not itself an open-mic enable");
  assert.equal(controller.enabled, false);

  controller.setMode("ptt");
  await assert.rejects(controller.enable(), (error: unknown) => {
    assert.ok(error instanceof OpenMicRefusalError);
    assert.equal(error.code, "open_mic_ptt_mode");
    assert.match(error.message, /open_mic_ptt_mode/);
    return true;
  });
  assert.equal(getUserMediaCalls, 0, "PTT mode must never acquire the microphone");

  controller.setMode("open");
  assert.equal(getUserMediaCalls, 0);
  await controller.enable();
  assert.equal(getUserMediaCalls, 1);
  assert.equal(controller.enabled, true);
  assert.equal(controller.capturing, true);
  assert.equal(track.stopped(), 0);
  assert.equal(fakeContext.closeCount(), 0);
  assert.deepEqual(voiceRuntimeRegistryCounts(), {
    tracks: 1,
    captureContexts: 1,
    playbackContexts: 0,
    disarmHandlers: 1,
  });

  controller.setMicConsent("revoked");
  assert.equal(controller.enabled, false);
  assert.equal(controller.capturing, false);
  assert.equal(track.stopped(), 1);
  assert.equal(fakeContext.closeCount(), 1);
  assert.deepEqual(voiceRuntimeRegistryCounts(), {
    tracks: 0,
    captureContexts: 0,
    playbackContexts: 0,
    disarmHandlers: 0,
  });
  await assert.rejects(controller.enable(), /mic_consent_required/);
  assert.equal(getUserMediaCalls, 1, "a refused enable never reaches getUserMedia");

  const undecided = new OpenMicController({
    getUserMedia: async () => {
      getUserMediaCalls += 1;
      return stream;
    },
    audioContextFactory: () => fakeContext.context,
    ...NO_TIMER_OPTIONS,
  });
  await assert.rejects(undecided.enable(), (error: unknown) => {
    assert.ok(error instanceof OpenMicRefusalError);
    assert.equal(error.code, "mic_consent_required");
    assert.match(error.message, /mic_consent_required/);
    return true;
  });
  assert.equal(getUserMediaCalls, 1);
});

void test("Forced stop hook calls stop() on every track, closes capture/playback contexts, and disarms open-mic", async () => {
  stopAllVoiceRuntime();
  const track = createFakeTrack();
  const stream = createFakeStream([track.track]);
  const fakeContext = createFakeContext();
  const controller = new OpenMicController({
    micConsent: "accepted",
    getUserMedia: async () => stream,
    audioContextFactory: () => fakeContext.context,
    ...NO_TIMER_OPTIONS,
  });
  await controller.enable();
  assert.equal(controller.enabled, true);
  const host: StopMicrophoneHost = {};
  const hook = installStopMicrophoneHook(host);
  assert.equal(host.__GAMEBUDDY_STOP_MICROPHONE__, hook);
  const result = host.__GAMEBUDDY_STOP_MICROPHONE__!();
  assert.deepEqual(result, { stoppedTracks: 1, ok: true });
  assert.equal(track.stopped(), 1);
  assert.equal(fakeContext.closeCount(), 1);
  assert.equal(controller.enabled, false);
  assert.equal(controller.capturing, false);
  assert.deepEqual(voiceRuntimeRegistryCounts(), {
    tracks: 0,
    captureContexts: 0,
    playbackContexts: 0,
    disarmHandlers: 0,
  });
  assert.deepEqual(host.__GAMEBUDDY_STOP_MICROPHONE__!(), { stoppedTracks: 0, ok: true });

  const originalWindow = (globalThis as { window?: unknown }).window;
  const fakeWindow: StopMicrophoneHost = {};
  (globalThis as { window?: unknown }).window = fakeWindow;
  try {
    track.track.stop();
    const extraTrack = createFakeTrack();
    registerVoiceMediaStreamTrack(extraTrack.track);
    assert.equal(typeof fakeWindow.__GAMEBUDDY_STOP_MICROPHONE__, "function");
    assert.deepEqual(fakeWindow.__GAMEBUDDY_STOP_MICROPHONE__!(), { stoppedTracks: 1, ok: true });
    assert.equal(extraTrack.stopped(), 1);
  } finally {
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
  }
});

void test("built-in VAD is deterministic with onset/hangover and invokes barge-in playback.stopAll", () => {
  const detector = new SpeechOnsetHangoverDetector({
    rmsThreshold: 0.02,
    onsetFrames: 2,
    hangoverFrames: 2,
  });
  const loud = new Float32Array(8).fill(0.1);
  const silent = new Float32Array(8);
  let result = detector.pushFrame(silent);
  assert.deepEqual([result.speech, result.onset, result.end], [false, false, false]);
  result = detector.pushFrame(loud);
  assert.deepEqual([result.speech, result.onset, result.end], [false, false, false]);
  result = detector.pushFrame(loud);
  assert.deepEqual([result.speech, result.onset, result.end], [true, true, false]);
  result = detector.pushFrame(silent);
  assert.deepEqual([result.speech, result.onset, result.end], [true, false, false]);
  result = detector.pushFrame(silent);
  assert.deepEqual([result.speech, result.onset, result.end], [false, false, true]);
  result = detector.pushFrame(silent);
  assert.deepEqual([result.speech, result.onset, result.end], [false, false, false]);

  let stopAllCalls = 0;
  let bargeInCalls = 0;
  let speechStarts = 0;
  let speechEnds = 0;
  const controller = new OpenMicController({
    vad: { rmsThreshold: 0.02, onsetFrames: 1, hangoverFrames: 1 },
    playback: {
      stopAll() {
        stopAllCalls += 1;
      },
    },
    isPlaybackActive: () => true,
    onBargeIn: () => {
      bargeInCalls += 1;
    },
    onSpeechStart: () => {
      speechStarts += 1;
    },
    onSpeechEnd: () => {
      speechEnds += 1;
    },
  });
  controller.processAudioFrame(silent);
  controller.processAudioFrame(loud);
  assert.equal(stopAllCalls, 1);
  assert.equal(bargeInCalls, 1);
  assert.equal(speechStarts, 1);
  controller.processAudioFrame(silent);
  assert.equal(speechEnds, 1);
  assert.equal(stopAllCalls, 1);
});

void test("pluggable Silero-style frame scorer drives the same onset/hangover path sync and async", async () => {
  const scores = [0.1, 0.9, 0.9, 0.9, 0.1];
  let index = 0;
  let seenSampleRate = 0;
  const controller = new OpenMicController({
    sampleRate: 16_000,
    vad: { scoreThreshold: 0.5, onsetFrames: 2, hangoverFrames: 1 },
    frameScorer: (_frame, sampleRate) => {
      seenSampleRate = sampleRate;
      return scores[index++] ?? 0;
    },
  });
  const frame = new Float32Array(8);
  let result = controller.processAudioFrame(frame);
  assert.equal(result.onset, false);
  result = controller.processAudioFrame(frame);
  assert.equal(result.speech, false);
  assert.equal(result.onset, false);
  result = controller.processAudioFrame(frame);
  assert.equal(result.speech, true);
  assert.equal(result.onset, true);
  result = controller.processAudioFrame(frame);
  assert.equal(result.speech, true);
  assert.equal(result.onset, false);
  result = controller.processAudioFrame(frame);
  assert.equal(result.end, true);
  assert.equal(seenSampleRate, 16_000);

  let asyncStopAll = 0;
  const asyncController = new OpenMicController({
    vad: { scoreThreshold: 0.5, onsetFrames: 1, hangoverFrames: 1 },
    sileroFrameScorer: async () => 0.95,
    playback: {
      stopAll() {
        asyncStopAll += 1;
      },
    },
  });
  const asyncResult = await asyncController.processAudioFrameAsync(new Float32Array(8));
  assert.equal(asyncResult.speech, true);
  assert.equal(asyncResult.onset, true);
  assert.equal(asyncStopAll, 1);
});

void test("revoking consent mid-acquisition stops the late stream and never enables", async () => {
  stopAllVoiceRuntime();
  let resolveStream: ((stream: OpenMicMediaStreamLike) => void) | undefined;
  const pendingStream = new Promise<OpenMicMediaStreamLike>((resolve) => {
    resolveStream = resolve;
  });
  const lateTrack = createFakeTrack();
  const lateStream = createFakeStream([lateTrack.track]);
  const fakeContext = createFakeContext();
  const controller = new OpenMicController({
    micConsent: "accepted",
    getUserMedia: () => pendingStream,
    audioContextFactory: () => fakeContext.context,
    ...NO_TIMER_OPTIONS,
  });
  const pending = controller.enable();
  controller.setMicConsent("revoked");
  resolveStream!(lateStream);
  await assert.rejects(pending, /mic_consent_required/);
  assert.equal(lateTrack.stopped(), 1);
  assert.equal(controller.enabled, false);
  assert.equal(controller.capturing, false);
  assert.equal(fakeContext.closeCount(), 0);
  assert.deepEqual(voiceRuntimeRegistryCounts(), {
    tracks: 0,
    captureContexts: 0,
    playbackContexts: 0,
    disarmHandlers: 0,
  });
});

void test("management preference updates revoke all active microphone and playback resources", async () => {
  stopAllVoiceRuntime();
  const firstTrack = createFakeTrack();
  const secondTrack = createFakeTrack();
  const firstContext = createFakeContext();
  const secondContext = createFakeContext();
  const first = new OpenMicController({
    micConsent: "accepted",
    getUserMedia: async () => createFakeStream([firstTrack.track]),
    audioContextFactory: () => firstContext.context,
    ...NO_TIMER_OPTIONS,
  });
  const second = new OpenMicController({
    micConsent: "accepted",
    getUserMedia: async () => createFakeStream([secondTrack.track]),
    audioContextFactory: () => secondContext.context,
    ...NO_TIMER_OPTIONS,
  });
  await first.enable();
  await second.enable();
  assert.equal(first.enabled, true);
  assert.equal(second.enabled, true);
  assert.equal(voiceRuntimeRegistryCounts().tracks, 2);
  assert.equal(voiceRuntimeRegistryCounts().captureContexts, 2);

  assert.equal(applyVoicePreferenceRevocation({ micConsent: "accepted", consent: "accepted" }), false);
  assert.equal(voiceRuntimeRegistryCounts().tracks, 2);
  assert.equal(applyVoicePreferenceRevocation({ micConsent: "accepted", consent: "revoked" }), true);
  assert.equal(firstTrack.stopped(), 1);
  assert.equal(secondTrack.stopped(), 1);
  assert.equal(firstContext.closeCount(), 1);
  assert.equal(secondContext.closeCount(), 1);
  assert.equal(first.enabled, false);
  assert.equal(second.enabled, false);
  assert.deepEqual(voiceRuntimeRegistryCounts(), {
    tracks: 0,
    captureContexts: 0,
    playbackContexts: 0,
    disarmHandlers: 0,
  });

  const thirdTrack = createFakeTrack();
  const thirdContext = createFakeContext();
  const third = new OpenMicController({
    micConsent: "accepted",
    getUserMedia: async () => createFakeStream([thirdTrack.track]),
    audioContextFactory: () => thirdContext.context,
    ...NO_TIMER_OPTIONS,
  });
  await third.enable();
  assert.equal(applyVoicePreferenceRevocation({ micConsent: "undecided", consent: "accepted" }), true);
  assert.equal(thirdTrack.stopped(), 1);
  assert.equal(thirdContext.closeCount(), 1);
  assert.equal(third.enabled, false);
});

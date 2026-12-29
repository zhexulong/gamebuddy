import assert from "node:assert/strict";
import test from "node:test";
import {
  type OpenMicCaptureAudioContextLike,
  OpenMicController,
  type OpenMicControllerOptions,
  type OpenMicMediaStreamLike,
  type OpenMicMediaStreamTrackLike,
} from "../voice-open-mic";
import {
  installStopMicrophoneHook,
  registerVoiceMediaStreamTrack,
  type StopMicrophoneHost,
  stopAllVoiceRuntime,
  voiceRuntimeRegistryCounts,
} from "../voice-runtime-registry";
import {
  createVoiceRuntimeBinding,
  useVoiceRuntime,
  type VoiceRuntimeBindingOptions,
  type VoiceRuntimeNotice,
  type VoiceRuntimePlaybackClient,
  type VoiceRuntimeVoiceView,
} from "./use-voice-runtime";

const LABELS = Object.freeze({
  voiceOpenMicConsentRequired: "Microphone permission is required first",
});

function readyView(
  preference: Readonly<{ micConsent?: string; consent?: string; inputDevice?: string | null }> = {},
): VoiceRuntimeVoiceView {
  return {
    kind: "ready",
    preference: {
      micConsent: preference.micConsent ?? "accepted",
      consent: preference.consent ?? "accepted",
      inputDevice: preference.inputDevice === undefined ? "wavein:1" : preference.inputDevice,
    },
  };
}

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

function createPlaybackRecorder(): Readonly<{
  playback: VoiceRuntimePlaybackClient;
  stopAllCalls: () => number;
}> {
  let stopAllCalls = 0;
  const playback: VoiceRuntimePlaybackClient = Object.freeze({
    get activeSessionCount() {
      return 0;
    },
    stopAll() {
      stopAllCalls += 1;
      return 1;
    },
  });
  return { playback, stopAllCalls: () => stopAllCalls };
}

function bindingOptions(overrides: Partial<VoiceRuntimeBindingOptions> = {}): VoiceRuntimeBindingOptions {
  return {
    labels: LABELS,
    csrfToken: "csrf-token-1",
    ...overrides,
  };
}

void test("cold start and accepted consent never instantiate voice runtime or acquire the microphone", () => {
  stopAllVoiceRuntime();
  let controllerFactoryCalls = 0;
  let playbackFactoryCalls = 0;
  let getUserMediaCalls = 0;
  const binding = createVoiceRuntimeBinding(
    bindingOptions({
      createOpenMicController: (options: OpenMicControllerOptions) => {
        controllerFactoryCalls += 1;
        return new OpenMicController({
          ...options,
          getUserMedia: async () => {
            getUserMediaCalls += 1;
            return createFakeStream([createFakeTrack().track]);
          },
        });
      },
      createPlaybackClient: () => {
        playbackFactoryCalls += 1;
        return createPlaybackRecorder().playback;
      },
    }),
  );
  try {
    binding.setVoiceView(readyView({ micConsent: "accepted", consent: "accepted" }));
    assert.equal(binding.openMicEnabled, false);
    assert.equal(controllerFactoryCalls, 0);
    assert.equal(playbackFactoryCalls, 0);
    assert.equal(getUserMediaCalls, 0);
    assert.equal(typeof useVoiceRuntime, "function");
    assert.equal(voiceRuntimeRegistryCounts().tracks, 0);
    assert.equal(voiceRuntimeRegistryCounts().captureContexts, 0);
    assert.equal(voiceRuntimeRegistryCounts().playbackContexts, 0);
  } finally {
    binding.dispose();
  }
});

void test("PTT mode never announces the microphone: toggle reverts cleanly and reports the consent refusal", async () => {
  stopAllVoiceRuntime();
  let getUserMediaCalls = 0;
  const notices: VoiceRuntimeNotice[] = [];
  const changes: boolean[] = [];
  const track = createFakeTrack();
  const fakeContext = createFakeContext();
  const playback = createPlaybackRecorder();
  const binding = createVoiceRuntimeBinding(
    bindingOptions({
      reportNotice: (notice) => notices.push(notice),
      createPlaybackClient: () => playback.playback,
      onOpenMicEnabledChange: (enabled) => changes.push(enabled),
      openMicControllerOptions: {
        mode: "ptt",
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          return createFakeStream([track.track]);
        },
        audioContextFactory: () => fakeContext.context,
        ...NO_TIMER_OPTIONS,
      },
    }),
  );
  try {
    binding.setVoiceView(readyView({ micConsent: "accepted", consent: "accepted" }));
    await binding.onOpenMicToggle(true);
    assert.equal(getUserMediaCalls, 0);
    assert.equal(binding.openMicEnabled, false);
    assert.deepEqual(changes, [true, false]);
    assert.deepEqual(notices, [{ kind: "failure", text: LABELS.voiceOpenMicConsentRequired }]);
    assert.equal(track.stopped(), 0);
  } finally {
    binding.dispose();
  }
});

void test("toggle on refuses without ready accepted mic consent and never creates a runtime", async () => {
  stopAllVoiceRuntime();
  const views: readonly VoiceRuntimeVoiceView[] = [
    { kind: "loading" },
    { kind: "unavailable" },
    { kind: "error" },
    readyView({ micConsent: "undecided" }),
    readyView({ micConsent: "revoked" }),
    readyView({ micConsent: "accepted", consent: "revoked" }),
  ];
  for (const view of views) {
    let controllerFactoryCalls = 0;
    let playbackFactoryCalls = 0;
    const notices: VoiceRuntimeNotice[] = [];
    const binding = createVoiceRuntimeBinding(
      bindingOptions({
        reportNotice: (notice) => notices.push(notice),
        createOpenMicController: (options) => {
          controllerFactoryCalls += 1;
          return new OpenMicController(options);
        },
        createPlaybackClient: () => {
          playbackFactoryCalls += 1;
          return createPlaybackRecorder().playback;
        },
      }),
    );
    try {
      binding.setVoiceView(view);
      await binding.onOpenMicToggle(true);
      assert.equal(binding.openMicEnabled, false);
      assert.equal(controllerFactoryCalls, 0);
      assert.equal(playbackFactoryCalls, 0);
      assert.deepEqual(notices, [{ kind: "failure", text: LABELS.voiceOpenMicConsentRequired }]);
    } finally {
      binding.dispose();
    }
  }
});

void test("accepted toggle lazily creates controller and playback, starts capture once, and uses the latest csrf token", async () => {
  stopAllVoiceRuntime();
  const track = createFakeTrack();
  const stream = createFakeStream([track.track]);
  const fakeContext = createFakeContext();
  let getUserMediaCalls = 0;
  const captured: {
    controller?: OpenMicControllerOptions;
    playback?: Readonly<{ csrfToken: () => string }>;
  } = {};
  let pulse: (() => void) | undefined;
  const playback = createPlaybackRecorder();
  const notices: VoiceRuntimeNotice[] = [];
  const states: boolean[] = [];
  const binding = createVoiceRuntimeBinding(
    bindingOptions({
      csrfToken: "csrf-token-1",
      reportNotice: (notice) => notices.push(notice),
      onOpenMicEnabledChange: (enabled) => states.push(enabled),
      createOpenMicController: (options) => {
        captured.controller = options;
        return new OpenMicController(options);
      },
      createPlaybackClient: (options) => {
        captured.playback = options;
        return playback.playback;
      },
      openMicControllerOptions: {
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          return stream;
        },
        audioContextFactory: () => fakeContext.context,
        schedule: (callback) => {
          pulse = callback;
          return 1;
        },
        cancelSchedule: () => {},
        frameScorer: () => 0,
      },
    }),
  );
  try {
    assert.equal(Object.keys(captured).length, 0);
    binding.setVoiceView(readyView({ micConsent: "accepted", consent: "accepted", inputDevice: "wavein:7" }));
    assert.equal(getUserMediaCalls, 0);
    await binding.onOpenMicToggle(true);
    assert.equal(getUserMediaCalls, 1);
    assert.equal(binding.openMicEnabled, true);
    assert.deepEqual(states, [true]);
    assert.deepEqual(notices, []);
    assert.equal(captured.controller?.micConsent, "accepted");
    assert.equal(captured.controller?.mode, "open");
    assert.equal(captured.controller?.inputDeviceId, "wavein:7");
    assert.equal(captured.controller?.playback, playback.playback);
    assert.equal(captured.playback?.csrfToken(), "csrf-token-1");
    binding.setCsrfToken("csrf-token-2");
    assert.equal(captured.playback?.csrfToken(), "csrf-token-2");
    assert.equal(typeof pulse, "function");
    assert.equal(voiceRuntimeRegistryCounts().tracks, 1);

    await binding.onOpenMicToggle(false);
    assert.equal(binding.openMicEnabled, false);
    assert.deepEqual(states, [true, false]);
    assert.equal(track.stopped(), 1);
    assert.equal(fakeContext.closeCount(), 1);
    assert.equal(voiceRuntimeRegistryCounts().tracks, 0);
  } finally {
    binding.dispose();
  }
});

void test("rejected enable reverts cleanly to off and reports the failure notice", async () => {
  stopAllVoiceRuntime();
  let enableCalls = 0;
  let disableCalls = 0;
  let setMicConsentCalls = 0;
  const notices: VoiceRuntimeNotice[] = [];
  const playback = createPlaybackRecorder();
  const binding = createVoiceRuntimeBinding(
    bindingOptions({
      reportNotice: (notice) => notices.push(notice),
      createPlaybackClient: () => playback.playback,
      createOpenMicController: () => ({
        get enabled() {
          return false;
        },
        async enable() {
          enableCalls += 1;
          throw new Error("capture_denied");
        },
        disable() {
          disableCalls += 1;
        },
        setMicConsent() {
          setMicConsentCalls += 1;
        },
      }),
    }),
  );
  try {
    binding.setVoiceView(readyView());
    await binding.onOpenMicToggle(true);
    assert.equal(enableCalls, 1);
    assert.ok(disableCalls >= 1);
    assert.equal(setMicConsentCalls, 1);
    assert.equal(binding.openMicEnabled, false);
    assert.deepEqual(notices, [{ kind: "failure", text: LABELS.voiceOpenMicConsentRequired }]);
  } finally {
    binding.dispose();
  }
});

void test("window stop hook immediately disarms the controller, closes playback, and flips openMicEnabled off", async () => {
  stopAllVoiceRuntime();
  const track = createFakeTrack();
  const stream = createFakeStream([track.track]);
  const fakeContext = createFakeContext();
  const playback = createPlaybackRecorder();
  const states: boolean[] = [];
  const binding = createVoiceRuntimeBinding(
    bindingOptions({
      onOpenMicEnabledChange: (enabled) => states.push(enabled),
      createPlaybackClient: () => playback.playback,
      openMicControllerOptions: {
        getUserMedia: async () => stream,
        audioContextFactory: () => fakeContext.context,
        ...NO_TIMER_OPTIONS,
      },
    }),
  );
  const originalWindow = (globalThis as { window?: unknown }).window;
  const fakeWindow: StopMicrophoneHost = {};
  (globalThis as { window?: unknown }).window = fakeWindow;
  try {
    binding.setVoiceView(readyView());
    await binding.onOpenMicToggle(true);
    assert.equal(binding.openMicEnabled, true);
    installStopMicrophoneHook();
    assert.equal(typeof fakeWindow.__GAMEBUDDY_STOP_MICROPHONE__, "function");
    const result = fakeWindow.__GAMEBUDDY_STOP_MICROPHONE__!();
    assert.deepEqual(result, { stoppedTracks: 1, ok: true });
    assert.equal(binding.openMicEnabled, false);
    assert.equal(states.at(-1), false);
    assert.equal(track.stopped(), 1);
    assert.equal(playback.stopAllCalls(), 1);
    assert.equal(voiceRuntimeRegistryCounts().tracks, 0);
    assert.equal(voiceRuntimeRegistryCounts().disarmHandlers, 0);
  } finally {
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    binding.dispose();
  }
});

void test("voiceView revocation disarms an armed open mic and stops microphone tracks", async () => {
  stopAllVoiceRuntime();
  const cases: readonly VoiceRuntimeVoiceView[] = [
    readyView({ micConsent: "undecided", consent: "accepted" }),
    readyView({ micConsent: "revoked", consent: "accepted" }),
    readyView({ micConsent: "accepted", consent: "revoked" }),
  ];
  for (const revokedView of cases) {
    const track = createFakeTrack();
    const fakeContext = createFakeContext();
    const playback = createPlaybackRecorder();
    let disableCalls = 0;
    const binding = createVoiceRuntimeBinding(
      bindingOptions({
        createPlaybackClient: () => playback.playback,
        createOpenMicController: (options) => {
          const controller = new OpenMicController(options);
          const originalDisable = controller.disable.bind(controller);
          return {
            get enabled() {
              return controller.enabled;
            },
            enable: () => controller.enable(),
            disable() {
              disableCalls += 1;
              originalDisable();
            },
            setMicConsent: (consent) => controller.setMicConsent(consent),
          };
        },
        openMicControllerOptions: {
          getUserMedia: async () => createFakeStream([track.track]),
          audioContextFactory: () => fakeContext.context,
          ...NO_TIMER_OPTIONS,
        },
      }),
    );
    try {
      binding.setVoiceView(readyView());
      await binding.onOpenMicToggle(true);
      assert.equal(binding.openMicEnabled, true);
      assert.equal(track.stopped(), 0);
      binding.setVoiceView(revokedView);
      assert.equal(binding.openMicEnabled, false);
      assert.ok(disableCalls >= 1);
      assert.equal(track.stopped(), 1);
      assert.equal(playback.stopAllCalls(), 1);
      assert.equal(voiceRuntimeRegistryCounts().tracks, 0);
    } finally {
      binding.dispose();
    }
  }
});

void test("voiceView revocation leaves tracks untouched when the open mic was never armed", () => {
  stopAllVoiceRuntime();
  const track = createFakeTrack();
  const unregister = registerVoiceMediaStreamTrack(track.track);
  const binding = createVoiceRuntimeBinding(bindingOptions());
  try {
    binding.setVoiceView(readyView({ micConsent: "undecided" }));
    binding.setVoiceView(readyView({ micConsent: "accepted", consent: "revoked" }));
    assert.equal(track.stopped(), 0);
    assert.equal(binding.openMicEnabled, false);
  } finally {
    unregister();
    binding.dispose();
  }
});

void test("open mic speech onset synchronously stops active playback for barge-in", async () => {
  stopAllVoiceRuntime();
  const track = createFakeTrack();
  const fakeContext = createFakeContext();
  const playback = createPlaybackRecorder();
  let pulse: (() => void) | undefined;
  const binding = createVoiceRuntimeBinding(
    bindingOptions({
      createPlaybackClient: () => playback.playback,
      openMicControllerOptions: {
        getUserMedia: async () => createFakeStream([track.track]),
        audioContextFactory: () => fakeContext.context,
        schedule: (callback) => {
          pulse = callback;
          return 1;
        },
        cancelSchedule: () => {},
        frameSource: (frame) => frame.fill(0.5),
        vad: { rmsThreshold: 0.02, onsetFrames: 1, hangoverFrames: 1 },
      },
    }),
  );
  try {
    binding.setVoiceView(readyView());
    await binding.onOpenMicToggle(true);
    const before = playback.stopAllCalls();
    assert.equal(typeof pulse, "function");
    pulse!();
    assert.equal(playback.stopAllCalls(), before + 1);
    await binding.onOpenMicToggle(false);
  } finally {
    binding.dispose();
  }
});

void test("preference revocation cleanup and unmount disposal both disarm active runtime", async () => {
  stopAllVoiceRuntime();
  const track = createFakeTrack();
  const fakeContext = createFakeContext();
  const playback = createPlaybackRecorder();
  let disableCalls = 0;
  const binding = createVoiceRuntimeBinding(
    bindingOptions({
      createPlaybackClient: () => playback.playback,
      createOpenMicController: (options) => {
        const controller = new OpenMicController(options);
        const originalDisable = controller.disable.bind(controller);
        return {
          get enabled() {
            return controller.enabled;
          },
          enable: () => controller.enable(),
          disable() {
            disableCalls += 1;
            originalDisable();
          },
          setMicConsent: (consent) => controller.setMicConsent(consent),
        };
      },
      openMicControllerOptions: {
        getUserMedia: async () => createFakeStream([track.track]),
        audioContextFactory: () => fakeContext.context,
        ...NO_TIMER_OPTIONS,
      },
    }),
  );
  try {
    binding.setVoiceView(readyView());
    await binding.onOpenMicToggle(true);
    assert.equal(binding.openMicEnabled, true);
    assert.equal(binding.handlePreferenceRevocation({ micConsent: "accepted", consent: "accepted" }), false);
    assert.equal(binding.openMicEnabled, true);
    assert.equal(binding.handlePreferenceRevocation({ micConsent: "accepted", consent: "revoked" }), true);
    assert.equal(binding.openMicEnabled, false);
    assert.equal(track.stopped(), 1);
    assert.ok(disableCalls >= 1);
    assert.equal(playback.stopAllCalls(), 1);
  } finally {
    binding.dispose();
  }
});

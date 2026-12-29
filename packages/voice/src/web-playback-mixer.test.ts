import assert from "node:assert/strict";
import test from "node:test";

import type { Mixer } from "./gateway.js";
import {
  assertWebPlaybackBridgeMode,
  createWebPlaybackBridgeMixer,
  WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE,
  WEB_PLAYBACK_BRIDGE_MIXER_FORMAT,
  WEB_PLAYBACK_FORMAT,
  WINMM_PLAYBACK_MODE,
  type WebPlaybackBridgeBinding,
  type WebPlaybackBridgeSink,
  type WebPlaybackSinkPushResult,
} from "./web-playback-mixer.js";

type RecordedSink = Readonly<{
  binding?: WebPlaybackBridgeBinding;
  sink: WebPlaybackBridgeSink;
  pushes: Uint8Array[];
  ends: number;
  cancels: number;
  disposes: number;
}>;

function recordingSink(options: { cancelResult?: boolean; endResult?: boolean; push?: (bytes: Uint8Array) => WebPlaybackSinkPushResult } = {}): RecordedSink {
  const state = {
    pushes: [] as Uint8Array[],
    ends: 0,
    cancels: 0,
    disposes: 0,
  };
  const sink: WebPlaybackBridgeSink = Object.freeze({
    pushPcm(pcm16) {
      state.pushes.push(Uint8Array.from(pcm16));
      return options.push === undefined ? { ok: true as const } : options.push(pcm16);
    },
    end() {
      state.ends += 1;
      return options.endResult ?? true;
    },
    cancel() {
      state.cancels += 1;
      return options.cancelResult ?? true;
    },
    dispose() {
      state.disposes += 1;
    },
  });
  return {
    get pushes() {
      return state.pushes;
    },
    get ends() {
      return state.ends;
    },
    get cancels() {
      return state.cancels;
    },
    get disposes() {
      return state.disposes;
    },
    sink,
  } as RecordedSink;
}

function pcm(samples: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return bytes;
}

test("web playback mixer declares the frozen 16 kHz mono PCM16LE format and rejects WinMM AEC claims", () => {
  assert.deepEqual(WEB_PLAYBACK_FORMAT, { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" });
  assert.deepEqual(WEB_PLAYBACK_BRIDGE_MIXER_FORMAT, WEB_PLAYBACK_FORMAT);
  assert.equal(WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, "webview2_same_origin_audiocontext");
  assert.equal(WINMM_PLAYBACK_MODE, "winmm");

  const rejectWinmm = () => createWebPlaybackBridgeMixer({ mode: WINMM_PLAYBACK_MODE, sink: recordingSink().sink });
  assert.throws(rejectWinmm, /winmm_playback_cannot_mark_aec_pass/u);
  assert.throws(() => assertWebPlaybackBridgeMode(WINMM_PLAYBACK_MODE), /winmm_playback_cannot_mark_aec_pass/u);
  assert.throws(() => assertWebPlaybackBridgeMode("data_url"), /webview2_same_origin_playback_required/u);
  assert.throws(
    () => createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE }),
    /webview2_playback_sink_required/u,
  );

  const enabledSink = recordingSink();
  const mixer = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: enabledSink.sink });
  assert.equal(mixer.playbackMode, WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE);
  assert.equal(mixer.aecPassed, true);
  assert.equal(mixer.ready, true);
  const asMixer: Mixer = mixer;
  assert.equal(asMixer.ready, true);
});

test("web playback mixer forwards PCM16LE frames byte-for-byte and tracks frames and bytes", () => {
  const recorded = recordingSink();
  const mixer = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: recorded.sink });
  const first = pcm([1, -1, 256, -256]);
  const second = pcm([32767, -32768]);
  mixer.play("speech_1", 4, first);
  mixer.play("speech_1", 4, second);
  assert.deepEqual(recorded.pushes, [first, second]);
  assert.equal(mixer.forwardedFrames, 2);
  assert.equal(mixer.forwardedBytes, first.byteLength + second.byteLength);
  assert.deepEqual(mixer.activeBinding, { jobId: "speech_1", epoch: 4 });
  assert.equal(mixer.activeSink, recorded.sink);

  mixer.stop();
  assert.equal(recorded.cancels, 1);
  assert.equal(recorded.disposes, 0);
  assert.equal(mixer.activeBinding, undefined);
  assert.equal(mixer.ready, true);
  assert.equal(mixer.activeSink, undefined);
});

test("epoch changes and job changes cancel the previous stream before resolving the next binding", () => {
  const events: string[] = [];
  const sinks = new Map<string, RecordedSink>();
  const resolveSink = (binding: WebPlaybackBridgeBinding): WebPlaybackBridgeSink => {
    const key = `${binding.jobId}:${binding.epoch}`;
    events.push(`resolve:${key}`);
    let recorded = sinks.get(key);
    if (recorded === undefined) {
      const state = { pushes: [] as Uint8Array[], ends: 0, cancels: 0, disposes: 0 };
      const sink: WebPlaybackBridgeSink = Object.freeze({
        pushPcm(pcm16) {
          state.pushes.push(Uint8Array.from(pcm16));
          return { ok: true as const };
        },
        end() {
          state.ends += 1;
          events.push(`end:${key}`);
          return true;
        },
        cancel() {
          state.cancels += 1;
          events.push(`cancel:${key}`);
          return true;
        },
        dispose() {
          state.disposes += 1;
          events.push(`dispose:${key}`);
        },
      });
      recorded = {
        binding,
        sink,
        get pushes() {
          return state.pushes;
        },
        get ends() {
          return state.ends;
        },
        get cancels() {
          return state.cancels;
        },
        get disposes() {
          return state.disposes;
        },
      } as RecordedSink;
      sinks.set(key, recorded);
    }
    return recorded.sink;
  };
  const mixer = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, resolveSink });
  mixer.play("speech_a", 1, pcm([10]));
  mixer.play("speech_a", 1, pcm([20]));
  mixer.play("speech_a", 2, pcm([30]));
  mixer.play("speech_b", 2, pcm([40]));
  assert.deepEqual(events, [
    "resolve:speech_a:1",
    "cancel:speech_a:1",
    "resolve:speech_a:2",
    "cancel:speech_a:2",
    "resolve:speech_b:2",
  ]);
  assert.deepEqual(sinks.get("speech_a:1")?.pushes, [pcm([10]), pcm([20])]);
  assert.deepEqual(sinks.get("speech_a:2")?.pushes, [pcm([30])]);
  assert.deepEqual(sinks.get("speech_b:2")?.pushes, [pcm([40])]);
  assert.equal(sinks.get("speech_a:1")?.cancels, 1);
  assert.equal(sinks.get("speech_a:2")?.cancels, 1);

  assert.equal(mixer.end(), true);
  assert.equal(mixer.end(), false);
  assert.equal(sinks.get("speech_b:2")?.ends, 1);

  const afterEnd = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, resolveSink });
  afterEnd.play("speech_c", 5, pcm([50]));
  assert.equal(afterEnd.end(), true);
  assert.equal(sinks.get("speech_c:5")?.ends, 1);
  afterEnd.play("speech_c", 6, pcm([60]));
  assert.equal(sinks.get("speech_c:5")?.cancels, 0, "clean end must not look like cancellation");
  assert.equal(sinks.get("speech_c:6")?.cancels, 0);
});

test("cancel fallback disposes when the sink refuses cancellation, and end falls back to dispose", () => {
  const refusing = recordingSink({ cancelResult: false });
  const mixer = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: refusing.sink });
  mixer.play("speech_cancel", 3, pcm([1]));
  mixer.stop();
  assert.equal(refusing.cancels, 1);
  assert.equal(refusing.disposes, 1);

  const noEnd = recordingSink({ endResult: false });
  const ending = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: noEnd.sink });
  ending.play("speech_end", 3, pcm([1]));
  assert.equal(ending.end(), false);
  assert.equal(noEnd.ends, 1);
  assert.equal(noEnd.disposes, 1);
});

test("invalid frames, missing sinks, and sink refusals fail the mixer closed", () => {
  const recorded = recordingSink();
  const mixer = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: recorded.sink });
  assert.throws(() => mixer.play("speech_bad", 1, new Uint8Array([1])), /webview2_playback_pcm_rejected/u);
  assert.equal(mixer.ready, false);
  assert.equal(mixer.failureReason, "webview2_playback_pcm_rejected");
  assert.throws(() => mixer.play("speech_bad", 1, pcm([1])), /webview2_playback_pcm_rejected/u);
  assert.equal(mixer.aecPassed, false);

  const empty = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: recorded.sink });
  assert.throws(() => empty.play("speech_empty", 1, new Uint8Array(0)), /webview2_playback_pcm_rejected/u);

  const badJob = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: recorded.sink });
  assert.throws(() => badJob.play("", 1, pcm([1])), /webview2_playback_job_id_invalid/u);

  const badEpoch = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: recorded.sink });
  assert.throws(() => badEpoch.play("speech_epoch", -1, pcm([1])), /webview2_playback_epoch_invalid/u);

  const missing = createWebPlaybackBridgeMixer({
    mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE,
    resolveSink: () => undefined,
  });
  assert.throws(() => missing.play("speech_missing", 1, pcm([1])), /webview2_playback_sink_unavailable/u);
  assert.equal(missing.failureReason, "webview2_playback_sink_unavailable");

  const refusingSink = recordingSink({
    push: () => ({ ok: false, reason: "backpressure_overflow", terminalStatus: "cancelled" }),
  });
  const refused = createWebPlaybackBridgeMixer({ mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE, sink: refusingSink.sink });
  assert.throws(() => refused.play("speech_backpressure", 1, pcm([1])), /webview2_playback_backpressure_overflow/u);
  assert.equal(refused.failureReason, "webview2_playback_backpressure_overflow");
  assert.equal(refusingSink.cancels, 1);
});

test("disabled and closed mixers refuse playback while stop and close remain idempotent", () => {
  const recorded = recordingSink();
  let enabled = false;
  const mixer = createWebPlaybackBridgeMixer({
    mode: WEB_PLAYBACK_BRIDGE_PLAYBACK_MODE,
    sink: recorded.sink,
    enabled: () => enabled,
  });
  assert.equal(mixer.ready, false);
  assert.throws(() => mixer.play("speech_disabled", 1, pcm([1])), /webview2_playback_mixer_disabled/u);
  enabled = true;
  assert.equal(mixer.ready, true);
  mixer.play("speech_enabled", 1, pcm([1]));
  mixer.close();
  mixer.close();
  assert.equal(recorded.cancels, 1);
  assert.equal(mixer.ready, false);
  assert.throws(() => mixer.play("speech_closed", 1, pcm([1])), /webview2_playback_mixer_closed/u);
  mixer.stop();
  assert.equal(recorded.cancels, 1);
});

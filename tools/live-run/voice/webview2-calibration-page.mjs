export const CALIBRATION_CSP =
  "default-src 'self'; worker-src 'self'; media-src 'self'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

export const CALIBRATION_MEDIA_CONSTRAINTS = Object.freeze({
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: false,
});

export function buildCalibrationPageHtml({ token = "" } = {}) {
  const safeToken = String(token).replace(/[^A-Za-z0-9_-]/gu, "");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<meta name="gb-calibration-token" content="${safeToken}">`,
    "<title>GameBuddy WebView2 Acoustic AEC Calibration</title>",
    "</head>",
    "<body>",
    '<main id="calibration-root">calibration</main>',
    '<script src="/calibration-page.js"></script>',
    "</body>",
    "</html>",
  ].join("\n");
}

export function buildCalibrationWorkletSource() {
  return `class CalibrationPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.input = new Float32Array(0);
    this.inputRate = 16000;
    this.finished = false;
    this.started = false;
    this.emitted = 0;
    this.expected = 0;
    this.done = false;
    this.port.onmessage = (event) => {
      const message = event && event.data ? event.data : null;
      if (!message) return;
      if (message.type === "enqueue") {
        const incoming = message.samples instanceof Float32Array ? message.samples : new Float32Array(message.samples || []);
        if (incoming.length > 0) {
          const merged = new Float32Array(this.input.length + incoming.length);
          merged.set(this.input, 0);
          merged.set(incoming, this.input.length);
          this.input = merged;
        }
        if (typeof message.sampleRate === "number" && message.sampleRate > 0) this.inputRate = message.sampleRate;
      } else if (message.type === "reset") {
        this.input = new Float32Array(0);
        this.inputRate = 16000;
        this.finished = false;
        this.started = false;
        this.emitted = 0;
        this.expected = 0;
        this.done = false;
      } else if (message.type === "finish") {
        this.finished = true;
        this.expected = Math.ceil((this.input.length * sampleRate) / this.inputRate);
      }
    };
  }
  process(inputs, outputs) {
    const channel = outputs[0] && outputs[0][0] ? outputs[0][0] : null;
    if (!channel) return true;
    if (!this.started && this.input.length > 0) {
      this.started = true;
      this.port.postMessage({ kind: "playback_started" });
    }
    const ratio = this.inputRate / sampleRate;
    for (let index = 0; index < channel.length; index += 1) {
      const position = this.emitted * ratio;
      if (this.input.length > 0 && position < this.input.length) {
        const lower = Math.min(this.input.length - 1, Math.floor(position));
        const upper = Math.min(this.input.length - 1, lower + 1);
        const fraction = position - lower;
        channel[index] = this.input[lower] * (1 - fraction) + this.input[upper] * fraction;
        this.emitted += 1;
      } else {
        channel[index] = 0;
      }
    }
    if (this.finished && this.expected > 0 && this.emitted >= this.expected && !this.done) {
      this.done = true;
      this.port.postMessage({
        kind: "playback_done",
        emittedOutputFrames: this.emitted,
        expectedOutputFrames: this.expected,
        inputFrames: this.input.length,
        sampleRate: sampleRate,
        inputRate: this.inputRate,
      });
    }
    return true;
  }
}

class CalibrationCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.batch = new Float32Array(1024);
    this.batchCount = 0;
    this.port.onmessage = (event) => {
      const message = event && event.data ? event.data : null;
      if (!message) return;
      if (message.type === "set_active") this.active = message.active === true;
    };
  }
  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0] ? inputs[0][0] : null;
    const output = outputs[0] && outputs[0][0] ? outputs[0][0] : null;
    if (output) output.fill(0);
    if (!input) return true;
    let offset = 0;
    while (offset < input.length) {
      const capacity = this.batch.length - this.batchCount;
      const take = Math.min(capacity, input.length - offset);
      this.batch.set(input.subarray(offset, offset + take), this.batchCount);
      this.batchCount += take;
      offset += take;
      if (this.batchCount === this.batch.length) {
        if (this.active) {
          this.port.postMessage({ kind: "capture_chunk", samples: this.batch.slice(0), sampleRate: sampleRate });
        }
        this.batchCount = 0;
      }
    }
    return true;
  }
}

registerProcessor("calibration-playback-processor", CalibrationPlaybackProcessor);
registerProcessor("calibration-capture-processor", CalibrationCaptureProcessor);`;
}

export function buildCalibrationPageScript() {
  return `(function () {
"use strict";
var TOKEN_META = document.querySelector('meta[name="gb-calibration-token"]');
var TOKEN = TOKEN_META ? String(TOKEN_META.getAttribute("content") || "") : "";
var ORIGIN = window.location.origin;
var HARNESS = "webview2_same_origin_audiocontext";
var PLAYBACK_HEADROOM_GAIN = 0.72;
var REQUESTED_CONSTRAINTS = ${JSON.stringify(CALIBRATION_MEDIA_CONSTRAINTS)};
var PLAYBACK_TIMEOUT_MS = 15000;
var CAPTURE_TIMEOUT_MS = 8000;
var state = {
  initialized: false,
  audioContext: null,
  sampleRate: 0,
  playbackNode: null,
  playbackMode: null,
  playbackInput: new Float32Array(0),
  playbackFinished: false,
  playbackEmitted: 0,
  playbackExpected: 0,
  playbackDone: false,
  playbackDoneResolve: null,
  playbackStarted: false,
  captureNode: null,
  captureMode: null,
  captureActive: false,
  captureChunks: [],
  captureFrames: 0,
  mediaStream: null,
  sourceNode: null,
  track: null,
  settings: {},
  echoCancellationApplied: false,
  noiseSuppressionApplied: false,
  autoGainControlApplied: false,
  errors: []
};

function safeError(error) {
  var text = error && error.message ? String(error.message) : String(error);
  return text.replace(/[^A-Za-z0-9_.: -]/g, "?").slice(0, 160);
}
function recordError(message) {
  var value = String(message).slice(0, 160);
  state.errors.push(value);
  if (state.errors.length > 50) state.errors.splice(0, state.errors.length - 50);
}
function delay(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}
function withTimeout(promise, ms, code) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error(code)); }, ms);
    promise.then(function (value) { clearTimeout(timer); resolve(value); }, function (error) { clearTimeout(timer); reject(error); });
  });
}
function concatBytes(left, right) {
  var merged = new Uint8Array(left.length + right.length);
  merged.set(left, 0);
  merged.set(right, left.length);
  return merged;
}
function apiHeaders(extra) {
  var headers = { "X-GB-Calibration-Token": TOKEN };
  if (extra) {
    for (var key in extra) {
      if (Object.prototype.hasOwnProperty.call(extra, key)) headers[key] = extra[key];
    }
  }
  return headers;
}
function resetPlaybackState() {
  state.playbackInput = new Float32Array(0);
  state.playbackFinished = false;
  state.playbackEmitted = 0;
  state.playbackExpected = 0;
  state.playbackDone = false;
  state.playbackStarted = false;
  state.playbackDoneResolve = null;
  if (state.playbackMode === "audioworklet" && state.playbackNode) {
    try { state.playbackNode.port.postMessage({ type: "reset" }); } catch (error) { recordError("playback_reset_post_failed:" + safeError(error)); }
  }
}
function appendPlaybackFrames(samples) {
  if (!samples || samples.length === 0) return;
  var merged = new Float32Array(state.playbackInput.length + samples.length);
  merged.set(state.playbackInput, 0);
  merged.set(samples, state.playbackInput.length);
  state.playbackInput = merged;
}
function finishPlaybackInput() {
  state.playbackFinished = true;
  state.playbackExpected = Math.ceil((state.playbackInput.length * state.sampleRate) / 16000);
  if (state.playbackNode) {
    try { state.playbackNode.port.postMessage({ type: "finish" }); } catch (error) { recordError("playback_finish_post_failed:" + safeError(error)); }
  }
}
function triggerPlaybackStarted() {
  if (state.playbackStarted) return;
  state.playbackStarted = true;
}
function triggerPlaybackDone(result) {
  if (state.playbackDone) return;
  state.playbackDone = true;
  if (typeof state.playbackDoneResolve === "function") {
    var resolve = state.playbackDoneResolve;
    state.playbackDoneResolve = null;
    resolve(result);
  }
}
function onWorkletPlaybackMessage(event) {
  var message = event && event.data ? event.data : null;
  if (!message) return;
  if (message.kind === "playback_started") triggerPlaybackStarted();
  else if (message.kind === "playback_done") {
    triggerPlaybackDone({
      emittedOutputFrames: message.emittedOutputFrames,
      expectedOutputFrames: message.expectedOutputFrames,
      inputFrames: message.inputFrames,
      sampleRate: message.sampleRate,
      processor: "audioworklet"
    });
  } else if (message.kind === "error") recordError("worklet_playback_error:" + String(message.message || "unknown").slice(0, 120));
}
function onWorkletCaptureMessage(event) {
  var message = event && event.data ? event.data : null;
  if (!message || message.kind !== "capture_chunk") return;
  if (!state.captureActive) return;
  var samples = message.samples instanceof Float32Array ? message.samples : new Float32Array(message.samples || []);
  if (samples.length === 0) return;
  var copy = new Float32Array(samples.length);
  copy.set(samples);
  state.captureChunks.push(copy);
  state.captureFrames += copy.length;
}
function scriptPlaybackProcess(event) {
  var output = event.outputBuffer.getChannelData(0);
  var input = state.playbackInput;
  if (!state.playbackStarted && input.length > 0) triggerPlaybackStarted();
  var ratio = 16000 / state.sampleRate;
  for (var index = 0; index < output.length; index += 1) {
    var position = state.playbackEmitted * ratio;
    if (input.length > 0 && position < input.length) {
      var lower = Math.min(input.length - 1, Math.floor(position));
      var upper = Math.min(input.length - 1, lower + 1);
      var fraction = position - lower;
      output[index] = input[lower] * (1 - fraction) + input[upper] * fraction;
      state.playbackEmitted += 1;
    } else {
      output[index] = 0;
    }
  }
  if (state.playbackFinished && state.playbackExpected > 0 && state.playbackEmitted >= state.playbackExpected && !state.playbackDone) {
    triggerPlaybackDone({
      emittedOutputFrames: state.playbackEmitted,
      expectedOutputFrames: state.playbackExpected,
      inputFrames: input.length,
      sampleRate: state.sampleRate,
      processor: "scriptprocessor"
    });
  }
}
function scriptCaptureProcess(event) {
  var input = event.inputBuffer.getChannelData(0);
  var output = event.outputBuffer.getChannelData(0);
  if (output) output.fill(0);
  if (!state.captureActive) return;
  var copy = new Float32Array(input.length);
  copy.set(input);
  state.captureChunks.push(copy);
  state.captureFrames += copy.length;
}
function enqueuePcm16Bytes(bytes) {
  if (!bytes || bytes.length === 0) return;
  var sampleCount = Math.floor(bytes.length / 2);
  var samples = new Float32Array(sampleCount);
  var view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  for (var index = 0; index < sampleCount; index += 1) samples[index] = view.getInt16(index * 2, true) / 32768;
  if (state.playbackMode === "audioworklet" && state.playbackNode) {
    state.playbackNode.port.postMessage({ type: "enqueue", samples: samples, sampleRate: 16000 });
  } else {
    appendPlaybackFrames(samples);
    state.playbackExpected = Math.ceil((state.playbackInput.length * state.sampleRate) / 16000);
  }
}
async function streamAudioToPlayback(utteranceId) {
  var response = await fetch("/api/calibration/audio/" + encodeURIComponent(utteranceId), {
    method: "GET",
    headers: apiHeaders({ "Accept": "application/octet-stream" }),
    cache: "no-store"
  });
  if (!response.ok) throw new Error("audio_http_" + response.status);
  if (!response.body || typeof response.body.getReader !== "function") {
    var whole = new Uint8Array(await response.arrayBuffer());
    enqueuePcm16Bytes(whole.subarray(0, whole.length - (whole.length % 2)));
    finishPlaybackInput();
    return;
  }
  var reader = response.body.getReader();
  var carry = new Uint8Array(0);
  while (true) {
    var step = await reader.read();
    if (step.done) break;
    var chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value);
    var merged = concatBytes(carry, chunk);
    var evenLength = merged.length - (merged.length % 2);
    if (evenLength > 0) enqueuePcm16Bytes(merged.subarray(0, evenLength));
    carry = evenLength < merged.length ? merged.slice(evenLength) : new Uint8Array(0);
  }
  finishPlaybackInput();
}
function resampleCaptureTo16kInt16(targetFramesAtContextRate) {
  var sourceRate = state.sampleRate;
  var total = 0;
  var chunks = state.captureChunks;
  var limit = targetFramesAtContextRate;
  var limited = [];
  for (var index = 0; index < chunks.length && total < limit; index += 1) {
    var remaining = limit - total;
    var chunk = chunks[index].length <= remaining ? chunks[index] : chunks[index].subarray(0, remaining);
    limited.push(chunk);
    total += chunk.length;
  }
  var outputFrames = Math.max(1, Math.floor((total * 16000) / sourceRate));
  var samples = new Int16Array(outputFrames);
  for (var frame = 0; frame < outputFrames; frame += 1) {
    var position = (frame * sourceRate) / 16000;
    var lower = Math.min(total - 1, Math.floor(position));
    var upper = Math.min(total - 1, lower + 1);
    var fraction = position - lower;
    var lowValue = readLimitedSample(limited, lower);
    var highValue = readLimitedSample(limited, upper);
    var value = lowValue * (1 - fraction) + highValue * fraction;
    var clipped = Math.max(-1, Math.min(1, value));
    samples[frame] = Math.round(clipped * 32767);
  }
  var encoded = new Uint8Array(samples.length * 2);
  var view = new DataView(encoded.buffer);
  for (var sampleIndex = 0; sampleIndex < samples.length; sampleIndex += 1) view.setInt16(sampleIndex * 2, samples[sampleIndex], true);
  return encoded;
}
function readLimitedSample(chunks, frameIndex) {
  var offset = 0;
  for (var index = 0; index < chunks.length; index += 1) {
    var chunk = chunks[index];
    if (frameIndex < offset + chunk.length) return chunk[frameIndex - offset];
    offset += chunk.length;
  }
  return 0;
}
async function uploadCapture(captureId, pcmBytes) {
  var response = await fetch("/api/calibration/upload/" + encodeURIComponent(captureId), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/octet-stream" }),
    body: pcmBytes,
    cache: "no-store"
  });
  var payload = null;
  try { payload = await response.json(); } catch (error) {}
  if (!response.ok || !payload || payload.ok !== true) throw new Error("capture_upload_http_" + response.status);
  return payload;
}
function buildStatus(extraErrors) {
  var errors = state.errors.concat(extraErrors || []);
  var ctx = state.audioContext;
  var track = state.track;
  var settings = state.settings || {};
  var origin = ORIGIN;
  var loopback = false;
  try {
    var parsed = new URL(window.location.href);
    loopback = parsed.protocol === "http:" && parsed.hostname === "127.0.0.1";
  } catch (error) {}
  return {
    ok: errors.length === 0 && !!ctx && ctx.state === "running" && !!track,
    harness: HARNESS,
    origin: origin,
    sameOrigin: origin === window.location.origin,
    secureContext: window.isSecureContext === true,
    loopbackHttp: loopback,
    audioContextState: ctx ? ctx.state : "unavailable",
    sampleRate: ctx ? ctx.sampleRate : null,
    playbackProcessorMode: state.playbackMode,
    captureProcessorMode: state.captureMode,
    getUserMedia: {
      requestedEchoCancellation: REQUESTED_CONSTRAINTS.echoCancellation === true,
      requestedNoiseSuppression: REQUESTED_CONSTRAINTS.noiseSuppression === true,
      requestedAutoGainControl: REQUESTED_CONSTRAINTS.autoGainControl === true,
      echoCancellationApplied: settings.echoCancellation === true,
      noiseSuppressionApplied: settings.noiseSuppression === true,
      autoGainControlApplied: settings.autoGainControl === true,
      hasAudioTrack: !!track,
      trackReadyState: track ? track.readyState : null,
      trackLabelPresent: !!(track && typeof track.label === "string" && track.label.length > 0)
    },
    errors: errors
  };
}
async function initialize() {
  if (state.initialized) return buildStatus();
  var errors = [];
  var parsed = null;
  try { parsed = new URL(window.location.href); } catch (error) { errors.push("location_unavailable"); }
  if (parsed && (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1")) errors.push("non_loopback_origin");
  if (window.isSecureContext !== true) errors.push("insecure_context");
  var AudioContextCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextCtor) errors.push("audio_context_unavailable");
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") errors.push("media_devices_unavailable");
  if (errors.length > 0) return buildStatus(errors);
  var ctx = null;
  try {
    ctx = new AudioContextCtor({ latencyHint: "interactive", sampleRate: 16000 });
  } catch (error) {
    try {
      ctx = new AudioContextCtor({ latencyHint: "interactive" });
    } catch (fallbackError) {
      errors.push("audio_context_ctor_failed:" + safeError(fallbackError));
      return buildStatus(errors);
    }
  }
  state.audioContext = ctx;
  state.sampleRate = ctx.sampleRate;
  var playbackMode = null;
  var captureMode = null;
  var workletOk = false;
  if (ctx.audioWorklet && typeof AudioWorkletNode === "function") {
    try {
      await ctx.audioWorklet.addModule("/calibration-worklet.js");
      var playbackNode = new AudioWorkletNode(ctx, "calibration-playback-processor", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      var captureNode = new AudioWorkletNode(ctx, "calibration-capture-processor", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      playbackNode.port.onmessage = onWorkletPlaybackMessage;
      captureNode.port.onmessage = onWorkletCaptureMessage;
      if (typeof ctx.createGain === "function") {
        var playbackGain = ctx.createGain();
        playbackGain.gain.value = PLAYBACK_HEADROOM_GAIN;
        playbackNode.connect(playbackGain);
        playbackGain.connect(ctx.destination);
      } else {
        playbackNode.connect(ctx.destination);
      }
      captureNode.connect(ctx.destination);
      state.playbackNode = playbackNode;
      state.captureNode = captureNode;
      playbackMode = "audioworklet";
      captureMode = "audioworklet";
      workletOk = true;
    } catch (error) {
      recordError("audio_worklet_failed:" + safeError(error));
      state.playbackNode = null;
      state.captureNode = null;
    }
  }
  if (!workletOk) {
    if (typeof ctx.createScriptProcessor !== "function") {
      errors.push("script_processor_unavailable");
      return buildStatus(errors);
    }
    var scriptPlayback = ctx.createScriptProcessor(1024, 0, 1);
    var scriptCapture = ctx.createScriptProcessor(1024, 1, 1);
    scriptPlayback.onaudioprocess = scriptPlaybackProcess;
    scriptCapture.onaudioprocess = scriptCaptureProcess;
    if (typeof ctx.createGain === "function") {
      var scriptGain = ctx.createGain();
      scriptGain.gain.value = PLAYBACK_HEADROOM_GAIN;
      scriptPlayback.connect(scriptGain);
      scriptGain.connect(ctx.destination);
    } else {
      scriptPlayback.connect(ctx.destination);
    }
    scriptCapture.connect(ctx.destination);
    state.playbackNode = scriptPlayback;
    state.captureNode = scriptCapture;
    playbackMode = "scriptprocessor";
    captureMode = "scriptprocessor";
  }
  state.playbackMode = playbackMode;
  state.captureMode = captureMode;
  var stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: REQUESTED_CONSTRAINTS, video: false });
  } catch (error) {
    errors.push("get_user_media_failed:" + safeError(error));
    return buildStatus(errors);
  }
  var tracks = stream.getAudioTracks ? stream.getAudioTracks() : [];
  if (tracks.length === 0) {
    errors.push("get_user_media_no_audio_track");
    return buildStatus(errors);
  }
  state.mediaStream = stream;
  state.track = tracks[0];
  try {
    state.settings = typeof state.track.getSettings === "function" ? state.track.getSettings() : {};
  } catch (error) {
    state.settings = {};
  }
  state.echoCancellationApplied = state.settings.echoCancellation === true;
  state.noiseSuppressionApplied = state.settings.noiseSuppression === true;
  state.autoGainControlApplied = state.settings.autoGainControl === true;
  state.sourceNode = ctx.createMediaStreamSource(stream);
  state.sourceNode.connect(state.captureNode);
  if (ctx.state !== "running") {
    try { await ctx.resume(); } catch (error) { errors.push("audio_context_resume_failed:" + safeError(error)); }
  }
  state.initialized = errors.length === 0;
  return buildStatus(errors);
}
function waitForCaptureFrames(targetFrames) {
  var deadline = Date.now() + CAPTURE_TIMEOUT_MS;
  return new Promise(function (resolve, reject) {
    function check() {
      if (state.captureFrames >= targetFrames) { resolve(); return; }
      if (Date.now() > deadline) { reject(new Error("capture_timeout")); return; }
      setTimeout(check, 10);
    }
    check();
  });
}
async function playAndCapture(options) {
  if (!state.initialized) return { ok: false, reasonCode: "calibration_not_initialized", status: buildStatus() };
  var utteranceId = options && options.utteranceId ? String(options.utteranceId) : "";
  var captureId = options && options.captureId ? String(options.captureId) : "";
  var tailMs = options && typeof options.tailMs === "number" && options.tailMs >= 0 ? options.tailMs : 300;
  if (!utteranceId || !captureId) return { ok: false, reasonCode: "calibration_options_invalid", status: buildStatus() };
  resetPlaybackState();
  state.captureChunks = [];
  state.captureFrames = 0;
  state.captureActive = true;
  if (state.captureMode === "audioworklet" && state.captureNode) {
    try { state.captureNode.port.postMessage({ type: "set_active", active: true }); } catch (error) { recordError("capture_active_post_failed:" + safeError(error)); }
  }
  var donePromise = new Promise(function (resolve) { state.playbackDoneResolve = resolve; });
  var result = null;
  var failure = null;
  try {
    await streamAudioToPlayback(utteranceId);
    var playback = await withTimeout(donePromise, PLAYBACK_TIMEOUT_MS, "playback_timeout");
    var tailFrames = Math.round((tailMs / 1000) * state.sampleRate);
    var targetCaptureFrames = playback.emittedOutputFrames + tailFrames;
    await waitForCaptureFrames(targetCaptureFrames);
    state.captureActive = false;
    if (state.captureMode === "audioworklet" && state.captureNode) {
      try { state.captureNode.port.postMessage({ type: "set_active", active: false }); } catch (error) {}
    }
    var residual = resampleCaptureTo16kInt16(targetCaptureFrames);
    var upload = await uploadCapture(captureId, residual);
    result = {
      ok: true,
      captureId: captureId,
      harness: HARNESS,
      sameOrigin: ORIGIN === window.location.origin,
      secureContext: window.isSecureContext === true,
      audioContextState: state.audioContext.state,
      playbackProcessorMode: state.playbackMode,
      captureProcessorMode: state.captureMode,
      echoCancellationApplied: state.echoCancellationApplied,
      playbackEmittedOutputFrames: playback.emittedOutputFrames,
      tailFrames: tailFrames,
      targetCaptureFramesAtContextRate: targetCaptureFrames,
      capturedFramesAtContextRate: state.captureFrames,
      residualPcm16Frames: residual.length / 2,
      sampleRate: state.sampleRate,
      upload: { frames: upload && typeof upload.frames === "number" ? upload.frames : residual.length / 2 }
    };
  } catch (error) {
    failure = safeError(error);
  } finally {
    state.captureActive = false;
    if (state.captureMode === "audioworklet" && state.captureNode) {
      try { state.captureNode.port.postMessage({ type: "set_active", active: false }); } catch (error) {}
    }
  }
  if (failure !== null) return { ok: false, reasonCode: "play_capture_failed:" + failure, status: buildStatus() };
  return result;
}
async function closePage() {
  state.captureActive = false;
  if (state.mediaStream) {
    try { state.mediaStream.getTracks().forEach(function (track) { try { track.stop(); } catch (error) {} }); } catch (error) {}
  }
  if (state.sourceNode) { try { state.sourceNode.disconnect(); } catch (error) {} }
  if (state.audioContext) { try { await state.audioContext.close(); } catch (error) {} }
  return { ok: true };
}
window.__gbCalibration = Object.freeze({
  init: initialize,
  status: function () { return buildStatus(); },
  playAndCapture: playAndCapture,
  close: closePage
});
})();`;
}

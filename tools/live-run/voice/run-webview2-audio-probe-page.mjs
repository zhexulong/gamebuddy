export const PROBE_CSP =
  "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'";
export const WORKLET_BLOCK_QUANTA = 8;
export const VISIBLE_BASELINE_MS = 4_500;
export const HIDDEN_DURATION_MS = 9_000;
export const RESTORED_SETTLE_MS = 2_500;

export function buildProbePageHtml() {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    "<title>GameBuddy WebView2 Audio Probe</title>",
    "</head>",
    "<body>",
    '<main id="probe-root">probe</main>',
    '<script src="/probe-page.js"></script>',
    "</body>",
    "</html>",
  ].join("\n");
}

export function buildProbePageScript({
  visibleBaselineMs = VISIBLE_BASELINE_MS,
  hiddenDurationMs = HIDDEN_DURATION_MS,
  restoredSettleMs = RESTORED_SETTLE_MS,
  getUserMediaTimeoutMs = 2_500,
  hiddenGetUserMediaDelayMs = 1_200,
  telemetryBatchBlocks = 8,
  timerIntervalMs = 20,
} = {}) {
  const config = {
    visibleBaselineMs,
    hiddenDurationMs,
    restoredSettleMs,
    getUserMediaTimeoutMs,
    hiddenGetUserMediaDelayMs,
    hiddenWatchdogMs: hiddenDurationMs + 8_000,
    telemetryBatchBlocks,
    timerIntervalMs,
    csp: PROBE_CSP,
  };
  return `(function () {
"use strict";
var CFG = ${JSON.stringify(config)};
var phase = "visible";
var startedAtMs = performance.now();
var timeline = { startedAtMs: startedAtMs, hideRequestedAtMs: null, hiddenStartedAtMs: null, restoredDetectedAtMs: null, endedAtMs: null };
var phaseLog = [];
var events = [];
var errors = [];
var pendingBlocks = [];
var inFlight = [];
var workletBlockCount = 0;
var workletQuantumCount = 0;
var lastWorkletSeq = null;
var audioContext = null;
var workletNode = null;
var audioOk = false;
var finished = false;
var restoredResolved = false;
var resolveRestored = null;
var restoredPromise = new Promise(function (resolve) { resolveRestored = resolve; });
var timers = { expectedMs: CFG.timerIntervalMs, lastAt: null, perPhase: {} };
var raf = { lastAt: null, perPhase: {} };
var contextEvents = [];
var contextStatesSeen = {};
var getUserMediaRecords = [];
var permissionInfo = { secureContext: window.isSecureContext === true, hasMediaDevices: false, hasPermissionsApi: false, initialQueryState: null };

function safeError(error) {
  var text = error && error.message ? String(error.message) : String(error);
  return text.replace(/[^A-Za-z0-9_.: -]/g, "?").slice(0, 160);
}
function recordError(message) {
  var value = String(message).slice(0, 200);
  errors.push(value);
  if (errors.length > 50) errors.splice(0, errors.length - 50);
}
function postJson(path, body) {
  var options = { method: "POST", headers: { "Content-Type": "application/json", "Accept": "application/json" }, cache: "no-store" };
  if (body !== undefined && body !== null) options.body = JSON.stringify(body);
  return fetch(path, options).then(function (response) {
    if (!response.ok) {
      return response.text().then(function (text) { throw new Error("http_" + response.status + ":" + String(text).slice(0, 80)); });
    }
    return response.json();
  });
}
function getJson(path) {
  return fetch(path, { method: "GET", headers: { "Accept": "application/json" }, cache: "no-store" }).then(function (response) {
    if (!response.ok) throw new Error("http_" + response.status);
    return response.json();
  });
}
function recordEvent(type, data) {
  var event = { type: type, phase: phase, perfNowMs: performance.now(), visibilityState: document.visibilityState, documentHidden: document.hidden === true };
  if (data && typeof data === "object") {
    for (var key in data) {
      if (Object.prototype.hasOwnProperty.call(data, key)) event[key] = data[key];
    }
  }
  events.push(event);
  if (events.length > 200) events.splice(0, events.length - 200);
  postJson("/api/probe/event", event).then(handleServerPhase, function () { errors.push("event_post_failed:" + type); });
  return event;
}
function sampleContext() {
  var ctx = audioContext;
  return {
    phase: phase,
    perfNowMs: performance.now(),
    state: ctx ? ctx.state : "unavailable",
    currentTime: ctx && typeof ctx.currentTime === "number" ? ctx.currentTime : null,
    baseLatency: ctx && typeof ctx.baseLatency === "number" ? ctx.baseLatency : null,
    outputLatency: ctx && typeof ctx.outputLatency === "number" ? ctx.outputLatency : null,
  };
}
function handleServerPhase(data) {
  if (!data || data.ok !== true) return;
  if (phase === "hidden" && data.serverPhase === "restored") enterRestored(data, "telemetry");
}
function flushTelemetry(reason) {
  var blocks = pendingBlocks.splice(0, pendingBlocks.length);
  var payload = { phase: phase, flushReason: reason || "batch", blocks: blocks, context: sampleContext() };
  var promise = postJson("/api/probe/telemetry", payload).then(function (data) {
    handleServerPhase(data);
    return data;
  }, function (error) {
    recordError("telemetry_post_failed:" + safeError(error));
    return null;
  });
  inFlight.push(promise);
  promise.then(function () {
    var index = inFlight.indexOf(promise);
    if (index >= 0) inFlight.splice(index, 1);
  });
  return promise;
}
function ensureTimerBucket(map, key) {
  if (!map[key]) map[key] = { ticks: 0, maxGapMs: 0, sumAbsDriftMs: 0, maxDriftMs: -Infinity, minDriftMs: Infinity, lastGapMs: null, frames: 0 };
  return map[key];
}
function startTimerLoop() {
  setInterval(function () {
    var now = performance.now();
    if (timers.lastAt !== null) {
      var gap = now - timers.lastAt;
      var drift = gap - timers.expectedMs;
      var bucket = ensureTimerBucket(timers.perPhase, phase);
      bucket.ticks += 1;
      bucket.maxGapMs = Math.max(bucket.maxGapMs, gap);
      bucket.sumAbsDriftMs += Math.abs(drift);
      bucket.maxDriftMs = Math.max(bucket.maxDriftMs, drift);
      bucket.minDriftMs = Math.min(bucket.minDriftMs, drift);
      bucket.lastGapMs = gap;
    }
    timers.lastAt = now;
  }, timers.expectedMs);
}
function startRafLoop() {
  function frame() {
    var now = performance.now();
    var bucket = ensureTimerBucket(raf.perPhase, phase);
    bucket.frames += 1;
    if (raf.lastAt !== null) bucket.maxGapMs = Math.max(bucket.maxGapMs, now - raf.lastAt);
    raf.lastAt = now;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
function onWorkletMessage(event) {
  var data = event && event.data;
  if (!data) return;
  if (data.kind === "worklet_ready") { recordEvent("worklet_ready", data); return; }
  if (data.kind === "worklet_error") { recordError("audio_worklet_processor_error:" + String(data.message || "unknown").slice(0, 120)); return; }
  if (data.kind !== "worklet_block") return;
  workletBlockCount += 1;
  workletQuantumCount += data.quanta || 0;
  if (typeof data.seq === "number") lastWorkletSeq = data.seq;
  pendingBlocks.push(data);
  if (pendingBlocks.length >= CFG.telemetryBatchBlocks) flushTelemetry("batch");
}
function setPhase(next, reason, extra) {
  if (phase === next) return;
  var previous = phase;
  phase = next;
  phaseLog.push({ from: previous, to: next, perfNowMs: performance.now(), reason: reason || "transition", extra: extra || null });
  if (workletNode) {
    try { workletNode.port.postMessage({ type: "phase", phase: next }); } catch (error) { recordError("worklet_phase_post_failed:" + safeError(error)); }
  }
  recordEvent("phase_change", { from: previous, to: next, reason: reason || "transition" });
  flushTelemetry("phase_change");
}
function enterRestored(data, source) {
  if (phase !== "hidden" || restoredResolved) return;
  restoredResolved = true;
  timeline.restoredDetectedAtMs = performance.now();
  setPhase("restored", "server_restored", { source: source, restoredAtNodeMs: data && data.restoredAtNodeMs !== undefined ? data.restoredAtNodeMs : null });
  recordEvent("restored_detected", {
    source: source,
    restoredAtNodeMs: data && data.restoredAtNodeMs !== undefined ? data.restoredAtNodeMs : null,
  });
  resolveRestored(data || {});
}
function wait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}
function attemptGetUserMedia(label) {
  var rec = {
    label: label,
    phaseAtStart: phase,
    startedAtMs: performance.now(),
    settled: false,
    timedOut: false,
    outcome: "pending",
    elapsedMs: null,
    errorName: null,
    errorMessage: null,
    streamTrackCount: null,
    audioTrack: null,
  };
  getUserMediaRecords.push(rec);
  var start = rec.startedAtMs;
  var timeoutRef = setTimeout(function () {
    if (rec.settled) return;
    rec.timedOut = true;
    rec.outcome = "pending_after_timeout";
    rec.elapsedMs = performance.now() - start;
    recordEvent("get_user_media_timeout", { label: label, elapsedMs: rec.elapsedMs, phaseAtTimeout: phase });
  }, CFG.getUserMediaTimeoutMs);
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    clearTimeout(timeoutRef);
    rec.settled = true;
    rec.outcome = "unavailable";
    rec.errorName = "MediaDevicesUnavailable";
    rec.elapsedMs = 0;
    recordEvent("get_user_media_result", { label: label, outcome: rec.outcome, errorName: rec.errorName });
    return;
  }
  recordEvent("get_user_media_requested", { label: label, visibilityState: document.visibilityState });
  try {
    navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(function (stream) {
      clearTimeout(timeoutRef);
      rec.settled = true;
      rec.outcome = "resolved";
      rec.elapsedMs = performance.now() - start;
      var tracks = stream.getAudioTracks ? stream.getAudioTracks() : [];
      rec.streamTrackCount = stream.getTracks ? stream.getTracks().length : tracks.length;
      if (tracks.length > 0) {
        var settings = tracks[0].getSettings ? tracks[0].getSettings() : {};
        rec.audioTrack = {
          readyState: tracks[0].readyState,
          enabled: tracks[0].enabled,
          hasLabel: typeof tracks[0].label === "string" && tracks[0].label.length > 0,
          settings: { sampleRate: settings.sampleRate === undefined ? null : settings.sampleRate, channelCount: settings.channelCount === undefined ? null : settings.channelCount },
        };
      }
      if (stream.getTracks) stream.getTracks().forEach(function (track) { try { track.stop(); } catch (error) {} });
      recordEvent("get_user_media_result", { label: label, outcome: rec.outcome, elapsedMs: rec.elapsedMs, streamTrackCount: rec.streamTrackCount, hasAudioTrack: tracks.length > 0 });
    }, function (error) {
      clearTimeout(timeoutRef);
      rec.settled = true;
      rec.outcome = "rejected";
      rec.elapsedMs = performance.now() - start;
      rec.errorName = error && error.name ? String(error.name).slice(0, 80) : "Error";
      rec.errorMessage = error && error.message ? String(error.message).slice(0, 160) : "";
      recordEvent("get_user_media_result", { label: label, outcome: rec.outcome, errorName: rec.errorName, errorMessage: rec.errorMessage, elapsedMs: rec.elapsedMs });
    });
  } catch (error) {
    clearTimeout(timeoutRef);
    rec.settled = true;
    rec.outcome = "sync_error";
    rec.errorName = String(error && error.name || error).slice(0, 80);
    recordEvent("get_user_media_result", { label: label, outcome: rec.outcome, errorName: rec.errorName });
  }
}
async function setupAudio() {
  permissionInfo.hasMediaDevices = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  permissionInfo.hasPermissionsApi = !!(navigator.permissions && navigator.permissions.query);
  recordEvent("page_loaded", {
    visibilityState: document.visibilityState,
    documentHidden: document.hidden === true,
    isSecureContext: window.isSecureContext === true,
    hasMediaDevices: permissionInfo.hasMediaDevices,
    hasPermissionsApi: permissionInfo.hasPermissionsApi,
    userAgent: String(navigator.userAgent || "").slice(0, 180),
    csp: CFG.csp,
  });
  if (navigator.permissions && navigator.permissions.query) {
    try {
      var permissionStatus = await navigator.permissions.query({ name: "microphone" });
      permissionInfo.initialQueryState = permissionStatus.state;
      recordEvent("microphone_permission_query", { state: permissionStatus.state });
      permissionStatus.onchange = function () { recordEvent("microphone_permission_change", { state: permissionStatus.state }); };
    } catch (error) {
      recordEvent("microphone_permission_query_error", { errorName: safeError(error) });
    }
  }
  var AudioContextCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextCtor) {
    recordError("audio_context_unavailable");
    return false;
  }
  try {
    audioContext = new AudioContextCtor({ latencyHint: "interactive" });
  } catch (error) {
    recordError("audio_context_ctor_failed:" + safeError(error));
    return false;
  }
  audioContext.onstatechange = function () {
    var state = audioContext.state;
    contextStatesSeen[state] = true;
    contextEvents.push({ phase: phase, perfNowMs: performance.now(), state: state, currentTime: audioContext.currentTime });
    if (contextEvents.length > 100) contextEvents.splice(0, contextEvents.length - 100);
    recordEvent("audio_context_state_change", { state: state, currentTime: audioContext.currentTime });
  };
  contextStatesSeen[audioContext.state] = true;
  recordEvent("audio_context_created", {
    state: audioContext.state,
    sampleRate: audioContext.sampleRate,
    baseLatency: audioContext.baseLatency,
    outputLatency: audioContext.outputLatency,
  });
  if (!audioContext.audioWorklet) {
    recordError("audio_worklet_unavailable");
    return false;
  }
  try {
    await audioContext.audioWorklet.addModule("/probe-worklet.js");
  } catch (error) {
    recordError("audio_worklet_add_module_failed:" + safeError(error));
    return false;
  }
  try {
    workletNode = new AudioWorkletNode(audioContext, "probe-processor", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    workletNode.port.onmessage = onWorkletMessage;
    workletNode.onprocessorerror = function (event) { recordError("audio_processor_error:" + safeError(event && event.message ? event.message : event)); };
    workletNode.connect(audioContext.destination);
  } catch (error) {
    recordError("audio_worklet_node_failed:" + safeError(error));
    return false;
  }
  try {
    if (audioContext.state !== "running") await audioContext.resume();
  } catch (error) {
    recordError("audio_context_resume_failed:" + safeError(error));
  }
  contextStatesSeen[audioContext.state] = true;
  recordEvent("audio_worklet_started", { state: audioContext.state, sampleRate: audioContext.sampleRate, currentTime: audioContext.currentTime });
  return audioContext.state === "running";
}
function buildSummary() {
  timeline.endedAtMs = performance.now();
  var visibleMs = timeline.hiddenStartedAtMs !== null ? timeline.hiddenStartedAtMs - timeline.startedAtMs : timeline.endedAtMs - timeline.startedAtMs;
  var hiddenMs = timeline.hiddenStartedAtMs !== null && timeline.restoredDetectedAtMs !== null ? timeline.restoredDetectedAtMs - timeline.hiddenStartedAtMs : null;
  var restoredMs = timeline.restoredDetectedAtMs !== null ? timeline.endedAtMs - timeline.restoredDetectedAtMs : null;
  return {
    audioOk: audioOk,
    phase: phase,
    phases: { visibleMs: visibleMs, hiddenMs: hiddenMs, restoredMs: restoredMs },
    timeline: timeline,
    phaseLog: phaseLog,
    events: events,
    errors: errors,
    permissionInfo: permissionInfo,
    timers: { expectedMs: timers.expectedMs, perPhase: timers.perPhase },
    raf: { perPhase: raf.perPhase },
    context: {
      initialState: contextEvents.length > 0 ? contextEvents[0].state : null,
      finalState: audioContext ? audioContext.state : null,
      statesSeen: Object.keys(contextStatesSeen),
      events: contextEvents,
      sampleRate: audioContext ? audioContext.sampleRate : null,
      baseLatency: audioContext && typeof audioContext.baseLatency === "number" ? audioContext.baseLatency : null,
      outputLatency: audioContext && typeof audioContext.outputLatency === "number" ? audioContext.outputLatency : null,
    },
    getUserMedia: getUserMediaRecords,
    workletBlocks: { blockCount: workletBlockCount, quantumCount: workletQuantumCount, lastSeq: lastWorkletSeq },
    userAgent: String(navigator.userAgent || "").slice(0, 180),
  };
}
async function run() {
  recordEvent("page_script_start", {});
  startTimerLoop();
  startRafLoop();
  document.addEventListener("visibilitychange", function () {
    recordEvent("visibility_change", { visibilityState: document.visibilityState, documentHidden: document.hidden === true });
  });
  audioOk = await setupAudio();
  recordEvent("audio_setup_result", { ok: audioOk });
  setTimeout(function () {
    if (phase === "visible") attemptGetUserMedia("visible");
    else recordEvent("visible_get_user_media_skipped", { phase: phase });
  }, 600);
  await wait(CFG.visibleBaselineMs);
  recordEvent("visible_baseline_complete", { audioOk: audioOk });
  await flushTelemetry("visible_end");
  timeline.hideRequestedAtMs = performance.now();
  var hideResponse = null;
  try {
    hideResponse = await postJson("/api/probe/hide", { phase: phase, requestedAtMs: timeline.hideRequestedAtMs, audioOk: audioOk });
  } catch (error) {
    recordError("hide_request_failed:" + safeError(error));
  }
  if (hideResponse && hideResponse.ok === true) {
    timeline.hiddenStartedAtMs = performance.now();
    setPhase("hidden", "hide_confirmed", { hwnd: hideResponse.hwnd, visibleAfter: hideResponse.visibleAfter, hiddenAtNodeMs: hideResponse.hiddenAtNodeMs });
    recordEvent("hidden_phase_started", { hwnd: hideResponse.hwnd, visibleBefore: hideResponse.visibleBefore, visibleAfter: hideResponse.visibleAfter, hiddenAtNodeMs: hideResponse.hiddenAtNodeMs });
    var hiddenGumScheduleAt = performance.now();
    setTimeout(function () {
      if (phase === "hidden") {
        recordEvent("hidden_get_user_media_timer_fired", { scheduledDelayMs: CFG.hiddenGetUserMediaDelayMs, actualDelayMs: performance.now() - hiddenGumScheduleAt });
        attemptGetUserMedia("hidden");
      } else {
        recordEvent("hidden_get_user_media_timer_skipped", { phase: phase, actualDelayMs: performance.now() - hiddenGumScheduleAt });
      }
    }, CFG.hiddenGetUserMediaDelayMs);
    var pollTimer = setInterval(function () {
      if (phase !== "hidden" || finished) return;
      getJson("/api/probe/status").then(function (data) {
        if (phase === "hidden" && data && data.serverPhase === "restored") enterRestored({ ok: true, serverPhase: data.serverPhase, restoredAtNodeMs: data.restoredAtNodeMs }, "poll");
      }, function () {});
    }, 750);
    var watchdog = setTimeout(function () {
      if (phase === "hidden" && !restoredResolved) {
        recordError("hidden_restore_timeout");
        enterRestored({ ok: true, restoredAtNodeMs: null }, "watchdog");
      }
    }, CFG.hiddenWatchdogMs);
    await restoredPromise;
    clearInterval(pollTimer);
    clearTimeout(watchdog);
  } else {
    timeline.hiddenStartedAtMs = null;
    recordEvent("hide_phase_skipped", {});
  }
  await wait(CFG.restoredSettleMs);
  recordEvent("restored_settle_complete", { audioOk: audioOk });
  await flushTelemetry("restored_end");
  if (workletNode) {
    try { workletNode.port.postMessage({ type: "flush" }); } catch (error) { recordError("worklet_flush_post_failed:" + safeError(error)); }
  }
  await wait(150);
  while (inFlight.length > 0) await Promise.all(inFlight.slice());
  var summary = buildSummary();
  try {
    await postJson("/api/probe/summary", summary);
  } catch (error) {
    recordError("summary_post_failed:" + safeError(error));
  }
  finished = true;
  if (audioContext) {
    try { await audioContext.close(); } catch (error) {}
  }
}
run().catch(function (error) {
  recordError("page_run_failed:" + safeError(error));
  if (!restoredResolved) {
    restoredResolved = true;
    resolveRestored({ ok: false });
  }
});
})();`;
}

export function buildWorkletSource() {
  return `class ProbeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blockQuantaTarget = ${WORKLET_BLOCK_QUANTA};
    this.seq = 0;
    this.phase = "visible";
    this.lastNow = null;
    this.totalQuanta = 0;
    this.clockSource = "uninitialized";
    this.resetBlock();
    this.port.postMessage({
      kind: "worklet_ready",
      hasPerformance: typeof performance !== "undefined" && typeof performance.now === "function",
      hasDate: typeof Date !== "undefined" && typeof Date.now === "function",
      hasCurrentTime: typeof currentTime === "number",
      hasSampleRate: typeof sampleRate === "number",
      hasCurrentFrame: typeof currentFrame === "number",
    });
    this.port.onmessage = (event) => {
      const data = event && event.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "phase" && typeof data.phase === "string") {
        this.phase = data.phase;
      } else if (data.type === "flush") {
        this.postBlock();
      }
    };
  }
  resetBlock() {
    this.blockQuanta = 0;
    this.blockStartMs = null;
    this.blockLastNow = null;
    this.blockFirstFrame = null;
    this.blockLastFrame = null;
    this.blockMaxGapMs = 0;
    this.blockMaxGapAtMs = null;
    this.blockSumGapMs = 0;
    this.blockGapCount = 0;
    this.blockGapsOver50Ms = 0;
  }
  postBlock() {
    if (this.blockQuanta === 0 || this.blockLastNow === null) return;
    this.port.postMessage({
      kind: "worklet_block",
      seq: this.seq++,
      phase: this.phase,
      startMs: this.blockStartMs,
      endMs: this.blockLastNow,
      firstFrame: this.blockFirstFrame,
      lastFrame: this.blockLastFrame,
      quanta: this.blockQuanta,
      maxGapMs: this.blockMaxGapMs,
      maxGapAtMs: this.blockMaxGapAtMs,
      sumGapMs: this.blockSumGapMs,
      gapCount: this.blockGapCount,
      gapsOver50Ms: this.blockGapsOver50Ms,
      sampleRate: typeof sampleRate === "number" ? sampleRate : 48000,
      clockSource: this.clockSource,
    });
    this.resetBlock();
  }
  wallNow() {
    try {
      if (typeof performance !== "undefined" && typeof performance.now === "function") {
        const value = performance.now();
        if (Number.isFinite(value)) { this.clockSource = "performance.now"; return value; }
      }
    } catch (error) {}
    try {
      if (typeof Date !== "undefined" && typeof Date.now === "function") {
        const value = Date.now();
        if (Number.isFinite(value)) { this.clockSource = "Date.now"; return value; }
      }
    } catch (error) {}
    this.clockSource = "currentTime";
    return currentTime * 1000;
  }
  process(inputs, outputs) {
    try {
      this.processQuantum(outputs);
    } catch (error) {
      if (!this.errorReported) {
        this.errorReported = true;
        this.port.postMessage({ kind: "worklet_error", message: String(error && error.message ? error.message : error).slice(0, 160) });
      }
    }
    return true;
  }
  processQuantum(outputs) {
    const now = this.wallNow();
    const frame = typeof currentFrame === "number" ? currentFrame : this.totalQuanta * 128;
    if (this.lastNow !== null) {
      const gap = now - this.lastNow;
      if (Number.isFinite(gap) && gap > 0) {
        this.blockSumGapMs += gap;
        this.blockGapCount += 1;
        if (gap > this.blockMaxGapMs) {
          this.blockMaxGapMs = gap;
          this.blockMaxGapAtMs = now;
        }
        if (gap > 50) this.blockGapsOver50Ms += 1;
      }
    }
    this.lastNow = now;
    if (this.blockQuanta === 0) {
      this.blockStartMs = now;
      this.blockFirstFrame = frame;
    }
    this.blockLastNow = now;
    this.blockLastFrame = frame;
    this.blockQuanta += 1;
    this.totalQuanta += 1;
    const output = outputs[0];
    if (output && output[0]) output[0].fill(0);
    if (this.blockQuanta >= this.blockQuantaTarget) this.postBlock();
  }
}
registerProcessor("probe-processor", ProbeProcessor);`;
}

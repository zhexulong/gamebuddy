#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  PROBE_CSP,
  WORKLET_BLOCK_QUANTA,
  VISIBLE_BASELINE_MS,
  HIDDEN_DURATION_MS,
  RESTORED_SETTLE_MS,
  buildProbePageHtml,
  buildProbePageScript,
  buildWorkletSource,
} from "./run-webview2-audio-probe-page.mjs";
import {
  execFileAsync,
  buildTaskkillArgs,
  buildWindowProbeScript,
  parseWindowProbeOutput,
  createWindowController,
} from "./run-webview2-audio-probe-win.mjs";
import {
  SILERO_VAD_BUDGET_SPEC,
  computeRingBufferBudget,
  summarizeWasmCandidateEntries,
  auditLocalSileroVadFootprint,
} from "./run-webview2-audio-probe-audit.mjs";
import { runWebview2AudioProbeCheck as runWebview2AudioProbeChecks } from "./run-webview2-audio-probe-checks.mjs";

export {
  PROBE_CSP,
  WORKLET_BLOCK_QUANTA,
  VISIBLE_BASELINE_MS,
  HIDDEN_DURATION_MS,
  RESTORED_SETTLE_MS,
  buildProbePageHtml,
  buildProbePageScript,
  buildWorkletSource,
  SILERO_VAD_BUDGET_SPEC,
  computeRingBufferBudget,
  summarizeWasmCandidateEntries,
  auditLocalSileroVadFootprint,
  execFileAsync,
  buildTaskkillArgs,
  buildWindowProbeScript,
  parseWindowProbeOutput,
  createWindowController,
};

export const REPORT_SCHEMA = "gamebuddy-voice-v1-webview2-audio-probe/v1";
export const MODE_CHECK = "check";
export const MODE_PROBE = "probe";
export const STATUS_PASSED = "passed";
export const STATUS_FAILED = "failed";
export const STATUS_NOT_MEASURED = "not_measured";
export const EXIT_PASSED = 0;
export const EXIT_FAILED = 1;
export const EXIT_NOT_MEASURED = 2;
export const CHECK_EVIDENCE_LEVEL = "L1_deterministic_contract";
export const PROBE_EVIDENCE_LEVEL = "L4_real_environment_webview2";
export const PROBE_PROFILE = "probe";
export const PROBE_BOOTSTRAP_PATH = "/api/composed-reference-game/v1/bootstrap";
export const SESSION_COOKIE_NAME = "gb_composed_reference_game_session";
export const PROBE_OVERALL_TIMEOUT_MS = 45_000;
export const RENDER_QUANTUM_FRAMES = 128;
export const BINARY_ENV = "GAMEBUDDY_TAURI_PROBE_EXE";
export const PROBE_PHASES = Object.freeze(["visible", "hidden", "restored"]);
export const V2_BASELINE = Object.freeze({
  visibleMaxRenderGapMsCeiling: 250,
  hiddenMaxRenderGapMsCeiling: 250,
  minHiddenQuantumRateRatio: 0.9,
  minAudioClockProgressRatio: 0.85,
  minHiddenPhaseDurationMs: 4_000,
  hiddenTimerThrottleCoverageCeiling: 0.5,
});

export const CHECK_IDS = Object.freeze([
  "cli_and_binary_resolution_contract",
  "launch_url_and_bootstrap_contract",
  "probe_server_phase_contract",
  "worklet_aggregation_and_verdict_contract",
  "timer_drift_aggregation_contract",
  "window_controller_contract",
  "silero_vad_budget_contract",
  "capabilities_zero_ipc_contract",
]);

export const USAGE = [
  "usage: node tools/live-run/voice/run-webview2-audio-probe.mjs --mode check|probe [--json] [--out <path>] [--binary <path>]",
  "  --mode check   deterministic contract self-checks without spawning WebView2",
  "  --mode probe   real isolated loopback probe against desktop-tauri --launch-url",
  "  --json         emit only the JSON report",
  "  --out <path>   write the JSON report to <path>",
  "  --binary <p>   override desktop-tauri executable (env GAMEBUDDY_TAURI_PROBE_EXE)",
  "exit codes: 0 passed, 1 failed, 2 not_measured or usage error",
].join("\n");

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value, digits = 3) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function safeErrorName(error) {
  const text = error instanceof Error ? `${error.name}:${error.message}` : String(error);
  return text.replace(/[^A-Za-z0-9_.: -]/gu, "?").slice(0, 160);
}

export function randomToken(bytes = 24) {
  return randomBytes(bytes).toString("hex");
}

export function isSafeProfile(value) {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,64}$/u.test(value);
}

export function isBootstrapToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{22,128}$/u.test(value);
}

export function buildProbeLaunchUrl(port, token, profile = PROBE_PROFILE) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || port === 80) {
    throw new RangeError("invalid_probe_port");
  }
  if (!isSafeProfile(profile)) throw new RangeError("invalid_probe_profile");
  if (!isBootstrapToken(token)) throw new RangeError("invalid_bootstrap_token");
  return `http://127.0.0.1:${port}/#profile=${profile}&boot=${token}`;
}

export function redactLaunchUrl(url) {
  return String(url).replace(/boot=[^&]*/u, "boot=<redacted>");
}

export function validateLaunchUrlShape(input) {
  if (typeof input !== "string" || input.length === 0 || input.length > 2048)
    return { ok: false, code: "malformed_length" };
  if (/[\u0000-\u0020\u007f]/u.test(input)) return { ok: false, code: "malformed_control" };
  const baseAndFragment = input.split("#");
  if (baseAndFragment.length !== 2 || baseAndFragment[1].includes("#"))
    return { ok: false, code: "malformed_fragment" };
  const [base, fragment] = baseAndFragment;
  if (base.includes("?")) return { ok: false, code: "query_not_allowed" };
  if (base.includes("@")) return { ok: false, code: "userinfo_not_allowed" };
  if (!base.startsWith("http://")) return { ok: false, code: "scheme_not_http" };
  const rest = base.slice("http://".length);
  const slash = rest.indexOf("/");
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? "/" : rest.slice(slash);
  if (path !== "/") return { ok: false, code: "path_not_allowed" };
  const colon = authority.indexOf(":");
  if (colon === -1) return { ok: false, code: "invalid_port" };
  const host = authority.slice(0, colon);
  const portText = authority.slice(colon + 1);
  if (host !== "127.0.0.1") return { ok: false, code: "non_loopback_host" };
  if (!/^[0-9]+$/u.test(portText)) return { ok: false, code: "invalid_port" };
  const port = Number.parseInt(portText, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return { ok: false, code: "invalid_port" };
  if (port === 80) return { ok: false, code: "default_port_not_allowed" };
  const parts = fragment.split("&");
  if (parts.length !== 2) return { ok: false, code: "malformed_fragment" };
  if (!parts[0].startsWith("profile=")) return { ok: false, code: "malformed_fragment" };
  const profile = parts[0].slice("profile=".length);
  if (!isSafeProfile(profile)) return { ok: false, code: "invalid_profile" };
  if (!parts[1].startsWith("boot=")) return { ok: false, code: "malformed_fragment" };
  const token = parts[1].slice("boot=".length);
  if (!isBootstrapToken(token)) return { ok: false, code: "invalid_bot_token" };
  return {
    ok: true,
    port,
    profile,
    tokenLength: token.length,
    cleanUrl: `http://127.0.0.1:${port}/#profile=${profile}`,
  };
}

export function parseStrictSessionCookie(header) {
  if (typeof header !== "string" || header.length === 0 || header.length > 4096)
    return { ok: false, code: "invalid_length" };
  if (/[\u0000-\u001f\u007f]/u.test(header)) return { ok: false, code: "control_character" };
  const segments = header.split(";");
  const pair = segments[0].trim();
  const equals = pair.indexOf("=");
  if (equals === -1) return { ok: false, code: "no_separator" };
  const name = pair.slice(0, equals);
  const value = pair.slice(equals + 1);
  if (!/^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/u.test(name)) return { ok: false, code: "invalid_name" };
  if (name !== SESSION_COOKIE_NAME) return { ok: false, code: "wrong_name" };
  if (value.length === 0 || /[\u0000-\u0020\u007f;,]/.test(value)) return { ok: false, code: "invalid_value" };
  let httpOnly = false;
  let sameSiteStrict = false;
  let pathRoot = false;
  let secure = false;
  for (const raw of segments.slice(1)) {
    const attribute = raw.trim();
    if (attribute.length === 0) continue;
    const attrEquals = attribute.indexOf("=");
    const attrName = (attrEquals === -1 ? attribute : attribute.slice(0, attrEquals)).trim().toLowerCase();
    const attrValue = attrEquals === -1 ? null : attribute.slice(attrEquals + 1).trim();
    if (attrName === "httponly" && attrValue === null) {
      if (httpOnly) return { ok: false, code: "duplicate_httponly" };
      httpOnly = true;
    } else if (attrName === "samesite") {
      if (sameSiteStrict || attrValue === null || attrValue.toLowerCase() !== "strict")
        return { ok: false, code: "invalid_samesite" };
      sameSiteStrict = true;
    } else if (attrName === "path") {
      if (pathRoot || attrValue !== "/") return { ok: false, code: "invalid_path" };
      pathRoot = true;
    } else if (attrName === "secure" && attrValue === null) {
      if (secure) return { ok: false, code: "duplicate_secure" };
      secure = true;
    } else {
      return { ok: false, code: "attribute_not_allowed" };
    }
  }
  if (!httpOnly) return { ok: false, code: "missing_httponly" };
  if (!sameSiteStrict) return { ok: false, code: "missing_samesite" };
  if (!pathRoot) return { ok: false, code: "missing_path" };
  return { ok: true, name, valueLength: value.length, secure };
}

export function parseCliArgs(argv) {
  let mode = null;
  let json = false;
  let outPath = null;
  let binaryPath = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--mode" || arg.startsWith("--mode=")) {
      const value = arg === "--mode" ? argv[(index += 1)] : arg.slice("--mode=".length);
      if (value === undefined) return { error: "missing_mode" };
      mode = value;
      continue;
    }
    if (arg === "--out" || arg.startsWith("--out=")) {
      const value = arg === "--out" ? argv[(index += 1)] : arg.slice("--out=".length);
      if (value === undefined || value.length === 0) return { error: "missing_out_path" };
      outPath = value;
      continue;
    }
    if (arg === "--binary" || arg.startsWith("--binary=")) {
      const value = arg === "--binary" ? argv[(index += 1)] : arg.slice("--binary=".length);
      if (value === undefined || value.length === 0) return { error: "missing_binary_path" };
      binaryPath = value;
      continue;
    }
    return { error: "unknown_argument" };
  }
  if (mode !== MODE_CHECK && mode !== MODE_PROBE) return { error: "invalid_mode" };
  return { mode, json, outPath, binaryPath };
}

export function resolveProbeBinary({ repoRoot = REPO_ROOT, configuredPath = null, exists = existsSync } = {}) {
  const candidates = [];
  if (typeof configuredPath === "string" && configuredPath.length > 0) {
    candidates.push({ source: "configured", path: resolve(configuredPath) });
  }
  candidates.push({
    source: "release",
    path: join(repoRoot, "desktop-tauri", "target", "release", "gamebuddy-tauri-spike.exe"),
  });
  candidates.push({
    source: "debug",
    path: join(repoRoot, "desktop-tauri", "target", "debug", "gamebuddy-tauri-spike.exe"),
  });
  for (const candidate of candidates) {
    if (exists(candidate.path)) {
      return {
        available: true,
        source: candidate.source,
        path: candidate.path,
        relativePath: candidate.path.startsWith(repoRoot)
          ? candidate.path.slice(repoRoot.length + 1).replace(/\\/gu, "/")
          : basename(candidate.path),
        candidates: candidates.map((entry) => ({
          source: entry.source,
          path: entry.path,
          present: exists(entry.path),
        })),
      };
    }
  }
  return {
    available: false,
    reasonCode: "webview2_probe_binary_unavailable",
    candidates: candidates.map((entry) => ({ source: entry.source, path: entry.path, present: false })),
  };
}

export function readCapabilitiesAudit(repoRoot = REPO_ROOT) {
  const path = join(repoRoot, "desktop-tauri", "capabilities", "default.json");
  try {
    const document = JSON.parse(readFileSync(path, "utf8"));
    const permissions = Array.isArray(document.permissions) ? document.permissions : null;
    const windows = Array.isArray(document.windows) ? document.windows : null;
    const remote = Object.hasOwn(document, "remote") ? document.remote : null;
    return {
      readable: true,
      path: "desktop-tauri/capabilities/default.json",
      identifier: typeof document.identifier === "string" ? document.identifier : null,
      permissions,
      windows,
      remoteUrlsDeclared: remote !== null && remote !== undefined,
      permissionsEmpty: Array.isArray(permissions) && permissions.length === 0,
    };
  } catch (error) {
    return {
      readable: false,
      path: "desktop-tauri/capabilities/default.json",
      error: safeErrorName(error),
      permissionsEmpty: false,
    };
  }
}

function readRequestBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        rejectBody(new Error("request_body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rejectBody);
  });
}

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

function sendText(res, status, text, contentType, headers = {}) {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

export function sanitizeWorkletBlock(raw) {
  if (!isRecord(raw) || raw.kind !== "worklet_block") return null;
  if (!PROBE_PHASES.includes(raw.phase)) return null;
  const seq = finiteOrNull(raw.seq);
  const startMs = finiteOrNull(raw.startMs);
  const endMs = finiteOrNull(raw.endMs);
  const firstFrame = finiteOrNull(raw.firstFrame);
  const lastFrame = finiteOrNull(raw.lastFrame);
  const quanta = finiteOrNull(raw.quanta);
  const maxGapMs = finiteOrNull(raw.maxGapMs);
  if (
    seq === null ||
    startMs === null ||
    endMs === null ||
    firstFrame === null ||
    lastFrame === null ||
    quanta === null ||
    maxGapMs === null
  )
    return null;
  if (quanta < 1 || quanta > 1024 || maxGapMs < 0 || endMs < startMs - 5) return null;
  const sampleRate = finiteOrNull(raw.sampleRate);
  return {
    kind: "worklet_block",
    seq,
    phase: raw.phase,
    startMs,
    endMs,
    firstFrame,
    lastFrame,
    quanta,
    maxGapMs,
    maxGapAtMs: finiteOrNull(raw.maxGapAtMs),
    sumGapMs: finiteOrNull(raw.sumGapMs) ?? 0,
    gapCount: finiteOrNull(raw.gapCount) ?? 0,
    gapsOver50Ms: finiteOrNull(raw.gapsOver50Ms) ?? 0,
    sampleRate: sampleRate !== null && sampleRate > 0 && sampleRate <= 192_000 ? sampleRate : 48_000,
    clockSource: typeof raw.clockSource === "string" ? raw.clockSource.slice(0, 24) : null,
  };
}

export function sanitizeContextSample(raw, fallbackPhase) {
  if (!isRecord(raw)) return null;
  const phase = PROBE_PHASES.includes(raw.phase)
    ? raw.phase
    : PROBE_PHASES.includes(fallbackPhase)
      ? fallbackPhase
      : null;
  if (phase === null) return null;
  const perfNowMs = finiteOrNull(raw.perfNowMs);
  if (perfNowMs === null) return null;
  const state = typeof raw.state === "string" ? raw.state.slice(0, 32) : "unknown";
  return {
    phase,
    perfNowMs,
    state,
    currentTime: finiteOrNull(raw.currentTime),
    baseLatency: finiteOrNull(raw.baseLatency),
    outputLatency: finiteOrNull(raw.outputLatency),
  };
}

const PROBE_EVENT_SCALAR_KEYS = [
  "type",
  "phase",
  "perfNowMs",
  "visibilityState",
  "documentHidden",
  "state",
  "label",
  "outcome",
  "errorName",
  "errorMessage",
  "elapsedMs",
  "from",
  "to",
  "reason",
  "source",
  "hwnd",
  "visibleBefore",
  "visibleAfter",
  "hiddenAtNodeMs",
  "restoredAtNodeMs",
  "scheduledDelayMs",
  "actualDelayMs",
  "detectionLatencyMs",
  "streamTrackCount",
  "hasAudioTrack",
];

export function sanitizeProbeEvent(raw, nodeAtMs = Date.now()) {
  if (!isRecord(raw) || typeof raw.type !== "string" || raw.type.length === 0 || raw.type.length > 64) return null;
  const event = { type: raw.type, nodeAtMs };
  for (const key of PROBE_EVENT_SCALAR_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (typeof value === "string") event[key] = value.slice(0, 200);
    else if (typeof value === "number" && Number.isFinite(value)) event[key] = value;
    else if (typeof value === "boolean" || value === null) event[key] = value;
  }
  return event;
}

export async function startProbeServer({
  windowController = null,
  hiddenDurationMs = HIDDEN_DURATION_MS,
  profile = PROBE_PROFILE,
  bootstrapToken = randomToken(),
  sessionValue = randomToken(),
  now = () => Date.now(),
  pageScript = buildProbePageScript({ hiddenDurationMs }),
  pageHtml = buildProbePageHtml(),
  workletSource = buildWorkletSource(),
} = {}) {
  const state = {
    phase: "visible",
    profile,
    hiddenDurationMs,
    hideCount: 0,
    showCount: 0,
    bootstrapRequests: 0,
    bootstrapAccepted: 0,
    bootstrapRejected: 0,
    telemetryPosts: 0,
    eventPosts: 0,
    statusRequests: 0,
    requestCounts: {},
    blocks: [],
    contextSamples: [],
    events: [],
    summary: null,
    hiddenAtNodeMs: null,
    restoredAtNodeMs: null,
    hwnd: null,
    visibleBefore: null,
    visibleAfterHide: null,
    hideResult: null,
    hideError: null,
    restoreResult: null,
    restoreError: null,
    restoreOk: null,
    restoreTimer: null,
    firstRestoredObservedAtNodeMs: null,
    closed: false,
  };
  let summaryResolver = null;
  const summaryPromise = new Promise((resolveSummary) => {
    summaryResolver = resolveSummary;
  });
  const sockets = new Set();
  let origin = "";

  async function restoreWindow() {
    if (state.restoreTimer !== null) {
      clearTimeout(state.restoreTimer);
      state.restoreTimer = null;
    }
    if (state.phase !== "hidden") return;
    let result = null;
    try {
      result = await windowController.show(state.hwnd);
    } catch (error) {
      result = { ok: false, reason: "window_show_exception", detail: safeErrorName(error) };
    }
    state.showCount += 1;
    state.restoreResult = isRecord(result) ? result : null;
    state.restoreOk = isRecord(result) && result.ok === true;
    if (!state.restoreOk)
      state.restoreError = isRecord(result) && typeof result.reason === "string" ? result.reason : "window_show_failed";
    state.restoredAtNodeMs = now();
    state.phase = "restored";
  }

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = url.pathname;
      state.requestCounts[path] = (state.requestCounts[path] ?? 0) + 1;
      if (req.method === "POST" && path === PROBE_BOOTSTRAP_PATH) {
        state.bootstrapRequests += 1;
        let parsed = null;
        try {
          parsed = JSON.parse((await readRequestBody(req)) || "{}");
        } catch {
          parsed = null;
        }
        const originOk = String(req.headers.origin ?? "") === origin;
        const tokenOk = isRecord(parsed) && parsed.apiVersion === 1 && parsed.bootstrapToken === bootstrapToken;
        if (!originOk || !tokenOk) {
          state.bootstrapRejected += 1;
          sendJson(res, 403, {
            code: "bootstrap_rejected",
            cause: originOk ? "bootstrap_token_mismatch" : "origin_mismatch",
          });
          return;
        }
        state.bootstrapAccepted += 1;
        const cookieHeader = `${SESSION_COOKIE_NAME}=${sessionValue}; HttpOnly; SameSite=Strict; Path=/`;
        sendJson(res, 200, { apiVersion: 1, status: "ok" }, { "Set-Cookie": cookieHeader });
        return;
      }
      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        sendText(res, 200, pageHtml, "text/html; charset=utf-8", {
          "Content-Security-Policy": PROBE_CSP,
          "Cache-Control": "no-store",
        });
        return;
      }
      if (req.method === "GET" && path === "/probe-page.js") {
        sendText(res, 200, pageScript, "text/javascript; charset=utf-8", { "Cache-Control": "no-store" });
        return;
      }
      if (req.method === "GET" && path === "/probe-worklet.js") {
        sendText(res, 200, workletSource, "text/javascript; charset=utf-8", { "Cache-Control": "no-store" });
        return;
      }
      if (req.method === "POST" && path === "/api/probe/hide") {
        await readRequestBody(req).catch(() => "");
        state.hideCount += 1;
        if (!windowController || typeof windowController.hide !== "function") {
          state.hideError = "window_controller_unavailable";
          sendJson(res, 503, { ok: false, reason: state.hideError, serverPhase: state.phase });
          return;
        }
        if (state.phase !== "visible") {
          sendJson(res, 409, { ok: false, reason: "probe_phase_conflict", serverPhase: state.phase });
          return;
        }
        let result;
        try {
          result = await windowController.hide();
        } catch (error) {
          result = { ok: false, reason: "window_hide_exception", detail: safeErrorName(error) };
        }
        state.hideResult = isRecord(result) ? result : null;
        if (!isRecord(result) || result.ok !== true || !Number.isFinite(result.hwnd) || result.hwnd <= 0) {
          state.hideError =
            isRecord(result) && typeof result.reason === "string" ? result.reason : "window_hide_failed";
          sendJson(res, 500, {
            ok: false,
            reason: state.hideError,
            serverPhase: state.phase,
            visibleBefore: isRecord(result) ? result.visibleBefore === true : null,
            visibleAfter: isRecord(result) ? result.visibleAfter === true : null,
          });
          return;
        }
        state.hwnd = result.hwnd;
        state.visibleBefore = result.visibleBefore === true;
        state.visibleAfterHide = result.visibleAfter === true;
        state.hiddenAtNodeMs = now();
        state.phase = "hidden";
        state.restoreTimer = setTimeout(() => {
          void restoreWindow();
        }, hiddenDurationMs);
        if (typeof state.restoreTimer.unref === "function") state.restoreTimer.unref();
        sendJson(res, 200, {
          ok: true,
          hwnd: state.hwnd,
          visibleBefore: state.visibleBefore,
          visibleAfter: state.visibleAfterHide,
          hiddenAtNodeMs: state.hiddenAtNodeMs,
          hiddenDurationMs,
          serverPhase: "hidden",
        });
        return;
      }
      if (req.method === "POST" && path === "/api/probe/telemetry") {
        let body = null;
        try {
          body = JSON.parse((await readRequestBody(req)) || "{}");
        } catch {
          body = null;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { ok: false, reason: "invalid_telemetry_body" });
          return;
        }
        state.telemetryPosts += 1;
        const batches = Array.isArray(body.blocks) ? body.blocks : [];
        for (const raw of batches) {
          if (state.blocks.length >= 20_000) break;
          const normalized = sanitizeWorkletBlock(raw);
          if (normalized !== null) state.blocks.push(normalized);
        }
        const context = sanitizeContextSample(body.context, body.phase);
        if (context !== null) {
          state.contextSamples.push(context);
          if (state.contextSamples.length > 5_000) state.contextSamples.splice(0, state.contextSamples.length - 5_000);
        }
        if (state.phase === "restored" && state.firstRestoredObservedAtNodeMs === null)
          state.firstRestoredObservedAtNodeMs = now();
        sendJson(res, 200, {
          ok: true,
          serverPhase: state.phase,
          hiddenAtNodeMs: state.hiddenAtNodeMs,
          restoredAtNodeMs: state.restoredAtNodeMs,
          blocksStored: state.blocks.length,
        });
        return;
      }
      if (req.method === "POST" && path === "/api/probe/event") {
        let body = null;
        try {
          body = JSON.parse((await readRequestBody(req, 16 * 1024)) || "{}");
        } catch {
          body = null;
        }
        const event = sanitizeProbeEvent(body, now());
        if (event === null) {
          sendJson(res, 400, { ok: false, reason: "invalid_probe_event" });
          return;
        }
        state.eventPosts += 1;
        state.events.push(event);
        if (state.events.length > 1_000) state.events.splice(0, state.events.length - 1_000);
        sendJson(res, 200, {
          ok: true,
          serverPhase: state.phase,
          hiddenAtNodeMs: state.hiddenAtNodeMs,
          restoredAtNodeMs: state.restoredAtNodeMs,
        });
        return;
      }
      if (req.method === "GET" && path === "/api/probe/status") {
        state.statusRequests += 1;
        if (state.phase === "restored" && state.firstRestoredObservedAtNodeMs === null)
          state.firstRestoredObservedAtNodeMs = now();
        sendJson(res, 200, {
          ok: true,
          serverPhase: state.phase,
          hiddenAtNodeMs: state.hiddenAtNodeMs,
          restoredAtNodeMs: state.restoredAtNodeMs,
          hideCount: state.hideCount,
          showCount: state.showCount,
          telemetryPosts: state.telemetryPosts,
          blocksStored: state.blocks.length,
          summaryReceived: state.summary !== null,
        });
        return;
      }
      if (req.method === "POST" && path === "/api/probe/summary") {
        let body = null;
        try {
          const raw = await readRequestBody(req, 512 * 1024);
          body = JSON.parse(raw || "{}");
        } catch {
          body = null;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { ok: false, reason: "invalid_summary_body" });
          return;
        }
        if (state.summary === null) {
          state.summary = body;
          if (typeof summaryResolver === "function") summaryResolver(body);
        }
        sendJson(res, 200, { ok: true, serverPhase: state.phase });
        return;
      }
      sendJson(res, 404, { ok: false, reason: "not_found", path });
    } catch (error) {
      try {
        sendJson(res, 500, { ok: false, reason: "probe_server_error", detail: safeErrorName(error) });
      } catch {}
    }
  };

  const server = createServer((req, res) => {
    void handler(req, res);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const port = server.address().port;
  origin = `http://127.0.0.1:${port}`;
  const launchUrl = buildProbeLaunchUrl(port, bootstrapToken, profile);

  return {
    port,
    origin,
    launchUrl,
    state,
    summaryPromise,
    async close() {
      state.closed = true;
      if (state.restoreTimer !== null) {
        clearTimeout(state.restoreTimer);
        state.restoreTimer = null;
      }
      for (const socket of sockets) {
        try {
          socket.destroy();
        } catch {}
      }
      await new Promise((resolveClose) => {
        server.close(() => resolveClose());
      });
    },
  };
}

export function aggregateWorkletBlocks(blocks, { sampleRate = null } = {}) {
  const clean = (Array.isArray(blocks) ? blocks : [])
    .filter((block) => {
      if (!isRecord(block)) return false;
      if (!PROBE_PHASES.includes(block.phase)) return false;
      return ["seq", "startMs", "endMs", "firstFrame", "lastFrame", "quanta", "maxGapMs"].every(
        (key) => finiteOrNull(block[key]) !== null,
      );
    })
    .slice()
    .sort((left, right) => left.seq - right.seq || left.startMs - right.startMs);
  const detectedRate =
    finiteOrNull(sampleRate) ??
    (clean.length > 0 && finiteOrNull(clean[0].sampleRate) !== null ? clean[0].sampleRate : 48_000);
  const effectiveRate = detectedRate > 0 && detectedRate <= 192_000 ? detectedRate : 48_000;
  const quantumMs = (RENDER_QUANTUM_FRAMES / effectiveRate) * 1000;
  const phases = {};
  for (const phase of PROBE_PHASES) {
    const group = clean.filter((block) => block.phase === phase);
    if (group.length === 0) {
      phases[phase] = {
        blockCount: 0,
        totalQuanta: 0,
        spanMs: null,
        expectedQuanta: null,
        quantumRateRatio: null,
        meanIntervalMs: null,
        maxRenderGapMs: null,
        maxInternallyReportedGapMs: null,
        maxCrossBlockGapMs: null,
        gapsOver50MsCount: 0,
        firstFrame: null,
        lastFrame: null,
        frameAdvance: null,
        firstMs: null,
        lastMs: null,
        topGaps: [],
      };
      continue;
    }
    let totalQuanta = 0;
    let internalMax = 0;
    let gapsOver50 = 0;
    let firstMs = Infinity;
    let lastMs = -Infinity;
    let firstFrame = Infinity;
    let lastFrame = -Infinity;
    const topGaps = [];
    for (const block of group) {
      totalQuanta += block.quanta;
      if (block.startMs < firstMs) firstMs = block.startMs;
      if (block.endMs > lastMs) lastMs = block.endMs;
      if (block.firstFrame < firstFrame) firstFrame = block.firstFrame;
      if (block.lastFrame > lastFrame) lastFrame = block.lastFrame;
      gapsOver50 += finiteOrNull(block.gapsOver50Ms) ?? 0;
      if (block.maxGapMs > internalMax) internalMax = block.maxGapMs;
      if (block.maxGapMs > 50) {
        topGaps.push({
          phase: block.phase,
          atMs: finiteOrNull(block.maxGapAtMs) ?? block.startMs,
          gapMs: block.maxGapMs,
          source: "worklet_process_interval",
        });
      }
    }
    let crossMax = 0;
    for (let index = 1; index < group.length; index += 1) {
      const gap = group[index].startMs - group[index - 1].endMs;
      if (Number.isFinite(gap) && gap > crossMax) crossMax = gap;
      if (Number.isFinite(gap) && gap > 50) {
        topGaps.push({
          phase: group[index].phase,
          atMs: group[index].startMs,
          gapMs: gap,
          source: "cross_block_start_gap",
        });
      }
    }
    const spanMs = lastMs - firstMs + quantumMs;
    const expectedQuanta = spanMs / quantumMs;
    const quantumRateRatio = expectedQuanta > 0 ? totalQuanta / expectedQuanta : null;
    const meanIntervalMs = totalQuanta > 1 ? (lastMs - firstMs) / (totalQuanta - 1) : null;
    const maxRenderGapMs = Math.max(internalMax, crossMax);
    topGaps.sort((left, right) => right.gapMs - left.gapMs);
    phases[phase] = {
      blockCount: group.length,
      totalQuanta,
      spanMs: round(spanMs),
      expectedQuanta: round(expectedQuanta),
      quantumRateRatio: round(quantumRateRatio, 4),
      meanIntervalMs: round(meanIntervalMs),
      maxRenderGapMs: round(maxRenderGapMs),
      maxInternallyReportedGapMs: round(internalMax),
      maxCrossBlockGapMs: round(crossMax),
      gapsOver50MsCount: gapsOver50,
      firstFrame,
      lastFrame,
      frameAdvance: lastFrame - firstFrame,
      firstMs: round(firstMs),
      lastMs: round(lastMs),
      topGaps: topGaps.slice(0, 5).map((entry) => ({ ...entry, atMs: round(entry.atMs), gapMs: round(entry.gapMs) })),
    };
  }
  let missingSeqCount = 0;
  if (clean.length > 0 && clean.every((block) => Number.isInteger(block.seq))) {
    const unique = new Set(clean.map((block) => block.seq));
    const minSeq = Math.min(...unique);
    const maxSeq = Math.max(...unique);
    missingSeqCount = Math.max(0, maxSeq - minSeq + 1 - unique.size);
  }
  let maxInterPhaseGapMs = null;
  let maxInterPhaseGapAt = null;
  let previous = null;
  for (const block of clean) {
    if (previous !== null) {
      const gap = block.startMs - previous.endMs;
      if (Number.isFinite(gap) && (maxInterPhaseGapMs === null || gap > maxInterPhaseGapMs)) {
        maxInterPhaseGapMs = gap;
        maxInterPhaseGapAt = {
          fromPhase: previous.phase,
          toPhase: block.phase,
          fromSeq: previous.seq,
          toSeq: block.seq,
          atMs: block.startMs,
        };
      }
    }
    previous = block;
  }
  return {
    sampleRate: effectiveRate,
    clockSource:
      clean.find((block) => typeof block.clockSource === "string" && block.clockSource.length > 0)?.clockSource ?? null,
    quantumMs: round(quantumMs, 4),
    blockCount: clean.length,
    missingSeqCount,
    phases,
    maxInterPhaseGapMs: round(maxInterPhaseGapMs),
    maxInterPhaseGapAt:
      maxInterPhaseGapAt === null ? null : { ...maxInterPhaseGapAt, atMs: round(maxInterPhaseGapAt.atMs) },
  };
}

export function summarizeContextSamples(samples) {
  const clean = (Array.isArray(samples) ? samples : []).filter(
    (sample) => isRecord(sample) && PROBE_PHASES.includes(sample.phase) && finiteOrNull(sample.perfNowMs) !== null,
  );
  const phases = {};
  for (const phase of PROBE_PHASES) {
    const group = clean
      .filter((sample) => sample.phase === phase)
      .slice()
      .sort((left, right) => left.perfNowMs - right.perfNowMs);
    if (group.length === 0) {
      phases[phase] = {
        sampleCount: 0,
        statesSeen: [],
        stateAtStart: null,
        stateAtEnd: null,
        progressRatio: null,
        currentTimeAdvanceMs: null,
        wallMs: null,
      };
      continue;
    }
    const first = group[0];
    const last = group[group.length - 1];
    const wallMs = last.perfNowMs - first.perfNowMs;
    let progressRatio = null;
    let currentTimeAdvanceMs = null;
    if (wallMs > 0 && finiteOrNull(first.currentTime) !== null && finiteOrNull(last.currentTime) !== null) {
      const advanceSeconds = last.currentTime - first.currentTime;
      currentTimeAdvanceMs = advanceSeconds * 1000;
      progressRatio = advanceSeconds / (wallMs / 1000);
    }
    const statesSeen = [];
    for (const sample of group) {
      const value = typeof sample.state === "string" ? sample.state : "unknown";
      if (!statesSeen.includes(value)) statesSeen.push(value);
    }
    phases[phase] = {
      sampleCount: group.length,
      statesSeen,
      stateAtStart: typeof first.state === "string" ? first.state : null,
      stateAtEnd: typeof last.state === "string" ? last.state : null,
      progressRatio: round(progressRatio, 4),
      currentTimeAdvanceMs: round(currentTimeAdvanceMs),
      wallMs: round(wallMs),
      firstPerfNowMs: round(first.perfNowMs),
      lastPerfNowMs: round(last.perfNowMs),
    };
  }
  return { sampleCount: clean.length, phases };
}

export function summarizeTimers(timers, phaseDurations, thresholds = V2_BASELINE) {
  const expectedMs = finiteOrNull(timers?.expectedMs) ?? 20;
  const perPhase = {};
  for (const phase of PROBE_PHASES) {
    const raw = isRecord(timers?.perPhase?.[phase]) ? timers.perPhase[phase] : {};
    const ticks = finiteOrNull(raw.ticks) !== null && raw.ticks >= 0 ? raw.ticks : 0;
    const durationMs = finiteOrNull(phaseDurations?.[`${phase}Ms`]);
    const coverageRatio = durationMs !== null && durationMs > 0 ? (ticks * expectedMs) / durationMs : null;
    const maxGapMs = finiteOrNull(raw.maxGapMs);
    const maxDriftMs = finiteOrNull(raw.maxDriftMs);
    const minDriftMs = finiteOrNull(raw.minDriftMs);
    const sumAbs = finiteOrNull(raw.sumAbsDriftMs);
    const meanAbsDriftMs = ticks > 0 && sumAbs !== null ? sumAbs / ticks : null;
    const throttled =
      coverageRatio !== null
        ? coverageRatio < thresholds.hiddenTimerThrottleCoverageCeiling
        : maxGapMs !== null && maxGapMs > expectedMs * 5;
    perPhase[phase] = {
      ticks,
      expectedMs,
      durationMs: round(durationMs),
      coverageRatio: round(coverageRatio, 4),
      maxGapMs: round(maxGapMs),
      maxDriftMs: round(maxDriftMs),
      minDriftMs: round(minDriftMs),
      meanAbsDriftMs: round(meanAbsDriftMs),
      throttled,
    };
  }
  return { expectedMs, perPhase, hiddenTimerThrottled: perPhase.hidden.throttled === true };
}

export function classifyWebview2Probe({
  blockAggregate = null,
  contextSummary = null,
  summary = null,
  thresholds = V2_BASELINE,
} = {}) {
  const fatal = [];
  const reasons = [];
  const fatalSet = new Set();
  const reasonSet = new Set();
  const addFatal = (code) => {
    if (!fatalSet.has(code)) {
      fatalSet.add(code);
      fatal.push(code);
    }
  };
  const addReason = (code, detail = {}) => {
    if (!reasonSet.has(code)) {
      reasonSet.add(code);
      reasons.push({ code, ...detail });
    }
  };
  const visible = blockAggregate?.phases?.visible ?? null;
  const hidden = blockAggregate?.phases?.hidden ?? null;
  const restored = blockAggregate?.phases?.restored ?? null;
  const hiddenClock = contextSummary?.phases?.hidden ?? null;
  const errors = Array.isArray(summary?.errors) ? summary.errors.map((value) => String(value)) : [];
  if (!isRecord(summary) || summary.audioOk !== true) addFatal("audio_setup_failed");
  if (visible === null || visible.blockCount === 0) addFatal("insufficient_visible_telemetry");
  else if (visible.maxRenderGapMs !== null && visible.maxRenderGapMs > thresholds.visibleMaxRenderGapMsCeiling)
    addFatal("visible_baseline_render_gap_unstable");
  if (restored === null || restored.blockCount === 0) addFatal("insufficient_restored_telemetry");
  else if (restored.maxRenderGapMs !== null && restored.maxRenderGapMs > thresholds.visibleMaxRenderGapMsCeiling)
    addFatal("restored_phase_render_gap_unstable");
  const hiddenPhaseMs = finiteOrNull(summary?.phases?.hiddenMs);
  const hiddenObserved =
    summary?.phase === "restored" && hiddenPhaseMs !== null && hiddenPhaseMs >= thresholds.minHiddenPhaseDurationMs;
  if (!hiddenObserved) addFatal("hidden_phase_not_observed");
  const hiddenHasBlocks = hidden !== null && hidden.blockCount > 0;
  if (hiddenObserved && !hiddenHasBlocks) {
    const interPhaseGap = blockAggregate?.maxInterPhaseGapMs;
    if (
      visible !== null &&
      visible.blockCount > 0 &&
      restored !== null &&
      restored.blockCount > 0 &&
      typeof interPhaseGap === "number" &&
      interPhaseGap >= thresholds.hiddenMaxRenderGapMsCeiling
    ) {
      addReason("hidden_audio_suspended_no_hidden_quanta", { measuredMaxInterPhaseGapMs: round(interPhaseGap) });
    } else {
      addFatal("insufficient_hidden_telemetry");
    }
  } else if (hiddenObserved && hiddenHasBlocks) {
    if (hidden.maxRenderGapMs !== null && hidden.maxRenderGapMs > thresholds.hiddenMaxRenderGapMsCeiling) {
      addReason("hidden_render_gap_exceeds_ceiling", {
        measuredMaxRenderGapMs: round(hidden.maxRenderGapMs),
        ceilingMs: thresholds.hiddenMaxRenderGapMsCeiling,
      });
    }
    if (hidden.quantumRateRatio !== null && hidden.quantumRateRatio < thresholds.minHiddenQuantumRateRatio) {
      addReason("hidden_quantum_rate_below_floor", {
        quantumRateRatio: round(hidden.quantumRateRatio),
        floor: thresholds.minHiddenQuantumRateRatio,
      });
    }
    if (hiddenClock === null || hiddenClock.sampleCount === 0) addFatal("insufficient_hidden_context_telemetry");
  }
  if (hiddenClock !== null && hiddenClock.sampleCount > 0) {
    if (hiddenClock.progressRatio !== null && hiddenClock.progressRatio < thresholds.minAudioClockProgressRatio) {
      addReason("hidden_audio_clock_stalled", {
        progressRatio: round(hiddenClock.progressRatio),
        floor: thresholds.minAudioClockProgressRatio,
      });
    }
    if (Array.isArray(hiddenClock.statesSeen) && hiddenClock.statesSeen.some((state) => state !== "running")) {
      addReason("hidden_audio_context_not_running", { statesSeen: hiddenClock.statesSeen });
    }
  }
  if (errors.some((error) => /^audio_(worklet|context)/u.test(error) || error.startsWith("hide_request_failed"))) {
    addFatal("audio_or_hide_error");
  }
  const verdict = fatal.length > 0 ? "inconclusive" : reasons.length > 0 ? "no_go" : "go";
  return {
    verdict,
    fatalReasons: fatal,
    noGoReasons: reasons,
    thresholds,
  };
}

export function buildNotMeasuredProbeReport(reasonCode, detail = null) {
  const report = {
    schema: REPORT_SCHEMA,
    mode: MODE_PROBE,
    evidenceLevel: PROBE_EVIDENCE_LEVEL,
    status: STATUS_NOT_MEASURED,
    reasonCode,
    verdict: null,
    probe: { measured: false, reasonCode },
  };
  if (detail !== null) report.probe.detail = detail;
  return report;
}

export function exitCodeForReport(report) {
  if (report?.status === STATUS_PASSED) return EXIT_PASSED;
  if (report?.status === STATUS_FAILED) return EXIT_FAILED;
  return EXIT_NOT_MEASURED;
}

async function killSpawnedProcessTree(child, execFileImpl = execFileAsync) {
  const pid = child && Number.isInteger(child.pid) && child.pid > 0 ? child.pid : null;
  if (pid === null) {
    return {
      killed: false,
      pid: null,
      exitCode: child?.exitCode ?? null,
      signalCode: child?.signalCode ?? null,
      alive: false,
    };
  }
  const alreadyExited = child.exitCode !== null || child.signalCode !== null;
  if (!alreadyExited) {
    try {
      await execFileImpl("taskkill.exe", buildTaskkillArgs(pid), {
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
      });
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
  }
  const exitPromise = alreadyExited
    ? Promise.resolve()
    : new Promise((resolveExit) => child.once("exit", () => resolveExit()));
  await Promise.race([exitPromise, delay(5_000)]);
  return {
    killed: !alreadyExited,
    pid,
    exitCode: child.exitCode,
    signalCode: child.signalCode,
    alive: child.exitCode === null && child.signalCode === null,
  };
}

async function cleanupTempDir(tempRoot) {
  for (let attempt = 0; attempt < 15; attempt += 1) {
    try {
      rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {}
    if (!existsSync(tempRoot)) return true;
    await delay(200);
  }
  return false;
}

function buildProbeReport({
  repoRoot,
  platform,
  binary,
  binaryBytes,
  server,
  outcome,
  stdout,
  stderr,
  killResult,
  tempDirRemoved,
  restoreBeforeCleanup,
  capabilities,
}) {
  const summary = outcome?.kind === "summary" ? outcome.summary : null;
  const state = server?.state ?? null;
  const blocksAggregate = aggregateWorkletBlocks(state?.blocks ?? []);
  const contextSummary = summarizeContextSamples(state?.contextSamples ?? []);
  const timers = summarizeTimers(summary?.timers ?? null, summary?.phases ?? null);
  let reasonCode = null;
  if (outcome?.kind === "exit") reasonCode = "probe_process_exited_early";
  else if (outcome?.kind === "timeout") reasonCode = "probe_overall_timeout";
  else if (outcome?.kind === "error") reasonCode = "probe_runner_error";
  else if (summary === null) reasonCode = "probe_summary_missing";
  else if (summary.audioOk !== true) reasonCode = "webview2_audio_setup_failed";
  else if (summary.phase !== "restored") reasonCode = "webview2_hide_phase_failed";
  else if (
    Array.isArray(summary.errors) &&
    summary.errors.some((error) => /^(?:audio_|hide_request_failed|hidden_restore_timeout)/u.test(String(error)))
  ) {
    reasonCode = "webview2_audio_or_hide_error";
  }
  const verdictDecision =
    summary !== null
      ? classifyWebview2Probe({ blockAggregate: blocksAggregate, contextSummary, summary })
      : {
          verdict: "inconclusive",
          fatalReasons: [reasonCode ?? "summary_missing"],
          noGoReasons: [],
          thresholds: V2_BASELINE,
        };
  const status = outcome?.kind === "summary" && reasonCode === null ? STATUS_PASSED : STATUS_FAILED;
  const report = {
    schema: REPORT_SCHEMA,
    mode: MODE_PROBE,
    evidenceLevel: PROBE_EVIDENCE_LEVEL,
    status,
    verdict: verdictDecision.verdict,
    probe: {
      measured: outcome?.kind === "summary",
      platform,
      binary: {
        source: binary.source,
        relativePath: binary.relativePath,
        bytes: binaryBytes,
        candidates: binary.candidates,
      },
      launchUrl: server ? redactLaunchUrl(server.launchUrl) : null,
      profile: PROBE_PROFILE,
      cspHeader: PROBE_CSP,
      capabilities,
      bootstrap: {
        requests: state?.bootstrapRequests ?? 0,
        accepted: state?.bootstrapAccepted ?? 0,
        rejected: state?.bootstrapRejected ?? 0,
        pageRequests: state?.requestCounts?.["/"] ?? 0,
        workletRequests: state?.requestCounts?.["/probe-worklet.js"] ?? 0,
      },
      window: {
        hideCount: state?.hideCount ?? 0,
        showCount: state?.showCount ?? 0,
        hwnd: state?.hwnd ?? null,
        visibleBefore: state?.visibleBefore ?? null,
        visibleAfterHide: state?.visibleAfterHide ?? null,
        hiddenAtNodeMs: state?.hiddenAtNodeMs ?? null,
        restoredAtNodeMs: state?.restoredAtNodeMs ?? null,
        firstRestoredObservedAtNodeMs: state?.firstRestoredObservedAtNodeMs ?? null,
        restoreObservedLatencyMs:
          typeof state?.restoredAtNodeMs === "number" && typeof state?.firstRestoredObservedAtNodeMs === "number"
            ? state.firstRestoredObservedAtNodeMs - state.restoredAtNodeMs
            : null,
        hideResult: state?.hideResult ?? null,
        restoreResult: state?.restoreResult ?? null,
        restoreOk: state?.restoreOk ?? null,
        hideError: state?.hideError ?? null,
        restoreError: state?.restoreError ?? null,
      },
      phases: summary?.phases ?? null,
      phaseLog: summary?.phaseLog ?? null,
      audio: {
        ok: summary?.audioOk ?? false,
        context: summary?.context ?? null,
        contextSamples: contextSummary,
        blocks: blocksAggregate,
      },
      timers,
      visibility: { events: (summary?.events ?? []).filter((event) => event.type === "visibility_change") },
      permission: { info: summary?.permissionInfo ?? null, getUserMedia: summary?.getUserMedia ?? [] },
      events: { page: summary?.events ?? [], server: state?.events ?? [] },
      errors: summary?.errors ?? [],
      telemetry: {
        blocksReceived: state?.blocks?.length ?? 0,
        telemetryPosts: state?.telemetryPosts ?? 0,
        eventPosts: state?.eventPosts ?? 0,
        statusRequests: state?.statusRequests ?? 0,
        sampleRate: blocksAggregate.sampleRate,
      },
      verdictDecision,
      sileroVadAudit: auditLocalSileroVadFootprint(repoRoot),
      cleanup: {
        killedPid: killResult.pid,
        killed: killResult.killed,
        exitCode: killResult.exitCode,
        signalCode: killResult.signalCode,
        aliveAfterKill: killResult.alive,
        tempDirRemoved,
        restoreBeforeCleanup,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrTail: stderr.slice(-1000),
      },
      processExit: outcome?.kind === "exit" ? outcome.info : null,
    },
  };
  if (reasonCode !== null) report.reasonCode = reasonCode;
  return report;
}

export async function runWebview2AudioProbe({
  repoRoot = REPO_ROOT,
  configuredBinaryPath = null,
  env = process.env,
  platform = process.platform,
  spawnImpl = spawn,
  execFileImpl = execFileAsync,
  hiddenDurationMs = HIDDEN_DURATION_MS,
  visibleBaselineMs = VISIBLE_BASELINE_MS,
  restoredSettleMs = RESTORED_SETTLE_MS,
  overallTimeoutMs = PROBE_OVERALL_TIMEOUT_MS,
  exists = existsSync,
} = {}) {
  const capabilities = readCapabilitiesAudit(repoRoot);
  if (platform !== "win32") {
    const report = buildNotMeasuredProbeReport("windows_platform_required");
    report.probe.capabilities = capabilities;
    return report;
  }
  const binary = resolveProbeBinary({
    repoRoot,
    configuredPath: configuredBinaryPath ?? env?.[BINARY_ENV] ?? null,
    exists,
  });
  if (!binary.available) {
    const report = buildNotMeasuredProbeReport(binary.reasonCode, { candidates: binary.candidates });
    report.probe.capabilities = capabilities;
    return report;
  }
  let binaryBytes = null;
  try {
    binaryBytes = statSync(binary.path).size;
  } catch {}
  let tempRoot = null;
  let server = null;
  let child = null;
  let activeController = null;
  let timeoutHandle = null;
  let stdout = "";
  let stderr = "";
  let outcome = null;
  let killResult = { killed: false, pid: null, exitCode: null, signalCode: null, alive: false };
  let tempDirRemoved = false;
  let restoreBeforeCleanup = null;
  try {
    tempRoot = mkdtempSync(join(tmpdir(), "gamebuddy-webview2-audio-probe-"));
    const scriptPath = join(tempRoot, "win-probe.ps1");
    writeFileSync(scriptPath, buildWindowProbeScript(), "utf8");
    const profileDir = join(tempRoot, "EBWebView");
    mkdirSync(profileDir, { recursive: true });
    const windowController = {
      async hide() {
        if (!activeController) return { ok: false, reason: "window_controller_uninitialized", hwnd: 0 };
        return activeController.hide();
      },
      async show(hwnd) {
        if (!activeController) return { ok: false, reason: "window_controller_uninitialized", hwnd: 0 };
        return activeController.show(hwnd);
      },
    };
    const pageScript = buildProbePageScript({ visibleBaselineMs, hiddenDurationMs, restoredSettleMs });
    server = await startProbeServer({ windowController, hiddenDurationMs, pageScript });
    const existingArgs =
      typeof env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS === "string" &&
      env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS.trim().length > 0
        ? `${env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS} `
        : "";
    const childEnv = {
      ...env,
      WEBVIEW2_USER_DATA_FOLDER: profileDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${existingArgs}--autoplay-policy=no-user-gesture-required`,
    };
    child = spawnImpl(binary.path, ["--launch-url", server.launchUrl], {
      cwd: repoRoot,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
    });
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 65_536) stdout += String(chunk).slice(0, 65_536 - stdout.length);
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 65_536) stderr += String(chunk).slice(0, 65_536 - stderr.length);
    });
    const exitPromise = new Promise((resolveExit) => {
      child.once("exit", (code, signal) => resolveExit({ kind: "exit", info: { code, signal, atMs: Date.now() } }));
      child.once("error", (error) =>
        resolveExit({
          kind: "exit",
          info: { code: null, signal: null, error: safeErrorName(error), atMs: Date.now() },
        }),
      );
    });
    if (Number.isInteger(child.pid) && child.pid > 0) {
      activeController = createWindowController({
        pid: child.pid,
        scriptPath,
        execFileImpl,
        spawnImpl,
        restoreLaunch: { command: binary.path, args: ["--launch-url", server.launchUrl], cwd: repoRoot, env: childEnv },
      });
    }
    const timeoutPromise = new Promise((resolveTimeout) => {
      timeoutHandle = setTimeout(() => resolveTimeout({ kind: "timeout" }), overallTimeoutMs);
      if (typeof timeoutHandle.unref === "function") timeoutHandle.unref();
    });
    outcome = await Promise.race([
      server.summaryPromise.then((summary) => ({ kind: "summary", summary })),
      exitPromise,
      timeoutPromise,
    ]);
    if (timeoutHandle !== null) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
    if (outcome.kind === "summary") await delay(50);
  } catch (error) {
    outcome = { kind: "error", error: safeErrorName(error) };
  } finally {
    if (timeoutHandle !== null) clearTimeout(timeoutHandle);
    try {
      if (server?.state?.phase === "hidden" && activeController && server.state.hwnd) {
        restoreBeforeCleanup = await activeController.show(server.state.hwnd);
      }
    } catch {}
    if (child) killResult = await killSpawnedProcessTree(child, execFileImpl);
    if (server) {
      try {
        await server.close();
      } catch {}
    }
    if (tempRoot) tempDirRemoved = await cleanupTempDir(tempRoot);
  }
  if (outcome.kind === "error") {
    const report = buildNotMeasuredProbeReport("probe_setup_failed", { detail: outcome.error });
    report.probe.capabilities = capabilities;
    return report;
  }
  return buildProbeReport({
    repoRoot,
    platform,
    binary,
    binaryBytes,
    server,
    outcome,
    stdout,
    stderr,
    killResult,
    tempDirRemoved,
    restoreBeforeCleanup,
    capabilities,
  });
}

export function formatReportText(report) {
  const lines = [
    `webview2-audio-probe schema=${report.schema} mode=${report.mode} evidence=${report.evidenceLevel} status=${report.status}${report.verdict ? ` verdict=${report.verdict}` : ""}`,
  ];
  if (typeof report.reasonCode === "string") lines.push(`reason=${report.reasonCode}`);
  if (Array.isArray(report.checks)) {
    for (const check of report.checks) {
      const failed = (check.cases ?? []).filter((entry) => entry.ok !== true).map((entry) => entry.name);
      lines.push(`check ${check.id} status=${check.status}${failed.length > 0 ? ` failed=${failed.join(",")}` : ""}`);
    }
  }
  if (report.probe) {
    const audio = report.probe.audio ?? {};
    for (const phase of PROBE_PHASES) {
      const entry = audio.blocks?.phases?.[phase];
      if (!entry) continue;
      lines.push(
        `phase ${phase} blocks=${entry.blockCount} maxRenderGapMs=${entry.maxRenderGapMs} quantumRateRatio=${entry.quantumRateRatio} blocksOver50ms=${entry.gapsOver50MsCount}`,
      );
    }
    lines.push(`audioContextStates=${JSON.stringify(audio.context?.statesSeen ?? [])} audioOk=${audio.ok === true}`);
    lines.push(
      `permission=${JSON.stringify((report.probe.permission?.getUserMedia ?? []).map((entry) => ({ label: entry.label, phase: entry.phaseAtStart, outcome: entry.outcome, errorName: entry.errorName })))}`,
    );
    lines.push(`cleanup=${JSON.stringify(report.probe.cleanup ?? {})}`);
  }
  return lines.join("\n");
}

const probeModuleApi = Object.freeze({
  REPORT_SCHEMA,
  MODE_CHECK,
  CHECK_EVIDENCE_LEVEL,
  PROBE_CSP,
  PROBE_BOOTSTRAP_PATH,
  SESSION_COOKIE_NAME,
  REPO_ROOT,
  parseCliArgs,
  resolveProbeBinary,
  exitCodeForReport,
  buildNotMeasuredProbeReport,
  buildProbeLaunchUrl,
  validateLaunchUrlShape,
  redactLaunchUrl,
  parseStrictSessionCookie,
  startProbeServer,
  aggregateWorkletBlocks,
  summarizeContextSamples,
  summarizeTimers,
  classifyWebview2Probe,
  buildProbePageHtml,
  buildProbePageScript,
  buildWorkletSource,
  buildWindowProbeScript,
  parseWindowProbeOutput,
  buildTaskkillArgs,
  createWindowController,
  computeRingBufferBudget,
  summarizeWasmCandidateEntries,
  auditLocalSileroVadFootprint,
  readCapabilitiesAudit,
});

export async function runWebview2AudioProbeCheck(options = {}) {
  return await runWebview2AudioProbeChecks(probeModuleApi, options);
}

export async function runCliAsync(
  argv,
  { stdout = process.stdout, stderr = process.stderr, env = process.env, platform = process.platform } = {},
) {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    stdout.write(`${USAGE}\n`);
    return EXIT_PASSED;
  }
  if (parsed.error !== undefined) {
    stderr.write(`run-webview2-audio-probe: ${parsed.error}\n${USAGE}\n`);
    return EXIT_NOT_MEASURED;
  }
  let report;
  try {
    if (parsed.mode === MODE_CHECK) report = await runWebview2AudioProbeCheck({ repoRoot: REPO_ROOT });
    else
      report = await runWebview2AudioProbe({
        repoRoot: REPO_ROOT,
        configuredBinaryPath: parsed.binaryPath,
        env,
        platform,
      });
  } catch (error) {
    stderr.write(`run-webview2-audio-probe: ${safeErrorName(error)}\n`);
    return EXIT_FAILED;
  }
  if (parsed.outPath !== null) {
    try {
      const target = resolve(parsed.outPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    } catch (error) {
      stderr.write(`run-webview2-audio-probe: out_write_failed:${safeErrorName(error)}\n`);
    }
  }
  stdout.write(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReportText(report)}\n`);
  return exitCodeForReport(report);
}

if (import.meta.main) {
  process.exitCode = await runCliAsync(process.argv.slice(2));
}

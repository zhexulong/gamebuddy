import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync as fsExistsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

import {
  CALIBRATION_CSP,
  buildCalibrationPageHtml,
  buildCalibrationPageScript,
  buildCalibrationWorkletSource,
} from "./webview2-calibration-page.mjs";

export const CALIBRATION_SERVER_HEADER_NAMES = Object.freeze([
  "Content-Security-Policy",
  "X-Content-Type-Options",
  "Cache-Control",
  "Cross-Origin-Resource-Policy",
]);

export const CALIBRATION_BROWSER_ENV = "GAMEBUDDY_CALIBRATION_BROWSER";
export const CALIBRATION_BROWSER_CANDIDATES = Object.freeze([
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Chromium/Application/chrome.exe",
]);
export const CALIBRATION_BROWSER_FLAGS = Object.freeze([
  "--headless=new",
  "--autoplay-policy=no-user-gesture-required",
  "--use-fake-ui-for-media-stream",
]);
export const CALIBRATION_BROWSER_FORBIDDEN_FLAGS = Object.freeze([
  "--use-fake-device-for-media-stream",
  "--mute-audio",
  "--headless=old",
]);
export const CALIBRATION_MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function randomToken(bytes = 24) {
  return randomBytes(bytes).toString("hex");
}

function isSafeId(value) {
  return typeof value === "string" && SAFE_ID.test(value);
}

function serverHeaders(extra = {}) {
  return {
    "Content-Security-Policy": CALIBRATION_CSP,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    ...extra,
  };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(
    status,
    serverHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      ...extraHeaders,
    }),
  );
  res.end(body);
}

function sendBytes(res, status, bytes, contentType) {
  res.writeHead(
    status,
    serverHeaders({
      "Content-Type": contentType,
      "Content-Length": bytes.byteLength,
    }),
  );
  res.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

function sendText(res, status, text, contentType) {
  res.writeHead(
    status,
    serverHeaders({
      "Content-Type": contentType,
      "Content-Length": Buffer.byteLength(text),
    }),
  );
  res.end(text);
}

function readRequestBytes(req, limit = CALIBRATION_MAX_UPLOAD_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limit) {
        rejectBody(new Error("request_body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(new Uint8Array(Buffer.concat(chunks))));
    req.on("error", rejectBody);
  });
}

export function resolveCalibrationBrowserPath({
  env = process.env,
  browserPath = null,
  fileExists = fsExistsSync,
} = {}) {
  const candidates = [];
  if (typeof browserPath === "string" && browserPath.length > 0) candidates.push(resolve(browserPath));
  for (const key of [CALIBRATION_BROWSER_ENV, "GAMEBUDDY_HEADLESS_BROWSER"]) {
    const value = typeof env?.[key] === "string" ? env[key].trim() : "";
    if (value.length > 0) candidates.push(resolve(value));
  }
  for (const candidate of CALIBRATION_BROWSER_CANDIDATES) candidates.push(candidate);
  for (const candidate of candidates) {
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

export function buildHeadlessBrowserArgs({ profileDir, remoteDebuggingPort = 0 }) {
  if (typeof profileDir !== "string" || profileDir.length === 0) throw new RangeError("invalid_profile_dir");
  if (!Number.isInteger(remoteDebuggingPort) || remoteDebuggingPort < 0 || remoteDebuggingPort > 65_535) {
    throw new RangeError("invalid_remote_debugging_port");
  }
  return [
    "--headless=new",
    `--remote-debugging-port=${remoteDebuggingPort}`,
    `--user-data-dir=${profileDir}`,
    "--autoplay-policy=no-user-gesture-required",
    "--use-fake-ui-for-media-stream",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=msEdgeFirstRun",
    "--disable-extensions",
    "--window-size=1280,900",
    "about:blank",
  ];
}

export function validateHeadlessBrowserArgs(args) {
  if (!Array.isArray(args)) return { ok: false, reasonCode: "webview2_calibration_browser_flags_invalid" };
  for (const required of CALIBRATION_BROWSER_FLAGS) {
    if (!args.includes(required))
      return { ok: false, reasonCode: `webview2_calibration_browser_flag_missing:${required}` };
  }
  for (const forbidden of CALIBRATION_BROWSER_FORBIDDEN_FLAGS) {
    for (const argument of args) {
      if (argument === forbidden || argument.startsWith(`${forbidden}=`)) {
        return { ok: false, reasonCode: `webview2_calibration_browser_flag_forbidden:${forbidden}` };
      }
    }
  }
  return { ok: true, reasonCode: null };
}

export async function startCalibrationServer({
  token = randomToken(),
  pageHtml,
  pageScript = buildCalibrationPageScript(),
  workletSource = buildCalibrationWorkletSource(),
  audio = new Map(),
  captures = new Map(),
  host = "127.0.0.1",
  port = 0,
  requestLog = [],
} = {}) {
  if (!isSafeId(token)) throw new RangeError("invalid_calibration_token");
  const html = typeof pageHtml === "string" ? pageHtml : buildCalibrationPageHtml({ token });
  const state = { requests: {}, uploads: 0, audioServes: 0, uploadBytes: 0, closed: false };
  let origin = "";
  let portValue = 0;

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = url.pathname;
      state.requests[path] = (state.requests[path] ?? 0) + 1;
      requestLog.push({ method: req.method, path, atMs: Date.now() });
      if (requestLog.length > 500) requestLog.splice(0, requestLog.length - 500);
      const requireToken = () => {
        const header = req.headers["x-gb-calibration-token"];
        if (typeof header !== "string" || header !== token) {
          sendJson(res, 403, { ok: false, code: "calibration_token_rejected" });
          return false;
        }
        return true;
      };
      const requireSameOrigin = () => {
        const header = req.headers.origin;
        if (header !== undefined && header !== origin) {
          sendJson(res, 403, { ok: false, code: "calibration_origin_rejected" });
          return false;
        }
        return true;
      };

      if ((req.method === "GET" || req.method === "HEAD") && (path === "/" || path === "/index.html")) {
        sendText(res, 200, html, "text/html; charset=utf-8");
        return;
      }
      if (req.method === "GET" && path === "/calibration-page.js") {
        sendText(res, 200, pageScript, "text/javascript; charset=utf-8");
        return;
      }
      if (req.method === "GET" && path === "/calibration-worklet.js") {
        sendText(res, 200, workletSource, "text/javascript; charset=utf-8");
        return;
      }
      const audioPrefix = "/api/calibration/audio/";
      if (req.method === "GET" && path.startsWith(audioPrefix)) {
        if (!requireToken()) return;
        const utteranceId = decodeURIComponent(path.slice(audioPrefix.length));
        if (!isSafeId(utteranceId) || !audio.has(utteranceId)) {
          sendJson(res, 404, { ok: false, code: "calibration_audio_unknown" });
          return;
        }
        const pcm = audio.get(utteranceId);
        state.audioServes += 1;
        sendBytes(res, 200, pcm, "application/octet-stream");
        return;
      }
      const uploadPrefix = "/api/calibration/upload/";
      if (req.method === "POST" && path.startsWith(uploadPrefix)) {
        if (!requireToken()) return;
        if (!requireSameOrigin()) return;
        const captureId = decodeURIComponent(path.slice(uploadPrefix.length));
        if (!isSafeId(captureId)) {
          sendJson(res, 400, { ok: false, code: "calibration_capture_id_invalid" });
          return;
        }
        let bytes;
        try {
          bytes = await readRequestBytes(req);
        } catch {
          sendJson(res, 413, { ok: false, code: "calibration_capture_too_large" });
          return;
        }
        if (bytes.byteLength === 0 || bytes.byteLength % 2 !== 0) {
          sendJson(res, 400, { ok: false, code: "calibration_capture_invalid" });
          return;
        }
        captures.set(captureId, bytes);
        state.uploads += 1;
        state.uploadBytes += bytes.byteLength;
        sendJson(res, 200, { ok: true, captureId, frames: bytes.byteLength / 2 });
        return;
      }
      sendJson(res, 404, { ok: false, code: "not_found" });
    } catch {
      try {
        sendJson(res, 500, { ok: false, code: "calibration_server_error" });
      } catch {}
    }
  };

  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", () => rejectListen(new Error("calibration_server_listen_failed")));
    server.listen(port, host, () => resolveListen());
  });
  const address = server.address();
  portValue = typeof address === "object" && address !== null ? address.port : 0;
  origin = `http://${host}:${portValue}`;
  const requestCspHeaders = () => serverHeaders();

  return Object.freeze({
    origin,
    host,
    port: portValue,
    url: `${origin}/`,
    token,
    csp: CALIBRATION_CSP,
    requestCspHeaders,
    state,
    registerAudio(utteranceId, pcmBytes) {
      if (!isSafeId(utteranceId)) throw new RangeError("invalid_calibration_utterance_id");
      if (!(pcmBytes instanceof Uint8Array) || pcmBytes.byteLength === 0 || pcmBytes.byteLength % 2 !== 0) {
        throw new RangeError("invalid_calibration_audio_pcm");
      }
      audio.set(utteranceId, new Uint8Array(pcmBytes));
    },
    hasAudio(utteranceId) {
      return audio.has(utteranceId);
    },
    getCapture(captureId) {
      return captures.get(captureId) ?? null;
    },
    async waitForCapture(captureId, timeoutMs = 5_000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const bytes = captures.get(captureId);
        if (bytes instanceof Uint8Array && bytes.byteLength > 0) return bytes;
        await delay(10);
      }
      return null;
    },
    close() {
      if (state.closed) return Promise.resolve();
      state.closed = true;
      return new Promise((resolveClose) => {
        const timer = setTimeout(resolveClose, 1_000);
        server.close(() => {
          clearTimeout(timer);
          resolveClose();
        });
      });
    },
  });
}

function connectCdp(webSocketDebuggerUrl, WebSocketImpl) {
  const socket = new WebSocketImpl(webSocketDebuggerUrl);
  const pending = new Map();
  let nextId = 1;
  let closed = false;
  const opened = new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener("open", () => resolveOpen(), { once: true });
    socket.addEventListener("error", () => rejectOpen(new Error("webview2_cdp_socket_error")), { once: true });
    socket.addEventListener("close", () => {
      closed = true;
      for (const call of pending.values()) call.reject(new Error("webview2_cdp_socket_closed"));
      pending.clear();
    });
  });
  socket.addEventListener("message", (event) => {
    let frame;
    try {
      frame = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
    } catch {
      return;
    }
    if (typeof frame?.id !== "number") return;
    const call = pending.get(frame.id);
    if (call === undefined) return;
    pending.delete(frame.id);
    if (frame.error !== undefined) call.reject(new Error("webview2_cdp_command_failed"));
    else call.resolve(frame.result);
  });
  return Object.freeze({
    opened,
    send(method, params = {}, { timeoutMs = 15_000 } = {}) {
      if (closed) return Promise.reject(new Error("webview2_cdp_socket_closed"));
      const id = nextId++;
      return new Promise((resolveSend, rejectSend) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          rejectSend(new Error("webview2_cdp_timeout"));
        }, timeoutMs);
        pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolveSend(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            rejectSend(error);
          },
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      try {
        socket.close();
      } catch {}
    },
  });
}

async function fetchJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(2_000), ...options });
  if (!response.ok) throw new Error(`cdp_http_${response.status}`);
  return response.json();
}

async function killProcessTree(child, spawnImpl) {
  if (!child || typeof child.pid !== "number") return;
  if (child.exitCode === null) {
    await new Promise((resolveKill) => {
      let timer = null;
      const finish = () => {
        if (timer !== null) clearTimeout(timer);
        resolveKill();
      };
      try {
        const killer = spawnImpl("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.once("exit", finish);
        killer.once("error", finish);
        timer = setTimeout(finish, 5_000);
      } catch {
        finish();
      }
    });
  }
  try {
    child.kill();
  } catch {}
}

export async function launchHeadlessCalibrationBrowser({
  browserPath,
  url,
  timeoutMs = 30_000,
  spawnImpl = spawn,
  fetchImpl = fetch,
  WebSocketImpl = globalThis.WebSocket,
  existsSyncImpl = fsExistsSync,
  readFileSyncImpl = readFileSync,
  rmSyncImpl = rmSync,
  sleep = delay,
} = {}) {
  if (typeof browserPath !== "string" || browserPath.length === 0) {
    return { ok: false, reasonCode: "webview2_calibration_browser_unavailable" };
  }
  if (typeof WebSocketImpl !== "function") {
    return { ok: false, reasonCode: "webview2_calibration_cdp_unavailable" };
  }
  const profileDir = mkdtempSync(join(tmpdir(), "gb-webview2-calibration-profile-"));
  const browserArgs = buildHeadlessBrowserArgs({ profileDir });
  const flagCheck = validateHeadlessBrowserArgs(browserArgs);
  if (!flagCheck.ok) {
    rmSyncImpl(profileDir, { recursive: true, force: true });
    return { ok: false, reasonCode: flagCheck.reasonCode };
  }
  let child;
  let spawnError = null;
  try {
    child = spawnImpl(browserPath, browserArgs, { stdio: "ignore", windowsHide: true });
    child.once?.("error", (error) => {
      spawnError = error;
    });
  } catch {
    rmSyncImpl(profileDir, { recursive: true, force: true });
    return { ok: false, reasonCode: "webview2_calibration_browser_launch_failed" };
  }
  const diagnostics = Object.freeze({
    browserPath,
    headless: true,
    flags: Object.freeze([...browserArgs]),
    profileDir,
  });
  const cleanup = async () => {
    await killProcessTree(child, spawnImpl);
    try {
      rmSyncImpl(profileDir, { recursive: true, force: true });
    } catch {}
  };
  const activePortPath = join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  let devtoolsPort = null;
  while (Date.now() < deadline) {
    if (spawnError !== null) {
      await cleanup();
      return { ok: false, reasonCode: "webview2_calibration_browser_launch_failed", diagnostics };
    }
    if (child.exitCode !== null && child.exitCode !== undefined) break;
    try {
      if (existsSyncImpl(activePortPath)) {
        const text = readFileSyncImpl(activePortPath, "utf8");
        const lines = String(text).split(/\r?\n/u);
        const parsed = Number.parseInt(lines[0] ?? "", 10);
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65_535) {
          devtoolsPort = parsed;
          break;
        }
      }
    } catch {}
    await sleep(100);
  }
  if (devtoolsPort === null) {
    await cleanup();
    return { ok: false, reasonCode: "webview2_calibration_browser_startup_timeout", diagnostics };
  }
  let target = null;
  let cdpDeadline = Date.now() + timeoutMs;
  while (Date.now() < cdpDeadline) {
    try {
      const targets = await fetchJson(fetchImpl, `http://127.0.0.1:${devtoolsPort}/json/list`);
      if (Array.isArray(targets)) {
        target =
          targets.find((entry) => entry?.type === "page" && typeof entry.webSocketDebuggerUrl === "string") ?? null;
      }
      if (target === null) {
        const created = await fetchJson(fetchImpl, `http://127.0.0.1:${devtoolsPort}/json/new?about:blank`, {
          method: "PUT",
        });
        if (typeof created?.webSocketDebuggerUrl === "string") target = created;
      }
      if (target !== null) break;
    } catch {}
    await sleep(200);
  }
  if (target === null) {
    await cleanup();
    return { ok: false, reasonCode: "webview2_calibration_cdp_target_unavailable", diagnostics };
  }
  const cdp = connectCdp(target.webSocketDebuggerUrl, WebSocketImpl);
  try {
    await cdp.opened;
  } catch {
    cdp.close();
    await cleanup();
    return { ok: false, reasonCode: "webview2_calibration_cdp_connect_failed", diagnostics };
  }
  const evaluate = async (expression, { timeoutMs: evaluateTimeoutMs = 20_000 } = {}) => {
    const result = await cdp.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      { timeoutMs: evaluateTimeoutMs },
    );
    if (result?.exceptionDetails !== undefined) throw new Error("webview2_page_evaluate_failed");
    return result?.result?.value;
  };
  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.navigate", { url });
    const readyDeadline = Date.now() + timeoutMs;
    let pageReady = false;
    while (Date.now() < readyDeadline) {
      try {
        pageReady =
          (await evaluate(
            "typeof window.__gbCalibration === 'object' && typeof window.__gbCalibration.init === 'function'",
            { timeoutMs: 3_000 },
          )) === true;
      } catch {
        pageReady = false;
      }
      if (pageReady) break;
      await sleep(150);
    }
    if (!pageReady) {
      cdp.close();
      await cleanup();
      return { ok: false, reasonCode: "webview2_calibration_page_ready_timeout", diagnostics };
    }
  } catch {
    cdp.close();
    await cleanup();
    return { ok: false, reasonCode: "webview2_calibration_page_navigation_failed", diagnostics };
  }
  let closed = false;
  return {
    ok: true,
    diagnostics: Object.freeze({ ...diagnostics, cdpPort: devtoolsPort }),
    evaluate,
    async close() {
      if (closed) return;
      closed = true;
      cdp.close();
      await cleanup();
    },
  };
}

export async function openWebview2CalibrationBrowser({
  server,
  browserPath,
  timeoutMs = 30_000,
  launchImpl = launchHeadlessCalibrationBrowser,
  evaluateTimeoutMs = 45_000,
} = {}) {
  if (!server || typeof server.url !== "string") {
    return { ok: false, reasonCode: "webview2_calibration_server_unavailable" };
  }
  const browser = await launchImpl({ browserPath, url: server.url, timeoutMs });
  if (!browser.ok) return browser;
  return {
    ok: true,
    origin: server.origin,
    diagnostics: browser.diagnostics,
    async init() {
      return browser.evaluate("window.__gbCalibration.init()", { timeoutMs: evaluateTimeoutMs });
    },
    async playAndCapture(options) {
      const expression = `window.__gbCalibration.playAndCapture(${JSON.stringify(options)})`;
      const result = await browser.evaluate(expression, { timeoutMs: evaluateTimeoutMs });
      if (!result || result.ok !== true) {
        return result ?? { ok: false, reasonCode: "webview2_page_play_failed" };
      }
      const captureId = options.captureId;
      const bytes = server.getCapture(captureId) ?? (await server.waitForCapture(captureId, 3_000));
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        return { ...result, ok: false, reasonCode: "webview2_capture_missing" };
      }
      return { ...result, pcmBytes: bytes };
    },
    async close() {
      await browser.close();
    },
  };
}

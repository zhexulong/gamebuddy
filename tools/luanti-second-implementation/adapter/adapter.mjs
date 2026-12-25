import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ACTIONS,
  CATALOG_LIMITS,
  OBSERVATION_KINDS,
  PROBE_INTEGRATION_ID,
  PROBE_MOD_VERSION,
  SUPPORTED_CAPABILITIES,
} from "../probe-descriptors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const workRoot = path.join(repoRoot, ".tmp", "luanti-second-implementation");

const contractPath =
  process.env.GAMEBUDDY_CONTRACT_INDEX ?? path.join(repoRoot, "host/dist-test/game-adapter-contract/index.js");
if (!existsSync(contractPath)) {
  process.stderr.write(`contract_module_missing:${contractPath}\n`);
  process.exit(1);
}
const contract = await import(pathToFileURL(contractPath).href);
const {
  validateGameAdapterMessage,
  validateAdapterObservationKinds,
  validateAdapterCatalogPublish,
  GAME_ADAPTER_PROTOCOL,
  GAME_ADAPTER_PROTOCOL_VERSION,
  terminalExecutionStatesCovered,
} = contract;

const LUANTI_ROOT = process.env.GAMEBUDDY_LUANTI_ROOT ?? path.join(workRoot, "luanti-5.18.1/luanti-5.18.1-win64");
const LUANTI_EXE = process.env.GAMEBUDDY_LUANTI_EXE ?? path.join(LUANTI_ROOT, "bin/luanti.exe");
const WORLD_DIR = process.env.GAMEBUDDY_WORLD ?? path.join(workRoot, "world");
const PORT = process.env.GAMEBUDDY_PORT ?? "31337";
const LOG_PATH = process.env.GAMEBUDDY_LOG ?? path.join(workRoot, "evidence/server-adapter.log");
const RUNTIME_EVIDENCE = process.env.GAMEBUDDY_RUNTIME_EVIDENCE ?? path.join(workRoot, "evidence/adapter-runtime.json");
const MAILBOX_LOG = process.env.GAMEBUDDY_MAILBOX_LOG ?? path.join(workRoot, "evidence/mailbox.jsonl");
const RUN_ID = process.env.GAMEBUDDY_RUN_ID ?? "probe";
const RUN_TAG = RUN_ID.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 32) || "probe";

const PROTOCOL = GAME_ADAPTER_PROTOCOL;
const TERMINAL_STATES = terminalExecutionStatesCovered();
const CLAIM_PAYLOAD = Object.freeze({
  integrationId: PROBE_INTEGRATION_ID,
  saveId: "probe_save_1",
  worldId: "probe_world",
  playerId: "probe_player",
  gameVersion: "5.18.1",
  modVersion: PROBE_MOD_VERSION,
});

const declarationIssues = validateAdapterCatalogPublish({
  catalogRevision: 1,
  actions: ACTIONS,
  limits: CATALOG_LIMITS,
});
if (declarationIssues.length > 0) {
  process.stderr.write(`adapter_declaration_invalid:${JSON.stringify(declarationIssues)}\n`);
  process.exit(1);
}
const observationIssues = validateAdapterObservationKinds(OBSERVATION_KINDS);
if (observationIssues.length > 0) {
  process.stderr.write(`adapter_observation_invalid:${JSON.stringify(observationIssues)}\n`);
  process.exit(1);
}

for (const file of [LOG_PATH, RUNTIME_EVIDENCE, MAILBOX_LOG]) {
  mkdirSync(path.dirname(file), { recursive: true });
}
const CHANNEL_DIR = path.join(WORLD_DIR, "gb_channel");
const CMD_DIR = path.join(CHANNEL_DIR, "cmd");
const REPLY_DIR = path.join(CHANNEL_DIR, "reply");
const STATE_DIR = path.join(CHANNEL_DIR, "state");
rmSync(CHANNEL_DIR, { recursive: true, force: true });
mkdirSync(CMD_DIR, { recursive: true });
mkdirSync(REPLY_DIR, { recursive: true });
mkdirSync(STATE_DIR, { recursive: true });
writeFileSync(MAILBOX_LOG, "", "utf8");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let eventSeq = 0;
let mailboxSeq = 0;
let mailboxCalls = 0;
let session = null;
let catalog = null;
let stopRequested = false;
let stoppedSettled = false;
let serverExitInfo = null;
let serverStdout = "";
let serverStderr = "";

const SERVER_ARGS = [
  "--server",
  "--gameid",
  "minetest_game",
  "--world",
  WORLD_DIR,
  "--port",
  PORT,
  "--logfile",
  LOG_PATH,
  "--color",
  "never",
];

const server = spawn(LUANTI_EXE, SERVER_ARGS, {
  cwd: LUANTI_ROOT,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
server.stdout.on("data", (chunk) => {
  serverStdout = (serverStdout + chunk.toString("utf8")).slice(-32768);
});
server.stderr.on("data", (chunk) => {
  serverStderr = (serverStderr + chunk.toString("utf8")).slice(-65536);
});
const serverExitPromise = new Promise((resolve) => {
  server.once("exit", (code, signal) => {
    serverExitInfo = { code, signal, at: new Date().toISOString() };
    resolve(serverExitInfo);
  });
});
server.once("error", (err) => {
  serverExitInfo = { code: null, signal: null, error: err.message, at: new Date().toISOString() };
});

function writeRuntime(extra = {}) {
  const data = {
    runId: RUN_ID,
    adapterPid: process.pid,
    serverPid: server.pid ?? null,
    serverCommand: [LUANTI_EXE, ...SERVER_ARGS],
    serverCwd: LUANTI_ROOT,
    worldDir: WORLD_DIR,
    channelDir: CHANNEL_DIR,
    port: PORT,
    logPath: LOG_PATH,
    mailboxLog: MAILBOX_LOG,
    contractModule: contractPath,
    serverReadyMs: runtimeReadyMs,
    serverExit: serverExitInfo,
    serverStdoutTail: serverStdout.slice(-2000),
    serverStderrTail: serverStderr.slice(-6000),
    mailboxCalls,
    stopRequested,
    stoppedSettled,
    finishedAt: new Date().toISOString(),
    ...extra,
  };
  writeFileSync(RUNTIME_EVIDENCE, JSON.stringify(data, null, 2) + "\n", "utf8");
}

let runtimeReadyMs = null;

async function waitForJsonFile(filePath, timeoutMs) {
  const start = performance.now();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverExitInfo) {
      throw new Error(`server_exited_waiting_${path.basename(filePath)}:${JSON.stringify(serverExitInfo)}`);
    }
    if (existsSync(filePath)) {
      try {
        const value = JSON.parse(readFileSync(filePath, "utf8"));
        return { value, ms: performance.now() - start };
      } catch {}
    }
    await delay(20);
  }
  throw new Error(`timeout_waiting_${path.basename(filePath)}:${timeoutMs}ms`);
}

let ready;
try {
  ready = await waitForJsonFile(path.join(STATE_DIR, "ready.json"), 20000);
} catch (err) {
  try {
    server.kill();
  } catch {}
  await Promise.race([serverExitPromise, delay(3000)]);
  writeRuntime({ startupError: err.message });
  process.stderr.write(`adapter_startup_failed:${err.message}\n`);
  process.exit(1);
}
runtimeReadyMs = ready.ms;

function sendHello() {
  sendFrame({
    protocol: PROTOCOL,
    type: "hello",
    requestId: nextEventRequestId(),
    payload: {
      adapterId: PROBE_INTEGRATION_ID,
      adapterVersion: "0.1.0",
      protocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
      capabilities: { ...SUPPORTED_CAPABILITIES },
      observationKinds: OBSERVATION_KINDS,
    },
  });
}

function safeCode(value, fallback) {
  if (typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value)) return value;
  return fallback;
}

function nextEventRequestId() {
  return `evt_${RUN_TAG}_${++eventSeq}`;
}

function sendFrame(frame) {
  const check = validateGameAdapterMessage(frame);
  if (!check.ok) {
    throw new Error(`invalid_outgoing_frame:${frame?.type}:${JSON.stringify(check.reasons)}`);
  }
  process.stdout.write(JSON.stringify(frame) + "\n");
}

function sendError(replyTo, code, detail) {
  if (typeof replyTo !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(replyTo)) return;
  const payloadDetail = typeof detail === "string" && detail.length > 0 ? detail.slice(0, 512) : "adapter error";
  sendFrame({
    protocol: PROTOCOL,
    type: "error",
    requestId: nextEventRequestId(),
    replyTo,
    payload: { code: safeCode(code, "adapter_error"), detail: payloadDetail },
  });
}

function recordMailbox(entry) {
  try {
    appendFileSync(MAILBOX_LOG, JSON.stringify(entry) + "\n", "utf8");
  } catch {}
}

async function mailboxCall(op, payload, timeoutMs = 6000) {
  mailboxCalls += 1;
  const id = `mb_${RUN_TAG}_${String(++mailboxSeq).padStart(4, "0")}_${op}`;
  const request = { id, op, payload: payload === undefined ? null : payload };
  const finalPath = path.join(CMD_DIR, `${id}.json`);
  const tmpPath = finalPath + ".tmp";
  writeFileSync(tmpPath, JSON.stringify(request), "utf8");
  renameSync(tmpPath, finalPath);
  recordMailbox({ direction: "request", id, op, payload: request.payload, at: new Date().toISOString() });
  const replyPath = path.join(REPLY_DIR, `${id}.json`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverExitInfo && !stopRequested) {
      throw new Error(`server_exited_during_mailbox_${op}:${JSON.stringify(serverExitInfo)}`);
    }
    if (existsSync(replyPath)) {
      let reply;
      try {
        reply = JSON.parse(readFileSync(replyPath, "utf8"));
      } catch {
        reply = undefined;
      }
      if (reply && typeof reply === "object") {
        recordMailbox({ direction: "reply", id, op, reply, at: new Date().toISOString() });
        if (reply.id !== id) throw new Error(`mailbox_reply_id_mismatch:${op}`);
        return reply;
      }
    }
    await delay(10);
  }
  throw new Error(`mailbox_timeout_${op}:${timeoutMs}ms`);
}

async function waitServerExit(timeoutMs) {
  if (serverExitInfo) return serverExitInfo;
  const raced = await Promise.race([serverExitPromise, delay(timeoutMs).then(() => null)]);
  if (raced) return raced;
  try {
    server.kill();
  } catch {}
  const afterKill = await Promise.race([serverExitPromise, delay(3000).then(() => null)]);
  if (afterKill) return afterKill;
  try {
    server.kill("SIGKILL");
  } catch {}
  return serverExitInfo;
}

function revisionOf(value, previous) {
  return Number.isInteger(value) && value >= 0 ? value : previous;
}

async function handleMessage(message) {
  const { type, payload } = message;
  if (type === "welcome") {
    if (!session) {
      sendFrame({
        protocol: PROTOCOL,
        type: "session.claim",
        requestId: nextEventRequestId(),
        payload: CLAIM_PAYLOAD,
      });
    }
    return false;
  }

  if (type === "session.bind") {
    if (session) {
      sendError(message.requestId, "session_already_bound", "adapter already bound a session");
      return false;
    }
    let reply;
    try {
      reply = await mailboxCall("session_claim", CLAIM_PAYLOAD, 5000);
    } catch (err) {
      sendError(message.requestId, "session_claim_failed", err.message);
      return false;
    }
    if (!reply.ok) {
      sendError(
        message.requestId,
        safeCode(reply.error, "session_rejected"),
        typeof reply.detail === "string" && reply.detail.length > 0
          ? reply.detail.slice(0, 512)
          : "world mod rejected the session claim",
      );
      return false;
    }
    const result = reply.result;
    if (!result || result.sessionId !== message.payload.sessionId) {
      sendError(message.requestId, "invalid_mod_reply", "world mod sessionId does not match session.bind");
      return false;
    }
    session = {
      sessionId: message.payload.sessionId,
      claim: CLAIM_PAYLOAD,
      worldRevision: revisionOf(result.worldRevision, 0),
      engineVersion: result.engineVersion,
      modVersion: result.modVersion,
      worldName: result.worldName,
    };
    const catalogPayload = { catalogRevision: 1, actions: ACTIONS, limits: { ...CATALOG_LIMITS } };
    const catalogIssues = validateAdapterCatalogPublish(catalogPayload);
    if (catalogIssues.length > 0) {
      sendError(message.requestId, "catalog_invalid", JSON.stringify(catalogIssues).slice(0, 512));
      return false;
    }
    sendFrame({
      protocol: PROTOCOL,
      type: "catalog.publish",
      requestId: nextEventRequestId(),
      sessionId: session.sessionId,
      seq: 1,
      payload: catalogPayload,
    });
    catalog = { sessionId: session.sessionId, seq: 1, ...catalogPayload };
    return false;
  }

  if (type === "observation.query") {
    if (!session || message.sessionId !== session.sessionId) {
      sendError(message.requestId, "session_not_bound", "observation.query requires the bound session");
      return false;
    }
    let reply;
    try {
      reply = await mailboxCall("observation_query", { kind: payload.kind, parameters: payload.parameters }, 5000);
    } catch (err) {
      sendError(message.requestId, "observation_failed", err.message);
      return false;
    }
    if (!reply.ok) {
      sendError(
        message.requestId,
        safeCode(reply.error, "observation_failed"),
        reply.detail || "world mod rejected observation",
      );
      return false;
    }
    const result = reply.result || {};
    const revision = revisionOf(result.worldRevision, session.worldRevision);
    if (revision > session.worldRevision) session.worldRevision = revision;
    sendFrame({
      protocol: PROTOCOL,
      type: "observation.result",
      requestId: nextEventRequestId(),
      replyTo: message.requestId,
      payload: {
        queryId: payload.queryId,
        kind: payload.kind,
        worldRevision: revision,
        observedAt: new Date().toISOString(),
        data: result.data,
        ...(typeof result.rendered === "string" && result.rendered.length > 0
          ? { rendered: result.rendered.slice(0, 16384) }
          : {}),
      },
    });
    return false;
  }

  if (type === "action.execute") {
    const base = {
      actionId: payload.actionId,
      actionVersion: payload.actionVersion,
      catalogRevision: payload.catalogRevision,
      actionIdempotencyKey: payload.actionIdempotencyKey,
      ...(payload.programContext ? { programContext: payload.programContext } : {}),
    };
    if (!session || message.sessionId !== session.sessionId) {
      sendFrame({
        protocol: PROTOCOL,
        type: "action.receipt",
        requestId: nextEventRequestId(),
        replyTo: message.requestId,
        payload: {
          ...base,
          status: "rejected",
          code: "session_not_bound",
          worldRevision: session?.worldRevision ?? 0,
        },
      });
      return false;
    }
    const published = catalog?.actions?.find(
      (action) => action.id === payload.actionId && action.version === payload.actionVersion,
    );
    if (!published) {
      sendFrame({
        protocol: PROTOCOL,
        type: "action.receipt",
        requestId: nextEventRequestId(),
        replyTo: message.requestId,
        payload: {
          ...base,
          status: "rejected",
          code: "action_not_published",
          worldRevision: session.worldRevision,
        },
      });
      return false;
    }
    let reply;
    try {
      reply = await mailboxCall(
        "action_execute",
        {
          actionId: payload.actionId,
          actionVersion: payload.actionVersion,
          arguments: payload.arguments,
          actionIdempotencyKey: payload.actionIdempotencyKey,
          programContext: payload.programContext,
          deadlineMs: payload.deadlineMs,
          stopEpoch: payload.stopEpoch,
        },
        5000,
      );
    } catch (err) {
      sendError(message.requestId, "action_failed", err.message);
      return false;
    }
    if (!reply.ok) {
      sendFrame({
        protocol: PROTOCOL,
        type: "action.receipt",
        requestId: nextEventRequestId(),
        replyTo: message.requestId,
        payload: {
          ...base,
          status: "failed",
          code: safeCode(reply.error, "action_failed"),
          worldRevision: session.worldRevision,
        },
      });
      return false;
    }
    const result = reply.result || {};
    const revision = revisionOf(result.worldRevision, session.worldRevision);
    if (revision > session.worldRevision) session.worldRevision = revision;
    const status = TERMINAL_STATES.includes(result.status) ? result.status : "failed";
    sendFrame({
      protocol: PROTOCOL,
      type: "action.receipt",
      requestId: nextEventRequestId(),
      replyTo: message.requestId,
      payload: {
        ...base,
        status,
        ...(result.result !== undefined ? { result: result.result } : {}),
        ...(result.evidence !== undefined ? { evidence: result.evidence } : {}),
        ...(result.postcondition && typeof result.postcondition.satisfied === "boolean"
          ? { postcondition: { satisfied: result.postcondition.satisfied } }
          : {}),
        worldRevision: revision,
        ...(typeof result.code === "string" ? { code: safeCode(result.code, "postcondition_unsatisfied") } : {}),
      },
    });
    return false;
  }

  if (type === "speech.deliver") {
    if (!session || message.sessionId !== session.sessionId) {
      sendError(message.requestId, "session_not_bound", "speech.deliver requires the bound session");
      return false;
    }
    let reply;
    try {
      reply = await mailboxCall(
        "speech_deliver",
        {
          deliveryId: payload.deliveryId,
          text: payload.text,
          ...(payload.locale ? { locale: payload.locale } : {}),
          ...(payload.mode ? { mode: payload.mode } : {}),
        },
        5000,
      );
    } catch (err) {
      sendError(message.requestId, "speech_failed", err.message);
      return false;
    }
    if (!reply.ok) {
      sendFrame({
        protocol: PROTOCOL,
        type: "speech.delivered",
        requestId: nextEventRequestId(),
        replyTo: message.requestId,
        payload: {
          deliveryId: payload.deliveryId,
          status: "failed",
          reasonCode: safeCode(reply.error, "speech_failed"),
        },
      });
      return false;
    }
    sendFrame({
      protocol: PROTOCOL,
      type: "speech.delivered",
      requestId: nextEventRequestId(),
      replyTo: message.requestId,
      payload: {
        deliveryId: payload.deliveryId,
        status: "delivered",
        deliveredChars: Array.from(payload.text).length,
        renderedAs: "chat",
      },
    });
    return false;
  }

  if (type === "session.stop") {
    if (stopRequested) {
      sendError(message.requestId, "stop_already_requested", "stop is already in progress");
      return false;
    }
    stopRequested = true;
    let reply;
    try {
      reply = await mailboxCall("session_stop", { stopEpoch: payload.stopEpoch, reason: payload.reason }, 5000);
    } catch (err) {
      reply = { ok: false, error: "stop_mailbox_failed", detail: err.message };
    }
    const exitInfo = await waitServerExit(10000);
    const clean = Boolean(reply?.ok === true && exitInfo && exitInfo.code === 0 && exitInfo.signal === null);
    sendFrame({
      protocol: PROTOCOL,
      type: "stop.settled",
      requestId: nextEventRequestId(),
      replyTo: message.requestId,
      payload: {
        stopEpoch: payload.stopEpoch,
        status: clean ? "cancelled" : "failed",
      },
    });
    stoppedSettled = true;
    return clean;
  }

  sendError(message.requestId, "unsupported_message", `adapter does not handle ${type}`);
  return false;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let exitCode = 0;
let loopError = null;

sendHello();
try {
  for await (const line of rl) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      process.stderr.write("adapter_invalid_json_line\n");
      continue;
    }
    const validation = validateGameAdapterMessage(message);
    if (!validation.ok) {
      const replyTo = message && typeof message.requestId === "string" ? message.requestId : null;
      if (replyTo) sendError(replyTo, "invalid_message", validation.reasons.join(","));
      else process.stderr.write("adapter_invalid_message_without_request_id\n");
      continue;
    }
    const cleanStop = await handleMessage(message);
    if (message.type === "session.stop") {
      exitCode = cleanStop ? 0 : 1;
      break;
    }
  }
} catch (err) {
  loopError = err && err.message ? err.message : String(err);
  process.stderr.write(`adapter_error:${loopError}\n`);
  exitCode = 1;
} finally {
  if (!serverExitInfo) {
    try {
      server.kill();
    } catch {}
    await Promise.race([serverExitPromise, delay(3000)]);
  }
  writeRuntime({
    exitCode,
    loopError,
    catalogRevision: catalog?.catalogRevision ?? null,
    session: session
      ? {
          sessionId: session.sessionId,
          worldRevision: session.worldRevision,
          engineVersion: session.engineVersion,
          modVersion: session.modVersion,
          worldName: session.worldName,
        }
      : null,
  });
}

process.exit(exitCode);

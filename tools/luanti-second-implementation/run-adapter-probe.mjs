import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import { LIMITS, PROBE_INTEGRATION_ID, PROBE_MOD_VERSION, SUPPORTED_CAPABILITIES } from "./probe-descriptors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const workRoot = path.join(repoRoot, ".tmp", "luanti-second-implementation");
const CONTRACT_PATH =
  process.env.GAMEBUDDY_CONTRACT_INDEX ?? path.join(repoRoot, "host/dist-test/game-adapter-contract/index.js");
if (!existsSync(CONTRACT_PATH)) {
  process.stderr.write(`contract_module_missing:${CONTRACT_PATH}\n`);
  process.exit(1);
}
const contract = await import(pathToFileURL(CONTRACT_PATH).href);
const {
  validateGameAdapterMessage,
  validateAdapterCatalogPublish,
  validateAdapterObservationKinds,
  GAME_ADAPTER_PROTOCOL,
  GAME_ADAPTER_PROTOCOL_VERSION,
  terminalExecutionStatesCovered,
} = contract;

const variantArg =
  process.argv.find((arg) => arg.startsWith("--variant="))?.split("=")[1] ??
  (process.argv.includes("--client") ? "client" : "headless");
const variant = variantArg === "client" ? "client" : "headless";
const withClient = variant === "client";

const LUANTI_ROOT = process.env.GAMEBUDDY_LUANTI_ROOT ?? path.join(workRoot, "luanti-5.18.1/luanti-5.18.1-win64");
const LUANTI_EXE = process.env.GAMEBUDDY_LUANTI_EXE ?? path.join(LUANTI_ROOT, "bin/luanti.exe");
const WORLD_DIR = process.env.GAMEBUDDY_WORLD ?? path.join(workRoot, "world");
const CHANNEL_DIR = path.join(WORLD_DIR, "gb_channel");
const STATE_DIR = path.join(CHANNEL_DIR, "state");
const EVIDENCE_DIR = process.env.GAMEBUDDY_EVIDENCE_DIR ?? path.join(workRoot, "evidence");
const EVIDENCE_PATH = path.join(EVIDENCE_DIR, `adapter-probe-${variant}.json`);
const TRANSCRIPT_PATH = path.join(EVIDENCE_DIR, `transcript-${variant}.ndjson`);
const SERVER_LOG = path.join(EVIDENCE_DIR, `server-${variant}.log`);
const CLIENT_LOG = path.join(EVIDENCE_DIR, `client-${variant}.log`);
const MAILBOX_LOG = path.join(EVIDENCE_DIR, `mailbox-${variant}.jsonl`);
const RUNTIME_EVIDENCE = path.join(EVIDENCE_DIR, `adapter-runtime-${variant}.json`);
const ADAPTER_PATH = path.join(here, "adapter/adapter.mjs");
const PORT = process.env.GAMEBUDDY_PORT ?? (withClient ? "31338" : "31337");
const EXPECTED_ENGINE_VERSION = "5.18.1";

mkdirSync(path.join(WORLD_DIR, "worldmods"), { recursive: true });
if (!existsSync(path.join(WORLD_DIR, "world.mt"))) {
  writeFileSync(
    path.join(WORLD_DIR, "world.mt"),
    "gameid = minetest_game\nbackend = sqlite3\nplayer_backend = files\nauth_backend = files\n",
    "utf8",
  );
}
const installedMod = path.join(WORLD_DIR, "worldmods", "gamebuddy_probe");
if (!existsSync(installedMod)) {
  cpSync(path.join(here, "worldmods", "gamebuddy_probe"), installedMod, { recursive: true });
}
mkdirSync(EVIDENCE_DIR, { recursive: true });
for (const file of [TRANSCRIPT_PATH, SERVER_LOG, CLIENT_LOG, MAILBOX_LOG, RUNTIME_EVIDENCE]) {
  rmSync(file, { force: true });
}
writeFileSync(TRANSCRIPT_PATH, "", "utf8");

const evidence = {
  probe: "luanti-game-adapter-contract-minimal-probe",
  variant,
  startedAt: new Date().toISOString(),
  paths: {
    probeDir: here,
    workRoot,
    adapter: ADAPTER_PATH,
    descriptors: path.join(here, "probe-descriptors.mjs"),
    contractModule: CONTRACT_PATH,
    luantiRoot: LUANTI_ROOT,
    luantiExe: LUANTI_EXE,
    worldDir: WORLD_DIR,
    channelDir: CHANNEL_DIR,
    serverLog: SERVER_LOG,
    clientLog: withClient ? CLIENT_LOG : null,
    mailboxLog: MAILBOX_LOG,
    runtimeEvidence: RUNTIME_EVIDENCE,
    transcript: TRANSCRIPT_PATH,
    evidenceJson: EVIDENCE_PATH,
  },
  versions: {
    node: process.version,
    adapterProtocol: GAME_ADAPTER_PROTOCOL,
    adapterProtocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
    expectedEngineVersion: EXPECTED_ENGINE_VERSION,
    probeModVersion: PROBE_MOD_VERSION,
    terminalStates: terminalExecutionStatesCovered(),
  },
  checks: [],
  timingsMs: {},
  protocolFrames: { sent: [], received: [] },
  hostRequests: {},
  welcome: null,
  sessionBind: null,
  observations: {},
  receipts: {},
  speech: null,
  stop: null,
  player: withClient ? {} : null,
  mailbox: null,
  processes: {},
  runtime: null,
  serverLog: null,
  adapterStderrTail: null,
  cleanup: [],
  residual: null,
  notProven: [
    "Minimal contract probe only; no production game adapter, SDK, auth, install, settings, presentation, or full contract suite is claimed.",
    "Deep validation of declared action result schemas against actual result payloads is not implemented by protocol.ts.",
    "deadlineMs and stopEpoch are transported and echoed but not enforced by the probe mod; actionIdempotencyKey is echoed, not deduplicated.",
    "Speech delivery evidence is the mod-side core.chat_send_all call plus connected recipient count/names; client-side displayed chat text was not captured.",
    "World revision is persisted only inside the per-run probe channel, which the adapter wipes at startup; cross-restart revision continuity is not claimed.",
  ],
  ok: false,
};

const checks = evidence.checks;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function transcript(entry) {
  writeFileSync(TRANSCRIPT_PATH, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", {
    flag: "a",
  });
}

function assertCheck(name, condition, detail) {
  const pass = Boolean(condition);
  checks.push({ name, pass, detail: detail === undefined ? null : detail });
  if (!pass) {
    throw new Error(`check_failed:${name}:${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }
}

function readIfExists(filePath) {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function readJsonIfExists(filePath) {
  const raw = readIfExists(filePath);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === "EPERM");
  }
}

function queryCommandLine(pid) {
  try {
    const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}"; if ($p) { $p.CommandLine }`;
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: 8000,
    }).trim();
  } catch (err) {
    return `query_failed:${err ? err.message : String(err)}`;
  }
}

function sameCapabilities(a, b) {
  if (!a || typeof a !== "object" || !b || typeof b !== "object") return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return JSON.stringify(ka) === JSON.stringify(kb) && ka.every((key) => a[key] === b[key]);
}

const adapterEnv = {
  ...process.env,
  GAMEBUDDY_LUANTI_ROOT: LUANTI_ROOT,
  GAMEBUDDY_LUANTI_EXE: LUANTI_EXE,
  GAMEBUDDY_WORLD: WORLD_DIR,
  GAMEBUDDY_PORT: PORT,
  GAMEBUDDY_LOG: SERVER_LOG,
  GAMEBUDDY_RUNTIME_EVIDENCE: RUNTIME_EVIDENCE,
  GAMEBUDDY_MAILBOX_LOG: MAILBOX_LOG,
  GAMEBUDDY_CONTRACT_INDEX: CONTRACT_PATH,
  GAMEBUDDY_RUN_ID: variant,
};

const adapter = spawn(process.execPath, [ADAPTER_PATH], {
  cwd: here,
  env: adapterEnv,
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});
const adapterProcessInfo = { pid: adapter.pid ?? null, code: null, signal: null };
evidence.processes.adapter = adapterProcessInfo;
let adapterStderr = "";
let adapterExitResolved = false;
const adapterExitPromise = new Promise((resolve) => {
  adapter.once("exit", (code, signal) => {
    adapterExitResolved = true;
    adapterProcessInfo.code = code;
    adapterProcessInfo.signal = signal;
    settleWaiters(`adapter_exited:code=${code},signal=${signal}`);
    resolve({ code, signal });
  });
});
adapter.once("error", (err) => {
  adapterStderr += `\nadapter_spawn_error:${err.message}`;
});

const waiters = new Set();
function waitForFrame(predicate, label, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const entry = { predicate, label, resolve, reject, timer: null };
    entry.timer = setTimeout(() => {
      waiters.delete(entry);
      reject(new Error(`timeout_waiting_frame:${label}`));
    }, timeoutMs);
    waiters.add(entry);
  });
}

function settleWaiters(reason) {
  for (const waiter of [...waiters]) {
    clearTimeout(waiter.timer);
    waiters.delete(waiter);
    waiter.reject(new Error(reason));
  }
}

const invalidFrames = [];
adapter.stderr.on("data", (chunk) => {
  adapterStderr = (adapterStderr + chunk.toString("utf8")).slice(-16384);
});
readline.createInterface({ input: adapter.stdout, crlfDelay: Infinity }).on("line", (line) => {
  if (!line.trim()) return;
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    invalidFrames.push({ reason: "json_parse", line: line.slice(0, 500) });
    settleWaiters("adapter_invalid_json_line");
    return;
  }
  const validation = validateGameAdapterMessage(frame);
  if (!validation.ok) {
    invalidFrames.push({ reason: "schema_invalid", reasons: validation.reasons, line: line.slice(0, 1000) });
    settleWaiters("adapter_invalid_protocol_frame");
    return;
  }
  evidence.protocolFrames.received.push(frame);
  transcript({ direction: "adapter->host", frame });
  for (const waiter of [...waiters]) {
    if (waiter.predicate(frame)) {
      clearTimeout(waiter.timer);
      waiters.delete(waiter);
      waiter.resolve(frame);
    }
  }
});

function sendHost(message) {
  const validation = validateGameAdapterMessage(message);
  if (!validation.ok) {
    throw new Error(`invalid_outgoing_host_frame:${JSON.stringify(validation.reasons)}`);
  }
  evidence.protocolFrames.sent.push(message);
  transcript({ direction: "host->adapter", frame: message });
  adapter.stdin.write(JSON.stringify(message) + "\n");
  return performance.now();
}

async function requestHost(message, expectedTypes, timeoutMs = 10000) {
  const waiter = waitForFrame(
    (frame) => frame.replyTo === message.requestId && (expectedTypes.includes(frame.type) || frame.type === "error"),
    `${message.type}->${expectedTypes.join("|")}`,
    timeoutMs,
  );
  const sentAt = performance.now();
  sendHost(message);
  const reply = await waiter;
  return { reply, ms: Number((performance.now() - sentAt).toFixed(2)) };
}

let client = null;
let clientProcessInfo = null;
let clientExitPromise = null;
let clientStderr = "";
let clientExited = false;

async function waitForJsonFile(filePath, timeoutMs) {
  const start = performance.now();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (withClient && clientExited) {
      throw new Error(
        `client_exited_before_${path.basename(filePath)}:code=${clientProcessInfo?.code},signal=${clientProcessInfo?.signal},stderr=${clientStderr.slice(-500)}`,
      );
    }
    if (existsSync(filePath)) {
      const raw = readFileSync(filePath, "utf8");
      try {
        return { value: JSON.parse(raw), ms: Number((performance.now() - start).toFixed(2)) };
      } catch {}
    }
    await delay(25);
  }
  throw new Error(`timeout_waiting_${path.basename(filePath)}:${timeoutMs}ms`);
}

async function startClient() {
  rmSync(CLIENT_LOG, { force: true });
  const startedAt = performance.now();
  client = spawn(
    LUANTI_EXE,
    [
      "--go",
      "--address",
      "127.0.0.1",
      "--port",
      PORT,
      "--name",
      "probe_player",
      "--password",
      "probe_pass",
      "--logfile",
      CLIENT_LOG,
      "--color",
      "never",
    ],
    {
      cwd: LUANTI_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
    },
  );
  clientProcessInfo = { pid: client.pid ?? null, code: null, signal: null };
  evidence.processes.client = clientProcessInfo;
  client.stdout.on("data", () => {});
  client.stderr.on("data", (chunk) => {
    clientStderr = (clientStderr + chunk.toString("utf8")).slice(-8192);
  });
  clientExitPromise = new Promise((resolve) => {
    client.once("exit", (code, signal) => {
      clientExited = true;
      clientProcessInfo.code = code;
      clientProcessInfo.signal = signal;
      resolve({ code, signal });
    });
  });
  client.once("error", (err) => {
    clientStderr += `\nclient_spawn_error:${err.message}`;
  });
  const joined = await waitForJsonFile(path.join(STATE_DIR, "player_joined.json"), 25000);
  const formspec = await waitForJsonFile(path.join(STATE_DIR, "formspec_shown.json"), 5000).catch((err) => ({
    value: null,
    error: err.message,
    ms: null,
  }));
  evidence.player = {
    joinMs: Number((performance.now() - startedAt).toFixed(2)),
    joined: joined.value,
    formspecShown: formspec.value ?? null,
    formspecWaitError: formspec.error ?? null,
    formspecFields: readJsonIfExists(path.join(STATE_DIR, "formspec_fields.json")),
    clientStderrTail: clientStderr.slice(-2000),
  };
  assertCheck(
    "player_joined_real_client",
    joined.value &&
      typeof joined.value.player === "string" &&
      joined.value.player.length > 0 &&
      joined.value.connected >= 1,
    joined.value,
  );
  assertCheck(
    "formspec_shown_to_player",
    formspec.value &&
      formspec.value.player === joined.value.player &&
      formspec.value.formname === "gamebuddy_probe:confirm" &&
      typeof formspec.value.formspec === "string" &&
      formspec.value.formspec.includes("confirm"),
    formspec.value ?? formspec.error,
  );
}

async function terminateClient() {
  if (!client) return;
  if (clientExited || clientProcessInfo.code !== null || clientProcessInfo.signal !== null) return;
  try {
    client.kill();
  } catch {}
  await Promise.race([clientExitPromise, delay(3000)]);
  if (!clientExited) {
    try {
      client.kill("SIGKILL");
    } catch {}
    await Promise.race([clientExitPromise, delay(2000)]);
  }
}

function readMailbox() {
  const raw = readIfExists(MAILBOX_LOG) ?? "";
  const entries = raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { parseError: line.slice(0, 200) };
      }
    });
  const requests = entries.filter((e) => e.direction === "request");
  const replies = entries.filter((e) => e.direction === "reply");
  const replyFor = (op) => replies.find((e) => e.op === op)?.reply ?? null;
  return {
    logPath: MAILBOX_LOG,
    entryCount: entries.length,
    requestCount: requests.length,
    replyCount: replies.length,
    claim: replyFor("session_claim"),
    observations: replies.filter((e) => e.op === "observation_query").map((e) => e.reply),
    actions: replies.filter((e) => e.op === "action_execute").map((e) => e.reply),
    speech: replyFor("speech_deliver"),
    stop: replyFor("session_stop"),
  };
}

function summarizeLog(filePath, highlightPattern) {
  const raw = readIfExists(filePath);
  if (raw === null) return { path: filePath, exists: false };
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  return {
    path: filePath,
    exists: true,
    bytes: Buffer.byteLength(raw),
    lineCount: lines.length,
    highlights: lines.filter((line) => highlightPattern.test(line)).slice(-30),
    tail: lines.slice(-25),
  };
}

let failure = null;
let runtime = null;

try {
  const helloStart = performance.now();
  const hello = await waitForFrame((frame) => frame.type === "hello", "adapter hello", 25000);
  evidence.adapterHello = hello;
  evidence.timingsMs.adapterSpawnToHello = Number((performance.now() - helloStart).toFixed(2));
  assertCheck("hello_received", hello.type === "hello" && hello.payload.adapterId === PROBE_INTEGRATION_ID, {
    type: hello.type,
    adapterId: hello.payload.adapterId,
  });
  assertCheck(
    "hello_protocol_version",
    hello.payload.protocolVersion === GAME_ADAPTER_PROTOCOL_VERSION,
    hello.payload.protocolVersion,
  );
  assertCheck(
    "hello_capabilities_match_declared",
    sameCapabilities(hello.payload.capabilities, SUPPORTED_CAPABILITIES),
    hello.payload.capabilities,
  );
  const obsIssues = validateAdapterObservationKinds(hello.payload.observationKinds);
  assertCheck("hello_observation_kinds_schema_valid", obsIssues.length === 0, obsIssues);
  assertCheck(
    "hello_observation_kind_declared",
    hello.payload.observationKinds.some((entry) => entry.kind === "world_node"),
    hello.payload.observationKinds.map((entry) => entry.kind),
  );
  const welcome = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "welcome",
    requestId: "evt_host_welcome_1",
    replyTo: hello.requestId,
    payload: {
      adapterId: hello.payload.adapterId,
      negotiatedCapabilities: { ...SUPPORTED_CAPABILITIES },
      limits: { ...LIMITS },
    },
  };
  const claimPromise = waitForFrame((frame) => frame.type === "session.claim", "adapter claim", 25000);
  sendHost(welcome);
  evidence.welcome = welcome;
  evidence.timingsMs.helloToWelcome = Number((performance.now() - helloStart).toFixed(2));

  if (withClient) {
    await startClient();
  }

  const claim = await claimPromise;
  evidence.sessionClaim = claim;
  assertCheck(
    "session_claim_bound",
    claim.payload.integrationId === PROBE_INTEGRATION_ID &&
      claim.payload.gameVersion === EXPECTED_ENGINE_VERSION &&
      claim.payload.modVersion === PROBE_MOD_VERSION,
    claim.payload,
  );
  const sessionId = `ses_${PROBE_INTEGRATION_ID}_1`;
  const sessionBind = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "session.bind",
    requestId: "evt_host_bind_1",
    replyTo: claim.requestId,
    payload: { sessionId },
  };
  sendHost(sessionBind);
  evidence.sessionBind = sessionBind;

  const catalogPublish = await waitForFrame((frame) => frame.type === "catalog.publish", "adapter catalog", 25000);
  const catalogIssues = validateAdapterCatalogPublish(catalogPublish.payload);
  assertCheck("catalog_payload_schema_valid", catalogIssues.length === 0, catalogIssues);
  evidence.hostRequests.catalogPublish = catalogPublish;
  evidence.timingsMs.catalogPublishSentAtMs = Number((performance.now() - helloStart).toFixed(2));

  const candidates = [
    { x: 1, y: 24, z: 1 },
    { x: -1, y: 24, z: 1 },
    { x: 2, y: 24, z: 2 },
    { x: 1, y: 24, z: -1 },
    { x: -1, y: 24, z: -1 },
  ];
  let chosen = null;
  let preObservation = null;
  const candidateResults = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const pos = candidates[index];
    const query = {
      protocol: GAME_ADAPTER_PROTOCOL,
      type: "observation.query",
      requestId: `req_obs_pre_${index + 1}`,
      sessionId,
      payload: {
        queryId: `q_pre_${index + 1}`,
        kind: "world_node",
        parameters: { x: pos.x, y: pos.y, z: pos.z },
      },
    };
    const { reply, ms } = await requestHost(query, ["observation.result"], 10000);
    evidence.hostRequests[`observationPre${index + 1}`] = query;
    evidence.observations[`pre_${index + 1}`] = reply;
    candidateResults.push({ pos, reply, ms });
    assertCheck(
      `observation_pre_${index + 1}_result_frame`,
      reply.type === "observation.result" && reply.replyTo === query.requestId,
      reply,
    );
    const data = reply.payload.data;
    if (
      data &&
      typeof data.name === "string" &&
      data.name !== "ignore" &&
      data.name !== "default:stone" &&
      data.registered === true
    ) {
      chosen = { index: index + 1, pos, query, reply, ms };
      preObservation = reply;
      break;
    }
  }
  assertCheck(
    "observation_pre_found_mutable_real_node",
    chosen !== null && preObservation !== null,
    candidateResults.map((entry) => ({ pos: entry.pos, data: entry.reply.payload?.data })),
  );
  evidence.timingsMs.preObservation = chosen.ms;
  evidence.observations.chosenPre = preObservation;
  const preData = preObservation.payload.data;
  assertCheck(
    "observation_pre_real_node_data",
    typeof preData.name === "string" &&
      preData.name.length > 0 &&
      preData.name !== "ignore" &&
      preData.position.x === chosen.pos.x &&
      preData.position.y === chosen.pos.y &&
      preData.position.z === chosen.pos.z &&
      preData.registered === true &&
      typeof preData.walkable === "boolean" &&
      typeof preData.buildable_to === "boolean" &&
      typeof preData.drawtype === "string" &&
      Number.isInteger(preData.param1) &&
      Number.isInteger(preData.param2) &&
      Number.isInteger(preData.stone_group),
    preData,
  );
  assertCheck(
    "observation_pre_query_and_revision",
    preObservation.payload.queryId === `q_pre_${chosen.index}` &&
      preObservation.payload.kind === "world_node" &&
      Number.isInteger(preObservation.payload.worldRevision) &&
      preObservation.payload.worldRevision >= 0 &&
      typeof preObservation.payload.observedAt === "string" &&
      preObservation.payload.observedAt.endsWith("Z"),
    {
      queryId: preObservation.payload.queryId,
      kind: preObservation.payload.kind,
      worldRevision: preObservation.payload.worldRevision,
      observedAt: preObservation.payload.observedAt,
    },
  );
  const preRevision = preObservation.payload.worldRevision;

  const placeAction = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "action.execute",
    requestId: "req_action_place_1",
    sessionId,
    payload: {
      actionId: "place_node",
      actionVersion: 1,
      catalogRevision: 1,
      arguments: { x: chosen.pos.x, y: chosen.pos.y, z: chosen.pos.z, node: "default:stone" },
      actionIdempotencyKey: `act_place_${variant}_1`,
      programContext: { programId: "probe_program", nodeId: "place_node" },
      deadlineMs: 2000,
      stopEpoch: 0,
    },
  };
  const { reply: placeReceipt, ms: placeMs } = await requestHost(placeAction, ["action.receipt"], 10000);
  evidence.hostRequests.actionPlace = placeAction;
  evidence.receipts.place = placeReceipt;
  evidence.timingsMs.actionPlace = placeMs;
  const placePayload = placeReceipt.payload;
  assertCheck(
    "action_place_receipt_succeeded",
    placeReceipt.type === "action.receipt" &&
      placeReceipt.replyTo === placeAction.requestId &&
      placePayload.actionId === "place_node" &&
      placePayload.actionVersion === 1 &&
      placePayload.actionIdempotencyKey === placeAction.payload.actionIdempotencyKey &&
      placePayload.programContext?.programId === "probe_program" &&
      placePayload.programContext?.nodeId === "place_node" &&
      placePayload.status === "succeeded" &&
      placePayload.postcondition?.satisfied === true &&
      placePayload.result?.before === preData.name &&
      placePayload.result?.after === "default:stone" &&
      placePayload.result?.changed === true &&
      placePayload.evidence?.nativeEvent === "set_node" &&
      placePayload.evidence?.returned === true &&
      placePayload.worldRevision > preRevision &&
      placePayload.code === undefined,
    placePayload,
  );
  const placeRevision = placePayload.worldRevision;

  const postQuery = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "observation.query",
    requestId: "req_obs_post_1",
    sessionId,
    payload: {
      queryId: "q_post_1",
      kind: "world_node",
      parameters: { x: chosen.pos.x, y: chosen.pos.y, z: chosen.pos.z },
    },
  };
  const { reply: postObservation, ms: postObsMs } = await requestHost(postQuery, ["observation.result"], 10000);
  evidence.hostRequests.observationPost = postQuery;
  evidence.observations.post = postObservation;
  evidence.timingsMs.postObservation = postObsMs;
  assertCheck(
    "observation_post_confirms_mutation",
    postObservation.type === "observation.result" &&
      postObservation.replyTo === postQuery.requestId &&
      postObservation.payload.queryId === "q_post_1" &&
      postObservation.payload.data?.name === "default:stone" &&
      postObservation.payload.worldRevision === placeRevision &&
      postObservation.payload.data?.position.x === chosen.pos.x &&
      postObservation.payload.data?.position.y === chosen.pos.y &&
      postObservation.payload.data?.position.z === chosen.pos.z &&
      postObservation.payload.data?.registered === true,
    { payload: postObservation.payload, placeRevision },
  );

  const moveAction = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "action.execute",
    requestId: "req_action_move_1",
    sessionId,
    payload: {
      actionId: "move_entity",
      actionVersion: 1,
      catalogRevision: 1,
      arguments: {
        from: { x: 0, y: 22, z: 0 },
        to: { x: 1, y: 22, z: 0 },
      },
      actionIdempotencyKey: `act_move_${variant}_1`,
      programContext: { programId: "probe_program", nodeId: "move_entity" },
      deadlineMs: 2000,
      stopEpoch: 0,
    },
  };
  const { reply: moveReceipt, ms: moveMs } = await requestHost(moveAction, ["action.receipt"], 10000);
  evidence.hostRequests.actionMove = moveAction;
  evidence.receipts.move = moveReceipt;
  evidence.timingsMs.actionMoveEntity = moveMs;
  const movePayload = moveReceipt.payload;
  const actualPos = movePayload.result?.actual;
  assertCheck(
    "action_move_entity_receipt_succeeded",
    moveReceipt.type === "action.receipt" &&
      moveReceipt.replyTo === moveAction.requestId &&
      movePayload.actionId === "move_entity" &&
      movePayload.actionVersion === 1 &&
      movePayload.actionIdempotencyKey === moveAction.payload.actionIdempotencyKey &&
      movePayload.status === "succeeded" &&
      movePayload.postcondition?.satisfied === true &&
      movePayload.evidence?.nativeEvent === "entity_set_pos" &&
      movePayload.result?.entityName === "gamebuddy_probe:actor" &&
      actualPos &&
      Math.abs(actualPos.x - 1) < 0.001 &&
      Math.abs(actualPos.y - 22) < 0.001 &&
      Math.abs(actualPos.z - 0) < 0.001 &&
      movePayload.worldRevision > placeRevision &&
      movePayload.code === undefined,
    movePayload,
  );

  const speechText = "Hello from the GameBuddy Luanti contract probe.";
  const speech = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "speech.deliver",
    requestId: "req_speech_1",
    sessionId,
    payload: {
      deliveryId: "delivery_probe_1",
      text: speechText,
      locale: "en",
      mode: "chat",
    },
  };
  const { reply: speechDelivered, ms: speechMs } = await requestHost(speech, ["speech.delivered"], 10000);
  evidence.hostRequests.speech = speech;
  evidence.speech = speechDelivered;
  evidence.timingsMs.speechDeliver = speechMs;
  assertCheck(
    "speech_delivered_frame",
    speechDelivered.type === "speech.delivered" &&
      speechDelivered.replyTo === speech.requestId &&
      speechDelivered.payload.deliveryId === "delivery_probe_1" &&
      speechDelivered.payload.status === "delivered" &&
      speechDelivered.payload.deliveredChars === Array.from(speechText).length &&
      speechDelivered.payload.renderedAs === "chat",
    speechDelivered,
  );

  const stop = {
    protocol: GAME_ADAPTER_PROTOCOL,
    type: "session.stop",
    requestId: "req_stop_1",
    payload: { stopEpoch: 1, reason: "probe complete" },
  };
  const { reply: stopSettled, ms: stopMs } = await requestHost(stop, ["stop.settled"], 15000);
  evidence.hostRequests.stop = stop;
  evidence.stop = stopSettled;
  evidence.timingsMs.sessionStop = stopMs;
  assertCheck(
    "stop_settled_cleanly",
    stopSettled.type === "stop.settled" &&
      stopSettled.replyTo === stop.requestId &&
      stopSettled.payload.stopEpoch === 1 &&
      stopSettled.payload.status === "cancelled",
    stopSettled,
  );

  const adapterExit = await Promise.race([adapterExitPromise, delay(10000).then(() => ({ timeout: true }))]);
  assertCheck(
    "adapter_exited_zero_after_stop",
    adapterExit && adapterExit.timeout !== true && adapterExit.code === 0,
    adapterExit,
  );

  await delay(300);
  if (withClient) {
    await terminateClient();
  }

  runtime = readJsonIfExists(RUNTIME_EVIDENCE);
  evidence.runtime = runtime;
  assertCheck(
    "server_exited_zero",
    runtime && runtime.serverExit && runtime.serverExit.code === 0 && runtime.serverExit.signal === null,
    runtime ? runtime.serverExit : "runtime_evidence_missing",
  );
  assertCheck(
    "runtime_stop_and_mailbox_consistent",
    runtime && runtime.stoppedSettled === true && runtime.mailboxCalls >= 5,
    runtime ? { stoppedSettled: runtime.stoppedSettled, mailboxCalls: runtime.mailboxCalls } : null,
  );

  const mailbox = readMailbox();
  evidence.mailbox = mailbox;
  assertCheck(
    "mailbox_all_replies_ok",
    mailbox.replyCount >= 5 && mailbox.requestCount === mailbox.replyCount && mailbox.claim?.ok === true,
    {
      requestCount: mailbox.requestCount,
      replyCount: mailbox.replyCount,
      claimOk: mailbox.claim?.ok ?? null,
    },
  );
  if (withClient) {
    assertCheck(
      "speech_delivered_to_real_connected_player",
      mailbox.speech?.ok === true &&
        mailbox.speech?.result?.recipientCount >= 1 &&
        String(mailbox.speech?.result?.recipients ?? "").includes("probe_player"),
      mailbox.speech?.result ?? null,
    );
  } else {
    assertCheck(
      "speech_chat_call_ran_headless",
      mailbox.speech?.ok === true &&
        mailbox.speech?.result?.accepted === true &&
        mailbox.speech?.result?.chatFunction === "core.chat_send_all" &&
        mailbox.speech?.result?.recipientCount === 0,
      mailbox.speech?.result ?? null,
    );
  }

  const serverLog = summarizeLog(SERVER_LOG, /Server for gameid|Shutting down|joins game|CHAT|listening|ERROR/i);
  evidence.serverLog = serverLog;
  assertCheck(
    "server_log_shows_listening_and_shutdown",
    serverLog.exists &&
      serverLog.highlights.some((line) => /Server for gameid/.test(line)) &&
      serverLog.highlights.some((line) => /Shutting down/.test(line)),
    serverLog.highlights.slice(-10),
  );

  if (withClient) {
    const clientLog = summarizeLog(CLIENT_LOG, /Connected|ERROR|joins game|timeout/i);
    evidence.clientLog = clientLog;
    evidence.player.clientLog = clientLog;
    assertCheck(
      "client_log_connected",
      clientLog.exists && clientLog.highlights.some((line) => /Connected/.test(line)),
      clientLog.highlights.slice(-10),
    );
    if (!evidence.player.formspecFields) {
      evidence.notProven.push(
        "Formspec confirmation button was exposed and shown to a real joined client, but no button press was UI-automated; register_on_player_receive_fields handler exists but formspec_fields.json was not produced.",
      );
    }
  }

  assertCheck("no_invalid_protocol_frames", invalidFrames.length === 0, invalidFrames);
  evidence.adapterStderrTail = adapterStderr.slice(-4000);
  assertCheck(
    "adapter_stderr_has_no_errors",
    !/adapter_error|adapter_startup_failed|Error:/.test(adapterStderr),
    adapterStderr.slice(-2000),
  );
} catch (err) {
  failure = err && err.message ? err.message : String(err);
} finally {
  try {
    if (withClient) await terminateClient();
    if (!adapterExitResolved) {
      try {
        adapter.stdin.end();
      } catch {}
      await Promise.race([adapterExitPromise, delay(1500)]);
      if (!adapterExitResolved) {
        evidence.cleanup.push({ step: "kill_adapter", pid: adapter.pid });
        try {
          adapter.kill();
        } catch {}
        await Promise.race([adapterExitPromise, delay(3000)]);
      }
    }
    runtime = runtime ?? readJsonIfExists(RUNTIME_EVIDENCE);
    const serverPid = runtime?.serverPid;
    if (Number.isInteger(serverPid) && isPidAlive(serverPid)) {
      const commandLine = queryCommandLine(serverPid);
      const owned = commandLine.includes(WORLD_DIR) || commandLine.includes("luanti.exe");
      evidence.cleanup.push({
        step: "terminate_owned_server",
        pid: serverPid,
        commandLine: commandLine.slice(0, 500),
        owned,
      });
      if (owned) {
        try {
          execFileSync(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `Stop-Process -Id ${serverPid} -Force -ErrorAction SilentlyContinue`,
            ],
            { timeout: 8000 },
          );
        } catch {}
        try {
          adapter.kill();
        } catch {}
      }
    }
    await delay(300);
    const pidsToCheck = [
      { name: "adapter", pid: adapter.pid ?? null },
      { name: "server", pid: runtime?.serverPid ?? null },
      { name: "client", pid: client?.pid ?? null },
    ];
    const alive = pidsToCheck
      .filter((entry) => Number.isInteger(entry.pid))
      .map((entry) => ({ ...entry, alive: isPidAlive(entry.pid) }));
    evidence.residual = { checked: alive, anyAlive: alive.some((entry) => entry.alive) };
    if (!evidence.residual.anyAlive) {
      checks.push({ name: "no_residual_luanti_process", pass: true, detail: alive });
    } else {
      checks.push({ name: "no_residual_luanti_process", pass: false, detail: alive });
      if (!failure) failure = `residual_process_alive:${JSON.stringify(alive)}`;
    }
    evidence.adapterStderrTail = adapterStderr.slice(-4000);
    evidence.invalidFrames = invalidFrames;
    evidence.failure = failure;
    evidence.finishedAt = new Date().toISOString();
    evidence.ok = failure === null && checks.every((check) => check.pass) && !evidence.residual.anyAlive;
    writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + "\n", "utf8");
    const summary = {
      ok: evidence.ok,
      variant,
      failure,
      evidencePath: EVIDENCE_PATH,
      transcriptPath: TRANSCRIPT_PATH,
      checks: {
        total: checks.length,
        passed: checks.filter((check) => check.pass).length,
        failed: checks.filter((check) => !check.pass).map((check) => check.name),
      },
      timingsMs: evidence.timingsMs,
      residual: evidence.residual,
    };
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    process.exitCode = evidence.ok ? 0 : 1;
  } catch (finallyErr) {
    const message = `finalize_failed:${finallyErr && finallyErr.message ? finallyErr.message : String(finallyErr)}`;
    evidence.failure = failure ?? message;
    evidence.finishedAt = new Date().toISOString();
    evidence.ok = false;
    try {
      writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + "\n", "utf8");
    } catch {}
    process.stdout.write(
      JSON.stringify({ ok: false, variant, failure: evidence.failure, evidencePath: EVIDENCE_PATH }) + "\n",
    );
    process.exitCode = 1;
  }
}

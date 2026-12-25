import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createGateCSchemaValidator, SCHEMA_ARTIFACT_PATH } from "./gate-c-schema.mjs";
import {
  ACTIONS,
  CATALOG_LIMITS,
  CLAIM_TUPLE,
  EXPECTED_ENGINE_VERSION,
  OBSERVATION_KINDS,
  PROBE_ADAPTER_VERSION,
  PROBE_INTEGRATION_ID,
  SUPPORTED_CAPABILITIES,
} from "./probe-descriptors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const workRoot = path.join(repoRoot, ".tmp", "luanti-second-implementation", "host-probe");
const WORLD_DIR = path.join(workRoot, "world");
const CHANNEL_DIR = path.join(WORLD_DIR, "gb_channel");
const STATE_DIR = path.join(CHANNEL_DIR, "state");
const EVIDENCE_DIR = path.join(workRoot, "evidence");
const EVIDENCE_PATH = path.join(EVIDENCE_DIR, "host-probe-adapter-path.json");
const GATE_C_EVIDENCE_PATH = path.join(EVIDENCE_DIR, "gate-c-ajv.json");
const TRANSCRIPT_PATH = path.join(CHANNEL_DIR, "transcript.ndjson");
const SERVER_LOG = path.join(EVIDENCE_DIR, "server.log");
const RUNTIME_FILE = path.join(EVIDENCE_DIR, "adapter-runtime.json");
const CONFIG_PATH = path.join(CHANNEL_DIR, "config.json");
const INBOX_PATH = path.join(CHANNEL_DIR, "inbox.ndjson");
const LUA_RUNTIME_PATH = path.join(STATE_DIR, "lua-adapter.json");
const BRIDGE_SCRIPT = path.join(here, "bridge/stdio-file-bridge.ps1");
const ADAPTER_MOD_SOURCE = path.join(here, "worldmods/gamebuddy_lua_adapter");
const ADAPTER_MOD_TARGET = path.join(WORLD_DIR, "worldmods/gamebuddy_lua_adapter");
const CONTRACT_INDEX =
  process.env.GAMEBUDDY_CONTRACT_INDEX ?? path.join(repoRoot, "host/dist-test/game-adapter-contract/index.js");
const ADAPTER_PROCESS_MODULE =
  process.env.GAMEBUDDY_ADAPTER_PROCESS_MODULE ??
  path.join(repoRoot, "host/dist-test/game-adapter-host/adapter-process.js");
const ADAPTER_INTEGRATION_MODULE =
  process.env.GAMEBUDDY_ADAPTER_INTEGRATION_MODULE ??
  path.join(repoRoot, "host/dist-test/game-adapter-host/adapter-integration.js");
const GAME_INTEGRATION_ADAPTER_MODULE = path.join(repoRoot, "host/dist-test/game-integration-adapter.js");

const LUANTI_ROOT = process.env.GAMEBUDDY_LUANTI_ROOT ?? path.join(workRoot, "luanti-5.18.1/luanti-5.18.1-win64");
const LUANTI_EXE = process.env.GAMEBUDDY_LUANTI_EXE ?? path.join(LUANTI_ROOT, "bin/luanti.exe");
const PORT = process.env.GAMEBUDDY_PORT ?? "31347";

const evidence = {
  probe: "luanti-lua-adapter-host-path-probe",
  status: "blocked",
  reason: null,
  startedAt: new Date().toISOString(),
  paths: {
    probeDir: here,
    workRoot,
    adapterModSource: ADAPTER_MOD_SOURCE,
    adapterModTarget: ADAPTER_MOD_TARGET,
    bridgeScript: BRIDGE_SCRIPT,
    contractModule: CONTRACT_INDEX,
    adapterProcessModule: ADAPTER_PROCESS_MODULE,
    adapterIntegrationModule: ADAPTER_INTEGRATION_MODULE,
    luantiRoot: LUANTI_ROOT,
    luantiExe: LUANTI_EXE,
    worldDir: WORLD_DIR,
    channelDir: CHANNEL_DIR,
    serverLog: SERVER_LOG,
    runtime: RUNTIME_FILE,
    transcript: TRANSCRIPT_PATH,
    evidenceJson: EVIDENCE_PATH,
    gateCEvidence: GATE_C_EVIDENCE_PATH,
  },
  versions: {
    node: process.version,
    protocol: null,
    protocolVersion: null,
    expectedEngineVersion: EXPECTED_ENGINE_VERSION,
    probeModVersion: CLAIM_TUPLE.modVersion,
    adapterVersion: PROBE_ADAPTER_VERSION,
  },
  checks: [],
  lifecycle: {},
  state: null,
  statusView: null,
  tools: null,
  observations: {},
  receipts: {},
  admission: { accepted: 0, refused: 0, facts: [] },
  speech: null,
  stop: null,
  runtime: null,
  luaRuntime: null,
  gateC: null,
  transcript: { path: TRANSCRIPT_PATH, frames: 0, types: {} },
  residual: { checked: [], anyAlive: false },
  cleanup: [],
  notProven: [
    "Lua adapter is a probe implementation; formspec button press, deadlineMs/stopEpoch/idempotency enforcement inside the mod, client chat text capture, and cross-restart worldRevision are not proven.",
    "The production bootstrap does not mount this adapter; this probe drives GameAdapterProcessHost and createExternalAdapterGameIntegrationAdapter explicitly.",
    "A Windows PowerShell stdio-file bridge carries Host NDJSON into the Luanti world file mailbox because Luanti's Lua sandbox has no stdin reader.",
  ],
  failure: null,
  ok: false,
  finishedAt: null,
};

const checks = evidence.checks;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function writeEvidence() {
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + "\n", "utf8");
}

class ProbeBlocked extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

function blocked(reason) {
  throw new ProbeBlocked(reason);
}

function assertCheck(name, condition, detail) {
  const pass = Boolean(condition);
  checks.push({ name, pass, detail: detail === undefined ? null : detail });
  if (!pass) {
    throw new Error(`check_failed:${name}:${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function queryCommandLine(pid) {
  const pav = resolveWindowsPowerShell();
  if (pav === undefined) return null;
  try {
    const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}"; if ($p) { $p.CommandLine }`;
    return execFileSync(pav, ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: 8000,
    }).trim();
  } catch {
    return null;
  }
}

function ownedProcessAlive(entry, runtime) {
  if (!isPidAlive(entry.pid)) return false;
  const commandLine = queryCommandLine(entry.pid) ?? "";
  if (entry.name === "bridge") return commandLine.includes(BRIDGE_SCRIPT);
  return commandLine.includes(WORLD_DIR) || commandLine.includes(String(runtime?.luantiPid ?? ""));
}

function readJsonIfExists(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readTranscriptFrames(filePath) {
  if (!existsSync(filePath)) return [];
  const frames = [];
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/u)) {
    if (line.trim().length === 0) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === "object" && "frame" in entry)
        frames.push({ direction: entry.direction, frame: entry.frame });
      else frames.push({ direction: null, frame: entry });
    } catch {
      frames.push({ direction: null, frame: null, parseError: line.slice(0, 200) });
    }
  }
  return frames;
}

function resolveWindowsPowerShell() {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? process.env.windir;
  if (typeof systemRoot !== "string" || systemRoot.length === 0) return undefined;
  return path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function minimalEnvironment(extra) {
  const wanted = new Set(["SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "PATH", "TEMP", "TMP"]);
  const environment = {};
  for (const key of Object.keys(process.env)) {
    if (!wanted.has(key.toUpperCase())) continue;
    environment[key] = process.env[key];
  }
  return { ...environment, ...extra };
}

async function waitFor(predicate, label, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await delay(25);
  }
  throw new Error(`timeout_waiting:${label}`);
}

function executableTools(tools) {
  return tools;
}

function toolByName(tools, name) {
  const tool = tools.find((entry) => entry.name === name);
  if (tool === undefined) throw new Error(`tool_missing:${name}`);
  return tool;
}

function sameCapabilities(actual, expected) {
  if (!Array.isArray(actual)) return false;
  const left = [...actual].sort();
  const right = [...expected].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

mkdirSync(EVIDENCE_DIR, { recursive: true });

let host = null;

try {
  if (process.platform !== "win32") {
    blocked(`platform_not_supported:${process.platform}:luanti-assets-and-bridge-require-windows`);
  } else if (!existsSync(LUANTI_EXE) || !existsSync(path.join(LUANTI_ROOT, "games/minetest_game"))) {
    blocked(`luanti_assets_missing:${LUANTI_EXE}`);
  } else if (
    !existsSync(CONTRACT_INDEX) ||
    !existsSync(ADAPTER_PROCESS_MODULE) ||
    !existsSync(ADAPTER_INTEGRATION_MODULE)
  ) {
    blocked(`host_test_artifact_missing:${CONTRACT_INDEX}:run pnpm --dir host build:test`);
  } else {
    const pav = resolveWindowsPowerShell();
    if (pav === undefined || !existsSync(pav)) {
      blocked(`windows_powershell_unavailable:${String(pav)}`);
    } else {
      const contract = await import(pathToFileURL(CONTRACT_INDEX).href);
      const { GAME_ADAPTER_PROTOCOL, GAME_ADAPTER_PROTOCOL_VERSION } = contract;
      evidence.versions.protocol = GAME_ADAPTER_PROTOCOL;
      evidence.versions.protocolVersion = GAME_ADAPTER_PROTOCOL_VERSION;
      const { GameAdapterProcessHost } = await import(pathToFileURL(ADAPTER_PROCESS_MODULE).href);
      const { createExternalAdapterGameIntegrationAdapter } = await import(
        pathToFileURL(ADAPTER_INTEGRATION_MODULE).href
      );
      const { assertIntegrationAdapter } = await import(pathToFileURL(GAME_INTEGRATION_ADAPTER_MODULE).href);

      rmSync(WORLD_DIR, { recursive: true, force: true });
      mkdirSync(path.join(WORLD_DIR, "worldmods"), { recursive: true });
      mkdirSync(STATE_DIR, { recursive: true });
      writeFileSync(
        path.join(WORLD_DIR, "world.mt"),
        "gameid = minetest_game\nbackend = sqlite3\nplayer_backend = files\nauth_backend = files\n",
        "utf8",
      );
      cpSync(ADAPTER_MOD_SOURCE, ADAPTER_MOD_TARGET, { recursive: true });
      const config = {
        protocol: GAME_ADAPTER_PROTOCOL,
        protocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
        integrationId: CLAIM_TUPLE.integrationId,
        adapterVersion: PROBE_ADAPTER_VERSION,
        saveId: CLAIM_TUPLE.saveId,
        worldId: CLAIM_TUPLE.worldId,
        playerId: CLAIM_TUPLE.playerId,
        gameVersion: CLAIM_TUPLE.gameVersion,
        modVersion: CLAIM_TUPLE.modVersion,
        capabilities: { ...SUPPORTED_CAPABILITIES },
        observationKinds: OBSERVATION_KINDS,
        actions: ACTIONS,
        limits: { ...CATALOG_LIMITS },
      };
      writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", "utf8");
      writeFileSync(INBOX_PATH, "", "utf8");
      for (const file of [
        TRANSCRIPT_PATH,
        SERVER_LOG,
        RUNTIME_FILE,
        LUA_RUNTIME_PATH,
        EVIDENCE_PATH,
        GATE_C_EVIDENCE_PATH,
      ]) {
        rmSync(file, { force: true });
      }

      const admitted = [];
      const disconnected = [];
      const sink = {
        acceptAdapterObservation(admission, frame) {
          const fact = admission.admit(frame);
          admitted.push(fact);
          return { accepted: true, fact };
        },
        acceptAdapterDisconnected(reasonCode) {
          disconnected.push(reasonCode);
        },
      };

      const environment = minimalEnvironment({
        GAMEBUDDY_LUANTI_EXE: LUANTI_EXE,
        GAMEBUDDY_LUANTI_ROOT: LUANTI_ROOT,
        GAMEBUDDY_WORLD: WORLD_DIR,
        GAMEBUDDY_PORT: PORT,
        GAMEBUDDY_LOG: SERVER_LOG,
        GAMEBUDDY_RUNTIME_FILE: RUNTIME_FILE,
      });

      const launchStartedAt = Date.now();
      host = await GameAdapterProcessHost.launch({
        command: pav,
        args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", BRIDGE_SCRIPT],
        cwd: LUANTI_ROOT,
        environment,
        expectedAdapterId: PROBE_INTEGRATION_ID,
        expectedSession: {
          integrationId: CLAIM_TUPLE.integrationId,
          saveId: CLAIM_TUPLE.saveId,
          worldId: CLAIM_TUPLE.worldId,
          playerId: CLAIM_TUPLE.playerId,
        },
        handshakeTimeoutMs: 45000,
        shutdownTimeoutMs: 12000,
        requestTimeoutMs: 30000,
        sink,
      });
      evidence.lifecycle.launchMs = Date.now() - launchStartedAt;
      assertCheck("host_handshake_reached_ready", host.phase === "ready" && host.failure === undefined, {
        phase: host.phase,
        failure: host.failure,
      });
      assertCheck(
        "host_session_and_negotiated_capabilities",
        host.adapterId === PROBE_INTEGRATION_ID &&
          /^ses_[0-9a-f-]{36}$/u.test(host.sessionId) &&
          host.admission?.boundSessionId === host.sessionId &&
          sameCapabilities(host.negotiatedCapabilities, ["action", "observation", "session", "speech"]),
        {
          adapterId: host.adapterId,
          sessionId: host.sessionId,
          boundSessionId: host.admission?.boundSessionId ?? null,
          negotiatedCapabilities: host.negotiatedCapabilities,
        },
      );

      await waitFor(() => host.catalogRevision !== undefined || host.failure !== undefined, "catalog.publish", 15000);
      assertCheck(
        "catalog_publish_accepted",
        host.failure === undefined &&
          host.catalogRevision === 1 &&
          host.catalog?.actions?.length === ACTIONS.length &&
          host.catalog.actions.every((action, index) => action.id === ACTIONS[index].id) &&
          host.catalog.limits.maxConcurrentActions === CATALOG_LIMITS.maxConcurrentActions &&
          host.catalog.limits.maxInputBytes === CATALOG_LIMITS.maxInputBytes,
        host.failure ?? { catalogRevision: host.catalogRevision, catalog: host.catalog },
      );

      const adapter = createExternalAdapterGameIntegrationAdapter(host, {
        actorId: "probe_actor",
        deadlineMs: 15000,
        stopEpoch: 1,
      });
      assertIntegrationAdapter(adapter, PROBE_INTEGRATION_ID);
      const connection = { scope: { integrationId: PROBE_INTEGRATION_ID }, module: adapter, state: null };
      const state = adapter.readState(connection);
      evidence.state = state;
      assertCheck(
        "factory_read_state_projects_negotiated_capabilities",
        state.connected === true &&
          state.sessionId === host.sessionId &&
          state.catalogRevision === 1 &&
          state.snapshotRevision === 1 &&
          state.capabilityRevision === null &&
          state.activeExecution === null &&
          state.latestReceipt === null &&
          sameCapabilities(state.capabilities, [
            "action",
            "observation",
            "session",
            "speech",
            "place_node",
            "move_entity",
          ]) &&
          Array.isArray(state.registrations) &&
          state.registrations.length === ACTIONS.length &&
          state.registrations.every(
            (entry) =>
              entry.lifecycle === "published" && entry.kind === "execution" && entry.familyId === "world_mutation",
          ),
        state,
      );
      const statusView = adapter.status(connection);
      evidence.statusView = statusView;
      assertCheck(
        "factory_status_projects_connected_and_capabilities",
        statusView.connected === true &&
          statusView.snapshotRevision === 1 &&
          statusView.latestReceiptState === null &&
          sameCapabilities(statusView.capabilities, state.capabilities),
        statusView,
      );

      const toolSet = adapter.createToolSet({ connection });
      const observationTools = executableTools(toolSet.observation);
      const actionTools = executableTools(toolSet.actions);
      const observationTool = toolByName(observationTools, `${adapter.descriptor.toolNamePrefix}query_observation`);
      const toolsByActionId = new Map(actionTools.map((tool) => [adapter.actionIdForToolName(tool.name), tool]));
      const placeTool = toolsByActionId.get("place_node");
      const moveTool = toolsByActionId.get("move_entity");
      evidence.tools = {
        observation: observationTools.map((tool) => tool.name),
        actions: actionTools.map((tool) => ({ name: tool.name, actionId: adapter.actionIdForToolName(tool.name) })),
      };
      assertCheck(
        "factory_tool_set_projects_observation_and_both_actions",
        observationTools.length === 1 &&
          actionTools.length === ACTIONS.length &&
          adapter.actionIdForToolName(observationTool.name) === null &&
          placeTool !== undefined &&
          moveTool !== undefined &&
          actionTools.every((tool) => adapter.actionIdForToolName(tool.name) !== null),
        evidence.tools,
      );

      const candidateColumns = [
        { x: 1, z: 1 },
        { x: -1, z: 1 },
        { x: 2, z: 2 },
        { x: 1, z: -1 },
        { x: -1, z: -1 },
      ];
      const candidates = [];
      for (let y = 24; y <= 64; y += 1) {
        for (const column of candidateColumns) candidates.push({ x: column.x, y, z: column.z });
      }
      let chosen = null;
      let preData = null;
      let preRevision = null;
      const candidateResults = [];
      for (let index = 0; index < candidates.length; index += 1) {
        const pos = candidates[index];
        const result = await observationTool.execute(`call_observation_pre_${index + 1}`, {
          kind: "world_node",
          parameters: { x: pos.x, y: pos.y, z: pos.z },
        });
        const details = result.details;
        candidateResults.push({ pos, details });
        const data = details.data;
        if (
          data &&
          typeof data.name === "string" &&
          data.name !== "ignore" &&
          data.name !== "default:stone" &&
          data.registered === true
        ) {
          chosen = pos;
          preData = data;
          preRevision = details.worldRevision;
          evidence.observations.pre = details;
          break;
        }
      }
      assertCheck(
        "observation_pre_found_mutable_real_node",
        chosen !== null && preData !== null,
        candidateResults.map((entry) => ({ pos: entry.pos, data: entry.details?.data })),
      );
      assertCheck(
        "observation_pre_result_shape_and_revision",
        preData.position.x === chosen.x &&
          preData.position.y === chosen.y &&
          preData.position.z === chosen.z &&
          typeof preData.name === "string" &&
          typeof preData.walkable === "boolean" &&
          typeof preData.buildable_to === "boolean" &&
          typeof preData.drawtype === "string" &&
          Number.isInteger(preData.param1) &&
          Number.isInteger(preData.param2) &&
          Number.isInteger(preData.stone_group) &&
          Number.isInteger(preRevision) &&
          preRevision >= 0 &&
          typeof evidence.observations.pre.observedAt === "string" &&
          evidence.observations.pre.observedAt.endsWith("Z"),
        evidence.observations.pre,
      );

      const placeResult = await placeTool.execute("call_place_1", {
        x: chosen.x,
        y: chosen.y,
        z: chosen.z,
        node: "default:stone",
      });
      const placeDetails = placeResult.details;
      const placeReceipt = placeDetails.node?.receipt;
      evidence.receipts.place = placeReceipt;
      assertCheck(
        "action_place_receipt_succeeded_through_factory_tool",
        placeDetails.programStatus === "succeeded" &&
          placeDetails.node?.status === "succeeded" &&
          placeReceipt !== undefined &&
          placeReceipt.actionId === "place_node" &&
          placeReceipt.actionVersion === 1 &&
          placeReceipt.catalogRevision === 1 &&
          typeof placeReceipt.actionIdempotencyKey === "string" &&
          placeReceipt.programContext?.nodeId === "action" &&
          typeof placeReceipt.programContext?.programId === "string" &&
          placeReceipt.status === "succeeded" &&
          placeReceipt.postcondition?.satisfied === true &&
          placeReceipt.result?.before === preData.name &&
          placeReceipt.result?.after === "default:stone" &&
          placeReceipt.result?.changed === true &&
          placeReceipt.evidence?.nativeEvent === "set_node" &&
          placeReceipt.evidence?.returned === true &&
          placeReceipt.worldRevision > preRevision &&
          placeReceipt.code === undefined,
        placeReceipt ?? placeDetails,
      );
      const parsedPlace = adapter.parseReceipt(placeDetails);
      evidence.receipts.placeParsed = parsedPlace;
      assertCheck(
        "factory_parse_receipt_maps_place_result",
        parsedPlace !== null &&
          parsedPlace.actionId === "place_node" &&
          parsedPlace.state === "succeeded" &&
          parsedPlace.reasonCode === "succeeded" &&
          parsedPlace.requestId === placeReceipt.actionIdempotencyKey &&
          parsedPlace.executionId === `${placeReceipt.programContext.programId}:action` &&
          parsedPlace.origin?.kind === "programme" &&
          parsedPlace.origin?.nodeId === "action" &&
          parsedPlace.revision === placeReceipt.worldRevision &&
          JSON.stringify(parsedPlace.evidence) === JSON.stringify(placeReceipt.evidence),
        parsedPlace,
      );
      const placeRevision = placeReceipt.worldRevision;
      await waitFor(() => admitted.length >= 1, "adapter observation admission", 5000);
      evidence.admission.accepted = host.acceptedObservations;
      evidence.admission.refused = host.refusedObservations;
      evidence.admission.facts = admitted;
      const admittedFact = admitted[0];
      assertCheck(
        "admission_received_lua_observation_event",
        host.acceptedObservations === 1 &&
          host.refusedObservations === 0 &&
          admittedFact.source === PROBE_INTEGRATION_ID &&
          admittedFact.payload?.kind === "world_node" &&
          admittedFact.payload?.data?.name === "default:stone" &&
          admittedFact.payload?.data?.position?.x === chosen.x &&
          admittedFact.payload?.data?.position?.y === chosen.y &&
          admittedFact.payload?.data?.position?.z === chosen.z &&
          admittedFact.payload?.worldRevision === placeRevision,
        admittedFact,
      );

      const postResult = await observationTool.execute("call_observation_post_1", {
        kind: "world_node",
        parameters: { x: chosen.x, y: chosen.y, z: chosen.z },
      });
      evidence.observations.post = postResult.details;
      assertCheck(
        "observation_post_confirms_mutation_and_revision",
        postResult.details.kind === "world_node" &&
          postResult.details.data?.name === "default:stone" &&
          postResult.details.worldRevision === placeRevision &&
          postResult.details.data?.position?.x === chosen.x &&
          postResult.details.data?.position?.y === chosen.y &&
          postResult.details.data?.position?.z === chosen.z &&
          postResult.details.data?.registered === true,
        postResult.details,
      );

      const moveResult = await moveTool.execute("call_move_1", {
        from: { x: 0, y: 22, z: 0 },
        to: { x: 1, y: 22, z: 0 },
      });
      const moveDetails = moveResult.details;
      const moveReceipt = moveDetails.node?.receipt;
      evidence.receipts.move = moveReceipt;
      const actualPosition = moveReceipt?.result?.actual;
      assertCheck(
        "action_move_entity_receipt_succeeded_through_factory_tool",
        moveDetails.programStatus === "succeeded" &&
          moveDetails.node?.status === "succeeded" &&
          moveReceipt !== undefined &&
          moveReceipt.actionId === "move_entity" &&
          moveReceipt.actionVersion === 1 &&
          moveReceipt.catalogRevision === 1 &&
          moveReceipt.status === "succeeded" &&
          moveReceipt.postcondition?.satisfied === true &&
          moveReceipt.evidence?.nativeEvent === "entity_set_pos" &&
          moveReceipt.result?.entityName === "gamebuddy_lua_adapter:actor" &&
          actualPosition !== undefined &&
          Math.abs(actualPosition.x - 1) < 0.001 &&
          Math.abs(actualPosition.y - 22) < 0.001 &&
          Math.abs(actualPosition.z - 0) < 0.001 &&
          moveReceipt.worldRevision > placeRevision &&
          moveReceipt.code === undefined,
        moveReceipt ?? moveDetails,
      );

      const speechText = "Hello from the GameBuddy Luanti Host probe.";
      const speechDelivered = await host.deliverSpeech({
        deliveryId: "delivery_probe_1",
        text: speechText,
        locale: "en",
        mode: "chat",
      });
      evidence.speech = speechDelivered;
      assertCheck(
        "speech_delivered_through_host_bridge",
        speechDelivered.deliveryId === "delivery_probe_1" &&
          speechDelivered.status === "delivered" &&
          speechDelivered.deliveredChars === Array.from(speechText).length &&
          speechDelivered.renderedAs === "chat",
        speechDelivered,
      );

      const stateAfterActions = adapter.readState(connection);
      evidence.stateAfterActions = stateAfterActions;
      assertCheck(
        "factory_read_state_projects_latest_receipt",
        stateAfterActions.activeExecution === null &&
          stateAfterActions.latestReceipt?.actionId === "move_entity" &&
          stateAfterActions.latestReceipt?.state === "succeeded" &&
          stateAfterActions.latestReasonCode === "succeeded",
        stateAfterActions,
      );

      const stopSettled = await adapter.cancelExecution(
        connection,
        "probe_request_1",
        "probe_execution_1",
        "probe_complete",
      );
      evidence.stop = stopSettled;
      assertCheck(
        "session_stop_settled_cancelled",
        stopSettled.stopEpoch === 1 && stopSettled.status === "cancelled",
        stopSettled,
      );
      await host.close("probe_complete");
      assertCheck("host_closed_cleanly", host.phase === "closed" && host.failure === undefined, {
        phase: host.phase,
        failure: host.failure ?? null,
      });

      await delay(300);
      const runtime = readJsonIfExists(RUNTIME_FILE);
      const luaRuntime = readJsonIfExists(LUA_RUNTIME_PATH);
      evidence.runtime = runtime;
      evidence.luaRuntime = luaRuntime;
      assertCheck(
        "runtime_records_bridge_and_luanti_processes",
        runtime &&
          Number.isInteger(runtime.bridgePid) &&
          Number.isInteger(runtime.luantiPid) &&
          runtime.luantiExitCode === 0,
        runtime,
      );
      assertCheck(
        "lua_adapter_clean_stop_state",
        luaRuntime &&
          luaRuntime.stoppedSettled === true &&
          luaRuntime.stopEpoch === 1 &&
          luaRuntime.bound === true &&
          luaRuntime.claimed === true &&
          luaRuntime.sessionId === host.sessionId &&
          luaRuntime.worldRevision === 2,
        luaRuntime,
      );

      const transcriptEntries = readTranscriptFrames(TRANSCRIPT_PATH);
      const frames = transcriptEntries.map((entry) => entry.frame).filter((frame) => frame !== null);
      const typeCounts = {};
      for (const entry of transcriptEntries) {
        const type = entry.frame?.type ?? "<invalid>";
        typeCounts[type] = (typeCounts[type] ?? 0) + 1;
      }
      evidence.transcript.frames = transcriptEntries.length;
      evidence.transcript.types = typeCounts;
      evidence.transcript.invalidEntries = transcriptEntries.filter((entry) => entry.frame === null).length;
      const requiredTypes = [
        "hello",
        "welcome",
        "session.claim",
        "session.bind",
        "catalog.publish",
        "observation.query",
        "observation.result",
        "action.execute",
        "action.receipt",
        "observation",
        "speech.deliver",
        "speech.delivered",
        "session.stop",
        "stop.settled",
      ];
      assertCheck(
        "transcript_covers_lifecycle_frames",
        evidence.transcript.invalidEntries === 0 &&
          requiredTypes.every((type) => (typeCounts[type] ?? 0) > 0) &&
          transcriptEntries.some((entry) => entry.frame?.type === "hello" && entry.direction === "adapter->host") &&
          transcriptEntries.some((entry) => entry.frame?.type === "welcome" && entry.direction === "host->adapter"),
        { typeCounts, invalidEntries: evidence.transcript.invalidEntries },
      );

      const gateC = createGateCSchemaValidator(SCHEMA_ARTIFACT_PATH);
      const gateSummary = gateC.validateTranscriptFile(TRANSCRIPT_PATH);
      evidence.gateC = gateSummary;
      writeFileSync(GATE_C_EVIDENCE_PATH, JSON.stringify(gateSummary, null, 2) + "\n", "utf8");
      assertCheck(
        "gate_c_ajv_validates_real_lua_frames_and_rejects_mutations",
        gateSummary.ok === true &&
          gateSummary.legalChecked === frames.length &&
          gateSummary.legalAccepted === frames.length &&
          gateSummary.mutationsChecked > 0 &&
          gateSummary.mutationsRejected === gateSummary.mutationsChecked &&
          gateSummary.invalidLines.length === 0,
        {
          legalChecked: gateSummary.legalChecked,
          legalAccepted: gateSummary.legalAccepted,
          mutationsChecked: gateSummary.mutationsChecked,
          mutationsRejected: gateSummary.mutationsRejected,
          failures: gateSummary.failures.slice(0, 4),
          mutationFailures: gateSummary.mutationFailures.slice(0, 4),
        },
      );

      const serverLogText = existsSync(SERVER_LOG) ? readFileSync(SERVER_LOG, "utf8") : "";
      assertCheck(
        "server_log_shows_real_luanti_world_and_shutdown",
        /Server for gameid/.test(serverLogText) && /Shutting down/.test(serverLogText),
        serverLogText.slice(-500),
      );

      const pids = [
        { name: "bridge", pid: runtime?.bridgePid ?? null },
        { name: "luanti", pid: runtime?.luantiPid ?? null },
      ];
      const alive = pids
        .filter((entry) => Number.isInteger(entry.pid))
        .map((entry) => ({ ...entry, alive: ownedProcessAlive(entry, runtime) }));
      evidence.residual = { checked: alive, anyAlive: alive.some((entry) => entry.alive) };
      assertCheck("no_residual_bridge_or_luanti_process", !evidence.residual.anyAlive && alive.length === 2, alive);
      assertCheck("no_adapter_disconnect_before_close", disconnected.length <= 1, disconnected);
      evidence.status = "passed";
      evidence.ok = true;
    }
  }
} catch (error) {
  if (error instanceof ProbeBlocked) {
    evidence.status = "blocked";
    evidence.reason = error.reason;
    evidence.failure = null;
  } else {
    evidence.failure = error && error.message ? error.message : String(error);
    evidence.status = "failed";
  }
} finally {
  evidence.checks = checks;
  try {
    if (host !== undefined && host !== null && host.phase !== "closed" && host.phase !== "closing") {
      evidence.cleanup.push({ step: "host_close", phase: host.phase });
      await host.close("probe_cleanup").catch(() => undefined);
    }
    await delay(200);
    const runtime = evidence.runtime ?? readJsonIfExists(RUNTIME_FILE);
    for (const entry of [
      { name: "bridge", pid: runtime?.bridgePid ?? null },
      { name: "luanti", pid: runtime?.luantiPid ?? null },
    ]) {
      if (!Number.isInteger(entry.pid)) continue;
      if (isPidAlive(entry.pid)) {
        const owned = ownedProcessAlive(entry, runtime);
        evidence.cleanup.push({
          step: `terminate_owned_${entry.name}`,
          pid: entry.pid,
          owned,
          commandLine: (queryCommandLine(entry.pid) ?? "").slice(0, 300),
        });
        if (owned) {
          try {
            process.kill(entry.pid, "SIGKILL");
          } catch {}
        }
      }
    }
    await delay(150);
    const pids = [
      { name: "bridge", pid: runtime?.bridgePid ?? null },
      { name: "luanti", pid: runtime?.luantiPid ?? null },
    ];
    const alive = pids
      .filter((entry) => Number.isInteger(entry.pid))
      .map((entry) => ({ ...entry, alive: ownedProcessAlive(entry, runtime) }));
    evidence.residual = { checked: alive, anyAlive: alive.some((entry) => entry.alive) };
    if (evidence.failure === null && !evidence.ok && evidence.status !== "blocked")
      evidence.failure = "cleanup_residual";
  } catch (cleanupError) {
    evidence.cleanup.push({ step: "cleanup_error", message: cleanupError?.message ?? String(cleanupError) });
  }
  evidence.ok = evidence.ok === true && evidence.residual.anyAlive === false && evidence.failure === null;
  if (!evidence.ok && evidence.status === "passed") evidence.status = "failed";
  writeEvidence();
  process.stdout.write(
    JSON.stringify(
      {
        ok: evidence.ok,
        status: evidence.status,
        reason: evidence.reason,
        failure: evidence.failure,
        evidencePath: EVIDENCE_PATH,
        checks: {
          total: checks.length,
          passed: checks.filter((check) => check.pass).length,
          failed: checks.filter((check) => !check.pass).map((check) => check.name),
        },
        residual: evidence.residual,
        gateC: evidence.gateC
          ? {
              legalChecked: evidence.gateC.legalChecked,
              legalAccepted: evidence.gateC.legalAccepted,
              mutationsChecked: evidence.gateC.mutationsChecked,
              mutationsRejected: evidence.gateC.mutationsRejected,
              ok: evidence.gateC.ok,
            }
          : null,
      },
      null,
      2,
    ) + "\n",
  );
  process.exitCode = evidence.status === "passed" ? 0 : evidence.status === "blocked" ? 2 : 1;
}

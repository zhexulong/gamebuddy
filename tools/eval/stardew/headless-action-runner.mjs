/**
 * Host-side driver for the headless Stardew ActionRunner worker.
 *
 * The worker is a real .NET process that builds the same headless world the integration harness uses and speaks the
 * production `BridgeProtocol` through `BridgeSession`. This module supervises that process over NDJSON (stdout only),
 * validates every inner frame with the Host's own protocol validator, compiles plans with the production
 * `compilePlanScript`, and judges receipts with the production completion contract.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadHostTestModule } from "../../lib/host-test-module.mjs";
import { loadCompletionContractJudge } from "../../lib/live-action-completion-contract.mjs";
import { assertValidScenario, validateScenario } from "./headless-scenario-contract.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const ACTION_SURFACE_PATH = resolve(
  REPOSITORY_ROOT,
  "integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);
export const WORKER_PROJECT_PATH = resolve(
  REPOSITORY_ROOT,
  "integrations/stardew/tests/GameBuddy.Stardew.HeadlessActionRunner/GameBuddy.Stardew.HeadlessActionRunner.csproj",
);
export const MAX_NDJSON_LINE_BYTES = 1024 * 1024;
export const MAX_STDERR_BYTES = 64 * 1024;
export const DEFAULT_READY_TIMEOUT_MS = 30_000;
const MAX_QUEUED_EVENTS = 1024;

export function runnerError(reasonCode, extra = {}) {
  const error = new Error(reasonCode);
  error.code = reasonCode;
  Object.assign(error, extra);
  return error;
}

const WORKER_BUILD_LOCK = WORKER_PROJECT_PATH.replace(/\.csproj$/u, ".build.lock");

function workerSources() {
  const workerDir = dirname(WORKER_PROJECT_PATH);
  const integrationDir = resolve(workerDir, "../GameBuddy.Stardew.Integration.Tests");
  return [
    ...readdirSync(workerDir)
      .filter((name) => name.endsWith(".cs") || name.endsWith(".csproj"))
      .map((name) => join(workerDir, name)),
    join(integrationDir, "ActionRunnerHarness.cs"),
    join(integrationDir, "TargetFamilyCompletenessTests.cs"),
  ];
}

export function ensureWorkerBuilt() {
  const workerDll = resolveWorkerDll();
  if (existsSync(workerDll)) {
    const builtMtime = statSync(workerDll).mtimeMs;
    const stale = workerSources().some((path) => !existsSync(path) || statSync(path).mtimeMs > builtMtime);
    if (!stale) return workerDll;
  }
  const deadline = Date.now() + 180_000;
  for (;;) {
    try {
      mkdirSync(WORKER_BUILD_LOCK);
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      if (Date.now() > deadline) throw new Error(`worker_build_lock_timeout:${WORKER_BUILD_LOCK}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
  try {
    if (existsSync(workerDll)) {
      const builtMtime = statSync(workerDll).mtimeMs;
      const stale = workerSources().some((path) => !existsSync(path) || statSync(path).mtimeMs > builtMtime);
      if (!stale) return workerDll;
    }
    const result = spawnSync("dotnet", ["build", WORKER_PROJECT_PATH, "-c", "Release", "--nologo", "-v", "quiet"], {
      cwd: resolve(dirname(WORKER_PROJECT_PATH), "../../../.."),
      timeout: 300_000,
      encoding: "utf8",
      windowsHide: true,
    });
    if (result.status !== 0) {
      throw new Error(
        `worker_build_failed:exit=${String(result.status)}:${String(result.stderr ?? result.stdout ?? "").slice(0, 2000)}`,
      );
    }
    return workerDll;
  } finally {
    rmSync(WORKER_BUILD_LOCK, { recursive: true, force: true });
  }
}

export function resolveWorkerDll(options = {}) {
  if (options.workerDll !== undefined) return resolve(options.workerDll);
  const configuration = options.configuration ?? process.env.GAMEBUDDY_HEADLESS_CONFIGURATION ?? "Release";
  return resolve(
    options.repositoryRoot ?? REPOSITORY_ROOT,
    "integrations/stardew/tests/GameBuddy.Stardew.HeadlessActionRunner/bin",
    configuration,
    "net6.0",
    "GameBuddy.Stardew.HeadlessActionRunner.dll",
  );
}

export function sha256File(path) {
  const hash = createHash("sha256");
  hash.update(readFileSync(path));
  return hash.digest("hex");
}

export function assertWorkerIdentity(ready, expected) {
  for (const field of ["protocolVersion", "workerBuildHash", "modDllIdentity", "actionSurfaceRevision"]) {
    if (ready?.[field] !== expected?.[field]) {
      throw runnerError(
        `handshake_mismatch:${field}:expected=${String(expected?.[field])};actual=${String(ready?.[field])}`,
      );
    }
  }
}

async function expectedProtocolVersion() {
  const protocol = await loadHostTestModule("extensions/stardew/bridge/protocol.js");
  const scope = {
    integrationId: "stardew",
    saveId: "headless_runner",
    worldId: "headless_runner",
    playerId: "headless_runner",
    companionId: "headless_runner",
  };
  return protocol.newEnvelope("observe_request", scope, {}, "protocol_version_probe", Date.now()).protocolVersion;
}

export function readActionSurface(path = ACTION_SURFACE_PATH) {
  const surface = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(surface?.actions) || typeof surface.catalogRevision !== "number")
    throw runnerError("action_surface_artifact_invalid");
  return surface;
}

export class HeadlessNdjsonProcess {
  constructor(options) {
    this.command = options.command ?? "dotnet";
    this.args = options.args ?? [];
    this.cwd = options.cwd ?? REPOSITORY_ROOT;
    this.env = options.env ?? {};
    this.maxLineBytes = options.maxLineBytes ?? MAX_NDJSON_LINE_BYTES;
    this.maxStderrBytes = options.maxStderrBytes ?? MAX_STDERR_BYTES;
    this.child = null;
    this.pid = null;
    this.ready = null;
    this.buffer = Buffer.alloc(0);
    this.decoder = new TextDecoder();
    this.stderrChunks = [];
    this.stderrBytes = 0;
    this.pending = new Map();
    this.events = [];
    this.eventListeners = new Set();
    this.sequence = 0;
    this.failure = null;
    this.truncatedBytes = 0;
    this.exit = null;
    this.stopping = false;
    this.readyDeferred = deferred();
    this.closedDeferred = deferred();
  }

  start() {
    const child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: { ...process.env, DOTNET_CLI_UI_LANGUAGE: "en", ...this.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.pid = child.pid;
    child.once("error", (error) => {
      this.failConnection(`worker_spawn_failed:${String(error?.code ?? error?.message ?? error)}`);
      this.readyDeferred.reject(runnerError(this.failure));
      this.closedDeferred.resolve({ code: null, signal: null });
    });
    child.stdout.on("data", (chunk) => this.onStdout(chunk));
    child.stdout.on("end", () => {
      if (this.buffer.length > 0) {
        this.truncatedBytes = this.buffer.length;
        this.buffer = Buffer.alloc(0);
      }
    });
    child.stderr.on("data", (chunk) => this.collectStderr(chunk));
    child.once("close", (code, signal) => this.onClose(code, signal));
    child.stdin.on("error", () => {});
    return this.readyDeferred.promise;
  }

  waitReady(timeoutMs = DEFAULT_READY_TIMEOUT_MS) {
    return new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.failConnection(`worker_ready_timeout:${timeoutMs}`);
        void this.killExact("ready_timeout");
        rejectPromise(runnerError(this.failure ?? `worker_ready_timeout:${timeoutMs}`));
      }, timeoutMs);
      this.readyDeferred.promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolvePromise(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rejectPromise(error);
        },
      );
    });
  }

  stderrText() {
    return Buffer.concat(this.stderrChunks).toString("utf8");
  }

  collectStderr(chunk) {
    const remaining = this.maxStderrBytes - this.stderrBytes;
    if (remaining <= 0) return;
    const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
    this.stderrChunks.push(slice);
    this.stderrBytes += slice.length;
  }

  onStdout(chunk) {
    if (this.failure) return;
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
    while (true) {
      const newline = this.buffer.indexOf(0x0a);
      if (newline < 0) {
        if (this.buffer.length > this.maxLineBytes) this.failConnection(`stdout_line_too_large:${this.buffer.length}`);
        return;
      }
      const rawLine = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      if (rawLine.length > this.maxLineBytes) {
        this.failConnection(`stdout_line_too_large:${rawLine.length}`);
        return;
      }
      const lineBuffer =
        rawLine.length > 0 && rawLine[rawLine.length - 1] === 0x0d ? rawLine.subarray(0, rawLine.length - 1) : rawLine;
      const line = this.decoder.decode(lineBuffer);
      this.onLine(line);
      if (this.failure) return;
    }
  }

  onLine(line) {
    if (line.length === 0) {
      this.failConnection("worker_stdout_empty_line");
      return;
    }
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.failConnection("worker_stdout_invalid_json");
      return;
    }
    if (message === null || typeof message !== "object" || Array.isArray(message)) {
      this.failConnection("worker_stdout_frame_not_object");
      return;
    }
    if (this.ready === null) {
      if (message.type !== "ready") {
        this.failConnection(`worker_ready_frame_invalid:${String(message.type)}`);
        return;
      }
      this.ready = message;
      this.readyDeferred.resolve(message);
      return;
    }
    if (message.type === "event") {
      this.recordEvent(message);
      return;
    }
    if (message.type === "response") {
      if (typeof message.ok !== "boolean" || typeof message.reasonCode !== "string") {
        this.failConnection("worker_response_invalid");
        return;
      }
      const pending = this.pending.get(message.commandId);
      if (pending === undefined) {
        this.failConnection(`worker_response_unmatched:${String(message.commandId)}`);
        return;
      }
      clearTimeout(pending.timer);
      this.pending.delete(message.commandId);
      pending.resolve(message);
      return;
    }
    this.failConnection(`worker_frame_type_unknown:${String(message.type)}`);
  }

  recordEvent(message) {
    this.events.push(message);
    if (this.events.length > MAX_QUEUED_EVENTS) {
      this.failConnection("worker_event_queue_overflow");
      return;
    }
    for (const listener of this.eventListeners) listener(message);
  }

  run(command, options = {}) {
    if (this.failure !== null) return Promise.reject(runnerError(this.failure));
    if (this.child === null || this.exit !== null)
      return Promise.reject(runnerError(`worker_not_running:exit=${JSON.stringify(this.exit)}`));
    const next = { commandId: `cmd_${++this.sequence}`, ...command };
    const timeoutMs = options.timeoutMs ?? 15_000;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(next.commandId)) return;
        this.pending.delete(next.commandId);
        const reason = `worker_command_timeout:${String(next.kind)}:${timeoutMs}`;
        void this.killExact("command_timeout").finally(() => rejectPromise(runnerError(reason)));
      }, timeoutMs);
      this.pending.set(next.commandId, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        this.child.stdin.write(`${JSON.stringify(next)}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(next.commandId);
        rejectPromise(runnerError(`worker_stdin_write_failed:${String(error?.code ?? error?.message ?? error)}`));
      }
    });
  }

  drainEvents() {
    return this.events.splice(0, this.events.length);
  }

  onEvent(listener) {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  failConnection(reasonCode) {
    if (this.failure !== null) return;
    this.failure = reasonCode;
    const error = runnerError(reasonCode, { stderr: this.stderrText() });
    this.readyDeferred.reject(error);
    for (const [commandId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(commandId);
    }
    void this.killExact("connection_failed");
  }

  onClose(code, signal) {
    this.exit = { code, signal };
    if (this.failure === null) {
      if (this.truncatedBytes > 0) {
        this.failure = `stdout_truncated:${this.truncatedBytes}`;
      } else if (this.ready === null) {
        this.failure = `worker_startup_exited:code=${String(code)};signal=${String(signal)};stderr=${this.stderrText()}`;
      } else if (this.pending.size > 0) {
        this.failure = `worker_crashed:code=${String(code)};signal=${String(signal)};stderr=${this.stderrText()}`;
      }
    }
    if (this.failure !== null) {
      const error = runnerError(this.failure, { stderr: this.stderrText() });
      this.readyDeferred.reject(error);
      for (const [commandId, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(error);
        this.pending.delete(commandId);
      }
    }
    this.closedDeferred.resolve(this.exit);
  }

  async killExact(reason = "stop") {
    this.stopping = true;
    if (this.child === null) return null;
    if (this.exit === null) {
      try {
        this.child.kill("SIGKILL");
      } catch {}
      await Promise.race([this.closedDeferred.promise, delay(3_000)]);
    }
    return { pid: this.pid, reason, ...(this.exit ?? { code: null, signal: null }) };
  }

  async stop(options = {}) {
    const timeoutMs = options.timeoutMs ?? 5_000;
    if (this.child === null || this.exit !== null) return this.exit;
    this.stopping = true;
    if (this.ready !== null && this.failure === null && options.shutdownCommand !== undefined) {
      try {
        await this.run(options.shutdownCommand, { timeoutMs: Math.min(timeoutMs, 1_000) });
      } catch {}
    }
    try {
      this.child.stdin.end();
    } catch {}
    await Promise.race([this.closedDeferred.promise, delay(timeoutMs)]);
    if (this.exit === null) await this.killExact("stop_timeout");
    return this.exit;
  }
}

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((resolveFn, rejectFn) => {
    resolvePromise = resolveFn;
    rejectPromise = rejectFn;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

export class HeadlessActionRunner {
  constructor(options) {
    this.process = options.process;
    this.protocol = options.protocol;
    this.strict = options.strict;
    this.bodyProgramScript = options.bodyProgramScript;
    this.completionJudge = options.completionJudge;
    this.surface = options.surface;
    this.expectedIdentity = options.expectedIdentity;
    this.sessionToken = options.sessionToken ?? "headless_runner_session_v1";
    this.planActions = this.bodyProgramScript.planActionsFromRegistrations(
      this.surface.actions.map((action) =>
        Object.freeze({
          actionId: action.actionId,
          familyId: action.targetFamily ?? action.actionId,
          identityVersion: action.identityVersion,
          lifecycle: action.lifecycle,
          kind: action.kind,
          descriptor: action,
        }),
      ),
    );
    this.scope = null;
    this.token = null;
    this.generation = null;
    this.policyIdentity = null;
    this.sessionId = null;
    this.sequence = 0;
    this.lastFrameCount = 0;
    this.receipts = [];
    this.lastReceipt = null;
  }

  async initialize() {
    return this.process.waitReady();
  }

  nextCorrelation(prefix) {
    this.sequence += 1;
    return `${prefix}_${String(this.sequence)}`;
  }

  commandEnvelope(kind, payload, options = {}) {
    const timeoutMs = options.timeoutMs ?? 15_000;
    const timeout = options.deadlineMs ?? Date.now() + timeoutMs;
    return {
      commandId: options.commandId ?? `cmd_${String(++this.process.sequence)}`,
      kind,
      protocolVersion: this.expectedIdentity.protocolVersion,
      deadlineMs: timeout,
      cancel: options.cancel ?? false,
      workerBuildHash: this.expectedIdentity.workerBuildHash,
      modDllIdentity: this.expectedIdentity.modDllIdentity,
      actionSurfaceRevision: this.expectedIdentity.actionSurfaceRevision,
      ...(payload === undefined ? {} : { payload }),
    };
  }

  async command(kind, payload, options = {}) {
    const envelope = this.commandEnvelope(kind, payload, options);
    const response = await this.process.run(envelope, { timeoutMs: options.timeoutMs ?? 15_000 });
    if (typeof response.data?.totalFrames === "number") this.lastFrameCount = response.data.totalFrames;
    return response;
  }

  validateHostFrame(frame, expectedTypes) {
    if (frame === null || typeof frame !== "object" || Array.isArray(frame)) throw runnerError("worker_frame_missing");
    const strictParsed = this.strict.parseStrictBridgeJson(JSON.stringify(frame));
    if (!expectedTypes.includes(strictParsed.type))
      throw runnerError(`unexpected_frame_type:${String(strictParsed.type)}`);
    const refusal = this.protocol.validateBridgeMessage(strictParsed, this.scope, Date.now());
    if (refusal !== null) throw runnerError(`host_wire_refused:${strictParsed.type}:${refusal}`);
    return strictParsed;
  }

  requireFrame(response, expectedTypes) {
    if (response.ok !== true || response.frame === undefined)
      throw runnerError(`${response.reasonCode ?? "worker_command_failed"}`);
    return this.validateHostFrame(response.frame, expectedTypes);
  }

  async initializeScenario(scenario) {
    assertValidScenario(scenario);
    const response = await this.command("initialize", { scenario });
    if (response.ok !== true) throw runnerError(`scenario_initialize_failed:${response.reasonCode}`, { response });
    const data = response.data;
    if (data?.catalogRevision !== this.expectedIdentity.actionSurfaceRevision)
      throw runnerError(
        `catalog_revision_mismatch:expected=${String(this.expectedIdentity.actionSurfaceRevision)};actual=${String(data?.catalogRevision)}`,
      );
    this.scope = Object.freeze({ ...data.scope });
    this.token = data.token;
    this.generation = data.generation;
    this.policyIdentity = data.policyIdentity;
    this.initialization = data;
    return data;
  }

  async authenticate() {
    const hello = this.protocol.newEnvelope(
      "hello",
      this.scope,
      { token: this.token },
      this.nextCorrelation("hello"),
      Date.now(),
    );
    const response = await this.command("hello", { frame: hello });
    const frame = this.requireFrame(response, ["hello_ack"]);
    if (frame.correlationId !== hello.correlationId) throw runnerError("hello_ack_correlation_mismatch");
    if (frame.payload.catalogRevision !== this.expectedIdentity.actionSurfaceRevision)
      throw runnerError(
        `hello_ack_catalog_revision_mismatch:expected=${String(this.expectedIdentity.actionSurfaceRevision)};actual=${String(frame.payload.catalogRevision)}`,
      );
    if (frame.payload.bodyProgramUnavailableReason)
      throw runnerError(`body_program_unavailable:${String(frame.payload.bodyProgramUnavailableReason)}`);
    this.sessionId = frame.payload.sessionId;
    this.policyIdentity = { ...frame.payload.policyIdentity };
    this.helloAck = frame.payload;
    return frame.payload;
  }

  async observe(options = {}) {
    const envelope = this.protocol.newEnvelope(
      "observe_request",
      this.scope,
      options.light === true ? { light: true, asker: "headless_action_runner" } : {},
      this.nextCorrelation("observe"),
      Date.now(),
    );
    const response = await this.command("observe", { frame: envelope });
    const frame = this.requireFrame(response, ["snapshot"]);
    if (frame.correlationId !== envelope.correlationId) throw runnerError("observe_correlation_mismatch");
    return { frame, snapshot: frame.payload };
  }

  async execute(request) {
    const sequence = ++this.sequence;
    const payload = {
      requestId: request.requestId ?? `headless_exec_${String(sequence)}`,
      idempotencyKey: request.idempotencyKey ?? `headless_idem_${String(sequence)}`,
      action: request.action,
      args: request.args ?? {},
      expectedRevision: request.expectedRevision,
      deadlineMs: request.deadlineMs ?? Date.now() + 30_000,
    };
    if (request.expectedRevision === undefined) throw runnerError("execute_expected_revision_required");
    const refusal = this.protocol.validateExecutionRequest(payload);
    if (refusal !== null) throw runnerError(`host_execution_request_refused:${refusal}`);
    const envelope = this.protocol.newEnvelope(
      "execution_request",
      this.scope,
      payload,
      this.nextCorrelation("execution"),
      Date.now(),
    );
    const envRefusal = this.protocol.validateBridgeMessage(envelope, this.scope, Date.now());
    if (envRefusal !== null) throw runnerError(`host_execution_envelope_invalid:${envRefusal}`);
    const response = await this.command("execute", { frame: envelope });
    if (response.ok !== true) throw runnerError(`execute_refused:${response.reasonCode}`);
    const frame = this.requireFrame(response, ["execution_receipt"]);
    return this.recordReceipt(frame.payload);
  }

  recordReceipt(receipt) {
    const verdict = this.completionJudge(receipt.actionId, {
      actionId: receipt.actionId,
      state: receipt.state,
      reasonCode: receipt.reasonCode,
      evidence: { detail: typeof receipt.evidence?.detail === "string" ? receipt.evidence.detail : "" },
    });
    const record = { receipt, verdict };
    this.receipts.push(record);
    this.lastReceipt = receipt;
    return record;
  }

  compilePlanStep(step, snapshot) {
    return this.bodyProgramScript.compilePlanScript(
      { intent: step.intent, script: step.script },
      { snapshot, actions: this.planActions, tileWorkspace: null },
    );
  }

  async submitProgram(compiled) {
    const nodes = compiled.program.nodes;
    const programId = this.bodyProgramScript.planProgramId(this.sessionToken, compiled.snapshotRevision, nodes);
    const candidate = { programId, nodes };
    const envelope = this.protocol.newEnvelope(
      "program_submit",
      this.scope,
      candidate,
      this.nextCorrelation("program_submit"),
      Date.now(),
    );
    const refusal = this.protocol.validateBridgeMessage(envelope, this.scope, Date.now());
    if (refusal !== null) throw runnerError(`host_program_submit_invalid:${refusal}`);
    const response = await this.command("program_submit", { frame: envelope });
    const frame = this.requireFrame(response, ["program_submit_result"]);
    return { programId, candidate, frame, result: frame.payload };
  }

  async programStatus(programId) {
    const envelope = this.protocol.newEnvelope(
      "program_status",
      this.scope,
      { programId },
      this.nextCorrelation("program_status"),
      Date.now(),
    );
    const response = await this.command("program_status", { frame: envelope });
    const frame = this.requireFrame(response, ["program_status_result"]);
    return frame.payload;
  }

  async grantAdmission(challengeFrame) {
    const challenge = challengeFrame.payload;
    const result = {
      ...challenge,
      result: "granted",
      grantId: `grant_${challenge.programId}_${challenge.nodeId}_${String(challenge.nodeAttempt)}_${String(challenge.admissionAttempt)}`,
      attachmentGeneration: this.sessionId,
      policyRevision: this.policyIdentity.value,
      executionBinding: null,
    };
    const envelope = this.protocol.newEnvelope(
      "body_node_admission_result",
      this.scope,
      result,
      challengeFrame.correlationId,
      Date.now(),
    );
    const refusal = this.protocol.validateBridgeMessage(envelope, this.scope, Date.now());
    if (refusal !== null) throw runnerError(`host_admission_result_invalid:${refusal}`);
    const response = await this.command("admit_result", { frame: envelope });
    if (response.ok !== true) throw runnerError(`admission_result_refused:${response.reasonCode}`);
    return response;
  }

  async processEvents() {
    const events = this.process.drainEvents();
    const processed = [];
    for (const event of events) {
      if (event.event === "bridge_frame") {
        const frame = this.validateHostFrame(event.frame, [
          "body_node_admission_challenge",
          "body_node_admission_grant",
          "body_node_admission_result",
          "catalog_update",
          "execution_receipt",
          "snapshot",
        ]);
        if (frame.type === "body_node_admission_challenge") await this.grantAdmission(frame);
        processed.push({ kind: "bridge_frame", frame });
        continue;
      }
      if (event.event === "execution_receipt") {
        const frame = this.validateHostFrame(event.frame, ["execution_receipt"]);
        const record = this.recordReceipt(frame.payload);
        processed.push({ kind: "execution_receipt", ...record });
        continue;
      }
      processed.push({ kind: event.event, data: event.data ?? null });
    }
    return processed;
  }

  async runProgramUntilSettled(programId, options = {}) {
    const maxFrames = options.maxFrames ?? 600;
    const profile = options.profile ?? null;
    const startReceipts = this.receipts.length;
    let status = null;
    let processed = [];
    let frame = 0;
    for (frame = 0; frame <= maxFrames; frame += 1) {
      const tickStarted = performance.now();
      const tickResponse = await this.command("tick", { count: 1 }, { timeoutMs: options.tickTimeoutMs ?? 5_000 });
      if (tickResponse.ok !== true) throw runnerError(`tick_refused:${tickResponse.reasonCode}`);
      if (profile !== null) profile.push(performance.now() - tickStarted);
      processed = processed.concat(await this.processEvents());
      status = await this.programStatus(programId);
      if (status.code !== "found" || status.snapshot === null)
        throw runnerError(`program_status_missing:${status.code}`);
      if (status.snapshot.state !== "active") break;
    }
    if (status?.snapshot?.state === "active")
      throw runnerError(`program_not_settled:${programId}:frames=${String(maxFrames)}`);
    const settleTick = await this.command("tick", { count: 1 }, { timeoutMs: options.tickTimeoutMs ?? 5_000 });
    if (settleTick.ok !== true) throw runnerError(`tick_refused:${settleTick.reasonCode}`);
    processed = processed.concat(await this.processEvents());
    const stepReceipts = this.receipts.slice(startReceipts);
    return {
      programId,
      frames: Math.min(frame, maxFrames),
      settleFrames: 1,
      status: status.snapshot,
      receipts: stepReceipts,
      events: processed,
    };
  }
}

export async function openHeadlessRunner(options = {}) {
  const workerDll = resolveWorkerDll(options);
  if (options.skipBuild !== true) ensureWorkerBuilt();
  if (!existsSync(workerDll)) throw runnerError(`worker_missing:${workerDll}`);
  const modDll = options.modDll ?? join(dirname(workerDll), "GameBuddy.Stardew.dll");
  if (!existsSync(modDll)) throw runnerError(`mod_dll_missing:${modDll}`);
  const actionSurfacePath = options.actionSurfacePath ?? ACTION_SURFACE_PATH;
  const surface = readActionSurface(actionSurfacePath);
  const expectedIdentity = {
    protocolVersion: await expectedProtocolVersion(),
    workerBuildHash: sha256File(workerDll),
    modDllIdentity: sha256File(modDll),
    actionSurfaceRevision: surface.catalogRevision,
  };
  const expectation = options.expectedIdentity ?? expectedIdentity;
  const processSupervisor = new HeadlessNdjsonProcess({
    command: options.command ?? "dotnet",
    args: options.args ?? [workerDll],
    cwd: options.cwd ?? REPOSITORY_ROOT,
    env: options.env ?? {},
    maxLineBytes: options.maxLineBytes,
  });
  let ready;
  const readyStartedAt = performance.now();
  try {
    ready = await processSupervisor.start();
    assertWorkerIdentity(ready, expectation);
  } catch (error) {
    error.expectedIdentity = expectation;
    await processSupervisor.killExact("handshake_failed");
    throw error;
  }
  const readyMs = performance.now() - readyStartedAt;
  const [protocol, strict, bodyProgramScript, completionJudge] = await Promise.all([
    loadHostTestModule("extensions/stardew/bridge/protocol.js"),
    loadHostTestModule("strict-bridge-json.js"),
    loadHostTestModule("extensions/stardew/tools/body-program-script.js"),
    loadCompletionContractJudge(),
  ]);
  const runner = new HeadlessActionRunner({
    process: processSupervisor,
    protocol,
    strict,
    bodyProgramScript,
    completionJudge,
    surface,
    expectedIdentity,
    sessionToken: options.sessionToken,
  });
  runner.ready = ready;
  runner.readyMs = readyMs;
  return runner;
}

HeadlessActionRunner.prototype.stop = async function stop() {
  const shutdownCommand = this.commandEnvelope("shutdown", {});
  return this.process.stop({ shutdownCommand });
};

export function createFailureAttribution(scenario, identity) {
  return {
    scenarioId: typeof scenario?.scenarioId === "string" ? scenario.scenarioId : null,
    seed: typeof scenario?.seed === "number" ? scenario.seed : null,
    templateVersion:
      typeof scenario?.fixtureTemplate === "string"
        ? scenario.fixtureTemplate
        : typeof scenario?.version === "number"
          ? scenario.version
          : null,
    frame: 0,
    actionRequest: null,
    modReceipt: null,
    hostCompileResult: null,
    protocolVersion: identity?.protocolVersion ?? null,
    workerBuildHash: identity?.workerBuildHash ?? null,
    failedInvariant: null,
  };
}

function evaluateReceiptInvariant(invariant, stepReceipts) {
  return stepReceipts.some(
    (record) => record.receipt.state === invariant.state && record.receipt.reasonCode === invariant.reasonCode,
  );
}

function snapshotHasSoilTarget(snapshot, invariant) {
  const rows = Array.isArray(snapshot?.soilTiles) ? snapshot.soilTiles : [];
  return rows.some((row) => row?.x === invariant.x && row?.y === invariant.y);
}

const TILE_INVARIANT_FEATURES = new Set(["soil_target_present", "soil_target_absent"]);

function evaluateTileInvariant(invariant, snapshot) {
  if (!TILE_INVARIANT_FEATURES.has(invariant.feature)) return false;
  const present = snapshotHasSoilTarget(snapshot, invariant);
  if (invariant.feature === "soil_target_present") return present;
  return !present;
}

export function safeRemoveOwnedTempRoot(root) {
  const resolved = resolve(root);
  const tmpRoot = resolve(tmpdir());
  if (!(resolved.startsWith(tmpRoot) && resolved.includes("gamebuddy-headless-action-")))
    throw runnerError(`temp_root_not_owned:${root}`);
  rmSync(resolved, { recursive: true, force: false });
  if (existsSync(resolved)) throw runnerError(`temp_root_survived_cleanup:${root}`);
}

export async function runHeadlessScenario(options) {
  const scenario = options.scenario;
  const attribution = createFailureAttribution(scenario, null);
  const verdict = validateScenario(scenario);
  if (!verdict.ok) {
    attribution.failedInvariant = "scenario_invalid";
    const error = runnerError(`scenario_invalid:${verdict.errors.join(",")}`);
    error.attribution = attribution;
    throw error;
  }

  const runRoot = mkdtempSync(join(options.tempRootParent ?? tmpdir(), "gamebuddy-headless-action-"));
  let runner = null;
  try {
    runner = await openHeadlessRunner({
      ...options,
      env: { ...(options.env ?? {}), GAMEBUDDY_HEADLESS_RUN_ROOT: runRoot },
    });
    Object.assign(attribution, {
      protocolVersion: runner.expectedIdentity.protocolVersion,
      workerBuildHash: runner.expectedIdentity.workerBuildHash,
    });
    const initialization = await runner.initializeScenario(scenario);
    await runner.authenticate();
    let observation = await runner.observe({ light: false });
    const observations = [observation.snapshot];
    const steps = [];

    for (const step of scenario.actionSteps ?? []) {
      const compiled = runner.compilePlanStep(step, observation.snapshot);
      attribution.hostCompileResult = {
        status: compiled.status,
        reasonCode: compiled.reasonCode ?? null,
        programId: null,
      };
      if (compiled.status === "refused") {
        attribution.failedInvariant = step.expectedInvariant ?? null;
        const error = runnerError(`host_compile_refused:${compiled.reasonCode}`, { compiled });
        error.attribution = attribution;
        throw error;
      }
      const submitted = await runner.submitProgram(compiled);
      attribution.actionRequest = submitted.candidate;
      attribution.hostCompileResult.programId = submitted.programId;
      attribution.hostCompileResult.submitCode = submitted.result.code;
      if (submitted.result.code !== "accepted" && submitted.result.code !== "idempotent")
        throw runnerError(`program_submit_refused:${submitted.result.code}`);
      const settled = await runner.runProgramUntilSettled(submitted.programId, {
        maxFrames: options.maxFrames ?? 600,
        profile: options.profile?.programFrames ?? null,
      });
      attribution.frame = runner.lastFrameCount;
      if (settled.receipts.length > 0) attribution.modReceipt = settled.receipts.at(-1).receipt;
      for (const invariant of (scenario.expectedInvariants ?? []).filter(
        (candidate) => candidate.kind === "receipt_terminal" && candidate.stepId === step.id,
      )) {
        if (!evaluateReceiptInvariant(invariant, settled.receipts)) {
          attribution.failedInvariant = invariant;
          const error = runnerError(
            `receipt_invariant_failed:${invariant.stepId}:expected=${invariant.state}/${invariant.reasonCode};observed=${settled.receipts
              .map((record) => `${record.receipt.state}/${record.receipt.reasonCode}`)
              .join(",")}`,
            { settled },
          );
          error.attribution = attribution;
          throw error;
        }
      }
      observation = await runner.observe({ light: false });
      observations.push(observation.snapshot);
      steps.push({
        id: step.id,
        actionId: step.actionId,
        programId: submitted.programId,
        compiled,
        submit: submitted.result,
        settled,
        observation: observation.snapshot,
      });
    }

    for (const invariant of (scenario.expectedInvariants ?? []).filter(
      (candidate) => candidate.kind === "tile_feature",
    )) {
      if (!evaluateTileInvariant(invariant, observation.snapshot)) {
        attribution.failedInvariant = invariant;
        const error = runnerError(
          `tile_invariant_failed:${invariant.feature}@${String(invariant.x)},${String(invariant.y)}`,
        );
        error.attribution = attribution;
        throw error;
      }
    }

    return {
      ok: true,
      scenarioId: scenario.scenarioId,
      initialization,
      helloAck: runner.helloAck,
      observations,
      steps,
      receipts: runner.receipts,
      attribution,
    };
  } catch (error) {
    if (error.expectedIdentity !== undefined) {
      attribution.protocolVersion = error.expectedIdentity.protocolVersion ?? null;
      attribution.workerBuildHash = error.expectedIdentity.workerBuildHash ?? null;
    }
    error.attribution = error.attribution ?? attribution;
    throw error;
  } finally {
    if (runner !== null) {
      try {
        await runner.stop();
      } catch {}
    }
    try {
      safeRemoveOwnedTempRoot(runRoot);
    } catch {}
  }
}

export async function readProcessMetrics(runner) {
  const response = await runner.command("metrics", {});
  if (response.ok !== true) throw runnerError(`metrics_refused:${response.reasonCode}`);
  return response.data;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const scenarioPath = process.argv[2];
  if (scenarioPath === undefined) {
    process.stderr.write("usage: node tools/eval/stardew/headless-action-runner.mjs <scenario.json>\n");
    process.exit(2);
  }
  const scenario = JSON.parse(readFileSync(scenarioPath, "utf8"));
  const result = await runHeadlessScenario({ scenario });
  process.stdout.write(`${JSON.stringify(result.attribution)}\n`);
}

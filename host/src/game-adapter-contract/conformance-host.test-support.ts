import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import type { TerminalExecutionState } from "../terminal-execution-states.generated.js";
import type {
  ActionExecutePayload,
  ActionReceiptPayload,
  CatalogPublishPayload,
  GameAdapterWireMessage,
  GameAdapterWireMessageOf,
  ObservationQueryPayload,
  SideEffectRecord,
  SpeechDeliverPayload,
  WelcomePayload,
} from "./adapter-conformance-fixture.js";
import { validateAdapterData } from "./adapter-schema.js";
import { GAME_ADAPTER_PROTOCOL, validateGameAdapterMessage } from "./contract.js";

const REQUEST_TIMEOUT_MS = 5_000;
const CHILD_CLOSE_TIMEOUT_MS = 2_000;

type AdapterInitiatedType = "hello" | "session.claim" | "catalog.publish" | "observation";
type ObservationReply = GameAdapterWireMessageOf<"observation.result"> | GameAdapterWireMessageOf<"error">;

type PendingRequest = Readonly<{
  resolve: (message: GameAdapterWireMessage) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}>;

type EventWaiter = Readonly<{
  type: AdapterInitiatedType;
  resolve: (message: GameAdapterWireMessage) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}>;

export type ProgramNodeSpec = Readonly<{
  nodeId: string;
  actionId: string;
  actionVersion: number;
  arguments: Record<string, unknown>;
  dependsOn?: readonly string[];
  orderedAfter?: readonly string[];
}>;

export type ProgramNodeOutcome = Readonly<{
  status: TerminalExecutionState;
  receipt?: ActionReceiptPayload;
}>;

export type ProgramRunResult = Readonly<{
  programStatus: TerminalExecutionState;
  scheduledNodeIds: readonly string[];
  nodes: Readonly<Record<string, ProgramNodeOutcome>>;
}>;

export type RunProgramOptions = Readonly<{
  stopEpoch?: number;
  shouldStop?: () => boolean;
  onNodeSent?: (node: ProgramNodeSpec) => Promise<void> | void;
}>;

type NodeState = {
  readonly spec: ProgramNodeSpec;
  state: "pending" | "running" | "terminal";
  status: TerminalExecutionState | undefined;
  receipt: ActionReceiptPayload | undefined;
};

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    timer.unref();
  });
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  if (child.signalCode !== null) return Promise.resolve(null);
  return new Promise((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
}

export class AdapterConformanceHost {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #rootDirectory: string;
  readonly #journalPath: string;
  readonly #pendingRequests = new Map<string, PendingRequest>();
  readonly #eventWaiters: EventWaiter[] = [];
  readonly #eventQueue: GameAdapterWireMessage[] = [];
  readonly #sentFrames: GameAdapterWireMessage[] = [];
  readonly #receivedFrames: GameAdapterWireMessage[] = [];
  readonly #observationKinds = new Map<string, unknown>();
  readonly #catalogActions = new Map<string, CatalogPublishPayload["actions"][number]>();
  #requestSequence = 0;
  #boundSessionId: string | undefined;
  #stderr = "";
  #violation: Error | undefined;
  #closing = false;
  #closed = false;
  #exitCode: number | null = null;

  private constructor(child: ChildProcessWithoutNullStreams, rootDirectory: string, journalPath: string) {
    this.#child = child;
    this.#rootDirectory = rootDirectory;
    this.#journalPath = journalPath;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => this.#handleLine(line));
    child.stderr.on("data", (chunk: Buffer) => {
      this.#stderr += chunk.toString("utf8");
    });
    child.stdin.on("error", (error: Error) => this.#fail(new Error(`fake_adapter_stdin_error:${error.message}`)));
    child.on("exit", (code, signal) => {
      this.#exitCode = code;
      if (!this.#closing) {
        this.#fail(new Error(`fake_adapter_exited_unexpectedly:${String(code ?? signal ?? "unknown")}`));
      }
    });
  }

  static async launch(): Promise<AdapterConformanceHost> {
    const rootDirectory = await mkdtemp(join(tmpdir(), "gb-game-adapter-conformance-"));
    const journalPath = join(rootDirectory, "side-effects.jsonl");
    await writeFile(journalPath, "", "utf8");
    const fixturePath = fileURLToPath(new URL("./fake-adapter.fixture-worker.test-support.js", import.meta.url));
    const child = spawn(process.execPath, [fixturePath, journalPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    return new AdapterConformanceHost(child, rootDirectory, journalPath);
  }

  get sentFrames(): readonly GameAdapterWireMessage[] {
    return this.#sentFrames;
  }

  get receivedFrames(): readonly GameAdapterWireMessage[] {
    return this.#receivedFrames;
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  stderrText(): string {
    return this.#stderr;
  }

  kill(signal: NodeJS.Signals = "SIGKILL"): void {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) return;
    this.#child.kill(signal);
  }

  async readSideEffects(): Promise<readonly SideEffectRecord[]> {
    const text = await readFile(this.#journalPath, "utf8");
    return text
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as SideEffectRecord);
  }

  sendWelcome(replyTo: string, payload: WelcomePayload): GameAdapterWireMessageOf<"welcome"> {
    return this.#writeFrame({
      protocol: GAME_ADAPTER_PROTOCOL,
      type: "welcome",
      requestId: this.#nextRequestId(),
      replyTo,
      payload,
    }) as GameAdapterWireMessageOf<"welcome">;
  }

  sendSessionBind(replyTo: string, sessionId: string): GameAdapterWireMessageOf<"session.bind"> {
    const frame = this.#writeFrame({
      protocol: GAME_ADAPTER_PROTOCOL,
      type: "session.bind",
      requestId: this.#nextRequestId(),
      replyTo,
      payload: { sessionId },
    }) as GameAdapterWireMessageOf<"session.bind">;
    this.#boundSessionId = sessionId;
    return frame;
  }

  async executeActionReply(
    payload: ActionExecutePayload,
  ): Promise<GameAdapterWireMessageOf<"action.receipt"> | GameAdapterWireMessageOf<"error">> {
    const response = await this.#request("action.execute", payload, this.#requireSessionId());
    if (response.type === "error") return response;
    if (response.type !== "action.receipt") {
      throw new Error(`expected_action_receipt:${response.type}`);
    }
    if (response.payload.catalogRevision !== payload.catalogRevision) {
      throw new Error("action_receipt_catalog_revision_mismatch");
    }
    if (
      response.payload.actionId !== payload.actionId ||
      response.payload.actionVersion !== payload.actionVersion ||
      response.payload.actionIdempotencyKey !== payload.actionIdempotencyKey ||
      !isDeepStrictEqual(response.payload.programContext, payload.programContext)
    ) {
      throw new Error("action_receipt_does_not_correlate_with_request");
    }
    return response;
  }

  async executeAction(payload: ActionExecutePayload): Promise<GameAdapterWireMessageOf<"action.receipt">> {
    const response = await this.executeActionReply(payload);
    if (response.type !== "action.receipt") {
      throw new Error(`expected_action_receipt:${response.type}`);
    }
    return response;
  }

  async stop(payload: { stopEpoch: number; reason: string }): Promise<GameAdapterWireMessageOf<"stop.settled">> {
    const response = await this.#request("session.stop", payload);
    if (response.type !== "stop.settled") {
      throw new Error(`expected_stop_settled:${response.type}`);
    }
    if (response.payload.stopEpoch !== payload.stopEpoch) {
      throw new Error("stop_settled_epoch_mismatch");
    }
    return response;
  }

  async query(payload: ObservationQueryPayload): Promise<ObservationReply> {
    const response = await this.#request("observation.query", payload, this.#requireSessionId());
    if (response.type === "observation.result") {
      if (response.payload.queryId !== payload.queryId || response.payload.kind !== payload.kind) {
        throw new Error("observation_result_does_not_correlate_with_query");
      }
      return response;
    }
    if (response.type === "error") return response;
    throw new Error(`expected_observation_result_or_error:${response.type}`);
  }

  async deliverSpeech(payload: SpeechDeliverPayload): Promise<GameAdapterWireMessageOf<"speech.delivered">> {
    const response = await this.#request("speech.deliver", payload, this.#requireSessionId());
    if (response.type !== "speech.delivered") {
      throw new Error(`expected_speech_delivered:${response.type}`);
    }
    if (response.payload.deliveryId !== payload.deliveryId) {
      throw new Error("speech_delivered_does_not_correlate_with_request");
    }
    return response;
  }

  async nextEvent<TType extends AdapterInitiatedType>(
    type: TType,
  ): Promise<Extract<GameAdapterWireMessage, { type: TType }>> {
    this.#assertHealthy();
    const queuedIndex = this.#eventQueue.findIndex((message) => message.type === type);
    if (queuedIndex >= 0) {
      const [message] = this.#eventQueue.splice(queuedIndex, 1);
      return message as Extract<GameAdapterWireMessage, { type: TType }>;
    }
    return await new Promise((resolve, reject) => {
      const waiter: EventWaiter = {
        type,
        resolve: (message) => resolve(message as Extract<GameAdapterWireMessage, { type: TType }>),
        reject,
        timer: setTimeout(() => {
          const index = this.#eventWaiters.indexOf(waiter);
          if (index >= 0) this.#eventWaiters.splice(index, 1);
          reject(new Error(`adapter_event_timeout:${type}`));
        }, REQUEST_TIMEOUT_MS),
      };
      this.#eventWaiters.push(waiter);
    });
  }

  async close(): Promise<number | null> {
    if (this.#closed) return this.#exitCode;
    this.#closing = true;
    this.#rejectAll(new Error("fake_adapter_closed"));
    this.#child.stdin.end();
    const exited = await Promise.race([
      waitForExit(this.#child).then(() => true),
      delay(CHILD_CLOSE_TIMEOUT_MS).then(() => false),
    ]);
    if (!exited) {
      this.#child.kill();
      await Promise.race([waitForExit(this.#child), delay(CHILD_CLOSE_TIMEOUT_MS)]);
    }
    this.#closed = true;
    await rm(this.#rootDirectory, { recursive: true, force: true });
    return this.#exitCode;
  }

  #nextRequestId(): string {
    this.#requestSequence += 1;
    return `host_${this.#requestSequence}`;
  }

  #requireSessionId(): string {
    if (this.#boundSessionId === undefined) throw new Error("host_session_not_bound");
    return this.#boundSessionId;
  }

  #assertHealthy(): void {
    if (this.#violation !== undefined) throw this.#violation;
  }

  async #request(
    type: "action.execute" | "session.stop" | "observation.query" | "speech.deliver",
    payload:
      | Record<string, unknown>
      | ActionExecutePayload
      | ObservationQueryPayload
      | SpeechDeliverPayload
      | { stopEpoch: number; reason: string },
    sessionId?: string,
  ): Promise<GameAdapterWireMessage> {
    this.#assertHealthy();
    const requestId = this.#nextRequestId();
    const frame = {
      protocol: GAME_ADAPTER_PROTOCOL,
      type,
      requestId,
      ...(sessionId !== undefined ? { sessionId } : {}),
      payload,
    };
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingRequests.delete(requestId);
        reject(new Error(`host_request_timeout:${type}`));
      }, REQUEST_TIMEOUT_MS);
      this.#pendingRequests.set(requestId, { resolve, reject, timer });
      try {
        this.#writeFrame(frame);
      } catch (error) {
        clearTimeout(timer);
        this.#pendingRequests.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  #writeFrame(frame: Record<string, unknown>): GameAdapterWireMessage {
    this.#assertHealthy();
    const validation = validateGameAdapterMessage(frame);
    if (!validation.ok) {
      throw new Error(`host_outgoing_frame_invalid:${validation.reasons.join(",")}`);
    }
    const message = frame as GameAdapterWireMessage;
    this.#sentFrames.push(message);
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
    return message;
  }

  #acceptAdapterDeclarationsAndValidateData(message: GameAdapterWireMessage): Error | undefined {
    if (message.type === "hello") {
      this.#observationKinds.clear();
      for (const kind of message.payload.observationKinds) this.#observationKinds.set(kind.kind, kind.result);
      return undefined;
    }
    if (message.type === "catalog.publish") {
      this.#catalogActions.clear();
      for (const action of message.payload.actions) this.#catalogActions.set(`${action.id}@${action.version}`, action);
      return undefined;
    }
    const issueError = (issues: ReturnType<typeof validateAdapterData>): Error | undefined =>
      issues.length === 0
        ? undefined
        : new Error(
            `adapter_frame_schema_invalid:${issues
              .slice(0, 4)
              .map((entry) => `${entry.path}:${entry.code}`)
              .join(",")}`,
          );
    if (message.type === "observation" || message.type === "observation.result") {
      const resultSchema = this.#observationKinds.get(message.payload.kind);
      if (resultSchema === undefined) return new Error(`adapter_observation_kind_undeclared:${message.payload.kind}`);
      return issueError(validateAdapterData(resultSchema, message.payload.data, "$.payload.data"));
    }
    if (message.type === "action.receipt") {
      const descriptor = this.#catalogActions.get(`${message.payload.actionId}@${message.payload.actionVersion}`);
      if (descriptor === undefined)
        return new Error(`adapter_action_undeclared:${message.payload.actionId}@${message.payload.actionVersion}`);
      if (message.payload.result === undefined) return undefined;
      return issueError(validateAdapterData(descriptor.resultSchema, message.payload.result, "$.payload.result"));
    }
    return undefined;
  }

  #handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.#fail(new Error("adapter_frame_not_json"));
      return;
    }
    const validation = validateGameAdapterMessage(parsed);
    if (!validation.ok) {
      this.#fail(new Error(`adapter_frame_invalid:${validation.reasons.join(",")}`));
      return;
    }
    const message = parsed as GameAdapterWireMessage;
    const validationError = this.#acceptAdapterDeclarationsAndValidateData(message);
    if (validationError !== undefined) {
      this.#fail(validationError);
      return;
    }
    this.#receivedFrames.push(message);
    const replyTo = "replyTo" in message ? message.replyTo : undefined;
    if (replyTo !== undefined) {
      const pending = this.#pendingRequests.get(replyTo);
      if (pending === undefined) {
        this.#fail(new Error(`unexpected_adapter_reply:${replyTo}`));
        return;
      }
      clearTimeout(pending.timer);
      this.#pendingRequests.delete(replyTo);
      pending.resolve(message);
      return;
    }
    if (
      message.type !== "hello" &&
      message.type !== "session.claim" &&
      message.type !== "catalog.publish" &&
      message.type !== "observation"
    ) {
      this.#fail(new Error(`unexpected_adapter_frame:${message.type}`));
      return;
    }
    const waiterIndex = this.#eventWaiters.findIndex((waiter) => waiter.type === message.type);
    if (waiterIndex >= 0) {
      const [waiter] = this.#eventWaiters.splice(waiterIndex, 1);
      if (waiter !== undefined) {
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
      return;
    }
    this.#eventQueue.push(message);
  }

  #fail(error: Error): void {
    if (this.#violation === undefined) this.#violation = error;
    this.#rejectAll(error);
  }

  #rejectAll(error: Error): void {
    for (const [requestId, pending] of this.#pendingRequests) {
      clearTimeout(pending.timer);
      this.#pendingRequests.delete(requestId);
      pending.reject(error);
    }
    for (const waiter of this.#eventWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }
}

function assertProgramGraph(programId: string, nodes: readonly ProgramNodeSpec[]): void {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.nodeId)) throw new Error(`program_node_duplicated:${programId}:${node.nodeId}`);
    ids.add(node.nodeId);
  }
  for (const node of nodes) {
    for (const dependency of [...(node.dependsOn ?? []), ...(node.orderedAfter ?? [])]) {
      if (!ids.has(dependency)) {
        throw new Error(`program_dependency_unknown:${programId}:${node.nodeId}->${dependency}`);
      }
      if (dependency === node.nodeId) {
        throw new Error(`program_dependency_self:${programId}:${node.nodeId}`);
      }
    }
  }
}

function isSatisfiedStatus(status: TerminalExecutionState | undefined): boolean {
  return status === "succeeded" || status === "partially_succeeded";
}

function projectProgramStatus(statuses: readonly TerminalExecutionState[], stopped: boolean): TerminalExecutionState {
  if (stopped) return "cancelled";
  if (statuses.some((status) => status === "uncertain")) return "uncertain";
  if (statuses.some((status) => status === "failed" || status === "rejected")) return "failed";
  if (statuses.some((status) => status === "blocked")) return "blocked";
  if (statuses.every((status) => status === "succeeded" || status === "partially_succeeded")) return "succeeded";
  return "cancelled";
}

/** Host-owned scheduler: every node becomes exactly one single-node action.execute, never a program-level message. */
function validateCatalogCoverage(
  programId: string,
  catalog: CatalogPublishPayload,
  nodes: readonly ProgramNodeSpec[],
): void {
  const declaredActions = new Set(catalog.actions.map((action) => `${action.id}@${action.version}`));
  for (const node of nodes) {
    const key = `${node.actionId}@${node.actionVersion}`;
    if (!declaredActions.has(key)) {
      throw new Error(`program_action_not_in_catalog:${programId}:${node.nodeId}:${key}`);
    }
  }
}

function stateLookup(states: ReadonlyMap<string, NodeState>, programId: string) {
  return (nodeId: string): NodeState => {
    const state = states.get(nodeId);
    if (state === undefined) throw new Error(`program_node_missing:${programId}:${nodeId}`);
    return state;
  };
}

function markBlockedNodes(states: ReadonlyMap<string, NodeState>, stateOf: (nodeId: string) => NodeState): void {
  let propagated = true;
  while (propagated) {
    propagated = false;
    for (const node of states.values()) {
      if (node.state !== "pending") continue;
      const blocked = (node.spec.dependsOn ?? []).some((dependency) => {
        const dependencyState = stateOf(dependency);
        return dependencyState.state === "terminal" && !isSatisfiedStatus(dependencyState.status);
      });
      if (!blocked) continue;
      node.state = "terminal";
      node.status = "blocked";
      propagated = true;
    }
  }
}

function isReadyNode(node: NodeState, stateOf: (nodeId: string) => NodeState): boolean {
  if (node.state !== "pending") return false;
  const dependsOnSatisfied = (node.spec.dependsOn ?? []).every((dependency) => {
    const dependencyState = stateOf(dependency);
    return dependencyState.state === "terminal" && isSatisfiedStatus(dependencyState.status);
  });
  const orderedAfterTerminal = (node.spec.orderedAfter ?? []).every(
    (dependency) => stateOf(dependency).state === "terminal",
  );
  return dependsOnSatisfied && orderedAfterTerminal;
}

function findReadyNode(
  states: ReadonlyMap<string, NodeState>,
  stateOf: (nodeId: string) => NodeState,
  programId: string,
): NodeState {
  const ready = [...states.values()].find((node) => isReadyNode(node, stateOf));
  if (ready === undefined) throw new Error(`program_graph_cycle_or_stall:${programId}`);
  return ready;
}

function cancelPendingNodes(states: ReadonlyMap<string, NodeState>): void {
  for (const node of states.values()) {
    if (node.state !== "pending") continue;
    node.state = "terminal";
    node.status = "cancelled";
  }
}

async function dispatchNode(
  host: AdapterConformanceHost,
  programId: string,
  catalogRevision: number,
  ready: NodeState,
  options: RunProgramOptions,
  scheduledNodeIds: string[],
): Promise<void> {
  ready.state = "running";
  scheduledNodeIds.push(ready.spec.nodeId);
  const receiptPromise = host.executeAction({
    actionId: ready.spec.actionId,
    actionVersion: ready.spec.actionVersion,
    catalogRevision,
    arguments: ready.spec.arguments,
    actionIdempotencyKey: `act_${programId}_${ready.spec.nodeId}`,
    programContext: { programId, nodeId: ready.spec.nodeId },
    deadlineMs: 2_000,
    stopEpoch: options.stopEpoch ?? 0,
  });
  await options.onNodeSent?.(ready.spec);
  const receipt = await receiptPromise;
  ready.state = "terminal";
  ready.status = receipt.payload.status;
  ready.receipt = receipt.payload;
}

function collectProgramOutcomes(states: ReadonlyMap<string, NodeState>, programId: string) {
  const outcomes: [string, ProgramNodeOutcome][] = [];
  for (const node of states.values()) {
    if (node.status === undefined) {
      throw new Error(`program_node_unsettled:${programId}:${node.spec.nodeId}`);
    }
    outcomes.push([
      node.spec.nodeId,
      node.receipt === undefined ? { status: node.status } : { status: node.status, receipt: node.receipt },
    ]);
  }
  return outcomes;
}

export async function runHostProgram(
  host: AdapterConformanceHost,
  catalog: CatalogPublishPayload,
  programId: string,
  nodes: readonly ProgramNodeSpec[],
  options: RunProgramOptions = {},
): Promise<ProgramRunResult> {
  assertProgramGraph(programId, nodes);
  validateCatalogCoverage(programId, catalog, nodes);
  const states = new Map<string, NodeState>(
    nodes.map((spec) => [spec.nodeId, { spec, state: "pending", status: undefined, receipt: undefined }]),
  );
  const stateOf = stateLookup(states, programId);
  const scheduledNodeIds: string[] = [];
  let stopped = false;
  for (;;) {
    stopped ||= options.shouldStop?.() === true;
    if (stopped) {
      cancelPendingNodes(states);
      break;
    }
    markBlockedNodes(states, stateOf);
    if ([...states.values()].every((node) => node.state === "terminal")) break;
    await dispatchNode(
      host,
      programId,
      catalog.catalogRevision,
      findReadyNode(states, stateOf, programId),
      options,
      scheduledNodeIds,
    );
  }
  const outcomes = collectProgramOutcomes(states, programId);
  return {
    programStatus: projectProgramStatus(
      outcomes.map(([, outcome]) => outcome.status),
      stopped,
    ),
    scheduledNodeIds,
    nodes: Object.freeze(Object.fromEntries(outcomes)),
  };
}

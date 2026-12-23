import { validateAdapterActionArguments } from "../game-adapter-contract/adapter-schema.js";
import type { IntegrationActionPolicy } from "../game-integration-adapter.js";
import type { TerminalExecutionState } from "../terminal-execution-states.generated.js";
import type {
  GameAdapterActionReceipt,
  GameAdapterActionRequest,
  GameAdapterCatalogDescriptor,
  GameAdapterProcessHost,
} from "./adapter-process.js";

/**
 * Host-owned single-node scheduler for one ActionProgram DAG over an external Adapter bridge.
 *
 * Side-effect boundaries:
 * - The whole graph, catalog coverage, arguments, policy and execution bounds are validated before the first
 *   `action.execute` frame. A denied node rejects the entire program during preflight, so no node is dispatched.
 *   External adapter `policyTags` are the generic policy labels matched by `deniedFamilies`.
 * - A catalog revision change observed before scheduling the next node fails the remaining program with
 *   `program_catalog_revision_changed`. Already-dispatched nodes keep their receipts, undispatched nodes
 *   are never rebound, retried or sent on the new revision.
 */

export type ProgramNodeSpec = Readonly<{
  nodeId: string;
  actionId: string;
  actionVersion: number;
  arguments: Readonly<Record<string, unknown>>;
  dependsOn?: readonly string[];
  orderedAfter?: readonly string[];
  deadlineMs?: number;
}>;

export type ProgramNodeOutcome = Readonly<{
  status: TerminalExecutionState;
  receipt?: GameAdapterActionReceipt;
}>;

export type ActionProgramResult = Readonly<{
  programStatus: TerminalExecutionState;
  scheduledNodeIds: readonly string[];
  nodes: Readonly<Record<string, ProgramNodeOutcome>>;
}>;

export type ActionProgramRequest = Readonly<{
  programId: string;
  nodes: readonly ProgramNodeSpec[];
}>;

export type ActionProgramOptions = Readonly<{
  deadlineMs?: number;
  stopEpoch?: number;
  shouldStop?: () => boolean;
  signal?: AbortSignal;
  onNodeSent?: (node: ProgramNodeSpec) => Promise<void> | void;
  policy?: IntegrationActionPolicy;
}>;

const PROGRAM_STOP_POLL_INTERVAL_MS = 25; // policy-anchor: contracts/policy-bounds.v1.json PROGRAM_STOP_POLL_INTERVAL_MS=25

type StopWatcher = Readonly<{ triggered: Promise<void>; dispose: () => void }>;

function createStopWatcher(options: ActionProgramOptions): StopWatcher {
  let triggered = false;
  let resolveTriggered!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveTriggered = resolve;
  });
  const trigger = (): void => {
    if (triggered) return;
    triggered = true;
    resolveTriggered();
  };
  const signal = options.signal;
  const onAbort = (): void => trigger();
  if (signal !== undefined) {
    if (signal.aborted) queueMicrotask(trigger);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  let interval: ReturnType<typeof setInterval> | undefined;
  if (options.shouldStop !== undefined) {
    const shouldStop = options.shouldStop;
    interval = setInterval(() => {
      try {
        if (shouldStop() === true) trigger();
      } catch {
        trigger();
      }
    }, PROGRAM_STOP_POLL_INTERVAL_MS);
    interval.unref?.();
  }
  return {
    triggered: promise,
    dispose() {
      if (interval !== undefined) clearInterval(interval);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

type NodeState = {
  readonly spec: ProgramNodeSpec;
  state: "pending" | "running" | "terminal";
  status: TerminalExecutionState | undefined;
  receipt: GameAdapterActionReceipt | undefined;
};

function isSatisfiedStatus(status: TerminalExecutionState | undefined): boolean {
  return status === "succeeded" || status === "partially_succeeded";
}

function validateGraph(programId: string, nodes: readonly ProgramNodeSpec[]): void {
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
      if (dependency === node.nodeId) throw new Error(`program_dependency_self:${programId}:${node.nodeId}`);
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const visit = (nodeId: string): void => {
    if (visited.has(nodeId)) return;
    if (visiting.has(nodeId)) throw new Error(`program_graph_cycle:${programId}:${nodeId}`);
    visiting.add(nodeId);
    const node = byId.get(nodeId);
    if (node !== undefined) {
      for (const dependency of [...(node.dependsOn ?? []), ...(node.orderedAfter ?? [])]) visit(dependency);
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
  };
  for (const id of ids) visit(id);
}

function validateNodeArguments(
  programId: string,
  node: ProgramNodeSpec,
  descriptor: GameAdapterCatalogDescriptor,
): void {
  const issues = validateAdapterActionArguments(descriptor.inputSchema, node.arguments, "$.arguments");
  if (issues.length === 0) return;
  const detail = issues
    .slice(0, 4)
    .map((entry) => `${entry.path}:${entry.code}`)
    .join(",");
  throw new Error(`program_arguments_invalid:${programId}:${node.nodeId}:${detail}`);
}

function effectiveDeadlineMs(programId: string, node: ProgramNodeSpec, options: ActionProgramOptions): number {
  const deadlineMs = node.deadlineMs ?? options.deadlineMs;
  if (deadlineMs === undefined) throw new Error(`program_deadline_missing:${programId}:${node.nodeId}`);
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs <= 0) {
    throw new Error(`program_deadline_invalid:${programId}:${node.nodeId}`);
  }
  return deadlineMs;
}

function validateStopEpoch(programId: string, options: ActionProgramOptions): number {
  const stopEpoch = options.stopEpoch ?? 0;
  if (!Number.isSafeInteger(stopEpoch) || stopEpoch < 0) {
    throw new Error(`program_stop_epoch_invalid:${programId}`);
  }
  return stopEpoch;
}

function resolveCatalog(
  host: GameAdapterProcessHost,
  programId: string,
): Readonly<{ revision: number; descriptors: ReadonlyMap<string, GameAdapterCatalogDescriptor> }> {
  const catalog = host.catalog;
  const revision = host.catalogRevision;
  if (catalog === undefined || revision === undefined) {
    throw new Error(`program_catalog_unavailable:${programId}`);
  }
  const descriptors = new Map<string, GameAdapterCatalogDescriptor>();
  for (const action of catalog.actions) descriptors.set(`${action.id}@${String(action.version)}`, action);
  return { revision, descriptors };
}

function validateProgramAgainstCatalog(
  programId: string,
  nodes: readonly ProgramNodeSpec[],
  descriptors: ReadonlyMap<string, GameAdapterCatalogDescriptor>,
): void {
  for (const node of nodes) {
    const key = `${node.actionId}@${String(node.actionVersion)}`;
    const descriptor = descriptors.get(key);
    if (descriptor === undefined) {
      throw new Error(`program_action_not_in_catalog:${programId}:${node.nodeId}:${key}`);
    }
    validateNodeArguments(programId, node, descriptor);
  }
}

function validateActionPolicy(programId: string, policy: IntegrationActionPolicy | undefined): void {
  if (policy === undefined) return;
  if (
    typeof policy !== "object" ||
    policy === null ||
    policy.policyVersion !== 1 ||
    !Array.isArray(policy.deniedActions) ||
    !policy.deniedActions.every((entry) => typeof entry === "string") ||
    !Array.isArray(policy.deniedFamilies) ||
    !policy.deniedFamilies.every((entry) => typeof entry === "string")
  ) {
    throw new Error(`program_policy_invalid:${programId}`);
  }
}

function validateProgramPolicy(
  programId: string,
  nodes: readonly ProgramNodeSpec[],
  descriptors: ReadonlyMap<string, GameAdapterCatalogDescriptor>,
  policy: IntegrationActionPolicy | undefined,
): void {
  if (policy === undefined) return;
  const deniedActions = new Set(policy.deniedActions);
  const deniedFamilies = new Set(policy.deniedFamilies);
  for (const node of nodes) {
    if (deniedActions.has(node.actionId)) {
      throw new Error(`program_action_denied:${programId}:${node.nodeId}:action`);
    }
    const key = `${node.actionId}@${String(node.actionVersion)}`;
    const descriptor = descriptors.get(key);
    if (descriptor === undefined) {
      throw new Error(`program_action_not_in_catalog:${programId}:${node.nodeId}:${key}`);
    }
    const deniedTag = descriptor.policyTags.find((tag) => deniedFamilies.has(tag));
    if (deniedTag !== undefined) {
      throw new Error(`program_action_denied:${programId}:${node.nodeId}:tag:${deniedTag}`);
    }
  }
}

function assertCatalogRevisionUnchanged(
  host: GameAdapterProcessHost,
  programId: string,
  expectedRevision: number,
): void {
  const current = host.catalogRevision;
  if (current === expectedRevision) return;
  throw new Error(
    `program_catalog_revision_changed:${programId}:${String(expectedRevision)}:${String(current ?? "unavailable")}`,
  );
}

function markBlockedNodes(states: ReadonlyMap<string, NodeState>): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of states.values()) {
      if (node.state !== "pending") continue;
      const blocked = (node.spec.dependsOn ?? []).some((dependency) => {
        const predecessor = states.get(dependency);
        if (predecessor === undefined || predecessor.state !== "terminal") return false;
        return !isSatisfiedStatus(predecessor.status);
      });
      if (!blocked) continue;
      node.state = "terminal";
      node.status = "blocked";
      changed = true;
    }
  }
}

function isReadyNode(node: NodeState, states: ReadonlyMap<string, NodeState>): boolean {
  if (node.state !== "pending") return false;
  const dependsOnSatisfied = (node.spec.dependsOn ?? []).every((dependency) => {
    const predecessor = states.get(dependency);
    return predecessor !== undefined && predecessor.state === "terminal" && isSatisfiedStatus(predecessor.status);
  });
  const orderedAfterTerminal = (node.spec.orderedAfter ?? []).every(
    (dependency) => states.get(dependency)?.state === "terminal",
  );
  return dependsOnSatisfied && orderedAfterTerminal;
}

function findReadyNode(states: ReadonlyMap<string, NodeState>, programId: string): NodeState {
  const ready = [...states.values()].find((node) => isReadyNode(node, states));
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

function projectProgramStatus(statuses: readonly TerminalExecutionState[], stopped: boolean): TerminalExecutionState {
  if (statuses.some((status) => status === "uncertain")) return "uncertain";
  if (stopped) return "cancelled";
  if (statuses.some((status) => status === "failed" || status === "rejected")) return "failed";
  if (statuses.some((status) => status === "blocked")) return "blocked";
  if (statuses.every((status) => status === "succeeded" || status === "partially_succeeded")) return "succeeded";
  return "cancelled";
}

async function dispatchNode(
  host: GameAdapterProcessHost,
  programId: string,
  ready: NodeState,
  stopEpoch: number,
  nodeDeadlines: ReadonlyMap<string, number>,
  options: ActionProgramOptions,
  scheduledNodeIds: string[],
): Promise<boolean> {
  ready.state = "running";
  scheduledNodeIds.push(ready.spec.nodeId);
  const deadlineMs = nodeDeadlines.get(ready.spec.nodeId);
  if (deadlineMs === undefined) throw new Error(`program_deadline_missing:${programId}:${ready.spec.nodeId}`);
  const request: GameAdapterActionRequest = {
    actionId: ready.spec.actionId,
    actionVersion: ready.spec.actionVersion,
    arguments: ready.spec.arguments,
    actionIdempotencyKey: `act_${programId}_${ready.spec.nodeId}`,
    programContext: { programId, nodeId: ready.spec.nodeId },
    deadlineMs,
    stopEpoch,
  };
  const receiptPromise = host.executeAction(request);
  void receiptPromise.catch(() => undefined);
  await options.onNodeSent?.(ready.spec);
  const watcher = createStopWatcher(options);
  try {
    const receiptOutcome = receiptPromise.then(
      (receipt) => ({ kind: "receipt" as const, receipt }),
      (error: unknown) => ({ kind: "failed" as const, error }),
    );
    const first = await Promise.race([receiptOutcome, watcher.triggered.then(() => ({ kind: "stop" as const }))]);
    if (first.kind === "receipt") {
      ready.state = "terminal";
      ready.status = first.receipt.status;
      ready.receipt = first.receipt;
      return false;
    }
    if (first.kind === "failed") throw first.error;
    const stopSettled = host.stopSession({ stopEpoch, reason: `program_stop:${programId}`.slice(0, 128) }).then(
      () => ({ kind: "stopped" as const }),
      () => ({ kind: "stopped" as const }),
    );
    const second = await Promise.race([receiptOutcome, stopSettled]);
    ready.state = "terminal";
    if (second.kind === "receipt") {
      ready.status = second.receipt.status;
      ready.receipt = second.receipt;
      return true;
    }
    ready.status = "uncertain";
    ready.receipt = undefined;
    return true;
  } finally {
    watcher.dispose();
  }
}

function collectOutcomes(states: ReadonlyMap<string, NodeState>, programId: string): [string, ProgramNodeOutcome][] {
  const outcomes: [string, ProgramNodeOutcome][] = [];
  for (const node of states.values()) {
    if (node.status === undefined) throw new Error(`program_node_unsettled:${programId}:${node.spec.nodeId}`);
    outcomes.push([
      node.spec.nodeId,
      node.receipt === undefined
        ? Object.freeze({ status: node.status })
        : Object.freeze({ status: node.status, receipt: node.receipt }),
    ]);
  }
  return outcomes;
}

export async function runGameAdapterProgram(
  host: GameAdapterProcessHost,
  request: ActionProgramRequest,
  options: ActionProgramOptions = {},
): Promise<ActionProgramResult> {
  const { programId, nodes } = request;
  validateGraph(programId, nodes);
  const stopEpoch = validateStopEpoch(programId, options);
  const nodeDeadlines = new Map<string, number>();
  for (const node of nodes) nodeDeadlines.set(node.nodeId, effectiveDeadlineMs(programId, node, options));
  const { revision, descriptors } = resolveCatalog(host, programId);
  validateProgramAgainstCatalog(programId, nodes, descriptors);
  validateActionPolicy(programId, options.policy);
  validateProgramPolicy(programId, nodes, descriptors, options.policy);
  const states = new Map<string, NodeState>(
    nodes.map((spec) => [spec.nodeId, { spec, state: "pending", status: undefined, receipt: undefined }]),
  );
  const scheduledNodeIds: string[] = [];
  let stopped = false;
  for (;;) {
    stopped ||= options.shouldStop?.() === true || options.signal?.aborted === true;
    if (stopped) {
      cancelPendingNodes(states);
      break;
    }
    markBlockedNodes(states);
    if ([...states.values()].every((node) => node.state === "terminal")) break;
    assertCatalogRevisionUnchanged(host, programId, revision);
    stopped ||= await dispatchNode(
      host,
      programId,
      findReadyNode(states, programId),
      stopEpoch,
      nodeDeadlines,
      options,
      scheduledNodeIds,
    );
  }
  const outcomes = collectOutcomes(states, programId);
  const frozenNodes = Object.freeze(Object.fromEntries(outcomes));
  return Object.freeze({
    programStatus: projectProgramStatus(
      outcomes.map(([, outcome]) => outcome.status),
      stopped,
    ),
    scheduledNodeIds: Object.freeze([...scheduledNodeIds]),
    nodes: frozenNodes,
  });
}

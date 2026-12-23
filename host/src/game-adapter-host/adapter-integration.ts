import { randomUUID } from "node:crypto";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { GameConnection } from "../game-connection.js";
import {
  assertIntegrationAdapter,
  createIntegrationActionCatalog,
  DEFAULT_INTEGRATION_ACTION_POLICY,
  type GameIntegrationAdapter,
  type IntegrationActionCatalog,
  type IntegrationActionPolicy,
  type IntegrationExecutionReceipt,
  type IntegrationIdentityBinding,
  type IntegrationStateView,
  type IntegrationStatusDetails,
  type IntegrationToolContext,
} from "../game-integration-adapter.js";
import { TERMINAL_EXECUTION_STATES, type TerminalExecutionState } from "../terminal-execution-states.generated.js";
import {
  boundedToolName,
  createGameAdapterActionTools,
  defaultToolNamePrefix,
  validatedToolNamePrefix,
} from "./adapter-action-tools.js";
import type { GameAdapterObservationResult, GameAdapterProcessHost } from "./adapter-process.js";

export type ExternalAdapterGameIntegrationAdapterOptions = Readonly<{
  actorId: string;
  deadlineMs: number;
  toolNamePrefix?: string;
  stopEpoch?: number;
  policy?: IntegrationActionPolicy;
}>;

type VisibleActionList = ReturnType<IntegrationActionCatalog["visibleActions"]>;

const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/u;
const OPAQUE_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;
const ACTION_ID = /^[a-z][a-z0-9_.-]{0,127}$/u;
const REASON_CODE = /^[a-z][a-z0-9_]{0,127}$/u;
const TERMINAL_STATES: ReadonlySet<string> = new Set(TERMINAL_EXECUTION_STATES);
const OBSERVATION_TOOL_SUFFIX = "query_observation";
const MAX_OBSERVATION_KIND_CHARS = 64;
const MAX_CURSOR_CHARS = 256;
const MAX_RESULT_TEXT_CHARS = 8_192;
const EMPTY_TOOLS: readonly ToolDefinition[] = Object.freeze([]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifierArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= 128 &&
    value.every((entry) => typeof entry === "string" && IDENTIFIER.test(entry))
  );
}

function parseExternalAdapterPolicy(value: unknown): IntegrationActionPolicy {
  if (!isRecord(value) || value.policyVersion !== 1) {
    throw new Error("external_adapter_policy_invalid");
  }
  const deniedActions = value.deniedActions;
  const deniedFamilies = value.deniedFamilies;
  if (!(isIdentifierArray(deniedActions) && isIdentifierArray(deniedFamilies))) {
    throw new Error("external_adapter_policy_invalid");
  }
  return Object.freeze({
    policyVersion: 1 as const,
    deniedActions: Object.freeze([...new Set(deniedActions)]),
    deniedFamilies: Object.freeze([...new Set(deniedFamilies)]),
  });
}

function mapExternalAdapterReceipt(receipt: unknown): IntegrationExecutionReceipt | null {
  if (!isRecord(receipt)) return null;
  const {
    actionId,
    actionVersion,
    catalogRevision,
    actionIdempotencyKey,
    programContext,
    status,
    code,
    worldRevision,
  } = receipt;
  if (typeof actionId !== "string" || !ACTION_ID.test(actionId)) return null;
  if (typeof actionVersion !== "number" || !Number.isSafeInteger(actionVersion) || actionVersion < 1) return null;
  if (typeof catalogRevision !== "number" || !Number.isSafeInteger(catalogRevision) || catalogRevision < 1) return null;
  if (typeof actionIdempotencyKey !== "string" || !OPAQUE_ID.test(actionIdempotencyKey)) return null;
  if (typeof status !== "string" || !TERMINAL_STATES.has(status)) return null;
  if (code !== undefined && (typeof code !== "string" || !REASON_CODE.test(code))) return null;
  if (typeof worldRevision !== "number" || !Number.isSafeInteger(worldRevision) || worldRevision < 0) return null;
  let origin: Readonly<{ kind: "programme"; programId: string; nodeId: string }> | undefined;
  if (programContext !== undefined) {
    if (
      !isRecord(programContext) ||
      typeof programContext.programId !== "string" ||
      !OPAQUE_ID.test(programContext.programId) ||
      typeof programContext.nodeId !== "string" ||
      !OPAQUE_ID.test(programContext.nodeId)
    ) {
      return null;
    }
    origin = { kind: "programme", programId: programContext.programId, nodeId: programContext.nodeId };
  }
  const evidence = isRecord(receipt.evidence) ? receipt.evidence : null;
  return Object.freeze({
    requestId: actionIdempotencyKey,
    executionId: origin === undefined ? actionIdempotencyKey : `${origin.programId}:${origin.nodeId}`,
    actionId,
    ...(origin === undefined ? {} : { origin }),
    state: status as TerminalExecutionState,
    reasonCode: code ?? status,
    revision: worldRevision,
    evidence,
  });
}

function parseExternalAdapterReceipt(details: unknown): IntegrationExecutionReceipt | null {
  if (!isRecord(details)) return null;
  const node = details.node;
  if (!isRecord(node)) return null;
  return mapExternalAdapterReceipt(node.receipt);
}

function boundedObservationResultText(result: GameAdapterObservationResult): string {
  const json = JSON.stringify(result);
  if (json.length <= MAX_RESULT_TEXT_CHARS) return json;
  return JSON.stringify({
    truncated: true,
    omittedChars: json.length - MAX_RESULT_TEXT_CHARS,
    queryId: result.queryId,
    kind: result.kind,
    worldRevision: result.worldRevision,
    hasMore: result.hasMore,
  });
}

function createObservationQueryTool(host: GameAdapterProcessHost, name: string, deadlineMs: number): ToolDefinition {
  const parameters = Type.Object({
    kind: Type.String({ minLength: 1, maxLength: MAX_OBSERVATION_KIND_CHARS }),
    parameters: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_CURSOR_CHARS })),
    minWorldRevision: Type.Optional(Type.Integer({ minimum: 0 })),
  });
  return defineTool<typeof parameters, GameAdapterObservationResult>({
    name,
    label: "Query adapter observation",
    description: "Query the external Adapter for one bounded observation result through the Host observation bridge.",
    parameters,
    execute: async (_toolCallId, params) => {
      const kind: unknown = params.kind;
      if (
        typeof kind !== "string" ||
        kind.length === 0 ||
        kind.length > MAX_OBSERVATION_KIND_CHARS ||
        !/^[a-z][a-z0-9_]{0,63}$/u.test(kind)
      ) {
        throw new Error("external_adapter_observation_query_invalid");
      }
      const rawParameters: unknown = params.parameters ?? {};
      if (!isRecord(rawParameters)) {
        throw new Error("external_adapter_observation_query_invalid");
      }
      const cursor: unknown = params.cursor;
      if (
        cursor !== undefined &&
        (typeof cursor !== "string" || cursor.length === 0 || cursor.length > MAX_CURSOR_CHARS)
      ) {
        throw new Error("external_adapter_observation_query_invalid");
      }
      const minWorldRevision: unknown = params.minWorldRevision;
      if (
        minWorldRevision !== undefined &&
        (typeof minWorldRevision !== "number" || !Number.isSafeInteger(minWorldRevision) || minWorldRevision < 0)
      ) {
        throw new Error("external_adapter_observation_query_invalid");
      }
      const result = await host.queryObservation({
        queryId: randomUUID(),
        kind,
        parameters: { ...rawParameters },
        ...(cursor === undefined ? {} : { cursor }),
        ...(minWorldRevision === undefined ? {} : { minWorldRevision }),
        deadlineMs,
      });
      const text = boundedObservationResultText(result);
      return {
        content: [{ type: "text" as const, text }],
        details: result,
      };
    },
  });
}

export function createExternalAdapterGameIntegrationAdapter(
  host: GameAdapterProcessHost,
  options: ExternalAdapterGameIntegrationAdapterOptions,
): GameIntegrationAdapter {
  if (host.phase !== "ready") {
    throw new Error(`external_adapter_host_not_ready:${host.phase}`);
  }
  const catalog = host.catalog;
  const catalogRevision = host.catalogRevision;
  if (catalog === undefined || catalogRevision === undefined) {
    throw new Error("external_adapter_catalog_unavailable");
  }
  const integrationId = host.adapterId;
  if (typeof integrationId !== "string" || !IDENTIFIER.test(integrationId)) {
    throw new Error(`external_adapter_host_identity_invalid:${String(integrationId)}`);
  }
  if (!isRecord(options)) {
    throw new Error("external_adapter_options_invalid");
  }
  const actorId = options.actorId;
  if (typeof actorId !== "string" || !IDENTIFIER.test(actorId)) {
    throw new Error(`external_adapter_actor_id_invalid:${String(actorId)}`);
  }
  const deadlineMs = options.deadlineMs;
  if (typeof deadlineMs !== "number" || !Number.isSafeInteger(deadlineMs) || deadlineMs <= 0) {
    throw new Error(`external_adapter_deadline_invalid:${String(deadlineMs)}`);
  }
  const stopEpoch = options.stopEpoch;
  if (stopEpoch !== undefined && (typeof stopEpoch !== "number" || !Number.isSafeInteger(stopEpoch) || stopEpoch < 0)) {
    throw new Error(`external_adapter_stop_epoch_invalid:${String(stopEpoch)}`);
  }
  const toolNamePrefix =
    options.toolNamePrefix === undefined
      ? defaultToolNamePrefix(integrationId)
      : validatedToolNamePrefix(options.toolNamePrefix);
  const defaultPolicy = DEFAULT_INTEGRATION_ACTION_POLICY;
  const optionsPolicy = options.policy === undefined ? undefined : parseExternalAdapterPolicy(options.policy);

  const descriptors = Object.freeze([...catalog.actions]);
  const entries = descriptors.map((action) => Object.freeze({ actionId: action.id }));
  const registrations = Object.freeze(
    descriptors.map((action) =>
      Object.freeze({
        actionId: action.id,
        familyId: action.policyTags[0] ?? "adapter_action",
        identityVersion: 1,
        lifecycle: "published" as const,
        kind: "execution" as const,
      }),
    ),
  );
  const policyTagsByActionId = new Map<string, readonly string[]>(
    descriptors.map((action) => [action.id, action.policyTags]),
  );
  const baseCatalog = createIntegrationActionCatalog(entries);

  const applySchedulerTagPolicy = (
    visible: VisibleActionList,
    policy: IntegrationActionPolicy | undefined,
  ): VisibleActionList => {
    if (policy === undefined || policy.deniedFamilies.length === 0) return visible;
    const deniedFamilies = new Set(policy.deniedFamilies);
    const filtered = visible.filter((entry) => {
      const tags = policyTagsByActionId.get(entry.actionId);
      return tags === undefined || !tags.some((tag) => deniedFamilies.has(tag));
    });
    return filtered.length === visible.length ? visible : Object.freeze(filtered);
  };

  const actionCatalog: IntegrationActionCatalog = Object.freeze({
    ...baseCatalog,
    visibleActions: (registrationList, capabilityList, policy) =>
      applySchedulerTagPolicy(baseCatalog.visibleActions(registrationList, capabilityList, policy), policy),
    searchVisibleActions: (registrationList, capabilityList, query, policy) =>
      applySchedulerTagPolicy(
        baseCatalog.searchVisibleActions(registrationList, capabilityList, query, policy),
        policy,
      ),
  });

  const negotiated = host.negotiatedCapabilities;
  if (
    !(
      Array.isArray(negotiated) &&
      negotiated.every((capability) => typeof capability === "string" && IDENTIFIER.test(capability))
    )
  ) {
    throw new Error("external_adapter_negotiated_capabilities_invalid");
  }
  const protocolCapabilities = Object.freeze([...negotiated]);
  const actionNegotiated = protocolCapabilities.includes("action");
  const observationNegotiated = protocolCapabilities.includes("observation");
  const actionIds = descriptors.map((action) => action.id);
  const capabilities = Object.freeze([
    ...new Set<string>([...protocolCapabilities, ...(actionNegotiated ? actionIds : [])]),
  ]);

  const actionToolNames = new Map<string, string>();
  for (const action of descriptors) {
    const toolName = boundedToolName(toolNamePrefix, action.id);
    if (actionToolNames.has(toolName)) {
      throw new Error(`game_adapter_tool_name_duplicated:${toolName}`);
    }
    actionToolNames.set(toolName, action.id);
  }
  const observationToolName = `${toolNamePrefix}${OBSERVATION_TOOL_SUFFIX}`;
  const observationTool =
    !observationNegotiated || actionToolNames.has(observationToolName)
      ? undefined
      : createObservationQueryTool(host, observationToolName, deadlineMs);

  const assertConnection = (connection: GameConnection): void => {
    if (connection.module !== adapter || connection.scope.integrationId !== integrationId) {
      throw new Error("integration_adapter_scope_mismatch");
    }
  };

  const adapter: GameIntegrationAdapter = Object.freeze({
    descriptor: Object.freeze({
      integrationId,
      version: "external-adapter-v1",
      toolNamePrefix,
    }),
    actionCatalog,
    defaultPolicy,
    parsePolicy: (value: unknown): IntegrationActionPolicy => parseExternalAdapterPolicy(value),
    actorId: (connection) => {
      assertConnection(connection);
      return actorId;
    },
    assertIdentityBinding: (connection, identity: IntegrationIdentityBinding) => {
      assertConnection(connection);
      const companionId: unknown = (identity as { companionId?: unknown } | null | undefined)?.companionId;
      if (typeof companionId !== "string" || !IDENTIFIER.test(companionId)) {
        throw new Error("integration_identity_binding_mismatch");
      }
    },
    worldScope: (connection) => {
      assertConnection(connection);
      return null;
    },
    createToolSet: (context: IntegrationToolContext) => {
      assertConnection(context.connection);
      const policy =
        context.policy === undefined ? (optionsPolicy ?? defaultPolicy) : parseExternalAdapterPolicy(context.policy);
      const visible = actionCatalog.visibleActions(registrations, capabilities, policy);
      const visibleActionIds = new Set(visible.map((entry) => entry.actionId));
      const projected = actionNegotiated
        ? createGameAdapterActionTools(host, {
            toolNamePrefix,
            deadlineMs,
            ...(stopEpoch === undefined ? {} : { stopEpoch }),
            policy,
          })
        : EMPTY_TOOLS;
      const actions = Object.freeze(
        projected.filter((tool) => {
          const actionId = actionToolNames.get(tool.name);
          return actionId !== undefined && visibleActionIds.has(actionId);
        }),
      );
      return Object.freeze({
        observation: observationTool === undefined ? EMPTY_TOOLS : Object.freeze([observationTool]),
        actions,
        knowledge: EMPTY_TOOLS,
      });
    },
    knowledgeMetadata: () => ({
      mounted: false,
      gameVersion: null,
      bundleVersion: null,
    }),
    readState: (connection): IntegrationStateView => {
      assertConnection(connection);
      const mappedLatest = host.latestReceipt === undefined ? null : mapExternalAdapterReceipt(host.latestReceipt);
      return {
        connected: host.phase === "ready",
        sessionId: host.sessionId,
        capabilities: [...capabilities],
        catalogRevision: host.catalogRevision ?? null,
        capabilityRevision: null,
        registrations,
        snapshotRevision: host.catalogRevision ?? null,
        activeExecution: host.activeExecution ?? null,
        latestReceipt: mappedLatest,
        latestReasonCode: mappedLatest?.reasonCode ?? host.failure?.code ?? null,
      };
    },
    status: (connection): IntegrationStatusDetails => {
      assertConnection(connection);
      const mappedLatest = host.latestReceipt === undefined ? null : mapExternalAdapterReceipt(host.latestReceipt);
      return {
        connected: host.phase === "ready",
        capabilities: [...capabilities],
        snapshotRevision: host.catalogRevision ?? null,
        latestReceiptState: mappedLatest?.state ?? null,
        latestReasonCode: mappedLatest?.reasonCode ?? host.failure?.code ?? null,
      };
    },
    cancelExecution: (connection, requestId, executionId, reasonCode) => {
      assertConnection(connection);
      const reason = `cancel_execution:${reasonCode}:${requestId}:${executionId}`.slice(0, 128);
      return host.stopSession({ stopEpoch: stopEpoch ?? 0, reason: reason.length > 0 ? reason : "cancel_execution" });
    },
    parseReceipt: (details: unknown) => parseExternalAdapterReceipt(details),
    actionIdForToolName: (toolName: string) => actionToolNames.get(toolName) ?? null,
    isCancellationTool: () => false,
  });

  assertIntegrationAdapter(adapter, integrationId);
  return adapter;
}

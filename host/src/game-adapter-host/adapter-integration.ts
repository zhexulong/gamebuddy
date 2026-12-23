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
const PROTOCOL_CAPABILITIES = ["session", "observation", "action", "speech"] as const;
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

function parseExternalAdapterReceipt(details: unknown): IntegrationExecutionReceipt | null {
  if (!isRecord(details)) return null;
  const node = details.node;
  if (!isRecord(node)) return null;
  const receipt = node.receipt;
  if (!isRecord(receipt)) return null;
  if (
    typeof receipt.requestId !== "string" ||
    receipt.requestId.length === 0 ||
    typeof receipt.executionId !== "string" ||
    receipt.executionId.length === 0 ||
    typeof receipt.actionId !== "string" ||
    !IDENTIFIER.test(receipt.actionId) ||
    typeof receipt.status !== "string" ||
    receipt.status.length === 0 ||
    typeof receipt.code !== "string" ||
    receipt.code.length === 0
  ) {
    return null;
  }
  const revision =
    typeof receipt.worldRevision === "number" && Number.isSafeInteger(receipt.worldRevision)
      ? receipt.worldRevision
      : null;
  const evidence = isRecord(receipt.evidence) ? receipt.evidence : null;
  return Object.freeze({
    requestId: receipt.requestId,
    executionId: receipt.executionId,
    actionId: receipt.actionId,
    state: receipt.status,
    reasonCode: receipt.code,
    revision,
    evidence,
  });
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

  const actionIds = descriptors.map((action) => action.id);
  const capabilities = Object.freeze([...new Set<string>([...PROTOCOL_CAPABILITIES, ...actionIds])]);

  const actionToolNames = new Map<string, string>();
  for (const action of descriptors) {
    const toolName = boundedToolName(toolNamePrefix, action.id);
    if (actionToolNames.has(toolName)) {
      throw new Error(`game_adapter_tool_name_duplicated:${toolName}`);
    }
    actionToolNames.set(toolName, action.id);
  }
  const observationToolName = `${toolNamePrefix}${OBSERVATION_TOOL_SUFFIX}`;
  const observationTool = actionToolNames.has(observationToolName)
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
      const projected = createGameAdapterActionTools(host, {
        toolNamePrefix,
        deadlineMs,
        ...(stopEpoch === undefined ? {} : { stopEpoch }),
        policy,
      });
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
      return {
        connected: host.phase === "ready",
        sessionId: host.sessionId,
        capabilities: [...capabilities],
        catalogRevision: host.catalogRevision ?? null,
        capabilityRevision: null,
        registrations,
        snapshotRevision: host.catalogRevision ?? null,
        activeExecution: null,
        latestReceipt: null,
        latestReasonCode: host.failure?.code ?? null,
      };
    },
    status: (connection): IntegrationStatusDetails => {
      assertConnection(connection);
      return {
        connected: host.phase === "ready",
        capabilities: [...capabilities],
        snapshotRevision: host.catalogRevision ?? null,
        latestReceiptState: null,
        latestReasonCode: host.failure?.code ?? null,
      };
    },
    cancelExecution: (connection) => {
      assertConnection(connection);
      return "external_adapter_cancel_not_supported";
    },
    parseReceipt: (details: unknown) => parseExternalAdapterReceipt(details),
    actionIdForToolName: (toolName: string) => actionToolNames.get(toolName) ?? null,
    isCancellationTool: () => false,
  });

  assertIntegrationAdapter(adapter, integrationId);
  return adapter;
}

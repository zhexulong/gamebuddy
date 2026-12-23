import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  FAKE_ADAPTER_ACTIONS,
  FAKE_ADAPTER_CATALOG_LIMITS,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_PLAYER_ID,
  FAKE_ADAPTER_SAVE_ID,
  FAKE_ADAPTER_WORLD_ID,
  PROBE_ACTION_IDS,
  PROBE_OBSERVATION_KIND,
  type SideEffectRecord,
} from "../game-adapter-contract/adapter-conformance-fixture.js";
import type { GameConnection } from "../game-connection.js";
import {
  assertIntegrationAdapter,
  assertIntegrationAdapterConformance,
  type GameIntegrationAdapter,
  type IntegrationActionPolicy,
} from "../game-integration-adapter.js";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import { createExternalAdapterGameIntegrationAdapter } from "./adapter-integration.js";
import {
  type GameAdapterCatalogDescriptor,
  GameAdapterProcessHost,
  type GameAdapterProcessOptions,
} from "./adapter-process.js";

const FAKE_ADAPTER_FIXTURE = fileURLToPath(
  new URL("../game-adapter-contract/fake-adapter.fixture-worker.test-support.js", import.meta.url),
);
const DEFAULT_TOOL_PREFIX = `adapter_${FAKE_ADAPTER_ID}_`;
const OBSERVATION_TOOL_NAME = `${DEFAULT_TOOL_PREFIX}query_observation`;

type Receipt = Readonly<{
  actionId?: string;
  status?: string;
  result?: Record<string, unknown>;
  actionIdempotencyKey?: string;
  programContext?: Readonly<{ programId?: string; nodeId?: string }>;
  worldRevision?: number;
  [key: string]: unknown;
}>;

type ToolResult = Readonly<{
  content: readonly Readonly<{ type: string; text: string }>[];
  details: Readonly<{
    programStatus?: string;
    node?: Readonly<{ status: string; receipt?: Receipt }>;
    queryId?: string;
    kind?: string;
    worldRevision?: number;
    data?: Readonly<Record<string, unknown>>;
    hasMore?: boolean;
    nextCursor?: string;
    [key: string]: unknown;
  }>;
}>;

type ExecutableTool = Readonly<{
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(toolCallId: string, params: unknown, signal?: AbortSignal): Promise<ToolResult>;
}>;

const EXPECTED_SESSION = Object.freeze({
  integrationId: FAKE_ADAPTER_ID,
  saveId: FAKE_ADAPTER_SAVE_ID,
  worldId: FAKE_ADAPTER_WORLD_ID,
  playerId: FAKE_ADAPTER_PLAYER_ID,
});

function testEnvironment(): Readonly<Record<string, string>> {
  return process.platform === "win32" && process.env.SystemRoot !== undefined
    ? { SystemRoot: process.env.SystemRoot }
    : {};
}

function baseOptions(args: readonly string[]): GameAdapterProcessOptions {
  return {
    command: process.execPath,
    args,
    cwd: process.cwd(),
    environment: testEnvironment(),
    expectedAdapterId: FAKE_ADAPTER_ID,
    expectedSession: EXPECTED_SESSION,
    handshakeTimeoutMs: 8_000,
    shutdownTimeoutMs: 2_000,
  };
}

function noopSink() {
  return {
    acceptAdapterObservation: () => Object.freeze({ accepted: false as const, reasonCode: "host_closed" as const }),
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("fixture_wait_timeout");
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

async function readSideEffects(journalPath: string): Promise<readonly SideEffectRecord[]> {
  const text = await readFile(journalPath, "utf8");
  return text
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as SideEffectRecord);
}

type FixtureHarness = Readonly<{
  bridge: GameAdapterProcessHost;
  journalPath: string;
  close: () => Promise<void>;
}>;

async function launchHarness(): Promise<FixtureHarness> {
  const root = await canonicalTestRoot("gamebuddy-adapter-integration-");
  const journalPath = join(root, "side-effects.jsonl");
  await writeFile(journalPath, "", "utf8");
  let bridge: GameAdapterProcessHost | undefined;
  try {
    bridge = await GameAdapterProcessHost.launch({
      ...baseOptions([FAKE_ADAPTER_FIXTURE, journalPath]),
      sink: noopSink(),
    });
    const launched = bridge;
    await waitFor(() => launched.catalogRevision !== undefined || launched.phase === "closed");
    if (launched.catalogRevision === undefined) {
      throw new Error(`fake_adapter_catalog_missing:${launched.failure?.code ?? launched.phase}`);
    }
    let closed = false;
    return {
      bridge: launched,
      journalPath,
      async close() {
        if (closed) return;
        closed = true;
        try {
          await launched.close().catch(() => undefined);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    if (bridge !== undefined) await bridge.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

function executableTools(tools: readonly { name: string }[]): readonly ExecutableTool[] {
  return tools as unknown as readonly ExecutableTool[];
}

function toolByName(tools: readonly ExecutableTool[], name: string): ExecutableTool {
  const tool = tools.find((entry) => entry.name === name);
  assert.ok(tool !== undefined, `expected tool ${name}`);
  return tool;
}

function connectionFor(module: GameIntegrationAdapter): GameConnection {
  return {
    scope: { integrationId: module.descriptor.integrationId },
    module,
    state: null,
  };
}

function syntheticHost(
  adapterId: string,
  actions: readonly unknown[],
  phase = "ready",
  negotiatedCapabilities: readonly string[] = ["session", "observation", "action", "speech"],
): GameAdapterProcessHost {
  return {
    phase,
    adapterId,
    sessionId: "ses_synthetic",
    catalogRevision: 1,
    negotiatedCapabilities,
    activeExecution: null,
    latestReceipt: undefined,
    catalog: {
      revision: 1,
      actions,
      limits: FAKE_ADAPTER_CATALOG_LIMITS,
    },
  } as unknown as GameAdapterProcessHost;
}

function descriptor(id: string, policyTags: readonly string[] = ["world_mutation"]): GameAdapterCatalogDescriptor {
  return {
    id,
    version: 1,
    title: "Probe action",
    description: "Probe action description.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    resultSchema: { type: "object", additionalProperties: false, properties: {} },
    policyTags: [...policyTags],
  } as unknown as GameAdapterCatalogDescriptor;
}

function moveToolName(): string {
  return `${DEFAULT_TOOL_PREFIX}${PROBE_ACTION_IDS.move}`;
}

test("external adapter conforms to the integration seam and projects prefixed action tools", async () => {
  const harness = await launchHarness();
  try {
    const adapter = createExternalAdapterGameIntegrationAdapter(harness.bridge, {
      actorId: "probe_actor",
      deadlineMs: 2_000,
    });
    assert.doesNotThrow(() => assertIntegrationAdapter(adapter, FAKE_ADAPTER_ID));
    assert.deepEqual(adapter.descriptor, {
      integrationId: FAKE_ADAPTER_ID,
      version: "external-adapter-v1",
      toolNamePrefix: DEFAULT_TOOL_PREFIX,
    });
    assert.equal(adapter.actorId(connectionFor(adapter)), "probe_actor");
    assert.equal(adapter.isCancellationTool(moveToolName()), false);
    assert.equal(adapter.isCancellationTool(OBSERVATION_TOOL_NAME), false);
    const cancelled = (await adapter.cancelExecution(connectionFor(adapter), "request_1", "execution_1", "stop")) as {
      stopEpoch?: number;
      status?: string;
    };
    assert.equal(cancelled.stopEpoch, 0);
    assert.equal(cancelled.status, "cancelled");
    assert.deepEqual(adapter.knowledgeMetadata({}), {
      mounted: false,
      gameVersion: null,
      bundleVersion: null,
    });
    assert.equal(adapter.worldScope(connectionFor(adapter)), null);

    const connection = connectionFor(adapter);
    const conformance = assertIntegrationAdapterConformance(adapter, connection);
    assert.equal(conformance.actionCatalogRevision, adapter.actionCatalog.revision);
    assert.match(conformance.actionCatalogRevision, /^[a-f0-9]{64}$/u);
    for (const action of FAKE_ADAPTER_ACTIONS) {
      assert.ok(
        conformance.toolNames.includes(`${DEFAULT_TOOL_PREFIX}${action.id}`),
        `missing projected action tool for ${action.id}`,
      );
    }
    assert.ok(conformance.toolNames.includes(OBSERVATION_TOOL_NAME));
    assert.equal(
      conformance.toolNames.some((name) => name.startsWith("stardew_")),
      false,
    );
    assert.equal(
      conformance.toolNames.some((name) => name.length > 64),
      false,
    );
    assert.equal(new Set(conformance.toolNames).size, conformance.toolNames.length);

    assert.equal(adapter.actionIdForToolName(moveToolName()), PROBE_ACTION_IDS.move);
    assert.equal(adapter.actionIdForToolName(OBSERVATION_TOOL_NAME), null);
    assert.equal(adapter.actionIdForToolName(`${DEFAULT_TOOL_PREFIX}missing`), null);
    assert.equal(adapter.actionCatalog.hasAdapter(PROBE_ACTION_IDS.move), true);
    assert.equal(adapter.actionCatalog.hasAdapter("missing_action"), false);
    assert.equal(adapter.actionCatalog.entries.length, FAKE_ADAPTER_ACTIONS.length);

    const state = adapter.readState(connection);
    assert.equal(state.connected, true);
    assert.equal(state.sessionId, harness.bridge.sessionId);
    assert.equal(state.catalogRevision, harness.bridge.catalogRevision);
    assert.equal(state.snapshotRevision, harness.bridge.catalogRevision);
    assert.equal(state.capabilityRevision, null);
    assert.equal(state.latestReceipt, null);
    assert.equal(state.activeExecution, null);
    assert.equal(state.registrations?.length, FAKE_ADAPTER_ACTIONS.length);
    assert.ok(state.capabilities.every((capability) => /^[A-Za-z0-9_-]{1,128}$/u.test(capability)));
    for (const capability of ["session", "observation", "action", "speech"]) {
      assert.ok(state.capabilities.includes(capability));
    }
    assert.ok(state.capabilities.includes(PROBE_ACTION_IDS.move));
    const moveRegistration = state.registrations?.find((entry) => entry.actionId === PROBE_ACTION_IDS.move);
    assert.deepEqual(moveRegistration, {
      actionId: PROBE_ACTION_IDS.move,
      familyId: "world_mutation",
      identityVersion: 1,
      lifecycle: "published",
      kind: "execution",
    });
    assert.deepEqual(
      adapter.actionCatalog
        .visibleActions(state.registrations ?? [], state.capabilities, adapter.defaultPolicy)
        .map((entry) => entry.actionId)
        .sort(),
      FAKE_ADAPTER_ACTIONS.map((action) => action.id).sort(),
    );

    const status = adapter.status(connection);
    assert.equal(status.connected, true);
    assert.equal(status.snapshotRevision, harness.bridge.catalogRevision);
    assert.equal(status.latestReceiptState, null);
    assert.ok(status.capabilities.every((capability) => /^[A-Za-z0-9_-]{1,128}$/u.test(capability)));

    const parsedPolicy = adapter.parsePolicy({
      policyVersion: 1,
      deniedActions: [PROBE_ACTION_IDS.move, PROBE_ACTION_IDS.move],
      deniedFamilies: ["world_mutation"],
    });
    assert.deepEqual(parsedPolicy.deniedActions, [PROBE_ACTION_IDS.move]);
    assert.deepEqual(parsedPolicy.deniedFamilies, ["world_mutation"]);
    assert.throws(() => adapter.parsePolicy({ policyVersion: 2 }), /external_adapter_policy_invalid/u);
    assert.throws(() => adapter.parsePolicy(null), /external_adapter_policy_invalid/u);

    const mappedReceipt = adapter.parseReceipt({
      node: {
        receipt: {
          actionId: PROBE_ACTION_IDS.move,
          actionVersion: 1,
          catalogRevision: 1,
          actionIdempotencyKey: "act_request_1",
          programContext: { programId: "program_1", nodeId: "node_1" },
          status: "succeeded",
          code: "probe_probe_move",
          worldRevision: 10,
          evidence: { nativeEvent: "probe_probe_move" },
        },
      },
    });
    assert.deepEqual(mappedReceipt, {
      requestId: "act_request_1",
      executionId: "program_1:node_1",
      actionId: PROBE_ACTION_IDS.move,
      origin: { kind: "programme", programId: "program_1", nodeId: "node_1" },
      state: "succeeded",
      reasonCode: "probe_probe_move",
      revision: 10,
      evidence: { nativeEvent: "probe_probe_move" },
    });
    const receiptWithoutCode = adapter.parseReceipt({
      node: {
        receipt: {
          actionId: PROBE_ACTION_IDS.move,
          actionVersion: 1,
          catalogRevision: 1,
          actionIdempotencyKey: "act_request_2",
          status: "succeeded",
          worldRevision: 11,
        },
      },
    });
    assert.equal(receiptWithoutCode?.requestId, "act_request_2");
    assert.equal(receiptWithoutCode?.executionId, "act_request_2");
    assert.equal(receiptWithoutCode?.origin, undefined);
    assert.equal(receiptWithoutCode?.reasonCode, "succeeded");
    assert.equal(receiptWithoutCode?.revision, 11);
    assert.equal(adapter.parseReceipt({ node: { receipt: { actionId: PROBE_ACTION_IDS.move } } }), null);
    assert.equal(adapter.parseReceipt("not-a-receipt"), null);

    assert.doesNotThrow(() =>
      adapter.assertIdentityBinding(connection, {
        companionId: "companion_1",
        saveId: FAKE_ADAPTER_SAVE_ID,
        worldId: FAKE_ADAPTER_WORLD_ID,
      }),
    );
    assert.throws(
      () => adapter.assertIdentityBinding(connection, { companionId: "" }),
      /integration_identity_binding_mismatch/u,
    );
    assert.throws(
      () =>
        adapter.assertIdentityBinding(
          { ...connection, scope: { integrationId: "other_integration" } },
          { companionId: "companion_1" },
        ),
      /integration_adapter_scope_mismatch/u,
    );
  } finally {
    await harness.close();
  }
});

test("createToolSet hides denied actions and denied policy tags using scheduler tag semantics", async () => {
  const harness = await launchHarness();
  try {
    const adapter = createExternalAdapterGameIntegrationAdapter(harness.bridge, {
      actorId: "probe_actor",
      deadlineMs: 2_000,
    });
    const connection = connectionFor(adapter);
    const all = executableTools(adapter.createToolSet({ connection }).actions);
    assert.equal(all.length, FAKE_ADAPTER_ACTIONS.length);

    const deniedMove: IntegrationActionPolicy = {
      policyVersion: 1,
      deniedActions: [PROBE_ACTION_IDS.move],
      deniedFamilies: [],
    };
    const withoutMove = executableTools(adapter.createToolSet({ connection, policy: deniedMove }).actions);
    assert.equal(
      withoutMove.some((tool) => tool.name === moveToolName()),
      false,
    );
    assert.equal(
      withoutMove.some((tool) => tool.name === `${DEFAULT_TOOL_PREFIX}${PROBE_ACTION_IDS.resolve}`),
      true,
    );

    const deniedTag: IntegrationActionPolicy = {
      policyVersion: 1,
      deniedActions: [],
      deniedFamilies: ["world_mutation"],
    };
    const withoutWorldMutation = executableTools(adapter.createToolSet({ connection, policy: deniedTag }).actions);
    const visibleIds = withoutWorldMutation.map((tool) => adapter.actionIdForToolName(tool.name));
    assert.equal(visibleIds.includes(null), false);
    for (const action of FAKE_ADAPTER_ACTIONS) {
      assert.equal(
        visibleIds.includes(action.id),
        !action.policyTags.includes("world_mutation"),
        `policy tag filtering mismatch for ${action.id}`,
      );
    }

    const multiTagHost = syntheticHost(FAKE_ADAPTER_ID, [
      descriptor("multi_tag_action", ["world_mutation", "destructive_family"]),
      descriptor("plain_action", []),
    ]);
    const multiTagAdapter = createExternalAdapterGameIntegrationAdapter(multiTagHost, {
      actorId: "probe_actor",
      deadlineMs: 2_000,
    });
    const multiTagConnection = connectionFor(multiTagAdapter);
    const multiTagTools = executableTools(
      multiTagAdapter.createToolSet({
        connection: multiTagConnection,
        policy: {
          policyVersion: 1,
          deniedActions: [],
          deniedFamilies: ["destructive_family"],
        },
      }).actions,
    );
    assert.deepEqual(
      multiTagTools.map((tool) => multiTagAdapter.actionIdForToolName(tool.name)),
      ["plain_action"],
    );
    assert.deepEqual(
      multiTagAdapter.actionCatalog
        .visibleActions(
          multiTagAdapter.readState(multiTagConnection).registrations ?? [],
          multiTagAdapter.readState(multiTagConnection).capabilities,
          { policyVersion: 1, deniedActions: [], deniedFamilies: ["destructive_family"] },
        )
        .map((entry) => entry.actionId),
      ["plain_action"],
    );

    const factoryPolicyAdapter = createExternalAdapterGameIntegrationAdapter(harness.bridge, {
      actorId: "probe_actor",
      deadlineMs: 2_000,
      policy: deniedTag,
    });
    const factoryPolicyTools = executableTools(
      factoryPolicyAdapter.createToolSet({ connection: connectionFor(factoryPolicyAdapter) }).actions,
    );
    assert.equal(
      factoryPolicyTools.some((tool) => tool.name === moveToolName()),
      false,
    );
    assert.equal(
      factoryPolicyTools.some((tool) => tool.name === `${DEFAULT_TOOL_PREFIX}${PROBE_ACTION_IDS.resolve}`),
      false,
    );
    const factoryPolicyResolve = executableTools(
      factoryPolicyAdapter.createToolSet({
        connection: connectionFor(factoryPolicyAdapter),
        policy: { policyVersion: 1, deniedActions: [], deniedFamilies: [] },
      }).actions,
    );
    assert.equal(
      factoryPolicyResolve.some((tool) => tool.name === moveToolName()),
      true,
    );
  } finally {
    await harness.close();
  }
});

test("external adapter projects only negotiated capabilities and omits action tools when action is not negotiated", () => {
  const host = syntheticHost(FAKE_ADAPTER_ID, [descriptor(PROBE_ACTION_IDS.move)], "ready", ["session", "observation"]);
  const adapter = createExternalAdapterGameIntegrationAdapter(host, {
    actorId: "probe_actor",
    deadlineMs: 2_000,
  });
  const connection = connectionFor(adapter);
  assert.deepEqual(adapter.readState(connection).capabilities, ["session", "observation"]);
  assert.deepEqual(executableTools(adapter.createToolSet({ connection }).actions), []);
  assert.equal(executableTools(adapter.createToolSet({ connection }).observation).length, 1);
  const noObservation = syntheticHost(FAKE_ADAPTER_ID, [descriptor(PROBE_ACTION_IDS.move)], "ready", ["session"]);
  const noObservationAdapter = createExternalAdapterGameIntegrationAdapter(noObservation, {
    actorId: "probe_actor",
    deadlineMs: 2_000,
  });
  assert.deepEqual(
    executableTools(
      noObservationAdapter.createToolSet({ connection: connectionFor(noObservationAdapter) }).observation,
    ),
    [],
  );
});

test("projected stall tool exposes active execution and projects the latest cancelled receipt", async () => {
  const harness = await launchHarness();
  try {
    const adapter = createExternalAdapterGameIntegrationAdapter(harness.bridge, {
      actorId: "probe_actor",
      deadlineMs: 2_000,
      stopEpoch: 3,
    });
    const connection = connectionFor(adapter);
    const tools = executableTools(adapter.createToolSet({ connection }).actions);
    const stall = toolByName(tools, `${DEFAULT_TOOL_PREFIX}${PROBE_ACTION_IDS.stall}`);
    const pending = stall.execute("call_stall_1", {});
    const pendingRejection = assert.rejects(pending, /game_adapter_tool_action_cancelled/u);
    await waitFor(() => adapter.readState(connection).activeExecution !== null);
    const active = adapter.readState(connection).activeExecution;
    assert.equal(active?.actionId, PROBE_ACTION_IDS.stall);
    assert.equal(active?.state, "running");
    const stopped = (await adapter.cancelExecution(connection, "request_stall", "exec", "user_cancel")) as {
      stopEpoch?: number;
      status?: string;
    };
    assert.equal(stopped.stopEpoch, 3);
    assert.equal(stopped.status, "cancelled");
    await pendingRejection;
    const state = adapter.readState(connection);
    assert.equal(state.activeExecution, null);
    assert.equal(state.latestReceipt?.state, "cancelled");
    assert.equal(state.latestReceipt?.reasonCode, "stopped_before_effect");
    assert.equal(adapter.status(connection).latestReceiptState, "cancelled");
  } finally {
    await harness.close();
  }
});

test("projected move tool executes through createToolSet with one journal side effect", async () => {
  const harness = await launchHarness();
  try {
    const adapter = createExternalAdapterGameIntegrationAdapter(harness.bridge, {
      actorId: "probe_actor",
      deadlineMs: 2_000,
      stopEpoch: 0,
    });
    const connection = connectionFor(adapter);
    const tools = executableTools(adapter.createToolSet({ connection }).actions);
    const move = toolByName(tools, moveToolName());
    const result = await move.execute("call_move_1", { to: "farm" });
    assert.equal(result.details.programStatus, "succeeded");
    assert.equal(result.details.node?.status, "succeeded");
    const receipt = result.details.node?.receipt;
    assert.ok(receipt !== undefined);
    assert.equal(receipt.actionId, PROBE_ACTION_IDS.move);
    assert.equal(receipt.status, "succeeded");
    assert.deepEqual(receipt.result, { to: "farm" });
    const parsedReceipt = adapter.parseReceipt(result.details);
    assert.ok(parsedReceipt !== null);
    assert.equal(parsedReceipt.actionId, PROBE_ACTION_IDS.move);
    assert.equal(parsedReceipt.state, "succeeded");
    assert.equal(parsedReceipt.reasonCode, "succeeded");
    assert.equal(parsedReceipt.requestId, receipt.actionIdempotencyKey);
    assert.equal(
      parsedReceipt.executionId,
      `${receipt.programContext?.programId ?? ""}:${receipt.programContext?.nodeId ?? ""}`,
    );
    assert.equal(parsedReceipt.revision, receipt.worldRevision);
    assert.deepEqual(parsedReceipt.evidence, { nativeEvent: "probe_probe_move" });
    const stateAfterMove = adapter.readState(connection);
    assert.equal(stateAfterMove.activeExecution, null);
    assert.equal(stateAfterMove.latestReceipt?.state, "succeeded");
    assert.equal(stateAfterMove.latestReasonCode, "succeeded");
    const statusAfterMove = adapter.status(connection);
    assert.equal(statusAfterMove.latestReceiptState, "succeeded");
    assert.equal(statusAfterMove.latestReasonCode, "succeeded");

    const effects = await readSideEffects(harness.journalPath);
    assert.equal(effects.length, 1);
    assert.equal(effects[0]?.actionId, PROBE_ACTION_IDS.move);
    assert.deepEqual(effects[0]?.arguments, { to: "farm" });
  } finally {
    await harness.close();
  }
});

test("observation query tool reaches the fake adapter and not the action surface", async () => {
  const harness = await launchHarness();
  try {
    const adapter = createExternalAdapterGameIntegrationAdapter(harness.bridge, {
      actorId: "probe_actor",
      deadlineMs: 2_000,
    });
    const connection = connectionFor(adapter);
    const toolSet = adapter.createToolSet({ connection });
    const observation = toolByName(executableTools(toolSet.observation), OBSERVATION_TOOL_NAME);
    assert.equal(adapter.actionIdForToolName(observation.name), null);
    assert.equal(
      executableTools(toolSet.actions).some((tool) => tool.name === OBSERVATION_TOOL_NAME),
      false,
    );
    const result = await observation.execute("call_observe_1", {
      kind: PROBE_OBSERVATION_KIND,
      parameters: { limit: 2 },
    });
    assert.equal(result.details.kind, PROBE_OBSERVATION_KIND);
    assert.deepEqual(result.details.data, { cells: ["a1", "a2"] });
    assert.equal(result.details.hasMore, true);
    assert.equal(result.details.nextCursor, "cursor_2");
    const parsed = JSON.parse(result.content[0]?.text ?? "") as { data?: { cells?: readonly string[] } };
    assert.deepEqual(parsed.data?.cells, ["a1", "a2"]);
    await assert.rejects(
      observation.execute("call_observe_invalid", { kind: PROBE_OBSERVATION_KIND, parameters: "bad" }),
      /external_adapter_observation_query_invalid/u,
    );
  } finally {
    await harness.close();
  }
});

test("factory fails closed by name for invalid options and closed or unready hosts", async () => {
  const ready = syntheticHost(FAKE_ADAPTER_ID, [descriptor(PROBE_ACTION_IDS.move)]);
  for (const actorId of ["", "bad actor", "actor.name", "a".repeat(129)]) {
    assert.throws(
      () => createExternalAdapterGameIntegrationAdapter(ready, { actorId, deadlineMs: 1_000 }),
      /external_adapter_actor_id_invalid/u,
    );
  }
  for (const deadlineMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        createExternalAdapterGameIntegrationAdapter(ready, {
          actorId: "probe_actor",
          deadlineMs,
        }),
      /external_adapter_deadline_invalid/u,
    );
  }
  for (const stopEpoch of [-1, 1.5, Number.NaN]) {
    assert.throws(
      () =>
        createExternalAdapterGameIntegrationAdapter(ready, {
          actorId: "probe_actor",
          deadlineMs: 1_000,
          stopEpoch,
        }),
      /external_adapter_stop_epoch_invalid/u,
    );
  }
  for (const toolNamePrefix of ["Bad Prefix_", "ctx_", "probe", "", `${"x".repeat(40)}_`]) {
    assert.throws(
      () =>
        createExternalAdapterGameIntegrationAdapter(ready, {
          actorId: "probe_actor",
          deadlineMs: 1_000,
          toolNamePrefix,
        }),
      /game_adapter_tool_name_prefix_invalid/u,
    );
  }
  assert.throws(
    () =>
      createExternalAdapterGameIntegrationAdapter(ready, {
        actorId: "probe_actor",
        deadlineMs: 1_000,
        policy: { policyVersion: 2, deniedActions: [], deniedFamilies: [] } as never,
      }),
    /external_adapter_policy_invalid/u,
  );
  assert.throws(
    () =>
      createExternalAdapterGameIntegrationAdapter(
        syntheticHost(FAKE_ADAPTER_ID, [descriptor(PROBE_ACTION_IDS.move)], "closed"),
        { actorId: "probe_actor", deadlineMs: 1_000 },
      ),
    /external_adapter_host_not_ready:closed/u,
  );
  const missingCatalog = { phase: "ready", adapterId: FAKE_ADAPTER_ID } as unknown as GameAdapterProcessHost;
  assert.throws(
    () =>
      createExternalAdapterGameIntegrationAdapter(missingCatalog, {
        actorId: "probe_actor",
        deadlineMs: 1_000,
      }),
    /external_adapter_catalog_unavailable/u,
  );
  const invalidIdentity = syntheticHost("bad.integration", [descriptor(PROBE_ACTION_IDS.move)]);
  assert.throws(
    () =>
      createExternalAdapterGameIntegrationAdapter(invalidIdentity, {
        actorId: "probe_actor",
        deadlineMs: 1_000,
      }),
    /external_adapter_host_identity_invalid/u,
  );

  const harness = await launchHarness();
  try {
    const adapter = createExternalAdapterGameIntegrationAdapter(harness.bridge, {
      actorId: "probe_actor",
      deadlineMs: 2_000,
    });
    const moved = executableTools(adapter.createToolSet({ connection: connectionFor(adapter) }).actions);
    assert.equal(moved.length, FAKE_ADAPTER_ACTIONS.length);
    await harness.bridge.close();
    assert.equal(adapter.readState(connectionFor(adapter)).connected, false);
    assert.throws(
      () =>
        createExternalAdapterGameIntegrationAdapter(harness.bridge, {
          actorId: "probe_actor",
          deadlineMs: 2_000,
        }),
      /external_adapter_host_not_ready:closed/u,
    );
    assert.throws(
      () => adapter.createToolSet({ connection: connectionFor(adapter) }),
      /game_adapter_tool_host_not_ready:closed/u,
    );
  } finally {
    await harness.close();
  }
});

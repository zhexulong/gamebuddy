import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CompanionEventPump } from "../event-pump.js";
import {
  FAKE_ADAPTER_CAPABILITIES,
  FAKE_ADAPTER_CATALOG_LIMITS,
  FAKE_ADAPTER_ID,
  FAKE_ADAPTER_OBSERVATION_KINDS,
  FAKE_ADAPTER_PLAYER_ID,
  FAKE_ADAPTER_SAVE_ID,
  FAKE_ADAPTER_WORLD_ID,
  PROBE_ACTION_IDS,
  PROBE_RESOLVED_TARGET,
  type SideEffectRecord,
} from "../game-adapter-contract/adapter-conformance-fixture.js";
import { GAME_ADAPTER_PROTOCOL } from "../game-adapter-contract/contract.js";
import type { IntegrationActionPolicy } from "../game-integration-adapter.js";
import { CompanionHostService } from "../host-service.js";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import { type ActionProgramOptions, type ActionProgramRequest, runGameAdapterProgram } from "./action-program.js";
import type {
  GameAdapterActionRequest,
  GameAdapterProcessHost,
  GameAdapterProcessOptions,
  GameAdapterStopSettled,
} from "./adapter-process.js";

const FAKE_ADAPTER_FIXTURE = fileURLToPath(
  new URL("../game-adapter-contract/fake-adapter.fixture-worker.test-support.js", import.meta.url),
);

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

function createHostService(): CompanionHostService {
  const pump = new CompanionEventPump();
  const loop = {
    pump,
    hasQueuedPlayerDelivery: false,
    async flush() {},
    async abortAndClear() {
      pump.clear();
    },
    notePlayerSteer() {},
    async steer() {},
  };
  const events = {
    onFact() {
      return () => undefined;
    },
    onLifecycle() {
      return () => undefined;
    },
  };
  return new CompanionHostService(loop as never, events as never);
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

function recordExecuteCalls(host: GameAdapterProcessHost): GameAdapterActionRequest[] {
  const calls: GameAdapterActionRequest[] = [];
  const original = host.executeAction.bind(host);
  Object.defineProperty(host, "executeAction", {
    configurable: true,
    value: async (request: GameAdapterActionRequest) => {
      calls.push(request);
      return await original(request);
    },
  });
  return calls;
}

type FixtureHarness = Readonly<{
  service: CompanionHostService;
  bridge: GameAdapterProcessHost;
  journalPath: string;
  close: () => Promise<void>;
}>;

async function launchFixtureHarness(extraArgs: readonly string[] = [], withJournal = true): Promise<FixtureHarness> {
  const root = await canonicalTestRoot("gamebuddy-action-program-");
  const journalPath = join(root, "side-effects.jsonl");
  if (withJournal) await writeFile(journalPath, "", "utf8");
  const service = createHostService();
  let bridge: GameAdapterProcessHost | undefined;
  try {
    const args = withJournal ? [FAKE_ADAPTER_FIXTURE, journalPath, ...extraArgs] : [...extraArgs];
    bridge = await service.launchGameAdapterProcess(baseOptions(args));
    const launched = bridge;
    await waitFor(() => launched.catalogRevision !== undefined || launched.phase === "closed");
    if (launched.catalogRevision === undefined) {
      throw new Error(`fake_adapter_catalog_missing:${launched.failure?.code ?? launched.phase}`);
    }
    let closed = false;
    return {
      service,
      bridge: launched,
      journalPath,
      async close() {
        if (closed) return;
        closed = true;
        try {
          await launched.close().catch(() => undefined);
        } finally {
          service.close();
          await rm(root, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    if (bridge !== undefined) await bridge.close().catch(() => undefined);
    service.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test("three-node dependsOn/orderedAfter DAG runs in dependency order with one action.execute per node", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const result = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "dag-ok",
        nodes: [
          {
            nodeId: "a",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "farm" },
            dependsOn: [],
            orderedAfter: [],
          },
          {
            nodeId: "b",
            actionId: PROBE_ACTION_IDS.resolve,
            actionVersion: 1,
            arguments: {},
            dependsOn: ["a"],
            orderedAfter: ["a"],
          },
          {
            nodeId: "c",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "shop" },
            dependsOn: ["b"],
            orderedAfter: ["a"],
          },
        ],
      },
      { deadlineMs: 2_000 },
    );
    assert.equal(result.programStatus, "succeeded");
    assert.deepEqual(result.scheduledNodeIds, ["a", "b", "c"]);
    assert.equal(result.nodes.a?.status, "succeeded");
    assert.equal(result.nodes.b?.status, "succeeded");
    assert.equal(result.nodes.c?.status, "succeeded");
    assert.deepEqual(result.nodes.b?.receipt?.resolvedArguments, { target: PROBE_RESOLVED_TARGET });
    assert.deepEqual(result.nodes.b?.receipt?.programContext, { programId: "dag-ok", nodeId: "b" });
    assert.deepEqual(result.nodes.b?.receipt?.postcondition, { satisfied: true });
    assert.ok((result.nodes.a?.receipt?.worldRevision ?? 0) < (result.nodes.b?.receipt?.worldRevision ?? 0));

    assert.equal(calls.length, 3);
    assert.deepEqual(
      calls.map((call) => call.programContext),
      [
        { programId: "dag-ok", nodeId: "a" },
        { programId: "dag-ok", nodeId: "b" },
        { programId: "dag-ok", nodeId: "c" },
      ],
    );
    assert.deepEqual(
      calls.map((call) => call.actionIdempotencyKey),
      ["act_dag-ok_a", "act_dag-ok_b", "act_dag-ok_c"],
    );
    for (const call of calls) {
      assert.equal(call.deadlineMs, 2_000);
      assert.equal(call.stopEpoch, 0);
    }
    const effects = await readSideEffects(harness.journalPath);
    assert.deepEqual(
      effects.map((effect) => effect.arguments),
      [{ to: "farm" }, {}, { to: "shop" }],
    );
  } finally {
    await harness.close();
  }
});

test("failed dependsOn predecessor blocks its dependent while orderedAfter successor still runs", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const result = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "dag-fail",
        nodes: [
          {
            nodeId: "x",
            actionId: PROBE_ACTION_IDS.fail,
            actionVersion: 1,
            arguments: {},
            dependsOn: [],
            orderedAfter: [],
          },
          {
            nodeId: "blocked",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "must-not-run" },
            dependsOn: ["x"],
            orderedAfter: [],
          },
          {
            nodeId: "ordered",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "after-failure" },
            dependsOn: [],
            orderedAfter: ["x"],
          },
        ],
      },
      { deadlineMs: 2_000 },
    );
    assert.deepEqual(result.scheduledNodeIds, ["x", "ordered"]);
    assert.equal(result.nodes.x?.status, "failed");
    assert.equal(result.nodes.blocked?.status, "blocked");
    assert.equal(result.nodes.blocked?.receipt, undefined);
    assert.equal(result.nodes.ordered?.status, "succeeded");
    assert.equal(result.programStatus, "failed");
    assert.deepEqual(
      calls.map((call) => call.programContext?.nodeId),
      ["x", "ordered"],
    );
    const effects = await readSideEffects(harness.journalPath);
    assert.equal(effects.length, 1);
    assert.equal(effects[0]?.arguments.to, "after-failure");
  } finally {
    await harness.close();
  }
});

test("uncertain node is never retried and blocks dependents as program uncertain", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const result = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "dag-uncertain",
        nodes: [
          {
            nodeId: "u",
            actionId: PROBE_ACTION_IDS.uncertain,
            actionVersion: 1,
            arguments: {},
            dependsOn: [],
            orderedAfter: [],
          },
          {
            nodeId: "after",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "after-uncertain" },
            dependsOn: ["u"],
            orderedAfter: [],
          },
        ],
      },
      { deadlineMs: 2_000 },
    );
    assert.deepEqual(result.scheduledNodeIds, ["u"]);
    assert.equal(result.nodes.u?.status, "uncertain");
    assert.equal(result.nodes.after?.status, "blocked");
    assert.equal(result.nodes.after?.receipt, undefined);
    assert.equal(result.programStatus, "uncertain");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.programContext?.nodeId, "u");
    assert.equal(calls[0]?.actionIdempotencyKey, "act_dag-uncertain_u");
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);
  } finally {
    await harness.close();
  }
});

test("resolvedAtExecution argument may be omitted and receipt resolvedArguments is preserved", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const result = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "dag-resolve",
        nodes: [
          {
            nodeId: "r",
            actionId: PROBE_ACTION_IDS.resolve,
            actionVersion: 1,
            arguments: {},
            dependsOn: [],
            orderedAfter: [],
          },
        ],
      },
      { deadlineMs: 2_000 },
    );
    assert.equal(result.programStatus, "succeeded");
    assert.deepEqual(result.scheduledNodeIds, ["r"]);
    assert.equal(result.nodes.r?.status, "succeeded");
    assert.deepEqual(result.nodes.r?.receipt?.resolvedArguments, { target: PROBE_RESOLVED_TARGET });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.arguments, {});
  } finally {
    await harness.close();
  }
});

test("invalid graph, catalog coverage, arguments and bounds fail before any adapter side effect", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const assertNoSideEffect = async (
      request: ActionProgramRequest,
      options: ActionProgramOptions,
      expected: RegExp,
    ): Promise<void> => {
      const callsBefore = calls.length;
      const effectsBefore = (await readSideEffects(harness.journalPath)).length;
      await assert.rejects(runGameAdapterProgram(harness.bridge, request, options), expected);
      assert.equal(calls.length, callsBefore, "validation failure must not call executeAction");
      assert.equal((await readSideEffects(harness.journalPath)).length, effectsBefore);
    };
    const moveNode = {
      nodeId: "n1",
      actionId: PROBE_ACTION_IDS.move,
      actionVersion: 1,
      arguments: { to: "valid" },
    };

    await assertNoSideEffect(
      { programId: "invalid-dup", nodes: [moveNode, { ...moveNode }] },
      { deadlineMs: 2_000 },
      /program_node_duplicated:invalid-dup:n1/u,
    );
    await assertNoSideEffect(
      { programId: "invalid-unknown", nodes: [{ ...moveNode, dependsOn: ["missing"] }] },
      { deadlineMs: 2_000 },
      /program_dependency_unknown:invalid-unknown:n1->missing/u,
    );
    await assertNoSideEffect(
      { programId: "invalid-self", nodes: [{ ...moveNode, dependsOn: ["n1"] }] },
      { deadlineMs: 2_000 },
      /program_dependency_self:invalid-self:n1/u,
    );
    await assertNoSideEffect(
      {
        programId: "invalid-cycle",
        nodes: [
          { ...moveNode, nodeId: "n1", dependsOn: ["n2"] },
          { ...moveNode, nodeId: "n2", dependsOn: ["n1"] },
        ],
      },
      { deadlineMs: 2_000 },
      /program_graph_cycle:invalid-cycle:/u,
    );
    await assertNoSideEffect(
      {
        programId: "invalid-catalog",
        nodes: [{ ...moveNode, actionId: "probe_missing", arguments: {} }],
      },
      { deadlineMs: 2_000 },
      /program_action_not_in_catalog:invalid-catalog:n1:probe_missing@1/u,
    );
    await assertNoSideEffect(
      {
        programId: "invalid-args",
        nodes: [{ ...moveNode, arguments: {} }],
      },
      { deadlineMs: 2_000 },
      /program_arguments_invalid:invalid-args:n1:\$\.arguments\.to:adapter_data_required_missing/u,
    );
    await assertNoSideEffect(
      {
        programId: "invalid-resolve-arg",
        nodes: [
          {
            nodeId: "n1",
            actionId: PROBE_ACTION_IDS.resolve,
            actionVersion: 1,
            arguments: { target: 7 },
          },
        ],
      },
      { deadlineMs: 2_000 },
      /program_arguments_invalid:invalid-resolve-arg:n1:\$\.arguments\.target:adapter_data_type_mismatch/u,
    );
    await assertNoSideEffect(
      { programId: "invalid-deadline", nodes: [moveNode] },
      {},
      /program_deadline_missing:invalid-deadline:n1/u,
    );
    await assertNoSideEffect(
      { programId: "invalid-deadline", nodes: [moveNode] },
      { deadlineMs: 0 },
      /program_deadline_invalid:invalid-deadline:n1/u,
    );
    await assertNoSideEffect(
      { programId: "invalid-stop-epoch", nodes: [moveNode] },
      { deadlineMs: 2_000, stopEpoch: -1 },
      /program_stop_epoch_invalid:invalid-stop-epoch/u,
    );
    assert.equal(harness.bridge.catalogRevision, 1);
    assert.equal(harness.bridge.phase, "ready");
  } finally {
    await harness.close();
  }
});

test("stopSession cancels the in-flight node and pending nodes without dispatch", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    let stopRequested = false;
    let stopSettled: GameAdapterStopSettled | undefined;
    const result = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "dag-stop",
        nodes: [
          {
            nodeId: "a",
            actionId: PROBE_ACTION_IDS.stall,
            actionVersion: 1,
            arguments: {},
            dependsOn: [],
            orderedAfter: [],
          },
          {
            nodeId: "b",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "never-after-stop" },
            dependsOn: ["a"],
            orderedAfter: [],
          },
        ],
      },
      {
        deadlineMs: 2_000,
        stopEpoch: 7,
        shouldStop: () => stopRequested,
        onNodeSent: async (node) => {
          if (node.nodeId !== "a") return;
          stopRequested = true;
          stopSettled = await harness.bridge.stopSession({ stopEpoch: 7, reason: "probe_stop" });
        },
      },
    );
    assert.ok(stopSettled !== undefined);
    assert.equal(stopSettled.stopEpoch, 7);
    assert.equal(stopSettled.status, "cancelled");
    assert.deepEqual(result.scheduledNodeIds, ["a"]);
    assert.equal(result.nodes.a?.status, "cancelled");
    assert.equal(result.nodes.a?.receipt?.status, "cancelled");
    assert.equal(result.nodes.a?.receipt?.code, "stopped_before_effect");
    assert.equal(result.nodes.b?.status, "cancelled");
    assert.equal(result.nodes.b?.receipt, undefined);
    assert.equal(result.programStatus, "cancelled");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.programContext?.nodeId, "a");
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);
  } finally {
    await harness.close();
  }
});

test("AbortSignal during an in-flight node sends session.stop and cancels pending nodes", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const stopCalls: { stopEpoch: number; reason: string }[] = [];
    const originalStop = harness.bridge.stopSession.bind(harness.bridge);
    Object.defineProperty(harness.bridge, "stopSession", {
      configurable: true,
      value: async (request: { stopEpoch: number; reason: string }) => {
        stopCalls.push(request);
        return await originalStop(request);
      },
    });
    const controller = new AbortController();
    const result = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "dag-abort",
        nodes: [
          {
            nodeId: "a",
            actionId: PROBE_ACTION_IDS.stall,
            actionVersion: 1,
            arguments: {},
          },
          {
            nodeId: "b",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "never-after-abort" },
            dependsOn: ["a"],
          },
        ],
      },
      {
        deadlineMs: 2_000,
        stopEpoch: 5,
        signal: controller.signal,
        onNodeSent: (node) => {
          if (node.nodeId === "a") controller.abort();
        },
      },
    );
    assert.equal(stopCalls.length, 1);
    assert.equal(stopCalls[0]?.stopEpoch, 5);
    assert.equal(stopCalls[0]?.reason, "program_stop:dag-abort");
    assert.deepEqual(result.scheduledNodeIds, ["a"]);
    assert.equal(result.nodes.a?.status, "cancelled");
    assert.equal(result.nodes.a?.receipt?.code, "stopped_before_effect");
    assert.equal(result.nodes.b?.status, "cancelled");
    assert.equal(result.nodes.b?.receipt, undefined);
    assert.equal(result.programStatus, "cancelled");
    assert.equal(calls.length, 1);
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);
  } finally {
    await harness.close();
  }
});

test("shouldStop polled during an in-flight node sends session.stop and cancels pending nodes", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const stopCalls: { stopEpoch: number; reason: string }[] = [];
    const originalStop = harness.bridge.stopSession.bind(harness.bridge);
    Object.defineProperty(harness.bridge, "stopSession", {
      configurable: true,
      value: async (request: { stopEpoch: number; reason: string }) => {
        stopCalls.push(request);
        return await originalStop(request);
      },
    });
    let stopRequested = false;
    const result = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "dag-poll-stop",
        nodes: [
          {
            nodeId: "a",
            actionId: PROBE_ACTION_IDS.stall,
            actionVersion: 1,
            arguments: {},
          },
          {
            nodeId: "b",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "never-after-poll-stop" },
            dependsOn: ["a"],
          },
        ],
      },
      {
        deadlineMs: 2_000,
        stopEpoch: 6,
        shouldStop: () => stopRequested,
        onNodeSent: (node) => {
          if (node.nodeId === "a")
            setTimeout(() => {
              stopRequested = true;
            }, 10);
        },
      },
    );
    assert.equal(stopCalls.length, 1);
    assert.equal(stopCalls[0]?.stopEpoch, 6);
    assert.equal(result.scheduledNodeIds.length, 1);
    assert.equal(result.nodes.a?.status, "cancelled");
    assert.equal(result.nodes.b?.status, "cancelled");
    assert.equal(result.programStatus, "cancelled");
    assert.equal(calls.length, 1);
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);
  } finally {
    await harness.close();
  }
});

test("mid-program catalog republish fails closed without retry or rebind", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    await assert.rejects(
      runGameAdapterProgram(
        harness.bridge,
        {
          programId: "republish-program",
          nodes: [
            {
              nodeId: "bump",
              actionId: PROBE_ACTION_IDS.republish,
              actionVersion: 1,
              arguments: {},
              dependsOn: [],
              orderedAfter: [],
            },
            {
              nodeId: "next",
              actionId: PROBE_ACTION_IDS.move,
              actionVersion: 1,
              arguments: { to: "must-not-run" },
              dependsOn: ["bump"],
              orderedAfter: [],
            },
          ],
        },
        { deadlineMs: 2_000 },
      ),
      /program_catalog_revision_changed:republish-program:1:2/u,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.programContext?.nodeId, "bump");
    assert.equal(calls[0]?.actionIdempotencyKey, "act_republish-program_bump");
    assert.equal(harness.bridge.catalogRevision, 2);
    assert.equal(harness.bridge.phase, "ready");
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);

    const fresh = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "fresh-after-republish",
        nodes: [
          {
            nodeId: "fresh",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "fresh" },
          },
        ],
      },
      { deadlineMs: 2_000 },
    );
    assert.equal(fresh.programStatus, "succeeded");
    assert.equal(fresh.nodes.fresh?.receipt?.catalogRevision, 2);
    assert.equal(calls.length, 2);
    assert.equal((await readSideEffects(harness.journalPath)).length, 1);
  } finally {
    await harness.close();
  }
});

test("HostService wrapper delegates and refuses after the Host is closed", async () => {
  const harness = await launchFixtureHarness();
  try {
    const request: ActionProgramRequest = {
      programId: "service-program",
      nodes: [
        {
          nodeId: "s1",
          actionId: PROBE_ACTION_IDS.move,
          actionVersion: 1,
          arguments: { to: "via-service" },
        },
      ],
    };
    const result = await harness.service.runGameAdapterProgram(harness.bridge, request, { deadlineMs: 2_000 });
    assert.equal(result.programStatus, "succeeded");
    assert.deepEqual(result.nodes.s1?.receipt?.programContext, { programId: "service-program", nodeId: "s1" });
    assert.equal((await readSideEffects(harness.journalPath)).length, 1);

    harness.service.close();
    await assert.rejects(
      harness.service.runGameAdapterProgram(harness.bridge, request, { deadlineMs: 2_000 }),
      /host_closed/u,
    );
    assert.equal((await readSideEffects(harness.journalPath)).length, 1);
  } finally {
    await harness.close();
  }
});

function requiredResolvedAdapterScript(): string {
  const descriptor = {
    id: PROBE_ACTION_IDS.resolve,
    version: 1,
    title: "Resolve required target at execution",
    description: "Requires target in the input schema while marking it resolved at execution.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["target"],
      properties: { target: { type: "string", resolvedAtExecution: true } },
    },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      properties: { target: { type: "string" } },
    },
    policyTags: ["world_mutation"],
  };
  return `import { createInterface } from "node:readline";
const protocol = ${JSON.stringify(GAME_ADAPTER_PROTOCOL)};
const descriptor = ${JSON.stringify(descriptor)};
const helloRequestId = "evt_hello_1";
const claimRequestId = "evt_claim_1";
let receiptSequence = 0;
function write(frame) { process.stdout.write(JSON.stringify(frame) + "\\n"); }
write({
  protocol,
  type: "hello",
  requestId: helloRequestId,
  payload: {
    adapterId: ${JSON.stringify(FAKE_ADAPTER_ID)},
    adapterVersion: "0.1.0",
    protocolVersion: 1,
    capabilities: ${JSON.stringify(FAKE_ADAPTER_CAPABILITIES)},
    observationKinds: ${JSON.stringify(FAKE_ADAPTER_OBSERVATION_KINDS)},
  },
});
createInterface({ input: process.stdin }).on("line", (line) => {
  let frame;
  try { frame = JSON.parse(line); } catch { return; }
  if (frame.type === "welcome" && frame.replyTo === helloRequestId) {
    write({
      protocol,
      type: "session.claim",
      requestId: claimRequestId,
      payload: {
        integrationId: ${JSON.stringify(FAKE_ADAPTER_ID)},
        saveId: ${JSON.stringify(FAKE_ADAPTER_SAVE_ID)},
        worldId: ${JSON.stringify(FAKE_ADAPTER_WORLD_ID)},
        playerId: ${JSON.stringify(FAKE_ADAPTER_PLAYER_ID)},
        gameVersion: "1.0.0",
        modVersion: "0.1.0",
      },
    });
    return;
  }
  if (frame.type === "session.bind" && frame.replyTo === claimRequestId) {
    write({
      protocol,
      type: "catalog.publish",
      requestId: "evt_catalog_1",
      sessionId: frame.payload.sessionId,
      seq: 1,
      payload: {
        catalogRevision: 1,
        actions: [descriptor],
        limits: ${JSON.stringify(FAKE_ADAPTER_CATALOG_LIMITS)},
      },
    });
    return;
  }
  if (frame.type === "action.execute") {
    receiptSequence += 1;
    const payload = frame.payload;
    write({
      protocol,
      type: "action.receipt",
      requestId: "evt_receipt_" + receiptSequence,
      replyTo: frame.requestId,
      payload: {
        actionId: payload.actionId,
        actionVersion: payload.actionVersion,
        catalogRevision: payload.catalogRevision,
        actionIdempotencyKey: payload.actionIdempotencyKey,
        ...(payload.programContext === undefined ? {} : { programContext: payload.programContext }),
        status: "succeeded",
        resolvedArguments: { target: "resolved:required" },
        result: { target: "resolved:required" },
        evidence: { nativeEvent: "probe_resolve_required" },
        postcondition: { satisfied: true },
        worldRevision: 10,
      },
    });
  }
});
process.stdin.resume();
`;
}

test("schema-required resolvedAtExecution properties may be omitted while provided values are still validated", async () => {
  const root = await canonicalTestRoot("gamebuddy-action-program-resolve-");
  const scriptPath = join(root, "required-resolved-adapter.mjs");
  await writeFile(scriptPath, requiredResolvedAdapterScript(), "utf8");
  const service = createHostService();
  let bridge: GameAdapterProcessHost | undefined;
  try {
    bridge = await service.launchGameAdapterProcess(baseOptions([scriptPath]));
    const launched = bridge;
    await waitFor(() => launched.catalogRevision !== undefined || launched.phase === "closed");
    assert.equal(launched.catalogRevision, 1);
    const calls = recordExecuteCalls(launched);

    const result = await runGameAdapterProgram(
      launched,
      {
        programId: "required-resolved",
        nodes: [
          {
            nodeId: "r",
            actionId: PROBE_ACTION_IDS.resolve,
            actionVersion: 1,
            arguments: {},
          },
        ],
      },
      { deadlineMs: 2_000 },
    );
    assert.equal(result.programStatus, "succeeded");
    assert.deepEqual(result.nodes.r?.receipt?.resolvedArguments, { target: "resolved:required" });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.arguments, {});

    await assert.rejects(
      runGameAdapterProgram(
        launched,
        {
          programId: "required-resolved-invalid",
          nodes: [
            {
              nodeId: "r",
              actionId: PROBE_ACTION_IDS.resolve,
              actionVersion: 1,
              arguments: { target: 5 },
            },
          ],
        },
        { deadlineMs: 2_000 },
      ),
      /program_arguments_invalid:required-resolved-invalid:r:\$\.arguments\.target:adapter_data_type_mismatch/u,
    );
    assert.equal(calls.length, 1);
  } finally {
    if (bridge !== undefined) await bridge.close().catch(() => undefined);
    service.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("policy denied action rejects the whole program before any dispatch", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const policy: IntegrationActionPolicy = {
      policyVersion: 1,
      deniedActions: [PROBE_ACTION_IDS.move],
      deniedFamilies: [],
    };
    await assert.rejects(
      runGameAdapterProgram(
        harness.bridge,
        {
          programId: "denied-action",
          nodes: [
            {
              nodeId: "a",
              actionId: PROBE_ACTION_IDS.move,
              actionVersion: 1,
              arguments: { to: "denied" },
            },
            {
              nodeId: "b",
              actionId: PROBE_ACTION_IDS.resolve,
              actionVersion: 1,
              arguments: {},
            },
          ],
        },
        { deadlineMs: 2_000, policy },
      ),
      /program_action_denied:denied-action:a:action/u,
    );
    assert.equal(calls.length, 0);
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);
  } finally {
    await harness.close();
  }
});

test("policy denied family matches external adapter policy tags before any dispatch", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const policy: IntegrationActionPolicy = {
      policyVersion: 1,
      deniedActions: [],
      deniedFamilies: ["world_mutation"],
    };
    await assert.rejects(
      runGameAdapterProgram(
        harness.bridge,
        {
          programId: "denied-tag",
          nodes: [
            {
              nodeId: "n1",
              actionId: PROBE_ACTION_IDS.move,
              actionVersion: 1,
              arguments: { to: "denied-by-tag" },
            },
          ],
        },
        { deadlineMs: 2_000, policy },
      ),
      /program_action_denied:denied-tag:n1:tag:world_mutation/u,
    );
    assert.equal(calls.length, 0);
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);
  } finally {
    await harness.close();
  }
});

test("policy with unrelated denies allows the normal program", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const policy: IntegrationActionPolicy = {
      policyVersion: 1,
      deniedActions: ["probe_unrelated_action"],
      deniedFamilies: ["unrelated_family"],
    };
    const result = await runGameAdapterProgram(
      harness.bridge,
      {
        programId: "policy-allowed",
        nodes: [
          {
            nodeId: "ok",
            actionId: PROBE_ACTION_IDS.move,
            actionVersion: 1,
            arguments: { to: "allowed" },
          },
        ],
      },
      { deadlineMs: 2_000, policy },
    );
    assert.equal(result.programStatus, "succeeded");
    assert.deepEqual(result.scheduledNodeIds, ["ok"]);
    assert.equal(result.nodes.ok?.status, "succeeded");
    assert.equal(calls.length, 1);
    const effects = await readSideEffects(harness.journalPath);
    assert.equal(effects.length, 1);
    assert.deepEqual(effects[0]?.arguments, { to: "allowed" });
  } finally {
    await harness.close();
  }
});

test("invalid policy shape fails closed before any dispatch", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const invalidPolicies: readonly unknown[] = [
      { policyVersion: 2, deniedActions: [], deniedFamilies: [] },
      { policyVersion: 1, deniedActions: PROBE_ACTION_IDS.move, deniedFamilies: [] },
      { policyVersion: 1, deniedActions: [], deniedFamilies: { world_mutation: true } },
      { policyVersion: 1, deniedActions: [7], deniedFamilies: [] },
      { policyVersion: 1, deniedActions: [], deniedFamilies: ["world_mutation", null] },
      null,
    ];
    for (const invalidPolicy of invalidPolicies) {
      const callsBefore = calls.length;
      const effectsBefore = (await readSideEffects(harness.journalPath)).length;
      await assert.rejects(
        runGameAdapterProgram(
          harness.bridge,
          {
            programId: "invalid-policy",
            nodes: [
              {
                nodeId: "n1",
                actionId: PROBE_ACTION_IDS.move,
                actionVersion: 1,
                arguments: { to: "must-not-run" },
              },
            ],
          },
          { deadlineMs: 2_000, policy: invalidPolicy as IntegrationActionPolicy },
        ),
        /program_policy_invalid:invalid-policy/u,
      );
      assert.equal(calls.length, callsBefore, "invalid policy must not call executeAction");
      assert.equal((await readSideEffects(harness.journalPath)).length, effectsBefore);
    }
    assert.equal(calls.length, 0);
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);
  } finally {
    await harness.close();
  }
});

test("denial of a later node prevents earlier node dispatch", async () => {
  const harness = await launchFixtureHarness();
  try {
    const calls = recordExecuteCalls(harness.bridge);
    const policy: IntegrationActionPolicy = {
      policyVersion: 1,
      deniedActions: [PROBE_ACTION_IDS.resolve],
      deniedFamilies: [],
    };
    await assert.rejects(
      runGameAdapterProgram(
        harness.bridge,
        {
          programId: "later-denied",
          nodes: [
            {
              nodeId: "n1",
              actionId: PROBE_ACTION_IDS.move,
              actionVersion: 1,
              arguments: { to: "earlier-allowed" },
              dependsOn: [],
              orderedAfter: [],
            },
            {
              nodeId: "n2",
              actionId: PROBE_ACTION_IDS.resolve,
              actionVersion: 1,
              arguments: {},
              dependsOn: ["n1"],
              orderedAfter: [],
            },
          ],
        },
        { deadlineMs: 2_000, policy },
      ),
      /program_action_denied:later-denied:n2:action/u,
    );
    assert.equal(calls.length, 0);
    assert.equal((await readSideEffects(harness.journalPath)).length, 0);
  } finally {
    await harness.close();
  }
});

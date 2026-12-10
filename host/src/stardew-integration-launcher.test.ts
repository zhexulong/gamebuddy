import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import test from "node:test";

import { TERMINAL_EXECUTION_STATES } from "./execution-correlation-ledger.js";
import { MODEL_STOP_REASON_CODE } from "./event-pump.js";
import type { ExecutionWake } from "./integration-launcher.js";
import type { BridgeMessage, ExecutionOrigin, ExecutionState, Scope } from "./games/stardew/bridge/protocol.js";
import {
  getAuthenticatedStardewPresentationPortForPreview,
  parseStardewLauncherConfig,
  STARDEW_INTEGRATION_LAUNCHER,
} from "./composition/stardew/stardew-integration-launcher.js";

const base = { pipeName: "gamebuddy_fixture", bridgeToken: "a".repeat(32) };
const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "farmhand_01",
  companionId: "companion_01",
};
const token = "launcher_test_token_123456";
const identity = {
  playerId: scope.playerId,
  companionId: scope.companionId,
  saveId: scope.saveId,
  worldId: scope.worldId,
};

test("Stardew launcher config accepts only a bounded BCP-47 expected presentation locale", () => {
  assert.equal(
    parseStardewLauncherConfig({ ...base, expectedPresentationLocale: "zh-CN" }).expectedPresentationLocale,
    "zh-CN",
  );
  assert.throws(
    () => parseStardewLauncherConfig({ ...base, expectedPresentationLocale: "zh CN" }),
    /invalid_stardew_launcher_config/,
  );
  assert.throws(
    () => parseStardewLauncherConfig({ ...base, expectedPresentationLocale: 1 }),
    /invalid_stardew_launcher_config/,
  );
});

test("Stardew launcher config rejects malformed knowledge before any bridge connection", () => {
  assert.throws(
    () => parseStardewLauncherConfig({ ...base, gameVersion: "1.6.15", knowledge: { bundleVersion: 1 } }),
    /invalid_knowledge_bundle/,
  );
  assert.throws(
    () => parseStardewLauncherConfig({ ...base, knowledge: { bundleVersion: 1 } }),
    /invalid_stardew_launcher_config/,
  );
  assert.throws(() => parseStardewLauncherConfig({ ...base, unexpected: true }), /invalid_stardew_launcher_config/);
});

test("Stardew launcher config keeps a version-bound validated knowledge bundle", () => {
  const config = parseStardewLauncherConfig({
    ...base,
    gameVersion: "1.6.15",
    knowledge: {
      bundleVersion: 1,
      integrationId: "stardew",
      gameVersion: "1.6.15",
      rules: [
        {
          id: "fixture_rule",
          integrationId: "stardew",
          gameVersion: "1.6.15",
          capability: "move_to_tile",
          text: "Use the current authoritative snapshot.",
        },
      ],
    },
  });
  assert.equal(config.knowledge?.rules.length, 1);
  assert.equal(config.knowledge?.gameVersion, "1.6.15");
});

test("Stardew launcher publishes one bounded terminal wake for every terminal receipt state", async () => {
  for (const state of TERMINAL_EXECUTION_STATES) {
    if (state === "invalidated") continue;
    const { launch, mod } = await launchWithFakeMod();
    try {
      assert.ok(launch.events.onExecutionWake);
      const wake = nextWake(launch.events.onExecutionWake);
      mod.sendInbound(receiptMessage(state));
      assert.deepEqual(await wake, {
        kind: "terminal",
        requestId: "request_1",
        executionId: "execution_1",
        state,
        reasonCode: `reason_${state}`,
      });
    } finally {
      launch.close();
      await mod.stop();
    }
  }
});

test("Stardew launcher never publishes an execution wake for progress receipts", async () => {
  for (const state of ["accepted", "running", "meaningful_progress"] as const) {
    const { launch, mod } = await launchWithFakeMod();
    try {
      assert.ok(launch.events.onExecutionWake);
      const wakes: ExecutionWake[] = [];
      launch.events.onExecutionWake((wake) => wakes.push(wake));
      mod.sendInbound(receiptMessage(state));
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
      assert.deepEqual(wakes, [], `${state} receipt must not publish a wake`);
    } finally {
      launch.close();
      await mod.stop();
    }
  }
});

test("Stardew launcher publishes an invalidated wake and freezes the launcher-owned projection without closing the execution gate", async () => {
  const { launch, mod } = await launchWithFakeMod();
  try {
    assert.ok(launch.events.onExecutionWake);
    const wake = nextWake(launch.events.onExecutionWake);
    mod.sendInbound(receiptMessage("invalidated"));
    assert.deepEqual(await wake, { kind: "invalidated", reasonCode: "reason_invalidated" });
    assert.ok(launch.connection.executionGate);
    // 52866c06 (decided option b): an invalidated receipt freezes the
    // launcher-owned records (asserted below) but deliberately does NOT close
    // the execution gate. A native modal interruption produces exactly an
    // invalidated receipt, and closing the gate refused the very action that
    // clears the interruption (ladder 6: five `dismiss_modal` calls, all
    // `integration_not_ready`). `disconnect()` is what still closes the gate.
    assert.equal(launch.connection.executionGate.executable, true);
    // Native invalidation also closes the launcher-owned preview projection:
    // the record behind it reports closed immediately, not merely non-executable.
    assert.throws(
      () => getAuthenticatedStardewPresentationPortForPreview(launch),
      /authenticated_stardew_presentation_port_required/,
    );
  } finally {
    launch.close();
    await mod.stop();
  }
});

test("terminal receipts buffered before the Host listener mounts are replayed exactly once", async () => {
  const pipeName = `gamebuddy_launcher_buffered_${process.pid}_${randomUUID().replaceAll("-", "")}`;
  let peer: Socket | undefined;
  let sendInbound: ((message: unknown) => void) | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const message = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (message.type === "hello") {
          socket.write(
            frame({
              ...message,
              messageId: "mod_hello_buffered",
              type: "hello_ack",
              payload: {
                sessionId: "session_buffered",
                capabilities: [],
                policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
                catalogRevision: 1,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "unattested",
                launchGeneration: null,
              },
            }),
          );
          // The terminal receipt is already on the wire before the Host can
          // mount its fact listener; the launcher must buffer and replay it. A LONE execution's receipt is the one the
          // stream has to carry, because nothing else will ever state it.
          socket.write(frame(receiptMessage("blocked", { origin: STANDALONE_ORIGIN })));
        } else if (message.type === "observe_request") {
          socket.write(
            frame({
              ...message,
              messageId: "mod_snapshot_buffered",
              type: "snapshot",
              payload: snapshotPayload(1),
            }),
          );
        }
      }
    });
    sendInbound = (message: unknown) => socket.write(frame(message));
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  let launch: Awaited<ReturnType<typeof STARDEW_INTEGRATION_LAUNCHER.launch>> | undefined;
  try {
    launch = await connectAfterPipeListen(pipeName, () =>
      STARDEW_INTEGRATION_LAUNCHER.launch({ identity, config: { pipeName, bridgeToken: token } }),
    );
    const facts: string[] = [];
    launch.events.onFact((fact) => facts.push(`${fact.kind}:${fact.payload.state}`));
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    assert.deepEqual(
      facts,
      ["execution_receipt:blocked"],
      "the buffered terminal receipt must be replayed exactly once",
    );
    // Receipts arriving after the mount flow directly and stay single-delivery.
    assert.ok(launch.events.onExecutionWake);
    const wake = nextWake(launch.events.onExecutionWake);
    sendInbound!(receiptMessage("failed", { origin: STANDALONE_ORIGIN }));
    assert.deepEqual(await wake, {
      kind: "terminal",
      requestId: "request_1",
      executionId: "execution_1",
      state: "failed",
      reasonCode: "reason_failed",
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    assert.deepEqual(facts, ["execution_receipt:blocked", "execution_receipt:failed"]);
  } finally {
    launch?.close();
    peer?.destroy();
    await close(server);
  }
});

test("Stardew launcher does not broadcast a receipt whose answer the model already holds", async () => {
  // THE INGRESS SUPPRESSION, measured in both directions on the real pipe. Each case gets its own launch so no case can be
  // excused by another's window, and the population says which shape is withheld and why.
  const cases = [
    {
      label: "a programme node's terminal receipt",
      message: receiptMessage("succeeded"),
      broadcast: false,
      wake: "terminal",
      why: "program_settled is the one answer the plan is owed",
    },
    {
      label: "a lone execution's terminal receipt",
      message: receiptMessage("succeeded", { origin: STANDALONE_ORIGIN }),
      broadcast: true,
      wake: "terminal",
      why: "nothing else will ever state a lone outcome",
    },
    {
      label: "a cancel she asked for",
      message: receiptMessage("cancelled", { origin: STANDALONE_ORIGIN, reasonCode: MODEL_STOP_REASON_CODE }),
      broadcast: false,
      wake: "terminal",
      why: "her own tool result already carries it",
    },
    {
      label: "a cancel the Mod performed",
      message: receiptMessage("cancelled", { origin: STANDALONE_ORIGIN }),
      broadcast: true,
      wake: "terminal",
      why: "an obstruction she has not been told about",
    },
    {
      label: "a programme node still running",
      message: receiptMessage("accepted"),
      broadcast: true,
      wake: undefined,
      why: "the non-terminal states are the pump's own in-flight reading",
    },
    {
      label: "an invalidated receipt",
      message: receiptMessage("invalidated"),
      broadcast: true,
      wake: "invalidated",
      why: "an interruption that freezes the launcher's projection",
    },
  ] as const;

  const findings: string[] = [];
  for (const entry of cases) {
    const { launch, mod } = await launchWithFakeMod();
    try {
      const facts: string[] = [];
      launch.events.onFact((fact) => {
        if (fact.kind === "execution_receipt") facts.push(String(fact.payload.state));
      });
      // THE WAKE IS THE HOST'S OWN LEDGER SIGNAL AND IS NOT SUPPRESSED: a withheld fact that also stopped waking the Host
      // would turn one removal into two. The listener is armed before the fact is sent, because both travel on one frame.
      const wake = entry.wake === undefined ? undefined : nextWake(launch.events.onExecutionWake!);
      mod.sendInbound(entry.message);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
      const arrived = facts.length > 0;
      if (arrived !== entry.broadcast)
        findings.push(
          entry.label +
            ": was " +
            (arrived ? "broadcast" : "withheld") +
            ", and it should have been " +
            (entry.broadcast ? "broadcast" : "withheld") +
            " (" +
            entry.why +
            ")",
        );
      if (wake !== undefined) {
        const published = await wake;
        if (published.kind !== entry.wake)
          findings.push(entry.label + ": published a " + published.kind + " wake instead of a " + entry.wake);
      }
    } finally {
      launch.close();
      await mod.stop();
    }
  }
  assert.deepEqual(
    findings,
    [],
    "receipts examined " + String(cases.length) + ": " + findings.join("; "),
  );
});

function frame(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.allocUnsafe(4);
  header.writeInt32LE(payload.byteLength, 0);
  return Buffer.concat([header, payload]);
}

function snapshotPayload(revision: number) {
  return {
    discoveryRadius: 6,
    revision,
    location: "Farm",
    tile: { x: 5, y: 8 },
    stamina: 250,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: ["inspect_self"],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    activeExecution: null,
  };
}

let receiptSequence = 0;

/** The origin a lone dispatch states: nothing owns the execution, so nothing but its receipt will ever state it. */
const STANDALONE_ORIGIN = Object.freeze({ kind: "standalone" as const });

/**
 * A validated Mod-originated receipt frame.
 *
 * `origin` and `reasonCode` are parameters because they are the two fields the ingress suppression reads: a programme's
 * NODE is answered by its programme's settlement, and a cancel SHE asked for is answered by her own tool result.
 */
function receiptMessage(
  state: ExecutionState,
  options: Readonly<{ origin?: ExecutionOrigin; reasonCode?: string }> = {},
): BridgeMessage {
  receiptSequence += 1;
  return {
    protocolVersion: 1,
    messageId: `mod_receipt_${receiptSequence}`,
    correlationId: `receipt_corr_${receiptSequence}`,
    timestampMs: Date.now(),
    scope,
    type: "execution_receipt",
    payload: {
      executionId: "execution_1",
      actionId: "move_to_tile",
      requestId: "request_1",
      state,
      reasonCode: options.reasonCode ?? `reason_${state}`,
      revision: 2,
      evidence: null,
      // Every receipt the Mod emits states whose execution it is (`protocol.ts#ExecutionOrigin`); a frame without one is
      // refused as `invalid_receipt`, so a fixture that omitted it would be testing the refusal instead of the wake.
      origin: options.origin ?? { kind: "programme", programId: "plan_launcher_01", nodeId: "n01" },
    },
  };
}

type FakeMod = Readonly<{
  sendInbound(message: unknown): void;
  stop(): Promise<void>;
}>;

async function launchWithFakeMod(): Promise<{
  launch: Awaited<ReturnType<typeof STARDEW_INTEGRATION_LAUNCHER.launch>>;
  mod: FakeMod;
}> {
  const pipeName = `gamebuddy_launcher_wake_${process.pid}_${randomUUID().replaceAll("-", "")}`;
  let sendInbound: ((message: unknown) => void) | undefined;
  let peer: Socket | undefined;
  const server = createServer((socket: Socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const message = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")) as BridgeMessage;
        buffer = buffer.subarray(4 + length);
        if (message.type === "hello")
          socket.write(
            frame({
              ...message,
              messageId: "mod_hello_wake",
              type: "hello_ack",
              payload: {
                sessionId: "session_wake",
                capabilities: ["inspect_self"],
                policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
                catalogRevision: 1,
                enabledActionIds: [],
                presentationLocale: "en-US",
                registrations: [
                  {
                    actionId: "move_to_tile",
                    familyId: "movement_navigation",
                    identityVersion: 1,
                    lifecycle: "published",
                    kind: "execution",
                  },
                ],
                runtimeRole: "unattested",
                launchGeneration: null,
              },
            }),
          );
        else if (message.type === "observe_request")
          socket.write(
            frame({
              ...message,
              messageId: "mod_snapshot_wake",
              type: "snapshot",
              payload: snapshotPayload(1),
            }),
          );
      }
    });
    sendInbound = (message: unknown) => socket.write(frame(message));
  });
  await new Promise<void>((resolvePromise, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolvePromise()).once("error", reject),
  );
  const launch = await connectAfterPipeListen(pipeName, () =>
    STARDEW_INTEGRATION_LAUNCHER.launch({ identity, config: { pipeName, bridgeToken: token } }),
  );
  return {
    launch,
    mod: Object.freeze({
      sendInbound: (message: unknown) => sendInbound!(message),
      stop: async () => {
        peer?.destroy();
        await close(server);
      },
    }),
  };
}

function isPipeListenerNotReady(error: unknown): boolean {
  return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

async function connectAfterPipeListen<T>(_pipeName: string, connect: () => Promise<T>): Promise<T> {
  const deadlineMs = Date.now() + 5_000;
  let lastError: unknown;
  while (Date.now() < deadlineMs) {
    try {
      return await connect();
    } catch (error) {
      lastError = error;
      if (!isPipeListenerNotReady(error)) throw error;
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 25));
    }
  }
  throw lastError;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolvePromise, reject) =>
    server.close((error) => (error === undefined ? resolvePromise() : reject(error))),
  );
}

function nextWake(onExecutionWake: (listener: (wake: ExecutionWake) => void) => () => void): Promise<ExecutionWake> {
  return new Promise<ExecutionWake>((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error("execution_wake_timeout")), 2_000);
    const unsubscribe = onExecutionWake((wake) => {
      clearTimeout(timer);
      unsubscribe();
      resolvePromise(wake);
    });
  });
}

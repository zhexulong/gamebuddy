import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  type ActionExecutionCoordinator,
  createActionExecutionCoordinator,
} from "../../../action-execution-coordinator.internal.js";
import type { ProductionGamePermit } from "../../../continuity-semantic-store/continuity-semantic-production-store.js";
import { FACT_PRODUCER } from "../../../event-pump.js";
import type { GameConnection } from "../../../game-connection.js";
import { createIntegrationActionCatalog, type GameIntegrationAdapter } from "../../../game-integration-adapter.js";
import type { ConfigurableIntegrationLauncher } from "../../../integration-catalog.js";
import { type IntegrationLaunchHandle, RECEIPT_BACKED_INTEGRATION_AUTHORITY } from "../../../integration-launcher.js";
import { bindWindowsStaleLockReclaimer } from "../../../path-lock.js";
import { settledProgramAnswer } from "../../../program-settlement-digest.js";
import { MAX_PROGRAM_STATUS_WAIT_MS, planBatchAnswer } from "../../../program-status-wait.js";
import { canonicalTestRoot } from "../../../test-support/canonical-test-root.test-support.js";
import { readSourceShape } from "../../../test-support/source-shape.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "../../../windows-stale-lock-reclaimer/index.js";
import { ROOT } from "../../../wire-declaration.test-support.js";
import {
  brandRuntimeOwnerIdentity,
  drainBindingMaterializations,
  type GameRuntimeBindingExecution,
  mintBindingToken,
  mintGameRuntimeBindingFacts,
  type OpaqueGameRuntimeBindingToken,
  type ReservedGameRuntimeMaterialization,
  reserveGameRuntimeMaterialization,
  revokeBindingToken,
  stopAcceptingBindingMaterialization,
  withConsumedBindingExecution,
} from "../continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.internal.js";
import type { GameRuntimeBinding } from "../continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.js";
import { StardewExecutionRecoverySupervisor } from "../stardew-execution-recovery-supervisor.js";
import { StardewLogicalActionRecoveryJournal } from "../stardew-logical-action-recovery-journal.js";
import { type CompiledPlan, PLAN_SELF_WAIT_BUDGET_MS, PLAN_SELF_WAIT_HOLD_MS } from "../tools/body-program-script.js";
import {
  compactPlanReadings,
  createGameCompanionLoop,
  formatPlanShapeDetails,
  gameTurnWorldStateText,
  MAX_PLAN_VERIFICATION_DIAGNOSTICS,
  MAX_PLAN_VERIFICATION_TEXT_CHARS,
  planReadingsNote,
  planRefusalAnswer,
  planSelfWaitDecision,
  toolResult,
} from "./continuity-semantic-game-runtime-materializer.js";
import { createTestGameRuntimeMaterializer } from "./continuity-semantic-game-runtime-materializer.test-support.js";

/**
 * The repository's `host/` root: four directories above this file, in the source tree and in the compiled artifact.
 *
 * EVERY source read in this file is built from this one root. A read that counted its own `..` segments resolved
 * against `dist-test` - which holds only compiled artifacts, never a `.ts` file - or against a directory this file left
 * behind when the Game tree moved under `extensions/stardew/`, and answered ENOENT instead of the file it meant.
 */
const hostRoot = join(ROOT, "host");
/** The source file at `path`, relative to the Host's `src/` tree: the emitted mirror never carries a `.ts` file. */
const sourcePath = (path: string): string => join(hostRoot, "src", path);

const principal = Object.freeze({ continuityId: "continuity_01", companionId: "companion_01", playerId: "player_01" });

/** The language-neutral wire contract: the authority for every snapshot family's row shape. */
const WIRE_SCHEMA: any = JSON.parse(readFileSync(join(hostRoot, "..", "protocol", "bridge-v1.schema.json"), "utf8"));

async function canonicalTemporaryRoot(prefix: string): Promise<string> {
  return canonicalTestRoot(prefix);
}

test.before(async () => {
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
});

test.after(() => {
  bindWindowsStaleLockReclaimer(undefined);
});

function fixture(
  onClose: () => void,
  onRevoke: () => void,
): { launcher: ConfigurableIntegrationLauncher; handle: IntegrationLaunchHandle } {
  const module: GameIntegrationAdapter = {
    descriptor: { integrationId: "test-arcade", version: "fixture-v1", toolNamePrefix: "arcade_" },
    actionCatalog: createIntegrationActionCatalog([
      {
        actionId: "activate",
        familyId: "interaction",
        actionClass: "primitive",
        lifecycle: "published",
        label: "Activate",
        description: "Activate",
        targetKinds: ["console"],
        requiredCapability: "activate",
      },
    ]),
    defaultPolicy: { policyVersion: 1, deniedActions: [], deniedFamilies: [] },
    parsePolicy: (value) => value as never,
    actorId: () => principal.playerId,
    assertIdentityBinding: (_connection, identity) => {
      if (
        identity.companionId !== principal.companionId ||
        identity.saveId !== "save_01" ||
        identity.worldId !== "world_01"
      )
        throw new Error("identity_drift");
    },
    worldScope: () => Object.freeze({ integrationId: "test-arcade", saveId: "save_01", worldId: "world_01" }),
    createToolSet: () => ({
      observation: [],
      actions: [
        defineTool({
          name: "arcade_activate",
          label: "Activate",
          description: "Activate",
          parameters: Type.Object({}),
          execute: async () => ({ content: [], details: {} }),
        }),
      ],
      knowledge: [],
    }),
    knowledgeMetadata: () => ({ mounted: false, gameVersion: null, bundleVersion: null }),
    readState: () => ({
      connected: true,
      sessionId: "session_01",
      capabilities: ["activate"],
      capabilityRevision: 1,
      registrations: [
        {
          actionId: "activate",
          familyId: "interaction",
          identityVersion: 1,
          lifecycle: "published",
          kind: "execution",
        },
      ],
      snapshotRevision: 1,
      activeExecution: null,
      latestReceipt: null,
      latestReasonCode: null,
    }),
    status: () => ({
      connected: true,
      capabilities: ["activate"],
      capabilityRevision: 1,
      snapshotRevision: 1,
      latestReceiptState: null,
      latestReasonCode: null,
    }),
    cancelExecution: () => undefined,
    parseReceipt: () => null,
    actionIdForToolName: (name) => (name === "arcade_activate" ? "activate" : null),
    isCancellationTool: () => false,
  };
  const connection: GameConnection = {
    scope: { integrationId: "test-arcade" },
    module,
    state: Object.freeze({ connected: true }),
    executionGate: { executable: true },
  };
  const handle: IntegrationLaunchHandle = {
    connection,
    events: { onFact: () => () => undefined, onLifecycle: () => () => undefined },
    authority: RECEIPT_BACKED_INTEGRATION_AUTHORITY,
    lifecycle: "ready",
    initialFacts: [{ source: "fixture", kind: "snapshot", correlationId: "snapshot_01", revision: 1, payload: {} }],
    revoke: onRevoke,
    close: onClose,
  };
  const launcher: ConfigurableIntegrationLauncher = {
    integrationId: "test-arcade",
    module,
    prepare: async () =>
      Object.freeze({
        launchConfig: Object.freeze({ prepared: true }),
        identityScope: Object.freeze({ saveId: "save_01", worldId: "world_01" }),
      }),
    launch: async () => handle,
  };
  return Object.freeze({ launcher, handle });
}

async function binding(): Promise<GameRuntimeBinding> {
  const root = await canonicalTemporaryRoot("game-runtime-materializer-");
  const runtimeRoot = join(root, "runtime");
  await mkdir(runtimeRoot);
  const current = fixture(
    () => undefined,
    () => undefined,
  );
  const world = Object.freeze({ integrationId: "test-arcade", saveId: "save_01", worldId: "world_01" });
  const ownerIdentity = brandRuntimeOwnerIdentity({ processId: process.pid, creationTime100ns: "1" });
  const execution = Object.freeze({
    principal,
    runtimeRoot,
    connection: current.handle.connection,
    world,
    launch: current.handle,
    ownerIdentity,
    bindingFacts: mintGameRuntimeBindingFacts({ principal, world, ownerIdentity }),
  });
  const token = mintBindingToken(execution);
  let closed = false;
  return Object.freeze({
    async executeWithBinding<T>(callback: (token: OpaqueGameRuntimeBindingToken) => Promise<T> | T): Promise<T> {
      if (closed) throw new Error("game_runtime_binding_unavailable");
      try {
        return await callback(token);
      } finally {
        stopAcceptingBindingMaterialization(token);
      }
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      stopAcceptingBindingMaterialization(token);
      await drainBindingMaterializations(token);
      revokeBindingToken(token);
      current.handle.revoke("game_runtime_binding_closed");
      current.handle.close();
    },
  });
}

function permit(
  execution: GameRuntimeBindingExecution,
  overrides: Partial<ProductionGamePermit> = {},
): ProductionGamePermit {
  return Object.freeze({
    principal: execution.principal,
    operationId: "operation_01",
    requestId: "request_01",
    kind: "enter",
    gameSessionId: "game_session_01",
    world: execution.world,
    bindingDigest: execution.bindingFacts.bindingDigest,
    owner: execution.bindingFacts.owner,
    deadlineAtMs: Date.now() + 5_000,
    expected: Object.freeze({
      partitionRevision: 1,
      gameRevision: 0,
      leaseRevision: 0,
      fenceEpoch: 1,
    }),
    payloadDigest: "b".repeat(64),
    fenceToken: "fence_01",
    prepared: Object.freeze({
      partitionRevision: 2,
      gameRevision: 0,
      leaseRevision: 1,
      fenceEpoch: 2,
    }),
    ...overrides,
  });
}

async function inActiveBinding<T>(
  binding: GameRuntimeBinding,
  callback: (execution: GameRuntimeBindingExecution, reservation: ReservedGameRuntimeMaterialization) => Promise<T> | T,
): Promise<T> {
  return binding.executeWithBinding((token) =>
    withConsumedBindingExecution(token, (execution) =>
      callback(execution, reserveGameRuntimeMaterialization(execution)),
    ),
  );
}

test("materializes only an exact enter permit and mints a permit-exact Host receipt", async () => {
  let factoryCalls = 0;
  let sessionDisposed = 0;
  let workerDisposed = 0;
  const materializer = createTestGameRuntimeMaterializer(async () => {
    factoryCalls += 1;
    return Object.freeze({
      session: Object.freeze({
        dispose: () => {
          sessionDisposed += 1;
        },
      }),
      gameplaySubagent: Object.freeze({
        dispose: () => {
          workerDisposed += 1;
        },
      }),
    });
  });
  const runtimeBinding = await binding();
  let entered!: ProductionGamePermit;
  try {
    const result = await inActiveBinding(runtimeBinding, (execution, reservation) => {
      entered = permit(execution);
      return materializer.materializeEnter(reservation, entered);
    });
    assert.equal(factoryCalls, 1);
    assert.equal(result.receipt.kind, "runtime_bootstrapped");
    assert.equal(result.receipt.operationId, entered.operationId);
    assert.equal(result.receipt.requestId, entered.requestId);
    assert.equal(result.receipt.gameSessionId, entered.gameSessionId);
    assert.equal(result.receipt.bindingDigest, entered.bindingDigest);
    assert.deepEqual(result.receipt.world, entered.world);
    assert.deepEqual(result.receipt.owner, entered.owner);
    assert.equal(result.receipt.fenceToken, entered.fenceToken);
    assert.ok(result.receipt.occurredAtMs <= entered.deadlineAtMs);
    await result.close();
    await result.close();
    assert.equal(workerDisposed, 1);
    assert.equal(sessionDisposed, 1);
  } finally {
    await runtimeBinding.close();
  }
});

test("tears down only for the exact same-session close permit, marks the neutral connection state, and mints runtime_torn_down afterwards", async () => {
  let disposed = 0;
  let closingMarks = 0;
  let exactClose!: ProductionGamePermit;
  const materializer = createTestGameRuntimeMaterializer(async () =>
    Object.freeze({
      session: Object.freeze({
        dispose: () => {
          disposed += 1;
        },
      }),
      connected: Object.freeze({
        host: Object.freeze({ close: () => undefined }) as never,
        lifecycleSnapshot: () =>
          Object.freeze({
            availability: "available" as const,
            surface: "active" as const,
            freshness: "current" as const,
            availableCapabilities: Object.freeze({ category: "none" as const, count: 0 }),
            activeExecution: "none" as const,
            latestAuthoritativeReceipt: "none" as const,
          }),
        markClosing: () => {
          closingMarks += 1;
        },
        activateIngress: () => undefined,
      }),
    }),
  );
  const runtimeBinding = await binding();
  try {
    const result = await inActiveBinding(runtimeBinding, (execution, reservation) => {
      exactClose = permit(execution, {
        kind: "close",
        operationId: "close_01",
        requestId: "close_request_01",
        fenceToken: "close_fence_01",
      });
      return materializer.materializeEnter(reservation, permit(execution));
    });
    await assert.rejects(
      result.teardownClose(Object.freeze({ ...exactClose, gameSessionId: "foreign_session" })),
      /game_runtime_materialization_close_permit_rejected/,
    );
    assert.equal(disposed, 0);
    assert.equal(closingMarks, 0);
    const receipt = await result.teardownClose(exactClose);
    assert.equal(receipt.kind, "runtime_torn_down");
    assert.equal(closingMarks, 1);
    assert.equal(receipt.operationId, exactClose.operationId);
    assert.equal(disposed, 1);
    await assert.rejects(result.teardownClose(exactClose), /game_runtime_materialization_unavailable/);
  } finally {
    await runtimeBinding.close();
  }
});

test("a teardown rejection retains the exact runtime for a same-permit retry", async () => {
  let attempts = 0;
  let exactClose!: ProductionGamePermit;
  const materializer = createTestGameRuntimeMaterializer(async () =>
    Object.freeze({
      session: Object.freeze({
        dispose: () => {
          attempts += 1;
          if (attempts === 1) throw new Error("first_teardown_failed");
        },
      }),
    }),
  );
  const runtimeBinding = await binding();
  try {
    const result = await inActiveBinding(runtimeBinding, (execution, reservation) => {
      exactClose = permit(execution, {
        kind: "close",
        operationId: "close_retry_01",
        requestId: "close_retry_request_01",
        fenceToken: "close_retry_fence_01",
      });
      return materializer.materializeEnter(reservation, permit(execution));
    });
    await assert.rejects(result.teardownClose(exactClose), /game_runtime_materialization_close_failed/);
    const terminal = await result.teardownClose(exactClose);
    assert.equal(terminal.kind, "runtime_torn_down");
    assert.equal(terminal.operationId, exactClose.operationId);
    assert.equal(attempts, 2);
  } finally {
    await runtimeBinding.close();
  }
});

test("rejects a drifted permit before factory invocation and never mints a receipt", async () => {
  let factoryCalls = 0;
  const materializer = createTestGameRuntimeMaterializer(async () => {
    factoryCalls += 1;
    return Object.freeze({ session: Object.freeze({ dispose: () => undefined }) });
  });
  const runtimeBinding = await binding();
  try {
    await assert.rejects(
      inActiveBinding(runtimeBinding, (execution, reservation) =>
        materializer.materializeEnter(reservation, permit(execution, { bindingDigest: "c".repeat(64) })),
      ),
      /game_runtime_materialization_permit_rejected/,
    );
    assert.equal(factoryCalls, 0);
  } finally {
    await runtimeBinding.close();
  }
});

test("rejects forged reservations and permits exactly one deferred use of a callback-admitted reservation", async () => {
  let factoryCalls = 0;
  const materializer = createTestGameRuntimeMaterializer(async () => {
    factoryCalls += 1;
    return Object.freeze({ session: Object.freeze({ dispose: () => undefined }) });
  });
  const runtimeBinding = await binding();
  let retainedExecution!: GameRuntimeBindingExecution;
  let retainedReservation!: ReservedGameRuntimeMaterialization;
  try {
    await inActiveBinding(runtimeBinding, (execution, reservation) => {
      retainedExecution = execution;
      retainedReservation = reservation;
      assert.throws(() => reserveGameRuntimeMaterialization(execution), /game_runtime_binding_execution_rejected/);
    });
    await assert.rejects(
      materializer.materializeEnter({} as ReservedGameRuntimeMaterialization, permit(retainedExecution)),
      /game_runtime_binding_execution_rejected/,
    );
    const result = await materializer.materializeEnter(retainedReservation, permit(retainedExecution));
    assert.equal(factoryCalls, 1);
    await result.close();
    await assert.rejects(
      materializer.materializeEnter(retainedReservation, permit(retainedExecution)),
      /game_runtime_binding_execution_rejected/,
    );
  } finally {
    await runtimeBinding.close();
  }
});

test("propagates materialization failure and does not synthesize a lifecycle receipt", async () => {
  const materializer = createTestGameRuntimeMaterializer(async () => {
    throw new Error("runtime_creation_failed");
  });
  const runtimeBinding = await binding();
  try {
    await assert.rejects(
      inActiveBinding(runtimeBinding, (execution, reservation) =>
        materializer.materializeEnter(reservation, permit(execution)),
      ),
      /runtime_creation_failed/,
    );
  } finally {
    await runtimeBinding.close();
  }
});

test("does not let a detached continuation create a reservation after callback completion", async () => {
  const runtimeBinding = await binding();
  let execution!: GameRuntimeBindingExecution;
  let detached!: Promise<void>;
  try {
    await runtimeBinding.executeWithBinding((token) =>
      withConsumedBindingExecution(token, (current) => {
        execution = current;
        detached = Promise.resolve().then(() => {
          assert.throws(() => reserveGameRuntimeMaterialization(execution), /game_runtime_binding_execution_rejected/);
        });
      }),
    );
    await detached;
  } finally {
    await runtimeBinding.close();
  }
});

test("close drains materialization admitted before callback completion", async () => {
  let disposed = 0;
  let release!: () => void;
  const factoryStarted = new Promise<void>((resolve) => {
    release = resolve;
  });
  const materializer = createTestGameRuntimeMaterializer(async () => {
    await factoryStarted;
    return Object.freeze({
      session: Object.freeze({
        dispose: () => {
          disposed += 1;
        },
      }),
    });
  });
  const runtimeBinding = await binding();
  let admitted!: Promise<unknown>;
  try {
    await inActiveBinding(runtimeBinding, async (execution, reservation) => {
      admitted = materializer.materializeEnter(reservation, permit(execution, { deadlineAtMs: Date.now() + 5_000 }));
      await delay(0);
    });
    const closing = runtimeBinding.close();
    release();
    const result = await admitted;
    assert.equal(typeof (result as { close(): Promise<void> }).close, "function");
    await closing;
    assert.equal(disposed, 0);
  } finally {
    await runtimeBinding.close();
  }
});

test("retains a durable uncertain action journal across materializer close without resending a missing execute response", async () => {
  const journalRoot = await canonicalTemporaryRoot("game-runtime-materializer-recovery-");
  const journalDirectory = join(journalRoot, "journal");
  await mkdir(journalDirectory);
  const recoveryIdentity = Object.freeze({
    product: "stardew" as const,
    continuityId: principal.continuityId,
    integrationId: "stardew",
    saveId: "save_01",
    worldId: "world_01",
  });
  let journal!: StardewLogicalActionRecoveryJournal;
  let coordinator!: ActionExecutionCoordinator;
  let executeCalls = 0;
  const materializer = createTestGameRuntimeMaterializer(async () => {
    journal = await StardewLogicalActionRecoveryJournal.open(
      Object.freeze({ directory: journalDirectory, scope: recoveryIdentity }),
    );
    const connection = Object.freeze({
      scope: Object.freeze({ integrationId: "stardew" }),
      module: Object.freeze({
        cancelExecution: async () => {
          throw new Error("unexpected_cancel");
        },
      }),
      state: Object.freeze({}),
    }) as unknown as GameConnection;
    coordinator = createActionExecutionCoordinator(connection, {
      recoveryJournal: journal,
      recoveryBinding: Object.freeze({
        scope: recoveryIdentity,
        bindingIdentity: recoveryIdentity,
      }),
    });
    return Object.freeze({
      session: Object.freeze({ dispose: () => undefined }),
      closeRecoveryJournal: () => journal.close(),
    });
  });
  const runtimeBinding = await binding();
  try {
    const materialized = await inActiveBinding(runtimeBinding, (execution, reservation) =>
      materializer.materializeEnter(reservation, permit(execution)),
    );
    const admission = coordinator.createAdmission();
    const request = Object.freeze({
      requestId: "request_missing_response_01",
      idempotencyKey: "idempotency_missing_response_01",
      action: "till_soil" as const,
      args: Object.freeze({ x: 1, y: 2 }),
      expectedRevision: 1,
      deadlineMs: Date.now() + 5_000,
    });
    const dispatch = Object.freeze({
      ...admission.owner,
      requestId: request.requestId,
      idempotencyKey: request.idempotencyKey,
      recoveryMaterial: Object.freeze({
        logicalActionId: "logical_missing_response_01",
        request,
      }),
    });

    await admission.observer.beforeWrite(dispatch);
    executeCalls += 1;
    await admission.observer.markUncertain(dispatch);
    assert.equal(journal.record("logical_missing_response_01")?.state, "recovery_pending");
    await materialized.close();

    const reopened = await StardewLogicalActionRecoveryJournal.open(
      Object.freeze({ directory: journalDirectory, scope: recoveryIdentity }),
    );
    try {
      const recoveredCoordinator = createActionExecutionCoordinator(
        Object.freeze({
          scope: Object.freeze({ integrationId: "stardew" }),
          module: Object.freeze({
            cancelExecution: async () => {
              throw new Error("unexpected_cancel");
            },
          }),
          state: Object.freeze({}),
        }) as unknown as GameConnection,
        { recoveryJournal: reopened },
      );
      const receiptQueries: unknown[] = [];
      const outcome = await new StardewExecutionRecoverySupervisor(recoveredCoordinator).recoverFromFreshBinding({
        scope: recoveryIdentity,
        bindingIdentity: recoveryIdentity,
        queryExecutionReceipt: async (query) => {
          receiptQueries.push(query);
          return Object.freeze({
            requestId: request.requestId,
            executionId: "execution_missing_response_01",
            actionId: request.action,
            state: "accepted" as const,
            reasonCode: "accepted",
            revision: 1,
            evidence: null,
          });
        },
      });
      assert.equal(executeCalls, 1, "receipt recovery must not resend the action");
      assert.deepEqual(receiptQueries, [{ requestId: request.requestId, idempotencyKey: request.idempotencyKey }]);
      assert.deepEqual(outcome, [{ requestId: request.requestId, result: "admitted", state: "accepted" }]);
      assert.equal(reopened.record("logical_missing_response_01")?.state, "recovery_pending");
    } finally {
      await reopened.close();
    }
  } finally {
    await runtimeBinding.close();
  }
});

test("rejects expired and deadline-overrun materialization without retaining a runtime", async () => {
  let disposed = 0;
  let overrunDeadlineAtMs = 0;
  const materializer = createTestGameRuntimeMaterializer(async () => {
    await delay(Math.max(0, overrunDeadlineAtMs - Date.now() + 10));
    return Object.freeze({
      session: Object.freeze({
        dispose: () => {
          disposed += 1;
        },
      }),
    });
  });
  const expiredBinding = await binding();
  try {
    await assert.rejects(
      inActiveBinding(expiredBinding, (execution, reservation) =>
        materializer.materializeEnter(reservation, permit(execution, { deadlineAtMs: 0 })),
      ),
      /game_runtime_materialization_permit_rejected/,
    );
  } finally {
    await expiredBinding.close();
  }
  const overrunBinding = await binding();
  try {
    overrunDeadlineAtMs = Date.now() + 25;
    await assert.rejects(
      inActiveBinding(overrunBinding, (execution, reservation) =>
        materializer.materializeEnter(reservation, permit(execution, { deadlineAtMs: overrunDeadlineAtMs })),
      ),
      /game_runtime_materialization_permit_rejected/,
    );
    assert.equal(disposed, 1);
  } finally {
    await overrunBinding.close();
  }
});

test("rejects nested permit extension fields and reconstructs closed receipt records", async () => {
  const materializer = createTestGameRuntimeMaterializer(async () =>
    Object.freeze({ session: Object.freeze({ dispose: () => undefined }) }),
  );
  const invalidBinding = await binding();
  try {
    await assert.rejects(
      inActiveBinding(invalidBinding, (execution, reservation) =>
        materializer.materializeEnter(
          reservation,
          permit(execution, {
            deadlineAtMs: Date.now() + 5_000,
            world: Object.freeze({ ...execution.world, injected: "x" }) as never,
          }),
        ),
      ),
      /game_runtime_materialization_permit_rejected/,
    );
  } finally {
    await invalidBinding.close();
  }
  const validBinding = await binding();
  try {
    const result = await inActiveBinding(validBinding, (execution, reservation) =>
      materializer.materializeEnter(reservation, permit(execution, { deadlineAtMs: Date.now() + 5_000 })),
    );
    assert.deepEqual(Object.keys(result.receipt.world).sort(), ["integrationId", "saveId", "worldId"]);
    assert.deepEqual(Object.keys(result.receipt.owner).sort(), [
      "ownerPid",
      "ownerProcessStartIdentity",
      "ownerToken",
      "runtimeInstanceId",
    ]);
    await result.close();
  } finally {
    await validBinding.close();
  }
});

test("production materializer source rejects legacy lifecycle, facade, store command, and entrypoint ingress", async () => {
  const sources = await Promise.all([
    readFile(
      sourcePath(
        "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
      ),
      "utf8",
    ),
    readFile(
      sourcePath(
        "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.internal.ts",
      ),
      "utf8",
    ),
  ]);
  const forbidden = [
    "integration-bootstrap",
    "game-surface-lifecycle",
    "GameSurfaceLifecycle",
    "markReturning",
    "continuity.js",
    "deployment-composition",
    "-facade",
    "main.js",
    "dialogue-web-main",
    "prepareGame(",
    "commitGameTerminal(",
    "failGame(",
  ];
  for (const source of sources)
    for (const segment of forbidden) assert.equal(source.includes(segment), false, `forbidden S4c ingress: ${segment}`);
  assert.equal(
    sources.some((source) => /export\s+(?:async\s+)?function\s+create(?:Host|Materialized)GameRuntime\b/.test(source)),
    false,
    "S4c must not export a Game-specific runtime constructor",
  );
  assert.equal(
    sources.some((source) => /async\s+function\s+createMaterializedGameRuntime\b/.test(source)),
    true,
    "S4c must keep its named Game construction helper private to the materializer",
  );
  assert.equal(
    sources.some((source) => /import\s*\{[^}]*createMaterializedGameCompanionRuntime/.test(source)),
    true,
    "S4c uses the explicit fixed-tool Game runtime constructor",
  );
  assert.equal(
    sources.some((source) => source.includes("GameRuntimeBindingExecution")),
    true,
    "S4c materialization remains bound to S4b execution facts",
  );
  assert.equal(
    sources.some((source) => source.includes("gameOperationalGateNonceSha256")),
    true,
    "S4c accepts the construction-owned operational marker option",
  );
  assert.match(
    sources[0],
    /const gameplayWorkerEnabled = gameOperationalGateNonceSha256 !== undefined;/,
    "the construction-owned operational marker decides only whether the gameplay worker is armed",
  );
  assert.match(
    sources[0],
    /const runtimeAttachment = await createGameRuntimeAttachment\(\{\s*\n\s*runtimeRoot,\s*\n\s*agentDir: resolveRuntimePaths\(identity, runtimeRoot\)\.agentDir,\s*\n\s*gameplayWorkerEnabled,\s*\n\s*hostBindingFactory,\s*\n\s*\.\.\.\(recoveryAttachment === undefined \? \{\} : \{ recoveryAttachment \}\),\s*\n\s*\}\);/,
    "every Game materialization builds its attachment unconditionally, with the player's model configuration and the connection directory both surfaces share inside it",
  );
  assert.equal(
    sources[0].includes("workerAttachment"),
    false,
    "the gate nonce may no longer choose between an attachment with and without a model configuration",
  );
  assert.match(
    sources[0],
    /gameOperationalGateNonceSha256 === undefined\s*\n\s*\? undefined\s*\n\s*: Object\.freeze\(\{ nonceSha256: gameOperationalGateNonceSha256 \}\),\s*\n\s*undefined,\s*\n\s*runtimeAttachment,/,
    "the armed gate marker stays construction-owned while the binding travels in the attachment",
  );
  assert.match(
    sources.join("\n"),
    /createGameOperationalGateEvidenceProjection\(\s*execution\.connection\.module,\s*execution\.connection,\s*execution\.launch\.events,\s*host,\s*\)/,
    "S4c supplies the existing Host's read-only exact STOP settlement observer to the gate projection",
  );
});

test("public runtime facade, attachment, GameConnection, and adapter surfaces do not name a program port or tool API", async () => {
  const publicSources = await Promise.all(
    [
      sourcePath("game-connection.ts"),
      sourcePath("runtime.ts"),
      sourcePath("runtime-core.internal.ts"),
      sourcePath("game-integration-adapter.ts"),
      sourcePath(
        "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.internal.ts",
      ),
    ].map((path) => readFile(path, "utf8")),
  );
  for (const source of publicSources) {
    assert.equal(source.includes("bodyProgramTransport"), false);
    assert.equal(source.includes("BodyProgramPort"), false);
    assert.equal(source.includes("programVerify"), false);
    assert.equal(source.includes("programSubmit"), false);
  }
  const materializer = await readFile(
    sourcePath(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
    ),
    "utf8",
  );
  assert.equal(materializer.includes("bodyProgramTransport"), false);
  assert.equal(
    materializer.includes(".test-support"),
    false,
    "production materializer must not enter the test-support graph",
  );
});

test("production Game presentation composition supplies session and opaque admission only inside materialization", async () => {
  const { raw: rawSource, shape: source } = readSourceShape(
    sourcePath(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
    ),
  );
  assert.match(source, /gameVoicePresentation\?: GameVoicePresentationAttachment/);
  assert.doesNotMatch(source, /gamePresentation\?:/);
  assert.match(source, /sessionId: gameSessionId/);
  // The two ARGUMENTS are what must hold - the turn tracker and the interruption handle the
  // admission is fenced by - so the trailing comma is optional here: the formatter breaks this
  // call across lines only while it does not fit on one, and this pin broke the first time the
  // call was short enough to collapse (`handle.interruption,` + newline became `handle.interruption)`),
  // which says nothing about the behaviour the assertion protects.
  assert.match(source, /createGamePresentationAdmissionProvider\(\s*turnTracker,\s*handle\.interruption,?\s*\)/);
  assert.match(source, /createFarmhandCompanionPresentationPort/);
  // The voice path is asserted as BEHAVIOUR, not as a spelling. Commit 75eb1dae
  // deliberately hoisted the attachment consumption into `gameVoicePayload` (so the
  // streaming sink and the stop function come from one consumption) and rewired this
  // line; the earlier assertion pinned the pre-hoist nesting instead. What must stay
  // true is that exactly one attachment is consumed and the stopper is handed that
  // consumption's stop function - a second consumption is the defect class this pins.
  assert.equal(
    source.match(/consumeGameVoicePresentationAttachment\(/gu)?.length,
    1,
    "the presentation attachment must be consumed exactly once",
  );
  assert.match(source, /host\.attachVoiceStopper\(\s*gameVoicePayload\.stopVoice\s*\)/);
  assert.match(source, /const gameVoicePayload =\s*\n?\s*options\.gameVoicePresentation === undefined/);
  assert.match(source, /const activateIngress/);
  // These two read the COMMITTED BYTES, and the `.*` is why: neither may cross a line break, so each says "no LINE of
  // the composition carries both of these". Against the shape, which is one line, the same patterns would match across
  // the whole module - a different statement, and one the product would fail for reasons the assertion never meant.
  assert.doesNotMatch(rawSource, /trace.*sink/i);
  assert.doesNotMatch(rawSource, /inputId.*admission/i);
});

test("Game materializer assembles canonical Game context through the tested assembly seam", async () => {
  const { shape: materializerShape } = readSourceShape(
    sourcePath(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
    ),
  );
  const { shape: assemblySource } = readSourceShape(
    sourcePath("extensions/stardew/continuity-semantic-game-runtime-materializer/game-runtime-context-assembly.ts"),
  );
  // System assembly, not caller/script injection: the materializer delegates to
  // the shared seam inside the runtime constructor and forwards both resolved
  // values to the runtime core.
  assert.match(
    materializerShape,
    /const context = await [\s\S]{0,160}?assembleGameRuntimeContext\(\{/u,
    "the materializer must still assemble the Game context through the shared seam, whatever step wraps the call",
  );
  assert.match(materializerShape, /const assembledProfile = context\.profile/);
  assert.match(materializerShape, /const assembledWorldBook = context\.worldBook/);
  assert.match(materializerShape, /const assembledScenario = context\.scenario/);
  assert.match(materializerShape, /initialProfile: assembledProfile/);
  assert.match(materializerShape, /worldBook: assembledWorldBook/);
  // The scenario reaches the Game catalog alongside the book: a companion whose
  // card carries only a scenario (no character book) still publishes it. Read as the normalised shape: the condition
  // spans two tokens, and the committed text puts `&&` at the end of the first line, which is where this assertion went
  // red on 2026-11-12 with the product unchanged.
  assert.match(materializerShape, /assembledWorldBook === undefined && assembledScenario === undefined/);
  assert.match(materializerShape, /buildGameSurfaceAuthoredCatalog\(/);
  // Both resolved layers reach the catalog call. The pin names the call and the arguments it carries,
  // not the call's tail formatting: the previous form pinned `assembledScenario,` immediately before the
  // closing parenthesis, so adding a layer to the call broke the assertion while the seam was correct.
  assert.match(
    materializerShape,
    /buildGameSurfaceAuthoredCatalog\([\s\S]*?assembledScenario,[\s\S]*?assembledWorldInfo,/,
  );
  // The seam reads the same identity-profile/world-book files the Chat surface
  // consumes, and never writes (the runtime core owns default creation).
  assert.match(assemblySource, /resolveRuntimePaths\(input\.identity, input\.runtimeRoot\)/);
  assert.match(assemblySource, /readIdentityProfile\(path\)/);
  assert.match(assemblySource, /readWorldBook\(join\(runtimeCwd, "worldbook\.json"\)\)/);
  assert.match(assemblySource, /input\.identityProfile \?\?/);
  assert.match(assemblySource, /input\.worldBook \?\?/);
  assert.doesNotMatch(assemblySource, /writeIdentityProfile\(/);
  assert.doesNotMatch(assemblySource, /readOrCreateIdentityProfile\(/);
  // The scenario IS read, but only as the companion's own durable record through
  // the same resolver a new Chat binds - never a stray file beside the profile,
  // never a Chat thread-scoped catalog.
  assert.match(assemblySource, /resolveCompanionOwnScenario\(/);
  assert.match(assemblySource, /new TavernArtifactStore\(runtimeRoot\)/);
  assert.match(assemblySource, /resolveTavernPaths\(runtimePaths, identity\)/);
  assert.doesNotMatch(assemblySource, /scenario\.json|materializeTavernAuthoredContextCatalog/);
});

test("Game materializer source mints origin-free receipts and exposes only close teardown", async () => {
  const { shape: source } = readSourceShape(
    sourcePath(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.internal.ts",
    ),
  );
  for (const forbidden of [
    "teardownReturn",
    "returnPermit",
    "GameOrigin",
    "permit.origin",
    "origin:",
    "GameSurfaceLifecycle",
    "markReturning",
    "game-surface-lifecycle",
  ])
    assert.equal(source.includes(forbidden), false, `forbidden Game materializer semantic: ${forbidden}`);
  assert.match(source, /teardownClose\(permit: ProductionGamePermit\)/);
});

test("connected runtime privately dispatches one exact prompt-defined task and discards the worker result", async () => {
  const calls: string[] = [];
  const workerResult = Object.freeze({ taskId: "task_01", report: "not exposed" });
  const materializer = createTestGameRuntimeMaterializer(async () =>
    Object.freeze({
      session: Object.freeze({ dispose: () => undefined }),
      gameplaySubagent: Object.freeze({
        dispose: () => undefined,
        run: async (task: string) => {
          calls.push(task);
          return workerResult;
        },
      }),
    }),
  );
  const runtimeBinding = await binding();
  try {
    const result = await inActiveBinding(runtimeBinding, (execution, reservation) =>
      materializer.materializeEnter(reservation, permit(execution)),
    );
    assert.ok(result.connected);
    const task = "Walk to the 🌾 chest, then wait — untouched text.";
    const dispatched = await result.connected.dispatchPromptDefinedTask(task);
    assert.equal(dispatched, undefined);
    assert.deepEqual(calls, [task]);
    assert.equal(Object.hasOwn(result.connected, "gameplaySubagent"), false);
    assert.equal(Object.hasOwn(result.connected, "runtime"), false);
    assert.equal(Object.hasOwn(result.connected, "result"), false);
    assert.equal(Object.hasOwn(result.connected, "taskId"), false);
  } finally {
    await runtimeBinding.close();
  }
});

test("connected dispatch validates Unicode scalar text and fails closed when no worker exists", async () => {
  let calls = 0;
  const materializer = createTestGameRuntimeMaterializer(async () =>
    Object.freeze({
      session: Object.freeze({ dispose: () => undefined }),
      gameplaySubagent: Object.freeze({
        dispose: () => undefined,
        run: async (_task: string) => {
          calls += 1;
          return Object.freeze({ state: "completed" });
        },
      }),
    }),
  );
  const runtimeBinding = await binding();
  try {
    const result = await inActiveBinding(runtimeBinding, (execution, reservation) =>
      materializer.materializeEnter(reservation, permit(execution)),
    );
    assert.ok(result.connected);
    const connected = result.connected;
    const maximumTask = "🙂".repeat(2_000);
    await connected.dispatchPromptDefinedTask(maximumTask);
    assert.equal(calls, 1);
    await assert.rejects(connected.dispatchPromptDefinedTask(""), /invalid_gameplay_task/);
    await assert.rejects(connected.dispatchPromptDefinedTask("a".repeat(2_001)), /invalid_gameplay_task/);
    await assert.rejects(connected.dispatchPromptDefinedTask("contains\u0000nul"), /invalid_gameplay_task/);
    await assert.rejects(connected.dispatchPromptDefinedTask("\ud800"), /invalid_gameplay_task/);
    await assert.rejects(connected.dispatchPromptDefinedTask("\udfff"), /invalid_gameplay_task/);
    await assert.rejects(connected.dispatchPromptDefinedTask(undefined as unknown as string), /invalid_gameplay_task/);
    assert.equal(calls, 1);
  } finally {
    await runtimeBinding.close();
  }

  const missingWorkerMaterializer = createTestGameRuntimeMaterializer(async () =>
    Object.freeze({ session: Object.freeze({ dispose: () => undefined }) }),
  );
  const missingWorkerBinding = await binding();
  try {
    const result = await inActiveBinding(missingWorkerBinding, (execution, reservation) =>
      missingWorkerMaterializer.materializeEnter(reservation, permit(execution)),
    );
    assert.ok(result.connected);
    await assert.rejects(
      result.connected.dispatchPromptDefinedTask("valid task"),
      /gameplay_task_dispatch_unavailable/,
    );
  } finally {
    await missingWorkerBinding.close();
  }
});

test("the Game channel's per-turn world-state corpus is the line Magic Context injects, and an absent or non-Stardew snapshot invents nothing", () => {
  // The Game surface selects her keyword-gated world-book entries against the SAME world-state
  // line Magic Context injects for that turn (`<runtime-environment>`), which is what makes
  // entries keyed on the weather, the clock, the season or her actor's stamina reachable at all.
  const text = gameTurnWorldStateText({
    state: {
      snapshot: {
        revision: 3,
        location: "Farm",
        discoveryRadius: 6,
        tile: { x: 1, y: 2 },
        stamina: 20,
        exhausted: true,
        health: 100,
        actionable: true,
        capabilities: [],
        timeOfDay: 1500,
        dayOfMonth: 3,
        seasonIndex: 0,
        year: 1,
        weather: "rain",
        presentationLocale: "zh-CN",
      },
    },
  } as never);
  assert.match(text, /天气：雨天/);
  assert.match(text, /体力: 20（已疲惫）/);
  // The Chinese locale names the map in words: a fact line that said `位置: Farm` would be handing the model a
  // technical id to read aloud, which the conduct explicitly forbids. `LOCATION_NAMES_ZH` is what makes the two agree.
  assert.match(text, /位置: 农场/);
  assert.match(text, /春季/);
  // An absent snapshot and a non-Stardew connection state render nothing rather than inventing it.
  assert.equal(gameTurnWorldStateText({ state: { snapshot: null } } as never), "");
  assert.equal(gameTurnWorldStateText({ state: undefined } as never), "");
  assert.equal(gameTurnWorldStateText({ state: {} } as never), "");
});

/**
 * The row properties the WIRE publishes for one snapshot family, from `protocol/bridge-v1.schema.json`.
 *
 * The schema is the row-shape authority on both sides: `schema-contract.test.ts` proves `protocol.ts` against it, and
 * the plan parameters are prose about the same rows. Reading it here rather than restating the shapes is what makes the
 * assertion below fail when a family gains or loses a field instead of when someone edits this file.
 */
function rowProperties(family: string): readonly string[] | null {
  const spec = (WIRE_SCHEMA["$defs"]?.snapshot?.properties ?? {})[family];
  const reference = spec?.items?.["$ref"];
  if (typeof reference !== "string") return null;
  const definition = WIRE_SCHEMA["$defs"]?.[reference.slice(reference.lastIndexOf("/") + 1)];
  const properties = definition?.properties;
  return properties === undefined || typeof properties !== "object" ? null : Object.keys(properties);
}

/**
 * Every array family the Host validates, read from `SNAPSHOT_FAMILY_RULES` itself.
 *
 * The table, not a name suffix. The version of this helper that filtered `Snapshot` fields ending in `Targets` was
 * blind to `chests` - a family whose entries each carry their own `items` array, so it cannot be named `*Targets` - and
 * the plan tool could have named a retired family while omitting the live one with this gate staying green. A family
 * added to the Host's validation is now a family the parameter must name.
 */
async function snapshotFamilies(protocolSource: string): Promise<readonly string[]> {
  const protocol = await readFile(protocolSource, "utf8");
  const start = protocol.indexOf("export const SNAPSHOT_FAMILY_RULES");
  assert.notEqual(start, -1, "the family table is declared in protocol.ts");
  const table = protocol.slice(start, protocol.indexOf("]);", start));
  const fields = [...table.matchAll(/\{\s*field:\s*"([A-Za-z0-9_]+)"/gu)].map((match) => match[1] as string);
  assert.ok(fields.length > 0, "the family table declares at least one family");
  return fields;
}

/**
 * The validated families the plan tool's parameters deliberately do not list, each with the reason.
 *
 * A named exclusion, not a name pattern: the pattern version silently exempted every family that was not spelled
 * `*Targets`, which is how a family could be retired from the snapshot and left in the parameter text - or added to the
 * snapshot and never reach a script - without a single assertion moving. Each entry here is a decision someone made.
 */
const FAMILIES_NOT_IN_PLAN_PARAMETERS: Readonly<Record<string, string>> = Object.freeze({
  pendingLevelUps: "`skill@level` strings, not targets: no action takes one as an argument",
  pendingLevelUpChoices: "answered through respond_level_up's own two branch arguments",
  pendingLevelUpRecipes:
    "newly learned recipe names and descriptions for the LevelUpMenu modal, not targets a script addresses",
  professions: "profession ids, not targets",
  activeSpecialOrderKeys: "quest keys, not targets",
  warps: "traversal facts a script reads but no action addresses by index",
  soilTiles:
    "the soil roster - every hoed or tillable tile within reach, each stating its `hoeDirt` state; till_soil names a tile, not a row",
  toolSlots: "named separately in the parameters beside `currentTool`, because a slot argument reads it",
  wateringCanFacts: "named beside `toolSlots` as the held can's own water facts",
  lanternSlots: "the pack's lantern slots; light_lantern names a tile",
  villagerWhereabouts: "a roster of where villagers are, addressed through npcRelationshipTargets",
  wateringWhereabouts:
    "a per-location summary of how thirsty each map is, read by the fact line and addressed through cropTargets",
  harvestWhereabouts: "a per-location summary, addressed through cropTargets",
  inventoryItemFacts: "reread evidence for one action, not a family a script loops",
  panSites: "pan_for_ore's sites; published per-family and addressed through the action's own target",
  waterTargets:
    "the tiles a rod may cast at, each with its id; fish_here names one tile and its expectedTargetId, and no action loops over water - a loop over it would be a second cast per tile the engine never asked for",
  seedSupplyTargets:
    "what the seeds she needs sell for and how many she holds - the shortage fact reads it, and no action takes a supply row as an argument (plant_seed names a tile and a slot)",
  discoveryExclusions:
    "why a family came back empty this turn - a diagnostic roster the fact line reads, never a target any action addresses",
});

test("every plan is held, on the plan's own silence - there is no node count it can outgrow", async () => {
  // THE CORRECTION STAYS AND BECOMES A MEASUREMENT. `plan_work` first blocked until the program settled, which saved
  // one model round trip (polling fell 48 -> 4) and took away the control points that make a body program usable: while
  // the call is held the model cannot `stop`, `append` or redirect, so `program_stop` is unreachable exactly when a
  // player needs it. Waiting then became opt-in - and a plan measured `round84` (33 of 59 programmes are 1-3 nodes, a
  // plan executes in 1-4 s) paid 10.1 s of delivery to learn what the call it had already made would have answered.
  //
  // THE ARM THAT IS GONE, and why: a plan of ten nodes or more used to be answered on acceptance, because the rule
  // predicted `nodes x 629 ms` against a 6,000 ms budget. Measured `round94`/`round95`, that prediction was wrong in the
  // direction that matters - nine holds spent the whole budget on one-node plans whose own action was still running (6.9 s
  // to 328 s) - so nothing about the plan's size decides a wait today. What decides it is the plan's own silence, inside
  // a total: `PLAN_SELF_WAIT_HOLD_MS`, which no node count shrinks.
  assert.deepEqual(
    planSelfWaitDecision(undefined),
    { wait: true, bound: { silenceMs: PLAN_SELF_WAIT_BUDGET_MS, holdMs: PLAN_SELF_WAIT_HOLD_MS } },
    "an omitted bound is the silence window, renewed by finished steps, inside a total of its own",
  );
  assert.ok(
    PLAN_SELF_WAIT_HOLD_MS > 60_000,
    `the total is ${String(PLAN_SELF_WAIT_HOLD_MS)} ms: a well-behaved plan must not be able to reach it ` +
      "(`round99`: a 26-node programme ran 21.4 s)",
  );
  // A CALLER'S OWN BOUND WINS IN BOTH DIRECTIONS: `0` is how a caller about to stop or redirect keeps the turn free,
  // and a named duration is obeyed (capped by the same maximum the status tool obeys) whatever the plan is doing. It is
  // a NUMBER, so nothing renews it and it has no ceiling to report.
  const neverAsked = planSelfWaitDecision(0);
  assert.ok(!neverAsked.wait, "`waitMs: 0` never holds the turn");
  assert.equal(neverAsked.reasonCode, "caller_asked_never", "and the answer says the caller asked for that");
  const named = planSelfWaitDecision(250);
  assert.deepEqual(named, { wait: true, bound: 250 }, "a named bound is that many milliseconds, and that is all");
  const capped = planSelfWaitDecision(90_000);
  assert.equal(
    capped.wait ? capped.bound : null,
    MAX_PROGRAM_STATUS_WAIT_MS,
    "a caller cannot ask for more than the wire's own maximum",
  );
  // THE NODE COUNT IS NOT AN INPUT. The plan tool decides with the caller's bound alone, so a plan's size cannot be
  // consulted here without changing the call this line reads.
  const { shape: source } = readSourceShape(
    sourcePath(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
    ),
  );
  assert.match(
    source,
    /const selfWait = planSelfWaitDecision\(waitMs\);/u,
    "the plan tool hands the rule the caller's bound and not the plan's node count",
  );
  assert.doesNotMatch(
    source,
    /MAX_PLAN_SELF_WAIT_NODES|PLAN_NODE_PACE_MS|plan_outlasts_the_wait_bound/u,
    "the node-count threshold, the pace it divided by and the refusal it minted are gone rather than kept beside the rule",
  );

  // The declined arm AWAITS NOTHING: it answers from the journal the submit already carried, so it cannot hold the turn
  // while a player's steering message waits behind it. Read out of the normalised source rather than one line's spelling.
  const plan = source.slice(source.indexOf("const selfWait = planSelfWaitDecision(waitMs);"));
  const declined = plan.indexOf("if (!selfWait.wait) {");
  assert.ok(declined > 0, "the plan tool decides with the rule before it reads anything");
  const heldAt = plan.indexOf("const startedAtMs =");
  assert.ok(heldAt > declined, "and the held arm begins after the declined one");
  assert.doesNotMatch(
    plan.slice(declined, heldAt),
    /await |readStatus\(|port\.status\(/u,
    "the declined answer awaits nothing: it answers from the journal the submit already carried",
  );
  assert.match(
    plan.slice(declined, heldAt),
    /waited: false,\s+waitReason: selfWait\.reasonCode,/u,
    "and it says the turn was not held, and why",
  );
  assert.match(
    plan.slice(declined, heldAt),
    /planBatchAnswer\(nodes, recorded,/u,
    "while still naming every node the caller wrote",
  );
  // The held arm reports what the wait proved and how long it held the turn, so "still running" and "I could not read
  // your plan" cannot arrive in the same shape.
  assert.match(source, /settled: settled\.waited\.terminality === "terminal",/u);
  assert.match(source, /waitedMs: Math\.max\(0, Date\.now\(\) - startedAtMs\),/u);
  assert.match(
    source,
    /await waitForTerminalProgramStatus\(readStatus, first, planWorkWaitBound\(selfWait\.bound\)\)/u,
    "by WAITING for it with the one waiter and the active-step extension of the rule's own bound",
  );
  // AND A HOLD THAT ENDED ON ITS TOTAL SAYS SO, beside the progress it carries.
  assert.match(
    source,
    /waitReason: PLAN_SELF_WAIT_REASON\.holdCeiling/u,
    "a hold cut at the total names its reason rather than handing back a bare `settled: false`",
  );
});

test("the plan tool hands its compiled program to the one submission path a model-authored program takes", async () => {
  const { shape: source } = readSourceShape(
    sourcePath(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
    ),
  );
  // One call site reaches the port at all: a plan cannot arrive at the Mod by a route a program authored by the
  // model cannot, and a second copy of the submission could drift from the preflight, the journal answer or the
  // reader reveal without any test noticing.
  assert.equal(
    (source.match(/port\.submit\(/gu) ?? []).length,
    1,
    "the program port has exactly one submission call site",
  );
  assert.match(source, /const submitProgram = async \(request: BodyProgramCandidateRequest\) => \{/u);
  assert.match(source, /const result = await invoke\(request, validateBodyProgramCandidateRequest,/u);
  // The candidate is re-read through the wire's own shape check before anything is sent, on the one path a submission
  // can take - a plan compiles to a program this Host built, and it is still validated as a wire frame rather than
  // trusted because a compiler wrote it.
  assert.match(
    source,
    /if \(!isBodyProgramCandidateRequest\(request\)\) throw new Error\("invalid_body_program_tool_arguments"\);/u,
  );
  // ONE CALLER. The raw program tool was retired (`stardew_submit_action_program`, superseded by this one), so the plan
  // tool is the only thing that reaches `submitProgram`; a second call site would be a submission route nothing else
  // sees, and the retirement would be nominal.
  assert.equal(
    (source.match(/await submitProgram\(/gu) ?? []).length,
    1,
    "`submitProgram` has exactly one caller, and it is the plan tool",
  );
  assert.doesNotMatch(
    source,
    /name: "stardew_submit_action_program"/u,
    "the retired program tool is not mounted again",
  );
  assert.match(
    source,
    /const submitted = await submitProgram\(\s*buildPlanSubmitRequest\(programId, nodes, effectivePriority, clearPathKinds\),?\s*\);/u,
    "the plan tool submits the compiled program's own id and nodes through the one submission path",
  );
  // The plan is compiled and submitted in the same call, inside the same frozen closure the raw program tool used to be
  // mounted in; the plan tool is now the first and only definition there.
  assert.match(
    source,
    /return Object\.freeze\(\[\s*Object\.freeze\(\s*defineTool\(\{\s+name: (?:STARDEW_PLAN_WORK_TOOL_NAME|"stardew_plan_work"),/u,
  );
  assert.match(source, /compilePlanScript\(readPlanScriptRequest\(params\), \{/u);
  // It carries the companion's own plan in its own words, and the description says what the Mod does with it.
  const parameters = source.slice(
    source.indexOf("const PLAN_TARGET_FAMILIES"),
    source.indexOf("function isBodyProgramCandidateRequest("),
  );
  assert.ok(parameters.includes("script: Type.String("), "the plan tool takes one script");
  // The description is BUILT from the actions the tool itself compiles against, not written inline: the vocabulary the
  // companion reads and the vocabulary the builder accepts are then the same list by construction. What it says is
  // asserted in `body-program-script.test.ts`, where the description and its gate live beside the surface artifact.
  assert.match(source, /description: planWorkDescription\(readPlanActions\(connection\)\),/u);
  // The population is the Host's own family table, and the LIST is read out of the parameter block itself rather than
  // searched as a substring: several excluded families are named in the prose beside the array (`toolSlots`, the held
  // can's facts), so a substring test would call a correct exclusion stale.
  const families = await snapshotFamilies(sourcePath("extensions/stardew/bridge/protocol.ts"));
  const listed = new Set(
    (parameters.match(/`([a-z][A-Za-z0-9 ]*)`\.split\(/u)?.[1] ?? "").split(" ").filter((name) => name.length > 0),
  );
  assert.ok(
    listed.has("chests"),
    "the family list names `chests`, the container family that replaced the flattened pair",
  );
  assert.deepEqual(
    families.filter((family) => !(FAMILIES_NOT_IN_PLAN_PARAMETERS[family] || listed.has(family))),
    [],
    "every family the Host validates is either listed for scripts or excluded here with a reason",
  );
  assert.deepEqual(
    [...listed].filter((family) => !families.includes(family)),
    [],
    "the family list names an array the Host does not validate",
  );
  // A reason cannot outlive its family, and an entry for a family that IS listed would exempt nothing.
  for (const [family, reason] of Object.entries(FAMILIES_NOT_IN_PLAN_PARAMETERS)) {
    assert.ok(reason.trim().length > 0, `${family} is excluded from the plan parameters with an empty reason`);
    assert.ok(families.includes(family), `${family} is excluded but the Host no longer validates it`);
    assert.equal(listed.has(family), false, `${family} is listed for scripts, so drop its exclusion`);
  }
  // The parameter block is a TEMPLATE: the family lists reach the model expanded, so the clause reader must see the
  // same text the tool parameter carries. The declared lists are read out of the same block, so a constant that stops
  // being declared fails here rather than being silently replaced by an empty string.
  const declaredList = (name: string): readonly string[] => {
    const match = new RegExp(
      `const ${name}: readonly string\\[\\] = Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\)`,
      "u",
    ).exec(parameters);
    assert.notEqual(match, null, `the plan parameters no longer declare \`${name}\``);
    const members = [...match![1]!.matchAll(/"([A-Za-z0-9_]+)"/gu)].map((entry) => entry[1] as string);
    assert.ok(members.length > 0, `\`${name}\` declares no family`);
    return members;
  };
  const parameterText = [
    ["PLAN_TARGET_FAMILIES", [...listed]],
    ["PLAN_TILELESS_FAMILIES", declaredList("PLAN_TILELESS_FAMILIES")],
    ["PLAN_UNIDENTIFIED_FAMILIES", declaredList("PLAN_UNIDENTIFIED_FAMILIES")],
  ].reduce(
    (text, [name, members]) =>
      text.replaceAll(`\${${String(name)}.join(", ")}`, (members as readonly string[]).join(", ")),
    parameters.replaceAll("\\`", "`"),
  );
  assert.ok(
    !/\$\{PLAN_[A-Z_]+FAMILIES\.join/u.test(parameterText),
    "every family interpolation in the parameter block was expanded, so the clauses below are read as the model sees them",
  );
  assert.match(parameterText, /`snapshot\.tile` is your own `\{ x, y \}`/u);
  // THE ROW SHAPE THE PARAMETERS PROMISE, against the wire's own authority.
  //
  // The text used to say "every entry carries `targetId`, `x` and `y`" with four named exceptions. Measured 2026-11-01
  // against `protocol/bridge-v1.schema.json`: 13 of the 69 families carry no tile and the text named 4 of them, one of
  // which (`chests`) does carry `x`/`y`. A script over `minecartTargets` or `shopTargets` that believed the text read a
  // coordinate the row never had, so the population here is the SCHEMA's row shapes over the families the text LISTS as
  // arrays, and the thing read is the CLAIM clause alone - the family list above it also contains every one of these
  // names, so a substring test over the whole parameter block would stay green through exactly the defect this exists
  // for.
  const rowFamilies = [...listed].filter((family) => rowProperties(family) !== null);
  const tileless = rowFamilies.filter((family) => {
    const properties = rowProperties(family)!;
    return !(properties.includes("x") && properties.includes("y"));
  });
  const unidentified = rowFamilies.filter((family) => !rowProperties(family)!.includes("targetId"));
  /**
   * The families a claim about one row property names, read from the description ALONE.
   *
   * The reader is scoped to the tool description (from `One synchronous script body` to the end of its template),
   * because both the family list and the doc comment above `PLAN_TILELESS_FAMILIES` quote the same phrase and name the
   * same families - a substring test over the whole block would stay green through exactly the defect this exists for.
   * Within the description the claim is read to the first sentence break, so a reworded lead still yields the set it
   * lists and the failure is the POPULATION rather than a missing phrase.
   */
  const description = parameterText.slice(parameterText.indexOf("One synchronous script body"));
  const claimFamilies = (property: string): readonly string[] => {
    const claimsAt = description.indexOf("every entry carries");
    assert.notEqual(claimsAt, -1, "the plan tool's description no longer states any row shape");
    const at = description.indexOf(property, claimsAt);
    assert.notEqual(at, -1, `the plan tool's description no longer states the row property ${property}`);
    const rest = description.slice(at + property.length);
    const stop = rest.search(/[;.](?=\s|$)/u);
    const clause = stop === -1 ? rest : rest.slice(0, stop);
    return [...listed].filter((family) => new RegExp(`\\b${family}\\b`, "u").test(clause)).sort();
  };
  assert.deepEqual(
    claimFamilies("`targetId`"),
    [...unidentified].sort(),
    `the plan parameters name the wrong set of families that carry no \`targetId\`. The wire schema says ` +
      `[${[...unidentified].sort().join(", ")}], so an action addressed through one of those cannot be reached by a ` +
      `script that copies \`row.targetId\`.`,
  );
  assert.deepEqual(
    claimFamilies("`x` and `y`"),
    [...tileless].sort(),
    `the plan parameters name the wrong set of families whose rows carry no tile. The wire schema says ` +
      `[${[...tileless].sort().join(", ")}]; a script reading \`row.x\` on a family the text omits gets \`undefined\`, and ` +
      `one the text wrongly lists is a coordinate it was told not to use.`,
  );
  // Equipment is a live fact, not a static one: the parameters name the held tool and the pack's tool slots so a script
  // can read the slot a tool action must name instead of guessing an index.
  assert.match(parameterText, /`snapshot\.currentTool` is the qualified id of the tool the farmer holds/u);
  assert.match(parameterText, /`snapshot\.toolSlots` lists/u);
  // A name the builder does not have answers with the ids it DOES have, bounded, so a typo teaches instead of blocking.
  assert.match(source, /legalActionIds: legalPlanActionIds\(actions\)/u);
  // A builder call with the wrong arguments answers with that action's own declaration - name, kind and closed set -
  // because the per-action tools that used to carry a schema are no longer mounted.
  assert.match(source, /requiredArguments: compiled\.requirement\.requiredArguments,/u);
  // The shape of one action (or one family) stays reachable as a read-only tool instead of 95 schemas in every context.
  assert.match(source, /name: "stardew_plan_shape",/u);
  // A PERMISSIVE COMPILE IS FINE; A PERMISSIVE ANSWER IS NOT. Measured on a live run: six statements, two refused for a
  // missing required argument, and the answer said `{accepted: true, nodeCount: 5}` with nothing else, so the companion
  // planned around an item it never picked up. The answer now carries the compiler's account of every call she wrote -
  // which ones were dropped, and which ones compiled - on BOTH branches that carry it: the refusal, where nothing ran, and
  // the partial plan, where the rest of the batch does. `planStatus` is the field that says which of the two this answer is.
  assert.match(source, /droppedCount: compiled\.droppedCount,/u);
  assert.match(source, /acceptedSteps: compiled\.acceptedSteps,/u);
  assert.match(source, /droppedOmitted: compiled\.droppedCount - compiled\.dropped\.length,/u);
  assert.match(
    source,
    /\.\.\.stepAccountNote\(compiled\),/u,
    "an accepted answer still states the steps the compiler wrote or folded, not only the ones the author wrote",
  );
  // THE RECEIPT THE COMPILER PROMISED REACHES THE MODEL. `boundFromSnapshot` was produced by every plan and read by
  // nobody: a value she copied by hand was silently replaced there, and the answer meant to teach her to omit it never
  // carried it - a field nobody reads is a claim nobody keeps. Both halves of the same question travel together now: what
  // the snapshot answered for her, and what it could not answer at all.
  assert.match(source, /\.\.\.planReadingsNote\(compiled\),/u);
  // AND THE HALF THAT IS A MISSING STEP RATHER THAN A REPLACED VALUE. Measured `round89` (`plan_12`): the compiler wrote
  // a walk to a coordinate it had invented, and the world refused it - `inserted_node_failed:auto_walk_01:move_to_tile:
  // target_not_addressable`. A walk it cannot place is now reported beside the program (`auto_walk_refused`) and is not a
  // node at all, so the answer has to carry that list or she is left with a transition and no reason for the walk's
  // absence.
  // The list travels on BOTH branches that carry a program - the one where the Mod refused the candidate outright and the
  // one where it accepted it - because the walk is missing from the program either way, and a reader of one branch must not
  // be told less than a reader of the other.
  assert.equal(
    (source.match(/\.\.\.autoWalkNote\(compiled\),/gu) ?? []).length,
    2,
    "every program-carrying answer states the walks the compiler could not write",
  );
  assert.match(source, /autoWalkRefused: compiled\.autoWalkRefused,/u);
  assert.match(source, /boundFromSnapshot: compactPlanReadings\(compiled\.boundFromSnapshot\),/u);
  assert.match(source, /boundFromSnapshotCount: compiled\.boundFromSnapshotCount,/u);
  assert.match(source, /resolvedFromObservation: compactPlanReadings\(compiled\.resolvedFromObservation\),/u);
  assert.match(source, /resolvedAtExecution: compactPlanReadings\(compiled\.resolvedAtExecution\),/u);
  assert.match(source, /readingsUnmeasured: compiled\.readingsUnmeasured,/u);
  // AND THE COUNT A PLAN'S OWN SIZE RESTS ON, from the same producer: `heldSeedsUnmeasured` is the compiler's answer for a
  // pack the snapshot never published - there is no count to bound a planting plan by, and the answer says so rather than
  // reading as a plan the harness measured.
  assert.match(source, /\.\.\.heldSeedsNote\(compiled\),/u);
  assert.match(source, /heldSeedsUnmeasured: compiled\.heldSeedsUnmeasured,/u);
  // THE STATE THE ANSWER IS IN, beside the account, from the compiler's own field: `planStatus` is what distinguishes a
  // plan that ran all of it from one that ran the part that compiled, and an answer that omits it is read as a success.
  assert.match(source, /planStatus: compiled\.status,/u);
  // A caller that names one action writes `actionId`; the schema says `actionIds`. The reader accepts both.
  assert.match(source, /value\.actionIds === undefined \? value\.actionId : value\.actionIds/u);
  // The property, not the sentence: the tool reads its request once and hands that request to `planShape`. Written
  // this way it survives a second local (measured: the reader is now stored so its `received` keys can be echoed).
  assert.match(
    source,
    /readPlanShapeRequest\(params\)[\s\S]{0,200}planShape\(readPlanActions\(connection\), request\);/u,
  );
  // Every outcome answers the same two questions; a refusal adds the compiler's own reason name, unchanged, beside the
  // state that says nothing ran.
  assert.match(
    source,
    /return planDetails\(\{\s+planStatus: "refused",\s+accepted: false,\s+reasonCode: compiled\.reasonCode,/u,
  );
  // AND WHAT THE SCRIPT READ, from the compiler's own field. `round15` (`multiplayer-loop-5b8e09e7`) reached the model with
  // five `plan_script_empty_no_builder_call` answers whose payload said only that nothing was composed, while the compiler
  // had already recorded every collection the loop touched - so her own note guessed at what the answer knew.
  assert.match(
    source,
    /\.\.\.\(compiled\.snapshotReads === undefined \? \{\} : \{ snapshotReads: compiled\.snapshotReads \}\),/u,
    "an empty plan is answered with the collections it read",
  );
  // What the accepted plan ANSWERS, as a property rather than as one line of source: it must name the program, it must
  // say whether the plan settled, and it must carry the same status payload a status call would have - because the
  // whole point of awaiting inside `plan_work` is that the caller needs no second call to learn the outcome.
  //
  // Re-anchored 2026-11-03: the previous assertion pinned `accepted: code === "accepted" || code === "idempotent"` and
  // went red the moment the return grew. An assertion about the SHAPE of the answer is what this test exists for; the
  // original spelling of that line was not the property.
  // One computation of "accepted", named once and reused by every branch: two spellings of the same predicate is how
  // the refusal path and the success path start disagreeing about what `idempotent` means.
  assert.match(
    source,
    /const accepted = code === "accepted" \|\| code === "idempotent";/u,
    "an accepted submission is named once",
  );
  // A FIELD, not a line of its own. These five used to be written `/^\s+nodeCount: nodes\.length,$/mu` and its
  // neighbours, which required the `//` comment above `status:` not to exist and the field to sit on a line by itself:
  // a claim about where the line breaks sat rather than about what the answer carries. Read against the normalised
  // shape there are no line breaks, so each names the field and the value it is handed - which is what the sentences
  // beside them always said.
  assert.match(source, /accepted,/, "and every branch reports that same fact");
  // THE PROGRAM'S SIZE IS `counts.total` AND NOTHING ELSE. `nodeCount` was a second spelling of it - a number a caller
  // had to add up from the buckets beside it - so the answer states the population once.
  assert.match(
    source,
    /counts,/,
    "the answer counts the whole program, in the buckets `MY_WORK_NODE_BUCKETS` declares",
  );
  assert.ok(!source.includes("nodeCount: nodes.length,"), "one node count, and it is `counts.total`");
  assert.match(
    source,
    /settled: answer\.settled,/,
    "the plan reports whether the BATCH settled, not whether this call waited",
  );
  assert.match(source, /remaining: answer\.remaining,/, "and how many nodes have not stopped yet");
  // WHAT LEFT THE ANSWER, asserted where the answer used to be asserted for PRESENCE: the node rows, the Mod's status
  // snapshot and the observation are three readers' work, all reached by the `programId` this answer carries.
  assert.ok(!source.includes("nodes: answer.nodes,"), "the node array left the answer");
  assert.ok(
    !source.includes("status: settled.result,"),
    "the Mod's status snapshot is a second spelling of those rows",
  );
  assert.match(
    source,
    /await waitForTerminalProgramStatus\(readStatus, first, planWorkWaitBound\(selfWait\.bound\)\)/u,
    "by WAITING for it with the one waiter, not by returning early and inviting a poll",
  );
  // The run artifact keeps the script, the snapshot it read and the program it produced, so a failed plan can be
  // replayed and audited instead of guessed at - and a PARTIAL plan is one that produced a program, so it is recorded
  // like one: only a refusal has nothing to serialize.
  assert.match(
    source,
    /runTrace\.begin\("plan\.script", \{\s+scriptSource: compiled\.scriptSource,\s+snapshotRevision: compiled\.snapshotRevision \?\? -1,\s+producedProgram: compiled\.status === "refused" \? "" : JSON\.stringify\(compiled\.program\)/u,
  );
});

/**
 * `multiplayer-loop-main-paired-verify-01` L34: sixteen per-node `resolved_from_observation` entries for eight nodes.
 *
 * <p>
 * Each node carries two arguments (`slot`, `expectedTargetId`) on one `weedTargets` / `weed` row, and the raw array
 * repeats the same `family=weedTargets;kind=weed` vocabulary sixteen times. The count is `49` and the array is capped at
 * sixteen, so `*Omitted` is `33` - neither may move when the repeated entries are grouped.
 * </p>
 */
const L34_RESOLVED_FROM_OBSERVATION = Object.freeze([
  "n01:resolved_from_observation=cut_weeds.slot;family=weedTargets;tile=63,20;kind=weed",
  "n01:resolved_from_observation=cut_weeds.expectedTargetId;family=weedTargets;tile=63,20;kind=weed",
  "n02:resolved_from_observation=cut_weeds.slot;family=weedTargets;tile=63,24;kind=weed",
  "n02:resolved_from_observation=cut_weeds.expectedTargetId;family=weedTargets;tile=63,24;kind=weed",
  "n03:resolved_from_observation=cut_weeds.slot;family=weedTargets;tile=63,31;kind=weed",
  "n03:resolved_from_observation=cut_weeds.expectedTargetId;family=weedTargets;tile=63,31;kind=weed",
  "n04:resolved_from_observation=cut_weeds.slot;family=weedTargets;tile=65,31;kind=weed",
  "n04:resolved_from_observation=cut_weeds.expectedTargetId;family=weedTargets;tile=65,31;kind=weed",
  "n05:resolved_from_observation=cut_weeds.slot;family=weedTargets;tile=63,32;kind=weed",
  "n05:resolved_from_observation=cut_weeds.expectedTargetId;family=weedTargets;tile=63,32;kind=weed",
  "n06:resolved_from_observation=cut_weeds.slot;family=weedTargets;tile=63,34;kind=weed",
  "n06:resolved_from_observation=cut_weeds.expectedTargetId;family=weedTargets;tile=63,34;kind=weed",
  "n07:resolved_from_observation=cut_weeds.slot;family=weedTargets;tile=64,35;kind=weed",
  "n07:resolved_from_observation=cut_weeds.expectedTargetId;family=weedTargets;tile=64,35;kind=weed",
  "n08:resolved_from_observation=cut_weeds.slot;family=weedTargets;tile=64,37;kind=weed",
  "n08:resolved_from_observation=cut_weeds.expectedTargetId;family=weedTargets;tile=64,37;kind=weed",
]);

test("planReadingsNote compacts repeated per-node observation readings while keeping exact counts, nodes and tiles", () => {
  const expectedReadings = ["cut_weeds.slot", "cut_weeds.expectedTargetId"] as const;
  const beforeBytes = L34_RESOLVED_FROM_OBSERVATION.reduce((total, line) => total + line.length, 0);
  const compacted = compactPlanReadings(L34_RESOLVED_FROM_OBSERVATION);
  assert.equal(
    compacted.length,
    expectedReadings.length,
    `sixteen entries are two reading summaries: ${compacted.join("\n")}`,
  );
  for (const reading of expectedReadings) {
    const summary = compacted.find((line) => line.includes(`resolved_from_observation=${reading};`));
    assert.ok(summary, `the compacted readings keep the ${reading} spelling: ${compacted.join("\n")}`);
    assert.match(summary, /^n01-n08:resolved_from_observation=/u, `the node range is preserved: ${summary}`);
    assert.ok(summary.includes("family=weedTargets"), `the family vocabulary is preserved: ${summary}`);
    assert.ok(summary.includes("kind=weed"), `the kind vocabulary is preserved: ${summary}`);
    assert.ok(
      summary.includes("tiles=63,20 63,24 63,31 65,31 63,32 63,34 64,35 64,37"),
      `every node's tile survives in node order: ${summary}`,
    );
  }
  const afterBytes = compacted.reduce((total, line) => total + line.length, 0);
  assert.ok(
    afterBytes * 3 < beforeBytes,
    `the compacted readings shrink at least threefold: before=${String(beforeBytes)} after=${String(afterBytes)}`,
  );

  const compiled = {
    status: "compiled",
    boundFromSnapshot: [],
    boundFromSnapshotCount: 0,
    readingsUnmeasured: [],
    readingsUnmeasuredCount: 0,
    resolvedAfter: [],
    resolvedAfterCount: 0,
    resolvedFromObservation: L34_RESOLVED_FROM_OBSERVATION,
    resolvedFromObservationCount: 49,
    resolvedAtExecution: [],
    resolvedAtExecutionCount: 0,
  } as unknown as CompiledPlan;
  const note = planReadingsNote(compiled);
  assert.equal(note["resolvedFromObservationCount"], 49, "the exact population count is preserved");
  assert.equal(note["resolvedFromObservationOmitted"], 33, "the exact omitted count is preserved");
  assert.equal((note["resolvedFromObservation"] as readonly string[]).length, 2);
});

test("planReadingsNote compacts boundFromSnapshot and resolvedAtExecution repetitions without losing anomalies", () => {
  const boundEntries = [
    ...Array.from({ length: 8 }, () => "bound=cut_weeds.expectedTargetId;from=snapshot.weedTargets[].targetId"),
    "bound=pickup_item.expectedTargetId;from=snapshot.itemTargets[].targetId",
  ];
  const atExecutionEntries = [
    "resolved_at_execution=pickup_item.expectedTargetId;family=itemTargets;tile=20,13;candidates=2",
    "resolved_at_execution=pickup_item.expectedTargetId;family=itemTargets;tile=20,14;candidates=2",
    "resolved_at_execution=pickup_item.expectedTargetId;family=itemTargets;tile=21,13;candidates=3",
  ];
  const compactedBound = compactPlanReadings(boundEntries);
  assert.ok(
    compactedBound.includes("bound=cut_weeds.expectedTargetId×8;from=snapshot.weedTargets[].targetId"),
    `eight identical bindings become one counted summary: ${compactedBound.join("\n")}`,
  );
  assert.ok(
    compactedBound.includes("bound=pickup_item.expectedTargetId;from=snapshot.itemTargets[].targetId"),
    `the unique binding stays verbatim: ${compactedBound.join("\n")}`,
  );
  const compactedAtExecution = compactPlanReadings(atExecutionEntries);
  assert.ok(
    compactedAtExecution.includes(
      "resolved_at_execution=pickup_item.expectedTargetId×2;family=itemTargets;candidates=2;tiles=20,13 20,14",
    ),
    `two same-candidate tiles become one summary: ${compactedAtExecution.join("\n")}`,
  );
  assert.ok(
    compactedAtExecution.includes(
      "resolved_at_execution=pickup_item.expectedTargetId;family=itemTargets;tile=21,13;candidates=3",
    ),
    `the different-candidates anomaly is not merged into the ×2 group: ${compactedAtExecution.join("\n")}`,
  );

  const compiled = {
    status: "compiled",
    boundFromSnapshot: boundEntries,
    boundFromSnapshotCount: 12,
    readingsUnmeasured: [],
    readingsUnmeasuredCount: 0,
    resolvedAfter: [],
    resolvedAfterCount: 0,
    resolvedFromObservation: [],
    resolvedFromObservationCount: 0,
    resolvedAtExecution: atExecutionEntries,
    resolvedAtExecutionCount: 5,
  } as unknown as CompiledPlan;
  const note = planReadingsNote(compiled);
  assert.equal(note["boundFromSnapshotCount"], 12);
  assert.equal(note["boundFromSnapshotOmitted"], 3);
  assert.equal((note["boundFromSnapshot"] as readonly string[]).length, 2);
  assert.equal(note["resolvedAtExecutionCount"], 5);
  assert.equal(note["resolvedAtExecutionOmitted"], 2);
  assert.equal((note["resolvedAtExecution"] as readonly string[]).length, 2);
});

/**
 * A REFUSED PLAN REACHES HER WITH THE REASON THE MOD WROTE, NOT WITH THE WORD `rejected`.
 *
 * Measured at `516e2559`: `details.verification` carries one diagnostic per violation - the rejected node id, the rule's
 * own code and the Mod's own sentence - and the plan answer carried none of it. A refusal she cannot read is a refusal
 * she can only answer by guessing, and a guess is where an invented world fact comes from.
 *
 * The first half drives the projector with the Mod's own result shape. The second half is what makes that a fix rather
 * than a helper: the plan tool's refusal branch has to SPEND it, or the model still receives one word.
 */
test("a refused plan carries the rejected node and the Mod's own reason, and names the absence when it has neither", async () => {
  type VerificationAnswer = Readonly<{
    catalogRevision: number | null;
    rejectedNodeIds: readonly string[];
    diagnostics: readonly Readonly<{ code: string; nodeId: string | null; message: string }>[];
    diagnosticsCount: number;
    diagnosticsOmitted: number;
  }>;
  const verificationOf = (answer: Readonly<Record<string, unknown>>): VerificationAnswer => {
    assert.ok(
      answer.verification !== undefined,
      `the refusal answer must carry the Mod's verification, received ${JSON.stringify(answer)}`,
    );
    return answer.verification as VerificationAnswer;
  };

  const rejectedNode = "n02";
  const answered = verificationOf(
    planRefusalAnswer(
      {
        accepted: false,
        catalogRevision: 7,
        diagnostics: [
          {
            severity: "error",
            code: "argument_out_of_range",
            nodeId: rejectedNode,
            path: "nodes[1].arguments.x",
            message: "x must be within the map, received 40",
          },
        ],
      },
      "rejected",
    ),
  );
  assert.deepEqual(answered.rejectedNodeIds, [rejectedNode], "the node the Mod refused reaches her by id");
  assert.equal(answered.diagnostics[0]?.code, "argument_out_of_range", "and the rule it broke, by the Mod's own code");
  assert.equal(
    answered.diagnostics[0]?.message,
    "x must be within the map, received 40",
    "verbatim: this projects the reason, it never paraphrases it",
  );
  assert.equal(answered.catalogRevision, 7, "and the catalogue revision the refusal was decided against");

  // BOTH BOUNDS ARE NAMED RATHER THAN SILENT: a message past its bound is cut with the cut marked, and a list past its
  // bound is counted beside the rows that did fit - so a reader never takes a cut sentence for the Mod's whole one, nor
  // a short list for the whole population.
  const many = Array.from({ length: MAX_PLAN_VERIFICATION_DIAGNOSTICS + 2 }, (_, index) => ({
    severity: "error",
    code: `rule_${String(index)}`,
    nodeId: `n${String(index).padStart(2, "0")}`,
    path: `nodes[${String(index)}]`,
    message: "x".repeat(MAX_PLAN_VERIFICATION_TEXT_CHARS + 40),
  }));
  const bounded = verificationOf(
    planRefusalAnswer({ accepted: false, catalogRevision: 1, diagnostics: many }, "rejected"),
  );
  assert.equal(bounded.diagnostics.length, MAX_PLAN_VERIFICATION_DIAGNOSTICS);
  assert.equal(bounded.diagnosticsCount, many.length, "the population stays whole beside the rows that fit");
  assert.equal(
    bounded.diagnosticsOmitted,
    many.length - MAX_PLAN_VERIFICATION_DIAGNOSTICS,
    "and how many did not fit is a count",
  );
  assert.equal(
    bounded.diagnostics[0]?.message,
    `${"x".repeat(MAX_PLAN_VERIFICATION_TEXT_CHARS)}…`,
    "the cut is marked, so the Mod's last words are not mistaken for its last word",
  );

  // ABSENCE IS SAID, and said with the code the Mod answered, so a rejection this Host received no reason for is named
  // rather than presented as an answer that had none to give.
  const reasonsAbsent = [
    undefined,
    null,
    { accepted: false, catalogRevision: 1, diagnostics: [] },
    {
      accepted: false,
      catalogRevision: 1,
      diagnostics: [{ severity: "error", code: "", nodeId: null, path: "", message: "" }],
    },
  ];
  for (const absent of reasonsAbsent)
    assert.deepEqual(
      planRefusalAnswer(absent, "rejected"),
      { verificationAbsent: "verification_absent:rejected" },
      `a rejection with no reason must name its absence, received ${JSON.stringify(absent)}`,
    );

  // AND THE PLAN TOOL SPENDS IT. Without this the projector could exist and the model would still read one word.
  // Read as the committed bytes, not as the normalised shape: this window is split into lines and every `//` line is
  // dropped, because a comment that quotes the call is not the call. Line splitting is the reading here, and the shape
  // has no lines.
  const refusalSource = await readFile(
    sourcePath(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
    ),
    "utf8",
  );
  const refusalAt = refusalSource.indexOf("if (!accepted)");
  assert.notEqual(refusalAt, -1, "the plan tool still has a branch for a submission the Mod did not accept");
  // Read as CODE: a comment that quotes the call is not the call, and pinning the whole window would accept one.
  const branch = refusalSource
    .slice(refusalAt, refusalAt + 900)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"));
  assert.ok(
    branch.some((line) => /planRefusalAnswer\(submitted\.details\.verification, code\)/u.test(line)),
    `a rejected plan must reach the model carrying its node ${rejectedNode} and its reason ` +
      `${String(answered.diagnostics[0]?.code)}, and the refusal branch carries the Mod's verification`,
  );
});

test("status toolResult strips raw Mod telemetry on settled succeeded nodes from model text while preserving details and failures", () => {
  const verboseTrace = `location=Farm;target=crop_1;tile=60,18;${"folded=accepted@...|tool_approach_completed@...|tool_swing_started@...".repeat(12)}`;
  const verboseVerdict = "route_reentrant_terminal:state=Succeeded:request=deadbeef01:revision=472";
  const nodes = [
    ...Array.from({ length: 29 }, (_, idx) => ({
      nodeId: `n${String(idx + 1).padStart(2, "0")}`,
      actionId: "water_crop",
      state: "succeeded",
      chore: "cropTargets",
      evicted: [`60:${String(18 + idx)}`],
      evidence: verboseTrace,
      postconditionVerification: verboseVerdict,
    })),
    {
      nodeId: "n30",
      actionId: "water_crop",
      state: "failed",
      failureCode: "watering_can_empty",
      refusalDetail: "Watering can has 0 charges remaining",
      evidence: verboseTrace,
      postconditionVerification: "route_reentrant_terminal:state=Failed:request=deadbeef30:revision=472",
    },
  ];
  const rawPayload = {
    code: "found",
    programCount: 1,
    programs: null,
    snapshot: {
      catalogRevision: 1,
      eventHighWater: 982,
      nodes,
      omitted: 0,
    },
  };
  const result = toolResult(rawPayload, null, null);
  const fullText = JSON.stringify(result.details);
  const modelText = result.content[0]?.text ?? "";
  assert.ok(
    modelText.length < fullText.length * 0.25,
    `expected >=75% shrinkage on settled succeeded batch status text, got ${modelText.length} vs ${fullText.length}`,
  );
  const parsedModel = JSON.parse(modelText) as typeof rawPayload;
  assert.equal(parsedModel.snapshot.nodes.length, 30);
  const succeededRow = parsedModel.snapshot.nodes[0] as Record<string, unknown>;
  assert.equal(
    succeededRow.evidence,
    undefined,
    "succeeded water_crop node drops raw Mod telemetry evidence in model text",
  );
  assert.equal(
    succeededRow.postconditionVerification,
    undefined,
    "succeeded water_crop node drops raw postconditionVerification in model text",
  );
  assert.deepEqual(succeededRow.evicted, ["60:18"], "structured evicted addresses remain in model text");
  const failedRow = parsedModel.snapshot.nodes[29] as Record<string, unknown>;
  assert.equal(failedRow.failureCode, "watering_can_empty");
  assert.equal(failedRow.evidence, verboseTrace, "failed node keeps full diagnostic evidence in model text");
  assert.equal(
    (result.details.snapshot.nodes[0] as Record<string, unknown>).evidence,
    verboseTrace,
    "details keeps full untouched Mod telemetry for traces and evaluators",
  );

  // Refusal / node-less status frame serializes identically to details.
  const emptyResult = toolResult({ code: "not_found", snapshot: null, programs: null, programCount: 0 }, null, null);
  assert.deepEqual(JSON.parse(emptyResult.content[0]?.text ?? ""), emptyResult.details);
});

test("STATUS_185-shaped 33-node settled status payload compacts succeeded node proofs in model text", () => {
  const tiles = Array.from({ length: 33 }, (_, index) => ({
    x: 46 + (index % 3),
    y: 26 + Math.floor(index / 3),
  }));
  const compiled = tiles.map((tile, index) => ({
    nodeId: `n${String(index + 1).padStart(2, "0")}`,
    actionId: "water_crop",
    arguments: {
      x: { type: "integer", canonicalValue: String(tile.x) },
      y: { type: "integer", canonicalValue: String(tile.y) },
    },
  }));
  const evidenceFor = (x: number, y: number, index: number) => {
    const target = `crop_${String(index + 1).padStart(16, "0")}`;
    return (
      `location=Farm;target=${target};tile=${x},${y};tool_selected=watering_can;slot=2;tool_before=hoe;slot_before=1;` +
      `before_watered=false;after_watered=true;water_before=${String(40 - (index % 4))};water_after=${String(39 - (index % 4))};` +
      `water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=41,21:51,31;tiles_changed=1;` +
      `changed=${x}:${y};stamina_before=270;stamina_after=268;stamina_delta=-2;expected_stamina_cost=2;chore=cropTargets;steps=3;` +
      `folded=accepted@location=Farm,target=${target},tile=${x},${y},distance=0,reach=1,approach=adjacent,stand_at=${x - 1},${y},` +
      `stepped_out_from=${x},${y},stepped_out_to=${x - 1},${y}|tool_approach_completed@tile=${x - 1},${y},target=${x - 1},${y},` +
      `arrival=exact,path=stardew_native|tool_swing_started@target=${target},tile=${x},${y},tool_selected=watering_can,slot=2,` +
      `tool_before=hoe,slot_before=1,before_watered=false,water_before=40,water_expected_cost=1,charge_requested=0,` +
      `window=41,21:51,31,stamina_before=270,expected_stamina_cost=2`
    );
  };
  const journalNodes = tiles.map((tile, index) => ({
    nodeId: compiled[index]!.nodeId,
    actionId: "water_crop",
    state: "succeeded",
    nodeAttempt: 1,
    admissionAttempt: 1,
    evidence: evidenceFor(tile.x, tile.y, index),
    postconditionVerification: `route_reentrant_terminal:state=Succeeded:request=${String(index).padStart(8, "0")}:revision=858`,
    chore: "cropTargets",
    evicted: [`${tile.x}:${tile.y}`, `crop_${String(index + 1).padStart(16, "0")}`],
    x: tile.x,
    y: tile.y,
  }));
  const settled = settledProgramAnswer(
    planBatchAnswer(compiled, {
      programId: "plan_185_water",
      state: "succeeded",
      catalogRevision: 1,
      stopEpoch: 0,
      eventHighWater: 982,
      nodes: journalNodes,
    }),
  );
  const displaySnapshot = {
    programId: "plan_185_water",
    state: "succeeded",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 982,
    nodes: journalNodes.map(({ evidence, postconditionVerification, ...row }) => row),
  };
  const published = { code: "found", programCount: 1, programs: null, snapshot: displaySnapshot, settled };
  const rawText = JSON.stringify(published);
  const result = toolResult(published, null, null);
  const modelText = result.content[0]?.text ?? "";
  assert.ok(rawText.length > 20_000, `the fixture must reproduce STATUS_185's raw size, got ${String(rawText.length)}`);
  assert.ok(
    modelText.length <= rawText.length * 0.45,
    `settled status model text must shrink: ${String(modelText.length)} vs ${String(rawText.length)} raw`,
  );
  const model = JSON.parse(modelText) as typeof published;
  assert.equal(model.settled.total, 33);
  assert.equal(model.settled.nodes.length, settled.nodes.length);
  assert.equal(model.settled.nodes.length, 20);
  assert.equal(model.settled.omitted, 13);
  assert.deepEqual(model.settled.counts, settled.counts);
  assert.equal(model.settled.ok, true);
  assert.equal(model.settled.reason, null);
  assert.equal(model.settled.summary, settled.summary);
  assert.deepEqual(model.settled.failures, settled.failures);
  const firstModelNode = model.settled.nodes[0] as unknown as Record<string, unknown>;
  const firstDetailsNode = result.details.settled.nodes[0];
  assert.ok(firstDetailsNode !== undefined);
  assert.equal(firstModelNode.evidence, undefined);
  assert.equal(firstModelNode.postconditionVerification, undefined);
  assert.deepEqual(firstModelNode.evicted, firstDetailsNode.evicted);
  assert.equal(firstModelNode.chore, "cropTargets");
  assert.equal(firstDetailsNode.evidence, journalNodes[0]?.evidence);
  assert.equal(firstDetailsNode.postconditionVerification, journalNodes[0]?.postconditionVerification);
  assert.equal(model.snapshot.nodes.length, 33);
  assert.equal(result.details.snapshot.nodes.length, 33);
  process.stdout.write(
    `\nstatus_185_shape_model_text: raw ${String(Buffer.byteLength(rawText, "utf8"))} B · ` +
      `model ${String(Buffer.byteLength(modelText, "utf8"))} B · saved ${String(
        Buffer.byteLength(rawText, "utf8") - Buffer.byteLength(modelText, "utf8"),
      )} B\n`,
  );
});

test("settled model-text compaction preserves failures, refusals, for_each proofs and details", () => {
  const verbose = `target=rock_1;tile=49,14;${"folded=accepted@...|tool_approach_completed@...;".repeat(20)}`;
  const passTable =
    '{"state":"succeeded","succeeded":45,"left_alone":0,"rows":[{"x":67,"y":19,"action":"till_soil","state":"refused","reasonCode":"tile_not_hoeable"}]}';
  const passVerdict = "for_each_pass:decided=60:succeeded=45:left_alone=0:omitted=0";
  const compiled = [
    {
      nodeId: "n01",
      actionId: "water_crop",
      arguments: { x: { type: "integer", canonicalValue: "46" }, y: { type: "integer", canonicalValue: "26" } },
    },
    {
      nodeId: "n02",
      actionId: "break_rock",
      arguments: { x: { type: "integer", canonicalValue: "49" }, y: { type: "integer", canonicalValue: "14" } },
    },
    {
      nodeId: "n03",
      actionId: "plant_seed",
      arguments: { x: { type: "integer", canonicalValue: "47" }, y: { type: "integer", canonicalValue: "14" } },
    },
    { nodeId: "n04", actionId: "for_each", arguments: {} },
  ];
  const journalNodes = [
    {
      nodeId: "n01",
      actionId: "water_crop",
      state: "succeeded",
      evidence: verbose,
      postconditionVerification: "ok_verdict",
      chore: "cropTargets",
      evicted: ["46:26"],
    },
    {
      nodeId: "n02",
      actionId: "break_rock",
      state: "failed",
      failureCode: "no_reachable_approach:49:14",
      refusalDetail: "target=49,14;blocker=stone@49,13",
      evidence: `${verbose}failed`,
      postconditionVerification: "failed_verdict",
    },
    {
      nodeId: "n03",
      actionId: "plant_seed",
      state: "rejected",
      rejectionCode: "seed_not_owned_in_slot",
      refusalDetail: "seed=parsnip",
      hint: "buy_seeds",
    },
    {
      nodeId: "n04",
      actionId: "for_each",
      state: "succeeded",
      evidence: passTable,
      postconditionVerification: passVerdict,
      chore: "cropTargets",
      evicted: ["60:18"],
    },
  ];
  const snapshot = {
    programId: "plan_mixed",
    state: "failed",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 31,
    nodes: journalNodes,
  };
  const settled = settledProgramAnswer(planBatchAnswer(compiled, snapshot));
  const result = toolResult({ code: "found", programCount: 1, programs: null, snapshot, settled }, null, null);
  const model = JSON.parse(result.content[0]?.text ?? "") as {
    settled: {
      nodes: readonly Record<string, unknown>[];
      failures: readonly string[];
      counts: Record<string, number>;
      ok: boolean;
      reason: string | null;
    };
  };
  assert.equal(model.settled.ok, false);
  assert.equal(model.settled.reason, settled.reason);
  assert.deepEqual(model.settled.counts, settled.counts);
  assert.deepEqual(model.settled.failures, settled.failures);
  assert.equal(model.settled.nodes[0]?.evidence, undefined, "succeeded non-for_each drops telemetry");
  assert.equal(model.settled.nodes[0]?.postconditionVerification, undefined);
  assert.equal(model.settled.nodes[1]?.evidence, `${verbose}failed`, "failed node keeps its proof in model text");
  assert.equal(model.settled.nodes[1]?.postconditionVerification, "failed_verdict");
  assert.equal(model.settled.nodes[1]?.reasonCode, "no_reachable_approach:49:14");
  assert.equal(model.settled.nodes[1]?.reasonDetail, "target=49,14;blocker=stone@49,13");
  assert.equal(model.settled.nodes[2]?.reasonCode, "seed_not_owned_in_slot");
  assert.equal(model.settled.nodes[2]?.reasonDetail, "seed=parsnip");
  assert.equal(model.settled.nodes[2]?.hint, "buy_seeds");
  assert.equal(model.settled.nodes[3]?.evidence, passTable, "for_each pass table stays readable");
  assert.equal(model.settled.nodes[3]?.postconditionVerification, passVerdict);
  assert.equal(result.details.settled.nodes[0]?.evidence, verbose, "details keeps succeeded node proof untouched");
  assert.equal(result.details.settled.nodes[3]?.evidence, passTable);
});

test("live TurnRecallContext updates playerText on player turns and clears it on unrequested world turns", async () => {
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };
  const session = {
    sessionManager: { getSessionId: () => "session_recall_guard_01" },
    async sendUserMessage(text: string) {
      emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
      emit({ type: "agent_settled" });
    },
    async abort() {},
    clearQueue() {},
    async waitForIdle() {},
    subscribe(next: (event: unknown) => void) {
      listeners.add(next);
      return () => {
        listeners.delete(next);
      };
    },
  };
  let latestTurnPlayerText = "";
  const loop = createGameCompanionLoop({
    session: session as never,
    connection: {} as GameConnection,
    publish: () => undefined,
    environmentFactsRecord: () => undefined,
    onTurnRecallContext: (context) => {
      latestTurnPlayerText = context.playerText;
    },
  });

  loop.pump.enqueueFact(
    {
      source: "stardew_mod",
      kind: "snapshot",
      eventId: "snapshot_recall_1",
      correlationId: "snapshot_recall_1",
      revision: 1,
      payload: {
        revision: 1,
        location: "Farm",
        tile: { x: 10, y: 10 },
        timeOfDay: 600,
        dayOfMonth: 2,
        seasonIndex: 0,
        year: 1,
        weather: "sunny",
        presentationLocale: "zh-CN",
      } as never,
    },
    FACT_PRODUCER.adapterIngress,
  );
  const request = "帮我把地浇了，顺手把没种的也种上。";
  loop.pump.enqueuePlayerInput({
    source: "player_text",
    inputId: "player_input_recall_1",
    eventId: "player_input_recall_1",
    text: request,
    locale: "zh-CN",
    timestampMs: 1,
  });
  await loop.flush();
  assert.equal(latestTurnPlayerText, request, "the live turn recall context captured the player's text");

  loop.pump.enqueueFact(
    {
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "day_started_recall_2",
      sourceEventId: "day_started_recall_2",
      correlationId: "day_started_recall_2",
      revision: 2,
      occurredAtMs: 2,
      semanticKind: "day_started",
      payload: { day: 3 },
    },
    FACT_PRODUCER.adapterIngress,
  );
  await loop.flush();
  assert.equal(latestTurnPlayerText, "", "a later world turn clears the captured player text");
});

test("programs snapshot lists compact succeeded node telemetry in model text and keep details untouched", () => {
  const verbose = `location=Farm;target=rock_1;${"folded=accepted@...|tool_swing_started@...;".repeat(20)}`;
  const program = {
    programId: "plan_programs",
    state: "succeeded",
    catalogRevision: 1,
    stopEpoch: 0,
    eventHighWater: 7,
    nodes: [
      {
        nodeId: "n01",
        actionId: "break_rock",
        state: "succeeded",
        evidence: verbose,
        postconditionVerification: "done",
      },
      {
        nodeId: "n02",
        actionId: "break_rock",
        state: "failed",
        failureCode: "tool_not_held",
        evidence: `${verbose}failed`,
      },
    ],
  };
  const result = toolResult({ code: "found", programCount: 1, programs: [program], snapshot: null }, null, null);
  const model = JSON.parse(result.content[0]?.text ?? "") as {
    programs: readonly { nodes: readonly Record<string, unknown>[] }[];
  };
  assert.equal(model.programs[0]?.nodes[0]?.evidence, undefined);
  assert.equal(model.programs[0]?.nodes[0]?.postconditionVerification, undefined);
  assert.equal(model.programs[0]?.nodes[1]?.evidence, `${verbose}failed`, "failed program row keeps evidence");
  assert.equal(result.details.programs[0]?.nodes[0]?.evidence, verbose);
});

test("formatPlanShapeDetails hoists repeated long argument descriptions once per family while leaving single actions verbatim", () => {
  const longTargetDesc =
    "The identity of the object on this tile. OMIT IT: the body mints it from the LIVE tile at execution (`resolvedAtExecution`), by the family this action's own row declares, and the receipt states `targetId_source=resolved_at_execution` with the identity it read.";
  const longSlotA =
    "Backpack slot holding the tool for rock breaking on this tile. Pass a toolSlots[].slot integer matching the declared upgrade range rather than guessing item order.";
  const longSlotB =
    "Backpack slot holding the watering or farm implement. Pass a toolSlots[].slot integer matching the declared upgrade range rather than guessing item order.";
  const makeAction = (actionId: string, slotDesc: string) => ({
    actionId,
    familyId: "resource_gathering",
    effects: [],
    arguments: [
      { name: "x", type: "integer", required: true, description: "Tile X coordinate." },
      { name: "expectedTargetId", type: "string", required: false, description: longTargetDesc },
      { name: "slot", type: "integer", required: true, description: slotDesc },
    ],
    outputFacts: [],
    resourceClaims: [],
    toolRequirement: { declared: false as const, reasonCode: "tool_requirement_undeclared" as const },
    approachRequirement: { declared: false as const, reasonCode: "approach_requirement_undeclared" as const },
    targetFamily: "rockSourceTargets",
  });

  const single = formatPlanShapeDetails([makeAction("cut_weeds", longSlotA)]);
  assert.equal("sharedArgumentDescriptions" in single, false);
  assert.equal(single.actions[0]?.arguments[1]?.description, longTargetDesc);

  const familyActions = [
    makeAction("cut_weeds", longSlotA),
    makeAction("break_rock", longSlotA),
    makeAction("clear_twig", longSlotB),
    makeAction("chop_tree", longSlotB),
    makeAction("hoe_dirt", longSlotA),
    makeAction("till_soil", longSlotA),
    makeAction("dig_spot", longSlotA),
    makeAction("mine_ore", longSlotA),
    makeAction("scythe_grass", longSlotA),
    makeAction("water_crop", longSlotB),
  ];
  const rawLen = JSON.stringify({ actions: familyActions, toolSlotMeaning: "meaning" }).length;
  const compacted = formatPlanShapeDetails(familyActions);
  const compactedLen = JSON.stringify(compacted).length;

  assert.ok(rawLen - compactedLen > 2_000, `expected >2000 char reduction, got ${rawLen - compactedLen}`);
  assert.deepEqual(Object.keys(compacted.sharedArgumentDescriptions ?? {}), ["expectedTargetId", "slot", "slot_2"]);
  assert.equal(compacted.sharedArgumentDescriptions?.expectedTargetId, longTargetDesc);
  assert.equal(compacted.sharedArgumentDescriptions?.slot, longSlotA);
  assert.equal(compacted.sharedArgumentDescriptions?.slot_2, longSlotB);
  assert.equal(compacted.actions[0]?.arguments[0]?.description, "Tile X coordinate.");
  assert.equal(compacted.actions[2]?.arguments[2]?.description, "See sharedArgumentDescriptions.slot_2.");

  // Lossless reconstruction: resolving every shared reference reproduces the exact original descriptions.
  for (let i = 0; i < familyActions.length; i += 1) {
    for (let j = 0; j < familyActions[i]!.arguments.length; j += 1) {
      const desc = compacted.actions[i]?.arguments[j]?.description;
      const resolved: string | undefined = desc?.startsWith("See sharedArgumentDescriptions.")
        ? compacted.sharedArgumentDescriptions?.[desc.slice("See sharedArgumentDescriptions.".length, -1)]
        : desc;
      assert.equal(resolved, familyActions[i]?.arguments[j]?.description);
    }
  }
});

test("read-only stardew observation, lookup, and shape tools advertise same-turn parallel batching", () => {
  const { shape: materializerSource } = readSourceShape(
    sourcePath(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
    ),
  );
  const { shape: gameToolsSource } = readSourceShape(sourcePath("extensions/stardew/tools/game-tools.ts"));
  assert.match(materializerSource, /issue multiple `family` \/ sibling read calls in parallel/u);
  assert.match(gameToolsSource, /Pass multiple boxes in one `select` array or batch read calls/u);
  assert.match(gameToolsSource, /Batch multiple independent `stardew_look_up` calls in parallel in the same turn/u);
});

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { createActionExecutionCoordinator } from "./action-execution-coordinator.internal.js";
import {
  FARMHAND_COMPANION_PREVIEW_READY_MARKER,
  parseFarmhandCompanionPreviewConfig,
  resolveFarmhandPreviewModelConfig,
} from "./extensions/stardew/farmhand-companion-preview.js";
import {
  type FarmhandCompanionPreviewDependencies,
  relaunchFarmhandCompanionPreviewForTest,
  startFarmhandCompanionPreviewForTest,
} from "./farmhand-companion-preview.test-support.js";
import { type IntegrationLaunchHandle, RECEIPT_BACKED_INTEGRATION_AUTHORITY } from "./integration-launcher.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { resolveRuntimePaths } from "./runtime-identity.js";
import { TavernConnectionStore, connectionDocumentPath } from "./tavern/connection-store.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";
import type { GameConnection } from "./game-connection.js";
import {
  type ExactReceiptRecoveryPort,
  StardewExecutionRecoverySupervisor,
} from "./extensions/stardew/stardew-execution-recovery-supervisor.js";
import type { GameIntegrationAdapter } from "./game-integration-adapter.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";
import { StardewLogicalActionRecoveryJournal } from "./extensions/stardew/stardew-logical-action-recovery-journal.js";

const config = {
  schemaVersion: 1,
  runtimeRoot: "E:\\GameBuddy\\preview",
  runtimeInstanceId: "runtime_01",
  requiredPresentationLocale: "zh-CN",
  identity: {
    playerId: "player_01",
    companionId: "companion_01",
    continuityId: "preview_continuity_01",
    saveId: "save_01",
    worldId: "world_01",
  },
  bridge: { pipeName: "gamebuddy_preview", bridgeToken: "a".repeat(32) },
};

const testModule: GameIntegrationAdapter = {
  ...STARDEW_GAME_INTEGRATION_ADAPTER,
  actorId: () => "player_01",
  assertIdentityBinding: () => {},
  readState: (connection: GameConnection) => {
    const s = connection.state as Record<string, unknown>;
    const snap = s.snapshot as { revision?: number } | undefined;
    const caps = (s.capabilities as string[]) ?? [];
    return {
      connected: Boolean(s.connected),
      sessionId: (s.sessionId as string) ?? null,
      capabilities: caps,
      catalogRevision: 1,
      capabilityRevision: 1,
      snapshotRevision: snap?.revision ?? null,
      enabledActionIds: caps,
      registrations: s.catalogRegistrations as unknown[] as any,
      activeExecution: null,
      latestReceipt: null,
      latestReasonCode: null,
    };
  },
};

function handle(presentationLocale = "zh-CN"): IntegrationLaunchHandle {
  const connection = {
    scope: {
      integrationId: "stardew",
      saveId: "save_01",
      worldId: "world_01",
      playerId: "player_01",
      companionId: "companion_01",
    },
    module: testModule,
    state: {
      connected: true,
      sessionId: "stardew_session",
      capabilities: ["move_to_tile"],
      catalogRegistrations: [
        {
          actionId: "move_to_tile",
          familyId: "movement_navigation",
          identityVersion: 1,
          lifecycle: "published",
          kind: "execution",
        },
      ],
      latestReceipt: null,
      latestReasonCode: null,
      snapshot: { revision: 3, presentationLocale },
    },
    executionGate: { executable: true },
  } as never;
  return {
    connection,
    events: { onFact: () => () => undefined, onLifecycle: () => () => undefined },
    authority: RECEIPT_BACKED_INTEGRATION_AUTHORITY,
    lifecycle: "ready",
    initialFacts: [{ source: "stardew_mod", kind: "snapshot", correlationId: "snapshot_01", revision: 3, payload: {} }],
    revoke() {},
    close() {},
  };
}

function dependencies(
  events: string[],
  launch = handle(),
  captureEvidence?: (value: unknown) => void,
  presentationPort: FarmhandCompanionPreviewDependencies["presentationPort"] = () =>
    Object.freeze({
      state: Object.freeze({ snapshot: Object.freeze({ revision: 3 }) }),
      async presentCompanionText() {},
      async presentSystemNotice() {},
      pushCompanionStatus: () => true,
    }),
): FarmhandCompanionPreviewDependencies {
  const runtime = {
    session: { dispose: () => events.push("dispose") },
    interruption: {} as never,
    interruptIntegrationExecutions: async () => {
      events.push("interrupt");
    },
  } as never;
  return {
    launcher: {
      integrationId: "stardew",
      module: testModule,
      launch: async () => {
        events.push("launch");
        return launch;
      },
    },
    presentationPort,
    createRuntime: async (
      _identity,
      _root,
      _connection,
      presentationBridge,
      _sessionId,
      turnTracker,
      presentationLocale,
    ) => {
      events.push("runtime");
      assert.equal(typeof presentationBridge.presentCompanionText, "function");
      assert.ok(turnTracker instanceof Object);
      assert.equal(
        presentationLocale,
        (launch.connection.state as { snapshot: { presentationLocale: string } }).snapshot.presentationLocale,
      );
      return runtime;
    },
    createLoop: () => ({ attachTurnObserver: () => events.push("bind-worker") }) as never,
    createHost: (_loop, _launch, _runtime, turnTracker, evidence) => {
      assert.ok(turnTracker instanceof Object);
      captureEvidence?.(evidence);
      return {
        attachVoiceStopper: () => events.push("bind-stop"),
        attachSystemNoticePresenter: () => events.push("bind-stop-system-notice"),
        attachCompanionStatusPresenter: () => events.push("bind-stop-companion-status"),
        acceptInitialFacts: () => events.push("initial-facts"),
        close: () => events.push("host-close"),
      } as never;
    },
  };
}

test("production preview entry exports no test dependency-injection seams and production emit excludes test support", async () => {
  const hostRoot = resolve(import.meta.dirname, "..");
  const [source, productionTsconfig, extensionTsconfig] = await Promise.all([
    readFile(resolve(hostRoot, "src/extensions/stardew/farmhand-companion-preview.ts"), "utf8"),
    readFile(resolve(hostRoot, "tsconfig.production.json"), "utf8"),
    readFile(resolve(hostRoot, "tsconfig.extensions.stardew.json"), "utf8"),
  ]);
  assert.doesNotMatch(source, /export\s+(?:async\s+)?(?:function|type)\s+\w*ForTest\b/);
  assert.doesNotMatch(source, /farmhand-companion-preview\.test-support/);
  assert.match(extensionTsconfig, /src\/extensions\/stardew\/\*\*\/\*\.ts/);
  assert.doesNotMatch(productionTsconfig, /farmhand-companion-preview\.test-support/);
  assert.doesNotMatch(productionTsconfig, /extensions\/stardew\/farmhand-companion-preview\.ts/);
});

test("production entry exposes a fixed redacted readiness marker", () => {
  assert.equal(FARMHAND_COMPANION_PREVIEW_READY_MARKER, "farmhand_companion_preview_ready");
  assert.match(FARMHAND_COMPANION_PREVIEW_READY_MARKER, /^[a-z0-9_]+$/);
});

test("preview config rejects untrusted capability, legacy bridge expiry, and invalid identities", () => {
  assert.throws(
    () => parseFarmhandCompanionPreviewConfig({ ...config, capabilities: ["move_to_tile"] }),
    /invalid_farmhand_companion_preview_config/,
  );
  assert.throws(
    () => parseFarmhandCompanionPreviewConfig({ ...config, bridge: { ...config.bridge, expiresAtUnixMs: 1_060_000 } }),
    /invalid_farmhand_companion_preview_config/,
  );
  assert.throws(
    () => parseFarmhandCompanionPreviewConfig({ ...config, identity: { ...config.identity, playerId: "bad id" } }),
    /invalid_farmhand_companion_preview_config/,
  );
  assert.throws(
    () =>
      parseFarmhandCompanionPreviewConfig({
        ...config,
        identity: { ...config.identity, continuityId: "bad id" },
      }),
    /invalid_farmhand_companion_preview_config/,
  );
  assert.throws(
    () => parseFarmhandCompanionPreviewConfig({ ...config, requiredPresentationLocale: "ja-JP" }),
    /invalid_farmhand_companion_preview_config/,
  );
});

test("preview resolves the player's model through the one owner of that rule, and its three states are distinct", async () => {
  // Preview is a Game surface with its own root, so it has to answer the same question the Chat and
  // the Game attachment answer - and it used to answer it with its own copy of the precedence, which
  // is how a configured connection could reach one surface and not another. It now asks the owner.
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  try {
    const previewRoot = async (prefix: string) => {
      const runtimeRoot = await canonicalTestRoot(prefix);
      const agentDir = resolveRuntimePaths(config.identity, runtimeRoot).agentDir;
      await mkdir(join(runtimeRoot, "settings"), { recursive: true });
      await mkdir(agentDir, { recursive: true });
      return { runtimeRoot, agentDir };
    };
    // 1. an activated connection is the provider and model, at the Game's own thinking level.
    const active = await previewRoot("farmhand-preview-model-active-");
    await writeFile(
      join(active.runtimeRoot, "settings", "model-profiles.json"),
      JSON.stringify({
        schemaVersion: 1,
        chat: { revision: 1, thinkingLevel: "low" },
        game: { revision: 4, thinkingLevel: "medium" },
      }),
    );
    const store = new TavernConnectionStore(active.agentDir);
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "sk-synthetic-connection-key",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4-pro",
    });
    const connectionId = created.connections[0]!.connectionId;
    const probed = await store.recordProbe(connectionId, { outcome: "ready", modelIds: ["deepseek-v4-pro"] });
    await store.activate(connectionId, probed.revision);
    assert.deepEqual(await resolveFarmhandPreviewModelConfig(config.identity, active.runtimeRoot), {
      provider: "deepseek",
      modelId: "deepseek-v4-pro",
      thinkingLevel: "medium",
    });
    // 2. no connection is no model, and the preview refuses by its own name rather than inventing one.
    const bare = await previewRoot("farmhand-preview-model-none-");
    await assert.rejects(
      () => resolveFarmhandPreviewModelConfig(config.identity, bare.runtimeRoot),
      /farmhand_preview_model_configuration_unavailable/,
    );
    // 3. a store that cannot be read refuses the same way: this profile has no Settings screen to
    //    send the player to, so both states end in the launcher's operator being told.
    const corrupt = await previewRoot("farmhand-preview-model-unreadable-");
    await writeFile(connectionDocumentPath(corrupt.agentDir), "{ not a connection document", "utf8");
    await assert.rejects(
      () => resolveFarmhandPreviewModelConfig(config.identity, corrupt.runtimeRoot),
      /farmhand_preview_model_configuration_unavailable/,
    );
  } finally {
    bindWindowsStaleLockReclaimer(undefined);
  }
});

test("preview launches observed bridge before runtime and binds initial snapshot only after STOP/worker wiring", async () => {
  const events: string[] = [];
  await startFarmhandCompanionPreviewForTest(config, dependencies(events));
  assert.deepEqual(events, [
    "launch",
    "runtime",
    "bind-worker",
    "bind-stop",
    "bind-stop-system-notice",
    "bind-stop-companion-status",
    "initial-facts",
  ]);
});

test("preview accepts the release-verified en-US locale and rejects an observed locale mismatch", async () => {
  const englishConfig = { ...config, requiredPresentationLocale: "en-US" as const };
  const englishEvents: string[] = [];
  await startFarmhandCompanionPreviewForTest(englishConfig, dependencies(englishEvents, handle("en-US")));
  assert.deepEqual(englishEvents, [
    "launch",
    "runtime",
    "bind-worker",
    "bind-stop",
    "bind-stop-system-notice",
    "bind-stop-companion-status",
    "initial-facts",
  ]);

  const events: string[] = [];
  const bad = handle("en-US");
  const close = () => events.push("close");
  const revoke = () => events.push("revoke");
  const launch = { ...bad, close, revoke };
  await assert.rejects(
    startFarmhandCompanionPreviewForTest(config, dependencies(events, launch)),
    /farmhand_preview_presentation_locale_mismatch/,
  );
  assert.deepEqual(events, ["launch", "revoke", "close"]);
});

test("preview rejects a launch without an exact observed initial snapshot and closes bridge", async () => {
  const events: string[] = [];
  const bad = handle();
  const close = () => events.push("close");
  const revoke = () => events.push("revoke");
  const launch = { ...bad, initialFacts: [], close, revoke };
  await assert.rejects(
    startFarmhandCompanionPreviewForTest(config, dependencies(events, launch)),
    /receipt_backed_integration_launch_required/,
  );
  assert.deepEqual(events, ["launch", "revoke", "close"]);
});

test("preview rejects a launch without its launcher-owned presentation port before runtime construction", async () => {
  const events: string[] = [];
  const bad = handle();
  const close = () => events.push("close");
  const revoke = () => events.push("revoke");
  const launch = { ...bad, close, revoke };
  await assert.rejects(
    startFarmhandCompanionPreviewForTest(
      config,
      dependencies(events, launch, undefined, () => {
        throw new Error("farmhand_preview_presentation_bridge_unavailable");
      }),
    ),
    /farmhand_preview_presentation_bridge_unavailable/,
  );
  assert.deepEqual(events, ["launch", "revoke", "close"]);
});

test("preview passes its activated evidence sink into the real Host composition", async () => {
  const events: string[] = [];
  const launch = handle();
  const evidenceConfig = {
    ...config,
    evidence: {
      path: "E:\\GameBuddy\\preview-evidence.jsonl",
      manifestSha256: "a".repeat(64),
    },
  };
  let receivedEvidence: unknown;
  await startFarmhandCompanionPreviewForTest(
    evidenceConfig,
    dependencies(events, launch, (evidence) => {
      receivedEvidence = evidence;
    }),
  );
  assert.equal(
    typeof (receivedEvidence as { activate?: unknown } | undefined)?.activate,
    "function",
    "the preview must hand the Host the activated live-source attester it built from the configured evidence, not any other value",
  );
});

test("preview close revokes before Host/runtime disposal and bridge close, once", async () => {
  const events: string[] = [];
  const base = handle();
  const launch = { ...base, revoke: () => events.push("revoke"), close: () => events.push("close") };
  const preview = await startFarmhandCompanionPreviewForTest(config, dependencies(events, launch));
  await preview.close();
  await preview.close();
  assert.deepEqual(events, [
    "launch",
    "runtime",
    "bind-worker",
    "bind-stop",
    "bind-stop-system-notice",
    "bind-stop-companion-status",
    "initial-facts",
    "revoke",
    "host-close",
    "interrupt",
    "dispose",
    "close",
  ]);
});

const RECOVERY_IDENTITY = Object.freeze({
  product: "stardew" as const,
  continuityId: "preview_continuity_01",
  integrationId: "stardew" as const,
  saveId: "save_01",
  worldId: "world_01",
});

/** A game-shaped predecessor runtime whose private coordinator holds one durable uncertain dispatch. */
function gameRuntimeWithCoordinator(events: string[]) {
  const connection = {
    module: {
      cancelExecution: async () => ({
        requestId: "request_recovery_01",
        executionId: "execution_recovery_01",
        state: "cancelled" as const,
        reasonCode: "stop_requested",
        revision: 1,
        evidence: null,
      }),
    },
  } as unknown as GameConnection;
  const deadlineMs = Date.now() + 10_000;
  const journal = new StardewLogicalActionRecoveryJournal({
    initialRecords: [
      {
        logicalActionId: "logical_recovery_01",
        dispatchOrdinal: 1,
        ownerId: "preview_owner_01",
        epoch: 0,
        requestId: "request_recovery_01",
        idempotencyKey: "idempotency_recovery_01",
        actionId: "till_soil",
        canonicalRequest: {
          requestId: "request_recovery_01",
          idempotencyKey: "idempotency_recovery_01",
          action: "till_soil",
          args: { x: 1, y: 2 },
          expectedRevision: 1,
          deadlineMs,
        },
        canonicalArgs: { x: 1, y: 2 },
        expectedRevision: 1,
        deadlineMs,
        scope: RECOVERY_IDENTITY,
        bindingIdentity: RECOVERY_IDENTITY,
        state: "recovery_pending",
      },
    ],
  });
  const coordinator = createActionExecutionCoordinator(connection, { recoveryJournal: journal });
  const runtime = {
    session: { dispose: () => events.push("dispose") },
    recoverStardewExecutionReceipts: async (port: ExactReceiptRecoveryPort) => {
      events.push("recover");
      return await new StardewExecutionRecoverySupervisor(coordinator).recoverFromFreshBinding(port);
    },
  } as never;
  return { runtime, uncertain: () => coordinator.uncertainDispatches() };
}

test("relaunch is explicit only: a non-game predecessor never reaches the launcher", async () => {
  const events: string[] = [];
  const predecessor = {
    host: {} as never,
    runtime: { session: { dispose: () => events.push("dispose") } } as never,
    identity: config.identity,
    close: async () => {
      events.push("close");
    },
  };
  await assert.rejects(
    relaunchFarmhandCompanionPreviewForTest(predecessor, config, dependencies(events)),
    /farmhand_preview_relaunch_requires_game_runtime/,
  );
  assert.deepEqual(events, [], "no launch may happen without an explicit capable relaunch");
});

test("relaunch rejects a different game identity before opening a new binding", async () => {
  const events: string[] = [];
  const { runtime, uncertain } = gameRuntimeWithCoordinator(events);
  const predecessor = {
    host: {} as never,
    runtime,
    identity: config.identity,
    close: async () => {
      events.push("close");
    },
  };
  const foreignConfig = {
    ...config,
    identity: { ...config.identity, saveId: "save_02", worldId: "world_02" },
  };
  await assert.rejects(
    relaunchFarmhandCompanionPreviewForTest(predecessor, foreignConfig, dependencies(events)),
    /farmhand_preview_relaunch_identity_mismatch/,
  );
  assert.deepEqual(events, []);
  assert.deepEqual(
    uncertain().map((dispatch) => dispatch.requestId),
    ["request_recovery_01"],
  );
});

test("relaunch fails closed before recovery when the new launch is not receipt-backed", async () => {
  const events: string[] = [];
  const { runtime, uncertain } = gameRuntimeWithCoordinator(events);
  const predecessor = {
    host: {} as never,
    runtime,
    identity: config.identity,
    close: async () => {
      events.push("close");
    },
  };
  const bad = handle();
  const launch = { ...bad, initialFacts: [], close: () => events.push("close"), revoke: () => events.push("revoke") };
  await assert.rejects(
    relaunchFarmhandCompanionPreviewForTest(predecessor, config, dependencies(events, launch)),
    /receipt_backed_integration_launch_required/,
  );
  assert.deepEqual(
    uncertain().map((dispatch) => dispatch.requestId),
    ["request_recovery_01"],
    "a failed authoritative launch must never invoke recovery",
  );
  assert.deepEqual(events, ["launch", "revoke", "close"]);
});

test("relaunch rejects a new binding without the narrow receiptRecovery capability and closes it", async () => {
  const events: string[] = [];
  const { runtime, uncertain } = gameRuntimeWithCoordinator(events);
  const predecessor = {
    host: {} as never,
    runtime,
    identity: config.identity,
    close: async () => {
      events.push("close");
    },
  };
  const launch = { ...handle(), close: () => events.push("close"), revoke: () => events.push("revoke") };
  await assert.rejects(
    relaunchFarmhandCompanionPreviewForTest(predecessor, config, dependencies(events, launch)),
    /farmhand_preview_receipt_recovery_capability_unavailable/,
  );
  assert.deepEqual(
    uncertain().map((dispatch) => dispatch.requestId),
    ["request_recovery_01"],
    "no recovery may run without the validated capability",
  );
  assert.deepEqual(events, ["launch", "revoke", "close"]);
});

test("one explicit relaunch launches once, recovers the private coordinator once, and never reissues an action", async () => {
  const events: string[] = [];
  const { runtime, uncertain } = gameRuntimeWithCoordinator(events);
  const predecessor = {
    host: {} as never,
    runtime,
    identity: config.identity,
    close: async () => {
      events.push("close");
    },
  };
  assert.deepEqual(
    uncertain().map((dispatch) => dispatch.requestId),
    ["request_recovery_01"],
    "the predecessor coordinator must hold one uncertain dispatch",
  );
  const queries: Array<{ requestId: string; idempotencyKey: string }> = [];
  let actionExecuted = false;
  const base = handle();
  const connection = {
    scope: base.connection.scope,
    module: base.connection.module,
    state: base.connection.state,
    executionGate: base.connection.executionGate,
    execute: async () => {
      actionExecuted = true;
      throw new Error("action_replay_must_not_happen");
    },
  } as never;
  const launch = {
    ...base,
    connection,
    receiptRecovery: Object.freeze({
      scope: RECOVERY_IDENTITY,
      bindingIdentity: RECOVERY_IDENTITY,
      queryExecutionReceipt: async (query: { requestId: string; idempotencyKey: string }) => {
        queries.push(query);
        return {
          requestId: query.requestId,
          executionId: "execution_recovery_01",
          actionId: "till_soil",
          state: "succeeded" as const,
          reasonCode: "soil_tilled",
          revision: 2,
          evidence: { targetId: "soil_01" },
        };
      },
    }) satisfies ExactReceiptRecoveryPort,
  };
  const next = await relaunchFarmhandCompanionPreviewForTest(predecessor, config, dependencies(events, launch));
  assert.deepEqual(events, [
    "launch",
    "recover",
    "runtime",
    "bind-worker",
    "bind-stop",
    "bind-stop-system-notice",
    "bind-stop-companion-status",
    "initial-facts",
  ]);
  assert.deepEqual(queries, [{ requestId: "request_recovery_01", idempotencyKey: "idempotency_recovery_01" }]);
  assert.deepEqual(uncertain(), [], "the recovered receipt must be admitted through the private coordinator");
  assert.equal(actionExecuted, false, "relaunch must never reissue an action request");
  await next.close();
});

test("relaunch is single-flight; a concurrent explicit relaunch fails closed", async () => {
  const events: string[] = [];
  const { runtime } = gameRuntimeWithCoordinator(events);
  const predecessor = {
    host: {} as never,
    runtime,
    identity: config.identity,
    close: async () => {
      events.push("close");
    },
  };
  let releaseLaunch!: () => void;
  const gate = new Promise<void>((resolvePromise) => {
    releaseLaunch = resolvePromise;
  });
  let launchCount = 0;
  const deps = {
    launcher: {
      integrationId: "stardew",
      module: testModule,
      launch: async () => {
        launchCount++;
        await gate;
        return {
          ...handle(),
          receiptRecovery: Object.freeze({
            scope: RECOVERY_IDENTITY,
            bindingIdentity: RECOVERY_IDENTITY,
            queryExecutionReceipt: async () => ({
              requestId: "request_recovery_01",
              executionId: "execution_recovery_01",
              actionId: "till_soil" as const,
              state: "succeeded" as const,
              reasonCode: "soil_tilled",
              revision: 2,
              evidence: { targetId: "soil_01" },
            }),
          }) satisfies ExactReceiptRecoveryPort,
        };
      },
    },
    presentationPort: () =>
      Object.freeze({
        state: Object.freeze({ snapshot: Object.freeze({ revision: 3 }) }),
        async presentCompanionText() {},
        async presentSystemNotice() {},
        pushCompanionStatus: () => true,
      }),
    createRuntime: async () => ({ session: { dispose: () => events.push("dispose") } }) as never,
    createLoop: () => ({ attachTurnObserver: () => events.push("bind-worker") }) as never,
    createHost: () =>
      ({
        attachVoiceStopper: () => events.push("bind-stop"),
        attachSystemNoticePresenter: () => events.push("bind-stop-system-notice"),
        attachCompanionStatusPresenter: () => events.push("bind-stop-companion-status"),
        acceptInitialFacts: () => events.push("initial-facts"),
        close: () => events.push("host-close"),
      }) as never,
  } as unknown as FarmhandCompanionPreviewDependencies;
  const first = relaunchFarmhandCompanionPreviewForTest(predecessor, config, deps);
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  await assert.rejects(
    relaunchFarmhandCompanionPreviewForTest(predecessor, config, deps),
    /farmhand_preview_relaunch_in_flight/,
  );
  releaseLaunch!();
  await first;
  assert.equal(launchCount, 1, "single-flight forbids a second launch while the first is in progress");
});

test("relaunch fails closed when the predecessor preview has closed", async () => {
  const events: string[] = [];
  const launch = handle();
  const preview = await startFarmhandCompanionPreviewForTest(config, dependencies(events, launch));
  await preview.close();
  await assert.rejects(
    relaunchFarmhandCompanionPreviewForTest(preview, config, dependencies(events, handle())),
    /farmhand_preview_relaunch_predecessor_closed/,
  );
  assert.deepEqual(
    events.filter((event) => event === "launch"),
    ["launch"],
    "a closed predecessor must never launch again",
  );
});

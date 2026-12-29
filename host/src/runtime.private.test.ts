import assert from "node:assert/strict";
import { access, mkdtemp, readdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { before } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  hasRuntimeEnvironmentFactsProvider,
  injectRuntimeEnvironmentFacts,
  renderRuntimeEnvironmentBlock,
  setRuntimeEnvironmentFacts,
} from "@cortexkit/pi-magic-context/memory";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { composeFactBrief } from "./fact-brief.js";
import type { GameConnection, StardewBridgeConnection } from "./game-connection.js";
import { createIntegrationActionCatalog, type GameIntegrationAdapter } from "./game-integration-adapter.js";
import { installStardewActionPolicyCatalogueForTest } from "./action-policy/action-policy.test-support.js";
import { createMaterializedGameCompanionRuntime } from "./game-runtime-fixed-tools.internal.js";
import { formatGameEnvironmentFacts } from "./game-world-vocabulary.js";
import { GAMEPLAY_SUBAGENT_MODEL_CONFIG } from "./gameplay-task-subagent.js";
import { DEFAULT_IDENTITY_PROFILE, identityProfileHash } from "./identity-profile.js";
import type { IntegrationLaunchHandle } from "./integration-launcher.js";
import type { KnowledgeBundle } from "./knowledge.js";
import { LocalStardewBridgeClient } from "./extensions/stardew/local-stardew-bridge.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import type { ActionRegistration, ExecutionReceipt, Scope, Snapshot } from "./extensions/stardew/bridge/protocol.js";
import { OBSERVATION_LOOK } from "./extensions/stardew/bridge/protocol.js";
import { actionRegistryRevision, type CompanionRunManifest } from "./run-manifest.js";
import {
  companionStatusTool,
  createCompanionRuntime,
  createCompanionStatusTool,
  createGameCompanionRuntime,
  DEFAULT_COMPANION_MODEL_CONFIG,
  identityKey,
  MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED,
  MAGIC_CONTEXT_HISTORIAN_ENABLED,
  MAGIC_CONTEXT_MEMORY_DOMAIN,
  MAGIC_CONTEXT_MEMORY_ENABLED,
  MAGIC_CONTEXT_RECALL_ENABLED,
  RUNTIME_PACKAGE_VERSIONS,
  resolveHostMagicContextEmbeddingConfig,
  resolveMagicContextExtensionEntry,
  resolveRuntimePaths,
} from "./runtime.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";
import { createStardewIntegrationLaunchHandleFromAuthenticatedBridge } from "./extensions/stardew/stardew-integration-launcher.js";
import {
  AUTHORED_CONTEXT_REGISTRY_SLOT_KEY,
  authoredContextCatalogFixture,
  readAuthoredContextRegistry,
} from "./test-support/authored-context-catalog.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";
import { PlayerPreferenceStore, playerPreferencePath } from "./settings/player-preference-store.js";

// The compiled test artifact is deliberately not a production artifact, so
// path-lock's default resolver rejects repository helpers. Every runtime
// bootstrap writes an identity profile through the durable path lock, so mint
// the build-only reclaimer capability once before any test runs.
installStardewActionPolicyCatalogueForTest();

before(async () => {
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
});

async function canonicalTemporaryRoot(): Promise<string> {
  const root = process.platform === "win32" ? process.env.LOCALAPPDATA : tmpdir();
  if (typeof root !== "string" || root.length === 0) throw new Error("test_local_app_data_unavailable");
  return realpath(root);
}

/**
 * The mounted names a case speaks about: everything except the session-archive class.
 *
 * Every Game runtime that loads Magic Context also mounts that session's own archive readers, so a case about the
 * adapter's tools would otherwise have to restate them. Their reach is asserted where it belongs - by property, in
 * `tool-surface.private.test.ts` - so filtering them here keeps this file's lists about the adapter they describe.
 */
function mountedGameToolNames(runtime: Awaited<ReturnType<typeof createCompanionRuntime>>): readonly string[] {
  return runtime.session.agent.state.tools
    .map((tool) => tool.name)
    .filter((name) => runtime.toolSurface.classOf[name] !== "session_inspection")
    .sort();
}

const identity = Object.freeze({
  playerId: "player_01",
  saveId: "save_01",
  worldId: "world_01",
  companionId: "companion_01",
});

const BRIDGE_SCOPE: Scope = Object.freeze({
  integrationId: "stardew",
  saveId: identity.saveId,
  worldId: identity.worldId,
  playerId: identity.playerId,
  companionId: identity.companionId,
});
const BRIDGE_TOKEN = "runtime_suite_bridge_token_0123456789";
const BRIDGE_GENERATION = "runtime_suite_generation_01";
const BRIDGE_CATALOG_REVISION = 1;
const BRIDGE_POLICY_IDENTITY = Object.freeze({
  value: "0123456789abcdef0123456789abcdef",
  capabilityRevision: 1,
});

/** The Mod always publishes at least one registration; hello_ack rejects an empty catalog. */
const MINIMAL_REGISTRATIONS: readonly ActionRegistration[] = Object.freeze([
  Object.freeze({
    actionId: "move_to_tile",
    familyId: "movement_navigation",
    identityVersion: 1,
    lifecycle: "published" as const,
    kind: "execution" as const,
  }),
]);

type StardewFixtureState = {
  sessionId: string;
  capabilities: string[];
  /** Defaults to every capability that carries a published execution registration. */
  enabledActionIds?: readonly string[];
  catalogRegistrations: readonly ActionRegistration[];
  snapshot: Snapshot;
  latestReceipt?: ExecutionReceipt | null;
  latestReasonCode?: string | null;
};

type ScriptedStardewMod = Readonly<{
  connection: StardewBridgeConnection;
  state: StardewFixtureState;
  setExecute(handler: (request: any) => Promise<ExecutionReceipt>): void;
  /** Publish a durable receipt the Mod mints outside an execute response. */
  publishReceipt(receipt: ExecutionReceipt): Promise<void>;
  revoke(reasonCode: string): void;
}>;

function bridgeFrame(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.allocUnsafe(4);
  header.writeInt32LE(payload.byteLength, 0);
  return Buffer.concat([header, payload]);
}

async function bridgeUntil(condition: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (condition()) return;
    await delay(5);
  }
  throw new Error(message);
}

/** The world projection every fixture shares; only the fields a case asserts vary. */
function fixtureSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    revision: 1,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 1, y: 2 },
    stamina: 100,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    exhausted: false,
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    activeExecution: null,
    ...overrides,
  } as Snapshot;
}

/**
 * The Stardew adapter reaches identity/scope/state/status/tool surfaces only
 * through the exact connection an authenticated launch minted, so a caller-built
 * object or a GameConnectionTestClient dies with
 * `stardew_connection_not_authenticated_or_not_live` before any assertion runs.
 * This harness stands up the narrow Mod side of the named pipe, drives the real
 * LocalStardewBridgeClient handshake, and mints the connection through the same
 * launch production runtime-core consumes (the pattern local-stardew-bridge-
 * attestation.test.ts and gameplay-task-subagent.private.test.ts use).
 */
async function withAuthenticatedStardew(
  initial: StardewFixtureState,
  operation: (mod: ScriptedStardewMod) => Promise<void>,
  options: Readonly<{
    knowledge?: KnowledgeBundle;
    gameVersion?: string;
    continuityId?: string;
  }> = {},
): Promise<void> {
  const state = initial;
  const enabledActionIds =
    state.enabledActionIds ??
    state.capabilities.filter((capability) =>
      state.catalogRegistrations.some(
        (registration) => registration.actionId === capability && registration.kind === "execution",
      ),
    );
  const pipeName = `gamebuddy_runtime_suite_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  let socket: Socket | undefined;
  let executeHandler: (request: any) => Promise<ExecutionReceipt> = async (request) => ({
    requestId: request.requestId,
    executionId: "execution_01",
    actionId: request.action,
    state: "accepted",
    reasonCode: "accepted",
    revision: request.expectedRevision,
    evidence: null,
    origin: { kind: "programme", programId: "plan_runtime_01", nodeId: "n01" },
  });
  const write = (value: unknown): void => {
    socket?.write(bridgeFrame(value));
  };
  const snapshotPayload = () => ({
    ...state.snapshot,
    capabilities: [...state.capabilities],
    catalogRevision: BRIDGE_CATALOG_REVISION,
    enabledActionIds: [...enabledActionIds],
    presentationLocale: "en-US",
  });
  const respond = async (request: any): Promise<void> => {
    if (request.type === "hello") {
      write({
        ...request,
        messageId: "mod_hello",
        type: "hello_ack",
        payload: {
          sessionId: state.sessionId,
          capabilities: [...state.capabilities],
          catalogRevision: BRIDGE_CATALOG_REVISION,
          policyIdentity: BRIDGE_POLICY_IDENTITY,
          enabledActionIds: [...enabledActionIds],
          presentationLocale: "en-US",
          registrations: [...state.catalogRegistrations],
          runtimeRole: "farmhand_client",
          launchGeneration: BRIDGE_GENERATION,
        },
      });
      if (state.latestReceipt !== undefined && state.latestReceipt !== null)
        write({
          protocolVersion: 1,
          messageId: "mod_initial_receipt",
          correlationId: "mod_initial_receipt",
          timestampMs: Date.now(),
          scope: BRIDGE_SCOPE,
          type: "execution_receipt",
          payload: state.latestReceipt,
        });
      return;
    }
    if (request.type === "observe_request") {
      write({ ...request, messageId: "mod_snapshot", type: "snapshot", payload: snapshotPayload() });
      return;
    }
    if (request.type === "execution_request") {
      const receipt = await executeHandler(request.payload);
      state.latestReceipt = receipt;
      write({ ...request, messageId: "mod_execution_receipt", type: "execution_receipt", payload: receipt });
      return;
    }
    if (request.type === "cancel_request") {
      write({
        ...request,
        messageId: "mod_cancel_receipt",
        type: "execution_receipt",
        payload: {
          requestId: request.payload.requestId,
          executionId: request.payload.executionId,
          actionId: "cancel_active_execution",
          state: "cancelled",
          reasonCode: request.payload.reasonCode,
          revision: state.snapshot.revision,
          evidence: null,
          origin: { kind: "programme", programId: "plan_fixture_01", nodeId: "n01" } as const,
        },
      });
      return;
    }
    write({ ...request, messageId: "mod_error", type: "error", payload: { reasonCode: "unexpected_request" } });
  };
  const server: Server = createServer((peer) => {
    socket = peer;
    peer.once("close", () => {
      if (socket === peer) socket = undefined;
    });
    let buffer = Buffer.alloc(0);
    peer.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.byteLength >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.byteLength < 4 + length) return;
        const request = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8"));
        buffer = buffer.subarray(4 + length);
        void respond(request);
      }
    });
  });
  await new Promise<void>((resolve, reject) =>
    server.listen(`\\\\.\\pipe\\${pipeName}`, () => resolve()).once("error", reject),
  );
  let launch: IntegrationLaunchHandle | undefined;
  try {
    const client = await LocalStardewBridgeClient.connectFarmhand(
      BRIDGE_SCOPE,
      pipeName,
      BRIDGE_TOKEN,
      BRIDGE_GENERATION,
      Date.now() + 5_000,
      STARDEW_GAME_INTEGRATION_ADAPTER,
      options.knowledge,
      options.gameVersion,
    );
    launch = await createStardewIntegrationLaunchHandleFromAuthenticatedBridge(
      client,
      Object.freeze({
        playerId: BRIDGE_SCOPE.playerId,
        companionId: BRIDGE_SCOPE.companionId,
        continuityId: options.continuityId ?? "continuity_runtime_suite",
        saveId: BRIDGE_SCOPE.saveId,
        worldId: BRIDGE_SCOPE.worldId,
      }),
      {
        module: STARDEW_GAME_INTEGRATION_ADAPTER,
        ...(options.knowledge === undefined ? {} : { knowledge: options.knowledge }),
        ...(options.gameVersion === undefined ? {} : { gameVersion: options.gameVersion }),
      },
    );
    const connection = launch.connection as StardewBridgeConnection;
    const mod: ScriptedStardewMod = Object.freeze({
      connection,
      state,
      setExecute: (handler) => {
        executeHandler = handler;
      },
      publishReceipt: async (receipt) => {
        state.latestReceipt = receipt;
        write({
          protocolVersion: 1,
          messageId: "mod_receipt",
          correlationId: "mod_receipt",
          timestampMs: Date.now(),
          scope: BRIDGE_SCOPE,
          type: "execution_receipt",
          payload: receipt,
        });
        await bridgeUntil(
          () => connection.state.latestReceipt?.executionId === receipt.executionId,
          "mod_receipt_not_admitted",
        );
      },
      revoke: (reasonCode) => launch!.revoke(reasonCode),
    });
    await operation(mod);
  } finally {
    launch?.close();
    socket?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("opaque identity keys partition contexts without display names", () => {
  const first = identityKey(identity);
  const second = identityKey({ ...identity, saveId: "save_02" });

  assert.match(first, /^[a-f0-9]{64}$/);
  assert.notEqual(first, second);
  assert.throws(() => identityKey({ ...identity, playerId: "Player One" }), /opaque identifier/);
});

test("runtime paths stay outside the repository workspace", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-phase0b-"));
  const paths = resolveRuntimePaths(identity, root);

  assert.equal(paths.root, root);
  assert.match(paths.runtimeCwd, /contexts/);
  assert.match(paths.agentDir, /pi-agent/);
  assert.match(paths.sessionDir, /sessions/);
});

test("continuity identity is stable across surfaces while legacy game identities stay scoped", () => {
  const chat = identityKey({
    playerId: identity.playerId,
    companionId: identity.companionId,
    continuityId: "continuity_01",
  });
  const game = identityKey({ ...identity, continuityId: "continuity_01" });
  assert.equal(chat, game);
  assert.notEqual(
    chat,
    identityKey({
      playerId: identity.playerId,
      companionId: identity.companionId,
      continuityId: "continuity_02",
    }),
  );
  assert.notEqual(identityKey(identity), identityKey({ ...identity, saveId: "save_02" }));
});

test("offline runtime exposes only its deterministic Companion status tool", async () => {
  const tool = companionStatusTool;
  const result = await tool.execute("test-call", {}, new AbortController().signal, () => {}, {} as never);

  const firstContent = result.content[0];
  assert.equal(firstContent?.type, "text");
  assert.match(firstContent?.type === "text" ? firstContent.text : "", /"connected":false/);
});

test("mounted Companion status reports live integration facts without inferring success", async () => {
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: ["equip_tool"],
      catalogRegistrations: [
        {
          actionId: "equip_tool",
          familyId: "body_tools",
          identityVersion: 1,
          lifecycle: "published" as const,
          kind: "execution" as const,
        },
      ],
      snapshot: fixtureSnapshot({
        revision: 9,
        capabilities: ["equip_tool"],
        enabledActionIds: ["equip_tool"],
      }),
      latestReceipt: {
        executionId: "execution_01",
        requestId: "request_01",
        actionId: "equip_tool",
        state: "accepted",
        reasonCode: "accepted",
        revision: 9,
        evidence: null,
        origin: { kind: "programme", programId: "plan_runtime_01", nodeId: "n01" },
      },
    },
    async (mod) => {
      const result = await createCompanionStatusTool(mod.connection).execute(
        "status",
        {},
        new AbortController().signal,
        () => {},
        {} as never,
      );
      assert.equal((result.details as { connected: boolean }).connected, true);
      assert.deepEqual((result.details as { capabilities: readonly string[] }).capabilities, ["equip_tool"]);
      assert.equal((result.details as { snapshotRevision: number }).snapshotRevision, 9);
      assert.equal((result.details as { latestReceiptState: string }).latestReceiptState, "accepted");
      assert.doesNotMatch(result.content[0]?.type === "text" ? result.content[0].text : "", /succeeded/);
    },
  );
});

test("runtime mounts a fake integration through the module port", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-fake-integration-runtime-"));
  const entries = [{ actionId: "activate_console" }];
  const registrations = [
    {
      actionId: "activate_console",
      familyId: "arcade_interaction",
      identityVersion: 1,
      lifecycle: "published" as const,
      kind: "execution" as const,
    },
  ];
  const catalog = createIntegrationActionCatalog(
    entries,
    (actionId, receipt) =>
      actionId === "activate_console" &&
      receipt.state === "succeeded" &&
      receipt.reasonCode === "console_activated" &&
      receipt.evidence?.postcondition === "active",
  );
  const activateConsole = defineTool({
    name: "arcade_activate_console",
    label: "Activate arcade console",
    description: "Fake action used only to validate the module seam.",
    parameters: Type.Object({
      consoleId: Type.String({ minLength: 1, maxLength: 32 }),
    }),
    execute: async (_toolCallId, params) => {
      // Model of execution-time admission (the real executeGameAction): the
      // mounted tool stays mounted when the capability leaves, and the call
      // returns a structured rejected receipt instead of the tool vanishing.
      if (!(integrationState as { capabilities: readonly string[] }).capabilities.includes("activate_console"))
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                outcome: "rejected",
                reasonCode: "capability_not_declared",
              }),
            },
          ],
          details: { receiptJson: "" },
        };
      return {
        content: [{ type: "text" as const, text: `activated:${params.consoleId}` }],
        details: {
          receiptJson: JSON.stringify({
            requestId: "request_01",
            executionId: "execution_01",
            state: "succeeded",
            reasonCode: "console_activated",
            revision: 1,
            evidence: { postcondition: "active" },
          }),
        },
      };
    },
  });
  const fake: GameIntegrationAdapter = {
    descriptor: Object.freeze({
      integrationId: "test-arcade",
      version: "fixture-v1",
      toolNamePrefix: "arcade_",
    }),
    actionCatalog: catalog,
    defaultPolicy: Object.freeze({
      policyVersion: 1 as const,
      deniedActions: [],
      deniedFamilies: [],
    }),
    parsePolicy: (value: unknown) => value as never,
    actorId: () => identity.playerId,
    assertIdentityBinding: (_connection, boundIdentity) => {
      if (boundIdentity.companionId !== identity.companionId) throw new Error("integration_identity_binding_mismatch");
    },
    worldScope: () => null,
    createToolSet: ({ dispatchAdmissionFactory }) => ({
      // Constant mount: the tool NAME set must not change with live
      // capability snapshots (that would bust the provider prefix cache).
      // Per-action admission is modeled inside execute above.
      observation: [],
      actions: dispatchAdmissionFactory !== undefined ? [activateConsole] : [],
      knowledge: [],
    }),
    knowledgeMetadata: () => ({
      mounted: false,
      gameVersion: null,
      bundleVersion: null,
    }),
    status: (connection) => ({
      connected: true,
      capabilities: (connection.state as { capabilities: readonly string[] }).capabilities,
      capabilityRevision: 1,
      snapshotRevision: 1,
      latestReceiptState: null,
      latestReasonCode: null,
    }),
    readState: (connection) => ({
      connected: true,
      sessionId: "arcade_session_01",
      capabilities: (connection.state as { capabilities: readonly string[] }).capabilities,
      registrations,
      capabilityRevision: 1,
      snapshotRevision: 1,
      presentationLocale: "en-US",
      activeExecution: null,
      latestReceipt: null,
      latestReasonCode: null,
    }),
    cancelExecution: () => "not_supported",
    parseReceipt: () => null,
    actionIdForToolName: (toolName) => (toolName === "arcade_activate_console" ? "activate_console" : null),
    isCancellationTool: () => false,
  };
  const integrationState = { capabilities: ["activate_console"], registrations };
  const integration = {
    scope: { integrationId: "test-arcade" },
    executionGate: { executable: true },
    module: fake,
    state: integrationState,
  } as never;
  const runtime = await createCompanionRuntime(identity, root, integration);
  try {
    assert.deepEqual(mountedGameToolNames(runtime), ["arcade_activate_console", "companion_status"]);
    const manifest = JSON.parse(await readFile(runtime.paths.runManifestPath, "utf8")) as CompanionRunManifest;
    assert.equal(manifest.actionRegistryRevision, actionRegistryRevision(registrations));
    assert.doesNotMatch(JSON.stringify(manifest.mountedTools), /stardew_/);

    // A live capability loss no longer withdraws the mounted surface: the
    // tool NAME set stays constant so the provider prefix cache survives
    // snapshot churn. Admission moves to execution time, which rejects the
    // call with a structured receipt instead of hiding the tool.
    integrationState.capabilities = [];
    assert.deepEqual(mountedGameToolNames(runtime), ["arcade_activate_console", "companion_status"]);
    const withdrawn = runtime.session.agent.state.tools.find((tool) => tool.name === "arcade_activate_console");
    assert.ok(withdrawn);
    const withdrawnResult = await withdrawn.execute(
      "withdrawal_check",
      { consoleId: "console_02" },
      new AbortController().signal,
      () => undefined,
    );
    assert.match(
      withdrawnResult.content[0]?.type === "text" ? withdrawnResult.content[0].text : "",
      /capability_not_declared/,
    );
  } finally {
    runtime.session.dispose();
  }
});
// The mismatched-save fixture can no longer be built directly: the
// authenticated launch refuses a scope that disagrees with its own identity
// before the adapter is reached (stardew_bridge_identity_scope_mismatch), and a
// hand-built connection is rejected by the authentication gate. The
// runtime-construction layer still enforces the same binding, so the case mints
// a live connection for save_01 and mounts it under a save_02 runtime: the
// adapter's assertIdentityBinding must refuse it.
test("runtime rejects a mounted integration whose save identity does not match", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-phase3-scope-"));
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: [],
      catalogRegistrations: MINIMAL_REGISTRATIONS,
      snapshot: fixtureSnapshot(),
    },
    async (mod) => {
      await assert.rejects(
        () => createCompanionRuntime({ ...identity, saveId: "save_02" }, root, mod.connection),
        /integration_identity_binding_mismatch/,
      );
    },
  );
});

test("generic runtime keeps an explicit game surface when the Host construction zone supplies it", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-game-surface-runtime-"));
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: [],
      catalogRegistrations: MINIMAL_REGISTRATIONS,
      snapshot: fixtureSnapshot(),
    },
    async (mod) => {
      const runtime = await createCompanionRuntime(
        { ...identity, continuityId: "continuity_01" },
        root,
        mod.connection,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        "game_surface_01",
        undefined,
        "game",
      );
      try {
        assert.doesNotMatch(runtime.session.systemPrompt, /companion_text/);
        assert.doesNotMatch(runtime.session.systemPrompt, /private/);
        assert.match(runtime.session.systemPrompt, /\[Character: GameBuddy Companion\]/);
        assert.equal(
          runtime.session.agent.state.tools.some(
            (tool) => tool.name === "companion_text" || tool.name === "companion_speak",
          ),
          false,
        );
        assert.equal(runtime.paths.surfaceSessionId, "game_surface_01");
      } finally {
        runtime.session.dispose();
      }
    },
  );
});

test("a Game runtime registers no environment-facts provider: the facts reach the turn once, in <world-state>", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-game-environment-facts-"));
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: [],
      catalogRegistrations: MINIMAL_REGISTRATIONS,
      snapshot: fixtureSnapshot(),
    },
    async (mod) => {
      // The state before this mount must be known: the vendored registration is one process-global, and a dozen other
      // cases in this file mount a Game runtime.
      setRuntimeEnvironmentFacts(undefined);
      const runtime = await createCompanionRuntime(
        { ...identity, continuityId: "continuity_game_environment_facts_01" },
        root,
        mod.connection,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        "game_environment_facts_01",
        undefined,
        "game",
      );
      try {
        // 1. THE DECISION: the mount registered nothing, so the transform's own guard (`hasRuntimeEnvironmentFactsProvider`)
        //    is false and there is no block to inject. Before this unit the Game mount registered a provider here and the
        //    transform wrote the same facts a second time into the oldest player message.
        assert.equal(
          hasRuntimeEnvironmentFactsProvider(),
          false,
          "a Game runtime registered an environment-facts provider: the facts it renders are already this turn's <world-state>",
        );
        assert.equal(renderRuntimeEnvironmentBlock(), undefined, "there is no block for the transform to inject");

        // 2. AND THE COVERAGE IS UNTOUCHED: the whole environment line the block used to carry is inside the <world-state>
        //    of the turn the model reads, composed by the same function, over the world the Mod actually served.
        const observe = mod.connection.observe;
        assert.ok(observe !== undefined, "the fixture bridge answers an observation request");
        const world = await observe.call(mod.connection, OBSERVATION_LOOK.full, "model");
        const brief = composeFactBrief({
          inputs: [],
          snapshot: Object.freeze({
            snapshot: world,
            revision: world.revision,
            ageTurns: 0,
            ageMs: 0,
            contentAgeMs: 0,
          }),
          events: [],
          locale: "zh-CN",
        });
        const worldState = /<world-state>\n([\s\S]*?)\n<\/world-state>/.exec(brief);
        assert.ok(worldState !== null, `the turn opens with a <world-state> block: ${brief}`);
        const environment = formatGameEnvironmentFacts(world, true);
        assert.notEqual(environment, "", "the fixture world renders an environment line at all");
        assert.ok(
          worldState[1]!.includes(environment),
          `the environment line is not inside <world-state>, so dropping the block lost it: ${environment}`,
        );

        // 3. WHAT THE SECOND COPY COST, measured from a provider that renders the same line, and the control that makes
        //    the zero above a measurement: with a provider registered the pass does reach the first player turn.
        const zh = (world.presentationLocale ?? "").toLowerCase().startsWith("zh");
        setRuntimeEnvironmentFacts(() => formatGameEnvironmentFacts(world, zh));
        const block = renderRuntimeEnvironmentBlock();
        assert.ok(block !== undefined, "the control: a registered provider renders a block");
        assert.equal(
          block.split("\n")[1],
          formatGameEnvironmentFacts(world, zh),
          "the block's text is the same environment line <world-state> carries, in this run's own locale",
        );
        const turn = () => ({ info: { role: "user" as const }, parts: [{ type: "text", text: "早。" }] });
        const withBlock = turn();
        assert.equal(injectRuntimeEnvironmentFacts([withBlock]), 1, "the control: the pass reaches the turn");
        setRuntimeEnvironmentFacts(undefined);
        const withoutBlock = turn();
        assert.equal(injectRuntimeEnvironmentFacts([withoutBlock]), 0, "after the removal the pass modifies nothing");
        assert.equal(withoutBlock.parts[0]!.text, "早。", "the player's own turn is byte-for-byte what it was");
        const cost = withBlock.parts[0]!.text.length - withoutBlock.parts[0]!.text.length;
        assert.equal(cost, block.length + 2, "the block plus the separator is the whole cost of a second copy");
        process.stderr.write(
          `[runtime-environment] one Game turn: ${String(withBlock.parts[0]!.text.length)} chars with the block, ` +
            `${String(withoutBlock.parts[0]!.text.length)} without -> ${String(cost)} chars saved ` +
            `(${String(block.length)} block + 2 separator; ${String(Buffer.byteLength(block, "utf8"))} B block)\n`,
        );
      } finally {
        setRuntimeEnvironmentFacts(undefined);
        runtime.session.dispose();
      }
    },
  );
});

test("Chat surface never creates a gameplay subagent even when enabled with integration and model config", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-chat-no-gameplay-subagent-"));
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: [],
      catalogRegistrations: MINIMAL_REGISTRATIONS,
      snapshot: fixtureSnapshot(),
    },
    async (mod) => {
      // A Chat surface is a Tavern continuity like any other: the preset binding it composes at construction is
      // player-scoped, and `resolveTavernPaths` refuses an identity with no `continuityId` rather than guessing one.
      const runtime = await createCompanionRuntime(
        { ...identity, continuityId: "continuity_chat_subagent_01" },
        root,
        mod.connection,
        GAMEPLAY_SUBAGENT_MODEL_CONFIG,
        undefined,
        undefined,
        true,
        undefined,
        "chat_surface_subagent_01",
        undefined,
        "chat",
      );
      try {
        assert.equal(runtime.gameplaySubagent, undefined);
        assert.deepEqual(runtime.session.agent.state.tools, []);
      } finally {
        runtime.session.dispose();
      }
    },
  );
});

test("Chat surface runtime is a pure native-content dialogue surface with no mounted tools", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-chat-surface-runtime-"));
  const runtime = await createCompanionRuntime(
    { ...identity, continuityId: "continuity_chat_01" },
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "chat_surface_01",
    undefined,
    "chat",
  );
  try {
    assert.doesNotMatch(runtime.session.systemPrompt, /companion_text/);
    assert.doesNotMatch(runtime.session.systemPrompt, /private/);
    assert.match(runtime.session.systemPrompt, /\[Character: GameBuddy Companion\]/);
    assert.deepEqual(runtime.session.agent.state.tools, []);
    assert.equal(runtime.paths.surfaceSessionId, "chat_surface_01");
  } finally {
    runtime.session.dispose();
  }
});

test("public Game runtime cannot mount Body Program tools while the internal materialized path mounts exactly its frozen closure set", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-fixed-tools-"));
  const registrations = [
    {
      actionId: "activate_console",
      familyId: "arcade",
      identityVersion: 1,
      lifecycle: "published" as const,
      kind: "execution" as const,
    },
  ];
  const policy = Object.freeze({ policyVersion: 1 as const, deniedActions: [], deniedFamilies: [] });
  const fixedTools = Object.freeze(
    ["stardew_plan_work", "stardew_action_program_status", "stardew_action_program_events"].map((name) =>
      Object.freeze(
        defineTool({
          name,
          label: name,
          description: name,
          parameters: Type.Object({}),
          execute: async () => ({ content: [], details: {} }),
        }),
      ),
    ),
  );
  const connection = {
    scope: Object.freeze({ integrationId: "test-arcade" }),
    executionGate: { executable: true },
    state: Object.freeze({}),
    module: {
      descriptor: Object.freeze({ integrationId: "test-arcade", version: "fixture-v1", toolNamePrefix: "arcade_" }),
      actionCatalog: createIntegrationActionCatalog([{ actionId: "activate_console" }]),
      defaultPolicy: policy,
      parsePolicy: (value: unknown) => value as typeof policy,
      actorId: () => identity.playerId,
      assertIdentityBinding: () => undefined,
      worldScope: () => null,
      createToolSet: () => ({ observation: [], actions: [], knowledge: [] }),
      knowledgeMetadata: () => ({ mounted: false, gameVersion: null, bundleVersion: null }),
      status: () => ({
        connected: true,
        capabilities: [],
        capabilityRevision: 1,
        snapshotRevision: 1,
        latestReceiptState: null,
        latestReasonCode: null,
      }),
      readState: () => ({
        connected: true,
        sessionId: "session_01",
        capabilities: [],
        registrations,
        capabilityRevision: 1,
        snapshotRevision: 1,
        activeExecution: null,
        latestReceipt: null,
        latestReasonCode: null,
      }),
      cancelExecution: () => "not_supported",
      parseReceipt: () => null,
      actionIdForToolName: () => null,
      isCancellationTool: () => false,
    },
  } as unknown as GameConnection;
  const publicRuntime = await createGameCompanionRuntime(
    identity,
    join(root, "public"),
    connection,
    "game_public_01",
    undefined,
    undefined,
    {
      gameplaySubagentEnabled: false,
      disableMagicContextMemory: true,
      hostBindingFactory: () => undefined,
    },
  );
  const materializedRuntime = await createMaterializedGameCompanionRuntime(
    identity,
    join(root, "internal"),
    connection,
    "game_internal_01",
    undefined,
    undefined,
    {
      gameplaySubagentEnabled: false,
      disableMagicContextMemory: true,
      hostBindingFactory: () => undefined,
    },
    Object.freeze({ fixedTools, resolvedPolicy: policy }),
  );
  try {
    assert.deepEqual(publicRuntime.session.agent.state.tools.map((tool) => tool.name).sort(), ["companion_status"]);
    assert.deepEqual(
      materializedRuntime.session.agent.state.tools.map((tool) => tool.name).sort(),
      ["companion_status", ...fixedTools.map((tool) => tool.name)].sort(),
    );
    assert.deepEqual(
      fixedTools.map((tool) => tool.name),
      ["stardew_plan_work", "stardew_action_program_status", "stardew_action_program_events"],
    );
  } finally {
    publicRuntime.session.dispose();
    materializedRuntime.session.dispose();
  }
});

test("a Game surface that declares the plan action surface mounts no per-action tool, and a surface without it keeps them", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-plan-surface-actions-"));
  const tool = (name: string) =>
    Object.freeze(
      defineTool({
        name,
        label: name,
        description: name,
        parameters: Type.Object({}),
        execute: async () => ({ content: [], details: {} }),
      }),
    );
  const policy = Object.freeze({ policyVersion: 1 as const, deniedActions: [], deniedFamilies: [] });
  // THE PLAN VOCABULARY IS READ FROM THIS FIELD, and only a registration with a DESCRIPTOR is one the plan can carry: the interface's
  // `readState().registrations` is narrower and has no argument contract, so an action published only there keeps its own tool and
  // nothing about the plan form is exercised.
  const planRegistration = Object.freeze({
    actionId: "activate_console",
    familyId: "arcade",
    identityVersion: 1,
    lifecycle: "published" as const,
    kind: "execution" as const,
    descriptor: { arguments: [] },
  });
  const connection = {
    scope: Object.freeze({ integrationId: "test-arcade" }),
    executionGate: { executable: true },
    state: Object.freeze({ catalogRegistrations: Object.freeze([planRegistration]) }),
    module: {
      descriptor: Object.freeze({ integrationId: "test-arcade", version: "fixture-v1", toolNamePrefix: "arcade_" }),
      actionCatalog: createIntegrationActionCatalog([{ actionId: "activate_console" }]),
      defaultPolicy: policy,
      parsePolicy: (value: unknown) => value as typeof policy,
      actorId: () => identity.playerId,
      assertIdentityBinding: () => undefined,
      worldScope: () => null,
      // `arcade_activate_console` is the adapter's own action tool; `arcade_stop_console` deliberately is not an
      // action (the real surface's `stardew_stop_action` has the same standing), so it is not the plan tool's to
      // replace.
      createToolSet: () => ({
        observation: [tool("arcade_observe")],
        actions: [tool("arcade_activate_console"), tool("arcade_stop_console")],
        knowledge: [],
      }),
      knowledgeMetadata: () => ({ mounted: false, gameVersion: null, bundleVersion: null }),
      status: () => ({
        connected: true,
        capabilities: ["activate_console"],
        capabilityRevision: 1,
        snapshotRevision: 1,
        latestReceiptState: null,
        latestReasonCode: null,
      }),
      readState: () => ({
        connected: true,
        sessionId: "session_01",
        capabilities: ["activate_console"],
        registrations: [
          {
            actionId: "activate_console",
            familyId: "arcade",
            identityVersion: 1,
            lifecycle: "published" as const,
            kind: "execution" as const,
          },
        ],
        capabilityRevision: 1,
        snapshotRevision: 1,
        activeExecution: null,
        latestReceipt: null,
        latestReasonCode: null,
      }),
      cancelExecution: () => "not_supported",
      parseReceipt: () => null,
      actionIdForToolName: (name: string) => (name === "arcade_activate_console" ? "activate_console" : null),
      // THE PLAN VOCABULARY IS THE ADAPTER'S ANSWER, not the mount's inference (`game-integration-adapter.ts`
      // `planActionIds`, answered for Stardew by `planActionsFromRegistrations`). This fixture answers it over the same
      // registration it publishes, so "the plan carries `activate_console`" is stated once and the mount's filter has
      // something to drop the flat tool for.
      planActionIds: (registrations: readonly { actionId: string }[]) => registrations.map((entry) => entry.actionId),
      isCancellationTool: () => false,
    },
  } as unknown as GameConnection;
  const options = {
    gameplaySubagentEnabled: false,
    disableMagicContextMemory: true as const,
    hostBindingFactory: () => undefined,
  };
  const flatRuntime = await createGameCompanionRuntime(
    identity,
    join(root, "flat"),
    connection,
    "game_flat_01",
    undefined,
    undefined,
    options,
  );
  const planRuntime = await createMaterializedGameCompanionRuntime(
    identity,
    join(root, "plan"),
    connection,
    "game_plan_01",
    undefined,
    undefined,
    options,
    Object.freeze({
      fixedTools: Object.freeze([tool("stardew_plan_work")]),
      planActionSurface: true as const,
      resolvedPolicy: policy,
    }),
  );
  try {
    const flat = flatRuntime.session.agent.state.tools.map((entry) => entry.name).sort();
    assert.deepEqual(
      flat,
      ["arcade_activate_console", "arcade_observe", "arcade_stop_console", "companion_status"].sort(),
    );
    const planned = planRuntime.session.agent.state.tools.map((entry) => entry.name).sort();
    // The declared plan action surface replaces exactly the tools the adapter publishes as actions, and nothing else:
    // the observation, the stop tool (which is not an action) and the fixed program tool all stay mounted.
    assert.deepEqual(
      planned,
      ["arcade_observe", "arcade_stop_console", "companion_status", "stardew_plan_work"].sort(),
    );
    assert.deepEqual(
      planned.filter((name) => connection.module.actionIdForToolName(name) !== null),
      [],
      "no mounted tool is a per-action tool",
    );
  } finally {
    flatRuntime.session.dispose();
    planRuntime.session.dispose();
  }
});

test("fixed Game tools fail closed unless frozen, unique, and non-colliding", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-fixed-tool-rejections-"));
  const tool = defineTool({
    name: "stardew_external_probe",
    label: "x",
    description: "x",
    parameters: Type.Object({}),
    execute: async () => ({ content: [], details: {} }),
  });
  const connection = {
    scope: { integrationId: "test-arcade" },
    executionGate: { executable: true },
    state: {},
    module: {
      descriptor: { integrationId: "test-arcade", version: "fixture-v1", toolNamePrefix: "arcade_" },
      actionCatalog: createIntegrationActionCatalog([]),
      defaultPolicy: { policyVersion: 1, deniedActions: [], deniedFamilies: [] },
      parsePolicy: (value: unknown) => value as never,
      actorId: () => identity.playerId,
      assertIdentityBinding: () => undefined,
      worldScope: () => null,
      createToolSet: () => ({ observation: [], actions: [], knowledge: [] }),
      knowledgeMetadata: () => ({ mounted: false, gameVersion: null, bundleVersion: null }),
      status: () => ({
        connected: true,
        capabilities: [],
        capabilityRevision: 1,
        snapshotRevision: 1,
        latestReceiptState: null,
        latestReasonCode: null,
      }),
      readState: () => ({
        connected: true,
        sessionId: "session_01",
        capabilities: [],
        registrations: [],
        capabilityRevision: 1,
        snapshotRevision: 1,
        activeExecution: null,
        latestReceipt: null,
        latestReasonCode: null,
      }),
      cancelExecution: () => "not_supported",
      parseReceipt: () => null,
      actionIdForToolName: () => null,
      isCancellationTool: () => false,
    },
  } as unknown as GameConnection;
  const options = {
    gameplaySubagentEnabled: false,
    disableMagicContextMemory: true as const,
    hostBindingFactory: () => undefined,
  };
  await assert.rejects(
    () =>
      createMaterializedGameCompanionRuntime(
        identity,
        join(root, "mutable"),
        connection,
        "game_mutable_01",
        undefined,
        undefined,
        options,
        { fixedTools: [tool], resolvedPolicy: connection.module.defaultPolicy },
      ),
    /fixed_runtime_tools_must_be_frozen/,
  );
  const duplicate = Object.freeze([Object.freeze(tool), Object.freeze({ ...tool })]);
  await assert.rejects(
    () =>
      createMaterializedGameCompanionRuntime(
        identity,
        join(root, "duplicate"),
        connection,
        "game_duplicate_01",
        undefined,
        undefined,
        options,
        { fixedTools: duplicate, resolvedPolicy: connection.module.defaultPolicy },
      ),
    /fixed_runtime_tool_name_collision/,
  );
  const collision = Object.freeze([
    Object.freeze(
      defineTool({
        name: "companion_status",
        label: "x",
        description: "x",
        parameters: Type.Object({}),
        execute: async () => ({ content: [], details: {} }),
      }),
    ),
  ]);
  await assert.rejects(
    () =>
      createMaterializedGameCompanionRuntime(
        identity,
        join(root, "collision"),
        connection,
        "game_collision_01",
        undefined,
        undefined,
        options,
        { fixedTools: collision, resolvedPolicy: connection.module.defaultPolicy },
      ),
    /runtime_tool_name_collision/,
  );
});

test("formal Preview Game composition does not load Magic Context", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-preview-no-magic-context-"));
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: [],
      catalogRegistrations: MINIMAL_REGISTRATIONS,
      snapshot: fixtureSnapshot(),
    },
    async (mod) => {
      const runtime = await createGameCompanionRuntime(
        identity,
        root,
        mod.connection,
        "preview_session_01",
        undefined,
        undefined,
        {
          modelConfig: DEFAULT_COMPANION_MODEL_CONFIG,
          gameplaySubagentEnabled: false,
          disableMagicContextMemory: true,
          hostBindingFactory: () => undefined,
        },
      );
      try {
        assert.deepEqual(
          runtime.extensions.filter((extension) => !extension.startsWith("<inline:")),
          [],
          "the formal Preview composition loads no extension path, Magic Context least of all",
        );
        await assert.rejects(
          access(join(runtime.paths.runtimeCwd, ".cortexkit", "magic-context.jsonc")),
          (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT",
        );
        const manifest = JSON.parse(await readFile(runtime.paths.runManifestPath, "utf8")) as CompanionRunManifest;
        assert.equal(manifest.featureFlags.magicContextMemoryEnabled, false);
        assert.equal(
          typeof runtime.recoverStardewExecutionReceipts,
          "function",
          "the game runtime must expose the explicit relaunch-only recovery closure",
        );
      } finally {
        runtime.session.dispose();
      }
    },
  );
});

test("a Game runtime attachment without a model configuration gets only the unknown placeholder model", async () => {
  // The materializer never constructs a Game runtime this way: it supplies the
  // player's own Game profile model to every Game runtime and refuses the whole
  // materialization when the store cannot yield one. This case states exactly
  // why, so that a silent regression to a model-less Game surface cannot hide:
  // the embedded runtime substitutes its `unknown` placeholder model — no
  // provider, no context window, no tokens — keeps the thinking level at `off`,
  // records nulls in the durable run manifest, and writes no provider entry.
  // `allowModelNetwork` is exactly `modelConfig !== undefined`, and the provider
  // entry is merged under that same condition, so a missing `models.json` is
  // the observable proof that provider networking stays off. A model
  // configuration is therefore not an enhancement of a Game session: without
  // one the session exists but can never reach a provider.
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-game-model-configuration-"));
  const registrations = [
    {
      actionId: "activate_console",
      familyId: "arcade",
      identityVersion: 1,
      lifecycle: "published" as const,
      kind: "execution" as const,
    },
  ];
  const policy = Object.freeze({
    policyVersion: 1 as const,
    deniedActions: [],
    deniedFamilies: [],
  });
  const connection = {
    scope: Object.freeze({ integrationId: "test-arcade" }),
    executionGate: { executable: true },
    state: Object.freeze({}),
    module: {
      descriptor: Object.freeze({
        integrationId: "test-arcade",
        version: "fixture-v1",
        toolNamePrefix: "arcade_",
      }),
      actionCatalog: createIntegrationActionCatalog([{ actionId: "activate_console" }]),
      defaultPolicy: policy,
      parsePolicy: (value: unknown) => value as typeof policy,
      actorId: () => identity.playerId,
      assertIdentityBinding: () => undefined,
      worldScope: () => null,
      createToolSet: () => ({ observation: [], actions: [], knowledge: [] }),
      knowledgeMetadata: () => ({
        mounted: false,
        gameVersion: null,
        bundleVersion: null,
      }),
      status: () => ({
        connected: true,
        capabilities: [],
        capabilityRevision: 1,
        snapshotRevision: 1,
        latestReceiptState: null,
        latestReasonCode: null,
      }),
      readState: () => ({
        connected: true,
        sessionId: "session_01",
        capabilities: [],
        registrations,
        capabilityRevision: 1,
        snapshotRevision: 1,
        activeExecution: null,
        latestReceipt: null,
        latestReasonCode: null,
      }),
      cancelExecution: () => "not_supported",
      parseReceipt: () => null,
      actionIdForToolName: () => null,
      isCancellationTool: () => false,
    },
  } as unknown as GameConnection;
  const attachmentFields = {
    gameplaySubagentEnabled: false,
    disableMagicContextMemory: true as const,
    hostBindingFactory: () => undefined,
  };
  const withoutModel = await createGameCompanionRuntime(
    identity,
    join(root, "absent"),
    connection,
    "game_model_absent_01",
    undefined,
    undefined,
    attachmentFields,
  );
  const withModel = await createGameCompanionRuntime(
    identity,
    join(root, "present"),
    connection,
    "game_model_present_01",
    undefined,
    undefined,
    { ...attachmentFields, modelConfig: DEFAULT_COMPANION_MODEL_CONFIG },
  );
  try {
    assert.deepEqual(
      {
        provider: withoutModel.session.agent.state.model?.provider,
        id: withoutModel.session.agent.state.model?.id,
        contextWindow: withoutModel.session.agent.state.model?.contextWindow,
        maxTokens: withoutModel.session.agent.state.model?.maxTokens,
      },
      {
        provider: "unknown",
        id: "unknown",
        contextWindow: 0,
        maxTokens: 0,
      },
    );
    assert.equal(withoutModel.session.agent.state.thinkingLevel, "off");
    const absentManifest = JSON.parse(
      await readFile(withoutModel.paths.runManifestPath, "utf8"),
    ) as CompanionRunManifest;
    assert.deepEqual(absentManifest.model, {
      provider: null,
      modelId: null,
      thinkingLevel: null,
    });
    // No provider entry, therefore `allowModelNetwork: false`.
    await assert.rejects(
      access(join(withoutModel.paths.agentDir, "models.json")),
      (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT",
    );

    assert.equal(withModel.session.agent.state.model?.provider, DEFAULT_COMPANION_MODEL_CONFIG.provider);
    assert.equal(withModel.session.agent.state.model?.id, DEFAULT_COMPANION_MODEL_CONFIG.modelId);
    assert.equal(withModel.session.agent.state.thinkingLevel, DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel);
    const presentManifest = JSON.parse(await readFile(withModel.paths.runManifestPath, "utf8")) as CompanionRunManifest;
    assert.deepEqual(presentManifest.model, DEFAULT_COMPANION_MODEL_CONFIG);
    assert.match(await readFile(join(withModel.paths.agentDir, "models.json"), "utf8"), /cpa-oai/);
  } finally {
    withoutModel.session.dispose();
    withModel.session.dispose();
  }
});

// The "connection without a launcher execution gate" fixture is unreachable
// through the authenticated launch: the launch mints the gate as executable and
// the adapter refuses any connection whose gate is absent or revoked before a
// tool set is built. The fail-closed guard moved to invocation time
// (gateIntegrationTool), so the case mounts with the live gate and then revokes
// it: the mounted action closure must refuse rather than trust itself.
test("Stardew action tools fail closed when the launcher execution gate is revoked", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-runtime-no-execution-gate-"));
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: ["equip_tool"],
      catalogRegistrations: [
        {
          actionId: "equip_tool",
          familyId: "body_tools",
          identityVersion: 1,
          lifecycle: "published" as const,
          kind: "execution" as const,
        },
      ],
      snapshot: fixtureSnapshot({
        capabilities: ["equip_tool"],
        enabledActionIds: ["equip_tool"],
      }),
    },
    async (mod) => {
      const runtime = await createCompanionRuntime(identity, root, mod.connection);
      try {
        const equip = runtime.session.agent.state.tools.find((tool) => tool.name === "stardew_equip_tool");
        assert.ok(equip, "the action tool mounts while the launcher gate is live");
        assert.equal(
          runtime.session.agent.state.tools.some((tool) => tool.name === "stardew_observe"),
          true,
        );
        // A revoked launcher gate is never a legacy admission path.
        mod.revoke("execution_gate_revoked");
        await assert.rejects(
          () => equip.execute("gate-revoked", {}, new AbortController().signal),
          /integration_not_ready/,
        );
      } finally {
        runtime.session.dispose();
      }
    },
  );
});

test("runtime composes a ledger admission before mounting and executing a live Stardew action", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-runtime-admission-"));
  let executeWrites = 0;
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: ["equip_tool", "cancel_active_execution"],
      enabledActionIds: ["equip_tool"],
      catalogRegistrations: [
        {
          actionId: "equip_tool",
          familyId: "body_tools",
          identityVersion: 1,
          lifecycle: "published" as const,
          kind: "execution" as const,
        },
      ],
      snapshot: fixtureSnapshot({
        capabilities: ["equip_tool", "cancel_active_execution"],
        enabledActionIds: ["equip_tool"],
      }),
    },
    async (mod) => {
      mod.setExecute(async (request) => {
        executeWrites++;
        return {
          requestId: request.requestId,
          executionId: "execution_equip_01",
          actionId: "equip_tool",
          state: "succeeded" as const,
          reasonCode: "tool_selected",
          revision: 1,
          evidence: { detail: "slot=1;before=none;expected=Axe;after=Axe" },
          origin: { kind: "programme", programId: "plan_runtime_01", nodeId: "n01" } as const,
        };
      });
      const runtime = await createCompanionRuntime(identity, root, mod.connection);
      try {
        const equip = runtime.session.agent.state.tools.find((tool) => tool.name === "stardew_equip_tool");
        assert.ok(equip);
        const result = await equip.execute(
          "runtime-admission-equip",
          {
            tool: "axe",
            requestId: "runtime_request_01",
            idempotencyKey: "runtime_key_01",
          },
          new AbortController().signal,
        );
        assert.equal(executeWrites, 1);
        assert.match(result.content[0]?.type === "text" ? result.content[0].text : "", /execution_equip_01/);
        assert.equal(
          runtime.session.agent.state.tools.some((tool) => tool.name === "stardew_cancel_active_execution"),
          false,
        );
      } finally {
        runtime.interruptIntegrationExecutions?.("runtime_test_end");
        runtime.session.dispose();
      }
    },
  );
});

test("runtime mounts the same Stardew tool names whatever the capability snapshot says", async () => {
  // THE INVARIANT: admission moved to execution time, so the mounted NAME SET no longer follows the live capability snapshot. The
  // population is the adapter's own answer for each snapshot, never a list written here - a hand-written surface is a second spelling
  // of the mount rule and rots the moment a block stops being registration-derived.
  const mountedFor = async (capabilities: readonly string[]) => {
    // Each mount needs its own root: the run manifest names the surface it wrote, so a second runtime over the same root is a
    // different manifest - `run_manifest_mismatch`, not a mounting difference.
    const mountRoot = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-phase3-tools-snapshot-"));
    let names: readonly string[] = [];
    await withAuthenticatedStardew(
      {
        sessionId: "session_01",
        capabilities: [...capabilities],
        catalogRegistrations: MINIMAL_REGISTRATIONS,
        snapshot: fixtureSnapshot(),
      },
      async (mod) => {
        const runtime = await createCompanionRuntime(identity, mountRoot, mod.connection);
        try {
          names = mountedGameToolNames(runtime);
        } finally {
          runtime.session.dispose();
        }
      },
    );
    return names;
  };

  const withNothing = await mountedFor([]);
  const withEverything = await mountedFor(["move_to_tile"]);

  assert.ok(withNothing.length > 0, "blocked: the adapter mounted nothing at all, so nothing was examined");
  assert.ok(
    withNothing.includes("companion_status"),
    `the Host's own status tool is always mounted: ${withNothing.join(",")}`,
  );
  assert.deepEqual(
    withEverything,
    withNothing,
    "a capability snapshot must not add or withdraw a mounted tool: admission happens at execution time",
  );
});

test("runtime composes the optional gameplay subagent but never mounts its delegation tool on a game session", async () => {
  const offlineRoot = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-gameplay-subagent-offline-"));
  const delegatedRoot = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-gameplay-subagent-enabled-"));
  const config = GAMEPLAY_SUBAGENT_MODEL_CONFIG;
  const offline = await createCompanionRuntime(identity, offlineRoot);
  try {
    assert.equal(
      offline.session.agent.state.tools.some((tool) => tool.name === "delegate_game_task"),
      false,
    );
  } finally {
    offline.session.dispose();
  }
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: [],
      catalogRegistrations: MINIMAL_REGISTRATIONS,
      snapshot: fixtureSnapshot(),
    },
    async (mod) => {
      const delegated = await createCompanionRuntime(
        identity,
        delegatedRoot,
        mod.connection,
        config,
        undefined,
        undefined,
        true,
      );
      try {
        assert.ok(delegated.gameplaySubagent);
        assert.deepEqual(delegated.gameplaySubagent.modelConfig, config);
        const manifest = JSON.parse(await readFile(delegated.paths.runManifestPath, "utf8"));
        assert.deepEqual(manifest.model, GAMEPLAY_SUBAGENT_MODEL_CONFIG);
        assert.deepEqual(manifest.gameplaySubagentModel, config);
        assert.equal(
          delegated.session.agent.state.tools.some((tool) => tool.name === "delegate_game_task"),
          false,
          "a runtime with a live game session attached never mounts the delegation channel",
        );
        assert.equal(
          delegated.session.agent.state.tools.some((tool) => tool.name === "companion_status"),
          true,
          "only the delegation channel is withheld",
        );
        assert.deepEqual(
          delegated.session.agent.state.tools
            .filter((tool) => tool.name.includes("speak") || tool.name.includes("text"))
            .map((tool) => tool.name),
          [],
        );
        delegated.gameplaySubagent?.cancel("test_cancel");
      } finally {
        delegated.gameplaySubagent?.dispose();
        delegated.session.dispose();
      }
    },
  );
});

test("gameplay subagent composition fails closed without a mounted game model config", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-gameplay-subagent-no-model-"));
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: [],
      catalogRegistrations: MINIMAL_REGISTRATIONS,
      snapshot: fixtureSnapshot(),
    },
    async (mod) => {
      await assert.rejects(
        () => createCompanionRuntime(identity, root, mod.connection, undefined, undefined, undefined, true),
        /gameplay_subagent_requires_model_and_integration/,
      );
    },
  );
});

test("runtime mounts Host-owned version-bound knowledge only when explicitly configured", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-phase3-knowledge-"));
  const bundle: KnowledgeBundle = {
    bundleVersion: 1,
    integrationId: "stardew",
    gameVersion: "1.6.15",
    rules: [
      {
        id: "move-v1",
        integrationId: "stardew",
        gameVersion: "1.6.15",
        capability: "move_to_tile",
        text: "Use a fresh actionable snapshot.",
      },
    ],
  };
  await withAuthenticatedStardew(
    {
      sessionId: "session_01",
      capabilities: ["move_to_tile"],
      catalogRegistrations: [
        {
          actionId: "move_to_tile",
          familyId: "movement_navigation",
          identityVersion: 1,
          lifecycle: "published" as const,
          kind: "execution" as const,
        },
      ],
      snapshot: fixtureSnapshot({
        capabilities: ["move_to_tile"],
        enabledActionIds: ["move_to_tile"],
      }),
    },
    async (mod) => {
      const runtime = await createCompanionRuntime(identity, root, mod.connection);
      try {
        assert.equal(
          runtime.session.agent.state.tools.filter((tool) => tool.name === "stardew_game_knowledge").length,
          1,
          "the version-bound knowledge mounts once, under its own tool name",
        );
      } finally {
        runtime.session.dispose();
      }
    },
    { knowledge: bundle, gameVersion: "1.6.15" },
  );
});

test("runtime resolves Magic Context from the Host-declared package dependency", () => {
  const entry = resolveMagicContextExtensionEntry();
  assert.match(entry, /@cortexkit[\\/]pi-magic-context[\\/]dist[\\/]index\.js$/);
  assert.doesNotMatch(entry, /(?:^|[\\/])vendor(?:[\\/]|$)/);
});

test("the recorded Magic Context runtime identity is the loaded artifact's own version", async () => {
  // The run manifest is provenance evidence, so it must never record an
  // identity no artifact carries. The package declares no `package.json`
  // subpath, so derive the package root from the exact entry the runtime loads
  // (`.../pi-magic-context/dist/index.js`, workspace-real or pnpm-linked) and
  // read its own version there.
  const entry = resolveMagicContextExtensionEntry();
  const packageRoot = join(dirname(entry), "..");
  const artifact = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
  assert.equal(artifact.name, "@cortexkit/pi-magic-context");
  assert.equal(RUNTIME_PACKAGE_VERSIONS.magicContext, artifact.version);
});

test("the loaded Magic Context extension and the Host's tavern entry share one authored-context registry", async () => {
  // The durable plan SELECTS the companion's world book - the always-on `lorebook_constant` and the
  // keyword-gated `lorebook_entry` rows the player's words matched (`tavern.sqlite`
  // `tavern_turn_context_plans` / `_volatile_sources`) - and the provider-bound `session_meta` must
  // carry what those entries rendered. It did not: `cached_m0_bytes` was
  // `<session-history></session-history>` and `cached_m1_bytes` the empty `session-history-since`
  // placeholder, for the constant entry as much as for the keyword-gated ones. The stop was the
  // published artifact: `build` runs `bun build` once per entry, so `gamebuddy-stable-context-source`
  // was inlined once for the Host's `./tavern` entry (publish + the per-turn volatile bind) and once
  // for the Pi extension entry (the reader whose result fills m[0]/m[1]) - the writer's map was
  // never the reader's map.
  //
  // MEASURED ONCE THE REGISTRY WAS SHARED (Chat live run `5d277c83309284ecbf780bb8`, generation
  // `g-mvd3inaf-27044-aecf54ddd9ba4baaa36545a9683bcdd9`): the turn's durable plan carried volatile
  // token count 85 and the keyword-gated rows `…_entry_3` / `…_entry_5` / `…_entry_6`, and the
  // provider-bound `session_meta.cached_m0_bytes` (1130 B) held `<gamebuddy-authored-context
  // version="v2" …>` including the `lorebook_constant` `gamebuddy-worldbook-default-companion`,
  // while `cached_m1_bytes` (1159 B) held `<gamebuddy-volatile-context …>` with those three
  // `<gamebuddy-volatile-source>` blocks.
  //
  // Magic Context keeps that registry on `globalThis` under `Symbol.for(…)`, the same cross-entry
  // channel it already uses for the embedded historian binding. This test loads BOTH published
  // entries in one process - two module copies, exactly the shape the defect needed - and requires
  // them to end up on ONE registry whose write the extension side reads.
  const extensionEntry = resolveMagicContextExtensionEntry();
  const tavernEntry = fileURLToPath(import.meta.resolve("@cortexkit/pi-magic-context/tavern"));
  const packageRoot = join(dirname(extensionEntry), "..");
  assert.equal(tavernEntry.startsWith(packageRoot), true);
  assert.notEqual(tavernEntry, extensionEntry);

  const extensionBundle = await readFile(extensionEntry, "utf8");
  const tavernBundle = await readFile(tavernEntry, "utf8");
  for (const bundle of [extensionBundle, tavernBundle]) {
    // One registry, named by the same `Symbol.for` key in both copies, with no module-local map
    // kept beside it: a second source of truth is how the two halves diverged in the first place.
    assert.equal(bundle.split(AUTHORED_CONTEXT_REGISTRY_SLOT_KEY).length - 1, 1);
    assert.doesNotMatch(bundle, /authoredRenderer = new Map/);
    assert.match(bundle, /materializations: authoredRenderer/);
  }
  // The extension entry carries the reader that renders m[0] and m[1]; the tavern entry is where
  // the Host publishes and applies the per-turn volatile bind, and it renders no prompt itself.
  assert.equal(extensionBundle.includes("__gamebuddyReadAuthoredVolatileMaterialization"), true);
  assert.equal(tavernBundle.includes("__gamebuddyReadAuthoredVolatileMaterialization"), false);

  await import(pathToFileURL(extensionEntry).href);
  const extensionRegistry = readAuthoredContextRegistry();
  assert.notEqual(extensionRegistry, undefined);
  // The tavern bundle is a separate bundle with its own copy of the module: it must adopt the
  // extension's registry, not create a second one.
  await import(pathToFileURL(tavernEntry).href);
  assert.equal(readAuthoredContextRegistry(), extensionRegistry);

  const scope = Object.freeze({
    continuityId: "continuity_authored_registry",
    sessionId: "pi_session_authored_registry",
    surface: "tavern" as const,
    threadId: "thread_authored_registry",
    profile: Object.freeze({ profileId: "profile_authored_registry", revision: 1, canonicalHash: "a".repeat(64) }),
  });
  const fixture = authoredContextCatalogFixture(scope, {
    stableSources: [
      {
        sourceId: "worldbook_authored_registry",
        kind: "lorebook_constant",
        revision: "1",
        content: "The always-on backdrop.",
        budgetTokens: 8,
        totalOrderKey: "0001",
        provenance: "test-support/authored-context-catalog",
      },
    ],
    volatileSources: [
      {
        sourceId: "worldbook_authored_registry_entry_1",
        revision: "1",
        content: "The keyword-gated backdrop.",
        budgetTokens: 8,
        totalOrderKey: "0002",
        provenance: "test-support/authored-context-catalog",
        selectionKeys: ["绿茶"],
      },
    ],
  });
  const tavern = await import("@cortexkit/pi-magic-context/tavern");
  const capability = tavern.publishGameBuddyAuthoredStableCatalog(scope, fixture.catalog);

  // The Host's publication is now in the registry the extension entry's reader reads, and it
  // carries the rendered block that reader pushes into m[0].
  const materialization = readAuthoredContextRegistry()?.materializations.get(scope.sessionId);
  assert.deepEqual(
    materialization?.sources.map((source) => source.kind),
    ["lorebook_constant"],
  );
  assert.match(materialization?.renderedBlock ?? "", /<gamebuddy-authored-context version="v2"/);
  await capability.clear();
});

test("runtime loads only Magic Context and preserves a session partition", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-phase0b-runtime-"));
  const runtime = await createCompanionRuntime(identity, root);

  try {
    assert.deepEqual(mountedGameToolNames(runtime), ["companion_status"]);
    assert.deepEqual(
      runtime.extensions.filter((extension) => !extension.startsWith("<inline:")),
      [resolveMagicContextExtensionEntry()],
      "no extension path other than Magic Context may load; the turn header is an inline factory, not a path",
    );

    const config = JSON.parse(
      await readFile(join(runtime.paths.runtimeCwd, ".cortexkit", "magic-context.jsonc"), "utf8"),
    );
    const userConfig = JSON.parse(
      await readFile(join(runtime.paths.runtimeCwd, "config", "cortexkit", "magic-context.jsonc"), "utf8"),
    );
    const expectedDefault = {
      provider: "local",
      model: "Xenova/bge-small-zh-v1.5",
      local_dtype: "q8",
    };
    assert.deepEqual(config.embedding, expectedDefault);
    assert.deepEqual(userConfig.embedding, expectedDefault);
    assert.equal(userConfig.smart_notes.enabled, false);
    assert.equal(MAGIC_CONTEXT_HISTORIAN_ENABLED, true);
    assert.equal(config.historian.disable, undefined);
    assert.equal(
      config.historian.model,
      `${DEFAULT_COMPANION_MODEL_CONFIG.provider}/${DEFAULT_COMPANION_MODEL_CONFIG.modelId}`,
    );
    assert.equal(config.historian.thinking_level, DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel);
    // Owner ruling C4: the historian is tool-less by upstream's default, so the Host no longer writes
    // `disallowed_tools` at all - the key survived only as a no-op.
    assert.equal("disallowed_tools" in config.historian, false);
    assert.deepEqual(config.historian.expand_tools, {
      stardew_say: "${input.text}",
      stardew_send_multiplayer_chat: "${input.text}",
      stardew_plan_work: "${input.intent}",
    });
    assert.deepEqual(config.todowrite, { enabled: false, overlay: false });
    // Owner ruling D: narrow-open Dreamer (memory hygiene only).
    assert.equal(config.dreamer.disable, false);
    assert.equal(config.dreamer.inject_docs, false);
    assert.equal(
      config.dreamer.model,
      `${DEFAULT_COMPANION_MODEL_CONFIG.provider}/${DEFAULT_COMPANION_MODEL_CONFIG.modelId}`,
    );
    assert.equal(config.dreamer.thinking_level, DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel);
    const dreamerSchedules = Object.fromEntries(
      Object.entries(config.dreamer.tasks as Record<string, { schedule: string }>).map(([task, value]) => [
        task,
        value.schedule,
      ]),
    );
    assert.deepEqual(dreamerSchedules, {
      "classify-memories": "0 6 * * *",
      curate: "0 4 * * 0",
      "map-memories": "",
      verify: "",
      "verify-broad": "",
      "compress-cues": "",
      retrospective: "",
      reflect: "",
      "maintain-docs": "",
      "evaluate-smart-notes": "",
      "review-user-memories": "",
      "promote-primers": "",
      "refresh-primers": "",
    });
    // THE SECTION IS SWITCHED OFF, not steered. This boolean is the gate Magic Context reads before it composes
    // anything; `false` is what keeps its coding-agent block out of both surfaces' prompts. It used to be `true` with
    // `skip_signatures: [CHAT_SURFACE_SKIP_SIGNATURE]`, which skipped Chat by a substring of its own floor and let Game
    // through - so the harness's 406-character section was in the Game prompt on every turn (measured on `round75`'s
    // session record, rec#3). The assembled prompt is asserted after a real turn in
    // `game-prompt-harness-isolation.private.test.ts`; do not reintroduce a construction-time content check here.
    assert.deepEqual(config.system_prompt_injection, { enabled: false });
    assert.equal(config.memory.domain, MAGIC_CONTEXT_MEMORY_DOMAIN);
    assert.equal(config.memory.enabled, MAGIC_CONTEXT_MEMORY_ENABLED);
    assert.equal(config.memory.auto_promote, MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED);
    assert.equal(MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED, true);
    assert.equal(config.memory.auto_search.enabled, MAGIC_CONTEXT_RECALL_ENABLED);
    assert.equal(MAGIC_CONTEXT_RECALL_ENABLED, true);
    const manifest = JSON.parse(await readFile(runtime.paths.runManifestPath, "utf8")) as CompanionRunManifest;
    assert.deepEqual(manifest.featureFlags, {
      gameplaySubagent: false,
      magicContextMemoryDomain: MAGIC_CONTEXT_MEMORY_DOMAIN,
      magicContextMemoryEnabled: MAGIC_CONTEXT_MEMORY_ENABLED,
      magicContextAutoPromoteEnabled: MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED,
      magicContextAutoSearchEnabled: MAGIC_CONTEXT_RECALL_ENABLED,
    });
    await access(join(runtime.paths.runtimeCwd, "data", "cortexkit", "magic-context", "context.db"));

    const sessionFile = runtime.session.sessionFile;
    assert.match(sessionFile ?? "", /\.jsonl$/);
    assert.ok(sessionFile);
    runtime.sessionManager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "Player conversation persistence sentinel." }],
      timestamp: Date.now(),
    });
    runtime.sessionManager.appendCustomMessageEntry(
      "gamebuddy_test_event",
      '{"kind":"test_event","source":"runtime_test"}',
      false,
      { kind: "test_event", source: "runtime_test" },
    );
    runtime.sessionManager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "Phase 0B todo/session persistence sentinel." }],
      api: "openai-completions",
      provider: "test",
      model: "test-model",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    });
    assert.equal((await stat(sessionFile)).isFile(), true);
    const sessionFiles = await readdir(runtime.paths.sessionDir);
    assert.equal(sessionFiles.length, 1);
  } finally {
    runtime.session.dispose();
  }

  const resumed = await createCompanionRuntime(identity, root);
  try {
    assert.equal(resumed.session.sessionFile, runtime.session.sessionFile);
    const resumedEntries = JSON.stringify(resumed.session.messages);
    assert.match(resumedEntries, /Player conversation persistence sentinel\./);
    assert.match(resumedEntries, /Phase 0B todo\/session persistence sentinel\./);
    assert.match(resumedEntries, /gamebuddy_test_event/);
    assert.deepEqual(mountedGameToolNames(resumed), ["companion_status"]);
  } finally {
    resumed.session.dispose();
  }

  const otherSave = await createCompanionRuntime({ ...identity, saveId: "save_02" }, root);
  try {
    assert.notEqual(otherSave.session.sessionFile, runtime.session.sessionFile);
    assert.equal(
      JSON.stringify(otherSave.session.messages).includes("Player conversation persistence sentinel."),
      false,
    );
    assert.notEqual(otherSave.paths.runtimeCwd, runtime.paths.runtimeCwd);
  } finally {
    otherSave.session.dispose();
  }
});

test("runtime Magic Context embedding config consumes the player-localEmbeddingEnabled preference", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-runtime-embedding-preference-"));
  const disabledIdentity = { ...identity, saveId: "save_embedding_preference" };
  await new PlayerPreferenceStore(playerPreferencePath(root)).update(0, {
    action: "setLocalEmbedding",
    enabled: false,
  });
  const runtime = await createCompanionRuntime(disabledIdentity, root);
  try {
    const projectConfig = JSON.parse(
      await readFile(join(runtime.paths.runtimeCwd, ".cortexkit", "magic-context.jsonc"), "utf8"),
    );
    const userConfig = JSON.parse(
      await readFile(join(runtime.paths.runtimeCwd, "config", "cortexkit", "magic-context.jsonc"), "utf8"),
    );
    assert.deepEqual(projectConfig.embedding, { provider: "off" });
    assert.deepEqual(userConfig.embedding, { provider: "off" });
  } finally {
    runtime.session.dispose();
  }
});

test("concurrent runtime bootstraps retain separate Magic Context data roots", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-runtime-concurrency-"));
  const cwdBefore = process.cwd();
  const firstIdentity = { ...identity, saveId: "save_concurrent_01" };
  const secondIdentity = { ...identity, saveId: "save_concurrent_02" };
  const [first, second] = await Promise.all([
    createCompanionRuntime(firstIdentity, root),
    createCompanionRuntime(secondIdentity, root),
  ]);
  try {
    assert.notEqual(first.paths.runtimeCwd, second.paths.runtimeCwd);
    await access(join(first.paths.runtimeCwd, "data", "cortexkit", "magic-context", "context.db"));
    await access(join(second.paths.runtimeCwd, "data", "cortexkit", "magic-context", "context.db"));
    assert.equal(process.cwd(), cwdBefore);
  } finally {
    first.session.dispose();
    second.session.dispose();
  }
});

test("internal Historian fixture override can disable automatic authoring without changing Memory gates", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-historian-off-fixture-"));
  const runtime = await createCompanionRuntime(
    { ...identity, continuityId: "continuity_historian_off_01" },
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "historian_off_fixture",
    undefined,
    "chat",
    { historianEnabled: false },
  );
  try {
    const config = JSON.parse(
      await readFile(join(runtime.paths.runtimeCwd, ".cortexkit", "magic-context.jsonc"), "utf8"),
    );
    assert.deepEqual(config.historian, { disable: true });
    assert.equal(config.memory.enabled, MAGIC_CONTEXT_MEMORY_ENABLED);
    assert.equal(config.memory.auto_promote, MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED);
    assert.equal(config.memory.auto_search.enabled, MAGIC_CONTEXT_RECALL_ENABLED);
  } finally {
    runtime.session.dispose();
  }
});

test("explicit local embedding opt-in writes local q8 model wiring without changing smart_notes", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-local-embedding-opt-in-"));
  const runtime = await createCompanionRuntime(
    { ...identity, continuityId: "continuity_local_embedding_01" },
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "local_embedding_opt_in",
    undefined,
    "game",
    { localEmbedding: "local" },
  );
  try {
    const expected = {
      provider: "local",
      model: "Xenova/bge-small-zh-v1.5",
      local_dtype: "q8",
    };
    const projectConfig = JSON.parse(
      await readFile(join(runtime.paths.runtimeCwd, ".cortexkit", "magic-context.jsonc"), "utf8"),
    );
    const userConfig = JSON.parse(
      await readFile(join(runtime.paths.runtimeCwd, "config", "cortexkit", "magic-context.jsonc"), "utf8"),
    );
    assert.deepEqual(projectConfig.embedding, expected);
    assert.deepEqual(userConfig.embedding, expected);
    assert.equal(userConfig.smart_notes.enabled, false);
    assert.deepEqual(
      resolveHostMagicContextEmbeddingConfig(undefined, { GAMEBUDDY_LOCAL_EMBEDDING: "local" }),
      expected,
    );
    assert.deepEqual(resolveHostMagicContextEmbeddingConfig("para-minilm"), {
      provider: "local",
      model: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
      local_dtype: "q8",
    });
    assert.deepEqual(resolveHostMagicContextEmbeddingConfig(undefined, {}), expected);
    assert.deepEqual(resolveHostMagicContextEmbeddingConfig(undefined, {}, false), { provider: "off" });
  } finally {
    runtime.session.dispose();
  }
});

test("public Chat runtime exposes no authored-context publication or capability API", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-tavern-authored-context-public-api-"));
  const tavernIdentity = { ...identity, continuityId: "continuity_01" };
  const runtime = await createCompanionRuntime(
    tavernIdentity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "tavern_session_01",
    undefined,
    "chat",
  );
  try {
    assert.equal("publishTavernStableContext" in runtime, false);
    assert.equal("clearTavernStableContext" in runtime, false);
    assert.equal("prepareAuthoredContext" in runtime, false);
    assert.equal("assertAuthoredContextInstall" in runtime, false);
  } finally {
    runtime.session.dispose();
  }
});

test("Game operational marker is absent from the generic Chat-callable public runtime API and isolated to core Game construction", async () => {
  const [wrapper, core] = await Promise.all([
    readFile(new URL("../src/runtime.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/runtime-core.internal.ts", import.meta.url), "utf8"),
  ]);
  const genericApi = wrapper.slice(
    wrapper.indexOf("export async function createCompanionRuntime"),
    wrapper.indexOf("export async function createGameCompanionRuntime"),
  );
  const gameApi = wrapper.slice(wrapper.indexOf("export async function createGameCompanionRuntime"));
  assert.equal(genericApi.includes("GameOperationalGate"), false);
  assert.equal(genericApi.includes("gameOperational"), false);
  assert.match(gameApi, /gameOperationalGate: GameOperationalGateConfig/);
  assert.doesNotMatch(wrapper, /fixedTools|createRuntimeWithFixedToolsCore/);
  assert.match(core, /"game"/);
  assert.match(core, /game_operational_marker_requires_game_surface/);
});

test("Game operational marker registration is Game-only and initialization cleanup clears it", async () => {
  const [wrapper, core] = await Promise.all([
    readFile(new URL("../src/runtime.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/runtime-core.internal.ts", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(wrapper, /registerGameOperationalGateMarker|fixedTools/);
  assert.match(core, /registerGameOperationalGateMarker/);
  assert.match(core, /sessionId: piSessionId/);
  assert.match(core, /surface: "game"/);
  assert.match(core, /clearOperationalGateMarker\?\.\(\)/);
  const manifestBlock = core.slice(
    core.indexOf("await writeOrVerifyRunManifest"),
    core.indexOf("return {", core.indexOf("await writeOrVerifyRunManifest")),
  );
  assert.equal(manifestBlock.includes("gameOperationalGate"), false);
});

test("runtime construction failure disposes the Pi session and clears stable publication", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-runtime-cleanup-"));
  const chatIdentity = { ...identity, continuityId: "cleanup_continuity_01" };
  const first = await createCompanionRuntime(
    chatIdentity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "cleanup_chat_01",
    undefined,
    "chat",
  );
  const sessionFile = first.session.sessionFile;
  try {
    assert.ok(sessionFile);
    await writeFile(
      first.paths.runManifestPath,
      JSON.stringify({
        schemaVersion: 1,
        identity: { ...chatIdentity, companionId: "different" },
      }),
      "utf8",
    );
  } finally {
    first.session.dispose();
  }

  await assert.rejects(
    () =>
      createCompanionRuntime(
        chatIdentity,
        root,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        "cleanup_chat_01",
        undefined,
        "chat",
      ),
    /run_manifest_mismatch/,
  );
  assert.equal(
    await stat(sessionFile).then(
      () => true,
      () => false,
    ),
    false,
  );
  assert.equal(
    await stat(first.paths.identityProfileBindingPath).then(
      () => true,
      () => false,
    ),
    true,
  );
});

test("runtime binds the Host-owned IdentityProfile to Pi system prompt and fails closed on mismatch", async () => {
  const root = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-identity-profile-runtime-"));
  const runtime = await createCompanionRuntime(identity, root);
  try {
    assert.match(runtime.session.systemPrompt, /\[Character: GameBuddy Companion\]/);
    assert.doesNotMatch(runtime.session.systemPrompt, new RegExp(runtime.identityProfile.canonicalHash));
    assert.equal(JSON.stringify(runtime.session.messages).includes("gamebuddy_companion_identity"), false);
    const storedProfile = JSON.parse(
      await readFile(runtime.paths.identityProfilePath, "utf8"),
    ) as typeof DEFAULT_IDENTITY_PROFILE & { canonicalHash: string };
    assert.equal(storedProfile.canonicalHash, identityProfileHash(DEFAULT_IDENTITY_PROFILE));
  } finally {
    runtime.session.dispose();
  }

  const modifiedProfile = {
    ...DEFAULT_IDENTITY_PROFILE,
    identity: {
      ...DEFAULT_IDENTITY_PROFILE.identity,
      name: "Modified Companion",
    },
  };
  await writeFile(
    runtime.paths.identityProfilePath,
    JSON.stringify({
      ...modifiedProfile,
      canonicalHash: identityProfileHash(modifiedProfile),
    }),
    "utf8",
  );
  await assert.rejects(() => createCompanionRuntime(identity, root), /identity_profile_mismatch/);

  const secondRoot = await mkdtemp(join(await canonicalTemporaryRoot(), "gamebuddy-identity-profile-binding-"));
  const first = await createCompanionRuntime(identity, secondRoot);
  const bindingPath = first.paths.identityProfileBindingPath;
  first.session.dispose();
  await unlink(bindingPath);
  await assert.rejects(() => createCompanionRuntime(identity, secondRoot), /identity_profile_mismatch/);
});

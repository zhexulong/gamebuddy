import assert from "node:assert/strict";
import test from "node:test";
import { ExecutionCorrelationLedger } from "./execution-correlation-ledger.js";
import type { StardewBridgeConnection } from "./game-connection.js";
import { OBSERVATION_SELECTION_ROWS_LIMIT_MAX, TARGET_FAMILY_LABELS } from "./game-world-vocabulary.js";
import {
  type ActionRegistration,
  type DataQueryRequest,
  type DataQueryResult,
  newEnvelope,
  OBSERVATION_LOOK,
  type Scope,
  SNAPSHOT_KEYS,
  type TileAreaQuery,
  type TileAreaRequest,
  type TileAreaResult,
  validateExecutionRequest,
} from "./extensions/stardew/bridge/protocol.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";
import { OCCUPANT_CLEARING_ACTIONS } from "./extensions/stardew/stardew-occupant-clearing.js";
import { TEST_MOD_REGISTRATIONS } from "./extensions/stardew/stardew-test-fixtures.js";
import {
  createShopDisplayNameHydrator,
  createStardewActionTools,
  createStardewObservationTools,
  DECLARED_ACTION_TOOL_DESCRIPTIONS,
  type MoveCapableIntegration,
} from "./extensions/stardew/tools/game-tools.js";
import { createDeterministicBridgePair } from "./test-support/deterministic-bridge.js";
import { GameConnectionTestClient } from "./test-support/game-connection-test-client.js";

const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};
const now = 1_700_000_000_000;

function testAdmission(integration: MoveCapableIntegration) {
  const ledger = new ExecutionCorrelationLedger((requestId, executionId, reasonCode) =>
    integration.cancel(requestId, executionId, reasonCode),
  );
  const owner = { ownerId: "test_owner", epoch: 1 };
  return {
    observer: ledger,
    owner,
    cancelExact: (requestId: string, executionId: string, reasonCode: string) =>
      ledger.requestCancelExact(owner, requestId, executionId, reasonCode),
  };
}

function deferred(): Readonly<{ promise: Promise<void>; resolve: () => void }> {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function moveIntegration(execute: MoveCapableIntegration["execute"]): MoveCapableIntegration {
  return {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    state: {
      connected: true,
      sessionId: "session_01",
      capabilities: ["move_to_tile"],
      catalogRevision: 1,
      enabledActionIds: ["move_to_tile"],
      snapshot: {
        revision: 3,
        location: "Farm",
        tile: { x: 1, y: 2 },
        discoveryRadius: 6,
        stamina: 100,
        exhausted: false,
        health: 100,
        actionable: true,
        capabilities: ["move_to_tile"],
        catalogRevision: 1,
        enabledActionIds: ["move_to_tile"],
        presentationLocale: "en-US",
        timeOfDay: 600,
        dayOfMonth: 1,
        seasonIndex: 0,
        year: 1,
        weather: "sunny",
        activeExecution: null,
      },
      latestReceipt: null,
      latestReasonCode: null,
      catalogRegistrations: TEST_MOD_REGISTRATIONS,
    },
    execute,
    async cancel() {
      throw new Error("unused");
    },
  };
}

test("Stardew Host tools expose only factual observation and receipt surfaces", async () => {
  const [host, mod] = createDeterministicBridgePair(scope);
  const client = new GameConnectionTestClient(scope, host, STARDEW_GAME_INTEGRATION_ADAPTER);
  // GameConnectionTestClient is a GameConnection: its observe(nowMs) is the transport DRIVER that solicits a
  // snapshot over the deterministic bridge. createStardewObservationTools needs a StardewBridgeConnection, whose
  // optional observe() is the adapter refresh. Bind the connection to the client's live state and let the test
  // drive the transport itself, so the tool reads the same admitted state the driver produced.
  const connection: StardewBridgeConnection = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return client.state;
    },
  };
  const [observe, lookup, execution, catalog, search] = createStardewObservationTools(connection);
  assert.ok(
    observe !== undefined &&
      lookup !== undefined &&
      execution !== undefined &&
      catalog !== undefined &&
      search !== undefined,
    "the five leading observation tools must be mounted",
  );
  assert.deepEqual(
    [observe.name, lookup.name, execution.name, catalog.name, search.name],
    [
      "stardew_observe",
      "stardew_look_up",
      "stardew_execution_status",
      "stardew_interaction_catalog",
      "stardew_search_interactions",
    ],
  );
  const unavailable = await observe.execute("test", {}, new AbortController().signal, () => {}, {} as never);
  // The failure text must name the cause and what to do; a constant sentence
  // left the Agent polling a dead bridge (S7).
  assert.match(
    unavailable.content[0]?.type === "text" ? unavailable.content[0].text : "",
    /No live Stardew connection: integration_not_ready\..*do not keep retrying/s,
  );

  mod.onMessage((message) => {
    if (message.type === "hello")
      mod.send(
        newEnvelope(
          "hello_ack",
          scope,
          {
            sessionId: "session_01",
            capabilities: ["move_to_tile"],
            catalogRevision: 1,
            policyIdentity: { value: "0123456789abcdef0123456789abcdef", capabilityRevision: 1 },
            enabledActionIds: ["move_to_tile"],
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
            runtimeRole: "native_local_fixture",
            launchGeneration: null,
          },
          message.correlationId,
          now,
        ),
        now,
      );
    if (message.type === "observe_request")
      mod.send(
        newEnvelope(
          "snapshot",
          scope,
          {
            revision: 1,
            location: "Farm",
            tile: { x: 1, y: 2 },
            discoveryRadius: 6,
            stamina: 100,
            exhausted: false,
            health: 100,
            actionable: true,
            capabilities: ["move_to_tile"],
            catalogRevision: 1,
            enabledActionIds: ["move_to_tile"],
            presentationLocale: "en-US",
            timeOfDay: 600,
            dayOfMonth: 1,
            seasonIndex: 0,
            year: 1,
            weather: "sunny",
            activeExecution: null,
          },
          message.correlationId,
          now,
        ),
        now,
      );
  });
  client.hello("a".repeat(16), now);
  client.observe(now);
  const observed = await observe.execute("test", {}, new AbortController().signal, () => {}, {} as never);
  // The answer is the state block, and the map is named in it in WORDS (the vocabulary module's spelling) rather than
  // as the engine's own asset id - the same rule the per-turn block follows.
  assert.match(observed.content[0]?.type === "text" ? observed.content[0].text : "", /位置: 农场/u);
  const noReceipt = await execution.execute("test", {}, new AbortController().signal, () => {}, {} as never);
  assert.match(noReceipt.content[0]?.type === "text" ? noReceipt.content[0].text : "", /No authoritative/);
  client.dispose();
});

test("mounted Game Action fails closed when the live Mod capability is withdrawn", async () => {
  let executeCalls = 0;
  let enabled = true;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: enabled ? ["move_to_tile"] : [],
        catalogRevision: 1,
        enabledActionIds: enabled ? ["move_to_tile"] : [],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: enabled ? ["move_to_tile"] : [],
          catalogRevision: 1,
          enabledActionIds: enabled ? ["move_to_tile"] : [],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute() {
      executeCalls++;
      throw new Error("must_not_execute");
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const move = createStardewActionTools(integration, undefined, () => testAdmission(integration)).find(
    (candidate) => candidate.name === "stardew_move_to_tile",
  )!;
  assert.ok(move);
  enabled = false;
  const result = await move.execute("test", { x: 3, y: 4 }, new AbortController().signal, () => {}, {} as never);
  assert.equal(executeCalls, 0);
  assert.equal((result.details as { reasonCode?: string }).reasonCode, "capability_not_declared");
});

test("a materialized tool does not call integration.execute after subtractive policy denial at execute time", async () => {
  let executeCalls = 0;
  // Mutable policy fixture: the shared wrapper rereads the current restrictive
  // policy at execute time, so a post-mount deny must stop the pre-write gate.
  const mutablePolicy = {
    policyVersion: 1 as const,
    deniedActions: [] as string[],
    deniedFamilies: [] as string[],
  };
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["move_to_tile"],
        catalogRevision: 1,
        enabledActionIds: ["move_to_tile"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["move_to_tile"],
          catalogRevision: 1,
          enabledActionIds: ["move_to_tile"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute() {
      executeCalls++;
      throw new Error("must_not_execute");
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const move = createStardewActionTools(integration, mutablePolicy, () => testAdmission(integration)).find(
    (candidate) => candidate.name === "stardew_move_to_tile",
  )!;
  assert.ok(move);
  mutablePolicy.deniedActions.push("move_to_tile");
  const result = await move.execute("test", { x: 3, y: 4 }, new AbortController().signal, () => {}, {} as never);
  assert.equal(executeCalls, 0);
  assert.equal((result.details as { reasonCode?: string }).reasonCode, "action_policy_denied");
  assert.equal((result.details as { receiptJson?: string | null }).receiptJson, null);
});

test("the shared wrapper surfaces bridge execute errors as fail-closed receipt reasons", async () => {
  let executeCalls = 0;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["move_to_tile"],
        catalogRevision: 1,
        enabledActionIds: ["move_to_tile"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["move_to_tile"],
          catalogRevision: 1,
          enabledActionIds: ["move_to_tile"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute() {
      executeCalls++;
      throw new Error("bridge_rejected:native_denied");
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const move = createStardewActionTools(integration, undefined, () => ({
    owner: { ownerId: "test_owner", epoch: 1 },
    observer: {
      beforeWrite: () => undefined,
      bindReceipt: () => undefined,
      markUncertain: () => undefined,
      markAuthoritativelyRejected: () => undefined,
    },
    cancelExact: async () => {
      throw new Error("unused");
    },
  })).find((candidate) => candidate.name === "stardew_move_to_tile")!;
  assert.ok(move);
  const result = await move.execute("test", { x: 3, y: 4 }, new AbortController().signal, () => {}, {} as never);
  assert.equal(executeCalls, 1);
  assert.equal((result.details as { reasonCode?: string | null }).reasonCode, "native_denied");
  assert.equal((result.details as { receiptJson?: string | null }).receiptJson, null);
  // A Mod refusal is authoritative proof that no write happened, and the text
  // must say so - the caller has to know the world is unchanged.
  assert.equal((result.details as { writePhase?: string }).writePhase, "not_written");
  assert.match(
    result.content[0]?.type === "text" ? result.content[0].text : "",
    /Game action was not created: native_denied\. Nothing was written/,
  );
});

test("equip_tool mounts only from a live capability and forwards the selected tool", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["equip_tool"],
        catalogRevision: 1,
        enabledActionIds: ["equip_tool"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["equip_tool"],
          catalogRevision: 1,
          enabledActionIds: ["equip_tool"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_tool_01",
        actionId: "equip_tool",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "tool_equipped",
        revision: 4,
        evidence: { before: "(W) Axe", expected: "(W) Axe", after: "(W) Axe" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_equip_tool");
  assert.ok(mountedTool);
  const result = await mountedTool!.execute(
    "test",
    { tool: "axe", requestId: "request_tool_01", idempotencyKey: "idempotency_tool_01" },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.equal((received as { action: string; args: { tool: string } }).action, "equip_tool");
  assert.equal((received as { args: { tool: string } }).args.tool, "axe");
  // Wire consistency: the tool-emitted request must pass the wire validator unchanged.
  assert.equal(validateExecutionRequest(received, integration.state.snapshot!), null);
  assert.match(result.content[0]?.type === "text" ? result.content[0].text : "", /tool_equipped/);
});

test("enter_exit mounts from a live capability and forwards the door tile", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["enter_exit"],
        catalogRevision: 1,
        enabledActionIds: ["enter_exit"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["enter_exit"],
          catalogRevision: 1,
          enabledActionIds: ["enter_exit"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_door_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "accepted",
        reasonCode: "accepted",
        revision: 4,
        evidence: null,
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_enter_exit");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    { x: 10, y: 11, requestId: "request_door_01", idempotencyKey: "idempotency_door_01" },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.equal((received as { action: string }).action, "enter_exit");
  assert.deepEqual((received as { args: { x: number; y: number } }).args, { x: 10, y: 11 });
});

test("published pickup_item mounts only from a live capability and forwards the opaque live target", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["pickup_item"],
        catalogRevision: 1,
        enabledActionIds: ["pickup_item"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 25, y: 33 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["pickup_item"],
          catalogRevision: 1,
          enabledActionIds: ["pickup_item"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_item_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "item_picked_up",
        revision: 4,
        evidence: {
          detail:
            "target=item_target_01;native_auto_collect=true;chunk_removed=true;inventory_before=0;inventory_after=1",
        },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_pickup_item");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      x: 21,
      y: 29,
      expectedQualifiedItemId: "(O)388",
      expectedTargetId: "item_target_01",
      requestId: "request_item_01",
      idempotencyKey: "idempotency_item_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_item_01",
    idempotencyKey: "idempotency_item_01",
    action: "pickup_item",
    args: { x: 21, y: 29, expectedQualifiedItemId: "(O)388", expectedTargetId: "item_target_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });
});

test("published refill_watering_can mounts only from a live capability and forwards the exact source and selected can", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["refill_watering_can"],
        catalogRevision: 1,
        enabledActionIds: ["refill_watering_can"],
        snapshot: {
          revision: 3,
          location: "FarmHouse",
          tile: { x: 9, y: 8 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["refill_watering_can"],
          catalogRevision: 1,
          enabledActionIds: ["refill_watering_can"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_refill_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "watering_can_refilled",
        revision: 4,
        evidence: {
          detail:
            "target=watering_can_refill_01;can=(T)WateringCan;water_before=39;water_after=40;water_max=40;stamina_before=100;stamina_after=100;stamina_delta=0;expected_stamina_cost=0;tool_selected=watering_can;slot=4;tool_before=none;slot_before=0;tool_restored=none",
        },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_refill_watering_can");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      slot: 4,
      x: 9,
      y: 9,
      expectedTargetId: "watering_can_refill_01",
      requestId: "request_refill_01",
      idempotencyKey: "idempotency_refill_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_refill_01",
    idempotencyKey: "idempotency_refill_01",
    action: "refill_watering_can",
    args: { slot: 4, x: 9, y: 9, expectedTargetId: "watering_can_refill_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });

  const unavailable: MoveCapableIntegration = {
    ...integration,
    get state() {
      return { ...integration.state, capabilities: [], snapshot: { ...integration.state.snapshot!, capabilities: [] } };
    },
  };
  const stillMounted = createStardewActionTools(unavailable, undefined, () => testAdmission(unavailable)).some(
    (tool) => tool.name === "stardew_refill_watering_can",
  );
  // Constant mount: the tool stays declared; execution-time admission rejects it.
  assert.equal(stillMounted, true);
});

test("published plant_seed mounts only from a live capability and forwards the opaque live target", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["plant_seed"],
        catalogRevision: 1,
        enabledActionIds: ["plant_seed"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["plant_seed"],
          catalogRevision: 1,
          enabledActionIds: ["plant_seed"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_seed_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "seed_planted",
        revision: 4,
        evidence: { detail: "crop=479" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_plant_seed");
  assert.ok(mountedTool);
  assert.match(mountedTool!.description, /0 stamina/iu);
  await mountedTool!.execute(
    "test",
    {
      slot: 5,
      x: 2,
      y: 3,
      expectedQualifiedItemId: "(O)479",
      expectedTargetId: "seed_target_01",
      requestId: "request_seed_01",
      idempotencyKey: "idempotency_seed_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_seed_01",
    idempotencyKey: "idempotency_seed_01",
    action: "plant_seed",
    args: { slot: 5, x: 2, y: 3, expectedQualifiedItemId: "(O)479", expectedTargetId: "seed_target_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });
  assert.ok((received as { deadlineMs: number }).deadlineMs >= Date.now() - 1_000);
});

test("a dispatch deadline comes from the action's own published watchdog, not one number for every action", () => {
  // Measured 2026-10-17: `sleep` was dispatched with a hard-coded 30s deadline against the Mod's 600s
  // watchdog, so it timed out by construction and the failure read as the companion being unable to sleep. The
  // Mod publishes the watchdog on its descriptor, and the Host sizes the deadline from it.
  const registrations: readonly ActionRegistration[] = [
    {
      actionId: "sleep",
      familyId: "world_lifecycle",
      identityVersion: 1,
      lifecycle: "live_verified",
      kind: "execution",
      // `isModDescriptorComplete` is what gates sleep's mount, so this fixture has to satisfy it - and
      // then carry the watchdog this case is about. The night takes no arguments and publishes its own
      // day-advanced postcondition, which is exactly what the gate checks; the label is the Mod's own, because a
      // derived action whose descriptor omits it mounts no tool at all.
      descriptor: {
        arguments: [],
        effect: "write",
        postcondition: "day_advanced",
        label: "Sleep and Advance the Day",
        targetKinds: ["own_bed", "day_lifecycle"],
        watchdogMs: 600_000,
      },
    },
    { actionId: "till_soil", familyId: "farming_crops", identityVersion: 1, lifecycle: "published", kind: "execution" },
  ];
  const deadlines: Record<string, number> = {};
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["sleep", "till_soil"],
        catalogRevision: 1,
        enabledActionIds: ["sleep", "till_soil"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["sleep", "till_soil"],
          catalogRevision: 1,
          enabledActionIds: ["sleep", "till_soil"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: registrations,
      };
    },
    async execute(request) {
      deadlines[request.action] = request.deadlineMs - Date.now();
      return {
        executionId: `execution_${request.action}`,
        actionId: request.action,
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: request.action === "sleep" ? "day_advanced" : "soil_tilled",
        revision: 4,
        evidence: { detail: "ok=true" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  assert.deepEqual(
    tools
      .filter((candidate) => candidate.name === "stardew_sleep" || candidate.name === "stardew_till_soil")
      .map((candidate) => candidate.name),
    ["stardew_sleep", "stardew_till_soil"],
    "both published actions mount, so the deadlines below are read off the real tools",
  );
  return (async () => {
    await tools
      .find((candidate) => candidate.name === "stardew_sleep")!
      .execute(
        "test",
        { requestId: "request_night_01", idempotencyKey: "idempotency_night_01" },
        new AbortController().signal,
        () => {},
        {} as never,
      );
    await tools
      .find((candidate) => candidate.name === "stardew_till_soil")!
      .execute(
        "test",
        {
          requestId: "request_till_01",
          idempotencyKey: "idempotency_till_01",
          x: 2,
          y: 3,
          // The wire pins the hoe as `{x, y, charge}`, so a fixture without the charge is refused `invalid_args` before
          // dispatch - and the deadline below is only observable on a request that reaches `execute`.
          charge: 1,
        },
        new AbortController().signal,
        () => {},
        {} as never,
      );
    // The published watchdog is honoured (within the scheduling slop of the call itself)...
    assert.equal((deadlines.sleep ?? 0) > 590_000, true, `sleep deadline ${String(deadlines.sleep)} ms`);
    // ...and an action that publishes none keeps the historical default.
    assert.equal(
      (deadlines.till_soil ?? 0) > 25_000 && (deadlines.till_soil ?? 0) < 31_000,
      true,
      `till_soil deadline ${String(deadlines.till_soil)} ms`,
    );
  })();
});

test("published clear_hoedirt mounts only from a live capability and forwards exact arguments", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["clear_hoedirt"],
        catalogRevision: 1,
        enabledActionIds: ["clear_hoedirt"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["clear_hoedirt"],
          catalogRevision: 1,
          enabledActionIds: ["clear_hoedirt"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_hoedirt_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "hoedirt_cleared",
        revision: 4,
        evidence: {
          detail:
            "location=Farm;target=hoedirt_01;tile=2,3;tool=pickaxe;crop_before=false;hoedirt_present_before=true;hoedirt_present_after=false;removed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_selected=pickaxe;slot=4;tool_before=none;slot_before=0;tool_restored=none",
        },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_clear_hoedirt");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      slot: 4,
      x: 2,
      y: 3,
      expectedTargetId: "hoedirt_01",
      requestId: "request_hoedirt_01",
      idempotencyKey: "idempotency_hoedirt_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_hoedirt_01",
    idempotencyKey: "idempotency_hoedirt_01",
    action: "clear_hoedirt",
    args: { slot: 4, x: 2, y: 3, expectedTargetId: "hoedirt_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });
});

test("published use_item mounts only from a live capability and forwards the food slot", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["use_item"],
        catalogRevision: 1,
        enabledActionIds: ["use_item"],
        snapshot: {
          revision: 3,
          location: "FarmHouse",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["use_item"],
          catalogRevision: 1,
          enabledActionIds: ["use_item"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_food_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "item_used",
        revision: 4,
        evidence: { detail: "slot=5;item=(O)216;stack_before=3;stack_after=2;animation_complete=true" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_use_item");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    { slot: 5, expectedQualifiedItemId: "(O)216", requestId: "request_food_01", idempotencyKey: "idempotency_food_01" },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_food_01",
    idempotencyKey: "idempotency_food_01",
    action: "use_item",
    args: { slot: 5, expectedQualifiedItemId: "(O)216" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });
});

test("published harvest_crop mounts only from a live capability and forwards the opaque target", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["harvest_crop"],
        catalogRevision: 1,
        enabledActionIds: ["harvest_crop"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 38, y: 19 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["harvest_crop"],
          catalogRevision: 1,
          enabledActionIds: ["harvest_crop"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_harvest_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "crop_harvested",
        revision: 4,
        evidence: { detail: "crop=480;item=(O)256;inventory_before=0;inventory_after=1;regrows=true" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_harvest_crop");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      x: 39,
      y: 19,
      expectedQualifiedItemId: "(O)256",
      expectedTargetId: "crop_target_01",
      requestId: "request_harvest_01",
      idempotencyKey: "idempotency_harvest_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_harvest_01",
    idempotencyKey: "idempotency_harvest_01",
    action: "harvest_crop",
    args: { x: 39, y: 19, expectedQualifiedItemId: "(O)256", expectedTargetId: "crop_target_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });
});

test("published chop_tree mounts only from a live Mod capability and forwards the exact source target", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["chop_tree"],
        catalogRevision: 1,
        enabledActionIds: ["chop_tree"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 38, y: 19 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["chop_tree"],
          catalogRevision: 1,
          enabledActionIds: ["chop_tree"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_tree_chop_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "tree_source_chopped",
        revision: 4,
        evidence: {
          detail:
            "target=tree_chop_01;tool=axe;tree=Oak;health_before=10;health_after=5;stump_before=false;stump_after=true;source_transformed=true;swings=10;stamina_before=100;stamina_after=80;stamina_delta=-20;expected_stamina_cost=20;tool_selected=axe;slot=4;tool_before=none;slot_before=0;tool_restored=none",
        },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_chop_tree");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      slot: 4,
      x: 39,
      y: 19,
      expectedTargetId: "tree_chop_01",
      requestId: "request_tree_chop_01",
      idempotencyKey: "idempotency_tree_chop_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_tree_chop_01",
    idempotencyKey: "idempotency_tree_chop_01",
    action: "chop_tree",
    args: { slot: 4, x: 39, y: 19, expectedTargetId: "tree_chop_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });

  const unavailable: MoveCapableIntegration = {
    ...integration,
    get state() {
      return { ...integration.state, capabilities: [], snapshot: { ...integration.state.snapshot!, capabilities: [] } };
    },
  };
  const stillMounted = createStardewActionTools(unavailable, undefined, () => testAdmission(unavailable)).some(
    (tool) => tool.name === "stardew_chop_tree",
  );
  // Constant mount: the tool stays declared; execution-time admission rejects it.
  assert.equal(stillMounted, true);
});

test("published break_rock mounts only from a live Mod capability and forwards the exact source target", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["break_rock"],
        catalogRevision: 1,
        enabledActionIds: ["break_rock"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 38, y: 19 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["break_rock"],
          catalogRevision: 1,
          enabledActionIds: ["break_rock"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_rock_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "rock_source_broken",
        revision: 4,
        evidence: {
          detail:
            "target=rock_source_01;tool=pickaxe;tool_selected=pickaxe;slot=4;tool_before=axe;slot_before=0;qualified_item_id=(O)2;durability_before=1;durability_after=removed;removed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_restored=axe",
        },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_break_rock");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      slot: 4,
      x: 39,
      y: 19,
      expectedTargetId: "rock_source_01",
      requestId: "request_rock_01",
      idempotencyKey: "idempotency_rock_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_rock_01",
    idempotencyKey: "idempotency_rock_01",
    action: "break_rock",
    args: { slot: 4, x: 39, y: 19, expectedTargetId: "rock_source_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });

  const unavailable: MoveCapableIntegration = {
    ...integration,
    get state() {
      return { ...integration.state, capabilities: [], snapshot: { ...integration.state.snapshot!, capabilities: [] } };
    },
  };
  const stillMounted = createStardewActionTools(unavailable, undefined, () => testAdmission(unavailable)).some(
    (tool) => tool.name === "stardew_break_rock",
  );
  // Constant mount: the tool stays declared; execution-time admission rejects it.
  assert.equal(stillMounted, true);
});

test("published machine_inspect mounts only from a live capability and forwards the opaque target", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["machine_inspect"],
        catalogRevision: 1,
        enabledActionIds: ["machine_inspect"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["machine_inspect"],
          catalogRevision: 1,
          enabledActionIds: ["machine_inspect"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_machine_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "machine_inspected",
        revision: 4,
        evidence: { detail: "machine=(BC)12" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_machine_inspect");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      x: 14,
      y: 37,
      expectedTargetId: "machine_target_01",
      requestId: "request_machine_01",
      idempotencyKey: "idempotency_machine_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_machine_01",
    idempotencyKey: "idempotency_machine_01",
    action: "machine_inspect",
    args: { x: 14, y: 37, expectedTargetId: "machine_target_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });
});

test("published machine_load mounts only from a live capability and forwards the input the machine row accepts", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["machine_load"],
        catalogRevision: 1,
        enabledActionIds: ["machine_load"],
        snapshot: {
          revision: 3,
          location: "FarmHouse",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["machine_load"],
          catalogRevision: 1,
          enabledActionIds: ["machine_load"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
          // A furnace row, not a Keg: what a load may name is the machine's own published input.
          machineTargets: [
            {
              targetId: "machine_target_01",
              x: 14,
              y: 37,
              qualifiedItemId: "(BC)13",
              displayName: "Furnace",
              readyForHarvest: false,
              minutesUntilReady: 0,
              loadInputSlot: 2,
              loadInputQualifiedItemId: "(O)378",
              loadInputStack: 1,
            },
          ],
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_machine_load_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "machine_input_loaded",
        revision: 4,
        evidence: { detail: "machine=(BC)12" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_machine_load");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      slot: 2,
      x: 14,
      y: 37,
      expectedQualifiedItemId: "(O)378",
      expectedTargetId: "machine_target_01",
      requestId: "request_machine_load_01",
      idempotencyKey: "idempotency_machine_load_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_machine_load_01",
    idempotencyKey: "idempotency_machine_load_01",
    action: "machine_load",
    args: { slot: 2, x: 14, y: 37, expectedQualifiedItemId: "(O)378", expectedTargetId: "machine_target_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });
});

test("published machine_collect_output mounts only from a live capability and forwards the opaque ready Keg target", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["machine_collect_output"],
        catalogRevision: 1,
        enabledActionIds: ["machine_collect_output"],
        snapshot: {
          revision: 3,
          location: "FarmHouse",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["machine_collect_output"],
          catalogRevision: 1,
          enabledActionIds: ["machine_collect_output"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_machine_collect_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "machine_output_collected",
        revision: 4,
        evidence: { detail: "machine=(BC)12" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_machine_collect_output");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      x: 14,
      y: 37,
      expectedTargetId: "machine_target_01",
      requestId: "request_machine_collect_01",
      idempotencyKey: "idempotency_machine_collect_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_machine_collect_01",
    idempotencyKey: "idempotency_machine_collect_01",
    action: "machine_collect_output",
    args: { x: 14, y: 37, expectedTargetId: "machine_target_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });

  const unavailable: MoveCapableIntegration = {
    ...integration,
    get state() {
      return { ...integration.state, capabilities: [], snapshot: { ...integration.state.snapshot!, capabilities: [] } };
    },
  };
  const stillMounted = createStardewActionTools(unavailable, undefined, () => testAdmission(unavailable)).some(
    (tool) => tool.name === "stardew_machine_collect_output",
  );
  // Constant mount: the tool stays declared; execution-time admission rejects it.
  assert.equal(stillMounted, true);
});

test("published bait_crab_pot mounts only from a live capability and forwards the fixed Bait contract", async () => {
  let received: unknown = null;
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["bait_crab_pot"],
        catalogRevision: 1,
        enabledActionIds: ["bait_crab_pot"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["bait_crab_pot"],
          catalogRevision: 1,
          enabledActionIds: ["bait_crab_pot"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      received = request;
      return {
        executionId: "execution_bait_01",
        actionId: "move_to_tile",
        requestId: request.requestId,
        state: "succeeded",
        reasonCode: "crab_pot_baited",
        revision: 4,
        evidence: { detail: "bait=(O)685" },
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  };
  const tools = createStardewActionTools(integration, undefined, () => testAdmission(integration));
  const mountedTool = tools.find((candidate) => candidate.name === "stardew_bait_crab_pot");
  assert.ok(mountedTool);
  await mountedTool!.execute(
    "test",
    {
      slot: 5,
      x: 14,
      y: 37,
      expectedQualifiedItemId: "(O)685",
      expectedTargetId: "bait_crab_pot_01",
      requestId: "request_bait_01",
      idempotencyKey: "idempotency_bait_01",
    },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.deepEqual(received, {
    requestId: "request_bait_01",
    idempotencyKey: "idempotency_bait_01",
    action: "bait_crab_pot",
    args: { slot: 5, x: 14, y: 37, expectedQualifiedItemId: "(O)685", expectedTargetId: "bait_crab_pot_01" },
    expectedRevision: 3,
    deadlineMs: (received as { deadlineMs: number }).deadlineMs,
  });
  const unavailable: MoveCapableIntegration = {
    ...integration,
    get state() {
      return { ...integration.state, capabilities: [], snapshot: { ...integration.state.snapshot!, capabilities: [] } };
    },
  };
  const stillMounted = createStardewActionTools(unavailable, undefined, () => testAdmission(unavailable)).some(
    (tool) => tool.name === "stardew_bait_crab_pot",
  );
  // Constant mount: the tool stays declared; execution-time admission rejects it.
  assert.equal(stillMounted, true);
});

test("mounted Game Actions return authoritative Mod receipts without inventing completion", async () => {
  const receipt = {
    executionId: "execution_01",
    actionId: "move_to_tile",
    requestId: "request_01",
    state: "accepted" as const,
    reasonCode: "accepted",
    revision: 3,
    evidence: { target: "3,4" },
  };
  const integration: MoveCapableIntegration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        sessionId: "session_01",
        capabilities: ["move_to_tile", "cancel_active_execution"],
        catalogRevision: 1,
        enabledActionIds: ["move_to_tile", "cancel_active_execution"],
        snapshot: {
          revision: 3,
          location: "Farm",
          tile: { x: 1, y: 2 },
          discoveryRadius: 6,
          stamina: 100,
          exhausted: false,
          health: 100,
          actionable: true,
          capabilities: ["move_to_tile", "cancel_active_execution"],
          catalogRevision: 1,
          enabledActionIds: ["move_to_tile", "cancel_active_execution"],
          presentationLocale: "en-US",
          timeOfDay: 600,
          dayOfMonth: 1,
          seasonIndex: 0,
          year: 1,
          weather: "sunny",
          activeExecution: null,
        },
        latestReceipt: null,
        latestReasonCode: null,
        catalogRegistrations: TEST_MOD_REGISTRATIONS,
      };
    },
    async execute(request) {
      assert.equal(request.expectedRevision, 3);
      assert.equal(request.action, "move_to_tile");
      return receipt;
    },
    async cancel() {
      return receipt;
    },
  };
  const admission = testAdmission(integration);
  const move = createStardewActionTools(integration, undefined, () => admission).find(
    (candidate) => candidate.name === "stardew_move_to_tile",
  )!;
  assert.ok(move);
  const result = await move.execute(
    "test",
    { x: 3, y: 4, requestId: "request_01", idempotencyKey: "idempotency_01" },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  assert.match(result.content[0]?.type === "text" ? result.content[0].text : "", /"state":"accepted"/);
  assert.doesNotMatch(result.content[0]?.type === "text" ? result.content[0].text : "", /succeeded/);
});

test("each executable action obtains a fresh runtime admission immediately before the bridge write", async () => {
  const admittedOwners: string[] = [];
  const integration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    state: {
      connected: true,
      sessionId: "session",
      capabilities: ["move_to_tile"],
      catalogRevision: 1,
      enabledActionIds: ["move_to_tile"],
      snapshot: {
        revision: 1,
        location: "Farm",
        tile: { x: 0, y: 0 },
        discoveryRadius: 6,
        stamina: 1,
        exhausted: false,
        health: 1,
        actionable: true,
        capabilities: ["move_to_tile"],
        catalogRevision: 1,
        enabledActionIds: ["move_to_tile"],
        presentationLocale: "en-US",
        timeOfDay: 600,
        dayOfMonth: 1,
        seasonIndex: 0,
        year: 1,
        weather: "sunny",
        activeExecution: null,
      },
      latestReceipt: null,
      latestReasonCode: null,
      catalogRegistrations: TEST_MOD_REGISTRATIONS,
    },
    async execute(request: { requestId: string }) {
      return {
        requestId: request.requestId,
        executionId: "execution_01",
        actionId: "move_to_tile",
        state: "accepted",
        reasonCode: "accepted",
        revision: 1,
        evidence: {},
      };
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  } as MoveCapableIntegration;
  let count = 0;
  const tools = createStardewActionTools(integration, undefined, () => {
    const ownerId = `owner_${++count}`;
    return {
      owner: { ownerId, epoch: 0 },
      observer: {
        beforeWrite: () => {
          admittedOwners.push(ownerId);
        },
        bindReceipt: () => undefined,
        markUncertain: () => undefined,
        markAuthoritativelyRejected: () => undefined,
      },
      cancelExact: async () => {
        throw new Error("unused");
      },
    };
  });
  const moveTool = tools.find((candidate) => candidate.name === "stardew_move_to_tile");
  assert.ok(moveTool);
  await moveTool!.execute("one", { x: 1, y: 1 }, new AbortController().signal, () => undefined, {} as never);
  await moveTool!.execute("two", { x: 2, y: 2 }, new AbortController().signal, () => undefined, {} as never);
  assert.deepEqual(admittedOwners, ["owner_1", "owner_2"]);
});

test("game action awaits admission beforeWrite before calling the bridge", async () => {
  let executeCalls = 0;
  const beforeWrite = deferred();
  const integration = moveIntegration(async (request) => {
    executeCalls++;
    return {
      requestId: request.requestId,
      executionId: "execution_before_write_01",
      actionId: "move_to_tile",
      state: "accepted",
      reasonCode: "accepted",
      revision: 3,
      evidence: null,
    };
  });
  const move = createStardewActionTools(integration, undefined, () => ({
    owner: { ownerId: "test_owner", epoch: 1 },
    observer: {
      beforeWrite: () => beforeWrite.promise,
      bindReceipt: () => undefined,
      markUncertain: () => undefined,
      markAuthoritativelyRejected: () => undefined,
    },
    cancelExact: async () => {
      throw new Error("unused");
    },
  })).find((candidate) => candidate.name === "stardew_move_to_tile")!;
  assert.ok(move);

  const invocation = move.execute("test", { x: 3, y: 4 }, new AbortController().signal, () => undefined, {} as never);
  await Promise.resolve();
  assert.equal(executeCalls, 0);
  beforeWrite.resolve();
  await invocation;
  assert.equal(executeCalls, 1);
});

test("game action awaits markUncertain after a bridge execute failure", async () => {
  // A failure that is NOT an authoritative Mod refusal leaves the write outcome
  // unknown, so the dispatch must be settled as uncertain before the caller is
  // told anything. (A `bridge_rejected:*` refusal takes the other path: it proves
  // no write happened, so it is settled authoritatively instead - see the
  // native_denied case above.)
  let executeCalls = 0;
  let markUncertainCalls = 0;
  let invocationSettled = false;
  const markUncertain = deferred();
  const markUncertainStarted = deferred();
  const integration = moveIntegration(async () => {
    executeCalls++;
    throw new Error("bridge_disconnected:pipe_closed");
  });
  const move = createStardewActionTools(integration, undefined, () => ({
    owner: { ownerId: "test_owner", epoch: 1 },
    observer: {
      beforeWrite: () => undefined,
      bindReceipt: () => undefined,
      markUncertain: () => {
        markUncertainCalls++;
        markUncertainStarted.resolve();
        return markUncertain.promise;
      },
      markAuthoritativelyRejected: () => undefined,
    },
    cancelExact: async () => {
      throw new Error("unused");
    },
  })).find((candidate) => candidate.name === "stardew_move_to_tile")!;
  assert.ok(move);

  const invocation = move
    .execute("test", { x: 3, y: 4 }, new AbortController().signal, () => undefined, {} as never)
    .then((result) => {
      invocationSettled = true;
      return result;
    });
  await markUncertainStarted.promise;
  assert.equal(executeCalls, 1);
  assert.equal(markUncertainCalls, 1);
  assert.equal(invocationSettled, false);
  markUncertain.resolve();
  const result = await invocation;
  assert.equal(invocationSettled, true);
  // The caller must be told the outcome is unknown, not that nothing happened.
  assert.equal((result.details as { reasonCode?: string }).reasonCode, "write_unknown:bridge_disconnected:pipe_closed");
  assert.equal((result.details as { writePhase?: string }).writePhase, "write_unknown");
  assert.match(result.content[0]?.type === "text" ? result.content[0].text : "", /Game action outcome is unknown/);
});

test("model-facing tools never expose active-execution cancellation", () => {
  const integration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    state: {
      connected: true,
      sessionId: "session",
      capabilities: ["cancel_active_execution"],
      catalogRevision: 1,
      enabledActionIds: ["cancel_active_execution"],
      snapshot: null,
      latestReceipt: null,
      latestReasonCode: null,
      catalogRegistrations: TEST_MOD_REGISTRATIONS,
    },
    async execute() {
      throw new Error("unused");
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  } as MoveCapableIntegration;
  const tools = createStardewActionTools(integration, undefined, () => {
    throw new Error("must_not_admit");
  });
  assert.equal(
    tools.some((tool) => tool.name === "stardew_cancel_active_execution"),
    false,
  );
});

test("the narrowed stop primitive refuses past the cancel point, and stops inside it", async () => {
  // The owner's ruling: a generic cancel stays refused, and the model gets ONE narrowed control that is bound to
  // the execution the latest observation named and to the phase that observation reported.
  const withActive = (activeExecution: Readonly<Record<string, unknown>> | null, cancellations: string[]) => ({
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    state: {
      connected: true,
      sessionId: "session",
      capabilities: ["cancel_active_execution", "move_to_tile"],
      catalogRevision: 1,
      enabledActionIds: ["cancel_active_execution", "move_to_tile"],
      snapshot: {
        revision: 7,
        location: "Farm",
        discoveryRadius: 6,
        tile: { x: 1, y: 2 },
        stamina: 100,
        exhausted: false,
        health: 100,
        actionable: activeExecution === null,
        capabilities: ["cancel_active_execution", "move_to_tile"],
        catalogRevision: 1,
        enabledActionIds: ["cancel_active_execution", "move_to_tile"],
        presentationLocale: "en-US",
        timeOfDay: 600,
        dayOfMonth: 1,
        seasonIndex: 0,
        year: 1,
        activeExecution,
      },
      latestReceipt: null,
      latestReasonCode: null,
      catalogRegistrations: TEST_MOD_REGISTRATIONS,
    },
    async execute() {
      throw new Error("unused");
    },
    async cancel(requestId: string, executionId: string, reasonCode: string) {
      cancellations.push(`${requestId}|${executionId}|${reasonCode}`);
      return {
        executionId,
        requestId,
        actionId: "move_to_tile",
        state: "cancelled",
        reasonCode,
        revision: 8,
        evidence: null,
      };
    },
  });

  const stopOf = (integration: ReturnType<typeof withActive>) => {
    const tools = createStardewActionTools(
      integration as never,
      undefined,
      () =>
        ({
          state: () => "admitted",
        }) as never,
    );
    const tool = tools.find((candidate) => candidate.name === "stardew_stop_action");
    assert.ok(tool, "the narrowed control must be mounted");
    return tool!;
  };

  // INSIDE the approach: the stop is sent, with the identity the observation carried and the model's reason code.
  {
    const cancellations: string[] = [];
    const tool = stopOf(
      withActive(
        {
          executionId: "exec_1",
          requestId: "req_1",
          action: "move_to_tile",
          state: "accepted",
          reasonCode: "accepted",
          evidence: null,
          ownerKind: "body_owned_by_movement",
          interruptible: true,
          phase: "approaching",
          cancelSafe: true,
        },
        cancellations,
      ),
    );
    await tool.execute("t", {}, new AbortController().signal, () => undefined, {} as never);
    assert.deepEqual(cancellations, ["req_1|exec_1|model_stop_requested"]);
  }

  // PAST the cancel point: refused by name and NOTHING is sent - a doomed request would be a vague failure.
  {
    const cancellations: string[] = [];
    const tool = stopOf(
      withActive(
        {
          executionId: "exec_2",
          requestId: "req_2",
          action: "navigate_to_destination",
          state: "accepted",
          reasonCode: "accepted",
          evidence: null,
          ownerKind: "body_owned_by_navigation",
          interruptible: false,
          phase: "committed",
          cancelSafe: false,
        },
        cancellations,
      ),
    );
    const result = await tool.execute("t", {}, new AbortController().signal, () => undefined, {} as never);
    assert.deepEqual(cancellations, [], "the request must not be sent at all");
    assert.match(String((result.details as { reasonCode?: string }).reasonCode), /^action_past_cancel_point/);
    // The diagnosis travels with the refusal, so the Agent is told WHICH phase made it unsafe.
    assert.match(String((result.details as { reasonCode?: string }).reasonCode), /phase=committed;cancel_safe=false/);
  }

  // A Mod that does not report the phase at all is treated as not-stoppable rather than assumed stoppable.
  {
    const cancellations: string[] = [];
    const tool = stopOf(
      withActive(
        {
          executionId: "exec_3",
          requestId: "req_3",
          action: "move_to_tile",
          state: "accepted",
          reasonCode: "accepted",
          evidence: null,
        },
        cancellations,
      ),
    );
    const result = await tool.execute("t", {}, new AbortController().signal, () => undefined, {} as never);
    assert.deepEqual(cancellations, []);
    assert.match(String((result.details as { reasonCode?: string }).reasonCode), /phase=unknown/);
  }

  // Nothing to stop is its own named refusal, not a silent success.
  {
    const cancellations: string[] = [];
    const tool = stopOf(withActive(null, cancellations));
    const result = await tool.execute("t", {}, new AbortController().signal, () => undefined, {} as never);
    assert.equal((result.details as { reasonCode?: string }).reasonCode, "no_active_execution");
  }
});

test("action tools fail closed without runtime-owned dispatch admission", () => {
  const integration = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    state: {
      connected: true,
      sessionId: "session",
      capabilities: ["move_to_tile"],
      catalogRevision: 1,
      enabledActionIds: ["move_to_tile"],
      snapshot: null,
      latestReceipt: null,
      latestReasonCode: null,
      catalogRegistrations: TEST_MOD_REGISTRATIONS,
    },
    async execute() {
      throw new Error("must_not_execute");
    },
    async cancel() {
      throw new Error("must_not_cancel");
    },
  } as MoveCapableIntegration;
  assert.deepEqual(createStardewActionTools(integration, undefined), []);
});

test("a failed observation refresh is named in the CONTENT, not hidden in details", async () => {
  // Measured 2026-10-18 (run g43cross): between three 60-second action timeouts the Agent called stardew_observe, the
  // refresh timed out, and it received an ordinary-looking snapshot from revision 383 - so it kept acting on stale
  // coordinates and amplified the cascade. The failure was present only in details.refreshError, which the model does
  // not read as a fact about the world. A refresh that FAILED while the connection is still attached is exactly the
  // deadlock signal, and it has to appear where the model looks.
  const snapshot = { revision: 383, location: "Farm", tileX: 50, tileY: 26 };
  const integration = {
    state: { connected: true, snapshot, latestReasonCode: null, latestReceipt: null },
    observe: async () => {
      throw new Error("bridge_response_timeout");
    },
  };
  const tools = createStardewObservationTools(integration as never);
  const observe = tools.find((tool) => tool.name === "stardew_observe");
  assert.ok(observe !== undefined);
  const result = await observe.execute("t", {}, new AbortController().signal, () => {}, {} as never);
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  assert.match(text, /STALE SNAPSHOT/u, "the content must say the snapshot could not be refreshed");
  assert.match(text, /bridge_response_timeout/u, "and it must name why");
  assert.equal((result.details as { refresh?: string }).refresh, "cached");
  assert.equal((result.details as { reasonCode?: string }).reasonCode, "available_cached_after_failed_refresh");
  // The data is still there, so a reader that understood the warning can use it.
  assert.match(text, /383/u);
});

// ---------------------------------------------------------------------------------------------------------------
// `stardew_observe` with a SELECTION: the same published rows, filtered, with the omissions counted.
// ---------------------------------------------------------------------------------------------------------------

/** One observation carrying the shapes a strip question asks about, plus the environment the block also states. */
function selectionSnapshot(): Record<string, unknown> {
  const weeds = [60, 61, 62].flatMap((x) => [18, 19, 20, 21].map((y) => ({ targetId: `weed_${x}_${y}`, x, y })));
  const twigs = [60, 61, 62].flatMap((x) => [10, 11].map((y) => ({ targetId: `grass_${x}_${y}`, x, y })));
  return {
    revision: 383,
    location: "Farm",
    discoveryRadius: 6,
    tile: { x: 61, y: 19 },
    stamina: 90,
    exhausted: false,
    health: 100,
    actionable: true,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    activeExecution: null,
    weedTargets: weeds,
    grassTargets: twigs,
    treeChopSourceTargets: [{ targetId: "stump_1", x: 60, y: 12, stump: true }],
  };
}

function selectionIntegration(): {
  tools: ReturnType<typeof createStardewObservationTools>;
  refresh: () => number;
  looks: () => readonly string[];
} {
  let refreshes = 0;
  const looks: string[] = [];
  const integration = {
    state: { connected: true, snapshot: selectionSnapshot(), latestReasonCode: null, latestReceipt: null },
    observe: async (look: string) => {
      refreshes += 1;
      looks.push(look);
    },
  };
  return {
    tools: createStardewObservationTools(integration as never),
    refresh: () => refreshes,
    looks: () => looks,
  };
}

/**
 * The Mod's answer to a POINT question: one row per named tile, and the far tile at (999,1) a mature tree.
 *
 * The tree is the point of the fixture: the published snapshot this session holds has no row within twenty tiles of
 * (999,1), so an answer that carries that tile can only have been READ, not filtered out of the window.
 */
function pointsAnswer(points: readonly Readonly<{ x: number; y: number }>[]): TileAreaResult {
  const first = points[0] ?? { x: 0, y: 0 };
  return {
    status: "answered",
    detail: `inspect_tiles_points:${String(points.length)}`,
    x: first.x,
    y: first.y,
    w: points.length,
    h: 1,
    location: "Farm",
    revision: 383,
    areaLimit: 4096,
    rows: points.map((point) => {
      const tree = point.x === 999;
      return {
        x: point.x,
        y: point.y,
        tillable: !tree,
        occupant: tree ? "tree" : "none",
        occupantKind: tree ? "tree" : "none",
        hoed: false,
        watered: false,
        crop: false,
        passable: !tree,
        surface: tree ? "grass" : "soil",
        treeSpecies: tree ? "Oak" : null,
        treeGrowthStage: tree ? 5 : null,
        treeMoss: tree ? true : null,
        treeStump: tree ? false : null,
        treeTapped: tree ? false : null,
        detail: null,
        observedAtRevision: 383,
      };
    }),
    omitted: 0,
  };
}

/** The same session, with the point channel mounted: every named tile comes back read. */
function pointReadingIntegration(asked: TileAreaQuery[]): ReturnType<typeof createStardewObservationTools> {
  const integration = {
    state: { connected: true, snapshot: selectionSnapshot(), latestReasonCode: null, latestReceipt: null },
    observe: async () => {},
    tileArea: async (request: TileAreaQuery): Promise<TileAreaResult> => {
      asked.push(request);
      assert.ok("tiles" in request, "this session is asked about points; a rectangle would be another question");
      return pointsAnswer(request.tiles);
    },
  };
  return createStardewObservationTools(integration as never);
}

const selectionExecute = async (tools: ReturnType<typeof createStardewObservationTools>, params: unknown) => {
  const observe = tools.find((tool) => tool.name === "stardew_observe");
  assert.ok(observe !== undefined);
  const result = await observe.execute("t", params as never, new AbortController().signal, () => {}, {} as never);
  return {
    text: result.content[0]?.type === "text" ? result.content[0].text : "",
    details: result.details as {
      selection?: {
        verdict?: string;
        tiles?: { named?: number; withRows?: number; empty?: number; unreadable?: number };
        kinds?: readonly { kind: string; count: number; shown: readonly unknown[]; omitted: number }[];
        text?: string;
      } | null;
      selectionGate?: string | null;
      reasonCode?: string;
      snapshotJson?: string | null;
    },
  };
};

test("stardew_observe answers the rectangle it was given, and stops re-appending the whole world", async () => {
  const { tools, refresh, looks } = selectionIntegration();
  const { text, details } = await selectionExecute(tools, {
    select: [{ x: { from: 60, to: 62 }, y: { from: 18, to: 20 }, kinds: ["weedTargets", "grassTargets"] }],
  });
  assert.equal(refresh(), 1, "a selection is answered from a fresh observation, not from a stale cache");
  assert.deepEqual(
    looks(),
    [OBSERVATION_LOOK.full],
    "and the reading it takes is the full census, so the host's own snapshot is as fresh as the rows she read",
  );
  assert.match(text, /选中（revision 383）/u, `the answer says what was selected and which revision: ${text}`);
  assert.match(text, /杂草 9/u, `the 3x3 weeds of the rectangle are counted: ${text}`);
  assert.match(text, /没有重读世界/u, "and it says the filter re-reads none of the rows from the world");
  // A LOCAL QUESTION IS ANSWERED BY ITS OWN AREA. MEASURED `multiplayer-loop-1d1b05d0`: twenty rectangle reads of one
  // day each re-appended roughly 1.4 KB of the global `<world-state>` - about 28 KB of repetition - and the tail of that
  // block (crops wanting water, crops ready) pulled her attention off the gap she had just read. The block is the turn's
  // own opening HUD, not part of the answer to "what is on these nine tiles".
  assert.equal(text.includes("<world-state>"), false, `a local read does not re-state the whole world: ${text}`);
  assert.equal(text.includes("位置: 农场"), false, "not even the environment line the global block carries");
  // WHERE THAT BLOCK IS STILL READ is the schema she is handed before the call, stated once rather than repeated back in
  // every answer.
  const description = tools.find((tool) => tool.name === "stardew_observe")?.description ?? "";
  assert.match(
    description,
    /No args returns[^.]*whole `<world-state>`/u,
    `the description says which call still states the world: ${description}`,
  );
  // The rows of the world block are NOT printed beside the selection's rows: a twig outside the rectangle never appears.
  assert.equal(text.includes("(61,10)"), false, "a twig outside the rectangle is not printed at all");
  // WHAT THE LOCAL ANSWER DOES NOT CHANGE: the snapshot it was built against is still the whole published world, which is
  // what `stardew_plan_work` loops over.
  assert.match(
    details.snapshotJson ?? "",
    /weedTargets/u,
    "the observation's own snapshot still carries every published family",
  );
  assert.equal(details.selection?.tiles?.named, 9);
  assert.equal(details.selection?.tiles?.unreadable, 0);
  assert.equal(
    details.selection?.kinds?.find((kind) => kind.kind === "weedTargets")?.count,
    9,
    "the structured answer carries the kind's count",
  );
  assert.match(
    details.selectionGate ?? "",
    /^observations examined [1-9]\d* · kinds [1-9]\d* · disagreeing 0$/u,
    `the gate prints its own population and verdict: ${details.selectionGate}`,
  );
});

test("a bare stardew_observe still states the whole world block", async () => {
  // THE NEGATIVE HALF OF THE RULE: the world block did not stop existing, it stopped riding every local answer. The
  // no-argument call is where it is read, and it is what the answer above points her to.
  const { tools } = selectionIntegration();
  const { text } = await selectionExecute(tools, {});
  assert.match(text, /^<world-state>$/mu, `the no-argument observation is the global block: ${text}`);
  assert.match(text, /位置: 农场/u, `and it still states the environment: ${text}`);
  assert.match(text, /<\/world-state>$/mu, `and the block is closed by its own name: ${text}`);
});

test("stardew_observe enumerates tiles: the named points are READ wherever they stand, not filtered out of the window", async () => {
  // Measured 2026-12-05 (`cadc09cb`, line 24): two tree coordinates were named with `tiles` and both came back 未覆盖,
  // because the enumeration was answered out of the six-tile published snapshot. A coordinate the model wrote down is a
  // question the map can answer wherever it stands, so the enumeration IS a read - one request, exactly its points.
  const asked: TileAreaQuery[] = [];
  const tools = pointReadingIntegration(asked);
  const { text, details } = await selectionExecute(tools, {
    tiles: [
      [60, 18],
      [999, 1],
    ],
  });
  assert.deepEqual(
    asked,
    [
      {
        tiles: [
          { x: 60, y: 18 },
          { x: 999, y: 1 },
        ],
      },
    ],
    "the points the model named are the whole request: no rectangle, no box drawn around them",
  );
  assert.equal(details.selection?.tiles?.named, 2);
  assert.equal(details.selection?.tiles?.withRows, 1, "the far tree was read");
  assert.equal(details.selection?.tiles?.empty, 1, "and the bare tile came back MEASURED EMPTY, not unreadable");
  assert.equal(details.selection?.tiles?.unreadable, 0, "a named tile is not 未覆盖: the map answered it");
  assert.equal(text.includes("未覆盖"), false, text);
  assert.match(text, /\(999,1\)/u, `the far tile's own facts are in the answer: ${text}`);
  assert.match(text, /Oak/u, `and the tree that stands there is named: ${text}`);
  // A point read is a local question too, and an answer about two named tiles is not where the whole world is re-stated.
  assert.equal(text.includes("<world-state>"), false, `the named tiles are the whole answer: ${text}`);
});

test("a point read's refusals carry the one remedy this shape has: fewer points, or a coordinate on the map", async () => {
  const points = [
    [20, 5],
    [30, 7],
  ] as const;
  const refused = (status: "off_map" | "answer_too_large") => async (request: TileAreaQuery) => {
    const asked = "tiles" in request ? request.tiles : [];
    return {
      status,
      detail:
        status === "off_map"
          ? "inspect_tiles_off_map:(20,5):map=20x20"
          : "inspect_tiles_answer_too_large:152651:2:reduce_the_tile_count",
      x: asked[0]?.x ?? 0,
      y: asked[0]?.y ?? 0,
      w: asked.length,
      h: 1,
      location: null,
      revision: 383,
      areaLimit: 4096,
      rows: null,
      omitted: 0,
    } satisfies TileAreaResult;
  };
  const cases = [
    { integration: {}, code: "tile_area_query_unavailable", remedy: /只按 `kinds` 过滤/u },
    {
      integration: { tileArea: refused("off_map") },
      code: "observation_points_refused:off_map:2:4096",
      remedy: /地图边界/u,
    },
    {
      integration: { tileArea: refused("answer_too_large") },
      code: "observation_points_refused:answer_too_large:2:4096",
      remedy: /把点数减少/u,
    },
  ];
  for (const { integration, code, remedy } of cases) {
    const tools = createStardewObservationTools({
      ...integration,
      state: { connected: true, snapshot: selectionSnapshot(), latestReasonCode: null, latestReceipt: null },
      observe: async () => {},
    } as never);
    const { text, details } = await selectionExecute(tools, { tiles: points });
    assert.ok(text.startsWith(code), `"${code}" names the refusal, got: ${text}`);
    assert.equal(details.reasonCode, code);
    assert.match(text, remedy, `and the remedy this shape has, not a rectangle's: ${text}`);
    assert.equal(details.selection, null, "a refusal publishes no answer");
  }
});

test("stardew_observe limits how many rows a kind lists, and counts the rest", async () => {
  const { tools } = selectionIntegration();
  const { text, details } = await selectionExecute(tools, {
    select: [{ x: { from: 60, to: 62 }, y: { from: 18, to: 21 }, kinds: ["weedTargets"] }],
    limit: 2,
  });
  const weeds = details.selection?.kinds?.find((kind) => kind.kind === "weedTargets");
  assert.equal(weeds?.count, 12);
  assert.equal(weeds?.shown.length, 2);
  assert.equal(weeds?.omitted, 10);
  assert.match(text, /其余 10 格未列出/u, `the ten rows the limit dropped are counted: ${text}`);
});

test("a selection is a NEW question about the same revision, so the unchanged shortcut cannot swallow it", async () => {
  const { tools } = selectionIntegration();
  const first = await selectionExecute(tools, { select: [{ kinds: ["weedTargets"] }] });
  assert.match(first.text, /杂草 12/u);
  const second = await selectionExecute(tools, { select: [{ kinds: ["weedTargets"] }] });
  assert.match(second.text, /选中（revision 383）/u, `a repeat selection still answers: ${second.text}`);
  assert.match(second.text, /杂草 12/u);
  // The world block's own shortcut still exists: a plain observation of the same revision says it has not changed.
  const plainFirst = await selectionExecute(tools, {});
  assert.match(
    plainFirst.text,
    /位置: 农场/u,
    `the first plain observation still states the world: ${plainFirst.text}`,
  );
  const plainSecond = await selectionExecute(tools, {});
  assert.match(plainSecond.text, /世界没有变化/u);
});

test("plain stardew_observe does not say unchanged when world state changes without a revision bump (8ff0ad80 rev 19)", async () => {
  const state = {
    connected: true,
    latestReasonCode: null,
    latestReceipt: null,
    snapshot: {
      ...selectionSnapshot(),
      revision: 19,
      location: "BusStop",
      timeOfDay: 2600,
      dayOfMonth: 5,
      seasonIndex: 0,
      year: 1,
      actorDispositionKind: "pass_out",
      pendingLevelUps: [] as string[],
    } as Record<string, unknown>,
  };
  const tools = createStardewObservationTools({
    state,
    observe: async () => undefined,
  } as never);

  const night = await selectionExecute(tools, {});
  assert.match(night.text, /revision 19/u);
  assert.match(night.text, /巴士站/u);

  const stillNight = await selectionExecute(tools, {});
  assert.match(stillNight.text, /自 revision 19 以来世界没有变化/u);
  assert.match(stillNight.text, /不要连续调用 stardew_observe/u);

  state.snapshot = {
    ...selectionSnapshot(),
    revision: 19,
    location: "FarmHouse",
    timeOfDay: 600,
    dayOfMonth: 6,
    seasonIndex: 0,
    year: 1,
    actionable: false,
    actorDispositionKind: "modal",
    actorDispositionDetail: "LevelUpMenu",
    actorDispositionActionOwned: false,
    pendingLevelUps: ["3@1"],
  };

  const morning = await selectionExecute(tools, {});
  assert.doesNotMatch(
    morning.text,
    /没有变化/u,
    `changed world at same revision must publish fresh world-state: ${morning.text}`,
  );
  assert.match(morning.text, /农舍/u);
  assert.match(morning.text, /LevelUpMenu/u);
});

test("a selection the rows do not have is refused BY NAME, before the bridge is asked", async () => {
  const { tools, refresh } = selectionIntegration();
  // ONE CASE PER REFUSAL ARM of `readObservationSelection`, which is read in this order: the top-level vocabulary, then
  // `limit`, then the conditions (their own vocabulary, the rectangle's two halves, its axes and its families), then the
  // enumerated tiles, and only then the size the two halves together cover. The table is hand-written rather than
  // derived - the codes are template strings the module emits, not a declared union - so a NEW arm has to be added
  // here by hand; the case that would catch a reordering is `limit` and `select` both being wrong.
  const refused = [
    [{ region: { x0: 60, y0: 18, x1: 62, y1: 20 } }, "observation_selection_unknown_key:region"],
    [[], "invalid_tool_parameters"],
    [{ limit: 0 }, "observation_selection_limit_invalid:0"],
    // Both halves wrong at once: this is the case that catches a reordering, because it names the arm the order
    // promises to reach FIRST.
    [{ limit: 0, select: [] }, "observation_selection_limit_invalid:0"],
    [
      { limit: OBSERVATION_SELECTION_ROWS_LIMIT_MAX + 1 },
      `observation_selection_limit_invalid:${String(OBSERVATION_SELECTION_ROWS_LIMIT_MAX + 1)}`,
    ],
    [{ select: [{ kinds: ["weeds"] }] }, "observation_selection_unknown_kind:weeds"],
    [
      { select: [{ x: { from: 0, to: 1 }, y: { from: 0, to: 1 }, kinds: ["weedTargets", "nope"] }] },
      "observation_selection_unknown_kind:nope",
    ],
    [{ select: ["weeds"] }, "observation_selection_axis_invalid:select"],
    [{ select: [{ x: { from: 60, to: 62 } }] }, "observation_selection_axis_partial:y"],
    [{ select: [{ x: { from: 62, to: 60 }, y: { from: 18, to: 20 } }] }, "observation_selection_axis_invalid:x"],
    [{ select: [{ x: { from: 0, to: 1, step: 0 }, y: { from: 0, to: 1 } }] }, "observation_selection_axis_invalid:x"],
    [{ select: [{ x: { from: 0, to: 1 }, y: { from: 2 } }] }, "observation_selection_axis_invalid:y"],
    [
      { select: [{ x: { from: 60, to: 62 }, y: { from: 18, to: 20 }, step: 2 }] },
      "observation_selection_unknown_key:select.step",
    ],
    [{ select: [] }, "observation_selection_empty"],
    // The conditions are read before the tiles: an empty `select` beside a malformed tile answers the `select`.
    [{ select: [], tiles: [[0, 0.5]] }, "observation_selection_empty"],
    [{ tiles: [] }, "observation_selection_empty"],
    [
      { select: Array.from({ length: 9 }, () => ({ kinds: ["weedTargets"] })) },
      "observation_selection_too_many_ranges:9:8",
    ],
    [
      { select: [{ kinds: Array.from({ length: 13 }, () => "weedTargets") }] },
      "observation_selection_too_many_kinds:13:12",
    ],
    [{ tiles: [[0, 0.5]] }, "observation_selection_tile_invalid:[0,0.5]"],
    [{ tiles: [[0, 0], [0]] }, "observation_selection_tile_invalid:[0]"],
    [{ tiles: Array.from({ length: 33 }, () => [0, 0]) }, "observation_selection_too_many_tiles:33:32"],
    [
      { select: [{ x: { from: 0, to: 1000 }, y: { from: 0, to: 1000 } }] },
      "observation_selection_too_many_tiles:1002001:4096",
    ],
  ] as const;
  for (const [params, code] of refused) {
    const { text, details } = await selectionExecute(tools, params);
    assert.ok(text.startsWith(code), `"${JSON.stringify(params)}" is refused by its own name, got: ${text}`);
    assert.equal(details.reasonCode, code);
    assert.ok(text.length > code.length + 4, `the refusal names the way out, not only the code: ${text}`);
  }
  assert.equal(refresh(), 0, "a refused selection costs no bridge round trip");
});

/**
 * THE FACT LIVES ON THE OTHER SURFACE, AND THE REFUSAL SAYS WHERE.
 *
 * <p>
 * A model asked `stardew_observe` for `kinds: ["toolSlots"]` and was told only that the name was wrong
 * (`observation_selection_unknown_kind:toolSlots`, blind eval). `toolSlots` is not a world row: it is one of the
 * ACTOR's own facts, and the observation payload publishes it as `snapshot.toolSlots` (`boundObservedSnapshot` copies
 * it through untouched), so a refusal that only lists row families sends the model looking for a spelling it will never
 * find.
 * </p>
 * <p>
 * THE CALL THE REMEDY MAY NOT PRINT: `stardew_look_up`'s subject schema is exactly `LOOKUP_SUBJECTS`, and the runtime
 * validates a call against it before `execute` runs, so `{ subject: "toolSlots" }` is refused as a schema violation.
 * Naming it would replace one refusal with another.
 * </p>
 */
test("an unknown kind that names one of the actor's own facts is refused with where that fact is read", async () => {
  const { tools, refresh } = selectionIntegration();
  const { text, details } = await selectionExecute(tools, { select: [{ kinds: ["toolSlots"] }] });
  assert.ok(text.startsWith("observation_selection_unknown_kind:toolSlots"), text);
  assert.equal(details.reasonCode, "observation_selection_unknown_kind:toolSlots");
  assert.match(
    text,
    /snapshot\.toolSlots/u,
    `the fact is already in the observation the model holds, and the refusal has to say so: ${text}`,
  );
  assert.match(text, /`stardew_look_up`/u, `and it names the surface that answers the actor's own facts: ${text}`);
  assert.equal(
    text.includes('subject: "toolSlots"'),
    false,
    `a subject the tool's own schema refuses is not a remedy: ${text}`,
  );
  assert.equal(refresh(), 0, "a refused selection costs no bridge round trip");
});

test("an unknown kind that IS an advertised lookup subject is refused with that exact call", async () => {
  const { tools } = selectionIntegration();
  const { text } = await selectionExecute(tools, { select: [{ kinds: ["inventory"] }] });
  assert.ok(text.startsWith("observation_selection_unknown_kind:inventory"), text);
  assert.match(
    text,
    /`stardew_look_up\(\{ subject: "inventory" \}\)`/u,
    `the subject is advertised, so the refusal can name the call that works: ${text}`,
  );
});

test("a kind neither surface answers keeps the generic refusal", async () => {
  const { tools } = selectionIntegration();
  const { text } = await selectionExecute(tools, { select: [{ kinds: ["weeds"] }] });
  assert.ok(text.startsWith("observation_selection_unknown_kind:weeds"), text);
  assert.equal(
    text.includes("stardew_look_up"),
    false,
    `a name neither surface carries is not sent to the other one: ${text}`,
  );
  assert.equal(text.includes("snapshot."), false, `and no fact of the actor's own is claimed to carry it: ${text}`);
});

/**
 * THE INVENTED WATER FAMILY, REPLAYED: the recording is
 * `observation_selection_unknown_kind:fishableWaterTiles`.
 *
 * <p>
 * IT IS NOT `toolSlots` ONE FAMILY OVER, and the difference decides what the answer owes. `toolSlots` is a fact the
 * observation really carries, so that branch can point at `snapshot.toolSlots`. `fishableWaterTiles` is in NEITHER
 * declaration: no payload key has that name and no row family does either - it is a name the model invented in the shape
 * of the real ones, reaching for `waterTargets` (`可下竿的水面`). So there is no single key to name, and the answer that
 * only said "eight families, for example" was right about `waterTargets` by DECLARATION ORDER: it happened to be third.
 * </p>
 * <p>
 * SO THE PROPERTY IS THE WHOLE CLOSED SET, and it is read from the table rather than typed here. The red this case was
 * written against is a family moving: with `waterTargets` behind eight others, the same refusal named no water family at
 * all and the model is back to guessing an English compound.
 * </p>
 */
test("a kind neither surface answers is refused with every row family name, so the right one is reachable by reading", async () => {
  const { tools, refresh } = selectionIntegration();
  const { text, details } = await selectionExecute(tools, { select: [{ kinds: ["fishableWaterTiles"] }] });
  assert.ok(text.startsWith("observation_selection_unknown_kind:fishableWaterTiles"), text);
  assert.equal(details.reasonCode, "observation_selection_unknown_kind:fishableWaterTiles");
  const families = Object.keys(TARGET_FAMILY_LABELS);
  assert.ok(
    families.length > 8,
    `blocked: examined ${String(families.length)} row families, so a sample of eight is not the set`,
  );
  const missing = families.filter((family) => !text.includes(family));
  assert.deepEqual(
    missing,
    [],
    `the answer names ${String(families.length - missing.length)} of ${String(families.length)} row families, and a name it does not print is one the caller can only guess: missing ${missing.join(", ")}`,
  );
  // The family the recording was reaching for is among them, and it is a payload key as well as a row family.
  assert.ok(Object.hasOwn(TARGET_FAMILY_LABELS, "waterTargets") && SNAPSHOT_KEYS.includes("waterTargets"));
  // NO PAYLOAD KEY IS CLAIMED for the invented name: the `toolSlots` branch would be a second lie here, because nothing in
  // the observation carries a `fishableWaterTiles`.
  assert.equal(
    text.includes("snapshot.fishableWaterTiles"),
    false,
    `a name neither declaration publishes is not a fact of the payload: ${text}`,
  );
  assert.equal(refresh(), 0, "a refused selection costs no bridge round trip");
});

test("the description the model reads tells a world row family from a fact about the actor", async () => {
  const { tools } = selectionIntegration();
  const observe = tools.find((tool) => tool.name === "stardew_observe");
  assert.ok(observe !== undefined);
  const description = observe.description;
  assert.match(
    description,
    /ROW families/u,
    `\`kinds\` is described as the world's rows, which is what it selects: ${description}`,
  );
  assert.match(
    description,
    /`stardew_look_up`/u,
    `the actor's own facts are described as the other surface's, not this tool's: ${description}`,
  );
  assert.match(
    description,
    /snapshot\.toolSlots/u,
    `and the description says where those facts already arrive: ${description}`,
  );
});

test("no selection is exactly today's observation", async () => {
  const { tools } = selectionIntegration();
  const { text, details } = await selectionExecute(tools, {});
  assert.match(text, /位置: 农场/u);
  assert.equal(text.includes("选中"), false, "the plain answer is the whole world block, unchanged");
  assert.equal(details.selection, null);
  assert.match(text, /\(61,10\)|草丛/u, `the world block still names the nearby families: ${text}`);
});

test("the SHAPE is what sends a selection to the world; a kind filter reads no tile", async () => {
  // THE DISPATCH BOUNDARY IS THE WHOLE MERGE. A rectangle and a list of points both name TILES, and a tile no family
  // published is one only the Mod can read; a kind filter names FAMILY ROWS, which this answer already holds. A
  // selection that quietly took the wrong path would either cost a round trip for a question the snapshot answers, or
  // answer a named tile from rows that never described it.
  const reads: TileAreaQuery[] = [];
  const answered = (request: TileAreaRequest): TileAreaResult => ({
    status: "answered",
    detail: null,
    x: request.x,
    y: request.y,
    w: request.w,
    h: request.h,
    location: "Farm",
    revision: 383,
    areaLimit: 100,
    rows: Array.from({ length: request.w * request.h }, (_unused, index) => ({
      x: request.x + (index % request.w),
      y: request.y + Math.floor(index / request.w),
      tillable: true,
      occupant: "none",
      occupantKind: "none",
      hoed: false,
      watered: false,
      crop: false,
      passable: true,
      surface: "soil",
      treeSpecies: null,
      treeGrowthStage: null,
      treeMoss: null,
      treeStump: null,
      treeTapped: null,
      detail: null,
      observedAtRevision: 383,
    })),
    omitted: 0,
  });
  const integration = {
    state: { connected: true, snapshot: selectionSnapshot(), latestReasonCode: null, latestReceipt: null },
    observe: async () => {},
    tileArea: async (request: TileAreaQuery) => {
      reads.push(request);
      if ("cursor" in request) throw new Error("a page token is the bridge's own and never reaches a tool");
      return "tiles" in request ? pointsAnswer(request.tiles) : answered(request);
    },
  };
  const tools = createStardewObservationTools(integration as never);

  const rectangle = await selectionExecute(tools, { select: [{ x: { from: 60, to: 62 }, y: { from: 18, to: 20 } }] });
  assert.deepEqual(
    reads,
    [{ x: 60, y: 18, w: 3, h: 3 }],
    "a rectangle is one read of the world, of exactly that shape",
  );
  assert.equal(rectangle.details.selection?.tiles?.named, 9, "and it names the tiles it read");
  const rectangleBucket = rectangle.details.selection?.kinds?.[0];
  assert.equal(
    rectangleBucket?.shown.length,
    9,
    "a rectangle without limit defaults up to 64 rows without truncating a 9-tile box",
  );
  assert.equal(rectangleBucket?.omitted, 0);
  // The RECTANGLE channel answered - asserted by the answer's own header rather than by the shape of the rows it
  // renders, because that rendering belongs to the vocabulary module this test only drives.
  assert.match(rectangle.text, /^矩形（revision 383）：3×3 = 9 格/u, rectangle.text);
  // THE OBSERVATION'S OWN SNAPSHOT IS HANDED TO THE RENDERER: the actor stands inside this 3x3 box, and the note under
  // the grid is the only thing that can say so - the grid itself is static ground by design.
  assert.match(rectangle.text, /框内角色：/u, `the character in the box is noted under the grid: ${rectangle.text}`);
  assert.match(
    rectangle.text,
    /以上全量 9 格已写入本次 snapshot\.observed/u,
    `the 2D rectangle answer must record observed coverage without action hints: ${rectangle.text}`,
  );
  // Defect family guard: `stardew_observe` must report pure world facts with zero per-action hints
  // (neither clearing mappings nor farming action names).
  const actionHints = [
    ...new Set([
      ...OCCUPANT_CLEARING_ACTIONS.flatMap((entry) => entry.actions),
      "till_soil",
      "plant_seed",
      "stardew_plan_work",
    ]),
  ];
  for (const action of actionHints) {
    assert.equal(
      rectangle.text.includes(action),
      false,
      `stardew_observe must stay pure observation without hinting action "${action}": ${rectangle.text}`,
    );
  }

  const filtered = await selectionExecute(tools, {
    select: [{ x: { from: 60, to: 62 }, y: { from: 18, to: 20 }, kinds: ["weedTargets"] }],
  });
  assert.equal(reads.length, 1, "a kind filter re-reads no tile: the rows it answers are already in hand");
  const filteredWeeds = filtered.details.selection?.kinds?.find((kind) => kind.kind === "weedTargets");
  assert.equal(filteredWeeds?.count, 9, "and the published rows still answer it");
  assert.equal(filteredWeeds?.shown.length, 6, "kind filter without limit keeps the compact default");
  const enumerated = await selectionExecute(tools, { tiles: [[60, 18]] });
  assert.deepEqual(
    reads[1],
    { tiles: [{ x: 60, y: 18 }] },
    "an enumerated tile without kinds is a live read too, of exactly the tile that was named",
  );
  assert.equal(enumerated.details.selection?.tiles?.named, 1);
});

test("stardew_observe rectangle query with kinds augments unreadable off-radius tiles via tileArea", async () => {
  const reads: TileAreaQuery[] = [];
  const offRadiusBox = { x: { from: 60, to: 62 }, y: { from: 21, to: 23 } };
  const snapshot = {
    ...selectionSnapshot(),
    // Tiles y=21..23 sit outside both selectionSnapshot's weed rows (y=18..20) and observedOnThisMap.
    observedOnThisMap: [],
  };
  const integration = {
    state: { connected: true, snapshot, latestReasonCode: null, latestReceipt: null },
    observe: async () => {},
    tileArea: async (request: TileAreaQuery): Promise<TileAreaResult> => {
      reads.push(request);
      if ("tiles" in request || "cursor" in request) throw new Error("expected rectangle read");
      return {
        status: "answered",
        detail: null,
        location: "Farm",
        revision: 383,
        areaLimit: 100,
        x: request.x,
        y: request.y,
        w: request.w,
        h: request.h,
        rows: Array.from({ length: request.w * request.h }, (_unused, index) => {
          const x = request.x + (index % request.w);
          const y = request.y + Math.floor(index / request.w);
          const isReadyKeg = x === 62 && y === 22;
          return {
            x,
            y,
            tillable: false,
            occupant: isReadyKeg ? "Keg (Ready: Coffee)" : "none",
            occupantKind: (isReadyKeg ? "object" : "none") as "object" | "none",
            hoed: false,
            hoeDirt: false,
            watered: false,
            crop: false,
            passable: !isReadyKeg,
            surface: "dirt" as const,
            treeSpecies: null,
            treeGrowthStage: null,
            treeMoss: null,
            treeStump: null,
            treeTapped: null,
            detail: isReadyKeg ? "Ready: Coffee" : null,
            observedAtRevision: 383,
          };
        }),
        omitted: 0,
      };
    },
  };
  const tools = createStardewObservationTools(integration as never);
  const { text, details } = await selectionExecute(tools, {
    select: [{ ...offRadiusBox, kinds: ["machineTargets"] }],
  });
  assert.deepEqual(
    reads,
    [{ x: 60, y: 21, w: 3, h: 3 }],
    "rectangle+kinds with unreadable tiles runs a single live tileArea read so off-radius Kegs/rocks cannot masquerade as missing",
  );
  assert.match(text, /Keg \(Ready: Coffee\)|62[,，]22/u, `real off-radius occupant must appear in answer: ${text}`);
  assert.match(text, /逐格实测补充/u, `tileArea augmentation note must appear in answer: ${text}`);
  assert.doesNotMatch(
    text,
    /去掉 kinds/u,
    `augmented answer already read the tiles and must not tell the model to retry without kinds: ${text}`,
  );
  assert.ok(details.selection !== null && details.selection !== undefined);

  // When tileArea refuses (e.g. off_map or answer_too_large), propagate the exact refusal and map bounds instead of swallowing it.
  const refusedKindsTools = createStardewObservationTools({
    state: { connected: true, snapshot, latestReasonCode: null, latestReceipt: null },
    observe: async () => {},
    tileArea: async (request: TileAreaQuery): Promise<TileAreaResult> => {
      if ("tiles" in request || "cursor" in request) throw new Error("expected rectangle read");
      return {
        status: "off_map",
        detail: "inspect_tiles_off_map:(36,0):map=3..77,2..64",
        location: "Farm",
        revision: 383,
        areaLimit: 4096,
        x: request.x,
        y: request.y,
        w: request.w,
        h: request.h,
        rows: [],
        omitted: 0,
      };
    },
  } as never);
  const refusedKinds = await selectionExecute(refusedKindsTools, {
    select: [{ x: { from: 36, to: 72 }, y: { from: 0, to: 26 }, kinds: ["soilTiles"] }],
  });
  assert.equal(refusedKinds.details.reasonCode, "observation_rectangle_refused:off_map:999:4096");
  assert.match(refusedKinds.text, /3\.\.77,2\.\.64/u, `off_map bounds must reach the model: ${refusedKinds.text}`);
  assert.doesNotMatch(
    refusedKinds.text,
    /去掉 kinds/u,
    `refused tileArea must not mislead with retry-without-kinds: ${refusedKinds.text}`,
  );

  // Multi-predicate select (crops + machines) with unreadable off-radius tiles augments EVERY box in turn.
  reads.length = 0;
  const multi = await selectionExecute(tools, {
    select: [
      { x: { from: 60, to: 62 }, y: { from: 21, to: 23 }, kinds: ["machineTargets"] },
      { x: { from: 68, to: 70 }, y: { from: 22, to: 23 }, kinds: ["cropTargets"] },
    ],
  });
  assert.deepEqual(
    reads,
    [
      { x: 60, y: 21, w: 3, h: 3 },
      { x: 68, y: 22, w: 3, h: 2 },
    ],
    "multi-predicate select with unreadable tiles augments each spatial box via tileArea",
  );
  assert.match(multi.text, /逐格实测补充/u);
});

test("stardew_interaction_catalog and stardew_search_interactions return bounded JSON without per-row boilerplate", async () => {
  const catalogRegistrations: ActionRegistration[] = ["move_to_tile", "till_soil", "water_crop", "harvest_crop"].map(
    (actionId) => ({
      actionId,
      familyId: "farming_crops",
      identityVersion: 1,
      lifecycle: "published",
      kind: "execution",
      descriptor: {
        argumentSchema: { x: { type: "integer" }, y: { type: "integer" } },
        outputFacts: {},
        resourceTemplate: { claims: [{ key: "embodied_actor", value: "ScopePlayer" }] },
        effect: "write",
        postcondition: { name: "native_action_postcondition" },
      },
    }),
  );
  const integration = {
    state: {
      connected: true,
      snapshot: { ...selectionSnapshot(), capabilities: catalogRegistrations.map((r) => r.actionId) },
      capabilities: catalogRegistrations.map((r) => r.actionId),
      catalogRegistrations,
      latestReasonCode: null,
      latestReceipt: null,
    },
    observe: async () => {},
  };
  const tools = createStardewObservationTools(integration as never);
  const catalog = tools.find((t) => t.name === "stardew_interaction_catalog")!;
  const search = tools.find((t) => t.name === "stardew_search_interactions")!;

  const catRes = await catalog.execute(
    "cat_1",
    { limit: 2, offset: 1 },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  const catText = catRes.content[0]?.type === "text" ? catRes.content[0].text : "";
  const catJson = JSON.parse(catText) as Record<string, unknown>;
  assert.equal(catJson.snapshotRevision, 383);
  assert.equal(catJson.location, "Farm");
  assert.equal(catJson.count, 4);
  assert.equal(catJson.omitted, 1);
  const catRows = catJson.actions as Record<string, unknown>[];
  assert.equal(catRows.length, 2);
  assert.deepEqual(
    catRows.map((r) => r.actionId),
    ["till_soil", "water_crop"],
  );
  for (const row of catRows) {
    assert.equal("availableNow" in row, false);
    assert.equal("snapshotRevision" in row, false);
    assert.equal("location" in row, false);
  }

  const searchRes = await search.execute(
    "srch_1",
    { query: "", limit: 2 },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  const searchText = searchRes.content[0]?.type === "text" ? searchRes.content[0].text : "";
  const searchJson = JSON.parse(searchText) as Record<string, unknown>;
  assert.equal(searchJson.count, 4);
  assert.equal(searchJson.omitted, 2);
  assert.equal((searchJson.actions as unknown[]).length, 2);
});

test("an empty search shows what the surface has, so a wrong vocabulary is not read as a missing capability", async () => {
  // MEASURED `multiplayer-loop-abbaa64a` (2026-12-05): she asked `清理 杂草 锄地 播种` — her own language — and the answer was
  // `{"match":"any_word","count":0,"omitted":0,"actions":[]}`. The catalogue's ids and labels are English ("cut_weeds",
  // "Cut a weed"), so no Chinese word can match, and her next turn was prose with no tool call. The surface could do all
  // three jobs; the answer said it could do none.
  const catalogRegistrations: ActionRegistration[] = ["move_to_tile", "till_soil", "water_crop", "harvest_crop"].map(
    (actionId) => ({
      actionId,
      familyId: "farming_crops",
      identityVersion: 1,
      lifecycle: "published",
      kind: "execution",
      descriptor: {
        argumentSchema: { x: { type: "integer" }, y: { type: "integer" } },
        outputFacts: {},
        resourceTemplate: { claims: [{ key: "embodied_actor", value: "ScopePlayer" }] },
        effect: "write",
        postcondition: { name: "native_action_postcondition" },
      },
    }),
  );
  const integration = {
    state: {
      connected: true,
      snapshot: { ...selectionSnapshot(), capabilities: catalogRegistrations.map((r) => r.actionId) },
      capabilities: catalogRegistrations.map((r) => r.actionId),
      catalogRegistrations,
      latestReasonCode: null,
      latestReceipt: null,
    },
    observe: async () => {},
  };
  const tools = createStardewObservationTools(integration as never);
  const search = tools.find((t) => t.name === "stardew_search_interactions")!;
  const respond = async (query: string) => {
    const result = await search.execute("s", { query }, new AbortController().signal, () => {}, {} as never);
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    return JSON.parse(text) as { match: string; count: number; sample?: { actionId: string; label: string }[] };
  };

  const empty = await respond("清理 杂草 锄地 播种");
  assert.equal(empty.count, 0, "no English word is in that query, so nothing matches");
  assert.equal(empty.match, "any_word");
  assert.ok(empty.sample !== undefined, "and the answer still shows what exists instead of only what does not");
  assert.equal(empty.sample.length, 4, "bounded by the sample size, here by the whole surface");
  assert.deepEqual(
    empty.sample.map((row) => row.actionId),
    ["move_to_tile", "till_soil", "water_crop", "harvest_crop"],
  );
  for (const row of empty.sample) assert.equal(typeof row.label, "string", "the label is what teaches the vocabulary");

  // THE NEGATIVE: a query that DOES match still answers with actions and no sample, so the sample is not a second list.
  const hit = await respond("till");
  assert.ok(hit.count > 0);
  assert.equal(hit.sample, undefined);
});

test("respond_level_up documents pendingLevelUps (skill@level) for confirm in addition to pendingLevelUpChoices (606a79d6 T22)", () => {
  assert.match(DECLARED_ACTION_TOOL_DESCRIPTIONS.respond_level_up, /pendingLevelUps/u);
  assert.match(
    DECLARED_ACTION_TOOL_DESCRIPTIONS.respond_level_up,
    /split\("@"\)/u,
    "respond_level_up description must tell the planner that pendingLevelUps items are 'skill@level' strings to split on '@'",
  );
});

test("stardew_observe accepts a kinds-only row filter over a whole map without the tile-read area limit", async () => {
  const { tools, refresh } = selectionIntegration();
  const { text, details } = await selectionExecute(tools, {
    select: [{ kinds: ["weedTargets"], x: { from: 0, to: 130 }, y: { from: 0, to: 110 } }],
    limit: 30,
  });
  assert.doesNotMatch(text, /observation_selection_too_many_tiles/u, text);
  assert.match(text, /选中（revision 383）/u, text);
  assert.match(text, /杂草 12/u, text);
  assert.equal(details.selection?.kinds?.[0]?.count, 12);
  assert.equal(refresh(), 1);
});

test("a bare tile rectangle still keeps the 4096-tile area limit", async () => {
  const { tools } = selectionIntegration();
  const { text, details } = await selectionExecute(tools, {
    select: [{ x: { from: 0, to: 130 }, y: { from: 0, to: 110 } }],
  });
  assert.match(text, /observation_selection_too_many_tiles:14541:4096/u, text);
  assert.equal(details.reasonCode, "observation_selection_too_many_tiles:14541:4096");
});

test("stardew_observe and stardew_look_up descriptions route map-wide questions to lookup, not select", () => {
  const { tools } = selectionIntegration();
  const observeDescription = tools.find((tool) => tool.name === "stardew_observe")?.description ?? "";
  const lookupDescription = tools.find((tool) => tool.name === "stardew_look_up")?.description ?? "";
  assert.match(observeDescription, /Not (?:a )?map-wide search: use `stardew_look_up`/u);
  assert.match(observeDescription, /stardew_look_up/u);
  assert.match(lookupDescription, /`shops`/u);
  assert.match(lookupDescription, /`players`/u);
  assert.match(lookupDescription, /`craftingRecipeTargets`/u);
  assert.match(lookupDescription, /`cookingRecipeTargets`/u);
  assert.match(lookupDescription, /description/u);
  assert.match(lookupDescription, /displayName/u);
  assert.match(lookupDescription, /map-wide|entire current map/u);
  assert.match(DECLARED_ACTION_TOOL_DESCRIPTIONS.accompany_player, /expectedPlayerId/u);
  assert.match(DECLARED_ACTION_TOOL_DESCRIPTIONS.accompany_player, /LIVE tile/u);
  assert.match(DECLARED_ACTION_TOOL_DESCRIPTIONS.accompany_player, /accompany_player_no_farmer_at_tile/u);
});

test("offer_gift_to_player states its blocking 60s confirmation dialog cost so it is not treated as casual speech", () => {
  const description = DECLARED_ACTION_TOOL_DESCRIPTIONS.offer_gift_to_player;
  assert.match(description, /otherFarmers/u);
  assert.match(description, /60\s*s/iu);
  assert.match(description, /blocking/iu);
  assert.match(description, /PendingProposalDialog/u);
});

test("shop display-name hydration marks a recipe so a recipe is not read as edible food", async () => {
  const hydration = createShopDisplayNameHydrator({
    dataQuery: async (request): Promise<DataQueryResult> => ({
      status: "row",
      table: request.table,
      population: 1,
      ids: null,
      row: { id: request.key ?? "", fields: { name: "薯饼" } },
      detail: null,
    }),
  });
  const input = {
    answer: {
      rows: [
        {
          targetId: "shop_1",
          sells: [
            { qualifiedItemId: "(O)210", price: 50, isRecipe: true },
            { qualifiedItemId: "(O)210", displayName: "Existing Recipe", price: 50, isRecipe: true },
            { qualifiedItemId: "(O)210", displayName: "薯饼 (配方)", price: 50, isRecipe: true },
            { qualifiedItemId: "(O)210", price: 50 },
          ],
        },
      ],
    },
  };
  type Hydrated = {
    answer: {
      rows: {
        sells: { qualifiedItemId: string; displayName?: string | null; isRecipe?: boolean }[];
      }[];
    };
  };
  const hydrated = (await hydration(input)) as Hydrated;
  const sells = hydrated.answer.rows[0]!.sells;
  assert.equal(sells[0]?.displayName, "薯饼 (配方)");
  assert.equal(sells[0]?.isRecipe, true);
  assert.equal(sells[1]?.displayName, "Existing Recipe (配方)");
  assert.equal(sells[1]?.isRecipe, true);
  assert.equal(sells[2]?.displayName, "薯饼 (配方)", "a recipe suffix already present is not doubled");
  assert.equal(sells[3]?.displayName, "薯饼", "an ordinary item keeps its plain display name");
  assert.equal(sells[3]?.isRecipe, undefined, "an ordinary item carries no recipe flag");
});

test("shop display-name hydration keeps existing names, routes only valid tables, and never caches a failed read", async () => {
  const requests: DataQueryRequest[] = [];
  let failBigCraftable13 = true;
  const hydration = createShopDisplayNameHydrator({
    dataQuery: async (request): Promise<DataQueryResult> => {
      requests.push(request);
      if (failBigCraftable13 && request.table === "BigCraftables" && request.key === "13")
        throw new Error("transient_reader_failure");
      const names = new Map([
        ["BigCraftables:13", "Furnace"],
        ["Objects:24", "Parsnip"],
        ["Tools:Hoe", "Hoe"],
      ]);
      const name = names.get(`${request.table}:${request.key}`);
      if (name === undefined) {
        return {
          status: "absent_row",
          table: request.table,
          population: 1,
          ids: null,
          row: null,
          detail: "absent",
        };
      }
      return {
        status: "row",
        table: request.table,
        population: 1,
        ids: null,
        row: { id: request.key ?? "", fields: { name } },
        detail: null,
      };
    },
  });
  const input = {
    answer: {
      rows: [
        {
          targetId: "shop_1",
          sells: [
            { qualifiedItemId: "(O)24", displayName: "Existing Parsnip", price: 20 },
            { qualifiedItemId: "(BC)13", price: 50 },
            { qualifiedItemId: "(T)Hoe", price: 0 },
            { qualifiedItemId: "(W)123", price: 0 },
          ],
        },
      ],
    },
  };
  type Hydrated = {
    answer: {
      rows: {
        sells: { qualifiedItemId: string; displayName?: string | null; price?: number | null }[];
      }[];
    };
  };
  const first = (await hydration(input)) as Hydrated;
  const firstSells = first.answer.rows[0]!.sells;
  assert.equal(firstSells.length, 4);
  assert.equal(
    firstSells[0]?.displayName,
    "Existing Parsnip",
    "an existing non-empty displayName is never overwritten",
  );
  assert.equal(firstSells[1]?.displayName, null, "a reader error leaves the row without a name");
  assert.equal(firstSells[2]?.displayName, "Hoe");
  assert.equal(firstSells[3]?.displayName, null, "an unknown item prefix never queries a content table");
  assert.deepEqual(requests, [
    { table: "BigCraftables", key: "13" },
    { table: "Tools", key: "Hoe" },
  ]);
  assert.equal(
    requests.some((request) => request.table !== "BigCraftables" && request.table !== "Tools"),
    false,
    "only valid content tables are queried",
  );

  failBigCraftable13 = false;
  const second = (await hydration(input)) as Hydrated;
  const secondSells = second.answer.rows[0]!.sells;
  assert.equal(secondSells[0]?.displayName, "Existing Parsnip");
  assert.equal(secondSells[1]?.displayName, "Furnace", "the failed read was not cached as null and retried");
  assert.equal(secondSells[2]?.displayName, "Hoe", "a resolved name is reused without re-querying");
  assert.deepEqual(requests.slice(2), [{ table: "BigCraftables", key: "13" }]);

  const withoutReader = createShopDisplayNameHydrator({});
  const third = (await withoutReader(input)) as Hydrated;
  assert.equal(third.answer.rows[0]?.sells[0]?.displayName, "Existing Parsnip");
  assert.equal(third.answer.rows[0]?.sells[1]?.displayName, null);
  assert.equal(third.answer.rows[0]?.sells.length, 4, "a missing reader never drops or clobbers rows");
});
